package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.CreateVocabularyEntryRequest
import com.playsay.vocabulary.dto.VocabularyEntryResponse
import com.playsay.vocabulary.dto.VocabularySourceType
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import com.playsay.vocabulary.repo.VocabularyLexicalContentRevisionRepo
import com.playsay.vocabulary.repo.VocabularyLexicalSenseRepo
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.mockito.Mockito
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate

@SpringBootTest(properties = [
    "spring.datasource.url=jdbc:h2:mem:vocabulary-concurrent;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000",
    "spring.datasource.driver-class-name=org.h2.Driver",
    "spring.jpa.hibernate.ddl-auto=create-drop",
    "spring.liquibase.enabled=false",
    "spring.security.oauth2.resourceserver.jwt.jwk-set-uri=http://localhost/unused-jwks",
    "playsay.vocabulary.catalog.school-scope-key=concurrent-school",
])
class VocabularyConcurrentCreateTest @Autowired constructor(
    private val vocabulary: VocabularyService,
    private val entries: VocabularyEntryRepo,
    private val senses: VocabularyLexicalSenseRepo,
    private val revisions: VocabularyLexicalContentRevisionRepo,
    transactions: PlatformTransactionManager,
) {
    private val transaction = TransactionTemplate(transactions)

    @TestConfiguration(proxyBeanMethods = false)
    class Config {
        @Bean @Primary fun testAccess(): VocabularyAccessService =
            Mockito.mock(VocabularyAccessService::class.java) { invocation ->
                if (invocation.method.name == "requireOwnerAccess") invocation.arguments[1] else Mockito.RETURNS_DEFAULTS.answer(invocation)
            }
    }

    @Test
    fun `two learners adding the same new word share one meaning`() {
        val (first, second) = overlapping({ create("learner-1", "lantern", "фонарь") }, { create("learner-2", "lantern", "фонарь") })

        val saved = listOf(first, second).map { entries.findById(it.id).orElseThrow() }
        assertEquals(1, saved.map { it.lexicalSenseId }.distinct().size)
        assertEquals(1, saved.map { it.lexicalContentRevisionId }.distinct().size)
        assertEquals(1, senses.findAll().count { it.normalizedLemma == "lantern" })
    }

    @Test
    fun `different spellings of one meaning get consecutive revisions`() {
        create("learner-1", "meadow", "луг")
        val (first, _) = overlapping({ create("learner-2", "Meadow", "луг") }, { create("learner-3", "MEADOW", "луг") })

        val senseId = entries.findById(first.id).orElseThrow().lexicalSenseId!!
        assertEquals(listOf(1L, 2L, 3L), revisions.findAllBySenseIdOrderByRevisionAsc(senseId).map { it.revision })
    }

    @Test
    fun `one learner adding a word twice keeps one entry`() {
        val (first, second) = overlapping({ create("learner-1", "thunder", "гром") }, { create("learner-1", "thunder", "гром") })

        assertEquals(first.id, second.id)
        assertEquals(2, second.occurrences.size)
    }

    /** Keeps the first transaction open until the second one waits for its rows. */
    private fun <T> overlapping(first: () -> T, second: () -> T): Pair<T, T> {
        lateinit var waiting: CompletableFuture<T>
        val result = transaction.execute {
            val value = first()
            entries.flush()
            waiting = CompletableFuture.supplyAsync(second)
            assertThrows(TimeoutException::class.java) { waiting.get(700, TimeUnit.MILLISECONDS) }
            value
        }!!
        return result to waiting.get(10, TimeUnit.SECONDS)
    }

    private fun create(owner: String, source: String, translation: String): VocabularyEntryResponse =
        vocabulary.create(owner, CreateVocabularyEntryRequest(sourceText = source, translation = translation, sourceType = VocabularySourceType.MANUAL))
}
