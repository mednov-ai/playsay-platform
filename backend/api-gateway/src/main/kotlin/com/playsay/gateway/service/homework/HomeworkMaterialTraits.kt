package com.playsay.gateway.service.homework

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import java.util.UUID

data class HomeworkImageBlock(val blockId: String, val assetId: UUID?)

/** What a homework material lets the learner do, derived from its document. */
data class HomeworkMaterialTraits(
    val answerable: Boolean,
    val annotatable: Boolean,
    val imageBlocks: List<HomeworkImageBlock>,
    val gameTitles: Map<String, String?>,
) {
    val hasGame: Boolean get() = gameTitles.isNotEmpty()
    val needsLearnerInput: Boolean get() = answerable || annotatable || hasGame

    companion object {
        private val objectMapper: ObjectMapper = jacksonObjectMapper()
        private val answerableTypes = setOf("fillGaps", "multipleChoice", "matchingPairs", "freeWriting", "interactiveWorksheet")
        private val annotatableTypes = setOf("image", "generatedImage", "document", "drawingArea")
        private const val ASSET_PREFIX = "material-asset:"
        val EMPTY = HomeworkMaterialTraits(false, false, emptyList(), emptyMap())

        fun of(document: String?): HomeworkMaterialTraits {
            val root = runCatching { objectMapper.readTree(document.orEmpty()) }.getOrNull() ?: return EMPTY
            val blocks = root["pages"].items().flatMap { page -> page["blocks"].items() }
            val types = blocks.map { block -> block.path("type").asText() }
            return HomeworkMaterialTraits(
                answerable = types.any(answerableTypes::contains),
                annotatable = types.any(annotatableTypes::contains),
                imageBlocks = blocks.filter { block -> block.path("type").asText() == "image" }.mapNotNull(::imageBlock),
                gameTitles = blocks.filter { block -> block.path("type").asText() == "htmlGame" }
                    .mapNotNull { block -> block.blockId()?.let { id -> id to block.path("title").asText().takeIf(String::isNotBlank) } }
                    .toMap(),
            )
        }

        private fun imageBlock(block: JsonNode): HomeworkImageBlock? {
            val blockId = block.blockId() ?: return null
            val assetId = block.path("url").asText().takeIf { url -> url.startsWith(ASSET_PREFIX) }
                ?.removePrefix(ASSET_PREFIX)
                ?.let { value -> runCatching { UUID.fromString(value) }.getOrNull() }
            return HomeworkImageBlock(blockId, assetId)
        }

        private fun JsonNode.blockId(): String? = path("id").asText().takeIf(String::isNotBlank)
    }
}

object HomeworkEffortStates {
    const val UNKNOWN = "UNKNOWN"
    const val EMPTY = "EMPTY"
    const val HAS_WORK = "HAS_WORK"
}

object HomeworkReviewStates {
    const val AWAITING_REVIEW = "AWAITING_REVIEW"
    const val ACCEPT = "ACCEPT"
    const val RETURN = "RETURN"
}

/** Server-side judgement of whether saved homework carries any trace of work. */
object HomeworkEffortEvaluator {
    private val objectMapper: ObjectMapper = jacksonObjectMapper()

    fun evaluate(
        traits: HomeworkMaterialTraits,
        content: String?,
        gameActiveSeconds: Int,
        activeSeconds: Int,
        thresholdSeconds: Int,
    ): String {
        val root = runCatching { objectMapper.readTree(content.orEmpty()) }.getOrNull()
        val worked = hasAnswers(root) || hasAnnotations(root) ||
            (traits.hasGame && gameActiveSeconds >= thresholdSeconds) ||
            (!traits.needsLearnerInput && activeSeconds >= thresholdSeconds)
        return if (worked) HomeworkEffortStates.HAS_WORK else HomeworkEffortStates.EMPTY
    }

    fun hasAnnotations(root: JsonNode?): Boolean = root?.path("annotations")?.path("elements").items().isNotEmpty()

    private fun hasAnswers(root: JsonNode?): Boolean = root?.get("answers")?.let(::hasValue) == true

    private fun hasValue(node: JsonNode): Boolean = when {
        node.isTextual -> node.asText().isNotBlank()
        node.isNumber -> true
        node.isBoolean -> node.asBoolean()
        // The block type label is written by the editor, not by the learner.
        node.isObject -> node.properties().any { (name, value) -> name != "type" && hasValue(value) }
        node.isArray -> node.any(::hasValue)
        else -> false
    }
}

/** Elements of a JSON array, or nothing when the node is missing or is not an array. */
internal fun JsonNode?.items(): List<JsonNode> = (this as? ArrayNode)?.toList().orEmpty()
