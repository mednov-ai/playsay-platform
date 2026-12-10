with viewer_students as (
    select u.id from app_user u
    where u.deleted_at is null and (:admin or u.managed_by_teacher_user_id = :actor or exists (
        select 1 from teacher_delegation d join teacher_delegation_student ds on ds.delegation_id = d.id
        where d.delegate_teacher_user_id = :actor and ds.student_user_id = u.id
          and d.revoked_at is null and d.starts_at <= :now and d.ends_at > :now
    ))
), managed_lessons as (
    select l.* from lesson l where :admin or l.teacher_user_id = :actor or (
        exists (select 1 from lesson_participant p where p.lesson_id = l.id) and not exists (
            select 1 from lesson_participant p where p.lesson_id = l.id
              and not exists (select 1 from viewer_students s where s.id = p.student_user_id)
        )
    )
), context as (
    select l.*, target.student_user_id as target_id,
        coalesce(target.material_id, l.material_id, case when l.inherit_template_material then t.material_id end) as planned_id
    from managed_lessons l left join lesson_template t on t.id = l.lesson_template_id
    left join lateral (
        select p.student_user_id, p.material_id from lesson_participant p
        join app_user u on u.id = p.student_user_id and u.deleted_at is null
        where p.lesson_id = l.id and (
            (:participant <> '' and l.work_mode = 'PARALLEL' and u.keycloak_subject = :participant)
            or (:participant = '' and l.type = 'INDIVIDUAL')
        )
        and (l.work_mode <> 'PARALLEL' or exists(select 1 from viewer_students s where s.id = p.student_user_id))
        order by p.id limit 1
    ) target on true
    where l.id = cast(:lesson as uuid) and (:participant = '' or target.student_user_id is not null)
), permitted as (
    select m.id,m.title,m.updated_at,m.is_lesson_material,m.description,m.age_band,m.estimated_duration_min,
        m.topic_tags,m.skill_tags,m.owner_teacher_user_id=:actor as owned,
        not (:admin or coalesce(m.owner_teacher_user_id=:actor,false) or (m.visibility='PUBLIC' and m.status='PUBLISHED')) as read_only,
        (m.visibility='PUBLIC' and m.status='PUBLISHED') as shared, idx.body, idx.primary_block_type, origin.id as lesson_id,
        origin.scheduled_start as lesson_start, idx.source_kind, idx.source_chain, idx.page_count
    from lesson_material m
    join material_catalog_text idx on idx.material_id = m.id
    left join managed_lessons origin on cast(origin.id as text) = lower(idx.source_lesson_id)
      and idx.source_kind in ('LIVE_LESSON_COPY','LIVE_LESSON_CREATE')
    where m.status <> 'ARCHIVED'
      and (not m.is_lesson_material or m.source_meta is json object)
      and (idx.source_lesson_id is null or idx.source_kind in ('LIVE_LESSON_COPY','LIVE_LESSON_CREATE'))
      and (:admin or m.owner_teacher_user_id=:actor or (m.visibility='PUBLIC' and m.status='PUBLISHED')
           or (:allowScopedPlan and exists(select 1 from context c where c.work_mode='SHARED' and c.planned_id=m.id)))
      and (cast(:lesson as uuid) is null or exists(select 1 from context))
      and (coalesce(idx.source_kind,'') not in ('LIVE_LESSON_COPY','LIVE_LESSON_CREATE')
        or (origin.id is not null and origin.work_mode <> 'PARALLEL' and (
            cast(:lesson as uuid) is null or exists (
                select 1 from context c where origin.id=c.id
                   or (c.target_id is not null and exists (select 1 from lesson_participant p where p.lesson_id=origin.id and p.student_user_id=c.target_id))
                   or (c.target_id is null and c.type='GROUP' and coalesce(origin.recurrence_series_id,origin.id)=coalesce(c.recurrence_series_id,c.id))
            )
        )))
)
