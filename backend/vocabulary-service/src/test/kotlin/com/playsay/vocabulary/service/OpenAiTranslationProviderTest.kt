package com.playsay.vocabulary.service

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.vocabulary.dto.TranslationVariantResponse
import org.hamcrest.Matchers.containsString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.test.web.client.MockRestServiceServer
import org.springframework.test.web.client.match.MockRestRequestMatchers.content
import org.springframework.test.web.client.match.MockRestRequestMatchers.header
import org.springframework.test.web.client.match.MockRestRequestMatchers.method
import org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo
import org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess
import org.springframework.web.client.RestClient

class OpenAiTranslationProviderTest {
    @Test
    fun `extracts all dictionary variants when a reasoning item precedes the message`() {
        val builder = RestClient.builder()
        val server = MockRestServiceServer.bindTo(builder).build()
        val provider = OpenAiTranslationProvider(builder, jacksonObjectMapper(), "test-key", baseUrl, "")
        server.expect(requestTo("$baseUrl/responses"))
            .andExpect(method(HttpMethod.POST))
            .andExpect(header("Authorization", "Bearer test-key"))
            .andExpect(content().string(containsString("\"model\":\"gpt-6-luna\"")))
            .andExpect(content().string(containsString("\"max_output_tokens\":1200")))
            .andExpect(content().string(containsString("vocabulary_translation_variants")))
            .andExpect(content().string(containsString("\"effort\":\"medium\"")))
            .andExpect(content().string(containsString("\"maxItems\":3")))
            .andExpect(content().string(containsString("age-appropriate senses")))
            .andExpect(content().string(containsString("negation (not, never, etc.)")))
            .andExpect(content().string(containsString("not a literal gloss")))
            .andExpect(content().string(containsString("exact particle and preposition")))
            .andExpect(content().string(containsString("in the target language")))
            .andExpect(content().string(containsString("Do not copy the lesson sentence")))
            .andExpect(content().string(containsString("travel context")))
            .andExpect(content().string(containsString("previous meaning")))
            .andRespond(withSuccess(openAiResponse, MediaType.APPLICATION_JSON))

        val result = provider.suggest(
            sourceText = "book",
            sourceLanguage = "en",
            targetLanguage = "ru",
            context = "A travel context",
            instruction = "Show a verb meaning",
            previousTranslations = listOf("previous meaning"),
        )

        assertEquals("OPENAI", result.source)
        assertEquals(2, result.variants.size)
        assertEquals("бронировать", result.translation)
        assertEquals("verb", result.partOfSpeech)
        assertEquals("книга", result.variants[1].translation)
        server.verify()
    }

    @Test
    fun `returns unavailable without calling OpenAI when api key is blank`() {
        val builder = RestClient.builder()
        val server = MockRestServiceServer.bindTo(builder).build()
        val provider = OpenAiTranslationProvider(builder, jacksonObjectMapper(), " ", baseUrl, "gpt-6-luna")

        val result = provider.suggest("book", "en", "ru", null, null, emptyList())

        assertEquals("UNAVAILABLE", result.source)
        assertEquals(emptyList<TranslationVariantResponse>(), result.variants)
        server.verify()
    }

    @Test
    fun `rejects unsupported reasoning effort during construction`() {
        assertThrows(IllegalArgumentException::class.java) {
            OpenAiTranslationProvider(RestClient.builder(), jacksonObjectMapper(), "test-key", baseUrl, "gpt-6-luna", "quick")
        }
    }

    @Test
    fun `incomplete response cannot publish even when a partial variant parses`() {
        val builder = RestClient.builder()
        val server = MockRestServiceServer.bindTo(builder).build()
        val provider = OpenAiTranslationProvider(builder, jacksonObjectMapper(), "test-key", baseUrl, "")
        server.expect(requestTo("$baseUrl/responses"))
            .andRespond(withSuccess(openAiResponse.replace("completed", "incomplete"), MediaType.APPLICATION_JSON))

        assertEquals("UNAVAILABLE", provider.suggest("book", "en", "ru", null, null, emptyList()).source)
        server.verify()
    }

    @Test
    fun `no suitable sense leaves translation to the teacher`() {
        val builder = RestClient.builder()
        val server = MockRestServiceServer.bindTo(builder).build()
        val provider = OpenAiTranslationProvider(builder, jacksonObjectMapper(), "test-key", baseUrl, "custom-model", "low")
        server.expect(requestTo("$baseUrl/responses"))
            .andExpect(content().string(containsString("\"minItems\":0")))
            .andExpect(content().string(containsString("\"model\":\"custom-model\"")))
            .andExpect(content().string(containsString("\"effort\":\"low\"")))
            .andRespond(withSuccess("""{"status":"completed","output_text":"{\"variants\":[]}"}""", MediaType.APPLICATION_JSON))

        val result = provider.suggest("word", "en", "ru", null, null, emptyList())
        assertEquals("UNAVAILABLE", result.source)
        assertEquals(emptyList<TranslationVariantResponse>(), result.variants)
        server.verify()
    }

    private companion object {
        const val baseUrl = "https://api.openai.com/v1"
        val openAiResponse = """
            {
              "status": "completed",
              "output": [
                { "type": "reasoning", "summary": [] },
                {
                  "type": "message",
                  "content": [
                    {
                      "type": "output_text",
                      "text": "{\"variants\":[{\"translation\":\"бронировать\",\"partOfSpeech\":\"verb\",\"example\":\"Book a room.\",\"exampleTranslation\":\"Забронируй номер.\"},{\"translation\":\"книга\",\"partOfSpeech\":\"noun\",\"example\":\"Read this book.\",\"exampleTranslation\":\"Прочитай эту книгу.\"}]}"
                    }
                  ]
                }
              ]
            }
        """.trimIndent()
    }
}
