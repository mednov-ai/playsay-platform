package com.playsay.gateway.mcp.client

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.playsay.gateway.mcp.error.problem
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component

@Component
class McpSyncClient(
    private val mapper:ObjectMapper,
    @param:Value("\${playsay.game-adapter-service.base-url:http://game-adapter-service.playsay-dev.svc.cluster.local}") private val base:String,
    @param:Value("\${playsay.game-adapter-service.service-token:}") private val key:String,
) {
    private val http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()
    fun request(payload:Any):ObjectNode {
        if(key.length<24) problem("VALIDATOR_UNAVAILABLE")
        val response=runCatching {
            val request=HttpRequest.newBuilder(URI.create(base.trimEnd('/')+"/internal/mcp-sync"))
                .timeout(Duration.ofSeconds(34)).header("Content-Type","application/json")
                .header("X-PlaySay-Game-Adapter-Token",key)
                .POST(HttpRequest.BodyPublishers.ofByteArray(mapper.writeValueAsBytes(payload))).build()
            http.send(request,HttpResponse.BodyHandlers.ofByteArray())
        }.getOrElse { problem("VALIDATOR_UNAVAILABLE") }
        if(response.statusCode() !in listOf(200,422)) problem("VALIDATOR_UNAVAILABLE")
        val result=mapper.readTree(response.body()) as ObjectNode
        if(response.statusCode()!=200) problem(result.path("code").asText().takeIf { it.matches(Regex("MCP_[A-Z_]+")) } ?: "SYNC_FAILED")
        return result
    }
}
