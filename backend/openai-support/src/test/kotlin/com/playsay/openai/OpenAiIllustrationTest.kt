package com.playsay.openai

import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.Base64
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class OpenAiIllustrationTest {
    @Test
    fun `validates actual format dimensions and pixels before storing`() {
        val valid = BufferedImage(1024, 1024, BufferedImage.TYPE_INT_RGB)
        val decoded = ImageIO.read(assertNotNull(decodeOpenAiIllustration(encoded(valid))).inputStream())
        assertEquals(1024, decoded.width)
        assertEquals(1024, decoded.height)
        assertFalse(decoded.colorModel.hasAlpha())
        assertNull(decodeOpenAiIllustration(encoded(valid, "jpeg")))
        assertNull(decodeOpenAiIllustration(encoded(BufferedImage(1024, 1023, BufferedImage.TYPE_INT_RGB))))
        val transparent = BufferedImage(1024, 1024, BufferedImage.TYPE_INT_ARGB)
        transparent.createGraphics().apply { fillRect(0, 0, 1024, 1024); dispose() }
        assertNotNull(decodeOpenAiIllustration(encoded(transparent)))
        transparent.setRGB(1023, 1023, 0)
        assertNull(decodeOpenAiIllustration(encoded(transparent)))
        assertNull(decodeOpenAiIllustration("not base64"))
        assertNull(decodeOpenAiIllustration(encoded(valid).take(120)))
    }

    private fun encoded(image: BufferedImage, format: String = "png") = ByteArrayOutputStream().use {
        ImageIO.write(image, format, it)
        Base64.getEncoder().encodeToString(it.toByteArray())
    }
}
