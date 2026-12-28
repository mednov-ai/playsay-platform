package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.PracticeStatus
import com.playsay.vocabulary.dto.SessionStatus
import com.playsay.vocabulary.dto.VocabularyHomeworkPreparationResponse
import com.playsay.vocabulary.dto.VocabularyPracticeResponse
import com.playsay.vocabulary.dto.VocabularyPracticeSessionSummaryResponse
import com.playsay.vocabulary.entity.VocabularyPracticeEntity
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import com.playsay.vocabulary.entity.VocabularyPracticeSessionEntity
import com.playsay.vocabulary.entity.isPresentation
import com.playsay.vocabulary.mapper.VocabularyPracticeResponseMapper
import com.playsay.vocabulary.repo.VocabularyPracticeItemRepo
import com.playsay.vocabulary.repo.VocabularyPracticeRepo
import com.playsay.vocabulary.repo.VocabularyPracticeSessionRepo
import com.playsay.vocabulary.repo.VocabularyUserRepo
import com.playsay.vocabulary.util.cleanVocabularySubject
import java.util.UUID
import org.springframework.data.domain.PageRequest
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException

@Service
class VocabularyPracticeQueryService(
    private val users: VocabularyUserRepo,
    private val access: VocabularyAccessService,
    private val practices: VocabularyPracticeRepo,
    private val sessions: VocabularyPracticeSessionRepo,
    private val items: VocabularyPracticeItemRepo,
    private val responseMapper: VocabularyPracticeResponseMapper,
    private val words: VocabularyPracticeWordService,
) {
    fun activeForLesson(actorSubject: String, lessonId: UUID): VocabularyPracticeResponse? {
        val practice = practices.findFirstByLessonIdAndStatusInOrderByUpdatedAtDesc(lessonId, queryActivePracticeStatuses)
            ?: return null
        requirePracticeAccess(actorSubject, practice)
        return responseForActor(actorSubject, practice, practiceResponse(practice))
    }

    fun requirePracticeSubscription(actorSubject: String, practiceId: UUID): VocabularyPracticeResponse {
        val practice = practices.findById(practiceId).orElseThrow { ResponseStatusException(HttpStatus.NOT_FOUND) }
        requirePracticeAccess(actorSubject, practice)
        return responseForActor(actorSubject, practice, practiceResponse(practice))
    }

    fun session(actorSubject: String, sessionId: UUID): VocabularyPracticeSessionSummaryResponse {
        val session = sessionEntity(sessionId)
        requireSessionAccess(actorSubject, session)
        return sessionResponse(session)
    }

    fun history(
        actorSubject: String,
        ownerSubject: String?,
        lessonId: UUID?,
        page: Int,
        size: Int,
    ): List<VocabularyPracticeSessionSummaryResponse> {
        val owner = access.requireOwnerAccess(actorSubject, cleanVocabularySubject(ownerSubject) ?: actorSubject, lessonId)
        val pageSessions = sessions.findAllByOwnerSubjectOrderByUpdatedAtDesc(
            owner,
            PageRequest.of(page.coerceAtLeast(0), size.coerceIn(1, 50)),
        )
        val sessionItems = items.findAllBySessionIdInOrderBySessionIdAscPositionAsc(pageSessions.map { it.id })
            .groupBy(VocabularyPracticeItemEntity::sessionId)
        val practiceById = practices.findAllById(pageSessions.map { it.practiceId })
            .associateBy(VocabularyPracticeEntity::id)
        val ownerName = users.findByKeycloakSubject(owner)?.let(responseMapper::displayLabel)
        return pageSessions.map { session ->
            sessionResponse(
                session = session,
                prefetchedItems = sessionItems[session.id].orEmpty(),
                prefetchedOwnerName = ownerName,
                prefetchedPractice = practiceById[session.practiceId],
            )
        }
    }

    fun practiceResponse(practice: VocabularyPracticeEntity): VocabularyPracticeResponse =
        responseMapper.practice(
            practice,
            sessions.findAllByPracticeIdOrderByCreatedAtAsc(practice.id).map(::sessionResponse),
        )

    fun homeworkPreparationResponse(practice: VocabularyPracticeEntity): VocabularyHomeworkPreparationResponse =
        responseMapper.homework(practice, sessions.findAllByPracticeIdOrderByCreatedAtAsc(practice.id))

    fun sessionResponse(
        session: VocabularyPracticeSessionEntity,
        prefetchedItems: List<VocabularyPracticeItemEntity>? = null,
        prefetchedOwnerName: String? = null,
        prefetchedPractice: VocabularyPracticeEntity? = null,
    ): VocabularyPracticeSessionSummaryResponse {
        val sessionItems = prefetchedItems ?: items.findAllBySessionIdOrderByPositionAsc(session.id)
        val practice = prefetchedPractice ?: practices.findById(session.practiceId).orElse(null)
        val ownerName = prefetchedOwnerName ?: users.findByKeycloakSubject(session.ownerSubject)
            ?.let(responseMapper::displayLabel)
        val response = responseMapper.session(
            entity = session,
            sessionItems = sessionItems,
            ownerName = ownerName,
            practice = practice,
            currentItem = if (session.status in queryTerminalSessionStatuses) null else currentItem(session, sessionItems),
        )
        val presented = sessionItems.firstOrNull { it.id == response.currentItem?.id && it.isPresentation } ?: return response
        return response.copy(currentItem = response.currentItem?.copy(word = words.word(presented)))
    }

    fun currentItem(
        session: VocabularyPracticeSessionEntity,
        sessionItems: List<VocabularyPracticeItemEntity>,
    ): VocabularyPracticeItemEntity? {
        val pending = sessionItems.filter { it.completedAt == null }
        if (pending.isEmpty()) return null
        val eligible = pending.filter { it.retryAfterSequence <= session.attemptSequence }
        return eligible.firstOrNull { it.position >= session.currentItemPosition } ?: eligible.firstOrNull()
    }

    fun responseForActor(
        actorSubject: String,
        practice: VocabularyPracticeEntity,
        response: VocabularyPracticeResponse,
    ): VocabularyPracticeResponse {
        return responseMapper.forActor(actorSubject, practice, response)
    }

    private fun requireSessionAccess(actorSubject: String, session: VocabularyPracticeSessionEntity) {
        if (actorSubject == session.ownerSubject) return
        val practice = practices.findById(session.practiceId).orElseThrow { ResponseStatusException(HttpStatus.NOT_FOUND) }
        access.requireOwnerAccess(actorSubject, session.ownerSubject, practice.lessonId)
    }

    private fun requirePracticeAccess(actorSubject: String, practice: VocabularyPracticeEntity) {
        if (practice.createdBySubject == actorSubject) return
        val practiceSessions = sessions.findAllByPracticeIdOrderByCreatedAtAsc(practice.id)
        if (practiceSessions.any { it.ownerSubject == actorSubject }) return
        if (practiceSessions.isEmpty()) throw ResponseStatusException(HttpStatus.FORBIDDEN)
        practiceSessions.forEach { session ->
            access.requireOwnerAccess(actorSubject, session.ownerSubject, practice.lessonId)
        }
    }

    private fun sessionEntity(sessionId: UUID): VocabularyPracticeSessionEntity =
        sessions.findById(sessionId).orElseThrow { ResponseStatusException(HttpStatus.NOT_FOUND) }

}

private val queryTerminalSessionStatuses = setOf(SessionStatus.COMPLETED, SessionStatus.CANCELLED)
private val queryActivePracticeStatuses = setOf(PracticeStatus.PUBLISHED, PracticeStatus.ACTIVE, PracticeStatus.PAUSED)
