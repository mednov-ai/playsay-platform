package com.playsay.gateway

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.mcp.client.McpKeycloakClient
import com.playsay.gateway.mcp.dto.*
import com.playsay.gateway.mcp.service.*
import com.playsay.gateway.repo.AppUserRepo
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Instant
import java.util.UUID
import org.mockito.Mockito
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.HttpStatus
import org.springframework.security.core.authority.SimpleGrantedAuthority
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.test.context.bean.override.mockito.MockitoBean
import org.springframework.web.server.ResponseStatusException
import kotlin.test.*

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties=[
    "spring.datasource.url=jdbc:h2:mem:mcp-http;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
    "spring.datasource.username=sa","spring.datasource.password=","spring.datasource.driver-class-name=org.h2.Driver",
    "spring.liquibase.enabled=true","HS_MCP_BINDING=test:playsay:honeyschool-mcp","playsay.storage.provider=memory",
])
class McpHttpTest {
    @Value("\${local.server.port}") private var port=0
    @MockitoBean private lateinit var client:McpKeycloakClient
    @Autowired private lateinit var deletions:com.playsay.gateway.repo.UserDeletionOperationRepo
    @Autowired private lateinit var users:AppUserRepo
    @Autowired private lateinit var access:McpAccess
    private val http=HttpClient.newHttpClient()
    private val mapper=jacksonObjectMapper()
    private val id=UUID.randomUUID()
    private val bearer="hsm1.$id."+"a".repeat(43)
    private fun send(method:String,params:String="{}",token:String?=bearer,route:String="/mcp",origin:String?=null):HttpResponse<String> {
        val req=HttpRequest.newBuilder(URI.create("http://localhost:$port$route")).header("Content-Type","application/json")
        if(token!=null) req.header("Authorization","Bearer $token")
        if(origin!=null) req.header("Origin",origin)
        return http.send(req.POST(HttpRequest.BodyPublishers.ofString("""{"jsonrpc":"2.0","id":1,"method":"$method","params":$params}""")).build(),HttpResponse.BodyHandlers.ofString())
    }

    @Test fun protocolAndIsolation() {
        users.seedPrimaryTeacherWithStudents()
        val claims=McpIdentity(id,"test:playsay:honeyschool-mcp","teacher-1",setOf(CATALOG),Long.MAX_VALUE)
        Mockito.doReturn(claims).`when`(client).verify(bearer)
        assertEquals(401,send("ping",token=null).statusCode())
        assertEquals(401,send("ping",token="ordinary.jwt.token").statusCode())
        assertEquals(403,send("ping",origin="https://invalid.example").statusCode())
        assertTrue(send("ping",route="/mcp-workspace/connections").statusCode() in listOf(401,403))
        val response=send("initialize","""{"protocolVersion":"2025-06-18"}""")
        assertEquals(200,response.statusCode())
        assertContains(response.body(),"2025-06-18")
        val tools=mapper.readTree(send("tools/list").body()).path("result").path("tools")
        assertTrue(tools.size()>0)
        assertEquals(
            setOf("get_game_sdk", "get_game_examples", "get_material_schema", "search_materials",
                "search_games", "get_game_source", "list_game_templates"),
            tools.map { it.path("name").asText() }.toSet(),
        )
        assertEquals(403, send("tools/call", """{"name":"schedule_lessons"}""").statusCode())
        for ((scope, tool) in mapOf("read" to "find_available_slots", "create" to "schedule_lessons",
            "reschedule" to "reschedule_lessons", "cancel" to "cancel_lessons")) {
            Mockito.doReturn(claims.copy(scopes = setOf("schedule:$scope"))).`when`(client).verify(bearer)
            val allowed = mapper.readTree(send("tools/list").body()).path("result").path("tools").map { it.path("name").asText() }
            assertEquals(if (scope == "read") setOf(tool) else setOf(tool, "preview_schedule_change"), allowed.toSet())
            if (scope != "create") assertEquals(403, send("tools/call",
                """{"name":"preview_schedule_change","arguments":{"action":"create","zone":"UTC"}}""").statusCode())
        }
        assertEquals(403,send("tools/call","""{"name":"publish_game"}""").statusCode())
        assertEquals(403, send("tools/call", """{"name":"classify_material"}""").statusCode())
        Mockito.doReturn(claims.copy(scopes = setOf(CATALOG, ORGANIZE))).`when`(client).verify(bearer)
        val editor = mapper.readTree(send("tools/list").body()).path("result").path("tools").map { it.path("name").asText() }
        assertTrue("classify_material" in editor && "get_material_picture" !in editor)
        assertEquals(403, send("tools/call", """{"name":"get_material_picture"}""").statusCode())
        Mockito.doReturn(claims).`when`(client).verify(bearer)
        assertEquals(-32601, mapper.readTree(send("not-supported").body()).path("error").path("code").intValue())
        val unknown = send("tools/call", """{"name":"not-a-tool"}""")
        assertEquals(-32602, mapper.readTree(unknown.body()).path("error").path("code").intValue())
        val invalid = send("tools/call", """{"name":"search_games","arguments":{"allowModelCalls":true}}""")
        assertContains(invalid.body(), "UNKNOWN_FIELD")
        val schema=send("tools/call","""{"name":"get_material_schema"}""")
        assertContains(schema.body(),"multipleChoice")
        assertTrue(mapper.readTree(schema.body()).path("result").path("structuredContent").path("untrusted").asBoolean())
        assertFalse(schema.body().contains(bearer))
        Mockito.doThrow(ResponseStatusException(HttpStatus.UNAUTHORIZED)).`when`(client).verify(bearer)
        assertEquals(401,send("ping").statusCode())
        Mockito.doThrow(ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE)).`when`(client).verify(bearer)
        assertEquals(503,send("ping").statusCode())
        Mockito.doReturn(claims.copy(binding="other")).`when`(client).verify(bearer)
        assertEquals(401,send("ping").statusCode())
        Mockito.doReturn(claims.copy(subject="student-1")).`when`(client).verify(bearer)
        assertEquals(403,send("ping").statusCode())

        val teacher=users.findByKeycloakSubject("teacher-1")!!
        fun auth(role:String,seconds:Long=0):JwtAuthenticationToken {
            val jwt=Jwt.withTokenValue("browser").header("alg","none").subject("teacher-1")
                .claim("auth_time",Instant.now().epochSecond-seconds).build()
            return JwtAuthenticationToken(jwt,listOf(SimpleGrantedAuthority("ROLE_$role")))
        }
        for(role in listOf("ADMIN","STUDENT","TEACHER","LESSON_GUEST"))
            assertFailsWith<ResponseStatusException> { access.list(auth(role),"teacher-1") }
        teacher.roles="ADMIN,TEACHER"
        users.saveAndFlush(teacher)
        assertEquals(teacher.id,access.owner(auth("TEACHER")))
        assertEquals(emptyList(),access.list(auth("ADMIN"),"teacher-1"))
        val input=McpTokenInput(UUID.randomUUID(),"Homework",setOf(DRAFT))
        assertFailsWith<ResponseStatusException> { access.issue(auth("ADMIN",700),"teacher-1",input) }
        val info=McpTokenInfo(id,"Homework",setOf(DRAFT),0L,Long.MAX_VALUE,null,1L,"ACTIVE")
        val receipt=McpTokenReceipt(info,null)
        assertFalse(mapper.valueToTree<JsonNode>(receipt).has("secret"))
        assertFalse(mapper.valueToTree<JsonNode>(info).has("secret"))
        val command=com.playsay.contract.registration.model.InternalMcpCommand(subject="teacher-1",actor="teacher-1",
            commandId=input.commandId,label=input.label,scopes=input.scopes.sorted())
        Mockito.doReturn(receipt).`when`(client).mutate("issue",command)
        assertSame(receipt,access.issue(auth("ADMIN"),"teacher-1",input))
        Mockito.doReturn(claims).`when`(client).verify(bearer)
        assertEquals(403,send("tools/call","""{"name":"assign_lesson_material"}""").statusCode())
        deletions.saveAndFlush(com.playsay.gateway.entity.UserDeletionOperationEntity(targetUserId=teacher.id,
            targetSubject="teacher-1",requestedByUserId=users.findByKeycloakSubject("student-1")!!.id))
        assertEquals(403,send("ping").statusCode())
        assertFailsWith<ResponseStatusException> { access.owner(auth("TEACHER")) }
        teacher.id.let { users.findById(it).get() }.also {
            it.keycloakSubject="new-subject"
            users.saveAndFlush(it)
        }
        assertEquals(403,send("ping").statusCode())
    }
}
