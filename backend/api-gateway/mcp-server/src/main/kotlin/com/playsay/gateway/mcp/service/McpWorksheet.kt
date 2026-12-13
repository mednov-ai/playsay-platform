package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.mcp.error.problem
import org.springframework.stereotype.Component

@Component
internal class McpWorksheet {
    fun schema()=mapOf("schemaVersion" to 1,"layout" to "FLOW","levels" to LEVELS,"blockTypes" to listOf("text","multipleChoice","fillGaps"),
        "example" to mapOf("schemaVersion" to 1,"pages" to listOf(mapOf("id" to "p1","layout" to "FLOW","title" to "Shopping",
            "blocks" to listOf(mapOf("id" to "b1","type" to "text","title" to "Warm up","body" to "Name three fruits."),
                mapOf("id" to "b2","type" to "multipleChoice","title" to "Choose","items" to listOf(
                    mapOf("id" to "i1","prompt" to "How ___ milk?","answer" to "much","choices" to listOf("much","many")))),
                mapOf("id" to "b3","type" to "fillGaps","title" to "Complete","items" to listOf(
                    mapOf("id" to "i2","prompt" to "I ___ two apples.","answer" to "need"))))))),
        "lesson" to "Append a step with minutes and exactly one of label, materialId, or gameId + revisionId. Use the returned version.")

    fun validate(document: JsonNode) {
        exact(document, "schemaVersion", "pages")
        val version = document.path("schemaVersion")
        if (!version.isInt || version.intValue() != 1) problem("INVALID_DOCUMENT")
        val ids = hashSetOf<String>()
        for (page in list(document.path("pages"), 30)) {
            exact(page, "id", "layout", "title", "blocks")
            identify(page, ids)
            plain(page.path("title"))
            if (page.text("layout") != "FLOW") problem("INVALID_DOCUMENT")
            for (block in list(page.path("blocks"))) validateBlock(block, ids)
        }
    }

    private fun validateBlock(block: JsonNode, ids: MutableSet<String>) {
        identify(block, ids)
        plain(block.path("title"))
        val type = block.text("type")
        if (type == "text") {
            exact(block, "id", "type", "title", "body")
            plain(block.path("body"), 8000)
            return
        }
        if (type !in listOf("multipleChoice", "fillGaps")) problem("INVALID_DOCUMENT")
        exact(block, "id", "type", "title", "items")
        for (item in list(block.path("items"))) {
            identify(item, ids)
            plain(item.path("prompt"), 1000)
            val answer = plain(item.path("answer"))
            if (type == "fillGaps") exact(item, "id", "prompt", "answer") else validateChoices(item, answer)
        }
    }

    private fun validateChoices(item: JsonNode, answer: String) {
        exact(item, "id", "prompt", "answer", "choices")
        val choices = list(item.path("choices"), 12).map { plain(it) }
        if (choices.size < 2 || choices.distinct() != choices || answer !in choices) problem("INVALID_CHOICES")
    }

    private fun exact(node: JsonNode, vararg fields: String) {
        if (!node.isObject || node.fieldNames().asSequence().toSet() != fields.toSet()) problem("INVALID_DOCUMENT")
    }

    private fun plain(value: JsonNode, limit: Int = 300): String {
        if (!value.isTextual || value.asText().isBlank() || value.asText().length > limit ||
            Regex("(?i)<|>|javascript:|https?://|data:").containsMatchIn(value.asText())) problem("INVALID_DOCUMENT")
        return value.asText()
    }

    private fun identify(node: JsonNode, ids: MutableSet<String>) {
        val id = plain(node.path("id"), 100)
        if (!id.matches(Regex("[a-zA-Z0-9_-]+")) || !ids.add(id)) problem("DUPLICATE_OR_INVALID_ID")
    }

    private fun list(node: JsonNode, max: Int = 60): JsonNode {
        if (!node.isArray || node.size() !in 1..max) problem("INVALID_DOCUMENT")
        return node
    }
}
