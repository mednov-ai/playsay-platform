package com.playsay.gateway

import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import com.playsay.gateway.controller.LessonEntryController
import com.playsay.gateway.dto.LessonAccessAttemptResponse
import com.playsay.gateway.dto.LessonCodeAccessStartRequest
import com.playsay.gateway.dto.LessonEmailCodeRequest
import com.playsay.gateway.dto.LessonEmailCodeVerifyRequest
import com.playsay.gateway.dto.LessonIdentityResolveResponse
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.dto.ScheduledLessonResponse
import com.playsay.gateway.entity.AppUserEntity
import com.playsay.gateway.entity.LessonParticipantEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.service.LessonEmailChallengeService
import com.playsay.gateway.utils.MetaData
import java.time.Duration
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.mock.web.MockHttpServletRequest

class LessonEmailCodeEntryTest : ScheduledLessonControllerTestFixture() {
    @Autowired private lateinit var entryController: LessonEntryController

    private val teacher by lazy { authentication("teacher-1", "teacher.one", "ROLE_TEACHER") }

    @Test
    fun `a mistyped code can be corrected`() {
        val lesson = lesson()
        val start = start(lesson)
        val code = requestCode(lesson, start)

        assertInvalid(lesson, start, wrong(code, 1))

        assertEquals("AUTHORIZATION_READY", verify(lesson, start, code).status)
    }

    @Test
    fun `five wrong codes make the correct code unusable`() {
        val lesson = lesson()
        val start = start(lesson)
        val code = requestCode(lesson, start)

        repeat(5) { assertInvalid(lesson, start, wrong(code, it + 1)) }

        assertInvalid(lesson, start, code)
    }

    @Test
    fun `a failed session handoff keeps the correct code usable`() {
        val lesson = lesson()
        val start = start(lesson)
        val code = requestCode(lesson, start)
        RecordingScheduledLessonRegistrationGateway.failLessonAssertion = true
        assertFailsWith<ProjectResponseException> { verify(lesson, start, code) }

        RecordingScheduledLessonRegistrationGateway.failLessonAssertion = false

        assertEquals("AUTHORIZATION_READY", verify(lesson, start, code).status)
    }

    @Test
    fun `email entry is offered only while a student is assigned`() {
        assertEquals(true, start(lesson()).emailCodeAvailable)
        assertEquals(false, start(lesson(students = emptyList(), start = futureStart(60))).emailCodeAvailable)
    }

    @Test
    fun `an admitted guest does not count as an assigned student`() {
        val lesson = lesson(students = emptyList())
        val now = Instant.now()
        val guest = appUserRepo.saveAndFlush(
            AppUserEntity(
                keycloakSubject = "guest-visitor", username = "guest-visitor", accountKind = "LESSON_GUEST", createdAt = now, updatedAt = now,
            ),
        )
        lessonParticipantRepo.saveAndFlush(LessonParticipantEntity(lessonId = lesson.id, studentUserId = guest.id))

        assertEquals(false, start(lesson).emailCodeAvailable)
    }

    @Test
    fun `operator sees why a code was not sent while the visitor does not`() {
        val logger = LoggerFactory.getLogger(LessonEmailChallengeService::class.java) as Logger
        val appender = ListAppender<ILoggingEvent>().apply { start() }
        logger.addAppender(appender)
        try {
            val lesson = lesson()
            val answers = mutableListOf(ask(lesson, start(lesson), STUDENT_EMAIL))
            answers += ask(lesson, start(lesson), "stranger@example.test")
            RecordingScheduledLessonRegistrationGateway.failLessonIdentityLookup = true
            answers += ask(lesson, start(lesson), STUDENT_EMAIL)
            RecordingScheduledLessonRegistrationGateway.failLessonIdentityLookup = false
            RecordingLessonReminderEmailClient.failFor = STUDENT_EMAIL
            answers += ask(lesson, start(lesson), STUDENT_EMAIL)

            assertEquals(1, answers.toSet().size)
            val text = appender.list.joinToString("\n") { it.formattedMessage }
            listOf("CODE_SENT", "NOT_ELIGIBLE", "IDENTITY_LOOKUP_FAILED", "EMAIL_DELIVERY_FAILED").forEach {
                assertTrue(text.contains("event=lesson_email_code outcome=$it"), "$it missing in:\n$text")
            }
            val code = RecordingLessonReminderEmailClient.sent.last().model.getValue("code").toString()
            listOf(STUDENT_EMAIL, "stranger@example.test", "student-1", "outcome=$code").forEach { assertFalse(text.contains(it), text) }
        } finally {
            logger.detachAppender(appender)
        }
    }

    private fun assertInvalid(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse, code: String) {
        val error = assertFailsWith<ProjectResponseException> { verify(lesson, start, code) }
        assertEquals(MetaData.ErrorCodes.LESSON_CODE_INVALID, error.errorCode)
    }

    @BeforeEach
    fun registerStudentEmail() {
        RecordingScheduledLessonRegistrationGateway.lessonIdentities[STUDENT_EMAIL] =
            LessonIdentityResolveResponse("student-1", STUDENT_EMAIL, "Student One", setOf("STUDENT"))
    }

    private fun requestCode(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse): String {
        ask(lesson, start, STUDENT_EMAIL)
        return RecordingLessonReminderEmailClient.sent.last { it.templateKey == "lesson-entry-code" }.model.getValue("code").toString()
    }

    private fun ask(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse, email: String) = entryController.requestEmailCode(
        lesson.id, start.attemptId, requireNotNull(start.attemptSecret), LessonEmailCodeRequest(email, "en"), MockHttpServletRequest(),
    ).body!!

    private fun verify(lesson: ScheduledLessonResponse, start: LessonAccessAttemptResponse, code: String) =
        entryController.verifyEmailCode(
            lesson.id, start.attemptId, requireNotNull(start.attemptSecret), LessonEmailCodeVerifyRequest(code),
        )

    private fun start(lesson: ScheduledLessonResponse): LessonAccessAttemptResponse = lessonAccessController.startByCode(
        "https://online.honeyschool.ru",
        LessonCodeAccessStartRequest(requireNotNull(lessonAccessController.getOrCreate(teacher, lesson.id).code)),
        MockHttpServletRequest(),
    )

    private fun lesson(
        students: List<String> = listOf("student-1"),
        start: Instant = futureStart(5),
    ): ScheduledLessonResponse {
        return scheduleController.create(
            teacher,
            ScheduledLessonRequest(
                scheduledStart = start,
                scheduledEnd = start.plus(Duration.ofMinutes(45)),
                type = "INDIVIDUAL",
                participantSubjects = students,
            ),
        ).body!!
    }

    private fun wrong(code: String, offset: Int): String = ((code.toInt() + offset) % 1_000_000).toString().padStart(6, '0')

    private companion object {
        const val STUDENT_EMAIL = "student.one@example.test"
    }
}
