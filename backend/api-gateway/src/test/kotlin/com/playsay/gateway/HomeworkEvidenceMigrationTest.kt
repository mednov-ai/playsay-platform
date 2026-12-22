package com.playsay.gateway

import java.nio.file.Files
import java.nio.file.Path
import java.time.OffsetDateTime
import java.util.UUID
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import liquibase.integration.spring.SpringLiquibase
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.datasource.SingleConnectionDataSource

private const val CHANGELOG = "2026-12-21-001-homework-evidence.xml"

/** Applies the homework evidence migration on top of a schema that already holds homework. */
class HomeworkEvidenceMigrationTest {
    /** One connection kept open for the whole test, so the in-memory database outlives each migration run. */
    private val dataSource = SingleConnectionDataSource(
        "jdbc:h2:mem:homework-evidence-migration-${UUID.randomUUID()};MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "sa",
        "",
        true,
    )
    private val jdbc = JdbcTemplate(dataSource)

    /** Inserts a row, filling every other mandatory column with a neutral value of its type. */
    private fun insert(table: String, vararg values: Pair<String, Any?>): UUID {
        val id = UUID.randomUUID()
        val given = mapOf("id" to id) + values
        val mandatory = jdbc.queryForList(
            """
            select column_name, data_type from information_schema.columns
             where table_name = ? and is_nullable = 'NO' and column_default is null
            """.trimIndent(),
            table,
        ).associate { row -> row["column_name"].toString().lowercase() to row["data_type"].toString().uppercase() }
        val filled = mandatory.filterKeys { column -> column !in given }.mapValues { (_, type) ->
            when {
                type.contains("UUID") -> UUID.randomUUID()
                type.contains("TIMESTAMP") -> OffsetDateTime.now()
                type.contains("BOOLEAN") -> false
                type.contains("INT") || type.contains("NUMERIC") || type.contains("DECIMAL") -> 0
                else -> "x-${UUID.randomUUID()}".take(16)
            }
        }
        val row = given + filled
        jdbc.update(
            "insert into $table (${row.keys.joinToString()}) values (${row.keys.joinToString { "?" }})",
            *row.values.toTypedArray(),
        )
        return id
    }

    private fun reviewState(recipientId: UUID): String? =
        jdbc.queryForObject("select review_state from assignment_recipient where id = ?", String::class.java, recipientId)

    @Test
    fun `existing submitted material homework joins the review queue and nothing else changes`() {
        val source = Path.of("src/main/resources/db/changelog").toAbsolutePath()
        val copied = Files.createTempDirectory("honey-homework-evidence-changelog-")
        try {
            Files.walk(source).use { files ->
                files.forEach { file ->
                    val target = copied.resolve(source.relativize(file).toString())
                    if (Files.isDirectory(file)) Files.createDirectories(target) else Files.copy(file, target)
                }
            }
            val master = copied.resolve("db.changelog-master.xml")
            val full = Files.readString(master)
            fun migrate() = SpringLiquibase().apply {
                dataSource = this@HomeworkEvidenceMigrationTest.dataSource
                changeLog = master.toUri().toString()
            }.afterPropertiesSet()
            Files.writeString(master, full.lines().filterNot { line -> line.contains(CHANGELOG) }.joinToString("\n"))
            migrate()

            val teacher = insert("app_user")
            val students = List(5) { insert("app_user") }
            val material = insert("assignment", "type" to "HOMEWORK", "content_kind" to "MATERIAL", "status" to "ACTIVE", "teacher_user_id" to teacher)
            val vocabulary = insert("assignment", "type" to "HOMEWORK", "content_kind" to "VOCABULARY_PRACTICE", "status" to "ACTIVE", "teacher_user_id" to teacher)
            fun recipient(assignment: UUID, student: UUID, vararg extra: Pair<String, Any?>) =
                insert("assignment_recipient", "assignment_id" to assignment, "student_user_id" to student, *extra)
            fun submission(assignment: UUID, student: UUID, submitted: Boolean) = insert(
                "submission",
                "assignment_id" to assignment,
                "student_user_id" to student,
                "submitted_at" to OffsetDateTime.now().takeIf { submitted },
            )
            val submitted = recipient(material, students[0])
            submission(material, students[0], submitted = true)
            val draft = recipient(material, students[1])
            submission(material, students[1], submitted = false)
            val untouched = recipient(material, students[2])
            val archived = recipient(material, students[3], "archived_at" to OffsetDateTime.now())
            submission(material, students[3], submitted = true)
            val vocabularyAccepted = recipient(vocabulary, students[0], "review_state" to "ACCEPT")
            val vocabularyOpen = recipient(vocabulary, students[4])
            submission(vocabulary, students[4], submitted = true)

            val decided = recipient(material, students[4], "review_state" to "RETURN")
            submission(material, students[4], submitted = true)

            // Liquibase cannot run twice against lower-cased H2, so the new change sets are applied as their own SQL.
            val delta = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(copied.resolve(CHANGELOG).toFile())
            val changeSets = delta.getElementsByTagName("sql")
            assertEquals(2, changeSets.length)
            repeat(changeSets.length) { index ->
                changeSets.item(index).textContent.split(";").map(String::trim).filter(String::isNotEmpty).forEach(jdbc::execute)
            }

            assertEquals("AWAITING_REVIEW", reviewState(submitted))
            assertNull(reviewState(draft))
            assertNull(reviewState(untouched))
            assertNull(reviewState(archived))
            assertEquals("ACCEPT", reviewState(vocabularyAccepted))
            assertNull(reviewState(vocabularyOpen), "vocabulary homework keeps its own review flow")
            assertEquals(1, jdbc.queryForObject("select count(*) from homework_evidence_marker", Int::class.java))
            assertEquals(
                listOf("UNKNOWN"),
                jdbc.queryForList("select distinct effort_state from submission", String::class.java),
                "older submissions are not judged in hindsight",
            )
            assertEquals(
                0,
                jdbc.queryForObject(
                    "select count(*) from assignment_recipient where attempt_session_count <> 0 or first_opened_at is not null",
                    Int::class.java,
                ),
            )

            assertEquals("RETURN", reviewState(decided), "a teacher's earlier decision is never overridden")
        } finally {
            dataSource.destroy()
            Files.walk(copied).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach(Files::delete) }
        }
    }
}
