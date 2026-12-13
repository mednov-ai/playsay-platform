package com.playsay.gateway.service

import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.CatalogAssetLocation
import com.playsay.gateway.service.catalog.CatalogDisplayContent
import com.playsay.gateway.utils.MetaData
import java.io.IOException
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import org.springframework.http.CacheControl
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.stereotype.Component

@Component
class CatalogThumbnailService(private val storage: MaterialObjectStorage) {
    // Keys identify bytes, not permissions. Each delivery resolves the current scoped asset separately.
    private val cache = object : LinkedHashMap<String, ByteArray>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ByteArray>?) = size > CACHE_ENTRIES
    }
    private val workers = Semaphore(2, true)

    internal fun thumbnail(source: CatalogAssetLocation): ResponseEntity<ByteArray> {
        val result = cached(source.sha256) ?: render(source)
        return if (result == null) ResponseEntity.status(HttpStatus.NOT_FOUND).cacheControl(CacheControl.noStore()).build()
        else ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.IMAGE_JPEG)
            .contentLength(result.size.toLong()).body(result)
    }

    private fun cached(digest: String?) = digest?.let { synchronized(cache) { cache[it] } }

    private fun render(source: CatalogAssetLocation): ByteArray? {
        if (!availableWorker()) return null
        try {
            cached(source.sha256)?.let { return it }
            val bytes = storage.readAtMost(source.key, INPUT_LIMIT) ?: return null
            if (source.sha256 != null && source.sha256 != catalogImageDigest(bytes)) return null
            val result = CatalogDisplayContent.rasterJpeg(bytes, MAX_EDGE)?.takeIf { it.size <= OUTPUT_LIMIT } ?: return null
            source.sha256?.let { synchronized(cache) { cache[it] = result } }
            return result
        } catch (_: MaterialObjectNotFoundException) {
            return null
        } catch (_: IOException) {
            return null
        } catch (_: IllegalArgumentException) {
            return null
        } catch (_: MaterialObjectStorageException) {
            throw ProjectResponseException.localized(HttpStatus.BAD_GATEWAY, MetaData.ErrorCodes.MATERIAL_ASSET_STORAGE_FAILED)
        } finally {
            workers.release()
        }
    }

    private fun availableWorker(): Boolean = try {
        workers.tryAcquire(WAIT_MS, TimeUnit.MILLISECONDS)
    } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        false
    }

    private companion object {
        const val CACHE_ENTRIES = 128
        /** Sharp enough for a storefront cover on a high-density screen. */
        const val MAX_EDGE = 480
        /** A storefront page asks for several covers at once; they queue here instead of failing. */
        const val WAIT_MS = 2_000L
        const val INPUT_LIMIT = 20 * 1024 * 1024
        const val OUTPUT_LIMIT = 120 * 1024
    }
}
