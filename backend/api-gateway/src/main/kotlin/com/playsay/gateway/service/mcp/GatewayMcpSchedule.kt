package com.playsay.gateway.service.mcp

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.dto.ScheduledLessonRequest
import com.playsay.gateway.dto.ScheduledLessonScheduleUpdateRequest
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpSchedule
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.service.*
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.hasApplicationRole
import java.time.Clock
import java.time.DateTimeException
import java.time.Duration
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class GatewayMcpSchedule(
    private val availability: ScheduleAvailability,
    private val profiles: UserProfileStore,
    private val policy: StudentAccessPolicy,
    private val users: AppUserRepo,
    private val lessons: LessonRepo,
    private val store: ScheduledLessonStore,
    private val moves: ScheduledLessonRescheduleService,
    private val clock: Clock,
    private val mapper: ObjectMapper,
) : McpSchedule {
    private data class Change(val original: LessonEntity?, val students: List<UUID>, val target: ScheduleSlot?) {
        fun display(input: ScheduleInput) = buildMap<String, Any> {
            put("participants", students.mapIndexed { i, id -> mapOf("alias" to "L${i + 1}", "studentId" to id.toString()) })
            if (original != null) {
                put("lessonId", original.id.toString())
                put("version", "${original.updatedAt}/${original.accessRevision}/${original.status}")
                put("previous", input.display(ScheduleSlot(requireNotNull(original.scheduledStart), requireNotNull(original.scheduledEnd))))
            }
            if (target != null) put("proposed", input.display(target))
        }
    }

    private fun authorized(owner: UUID, ids: Collection<UUID>) = users.findByIdIn(ids).also { rows ->
        if (rows.size != ids.size || rows.any {
                it.accountKind != "USER" || !it.roles.hasApplicationRole(MetaData.Roles.STUDENT) ||
                    users.hasDeletionIntent(it.keycloakSubject)
            } || !policy.canAccessEveryStudent(owner, ids)) problem("NOT_FOUND")
    }

    // Names are lookup hints only. Never persist one in a preview or select the first match.
    private fun selectStudents(owner: UUID, input: ScheduleInput): List<UUID> {
        val hint = input.args.path("participants").firstOrNull { it.has("name") } ?: return input.students()
        hint.only("name")
        val name = hint.path("name").textValue()?.trim()?.takeIf { it.length in 1..100 }
            ?: problem("INVALID_FIELD", "name")
        val visible = profiles.appUserIdsVisibleToTeacher(owner)
        val choices = users.findByIdIn(visible).filter {
            val label = it.displayName?.trim().orEmpty()
            (label.equals(name, true) || label.substringBefore(' ').equals(name, true)) &&
                it.accountKind == "USER" && it.roles.hasApplicationRole(MetaData.Roles.STUDENT) &&
                !users.hasDeletionIntent(it.keycloakSubject) && policy.canAccessEveryStudent(owner, listOf(it.id))
        }.sortedBy { it.id }.mapIndexed { index, user ->
            mapOf("alias" to "L${index + 1}", "studentId" to user.id)
        }
        throw ToolProblem("CLARIFY_SELECTION", "participants", mapOf("choices" to choices))
    }

    override fun find(owner: UUID, request: JsonNode): Any {
        val input = ScheduleInput(request, clock)
        val students = selectStudents(owner, input)
        authorized(owner, students)
        val range = input.range ?: problem("INVALID_FIELD", "from")
        val busy = availability.busy(students.toSet() + owner, range)
        val options = availability.openings(range, input.duration(request), busy)
        return mapOf("zone" to input.zone.id, "slots" to options.take(60).map(input::display), "more" to (options.size > 60))
    }

    override fun lockAndAuthorize(owner: UUID, snapshot: JsonNode) {
        val roster = snapshot.flatMap { it.path("participants").map { p -> p.scheduleId("studentId") } }.toSet()
        availability.lock(roster + owner)
        authorized(owner, roster)
        snapshot.filter { it.has("lessonId") }.sortedBy { it.path("lessonId").asText() }.forEach { row ->
            val id = row.scheduleId("lessonId")
            val lesson = lessons.lockById(id) ?: problem("NOT_FOUND")
            if (lesson.teacherUserId != owner || lessons.hasDeletingParticipant(id)) problem("NOT_FOUND")
            if (availability.roster(id) != row.path("participants").map { it.scheduleId("studentId") }.toSet()) {
                problem("PREVIEW_STALE")
            }
        }
    }

    private fun creation(owner: UUID, input: ScheduleInput): ScheduledLessonRequest {
        if (input.args.has("lessons")) problem("UNKNOWN_FIELD", "lessons")
        val students = selectStudents(owner, input)
        val subjects = authorized(owner, students).associate { it.id to it.keycloakSubject }
        val slot = input.slot(input.args)
        return ScheduledLessonRequest(
            type = if (students.size == 1) "INDIVIDUAL" else "GROUP",
            scheduledStart = slot.start, scheduledEnd = slot.end,
            participantSubjects = students.map(subjects::getValue), recurrence = input.recurrence(),
        )
    }

    private fun plan(owner: UUID, input: ScheduleInput): List<Change> {
        if (input.action == "create") {
            val request = creation(owner, input)
            val students = selectStudents(owner, input)
            return try {
                request.validated().occurrences(strictZone = true).map {
                    Change(null, students, ScheduleSlot(requireNotNull(it.scheduledStart), requireNotNull(it.scheduledEnd)))
                }
            } catch (_: DateTimeException) {
                problem("CLARIFY_LOCAL_TIME", "recurrence")
            } catch (_: ProjectResponseException) {
                problem("INVALID_FIELD", "recurrence")
            }
        }
        input.args.only("action", "lessons", "zone", "from", "until")
        val selected = input.args.path("lessons")
        if (selected.isEmpty || selected.map { it.scheduleId("lessonId") }.distinct().size != selected.size()) {
            problem("CLARIFY_SELECTION", "lessons")
        }
        return selected.map { row ->
            val id = row.scheduleId("lessonId")
            val lesson = lessons.findById(id).orElse(null)?.takeIf { it.teacherUserId == owner } ?: problem("NOT_FOUND")
            val students = availability.roster(id).sorted()
            authorized(owner, students)
            if (lesson.status != "SCHEDULED" || lesson.scheduledStart == null || lesson.scheduledEnd == null) problem("PREVIEW_STALE")
            val target = if (input.action == "reschedule") {
                row.only("lessonId", "start", "minutes")
                input.slot(row)
            } else {
                row.only("lessonId")
                null
            }
            Change(lesson, students, target)
        }
    }

    private fun check(owner: UUID, input: ScheduleInput, changes: List<Change>, alternatives: Boolean) {
        val slots = changes.mapNotNull { it.target }
        if (slots.isEmpty()) return
        val ids = changes.mapNotNull { it.original?.id }.toSet()
        // The teacher is common to the batch. Students can differ on each moved date.
        val range = ScheduleSlot(slots.minOf { it.start }, slots.maxOf { it.end })
        val conflicts = changes.groupBy { it.students }.flatMap { (students, group) ->
            val busy = availability.busy(students.toSet() + owner, range, ids)
            val own = group.mapNotNull { it.target }
            availability.conflicts(own, busy + changes.filter { it.students != students }.mapNotNull { it.target })
        }
        if (conflicts.isEmpty()) return
        val details = mutableMapOf<String, Any>("conflicts" to conflicts.map(input::display))
        if (alternatives && input.range != null) {
            val busy = availability.busy(changes.flatMap { it.students }.toSet() + owner, input.range, ids)
            details["alternatives"] = conflicts.distinct().map { slot ->
                val options = availability.openings(input.range, Duration.between(slot.start, slot.end),
                    busy + slots.filterNot { it === slot })
                mapOf("requested" to input.display(slot), "slots" to options.take(5).map(input::display))
            }
        }
        throw ToolProblem("SCHEDULE_CONFLICT", details = details)
    }

    override fun preview(owner: UUID, request: JsonNode, alternatives: Boolean): Any {
        val input = ScheduleInput(request, clock)
        val changes = plan(owner, input)
        check(owner, input, changes, alternatives)
        return changes.map { it.display(input) }
    }

    override fun commit(owner: UUID, request: JsonNode, snapshot: JsonNode, alternatives: Boolean): List<UUID> {
        val input = ScheduleInput(request, clock)
        val changes = plan(owner, input)
        if (mapper.valueToTree<JsonNode>(changes.map { it.display(input) }) != snapshot) problem("PREVIEW_STALE")
        check(owner, input, changes, alternatives)
        if (input.action == "create") return store.createForTeacher(owner, creation(owner, input), false).map { it.id }
        return changes.map { change ->
            val lesson = requireNotNull(change.original)
            val target = change.target
            if (target == null) store.cancelChecked(lesson, owner)
            else moves.applyChecked(lesson, ScheduledLessonScheduleUpdateRequest(target.start, target.end), owner, false)
            lesson.id
        }
    }
}
