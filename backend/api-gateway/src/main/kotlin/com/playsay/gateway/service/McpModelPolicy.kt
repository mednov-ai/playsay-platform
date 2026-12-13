package com.playsay.gateway.service

import com.playsay.gateway.error.ProjectResponseException
import org.springframework.http.HttpStatus

internal const val NO_MODEL_CALLS = "NO_MODEL_CALLS"

internal fun requireModelAllowed(metadata: String) {
    if (metadata.contains(NO_MODEL_CALLS)) {
        throw ProjectResponseException.localized(HttpStatus.CONFLICT, com.playsay.gateway.utils.MetaData.ErrorCodes.MCP_MODEL_DISABLED)
    }
}
