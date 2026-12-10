package com.playsay.gateway.service

import com.playsay.gateway.dto.ScheduledLessonResponse
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.realtime.LessonChangedEvent
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.utils.MetaData
import java.time.Clock
import java.time.Instant
import java.util.UUID
import org.springframework.context.ApplicationEventPublisher
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
class ScheduledLessonLifecycleService(
    private val lessonRepo: LessonRepo,
    private val lessonReminderService: LessonReminderService,
    private val scheduledLessonStore: ScheduledLessonStore,
    private val authorizationService: ScheduledLessonAuthorizationService,
    private val eventPublisher: ApplicationEventPublisher,
    private val catalogPresentations: CatalogPresentationService,
    private val clock: Clock = Clock.systemUTC(),
    private val gameAvailability: com.playsay.gateway.service.game.GameLibraryAvailabilityService? = null,
) {
    @Transactional
    fun start(authentication: JwtAuthenticationToken, lessonId: UUID): ScheduledLessonResponse {
        authentication.requireLessonManager()
        gameAvailability?.requireLessonAdmission()
        val lesson = lessonRepo.lockById(lessonId)
            ?: throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        if (!authorizationService.canManageLesson(authentication, lessonId)) {
            throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
        }

        if (lesson.status in closedLessonStatuses || lessonRepo.hasDeletingParticipant(lessonId)) {
            throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.SCHEDULED_LESSON_CANNOT_START)
        }

        val now = clock.instant()
        if (!isLessonInsideAccessWindow(lesson.status, lesson.scheduledStart, lesson.scheduledEnd, now, closedLessonStatuses, lesson.accessExtensionSeconds)) {
            throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.SCHEDULED_LESSON_OUTSIDE_ACCESS_WINDOW)
        }

        if (lesson.status != MetaData.LessonStatuses.IN_PROGRESS) {
            lesson.accessRevision = Math.incrementExact(lesson.accessRevision)
            lesson.status = MetaData.LessonStatuses.IN_PROGRESS
            lesson.actualStart = lesson.actualStart ?: now
            lesson.updatedAt = now
            lessonRepo.saveAndFlush(lesson)
            lessonReminderService.cancelPendingStartReminders(lessonId)
            catalogPresentations.recordStart(authentication, lesson, now)
        }

        return scheduledLessonStore.get(authentication, lessonId).also { started ->
            eventPublisher.publishEvent(LessonChangedEvent(started))
        }
    }
}

private fun JwtAuthenticationToken.requireLessonManager() {
    val canManage = authorities.any { authority ->
        authority.authority == MetaData.Authorities.TEACHER || authority.authority == MetaData.Authorities.ADMIN
    }
    if (!canManage) {
        throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.TEACHER_OR_ADMIN_ROLE_REQUIRED)
    }
}

private val closedLessonStatuses = setOf(MetaData.LessonStatuses.COMPLETED, MetaData.LessonStatuses.CANCELLED)
