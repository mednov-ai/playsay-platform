package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ArrayNode
import com.playsay.gateway.mcp.error.problem
import java.time.Clock
import java.util.Base64
import java.util.UUID
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service

@Service
internal class McpUploads(private val store:McpStore, private val checks:McpGameChecks, private val clock:Clock) {
    private val decoder=Base64.getDecoder()
    fun begin(owner:UUID,a:JsonNode):Any {
        if(a.path("length").asInt() !in 1..MAX_GAME_BYTES) problem("SIZE_LIMIT")
        if(!a.text("sha256").matches(Regex("[0-9a-f]{64}"))) problem("INVALID_FIELD","sha256")
        val expires=clock.millis()+86_400_000
        val id=store.insert(owner,"upload",mapOf("parts" to emptyList<String>(),"length" to a.path("length"),
            "sha256" to a.text("sha256"),"expires" to expires,"received" to 0))
        return mapOf("uploadId" to id,"expiresAt" to expires,"chunkBytes" to 49152)
    }
    private fun upload(owner:UUID,a:JsonNode)=store.read(owner,a.uuid("uploadId"),"upload",true).also {
        if(it.body.path("expires").asLong()<=clock.millis()) problem("UPLOAD_EXPIRED")
    }
    fun put(owner:UUID,a:JsonNode):Any {
        val row=upload(owner,a)
        val part=a.text("base64")
        val index=a.path("index").asInt()
        val parts=row.body.path("parts") as ArrayNode
        if(index<parts.size() && parts[index].asText()!=part) problem("CHUNK_CONFLICT")
        if(index>parts.size() || index>=128) problem("CHUNK_ORDER")
        if(index==parts.size()) {
            val size=runCatching { decoder.decode(part).size }.getOrNull() ?: problem("INVALID_BASE64")
            val received=row.body.path("received").asInt()+size
            if(size !in 1..49152 || received>row.body.path("length").asInt()) problem("SIZE_LIMIT")
            parts.add(part)
            row.body.put("received",received)
            store.update(owner,row)
        }
        return mapOf("nextIndex" to parts.size(),"received" to row.body.path("received"))
    }
    fun finish(owner:UUID,a:JsonNode):String {
        if(a.has("html")==a.has("uploadId")) problem("EXACTLY_ONE_SOURCE")
        if(a.has("html")) return a.text("html")
        val row=upload(owner,a)
        val bytes=java.io.ByteArrayOutputStream().apply { row.body.path("parts").forEach { write(decoder.decode(it.asText())) } }.toByteArray()
        if(bytes.size!=row.body.path("length").asInt() || sha256(bytes)!=row.body.text("sha256")) problem("UPLOAD_INCOMPLETE_OR_CORRUPT")
        store.repository.removeUpload(owner,row.id)
        return checks.decode(bytes)
    }
    @Scheduled(initialDelay=1800000,fixedDelay=1800000)
    fun collect() {
        store.repository.expireUploads(clock.instant().minusSeconds(86400))
    }
}
