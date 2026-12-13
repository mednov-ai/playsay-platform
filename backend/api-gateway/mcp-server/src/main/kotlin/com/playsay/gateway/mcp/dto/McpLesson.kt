package com.playsay.gateway.mcp.dto

import java.time.Instant
import java.util.UUID

data class McpLesson(
    val id: UUID,
    val start: Instant?,
    val end: Instant?,
    val status: String,
    val mode: String,
    val materialId: UUID?,
    val topics: List<String>,
    val participants: List<McpParticipant>,
)

data class McpParticipant(val studentId: UUID, val materialId: UUID?)
