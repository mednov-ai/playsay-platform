package com.playsay.gateway.service.catalog

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.entity.LessonMaterialEntity
import com.playsay.gateway.entity.MaterialAssetEntity
import com.playsay.gateway.repo.MaterialAssetRepo
import com.playsay.gateway.service.MaterialObjectStorage
import org.springframework.core.io.ClassPathResource
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Component
import java.security.MessageDigest
import java.util.UUID

internal fun catalogDigest(bytes: ByteArray): String = java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

internal data class TeachingImage(val key: String, val mime: String, val approvedHash: String?, val sheet: Int = -1)
internal data class TeachingPage(val id: String, val text: String, val images: List<TeachingImage>)
internal data class TeachingSource(val pages: List<TeachingPage>, val reason: String? = null) {
    fun signature(): String = catalogDigest(jacksonObjectMapper().writeValueAsBytes(pages))
}

// Only student-facing authored prompts enter the classifier. Never traverse arbitrary JSON descendants.
internal fun teachingText(block: JsonNode): List<String> {
    val text = when (block.path("type").asText()) {
        "text" -> listOf(block.path("body"))
        "freeWriting", "speakingPrompt" -> listOf(block.path("prompt"))
        "multipleChoice", "fillGaps" -> listOf(block.path("prompt")) + block.path("items").take(24).map { it.path("prompt") }
        "matchingPairs", "flashcards" -> listOf(block.path("prompt"))
        "interactiveWorksheet" -> block.path("groups").take(24).map { it.path("instruction") }
        else -> emptyList()
    }
    return text.filter { it.isTextual }.map { it.asText().trim() }
        .filter { it.isNotEmpty() && !protectedTeachingText.containsMatchIn(it) }.map { it.take(1024) }
}

private val protectedTeachingText = ClassPathResource("material-catalog/protected-teaching-text.regex")
    .inputStream.bufferedReader().use { Regex(it.readText().trim()) }

@Component
class CatalogTeachingSource(
    private val assets: MaterialAssetRepo,
    private val storage: MaterialObjectStorage,
    private val jdbc: JdbcTemplate,
) {
    private val json = jacksonObjectMapper()

    internal fun extract(material: LessonMaterialEntity): TeachingSource {
        return try { read(material) } catch (_: JsonProcessingException) {
            TeachingSource(emptyList(),"INVALID_SOURCE")
        }
    }

    private fun read(material: LessonMaterialEntity): TeachingSource {
        val origin = json.readTree(material.sourceMeta)
        val lessonSource = origin.path("kind").asText().startsWith("LIVE_LESSON_")
        val excluded = exclusion(material, origin, lessonSource)
        if (excluded != null) return TeachingSource(emptyList(), excluded)
        val allowed = assets.findByMaterialId(material.id).filter { it.kind in allowedKinds }
        val approvals = approvals(material, allowed)
        val eligible = allowed.associate { it.id to confirmedInputs(it, approvals) }
        val pages = json.readTree(material.document).path("pages").mapNotNull { page ->
            readPage(page, lessonSource, eligible)
        }
        return TeachingSource(pages, if (pages.isEmpty()) "NO_ELIGIBLE_INPUT" else null)
    }

    private fun exclusion(material: LessonMaterialEntity, origin: JsonNode, live: Boolean): String? {
        if (material.ownerTeacherUserId == null) return "UNVERIFIED_ORIGIN"
        if (!live) {
            val approvedOrigin = origin.path("kind").asText() in setOf("MANUAL", "AI_GENERATED", "WORKSHEET_PHOTO_IMPORT")
            return if (material.isLessonMaterial || !approvedOrigin) "UNVERIFIED_ORIGIN" else null
        }
        val lessonId = uuid(origin.path("sourceLessonId").asText()) ?: return "UNVERIFIED_ORIGIN"
        val status = jdbc.query("select status from lesson where id=?", { row, _ -> row.getString(1) }, lessonId).singleOrNull()
        return when (status) {
            "COMPLETED" -> null
            "IN_PROGRESS", "SCHEDULED" -> "LESSON_PENDING"
            else -> "UNVERIFIED_ORIGIN"
        }
    }

    private fun approvals(material: LessonMaterialEntity, allowed: List<MaterialAssetEntity>): Map<UUID, String> {
        val ids = allowed.flatMap { listOfNotNull(it.id, uuid(json.readTree(it.metadata).path("copiedFromAssetId").asText())) }.distinct()
        return ids.chunked(128).flatMap { batch ->
            val placeholders = batch.joinToString(",") { "?" }
            jdbc.query(
                """select c.asset_id,c.content_sha256 from catalog_enrichment_clean_asset c
                   join material_asset a on a.id=c.asset_id join lesson_material m on m.id=a.material_id
                   where c.asset_id in ($placeholders) and (m.id=? or m.owner_teacher_user_id=?) and m.status<>'ARCHIVED'""",
                { r, _ -> r.getObject(1, UUID::class.java) to r.getString(2) }, *batch.toTypedArray(), material.id, material.ownerTeacherUserId,
            )
        }.toMap()
    }

    private fun confirmedInputs(asset: MaterialAssetEntity, approvals: Map<UUID, String>): List<TeachingImage> {
        val key = asset.storageKey ?: return emptyList()
        val metadata = json.readTree(asset.metadata)
        val mime = metadata.path("mimeType").asText()
        if (mime !in allowedTypes || metadata.path("byteSize").asLong() !in 1..maxBytes(asset.kind)) return emptyList()
        // Reuse an owner's attestation only for the same recorded source and independently matching bytes.
        val approved = approvals[asset.id] ?: approvals[uuid(metadata.path("copiedFromAssetId").asText())]
        if (approved == null && !(asset.provider == "AI" && asset.kind == "GENERATED_IMAGE")) return emptyList()
        if (asset.kind != "DOCUMENT_DISPLAY") return listOf(TeachingImage(key, mime, approved))
        return (0 until metadata.path("pageManifest").size().coerceAtMost(50)).map { TeachingImage(key, mime, approved, it) }
    }

    private fun readPage(page: JsonNode, lesson: Boolean, assets: Map<UUID,List<TeachingImage>>): TeachingPage? {
        val id = page.path("id").asText("")
        if (id.isBlank() || id.length > 160) return null
        val blocks = page.path("blocks")
        val text = if (lesson) "" else blocks.flatMap(::teachingText).joinToString("\n").take(8000)
        val images = blocks.flatMap { block ->
            val document = block.path("type").asText() == "document"
            references(block).flatMap { ref ->
                assets[uuid(ref.removePrefix("material-asset:"))].orEmpty().filter { (it.sheet >= 0) == document }
            }
        }.distinct()
        return if (text.isBlank() && images.isEmpty()) null else TeachingPage(id, text, images)
    }

    private fun references(block: JsonNode): List<String> = when (block.path("type").asText()) {
        "document" -> listOf(block.path("documentAssetId").asText("").ifBlank { block.path("url").asText("") })
        else -> catalogTeachingImageReferences(block)
    }

    private fun uuid(text: String) = runCatching { UUID.fromString(text) }.getOrNull()

    internal fun content(image: TeachingImage): TeachingContent {
        val obj = storage.getObject(image.key)
        val limit = if (image.sheet >= 0) maxBytes("DOCUMENT_DISPLAY") else MAX_INPUT_BYTES
        if (obj.bytes.size !in 1..limit || obj.contentType.substringBefore(';') != image.mime) return TeachingContent()
        if (image.approvedHash != null && catalogDigest(obj.bytes) != image.approvedHash) return TeachingContent()
        val content = CatalogDisplayContent.read(obj.bytes,image.mime,image.sheet)
        return if (protectedTeachingText.containsMatchIn(content.text)) TeachingContent() else content
    }

    companion object {
        internal const val MAX_INPUT_BYTES = 20 * 1024 * 1024
        internal val allowedKinds = setOf("GENERATED_IMAGE", "UPLOADED_IMAGE", "DOCUMENT_DISPLAY", "WORKSHEET_PAGE")
        internal val allowedTypes = setOf("image/jpeg","image/png","image/webp", CatalogDisplayContent.PPTX_MIME)
        internal fun maxBytes(kind: String) = if (kind == "DOCUMENT_DISPLAY") 64 * 1024 * 1024 else MAX_INPUT_BYTES
    }
}
