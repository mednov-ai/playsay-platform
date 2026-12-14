package com.playsay.gateway.service

import com.playsay.gateway.dto.ScheduledLessonParticipantResponse
import com.playsay.gateway.dto.ScheduledLessonResponse
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.LessonParticipantRow
import com.playsay.gateway.repo.ScheduledLessonRow
import com.playsay.gateway.utils.MetaData
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken

internal data class ScheduledParticipant(
    val subject: String,
    val userId: UUID,
)

internal fun ValidatedScheduledLessonRequest.sharedMaterialId(): UUID? =
    if (workMode == MetaData.LessonWorkModes.SHARED) materialId else null

internal fun JwtAuthenticationToken.requireScheduleManager() {
    if (!canManageSchedule()) {
        throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.TEACHER_OR_ADMIN_ROLE_REQUIRED)
    }
}

internal fun JwtAuthenticationToken.canManageSchedule(): Boolean =
    authorities.any { authority -> authority.authority == MetaData.Authorities.TEACHER || authority.authority == MetaData.Authorities.ADMIN }

internal fun JwtAuthenticationToken.isScheduleAdmin(): Boolean =
    authorities.any { authority -> authority.authority == MetaData.Authorities.ADMIN }

internal fun ScheduledLessonRow.toResponse(participants: List<LessonParticipantRow>, now: Instant = Instant.now()): ScheduledLessonResponse =
    ScheduledLessonResponse(
        id = id,
        lessonTemplateId = lessonTemplateId,
        materialId = materialId,
        inheritTemplateMaterial = inheritTemplateMaterial,
        materialTitle = materialTitle,
        courseId = courseId,
        courseTitle = courseTitle,
        lessonTitle = lessonTitle,
        teacherSubject = teacherSubject,
        teacherName = teacherName,
        scheduledStart = scheduledStart,
        scheduledEnd = scheduledEnd,
        status = status,
        type = type,
        workMode = workMode,
        recurrenceSeriesId = recurrenceSeriesId,
        recurrenceIndex = recurrenceIndex,
        recurrenceTotal = recurrenceTotal,
        livekitRoomName = livekitRoomName,
        participants = participants.map { participant -> participant.toResponse() },
        createdAt = createdAt,
        updatedAt = updatedAt,
        serverNow = now,
        accessEndsAt = lessonAccessDeadline(scheduledEnd, accessExtensionSeconds),
        accessRevision = accessRevision,
        accessAllowed = isLessonInsideAccessWindow(status, scheduledStart, scheduledEnd, now, expiredParticipantStatuses, accessExtensionSeconds),
    )

internal fun ScheduledLessonRow.isVisibleToParticipant(now: Instant): Boolean =
    status !in expiredParticipantStatuses && (scheduledEnd == null || now.isBefore(lessonAccessDeadline(scheduledEnd, accessExtensionSeconds)))

private fun LessonParticipantRow.toResponse(): ScheduledLessonParticipantResponse =
    ScheduledLessonParticipantResponse(
        subject = subject,
        username = username,
        displayName = displayName,
        attendanceStatus = attendanceStatus,
        materialId = materialId,
        materialTitle = materialTitle,
    )

internal val expiredParticipantStatuses = setOf(MetaData.LessonStatuses.COMPLETED, MetaData.LessonStatuses.CANCELLED)
internal const val SCHEDULE_CREATE_AUDIT = "SCHEDULE_CREATE"
internal const val SCHEDULE_UPDATE_AUDIT = "SCHEDULE_UPDATE"

internal fun ScheduledLessonResponse.withAccessPermission(authentication: JwtAuthenticationToken, authorizationService: ScheduledLessonAuthorizationService): ScheduledLessonResponse =
    copy(canExtend = status == MetaData.LessonStatuses.IN_PROGRESS && accessAllowed &&
        authentication.canManageSchedule() && authorizationService.canManageLesson(authentication, id))


internal fun participantMaterialAssignments(
    values: ValidatedScheduledLessonRequest,
    participants: List<ScheduledParticipant>,
): Map<String, UUID> {
    if (values.workMode == MetaData.LessonWorkModes.SHARED) {
        if (values.participantAssignments.isNotEmpty()) {
            throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.FIELD_REQUIRED, "workMode=PARALLEL")
        }
        return emptyMap()
    }

    val participantSubjects = participants.map { participant -> participant.subject }.toSet()
    if (participantSubjects.size < 2) {
        throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.FIELD_REQUIRED, "participantSubjects")
    }

    if (values.participantAssignments.isEmpty()) {
        val materialId = values.materialId
            ?: throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.FIELD_REQUIRED, "participantAssignments")
        return participantSubjects.associateWith { materialId }
    }

    val assigned = linkedMapOf<String, UUID>()
    values.participantAssignments.forEach { assignment ->
        assignment.participantSubjects.forEach { subject ->
            if (subject !in participantSubjects) {
                throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.UNKNOWN_PARTICIPANT_SUBJECT, subject)
            }
            if (assigned.putIfAbsent(subject, assignment.materialId) != null) {
                throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.FIELD_REQUIRED, "participantAssignments")
            }
        }
    }

    val missing = participantSubjects.firstOrNull { subject -> subject !in assigned }
    if (missing != null) {
        throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.FIELD_REQUIRED, "participantAssignments:$missing")
    }

    return assigned
}

internal fun ValidatedScheduledLessonRequest.newLesson(
    id: UUID,
    teacherUserId: UUID,
    occurrence: ScheduledLessonOccurrence,
    recurrenceSeriesId: UUID?,
    index: Int,
    recurrenceTotal: Int?,
    now: Instant,
) = LessonEntity(
    id = id,
    lessonTemplateId = lessonTemplateId,
    materialId = sharedMaterialId(),
    inheritTemplateMaterial = inheritTemplateMaterial,
    teacherUserId = teacherUserId,
    scheduledStart = occurrence.scheduledStart,
    scheduledEnd = occurrence.scheduledEnd,
    status = status,
    type = type,
    workMode = workMode,
    recurrenceSeriesId = recurrenceSeriesId,
    recurrenceIndex = recurrenceSeriesId?.let { index + 1 },
    recurrenceTotal = recurrenceTotal,
    livekitRoomName = "lesson-$id",
    createdAt = now,
    updatedAt = now,
)

internal fun ValidatedScheduledLessonRequest.applyTo(lesson: LessonEntity) {
    lesson.lessonTemplateId = lessonTemplateId
    lesson.materialId = sharedMaterialId()
    lesson.inheritTemplateMaterial = inheritTemplateMaterial
    advanceAccessPolicy(lesson, this)
    lesson.scheduledStart = scheduledStart
    lesson.scheduledEnd = scheduledEnd
    lesson.status = status
    lesson.type = type
    lesson.workMode = workMode
}
