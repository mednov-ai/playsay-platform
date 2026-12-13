package com.playsay.gateway.service.mcp

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.repo.CatalogEnrichmentValueRepo
import com.playsay.gateway.service.NO_MODEL_CALLS
import org.springframework.transaction.annotation.Transactional
import com.playsay.gateway.mcp.dto.McpMaterial
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpMaterials
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.LessonMaterialRow
import com.playsay.gateway.service.LessonMaterialCatalogService
import com.playsay.gateway.service.ScheduledLessonMaterialAssignmentService
import java.time.Instant
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class GatewayMcpMaterials(
    private val materials: LessonMaterialRepo,
    private val catalog: LessonMaterialCatalogService,
    private val labels: CatalogEnrichmentValueRepo,
    private val assignments: ScheduledLessonMaterialAssignmentService,
    private val mapper: ObjectMapper,
) : McpMaterials {
    private fun LessonMaterialRow.summary() = McpMaterial(id, title, cefrLevel, updatedAt)

    override fun material(owner: UUID, id: UUID): McpMaterial {
        if (materials.countVisibleActiveForUser(id, owner, "ARCHIVED", "PUBLIC", "PUBLISHED") == 0L) problem("NOT_FOUND")
        return catalog.requireActive(id).summary()
    }

    override fun search(owner: UUID, query: String, topic: String, level: String?, type: String?, page: Int) =
        materials.findRowsForTeacher(owner, "ARCHIVED", "PUBLIC", "PUBLISHED").asSequence()
            .filter { it.title.contains(query, true) && it.topicTags.contains(topic, true) }
            .filter { level == null || it.cefrLevel == level }
            .filter { row ->
                type == null || mapper.readTree(row.document).path("pages").any { p ->
                    p.path("blocks").any { it.path("type").asText("") == type }
                }
            }
            .drop(page.coerceAtMost(100000) * 20).take(20).map { it.summary() }.toList()

    @Transactional
    override fun create(owner: UUID, title: String, level: String, document: JsonNode, lesson: Boolean): UUID {
        val saved = catalog.createForOwner(owner, LessonMaterialRequest(
            title = title, cefrLevel = level, document = document, isLessonMaterial = lesson,
            sourceMeta = mapper.createObjectNode().put("kind", "MCP").put("policy", NO_MODEL_CALLS),
        ))
        // The catalog deliberately ignores legacy default levels. Only worksheets have an explicit level.
        if (!lesson) {
            labels.save(saved.id, CatalogEnrichmentValue("", "LEVEL", "cefr", saved.cefrLevel, saved.cefrLevel, "", "", "MCP"), owner)
        }
        return saved.id
    }

    override fun assign(
        owner: UUID, lessonId: UUID, studentId: UUID?, expected: String, materialId: UUID, updatedAt: Instant?,
    ) {
        // Fresh lesson copies were created by this command. Existing materials must still match the selected version.
        if (updatedAt != null) {
            val row = materials.lockById(materialId) ?: problem("NOT_FOUND")
            if (row.updatedAt != updatedAt) problem("VERSION_CONFLICT")
        }
        try {
            assignments.assignForTeacher(owner, lessonId, studentId, expected, materialId)
        } catch (conflict: ScheduledLessonMaterialAssignmentService.AssignmentConflict) {
            problem(conflict.reason.name)
        }
    }
}
