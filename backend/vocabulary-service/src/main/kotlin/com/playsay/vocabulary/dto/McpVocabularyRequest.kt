package com.playsay.vocabulary.dto

import jakarta.validation.constraints.NotBlank
import jakarta.validation.constraints.Size

data class McpVocabularyRequest(@field:NotBlank @field:Size(max = 255) val subject: String)
