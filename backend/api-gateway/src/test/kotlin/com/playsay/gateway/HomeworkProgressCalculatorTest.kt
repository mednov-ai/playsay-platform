package com.playsay.gateway

import com.playsay.gateway.config.HomeworkProperties
import com.playsay.gateway.service.homework.HomeworkIndicator
import com.playsay.gateway.service.homework.HomeworkOutcome
import com.playsay.gateway.service.homework.HomeworkOutcomeFacts
import com.playsay.gateway.service.homework.HomeworkProgressCalculator
import com.playsay.gateway.service.homework.HomeworkScoredOutcome
import java.time.Duration
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HomeworkProgressCalculatorTest {
    private val calculator = HomeworkProgressCalculator(HomeworkProperties())
    private val now: Instant = Instant.parse("2026-12-21T12:00:00Z")

    private fun facts(
        ageDays: Long = 1,
        submitted: Boolean = false,
        effort: String = "UNKNOWN",
        review: String? = null,
        opened: Boolean = false,
        activeSeconds: Int = 0,
        withDeadline: Boolean = true,
    ) = HomeworkOutcomeFacts(
        assignedAt = now.minus(Duration.ofDays(ageDays + 3)),
        dueAt = now.minus(Duration.ofDays(ageDays)).takeIf { withDeadline },
        submitted = submitted,
        effortState = effort,
        reviewState = review,
        opened = opened,
        activeSeconds = activeSeconds,
    )

    @Test
    fun `each outcome has its own contribution`() {
        val expected = mapOf(
            facts() to (HomeworkOutcome.NOT_OPENED to 0.0),
            facts(opened = true, activeSeconds = 10) to (HomeworkOutcome.OPENED_BRIEFLY to 0.1),
            facts(submitted = true, effort = "EMPTY", opened = true) to (HomeworkOutcome.SUBMITTED_EMPTY to 0.2),
            facts(submitted = true, effort = "EMPTY", review = "RETURN") to (HomeworkOutcome.SUBMITTED_EMPTY to 0.2),
            facts(submitted = true, effort = "HAS_WORK", review = "RETURN") to (HomeworkOutcome.RETURNED to 0.4),
            facts(opened = true, activeSeconds = 300) to (HomeworkOutcome.WORKED_NOT_SUBMITTED to 0.4),
            facts(submitted = true, effort = "HAS_WORK", review = "AWAITING_REVIEW") to (HomeworkOutcome.SUBMITTED to 0.8),
            facts(submitted = true, effort = "HAS_WORK", review = "ACCEPT") to (HomeworkOutcome.ACCEPTED to 1.0),
        )
        expected.forEach { (facts, outcome) ->
            val scored = calculator.scored(facts, now)
            assertEquals(outcome.first, scored.outcome)
            assertEquals(outcome.second, scored.score)
        }
    }

    @Test
    fun `unfinished homework is not judged before its deadline or the grace period`() {
        val future = facts(ageDays = -2, opened = true)
        assertEquals(HomeworkOutcome.PENDING, calculator.outcome(future, now))
        assertEquals(0.0, calculator.scored(future, now).weight)
        val recentWithoutDeadline = HomeworkOutcomeFacts(now.minus(Duration.ofDays(6)), null, false, "UNKNOWN", null, false, 0)
        assertEquals(HomeworkOutcome.PENDING, calculator.outcome(recentWithoutDeadline, now))
        val staleWithoutDeadline = recentWithoutDeadline.copy(assignedAt = now.minus(Duration.ofDays(8)))
        assertEquals(HomeworkOutcome.NOT_OPENED, calculator.outcome(staleWithoutDeadline, now))
    }

    @Test
    fun `weight halves every thirty days and vanishes after ninety`() {
        assertEquals(1.0, calculator.weight(facts(ageDays = 0), now), 1e-9)
        assertEquals(0.5, calculator.weight(facts(ageDays = 30), now), 1e-9)
        assertEquals(0.25, calculator.weight(facts(ageDays = 60), now), 1e-9)
        assertEquals(0.125, calculator.weight(facts(ageDays = 90), now), 1e-9)
        assertEquals(0.0, calculator.weight(facts(ageDays = 91), now))
        assertEquals(1.0, calculator.weight(facts(ageDays = -5), now), 1e-9, "a deadline in the future is not older than today")
    }

    @Test
    fun `recent work outweighs old work`() {
        val improving = listOf(
            calculator.scored(facts(ageDays = 80), now),
            calculator.scored(facts(ageDays = 75), now),
            calculator.scored(facts(ageDays = 2, submitted = true, effort = "HAS_WORK", review = "ACCEPT"), now),
            calculator.scored(facts(ageDays = 1, submitted = true, effort = "HAS_WORK", review = "ACCEPT"), now),
        )
        assertEquals(HomeworkIndicator.GREEN, calculator.indicator(improving).indicator)
        val declining = listOf(
            calculator.scored(facts(ageDays = 80, submitted = true, effort = "HAS_WORK", review = "ACCEPT"), now),
            calculator.scored(facts(ageDays = 2), now),
            calculator.scored(facts(ageDays = 1), now),
        )
        assertEquals(HomeworkIndicator.RED, calculator.indicator(declining).indicator)
    }

    @Test
    fun `zone borders belong to the better zone`() {
        fun indicator(score: Double) = calculator.indicator(listOf(HomeworkScoredOutcome(HomeworkOutcome.SUBMITTED, score, 2.0))).indicator
        assertEquals(HomeworkIndicator.RED, indicator(0.39))
        assertEquals(HomeworkIndicator.YELLOW, indicator(0.4))
        assertEquals(HomeworkIndicator.YELLOW, indicator(0.69))
        assertEquals(HomeworkIndicator.GREEN, indicator(0.7))
    }

    @Test
    fun `too little history gives no colour`() {
        val one = listOf(calculator.scored(facts(ageDays = 20, submitted = true, effort = "HAS_WORK"), now))
        val value = calculator.indicator(one)
        assertEquals(HomeworkIndicator.INSUFFICIENT_DATA, value.indicator)
        assertNull(value.score)
        assertEquals(HomeworkIndicator.INSUFFICIENT_DATA, calculator.indicator(emptyList()).indicator)
        val pendingOnly = listOf(calculator.scored(facts(ageDays = -1), now), calculator.scored(facts(ageDays = -2), now))
        assertEquals(HomeworkIndicator.INSUFFICIENT_DATA, calculator.indicator(pendingOnly).indicator)
        assertTrue(pendingOnly.all { it.score == null })
    }
}
