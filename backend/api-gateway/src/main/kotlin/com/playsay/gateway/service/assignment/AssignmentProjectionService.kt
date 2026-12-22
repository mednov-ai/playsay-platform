package com.playsay.gateway.service.assignment

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.dto.AssignmentRecipientProgressResponse
import com.playsay.gateway.dto.AssignmentSubmissionResponse
import com.playsay.gateway.dto.AssignmentSummaryResponse
import com.playsay.gateway.dto.VocabularyCompletionThresholds
import com.playsay.gateway.dto.VocabularyHomeworkCompletionPolicy
import com.playsay.gateway.entity.AppUserEntity
import com.playsay.gateway.entity.AssignmentEntity
import com.playsay.gateway.entity.AssignmentRecipientEntity
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.MaterialSubmissionRow
import com.playsay.gateway.repo.SubmissionRepo
import com.playsay.gateway.service.AssignmentProgressCalculator
import com.playsay.gateway.service.homework.HomeworkEvidenceProjection
import com.playsay.gateway.service.homework.HomeworkEvidenceView
import com.playsay.gateway.service.homework.HomeworkReviewStates
import com.playsay.gateway.utils.MetaData
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.UUID
import org.springframework.stereotype.Component

@Component
class AssignmentProjectionService(
    private val assignmentRecipientRepo: AssignmentRecipientRepo,
    private val submissionRepo: SubmissionRepo,
    private val appUserRepo: AppUserRepo,
    private val materialResolver: AssignmentMaterialResolver,
    private val progressCalculator: AssignmentProgressCalculator,
    private val evidenceProjection: HomeworkEvidenceProjection,
) {
    private val objectMapper: ObjectMapper = jacksonObjectMapper()

    fun summary(
        assignment: AssignmentEntity,
        studentUserId: UUID? = null,
        visibleRecipientIds: Set<UUID>? = null,
    ): AssignmentSummaryResponse =
        if (assignment.contentKind == MetaData.AssignmentContentKinds.VOCABULARY_PRACTICE) {
            vocabularySummary(assignment, studentUserId, visibleRecipientIds)
        } else {
            materialSummary(assignment, studentUserId, visibleRecipientIds)
        }

    fun summaryIfMaterialAvailable(
        assignment: AssignmentEntity,
        studentUserId: UUID? = null,
        visibleRecipientIds: Set<UUID>? = null,
    ): AssignmentSummaryResponse? {
        if (assignment.contentKind == MetaData.AssignmentContentKinds.VOCABULARY_PRACTICE) {
            return vocabularySummary(assignment, studentUserId, visibleRecipientIds)
        }
        val materialId = assignment.materialId ?: return null
        val material = materialResolver.available(materialId) ?: return null
        return materialSummary(assignment, material.id, material.title, studentUserId, visibleRecipientIds)
    }

    fun recipientProgress(
        assignment: AssignmentEntity,
        visibleRecipientIds: Set<UUID>? = null,
    ): List<AssignmentRecipientProgressResponse> {
        val recipients = recipientRows(assignment.id, visibleRecipientIds)
        val users = appUserRepo.findByIdIn(recipients.map { recipient -> recipient.studentUserId })
            .associateBy(AppUserEntity::id)
        return if (assignment.contentKind == MetaData.AssignmentContentKinds.VOCABULARY_PRACTICE) {
            vocabularyRecipientProgress(assignment, recipients, users)
        } else {
            materialRecipientProgress(assignment, recipients, users, visibleRecipientIds)
        }
    }

    private fun vocabularyRecipientProgress(
        assignment: AssignmentEntity,
        recipients: List<AssignmentRecipientEntity>,
        users: Map<UUID, AppUserEntity>,
    ): List<AssignmentRecipientProgressResponse> {
        val view = evidenceProjection.load(listOf(assignment), emptyList())
        return recipients.map { recipient -> vocabularyRecipient(assignment, recipient, users[recipient.studentUserId], view) }
    }

    private fun vocabularyRecipient(
        assignment: AssignmentEntity,
        recipient: AssignmentRecipientEntity,
        user: AppUserEntity?,
        view: HomeworkEvidenceView,
    ): AssignmentRecipientProgressResponse =
        AssignmentRecipientProgressResponse(
            assignmentId = assignment.id,
            studentUserId = recipient.studentUserId,
            studentSubject = user?.keycloakSubject.orEmpty(),
            studentName = user?.displayLabel(),
            submissionId = null,
            hasSubmission = false,
            submitted = recipient.activityState == "COMPLETED",
            score = null,
            maxScore = null,
            scoreRatio = null,
            errorsCount = null,
            progressTone = null,
            showGroupIndicator = false,
            groupAverageScore = null,
            groupAverageErrorsCount = null,
            relativeScoreDelta = null,
            relativeErrorsDelta = null,
            submittedAt = recipient.activityUpdatedAt.takeIf { recipient.activityState == "COMPLETED" },
            updatedAt = recipient.activityUpdatedAt ?: recipient.updatedAt,
            activityRef = recipient.activityRef,
            activityState = recipient.activityState,
            completionRatio = recipient.completionRatio,
            accuracy = recipient.accuracy,
            difficultWordCount = recipient.difficultWordCount,
            learnerSnapshotId = recipient.learnerSnapshotId,
            distinctGradedPrompts = recipient.distinctGradedPrompts,
            distinctEntries = recipient.distinctEntries,
            hintsUsed = recipient.hintsUsed,
            activeDurationMs = recipient.activeDurationMs,
            masteryRatio = recipient.masteryRatio,
            reviewState = recipient.reviewState,
            reviewNote = recipient.reviewNote,
            reviewedAt = recipient.reviewedAt,
            evidence = view.evidence(assignment, recipient, hasSubmission = false),
        )

    private fun materialRecipientProgress(
        assignment: AssignmentEntity,
        recipients: List<AssignmentRecipientEntity>,
        users: Map<UUID, AppUserEntity>,
        visibleRecipientIds: Set<UUID>?,
    ): List<AssignmentRecipientProgressResponse> {
        val latestByStudent = latestSubmissionsByStudent(assignment.id, visibleRecipientIds)
        val scoredSubmissions = latestByStudent.values.filter { submission -> submission.score != null }
        val scoredErrors = latestByStudent.values.mapNotNull { submission -> submission.errorsCount?.let(::BigDecimal) }
        val groupAverageScore = progressCalculator.average(scoredSubmissions.mapNotNull { submission -> submission.score })
        val groupAverageErrors = progressCalculator.average(scoredErrors)
        val groupMode = recipients.size > 1
        val submissionIds = latestByStudent.values.map(MaterialSubmissionRow::id)
        val view = evidenceProjection.load(listOf(assignment), submissionIds)
        val effortStates = submissionRepo.findAllById(submissionIds).associate { entity -> entity.id to entity.effortState }
        return recipients.map { recipient ->
            val user = users[recipient.studentUserId]
            val submission = latestByStudent[recipient.studentUserId]
            val score = submission?.score
            val errorsCount = submission?.errorsCount
            val progressTone = groupMode.takeIf { it }
                ?.let { progressCalculator.progressTone(score, assignment.maxScore, errorsCount) }
            AssignmentRecipientProgressResponse(
                assignmentId = assignment.id,
                studentUserId = recipient.studentUserId,
                studentSubject = user?.keycloakSubject.orEmpty(),
                studentName = user?.displayLabel(),
                submissionId = submission?.id,
                hasSubmission = submission != null,
                submitted = submission?.submittedAt != null,
                score = score,
                maxScore = assignment.maxScore,
                scoreRatio = progressCalculator.scoreRatio(score, assignment.maxScore),
                errorsCount = errorsCount,
                progressTone = progressTone,
                showGroupIndicator = progressTone != null,
                groupAverageScore = groupAverageScore.takeIf { groupMode },
                groupAverageErrorsCount = groupAverageErrors.takeIf { groupMode },
                relativeScoreDelta = relativeDelta(groupMode, score, groupAverageScore),
                relativeErrorsDelta = relativeDelta(groupMode, errorsCount?.let(::BigDecimal), groupAverageErrors),
                submittedAt = submission?.submittedAt,
                updatedAt = submission?.updatedAt,
                reviewState = recipient.reviewState,
                reviewNote = recipient.reviewNote,
                reviewedAt = recipient.reviewedAt,
                effortState = submission?.takeIf { it.submittedAt != null }?.let { effortStates[it.id] },
                evidence = view.evidence(assignment, recipient, submission != null),
                screening = view.screening(submission?.takeIf { it.submittedAt != null }?.id),
            )
        }
    }

    fun submission(
        row: MaterialSubmissionRow,
        assignment: AssignmentEntity,
        visibleRecipientIds: Set<UUID>? = null,
    ): AssignmentSubmissionResponse =
        AssignmentSubmissionResponse(
            id = row.id,
            assignmentId = row.assignmentId,
            lessonId = row.lessonId,
            materialId = requireNotNull(row.materialId),
            userId = row.userId,
            userSubject = row.userSubject,
            userName = row.userName,
            content = objectMapper.readTree(requireNotNull(row.content)),
            score = row.score,
            errorsCount = row.errorsCount,
            progressTone = if (recipientCount(assignment.id, visibleRecipientIds) > 1) {
                progressCalculator.progressTone(row.score, assignment.maxScore, row.errorsCount)
            } else {
                null
            },
            submittedAt = row.submittedAt,
            createdAt = row.createdAt,
            updatedAt = row.updatedAt,
            effortState = submissionRepo.findById(row.id).orElse(null)?.effortState?.takeIf { row.submittedAt != null },
        )

    private fun materialSummary(
        assignment: AssignmentEntity,
        studentUserId: UUID?,
        visibleRecipientIds: Set<UUID>?,
    ): AssignmentSummaryResponse {
        val material = materialResolver.require(requireNotNull(assignment.materialId))
        return materialSummary(assignment, material.id, material.title, studentUserId, visibleRecipientIds)
    }

    private fun materialSummary(
        assignment: AssignmentEntity,
        materialId: UUID,
        materialTitle: String,
        studentUserId: UUID?,
        visibleRecipientIds: Set<UUID>?,
    ): AssignmentSummaryResponse {
        val submissionsByStudent = latestSubmissionsByStudent(assignment.id, visibleRecipientIds)
        val submissions = submissionsByStudent.values.toList()
        val scores = submissions.mapNotNull(MaterialSubmissionRow::score)
        val errors = submissions.mapNotNull { submission -> submission.errorsCount?.let(::BigDecimal) }
        val studentSubmission = studentUserId?.let(submissionsByStudent::get)
        val recipients = recipientRows(assignment.id, visibleRecipientIds).filter { it.archivedAt == null }
        val studentRecipient = studentUserId?.let { id -> recipients.firstOrNull { it.studentUserId == id } }
        return AssignmentSummaryResponse(
            id = assignment.id,
            materialId = materialId,
            materialTitle = materialTitle,
            contentKind = MetaData.AssignmentContentKinds.MATERIAL,
            activityRef = null,
            lessonId = assignment.lessonId,
            sourceLessonId = assignment.sourceLessonId,
            title = assignment.title,
            instructions = assignment.instructions,
            type = assignment.type,
            maxScore = assignment.maxScore,
            dueAt = assignment.dueAt,
            status = assignment.status,
            recipientCount = recipientCount(assignment.id, visibleRecipientIds),
            submittedCount = submissions.count { submission -> submission.submittedAt != null },
            scoredCount = scores.size,
            averageScore = progressCalculator.average(scores),
            averageErrorsCount = progressCalculator.average(errors),
            createdAt = assignment.createdAt,
            updatedAt = assignment.updatedAt,
            mySubmissionState = when {
                studentUserId == null -> null
                studentSubmission == null -> MetaData.HomeworkSubmissionStates.NOT_STARTED
                studentSubmission.submittedAt == null -> MetaData.HomeworkSubmissionStates.DRAFT
                else -> MetaData.HomeworkSubmissionStates.SUBMITTED
            },
            myScore = studentSubmission?.score,
            mySubmittedAt = studentSubmission?.submittedAt,
            mySubmissionUpdatedAt = studentSubmission?.updatedAt,
            myReviewState = studentRecipient?.reviewState,
            myReviewNote = studentRecipient?.reviewNote,
            awaitingReviewCount = awaitingReviewCount(recipients, studentUserId) { recipient ->
                submissionsByStudent[recipient.studentUserId]?.submittedAt != null
            },
        )
    }

    private fun vocabularySummary(
        assignment: AssignmentEntity,
        studentUserId: UUID?,
        visibleRecipientIds: Set<UUID>?,
    ): AssignmentSummaryResponse {
        val recipients = recipientRows(assignment.id, visibleRecipientIds)
        val studentRecipient = studentUserId?.let { id -> recipients.firstOrNull { it.studentUserId == id } }
        val completed = recipients.count { it.activityState == "COMPLETED" }
        val difficultCounts = recipients.mapNotNull { it.difficultWordCount?.let(::BigDecimal) }
        return AssignmentSummaryResponse(
            id = assignment.id,
            materialId = null,
            materialTitle = null,
            contentKind = MetaData.AssignmentContentKinds.VOCABULARY_PRACTICE,
            activityRef = assignment.activityRef,
            lessonId = assignment.lessonId,
            sourceLessonId = assignment.sourceLessonId,
            title = assignment.title,
            instructions = assignment.instructions,
            type = assignment.type,
            maxScore = null,
            dueAt = assignment.dueAt,
            status = assignment.status,
            recipientCount = recipients.size,
            submittedCount = completed,
            scoredCount = recipients.count { it.accuracy != null },
            averageScore = null,
            averageErrorsCount = progressCalculator.average(difficultCounts),
            createdAt = assignment.createdAt,
            updatedAt = assignment.updatedAt,
            mySubmissionState = when (studentRecipient?.activityState) {
                null, "NOT_STARTED" -> if (studentUserId == null) null else MetaData.HomeworkSubmissionStates.NOT_STARTED
                "COMPLETED" -> MetaData.HomeworkSubmissionStates.SUBMITTED
                else -> MetaData.HomeworkSubmissionStates.DRAFT
            },
            myScore = null,
            mySubmittedAt = studentRecipient?.activityUpdatedAt?.takeIf { studentRecipient.activityState == "COMPLETED" },
            mySubmissionUpdatedAt = studentRecipient?.activityUpdatedAt,
            myActivityState = studentRecipient?.activityState,
            myCompletionRatio = studentRecipient?.completionRatio,
            myAccuracy = studentRecipient?.accuracy,
            myDifficultWordCount = studentRecipient?.difficultWordCount,
            completionPolicy = runCatching { VocabularyHomeworkCompletionPolicy.valueOf(assignment.completionPolicy) }.getOrNull(),
            completionPolicyVersion = assignment.completionPolicyVersion,
            completionThresholds = runCatching { objectMapper.readValue(assignment.completionThresholdsJson, VocabularyCompletionThresholds::class.java) }.getOrNull(),
            myDistinctGradedPrompts = studentRecipient?.distinctGradedPrompts,
            myDistinctEntries = studentRecipient?.distinctEntries,
            myHintsUsed = studentRecipient?.hintsUsed,
            myActiveDurationMs = studentRecipient?.activeDurationMs,
            myMasteryRatio = studentRecipient?.masteryRatio,
            myReviewState = studentRecipient?.reviewState,
            myReviewNote = studentRecipient?.reviewNote,
            awaitingReviewCount = awaitingReviewCount(recipients.filter { it.archivedAt == null }, studentUserId) { true },
        )
    }

    /** Teachers see how many works wait for them; a learner's own view carries no class-wide count. */
    private fun awaitingReviewCount(
        recipients: List<AssignmentRecipientEntity>,
        studentUserId: UUID?,
        submitted: (AssignmentRecipientEntity) -> Boolean,
    ): Int = if (studentUserId != null) {
        0
    } else {
        recipients.count { recipient -> recipient.reviewState == HomeworkReviewStates.AWAITING_REVIEW && submitted(recipient) }
    }

    private fun latestSubmissionsByStudent(
        assignmentId: UUID,
        visibleRecipientIds: Set<UUID>? = null,
    ): Map<UUID, MaterialSubmissionRow> {
        val latest = linkedMapOf<UUID, MaterialSubmissionRow>()
        submissionRepo.findSubmissionRowsByAssignmentId(assignmentId)
            .asSequence()
            .filter { row -> visibleRecipientIds == null || row.userId in visibleRecipientIds }
            .forEach { row -> latest.putIfAbsent(row.userId, row) }
        return latest
    }

    private fun recipientRows(
        assignmentId: UUID,
        visibleRecipientIds: Set<UUID>?,
    ): List<AssignmentRecipientEntity> = assignmentRecipientRepo.findByAssignmentIdOrderByCreatedAtAsc(assignmentId)
        .filter { recipient -> visibleRecipientIds == null || recipient.studentUserId in visibleRecipientIds }

    private fun recipientCount(assignmentId: UUID, visibleRecipientIds: Set<UUID>?): Int =
        visibleRecipientIds?.size ?: assignmentRecipientRepo.countByAssignmentId(assignmentId).toInt()

    private fun relativeDelta(groupMode: Boolean, value: BigDecimal?, average: BigDecimal?): BigDecimal? =
        if (groupMode && value != null && average != null) {
            value.subtract(average).setScale(2, RoundingMode.HALF_UP)
        } else {
            null
        }
}

private fun AppUserEntity.displayLabel(): String? = displayName ?: name ?: username ?: keycloakSubject
