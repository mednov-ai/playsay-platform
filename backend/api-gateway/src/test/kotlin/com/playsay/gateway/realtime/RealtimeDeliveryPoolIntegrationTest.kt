package com.playsay.gateway.realtime

import java.net.InetSocketAddress
import java.net.URI
import java.security.Principal
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.sql.DataSource
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.ApplicationEventPublisher
import org.springframework.http.HttpHeaders
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.socket.CloseStatus
import org.springframework.web.socket.TextMessage
import org.springframework.web.socket.WebSocketExtension
import org.springframework.web.socket.WebSocketMessage
import org.springframework.web.socket.WebSocketSession

/**
 * Lesson broadcasts run after commit on the request thread, before Spring returns its JDBC
 * connection. A client that stops reading its socket must not keep those connections busy.
 */
@SpringBootTest(
    properties = [
        "spring.datasource.url=jdbc:h2:mem:realtime-delivery-pool;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.datasource.hikari.maximum-pool-size=2",
        "spring.datasource.hikari.connection-timeout=1000",
        "spring.liquibase.enabled=true",
    ],
)
class RealtimeDeliveryPoolIntegrationTest @Autowired constructor(
    private val hub: LessonRealtimeHub,
    private val events: ApplicationEventPublisher,
    private val transactions: TransactionTemplate,
    private val jdbc: JdbcTemplate,
    private val dataSource: DataSource,
) {
    private val stalled = StalledSession()
    private val publishers = Executors.newFixedThreadPool(4)

    @AfterTest
    fun release() {
        stalled.release()
        publishers.shutdownNow()
        hub.unregister(stalled)
    }

    @Test
    fun `a client that stopped reading does not hold database connections after lesson changes`() {
        hub.register(stalled, LessonRealtimePrincipal("teacher-stalled", setOf("TEACHER")))

        val committed = CountDownLatch(4)
        repeat(4) {
            publishers.execute {
                transactions.executeWithoutResult {
                    jdbc.queryForObject("select 1", Int::class.java)
                    events.publishEvent(LessonDeletedEvent(UUID.randomUUID()))
                }
                committed.countDown()
            }
        }

        assertTrue(committed.await(5, TimeUnit.SECONDS), "lesson changes did not finish while a client was stalled")
        dataSource.connection.use { connection ->
            assertEquals(1, jdbc.queryForObject("select 1", Int::class.java))
            assertTrue(connection.isValid(1))
        }
    }

    @Test
    fun `lobby changes reach managers after commit and never after a rollback`() {
        val manager = StalledSession(readsImmediately = true)
        hub.register(manager, LessonRealtimePrincipal("teacher-lobby", setOf("TEACHER")))
        try {
            val rolledBack = UUID.randomUUID()
            transactions.executeWithoutResult { status ->
                events.publishEvent(LessonLobbyChangedEvent(rolledBack))
                assertTrue(manager.received.isEmpty(), "lobby change was sent before commit")
                status.setRollbackOnly()
            }
            val committed = UUID.randomUUID()
            transactions.executeWithoutResult { events.publishEvent(LessonLobbyChangedEvent(committed)) }

            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (manager.received.none { it.contains(committed.toString()) }) {
                check(System.nanoTime() < deadline) { "committed lobby change was not delivered" }
                Thread.sleep(10)
            }
            assertTrue(manager.received.none { it.contains(rolledBack.toString()) })
        } finally {
            hub.unregister(manager)
        }
    }
}

private class StalledSession(private val readsImmediately: Boolean = false) : WebSocketSession {
    val received: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())
    private val gate = CountDownLatch(1)
    private val sessionId = UUID.randomUUID().toString()
    @Volatile private var open = true

    fun release() = gate.countDown()

    override fun sendMessage(message: WebSocketMessage<*>) {
        // A socket whose peer stopped reading: the write waits until the test ends.
        if (!readsImmediately) gate.await(30, TimeUnit.SECONDS)
        received += (message as TextMessage).payload
    }

    override fun getId(): String = sessionId
    override fun getUri(): URI = URI.create("ws://localhost/api/ws/lessons")
    override fun getHandshakeHeaders(): HttpHeaders = HttpHeaders.EMPTY
    override fun getAttributes(): MutableMap<String, Any> = mutableMapOf()
    override fun getPrincipal(): Principal? = null
    override fun getLocalAddress(): InetSocketAddress? = null
    override fun getRemoteAddress(): InetSocketAddress? = null
    override fun getAcceptedProtocol(): String? = null
    override fun setTextMessageSizeLimit(messageSizeLimit: Int) = Unit
    override fun getTextMessageSizeLimit(): Int = 64 * 1024
    override fun setBinaryMessageSizeLimit(messageSizeLimit: Int) = Unit
    override fun getBinaryMessageSizeLimit(): Int = 64 * 1024
    override fun getExtensions(): MutableList<WebSocketExtension> = mutableListOf()
    override fun isOpen(): Boolean = open
    override fun close() {
        open = false
    }
    override fun close(status: CloseStatus) {
        open = false
    }
}
