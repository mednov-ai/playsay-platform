package com.playsay.gateway.service.catalog

import org.w3c.dom.Element
import java.awt.Color
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.zip.ZipInputStream
import javax.imageio.ImageIO
import javax.imageio.stream.MemoryCacheImageOutputStream
import javax.imageio.stream.MemoryCacheImageInputStream
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.ceil

internal data class TeachingContent(val text: String = "", val image: String? = null)

internal object CatalogDisplayContent {
    private const val MAX_DIMENSION = 32_768
    private const val MAX_PIXELS = 40_000_000
    private const val MAX_EDGE = 1400
    const val PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"

    fun read(bytes: ByteArray, mime: String, sheet: Int): TeachingContent = when (mime) {
        "application/pdf" -> TeachingContent()
        PPTX_MIME -> TeachingContent(pptx(bytes, sheet))
        "image/webp" -> TeachingContent(image = staticWebp(bytes)?.let { uri("image/webp", it) })
        else -> TeachingContent(image = rasterJpeg(bytes, MAX_EDGE)?.let { uri("image/jpeg", it) })
    }

    /** Decode only a subsampled pixel plane. No metadata from the source is copied into the JPEG. */
    fun rasterJpeg(bytes: ByteArray, maxEdge: Int): ByteArray? =
        MemoryCacheImageInputStream(ByteArrayInputStream(bytes)).use { input ->
            val decoder = ImageIO.getImageReaders(input).asSequence().firstOrNull() ?: return@use null
            try {
                if (decoder.formatName.lowercase() !in setOf("jpeg", "png", "webp")) return@use null
                decoder.setInput(input, true, true)
                val width = decoder.getWidth(0)
                val height = decoder.getHeight(0)
                if (width !in 1..MAX_DIMENSION || height !in 1..MAX_DIMENSION ||
                    width.toLong() * height > MAX_PIXELS) return@use null
                val scale = ceil(maxOf(width, height).toDouble() / maxEdge).toInt().coerceAtLeast(1)
                val parameters = decoder.defaultReadParam.apply { setSourceSubsampling(scale, scale, 0, 0) }
                jpeg(decoder.read(0, parameters))
            } finally {
                decoder.dispose()
            }
        }

    private fun jpeg(image: BufferedImage): ByteArray {
        val rgb = BufferedImage(image.width, image.height, BufferedImage.TYPE_INT_RGB)
        val graphics = rgb.createGraphics()
        try {
            graphics.color = Color.WHITE
            graphics.fillRect(0, 0, rgb.width, rgb.height)
            graphics.drawImage(image, 0, 0, null)
        } finally { graphics.dispose() }
        return ByteArrayOutputStream().use { out ->
            MemoryCacheImageOutputStream(out).use { output -> check(ImageIO.write(rgb, "jpeg", output)) }
            out.toByteArray()
        }
    }

    private fun uri(type: String, bytes: ByteArray) = "data:" + type + ";base64," + Base64.getEncoder().encodeToString(bytes)

    // Rebuild a static WebP from pixel chunks only. EXIF, XMP, profiles and unknown chunks may identify the author.
    private fun staticWebp(bytes: ByteArray): ByteArray? {
        if (bytes.size < 20 || String(bytes,0,4,Charsets.US_ASCII)!="RIFF" || String(bytes,8,4,Charsets.US_ASCII)!="WEBP") return null
        val chunks = ByteArrayOutputStream()
        var cursor = 12
        var pixels = false
        while (cursor < bytes.size) {
            val chunk = pixelChunk(bytes, cursor) ?: return null
            chunk.data?.let(chunks::write)
            pixels = pixels || chunk.pixels
            cursor = chunk.next
        }
        if (!pixels) return null
        return ByteArrayOutputStream().use { out ->
            out.write("RIFF".toByteArray())
            repeat(4) { out.write((chunks.size()+4) ushr (8*it) and 255) }
            out.write("WEBP".toByteArray())
            chunks.writeTo(out)
            out.toByteArray()
        }
    }

    private data class Chunk(val next: Int, val data: ByteArray?, val pixels: Boolean)

    private fun pixelChunk(bytes: ByteArray, offset: Int): Chunk? {
        if (offset > bytes.size - 8) return null
        val name = String(bytes, offset, 4, Charsets.US_ASCII)
        val length = (0..3).sumOf { (bytes[offset + 4 + it].toLong() and 255L) shl (8 * it) }
        val padded = length + length % 2
        if (padded > bytes.size - offset - 8 || name in setOf("ANIM", "ANMF")) return null
        val next = offset + 8 + padded.toInt()
        val pixels = name in setOf("VP8 ", "VP8L")
        if (!pixels && name !in setOf("VP8X", "ALPH")) return Chunk(next, null, false)
        val chunk = bytes.copyOfRange(offset, next)
        if (name == "VP8X") {
            if (length != 10L) return null
            chunk[8] = (chunk[8].toInt() and 0x10).toByte()
        }
        return Chunk(next, chunk, pixels)
    }

    // Only the visible slide in the prepared display revision is eligible. Notes and unrelated ZIP entries are never parsed.
    private fun pptx(bytes: ByteArray, index: Int): String {
        val presentation = xml(zipEntry(bytes,"ppt/presentation.xml") ?: return "")
        val rels = xml(zipEntry(bytes,"ppt/_rels/presentation.xml.rels") ?: return "").getElementsByTagNameNS("*","Relationship")
        val slide = presentation.getElementsByTagNameNS("*","sldId").item(index) as? Element ?: return ""
        val relation = slide.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")
        val target = (0 until rels.length).map { rels.item(it) as Element }.singleOrNull { it.getAttribute("Id")==relation }?.getAttribute("Target") ?: return ""
        val path = if (target.startsWith("/ppt/")) target.drop(1) else "ppt/$target"
        if (!Regex("""ppt/slides/slide[0-9]+\.xml""").matches(path)) return ""
        val text = xml(zipEntry(bytes,path) ?: return "").getElementsByTagNameNS("http://schemas.openxmlformats.org/drawingml/2006/main","t")
        return (0 until text.length).joinToString(" ") { text.item(it).textContent }.take(8000)
    }

    private fun zipEntry(bytes: ByteArray, name: String): ByteArray? = ZipInputStream(bytes.inputStream()).use { zip ->
        var remaining = 128L * 1024 * 1024
        val buffer = ByteArray(8192)
        while (remaining > 0) {
            val entry = zip.nextEntry ?: return@use null
            if (entry.name == name) {
                val result = zip.readNBytes(1024*1024+1)
                return@use result.takeIf { it.size <= 1024*1024 }
            }
            while (remaining > 0) {
                val n = zip.read(buffer)
                if (n<0) break
                remaining -= n
            }
        }
        null
    }

    private fun xml(bytes: ByteArray) = DocumentBuilderFactory.newDefaultInstance().apply {
        isNamespaceAware = true
        setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "")
        setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "")
    }.newDocumentBuilder().parse(bytes.inputStream())
}
