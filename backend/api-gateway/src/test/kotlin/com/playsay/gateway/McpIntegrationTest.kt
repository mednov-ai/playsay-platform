package com.playsay.gateway

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.playsay.gateway.dto.*
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.mcp.client.McpSyncClient
import com.playsay.gateway.mcp.dto.*
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.service.*
import com.playsay.gateway.repo.game.HtmlGameRepository
import com.playsay.gateway.config.CatalogEnrichmentLimits
import com.playsay.gateway.entity.MaterialAssetEntity
import com.playsay.gateway.service.catalog.*
import org.springframework.jdbc.core.JdbcTemplate
import com.playsay.gateway.service.game.*
import java.time.Clock
import java.util.Base64
import java.util.UUID
import org.mockito.Mockito
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.test.context.bean.override.mockito.MockitoBean
import org.springframework.transaction.support.TransactionTemplate
import kotlin.test.*

@org.springframework.test.context.TestPropertySource(properties=["spring.datasource.url=jdbc:h2:mem:mcp-test;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"])
class McpIntegrationTest:MaterialControllerTestFixture() {
    @Autowired private lateinit var queue: CatalogEnrichmentQueue
    @Autowired private lateinit var source: CatalogTeachingSource
    @Autowired private lateinit var recipients: com.playsay.gateway.repo.AssignmentRecipientRepo
    @Autowired private lateinit var labels: com.playsay.gateway.repo.CatalogEnrichmentValueRepo
    @Autowired private lateinit var editor: com.playsay.gateway.controller.CatalogEnrichmentController
    @Autowired private lateinit var storage: com.playsay.gateway.service.MaterialObjectStorage
    @Autowired private lateinit var store:McpStore
    @Autowired private lateinit var commands: McpToolExecutor
    @Autowired private lateinit var tx:TransactionTemplate
    @Autowired private lateinit var mapper:ObjectMapper
    @Autowired private lateinit var repo:HtmlGameRepository
    @Autowired private lateinit var library:HtmlGameLibraryService
    @Autowired private lateinit var processing:HtmlGameProcessingService
    @MockitoBean private lateinit var optimizer:com.playsay.gateway.client.MaterialHtmlGameOptimizerClient
    @MockitoBean private lateinit var validator:McpSyncClient
    private val connection=UUID.randomUUID()
    private val actor get()=McpTeacher(appUserRepo.findByKeycloakSubject("teacher-1")!!.id,McpIdentity(
        connection,"test","teacher-1",setOf(CATALOG,DRAFT,PUBLISH,CONTEXT,ASSIGN,ORGANIZE,PICTURES),Long.MAX_VALUE))
    private fun call(name:String,vararg fields:Pair<String,Any>):JsonNode {
        val teacher=actor
        val args = mapper.valueToTree<ObjectNode>(fields.toMap())
        if (commands.requiresCommandId(name) && !args.has("commandId")) args.put("commandId", UUID.randomUUID().toString())
        return mapper.valueToTree(commands.execute(teacher, name, args) { teacher })
    }

    private fun JsonNode.uuid(key: String) = UUID.fromString(path(key).asText())
    private fun JsonNode.text(key: String) = path(key).asText()

    private val teacherAuth get() = authentication(subject = "teacher-1", role = "ROLE_TEACHER")
    private fun worksheet() = call("save_worksheet", "title" to "Market", "level" to "A2",
        "document" to call("get_material_schema").path("example")).uuid("materialId")
    private fun review(id: UUID) = call("get_material_for_classification", "materialId" to id)
    private fun classify(id: UUID, revision: String, cmd: UUID = UUID.randomUUID()) =
        call("classify_material", "materialId" to id, "revision" to revision, "confirmed" to true,
            "purpose" to "grammar", "grammar" to "countability", "topic" to "food", "level" to "A1-A2", "commandId" to cmd)

    @Test fun catalogCommandsUseRevisionsAndProtectTeacherDecisions() {
        val id = worksheet()
        val before = review(id)
        assertEquals("A2", before.path("labels").path("LEVEL").single().asText())
        val rev = before.text("revision")
        assertContains(before.path("prompts").toString(), "How ___ milk?")
        assertFalse(before.path("prompts").toString().contains("much"))
        assertFailsWith<ToolProblem> { call("classify_material", "materialId" to id, "revision" to rev,
            "purpose" to "grammar", "confirmed" to false) }
        assertFailsWith<ToolProblem> { call("update_material_tags", "materialId" to id, "revision" to rev,
            "grammar" to "not-in-dictionary", "confirmed" to true) }
        val cmd = UUID.randomUUID()
        val placed = classify(id, rev, cmd)
        assertEquals(placed, classify(id, rev, cmd))
        assertEquals(setOf("grammar", "countability", "cefr", "food"),
            labels.list(id, true).filter { it.source == "MCP" }.map { it.concept }.toSet())
        assertFailsWith<ToolProblem> { classify(id, rev) }
        val tagged = call("update_material_tags", "materialId" to id, "revision" to placed.text("revision"),
            "skill" to "speaking", "confirmed" to true)
        val leveled = call("suggest_material_level", "materialId" to id, "revision" to tagged.text("revision"),
            "level" to "A2", "confirmed" to true)
        assertEquals("A2", leveled.path("labels").path("LEVEL").single().asText())
        editor.purpose(teacherAuth, id, CatalogPurposeRequest("speaking"))
        assertFailsWith<ToolProblem> { classify(id, review(id).text("revision")) }
        assertEquals("speaking", review(id).path("labels").path("PURPOSE").single().asText())
        val other = materialCrudController.create(authentication(subject = "other", role = "ROLE_TEACHER"),
            LessonMaterialRequest(title = "Visible to all", status = "PUBLISHED", visibility = "PUBLIC")).body!!.id
        assertFailsWith<ToolProblem> { review(other) }
    }

    @Test fun mcpPolicySurvivesEditsAndNewClassifierAndStopsOutstandingJobs() {
        val jdbc = JdbcTemplate(dataSource)
        fun count() = jdbc.queryForObject("select reserved_calls from catalog_enrichment_budget", Int::class.java)!!
        val initial = count()
        val id = worksheet()
        val sample = call("get_material_schema").path("example")
        materialCrudController.update(teacherAuth, id, LessonMaterialRequest(title = "Edited", document = sample,
            sourceMeta = mapper.createObjectNode().put("kind", "MANUAL").put("policy", "ALLOW")))
        assertContains(lessonMaterialRepo.findById(id).get().sourceMeta, "NO_MODEL_CALLS")
        repeat(2) { assertNull(queue.claim(true)) }
        assertEquals(initial, count())
        val control = materialCrudController.create(teacherAuth, LessonMaterialRequest(title = "Control", document = sample)).body!!.id
        val claim = assertNotNull(queue.claim(true))
        assertEquals(control, claim.material)
        assertTrue(queue.stillEligible(claim))
        assertEquals(initial + 1, count())
        call("classify_material", "materialId" to control, "revision" to review(control).text("revision"),
            "purpose" to "grammar", "confirmed" to true)
        assertFalse(queue.stillEligible(claim))
        queue.complete(claim, listOf(CatalogEnrichmentValue("p1","TOPIC","animals","Animals","Животные","","","AI")))
        assertFalse(labels.list(control, true).any { it.source == "AI" })
        editor.purpose(teacherAuth, control, CatalogPurposeRequest("speaking"))
        assertFalse(labels.managedByMcp(control))
        assertContains(lessonMaterialRepo.findById(control).get().sourceMeta, "NO_MODEL_CALLS")
        val restarted = CatalogEnrichmentQueue(jdbc, lessonMaterialRepo, source, labels, Clock.systemUTC(),
            CatalogEnrichmentLimits().apply { classifierVersion = "another-version" })
        repeat(2) { assertNull(tx.execute { restarted.claim(true) }) }
        assertEquals(initial + 1, count())
    }

    @Test fun enabledWorkerOnlySendsIndependentControlToFakeProvider() {
        val jdbc = JdbcTemplate(dataSource)
        val requests = mutableListOf<String>()
        val fake = object : com.playsay.gateway.service.material.OpenAiResponsesTransport {
            override fun createResponse(baseUrl: String, apiKey: String, requestBody: String): String {
                requests += requestBody
                val output = mapper.createObjectNode()
                output.putArray("output").addObject().putArray("content").addObject().put("type", "output_text")
                    .put("text", """{"values":[{"field":"TOPIC","concept":"animals","en":"Animals","ru":"Животные","evidence":""}]}""")
                return output.toString()
            }
        }
        val classifier = CatalogPageClassifier(fake, "openai", "test", "stub", "local", true)
        val worker = CatalogEnrichmentWorker(queue, source, classifier, io.micrometer.core.instrument.simple.SimpleMeterRegistry(), true, 4)
        fun count() = jdbc.queryForObject("select reserved_calls from catalog_enrichment_budget", Int::class.java)!!
        try {
            val before = count()
            val id = worksheet()
            repeat(2) { worker.processBatch() }
            assertEquals(0, requests.size)
            assertEquals(before, count())
            classify(id, review(id).text("revision"))
            val document = mapper.readTree("""{"schemaVersion":1,"pages":[{"id":"p1","title":"Exercise","blocks":[{"id":"b1","type":"text","body":"Describe a green turtle."}]}]}""")
            materialCrudController.create(teacherAuth, LessonMaterialRequest(title = "Control", document = document))
            repeat(2) { worker.processBatch() }
            assertContains(requests.single(), "Describe a green turtle.")
            assertFalse(requests.single().contains("Name three fruits"))
            assertEquals(before + 1, count())
        } finally {
            worker.stop()
        }
    }

    @Test fun onlyExplicitlyApprovedCurrentPicturesAreReadable() {
        val id = materialCrudController.create(teacherAuth, LessonMaterialRequest(title = "Picture")).body!!.id
        val key = "test-$id"
        val bytes = java.io.ByteArrayOutputStream().use { out ->
            javax.imageio.ImageIO.write(java.awt.image.BufferedImage(5, 5, 1), "png", out)
            out.toByteArray()
        }
        storage.putObject(key, bytes, "image/png")
        val asset = materialAssetRepo.saveAndFlush(MaterialAssetEntity(materialId = id, kind = "UPLOADED_IMAGE",
            provider = "USER", storageKey = key, metadata = """{"mimeType":"image/png","byteSize":${bytes.size}}"""))
        val row = lessonMaterialRepo.findById(id).get()
        row.document = """{"pages":[{"id":"p","blocks":[{"type":"image","url":"material-asset:${asset.id}"}]}]}"""
        lessonMaterialRepo.saveAndFlush(row)
        assertEquals(0, review(id).path("pictureCount").asInt())
        editor.confirm(teacherAuth, id, asset.id, CatalogCleanAssetConfirmation(catalogDigest(bytes)))
        val reviewed = review(id)
        assertEquals(1, reviewed.path("pictureCount").asInt())
        fun get(confirmed: Boolean) = call("get_material_picture", "materialId" to id,
            "revision" to reviewed.text("revision"), "index" to 0, "confirmed" to confirmed)
        assertFailsWith<ToolProblem> { get(false) }
        assertEquals("image/jpeg", get(true).text("mimeType"))
        storage.putObject(key, byteArrayOf(3, 4), "image/png")
        assertFailsWith<ToolProblem> { get(true) }
        storage.putObject(key, bytes, "image/png")
        val exclude = CatalogFileDecision(id, asset.id, catalogDigest(bytes), "EXCLUDE")
        assertEquals("EXCLUDED", editor.decideFiles(teacherAuth, CatalogFileDecisions(listOf(exclude))).single().status)
        assertEquals(0, review(id).path("pictureCount").asInt())
        assertFailsWith<ToolProblem> { get(true) }
    }

    @Test fun revokedCatalogWriteRollsBackPolicyAndLabels() {
        val teacher = actor
        val id = materialCrudController.create(teacherAuth, LessonMaterialRequest(title = "Own page")).body!!.id
        val args = mapper.createObjectNode().put("commandId", UUID.randomUUID().toString()).put("materialId", id.toString())
            .put("revision", review(id).text("revision")).put("purpose", "grammar").put("confirmed", true)
        assertFailsWith<ProjectResponseException> {
            commands.execute(teacher, "classify_material", args) {
                assertTrue(labels.managedByMcp(id))
                teacher.copy(identity = teacher.identity.copy(scopes = setOf(CATALOG)))
            }
        }
        assertFalse(labels.managedByMcp(id))
        assertFalse(lessonMaterialRepo.findById(id).get().sourceMeta.contains("NO_MODEL_CALLS"))
    }

    @Test fun planVersionsAndPrivacy() {
        val cmd=UUID.randomUUID()
        val plan=call("create_lesson_draft","title" to "Market","minutes" to 45,"commandId" to cmd)
        val id=plan.uuid("planId")
        assertEquals(id,call("create_lesson_draft","commandId" to cmd,"minutes" to 45,"title" to "Market").uuid("planId"))
        assertFailsWith<ToolProblem> { call("create_lesson_draft","title" to "Change","commandId" to cmd,"minutes" to 45) }
        assertFailsWith<ToolProblem> { store.read(UUID.randomUUID(),id) }
        val schema=call("get_material_schema").path("example")
        val worksheet=call("save_worksheet","title" to "Shop","level" to "A2","document" to schema)
        val saved=lessonMaterialRepo.findById(worksheet.uuid("materialId")).get()
        val result = call("search_materials", "query" to "Shop", "level" to "A2", "type" to "text")
        assertTrue(result.any { it.uuid("materialId") == saved.id && it.text("title") == saved.title })
        assertEquals("PRIVATE",saved.visibility)
        assertContains(saved.sourceMeta,"NO_MODEL_CALLS")
        val student=appUserRepo.findByKeycloakSubject("student-1")!!.id
        val draft=call("save_feedback_draft","studentId" to student,"text" to "Try again")
        assertFalse(draft.path("sent").asBoolean())
        assertEquals(0,assignmentRepo.count())
        listOf(5,15,15,10).forEachIndexed { index,minutes ->
            val ref=if(index==1) "materialId" to saved.id else "label" to "Stage $index"
            call("attach_material","planId" to id,"minutes" to minutes,"version" to index+1,ref)
        }
        val preview=call("get_lesson_preview","planId" to id)
        assertEquals(45,preview.path("total").intValue())
        assertEquals(listOf(5,15,15,10),preview.path("steps").map { it.path("minutes").asInt() })
        saved.updatedAt=java.time.Instant.now().plusSeconds(10)
        lessonMaterialRepo.saveAndFlush(saved)
        val changed=call("get_lesson_preview","planId" to id).path("steps")[1]
        assertTrue(changed.path("unavailable").asBoolean())
        assertFalse(changed.has("label"))
        call("attach_material","planId" to id,"minutes" to 5,"version" to 5,"label" to "Extra")
        assertEquals(5,call("get_lesson_preview","planId" to id).path("difference").intValue())
        assertFailsWith<ToolProblem> { call("attach_material","planId" to id,"minutes" to 5,"version" to 5,"label" to "Stale") }
        assertEquals(0,lessonRepo.count())
    }

    @Test fun chunkOrderHashAndRollback() {
        val bytes="Привет".toByteArray()
        val owner=actor.owner
        val id=call("begin_game_upload","length" to bytes.size,"sha256" to "a".repeat(64)).uuid("uploadId")
        fun chunk(index:Int)=call("put_game_chunk","uploadId" to id,"index" to index,"base64" to Base64.getEncoder().encodeToString(bytes))
        assertFailsWith<ToolProblem> { chunk(1) }
        assertEquals(chunk(0),chunk(0))
        assertFailsWith<ToolProblem> { call("upload_game","uploadId" to id) }
        assertEquals(bytes.size,store.read(owner,id).body.path("received").asInt())
        val args=mapper.createObjectNode().put("commandId",UUID.randomUUID().toString())
        assertFailsWith<ToolProblem> {
            store.write(actor,"write",args,{problem("REVOKED")}) { store.insert(owner,"rollback",mapOf("x" to 1)) }
        }
        assertEquals(0,org.springframework.jdbc.core.JdbcTemplate(dataSource).queryForList("SELECT id FROM mcp_private WHERE kind='rollback'").size)
    }

    @Test fun testedGameAndPolicy() {
        Mockito.doAnswer { invocation ->
            val html=invocation.getArgument<String>(0)
            val n=html.toByteArray().size
            HtmlGameOptimizationResult(html,"embedded-raster-v1","UNCHANGED",n,n,1,0,0,5)
        }.`when`(optimizer).optimize(Mockito.anyString())
        val params = call("list_game_templates").first { it.text("template") == "market-day" }.path("example")
        val game=call("create_game_variant","template" to "market-day","version" to 1,"seed" to 1,"parameters" to params)
        val id=game.uuid("candidateId")
        val command=UUID.randomUUID()
        fun publish(confirmed:Boolean)=call("publish_game","candidateId" to id,"commandId" to command,"title" to "Market",
            "topic" to "Shopping","level" to "A2","publicContent" to true,"confirmed" to confirmed)
        assertFailsWith<ToolProblem> { publish(true) }
        val operation=call("test_game_sync","candidateId" to id).uuid("operationId")
        Mockito.doReturn(mapper.createObjectNode().put("sha256",game.text("sha256")).put("validatorVersion",SYNC_RULES))
            .`when`(validator).request(Mockito.anyMap<String,Any>())
        McpVerification(store,tx,validator,true).poll()
        assertEquals("PASSED",call("get_operation","operationId" to operation).text("state"))
        assertFailsWith<ToolProblem> { publish(false) }
        store.saveConsent(actor.owner,connection,true)
        val stored=store.read(actor.owner,id)
        val valid=stored.body.text("html")
        stored.body.put("html",valid+" ")
        store.update(actor.owner,stored)
        assertEquals("SYNC_TEST_REQUIRED",assertFailsWith<ToolProblem> { publish(false) }.code)
        val restored=store.read(actor.owner,id)
        restored.body.put("html",valid)
        store.update(actor.owner,restored)
        assertEquals("PRIVATE_CONTENT",assertFailsWith<ToolProblem> {
            call("publish_game","candidateId" to id,"title" to "School student@example.org","topic" to "Shopping","level" to "A2","publicContent" to true)
        }.code)
        val published=publish(false)
        assertEquals(published.text("revisionId"),publish(false).text("revisionId"))
        store.saveConsent(actor.owner,connection,false)
        assertFalse(store.consent(actor.owner,connection))
        val gameId=published.uuid("gameId")
        val revision=published.uuid("revisionId")
        val catalog = call("search_games", "query" to "Market", "level" to "A2").path("items")
        assertTrue(catalog.any { it.uuid("id") == gameId && it.uuid("revisionId") == revision })
        assertTrue(repo.blocksModels(gameId))
        val teacher=authentication(subject="teacher-1",role="ROLE_TEACHER")
        val fork=library.fork(teacher,gameId,revision,UUID.randomUUID())
        assertTrue(repo.blocksModels(fork.id))
        assertFailsWith<ProjectResponseException> { processing.request(teacher,gameId,HtmlGameProcessingRequest(revision,UUID.randomUUID(),"ENRICH")) }
        assertFailsWith<ProjectResponseException> { processing.request(teacher,fork.id,HtmlGameProcessingRequest(fork.revisionId,UUID.randomUUID(),"ADAPT")) }
        val html=call("get_game_source","gameId" to gameId,"revisionId" to revision).text("html")
        assertFailsWith<ToolProblem> { call("fork_game","gameId" to gameId,"revisionId" to revision,"html" to html+" ") }
        assertEquals(0,lessonRepo.count())
        val scheduled=lessonRepo.saveAndFlush(com.playsay.gateway.entity.LessonEntity(teacherUserId=actor.owner,
            scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),type="INDIVIDUAL",status="SCHEDULED",workMode="SHARED"))
        lessonParticipantRepo.saveAndFlush(com.playsay.gateway.entity.LessonParticipantEntity(lessonId=scheduled.id,studentUserId=appUserRepo.findByKeycloakSubject("student-1")!!.id))
        val attachCommand=UUID.randomUUID()
        fun attach()=call("attach_game_to_lesson","commandId" to attachCommand,"lessonId" to scheduled.id,
            "gameId" to gameId,"revisionId" to revision,"expectedAssignment" to "NONE")
        val material=attach().uuid("materialId")
        assertEquals(material,attach().uuid("materialId"))
        assertEquals(1,lessonMaterialRepo.count())
        val copy=lessonMaterialRepo.findById(material).get()
        assertContains(copy.sourceMeta,"NO_MODEL_CALLS")
        assertContains(copy.document,revision.toString())
        assertEquals("SCHEDULED",lessonRepo.findById(scheduled.id).get().status)
        val next=call("create_game_variant","template" to "market-day","version" to 1,"seed" to 2,"parameters" to params)
        val nextId=next.uuid("candidateId")
        val nextOperation=call("test_game_sync","candidateId" to nextId).uuid("operationId")
        Mockito.doReturn(mapper.createObjectNode().put("sha256",next.text("sha256")).put("validatorVersion",SYNC_RULES))
            .`when`(validator).request(Mockito.anyMap<String,Any>())
        McpVerification(store,tx,validator,true).poll()
        assertEquals("PASSED",call("get_operation","operationId" to nextOperation).text("state"))
        fun revise(version:Long)=call("publish_game_revision","candidateId" to nextId,"gameId" to gameId,
            "expectedVersion" to version,"title" to "Market 2","topic" to "Shopping","level" to "A2","confirmed" to true,"publicContent" to true)
        val oldVersion=published.path("version").asLong()
        assertFailsWith<ToolProblem> { revise(oldVersion+1) }
        val revised=revise(oldVersion)
        assertEquals(oldVersion+1,revised.path("version").asLong())
        assertNotEquals(revision,revised.uuid("revisionId"))
        assertEquals(html,call("get_game_source","gameId" to gameId,"revisionId" to revision).text("html"))
    }

    @Test
    @org.springframework.transaction.annotation.Transactional
    fun summaryCountsOnlyAuthorizedEvidenceAndDistinguishesZero() {
        val learner = appUserRepo.findByKeycloakSubject("student-1")!!.id
        val second = appUserRepo.findByKeycloakSubject("student-2")!!.id
        fun summary() = call("get_student_learning_summary", "studentId" to learner)
        assertFalse(summary().path("hasEvidence").asBoolean())
        val assignment = assignmentRepo.saveAndFlush(com.playsay.gateway.entity.AssignmentEntity(
            teacherUserId = actor.owner, title = "PRIVATE", type = "TEXT", instructions = "PRIVATE",
        ))
        fun record(student: UUID, accuracy: String) {
            recipients.saveAndFlush(com.playsay.gateway.entity.AssignmentRecipientEntity(
                assignmentId = assignment.id, studentUserId = student, reviewNote = "PRIVATE",
                accuracy = accuracy.toBigDecimal(), difficultWordCount = 0,
            ))
        }
        record(second, "1")
        assertFalse(summary().path("hasEvidence").asBoolean())
        record(learner, "0")
        val response = summary()
        assertTrue(response.path("hasEvidence").asBoolean())
        assertFalse(response.toString().contains("PRIVATE"))
        assertFalse(response.toString().contains(second.toString()))
        val row = response.path("byState").single()
        assertEquals(1, row.path("total").intValue())
        assertEquals(1, row.path("scored").intValue())
        assertTrue(row.path("mean_accuracy").isNumber)
        assertEquals(0.0, row.path("mean_accuracy").doubleValue())
        assertEquals(1, row.path("vocabulary_reports").intValue())
        assertEquals(0, row.path("difficult_word_count").intValue())
    }

    @Test fun assignmentsAreScopedAndVersioned() {
        val learner=appUserRepo.findByKeycloakSubject("student-1")!!
        val second=appUserRepo.findByKeycloakSubject("student-2")!!
        fun schedule(mode:String):UUID {
            val row=lessonRepo.saveAndFlush(com.playsay.gateway.entity.LessonEntity(teacherUserId=actor.owner,
                scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),type="GROUP",status="SCHEDULED",workMode=mode))
            for(student in listOf(learner,second)) lessonParticipantRepo.saveAndFlush(
                com.playsay.gateway.entity.LessonParticipantEntity(lessonId=row.id,studentUserId=student.id))
            return row.id
        }
        val shared=schedule("SHARED")
        val parallel=schedule("PARALLEL")
        val saved=call("save_worksheet","title" to "Ask","level" to "A2","document" to call("get_material_schema").path("example"))
        val material=saved.uuid("materialId")
        fun assign(lesson:UUID,student:UUID?=null,command:UUID=UUID.randomUUID()):JsonNode {
            val args=mutableMapOf<String,Any>("lessonId" to lesson,"materialId" to material,"expectedAssignment" to "NONE",
                "updatedAt" to saved.text("updatedAt"),"commandId" to command)
            if(student!=null) args["studentId"]=student
            return call("assign_lesson_material",*args.toList().toTypedArray())
        }
        val homework=call("save_homework_draft","lessonId" to shared,"text" to "Read the story.")
        assertFalse(homework.path("sent").asBoolean())
        assertNull(lessonRepo.findById(shared).get().materialId)
        assertEquals(0,assignmentRepo.count())
        assertFailsWith<ToolProblem> { assign(parallel) }
        assertFailsWith<ToolProblem> { assign(shared,learner.id) }
        val command=UUID.randomUUID()
        assertTrue(assign(shared,command=command).path("assigned").asBoolean())
        assertTrue(assign(shared,command=command).path("assigned").asBoolean())
        assertFailsWith<ToolProblem> { assign(shared) }
        assertTrue(assign(parallel,learner.id).path("assigned").asBoolean())
        val recipients=lessonParticipantRepo.findByLessonId(parallel)
        assertNull(recipients.single{it.studentUserId==second.id}.materialId)
        assertEquals(material,recipients.single{it.studentUserId==learner.id}.materialId)
        second.managedByTeacherUserId=null
        appUserRepo.saveAndFlush(second)
        classify(material, review(material).text("revision"))
        val zone = java.time.ZoneId.of("Europe/Moscow")
        val date = lessonRepo.findById(shared).get().scheduledStart!!.atZone(zone).toLocalDate()
        val daily = call("get_teacher_daily_briefing", "date" to date.toString(), "zone" to zone.id)
        val lesson = daily.single { it.uuid("lessonId") == shared }
        assertEquals("food", lesson.path("topics").single().asText())
        assertEquals("L1", lesson.path("participants").single().text("alias"))
        assertFalse(daily.toString().contains(second.id.toString()))
        val allowed=call("get_lesson_context","lessonId" to shared).path("participants")
        assertEquals(1,allowed.size())
        assertFalse(allowed.toString().contains(second.id.toString()))
        assertFailsWith<ToolProblem> { call("get_student_learning_summary","studentId" to second.id) }
        assertFailsWith<ToolProblem> { call("save_homework_draft","lessonId" to shared,"text" to "Read again.") }
    }

    @Test
    fun revokedWriteRollsBackSchoolAndMcpData() {
        val teacher = actor
        val args = mapper.createObjectNode()
            .put("commandId", UUID.randomUUID().toString()).put("title", "Rollback").put("level", "A2")
        args.set<JsonNode>("document", call("get_material_schema").path("example"))
        val before = lessonMaterialRepo.count()
        val failure = assertFailsWith<ProjectResponseException> {
            commands.execute(teacher, "save_worksheet", args) {
                assertEquals(before + 1, lessonMaterialRepo.count())
                teacher.copy(identity = teacher.identity.copy(scopes = emptySet()))
            }
        }
        assertEquals(403, failure.statusCode.value())
        assertEquals(before, lessonMaterialRepo.count())
        val retried = commands.execute(teacher, "save_worksheet", args) { teacher }
        val id = mapper.valueToTree<JsonNode>(retried).uuid("materialId")
        assertTrue(lessonMaterialRepo.existsById(id))
        assertEquals(before + 1, lessonMaterialRepo.count())
    }

    @Test fun sameCommandInParallel() {
        val id=UUID.randomUUID()
        val calls=java.util.concurrent.Executors.newFixedThreadPool(2)
        try {
            val results=(1..2).map { calls.submit<UUID> {
                call("create_lesson_draft","title" to "Practice","minutes" to 45,"commandId" to id).uuid("planId")
            } }.map { it.get(10,java.util.concurrent.TimeUnit.SECONDS) }
            assertEquals(results.first(),results.last())
            assertEquals(1,org.springframework.jdbc.core.JdbcTemplate(dataSource).queryForList("SELECT id FROM mcp_private WHERE owner_id=? AND kind='plan'",actor.owner).size)
        } finally { calls.shutdownNow() }
    }
}
