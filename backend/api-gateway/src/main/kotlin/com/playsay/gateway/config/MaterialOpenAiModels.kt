package com.playsay.gateway.config

import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component

@Component
class MaterialOpenAiModels(
    @param:Value("\${playsay.ai.openai.model:}") legacy: String,
    @param:Value("\${playsay.ai.openai.models.material-draft:}") draft: String = "",
    @param:Value("\${playsay.ai.openai.models.answer-suggestion:}") answers: String = "",
    @param:Value("\${playsay.ai.openai.models.html-game-metadata:}") metadata: String = "",
) {
    val materialDraft = resolve(draft, legacy, "gpt-6.2-sol")
    val answerSuggestion = resolve(answers, legacy, "gpt-6.1-terra")
    val htmlGameMetadata = resolve(metadata, legacy, "gpt-6.1-terra")

    private fun resolve(override: String, legacy: String, default: String): String =
        override.trim().ifEmpty { legacy.trim().ifEmpty { default } }
}
