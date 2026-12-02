package com.playsay.gateway.service

import com.playsay.gateway.client.RegistrationGateway
import com.playsay.gateway.dto.LessonAccessAttemptResponse
import com.playsay.gateway.dto.LessonGuestProvisionRequest
import com.playsay.gateway.dto.LessonGuestSeatResponse
import com.playsay.gateway.dto.LessonGuestSettingsRequest
import com.playsay.gateway.dto.LessonGuestSettingsResponse
import com.playsay.gateway.entity.AppUserEntity
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.entity.LessonEntryAttemptEntity
import com.playsay.gateway.entity.LessonGuestSeatEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.realtime.LessonLobbyChangedEvent
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.LessonEntryAttemptRepo
import com.playsay.gateway.repo.LessonGuestSeatRepo
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.repo.schedule.LessonParticipantRepo
import com.playsay.gateway.entity.LessonParticipantEntity
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.requireSubject
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.slf4j.LoggerFactory
import org.springframework.context.ApplicationEventPublisher
import org.springframework.http.HttpStatus
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

object LessonGuestRequestKinds {
    const val GUEST = "GUEST"
}

object LessonGuestAdmittedBy {
    const val TEACHER = "TEACHER"
    const val AUTO = "AUTO"
}

/** Validated guest settings of one lesson; individual lessons carry at most one participant in total. */
object LessonGuestSettingsPolicy {
    const val MAX_GUESTS = 20

    fun validate(request: LessonGuestSettingsRequest, lessonType: String, rosterSize: Int): LessonGuestSettingsResponse {
        if (!request.enabled) {
            if (request.autoAdmit) throw invalid()
            return LessonGuestSettingsResponse(enabled = false, autoAdmit = false, maxGuests = 0)
        }
        if (request.maxGuests !in 1..MAX_GUESTS) throw invalid()
        if (lessonType == MetaData.LessonTypes.INDIVIDUAL && (rosterSize > 0 || request.maxGuests != 1)) throw invalid()
        return LessonGuestSettingsResponse(enabled = true, autoAdmit = request.autoAdmit, maxGuests = request.maxGuests)
    }

    /** Applies requested settings, or re-validates the current ones against the new type/roster when none are sent. */
    fun update(lesson: LessonEntity, request: LessonGuestSettingsRequest?, rosterSize: Int) {
        val effective = request ?: LessonGuestSettingsRequest(lesson.guestAccessEnabled, lesson.guestAutoAdmit, lesson.guestMaxCount)
        apply(lesson, validate(effective, lesson.type, rosterSize))
    }

    fun apply(lesson: LessonEntity, settings: LessonGuestSettingsResponse) {
        lesson.guestAccessEnabled = settings.enabled
        lesson.guestAutoAdmit = settings.autoAdmit
        lesson.guestMaxCount = settings.maxGuests
    }

    private fun invalid() = ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.LESSON_GUEST_SETTINGS_INVALID)
}

/** Normalises a guest display name: collapsed whitespace, no control characters, 1–60 characters. */
object LessonGuestNamePolicy {
    private val whitespace = Regex("\\s+")
    private val controls = Regex("[\\p{Cc}\\p{Cf}]")

    fun normalize(value: String): String? =
        value.replace(controls, " ").replace(whitespace, " ").trim().takeIf { it.length in 1..60 }
}

/**
 * Guest requests, teacher/automatic guest admission, guest kick and guest lifecycle. Lesson
 * participation decisions themselves stay in [LessonAccessDecision]; this service only changes seats.
 */
@Service
@Suppress("LongParameterList", "TooManyFunctions")
class LessonGuestAccessService(
    private val lessonRepo: LessonRepo,
    private val attemptRepo: LessonEntryAttemptRepo,
    private val seatRepo: LessonGuestSeatRepo,
    private val appUserRepo: AppUserRepo,
    private val participantRepo: LessonParticipantRepo,
    private val attemptGuard: LessonEntryAttemptGuard,
    private val registrationGateway: RegistrationGateway,
    private val handoffService: LessonAssertionHandoffService,
    private val rateLimit: LessonChallengeRateLimitService,
    private val authorizationService: ScheduledLessonAuthorizationService,
    private val auditService: LessonAccessAuditService,
    private val events: ApplicationEventPublisher,
    private val clock: Clock,
) {
    @Transactional(readOnly = true)
    fun settings(authentication: JwtAuthenticationToken, lessonId: UUID): LessonGuestSettingsResponse {
        requireManager(authentication, lessonId)
        return lessonRepo.findById(lessonId).orElse(null)?.guestSettings() ?: throw unavailable()
    }

    @Transactional
    fun updateSettings(
        authentication: JwtAuthenticationToken,
        lessonId: UUID,
        request: LessonGuestSettingsRequest,
    ): LessonGuestSettingsResponse {
        requireManager(authentication, lessonId)
        val lesson = lessonRepo.lockById(lessonId) ?: throw unavailable()
        val guestUserIds = seatRepo.findByLessonIdOrderBySeatNoAsc(lessonId).mapNotNullTo(hashSetOf()) { it.appUserId }
        val rosterSize = participantRepo.findByLessonId(lessonId).count { it.studentUserId !in guestUserIds }
        val settings = LessonGuestSettingsPolicy.validate(request, lesson.type, rosterSize)
        LessonGuestSettingsPolicy.apply(lesson, settings)
        lesson.updatedAt = Instant.now(clock)
        lessonRepo.save(lesson)
        events.publishEvent(LessonLobbyChangedEvent(lessonId))
        return settings
    }

    /** Whether the public link page may offer "join as guest"; reveals nothing beyond that flag. */
    @Transactional(readOnly = true)
    fun guestAccessOffered(lessonId: UUID): Boolean =
        lessonRepo.findById(lessonId).orElse(null)?.guestAccessEnabled == true

    @Transactional
    fun requestGuest(
        lessonId: UUID,
        attemptId: UUID,
        attemptSecret: String,
        displayName: String,
        previousAttemptId: UUID?,
        clientAddress: String,
    ): LessonAccessAttemptResponse {
        val now = Instant.now(clock)
        val attempt = attemptGuard.require(lessonId, attemptId, attemptSecret, now)
        val name = LessonGuestNamePolicy.normalize(displayName) ?: throw unavailable()
        val lesson = lessonRepo.lockById(lessonId)?.takeIf { it.guestAccessEnabled && it.status !in closedStatuses }
            ?: throw unavailable()
        if (attempt.state !in requestableStates) throw unavailable()
        if (!rateLimit.consume("guest-address", "$lessonId|$clientAddress", ADDRESS_REQUESTS_PER_HOUR) ||
            !rateLimit.consume("guest-lesson", lessonId.toString(), LESSON_REQUESTS_PER_HOUR)
        ) {
            throw ProjectResponseException.localized(HttpStatus.TOO_MANY_REQUESTS, MetaData.ErrorCodes.LESSON_GUEST_UNAVAILABLE)
        }
        val pending = attemptRepo.findByLessonIdAndStateOrderByCreatedAtAsc(lessonId, LOBBY_PENDING)
            .count { it.requestKind == LessonGuestRequestKinds.GUEST && now.isBefore(it.expiresAt) }
        if (pending >= MAX_PENDING_GUEST_REQUESTS) {
            throw ProjectResponseException.localized(HttpStatus.TOO_MANY_REQUESTS, MetaData.ErrorCodes.LESSON_GUEST_UNAVAILABLE)
        }
        attempt.requestKind = LessonGuestRequestKinds.GUEST
        attempt.lobbyLabel = name
        attempt.kickedGuestRetry = previousAttemptId?.let { previous ->
            seatRepo.findByAttemptId(previous)?.let { seat -> seat.lessonId == lessonId && seat.state == LessonGuestSeatStates.KICKED }
        } == true
        attempt.state = LOBBY_PENDING
        val deadline = lessonAccessDeadline(lesson.scheduledEnd, lesson.accessExtensionSeconds) ?: throw unavailable()
        attempt.expiresAt = minOf(maxOf(attempt.expiresAt, now.plus(PENDING_TTL)), deadline)
        attempt.updatedAt = now
        attemptRepo.save(attempt)
        auditService.record(lessonId, LessonAccessAuditEvent.GUEST_REQUESTED, LessonAccessAuditOutcome.ACCEPTED, LessonAccessActorKind.ANONYMOUS)
        if (tryAutoAdmit(lesson, attempt, clientAddress, now)) return handoffService.issue(attempt)
        events.publishEvent(LessonLobbyChangedEvent(lessonId))
        return pendingResponse(attempt, lesson, now)
    }

    /** Status poll of a pending guest: re-evaluates automatic admission once the window opens or a seat frees up. */
    @Transactional
    fun pollPending(attempt: LessonEntryAttemptEntity): LessonAccessAttemptResponse {
        val now = Instant.now(clock)
        val lesson = lessonRepo.lockById(attempt.lessonId) ?: return response(attempt, "CLOSED")
        if (!lesson.guestAccessEnabled || lesson.status in closedStatuses) return response(attempt, "CLOSED")
        if (tryAutoAdmit(lesson, attempt, null, now)) return handoffService.issue(attempt)
        return pendingResponse(attempt, lesson, now)
    }

    @Transactional
    fun admitByTeacher(authentication: JwtAuthenticationToken, lessonId: UUID, attemptId: UUID): String {
        requireManager(authentication, lessonId)
        val now = Instant.now(clock)
        val lesson = lessonRepo.lockById(lessonId)?.takeIf { it.guestAccessEnabled } ?: throw unavailable()
        val attempt = attemptRepo.lockById(attemptId)
        if (attempt == null || attempt.lessonId != lessonId || attempt.state != LOBBY_PENDING ||
            attempt.requestKind != LessonGuestRequestKinds.GUEST || !now.isBefore(attempt.expiresAt)
        ) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.LESSON_LOBBY_UNAVAILABLE)
        }
        if (!windowOpen(lesson, now)) throw unavailable()
        if (!hasFreeSeat(lesson)) {
            throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.LESSON_GUEST_LIMIT_REACHED)
        }
        admit(lesson, attempt, LessonGuestAdmittedBy.TEACHER, now)
        auditService.record(lessonId, LessonAccessAuditEvent.GUEST_ADMITTED, LessonAccessAuditOutcome.ACCEPTED, authentication.guestAuditActor())
        return "APPROVED"
    }

    /** Marks an admitted guest seat kicked and retires the guest identity; the caller runs the connection fan-out. */
    @Transactional
    fun kick(lessonId: UUID, seat: LessonGuestSeatEntity, actor: LessonAccessActorKind) {
        val now = Instant.now(clock)
        seat.state = LessonGuestSeatStates.KICKED
        seat.kickedAt = now
        seatRepo.save(seat)
        seat.guestSubject?.let(::retireIdentity)
        auditService.record(lessonId, LessonAccessAuditEvent.GUEST_KICKED, LessonAccessAuditOutcome.ACCEPTED, actor)
        events.publishEvent(LessonLobbyChangedEvent(lessonId))
    }

    @Transactional(readOnly = true)
    fun seats(lessonId: UUID): List<LessonGuestSeatResponse> =
        seatRepo.findByLessonIdOrderBySeatNoAsc(lessonId).map { seat ->
            LessonGuestSeatResponse(
                seatNo = seat.seatNo,
                subject = seat.guestSubject.takeIf { seat.state == LessonGuestSeatStates.ADMITTED },
                displayLabel = seat.displayLabel ?: "Guest ${seat.seatNo}",
                admittedBy = seat.admittedBy,
                state = seat.state,
                admittedAt = seat.admittedAt,
            )
        }

    @Transactional(readOnly = true)
    fun windowOpen(lessonId: UUID): Boolean =
        lessonRepo.findById(lessonId).orElse(null)?.let { windowOpen(it, Instant.now(clock)) } == true

    /**
     * Guest seats cascade away with a deleted lesson, and with them the cleanup job's only record of
     * the guest identities; remove those identities first. A failure keeps the lesson for a retry.
     */
    @Transactional
    fun retireGuestsBeforeLessonDeletion(lessonId: UUID) {
        seatRepo.findByLessonIdOrderBySeatNoAsc(lessonId)
            .filter { seat -> seat.identityRemovedAt == null }
            .forEach { seat -> seat.guestSubject?.let(registrationGateway::deleteLessonGuest) }
    }

    /** Retires guest identities of closed lessons or released/kicked seats and anonymises old labels. */
    @Scheduled(fixedDelayString = "\${playsay.lesson-guest.cleanup-delay-ms:600000}", initialDelay = 120_000)
    @Transactional
    fun cleanup() {
        val now = Instant.now(clock)
        seatRepo.findIdentityCleanupCandidates().forEach { seat ->
            val subject = seat.guestSubject ?: return@forEach
            val removed = runCatching { registrationGateway.deleteLessonGuest(subject) }
                .onFailure { logger.warn("lesson guest identity cleanup deferred lessonId={}", seat.lessonId) }
                .isSuccess
            if (removed) {
                if (seat.state == LessonGuestSeatStates.ADMITTED) seat.state = LessonGuestSeatStates.RELEASED
                seat.releasedAt = seat.releasedAt ?: now
                seat.identityRemovedAt = now
                seatRepo.save(seat)
            }
        }
        seatRepo.findAnonymizationCandidates(now.minus(ANONYMIZE_AFTER)).forEach { seat ->
            seat.displayLabel = null
            seat.anonymizedAt = now
            seatRepo.save(seat)
        }
    }

    private fun tryAutoAdmit(lesson: LessonEntity, attempt: LessonEntryAttemptEntity, clientAddress: String?, now: Instant): Boolean {
        if (!lesson.guestAutoAdmit || attempt.kickedGuestRetry || !windowOpen(lesson, now) || !hasFreeSeat(lesson)) return false
        val withinBurst = rateLimit.consume("guest-auto-lesson", lesson.id.toString(), AUTO_ADMITS_PER_LESSON_HOUR) &&
            (clientAddress == null || rateLimit.consume("guest-auto-address", "${lesson.id}|$clientAddress", AUTO_ADMITS_PER_ADDRESS))
        if (!withinBurst) return false
        admit(lesson, attempt, LessonGuestAdmittedBy.AUTO, now)
        auditService.record(lesson.id, LessonAccessAuditEvent.GUEST_AUTO_ADMITTED, LessonAccessAuditOutcome.ACCEPTED, LessonAccessActorKind.SYSTEM)
        return true
    }

    private fun admit(lesson: LessonEntity, attempt: LessonEntryAttemptEntity, admittedBy: String, now: Instant) {
        val deadline = lessonAccessDeadline(lesson.scheduledEnd, lesson.accessExtensionSeconds) ?: throw unavailable()
        val subject = registrationGateway.provisionLessonGuest(
            LessonGuestProvisionRequest(lesson.id, attempt.id, minOf(deadline.plus(IDENTITY_GRACE), now.plus(MAX_IDENTITY_LIFETIME))),
        ).subject
        val user = appUserRepo.findByKeycloakSubject(subject) ?: appUserRepo.save(
            AppUserEntity(
                keycloakSubject = subject,
                roles = MetaData.Roles.LESSON_GUEST,
                accountKind = MetaData.AccountKinds.LESSON_GUEST,
                createdAt = now,
                updatedAt = now,
            ),
        )
        if (user.accountKind != MetaData.AccountKinds.LESSON_GUEST) throw unavailable()
        // The participant row lets existing classroom queries (room, materials) resolve the guest;
        // roster views filter guest rows out and access is still fenced by the seat in LessonAccessDecision.
        participantRepo.save(
            LessonParticipantEntity(
                lessonId = lesson.id,
                studentUserId = user.id,
                attendanceStatus = MetaData.AttendanceStatuses.PLANNED,
            ),
        )
        seatRepo.save(
            LessonGuestSeatEntity(
                lessonId = lesson.id,
                seatNo = seatRepo.maxSeatNo(lesson.id) + 1,
                appUserId = user.id,
                guestSubject = subject,
                attemptId = attempt.id,
                displayLabel = attempt.lobbyLabel,
                admittedBy = admittedBy,
                state = LessonGuestSeatStates.ADMITTED,
                admittedAt = now,
            ),
        )
        attempt.targetSubject = subject
        attempt.confirmationMethod = "GUEST_$admittedBy"
        attempt.state = GUEST_ADMITTED
        attempt.rememberMe = false
        attempt.updatedAt = now
        attemptRepo.save(attempt)
        events.publishEvent(LessonLobbyChangedEvent(lesson.id))
    }

    private fun retireIdentity(subject: String) {
        runCatching { registrationGateway.revokeLessonGuest(subject) }
            .onFailure { logger.warn("lesson guest identity revocation failed; cleanup will retry") }
    }

    private fun hasFreeSeat(lesson: LessonEntity): Boolean =
        seatRepo.countByLessonIdAndState(lesson.id, LessonGuestSeatStates.ADMITTED) < lesson.guestMaxCount

    private fun windowOpen(lesson: LessonEntity, now: Instant): Boolean =
        isLessonInsideAccessWindow(lesson.status, lesson.scheduledStart, lesson.scheduledEnd, now, closedStatuses, lesson.accessExtensionSeconds)

    private fun pendingResponse(attempt: LessonEntryAttemptEntity, lesson: LessonEntity, now: Instant): LessonAccessAttemptResponse {
        val opensAt = lesson.scheduledStart?.minusSeconds(LESSON_ACCESS_GRACE_SECONDS)
        return if (opensAt?.isAfter(now) == true) {
            LessonAccessAttemptResponse(attempt.id, status = "WAITING_FOR_WINDOW", lessonId = attempt.lessonId, opensAt = opensAt)
        } else {
            response(attempt, "WAITING_FOR_TEACHER")
        }
    }

    private fun LessonEntity.guestSettings() = LessonGuestSettingsResponse(guestAccessEnabled, guestAutoAdmit, guestMaxCount)

    private fun requireManager(authentication: JwtAuthenticationToken, lessonId: UUID) {
        if (!authorizationService.canManageLesson(authentication, lessonId)) throw unavailable()
    }

    private fun response(attempt: LessonEntryAttemptEntity, status: String) =
        LessonAccessAttemptResponse(attempt.id, status = status, lessonId = attempt.lessonId, guestAccess = true)

    private fun unavailable() = ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.LESSON_GUEST_UNAVAILABLE)

    companion object {
        const val LOBBY_PENDING = "LOBBY_PENDING"
        const val GUEST_ADMITTED = "GUEST_ADMITTED"
        private val requestableStates = setOf("STARTED", "CONFIRMATION_REQUIRED")
        private val closedStatuses = setOf(MetaData.LessonStatuses.COMPLETED, MetaData.LessonStatuses.CANCELLED)
        private const val ADDRESS_REQUESTS_PER_HOUR = 10
        private const val LESSON_REQUESTS_PER_HOUR = 200
        private const val MAX_PENDING_GUEST_REQUESTS = 20
        private const val AUTO_ADMITS_PER_LESSON_HOUR = 60
        private const val AUTO_ADMITS_PER_ADDRESS = 3
        private val PENDING_TTL: Duration = Duration.ofMinutes(10)
        private val IDENTITY_GRACE: Duration = Duration.ofHours(24)
        private val MAX_IDENTITY_LIFETIME: Duration = Duration.ofHours(36)
        private val ANONYMIZE_AFTER: Duration = Duration.ofDays(30)
        private val logger = LoggerFactory.getLogger(LessonGuestAccessService::class.java)
    }
}

private fun JwtAuthenticationToken.guestAuditActor(): LessonAccessActorKind = when {
    authorities.any { it.authority == MetaData.Authorities.ADMIN } -> LessonAccessActorKind.ADMIN
    else -> LessonAccessActorKind.TEACHER
}

/** Single check of an anonymous browser attempt (id, lesson, expiry and secret) for every public entry endpoint. */
@Service
class LessonEntryAttemptGuard(
    private val attemptRepo: LessonEntryAttemptRepo,
    private val tokenService: LessonAccessTokenService,
) {
    fun require(lessonId: UUID, attemptId: UUID, secret: String, now: Instant): LessonEntryAttemptEntity {
        val attempt = attemptRepo.lockById(attemptId)
        if (attempt == null || attempt.lessonId != lessonId || !now.isBefore(attempt.expiresAt) ||
            !tokenService.matchesHash(secret, attempt.browserSecretHash)
        ) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.LESSON_ATTEMPT_INVALID)
        }
        return attempt
    }
}
