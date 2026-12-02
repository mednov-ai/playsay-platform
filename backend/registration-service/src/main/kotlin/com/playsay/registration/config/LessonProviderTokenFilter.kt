package com.playsay.registration.config

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Component
import org.springframework.web.filter.OncePerRequestFilter

@Component
class LessonProviderTokenFilter(
    @param:Value("\${playsay.registration.lesson-auth.provider-token:}") private val expectedToken: String,
    @param:Value("\${playsay.registration.lesson-guest.provider-token:}") private val guestToken: String = "",
) : OncePerRequestFilter() {
    override fun shouldNotFilter(request: HttpServletRequest): Boolean = !request.requestURI.startsWith(providerPrefix)

    override fun doFilterInternal(request: HttpServletRequest, response: HttpServletResponse, filterChain: FilterChain) {
        val presented = request.getHeader(providerTokenHeader).orEmpty()
        val userProvider = matches(expectedToken, presented)
        val guestProvider = matches(guestToken, presented)
        if (userProvider || guestProvider) {
            // The guest realm's authenticator holds its own token and may only redeem guest assertions (and vice versa).
            if (userProvider != guestProvider) {
                request.setAttribute(PROVIDER_ACCOUNT_KIND_ATTRIBUTE, if (guestProvider) "LESSON_GUEST" else "USER")
            }
        } else {
            response.sendError(if (expectedToken.isBlank()) HttpStatus.SERVICE_UNAVAILABLE.value() else HttpStatus.UNAUTHORIZED.value())
            return
        }
        filterChain.doFilter(request, response)
    }

    private fun matches(expected: String, presented: String): Boolean =
        expected.isNotBlank() && MessageDigest.isEqual(
            expected.toByteArray(StandardCharsets.UTF_8),
            presented.toByteArray(StandardCharsets.UTF_8),
        )

    companion object {
        const val PROVIDER_ACCOUNT_KIND_ATTRIBUTE = "playsay.lessonProviderAccountKind"
        private const val providerPrefix = "/api/provider/lesson-auth/"
        private const val providerTokenHeader = "X-PlaySay-Lesson-Provider-Token"
    }
}
