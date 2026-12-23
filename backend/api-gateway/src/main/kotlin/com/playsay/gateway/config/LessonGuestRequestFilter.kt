package com.playsay.gateway.config

import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.utils.MetaData
import com.playsay.gateway.utils.guestLessonId
import com.playsay.gateway.utils.isLessonGuest
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import java.util.UUID
import org.springframework.http.HttpStatus
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Component
import org.springframework.web.filter.OncePerRequestFilter

/**
 * Deny-by-default boundary for lesson-guest tokens. A guest may only call the classroom operations
 * of the lesson bound into its token; every other endpoint is rejected before any controller runs.
 * Lesson admission, window and kick state are decided afterwards by [com.playsay.gateway.service.LessonAccessDecision].
 */
@Component
class LessonGuestRequestFilter(
    private val appUserRepo: AppUserRepo,
) : OncePerRequestFilter() {
    override fun doFilterInternal(request: HttpServletRequest, response: HttpServletResponse, filterChain: FilterChain) {
        val authentication = SecurityContextHolder.getContext().authentication as? JwtAuthenticationToken
        if (authentication != null) {
            val subject = authentication.token.subject.orEmpty()
            val account = appUserRepo.findByKeycloakSubject(subject)
            val guestToken = authentication.isLessonGuest()
            val guestAccount = account?.accountKind == MetaData.AccountKinds.LESSON_GUEST
            if (guestToken != guestAccount && (guestToken || account != null)) {
                reject(response)
                return
            }
            if (guestToken && !LessonGuestPathPolicy.allows(request.method, request.servletPath.ifEmpty { request.requestURI }, authentication.guestLessonId())) {
                reject(response)
                return
            }
        }
        filterChain.doFilter(request, response)
    }

    private fun reject(response: HttpServletResponse) {
        SecurityContextHolder.clearContext()
        response.sendError(HttpStatus.FORBIDDEN.value())
    }
}

object LessonGuestPathPolicy {
    private val lessonScoped = listOf(
        "GET" to Regex("^/schedule/lessons/([^/]+)$"),
        "POST" to Regex("^/schedule/lessons/([^/]+)/room-token$"),
        "POST" to Regex("^/schedule/lessons/([^/]+)/translation-session$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/material$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/material-submission$"),
        "PUT" to Regex("^/schedule/lessons/([^/]+)/material-submission$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/material-annotation$"),
        "PUT" to Regex("^/schedule/lessons/([^/]+)/material-annotation$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/whiteboard$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/whiteboards$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/whiteboards/[^/]+$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/game-launches/current$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/game-launches/[^/]+/document$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/game-launches/[^/]+/content$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/collaboration-documents/current$"),
        "POST" to Regex("^/schedule/lessons/([^/]+)/collaboration-documents/current$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/collaboration-documents/parallel-current$"),
        "PUT" to Regex("^/schedule/lessons/([^/]+)/collaboration-documents$"),
        "GET" to Regex("^/schedule/lessons/([^/]+)/collaboration-documents/[^/]+/snapshot$"),
        "POST" to Regex("^/schedule/lessons/([^/]+)/collaboration-documents/[^/]+/token$"),
    )

    /**
     * Read-only files of a material. The path has no lesson, so
     * [com.playsay.gateway.service.MaterialReadAccessPolicy] limits a guest to the material of the token's lesson.
     */
    private val materialFiles = Regex("^/materials/[^/]+/assets(/[^/]+/content)?$")

    fun allows(method: String, path: String, tokenLessonId: UUID?): Boolean {
        if (tokenLessonId == null) return false
        val normalized = path.removePrefix("/api").trimEnd('/').ifEmpty { "/" }
        if (method.equals("GET", ignoreCase = true) && materialFiles.matches(normalized)) return true
        return lessonScoped.any { (allowedMethod, pattern) ->
            allowedMethod.equals(method, ignoreCase = true) &&
                pattern.matchEntire(normalized)?.groupValues?.get(1) == tokenLessonId.toString()
        }
    }
}
