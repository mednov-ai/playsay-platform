package com.playsay.gateway.service.homework

import com.playsay.gateway.dto.HomeworkAttemptSessionResponse
import com.playsay.gateway.dto.HomeworkAttemptSignalRequest
import com.playsay.gateway.dto.HomeworkAttemptSignalResponse
import com.playsay.gateway.dto.HomeworkReviewCountResponse
import com.playsay.gateway.dto.HomeworkReviewQueueItemResponse
import com.playsay.gateway.dto.HomeworkReviewRequest
import com.playsay.gateway.dto.HomeworkStudentProgressDetailResponse
import com.playsay.gateway.dto.HomeworkStudentProgressResponse
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.service.AssignmentAccessPolicy
import com.playsay.gateway.service.UserProfileStore
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.requireSubject
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

/** Entry point for attempt evidence, teacher review and progress: resolves the caller and owns the transaction. */
@Component
class HomeworkStore(
    private val userProfileStore: UserProfileStore,
    private val attemptService: HomeworkAttemptService,
    private val submissionService: HomeworkSubmissionService,
    private val reviewQueueService: HomeworkReviewQueueService,
    private val progressService: HomeworkProgressService,
    private val accessPolicy: AssignmentAccessPolicy,
) {
    @Transactional
    fun openAttempt(authentication: JwtAuthenticationToken, assignmentId: UUID): HomeworkAttemptSessionResponse =
        attemptService.open(assignmentId, userProfileStore.currentUserId(authentication))

    @Transactional
    fun signalAttempt(
        authentication: JwtAuthenticationToken,
        assignmentId: UUID,
        sessionId: UUID,
        request: HomeworkAttemptSignalRequest,
    ): HomeworkAttemptSignalResponse =
        attemptService.signal(assignmentId, userProfileStore.currentUserId(authentication), sessionId, request)

    @Transactional
    fun review(
        authentication: JwtAuthenticationToken,
        assignmentId: UUID,
        studentSubject: String,
        request: HomeworkReviewRequest,
    ) {
        authentication.requireTeacherOrAdmin()
        accessPolicy.requireManagedHomeworkRecipient(authentication, assignmentId, studentSubject)
        submissionService.review(assignmentId, studentSubject, authentication.token.requireSubject(), request)
    }

    @Transactional(readOnly = true)
    fun reviewQueue(authentication: JwtAuthenticationToken): List<HomeworkReviewQueueItemResponse> {
        authentication.requireTeacherOrAdmin()
        return reviewQueueService.queue(userProfileStore.currentUserId(authentication), authentication.isAdmin())
    }

    @Transactional(readOnly = true)
    fun reviewCount(authentication: JwtAuthenticationToken): HomeworkReviewCountResponse {
        authentication.requireTeacherOrAdmin()
        return HomeworkReviewCountResponse(
            reviewQueueService.count(userProfileStore.currentUserId(authentication), authentication.isAdmin()),
        )
    }

    @Transactional(readOnly = true)
    fun progressStudents(authentication: JwtAuthenticationToken): List<HomeworkStudentProgressResponse> {
        authentication.requireTeacherOrAdmin()
        return progressService.students(userProfileStore.currentUserId(authentication), authentication.isAdmin())
    }

    @Transactional(readOnly = true)
    fun progressStudent(
        authentication: JwtAuthenticationToken,
        studentSubject: String,
    ): HomeworkStudentProgressDetailResponse {
        authentication.requireTeacherOrAdmin()
        return progressService.student(
            userProfileStore.currentUserId(authentication),
            authentication.isAdmin(),
            studentSubject,
        )
    }
}

private fun JwtAuthenticationToken.isAdmin(): Boolean =
    authorities.any { authority -> authority.authority == MetaData.Authorities.ADMIN }

private fun JwtAuthenticationToken.requireTeacherOrAdmin() {
    val allowed = authorities.any { authority ->
        authority.authority == MetaData.Authorities.TEACHER || authority.authority == MetaData.Authorities.ADMIN
    }
    if (!allowed) {
        throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.TEACHER_OR_ADMIN_ROLE_REQUIRED)
    }
}
