package com.playsay.aitutor.controller

import com.playsay.aitutor.config.security.requireSubject
import com.playsay.aitutor.dto.VerifyVoiceEligibilityRequest
import com.playsay.aitutor.service.VoiceEligibilityService
import jakarta.validation.Valid
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*
import org.springframework.web.server.ResponseStatusException
import java.util.UUID

@RestController
@RequestMapping("/api/ai-tutor/admin/students/{studentUserId}/voice-eligibility")
class VoiceEligibilityController(private val consents: VoiceEligibilityService) {
    @GetMapping
    fun read(auth: JwtAuthenticationToken, @PathVariable studentUserId: UUID) =
        consents.read(auth.adminSubject(), studentUserId)

    @PutMapping
    fun verify(auth: JwtAuthenticationToken, @PathVariable studentUserId: UUID, @Valid @RequestBody request: VerifyVoiceEligibilityRequest) =
        consents.verify(auth.adminSubject(), studentUserId, request)

    @DeleteMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    fun revoke(auth: JwtAuthenticationToken, @PathVariable studentUserId: UUID, @RequestParam expectedRevision: UUID) =
        consents.revoke(auth.adminSubject(), studentUserId, expectedRevision)

    private fun JwtAuthenticationToken.adminSubject(): String {
        val roles = token.getClaimAsMap("realm_access")?.get("roles") as? Collection<*>
        if (roles?.contains("ADMIN") != true) {
            throw ResponseStatusException(HttpStatus.FORBIDDEN)
        }
        return token.requireSubject()
    }
}
