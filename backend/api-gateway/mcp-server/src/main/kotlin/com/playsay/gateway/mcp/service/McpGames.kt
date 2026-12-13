package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.mcp.client.McpSyncClient
import com.playsay.gateway.mcp.dto.McpGameDetails
import com.playsay.gateway.mcp.dto.McpPublication
import com.playsay.gateway.mcp.dto.McpTeacher
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpGameLibrary
import java.util.Base64
import java.util.UUID
import org.springframework.stereotype.Service

@Service
internal class McpGames(
    private val store:McpStore, private val mapper:ObjectMapper,
    private val uploads:McpUploads, private val checks:McpGameChecks, private val templates:McpTemplates,
    private val sync: McpSyncClient,
    private val library: McpGameLibrary,
) {
    fun invoke(actor:McpTeacher,name:String,a:JsonNode):Any? {
        val owner=actor.owner
        return when(name) {
            "begin_game_upload" -> uploads.begin(owner,a)
            "put_game_chunk" -> uploads.put(owner,a)
            "upload_game" -> candidate(owner,uploads.finish(owner,a))
            "create_game_variant" -> templates.build(a).let { candidate(owner,it.html,it) }
            "fork_game" -> {
                val game=library.requireNewReference(a.uuid("gameId"),a.uuid("revisionId"))
                candidate(owner,a.text("html"),parent=game.revisionId,original=library.source(game.revisionId))
            }
            "validate_game","get_game_preview" -> {
                val row=store.read(owner,a.uuid("candidateId"),"candidate")
                val m=checks.inspect(row.body.text("html"))
                summary(row.id,row.body,m)
            }
            "test_game_sync" -> queueVerification(owner, a)
            "get_operation" -> store.read(owner,a.uuid("operationId"),"verification").body.deepCopy().apply { remove("probes") }
            "publish_game","publish_game_revision" -> publish(actor,a)
            else -> catalog(name, a)
        }
    }

    private fun catalog(name: String, a: JsonNode): Any? =
        when (name) {
            "get_game_sdk" -> sync.request(mapOf("operation" to "sdk")).put("protocol","playsay-game-sync/v1")
                .put("maxBytes",MAX_GAME_BYTES).put("encoding","UTF-8").put("transport","window.__PLAY_SAY_GAME_SYNC_TRANSPORT__")
                .put("requirements","One offline HTML document, inline scripts, actions only. Change buildHash on every edit.")
            "get_game_examples" -> checks.example(sync.request(mapOf("operation" to "sdk")).text("sdk"))
            "list_game_templates" -> templates.catalog()
            "search_games" -> {
                val (items,total)=library.search(a.text("query"),a.text("topic"),a.get("level")?.asText(),a.get("type")?.asText(),a.path("page").asInt())
                mapOf("items" to items,"total" to total)
            }
            "get_game_source" -> {
                val game=library.requireNewReference(a.uuid("gameId"),a.uuid("revisionId"))
                mapOf("html" to library.source(game.revisionId),"game" to game)
            }
            else -> null
        }

    private fun queueVerification(owner: UUID, a: JsonNode): Any {
        val row=store.read(owner,a.uuid("candidateId"),"candidate",true)
        val probes=a.get("probes") ?: row.body.get("probes") ?: problem("MISSING_FIELD","probes")
        if(probes.size()!=2 || probes.withIndex().any { (index,p) ->
            p.path("actor").asInt(-1)!=index || p.fieldNames().asSequence().any { it !in setOf("actor","click","observe","attribute") } ||
               listOf("click","observe").any { p.text(it).length !in 1..120 }
        }) problem("INVALID_FIELD","probes")
        val id=store.insert(owner,"verification",mapOf("candidateId" to row.id,"state" to "PENDING","probes" to probes))
        row.body.put("operationId",id.toString())
        row.body.remove("report")
        store.update(owner,row)
        return mapOf("operationId" to id,"state" to "PENDING")
    }

    private fun summary(id:UUID,body:JsonNode,m:JsonNode)=mapOf("candidateId" to id,"manifest" to m,
        "sha256" to body.text("sha256"),"bytes" to body.text("html").toByteArray().size,"preview" to "/?mcpPreview=$id",
        "template" to body.get("template"),"operationId" to body.get("operationId"))

    private fun changed(previous:String,html:String,m:JsonNode) {
        if(previous==html) return
        val old=try { checks.inspect(previous) } catch(_:ToolProblem) { return }
        if(old.text("buildHash")==m.text("buildHash")) problem("STALE_BUILD_HASH")
    }

    private fun candidate(owner:UUID,input:String,variant:GameBuild?=null,parent:UUID?=null,original:String?=null):Any {
        val bytes=input.toByteArray()
        if(checks.decode(bytes)!=input) problem("INVALID_UTF8")
        val final = library.optimize(bytes, input)
        val html=checks.decode(final)
        val manifest=checks.inspect(html)
        if(original!=null) changed(original,html,manifest)
        val body=mapper.createObjectNode().put("html",html).put("sha256",sha256(final))
        if(variant!=null) {
            body.put("template",variant.template)
            body.set<JsonNode>("probes",mapper.valueToTree(variant.probes))
        }
        if(parent!=null) body.put("sourceRevisionId",parent.toString())
        val id=store.insert(owner,"candidate",body)
        return summary(id,body,manifest)
    }

    private fun publish(actor:McpTeacher,a:JsonNode):Any {
        val owner=actor.owner
        requireConsent(actor, a)
        val row=store.read(owner,a.uuid("candidateId"),"candidate",true)
        val body=row.body
        if(body.has("publishedRevisionId")) problem("ALREADY_PUBLISHED")
        val html=body.text("html")
        val bytes=html.toByteArray()
        val hash=sha256(bytes)
        val report=body.path("report")
        requireVerified(body, report, hash)
        val manifest=checks.inspect(html)
        val details = publicationDetails(a, html)
        library.requireWritable()
        val parent = if (body.has("sourceRevisionId")) body.uuid("sourceRevisionId") else null
        val target = if (a.has("gameId")) {
            if (parent != null) problem("FORK_REQUIRES_NEW_GAME")
            library.lockOwned(owner, a.uuid("gameId"), a.path("expectedVersion").asLong()).also {
                changed(library.source(it.revisionId), html, manifest)
            }
        } else null
        val meta=mapper.writeValueAsString(mapOf("policy" to "NO_MODEL_CALLS","sha256" to hash,"validatorVersion" to SYNC_RULES,
            "template" to body.get("template"),"manifest" to manifest))
        val published = library.publish(McpPublication(
            owner, target, parent, details, bytes, meta,
            report.get("cover")?.takeUnless { it.isNull }?.let { Base64.getDecoder().decode(it.asText()) },
        ))
        body.put("publishedRevisionId", published.revisionId.toString())
        store.update(owner, row)
        return mapOf("gameId" to published.id, "revisionId" to published.revisionId, "version" to published.version,
            "audience" to "TEACHERS_AND_ADMINS","preview" to "/?mcpPreview=${row.id}")
    }

    private fun requireConsent(actor: McpTeacher, a: JsonNode) {
        if (!a.path("confirmed").asBoolean() && !store.consent(actor.owner, actor.identity.id)) problem("CONFIRM_PUBLICATION")
        if (!a.path("publicContent").asBoolean()) problem("PRIVATE_CONTENT")
    }

    private fun requireVerified(body: JsonNode, report: JsonNode, hash: String) {
        if (report.text("sha256") != hash || body.text("sha256") != hash || report.text("validatorVersion") != SYNC_RULES ||
            sync.request(mapOf("operation" to "sdk")).text("validatorVersion") != SYNC_RULES) problem("SYNC_TEST_REQUIRED")
    }

    private fun publicationDetails(args: JsonNode, html: String): McpGameDetails {
        val title = args.text("title").trim()
        val topic = args.text("topic").trim()
        val level = args.text("level")
        if (level !in LEVELS || title.isBlank() || topic.isBlank() ||
            (title + topic).any { it == '<' || it == '>' || it.isISOControl() }) problem("METADATA")
        checks.requirePublic(html, "$title $topic")
        return McpGameDetails(title, topic, level)
    }
}
