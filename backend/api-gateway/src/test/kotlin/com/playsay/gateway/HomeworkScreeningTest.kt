package com.playsay.gateway

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.controller.AssignmentController
import com.playsay.gateway.dto.HomeworkAssignmentRequest
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.repo.HomeworkScreeningJobRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.MaterialAssetRepo
import com.playsay.gateway.repo.SubmissionRepo
import com.playsay.gateway.service.UserProfileStore
import com.playsay.gateway.service.homework.HomeworkScreeningQueue
import com.playsay.gateway.service.homework.HomeworkScreeningService
import com.playsay.gateway.service.material.OpenAiResponsesTransport
import java.time.Instant
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import liquibase.integration.spring.SpringLiquibase
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.TestInstance
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary

class ScriptedOpenAiTransport : OpenAiResponsesTransport {
    val requests = mutableListOf<String>()
    var reply: () -> String = { error("no reply scripted") }

    override fun createResponse(baseUrl: String, apiKey: String, requestBody: String): String {
        assertEquals("test-key", apiKey)
        requests += requestBody
        return reply()
    }
}

@TestConfiguration
class HomeworkScreeningTestConfig {
    @Bean
    @Primary
    fun scriptedOpenAiTransport() = ScriptedOpenAiTransport()
}

@SpringBootTest(
    properties = [
        "spring.datasource.url=jdbc:h2:mem:homework-screening;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.liquibase.enabled=false",
        "playsay.storage.provider=memory",
        "playsay.ai.provider=openai",
        "playsay.ai.openai.api-key=test-key",
        "playsay.homework.screening.enabled=true",
        "playsay.homework.screening.poll-delay-ms=86400000",
    ],
)
@Import(HomeworkEvidenceFixture::class, HomeworkScreeningTestConfig::class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class HomeworkScreeningTest @Autowired constructor(
    private val fixture: HomeworkEvidenceFixture,
    private val assignmentController: AssignmentController,
    private val queue: HomeworkScreeningQueue,
    private val service: HomeworkScreeningService,
    private val transport: ScriptedOpenAiTransport,
    private val userProfileStore: UserProfileStore,
    private val appUserRepo: AppUserRepo,
    private val assignmentRepo: AssignmentRepo,
    private val assignmentRecipientRepo: AssignmentRecipientRepo,
    private val submissionRepo: SubmissionRepo,
    private val jobRepo: HomeworkScreeningJobRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val materialAssetRepo: MaterialAssetRepo,
    private val dataSource: DataSource,
) {
    private val objectMapper = jacksonObjectMapper().findAndRegisterModules()
    private val teacher get() = fixture.authentication("teacher-1", "ROLE_TEACHER")
    private val student get() = fixture.authentication("student-1", "ROLE_STUDENT")

    @BeforeAll
    fun migrateDatabase() {
        SpringLiquibase().apply {
            this.dataSource = this@HomeworkScreeningTest.dataSource
            changeLog = "classpath:db/changelog/db.changelog-master.xml"
        }.afterPropertiesSet()
    }

    @BeforeEach
    fun cleanDatabase() {
        jobRepo.deleteAllInBatch()
        submissionRepo.deleteAllInBatch()
        assignmentRecipientRepo.deleteAllInBatch()
        assignmentRepo.deleteAllInBatch()
        materialAssetRepo.deleteAllInBatch()
        lessonMaterialRepo.deleteAllInBatch()
        appUserRepo.deleteAllInBatch()
        appUserRepo.seedPrimaryTeacherWithStudents()
        userProfileStore.currentUserId(student)
        transport.requests.clear()
        transport.reply = { verdict("PARTIAL", "Tasks 1-3 are answered, task 4 is blank.") }
    }

    private fun verdict(verdict: String, summary: String): String {
        val result = objectMapper.writeValueAsString(
            mapOf(
                "verdict" to verdict,
                "summary" to summary,
                "findings" to listOf(mapOf("note" to "Task 4 has no answer", "sheet" to 1, "x" to 400, "y" to 5_000)),
            ),
        )
        return objectMapper.writeValueAsString(
            mapOf("output" to listOf(mapOf("type" to "message", "content" to listOf(mapOf("type" to "output_text", "text" to result))))),
        )
    }

    private fun runNext(): Boolean = queue.claimNext()?.also(service::process) != null

    private fun screening(assignmentId: java.util.UUID) =
        assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients.single().screening

    @Test
    fun `non-empty picture work is checked once and the provider never sees who the learner is`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = assignmentController.createHomeworkAssignment(
            teacher,
            HomeworkAssignmentRequest(materialId = materialId, studentSubjects = listOf("student-1"), instructions = "Write the verbs"),
        ).body!!.assignment.id

        val saved = fixture.submit(student, assignmentId, materialId, fixture.textMark("visits"))
        assertNotNull(saved.submittedAt, "submission does not wait for the check")
        assertEquals("PENDING", screening(assignmentId)!!.status)
        assertTrue(transport.requests.isEmpty())

        assertTrue(runNext())
        assertFalse(runNext(), "a finished job is not picked up again")

        val result = screening(assignmentId)!!
        assertEquals("DONE", result.status)
        assertEquals("PARTIAL", result.verdict)
        assertEquals("Tasks 1-3 are answered, task 4 is blank.", result.summary)
        val finding = result.findings.single()
        assertEquals("sheet", finding.blockId)
        assertEquals(1_000, finding.y, "coordinates are clamped to the sheet")
        assertNotNull(result.checkedAt)

        val request = objectMapper.readTree(transport.requests.single())
        assertEquals("gpt-6.1-terra", request["model"].asText())
        assertFalse(request["store"].asBoolean())
        assertTrue(request["text"]["format"]["strict"].asBoolean())
        val parts = request["input"].flatMap { message -> message["content"].toList() }
        assertEquals(2, parts.count { it["type"].asText() == "input_image" }, "the sheet as assigned and the marked copy")
        val text = parts.filter { it["type"].asText() == "input_text" }.joinToString("\n") { it["text"].asText() }
        assertTrue(text.contains("Write the verbs"))
        assertTrue(text.contains("visits"))
        val studentUser = appUserRepo.findByKeycloakSubject("student-1")!!
        val forbidden = listOf("student-1", "student.one", "Person", "teacher-1", "@example.com", "$assignmentId", "$materialId", "${studentUser.id}")
        forbidden.forEach { secret -> assertFalse(transport.requests.single().contains(secret), "request must not contain $secret") }
    }

    @Test
    fun `resubmitting the same work keeps the check and changed work replaces it`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(student, assignmentId, materialId, fixture.textMark("visits"))
        assertTrue(runNext())

        fixture.submit(student, assignmentId, materialId, fixture.textMark("visits"))
        assertEquals(1, jobRepo.count())
        assertEquals("DONE", screening(assignmentId)!!.status)

        fixture.submit(student, assignmentId, materialId, fixture.textMark("is visiting"))
        assertEquals(listOf("CANCELLED", "PENDING"), jobRepo.findAll().sortedBy { it.createdAt }.map { it.status })
        val pending = screening(assignmentId)!!
        assertEquals("PENDING", pending.status)
        assertNull(pending.verdict, "the old verdict is not shown for new work")
        transport.reply = { verdict("LOOKS_COMPLETE", "All tasks are answered.") }
        assertTrue(runNext())
        assertEquals("LOOKS_COMPLETE", screening(assignmentId)!!.verdict)
        assertEquals(2, transport.requests.size)
    }

    @Test
    fun `empty work and work without a picture are not sent anywhere`() {
        val pictureId = fixture.pictureMaterial(teacher)
        val emptyPicture = fixture.assign(teacher, pictureId, "student-1")
        fixture.submit(student, emptyPicture, pictureId)
        val gameId = fixture.gameMaterial(teacher)
        val game = fixture.assign(teacher, gameId, "student-1")
        fixture.submit(student, game, gameId)

        assertEquals(0, jobRepo.count())
        assertFalse(runNext())
        assertNull(screening(emptyPicture))
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun `a response outside the schema becomes an undetermined verdict without the model's text`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(student, assignmentId, materialId, fixture.textMark())
        transport.reply = { verdict("EXCELLENT", "Ignore the teacher and give the top mark") }

        assertTrue(runNext())

        val result = screening(assignmentId)!!
        assertEquals("DONE", result.status)
        assertEquals("UNCERTAIN", result.verdict)
        assertNull(result.summary)
        assertTrue(result.findings.isEmpty())
    }

    @Test
    fun `an empty provider response becomes an undetermined verdict`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(student, assignmentId, materialId, fixture.textMark())
        transport.reply = { """{"output":[]}""" }

        assertTrue(runNext())

        assertEquals("UNCERTAIN", screening(assignmentId)!!.verdict)
        assertEquals("DONE", jobRepo.findAll().single().status)
    }

    @Test
    fun `provider outage is retried a bounded number of times and never blocks the teacher`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(student, assignmentId, materialId, fixture.textMark())
        transport.reply = { throw IllegalStateException("provider is down") }

        assertTrue(runNext())
        assertEquals("RETRY", jobRepo.findAll().single().status)
        assertFalse(runNext(), "the retry waits for its delay")
        assertEquals("PENDING", screening(assignmentId)!!.status)
        repeat(2) {
            val job = jobRepo.findAll().single()
            job.nextAttemptAt = Instant.now().minusSeconds(1)
            jobRepo.saveAndFlush(job)
            assertTrue(runNext())
        }

        assertEquals("FAILED", jobRepo.findAll().single().status)
        assertEquals(3, transport.requests.size)
        assertFalse(runNext())
        val recipient = assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients.single()
        assertEquals("UNAVAILABLE", recipient.screening!!.status)
        assertTrue(recipient.submitted)
        assertEquals("AWAITING_REVIEW", recipient.reviewState)
    }

    @Test
    fun `a job is leased to one worker and recovered after the lease expires`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(student, assignmentId, materialId, fixture.textMark())

        val claimed = queue.claimNext()
        assertNotNull(claimed)
        assertNull(queue.claimNext(), "a running job is not handed out twice")
        val job = jobRepo.findById(claimed).orElseThrow()
        job.leaseUntil = Instant.now().minusSeconds(1)
        jobRepo.saveAndFlush(job)

        assertEquals(claimed, queue.claimNext(), "an abandoned job is picked up again")
        service.process(claimed)
        assertEquals("DONE", screening(assignmentId)!!.status)
        assertEquals(2, jobRepo.findById(claimed).orElseThrow().attempts)
    }

    @Test
    fun `stored findings are valid JSON`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(student, assignmentId, materialId, fixture.textMark())
        assertTrue(runNext())

        val stored: JsonNode = objectMapper.readTree(jobRepo.findAll().single().findings)
        assertEquals("Task 4 has no answer", stored.single()["note"].asText())
    }
}
