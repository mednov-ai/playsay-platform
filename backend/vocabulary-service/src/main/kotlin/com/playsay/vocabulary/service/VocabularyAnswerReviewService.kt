package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.VocabularyAnswerVerdict
import com.playsay.vocabulary.dto.VocabularyAttemptRequest
import com.playsay.vocabulary.dto.VocabularyAttemptResponse
import com.playsay.vocabulary.dto.VocabularyPracticeRevealResponse
import com.playsay.vocabulary.dto.VocabularyPracticeSessionSummaryResponse
import com.playsay.vocabulary.entity.VocabularyPracticeAttemptEntity
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import org.springframework.stereotype.Service

/** Grades an answer and explains the result to the learner. */
@Service
class VocabularyAnswerReviewService(
    private val grading: VocabularySessionGradingService,
    private val words: VocabularyPracticeWordService,
) {
    fun grade(item: VocabularyPracticeItemEntity, request: VocabularyAttemptRequest) = grading.grade(item, request)

    fun evaluatorVersion(item: VocabularyPracticeItemEntity) = grading.evaluatorVersion(item)

    fun reveal(item: VocabularyPracticeItemEntity) = VocabularyPracticeRevealResponse(item.id, item.answer, words.word(item))

    fun response(
        item: VocabularyPracticeItemEntity,
        attempt: VocabularyPracticeAttemptEntity,
        session: VocabularyPracticeSessionSummaryResponse,
    ) = VocabularyAttemptResponse(
        attemptId = attempt.id,
        rating = attempt.rating,
        correct = attempt.correct,
        expectedAnswer = item.answer,
        session = session,
        verdict = if (attempt.correct) grading.verdict(item, attempt.answerText) else VocabularyAnswerVerdict.INCORRECT,
        submittedAnswer = attempt.answerText,
        word = words.word(item),
        incorrectPairIds = if (item.exerciseType == PracticeExerciseType.MATCHING) mismatchedPairIds(item.answer, attempt.answerText) else emptyList(),
    )
}
