package com.playsay.gateway

import com.playsay.gateway.service.UserProfileStore
import javax.sql.DataSource
import liquibase.integration.spring.SpringLiquibase
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import kotlin.test.Test
import kotlin.test.assertEquals
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.security.core.authority.SimpleGrantedAuthority
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.context.request.RequestContextHolder
import org.springframework.web.context.request.ServletRequestAttributes

/** A pool of two connections: one outer transaction plus the isolated identity upsert must fit. */
@SpringBootTest(
    properties = [
        "spring.datasource.url=jdbc:h2:mem:user-identity-pool;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.liquibase.enabled=false",
        "spring.security.oauth2.resourceserver.jwt.issuer-uri=https://dev.ops.honey.school/keycloak/realms/playsay",
        "playsay.livekit.url=wss://online.honey.school/livekit",
        "playsay.livekit.api-key=test-key",
        "playsay.livekit.api-secret=01234567890123456789012345678901",
        "playsay.livekit.token-ttl-seconds=900",
        "playsay.livekit.regional-relay.environment=dev",
        "playsay.livekit.regional-relay.mode=off",
        "playsay.livekit.regional-relay.signaling-mode=rf-two-hop",
        "playsay.livekit.regional-relay.media-mode=rf-turn-relay",
        "playsay.livekit.regional-relay.signaling-url=wss://dev.online.honeyschool.ru/livekit",
        "playsay.livekit.regional-relay.shared-secret=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "playsay.livekit.regional-relay.credential-ttl-seconds=900",
        "playsay.lesson-access.enabled=true",
        "playsay.lesson-access.hmac-secret-base64=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        "playsay.lesson-access.environment-issuer=https://dev.ops.honey.school/keycloak/realms/playsay",
        "playsay.public-app-url=https://online.honey.school",
        "playsay.public-app-rf-url=https://online.honeyschool.ru",
        "spring.datasource.hikari.maximum-pool-size=2",
        "spring.datasource.hikari.connection-timeout=1500",
    ],
)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class UserIdentityPoolTest {
    @Autowired private lateinit var userProfileStore: UserProfileStore
    @Autowired private lateinit var transactionManager: PlatformTransactionManager
    @Autowired private lateinit var jdbcTemplate: JdbcTemplate
    @Autowired private lateinit var dataSource: DataSource

    @BeforeAll
    fun migrateDatabase() {
        SpringLiquibase().apply {
            this.dataSource = this@UserIdentityPoolTest.dataSource
            changeLog = "classpath:db/changelog/db.changelog-master.xml"
        }.afterPropertiesSet()
    }

    @Test
    fun `resolving the caller inside a transaction takes at most one more pool connection`() {
        val id = TransactionTemplate(transactionManager).execute {
            jdbcTemplate.queryForObject("select 1", Int::class.java)
            userProfileStore.currentUserId(authentication("pool-nested"))
        }
        assertEquals(id, userProfileStore.currentUserId(authentication("pool-nested")))
    }

    @Test
    fun `a request resolves the caller once and reuses it while the pool is exhausted`() {
        RequestContextHolder.setRequestAttributes(ServletRequestAttributes(MockHttpServletRequest()))
        try {
            val id = userProfileStore.currentUserId(authentication("pool-request"))
            val again = TransactionTemplate(transactionManager).execute {
                jdbcTemplate.queryForObject("select 1", Int::class.java)
                dataSource.connection.use { userProfileStore.currentUserId(authentication("pool-request")) }
            }
            assertEquals(id, again)
        } finally {
            RequestContextHolder.resetRequestAttributes()
        }
    }

    private fun authentication(subject: String) = JwtAuthenticationToken(
        Jwt.withTokenValue("token-$subject").header("alg", "none").subject(subject)
            .claim("preferred_username", subject).claim("email", "$subject@example.com").claim("name", subject).build(),
        listOf(SimpleGrantedAuthority("ROLE_STUDENT")),
    )
}
