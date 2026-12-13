package com.playsay.gateway.mcp.dto

import java.time.Instant
import java.util.UUID

data class McpMaterial(val materialId: UUID, val title: String, val level: String, val updatedAt: Instant)
