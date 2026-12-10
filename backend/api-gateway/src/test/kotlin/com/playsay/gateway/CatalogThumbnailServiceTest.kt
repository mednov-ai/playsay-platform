package com.playsay.gateway

import com.playsay.gateway.repo.CatalogAssetLocation
import com.playsay.gateway.service.CatalogThumbnailService
import com.playsay.gateway.service.InMemoryMaterialObjectStorage
import com.playsay.gateway.service.catalogImageDigest
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import org.springframework.http.HttpStatus

class CatalogThumbnailServiceTest {
    @Test
    fun `unsupported damaged or over-dimension images never fall back to the original bytes`() {
        val store = InMemoryMaterialObjectStorage()
        val thumbs = CatalogThumbnailService(store)
        val widePng = ByteArrayOutputStream().use {
            ImageIO.write(BufferedImage(32_769, 1, BufferedImage.TYPE_INT_RGB), "png", it)
            it.toByteArray()
        }
        val samples = listOf("<svg width='12' height='12'/>".toByteArray(), byteArrayOf(1,2,3), widePng)
        for ((index, bytes) in samples.withIndex()) {
            val key = "synthetic/$index"
            store.putObject(key, bytes, "image/png")
            val result = thumbs.thumbnail(CatalogAssetLocation(key, catalogImageDigest(bytes)))
            assertEquals(HttpStatus.NOT_FOUND, result.statusCode)
            assertEquals("no-store", result.headers.cacheControl)
            assertNull(result.body)
        }
        store.putObject("valid", CatalogImageSamples.original, "image/png")
        val changed = thumbs.thumbnail(CatalogAssetLocation("valid", catalogImageDigest(CatalogImageSamples.crop)))
        assertEquals(HttpStatus.NOT_FOUND, changed.statusCode)
    }
}
