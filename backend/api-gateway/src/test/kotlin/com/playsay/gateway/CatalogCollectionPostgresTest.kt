package com.playsay.gateway

import com.playsay.gateway.controller.CatalogCollectionController
import com.playsay.gateway.dto.CatalogBulkEdit
import com.playsay.gateway.dto.CatalogConfirmRequest
import com.playsay.gateway.dto.CatalogSearchFeedback
import com.playsay.gateway.dto.CatalogStudyCopyRequest
import com.playsay.gateway.dto.CatalogTitleDecision
import com.playsay.gateway.dto.CatalogVocabularyDecision
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.service.TeacherMaterialCatalogService
import com.playsay.gateway.service.catalog.CatalogPageClassifier
import com.playsay.gateway.service.catalog.CatalogTitleRules
import com.playsay.gateway.service.catalog.CatalogTitles
import com.playsay.gateway.service.catalog.CatalogVocabulary
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.server.ResponseStatusException

@EnabledIfEnvironmentVariable(named = "CATALOG_TEST_POSTGRES_URL", matches = ".+")
class CatalogCollectionPostgresTest : MaterialControllerTestFixture() {
    @Autowired lateinit var catalog: TeacherMaterialCatalogService
    @Autowired lateinit var collection: CatalogCollectionController
    @Autowired lateinit var governance: com.playsay.gateway.controller.CatalogCollectionAdminController
    @Autowired lateinit var vocabulary: CatalogVocabulary
    @Autowired lateinit var titles: CatalogTitles
    @Autowired lateinit var classifier: CatalogPageClassifier
    private val teacher get() = authentication("teacher-1", role = "ROLE_TEACHER")
    private val other get() = authentication("teacher-two", username = "teacher.two", role = "ROLE_TEACHER")
    private val admin get() = authentication("admin-1", username = "admin.one", role = "ROLE_ADMIN")
    private val sql get() = JdbcTemplate(dataSource)
    private val actor get() = appUserRepo.findByKeycloakSubject("teacher-1")!!.id

    @BeforeEach
    fun resetCollectionState() {
        sql.update("delete from catalog_vocabulary_candidate")
        sql.update("delete from catalog_vocabulary_decision")
        sql.update("delete from catalog_search_miss")
        sql.update("delete from catalog_vocabulary where concept like 'test-%'")
        sql.update("update catalog_vocabulary set synonyms='animal|pets|питомцы|звери' where field='TOPIC' and concept='animals'")
        sql.update("update catalog_vocabulary set synonyms='еда|продукты|питание|meals' where field='TOPIC' and concept='food'")
    }

    private fun material(title: String, tags: List<String> = emptyList(), auth: org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken = teacher, public: Boolean = false) =
        materialCrudController.create(auth, LessonMaterialRequest(title = title, topicTags = tags, status = "PUBLISHED",
            visibility = if (public) "PUBLIC" else "PRIVATE")).body!!.id

    private fun lesson(material: UUID, auth: org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken = teacher) =
        scheduleController.create(auth, ScheduledLessonRequest(materialId = material, scheduledStart = activeLessonStart(),
            scheduledEnd = activeLessonEnd(), type = "INDIVIDUAL", participantSubjects = listOf("student-1"))).body!!.id

    /** Marks the current revision as classified, so automatic values count as current. */
    private fun classified(id: UUID, signature: String = "sig") = sql.update(
        """insert into catalog_enrichment_job(material_id,observed_at,classifier_version,signature,state,next_at,page_cursor)
           select id,updated_at,'v1',?,'DONE',now(),0 from lesson_material where id=?""", signature, id)

    private fun value(id: UUID, field: String, concept: String, en: String, ru: String = en, source: String = "AI", page: String = "") =
        sql.update("insert into catalog_enrichment_value values (?,?,?,?,?,?,'clue','',?)", id, page, field, concept, en, ru, source)

    private fun search(text: String, auth: org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken = teacher) =
        catalog.list(auth, MaterialCatalogQuery(category = "ALL", query = text))

    @Test
    fun `classifier keeps unknown concepts as candidates and editors merge them into the vocabulary`() {
        val unmapped = mutableListOf<Pair<String, String>>()
        val values = classifier.validate(objectMapper.readTree(
            """{"values":[{"field":"TOPIC","concept":"other","en":"Dinosaurs","ru":"Динозавры","evidence":""},
               {"field":"SKILL","concept":"speaking","en":"Speaking","ru":"Говорение","evidence":""}]}"""), "p", unmapped = unmapped)
        assertEquals(listOf("speaking"), values.map { it.concept })
        assertEquals(listOf("TOPIC" to "Dinosaurs"), unmapped)
        unmapped.forEach { (field, term) -> vocabulary.recordCandidate(field, term) }
        vocabulary.recordCandidate("TOPIC", "Dinosaurs")
        val pets = material("Pets")
        value(pets, "TOPIC", "animals", "Animals", "Животные")
        classified(pets)
        assertTrue(search("dinosaurs").items.none { it.id == pets })
        val candidate = governance.candidates(admin).single { it.term == "dinosaurs" }
        assertEquals("CLASSIFIER" to 2, candidate.source to candidate.repeatCount)
        // No new filter value appears before an editor decides.
        assertTrue(vocabulary.entries().none { it.concept.contains("dinosaur") })
        assertTrue(runCatching { governance.candidates(teacher) }.exceptionOrNull() is ResponseStatusException)
        governance.decide(admin, CatalogVocabularyDecision("CLASSIFIER", "TOPIC", "dinosaurs", "MERGE", targetConcept = "animals"))
        assertTrue(search("dinosaurs").items.any { it.id == pets })
        assertTrue(governance.candidates(admin).none { it.term == "dinosaurs" })

        // Two legacy free tags meaning the same thing end under one topic; the stored tags stay as they were.
        val snacks = material("Snacks", listOf("Food & drinks"))
        val lunch = material("Lunch", listOf("Snacks"))
        val tags = governance.candidates(admin).filter { it.source == "FREE_TAG" }.map { it.term }
        assertTrue("food-drinks" in tags && "snacks" in tags)
        for (term in listOf("food-drinks", "snacks")) {
            governance.decide(admin, CatalogVocabularyDecision("FREE_TAG", "TOPIC", term, "MERGE", targetConcept = "food"))
        }
        val food = catalog.list(teacher, MaterialCatalogQuery(category = "ALL", topic = "food")).items.map { it.id }.toSet()
        assertEquals(setOf(snacks, lunch), food)
        assertEquals("""["food-drinks"]""", sql.queryForObject("select topic_tags from lesson_material where id=?", String::class.java, snacks))

        // Accepting a search candidate creates a new entry with its own code; renaming keeps that code.
        governance.decide(admin, CatalogVocabularyDecision("SEARCH", null, "space", "ACCEPT", targetField = "TOPIC",
            labelEn = "Test space", labelRu = "Космос"))
        val renamed = governance.rename(admin, "TOPIC", "test-space", com.playsay.gateway.dto.CatalogVocabularyRename("Test outer space", "Космос"))
        assertEquals("test-space" to "Test outer space", renamed.concept to renamed.labelEn)
    }

    @Test
    fun `uninformative titles receive a suggestion that can be accepted or rejected`() {
        for (title in listOf("page_04", "IMG_1234", "Unit 4", "", "  ", "scan 2.pdf", "Страница 3", "Копия")) {
            assertTrue(CatalogTitleRules.uninformative(title), title)
        }
        for (title in listOf("Food vocabulary – shopping role-play", "Animals", "Unit 4 · At the zoo")) {
            assertFalse(CatalogTitleRules.uninformative(title), title)
        }
        val scan = material("page_04")
        val named = material("Food vocabulary – shopping role-play")
        for (id in listOf(scan, named)) {
            value(id, "TOPIC", "animals", "Animals", "Животные")
            value(id, "ACTION", "ask-can-it-fly", "Asks Can it fly? questions", "Задаёт вопросы Can it fly?")
            classified(id)
            titles.refresh(id, if (id == scan) "page_04" else "Food vocabulary – shopping role-play", "sig")
        }
        val found = search("page_04").items
        assertEquals(scan, found.first().id)
        assertEquals("Animals: asks Can it fly? questions", found.first().suggestedTitle?.labelEn)
        assertNull(search("Food vocabulary").items.single { it.id == named }.suggestedTitle)

        val planned = lesson(scan)
        val accepted = collection.title(teacher, scan, CatalogTitleDecision("ACCEPT", "page_04", "Animals: asks Can it fly? questions"))
        assertEquals("Animals: asks Can it fly? questions", accepted["title"])
        val renamed = search("Can it fly").items.single { it.id == scan }
        assertNull(renamed.suggestedTitle)
        // Automatic values stay current after the rename, and the lesson still uses the same material.
        assertTrue(renamed.values.any { it.field == "TOPIC" && it.source == "AI" })
        assertEquals(scan, sql.queryForObject("select material_id from lesson where id=?", UUID::class.java, planned))
        // A stale title is refused.
        assertTrue(runCatching { collection.title(teacher, scan, CatalogTitleDecision("EDIT", "page_04", "Other")) }
            .exceptionOrNull() is ResponseStatusException)

        val photo = material("IMG_1234")
        value(photo, "TOPIC", "animals", "Animals", "Животные")
        value(photo, "ACTION", "describe", "Describes a pet", "Описывает питомца")
        classified(photo)
        titles.refresh(photo, "IMG_1234", "sig")
        collection.title(teacher, photo, CatalogTitleDecision("REJECT", "IMG_1234"))
        titles.refresh(photo, "IMG_1234", "sig")
        assertNull(search("IMG_1234").items.single().suggestedTitle)
        assertTrue(runCatching { collection.title(other, photo, CatalogTitleDecision("REJECT", "IMG_1234")) }.isFailure)
        // Changed content may receive a new suggestion.
        sql.update("update catalog_enrichment_job set signature='sig2' where material_id=?", photo)
        titles.refresh(photo, "IMG_1234", "sig2")
        assertEquals("Animals: describes a pet", search("IMG_1234").items.single().suggestedTitle?.labelEn)
    }

    @Test
    fun `review lists the editor's most used unconfirmed materials and confirms them in one action`() {
        val busy = material("Busy sheet")
        val some = material("Some sheet")
        val never = material("Never sheet")
        for (id in listOf(busy, some, never)) {
            value(id, "TOPIC", "animals", "Animals", "Животные")
            value(id, "SKILL", "speaking", "Speaking", "Говорение")
            classified(id)
        }
        fun used(id: UUID, times: Int) = repeat(times) {
            sql.update("insert into material_catalog_usage(id,teacher_id,lesson_id,material_id,last_used_at) values (?,?,?,?,now())",
                UUID.randomUUID(), actor, lesson(id), id)
        }
        used(busy, 3)
        used(some, 1)
        val review = MaterialCatalogQuery(category = "ALL", mode = "REVIEW")
        assertEquals(listOf(busy, some, never), catalog.list(teacher, review).items.map { it.id })
        assertTrue(catalog.list(teacher, review).items.all { it.unconfirmed })
        assertTrue(catalog.list(other, review).items.isEmpty())

        val current = editorValues(busy)
        assertTrue(runCatching { collection.confirm(teacher, busy, CatalogConfirmRequest(current.drop(1))) }.isFailure)
        val confirmed = collection.confirm(teacher, busy, CatalogConfirmRequest(current))
        assertTrue(confirmed.all { it.source == "TEACHER" })
        assertEquals(listOf(some, never), catalog.list(teacher, review).items.map { it.id })
        assertEquals(2, sql.queryForObject("select count(*) from catalog_enrichment_value where material_id=? and edited_by=?",
            Int::class.java, busy, actor))
        // Confirmed values outrank a later reanalysis.
        sql.update("update catalog_enrichment_job set observed_at=observed_at-interval '1 day' where material_id=?", busy)
        assertTrue(search("Busy sheet").items.single().values.all { it.source == "TEACHER" })
    }

    @Autowired lateinit var enrichmentEditor: com.playsay.gateway.service.catalog.CatalogEnrichmentEditor
    private fun editorValues(id: UUID) = enrichmentEditor.list(teacher, id).filter { it.source == "AI" }.map { it.revision }

    @Test
    fun `bulk correction changes only editable materials and reports the rest`() {
        val mine = (1..8).map { material("Mine $it") }
        val shared = (1..2).map { material("Shared $it", auth = other, public = true) }
        val add = CatalogBulkEdit(mine + shared, "TOPIC", "ADD", "food")
        val first = collection.bulk(teacher, add)
        assertEquals(8 to 2, first.changed.size to first.skipped.size)
        assertEquals(shared.toSet(), first.skipped.toSet())
        val again = collection.bulk(teacher, add)
        assertEquals(Triple(0, 8, 2), Triple(again.changed.size, again.unchanged.size, again.skipped.size))
        assertEquals(mine.toSet(), catalog.list(teacher, MaterialCatalogQuery(category = "ALL", topic = "food")).items.map { it.id }.toSet())

        val replace = collection.bulk(teacher, CatalogBulkEdit(mine.take(3), "TOPIC", "REPLACE", "food", "animals"))
        assertEquals(3, replace.changed.size)
        assertEquals(mine.take(3).toSet(), catalog.list(teacher, MaterialCatalogQuery(category = "ALL", topic = "animals")).items.map { it.id }.toSet())
        val removed = collection.bulk(teacher, CatalogBulkEdit(mine, "TOPIC", "REMOVE", "food"))
        assertEquals(5 to 3, removed.changed.size to removed.unchanged.size)
        assertTrue(catalog.list(teacher, MaterialCatalogQuery(category = "ALL", topic = "food")).items.isEmpty())

        // A refused request changes nothing.
        assertTrue(runCatching { collection.bulk(teacher, CatalogBulkEdit(mine, "TOPIC", "ADD", "invented")) }.isFailure)
        assertTrue(runCatching { collection.bulk(teacher, CatalogBulkEdit(emptyList(), "TOPIC", "ADD", "food")) }.isFailure)
        assertEquals(0, sql.queryForObject("select count(*) from catalog_enrichment_value where concept='invented'", Int::class.java))
    }

    private fun copy(lessonId: UUID, sourceMeta: String, pages: Int, title: String, owner: UUID = actor): UUID {
        val id = UUID.randomUUID()
        val document = """{"schemaVersion":1,"pages":[${(1..pages).joinToString(",") { """{"id":"p$it","title":"Page $it","blocks":[]}""" }}]}"""
        sql.update("""insert into lesson_material(id,owner_teacher_user_id,title,cefr_level,document,source_meta,scoring_rubric,is_lesson_material,
            lesson_material_category_set,status,visibility,created_at,updated_at) values (?,?,?,'A2',?,?,'{}',true,true,'PUBLISHED','PRIVATE',now(),now())""",
            id, owner, title, document, """{"kind":"LIVE_LESSON_COPY","sourceLessonId":"$lessonId",$sourceMeta}""")
        return id
    }

    @Test
    fun `lesson copies group under their first accessible study source`() {
        val source = material("Weather worksheet")
        val base = sql.queryForObject("select page_count from material_catalog_text where material_id=?", Int::class.java, source)!!
        val lessons = (1..3).map { lesson(source) }
        val first = copy(lessons[0], """"sourceMaterialId":"$source"""", base + 1, "Weather worksheet")
        val second = copy(lessons[1], """"sourceMaterialId":"$source"""", base + 2, "Weather worksheet")
        // A copy made from an earlier lesson copy still belongs to the study worksheet.
        val nested = copy(lessons[2], """"sourceMaterialId":"$first","sourceMeta":{"kind":"LIVE_LESSON_COPY","sourceMaterialId":"$source"}""", base + 2, "Weather worksheet")
        val outsider = copy(lessons[0], """"sourceMaterialId":"$source"""", base + 1,
            "Weather worksheet", run { material("Other plan", auth = other); appUserRepo.findByKeycloakSubject("teacher-two")!!.id })
        sql.update("insert into material_catalog_usage(id,teacher_id,lesson_id,material_id,last_used_at) values (?,?,?,?,now())",
            UUID.randomUUID(), actor, lessons[0], first)

        val result = search("Weather worksheet")
        assertEquals(1, result.total)
        val card = result.items.single()
        assertEquals(source, card.id)
        assertEquals(setOf(first, second, nested), card.copies.map { it.materialId }.toSet())
        assertEquals(3, card.lessonCount)
        assertEquals(mapOf(first to 1, second to 2, nested to 2), card.copies.associate { it.materialId to it.addedPages })
        assertTrue(card.copies.none { it.materialId == outsider })
        assertEquals(1, card.useCount)
        assertEquals(listOf(source), catalog.list(teacher, MaterialCatalogQuery(category = "ALL", mode = "RECENT")).items.map { it.id })
        // Study before lesson material with equal relevance.
        assertEquals(source, catalog.list(teacher, MaterialCatalogQuery(category = "ALL", query = "Weather")).items.first().id)
        // A source that is archived no longer gathers its copies and reveals nothing about itself.
        sql.update("update lesson_material set status='ARCHIVED' where id=?", source)
        val separate = search("Weather worksheet").items
        assertEquals(setOf(first, second, nested), separate.map { it.id }.toSet())
        assertTrue(separate.all { it.copies.isEmpty() })
    }

    @Test
    fun `a lesson page saved to study materials is a clean independent copy`() {
        val source = material("Farm worksheet")
        val lessonId = lesson(source)
        val lessonCopy = copy(lessonId, """"sourceMaterialId":"$source"""", 3, "Farm worksheet")
        val before = sql.queryForMap("select document,updated_at,is_lesson_material from lesson_material where id=?", lessonCopy)
        val saved = collection.studyCopy(teacher, lessonCopy, CatalogStudyCopyRequest("p3"))
        val row = sql.queryForMap("select document,source_meta,is_lesson_material,owner_teacher_user_id from lesson_material where id=?", saved.id)
        assertEquals(false, row["is_lesson_material"])
        assertEquals(actor, row["owner_teacher_user_id"])
        assertEquals(listOf("p3"), objectMapper.readTree(row["document"] as String).path("pages").map { it.path("id").asText() })
        assertFalse((row["source_meta"] as String).contains(lessonId.toString()))
        assertEquals(before, sql.queryForMap("select document,updated_at,is_lesson_material from lesson_material where id=?", lessonCopy))
        // The saved copy is its own study result, not grouped under the source.
        assertTrue(search("Farm worksheet · Page 3").items.any { it.id == saved.id })
        assertTrue(runCatching { collection.studyCopy(teacher, source, CatalogStudyCopyRequest()) }.isFailure)
        assertTrue(runCatching { collection.studyCopy(other, lessonCopy, CatalogStudyCopyRequest()) }.isFailure)
    }

    @Test
    fun `searches without results are counted without identities and the inventory changes nothing`() {
        material("page_04")
        material("Real title")
        catalog.list(teacher, MaterialCatalogQuery(category = "ALL", query = "  Weather   Forecast ", entryPoint = "LIBRARY"))
        catalog.list(admin, MaterialCatalogQuery(category = "ALL", query = "weather forecast", entryPoint = "LIBRARY"))
        catalog.list(teacher, MaterialCatalogQuery(category = "ALL", query = "teacher two", entryPoint = "LESSON"))
        catalog.list(teacher, MaterialCatalogQuery(category = "ALL", query = "mail me@example.com", entryPoint = "LESSON"))
        collection.feedback(teacher, CatalogSearchFeedback("Real", "PREPARATION"))
        val misses = governance.misses(admin)
        assertEquals(setOf(Triple("weather forecast", "NO_RESULT", 2), Triple("real", "NOT_OPENED", 1)),
            misses.map { Triple(it.term, it.kind, it.repeatCount) }.toSet())
        assertTrue(governance.candidates(admin).any { it.source == "SEARCH" && it.term == "weather forecast" })
        // Columns hold the term, entry point and counts only.
        assertEquals(setOf("term", "entry_point", "kind", "repeat_count", "first_seen", "last_seen"),
            sql.queryForList("select column_name from information_schema.columns where table_name='catalog_search_miss'", String::class.java).toSet())
        sql.update("update catalog_search_miss set last_seen=now()-interval '200 days' where term='real'")
        assertTrue(governance.misses(admin).none { it.term == "real" })

        val revisions = sql.queryForList("select updated_at from lesson_material order by id")
        val inventory = governance.inventory(admin, 180)
        assertTrue(inventory.uninformativeTitles >= 1)
        assertTrue(inventory.coverage.single { it.field == "TOPIC" }.missing >= 2)
        assertEquals(revisions, sql.queryForList("select updated_at from lesson_material order by id"))
        assertTrue(runCatching { governance.inventory(teacher, 180) }.isFailure)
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
