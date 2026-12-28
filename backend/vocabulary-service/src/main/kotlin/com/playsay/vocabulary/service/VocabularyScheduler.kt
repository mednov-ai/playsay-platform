package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.LearningStage
import com.playsay.vocabulary.dto.PracticeRating
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

private val vocabularyIntervalsDays = intArrayOf(1, 3, 7, 14, 30, 60)

internal fun applyPracticeRating(
    state: VocabularySkillStateEntity,
    rating: PracticeRating,
    now: Instant,
) {
    val hadSuccessfulPractice = state.successStreak > 0
    state.lastRating = rating
    state.lastPracticedAt = now
    when (rating) {
        PracticeRating.AGAIN -> {
            state.intervalIndex = 0
            state.successStreak = 0
            state.lapseCount += 1
            state.stage = LearningStage.LEARNING
            state.dueAt = now.plus(1, ChronoUnit.DAYS)
        }
        PracticeRating.HARD -> {
            val currentDays = vocabularyIntervalsDays[state.intervalIndex.coerceIn(vocabularyIntervalsDays.indices)]
            state.stage = stageForInterval(state.intervalIndex)
            state.dueAt = now.plus((currentDays / 2).coerceAtLeast(1).toLong(), ChronoUnit.DAYS)
        }
        PracticeRating.GOOD -> {
            // A freshly created state starts at index 0 but has not earned the one-day
            // interval yet. Only subsequent sessions advance to 3, 7, 14, 30 and 60.
            if (hadSuccessfulPractice) {
                state.intervalIndex = (state.intervalIndex + 1).coerceAtMost(vocabularyIntervalsDays.lastIndex)
            }
            state.successStreak += 1
            state.stage = stageForInterval(state.intervalIndex)
            state.dueAt = now.plus(vocabularyIntervalsDays[state.intervalIndex].toLong(), ChronoUnit.DAYS)
        }
    }
    state.updatedAt = now
}

internal fun stageForInterval(intervalIndex: Int): LearningStage = when {
    intervalIndex <= 0 -> LearningStage.LEARNING
    intervalIndex < 2 -> LearningStage.LEARNING
    intervalIndex < 4 -> LearningStage.REVIEW
    else -> LearningStage.MASTERED
}

internal fun aggregateVocabularyStage(states: List<VocabularySkillStateEntity>): LearningStage {
    val available = states.filter(VocabularySkillStateEntity::skillAvailable)
    if (available.isEmpty() || available.all { it.lastPracticedAt == null }) return LearningStage.NEW
    val meaningInterval = available.firstOrNull { it.skill == VocabularySkill.MEANING }?.intervalIndex ?: 0
    val formInterval = available.firstOrNull { it.skill == VocabularySkill.FORM }?.intervalIndex ?: 0
    val contextState = available.firstOrNull { it.skill == VocabularySkill.CONTEXT }
    return when {
        meaningInterval >= 2 && formInterval >= 4 && (contextState == null || contextState.intervalIndex >= 4) -> LearningStage.MASTERED
        meaningInterval >= 2 && formInterval >= 2 -> LearningStage.REVIEW
        else -> LearningStage.LEARNING
    }
}

internal data class VocabularySelectionCandidate(
    val id: UUID,
    val dueAt: Instant,
    val stage: LearningStage,
    val updatedAt: Instant,
    val priority: Int = 0,
)

/**
 * Fills a practice from three groups: due words, new words and, only when slots remain, words whose
 * review is still ahead. New words keep reserved slots so that a backlog can never lock them out.
 */
internal fun selectPracticeEntryIds(
    candidates: List<VocabularySelectionCandidate>,
    wordLimit: Int,
    pinnedEntryIds: List<UUID>,
    excludedEntryIds: List<UUID>,
    now: Instant,
    maxNewItems: Int = 3,
): List<UUID> {
    val limit = wordLimit.coerceIn(1, 30)
    val excluded = excludedEntryIds.toSet()
    val pinnedOrder = pinnedEntryIds.withIndex().associate { it.value to it.index }
    val eligible = candidates.filterNot { it.id in excluded }
    val pinned = eligible.filter { it.id in pinnedOrder }.sortedBy { pinnedOrder[it.id] }.take(limit)
    val (fresh, known) = eligible
        .filterNot { it.id in pinnedOrder }
        .sortedWith(
            compareBy<VocabularySelectionCandidate>({ it.priority }, { it.dueAt })
                .thenByDescending { it.updatedAt }
                .thenBy { it.id },
        )
        .partition { it.stage == LearningStage.NEW }
    val (due, later) = known.partition { !it.dueAt.isAfter(now) }
    val slots = limit - pinned.size
    val newAllowance = (maxNewItems.coerceIn(0, limit) - pinned.count { it.stage == LearningStage.NEW }).coerceAtLeast(0)
    val freshTaken = fresh.take(minOf(newAllowance, maxOf(slots - due.size, slots / 2)))
    val dueTaken = due.take(slots - freshTaken.size)
    val laterTaken = later.take(slots - freshTaken.size - dueTaken.size)
    return (pinned + dueTaken + freshTaken + laterTaken).map(VocabularySelectionCandidate::id)
}

/** Skills the learner has already answered and whose review time has come, most overdue first. */
internal fun dueVocabularySkills(
    states: List<VocabularySkillStateEntity>,
    now: Instant,
    focus: Set<VocabularySkill> = emptySet(),
): List<VocabularySkill> = introducedStates(states, focus)
    .filter { !it.dueAt.isAfter(now) }
    .sortedWith(compareBy({ it.dueAt }, { it.skill }))
    .map(VocabularySkillStateEntity::skill)

internal fun isVocabularyEntryDue(states: List<VocabularySkillStateEntity>, now: Instant): Boolean =
    dueVocabularySkills(states, now).isNotEmpty()

/** A skill that was never practised has nothing to review, so it does not affect the due date. */
internal fun vocabularyEntryDueAt(
    entry: VocabularyEntryEntity,
    states: List<VocabularySkillStateEntity>,
    focus: Set<VocabularySkill> = emptySet(),
): Instant = introducedStates(states, focus).minOfOrNull(VocabularySkillStateEntity::dueAt) ?: entry.createdAt

private fun introducedStates(states: List<VocabularySkillStateEntity>, focus: Set<VocabularySkill>) =
    states.filter { it.skillAvailable && it.lastPracticedAt != null && (focus.isEmpty() || it.skill in focus) }
