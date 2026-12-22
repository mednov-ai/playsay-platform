package com.playsay.gateway

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.playsay.gateway.controller.AssignmentController
import com.playsay.gateway.controller.MaterialAssetController
import com.playsay.gateway.controller.MaterialCrudController
import com.playsay.gateway.dto.HomeworkAssignmentRequest
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.dto.MaterialSubmissionRequest
import com.playsay.gateway.repo.HomeworkAttemptSessionRepo
import com.playsay.gateway.repo.LessonMaterialRepo
import java.awt.Color
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.UUID
import javax.imageio.ImageIO
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.TestComponent
import org.springframework.mock.web.MockMultipartFile
import org.springframework.security.core.authority.SimpleGrantedAuthority
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken

/** Shared builders for homework evidence tests: materials of each kind, assignments and submissions. */
@TestComponent
class HomeworkEvidenceFixture @Autowired constructor(
    private val assignmentController: AssignmentController,
    private val materialCrudController: MaterialCrudController,
    private val materialAssetController: MaterialAssetController,
    private val lessonMaterialRepo: LessonMaterialRepo,
    private val sessionRepo: HomeworkAttemptSessionRepo,
) {
    private val objectMapper = jacksonObjectMapper()

    fun authentication(subject: String, role: String): JwtAuthenticationToken {
        val username = subject.replace('-', '.')
        val jwt = Jwt.withTokenValue("token-$subject")
            .header("alg", "none")
            .subject(subject)
            .claim("preferred_username", username)
            .claim("email", "$username@example.com")
            .claim("name", "Person $subject")
            .build()
        return JwtAuthenticationToken(jwt, listOf(SimpleGrantedAuthority(role)))
    }

    fun material(teacher: JwtAuthenticationToken, blocks: String): UUID =
        materialCrudController.create(
            teacher,
            LessonMaterialRequest(
                title = "Homework sheet",
                status = "PUBLISHED",
                document = objectMapper.readTree(
                    """{"schemaVersion":1,"pages":[{"id":"page-1","title":"Page","layout":"FLOW","blocks":[$blocks]}]}""",
                ),
                scoringRubric = objectMapper.readTree("""{"maxScore":10}"""),
            ),
        ).body!!.id

    /** A material whose only block is an uploaded worksheet picture the learner writes on. */
    fun pictureMaterial(teacher: JwtAuthenticationToken): UUID {
        val materialId = material(teacher, """{"id":"sheet","type":"text","title":"Sheet","text":"placeholder"}""")
        val assetId = materialAssetController.uploadImageAsset(
            teacher,
            materialId,
            MockMultipartFile("file", "sheet.png", "image/png", png()),
        ).body!!.id
        val material = lessonMaterialRepo.findById(materialId).orElseThrow()
        material.document =
            """{"schemaVersion":1,"pages":[{"id":"page-1","title":"Page","layout":"FLOW","blocks":[""" +
            """{"id":"sheet","type":"image","title":"Sheet","url":"material-asset:$assetId","alt":"Worksheet"}]}]}"""
        lessonMaterialRepo.saveAndFlush(material)
        return materialId
    }

    fun gameMaterial(teacher: JwtAuthenticationToken): UUID {
        val materialId = material(teacher, """{"id":"intro","type":"text","title":"Intro","text":"Play"}""")
        val material = lessonMaterialRepo.findById(materialId).orElseThrow()
        material.document =
            """{"schemaVersion":1,"pages":[{"id":"page-1","title":"Page","layout":"FLOW","blocks":[""" +
            """{"id":"game","type":"htmlGame","title":"Farm game","gameSyncCompatibility":"LEGACY_PREDICTIVE"}]}]}"""
        lessonMaterialRepo.saveAndFlush(material)
        return materialId
    }

    fun assign(
        teacher: JwtAuthenticationToken,
        materialId: UUID,
        vararg students: String,
        dueAt: Instant? = null,
    ): UUID = assignmentController.createHomeworkAssignment(
        teacher,
        HomeworkAssignmentRequest(materialId = materialId, studentSubjects = students.toList(), dueAt = dueAt),
    ).body!!.assignment.id

    fun submit(student: JwtAuthenticationToken, assignmentId: UUID, materialId: UUID, annotations: String = "[]") =
        assignmentController.saveMyHomeworkAssignmentSubmission(
            student,
            assignmentId,
            MaterialSubmissionRequest(content = content(materialId, annotations), submitted = true),
        )

    fun content(materialId: UUID, annotations: String = "[]"): JsonNode = objectMapper.readTree(
        """{"schemaVersion":1,"materialId":"$materialId","answers":{},"annotations":{"schemaVersion":7,"elements":$annotations}}""",
    )

    fun textMark(text: String = "visits"): String =
        """[{"id":"mark-1","kind":"text","anchorId":"sheet","pageId":"page-1","color":"#111111","createdAt":1,""" +
            """"fill":"transparent","fontSize":18,"text":"$text","x":120,"y":340,"width":200,"height":40}]"""

    /** Pretends the previous activity signal arrived this many seconds ago; the server owns the clock. */
    fun ageSession(sessionId: UUID, seconds: Long) {
        val session = sessionRepo.findById(sessionId).orElseThrow()
        session.lastSignalAt = Instant.now().minusSeconds(seconds)
        sessionRepo.saveAndFlush(session)
    }

    private fun png(): ByteArray {
        val image = BufferedImage(200, 300, BufferedImage.TYPE_INT_RGB)
        val graphics = image.createGraphics()
        graphics.color = Color.WHITE
        graphics.fillRect(0, 0, 200, 300)
        graphics.dispose()
        return ByteArrayOutputStream().also { output -> ImageIO.write(image, "png", output) }.toByteArray()
    }
}
