package com.playsay.worksheetimport.ai

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.openai.OpenAiResponsesTransport
import com.playsay.worksheetimport.config.WorksheetImportProperties
import com.playsay.worksheetimport.domain.WorksheetPacketResolution
import com.playsay.worksheetimport.domain.WorksheetPageAnalysis
import com.playsay.worksheetimport.domain.WorksheetPageDescriptor
import com.playsay.worksheetimport.domain.WorksheetPageRole
import com.playsay.worksheetimport.domain.WorksheetSectionType
import io.micrometer.core.instrument.Metrics
import io.micrometer.core.instrument.simple.SimpleMeterRegistry
import java.time.Duration
import java.util.ArrayDeque
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test

class WorksheetOpenAiAnalysisProviderTest {
    private val mapper = jacksonObjectMapper().findAndRegisterModules()

    @Test
    fun `parses only completed assistant output text even when reasoning contains text or a message is split`() {
        val id = UUID.randomUUID()
        val page = WorksheetPageAnalysis(pageId = id, role = WorksheetPageRole.STATIC_REFERENCE, roleConfidence = 1.0,
            sections = listOf(WorksheetSectionType.STATIC_CONTENT), words = emptyList(), groups = emptyList())
        val raw = mapper.writeValueAsString(page)
        val chunks = raw.chunked(raw.length / 2).map { mapOf("type" to "output_text", "text" to it) }
        val body = mapOf("status" to "completed", "output" to listOf(
            mapOf("type" to "reasoning", "content" to listOf(mapOf("type" to "reasoning_text", "text" to "not a result"))),
            mapOf("type" to "message", "role" to "assistant", "content" to chunks),
        ))
        val transport = RecordingTransport(mapper.writeValueAsString(body), mapper.writeValueAsString(body + ("status" to "incomplete")))
        val provider = provider(transport)
        val descriptor = WorksheetPageDescriptor(id, UUID.randomUUID(), 0, 0, 1, 1, "unused")
        assertEquals(page, provider.analyzePage(descriptor, byteArrayOf(1), "image/jpeg"))
        val failure = assertFailsWith<InvalidWorksheetAnalysisException> { provider.analyzePage(descriptor, byteArrayOf(1), "image/jpeg") }
        assertEquals(WorksheetAnalysisIssue.INCOMPLETE_RESPONSE, failure.issue)
    }

    @Test
    fun `sends only a bounded raster and validates page and packet responses`() {
        val pageId = UUID.randomUUID()
        val page = WorksheetPageAnalysis(
            pageId = pageId,
            role = WorksheetPageRole.STATIC_REFERENCE,
            roleConfidence = 0.95,
            sections = listOf(WorksheetSectionType.STATIC_CONTENT),
            words = emptyList(),
            groups = emptyList(),
        )
        val packet = WorksheetPacketResolution(orderedPageIds = listOf(pageId), pages = listOf(page), answerKeyAssociations = emptyList())
        val transport = RecordingTransport(response(page), response(packet))
        val provider = provider(transport)
        val descriptor = WorksheetPageDescriptor(pageId, UUID.randomUUID(), 2, 0, 10, 10, "private-key")

        assertEquals(page, provider.analyzePage(descriptor, "raster".toByteArray(), "image/png"))
        assertEquals(packet, provider.resolvePacket(listOf(pageId), listOf(page)))

        assertTrue(transport.requests.first().contains("data:image/png;base64,"))
        val pageIdSchema = mapper.readTree(transport.requests.first()).at("/text/format/schema/properties/pageId")
        assertEquals(pageId.toString(), pageIdSchema.path("const").asText())
        assertFalse(transport.requests.first().contains("private-key"))
        assertFalse(transport.requests.first().contains("%PDF"))
        assertTrue(transport.requests.all { it.contains("\"strict\":true") })
        assertTrue(transport.requests.all { !it.contains("\"uniqueItems\"") })
        assertTrue(transport.requests.all { it.contains("\"schemaVersion\":{\"const\":\"worksheet-analysis/v1\",\"type\":\"string\"}") })
        transport.requests.map(mapper::readTree).forEach {
            assertEquals("gpt-6.1-terra", it.path("model").textValue())
            assertEquals("low", it.path("reasoning").path("effort").textValue())
            assertEquals(12_000, it.path("max_output_tokens").intValue())
        }
        assertEquals(listOf(Duration.ofSeconds(120), Duration.ofSeconds(120)), transport.timeouts)
        val packetRequestSchema = mapper.readTree(transport.requests.last()).path("text").path("format").path("schema")
        assertTrue(packetRequestSchema.has("\$defs"))
        assertFalse(packetRequestSchema.path("properties").path("pages").path("items").has("\$defs"))
        assertEquals(listOf(4 * 1024 * 1024, 4 * 1024 * 1024), transport.responseBounds)
    }

    @Test
    fun `rejects oversized rasters before transport`() {
        val transport = RecordingTransport()
        val properties = properties().copy(analysis = properties().analysis.copy(maxVisionBytes = 4))
        val provider = OpenAiWorksheetAnalysisProvider(transport, properties, mapper, WorksheetAnalysisPromptBuilder(), WorksheetAnalysisValidator(mapper))
        val descriptor = WorksheetPageDescriptor(UUID.randomUUID(), UUID.randomUUID(), null, 0, 1, 1, "private")

        assertFailsWith<WorksheetAnalysisProviderException> { provider.analyzePage(descriptor, ByteArray(5), "image/png") }
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun `provider records reported tokens for unusable output and marks missing billing information`() {
        val registry = SimpleMeterRegistry()
        Metrics.addRegistry(registry)
        try {
            val response = mapper.writeValueAsString(mapOf(
                "output_text" to "{}",
                "usage" to mapOf("input_tokens" to 29, "output_tokens" to 7, "input_tokens_details" to mapOf("cached_tokens" to 3)),
            ))
            val provider = provider(RecordingTransport(response))
            val descriptor = WorksheetPageDescriptor(UUID.randomUUID(), UUID.randomUUID(), null, 0, 1, 1, "private")
            assertFailsWith<InvalidWorksheetAnalysisException> { provider.analyzePage(descriptor, byteArrayOf(1), "image/png", 2) }
            assertFailsWith<WorksheetAnalysisProviderException> { provider.resolvePacket(emptyList(), emptyList()) }

            val tags = arrayOf("phase", "page", "status", "failure", "repeat", "true")
            assertEquals(1.0, registry.get("playsay.worksheet.import.analysis.invalid.output")
                .tags("phase", "page", "reason", "json_shape").counter().count())
            val tokens = registry.get("playsay.worksheet.import.analysis.tokens")
            assertEquals(29.0, tokens.tags(*tags).tag("kind", "input_tokens").counter().count())
            assertEquals(7.0, registry.get("playsay.worksheet.import.analysis.tokens").tags(*tags).tag("kind", "output_tokens").counter().count())
            assertEquals(3.0, registry.get("playsay.worksheet.import.analysis.tokens").tags(*tags).tag("kind", "cached_input_tokens").counter().count())
            assertEquals(1L, registry.get("playsay.worksheet.import.analysis.provider.duration").tags(*tags).timer().count())
            assertEquals(1.0, registry.get("playsay.worksheet.import.analysis.usage.missing")
                .tags("phase", "packet", "status", "failure", "repeat", "false").counter().count())
        } finally {
            Metrics.removeRegistry(registry)
            registry.close()
        }
    }

    private fun provider(transport: OpenAiResponsesTransport) = OpenAiWorksheetAnalysisProvider(
        transport, properties(), mapper, WorksheetAnalysisPromptBuilder(), WorksheetAnalysisValidator(mapper),
    )

    private fun properties() = WorksheetImportProperties(
        analysis = WorksheetImportProperties.Analysis(provider = "openai", apiKey = "secret", model = "gpt-6.1-terra"),
    )

    private fun response(value: Any): String = mapper.writeValueAsString(mapOf("output_text" to mapper.writeValueAsString(value)))

    private class RecordingTransport(vararg responses: String) : OpenAiResponsesTransport {
        private val responses = ArrayDeque(responses.toList())
        val requests = mutableListOf<String>()
        val timeouts = mutableListOf<Duration>()
        val responseBounds = mutableListOf<Int>()

        override fun createResponse(baseUrl: String, apiKey: String, requestBody: String): String = error("bounded transport required")

        override fun createBoundedResponse(baseUrl: String, apiKey: String, requestBody: String, timeout: Duration, maxResponseBytes: Int): String {
            timeouts += timeout
            requests += requestBody
            responseBounds += maxResponseBytes
            return responses.removeFirst()
        }
    }
}
