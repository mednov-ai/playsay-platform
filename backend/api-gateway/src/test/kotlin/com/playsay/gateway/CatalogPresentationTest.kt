package com.playsay.gateway

import com.playsay.gateway.controller.CatalogPresentationController
import com.playsay.gateway.dto.CatalogAssignmentRequest
import com.playsay.gateway.dto.CatalogPresentationRequest
import com.playsay.gateway.dto.CatalogPresentationRestoreRequest
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.MaterialCatalogQuery
import com.playsay.gateway.service.TeacherMaterialCatalogService
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.error.ProjectResponseException
import java.time.Instant
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable

@EnabledIfEnvironmentVariable(named = "CATALOG_PRESENTATION_TEST_PORT", matches = "[0-9]+")
class CatalogPresentationTest : MaterialControllerTestFixture() {
    companion object {
        @JvmStatic @DynamicPropertySource
        fun postgres(registry: DynamicPropertyRegistry) {
            val port = requireNotNull(System.getenv("CATALOG_PRESENTATION_TEST_PORT")).toInt()
            registry.add("spring.datasource.url") { "jdbc:postgresql://127.0.0.1:$port/catalog_presentation" }
            registry.add("spring.datasource.username") { "catalogtest" }
            registry.add("spring.datasource.password") { "" }
            registry.add("spring.datasource.driver-class-name") { "org.postgresql.Driver" }
        }
    }
    @Autowired private lateinit var catalog: CatalogPresentationController
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var discovery: TeacherMaterialCatalogService

    @Test
    fun `preparation is not counted and duplicate catalog commands cannot reopen an earlier material`() {
        val teacher = authentication("teacher-1", "teacher.one", "ROLE_TEACHER")
        val student = authentication("student-1", "student.one", "ROLE_STUDENT")
        userProfileStore.currentUserId(student)
        fun material(title: String) = materialCrudController.create(teacher, LessonMaterialRequest(title)).body!!.id
        val first = material("Animals")
        val second = material("Numbers")
        val now = Instant.now()
        val lesson = scheduleController.create(teacher, ScheduledLessonRequest(
            materialId = first, type = "INDIVIDUAL", scheduledStart = now.plusSeconds(120),
            scheduledEnd = now.plusSeconds(2700), participantSubjects = listOf("student-1"),
        )).body!!.id
        fun uses() = jdbc.queryForObject("select count(*) from material_catalog_usage where lesson_id=?", Int::class.java, lesson)
        catalog.prepare(teacher, lesson, CatalogAssignmentRequest(second, first))
        catalog.prepare(teacher, lesson, CatalogAssignmentRequest(first, second))
        assertEquals(0, uses())
        scheduleController.start(teacher, lesson)
        scheduleController.start(teacher, lesson)
        assertEquals(1, uses())
        assertEquals(409, assertFailsWith<ProjectResponseException> {
            catalog.prepare(teacher, lesson, CatalogAssignmentRequest(second, first))
        }.statusCode.value())
        val command = CatalogPresentationRequest(UUID.randomUUID(), second, first)
        val recent = MaterialCatalogQuery(mode = "RECENT", category = "ALL")
        discovery.preview(teacher, second, lesson, null)
        assertEquals(listOf(first), discovery.list(teacher, recent).items.map { it.id })
        catalog.present(teacher, lesson, command)
        assertEquals(2, uses())
        val initialUse = discovery.list(teacher, recent).items.first()
        assertEquals(second, initialUse.id)
        assertEquals(1, initialUse.useCount)
        catalog.present(teacher, lesson, command)
        assertEquals(initialUse.lastUsedAt, discovery.list(teacher, recent).items.first().lastUsedAt)
        catalog.present(teacher, lesson, CatalogPresentationRequest(UUID.randomUUID(), first, second))
        assertEquals(first, catalog.present(teacher, lesson, command).materialId)
        assertEquals(3, uses())
        val stale = command.copy(commandId = UUID.randomUUID(), expectedMaterialId = second)
        assertEquals(409, assertFailsWith<ProjectResponseException> { catalog.present(teacher, lesson, stale) }.statusCode.value())
        assertEquals(403, assertFailsWith<ProjectResponseException> { catalog.present(student, lesson, command) }.statusCode.value())
        assertEquals(3, uses())
    }

    @Test
    fun `parallel confirmation affects only the selected participant`() {
        val teacher = authentication("teacher-1", "teacher.one", "ROLE_TEACHER")
        listOf("student-1", "student-2").forEach { userProfileStore.currentUserId(authentication(it, it, "ROLE_STUDENT")) }
        val material = materialCrudController.create(teacher, LessonMaterialRequest("Picture")).body!!.id
        val planned = materialCrudController.create(teacher, LessonMaterialRequest("First page")).body!!.id
        val now = Instant.now()
        val lesson = scheduleController.create(teacher, ScheduledLessonRequest(
            type = "GROUP", workMode = "PARALLEL", materialId = planned, scheduledStart = now.plusSeconds(120),
            scheduledEnd = now.plusSeconds(2700), participantSubjects = listOf("student-1", "student-2"),
        )).body!!.id
        scheduleController.start(teacher, lesson)
        val cmd = CatalogPresentationRequest(UUID.randomUUID(), material, planned, "student-1")
        val changed = catalog.present(teacher, lesson, cmd)
        assertEquals(material, changed.participants.single { it.subject == "student-1" }.materialId)
        assertEquals(planned, changed.participants.single { it.subject == "student-2" }.materialId)
        val recent = MaterialCatalogQuery(mode = "RECENT", category = "ALL")
        assertEquals(1, discovery.list(teacher, recent).items.single { it.id == planned }.useCount)
        assertEquals(409, assertFailsWith<ProjectResponseException> {
            catalog.present(teacher, lesson, cmd.copy(participantSubject = "student-2"))
        }.statusCode.value())
        catalog.present(teacher, lesson, cmd.copy(commandId = UUID.randomUUID(), participantSubject = "student-2"))
        assertEquals(1, discovery.list(teacher, recent).items.single { it.id == material }.useCount)
        val other = authentication("teacher-other", "teacher.other", "ROLE_TEACHER")
        assertEquals(emptyList(), discovery.list(other, recent).items)
        jdbc.update("update app_user set managed_by_teacher_user_id=null where keycloak_subject in ('student-1','student-2')")
        assertEquals(emptyList(), discovery.list(teacher, recent).items)
        assertEquals(404, assertFailsWith<ProjectResponseException> { catalog.present(teacher, lesson, cmd) }.statusCode.value())
    }

    @Test
    fun `restore returns the previous material once and removes the presentation from recent use`() {
        val teacher = authentication("teacher-1", "teacher.one", "ROLE_TEACHER")
        listOf("student-1", "student-2").forEach { userProfileStore.currentUserId(authentication(it, it, "ROLE_STUDENT")) }
        fun material(title: String) = materialCrudController.create(teacher, LessonMaterialRequest(title)).body!!.id
        val planned = material("Planned page")
        val mistaken = material("Mistaken page")
        val other = material("Other page")
        val now = Instant.now()
        val shared = scheduleController.create(teacher, ScheduledLessonRequest(
            materialId = planned, type = "INDIVIDUAL", scheduledStart = now.plusSeconds(120),
            scheduledEnd = now.plusSeconds(2700), participantSubjects = listOf("student-1"),
        )).body!!.id
        scheduleController.start(teacher, shared)
        val recent = MaterialCatalogQuery(mode = "RECENT", category = "ALL")
        val shown = CatalogPresentationRequest(UUID.randomUUID(), mistaken, planned)
        catalog.present(teacher, shared, shown)
        assertEquals(mistaken, discovery.list(teacher, recent).items.first().id)
        val restored = catalog.restore(teacher, shared, shown.commandId, CatalogPresentationRestoreRequest())
        assertEquals(planned, restored.materialId)
        assertEquals(listOf(planned), discovery.list(teacher, recent).items.map { it.id })
        // Repeating the same restore is idempotent; a second presentation closes the offer for the first one.
        assertEquals(planned, catalog.restore(teacher, shared, shown.commandId, CatalogPresentationRestoreRequest()).materialId)
        val again = CatalogPresentationRequest(UUID.randomUUID(), mistaken, planned)
        catalog.present(teacher, shared, again)
        catalog.present(teacher, shared, CatalogPresentationRequest(UUID.randomUUID(), other, mistaken))
        assertEquals(409, assertFailsWith<ProjectResponseException> {
            catalog.restore(teacher, shared, again.commandId, CatalogPresentationRestoreRequest())
        }.statusCode.value())
        assertEquals(other, scheduledMaterialController.scheduledLessonMaterial(teacher, shared).id)

        val parallel = scheduleController.create(teacher, ScheduledLessonRequest(
            type = "GROUP", workMode = "PARALLEL", materialId = planned, scheduledStart = now.plusSeconds(120),
            scheduledEnd = now.plusSeconds(2700), participantSubjects = listOf("student-1", "student-2"),
        )).body!!.id
        scheduleController.start(teacher, parallel)
        val anna = CatalogPresentationRequest(UUID.randomUUID(), mistaken, planned, "student-1")
        catalog.present(teacher, parallel, anna)
        catalog.present(teacher, parallel, CatalogPresentationRequest(UUID.randomUUID(), other, planned, "student-2"))
        assertEquals(409, assertFailsWith<ProjectResponseException> {
            catalog.restore(teacher, parallel, anna.commandId, CatalogPresentationRestoreRequest("student-2"))
        }.statusCode.value())
        val back = catalog.restore(teacher, parallel, anna.commandId, CatalogPresentationRestoreRequest("student-1"))
        assertEquals(planned, back.participants.single { it.subject == "student-1" }.materialId)
        assertEquals(other, back.participants.single { it.subject == "student-2" }.materialId)
        assertEquals(1, jdbc.queryForObject(
            "select count(*) from material_catalog_usage where lesson_id=? and cancelled_at is not null", Int::class.java, parallel))

        // The target changed through another path before the restore: nothing changes and the conflict is recoverable.
        val late = CatalogPresentationRequest(UUID.randomUUID(), mistaken, planned, "student-1")
        catalog.present(teacher, parallel, late)
        jdbc.update("update lesson_participant set material_id=? where lesson_id=? and student_user_id=(select id from app_user where keycloak_subject='student-1')",
            other, parallel)
        assertEquals(409, assertFailsWith<ProjectResponseException> {
            catalog.restore(teacher, parallel, late.commandId, CatalogPresentationRestoreRequest("student-1"))
        }.statusCode.value())
        assertEquals(0, jdbc.queryForObject(
            "select count(*) from material_catalog_usage where id=? and cancelled_at is not null", Int::class.java, late.commandId))
    }
}
