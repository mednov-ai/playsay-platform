package com.playsay.gateway.dto

import java.util.UUID

data class CatalogAssignmentRequest(
    val materialId: UUID,
    val expectedMaterialId: UUID?,
    val participantSubject: String? = null,
)
