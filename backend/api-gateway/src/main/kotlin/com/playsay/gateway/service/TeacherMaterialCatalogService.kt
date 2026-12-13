package com.playsay.gateway.service

import com.playsay.gateway.dto.MaterialAssetResponse
import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.dto.MaterialCatalogPage
import com.playsay.gateway.dto.LessonMaterialResponse
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.CatalogAssetLocation
import com.playsay.gateway.repo.TeacherMaterialCatalogRepo
import com.playsay.gateway.utils.MetaData
import java.time.Clock
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional

@Service
@Suppress("LongParameterList")
class TeacherMaterialCatalogService(
    private val repo: TeacherMaterialCatalogRepo,
    private val materials: LessonMaterialCatalogService,
    private val materialAssets: MaterialAssetService,
    private val thumbnails: CatalogThumbnailService,
    transactions: PlatformTransactionManager,
    private val previewAssets: CatalogPreviewAssets,
    private val materialReadAccess: MaterialReadAccessPolicy,
    private val clock: Clock,
    private val report: com.playsay.gateway.service.catalog.CatalogCollectionInsights? = null,
) {
    private val assetReads = TransactionTemplate(transactions).apply {
        isReadOnly = true
        isolationLevel = TransactionDefinition.ISOLATION_REPEATABLE_READ
    }

    fun list(auth: JwtAuthenticationToken, q: MaterialCatalogQuery): MaterialCatalogPage {
        val page = assetReads.execute { read(auth, q) }!!
        // A first page of a plain text search that found nothing feeds the vocabulary candidates, without identities.
        if (q.mode == "SEARCH" && q.offset == 0 && !q.images && q.taskLevel == null && page.total == 0 &&
            !q.query.isNullOrBlank() && q.entryPoint != null) {
            report?.recordMiss(q.query, q.entryPoint, "NO_RESULT")
        }
        return page
    }

    private fun read(auth: JwtAuthenticationToken, q: MaterialCatalogQuery): MaterialCatalogPage {
        val actor = teacher(auth)
        val page = searchCatalog(actor, auth.isScheduleAdmin(), q)
        val textOnly = page.items.filter { it.thumbnailAssetId == null && !it.readOnly && !it.isLessonMaterial }.map { it.id }
        if (textOnly.isEmpty()) return page
        val excerpts = repo.documents(textOnly).mapValues { com.playsay.gateway.service.catalog.catalogTaskExcerpt(it.value) }
        return page.copy(items = page.items.map { it.copy(excerpt = excerpts[it.id]) })
    }

    /** The MCP identity is already verified. It never inherits a browser admin's expanded scope. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    internal fun listForTeacher(owner: UUID, query: MaterialCatalogQuery): MaterialCatalogPage =
        searchCatalog(owner, false, query)

    private fun searchCatalog(actor: UUID, admin: Boolean, q: MaterialCatalogQuery): MaterialCatalogPage {
        validate(q)
        val search = if (q.taskLevel == null) q else q.copy(images = true)
        return repo.list(actor, admin, clock.instant(), search)
    }

    /** Records that a teacher left a query's results without opening any. */
    fun searchFeedback(auth: JwtAuthenticationToken, feedback: com.playsay.gateway.dto.CatalogSearchFeedback) {
        teacher(auth)
        if (feedback.query.length > 200) {
            throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.COLLABORATION_SCOPE_INVALID)
        }
        report?.recordMiss(feedback.query, feedback.entryPoint, "NOT_OPENED")
    }

    private fun validate(q: MaterialCatalogQuery) {
        if (q.mode !in modes || q.category !in setOf("STUDY","LESSON","ALL") || q.owner !in setOf("ALL","OWNED","SHARED") ||
            q.offset < 0 || q.limit !in 1..100 || q.query.orEmpty().length > 200 ||
            (q.entryPoint != null && q.entryPoint !in com.playsay.gateway.service.catalog.CatalogCollectionInsights.ENTRY_POINTS) ||
            !validLabels(q) ||
            (q.maxDurationMin != null && q.maxDurationMin < 1) || q.level !in levels || q.taskLevel !in levels ||
            !validTarget(q)) {
            throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.COLLABORATION_SCOPE_INVALID)
        }
    }

    private fun validLabels(q: MaterialCatalogQuery) =
        (q.purpose == null || q.purpose in com.playsay.gateway.service.catalog.CatalogConcepts.purposes) &&
            listOf(q.skill, q.topic, q.activity, q.grammar, q.ageBand).none { it.orEmpty().length > 120 }

    private fun validTarget(q: MaterialCatalogQuery) = q.participantSubject == null ||
        (q.lessonId != null && q.participantSubject.length in 1..255)

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    fun preview(auth: JwtAuthenticationToken, id: UUID, lessonId: UUID?, participant: String?): LessonMaterialResponse {
        requireVisible(auth, id, lessonId, participant)
        // Read-only catalog views do not need to parse legacy author-only metadata or scoring rubrics.
        val display = materials.requireActive(id).copy(
            ownerTeacherUserId = null, ownerTeacherSubject = null, ownerTeacherName = null,
            sourceMeta = "{}", scoringRubric = "{}",
        )
        return materials.toResponse(display)
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    fun assets(auth: JwtAuthenticationToken, id: UUID, lessonId: UUID?, participant: String?): List<MaterialAssetResponse> {
        requireVisible(auth, id, lessonId, participant)
        val row = materials.requireActive(id)
        // A shared plan can grant a document read while blob access still has its own policy.
        if (!materialReadAccess.canRead(auth, row)) return emptyList()
        return previewAssets.list(row, lessonId, participant)
    }

    fun asset(
        auth: JwtAuthenticationToken, id: UUID, asset: UUID, lessonId: UUID?, participant: String?, display: Boolean = false,
    ): ResponseEntity<ByteArray> {
        fun current() = assetReads.execute {
            requireVisible(auth, id, lessonId, participant)
            val row = materialReadAccess.requireReadable(auth, id)
            if (!display) repo.currentImage(id, asset) ?: throw missingAsset()
            else {
                if (!previewAssets.linked(row, asset)) throw missingAsset()
                CatalogAssetLocation(materialAssets.contentKey(id, asset), null)
            }
        } ?: throw missingAsset()

        val source = current()
        // Object storage, decoding and cache contention run after releasing the database transaction.
        val response = if (display) materialAssets.readContent(source.key) else thumbnails.thumbnail(source)
        if (current() != source) throw missingAsset()
        return response
    }

    private fun missingAsset() =
        ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_ASSET_NOT_FOUND)

    @Transactional
    fun favourite(auth: JwtAuthenticationToken, id: UUID, value: Boolean) {
        val actor = requireVisible(auth, id, null, null)
        repo.favourite(actor, id, value)
    }

    private fun teacher(auth: JwtAuthenticationToken): UUID {
        materials.requireMaterialManager(auth)
        return materials.currentUserId(auth)
    }

    private fun requireVisible(auth: JwtAuthenticationToken, id: UUID, lessonId: UUID?, participant: String?): UUID {
        val actor = teacher(auth)
        if ((participant != null && lessonId == null) || !repo.visible(actor, auth.isScheduleAdmin(), clock.instant(), id, lessonId, participant)) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        }
        return actor
    }

    private companion object {
        val modes = setOf("SEARCH","RECENT","RECOMMENDATIONS","FAVOURITES","PLAN","PREVIOUS","REVIEW","SHELF","UNSORTED")
        val levels = setOf(null,"UNSPECIFIED","PRE-A1","A1","A2","B1","B2","C1","C2")
    }
}
