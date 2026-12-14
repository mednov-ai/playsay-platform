package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.playsay.gateway.mcp.dto.McpTeacher
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpSchedule
import java.time.Clock
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

private const val PREVIEW_SECONDS = 900L
const val SCHEDULE_READ = "schedule:read"
internal val scheduleWrites = mapOf(
    "schedule_lessons" to "create", "reschedule_lessons" to "reschedule", "cancel_lessons" to "cancel",
)

@Service
internal class McpScheduleTools(
    private val calendar: McpSchedule,
    private val store: McpStore,
    private val access: McpAccess,
    private val clock: Clock,
) {
    // Keep consumed previews for authorization of idempotent retries.
    @Scheduled(initialDelay = 1800000, fixedDelay = 1800000)
    fun expireUnused() {
        store.repository.expireUnusedPreviews(clock.instant().minusSeconds(PREVIEW_SECONDS))
    }

    @Transactional
    fun execute(actor: McpTeacher, name: String, args: JsonNode, verify: () -> McpTeacher): Any {
        val token = actor.identity
        val owner = actor.owner
        val read = SCHEDULE_READ in token.scopes
        if (name == "find_available_slots") return calendar.find(owner, args)
        if (name == "preview_schedule_change") {
            val action = args.text("action")
            if (action !in scheduleWrites.values) problem("INVALID_FIELD", "action")
            if ("schedule:$action" !in token.scopes) access.deny()
            val changes = calendar.preview(owner, args, read)
            val id = store.insert(owner, "schedule", mapOf(
                "connection" to token.id, "binding" to token.binding, "request" to args,
                "changes" to changes, "expires" to clock.instant().plusSeconds(PREVIEW_SECONDS).toEpochMilli(),
            ))
            return mapOf("previewId" to id, "action" to action, "zone" to args.text("zone"), "changes" to changes)
        }

        if (!args.path("confirmed").asBoolean()) problem("CONFIRMATION_REQUIRED")
        val entry = store.read(owner, args.uuid("previewId"), "schedule", lock = true)
        val body = entry.body
        val request = body.path("request")
        if (body.uuid("connection") != token.id || body.text("binding") != token.binding ||
            request.text("action") != scheduleWrites[name]) problem("PREVIEW_MISMATCH")
        val changes = body.path("changes")
        // Acquire the full ordered roster before the command ledger locks the owner.
        calendar.lockAndAuthorize(owner, changes)
        if (verify() != actor) access.deny()
        return store.write(actor, name, args, { if (verify() != actor) access.deny() }) {
            if (body.has("used") || clock.millis() >= body.path("expires").asLong()) problem("PREVIEW_STALE")
            val ids = calendar.commit(owner, request, changes, read)
            body.put("used", true)
            store.update(owner, entry)
            mapOf("lessonIds" to ids, "action" to request.text("action"), "changes" to changes)
        }
    }
}
