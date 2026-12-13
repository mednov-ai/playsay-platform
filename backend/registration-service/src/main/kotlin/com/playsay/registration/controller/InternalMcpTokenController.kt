package com.playsay.registration.controller

import com.playsay.contract.registration.model.InternalMcpCommand
import com.playsay.registration.service.McpTokenManager
import org.springframework.http.CacheControl
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.*

@RestController
class InternalMcpTokenController(private val manager: McpTokenManager) {
    @PostMapping("/api/internal/mcp-tokens/{operation:issue|list|rotate|revoke}", produces = ["application/json"])
    fun execute(@PathVariable operation: String, @RequestBody command: InternalMcpCommand): ResponseEntity<ByteArray> =
        ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(manager.execute(operation, command))
}
