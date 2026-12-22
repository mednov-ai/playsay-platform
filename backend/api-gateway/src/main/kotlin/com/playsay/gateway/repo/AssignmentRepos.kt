package com.playsay.gateway.repo

import com.playsay.gateway.entity.AssignmentEntity
import com.playsay.gateway.entity.AssignmentRecipientEntity
import com.playsay.gateway.entity.VocabularyAssignmentProgressEventEntity
import com.playsay.gateway.entity.AssignmentIntegrationOutboxEntity
import com.playsay.gateway.entity.SubmissionEntity
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Query
import org.springframework.data.jpa.repository.Lock
import jakarta.persistence.LockModeType

data class MaterialSubmissionRow(
    val id: UUID,
    val assignmentId: UUID,
    val lessonId: UUID?,
    val materialId: UUID?,
    val userId: UUID,
    val userSubject: String?,
    val userName: String?,
    val content: String?,
    val score: BigDecimal?,
    val errorsCount: Int?,
    val submittedAt: Instant?,
    val createdAt: Instant,
    val updatedAt: Instant,
)

/** Submission facts without its content, for lists that span many assignments. */
data class HomeworkSubmissionBrief(
    val id: UUID,
    val assignmentId: UUID,
    val studentUserId: UUID,
    val submittedAt: Instant?,
    val effortState: String,
    val updatedAt: Instant,
)

interface VocabularyAssignmentProgressEventRepo : JpaRepository<VocabularyAssignmentProgressEventEntity, UUID> {
    fun existsByAssignmentIdAndSessionId(assignmentId: UUID, sessionId: UUID): Boolean
}

interface AssignmentRepo : JpaRepository<AssignmentEntity, UUID> {
    fun findByTeacherUserId(teacherUserId: UUID): List<AssignmentEntity>
    fun findByTeacherUserIdAndPracticePlanId(teacherUserId: UUID, practicePlanId: UUID): AssignmentEntity?
    fun findByTeacherUserIdAndSourceVocabularyPracticeId(
        teacherUserId: UUID,
        sourceVocabularyPracticeId: UUID,
    ): AssignmentEntity?

    fun findFirstByLessonIdAndMaterialIdAndMaterialBlockIdIsNullAndTypeOrderByCreatedAtAsc(
        lessonId: UUID,
        materialId: UUID,
        type: String,
    ): AssignmentEntity?

    fun findByTeacherUserIdAndTypeAndStatusNotOrderByUpdatedAtDesc(
        teacherUserId: UUID,
        type: String,
        status: String,
    ): List<AssignmentEntity>

    fun findByTypeAndStatusNotOrderByUpdatedAtDesc(
        type: String,
        status: String,
    ): List<AssignmentEntity>

    fun findByTypeAndStatusAndCreatedAtGreaterThanEqual(
        type: String,
        status: String,
        createdAt: Instant,
    ): List<AssignmentEntity>

    fun findByIdAndTypeAndStatusNot(
        id: UUID,
        type: String,
        status: String,
    ): AssignmentEntity?

    fun findByMaterialIdAndTypeAndStatusNot(
        materialId: UUID,
        type: String,
        status: String,
    ): List<AssignmentEntity>

    fun findFirstBySourceLessonIdAndTypeAndStatusNotOrderByCreatedAtAsc(
        sourceLessonId: UUID,
        type: String,
        status: String,
    ): AssignmentEntity?
}

interface AssignmentRecipientRepo : JpaRepository<AssignmentRecipientEntity, UUID> {
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select r from AssignmentRecipientEntity r where r.assignmentId = :assignmentId and r.studentUserId = :studentUserId")
    fun lockByAssignmentIdAndStudentUserId(assignmentId: UUID, studentUserId: UUID): AssignmentRecipientEntity?

    fun findByAssignmentIdOrderByCreatedAtAsc(assignmentId: UUID): List<AssignmentRecipientEntity>

    fun findByAssignmentIdAndStudentUserId(assignmentId: UUID, studentUserId: UUID): AssignmentRecipientEntity?

    fun findByStudentUserIdAndArchivedAtIsNullOrderByUpdatedAtDesc(studentUserId: UUID): List<AssignmentRecipientEntity>

    fun countByAssignmentIdAndStudentUserId(assignmentId: UUID, studentUserId: UUID): Long

    fun countByAssignmentId(assignmentId: UUID): Long

    fun findByAssignmentIdIn(assignmentIds: Collection<UUID>): List<AssignmentRecipientEntity>

    fun findByStudentUserId(studentUserId: UUID): List<AssignmentRecipientEntity>

    @Query(
        """
        select r from AssignmentRecipientEntity r
          join AssignmentEntity a on a.id = r.assignmentId
         where r.reviewState = :reviewState
           and r.archivedAt is null
           and a.type = :type
           and a.status = :status
        """,
    )
    fun findByReviewState(reviewState: String, type: String, status: String): List<AssignmentRecipientEntity>

    @Query(
        """
        select count(ar)
          from AssignmentRecipientEntity ar
          join AssignmentEntity a on a.id = ar.assignmentId
         where ar.studentUserId = :studentUserId
           and ar.archivedAt is null
           and a.materialId = :materialId
           and a.type = :type
           and a.status <> :archivedStatus
        """,
    )
    fun countActiveMaterialRecipients(
        materialId: UUID,
        studentUserId: UUID,
        type: String,
        archivedStatus: String,
    ): Long
}

interface AssignmentIntegrationOutboxRepo : JpaRepository<AssignmentIntegrationOutboxEntity, UUID> {
    fun findByAssignmentIdAndEventType(assignmentId: UUID, eventType: String): AssignmentIntegrationOutboxEntity?

    fun findTop50ByStatusAndNextAttemptAtLessThanEqualOrderByCreatedAtAsc(
        status: String,
        nextAttemptAt: Instant,
    ): List<AssignmentIntegrationOutboxEntity>
}

interface SubmissionRepo : JpaRepository<SubmissionEntity, UUID> {
    @Query(
        """
        select new com.playsay.gateway.repo.HomeworkSubmissionBrief(
            s.id, s.assignmentId, s.studentUserId, s.submittedAt, s.effortState, s.updatedAt
        )
          from SubmissionEntity s
         where s.assignmentId in :assignmentIds
         order by s.updatedAt desc
        """,
    )
    fun findHomeworkBriefs(assignmentIds: Collection<UUID>): List<HomeworkSubmissionBrief>

    fun findFirstByAssignmentIdAndLessonIdAndStudentUserIdOrderByUpdatedAtDesc(
        assignmentId: UUID,
        lessonId: UUID,
        studentUserId: UUID,
    ): SubmissionEntity?

    fun findFirstByAssignmentIdAndStudentUserIdOrderByUpdatedAtDesc(
        assignmentId: UUID,
        studentUserId: UUID,
    ): SubmissionEntity?

    @Query(
        """
        select new com.playsay.gateway.repo.MaterialSubmissionRow(
            s.id,
            s.assignmentId,
            s.lessonId,
            a.materialId,
            s.studentUserId,
            student.keycloakSubject,
            coalesce(student.displayName, student.name, student.username, student.keycloakSubject),
            s.content,
            s.score,
            s.errorsCount,
            s.submittedAt,
            s.createdAt,
            s.updatedAt
        )
          from SubmissionEntity s
          join AssignmentEntity a on a.id = s.assignmentId
          join AppUserEntity student on student.id = s.studentUserId
         where s.assignmentId = :assignmentId
           and s.lessonId = :lessonId
         order by s.updatedAt desc
        """,
    )
    fun findMaterialSubmissionRows(assignmentId: UUID, lessonId: UUID): List<MaterialSubmissionRow>

    @Query(
        """
        select new com.playsay.gateway.repo.MaterialSubmissionRow(
            s.id,
            s.assignmentId,
            s.lessonId,
            a.materialId,
            s.studentUserId,
            student.keycloakSubject,
            coalesce(student.displayName, student.name, student.username, student.keycloakSubject),
            s.content,
            s.score,
            s.errorsCount,
            s.submittedAt,
            s.createdAt,
            s.updatedAt
        )
          from SubmissionEntity s
          join AssignmentEntity a on a.id = s.assignmentId
          join AppUserEntity student on student.id = s.studentUserId
         where s.assignmentId = :assignmentId
           and s.lessonId = :lessonId
           and s.studentUserId = :studentUserId
         order by s.updatedAt desc
        """,
    )
    fun findMaterialSubmissionRowsByStudent(
        assignmentId: UUID,
        lessonId: UUID,
        studentUserId: UUID,
    ): List<MaterialSubmissionRow>

    @Query(
        """
        select new com.playsay.gateway.repo.MaterialSubmissionRow(
            s.id,
            s.assignmentId,
            s.lessonId,
            a.materialId,
            s.studentUserId,
            student.keycloakSubject,
            coalesce(student.displayName, student.name, student.username, student.keycloakSubject),
            s.content,
            s.score,
            s.errorsCount,
            s.submittedAt,
            s.createdAt,
            s.updatedAt
        )
          from SubmissionEntity s
          join AssignmentEntity a on a.id = s.assignmentId
          join AppUserEntity student on student.id = s.studentUserId
         where s.assignmentId = :assignmentId
         order by s.studentUserId, s.updatedAt desc
        """,
    )
    fun findSubmissionRowsByAssignmentId(assignmentId: UUID): List<MaterialSubmissionRow>

    @Query(
        """
        select new com.playsay.gateway.repo.MaterialSubmissionRow(
            s.id,
            s.assignmentId,
            s.lessonId,
            a.materialId,
            s.studentUserId,
            student.keycloakSubject,
            coalesce(student.displayName, student.name, student.username, student.keycloakSubject),
            s.content,
            s.score,
            s.errorsCount,
            s.submittedAt,
            s.createdAt,
            s.updatedAt
        )
          from SubmissionEntity s
          join AssignmentEntity a on a.id = s.assignmentId
          join AppUserEntity student on student.id = s.studentUserId
         where s.assignmentId = :assignmentId
           and s.studentUserId = :studentUserId
         order by s.updatedAt desc
        """,
    )
    fun findSubmissionRowsByAssignmentIdAndStudentUserId(
        assignmentId: UUID,
        studentUserId: UUID,
    ): List<MaterialSubmissionRow>

    @Query(
        """
        select new com.playsay.gateway.repo.MaterialSubmissionRow(
            s.id,
            s.assignmentId,
            s.lessonId,
            a.materialId,
            s.studentUserId,
            student.keycloakSubject,
            coalesce(student.displayName, student.name, student.username, student.keycloakSubject),
            s.content,
            s.score,
            s.errorsCount,
            s.submittedAt,
            s.createdAt,
            s.updatedAt
        )
          from SubmissionEntity s
          join AssignmentEntity a on a.id = s.assignmentId
          join AppUserEntity student on student.id = s.studentUserId
         where s.id = :submissionId
        """,
    )
    fun findMaterialSubmissionRowById(submissionId: UUID): MaterialSubmissionRow?
}
