package com.playsay.aitutor.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.aitutor.dto.*
import com.playsay.aitutor.entity.ConversationSessionEntity
import com.playsay.aitutor.entity.SessionEventEntity
import com.playsay.aitutor.repo.SessionEventRepository
import jakarta.validation.Validator
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException
import java.util.UUID

@Service
class TutorLiveFeedback(
    private val catalog: AiTutorCatalogService,
    private val mapper: ObjectMapper,
    private val events: SessionEventRepository,
    private val validator: Validator,
) {
    fun settings(session: ConversationSessionEntity): Pair<String, String> {
        val age = AgePolicy.valueOf(session.agePolicy)
        val persona = catalog.persona(session.personaId, age) ?: throw ResponseStatusException(HttpStatus.CONFLICT, "Tutor settings are unavailable")
        val scenario = catalog.scenario(session.scenarioId, age) ?: throw ResponseStatusException(HttpStatus.CONFLICT, "Tutor settings are unavailable")
        val settings = CreateSessionRequest(persona.id, scenario.id, FeedbackMode.valueOf(session.feedbackMode), session.freeTopic)
        val goals = mapper.readValue(session.vocabularyGoalsJson, Array<String>::class.java).toList()
        return persona.voice to liveTutorInstructions(persona, scenario, settings, goals)
    }

    // The caller holds the school session lock and verifies the provider's session ID.
    fun record(id: UUID, callId: String, evaluation: TurnEvaluationRequest): Boolean {
        if (callId.length !in 1..128 || evaluation.clientTurnId != callId || validator.validate(evaluation).isNotEmpty() ||
            (evaluation.verdict == TurnVerdict.IMPROVE && (evaluation.improved.isBlank() || evaluation.explanation.isBlank()))
        ) return false
        if (!events.existsBySessionIdAndClientEventId(id, callId)) {
            events.save(SessionEventEntity(
                sessionId = id, clientEventId = callId, type = SessionEventType.TURN_EVALUATION.name,
                payloadJson = mapper.writeValueAsString(evaluation),
            ))
        }
        return true
    }

    fun recent(id: UUID): List<TurnEvaluationRequest> = events.findTop100BySessionIdOrderByIdDesc(id).asReversed().map {
        mapper.readValue(it.payloadJson, TurnEvaluationRequest::class.java)
    }
}
