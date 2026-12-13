package com.playsay.gateway.mcp.controller

import com.playsay.gateway.mcp.service.McpRpcService
import io.swagger.v3.oas.annotations.Hidden
import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RestController

@Hidden
@RestController
internal class McpController(private val service:McpRpcService) {
    @PostMapping("/mcp",consumes=["application/json"], produces=["application/json"])
    fun rpc(request:HttpServletRequest)=service.rpc(request)
}
