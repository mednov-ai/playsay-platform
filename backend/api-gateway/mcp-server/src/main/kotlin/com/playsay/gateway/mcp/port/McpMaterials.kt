package com.playsay.gateway.mcp.port

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.mcp.dto.McpMaterial
import java.time.Instant
import java.util.UUID

interface McpMaterials {
    fun material(owner: UUID, id: UUID): McpMaterial
    fun search(owner: UUID, query: String, topic: String, level: String?, type: String?, page: Int): List<McpMaterial>
    fun create(owner: UUID, title: String, level: String, document: JsonNode, lesson: Boolean): UUID
    fun assign(owner: UUID, lessonId: UUID, studentId: UUID?, expected: String, materialId: UUID, updatedAt: Instant?)
}
