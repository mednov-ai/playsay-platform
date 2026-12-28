package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.PracticeSelectionReason
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.util.isSingleTypo
import com.playsay.vocabulary.util.normalizeVocabularyMeaning
import com.playsay.vocabulary.util.typedAnswerCore
import java.util.UUID

/** Builds immutable exercises for one learner. The dictionary supplies distractors and look-alike words. */
internal class VocabularyExerciseFactory(
    private val dictionary: List<VocabularyEntryEntity>,
    private val seed: UUID,
) {
    private val answerCores by lazy { dictionary.map { typedAnswerCore(it.sourceText) }.distinct() }
    private val meaningsByEntry by lazy { dictionary.associate { it.id to meaningsOf(it) } }

    fun presentation(entry: VocabularyEntryEntity, reason: PracticeSelectionReason) = item(
        entry,
        VocabularySkill.MEANING,
        PracticeExerciseType.FLASHCARD,
        entry.sourceText,
        entry.translation.orEmpty(),
        reason,
    ).copy(
        content = mapOf("type" to PracticeExerciseType.FLASHCARD.name, "presentation" to true),
        affectsSchedule = false,
    )

    fun keyboard(entry: VocabularyEntryEntity, reason: PracticeSelectionReason) =
        item(entry, VocabularySkill.SPELLING, PracticeExerciseType.KEYBOARD, entry.sourceText, entry.sourceText, reason)

    fun exercise(
        entry: VocabularyEntryEntity,
        skill: VocabularySkill,
        familiarForm: Boolean,
        index: Int,
        reason: PracticeSelectionReason,
    ): PlannedPracticeItem? = when (skill) {
        VocabularySkill.MEANING -> meaning(entry, index, reason)
        VocabularySkill.FORM -> phrase(entry, index, reason).takeUnless { familiarForm } ?: typed(entry, skill, reason)
        VocabularySkill.SPELLING -> typed(entry, skill, reason)
        VocabularySkill.CONTEXT -> context(entry, reason)
    }

    private fun meaning(entry: VocabularyEntryEntity, index: Int, reason: PracticeSelectionReason): PlannedPracticeItem {
        val options = meaningOptions(entry, index)
        return item(
            entry,
            VocabularySkill.MEANING,
            if (options.isEmpty()) PracticeExerciseType.FLASHCARD else PracticeExerciseType.MEANING_CHOICE,
            entry.sourceText,
            entry.translation.orEmpty(),
            reason,
        ).copy(options = options)
    }

    private fun typed(entry: VocabularyEntryEntity, skill: VocabularySkill, reason: PracticeSelectionReason): PlannedPracticeItem {
        val exercise = item(entry, skill, PracticeExerciseType.FORM_INPUT, entry.translation.orEmpty(), entry.sourceText, reason)
        val answer = typedAnswerCore(entry.sourceText)
        val lookAlikes = answerCores.filter { isSingleTypo(it, answer) }
        return if (lookAlikes.isEmpty()) exercise else exercise.copy(
            snapshot = exercise.snapshot + (LOOK_ALIKE_WORDS to lookAlikes.joinToString("\n")),
        )
    }

    private fun phrase(entry: VocabularyEntryEntity, index: Int, reason: PracticeSelectionReason): PlannedPracticeItem? {
        val parts = entry.sourceText.trim().split(Regex("\\s+")).filter(String::isNotBlank)
        if (parts.size < 2) return null
        val tokens = parts.mapIndexed { tokenIndex, part -> card("phrase:${entry.id}:$tokenIndex", part) }
            .sortedBy { it.getValue("id").hashCode().toLong() xor seed.mostSignificantBits xor index.toLong() }
        return item(
            entry,
            VocabularySkill.FORM,
            PracticeExerciseType.PHRASE_BUILDER,
            entry.translation.orEmpty(),
            entry.sourceText,
            reason,
        ).copy(
            options = tokens.map { it.getValue("label") },
            content = mapOf("type" to PracticeExerciseType.PHRASE_BUILDER.name, "tokens" to tokens),
        )
    }

    private fun context(entry: VocabularyEntryEntity, reason: PracticeSelectionReason): PlannedPracticeItem? {
        val match = exactContextMatch(entry) ?: return null
        val gap = entry.example?.trim().orEmpty().replaceRange(match.range, "___")
        return item(entry, VocabularySkill.CONTEXT, PracticeExerciseType.CONTEXT_GAP, gap, match.value, reason)
    }

    fun matching(entries: List<VocabularyEntryEntity>): PlannedPracticeItem? {
        val pairs = entries
            .filter { !it.translation.isNullOrBlank() }
            .distinctBy { normalizeVocabularyMeaning(it.translation) }
            .distinctBy { it.normalizedSource }
            .take(6)
        if (pairs.size < 2) return null
        val left = pairs.map { card("left:${it.id}", it.sourceText) }
        val right = pairs.map { card("right:${it.id}", it.translation.orEmpty()) }
        val answer = left.zip(right) { source, meaning -> "${source.getValue("id")}:${meaning.getValue("id")}" }
            .sorted()
            .joinToString("|")
        return PlannedPracticeItem(
            entryId = null,
            skill = VocabularySkill.MEANING,
            type = PracticeExerciseType.MATCHING,
            prompt = "",
            answer = answer,
            acceptedAnswers = listOf(answer),
            content = mapOf(
                "type" to PracticeExerciseType.MATCHING.name,
                "left" to left,
                "right" to right.sortedBy { it.getValue("id").hashCode().toLong() xor seed.leastSignificantBits },
            ),
            affectsSchedule = false,
            // Lets the session summary name the words behind wrong pairs; never sent to the learner.
            snapshot = left.zip(pairs).associate { (source, entry) -> source.getValue("id") to entry.id.toString() },
            selectionReason = PracticeSelectionReason.NEW,
        )
    }

    fun distractorCount(entry: VocabularyEntryEntity): Int = distractors(entry).size

    private fun meaningOptions(entry: VocabularyEntryEntity, salt: Int): List<String> {
        val others = distractors(entry)
            .sortedWith(
                compareBy(
                    { !it.partOfSpeech.equals(entry.partOfSpeech, ignoreCase = true) },
                    { it.translation.hashCode().toLong() xor seed.leastSignificantBits xor salt.toLong() },
                ),
            )
            .mapNotNull(VocabularyEntryEntity::translation)
            .take(REQUIRED_DISTRACTORS)
        if (others.size < REQUIRED_DISTRACTORS) return emptyList()
        return (others + entry.translation.orEmpty())
            .sortedBy { it.hashCode().toLong() xor seed.mostSignificantBits xor salt.toLong() }
    }

    /** Another word is a fair wrong option only when none of its meanings also fits the asked word. */
    private fun distractors(entry: VocabularyEntryEntity): List<VocabularyEntryEntity> {
        val meanings = meaningsOf(entry)
        return dictionary
            .filter { other ->
                other.normalizedSource != entry.normalizedSource &&
                    !other.translation.isNullOrBlank() &&
                    meaningsByEntry.getValue(other.id).none(meanings::contains)
            }
            .distinctBy { normalizeVocabularyMeaning(it.translation) }
    }

    private fun meaningsOf(entry: VocabularyEntryEntity): Set<String> =
        entry.translation.orEmpty().split(',', ';', '/').map(::normalizeVocabularyMeaning).filterTo(mutableSetOf(), String::isNotEmpty)

    private fun card(key: String, label: String) =
        mapOf("id" to UUID.nameUUIDFromBytes("$seed:$key".toByteArray()).toString(), "label" to label)

    private fun item(
        entry: VocabularyEntryEntity,
        skill: VocabularySkill,
        type: PracticeExerciseType,
        prompt: String,
        answer: String,
        reason: PracticeSelectionReason,
    ) = PlannedPracticeItem(
        entryId = entry.id,
        lexicalContentRevisionId = entry.lexicalContentRevisionId,
        skill = skill,
        type = type,
        prompt = prompt,
        answer = answer,
        acceptedAnswers = listOf(answer),
        content = mapOf("type" to type.name),
        affectsSchedule = true,
        snapshot = mapOf(
            "sourceText" to entry.sourceText,
            "translation" to entry.translation,
            "partOfSpeech" to entry.partOfSpeech,
            "example" to entry.example,
            "exampleTranslation" to entry.exampleTranslation,
        ),
        selectionReason = reason,
    )

    companion object {
        /** Snapshot key for the learner's other words that must not be accepted as a typo. */
        const val LOOK_ALIKE_WORDS = "lookAlikeWords"
        const val REQUIRED_DISTRACTORS = 3

        fun exactContextMatch(entry: VocabularyEntryEntity): MatchResult? {
            val example = entry.example?.trim().orEmpty()
            val sourceText = entry.sourceText.trim()
            if (example.isEmpty() || sourceText.isEmpty()) return null
            val exactForm = "(?<![\\p{L}\\p{N}'’-])${Regex.escape(sourceText)}(?![\\p{L}\\p{N}'’-])"
            return Regex(exactForm, RegexOption.IGNORE_CASE).find(example)
        }
    }
}
