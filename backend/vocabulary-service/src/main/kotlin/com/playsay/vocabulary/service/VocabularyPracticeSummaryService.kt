package com.playsay.vocabulary.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.vocabulary.dto.SessionStatus
import com.playsay.vocabulary.dto.VocabularyPracticeSummaryResponse
import com.playsay.vocabulary.dto.VocabularyPracticeSummaryWordResponse
import com.playsay.vocabulary.entity.VocabularyPracticeAttemptEntity
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import com.playsay.vocabulary.mapper.VocabularyPracticeResponseMapper
import com.playsay.vocabulary.repo.VocabularyKeyResultRepo
import com.playsay.vocabulary.repo.VocabularyPracticeAttemptRepo
import com.playsay.vocabulary.repo.VocabularyPracticeItemRepo
import com.playsay.vocabulary.repo.VocabularySkillStateRepo
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException

@Service
class VocabularyPracticeSummaryService(
    private val queryService: VocabularyPracticeQueryService,
    private val items: VocabularyPracticeItemRepo,
    private val attempts: VocabularyPracticeAttemptRepo,
    private val keyResults: VocabularyKeyResultRepo,
    private val skillStates: VocabularySkillStateRepo,
    private val responseMapper: VocabularyPracticeResponseMapper,
    private val objectMapper: ObjectMapper,
) {
    /** Access is checked by the session query; an unfinished session would reveal pending answers. */
    fun summary(actorSubject: String, sessionId: UUID): VocabularyPracticeSummaryResponse {
        val session = queryService.session(actorSubject, sessionId)
        if (session.status !in setOf(SessionStatus.COMPLETED, SessionStatus.CANCELLED)) {
            throw ResponseStatusException(HttpStatus.CONFLICT, "Vocabulary practice is not complete.")
        }
        val sessionItems = items.findAllBySessionIdOrderByPositionAsc(sessionId)
        val sessionAttempts = attempts.findAllBySessionIdOrderByCreatedAtAsc(sessionId)
        val difficult = difficultEntryIds(sessionId, sessionItems, sessionAttempts)
        val attemptedItemIds = sessionAttempts.mapTo(mutableSetOf(), VocabularyPracticeAttemptEntity::itemId)
        val words = sessionItems
            .filter { it.entryId != null && (it.completedAt != null || it.id in attemptedItemIds) }
            .distinctBy(VocabularyPracticeItemEntity::entryId)
            .mapNotNull { item ->
                val snapshot = responseMapper.snapshot(item)
                snapshot["sourceText"]?.let { source ->
                    VocabularyPracticeSummaryWordResponse(item.entryId!!, source, snapshot["translation"], item.entryId in difficult)
                }
            }
        return VocabularyPracticeSummaryResponse(
            sessionId = sessionId,
            correctCount = session.correctCount,
            attemptCount = session.attemptCount,
            accuracy = session.accuracy,
            nextReviewAt = nextReviewAt(words.map(VocabularyPracticeSummaryWordResponse::entryId)),
            words = words,
        )
    }

    private fun difficultEntryIds(
        sessionId: UUID,
        sessionItems: List<VocabularyPracticeItemEntity>,
        sessionAttempts: List<VocabularyPracticeAttemptEntity>,
    ): Set<UUID> {
        val itemsById = sessionItems.associateBy(VocabularyPracticeItemEntity::id)
        val failed = sessionAttempts.filterNot(VocabularyPracticeAttemptEntity::correct).flatMap { attempt ->
            val item = itemsById[attempt.itemId] ?: return@flatMap emptyList()
            item.entryId?.let(::listOf) ?: mismatchedEntries(item, attempt)
        }
        val mistyped = keyResults.findAllBySessionIdOrderByPositionAsc(sessionId).filter { it.errors > 0 }
            .flatMap { objectMapper.readValue(it.sourceEntryIdsJson, Array<UUID>::class.java).toList() }
        return (failed + mistyped).toSet()
    }

    private fun mismatchedEntries(item: VocabularyPracticeItemEntity, attempt: VocabularyPracticeAttemptEntity): List<UUID> {
        val entryByCard = responseMapper.snapshot(item)
        return mismatchedPairIds(item.answer, attempt.answerText)
            .mapNotNull { cardId -> entryByCard[cardId]?.let(UUID::fromString) }
    }

    private fun nextReviewAt(entryIds: List<UUID>) = if (entryIds.isEmpty()) null else {
        skillStates.findAllByEntryIdIn(entryIds)
            .filter { it.skillAvailable && it.lastPracticedAt != null }
            .minOfOrNull { it.dueAt }
    }
}

/** Left card ids whose submitted partner differs from the expected one. */
internal fun mismatchedPairIds(expected: String, submitted: String?): List<String> {
    val submittedPairs = submitted.orEmpty().split('|').toSet()
    return expected.split('|').filterNot(submittedPairs::contains).map { it.substringBefore(':') }
}
