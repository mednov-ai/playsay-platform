package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.EntryStatus
import com.playsay.vocabulary.dto.LearningStage
import com.playsay.vocabulary.dto.VocabularyDashboardResponse
import com.playsay.vocabulary.dto.VocabularyLearnerSummaryResponse
import com.playsay.vocabulary.dto.VocabularyPracticeSettingsRequest
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import com.playsay.vocabulary.mapper.toResponse
import com.playsay.vocabulary.mapper.VocabularyPracticeResponseMapper
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import com.playsay.vocabulary.repo.VocabularySkillStateRepo
import com.playsay.vocabulary.repo.VocabularyUserRepo
import com.playsay.vocabulary.util.cleanVocabularySubject
import java.time.Instant
import java.util.Locale
import java.util.UUID
import org.springframework.stereotype.Service

/** The learner's dictionary with its review state: counters, word lists and today's selection. */
@Service
class VocabularyDictionaryQueryService(
    private val entries: VocabularyEntryRepo,
    private val users: VocabularyUserRepo,
    private val access: VocabularyAccessService,
    private val skillStates: VocabularySkillStateRepo,
    private val responseMapper: VocabularyPracticeResponseMapper,
    private val stateProvisioner: VocabularySkillStateProvisioner,
) {
    fun dashboard(
        actorSubject: String,
        ownerSubject: String?,
        lessonId: UUID?,
        query: String?,
    ): VocabularyDashboardResponse {
        val owner = access.requireOwnerAccess(actorSubject, cleanVocabularySubject(ownerSubject) ?: actorSubject, lessonId)
        val activeEntries = entries.findAllByOwnerSubjectAndStatusOrderByUpdatedAtDesc(owner, EntryStatus.ACTIVE)
        val statesByEntry = ensureStates(activeEntries).groupBy(VocabularySkillStateEntity::entryId)
        return dashboardResponse(owner, activeEntries, statesByEntry, query)
    }

    fun learners(actorSubject: String, query: String?): List<VocabularyLearnerSummaryResponse> {
        val normalizedQuery = query?.trim()?.lowercase(Locale.ROOT).orEmpty()
        val manageable = access.manageableLearners(actorSubject)
            .filter { learner ->
                normalizedQuery.isEmpty() ||
                    responseMapper.displayLabel(learner).lowercase(Locale.ROOT).contains(normalizedQuery) ||
                    learner.username?.lowercase(Locale.ROOT)?.contains(normalizedQuery) == true
            }
        if (manageable.isEmpty()) return emptyList()
        val ownerEntries = entries.findAllByOwnerSubjectInAndStatus(
            manageable.map { it.keycloakSubject },
            EntryStatus.ACTIVE,
        )
        val statesByEntry = skillStates.findAllByEntryIdIn(ownerEntries.map { it.id })
            .groupBy(VocabularySkillStateEntity::entryId)
        val entriesByOwner = ownerEntries.groupBy(VocabularyEntryEntity::ownerSubject)
        return manageable.map { learner ->
            val dashboard = dashboardResponse(
                learner.keycloakSubject,
                entriesByOwner[learner.keycloakSubject].orEmpty(),
                statesByEntry,
                null,
            )
            VocabularyLearnerSummaryResponse(
                ownerSubject = dashboard.ownerSubject,
                ownerName = dashboard.ownerName ?: responseMapper.displayLabel(learner),
                ownerUsername = learner.username,
                totalCount = dashboard.totalCount,
                dueCount = dashboard.dueCount,
                newCount = dashboard.newCount,
                learningCount = dashboard.learningCount,
                masteredCount = dashboard.masteredCount,
                needsTranslationCount = dashboard.needsTranslationCount,
                difficultCount = dashboard.difficultCount,
                lastPracticedAt = dashboard.lastPracticedAt,
            )
        }
    }

    fun legacyPractice(actorSubject: String, limit: Int) =
        entries.findAllByOwnerSubjectAndStatusOrderByUpdatedAtDesc(actorSubject, EntryStatus.ACTIVE).let { ownerEntries ->
            selectEntries(
                ownerEntries,
                ensureStates(ownerEntries).groupBy(VocabularySkillStateEntity::entryId),
                VocabularyPracticeSettingsRequest(wordLimit = limit.coerceIn(1, 100)),
            ).map { it.toResponse() }
        }

    fun ensureStates(ownerEntries: List<VocabularyEntryEntity>): List<VocabularySkillStateEntity> =
        stateProvisioner.ensureStates(ownerEntries)

    fun selectEntries(
        ownerEntries: List<VocabularyEntryEntity>,
        statesByEntry: Map<UUID, List<VocabularySkillStateEntity>>,
        request: VocabularyPracticeSettingsRequest,
    ): List<VocabularyEntryEntity> {
        val eligible = ownerEntries.filter { entry ->
            entry.status == EntryStatus.ACTIVE && !entry.practicePaused && !entry.translation.isNullOrBlank()
        }
        val byId = eligible.associateBy(VocabularyEntryEntity::id)
        return selectPracticeEntryIds(
            candidates = eligible.map { entry ->
                VocabularySelectionCandidate(
                    id = entry.id,
                    dueAt = vocabularyEntryDueAt(entry, statesByEntry[entry.id].orEmpty()),
                    stage = aggregateVocabularyStage(statesByEntry[entry.id].orEmpty()),
                    updatedAt = entry.updatedAt,
                )
            },
            wordLimit = request.wordLimit,
            pinnedEntryIds = request.pinnedEntryIds,
            excludedEntryIds = request.excludedEntryIds,
            now = Instant.now(),
        ).mapNotNull(byId::get)
    }

    private fun dashboardResponse(
        owner: String,
        ownerEntries: List<VocabularyEntryEntity>,
        statesByEntry: Map<UUID, List<VocabularySkillStateEntity>>,
        query: String?,
    ): VocabularyDashboardResponse {
        val now = Instant.now()
        val normalizedQuery = query?.trim()?.lowercase(Locale.ROOT).orEmpty()
        val learningEntries = ownerEntries.asSequence()
            .filter { entry ->
                normalizedQuery.isEmpty() ||
                    entry.sourceText.lowercase(Locale.ROOT).contains(normalizedQuery) ||
                    entry.translation?.lowercase(Locale.ROOT)?.contains(normalizedQuery) == true
            }
            .map { entry ->
                val entryStates = statesByEntry[entry.id].orEmpty()
                val dueAt = vocabularyEntryDueAt(entry, entryStates)
                responseMapper.learningEntry(
                    entry = entry,
                    states = entryStates,
                    stage = aggregateVocabularyStage(entryStates),
                    dueAt = dueAt,
                    due = isVocabularyEntryDue(entryStates, now),
                )
            }
            .toList()
        val allStages = ownerEntries.associate { entry ->
            entry.id to aggregateVocabularyStage(statesByEntry[entry.id].orEmpty())
        }
        return VocabularyDashboardResponse(
            ownerSubject = owner,
            ownerName = users.findByKeycloakSubject(owner)?.let(responseMapper::displayLabel),
            totalCount = ownerEntries.size,
            dueCount = ownerEntries.count { entry ->
                !entry.practicePaused && !entry.translation.isNullOrBlank() &&
                    isVocabularyEntryDue(statesByEntry[entry.id].orEmpty(), now)
            },
            newCount = ownerEntries.count { entry ->
                !entry.practicePaused && !entry.translation.isNullOrBlank() && allStages[entry.id] == LearningStage.NEW
            },
            learningCount = allStages.values.count { it in setOf(LearningStage.NEW, LearningStage.LEARNING, LearningStage.REVIEW) },
            masteredCount = allStages.values.count { it == LearningStage.MASTERED },
            needsTranslationCount = ownerEntries.count { it.translation.isNullOrBlank() },
            difficultCount = statesByEntry.values.count { entryStates ->
                entryStates.any { it.difficultyScore.toDouble() >= 0.55 || it.reviewReason == "DIFFICULT" || it.reviewReason == "LAPSED" }
            },
            lastPracticedAt = statesByEntry.values.flatten()
                .mapNotNull(VocabularySkillStateEntity::lastPracticedAt)
                .maxOrNull(),
            entries = learningEntries,
        )
    }
}
