package com.playsay.gateway.utils

import java.util.UUID
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken

const val LESSON_GUEST_ACCOUNT_KIND_CLAIM = "playsay_account_kind"
const val LESSON_GUEST_ACCOUNT_KIND = "lesson_guest"
const val LESSON_GUEST_LESSON_CLAIM = "playsay_lesson_id"

/** True only for tokens issued by the isolated lesson-guest realm and mapped to the guest authority. */
fun JwtAuthenticationToken.isLessonGuest(): Boolean =
    authorities.any { authority -> authority.authority == MetaData.Authorities.LESSON_GUEST }

/** Lesson bound into a guest token by Keycloak; null for ordinary school tokens or malformed claims. */
fun JwtAuthenticationToken.guestLessonId(): UUID? =
    token.getClaimAsString(LESSON_GUEST_LESSON_CLAIM)
        ?.let { value -> runCatching { UUID.fromString(value) }.getOrNull() }
