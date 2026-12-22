package com.playsay.gateway.service.homework

import com.playsay.gateway.repo.AssignmentRecipientRepo
import com.playsay.gateway.repo.HomeworkAttemptGameTimeRepo
import com.playsay.gateway.repo.HomeworkAttemptSessionRepo
import com.playsay.gateway.repo.HomeworkScreeningJobRepo
import java.util.UUID
import org.springframework.stereotype.Component

/** Removes a deleted learner's attempt evidence and automatic check results. */
@Component
class HomeworkEvidenceCleanup(
    private val sessionRepo: HomeworkAttemptSessionRepo,
    private val gameTimeRepo: HomeworkAttemptGameTimeRepo,
    private val screeningJobRepo: HomeworkScreeningJobRepo,
    private val recipientRepo: AssignmentRecipientRepo,
) {
    fun purge(studentUserId: UUID) {
        sessionRepo.deleteByStudentUserId(studentUserId)
        gameTimeRepo.deleteByStudentUserId(studentUserId)
        screeningJobRepo.deleteByStudentUserId(studentUserId)
        recipientRepo.findByStudentUserId(studentUserId).forEach { recipient ->
            recipient.firstOpenedAt = null
            recipient.lastActiveAt = null
            recipient.attemptSessionCount = 0
            recipient.attemptActiveSeconds = 0
            recipient.attemptActionCount = 0
        }
    }
}
