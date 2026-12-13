package com.playsay.gateway.mcp.port

import com.playsay.gateway.mcp.dto.McpLesson
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

interface McpClassroom {
    fun requireLearner(owner: UUID, id: UUID)
    fun requireLesson(owner: UUID, id: UUID, allParticipants: Boolean)
    fun daily(owner: UUID, date: LocalDate, zone: ZoneId): List<McpLesson>
    fun details(owner: UUID, id: UUID): McpLesson
    fun counters(owner: UUID, id: UUID, lesson: UUID?): List<Map<String, Any?>>
    fun vocabularySubject(owner: UUID, id: UUID): String
}
