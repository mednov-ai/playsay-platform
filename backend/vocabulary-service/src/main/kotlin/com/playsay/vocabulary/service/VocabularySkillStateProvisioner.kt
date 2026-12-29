package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import com.playsay.vocabulary.repo.VocabularySkillStateRepo
import com.playsay.vocabulary.util.hasExactVocabularyContext
import java.time.Instant
import org.springframework.stereotype.Component

/** Keeps one skill state per entry and skill, with context availability following the current example. */
@Component
class VocabularySkillStateProvisioner(private val skillStates: VocabularySkillStateRepo) {
    fun ensureStates(ownerEntries: List<VocabularyEntryEntity>): List<VocabularySkillStateEntity> {
        if (ownerEntries.isEmpty()) return emptyList()
        val entriesById = ownerEntries.associateBy(VocabularyEntryEntity::id)
        val existing = skillStates.findAllByEntryIdIn(entriesById.keys)
        val changed = existing.filter { state ->
            val available = entriesById[state.entryId]?.let { isAvailable(it, state.skill) } ?: state.skillAvailable
            (available != state.skillAvailable).also { state.skillAvailable = available }
        }
        if (changed.isNotEmpty()) skillStates.saveAll(changed)
        val existingKeys = existing.mapTo(mutableSetOf()) { it.entryId to it.skill }
        val missing = ownerEntries.flatMap { entry ->
            VocabularySkill.entries.filterNot { (entry.id to it) in existingKeys }.map { skill -> newState(entry, skill) }
        }
        return existing + insertMissing(missing)
    }

    /** Another request may be adding the same states, so both insert in one order and read back what was stored. */
    private fun insertMissing(missing: List<VocabularySkillStateEntity>): List<VocabularySkillStateEntity> {
        if (missing.isEmpty()) return emptyList()
        missing.sortedWith(compareBy({ it.entryId }, { it.skill })).forEach(skillStates::insertIfAbsent)
        val missingKeys = missing.mapTo(mutableSetOf()) { it.entryId to it.skill }
        return skillStates.findAllByEntryIdIn(missing.mapTo(mutableSetOf()) { it.entryId })
            .filter { (it.entryId to it.skill) in missingKeys }
    }

    private fun newState(entry: VocabularyEntryEntity, skill: VocabularySkill): VocabularySkillStateEntity {
        val now = Instant.now()
        return VocabularySkillStateEntity(
            entryId = entry.id,
            ownerSubject = entry.ownerSubject,
            skill = skill,
            dueAt = entry.createdAt,
            skillAvailable = isAvailable(entry, skill),
            createdAt = now,
            updatedAt = now,
        )
    }

    private fun isAvailable(entry: VocabularyEntryEntity, skill: VocabularySkill) =
        skill != VocabularySkill.CONTEXT || hasExactVocabularyContext(entry)
}
