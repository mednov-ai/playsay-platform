package com.playsay.gateway.mcp.port

import com.playsay.gateway.mcp.dto.McpGame
import com.playsay.gateway.mcp.dto.McpPublication
import java.util.UUID

fun interface McpGameCompatibility {
    fun isSdkV1(html: String): Boolean
}

interface McpGameLibrary {
    fun search(query: String, topic: String, level: String?, compatibility: String?, page: Int): Pair<List<McpGame>, Long>
    fun requireNewReference(id: UUID, revisionId: UUID): McpGame
    fun source(revisionId: UUID): String
    fun optimize(bytes: ByteArray, html: String): ByteArray
    fun requireWritable()
    fun lockOwned(owner: UUID, id: UUID, expectedVersion: Long): McpGame
    fun publish(publication: McpPublication): McpGame
}
