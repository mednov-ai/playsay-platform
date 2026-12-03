package com.playsay.aitutor.dto

import java.time.LocalDate
import jakarta.validation.constraints.Size
import java.time.Instant
import java.util.UUID

enum class VoiceEligibilityBasis { GUARDIAN_CONSENT, ADULT_AGE_VERIFICATION }

data class VerifyVoiceEligibilityRequest(
    val basis: VoiceEligibilityBasis,
    val verifiedBirthDate: LocalDate,
    val verificationReference: UUID,
    @field:Size(max = 120) val audioPolicyRevision: String? = null,
    val validUntil: Instant,
    val expectedRevision: UUID? = null,
)

data class VoiceEligibilityResponse(
    val revision: UUID,
    val verificationReference: UUID,
    val basis: VoiceEligibilityBasis,
    val audioPolicyRevision: String?,
    val validUntil: Instant,
    val revokedAt: Instant?,
)
