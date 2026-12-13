package com.playsay.gateway.service.catalog

import io.micrometer.core.instrument.MeterRegistry
import jakarta.annotation.PreDestroy
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@Component
class CatalogEnrichmentWorker(
    private val queue: CatalogEnrichmentQueue,
    private val sources: CatalogTeachingSource,
    private val classifier: CatalogPageClassifier,
    private val metrics: MeterRegistry,
    @param:Value("\${playsay.catalog.enrichment.enabled:true}") private val enabled: Boolean,
    @param:Value("\${playsay.catalog.enrichment.batch-size:4}") private val batch: Int,
    private val budget: CatalogEnrichmentBudget? = null,
) {
    private val executor = Executors.newSingleThreadExecutor { work -> Thread(work, "material-catalog-classifier").apply { isDaemon = true } }
    private val busy = AtomicBoolean(false)

    @Scheduled(fixedDelayString = "\${playsay.catalog.enrichment.interval-ms:30000}", initialDelayString = "\${playsay.catalog.enrichment.interval-ms:30000}")
    fun dispatch() {
        if (!enabled || !busy.compareAndSet(false, true)) return
        executor.execute {
            try {
                processBatch()
            } catch (_: Exception) {
                // Source data, asset keys and provider payloads must never enter diagnostics.
                LoggerFactory.getLogger(javaClass).warn("Catalog classification poll failed")
            } finally {
                busy.set(false)
            }
        }
    }

    internal fun processBatch() {
        repeat(batch.coerceIn(1, 16)) {
            val claim = queue.claim(classifier.configured()) ?: return
            process(claim)
        }
    }

    private fun process(claim: CatalogClaim) {
        // A page that never reaches the provider releases its reservation; a failed request keeps it.
        val usage = CatalogUsage()
        try {
            val input = claim.page.images.firstOrNull()
            val display = input?.let(sources::content) ?: TeachingContent()
            if (!queue.stillEligible(claim)) {
                queue.failed(claim, "SOURCE_CHANGED")
                return
            }
            val text = listOf(claim.page.text, display.text).filter(String::isNotBlank).joinToString("\n").take(8000)
            val unmapped = mutableListOf<Pair<String, String>>()
            val result = classifier.classify(claim.page.copy(text = text), display.image, unmapped, usage)
            val values = if (input != null && input.sheet >= 0) result.map {
                it.copy(evidence = ("p. " + (input.sheet + 1) + " " + it.evidence).take(480))
            } else result
            queue.complete(claim, values, unmapped)
            count("completed")
            usage.emptyReason?.let { reason ->
                count("empty_$reason")
                LoggerFactory.getLogger(javaClass).info("Catalog classification returned no values: material={} reason={}", claim.material, reason)
            }
        } catch (failure: Exception) {
            val code = if (failure is IllegalArgumentException) "INVALID_RESULT" else "SOURCE_OR_PROVIDER_UNAVAILABLE"
            queue.failed(claim, code)
            count(code)
        } finally {
            runCatching { budget?.settle(claim.usageHour, claim.reservedUsd, usage) }
        }
    }

    private fun count(outcome: String) = metrics.counter("playsay.catalog.enrichment.pages", "outcome", outcome).increment()

    @PreDestroy
    fun stop() { executor.shutdownNow() }
}
