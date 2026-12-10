package com.playsay.gateway.controller

import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.service.TeacherMaterialCatalogService
import io.swagger.v3.oas.annotations.Operation
import io.swagger.v3.oas.annotations.media.Content
import io.swagger.v3.oas.annotations.media.Schema
import io.swagger.v3.oas.annotations.responses.ApiResponse
import org.springframework.http.MediaType
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import java.util.UUID
import org.springdoc.core.annotations.ParameterObject
import org.springframework.http.CacheControl
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*

@RestController
@SecurityRequirement(name = "bearerAuth")
@RequestMapping("/material-catalog")
class TeacherMaterialCatalogController(private val catalog: TeacherMaterialCatalogService) {
    @GetMapping(produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId="listTeacherMaterialCatalog")
    fun list(auth: JwtAuthenticationToken, @ParameterObject @ModelAttribute query: MaterialCatalogQuery) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(catalog.list(auth, query))

    @GetMapping("/{materialId}/preview", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId="previewMaterialCatalogItem")
    fun preview(auth: JwtAuthenticationToken, @PathVariable materialId: UUID, @RequestParam lessonId: UUID?,
                @RequestParam participantSubject: String?) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(catalog.preview(auth, materialId, lessonId, participantSubject))

    @GetMapping("/{materialId}/assets", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId="listMaterialCatalogAssets")
    fun assets(auth: JwtAuthenticationToken, @PathVariable materialId: UUID, @RequestParam lessonId: UUID?,
               @RequestParam participantSubject: String?) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(catalog.assets(auth, materialId, lessonId, participantSubject))

    @GetMapping("/{materialId}/assets/{assetId}/content")
    @Operation(operationId="getMaterialCatalogAsset", responses = [ApiResponse(responseCode = "200", description = "Authorised display or thumbnail bytes",
        content = [Content(mediaType = "application/octet-stream", schema = Schema(type = "string", format = "binary"))])])
    fun asset(auth: JwtAuthenticationToken, @PathVariable materialId: UUID, @PathVariable assetId: UUID,
              @RequestParam lessonId: UUID?, @RequestParam participantSubject: String?,
              @RequestParam(defaultValue = "false") display: Boolean) =
        catalog.asset(auth, materialId, assetId, lessonId, participantSubject, display)

    @PutMapping("/{materialId}/favourite")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(operationId="setMaterialCatalogFavourite")
    fun favourite(auth: JwtAuthenticationToken, @PathVariable materialId: UUID) = catalog.favourite(auth, materialId, true)

    @DeleteMapping("/{materialId}/favourite")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(operationId="removeMaterialCatalogFavourite")
    fun unfavourite(auth: JwtAuthenticationToken, @PathVariable materialId: UUID) = catalog.favourite(auth, materialId, false)
}
