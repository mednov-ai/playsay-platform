package com.playsay.gateway.config

import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.stereotype.Component
import java.math.BigDecimal

/**
 * Environment ceilings for external classification. Administrators may only lower them; zero blocks new requests.
 * Dollar figures are estimates from the configured per-million-token prices, not provider invoices.
 */
@Component
@ConfigurationProperties("playsay.catalog.enrichment")
class CatalogEnrichmentLimits {
    var classifierVersion = "v1"
    var maxCallsPerDay = 96
    var maxCallsPerHour = 24
    var maxUsdPerDay: BigDecimal = BigDecimal("1.00")
    var maxUsdPerMonth: BigDecimal = BigDecimal("20.00")
    var inputUsdPerMillion: BigDecimal = BigDecimal.ZERO
    var outputUsdPerMillion: BigDecimal = BigDecimal.ZERO
    /** Tokens reserved per request before the provider reports actual usage. */
    var reserveInputTokens = 6000
    var reserveOutputTokens = 2500
    var pilotMaterialIds = ""

    fun priced() = inputUsdPerMillion.signum() > 0 && outputUsdPerMillion.signum() > 0
}
