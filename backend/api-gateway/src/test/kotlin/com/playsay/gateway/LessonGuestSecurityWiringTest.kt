package com.playsay.gateway

import com.playsay.gateway.utils.MetaData
import java.time.Instant
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter

private const val GUEST_ISSUER = "https://auth.test/realms/playsay-lesson-guest"

/**
 * The guest authority must come from the issuer configured for the running application context,
 * not from a constructor default: otherwise every guest-realm token is mistaken for a school token
 * and the guest request filter rejects the guest's own lesson with 403.
 */
@SpringBootTest(
    properties = [
        "spring.datasource.url=jdbc:h2:mem:lesson-guest-security-wiring;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.liquibase.enabled=true",
        "playsay.lesson-guest.issuer-uri=$GUEST_ISSUER",
        "playsay.lesson-guest.jwk-set-uri=http://keycloak.test/realms/playsay-lesson-guest/protocol/openid-connect/certs",
    ],
)
class LessonGuestSecurityWiringTest @Autowired constructor(
    private val converter: JwtAuthenticationConverter,
) {
    @Test
    fun `guest realm tokens receive only the lesson guest authority`() {
        val authorities = converter.convert(jwt(GUEST_ISSUER, roles = listOf("TEACHER")))!!.authorities.mapNotNull { it.authority }

        assertTrue(MetaData.Authorities.LESSON_GUEST in authorities)
        assertEquals(listOf(MetaData.Authorities.LESSON_GUEST), authorities.filter { it.startsWith("ROLE_") })
    }

    @Test
    fun `school realm tokens never receive the lesson guest authority`() {
        val authorities = converter.convert(jwt("https://auth.test/realms/playsay", roles = listOf("STUDENT")))!!.authorities.mapNotNull { it.authority }

        assertTrue(MetaData.Authorities.LESSON_GUEST !in authorities)
        assertTrue("ROLE_STUDENT" in authorities)
    }

    private fun jwt(issuer: String, roles: List<String>): Jwt =
        Jwt.withTokenValue("token")
            .header("alg", "RS256")
            .issuer(issuer)
            .subject(UUID.randomUUID().toString())
            .issuedAt(Instant.now())
            .expiresAt(Instant.now().plusSeconds(300))
            .claim("playsay_account_kind", "lesson_guest")
            .claim("playsay_lesson_id", UUID.randomUUID().toString())
            .claim("realm_access", mapOf("roles" to roles))
            .build()
}
