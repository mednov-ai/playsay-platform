package com.playsay.gateway.repo

import com.playsay.gateway.dto.CatalogEnrichmentValue
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository
import java.util.UUID

@Repository
class CatalogEnrichmentValueRepo(private val jdbc: JdbcTemplate) {
    fun list(materialId: UUID, editor: Boolean): List<CatalogEnrichmentValue> =
        jdbc.query(
            """select v.*,m.updated_at as material_revision from catalog_enrichment_value v join lesson_material m on m.id=v.material_id
               left join catalog_enrichment_job j on j.material_id=m.id where m.id=? and m.status <> 'ARCHIVED'
               and ((v.source='AI' and j.observed_at=m.updated_at and j.state='DONE') or
                    v.source in ('TEACHER','STRUCTURE','MCP') or (v.source='REJECTED' and ?))
               order by v.page_id,v.field,v.concept""",
            { row, _ ->
                CatalogEnrichmentValue(
                    row.getString("page_id"), row.getString("field"), row.getString("concept"),
                    row.getString("label_en"), row.getString("label_ru"), row.getString("evidence"),
                    row.getString("evidence_page_id"), row.getString("source"),
                ).let { value ->
                    val data = listOf(row.getTimestamp("material_revision").toInstant().toString(),value.pageId,value.field,value.concept,value.labelEn,value.labelRu,value.evidence,value.evidencePageId,value.source)
                    value.copy(revision = com.playsay.gateway.service.catalog.catalogDigest(data.joinToString("") { it.length.toString() + ":" + it }.toByteArray()))
                }
            }, materialId, editor,
        )

    fun managedByMcp(id: UUID): Boolean = jdbc.queryForObject(
        "select count(*) from catalog_enrichment_value where material_id=? and source='MCP'", Int::class.java, id,
    ) != 0

    // All editors and classifier completions serialise on the owning material row.
    fun save(id: UUID, value: CatalogEnrichmentValue, editor: UUID? = null) {
        val params = arrayOf<Any>(id, value.pageId, value.field, value.concept)
        if (value.source == "AI") {
            val source = jdbc.query(
                "select source from catalog_enrichment_value where material_id=? and page_id=? and field=? and concept=?",
                { row, _ -> row.getString(1) }, *params,
            ).firstOrNull()
            if (source != null && source != "AI") return
        }
        jdbc.update("delete from catalog_enrichment_value where material_id=? and page_id=? and field=? and concept=?", *params)
        jdbc.update(
            """insert into catalog_enrichment_value
               (material_id,page_id,field,concept,label_en,label_ru,evidence,evidence_page_id,source,edited_by)
               values (?,?,?,?,?,?,?,?,?,?)""",
            *params, value.labelEn, value.labelRu, value.evidence, value.evidencePageId, value.source,
            editor.takeIf { value.source != "AI" },
        )
    }

    fun saveOccurrence(id: UUID, value: CatalogEnrichmentValue) {
        // Several pictures can share one page; the first evidenced purpose stays the page's only one.
        if (value.field == "PURPOSE" && hasPurpose(id, value.pageId)) return
        if (value.field != "LEVEL") {
            save(id, value)
            return
        }
        // Separate slides or illustrations can occupy one catalog page. Preserve the span of
        // evidenced task levels when subsequent work units publish results for that same page.
        val prior = jdbc.query(
            """select label_en,evidence from catalog_enrichment_value
               where material_id=? and page_id=? and field='LEVEL' and concept='cefr' and source='AI'""",
            { row, _ -> value.copy(labelEn = row.getString(1), evidence = row.getString(2)) }, id, value.pageId,
        ).singleOrNull()
        save(id, if (prior == null) value else combinedLevel(listOf(prior, value)))
    }

    private fun hasPurpose(id: UUID, pageId: String): Boolean = jdbc.queryForObject(
        "select count(*) from catalog_enrichment_value where material_id=? and page_id=? and field='PURPOSE' and source<>'REJECTED'",
        Int::class.java, id, pageId) != 0

    /** A teacher's department covers the whole material and replaces whatever was there. */
    fun setPurpose(id: UUID, value: CatalogEnrichmentValue, editor: UUID) {
        jdbc.update("delete from catalog_enrichment_value where material_id=? and page_id='' and field='PURPOSE'", id)
        save(id, value, editor)
    }

    /** Turns current automatic values into teacher decisions attributed to [editor]; they then outrank reanalysis. */
    fun confirm(id: UUID, current: List<CatalogEnrichmentValue>, editor: UUID) {
        current.filter { it.source == "AI" }.forEach { save(id, it.copy(source = "TEACHER", revision = ""), editor) }
    }

    fun clearAutomatic(id: UUID) {
        jdbc.update("delete from catalog_enrichment_value where material_id=? and source='AI'", id)
    }

    fun refreshMaterialSummary(id: UUID, pages: Set<String>) {
        jdbc.update("delete from catalog_enrichment_value where material_id=? and page_id='' and source='AI'", id)
        rollUp(id, pages)
    }

    fun rollUp(id: UUID, pages: Set<String>) {
        val values = jdbc.query(
            """select page_id,field,concept,label_en,label_ru,evidence from catalog_enrichment_value
               where material_id=? and page_id<>'' and source in ('AI','TEACHER') order by page_id,field,concept""",
            { r, _ -> CatalogEnrichmentValue("", r.getString(2), r.getString(3), r.getString(4),r.getString(5),r.getString(6),r.getString(1),"AI") }, id,
        )
        val current = values.filter { it.evidencePageId in pages }
        current.filter { it.field !in setOf("LEVEL", "SCENE", "PURPOSE") }.distinctBy { it.field to it.concept }.forEach { save(id, it) }
        mainPurpose(current, pages)?.takeUnless { hasPurpose(id, "") }?.let { save(id, it) }
        val levels = current.filter { it.field == "LEVEL" }
        if (levels.isEmpty()) return
        save(id, combinedLevel(levels))
    }

    /** The purpose of most pages; with equal counts, the one that comes first in the document. */
    private fun mainPurpose(values: List<CatalogEnrichmentValue>, pages: Set<String>): CatalogEnrichmentValue? {
        val order = pages.withIndex().associate { it.value to it.index }
        return values.filter { it.field == "PURPOSE" }.sortedBy { order[it.evidencePageId] }
            .groupBy { it.concept }.values.maxByOrNull { it.size }?.first()
    }

    private fun combinedLevel(levels: List<CatalogEnrichmentValue>): CatalogEnrichmentValue {
        val low = levels.minBy { it.labelEn.substringBefore('-') }
        val high = levels.maxBy { it.labelEn.substringAfterLast('-') }
        val range = listOf(low.labelEn.substringBefore('-'), high.labelEn.substringAfterLast('-')).distinct().joinToString("-")
        val reasons = listOf(low, high).distinct().joinToString(" / ") { it.evidencePageId + ": " + it.evidence }
        return low.copy(labelEn = range, labelRu = range, evidence = reasons.take(480))
    }
}
