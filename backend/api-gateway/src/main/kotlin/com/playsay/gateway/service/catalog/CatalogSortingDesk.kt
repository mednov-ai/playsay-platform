package com.playsay.gateway.service.catalog

import com.playsay.gateway.dto.CatalogFileDecision
import com.playsay.gateway.dto.CatalogFileOutcome
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException

/** Decisions on a screenful of pictures. Every file is checked and stored on its own, so one failure cancels nothing else. */
@Service
class CatalogSortingDesk(private val editor: CatalogEnrichmentEditor) {
    fun decide(actor: JwtAuthenticationToken, files: List<CatalogFileDecision>): List<CatalogFileOutcome> {
        val valid = files.size in 1..MAX_FILES && files.map { it.assetId }.distinct().size == files.size &&
            files.all { it.decision in setOf("CONFIRM", "EXCLUDE") }
        if (!valid) throw ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.MATERIAL_DOCUMENT_INVALID)
        editor.requireEditor(actor)
        return files.map { CatalogFileOutcome(it.materialId, it.assetId, outcome(actor, it)) }
    }

    @Suppress("TooGenericExceptionCaught")
    private fun outcome(actor: JwtAuthenticationToken, file: CatalogFileDecision): String = try {
        editor.decidePicture(actor, file)
    } catch (refused: ResponseStatusException) {
        if (refused.statusCode == HttpStatus.CONFLICT) "CHANGED" else "UNAVAILABLE"
    } catch (_: Exception) {
        // Storage keys and file details stay out of diagnostics.
        LoggerFactory.getLogger(javaClass).warn("Catalog picture decision failed: asset={}", file.assetId)
        "UNAVAILABLE"
    }

    companion object {
        const val MAX_FILES = 12
    }
}
