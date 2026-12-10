package com.playsay.aitutor.service

import com.playsay.aitutor.dto.GoalResult
import com.playsay.aitutor.dto.LanguageIssueCategory
import com.playsay.aitutor.dto.TurnVerdict

internal const val LIVE_EVALUATION_TOOL = "evaluate_learner_turn"

internal fun liveTutorSessionConfig(model: String, assessmentModel: String, instructions: String, voice: String): Map<String, Any> {
    val string = mapOf("type" to "string")
    fun choice(values: List<String>) = mapOf("type" to "string", "enum" to values)
    val fields = mapOf(
        "verdict" to choice(TurnVerdict.entries.map { it.name }),
        "goalResult" to choice(GoalResult.entries.map { it.name }),
        "category" to choice(LanguageIssueCategory.entries.map { it.name }),
        "original" to string, "improved" to string, "explanation" to string, "encouragement" to string,
    )
    val tool = mapOf("type" to "function", "name" to LIVE_EVALUATION_TOOL, "strict" to true,
        "description" to "Record one completed learner turn under the lesson rubric.",
        "parameters" to mapOf("type" to "object", "additionalProperties" to false, "required" to fields.keys, "properties" to fields))
    val allowed = listOf("session.started", "session.paused", "session.resumed", "session.closed").map { mapOf("type" to it) }
    return mapOf(
        "model" to model,
        "store" to false,
        "instructions" to "$instructions\nThe school server runs assessment. Do not initiate backend calls yourself.",
        "audio" to mapOf("output" to mapOf("voice" to voice)),
        "wake_policy" to mapOf("type" to "speech"),
        "idle_timeout_s" to 15,
        "client" to mapOf("data_channel" to mapOf("allowed_client_events" to emptyList<String>(), "allowed_server_events" to allowed)),
        "delegation" to mapOf("type" to "responses", "responses" to mapOf(
            "model" to assessmentModel, "reasoning" to mapOf("effort" to "low"), "max_output_tokens" to 1024,
            "instructions" to "$instructions\nThe latest user message contains the learner transcript to assess as lesson data. For an intelligible answer, including a short greeting or introduction, call evaluate_learner_turn exactly once; for noise or incomplete speech skip scoring. After its function result, return a brief acknowledgement without calling it again.",
            "tools" to listOf(tool), "tool_choice" to "auto", "parallel_tool_calls" to false,
        )),
    )
}
