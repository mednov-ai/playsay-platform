package com.playsay.registration.repo

import com.playsay.registration.entity.PasswordResetCodeEntity
import jakarta.persistence.LockModeType
import java.util.UUID
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Query

interface PasswordResetCodeRepo : JpaRepository<PasswordResetCodeEntity, UUID> {
    fun existsByEmailNormalizedAndCodeHashAndStatus(
        emailNormalized: String,
        codeHash: String,
        status: String,
    ): Boolean

    /** Locked so that parallel submissions cannot spend the same attempt or the same code twice. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        """
        select code
          from PasswordResetCodeEntity code
         where code.emailNormalized = :emailNormalized
           and code.status = :status
         order by code.createdAt desc
        """,
    )
    fun lockByEmailNormalizedAndStatus(emailNormalized: String, status: String): List<PasswordResetCodeEntity>

    fun findFirstByEmailNormalizedAndStatusOrderByCreatedAtDesc(
        emailNormalized: String,
        status: String,
    ): PasswordResetCodeEntity?
}
