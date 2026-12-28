package com.playsay.vocabulary.service

import com.playsay.vocabulary.config.VocabularyFeatureProperties
import com.playsay.vocabulary.dto.LearningStage
import com.playsay.vocabulary.dto.PracticeRating
import com.playsay.vocabulary.dto.VocabularyPracticeSettingsRequest
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Drives the real planner and scheduling policy the way a diligent learner would. */
class VocabularyLongTermPracticeTest {
    private val start = Instant.parse("2026-09-01T15:00:00Z")
    private val planner = VocabularyPracticePlanner()
    private val policies = VocabularySchedulingPolicyRegistry(
        listOf(LegacyVocabularySchedulingPolicy(), SpacedVocabularySchedulingPolicy()),
        VocabularyFeatureProperties(adaptivePolicyEnabled = true),
    )
    private val entries = (1..40).map { index ->
        VocabularyEntryEntity(
            id = UUID.nameUUIDFromBytes("word-$index".toByteArray()),
            ownerSubject = "learner",
            sourceText = "word$index",
            normalizedSource = "word$index",
            translation = "слово $index",
            createdBySubject = "learner",
            createdAt = start.minusSeconds(3_600L + index),
            updatedAt = start.minusSeconds(3_600L + index),
        )
    }
    private val states = entries.associate { entry ->
        entry.id to VocabularySkill.entries.map { skill ->
            VocabularySkillStateEntity(
                entryId = entry.id,
                ownerSubject = entry.ownerSubject,
                skill = skill,
                dueAt = entry.createdAt,
                skillAvailable = skill != VocabularySkill.CONTEXT,
                createdAt = entry.createdAt,
                updatedAt = entry.updatedAt,
            )
        }
    }

    @Test
    fun `daily practice reaches the whole dictionary and clears the backlog`() {
        val seen = mutableSetOf<UUID>()
        val dueAfterPractice = (0L until 30L).map { day ->
            val now = start.plus(Duration.ofDays(day))
            seen += practise(now)
            dueCount(now)
        }

        assertEquals(entries.size, seen.size)
        assertTrue(dueAfterPractice.takeLast(7).all { it < entries.size / 2 }, "Due after practice: $dueAfterPractice")
    }

    @Test
    fun `eight flawless sessions on one day do not master any word`() {
        repeat(8) { session -> practise(start.plus(Duration.ofMinutes(10L * session))) }

        assertEquals(0, states.values.count { aggregateVocabularyStage(it) == LearningStage.MASTERED })
    }

    @Test
    fun `the most difficult word still needs at least three weeks of spaced success`() {
        val policy = SpacedVocabularySchedulingPolicy()
        val state = states.values.first().single { it.skill == VocabularySkill.FORM }.apply { difficultyScore = java.math.BigDecimal.ONE }
        var now = start
        policy.apply(state, VocabularySchedulingInput(PracticeRating.HARD, hintsUsed = 4, durationMs = 60_000), now)
        while (state.stage != LearningStage.MASTERED) {
            now = state.dueAt
            policy.apply(state, VocabularySchedulingInput(PracticeRating.GOOD, durationMs = 60_000), now)
        }

        assertTrue(Duration.between(start, now) >= Duration.ofDays(21), "Mastered after ${Duration.between(start, now)}")
    }

    private fun practise(now: Instant): Set<UUID> {
        val plan = planner.planOwner(
            "learner",
            entries,
            states,
            VocabularyPracticeSettingsRequest(wordLimit = 10),
            UUID.nameUUIDFromBytes(now.toString().toByteArray()),
            now,
        )
        val policy = policies.require(policies.versionForNewEvidence())
        plan.items.filter { it.affectsSchedule && it.entryId != null }
            .distinctBy { it.entryId to it.skill }
            .forEach { item ->
                val state = states.getValue(item.entryId!!).single { it.skill == item.skill }
                policy.apply(state, VocabularySchedulingInput(PracticeRating.GOOD), now)
            }
        return plan.items.mapNotNull { it.entryId }.toSet()
    }

    private fun dueCount(now: Instant) = entries.count { entry ->
        isVocabularyEntryDue(states.getValue(entry.id), now)
    }
}
