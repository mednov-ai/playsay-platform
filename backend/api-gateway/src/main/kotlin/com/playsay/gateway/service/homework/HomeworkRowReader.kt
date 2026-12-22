package com.playsay.gateway.service.homework

import com.playsay.gateway.dto.HomeworkEvidenceResponse
import com.playsay.gateway.dto.HomeworkScreeningResponse
import com.playsay.gateway.entity.AppUserEntity
import com.playsay.gateway.entity.AssignmentEntity
import com.playsay.gateway.entity.AssignmentRecipientEntity
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.HomeworkSubmissionBrief
import com.playsay.gateway.repo.SubmissionRepo
import com.playsay.gateway.service.AssignmentAccessPolicy
import com.playsay.gateway.utils.MetaData
import java.time.Instant
import java.util.UUID
import org.springframework.stereotype.Component

/** One recipient of one homework with everything a teacher may see about the attempt. */
class HomeworkRow(
    val assignment: AssignmentEntity,
    val recipient: AssignmentRecipientEntity,
    val submission: HomeworkSubmissionBrief?,
    val student: AppUserEntity?,
    val evidence: HomeworkEvidenceResponse,
    val screening: HomeworkScreeningResponse?,
) {
    val vocabulary: Boolean get() = assignment.contentKind == MetaData.AssignmentContentKinds.VOCABULARY_PRACTICE

    val submittedAt: Instant?
        get() = if (vocabulary) {
            recipient.activityUpdatedAt.takeIf { recipient.activityState in setOf("COMPLETED", "AWAITING_REVIEW") }
        } else {
            submission?.submittedAt
        }

    val effortState: String
        get() = when {
            vocabulary -> if (submittedAt != null) HomeworkEffortStates.HAS_WORK else HomeworkEffortStates.UNKNOWN
            else -> submission?.effortState ?: HomeworkEffortStates.UNKNOWN
        }
}

/** Reads recipients across many homework assignments within the teacher's access scope, in a fixed number of queries. */
@Component
class HomeworkRowReader(
    private val submissionRepo: SubmissionRepo,
    private val appUserRepo: AppUserRepo,
    private val accessPolicy: AssignmentAccessPolicy,
    private val evidenceProjection: HomeworkEvidenceProjection,
) {
    fun rows(
        assignments: Collection<AssignmentEntity>,
        recipients: Collection<AssignmentRecipientEntity>,
        actorUserId: UUID,
        isAdmin: Boolean,
    ): List<HomeworkRow> {
        val scopes = accessPolicy.resolveTeacherScopes(assignments, actorUserId, isAdmin)
            .associateBy { scope -> scope.assignment.id }
        val visible = recipients.filter { recipient ->
            recipient.archivedAt == null && scopes[recipient.assignmentId]?.includes(recipient.studentUserId) == true
        }
        if (visible.isEmpty()) return emptyList()
        val visibleAssignments = visible.map(AssignmentRecipientEntity::assignmentId).toSet()
            .mapNotNull { assignmentId -> scopes[assignmentId]?.assignment }
        val submissions = linkedMapOf<Pair<UUID, UUID>, HomeworkSubmissionBrief>()
        submissionRepo.findHomeworkBriefs(visibleAssignments.map(AssignmentEntity::id)).forEach { brief ->
            submissions.putIfAbsent(brief.assignmentId to brief.studentUserId, brief)
        }
        val view = evidenceProjection.load(visibleAssignments, submissions.values.map(HomeworkSubmissionBrief::id))
        val users = appUserRepo.findByIdIn(visible.map(AssignmentRecipientEntity::studentUserId).toSet())
            .associateBy(AppUserEntity::id)
        return visible.mapNotNull { recipient ->
            val assignment = requireNotNull(scopes[recipient.assignmentId]).assignment
            if (!view.available(assignment)) return@mapNotNull null
            val submission = submissions[assignment.id to recipient.studentUserId]
            HomeworkRow(
                assignment = assignment,
                recipient = recipient,
                submission = submission,
                student = users[recipient.studentUserId],
                evidence = view.evidence(assignment, recipient, submission != null),
                screening = view.screening(submission?.id),
            )
        }
    }
}

fun AppUserEntity.homeworkDisplayName(): String? = displayName ?: name ?: username ?: keycloakSubject
