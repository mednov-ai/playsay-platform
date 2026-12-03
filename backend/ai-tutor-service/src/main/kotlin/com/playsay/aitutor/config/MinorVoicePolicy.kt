package com.playsay.aitutor.config

import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component

@Component
class MinorVoicePolicy(
    @param:Value("\${playsay.ai-tutor.minors.audio-policy-revision:}") val audioPolicyRevision: String,
    @param:Value("\${playsay.ai-tutor.minors.safety-eval-revision:}") val safetyEvalRevision: String,
    @param:Value("\${playsay.ai-tutor.minors.zdr-approval-revision:}") val zdrApproval: String,
    @param:Value("\${playsay.ai-tutor.minors.zdr-below-age:18}") val zdrBelowAge: Int,
)
