package com.playsay.openai

import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Base64
import javax.imageio.ImageIO
import javax.imageio.stream.MemoryCacheImageInputStream

private const val ILLUSTRATION_SIDE = 1024
private const val MAX_BASE64_LENGTH = 16 * 1024 * 1024

/** Checks the provider's requested PNG dimensions before allocating pixels and stores only opaque image data. */
fun decodeOpenAiIllustration(encoded: String): ByteArray? {
    if (encoded.length !in 1..MAX_BASE64_LENGTH) return null
    val bytes = try {
        Base64.getDecoder().decode(encoded)
    } catch (_: IllegalArgumentException) {
        return null
    }
    return try {
        val reader = ImageIO.getImageReadersByFormatName("png").next()
        val image = try {
            MemoryCacheImageInputStream(bytes.inputStream()).use { input ->
                reader.setInput(input, true, true)
                if (reader.getWidth(0) != ILLUSTRATION_SIDE || reader.getHeight(0) != ILLUSTRATION_SIDE) return null
                reader.read(0)
            }
        } finally {
            reader.dispose()
        }
        encodeOpaquePng(image)
    } catch (_: IOException) {
        null
    }
}

private fun encodeOpaquePng(image: BufferedImage): ByteArray? {
    val opaque = BufferedImage(image.width, image.height, BufferedImage.TYPE_INT_RGB)
    val row = IntArray(image.width)
    for (y in 0 until image.height) {
        image.getRGB(0, y, row.size, 1, row, 0, row.size)
        if (image.colorModel.hasAlpha() && row.any { pixel -> pixel ushr 24 != 255 }) return null
        opaque.setRGB(0, y, row.size, 1, row, 0, row.size)
    }
    return ByteArrayOutputStream().use { output ->
        ImageIO.write(opaque, "png", output)
        output.toByteArray()
    }
}
