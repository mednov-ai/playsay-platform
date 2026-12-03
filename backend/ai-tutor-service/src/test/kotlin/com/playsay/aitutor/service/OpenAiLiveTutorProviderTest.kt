package com.playsay.aitutor.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.aitutor.dto.TurnEvaluationRequest
import jakarta.servlet.http.HttpServlet
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import jakarta.websocket.HandshakeResponse
import jakarta.websocket.OnMessage
import jakarta.websocket.OnOpen
import jakarta.websocket.Session
import jakarta.websocket.server.HandshakeRequest
import jakarta.websocket.server.ServerEndpoint
import jakarta.websocket.server.ServerEndpointConfig
import java.nio.file.Path
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import org.apache.catalina.startup.Tomcat
import org.apache.tomcat.websocket.server.WsSci
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

@ServerEndpoint(value = "/v1/live/sessions/{id}/attach", configurator = LiveTutorLoopbackEndpoint.Handshake::class)
class LiveTutorLoopbackEndpoint {
    class Handshake : ServerEndpointConfig.Configurator() {
        override fun modifyHandshake(config: ServerEndpointConfig, request: HandshakeRequest, response: HandshakeResponse) {
            val bearer = request.headers.entries.singleOrNull { it.key.equals("Authorization", ignoreCase = true) }
            check(bearer?.value == listOf("Bearer test-fixture"))
        }
    }

    @OnOpen fun connected(session: Session) { peers.offer(session) }
    @OnMessage fun receive(message: String) { sentBySchool.offer(message) }

    companion object {
        val peers = LinkedBlockingQueue<Session>()
        val sentBySchool = LinkedBlockingQueue<String>()
    }
}

class OpenAiLiveTutorProviderTest {
    @TempDir lateinit var directory: Path
    private val mapper = jacksonObjectMapper()
    private val http = Tomcat()
    private lateinit var provider: OpenAiLiveTutorProvider
    private val requests = LinkedBlockingQueue<Pair<String, String>>()
    private val events = RecordingEvents()
    private var invalidTransport = false
    @Volatile private var hangupStatus = 200

    @BeforeEach
    fun startLocalApi() {
        LiveTutorLoopbackEndpoint.peers.clear()
        LiveTutorLoopbackEndpoint.sentBySchool.clear()
        http.setBaseDir(directory.toString())
        http.setPort(0)
        val connector = http.connector
        connector.setProperty("address", "127.0.0.1")
        val context = http.addContext("", directory.toString())
        context.addServletContainerInitializer(WsSci(), setOf(LiveTutorLoopbackEndpoint::class.java))
        Tomcat.addServlet(context, "provider-http", object : HttpServlet() {
            override fun doPost(req: HttpServletRequest, res: HttpServletResponse) {
                assertEquals("Bearer test-fixture", req.getHeader("Authorization"))
                requests.offer(req.requestURI to req.reader.readText())
                if (req.requestURI.endsWith("/hangup")) {
                    res.status = hangupStatus
                } else {
                    res.contentType = "application/json"
                    res.writer.write(if (invalidTransport) """{"session":{"id":"live_fixture"},"transport":{}}""" else
                        """{"session":{"id":"live_fixture"},"transport":{"type":"webrtc","sdp":"synthetic-answer"}}""")
                }
            }
        })
        context.addServletMappingDecoded("/*", "provider-http")
        http.start()
        provider = OpenAiLiveTutorProvider(mapper, "openai", "test-fixture",
            "http://127.0.0.1:${connector.localPort}/v1", "gpt-live-1.1", "gpt-6-luna")
    }

    @AfterEach
    fun stopLocalApi() {
        provider.shutdown()
        http.stop()
        http.destroy()
    }

    @Test
    fun `negotiates restricted media, scores a trusted completed call once and closes with actual usage`() {
        val connection = provider.open("synthetic-offer", "Help learners practise English.", "coral", events)
        assertEquals("live_fixture", connection.sessionId)
        assertEquals("synthetic-answer", connection.answerSdp)
        assertEquals("live_fixture", events.created)
        val (route, raw) = requests.take()
        assertEquals("/v1/live/sessions", route)
        val body = mapper.readTree(raw)
        val session = body.path("session")
        assertEquals(false, session.path("store").booleanValue())
        assertEquals("gpt-live-1.1", session.path("model").textValue())
        assertEquals("webrtc", body.at("/transport/type").textValue())
        assertEquals("synthetic-offer", body.at("/transport/sdp").textValue())
        assertEquals("coral", session.at("/audio/output/voice").textValue())
        assertEquals("speech", session.at("/wake_policy/type").textValue())
        assertEquals(15, session.path("idle_timeout_s").intValue())
        assertTrue(session.at("/client/data_channel/allowed_client_events").isEmpty)
        val allowed = session.at("/client/data_channel/allowed_server_events").map { it["type"].asText() }
        assertEquals(setOf("session.started", "session.paused", "session.resumed", "session.closed"), allowed.toSet())
        assertEquals("gpt-6-luna", session.at("/delegation/responses/model").textValue())
        assertEquals("low", session.at("/delegation/responses/reasoning/effort").textValue())
        assertEquals("evaluate_learner_turn", session.at("/delegation/responses/tools/0/name").textValue())

        val socket = requireNotNull(LiveTutorLoopbackEndpoint.peers.poll(3, TimeUnit.SECONDS))
        socket.send(mapOf("type" to "session.started"))
        assertTrue(events.start.await(3, TimeUnit.SECONDS))
        socket.send(mapOf("type" to "session.input_transcript.delta", "delta" to "Synthetic answer", "end_ms" to 800))
        socket.send(mapOf("type" to "session.output_transcript.delta", "delta" to "OK", "start_ms" to 900))
        socket.send(mapOf("type" to "session.output_transcript.delta", "delta" to ".", "start_ms" to 950))
        assertEquals("Synthetic answer", nextCommand().at("/item/content").textValue())
        assertEquals("learner-800", nextCommand().path("event_id").textValue())
        val args = mapOf("verdict" to "ACCEPTED", "goalResult" to "MET", "category" to "CLARITY",
            "original" to "Synthetic answer", "improved" to "", "explanation" to "", "encouragement" to "Good.")
        val tool = mapOf("type" to "response.output_item.done", "item" to mapOf("type" to "function_call",
            "name" to "evaluate_learner_turn", "call_id" to "call_1", "arguments" to mapper.writeValueAsString(args)))
        val usage = mapOf("type" to "response.completed", "response" to mapOf("id" to "resp_1",
            "usage" to mapOf("input_tokens" to 21, "output_tokens" to 5)))
        socket.send(tool) // No Responses envelope.
        socket.nested(mapOf("type" to "response.function_call_arguments.done", "arguments" to mapper.writeValueAsString(args)))
        socket.nested(tool)
        socket.nested(tool) // Sideband replay.
        socket.nested(usage)
        socket.nested(usage)
        assertEquals("response.item.create", nextCommand().path("type").textValue())
        assertEquals("response.create", nextCommand().path("type").textValue())
        assertEquals(listOf("learner-800"), events.evaluated.toList())

        val closing = CompletableFuture.runAsync(connection::close)
        assertEquals("session.close", nextCommand().path("type").textValue())
        socket.send(mapOf("type" to "session.closed", "usage" to mapOf("seconds" to 32, "active_seconds" to 20, "paused_seconds" to 12)))
        assertTrue(events.end.await(3, TimeUnit.SECONDS))
        closing.get(3, TimeUnit.SECONDS)
        assertEquals(listOf(32L, 21L, 5L, 20L, 12L), events.usage)
    }

    @Test
    fun `transport loss and rollback use server hangup and never fabricate final seconds`() {
        provider.open("offer", "instructions", "coral", events)
        requests.take()
        val socket = requireNotNull(LiveTutorLoopbackEndpoint.peers.poll(3, TimeUnit.SECONDS))
        socket.close()
        assertTrue(events.end.await(3, TimeUnit.SECONDS))
        assertEquals(listOf(null, 0L, 0L, null, null), events.usage)
        assertEquals("/v1/live/sessions/live_fixture/hangup", requests.poll(4, TimeUnit.SECONDS)?.first)
        provider.hangup("known-after-restart")
        assertEquals("/v1/live/sessions/known-after-restart/hangup", requests.take().first)
    }

    @Test
    fun `partially created session is hung up before failed negotiation returns`() {
        invalidTransport = true
        assertFails { provider.open("offer", "instructions", "coral", events) }
        assertEquals("live_fixture", events.created)
        assertEquals("/v1/live/sessions", requests.take().first)
        assertEquals("/v1/live/sessions/live_fixture/hangup", requests.take().first)
        assertFalse(events.start.await(10, TimeUnit.MILLISECONDS))
    }

    @Test
    fun `provider refusal cannot acknowledge a hangup and a restarted instance may retry it`() {
        hangupStatus = 503
        assertFails { provider.hangup("known") }
        hangupStatus = 404
        provider.hangup("known")
        assertEquals(listOf("/v1/live/sessions/known/hangup", "/v1/live/sessions/known/hangup"),
            listOf(requests.take().first, requests.take().first))
    }

    @Test
    fun `invalid or unclear evaluation cannot persist a score`() {
        provider.open("offer", "instructions", "coral", events)
        val socket = requireNotNull(LiveTutorLoopbackEndpoint.peers.poll(3, TimeUnit.SECONDS))
        socket.nested(mapOf("type" to "response.output_item.done", "item" to mapOf("type" to "function_call",
            "name" to "evaluate_learner_turn", "call_id" to "invalid", "arguments" to """{"verdict":"UNCLEAR"}""")))
        val reply = nextCommand()
        assertEquals("invalid", reply.at("/item/call_id").textValue())
        assertEquals("skipped", mapper.readTree(reply.at("/item/output").textValue()).path("status").textValue())
        assertTrue(events.evaluated.isEmpty())
        socket.send(mapOf("type" to "session.closed", "usage" to mapOf("seconds" to 0)))
        assertTrue(events.end.await(3, TimeUnit.SECONDS))
        assertEquals(listOf(0L, 0L, 0L, null, null), events.usage)
    }

    private fun nextCommand(): JsonNode = mapper.readTree(assertNotNull(LiveTutorLoopbackEndpoint.sentBySchool.poll(4, TimeUnit.SECONDS)))
    private fun Session.send(body: Map<String, Any>) = basicRemote.sendText(mapper.writeValueAsString(body))
    private fun Session.nested(event: Map<String, Any>) = send(mapOf("type" to "response.event", "event" to event))

    private class RecordingEvents : LiveTutorEvents {
        @Volatile var created: String? = null
        val start = CountDownLatch(1)
        val end = CountDownLatch(1)
        val evaluated = LinkedBlockingQueue<String>()
        @Volatile var usage: List<Long?>? = null
        override fun onCreated(providerSessionId: String) { created = providerSessionId }
        override fun started(providerSessionId: String) = start.countDown()
        override fun assessment(providerSessionId: String, callId: String, evaluation: TurnEvaluationRequest): Boolean {
            assertEquals(callId, evaluation.clientTurnId)
            evaluated.add(callId)
            return true
        }
        override fun finished(providerSessionId: String, voiceSeconds: Long?, backendInputTokens: Long, backendOutputTokens: Long,
            activeSeconds: Long?, pausedSeconds: Long?) {
            usage = listOf(voiceSeconds, backendInputTokens, backendOutputTokens, activeSeconds, pausedSeconds)
            end.countDown()
        }
    }
}
