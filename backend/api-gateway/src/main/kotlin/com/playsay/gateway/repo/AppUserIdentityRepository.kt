package com.playsay.gateway.repo

import com.playsay.gateway.error.ProjectResponseException
import com.playsay.gateway.utils.MetaData
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import org.springframework.dao.EmptyResultDataAccessException
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.ConnectionCallback
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

@Repository
class AppUserIdentityRepository(
    private val jdbcTemplate: JdbcTemplate,
) {
    @Suppress("LongParameterList")
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    fun upsert(
        id: UUID,
        subject: String,
        username: String?,
        email: String?,
        name: String?,
        roles: String?,
        displayName: String?,
        issuedAt: Instant,
        now: Instant,
    ): UUID = try {
        if (isH2()) {
            upsertH2(id, subject, username, email, name, roles, displayName, issuedAt, now)
        } else {
            requireNotNull(
                jdbcTemplate.queryForObject(
                    UPSERT_SQL,
                    UUID::class.java,
                    id,
                    subject,
                    username,
                    email,
                    name,
                    roles,
                    displayName,
                    Timestamp.from(now),
                    Timestamp.from(now),
                    Timestamp.from(issuedAt),
                    Timestamp.from(issuedAt),
                ),
            )
        }
    } catch (_: EmptyResultDataAccessException) {
        throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.USER_DELETED)
    }

    @Suppress("LongParameterList")
    private fun upsertH2(
        id: UUID,
        subject: String,
        username: String?,
        email: String?,
        name: String?,
        roles: String?,
        displayName: String?,
        issuedAt: Instant,
        now: Instant,
    ): UUID {
        val existingId = jdbcTemplate.query(
            "select id from app_user where keycloak_subject = ? for update",
            { result, _ -> result.getObject("id", UUID::class.java) },
            subject,
        ).firstOrNull()
        if (existingId != null) {
            val blocked = jdbcTemplate.queryForObject(
                """select count(*) from app_user u where u.id = ? and
                   (u.deleted_at is not null or exists (select 1 from user_deletion_operation d
                     where d.target_user_id = u.id and
                     (d.stage <> 'LEGACY' or d.status in ('PENDING', 'RUNNING', 'COMPLETED'))))""",
                Long::class.java, existingId,
            ) ?: 0
            if (blocked > 0) throw ProjectResponseException.localized(HttpStatus.FORBIDDEN, MetaData.ErrorCodes.USER_DELETED)
            jdbcTemplate.update(
                """update app_user set username = ?, email = ?, name = ?,
                   roles = case when roles_changed_at is null or ? >= roles_changed_at then ? else roles end,
                   updated_at = ? where id = ?""",
                username, email, name, Timestamp.from(issuedAt), roles, Timestamp.from(now), existingId,
            )
            return existingId
        }
        jdbcTemplate.update(
            H2_INSERT_SQL,
            id, subject, username, email, name, roles, displayName, Timestamp.from(now), Timestamp.from(now),
        )
        return id
    }

    @Volatile
    private var h2: Boolean? = null

    // Reads the product name through the connection this transaction already holds. Taking a
    // second pool connection here deadlocked the pool once every connection was inside upsert.
    private fun isH2(): Boolean = h2 ?: (
        jdbcTemplate.execute(ConnectionCallback { connection ->
            connection.metaData.databaseProductName.equals("H2", ignoreCase = true)
        }) == true
    ).also { h2 = it }

    private companion object {
        val UPSERT_SQL = """
            insert into app_user (
                id, keycloak_subject, username, email, name, roles, display_name,
                country_code, managed_by_teacher, created_at, updated_at
            ) values (?, ?, ?, ?, ?, ?, ?, 'RU', false, ?, ?)
            on conflict (keycloak_subject) do update set
                username = excluded.username,
                email = excluded.email,
                name = excluded.name,
                display_name = coalesce(app_user.display_name, excluded.display_name),
                roles = case
                    when app_user.roles_changed_at is null or ? >= app_user.roles_changed_at then excluded.roles
                    else app_user.roles
                end,
                roles_changed_at = case
                    when app_user.roles_changed_at is null or ? >= app_user.roles_changed_at then null
                    else app_user.roles_changed_at
                end,
                updated_at = excluded.updated_at
            where app_user.deleted_at is null and not exists (
                select 1 from user_deletion_operation d where d.target_user_id = app_user.id
                  and (d.stage <> 'LEGACY' or d.status in ('PENDING', 'RUNNING', 'COMPLETED'))
            )
            returning id
        """.trimIndent()

        val H2_INSERT_SQL = """
            insert into app_user (
                id, keycloak_subject, username, email, name, roles, display_name,
                country_code, managed_by_teacher, created_at, updated_at
            ) values (?, ?, ?, ?, ?, ?, ?, 'RU', false, ?, ?)
        """.trimIndent()
    }
}
