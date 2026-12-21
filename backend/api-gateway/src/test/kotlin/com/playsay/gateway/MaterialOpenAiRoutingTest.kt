package com.playsay.gateway

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.config.MaterialOpenAiModels
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.service.*
import com.playsay.gateway.service.material.OpenAiResponsesTransport
import org.springframework.boot.env.YamlPropertySourceLoader
import org.springframework.boot.test.context.runner.ApplicationContextRunner
import org.springframework.core.io.ClassPathResource
import java.util.function.Supplier
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class MaterialOpenAiRoutingTest {
    @Test
    fun `outgoing requests honor independent overrides and fallback to deployed common model`() {
        checkRouting(listOf("OPENAI_MODEL=legacy"), listOf("legacy", "legacy", "legacy"))
        checkRouting(
            listOf("OPENAI_MODEL=legacy", "OPENAI_MATERIAL_DRAFT_MODEL=draft", "OPENAI_HTML_GAME_MODEL=metadata"),
            listOf("draft", "legacy", "metadata"),
        )
        checkRouting(listOf("OPENAI_ANSWER_SUGGESTION_MODEL=answers"), listOf("gpt-6.2-sol", "answers", "gpt-6.1-terra"))
    }

    @Test
    fun `existing operations can still select their own reasoning effort with one legacy model`() {
        checkRouting(
            listOf(
                "OPENAI_MODEL=legacy", "OPENAI_MATERIAL_DRAFT_REASONING_EFFORT=high",
                "OPENAI_ANSWER_SUGGESTION_REASONING_EFFORT=medium", "OPENAI_HTML_GAME_REASONING_EFFORT=low",
            ),
            listOf("legacy", "legacy", "legacy"),
            listOf("high", "medium", "low"),
        )
    }

    private fun checkRouting(
        properties: List<String>,
        models: List<String>,
        efforts: List<String> = listOf("medium", "low", "low"),
    ) {
        val requests = mutableListOf<String>()
        val transport = object : OpenAiResponsesTransport {
            override fun createResponse(baseUrl: String, apiKey: String, requestBody: String): String {
                requests += requestBody
                return """{"output":[]}"""
            }
        }
        ApplicationContextRunner().withInitializer { context ->
            YamlPropertySourceLoader().load("application", ClassPathResource("application.yaml"))
                .forEach { context.environment.propertySources.addLast(it) }
        }.withBean(OpenAiResponsesTransport::class.java, Supplier { transport })
            .withUserConfiguration(
                MaterialOpenAiModels::class.java, OpenAiMaterialAiDraftProvider::class.java,
                OpenAiMaterialAnswerSuggestionProvider::class.java, MaterialHtmlGameAiService::class.java,
            )
            .withPropertyValues("PLAYSAY_AI_PROVIDER=openai", "OPENAI_API_KEY=fixture", *properties.toTypedArray())
            .run { context ->
                assertFailsWith<ProjectResponseException> {
                    context.getBean(OpenAiMaterialAiDraftProvider::class.java).draft(MaterialAiDraftInput("Title", "prompt", "en", "A1"))
                }
                assertFailsWith<ProjectResponseException> {
                    context.getBean(OpenAiMaterialAnswerSuggestionProvider::class.java).suggest(
                        MaterialAnswerSuggestionInput("Title", "en", "A1", "Words", "fillGaps", "gap", "Word?", answer = "a",
                            acceptedAnswers = emptyList(), options = emptyList()),
                    )
                }
                assertFailsWith<ProjectResponseException> {
                    context.getBean(MaterialHtmlGameAiService::class.java).analyze(MaterialHtmlGameAiInput("Title", false, "Words"))
                }
            }
        val bodies = requests.map(jacksonObjectMapper()::readTree)
        assertEquals(models, bodies.map { it["model"].asText() })
        assertEquals(efforts, bodies.map { it["reasoning"]["effort"].asText() })
    }
}
