package com.playsay.aitutor.service

import com.playsay.aitutor.controller.VoiceEligibilityController
import com.playsay.aitutor.dto.*
import com.playsay.aitutor.entity.*
import com.playsay.aitutor.repo.*
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.web.server.ResponseStatusException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*

@SpringBootTest(properties = [
    "spring.datasource.url=jdbc:h2:mem:voice-eligibility;MODE=PostgreSQL;DB_CLOSE_DELAY=-1",
    "spring.datasource.driver-class-name=org.h2.Driver", "spring.datasource.username=sa", "spring.datasource.password=",
    "spring.liquibase.enabled=false", "spring.jpa.hibernate.ddl-auto=create-drop",
    "spring.security.oauth2.resourceserver.jwt.jwk-set-uri=http://localhost/unused-jwks",
    "playsay.ai-tutor.minors.audio-policy-revision=retention-v1", "playsay.ai-tutor.minors.safety-eval-revision=safety-v1",
    "playsay.ai-tutor.minors.zdr-approval-revision=zdr-v1",
    "playsay.user-data.service-token=unit-deletion",
])
@Import(VoiceEligibilityIntegrationTest.TestProvider::class)
class VoiceEligibilityIntegrationTest {
    @Autowired private lateinit var sessions: AiTutorSessionService
    @Autowired private lateinit var context: org.springframework.context.ApplicationContext
    @Autowired private lateinit var live: TutorLiveCalls
    @Autowired private lateinit var provider: FakeProvider
    @Autowired private lateinit var credits: DialogAllowanceService
    @Autowired private lateinit var adminApi: VoiceEligibilityController
    @Autowired private lateinit var users: LearnerAppUserRepository
    @Autowired private lateinit var profiles: LearnerStudentProfileRepository
    @Autowired private lateinit var records: VoiceEligibilityRepository
    @Autowired private lateinit var purge: AiTutorUserDataService
    @Autowired private lateinit var repository: ConversationSessionRepository
    @Autowired private lateinit var ages: LearnerAgePolicyService
    @Autowired private lateinit var transactions: org.springframework.transaction.support.TransactionTemplate
    private lateinit var admin: LearnerAppUserEntity
    private val request = CreateSessionRequest("maya", "cafe-order", FeedbackMode.EVERY_TURN,
        clientRequestId = UUID.randomUUID(), transport = TutorTransport.CALLS_SDP)
    private val offer = TutorConnectRequest(UUID.randomUUID(), "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n")

    @BeforeEach
    fun setup() {
        admin = user("ADMIN")
        provider.enabled = true
        provider.fail = false
        provider.failHangup = false
        provider.afterCreated = {}
        provider.opens.set(0)
    }

    @Test
    fun `child and teen check current individual consent at reservation connection and same-offer replay`() {
        for (age in listOf(10, 16)) {
            val learner = user("STUDENT", age)
            val subject = learner.keycloakSubject
            val before = provider.opens.get()
            denied { sessions.create(subject, request) }
            val proof = proof(learner)
            var permit = adminApi.verify(jwt(admin, "ADMIN"), learner.id, proof)
            val created = sessions.create(subject, request)
            assertEquals(600, Duration.between(created.startedAt, created.expiresAt).seconds)
            assertTrue(created.realtime!!.available)
            assertEquals(1, credits.currentAllowance(subject).remainingDialogs)
            adminApi.revoke(jwt(admin, "ADMIN"), learner.id, permit.revision)
            denied { live.connect(subject, created.id, offer) }
            val withdrawn = adminApi.read(jwt(admin, "ADMIN"), learner.id)
            assertEquals(HttpStatus.CONFLICT, assertFailsWith<ResponseStatusException> {
                adminApi.verify(jwt(admin, "ADMIN"), learner.id, proof)
            }.statusCode)
            permit = adminApi.verify(jwt(admin, "ADMIN"), learner.id, proof(learner).copy(expectedRevision = withdrawn.revision))
            assertEquals(before, provider.opens.get())
            assertEquals(created.id, sessions.create(subject, request).id)
            val connected = live.connect(subject, created.id, offer)
            assertEquals(0, connected.allowance.remainingDialogs)
            assertEquals(connected, live.connect(subject, created.id, offer))
            assertFailsWith<ResponseStatusException> { live.connect(subject, created.id, offer.copy(offerSdp = offer.offerSdp + "a=change\r\n")) }
            assertFailsWith<ResponseStatusException> { live.connect(subject, created.id, offer.copy(connectionRequestId = UUID.randomUUID())) }
            adminApi.revoke(jwt(admin, "ADMIN"), learner.id, permit.revision)
            denied { sessions.create(subject, request) }
            denied { live.connect(subject, created.id, offer) }
            assertEquals(before + 1, provider.opens.get())
            sessions.finish(subject, created.id)
        }
    }

    @Test
    fun `student age requires independent current adult evidence and rejects a new self-reported age`() {
        val learner = user("STUDENT", 15)
        val subject = learner.keycloakSubject
        val guardian = adminApi.verify(jwt(admin, "ADMIN"), learner.id, proof(learner))
        val profile = profiles.findByUserId(learner.id)!!
        profile.birthDate = LocalDate.now().minusYears(25)
        profiles.save(profile)
        denied { sessions.create(subject, request) }
        assertFailsWith<ResponseStatusException> { adminApi.verify(jwt(admin,"ADMIN"), learner.id, proof(learner)) }
        val adultProof = proof(learner, VoiceEligibilityBasis.ADULT_AGE_VERIFICATION).copy(expectedRevision = guardian.revision)
        adminApi.verify(jwt(admin,"ADMIN"), learner.id, adultProof)
        val session = sessions.create(subject, request)
        profile.birthDate = profile.birthDate!!.plusDays(1)
        profiles.save(profile)
        denied { live.connect(subject, session.id, offer) }
        assertEquals(1, credits.currentAllowance(subject).remainingDialogs)
        assertEquals(0, provider.opens.get())
        val unknown = user("STUDENT")
        assertEquals(HttpStatus.CONFLICT, assertFailsWith<ResponseStatusException> { sessions.create(unknown.keycloakSubject, request) }.statusCode)
    }

    @Test
    fun `age deletion policy safety ZDR and current proof dates are independent conditions`() {
        val child = user("STUDENT", 10)
        val proof = proof(child)
        adminApi.verify(jwt(admin, "ADMIN"), child.id, proof)
        for ((policy, safety, zdr) in listOf(Triple("", "pass", "zdr"), Triple("retention-v1", "", "zdr"), Triple("retention-v1","pass",""))) {
            val eligibility = VoiceEligibilityService(users, profiles, ages, records, repository, com.playsay.aitutor.config.MinorVoicePolicy(policy, safety, zdr, 18))
            denied { transactions.executeWithoutResult { eligibility.requireEligible(child.keycloakSubject, AgePolicy.CHILD) } }
        }
        val record = records.findById(child.id).orElseThrow()
        record.audioPolicyRevision = "withdrawn"
        records.save(record)
        denied { sessions.create(child.keycloakSubject, request) }
        record.audioPolicyRevision = proof.audioPolicyRevision
        record.validUntil = Instant.now().minusSeconds(1)
        records.save(record)
        denied { sessions.create(child.keycloakSubject, request) }
        assertEquals(0, provider.opens.get())
    }

    @Test
    fun `concurrent duplicate negotiation creates one provider session and one credit debit`() {
        val learner = user("STUDENT", 22)
        val subject = learner.keycloakSubject
        adminApi.verify(jwt(admin, "ADMIN"), learner.id, proof(learner, VoiceEligibilityBasis.ADULT_AGE_VERIFICATION))
        val session = sessions.create(subject, request)
        val opening = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        provider.afterCreated = {
            opening.countDown()
            check(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
        }
        try {
            val first = java.util.concurrent.CompletableFuture.supplyAsync { live.connect(subject, session.id, offer) }
            assertTrue(opening.await(3, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals(HttpStatus.CONFLICT, assertFailsWith<ResponseStatusException> { live.connect(subject, session.id, offer) }.statusCode)
            assertEquals(1, credits.currentAllowance(subject).remainingDialogs)
            release.countDown()
            val answer = first.get(3, java.util.concurrent.TimeUnit.SECONDS)
            assertEquals(answer, live.connect(subject, session.id, offer))
            assertEquals(1, provider.opens.get())
            assertEquals(0, credits.currentAllowance(subject).remainingDialogs)
            assertNotNull(repository.findById(session.id).orElseThrow().liveConnectMillis)
        } finally {
            release.countDown()
            provider.afterCreated = {}
            sessions.finish(subject, session.id)
        }
    }

    @Test
    fun `adult paid call is scoped by actor bills once and rejects a further exhausted dialogue`() {
        val adult = user("STUDENT", 24)
        val subject = adult.keycloakSubject
        denied { sessions.create(subject, request) }
        adminApi.verify(jwt(admin, "ADMIN"), adult.id, proof(adult, VoiceEligibilityBasis.ADULT_AGE_VERIFICATION))
        val session = sessions.create(subject, request)
        val other = user("TEACHER")
        assertEquals(HttpStatus.NOT_FOUND, assertFailsWith<ResponseStatusException> { live.connect(other.keycloakSubject,session.id, offer) }.statusCode)
        assertFailsWith<ResponseStatusException> { sessions.finish(other.keycloakSubject, session.id) }
        assertFailsWith<ResponseStatusException> { live.state(other.keycloakSubject, session.id) }
        live.connect(subject, session.id, offer)
        sessions.finish(subject, session.id)
        assertEquals(AiTutorErrorCodes.DIALOG_CREDITS_EXHAUSTED, assertFailsWith<AiTutorResponseException> {
            sessions.create(subject, request.copy(clientRequestId = UUID.randomUUID()))
        }.errorCode)
        assertEquals(1, provider.opens.get())
    }

    @Test
    fun `only an identified school delegate score is stored once and final usage is distinguished from loss`() {
        val subject = user("TEACHER").keycloakSubject
        val session = sessions.create(subject, request)
        live.connect(subject, session.id, offer)
        val handle = repository.findById(session.id).orElseThrow().liveProviderId!!
        val callbacks = provider.callbacks.getValue(handle)
        assertEquals(TutorLiveStatus.CONNECTING, live.state(subject, session.id).status)
        callbacks.started("some-other-call")
        assertEquals(TutorLiveStatus.CONNECTING, live.state(subject, session.id).status)
        callbacks.started(handle)
        val score = TurnEvaluationRequest("evt-1", TurnVerdict.ACCEPTED, GoalResult.MET, "Synthetic answer",
            category = LanguageIssueCategory.CLARITY, encouragement = "Clear")
        assertFalse(callbacks.assessment(handle, "different", score))
        assertFalse(callbacks.assessment(handle, score.clientTurnId, score.copy(original = "")))
        assertFalse(callbacks.assessment("wrong", score.clientTurnId, score))
        assertTrue(callbacks.assessment(handle, score.clientTurnId, score))
        assertTrue(callbacks.assessment(handle, score.clientTurnId, score))
        assertEquals(listOf(score), live.state(subject, session.id).evaluations)
        assertEquals(TutorLiveStatus.STARTED, live.state(subject, session.id).status)
        assertEquals(HttpStatus.FORBIDDEN, assertFailsWith<ResponseStatusException> {
            sessions.appendEvent(subject, session.id, SessionEventRequest("fake", SessionEventType.TURN_EVALUATION, score))
        }.statusCode)
        callbacks.finished(handle, 37, 42, 9, 32, 5)
        assertEquals(TutorLiveStatus.CLOSED, live.state(subject, session.id).status)
        val stored = repository.findById(session.id).orElseThrow()
        assertEquals(37, stored.liveUsageSeconds)
        assertEquals(32, stored.liveActiveSeconds)
        assertEquals(5, stored.livePausedSeconds)
        assertEquals(42, stored.liveInputTokens)
        assertEquals(9, stored.liveOutputTokens)
        val finished = sessions.finish(subject, session.id)
        assertEquals(true, finished.liveUsageConfirmed)
        assertEquals(1, finished.summary?.acceptedTurns)
    }

    @Test
    fun `stub rollback and old clients cannot open new paid calls and bounded cleanup retries independently`() {
        val subject = user("TEACHER").keycloakSubject
        val session = sessions.create(subject, request)
        live.connect(subject, session.id, offer)
        val handle = repository.findById(session.id).orElseThrow().liveProviderId!!
        provider.enabled = false
        provider.failHangup = true
        live.recoverClosures()
        assertFalse(repository.findById(session.id).orElseThrow().liveEnded)
        provider.failHangup = false
        repository.save(repository.findById(session.id).orElseThrow().also { it.liveCloseRetryAt = Instant.now().minusSeconds(1) })
        live.recoverClosures()
        awaitClose(handle)
        assertFalse(sessions.finish(subject, session.id).liveUsageConfirmed!!)
        assertFailsWith<ResponseStatusException> { live.connect(subject, session.id, offer) }
        val other = user("STUDENT", 12)
        val stub = sessions.create(other.keycloakSubject, request)
        assertFalse(stub.realtime!!.available)
        assertEquals(1, credits.currentAllowance(other.keycloakSubject).remainingDialogs)
        sessions.finish(other.keycloakSubject, stub.id)
        provider.enabled = true
        val legacy = sessions.create(other.keycloakSubject, request.copy(clientRequestId = UUID.randomUUID(), transport = null))
        assertFalse(legacy.realtime!!.available)
        assertEquals(1, provider.opens.get())
    }

    @Test
    fun `partial creation failures are closed without debit and browser loss or timeout terminates paid peer`() {
        val subject = user("TEACHER").keycloakSubject
        val adult = user("STUDENT", 23)
        val adultSubject = adult.keycloakSubject
        adminApi.verify(jwt(admin, "ADMIN"), adult.id, proof(adult, VoiceEligibilityBasis.ADULT_AGE_VERIFICATION))
        val failed = sessions.create(adultSubject, request)
        provider.fail = true
        assertEquals(HttpStatus.BAD_GATEWAY, assertFailsWith<ResponseStatusException> { live.connect(adultSubject, failed.id, offer) }.statusCode)
        val failedSession = repository.findById(failed.id).orElseThrow()
        assertTrue(provider.closed.contains(failedSession.liveProviderId))
        assertEquals(StoredSessionStatus.FAILED, failedSession.status)
        assertEquals(1, credits.currentAllowance(adultSubject).remainingDialogs)
        assertFalse(failedSession.dialogCreditConsumed)
        provider.fail = false
        val disconnected = sessions.create(subject, request.copy(clientRequestId = UUID.randomUUID()))
        live.connect(subject, disconnected.id, offer)
        val id = repository.findById(disconnected.id).orElseThrow().liveProviderId!!
        provider.callbacks.getValue(id).finished(id, null, 3, 1, null, null)
        live.recoverClosures()
        awaitClose(id)
        val expired = sessions.create(subject, request.copy(clientRequestId = UUID.randomUUID()))
        live.connect(subject, expired.id, offer)
        val row = repository.findById(expired.id).orElseThrow()
        row.expiresAt = Instant.now().minusSeconds(1)
        repository.save(row)
        live.recoverClosures()
        awaitClose(row.liveProviderId!!)
        val archived = repository.findById(row.id).orElseThrow()
        assertTrue(provider.closed.contains(archived.liveProviderId))
        assertEquals(StoredSessionStatus.EXPIRED, archived.status)
        assertNull(archived.liveUsageSeconds)
    }

    @Test
    fun `replacement stub process drains a durable handle without a sideband or cached answer`() {
        val subject = user("TEACHER").keycloakSubject
        val school = sessions.create(subject, request)
        live.connect(subject, school.id, offer)
        val handle = repository.findById(school.id).orElseThrow().liveProviderId!!
        val restoredProvider = FakeProvider().apply { enabled = false }
        val replacement = TutorLiveCalls(
            restoredProvider, context.getBean(VoiceEligibilityService::class.java), context.getBean(TutorLiveFeedback::class.java),
            credits, repository, context.getBean(org.springframework.transaction.PlatformTransactionManager::class.java), "gpt-live-1.1",
        )
        try {
            replacement.recoverClosures()
            awaitClose(handle, restoredProvider)
            assertEquals(0, restoredProvider.opens.get())
            assertTrue(restoredProvider.callbacks.isEmpty())
            assertNull(repository.findById(school.id).orElseThrow().liveUsageSeconds)
        } finally {
            replacement.stop()
        }
    }

    @Test
    fun `server deadline fires without polling the school from the browser`() {
        val subject = user("TEACHER").keycloakSubject
        val school = sessions.create(subject, request)
        repository.save(repository.findById(school.id).orElseThrow().also { it.expiresAt = Instant.now().plusMillis(750) })
        live.connect(subject, school.id, offer)
        val handle = repository.findById(school.id).orElseThrow().liveProviderId!!
        awaitClose(handle)
        assertEquals(StoredSessionStatus.EXPIRED, repository.findById(school.id).orElseThrow().status)
    }

    @Test
    fun `user deletion closes a paid conversation before erasing the controller handle and proof`() {
        val adult = user("STUDENT", 23)
        val subject = adult.keycloakSubject
        adminApi.verify(jwt(admin, "ADMIN"), adult.id, proof(adult, VoiceEligibilityBasis.ADULT_AGE_VERIFICATION))
        val school = sessions.create(subject, request)
        live.connect(subject, school.id, offer)
        val handle = repository.findById(school.id).orElseThrow().liveProviderId!!
        provider.failHangup = true
        assertFails { purge.purge(subject, "unit-deletion") }
        assertTrue(repository.existsById(school.id))
        provider.failHangup = false
        purge.purge(subject, "unit-deletion")
        assertTrue(provider.closed.contains(handle))
        assertFalse(repository.existsById(school.id))
        assertFalse(records.existsById(adult.id))
    }

    @Test
    fun `JWT and database roles are both required and principals cannot grant themselves access`() {
        val learner = user("STUDENT", 12)
        for (actor in listOf(jwt(learner,"STUDENT"), jwt(user("TEACHER"),"TEACHER"), jwt(user("TEACHER"),"ADMIN"), jwt(admin,"TEACHER"))) {
            forbidden { adminApi.read(actor, learner.id) }
            forbidden { adminApi.verify(actor, learner.id, proof(learner)) }
            forbidden { adminApi.revoke(actor, learner.id, UUID.randomUUID()) }
        }
        val self = user("STUDENT,ADMIN", 16)
        forbidden { adminApi.verify(jwt(self, "ADMIN"), self.id, proof(self)) }
        assertFalse(records.existsById(learner.id))
        assertFalse(records.existsById(self.id))
    }

    private fun awaitClose(handle: String, source: FakeProvider = provider) {
        val limit = System.nanoTime() + Duration.ofSeconds(3).toNanos()
        while (!source.closed.contains(handle) && System.nanoTime() < limit) Thread.sleep(10)
        assertTrue(source.closed.contains(handle))
    }

    private fun denied(action: () -> Unit) {
        val error = assertFailsWith<AiTutorResponseException> { action() }
        assertEquals(HttpStatus.FORBIDDEN, error.statusCode)
        assertEquals(AiTutorErrorCodes.VOICE_NOT_AUTHORIZED, error.errorCode)
    }

    private fun forbidden(action: () -> Unit) {
        assertEquals(HttpStatus.FORBIDDEN, assertFailsWith<ResponseStatusException> { action() }.statusCode)
    }

    private fun user(roles: String, age: Int? = null): LearnerAppUserEntity {
        val user = users.save(LearnerAppUserEntity(keycloakSubject=UUID.randomUUID().toString(), roles=roles))
        if (age != null) profiles.save(LearnerStudentProfileEntity(userId=user.id, birthDate=LocalDate.now().minusYears(age.toLong()).minusDays(1)))
        return user
    }

    private fun jwt(user: LearnerAppUserEntity, role: String) = JwtAuthenticationToken(
        Jwt.withTokenValue("fixture").header("alg", "none").subject(user.keycloakSubject)
            .claim("realm_access", mapOf("roles" to listOf(role))).build(),
    )

    private fun proof(user: LearnerAppUserEntity, basis: VoiceEligibilityBasis = VoiceEligibilityBasis.GUARDIAN_CONSENT) = VerifyVoiceEligibilityRequest(
        basis, profiles.findByUserId(user.id)!!.birthDate!!, UUID.randomUUID(),
        "retention-v1".takeIf { basis == VoiceEligibilityBasis.GUARDIAN_CONSENT }, Instant.now().plusSeconds(3600),
    )

    @TestConfiguration
    class TestProvider {
        @Bean @Primary fun fakeProvider() = FakeProvider()
    }

    class FakeProvider : LiveTutorProvider {
        @Volatile override var enabled = true
        @Volatile var fail = false
        @Volatile var afterCreated: () -> Unit = {}
        @Volatile var failHangup = false
        val opens = AtomicInteger()
        val callbacks = ConcurrentHashMap<String, LiveTutorEvents>()
        val closed = ConcurrentHashMap.newKeySet<String>()
        override fun open(offerSdp: String, instructions: String, voice: String, events: LiveTutorEvents): LiveTutorConnection {
            opens.incrementAndGet()
            val id = UUID.randomUUID().toString()
            events.onCreated(id)
            callbacks[id] = events
            afterCreated()
            check(!fail)
            return object : LiveTutorConnection {
                override val sessionId = id
                override val answerSdp = "v=0\r\na=fixture\r\n"
                override fun close() { hangup(id) }
            }
        }
        override fun hangup(sessionId: String) {
            check(!failHangup)
            closed.add(sessionId)
        }
    }
}
