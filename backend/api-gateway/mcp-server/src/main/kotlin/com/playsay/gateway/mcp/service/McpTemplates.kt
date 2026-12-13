package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.playsay.gateway.mcp.error.problem
import org.springframework.core.io.ClassPathResource
import org.springframework.stereotype.Component

internal data class GameBuild(val html:String,val probes:List<Map<String,Any>>,val template:String)

@Component
internal class McpTemplates(private val mapper:ObjectMapper) {
    private val slots=listOf("rolls","croissants","grapes","raspberries","applejuice","lemonade")
    private val objects=listOf("rabbit","ball","mouse")
    private val priceHook="function marketPrice(s, id) {"
    private val manifestHash=Regex("""("buildHash"\s*:\s*")sha256-[a-f0-9]{64}""")
    private val safe=Regex("""[\p{L}\p{M}\p{N} ’'?!.,…:£€$%()–—-]{1,140}""")
    private val names=listOf("market-day","magic-flashlight")

    fun catalog()=listOf(
        mapOf("template" to names[0],"version" to 1,"slots" to slots,"required" to listOf("items","buyer","seller"),
            "limits" to "1..6 unique id, name 1..60, pricePence 1..9999. Plain dialogue up to 140 characters.",
            "example" to mapOf("items" to listOf(mapOf("id" to "rolls","name" to "two warm rolls","pricePence" to 215)),
                "buyer" to "What shall we buy?", "seller" to "Enjoy your lunch!")),
        mapOf("template" to names[1],"version" to 1,"objects" to objects,"required" to listOf("clues"),
            "limits" to "1..3 unique id, plain question and hint up to 140 characters.",
            "example" to mapOf("clues" to listOf(mapOf("id" to "ball","question" to "Can you find the ball?", "hint" to "Look on the floor."))))
    )

    private fun keys(node:JsonNode, path:String,vararg required:String) {
        if(!node.isObject) problem("INVALID_FIELD",path)
        node.fieldNames().forEach { if(it !in required) problem("UNKNOWN_FIELD","$path.$it") }
        required.forEach { if(!node.has(it)) problem("MISSING_FIELD","$path.$it") }
    }

    private fun plain(node:JsonNode,key:String,path:String,max:Int=140):String {
        val value=node.text(key).trim()
        if(!node.path(key).isTextual || value.length>max || !safe.matches(value) ||
            Regex("""(?i)(javascript:|data:|(?:eval|alert|fetch|function|setTimeout)\s*\()""").containsMatchIn(value))
            problem("INVALID_FIELD","$path.$key")
        return value
    }

    private fun index(params:JsonNode,key:String,ids:List<String>):Map<String,JsonNode> {
        val list=params.path(key)
        if(!list.isArray || list.size() !in 1..ids.size) problem("INVALID_FIELD","parameters.$key")
        val data=mutableMapOf<String,JsonNode>()
        list.forEachIndexed { i,v ->
            val id=v.text("id")
            if(id !in ids || data.put(id,v)!=null) problem("INVALID_FIELD","parameters.$key[$i].id")
        }
        return data
    }

    private fun market(source:String,p:JsonNode):String {
        keys(p,"parameters","items","buyer","seller")
        val items=index(p,"items",slots)
        var html=source
        val prices=mapper.createObjectNode()
        slots.forEach { id ->
            val item=items[id] ?: return@forEach
            val path="parameters.items.$id"
            keys(item,path,"id","name","pricePence")
            val name=plain(item,"name",path,60)
            val price=item.path("pricePence")
            if(!price.isIntegralNumber || !price.canConvertToInt() || price.intValue() !in 1..9999) problem("INVALID_FIELD","$path.pricePence")
            prices.put(id,price.intValue())
            val slot=Regex("""\['$id', '[^']+'""")
            check(slot.containsMatchIn(html))
            html=slot.replace(html) { "['$id', "+mapper.writeValueAsString(name) }
        }
        fun dialogue(key:String)=mapper.writeValueAsString("“"+plain(p,key,"parameters")+"”")
        return html.replace(priceHook,"$priceHook\n  const prices = $prices; if (Object.hasOwn(prices,id)) return prices[id];")
            .replace("'“What do we need for our picnic?”'",dialogue("buyer"))
            .replace("'“Thank you. Enjoy your picnic!”'",dialogue("seller"))
    }

    private fun flashlight(source:String,p:JsonNode):String {
        keys(p,"parameters","clues")
        val byId=index(p,"clues",objects)
        val raw=source.substringAfter("window.FLASH_CLUES = ").substringBefore(";</script>")
        val clues=mapper.readTree(raw)
        clues.forEach { clue ->
            val id=clue.text("id")
            val data=byId[id] ?: return@forEach
            val path="parameters.clues.$id"
            keys(data,path,"id","question","hint")
            (clue as ObjectNode).put("question",plain(data,"question",path)).put("hint",plain(data,"hint",path))
        }
        return source.replaceFirst(raw,clues.toString())
    }

    fun build(args:JsonNode):GameBuild {
        val name=args.text("template")
        if(name !in names || args.path("version").asInt()!=1) problem("TEMPLATE_VERSION","template")
        val source=ClassPathResource("mcp/$name.html").inputStream.bufferedReader().use { it.readText() }
        val market=name==names.first()
        val p=args.path("parameters")
        val html=if(market) market(source,p) else flashlight(source,p)
        val hash=sha256(("v1:"+args.text("seed")+":"+html).toByteArray())
        check(manifestHash.findAll(html).count()==1)
        val probes=if(market) listOf(0,1).map { mapOf("actor" to it,"click" to "#actions button","observe" to "#phaseTag") }
            else listOf(mapOf("actor" to 0,"click" to "#actionArea button","observe" to "#missionTitle"),
                mapOf("actor" to 1,"click" to "#freeze","observe" to "#stage","attribute" to "data-frozen"))
        return GameBuild(manifestHash.replace(html) { it.groupValues[1]+"sha256-"+hash },probes,"$name@1")
    }
}
