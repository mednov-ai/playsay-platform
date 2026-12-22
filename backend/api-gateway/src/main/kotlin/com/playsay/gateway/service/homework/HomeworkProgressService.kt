package com.playsay.gateway.service.homework

import com.playsay.gateway.config.HomeworkProperties
import com.playsay.gateway.dto.HomeworkProgressItemResponse
import com.playsay.gateway.dto.HomeworkStudentProgressDetailResponse
import com.playsay.gateway.dto.HomeworkStudentProgressResponse
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.repo.HomeworkEvidenceMarkerRepo
import com.playsay.gateway.utils.MetaData
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component

private const val EVIDENCE_MARKER_ID: Short = 1

/** Homework history of each learner the teacher may see, reduced to one indicator per learner. */
@Component
class HomeworkProgressService(
    private val assignmentRepo: AssignmentRepo,
    private val recipientRepo: AssignmentRecipientRepo,
    private val markerRepo: HomeworkEvidenceMarkerRepo,
    private val rowReader: HomeworkRowReader,
    private val calculator: HomeworkProgressCalculator,
    private val properties: HomeworkProperties,
    private val clock: Clock,
) {
    fun students(actorUserId: UUID, isAdmin: Boolean): List<HomeworkStudentProgressResponse> {
        val now = Instant.now(clock)
        return rows(actorUserId, isAdmin, now)
            .groupBy { row -> row.recipient.studentUserId }
            .values
            .map { studentRows -> summary(studentRows, now) }
            .sortedWith(compareBy<HomeworkStudentProgressResponse> { it.score ?: BigDecimal.TEN }.thenBy { it.studentName.orEmpty() })
    }

    fun student(actorUserId: UUID, isAdmin: Boolean, studentSubject: String): HomeworkStudentProgressDetailResponse {
        val now = Instant.now(clock)
        val studentRows = rows(actorUserId, isAdmin, now).filter { row -> row.student?.keycloakSubject == studentSubject }
        if (studentRows.isEmpty()) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.USER_NOT_FOUND)
        }
        val scored = studentRows.associateWith { row -> calculator.scored(facts(row), now) }
        val totalWeight = scored.values.sumOf(HomeworkScoredOutcome::weight)
        return HomeworkStudentProgressDetailResponse(
            student = summary(studentRows, now),
            items = studentRows.sortedByDescending { row -> row.recipient.assignedAt }.map { row ->
                val outcome = requireNotNull(scored[row])
                HomeworkProgressItemResponse(
                    assignmentId = row.assignment.id,
                    title = row.assignment.title,
                    contentKind = row.assignment.contentKind,
                    assignedAt = row.recipient.assignedAt,
                    dueAt = row.recipient.dueAt ?: row.assignment.dueAt,
                    outcome = outcome.outcome.name,
                    outcomeScore = outcome.score?.let(::decimal),
                    weight = decimal(if (totalWeight > 0.0) outcome.weight / totalWeight else 0.0),
                    evidence = row.evidence,
                )
            },
        )
    }

    private fun summary(rows: List<HomeworkRow>, now: Instant): HomeworkStudentProgressResponse {
        val scored = rows.map { row -> calculator.scored(facts(row), now) }
        val value = calculator.indicator(scored)
        val first = rows.first()
        return HomeworkStudentProgressResponse(
            studentUserId = first.recipient.studentUserId,
            studentSubject = first.student?.keycloakSubject.orEmpty(),
            studentName = first.student?.homeworkDisplayName(),
            indicator = value.indicator.name,
            score = value.score,
            assignedCount = rows.size,
            submittedCount = rows.count { row -> row.submittedAt != null },
            notOpenedCount = scored.count { it.outcome == HomeworkOutcome.NOT_OPENED },
            emptyCount = scored.count { it.outcome == HomeworkOutcome.SUBMITTED_EMPTY },
            awaitingReviewCount = rows.count { row ->
                row.recipient.reviewState == HomeworkReviewStates.AWAITING_REVIEW && row.submittedAt != null
            },
        )
    }

    private fun facts(row: HomeworkRow): HomeworkOutcomeFacts = HomeworkOutcomeFacts(
        assignedAt = row.recipient.assignedAt,
        dueAt = row.recipient.dueAt ?: row.assignment.dueAt,
        submitted = row.submittedAt != null,
        effortState = row.effortState,
        reviewState = row.recipient.reviewState,
        opened = row.evidence.opened,
        activeSeconds = row.evidence.activeSeconds,
    )

    /** Homework assigned since evidence collection began and still inside the remembered window. */
    private fun rows(actorUserId: UUID, isAdmin: Boolean, now: Instant): List<HomeworkRow> {
        val enabledAt = markerRepo.findById(EVIDENCE_MARKER_ID).orElse(null)?.enabledAt ?: return emptyList()
        val assignments = assignmentRepo.findByTypeAndStatusAndCreatedAtGreaterThanEqual(
            type = MetaData.AssignmentTypes.HOMEWORK,
            status = MetaData.AssignmentStatuses.ACTIVE,
            createdAt = enabledAt,
        )
        if (assignments.isEmpty()) return emptyList()
        val window = Duration.ofDays(properties.progress.windowDays)
        val recipients = recipientRepo.findByAssignmentIdIn(assignments.map { it.id })
        return rowReader.rows(assignments, recipients, actorUserId, isAdmin).filter { row ->
            val reference = row.recipient.dueAt ?: row.assignment.dueAt ?: row.recipient.assignedAt
            row.recipient.activityState != "FAILED" && Duration.between(reference, now) <= window
        }
    }

    private fun decimal(value: Double): BigDecimal = BigDecimal.valueOf(value).setScale(2, RoundingMode.HALF_UP)
}
