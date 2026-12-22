package com.playsay.gateway.config

import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.context.annotation.Configuration

/** Evidence, review and progress settings of homework; every value has a working default. */
@ConfigurationProperties("playsay.homework")
data class HomeworkProperties(
    val evidence: Evidence = Evidence(),
    val progress: Progress = Progress(),
    val screening: Screening = Screening(),
) {
    data class Evidence(
        val signalIntervalSeconds: Int = 15,
        val minSignalGapSeconds: Int = 5,
        val maxSignalGapSeconds: Int = 30,
        val maxCreditSeconds: Int = 20,
        val idleTimeoutSeconds: Int = 60,
        val effortThresholdSeconds: Int = 30,
        val maxActionsPerSignal: Int = 200,
    )

    data class Progress(
        val halfLifeDays: Double = 30.0,
        val windowDays: Long = 90,
        val graceDaysWithoutDeadline: Long = 7,
        val minimumWeight: Double = 1.0,
        val yellowFrom: Double = 0.4,
        val greenFrom: Double = 0.7,
        val outcomeScores: Map<String, Double> = emptyMap(),
    )

    data class Screening(
        val enabled: Boolean = false,
        val model: String = "gpt-6.1-terra",
        val reasoningEffort: String = "low",
        val pollDelayMs: Long = 5_000,
        val maxAttempts: Int = 3,
        val retryDelaySeconds: Long = 120,
        val leaseSeconds: Long = 180,
        val maxSheets: Int = 3,
        val maxImageSide: Int = 1_600,
    )
}

@Configuration
@EnableConfigurationProperties(HomeworkProperties::class)
class HomeworkPropertiesConfig
