package com.playsay.gateway.service.mcp

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.dto.ScheduledLessonRecurrenceRequest
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.service.ScheduleSlot
import java.time.*
import java.time.temporal.ChronoUnit
import java.util.UUID

internal fun JsonNode.scheduleId(key: String): UUID {
    val value = path(key).asText()
    return runCatching { UUID.fromString(value) }.getOrNull()?.takeIf { it.toString().equals(value, true) }
        ?: problem("CLARIFY_SELECTION", key)
}

internal fun JsonNode.only(vararg names: String) {
    if (!isObject || fieldNames().asSequence().any { it !in names }) problem("UNKNOWN_FIELD")
}

internal class ScheduleInput(val args: JsonNode, clock: Clock) {
    val zone = args.path("zone").asText().takeIf { it in ZoneId.getAvailableZoneIds() }?.let(ZoneId::of)
        ?: problem("INVALID_FIELD", "zone")
    private val now = clock.instant().truncatedTo(ChronoUnit.MINUTES)
    val action = args.path("action").asText("")
    val range = if (args.has("from") || args.has("until")) {
        val start = local(args, "from")
        val end = local(args, "until")
        if (start >= end || end > start.plus(367, ChronoUnit.DAYS)) problem("INVALID_FIELD", "until")
        ScheduleSlot(start, end)
    } else null

    private fun local(node: JsonNode, key: String): Instant {
        val time = runCatching { LocalDateTime.parse(node.path(key).asText()) }.getOrNull()
            ?: problem("INVALID_FIELD", key)
        if (time.second != 0 || time.nano != 0 || time.year !in 1970..9998) problem("INVALID_FIELD", key)
        val offset = zone.rules.getValidOffsets(time).singleOrNull() ?: problem("CLARIFY_LOCAL_TIME", key)
        return time.toInstant(offset).also { if (it < now) problem("PAST_TIME", key) }
    }

    fun duration(node: JsonNode): Duration {
        val minutes = node.path("minutes")
        if (!minutes.isIntegralNumber || !minutes.canConvertToInt() || minutes.intValue() !in 10..180) {
            problem("INVALID_FIELD", "minutes")
        }
        return Duration.ofMinutes(minutes.longValue())
    }

    fun slot(node: JsonNode): ScheduleSlot {
        val start = local(node, "start")
        return ScheduleSlot(start, start.plus(duration(node)))
    }

    fun students(): List<UUID> {
        val ids = args.path("participants").map { it.only("studentId"); it.scheduleId("studentId") }
        if (ids.isEmpty() || ids.distinct().size != ids.size) problem("CLARIFY_SELECTION", "participants")
        return ids
    }

    fun recurrence(): ScheduledLessonRecurrenceRequest? {
        val value = args.get("recurrence") ?: return null
        value.only("mode", "count", "weekdays", "weekdayTimes")
        val weekdays = value.path("weekdays")
        val times = value.path("weekdayTimes")
        val count = value.path("count")
        if (!weekdays.isArray || weekdays.size() !in 1..7 || !weekdays.all { it.isTextual } ||
            !count.isIntegralNumber || !count.canConvertToInt()) problem("INVALID_FIELD", "recurrence")
        val days = weekdays.map { it.asText() }
        val mode = value.path("mode").asText()
        if (days.distinct().size != days.size || days.any { it !in DayOfWeek.entries.map { day -> day.name } } ||
            !validTimes(mode, days, times)) problem("INVALID_FIELD", "recurrence")
        return ScheduledLessonRecurrenceRequest(mode, count.intValue(), days,
            times.properties().associate { it.key to it.value.asText() }, zone.id)
    }

    private fun validTimes(mode: String, days: List<String>, times: JsonNode): Boolean = when (mode) {
        "WEEKLY_COUNT" -> times.isMissingNode
        "WEEKLY_BY_WEEK" -> times.isObject && times.fieldNames().asSequence().toSet() == days.toSet() &&
            times.all { it.asText().matches(Regex("[0-9]{2}:[0-9]{2}")) }
        else -> false
    }

    fun display(slot: ScheduleSlot) = mapOf(
        "start" to slot.start.atZone(zone).toOffsetDateTime().toString(),
        "end" to slot.end.atZone(zone).toOffsetDateTime().toString(),
    )
}
