package com.playsay.registration.service

import com.playsay.registration.entity.PasswordResetCodeEntity
import com.playsay.registration.entity.PendingRegistrationEntity
import com.playsay.registration.repo.PasswordResetCodeRepo
import com.playsay.registration.repo.PendingRegistrationRepo
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.time.Clock
import java.time.Instant
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException

@Service
class RegistrationService(
    private val repo: PendingRegistrationRepo,
    private val passwordResetCodeRepo: PasswordResetCodeRepo,
    private val keycloak: KeycloakRegistrationClient,
    private val emailClient: RegistrationEmailClient,
    private val tokenService: RegistrationTokenService,
    private val passwordPolicy: PasswordPolicy,
    private val rateLimiter: InMemoryRegistrationRateLimiter,
    private val clock: Clock,
    @param:Value("\${playsay.registration.public-base-url}") private val publicBaseUrl: String,
    @param:Value("\${playsay.registration.token-ttl-hours}") private val tokenTtlHours: Long,
    @param:Value("\${playsay.registration.resend-cooldown-seconds}") private val resendCooldownSeconds: Long,
    @param:Value("\${playsay.registration.password-reset-code-ttl-minutes}") private val passwordResetCodeTtlMinutes: Long,
    @param:Value("\${playsay.registration.password-reset-max-attempts}") private val passwordResetMaxAttempts: Int,
) {
    private val logger = LoggerFactory.getLogger(RegistrationService::class.java)
    private val resetCodeRandom = SecureRandom()
    private val returnToPolicy = ReturnToUrlPolicy()

    @Transactional
    fun start(command: StartRegistrationCommand): RegistrationResult {
        val email = command.email.normalizedEmail()
        passwordPolicy.requireValid(command.password, email, command.displayName)
        rateLimiter.check(email, command.remoteAddress)

        val existing = repo.findFirstByEmailNormalizedAndStatusOrderByCreatedAtDesc(email, registrationStatusPending)
        val now = Instant.now(clock)
        if (existing != null) {
            if (existing.emailSentAt?.plusSeconds(resendCooldownSeconds)?.isAfter(now) == true) {
                return RegistrationResult(status = registrationStatusCheckEmail)
            }
            return refreshPendingRegistrationEmail(
                pending = existing,
                displayName = command.displayName,
                locale = command.locale,
                returnTo = command.returnTo,
                now = now,
            )
        }

        val token = tokenService.newToken()
        val pending = PendingRegistrationEntity(
            id = UUID.randomUUID(),
            emailNormalized = email,
            emailOriginal = command.email.trim(),
            displayName = clean(command.displayName, 120),
            locale = command.locale.normalizedLocale(),
            returnTo = allowedReturnTo(command.returnTo),
            tokenHash = tokenService.hash(token),
            status = registrationStatusPending,
            keycloakCreated = true,
            requestedAt = now,
            emailSentAt = now,
            expiresAt = now.plusSeconds(tokenTtlHours * 3600),
            createdAt = now,
            updatedAt = now,
        )

        val profileName = keycloakProfileName(email, pending.displayName)
        val created = keycloak.createDisabledUser(
            KeycloakUserCreateCommand(
                username = email,
                email = email,
                password = command.password,
                firstName = profileName.firstName,
                lastName = profileName.lastName,
                enabled = false,
                emailVerified = false,
            ),
        )
        if (!created) {
            val user = keycloak.findUserByEmail(email)
            if (user?.enabled == false) {
                keycloak.updatePassword(email, command.password)
                repo.saveAndFlush(pending)
                emailClient.sendRegistrationConfirmation(pending.toEmailCommand(token))
                return RegistrationResult(status = registrationStatusCheckEmail)
            }
            sendPasswordResetForActiveUser(
                email = email,
                emailOriginal = command.email.trim(),
                displayName = clean(command.displayName, 120),
                locale = command.locale.normalizedLocale(),
                returnTo = allowedReturnTo(command.returnTo),
                now = now,
            )
            return RegistrationResult(status = registrationStatusCheckEmail)
        }
        repo.saveAndFlush(pending)
        emailClient.sendRegistrationConfirmation(pending.toEmailCommand(token))
        return RegistrationResult(status = registrationStatusCheckEmail)
    }

    @Transactional
    fun resend(command: ResendRegistrationCommand): RegistrationResult {
        val email = command.email.normalizedEmail()
        rateLimiter.check(email, command.remoteAddress)
        val now = Instant.now(clock)
        val existing = repo.findFirstByEmailNormalizedAndStatusOrderByCreatedAtDesc(email, registrationStatusPending)
            ?: return RegistrationResult(status = registrationStatusCheckEmail)

        if (existing.emailSentAt?.plusSeconds(resendCooldownSeconds)?.isAfter(now) == true) {
            return RegistrationResult(status = registrationStatusCheckEmail)
        }

        return refreshPendingRegistrationEmail(
            pending = existing,
            displayName = null,
            locale = command.locale,
            returnTo = command.returnTo,
            now = now,
        )
    }

    @Transactional
    fun confirm(token: String): RegistrationResult {
        val pending = repo.findByTokenHash(tokenService.hash(token.trim()))
            ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid registration token.")
        if (pending.status == registrationStatusConfirmed) {
            return RegistrationResult(
                status = registrationStatusConfirmed,
                continueUrl = allowedReturnTo(pending.returnTo),
            )
        }
        if (pending.status != registrationStatusPending) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid registration token.")
        }
        val now = Instant.now(clock)
        if (pending.expiresAt.isBefore(now)) {
            pending.status = registrationStatusExpired
            pending.updatedAt = now
            repo.saveAndFlush(pending)
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Registration token expired.")
        }

        keycloak.enableVerifiedUser(pending.emailNormalized)
        keycloak.assignRealmRole(pending.emailNormalized, studentRole)
        pending.status = registrationStatusConfirmed
        pending.confirmedAt = now
        pending.updatedAt = now
        pending.returnTo = allowedReturnTo(pending.returnTo)
        repo.saveAndFlush(pending)
        return RegistrationResult(status = registrationStatusConfirmed, continueUrl = pending.returnTo)
    }

    @Transactional
    fun forgotPassword(command: ForgotPasswordCommand): RegistrationResult {
        val email = command.email.normalizedEmail()
        rateLimiter.check(email, command.remoteAddress)
        val now = Instant.now(clock)
        val outcome = try {
            sendPasswordResetForActiveUser(
                email = email,
                emailOriginal = command.email.trim(),
                displayName = null,
                locale = command.locale.normalizedLocale(),
                returnTo = allowedReturnTo(command.returnTo),
                now = now,
            )
        } catch (failure: PasswordResetEmailDeliveryException) {
            logger.warn(
                "event=password_reset_request outcome=EMAIL_DELIVERY_FAILED exceptionClass={}",
                failure.deliveryExceptionClass,
            )
            throw failure
        }
        logger.info("event=password_reset_request outcome={}", outcome)
        return RegistrationResult(status = registrationStatusCheckEmail)
    }

    /** A rejection must commit: rolling it back would also undo the attempt it has just counted. */
    @Transactional(noRollbackFor = [PasswordResetRejectedException::class])
    fun resetPassword(command: ResetPasswordCommand): RegistrationResult {
        val email = command.email.normalizedEmail()
        try {
            rateLimiter.check(email, command.remoteAddress)
        } catch (limited: ResponseStatusException) {
            logger.info(passwordResetLog, "RATE_LIMITED")
            throw limited
        }
        val violations = passwordPolicy.validate(command.newPassword, email)
        if (violations.isNotEmpty()) rejectPasswordReset(PasswordResetRejection.PASSWORD_POLICY, violations)

        val now = Instant.now(clock)
        val codeHash = passwordResetCodeHash(email, command.code)
        val resetCode = passwordResetCodeRepo.lockByEmailNormalizedAndStatus(email, passwordResetStatusPending).firstOrNull()
        checkPasswordResetCode(resetCode, email, codeHash, now)?.let { rejectPasswordReset(it) }

        val user = keycloak.findUserByEmail(email)?.takeIf { it.enabled }
            ?: rejectPasswordReset(PasswordResetRejection.ACCOUNT_NOT_ACTIVE)
        keycloak.updatePasswordBySubject(user.subject, command.newPassword)
        requireNotNull(resetCode).apply {
            status = passwordResetStatusConsumed
            consumedAt = now
            updatedAt = now
        }.let(passwordResetCodeRepo::saveAndFlush)
        logger.info(passwordResetLog, "PASSWORD_CHANGED")
        return RegistrationResult(status = registrationStatusPasswordReset)
    }

    /** Null when the code is the current one; otherwise counts the failure against the current code. */
    private fun checkPasswordResetCode(
        current: PasswordResetCodeEntity?,
        email: String,
        codeHash: String,
        now: Instant,
    ): PasswordResetRejection? {
        val expired = current?.expiresAt?.isBefore(now) == true
        if (current != null && !expired && current.codeHash == codeHash && current.attempts < passwordResetMaxAttempts) return null
        if (current != null) {
            current.attempts += 1
            current.updatedAt = now
            if (expired || current.attempts >= passwordResetMaxAttempts) current.status = passwordResetStatusExpired
            passwordResetCodeRepo.saveAndFlush(current)
        }
        return when {
            passwordResetCodeRepo.existsByEmailNormalizedAndCodeHashAndStatus(email, codeHash, passwordResetStatusConsumed) ->
                PasswordResetRejection.CODE_USED
            expired -> PasswordResetRejection.CODE_EXPIRED
            current?.status == passwordResetStatusExpired -> PasswordResetRejection.ATTEMPTS_EXHAUSTED
            else -> PasswordResetRejection.CODE_INVALID
        }
    }

    private fun rejectPasswordReset(rejection: PasswordResetRejection, violations: List<String> = emptyList()): Nothing {
        logger.info(passwordResetLog, rejection)
        throw PasswordResetRejectedException(rejection, violations)
    }

    private fun refreshPendingRegistrationEmail(
        pending: PendingRegistrationEntity,
        displayName: String?,
        locale: String?,
        returnTo: String?,
        now: Instant,
    ): RegistrationResult {
        val token = tokenService.newToken()
        pending.tokenHash = tokenService.hash(token)
        pending.displayName = clean(displayName, 120) ?: pending.displayName
        pending.locale = locale.normalizedLocale()
        pending.returnTo = allowedReturnTo(returnTo) ?: pending.returnTo
        pending.emailSentAt = now
        pending.expiresAt = now.plusSeconds(tokenTtlHours * 3600)
        pending.updatedAt = now
        repo.saveAndFlush(pending)
        emailClient.sendRegistrationConfirmation(pending.toEmailCommand(token))
        return RegistrationResult(status = registrationStatusCheckEmail)
    }

    private fun sendPasswordResetForActiveUser(
        email: String,
        emailOriginal: String,
        displayName: String?,
        locale: String,
        returnTo: String?,
        now: Instant,
    ): PasswordResetRequestOutcome {
        val user = keycloak.findUserByEmail(email)
        if (user?.enabled != true) {
            return PasswordResetRequestOutcome.ACCOUNT_NOT_ACTIVE
        }

        val latest = passwordResetCodeRepo
            .findFirstByEmailNormalizedAndStatusOrderByCreatedAtDesc(email, passwordResetStatusPending)
        if (latest != null) {
            if (latest.expiresAt.isBefore(now)) {
                latest.status = passwordResetStatusExpired
                latest.updatedAt = now
                passwordResetCodeRepo.saveAndFlush(latest)
            } else if (latest.emailSentAt?.plusSeconds(resendCooldownSeconds)?.isAfter(now) == true) {
                return PasswordResetRequestOutcome.COOLDOWN
            } else {
                refreshPasswordResetCode(latest, displayName, locale, returnTo, now)
                return PasswordResetRequestOutcome.CODE_SENT
            }
        }

        val code = newPasswordResetCode()
        val resetCode = PasswordResetCodeEntity(
            id = UUID.randomUUID(),
            emailNormalized = email,
            emailOriginal = emailOriginal,
            displayName = displayName,
            locale = locale,
            returnTo = returnTo,
            codeHash = passwordResetCodeHash(email, code),
            status = passwordResetStatusPending,
            attempts = 0,
            requestedAt = now,
            emailSentAt = now,
            expiresAt = now.plusSeconds(passwordResetCodeTtlMinutes * 60),
            createdAt = now,
            updatedAt = now,
        )
        passwordResetCodeRepo.saveAndFlush(resetCode)
        sendPasswordResetEmail(resetCode.toEmailCommand(code))
        return PasswordResetRequestOutcome.CODE_SENT
    }

    private fun refreshPasswordResetCode(
        resetCode: PasswordResetCodeEntity,
        displayName: String?,
        locale: String,
        returnTo: String?,
        now: Instant,
    ) {
        val code = newPasswordResetCode()
        resetCode.displayName = displayName ?: resetCode.displayName
        resetCode.locale = locale
        resetCode.returnTo = returnTo ?: resetCode.returnTo
        resetCode.codeHash = passwordResetCodeHash(resetCode.emailNormalized, code)
        resetCode.attempts = 0
        resetCode.emailSentAt = now
        resetCode.expiresAt = now.plusSeconds(passwordResetCodeTtlMinutes * 60)
        resetCode.updatedAt = now
        passwordResetCodeRepo.saveAndFlush(resetCode)
        sendPasswordResetEmail(resetCode.toEmailCommand(code))
    }

    private fun sendPasswordResetEmail(command: PasswordResetEmailCommand) {
        try {
            emailClient.sendPasswordResetCode(command)
        } catch (failure: RuntimeException) {
            throw PasswordResetEmailDeliveryException(failure.javaClass.simpleName)
        }
    }

    private fun PendingRegistrationEntity.toEmailCommand(token: String): RegistrationEmailCommand =
        RegistrationEmailCommand(
            to = emailNormalized,
            displayName = displayName,
            locale = locale,
            confirmationUrl = "${publicBaseUrl.trimEnd('/')}/register/confirm?token=$token",
            idempotencyKey = "registration:$id:$tokenHash",
            replayUntil = expiresAt,
        )

    private fun PasswordResetCodeEntity.toEmailCommand(code: String): PasswordResetEmailCommand =
        PasswordResetEmailCommand(
            to = emailNormalized,
            displayName = displayName,
            locale = locale,
            code = code,
            expiresMinutes = passwordResetCodeTtlMinutes,
            resetUrl = "${publicBaseUrl.trimEnd('/')}/reset-password?email=${URLEncoder.encode(emailNormalized, StandardCharsets.UTF_8)}",
            idempotencyKey = "password-reset:$id:$codeHash",
            replayUntil = expiresAt,
        )

    private fun newPasswordResetCode(): String =
        resetCodeRandom.nextInt(1_000_000).toString().padStart(6, '0')

    private fun passwordResetCodeHash(email: String, code: String): String =
        tokenService.hash("$email:${code.trim()}")

    private fun String.normalizedEmail(): String =
        trim().lowercase().takeIf { it.isNotBlank() }
            ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Email is required.")

    private fun String?.normalizedLocale(): String =
        when (this?.trim()?.lowercase()?.substringBefore("-")) {
            "en" -> "en"
            "de" -> "de"
            "fr" -> "fr"
            else -> "ru"
        }

    private fun clean(value: String?, maxLength: Int): String? {
        val cleaned = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (cleaned.length > maxLength) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Field is too long.")
        }
        return cleaned
    }

    private fun allowedReturnTo(value: String?): String? =
        returnToPolicy.allow(clean(value, 1024))

    private fun keycloakProfileName(email: String, displayName: String?): KeycloakProfileName {
        val normalized = displayName
            ?.trim()
            ?.replace(Regex("\\s+"), " ")
            ?.takeIf { it.isNotBlank() }
            ?: email.substringBefore("@").takeIf { it.isNotBlank() }
            ?: "student"
        val parts = normalized.split(" ", limit = 2)
        return KeycloakProfileName(
            firstName = parts.first().take(keycloakNameMaxLength),
            lastName = parts.getOrNull(1)?.takeIf { it.isNotBlank() }?.take(keycloakNameMaxLength),
        )
    }

    private data class KeycloakProfileName(
        val firstName: String,
        val lastName: String?,
    )

    private companion object {
        const val registrationStatusPending = "PENDING"
        const val registrationStatusConfirmed = "CONFIRMED"
        const val registrationStatusExpired = "EXPIRED"
        const val registrationStatusCheckEmail = "CHECK_EMAIL"
        const val registrationStatusPasswordReset = "PASSWORD_RESET"
        const val passwordResetStatusPending = "PENDING"
        const val passwordResetStatusConsumed = "CONSUMED"
        const val passwordResetStatusExpired = "EXPIRED"
        const val studentRole = "STUDENT"
        const val keycloakNameMaxLength = 255
        const val passwordResetLog = "event=password_reset outcome={}"
    }
}

private class PasswordResetEmailDeliveryException(
    val deliveryExceptionClass: String,
) : RuntimeException("Password reset email delivery failed.")
