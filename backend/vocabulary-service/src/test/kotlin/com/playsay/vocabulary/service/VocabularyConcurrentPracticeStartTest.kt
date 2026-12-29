package com.playsay.vocabulary.service

import com.playsay.vocabulary.dto.CreateVocabularyEntryRequest
import com.playsay.vocabulary.dto.VocabularyPracticeSettingsRequest
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.dto.VocabularySourceType
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import com.playsay.vocabulary.repo.VocabularySkillStateRepo
import java.util.UUID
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
    "spring.datasource.url=jdbc:h2:mem:vocabulary-concurrent-start;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000",
    "spring.datasource.driver-class-name=org.h2.Driver",
    "spring.jpa.hibernate.ddl-auto=create-drop",
    "spring.liquibase.enabled=false",
    "spring.security.oauth2.resourceserver.jwt.jwk-set-uri=http://localhost/unused-jwks",
    "playsay.vocabulary.catalog.school-scope-key=concurrent-start-school",
])
class VocabularyConcurrentPracticeStartTest @Autowired constructor(
    private val vocabulary: VocabularyService,
    private val practice: VocabularyPracticeService,
    private val entries: VocabularyEntryRepo,
    private val skillStates: VocabularySkillStateRepo,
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
    fun `practice starts while the dictionary is preparing the same new words`() {
        val owner = "learner-start"
        val words = listOf(create(owner, "lantern", "фонарь"), create(owner, "meadow", "луг"))

        val started = whileOpen({ practice.dashboard(owner, null, null, null) }) {
            practice.selfPractice(owner, VocabularyPracticeSettingsRequest())
        }

        assertEquals(started.id, practice.selfPractice(owner, VocabularyPracticeSettingsRequest()).id)
        words.forEach(::assertOneStatePerSkill)
    }

    /** Keeps the first transaction open until the second one waits for its rows. */
    private fun <T> whileOpen(first: () -> Any, second: () -> T): T {
        lateinit var waiting: CompletableFuture<T>
        transaction.executeWithoutResult {
            first()
            entries.flush()
            waiting = CompletableFuture.supplyAsync(second)
            assertThrows(TimeoutException::class.java) { waiting.get(700, TimeUnit.MILLISECONDS) }
        }
        return waiting.get(10, TimeUnit.SECONDS)
    }

    private fun assertOneStatePerSkill(entryId: UUID) =
        assertEquals(
            VocabularySkill.entries.sorted(),
            skillStates.findAllByEntryIdIn(listOf(entryId)).map { it.skill }.sorted(),
        )

    private fun create(owner: String, source: String, translation: String): UUID =
        vocabulary.create(owner, CreateVocabularyEntryRequest(sourceText = source, translation = translation, sourceType = VocabularySourceType.MANUAL)).id
}
