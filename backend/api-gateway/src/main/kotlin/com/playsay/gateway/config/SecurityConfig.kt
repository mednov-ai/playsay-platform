package com.playsay.gateway.config

import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.convert.converter.Converter
import org.springframework.http.HttpMethod
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.core.GrantedAuthority
import org.springframework.security.core.authority.SimpleGrantedAuthority
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter
import org.springframework.security.oauth2.server.resource.authentication.JwtGrantedAuthoritiesConverter
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher.pathPattern
import org.springframework.security.web.SecurityFilterChain
import com.playsay.gateway.utils.MetaData

@Configuration
class SecurityConfig(
    // No Kotlin default here: a defaulted-only constructor also gets a no-arg overload, which Spring
    // would use, silently dropping the configured guest issuer and mistaking guest tokens for school ones.
    @param:Value("\${playsay.lesson-guest.issuer-uri:}") private val guestIssuer: String,
) {
    @Bean
    fun securityFilterChain(
        http: HttpSecurity,
        staleJwtFilter: StaleJwtFilter,
        lessonGuestRequestFilter: LessonGuestRequestFilter,
    ): SecurityFilterChain =
        http
            .csrf { csrf -> csrf.disable() }
            .authorizeHttpRequests { requests ->
                requests
                    .requestMatchers(
                        "/hello",
                        "/actuator/health",
                        "/actuator/health/**",
                        "/actuator/prometheus",
                        "/error",
                        "/v3/api-docs",
                        "/v3/api-docs.yaml",
                        "/v3/api-docs/**",
                        "/livekit/webhook",
                        "/public/payment-invoices/**",
                        "/payment-webhooks/yookassa",
                        "/webhooks/unisender",
                        "/webhooks/mailjet",
                        "/schedule/lessons/*/collaboration-documents/*/snapshot",
                        "/internal/vocabulary/**",
                        "/internal/whiteboards/*/policy",
                        "/internal/collaboration-documents/*/policy",
                        "/ws/lessons",
                        "/ws/chat",
                    ).permitAll()
                    .requestMatchers(
                        pathPattern(HttpMethod.POST, "/api/registration/start"),
                        pathPattern(HttpMethod.POST, "/api/registration/resend"),
                        pathPattern(HttpMethod.POST, "/api/registration/confirm"),
                        pathPattern(HttpMethod.POST, "/api/registration/forgot-password"),
                        pathPattern(HttpMethod.POST, "/api/registration/reset-password"),
                        pathPattern(HttpMethod.POST, "/api/student-invites/consume"),
                        pathPattern(HttpMethod.POST, "/registration/start"),
                        pathPattern(HttpMethod.POST, "/registration/resend"),
                        pathPattern(HttpMethod.POST, "/registration/confirm"),
                        pathPattern(HttpMethod.POST, "/registration/forgot-password"),
                        pathPattern(HttpMethod.POST, "/registration/reset-password"),
                        pathPattern(HttpMethod.POST, "/student-invites/consume"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/start"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/*/start"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/*/attempts/*/email-code"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/*/attempts/*/email-code/verify"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/*/attempts/*/lobby"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/*/attempts/*/guest"),
                        pathPattern(HttpMethod.POST, "/public/lesson-access/code"),
                        pathPattern(HttpMethod.GET, "/public/lesson-access/*/attempts/*/status"),
                    ).permitAll()
                    .requestMatchers("/worksheet-imports/**").hasAnyRole("TEACHER", "ADMIN")
                    .anyRequest().authenticated()
            }
            .oauth2ResourceServer { resourceServer ->
                resourceServer.jwt { jwt ->
                    jwt.jwtAuthenticationConverter(jwtAuthenticationConverter())
                }
            }
            .addFilterAfter(staleJwtFilter, BearerTokenAuthenticationFilter::class.java)
            .addFilterAfter(lessonGuestRequestFilter, StaleJwtFilter::class.java)
            .build()

    @Bean
    fun jwtAuthenticationConverter(): JwtAuthenticationConverter {
        val scopeConverter = JwtGrantedAuthoritiesConverter()
        val converter = JwtAuthenticationConverter()
        converter.setJwtGrantedAuthoritiesConverter(
            Converter<Jwt, Collection<GrantedAuthority>> { jwt ->
                if (isGuestIssuer(jwt)) {
                    // Guest-realm tokens never carry school roles, even if a realm mapper were misconfigured.
                    return@Converter listOf(SimpleGrantedAuthority(MetaData.Authorities.LESSON_GUEST))
                }
                val authorities = scopeConverter.convert(jwt).orEmpty().toMutableList()
                val realmRoles = jwt.getClaimAsMap("realm_access")
                    ?.get("roles")
                    .asStringCollection()

                realmRoles
                    .filter { role -> role in applicationRoles }
                    .map { role -> SimpleGrantedAuthority("ROLE_$role") }
                    .forEach { authority -> authorities.add(authority) }

                authorities
            },
        )
        return converter
    }

    private fun isGuestIssuer(jwt: Jwt): Boolean =
        guestIssuer.isNotBlank() && jwt.issuer?.toString()?.trimEnd('/') == guestIssuer.trimEnd('/')

    private fun Any?.asStringCollection(): Collection<String> =
        when (this) {
            is Collection<*> -> this.filterIsInstance<String>()
            else -> emptyList()
        }

    private companion object {
        val applicationRoles = setOf("STUDENT", "TEACHER", "ADMIN")
    }
}
