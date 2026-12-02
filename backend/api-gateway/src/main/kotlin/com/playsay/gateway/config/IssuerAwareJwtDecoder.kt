package com.playsay.gateway.config

import com.nimbusds.jwt.JWTParser
import com.playsay.gateway.utils.LESSON_GUEST_ACCOUNT_KIND
import com.playsay.gateway.utils.LESSON_GUEST_ACCOUNT_KIND_CLAIM
import com.playsay.gateway.utils.LESSON_GUEST_LESSON_CLAIM
import java.util.UUID
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator
import org.springframework.security.oauth2.core.OAuth2Error
import org.springframework.security.oauth2.core.OAuth2TokenValidator
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult
import org.springframework.security.oauth2.jwt.BadJwtException
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.jwt.JwtDecoder
import org.springframework.security.oauth2.jwt.JwtValidators
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder

/**
 * Accepts the school realm and, when configured, the isolated lesson-guest realm of the same
 * environment. The unverified `iss` only selects which issuer-pinned decoder verifies the token;
 * an unknown issuer is rejected before any signature work.
 */
class IssuerAwareJwtDecoder(
    private val decoders: Map<String, JwtDecoder>,
) : JwtDecoder {
    override fun decode(token: String): Jwt {
        val issuer = runCatching { JWTParser.parse(token).jwtClaimsSet.issuer }.getOrNull()
            ?.trimEnd('/')
            ?: throw BadJwtException("Token issuer is missing.")
        val decoder = decoders[issuer] ?: throw BadJwtException("Token issuer is not trusted.")
        return decoder.decode(token)
    }
}

@Configuration
class JwtDecoderConfig(
    @param:Value("\${spring.security.oauth2.resourceserver.jwt.issuer-uri}") private val primaryIssuer: String,
    @param:Value("\${spring.security.oauth2.resourceserver.jwt.jwk-set-uri}") private val primaryJwkSetUri: String,
    @param:Value("\${playsay.lesson-guest.issuer-uri:}") private val guestIssuer: String,
    @param:Value("\${playsay.lesson-guest.jwk-set-uri:}") private val guestJwkSetUri: String,
) {
    @Bean
    fun jwtDecoder(): JwtDecoder {
        val primary = NimbusJwtDecoder.withJwkSetUri(primaryJwkSetUri).build().apply {
            setJwtValidator(JwtValidators.createDefaultWithIssuer(primaryIssuer))
        }
        val decoders = linkedMapOf<String, JwtDecoder>(primaryIssuer.trimEnd('/') to primary)
        if (guestIssuer.isNotBlank() && guestJwkSetUri.isNotBlank()) {
            require(guestIssuer.trimEnd('/') != primaryIssuer.trimEnd('/')) { "Lesson guest issuer must differ from the school issuer." }
            decoders[guestIssuer.trimEnd('/')] = NimbusJwtDecoder.withJwkSetUri(guestJwkSetUri).build().apply {
                setJwtValidator(
                    DelegatingOAuth2TokenValidator(
                        JwtValidators.createDefaultWithIssuer(guestIssuer),
                        LessonGuestClaimsValidator(),
                    ),
                )
            }
        }
        return IssuerAwareJwtDecoder(decoders)
    }
}

/** A guest-realm token is usable only when it names its account kind and exactly one lesson. */
class LessonGuestClaimsValidator : OAuth2TokenValidator<Jwt> {
    override fun validate(token: Jwt): OAuth2TokenValidatorResult {
        val kind = token.getClaimAsString(LESSON_GUEST_ACCOUNT_KIND_CLAIM)
        val lesson = token.getClaimAsString(LESSON_GUEST_LESSON_CLAIM)
            ?.let { value -> runCatching { UUID.fromString(value) }.getOrNull() }
        return if (kind == LESSON_GUEST_ACCOUNT_KIND && lesson != null && !token.subject.isNullOrBlank()) {
            OAuth2TokenValidatorResult.success()
        } else {
            OAuth2TokenValidatorResult.failure(OAuth2Error("invalid_token", "Lesson guest token claims are invalid.", null))
        }
    }
}
