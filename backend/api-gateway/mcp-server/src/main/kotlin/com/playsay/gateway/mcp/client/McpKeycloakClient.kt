package com.playsay.gateway.mcp.client

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.playsay.contract.registration.model.InternalMcpCommand
import com.playsay.gateway.mcp.dto.McpIdentity
import com.playsay.gateway.mcp.dto.McpTokenInfo
import com.playsay.gateway.mcp.dto.McpTokenReceipt
import com.playsay.integration.mcp.McpTransport
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component
import org.springframework.web.server.ResponseStatusException

@Component
class McpKeycloakClient(
    private val mapper: ObjectMapper,
    @param:Value("\${HS_MCP_KC_URL:}") private val issuer: String,
    @param:Value("\${HS_MCP_CLIENT_SECRET:}") private val key: String,
    @param:Value("\${HS_MCP_REGISTRATION_URL:}") private val registration: String,
    @param:Value("\${HS_MCP_MANAGEMENT_KEY:}") private val serviceKey: String,
    @param:Value("\${HS_MCP_ENABLED:false}") val enabled: Boolean,
) {
    fun verify(token: String): McpIdentity = send("verify", mapOf("token" to token), false)
    fun list(command: InternalMcpCommand): List<McpTokenInfo> = send("list", command, true)
    fun mutate(op: String, command: InternalMcpCommand): McpTokenReceipt = send(op, command, true)

    private inline fun <reified T> send(op: String, value: Any, manage: Boolean): T {
        if (!enabled) throw ResponseStatusException(HttpStatus.NOT_FOUND)
        val root = if (manage) registration else issuer
        val (code, response) = runCatching {
            McpTransport.post("${root.trimEnd('/')}/$op", if (manage) serviceKey else key, mapper.writeValueAsBytes(value), manage)
        }.getOrElse { throw ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE) }
        if (code != 200) throw ResponseStatusException(
            if (code in setOf(400,401,403,409)) HttpStatus.valueOf(code) else HttpStatus.SERVICE_UNAVAILABLE,
        )
        return runCatching { mapper.readValue<T>(response) }.getOrElse { throw ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE) }
    }
}
