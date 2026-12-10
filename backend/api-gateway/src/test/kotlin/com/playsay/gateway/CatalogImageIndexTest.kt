package com.playsay.gateway

import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.repo.CatalogImageIndexRepo
import com.playsay.gateway.service.CatalogImageIndexWorker
import com.playsay.gateway.service.MaterialAssetService
import com.playsay.gateway.service.MaterialObjectStorage
import com.playsay.gateway.service.catalogImageDigest
import java.time.Clock
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate

class CatalogImageIndexTest : MaterialControllerTestFixture() {
    @Autowired lateinit var index: CatalogImageIndexRepo
    @Autowired lateinit var storage: MaterialObjectStorage
    @Autowired lateinit var assets: MaterialAssetService

    @Test
    fun `existing images copied images and changed bytes under one id have independent page occurrences`() {
        val teacher = authentication("teacher-1", "teacher.one", "ROLE_TEACHER")
        val material = materialCrudController.create(teacher, LessonMaterialRequest("Food")).body!!.id
        val bytes = byteArrayOf(3, 5, 7)
        fun append() = materialImagePageController.appendReusableImagePage(teacher, material,
            imageFile("source.png", "image/png", bytes)).body!!
        val first = append()
        val second = append()
        val sources = index.images(material).values
        val hash = catalogImageDigest(bytes)
        assertTrue(sources.size == 2 && sources.all { it.digest == hash })
        val legacy = sources.first()
        val jdbc = JdbcTemplate(dataSource)
        jdbc.update("update material_asset set catalog_sha256=null where id=?", legacy.id)

        val worker = CatalogImageIndexWorker(index, storage, Clock.systemUTC(), true)
        worker.reconcile()
        fun digests(id: UUID) = jdbc.queryForList("select digest from material_catalog_image where material_id=? order by page_position", String::class.java, id)
        assertEquals(listOf(hash, hash), digests(material))
        assertNotEquals(first.activePageId, second.activePageId)
        val copy = materialCrudController.create(teacher, LessonMaterialRequest("Food revision")).body!!.id
        val copyAsset = assets.copyAssets(material, copy, setOf(legacy.id)).getValue(legacy.id)
        assertNotEquals(legacy.id, copyAsset)
        val doc = """{"pages":[
            {"id":"worksheet","blocks":[{"type":"interactiveWorksheet","sourceAsset":"material-asset:$copyAsset"}]},
            {"id":"generated","blocks":[{"type":"generatedImage","url":"material-asset:$copyAsset"}]},
            {"id":"matching","blocks":[{"type":"matchingPairs","pairs":[{"imageUrl":"material-asset:$copyAsset"}]}]}
        ]}"""
        jdbc.update("update lesson_material set document=?,updated_at=current_timestamp where id=?", doc, copy)
        worker.reconcile()
        assertEquals(listOf(hash, hash, hash), digests(copy))

        val changed = byteArrayOf(11, 13, 17)
        val key = "fixtures/${legacy.id}/replacement"
        storage.putObject(key, changed, "image/png")
        jdbc.update("update material_asset set storage_key=?,catalog_sha256=null where id=?", key, legacy.id)
        jdbc.update("update lesson_material set updated_at=current_timestamp where id=?", material)
        worker.reconcile()
        worker.reconcile()
        assertEquals(setOf(hash, catalogImageDigest(changed)), digests(material).toSet())
        assertEquals(2, digests(material).size)
        assertEquals(listOf(hash, hash, hash), digests(copy))
    }
}
