package com.playsay.gateway.config

import com.playsay.gateway.realtime.RealtimeSendLimits
import com.playsay.gateway.realtime.RealtimeSessionSender
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.springframework.beans.factory.DisposableBean
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration

/**
 * Worker pool for realtime WebSocket delivery. It is deliberately not exposed as an Executor bean,
 * so it does not replace the executor Spring uses for @Async methods.
 */
@Configuration
class RealtimeDeliveryConfig(
    @param:Value("\${playsay.realtime.delivery-threads:4}") private val threads: Int,
    @param:Value("\${playsay.realtime.send-time-limit-ms:5000}") private val sendTimeLimitMillis: Long,
    @param:Value("\${playsay.realtime.max-queued-messages:256}") private val maxQueuedMessages: Int,
    @param:Value("\${playsay.realtime.max-queued-bytes:524288}") private val maxQueuedBytes: Long,
) : DisposableBean {
    private val workerNumber = AtomicInteger()
    private val executor: ExecutorService = ThreadPoolExecutor(
        threads.coerceAtLeast(1),
        threads.coerceAtLeast(1),
        60,
        TimeUnit.SECONDS,
        LinkedBlockingQueue(),
    ) { runnable ->
        Thread(runnable, "realtime-delivery-${workerNumber.incrementAndGet()}").apply { isDaemon = true }
    }

    @Bean
    fun realtimeSessionSender(): RealtimeSessionSender = RealtimeSessionSender(
        executor,
        RealtimeSendLimits(
            sendTimeLimitMillis = sendTimeLimitMillis,
            maxQueuedMessages = maxQueuedMessages,
            maxQueuedBytes = maxQueuedBytes,
        ),
    )

    override fun destroy() {
        executor.shutdown()
        executor.awaitTermination(5, TimeUnit.SECONDS)
    }
}
