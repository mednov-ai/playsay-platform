package com.playsay.gateway

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.client.VocabularyAssignmentClient
import com.playsay.gateway.dto.VocabularyAssignmentPreparationResponse
import com.playsay.gateway.dto.VocabularyAssignmentProgressUpdateRequest
import com.playsay.gateway.dto.VocabularyAssignmentSessionRef
import com.playsay.gateway.dto.VocabularyHomeworkCompletionPolicy
import com.playsay.gateway.dto.VocabularyHomeworkRequest
import com.playsay.gateway.entity.TeacherDelegationEntity
import com.playsay.gateway.entity.TeacherDelegationStudentEntity
import com.playsay.gateway.repo.AssignmentIntegrationOutboxRepo
import com.playsay.gateway.repo.TeacherDelegationRepo
import com.playsay.gateway.repo.TeacherDelegationStudentRepo
import com.playsay.gateway.repo.VocabularyAssignmentProgressEventRepo
import com.playsay.gateway.service.assignment.AssignmentStore
import java.math.BigDecimal
import java.time.Duration
import org.springframework.test.context.bean.override.mockito.MockitoBean
import com.playsay.gateway.controller.AssignmentController
import com.playsay.gateway.controller.HomeworkEvidenceController
import com.playsay.gateway.dto.HomeworkAttemptSignalRequest
import com.playsay.gateway.dto.HomeworkReviewRequest
import com.playsay.gateway.dto.MaterialSubmissionRequest
import com.playsay.gateway.dto.VocabularyHomeworkReviewAction
import com.playsay.gateway.realtime.AssignmentChangedEvent
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.repo.HomeworkAttemptGameTimeRepo
import com.playsay.gateway.repo.HomeworkAttemptSessionRepo
import com.playsay.gateway.repo.HomeworkEvidenceMarkerRepo
import com.playsay.gateway.repo.HomeworkScreeningJobRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.MaterialAssetRepo
import com.playsay.gateway.repo.SubmissionRepo
import com.playsay.gateway.service.UserProfileStore
import com.playsay.gateway.service.UserStudentDeletionCleanup
import jakarta.persistence.EntityManagerFactory
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import liquibase.integration.spring.SpringLiquibase
import org.hibernate.SessionFactory
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.TestInstance
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import org.springframework.http.HttpStatus
import org.springframework.test.context.event.ApplicationEvents
import org.springframework.test.context.event.RecordApplicationEvents
import org.springframework.web.server.ResponseStatusException

@SpringBootTest(
    properties = [
        "spring.datasource.url=jdbc:h2:mem:homework-evidence;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.liquibase.enabled=false",
        "spring.jpa.properties.hibernate.generate_statistics=true",
        "playsay.storage.provider=memory",
    ],
)
@Import(HomeworkEvidenceFixture::class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@RecordApplicationEvents
class HomeworkEvidenceControllerTest @Autowired constructor(
    private val fixture: HomeworkEvidenceFixture,
    private val assignmentController: AssignmentController,
    private val homeworkController: HomeworkEvidenceController,
    private val userProfileStore: UserProfileStore,
    private val deletionCleanup: UserStudentDeletionCleanup,
    private val appUserRepo: AppUserRepo,
    private val assignmentRepo: AssignmentRepo,
    private val assignmentRecipientRepo: AssignmentRecipientRepo,
    private val submissionRepo: SubmissionRepo,
    private val sessionRepo: HomeworkAttemptSessionRepo,
    private val gameTimeRepo: HomeworkAttemptGameTimeRepo,
    private val screeningJobRepo: HomeworkScreeningJobRepo,
    private val markerRepo: HomeworkEvidenceMarkerRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val materialAssetRepo: MaterialAssetRepo,
    private val teacherDelegationRepo: TeacherDelegationRepo,
    private val teacherDelegationStudentRepo: TeacherDelegationStudentRepo,
    private val assignmentIntegrationOutboxRepo: AssignmentIntegrationOutboxRepo,
    private val vocabularyProgressEventRepo: VocabularyAssignmentProgressEventRepo,
    private val assignmentStore: AssignmentStore,
    private val entityManagerFactory: EntityManagerFactory,
    private val dataSource: DataSource,
) {
    @Autowired
    private lateinit var applicationEvents: ApplicationEvents

    @MockitoBean
    lateinit var vocabularyClient: VocabularyAssignmentClient

    private val objectMapper = jacksonObjectMapper().findAndRegisterModules()
    private val teacher get() = fixture.authentication("teacher-1", "ROLE_TEACHER")
    private val otherTeacher get() = fixture.authentication("teacher-2", "ROLE_TEACHER")
    private val admin get() = fixture.authentication("admin-1", "ROLE_ADMIN")
    private val studentOne get() = fixture.authentication("student-1", "ROLE_STUDENT")
    private val studentTwo get() = fixture.authentication("student-2", "ROLE_STUDENT")

    @BeforeAll
    fun migrateDatabase() {
        SpringLiquibase().apply {
            this.dataSource = this@HomeworkEvidenceControllerTest.dataSource
            changeLog = "classpath:db/changelog/db.changelog-master.xml"
        }.afterPropertiesSet()
    }

    @BeforeEach
    fun cleanDatabase() {
        assignmentIntegrationOutboxRepo.deleteAllInBatch()
        vocabularyProgressEventRepo.deleteAllInBatch()
        teacherDelegationStudentRepo.deleteAllInBatch()
        teacherDelegationRepo.deleteAllInBatch()
        screeningJobRepo.deleteAllInBatch()
        gameTimeRepo.deleteAllInBatch()
        sessionRepo.deleteAllInBatch()
        submissionRepo.deleteAllInBatch()
        assignmentRecipientRepo.deleteAllInBatch()
        assignmentRepo.deleteAllInBatch()
        materialAssetRepo.deleteAllInBatch()
        lessonMaterialRepo.deleteAllInBatch()
        appUserRepo.deleteAllInBatch()
        appUserRepo.seedPrimaryTeacherWithStudents()
        userProfileStore.currentUserId(studentOne)
        userProfileStore.currentUserId(studentTwo)
        val marker = markerRepo.findById(1).orElseThrow()
        marker.enabledAt = Instant.now().minusSeconds(3_600)
        markerRepo.saveAndFlush(marker)
    }

    @Test
    fun `migration records when evidence collection began`() {
        assertEquals(1, markerRepo.count())
    }

    @Test
    fun `opening and closing homework leaves evidence without active time or a submission`() {
        val assignmentId = fixture.assign(teacher, fixture.pictureMaterial(teacher), "student-1", "student-2")

        homeworkController.openMyHomeworkAttempt(studentOne, assignmentId)

        val recipients = assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients
        val opened = recipients.single { it.studentSubject == "student-1" }.evidence!!
        assertTrue(opened.opened)
        assertEquals(1, opened.sessionCount)
        assertEquals(0, opened.activeSeconds)
        assertNotNull(opened.firstOpenedAt)
        assertNull(opened.gameActiveSeconds)
        val untouched = recipients.single { it.studentSubject == "student-2" }.evidence!!
        assertFalse(untouched.opened)
        assertEquals(0, untouched.sessionCount)
        assertTrue(submissionRepo.findAll().none { it.submittedAt != null })
    }

    @Test
    fun `server credits real elapsed time and a client cannot inflate it`() {
        val assignmentId = fixture.assign(teacher, fixture.pictureMaterial(teacher), "student-1")
        val sessionId = homeworkController.openMyHomeworkAttempt(studentOne, assignmentId).sessionId
        fun signal(actions: Int = 3) =
            homeworkController.signalMyHomeworkAttempt(studentOne, assignmentId, sessionId, HomeworkAttemptSignalRequest(actions))

        fixture.ageSession(sessionId, 15)
        assertEquals(15, signal().activeSeconds)
        assertEquals(15, signal().activeSeconds, "a signal right after the previous one is ignored")
        fixture.ageSession(sessionId, 25)
        assertEquals(35, signal().activeSeconds, "one signal never credits more than the cap")
        fixture.ageSession(sessionId, 600)
        assertEquals(35, signal(5_000).activeSeconds, "a long silence is not credited")

        fixture.ageSession(sessionId, 60)
        val second = homeworkController.openMyHomeworkAttempt(studentOne, assignmentId)
        assertEquals(sessionId, second.sessionId, "an immediate reopen reuses the session")
        val evidence = assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients.single().evidence!!
        assertEquals(35, evidence.activeSeconds)
        assertEquals(206, evidence.actionCount, "actions per signal are capped")
    }

    @Test
    fun `a later visit is a separate session`() {
        val assignmentId = fixture.assign(teacher, fixture.pictureMaterial(teacher), "student-1")
        val first = homeworkController.openMyHomeworkAttempt(studentOne, assignmentId).sessionId
        val session = sessionRepo.findById(first).orElseThrow()
        session.startedAt = Instant.now().minusSeconds(3_600)
        sessionRepo.saveAndFlush(session)

        val second = homeworkController.openMyHomeworkAttempt(studentOne, assignmentId).sessionId

        assertTrue(first != second)
        assertEquals(2, assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients.single().evidence!!.sessionCount)
    }

    @Test
    fun `another student's session and assignment are not disclosed`() {
        val assignmentId = fixture.assign(teacher, fixture.pictureMaterial(teacher), "student-1")
        val sessionId = homeworkController.openMyHomeworkAttempt(studentOne, assignmentId).sessionId

        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> {
                homeworkController.signalMyHomeworkAttempt(studentTwo, assignmentId, sessionId, HomeworkAttemptSignalRequest(1))
            }.statusCode,
        )
        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> { homeworkController.openMyHomeworkAttempt(studentTwo, assignmentId) }.statusCode,
        )
    }

    @Test
    fun `game time is credited per game block and unknown blocks are ignored`() {
        val assignmentId = fixture.assign(teacher, fixture.gameMaterial(teacher), "student-1")
        val sessionId = homeworkController.openMyHomeworkAttempt(studentOne, assignmentId).sessionId
        fun signal(block: String?) = homeworkController.signalMyHomeworkAttempt(
            studentOne, assignmentId, sessionId, HomeworkAttemptSignalRequest(actions = 2, gameBlockId = block),
        )

        fixture.ageSession(sessionId, 15)
        assertEquals(15, signal("game").gameActiveSeconds)
        fixture.ageSession(sessionId, 15)
        assertEquals(15, signal("not-a-game").gameActiveSeconds)
        fixture.ageSession(sessionId, 15)
        assertEquals(15, signal(null).gameActiveSeconds, "time on the page outside the game is not game time")

        val evidence = assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients.single().evidence!!
        assertEquals(45, evidence.activeSeconds)
        assertEquals(15, evidence.gameActiveSeconds)
        assertEquals("Farm game", evidence.games.single().title)
    }

    @Test
    fun `server marks untouched picture and unplayed game submissions as empty`() {
        val pictureId = fixture.pictureMaterial(teacher)
        val emptyPicture = fixture.assign(teacher, pictureId, "student-1")
        val workedPicture = fixture.assign(teacher, pictureId, "student-2")
        assertEquals("EMPTY", fixture.submit(studentOne, emptyPicture, pictureId).effortState)
        assertEquals("HAS_WORK", fixture.submit(studentTwo, workedPicture, pictureId, fixture.textMark()).effortState)

        val gameId = fixture.gameMaterial(teacher)
        val game = fixture.assign(teacher, gameId, "student-1")
        val sessionId = homeworkController.openMyHomeworkAttempt(studentOne, game).sessionId
        fixture.ageSession(sessionId, 20)
        homeworkController.signalMyHomeworkAttempt(studentOne, game, sessionId, HomeworkAttemptSignalRequest(1, "game"))
        assertEquals("EMPTY", fixture.submit(studentOne, game, gameId).effortState, "20 seconds is below the threshold")
        fixture.ageSession(sessionId, 20)
        homeworkController.signalMyHomeworkAttempt(studentOne, game, sessionId, HomeworkAttemptSignalRequest(1, "game"))
        assertEquals("HAS_WORK", fixture.submit(studentOne, game, gameId).effortState)

        val recipient = assignmentController.getHomeworkAssignment(teacher, emptyPicture).recipients.single()
        assertEquals("EMPTY", recipient.effortState)
        assertTrue(recipient.submitted)
    }

    @Test
    fun `an answer block that holds only its type label and blanks is still empty`() {
        val materialId = fixture.material(
            teacher,
            """{"id":"gaps","type":"fillGaps","title":"Complete","items":[{"id":"item-cat","prompt":"A pet: ___","answer":"cat"}]}""",
        )
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fun submit(value: String) = assignmentController.saveMyHomeworkAssignmentSubmission(
            studentOne,
            assignmentId,
            MaterialSubmissionRequest(
                content = objectMapper.readTree(
                    """{"schemaVersion":1,"materialId":"$materialId","answers":{"gaps":{"type":"fillGaps","items":{"item-cat":"$value"}}}}""",
                ),
                submitted = true,
            ),
        )

        assertEquals("EMPTY", submit("  ").effortState)
        assertEquals("HAS_WORK", submit("cat").effortState)
    }

    @Test
    fun `an older client that sends only content still submits`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")

        val saved = assignmentController.saveMyHomeworkAssignmentSubmission(
            studentOne,
            assignmentId,
            MaterialSubmissionRequest(content = objectMapper.readTree("""{"schemaVersion":1,"materialId":"$materialId","answers":{}}""")),
        )

        assertNotNull(saved.submittedAt)
        assertEquals("EMPTY", saved.effortState)
        assertEquals(1, assignmentController.getHomeworkAssignment(teacher, assignmentId).assignment.awaitingReviewCount)
    }

    @Test
    fun `review moves from awaiting to accepted or returned and back on resubmission`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1", "student-2")
        fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())
        fixture.submit(studentTwo, assignmentId, materialId, fixture.textMark("plays"))
        assertEquals(2, homeworkController.getHomeworkReviewCount(teacher).count)
        assertEquals(2, assignmentController.listHomeworkAssignments(teacher).single().awaitingReviewCount)

        val accepted = homeworkController.reviewHomeworkAssignment(
            teacher, assignmentId, "student-1", HomeworkReviewRequest(VocabularyHomeworkReviewAction.ACCEPT),
        )
        assertEquals("ACCEPT", accepted.recipients.single { it.studentSubject == "student-1" }.reviewState)
        homeworkController.reviewHomeworkAssignment(
            teacher, assignmentId, "student-2", HomeworkReviewRequest(VocabularyHomeworkReviewAction.RETURN, "  Finish task 3  "),
        )
        assertEquals(0, homeworkController.getHomeworkReviewCount(teacher).count)

        val returned = assignmentController.listMyHomeworkAssignments(studentTwo).single()
        assertEquals("RETURN", returned.myReviewState)
        assertEquals("Finish task 3", returned.myReviewNote)
        assertEquals(0, returned.awaitingReviewCount, "a learner never sees the class-wide count")

        val opened = assignmentController.getMyHomeworkAssignment(studentTwo, assignmentId).assignment
        assertEquals("RETURN", opened.myReviewState, "the opened homework shows the decision too")
        assertEquals("Finish task 3", opened.myReviewNote)
        assertEquals("ACCEPT", assignmentController.getMyHomeworkAssignment(studentOne, assignmentId).assignment.myReviewState)

        fixture.submit(studentTwo, assignmentId, materialId, fixture.textMark("is playing"))
        val resubmitted = assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients
            .single { it.studentSubject == "student-2" }
        assertEquals("AWAITING_REVIEW", resubmitted.reviewState)
        assertNull(resubmitted.reviewNote)
        assertEquals(1, homeworkController.getHomeworkReviewCount(teacher).count)
        assertEquals(
            0,
            assignmentController.getMyHomeworkAssignment(studentOne, assignmentId).assignment.awaitingReviewCount,
            "nor in the opened homework",
        )
    }

    @Test
    fun `a teacher without access cannot review and a draft cannot be reviewed`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1", "student-2")
        fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())
        userProfileStore.currentUserId(otherTeacher)
        val request = HomeworkReviewRequest(VocabularyHomeworkReviewAction.ACCEPT)

        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> {
                homeworkController.reviewHomeworkAssignment(otherTeacher, assignmentId, "student-1", request)
            }.statusCode,
        )
        assertEquals(
            HttpStatus.FORBIDDEN,
            assertFailsWith<ResponseStatusException> {
                homeworkController.reviewHomeworkAssignment(studentTwo, assignmentId, "student-1", request)
            }.statusCode,
        )
        assertEquals(
            HttpStatus.CONFLICT,
            assertFailsWith<ResponseStatusException> {
                homeworkController.reviewHomeworkAssignment(teacher, assignmentId, "student-2", request)
            }.statusCode,
        )
    }

    @Test
    fun `submission and review notify the teacher and the learner but no other student`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1", "student-2")
        applicationEvents.clear()

        fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())
        homeworkController.reviewHomeworkAssignment(
            teacher, assignmentId, "student-1", HomeworkReviewRequest(VocabularyHomeworkReviewAction.RETURN, "Again"),
        )

        val events = applicationEvents.stream(AssignmentChangedEvent::class.java).toList()
        assertEquals(listOf("SUBMITTED", "REVIEW_RETURNED"), events.map { it.change })
        events.forEach { event -> assertEquals(setOf("teacher-1", "student-1"), event.visibleSubjects) }
    }

    @Test
    fun `review queue is scoped, ordered from the earliest and costs the same for one or many works`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1", "student-2")
        fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())
        val statistics = entityManagerFactory.unwrap(SessionFactory::class.java).statistics
        statistics.clear()
        assertEquals(1, homeworkController.listHomeworkReviewQueue(teacher).size)
        val statementsForOne = statistics.prepareStatementCount

        fixture.submit(studentTwo, assignmentId, materialId)
        val earliest = submissionRepo.findAll().single { it.effortState == "EMPTY" }
        earliest.submittedAt = Instant.now().minusSeconds(7_200)
        submissionRepo.saveAndFlush(earliest)
        statistics.clear()
        val queue = homeworkController.listHomeworkReviewQueue(teacher)
        assertEquals(statementsForOne, statistics.prepareStatementCount)

        assertEquals(listOf("student-2", "student-1"), queue.map { it.studentSubject })
        assertEquals(listOf("EMPTY", "HAS_WORK"), queue.map { it.effortState })
        assertTrue(queue.all { it.evidence.opened && it.submissionId != null })
        userProfileStore.currentUserId(otherTeacher)
        assertTrue(homeworkController.listHomeworkReviewQueue(otherTeacher).isEmpty())
        assertEquals(0, homeworkController.getHomeworkReviewCount(otherTeacher).count)
        assertEquals(2, homeworkController.getHomeworkReviewCount(admin).count)
        assertEquals(
            HttpStatus.FORBIDDEN,
            assertFailsWith<ResponseStatusException> { homeworkController.listHomeworkReviewQueue(studentOne) }.statusCode,
        )
    }

    @Test
    fun `screening stays off unless the environment enables it`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")

        fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())

        assertEquals(0, screeningJobRepo.count())
        assertNull(assignmentController.getHomeworkAssignment(teacher, assignmentId).recipients.single().screening)
    }

    @Test
    fun `progress counts only homework assigned after evidence collection began and hides it from students`() {
        val materialId = fixture.pictureMaterial(teacher)
        val overdue = Instant.now().minusSeconds(86_400)
        val before = fixture.assign(teacher, materialId, "student-1", dueAt = overdue)
        val beforeEntity = assignmentRepo.findById(before).orElseThrow()
        beforeEntity.createdAt = Instant.now().minusSeconds(86_400 * 2L)
        assignmentRepo.saveAndFlush(beforeEntity)
        assertTrue(homeworkController.listHomeworkStudentProgress(teacher).isEmpty())

        val done = fixture.assign(teacher, materialId, "student-1", "student-2", dueAt = overdue)
        fixture.submit(studentOne, done, materialId, fixture.textMark())
        homeworkController.reviewHomeworkAssignment(teacher, done, "student-1", HomeworkReviewRequest(VocabularyHomeworkReviewAction.ACCEPT))

        val students = homeworkController.listHomeworkStudentProgress(teacher)
        assertEquals(listOf("INSUFFICIENT_DATA", "INSUFFICIENT_DATA"), students.map { it.indicator }, "one homework is too little")
        assertEquals(1, students.single { it.studentSubject == "student-2" }.notOpenedCount)

        val second = fixture.assign(teacher, materialId, "student-1", "student-2", dueAt = overdue)
        fixture.submit(studentOne, second, materialId, fixture.textMark())
        val indicators = homeworkController.listHomeworkStudentProgress(teacher).map { it.studentSubject to it.indicator }
        assertEquals(listOf("student-2" to "RED", "student-1" to "GREEN"), indicators, "the weakest comes first")

        assertEquals(
            setOf("student-1", "student-2"),
            homeworkController.listHomeworkStudentProgress(admin).map { it.studentSubject }.toSet(),
        )
        assertEquals("GREEN", homeworkController.getHomeworkStudentProgress(admin, "student-1").student.indicator)
        val history = homeworkController.getHomeworkStudentProgress(teacher, "student-1")
        assertEquals(setOf("ACCEPTED", "SUBMITTED"), history.items.map { it.outcome }.toSet())
        userProfileStore.currentUserId(otherTeacher)
        assertTrue(homeworkController.listHomeworkStudentProgress(otherTeacher).isEmpty())
        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> { homeworkController.getHomeworkStudentProgress(otherTeacher, "student-1") }.statusCode,
        )
        assertEquals(
            HttpStatus.FORBIDDEN,
            assertFailsWith<ResponseStatusException> { homeworkController.listHomeworkStudentProgress(studentOne) }.statusCode,
        )
    }

    @Test
    fun `deleting a learner removes their attempt evidence`() {
        val gameId = fixture.gameMaterial(teacher)
        val assignmentId = fixture.assign(teacher, gameId, "student-1", "student-2")
        listOf(studentOne, studentTwo).forEach { student ->
            val sessionId = homeworkController.openMyHomeworkAttempt(student, assignmentId).sessionId
            fixture.ageSession(sessionId, 15)
            homeworkController.signalMyHomeworkAttempt(student, assignmentId, sessionId, HomeworkAttemptSignalRequest(1, "game"))
        }
        val deletedId = appUserRepo.findByKeycloakSubject("student-1")!!.id

        deletionCleanup.removeFutureStudentAssignments(deletedId)

        assertTrue(sessionRepo.findAll().none { it.studentUserId == deletedId })
        assertTrue(gameTimeRepo.findAll().none { it.studentUserId == deletedId })
        assertEquals(1, sessionRepo.count())
        assertEquals(1, gameTimeRepo.count())
        val recipient = assignmentRecipientRepo.findByAssignmentIdAndStudentUserId(assignmentId, deletedId)!!
        assertEquals(0, recipient.attemptActiveSeconds)
        assertNull(recipient.firstOpenedAt)
    }

    @Test
    fun `a delegated teacher sees and reviews only the delegated student until the delegation ends`() {
        val materialId = fixture.pictureMaterial(teacher)
        val overdue = Instant.now().minusSeconds(86_400)
        val first = fixture.assign(teacher, materialId, "student-1", "student-2", dueAt = overdue)
        val second = fixture.assign(teacher, materialId, "student-1", "student-2", dueAt = overdue)
        listOf(first, second).forEach { assignmentId ->
            homeworkController.openMyHomeworkAttempt(studentOne, assignmentId)
            fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())
            fixture.submit(studentTwo, assignmentId, materialId, fixture.textMark())
        }
        val delegateId = userProfileStore.currentUserId(otherTeacher)
        val primaryId = appUserRepo.findByKeycloakSubject("teacher-1")!!.id
        val now = Instant.now()
        val delegation = teacherDelegationRepo.saveAndFlush(
            TeacherDelegationEntity(
                primaryTeacherUserId = primaryId,
                delegateTeacherUserId = delegateId,
                startsAt = now.minus(Duration.ofHours(1)),
                endsAt = now.plus(Duration.ofDays(1)),
                createdByUserId = primaryId,
                createdAt = now,
            ),
        )
        teacherDelegationStudentRepo.saveAndFlush(
            TeacherDelegationStudentEntity(
                delegationId = delegation.id,
                studentUserId = appUserRepo.findByKeycloakSubject("student-1")!!.id,
                createdAt = now,
            ),
        )
        val accept = HomeworkReviewRequest(VocabularyHomeworkReviewAction.ACCEPT)

        val visible = assignmentController.getHomeworkAssignment(otherTeacher, first).recipients.single()
        assertEquals("student-1", visible.studentSubject)
        assertTrue(visible.evidence!!.opened)
        assertEquals(listOf("student-1", "student-1"), homeworkController.listHomeworkReviewQueue(otherTeacher).map { it.studentSubject })
        assertEquals(2, homeworkController.getHomeworkReviewCount(otherTeacher).count)
        assertEquals(4, homeworkController.getHomeworkReviewCount(teacher).count)
        assertEquals(listOf("student-1"), homeworkController.listHomeworkStudentProgress(otherTeacher).map { it.studentSubject })
        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> {
                homeworkController.reviewHomeworkAssignment(otherTeacher, first, "student-2", accept)
            }.statusCode,
        )
        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> { homeworkController.getHomeworkStudentProgress(otherTeacher, "student-2") }.statusCode,
        )
        val reviewed = homeworkController.reviewHomeworkAssignment(otherTeacher, first, "student-1", accept)
        assertEquals(listOf("student-1"), reviewed.recipients.map { it.studentSubject })
        assertEquals("ACCEPT", reviewed.recipients.single().reviewState)

        delegation.endsAt = now.minusSeconds(60)
        teacherDelegationRepo.saveAndFlush(delegation)

        assertTrue(homeworkController.listHomeworkReviewQueue(otherTeacher).isEmpty())
        assertEquals(0, homeworkController.getHomeworkReviewCount(otherTeacher).count)
        assertTrue(homeworkController.listHomeworkStudentProgress(otherTeacher).isEmpty())
        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> {
                homeworkController.reviewHomeworkAssignment(otherTeacher, second, "student-1", accept)
            }.statusCode,
        )
    }

    @Test
    fun `vocabulary homework shows its own activity as evidence and joins the review queue`() {
        val created = assignmentStore.createVocabularyHomework(
            teacher,
            VocabularyHomeworkRequest(
                studentSubjects = listOf("student-1"),
                completionPolicy = VocabularyHomeworkCompletionPolicy.TEACHER_REVIEW,
            ),
        )
        val sessionId = UUID.randomUUID()
        assignmentStore.applyVocabularyPreparation(
            created.assignment.id,
            VocabularyAssignmentPreparationResponse(UUID.randomUUID(), listOf(VocabularyAssignmentSessionRef(sessionId, "student-1"))),
            "teacher-1",
        )
        val untouched = assignmentController.getHomeworkAssignment(teacher, created.assignment.id).recipients.single().evidence!!
        assertFalse(untouched.opened)

        assignmentStore.updateVocabularyProgress(
            created.assignment.id,
            VocabularyAssignmentProgressUpdateRequest(
                eventId = UUID.randomUUID(),
                sessionId = sessionId,
                ownerSubject = "student-1",
                revision = 1,
                state = "AWAITING_REVIEW",
                completionRatio = BigDecimal.ONE,
                accuracy = BigDecimal("0.25"),
                difficultWordCount = 3,
                learnerSnapshotId = sessionId,
                distinctGradedPrompts = 8,
                distinctEntries = 4,
                hintsUsed = 2,
                activeDurationMs = 95_000,
                masteryRatio = BigDecimal("0.50"),
                completionPolicy = VocabularyHomeworkCompletionPolicy.TEACHER_REVIEW,
                completionPolicyVersion = "vocabulary-homework-v1",
                updatedAt = Instant.now(),
            ),
        )

        val evidence = assignmentController.getHomeworkAssignment(teacher, created.assignment.id).recipients.single().evidence!!
        assertTrue(evidence.opened)
        assertEquals(95, evidence.activeSeconds)
        assertEquals(8, evidence.actionCount)
        assertNotNull(evidence.lastActiveAt)
        val queued = homeworkController.listHomeworkReviewQueue(teacher).single()
        assertEquals("VOCABULARY_PRACTICE", queued.contentKind)
        assertNull(queued.submissionId)
        assertEquals("HAS_WORK", queued.effortState)
        assertEquals(1, assignmentController.listHomeworkAssignments(teacher).single().awaitingReviewCount)
        assertEquals(
            HttpStatus.NOT_FOUND,
            assertFailsWith<ResponseStatusException> {
                homeworkController.reviewHomeworkAssignment(
                    teacher, created.assignment.id, "student-1", HomeworkReviewRequest(VocabularyHomeworkReviewAction.ACCEPT),
                )
            }.statusCode,
            "vocabulary homework keeps its own review endpoint",
        )
    }

    @Test
    fun `student responses never carry the automatic check`() {
        val materialId = fixture.pictureMaterial(teacher)
        val assignmentId = fixture.assign(teacher, materialId, "student-1")
        fixture.submit(studentOne, assignmentId, materialId, fixture.textMark())

        val studentView = objectMapper.writeValueAsString(
            listOf(
                assignmentController.getMyHomeworkAssignment(studentOne, assignmentId),
                assignmentController.listMyHomeworkAssignments(studentOne),
                assignmentController.getMyHomeworkAssignmentSubmission(studentOne, assignmentId),
            ),
        )

        assertFalse(studentView.contains("screening"))
        assertFalse(studentView.contains("verdict"))
    }
}
