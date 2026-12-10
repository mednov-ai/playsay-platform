package com.playsay.gateway.controller

import com.playsay.gateway.dto.CatalogBudgetLimits
import com.playsay.gateway.dto.CatalogBudgetView
import com.playsay.gateway.dto.CatalogInventory
import com.playsay.gateway.dto.CatalogSearchMiss
import com.playsay.gateway.dto.CatalogVocabularyCandidate
import com.playsay.gateway.dto.CatalogVocabularyDecision
import com.playsay.gateway.dto.CatalogVocabularyEntry
import com.playsay.gateway.dto.CatalogVocabularyRename
import com.playsay.gateway.service.LessonMaterialCatalogService
import com.playsay.gateway.service.catalog.CatalogAdminAccess
import com.playsay.gateway.service.catalog.CatalogCollectionInsights
import com.playsay.gateway.service.catalog.CatalogEnrichmentBudget
import com.playsay.gateway.service.catalog.CatalogPageClassifier
import com.playsay.gateway.service.catalog.CatalogVocabulary
import io.swagger.v3.oas.annotations.Operation
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import org.springframework.http.MediaType
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*

/** Administrator governance of the collection: vocabulary decisions, inventory, search misses and the AI budget. */
@RestController
@SecurityRequirement(name = "bearerAuth")
class CatalogCollectionAdminController(
    private val admin: CatalogAdminAccess,
    private val vocabulary: CatalogVocabulary,
    private val report: CatalogCollectionInsights,
    private val budget: CatalogEnrichmentBudget,
    private val classifier: CatalogPageClassifier,
    private val materials: LessonMaterialCatalogService,
) {
    @GetMapping("/admin/catalog-enrichment/budget", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "getCatalogEnrichmentBudget", summary = "External classification usage, limits and ceilings")
    fun budget(auth: JwtAuthenticationToken): CatalogBudgetView {
        admin.require(auth)
        return budget.view(classifier.externalAvailable())
    }

    @PutMapping("/admin/catalog-enrichment/budget", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "updateCatalogEnrichmentBudget", summary = "Set working limits no higher than the environment ceilings")
    fun updateBudget(auth: JwtAuthenticationToken, @RequestBody request: CatalogBudgetLimits): CatalogBudgetView {
        admin.require(auth)
        return budget.update(materials.currentUserId(auth), request).copy(externalEnabled = classifier.externalAvailable())
    }

    @GetMapping("/admin/catalog-vocabulary/candidates", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "listCatalogVocabularyCandidates", summary = "List terms awaiting a vocabulary decision")
    fun candidates(auth: JwtAuthenticationToken): List<CatalogVocabularyCandidate> {
        admin.require(auth)
        return vocabulary.candidates()
    }

    @PostMapping("/admin/catalog-vocabulary/candidates/decision", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "decideCatalogVocabularyCandidate", summary = "Accept, merge as a synonym or reject a candidate")
    fun decide(auth: JwtAuthenticationToken, @RequestBody request: CatalogVocabularyDecision): CatalogVocabularyEntry? {
        admin.require(auth)
        return vocabulary.decide(request)
    }

    @PutMapping("/admin/catalog-vocabulary/{field}/{concept}", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "renameCatalogVocabularyEntry", summary = "Rename a vocabulary entry without changing its code")
    fun rename(auth: JwtAuthenticationToken, @PathVariable field: String, @PathVariable concept: String,
               @RequestBody request: CatalogVocabularyRename): CatalogVocabularyEntry {
        admin.require(auth)
        return vocabulary.rename(field, concept, request)
    }

    @GetMapping("/admin/catalog-inventory", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "getCatalogInventory", summary = "Aggregate counts describing the material collection")
    fun inventory(auth: JwtAuthenticationToken, @RequestParam(defaultValue = "180") unusedDays: Int): CatalogInventory {
        admin.require(auth)
        return report.inventory(unusedDays)
    }

    @GetMapping("/admin/catalog-search-misses", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(operationId = "listCatalogSearchMisses", summary = "Normalised queries without results or without an opened result")
    fun misses(auth: JwtAuthenticationToken): List<CatalogSearchMiss> {
        admin.require(auth)
        return report.misses()
    }
}
