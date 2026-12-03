package com.playsay.aitutor.repo

import com.playsay.aitutor.entity.VoiceEligibilityEntity
import org.springframework.data.jpa.repository.JpaRepository
import java.util.UUID

interface VoiceEligibilityRepository : JpaRepository<VoiceEligibilityEntity, UUID>
