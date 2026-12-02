package com.playsay.registration.service

import java.time.Instant
import java.util.UUID

object LessonAccountKinds {
    const val USER = "USER"
    const val LESSON_GUEST = "LESSON_GUEST"
    val all = setOf(USER, LESSON_GUEST)
}

data class LessonGuestAccount(
    val subject: String,
    val enabled: Boolean,
    val lessonId: UUID?,
    val expiresAt: Instant?,
    val guestRole: Boolean,
)

/** Admin API access to the isolated `playsay-lesson-guest` realm. Guest users never get credentials. */
interface LessonGuestKeycloakClient {
    /** Idempotent by [username]; returns the Keycloak subject of the guest user. */
    fun findOrCreateGuest(username: String, lessonId: UUID, expiresAt: Instant): String

    fun findGuest(subject: String): LessonGuestAccount?

    fun logoutAndDisable(subject: String)

    fun delete(subject: String)
}

class UnconfiguredLessonGuestKeycloakClient : LessonGuestKeycloakClient {
    override fun findOrCreateGuest(username: String, lessonId: UUID, expiresAt: Instant): String =
        error("Lesson guest realm is not configured.")

    override fun findGuest(subject: String): LessonGuestAccount? = null

    override fun logoutAndDisable(subject: String) = Unit

    override fun delete(subject: String) = Unit
}
