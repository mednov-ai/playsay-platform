package com.playsay.aitutor.entity

import com.playsay.aitutor.dto.VoiceEligibilityBasis
import java.time.LocalDate
import jakarta.persistence.Enumerated
import jakarta.persistence.EnumType
import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

@Entity
@Table(name = "ai_tutor_voice_eligibility")
class VoiceEligibilityEntity(
    @Id @Column(name = "student_user_id") var studentUserId: UUID,
    @Column(name = "revision", nullable = false) var revision: UUID,
    @Column(name = "verification_reference", nullable = false) var verificationReference: UUID,
    @Enumerated(EnumType.STRING) @Column(nullable = false, length = 32) var basis: VoiceEligibilityBasis,
    @Column(name = "verified_birth_date", nullable = false) var verifiedBirthDate: LocalDate,
    @Column(name = "audio_policy_revision", length = 120) var audioPolicyRevision: String?,
    @Column(name = "valid_until", nullable = false) var validUntil: Instant,
    @Column(name = "revoked_at") var revokedAt: Instant? = null,
)
