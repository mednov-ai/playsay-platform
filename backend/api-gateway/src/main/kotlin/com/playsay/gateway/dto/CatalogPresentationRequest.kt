package com.playsay.gateway.dto

import java.util.UUID

data class CatalogPresentationRequest(
    val commandId: UUID,
    val materialId: UUID,
    val expectedMaterialId: UUID?,
    val participantSubject: String? = null,
)

data class CatalogPresentationRestoreRequest(
    val participantSubject: String? = null,
)
