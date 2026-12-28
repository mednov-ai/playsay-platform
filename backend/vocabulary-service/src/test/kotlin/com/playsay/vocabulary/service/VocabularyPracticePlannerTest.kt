package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.PracticeMode
import com.playsay.vocabulary.dto.PracticeSelectionReason
import com.playsay.vocabulary.dto.VocabularyPracticeSettingsRequest
import com.playsay.vocabulary.dto.VocabularySelectionCriteriaRequest
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import java.time.Instant
import java.util.UUID
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class VocabularyPracticePlannerTest {
    private val now = Instant.parse("2026-07-29T12:00:00Z")
    private val planner = VocabularyPracticePlanner()

    @Test
    fun `writing always includes a productive task`() {
        val entries = listOf(entry("take care", "беречь"))
        val plan = planner.planOwner(
            "learner",
            entries,
            states(entries),
            VocabularyPracticeSettingsRequest(mode = PracticeMode.WRITING),
            UUID.nameUUIDFromBytes("writing".toByteArray()),
            now,
        )

        assertTrue(plan.items.any { it.type in setOf(PracticeExerciseType.FORM_INPUT, PracticeExerciseType.PHRASE_BUILDER) })
        val phraseTokens = plan.items.first { it.type == PracticeExerciseType.PHRASE_BUILDER }.content["tokens"] as List<*>
        assertFalse(phraseTokens
            .map { (it as Map<*, *>)["id"].toString() }
            .all { id -> id.matches(Regex("p\\d+")) })
    }

    @Test
    fun `meaning choice falls back to self rating when four quality options are unavailable`() {
        val learning = entry("hello", "привет")
        val state = VocabularySkillStateEntity(
            entryId = learning.id,
            ownerSubject = "learner",
            skill = VocabularySkill.MEANING,
            intervalIndex = 0,
            successStreak = 1,
            lastPracticedAt = now.minusSeconds(60),
            dueAt = now,
        )
        val plan = planner.planOwner(
            "learner",
            listOf(learning, entry("bye", "пока")),
            mapOf(learning.id to listOf(state)),
            VocabularyPracticeSettingsRequest(mode = PracticeMode.BALANCED),
            UUID.nameUUIDFromBytes("fallback".toByteArray()),
            now,
        )

        assertFalse(plan.items.any { it.type == PracticeExerciseType.MEANING_CHOICE })
        val learningItems = plan.items.filter { it.entryId == learning.id && it.affectsSchedule }
        assertEquals(listOf(PracticeExerciseType.FLASHCARD, PracticeExerciseType.FORM_INPUT), learningItems.map { it.type })
    }

    @Test
    fun `new words are introduced before group matching and interleaved questions`() {
        val entries = listOf(
            entry("one", "один"),
            entry("two", "два"),
            entry("three", "три"),
            entry("four", "четыре"),
        )
        val plan = planner.planOwner(
            "learner",
            entries,
            states(entries),
            VocabularyPracticeSettingsRequest(mode = PracticeMode.BALANCED, wordLimit = 4),
            UUID.nameUUIDFromBytes("matching".toByteArray()),
            now,
        )

        val introductions = plan.items.takeWhile { it.type == PracticeExerciseType.FLASHCARD }
        assertEquals(plan.selected.map { it.entryId }, introductions.map { it.entryId })
        assertTrue(introductions.all { !it.affectsSchedule && it.content["presentation"] == true })
        val matching = plan.items[introductions.size]
        assertEquals(PracticeExerciseType.MATCHING, matching.type)
        assertFalse(matching.affectsSchedule)
        val left = matching.content["left"] as List<*>
        val right = matching.content["right"] as List<*>
        assertTrue(left.size >= 2)
        val leftIds = left.map { (it as Map<*, *>)["id"].toString() }.toSet()
        val rightIds = right.map { (it as Map<*, *>)["id"].toString() }.toSet()
        assertTrue(leftIds.intersect(rightIds).isEmpty())
        assertFalse(leftIds.all { id -> id.matches(Regex("l\\d+")) })
        assertFalse(rightIds.all { id -> id.matches(Regex("r\\d+")) })
        val submittedOrder = matching.answer.split("|").map { pair -> pair.substringBefore(":") }
        assertEquals(submittedOrder.sorted(), submittedOrder)
        val perWordAfterMatching = plan.items.drop(introductions.size + 1)
        assertEquals(3, perWordAfterMatching.size)
        assertEquals(perWordAfterMatching.mapNotNull { it.entryId }.distinct().size, perWordAfterMatching.size)
        assertTrue(plan.selected.all { it.reason == PracticeSelectionReason.NEW })
    }

    @Test
    fun `recent lesson words are selected before unrelated future review`() {
        val recent = entry("recent", "недавний")
        val unrelated = entry("later", "позже")
        val futureStates = listOf(recent, unrelated).associate { candidate ->
            candidate.id to VocabularySkill.entries.map { skill ->
                VocabularySkillStateEntity(
                    entryId = candidate.id,
                    ownerSubject = candidate.ownerSubject,
                    skill = skill,
                    intervalIndex = 2,
                    successStreak = 3,
                    lastPracticedAt = now.minusSeconds(60),
                    dueAt = now.plusSeconds(172_800),
                )
            }
        }

        val plan = planner.planOwner(
            "learner",
            listOf(unrelated, recent),
            futureStates,
            VocabularyPracticeSettingsRequest(mode = PracticeMode.QUICK, wordLimit = 1),
            UUID.nameUUIDFromBytes("recent".toByteArray()),
            now,
            setOf(recent.id),
        )

        assertEquals(recent.id, plan.selected.single().entryId)
        assertEquals(PracticeSelectionReason.RECENT_LESSON, plan.selected.single().reason)
    }

    @Test
    fun `every due skill gets an exercise that checks it in any mode`() {
        val entries = dictionary()
        val word = entries.first()
        listOf(PracticeMode.QUICK, PracticeMode.BALANCED, PracticeMode.WRITING).forEach { mode ->
            VocabularySkill.entries.forEach { due ->
                val states = mapOf(word.id to practised(word, dueSkill = due))
                val plan = plan(listOf(word) + entries.drop(1), states, VocabularyPracticeSettingsRequest(mode = mode, wordLimit = 1))

                assertEquals(word.id, plan.selected.single().entryId)
                assertTrue(plan.items.any { it.entryId == word.id && it.skill == due && it.affectsSchedule }, "$mode must practise $due")
            }
        }
    }

    @Test
    fun `spelling focus gives a strict exercise for every known word`() {
        val entries = dictionary()
        val states = entries.associate { it.id to practised(it, dueSkill = null) }
        val request = VocabularyPracticeSettingsRequest(
            selection = VocabularySelectionCriteriaRequest(preferredSkills = setOf(VocabularySkill.SPELLING)),
        )

        val plan = plan(entries, states, request)

        assertEquals(entries.size, plan.selected.size)
        assertEquals(entries.map { it.id }.toSet(), plan.items.map { it.entryId }.toSet())
        assertTrue(plan.items.all { it.skill == VocabularySkill.SPELLING && it.type == PracticeExerciseType.FORM_INPUT })
    }

    @Test
    fun `words without content for the requested skill are not selected`() {
        val entries = listOf(entry("cloud", "облако"), entry("storm", "буря"))
        val request = VocabularyPracticeSettingsRequest(
            selection = VocabularySelectionCriteriaRequest(preferredSkills = setOf(VocabularySkill.CONTEXT)),
        )

        val plan = plan(entries, entries.associate { it.id to practised(it, dueSkill = null) }, request)

        assertTrue(plan.selected.isEmpty())
        assertTrue(plan.items.isEmpty())
        assertEquals(setOf("NO_EXERCISE"), plan.exclusions.values.toSet())
    }

    @Test
    fun `meaning options never contain another valid translation or the same word`() {
        val bank = entry("bank", "банк, берег")
        val shore = entry("shore", "берег")
        val otherBank = entry("bank", "скамья").apply { id = UUID.randomUUID() }
        val others = listOf(entry("cat", "кот"), entry("dog", "собака"), entry("sun", "солнце"))
        val entries = listOf(bank, shore, otherBank) + others

        val choice = plan(entries, mapOf(bank.id to practised(bank, VocabularySkill.MEANING)), VocabularyPracticeSettingsRequest(wordLimit = 1))
            .items.single { it.type == PracticeExerciseType.MEANING_CHOICE }

        assertEquals(setOf("банк, берег", "кот", "собака", "солнце"), choice.options.toSet())
    }

    private fun plan(
        entries: List<VocabularyEntryEntity>,
        states: Map<UUID, List<VocabularySkillStateEntity>>,
        request: VocabularyPracticeSettingsRequest,
    ) = planner.planOwner("learner", entries, states, request, UUID.nameUUIDFromBytes("plan".toByteArray()), now)

    private fun dictionary() = listOf("apple" to "яблоко", "bread" to "хлеб", "water" to "вода", "milk" to "молоко", "salt" to "соль")
        .map { (source, translation) -> entry(source, translation).apply { example = "I like $source." } }

    /** All skills are well known; only [dueSkill] waits for a review. */
    private fun practised(entry: VocabularyEntryEntity, dueSkill: VocabularySkill?) = VocabularySkill.entries.map { skill ->
        VocabularySkillStateEntity(
            entryId = entry.id,
            ownerSubject = entry.ownerSubject,
            skill = skill,
            intervalIndex = 2,
            successStreak = 3,
            lastPracticedAt = now.minusSeconds(864_000),
            dueAt = if (skill == dueSkill) now.minusSeconds(60) else now.plusSeconds(864_000),
        )
    }

    private fun entry(source: String, translation: String) = VocabularyEntryEntity(
        id = UUID.nameUUIDFromBytes(source.toByteArray()),
        ownerSubject = "learner",
        sourceText = source,
        normalizedSource = source,
        translation = translation,
        createdBySubject = "teacher",
        createdAt = now.minusSeconds(3600),
        updatedAt = now,
    )

    private fun states(entries: List<VocabularyEntryEntity>) = entries.associate { entry ->
        entry.id to VocabularySkill.entries.map { skill ->
            VocabularySkillStateEntity(
                entryId = entry.id,
                ownerSubject = entry.ownerSubject,
                skill = skill,
                dueAt = entry.createdAt,
                createdAt = entry.createdAt,
                updatedAt = entry.updatedAt,
            )
        }
    }
}
