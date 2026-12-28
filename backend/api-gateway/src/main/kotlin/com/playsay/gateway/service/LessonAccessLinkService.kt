package com.playsay.gateway.service

import com.playsay.gateway.dto.LessonAccessAttemptResponse
import com.playsay.gateway.dto.LessonAccessLinkResponse
import com.playsay.gateway.dto.LessonAccessLinkUrls
import com.playsay.gateway.entity.LessonAccessLinkEntity
import com.playsay.gateway.entity.LessonEntryAttemptEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.repo.LessonAccessLinkRepo
import com.playsay.gateway.repo.LessonEntryAttemptRepo
import com.playsay.gateway.repo.schedule.LessonParticipantRepo
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.utils.requireSubject
import java.security.SecureRandom
import java.time.Clock
import java.time.Instant
import java.util.Base64
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
@Suppress("LongParameterList")
class LessonAccessLinkService(
    private val linkRepo: LessonAccessLinkRepo,
    private val attemptRepo: LessonEntryAttemptRepo,
    private val lessonRepo: LessonRepo,
    private val participantRepo: LessonParticipantRepo,
    private val authorizationService: ScheduledLessonAuthorizationService,
    private val tokenService: LessonAccessTokenService,
    private val originPolicy: LessonAccessOriginPolicy,
    private val auditService: LessonAccessAuditService,
    private val rateLimit: LessonChallengeRateLimitService,
    @param:Value("\${playsay.lesson-access.enabled:false}") private val enabled: Boolean,
    @param:Value("\${playsay.lesson-access.attempt-ttl-seconds:900}") private val attemptTtlSeconds: Long,
    private val clock: Clock = Clock.systemUTC(),
    private val secureRandom: SecureRandom = SecureRandom(),
) {
    @Transactional
    fun getOrCreate(authentication: JwtAuthenticationToken, lessonId: UUID): LessonAccessLinkResponse {
        requireEnabled()
        requireManager(authentication, lessonId)
        lessonRepo.lockById(lessonId) ?: throw notFound()
        val now = Instant.now(clock)
        val existing = linkRepo.lockActiveByLessonId(lessonId)
        val created = existing == null || existing.keyVersion != tokenService.keyVersion
        val active = if (created) {
            existing?.also {
                it.revokedAt = now
                it.rotatedAt = now
                linkRepo.save(it)
            }
            createLink(lessonId, authentication.token.requireSubject(), now)
        } else {
            ensureCodeHashes(requireNotNull(existing))
        }
        if (created) auditService.record(lessonId, LessonAccessAuditEvent.LINK_CREATED, LessonAccessAuditOutcome.ACCEPTED, authentication.actorKind())
        return active.toResponse()
    }

    @Transactional
    fun rotate(authentication: JwtAuthenticationToken, lessonId: UUID): LessonAccessLinkResponse {
        requireEnabled()
        requireManager(authentication, lessonId)
        lessonRepo.lockById(lessonId) ?: throw notFound()
        val now = Instant.now(clock)
        linkRepo.lockActiveByLessonId(lessonId)?.also {
            it.revokedAt = now
            it.rotatedAt = now
            linkRepo.save(it)
        }
        return createLink(lessonId, authentication.token.requireSubject(), now).also {
            auditService.record(lessonId, LessonAccessAuditEvent.LINK_ROTATED, LessonAccessAuditOutcome.ACCEPTED, authentication.actorKind())
        }.toResponse()
    }

    @Transactional
    fun revoke(authentication: JwtAuthenticationToken, lessonId: UUID) {
        requireEnabled()
        requireManager(authentication, lessonId)
        lessonRepo.lockById(lessonId) ?: throw notFound()
        val now = Instant.now(clock)
        linkRepo.lockActiveByLessonId(lessonId)?.also {
            it.revokedAt = now
            linkRepo.save(it)
        }
        auditService.record(lessonId, LessonAccessAuditEvent.LINK_REVOKED, LessonAccessAuditOutcome.ACCEPTED, authentication.actorKind())
    }

    @Transactional
    fun start(lessonId: UUID, token: String, requestOrigin: String): LessonAccessAttemptResponse {
        requireEnabled()
        val acceptedOrigin = originPolicy.resolve(requestOrigin) ?: throw invalidLink()
        val link = linkRepo.findFirstByLessonIdAndRevokedAtIsNullOrderByRevisionDesc(lessonId) ?: throw invalidLink()
        if (!tokenService.matches(token, lessonId, link.revision, link.keyVersion) ||
            !tokenService.matchesHash(token, link.tokenHash)
        ) {
            throw invalidLink()
        }
        return createAttempt(lessonId, link, acceptedOrigin)
    }

    @Transactional
    fun startCompact(alias: String, requestOrigin: String): LessonAccessAttemptResponse {
        requireEnabled()
        val acceptedOrigin = originPolicy.resolve(requestOrigin) ?: throw invalidLink()
        val link = linkRepo.findFirstByAliasHashAndRevokedAtIsNull(tokenService.hash(alias)) ?: throw invalidLink()
        if (!tokenService.matchesAlias(alias, link.lessonId, link.revision, link.keyVersion)) throw invalidLink()
        return createAttempt(link.lessonId, link, acceptedOrigin)
    }

    @Transactional
    fun startByCode(input: String, requestOrigin: String, clientAddress: String): LessonAccessAttemptResponse {
        requireEnabled()
        val acceptedOrigin = originPolicy.resolve(requestOrigin) ?: throw invalidLink()
        if (!rateLimit.consume("lesson-code-address", clientAddress, CODE_STARTS_PER_ADDRESS_HOUR)) {
            throw ProjectResponseException.localized(HttpStatus.TOO_MANY_REQUESTS, MetaData.ErrorCodes.LESSON_ACCESS_INVALID)
        }
        val code = LessonCodeFormat.normalize(input) ?: throw invalidLink()
        val link = linkRepo.findFirstByShortCodeHashAndRevokedAtIsNull(tokenService.codeHash(code)) ?: throw invalidLink()
        if (!tokenService.matchesCode(code, link.lessonId, link.revision, link.keyVersion)) throw invalidLink()
        return createAttempt(link.lessonId, link, acceptedOrigin)
    }

    private fun createAttempt(
        lessonId: UUID,
        link: LessonAccessLinkEntity,
        acceptedOrigin: String,
    ): LessonAccessAttemptResponse {
        val now = Instant.now(clock)
        val lesson = lessonRepo.findById(lessonId).orElse(null) ?: throw invalidLink()
        if (lesson.status in closedStatuses || lessonAccessDeadline(lesson.scheduledEnd, lesson.accessExtensionSeconds)?.let { !now.isBefore(it) } != false) {
            throw ProjectResponseException.localized(HttpStatus.GONE, MetaData.ErrorCodes.LESSON_ACCESS_CLOSED)
        }

        val browserSecret = randomSecret()
        val expiry = minOf(now.plusSeconds(attemptTtlSeconds), requireNotNull(lessonAccessDeadline(lesson.scheduledEnd, lesson.accessExtensionSeconds)))
        val attempt = attemptRepo.save(
            LessonEntryAttemptEntity(
                lessonId = lessonId,
                linkRevision = link.revision,
                browserSecretHash = tokenService.hash(browserSecret),
                requestOrigin = acceptedOrigin,
                state = "STARTED",
                expiresAt = expiry,
                createdAt = now,
                updatedAt = now,
            ),
        )
        auditService.record(lessonId, LessonAccessAuditEvent.LINK_STARTED, LessonAccessAuditOutcome.ACCEPTED, LessonAccessActorKind.ANONYMOUS)
        val opensAt = lesson.scheduledStart?.minusSeconds(LESSON_ACCESS_GRACE_SECONDS)
        val waiting = opensAt?.isAfter(now) == true
        return LessonAccessAttemptResponse(
            attemptId = attempt.id,
            attemptSecret = browserSecret,
            status = if (waiting) "WAITING_FOR_WINDOW" else "CONFIRMATION_REQUIRED",
            lessonId = lessonId,
            opensAt = opensAt.takeIf { waiting },
            retryAfterSeconds = opensAt?.epochSecond?.minus(now.epochSecond)?.coerceAtLeast(1)?.takeIf { waiting },
            guestAccess = lesson.guestEntryOpen(),
            emailCodeAvailable = participantRepo.findRosterByLessonId(lessonId).isNotEmpty(),
        )
    }

    private fun createLink(lessonId: UUID, actorSubject: String, now: Instant): LessonAccessLinkEntity {
        val revision = (linkRepo.findFirstByLessonIdOrderByRevisionDesc(lessonId)?.revision ?: 0) + 1
        val token = tokenService.derive(lessonId, revision)
        val alias = tokenService.deriveAlias(lessonId, revision)
        val code = tokenService.deriveCode(lessonId, revision)
        return linkRepo.save(
            LessonAccessLinkEntity(
                lessonId = lessonId,
                tokenHash = tokenService.hash(token),
                aliasHash = tokenService.hash(alias),
                shortCodeHash = tokenService.codeHash(code),
                revision = revision,
                keyVersion = tokenService.keyVersion,
                origin = originPolicy.defaultOrigin,
                createdBySubject = actorSubject,
                createdAt = now,
            ),
        )
    }

    private fun LessonAccessLinkEntity.toResponse(): LessonAccessLinkResponse {
        val alias = tokenService.deriveAlias(lessonId, revision, keyVersion)
        val code = LessonCodeFormat.display(tokenService.deriveCode(lessonId, revision, keyVersion))
        val ruUrl = originPolicy.codeUrl(originPolicy.rfOrigin, code)
        val schoolUrl = originPolicy.codeUrl(originPolicy.directOrigin, code)
        return LessonAccessLinkResponse(
            lessonId = lessonId,
            url = ruUrl,
            alias = alias,
            code = code,
            defaultOrigin = "RU",
            urls = LessonAccessLinkUrls(ru = ruUrl, school = schoolUrl),
            revision = revision,
            createdAt = createdAt,
            revokedAt = revokedAt,
        )
    }

    private fun ensureCodeHashes(link: LessonAccessLinkEntity): LessonAccessLinkEntity {
        if (link.aliasHash != null && link.shortCodeHash != null) return link
        if (link.aliasHash == null) link.aliasHash = tokenService.hash(tokenService.deriveAlias(link.lessonId, link.revision, link.keyVersion))
        if (link.shortCodeHash == null) link.shortCodeHash = tokenService.codeHash(tokenService.deriveCode(link.lessonId, link.revision, link.keyVersion))
        return linkRepo.save(link)
    }

    private fun requireManager(authentication: JwtAuthenticationToken, lessonId: UUID) {
        if (!authorizationService.canManageLesson(authentication, lessonId)) throw notFound()
    }

    private fun randomSecret(): String = ByteArray(32)
        .also(secureRandom::nextBytes)
        .let { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }

    private fun requireEnabled() {
        if (!enabled) throw notFound()
    }

    private fun notFound() = ProjectResponseException.localized(
        HttpStatus.NOT_FOUND,
        MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND,
    )

    private fun invalidLink() = ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.LESSON_ACCESS_INVALID)

    private companion object {
        const val CODE_STARTS_PER_ADDRESS_HOUR = 60
        val closedStatuses = setOf(MetaData.LessonStatuses.COMPLETED, MetaData.LessonStatuses.CANCELLED)
    }
}

private fun JwtAuthenticationToken.actorKind(): LessonAccessActorKind = when {
    authorities.any { it.authority == MetaData.Authorities.ADMIN } -> LessonAccessActorKind.ADMIN
    authorities.any { it.authority == MetaData.Authorities.TEACHER } -> LessonAccessActorKind.TEACHER
    else -> LessonAccessActorKind.STUDENT
}
