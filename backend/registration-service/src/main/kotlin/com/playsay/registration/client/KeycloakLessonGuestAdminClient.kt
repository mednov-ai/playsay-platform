package com.playsay.registration.client

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.registration.service.LessonGuestAccount
import com.playsay.registration.service.LessonGuestKeycloakClient
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.util.UUID

/**
 * Keycloak Admin REST client bound to the lesson-guest realm only. It uses its own confidential
 * service account (`playsay-guest-admin`), so a leaked guest-admin secret cannot touch real accounts.
 */
class KeycloakLessonGuestAdminClient(
    private val httpClient: HttpClient,
    private val objectMapper: ObjectMapper,
    private val keycloakBaseUrl: String,
    private val realm: String,
    private val clientId: String,
    private val clientSecret: String,
) : LessonGuestKeycloakClient {
    override fun findOrCreateGuest(username: String, lessonId: UUID, expiresAt: Instant): String {
        userByUsername(username)?.let { existing -> return existing.requiredText("id") }
        val payload = mapOf(
            "username" to username,
            "enabled" to true,
            "emailVerified" to false,
            "requiredActions" to emptyList<String>(),
            "attributes" to mapOf(
                ACCOUNT_KIND_ATTRIBUTE to listOf(GUEST_ACCOUNT_KIND),
                LESSON_ATTRIBUTE to listOf(lessonId.toString()),
                EXPIRES_ATTRIBUTE to listOf(expiresAt.epochSecond.toString()),
            ),
        )
        val response = sendAdmin("/admin/realms/$realm/users", "POST", objectMapper.writeValueAsString(payload))
        require(response.statusCode() in 200..299 || response.statusCode() == 409) {
            "Keycloak guest create failed with HTTP ${response.statusCode()}"
        }
        val subject = userByUsername(username)?.requiredText("id") ?: error("Keycloak guest user was not created.")
        val role = sendAdmin("/admin/realms/$realm/roles/$GUEST_ROLE", "GET")
        require(role.statusCode() in 200..299) { "Keycloak guest role fetch failed with HTTP ${role.statusCode()}" }
        val mapping = sendAdmin("/admin/realms/$realm/users/${subject.urlEncoded()}/role-mappings/realm", "POST", "[${role.body()}]")
        require(mapping.statusCode() in 200..299) { "Keycloak guest role mapping failed with HTTP ${mapping.statusCode()}" }
        return subject
    }

    override fun findGuest(subject: String): LessonGuestAccount? {
        val response = sendAdmin("/admin/realms/$realm/users/${subject.urlEncoded()}", "GET")
        if (response.statusCode() == 404) return null
        require(response.statusCode() in 200..299) { "Keycloak guest lookup failed with HTTP ${response.statusCode()}" }
        val user = objectMapper.readTree(response.body())
        val roles = sendAdmin("/admin/realms/$realm/users/${subject.urlEncoded()}/role-mappings/realm", "GET")
        require(roles.statusCode() in 200..299) { "Keycloak guest role lookup failed with HTTP ${roles.statusCode()}" }
        val guestRole = objectMapper.readTree(roles.body()).any { it.get("name")?.asText() == GUEST_ROLE }
        if (user.attribute(ACCOUNT_KIND_ATTRIBUTE) != GUEST_ACCOUNT_KIND) return null
        return LessonGuestAccount(
            subject = user.requiredText("id"),
            enabled = user.get("enabled")?.asBoolean(false) ?: false,
            lessonId = user.attribute(LESSON_ATTRIBUTE)?.let { runCatching { UUID.fromString(it) }.getOrNull() },
            expiresAt = user.attribute(EXPIRES_ATTRIBUTE)?.toLongOrNull()?.let(Instant::ofEpochSecond),
            guestRole = guestRole,
        )
    }

    override fun logoutAndDisable(subject: String) {
        val logout = sendAdmin("/admin/realms/$realm/users/${subject.urlEncoded()}/logout", "POST")
        require(logout.statusCode() in 200..299 || logout.statusCode() == 404) {
            "Keycloak guest logout failed with HTTP ${logout.statusCode()}"
        }
        val disable = sendAdmin(
            "/admin/realms/$realm/users/${subject.urlEncoded()}",
            "PUT",
            objectMapper.writeValueAsString(mapOf("enabled" to false)),
        )
        require(disable.statusCode() in 200..299 || disable.statusCode() == 404) {
            "Keycloak guest disable failed with HTTP ${disable.statusCode()}"
        }
    }

    override fun delete(subject: String) {
        val response = sendAdmin("/admin/realms/$realm/users/${subject.urlEncoded()}", "DELETE")
        require(response.statusCode() in 200..299 || response.statusCode() == 404) {
            "Keycloak guest delete failed with HTTP ${response.statusCode()}"
        }
    }

    private fun userByUsername(username: String): JsonNode? {
        val response = sendAdmin(
            "/admin/realms/$realm/users?username=${username.urlEncoded()}&exact=true&briefRepresentation=false",
            "GET",
        )
        require(response.statusCode() in 200..299) { "Keycloak guest lookup failed with HTTP ${response.statusCode()}" }
        return objectMapper.readTree(response.body()).takeIf { it.isArray && it.size() == 1 }?.first()
    }

    private fun sendAdmin(path: String, method: String, body: String? = null): HttpResponse<String> {
        val builder = HttpRequest.newBuilder(URI.create("${keycloakBaseUrl.trimEnd('/')}$path"))
            .timeout(Duration.ofSeconds(10))
            .header("authorization", "Bearer ${accessToken()}")
        if (body == null) {
            builder.method(method, HttpRequest.BodyPublishers.noBody())
        } else {
            builder.header("content-type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(body))
        }
        return httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString())
    }

    private fun accessToken(): String {
        require(clientSecret.isNotBlank()) { "Keycloak lesson guest admin secret must be configured" }
        val body = listOf("grant_type" to "client_credentials", "client_id" to clientId, "client_secret" to clientSecret)
            .joinToString("&") { (key, value) -> "${key.urlEncoded()}=${value.urlEncoded()}" }
        val request = HttpRequest.newBuilder(URI.create("${keycloakBaseUrl.trimEnd('/')}/realms/$realm/protocol/openid-connect/token"))
            .timeout(Duration.ofSeconds(10))
            .header("content-type", "application/x-www-form-urlencoded")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build()
        val response = httpClient.send(request, HttpResponse.BodyHandlers.ofString())
        require(response.statusCode() in 200..299) { "Keycloak guest admin token request failed with HTTP ${response.statusCode()}" }
        return objectMapper.readTree(response.body()).requiredText("access_token")
    }

    private fun JsonNode.attribute(name: String): String? =
        get("attributes")?.get(name)?.let { values -> if (values.isArray) values.firstOrNull()?.asText() else values.asText() }

    private fun JsonNode.requiredText(field: String): String =
        get(field)?.asText()?.takeIf { it.isNotBlank() } ?: error("Keycloak response missing $field")

    private fun String.urlEncoded(): String = URLEncoder.encode(this, StandardCharsets.UTF_8)

    companion object {
        const val ACCOUNT_KIND_ATTRIBUTE = "playsay_account_kind"
        const val LESSON_ATTRIBUTE = "playsay_lesson_id"
        const val EXPIRES_ATTRIBUTE = "playsay_guest_expires_at"
        const val GUEST_ACCOUNT_KIND = "lesson_guest"
        const val GUEST_ROLE = "LESSON_GUEST"
    }
}
