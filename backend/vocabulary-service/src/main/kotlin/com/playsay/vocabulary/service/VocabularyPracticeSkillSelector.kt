package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.PracticeMode
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import java.time.Instant

/**
 * Decides which skills of one word are practised now: everything that is due comes first, then at most
 * one skill the learner has not met yet. The due date and the exercises therefore never disagree.
 */
internal class VocabularyPracticeSkillSelector(
    private val available: Set<VocabularySkill>,
    states: List<VocabularySkillStateEntity>,
    private val mode: PracticeMode,
    private val focus: Set<VocabularySkill>,
    private val now: Instant,
) {
    private val states = states.filter { it.skill in available }
    private val introduced = this.states.filter { it.lastPracticedAt != null }.associateBy(VocabularySkillStateEntity::skill)
    private val dueBudget = if (mode == PracticeMode.QUICK) 1 else 2

    fun select(): List<VocabularySkill> {
        val selected = when {
            introduced.isEmpty() -> newWordSkills()
            focus.isNotEmpty() -> weakest(focus)
            else -> reviewSkills()
        }
        return selected.sorted()
    }

    private fun newWordSkills(): List<VocabularySkill> {
        val requested = when {
            focus.isNotEmpty() -> focus.filter(available::contains).sorted().take(2)
            mode == PracticeMode.WRITING -> listOf(VocabularySkill.FORM)
            else -> emptyList()
        }
        return (listOf(VocabularySkill.MEANING) + requested).distinct()
    }

    private fun reviewSkills(): List<VocabularySkill> {
        val due = dueVocabularySkills(states, now).take(dueBudget)
        val selected = if (due.size < 2) (due + listOfNotNull(nextSkill())).distinct() else due
        return when {
            mode == PracticeMode.WRITING && selected.none(writingSkills::contains) -> selected + weakest(writingSkills).take(1)
            selected.isEmpty() -> weakest(introduced.keys)
            else -> selected
        }
    }

    /** The first skill the learner has not met, provided every easier one was answered successfully. */
    private fun nextSkill(): VocabularySkill? {
        val ladder = if (mode == PracticeMode.WRITING) writingLadder else defaultLadder
        val candidate = ladder.firstOrNull { it in available && !isSuccessful(it) }
        return candidate?.takeIf { it !in introduced }
    }

    private fun isSuccessful(skill: VocabularySkill) = introduced[skill]?.let { it.successStreak > 0 } == true

    private fun weakest(skills: Set<VocabularySkill>): List<VocabularySkill> {
        val due = dueVocabularySkills(states, now, skills)
        val rest = skills.filter { it in available && it !in due }
            .sortedWith(compareBy({ introduced[it]?.intervalIndex ?: -1 }, { it }))
        return (due + rest).take(dueBudget)
    }

    private companion object {
        val defaultLadder = listOf(VocabularySkill.MEANING, VocabularySkill.FORM, VocabularySkill.CONTEXT)
        val writingLadder = listOf(VocabularySkill.MEANING, VocabularySkill.FORM, VocabularySkill.SPELLING, VocabularySkill.CONTEXT)
        val writingSkills = setOf(VocabularySkill.FORM, VocabularySkill.SPELLING)
    }
}
