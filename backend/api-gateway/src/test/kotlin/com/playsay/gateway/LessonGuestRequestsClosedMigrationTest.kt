package com.playsay.gateway

import java.nio.file.Files
import java.nio.file.Path
import java.time.OffsetDateTime
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import liquibase.integration.spring.SpringLiquibase
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.datasource.SingleConnectionDataSource

private const val CHANGELOG = "2026-12-23-001-lesson-guest-requests-closed.xml"

/** Applies the migration to a schema that already holds lessons of every stored guest mode. */
class LessonGuestRequestsClosedMigrationTest {
    private val dataSource = SingleConnectionDataSource(
        "jdbc:h2:mem:lesson-guest-closed-migration-${UUID.randomUUID()};MODE=PostgreSQL;DB_CLOSE_DELAY=-1",
        "sa",
        "",
        true,
    )
    private val jdbc = JdbcTemplate(dataSource)

    @Test
    fun `lessons stored before the migration stay open and keep their guest settings`() {
        val source = Path.of("src/main/resources/db/changelog").toAbsolutePath()
        val copied = Files.createTempDirectory("honey-lesson-guest-closed-changelog-")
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
                dataSource = this@LessonGuestRequestsClosedMigrationTest.dataSource
                changeLog = master.toUri().toString()
            }.afterPropertiesSet()
            Files.writeString(master, full.lines().filterNot { line -> line.contains(CHANGELOG) }.joinToString("\n"))
            migrate()
            insertLesson("INDIVIDUAL", enabled = false, autoAdmit = false, maxGuests = 0)
            insertLesson("INDIVIDUAL", enabled = true, autoAdmit = true, maxGuests = 1)
            insertLesson("GROUP", enabled = true, autoAdmit = false, maxGuests = 7)
            val before = guestSettings()

            Files.writeString(master, full)
            migrate()

            assertEquals(before, guestSettings())
            assertEquals(3, jdbc.queryForObject("select count(*) from lesson where guest_requests_closed = false", Int::class.java))
        } finally {
            dataSource.destroy()
            Files.walk(copied).use { paths -> paths.sorted(Comparator.reverseOrder()).forEach(Files::delete) }
        }
    }

    private fun guestSettings() = jdbc.queryForList(
        "select type, guest_access_enabled, guest_auto_admit, guest_max_count from lesson order by type, guest_max_count",
    ).map { row -> row.values.toList() }

    /** Fills every other mandatory column with a neutral value of its type. */
    private fun insertLesson(type: String, enabled: Boolean, autoAdmit: Boolean, maxGuests: Int) {
        val given = mapOf(
            "id" to UUID.randomUUID(),
            "type" to type,
            "guest_access_enabled" to enabled,
            "guest_auto_admit" to autoAdmit,
            "guest_max_count" to maxGuests,
        )
        val filled = jdbc.queryForList(
            """
            select column_name, data_type from information_schema.columns
             where lower(table_name) = 'lesson' and is_nullable = 'NO' and column_default is null
            """.trimIndent(),
        ).associate { row -> row["column_name"].toString().lowercase() to row["data_type"].toString().uppercase() }
            .filterKeys { column -> column !in given }
            .mapValues { (_, dataType) ->
                when {
                    dataType.contains("UUID") -> UUID.randomUUID()
                    dataType.contains("TIMESTAMP") -> OffsetDateTime.now()
                    dataType.contains("BOOLEAN") -> false
                    dataType.contains("INT") -> 0
                    else -> "x-${UUID.randomUUID()}".take(16)
                }
            }
        val row = given + filled
        jdbc.update(
            "insert into lesson (${row.keys.joinToString()}) values (${row.keys.joinToString { "?" }})",
            *row.values.toTypedArray(),
        )
    }
}
