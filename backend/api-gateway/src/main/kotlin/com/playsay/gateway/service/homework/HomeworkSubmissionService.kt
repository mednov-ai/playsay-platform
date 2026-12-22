package com.playsay.gateway.service.homework

import com.playsay.gateway.config.HomeworkProperties
import com.playsay.gateway.dto.HomeworkReviewRequest
import com.playsay.gateway.dto.VocabularyHomeworkReviewAction
import com.playsay.gateway.entity.AssignmentEntity
import com.playsay.gateway.entity.HomeworkAttemptGameTimeEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.repo.HomeworkAttemptGameTimeRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.SubmissionRepo
import com.playsay.gateway.realtime.AssignmentChangedEvent
import com.playsay.gateway.utils.MetaData
import java.time.Instant
import java.util.UUID
import org.springframework.context.ApplicationEventPublisher
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component

/** What happens to homework once the learner submits it, and how the teacher decides on it. */
@Component
class HomeworkSubmissionService(
    private val assignmentRepo: AssignmentRepo,
    private val recipientRepo: AssignmentRecipientRepo,
    private val submissionRepo: SubmissionRepo,
    private val gameTimeRepo: HomeworkAttemptGameTimeRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val appUserRepo: AppUserRepo,
    private val eventPublisher: ApplicationEventPublisher,
    private val properties: HomeworkProperties,
) {
    /** Marks the freshly submitted work for review and returns it with its traits for screening. */
    fun onSubmitted(assignmentId: UUID, studentUserId: UUID): HomeworkSubmittedWork? {
        val assignment = assignmentRepo.findById(assignmentId).orElse(null) ?: return null
        val recipient = recipientRepo.lockByAssignmentIdAndStudentUserId(assignmentId, studentUserId) ?: return null
        val submission = submissionRepo.findFirstByAssignmentIdAndStudentUserIdOrderByUpdatedAtDesc(assignmentId, studentUserId)
            ?.takeIf { found -> found.submittedAt != null }
            ?: return null
        val traits = assignment.materialId?.let { materialId -> lessonMaterialRepo.findById(materialId).orElse(null) }
            ?.let { material -> HomeworkMaterialTraits.of(material.document) }
            ?: HomeworkMaterialTraits.EMPTY
        submission.effortState = HomeworkEffortEvaluator.evaluate(
            traits = traits,
            content = submission.content,
            gameActiveSeconds = gameTimeRepo.findByAssignmentIdAndStudentUserId(assignmentId, studentUserId)
                .sumOf(HomeworkAttemptGameTimeEntity::activeSeconds),
            activeSeconds = recipient.attemptActiveSeconds,
            thresholdSeconds = properties.evidence.effortThresholdSeconds,
        )
        submissionRepo.save(submission)
        recipient.reviewState = HomeworkReviewStates.AWAITING_REVIEW
        recipient.reviewNote = null
        recipient.reviewedAt = null
        recipient.reviewedBySubject = null
        recipientRepo.save(recipient)
        publish(assignment, studentUserId, actorSubject = null, change = "SUBMITTED")
        return HomeworkSubmittedWork(submission.id, assignment.id, studentUserId, submission.content.orEmpty(), submission.effortState, traits)
    }

    fun review(assignmentId: UUID, studentSubject: String, actorSubject: String, request: HomeworkReviewRequest) {
        val assignment = assignmentRepo.findById(assignmentId).orElse(null)
            ?.takeIf { found -> found.contentKind == MetaData.AssignmentContentKinds.MATERIAL }
            ?: throw notFound()
        val student = appUserRepo.findByKeycloakSubject(studentSubject) ?: throw notFound()
        val recipient = recipientRepo.lockByAssignmentIdAndStudentUserId(assignmentId, student.id) ?: throw notFound()
        val submitted = submissionRepo.findFirstByAssignmentIdAndStudentUserIdOrderByUpdatedAtDesc(assignmentId, student.id)
            ?.submittedAt != null
        if (!submitted) {
            throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.ASSIGNMENT_NOT_READY)
        }
        val now = Instant.now()
        recipient.reviewState = request.action.name
        recipient.reviewNote = request.note?.trim()?.takeIf(String::isNotEmpty)
        recipient.reviewedAt = now
        recipient.reviewedBySubject = actorSubject
        recipient.updatedAt = now
        recipientRepo.save(recipient)
        publish(
            assignment = assignment,
            studentUserId = student.id,
            actorSubject = actorSubject,
            change = if (request.action == VocabularyHomeworkReviewAction.ACCEPT) "REVIEW_ACCEPTED" else "REVIEW_RETURNED",
        )
    }

    private fun publish(assignment: AssignmentEntity, studentUserId: UUID, actorSubject: String?, change: String) {
        val subjects = appUserRepo.findByIdIn(listOfNotNull(studentUserId, assignment.teacherUserId))
            .mapTo(mutableSetOf()) { user -> user.keycloakSubject }
        actorSubject?.let(subjects::add)
        eventPublisher.publishEvent(AssignmentChangedEvent(assignment.id, subjects, change))
    }

    private fun notFound(): ProjectResponseException =
        ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.ASSIGNMENT_NOT_FOUND)
}

class HomeworkSubmittedWork(
    val submissionId: UUID,
    val assignmentId: UUID,
    val studentUserId: UUID,
    val content: String,
    val effortState: String,
    val traits: HomeworkMaterialTraits,
)
