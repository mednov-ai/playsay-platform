package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.mcp.dto.McpLesson
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpClassroom
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
internal class McpContext(
    private val classroom: McpClassroom,
    private val mapper:ObjectMapper,
    @param:Value("\${playsay.user-data.vocabulary-base-url:http://vocabulary-service.playsay-dev.svc.cluster.local}") private val vocabulary:String,
    @param:Value("\${playsay.user-data.service-token:}") private val key:String,
) {
    private val http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build()

    fun learner(owner: UUID, id: UUID) = classroom.requireLearner(owner, id)

    fun lesson(owner: UUID, id: UUID, all: Boolean = false) = classroom.requireLesson(owner, id, all)

    private fun details(owner: UUID, lesson: McpLesson): Map<String, Any?> = mapOf(
        "lessonId" to lesson.id, "start" to lesson.start, "end" to lesson.end, "status" to lesson.status,
        "mode" to lesson.mode, "assignment" to (lesson.materialId?.toString() ?: "NONE"), "topics" to lesson.topics,
        "participants" to lesson.participants.mapIndexed { i, p ->
            mapOf(
                "alias" to "L${i + 1}", "studentId" to p.studentId,
                "assignment" to (p.materialId?.toString() ?: "NONE"), "homework" to counts(owner, p.studentId, lesson.id),
            )
        },
    )

    @Transactional(readOnly=true)
    fun daily(owner:UUID,a:JsonNode):Any {
        val date=runCatching { LocalDate.parse(a.text("date")) }.getOrNull() ?: problem("INVALID_FIELD","date")
        val zone=runCatching { ZoneId.of(a.text("zone")) }.getOrNull() ?: problem("INVALID_FIELD","zone")
        return classroom.daily(owner, date, zone).map { details(owner, it) }
    }
    @Transactional(readOnly=true)
    fun details(owner:UUID,id:UUID)=details(owner, classroom.details(owner, id))

    fun counts(owner:UUID,id:UUID,lesson:UUID?=null):Any {
        val rows = classroom.counters(owner, id, lesson)
        return mapOf("hasEvidence" to rows.isNotEmpty(),"byState" to rows)
    }

    fun difficult(owner:UUID,id:UUID):Any {
        val subject = classroom.vocabularySubject(owner, id)
        if(key.isBlank()) problem("VOCABULARY_UNAVAILABLE")
        val result=runCatching {
            val request=HttpRequest.newBuilder(URI.create(vocabulary.trimEnd('/')+"/internal/vocabulary/mcp/difficult"))
                .timeout(Duration.ofSeconds(5)).header("Content-Type","application/json").header("X-PlaySay-Service-Token",key)
                .POST(HttpRequest.BodyPublishers.ofByteArray(mapper.writeValueAsBytes(mapOf("subject" to subject)))).build()
            val response=http.send(request,HttpResponse.BodyHandlers.ofByteArray())
            check(response.statusCode()==200)
            mapper.readTree(response.body()).also { words ->
                check(words.isArray && words.size() <= 30 && words.all { it.isTextual && it.textValue().length in 1..60 })
            }
        }.getOrNull() ?: problem("VOCABULARY_UNAVAILABLE")
        if (classroom.vocabularySubject(owner, id) != subject) problem("NOT_FOUND")
        return mapOf("words" to result)
    }
}
