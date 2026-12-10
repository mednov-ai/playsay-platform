package com.playsay.aitutor.service

import com.playsay.aitutor.dto.*
import com.playsay.aitutor.entity.ConversationSessionEntity
import com.playsay.aitutor.entity.StoredSessionStatus
import com.playsay.aitutor.repo.ConversationSessionRepository
import jakarta.annotation.PreDestroy
import org.springframework.beans.factory.annotation.Value
import org.springframework.data.domain.PageRequest
import org.springframework.http.HttpStatus
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.server.ResponseStatusException
import java.security.MessageDigest
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

@Service
class TutorLiveCalls(
    private val provider: LiveTutorProvider,
    private val eligibility: VoiceEligibilityService,
    private val feedback: TutorLiveFeedback,
    private val allowances: DialogAllowanceService,
    private val sessions: ConversationSessionRepository,
    manager: PlatformTransactionManager,
    @param:Value("\${playsay.ai-tutor.live.model:gpt-live-1.1}") private val model: String,
    private val clock: Clock = Clock.systemUTC(),
) {
    // Never store SDP or its fingerprint in the database. An owner retry on a new instance fails closed.
    private data class Answer(val offerDigest: ByteArray, val sdp: String, val until: Instant)
    private data class Claim(val voice: String, val instructions: String, val replay: TutorConnectResponse? = null)
    private val answers = ConcurrentHashMap<UUID, Answer>()
    private val tasks = ScheduledThreadPoolExecutor(4) { task ->
        Thread(task, "ai-tutor-live-close").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }
    private val tx = TransactionTemplate(manager).apply { propagationBehavior = TransactionDefinition.PROPAGATION_REQUIRES_NEW }

    fun capabilities(
        subject: String, age: AgePolicy, request: CreateSessionRequest, voice: String, permittedTransport: Boolean = true,
    ): RealtimeCredentialsResponse {
        val available = request.transport == TutorTransport.CALLS_SDP && permittedTransport && provider.enabled
        if (available) {
            if (request.clientRequestId == null) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Live calls require a client request id")
            eligibility.requireEligible(subject, age)
        }
        return RealtimeCredentialsResponse(available, model, voice, TutorTransport.CALLS_SDP.takeIf { available })
    }

    fun connect(subject: String, id: UUID, request: TutorConnectRequest): TutorConnectResponse {
        if (request.offerSdp.length !in 1..65536 || !request.offerSdp.startsWith("v=0") ||
            !request.offerSdp.lineSequence().any { it.startsWith("m=audio ") }
        ) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Audio SDP offer required")
        val digest = MessageDigest.getInstance("SHA-256").digest(request.offerSdp.toByteArray(Charsets.UTF_8))
        val claim = tx.execute { reserve(subject, id, request.connectionRequestId, digest) }
        claim.replay?.let { return it }
        val dispatchAt = System.nanoTime()
        try {
            val peer = provider.open(request.offerSdp, claim.instructions, claim.voice, listener(id))
            val result = tx.execute {
                val session = authorized(subject, id)
                if (session.liveProviderId != peer.sessionId || session.liveConnectRequest != request.connectionRequestId) conflict()
                session.liveConnectMillis = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - dispatchAt)
                val preparation = allowances.prepareForSession(subject, session.clientRequestId)
                preparation.account?.let { account ->
                    allowances.consume(account, subject, id)
                    session.dialogCreditConsumed = true
                }
                TutorConnectResponse(peer.answerSdp, session.deadline(), allowances.currentAllowance(subject))
            }
            answers[id] = Answer(digest, result.answerSdp, result.expiresAt)
            return result
        } catch (error: Exception) {
            tx.executeWithoutResult {
                sessions.lockSession(id)?.let {
                    it.liveConnectMillis = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - dispatchAt)
                    if (it.status == StoredSessionStatus.ACTIVE) finishLocally(it, failed = true)
                }
            }
            closeIfDue(id)
            if (error is ResponseStatusException) throw error
            throw ResponseStatusException(HttpStatus.BAD_GATEWAY, "Live connection could not be established")
        }
    }

    private fun reserve(subject: String, id: UUID, requestId: UUID, digest: ByteArray): Claim {
        val session = authorized(subject, id)
        allowances.prepareForSession(subject, session.clientRequestId)
        if (session.liveConnectRequest != null) {
            val cached = answers[id]
            if (session.liveConnectRequest != requestId || cached == null || !cached.until.isAfter(clock.instant()) ||
                !MessageDigest.isEqual(cached.offerDigest, digest)
            ) conflict()
            return Claim("", "", TutorConnectResponse(cached.sdp, cached.until, allowances.currentAllowance(subject)))
        }
        // Commit the attempt before dispatch. A lost/ambiguous response must never start a second paid call.
        session.liveConnectRequest = requestId
        val (voice, instructions) = feedback.settings(session)
        return Claim(voice, instructions)
    }

    private fun authorized(subject: String, id: UUID): ConversationSessionEntity {
        if (sessions.ownerOf(id) != subject) throw ResponseStatusException(HttpStatus.NOT_FOUND)
        if (!provider.enabled) throw ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Live voice is disabled")
        val age = eligibility.requireCurrentAge(subject)
        val session = sessions.lockSession(id) ?: conflict()
        if (session.subject != subject || session.liveTransport != TutorTransport.CALLS_SDP.name ||
            session.agePolicy != age.name || !session.activeNow()
        ) conflict()
        return session
    }

    private fun listener(id: UUID) = object : LiveTutorEvents {
        override fun onCreated(providerSessionId: String) {
            val deadline = tx.execute {
                val session = sessions.lockSession(id) ?: conflict()
                if (session.liveProviderId != null) conflict()
                session.liveProviderId = providerSessionId
                session.deadline()
            }
            val delay = Duration.between(clock.instant(), deadline).toMillis().coerceAtLeast(0)
            tasks.schedule({ closers.execute { closeIfDue(id) } }, delay + 1, TimeUnit.MILLISECONDS)
            if (tx.execute { sessions.lockSession(id)?.activeNow() } != true || !provider.enabled) conflict()
        }

        override fun started(providerSessionId: String) {
            tx.executeWithoutResult {
                val session = sessions.lockSession(id) ?: return@executeWithoutResult
                if (session.liveProviderId == providerSessionId && session.activeNow()) session.liveStarted = true
            }
        }

        override fun assessment(providerSessionId: String, callId: String, evaluation: TurnEvaluationRequest): Boolean {
            return tx.execute {
                val session = sessions.lockSession(id) ?: return@execute false
                if (session.liveProviderId != providerSessionId || !session.activeNow() || !session.liveStarted) return@execute false
                feedback.record(id, callId, evaluation)
            }
        }

        override fun finished(providerSessionId: String, voiceSeconds: Long?, backendInputTokens: Long, backendOutputTokens: Long,
                              activeSeconds: Long?, pausedSeconds: Long?) {
            tx.executeWithoutResult {
                val session = sessions.lockSession(id) ?: return@executeWithoutResult
                if (session.liveProviderId != providerSessionId) return@executeWithoutResult
                if (session.status == StoredSessionStatus.ACTIVE) finishLocally(session)
                if (session.liveUsageSeconds == null && voiceSeconds != null && voiceSeconds >= 0) {
                    session.liveUsageSeconds = voiceSeconds
                    session.liveActiveSeconds = activeSeconds?.takeIf { it >= 0 }
                    session.livePausedSeconds = pausedSeconds?.takeIf { it >= 0 }
                    session.liveEnded = true
                }
                session.liveInputTokens = maxOf(session.liveInputTokens ?: 0, backendInputTokens)
                session.liveOutputTokens = maxOf(session.liveOutputTokens ?: 0, backendOutputTokens)
            }
            answers.remove(id)
            if (voiceSeconds == null) closers.execute { closeIfDue(id) }
        }
    }

    fun state(subject: String, id: UUID): TutorLiveStateResponse = tx.execute {
        val session = sessions.findByIdAndSubject(id, subject)?.takeIf { it.liveTransport == TutorTransport.CALLS_SDP.name }
            ?: throw ResponseStatusException(HttpStatus.NOT_FOUND)
        val status = when {
            !provider.enabled || !session.activeNow() -> TutorLiveStatus.CLOSED
            session.liveStarted -> TutorLiveStatus.STARTED
            else -> TutorLiveStatus.CONNECTING
        }
        TutorLiveStateResponse(status, feedback.recent(id))
    }

    fun closeAfterCommit(session: ConversationSessionEntity) {
        if (session.liveTransport == null) return
        TransactionSynchronizationManager.registerSynchronization(object : TransactionSynchronization {
            override fun afterCommit() {
                closeIfDue(session.id)
            }
        })
    }

    fun closeForDeletion(session: ConversationSessionEntity) {
        // Deletion must keep a durable cleanup handle if the provider cannot confirm a hangup.
        session.liveProviderId?.takeUnless { session.liveEnded }?.let { provider.hangup(it) }
        answers.remove(session.id)
    }

    private val closers = java.util.concurrent.Executors.newVirtualThreadPerTaskExecutor()

    @Scheduled(fixedDelay = 1000)
    fun recoverClosures() {
        sessions.findDueLiveCalls(clock.instant(), !provider.enabled, PageRequest.of(0, 100)).forEach { id ->
            closers.execute { closeIfDue(id) }
        }
        answers.entries.removeIf { !it.value.until.isAfter(clock.instant()) }
    }

    private fun closeIfDue(id: UUID) {
        val handle = tx.execute {
            val session = sessions.lockSession(id) ?: return@execute null
            if (session.liveEnded || (provider.enabled && session.activeNow())) return@execute null
            // A short durable lease also orders retries across replicas when an endpoint is slow.
            if (session.liveCloseRetryAt?.isAfter(clock.instant()) == true) return@execute null
            session.liveCloseRetryAt = clock.instant().plusSeconds(20)
            if (session.status == StoredSessionStatus.ACTIVE) finishLocally(session)
            session.liveProviderId
        } ?: return
        answers.remove(id)
        // Keep the handle eligible for retry if the pod stops or the provider cannot acknowledge.
        if (runCatching { provider.hangup(handle) }.isFailure) return
        tx.executeWithoutResult {
            sessions.lockSession(id)?.takeIf { it.liveProviderId == handle }?.liveEnded = true
        }
    }

    private fun finishLocally(session: ConversationSessionEntity, failed: Boolean = false) {
        val now = clock.instant()
        val end = minOf(session.deadline(), now)
        session.status = when {
            !session.deadline().isAfter(now) -> StoredSessionStatus.EXPIRED
            failed -> StoredSessionStatus.FAILED
            else -> StoredSessionStatus.COMPLETED
        }
        session.completedAt = end
        session.durationSeconds = Duration.between(session.startedAt, end).seconds.coerceAtLeast(0)
    }

    @PreDestroy
    fun stop() {
        tasks.shutdownNow()
        closers.shutdown()
        answers.clear()
    }

    private fun ConversationSessionEntity.deadline() = DialogAllowanceService.effectiveExpiry(startedAt, expiresAt)
    private fun ConversationSessionEntity.activeNow() = status == StoredSessionStatus.ACTIVE && !liveEnded && !liveCloseRequested && deadline().isAfter(clock.instant())
    private fun conflict(): Nothing = throw AiTutorResponseException(HttpStatus.CONFLICT, AiTutorErrorCodes.DIALOG_REQUEST_CONFLICT,
        "The live connection is unavailable or this request has already been used")
}
