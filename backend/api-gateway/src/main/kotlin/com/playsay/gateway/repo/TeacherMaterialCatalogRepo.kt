package com.playsay.gateway.repo

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.playsay.gateway.dto.MaterialCatalogPage
import com.playsay.gateway.dto.MaterialCatalogQuery
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import org.springframework.core.io.ClassPathResource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository

data class CatalogAssetLocation(val key: String, val sha256: String?)

@Repository
class TeacherMaterialCatalogRepo(private val jdbc: NamedParameterJdbcTemplate, private val mapper: ObjectMapper) {
    private val scope = resource("scope")
    private val resultQuery = scope + resource("values") + resource("results")

    fun list(actor: UUID, admin: Boolean, now: Instant, query: MaterialCatalogQuery): MaterialCatalogPage {
        val order = when (query.mode) {
            "RECENT" -> listOf("recent_rank", "recent_at desc nulls last")
            "RECOMMENDATIONS" -> listOf("context_score desc", "use_count desc", "last_used desc nulls last")
            "SHELF" -> listOf("use_count desc", "updated_at desc")
            // Materials the classifier already knows come first: their confirmation has an immediate effect.
            "UNSORTED" -> listOf("queued desc", "updated_at desc")
            "REVIEW" -> listOf("use_count desc", "last_used desc nulls last", "updated_at desc")
            // With equal relevance study materials come before lesson materials, and presented before never presented.
            else -> listOf("search_score desc", "is_lesson_material", "use_count>0 desc", "updated_at desc")
        }
        val params = scopeParams(actor, admin, now, query.lessonId, query.participantSubject) + mapOf(
            "allowScopedPlan" to (query.mode == "PLAN"),
            "query" to query.query.orEmpty().trim(), "level" to query.level, "topic" to query.topic, "skill" to query.skill,
            "grammar" to query.grammar, "purpose" to query.purpose, "unsorted" to (query.mode == "UNSORTED"),
            "activity" to query.activity, "taskLevel" to query.taskLevel, "ageBand" to query.ageBand,
            "maxDurationMin" to query.maxDurationMin, "recommend" to (query.mode=="RECOMMENDATIONS"),
            "images" to query.images, "limit" to query.limit, "offset" to query.offset, "recentSection" to RECENT_SECTION,
            "groupCopies" to (!query.images && query.mode !in setOf("PLAN", "PREVIOUS", "REVIEW")),
        )
        val sql = resultQuery.replace("/*IMAGE_JOIN*/", if (query.images)
            "join image_refs img on img.material_id=m.id"
        else """left join lateral (select * from image_refs i where i.material_id=m.id
            order by i.page_position,i.asset_id limit 1) img on true""")
            .replace("/*SCOPE_FILTER*/", scopeFilter(query))
            .replace("/*SEARCH_SCORE*/", if (query.query.isNullOrBlank()) "1" else searchScore)
            .replace("/*LEVEL_SCORE*/", levelMatch(query))
            .replace("/*CATEGORY_VALUE*/", categoryValue(query))
            .replace("/*LEVEL_REASON*/", levelReason(query))
            .replace("/*MATCH_FIELD*/", if (query.query.isNullOrBlank()) "cast(null as text)" else matchField)
            .replace("/*FACET_FILTER*/", facetFilter(query))
            .replace("/*MODE_FILTER*/", modeFilter(query.mode))
            .replace("/*PURPOSE_FILTER*/", if (query.purpose == null) "true" else "purpose=:purpose")
            .replace("/*GROUP_KEY*/", if (query.images)
                "coalesce(c.digest,concat_ws('/',c.id,c.page_id,c.asset_id))" else "cast(coalesce(c.copy_root,c.id) as text)")
            .replace("/*ORDER_BY*/", order.joinToString(", "))
            .replace("/*PAGE_ORDER*/", order.joinToString(", ") { "p."+it })
        return jdbc.queryForObject(sql, params) { row, _ ->
            MaterialCatalogPage(mapper.readValue(row.getString("items")), row.getInt("total"), query.offset,
                query.limit, mapper.readValue(row.getString("facets")), mapper.readValue(row.getString("departments")))
        }
    }

    fun documents(ids: List<UUID>): Map<UUID, String> =
        jdbc.query("select id,document from lesson_material where id in (:ids)", mapOf("ids" to ids)) { row, _ ->
            row.getObject(1, UUID::class.java) to row.getString(2).orEmpty()
        }.toMap()

    fun visible(actor: UUID, admin: Boolean, now: Instant, materialId: UUID, lessonId: UUID?, participant: String?): Boolean =
        jdbc.queryForObject(scope+" select exists(select 1 from permitted where id=:id)",
            scopeParams(actor, admin, now, lessonId, participant) + mapOf("id" to materialId, "allowScopedPlan" to (lessonId != null)), Boolean::class.java) == true

    /** A catalog thumbnail is a current page image, never a source attachment or a detached upload. */
    fun currentImage(materialId: UUID, assetId: UUID): CatalogAssetLocation? =
        jdbc.query("""select distinct a.storage_key, a.catalog_sha256 from material_catalog_image i
            join material_catalog_image_checkpoint c on c.material_id=i.material_id
            join lesson_material m on m.id=i.material_id and m.updated_at=c.observed_at
            join material_asset a on a.id=i.asset_id and a.material_id=m.id
            where m.id=:material and a.id=:asset and a.storage_key is not null
              and a.kind in ('UPLOADED_IMAGE','GENERATED_IMAGE','WORKSHEET_PAGE')""",
            mapOf("material" to materialId, "asset" to assetId)) { row, _ ->
            CatalogAssetLocation(row.getString("storage_key"), row.getString("catalog_sha256"))
        }.singleOrNull()

    fun favourite(actor: UUID, materialId: UUID, value: Boolean) {
        val sql = if (value) """insert into material_catalog_favourite(teacher_id,material_id)
            values (:actor,:material) on conflict (teacher_id,material_id) do nothing"""
        else "delete from material_catalog_favourite where teacher_id=:actor and material_id=:material"
        jdbc.update(sql, mapOf("actor" to actor,"material" to materialId))
    }

    private fun scopeParams(actor: UUID, admin: Boolean, now: Instant, lesson: UUID?, participant: String?) =
        mapOf("actor" to actor,"admin" to admin,"now" to Timestamp.from(now),"lesson" to lesson,"participant" to participant.orEmpty())

    private fun scopeFilter(query: MaterialCatalogQuery) = buildList {
        when (query.category) {
            "STUDY" -> add("not m.is_lesson_material")
            "LESSON" -> add("m.is_lesson_material")
        }
        if (query.mode in setOf("SHELF", "UNSORTED")) add("not m.is_lesson_material")
        when (query.owner) {
            "OWNED" -> add("m.owned")
            "SHARED" -> add("m.shared")
        }
        if (!query.ageBand.isNullOrBlank()) add("position(lower(:ageBand collate \"unicode\") in lower(m.age_band collate \"unicode\"))>0")
        if (query.maxDurationMin != null) add("m.estimated_duration_min <= :maxDurationMin")
    }.ifEmpty { listOf("true") }.joinToString(" and ")

    private fun conceptTest(field: String, parameter: String) =
        """exists(select 1 from jsonb_array_elements(c.vals || c.page_vals) value
               where value->>'field'='$field' and value->>'concept'=:$parameter)"""

    private fun selectedCategories(q: MaterialCatalogQuery) = buildList {
        if (q.topic != null) add(conceptTest("TOPIC", "topic"))
        if (q.skill != null) add(conceptTest("SKILL", "skill"))
        if (q.activity != null) add(conceptTest("ACTIVITY", "activity"))
        if (q.grammar != null) add(conceptTest("GRAMMAR", "grammar"))
    }

    private fun facetFilter(q: MaterialCatalogQuery) = buildList {
        if (q.mode!="RECOMMENDATIONS") {
            addAll(selectedCategories(q))
            if (q.level != null) add("catalog_level_matches(c.cefr,:level)")
        }
        if (q.taskLevel != null) add("catalog_level_matches(c.task_cefr,:taskLevel)")
    }.ifEmpty { listOf("true") }.joinToString(" and ")

    private fun levelMatch(q: MaterialCatalogQuery) = when {
        q.mode != "RECOMMENDATIONS" -> "false"
        q.level != null -> "catalog_level_matches(c.cefr,:level)"
        else -> """exists(select 1 from scope_values p cross join context t where p.material_id=t.planned_id and p.page_id=''
            and exists(select 1 from unnest(array['PRE-A1','A1','A2','B1','B2','C1','C2']) n
                where catalog_level_matches(c.cefr,n) and catalog_level_matches(p.cefr,n)))"""
    }

    /** The first value that makes this result relevant to the explicit or lesson context, so the reason can name it. */
    private fun categoryValue(q: MaterialCatalogQuery): String {
        if (q.mode != "RECOMMENDATIONS") return "cast(null as jsonb)"
        val selected = buildList {
            if (q.topic != null) add("(v->>'field'='TOPIC' and v->>'concept'=:topic)")
            if (q.skill != null) add("(v->>'field'='SKILL' and v->>'concept'=:skill)")
            if (q.activity != null) add("(v->>'field'='ACTIVITY' and v->>'concept'=:activity)")
            if (q.grammar != null) add("(v->>'field'='GRAMMAR' and v->>'concept'=:grammar)")
        }
        if (selected.isNotEmpty()) {
            return """case when ${selectedCategories(q).joinToString(" and ")} then (select v from jsonb_array_elements(c.vals || c.page_vals) v
                where ${selected.joinToString(" or ")} order by v->>'field',v->>'concept' limit 1) end"""
        }
        return """(select v from effective p cross join context t
            join lateral jsonb_array_elements(c.vals || c.page_vals) v on true
            where p.material_id=t.planned_id and p.page_id='' and p.field in ('TOPIC','SKILL','ACTIVITY')
              and p.field=v->>'field' and p.concept=v->>'concept' order by v->>'field',v->>'concept' limit 1)"""
    }

    private fun levelReason(q: MaterialCatalogQuery) = when {
        q.mode != "RECOMMENDATIONS" -> "cast(null as text)"
        q.level != null -> "cast(:level as text)"
        else -> "(select p.cefr from scope_values p cross join context t where p.material_id=t.planned_id and p.page_id='')"
    }

    private fun modeFilter(mode: String) = when (mode) {
        "RECENT" -> "recent_kind is not null"
        "FAVOURITES" -> "favourite"
        "RECOMMENDATIONS" -> "level_match or category_value is not null or use_count>0"
        "PLAN" -> "id=(select planned_id from context where work_mode<>'PARALLEL' or target_id is not null)"
        "PREVIOUS" -> "history_kind is not null"
        "REVIEW" -> "unconfirmed"
        "SHELF" -> "purpose is not null"
        "UNSORTED" -> "purpose is null and editable"
        else -> "true"
    }

    private fun resource(file: String) = ClassPathResource("material-catalog/$file.sql").inputStream.bufferedReader().use { it.readText() }

    private companion object {
        /** Number of cards in the start-screen Recent section; assigned fallbacks fill it only while it is not full. */
        const val RECENT_SECTION = 5

        private fun matches(text: String) = """(position(lower(:query collate "unicode") in lower(($text) collate "unicode"))>0
            or to_tsvector('russian',$text) @@ plainto_tsquery('russian',:query)
            or to_tsvector('english',$text) @@ plainto_tsquery('english',:query))"""

        /** Teacher-facing explanation of the strongest field that matched, in the same priority as the search score. */
        val matchField = """case
            when ${matches("c.title")} then 'TITLE'
            when exists(select 1 from jsonb_array_elements(c.vals || c.page_vals) v) then coalesce((
                select v->>'field' from jsonb_array_elements(c.vals || c.page_vals) v
                left join vocabulary d on d.field=v->>'field' and d.concept=v->>'concept'
                where ${matches("concat_ws(' ',v->>'concept',v->>'labelEn',v->>'labelRu',d.synonyms)")}
                order by array_position(array['TOPIC','GRAMMAR','ACTION','SKILL','ACTIVITY','SCENE','LEVEL','PURPOSE'],v->>'field') nulls last
                limit 1), case when ${matches("concat_ws(' ',c.description,c.body)")} then 'TEXT' else 'TAG' end)
            when ${matches("concat_ws(' ',c.description,c.body)")} then 'TEXT'
            else 'TAG' end"""

        const val searchScore = """case
            when lower(c.title collate "unicode")=lower(:query collate "unicode") then 4
            when position(lower(:query collate "unicode") in lower(c.title collate "unicode"))>0 then 3
            when position(lower(:query collate "unicode") in lower(c.terms collate "unicode"))>0 then 2
            when position(lower(:query collate "unicode") in lower(concat_ws(' ',c.description,c.body) collate "unicode"))>0 then 1
            when to_tsvector('russian',concat_ws(' ',c.title,c.terms,c.description,c.body)) @@ plainto_tsquery('russian',:query)
              or to_tsvector('english',concat_ws(' ',c.title,c.terms,c.description,c.body)) @@ plainto_tsquery('english',:query) then 1
            else 0 end"""
    }
}
