package com.playsay.gateway.service.mcp

import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.mcp.port.McpAccounts
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.McpSchoolRepository
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.hasApplicationRole
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service

@Service
internal class GatewayMcpAccounts(
    private val users: AppUserRepo,
    private val school: McpSchoolRepository,
) : McpAccounts {
    override fun activeTeacher(subject: String): UUID? {
        val user = users.findByKeycloakSubject(subject) ?: return null
        return user.id.takeIf {
            user.accountKind == "USER" && user.deletedAt == null &&
                user.roles.hasApplicationRole(MetaData.Roles.TEACHER) && !users.hasDeletionIntent(subject)
        }
    }

    override fun teacherSubject(auth: JwtAuthenticationToken): String? =
        auth.token.subject.takeIf { auth.authorities.any { it.authority == MetaData.Authorities.TEACHER } }

    override fun activeAdmin(auth: JwtAuthenticationToken): String? {
        if (auth.authorities.none { it.authority == MetaData.Authorities.ADMIN }) return null
        val subject = auth.token.subject ?: return null
        val user = users.findByKeycloakSubject(subject) ?: return null
        return subject.takeIf {
            user.deletedAt == null && user.roles.hasApplicationRole(MetaData.Roles.ADMIN) && !users.hasDeletionIntent(subject)
        }
    }

    override fun lockOwner(owner: UUID) = school.lockOwner(owner)

    override fun deny(status: HttpStatus): Nothing =
        throw ProjectResponseException.localized(status, MetaData.ErrorCodes.MCP_ACCESS_DENIED)
}
