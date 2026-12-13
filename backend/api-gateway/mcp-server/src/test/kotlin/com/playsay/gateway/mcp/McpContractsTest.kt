package com.playsay.gateway.mcp

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.mcp.error.ToolProblem
import com.playsay.gateway.mcp.service.*
import java.util.UUID
import kotlin.test.*

class McpContractsTest {
    private val mapper=jacksonObjectMapper()
    private val checks=McpGameChecks(mapper) { it.contains("playsay-game-sync/v1") }
    private val templates=McpTemplates(mapper)

    @Test fun toolContracts() {
        assertEquals(36,McpTools.all.size)
        McpTools.all.values.forEach { tool ->
            val schema=mapper.valueToTree<JsonNode>(tool.descriptor()).path("inputSchema")
            assertFalse(schema.path("additionalProperties").asBoolean())
            val args=mapper.createObjectNode()
            tool.parameters.forEach { (field,type) ->
                when(type.removeSuffix("?")) {
                    "integer" -> args.put(field,1)
                    "uuid" -> args.put(field,UUID.randomUUID().toString())
                    "object" -> args.putObject(field)
                    "array" -> args.putArray(field).addObject()
                    "boolean" -> args.put(field,true)
                    else -> args.put(field,"a")
                }
            }
            tool.validate(args)
            assertFailsWith<ToolProblem>(tool.name) { tool.validate(args.put("allowModelCalls",true)) }
            assertEquals(tool.write,tool.parameters.containsKey("commandId"))
        }
    }

    @Test fun variantsAreReproducibleAndBoundToVersion() {
        for(entry in templates.catalog()) {
            val a=mapper.valueToTree<ObjectNode>(mapOf("template" to entry["template"],"version" to 1,"parameters" to entry["example"],"seed" to 1))
            val initial=templates.build(a)
            assertEquals(initial,templates.build(a))
            val manifest=checks.inspect(initial.html)
            checks.requirePublic(initial.html,"Market A2")
            val params=a.path("parameters") as ObjectNode
            if(a.text("template")=="market-day") {
                assertContains(initial.html,"two warm rolls")
                assertContains(initial.html,"Enjoy your lunch!")
                assertContains(initial.html,"\"rolls\":215")
                params.put("buyer","Would you like tea?")
            } else {
                assertContains(initial.html,"Can you find the ball?")
                (params.path("clues")[0] as ObjectNode).put("hint","Look near the chair.")
            }
            assertNotEquals(manifest.text("buildHash"),checks.inspect(templates.build(a).html).text("buildHash"))
            assertFailsWith<ToolProblem> { templates.build(a.put("version",2)) }
        }
    }
    @Test fun badTemplateInput() {
        for(entry in templates.catalog()) {
            val a=mapper.valueToTree<ObjectNode>(mapOf("template" to entry["template"],"version" to 1,"parameters" to entry["example"],"seed" to 4))
            val p=a.path("parameters") as ObjectNode
            val row=if(p.has("items")) p.path("items")[0] as ObjectNode else p.path("clues")[0] as ObjectNode
            row.put("unknown","x")
            assertFailsWith<ToolProblem> { templates.build(a) }
            row.remove("unknown")
            val key=if(row.has("name")) "name" else "question"
            val old=row.text(key)
            row.put(key,"<script>alert(1)</script>")
            assertFailsWith<ToolProblem> { templates.build(a) }
            row.put(key,old)
            if(row.has("pricePence")) row.put("pricePence",-1) else row.put("id","dragon")
            assertFailsWith<ToolProblem> { templates.build(a) }
        }
    }

    @Test fun byteAndPrivacyLimits() {
        assertEquals(1_000_000,checks.decode(ByteArray(1_000_000){32}).length)
        assertFailsWith<ToolProblem> { checks.decode(ByteArray(1_000_001)) }
        assertFailsWith<ToolProblem> { checks.decode(byteArrayOf(-61,40)) }
        assertFailsWith<ToolProblem> { checks.requirePublic("student@example.org","English") }
        assertFailsWith<ToolProblem> { checks.requirePublic("ok","+7 (999) 888-77-66") }
        val example=mapper.valueToTree<JsonNode>(checks.example("")).text("html")
        checks.inspect(example)
        val unsupported = McpGameChecks(mapper) { false }
        assertEquals("SDK_REQUIRED", assertFailsWith<ToolProblem> { unsupported.inspect(example) }.code)
        assertFailsWith<ToolProblem> { checks.inspect(example.replace("__PLAY_SAY_GAME_SYNC_TRANSPORT__","x")) }
        assertFailsWith<ToolProblem> { checks.inspect(example+"""<img src="https://invalid.example/x">""") }
        assertFailsWith<ToolProblem> { checks.inspect(example+example) }
    }
    @Test fun worksheet() {
        val schema=McpWorksheet()
        val document=mapper.valueToTree<ObjectNode>(schema.schema()["example"])
        schema.validate(document)
        val blocks = document.path("pages")[0].path("blocks")
        val item = blocks[1].path("items")[0] as ObjectNode
        item.put("answer", "unknown")
        assertEquals("INVALID_CHOICES", assertFailsWith<ToolProblem> { schema.validate(document) }.code)
        item.put("answer", "much")
        item.put("id", blocks[0].text("id"))
        assertEquals("DUPLICATE_OR_INVALID_ID", assertFailsWith<ToolProblem> { schema.validate(document) }.code)
        item.put("id", "i1")
        schema.validate(document)
        assertFailsWith<ToolProblem> { schema.validate(document.put("photo","base64")) }
    }
}
