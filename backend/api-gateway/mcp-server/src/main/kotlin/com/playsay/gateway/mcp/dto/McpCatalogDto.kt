package com.playsay.gateway.mcp.dto

import java.time.Instant
import java.util.UUID

data class McpCatalogQuery(
    val query: String?,
    val topic: String?,
    val level: String?,
    val purpose: String?,
    val grammar: String?,
    val skill: String?,
    val activity: String?,
    val page: Int,
    val unsorted: Boolean,
)

data class McpCatalogItem(
    val materialId: UUID,
    val title: String,
    val updatedAt: Instant,
    val level: String?,
    val purpose: String?,
    val tags: Map<String, List<String>>,
    val unsortedReason: String?,
)

data class McpCatalogReview(
    val materialId: UUID,
    val title: String,
    val revision: String,
    val prompts: List<String>,
    val labels: Map<String, List<String>>,
    val allowed: Map<String, List<String>>,
    val pictureCount: Int,
)

data class McpCatalogChange(
    val revision: String,
    val purpose: String?,
    val level: String?,
    val tags: Map<String, String>,
)

data class McpCatalogResult(val materialId: UUID, val revision: String, val labels: Map<String, List<String>>)

// Binary data goes only in the image content block, never in the journal or in a string representation.
class McpCatalogPicture(val mimeType: String, val base64: String)
