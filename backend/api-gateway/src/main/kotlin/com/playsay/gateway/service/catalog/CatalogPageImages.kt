package com.playsay.gateway.service.catalog

import com.fasterxml.jackson.databind.JsonNode

internal fun catalogTeachingImageReferences(block: JsonNode): List<String> = when (block.path("type").asText()) {
    "image", "generatedImage" -> listOf(block.path("url").asText(""))
    "interactiveWorksheet" -> listOf(block.path("sourceAsset").asText(""))
    "matchingPairs" -> block.path("pairs").map { it.path("imageUrl").asText("") }
    else -> emptyList()
}.filter { it.startsWith("material-asset:") }
