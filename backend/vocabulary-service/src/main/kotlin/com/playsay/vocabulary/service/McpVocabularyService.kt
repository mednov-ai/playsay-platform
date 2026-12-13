package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.EntryStatus
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import org.springframework.data.domain.PageRequest
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
class McpVocabularyService(private val entries: VocabularyEntryRepo) {
    private val word = Regex("""[\p{L}][\p{L} ’'-]{0,59}""")

    @Transactional(readOnly = true)
    fun difficult(subject: String): List<String> =
        entries.difficultWords(subject, EntryStatus.ACTIVE, "0.55".toBigDecimal(), PageRequest.of(0, 200))
            .asSequence().map(String::trim).filter(word::matches).distinct().take(30).toList()
}
