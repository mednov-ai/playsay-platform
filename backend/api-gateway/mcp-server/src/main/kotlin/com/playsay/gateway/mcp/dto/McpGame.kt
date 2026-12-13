package com.playsay.gateway.mcp.dto

import java.time.Instant
import java.util.UUID

data class McpGame(
    val id: UUID,
    val revisionId: UUID,
    val title: String,
    val topic: String,
    val cefrLevel: String?,
    val compatibility: String,
    val status: String,
    val canEdit: Boolean = false,
    val hasCover: Boolean,
    val version: Long,
    val createdAt: Instant,
    val updatedAt: Instant,
    val validationStatus: String? = null,
)

data class McpGameDetails(val title: String, val topic: String, val level: String)

class McpPublication(
    val owner: UUID,
    val target: McpGame?,
    val sourceRevisionId: UUID?,
    val details: McpGameDetails,
    val html: ByteArray,
    val metadata: String,
    val cover: ByteArray?,
)
