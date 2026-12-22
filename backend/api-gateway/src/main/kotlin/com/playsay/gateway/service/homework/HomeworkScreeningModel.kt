package com.playsay.gateway.service.homework

import com.playsay.gateway.dto.HomeworkScreeningFinding

/** Raster sent to the provider: the worksheet as assigned, or the same sheet with learner marks drawn on it. */
class HomeworkScreeningImage(val mimeType: String, val bytes: ByteArray)

data class HomeworkScreeningMark(val kind: String, val text: String?, val x: Int, val y: Int)

class HomeworkScreeningSheet(
    val blockId: String,
    val original: HomeworkScreeningImage,
    val marked: HomeworkScreeningImage?,
    val marks: List<HomeworkScreeningMark>,
)

/** Everything the provider receives. It deliberately carries no learner, teacher, assignment or lesson identifier. */
class HomeworkScreeningInput(
    val instructions: String?,
    val language: String,
    val sheets: List<HomeworkScreeningSheet>,
)

data class HomeworkScreeningResult(
    val verdict: String,
    val summary: String?,
    val findings: List<HomeworkScreeningFinding>,
) {
    companion object {
        val UNCERTAIN = HomeworkScreeningResult(HomeworkScreeningVerdicts.UNCERTAIN, null, emptyList())
    }
}

object HomeworkScreeningVerdicts {
    const val LOOKS_COMPLETE = "LOOKS_COMPLETE"
    const val PARTIAL = "PARTIAL"
    const val NO_MEANINGFUL_WORK = "NO_MEANINGFUL_WORK"
    const val UNCERTAIN = "UNCERTAIN"
    val ALL = setOf(LOOKS_COMPLETE, PARTIAL, NO_MEANINGFUL_WORK, UNCERTAIN)
}

interface HomeworkScreeningEngine {
    val model: String?

    fun screen(input: HomeworkScreeningInput): HomeworkScreeningResult
}
