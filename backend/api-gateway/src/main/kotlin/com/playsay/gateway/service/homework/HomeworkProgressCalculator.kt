package com.playsay.gateway.service.homework

import com.playsay.gateway.config.HomeworkProperties
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Duration
import java.time.Instant
import kotlin.math.pow
import org.springframework.stereotype.Component

enum class HomeworkOutcome(val defaultScore: Double?) {
    PENDING(null),
    NOT_OPENED(0.0),
    OPENED_BRIEFLY(0.1),
    SUBMITTED_EMPTY(0.2),
    RETURNED(0.4),
    WORKED_NOT_SUBMITTED(0.4),
    SUBMITTED(0.8),
    ACCEPTED(1.0),
}

enum class HomeworkIndicator { RED, YELLOW, GREEN, INSUFFICIENT_DATA }

/** The facts of one homework of one learner that decide its contribution to the indicator. */
data class HomeworkOutcomeFacts(
    val assignedAt: Instant,
    val dueAt: Instant?,
    val submitted: Boolean,
    val effortState: String,
    val reviewState: String?,
    val opened: Boolean,
    val activeSeconds: Int,
)

data class HomeworkScoredOutcome(val outcome: HomeworkOutcome, val score: Double?, val weight: Double)

data class HomeworkIndicatorValue(val indicator: HomeworkIndicator, val score: BigDecimal?)

private const val SECONDS_PER_DAY = 86_400.0

/** Turns homework history into a red, yellow or green indicator that gradually forgets old work. */
@Component
class HomeworkProgressCalculator(properties: HomeworkProperties) {
    private val progress = properties.progress
    private val briefSeconds = properties.evidence.effortThresholdSeconds

    fun outcome(facts: HomeworkOutcomeFacts, now: Instant): HomeworkOutcome = when {
        facts.reviewState == HomeworkReviewStates.ACCEPT -> HomeworkOutcome.ACCEPTED
        facts.reviewState == HomeworkReviewStates.RETURN -> HomeworkOutcome.RETURNED
        facts.submitted && facts.effortState == HomeworkEffortStates.EMPTY -> HomeworkOutcome.SUBMITTED_EMPTY
        facts.submitted -> HomeworkOutcome.SUBMITTED
        !deadlinePassed(facts, now) -> HomeworkOutcome.PENDING
        !facts.opened -> HomeworkOutcome.NOT_OPENED
        facts.activeSeconds < briefSeconds -> HomeworkOutcome.OPENED_BRIEFLY
        else -> HomeworkOutcome.WORKED_NOT_SUBMITTED
    }

    fun scored(facts: HomeworkOutcomeFacts, now: Instant): HomeworkScoredOutcome {
        val outcome = outcome(facts, now)
        val score = progress.outcomeScores[outcome.name] ?: outcome.defaultScore
        val weight = if (score == null) 0.0 else weight(facts, now)
        return HomeworkScoredOutcome(outcome, score, weight)
    }

    /** Halves every half-life and drops to zero outside the window. */
    fun weight(facts: HomeworkOutcomeFacts, now: Instant): Double {
        val reference = facts.dueAt ?: facts.assignedAt
        val ageDays = (Duration.between(reference, now).seconds / SECONDS_PER_DAY).coerceAtLeast(0.0)
        return if (ageDays > progress.windowDays) 0.0 else 0.5.pow(ageDays / progress.halfLifeDays)
    }

    fun indicator(outcomes: Collection<HomeworkScoredOutcome>): HomeworkIndicatorValue {
        val counted = outcomes.filter { outcome -> outcome.score != null && outcome.weight > 0.0 }
        val totalWeight = counted.sumOf(HomeworkScoredOutcome::weight)
        if (totalWeight < progress.minimumWeight) return HomeworkIndicatorValue(HomeworkIndicator.INSUFFICIENT_DATA, null)
        val value = counted.sumOf { outcome -> requireNotNull(outcome.score) * outcome.weight } / totalWeight
        val indicator = when {
            value < progress.yellowFrom -> HomeworkIndicator.RED
            value < progress.greenFrom -> HomeworkIndicator.YELLOW
            else -> HomeworkIndicator.GREEN
        }
        return HomeworkIndicatorValue(indicator, BigDecimal.valueOf(value).setScale(2, RoundingMode.HALF_UP))
    }

    private fun deadlinePassed(facts: HomeworkOutcomeFacts, now: Instant): Boolean {
        val deadline = facts.dueAt ?: facts.assignedAt.plus(Duration.ofDays(progress.graceDaysWithoutDeadline))
        return now.isAfter(deadline)
    }
}
