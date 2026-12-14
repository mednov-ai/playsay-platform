package com.playsay.gateway.repo.schedule

import com.playsay.gateway.entity.LessonEntity
import com.playsay.gateway.repo.ScheduledLessonRow
import com.playsay.gateway.repo.ScheduledMaterialLookupRow
import jakarta.persistence.LockModeType
import java.time.Instant
import java.util.UUID
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Query

interface LessonRepo : JpaRepository<LessonEntity, UUID> {
    @Query("select l.teacherUserId from LessonEntity l where l.id = :id")
    fun scheduleTeacher(id: UUID): UUID?

    @Query("""
        select l from LessonEntity l
         where l.status in ('SCHEDULED', 'IN_PROGRESS')
           and l.scheduledStart < :until and l.scheduledEnd > :fromTime
           and (l.teacherUserId in :users or exists (
               select p.id from LessonParticipantEntity p where p.lessonId = l.id and p.studentUserId in :users))
         order by l.scheduledStart
    """)
    fun scheduleOverlaps(users: Set<UUID>, fromTime: Instant, until: Instant): List<LessonEntity>

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
        select l from LessonEntity l where l.teacherUserId = :userId
          or exists (select p.id from LessonParticipantEntity p where p.lessonId = l.id and p.studentUserId = :userId)
        order by l.id
    """)
    fun lockForUser(userId: UUID): List<LessonEntity>

    @Query("""
        select count(d) > 0 from UserDeletionOperationEntity d, LessonEntity l
        where l.id = :lessonId and (d.stage <> 'LEGACY' or d.status in ('PENDING', 'RUNNING', 'COMPLETED'))
          and (d.targetUserId = l.teacherUserId or exists
            (select p.id from LessonParticipantEntity p where p.lessonId = l.id and p.studentUserId = d.targetUserId))
    """)
    fun hasDeletingParticipant(lessonId: UUID): Boolean
    fun countByTeacherUserIdAndStatus(teacherUserId: UUID, status: String): Long

    fun findByTeacherUserId(teacherUserId: UUID): List<LessonEntity>

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        """
        select l
          from LessonEntity l
         where l.id = :sourceId
            or l.recurrenceSeriesId = :sourceId
         order by l.recurrenceIndex
        """,
    )
    fun findByScheduleSourceId(sourceId: UUID): List<LessonEntity>

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        """
        select l
          from LessonEntity l
         where l.id = :lessonId
        """,
    )
    fun lockById(lessonId: UUID): LessonEntity?

    @Query(
        """
        select new com.playsay.gateway.repo.ScheduledLessonRow(
            l.id,
            l.lessonTemplateId,
            l.inheritTemplateMaterial,
            case
                when l.materialId is not null then l.materialId
                when l.inheritTemplateMaterial = true then lt.materialId
                else null
            end,
            lm.title,
            lt.courseId,
            c.title,
            lt.title,
            teacher.keycloakSubject,
            coalesce(teacher.displayName, teacher.name, teacher.username),
            l.scheduledStart,
            l.scheduledEnd,
            l.accessExtensionSeconds,
            l.accessRevision,
            l.status,
            l.type,
            l.workMode,
            l.recurrenceSeriesId,
            l.recurrenceIndex,
            l.recurrenceTotal,
            l.livekitRoomName,
            l.createdAt,
            l.updatedAt
        )
          from LessonEntity l
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
          left join CourseEntity c on c.id = lt.courseId
          left join LessonMaterialEntity lm on lm.id = case
              when l.workMode = 'PARALLEL' then null
              when l.materialId is not null then l.materialId
              when l.inheritTemplateMaterial = true then lt.materialId
              else null
          end
          left join AppUserEntity teacher on teacher.id = l.teacherUserId
         order by case when l.scheduledStart is null then 1 else 0 end,
                  l.scheduledStart,
                  l.createdAt
        """,
    )
    fun findScheduleRowsForManager(): List<ScheduledLessonRow>

    @Query(
        """
        select new com.playsay.gateway.repo.ScheduledLessonRow(
            l.id,
            l.lessonTemplateId,
            l.inheritTemplateMaterial,
            coalesce(
                lpCurrent.materialId,
                case
                    when l.materialId is not null then l.materialId
                    when l.inheritTemplateMaterial = true then lt.materialId
                    else null
                end
            ),
            lm.title,
            lt.courseId,
            c.title,
            lt.title,
            teacher.keycloakSubject,
            coalesce(teacher.displayName, teacher.name, teacher.username),
            l.scheduledStart,
            l.scheduledEnd,
            l.accessExtensionSeconds,
            l.accessRevision,
            l.status,
            l.type,
            l.workMode,
            l.recurrenceSeriesId,
            l.recurrenceIndex,
            l.recurrenceTotal,
            l.livekitRoomName,
            l.createdAt,
            l.updatedAt
        )
          from LessonEntity l
          join LessonParticipantEntity lpCurrent on lpCurrent.lessonId = l.id
          join AppUserEntity currentStudent on currentStudent.id = lpCurrent.studentUserId
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
          left join CourseEntity c on c.id = lt.courseId
          left join LessonMaterialEntity lm on lm.id = coalesce(
              lpCurrent.materialId,
              case
                  when l.materialId is not null then l.materialId
                  when l.inheritTemplateMaterial = true then lt.materialId
                  else null
              end
          )
          left join AppUserEntity teacher on teacher.id = l.teacherUserId
         where currentStudent.keycloakSubject = :subject
           and l.status not in :excludedStatuses
           and (l.scheduledEnd is null or timestampadd(second, l.accessExtensionSeconds, l.scheduledEnd) > :visibleUntil)
         order by case when l.scheduledStart is null then 1 else 0 end,
                  l.scheduledStart,
                  l.createdAt
        """,
    )
    fun findScheduleRowsForStudent(
        subject: String,
        visibleUntil: Instant,
        excludedStatuses: Collection<String>,
    ): List<ScheduledLessonRow>

    @Query(
        """
        select new com.playsay.gateway.repo.ScheduledLessonRow(
            l.id,
            l.lessonTemplateId,
            l.inheritTemplateMaterial,
            case
                when l.materialId is not null then l.materialId
                when l.inheritTemplateMaterial = true then lt.materialId
                else null
            end,
            lm.title,
            lt.courseId,
            c.title,
            lt.title,
            teacher.keycloakSubject,
            coalesce(teacher.displayName, teacher.name, teacher.username),
            l.scheduledStart,
            l.scheduledEnd,
            l.accessExtensionSeconds,
            l.accessRevision,
            l.status,
            l.type,
            l.workMode,
            l.recurrenceSeriesId,
            l.recurrenceIndex,
            l.recurrenceTotal,
            l.livekitRoomName,
            l.createdAt,
            l.updatedAt
        )
          from LessonEntity l
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
          left join CourseEntity c on c.id = lt.courseId
          left join LessonMaterialEntity lm on lm.id = case
              when l.workMode = 'PARALLEL' then null
              when l.materialId is not null then l.materialId
              when l.inheritTemplateMaterial = true then lt.materialId
              else null
          end
          left join AppUserEntity teacher on teacher.id = l.teacherUserId
         where l.id = :lessonId
        """,
    )
    fun findScheduleRowById(lessonId: UUID): ScheduledLessonRow?

    @Query(
        """
        select new com.playsay.gateway.repo.ScheduledLessonRow(
            l.id,
            l.lessonTemplateId,
            l.inheritTemplateMaterial,
            coalesce(
                lpCurrent.materialId,
                case
                    when l.materialId is not null then l.materialId
                    when l.inheritTemplateMaterial = true then lt.materialId
                    else null
                end
            ),
            lm.title,
            lt.courseId,
            c.title,
            lt.title,
            teacher.keycloakSubject,
            coalesce(teacher.displayName, teacher.name, teacher.username),
            l.scheduledStart,
            l.scheduledEnd,
            l.accessExtensionSeconds,
            l.accessRevision,
            l.status,
            l.type,
            l.workMode,
            l.recurrenceSeriesId,
            l.recurrenceIndex,
            l.recurrenceTotal,
            l.livekitRoomName,
            l.createdAt,
            l.updatedAt
        )
          from LessonEntity l
          join LessonParticipantEntity lpCurrent on lpCurrent.lessonId = l.id
          join AppUserEntity currentStudent on currentStudent.id = lpCurrent.studentUserId
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
          left join CourseEntity c on c.id = lt.courseId
          left join LessonMaterialEntity lm on lm.id = coalesce(
              lpCurrent.materialId,
              case
                  when l.materialId is not null then l.materialId
                  when l.inheritTemplateMaterial = true then lt.materialId
                  else null
              end
          )
          left join AppUserEntity teacher on teacher.id = l.teacherUserId
         where l.id = :lessonId
           and currentStudent.keycloakSubject = :subject
        """,
    )
    fun findScheduleRowByIdForStudent(lessonId: UUID, subject: String): ScheduledLessonRow?

    @Query(
        """
        select l
          from LessonEntity l
         where l.id = :lessonId
           and l.status not in :excludedStatuses
           and l.scheduledStart is not null
           and l.scheduledStart <= :accessStartsBy
           and l.scheduledEnd is not null
           and timestampadd(second, l.accessExtensionSeconds, l.scheduledEnd) > :accessEndsAfter
        """,
    )
    fun findJoinableForManager(
        lessonId: UUID,
        accessStartsBy: Instant,
        accessEndsAfter: Instant,
        excludedStatuses: Collection<String>,
    ): LessonEntity?

    @Query(
        """
        select l
          from LessonEntity l
         where l.id = :lessonId
           and l.status = :requiredStatus
           and l.scheduledStart is not null
           and l.scheduledStart <= :accessStartsBy
           and l.scheduledEnd is not null
           and timestampadd(second, l.accessExtensionSeconds, l.scheduledEnd) > :accessEndsAfter
           and exists (
               select 1
                 from LessonParticipantEntity lp
                 join AppUserEntity student on student.id = lp.studentUserId
                where lp.lessonId = l.id
                  and student.keycloakSubject = :subject
           )
        """,
    )
    fun findJoinableForStudent(
        lessonId: UUID,
        subject: String,
        accessStartsBy: Instant,
        accessEndsAfter: Instant,
        requiredStatus: String,
    ): LessonEntity?

    @Query(
        """
        select l
          from LessonEntity l
         where l.livekitRoomName = :roomName
        """,
    )
    fun findByLivekitRoomName(roomName: String): LessonEntity?

    @Query(
        """
        select new com.playsay.gateway.repo.ScheduledMaterialLookupRow(
            l.id,
            l.status,
            l.scheduledStart,
            l.scheduledEnd,
            l.accessExtensionSeconds,
            l.accessRevision,
            l.workMode,
            case
                when l.workMode = 'PARALLEL' then null
                when l.materialId is not null then l.materialId
                when l.inheritTemplateMaterial = true then lt.materialId
                else null
            end
        )
          from LessonEntity l
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
         where l.id = :lessonId
        """,
    )
    fun findScheduledMaterialLookup(lessonId: UUID): ScheduledMaterialLookupRow?

    @Query(
        """
        select new com.playsay.gateway.repo.ScheduledMaterialLookupRow(
            l.id,
            l.status,
            l.scheduledStart,
            l.scheduledEnd,
            l.accessExtensionSeconds,
            l.accessRevision,
            l.workMode,
            coalesce(
                lpCurrent.materialId,
                case
                    when l.materialId is not null then l.materialId
                    when l.inheritTemplateMaterial = true then lt.materialId
                    else null
                end
            )
        )
          from LessonEntity l
          join LessonParticipantEntity lpCurrent on lpCurrent.lessonId = l.id
          join AppUserEntity currentStudent on currentStudent.id = lpCurrent.studentUserId
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
         where l.id = :lessonId
           and currentStudent.keycloakSubject = :subject
        """,
    )
    fun findScheduledMaterialLookupForStudent(lessonId: UUID, subject: String): ScheduledMaterialLookupRow?

    @Query(
        """
        select count(l)
          from LessonEntity l
          left join LessonTemplateEntity lt on lt.id = l.lessonTemplateId
          join LessonParticipantEntity lp on lp.lessonId = l.id
          join AppUserEntity student on student.id = lp.studentUserId
         where coalesce(
                   lp.materialId,
                   case
                       when l.materialId is not null then l.materialId
                       when l.inheritTemplateMaterial = true then lt.materialId
                       else null
                   end
               ) = :materialId
           and student.keycloakSubject = :subject
           and l.status not in :excludedStatuses
           and l.scheduledStart is not null
           and l.scheduledStart <= :accessStartsBy
           and l.scheduledEnd is not null
           and timestampadd(second, l.accessExtensionSeconds, l.scheduledEnd) > :accessEndsAfter
        """,
    )
    fun countActiveMaterialParticipant(
        materialId: UUID,
        subject: String,
        accessStartsBy: Instant,
        accessEndsAfter: Instant,
        excludedStatuses: Collection<String>,
    ): Long
}
