package com.playsay.gateway.service.homework

import com.playsay.gateway.dto.HomeworkReviewQueueItemResponse
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.utils.MetaData
import java.time.Instant
import java.util.UUID
import org.springframework.stereotype.Component

/** Submitted homework that still waits for the teacher's decision. */
@Component
class HomeworkReviewQueueService(
    private val assignmentRepo: AssignmentRepo,
    private val recipientRepo: AssignmentRecipientRepo,
    private val rowReader: HomeworkRowReader,
) {
    fun count(actorUserId: UUID, isAdmin: Boolean): Int = pending(actorUserId, isAdmin).size

    fun queue(actorUserId: UUID, isAdmin: Boolean): List<HomeworkReviewQueueItemResponse> =
        pending(actorUserId, isAdmin)
            .sortedBy { row -> row.submittedAt ?: Instant.MAX }
            .map { row ->
                HomeworkReviewQueueItemResponse(
                    assignmentId = row.assignment.id,
                    assignmentTitle = row.assignment.title,
                    contentKind = row.assignment.contentKind,
                    studentUserId = row.recipient.studentUserId,
                    studentSubject = row.student?.keycloakSubject.orEmpty(),
                    studentName = row.student?.homeworkDisplayName(),
                    submissionId = row.submission?.id.takeIf { !row.vocabulary },
                    submittedAt = row.submittedAt,
                    dueAt = row.recipient.dueAt ?: row.assignment.dueAt,
                    effortState = row.effortState,
                    evidence = row.evidence,
                    screening = row.screening,
                )
            }

    private fun pending(actorUserId: UUID, isAdmin: Boolean): List<HomeworkRow> {
        val recipients = recipientRepo.findByReviewState(
            reviewState = HomeworkReviewStates.AWAITING_REVIEW,
            type = MetaData.AssignmentTypes.HOMEWORK,
            status = MetaData.AssignmentStatuses.ACTIVE,
        )
        if (recipients.isEmpty()) return emptyList()
        val assignments = assignmentRepo.findAllById(recipients.map { it.assignmentId }.toSet())
        return rowReader.rows(assignments, recipients, actorUserId, isAdmin)
            .filter { row -> row.submittedAt != null }
    }
}
