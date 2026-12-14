package com.playsay.gateway.service

import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.schedule.LessonParticipantRepo
import com.playsay.gateway.repo.schedule.LessonRepo
import com.playsay.gateway.utils.MetaData
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service

internal data class ScheduleSlot(val start: Instant, val end: Instant) {
    fun overlaps(other: ScheduleSlot) = start < other.end && other.start < end
}

@Service
class ScheduleAvailability(
    private val users: AppUserRepo,
    private val lessons: LessonRepo,
    private val participants: LessonParticipantRepo,
) {
    // All writers acquire the same ordered user rows, even when the calendar is empty.
    internal fun lock(ids: Set<UUID>) {
        if (users.lockByIdIn(ids).size != ids.size) conflict()
    }

    internal fun lockLesson(id: UUID, additions: Collection<UUID> = emptyList()): LessonEntity {
        val teacher = lessons.scheduleTeacher(id) ?: missing()
        val before = roster(id)
        lock(before + teacher + additions)
        val lesson = lessons.lockById(id) ?: missing()
        if (lesson.teacherUserId != teacher || before != roster(id)) conflict()
        return lesson
    }

    internal fun roster(id: UUID) = participants.scheduleStudents(id).toSet()

    internal fun busy(ids: Set<UUID>, range: ScheduleSlot, replacing: Set<UUID> = emptySet()) =
        lessons.scheduleOverlaps(ids, range.start, range.end)
            .filterNot { it.id in replacing }
            .map { ScheduleSlot(requireNotNull(it.scheduledStart), requireNotNull(it.scheduledEnd)) }

    internal fun conflicts(slots: List<ScheduleSlot>, busy: List<ScheduleSlot>) =
        slots.filterIndexed { i, slot ->
            busy.any(slot::overlaps) || slots.indices.any { j -> i != j && slot.overlaps(slots[j]) }
        }

    internal fun check(ids: Set<UUID>, occurrences: List<ScheduledLessonOccurrence>, replacing: Set<UUID> = emptySet()) {
        val slots = occurrences.mapNotNull { ScheduleSlot(it.scheduledStart ?: return@mapNotNull null, it.scheduledEnd ?: return@mapNotNull null) }
        if (slots.isEmpty()) return
        val range = ScheduleSlot(slots.minOf { it.start }, slots.maxOf { it.end })
        if (conflicts(slots, busy(ids, range, replacing)).isNotEmpty()) conflict()
    }

    internal fun openings(range: ScheduleSlot, duration: Duration, busy: List<ScheduleSlot>): List<ScheduleSlot> {
        val result = mutableListOf<ScheduleSlot>()
        var cursor = range.start
        for (next in busy.sortedBy { it.start } + ScheduleSlot(range.end, range.end)) {
            val end = cursor.plus(duration)
            if (end <= minOf(next.start, range.end)) result += ScheduleSlot(cursor, end)
            val minute = next.end.truncatedTo(java.time.temporal.ChronoUnit.MINUTES)
            cursor = maxOf(cursor, if (minute < next.end) minute.plusSeconds(60) else minute)
            if (cursor >= range.end) break
        }
        return result
    }

    private fun conflict(): Nothing =
        throw ProjectResponseException.localized(HttpStatus.CONFLICT, MetaData.ErrorCodes.SCHEDULE_CONFLICT)

    private fun missing(): Nothing =
        throw ProjectResponseException.localized(HttpStatus.NOT_FOUND, MetaData.ErrorCodes.SCHEDULED_LESSON_NOT_FOUND)
}
