package com.playsay.gateway

import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.service.TeacherMaterialCatalogService
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.server.ResponseStatusException

@EnabledIfEnvironmentVariable(named = "CATALOG_TEST_POSTGRES_URL", matches = ".+")
class TeacherMaterialCatalogPostgresTest : MaterialControllerTestFixture() {
    @org.springframework.test.context.bean.override.mockito.MockitoSpyBean
    lateinit var objectStore: com.playsay.gateway.service.MaterialObjectStorage
    @Autowired lateinit var assignmentService: com.playsay.gateway.service.ScheduledLessonMaterialAssignmentService
    @Autowired lateinit var webContext: org.springframework.web.context.WebApplicationContext
    @Autowired lateinit var imageWorker: com.playsay.gateway.service.CatalogImageIndexWorker
    @Autowired lateinit var catalog: TeacherMaterialCatalogService
    private val teacher get() = authentication("teacher-1", role="ROLE_TEACHER")
    private val sql get() = JdbcTemplate(dataSource)
    private fun material(title: String, tags: List<String> = emptyList()) =
        materialCrudController.create(teacher,LessonMaterialRequest(title=title,topicTags=tags,status="PUBLISHED")).body!!.id

    @Test
    fun `delegated private shared plan can only be previewed in its actual lesson`() {
        val first = material("Private planned lesson")
        val second = material("Another private lesson")
        val course = courseController.create(teacher,com.playsay.gateway.dto.CourseRequest(title="Private course")).body!!
        val template = courseController.createLesson(teacher,course.id,com.playsay.gateway.dto.CourseLessonRequest(title="Lesson",materialId=first)).body!!
        fun planned(inherit: Boolean) = scheduleController.create(teacher,ScheduledLessonRequest(
            lessonTemplateId=if(inherit) template.id else null,inheritTemplateMaterial=inherit,
            materialId=if(inherit) null else second,scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),
            type="INDIVIDUAL",participantSubjects=listOf("student-1"))).body!!.id
        val grantedLesson=planned(true)
        val differentLesson=planned(false)
        val delegate = authentication("delegate",username="delegate",role="ROLE_TEACHER")
        val delegateId = userProfileStore.currentUserId(delegate)
        val primaryId = appUserRepo.findByKeycloakSubject("teacher-1")!!.id
        val studentId = appUserRepo.findByKeycloakSubject("student-1")!!.id
        val delegation = UUID.randomUUID()
        sql.update("""insert into teacher_delegation(id,primary_teacher_user_id,delegate_teacher_user_id,starts_at,ends_at,created_by_user_id,created_at)
            values (?,?,?,now()-interval '1 hour',now()+interval '1 hour',?,now())""",delegation,primaryId,delegateId,primaryId)
        sql.update("insert into teacher_delegation_student(id,delegation_id,student_user_id,created_at) values (?,?,?,now())",UUID.randomUUID(),delegation,studentId)
        try {
            assertEquals(first,scheduledMaterialController.scheduledLessonMaterial(delegate,grantedLesson).id)
            val plan=MaterialCatalogQuery(category="ALL",mode="PLAN",lessonId=grantedLesson)
            val card=catalog.list(delegate,plan).items.single()
            assertEquals(first,card.id)
            assertTrue(card.readOnly)
            assertEquals(first,catalog.preview(delegate,first,grantedLesson,null).id)
            assertTrue(catalog.list(delegate,plan.copy(mode="SEARCH")).items.isEmpty())
            assertFailsWith<ResponseStatusException> { catalog.preview(delegate,first,differentLesson,null) }
            assertFailsWith<ResponseStatusException> { catalog.preview(delegate,second,grantedLesson,null) }
            assertFailsWith<ResponseStatusException> { catalog.preview(delegate,first,null,null) }
            assertFailsWith<ResponseStatusException> { catalog.favourite(delegate,first,true) }
            assertFailsWith<ResponseStatusException> { assignmentService.assignShared(delegate,differentLesson,first) }
            sql.update("update teacher_delegation set revoked_at=now() where id=?",delegation)
            assertTrue(catalog.list(delegate,plan).items.isEmpty())
            assertFailsWith<ResponseStatusException> { catalog.preview(delegate,first,grantedLesson,null) }
        } finally {
            sql.update("delete from teacher_delegation_student where delegation_id=?",delegation)
            sql.update("delete from teacher_delegation where id=?",delegation)
        }
    }

    @Test
    fun `HTTP query binds independent fields and rejects unverified lesson origin without breaking legacy preview`() {
        val mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.webAppContextSetup(webContext).build()
        val first = material("First", listOf("animals"))
        val second = material("Second")
        val lesson=scheduleController.create(teacher, ScheduledLessonRequest(
            scheduledStart=activeLessonStart(), scheduledEnd=activeLessonEnd(), type="GROUP", workMode="PARALLEL",
            participantSubjects=listOf("student-1","student-2"),participantAssignments=listOf(
                com.playsay.gateway.dto.ScheduledLessonMaterialAssignmentRequest(first,listOf("student-1")),
                com.playsay.gateway.dto.ScheduledLessonMaterialAssignmentRequest(second,listOf("student-2")),
            )
        )).body!!.id
        fun get(path: String,vararg parameters: Pair<String,String>): com.fasterxml.jackson.databind.JsonNode {
            val request=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(path).principal(teacher)
            parameters.forEach { (key,value) -> request.param(key,value) }
            val response=mvc.perform(request).andReturn().response
            assertEquals(200,response.status,response.contentAsString)
            return objectMapper.readTree(response.contentAsByteArray)
        }
        fun plan(target: String) = get("/material-catalog","mode" to "PLAN","category" to "ALL",
            "lessonId" to lesson.toString(),"participantSubject" to target)["items"]
        assertEquals(first.toString(),plan("student-1").single()["id"].asText())
        assertEquals(second.toString(),plan("student-2").single()["id"].asText())
        assertEquals(0,plan("unknown").size())
        val result=get("/material-catalog","query" to "животные","category" to "STUDY","owner" to "OWNED","topic" to "animals",
            "images" to "false","limit" to "1","offset" to "0")
        assertEquals(first.toString(),result["items"].single()["id"].asText())
        assertEquals(1,result["total"].asInt())
        assertEquals(1,result["limit"].asInt())
        assertTrue(get("/material-catalog","topic" to "animals","offset" to "1")["items"].isEmpty)
        sql.update("update lesson_material set source_meta='{broken',scoring_rubric='broken' where id=?",first)
        val legacyPreview=get("/material-catalog/$first/preview")
        assertTrue(legacyPreview["sourceMeta"].isEmpty)
        assertTrue(legacyPreview["scoringRubric"].isEmpty)
        sql.update("update lesson_material set is_lesson_material=true where id=?",first)
        assertEquals(0,get("/material-catalog","category" to "LESSON")["total"].asInt())
        val unavailable=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/material-catalog/$first/preview").principal(teacher)
        assertEquals(404,mvc.perform(unavailable).andReturn().response.status)
        sql.update("update lesson_material set source_meta=? where id=?","""{"sourceLessonId":"$lesson"}""",first)
        assertEquals(0,get("/material-catalog","category" to "LESSON")["total"].asInt())
    }

    @Test
    fun `bilingual matches exact title stable pagination and personal favourites`() {
        val book=material("Workbook",listOf("Animals","classroom-special"))
        val exact=material("Животные")
        val query=MaterialCatalogQuery(query="животные",limit=1)
        assertEquals(exact,catalog.list(teacher,query).items.single().id)
        assertEquals(book,catalog.list(teacher,query.copy(offset=1)).items.single().id)
        assertEquals(2,catalog.list(teacher,query.copy(offset=2)).total)
        assertEquals(book,catalog.list(teacher,query.copy(query="animals")).items.single().id)
        assertEquals(2,catalog.list(teacher,MaterialCatalogQuery(level="UNSPECIFIED")).total)
        val freeTag=catalog.list(teacher,query.copy(query="classroom-special"))
        assertEquals(book,freeTag.items.single().id)
        assertFalse(freeTag.facets.any { it.concept == "classroom-special" })
        val other=authentication("teacher-two",username="teacher.two",role="ROLE_TEACHER")
        catalog.favourite(teacher,book,true)
        catalog.favourite(teacher,book,true)
        assertEquals(book,catalog.list(teacher,MaterialCatalogQuery(mode="FAVOURITES")).items.single().id)
        assertEquals(0,catalog.list(other,MaterialCatalogQuery(mode="FAVOURITES")).total)
        assertFailsWith<ResponseStatusException> { catalog.preview(other,book,null,null) }
        assertFailsWith<ResponseStatusException> { catalog.list(authentication("student-1",role="ROLE_STUDENT"),query) }
        catalog.favourite(teacher,book,false)
        assertEquals(0,catalog.list(teacher,MaterialCatalogQuery(mode="FAVOURITES")).total)
    }

    @Test
    fun `larger catalog keeps count and pages stable and never indexes answers or source prompts`() {
        val actor=appUserRepo.findByKeycloakSubject("teacher-1")!!.id
        sql.update("""insert into lesson_material(id,owner_teacher_user_id,title,cefr_level,document,source_meta,
            scoring_rubric,created_at,updated_at)
            select gen_random_uuid(), ?, 'Page ' || n, 'A2',
            '{"pages":[{"blocks":[{"type":"speakingPrompt","prompt":"Open the refrigerator","items":[{"answer":"forbidden-answer"}]}]}]}',
            '{"prompt":"forbidden-source"}','{}',now(),now() from generate_series(1,1200) n""",actor)
        sql.execute("analyze lesson_material")
        sql.execute("analyze material_catalog_text")
        val query = MaterialCatalogQuery(query="refrigerator", limit=8)
        val first=catalog.list(teacher,query)
        val next=catalog.list(teacher,query.copy(offset=8))
        assertEquals(1200,first.total)
        assertEquals(first.items.map { it.id }, catalog.list(teacher,query).items.map { it.id })
        assertTrue(first.items.none { row -> next.items.any { it.id==row.id } })
        assertEquals(0,catalog.list(teacher,query.copy(query="forbidden-answer")).total)
        assertEquals(0,catalog.list(teacher,query.copy(query="forbidden-source")).total)
    }

    @Test
    fun `page scene matches current classifications across copies and stays independent of material CEFR`() {
        val a=material("First")
        val b=material("Second")
        fun value(id: UUID,page: String,field: String,concept: String,en: String,ru: String,source: String) =
            sql.update("insert into catalog_enrichment_value values (?,?,?,?,?,?,'clue','p5',?)",id,page,field,concept,en,ru,source)
        for(id in listOf(a,b)) {
            val asset=UUID.randomUUID()
            sql.update("""insert into material_asset(id,material_id,kind,provider,metadata,created_at,catalog_sha256)
                values (?,?,'UPLOADED_IMAGE','S3','{}',now(),repeat('a',64))""",asset,id)
            sql.update("insert into material_catalog_image values (?,'p5',4,?,repeat('a',64))",id,asset)
            sql.update("insert into material_catalog_image_checkpoint select id,updated_at,null from lesson_material where id=?",id)
            sql.update("""insert into catalog_enrichment_job(material_id,observed_at,classifier_version,signature,state,next_at,page_cursor)
                select id,updated_at,'v1','test','DONE',now(),0 from lesson_material where id=?""",id)
            value(id,"","LEVEL","cefr","A1-B1","A1-B1","TEACHER")
            value(id,"p5","SCENE","kitchen","Boy opens the fridge","Мальчик открывает холодильник","AI")
        }
        value(a,"p5","LEVEL","cefr","A2","A2","TEACHER")
        val search=MaterialCatalogQuery(query="мальчик открывает холодильник",images=true,level="A2")
        val result=catalog.list(teacher,search)
        assertEquals(1,result.total)
        assertEquals(setOf(a,b),result.items.single().occurrences.map { it.materialId }.toSet())
        assertTrue(result.items.single().occurrences.all { it.pagePosition==4 })
        assertEquals(a,catalog.list(teacher,search.copy(taskLevel="A2")).items.single().id)
        assertEquals(b,catalog.list(teacher,search.copy(taskLevel="UNSPECIFIED")).items.single().id)
        sql.update("update catalog_enrichment_value set source='REJECTED' where material_id=? and field='SCENE'",a)
        assertEquals(listOf(b),catalog.list(teacher,search).items.single().occurrences.map { it.materialId })
        sql.update("update lesson_material set updated_at=updated_at + interval '1 second' where id=?",b)
        assertEquals(0,catalog.list(teacher,search).total)
        val staleAsset = result.items.single().occurrences.first { it.materialId == b }.assetId
        assertFailsWith<ResponseStatusException> { catalog.asset(teacher, b, staleAsset, null, null) }
    }

    @Test
    fun `only original bytes collapse across lessons after image upload and indexing`() {
        fun origin(id: UUID) = scheduleController.create(teacher,ScheduledLessonRequest(
            materialId=id,scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),type="INDIVIDUAL",
            participantSubjects=listOf("student-1"))).body!!.id
        val first=material("Apple cards")
        val second=material("Apple practice")
        val firstLesson=origin(first)
        val secondLesson=origin(second)
        val outsider=authentication("teacher-two", username="teacher.two",role="ROLE_TEACHER")
        val hidden=materialCrudController.create(outsider,LessonMaterialRequest(title="Private apple")).body!!.id
        fun populate(actor: org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken,
                     id: UUID, source: UUID?, pages: List<ByteArray?>) {
            val doc=objectMapper.createObjectNode()
            val contents=doc.putArray("pages")
            pages.forEachIndexed { position,bytes ->
                val pageId="p-" + (position+1)
                val blocks=contents.addObject().put("id",pageId).put("title","Task").putArray("blocks")
                if(bytes!=null) {
                    val asset=materialAssetController.uploadImageAsset(actor,id,imageFile("page.png","image/png",bytes)).body!!.id
                    blocks.addObject().put("id","image").put("type","image").put("url","material-asset:$asset")
                    sql.update("""insert into catalog_enrichment_value values (? ,?,'SCENE','apple','apples','яблоки','','','TEACHER')""",id,pageId)
                }
            }
            val meta=source?.let { """{"kind":"LIVE_LESSON_COPY","sourceLessonId":"$it"}""" } ?: "{}"
            sql.update("update lesson_material set document=?,source_meta=?,is_lesson_material=true,updated_at=now() where id=?",doc.toString(),meta,id)
        }
        val samples=CatalogImageSamples
        populate(teacher,first,firstLesson,listOf(samples.original,null,null,null,samples.original.copyOf(),samples.crop,
            samples.recapture,samples.captioned,samples.secondIllustration))
        populate(teacher,second,secondLesson,listOf(samples.original.copyOf()))
        populate(outsider,hidden,null,listOf(samples.original.copyOf()))
        imageWorker.reconcile()
        val query=MaterialCatalogQuery(category="LESSON",images=true,query="яблоки")
        val page=catalog.list(teacher,query)
        assertEquals(5,page.total)
        assertEquals(5,catalog.list(teacher,query.copy(query="apples")).total)
        val exact=page.items.single { it.occurrences.size==3 }
        assertEquals(setOf(firstLesson,secondLesson),exact.occurrences.map { it.lessonId }.toSet())
        assertEquals(2,exact.lessonCount)
        assertEquals(setOf(first to 0,first to 4,second to 0),exact.occurrences.map { it.materialId to it.pagePosition }.toSet())
        assertTrue(page.items.filter { it!==exact }.all { it.occurrences.size==1 })
        assertFalse(page.items.any { item -> item.occurrences.any { it.materialId==hidden } })
        val fifth=exact.occurrences.single { it.pagePosition==4 }
        val preview=catalog.preview(teacher,fifth.materialId,firstLesson,null)
        assertEquals(fifth.pageId,preview.document.path("pages")[4].path("id").asText())
        sql.update("update lesson_material set status='ARCHIVED' where id=?",second)
        val remaining=catalog.list(teacher,query).items.single { it.occurrences.size==2 }
        assertEquals(1,remaining.lessonCount)
        assertTrue(remaining.occurrences.all { it.materialId==first })
    }

    @Test
    fun `origin lesson gates thumbnail preview and display assets after delegation withdrawal`() {
        val learner = authentication("student-1", role = "ROLE_STUDENT")
        val delegate = authentication("delegate", username = "delegate", role = "ROLE_TEACHER")
        val actor = appUserRepo.findByKeycloakSubject("teacher-1")!!.id
        val student = appUserRepo.findByKeycloakSubject("student-1")!!.id
        val delegateId = userProfileStore.currentUserId(delegate)
        val id = materialCrudController.create(teacher,LessonMaterialRequest(title="Page",status="PUBLISHED",visibility="PUBLIC")).body!!.id
        val lesson = scheduleController.create(teacher,ScheduledLessonRequest(
            materialId=id,scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),type="INDIVIDUAL",
            participantSubjects=listOf("student-1"))).body!!.id
        val bytes = CatalogImageSamples.largeScan()
        val asset = materialAssetController.uploadImageAsset(teacher,id,imageFile("image.png","image/png",bytes)).body!!.id
        val detached = materialAssetController.uploadImageAsset(teacher,id,imageFile("other.png","image/png")).body!!.id
        val meta = """{"kind":"LIVE_LESSON_COPY","sourceLessonId":"$lesson","prompt":"secret-origin-note"}"""
        val document = """{"pages":[{"id":"p","blocks":[{"id":"b","type":"image","url":"material-asset:$asset"}]}]}"""
        sql.update("update lesson_material set source_meta=?,is_lesson_material=true,document=?,updated_at=now() where id=?",meta,document,id)
        sql.update("insert into material_catalog_image values (?,'p',0,?,null)",id,asset)
        sql.update("insert into material_catalog_image_checkpoint select id,updated_at,null from lesson_material where id=?",id)
        val q = MaterialCatalogQuery(category="LESSON",images=true)
        assertEquals(id,catalog.list(teacher,q).items.single().id)
        assertEquals(0,catalog.list(delegate,q).total)
        assertFailsWith<ResponseStatusException> { catalog.asset(learner,id,asset,null,null) }
        val delegation = UUID.randomUUID()
        sql.update("""insert into teacher_delegation(id,primary_teacher_user_id,delegate_teacher_user_id,starts_at,ends_at,created_by_user_id,created_at)
            values (?,?,?,now()-interval '1 hour',now()+interval '1 hour',?,now())""",delegation,actor,delegateId,actor)
        sql.update("insert into teacher_delegation_student(id,delegation_id,student_user_id,created_at) values (?,?,?,now())",UUID.randomUUID(),delegation,student)
        try {
            assertEquals(id,catalog.list(delegate,q).items.single().id)
            val preview = catalog.preview(delegate,id,null,null)
            assertTrue(preview.sourceMeta.isEmpty)
            assertEquals(null,preview.ownerTeacherSubject)
            val assets = catalog.assets(delegate,id,null,null)
            assertEquals(listOf(asset),assets.map { it.id })
            assertEquals(null,assets.single().storageKey)
            assertTrue(assets.single().metadata.isEmpty)
            assertFailsWith<ResponseStatusException> { catalog.asset(delegate,id,detached,null,null,true) }
            val reads = java.util.concurrent.atomic.AtomicInteger()
            org.mockito.Mockito.doAnswer { invocation ->
                assertFalse(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive())
                reads.incrementAndGet()
                invocation.callRealMethod()
            }.`when`(objectStore).readAtMost(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyInt())
            for(display in listOf(false,false,true)) {
                val response = catalog.asset(delegate,id,asset,null,null,display)
                assertEquals("no-store",response.headers.cacheControl)
                val body = response.body!!
                if (display) {
                    assertTrue(bytes.contentEquals(body))
                } else {
                    assertEquals("image/jpeg", response.headers.contentType.toString())
                    assertTrue(body.size <= 120 * 1024 && body.size < bytes.size)
                    assertFalse(body.toString(Charsets.ISO_8859_1).contains("private-test-note"))
                    val image = javax.imageio.ImageIO.read(body.inputStream())
                    assertTrue(image.width in 225..480 && image.height in 225..480)
                }
            }
            assertEquals(1, reads.get(), "Second authorized thumbnail must reuse the verified digest")
            catalog.favourite(delegate,id,true)
            sql.update("update teacher_delegation set revoked_at=now() where id=?",delegation)
            assertEquals(0,catalog.list(delegate,q.copy(mode="FAVOURITES")).total)
            assertFailsWith<ResponseStatusException> { catalog.preview(delegate,id,null,null) }
            assertFailsWith<ResponseStatusException> { catalog.assets(delegate,id,null,null) }
            assertFailsWith<ResponseStatusException> { catalog.asset(delegate,id,asset,null,null,true) }
            assertFailsWith<ResponseStatusException> { catalog.asset(delegate,id,asset,null,null) }
        } finally {
            sql.update("delete from teacher_delegation_student where delegation_id=?",delegation)
            sql.update("delete from teacher_delegation where id=?",delegation)
        }
    }

    @Test
    fun `verified use ranks distinct lessons and assignment fallback never counts as a presentation`() {
        val a=material("Food exercise",listOf("food"))
        val b=material("Most used",listOf("animals"))
        fun lesson(id: UUID) = scheduleController.create(teacher,ScheduledLessonRequest(
            materialId=id,scheduledStart=activeLessonStart(),scheduledEnd=activeLessonEnd(),type="INDIVIDUAL",
            participantSubjects=listOf("student-1"))).body!!.id
        val old=lesson(a)
        sql.update("update lesson set status='COMPLETED', actual_end=now()-interval '1 day', updated_at=now()-interval '1 day' where id=?",old)
        val current=lesson(a)
        val context=MaterialCatalogQuery(category="ALL",lessonId=current)
        assertEquals(a,catalog.list(teacher,context.copy(mode="PLAN")).items.single().id)
        assertEquals("ASSIGNED",catalog.list(teacher,context.copy(mode="PREVIOUS")).items.single().historyKind)
        // Before any confirmed presentation Recent offers the completed lesson's assignment, labelled and uncounted.
        val fallback=catalog.list(teacher,context.copy(mode="RECENT")).items.single()
        assertEquals(a,fallback.id)
        assertEquals("ASSIGNED",fallback.recentKind)
        assertEquals(0,fallback.useCount)
        assertEquals(null,fallback.lastUsedAt)
        assertTrue(catalog.list(teacher,context.copy(mode="RECOMMENDATIONS")).items.none { it.id==a && "USE" in it.reasonCodes })
        // Another teacher sees the shared material but none of the first teacher's lesson history.
        sql.update("update lesson_material set visibility='PUBLIC' where id=?",a)
        val teacher2=authentication("teacher-two",username="teacher.two",role="ROLE_TEACHER")
        assertTrue(catalog.list(teacher2,MaterialCatalogQuery(category="ALL",query="Food exercise")).items.any { it.id==a })
        assertTrue(catalog.list(teacher2,MaterialCatalogQuery(category="ALL",mode="RECENT")).items.none { it.id==a })
        val actor=appUserRepo.findByKeycloakSubject("teacher-1")!!.id
        for (target in listOf(old,old,current)) {
            sql.update("""insert into material_catalog_usage(id,teacher_id,lesson_id,material_id,last_used_at)
                values (?,?,?,?,now())""",UUID.randomUUID(),actor,target,b)
        }
        val recent=catalog.list(teacher,context.copy(mode="RECENT")).items
        assertEquals(listOf(b,a),recent.map { it.id })
        assertEquals(listOf("PRESENTED","ASSIGNED"),recent.map { it.recentKind })
        assertEquals(2,recent[0].useCount)
        val rec=catalog.list(teacher,context.copy(mode="RECOMMENDATIONS"))
        assertEquals(listOf(a,b),rec.items.map { it.id })
        assertTrue("CATEGORY" in rec.items[0].reasonCodes)
        assertEquals(listOf("USE"),rec.items[1].reasonCodes)
        assertTrue(catalog.list(teacher,context.copy(mode="PREVIOUS")).items.any { it.id==b && it.historyKind=="PRESENTED" })
        sql.update("update lesson set teacher_user_id=null where id=?",old)
        sql.update("update app_user set managed_by_teacher_user_id=null where keycloak_subject='student-1'")
        assertEquals(1,catalog.list(teacher,context.copy(mode="RECENT")).items.single { it.id==b }.useCount)
        assertFalse(catalog.list(teacher,context.copy(mode="PREVIOUS")).items.any())
        // Once the completed lesson no longer belongs to the teacher, its assignment stops filling Recent.
        assertTrue(catalog.list(teacher,context.copy(mode="RECENT")).items.none { it.id==a })
    }

    companion object {
        @JvmStatic @DynamicPropertySource
        fun postgres(registry: DynamicPropertyRegistry) {
            val url=requireNotNull(System.getenv("CATALOG_TEST_POSTGRES_URL"))
            require(Regex("""jdbc:postgresql://(localhost|127\.0\.0\.1):\d+/catalog_checks""").matches(url))
            registry.add("spring.datasource.url") { url }
            registry.add("spring.datasource.username") { System.getenv("CATALOG_TEST_POSTGRES_USER") }
            registry.add("spring.datasource.password") { System.getenv("CATALOG_TEST_POSTGRES_PASSWORD").orEmpty() }
            registry.add("spring.datasource.driver-class-name") { "org.postgresql.Driver" }
        }
    }

    @Test
    fun `cards explain the matched field the block type and the concrete recommendation reason`() {
        val actor=appUserRepo.findByKeycloakSubject("teacher-1")!!.id
        val worksheet=UUID.randomUUID()
        sql.update("""insert into lesson_material(id,owner_teacher_user_id,title,cefr_level,document,source_meta,scoring_rubric,created_at,updated_at)
            values (?,?,'Unit 4','A2','{"pages":[{"blocks":[{"type":"speakingPrompt","prompt":"Can it fly? Ask your partner"}]}]}','{}','{}',now(),now())""",
            worksheet,actor)
        val titled=material("Can it fly quiz")
        val topical=material("Pets",listOf("animals"))
        fun search(text: String)=catalog.list(teacher,MaterialCatalogQuery(category="ALL",query=text)).items
        assertEquals("TEXT",search("can it fly").single { it.id==worksheet }.matchField)
        assertEquals("speakingPrompt",search("can it fly").single { it.id==worksheet }.primaryBlockType)
        assertEquals("TITLE",search("can it fly").single { it.id==titled }.matchField)
        assertEquals("TOPIC",search("животные").single { it.id==topical }.matchField)
        assertEquals(null,catalog.list(teacher,MaterialCatalogQuery(category="ALL")).items.first().matchField)

        // A lesson planned with the animal topic at A1 explains each recommendation with its concrete value.
        fun level(id: UUID,value: String)=sql.update("""insert into catalog_enrichment_value
            values (?,'','LEVEL','cefr',?,?,'clue','',?)""",id,value,value,"TEACHER")
        val planned=material("Planned",listOf("animals"))
        level(planned,"A1")
        level(topical,"A1")
        val lesson=scheduleController.create(teacher,ScheduledLessonRequest(materialId=planned,scheduledStart=activeLessonStart(),
            scheduledEnd=activeLessonEnd(),type="INDIVIDUAL",participantSubjects=listOf("student-1"))).body!!.id
        val rec=catalog.list(teacher,MaterialCatalogQuery(category="ALL",mode="RECOMMENDATIONS",lessonId=lesson)).items
        val card=rec.single { it.id==topical }
        assertEquals("A1",card.reasonLevel)
        assertEquals("animals",card.reasonValue?.concept)
        assertEquals("TOPIC",card.reasonValue?.field)
        val selected=catalog.list(teacher,MaterialCatalogQuery(category="ALL",mode="RECOMMENDATIONS",level="A1")).items
        assertEquals("A1",selected.single { it.id==topical }.reasonLevel)
        assertTrue(catalog.list(teacher,MaterialCatalogQuery(category="ALL",query="Pets")).items.all { it.reasonLevel==null && it.reasonValue==null })
    }
}
