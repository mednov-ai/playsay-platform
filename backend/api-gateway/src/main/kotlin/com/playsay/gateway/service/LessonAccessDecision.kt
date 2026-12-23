package com.playsay.gateway.service

import com.playsay.gateway.entity.LessonGuestSeatEntity
import com.playsay.gateway.repo.LessonAdmissionRepo
import com.playsay.gateway.repo.LessonGuestSeatRepo
import com.playsay.gateway.repo.LessonParticipantRow
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.repo.schedule.LessonParticipantRepo
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.guestLessonId
import com.playsay.gateway.utils.isLessonGuest
import com.playsay.gateway.utils.requireSubject
import java.util.UUID
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

enum class LessonParticipation { MANAGER, STUDENT, GUEST }

/**
 * The single source of truth for "may this actor take part in this lesson".
 *
 * Every lesson-scoped path (schedule entry, shared link, guest link, reconnect, REST, WebSocket,
 * LiveKit, collaboration, materials, annotations, whiteboards, games and translation) asks this
 * component instead of combining roster queries and kick checks locally. Window and status rules that
 * differ per operation stay with the operation; membership, guest seat and kick state live only here.
 */
@Service
class LessonAccessDecision(
    private val lessonRepo: LessonRepo,
    private val participantRepo: LessonParticipantRepo,
    private val admissionRepo: LessonAdmissionRepo,
    private val guestSeatRepo: LessonGuestSeatRepo,
    private val authorizationService: ScheduledLessonAuthorizationService,
) {
    @Transactional(readOnly = true)
    fun participation(authentication: JwtAuthenticationToken, lessonId: UUID): LessonParticipation? {
        val subject = authentication.token.requireSubject()
        if (authentication.isLessonGuest()) {
            return LessonParticipation.GUEST.takeIf {
                authentication.guestLessonId() == lessonId && admittedGuestSeat(lessonId, subject) != null
            }
        }
        if (authorizationService.canManageLesson(authentication, lessonId)) return LessonParticipation.MANAGER
        return LessonParticipation.STUDENT.takeIf { isRosterStudent(lessonId, subject) && !isKicked(lessonId, subject) }
    }

    /** Kick state for a caller; lesson managers are never fenced by a student admission record. */
    @Transactional(readOnly = true)
    fun isKicked(lessonId: UUID, authentication: JwtAuthenticationToken): Boolean {
        val subject = authentication.token.requireSubject()
        if (authentication.isLessonGuest()) {
            return authentication.guestLessonId() != lessonId || admittedGuestSeat(lessonId, subject) == null
        }
        val manager = authentication.authorities.any {
            it.authority == MetaData.Authorities.TEACHER || it.authority == MetaData.Authorities.ADMIN
        }
        return !manager && isKicked(lessonId, subject)
    }

    /** Kick state for a subject presented by an internal service; a guest without an admitted seat is fenced. */
    @Transactional(readOnly = true)
    fun isKicked(lessonId: UUID, subject: String): Boolean {
        val seat = guestSeatRepo.findFirstByGuestSubject(subject)
        if (seat != null) return seat.lessonId != lessonId || !seat.isActiveFor(lessonId)
        return admissionRepo.findByLessonIdAndSubject(lessonId, subject)?.status == LessonAdmissionStatus.KICKED.name
    }

    /** Roster membership of a student or admitted guest, ignoring kick state. */
    @Transactional(readOnly = true)
    fun isParticipant(lessonId: UUID, subject: String): Boolean =
        isRosterStudent(lessonId, subject) || admittedGuestSeat(lessonId, subject) != null

    @Transactional(readOnly = true)
    fun admittedGuestSeat(lessonId: UUID, subject: String): LessonGuestSeatEntity? =
        guestSeatRepo.findFirstByGuestSubject(subject)?.takeIf { seat -> seat.isActiveFor(lessonId) }

    /**
     * The one student a translated individual lesson is held with. Rows of kicked or released guests do
     * not count; while a guest is admitted there is no such student, because speech would reach a third person.
     */
    @Transactional(readOnly = true)
    fun soleRosterStudent(lessonId: UUID): LessonParticipantRow? {
        if (guestSeatRepo.findByLessonIdOrderBySeatNoAsc(lessonId).any { seat -> seat.isActiveFor(lessonId) }) return null
        return participantRepo.findRosterRowsByLessonIds(listOf(lessonId)).singleOrNull()
    }

    private fun LessonGuestSeatEntity.isActiveFor(lessonId: UUID): Boolean =
        this.lessonId == lessonId &&
            state == LessonGuestSeatStates.ADMITTED &&
            lessonRepo.findById(lessonId).orElse(null)?.guestEntryOpen() == true

    private fun isRosterStudent(lessonId: UUID, subject: String): Boolean =
        guestSeatRepo.findFirstByGuestSubject(subject) == null &&
            participantRepo.countByLessonIdAndStudentSubject(lessonId, subject) > 0
}

object LessonGuestSeatStates {
    const val ADMITTED = "ADMITTED"
    const val KICKED = "KICKED"
    const val RELEASED = "RELEASED"
}
