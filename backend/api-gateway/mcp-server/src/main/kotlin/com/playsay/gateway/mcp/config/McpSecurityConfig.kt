package com.playsay.gateway.mcp.config

import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.annotation.Order
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.config.http.SessionCreationPolicy
import org.springframework.security.web.SecurityFilterChain

@Configuration
class McpSecurityConfig {
    // The RPC controller verifies each opaque credential before reading the bounded request.
    // Never pass a teacher credential to the school's JWT decoder or create a login session.
    @Bean
    @Order(1)
    fun teacherMcpChain(http: HttpSecurity): SecurityFilterChain = http
        .securityMatcher("/mcp")
        .sessionManagement { it.sessionCreationPolicy(SessionCreationPolicy.STATELESS) }
        .csrf { it.disable() }.requestCache { it.disable() }
        .authorizeHttpRequests { it.anyRequest().permitAll() }
        .build()
}
