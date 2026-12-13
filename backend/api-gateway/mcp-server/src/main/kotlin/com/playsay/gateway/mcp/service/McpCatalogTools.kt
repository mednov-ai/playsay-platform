package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.mcp.dto.McpCatalogChange
import com.playsay.gateway.mcp.dto.McpCatalogQuery
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpCatalog
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class McpCatalogTools(private val catalog: McpCatalog) {
    fun invoke(owner: UUID, name: String, args: JsonNode): Any? = when (name) {
        "search_materials" -> if (args.has("type")) {
            // Keep the original exact document-block filter for older clients.
            if (listOf("grammar", "purpose", "skill", "activity").any { args.has(it) }) problem("INVALID_FIELD", "type")
            null
        } else search(owner, args, false)
        "get_unclassified_materials" -> search(owner, args, true)
        "get_material_for_classification" -> catalog.review(owner, args.uuid("materialId"))
        "get_material_picture" -> {
            if (!args.path("confirmed").asBoolean()) problem("CONFIRM_PICTURE")
            catalog.picture(owner, args.uuid("materialId"), args.text("revision"), args.path("index").asInt())
        }
        in writes -> change(owner, args)
        else -> null
    }

    fun reauthorize(owner: UUID, name: String, args: JsonNode) {
        if (name in writes) catalog.requireOwner(owner, args.uuid("materialId"))
    }

    private fun search(owner: UUID, a: JsonNode, unsorted: Boolean) = catalog.search(owner, McpCatalogQuery(
        a.get("query")?.asText(), a.get("topic")?.asText(), a.get("level")?.asText(),
        a.get("purpose")?.asText(), a.get("grammar")?.asText(), a.get("skill")?.asText(),
        a.get("activity")?.asText(), a.path("page").asInt().coerceAtMost(100000), unsorted,
    ))

    private fun change(owner: UUID, a: JsonNode): Any {
        if (!a.path("confirmed").asBoolean()) problem("CONFIRM_CLASSIFICATION")
        val tags = listOf("topic", "grammar", "skill").filter(a::has).associate { it.uppercase() to a.text(it) }
        val update = McpCatalogChange(a.text("revision"), a.get("purpose")?.asText(), a.get("level")?.asText(), tags)
        if (tags.isEmpty() && update.purpose == null && update.level == null) problem("MISSING_FIELD", "topic")
        return catalog.apply(owner, a.uuid("materialId"), update)
    }

    private companion object {
        val writes = setOf("classify_material", "update_material_tags", "suggest_material_level")
    }
}
