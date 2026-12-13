package com.playsay.gateway.mcp.controller

import com.playsay.gateway.mcp.dto.*
import com.playsay.gateway.mcp.service.McpAccess
import java.util.UUID
import org.springframework.http.CacheControl
import org.springframework.http.ResponseEntity
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*

@RestController
@RequestMapping(value = ["/admin/user-management/users/{subject}/mcp-tokens"], produces = ["application/json"])
class McpTokenController(private val access: McpAccess) {
    @GetMapping
    fun listMcpTokens(auth: JwtAuthenticationToken, @PathVariable subject: String) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(access.list(auth, subject))

    @PostMapping
    fun issueMcpToken(auth: JwtAuthenticationToken, @PathVariable subject: String, @RequestBody input: McpTokenInput) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(access.issue(auth, subject, input))

    @PostMapping("/{id}/rotate")
    fun rotateMcpToken(auth: JwtAuthenticationToken, @PathVariable subject: String, @PathVariable id: UUID, @RequestBody input: McpTokenAction) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(access.change(auth, subject, id, input, true))

    @PostMapping("/{id}/revoke")
    fun revokeMcpToken(auth: JwtAuthenticationToken, @PathVariable subject: String, @PathVariable id: UUID, @RequestBody input: McpTokenAction) =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(access.change(auth, subject, id, input, false).item)
}
