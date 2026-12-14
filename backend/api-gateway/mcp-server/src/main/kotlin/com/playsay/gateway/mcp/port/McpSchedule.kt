package com.playsay.gateway.mcp.port

import com.fasterxml.jackson.databind.JsonNode
import java.util.UUID

interface McpSchedule {
    fun find(owner: UUID, request: JsonNode): Any
    fun preview(owner: UUID, request: JsonNode, alternatives: Boolean): Any
    fun lockAndAuthorize(owner: UUID, snapshot: JsonNode)
    fun commit(owner: UUID, request: JsonNode, snapshot: JsonNode, alternatives: Boolean): List<UUID>
}
