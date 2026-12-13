package com.playsay.gateway.mcp.controller

import com.playsay.gateway.mcp.dto.McpConsent
import com.playsay.gateway.mcp.service.McpWorkspaceService
import java.util.UUID
import org.springframework.http.CacheControl
import org.springframework.http.ResponseEntity
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.*

@RestController
@RequestMapping(value = ["/mcp-workspace"], produces = ["application/json"])
internal class McpWorkspaceController(private val workspace: McpWorkspaceService) {
    private fun <T : Any> result(value: T) = ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(value)

    @GetMapping("/connections")
    fun mcpConnections(auth: JwtAuthenticationToken) = result(workspace.connections(auth))

    @PutMapping("/connections/{id}")
    fun updateMcpConnection(auth: JwtAuthenticationToken, @PathVariable id: UUID, @RequestBody consent: McpConsent) =
        result(workspace.update(auth, id, consent.autoPublish))

    @GetMapping("/preview/{id}")
    fun mcpPreview(auth: JwtAuthenticationToken, @PathVariable id: UUID) = result(workspace.preview(auth, id))
}
