package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.EntryStatus
import com.playsay.vocabulary.dto.LearningStage
import com.playsay.vocabulary.dto.MemoryReviewReason
import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.PracticeMode
import com.playsay.vocabulary.dto.PracticeReadinessWarning
import com.playsay.vocabulary.dto.PracticeSelectionReason
import com.playsay.vocabulary.dto.VocabularyPracticeSettingsRequest
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import io.micrometer.core.instrument.MeterRegistry
import org.springframework.stereotype.Component

@Component
class VocabularyPracticePlanner(
    private val exercisePolicy: VocabularyExercisePlanningPolicy = ContentAwareExercisePlanningPolicy(),
    private val meters: MeterRegistry? = null,
    private val selectionResolver: VocabularySelectionResolver = VocabularySelectionResolver(),
) {
    fun planOwner(
        ownerSubject: String,
        ownerEntries: List<VocabularyEntryEntity>,
        statesByEntry: Map<UUID, List<VocabularySkillStateEntity>>,
        request: VocabularyPracticeSettingsRequest,
        seed: UUID,
        now: Instant,
        recentLessonEntryIds: Set<UUID> = emptySet(),
    ): PlannedOwnerPractice {
        val ownerOverride = request.ownerOverrides.firstOrNull { it.ownerSubject.trim() == ownerSubject }
        val pinnedIds = ownerOverride?.pinnedEntryIds ?: request.pinnedEntryIds
        val excludedIds = ownerOverride?.excludedEntryIds ?: request.excludedEntryIds
        val baseEligible = ownerEntries.filter { entry ->
            entry.status == EntryStatus.ACTIVE &&
                !entry.practicePaused &&
                !entry.translation.isNullOrBlank()
        }
        val focus = request.selection?.preferredSkills.orEmpty()
        val exercises = VocabularyExerciseFactory(baseEligible, seed)
        val resolution = selectionResolver.resolve(baseEligible, statesByEntry, request.selection, now)
        val (eligible, impracticable) = (resolution.eligibleEntries + baseEligible.filter { it.id in pinnedIds })
            .distinctBy { it.id }
            .partition { entry -> request.mode == PracticeMode.KEYBOARD || focus.isEmpty() || focus.any { exercisePolicy.isSkillAvailable(entry, it) } }
        val byId = eligible.associateBy(VocabularyEntryEntity::id)
        val durationLimit = request.selection?.targetMinutes?.times(2)
        val effectiveWordLimit = durationLimit?.let { minOf(request.wordLimit, it.coerceAtLeast(1)) } ?: request.wordLimit
        val selected = selectPracticeEntryIds(
            candidates = eligible.map { entry ->
                val states = statesByEntry[entry.id].orEmpty()
                VocabularySelectionCandidate(
                    id = entry.id,
                    dueAt = vocabularyEntryDueAt(entry, states, focus),
                    stage = aggregateVocabularyStage(states),
                    updatedAt = entry.updatedAt,
                    priority = selectionPriority(entry, states, recentLessonEntryIds, now),
                )
            },
            wordLimit = effectiveWordLimit,
            pinnedEntryIds = pinnedIds,
            excludedEntryIds = excludedIds,
            now = now,
            maxNewItems = request.selection?.maxNewItems ?: 3,
        ).mapNotNull(byId::get)

        val reasons = selected.associate { entry ->
            entry.id to if (entry.id in pinnedIds) {
                PracticeSelectionReason.PINNED
            } else {
                resolution.reasons[entry.id]
                    ?: selectionReason(entry, statesByEntry[entry.id].orEmpty(), pinnedIds, recentLessonEntryIds, now)
            }
        }
        reasons.values.groupingBy { it }.eachCount().forEach { (reason, count) ->
            meters?.counter(
                "playsay.vocabulary.selection.reason",
                "reason",
                reason.name,
                "delivery",
                request.delivery.name,
            )?.increment(count.toDouble())
        }
        val newEntries = selected.filter { aggregateVocabularyStage(statesByEntry[it.id].orEmpty()) == LearningStage.NEW }
        val perEntry = selected.mapIndexed { index, entry ->
            itemsForEntry(entry, statesByEntry[entry.id].orEmpty(), request.mode, focus, exercises, index, reasons.getValue(entry.id), now)
        }
        val interleaved = buildList {
            if (request.mode != PracticeMode.KEYBOARD) newEntries.forEach { add(exercises.presentation(it, reasons.getValue(it.id))) }
            exercises.matching(newEntries)?.let(::add)
            val rounds = perEntry.maxOfOrNull(List<PlannedPracticeItem>::size) ?: 0
            repeat(rounds) { round ->
                perEntry.forEach { ownerItems -> ownerItems.getOrNull(round)?.let(::add) }
            }
        }
        interleaved.groupingBy { it.skill to it.type }.eachCount().forEach { (composition, count) ->
            listOf("legacy-v1", exercisePolicy.version).distinct().forEach { policyVersion ->
                meters?.counter(
                    "playsay.vocabulary.policy.session.composition",
                    "policy",
                    policyVersion,
                    "skill",
                    composition.first.name,
                    "exercise",
                    composition.second.name,
                )?.increment(count.toDouble())
            }
        }
        return PlannedOwnerPractice(
            ownerSubject = ownerSubject,
            selected = selected.map { entry ->
                PlannedEntrySelection(
                    entryId = entry.id,
                    reason = reasons.getValue(entry.id),
                    warnings = readinessWarnings(entry, exercises),
                )
            },
            items = interleaved,
            exclusions = resolution.exclusions + impracticable.associate { it.id to "NO_EXERCISE" },
            categoryCounts = resolution.categoryCounts,
        )
    }

    private fun itemsForEntry(
        entry: VocabularyEntryEntity,
        states: List<VocabularySkillStateEntity>,
        mode: PracticeMode,
        focus: Set<VocabularySkill>,
        exercises: VocabularyExerciseFactory,
        index: Int,
        reason: PracticeSelectionReason,
        now: Instant,
    ): List<PlannedPracticeItem> {
        if (mode == PracticeMode.KEYBOARD) return listOf(exercises.keyboard(entry, reason))
        val available = VocabularySkill.entries.filterTo(mutableSetOf()) { exercisePolicy.isSkillAvailable(entry, it) }
        val familiarForm = states.any { it.skill == VocabularySkill.FORM && it.intervalIndex >= 2 }
        return VocabularyPracticeSkillSelector(available, states, mode, focus, now).select()
            .mapNotNull { skill -> exercises.exercise(entry, skill, familiarForm, index, reason) }
    }

    private fun readinessWarnings(
        entry: VocabularyEntryEntity,
        exercises: VocabularyExerciseFactory,
    ): Set<PracticeReadinessWarning> = buildSet {
        if (entry.translation.isNullOrBlank()) add(PracticeReadinessWarning.MISSING_TRANSLATION)
        if (VocabularyExerciseFactory.exactContextMatch(entry) == null) add(PracticeReadinessWarning.MISSING_EXACT_EXAMPLE)
        if (exercises.distractorCount(entry) < VocabularyExerciseFactory.REQUIRED_DISTRACTORS) {
            add(PracticeReadinessWarning.INSUFFICIENT_DISTRACTORS)
        }
    }

    private fun selectionReason(
        entry: VocabularyEntryEntity,
        states: List<VocabularySkillStateEntity>,
        pinnedIds: List<UUID>,
        recentLessonEntryIds: Set<UUID>,
        now: Instant,
    ): PracticeSelectionReason {
        if (entry.id in pinnedIds) return PracticeSelectionReason.PINNED
        if (aggregateVocabularyStage(states) == LearningStage.NEW) return PracticeSelectionReason.NEW
        val dueAt = vocabularyEntryDueAt(entry, states)
        if (dueAt.isBefore(now.truncatedTo(ChronoUnit.DAYS))) return PracticeSelectionReason.OVERDUE
        if (!dueAt.isAfter(now)) return PracticeSelectionReason.DUE_TODAY
        return if (entry.id in recentLessonEntryIds) PracticeSelectionReason.RECENT_LESSON else PracticeSelectionReason.CONTROL_REVIEW
    }

    private fun selectionPriority(
        entry: VocabularyEntryEntity,
        states: List<VocabularySkillStateEntity>,
        recentLessonEntryIds: Set<UUID>,
        now: Instant,
    ): Int {
        val dueAt = vocabularyEntryDueAt(entry, states)
        val due = isVocabularyEntryDue(states, now)
        return when {
            due && states.any { it.reviewReason == MemoryReviewReason.LAPSED.name } -> 0
            due -> 1
            entry.id in recentLessonEntryIds -> 2
            dueAt.isBefore(now.plus(1, ChronoUnit.DAYS)) -> 3
            aggregateVocabularyStage(states) == LearningStage.MASTERED -> 5
            else -> 4
        }
    }
}

data class PlannedOwnerPractice(
    val ownerSubject: String,
    val selected: List<PlannedEntrySelection>,
    val items: List<PlannedPracticeItem>,
    val exclusions: Map<UUID, String> = emptyMap(),
    val categoryCounts: Map<String, Int> = emptyMap(),
)

data class PlannedEntrySelection(
    val entryId: UUID,
    val reason: PracticeSelectionReason,
    val warnings: Set<PracticeReadinessWarning> = emptySet(),
)

data class PlannedPracticeItem(
    val entryId: UUID?,
    val lexicalContentRevisionId: UUID? = null,
    val skill: VocabularySkill,
    val type: PracticeExerciseType,
    val prompt: String,
    val answer: String,
    val acceptedAnswers: List<String> = emptyList(),
    val options: List<String> = emptyList(),
    val content: Map<String, Any?> = emptyMap(),
    val affectsSchedule: Boolean,
    val snapshot: Map<String, String?>,
    val selectionReason: PracticeSelectionReason,
)
