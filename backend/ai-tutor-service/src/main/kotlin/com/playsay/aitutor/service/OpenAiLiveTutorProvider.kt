package com.playsay.aitutor.service

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.annotation.PreDestroy
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service

@Service
class OpenAiLiveTutorProvider(
    private val mapper: ObjectMapper,
    @param:Value("\${playsay.ai-tutor.realtime.provider:stub}") provider: String,
    @param:Value("\${playsay.ai-tutor.realtime.api-key:}") private val apiKey: String,
    @param:Value("\${playsay.ai-tutor.realtime.base-url:https://api.openai.com/v1}") baseUrl: String,
    @param:Value("\${playsay.ai-tutor.live.model:gpt-live-1.1}") private val model: String,
    @param:Value("\${playsay.ai-tutor.live.assessment-model:gpt-6-luna}") private val assessmentModel: String,
) : LiveTutorProvider {
    private val sessionsUrl = baseUrl.trimEnd('/') + "/live/sessions"
    private val timeout = Duration.ofSeconds(12)
    private val http = HttpClient.newBuilder().connectTimeout(timeout).build()
    private val controls = ConcurrentHashMap<String, LiveTutorSideband>()
    private val cleanup = Executors.newScheduledThreadPool(1) { task -> Thread(task, "live-tutor-close").apply { isDaemon = true } }
    override val enabled = provider == "openai" && apiKey.isNotBlank()

    override fun open(offerSdp: String, instructions: String, voice: String, events: LiveTutorEvents): LiveTutorConnection {
        check(enabled) { "Live tutor unavailable" }
        require(offerSdp.isNotBlank() && offerSdp.length <= 65_536) { "Invalid SDP offer" }
        val request = mapOf(
            "session" to liveTutorSessionConfig(model, assessmentModel, instructions, voice),
            "transport" to mapOf("type" to "webrtc", "sdp" to offerSdp),
        )
        val reply = post(sessionsUrl, mapper.writeValueAsString(request))
        val json = mapper.readTree(reply.body())
        val sessionId = json.path("session").path("id").textValue()?.takeIf { it.isNotBlank() && it.length <= 256 }
            ?: throw IllegalStateException("Live session ID missing")
        val sideband = LiveTutorSideband(mapper, sessionId, events) { confirmed ->
            controls.remove(sessionId)
            if (!confirmed) cleanup.execute { runCatching { httpHangup(sessionId) } }
        }
        try {
            events.onCreated(sessionId)
            check(json.path("transport").path("type").textValue() == "webrtc") { "Invalid Live transport" }
            val answer = json.path("transport").path("sdp").textValue()?.takeIf { it.isNotBlank() && it.length <= 65_536 }
                ?: throw IllegalStateException("Live SDP answer missing")
            val httpUrl = sessionUrl(sessionId) + "/attach"
            val socketUrl = URI.create(httpUrl.replaceFirst("https:", "wss:").replaceFirst("http:", "ws:"))
            controls[sessionId] = sideband
            val socket = http.newWebSocketBuilder().connectTimeout(timeout).header("Authorization", "Bearer $apiKey")
                .buildAsync(socketUrl, sideband).get(timeout.seconds + 1, TimeUnit.SECONDS)
            check(sideband.connected(socket)) { "Live sideband unavailable" }
            return object : LiveTutorConnection {
                override val sessionId = sessionId
                override val answerSdp = answer
                override fun close() = hangup(sessionId)
            }
        } catch (failure: Exception) {
            controls.remove(sessionId, sideband)
            sideband.abort()
            runCatching { httpHangup(sessionId) }
            throw IllegalStateException("Live session startup failed")
        }
    }

    override fun hangup(sessionId: String) {
        val sideband = controls[sessionId]
        if (sideband != null && sideband.requestClose() && sideband.awaitFinalization()) return
        httpHangup(sessionId)
        if (sideband != null) {
            cleanup.schedule({ if (controls[sessionId] === sideband) sideband.lost() }, 5, TimeUnit.SECONDS)
        }
    }

    private fun httpHangup(sessionId: String) {
        post(sessionUrl(sessionId) + "/hangup", null, allowMissing = true)
    }

    private fun sessionUrl(id: String): String {
        require(id.isNotBlank() && id.length <= 256 && id != "." && id != "..")
        return sessionsUrl + "/" + URLEncoder.encode(id, StandardCharsets.UTF_8).replace("+", "%20")
    }

    private fun post(url: String, body: String?, allowMissing: Boolean = false): HttpResponse<String> {
        check(apiKey.isNotBlank()) { "Live API unavailable" }
        val request = HttpRequest.newBuilder(URI.create(url)).timeout(timeout)
            .header("Authorization", "Bearer $apiKey").header("Content-Type", "application/json")
            .POST(body?.let(HttpRequest.BodyPublishers::ofString) ?: HttpRequest.BodyPublishers.noBody()).build()
        val handler = HttpResponse.BodyHandlers.limiting(HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8), 192L * 1024)
        val reply = http.send(request, handler)
        check(reply.statusCode() in 200..299 || allowMissing && reply.statusCode() == 404) { "Live API request failed" }
        return reply
    }

    @PreDestroy
    fun shutdown() {
        controls.values.toList().forEach { it.lost() }
        cleanup.shutdown()
    }
}
