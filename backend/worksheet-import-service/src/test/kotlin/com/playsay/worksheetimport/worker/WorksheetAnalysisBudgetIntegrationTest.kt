package com.playsay.worksheetimport.worker

import com.playsay.worksheetimport.ai.StubWorksheetAnalysisProvider
import com.playsay.worksheetimport.ai.WorksheetAnalysisProvider
import com.playsay.worksheetimport.ai.WorksheetAnalysisValidator
import com.playsay.worksheetimport.config.WorksheetImportProperties
import com.playsay.worksheetimport.domain.WorksheetImportStatus
import com.playsay.worksheetimport.domain.WorksheetPacketResolution
import com.playsay.worksheetimport.domain.WorksheetPageAnalysis
import com.playsay.worksheetimport.domain.WorksheetPageDescriptor
import com.playsay.worksheetimport.entity.WorksheetImportPageEntity
import com.playsay.worksheetimport.entity.WorksheetImportSessionEntity
import com.playsay.worksheetimport.entity.WorksheetImportSourceEntity
import com.playsay.worksheetimport.repo.WorksheetImportPageRepository
import com.playsay.worksheetimport.repo.WorksheetImportSessionRepository
import com.playsay.worksheetimport.repo.WorksheetImportSourceRepository
import com.playsay.worksheetimport.service.WorksheetImportSessionService
import com.playsay.worksheetimport.service.WorksheetStagingContent
import com.playsay.worksheetimport.service.WorksheetStagingStorage
import java.time.Clock
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.bean.override.mockito.MockitoBean
import org.springframework.transaction.support.TransactionSynchronizationManager

@SpringBootTest(properties = [
    "spring.datasource.url=\${WORKSHEET_BUDGET_TEST_URL:jdbc:h2:mem:worksheet-budget;MODE=PostgreSQL;DB_CLOSE_DELAY=-1}",
    "spring.datasource.username=\${WORKSHEET_BUDGET_TEST_USER:sa}",
    "spring.datasource.password=",
    "spring.liquibase.enabled=true",
    "playsay.worksheet-import.enabled=false",
    "playsay.worksheet-import.analysis.provider=openai",
    "playsay.worksheet-import.analysis.max-requests-per-day=4",
    "playsay.worksheet-import.analysis.max-retries=1",
    "spring.security.oauth2.resourceserver.jwt.jwk-set-uri=http://127.0.0.1:9/unreachable",
])
class WorksheetAnalysisBudgetIntegrationTest {
    @Autowired private lateinit var progress: WorksheetAnalysisProgress
    @Autowired private lateinit var leases: WorksheetAnalysisLeaseService
    @Autowired private lateinit var service: WorksheetImportSessionService
    @Autowired private lateinit var sessions: WorksheetImportSessionRepository
    @Autowired private lateinit var sources: WorksheetImportSourceRepository
    @Autowired private lateinit var pages: WorksheetImportPageRepository
    @Autowired private lateinit var properties: WorksheetImportProperties
    @Autowired private lateinit var validator: WorksheetAnalysisValidator
    @Autowired private lateinit var jdbc: JdbcTemplate
    @MockitoBean private lateinit var clock: Clock

    private val now = AtomicReference(Instant.parse("2026-12-02T12:00:00Z"))
    private val storage = mock(WorksheetStagingStorage::class.java)

    @BeforeEach
    fun resetIsolatedTestDatabase() {
        sessions.deleteAll()
        jdbc.update("update worksheet_analysis_budget set utc_day = DATE '1970-01-01', reserved_calls = 0 where id = 1")
        `when`(clock.instant()).thenAnswer { now.get() }
        `when`(storage.get(anyString())).thenReturn(WorksheetStagingContent("raster".toByteArray(), "image/png"))
    }

    @Test
    fun `long packet extends the lease before each ordered call and survives the initial lease`() {
        val (session, ordered) = packet(3)
        val provider = RecordingProvider { _ ->
            assertFalse(TransactionSynchronizationManager.isActualTransactionActive())
            assertEquals(now.get().plusSeconds(300), sessions.findById(session).get().leaseUntil)
            now.updateAndGet { it.plusSeconds(115) }
            assertEquals(emptyList(), leases.claim("competing-worker", 1))
        }

        processor(provider).process(session, "worker")

        assertEquals(ordered.map { it.toString() } + "packet", provider.calls)
        assertEquals(4, reservations())
        assertEquals(WorksheetImportStatus.REVIEW_REQUIRED, sessions.findById(session).get().status)
        assertEquals(listOf(1, 1, 1), pages.findAllBySessionIdOrderByPageOrder(session).map { it.analysisAttempts })
        assertEquals(1, sessions.findById(session).get().packetAttempts)
    }

    @Test
    fun `concurrent imports cannot debit the last daily slot twice and both retain the manual path`() {
        val candidates = List(2) { packet(1) }
        jdbc.update("update worksheet_analysis_budget set utc_day = DATE '2026-12-02', reserved_calls = 3 where id = 1")
        val start = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        try {
            val futures = candidates.map { (id, _) ->
                pool.submit<Int> {
                    start.await()
                    val provider = RecordingProvider()
                    processor(provider).process(id, "worker")
                    provider.calls.size
                }
            }
            start.countDown()
            assertEquals(listOf(0, 1), futures.map { it.get(15, TimeUnit.SECONDS) }.sorted())
        } finally {
            pool.shutdownNow()
        }

        assertEquals(4, reservations())
        candidates.forEach { (id, _) ->
            assertEquals("DAILY_LIMIT", sessions.findById(id).get().failureClass)
            assertEquals(WorksheetImportStatus.REVIEW_REQUIRED, service.continueManually(id).status)
        }
    }

    @Test
    fun `crash after paid packet response retains page checkpoints and consumes the retry after restart`() {
        val (session, ordered) = packet(1)
        repeat(2) { index ->
            val worker = if (index == 0) "worker" else "restarted"
            val crashed = RecordingProvider { if (it == "packet") throw SimulatedCrash() }
            assertFailsWith<SimulatedCrash> { processor(crashed).process(session, worker) }
            assertEquals(if (index == 0) listOf(ordered.single().toString(), "packet") else listOf("packet"), crashed.calls)
            assertEquals(index + 2, reservations())
            now.updateAndGet { it.plusSeconds(301) }
            assertEquals(listOf(session), leases.claim(if (index == 0) "restarted" else "another-worker", 1))
        }

        val provider = RecordingProvider()
        processor(provider).process(session, "another-worker")
        assertEquals(emptyList(), provider.calls)
        assertEquals("ATTEMPT_LIMIT", sessions.findById(session).get().failureClass)
        assertEquals(2, sessions.findById(session).get().packetAttempts)
        assertEquals(3, reservations())
        assertEquals(WorksheetImportStatus.REVIEW_REQUIRED, service.continueManually(session).status)
    }

    @Test
    fun `manual takeover during a paid call retains manual review and prevents reconciliation`() {
        val (session, _) = packet(1)
        val provider = RecordingProvider { service.continueManually(session) }
        processor(provider).process(session, "worker")
        assertEquals(1, provider.calls.size)
        assertEquals(1, reservations())
        val saved = sessions.findById(session).get()
        assertEquals(WorksheetImportStatus.REVIEW_REQUIRED, saved.status)
        assertNotNull(saved.review)
        assertNull(saved.analysis)
        assertNull(pages.findAllBySessionIdOrderByPageOrder(session).single().analysis)
    }

    @Test
    fun `UTC midnight resets the day but retains stage attempts`() {
        val (id, ordered) = packet(1)
        val lease = WorksheetAnalysisLease(id, "worker")
        assertEquals(1, progress.beginAttempt(lease, ordered.single()))
        now.updateAndGet { it.plusSeconds(86400) }
        assertEquals(2, progress.beginAttempt(lease, ordered.single()))
        assertEquals(1, reservations())
        assertNull(progress.beginAttempt(lease, ordered.single()))
        assertEquals("ATTEMPT_LIMIT", sessions.findById(id).get().failureClass)
    }

    private fun processor(provider: WorksheetAnalysisProvider) = WorksheetAnalysisProcessor(progress, storage, provider, validator, properties)

    private fun reservations() = jdbc.queryForObject("select reserved_calls from worksheet_analysis_budget where id = 1", Int::class.java)

    private fun packet(size: Int): Pair<UUID, List<UUID>> {
        val session = sessions.saveAndFlush(WorksheetImportSessionEntity(
            title = "Synthetic", language = "en", cefrLevel = "A1", ownerSubject = "synthetic-teacher",
            leaseOwner = "worker", leaseUntil = now.get().plusSeconds(300), createdAt = now.get(),
            updatedAt = now.get(), expiresAt = now.get().plusSeconds(172800),
        ))
        val source = sources.saveAndFlush(WorksheetImportSourceEntity(sessionId = session.id, fileName = "fixture.png"))
        val ordered = List(size) { index -> WorksheetImportPageEntity(
            sessionId = session.id, sourceId = source.id, pageOrder = index, sourcePageNumber = index + 1,
            rasterStorageKey = "synthetic-$index", rasterMimeType = "image/png", width = 100, height = 100,
        ) }
        pages.saveAllAndFlush(ordered.reversed())
        return session.id to ordered.map { it.id }
    }

    private class SimulatedCrash : Error()

    private class RecordingProvider(private val afterResponse: (String) -> Unit = {}) : WorksheetAnalysisProvider {
        val calls = mutableListOf<String>()
        private val stub = StubWorksheetAnalysisProvider()
        override fun analyzePage(page: WorksheetPageDescriptor, rasterBytes: ByteArray, mimeType: String, attempt: Int): WorksheetPageAnalysis =
            stub.analyzePage(page, rasterBytes, mimeType).also {
                calls += page.id.toString()
                afterResponse(calls.last())
            }

        override fun resolvePacket(orderedPageIds: List<UUID>, analyses: List<WorksheetPageAnalysis>, attempt: Int): WorksheetPacketResolution =
            stub.resolvePacket(orderedPageIds, analyses).also {
                calls += "packet"
                afterResponse("packet")
            }
    }
}
