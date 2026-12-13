package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.playsay.gateway.mcp.dto.McpTeacher
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpGameLibrary
import com.playsay.gateway.mcp.port.McpMaterials
import java.time.Instant
import java.util.UUID
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException

@Service
internal class McpLessons(
    private val context:McpContext, private val store:McpStore, private val mapper:ObjectMapper,
    private val materials: McpMaterials,
    private val games: McpGameLibrary,
    private val worksheet:McpWorksheet,
) {
    fun reauthorize(actor:McpTeacher,name:String,a:JsonNode) {
        val owner=actor.owner
        if(a.has("studentId")) context.learner(owner,a.uuid("studentId"))
        if(a.has("lessonId")) context.lesson(owner,a.uuid("lessonId"),!a.has("studentId"))
        if(a.has("materialId")) materials.material(owner,a.uuid("materialId"))
        if(name in setOf("attach_material","attach_game_to_lesson","fork_game") && a.has("gameId"))
            games.requireNewReference(a.uuid("gameId"),a.uuid("revisionId"))
    }

    fun invoke(actor:McpTeacher,name:String,a:JsonNode):Any {
        val owner=actor.owner
        return when(name) {
            "save_worksheet" -> {
                worksheet.validate(a.path("document"))
                val saved=materials.create(owner,a.text("title"),a.text("level"),a.path("document"),false)
                val version=materials.material(owner,saved).updatedAt
                mapOf("materialId" to saved,"updatedAt" to version,"edit" to "/?mcpWorksheet=$saved")
            }
            "save_homework_draft","save_feedback_draft" -> {
                reauthorize(actor,name,a)
                val id=store.insert(owner,if(name=="save_homework_draft") "homework" else "feedback",
                    a.deepCopy<ObjectNode>().apply { remove("commandId") })
                mapOf("draftId" to id,"preview" to "/?mcpPreview=$id","sent" to false)
            }
            "create_lesson_draft" -> {
                val minutes=minutes(a)
                val id=store.insert(owner,"plan",mapOf("title" to a.text("title"),"minutes" to minutes,"steps" to emptyList<Any>()))
                plan(owner,id)
            }
            "attach_material" -> append(owner,a)
            "get_lesson_preview" -> plan(owner,a.uuid("planId"))
            "attach_game_to_lesson", "assign_lesson_material" -> assign(actor, name, a)
            else -> read(owner, name, a)
        }
    }
    private fun read(owner: UUID, name: String, a: JsonNode): Any =
        when (name) {
            "get_material_schema" -> worksheet.schema()
            "get_teacher_daily_briefing" -> context.daily(owner,a)
            "get_lesson_context" -> context.details(owner,a.uuid("lessonId"))
            "get_student_learning_summary" -> context.counts(owner,a.uuid("studentId"))
            "get_difficult_words" -> context.difficult(owner,a.uuid("studentId"))
            "search_materials" -> search(owner,a)
            else -> problem("UNKNOWN_TOOL")
        }

    private fun assign(actor: McpTeacher, name: String, a: JsonNode): Any {
        val owner = actor.owner
        reauthorize(actor,name,a)
        val existing = a.has("materialId")
        val id = if (existing) a.uuid("materialId") else gameCopy(a, owner)
        val version = if (existing) {
            runCatching { Instant.parse(a.text("updatedAt")) }.getOrNull() ?: problem("VERSION_CONFLICT")
        } else null
        materials.assign(
            owner, a.uuid("lessonId"), a.get("studentId")?.let { a.uuid("studentId") },
            a.text("expectedAssignment"), id, version,
        )
        return mapOf("assigned" to true,"materialId" to id,"lessonId" to a.uuid("lessonId"))
    }

    private fun minutes(a:JsonNode)=a.path("minutes").asInt().takeIf { it in 1..720 } ?: problem("INVALID_FIELD","minutes")

    private fun gameCopy(a:JsonNode,owner:UUID):UUID {
        games.requireWritable()
        val game=games.requireNewReference(a.uuid("gameId"),a.uuid("revisionId"))
        val doc=mapper.createObjectNode().put("schemaVersion",1)
        val page=doc.putArray("pages").addObject().put("id","p-1").put("title",game.title).put("layout","FLOW")
        page.putArray("blocks").addObject().put("id","game-"+a.text("commandId")).put("type","htmlGame").put("title",game.title)
            .put("gameId",game.id.toString()).put("gameRevisionId",game.revisionId.toString()).put("gameTitleSource","HTML")
            .put("gameSyncCompatibility",game.compatibility).put("height",640)
        return materials.create(owner,game.title,game.cefrLevel ?: "A2",doc,true)
    }

    private fun search(owner: UUID, a: JsonNode) = materials.search(
        owner, a.text("query"), a.text("topic"), a.get("level")?.asText(), a.get("type")?.asText(), a.path("page").asInt(),
    )

    private fun append(owner:UUID,a:JsonNode):Any {
        val row=store.read(owner,a.uuid("planId"),"plan",true)
        if(row.version!=a.path("version").asLong()) problem("VERSION_CONFLICT")
        if(row.body.path("steps").size()>=60 || listOf("label","gameId","materialId").count { a.has(it) }!=1 ||
            a.has("gameId")!=a.has("revisionId")) problem("AMBIGUOUS_STEP")
        val step=row.body.withArray("steps").addObject().put("minutes",minutes(a))
        when {
            a.has("gameId") -> {
                val game=games.requireNewReference(a.uuid("gameId"),a.uuid("revisionId"))
                step.put("gameId",game.id.toString()).put("revisionId",game.revisionId.toString())
            }
            a.has("materialId") -> {
                val m=materials.material(owner,a.uuid("materialId"))
                step.put("materialId",m.materialId.toString()).put("updatedAt",m.updatedAt.toString())
            }
            else -> step.put("label",a.text("label"))
        }
        store.update(owner,row)
        return mapOf("planId" to row.id,"version" to row.version+1,"preview" to "/?mcpPreview=${row.id}")
    }

    fun plan(owner:UUID,id:UUID):Any {
        val row=store.read(owner,id,"plan")
        val steps=row.body.path("steps").map { step ->
            try {
                when {
                    step.has("materialId") -> {
                        val m=materials.material(owner,step.uuid("materialId"))
                        if(m.updatedAt.toString()!=step.text("updatedAt")) problem("CHANGED")
                        step.deepCopy<ObjectNode>().put("label",m.title)
                    }
                    step.has("gameId") -> {
                        val game=games.requireNewReference(step.uuid("gameId"),step.uuid("revisionId"))
                        step.deepCopy<ObjectNode>().put("label",game.title)
                    }
                    else -> step
                }
            } catch(_:ToolProblem) { unavailable(step) }
              catch(_:ResponseStatusException) { unavailable(step) }
        }
        val total=steps.sumOf { it.path("minutes").asInt() }
        val planned=row.body.path("minutes").asInt()
        return mapOf("planId" to id,"version" to row.version,"title" to row.body.text("title"),"minutes" to planned,
            "steps" to steps,"total" to total,"difference" to total-planned,"preview" to "/?mcpPreview=$id")
    }

    private fun unavailable(step:JsonNode)=mapper.createObjectNode().put("minutes",step.path("minutes").asInt()).put("unavailable",true)
}
