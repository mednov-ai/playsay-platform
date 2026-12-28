package com.playsay.vocabulary.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.vocabulary.dto.LearningStage
import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.SessionStatus
import com.playsay.vocabulary.dto.VocabularyCompletionThresholdsRequest
import com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy
import com.playsay.vocabulary.entity.VocabularyPracticeAttemptEntity
import com.playsay.vocabulary.entity.VocabularyPracticeEntity
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import com.playsay.vocabulary.entity.VocabularyPracticeSessionEntity
import com.playsay.vocabulary.entity.VocabularyKeyResultEntity
import com.playsay.vocabulary.entity.isPresentation
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import java.util.UUID
import org.springframework.stereotype.Component

data class VocabularyHomeworkProgressEvaluation(
    val state: String,
    val completionRatio: Double?,
    val accuracy: Double?,
    val difficultWordCount: Int,
    val distinctGradedPrompts: Int,
    val distinctEntries: Int,
    val hintsUsed: Int,
    val activeDurationMs: Long,
    val masteryRatio: Double?,
    val completionPolicy: VocabularyHomeworkCompletionPolicy,
    val completionPolicyVersion: String,
)

@Component
class VocabularyHomeworkCompletionEvaluator(private val objectMapper: ObjectMapper) {
    fun evaluate(
        practice: VocabularyPracticeEntity,
        session: VocabularyPracticeSessionEntity,
        items: List<VocabularyPracticeItemEntity>,
        attempts: List<VocabularyPracticeAttemptEntity>,
        skillStates: List<VocabularySkillStateEntity>,
        keyResults: List<VocabularyKeyResultEntity> = emptyList(),
    ): VocabularyHomeworkProgressEvaluation {
        val thresholds = runCatching {
            objectMapper.readValue(practice.completionThresholdsJson, VocabularyCompletionThresholdsRequest::class.java)
        }.getOrDefault(VocabularyCompletionThresholdsRequest(policyVersion = practice.completionPolicyVersion))
        val itemsById = items.associateBy(VocabularyPracticeItemEntity::id)
        val answers = attempts.filterNot { itemsById[it.itemId]?.isPresentation == true }
        val gradedAttempts = attempts.filter { attempt -> itemsById[attempt.itemId]?.exerciseType != PracticeExerciseType.FLASHCARD }
        val distinctPromptIds = gradedAttempts.map(VocabularyPracticeAttemptEntity::itemId).toSet()
        val keyPromptIds = keyResults.map(VocabularyKeyResultEntity::targetId).toSet()
        val distinctEntryIds = (
            distinctPromptIds.mapNotNull { itemId -> itemsById[itemId]?.entryId } +
                keyResults.flatMap { result -> runCatching { objectMapper.readValue(result.sourceEntryIdsJson, Array<UUID>::class.java).toList() }.getOrDefault(emptyList()) }
            ).toSet()
        val distinctPromptCount = distinctPromptIds.size + keyPromptIds.size
        val gradedItems = items.filter { it.exerciseType != PracticeExerciseType.FLASHCARD }
            .ifEmpty { items }
        val potentialEntryCount = gradedItems.mapNotNull(VocabularyPracticeItemEntity::entryId).toSet().size
        val shortSnapshot = gradedItems.size < thresholds.distinctGradedPrompts || potentialEntryCount < thresholds.distinctEntries
        val allSnapshotPromptsCompleted = gradedItems.isNotEmpty() && gradedItems.all { it.completedAt != null }
        val meaningfulActivity = if (shortSnapshot) {
            allSnapshotPromptsCompleted
        } else {
            distinctPromptCount >= thresholds.distinctGradedPrompts && distinctEntryIds.size >= thresholds.distinctEntries
        }
        val masteryRatio = if (practice.completionPolicyVersion == HOMEWORK_POLICY_VERSION) {
            learnedWordRatio(items, answers, keyResults)
        } else {
            longTermMasteryRatio(items, skillStates)
        }
        val policyCompleted = when (practice.completionPolicy) {
            VocabularyHomeworkCompletionPolicy.MEANINGFUL_ACTIVITY -> meaningfulActivity
            VocabularyHomeworkCompletionPolicy.COMPLETE_SESSION -> session.status == SessionStatus.COMPLETED
            VocabularyHomeworkCompletionPolicy.MASTERY_TARGET -> masteryRatio != null && masteryRatio * 100 >= thresholds.masteryPercent
            VocabularyHomeworkCompletionPolicy.TEACHER_REVIEW -> false
        }
        val state = when {
            session.status == SessionStatus.CANCELLED -> "FAILED"
            practice.completionPolicy == VocabularyHomeworkCompletionPolicy.TEACHER_REVIEW && session.status == SessionStatus.COMPLETED -> "AWAITING_REVIEW"
            policyCompleted -> "COMPLETED"
            session.status == SessionStatus.NOT_STARTED -> "NOT_STARTED"
            else -> "IN_PROGRESS"
        }
        return VocabularyHomeworkProgressEvaluation(
            state = state,
            completionRatio = items.takeIf { it.isNotEmpty() }?.let { rows -> rows.count { it.completedAt != null }.toDouble() / rows.size },
            accuracy = (answers.size + keyResults.size).takeIf { it > 0 }?.let { total ->
                (answers.count(VocabularyPracticeAttemptEntity::correct) + keyResults.count { it.errors == 0 }).toDouble() / total
            },
            difficultWordCount = maxOf(items.count { it.attemptCount > 1 }, keyResults.count { it.errors > 0 }),
            distinctGradedPrompts = distinctPromptCount,
            distinctEntries = distinctEntryIds.size,
            hintsUsed = attempts.sumOf(VocabularyPracticeAttemptEntity::hintsUsed),
            activeDurationMs = attempts.sumOf(VocabularyPracticeAttemptEntity::durationMs) + keyResults.sumOf(VocabularyKeyResultEntity::durationMs),
            masteryRatio = masteryRatio,
            completionPolicy = practice.completionPolicy,
            completionPolicyVersion = practice.completionPolicyVersion,
        )
    }

    /** Share of words whose every exercise in this homework ended with a correct, unaided answer. */
    private fun learnedWordRatio(
        items: List<VocabularyPracticeItemEntity>,
        answers: List<VocabularyPracticeAttemptEntity>,
        keyResults: List<VocabularyKeyResultEntity>,
    ): Double? {
        val lastAnswers = answers.associateBy(VocabularyPracticeAttemptEntity::itemId)
        val mistypedItemIds = keyResults.filter { it.errors > 0 }.flatMap(::sourceItemIds).toSet()
        val typedItemIds = keyResults.flatMap(::sourceItemIds).toSet() - mistypedItemIds
        val words = items.filter { it.entryId != null && !it.isPresentation }.groupBy(VocabularyPracticeItemEntity::entryId)
        if (words.isEmpty()) return null
        val learned = words.values.count { exercises ->
            exercises.all { item ->
                lastAnswers[item.id]?.let { it.correct && it.hintsUsed == 0 } ?: (item.completedAt != null && item.id in typedItemIds)
            }
        }
        return learned.toDouble() / words.size
    }

    private fun longTermMasteryRatio(
        items: List<VocabularyPracticeItemEntity>,
        skillStates: List<VocabularySkillStateEntity>,
    ): Double? {
        val entryIds = items.mapNotNull(VocabularyPracticeItemEntity::entryId).toSet()
        val available = skillStates.filter { it.entryId in entryIds && it.skillAvailable }
        return if (available.isEmpty()) null else available.count { it.stage == LearningStage.MASTERED }.toDouble() / available.size
    }

    private fun sourceItemIds(result: VocabularyKeyResultEntity): List<UUID> =
        runCatching { objectMapper.readValue(result.sourceItemIdsJson, Array<UUID>::class.java).toList() }.getOrDefault(emptyList())
}

internal const val HOMEWORK_POLICY_VERSION = "vocabulary-homework-v2"

/** New homework always gets the current rules; clients keep sending the version they were built with. */
internal fun VocabularyCompletionThresholdsRequest.withCurrentPolicy() = copy(policyVersion = HOMEWORK_POLICY_VERSION)
