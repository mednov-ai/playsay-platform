package com.playsay.registration

import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import com.playsay.registration.entity.PasswordResetCodeEntity
import com.playsay.registration.repo.PasswordResetCodeRepo
import com.playsay.registration.service.KeycloakRegistrationUser
import com.playsay.registration.service.RegistrationService
import java.net.http.HttpResponse
import java.time.Instant
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.HttpStatus

class RegistrationPasswordResetReliabilityTest : RegistrationControllerTestFixture() {
    @Autowired private lateinit var resetCodeRepo: PasswordResetCodeRepo

    @Test
    fun `five wrong codes make the correct code unusable`() {
        val code = codeFor("reset-limit@example.test")

        repeat(5) { assertRejected(reset("reset-limit@example.test", wrong(code, it + 1))) }

        assertRejected(reset("reset-limit@example.test", code))
        assertNull(RecordingKeycloakRegistrationClient.updatedPasswords["reset-limit@example.test"])
    }

    @Test
    fun `a new code works after the limit`() {
        val email = "reset-after-limit@example.test"
        val code = codeFor(email)
        repeat(5) { reset(email, wrong(code, it + 1)) }

        val next = codeFor(email)

        assertEquals(HttpStatus.OK.value(), reset(email, next).statusCode())
    }

    @Test
    fun `a used code is named as used and leaves the password alone`() {
        val email = "reset-used@example.test"
        val code = codeFor(email)
        assertEquals(HttpStatus.OK.value(), reset(email, code).statusCode())

        val repeated = reset(email, code, "Other2027!")

        assertRejected(repeated, "RESET_CODE_USED")
        assertEquals("Better2026!", RecordingKeycloakRegistrationClient.updatedPasswords[email])
    }

    @Test
    fun `wrong expired replaced and unknown submissions are indistinguishable`() {
        val wrong = codeFor("reset-wrong@example.test").let { reset("reset-wrong@example.test", wrong(it, 1)) }

        val expiredCode = codeFor("reset-expired@example.test")
        change("reset-expired@example.test") { it.expiresAt = Instant.now().minusSeconds(1) }
        val expired = reset("reset-expired@example.test", expiredCode)

        val replacedCode = codeFor("reset-replaced@example.test")
        change("reset-replaced@example.test") { it.emailSentAt = Instant.now().minusSeconds(3600) }
        assertNotEquals(replacedCode, codeFor("reset-replaced@example.test"))
        val replaced = reset("reset-replaced@example.test", replacedCode)

        val unknown = reset("reset-unknown@example.test", "123456")

        assertRejected(wrong, "RESET_CODE_INVALID")
        listOf(expired, replaced, unknown).forEach {
            assertEquals(wrong.statusCode(), it.statusCode())
            assertEquals(wrong.body(), it.body())
        }
    }

    @Test
    fun `a rejected password names the rules and keeps the code usable`() {
        val email = "reset-policy@example.test"
        val code = codeFor(email)

        val rejected = reset(email, code, "12345678")

        assertRejected(rejected, "PASSWORD_POLICY")
        listOf("PASSWORD_TOO_COMMON", "PASSWORD_NEEDS_VARIETY").forEach { assertTrue(rejected.body().contains(it), rejected.body()) }
        assertEquals(HttpStatus.OK.value(), reset(email, code).statusCode())
    }

    @Test
    fun `reset changes the account that owns the email even when its username differs`() {
        val code = codeFor("reset-learner@example.test", username = "young.learner")

        val response = reset("reset-learner@example.test", code)

        assertEquals(HttpStatus.OK.value(), response.statusCode(), response.body())
        assertEquals("Better2026!", RecordingKeycloakRegistrationClient.updatedPasswords["young.learner"])
    }

    @Test
    fun `parallel wrong codes are all counted`() {
        val email = "reset-parallel@example.test"
        val code = codeFor(email)

        inParallel((1..5).map { wrong(code, it) }.map { value -> { address: String -> resetPassword(email, value, "Better2026!", address) } })
            .forEach { assertRejected(it) }

        assertRejected(reset(email, code))
    }

    @Test
    fun `the correct code submitted twice at once changes the password once`() {
        val email = "reset-double@example.test"
        val code = codeFor(email)

        val statuses = inParallel(List(2) { { address: String -> resetPassword(email, code, "Better2026!", address) } })
            .map { it.statusCode() }.sorted()

        assertEquals(listOf(HttpStatus.OK.value(), HttpStatus.BAD_REQUEST.value()), statuses)
    }

    @Test
    fun `diagnostics distinguish outcomes without identifying the user`() {
        val logger = LoggerFactory.getLogger(RegistrationService::class.java) as Logger
        val appender = ListAppender<ILoggingEvent>().apply { start() }
        logger.addAppender(appender)
        try {
            val email = "reset-logged@example.test"
            val code = codeFor(email)
            reset(email, code, "12345678")
            repeat(5) { reset(email, wrong(code, it + 1)) }
            val next = codeFor(email)
            reset(email, next)
            repeat(12) { reset(email, next) }

            val text = appender.list.joinToString("\n") { it.formattedMessage }
            listOf("PASSWORD_POLICY", "CODE_INVALID", "ATTEMPTS_EXHAUSTED", "PASSWORD_CHANGED", "CODE_USED", "RATE_LIMITED").forEach {
                assertTrue(text.contains("event=password_reset outcome=$it"), "$it missing in:\n$text")
            }
            listOf(email, code, next, "Better2026!").forEach { assertFalse(text.contains(it), text) }
        } finally {
            logger.detachAppender(appender)
        }
    }

    private fun inParallel(calls: List<(String) -> HttpResponse<String>>): List<HttpResponse<String>> {
        val pool = Executors.newFixedThreadPool(calls.size)
        return try {
            calls.map { call -> nextForwardedFor().let { address -> pool.submit(Callable { call(address) }) } }.map { it.get() }
        } finally {
            pool.shutdown()
        }
    }

    private fun change(email: String, change: (PasswordResetCodeEntity) -> Unit) {
        val row = requireNotNull(resetCodeRepo.findFirstByEmailNormalizedAndStatusOrderByCreatedAtDesc(email, "PENDING"))
        change(row)
        resetCodeRepo.saveAndFlush(row)
    }

    private fun codeFor(email: String, username: String = email): String {
        RecordingKeycloakRegistrationClient.existingUsers[username] = KeycloakRegistrationUser(
            subject = "subject-$username",
            username = username,
            email = email,
            enabled = true,
            emailVerified = true,
        )
        forgotPassword(email)
        return RecordingRegistrationEmailClient.passwordResets.last { it.to == email }.code
    }

    private fun reset(email: String, code: String, password: String = "Better2026!") = resetPassword(email, code, password)

    private fun wrong(code: String, offset: Int): String = ((code.toInt() + offset) % 1_000_000).toString().padStart(6, '0')

    private fun assertRejected(response: HttpResponse<String>, errorCode: String = "RESET_CODE_INVALID") {
        assertEquals(HttpStatus.BAD_REQUEST.value(), response.statusCode(), response.body())
        assertTrue(response.body().contains("\"errorCode\":\"$errorCode\""), response.body())
    }
}
