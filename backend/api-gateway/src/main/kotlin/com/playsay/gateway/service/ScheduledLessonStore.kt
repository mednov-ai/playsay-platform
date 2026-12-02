package com.playsay.gateway.service

import com.playsay.gateway.dto.*
import com.playsay.gateway.entity.*
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.realtime.*
import com.playsay.gateway.repo.*
import com.playsay.gateway.repo.schedule.*
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.isLessonGuest
import com.playsay.gateway.dto.LessonGuestSettingsRequest
import com.playsay.gateway.utils.requireSubject
import java.time.Instant
import java.util.UUID
import org.springframework.context.ApplicationEventPublisher
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

@Component
@Suppress("LongParameterList")
class ScheduledLessonStore(
    private val lessonRepo: LessonRepo,
    private val lessonParticipantRepo: LessonParticipantRepo,
    private val lessonTemplateRepo: LessonTemplateRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val appUserRepo: AppUserRepo,
    private val userProfileStore: UserProfileStore,
    private val authorizationService: ScheduledLessonAuthorizationService,
    private val lessonAccess: LessonAccessDecision,
    private val studentAccessService: ScheduledLessonStudentAccessService,
    private val lessonReminderService: LessonReminderService,
    private val lessonEmailReminderRepo: LessonEmailReminderRepo,
    private val participantLinkService: ScheduledLessonParticipantLinkService,
    private val lessonAccessLinkService: LessonAccessLinkService,
    private val materialAssignmentService: ScheduledLessonMaterialAssignmentService,
    private val eventPublisher: ApplicationEventPublisher,
    private val guestSeatRepo: com.playsay.gateway.repo.LessonGuestSeatRepo,
    private val guestAccess: LessonGuestAccessService,
    private val clock: java.time.Clock = java.time.Clock.systemUTC(),
) {
    @Transactional(readOnly = true)
    fun list(authentication: JwtAuthenticationToken): List<ScheduledLessonResponse> {
        val rows = if (authentication.canManageSchedule()) {
            lessonRepo.findScheduleRowsForManager().filter { row -> authorizationService.canManageLesson(authentication, row.id) }
        } else {
            val now = clock.instant()
            lessonRepo.findScheduleRowsForStudent(
                subject = authentication.token.requireSubject(),
                visibleUntil = lessonAccessEndsAfter(now),
                excludedStatuses = expiredParticipantStatuses,
            )
        }
        return rows.withParticipants().map { it.copy(canExtend = authentication.canManageSchedule() && it.status == MetaData.LessonStatuses.IN_PROGRESS && it.accessAllowed) }
    }

    @Transactional(readOnly = true)
    fun get(authentication: JwtAuthenticationToken, lessonId: UUID): ScheduledLessonResponse =
        findVisible(authentication, lessonId)?.withParticipants()?.withAccessPermission(authentication, authorizationService)
            ?.let { lesson -> if (authentication.isLessonGuest()) lesson.copy(participants = emptyList()) else lesson }
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)

    @Transactional
    fun create(authentication: JwtAuthenticationToken, request: ScheduledLessonRequest): ScheduledLessonResponse {
        authentication.requireScheduleManager()
        val teacherUserId = userProfileStore.currentUserId(authentication)
        val values = request.validated()
        requireCreateStatus(values.status)
        validateLessonTemplate(values.lessonTemplateId)
        validateMaterialId(authentication, values.materialId)
        values.participantAssignments.forEach { assignment -> validateMaterialId(authentication, assignment.materialId) }
        val participants = participants(values.participantSubjects)
        val materialAssignments = participantMaterialAssignments(values, participants)
        val guestSettings = LessonGuestSettingsPolicy.validate(request.guestAccess ?: LessonGuestSettingsRequest(false), values.type, participants.size)
        val now = clock.instant()
        val occurrences = values.occurrences()
        val recurrenceSeriesId = values.recurrence?.let { UUID.randomUUID() }
        val recurrenceTotal = values.recurrence?.let { occurrences.size }
        val lessonIds = occurrences.map { UUID.randomUUID() }
        val sourceId = recurrenceSeriesId ?: lessonIds.first()
        if (values.status != MetaData.LessonStatuses.CANCELLED) {
            studentAccessService.prepare(
                authentication = authentication,
                actorUserId = teacherUserId,
                lessonTeacherUserId = teacherUserId,
                studentUserIds = participants.map(ScheduledParticipant::userId),
                scheduledEndsAt = occurrences.mapNotNull { occurrence -> occurrence.scheduledEnd ?: occurrence.scheduledStart }.maxOrNull(),
                sourceId = sourceId,
                auditAction = SCHEDULE_CREATE_AUDIT,
            )
        }

        occurrences.forEachIndexed { index, occurrence ->
            val id = lessonIds[index]
            lessonRepo.saveAndFlush(
                LessonEntity(
                    id = id,
                    lessonTemplateId = values.lessonTemplateId,
                    materialId = values.sharedMaterialId(),
                    inheritTemplateMaterial = values.inheritTemplateMaterial,
                    teacherUserId = teacherUserId,
                    scheduledStart = occurrence.scheduledStart,
                    scheduledEnd = occurrence.scheduledEnd,
                    status = values.status,
                    type = values.type,
                    workMode = values.workMode,
                    recurrenceSeriesId = recurrenceSeriesId,
                    recurrenceIndex = recurrenceSeriesId?.let { index + 1 },
                    recurrenceTotal = recurrenceTotal,
                    livekitRoomName = "lesson-$id",
                    createdAt = now,
                    updatedAt = now,
                ).also { lesson -> LessonGuestSettingsPolicy.apply(lesson, guestSettings) },
            )
            replaceParticipants(id, participants, materialAssignments)
            lessonReminderService.rebuildPendingReminders(
                lessonId = id,
                teacherUserId = teacherUserId,
                participantUserIds = participants.map { participant -> participant.userId },
                scheduledStart = occurrence.scheduledStart,
                status = values.status,
                now = now,
            )
        }
        studentAccessService.synchronize(
            sourceId = sourceId,
            lessonTeacherUserId = teacherUserId,
            actorUserId = teacherUserId,
            allowNewScheduleDelegations = authentication.isScheduleAdmin(),
            auditAction = SCHEDULE_CREATE_AUDIT,
        )
        val createdLessons = lessonIds.map { id -> requireNotNull(lessonRepo.findScheduleRowById(id)).withParticipants() }

        createdLessons.forEach { created -> eventPublisher.publishEvent(LessonChangedEvent(created)) }
        return createdLessons.first()
    }

    @Transactional
    fun update(
        authentication: JwtAuthenticationToken,
        lessonId: UUID,
        request: ScheduledLessonRequest,
    ): ScheduledLessonResponse {
        authentication.requireScheduleManager()
        val lesson = lessonRepo.lockById(lessonId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        requireLessonManagement(authentication, lessonId)
        val actorUserId = userProfileStore.currentUserId(authentication)
        val values = request.validated(allowRecurrence = false)
        requireUpdateStatus(lesson.status, values.status)
        validateLessonTemplate(values.lessonTemplateId)
        validateMaterialId(authentication, values.materialId)
        values.participantAssignments.forEach { assignment -> validateMaterialId(authentication, assignment.materialId) }
        val participants = participants(values.participantSubjects)
        val materialAssignments = participantMaterialAssignments(values, participants)
        val sourceId = lesson.recurrenceSeriesId ?: lesson.id
        if (values.status != MetaData.LessonStatuses.CANCELLED) {
            val scheduledEndsAt = (lessonRepo.findByScheduleSourceId(sourceId)
                .filter { sourceLesson -> sourceLesson.id != lesson.id && sourceLesson.status != MetaData.LessonStatuses.CANCELLED }
                .mapNotNull { sourceLesson -> sourceLesson.scheduledEnd ?: sourceLesson.scheduledStart } +
                listOfNotNull(values.scheduledEnd ?: values.scheduledStart)).maxOrNull()
            studentAccessService.prepare(
                authentication = authentication,
                actorUserId = actorUserId,
                lessonTeacherUserId = requireNotNull(lesson.teacherUserId),
                studentUserIds = participants.map(ScheduledParticipant::userId),
                scheduledEndsAt = scheduledEndsAt,
                sourceId = sourceId,
                auditAction = SCHEDULE_UPDATE_AUDIT,
            )
        }

        lesson.lessonTemplateId = values.lessonTemplateId
        lesson.materialId = values.sharedMaterialId()
        lesson.inheritTemplateMaterial = values.inheritTemplateMaterial
        advanceAccessPolicy(lesson, values)
        lesson.scheduledStart = values.scheduledStart
        lesson.scheduledEnd = values.scheduledEnd
        lesson.status = values.status
        lesson.type = values.type
        lesson.workMode = values.workMode
        LessonGuestSettingsPolicy.update(lesson, request.guestAccess, participants.size)
        lesson.updatedAt = Instant.now()
        lessonRepo.saveAndFlush(lesson)

        replaceParticipants(lessonId, participants, materialAssignments)
        lessonReminderService.rebuildPendingReminders(
            lessonId = lessonId,
            teacherUserId = lesson.teacherUserId,
            participantUserIds = participants.map { participant -> participant.userId },
            scheduledStart = lesson.scheduledStart,
            status = lesson.status,
        )
        studentAccessService.synchronize(
            sourceId = sourceId,
            lessonTeacherUserId = requireNotNull(lesson.teacherUserId),
            actorUserId = actorUserId,
            allowNewScheduleDelegations = authentication.isScheduleAdmin(),
            auditAction = SCHEDULE_UPDATE_AUDIT,
        )
        val updated = requireNotNull(lessonRepo.findScheduleRowById(lessonId)).withParticipants()
        eventPublisher.publishEvent(LessonChangedEvent(updated))
        return updated
    }

    fun assignSharedMaterial(
        authentication: JwtAuthenticationToken,
        lessonId: UUID,
        materialId: UUID,
    ): ScheduledLessonResponse = materialAssignmentService.assignShared(authentication, lessonId, materialId)

    fun assignParticipantMaterial(
        authentication: JwtAuthenticationToken,
        lessonId: UUID,
        participantSubject: String,
        materialId: UUID,
    ): ScheduledLessonResponse =
        materialAssignmentService.assignParticipant(authentication, lessonId, participantSubject, materialId)

    @Transactional
    fun delete(authentication: JwtAuthenticationToken, lessonId: UUID) {
        authentication.requireScheduleManager()
        requireLessonManagement(authentication, lessonId)
        val lesson = lessonRepo.lockById(lessonId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        val actorUserId = userProfileStore.currentUserId(authentication)
        val sourceId = lesson.recurrenceSeriesId ?: lesson.id
        val lessonTeacherUserId = requireNotNull(lesson.teacherUserId)
        lessonEmailReminderRepo.deleteByLessonId(lessonId)
        guestAccess.retireGuestsBeforeLessonDeletion(lessonId)
        lessonRepo.deleteById(lessonId)
        lessonRepo.flush()
        studentAccessService.synchronize(
            sourceId = sourceId,
            lessonTeacherUserId = lessonTeacherUserId,
            actorUserId = actorUserId,
            allowNewScheduleDelegations = authentication.isScheduleAdmin(),
            auditAction = SCHEDULE_UPDATE_AUDIT,
        )
        eventPublisher.publishEvent(LessonDeletedEvent(lessonId))
    }

    @Transactional
    fun complete(authentication: JwtAuthenticationToken, lessonId: UUID): ScheduledLessonResponse {
        authentication.requireScheduleManager()
        val lesson = lessonRepo.lockById(lessonId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        requireLessonManagement(authentication, lessonId)
        val now = clock.instant()
        lesson.accessRevision = Math.incrementExact(lesson.accessRevision)
        lesson.status = MetaData.LessonStatuses.COMPLETED
        lesson.actualEnd = now
        lesson.updatedAt = now
        lessonRepo.save(lesson)
        lessonReminderService.cancelPendingReminders(lessonId)

        val completed = requireNotNull(lessonRepo.findScheduleRowById(lessonId)).withParticipants()
        eventPublisher.publishEvent(LessonChangedEvent(completed))
        return completed
    }

    @Transactional
    fun createParticipantLinks(authentication: JwtAuthenticationToken, lessonId: UUID): ScheduledLessonParticipantLinksResponse {
        authentication.requireScheduleManager()
        requireLessonManagement(authentication, lessonId)
        val lesson = lessonRepo.findScheduleRowById(lessonId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        val sharedLink = lessonAccessLinkService.getOrCreate(authentication, lessonId)
        return participantLinkService.createLinks(lesson, participantsFor(listOf(lessonId)), sharedLink.url)
    }

    private fun findVisible(authentication: JwtAuthenticationToken, lessonId: UUID): ScheduledLessonRow? {
        val lesson = if (authentication.canManageSchedule()) {
            lessonRepo.findScheduleRowById(lessonId)?.takeIf { authorizationService.canManageLesson(authentication, lessonId) }
        } else {
            lessonRepo.findScheduleRowByIdForStudent(lessonId, authentication.token.requireSubject())
        } ?: return null
        if (authentication.canManageSchedule()) {
            return lesson
        }

        if (!lesson.isVisibleToParticipant(Instant.now())) {
            return null
        }

        return lesson.takeIf { lessonAccess.participation(authentication, lessonId) != null }
    }

    private fun List<ScheduledLessonRow>.withParticipants(): List<ScheduledLessonResponse> {
        if (isEmpty()) {
            return emptyList()
        }

        val participantsByLesson = participantsFor(map { lesson -> lesson.id }).groupBy { participant -> participant.lessonId }
        val now = clock.instant()
        return map { lesson -> lesson.toResponse(participantsByLesson[lesson.id].orEmpty(), now) }
    }

    private fun ScheduledLessonRow.withParticipants(): ScheduledLessonResponse =
        toResponse(participantsFor(listOf(id)), clock.instant())

    private fun participantsFor(lessonIds: List<UUID>): List<LessonParticipantRow> {
        if (lessonIds.isEmpty()) {
            return emptyList()
        }

        // Admitted guests have participant rows for classroom queries but are not roster members.
        val guestSubjects = lessonIds.flatMap { lessonId -> guestSeatRepo.findByLessonIdOrderBySeatNoAsc(lessonId) }
            .mapNotNullTo(hashSetOf()) { seat -> seat.guestSubject }
        return lessonParticipantRepo.findParticipantRowsByLessonIds(lessonIds).filter { row -> row.subject !in guestSubjects }
    }

    private fun participants(subjects: List<String>): List<ScheduledParticipant> {
        val cleanedSubjects = subjects.mapNotNull { subject -> subject.trim().takeIf { it.isNotEmpty() } }.distinct()
        if (cleanedSubjects.isEmpty()) {
            return emptyList()
        }
        val users = appUserRepo.findByKeycloakSubjectIn(cleanedSubjects)
            .filter { user -> user.accountKind != MetaData.AccountKinds.LESSON_GUEST }
            .associate { user -> user.keycloakSubject to user.id }

        val missingSubjects = cleanedSubjects.filter { subject -> subject !in users }
        if (missingSubjects.isNotEmpty()) {
            throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.UNKNOWN_PARTICIPANT_SUBJECT, missingSubjects.first())
        }

        return cleanedSubjects.map { subject -> ScheduledParticipant(subject = subject, userId = requireNotNull(users[subject])) }
    }

    private fun requireLessonManagement(authentication: JwtAuthenticationToken, lessonId: UUID) {
        if (!authorizationService.canManageLesson(authentication, lessonId)) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        }
    }

    private fun participantMaterialAssignments(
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

    private fun replaceParticipants(
        lessonId: UUID,
        participants: List<ScheduledParticipant>,
        materialAssignments: Map<String, UUID>,
    ) {
        val guestUserIds = guestSeatRepo.findByLessonIdOrderBySeatNoAsc(lessonId).mapNotNullTo(hashSetOf()) { seat -> seat.appUserId }
        lessonParticipantRepo.deleteAll(lessonParticipantRepo.findByLessonId(lessonId).filter { row -> row.studentUserId !in guestUserIds })
        lessonParticipantRepo.flush()
        lessonParticipantRepo.saveAll(
            participants.map { participant ->
                LessonParticipantEntity(
                    id = UUID.randomUUID(),
                    lessonId = lessonId,
                    studentUserId = participant.userId,
                    materialId = materialAssignments[participant.subject],
                    attendanceStatus = MetaData.AttendanceStatuses.PLANNED,
                )
            },
        )
    }

    private fun validateLessonTemplate(lessonTemplateId: UUID?) {
        if (lessonTemplateId == null) {
            return
        }

        if (!lessonTemplateRepo.existsById(lessonTemplateId)) {
            throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.LESSON_TEMPLATE_ID_NOT_FOUND)
        }
    }

    private fun validateMaterialId(authentication: JwtAuthenticationToken, materialId: UUID?) {
        if (materialId == null) {
            return
        }
        val exists = if (authentication.isScheduleAdmin()) {
            lessonMaterialRepo.existsByIdAndStatusNot(materialId, MetaData.MaterialStatuses.ARCHIVED)
        } else {
            lessonMaterialRepo.countVisibleActiveForUser(
                materialId = materialId,
                currentUserId = userProfileStore.currentUserId(authentication),
                archivedStatus = MetaData.MaterialStatuses.ARCHIVED,
                publicVisibility = MetaData.MaterialVisibility.PUBLIC,
                publishedStatus = MetaData.MaterialStatuses.PUBLISHED,
            ) > 0
        }

        if (!exists) {
            throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_ID_NOT_FOUND)
        }
    }

    private fun requireCreateStatus(status: String) {
        if (status != MetaData.LessonStatuses.SCHEDULED) {
            throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.SCHEDULED_LESSON_INVALID_STATUS_TRANSITION)
        }
    }

    private fun requireUpdateStatus(currentStatus: String, requestedStatus: String) {
        val allowed = requestedStatus == currentStatus ||
            (requestedStatus == MetaData.LessonStatuses.CANCELLED && currentStatus !in closedScheduleStatuses)
        if (!allowed) {
            throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.SCHEDULED_LESSON_INVALID_STATUS_TRANSITION)
        }
    }

}
private val closedScheduleStatuses = setOf(MetaData.LessonStatuses.COMPLETED, MetaData.LessonStatuses.CANCELLED)
