package com.playsay.gateway.repo

import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

@Repository
class CatalogImageIndexRepo(private val jdbc: JdbcTemplate) {
    data class Document(val id: UUID, val revision: Timestamp, val json: String)
    data class Image(val id: UUID, val key: String, val digest: String?)
    data class Occurrence(val page: String, val position: Int, val asset: UUID)

    fun pending(limit: Int): List<Document> = jdbc.query(
        """select m.id, m.updated_at, m.document from lesson_material m
           left join material_catalog_image_checkpoint c on c.material_id=m.id
           where m.status <> 'ARCHIVED' and
             (c.material_id is null or m.updated_at <> c.observed_at or c.retry_at <= current_timestamp)
           order by m.updated_at, m.id limit ?""",
        { row, _ -> Document(row.getObject(1, UUID::class.java), row.getTimestamp(2), row.getString(3)) }, limit,
    )

    fun images(material: UUID): Map<UUID, Image> = jdbc.query(
        """select id, storage_key, catalog_sha256 from material_asset
           where material_id=? and storage_key is not null and kind in ('UPLOADED_IMAGE','GENERATED_IMAGE','WORKSHEET_PAGE')""",
        { row, _ -> Image(row.getObject(1, UUID::class.java), row.getString(2), row.getString(3)) }, material,
    ).associateBy { it.id }

    fun saveDigest(image: Image, hash: String) = jdbc.update(
        "update material_asset set catalog_sha256=? where id=? and storage_key=? and catalog_sha256 is null",
        hash, image.id, image.key,
    )

    @Transactional
    fun publish(document: Document, occurrences: List<Occurrence>, retryAt: Instant?) {
        val current = jdbc.query(
            "select updated_at from lesson_material where id=? and status <> 'ARCHIVED' for update",
            { rs, _ -> rs.getTimestamp(1) }, document.id,
        ).singleOrNull()
        if (current != document.revision) return
        jdbc.update("delete from material_catalog_image where material_id=?", document.id)
        for (item in occurrences.distinctBy { it.page to it.asset }) {
            jdbc.update(
                """insert into material_catalog_image(material_id,page_id,page_position,asset_id,digest)
                   select ?,?,?,id,catalog_sha256 from material_asset where id=? and material_id=?""",
                document.id, item.page, item.position, item.asset, document.id,
            )
        }
        jdbc.update("delete from material_catalog_image_checkpoint where material_id=?", document.id)
        jdbc.update(
            "insert into material_catalog_image_checkpoint(material_id,observed_at,retry_at) values (?,?,?)",
            document.id, current, retryAt?.let(Timestamp::from),
        )
    }
}
