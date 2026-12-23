package com.playsay.gateway

import com.playsay.gateway.controller.AssignmentController
import com.playsay.gateway.controller.LessonAdmissionController
import com.playsay.gateway.controller.LessonEntryController
import com.playsay.gateway.controller.LiveKitRoomController
import com.playsay.gateway.dto.LessonAccessAttemptResponse
import com.playsay.gateway.dto.LessonCodeAccessStartRequest
import com.playsay.gateway.dto.LessonGuestRequest
import com.playsay.gateway.dto.LessonGuestSettingsRequest
import com.playsay.gateway.dto.LessonGuestSettingsResponse
import com.playsay.gateway.dto.LessonHomeworkRequest
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.dto.ScheduledLessonResponse
import com.playsay.gateway.dto.ScheduledLessonScheduleUpdateRequest
import com.playsay.gateway.entity.StudentProfileEntity
import com.playsay.gateway.entity.TeacherDelegationEntity
import com.playsay.gateway.entity.TeacherDelegationStudentEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.AssignmentIntegrationOutboxRepo
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.mcp.port.McpClassroom
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.service.LessonAccessDecision
import com.playsay.gateway.service.LessonGuestSeatStates
import com.playsay.gateway.service.MaterialReadAccessPolicy
import com.playsay.gateway.service.ScheduledLessonAuthorizationService
import com.playsay.gateway.service.game.LessonGameAccessService
import com.playsay.gateway.utils.MetaData
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.http.HttpStatus
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.security.core.authority.SimpleGrantedAuthority
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.test.context.TestPropertySource
import org.springframework.web.server.ResponseStatusException

/** The whole guest path of a lesson whose teacher never touched guest settings. */
@TestPropertySource(
    properties = [
        "playsay.lesson-guest.issuer-uri=https://auth.test/realms/playsay-lesson-guest",
        "playsay.lesson-guest.jwk-set-uri=http://keycloak.test/realms/playsay-lesson-guest/certs",
        "playsay.lesson-guest.cleanup-delay-ms=86400000",
    ],
)
@Import(LessonGuestDefaultAccessTest.ShiftableClockConfig::class)
class LessonGuestDefaultAccessTest : ScheduledLessonControllerTestFixture() {
    @Autowired private lateinit var entryController: LessonEntryController
    @Autowired private lateinit var admissionController: LessonAdmissionController
    @Autowired private lateinit var roomController: LiveKitRoomController
    @Autowired private lateinit var lessonAccess: LessonAccessDecision
    @Autowired private lateinit var lessonAuthorization: ScheduledLessonAuthorizationService
    @Autowired private lateinit var gameAccess: LessonGameAccessService
    @Autowired private lateinit var materialAccess: MaterialReadAccessPolicy
    @Autowired private lateinit var assignmentController: AssignmentController
    @Autowired private lateinit var mcpClassroom: McpClassroom
    @Autowired private lateinit var assignmentRepo: AssignmentRepo
    @Autowired private lateinit var assignmentRecipientRepo: AssignmentRecipientRepo
    @Autowired private lateinit var assignmentIntegrationOutboxRepo: AssignmentIntegrationOutboxRepo

    private val teacher by lazy { authentication("teacher-1", "teacher.one", "ROLE_TEACHER") }
    private val servletRequest = MockHttpServletRequest()

    @TestConfiguration
    class ShiftableClockConfig {
        @Bean @Primary
        fun shiftableClock(): Clock = ShiftableClock
    }

    object ShiftableClock : Clock() {
        var shift: Duration = Duration.ZERO
        override fun getZone(): ZoneId = ZoneOffset.UTC
        override fun withZone(zone: ZoneId): Clock = this
        override fun instant(): Instant = Instant.now().plus(shift)
    }

    @BeforeEach
    fun resetClock() {
        ShiftableClock.shift = Duration.ZERO
    }

    @AfterEach
    fun removeAssignments() {
        assignmentIntegrationOutboxRepo.deleteAllInBatch()
        assignmentRecipientRepo.deleteAllInBatch()
        assignmentRepo.deleteAllInBatch()
    }

    @Test
    fun `untouched individual lesson with a student admits a guest from the link after the teacher agrees`() {
        val lesson = lesson()
        val start = start(lesson)

        assertEquals(true, start.guestAccess)
        assertEquals("WAITING_FOR_TEACHER", ask(lesson, start).status)
        assertNull(status(lesson, start).authorizationUrl)
        val pending = admissionController.overview(teacher, lesson.id).pendingLobby.single()
        assertEquals("Маша", pending.displayLabel)
        assertTrue(pending.guest)

        admissionController.admitGuest(teacher, lesson.id, pending.attemptId)

        assertEquals("AUTHORIZATION_READY", status(lesson, start).status)
        assertTrue(lessonAccess.isParticipant(lesson.id, "student-1"))
        assertTrue(lessonAccess.isParticipant(lesson.id, "guest-${start.attemptId}"))
    }

    @Test
    fun `effective mode follows lesson type and roster until the teacher chooses otherwise`() {
        assertEquals(LessonGuestSettingsResponse(true, false, 1), settings(lesson()))
        assertEquals(LessonGuestSettingsResponse(true, false, 1), settings(lesson(students = emptyList(), start = futureStart(120))))
        assertEquals(LessonGuestSettingsResponse(true, false, 20), settings(lesson(type = GROUP, start = futureStart(240))))
        assertEquals(
            LessonGuestSettingsResponse(true, true, 3),
            settings(lesson(type = GROUP, guests = LessonGuestSettingsRequest(true, true, 3), start = futureStart(360))),
        )
    }

    @Test
    fun `closed guest entry survives rescheduling and rejects a direct request generically`() {
        val lesson = lesson()
        admissionController.updateGuestSettings(teacher, lesson.id, LessonGuestSettingsRequest(false))
        scheduleController.update(teacher, lesson.id, request(start = futureStart(10)))

        assertEquals(LessonGuestSettingsResponse(false, false, 0), settings(lesson))
        val start = start(lesson)
        assertEquals(false, start.guestAccess)
        val error = assertFailsWith<ProjectResponseException> { ask(lesson, start) }
        assertEquals(HttpStatus.NOT_FOUND, error.statusCode)
        assertEquals(MetaData.ErrorCodes.LESSON_GUEST_UNAVAILABLE, error.errorCode)
    }

    @Test
    fun `lesson created with guest entry switched off stays closed`() {
        assertFalse(settings(lesson(guests = LessonGuestSettingsRequest(false))).enabled)
    }

    @Test
    fun `closing guest entry fences a guest who is already admitted`() {
        val lesson = lesson()
        val start = admittedGuest(lesson)

        admissionController.updateGuestSettings(teacher, lesson.id, LessonGuestSettingsRequest(false))

        assertFalse(lessonAccess.isParticipant(lesson.id, "guest-${start.attemptId}"))
    }

    @Test
    fun `automatic entry is rejected next to a student and dropped when a student joins the lesson`() {
        val withStudent = lesson(start = futureStart(120))
        assertFailsWith<ProjectResponseException> {
            admissionController.updateGuestSettings(teacher, withStudent.id, LessonGuestSettingsRequest(true, true, 1))
        }

        val guestOnly = lesson(students = emptyList(), guests = LessonGuestSettingsRequest(true, true, 1))
        assertTrue(settings(guestOnly).autoAdmit)
        scheduleController.update(teacher, guestOnly.id, request())

        assertEquals(LessonGuestSettingsResponse(true, false, 1), settings(guestOnly))
        assertEquals("WAITING_FOR_TEACHER", ask(guestOnly, start(guestOnly)).status)
    }

    @Test
    fun `stored columns stay valid for the previous release`() {
        fun stored(lesson: ScheduledLessonResponse) = lessonRepo.findById(lesson.id).orElseThrow()
            .let { listOf(it.guestAccessEnabled, it.guestAutoAdmit, it.guestMaxCount) }

        val withStudent = lesson(start = futureStart(120))
        admissionController.updateGuestSettings(teacher, withStudent.id, LessonGuestSettingsRequest(true, false, 1))
        assertEquals(listOf<Any>(false, false, 0), stored(withStudent))

        val guestOnly = lesson(students = emptyList(), guests = LessonGuestSettingsRequest(true, true, 1))
        assertEquals(listOf<Any>(true, true, 1), stored(guestOnly))
        scheduleController.update(teacher, guestOnly.id, request())
        assertEquals(listOf<Any>(false, false, 0), stored(guestOnly))
    }

    @Test
    fun `second guest of an individual lesson is refused and keeps waiting`() {
        val lesson = lesson()
        admittedGuest(lesson)
        val second = start(lesson)
        ask(lesson, second)

        val error = assertFailsWith<ProjectResponseException> { admissionController.admitGuest(teacher, lesson.id, second.attemptId) }

        assertEquals(MetaData.ErrorCodes.LESSON_GUEST_LIMIT_REACHED, error.errorCode)
        assertEquals("WAITING_FOR_TEACHER", status(lesson, second).status)
        assertEquals(second.attemptId, admissionController.overview(teacher, lesson.id).pendingLobby.single().attemptId)
    }

    @Test
    fun `request stays pending for twenty five minutes while the page keeps polling`() {
        val lesson = lesson()
        val start = start(lesson)
        ask(lesson, start)

        repeat(25) { minute ->
            ShiftableClock.shift = Duration.ofMinutes(minute + 1L)
            assertEquals("WAITING_FOR_TEACHER", status(lesson, start).status)
        }

        admissionController.admitGuest(teacher, lesson.id, start.attemptId)
        assertEquals("AUTHORIZATION_READY", status(lesson, start).status)
    }

    @Test
    fun `request disappears within ten minutes after the page is closed`() {
        val lesson = lesson()
        val start = start(lesson)
        ask(lesson, start)
        ShiftableClock.shift = Duration.ofMinutes(8)
        status(lesson, start)

        ShiftableClock.shift = Duration.ofMinutes(18).plusSeconds(5)

        assertTrue(admissionController.overview(teacher, lesson.id).pendingLobby.isEmpty())
    }

    @Test
    fun `waiting guest is told that the lesson closed`() {
        val lesson = lesson()
        val start = start(lesson)
        ask(lesson, start)
        scheduleController.complete(teacher, lesson.id)
        assertEquals("CLOSED", status(lesson, start).status)
    }

    @Test
    fun `waiting guest is told that the lesson closed once its deadline passes`() {
        val lesson = lesson()
        val start = start(lesson)
        ask(lesson, start)
        val deadline = requireNotNull(lesson.scheduledEnd).plus(Duration.ofMinutes(10))
        val untilDeadline = Duration.between(Instant.now(), deadline)
        generateSequence(Duration.ofMinutes(4)) { it.plusMinutes(4) }.takeWhile { it < untilDeadline }.forEach {
            ShiftableClock.shift = it
            assertEquals("WAITING_FOR_TEACHER", status(lesson, start).status)
        }

        ShiftableClock.shift = untilDeadline.plusSeconds(3)

        assertEquals("CLOSED", status(lesson, start).status)
        assertTrue(admissionController.overview(teacher, lesson.id).pendingLobby.isEmpty())
    }

    @Test
    fun `translation pauses while a guest is admitted and returns after the guest is kicked`() {
        val student = appUserRepo.findByKeycloakSubject("student-1")!!
        studentProfileRepo.save(StudentProfileEntity(userId = student.id, lessonTranslationAllowed = true))
        val lesson = lesson()
        scheduleController.start(teacher, lesson.id)
        assertTrue(translationAllowed(lesson))

        val guest = admittedGuest(lesson)
        assertFalse(translationAllowed(lesson))

        val subject = "guest-${guest.attemptId}"
        admissionController.kick(teacher, lesson.id, subject, null)
        assertEquals(LessonGuestSeatStates.KICKED, assertNotNull(lessonGuestSeatRepo.findFirstByGuestSubject(subject)).state)
        assertTrue(translationAllowed(lesson))
    }

    @Test
    fun `an admitted guest does not take the lesson away from a teacher who manages its students`() {
        val lesson = lesson()
        appUserRepo.seedPrimaryTeacherWithStudents("teacher-2", "other-student")
        val substitute = authentication("teacher-2", "teacher.two", "ROLE_TEACHER")
        delegate(from = "teacher-1", to = "teacher-2", student = "student-1")
        assertTrue(lessonAuthorization.canManageLesson(substitute, lesson.id))

        admittedGuest(lesson)

        assertTrue(lessonAuthorization.canManageLesson(substitute, lesson.id))
    }

    @Test
    fun `homework from a lesson with an admitted guest goes to its student only`() {
        val material = materialCrudController.create(teacher, LessonMaterialRequest(title = "Lesson", status = "PUBLISHED")).body!!
        val lesson = lesson(material = material.id)
        admittedGuest(lesson)

        val homework = assignmentController.createHomeworkFromScheduledLesson(teacher, lesson.id, LessonHomeworkRequest()).body!!

        assertEquals(1, homework.assignment.recipientCount)
    }

    @Test
    fun `rescheduling a lesson with an admitted guest reminds only the teacher and the student`() {
        val lesson = lesson()
        val guest = admittedGuest(lesson)
        val start = futureStart(120)

        scheduleController.reschedule(teacher, lesson.id, ScheduledLessonScheduleUpdateRequest(start, start.plus(Duration.ofMinutes(45))))

        val guestUserId = appUserRepo.findByKeycloakSubject("guest-${guest.attemptId}")!!.id
        val recipients = lessonEmailReminderRepo.findByLessonIdOrderByRecipientRoleAscRecipientUserIdAsc(lesson.id).map { it.recipientUserId }
        assertTrue(recipients.isNotEmpty())
        assertTrue(guestUserId !in recipients)
    }

    @Test
    fun `teacher tools keep access to a lesson with an admitted guest and list only its student`() {
        val lesson = lesson()
        admittedGuest(lesson)
        val owner = appUserRepo.findByKeycloakSubject("teacher-1")!!.id

        mcpClassroom.requireLesson(owner, lesson.id, true)

        val student = appUserRepo.findByKeycloakSubject("student-1")!!.id
        assertEquals(listOf(student), mcpClassroom.details(owner, lesson.id).participants.map { it.studentId })
    }

    @Test
    fun `an admitted guest follows the shared game and board state until the teacher removes the guest`() {
        val lesson = lesson()
        scheduleController.start(teacher, lesson.id)
        val guest = guestToken(lesson, admittedGuest(lesson))

        gameAccess.requireAccess(guest, lesson.id)

        assertFailsWith<ResponseStatusException> { gameAccess.requireAccess(guest, lesson.id, manager = true) }
        admissionController.kick(teacher, lesson.id, requireNotNull(guest.token.subject), null)
        assertFailsWith<ResponseStatusException> { gameAccess.requireAccess(guest, lesson.id) }
    }

    @Test
    fun `an admitted guest reads only the material of the lesson and loses it when removed`() {
        val material = materialCrudController.create(teacher, LessonMaterialRequest(title = "Lesson", status = "PUBLISHED")).body!!
        val other = materialCrudController.create(teacher, LessonMaterialRequest(title = "Other", status = "PUBLISHED")).body!!
        val lesson = lesson(material = material.id)
        scheduleController.start(teacher, lesson.id)
        val guest = guestToken(lesson, admittedGuest(lesson))

        assertEquals(material.id, materialAccess.requireReadable(guest, material.id).id)

        assertFailsWith<ProjectResponseException> { materialAccess.requireReadable(guest, other.id) }
        admissionController.kick(teacher, lesson.id, requireNotNull(guest.token.subject), null)
        assertFailsWith<ProjectResponseException> { materialAccess.requireReadable(guest, material.id) }
    }

    private fun guestToken(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse) = JwtAuthenticationToken(
        Jwt.withTokenValue("guest-token")
            .header("alg", "none")
            .subject("guest-${start.attemptId}")
            .claim("playsay_account_kind", "lesson_guest")
            .claim("playsay_lesson_id", lesson.id.toString())
            .build(),
        listOf(SimpleGrantedAuthority(MetaData.Authorities.LESSON_GUEST)),
    )

    private fun delegate(from: String, to: String, student: String) {
        val primaryId = appUserRepo.findByKeycloakSubject(from)!!.id
        val now = Instant.now()
        val delegation = teacherDelegationRepo.saveAndFlush(
            TeacherDelegationEntity(
                primaryTeacherUserId = primaryId,
                delegateTeacherUserId = appUserRepo.findByKeycloakSubject(to)!!.id,
                startsAt = now.minus(Duration.ofHours(1)),
                endsAt = now.plus(Duration.ofDays(1)),
                createdByUserId = primaryId,
                createdAt = now,
            ),
        )
        teacherDelegationStudentRepo.saveAndFlush(
            TeacherDelegationStudentEntity(
                delegationId = delegation.id,
                studentUserId = appUserRepo.findByKeycloakSubject(student)!!.id,
                createdAt = now,
            ),
        )
    }

    private fun translationAllowed(lesson: ScheduledLessonResponse) =
        roomController.createToken(teacher, lesson.id, null).lessonTranslationAllowed

    private fun admittedGuest(lesson: ScheduledLessonResponse): LessonAccessAttemptResponse = start(lesson).also { start ->
        ask(lesson, start)
        admissionController.admitGuest(teacher, lesson.id, start.attemptId)
    }

    private fun settings(lesson: ScheduledLessonResponse) = admissionController.guestSettings(teacher, lesson.id)

    private fun start(lesson: ScheduledLessonResponse): LessonAccessAttemptResponse = lessonAccessController.startByCode(
        "https://online.honeyschool.ru",
        LessonCodeAccessStartRequest(requireNotNull(lessonAccessController.getOrCreate(teacher, lesson.id).code)),
        servletRequest,
    )

    private fun ask(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse) = entryController.requestGuest(
        lesson.id, start.attemptId, requireNotNull(start.attemptSecret), LessonGuestRequest("Маша"), servletRequest,
    )

    private fun status(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse) =
        entryController.status(lesson.id, start.attemptId, requireNotNull(start.attemptSecret))

    private fun lesson(
        students: List<String> = listOf("student-1"),
        type: String = INDIVIDUAL,
        guests: LessonGuestSettingsRequest? = null,
        material: UUID? = null,
        start: Instant = futureStart(5),
    ): ScheduledLessonResponse =
        scheduleController.create(teacher, request(students, type, guests, start).copy(materialId = material)).body!!

    private fun request(
        students: List<String> = listOf("student-1"),
        type: String = INDIVIDUAL,
        guests: LessonGuestSettingsRequest? = null,
        start: Instant = futureStart(5),
    ) = ScheduledLessonRequest(
        scheduledStart = start,
        scheduledEnd = start.plus(Duration.ofMinutes(45)),
        type = type,
        participantSubjects = students,
        guestAccess = guests,
    )

    private companion object {
        const val INDIVIDUAL = MetaData.LessonTypes.INDIVIDUAL
        const val GROUP = MetaData.LessonTypes.GROUP
    }
}
