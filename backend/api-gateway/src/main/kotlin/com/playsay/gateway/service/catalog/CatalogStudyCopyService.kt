package com.playsay.gateway.service.catalog

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.databind.node.TextNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.dto.CatalogStudyCopyRequest
import com.playsay.gateway.dto.LessonMaterialResponse
import com.playsay.gateway.entity.LessonMaterialEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.TeacherMaterialCatalogRepo
import com.playsay.gateway.service.LessonMaterialCatalogService
import com.playsay.gateway.service.MaterialAssetService
import com.playsay.gateway.service.NO_MODEL_CALLS
import com.playsay.gateway.utils.MetaData
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Clock
import java.util.UUID

/**
 * Saves a lesson material, or one of its pages, as a new private study material. Only the teaching document and its
 * own files are copied: lesson drawings, answers and learner data live outside the document and are never read.
 * The lesson material, its category and its lesson history are not changed.
 */
@Service
class CatalogStudyCopyService(
    private val catalog: LessonMaterialCatalogService,
    private val catalogRepo: TeacherMaterialCatalogRepo,
    private val materials: LessonMaterialRepo,
    private val assets: MaterialAssetService,
    private val clock: Clock,
) {
    private val json = jacksonObjectMapper()

    @Transactional
    fun copy(actor: JwtAuthenticationToken, id: UUID, request: CatalogStudyCopyRequest): LessonMaterialResponse {
        catalog.requireMaterialManager(actor)
        val user = catalog.currentUserId(actor)
        val admin = actor.authorities.any { it.authority == MetaData.Authorities.ADMIN }
        if (!catalogRepo.visible(user, admin, clock.instant(), id, null, null)) notFound()
        val source = materials.findById(id).orElse(null)?.takeIf { it.status != MetaData.MaterialStatuses.ARCHIVED } ?: notFound()
        val origin = runCatching { json.readTree(source.sourceMeta) }.getOrNull()
        if (!source.isLessonMaterial && origin?.path("kind")?.asText()?.startsWith("LIVE_LESSON_") != true) invalid()
        val document = (runCatching { json.readTree(source.document) }.getOrNull() as? ObjectNode)?.deepCopy() ?: invalid()
        val pages = document.path("pages").takeIf { it.isArray } ?: invalid()
        val kept = if (request.pageId == null) pages.toList() else pages.filter { it.path("id").asText() == request.pageId }
        if (kept.isEmpty()) invalid()
        document.putArray("pages").addAll(kept.map { it.deepCopy<JsonNode>() })
        val page = kept.singleOrNull()?.takeIf { request.pageId != null }
        val title = (page?.path("title")?.asText()?.trim()?.takeIf { it.isNotEmpty() }?.let { "${source.title} · $it" } ?: source.title).take(160)
        val now = clock.instant()
        val target = materials.saveAndFlush(LessonMaterialEntity(
            id = UUID.randomUUID(), ownerTeacherUserId = user, title = title, description = source.description,
            language = source.language, cefrLevel = source.cefrLevel, visibility = MetaData.MaterialVisibility.PRIVATE,
            status = source.status, document = json.writeValueAsString(document),
            // Provenance only: no lesson identifier, so the copy is an independent study material.
            sourceMeta = json.writeValueAsString(json.createObjectNode().apply {
                put("kind", "STUDY_COPY")
                put("copiedFromMaterialId", source.id.toString())
                if (source.sourceMeta.contains(NO_MODEL_CALLS)) put("policy", NO_MODEL_CALLS)
            }),
            isLessonMaterial = false, lessonMaterialCategorySet = true, scoringRubric = source.scoringRubric,
            topicTags = source.topicTags, skillTags = source.skillTags, ageBand = source.ageBand,
            estimatedDurationMin = source.estimatedDurationMin, createdAt = now, updatedAt = now,
        ))
        val refs = assets.copyAssets(source.id, target.id, references(document))
        if (refs.isNotEmpty()) {
            target.document = json.writeValueAsString(remap(document, refs))
            materials.saveAndFlush(target)
        }
        return catalog.get(actor, target.id)
    }

    private fun references(node: JsonNode): Set<UUID> = buildSet {
        fun walk(value: JsonNode) {
            when {
                value.isTextual -> reference(value.asText())?.let(::add)
                value.isContainerNode -> value.forEach(::walk)
            }
        }
        walk(node)
    }

    private fun remap(node: JsonNode, refs: Map<UUID, UUID>): JsonNode = when {
        node.isTextual -> reference(node.asText())?.let(refs::get)?.let { TextNode("$PREFIX$it") } ?: node
        node.isObject -> json.createObjectNode().also { copy -> node.fields().forEach { (k, v) -> copy.set<JsonNode>(k, remap(v, refs)) } }
        node.isArray -> json.createArrayNode().also { copy -> node.forEach { copy.add(remap(it, refs)) } }
        else -> node
    }

    private fun reference(value: String) = value.trim().takeIf { it.startsWith(PREFIX) }
        ?.removePrefix(PREFIX)?.let { runCatching { UUID.fromString(it) }.getOrNull() }

    private fun notFound(): Nothing = throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
    private fun invalid(): Nothing = throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)

    private companion object { const val PREFIX = "material-asset:" }
}
