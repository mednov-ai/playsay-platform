package com.playsay.gateway

import com.playsay.gateway.controller.CatalogEnrichmentController
import com.playsay.gateway.dto.CatalogCleanAssetConfirmation
import com.playsay.gateway.dto.CatalogEnrichmentEdit
import com.playsay.gateway.dto.CatalogFileDecision
import com.playsay.gateway.dto.CatalogFileDecisions
import com.playsay.gateway.dto.CatalogPurposeRequest
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.entity.MaterialAssetEntity
import com.playsay.gateway.mcp.dto.McpCatalogChange
import com.playsay.gateway.mcp.dto.McpCatalogQuery
import com.playsay.gateway.mcp.port.McpCatalog
import com.playsay.gateway.service.MaterialObjectStorage
import com.playsay.gateway.service.TeacherMaterialCatalogService
import com.playsay.gateway.service.catalog.CatalogTeachingSource
import com.playsay.gateway.service.catalog.TeachingContent
import com.playsay.gateway.service.catalog.TeachingImage
import com.playsay.gateway.service.catalog.catalogDigest
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.server.ResponseStatusException

@EnabledIfEnvironmentVariable(named = "CATALOG_TEST_POSTGRES_URL", matches = ".+")
class MaterialStorefrontPostgresTest : MaterialControllerTestFixture() {
    @Autowired lateinit var worksheets: com.playsay.gateway.mcp.port.McpMaterials
    @Autowired lateinit var mcp: McpCatalog
    @Autowired lateinit var catalog: TeacherMaterialCatalogService
    @Autowired lateinit var labels: CatalogEnrichmentController
    @Autowired lateinit var storage: MaterialObjectStorage
    @Autowired lateinit var source: CatalogTeachingSource
    private val teacher get() = authentication("teacher-1", role = "ROLE_TEACHER")
    private val other get() = authentication("teacher-two", username = "teacher.two", role = "ROLE_TEACHER")
    private val sql get() = JdbcTemplate(dataSource)

    private fun material(title: String, blocks: String = "", public: Boolean = false, auth: JwtAuthenticationToken = teacher): UUID {
        val id = materialCrudController.create(auth, LessonMaterialRequest(title = title, status = "PUBLISHED",
            visibility = if (public) "PUBLIC" else "PRIVATE")).body!!.id
        document(id, blocks)
        return id
    }

    private fun document(id: UUID, blocks: String) =
        sql.update("update lesson_material set document=? where id=?", """{"pages":[{"id":"p1","blocks":[$blocks]}]}""", id)

    private fun value(id: UUID, field: String, concept: String, label: String = concept) =
        sql.update("""insert into catalog_enrichment_value(material_id,page_id,field,concept,label_en,label_ru,evidence,evidence_page_id,source)
            values (?,'',?,?,?,?,'','','TEACHER')""", id, field, concept, label, label)

    private fun place(id: UUID, purpose: String) = labels.purpose(teacher, id, CatalogPurposeRequest(purpose))
    private fun list(mode: String, auth: JwtAuthenticationToken = teacher, change: MaterialCatalogQuery.() -> MaterialCatalogQuery = { this }) =
        catalog.list(auth, MaterialCatalogQuery(mode = mode).change())

    private fun activities(id: UUID) = labels.list(teacher, id).filter { it.field == "ACTIVITY" }.map { it.concept to it.source }.toSet()

    /** A current page picture, stored and indexed as the image worker leaves it. */
    private fun picture(id: UUID, bytes: ByteArray, kind: String = "UPLOADED_IMAGE"): UUID {
        val key = "storefront-" + UUID.randomUUID()
        val asset = materialAssetRepo.saveAndFlush(MaterialAssetEntity(materialId = id, kind = kind, provider = "USER",
            storageKey = key, metadata = """{"mimeType":"image/png","byteSize":${bytes.size}}""")).id
        storage.putObject(key, bytes, "image/png")
        sql.update("update material_asset set catalog_sha256=? where id=?", catalogDigest(bytes), asset)
        document(id, """{"type":"image","url":"material-asset:$asset"}""")
        sql.update("insert into material_catalog_image(material_id,page_id,page_position,asset_id) values (?,'p1',0,?)", id, asset)
        sql.update("delete from material_catalog_image_checkpoint where material_id=?", id)
        sql.update("insert into material_catalog_image_checkpoint(material_id,observed_at) select id,updated_at from lesson_material where id=?", id)
        return asset
    }

    private fun file(id: UUID, asset: UUID, bytes: ByteArray, decision: String = "CONFIRM") =
        CatalogFileDecision(id, asset, catalogDigest(bytes), decision)
    private fun decide(vararg files: CatalogFileDecision, auth: JwtAuthenticationToken = teacher) =
        labels.decideFiles(auth, CatalogFileDecisions(files.toList())).map { it.status }
    private fun inputs(id: UUID) = source.extract(lessonMaterialRepo.findById(id).orElseThrow()).pages.flatMap { it.images }

    @Test
    fun `reviewed MCP material moves from owned desk to filtered shelf and search`() {
        material("Shared", public = true, auth = other)
        val owner = userProfileStore.currentUserId(teacher)
        val doc = objectMapper.readTree("""{"schemaVersion":1,"pages":[{"id":"p1","title":"Exercise","blocks":[{"id":"b1","type":"text","body":"Name three fruits."}]}]}""")
        val id = worksheets.create(owner, "Market", "A2", doc, false)
        val desk = McpCatalogQuery(null, null, null, null, null, null, null, 0, true)
        assertEquals(listOf(id), mcp.search(owner, desk).map { it.materialId })
        assertEquals(id, mcp.search(owner, desk.copy(unsorted = false, level = "A2")).single().materialId)
        val review = mcp.review(owner, id)
        mcp.apply(owner, id, McpCatalogChange(review.revision, "grammar", "A2", mapOf("TOPIC" to "food", "GRAMMAR" to "countability")))
        assertTrue(mcp.search(owner, desk).isEmpty())
        assertEquals(id, list("SHELF") { copy(purpose = "grammar", level = "A2", grammar = "countability") }.items.single().id)
        val filtered = desk.copy(unsorted = false, purpose = "grammar", grammar = "countability", topic = "food", level = "A2")
        assertEquals(id, mcp.search(owner, filtered).single().materialId)
        assertTrue(list("SHELF", other).items.none { it.id == id })
    }

    @Test
    fun `activity follows blocks on every write and respects teacher decisions`() {
        val id = material("Mixed", """{"type":"matchingPairs","prompt":"Match"},{"type":"fillGaps","items":[]}""")
        assertEquals(setOf("matching" to "STRUCTURE", "gap-fill" to "STRUCTURE"), activities(id))
        assertTrue(list("SEARCH") { copy(activity = "matching") }.items.any { it.id == id })
        assertTrue(list("SEARCH") { copy(activity = "gap-fill") }.items.any { it.id == id })
        assertFalse(list("SEARCH").items.single { it.id == id }.unconfirmed)
        val gap = labels.list(teacher, id).single { it.concept == "gap-fill" }
        labels.edit(teacher, id, CatalogEnrichmentEdit(field = "ACTIVITY", concept = "gap-fill", reject = true, expectedRevision = gap.revision))
        document(id, """{"type":"fillGaps","items":[]},{"type":"multipleChoice","items":[]},{"type":"flashcards","cards":[]}""")
        assertEquals(setOf("gap-fill" to "REJECTED", "quiz" to "STRUCTURE", "flashcards" to "STRUCTURE"), activities(id))
        document(id, """{"type":"text","body":"Read"}""")
        assertEquals(setOf("gap-fill" to "REJECTED"), activities(id))
    }

    @Test
    fun `shelf shows sorted study materials with department counts and the desk keeps the rest`() {
        val modals = material("Modals", """{"type":"fillGaps","prompt":"Choose","items":[{"prompt":"I ___ swim","answer":"hidden-answer"}]}""")
        val tenses = material("Tenses")
        val pets = material("Pets")
        val unsorted = material("Scan")
        val foreign = material("Public of another teacher", public = true, auth = other)
        val lesson = material("Lesson sheet")
        listOf(modals, tenses, lesson).forEach { place(it, "grammar") }
        place(pets, "vocabulary")
        sql.update("update lesson_material set is_lesson_material=true where id=?", lesson)
        value(modals, "GRAMMAR", "modals"); value(modals, "LEVEL", "cefr", "A1")
        value(tenses, "GRAMMAR", "past-simple"); value(tenses, "LEVEL", "cefr", "A1")
        sql.update("update lesson_material set updated_at=now()+interval '1 hour' where id=?", pets)

        val shelf = list("SHELF")
        assertEquals(setOf(modals, tenses, pets), shelf.items.map { it.id }.toSet())
        assertEquals(pets, shelf.items.first().id)
        val counts = mapOf("grammar" to 2, "vocabulary" to 1)
        assertEquals(counts, shelf.departments.associate { it.purpose to it.count })
        val grammar = list("SHELF") { copy(purpose = "grammar") }
        assertEquals(setOf(modals, tenses), grammar.items.map { it.id }.toSet())
        assertEquals(counts, grammar.departments.associate { it.purpose to it.count })
        assertEquals(setOf("modals", "past-simple"), grammar.facets.filter { it.field == "GRAMMAR" }.map { it.concept }.toSet())
        assertEquals(modals, list("SHELF") { copy(purpose = "grammar", level = "A1", grammar = "modals") }.items.single().id)
        assertEquals("Choose\nI ___ swim", shelf.items.single { it.id == modals }.excerpt)
        assertEquals(emptyList(), list("SHELF", other).items)

        val desk = list("UNSORTED")
        assertEquals(unsorted, desk.items.single().id)
        assertEquals("PENDING_ANALYSIS", desk.items.single().unsortedReason)
        assertEquals(foreign, list("UNSORTED", other).items.single().id)
        assertTrue(list("SEARCH") { copy(query = "Scan") }.items.any { it.id == unsorted })
        place(unsorted, "speaking")
        assertEquals(0, list("UNSORTED").total)
        place(unsorted, "reading")
        assertEquals(listOf("reading"), list("SHELF").items.single { it.id == unsorted }.values.filter { it.field == "PURPOSE" }.map { it.concept })
        assertFailsWith<ResponseStatusException> { labels.purpose(other, unsorted, CatalogPurposeRequest("reading")) }
        assertFailsWith<ResponseStatusException> { list("SHELF") { copy(purpose = "games") } }
        assertFailsWith<ResponseStatusException> { list("SHELF", authentication("student-1", role = "ROLE_STUDENT")) }
    }

    @Test
    fun `each picture in a batch is decided on its own and excluded content never becomes input`() {
        val clean = material("Clean"); val marked = material("Marked"); val changed = material("Changed"); val copy = material("Copy")
        val foreign = material("Foreign", auth = other)
        val a = byteArrayOf(1, 1); val b = byteArrayOf(2, 2); val c = byteArrayOf(3, 3)
        val cleanId = picture(clean, a); val markedId = picture(marked, b); val changedId = picture(changed, c)
        val copyId = picture(copy, b); val foreignId = picture(foreign, a)
        assertTrue(list("UNSORTED").items.all { it.unsortedReason == "AWAITING_CONFIRMATION" && it.pictures.single().state == "AWAITING" })
        labels.confirm(teacher, copy, copyId, CatalogCleanAssetConfirmation(catalogDigest(b)))
        assertEquals(1, inputs(copy).size)

        assertEquals(listOf("CONFIRMED", "EXCLUDED", "CHANGED", "UNAVAILABLE"), decide(file(clean, cleanId, a),
            file(marked, markedId, b, "EXCLUDE"), file(changed, changedId, a), file(foreign, foreignId, a)))
        assertEquals(1, inputs(clean).size)
        // The exclusion also covers the earlier confirmation of a copy with the same content.
        assertTrue(inputs(marked).isEmpty() && inputs(changed).isEmpty() && inputs(copy).isEmpty() && inputs(foreign).isEmpty())
        val key = sql.queryForObject("select storage_key from material_asset where id=?", String::class.java, copyId)!!
        assertEquals(TeachingContent(), source.content(TeachingImage(key, "image/png", catalogDigest(b))))
        assertEquals(listOf("BLOCKED"), decide(file(copy, copyId, b)))
        val desk = list("UNSORTED").items.associate { it.id to (it.unsortedReason to it.pictures.single().state) }
        assertEquals("EXCLUDED" to "EXCLUDED", desk[marked])
        assertEquals("EXCLUDED" to "EXCLUDED", desk[copy])
        assertEquals("AWAITING_CONFIRMATION" to "AWAITING", desk[changed])
        assertEquals("PENDING_ANALYSIS" to "CONFIRMED", desk[clean])

        assertFailsWith<ResponseStatusException> { labels.restore(other, marked, markedId) }
        labels.restore(teacher, copy, copyId)
        assertEquals("AWAITING", list("UNSORTED").items.single { it.id == marked }.pictures.single().state)
        assertTrue(inputs(marked).isEmpty())
        assertEquals(listOf("CONFIRMED"), decide(file(marked, markedId, b)))
        assertEquals(1, inputs(marked).size)
    }

    @Test
    fun `a batch is limited to twelve distinct pictures and leaves documents to their own review`() {
        val id = material("Document")
        val bytes = byteArrayOf(9)
        val asset = picture(id, bytes, "DOCUMENT_DISPLAY")
        assertEquals("AWAITING_CONFIRMATION", list("UNSORTED").items.single().unsortedReason)
        assertEquals(listOf("UNAVAILABLE"), decide(file(id, asset, bytes)))
        assertFailsWith<ResponseStatusException> { decide() }
        assertFailsWith<ResponseStatusException> { decide(file(id, asset, bytes), file(id, asset, bytes)) }
        assertFailsWith<ResponseStatusException> { decide(*Array(13) { file(id, UUID.randomUUID(), bytes) }) }
        assertFailsWith<ResponseStatusException> { decide(file(id, asset, bytes), auth = authentication("student-1", role = "ROLE_STUDENT")) }
    }

    companion object {
        @JvmStatic @DynamicPropertySource
        fun postgres(registry: DynamicPropertyRegistry) {
            val url = requireNotNull(System.getenv("CATALOG_TEST_POSTGRES_URL"))
            require(Regex("""jdbc:postgresql://(localhost|127\.0\.0\.1):\d+/catalog_checks""").matches(url))
            registry.add("spring.datasource.url") { url }
            registry.add("spring.datasource.username") { System.getenv("CATALOG_TEST_POSTGRES_USER") }
            registry.add("spring.datasource.password") { System.getenv("CATALOG_TEST_POSTGRES_PASSWORD").orEmpty() }
            registry.add("spring.datasource.driver-class-name") { "org.postgresql.Driver" }
        }
    }
}
