package com.playsay.gateway.service.catalog

import com.playsay.gateway.dto.CatalogVocabularyCandidate
import com.playsay.gateway.dto.CatalogVocabularyDecision
import com.playsay.gateway.dto.CatalogVocabularyEntry
import com.playsay.gateway.dto.CatalogVocabularyRename
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant

/** Normalisation shared by vocabulary candidates and search feedback. */
internal object CatalogTerms {
    private val space = Regex("\\s+")
    private val contact = Regex("@|https?:|www\\.|\\d{4,}|\\+\\d|\\d[\\d\\s()\\-]{6,}\\d")

    fun normalize(raw: String): String = raw.trim().lowercase().replace(space, " ").take(120)

    /** Contact details and digit runs are never stored; names are checked against known accounts separately. */
    fun looksLikeContact(term: String): Boolean = contact.containsMatchIn(term)
}

@Service
class CatalogVocabulary(private val jdbc: JdbcTemplate, private val clock: Clock) {
    @Volatile private var cache: Pair<Instant, Map<String, Set<String>>>? = null

    /** Concept codes per controlled field. The classifier and editors may use nothing else. */
    fun allowed(): Map<String, Set<String>> {
        val now = clock.instant()
        cache?.takeIf { it.first.isAfter(now.minusSeconds(30)) }?.let { return it.second }
        val loaded = entries().groupBy({ it.field }, { it.concept }).mapValues { it.value.toSet() }
        val result = CatalogConcepts.controlled.associateWith { loaded[it].orEmpty() }
        cache = now to result
        return result
    }

    fun entries(): List<CatalogVocabularyEntry> = jdbc.query(
        "select field,concept,label_en,label_ru,synonyms from catalog_vocabulary order by field,concept",
    ) { r, _ -> CatalogVocabularyEntry(r.getString(1), r.getString(2), r.getString(3), r.getString(4), split(r.getString(5))) }

    fun entry(field: String, concept: String): CatalogVocabularyEntry? = entries().singleOrNull { it.field == field && it.concept == concept }

    /** Records a classifier proposal outside the vocabulary; repeated proposals only raise the count. */
    @Transactional
    fun recordCandidate(field: String, raw: String) {
        val term = CatalogTerms.normalize(raw)
        if (field !in CatalogConcepts.controlled || term.length < 2 || CatalogTerms.looksLikeContact(term) || known(entries(), field, term)) return
        val now = Timestamp.from(clock.instant())
        val updated = jdbc.update(
            "update catalog_vocabulary_candidate set repeat_count=repeat_count+1,last_seen=? where field=? and term=?", now, field, term,
        )
        if (updated == 0) {
            jdbc.update("insert into catalog_vocabulary_candidate(field,term,repeat_count,first_seen,last_seen) values (?,?,1,?,?)",
                field, term, now, now)
        }
    }

    /** Open candidates from all three sources, most frequent first. */
    @Transactional(readOnly = true)
    fun candidates(): List<CatalogVocabularyCandidate> {
        val vocabulary = entries()
        val decided = jdbc.query("select field,term from catalog_vocabulary_decision") { r, _ -> r.getString(1) to r.getString(2) }.toSet()
        val classifier = jdbc.query("select field,term,repeat_count,last_seen from catalog_vocabulary_candidate") { r, _ ->
            CatalogVocabularyCandidate("CLASSIFIER", r.getString(1), r.getString(2), r.getInt(3), r.getTimestamp(4).toInstant())
        }
        val tags = jdbc.query(
            """select t.field, lower(trim(tag.value)) as term, count(distinct m.id), max(m.updated_at)
               from lesson_material m cross join lateral (values ('TOPIC',m.topic_tags),('SKILL',m.skill_tags)) t(field,tags)
               cross join lateral jsonb_array_elements_text(case when t.tags is json array then cast(t.tags as jsonb) else '[]'::jsonb end) tag(value)
               where m.status<>'ARCHIVED' and trim(tag.value)<>'' and length(trim(tag.value))<=120 group by 1,2""",
        ) { r, _ -> CatalogVocabularyCandidate("FREE_TAG", r.getString(1), r.getString(2), r.getInt(3), r.getTimestamp(4).toInstant()) }
        val searches = jdbc.query(
            """select term,sum(repeat_count),max(last_seen) from catalog_search_miss where kind='NO_RESULT'
               group by term having sum(repeat_count)>=2""",
        ) { r, _ -> CatalogVocabularyCandidate("SEARCH", null, r.getString(1), r.getInt(2), r.getTimestamp(3).toInstant()) }
        return (classifier + tags + searches)
            .filter { (it.field.orEmpty() to it.term) !in decided && (it.field == null || !known(vocabulary, it.field, it.term)) }
            .filter { it.field != null || CatalogConcepts.controlled.none { field -> known(vocabulary, field, it.term) } }
            .sortedWith(compareByDescending<CatalogVocabularyCandidate> { it.repeatCount }.thenBy { it.term })
    }

    @Transactional
    fun decide(request: CatalogVocabularyDecision): CatalogVocabularyEntry? {
        val term = CatalogTerms.normalize(request.term)
        val field = request.field?.takeIf { it.isNotEmpty() }
        if (term.length < 2 || request.source !in setOf("CLASSIFIER", "FREE_TAG", "SEARCH") ||
            (field != null && field !in CatalogConcepts.controlled) || (request.source != "SEARCH" && field == null)) invalid()
        val result = when (request.action) {
            "REJECT" -> null
            "MERGE" -> merge(request, field, term)
            "ACCEPT" -> accept(request, field, term)
            else -> invalid()
        }
        val key = field.orEmpty()
        jdbc.update("delete from catalog_vocabulary_decision where field=? and term=?", key, term)
        jdbc.update("insert into catalog_vocabulary_decision(field,term,decision,decided_at) values (?,?,?,?)",
            key, term, request.action.take(8), Timestamp.from(clock.instant()))
        jdbc.update("delete from catalog_vocabulary_candidate where field=? and term=?", key, term)
        cache = null
        return result
    }

    private fun merge(request: CatalogVocabularyDecision, field: String?, term: String): CatalogVocabularyEntry {
        val target = entry(request.targetField ?: field ?: invalid(), request.targetConcept ?: invalid()) ?: invalid()
        if (field != null && field != target.field) invalid()
        val synonyms = (target.synonyms + term).distinct()
        jdbc.update("update catalog_vocabulary set synonyms=? where field=? and concept=?",
            join(synonyms), target.field, target.concept)
        return target.copy(synonyms = synonyms)
    }

    private fun accept(request: CatalogVocabularyDecision, field: String?, term: String): CatalogVocabularyEntry {
        val targetField = field ?: request.targetField?.takeIf { it in CatalogConcepts.controlled } ?: invalid()
        val labelEn = request.labelEn?.trim().orEmpty().take(240)
        val labelRu = request.labelRu?.trim().orEmpty().take(240)
        val concept = slug(labelEn)
        if (labelEn.isEmpty() || labelRu.isEmpty() || concept.isEmpty() || entry(targetField, concept) != null) invalid()
        val synonyms = listOf(term).filter { it != labelEn.lowercase() && it != labelRu.lowercase() }
        jdbc.update("insert into catalog_vocabulary(field,concept,label_en,label_ru,synonyms) values (?,?,?,?,?)",
            targetField, concept, labelEn, labelRu, join(synonyms))
        return CatalogVocabularyEntry(targetField, concept, labelEn, labelRu, synonyms)
    }

    /** Renaming changes only the displayed labels; stored classifications and teacher decisions keep the concept code. */
    @Transactional
    fun rename(field: String, concept: String, request: CatalogVocabularyRename): CatalogVocabularyEntry {
        val labelEn = request.labelEn.trim()
        val labelRu = request.labelRu.trim()
        if (labelEn.length !in 1..240 || labelRu.length !in 1..240) invalid()
        if (jdbc.update("update catalog_vocabulary set label_en=?,label_ru=? where field=? and concept=?", labelEn, labelRu, field, concept) != 1) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.MATERIAL_NOT_FOUND)
        }
        return entry(field, concept)!!
    }

    private fun known(vocabulary: List<CatalogVocabularyEntry>, field: String, term: String) = vocabulary.any {
        it.field == field && (term == it.concept || term == it.labelEn.lowercase() || term == it.labelRu.lowercase() || term in it.synonyms)
    }

    private fun slug(label: String) = label.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(120)
    private fun split(value: String) = value.split('|').filter(String::isNotBlank)
    private fun join(values: List<String>) = values.joinToString("|") { it.replace("|", " ") }.take(4000)
    private fun invalid(): Nothing = throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
}
