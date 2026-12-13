package com.playsay.gateway.service.catalog

import com.playsay.gateway.dto.CatalogCount
import com.playsay.gateway.dto.CatalogFieldCoverage
import com.playsay.gateway.dto.CatalogInventory
import com.playsay.gateway.dto.CatalogSearchMiss
import org.springframework.beans.factory.annotation.Value
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.sql.Timestamp
import java.time.Clock
import java.time.Duration
import java.util.UUID

/**
 * Read-only measurements of the collection and anonymous search feedback. Nothing here archives, hides or changes a
 * material; the inventory reports counts and identifiers only.
 */
@Service
class CatalogCollectionInsights(
    private val jdbc: JdbcTemplate,
    private val clock: Clock,
    @param:Value("\${playsay.catalog.search-miss-retention-days:90}") private val retentionDays: Long,
) {
    @Transactional(readOnly = true)
    fun inventory(unusedDays: Int): CatalogInventory {
        if (unusedDays !in 1..3650) throw com.playsay.gateway.error.ProjectResponseException.localized(
            org.springframework.http.HttpStatus.BAD_REQUEST, com.playsay.gateway.utils.MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
        val now = clock.instant()
        val active = "from lesson_material m join material_catalog_text t on t.material_id=m.id where m.status<>'ARCHIVED'"
        val origins = jdbc.query(
            """select case when t.source_kind='LIVE_LESSON_COPY' then 'LESSON_COPY' when t.source_kind='LIVE_LESSON_CREATE' then 'LESSON_CREATED'
               when m.is_lesson_material then 'LESSON' else 'STUDY' end, count(*) $active group by 1 order by 1""",
        ) { r, _ -> CatalogCount(r.getString(1), r.getInt(2)) }
        val coverage = listOf("TOPIC", "SKILL", "ACTIVITY", "GRAMMAR", "LEVEL").map { field ->
            jdbc.queryForObject(
                """select count(*) filter (where s.teacher), count(*) filter (where not s.teacher and s.automatic),
                   count(*) filter (where not s.teacher and not s.automatic) from (
                     select exists(select 1 from catalog_enrichment_value v where v.material_id=m.id and v.field=? and v.source in ('TEACHER','MCP')) as teacher,
                            exists(select 1 from catalog_enrichment_value v join catalog_enrichment_job j on j.material_id=v.material_id
                                   and j.state='DONE' and j.observed_at=m.updated_at
                                   where v.material_id=m.id and v.field=? and v.source='AI')
                              or exists(select 1 from catalog_enrichment_value v where v.material_id=m.id and v.field=? and v.source='STRUCTURE') as automatic
                     $active) s""",
                { r, _ -> CatalogFieldCoverage(field, r.getInt(1), r.getInt(2), r.getInt(3)) }, field, field, field,
            )!!
        }
        val titles = jdbc.query("select m.id,m.title $active") { r, _ -> r.getObject(1, UUID::class.java) to r.getString(2) }
            .filter { CatalogTitleRules.uninformative(it.second) }.map { it.first }.sorted()
        val repeats = jdbc.queryForObject(
            """select count(*) from (select a.catalog_sha256 from material_catalog_image i join material_asset a on a.id=i.asset_id
               join lesson_material m on m.id=i.material_id and m.status<>'ARCHIVED'
               where a.catalog_sha256 is not null group by a.catalog_sha256 having count(distinct (i.material_id, i.page_id))>1) g""",
            Int::class.java,
        )!!
        val copies = jdbc.queryForObject(
            """select count(*) $active and t.source_kind='LIVE_LESSON_COPY' and m.is_lesson_material and exists (
               select 1 from unnest(t.source_chain) c(id) join lesson_material s on s.id=c.id
               where s.status<>'ARCHIVED' and not s.is_lesson_material)""", Int::class.java,
        )!!
        val unused = jdbc.query(
            """select m.id $active and not m.is_lesson_material and m.created_at < ? and not exists (
               select 1 from material_catalog_usage u where u.material_id=m.id and u.cancelled_at is null and u.last_used_at >= ?)
               order by m.id""",
            { r, _ -> r.getObject(1, UUID::class.java) }, Timestamp.from(now.minus(Duration.ofDays(unusedDays.toLong()))),
            Timestamp.from(now.minus(Duration.ofDays(unusedDays.toLong()))),
        )
        val skips = jdbc.query(
            """select coalesce(j.reason,j.state),count(*) from catalog_enrichment_job j join lesson_material m on m.id=j.material_id
               where m.status<>'ARCHIVED' and j.state in ('SKIPPED','RETRY','WAITING','WAIT_PROVIDER') group by 1 order by 1""",
        ) { r, _ -> CatalogCount(r.getString(1), r.getInt(2)) }
        return CatalogInventory(now, origins.sumOf { it.count }, origins, coverage, titles.size, titles.take(LIST_LIMIT),
            repeats, copies, unusedDays, unused.size, unused.take(LIST_LIMIT), skips)
    }

    /** Records a normalised query with its entry point only; names, contacts and long digit runs are never stored. */
    @Transactional
    fun recordMiss(query: String, entryPoint: String, kind: String) {
        val term = CatalogTerms.normalize(query)
        if (term.length < 2 || term.length > 80 || entryPoint !in ENTRY_POINTS || kind !in setOf("NO_RESULT", "NOT_OPENED") ||
            CatalogTerms.looksLikeContact(term) || resemblesPerson(term)) return
        val now = Timestamp.from(clock.instant())
        purge()
        val updated = jdbc.update(
            "update catalog_search_miss set repeat_count=repeat_count+1,last_seen=? where term=? and entry_point=? and kind=?",
            now, term, entryPoint, kind,
        )
        if (updated == 0) jdbc.update(
            "insert into catalog_search_miss(term,entry_point,kind,repeat_count,first_seen,last_seen) values (?,?,?,1,?,?)",
            term, entryPoint, kind, now, now,
        )
    }

    @Transactional
    fun misses(): List<CatalogSearchMiss> {
        purge()
        return jdbc.query(
            "select term,entry_point,kind,repeat_count,last_seen from catalog_search_miss order by repeat_count desc,term limit 500",
        ) { r, _ -> CatalogSearchMiss(r.getString(1), r.getString(2), r.getString(3), r.getInt(4), r.getTimestamp(5).toInstant()) }
    }

    private fun purge() {
        jdbc.update("delete from catalog_search_miss where last_seen < ?", Timestamp.from(clock.instant().minus(Duration.ofDays(retentionDays))))
    }

    /** A query containing a whole word of a known account's name, display name or login is treated as personal. */
    private fun resemblesPerson(term: String): Boolean {
        val words = term.split(' ').filter { it.length >= 2 }
        if (words.isEmpty()) return false
        return jdbc.queryForObject(
            """select exists(select 1 from app_user u cross join lateral regexp_split_to_table(lower(concat_ws(' ',
                   u.name,u.display_name,u.username)), '[^[:alnum:]]+') w(word)
               where u.deleted_at is null and length(w.word)>=2 and w.word = any(?))""",
            Boolean::class.java, words.toTypedArray(),
        ) == true
    }

    companion object {
        val ENTRY_POINTS = setOf("LIBRARY", "PREPARATION", "LESSON")
        private const val LIST_LIMIT = 200
    }
}
