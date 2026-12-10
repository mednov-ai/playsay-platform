package com.playsay.gateway.controller

import com.playsay.gateway.dto.CatalogAssignmentRequest
import com.playsay.gateway.dto.CatalogPresentationRequest
import com.playsay.gateway.dto.CatalogPresentationRestoreRequest
import com.playsay.gateway.dto.ScheduledLessonResponse
import com.playsay.gateway.service.CatalogPresentationService
import io.swagger.v3.oas.annotations.Operation
import org.springframework.http.MediaType
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import java.util.UUID
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController

@RestController
class CatalogPresentationController(private val service: CatalogPresentationService) {
    @Operation(operationId = "assignCatalogMaterial", summary = "Assign a catalog material while preparing a scheduled lesson", security = [SecurityRequirement(name = "bearerAuth")])
    @PostMapping("/lessons/{lessonId}/catalog-assignment", produces = [MediaType.APPLICATION_JSON_VALUE])
    fun prepare(actor: JwtAuthenticationToken, @PathVariable lessonId: UUID, @RequestBody request: CatalogAssignmentRequest): ScheduledLessonResponse =
        service.prepare(actor, lessonId, request)

    @Operation(operationId = "presentCatalogMaterial", summary = "Confirm presentation to the shared class or a selected participant", security = [SecurityRequirement(name = "bearerAuth")])
    @PostMapping("/lessons/{lessonId}/catalog-presentation", produces = [MediaType.APPLICATION_JSON_VALUE])
    fun present(actor: JwtAuthenticationToken, @PathVariable lessonId: UUID, @RequestBody request: CatalogPresentationRequest): ScheduledLessonResponse =
        service.present(actor, lessonId, request)

    @Operation(operationId = "restoreCatalogPresentation", summary = "Return the target to the material it had before a presentation", security = [SecurityRequirement(name = "bearerAuth")])
    @PostMapping("/lessons/{lessonId}/catalog-presentation/{commandId}/restore", produces = [MediaType.APPLICATION_JSON_VALUE])
    fun restore(
        actor: JwtAuthenticationToken, @PathVariable lessonId: UUID, @PathVariable commandId: UUID,
        @RequestBody request: CatalogPresentationRestoreRequest,
    ): ScheduledLessonResponse = service.restore(actor, lessonId, commandId, request)
}
