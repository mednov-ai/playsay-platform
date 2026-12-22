package com.playsay.gateway.service.homework

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.config.HomeworkProperties
import com.playsay.gateway.entity.HomeworkScreeningJobEntity
import com.playsay.gateway.repo.AppUserRepo
import com.playsay.gateway.repo.AssignmentRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import com.playsay.gateway.repo.SubmissionRepo
import com.playsay.gateway.service.MaterialAssetService
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

private const val MAX_ORIGINAL_BYTES = 5 * 1024 * 1024
private const val MAX_MARK_TEXT = 200
private const val MAX_MARKS_PER_SHEET = 200
private val supportedLanguages = setOf("ru", "en", "de", "fr")

/** Collects the worksheet, the learner's marks and the task text — and nothing that identifies a person. */
@Component
class HomeworkScreeningInputBuilder(
    private val submissionRepo: SubmissionRepo,
    private val assignmentRepo: AssignmentRepo,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val appUserRepo: AppUserRepo,
    private val materialAssetService: MaterialAssetService,
    private val renderer: HomeworkScreeningRenderer,
    private val properties: HomeworkProperties,
) {
    private val objectMapper: ObjectMapper = jacksonObjectMapper()

    /** Null means the job is obsolete: the work changed, was withdrawn or has nothing to check. */
    @Transactional(readOnly = true)
    fun build(job: HomeworkScreeningJobEntity): HomeworkScreeningInput? {
        val submission = submissionRepo.findById(job.submissionId).orElse(null)
            ?.takeIf { found -> found.submittedAt != null }
            ?: return null
        val content = submission.content.orEmpty()
        if (HomeworkScreeningQueue.sha256(content) != job.contentHash) return null
        val assignment = assignmentRepo.findById(job.assignmentId).orElse(null) ?: return null
        val materialId = assignment.materialId ?: return null
        val material = lessonMaterialRepo.findById(materialId).orElse(null) ?: return null
        val marksByAnchor = objectMapper.readTree(content).path("annotations").path("elements").items()
            .groupBy { element -> element.path("anchorId").asText() }
        val sheets = HomeworkMaterialTraits.of(material.document).imageBlocks
            .filter { block -> block.assetId != null && marksByAnchor[block.blockId].orEmpty().isNotEmpty() }
            .take(properties.screening.maxSheets)
            .mapNotNull { block ->
                sheet(block, materialAssetService.storedAssetBytes(materialId, requireNotNull(block.assetId)), marksByAnchor[block.blockId].orEmpty())
            }
        if (sheets.isEmpty()) return null
        val language = assignment.teacherUserId?.let { teacherId -> appUserRepo.findById(teacherId).orElse(null) }
            ?.locale?.take(2)?.lowercase()?.takeIf(supportedLanguages::contains)
            ?: "ru"
        return HomeworkScreeningInput(
            instructions = assignment.instructions?.trim()?.takeIf(String::isNotEmpty),
            language = language,
            sheets = sheets,
        )
    }

    private fun sheet(block: HomeworkImageBlock, bytes: ByteArray, marks: List<JsonNode>): HomeworkScreeningSheet? {
        val described = marks.take(MAX_MARKS_PER_SHEET).map(::describe)
        val rendered = renderer.render(bytes, marks, properties.screening.maxImageSide)
        if (rendered != null) return HomeworkScreeningSheet(block.blockId, rendered.first, rendered.second, described)
        val mimeType = sniff(bytes)?.takeIf { bytes.size <= MAX_ORIGINAL_BYTES } ?: return null
        return HomeworkScreeningSheet(block.blockId, HomeworkScreeningImage(mimeType, bytes), null, described)
    }

    private fun describe(mark: JsonNode): HomeworkScreeningMark {
        val point = mark.get("start") ?: mark.get("points").items().firstOrNull() ?: mark
        return HomeworkScreeningMark(
            kind = mark.path("kind").asText(),
            text = mark.path("text").asText().trim().take(MAX_MARK_TEXT).takeIf(String::isNotEmpty),
            x = point.path("x").asInt(),
            y = point.path("y").asInt(),
        )
    }

    private fun sniff(bytes: ByteArray): String? = when {
        bytes.size < 12 -> null
        bytes[0] == 0x89.toByte() && bytes[1] == 'P'.code.toByte() -> "image/png"
        bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() -> "image/jpeg"
        String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF" && String(bytes, 8, 4, Charsets.US_ASCII) == "WEBP" -> "image/webp"
        String(bytes, 0, 4, Charsets.US_ASCII) == "GIF8" -> "image/gif"
        else -> null
    }
}
