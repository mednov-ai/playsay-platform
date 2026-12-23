package com.playsay.gateway.service.mcp

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.entity.LessonMaterialEntity
import com.playsay.gateway.repo.CatalogEnrichmentValueRepo
import com.playsay.gateway.mcp.dto.McpLesson
import com.playsay.gateway.mcp.dto.McpParticipant
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpClassroom
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.McpSchoolRepository
import com.playsay.gateway.repo.schedule.LessonParticipantRepo
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.service.StudentAccessPolicy
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class GatewayMcpClassroom(
    private val policy: StudentAccessPolicy,
    private val users: AppUserRepo,
    private val lessons: LessonRepo,
    private val participants: LessonParticipantRepo,
    private val materials: LessonMaterialRepo,
    private val school: McpSchoolRepository,
    private val labels: CatalogEnrichmentValueRepo,
    private val mapper: ObjectMapper,
) : McpClassroom {
    override fun requireLearner(owner: UUID, id: UUID) {
        if (!policy.canAccessEveryStudent(owner, listOf(id))) problem("NOT_FOUND")
    }

    private fun ownedLesson(owner: UUID, id: UUID): LessonEntity =
        lessons.findById(id).orElse(null)?.takeIf { it.teacherUserId == owner } ?: problem("NOT_FOUND")

    override fun requireLesson(owner: UUID, id: UUID, allParticipants: Boolean) {
        ownedLesson(owner, id)
        if (allParticipants) {
            val ids = participants.findRosterByLessonId(id).map { it.studentUserId }
            if (!policy.canAccessEveryStudent(owner, ids)) problem("NOT_FOUND")
        }
    }

    override fun daily(owner: UUID, date: LocalDate, zone: ZoneId): List<McpLesson> =
        lessons.findByTeacherUserId(owner)
            .filter { it.scheduledStart?.atZone(zone)?.toLocalDate() == date }
            .sortedBy { it.scheduledStart }
            .map { visibleLesson(owner, it) }

    override fun details(owner: UUID, id: UUID) = visibleLesson(owner, ownedLesson(owner, id))

    private fun visibleLesson(owner: UUID, lesson: LessonEntity): McpLesson {
        val visible = participants.findRosterByLessonId(lesson.id)
            .filter { policy.canAccessEveryStudent(owner, listOf(it.studentUserId)) }
            .map { McpParticipant(it.studentUserId, it.materialId) }
        val assignment = if (lesson.inheritTemplateMaterial) lesson.lessonTemplate?.materialId else lesson.materialId
        val material = assignment?.takeIf {
            materials.countVisibleActiveForUser(it, owner, "ARCHIVED", "PUBLIC", "PUBLISHED") > 0
        }?.let { materials.findById(it).orElse(null) }
        return McpLesson(
            lesson.id, lesson.scheduledStart, lesson.scheduledEnd, lesson.status, lesson.workMode,
            material?.id, material?.let(::topics).orEmpty(), visible,
        )
    }

    private fun topics(material: LessonMaterialEntity): List<String> {
        val catalog = labels.list(material.id, false).filter { it.pageId.isEmpty() && it.field == "TOPIC" }.map { it.concept }
        val legacy = runCatching { mapper.readTree(material.topicTags) }.getOrNull()
            ?.takeIf { it.isArray }?.filter { it.isTextual }?.map { it.textValue() }.orEmpty()
        val topic = Regex("""[\p{L}][\p{L} ’'-]{0,59}""")
        return (catalog + legacy).filter(topic::matches).distinct().take(12)
    }

    override fun counters(owner: UUID, id: UUID, lesson: UUID?): List<Map<String, Any?>> {
        requireLearner(owner, id)
        return school.counters(owner, id, lesson)
    }

    override fun vocabularySubject(owner: UUID, id: UUID): String {
        requireLearner(owner, id)
        if (!policy.canManageVocabularyEveryStudent(owner, listOf(id))) problem("NOT_FOUND")
        return users.findById(id).orElse(null)?.keycloakSubject ?: problem("NOT_FOUND")
    }
}
