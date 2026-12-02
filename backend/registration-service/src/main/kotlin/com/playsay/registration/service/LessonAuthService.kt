package com.playsay.registration.service

import com.playsay.registration.entity.LessonAuthAssertionEntity
import com.playsay.registration.repo.LessonAuthAssertionRepo
import java.net.URI
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException

data class LessonResolvedIdentity(
    val subject: String,
    val email: String,
    val displayName: String?,
    val roles: Set<String>,
)

data class CreateLessonAuthAssertionCommand(
    val subject: String,
    val browserAttemptId: UUID,
    val clientId: String,
    val issuer: String,
    val callback: String,
    val rememberMe: Boolean,
    val accountKind: String = LessonAccountKinds.USER,
)

data class CreatedLessonAuthAssertion(val handle: String, val expiresAt: Instant)
data class RedeemedLessonAuthAssertion(val subject: String, val rememberMe: Boolean, val accountKind: String = LessonAccountKinds.USER)

private data class LessonAuthBinding(val clientId: String, val issuer: String)

@Service
@Suppress("LongParameterList")
class LessonAuthService(
    private val keycloak: KeycloakRegistrationClient,
    private val guestKeycloak: LessonGuestKeycloakClient,
    private val repo: LessonAuthAssertionRepo,
    private val tokens: RegistrationTokenService,
    private val clock: Clock,
    @param:Value("\${playsay.registration.lesson-auth.client-id:playsay-web}") private val expectedClientId: String,
    @param:Value("\${playsay.registration.lesson-auth.issuer:https://ops.honey.school/keycloak/realms/playsay}") private val expectedIssuer: String,
    @param:Value("\${playsay.registration.lesson-guest.client-id:playsay-lesson-guest}") private val guestClientId: String,
    @param:Value("\${playsay.registration.lesson-guest.issuer:}") private val guestIssuer: String,
    @param:Value("\${playsay.registration.lesson-auth.allowed-callback-origins:https://online.honey.school,https://online.honeyschool.ru,http://localhost:5173}") allowedCallbackOrigins: String,
) {
    private val callbackOrigins = allowedCallbackOrigins.split(',').map(String::trim).filter(String::isNotEmpty).toSet()
    private val bindings = buildMap {
        put(LessonAccountKinds.USER, LessonAuthBinding(expectedClientId, expectedIssuer.trimEnd('/')))
        if (guestIssuer.isNotBlank()) put(LessonAccountKinds.LESSON_GUEST, LessonAuthBinding(guestClientId, guestIssuer.trimEnd('/')))
    }

    fun resolveVerifiedEmail(email: String): LessonResolvedIdentity? {
        val normalized = email.trim().lowercase()
        val user = keycloak.findUserByEmail(normalized)?.let { keycloak.findUserBySubject(it.subject) ?: it } ?: return null
        if (!user.enabled || !user.emailVerified || user.email?.trim()?.lowercase() != normalized) return null
        return LessonResolvedIdentity(user.subject, normalized, user.displayName, user.roles)
    }

    @Transactional
    fun create(command: CreateLessonAuthAssertionCommand): CreatedLessonAuthAssertion {
        validateBinding(command.accountKind, command.clientId, command.issuer, command.callback)
        val now = Instant.now(clock)
        val subject = activeSubject(command.accountKind, command.subject, now)
            ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Lesson identity is unavailable.")
        val handle = tokens.newToken()
        val assertion = repo.saveAndFlush(
            LessonAuthAssertionEntity(
                handleHash = tokens.hash(handle),
                subject = subject,
                accountKind = command.accountKind,
                browserAttemptId = command.browserAttemptId,
                clientId = command.clientId,
                issuer = command.issuer.trimEnd('/'),
                callback = command.callback,
                rememberMe = command.rememberMe,
                expiresAt = now.plus(assertionTtl),
                createdAt = now,
            ),
        )
        return CreatedLessonAuthAssertion(handle, assertion.expiresAt)
    }

    @Transactional
    fun redeem(
        handle: String,
        clientId: String,
        issuer: String,
        callback: String,
        providerAccountKind: String? = null,
    ): RedeemedLessonAuthAssertion {
        val assertion = repo.lockByHandleHash(tokens.hash(handle.trim())) ?: throw invalidAssertion()
        validateBinding(assertion.accountKind, clientId, issuer, callback)
        val now = Instant.now(clock)
        if (providerAccountKind != null && providerAccountKind != assertion.accountKind) throw invalidAssertion()
        if (assertion.redeemedAt != null || !now.isBefore(assertion.expiresAt) ||
            assertion.clientId != clientId || assertion.issuer != issuer.trimEnd('/') || assertion.callback != callback
        ) {
            throw invalidAssertion()
        }
        val subject = activeSubject(assertion.accountKind, assertion.subject, now) ?: throw invalidAssertion()
        assertion.redeemedAt = now
        repo.saveAndFlush(assertion)
        // Guests never get a remember-me session, whatever the stored flag says.
        val rememberMe = assertion.rememberMe && assertion.accountKind == LessonAccountKinds.USER
        return RedeemedLessonAuthAssertion(subject, rememberMe, assertion.accountKind)
    }

    fun revokeSession(subject: String, sessionId: String) = keycloak.revokeSession(subject, sessionId)
    fun revokeAllSessions(subject: String) = keycloak.revokeAllSessions(subject)

    @Scheduled(fixedDelayString = "\${playsay.registration.lesson-auth.cleanup-delay-ms:3600000}")
    @Transactional
    fun cleanup() {
        repo.deleteExpiredOrRedeemedBefore(Instant.now(clock).minus(Duration.ofHours(1)))
    }

    private fun activeSubject(accountKind: String, subject: String, now: Instant): String? = when (accountKind) {
        LessonAccountKinds.USER -> keycloak.findUserBySubject(subject)?.takeIf { it.enabled }?.subject
        LessonAccountKinds.LESSON_GUEST -> guestKeycloak.findGuest(subject)
            ?.takeIf { guest -> guest.enabled && guest.guestRole && guest.lessonId != null && guest.expiresAt?.isAfter(now) == true }
            ?.subject
        else -> null
    }

    private fun validateBinding(accountKind: String, clientId: String, issuer: String, callback: String) {
        val binding = bindings[accountKind] ?: throw invalidAssertion()
        val callbackOrigin = runCatching { URI(callback).let { "${it.scheme}://${it.authority}" } }.getOrNull()
        if (clientId != binding.clientId || issuer.trimEnd('/') != binding.issuer || callbackOrigin !in callbackOrigins) {
            throw invalidAssertion()
        }
    }

    private fun invalidAssertion() = ResponseStatusException(HttpStatus.BAD_REQUEST, "Lesson authentication assertion is invalid.")

    private companion object {
        val assertionTtl: Duration = Duration.ofMinutes(2)
    }
}
