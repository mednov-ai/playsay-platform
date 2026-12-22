package com.playsay.gateway.service.homework

import com.playsay.gateway.repo.HomeworkScreeningJobRepo
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.DisposableBean
import org.springframework.beans.factory.annotation.Value
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/** Runs one queued first check. Learner content never reaches logs: only job ids and failure classes do. */
@Component
class HomeworkScreeningService(
    private val jobRepo: HomeworkScreeningJobRepo,
    private val queue: HomeworkScreeningQueue,
    private val inputBuilder: HomeworkScreeningInputBuilder,
    private val stubEngine: StubHomeworkScreeningEngine,
    private val openAiEngine: OpenAiHomeworkScreeningEngine,
    @param:Value("\${playsay.ai.provider:stub}") private val provider: String,
) {
    fun process(jobId: UUID) {
        val job = jobRepo.findById(jobId).orElse(null) ?: return
        try {
            val input = inputBuilder.build(job)
            if (input == null) {
                queue.cancel(jobId)
                return
            }
            val engine = engine()
            queue.complete(jobId, engine.screen(input), engine.model)
        } catch (exception: Exception) {
            logger.warn("Homework screening job failed id={} cause={}", jobId, exception.javaClass.simpleName)
            queue.fail(jobId)
        }
    }

    private fun engine(): HomeworkScreeningEngine =
        if (provider.trim().lowercase() == "openai") openAiEngine else stubEngine

    private companion object {
        val logger = LoggerFactory.getLogger(HomeworkScreeningService::class.java)
    }
}

/** Polls the queue; the provider call runs on its own thread so other scheduled work is never held up. */
@Component
class HomeworkScreeningWorker(
    private val queue: HomeworkScreeningQueue,
    private val service: HomeworkScreeningService,
    @param:Value("\${playsay.homework.screening.enabled:false}") private val enabled: Boolean,
) : DisposableBean {
    private val busy = AtomicBoolean(false)
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { task ->
        Thread(task, "homework-screening").apply { isDaemon = true }
    }

    @Scheduled(fixedDelayString = "\${playsay.homework.screening.poll-delay-ms:5000}")
    fun dispatch() {
        if (!enabled || !busy.compareAndSet(false, true)) return
        val jobId = runCatching { queue.claimNext() }.getOrElse { exception ->
            logger.warn("Could not claim homework screening job cause={}", exception.javaClass.simpleName)
            null
        }
        if (jobId == null) {
            busy.set(false)
            return
        }
        runCatching {
            executor.execute {
                try {
                    service.process(jobId)
                } finally {
                    busy.set(false)
                }
            }
        }.onFailure { busy.set(false) }
    }

    override fun destroy() {
        executor.shutdownNow()
    }

    private companion object {
        val logger = LoggerFactory.getLogger(HomeworkScreeningWorker::class.java)
    }
}
