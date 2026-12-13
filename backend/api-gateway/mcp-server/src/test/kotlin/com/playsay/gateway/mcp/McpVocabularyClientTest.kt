package com.playsay.gateway.mcp

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.mcp.dto.McpLesson
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.port.McpClassroom
import com.playsay.gateway.mcp.service.McpContext
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.*

class McpVocabularyClientTest {
    private val subject = AtomicReference("learner")
    private val classroom = object : McpClassroom {
        override fun vocabularySubject(owner: UUID, id: UUID): String = subject.get()
        override fun requireLearner(owner: UUID, id: UUID) = error("unused")
        override fun requireLesson(owner: UUID, id: UUID, allParticipants: Boolean) = error("unused")
        override fun daily(owner: UUID, date: LocalDate, zone: ZoneId) = emptyList<McpLesson>()
        override fun details(owner: UUID, id: UUID) = error("unused")
        override fun counters(owner: UUID, id: UUID, lesson: UUID?) = emptyList<Map<String, Any?>>()
    }

    @Test
    fun `an empty dictionary differs from a service failure or lost authorization`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val reply = AtomicReference("[]")
        server.createContext("/internal/vocabulary/mcp/difficult") { exchange ->
            exchange.use {
                val body = it.requestBody.bufferedReader().readText()
                val ok = body == """{"subject":"learner"}""" && it.requestHeaders.getFirst("X-PlaySay-Service-Token") == "local"
                val result = reply.get()
                if (result == "[\"fish\"]") subject.set("changed")
                val bytes = result.toByteArray()
                it.sendResponseHeaders(if (ok && result != "failure") 200 else 503, bytes.size.toLong())
                it.responseBody.write(bytes)
            }
        }
        server.start()
        try {
            val mapper = jacksonObjectMapper()
            val context = McpContext(classroom, mapper, "http://127.0.0.1:${server.address.port}", "local")
            fun fetch() = mapper.writeValueAsString(context.difficult(UUID.randomUUID(), UUID.randomUUID()))
            assertEquals("""{"words":[]}""", fetch())
            reply.set("failure")
            assertEquals("VOCABULARY_UNAVAILABLE", assertFailsWith<ToolProblem> { fetch() }.code)
            reply.set("""[{"private":"not a word"}]""")
            assertEquals("VOCABULARY_UNAVAILABLE", assertFailsWith<ToolProblem> { fetch() }.code)
            reply.set("""["fish"]""")
            assertEquals("NOT_FOUND", assertFailsWith<ToolProblem> { fetch() }.code)
        } finally {
            server.stop(0)
        }
    }
}
