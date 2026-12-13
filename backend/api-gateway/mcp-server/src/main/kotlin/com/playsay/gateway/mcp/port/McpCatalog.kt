package com.playsay.gateway.mcp.port

import com.playsay.gateway.mcp.dto.*
import java.util.UUID

interface McpCatalog {
    fun search(owner: UUID, query: McpCatalogQuery): List<McpCatalogItem>
    fun requireOwner(owner: UUID, id: UUID)
    fun review(owner: UUID, id: UUID): McpCatalogReview
    fun picture(owner: UUID, id: UUID, revision: String, index: Int): McpCatalogPicture
    fun apply(owner: UUID, id: UUID, change: McpCatalogChange): McpCatalogResult
}
