package com.playsay.gateway.service.mcp

import com.playsay.gateway.dto.HtmlGameResponse
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.mcp.dto.McpGame
import com.playsay.gateway.mcp.dto.McpPublication
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpGameCompatibility
import com.playsay.gateway.mcp.port.McpGameLibrary
import com.playsay.gateway.repo.McpSchoolRepository
import com.playsay.gateway.repo.game.HtmlGameRepository
import com.playsay.gateway.service.MaterialAssetUploadService
import com.playsay.gateway.service.MaterialHtmlGameOptimizationService
import com.playsay.gateway.service.ValidatedMaterialAssetFile
import com.playsay.gateway.service.classifyHtmlGameCompatibility
import com.playsay.gateway.service.game.GameBlobStorageService
import com.playsay.gateway.service.game.HtmlGameLibraryService
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class GatewayMcpGames(
    private val validator: MaterialAssetUploadService,
    private val optimizer: MaterialHtmlGameOptimizationService,
    private val library: HtmlGameLibraryService,
    private val repo: HtmlGameRepository,
    private val school: McpSchoolRepository,
    private val blobs: GameBlobStorageService,
) : McpGameLibrary, McpGameCompatibility {
    private fun HtmlGameResponse.summary() = McpGame(
        id, revisionId, title, topic, cefrLevel, compatibility, status,
        canEdit, hasCover, version, createdAt, updatedAt, validationStatus,
    )

    override fun isSdkV1(html: String) = classifyHtmlGameCompatibility(html) == "SDK_V1"

    override fun search(query: String, topic: String, level: String?, compatibility: String?, page: Int): Pair<List<McpGame>, Long> {
        val (items, total) = repo.list(query, topic, level, compatibility, page, 20)
        return items.map { it.summary() } to total
    }

    override fun requireNewReference(id: UUID, revisionId: UUID) = library.requireNewReference(id, revisionId).summary()

    override fun source(revisionId: UUID) =
        blobs.readVerified(repo.blob(revisionId) ?: problem("NOT_FOUND")).toString(Charsets.UTF_8)

    override fun optimize(bytes: ByteArray, html: String): ByteArray {
        val raw = try {
            validator.revalidateHtmlGameBytes(ValidatedMaterialAssetFile("game.html", "text/html", bytes, html), bytes)
        } catch (_: ProjectResponseException) {
            problem("INVALID_HTML")
        }
        return optimizer.optimizeIfRequired(raw).upload.bytes
    }

    override fun requireWritable() = library.requireWritable()

    override fun lockOwned(owner: UUID, id: UUID, expectedVersion: Long): McpGame {
        repo.lockGame(id)
        if (repo.creator(id) != owner) problem("NOT_FOUND")
        val current = library.requireGame(id)
        if (current.status != "ACTIVE" || current.version != expectedVersion) problem("VERSION_CONFLICT")
        return current.summary()
    }

    override fun publish(publication: McpPublication): McpGame = with(publication) {
        val (title, topic, level) = details
        val now = Timestamp.from(Instant.now())
        val current = target
        val parent = current?.revisionId ?: sourceRevisionId
        val id = current?.id ?: run {
            if (parent != null) {
                val original = school.original(parent) ?: problem("NOT_FOUND")
                library.requireNewReference(original, parent)
            }
            UUID.randomUUID().also { repo.createGame(it, owner, title, now, topic, level, parent) }
        }
        val revision = library.addRevision(id, html, "SDK_V1", metadata, parent)
        cover?.let { repo.setCover(blobs.put(id, it, "image/jpeg"), revision) }
        if (current == null) {
            repo.advanceRevision(revision, now, id)
        } else if (repo.publishRevision(id, current.version, revision, title, topic, level, now) != 1) {
            problem("VERSION_CONFLICT")
        }
        library.requireGame(id).summary()
    }
}
