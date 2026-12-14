package com.playsay.gateway

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.entity.LessonParticipantEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.mcp.dto.McpIdentity
import com.playsay.gateway.mcp.dto.McpTeacher
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.service.McpToolExecutor
import com.playsay.gateway.repo.schedule.LessonEmailReminderRepo
import com.playsay.gateway.service.ScheduledLessonStore
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.TimeUnit
import kotlin.test.*
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.test.context.TestPropertySource

@TestPropertySource(properties=["spring.datasource.url=jdbc:h2:mem:mcp-calendar;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"])
class McpScheduleTest : MaterialControllerTestFixture() {
    @Autowired private lateinit var commands: McpToolExecutor
    @Autowired private lateinit var calendar: ScheduledLessonStore
    @Autowired private lateinit var reminders: LessonEmailReminderRepo
    @Autowired private lateinit var mapper: ObjectMapper
    private val connection = UUID.randomUUID()
    private val rights = setOf("schedule:read", "schedule:create", "schedule:reschedule", "schedule:cancel")
    private val teacher get() = appUserRepo.findByKeycloakSubject("teacher-1")!!.id
    private val student get() = appUserRepo.findByKeycloakSubject("student-1")!!.id
    private val auth get() = authentication(subject = "teacher-1", role = "ROLE_TEACHER")
    private val start = Instant.parse("2035-01-01T17:00:00Z")
    private val period get() = mapOf("zone" to "UTC", "from" to "2035-01-01T17:00", "until" to "2035-01-01T18:15",
        "minutes" to 45, "participants" to listOf(mapOf("studentId" to student)))
    private val create get() = period + mapOf("action" to "create", "start" to "2035-01-01T17:00")
    private val series get() = create + ("recurrence" to mapOf("mode" to "WEEKLY_COUNT", "weekdays" to listOf("MONDAY"), "count" to 2))
    private fun call(name: String, data: Map<String, Any>, scopes: Set<String> = rights, token: UUID = connection): JsonNode {
        val actor = McpTeacher(teacher, McpIdentity(token, "test", "teacher-1", scopes, Long.MAX_VALUE))
        return mapper.valueToTree(commands.execute(actor, name, mapper.valueToTree(data)) { actor })
    }
    private fun confirm(request: Map<String, Any>) = mapOf("confirmed" to true, "commandId" to UUID.randomUUID(),
        "previewId" to call("preview_schedule_change", request).path("previewId").asText())
    private fun selected(action: String, vararg rows: Map<String, Any>) = mapOf("action" to action, "zone" to "UTC", "lessons" to rows.toList())
    private fun book(time: Instant) = calendar.create(auth, ScheduledLessonRequest(scheduledStart = time,
        scheduledEnd = time.plusSeconds(2700), participantSubjects = listOf("student-1")))
    private fun problem(code: String, action: () -> Unit) =
        assertFailsWith<ToolProblem>(block = action).also { assertEquals(code, it.code) }

    @AfterTest fun cleanReminders() = reminders.deleteAllInBatch()

    @Test fun participantBusyElsewhereAndHalfOpenBoundaries() {
        appUserRepo.seedPrimaryTeacherWithStudents("other", "other-student")
        val foreign = lessonRepo.saveAndFlush(LessonEntity(teacherUserId = appUserRepo.findByKeycloakSubject("other")!!.id,
            scheduledStart = start, scheduledEnd = start.plusSeconds(1800), status = "IN_PROGRESS", livekitRoomName = "foreign"))
        lessonParticipantRepo.saveAndFlush(LessonParticipantEntity(lessonId = foreign.id, studentUserId = student))
        val response = call("find_available_slots", period)
        assertEquals("2035-01-01T17:30Z", response.path("slots")[0].path("start").asText())
        assertFalse(response.toString().contains(foreign.id.toString()))
        assertTrue(call("find_available_slots", period + ("minutes" to 46)).path("slots").isEmpty)
        for ((time, minutes) in listOf("17:29" to 45, "17:00" to 30, "17:10" to 10, "16:45" to 60)) {
            val error = problem("SCHEDULE_CONFLICT") {
                call("preview_schedule_change", create + mapOf("start" to "2035-01-01T$time", "minutes" to minutes))
            }
            assertFalse(error.details.toString().contains(foreign.id.toString()))
            assertTrue("alternatives" in error.details.orEmpty())
        }
        val denied = problem("SCHEDULE_CONFLICT") { call("preview_schedule_change", create, setOf("schedule:create")) }
        assertFalse("alternatives" in denied.details.orEmpty())
        assertEquals(409, assertFailsWith<ProjectResponseException> { book(start) }.statusCode.value())
        book(start.plusSeconds(1800))
    }

    @Test fun seriesReplayTransferAndSelectiveCancel() {
        val cmd = confirm(series)
        assertEquals(0, lessonRepo.count())
        problem("CONFIRMATION_REQUIRED") { call("schedule_lessons", cmd + ("confirmed" to false)) }
        problem("PREVIEW_MISMATCH") { call("cancel_lessons", cmd) }
        problem("PREVIEW_MISMATCH") { call("schedule_lessons", cmd, token = UUID.randomUUID()) }
        val saved = call("schedule_lessons", cmd)
        assertEquals(saved, call("schedule_lessons", cmd))
        problem("PREVIEW_STALE") { call("schedule_lessons", cmd + ("commandId" to UUID.randomUUID())) }
        assertEquals(2, lessonRepo.count())
        val ids = saved.path("lessonIds").map { UUID.fromString(it.asText()) }
        val first = mapOf("lessonId" to ids.first())
        val second = mapOf("lessonId" to ids.last())
        val stale = confirm(selected("cancel", first, second))
        fun move(at: String) = first + mapOf("start" to at, "minutes" to 45)
        val transfer = confirm(selected("reschedule", move("2035-01-01T17:15")))
        call("reschedule_lessons", transfer)
        val count = reminders.count()
        call("reschedule_lessons", transfer)
        assertEquals(count, reminders.count())
        assertEquals(start.plusSeconds(900), lessonRepo.findById(ids.first()).get().scheduledStart)
        problem("PREVIEW_STALE") { call("cancel_lessons", stale) }
        assertTrue(lessonRepo.findAll().all { it.status == "SCHEDULED" })
        val cancel = confirm(selected("cancel", first))
        call("cancel_lessons", cancel)
        assertEquals("CANCELLED", lessonRepo.findById(ids.first()).get().status)
        assertEquals("SCHEDULED", lessonRepo.findById(ids.last()).get().status)
        assertTrue(reminders.findAll().none { it.lessonId == ids.first() && it.status == "PENDING" })
        assertTrue(reminders.findAll().any { it.lessonId == ids.last() && it.status == "PENDING" })
        book(start)
    }

    @Test fun staleAvailabilityAndPermissionsRollBackWholeSeries() {
        val cmd = confirm(series)
        book(start.plusSeconds(7 * 86400))
        val count = reminders.count()
        problem("SCHEDULE_CONFLICT") { call("schedule_lessons", cmd) }
        assertEquals(1, lessonRepo.count())
        assertEquals(count, reminders.count())
        val learner = appUserRepo.findById(student).get()
        learner.managedByTeacherUserId = null
        appUserRepo.saveAndFlush(learner)
        problem("NOT_FOUND") { call("schedule_lessons", cmd) }
        assertEquals(1, lessonRepo.count())
    }

    @Test fun calendarAndMcpCannotBothWin() {
        val cmd = confirm(create)
        val startTogether = CyclicBarrier(2)
        // The common pool may have only one worker on CI. Both callers must reach the barrier.
        val attempts = Executors.newFixedThreadPool(2).use { workers ->
            listOf<() -> Any>({ book(start) }, { call("schedule_lessons", cmd) }).map { attempt ->
                workers.submit<Result<Any>> {
                    startTogether.await(5, TimeUnit.SECONDS)
                    runCatching(attempt)
                }
            }.map { it.get(15, TimeUnit.SECONDS) }
        }
        assertEquals(1, attempts.count { it.isSuccess })
        val failure = attempts.single { it.isFailure }.exceptionOrNull()
        assertTrue(failure is ProjectResponseException && failure.statusCode.value() == 409 ||
            failure is ToolProblem && failure.code == "SCHEDULE_CONFLICT", failure.toString())
        assertEquals(1, lessonRepo.count())
    }

    @Test fun ambiguousNamesOnlyReturnAuthorizedAliasesWithoutBooking() {
        appUserRepo.seedPrimaryTeacherWithStudents("other", "other-student")
        val students = listOf("student-1", "student-2", "other-student").map {
            appUserRepo.findByKeycloakSubject(it)!!.apply { displayName = "Masha Smith" }
        }
        appUserRepo.saveAllAndFlush(students)
        val error = problem("CLARIFY_SELECTION") {
            call("preview_schedule_change", create + ("participants" to listOf(mapOf("name" to "Masha"))))
        }
        val choices = mapper.valueToTree<JsonNode>(error.details).path("choices")
        assertEquals(students.take(2).map { it.id.toString() }.toSet(), choices.map { it.path("studentId").asText() }.toSet())
        assertFalse(choices.toString().contains("Masha"))
        assertEquals(0, lessonRepo.count())
    }

    @Test fun timeZoneAndAmbiguousSelection() {
        for (date in listOf("2030-03-31T02:30", "2030-10-27T02:30")) {
            problem("CLARIFY_LOCAL_TIME") {
                call("preview_schedule_change", create + mapOf("zone" to "Europe/Berlin", "start" to date))
            }
        }
        problem("CLARIFY_SELECTION") { call("find_available_slots", period + ("participants" to listOf(emptyMap<String, Any>()))) }
    }

    @Test fun changingRosterAndSwappingTimesUseFinalCalendar() {
        val one = book(start)
        val two = book(start.plusSeconds(3600))
        val both = listOf(one.id, two.id)
        fun replacement(id: UUID, time: String) = mapOf("lessonId" to id, "start" to "2035-01-01T$time", "minutes" to 45)
        problem("SCHEDULE_CONFLICT") {
            confirm(selected("reschedule", replacement(one.id, "18:00"), replacement(two.id, "18:05")))
        }
        val swap = confirm(selected("reschedule", replacement(one.id, "18:00"), replacement(two.id, "17:00")))
        call("reschedule_lessons", swap)
        assertEquals(start.plusSeconds(3600), lessonRepo.findById(one.id).get().scheduledStart)
        assertEquals(start, lessonRepo.findById(two.id).get().scheduledStart)
        appUserRepo.seedPrimaryTeacherWithStudents("other", "other-student")
        val foreign = lessonRepo.saveAndFlush(LessonEntity(teacherUserId = appUserRepo.findByKeycloakSubject("other")!!.id,
            scheduledStart = start, scheduledEnd = start.plusSeconds(1800), status = "SCHEDULED", livekitRoomName = "foreign"))
        val second = appUserRepo.findByKeycloakSubject("student-2")!!.id
        lessonParticipantRepo.saveAndFlush(LessonParticipantEntity(lessonId = foreign.id, studentUserId = second))
        assertEquals("SCHEDULE_CONFLICT", assertFailsWith<ProjectResponseException> {
            calendar.update(auth, two.id, ScheduledLessonRequest(scheduledStart = start, scheduledEnd = start.plusSeconds(2700),
                participantSubjects = listOf("student-1", "student-2")))
        }.errorCode)
        assertEquals(listOf(student), lessonParticipantRepo.scheduleStudents(two.id))
        val cancel = confirm(selected("cancel", *both.map { mapOf("lessonId" to it) }.toTypedArray()))
        call("cancel_lessons", cancel)
        assertTrue(lessonRepo.findAllById(both).all { it.status == "CANCELLED" })
    }

    @Test fun failedFinalAuthenticationRollsBackLessonsAndReminders() {
        val cmd = confirm(series)
        val actor = McpTeacher(teacher, McpIdentity(connection, "test", "teacher-1", rights, Long.MAX_VALUE))
        var verified = 0
        assertEquals(403, assertFailsWith<ProjectResponseException> {
            commands.execute(actor, "schedule_lessons", mapper.valueToTree(cmd)) {
                if (++verified == 1) actor else actor.copy(identity = actor.identity.copy(scopes = emptySet()))
            }
        }.statusCode.value())
        assertEquals(0, lessonRepo.count())
        assertEquals(0, reminders.count())
        call("schedule_lessons", cmd)
        assertEquals(2, lessonRepo.count())
    }
}
