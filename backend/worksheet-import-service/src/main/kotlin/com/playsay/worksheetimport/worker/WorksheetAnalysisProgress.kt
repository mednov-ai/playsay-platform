package com.playsay.worksheetimport.worker

import com.fasterxml.jackson.databind.ObjectMapper
import com.playsay.worksheetimport.config.WorksheetImportProperties
import com.playsay.worksheetimport.domain.WorksheetImportStatus
import com.playsay.worksheetimport.domain.WorksheetPacketResolution
import com.playsay.worksheetimport.domain.WorksheetPageAnalysis
import com.playsay.worksheetimport.domain.WorksheetReview
import com.playsay.worksheetimport.domain.WorksheetReviewPage
import com.playsay.worksheetimport.entity.WorksheetImportSessionEntity
import com.playsay.worksheetimport.repo.WorksheetAnalysisBudget
import com.playsay.worksheetimport.repo.WorksheetImportPageRepository
import com.playsay.worksheetimport.repo.WorksheetImportSessionRepository
import io.micrometer.core.instrument.Metrics
import java.time.Clock
import java.time.ZoneOffset
import java.util.UUID
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

data class WorksheetAnalysisLease(val sessionId: UUID, val workerId: String)

@Service
class WorksheetAnalysisProgress(
    private val sessions: WorksheetImportSessionRepository,
    private val pages: WorksheetImportPageRepository,
    private val budget: WorksheetAnalysisBudget,
    private val properties: WorksheetImportProperties,
    private val clock: Clock,
    private val mapper: ObjectMapper,
) {
    @Transactional
    fun orderedPages(lease: WorksheetAnalysisLease) =
        ownedSession(lease)?.let { pages.findAllBySessionIdOrderByPageOrder(it.id) }

    // Commit the quota debit and stage attempt together before the processor contacts the provider.
    // A lost response or process crash leaves both debits standing.
    @Transactional
    fun beginAttempt(lease: WorksheetAnalysisLease, pageId: UUID?): Int? {
        val session = ownedSession(lease) ?: return null
        val page = pageId?.let { pages.findByIdAndSessionId(it, session.id) ?: return null }
        val attempts = page?.analysisAttempts ?: session.packetAttempts
        val now = clock.instant()
        val config = properties.analysis
        val stop = when {
            config.provider == "openai" && attempts > config.maxRetries -> "ATTEMPT_LIMIT"
            config.provider == "openai" && !budget.reserve(now.atZone(ZoneOffset.UTC).toLocalDate(), config.maxRequestsPerDay) -> "DAILY_LIMIT"
            else -> null
        }
        if (stop != null) {
            Metrics.counter("playsay.worksheet.import.analysis.denials", "reason", stop).increment()
            if (page != null) page.analysisFailureClass = stop
            finishFailure(session, stop, terminal = true)
            return null
        }
        if (page != null) page.analysisAttempts = attempts + 1 else session.packetAttempts = attempts + 1
        session.leaseUntil = now.plus(config.lease)
        session.updatedAt = now
        return attempts + 1
    }

    @Transactional
    fun completePage(lease: WorksheetAnalysisLease, result: WorksheetPageAnalysis): Boolean {
        val session = ownedSession(lease) ?: return false
        val page = pages.findByIdAndSessionId(result.pageId, session.id) ?: return false
        page.analysis = mapper.writeValueAsString(result)
        page.pageRole = result.role
        page.analysisFailureClass = null
        page.updatedAt = clock.instant()
        return true
    }

    @Transactional
    fun completePacket(lease: WorksheetAnalysisLease, result: WorksheetPacketResolution): Boolean {
        val session = ownedSession(lease) ?: return false
        val associations = result.answerKeyAssociations.associate { it.worksheetPageId to it.answerKeyPageId }
        pages.findAllBySessionIdOrderByPageOrder(session.id).forEach { it.answerKeyPageId = associations[it.id] }
        session.analysis = mapper.writeValueAsString(result)
        session.review = mapper.writeValueAsString(WorksheetReview(
            pages = result.pages.mapIndexed { index, page ->
                WorksheetReviewPage(id = page.pageId, order = index, role = page.role, answerKeyPageId = associations[page.pageId],
                    sections = page.sections, groups = page.groups)
            },
        ))
        session.status = WorksheetImportStatus.REVIEW_REQUIRED
        session.failureClass = null
        session.revision += 1
        releaseLease(session)
        return true
    }

    @Transactional
    fun fail(lease: WorksheetAnalysisLease, pageId: UUID?, failureClass: String) {
        val session = ownedSession(lease) ?: return
        pageId?.let { pages.findByIdAndSessionId(it, session.id) }?.also {
            it.analysisFailureClass = failureClass
            it.updatedAt = clock.instant()
        }
        session.retryCount += 1
        finishFailure(session, failureClass, session.retryCount > properties.analysis.maxRetries)
    }

    private fun ownedSession(lease: WorksheetAnalysisLease) = sessions.lockById(lease.sessionId)?.takeIf {
        it.status == WorksheetImportStatus.ANALYZING && it.leaseOwner == lease.workerId
    }

    private fun finishFailure(session: WorksheetImportSessionEntity, failure: String, terminal: Boolean) {
        if (terminal) {
            session.status = WorksheetImportStatus.FAILED
            session.revision += 1
        }
        session.failureClass = failure
        releaseLease(session)
    }

    private fun releaseLease(session: WorksheetImportSessionEntity) {
        session.leaseOwner = null
        session.leaseUntil = null
        session.updatedAt = clock.instant()
    }
}
