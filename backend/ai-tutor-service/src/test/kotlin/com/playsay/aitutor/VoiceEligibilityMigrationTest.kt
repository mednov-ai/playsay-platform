package com.playsay.aitutor

import java.sql.DriverManager
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import liquibase.Contexts
import liquibase.LabelExpression
import liquibase.Liquibase
import liquibase.database.DatabaseFactory
import liquibase.database.jvm.JdbcConnection
import liquibase.resource.ClassLoaderResourceAccessor

class VoiceEligibilityMigrationTest {
    @Test
    fun `historical dialogue remains offline and learner cleanup removes the verification record`() {
        DriverManager.getConnection("jdbc:h2:mem:live-migration;MODE=PostgreSQL", "sa", "").use { connection ->
            val db = DatabaseFactory.getInstance().findCorrectDatabaseImplementation(JdbcConnection(connection))
            val resources = ClassLoaderResourceAccessor()
            val migration = Liquibase("db/changelog/db.changelog-master.xml", resources, db)
            val student = UUID.randomUUID()
            val session = UUID.randomUUID()
            connection.createStatement().use { s ->
                s.execute("create table app_user (id uuid primary key)")
                s.execute("insert into app_user values ('$student')")
                connection.commit()
                migration.update(3, Contexts(), LabelExpression())
                s.execute("""insert into ai_tutor_sessions(id,keycloak_subject,persona_id,scenario_id,feedback_mode,age_policy,status,started_at)
                    values ('$session','fixture','maya','cafe-order','EVERY_TURN','ADULT','COMPLETED',CURRENT_TIMESTAMP)""")
                connection.commit()
                migration.update(Contexts(), LabelExpression())
                s.executeQuery("select live_transport, live_provider_id, live_started, live_usage_seconds from ai_tutor_sessions").use {
                    it.next()
                    assertNull(it.getString(1))
                    assertNull(it.getString(2))
                    assertFalse(it.getBoolean(3))
                    assertNull(it.getObject(4))
                }
                s.executeQuery("select count(*) from ai_tutor_voice_eligibility").use { it.next(); assertEquals(0, it.getInt(1)) }
                s.execute("""insert into ai_tutor_voice_eligibility(student_user_id,revision,verification_reference,basis,verified_birth_date,valid_until)
                    values ('$student', RANDOM_UUID(), RANDOM_UUID(), 'ADULT_AGE_VERIFICATION', DATE '2000-01-01', CURRENT_TIMESTAMP)""")
                s.execute("delete from app_user where id = '$student'")
                s.executeQuery("select count(*) from ai_tutor_voice_eligibility").use { it.next(); assertEquals(0, it.getInt(1)) }
            }
        }
    }
}
