package com.playsay.gateway.mcp.dto

import java.util.UUID

data class McpConnection(val id: UUID, val label: String, val autoPublish: Boolean)
data class McpConsent(val autoPublish: Boolean)
