package com.playsay.gateway.service.catalog

import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import java.sql.Timestamp
import java.time.Clock
import java.util.UUID

/** Deterministic recognition of titles that say nothing about the teaching content. */
object CatalogTitleRules {
    private val words = java.util.Properties().apply {
        CatalogTitleRules::class.java.getResourceAsStream("/material-catalog/uninformative-titles.properties")!!
            .reader(Charsets.UTF_8).use(::load)
    }
    private fun list(key: String) = words.getProperty(key).split('|').map(String::trim).filter(String::isNotEmpty)
    private fun alternatives(key: String) = list(key).joinToString("|") { Regex.escape(it) }
    private val placeholders = list("placeholders").toSet()
    private val file = Regex("""^[\p{L}\p{N} _().\-]+\.(pdf|png|jpe?g|heic|webp|gif|bmp|tiff?|docx?|pptx?|odt|txt)$""", RegexOption.IGNORE_CASE)
    private val camera = Regex("""^(${alternatives("camera")})[\s_\-]*[\d_\s\-.()]*$""", RegexOption.IGNORE_CASE)
    private val numbered = Regex("""^(${alternatives("numbered")})[\s_.\-#№]*\d+[\p{L}]?$""", RegexOption.IGNORE_CASE)
    private val symbols = Regex("""^[\d\s_.\-()#№/\\]*$""")
    private val copySuffix = Regex("""\s*[(\[]?(${alternatives("copy")})( \d+)?[)\]]?$""", RegexOption.IGNORE_CASE)

    fun uninformative(title: String?): Boolean {
        val value = title.orEmpty().trim().replace(copySuffix, "").trim()
        if (value.isEmpty() || symbols.matches(value)) return true
        val lower = value.lowercase()
        return lower in placeholders || file.matches(value) || camera.matches(value) || numbered.matches(value)
    }

    /** "Topic: learner action" in each language, from evidenced values only; null when either part is missing. */
    fun suggest(topic: Pair<String, String>?, action: Pair<String, String>?): Pair<String, String>? {
        if (topic == null || action == null) return null
        fun join(a: String, b: String) = "${a.trim()}: ${b.trim().replaceFirstChar { it.lowercase() }}".take(160)
        return join(topic.first, action.first) to join(topic.second, action.second)
    }
}

/** Stores suggestions with the classification revision they were derived from. */
@Service
class CatalogTitles(private val jdbc: JdbcTemplate, private val clock: Clock) {
    /**
     * Refreshes the suggestion after classification of [signature] finished. A rejected suggestion stays rejected
     * while the content is unchanged; an informative title removes any open suggestion.
     */
    fun refresh(materialId: UUID, title: String, signature: String) {
        val state = jdbc.query("select state,signature from catalog_title_suggestion where material_id=?",
            { r, _ -> r.getString(1) to r.getString(2) }, materialId).firstOrNull()
        if (state?.first == "REJECTED" && state.second == signature) return
        if (!CatalogTitleRules.uninformative(title)) {
            jdbc.update("delete from catalog_title_suggestion where material_id=? and state='SUGGESTED'", materialId)
            return
        }
        fun value(field: String) = jdbc.query(
            """select label_en,label_ru from catalog_enrichment_value where material_id=? and page_id='' and field=?
               and source in ('AI','TEACHER') order by case when source='TEACHER' then 0 else 1 end, concept limit 1""",
            { r, _ -> r.getString(1) to r.getString(2) }, materialId, field,
        ).firstOrNull()
        val vocabulary = jdbc.query("""select v.label_en,v.label_ru from catalog_vocabulary v join catalog_enrichment_value e
               on e.field=v.field and e.concept=v.concept where e.material_id=? and e.page_id='' and e.field='TOPIC'
               and e.source in ('AI','TEACHER') order by case when e.source='TEACHER' then 0 else 1 end, e.concept limit 1""",
            { r, _ -> r.getString(1) to r.getString(2) }, materialId).firstOrNull()
        val suggestion = CatalogTitleRules.suggest(vocabulary ?: value("TOPIC"), value("ACTION"))
        jdbc.update("delete from catalog_title_suggestion where material_id=?", materialId)
        if (suggestion == null) return
        jdbc.update(
            """insert into catalog_title_suggestion(material_id,signature,label_en,label_ru,state,updated_at)
               values (?,?,?,?,'SUGGESTED',?)""",
            materialId, signature, suggestion.first, suggestion.second, Timestamp.from(clock.instant()),
        )
    }

    fun current(materialId: UUID): Pair<String, String>? = jdbc.query(
        "select label_en,label_ru from catalog_title_suggestion where material_id=? and state='SUGGESTED'",
        { r, _ -> r.getString(1) to r.getString(2) }, materialId,
    ).firstOrNull()

    /** Marks the suggestion as decided; a rejection is remembered for the current classification revision. */
    fun decided(materialId: UUID, rejected: Boolean) {
        if (rejected) jdbc.update("update catalog_title_suggestion set state='REJECTED',updated_at=? where material_id=?",
            Timestamp.from(clock.instant()), materialId)
        else jdbc.update("delete from catalog_title_suggestion where material_id=?", materialId)
    }
}
