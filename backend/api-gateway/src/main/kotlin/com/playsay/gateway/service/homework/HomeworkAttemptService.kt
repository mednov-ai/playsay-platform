package com.playsay.gateway.service.homework

import com.playsay.gateway.config.HomeworkProperties
import com.playsay.gateway.dto.HomeworkAttemptSessionResponse
import com.playsay.gateway.dto.HomeworkAttemptSignalRequest
import com.playsay.gateway.dto.HomeworkAttemptSignalResponse
import com.playsay.gateway.entity.AssignmentEntity
import com.playsay.gateway.entity.AssignmentRecipientEntity
import com.playsay.gateway.entity.HomeworkAttemptGameTimeEntity
import com.playsay.gateway.entity.HomeworkAttemptSessionEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.repo.HomeworkAttemptGameTimeRepo
import com.playsay.gateway.repo.HomeworkAttemptSessionRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.utils.MetaData
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component

private const val SESSION_REUSE_SECONDS = 10L

/** Records that a learner opened homework and how long they really worked; the server owns the clock. */
@Component
class HomeworkAttemptService(
    private val assignmentRepo: AssignmentRepo,
    private val recipientRepo: AssignmentRecipientRepo,
    private val sessionRepo: HomeworkAttemptSessionRepo,
    private val gameTimeRepo: HomeworkAttemptGameTimeRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val properties: HomeworkProperties,
    private val clock: Clock,
) {
    fun open(assignmentId: UUID, studentUserId: UUID): HomeworkAttemptSessionResponse {
        val assignment = requireMaterialHomework(assignmentId, studentUserId)
        val recipient = lockRecipient(assignment.id, studentUserId)
        val now = Instant.now(clock)
        val recent = sessionRepo.findFirstByAssignmentIdAndStudentUserIdOrderByStartedAtDesc(assignment.id, studentUserId)
            ?.takeIf { session -> Duration.between(session.startedAt, now).seconds < SESSION_REUSE_SECONDS }
        val session = recent ?: sessionRepo.save(
            HomeworkAttemptSessionEntity(
                id = UUID.randomUUID(),
                assignmentId = assignment.id,
                studentUserId = studentUserId,
                startedAt = now,
                lastSignalAt = now,
            ),
        ).also {
            recipient.attemptSessionCount += 1
        }
        recipient.firstOpenedAt = recipient.firstOpenedAt ?: now
        recipient.lastActiveAt = now
        recipientRepo.save(recipient)
        val evidence = properties.evidence
        return HomeworkAttemptSessionResponse(
            sessionId = session.id,
            signalIntervalSeconds = evidence.signalIntervalSeconds,
            idleTimeoutSeconds = evidence.idleTimeoutSeconds,
            gameThresholdSeconds = evidence.effortThresholdSeconds,
            activeSeconds = recipient.attemptActiveSeconds,
            gameActiveSeconds = gameActiveSeconds(assignment.id, studentUserId),
        )
    }

    fun signal(
        assignmentId: UUID,
        studentUserId: UUID,
        sessionId: UUID,
        request: HomeworkAttemptSignalRequest,
    ): HomeworkAttemptSignalResponse {
        val assignment = requireMaterialHomework(assignmentId, studentUserId)
        val recipient = lockRecipient(assignment.id, studentUserId)
        val session = sessionRepo.findById(sessionId).orElse(null)
            ?.takeIf { found -> found.assignmentId == assignment.id && found.studentUserId == studentUserId }
            ?: throw notFound()
        val now = Instant.now(clock)
        val gapSeconds = Duration.between(session.lastSignalAt, now).seconds
        val evidence = properties.evidence
        if (gapSeconds >= evidence.minSignalGapSeconds) {
            // A long silence means the learner was away: the gap is not credited at all.
            val credit = if (gapSeconds <= evidence.maxSignalGapSeconds) {
                minOf(gapSeconds, evidence.maxCreditSeconds.toLong()).toInt()
            } else {
                0
            }
            val actions = request.actions.coerceIn(0, evidence.maxActionsPerSignal)
            session.lastSignalAt = now
            session.activeSeconds += credit
            session.actionCount += actions
            sessionRepo.save(session)
            recipient.attemptActiveSeconds += credit
            recipient.attemptActionCount += actions
            recipient.lastActiveAt = now
            recipientRepo.save(recipient)
            creditGame(assignment, studentUserId, request.gameBlockId, credit, now)
        }
        return HomeworkAttemptSignalResponse(
            activeSeconds = recipient.attemptActiveSeconds,
            gameActiveSeconds = gameActiveSeconds(assignment.id, studentUserId),
        )
    }

    private fun creditGame(
        assignment: AssignmentEntity,
        studentUserId: UUID,
        gameBlockId: String?,
        credit: Int,
        now: Instant,
    ) {
        val blockId = gameBlockId?.trim()?.takeIf(String::isNotEmpty) ?: return
        if (credit <= 0) return
        val material = lessonMaterialRepo.findRowById(requireNotNull(assignment.materialId))
            ?.takeIf { found -> found.status != MetaData.MaterialStatuses.ARCHIVED }
            ?: return
        if (blockId !in HomeworkMaterialTraits.of(material.document).gameTitles) return
        val gameTime = gameTimeRepo.findByAssignmentIdAndStudentUserIdAndBlockId(assignment.id, studentUserId, blockId)
            ?: HomeworkAttemptGameTimeEntity(
                id = UUID.randomUUID(),
                assignmentId = assignment.id,
                studentUserId = studentUserId,
                blockId = blockId,
            )
        gameTime.activeSeconds += credit
        gameTime.updatedAt = now
        gameTimeRepo.save(gameTime)
    }

    private fun gameActiveSeconds(assignmentId: UUID, studentUserId: UUID): Int =
        gameTimeRepo.findByAssignmentIdAndStudentUserId(assignmentId, studentUserId)
            .sumOf(HomeworkAttemptGameTimeEntity::activeSeconds)

    private fun requireMaterialHomework(assignmentId: UUID, studentUserId: UUID): AssignmentEntity =
        assignmentRepo.findByIdAndTypeAndStatusNot(
            id = assignmentId,
            type = MetaData.AssignmentTypes.HOMEWORK,
            status = MetaData.AssignmentStatuses.ARCHIVED,
        )?.takeIf { assignment ->
            assignment.status == MetaData.AssignmentStatuses.ACTIVE &&
                assignment.contentKind == MetaData.AssignmentContentKinds.MATERIAL &&
                assignment.materialId != null &&
                recipientRepo.countByAssignmentIdAndStudentUserId(assignmentId, studentUserId) > 0L
        } ?: throw notFound()

    private fun lockRecipient(assignmentId: UUID, studentUserId: UUID): AssignmentRecipientEntity =
        recipientRepo.lockByAssignmentIdAndStudentUserId(assignmentId, studentUserId)
            ?.takeIf { recipient -> recipient.archivedAt == null }
            ?: throw notFound()

    private fun notFound(): ProjectResponseException =
        ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.ASSIGNMENT_NOT_FOUND)
}
