package com.playsay.gateway.service.catalog

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.dto.CatalogEnrichmentEdit
import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.CatalogEnrichmentValueRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.MaterialAssetRepo
import com.playsay.gateway.service.LessonMaterialCatalogService
import com.playsay.gateway.service.ScheduledLessonAuthorizationService
import com.playsay.gateway.service.MaterialObjectStorage
import com.playsay.gateway.utils.MetaData
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import java.util.UUID

@Service
@Suppress("LongParameterList")
class CatalogEnrichmentEditor(
    private val catalog: LessonMaterialCatalogService,
    private val materials: LessonMaterialRepo,
    private val assets: MaterialAssetRepo,
    private val values: CatalogEnrichmentValueRepo,
    private val jdbc: JdbcTemplate,
    private val storage: MaterialObjectStorage,
    private val lessons: ScheduledLessonAuthorizationService,
    transactionManager: PlatformTransactionManager,
    private val vocabulary: CatalogVocabulary,
    private val titles: CatalogTitles,
    private val clock: java.time.Clock,
) {
    private val json = jacksonObjectMapper()
    private val transaction = TransactionTemplate(transactionManager)

    fun concepts(actor: JwtAuthenticationToken): Map<String,List<String>> {
        catalog.requireMaterialManager(actor)
        return vocabulary.allowed().mapValues { it.value.sorted() }
    }

    @Transactional(readOnly = true)
    fun list(actor: JwtAuthenticationToken, id: UUID): List<CatalogEnrichmentValue> {
        catalog.requireMaterialManager(actor)
        val m = catalog.get(actor, id)
        requireLessonAccess(actor, m.sourceMeta)
        val editor = actor.authorities.any { it.authority == MetaData.Authorities.ADMIN } || m.ownerTeacherUserId == catalog.currentUserId(actor)
        val pages = m.document.path("pages").map { it.path("id").asText() }.toSet()
        return values.list(id, editor).filter { it.pageId.isEmpty() || it.pageId in pages }
    }

    @Transactional
    fun edit(actor: JwtAuthenticationToken, id: UUID, request: CatalogEnrichmentEdit): List<CatalogEnrichmentValue> {
        val material = lockEditable(actor, id)
        val pages = json.readTree(material.document).path("pages").map { it.path("id").asText() }.toSet()
        validateEdit(request, pages)
        val current = values.list(id, true).singleOrNull { it.pageId == request.pageId && it.field == request.field && it.concept == request.concept }
        if (current == null || current.revision != request.expectedRevision) conflict()
        val newConcept = request.replacementConcept ?: request.concept
        if (!CatalogConcepts.validKey(request.field, newConcept, vocabulary.allowed()) || (request.reject && newConcept != request.concept)) invalid()
        val editor = catalog.currentUserId(actor)
        if (newConcept != request.concept) values.save(id, current.copy(source="REJECTED"), editor)
        values.save(id, CatalogEnrichmentValue(request.pageId, request.field, newConcept, request.labelEn.trim(),
            request.labelRu.trim(), request.evidence, request.evidencePageId, if (request.reject) "REJECTED" else "TEACHER"), editor)
        if (request.pageId.isNotEmpty()) values.refreshMaterialSummary(id, pages)
        return values.list(id, true).filter { it.pageId.isEmpty() || it.pageId in pages }
    }

    /** Puts the whole material into one storefront department; later analysis does not move it. */
    @Transactional
    fun setPurpose(actor: JwtAuthenticationToken, id: UUID, purpose: String) {
        val (labelEn, labelRu) = CatalogConcepts.purposes[purpose] ?: invalid()
        lockEditable(actor, id)
        values.setPurpose(id, CatalogEnrichmentValue("", "PURPOSE", purpose, labelEn, labelRu, "", "", "TEACHER"), catalog.currentUserId(actor))
    }

    private fun validateEdit(request: CatalogEnrichmentEdit, pages: Set<String>) {
        // The department has its own action, which keeps it single.
        if (request.field == "PURPOSE") invalid()
        if (!CatalogConcepts.validKey(request.field, request.concept, vocabulary.allowed())) invalid()
        if (listOf(request.pageId, request.evidencePageId).any { it.length > 160 || (it.isNotEmpty() && it !in pages) }) invalid()
        if (listOf(request.labelEn,request.labelRu).any { it.length > 240 } || request.evidence.length > 480) invalid()
        if (request.reject) return
        if (listOf(request.labelEn,request.labelRu).any(String::isBlank)) invalid()
        if (request.field == "LEVEL" && (!CatalogConcepts.validLevel(request.labelEn) || request.labelEn != request.labelRu)) invalid()
    }

    /** Confirms every current automatic value in one action, provided they are exactly the ones the editor saw. */
    @Transactional
    fun confirmAll(actor: JwtAuthenticationToken, id: UUID, request: com.playsay.gateway.dto.CatalogConfirmRequest): List<CatalogEnrichmentValue> {
        val material = lockEditable(actor, id)
        val pages = json.readTree(material.document).path("pages").map { it.path("id").asText() }.toSet()
        val current = values.list(id, true).filter { it.pageId.isEmpty() || it.pageId in pages }
        val automatic = current.filter { it.source == "AI" }
        if (automatic.map { it.revision }.toSet() != request.revisions.toSet()) conflict()
        values.confirm(id, automatic, catalog.currentUserId(actor))
        return values.list(id, true).filter { it.pageId.isEmpty() || it.pageId in pages }
    }

    /** Accepts, edits or rejects the suggested title; the material keeps its ID, links, assignments and history. */
    @Transactional
    fun decideTitle(actor: JwtAuthenticationToken, id: UUID, request: com.playsay.gateway.dto.CatalogTitleDecision): String {
        val material = lockEditable(actor, id)
        if (material.title != request.expectedTitle) conflict()
        val suggestion = titles.current(id)
        val next = when (request.action) {
            "REJECT" -> {
                if (suggestion == null) conflict()
                titles.decided(id, rejected = true)
                return material.title
            }
            "ACCEPT" -> request.title?.takeIf { suggestion != null && it in suggestion.toList() } ?: conflict()
            "EDIT" -> request.title?.trim()?.takeIf { it.length in 1..160 } ?: invalid()
            else -> invalid()
        }
        val previous = material.updatedAt
        material.title = next
        material.updatedAt = clock.instant()
        materials.saveAndFlush(material)
        // Classification and image indexing depend on pages only, so a rename keeps their completed results current.
        val now = java.sql.Timestamp.from(material.updatedAt)
        val before = java.sql.Timestamp.from(previous)
        jdbc.update("update catalog_enrichment_job set observed_at=? where material_id=? and observed_at=? and state='DONE'", now, id, before)
        jdbc.update("update material_catalog_image_checkpoint set observed_at=? where material_id=? and observed_at=?", now, id, before)
        titles.decided(id, rejected = false)
        return next
    }

    /**
     * Applies one controlled value to every selected material the editor may change. The whole request is one
     * transaction: a failure leaves every material unchanged.
     */
    @Transactional
    fun bulk(actor: JwtAuthenticationToken, request: com.playsay.gateway.dto.CatalogBulkEdit): com.playsay.gateway.dto.CatalogBulkResult {
        catalog.requireMaterialManager(actor)
        val ids = request.materialIds.distinct()
        val (entry, replacement) = bulkTarget(request, ids.size)
        val editor = catalog.currentUserId(actor)
        val admin = actor.authorities.any { it.authority == MetaData.Authorities.ADMIN }
        val changed = mutableListOf<UUID>(); val unchanged = mutableListOf<UUID>(); val skipped = mutableListOf<UUID>()
        for (id in ids.sorted()) {
            val material = materials.lockById(id)
            val editable = material != null && material.status != "ARCHIVED" && (admin || material.ownerTeacherUserId == editor) &&
                runCatching { requireLessonAccess(actor, json.readTree(material.sourceMeta)) }.isSuccess
            when {
                !editable -> skipped += id
                BulkChange(id, material!!, request.field, editor).apply(request.operation, entry, replacement) -> changed += id
                else -> unchanged += id
            }
        }
        return com.playsay.gateway.dto.CatalogBulkResult(changed, unchanged, skipped)
    }

    /** Validates a bulk request and resolves its controlled value and, for REPLACE, the replacement value. */
    private fun bulkTarget(
        request: com.playsay.gateway.dto.CatalogBulkEdit, count: Int,
    ): Pair<com.playsay.gateway.dto.CatalogVocabularyEntry, com.playsay.gateway.dto.CatalogVocabularyEntry?> {
        val entry = vocabulary.entry(request.field, request.concept)
        val replacement = request.replacementConcept?.let { vocabulary.entry(request.field, it) ?: invalid() }
        val shapeValid = count in 1..100 && request.field in CatalogConcepts.controlled && entry != null &&
            request.operation in setOf("ADD", "REPLACE", "REMOVE")
        if (!shapeValid || (request.operation == "REPLACE") != (replacement != null) || replacement?.concept == entry!!.concept) invalid()
        return entry to replacement
    }

    /** One material's change inside a bulk edit; [apply] reports whether anything was written. */
    private inner class BulkChange(
        private val id: UUID,
        private val material: com.playsay.gateway.entity.LessonMaterialEntity,
        private val field: String,
        private val editor: UUID,
    ) {
        private val current = values.list(id, true)

        fun apply(
            operation: String, entry: com.playsay.gateway.dto.CatalogVocabularyEntry,
            replacement: com.playsay.gateway.dto.CatalogVocabularyEntry?,
        ): Boolean = when (operation) {
            "ADD" -> addTeacherValue(entry)
            "REMOVE" -> present(entry.concept).also { if (it) reject(entry.concept) }
            else -> present(entry.concept).also { if (it) { reject(entry.concept); addTeacherValue(replacement!!) } }
        }

        private fun state(concept: String) = current.filter { it.field == field && it.concept == concept }

        private fun present(concept: String) =
            state(concept).any { it.source != "REJECTED" } || legacyTag(material, field, concept)

        private fun addTeacherValue(target: com.playsay.gateway.dto.CatalogVocabularyEntry): Boolean {
            if (state(target.concept).any { it.pageId.isEmpty() && it.source in setOf("TEACHER", "MCP") }) return false
            values.save(id, CatalogEnrichmentValue("", target.field, target.concept, target.labelEn, target.labelRu, "", "", "TEACHER"), editor)
            return true
        }

        private fun reject(concept: String) {
            state(concept).filter { it.source != "REJECTED" }.forEach { values.save(id, it.copy(source = "REJECTED", revision = ""), editor) }
            if (state(concept).none { it.pageId.isEmpty() }) {
                values.save(id, CatalogEnrichmentValue("", field, concept, concept, concept, "", "", "REJECTED"), editor)
            }
        }
    }

    private fun legacyTag(material: com.playsay.gateway.entity.LessonMaterialEntity, field: String, concept: String): Boolean {
        val tags = when (field) { "TOPIC" -> material.topicTags; "SKILL" -> material.skillTags; else -> return false }
        val entry = vocabulary.entry(field, concept) ?: return false
        val names = (entry.synonyms + entry.concept + entry.labelEn.lowercase() + entry.labelRu.lowercase()).toSet()
        return runCatching { json.readTree(tags) }.getOrNull()?.any { it.asText().trim().lowercase() in names } == true
    }

    fun requireEditor(actor: JwtAuthenticationToken) = catalog.requireMaterialManager(actor)

    fun confirmClean(actor: JwtAuthenticationToken, id: UUID, assetId: UUID, expectedSha256: String) {
        if (!decideFile(actor, id, assetId, expectedSha256, exclude = false)) conflict()
    }

    /** Multi-page documents need their own full review, so a screenful of pictures never includes them. */
    fun decidePicture(actor: JwtAuthenticationToken, file: com.playsay.gateway.dto.CatalogFileDecision): String {
        val kind = assets.findById(file.assetId).orElse(null)?.kind
        if (kind == null || kind == "DOCUMENT_DISPLAY") invalid()
        val exclude = file.decision == "EXCLUDE"
        val stored = decideFile(actor, file.materialId, file.assetId, file.expectedSha256, exclude)
        return if (!stored) "BLOCKED" else if (exclude) "EXCLUDED" else "CONFIRMED"
    }

    /** Returns false when a confirmation meets an exclusion of the same content; the exclusion stays. */
    private fun decideFile(actor: JwtAuthenticationToken, id: UUID, assetId: UUID, expectedSha256: String, exclude: Boolean): Boolean {
        val original = requireNotNull(transaction.execute {
            lockEditable(actor, id)
            displayAsset(id, assetId)
        })
        val bytes = storage.getObject(original.first).bytes
        if (bytes.size !in 1..original.second) invalid()
        val hash = catalogDigest(bytes)
        if (hash != expectedSha256) conflict()
        return requireNotNull(transaction.execute {
            lockEditable(actor, id)
            if (displayAsset(id, assetId) != original) conflict()
            if (!exclude && excludedContent(hash)) return@execute false
            // Either decision replaces the earlier one for this file, including one about its previous content.
            jdbc.update("delete from catalog_enrichment_clean_asset where asset_id=?", assetId)
            jdbc.update("delete from catalog_enrichment_excluded_asset where asset_id=?", assetId)
            if (exclude) {
                jdbc.update("insert into catalog_enrichment_excluded_asset (asset_id,content_sha256,excluded_by,excluded_at) values (?,?,?,?)",
                    assetId, hash, catalog.currentUserId(actor), java.sql.Timestamp.from(clock.instant()))
            } else {
                jdbc.update("insert into catalog_enrichment_clean_asset (asset_id,content_sha256) values (?,?)", assetId, hash)
            }
            requeue(id)
            true
        })
    }

    private fun excludedContent(hash: String) = jdbc.queryForObject(
        "select count(*) from catalog_enrichment_excluded_asset where content_sha256=?", Int::class.java, hash) != 0

    private fun requeue(id: UUID) =
        jdbc.update("update catalog_enrichment_job set state='READY',next_at=CURRENT_TIMESTAMP,lease_token=null where material_id=?", id)

    /** Returns the file to review. Exclusions of the same content are lifted only on materials this editor may change. */
    @Transactional
    fun restoreFile(actor: JwtAuthenticationToken, id: UUID, assetId: UUID) {
        lockEditable(actor, id)
        if (assets.findById(assetId).orElse(null)?.materialId != id) invalid()
        val admin = actor.authorities.any { it.authority == MetaData.Authorities.ADMIN }
        jdbc.update(
            """delete from catalog_enrichment_excluded_asset where asset_id=? or (
                 content_sha256=(select a.catalog_sha256 from material_asset a where a.id=?) and asset_id in (
                   select a.id from material_asset a join lesson_material m on m.id=a.material_id where ? or m.owner_teacher_user_id=?))""",
            assetId, assetId, admin, catalog.currentUserId(actor),
        )
        requeue(id)
    }

    private fun displayAsset(materialId: UUID, assetId: UUID): Pair<String, Int> {
        val asset = assets.findById(assetId).orElse(null)?.takeIf {
            it.materialId == materialId && it.kind in CatalogTeachingSource.allowedKinds
        } ?: invalid()
        val metadata = json.readTree(asset.metadata)
        val limit = CatalogTeachingSource.maxBytes(asset.kind)
        if (metadata.path("mimeType").asText() !in CatalogTeachingSource.allowedTypes || metadata.path("byteSize").asLong() !in 1..limit) invalid()
        return (asset.storageKey ?: invalid()) to limit
    }

    private fun lockEditable(actor: JwtAuthenticationToken, id: UUID): com.playsay.gateway.entity.LessonMaterialEntity {
        val material = materials.lockById(id) ?: invalid()
        catalog.requireEditable(actor, id, MetaData.ErrorCodes.MATERIAL_EDIT_FORBIDDEN)
        requireLessonAccess(actor, json.readTree(material.sourceMeta))
        if (material.status == "ARCHIVED") invalid()
        return material
    }

    private fun requireLessonAccess(actor: JwtAuthenticationToken, origin: com.fasterxml.jackson.databind.JsonNode) {
        if (!origin.path("kind").asText().startsWith("LIVE_LESSON_")) return
        val id = runCatching { UUID.fromString(origin.path("sourceLessonId").asText()) }.getOrNull()
        if (id == null || !lessons.canManageLesson(actor, id)) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        }
    }

    private fun conflict(): Nothing = throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.MATERIAL_IMAGE_TARGET_CHANGED)
    private fun invalid(): Nothing = throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
}
