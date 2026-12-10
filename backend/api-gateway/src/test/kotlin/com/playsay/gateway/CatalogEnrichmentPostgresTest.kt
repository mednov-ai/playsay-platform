package com.playsay.gateway

import com.playsay.gateway.dto.CatalogEnrichmentValue
import com.playsay.gateway.dto.LessonMaterialRequest
import com.playsay.gateway.service.catalog.CatalogEnrichmentQueue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.*

@EnabledIfEnvironmentVariable(named = "CATALOG_ENRICHMENT_POSTGRES_URL", matches = ".+")
class CatalogEnrichmentPostgresTest : MaterialControllerTestFixture() {
    @Autowired private lateinit var queue: CatalogEnrichmentQueue
    private val jdbc get() = JdbcTemplate(dataSource)

    @BeforeEach
    fun resetBudget() {
        jdbc.update("update catalog_enrichment_budget set day_utc=date '2000-01-01',reserved_calls=0,hour_utc=0,hour_calls=0,admission_sequence=0")
    }

    @Test
    fun `simultaneous replicas reserve once and expired leases never overwrite a winning result`() {
        material("Only item", Instant.now(), 3)
        val gate = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        val claims = try {
            val scheduled = (1..2).map {
                pool.submit(Callable { gate.await(5,TimeUnit.SECONDS); queue.claim(true) })
            }
            gate.countDown()
            scheduled.mapNotNull { it.get(15,TimeUnit.SECONDS) }
        } finally { pool.shutdownNow() }
        val first = claims.single()
        assertEquals(1,jdbc.queryForObject("select reserved_calls from catalog_enrichment_budget",Int::class.java))
        // Crash after reservation and before publication.
        jdbc.update("update catalog_enrichment_job set next_at=current_timestamp-interval '1 second' where lease_token=?",first.token)
        val retry = assertNotNull(queue.claim(true))
        assertEquals(first.cursor,retry.cursor)
        assertNotEquals(first.token,retry.token)
        val value = CatalogEnrichmentValue("p0","TOPIC","animals","Animals","Animals","","p0","AI")
        queue.complete(retry,listOf(value))
        queue.complete(first,listOf(value.copy(labelEn="Stale")))
        val query = "select label_en from catalog_enrichment_value where page_id='p0' and field='TOPIC'"
        assertEquals(listOf("Animals"), jdbc.queryForList(query,String::class.java))
        // The second call exhausted the hourly quota. Reopening the hour still honours the daily cap.
        assertNull(queue.claim(true))
        assertEquals("WAIT_PROVIDER",jdbc.queryForObject("select state from catalog_enrichment_job",String::class.java))
        jdbc.update("update catalog_enrichment_budget set hour_utc=0")
        val third = assertNotNull(queue.claim(true))
        assertEquals(1,third.cursor)
        queue.complete(third,emptyList())
        jdbc.update("update catalog_enrichment_budget set hour_utc=0")
        assertNull(queue.claim(true))
        assertEquals(3,jdbc.queryForObject("select reserved_calls from catalog_enrichment_budget",Int::class.java))
    }

    @Test
    fun `fresh uploads and old batches both receive admission`() {
        val old = material("Historic A",Instant.parse("2019-01-01T00:00:00Z"),4)
        val other = material("Historic B",Instant.parse("2020-01-01T00:00:00Z"),1)
        // Historical turn, followed by an unfinished-document turn and then a fresh turn.
        jdbc.update("update catalog_enrichment_budget set admission_sequence=1")
        val first = assertNotNull(queue.claim(true))
        assertEquals(old,first.material)
        queue.complete(first,emptyList())
        val fresh = material("New upload",Instant.now(),1)
        val active = assertNotNull(queue.claim(true))
        assertEquals(old,active.material)
        queue.complete(active,emptyList())
        jdbc.update("update catalog_enrichment_budget set hour_utc=0")
        val newest = assertNotNull(queue.claim(true))
        assertEquals(fresh,newest.material)
        queue.complete(newest,emptyList())
        jdbc.update("update catalog_enrichment_budget set day_utc=date '2000-01-01',hour_utc=0")
        assertEquals(other,assertNotNull(queue.claim(true)).material)
    }

    private fun material(title: String, at: Instant, pages: Int): UUID {
        val document = objectMapper.createObjectNode()
        document.put("schemaVersion",1)
        val pageArray = document.putArray("pages")
        repeat(pages) { i ->
            val page = pageArray.addObject().put("id","p$i").put("title","Exercise")
            page.putArray("blocks").addObject().put("id","b$i").put("type","text").put("body","Describe the animal.")
        }
        val teacher = authentication(subject="teacher-1",role="ROLE_TEACHER")
        val id = materialCrudController.create(teacher,LessonMaterialRequest(title=title,document=document)).body!!.id
        jdbc.update("update lesson_material set updated_at=? where id=?",java.sql.Timestamp.from(at),id)
        return id
    }

    companion object {
        @JvmStatic @DynamicPropertySource
        fun postgres(registry: DynamicPropertyRegistry) {
            val url = requireNotNull(System.getenv("CATALOG_ENRICHMENT_POSTGRES_URL"))
            require(Regex("""jdbc:postgresql://(localhost|127\.0\.0\.1):\d+/catalog_enrichment_checks""").matches(url))
            registry.add("spring.datasource.url") { url }
            registry.add("spring.datasource.username") { System.getenv("CATALOG_TEST_POSTGRES_USER") }
            registry.add("spring.datasource.password") { System.getenv("CATALOG_TEST_POSTGRES_PASSWORD").orEmpty() }
            registry.add("spring.datasource.driver-class-name") { "org.postgresql.Driver" }
            registry.add("playsay.catalog.enrichment.enabled") { "false" }
            registry.add("playsay.catalog.enrichment.max-calls-per-hour") { "2" }
            registry.add("playsay.catalog.enrichment.max-calls-per-day") { "3" }
        }
    }
}
