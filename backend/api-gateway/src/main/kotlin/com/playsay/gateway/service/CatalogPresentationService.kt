package com.playsay.gateway.service

import com.playsay.gateway.dto.CatalogAssignmentRequest
import com.playsay.gateway.dto.CatalogPresentationRequest
import com.playsay.gateway.dto.CatalogPresentationRestoreRequest
import com.playsay.gateway.dto.ScheduledLessonResponse
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.CatalogUsageRepo
import com.playsay.gateway.repo.TeacherMaterialCatalogRepo
import com.playsay.gateway.repo.schedule.LessonParticipantRepo
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.utils.MetaData
import java.time.Clock
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
class CatalogPresentationService(
    private val lessons: LessonRepo,
    private val participants: LessonParticipantRepo,
    private val users: UserProfileStore,
    private val authorization: ScheduledLessonAuthorizationService,
    private val assignments: ScheduledLessonMaterialAssignmentService,
    private val usage: CatalogUsageRepo,
    private val catalog: TeacherMaterialCatalogRepo,
    private val clock: Clock,
) {
    @Transactional
    fun present(actor: JwtAuthenticationToken, lessonId: UUID, request: CatalogPresentationRequest): ScheduledLessonResponse {
        actor.requireScheduleManager()
        val lesson = lessons.lockById(lessonId) ?: throw unavailable()
        if (!authorization.canManageLesson(actor, lessonId)) throw unavailable()
        val now = clock.instant()
        if (lesson.status != MetaData.LessonStatuses.IN_PROGRESS || lesson.actualEnd != null ||
            !isLessonInsideAccessWindow(lesson.status, lesson.scheduledStart, lesson.scheduledEnd, now, emptySet(), lesson.accessExtensionSeconds)
        ) throw conflict()

        val subject = request.participantSubject
        if ((subject != null) != (lesson.workMode == MetaData.LessonWorkModes.PARALLEL)) throw conflict()
        val student = subject?.let { participants.findParticipantRowByLessonIdAndSubject(lessonId, it) ?: throw unavailable() }
        val target = CatalogUsageRepo.Target(request.materialId, student?.userId)
        val teacher = users.currentUserId(actor)
        requireVisible(actor, teacher, lessonId, request.materialId, subject, now)
        val prior = usage.find(lessonId, teacher, request.commandId)
        if (prior != null) {
            if (prior != target) throw conflict()
            return current(lessonId)
        }
        if (!usage.materialSurface(lessonId, target.studentId)) throw conflict()
        val result = assign(actor, lessonId, request.materialId, request.expectedMaterialId, subject)
        val previous = request.expectedMaterialId?.takeIf { it != request.materialId }
        usage.record(lessonId, teacher, request.commandId, target, now, previous, restorable = previous != null)
        return result
    }

    /**
     * Returns the target to the material it had before [commandId] through the same assignment path.
     * The presentation is then excluded from Recent and use counts. A changed target material is a recoverable conflict.
     */
    @Transactional
    fun restore(
        actor: JwtAuthenticationToken, lessonId: UUID, commandId: UUID, request: CatalogPresentationRestoreRequest,
    ): ScheduledLessonResponse {
        actor.requireScheduleManager()
        val lesson = lessons.lockById(lessonId) ?: throw unavailable()
        if (!authorization.canManageLesson(actor, lessonId)) throw unavailable()
        val now = clock.instant()
        if (lesson.status != MetaData.LessonStatuses.IN_PROGRESS || lesson.actualEnd != null ||
            !isLessonInsideAccessWindow(lesson.status, lesson.scheduledStart, lesson.scheduledEnd, now, emptySet(), lesson.accessExtensionSeconds)
        ) throw conflict()
        val teacher = users.currentUserId(actor)
        val event = usage.event(lessonId, teacher, commandId) ?: throw unavailable()
        val subject = request.participantSubject
        val student = subject?.let { participants.findParticipantRowByLessonIdAndSubject(lessonId, it) ?: throw unavailable() }
        if (student?.userId != event.target.studentId) throw conflict()
        if (event.cancelled) return current(lessonId)
        val previous = event.previous
        if (!event.restorable || previous == null || usage.presentedAfter(lessonId, event.target.studentId, commandId, event.at)) {
            throw conflict()
        }
        val result = assign(actor, lessonId, previous, event.target.materialId, subject)
        usage.cancel(lessonId, teacher, commandId, now)
        return result
    }

    @Transactional
    fun prepare(actor: JwtAuthenticationToken, lessonId: UUID, request: CatalogAssignmentRequest): ScheduledLessonResponse {
        actor.requireScheduleManager()
        val lesson = lessons.lockById(lessonId) ?: throw unavailable()
        if (!authorization.canManageLesson(actor, lessonId)) throw unavailable()
        val subject = request.participantSubject
        if (lesson.status != MetaData.LessonStatuses.SCHEDULED ||
            (subject != null) != (lesson.workMode == MetaData.LessonWorkModes.PARALLEL)
        ) throw conflict()
        requireVisible(actor, users.currentUserId(actor), lessonId, request.materialId, subject, clock.instant())
        return assign(actor, lessonId, request.materialId, request.expectedMaterialId, subject)
    }

    private fun requireVisible(actor: JwtAuthenticationToken, teacher: UUID, lesson: UUID, material: UUID, subject: String?, now: Instant) {
        if (!catalog.visible(teacher, actor.isScheduleAdmin(), now, material, lesson, subject)) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        }
    }

    private fun assign(actor: JwtAuthenticationToken, lesson: UUID, material: UUID, expected: UUID?, subject: String?): ScheduledLessonResponse {
        val lookup = if (subject == null) lessons.findScheduledMaterialLookup(lesson)
            else lessons.findScheduledMaterialLookupForStudent(lesson, subject)
        if (lookup == null || lookup.materialId != expected) throw conflict()
        return if (subject == null) assignments.assignShared(actor, lesson, material)
            else assignments.assignParticipant(actor, lesson, subject, material)
    }

    /** Called only on the first committed transition into the live lesson. */
    fun recordStart(actor: JwtAuthenticationToken, lesson: LessonEntity, now: Instant) {
        val teacher = users.currentUserId(actor)
        if (lesson.workMode == MetaData.LessonWorkModes.PARALLEL) {
            for (participant in participants.findParticipantRowsByLessonIds(listOf(lesson.id))) {
                val material = lessons.findScheduledMaterialLookupForStudent(lesson.id, participant.subject)?.materialId ?: continue
                recordActive(teacher, lesson.id, material, participant.userId, now)
            }
        } else {
            val material = lessons.findScheduledMaterialLookup(lesson.id)?.materialId ?: return
            recordActive(teacher, lesson.id, material, null, now)
        }
    }

    fun recordUploadedPage(actor: JwtAuthenticationToken, lesson: ScheduledLessonResponse, material: UUID) {
        if (lesson.status != MetaData.LessonStatuses.IN_PROGRESS) return
        val current = lessons.findScheduledMaterialLookup(lesson.id) ?: return
        val now = clock.instant()
        if (isLessonInsideAccessWindow(current.status, current.scheduledStart, current.scheduledEnd, now, emptySet(), current.accessExtensionSeconds)) {
            recordActive(users.currentUserId(actor), lesson.id, material, null, now)
        }
    }

    private fun recordActive(teacher: UUID, lesson: UUID, material: UUID, student: UUID?, now: Instant) {
        if (usage.materialSurface(lesson, student)) {
            usage.record(lesson, teacher, UUID.randomUUID(), CatalogUsageRepo.Target(material, student), now)
        }
    }

    private fun current(id: UUID): ScheduledLessonResponse {
        val row = lessons.findScheduleRowById(id) ?: throw unavailable()
        return row.toResponse(participants.findParticipantRowsByLessonIds(listOf(id)))
    }

    private fun conflict() = ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
    private fun unavailable() = ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
}
