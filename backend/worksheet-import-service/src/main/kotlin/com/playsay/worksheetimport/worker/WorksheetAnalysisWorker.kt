package com.playsay.worksheetimport.worker

import io.micrometer.core.instrument.Metrics
import io.micrometer.core.instrument.Timer
import com.playsay.worksheetimport.ai.InvalidWorksheetAnalysisException
import com.playsay.worksheetimport.ai.WorksheetAnalysisProvider
import com.playsay.worksheetimport.ai.WorksheetAnalysisProviderException
import com.playsay.worksheetimport.ai.WorksheetAnalysisValidator
import com.playsay.worksheetimport.config.WorksheetImportProperties
import com.playsay.worksheetimport.domain.WorksheetPageDescriptor
import com.playsay.worksheetimport.repo.WorksheetImportSessionRepository
import com.playsay.worksheetimport.service.WorksheetStagingException
import com.playsay.worksheetimport.service.WorksheetStagingStorage
import jakarta.annotation.PreDestroy
import java.time.Clock
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.slf4j.LoggerFactory
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

@Service
class WorksheetAnalysisLeaseService(
    private val sessions: WorksheetImportSessionRepository,
    private val properties: WorksheetImportProperties,
    private val clock: Clock,
) {
    @Transactional
    fun claim(workerId: String, capacity: Int): List<UUID> {
        if (capacity <= 0) return emptyList()
        val now = clock.instant()
        return sessions.lockEligibleForAnalysis(now, capacity).map { session ->
            session.leaseOwner = workerId
            session.leaseUntil = now.plus(properties.analysis.lease)
            session.id
        }
    }
}

@Service
class WorksheetAnalysisProcessor(
    private val progress: WorksheetAnalysisProgress,
    private val storage: WorksheetStagingStorage,
    private val provider: WorksheetAnalysisProvider,
    private val validator: WorksheetAnalysisValidator,
    private val properties: WorksheetImportProperties,
) {
    @Transactional(propagation = Propagation.NEVER)
    fun process(sessionId: UUID, workerId: String) {
        val lease = WorksheetAnalysisLease(sessionId, workerId)
        val pages = progress.orderedPages(lease) ?: return
        var currentPage: UUID? = null
        val timer = Timer.start(Metrics.globalRegistry)
        var outcome = "INTERRUPTED"
        try {
            val analyses = pages.map { page ->
                currentPage = page.id
                page.analysis?.let { validator.parsePage(it, page.id) } ?: run {
                    val content = storage.get(page.rasterStorageKey)
                    val descriptor = WorksheetPageDescriptor(
                        page.id, page.sourceId, page.sourcePageNumber, page.pageOrder, page.width, page.height, page.rasterStorageKey,
                    )
                    val attempt = progress.beginAttempt(lease, page.id) ?: return
                    recordAttempt("page", attempt)
                    val analysis = provider.analyzePage(descriptor, content.bytes, content.contentType, attempt)
                    validator.validatePage(analysis, page.id)
                    if (!progress.completePage(lease, analysis)) return
                    analysis
                }
            }
            currentPage = null
            val attempt = progress.beginAttempt(lease, null) ?: return
            recordAttempt("packet", attempt)
            val orderedIds = pages.map { it.id }
            val result = provider.resolvePacket(orderedIds, analyses, attempt)
            validator.validatePacket(result, orderedIds)
            if (progress.completePacket(lease, result)) outcome = "SUCCESS"
        } catch (failure: Exception) {
            outcome = when (failure) {
                is WorksheetStagingException -> "STORAGE"
                is InvalidWorksheetAnalysisException -> "INVALID_OUTPUT"
                is WorksheetAnalysisProviderException -> "PROVIDER"
                else -> "PROCESSING"
            }
            progress.fail(lease, currentPage, outcome)
            Metrics.counter("playsay.worksheet.import.analysis.failures", "class", outcome).increment()
            Metrics.counter("playsay.worksheet.import.analysis.retries", "class", outcome).increment()
        } finally {
            timer.stop(Metrics.timer("playsay.worksheet.import.analysis.duration", "outcome", outcome))
        }
    }

    private fun recordAttempt(phase: String, attempt: Int) {
        Metrics.counter("playsay.worksheet.import.analysis.attempts",
            "provider", properties.analysis.provider, "phase", phase, "repeat", (attempt > 1).toString()).increment()
    }
}

@Component
class WorksheetAnalysisWorker(
    private val properties: WorksheetImportProperties,
    private val leases: WorksheetAnalysisLeaseService,
    private val processor: WorksheetAnalysisProcessor,
) {
    private val active = AtomicInteger()
    private val executor: ExecutorService =
        Executors.newFixedThreadPool(properties.analysis.concurrency) { runnable ->
            Thread(runnable, "worksheet-analysis").apply { isDaemon = true }
        }

    @Scheduled(fixedDelayString = "\${playsay.worksheet-import.analysis.poll-delay:PT2S}")
    fun poll() {
        if (!properties.enabled) return
        val capacity = properties.analysis.concurrency - active.get()
        if (capacity <= 0) return
        val claimId = "worksheet-${UUID.randomUUID()}"
        leases.claim(claimId, capacity).forEach { sessionId ->
            active.incrementAndGet()
            executor.submit {
                try {
                    processor.process(sessionId, claimId)
                } catch (_: Exception) {
                    logger.warn("Worksheet analysis worker failed with a sanitized processing error")
                } finally {
                    active.decrementAndGet()
                }
            }
        }
    }

    @PreDestroy
    fun shutdown() {
        executor.shutdownNow()
    }

    private companion object {
        val logger = LoggerFactory.getLogger(WorksheetAnalysisWorker::class.java)
    }
}
