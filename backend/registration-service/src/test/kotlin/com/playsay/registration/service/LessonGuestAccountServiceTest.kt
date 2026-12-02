package com.playsay.registration.service

import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.web.server.ResponseStatusException

class LessonGuestAccountServiceTest {
    private val now = Instant.parse("2026-12-02T10:00:00Z")
    private val keycloak = RecordingGuestKeycloak()
    private val service = LessonGuestAccountService(keycloak, Clock.fixed(now, ZoneOffset.UTC))

    @Test
    fun `accepts the longest lifetime the gateway requests`() {
        val lessonId = UUID.randomUUID()
        val attemptId = UUID.randomUUID()

        val subject = service.provision(lessonId, attemptId, now.plus(Duration.ofHours(36)))

        assertThat(subject).isEqualTo("subject-lesson-guest-$attemptId")
        assertThat(keycloak.created).containsExactly("lesson-guest-$attemptId")
    }

    @Test
    fun `rejects expiries in the past or beyond the maximum lifetime`() {
        listOf(now, now.minusSeconds(1), now.plus(Duration.ofHours(37))).forEach { expiresAt ->
            assertThatThrownBy { service.provision(UUID.randomUUID(), UUID.randomUUID(), expiresAt) }
                .isInstanceOf(ResponseStatusException::class.java)
        }
        assertThat(keycloak.created).isEmpty()
    }

    private class RecordingGuestKeycloak : LessonGuestKeycloakClient {
        val created = mutableListOf<String>()

        override fun findOrCreateGuest(username: String, lessonId: UUID, expiresAt: Instant): String {
            created += username
            return "subject-$username"
        }

        override fun findGuest(subject: String): LessonGuestAccount? = null

        override fun logoutAndDisable(subject: String) = Unit

        override fun delete(subject: String) = Unit
    }
}
