package com.playsay.aitutor.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.aitutor.dto.*
import com.playsay.aitutor.entity.ConversationSessionEntity
import com.playsay.aitutor.entity.SessionEventEntity
import com.playsay.aitutor.entity.StoredSessionStatus
import com.playsay.aitutor.repo.ConversationSessionRepository
import com.playsay.aitutor.repo.SessionEventRepository
import com.playsay.aitutor.repo.LearnerVocabularyEntryRepository
import org.springframework.http.HttpStatus
import org.springframework.web.server.ResponseStatusException
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Clock
import java.time.Duration
import java.util.UUID

@Service
class AiTutorSessionService(
    private val catalog: AiTutorCatalogService,
    private val sessions: ConversationSessionRepository,
    private val events: SessionEventRepository,
    private val live: TutorLiveCalls,
    private val agePolicies: LearnerAgePolicyService,
    private val allowances: DialogAllowanceService,
    private val objectMapper: ObjectMapper,
    private val vocabularyEntries: LearnerVocabularyEntryRepository,
    private val clock: Clock = Clock.systemUTC(),
) {
    @Transactional
    fun create(subject: String, request: CreateSessionRequest): ConversationSessionResponse {
        val agePolicy = agePolicies.resolve(subject)
        val persona = requireNotNull(catalog.persona(request.personaId, agePolicy)) { "Persona is unavailable for this age policy" }
        val scenario = requireNotNull(catalog.scenario(request.scenarioId, agePolicy)) { "Scenario is unavailable for this age policy" }
        val vocabularyGoals = runCatching { vocabularyEntries.findTop5ByOwnerSubjectAndStatusOrderByUpdatedAtDesc(subject).map { it.sourceText } }.getOrDefault(emptyList())
        require(scenario.freeConversation || request.freeTopic.isNullOrBlank()) { "Free topic is supported only for free conversation" }

        val preparation = allowances.prepareForSession(subject, request.clientRequestId)
        preparation.existingSession?.let { existing ->
            return resumeIdempotent(existing, subject, agePolicy, persona, request)
        }
        val capabilities = live.capabilities(subject, agePolicy, request, persona.voice)
        val startedAt = clock.instant()
        val entity = sessions.saveAndFlush(
            ConversationSessionEntity(
                subject = subject,
                liveTransport = capabilities.transport?.name,
                personaId = persona.id,
                scenarioId = scenario.id,
                feedbackMode = request.feedbackMode.name,
                agePolicy = agePolicy.name,
                freeTopic = request.freeTopic?.trim()?.ifBlank { null },
                clientRequestId = request.clientRequestId,
                startedAt = startedAt,
                expiresAt = startedAt.plus(DialogAllowanceService.DIALOG_DURATION),
                vocabularyGoalsJson = objectMapper.writeValueAsString(vocabularyGoals),
            ),
        )
        return entity.toResponse(capabilities, allowances.currentAllowance(subject))
    }

    @Transactional
    fun appendEvent(subject: String, sessionId: UUID, request: SessionEventRequest): ConversationSessionResponse {
        val session = ownedActiveSession(subject, sessionId)
        if (session.liveTransport != null) throw ResponseStatusException(HttpStatus.FORBIDDEN, "Live assessments are submitted by the school")
        validateEvaluation(request.turnEvaluation)
        if (!events.existsBySessionIdAndClientEventId(sessionId, request.clientEventId)) {
            events.save(
                SessionEventEntity(
                    sessionId = sessionId,
                    clientEventId = request.clientEventId,
                    type = request.type.name,
                    payloadJson = objectMapper.writeValueAsString(request.turnEvaluation),
                ),
            )
        }
        return session.toResponse(allowance = allowances.currentAllowance(subject))
    }

    @Transactional
    fun finish(subject: String, sessionId: UUID): ConversationSessionResponse {
        val session = sessions.lockSession(sessionId)?.takeIf { it.subject == subject }
            ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Session not found")
        live.closeAfterCommit(session)
        if (session.status != StoredSessionStatus.ACTIVE) {
            if (session.status == StoredSessionStatus.COMPLETED && session.summaryJson == "{}") {
                session.summaryJson = objectMapper.writeValueAsString(buildSummary(session))
            }
            return session.toResponse(allowance = allowances.currentAllowance(subject))
        }
        val completedAt = clock.instant()
        if (!DialogAllowanceService.effectiveExpiry(session.startedAt, session.expiresAt).isAfter(completedAt)) {
            expire(session)
            return session.toResponse(allowance = allowances.currentAllowance(subject))
        }
        session.status = StoredSessionStatus.COMPLETED
        session.completedAt = completedAt
        session.durationSeconds = Duration.between(session.startedAt, completedAt).seconds.coerceAtLeast(0)
        session.summaryJson = objectMapper.writeValueAsString(buildSummary(session))
        return sessions.save(session).toResponse(allowance = allowances.currentAllowance(subject))
    }

    fun progress(subject: String): LearnerProgressResponse {
        val completed = sessions.findAllBySubjectAndStatus(subject, StoredSessionStatus.COMPLETED)
        return LearnerProgressResponse(
            completedSessions = completed.size.toLong(),
            minutesSpoken = completed.sumOf { it.durationSeconds } / 60,
            cefrEstimate = null,
            activeGoals = emptyList(),
            recurringTargets = emptyList(),
        )
    }

    fun assess(request: AssessmentRequest): AssessmentResponse {
        val wordCount = request.evidence.trim().split(Regex("\\s+")).count { it.isNotBlank() }
        val range = when {
            wordCount < 25 -> "A1–A2"
            wordCount < 80 -> "A2–B1"
            else -> "B1–B2"
        }
        return AssessmentResponse(range, confidence = 0.45, recommendedScenarioIds = listOf("meet-someone", "cafe-order"))
    }

    private fun ownedActiveSession(subject: String, id: UUID): ConversationSessionEntity =
        (sessions.findByIdAndSubject(id, subject) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Session not found")).also { session ->
            if (session.status == StoredSessionStatus.ACTIVE &&
                !DialogAllowanceService.effectiveExpiry(session.startedAt, session.expiresAt).isAfter(clock.instant())
            ) {
                expire(session)
            }
            check(session.status == StoredSessionStatus.ACTIVE) { "Session is not active" }
        }

    private fun resumeIdempotent(
        session: ConversationSessionEntity,
        subject: String,
        agePolicy: AgePolicy,
        persona: TutorPersonaResponse,
        request: CreateSessionRequest,
    ): ConversationSessionResponse {
        if (!session.matches(request) || (session.liveTransport != null && request.transport == null)) {
            throw AiTutorResponseException(
                org.springframework.http.HttpStatus.CONFLICT,
                AiTutorErrorCodes.DIALOG_REQUEST_CONFLICT,
                "The client request id was already used for another dialog",
            )
        }
        val capabilities = live.capabilities(subject, agePolicy, request, persona.voice, session.liveTransport != null)
        if (session.status != StoredSessionStatus.ACTIVE ||
            !DialogAllowanceService.effectiveExpiry(session.startedAt, session.expiresAt).isAfter(clock.instant())
        ) {
            if (session.status == StoredSessionStatus.ACTIVE) expire(session)
            throw AiTutorResponseException(
                org.springframework.http.HttpStatus.CONFLICT,
                AiTutorErrorCodes.DIALOG_REQUEST_CONFLICT,
                "The idempotent dialog request is no longer active",
            )
        }
        return session.toResponse(capabilities, allowances.currentAllowance(subject))
    }

    private fun expire(session: ConversationSessionEntity) {
        val expiresAt = DialogAllowanceService.effectiveExpiry(session.startedAt, session.expiresAt)
        session.status = StoredSessionStatus.EXPIRED
        session.completedAt = expiresAt
        session.durationSeconds = Duration.between(session.startedAt, expiresAt).seconds.coerceAtLeast(0)
        sessions.save(session)
    }

    private fun ConversationSessionEntity.matches(request: CreateSessionRequest): Boolean =
        personaId == request.personaId &&
            scenarioId == request.scenarioId &&
            feedbackMode == request.feedbackMode.name &&
            freeTopic == request.freeTopic?.trim()?.ifBlank { null }

    private fun validateEvaluation(evaluation: TurnEvaluationRequest) {
        if (evaluation.verdict == TurnVerdict.IMPROVE) {
            require(evaluation.improved.isNotBlank()) { "Improved answer is required for IMPROVE" }
            require(evaluation.explanation.isNotBlank()) { "Explanation is required for IMPROVE" }
        }
    }

    private fun buildSummary(session: ConversationSessionEntity): SessionSummaryResponse {
        val evaluations = events.findAllBySessionIdOrderByCreatedAtAsc(session.id).mapNotNull { event ->
            runCatching { objectMapper.readValue(event.payloadJson, TurnEvaluationRequest::class.java) }.getOrNull()
        }
        val recurringIssues = evaluations.asSequence()
            .filter { it.verdict == TurnVerdict.IMPROVE }
            .groupingBy { it.category }
            .eachCount()
            .entries
            .sortedByDescending { it.value }
            .take(3)
            .map { it.key }
        return SessionSummaryResponse(
            acceptedTurns = evaluations.count { it.verdict == TurnVerdict.ACCEPTED },
            improvedTurns = evaluations.count { it.verdict == TurnVerdict.IMPROVE },
            goalsMet = evaluations.count { it.goalResult == GoalResult.MET },
            recurringIssues = recurringIssues,
            recommendedScenarioId = session.scenarioId,
        )
    }

    private fun ConversationSessionEntity.toResponse(
        credentials: RealtimeCredentialsResponse? = null,
        allowance: DialogAllowanceResponse? = null,
    ) = ConversationSessionResponse(
        id = id,
        status = SessionStatus.valueOf(status.name),
        personaId = personaId,
        scenarioId = scenarioId,
        feedbackMode = FeedbackMode.valueOf(feedbackMode),
        startedAt = startedAt,
        expiresAt = DialogAllowanceService.effectiveExpiry(startedAt, expiresAt),
        completedAt = completedAt,
        realtime = credentials,
        liveUsageConfirmed = liveTransport?.let { liveUsageSeconds != null },
        summary = summaryJson.takeUnless { it == "{}" }?.let { json ->
            runCatching { objectMapper.readValue(json, SessionSummaryResponse::class.java) }.getOrNull()
        },
        vocabularyGoals = runCatching { objectMapper.readValue(vocabularyGoalsJson, Array<String>::class.java).toList() }.getOrDefault(emptyList()),
        allowance = allowance,
    )
}
