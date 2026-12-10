package com.playsay.gateway

import java.awt.Color
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import javax.imageio.ImageIO

internal object CatalogImageSamples {
    private fun illustration(twoApples: Boolean = false): BufferedImage {
        val image = BufferedImage(96, 80, BufferedImage.TYPE_INT_RGB)
        val g = image.createGraphics()
        try {
            g.color = Color.WHITE
            g.fillRect(0, 0, 96, 80)
            fun apple(x: Int, size: Int) {
                g.color = Color(190, 32, 30)
                g.fillOval(x, 20, size, size)
                g.color = Color(40, 100, 20)
                g.fillOval(x + size / 2, 14, 14, 7)
            }
            if (twoApples) { apple(12, 28); apple(52, 34) } else apple(20, 54)
        } finally {
            g.dispose()
        }
        return image
    }

    private fun png(image: BufferedImage) = ByteArrayOutputStream().use {
        check(ImageIO.write(image, "png", it))
        it.toByteArray()
    }

    fun largeScan(): ByteArray {
        val image = BufferedImage(1120, 840, BufferedImage.TYPE_INT_RGB)
        val noise = java.util.Random(42)
        for (y in 0 until image.height) for (x in 0 until image.width) image.setRGB(x, y, noise.nextInt())
        val writer = ImageIO.getImageWritersByFormatName("png").next()
        return ByteArrayOutputStream().use { out ->
            javax.imageio.stream.MemoryCacheImageOutputStream(out).use { output ->
                writer.output = output
                try {
                    val metadata = writer.getDefaultImageMetadata(javax.imageio.ImageTypeSpecifier.createFromRenderedImage(image), writer.defaultWriteParam)
                    val root = javax.imageio.metadata.IIOMetadataNode("javax_imageio_png_1.0")
                    val text = javax.imageio.metadata.IIOMetadataNode("tEXt")
                    val entry = javax.imageio.metadata.IIOMetadataNode("tEXtEntry")
                    entry.setAttribute("keyword", "Author")
                    entry.setAttribute("value", "private-test-note")
                    text.appendChild(entry)
                    root.appendChild(text)
                    metadata.mergeTree("javax_imageio_png_1.0", root)
                    writer.write(null, javax.imageio.IIOImage(image, null, metadata), writer.defaultWriteParam)
                } finally { writer.dispose() }
            }
            out.toByteArray().also { check(it.toString(Charsets.ISO_8859_1).contains("private-test-note")) }
        }
    }

    val original = png(illustration())
    val crop = png(illustration().getSubimage(15, 8, 65, 65))
    val captioned = png(illustration().also { img ->
        val g = img.createGraphics()
        try {
            g.color = Color.BLACK
            g.drawString("apple", 3, 78)
        } finally { g.dispose() }
    })
    val secondIllustration = png(illustration(twoApples = true))
    // Synthetic recapture: change framing, tilt, resample, then re-encode the image.
    val recapture = png(BufferedImage(104, 88, BufferedImage.TYPE_INT_RGB).also { frame ->
        val g = frame.createGraphics()
        try {
            g.color = Color.LIGHT_GRAY
            g.fillRect(0, 0, frame.width, frame.height)
            g.rotate(0.05, 50.0, 40.0)
            g.drawImage(illustration(), 4, 4, 91, 75, null)
        } finally { g.dispose() }
    })
}
