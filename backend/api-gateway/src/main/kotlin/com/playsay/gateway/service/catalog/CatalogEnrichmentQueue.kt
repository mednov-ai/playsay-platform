package com.playsay.gateway.service.catalog

import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.repo.CatalogEnrichmentValueRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.service.NO_MODEL_CALLS
import com.playsay.gateway.config.CatalogEnrichmentLimits
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.sql.Date
import java.sql.Timestamp
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID

internal data class CatalogClaim(
    val material: UUID, val token: UUID, val signature: String, val page: TeachingPage, val cursor: Int, val total: Int,
    /** Usage hour and estimated cost reserved at admission, settled after the request. */
    val usageHour: Long = 0, val reservedUsd: java.math.BigDecimal = java.math.BigDecimal.ZERO,
)
private data class Budget(val day: LocalDate, val calls: Int, val hour: Long, val hourlyCalls: Int, val sequence: Long)
private data class Job(val signature: String, val version: String, val state: String, val cursor: Int)

@Service
@Suppress("LongParameterList")
class CatalogEnrichmentQueue(
    private val jdbc: JdbcTemplate,
    private val materials: LessonMaterialRepo,
    private val sources: CatalogTeachingSource,
    private val values: CatalogEnrichmentValueRepo,
    private val clock: Clock,
    private val limits: CatalogEnrichmentLimits,
    private val titles: CatalogTitles? = null,
    private val vocabulary: CatalogVocabulary? = null,
    private val spending: CatalogEnrichmentBudget? = null,
) {
    private val version = limits.classifierVersion
    private val pilot = if (limits.pilotMaterialIds.isBlank()) emptyList() else runCatching {
        limits.pilotMaterialIds.split(',').map { entry ->
            val raw = entry.trim()
            UUID.fromString(raw).also { require(it.toString().equals(raw, ignoreCase = true)) }
        }.distinct()
    }.getOrNull()

    // Each reservation permits one bounded page request. The singleton lock serialises admissions across replicas.
    @Transactional
    internal fun claim(providerAvailable: Boolean): CatalogClaim? {
        val ids = pilot ?: return null
        val now = clock.instant()
        val budget = jdbc.queryForObject(
            "select day_utc,reserved_calls,hour_utc,hour_calls,admission_sequence from catalog_enrichment_budget where singleton=1 for update",
            { row, _ -> Budget(row.getDate(1).toLocalDate(),row.getInt(2),row.getLong(3),row.getInt(4),row.getLong(5)) },
        )
        val today = now.atZone(ZoneOffset.UTC).toLocalDate()
        val used = if (today == budget.day) budget.calls else 0
        val hour = now.epochSecond / 3600
        val hourUsed = if (hour == budget.hour) budget.hourlyCalls else 0
        val busy = jdbc.queryForObject("select count(*) from catalog_enrichment_job where state='WORKING' and next_at>?", Int::class.java, Timestamp.from(now))
        if (busy != 0) return null
        val admit = providerAvailable && withinBudget(now, used, hourUsed)
        val id = candidate(ids, admit, now, budget.sequence) ?: return null
        val material = materials.lockById(id)?.takeIf { it.status != "ARCHIVED" } ?: return null
        if (values.managedByMcp(id) || material.sourceMeta.contains(NO_MODEL_CALLS)) return null
        val claim = prepare(material, admit, now) ?: return null
        jdbc.update("""update catalog_enrichment_budget set day_utc=?,reserved_calls=?,hour_utc=?,hour_calls=?,
            admission_sequence=admission_sequence+1 where singleton=1""", Date.valueOf(today), used+1, hour, hourUsed+1)
        val reservation = spending?.reserve(now) ?: return claim
        return claim.copy(usageHour = reservation.first, reservedUsd = reservation.second)
    }

    private fun withinBudget(now: Instant, used: Int, hourUsed: Int): Boolean {
        val limit = spending?.effective()
        return used < (limit?.callsPerDay ?: limits.maxCallsPerDay) &&
            hourUsed < (limit?.callsPerHour ?: limits.maxCallsPerHour) &&
            (limit == null || spending.dollarsAllow(now, limit))
    }

    private fun candidate(ids: List<UUID>, admit: Boolean, now: Instant, sequence: Long): UUID? {
        val scope = if (ids.isEmpty()) "" else ids.joinToString(",", " and m.id in (", ")") { "?" }
        // Reserve recurring turns for freshly saved revisions, oldest unprocessed history and
        // partially completed jobs. A long document or a continuous stream of uploads cannot own every turn.
        val order = when (sequence % 3) {
            0L -> "m.updated_at desc"
            1L -> "case when j.material_id is null or j.state='WAIT_PROVIDER' then 0 else 1 end, m.updated_at"
            else -> "case when j.state='READY' then 0 else 1 end, j.next_at nulls last, m.updated_at"
        }
        return jdbc.query(
            """select m.id from lesson_material m left join catalog_enrichment_job j on j.material_id=m.id
               where m.status<>'ARCHIVED' and m.source_meta not like '%$NO_MODEL_CALLS%'
               and not exists (select 1 from catalog_enrichment_value v where v.material_id=m.id and v.source='MCP')
               $scope and (j.material_id is null or j.observed_at<>m.updated_at or j.classifier_version<>?
               or (j.state='WAIT_PROVIDER' and ?) or (j.state in ('READY','WORKING','RETRY','WAITING') and j.next_at<=?))
               order by $order,m.id limit 1""",
            { row, _ -> row.getObject(1, UUID::class.java) }, *ids.toTypedArray(), version, admit, Timestamp.from(now),
        ).firstOrNull()
    }

    private fun prepare(material: com.playsay.gateway.entity.LessonMaterialEntity, admit: Boolean, now: Instant): CatalogClaim? {
        val id = material.id
        val source = sources.extract(material)
        val signature = source.signature()
        val previous = jdbc.query(
            "select signature,classifier_version,state,page_cursor from catalog_enrichment_job where material_id=?",
            { r, _ -> Job(r.getString(1), r.getString(2), r.getString(3), r.getInt(4)) }, id,
        ).firstOrNull()
        val same = previous?.signature == signature && previous.version == version
        if (!same) values.clearAutomatic(id)
        val units = source.pages.flatMap { page ->
            if (page.images.isEmpty()) listOf(page) else page.images.map { page.copy(images = listOf(it)) }
        }
        val cursor = if (same) previous.cursor else 0
        val state = when {
            source.reason == "LESSON_PENDING" -> "WAITING"
            units.isEmpty() -> "SKIPPED"
            cursor >= units.size -> "DONE"
            !admit -> "WAIT_PROVIDER"
            else -> "WORKING"
        }
        val next = if (state == "WAITING") now.plusSeconds(120) else now.plusSeconds(180)
        val token = if (state == "WORKING") UUID.randomUUID() else null
        jdbc.update("delete from catalog_enrichment_job where material_id=?", id)
        jdbc.update(
            """insert into catalog_enrichment_job
               (material_id,observed_at,classifier_version,signature,state,next_at,lease_token,page_cursor,reason)
               values (?,?,?,?,?,?,?,?,?)""",
            id, Timestamp.from(material.updatedAt), version, signature, state, Timestamp.from(next), token, cursor, source.reason,
        )
        if (token == null) return null
        return CatalogClaim(id, token, signature, units[cursor], cursor, units.size)
    }

    @Transactional(readOnly = true)
    internal fun stillEligible(claim: CatalogClaim): Boolean {
        val material = materials.findById(claim.material).orElse(null) ?: return false
        if (values.managedByMcp(material.id) || material.status == "ARCHIVED" || sources.extract(material).signature() != claim.signature) return false
        return jdbc.queryForObject("select count(*) from catalog_enrichment_job where material_id=? and lease_token=? and next_at>?",
            Int::class.java, claim.material, claim.token, Timestamp.from(clock.instant())) == 1
    }

    @Transactional
    internal fun complete(
        claim: CatalogClaim, result: List<CatalogEnrichmentValue>, unmapped: List<Pair<String, String>> = emptyList(),
    ) {
        val material = materials.lockById(claim.material) ?: return
        val current = jdbc.queryForObject("select count(*) from catalog_enrichment_job where material_id=? and lease_token=?",
            Int::class.java, claim.material, claim.token)
        if (current != 1) return
        val currentSource = sources.extract(material)
        if (values.managedByMcp(material.id) || material.status == "ARCHIVED" || currentSource.signature() != claim.signature) {
            release(claim, "READY", "REVISION_CHANGED", Duration.ZERO)
            return
        }
        result.forEach { values.saveOccurrence(claim.material, it) }
        unmapped.forEach { (field, term) -> vocabulary?.recordCandidate(field, term) }
        val cursor = claim.cursor + 1
        val done = cursor == claim.total
        if (done) {
            values.rollUp(claim.material, currentSource.pages.map { it.id }.toSet())
            titles?.refresh(claim.material, material.title, claim.signature)
        }
        jdbc.update(
            """update catalog_enrichment_job set lease_token=null,state=?,reason=null,
               page_cursor=?,observed_at=?,next_at=? where material_id=? and lease_token=?""",
            if (done) "DONE" else "READY", cursor, Timestamp.from(material.updatedAt), Timestamp.from(clock.instant()), claim.material, claim.token,
        )
    }

    @Transactional
    internal fun failed(claim: CatalogClaim, code: String) {
        release(claim, "RETRY", code, Duration.ofMinutes(15))
    }

    private fun release(claim: CatalogClaim, state: String, reason: String, delay: Duration) {
        jdbc.update("update catalog_enrichment_job set state=?,reason=?,next_at=?,lease_token=null where material_id=? and lease_token=?",
            state, reason, Timestamp.from(clock.instant().plus(delay)), claim.material, claim.token)
    }
}
