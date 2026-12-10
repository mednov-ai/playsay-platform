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
