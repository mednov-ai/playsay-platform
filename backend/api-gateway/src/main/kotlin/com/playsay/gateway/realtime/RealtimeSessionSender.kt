package com.playsay.gateway.realtime

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import org.slf4j.LoggerFactory
import org.springframework.web.socket.CloseStatus
import org.springframework.web.socket.TextMessage
import org.springframework.web.socket.WebSocketSession
import org.springframework.web.socket.adapter.NativeWebSocketSession

/**
 * Delivers realtime messages off the publishing thread. A publisher only queues the message, so a
 * request thread that still holds a database connection never waits for a client socket. Each
 * session is drained by at most one worker at a time, which keeps its messages in order. A session
 * that falls behind its queue limits or cannot send in time is closed and reported to [onFailure].
 */
class RealtimeSessionSender(
    private val executor: Executor,
    private val limits: RealtimeSendLimits = RealtimeSendLimits(),
) {
    private val queues = ConcurrentHashMap<String, SessionQueue>()

    /**
     * Queues [text] for [session]. Returns false when the session is closed or was just closed
     * for exceeding its limits; [onFailure] then runs once for that session.
     */
    fun send(session: WebSocketSession, text: String, channel: String, onFailure: (WebSocketSession) -> Unit): Boolean {
        if (!session.isOpen) {
            discard(session.id)
            onFailure(session)
            return false
        }
        val queue = queues.computeIfAbsent(session.id) {
            applyBlockingSendTimeout(session)
            SessionQueue(session, channel, onFailure)
        }
        val message = TextMessage(text)
        val bytes = message.payloadLength.toLong()
        val count = queue.count.incrementAndGet()
        val queuedBytes = queue.bytes.addAndGet(bytes)
        queue.messages.add(message)
        if (count > limits.maxQueuedMessages || queuedBytes > limits.maxQueuedBytes) {
            fail(queue, "queue_limit")
            return false
        }
        schedule(queue)
        return true
    }

    /** Drops any queued messages of a session that the hub no longer tracks. */
    fun forget(sessionId: String) {
        discard(sessionId)
    }

    private fun schedule(queue: SessionQueue) {
        if (!queue.draining.compareAndSet(false, true)) return
        try {
            executor.execute { drain(queue) }
        } catch (rejected: RejectedExecutionException) {
            queue.draining.set(false)
            fail(queue, "executor_rejected")
        }
    }

    private fun drain(queue: SessionQueue) {
        while (true) {
            val message = queue.messages.poll()
            if (message == null) {
                queue.draining.set(false)
                // A publisher may have queued after the poll but before the flag was released.
                if (queue.messages.isEmpty() || !queue.draining.compareAndSet(false, true)) return
                continue
            }
            queue.count.decrementAndGet()
            queue.bytes.addAndGet(-message.payloadLength.toLong())
            if (queue.failed.get()) continue
            val started = System.nanoTime()
            try {
                if (!queue.session.isOpen) {
                    fail(queue, "closed")
                    continue
                }
                queue.session.sendMessage(message)
            } catch (caught: Exception) {
                fail(queue, "send_failed")
                continue
            }
            if ((System.nanoTime() - started) / 1_000_000 > limits.sendTimeLimitMillis) fail(queue, "send_timeout")
        }
    }

    private fun fail(queue: SessionQueue, reason: String) {
        if (!queue.failed.compareAndSet(false, true)) return
        queues.remove(queue.session.id, queue)
        queue.messages.clear()
        log.info("realtime_session_closed channel={} reason={}", queue.channel, reason)
        runCatching { queue.session.close(CloseStatus.SESSION_NOT_RELIABLE) }
        queue.onFailure(queue.session)
    }

    private fun discard(sessionId: String): SessionQueue? =
        queues.remove(sessionId)?.also { queue ->
            queue.failed.set(true)
            queue.messages.clear()
        }

    private fun applyBlockingSendTimeout(session: WebSocketSession) {
        val native = (session as? NativeWebSocketSession)
            ?.getNativeSession(jakarta.websocket.Session::class.java)
            ?: return
        native.userProperties[TOMCAT_BLOCKING_SEND_TIMEOUT] = limits.sendTimeLimitMillis
    }

    private class SessionQueue(
        val session: WebSocketSession,
        val channel: String,
        val onFailure: (WebSocketSession) -> Unit,
    ) {
        val messages = ConcurrentLinkedQueue<TextMessage>()
        val count = AtomicInteger()
        val bytes = AtomicLong()
        val draining = AtomicBoolean()
        val failed = AtomicBoolean()
    }

    private companion object {
        val log = LoggerFactory.getLogger(RealtimeSessionSender::class.java)
        const val TOMCAT_BLOCKING_SEND_TIMEOUT = "org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT"
    }
}

data class RealtimeSendLimits(
    val sendTimeLimitMillis: Long = 5_000,
    val maxQueuedMessages: Int = 256,
    val maxQueuedBytes: Long = 512L * 1024,
)
