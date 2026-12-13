package com.playsay.registration.config

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component
import org.springframework.web.filter.OncePerRequestFilter

@Component
class InternalApiTokenFilter(
    @param:Value("\${playsay.registration.internal-service-token:}") private val expectedToken: String,
    @param:Value("\${HS_MCP_MANAGEMENT_KEY:}") private val mcpToken: String,
) : OncePerRequestFilter() {
    override fun shouldNotFilter(request: HttpServletRequest): Boolean =
        !request.requestURI.startsWith(internalPrefix)

    override fun doFilterInternal(request: HttpServletRequest, response: HttpServletResponse, filterChain: FilterChain) {
        val presented = request.getHeader(serviceTokenHeader).orEmpty()
        val mcp = request.servletPath.ifEmpty { request.requestURI }.startsWith("/api/internal/mcp-tokens/")
        val required = if (mcp) mcpToken.takeIf { it.length >= 24 }.orEmpty() else expectedToken
        val valid = required.isNotBlank() && MessageDigest.isEqual(
            required.toByteArray(StandardCharsets.UTF_8),
            presented.toByteArray(StandardCharsets.UTF_8),
        )
        if (!valid) {
            response.sendError(
                if (required.isBlank()) HttpStatus.SERVICE_UNAVAILABLE.value() else HttpStatus.UNAUTHORIZED.value(),
            )
            return
        }
        filterChain.doFilter(request, response)
    }

    private companion object {
        const val internalPrefix = "/api/internal/"
        const val serviceTokenHeader = "X-PlaySay-Service-Token"
    }
}
