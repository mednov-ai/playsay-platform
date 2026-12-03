package com.playsay.aitutor.controller

import com.playsay.aitutor.config.security.requireSubject
import com.playsay.aitutor.dto.TutorConnectRequest
import com.playsay.aitutor.service.TutorLiveCalls
import jakarta.validation.Valid
import org.springframework.http.CacheControl
import org.springframework.http.ResponseEntity
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*
import java.util.UUID

@RestController
@RequestMapping("/api/ai-tutor")
class TutorLiveController(private val live: TutorLiveCalls) {
    @PostMapping("/sessions/{sessionId}/connect")
    fun connect(authentication: JwtAuthenticationToken, @PathVariable sessionId: UUID, @Valid @RequestBody request: TutorConnectRequest) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .body(live.connect(authentication.token.requireSubject(), sessionId, request))

    @GetMapping("/sessions/{sessionId}/live-state")
    fun liveState(authentication: JwtAuthenticationToken, @PathVariable sessionId: UUID) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .body(live.state(authentication.token.requireSubject(), sessionId))
}
