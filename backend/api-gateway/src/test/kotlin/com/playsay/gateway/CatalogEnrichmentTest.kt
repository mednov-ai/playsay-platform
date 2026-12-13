package com.playsay.gateway

import com.playsay.gateway.config.CatalogEnrichmentLimits
import com.playsay.gateway.controller.CatalogEnrichmentController
import com.playsay.gateway.dto.CatalogCleanAssetConfirmation
import com.playsay.gateway.dto.CatalogEnrichmentEdit
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.entity.MaterialAssetEntity
import com.playsay.gateway.repo.CatalogEnrichmentValueRepo
import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.service.MaterialObjectStorage
import com.playsay.gateway.service.catalog.*
import com.playsay.gateway.service.material.OpenAiResponsesTransport
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import java.time.Clock
import java.time.Instant
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.zip.ZipOutputStream
import java.util.zip.ZipEntry
import javax.imageio.ImageIO
import kotlin.test.*

class CatalogEnrichmentTest : MaterialControllerTestFixture() {
    @Autowired private lateinit var queue: CatalogEnrichmentQueue
    @Autowired private lateinit var editor: CatalogEnrichmentController
    @Autowired private lateinit var transactionManager: PlatformTransactionManager
    @Autowired private lateinit var valueRepo: CatalogEnrichmentValueRepo
    @Autowired private lateinit var source: CatalogTeachingSource
    @Autowired private lateinit var storage: MaterialObjectStorage

    @Test
    fun `automatic publication preserves editorial decisions across reanalysis and provider downtime`() {
        val teacher = authentication(subject = "owner", role = "ROLE_TEACHER")
        val other = authentication(subject = "reader", role = "ROLE_TEACHER")
        val document = objectMapper.readTree("""{"schemaVersion":1,"pages":[{"id":"p1","title":"Exercise","blocks":[{"id":"b1","type":"text","body":"Describe an animal in English."}]}]}""")
        val material = materialCrudController.create(teacher, LessonMaterialRequest(title="Page", document=document, visibility="PUBLIC",status="PUBLISHED")).body!!
        val jdbc = JdbcTemplate(dataSource)
        val before = jdbc.queryForObject("select reserved_calls from catalog_enrichment_budget", Int::class.java)
        assertNull(queue.claim(false))
        assertEquals(before,jdbc.queryForObject("select reserved_calls from catalog_enrichment_budget", Int::class.java))
        val claim = assertNotNull(queue.claim(true))
        assertNull(queue.claim(true))
        val raw = """{"values":[{"field":"TOPIC","concept":"animals","en":"Animals","ru":"Животные","evidence":""},{"field":"LEVEL","concept":"cefr","en":"A1","ru":"A1","evidence":"Names a familiar animal.","taskQuote":"Describe"}]}"""
        val classifier = classifier(raw)
        queue.complete(claim, classifier.classify(claim.page, null))
        assertTrue(editor.list(other, material.id).any { it.pageId.isEmpty() && it.field=="LEVEL" && it.labelEn=="A1" && it.source=="AI" })
        fun revision(field: String, page: String="") = editor.list(teacher,material.id).single { it.field==field && it.pageId==page }.revision
        assertFails { editor.edit(other, material.id, CatalogEnrichmentEdit(field="LEVEL",concept="cefr",reject=true,expectedRevision="x")) }
        val correction = CatalogEnrichmentEdit(field="LEVEL",concept="cefr",labelEn="A2",labelRu="A2",expectedRevision=revision("LEVEL"))
        editor.edit(teacher, material.id, correction)
        assertFails { editor.edit(teacher, material.id, correction.copy(labelEn="C2",labelRu="C2")) }
        editor.edit(teacher, material.id, CatalogEnrichmentEdit(field="TOPIC",concept="animals",pageId="p1",reject=true,expectedRevision=revision("TOPIC","p1")))
        val row = lessonMaterialRepo.findById(material.id).orElseThrow()
        row.document = row.document.replace("an animal", "two animals")
        row.updatedAt = Instant.now()
        lessonMaterialRepo.saveAndFlush(row)
        val next = assertNotNull(queue.claim(true))
        queue.complete(next, classifier.classify(next.page,null))
        assertTrue(editor.list(other,material.id).any { it.field=="LEVEL" && it.pageId=="" && it.labelEn=="A2" && it.source=="TEACHER" })
        assertFalse(editor.list(other,material.id).any { it.concept=="animals" || it.source=="REJECTED" })
        queue.complete(claim, emptyList())
        assertNull(queue.claim(true))
    }

    @Test
    fun `unknown and marked lesson content never reaches provider`() {
        val teacher = authentication(subject="owner",role="ROLE_TEACHER")
        val material = materialCrudController.create(teacher, LessonMaterialRequest(title="Private lesson")).body!!
        val asset = materialAssetRepo.saveAndFlush(MaterialAssetEntity(materialId=material.id,kind="UPLOADED_IMAGE",provider="USER",storageKey="test-clean",metadata="""{"mimeType":"image/png","byteSize":4}"""))
        val row = lessonMaterialRepo.findById(material.id).orElseThrow()
        row.document = """{"pages":[{"id":"p","blocks":[{"type":"image","url":"material-asset:${asset.id}"},{"type":"fillGaps","items":[{"prompt":"Say hello","answer":"SECRET"}],"teacherNotes":"SECRET"}]}]}"""
        lessonMaterialRepo.saveAndFlush(row)
        assertTrue(source.extract(row).pages.single().images.isEmpty())
        val bytes = ByteArrayOutputStream().use { out ->
            ImageIO.write(BufferedImage(4,4,BufferedImage.TYPE_INT_RGB),"png",out)
            out.toByteArray()
        }
        storage.putObject("test-clean",bytes,"image/png")
        assertFails { editor.confirm(teacher,material.id,asset.id,CatalogCleanAssetConfirmation("stale")) }
        editor.confirm(teacher,material.id,asset.id,CatalogCleanAssetConfirmation(catalogDigest(bytes)))
        val page = source.extract(row).pages.single()
        assertEquals("Say hello",page.text)
        assertEquals(1,page.images.size)
        assertTrue(source.content(page.images.single()).image!!.startsWith("data:image/jpeg;base64,"))
        val lesson = scheduleController.create(teacher,ScheduledLessonRequest(scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),
            type="INDIVIDUAL",participantSubjects=emptyList())).body!!.id
        row.isLessonMaterial = true
        row.sourceMeta = """{"kind":"LIVE_LESSON_COPY","sourceLessonId":"$lesson","learner":"SECRET"}"""
        assertEquals("LESSON_PENDING",source.extract(row).reason)
        JdbcTemplate(dataSource).update("update lesson set status='COMPLETED' where id=?",lesson)
        val cleanLessonPage = source.extract(row).pages.single()
        assertTrue(cleanLessonPage.text.isEmpty())
        assertEquals(1,cleanLessonPage.images.size)
        storage.putObject("test-clean",byteArrayOf(8,7,6,5),"image/png")
        assertEquals(TeachingContent(),source.content(page.images.single()))
        row.sourceMeta = """{"kind":"LIVE_LESSON_COPY","sourceLessonId":"invalid","learner":"SECRET"}"""
        assertEquals("UNVERIFIED_ORIGIN",source.extract(row).reason)
    }

    @Test
    fun `classifier keeps unsupported categories out of values and rejects a level with no explanation`() {
        val classifier = classifier("""{"values":[]}""")
        val page = TeachingPage("p","Name these colours",emptyList())
        val imagesOnly = TeachingPage("p","",emptyList())
        assertFails { classifier("""{"values":[]}""", false).classify(page,null) }
        assertEquals(emptyList(), classifier.classify(imagesOnly,null))
        assertFails { classifier.validate(objectMapper.readTree("""{"values":[{"field":"LEVEL","concept":"cefr","en":"A1","ru":"A1","evidence":""}]}"""),"p") }
        // An unknown controlled concept never becomes a value; it is only reported as a vocabulary candidate.
        val unmapped = mutableListOf<Pair<String,String>>()
        assertEquals(emptyList(), classifier.validate(objectMapper.readTree("""{"values":[{"field":"TOPIC","concept":"invented","en":"Space","ru":"Космос","evidence":""}]}"""),"p",unmapped=unmapped))
        assertEquals(listOf("TOPIC" to "Space"), unmapped)
    }

    @Test
    fun `pilot membership limits selection and material level reports mixed evidence`() {
        val teacher = authentication(subject="owner",role="ROLE_TEACHER")
        val doc = objectMapper.readTree("""{"schemaVersion":1,"pages":[{"id":"p1","title":"One","blocks":[{"id":"b","type":"text","body":"Name an animal."}]},{"id":"p2","title":"Two","blocks":[{"id":"c","type":"text","body":"Compare and justify the differences."}]}]}""")
        materialCrudController.create(teacher,LessonMaterialRequest(title="Older unapproved",document=doc))
        val chosen = materialCrudController.create(teacher,LessonMaterialRequest(title="Pilot",document=doc)).body!!.id
        val pilot = CatalogEnrichmentQueue(JdbcTemplate(dataSource),lessonMaterialRepo,source,valueRepo,Clock.systemUTC(),CatalogEnrichmentLimits().apply { pilotMaterialIds = chosen.toString() })
        val tx = TransactionTemplate(transactionManager)
        val first = assertNotNull(tx.execute { pilot.claim(true) })
        assertEquals(chosen,first.material)
        tx.executeWithoutResult { pilot.complete(first,listOf(CatalogEnrichmentValue("p1","LEVEL","cefr","A1","A1","Names an animal","p1","AI"))) }
        val second = assertNotNull(tx.execute { pilot.claim(true) })
        tx.executeWithoutResult { pilot.complete(second,listOf(CatalogEnrichmentValue("p2","LEVEL","cefr","B1","B1","Justifies comparison","p2","AI"))) }
        val materialLevel = editor.list(teacher,chosen).single { it.pageId.isEmpty() && it.field=="LEVEL" }
        assertEquals("A1-B1",materialLevel.labelEn)
        assertContains(materialLevel.evidence,"p1")
        assertContains(materialLevel.evidence,"p2")
        assertNull(tx.execute { pilot.claim(true) })
        assertNull(CatalogEnrichmentQueue(JdbcTemplate(dataSource),lessonMaterialRepo,source,valueRepo,Clock.systemUTC(),CatalogEnrichmentLimits().apply { pilotMaterialIds = "invalid" }).claim(true))
    }

    @Test
    fun `picture without task language cannot justify CEFR`() {
        val raw = """{"values":[{"field":"LEVEL","concept":"cefr","en":"B2","ru":"B2","evidence":"Looks complex","taskQuote":"invisible"}]}"""
        val classification = classifier(raw).classify(TeachingPage("image","",emptyList()),"data:image/png;base64,AA==")
        assertTrue(classification.isEmpty())
    }

    @Test
    fun `PDF without a prepared raster stays unclassified and slides expose only permitted teaching text`() {
        val pdf = CatalogDisplayContent.read(pdfFile(pages=1).bytes,"application/pdf",0)
        assertEquals(TeachingContent(),pdf)
        assertFalse("application/pdf" in CatalogTeachingSource.allowedTypes)
        val entries = mapOf(
            "ppt/presentation.xml" to """<p:sldIdLst xmlns:p="presentation" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldId r:id="second"/></p:sldIdLst>""",
            "ppt/_rels/presentation.xml.rels" to """<Relationships xmlns="rels"><Relationship Id="second" Target="slides/slide2.xml"/></Relationships>""",
            "ppt/slides/slide2.xml" to """<a:t xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">Describe your morning.</a:t>""",
            "ppt/notesSlides/notesSlide2.xml" to """<a:t xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">SECRET</a:t>""",
        )
        val pptx = ByteArrayOutputStream().use { output ->
            ZipOutputStream(output).use { zip ->
                entries.forEach { (path,xml) ->
                    zip.putNextEntry(ZipEntry(path))
                    zip.write(xml.toByteArray())
                    zip.closeEntry()
                }
            }
            output.toByteArray()
        }
        assertEquals("Describe your morning.", CatalogDisplayContent.read(pptx,CatalogDisplayContent.PPTX_MIME,0).text)
        assertEquals(TeachingContent(), CatalogDisplayContent.read(pptx,CatalogDisplayContent.PPTX_MIME,1))
    }

    @Test
    fun `classifier uses the catalog model with low reasoning and reports token usage`() {
        val requests = mutableListOf<String>()
        val usage = CatalogUsage()
        classifier("""{"values":[]}""", requests = requests, catalogModel = "gpt-6.2-sol")
            .classify(TeachingPage("p","Name these colours",emptyList()), null, usage = usage)
        val request = objectMapper.readTree(requests.single())
        assertEquals("gpt-6.2-sol", request["model"].asText())
        assertEquals("low", request["reasoning"]["effort"].asText())
        assertTrue(usage.called)
        assertTrue(usage.reported)
        assertEquals(1200L, usage.inputTokens)
        assertEquals(300L, usage.outputTokens)
        assertFails { classifier("""{"values":[]}""", reasoningEffort = "extreme") }
    }

    @Test
    fun `invented names do not cancel classification and empty results carry only a fixed reason code`() {
        val requests = mutableListOf<String>()
        fun emptyReason(raw: String): String? = CatalogUsage().also {
            classifier(raw, requests = requests).classify(TeachingPage("p", "My name ___ Mary.", emptyList()), null, usage = it)
        }.emptyReason
        val grammar = """{"field":"GRAMMAR","concept":"present-simple","en":"Present simple","ru":"Настоящее простое","evidence":""}"""
        assertNull(emptyReason("""{"withheld":"","values":[$grammar]}"""))
        assertEquals("PERSONAL_DATA", emptyReason("""{"withheld":"PERSONAL_DATA","values":[]}"""))
        // A withheld page publishes nothing even if the model also returned values.
        assertEquals("PERSONAL_DATA", emptyReason("""{"withheld":"PERSONAL_DATA","values":[$grammar]}"""))
        assertEquals("WITHHELD_OTHER", emptyReason("""{"withheld":"Mary lives here","values":[]}"""))
        assertEquals("NO_PROPOSALS", emptyReason("""{"values":[]}"""))
        assertEquals("ONLY_UNMAPPED", emptyReason("""{"values":[{"field":"TOPIC","concept":"other","en":"Space","ru":"Космос","evidence":""}]}"""))
        assertEquals("LEVEL_NOT_GROUNDED", emptyReason("""{"values":[{"field":"LEVEL","concept":"cefr","en":"A1","ru":"A1","evidence":"Simple","taskQuote":"not on the page"}]}"""))
        val system = objectMapper.readTree(requests.first())["input"][0]["content"].asText()
        assertContains(system, "invented characters")
        assertContains(system, "Never repeat a person's name")
        assertFalse(system.contains("If such content is detected, return no values"))
    }

    @Test
    fun `structure decides the activity and purpose needs one evidenced answer`() {
        fun page(blocks: String): TeachingPage {
            val teacher = authentication(subject="owner",role="ROLE_TEACHER")
            val id = materialCrudController.create(teacher, LessonMaterialRequest(title="Exercise")).body!!.id
            val row = lessonMaterialRepo.findById(id).orElseThrow()
            row.document = """{"pages":[{"id":"p","blocks":[$blocks]}]}"""
            return source.extract(row).pages.single()
        }
        val choice = page("""{"type":"matchingPairs","prompt":"Match"},{"type":"fillGaps","items":[{"prompt":"I ___ swim","gapMode":"singleChoice","options":["can","can't"],"answer":"SECRET"}]}""")
        assertTrue(choice.structured && choice.choiceOnly)
        val bank = page("""{"type":"fillGaps","items":[{"prompt":"I ___ swim","gapMode":"wordBank"}]}""")
        assertTrue(bank.choiceOnly)
        for (typed in listOf("""{"prompt":"I ___ swim"}""", """{"prompt":"I ___ swim","gapMode":"formTransform"}""")) {
            assertFalse(page("""{"type":"fillGaps","items":[$typed]}""").choiceOnly)
        }
        assertFalse(page("""{"type":"multipleChoice","prompt":"Choose"},{"type":"freeWriting","prompt":"Write"}""").choiceOnly)
        val plain = page("""{"type":"text","body":"Talk about pets"}""")
        assertFalse(plain.structured || plain.choiceOnly)

        val skill = """{"field":"SKILL","concept":"writing","en":"Writing","ru":"Письмо","evidence":""}"""
        val activity = """{"field":"ACTIVITY","concept":"role-play","en":"Role play","ru":"Ролевая игра","evidence":""}"""
        fun purpose(concept: String, evidence: String = "Chooses modal verbs") =
            """{"field":"PURPOSE","concept":"$concept","en":"x","ru":"x","evidence":"$evidence"}"""
        fun classify(page: TeachingPage, vararg values: String) =
            classifier("""{"values":[${values.joinToString(",")}]}""").classify(page, null).map { it.field to it.concept }
        assertEquals(listOf("PURPOSE" to "grammar"), classify(choice, skill, activity, purpose("grammar")))
        assertEquals(3, classify(plain, skill, activity, purpose("speaking")).size)
        assertEquals(emptyList(), classify(plain, purpose("grammar"), purpose("reading")))
        assertEquals(emptyList(), classify(plain, purpose("games")))
        assertEquals(emptyList(), classify(plain, purpose("grammar", "")))
        assertEquals("Грамматика", classifier("""{"values":[${purpose("grammar")}]}""").classify(plain, null).single().labelRu)
    }

    @Test
    fun `material purpose follows most pages then the first page and never overrides the teacher`() {
        val teacher = authentication(subject="owner",role="ROLE_TEACHER")
        val id = materialCrudController.create(teacher, LessonMaterialRequest(title="Pages")).body!!.id
        fun page(page: String, concept: String) =
            valueRepo.saveOccurrence(id, com.playsay.gateway.dto.CatalogEnrichmentValue(page,"PURPOSE",concept,concept,concept,"why",page,"AI"))
        fun stored() = JdbcTemplate(dataSource).queryForList(
            "select concept from catalog_enrichment_value where material_id=? and page_id='' and field='PURPOSE'", String::class.java, id)
        val pages = linkedSetOf("z", "a", "m")
        page("z", "reading"); page("a", "grammar")
        page("z", "speaking") // a second picture on the same page does not add another purpose
        valueRepo.refreshMaterialSummary(id, pages)
        assertEquals(listOf("reading"), stored())
        page("m", "grammar")
        valueRepo.refreshMaterialSummary(id, pages)
        assertEquals(listOf("grammar"), stored())
        editor.purpose(teacher, id, com.playsay.gateway.dto.CatalogPurposeRequest("vocabulary"))
        valueRepo.clearAutomatic(id)
        page("z", "reading")
        valueRepo.refreshMaterialSummary(id, pages)
        assertEquals(listOf("vocabulary"), stored())
        assertFails { editor.purpose(teacher, id, com.playsay.gateway.dto.CatalogPurposeRequest("games")) }
        assertFails { editor.purpose(authentication(subject="reader",role="ROLE_TEACHER"), id, com.playsay.gateway.dto.CatalogPurposeRequest("reading")) }
        assertEquals(listOf("vocabulary"), stored())
    }

    private fun classifier(
        raw: String,
        enabled: Boolean = true,
        requests: MutableList<String> = mutableListOf(),
        catalogModel: String = "",
        reasoningEffort: String = "low",
    ) = CatalogPageClassifier(
        object : OpenAiResponsesTransport {
            override fun createResponse(baseUrl:String, apiKey:String,requestBody:String):String {
                assertFalse(requestBody.contains("SECRET"))
                requests += requestBody
                val out = objectMapper.createObjectNode()
                out.putArray("output").addObject().putArray("content").addObject().put("type","output_text").put("text",raw)
                out.putObject("usage").put("input_tokens", 1200).put("output_tokens", 300)
                return out.toString()
            }
        },"openai","test","stub","local",enabled,null,catalogModel,reasoningEffort,
    )
}
