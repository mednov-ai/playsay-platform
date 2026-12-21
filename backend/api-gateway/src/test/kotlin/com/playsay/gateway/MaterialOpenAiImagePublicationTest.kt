package com.playsay.gateway

import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.MaterialGenerateImagesRequest
import com.playsay.gateway.entity.MaterialAssetEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.service.MaterialObjectStorage
import com.sun.net.httpserver.HttpServer
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import javax.imageio.ImageIO
import org.junit.jupiter.api.AfterAll
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import kotlin.test.*

class MaterialOpenAiImagePublicationTest : MaterialControllerTestFixture() {
    @Autowired private lateinit var storage: MaterialObjectStorage

    @Test
    fun `legacy generated JPEG remains readable at its saved asset reference`() {
        val teacher = authentication("teacher-1", role = "ROLE_TEACHER")
        val material = materialCrudController.create(teacher, LessonMaterialRequest(title = "Legacy")).body!!
        val bytes = ByteArrayOutputStream().use { output ->
            ImageIO.write(BufferedImage(384, 384, BufferedImage.TYPE_INT_RGB), "jpeg", output)
            output.toByteArray()
        }
        val key = "material-assets/${material.id}/generated/legacy.jpg"
        storage.putObject(key, bytes, "image/jpeg")
        val asset = materialAssetRepo.save(MaterialAssetEntity(
            materialId = material.id, kind = "GENERATED_IMAGE", provider = "AI", storageKey = key,
            metadata = """{"mimeType":"image/jpeg","model":"legacy"}""",
        ))

        val content = materialAssetController.assetContent(teacher, material.id, asset.id)
        assertEquals("image/jpeg", content.headers.contentType.toString())
        assertContentEquals(bytes, content.body)
    }

    @Test
    fun `flare material image reopens and provider rejection preserves published asset`() {
        val teacher = authentication("teacher-1", role = "ROLE_TEACHER")
        val material = materialCrudController.create(teacher, LessonMaterialRequest(title = "Picture", document = objectMapper.readTree(
            """{"schemaVersion":1,"pages":[{"id":"page","blocks":[{"id":"a","type":"generatedImage","prompt":"Draw a fox"}]}]}""",
        ))).body!!
        val output = ByteArrayOutputStream()
        ImageIO.write(BufferedImage(1024, 1024, BufferedImage.TYPE_INT_RGB), "png", output)
        val encoded = Base64.getEncoder().encodeToString(output.toByteArray())
        replies.add(200 to """{"data":[{"b64_json":"$encoded"}]}""")
        val request = MaterialGenerateImagesRequest(regenerate = true)
        materialAiController.generateImages(teacher, material.id, request)
        val asset = materialAssetController.listAssets(teacher, material.id).single()
        val content = materialAssetController.assetContent(teacher, material.id, asset.id)
        assertEquals("image/png", content.headers.contentType.toString())
        val bytes = assertNotNull(content.body)
        val decoded = ImageIO.read(bytes.inputStream())
        assertEquals(1024, decoded.width)
        assertEquals(1024, decoded.height)
        assertFalse(decoded.colorModel.hasAlpha())
        val body = objectMapper.readTree(requests.remove())
        assertEquals("gpt-image-2.5-flare", body["model"].asText())
        assertEquals("opaque", body["background"].asText())
        replies.add(403 to "{}")
        assertFailsWith<ProjectResponseException> { materialAiController.generateImages(teacher, material.id, request) }
        assertEquals(asset, materialAssetController.listAssets(teacher, material.id).single())
        assertContentEquals(bytes, materialAssetController.assetContent(teacher, material.id, asset.id).body)
    }

    @AfterAll
    fun closeProvider() = server.stop(0)

    companion object {
        private val requests = LinkedBlockingQueue<String>()
        private val replies = LinkedBlockingQueue<Pair<Int, String>>()
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/v1/images/generations") { exchange ->
                exchange.use {
                    requests.add(it.requestBody.reader().readText())
                    val (status, body) = replies.remove()
                    val bytes = body.toByteArray()
                    it.sendResponseHeaders(status, bytes.size.toLong())
                    it.responseBody.write(bytes)
                }
            }
            start()
        }
        @DynamicPropertySource @JvmStatic
        fun configure(registry: DynamicPropertyRegistry) {
            registry.add("playsay.ai.provider") { "openai" }
            registry.add("playsay.ai.openai.api-key") { "fixture" }
            registry.add("playsay.ai.openai.base-url") { "http://127.0.0.1:${server.address.port}/v1" }
        }
    }
}
