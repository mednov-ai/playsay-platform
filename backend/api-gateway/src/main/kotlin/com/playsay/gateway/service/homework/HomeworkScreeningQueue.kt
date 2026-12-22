package com.playsay.gateway.service.homework

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.config.HomeworkProperties
import com.playsay.gateway.entity.HomeworkScreeningJobEntity
import com.playsay.gateway.repo.HomeworkScreeningJobRepo
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.springframework.data.domain.PageRequest
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

/** Durable queue of automatic first checks: one job per submitted version of a picture worksheet. */
@Component
class HomeworkScreeningQueue(
    private val jobRepo: HomeworkScreeningJobRepo,
    private val properties: HomeworkProperties,
    private val clock: Clock,
) {
    private val objectMapper: ObjectMapper = jacksonObjectMapper()

    /** Queues a check only for non-empty picture work; an older version's check is withdrawn. */
    @Transactional
    fun enqueue(work: HomeworkSubmittedWork) {
        val active = jobRepo.findBySubmissionIdOrderByCreatedAtDesc(work.submissionId)
        if (!properties.screening.enabled || !eligible(work)) {
            cancel(active, keep = null)
            return
        }
        val hash = sha256(work.content)
        val existing = active.firstOrNull { job -> job.contentHash == hash }
        cancel(active, keep = existing?.id)
        if (existing != null) {
            if (existing.status == HomeworkScreeningStatuses.CANCELLED) {
                existing.status = HomeworkScreeningStatuses.PENDING
                existing.attempts = 0
                existing.nextAttemptAt = null
                existing.updatedAt = Instant.now(clock)
                jobRepo.save(existing)
            }
            return
        }
        val now = Instant.now(clock)
        jobRepo.save(
            HomeworkScreeningJobEntity(
                id = UUID.randomUUID(),
                submissionId = work.submissionId,
                assignmentId = work.assignmentId,
                studentUserId = work.studentUserId,
                contentHash = hash,
                status = HomeworkScreeningStatuses.PENDING,
                createdAt = now,
                updatedAt = now,
            ),
        )
    }

    @Transactional
    fun claimNext(): UUID? {
        val now = Instant.now(clock)
        val job = jobRepo.findClaimable(
            readyStatuses = listOf(HomeworkScreeningStatuses.PENDING, HomeworkScreeningStatuses.RETRY),
            runningStatus = HomeworkScreeningStatuses.RUNNING,
            now = now,
            pageable = PageRequest.of(0, 1),
        ).firstOrNull() ?: return null
        job.status = HomeworkScreeningStatuses.RUNNING
        job.attempts += 1
        job.leaseUntil = now.plus(Duration.ofSeconds(properties.screening.leaseSeconds))
        job.updatedAt = now
        jobRepo.save(job)
        return job.id
    }

    @Transactional
    fun complete(jobId: UUID, result: HomeworkScreeningResult, model: String?) {
        val job = running(jobId) ?: return
        job.status = HomeworkScreeningStatuses.DONE
        job.verdict = result.verdict
        job.summary = result.summary
        job.findings = objectMapper.writeValueAsString(result.findings)
        job.model = model
        close(job)
    }

    @Transactional
    fun cancel(jobId: UUID) {
        val job = running(jobId) ?: return
        job.status = HomeworkScreeningStatuses.CANCELLED
        close(job)
    }

    /** Retries a failed check a bounded number of times, then reports it as unavailable. */
    @Transactional
    fun fail(jobId: UUID) {
        val job = running(jobId) ?: return
        val now = Instant.now(clock)
        if (job.attempts >= properties.screening.maxAttempts) {
            job.status = HomeworkScreeningStatuses.FAILED
            job.nextAttemptAt = null
        } else {
            job.status = HomeworkScreeningStatuses.RETRY
            job.nextAttemptAt = now.plus(Duration.ofSeconds(properties.screening.retryDelaySeconds * job.attempts))
        }
        close(job)
    }

    private fun running(jobId: UUID): HomeworkScreeningJobEntity? =
        jobRepo.findById(jobId).orElse(null)?.takeIf { job -> job.status == HomeworkScreeningStatuses.RUNNING }

    private fun close(job: HomeworkScreeningJobEntity) {
        job.leaseUntil = null
        job.updatedAt = Instant.now(clock)
        jobRepo.save(job)
    }

    private fun cancel(jobs: List<HomeworkScreeningJobEntity>, keep: UUID?) {
        jobs.filter { job -> job.id != keep && job.status != HomeworkScreeningStatuses.CANCELLED }.forEach { job ->
            job.status = HomeworkScreeningStatuses.CANCELLED
            close(job)
        }
    }

    private fun eligible(work: HomeworkSubmittedWork): Boolean =
        work.effortState == HomeworkEffortStates.HAS_WORK &&
            work.traits.imageBlocks.any { block -> block.assetId != null } &&
            HomeworkEffortEvaluator.hasAnnotations(runCatching { objectMapper.readTree(work.content) }.getOrNull())

    companion object {
        fun sha256(content: String): String =
            MessageDigest.getInstance("SHA-256").digest(content.toByteArray(StandardCharsets.UTF_8))
                .joinToString("") { byte -> "%02x".format(byte) }
    }
}
