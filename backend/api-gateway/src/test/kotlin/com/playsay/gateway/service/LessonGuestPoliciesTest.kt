package com.playsay.gateway.service

import com.playsay.gateway.config.LessonGuestPathPolicy
import com.playsay.gateway.dto.LessonGuestSettingsRequest
import com.playsay.gateway.dto.LessonGuestSettingsResponse
import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import java.nio.file.Files
import java.nio.file.Path
import java.util.Base64
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LessonGuestPoliciesTest {
    private val lessonId = UUID.fromString("4e4c7b4a-9a5e-4c4b-9d55-0d8a1d1f7a11")
    private val storedGuestColumn = Regex("guestAccessEnabled|guestAutoAdmit|guestMaxCount|guestRequestsClosed")
    private val otherLesson = UUID.fromString("0f0e0d0c-0b0a-4909-8807-060504030201")

    @Test
    fun `guest tokens reach only classroom operations of their own lesson`() {
        assertTrue(LessonGuestPathPolicy.allows("GET", "/api/schedule/lessons/$lessonId", lessonId))
        assertTrue(LessonGuestPathPolicy.allows("POST", "/schedule/lessons/$lessonId/room-token", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("POST", "/schedule/lessons/$otherLesson/room-token", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "/schedule/lessons", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "/schedule/lessons/$lessonId/admissions", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("DELETE", "/schedule/lessons/$lessonId", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "/vocabulary", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "/me", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "/schedule/lessons/$lessonId", null))
    }

    @Test
    fun `guest tokens read material files but never change them`() {
        val files = "/api/materials/$otherLesson/assets"
        assertTrue(LessonGuestPathPolicy.allows("GET", files, lessonId))
        assertTrue(LessonGuestPathPolicy.allows("GET", "$files/$lessonId/content", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", files, null))
        assertFalse(LessonGuestPathPolicy.allows("POST", "$files/images", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("PATCH", "$files/$lessonId", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "$files/$lessonId/html-game-enrichment", lessonId))
        assertFalse(LessonGuestPathPolicy.allows("GET", "/materials/$otherLesson", lessonId))
    }

    @Test
    fun `guest settings enforce limits, auto-admit dependency and the individual lesson rule`() {
        val group = LessonGuestSettingsPolicy.validate(LessonGuestSettingsRequest(true, true, 3), MetaData.LessonTypes.GROUP, 2)
        assertEquals(3, group.maxGuests)
        assertTrue(group.autoAdmit)
        assertEquals(0, LessonGuestSettingsPolicy.validate(LessonGuestSettingsRequest(false), MetaData.LessonTypes.GROUP, 2).maxGuests)
        listOf(
            Triple(LessonGuestSettingsRequest(false, autoAdmit = true), MetaData.LessonTypes.GROUP, 0),
            Triple(LessonGuestSettingsRequest(true, maxGuests = 0), MetaData.LessonTypes.GROUP, 0),
            Triple(LessonGuestSettingsRequest(true, maxGuests = 21), MetaData.LessonTypes.GROUP, 0),
            Triple(LessonGuestSettingsRequest(true, maxGuests = 2), MetaData.LessonTypes.INDIVIDUAL, 0),
            Triple(LessonGuestSettingsRequest(true, autoAdmit = true, maxGuests = 1), MetaData.LessonTypes.INDIVIDUAL, 1),
        ).forEach { (request, type, roster) ->
            assertFailsWith<ProjectResponseException> { LessonGuestSettingsPolicy.validate(request, type, roster) }
        }
        assertEquals(1, LessonGuestSettingsPolicy.validate(LessonGuestSettingsRequest(true, false, 1), MetaData.LessonTypes.INDIVIDUAL, 0).maxGuests)
        assertEquals(1, LessonGuestSettingsPolicy.validate(LessonGuestSettingsRequest(true, false, 1), MetaData.LessonTypes.INDIVIDUAL, 1).maxGuests)
    }

    @Test
    fun `effective mode is open with teacher approval unless the teacher chose otherwise`() {
        fun mode(type: String, roster: Int, configure: LessonEntity.() -> Unit = {}) =
            LessonGuestSettingsPolicy.effective(LessonEntity(type = type).apply(configure), roster)
        fun chosen(auto: Boolean, limit: Int): LessonEntity.() -> Unit = {
            guestAccessEnabled = true
            guestAutoAdmit = auto
            guestMaxCount = limit
        }
        val individual = MetaData.LessonTypes.INDIVIDUAL
        val group = MetaData.LessonTypes.GROUP

        assertEquals(LessonGuestSettingsResponse(true, false, 1), mode(individual, 1))
        assertEquals(LessonGuestSettingsResponse(true, false, 1), mode(individual, 1, chosen(auto = true, limit = 1)))
        assertEquals(LessonGuestSettingsResponse(true, false, 1), mode(individual, 0))
        assertEquals(LessonGuestSettingsResponse(true, true, 1), mode(individual, 0, chosen(auto = true, limit = 1)))
        assertEquals(LessonGuestSettingsResponse(true, false, 20), mode(group, 2))
        assertEquals(LessonGuestSettingsResponse(true, false, 4), mode(group, 2, chosen(auto = false, limit = 4)))
        assertEquals(LessonGuestSettingsResponse(true, true, 4), mode(group, 2, chosen(auto = true, limit = 4)))
        listOf(individual, group).forEach { type ->
            assertEquals(LessonGuestSettingsResponse(false, false, 0), mode(type, 0) { guestRequestsClosed = true })
        }
    }

    @Test
    fun `an edit without guest settings keeps a refusal and fits a choice to the new roster`() {
        val refused = LessonEntity(type = MetaData.LessonTypes.GROUP, guestRequestsClosed = true)
        LessonGuestSettingsPolicy.update(refused, null, 2)
        assertTrue(refused.guestRequestsClosed)

        val narrowed = LessonEntity(type = MetaData.LessonTypes.GROUP, guestAccessEnabled = true, guestAutoAdmit = true, guestMaxCount = 5)
        narrowed.type = MetaData.LessonTypes.INDIVIDUAL
        LessonGuestSettingsPolicy.update(narrowed, null, 1)
        assertEquals(LessonGuestSettingsResponse(true, false, 1), LessonGuestSettingsPolicy.effective(narrowed, 1))
        assertFalse(narrowed.guestAccessEnabled)
    }

    @Test
    fun `stored guest columns are read only through the effective mode`() {
        val sources = Path.of("src/main/kotlin")
        val offenders = Files.walk(sources).use { files ->
            files.filter { it.toString().endsWith(".kt") && it.fileName.toString() !in setOf("LessonGuestSettingsPolicy.kt", "LessonEntity.kt") }
                .filter { file -> storedGuestColumn.containsMatchIn(Files.readString(file)) }
                .map { it.fileName.toString() }
                .toList()
        }
        assertEquals(emptyList(), offenders)
    }

    @Test
    fun `guest names are normalised and bounded`() {
        assertEquals("Маша Иванова", LessonGuestNamePolicy.normalize("  Маша \n\t Иванова "))
        assertEquals("a b", LessonGuestNamePolicy.normalize("a\u0000b"))
        assertNull(LessonGuestNamePolicy.normalize("   "))
        assertNull(LessonGuestNamePolicy.normalize("x".repeat(61)))
        assertEquals("<b>", LessonGuestNamePolicy.normalize("<b>"))
    }

    @Test
    fun `lesson codes are ten unambiguous characters and tolerate typing mistakes`() {
        val tokens = LessonAccessTokenService(Base64.getEncoder().encodeToString(ByteArray(32) { 7 }), "https://issuer.example", 1)
        val code = tokens.deriveCode(lessonId, 1)
        assertEquals(10, code.length)
        assertTrue(code.all { it in LessonCodeFormat.ALPHABET })
        assertNotEquals(code, tokens.deriveCode(lessonId, 2))
        assertNotEquals(code, tokens.deriveCode(otherLesson, 1))
        val typed = LessonCodeFormat.display(code).lowercase().replace('0', 'o').replace('1', 'l')
        assertEquals(code, LessonCodeFormat.normalize(" $typed "))
        assertTrue(tokens.matchesCode(requireNotNull(LessonCodeFormat.normalize(typed)), lessonId, 1, 1))
        assertNull(LessonCodeFormat.normalize("ABCDE-FGHJ"))
        assertNull(LessonCodeFormat.normalize("ABCDE-FGHJU"))
    }
}
