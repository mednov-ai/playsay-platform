package com.playsay.gateway.dto

import java.time.Instant
import java.util.UUID

data class MaterialCatalogQuery(
    val mode: String = "SEARCH",
    val query: String? = null,
    val category: String = "STUDY",
    val owner: String = "ALL",
    val level: String? = null,
    val topic: String? = null,
    val skill: String? = null,
    val activity: String? = null,
    val taskLevel: String? = null,
    val ageBand: String? = null,
    val maxDurationMin: Int? = null,
    val images: Boolean = false,
    val lessonId: UUID? = null,
    val participantSubject: String? = null,
    /** LIBRARY, PREPARATION or LESSON; recorded with a query that found nothing, never with an identity. */
    val entryPoint: String? = null,
    val offset: Int = 0,
    val limit: Int = 30,
)

data class MaterialCatalogPage(val items: List<MaterialCatalogItem>, val total: Int, val offset: Int, val limit: Int, val facets: List<MaterialCatalogFacet>)

data class MaterialCatalogFacet(val field: String, val concept: String, val labelEn: String, val labelRu: String, val count: Int)

data class MaterialCatalogValue(
    val field: String, val concept: String, val labelEn: String, val labelRu: String, val source: String,
    val evidence: String? = null, val evidencePageId: String? = null,
)

data class MaterialCatalogOccurrence(
    val materialId: UUID, val title: String, val pageId: String, val pagePosition: Int, val lessonId: UUID?,
    val assetId: UUID, val owned: Boolean, val values: List<MaterialCatalogValue>,
)

data class MaterialCatalogItem(
    val id: UUID, val title: String, val isLessonMaterial: Boolean, val owned: Boolean,
    val favourite: Boolean, val readOnly: Boolean, val description: String?, val thumbnailAssetId: UUID?, val lessonId: UUID?,
    val useCount: Int, val lastUsedAt: Instant?, val reasonCodes: List<String>, val historyKind: String?,
    val values: List<MaterialCatalogValue>, val occurrences: List<MaterialCatalogOccurrence>,
    val lessonCount: Int, val updatedAt: Instant,
    /** PRESENTED for confirmed use, ASSIGNED for the labelled fallback from completed lessons; no effect on counts. */
    val recentKind: String? = null,
    /** TITLE, TOPIC, GRAMMAR, ACTION, SKILL, ACTIVITY, SCENE, LEVEL, TAG or TEXT for a query match. */
    val matchField: String? = null,
    val primaryBlockType: String? = null,
    val reasonLevel: String? = null,
    val reasonValue: MaterialCatalogValue? = null,
    /** Present only for an uninformative title, labelled as AI-derived; the original title stays searchable. */
    val suggestedTitle: CatalogSuggestedTitle? = null,
    /** True while the material has current automatic values that no teacher has confirmed. */
    val unconfirmed: Boolean = false,
    /** Accessible lesson copies grouped under this source material. */
    val copies: List<MaterialCatalogCopy> = emptyList(),
)
