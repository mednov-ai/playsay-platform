package com.playsay.vocabulary.util

import java.text.Normalizer
import java.util.Locale

fun normalizeVocabularyAnswer(value: String?): String = Normalizer.normalize(value.orEmpty(), Normalizer.Form.NFKC)
    .lowercase(Locale.ROOT)
    .replace('’', '\'')
    .replace('‘', '\'')
    .replace(Regex("[\\s\\p{Z}]+"), " ")
    .trim()

fun normalizeVocabularyMeaning(value: String?): String = normalizeVocabularyAnswer(value)
    .replace(Regex("[\\p{P}]+"), " ")
    .replace(Regex("\\s+"), " ")
    .trim()

/** The part of a typed answer that has to be known: no edge punctuation, leading article or infinitive "to". */
fun typedAnswerCore(value: String?): String {
    val text = normalizeVocabularyAnswer(value).trim { !it.isLetterOrDigit() }
    return text.replace(Regex("^(?:a|an|the|to)\\s+(?=\\S)"), "")
}

/** Exactly one word differs by one inserted, missing, replaced or swapped letter, and that word is long enough. */
fun isSingleTypo(typed: String, expected: String): Boolean {
    val typedWords = typed.split(' ')
    val expectedWords = expected.split(' ')
    if (typedWords.size != expectedWords.size) return false
    val (typedWord, expectedWord) = typedWords.zip(expectedWords).singleOrNull { it.first != it.second } ?: return false
    return expectedWord.length >= MIN_TYPO_WORD_LENGTH && isOneEditAway(typedWord, expectedWord)
}

private fun isOneEditAway(first: String, second: String): Boolean {
    val prefix = first.commonPrefixWith(second).length
    val firstRest = first.drop(prefix)
    val secondRest = second.drop(prefix)
    return when (firstRest.length - secondRest.length) {
        0 -> firstRest.drop(1) == secondRest.drop(1) ||
            (firstRest.length >= 2 && firstRest.take(2) == secondRest.take(2).reversed() && firstRest.drop(2) == secondRest.drop(2))
        1 -> firstRest.drop(1) == secondRest
        -1 -> secondRest.drop(1) == firstRest
        else -> false
    }
}

private const val MIN_TYPO_WORD_LENGTH = 5
