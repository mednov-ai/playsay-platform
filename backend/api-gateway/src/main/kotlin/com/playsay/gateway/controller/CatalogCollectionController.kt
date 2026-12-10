package com.playsay.gateway.controller

import com.playsay.gateway.dto.CatalogBulkEdit
import com.playsay.gateway.dto.CatalogBulkResult
import com.playsay.gateway.dto.CatalogConfirmRequest
import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.dto.CatalogSearchFeedback
import com.playsay.gateway.dto.CatalogStudyCopyRequest
import com.playsay.gateway.dto.CatalogTitleDecision
import com.playsay.gateway.dto.CatalogVocabularyEntry
import com.playsay.gateway.dto.LessonMaterialResponse
import com.playsay.gateway.service.LessonMaterialCatalogService
import com.playsay.gateway.service.TeacherMaterialCatalogService
import com.playsay.gateway.service.catalog.CatalogEnrichmentEditor
import com.playsay.gateway.service.catalog.CatalogStudyCopyService
import com.playsay.gateway.service.catalog.CatalogVocabulary
import io.swagger.v3.oas.annotations.Operation
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*
import java.util.UUID

/** Ordering the collection for editors: vocabulary lookup, review, bulk correction, titles, study copies and feedback. */
@RestController
@SecurityRequirement(name = "bearerAuth")
class CatalogCollectionController(
    private val editor: CatalogEnrichmentEditor,
    private val vocabulary: CatalogVocabulary,
    private val studyCopies: CatalogStudyCopyService,
    private val catalog: TeacherMaterialCatalogService,
    private val materials: LessonMaterialCatalogService,
) {
    @GetMapping("/library/catalog-vocabulary", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "listCatalogVocabulary", summary = "List the governed pedagogical vocabulary")
    fun entries(auth: JwtAuthenticationToken): List<CatalogVocabularyEntry> {
        materials.requireMaterialManager(auth)
        return vocabulary.entries()
    }

    @PostMapping("/materials/{materialId}/catalog-enrichment/confirm", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "confirmCatalogEnrichment", summary = "Confirm all current automatic values of a material")
    fun confirm(auth: JwtAuthenticationToken, @PathVariable materialId: UUID, @RequestBody request: CatalogConfirmRequest): List<CatalogEnrichmentValue> =
        editor.confirmAll(auth, materialId, request)

    @PutMapping("/materials/{materialId}/catalog-title", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "decideCatalogTitle", summary = "Accept, edit or reject a suggested material title")
    fun title(auth: JwtAuthenticationToken, @PathVariable materialId: UUID, @RequestBody request: CatalogTitleDecision): Map<String, String> =
        mapOf("title" to editor.decideTitle(auth, materialId, request))

    @PostMapping("/library/catalog-enrichment/bulk", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "bulkEditCatalogEnrichment", summary = "Add, replace or remove a vocabulary value on selected materials")
    fun bulk(auth: JwtAuthenticationToken, @RequestBody request: CatalogBulkEdit): CatalogBulkResult = editor.bulk(auth, request)

    @PostMapping("/materials/{materialId}/study-copy", produces = [MediaType.APPLICATION_JSON_VALUE])
    @ResponseStatus(HttpStatus.CREATED)
    @Operation(operationId = "saveCatalogStudyCopy", summary = "Save a lesson material or page as a new study material")
    fun studyCopy(auth: JwtAuthenticationToken, @PathVariable materialId: UUID, @RequestBody request: CatalogStudyCopyRequest): LessonMaterialResponse =
        studyCopies.copy(auth, materialId, request)

    @PostMapping("/material-catalog/search-feedback")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Operation(operationId = "recordCatalogSearchFeedback", summary = "Record that a query's results were left unopened")
    fun feedback(auth: JwtAuthenticationToken, @RequestBody request: CatalogSearchFeedback) = catalog.searchFeedback(auth, request)
}
