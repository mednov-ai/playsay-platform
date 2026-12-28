package com.playsay.vocabulary.service

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.PracticeRating
import com.playsay.vocabulary.dto.VocabularyAnswerVerdict
import com.playsay.vocabulary.dto.VocabularyAttemptRequest
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import com.playsay.vocabulary.entity.isPresentation
import com.playsay.vocabulary.util.isSingleTypo
import com.playsay.vocabulary.util.normalizeVocabularyAnswer
import com.playsay.vocabulary.util.normalizeVocabularyMeaning
import com.playsay.vocabulary.util.typedAnswerCore
import org.springframework.stereotype.Service

@Service
class VocabularySessionGradingService(
    private val objectMapper: ObjectMapper,
    policies: List<VocabularyAnswerEvaluationPolicy> = listOf(
        LegacyVocabularyAnswerEvaluationPolicy(),
        DeterministicVocabularyAnswerEvaluationPolicy(),
    ),
) {
    private val policiesByVersion = policies.associateBy(VocabularyAnswerEvaluationPolicy::version)

    fun grade(
        item: VocabularyPracticeItemEntity,
        request: VocabularyAttemptRequest,
    ): VocabularyGradingDecision {
        if (item.isPresentation) return VocabularyGradingDecision(VocabularyAnswerVerdict.CORRECT, PracticeRating.GOOD)
        val verdict = verdict(item, request.answer)
        val rating = when {
            verdict == VocabularyAnswerVerdict.INCORRECT -> PracticeRating.AGAIN
            verdict == VocabularyAnswerVerdict.ALMOST || request.hintsUsed > 0 -> PracticeRating.HARD
            else -> request.rating ?: PracticeRating.GOOD
        }
        return VocabularyGradingDecision(verdict, rating)
    }

    /** Depends only on the frozen item and the answer, so a replayed attempt gets the same verdict. */
    fun verdict(item: VocabularyPracticeItemEntity, answer: String?): VocabularyAnswerVerdict {
        if (item.exerciseType in selfRatedExercises) return VocabularyAnswerVerdict.CORRECT
        val accepted = acceptedAnswers(item).ifEmpty { listOf(item.answer) }
        val evaluator = policiesByVersion[if (item.schemaVersion >= 2) "deterministic-v2" else "legacy-v1"]
            ?: error("Vocabulary answer evaluator is not configured")
        return when {
            evaluator.matches(item.skill, answer, accepted) -> VocabularyAnswerVerdict.CORRECT
            allowsMinorInaccuracy(item) -> tolerantVerdict(item, typedAnswerCore(answer), accepted.map(::typedAnswerCore))
            else -> VocabularyAnswerVerdict.INCORRECT
        }
    }

    fun evaluatorVersion(item: VocabularyPracticeItemEntity): String =
        if (item.schemaVersion >= TOLERANT_ITEM_SCHEMA) "deterministic-v3" else "deterministic-v2"

    private fun allowsMinorInaccuracy(item: VocabularyPracticeItemEntity) =
        item.schemaVersion >= TOLERANT_ITEM_SCHEMA &&
            item.exerciseType == PracticeExerciseType.FORM_INPUT &&
            item.skill == VocabularySkill.FORM

    private fun tolerantVerdict(item: VocabularyPracticeItemEntity, typed: String, accepted: List<String>): VocabularyAnswerVerdict = when {
        typed.isEmpty() -> VocabularyAnswerVerdict.INCORRECT
        typed in accepted -> VocabularyAnswerVerdict.CORRECT
        typed in lookAlikeWords(item) -> VocabularyAnswerVerdict.INCORRECT
        accepted.any { isSingleTypo(typed, it) } -> VocabularyAnswerVerdict.ALMOST
        else -> VocabularyAnswerVerdict.INCORRECT
    }

    private fun lookAlikeWords(item: VocabularyPracticeItemEntity): List<String> = runCatching {
        objectMapper.readValue(item.snapshotJson, object : TypeReference<Map<String, String?>>() {})
    }.getOrDefault(emptyMap())[VocabularyExerciseFactory.LOOK_ALIKE_WORDS].orEmpty().lines()

    private fun acceptedAnswers(item: VocabularyPracticeItemEntity): List<String> = if (item.schemaVersion < 2) emptyList() else {
        runCatching {
            objectMapper.readValue(item.acceptedAnswersJson, object : TypeReference<List<String>>() {})
        }.getOrDefault(emptyList())
    }
}

/** Items created from this schema on accept a missing article and report a single typo as almost correct. */
internal const val TOLERANT_ITEM_SCHEMA = 3

interface VocabularyAnswerEvaluationPolicy {
    val version: String
    fun matches(skill: VocabularySkill, answer: String?, acceptedAnswers: List<String>): Boolean
}

@Service
class LegacyVocabularyAnswerEvaluationPolicy : VocabularyAnswerEvaluationPolicy {
    override val version = "legacy-v1"
    override fun matches(skill: VocabularySkill, answer: String?, acceptedAnswers: List<String>): Boolean {
        val normalized = normalizeVocabularyMeaning(answer)
        return acceptedAnswers.any { normalizeVocabularyMeaning(it) == normalized }
    }
}

@Service
class DeterministicVocabularyAnswerEvaluationPolicy : VocabularyAnswerEvaluationPolicy {
    override val version = "deterministic-v2"

    override fun matches(skill: VocabularySkill, answer: String?, acceptedAnswers: List<String>): Boolean {
        val normalize = when (skill) {
            VocabularySkill.FORM, VocabularySkill.SPELLING -> ::normalizeVocabularyAnswer
            VocabularySkill.MEANING, VocabularySkill.CONTEXT -> ::normalizeVocabularyMeaning
        }
        val normalized = normalize(answer)
        return normalized.isNotEmpty() && acceptedAnswers.any { normalize(it) == normalized }
    }
}

data class VocabularyGradingDecision(
    val verdict: VocabularyAnswerVerdict,
    val rating: PracticeRating,
) {
    val correct: Boolean get() = rating != PracticeRating.AGAIN
}

private val selfRatedExercises = setOf(PracticeExerciseType.FLASHCARD)
