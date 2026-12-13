package com.playsay.gateway.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.LessonMaterialResponse
import com.playsay.gateway.entity.LessonMaterialEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.mapper.LessonMaterialResponseMapper
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.LessonMaterialRow
import com.playsay.gateway.utils.MetaData
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

@Component
class LessonMaterialCatalogService(
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val userProfileStore: UserProfileStore,
    private val materialRequestValidator: MaterialRequestValidator,
    private val lessonMaterialResponseMapper: LessonMaterialResponseMapper,
    private val youtubeVideoCacheService: YoutubeVideoCacheService,
    private val gameReferences: com.playsay.gateway.service.game.MaterialGameReferenceService? = null,
) {
    private val objectMapper: ObjectMapper = jacksonObjectMapper()

    @Transactional(readOnly = true)
    fun list(authentication: JwtAuthenticationToken): List<LessonMaterialResponse> {
        val materials = when {
            isMaterialAdmin(authentication) -> {
                lessonMaterialRepo.findRowsForAdmin(MetaData.MaterialStatuses.ARCHIVED)
            }
            canManageMaterials(authentication) -> {
                lessonMaterialRepo.findRowsForTeacher(
                    ownerTeacherUserId = userProfileStore.currentUserId(authentication),
                    archivedStatus = MetaData.MaterialStatuses.ARCHIVED,
                    publicVisibility = MetaData.MaterialVisibility.PUBLIC,
                    publishedStatus = MetaData.MaterialStatuses.PUBLISHED,
                )
            }
            else -> {
                lessonMaterialRepo.findPublicPublishedRows(
                    publicVisibility = MetaData.MaterialVisibility.PUBLIC,
                    publishedStatus = MetaData.MaterialStatuses.PUBLISHED,
                )
            }
        }

        return materials.map { material -> lessonMaterialResponseMapper.toResponse(material) }
    }

    @Transactional(readOnly = true)
    fun get(authentication: JwtAuthenticationToken, materialId: UUID): LessonMaterialResponse {
        val currentUserId = currentUserIdIfNeeded(authentication)
        val material = find(materialId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        if (!canRead(material, authentication, currentUserId)) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        }
        return lessonMaterialResponseMapper.toResponse(material)
    }

    @Transactional
    fun create(authentication: JwtAuthenticationToken, request: LessonMaterialRequest): LessonMaterialResponse {
        requireMaterialManager(authentication)
        return createForOwner(userProfileStore.currentUserId(authentication), request)
    }

    @Transactional
    internal fun createForOwner(ownerTeacherUserId: UUID, request: LessonMaterialRequest): LessonMaterialResponse {
        val values = materialRequestValidator.validate(request)
        gameReferences?.validate(values.document)
        val now = Instant.now()

        val material = lessonMaterialRepo.saveAndFlush(
            LessonMaterialEntity(
                id = UUID.randomUUID(),
                ownerTeacherUserId = ownerTeacherUserId,
                title = values.title,
                description = values.description,
                language = values.language,
                cefrLevel = values.cefrLevel,
                visibility = values.visibility,
                status = values.status,
                isLessonMaterial = request.isLessonMaterial ?: false,
                lessonMaterialCategorySet = request.isLessonMaterial != null,
                document = objectMapper.writeValueAsString(values.document),
                sourceMeta = objectMapper.writeValueAsString(values.sourceMeta),
                scoringRubric = objectMapper.writeValueAsString(values.scoringRubric),
                topicTags = objectMapper.writeValueAsString(values.topicTags),
                skillTags = objectMapper.writeValueAsString(values.skillTags),
                ageBand = values.ageBand,
                estimatedDurationMin = values.estimatedDurationMin,
                createdAt = now,
                updatedAt = now,
            ),
        )
        if (material.status == MetaData.MaterialStatuses.ARCHIVED) {
            youtubeVideoCacheService.removeReferences(material.id)
        } else {
            youtubeVideoCacheService.reconcileReferences(material.id, values.document)
        }

        return lessonMaterialResponseMapper.toResponse(requireExisting(material.id))
    }

    @Transactional
    fun update(
        authentication: JwtAuthenticationToken,
        materialId: UUID,
        request: LessonMaterialRequest,
    ): LessonMaterialResponse {
        requireEditable(authentication, materialId, MetaData.ErrorCodes.MATERIAL_EDIT_FORBIDDEN)
        val values = materialRequestValidator.validate(request)
        val entity = lessonMaterialRepo.lockById(materialId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        gameReferences?.validate(values.document, objectMapper.readTree(entity.document))
        YoutubeVideoSupport.clearMetadataForChangedSources(objectMapper.readTree(entity.document), values.document)
        entity.title = values.title
        entity.description = values.description
        entity.language = values.language
        entity.cefrLevel = values.cefrLevel
        entity.visibility = values.visibility
        entity.status = values.status
        request.isLessonMaterial?.let { entity.isLessonMaterial = it; entity.lessonMaterialCategorySet = true }
        entity.document = objectMapper.writeValueAsString(values.document)
        val previousMeta = objectMapper.readTree(entity.sourceMeta)
        val nextMeta = values.sourceMeta.deepCopy<com.fasterxml.jackson.databind.JsonNode>()
        if (previousMeta.path("kind").asText() in setOf("LIVE_LESSON_COPY", "LIVE_LESSON_CREATE") && nextMeta is com.fasterxml.jackson.databind.node.ObjectNode) {
            listOf("kind", "sourceLessonId", "sourceMaterialId", "sourceMeta").forEach { field -> previousMeta.get(field)?.let { nextMeta.set<com.fasterxml.jackson.databind.JsonNode>(field, it) } }
        }
        if (entity.sourceMeta.contains(NO_MODEL_CALLS)) {
            if (nextMeta !is com.fasterxml.jackson.databind.node.ObjectNode) throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
            nextMeta.put("policy", NO_MODEL_CALLS)
            if (previousMeta.path("kind").asText() == "MCP") nextMeta.put("kind", "MCP")
        }
        entity.sourceMeta = objectMapper.writeValueAsString(nextMeta)
        entity.scoringRubric = objectMapper.writeValueAsString(values.scoringRubric)
        entity.topicTags = objectMapper.writeValueAsString(values.topicTags)
        entity.skillTags = objectMapper.writeValueAsString(values.skillTags)
        entity.ageBand = values.ageBand
        entity.estimatedDurationMin = values.estimatedDurationMin
        entity.updatedAt = Instant.now()
        lessonMaterialRepo.saveAndFlush(entity)
        if (entity.status == MetaData.MaterialStatuses.ARCHIVED) {
            youtubeVideoCacheService.removeReferences(materialId)
        } else {
            youtubeVideoCacheService.reconcileReferences(materialId, values.document)
        }

        return lessonMaterialResponseMapper.toResponse(requireExisting(materialId))
    }

    @Transactional
    fun archive(authentication: JwtAuthenticationToken, materialId: UUID) {
        requireEditable(authentication, materialId, MetaData.ErrorCodes.MATERIAL_ARCHIVE_FORBIDDEN)
        val entity = lessonMaterialRepo.findById(materialId).orElse(null)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        entity.status = MetaData.MaterialStatuses.ARCHIVED
        entity.updatedAt = Instant.now()
        lessonMaterialRepo.saveAndFlush(entity)
        youtubeVideoCacheService.removeReferences(materialId)
    }

    @Transactional(readOnly = true)
    fun find(materialId: UUID): LessonMaterialRow? =
        lessonMaterialRepo.findRowById(materialId)

    fun toResponse(material: LessonMaterialRow): LessonMaterialResponse =
        lessonMaterialResponseMapper.toResponse(material)

    @Transactional(readOnly = true)
    fun requireActive(materialId: UUID): LessonMaterialRow =
        requireExisting(materialId).takeIf { material -> material.status != MetaData.MaterialStatuses.ARCHIVED }
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)

    @Transactional
    fun lockForAssetUpdate(materialId: UUID) {
        lessonMaterialRepo.lockById(materialId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
    }

    @Transactional(readOnly = true)
    fun requireEditable(
        authentication: JwtAuthenticationToken,
        materialId: UUID,
        forbiddenErrorCode: String,
    ): LessonMaterialRow {
        val material = requireExisting(materialId)
        val currentUserId = currentUserIdIfNeeded(authentication)
        if (!canEdit(material, authentication, currentUserId)) {
            throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, forbiddenErrorCode)
        }
        return material
    }

    fun requireMaterialManager(authentication: JwtAuthenticationToken) {
        if (!canManageMaterials(authentication)) {
            throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.TEACHER_OR_ADMIN_ROLE_REQUIRED)
        }
    }

    fun currentUserIdIfNeeded(authentication: JwtAuthenticationToken): UUID? =
        if (canManageMaterials(authentication)) userProfileStore.currentUserId(authentication) else null

    fun currentUserId(authentication: JwtAuthenticationToken): UUID =
        userProfileStore.currentUserId(authentication)

    fun canRead(material: LessonMaterialRow, authentication: JwtAuthenticationToken, currentUserId: UUID?): Boolean {
        if (isMaterialAdmin(authentication)) {
            return true
        }
        if (canManageMaterials(authentication) && material.ownerTeacherUserId == currentUserId) {
            return true
        }
        return material.visibility == MetaData.MaterialVisibility.PUBLIC &&
            material.status == MetaData.MaterialStatuses.PUBLISHED
    }

    fun canManageMaterials(authentication: JwtAuthenticationToken): Boolean =
        authentication.authorities.any { authority ->
            authority.authority == MetaData.Authorities.TEACHER || authority.authority == MetaData.Authorities.ADMIN
        }

    private fun requireExisting(materialId: UUID): LessonMaterialRow =
        find(materialId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)

    private fun canEdit(material: LessonMaterialRow, authentication: JwtAuthenticationToken, currentUserId: UUID?): Boolean =
        isMaterialAdmin(authentication) || (canManageMaterials(authentication) && material.ownerTeacherUserId == currentUserId)

    private fun isMaterialAdmin(authentication: JwtAuthenticationToken): Boolean =
        authentication.authorities.any { authority -> authority.authority == MetaData.Authorities.ADMIN }
}
