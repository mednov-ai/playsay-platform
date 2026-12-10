package com.playsay.gateway.service

import com.fasterxml.jackson.core.JsonProcessingException
import com.playsay.gateway.service.catalog.catalogTeachingImageReferences
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.repo.CatalogImageIndexRepo
import jakarta.annotation.PreDestroy
import java.security.MessageDigest
import java.time.Clock
import java.util.HexFormat
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

internal fun catalogImageDigest(bytes: ByteArray): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

@Component
class CatalogImageIndexWorker(
    private val index: CatalogImageIndexRepo,
    private val storage: MaterialObjectStorage,
    private val clock: Clock,
    @param:Value("\${playsay.material-catalog.image-index-enabled:true}") private val enabled: Boolean,
) {
    private val mapper = jacksonObjectMapper()
    private val busy = AtomicBoolean()
    private val executor = Executors.newSingleThreadExecutor { work -> Thread(work, "material-image-index").apply { isDaemon = true } }

    @Scheduled(fixedDelayString = "\${playsay.material-catalog.image-index-delay:PT20S}", initialDelayString = "PT20S")
    fun dispatch() {
        if (!enabled || !busy.compareAndSet(false, true)) return
        executor.execute {
            try {
                reconcile()
            } catch (_: Exception) {
                LoggerFactory.getLogger(javaClass).warn("Material image index poll failed")
            } finally {
                busy.set(false)
            }
        }
    }

    internal fun reconcile() {
        var remainingReads = 4
        for (material in index.pending(8)) {
            val images = index.images(material.id)
            val occurrences = occurrences(material.json).filter { it.asset in images }
            val missing = occurrences.map { it.asset }.distinct().mapNotNull(images::get).filter { it.digest == null }
            val selected = missing.take(remainingReads)
            remainingReads -= selected.size
            val complete = selected.count(::fillDigest) == missing.size
            index.publish(material, occurrences, if (complete) null else clock.instant().plusSeconds(60))
        }
    }

    private fun occurrences(document: String): List<CatalogImageIndexRepo.Occurrence> {
        val pages = try {
            mapper.readTree(document)?.path("pages") ?: return emptyList()
        } catch (_: JsonProcessingException) {
            return emptyList()
        }
        return pages.flatMapIndexed { position, page ->
            val id = page.path("id").asText("")
            if (id.isBlank() || id.length > 160) emptyList()
            else page.path("blocks").flatMap(::catalogTeachingImageReferences).mapNotNull(::imageId)
                .map { CatalogImageIndexRepo.Occurrence(id, position, it) }
        }
    }

    private fun imageId(reference: String): UUID? =
        runCatching { UUID.fromString(reference.substringAfter(':')) }.getOrNull()

    private fun fillDigest(image: CatalogImageIndexRepo.Image): Boolean = try {
        index.saveDigest(image, storage.sha256(image.key)) == 1
    } catch (_: MaterialObjectNotFoundException) {
        false
    } catch (_: MaterialObjectStorageException) {
        false
    }

    @PreDestroy
    fun stop() { executor.shutdownNow() }
}
