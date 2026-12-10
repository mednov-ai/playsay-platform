package com.playsay.gateway.repo

import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

@Repository
class CatalogUsageRepo(private val jdbc: JdbcTemplate) {
    data class Target(val materialId: UUID, val studentId: UUID?)

    fun find(lesson: UUID, teacher: UUID, command: UUID): Target? = jdbc.query(
        "SELECT material_id, student_id FROM material_catalog_usage WHERE lesson_id=? AND teacher_id=? AND id=?",
        { rs, _ -> Target(rs.getObject(1, UUID::class.java), rs.getObject(2, UUID::class.java)) },
        lesson, teacher, command,
    ).singleOrNull()

    fun materialSurface(lesson: UUID, student: UUID?): Boolean {
        val target = if (student == null) "student_user_id is null" else "student_user_id = ?"
        val args = if (student == null) arrayOf(lesson, lesson) else arrayOf(lesson, lesson, student)
        return jdbc.queryForObject(
            """select not exists(select 1 from lesson_presentation where lesson_id=? and kind='GAME')
                and not exists(select 1 from lesson_whiteboard where lesson_id=? and $target and active_surface='WHITEBOARD')""",
            Boolean::class.java, *args,
        ) == true
    }

    data class Event(val target: Target, val previous: UUID?, val restorable: Boolean, val at: Instant, val cancelled: Boolean)

    fun record(lesson: UUID, teacher: UUID, command: UUID, target: Target, now: Instant, previous: UUID? = null, restorable: Boolean = false) {
        jdbc.update(
            """INSERT INTO material_catalog_usage(lesson_id,teacher_id,id,material_id,student_id,last_used_at,previous_material_id,restorable)
                VALUES (?,?,?,?,?,?,?,?)""",
            lesson, teacher, command, target.materialId, target.studentId, Timestamp.from(now), previous, restorable,
        )
    }

    fun event(lesson: UUID, teacher: UUID, command: UUID): Event? = jdbc.query(
        """SELECT material_id, student_id, previous_material_id, restorable, last_used_at, cancelled_at IS NOT NULL
            FROM material_catalog_usage WHERE lesson_id=? AND teacher_id=? AND id=?""",
        { rs, _ ->
            Event(
                Target(rs.getObject(1, UUID::class.java), rs.getObject(2, UUID::class.java)),
                rs.getObject(3, UUID::class.java), rs.getBoolean(4), rs.getTimestamp(5).toInstant(), rs.getBoolean(6),
            )
        },
        lesson, teacher, command,
    ).singleOrNull()

    /** A later presentation to the same target closes the restore offer of an earlier one. */
    fun presentedAfter(lesson: UUID, student: UUID?, command: UUID, at: Instant): Boolean = jdbc.queryForObject(
        """SELECT EXISTS(SELECT 1 FROM material_catalog_usage WHERE lesson_id=? AND student_id IS NOT DISTINCT FROM ?
            AND id<>? AND cancelled_at IS NULL AND last_used_at >= ?)""",
        Boolean::class.java, lesson, student, command, Timestamp.from(at),
    ) == true

    fun cancel(lesson: UUID, teacher: UUID, command: UUID, now: Instant) {
        jdbc.update(
            "UPDATE material_catalog_usage SET cancelled_at=? WHERE lesson_id=? AND teacher_id=? AND id=? AND cancelled_at IS NULL",
            Timestamp.from(now), lesson, teacher, command,
        )
    }
}
