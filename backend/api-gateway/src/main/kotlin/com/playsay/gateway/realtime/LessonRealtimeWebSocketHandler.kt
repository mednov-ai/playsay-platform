package com.playsay.gateway.realtime

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.playsay.gateway.service.ScheduledLessonStore
import com.playsay.gateway.service.LessonAccessDecision
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.requireSubject
import java.util.UUID
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Component
import org.springframework.web.socket.CloseStatus
import org.springframework.web.socket.SubProtocolCapable
import org.springframework.web.socket.TextMessage
import org.springframework.web.socket.WebSocketSession
import org.springframework.web.socket.handler.TextWebSocketHandler
import org.springframework.web.server.ResponseStatusException

@Component
class LessonRealtimeWebSocketHandler(
    private val store: ScheduledLessonStore,
    private val hub: LessonRealtimeHub,
    private val lessonAccess: LessonAccessDecision,
    private val objectMapper: ObjectMapper,
    private val gameCompatibility: com.playsay.gateway.service.game.GameProtocolCompatibilityService,
) : TextWebSocketHandler(), SubProtocolCapable {
    override fun getSubProtocols(): List<String> = listOf(PLAY_SAY_WEBSOCKET_PROTOCOL)

    override fun afterConnectionEstablished(session: WebSocketSession) {
        val authentication = session.authentication()
        if (authentication == null) {
            session.close(CloseStatus.NOT_ACCEPTABLE.withReason("Authentication is required."))
            return
        }

        hub.register(
            session,
            authentication.lessonRealtimePrincipal(),
        )
        hub.sendConnected(session)
    }

    override fun handleTextMessage(session: WebSocketSession, message: TextMessage) {
        val authentication = session.authentication()
        if (authentication == null) {
            hub.sendError(session, "Authentication is required.")
            session.close(CloseStatus.NOT_ACCEPTABLE)
            return
        }

        val inbound = try {
            objectMapper.readValue<LessonRealtimeInboundMessage>(message.payload)
        } catch (caught: Exception) {
            hub.sendError(session, "Invalid realtime message.")
            return
        }

        when (inbound.type) {
            "subscribe.lesson" -> subscribeToLesson(session, authentication, inbound.lessonId, inbound.gameLibraryVersion)
            "presence.update" -> updatePresence(session, authentication, inbound.lessonId, inbound.state)
            "tool.dice.roll" -> rollDice(session, authentication, inbound.lessonId, inbound.requestId)
            else -> hub.sendError(session, "Unsupported realtime message.")
        }
    }

    override fun handleTransportError(session: WebSocketSession, exception: Throwable) {
        gameCompatibility.unregister(session.id).forEach(hub::publishGameChanged)
        hub.unregister(session)
    }

    override fun afterConnectionClosed(session: WebSocketSession, status: CloseStatus) {
        gameCompatibility.unregister(session.id).forEach(hub::publishGameChanged)
        hub.unregister(session)
    }

    private fun subscribeToLesson(
        session: WebSocketSession,
        authentication: JwtAuthenticationToken,
        lessonId: UUID?,
        gameLibraryVersion: Int? = null,
    ) {
        if (lessonId == null) {
            hub.sendError(session, "lessonId is required.")
            return
        }

        try {
            if (lessonAccess.isKicked(lessonId, authentication)) {
                hub.sendError(session, "Lesson is not available.")
                return
            }
            val lesson = store.get(authentication, lessonId)
            hub.subscribe(session, lesson)
            gameCompatibility.subscribe(session.id, lesson.id, gameLibraryVersion)
            hub.publishGameChanged(lesson.id)
            hub.sendLessonSnapshot(session, lesson)
        } catch (caught: ResponseStatusException) {
            hub.sendError(session, caught.reason ?: "Lesson is not available.")
        }
    }

    private fun updatePresence(
        session: WebSocketSession,
        authentication: JwtAuthenticationToken,
        lessonId: UUID?,
        state: String?,
    ) {
        val validLessonId = lessonId
        val validState = state?.takeIf { value -> value in LessonPresenceStates.reportable }
        if (validLessonId == null || validState == null) {
            hub.sendError(session, "Valid lessonId and presence state are required.")
            return
        }

        try {
            if (lessonAccess.isKicked(validLessonId, authentication)) {
                hub.sendError(session, "Lesson is not available.")
                return
            }
            val lesson = store.get(authentication, validLessonId)
            if (!authentication.lessonRealtimePrincipal().canReportPresence(lesson)) {
                hub.sendError(session, "Lesson presence is not available.")
                return
            }
            hub.updatePresence(session, lesson, validState)
        } catch (caught: ResponseStatusException) {
            hub.sendError(session, caught.reason ?: "Lesson is not available.")
        }
    }

    private fun rollDice(
        session: WebSocketSession,
        authentication: JwtAuthenticationToken,
        lessonId: UUID?,
        requestId: UUID?,
    ) {
        if (lessonId == null || requestId == null) {
            hub.sendDiceRejected(
                session = session,
                lessonId = lessonId,
                requestId = requestId,
                code = LessonDiceRejectionCodes.LESSON_NOT_ACTIVE,
            )
            return
        }

        try {
            val lesson = store.get(authentication, lessonId)
            hub.rollDice(session, lesson, requestId)
        } catch (caught: ResponseStatusException) {
            hub.sendDiceRejected(
                session = session,
                lessonId = lessonId,
                requestId = requestId,
                code = LessonDiceRejectionCodes.FORBIDDEN,
            )
        }
    }

    private fun WebSocketSession.authentication(): JwtAuthenticationToken? =
        (attributes[authenticationAttribute] as? JwtAuthenticationToken)
            ?.takeIf { !it.token.subject.isNullOrBlank() }

    private fun JwtAuthenticationToken.lessonRealtimePrincipal(): LessonRealtimePrincipal =
        LessonRealtimePrincipal(
            subject = token.requireSubject(),
            // Inside one admitted lesson a guest acts as an ordinary participant; access was decided by LessonAccessDecision.
            roles = authorities.mapNotNull { authority ->
                authority.authority?.removePrefix(MetaData.Authorities.PREFIX)
                    ?.let { role -> if (role == MetaData.Roles.LESSON_GUEST) MetaData.Roles.STUDENT else role }
                    ?.takeIf { it in applicationRoles }
            }.toSet(),
        )

    private companion object {
        val applicationRoles = setOf(MetaData.Roles.STUDENT, MetaData.Roles.TEACHER, MetaData.Roles.ADMIN)
    }
}

const val PLAY_SAY_WEBSOCKET_PROTOCOL = "playsay"
const val authenticationAttribute = "playsay.authentication"
