package com.playsay.gateway.mcp.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.gateway.mcp.error.problem
import com.playsay.gateway.mcp.port.McpGameCompatibility
import java.nio.ByteBuffer
import org.springframework.stereotype.Component

internal const val MAX_GAME_BYTES=1_000_000
const val SYNC_RULES="hs-sync-1"
internal val LEVELS=setOf("A1","A2","B1","B2","C1","C2")

@Component
internal class McpGameChecks(
    private val mapper: ObjectMapper,
    private val compatibility: McpGameCompatibility,
) {
    private val manifest=Regex("""(?is)<script\b[^>]*\btype\s*=\s*['"]application/playsay-game\+json['"][^>]*>(.*?)</script\s*>""")
    private val network=Regex("""(?i)\b(?:fetch|WebSocket|XMLHttpRequest|EventSource|RTCPeerConnection|sendBeacon|importScripts|Worker|open)\s*\(|(?:src|href|poster|action)\s*=\s*['"]?\s*(?:https?:|//)|@import|url\(\s*['"]?(?:https?:|//)""")
    private val pii=Regex("""(?i)(?:[\w.+-]{1,64}@[\w.-]+\.[a-z]{2,}|(?:\+7|8)[ -]?\(?\d{3}\)?[ -]?\d{3}[- ]?\d{2}[- ]?\d{2}|hsm1\.|(?:studentId|studentName|studentEmail|lessonId|keycloakSubject)["']?\s*[:=]|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})""")

    fun decode(bytes:ByteArray):String {
        if(bytes.size !in 1..MAX_GAME_BYTES) problem("SIZE_LIMIT")
        return runCatching { Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString() }.getOrNull()
            ?: problem("INVALID_UTF8")
    }

    fun inspect(html:String):JsonNode {
        val bytes=html.toByteArray()
        if(decode(bytes)!=html) problem("INVALID_UTF8")
        if(!Regex("(?i)<head(?:\\s[^>]*)?>").containsMatchIn(html) || network.containsMatchIn(html)) problem("NON_STANDALONE")
        val match=manifest.findAll(html).singleOrNull() ?: problem("MANIFEST")
        val m=runCatching { mapper.readTree(match.groupValues[1]) }.getOrNull() ?: problem("MANIFEST")
        if(m.text("protocol")!="playsay-game-sync/v1" || m.path("capabilities")!=mapper.valueToTree<JsonNode>(listOf("actions")) ||
            !compatibility.isSdkV1(html) || !html.contains("__PLAY_SAY_GAME_SYNC_TRANSPORT__")) problem("SDK_REQUIRED")
        for(key in listOf("stateVersion","reducerVersion","gameId","buildHash"))
            if(!m.path(key).isTextual || !m.text(key).matches(Regex("[a-zA-Z0-9._:+-]{1,160}"))) problem("MANIFEST",key)
        return m
    }

    fun requirePublic(html:String,metadata:String) {
        // Exclude only the payloads of embedded binary media from text checks.
        val text=Regex("""(?i)data:(?:image/(?:webp|png|jpeg|gif)|audio/mpeg);base64,[a-z0-9+/=]+""").replace(html,"")
        if(pii.containsMatchIn(text) || pii.containsMatchIn(metadata)) problem("PRIVATE_CONTENT")
    }

    fun example(sdk:String):Any {
        val html="""<!doctype html><html><head><meta charset="utf-8"><title>Count together</title>
            <script type="application/playsay-game+json">{"protocol":"playsay-game-sync/v1","gameId":"count-together","stateVersion":"1","reducerVersion":"1","buildHash":"BUILD","capabilities":["actions"]}</script>
            </head><body><button id="add">Add one</button><output id="score">0</output><script>$sdk
            const manifest=JSON.parse(document.querySelector('script[type="application/playsay-game+json"]').textContent);
            const game=PlaySayGameSync.defineGame({manifest,initialState:{n:0},transport:window.__PLAY_SAY_GAME_SYNC_TRANSPORT__,
             reduce:(s,a)=>a.type==='add'?{n:s.n+1}:s,onState:s=>document.getElementById('score').textContent=String(s.n)});
            document.getElementById('add').onclick=()=>game.dispatch('add',{}); game.ready();
            </script></body></html>""".trimIndent()
        return mapOf("html" to html.replaceFirst("BUILD",sha256(html.toByteArray())),
            "probes" to listOf(0,1).map { mapOf("actor" to it,"click" to "#add","observe" to "#score") })
    }
}
