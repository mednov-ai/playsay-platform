package com.playsay.aitutor.service

import com.playsay.aitutor.dto.TurnEvaluationRequest

interface LiveTutorProvider {
    val enabled: Boolean
    fun open(offerSdp: String, instructions: String, voice: String, events: LiveTutorEvents): LiveTutorConnection
    fun hangup(sessionId: String)
}

interface LiveTutorConnection {
    val sessionId: String
    val answerSdp: String
    fun close()
}

interface LiveTutorEvents {
    fun onCreated(providerSessionId: String)
    fun started(providerSessionId: String)
    fun assessment(providerSessionId: String, callId: String, evaluation: TurnEvaluationRequest): Boolean
    fun finished(
        providerSessionId: String,
        voiceSeconds: Long?,
        backendInputTokens: Long,
        backendOutputTokens: Long,
        activeSeconds: Long?,
        pausedSeconds: Long?,
    )
}
