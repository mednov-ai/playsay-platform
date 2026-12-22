package com.playsay.gateway.dto

import io.swagger.v3.oas.annotations.media.Schema
import jakarta.validation.constraints.Max
import jakarta.validation.constraints.Min
import jakarta.validation.constraints.Size
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

data class HomeworkAttemptSessionResponse(
    val sessionId: UUID,
    @field:Schema(description = "How often the client reports activity while the learner is active")
    val signalIntervalSeconds: Int,
    @field:Schema(description = "Activity older than this no longer counts as active work")
    val idleTimeoutSeconds: Int,
    @field:Schema(description = "Minimum active game time that counts as an attempt")
    val gameThresholdSeconds: Int,
    val activeSeconds: Int,
    val gameActiveSeconds: Int,
)

data class HomeworkAttemptSignalRequest(
    @field:Min(0) @field:Max(10_000)
    @field:Schema(description = "Learner input events since the previous signal")
    val actions: Int = 0,
    @field:Size(max = 128)
    @field:Schema(maxLength = 128, nullable = true, description = "HTML game block that currently receives learner input")
    val gameBlockId: String? = null,
)

data class HomeworkAttemptSignalResponse(
    val activeSeconds: Int,
    val gameActiveSeconds: Int,
)

data class HomeworkGameTimeResponse(
    val blockId: String,
    @field:Schema(nullable = true)
    val title: String?,
    val activeSeconds: Int,
)

data class HomeworkEvidenceResponse(
    val opened: Boolean,
    @field:Schema(nullable = true)
    val firstOpenedAt: Instant?,
    @field:Schema(nullable = true)
    val lastActiveAt: Instant?,
    val sessionCount: Int,
    val activeSeconds: Int,
    val actionCount: Int,
    @field:Schema(nullable = true, description = "Total active time in HTML games; null when the homework has no game")
    val gameActiveSeconds: Int?,
    val games: List<HomeworkGameTimeResponse> = emptyList(),
)

data class HomeworkScreeningFinding(
    val note: String,
    @field:Schema(nullable = true)
    val blockId: String?,
    @field:Schema(nullable = true, description = "Horizontal position on the worksheet image, 0..1000")
    val x: Int?,
    @field:Schema(nullable = true, description = "Vertical position on the worksheet image, 0..1000")
    val y: Int?,
)

data class HomeworkScreeningResponse(
    @field:Schema(allowableValues = ["PENDING", "DONE", "UNAVAILABLE"])
    val status: String,
    @field:Schema(nullable = true, allowableValues = ["LOOKS_COMPLETE", "PARTIAL", "NO_MEANINGFUL_WORK", "UNCERTAIN"])
    val verdict: String?,
    @field:Schema(nullable = true)
    val summary: String?,
    val findings: List<HomeworkScreeningFinding> = emptyList(),
    @field:Schema(nullable = true)
    val checkedAt: Instant?,
)

data class HomeworkReviewRequest(
    val action: VocabularyHomeworkReviewAction,
    @field:Size(max = 1_000) @field:Schema(maxLength = 1_000, nullable = true)
    val note: String? = null,
)

data class HomeworkReviewCountResponse(
    val count: Int,
)

data class HomeworkReviewQueueItemResponse(
    val assignmentId: UUID,
    val assignmentTitle: String,
    @field:Schema(allowableValues = ["MATERIAL", "VOCABULARY_PRACTICE"])
    val contentKind: String,
    val studentUserId: UUID,
    val studentSubject: String,
    @field:Schema(nullable = true)
    val studentName: String?,
    @field:Schema(nullable = true)
    val submissionId: UUID?,
    @field:Schema(nullable = true)
    val submittedAt: Instant?,
    @field:Schema(nullable = true)
    val dueAt: Instant?,
    @field:Schema(allowableValues = ["UNKNOWN", "EMPTY", "HAS_WORK"])
    val effortState: String,
    val evidence: HomeworkEvidenceResponse,
    @field:Schema(nullable = true, description = "Advisory automatic first check")
    val screening: HomeworkScreeningResponse?,
)

data class HomeworkStudentProgressResponse(
    val studentUserId: UUID,
    val studentSubject: String,
    @field:Schema(nullable = true)
    val studentName: String?,
    @field:Schema(allowableValues = ["RED", "YELLOW", "GREEN", "INSUFFICIENT_DATA"])
    val indicator: String,
    @field:Schema(nullable = true, description = "Weighted outcome average in 0..1; null when there is not enough data")
    val score: BigDecimal?,
    val assignedCount: Int,
    val submittedCount: Int,
    val notOpenedCount: Int,
    val emptyCount: Int,
    val awaitingReviewCount: Int,
)

data class HomeworkProgressItemResponse(
    val assignmentId: UUID,
    val title: String,
    @field:Schema(allowableValues = ["MATERIAL", "VOCABULARY_PRACTICE"])
    val contentKind: String,
    val assignedAt: Instant,
    @field:Schema(nullable = true)
    val dueAt: Instant?,
    @field:Schema(
        allowableValues = [
            "PENDING", "NOT_OPENED", "OPENED_BRIEFLY", "SUBMITTED_EMPTY", "RETURNED",
            "WORKED_NOT_SUBMITTED", "SUBMITTED", "ACCEPTED",
        ],
    )
    val outcome: String,
    @field:Schema(nullable = true)
    val outcomeScore: BigDecimal?,
    @field:Schema(description = "Share of this homework in the indicator; zero when it is not counted")
    val weight: BigDecimal,
    val evidence: HomeworkEvidenceResponse,
)

data class HomeworkStudentProgressDetailResponse(
    val student: HomeworkStudentProgressResponse,
    val items: List<HomeworkProgressItemResponse>,
)
