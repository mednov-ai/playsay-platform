package com.playsay.gateway.error

import com.fasterxml.jackson.annotation.JsonInclude

data class ProjectErrorResponse(
    val status: Int,
    val errorCode: String,
    val message: String,
    @field:JsonInclude(JsonInclude.Include.NON_NULL)
    val violations: List<String>? = null,
)
