package com.playsay.gateway.repo

import java.util.UUID
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

@Repository
internal class McpSchoolRepository(private val jdbc: JdbcTemplate) {
    fun lockOwner(owner:UUID) {
        check(jdbc.queryForList("SELECT id FROM app_user WHERE id=? FOR UPDATE",owner).size==1)
    }

    fun original(id:UUID)=jdbc.queryForList("SELECT game_id FROM html_game_revision WHERE id=?",id).singleOrNull()?.get("game_id") as? UUID

    fun counters(owner:UUID,id:UUID,lesson:UUID?):List<Map<String,Any?>> {
        val args=mutableListOf<Any>(owner,id)
        val clause=if(lesson==null) "" else " AND (a.lesson_id=? OR a.source_lesson_id=?)".also { args.add(lesson); args.add(lesson) }
        return jdbc.queryForList(
            """SELECT r.activity_state,r.review_state,COUNT(*) AS total,COUNT(r.accuracy) AS scored,
                      AVG(r.accuracy) AS mean_accuracy,COUNT(r.difficult_word_count) AS vocabulary_reports,
                      SUM(r.difficult_word_count) AS difficult_word_count
               FROM assignment_recipient r JOIN assignment a ON a.id=r.assignment_id
               WHERE a.teacher_user_id=? AND r.student_user_id=? AND r.archived_at IS NULL $clause
               GROUP BY r.activity_state,r.review_state ORDER BY r.activity_state,r.review_state""",
            *args.toTypedArray(),
        )
    }
}
