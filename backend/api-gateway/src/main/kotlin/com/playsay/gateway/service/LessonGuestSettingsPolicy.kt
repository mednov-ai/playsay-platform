package com.playsay.gateway.service

import com.playsay.gateway.dto.LessonGuestSettingsRequest
import com.playsay.gateway.dto.LessonGuestSettingsResponse
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import org.springframework.http.HttpStatus

/** Guests may ask to join unless the teacher closed guest entry; this is the default for every lesson. */
fun LessonEntity.guestEntryOpen(): Boolean = !guestRequestsClosed

/**
 * The only place that reads or writes the stored guest columns of a lesson.
 *
 * `guest_requests_closed` holds the teacher's explicit refusal. `guest_access_enabled = false` means
 * "no choice made", because lessons created before that column cannot tell a default from a refusal.
 * The older columns are written only in combinations release 01.008.14 accepts, so a rollback keeps
 * every lesson editable: an individual lesson with a student stays `false/false/0` there.
 */
object LessonGuestSettingsPolicy {
    const val MAX_GUESTS = 20
    private val closed = LessonGuestSettingsResponse(enabled = false, autoAdmit = false, maxGuests = 0)

    /** Guest mode in force now. Without an explicit choice a guest is admitted only by the teacher. */
    fun effective(lesson: LessonEntity, rosterSize: Int): LessonGuestSettingsResponse {
        if (!lesson.guestEntryOpen()) return closed
        val autoAdmit = lesson.guestAccessEnabled && lesson.guestAutoAdmit
        if (lesson.type == MetaData.LessonTypes.INDIVIDUAL) {
            return LessonGuestSettingsResponse(enabled = true, autoAdmit = autoAdmit && rosterSize == 0, maxGuests = 1)
        }
        val limit = lesson.guestMaxCount.takeIf { lesson.guestAccessEnabled && it in 1..MAX_GUESTS } ?: MAX_GUESTS
        return LessonGuestSettingsResponse(enabled = true, autoAdmit = autoAdmit, maxGuests = limit)
    }

    fun validate(request: LessonGuestSettingsRequest, lessonType: String, rosterSize: Int): LessonGuestSettingsResponse {
        if (!request.enabled) {
            if (request.autoAdmit) throw invalid()
            return closed
        }
        if (request.maxGuests !in 1..MAX_GUESTS) throw invalid()
        if (lessonType == MetaData.LessonTypes.INDIVIDUAL) {
            if (request.maxGuests != 1) throw invalid()
            // A stranger must never reach a student's individual lesson without the teacher's decision.
            if (request.autoAdmit && rosterSize > 0) throw invalid()
        }
        return LessonGuestSettingsResponse(enabled = true, autoAdmit = request.autoAdmit, maxGuests = request.maxGuests)
    }

    /**
     * Applies requested settings. Without a request the teacher's choice is kept and only fitted to the
     * new lesson type and roster, so an edit never fails because of settings it did not mention.
     */
    fun update(lesson: LessonEntity, request: LessonGuestSettingsRequest?, rosterSize: Int) {
        when {
            request != null -> apply(lesson, validate(request, lesson.type, rosterSize), rosterSize)
            lesson.guestAccessEnabled -> apply(lesson, effective(lesson, rosterSize), rosterSize)
        }
    }

    private fun apply(lesson: LessonEntity, settings: LessonGuestSettingsResponse, rosterSize: Int) {
        val storable = settings.enabled && !(lesson.type == MetaData.LessonTypes.INDIVIDUAL && rosterSize > 0)
        lesson.guestRequestsClosed = !settings.enabled
        lesson.guestAccessEnabled = storable
        lesson.guestAutoAdmit = storable && settings.autoAdmit
        lesson.guestMaxCount = if (storable) settings.maxGuests else 0
    }

    private fun invalid() = ProjectResponseException.localized(HttpStatus.BAD_REQUEST, MetaData.ErrorCodes.LESSON_GUEST_SETTINGS_INVALID)
}
