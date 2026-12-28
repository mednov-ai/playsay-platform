package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.VocabularyPracticeWordResponse
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import com.playsay.vocabulary.mapper.VocabularyPracticeResponseMapper
import org.springframework.stereotype.Service

/** The full card of a word from the frozen session snapshot. Callers use it only once the answer may be shown. */
@Service
class VocabularyPracticeWordService(
    private val responseMapper: VocabularyPracticeResponseMapper,
    private val media: VocabularyMediaService,
) {
    fun word(item: VocabularyPracticeItemEntity): VocabularyPracticeWordResponse? {
        val entryId = item.entryId ?: return null
        val snapshot = responseMapper.snapshot(item)
        return VocabularyPracticeWordResponse(
            entryId = entryId,
            sourceText = snapshot["sourceText"] ?: return null,
            translation = snapshot["translation"],
            partOfSpeech = snapshot["partOfSpeech"],
            example = snapshot["example"],
            exampleTranslation = snapshot["exampleTranslation"],
            image = media.practiceImage(entryId, item.id),
        )
    }
}
