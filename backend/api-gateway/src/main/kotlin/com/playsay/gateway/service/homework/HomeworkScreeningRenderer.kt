package com.playsay.gateway.service.homework

import com.fasterxml.jackson.databind.JsonNode
import java.awt.BasicStroke
import java.awt.Color
import java.awt.Font
import java.awt.Graphics2D
import java.awt.RenderingHints
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import javax.imageio.ImageIO
import org.springframework.stereotype.Component

private const val COORDINATE_MAX = 1_000.0
private const val MIN_FONT_PX = 14
private const val MAX_FONT_PX = 56
private const val TEXT_BOX_FILL = 0.7

/** Draws learner marks over the worksheet so the model sees handwriting and placement, not only typed text. */
@Component
class HomeworkScreeningRenderer {
    /** Returns the bounded original and the marked copy, or null when the image format cannot be decoded here. */
    fun render(bytes: ByteArray, marks: List<JsonNode>, maxSide: Int): Pair<HomeworkScreeningImage, HomeworkScreeningImage>? {
        val source = runCatching { ImageIO.read(ByteArrayInputStream(bytes)) }.getOrNull() ?: return null
        val scale = minOf(1.0, maxSide.toDouble() / maxOf(source.width, source.height))
        val width = maxOf(1, (source.width * scale).toInt())
        val height = maxOf(1, (source.height * scale).toInt())
        val original = canvas(source, width, height)
        val marked = canvas(source, width, height)
        val graphics = marked.createGraphics()
        try {
            graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
            graphics.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON)
            graphics.color = MARK_COLOR
            marks.forEach { mark -> draw(graphics, mark, width, height) }
        } finally {
            graphics.dispose()
        }
        return jpeg(original) to jpeg(marked)
    }

    private fun canvas(source: BufferedImage, width: Int, height: Int): BufferedImage {
        val image = BufferedImage(width, height, BufferedImage.TYPE_INT_RGB)
        val graphics = image.createGraphics()
        try {
            graphics.color = Color.WHITE
            graphics.fillRect(0, 0, width, height)
            graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR)
            graphics.drawImage(source, 0, 0, width, height, null)
        } finally {
            graphics.dispose()
        }
        return image
    }

    private fun draw(graphics: Graphics2D, mark: JsonNode, width: Int, height: Int) {
        fun px(value: Double, size: Int): Int = (value / COORDINATE_MAX * size).toInt()
        val strokeWidth = maxOf(2f, (mark.path("strokeWidth").asDouble(4.0) / COORDINATE_MAX * width).toFloat())
        graphics.stroke = BasicStroke(strokeWidth, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND)
        when (mark.path("kind").asText()) {
            "stroke" -> mark.path("points").items().zipWithNext().forEach { (from, to) ->
                graphics.drawLine(
                    px(from.path("x").asDouble(), width), px(from.path("y").asDouble(), height),
                    px(to.path("x").asDouble(), width), px(to.path("y").asDouble(), height),
                )
            }
            "line", "arrow" -> graphics.drawLine(
                px(mark.path("start").path("x").asDouble(), width), px(mark.path("start").path("y").asDouble(), height),
                px(mark.path("end").path("x").asDouble(), width), px(mark.path("end").path("y").asDouble(), height),
            )
            "rectangle" -> graphics.drawRect(
                px(mark.path("x").asDouble(), width), px(mark.path("y").asDouble(), height),
                px(mark.path("width").asDouble(), width), px(mark.path("height").asDouble(), height),
            )
            "ellipse" -> graphics.drawOval(
                px(mark.path("x").asDouble(), width), px(mark.path("y").asDouble(), height),
                px(mark.path("width").asDouble(), width), px(mark.path("height").asDouble(), height),
            )
            "text", "stickyNote", "mindMapNode" -> drawText(graphics, mark, width, height)
        }
    }

    private fun drawText(graphics: Graphics2D, mark: JsonNode, width: Int, height: Int) {
        val text = mark.path("text").asText().lineSequence().firstOrNull()?.trim().orEmpty()
        if (text.isEmpty()) return
        val boxHeight = mark.path("height").asDouble() / COORDINATE_MAX * height
        val fontSize = (boxHeight * TEXT_BOX_FILL).toInt().coerceIn(MIN_FONT_PX, MAX_FONT_PX)
        graphics.font = Font(Font.SANS_SERIF, Font.BOLD, fontSize)
        val x = (mark.path("x").asDouble() / COORDINATE_MAX * width).toInt()
        val y = (mark.path("y").asDouble() / COORDINATE_MAX * height).toInt()
        graphics.drawString(text, x, y + graphics.fontMetrics.ascent)
    }

    private fun jpeg(image: BufferedImage): HomeworkScreeningImage {
        val output = ByteArrayOutputStream()
        ImageIO.write(image, "jpg", output)
        return HomeworkScreeningImage("image/jpeg", output.toByteArray())
    }

    private companion object {
        val MARK_COLOR = Color(0xE6, 0x00, 0x7A)
    }
}
