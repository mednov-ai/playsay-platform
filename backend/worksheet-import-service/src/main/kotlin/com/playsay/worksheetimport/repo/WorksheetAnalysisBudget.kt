package com.playsay.worksheetimport.repo

import java.time.LocalDate
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

@Repository
class WorksheetAnalysisBudget(private val jdbc: JdbcTemplate) {
    // The same transaction also checkpoints this particular page or packet attempt.
    @Transactional(propagation = Propagation.MANDATORY)
    fun reserve(day: LocalDate, limit: Int): Boolean {
        if (limit == 0) return false
        return jdbc.update(
            """update worksheet_analysis_budget
               set reserved_calls = case when utc_day < ? then 1 else reserved_calls + 1 end, utc_day = ?
               where id = 1 and (utc_day < ? or (utc_day = ? and reserved_calls < ?))""",
            day, day, day, day, limit,
        ) == 1
    }
}
