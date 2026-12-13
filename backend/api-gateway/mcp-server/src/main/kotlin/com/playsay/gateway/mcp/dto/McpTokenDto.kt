package com.playsay.gateway.mcp.dto

import java.util.UUID

data class McpTokenInput(val commandId: UUID, val label: String, val scopes: Set<String>)
data class McpTokenAction(val commandId: UUID, val version: Long)
data class McpTokenInfo(
    val id: UUID, val label: String, val scopes: Set<String>,
    val issuedAt: Long, val expiresAt: Long, val lastUsed: Long?, val version: Long, val status: String,
)
@com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
class McpTokenReceipt(val item: McpTokenInfo, val secret: String?)
data class McpIdentity(val id: UUID, val binding: String, val subject: String, val scopes: Set<String>, val expiresAt: Long)
data class McpTeacher(val owner: UUID, val identity: McpIdentity)
