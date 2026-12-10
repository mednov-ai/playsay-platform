package com.playsay.gateway.controller

import com.playsay.gateway.dto.CatalogCleanAssetConfirmation
import com.playsay.gateway.dto.CatalogEnrichmentEdit
import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.service.catalog.CatalogEnrichmentEditor
import io.swagger.v3.oas.annotations.Operation
import org.springframework.http.MediaType
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*
import java.util.UUID

@RestController
@SecurityRequirement(name = "bearerAuth")
class CatalogEnrichmentController(private val editor: CatalogEnrichmentEditor) {
    @GetMapping("/library/catalog-concepts", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "getCatalogConcepts", summary = "List supported pedagogical category codes")
    fun concepts(authentication: JwtAuthenticationToken): Map<String,List<String>> = editor.concepts(authentication)

    @GetMapping("/materials/{materialId}/catalog-enrichment", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "getCatalogEnrichment", summary = "Read pedagogical catalog metadata for an accessible material")
    fun list(authentication: JwtAuthenticationToken, @PathVariable materialId: UUID): List<CatalogEnrichmentValue> =
        editor.list(authentication, materialId)

    @PutMapping("/materials/{materialId}/catalog-enrichment", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "editCatalogEnrichment", summary = "Correct or reject a pedagogical catalog value")
    fun edit(authentication: JwtAuthenticationToken, @PathVariable materialId: UUID, @RequestBody request: CatalogEnrichmentEdit): List<CatalogEnrichmentValue> =
        editor.edit(authentication, materialId, request)

    @PutMapping("/materials/{materialId}/catalog-enrichment/clean-image/{assetId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(operationId = "confirmCleanCatalogImage", summary = "Confirm the current image contains only clean teaching content")
    fun confirm(authentication: JwtAuthenticationToken, @PathVariable materialId: UUID, @PathVariable assetId: UUID, @RequestBody request: CatalogCleanAssetConfirmation) =
        editor.confirmClean(authentication, materialId, assetId, request.expectedSha256)
}
