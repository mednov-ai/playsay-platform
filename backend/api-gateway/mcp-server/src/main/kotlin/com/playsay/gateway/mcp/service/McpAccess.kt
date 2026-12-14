package com.playsay.gateway.mcp.service

import com.playsay.contract.registration.model.InternalMcpCommand
import com.playsay.gateway.mcp.client.McpKeycloakClient
import com.playsay.gateway.mcp.dto.*
import com.playsay.gateway.mcp.port.McpAccounts
import java.time.Clock
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service

@Service
class McpAccess(
    private val client: McpKeycloakClient,
    private val accounts: McpAccounts,
    private val clock: Clock,
    @param:Value("\${HS_MCP_BINDING:}") private val binding: String,
) {
    fun authenticate(raw: String): McpTeacher {
        if (!raw.matches(Regex("hsm1[.][0-9a-f-]{36}[.][A-Za-z0-9_-]{43}"))) deny(HttpStatus.UNAUTHORIZED)
        val identity = client.verify(raw)
        if (binding.isBlank() || identity.binding != binding || identity.expiresAt <= clock.millis()) deny(HttpStatus.UNAUTHORIZED)
        return McpTeacher(activeTeacher(identity.subject), identity)
    }

    private fun activeTeacher(subject: String): UUID = accounts.activeTeacher(subject) ?: deny()

    fun owner(auth: JwtAuthenticationToken): UUID = activeTeacher(accounts.teacherSubject(auth) ?: deny())

    fun connections(auth: JwtAuthenticationToken): List<McpTokenInfo> {
        owner(auth)
        val subject=auth.token.subject ?: deny()
        if (!client.enabled) deny(HttpStatus.NOT_FOUND)
        return client.list(InternalMcpCommand(subject=subject,actor=subject)).filter {
            it.status=="ACTIVE" && it.scopes.containsAll(setOf(PUBLISH,DRAFT))
        }
    }

    private fun admin(auth: JwtAuthenticationToken, recent: Boolean = false): String {
        val actor = accounts.activeAdmin(auth) ?: deny()
        if (recent) {
            val at = (auth.token.claims["auth_time"] as? Number)?.toLong() ?: deny()
            if (clock.instant().epochSecond - at !in 0L..600L) deny()
        }
        return actor
    }

    fun list(auth: JwtAuthenticationToken, subject: String) =
        client.list(InternalMcpCommand(subject = subject, actor = admin(auth)))

    fun issue(auth: JwtAuthenticationToken, subject: String, input: McpTokenInput): McpTokenReceipt {
        val actor = admin(auth, true)
        activeTeacher(subject)
        return client.mutate("issue", InternalMcpCommand(subject = subject, actor = actor, label = input.label,
            commandId = input.commandId, scopes = input.scopes.sorted()))
    }

    fun change(auth: JwtAuthenticationToken, subject: String, id: UUID, action: McpTokenAction, rotate: Boolean): McpTokenReceipt {
        val actor = admin(auth, rotate)
        if (rotate) activeTeacher(subject)
        return client.mutate(if (rotate) "rotate" else "revoke", InternalMcpCommand(subject = subject, actor = actor,
            commandId = action.commandId, id = id, version = action.version))
    }

    internal fun deny(status: HttpStatus = HttpStatus.FORBIDDEN): Nothing = accounts.deny(status)
}
