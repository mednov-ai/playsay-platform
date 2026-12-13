package com.playsay.registration.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.contract.registration.model.InternalMcpCommand
import com.playsay.integration.mcp.McpTransport
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException

@Service
class McpTokenManager(
    private val mapper: ObjectMapper,
    @param:Value("\${HS_MCP_KC_URL:}") private val endpoint: String,
    @param:Value("\${HS_MCP_CLIENT_SECRET:}") private val key: String,
    @param:Value("\${HS_MCP_ENABLED:false}") private val enabled: Boolean,
) {
    fun execute(op: String, command: InternalMcpCommand): ByteArray {
        if (!enabled) throw ResponseStatusException(HttpStatus.NOT_FOUND)
        if (op !in setOf("list","issue","rotate","revoke","purge")) throw ResponseStatusException(HttpStatus.BAD_REQUEST)
        val (status, response) = runCatching {
            McpTransport.post("${endpoint.trimEnd('/')}/$op", key, mapper.writeValueAsBytes(command.copy(version=command.version ?: 0L)))
        }.getOrElse { throw ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE) }
        if (status != 200) throw ResponseStatusException(when (status) {
            400, 403, 409 -> HttpStatus.valueOf(status)
            else -> HttpStatus.SERVICE_UNAVAILABLE
        })
        return response
    }

    fun purge(subject: String) {
        if (enabled) execute("purge", InternalMcpCommand(subject = subject, actor = "account-lifecycle"))
    }
}
