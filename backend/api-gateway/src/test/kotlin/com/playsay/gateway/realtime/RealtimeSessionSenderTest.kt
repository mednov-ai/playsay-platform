package com.playsay.gateway.realtime

import java.net.InetSocketAddress
import java.net.URI
import java.security.Principal
import java.util.Collections
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.springframework.http.HttpHeaders
import org.springframework.web.socket.CloseStatus
import org.springframework.web.socket.TextMessage
import org.springframework.web.socket.WebSocketExtension
import org.springframework.web.socket.WebSocketMessage
import org.springframework.web.socket.WebSocketSession

/** Runs sends on the publishing thread, for hub tests that assert on delivered messages directly. */
fun inlineRealtimeSender(): RealtimeSessionSender = RealtimeSessionSender(Executor(Runnable::run))

class RealtimeSessionSenderTest {
    private val pool = Executors.newFixedThreadPool(4)

    @AfterTest
    fun shutdown() {
        pool.shutdownNow()
    }

    @Test
    fun `keeps the order of messages within one session`() {
        // Room for the whole batch: on a single-CPU runner the worker may not drain while the test publishes.
        val sender = RealtimeSessionSender(pool, RealtimeSendLimits(maxQueuedMessages = 1_000, maxQueuedBytes = 1L shl 20))
        val session = ControlledSession()
        repeat(500) { index -> assertTrue(sender.send(session, "$index", "lessons") { }) }

        session.awaitMessages(500)
        assertEquals((0 until 500).map(Int::toString), session.sent.toList())
    }

    @Test
    fun `a session that stopped reading delays neither the publisher nor other sessions`() {
        val sender = RealtimeSessionSender(pool)
        val stalled = ControlledSession(blockSends = true)
        val healthy = ControlledSession()

        val started = System.nanoTime()
        sender.send(stalled, "first", "lessons") { }
        sender.send(stalled, "second", "lessons") { }
        sender.send(healthy, "update", "lessons") { }
        val publishMillis = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)

        healthy.awaitMessages(1)
        assertEquals(listOf("update"), healthy.sent.toList())
        assertTrue(publishMillis < 200, "publishing waited $publishMillis ms")
        assertTrue(stalled.sent.isEmpty())
        stalled.release()
    }

    @Test
    fun `closes a session whose queue exceeds the limit and reports it once`() {
        val sender = RealtimeSessionSender(pool, RealtimeSendLimits(maxQueuedMessages = 3))
        val stalled = ControlledSession(blockSends = true)
        val failures = AtomicInteger()

        val accepted = sendUntilRefused(10) { index -> sender.send(stalled, "message-$index", "lessons") { failures.incrementAndGet() } }

        assertTrue(accepted in 3..4, "accepted $accepted messages")
        assertEquals(1, failures.get())
        assertEquals(CloseStatus.SESSION_NOT_RELIABLE, stalled.closeStatus)
        stalled.release()
    }

    @Test
    fun `closes a session whose queued bytes exceed the limit`() {
        val sender = RealtimeSessionSender(pool, RealtimeSendLimits(maxQueuedBytes = 1_000))
        val stalled = ControlledSession(blockSends = true)
        val failures = AtomicInteger()

        val accepted = sendUntilRefused(10) { sender.send(stalled, "x".repeat(600), "chat") { failures.incrementAndGet() } }

        assertTrue(accepted in 1..2, "accepted $accepted messages")
        assertEquals(1, failures.get())
        assertEquals(CloseStatus.SESSION_NOT_RELIABLE, stalled.closeStatus)
        stalled.release()
    }

    @Test
    fun `closes a session whose send fails or exceeds the time limit`() {
        val failing = ControlledSession(failSends = true)
        val slow = ControlledSession(sendDelayMillis = 150)
        val failures = Collections.synchronizedList(mutableListOf<String>())
        val sender = RealtimeSessionSender(pool, RealtimeSendLimits(sendTimeLimitMillis = 50))

        sender.send(failing, "a", "lessons") { failures += "failing" }
        sender.send(slow, "b", "lessons") { failures += "slow" }

        waitUntil { failures.size == 2 }
        assertEquals(setOf("failing", "slow"), failures.toSet())
        assertEquals(CloseStatus.SESSION_NOT_RELIABLE, failing.closeStatus)
        assertEquals(CloseStatus.SESSION_NOT_RELIABLE, slow.closeStatus)
    }

    @Test
    fun `reports a closed session without queuing`() {
        val sender = RealtimeSessionSender(pool)
        val closed = ControlledSession().apply { close() }
        val failures = AtomicInteger()

        assertFalse(sender.send(closed, "late", "lessons") { failures.incrementAndGet() })
        assertEquals(1, failures.get())
        assertTrue(closed.sent.isEmpty())
    }

    /** Sends until the first refusal and returns how many messages were accepted before it. */
    private fun sendUntilRefused(attempts: Int, send: (Int) -> Boolean): Int {
        repeat(attempts) { index -> if (!send(index)) return index }
        error("no message was refused")
    }

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!condition()) {
            check(System.nanoTime() < deadline) { "condition not reached" }
            Thread.sleep(10)
        }
    }
}

private class ControlledSession(
    private val blockSends: Boolean = false,
    private val failSends: Boolean = false,
    private val sendDelayMillis: Long = 0,
) : WebSocketSession {
    val sent: MutableList<String> = Collections.synchronizedList(mutableListOf())
    @Volatile var closeStatus: CloseStatus? = null
    private val gate = CountDownLatch(1)
    private val sessionId = UUID.randomUUID().toString()
    @Volatile private var open = true

    fun release() = gate.countDown()

    fun awaitMessages(count: Int) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (sent.size < count) {
            check(System.nanoTime() < deadline) { "received ${sent.size} of $count messages" }
            Thread.sleep(5)
        }
    }

    override fun sendMessage(message: WebSocketMessage<*>) {
        if (blockSends) gate.await(10, TimeUnit.SECONDS)
        if (sendDelayMillis > 0) Thread.sleep(sendDelayMillis)
        if (failSends) throw java.io.IOException("broken pipe")
        sent += (message as TextMessage).payload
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
        closeStatus = status
        open = false
    }
}
