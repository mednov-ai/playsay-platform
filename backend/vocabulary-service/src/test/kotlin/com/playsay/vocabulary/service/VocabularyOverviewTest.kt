package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.EntryStatus
import com.playsay.vocabulary.dto.VocabularySourceType
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularyOccurrenceEntity
import java.time.Instant
import java.util.UUID
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class VocabularyOverviewTest {
    private val lessonId = UUID.randomUUID()

    @Test
    fun `lesson words lead and recent words fill the five item overview without duplicates`() {
        val lessonNewest = entry("arrive", "прибывать", "2026-07-28T09:05:00Z", lessonId)
        val lessonOlder = entry("journey", "путешествие", "2026-07-28T09:03:00Z", lessonId)
        val recentNewest = entry("ticket", "билет", "2026-07-28T09:04:00Z")
        val recentOlder = entry("platform", "платформа", "2026-07-28T09:02:00Z")
        val oldest = entry("luggage", "багаж", "2026-07-28T09:01:00Z")
        val excluded = entry("delay", "задержка", "2026-07-28T09:00:00Z")

        val overview = selectVocabularyOverview(
            listOf(recentOlder, excluded, lessonOlder, recentNewest, lessonNewest, oldest),
            lessonId,
            5,
        )

        assertEquals(listOf("arrive", "journey"), overview.lessonEntries.map { it.sourceText })
        assertEquals(listOf("ticket", "platform", "luggage"), overview.recentEntries.map { it.sourceText })
    }

    @Test
    fun `overview without lesson words returns the five most recently updated entries`() {
        val entries = (1..6).map { index ->
            entry("word-$index", "translation-$index", "2026-07-28T09:0${index}:00Z")
        }

        val overview = selectVocabularyOverview(entries, lessonId, 5)

        assertEquals(emptyList<String>(), overview.lessonEntries.map { it.sourceText })
        assertEquals(listOf("word-6", "word-5", "word-4", "word-3", "word-2"), overview.recentEntries.map { it.sourceText })
    }

    @Test
    fun `lesson limit returns every lesson word up to two hundred with the total`() {
        val lessonWords = (1..15).map { index -> entry("lesson-$index", "t-$index", minute(index), lessonId) }
        val recent = entry("recent", "r", "2026-07-28T08:00:00Z")

        val overview = selectVocabularyOverview(lessonWords + recent, lessonId, 1, lessonLimit = 200)

        assertEquals(15, overview.lessonEntries.size)
        assertEquals("lesson-15", overview.lessonEntries.first().sourceText)
        assertEquals(15, overview.lessonTotal)
        assertEquals(emptyList<String>(), overview.recentEntries.map { it.sourceText })
    }

    @Test
    fun `lesson limit is capped at two hundred while the total counts every lesson word`() {
        val lessonWords = (1..250).map { index -> entry("lesson-$index", "t-$index", minute(index), lessonId) }

        val overview = selectVocabularyOverview(lessonWords, lessonId, 1, lessonLimit = 1_000)

        assertEquals(200, overview.lessonEntries.size)
        assertEquals(250, overview.lessonTotal)
    }

    @Test
    fun `request without lesson limit keeps the old ten item cap`() {
        val lessonWords = (1..15).map { index -> entry("lesson-$index", "t-$index", minute(index), lessonId) }

        val overview = selectVocabularyOverview(lessonWords, lessonId, 50)

        assertEquals(10, overview.lessonEntries.size)
        assertEquals(15, overview.lessonTotal)
    }

    private fun minute(index: Int): String = Instant.parse("2026-07-28T09:00:00Z").plusSeconds(index * 60L).toString()

    private fun entry(
        source: String,
        translation: String,
        updatedAt: String,
        occurrenceLessonId: UUID? = null,
    ): VocabularyEntryEntity {
        val updated = Instant.parse(updatedAt)
        return VocabularyEntryEntity(
            ownerSubject = "student-subject",
            sourceText = source,
            normalizedSource = source,
            sourceLanguage = "en",
            targetLanguage = "ru",
            translation = translation,
            status = EntryStatus.ACTIVE,
            createdBySubject = "student-subject",
            createdAt = updated,
            updatedAt = updated,
        ).also { entry ->
            if (occurrenceLessonId != null) {
                entry.occurrences += VocabularyOccurrenceEntity(
                    entry = entry,
                    sourceType = VocabularySourceType.LESSON,
                    lessonId = occurrenceLessonId,
                    addedBySubject = "teacher-subject",
                    createdAt = updated,
                )
            }
        }
    }
}
