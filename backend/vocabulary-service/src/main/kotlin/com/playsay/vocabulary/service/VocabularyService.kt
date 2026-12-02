package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.*
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularyOccurrenceEntity
import com.playsay.vocabulary.mapper.toResponse
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import com.playsay.vocabulary.repo.VocabularyUserRepo
import com.playsay.vocabulary.realtime.VocabularyEntryChangedEvent
import com.playsay.vocabulary.util.lexicalSenseKey
import com.playsay.vocabulary.util.normalizeLexicalText
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException
import java.time.Instant
import java.util.Locale
import java.util.UUID
import org.springframework.context.ApplicationEventPublisher

@Service
class VocabularyService(
    private val entries: VocabularyEntryRepo,
    private val users: VocabularyUserRepo,
    private val access: VocabularyAccessService,
    private val translationProvider: TranslationProvider,
    private val lexicalIdentity: VocabularyLexicalIdentityService,
    private val eventPublisher: ApplicationEventPublisher,
) {
    fun suggest(subject: String, request: TranslationSuggestionRequest): TranslationSuggestionResponse {
        val languages = languages(subject, request.sourceLanguage, request.targetLanguage)
        return translationProvider.suggest(
            cleanSource(request.sourceText),
            languages.first,
            languages.second,
            request.context?.trim()?.takeIf(String::isNotEmpty),
            request.instruction?.trim()?.takeIf(String::isNotEmpty),
            request.previousTranslations.map(String::trim).filter(String::isNotEmpty).distinct().take(8),
        )
    }

    @Transactional
    fun create(subject: String, request: CreateVocabularyEntryRequest): VocabularyEntryResponse {
        val ownerSubject = access.requireOwnerAccess(
            subject,
            request.ownerSubject?.trim()?.takeIf(String::isNotEmpty) ?: subject,
            request.lessonId,
        )
        val sourceText = cleanSource(request.sourceText)
        val languages = languages(ownerSubject, request.sourceLanguage, request.targetLanguage)
        val normalized = normalizeLexicalText(sourceText, 240)
        val now = Instant.now()
        val requestedTranslation = request.translation?.trim()?.takeIf(String::isNotEmpty)
        val resolved = lexicalIdentity.resolveLearnerContent(
            ownerSubject = ownerSubject,
            actorSubject = subject,
            sourceText = sourceText,
            sourceLanguage = languages.first,
            targetLanguage = languages.second,
            translation = requestedTranslation,
            partOfSpeech = request.partOfSpeech,
            example = request.example,
            exampleTranslation = request.exampleTranslation,
        )
        val sameSource = entries.findAllByOwnerSubjectAndNormalizedSourceAndSourceLanguageAndTargetLanguageOrderByUpdatedAtDesc(
            ownerSubject,
            normalized,
            languages.first,
            languages.second,
        )
        val existing = resolved?.let { content -> entries.findByOwnerSubjectAndLexicalSenseId(ownerSubject, content.sense.id) }
            ?: sameSource.firstOrNull { candidate ->
                candidate.lexicalSenseId == null &&
                    lexicalSenseKey(sourceText, languages.first, languages.second, candidate.translation, candidate.partOfSpeech) ==
                    lexicalSenseKey(sourceText, languages.first, languages.second, requestedTranslation, request.partOfSpeech)
            }
        val entry = existing
            ?: VocabularyEntryEntity(ownerSubject = ownerSubject, sourceText = sourceText, normalizedSource = normalized, sourceLanguage = languages.first, targetLanguage = languages.second, createdBySubject = subject, createdAt = now, updatedAt = now)
        requestedTranslation?.let { entry.translation = it }
        entry.partOfSpeech = request.partOfSpeech?.trim()?.takeIf { it.isNotEmpty() } ?: entry.partOfSpeech
        entry.example = request.example?.trim()?.takeIf { it.isNotEmpty() } ?: entry.example
        entry.exampleTranslation = request.exampleTranslation?.trim()?.takeIf { it.isNotEmpty() } ?: entry.exampleTranslation
        entry.translationState = request.translationState ?: if (entry.translation != null) TranslationState.SUGGESTED else entry.translationState
        entry.status = EntryStatus.ACTIVE
        resolved?.let { content ->
            entry.lexicalSenseId = content.sense.id
            entry.lexicalContentRevisionId = content.content.id
        }
        entry.updatedAt = now
        entry.occurrences.add(
            VocabularyOccurrenceEntity(
                entry = entry,
                sourceType = request.sourceType,
                lessonId = request.lessonId,
                assignmentId = request.assignmentId,
                materialId = request.materialId,
                courseId = request.courseId,
                blockId = request.blockId?.trim(),
                sourceRevision = request.sourceRevision?.trim(),
                context = request.context?.trim(),
                addedBySubject = subject,
                createdAt = now,
            ),
        )
        val response = entries.save(entry).toResponse()
        eventPublisher.publishEvent(
            VocabularyEntryChangedEvent(
                type = if (existing == null) "vocabulary.entry.created" else "vocabulary.entry.updated",
                ownerSubject = ownerSubject,
                lessonId = request.lessonId,
                actorSubject = subject,
                entry = response,
            ),
        )
        return response
    }

    @Transactional(readOnly = true)
    fun list(
        subject: String,
        query: String?,
        ownerSubject: String? = null,
        lessonId: UUID? = null,
    ): List<VocabularyEntryResponse> {
        val owner = access.requireOwnerAccess(
            subject,
            ownerSubject?.trim()?.takeIf(String::isNotEmpty) ?: subject,
            lessonId,
        )
        return entries.findAllByOwnerSubjectAndStatusOrderByUpdatedAtDesc(owner, EntryStatus.ACTIVE)
        .asSequence().filter { query.isNullOrBlank() || it.sourceText.contains(query, true) || it.translation?.contains(query, true) == true }.map { it.toResponse() }.toList()
    }

    @Transactional(readOnly = true)
    fun overview(
        subject: String,
        ownerSubject: String?,
        lessonId: UUID?,
        limit: Int,
        lessonLimit: Int? = null,
    ): VocabularyOverviewResponse {
        val owner = access.requireOwnerAccess(
            subject,
            ownerSubject?.trim()?.takeIf(String::isNotEmpty) ?: subject,
            lessonId,
        )
        val selection = selectVocabularyOverview(
            entries.findAllByOwnerSubjectAndStatusOrderByUpdatedAtDesc(owner, EntryStatus.ACTIVE),
            lessonId,
            limit,
            lessonLimit,
        )
        return VocabularyOverviewResponse(
            lessonEntries = selection.lessonEntries.map(VocabularyEntryEntity::toResponse),
            recentEntries = selection.recentEntries.map(VocabularyEntryEntity::toResponse),
            lessonTotal = selection.lessonTotal,
        )
    }

    @Transactional(readOnly = true)
    fun practice(subject: String, limit: Int): VocabularyEntryPracticeResponse =
        VocabularyEntryPracticeResponse(list(subject, null).take(limit.coerceIn(1, 100)))

    @Transactional
    fun update(subject: String, id: UUID, request: UpdateVocabularyEntryRequest, lessonId: UUID? = null): VocabularyEntryResponse {
        return updateEntry(subject, id, request, "vocabulary.entry.updated", lessonId)
    }

    @Transactional
    fun archive(subject: String, id: UUID) {
        updateEntry(
            subject,
            id,
            UpdateVocabularyEntryRequest(status = EntryStatus.ARCHIVED),
            "vocabulary.entry.archived",
        )
    }

    private fun updateEntry(
        subject: String,
        id: UUID,
        request: UpdateVocabularyEntryRequest,
        eventType: String,
        lessonId: UUID? = null,
    ): VocabularyEntryResponse {
        val entry = entries.findById(id).orElseThrow { ResponseStatusException(HttpStatus.NOT_FOUND) }
        access.requireEntryUpdateAccess(
            subject,
            entry.ownerSubject,
            entry.occurrences.mapNotNullTo(mutableSetOf(), VocabularyOccurrenceEntity::lessonId),
            lessonId,
            translationOnly = request.changesOnlyTranslation(),
        )
        request.translation?.trim()?.let { entry.translation = it.takeIf(String::isNotEmpty) }
        request.partOfSpeech?.trim()?.let { entry.partOfSpeech = it.takeIf(String::isNotEmpty) }
        request.example?.trim()?.let { entry.example = it.takeIf(String::isNotEmpty) }
        request.exampleTranslation?.trim()?.let { entry.exampleTranslation = it.takeIf(String::isNotEmpty) }
        request.translationState?.let { entry.translationState = it }
        request.status?.let { entry.status = it }
        request.practicePaused?.let { entry.practicePaused = it }
        request.favorite?.let { entry.favorite = it }
        entry.updatedAt = Instant.now()
        val response = entries.save(entry).toResponse()
        eventPublisher.publishEvent(
            VocabularyEntryChangedEvent(
                type = eventType,
                ownerSubject = entry.ownerSubject,
                lessonId = lessonId,
                actorSubject = subject,
                entry = response,
            ),
        )
        return response
    }

    private fun languages(subject: String, source: String?, target: String?): Pair<String, String> {
        val locale = users.findByKeycloakSubject(subject)?.locale?.lowercase(Locale.ROOT)?.substringBefore('-')
        return cleanLanguage(source, "en") to cleanLanguage(target, locale?.takeIf { it in setOf("ru", "de", "fr") } ?: "ru")
    }

    private fun cleanSource(value: String) = value.trim().replace(Regex("\\s+"), " ").take(240).also { if (it.isBlank()) throw ResponseStatusException(HttpStatus.BAD_REQUEST) }
    private fun cleanLanguage(value: String?, fallback: String) = value?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.matches(Regex("[a-z]{2,3}(-[a-z]{2})?")) } ?: fallback
}

internal data class VocabularyOverviewSelection(
    val lessonEntries: List<VocabularyEntryEntity>,
    val recentEntries: List<VocabularyEntryEntity>,
    val lessonTotal: Int,
)

internal const val MAX_OVERVIEW_RECENT_ENTRIES = 10
internal const val MAX_OVERVIEW_LESSON_ENTRIES = 200

internal fun selectVocabularyOverview(
    entries: List<VocabularyEntryEntity>,
    lessonId: UUID?,
    limit: Int,
    lessonLimit: Int? = null,
): VocabularyOverviewSelection {
    val safeLimit = limit.coerceIn(1, MAX_OVERVIEW_RECENT_ENTRIES)
    val safeLessonLimit = lessonLimit?.coerceIn(1, MAX_OVERVIEW_LESSON_ENTRIES) ?: safeLimit
    val allLessonEntries = if (lessonId == null) {
        emptyList()
    } else {
        entries
            .mapNotNull { entry ->
                entry.occurrences
                    .asSequence()
                    .filter { occurrence -> occurrence.lessonId == lessonId }
                    .maxOfOrNull(VocabularyOccurrenceEntity::createdAt)
                    ?.let { occurredAt -> entry to occurredAt }
            }
            .sortedByDescending(Pair<VocabularyEntryEntity, Instant>::second)
            .map(Pair<VocabularyEntryEntity, Instant>::first)
    }
    val lessonEntries = allLessonEntries.take(safeLessonLimit)
    val lessonIds = lessonEntries.mapTo(mutableSetOf(), VocabularyEntryEntity::id)
    val recentEntries = entries
        .asSequence()
        .filterNot { entry -> entry.id in lessonIds }
        .sortedByDescending(VocabularyEntryEntity::updatedAt)
        .take((safeLimit - lessonEntries.size).coerceAtLeast(0))
        .toList()
    return VocabularyOverviewSelection(lessonEntries, recentEntries, allLessonEntries.size)
}
