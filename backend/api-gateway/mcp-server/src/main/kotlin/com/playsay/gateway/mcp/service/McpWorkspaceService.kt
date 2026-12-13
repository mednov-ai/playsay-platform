package com.playsay.gateway.mcp.service

import com.playsay.gateway.mcp.dto.McpConnection
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
internal class McpWorkspaceService(
    private val access: McpAccess,
    private val store: McpStore,
    private val context: McpContext,
    private val lessons: McpLessons,
) {
    fun connections(auth: JwtAuthenticationToken): List<McpConnection> {
        val owner = access.owner(auth)
        return access.connections(auth).map { McpConnection(it.id, it.label, store.consent(owner, it.id)) }
    }

    @Transactional
    fun update(auth: JwtAuthenticationToken, id: UUID, autoPublish: Boolean): McpConnection {
        val owner = access.owner(auth)
        store.lockOwner(owner)
        val token = access.connections(auth).singleOrNull { it.id == id } ?: access.deny(HttpStatus.NOT_FOUND)
        store.saveConsent(owner, id, autoPublish)
        return McpConnection(id, token.label, autoPublish)
    }

    fun preview(auth: JwtAuthenticationToken, id: UUID): Map<String, Any?> {
        val owner = access.owner(auth)
        try {
            val row = store.read(owner, id)
            val payload = when (row.kind) {
                "plan" -> lessons.plan(owner, id)
                "homework" -> {
                    context.lesson(owner, row.body.uuid("lessonId"), true)
                    row.body.text("text")
                }
                "feedback" -> {
                    context.learner(owner, row.body.uuid("studentId"))
                    row.body.text("text")
                }
                // Only a static snapshot from the isolated validator is safe at the school origin.
                "candidate" -> row.body.path("report").path("cover").asText(null)
                else -> problem("NOT_FOUND")
            }
            return mapOf("kind" to row.kind, "payload" to payload)
        } catch (_: ToolProblem) {
            access.deny(HttpStatus.NOT_FOUND)
        }
    }
}
