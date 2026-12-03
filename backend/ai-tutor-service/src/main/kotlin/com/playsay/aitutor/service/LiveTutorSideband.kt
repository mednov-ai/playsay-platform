package com.playsay.aitutor.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.aitutor.dto.GoalResult
import com.playsay.aitutor.dto.LanguageIssueCategory
import com.playsay.aitutor.dto.TurnEvaluationRequest
import com.playsay.aitutor.dto.TurnVerdict
import java.net.http.WebSocket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

internal class LiveTutorSideband(
    private val mapper: ObjectMapper,
    private val sessionId: String,
    private val events: LiveTutorEvents,
    private val ended: (Boolean) -> Unit,
) : WebSocket.Listener {
    @Volatile private var socket: WebSocket? = null
    private val terminal = AtomicBoolean()
    private val closing = AtomicBoolean()
    private val finalized = CompletableFuture<Boolean>()
    private val input = AtomicLong()
    private val output = AtomicLong()
    private val fragments = StringBuilder()
    // WebSocket.Listener serializes onText callbacks, including replays on attachment.
    private val seenCalls = mutableSetOf<String>()
    private val seenResponses = mutableSetOf<String>()
    private val evaluatedDelegations = mutableSetOf<String>()
    private val awaitingContinuation = mutableSetOf<String>()
    private var started = false

    override fun onOpen(webSocket: WebSocket) {
        socket = webSocket
        if (terminal.get()) webSocket.abort() else webSocket.request(1)
    }

    fun connected(webSocket: WebSocket) = socket === webSocket && !terminal.get()

    override fun onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage<*>? {
        try {
            check(fragments.length + data.length <= 512 * 1024)
            fragments.append(data)
            if (last) {
                val message = fragments.toString()
                fragments.setLength(0)
                if (!terminal.get()) receive(mapper.readTree(message))
            }
            webSocket.request(1)
        } catch (_: Exception) {
            lost()
        }
        return null
    }

    override fun onError(webSocket: WebSocket, error: Throwable) = lost()

    override fun onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage<*>? {
        lost()
        return null
    }

    private fun receive(event: JsonNode) {
        when (event.path("type").textValue()) {
            "session.started" -> if (!started) {
                started = true
                events.started(sessionId)
            }
            "session.closed" -> finish(event.path("usage"))
            "response.event" -> delegated(event)
            "error" -> if (event.path("error").path("code").textValue() == "responses_validation_failed") lost()
        }
    }

    private fun delegated(envelope: JsonNode) {
        val id = envelope.path("delegation_id").textValue()?.takeIf { it.length in 1..256 } ?: return
        val event = envelope.path("event")
        when (event.path("type").textValue()) {
            "response.output_item.done" -> toolResult(id, event.path("item"))
            "response.completed", "response.incomplete", "response.failed" -> {
                val response = event.path("response")
                val responseId = response.path("id").textValue()?.takeIf { it.length in 1..256 } ?: return
                if (!seenResponses.add(responseId)) return
                val usage = response.path("usage")
                input.addAndGet(usage.nonNegativeLong("input_tokens") ?: 0)
                output.addAndGet(usage.nonNegativeLong("output_tokens") ?: 0)
                if (awaitingContinuation.remove(id) && event.path("type").asText() == "response.completed" && !closing.get()) {
                    send(mapOf("type" to "response.create"))
                }
            }
        }
    }

    private fun toolResult(delegationId: String, item: JsonNode) {
        if (closing.get() || item.path("type").textValue() != "function_call") return
        val callId = item.path("call_id").textValue()?.takeIf { it.length in 1..128 } ?: return
        if (!seenCalls.add(callId)) return
        val evaluation = if (item.path("name").textValue() == LIVE_EVALUATION_TOOL) {
            item.path("arguments").textValue()?.takeIf { it.length <= 12_000 }?.let { parseEvaluation(callId, it) }
        } else null
        val accepted = evaluation != null && evaluatedDelegations.add(delegationId) && events.assessment(sessionId, callId, evaluation)
        val result = mapOf("type" to "function_call_output", "call_id" to callId,
            "output" to if (accepted) """{"status":"recorded"}""" else """{"status":"skipped"}""")
        send(mapOf("type" to "response.item.create", "item" to result))
        awaitingContinuation.add(delegationId)
    }

    private fun parseEvaluation(callId: String, json: String): TurnEvaluationRequest? = runCatching {
        val item = mapper.readTree(json)
        fun field(key: String, max: Int, allowEmpty: Boolean = false): String =
            requireNotNull(item.path(key).textValue()).also { require(it.length <= max && (allowEmpty || it.isNotBlank())) }
        val verdict = TurnVerdict.valueOf(field("verdict", 32))
        TurnEvaluationRequest(
            clientTurnId = callId, verdict = verdict, goalResult = GoalResult.valueOf(field("goalResult", 32)),
            original = field("original", 2000), improved = field("improved", 2000, verdict != TurnVerdict.IMPROVE),
            explanation = field("explanation", 1000, verdict != TurnVerdict.IMPROVE),
            category = LanguageIssueCategory.valueOf(field("category", 32)), encouragement = field("encouragement", 500),
        )
    }.getOrNull()

    fun requestClose(): Boolean {
        if (terminal.get() || !closing.compareAndSet(false, true)) return true
        return runCatching { send(mapOf("type" to "session.close")) }.isSuccess
    }

    fun awaitFinalization(): Boolean = runCatching { finalized.get(2, TimeUnit.SECONDS) }.getOrDefault(false)

    @Synchronized
    private fun send(event: Map<String, Any>) {
        requireNotNull(socket).sendText(mapper.writeValueAsString(event), true).get(3, TimeUnit.SECONDS)
    }

    private fun finish(usage: JsonNode?) {
        if (!terminal.compareAndSet(false, true)) return
        finalized.complete(usage != null)
        try {
            if (usage == null) socket?.abort() else socket?.sendClose(WebSocket.NORMAL_CLOSURE, "")
        } finally {
            try {
                ended(usage != null)
            } finally {
                events.finished(sessionId, usage?.nonNegativeLong("seconds"), input.get(), output.get(),
                    usage?.nonNegativeLong("active_seconds"), usage?.nonNegativeLong("paused_seconds"))
            }
        }
    }

    fun lost() = finish(null)

    fun abort() {
        terminal.set(true)
        finalized.complete(false)
        socket?.abort()
    }

    private fun JsonNode.nonNegativeLong(key: String): Long? =
        path(key).takeIf { it.isIntegralNumber && it.canConvertToLong() }?.asLong()?.takeIf { it >= 0 }
}
