package com.playsay.gateway.entity

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

@Entity
@Table(name = "homework_attempt_session")
class HomeworkAttemptSessionEntity(
    @Id
    @Column(name = "id", nullable = false)
    var id: UUID = UUID.randomUUID(),
    @Column(name = "assignment_id", nullable = false)
    var assignmentId: UUID = UUID.randomUUID(),
    @Column(name = "student_user_id", nullable = false)
    var studentUserId: UUID = UUID.randomUUID(),
    @Column(name = "started_at", nullable = false)
    var startedAt: Instant = Instant.EPOCH,
    @Column(name = "last_signal_at", nullable = false)
    var lastSignalAt: Instant = Instant.EPOCH,
    @Column(name = "active_seconds", nullable = false)
    var activeSeconds: Int = 0,
    @Column(name = "action_count", nullable = false)
    var actionCount: Int = 0,
)

@Entity
@Table(name = "homework_attempt_game_time")
class HomeworkAttemptGameTimeEntity(
    @Id
    @Column(name = "id", nullable = false)
    var id: UUID = UUID.randomUUID(),
    @Column(name = "assignment_id", nullable = false)
    var assignmentId: UUID = UUID.randomUUID(),
    @Column(name = "student_user_id", nullable = false)
    var studentUserId: UUID = UUID.randomUUID(),
    @Column(name = "block_id", nullable = false, length = 128)
    var blockId: String = "",
    @Column(name = "active_seconds", nullable = false)
    var activeSeconds: Int = 0,
    @Column(name = "updated_at", nullable = false)
    var updatedAt: Instant = Instant.EPOCH,
)

@Suppress("LongParameterList")
@Entity
@Table(name = "homework_screening_job")
class HomeworkScreeningJobEntity(
    @Id
    @Column(name = "id", nullable = false)
    var id: UUID = UUID.randomUUID(),
    @Column(name = "submission_id", nullable = false)
    var submissionId: UUID = UUID.randomUUID(),
    @Column(name = "assignment_id", nullable = false)
    var assignmentId: UUID = UUID.randomUUID(),
    @Column(name = "student_user_id", nullable = false)
    var studentUserId: UUID = UUID.randomUUID(),
    @Column(name = "content_hash", nullable = false, length = 64)
    var contentHash: String = "",
    @Column(name = "status", nullable = false, length = 16)
    var status: String = "PENDING",
    @Column(name = "attempts", nullable = false)
    var attempts: Int = 0,
    @Column(name = "lease_until")
    var leaseUntil: Instant? = null,
    @Column(name = "next_attempt_at")
    var nextAttemptAt: Instant? = null,
    @Column(name = "verdict", length = 24)
    var verdict: String? = null,
    @Column(name = "summary", columnDefinition = "TEXT")
    var summary: String? = null,
    @Column(name = "findings", columnDefinition = "TEXT")
    var findings: String? = null,
    @Column(name = "model", length = 64)
    var model: String? = null,
    @Column(name = "created_at", nullable = false)
    var createdAt: Instant = Instant.EPOCH,
    @Column(name = "updated_at", nullable = false)
    var updatedAt: Instant = Instant.EPOCH,
)

@Entity
@Table(name = "homework_evidence_marker")
class HomeworkEvidenceMarkerEntity(
    @Id
    @Column(name = "id", nullable = false)
    var id: Short = 1,
    @Column(name = "enabled_at", nullable = false)
    var enabledAt: Instant = Instant.EPOCH,
)
