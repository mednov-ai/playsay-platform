package com.playsay.aitutor.service

import com.playsay.aitutor.config.MinorVoicePolicy
import com.playsay.aitutor.repo.ConversationSessionRepository
import com.playsay.aitutor.repo.LearnerStudentProfileRepository
import com.playsay.aitutor.dto.VoiceEligibilityBasis
import java.time.LocalDate
import java.time.Period
import com.playsay.aitutor.dto.AgePolicy
import com.playsay.aitutor.dto.VoiceEligibilityResponse
import com.playsay.aitutor.dto.VerifyVoiceEligibilityRequest
import com.playsay.aitutor.entity.LearnerAppUserEntity
import com.playsay.aitutor.entity.VoiceEligibilityEntity
import com.playsay.aitutor.repo.LearnerAppUserRepository
import com.playsay.aitutor.repo.VoiceEligibilityRepository
import org.springframework.data.repository.findByIdOrNull
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException
import java.time.Clock
import java.time.temporal.ChronoUnit
import java.util.UUID

@Service
class VoiceEligibilityService(
    private val users: LearnerAppUserRepository,
    private val profiles: LearnerStudentProfileRepository,
    private val ages: LearnerAgePolicyService,
    private val consents: VoiceEligibilityRepository,
    private val sessions: ConversationSessionRepository,
    private val school: MinorVoicePolicy,
    private val clock: Clock = Clock.systemUTC(),
) {
    @Transactional(propagation = Propagation.MANDATORY)
    fun requireCurrentAge(subject: String): AgePolicy = ages.resolve(subject).also { requireEligible(subject, it) }

    /** The learner lock orders revocations and Live access within the session transaction. */
    @Transactional(propagation = Propagation.MANDATORY)
    fun requireEligible(subject: String, age: AgePolicy) {
        val user = users.findByKeycloakSubject(subject) ?: deny()
        val current = users.lockById(user.id) ?: deny()
        if (!current.hasRole("STUDENT")) {
            if (age != AgePolicy.ADULT || !current.isSchoolStaff()) deny()
            return
        }
        val record = consents.findByIdOrNull(current.id) ?: deny()
        val birthDate = profiles.findByUserId(current.id)?.birthDate ?: deny()
        if (record.verifiedBirthDate != birthDate || ages.forBirthDate(birthDate) != age ||
            record.basis != basisFor(age) || record.revokedAt != null || !record.validUntil.isAfter(clock.instant())
        ) deny()
        if (age != AgePolicy.ADULT && !schoolAllowsMinor(birthDate, record.audioPolicyRevision)) deny()
    }

    private fun schoolAllowsMinor(birthDate: LocalDate, approvedTerms: String?): Boolean {
        val years = Period.between(birthDate, LocalDate.now(clock)).years
        return school.audioPolicyRevision.isNotBlank() && approvedTerms == school.audioPolicyRevision &&
            school.safetyEvalRevision.isNotBlank() && school.zdrBelowAge in 13..18 && (years >= school.zdrBelowAge || school.zdrApproval.isNotBlank())
    }

    private fun basisFor(age: AgePolicy) = if (age == AgePolicy.ADULT) VoiceEligibilityBasis.ADULT_AGE_VERIFICATION else VoiceEligibilityBasis.GUARDIAN_CONSENT

    @Transactional(readOnly = true)
    fun read(actor: String, student: UUID): VoiceEligibilityResponse {
        requireAdmin(actor, student)
        return consents.findByIdOrNull(student)?.toResponse() ?: throw ResponseStatusException(HttpStatus.NOT_FOUND)
    }

    @Transactional
    fun verify(actor: String, student: UUID, request: VerifyVoiceEligibilityRequest): VoiceEligibilityResponse {
        requireAdmin(actor, student)
        val target = users.lockById(student)
        if (target == null || !target.hasRole("STUDENT")) throw ResponseStatusException(HttpStatus.NOT_FOUND)
        val validUntil = request.validUntil.truncatedTo(ChronoUnit.MICROS)
        validateEvidence(student, request, validUntil)
        val current = consents.findByIdOrNull(student)
        if (current?.revokedAt == null && current?.verificationReference == request.verificationReference &&
            current.audioPolicyRevision == request.audioPolicyRevision && current.validUntil == validUntil &&
            current.basis == request.basis && current.verifiedBirthDate == request.verifiedBirthDate
        ) return current.toResponse()
        if (current?.revision != request.expectedRevision ||
            (current?.verificationReference == request.verificationReference)
        ) conflict()
        return consents.save(VoiceEligibilityEntity(
            studentUserId = student,
            revision = UUID.randomUUID(),
            verificationReference = request.verificationReference,
            audioPolicyRevision = request.audioPolicyRevision,
            basis = request.basis,
            verifiedBirthDate = request.verifiedBirthDate,
            validUntil = validUntil,
        )).toResponse()
    }

    @Transactional
    fun revoke(actor: String, student: UUID, expectedRevision: UUID) {
        requireAdmin(actor, student)
        val target = users.lockById(student) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND)
        val current = consents.findByIdOrNull(student) ?: return
        if (current.revokedAt != null) return
        if (current.revision != expectedRevision) conflict()
        current.revokedAt = clock.instant()
        current.revision = UUID.randomUUID()
        consents.save(current)
        sessions.requestLiveClosure(target.keycloakSubject)
    }

    private fun validateEvidence(student: UUID, request: VerifyVoiceEligibilityRequest, validUntil: java.time.Instant) {
        val birthDate = profiles.findByUserId(student)?.birthDate
        val validPolicy = when (request.basis) {
            VoiceEligibilityBasis.GUARDIAN_CONSENT -> school.audioPolicyRevision.isNotBlank() && request.audioPolicyRevision == school.audioPolicyRevision
            VoiceEligibilityBasis.ADULT_AGE_VERIFICATION -> request.audioPolicyRevision == null
        }
        if (birthDate != request.verifiedBirthDate || request.basis != basisFor(ages.forBirthDate(birthDate)) ||
            !validPolicy || !validUntil.isAfter(clock.instant())
        ) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Verified evidence must match current learner age, terms and expiry")
    }

    private fun LearnerAppUserEntity.isSchoolStaff() = hasRole("ADMIN") || hasRole("TEACHER")

    private fun requireAdmin(actor: String, student: UUID) {
        val manager = users.findByKeycloakSubject(actor)
        if (manager == null || manager.id == student || !manager.hasRole("ADMIN")) {
            throw ResponseStatusException(HttpStatus.FORBIDDEN)
        }
    }

    private fun LearnerAppUserEntity.hasRole(role: String) = roles.orEmpty().split(',').any { it.trim() == role }

    private fun deny(): Nothing = throw AiTutorResponseException(
        HttpStatus.FORBIDDEN, AiTutorErrorCodes.VOICE_NOT_AUTHORIZED, "Live voice is unavailable for this learner",
    )

    private fun conflict(): Nothing = throw ResponseStatusException(HttpStatus.CONFLICT, "Consent record changed")

    private fun VoiceEligibilityEntity.toResponse() =
        VoiceEligibilityResponse(revision, verificationReference, basis, audioPolicyRevision, validUntil, revokedAt)
}
