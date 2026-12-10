package com.playsay.gateway.service.catalog

import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import org.springframework.http.HttpStatus
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.stereotype.Service

/** Administrator-only collection governance: vocabulary decisions, inventory, search misses and the AI budget. */
@Service
class CatalogAdminAccess {
    fun require(auth: JwtAuthenticationToken) {
        if (auth.authorities.none { it.authority == MetaData.Authorities.ADMIN }) {
            throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.ADMIN_ROLE_REQUIRED)
        }
    }
}
