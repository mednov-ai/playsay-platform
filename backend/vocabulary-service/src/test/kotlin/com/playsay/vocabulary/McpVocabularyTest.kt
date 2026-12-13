package com.playsay.vocabulary

import com.playsay.vocabulary.controller.VocabularyInternalController
import com.playsay.vocabulary.dto.EntryStatus
import com.playsay.vocabulary.dto.McpVocabularyRequest
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularySkillStateEntity
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import com.playsay.vocabulary.repo.VocabularySkillStateRepo
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException

@SpringBootTest(properties = [
    "spring.datasource.url=jdbc:h2:mem:vocab-mcp;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
    "spring.datasource.username=sa", "spring.datasource.password=", "spring.datasource.driver-class-name=org.h2.Driver",
    "spring.jpa.hibernate.ddl-auto=create-drop", "spring.liquibase.enabled=false",
    "spring.security.oauth2.resourceserver.jwt.jwk-set-uri=http://localhost/unused-jwks",
    "playsay.user-data.service-token=local-test",
])
@Transactional
class McpVocabularyTest @Autowired constructor(
    private val endpoint: VocabularyInternalController,
    private val entries: VocabularyEntryRepo,
    private val states: VocabularySkillStateRepo,
) {
    @Test
    fun `only active difficult words from the permitted owner leave vocabulary`() {
        val request = McpVocabularyRequest("learner")
        for (token in listOf(null, "wrong")) {
            assertEquals(403, assertThrows(ResponseStatusException::class.java) {
                endpoint.difficultWords(token, request)
            }.statusCode.value())
        }
        assertEquals(emptyList<String>(), endpoint.difficultWords("local-test", request))
        fun add(text: String, owner: String = "learner", stateOwner: String = owner, score: String = "0.55",
                paused: Boolean = false, archived: Boolean = false, available: Boolean = true) {
            val entry = entries.save(VocabularyEntryEntity(ownerSubject = owner, sourceText = text,
                normalizedSource = text, translation = "private", example = "private", practicePaused = paused,
                status = if (archived) EntryStatus.ARCHIVED else EntryStatus.ACTIVE))
            states.save(VocabularySkillStateEntity(entryId = entry.id, ownerSubject = stateOwner,
                difficultyScore = score.toBigDecimal(), skillAvailable = available))
        }
        add("take off")
        add("easy", score = "0.54")
        add("another", owner = "foreign")
        add("mismatched", stateOwner = "foreign")
        add("paused", paused = true)
        add("archived", archived = true)
        add("unavailable", available = false)
        add("private@example.invalid")
        add("12345")
        assertEquals(listOf("take off"), endpoint.difficultWords("local-test", request))
    }
}
