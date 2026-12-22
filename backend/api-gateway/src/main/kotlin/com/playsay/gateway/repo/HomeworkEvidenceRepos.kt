package com.playsay.gateway.repo

import com.playsay.gateway.entity.HomeworkAttemptGameTimeEntity
import com.playsay.gateway.entity.HomeworkAttemptSessionEntity
import com.playsay.gateway.entity.HomeworkEvidenceMarkerEntity
import com.playsay.gateway.entity.HomeworkScreeningJobEntity
import jakarta.persistence.LockModeType
import java.time.Instant
import java.util.UUID
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query

interface HomeworkAttemptSessionRepo : JpaRepository<HomeworkAttemptSessionEntity, UUID> {
    fun findFirstByAssignmentIdAndStudentUserIdOrderByStartedAtDesc(
        assignmentId: UUID,
        studentUserId: UUID,
    ): HomeworkAttemptSessionEntity?

    @Modifying
    @Query("delete from HomeworkAttemptSessionEntity s where s.studentUserId = :studentUserId")
    fun deleteByStudentUserId(studentUserId: UUID): Int
}

interface HomeworkAttemptGameTimeRepo : JpaRepository<HomeworkAttemptGameTimeEntity, UUID> {
    fun findByAssignmentIdAndStudentUserIdAndBlockId(
        assignmentId: UUID,
        studentUserId: UUID,
        blockId: String,
    ): HomeworkAttemptGameTimeEntity?

    fun findByAssignmentIdAndStudentUserId(assignmentId: UUID, studentUserId: UUID): List<HomeworkAttemptGameTimeEntity>

    fun findByAssignmentIdIn(assignmentIds: Collection<UUID>): List<HomeworkAttemptGameTimeEntity>

    @Modifying
    @Query("delete from HomeworkAttemptGameTimeEntity g where g.studentUserId = :studentUserId")
    fun deleteByStudentUserId(studentUserId: UUID): Int
}

interface HomeworkScreeningJobRepo : JpaRepository<HomeworkScreeningJobEntity, UUID> {
    fun findBySubmissionIdAndContentHash(submissionId: UUID, contentHash: String): HomeworkScreeningJobEntity?

    fun findBySubmissionIdOrderByCreatedAtDesc(submissionId: UUID): List<HomeworkScreeningJobEntity>

    fun findBySubmissionIdInOrderByCreatedAtDesc(submissionIds: Collection<UUID>): List<HomeworkScreeningJobEntity>

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        """
        select job from HomeworkScreeningJobEntity job
         where (job.status in :readyStatuses and (job.nextAttemptAt is null or job.nextAttemptAt <= :now))
            or (job.status = :runningStatus and job.leaseUntil is not null and job.leaseUntil <= :now)
         order by job.createdAt asc
        """,
    )
    fun findClaimable(
        readyStatuses: Collection<String>,
        runningStatus: String,
        now: Instant,
        pageable: Pageable,
    ): List<HomeworkScreeningJobEntity>

    @Modifying
    @Query("delete from HomeworkScreeningJobEntity job where job.studentUserId = :studentUserId")
    fun deleteByStudentUserId(studentUserId: UUID): Int
}

interface HomeworkEvidenceMarkerRepo : JpaRepository<HomeworkEvidenceMarkerEntity, Short>
