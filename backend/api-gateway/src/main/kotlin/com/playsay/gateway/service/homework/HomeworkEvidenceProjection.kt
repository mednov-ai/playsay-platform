package com.playsay.gateway.service.homework

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.playsay.gateway.dto.HomeworkEvidenceResponse
import com.playsay.gateway.dto.HomeworkGameTimeResponse
import com.playsay.gateway.dto.HomeworkScreeningFinding
import com.playsay.gateway.dto.HomeworkScreeningResponse
import com.playsay.gateway.entity.AssignmentEntity
import com.playsay.gateway.entity.AssignmentRecipientEntity
import com.playsay.gateway.entity.HomeworkAttemptGameTimeEntity
import com.playsay.gateway.entity.HomeworkScreeningJobEntity
import com.playsay.gateway.repo.HomeworkAttemptGameTimeRepo
import com.playsay.gateway.repo.HomeworkScreeningJobRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.utils.MetaData
import java.util.UUID
import org.springframework.stereotype.Component

private const val MILLIS_PER_SECOND = 1_000L

/** Evidence and screening of many recipients, loaded with a fixed number of queries. */
class HomeworkEvidenceView(
    private val traitsByAssignment: Map<UUID, HomeworkMaterialTraits?>,
    private val gameTimes: Map<Pair<UUID, UUID>, List<HomeworkAttemptGameTimeEntity>>,
    private val screenings: Map<UUID, HomeworkScreeningResponse>,
) {
    /** False when a material homework lost its material, so the work cannot be opened. */
    fun available(assignment: AssignmentEntity): Boolean =
        assignment.contentKind != MetaData.AssignmentContentKinds.MATERIAL || traitsByAssignment[assignment.id] != null

    fun traits(assignmentId: UUID): HomeworkMaterialTraits = traitsByAssignment[assignmentId] ?: HomeworkMaterialTraits.EMPTY

    fun screening(submissionId: UUID?): HomeworkScreeningResponse? = submissionId?.let(screenings::get)

    fun gameActiveSeconds(assignmentId: UUID, studentUserId: UUID): Int =
        gameTimes[assignmentId to studentUserId].orEmpty().sumOf(HomeworkAttemptGameTimeEntity::activeSeconds)

    fun evidence(
        assignment: AssignmentEntity,
        recipient: AssignmentRecipientEntity,
        hasSubmission: Boolean,
    ): HomeworkEvidenceResponse =
        if (assignment.contentKind == MetaData.AssignmentContentKinds.VOCABULARY_PRACTICE) {
            vocabularyEvidence(recipient)
        } else {
            materialEvidence(assignment, recipient, hasSubmission)
        }

    private fun materialEvidence(
        assignment: AssignmentEntity,
        recipient: AssignmentRecipientEntity,
        hasSubmission: Boolean,
    ): HomeworkEvidenceResponse {
        val traits = traits(assignment.id)
        val times = gameTimes[assignment.id to recipient.studentUserId].orEmpty().associateBy { it.blockId }
        val games = traits.gameTitles.map { (blockId, title) ->
            HomeworkGameTimeResponse(blockId, title, times[blockId]?.activeSeconds ?: 0)
        }
        return HomeworkEvidenceResponse(
            opened = recipient.firstOpenedAt != null || hasSubmission,
            firstOpenedAt = recipient.firstOpenedAt,
            lastActiveAt = recipient.lastActiveAt,
            sessionCount = recipient.attemptSessionCount,
            activeSeconds = recipient.attemptActiveSeconds,
            actionCount = recipient.attemptActionCount,
            gameActiveSeconds = games.sumOf(HomeworkGameTimeResponse::activeSeconds).takeIf { traits.hasGame },
            games = games,
        )
    }

    private fun vocabularyEvidence(recipient: AssignmentRecipientEntity): HomeworkEvidenceResponse {
        val opened = recipient.activityState != "NOT_STARTED"
        return HomeworkEvidenceResponse(
            opened = opened,
            firstOpenedAt = null,
            lastActiveAt = recipient.activityUpdatedAt.takeIf { opened },
            sessionCount = 0,
            activeSeconds = ((recipient.activeDurationMs ?: 0L) / MILLIS_PER_SECOND).toInt(),
            actionCount = recipient.distinctGradedPrompts ?: 0,
            gameActiveSeconds = null,
        )
    }
}

@Component
class HomeworkEvidenceProjection(
    private val gameTimeRepo: HomeworkAttemptGameTimeRepo,
    private val screeningJobRepo: HomeworkScreeningJobRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
) {
    private val objectMapper: ObjectMapper = jacksonObjectMapper()

    fun load(assignments: Collection<AssignmentEntity>, submissionIds: Collection<UUID>): HomeworkEvidenceView {
        val materialAssignments = assignments.filter { it.contentKind == MetaData.AssignmentContentKinds.MATERIAL }
        val materialIds = materialAssignments.mapNotNull(AssignmentEntity::materialId).toSet()
        val traitsByMaterial = if (materialIds.isEmpty()) {
            emptyMap()
        } else {
            lessonMaterialRepo.findAllById(materialIds)
                .filter { material -> material.status != MetaData.MaterialStatuses.ARCHIVED }
                .associate { material -> material.id to HomeworkMaterialTraits.of(material.document) }
        }
        val assignmentIds = materialAssignments.map(AssignmentEntity::id)
        val gameTimes = if (assignmentIds.isEmpty()) {
            emptyList()
        } else {
            gameTimeRepo.findByAssignmentIdIn(assignmentIds)
        }
        return HomeworkEvidenceView(
            traitsByAssignment = materialAssignments.associate { it.id to it.materialId?.let(traitsByMaterial::get) },
            gameTimes = gameTimes.groupBy { it.assignmentId to it.studentUserId },
            screenings = screenings(submissionIds),
        )
    }

    private fun screenings(submissionIds: Collection<UUID>): Map<UUID, HomeworkScreeningResponse> {
        if (submissionIds.isEmpty()) return emptyMap()
        return screeningJobRepo.findBySubmissionIdInOrderByCreatedAtDesc(submissionIds)
            .filter { job -> job.status != HomeworkScreeningStatuses.CANCELLED }
            .groupBy(HomeworkScreeningJobEntity::submissionId)
            .mapValues { (_, jobs) -> response(jobs.first()) }
    }

    private fun response(job: HomeworkScreeningJobEntity): HomeworkScreeningResponse = when (job.status) {
        HomeworkScreeningStatuses.DONE -> HomeworkScreeningResponse(
            status = "DONE",
            verdict = job.verdict,
            summary = job.summary,
            findings = job.findings?.let { raw ->
                runCatching { objectMapper.readValue<List<HomeworkScreeningFinding>>(raw) }.getOrNull()
            }.orEmpty(),
            checkedAt = job.updatedAt,
        )
        HomeworkScreeningStatuses.FAILED -> HomeworkScreeningResponse("UNAVAILABLE", null, null, emptyList(), job.updatedAt)
        else -> HomeworkScreeningResponse("PENDING", null, null, emptyList(), null)
    }
}

object HomeworkScreeningStatuses {
    const val PENDING = "PENDING"
    const val RUNNING = "RUNNING"
    const val RETRY = "RETRY"
    const val DONE = "DONE"
    const val FAILED = "FAILED"
    const val CANCELLED = "CANCELLED"
}
