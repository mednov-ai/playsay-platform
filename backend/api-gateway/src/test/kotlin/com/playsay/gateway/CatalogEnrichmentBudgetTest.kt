package com.playsay.gateway

import com.playsay.gateway.config.CatalogEnrichmentLimits
import com.playsay.gateway.dto.CatalogBudgetLimits
import com.playsay.gateway.service.catalog.CatalogEnrichmentBudget
import com.playsay.gateway.service.catalog.CatalogUsage
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.assertThrows
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.web.server.ResponseStatusException

class CatalogEnrichmentBudgetTest : MaterialControllerTestFixture() {
    @Autowired lateinit var governance: com.playsay.gateway.controller.CatalogCollectionAdminController
    private val sql get() = JdbcTemplate(dataSource)
    private val now = Instant.parse("2026-12-09T10:15:00Z")
    private val limits = CatalogEnrichmentLimits().apply {
        maxCallsPerHour = 10; maxCallsPerDay = 40
        maxUsdPerDay = BigDecimal("0.50"); maxUsdPerMonth = BigDecimal("5.00")
        inputUsdPerMillion = BigDecimal("1.00"); outputUsdPerMillion = BigDecimal("4.00")
        reserveInputTokens = 6000; reserveOutputTokens = 2500
    }
    private val budget get() = CatalogEnrichmentBudget(sql, limits, Clock.fixed(now, ZoneOffset.UTC))

    @BeforeEach
    fun reset() {
        sql.update("delete from catalog_enrichment_usage")
        sql.update("update catalog_enrichment_settings set calls_per_hour=null,calls_per_day=null,usd_per_day=null,usd_per_month=null,updated_by=null,updated_at=null")
    }

    @Test
    fun `reservation is replaced by reported tokens and totals cover hour day and month`() {
        val (hour, reserved) = budget.reserve(now)
        assertEquals(0, BigDecimal("0.016").compareTo(reserved))
        budget.settle(hour, reserved, CatalogUsage().apply { called = true; reported = true; inputTokens = 2000; outputTokens = 500 })
        val view = budget.view(true)
        listOf(view.hour, view.day, view.month).forEach {
            assertEquals(1, it.calls); assertEquals(2000, it.inputTokens); assertEquals(500, it.outputTokens)
            assertEquals(0, BigDecimal("0.004").compareTo(it.usd))
        }
        // A page that never reached the provider releases its reservation completely.
        val (h2, r2) = budget.reserve(now)
        budget.settle(h2, r2, CatalogUsage())
        assertEquals(1, budget.view(true).day.calls)
        // A request without reported usage keeps the estimate.
        val (h3, r3) = budget.reserve(now)
        budget.settle(h3, r3, CatalogUsage().apply { called = true })
        assertEquals(0, BigDecimal("0.020").compareTo(budget.view(true).day.usd))
    }

    @Test
    fun `administrator limits stay within ceilings and stop admission when spent`() {
        val actor = UUID.randomUUID()
        assertThrows<ResponseStatusException> { budget.update(actor, CatalogBudgetLimits(11, 40, BigDecimal("0.50"), BigDecimal("5"))) }
        assertThrows<ResponseStatusException> { budget.update(actor, CatalogBudgetLimits(5, 40, BigDecimal("0.60"), BigDecimal("5"))) }
        assertThrows<ResponseStatusException> { budget.update(actor, CatalogBudgetLimits(5, -1, BigDecimal("0.10"), BigDecimal("5"))) }
        assertEquals(10, budget.effective().callsPerHour)

        val view = budget.update(actor, CatalogBudgetLimits(5, 20, BigDecimal("0.02"), BigDecimal("1")))
        assertEquals(5, view.limits.callsPerHour)
        assertEquals(actor, sql.queryForObject("select updated_by from catalog_enrichment_settings", UUID::class.java))
        assertTrue(budget.dollarsAllow(now))
        budget.reserve(now)
        assertFalse(budget.dollarsAllow(now), "a second reservation would exceed the daily dollar limit")
        // Zero pauses external requests.
        budget.update(actor, CatalogBudgetLimits(5, 20, BigDecimal.ZERO, BigDecimal("1")))
        assertFalse(budget.dollarsAllow(now.plusSeconds(86_400)))
        // A lowered ceiling caps a previously saved higher limit.
        budget.update(actor, CatalogBudgetLimits(10, 40, BigDecimal("0.50"), BigDecimal("5")))
        limits.maxCallsPerHour = 3
        assertEquals(3, budget.effective().callsPerHour)
    }

    @Test
    fun `only administrators read or change the budget`() {
        val teacher = authentication("teacher-1", role = "ROLE_TEACHER")
        assertThrows<ResponseStatusException> { governance.budget(teacher) }
        assertThrows<ResponseStatusException> {
            governance.updateBudget(teacher, CatalogBudgetLimits(1, 1, BigDecimal.ONE, BigDecimal.ONE))
        }
        val admin = authentication("admin-1", username = "admin.one", role = "ROLE_ADMIN")
        val view = governance.budget(admin)
        assertFalse(view.externalEnabled)
        assertEquals(24, view.ceilings.callsPerHour)
    }
}
