package com.playsay.gateway.service.catalog

import com.playsay.gateway.config.CatalogEnrichmentLimits
import com.playsay.gateway.dto.CatalogBudgetLimits
import com.playsay.gateway.dto.CatalogBudgetUsage
import com.playsay.gateway.dto.CatalogBudgetView
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.math.BigDecimal
import java.math.RoundingMode
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/** Token usage reported for one classified page; [called] is false when no provider request was made. */
class CatalogUsage {
    var called = false
    var reported = false
    var inputTokens = 0L
    var outputTokens = 0L
    /** Fixed code explaining a page without values; never contains source text or provider output. */
    var emptyReason: String? = null
}

/**
 * Working limits set by an administrator, bounded by the environment ceilings, and hourly usage totals.
 * A request reserves its upper cost estimate before it is sent; completion replaces the estimate with reported usage.
 */
@Service
class CatalogEnrichmentBudget(
    private val jdbc: JdbcTemplate,
    private val limits: CatalogEnrichmentLimits,
    private val clock: Clock,
) {
    private val million = BigDecimal(1_000_000)

    fun ceilings() = CatalogBudgetLimits(limits.maxCallsPerHour, limits.maxCallsPerDay, limits.maxUsdPerDay, limits.maxUsdPerMonth)

    /** Administrator values, each capped by its ceiling; an unset value uses the ceiling. */
    fun effective(): CatalogBudgetLimits {
        val ceiling = ceilings()
        return jdbc.query(
            "select calls_per_hour,calls_per_day,usd_per_day,usd_per_month from catalog_enrichment_settings where singleton=1",
        ) { r, _ ->
            CatalogBudgetLimits(
                minOf(r.getObject(1)?.let { (it as Number).toInt() } ?: ceiling.callsPerHour, ceiling.callsPerHour),
                minOf(r.getObject(2)?.let { (it as Number).toInt() } ?: ceiling.callsPerDay, ceiling.callsPerDay),
                (r.getBigDecimal(3) ?: ceiling.usdPerDay).min(ceiling.usdPerDay),
                (r.getBigDecimal(4) ?: ceiling.usdPerMonth).min(ceiling.usdPerMonth),
            )
        }.firstOrNull() ?: ceiling
    }

    fun reserveUsd(): BigDecimal = cost(limits.reserveInputTokens.toLong(), limits.reserveOutputTokens.toLong())

    /** Whether one more request fits every dollar limit; call limits are checked with the admission counters. */
    fun dollarsAllow(now: Instant, limit: CatalogBudgetLimits = effective()): Boolean {
        if (limit.usdPerDay.signum() <= 0 || limit.usdPerMonth.signum() <= 0) return false
        if (!limits.priced()) return true
        val reserve = reserveUsd()
        return spent(dayStart(now), now) + reserve <= limit.usdPerDay && spent(monthStart(now), now) + reserve <= limit.usdPerMonth
    }

    /** Records an admitted request with its estimated cost in the current hour; returns the reservation. */
    fun reserve(now: Instant): Pair<Long, BigDecimal> {
        val hour = now.epochSecond / 3600
        val usd = reserveUsd()
        add(hour, 1, 0, 0, usd)
        return hour to usd
    }

    /** Replaces a reservation with reported usage; an unreported request keeps its estimate. */
    @Transactional
    fun settle(hour: Long, reserved: BigDecimal, usage: CatalogUsage) {
        when {
            !usage.called -> add(hour, -1, 0, 0, reserved.negate())
            usage.reported -> add(hour, 0, usage.inputTokens, usage.outputTokens, cost(usage.inputTokens, usage.outputTokens) - reserved)
        }
    }

    @Transactional(readOnly = true)
    fun view(externalEnabled: Boolean): CatalogBudgetView {
        val now = clock.instant()
        val settings = jdbc.query("select updated_at from catalog_enrichment_settings where singleton=1") { r, _ ->
            r.getTimestamp(1)?.toInstant()
        }.firstOrNull()
        return CatalogBudgetView(
            externalEnabled = externalEnabled,
            priced = limits.priced(),
            inputUsdPerMillion = limits.inputUsdPerMillion,
            outputUsdPerMillion = limits.outputUsdPerMillion,
            ceilings = ceilings(),
            limits = effective(),
            hour = usage(Instant.ofEpochSecond(now.epochSecond / 3600 * 3600), now),
            day = usage(dayStart(now), now),
            month = usage(monthStart(now), now),
            updatedAt = settings,
        )
    }

    @Transactional
    fun update(actor: UUID, request: CatalogBudgetLimits): CatalogBudgetView {
        val ceiling = ceilings()
        val valid = request.callsPerHour in 0..ceiling.callsPerHour && request.callsPerDay in 0..ceiling.callsPerDay &&
            request.usdPerDay.signum() >= 0 && request.usdPerDay <= ceiling.usdPerDay &&
            request.usdPerMonth.signum() >= 0 && request.usdPerMonth <= ceiling.usdPerMonth &&
            request.usdPerDay.scale() <= 4 && request.usdPerMonth.scale() <= 4
        if (!valid) throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
        jdbc.update(
            """update catalog_enrichment_settings set calls_per_hour=?,calls_per_day=?,usd_per_day=?,usd_per_month=?,
               updated_by=?,updated_at=? where singleton=1""",
            request.callsPerHour, request.callsPerDay, request.usdPerDay, request.usdPerMonth, actor, Timestamp.from(clock.instant()),
        )
        return view(true)
    }

    private fun cost(input: Long, output: Long): BigDecimal =
        (limits.inputUsdPerMillion * BigDecimal(input) + limits.outputUsdPerMillion * BigDecimal(output))
            .divide(million, 6, RoundingMode.HALF_UP)

    private fun add(hour: Long, calls: Int, input: Long, output: Long, usd: BigDecimal) {
        val updated = jdbc.update(
            """update catalog_enrichment_usage set calls=calls+?,input_tokens=input_tokens+?,output_tokens=output_tokens+?,usd=usd+?
               where hour_utc=?""", calls, input, output, usd, hour,
        )
        if (updated == 0) jdbc.update(
            "insert into catalog_enrichment_usage(hour_utc,calls,input_tokens,output_tokens,usd) values (?,?,?,?,?)",
            hour, maxOf(calls, 0), input, output, usd.max(BigDecimal.ZERO),
        )
    }

    private fun spent(from: Instant, now: Instant): BigDecimal = jdbc.queryForObject(
        "select coalesce(sum(usd),0) from catalog_enrichment_usage where hour_utc>=? and hour_utc<=?",
        BigDecimal::class.java, from.epochSecond / 3600, now.epochSecond / 3600,
    ) ?: BigDecimal.ZERO

    private fun usage(from: Instant, now: Instant): CatalogBudgetUsage = jdbc.queryForObject(
        """select coalesce(sum(calls),0),coalesce(sum(input_tokens),0),coalesce(sum(output_tokens),0),coalesce(sum(usd),0)
           from catalog_enrichment_usage where hour_utc>=? and hour_utc<=?""",
        { r, _ -> CatalogBudgetUsage(r.getInt(1), r.getLong(2), r.getLong(3), r.getBigDecimal(4).setScale(4, RoundingMode.HALF_UP)) },
        from.epochSecond / 3600, now.epochSecond / 3600,
    )!!

    private fun dayStart(now: Instant) = now.atZone(ZoneOffset.UTC).toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant()
    private fun monthStart(now: Instant) =
        now.atZone(ZoneOffset.UTC).toLocalDate().withDayOfMonth(1).atStartOfDay(ZoneOffset.UTC).toInstant()
}
