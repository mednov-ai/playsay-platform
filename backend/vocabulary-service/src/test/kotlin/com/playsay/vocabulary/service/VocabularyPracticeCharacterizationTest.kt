package com.playsay.vocabulary.service

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.vocabulary.dto.CreateVocabularyEntryRequest
import com.playsay.vocabulary.dto.PracticeDelivery
import com.playsay.vocabulary.dto.PracticeExerciseType
import com.playsay.vocabulary.dto.PracticeMode
import com.playsay.vocabulary.dto.PracticeRating
import com.playsay.vocabulary.dto.PracticeStatus
import com.playsay.vocabulary.dto.SessionStatus
import com.playsay.vocabulary.dto.VocabularyAttemptRequest
import com.playsay.vocabulary.dto.VocabularyHomeworkPreparationRequest
import com.playsay.vocabulary.dto.VocabularyKeyResultRequest
import com.playsay.vocabulary.dto.VocabularyKeyTargetResultRequest
import com.playsay.vocabulary.dto.VocabularyKeyAcknowledgementRequest
import com.playsay.vocabulary.dto.VocabularyKeyWordAttemptRequest
import com.playsay.vocabulary.dto.VocabularyPracticeSettingsRequest
import com.playsay.vocabulary.dto.VocabularyPracticeStatusRequest
import com.playsay.vocabulary.dto.VocabularySourceType
import com.playsay.vocabulary.dto.VocabularySkill
import com.playsay.vocabulary.entity.VocabularyEntryEntity
import com.playsay.vocabulary.entity.VocabularyPracticeEntity
import com.playsay.vocabulary.entity.VocabularyPracticeItemEntity
import com.playsay.vocabulary.entity.VocabularyPracticeSessionEntity
import com.playsay.vocabulary.entity.VocabularyUserProjection
import com.playsay.vocabulary.realtime.VocabularyPracticeChangedEvent
import com.playsay.vocabulary.repo.VocabularyEntryRepo
import com.playsay.vocabulary.repo.VocabularyIntegrationOutboxRepo
import com.playsay.vocabulary.repo.VocabularyOccurrenceRepo
import com.playsay.vocabulary.repo.VocabularyLexicalContentRevisionRepo
import com.playsay.vocabulary.repo.VocabularyLexicalSenseRepo
import com.playsay.vocabulary.repo.VocabularyLearningEvidenceRepo
import com.playsay.vocabulary.repo.VocabularyProjectionQueueRepo
import com.playsay.vocabulary.repo.VocabularySkillStateRepo
import com.playsay.vocabulary.repo.VocabularyPracticeAttemptRepo
import com.playsay.vocabulary.repo.VocabularyPracticeItemRepo
import com.playsay.vocabulary.repo.VocabularyPracticeRepo
import com.playsay.vocabulary.repo.VocabularyPracticeSessionRepo
import com.playsay.vocabulary.repo.VocabularyUserRepo
import java.time.Instant
import java.util.UUID
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.Mockito
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary
import org.springframework.test.context.event.ApplicationEvents
import org.springframework.test.context.event.RecordApplicationEvents
import io.micrometer.core.instrument.MeterRegistry

@SpringBootTest(
    properties = [
        "spring.datasource.url=jdbc:h2:mem:vocabulary-characterization;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.jpa.hibernate.ddl-auto=create-drop",
        "spring.liquibase.enabled=false",
        "spring.security.oauth2.resourceserver.jwt.jwk-set-uri=http://localhost/unused-jwks",
    ],
)
@RecordApplicationEvents
class VocabularyPracticeCharacterizationTest @Autowired constructor(
    private val practice: VocabularyPracticeService,
    private val vocabulary: VocabularyService,
    private val entries: VocabularyEntryRepo,
    private val occurrences: VocabularyOccurrenceRepo,
    private val lexicalSenses: VocabularyLexicalSenseRepo,
    private val lexicalRevisions: VocabularyLexicalContentRevisionRepo,
    private val lexicalBackfill: VocabularyLexicalBackfillService,
    private val users: VocabularyUserRepo,
    private val practices: VocabularyPracticeRepo,
    private val sessions: VocabularyPracticeSessionRepo,
    private val items: VocabularyPracticeItemRepo,
    private val attempts: VocabularyPracticeAttemptRepo,
    private val learningEvidence: VocabularyLearningEvidenceRepo,
    private val keyResults: com.playsay.vocabulary.repo.VocabularyKeyResultRepo,
    private val projectionQueue: VocabularyProjectionQueueRepo,
    private val skillStates: VocabularySkillStateRepo,
    private val integrationOutbox: VocabularyIntegrationOutboxRepo,
    private val objectMapper: ObjectMapper,
    private val assignmentProgress: VocabularyAssignmentProgressOutbox,
    private val meters: MeterRegistry,
) {
    @Autowired
    private lateinit var applicationEvents: ApplicationEvents

    @TestConfiguration(proxyBeanMethods = false)
    class CharacterizationConfig {
        @Bean
        @Primary
        fun characterizationAccess(): VocabularyAccessService =
            Mockito.mock(VocabularyAccessService::class.java) { invocation ->
                when (invocation.method.name) {
                    "requireOwnerAccess", "requireLessonOwnerAccess" -> invocation.arguments[1]
                    else -> Mockito.RETURNS_DEFAULTS.answer(invocation)
                }
            }

        @Bean
        @Primary
        fun characterizationAssignmentProgress(): VocabularyAssignmentProgressOutbox =
            Mockito.mock(VocabularyAssignmentProgressOutbox::class.java)
    }

    @BeforeEach
    fun resetAssignmentProgressMock() {
        Mockito.reset(assignmentProgress)
    }

    @Test
    fun `dashboard query self practice and history keep the current read shapes`() {
        val owner = seedOwner("self")
        seedEntry(owner, "steady", "устойчивый")
        seedEntry(owner, "bright", null)

        val dashboard = practice.dashboard(owner, owner, null, "STEAD")
        val created = practice.selfPractice(
            owner,
            VocabularyPracticeSettingsRequest(mode = PracticeMode.QUICK, wordLimit = 1),
        )
        val repeated = practice.selfPractice(
            owner,
            VocabularyPracticeSettingsRequest(mode = PracticeMode.QUICK, wordLimit = 1),
        )
        val history = practice.history(owner, owner, null)

        assertEquals(2, dashboard.totalCount)
        assertEquals(1, dashboard.needsTranslationCount)
        assertEquals(listOf("steady"), dashboard.entries.map { it.entry.sourceText })
        assertEquals(PracticeDelivery.SELF, created.delivery)
        assertEquals(PracticeStatus.ACTIVE, created.status)
        assertEquals(created.id, repeated.id)
        assertEquals(created.sessions.single().id, history.single().id)
        assertEquals(PracticeMode.QUICK, history.single().mode)
    }

    @Test
    fun `normalized duplicate entry appends an occurrence instead of creating a second entry`() {
        val owner = seedOwner("occurrence")
        val firstLesson = UUID.randomUUID()
        val secondLesson = UUID.randomUUID()

        val first = vocabulary.create(
            owner,
            CreateVocabularyEntryRequest(
                sourceText = "  Steady  ",
                translation = "устойчивый",
                sourceType = VocabularySourceType.LESSON,
                lessonId = firstLesson,
            ),
        )
        val repeated = vocabulary.create(
            owner,
            CreateVocabularyEntryRequest(
                sourceText = "steady",
                translation = "устойчивый",
                sourceType = VocabularySourceType.LESSON,
                lessonId = secondLesson,
            ),
        )

        assertEquals(first.id, repeated.id)
        assertEquals(1, entries.findAllByOwnerSubjectAndStatusOrderByUpdatedAtDesc(owner, com.playsay.vocabulary.dto.EntryStatus.ACTIVE).size)
        assertEquals(2, occurrences.findAll().count { it.entry?.id == first.id })
        assertEquals(setOf(firstLesson, secondLesson), repeated.occurrences.mapNotNull { it.lessonId }.toSet())
    }

    @Test
    fun `same spelling with different meanings creates separate learner senses`() {
        val owner = seedOwner("homograph")

        val financial = vocabulary.create(
            owner,
            CreateVocabularyEntryRequest(sourceText = "bank", translation = "банк"),
        )
        val riverside = vocabulary.create(
            owner,
            CreateVocabularyEntryRequest(sourceText = "bank", translation = "берег реки"),
        )

        assertNotEquals(financial.id, riverside.id)
        val stored = entries.findAllByOwnerSubjectAndNormalizedSourceAndSourceLanguageAndTargetLanguageOrderByUpdatedAtDesc(
            owner,
            "bank",
            "en",
            "ru",
        )
        assertEquals(2, stored.size)
        assertEquals(2, stored.mapNotNull { it.lexicalSenseId }.distinct().size)
    }

    @Test
    fun `school lexical senses are shared while private occurrence context stays isolated`() {
        val firstOwner = seedOwner("sense-owner-a")
        val secondOwner = seedOwner("sense-owner-b")
        val privateContext = "private lesson note for one learner"
        val lessonId = UUID.randomUUID()
        val materialId = UUID.randomUUID()
        val courseId = UUID.randomUUID()

        val first = vocabulary.create(
            firstOwner,
            CreateVocabularyEntryRequest(
                sourceText = "steady",
                translation = "устойчивый",
                sourceType = VocabularySourceType.LESSON,
                lessonId = lessonId,
                materialId = materialId,
                courseId = courseId,
                blockId = "word-block",
                sourceRevision = "material-revision-3",
                context = privateContext,
            ),
        )
        val second = vocabulary.create(
            secondOwner,
            CreateVocabularyEntryRequest(sourceText = "steady", translation = "устойчивый"),
        )
        val firstEntity = entries.findById(first.id).orElseThrow()
        val secondEntity = entries.findById(second.id).orElseThrow()
        val firstSense = lexicalSenses.findById(requireNotNull(firstEntity.lexicalSenseId)).orElseThrow()
        val firstContent = lexicalRevisions.findById(requireNotNull(firstEntity.lexicalContentRevisionId)).orElseThrow()

        assertEquals(firstEntity.lexicalSenseId, secondEntity.lexicalSenseId)
        assertEquals("honey-school", firstSense.scopeKey)
        assertFalse(firstSense.normalizedMeaning.contains(privateContext))
        assertFalse(firstContent.acceptedAnswersJson.contains(privateContext))
        assertEquals(privateContext, first.occurrences.single().context)
        val storedOccurrence = occurrences.findAll().single { it.entry?.id == first.id }
        assertEquals(firstOwner, storedOccurrence.addedBySubject)
        assertEquals(lessonId, storedOccurrence.lessonId)
        assertEquals(materialId, storedOccurrence.materialId)
        assertEquals(courseId, storedOccurrence.courseId)
        assertEquals("word-block", storedOccurrence.blockId)
        assertEquals("material-revision-3", storedOccurrence.sourceRevision)
        assertNotNull(storedOccurrence.createdAt)
    }

    @Test
    fun `learner examples stay private and do not revise shared school content`() {
        val owner = seedOwner("content-revision")
        val first = vocabulary.create(
            owner,
            CreateVocabularyEntryRequest(sourceText = "unwavering", translation = "непоколебимый", example = "Keep an unwavering focus."),
        )
        val firstEntity = entries.findById(first.id).orElseThrow()
        val senseId = requireNotNull(firstEntity.lexicalSenseId)
        val firstRevisionId = requireNotNull(firstEntity.lexicalContentRevisionId)

        val updated = vocabulary.create(
            owner,
            CreateVocabularyEntryRequest(sourceText = "unwavering", translation = "непоколебимый", example = "She showed unwavering resolve."),
        )
        val updatedEntity = entries.findById(updated.id).orElseThrow()
        val revisions = lexicalRevisions.findAllBySenseIdOrderByRevisionAsc(senseId)

        assertEquals(first.id, updated.id)
        assertEquals(1, revisions.size)
        assertEquals(firstRevisionId, revisions.first().id)
        assertEquals(firstRevisionId, updatedEntity.lexicalContentRevisionId)
        assertEquals(null, revisions.single().example)
        assertEquals("ACTIVE", revisions.single().status.name)
    }

    @Test
    fun `entries without meaning stay private and unresolved while repeated occurrences still deduplicate`() {
        val owner = seedOwner("unresolved")

        val first = vocabulary.create(owner, CreateVocabularyEntryRequest(sourceText = "unclear"))
        val repeated = vocabulary.create(owner, CreateVocabularyEntryRequest(sourceText = "  UNCLEAR "))
        val stored = entries.findById(first.id).orElseThrow()

        assertEquals(first.id, repeated.id)
        assertEquals(2, repeated.occurrences.size)
        assertEquals(null, stored.lexicalSenseId)
        assertEquals(null, stored.lexicalContentRevisionId)
    }

    @Test
    fun `lexical backfill links only unambiguous legacy entries and is idempotent`() {
        val clearOwner = seedOwner("backfill-clear")
        val ambiguousOwner = seedOwner("backfill-ambiguous")
        val clear = seedEntry(clearOwner, "steady", "устойчивый")
        val firstBank = seedEntry(ambiguousOwner, "bank", "банк")
        val secondBank = entries.save(
            VocabularyEntryEntity(
                ownerSubject = ambiguousOwner,
                sourceText = "bank",
                normalizedSource = "bank",
                translation = "берег реки",
                createdBySubject = ambiguousOwner,
                createdAt = Instant.parse("2026-08-20T09:00:00Z"),
                updatedAt = Instant.parse("2026-08-20T09:00:00Z"),
            ),
        )

        val firstRun = lexicalBackfill.backfill()
        val repeatedRun = lexicalBackfill.backfill()

        assertTrue(clear.id in firstRun.linkedEntryIds)
        assertTrue(firstBank.id in firstRun.skippedAmbiguousEntryIds)
        assertTrue(secondBank.id in firstRun.skippedAmbiguousEntryIds)
        assertNotNull(entries.findById(clear.id).orElseThrow().lexicalSenseId)
        assertEquals(null, entries.findById(firstBank.id).orElseThrow().lexicalSenseId)
        assertEquals(null, entries.findById(secondBank.id).orElseThrow().lexicalSenseId)
        assertTrue(repeatedRun.linkedEntryIds.isEmpty())
    }

    @Test
    fun `live and homework creation preserve delivery status and idempotency`() {
        val teacher = seedOwner("teacher")
        val learner = seedOwner("learner")
        seedEntry(learner, "steady", "устойчивый")
        val lessonId = UUID.randomUUID()

        val live = practice.createLive(
            teacher,
            VocabularyPracticeSettingsRequest(
                ownerSubjects = listOf(learner),
                delivery = PracticeDelivery.LIVE,
                lessonId = lessonId,
                wordLimit = 1,
            ),
        )
        val assignmentId = UUID.randomUUID()
        val homework = practice.prepareHomework(
            VocabularyHomeworkPreparationRequest(
                actorSubject = teacher,
                assignmentId = assignmentId,
                ownerSubjects = listOf(learner),
                wordLimit = 1,
            ),
        )
        val repeatedHomework = practice.prepareHomework(
            VocabularyHomeworkPreparationRequest(
                actorSubject = teacher,
                assignmentId = assignmentId,
                ownerSubjects = listOf(learner),
                wordLimit = 1,
            ),
        )
        val reconnectedLive = practice.status(teacher, live.id, VocabularyPracticeStatusRequest(PracticeStatus.ACTIVE))

        assertEquals(PracticeDelivery.LIVE, live.delivery)
        assertEquals(PracticeStatus.ACTIVE, live.status)
        assertEquals(lessonId, live.lessonId)
        assertEquals(learner, live.sessions.single().ownerSubject)
        assertEquals(live.sessions.single().revision, reconnectedLive.sessions.single().revision)
        assertEquals(homework.practiceId, repeatedHomework.practiceId)
        assertEquals(PracticeDelivery.HOMEWORK, practices.findById(homework.practiceId).orElseThrow().delivery)
        assertEquals(PracticeStatus.PUBLISHED, practices.findById(homework.practiceId).orElseThrow().status)
    }

    @Test
    fun `attempt reveal realtime and assignment progress preserve revision and idempotency`() {
        val owner = seedOwner("attempt")
        val seeded = seedPractice(
            creator = owner,
            owner = owner,
            delivery = PracticeDelivery.HOMEWORK,
            exerciseType = PracticeExerciseType.FLASHCARD,
            assignmentId = UUID.randomUUID(),
        )

        assertEquals("steady", practice.reveal(owner, seeded.session.id, seeded.item.id).expectedAnswer)
        assertEquals("steady", practice.reveal(owner, seeded.session.id, seeded.item.id).expectedAnswer)
        assertEquals(1, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
        val first = practice.attempt(
            owner,
            seeded.session.id,
            VocabularyAttemptRequest(
                clientAttemptId = "attempt-1",
                itemId = seeded.item.id,
                sessionRevision = 0,
                rating = PracticeRating.GOOD,
            ),
        )
        assertEquals(1, attempts.findAllBySessionIdOrderByCreatedAtAsc(seeded.session.id).size)
        assertEquals(2, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
        assertEquals("COMPLETED", projectionQueue.findAll().single { it.entryId == seeded.entry.id }.status)
        assertNotNull(skillStates.findByEntryIdAndSkill(seeded.entry.id, VocabularySkill.MEANING)?.evidenceWatermark)
        assertEquals(1, first.session.revision)
        assertEquals(SessionStatus.COMPLETED, first.session.status)
        val enqueue = assignmentProgressEnqueues().single()
        assertEquals(seeded.practice.assignmentId, enqueue.arguments[0])
        assertEquals(seeded.session.id, (enqueue.arguments[1] as VocabularyPracticeSessionEntity).id)
        val evaluation = enqueue.arguments[2] as VocabularyHomeworkProgressEvaluation
        assertEquals("COMPLETED", evaluation.state)
        assertEquals(0, evaluation.distinctGradedPrompts)
        assertTrue(practiceEvents().any { it.type == "vocabulary.attempt.recorded" && it.sessionId == seeded.session.id })
    }

    @Test
    fun `failed retrieval stores correction evidence and returns the item for proof retry`() {
        val owner = seedOwner("correction-proof")
        val seeded = seedPractice(
            creator = owner,
            owner = owner,
            delivery = PracticeDelivery.SELF,
            exerciseType = PracticeExerciseType.FORM_INPUT,
            skill = VocabularySkill.FORM,
        )

        val failed = practice.attempt(
            owner,
            seeded.session.id,
            VocabularyAttemptRequest(
                clientAttemptId = "wrong-1",
                itemId = seeded.item.id,
                sessionRevision = 0,
                answer = "stedy",
            ),
        )

        assertEquals(PracticeRating.AGAIN, failed.rating)
        assertEquals(SessionStatus.IN_PROGRESS, failed.session.status)
        assertEquals(seeded.item.id, failed.session.currentItem?.id)
        assertEquals(
            setOf("RETRIEVAL", "CORRECTION"),
            learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).map { it.evidenceType.name }.toSet(),
        )

        val corrected = practice.attempt(
            owner,
            seeded.session.id,
            VocabularyAttemptRequest(
                clientAttemptId = "proof-1",
                itemId = seeded.item.id,
                sessionRevision = 1,
                answer = "steady",
            ),
        )
        assertEquals(PracticeRating.GOOD, corrected.rating)
        assertEquals(SessionStatus.COMPLETED, corrected.session.status)
    }

    @Test
    fun `repeating an accepted attempt while the session is open returns the original result`() {
        val owner = seedOwner("attempt-retry")
        val seeded = seedPractice(
            creator = owner,
            owner = owner,
            delivery = PracticeDelivery.SELF,
            exerciseType = PracticeExerciseType.FLASHCARD,
        )
        items.save(
            VocabularyPracticeItemEntity(
                sessionId = seeded.session.id,
                entryId = seeded.entry.id,
                position = 1,
                skill = VocabularySkill.FORM,
                exerciseType = PracticeExerciseType.FORM_INPUT,
                prompt = "Write the word",
                answer = "steady",
                snapshotJson = objectMapper.writeValueAsString(mapOf("sourceText" to "steady", "translation" to "устойчивый")),
                createdAt = Instant.parse("2026-08-20T09:00:00Z"),
                updatedAt = Instant.parse("2026-08-20T09:00:00Z"),
            ),
        )
        val request = VocabularyAttemptRequest(
            clientAttemptId = "attempt-retry-1",
            itemId = seeded.item.id,
            sessionRevision = 0,
            rating = PracticeRating.GOOD,
        )

        val first = practice.attempt(owner, seeded.session.id, request)
        val repeated = practice.attempt(owner, seeded.session.id, request)

        assertEquals(first.attemptId, repeated.attemptId)
        assertEquals(1, attempts.findAllBySessionIdOrderByCreatedAtAsc(seeded.session.id).size)
        assertEquals(1, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
        assertEquals(1, sessions.findById(seeded.session.id).orElseThrow().revision)
        assertEquals(SessionStatus.IN_PROGRESS, sessions.findById(seeded.session.id).orElseThrow().status)
    }

    @Test
    fun `homework preview freezes every completion policy with custom thresholds`() {
        com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.entries.forEach { policy ->
            val owner = seedOwner("policy-${policy.name}")
            seedEntry(owner, "steady", "устойчивый")
            val settings = VocabularyPracticeSettingsRequest(
                ownerSubjects = listOf(owner), delivery = PracticeDelivery.HOMEWORK,
                completionPolicy = policy,
                completionThresholds = com.playsay.vocabulary.dto.VocabularyCompletionThresholdsRequest(
                    distinctEntries = 1, distinctGradedPrompts = 2, masteryPercent = 70,
                ),
            )
            val preview = practice.preview(owner, settings)
            val created = practice.create(owner, settings.copy(planId = preview.planId, planRevision = preview.revision))
            val stored = practices.findById(created.id).orElseThrow()
            assertEquals(policy, stored.completionPolicy)
            assertTrue(stored.completionThresholdsJson.contains("70"))
            val conflict = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
                practice.create(owner, settings.copy(planId = preview.planId, planRevision = preview.revision,
                    completionThresholds = settings.completionThresholds.copy(masteryPercent = 60)))
            }
            assertEquals(409, conflict.statusCode.value())
        }
    }

    @Test
    fun `final accepted attempt can be replayed without evidence duplication or foreign access`() {
        val owner = seedOwner("final-retry")
        val seeded = seedPractice(creator = owner, owner = owner, delivery = PracticeDelivery.SELF, exerciseType = PracticeExerciseType.FLASHCARD)
        val request = VocabularyAttemptRequest(clientAttemptId = "final-${UUID.randomUUID()}", itemId = seeded.item.id, sessionRevision = 0, rating = PracticeRating.GOOD)
        val executor = java.util.concurrent.Executors.newFixedThreadPool(2)
        val outcomes = try {
            executor.invokeAll(List(2) { java.util.concurrent.Callable { practice.attempt(owner, seeded.session.id, request) } })
                .map { it.get(10, java.util.concurrent.TimeUnit.SECONDS) }
        } finally { executor.shutdownNow() }
        val first = outcomes.first()
        assertEquals(first.attemptId, outcomes.last().attemptId)
        assertEquals(SessionStatus.COMPLETED, first.session.status)
        val repeated = practice.attempt(owner, seeded.session.id, request)
        assertEquals(first.attemptId, repeated.attemptId)
        assertEquals(1, attempts.findAllBySessionIdOrderByCreatedAtAsc(seeded.session.id).size)
        assertEquals(1, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
        val denied = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
            practice.attempt("foreign", seeded.session.id, request)
        }
        assertEquals(403, denied.statusCode.value())
        val closed = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
            practice.attempt(owner, seeded.session.id, request.copy(clientAttemptId = "new-${UUID.randomUUID()}"))
        }
        assertEquals(409, closed.statusCode.value())
    }

    @Test
    fun `live help and teacher hint publish session updates without exposing the answer`() {
        val teacher = seedOwner("teacher-hint")
        val learner = seedOwner("learner-help")
        val seeded = seedPractice(
            creator = teacher,
            owner = learner,
            delivery = PracticeDelivery.LIVE,
            exerciseType = PracticeExerciseType.FLASHCARD,
        )

        val help = practice.requestHelp(learner, seeded.session.id)
        val hinted = practice.giveHint(teacher, seeded.session.id)

        assertTrue(help.helpRequested)
        assertEquals(1, help.revision)
        assertFalse(hinted.helpRequested)
        assertEquals(2, hinted.revision)
        assertNotNull(hinted.teacherHint)
        assertNotEquals("steady", hinted.teacherHint)
        assertEquals(2, practiceEvents().count { it.type == "vocabulary.session.updated" })
    }

    @Test
    fun `lesson closure continuation clones only unfinished immutable items and preserves accepted live attempts`() {
        val teacher = seedOwner("teacher-continuation")
        val learner = seedOwner("learner-continuation")
        val seeded = seedPractice(teacher, learner, PracticeDelivery.LIVE, PracticeExerciseType.FORM_INPUT)
        val now = Instant.now()
        seeded.practice.status = PracticeStatus.COMPLETED
        seeded.practice.completedAt = now
        practices.save(seeded.practice)
        seeded.item.completedAt = now
        items.save(seeded.item)
        attempts.save(
            com.playsay.vocabulary.entity.VocabularyPracticeAttemptEntity(
                sessionId = seeded.session.id,
                itemId = seeded.item.id,
                ownerSubject = learner,
                clientAttemptId = "accepted-live-attempt",
                correct = true,
                rating = PracticeRating.GOOD,
            ),
        )
        items.save(
            VocabularyPracticeItemEntity(
                sessionId = seeded.session.id,
                entryId = seeded.entry.id,
                position = 1,
                skill = VocabularySkill.FORM,
                exerciseType = PracticeExerciseType.FORM_INPUT,
                prompt = "unfinished immutable prompt",
                answer = "steady",
                snapshotJson = """{"contentRevision":"frozen-1"}""",
            ),
        )

        val continuation = practice.prepareHomework(
            VocabularyHomeworkPreparationRequest(
                actorSubject = teacher,
                assignmentId = UUID.randomUUID(),
                ownerSubjects = listOf(learner),
                sourcePracticeId = seeded.practice.id,
            ),
        )
        val continuationSession = sessions.findByPracticeIdAndOwnerSubject(continuation.practiceId, learner)!!
        val cloned = items.findAllBySessionIdOrderByPositionAsc(continuationSession.id)

        assertEquals(listOf("unfinished immutable prompt"), cloned.map { it.prompt })
        assertEquals("""{"contentRevision":"frozen-1"}""", cloned.single().snapshotJson)
        assertEquals(1, attempts.findAllBySessionIdOrderByCreatedAtAsc(seeded.session.id).size)
    }

    @Test
    fun `keyboard result records one spelling attempt and publishes once`() {
        val owner = seedOwner("keyboard")
        val assignmentId = UUID.randomUUID()
        val seeded = seedPractice(
            creator = owner,
            owner = owner,
            delivery = PracticeDelivery.HOMEWORK,
            exerciseType = PracticeExerciseType.KEYBOARD,
            skill = VocabularySkill.SPELLING,
            assignmentId = assignmentId,
        )
        val request = VocabularyKeyResultRequest(
            clientResultId = "keyboard-result-1",
            attempts = listOf(VocabularyKeyWordAttemptRequest(seeded.item.id, seeded.entry.id, errors = 0)),
        )

        val keySet = practice.keySet(owner, seeded.session.id)
        practice.recordKeyResult(seeded.session.id, request)
        practice.recordKeyResult(seeded.session.id, request)

        assertEquals(listOf(seeded.item.id), keySet.items.map { it.itemId })
        assertEquals(1, attempts.findAllBySessionIdOrderByCreatedAtAsc(seeded.session.id).size)
        assertEquals("KEY_TARGET", learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).single().evidenceType.name)
        assertEquals(1, sessions.findById(seeded.session.id).orElseThrow().revision)
        assertEquals(SessionStatus.COMPLETED, sessions.findById(seeded.session.id).orElseThrow().status)
        val enqueue = assignmentProgressEnqueues().single()
        assertEquals(assignmentId, enqueue.arguments[0])
        assertEquals(seeded.session.id, (enqueue.arguments[1] as VocabularyPracticeSessionEntity).id)
        val evaluation = enqueue.arguments[2] as VocabularyHomeworkProgressEvaluation
        assertEquals("COMPLETED", evaluation.state)
        assertEquals(1, evaluation.distinctGradedPrompts)
        assertEquals(1, practiceEvents().count { it.type == "vocabulary.attempt.recorded" })
    }

    @Test
    fun `typed ngram results are idempotent activity evidence and never spelling schedule credit`() {
        val owner = seedOwner("keyboard-ngram")
        val seeded = seedPractice(
            creator = owner,
            owner = owner,
            delivery = PracticeDelivery.HOMEWORK,
            exerciseType = PracticeExerciseType.KEYBOARD,
            skill = VocabularySkill.SPELLING,
            assignmentId = UUID.randomUUID(),
        )
        seeded.practice.keyMode = com.playsay.vocabulary.dto.VocabularyKeyMode.CHARACTER_NGRAMS
        seeded.practice.keyMaterializerSeed = 21
        seeded.practice.keyNgramSettingsJson = """{"minLength":3,"maxLength":3,"targetLimit":4,"maxRepetitions":1}"""
        practices.save(seeded.practice)
        val keySet = practice.keySet(owner, seeded.session.id)
        val request = VocabularyKeyResultRequest(
            clientResultId = "keyboard-ngram-result-1",
            attempts = keySet.targets.map { target ->
                VocabularyKeyWordAttemptRequest(
                    itemId = seeded.item.id,
                    entryId = seeded.entry.id,
                    errors = 0,
                    resultId = UUID.nameUUIDFromBytes("result-${target.targetId}".toByteArray()),
                    targetId = target.targetId,
                    targetType = target.type,
                    durationMs = 250,
                    position = target.position,
                    typedText = target.text,
                    sourceEntryIds = target.sourceEntryIds,
                    sourceItemIds = target.sourceItemIds,
                )
            },
        )

        practice.recordKeyResult(seeded.session.id, request)
        practice.recordKeyResult(seeded.session.id, request)

        assertTrue(keySet.targets.isNotEmpty())
        assertTrue(keySet.targets.all { it.type == com.playsay.vocabulary.dto.VocabularyKeyTargetType.CHARACTER_NGRAM })
        assertEquals(keySet.targets.size, keyResults.findAllBySessionIdOrderByPositionAsc(seeded.session.id).size)
        assertEquals(0, attempts.findAllBySessionIdOrderByCreatedAtAsc(seeded.session.id).size)
        assertTrue(learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).all { it.skill == null })
        assertEquals(SessionStatus.COMPLETED, sessions.findById(seeded.session.id).orElseThrow().status)
    }

    @Test
    fun `typed key snapshots resume idempotently across self live and every homework policy`() {
        val modes = com.playsay.vocabulary.dto.VocabularyKeyMode.entries
        val policies = com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.entries
        PracticeDelivery.entries.forEach { delivery ->
            val deliveryPolicies = if (delivery == PracticeDelivery.HOMEWORK) policies else listOf(com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.COMPLETE_SESSION)
            deliveryPolicies.forEach { policy ->
                modes.forEach { keyMode ->
                    val owner = seedOwner("matrix-${delivery.name}-${policy.name}-${keyMode.name}")
                    val assignmentId = UUID.randomUUID().takeIf { delivery == PracticeDelivery.HOMEWORK }
                    val seeded = seedPractice(owner, owner, delivery, PracticeExerciseType.KEYBOARD, VocabularySkill.SPELLING, assignmentId)
                    seeded.practice.keyMode = keyMode
                    seeded.practice.completionPolicy = policy
                    seeded.practice.keyMaterializerSeed = 44
                    seeded.practice.keyNgramSettingsJson = """{"minLength":3,"maxLength":3,"targetLimit":3,"maxRepetitions":1}"""
                    practices.save(seeded.practice)
                    val firstSnapshot = practice.keySet(owner, seeded.session.id)
                    val resumedSnapshot = practice.keySet(owner, seeded.session.id)
                    assertEquals(firstSnapshot.targets, resumedSnapshot.targets)
                    val result = VocabularyKeyResultRequest(
                        clientResultId = "matrix-${seeded.session.id}",
                        attempts = firstSnapshot.targets.map { target ->
                            VocabularyKeyWordAttemptRequest(
                                itemId = seeded.item.id,
                                entryId = seeded.entry.id,
                                errors = 0,
                                resultId = UUID.nameUUIDFromBytes("matrix-${target.targetId}".toByteArray()),
                                targetId = target.targetId,
                                targetType = target.type,
                                position = target.position,
                                typedText = target.text,
                                sourceEntryIds = target.sourceEntryIds,
                                sourceItemIds = target.sourceItemIds,
                            )
                        },
                    )
                    practice.recordKeyResult(seeded.session.id, result)
                    practice.recordKeyResult(seeded.session.id, result)
                    assertEquals(SessionStatus.COMPLETED, sessions.findById(seeded.session.id).orElseThrow().status)
                    assertEquals(firstSnapshot.targets.size, keyResults.findAllBySessionIdOrderByPositionAsc(seeded.session.id).size)
                    assertEquals(
                        when (keyMode) {
                            com.playsay.vocabulary.dto.VocabularyKeyMode.WHOLE_WORDS -> setOf(com.playsay.vocabulary.dto.VocabularyKeyTargetType.WHOLE_WORD)
                            com.playsay.vocabulary.dto.VocabularyKeyMode.CHARACTER_NGRAMS -> setOf(com.playsay.vocabulary.dto.VocabularyKeyTargetType.CHARACTER_NGRAM)
                            com.playsay.vocabulary.dto.VocabularyKeyMode.MIXED -> setOf(com.playsay.vocabulary.dto.VocabularyKeyTargetType.WHOLE_WORD, com.playsay.vocabulary.dto.VocabularyKeyTargetType.CHARACTER_NGRAM)
                        },
                        firstSnapshot.targets.map { it.type }.toSet(),
                    )
                    if (delivery == PracticeDelivery.HOMEWORK) {
                        val evaluation = assignmentProgressEnqueues().last().arguments[2] as VocabularyHomeworkProgressEvaluation
                        val expected = when (policy) {
                            com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.TEACHER_REVIEW -> "AWAITING_REVIEW"
                            com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.MASTERY_TARGET -> "IN_PROGRESS"
                            else -> "COMPLETED"
                        }
                        assertEquals(expected, evaluation.state)
                    }
                }
            }
        }
    }

    @Test
    fun `key resume uses recorded target prefix without conflating parent position or double counting`() {
        val owner = seedOwner("keyboard-durable-resume")
        val seeded = seedPractice(owner, owner, PracticeDelivery.SELF, PracticeExerciseType.KEYBOARD, VocabularySkill.SPELLING)
        seeded.practice.keyMode = com.playsay.vocabulary.dto.VocabularyKeyMode.CHARACTER_NGRAMS
        seeded.practice.keyNgramSettingsJson = """{"minLength":3,"maxLength":3,"targetLimit":3,"maxRepetitions":1}"""
        practices.save(seeded.practice)
        seeded.session.currentItemPosition = 7
        sessions.saveAndFlush(seeded.session)
        val first = practice.keySet(owner, seeded.session.id)
        assertTrue(first.targets.size >= 2)
        val total = first.targets.size
        practice.acknowledgeKeyPosition(owner, seeded.session.id, VocabularyKeyAcknowledgementRequest(total, first.targets.last().targetId))
        val afterAck = practice.keySet(owner, seeded.session.id)
        assertEquals(total, afterAck.completionContext!!.lastAcknowledgedPosition)
        assertEquals(0, afterAck.completionContext!!.lastRecordedPosition)
        assertEquals(7, sessions.findById(seeded.session.id).orElseThrow().currentItemPosition)
        assertTrue(items.findById(seeded.item.id).orElseThrow().completedAt == null)

        fun record(position: Int, resultId: UUID) {
            val target = first.targets[position]
            practice.recordKeyResult(seeded.session.id, VocabularyKeyResultRequest(
                clientResultId = "keyboard-durable-$resultId",
                attempts = listOf(VocabularyKeyWordAttemptRequest(
                    itemId = seeded.item.id, entryId = seeded.entry.id, errors = 0,
                    resultId = resultId, targetId = target.targetId, targetType = target.type,
                    position = target.position, sourceEntryIds = target.sourceEntryIds, sourceItemIds = target.sourceItemIds,
                )),
            ))
        }
        record(1, UUID.randomUUID())
        assertEquals(0, practice.keySet(owner, seeded.session.id).completionContext!!.lastRecordedPosition)
        record(1, UUID.randomUUID())
        assertEquals(1, keyResults.findAllBySessionIdOrderByPositionAsc(seeded.session.id).size)
        record(0, UUID.randomUUID())
        assertEquals(2, practice.keySet(owner, seeded.session.id).completionContext!!.lastRecordedPosition)
        for (position in 2 until total) record(position, UUID.randomUUID())
        assertEquals(total, practice.keySet(owner, seeded.session.id).completionContext!!.lastRecordedPosition)
        assertEquals(SessionStatus.COMPLETED, sessions.findById(seeded.session.id).orElseThrow().status)
        assertEquals(total, keyResults.findAllBySessionIdOrderByPositionAsc(seeded.session.id).size)
        assertEquals(total, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
    }

    @Test
    fun `owner target results survive retries and reject foreign or closed contexts`() {
        val owner = seedOwner("keyboard-target-owner")
        val other = seedOwner("keyboard-target-other")
        val seeded = seedPractice(owner, owner, PracticeDelivery.SELF, PracticeExerciseType.KEYBOARD, VocabularySkill.SPELLING)
        val otherPractice = seedPractice(other, other, PracticeDelivery.SELF, PracticeExerciseType.KEYBOARD, VocabularySkill.SPELLING)
        val target = practice.keySet(owner, seeded.session.id).targets.single()
        val foreignTarget = practice.keySet(other, otherPractice.session.id).targets.single()
        val input = VocabularyKeyTargetResultRequest(target.targetId, errors = 1, durationMs = 500)
        val denied = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
            practice.recordOwnedKeyTarget(other, seeded.session.id, input)
        }
        assertEquals(org.springframework.http.HttpStatus.FORBIDDEN, denied.statusCode)
        val foreign = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
            practice.recordOwnedKeyTarget(owner, seeded.session.id, input.copy(targetId = foreignTarget.targetId))
        }
        assertEquals(org.springframework.http.HttpStatus.NOT_FOUND, foreign.statusCode)
        assertEquals(target.targetId, practice.recordOwnedKeyTarget(owner, seeded.session.id, input).targetId)
        assertEquals(SessionStatus.COMPLETED, sessions.findById(seeded.session.id).orElseThrow().status)
        assertEquals(target.targetId, practice.recordOwnedKeyTarget(owner, seeded.session.id, input.copy(errors = 0)).targetId)
        practice.recordKeyResult(seeded.session.id, VocabularyKeyResultRequest(
            clientResultId = "late-bulk-callback",
            attempts = listOf(VocabularyKeyWordAttemptRequest(
                itemId = seeded.item.id, entryId = seeded.entry.id, errors = 0,
                resultId = UUID.randomUUID(), targetId = target.targetId, targetType = target.type,
                position = target.position, sourceEntryIds = target.sourceEntryIds, sourceItemIds = target.sourceItemIds,
            )),
        ))
        assertEquals(1, keyResults.findAllBySessionIdOrderByPositionAsc(seeded.session.id).size)
        assertEquals(1, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
        assertEquals(1, practice.keySet(owner, seeded.session.id).completionContext!!.lastRecordedPosition)

        otherPractice.session.status = SessionStatus.CANCELLED
        sessions.saveAndFlush(otherPractice.session)
        val closed = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
            practice.recordOwnedKeyTarget(other, otherPractice.session.id, input.copy(targetId = foreignTarget.targetId))
        }
        assertEquals(org.springframework.http.HttpStatus.CONFLICT, closed.statusCode)
        assertTrue(keyResults.findAllBySessionIdOrderByPositionAsc(otherPractice.session.id).isEmpty())
    }

    @Test
    fun `concurrent owner retries accept one target result`() {
        val owner = seedOwner("keyboard-target-concurrent")
        val seeded = seedPractice(owner, owner, PracticeDelivery.SELF, PracticeExerciseType.KEYBOARD, VocabularySkill.SPELLING)
        val target = practice.keySet(owner, seeded.session.id).targets.single()
        val ready = java.util.concurrent.CountDownLatch(2)
        val start = java.util.concurrent.CountDownLatch(1)
        val executor = java.util.concurrent.Executors.newFixedThreadPool(2)
        try {
            val calls = (1..2).map {
                executor.submit<UUID> {
                    ready.countDown()
                    check(start.await(5, java.util.concurrent.TimeUnit.SECONDS))
                    practice.recordOwnedKeyTarget(owner, seeded.session.id, VocabularyKeyTargetResultRequest(target.targetId, 0, 100)).targetId
                }
            }
            assertTrue(ready.await(5, java.util.concurrent.TimeUnit.SECONDS))
            start.countDown()
            assertEquals(listOf(target.targetId, target.targetId), calls.map { it.get(10, java.util.concurrent.TimeUnit.SECONDS) })
        } finally {
            executor.shutdownNow()
        }
        assertEquals(1, keyResults.findAllBySessionIdOrderByPositionAsc(seeded.session.id).size)
        assertEquals(1, learningEvidence.findAllBySessionIdOrderByOccurredAtAsc(seeded.session.id).size)
    }

    @Test
    fun `key target acknowledgement is owner scoped monotonic and returned on reload`() {
        val owner = seedOwner("keyboard-ack")
        val seeded = seedPractice(owner, owner, PracticeDelivery.HOMEWORK, PracticeExerciseType.KEYBOARD, VocabularySkill.SPELLING)
        val keySet = practice.keySet(owner, seeded.session.id)
        val firstTarget = keySet.targets.first()

        val acknowledged = practice.acknowledgeKeyPosition(
            owner,
            seeded.session.id,
            VocabularyKeyAcknowledgementRequest(position = 1, targetId = firstTarget.targetId),
        )
        val staleRetry = practice.acknowledgeKeyPosition(
            owner,
            seeded.session.id,
            VocabularyKeyAcknowledgementRequest(position = 0),
        )

        assertEquals(1, acknowledged.lastAcknowledgedPosition)
        assertEquals(1, staleRetry.lastAcknowledgedPosition)
        assertEquals(1, practice.keySet(owner, seeded.session.id).completionContext?.lastAcknowledgedPosition)
        assertEquals(SessionStatus.IN_PROGRESS, sessions.findById(seeded.session.id).orElseThrow().status)
    }

    @Test
    fun `assignment progress outbox keeps payload state and session revision idempotency`() {
        val owner = seedOwner("outbox")
        val seeded = seedPractice(owner, owner, PracticeDelivery.HOMEWORK, PracticeExerciseType.FLASHCARD)
        seeded.session.status = SessionStatus.IN_PROGRESS
        seeded.session.revision = 3
        seeded.session.attemptCount = 2
        seeded.session.correctCount = 1
        seeded.session.updatedAt = Instant.parse("2026-08-20T10:00:00Z")
        sessions.save(seeded.session)
        val realOutbox = VocabularyAssignmentProgressOutbox(
            integrationOutbox,
            objectMapper,
            "http://127.0.0.1:1",
            "test-token",
            meters,
        )
        val assignmentId = UUID.randomUUID()

        val evaluation = VocabularyHomeworkProgressEvaluation(
            state = "IN_PROGRESS",
            completionRatio = 0.5,
            accuracy = 0.5,
            difficultWordCount = 1,
            distinctGradedPrompts = 1,
            distinctEntries = 1,
            hintsUsed = 0,
            activeDurationMs = 1_000,
            masteryRatio = null,
            completionPolicy = com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.MEANINGFUL_ACTIVITY,
            completionPolicyVersion = "vocabulary-homework-v1",
        )
        realOutbox.enqueue(assignmentId, seeded.session, evaluation)
        realOutbox.enqueue(assignmentId, seeded.session, evaluation)

        val stored = integrationOutbox.findAll().single()
        val payload = objectMapper.readValue(stored.payload, VocabularyAssignmentProgressPayload::class.java)
        assertEquals(3, stored.sessionRevision)
        assertEquals("PENDING", stored.status)
        assertEquals("IN_PROGRESS", payload.state)
        assertEquals(0.5, payload.completionRatio)
        assertEquals(0.5, payload.accuracy)
        assertEquals(1, payload.difficultWordCount)
        realOutbox.deliverDue()
        val retried = integrationOutbox.findById(stored.id).orElseThrow()
        assertEquals("PENDING", retried.status)
        assertEquals(1, retried.attemptCount)
        assertNotNull(retried.lastError)
    }

    @Test
    fun `planned practice introduces words explains answers and never leaks a pending one`() {
        val owner = seedOwner("rich-practice")
        listOf("garden" to "сад", "window" to "окно", "bridge" to "мост", "forest" to "лес").forEach { (source, translation) ->
            seedEntry(owner, source, translation)
        }
        val before = practice.dashboard(owner, owner, null, null)
        val created = practice.selfPractice(owner, VocabularyPracticeSettingsRequest(wordLimit = 4)).sessions.single()
        val introduced = requireNotNull(created.currentItem)

        assertEquals(0, before.dueCount)
        assertEquals(4, before.newCount)
        assertEquals(3, items.findAllBySessionIdOrderByPositionAsc(created.id).first().schemaVersion)
        assertEquals(introduced.prompt, introduced.word?.sourceText)
        assertNotNull(introduced.word?.translation)
        val conflict = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> { practice.summary(owner, created.id) }
        assertEquals(409, conflict.statusCode.value())

        var session = created
        var failedEntry: UUID? = null
        while (session.currentItem != null) {
            val current = requireNotNull(session.currentItem)
            val stored = items.findById(current.id).orElseThrow()
            if (current.exerciseType != PracticeExerciseType.FLASHCARD) assertEquals(null, current.word)
            val fail = current.exerciseType == PracticeExerciseType.MEANING_CHOICE && failedEntry in setOf(null, current.entryId)
            if (fail) failedEntry = current.entryId
            val result = practice.attempt(owner, session.id, VocabularyAttemptRequest(
                clientAttemptId = UUID.randomUUID().toString(), itemId = current.id, sessionRevision = session.revision,
                answer = if (fail) null else stored.answer, rating = PracticeRating.GOOD,
            ))
            if (fail) {
                assertEquals(com.playsay.vocabulary.dto.VocabularyAnswerVerdict.INCORRECT, result.verdict)
                assertEquals(stored.answer, result.word?.translation)
            }
            session = result.session
        }

        val summary = practice.summary(owner, session.id)
        assertEquals(SessionStatus.COMPLETED, session.status)
        assertEquals(listOf(failedEntry), summary.words.filter { it.difficult }.map { it.entryId })
        assertEquals(3, summary.words.size)
        assertEquals(3, summary.attemptCount - summary.correctCount)
        assertNotNull(summary.nextReviewAt)
        assertEquals(summary, practice.summary(owner, session.id))
        val lapsed = skillStates.findByEntryIdAndSkill(requireNotNull(failedEntry), VocabularySkill.MEANING)
        assertEquals("LAPSED", lapsed?.reviewReason)
        assertTrue(skillStates.findDueEntryIds(owner, Instant.now()).isEmpty())
    }

    @Test
    fun `wrong matching pairs are named and make their words difficult`() {
        val owner = seedOwner("matching-feedback")
        listOf("garden" to "сад", "window" to "окно", "bridge" to "мост").forEach { (source, translation) -> seedEntry(owner, source, translation) }
        var session = practice.selfPractice(owner, VocabularyPracticeSettingsRequest(wordLimit = 3)).sessions.single()
        fun answer(value: String?) = practice.attempt(owner, session.id, VocabularyAttemptRequest(
            clientAttemptId = UUID.randomUUID().toString(), itemId = requireNotNull(session.currentItem).id,
            sessionRevision = session.revision, answer = value, rating = PracticeRating.GOOD,
        )).also { session = it.session }
        while (session.currentItem?.exerciseType != PracticeExerciseType.MATCHING) answer(null)
        val expected = items.findById(requireNotNull(session.currentItem).id).orElseThrow().answer.split("|").map { it.split(":") }
        val swapped = listOf(
            "${expected[0][0]}:${expected[1][1]}", "${expected[1][0]}:${expected[0][1]}", "${expected[2][0]}:${expected[2][1]}",
        ).joinToString("|")

        val result = answer(swapped)

        assertEquals(setOf(expected[0][0], expected[1][0]), result.incorrectPairIds.toSet())
        assertEquals(swapped, result.submittedAnswer)
        while (session.currentItem != null) answer(items.findById(requireNotNull(session.currentItem).id).orElseThrow().answer)
        assertEquals(2, practice.summary(owner, session.id).words.count { it.difficult })
    }

    @Test
    fun `self practice without any exercise is refused and new homework freezes the current policy`() {
        val owner = seedOwner("empty-focus")
        val entry = seedEntry(owner, "garden", "сад")
        val refused = org.junit.jupiter.api.assertThrows<org.springframework.web.server.ResponseStatusException> {
            practice.selfPractice(owner, VocabularyPracticeSettingsRequest(
                selection = com.playsay.vocabulary.dto.VocabularySelectionCriteriaRequest(preferredSkills = setOf(VocabularySkill.CONTEXT)),
            ))
        }
        val homework = practice.prepareHomework(VocabularyHomeworkPreparationRequest(
            actorSubject = owner, assignmentId = UUID.randomUUID(), ownerSubjects = listOf(owner),
            completionPolicy = com.playsay.vocabulary.dto.VocabularyHomeworkCompletionPolicy.MASTERY_TARGET,
        ))
        var session = practice.session(owner, homework.sessions.single().sessionId)
        repeat(5) {
            val current = requireNotNull(session.currentItem)
            session = practice.attempt(owner, session.id, VocabularyAttemptRequest(
                clientAttemptId = UUID.randomUUID().toString(), itemId = current.id, sessionRevision = session.revision, rating = PracticeRating.AGAIN,
            )).session
        }

        assertEquals(409, refused.statusCode.value())
        assertEquals("vocabulary-homework-v2", practices.findById(homework.practiceId).orElseThrow().completionPolicyVersion)
        assertEquals(entry.id, session.currentItem?.entryId)
        assertEquals(SessionStatus.IN_PROGRESS, session.status)
    }

    private fun seedOwner(label: String): String {
        val subject = "$label-${UUID.randomUUID()}"
        users.save(
            VocabularyUserProjection(
                id = UUID.randomUUID(),
                keycloakSubject = subject,
                username = label,
                displayName = "$label learner",
            ),
        )
        return subject
    }

    private fun seedEntry(owner: String, source: String, translation: String?): VocabularyEntryEntity =
        entries.save(
            VocabularyEntryEntity(
                ownerSubject = owner,
                sourceText = source,
                normalizedSource = source,
                translation = translation,
                createdBySubject = owner,
                createdAt = Instant.parse("2026-08-20T09:00:00Z"),
                updatedAt = Instant.parse("2026-08-20T09:00:00Z"),
            ),
        )

    private fun seedPractice(
        creator: String,
        owner: String,
        delivery: PracticeDelivery,
        exerciseType: PracticeExerciseType,
        skill: VocabularySkill = VocabularySkill.MEANING,
        assignmentId: UUID? = null,
    ): SeededPractice {
        val now = Instant.parse("2026-08-20T09:00:00Z")
        val entry = seedEntry(owner, "steady", "устойчивый")
        val practiceEntity = practices.save(
            VocabularyPracticeEntity(
                createdBySubject = creator,
                delivery = delivery,
                status = if (delivery == PracticeDelivery.HOMEWORK) PracticeStatus.PUBLISHED else PracticeStatus.ACTIVE,
                assignmentId = assignmentId,
                mode = if (exerciseType == PracticeExerciseType.KEYBOARD) PracticeMode.KEYBOARD else PracticeMode.BALANCED,
                createdAt = now,
                updatedAt = now,
            ),
        )
        val session = sessions.save(
            VocabularyPracticeSessionEntity(
                practiceId = practiceEntity.id,
                ownerSubject = owner,
                status = SessionStatus.NOT_STARTED,
                createdAt = now,
                updatedAt = now,
            ),
        )
        val item = items.save(
            VocabularyPracticeItemEntity(
                sessionId = session.id,
                entryId = entry.id,
                position = 0,
                skill = skill,
                exerciseType = exerciseType,
                prompt = "Translate",
                answer = "steady",
                snapshotJson = objectMapper.writeValueAsString(mapOf("sourceText" to "steady", "translation" to "устойчивый")),
                createdAt = now,
                updatedAt = now,
            ),
        )
        return SeededPractice(practiceEntity, session, item, entry)
    }

    private fun practiceEvents(): List<VocabularyPracticeChangedEvent> =
        applicationEvents.stream(VocabularyPracticeChangedEvent::class.java).toList()

    private fun assignmentProgressEnqueues() =
        Mockito.mockingDetails(assignmentProgress).invocations.filter { it.method.name == "enqueue" }

    private data class SeededPractice(
        val practice: VocabularyPracticeEntity,
        val session: VocabularyPracticeSessionEntity,
        val item: VocabularyPracticeItemEntity,
        val entry: VocabularyEntryEntity,
    )
}
