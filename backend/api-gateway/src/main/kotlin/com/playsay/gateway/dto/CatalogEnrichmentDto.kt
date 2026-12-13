package com.playsay.gateway.dto

data class CatalogEnrichmentValue(
    val pageId: String,
    val field: String,
    val concept: String,
    val labelEn: String,
    val labelRu: String,
    val evidence: String,
    val evidencePageId: String,
    val source: String,
    val revision: String = "",
)

data class CatalogEnrichmentEdit(
    val pageId: String = "",
    val field: String,
    val concept: String,
    val labelEn: String = "",
    val labelRu: String = "",
    val evidence: String = "",
    val evidencePageId: String = "",
    val reject: Boolean = false,
    val expectedRevision: String,
    val replacementConcept: String? = null,
)

data class CatalogCleanAssetConfirmation(val expectedSha256: String)

/** One picture shown on the sorting desk; [decision] is CONFIRM or EXCLUDE for exactly the displayed content. */
data class CatalogFileDecision(
    val materialId: java.util.UUID, val assetId: java.util.UUID, val expectedSha256: String, val decision: String,
)

data class CatalogFileDecisions(val files: List<CatalogFileDecision>)

/** [status] is CONFIRMED, EXCLUDED, CHANGED, BLOCKED (the same content is excluded) or UNAVAILABLE. */
data class CatalogFileOutcome(val materialId: java.util.UUID, val assetId: java.util.UUID, val status: String)

data class CatalogPurposeRequest(val purpose: String)
