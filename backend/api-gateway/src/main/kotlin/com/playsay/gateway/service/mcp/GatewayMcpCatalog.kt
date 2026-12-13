package com.playsay.gateway.service.mcp

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.entity.LessonMaterialEntity
import com.playsay.gateway.mcp.dto.*
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpCatalog
import com.playsay.gateway.repo.CatalogEnrichmentValueRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.service.NO_MODEL_CALLS
import com.playsay.gateway.service.TeacherMaterialCatalogService
import com.playsay.gateway.service.catalog.*
import java.util.UUID
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
internal class GatewayMcpCatalog(
    private val catalog: TeacherMaterialCatalogService,
    private val materials: LessonMaterialRepo,
    private val values: CatalogEnrichmentValueRepo,
    private val vocabulary: CatalogVocabulary,
    private val source: CatalogTeachingSource,
    private val mapper: ObjectMapper,
) : McpCatalog {
    override fun search(owner: UUID, query: McpCatalogQuery): List<McpCatalogItem> {
        val q = MaterialCatalogQuery(
            mode = if (query.unsorted) "UNSORTED" else "SEARCH", category = "STUDY",
            owner = if (query.unsorted) "OWNED" else "ALL",
            query = query.query, level = query.level, topic = query.topic,
            grammar = query.grammar, purpose = query.purpose, skill = query.skill, activity = query.activity,
            offset = query.page * 20, limit = 20,
        )
        return catalog.listForTeacher(owner, q).items.map { item ->
            val tags = item.values.groupBy({ it.field }, { if (it.field == "LEVEL") it.labelEn else it.concept })
            McpCatalogItem(item.id, item.title, item.updatedAt, tags["LEVEL"]?.firstOrNull(),
                tags["PURPOSE"]?.firstOrNull(), tags, item.unsortedReason)
        }
    }

    private fun owned(owner: UUID, id: UUID, lock: Boolean = false): LessonMaterialEntity {
        val row = if (lock) materials.lockById(id) else materials.findById(id).orElse(null)
        if (row == null || row.ownerTeacherUserId != owner || row.status == "ARCHIVED" || row.isLessonMaterial) problem("NOT_FOUND")
        val kind = mapper.readTree(row.sourceMeta).path("kind").asText()
        if (kind.startsWith("LIVE_LESSON_")) problem("NOT_FOUND")
        return row
    }

    override fun requireOwner(owner: UUID, id: UUID) {
        owned(owner, id)
    }

    private data class Snapshot(
        val revision: String,
        val labels: List<CatalogEnrichmentValue>,
        val pictures: List<TeachingImage>,
    ) {
        fun visible() = labels.filter { it.pageId.isEmpty() && it.source != "REJECTED" }
            .groupBy({ it.field }, { if (it.field == "LEVEL") it.labelEn else it.concept })
    }

    private fun snapshot(row: LessonMaterialEntity): Snapshot {
        val labels = values.list(row.id, true)
        val pictures = source.approvedPicturesForReview(row)
            .distinctBy { it.approvedHash }
        // Editing labels and withdrawing a picture do not necessarily change lesson_material.updated_at.
        val version = listOf(row.id.toString(), row.updatedAt.toString(), labels.map { it.revision }, pictures.map { it.approvedHash })
        return Snapshot(catalogDigest(mapper.writeValueAsBytes(version)), labels, pictures)
    }

    @Transactional(readOnly = true)
    override fun review(owner: UUID, id: UUID): McpCatalogReview {
        val row = owned(owner, id)
        val state = snapshot(row)
        val prompts = mapper.readTree(row.document).path("pages").asSequence()
            .flatMap { it.path("blocks").asSequence() }.flatMap { teachingText(it).asSequence() }
            .take(24).map { it.take(320) }.toList()
        val allowed = vocabulary.allowed().mapValues { it.value.sorted() } +
            mapOf("PURPOSE" to CatalogConcepts.purposes.keys.toList(), "LEVEL" to CatalogConcepts.levels)
        return McpCatalogReview(id, row.title, state.revision, prompts, state.visible(), allowed, state.pictures.size)
    }

    override fun picture(owner: UUID, id: UUID, revision: String, index: Int): McpCatalogPicture {
        val state = snapshot(owned(owner, id))
        if (state.revision != revision) problem("VERSION_CONFLICT")
        val picture = state.pictures.getOrNull(index) ?: problem("NOT_FOUND")
        val uri = source.content(picture).image ?: problem("NOT_FOUND")
        if (snapshot(owned(owner, id)).revision != revision) problem("VERSION_CONFLICT")
        if (uri.length > 4_000_000) problem("SIZE_LIMIT")
        return McpCatalogPicture(uri.substringAfter("data:").substringBefore(";"), uri.substringAfter("base64,"))
    }

    @Transactional
    override fun apply(owner: UUID, id: UUID, change: McpCatalogChange): McpCatalogResult {
        val row = owned(owner, id, lock = true)
        val state = snapshot(row)
        if (state.revision != change.revision) problem("VERSION_CONFLICT")
        val proposed = proposedLabels(change)
        proposed.forEach { label ->
            val previous = state.labels.firstOrNull {
                it.pageId.isEmpty() && it.field == label.field && (label.field == "PURPOSE" || it.concept == label.concept)
            }
            if (previous?.source in setOf("TEACHER", "REJECTED", "STRUCTURE")) problem("TEACHER_DECISION", label.field)
            if (label.field == "PURPOSE") values.setPurpose(id, label, owner) else values.save(id, label, owner)
        }
        // The last MCP label can be replaced manually. Keep the processing policy independent of labels.
        val meta = mapper.readTree(row.sourceMeta) as? com.fasterxml.jackson.databind.node.ObjectNode ?: problem("INVALID_SOURCE")
        row.sourceMeta = mapper.writeValueAsString(meta.put("policy", NO_MODEL_CALLS))
        val saved = snapshot(row)
        return McpCatalogResult(id, saved.revision, saved.visible())
    }

    private fun proposedLabels(change: McpCatalogChange): List<CatalogEnrichmentValue> = buildList {
        change.purpose?.let { code ->
            val labels = CatalogConcepts.purposes[code] ?: problem("INVALID_FIELD", "purpose")
            add(label("PURPOSE", code, labels.first, labels.second))
        }
        change.level?.let { level ->
            if (!CatalogConcepts.validLevel(level)) problem("INVALID_FIELD", "level")
            add(label("LEVEL", "cefr", level, level))
        }
        if (change.tags.isNotEmpty()) {
            val entries = vocabulary.entries().associateBy { it.field to it.concept }
            change.tags.forEach { (field, code) ->
                val entry = entries[field to code] ?: problem("INVALID_FIELD", field.lowercase())
                add(label(field, code, entry.labelEn, entry.labelRu))
            }
        }
    }

    private fun label(field: String, concept: String, en: String, ru: String) =
        CatalogEnrichmentValue("", field, concept, en, ru, "", "", "MCP")
}
