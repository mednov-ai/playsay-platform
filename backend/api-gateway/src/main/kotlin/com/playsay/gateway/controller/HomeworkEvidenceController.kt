package com.playsay.gateway.controller

import com.playsay.gateway.dto.HomeworkAttemptSessionResponse
import com.playsay.gateway.dto.HomeworkAttemptSignalRequest
import com.playsay.gateway.dto.HomeworkAttemptSignalResponse
import com.playsay.gateway.dto.HomeworkReviewCountResponse
import com.playsay.gateway.dto.HomeworkReviewQueueItemResponse
import com.playsay.gateway.dto.HomeworkReviewRequest
import com.playsay.gateway.dto.HomeworkStudentProgressDetailResponse
import com.playsay.gateway.dto.HomeworkStudentProgressResponse
import com.playsay.gateway.dto.TeacherAssignmentDetailResponse
import com.playsay.gateway.service.assignment.AssignmentStore
import com.playsay.gateway.service.homework.HomeworkStore
import io.swagger.v3.oas.annotations.Operation
import io.swagger.v3.oas.annotations.security.SecurityRequirement
import io.swagger.v3.oas.annotations.tags.Tag
import jakarta.validation.Valid
import java.util.UUID
import org.springframework.http.MediaType
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PatchMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController

@RestController
@Tag(name = "Assignments")
class HomeworkEvidenceController(
    private val store: HomeworkStore,
    private val assignmentStore: AssignmentStore,
) {
    @PostMapping("/me/assignments/{assignmentId}/attempt-sessions", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(
        operationId = "openMyHomeworkAttempt",
        summary = "Record that I opened my homework",
        description = "Starts an attempt session for the current student's material homework. The server measures active time itself from later activity signals.",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun openMyHomeworkAttempt(
        authentication: JwtAuthenticationToken,
        @PathVariable assignmentId: UUID,
    ): HomeworkAttemptSessionResponse = store.openAttempt(authentication, assignmentId)

    @PostMapping(
        "/me/assignments/{assignmentId}/attempt-sessions/{sessionId}/signals",
        consumes = [MediaType.APPLICATION_JSON_VALUE],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    @Operation(
        operationId = "signalMyHomeworkAttempt",
        summary = "Signal that I am actively working on my homework",
        description = "Sent while the page is visible and the student is active. The server credits at most the real time since the previous signal; a client-supplied duration is never accepted.",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun signalMyHomeworkAttempt(
        authentication: JwtAuthenticationToken,
        @PathVariable assignmentId: UUID,
        @PathVariable sessionId: UUID,
        @Valid @RequestBody request: HomeworkAttemptSignalRequest,
    ): HomeworkAttemptSignalResponse = store.signalAttempt(authentication, assignmentId, sessionId, request)

    @PatchMapping(
        "/assignments/{assignmentId}/review/{studentSubject}",
        consumes = [MediaType.APPLICATION_JSON_VALUE],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    @Operation(
        operationId = "reviewHomeworkAssignment",
        summary = "Accept or return submitted material homework",
        description = "Records the teacher's decision for the exact recipient accessible to the assignment owner, an administrator, or the student's primary or actively delegated teacher.",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun reviewHomeworkAssignment(
        authentication: JwtAuthenticationToken,
        @PathVariable assignmentId: UUID,
        @PathVariable studentSubject: String,
        @Valid @RequestBody request: HomeworkReviewRequest,
    ): TeacherAssignmentDetailResponse {
        store.review(authentication, assignmentId, studentSubject, request)
        return assignmentStore.teacherDetail(authentication, assignmentId)
    }

    @GetMapping("/assignments/review-queue", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(
        operationId = "listHomeworkReviewQueue",
        summary = "List submitted homework awaiting my review",
        description = "Returns submitted work of students accessible to the current teacher or administrator, earliest submission first, with attempt evidence and the advisory automatic first check.",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun listHomeworkReviewQueue(authentication: JwtAuthenticationToken): List<HomeworkReviewQueueItemResponse> =
        store.reviewQueue(authentication)

    @GetMapping("/assignments/review-queue/count", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(
        operationId = "getHomeworkReviewCount",
        summary = "Count submitted homework awaiting my review",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun getHomeworkReviewCount(authentication: JwtAuthenticationToken): HomeworkReviewCountResponse =
        store.reviewCount(authentication)

    @GetMapping("/assignments/progress/students", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(
        operationId = "listHomeworkStudentProgress",
        summary = "List homework progress indicators of my students",
        description = "Returns one indicator per accessible student from homework history: older work weighs less and work older than the configured window is not counted.",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun listHomeworkStudentProgress(authentication: JwtAuthenticationToken): List<HomeworkStudentProgressResponse> =
        store.progressStudents(authentication)

    @GetMapping("/assignments/progress/students/{studentSubject}", produces = [MediaType.APPLICATION_JSON_VALUE])
    @Operation(
        operationId = "getHomeworkStudentProgress",
        summary = "Get one student's homework history behind the indicator",
        security = [SecurityRequirement(name = "bearerAuth")],
    )
    fun getHomeworkStudentProgress(
        authentication: JwtAuthenticationToken,
        @PathVariable studentSubject: String,
    ): HomeworkStudentProgressDetailResponse = store.progressStudent(authentication, studentSubject)
}
