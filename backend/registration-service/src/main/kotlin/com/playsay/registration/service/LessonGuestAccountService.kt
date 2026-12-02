package com.playsay.registration.service

import java.time.Clock
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException

/**
 * Creates and retires lesson-guest identities in the isolated guest realm. The gateway owns the
 * lesson decision (seat, auto-admit, teacher approval); this service only materialises the identity.
 */
@Service
class LessonGuestAccountService(
    private val guestKeycloak: LessonGuestKeycloakClient,
    private val clock: Clock,
) {
    fun provision(lessonId: UUID, attemptId: UUID, expiresAt: Instant): String {
        val now = Instant.now(clock)
        if (!expiresAt.isAfter(now) || expiresAt.isAfter(now.plus(MAX_GUEST_LIFETIME))) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Lesson guest expiry is invalid.")
        }
        return guestKeycloak.findOrCreateGuest(guestUsername(attemptId), lessonId, expiresAt)
    }

    fun revoke(subject: String) = guestKeycloak.logoutAndDisable(subject)

    fun delete(subject: String) {
        guestKeycloak.logoutAndDisable(subject)
        guestKeycloak.delete(subject)
    }

    private fun guestUsername(attemptId: UUID) = "lesson-guest-$attemptId"

    internal companion object {
        /**
         * The gateway asks for at most 36 hours (lesson end plus a 24-hour grace); five minutes cover
         * clock drift between the two services.
         */
        val MAX_GUEST_LIFETIME: java.time.Duration = java.time.Duration.ofHours(36).plusMinutes(5)
    }
}
