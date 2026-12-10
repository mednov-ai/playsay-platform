package com.playsay.gateway.dto

import java.time.Instant
import java.util.UUID

/** One governed vocabulary entry; [concept] is the stable code that classifications keep. */
data class CatalogVocabularyEntry(
    val field: String, val concept: String, val labelEn: String, val labelRu: String, val synonyms: List<String>,
)

/**
 * A term awaiting an editor's decision: CLASSIFIER for a concept the model could not map,
 * FREE_TAG for a teacher tag outside the vocabulary, SEARCH for a recurring query without results.
 */
data class CatalogVocabularyCandidate(
    val source: String, val field: String?, val term: String, val repeatCount: Int, val lastSeen: Instant?,
)

/** ACCEPT creates an entry, MERGE adds the term as a synonym of an entry, REJECT hides the candidate. */
data class CatalogVocabularyDecision(
    val source: String, val field: String? = null, val term: String, val action: String,
    val targetField: String? = null, val targetConcept: String? = null,
    val labelEn: String? = null, val labelRu: String? = null,
)

data class CatalogVocabularyRename(val labelEn: String, val labelRu: String)

/** ACCEPT uses the suggestion, EDIT saves [title], REJECT keeps the current title and suppresses the suggestion. */
data class CatalogTitleDecision(val action: String, val expectedTitle: String, val title: String? = null)

/** Revisions of the automatic values the editor saw; any other current automatic value is a conflict. */
data class CatalogConfirmRequest(val revisions: List<String>)

/** ADD, REPLACE or REMOVE one controlled value on each selected material the editor may change. */
data class CatalogBulkEdit(
    val materialIds: List<UUID>, val field: String, val operation: String, val concept: String,
    val replacementConcept: String? = null,
)

data class CatalogBulkResult(val changed: List<UUID>, val unchanged: List<UUID>, val skipped: List<UUID>)

/** A query whose results the teacher left without opening any, recorded without identities. */
data class CatalogSearchFeedback(val query: String, val entryPoint: String)

/** Saves one page, or the whole lesson material when [pageId] is absent, as a new private study material. */
data class CatalogStudyCopyRequest(val pageId: String? = null)

data class CatalogSuggestedTitle(val labelEn: String, val labelRu: String)

/** A lesson copy grouped under its source, with the pages added during that lesson. */
data class MaterialCatalogCopy(
    val materialId: UUID, val title: String, val lessonId: UUID?, val lessonStart: Instant?, val addedPages: Int,
    val owned: Boolean,
)

data class CatalogFieldCoverage(val field: String, val confirmed: Int, val automatic: Int, val missing: Int)

data class CatalogCount(val code: String, val count: Int)

/** Aggregate counts and material identifiers only: no teaching content, learner data or provider payloads. */
data class CatalogInventory(
    val generatedAt: Instant,
    val materials: Int,
    val origins: List<CatalogCount>,
    val coverage: List<CatalogFieldCoverage>,
    val uninformativeTitles: Int,
    val uninformativeTitleIds: List<UUID>,
    val imageRepeatGroups: Int,
    val groupedLessonCopies: Int,
    val unusedDays: Int,
    val unusedMaterials: Int,
    val unusedMaterialIds: List<UUID>,
    val skipReasons: List<CatalogCount>,
)

data class CatalogSearchMiss(
    val term: String, val entryPoint: String, val kind: String, val repeatCount: Int, val lastSeen: Instant,
)

/** Working or ceiling limits for external classification; dollars are estimates from configured token prices. */
data class CatalogBudgetLimits(
    val callsPerHour: Int,
    val callsPerDay: Int,
    val usdPerDay: java.math.BigDecimal,
    val usdPerMonth: java.math.BigDecimal,
)

data class CatalogBudgetUsage(val calls: Int, val inputTokens: Long, val outputTokens: Long, val usd: java.math.BigDecimal)

data class CatalogBudgetView(
    val externalEnabled: Boolean,
    val priced: Boolean,
    val inputUsdPerMillion: java.math.BigDecimal,
    val outputUsdPerMillion: java.math.BigDecimal,
    val ceilings: CatalogBudgetLimits,
    val limits: CatalogBudgetLimits,
    val hour: CatalogBudgetUsage,
    val day: CatalogBudgetUsage,
    val month: CatalogBudgetUsage,
    val updatedAt: Instant?,
)
