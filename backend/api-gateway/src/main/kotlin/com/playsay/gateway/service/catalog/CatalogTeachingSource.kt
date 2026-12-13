package com.playsay.gateway.service.catalog

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.entity.LessonMaterialEntity
import com.playsay.gateway.entity.MaterialAssetEntity
import com.playsay.gateway.repo.MaterialAssetRepo
import com.playsay.gateway.service.MaterialObjectStorage
import com.playsay.gateway.service.NO_MODEL_CALLS
import org.springframework.core.io.ClassPathResource
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Component
import java.security.MessageDigest
import java.util.UUID

internal fun catalogDigest(bytes: ByteArray): String = java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

internal data class TeachingImage(val key: String, val mime: String, val approvedHash: String?, val sheet: Int = -1)
internal data class TeachingPage(
    val id: String, val text: String, val images: List<TeachingImage>,
    /** The page has a built-in exercise whose block type already names the activity. */
    val structured: Boolean = false,
    /** Learners only choose or match answers on this page and never write their own. */
    val choiceOnly: Boolean = false,
)
internal data class TeachingSource(val pages: List<TeachingPage>, val reason: String? = null) {
    fun signature(): String = catalogDigest(jacksonObjectMapper().writeValueAsBytes(pages))
}

private val structuredBlocks = setOf("fillGaps", "matchingPairs", "multipleChoice", "flashcards")

private fun typedAnswer(block: JsonNode): Boolean = when (block.path("type").asText()) {
    "freeWriting" -> true
    "fillGaps" -> block.path("items").any { item ->
        // The same default as scoring: without an explicit mode, options mean a choice and their absence means typing.
        val mode = item.path("gapMode").asText("").ifBlank { if (item.path("options").isEmpty) "typed" else "singleChoice" }
        mode !in setOf("singleChoice", "wordBank")
    }
    "interactiveWorksheet" -> block.path("groups").any { it.path("gapMode").asText() in setOf("TYPED", "FORM_TRANSFORM") }
    else -> false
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

private val markup = Regex("<[^>]+>")
private val gap = Regex("␣|_{2,}|…|\\.{3}")

/** Up to two lines that let a teacher recognise a text exercise: its first permitted line and the first one with a gap. */
internal fun catalogTaskExcerpt(document: String): String? {
    val pages = runCatching { jacksonObjectMapper().readTree(document) }.getOrNull()?.path("pages") ?: return null
    val lines = pages.asSequence().flatMap { it.path("blocks").asSequence() }.flatMap { teachingText(it).asSequence() }
        .map { it.replace(markup, " ").replace(Regex("\\s+"), " ").trim() }.filter { it.isNotEmpty() }.take(60).toList()
    return listOfNotNull(lines.firstOrNull(), lines.firstOrNull(gap::containsMatchIn)).distinct()
        .joinToString("\n") { it.take(120) }.ifEmpty { null }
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
        // Also checked on a leased task immediately before classification and at completion.
        if (material.sourceMeta.contains(NO_MODEL_CALLS)) return TeachingSource(emptyList(), NO_MODEL_CALLS)
        return try { read(material) } catch (_: JsonProcessingException) {
            TeachingSource(emptyList(),"INVALID_SOURCE")
        }
    }

    // A teacher can explicitly share a reviewed picture with their MCP client. Never submit it to a worker.
    internal fun approvedPicturesForReview(material: LessonMaterialEntity): List<TeachingImage> = try {
        read(material).pages.flatMap { it.images }.filter { it.approvedHash != null && it.sheet < 0 }
    } catch (_: JsonProcessingException) {
        emptyList()
    }

    private fun read(material: LessonMaterialEntity): TeachingSource {
        val origin = json.readTree(material.sourceMeta)
        val lessonSource = origin.path("kind").asText().startsWith("LIVE_LESSON_")
        val excluded = exclusion(material, origin, lessonSource)
        if (excluded != null) return TeachingSource(emptyList(), excluded)
        val allowed = assets.findByMaterialId(material.id).filter { it.kind in allowedKinds }
        val approvals = approvals(material, allowed)
        val withheld = excludedAssets(material.id)
        val eligible = allowed.filter { it.id !in withheld }.associate { it.id to confirmedInputs(it, approvals) }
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

    /** An editor's exclusion outranks every confirmation, including one given to a copy with the same content. */
    private fun excludedAssets(materialId: UUID): Set<UUID> = jdbc.query(
        """select a.id from material_asset a where a.material_id=? and exists (select 1 from catalog_enrichment_excluded_asset e
           where e.asset_id=a.id or e.content_sha256=a.catalog_sha256)""",
        { r, _ -> r.getObject(1, UUID::class.java) }, materialId,
    ).toSet()

    internal fun excludedContent(sha256: String): Boolean = jdbc.queryForObject(
        "select count(*) from catalog_enrichment_excluded_asset where content_sha256=?", Int::class.java, sha256) != 0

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
        if (text.isBlank() && images.isEmpty()) return null
        val types = blocks.map { it.path("type").asText() }
        val structured = types.any { it in structuredBlocks }
        val exercise = structured || "interactiveWorksheet" in types
        return TeachingPage(id, text, images, structured, exercise && blocks.none(::typedAnswer))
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
        val digest = catalogDigest(obj.bytes)
        if ((image.approvedHash != null && digest != image.approvedHash) || excludedContent(digest)) return TeachingContent()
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
