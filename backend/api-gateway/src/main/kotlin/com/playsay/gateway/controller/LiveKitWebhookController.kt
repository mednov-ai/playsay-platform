package com.playsay.gateway.controller

import com.playsay.gateway.service.LiveKitWebhookAttendanceStore
import com.playsay.gateway.service.LiveKitWebhookEventParser
import com.playsay.gateway.service.LiveKitWebhookVerifier
import io.swagger.v3.oas.annotations.Hidden
import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpHeaders
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RestController

@Hidden
@RestController
class LiveKitWebhookController(
    private val verifier: LiveKitWebhookVerifier,
    private val eventParser: LiveKitWebhookEventParser,
    private val attendanceStore: LiveKitWebhookAttendanceStore,
) {
    /**
     * The signature covers the exact bytes LiveKit sent, so the body is read from the request
     * stream. Bound through a message converter, a JSON body would be routed to the gateway's
     * JSON converter, which is registered first, and could not be read as bytes.
     */
    @PostMapping(
        "/livekit/webhook",
        consumes = ["application/webhook+json", MediaType.APPLICATION_JSON_VALUE],
    )
    fun receiveRequest(
        request: HttpServletRequest,
        @RequestHeader(HttpHeaders.AUTHORIZATION, required = false) authorizationHeader: String?,
    ): ResponseEntity<Void> = receive(verifier.readBody(request.inputStream, request.contentLengthLong), authorizationHeader)

    fun receive(rawBody: ByteArray, authorizationHeader: String?): ResponseEntity<Void> {
        verifier.verify(rawBody, authorizationHeader)
        attendanceStore.record(eventParser.parse(rawBody))
        return ResponseEntity.noContent().build()
    }
}
