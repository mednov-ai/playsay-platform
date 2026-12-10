package com.playsay.gateway.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.playsay.gateway.dto.MaterialAssetResponse
import com.playsay.gateway.repo.LessonMaterialRow
import java.util.UUID
import org.springframework.stereotype.Component
import org.springframework.web.util.UriComponentsBuilder

@Component
class CatalogPreviewAssets(private val assets: MaterialAssetService) {
    fun list(material: LessonMaterialRow, lessonId: UUID?, participant: String?): List<MaterialAssetResponse> {
        val ids = displayReferences(material.document)
        return assets.list(material.id).filter { it.id in ids && it.kind in displayKinds && it.contentUrl != null }.map { asset ->
            val contentUrl = UriComponentsBuilder.fromPath("/api/material-catalog/{material}/assets/{asset}/content")
                .queryParam("display", true)
            if (lessonId != null) contentUrl.queryParam("lessonId", lessonId)
            if (participant != null) contentUrl.queryParam("participantSubject", participant)
            asset.copy(storageKey = null, externalUrl = null, metadata = JsonNodeFactory.instance.objectNode(),
                contentUrl = contentUrl.encode().buildAndExpand(material.id, asset.id).toUriString())
        }
    }

    fun linked(material: LessonMaterialRow, asset: UUID): Boolean =
        asset in displayReferences(material.document) && assets.findAssets(material.id).any { it.id == asset && it.kind in displayKinds }

    private fun displayReferences(document: String): Set<UUID> {
        val pages = json.readTree(document).path("pages")
        return buildSet {
            for (page in pages) for (block in page.path("blocks")) {
                listOf("sourceAsset","url","gameIconUrl").forEach { field -> reference(block.path(field))?.let(::add) }
                block.path("pairs").forEach { pair -> reference(pair.path("imageUrl"))?.let(::add) }
                if (block.path("type").asText() == "document") {
                    parseId(block.path("documentAssetId").asText())?.let(::add)
                }
            }
        }
    }

    private fun reference(node: JsonNode): UUID? = node.asText().trim().takeIf { it.startsWith("material-asset:") }
        ?.removePrefix("material-asset:")?.let(::parseId)

    private fun parseId(text: String): UUID? = runCatching { UUID.fromString(text) }.getOrNull()

    private companion object {
        val json = com.fasterxml.jackson.module.kotlin.jacksonObjectMapper()
        val displayKinds = setOf("UPLOADED_IMAGE","GENERATED_IMAGE","WORKSHEET_PAGE","VIDEO_THUMBNAIL","DOCUMENT_DISPLAY","HTML_GAME")
    }
}
