package com.playsay.gateway.mcp.port

import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken

interface McpAccounts {
    fun activeTeacher(subject: String): UUID?
    fun teacherSubject(auth: JwtAuthenticationToken): String?
    fun activeAdmin(auth: JwtAuthenticationToken): String?
    fun lockOwner(owner: UUID)
    fun deny(status: HttpStatus): Nothing
}
