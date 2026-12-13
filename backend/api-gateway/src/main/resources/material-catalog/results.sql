, copy_root as (
    -- A lesson copy belongs to the first accessible study material in its recorded origin chain.
    select m.id, (select s.id from unnest(m.source_chain) with ordinality c(id,n) join permitted s on s.id=c.id
                  and not s.is_lesson_material order by c.n limit 1) as root
    from permitted m where :groupCopies and m.is_lesson_material and m.source_kind='LIVE_LESSON_COPY' and m.source_chain is not null
), prior_lesson as (
    select l.id from managed_lessons l cross join context c
    where l.status='COMPLETED' and l.id<>c.id and coalesce(l.actual_end,l.scheduled_end) <= coalesce(c.actual_start,c.scheduled_start,:now)
        and ((c.target_id is not null and exists (select 1 from lesson_participant p where p.lesson_id=l.id and p.student_user_id=c.target_id))
         or (c.target_id is null and c.type='GROUP' and c.work_mode <> 'PARALLEL'
             and coalesce(l.recurrence_series_id,l.id)=coalesce(c.recurrence_series_id,c.id)))
    order by coalesce(l.actual_end,l.scheduled_end) desc, l.id limit 1
), usage_visible as (
    select u.* from material_catalog_usage u join managed_lessons l on l.id=u.lesson_id
    where u.teacher_id=:actor and u.cancelled_at is null and (
        (l.work_mode <> 'PARALLEL' and u.student_id is null)
        or (l.work_mode='PARALLEL' and exists (
            select 1 from lesson_participant p join viewer_students s on s.id=p.student_user_id
            where p.lesson_id=l.id and p.student_user_id=u.student_id
        ) and (cast(:lesson as uuid) is null or exists (
            select 1 from context c where c.target_id is null or c.target_id=u.student_id
        )))
    )
), usage_summary as (
    select u.material_id,count(distinct u.lesson_id) as use_count,max(u.last_used_at) as last_used,
        bool_or(u.lesson_id=(select id from prior_lesson) and
            (u.student_id is null or u.student_id=(select target_id from context))) as previous
    from usage_visible u group by u.material_id
), usage_grouped as (
    -- Presentations of a grouped copy count towards its source; each recorded presentation keeps its exact material.
    select coalesce(cr.root,u.material_id) as material_id,count(distinct u.lesson_id) as use_count,max(u.last_used_at) as last_used
    from usage_visible u left join copy_root cr on cr.id=u.material_id and cr.root is not null group by 1
), assigned_previous as (
    select coalesce(p.material_id, case when l.work_mode <> 'PARALLEL' or c.target_id is not null then l.material_id end) as material_id
    from prior_lesson prev join lesson l on l.id=prev.id cross join context c
    left join lesson_participant p on p.lesson_id=l.id and p.student_user_id=c.target_id and l.work_mode='PARALLEL'
    where (l.work_mode <> 'PARALLEL' or c.target_id is not null) and l.actual_end is not null and l.updated_at <= l.actual_end
), assigned_recent as (
    -- Historical assignments of this teacher's own completed lessons: a labelled fallback, never evidence of use.
    select a.material_id, max(a.assigned_at) as assigned_at from (
        select coalesce(p.material_id, case when l.work_mode <> 'PARALLEL' then l.material_id end) as material_id,
            coalesce(l.actual_end,l.scheduled_end) as assigned_at
        from managed_lessons l left join lesson_participant p on p.lesson_id=l.id and l.work_mode='PARALLEL'
            and exists(select 1 from viewer_students s where s.id=p.student_user_id)
        where l.teacher_user_id=:actor and l.status='COMPLETED' and l.actual_end is not null and l.updated_at <= l.actual_end
          and (cast(:lesson as uuid) is null or l.work_mode <> 'PARALLEL' or exists (
              select 1 from context c where c.target_id is null or c.target_id=p.student_user_id))
    ) a where a.material_id is not null group by a.material_id
), presented_total as (
    select count(*) as n from usage_summary s join permitted p on p.id=s.material_id and not p.read_only
), image_refs as (
    select i.material_id,i.page_id,i.page_position,i.asset_id,a.catalog_sha256 as digest
    from material_catalog_image i join permitted m on m.id=i.material_id and not m.read_only
    join material_catalog_image_checkpoint chk on chk.material_id=m.id and chk.observed_at=m.updated_at
    join material_asset a on a.id=i.asset_id and a.material_id=i.material_id
       and a.kind in ('UPLOADED_IMAGE','GENERATED_IMAGE','WORKSHEET_PAGE')
), cards as (
    select m.*,case when cr.root is not null then coalesce(uv.use_count,0) else coalesce(ug.use_count,0) end as use_count,
        case when cr.root is not null then uv.last_used else ug.last_used end as last_used, cr.root as copy_root,
        ts.label_en as suggested_en, ts.label_ru as suggested_ru,
        (not m.read_only and (m.owned or :admin) and exists(select 1 from effective e where e.material_id=m.id and e.source='AI')) as unconfirmed,
        case when m.read_only then null when uv.previous then 'PRESENTED' when m.id=(select material_id from assigned_previous) then 'ASSIGNED' end as history_kind,
        (f.material_id is not null) as favourite,
        case when coalesce(ug.use_count,uv.use_count,0)>0 then 0 when ar.assigned_at is not null then 1 else 2 end as recent_rank,
        coalesce(ug.last_used, uv.last_used, ar.assigned_at) as recent_at,
        case when m.read_only then null when coalesce(ug.use_count,uv.use_count,0)>0 then 'PRESENTED'
             when ar.assigned_at is not null and (select n from presented_total) < :recentSection then 'ASSIGNED' end as recent_kind, img.asset_id,img.page_position,img.page_id,img.digest,
        (select p->>'concept' from jsonb_array_elements(v.vals) p where p->>'field'='PURPOSE' limit 1) as purpose,
        (not m.read_only and (:admin or coalesce(m.owned,false))) as editable,
        exists(select 1 from catalog_enrichment_job qj where qj.material_id=m.id) as queued,
        coalesce(v.vals,'[]'::jsonb) as vals, v.cefr, coalesce(pg.vals,'[]'::jsonb) as page_vals,pg.cefr as task_cefr,
        concat_ws(' ',v.terms,pg.terms,tags.terms) as terms
    from permitted m left join usage_summary uv on uv.material_id=m.id and not m.read_only
    left join copy_root cr on cr.id=m.id
    left join usage_grouped ug on ug.material_id=m.id and not m.read_only
    left join catalog_enrichment_job tj on tj.material_id=m.id and tj.state='DONE' and tj.observed_at=m.updated_at and not m.read_only
    left join catalog_title_suggestion ts on ts.material_id=m.id and ts.state='SUGGESTED' and ts.signature=tj.signature
    left join material_catalog_favourite f on f.material_id=m.id and f.teacher_id=:actor and not m.read_only
    left join free_tags tags on tags.id=m.id
    left join assigned_recent ar on ar.material_id=m.id and not m.read_only
    left join scope_values v on v.material_id=m.id and v.page_id=''
    /*IMAGE_JOIN*/
    left join scope_values pg on :images and pg.material_id=m.id and pg.page_id=img.page_id
    where /*SCOPE_FILTER*/
), matched as (
    select c.*,
        /*SEARCH_SCORE*/ as search_score,
        /*LEVEL_SCORE*/ as level_match,
        /*CATEGORY_VALUE*/ as category_value,
        /*MATCH_FIELD*/ as match_field,
        /*GROUP_KEY*/ as group_key
    from cards c where /*FACET_FILTER*/
), in_mode as (
    select matched.*, cast(level_match as integer) + cast(category_value is not null as integer) as context_score,
        category_value is not null as category_match, case when level_match then /*LEVEL_REASON*/ end as reason_level
    from matched where search_score>0 and (/*MODE_FILTER*/)
), qualifying as (
    select * from in_mode where /*PURPOSE_FILTER*/
), departments as (
    -- Counted before the department filter, so that choosing one keeps the others visible.
    select purpose,count(distinct group_key) as count from in_mode where purpose is not null group by purpose
), numbered as (
    select q.*,row_number() over(partition by group_key order by (cast(id as text)=group_key) desc,/*ORDER_BY*/,id,page_position,asset_id) as occurrence_no
    from qualifying q
), representatives as (
    select * from numbered where occurrence_no=1
), result_page as (
    select * from representatives order by /*ORDER_BY*/,id,page_position,asset_id limit :limit offset :offset
), facet_rows as (
    select distinct q.group_key,v->>'field' as field,v->>'concept' as concept,
        v->>'labelEn' as label_en,v->>'labelRu' as label_ru from qualifying q
    cross join lateral jsonb_array_elements(q.vals || q.page_vals) v
    where v->>'field' in ('TOPIC','SKILL','ACTIVITY','GRAMMAR')
    union all
    select distinct q.group_key,'LEVEL',l.level,l.level,l.level from qualifying q
    cross join lateral unnest(array['UNSPECIFIED','PRE-A1','A1','A2','B1','B2','C1','C2']) l(level)
    where (l.level='UNSPECIFIED' and q.cefr is null) or (l.level<>'UNSPECIFIED' and catalog_level_matches(q.cefr,l.level))
), facets as (
    select field,concept,min(label_en) as label_en,min(label_ru) as label_ru,count(distinct group_key) as count
    from facet_rows group by field,concept
)
select (select count(*) from representatives) as total,
    coalesce((select jsonb_agg(jsonb_build_object('field',field,'concept',concept,'labelEn',label_en,'labelRu',label_ru,
        'count',count) order by field,concept) from facets), '[]'::jsonb) as facets,
    coalesce((select jsonb_agg(jsonb_build_object('purpose',purpose,'count',count) order by purpose) from departments), '[]'::jsonb) as departments,
    coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'title',p.title,'isLessonMaterial',p.is_lesson_material,'owned',coalesce(p.owned,false),
        'favourite',p.favourite,'readOnly',p.read_only,'description',p.description,'thumbnailAssetId',p.asset_id,'lessonId',p.lesson_id,
        'useCount',p.use_count,'lastUsedAt',p.last_used,'historyKind',p.history_kind,'values',p.vals,
        'recentKind',p.recent_kind,'matchField',p.match_field,'primaryBlockType',p.primary_block_type,
        'reasonLevel',case when :recommend then p.reason_level end,
        'reasonValue',case when :recommend then p.category_value end,
        'reasonCodes',to_jsonb(array_remove(array[case when :recommend and p.level_match then 'LEVEL' end,
          case when :recommend and p.category_match then 'CATEGORY' end,case when :recommend and p.use_count>0 then 'USE' end],null)),
        'lessonCount',case when :images then groups.lesson_count else coalesce(copies.lesson_count,0) end,
        'suggestedTitle',case when p.suggested_en is not null then jsonb_build_object('labelEn',p.suggested_en,'labelRu',p.suggested_ru) end,
        'unconfirmed',p.unconfirmed,'copies',coalesce(copies.items,'[]'::jsonb),
        'occurrences',coalesce(groups.occurrences,'[]'::jsonb),'updatedAt',p.updated_at,
        'editable',p.editable,'unsortedReason',desk.reason,'pictures',coalesce(desk.pictures,'[]'::jsonb)
    ) order by /*PAGE_ORDER*/,p.id,p.page_position,p.asset_id) from result_page p
    left join lateral (
        select count(distinct g.lesson_id) as lesson_count,jsonb_agg(jsonb_build_object(
            'materialId',g.id,'title',g.title,'pageId',g.page_id,'pagePosition',g.page_position,
            'assetId',g.asset_id,'owned',coalesce(g.owned,false),'lessonId',g.lesson_id,'values',g.page_vals
        ) order by g.id,g.page_position,g.asset_id) as occurrences from qualifying g where :images and g.group_key=p.group_key
    ) groups on true
    left join lateral (
        select count(distinct g.lesson_id) as lesson_count,jsonb_agg(jsonb_build_object(
            'materialId',g.id,'title',g.title,'lessonId',g.lesson_id,'lessonStart',g.lesson_start,'owned',coalesce(g.owned,false),
            'addedPages',greatest(g.page_count-coalesce((select r.page_count from permitted r where r.id=g.copy_root),g.page_count),0)
        ) order by g.lesson_start desc nulls last,g.id) as items
        from qualifying g where not :images and g.copy_root is not null and g.group_key=p.group_key and g.id<>p.id
    ) copies on true
    left join lateral (
        select pics.items as pictures, case
            when pics.awaiting or exists (
                select 1 from material_asset d join lesson_material dm on dm.id=d.material_id
                where d.material_id=p.id and d.kind='DOCUMENT_DISPLAY' and position(cast(d.id as text) in dm.document)>0
                  and not exists (select 1 from catalog_enrichment_clean_asset c where c.asset_id=d.id)) then 'AWAITING_CONFIRMATION'
            when pics.excluded then 'EXCLUDED'
            when not exists (select 1 from catalog_enrichment_job j where j.material_id=p.id and j.observed_at=p.updated_at
                and j.state in ('DONE','SKIPPED')) then 'PENDING_ANALYSIS'
            else 'UNDETERMINED' end as reason
        from (
            select jsonb_agg(jsonb_build_object('assetId',s.id,'state',s.state) order by s.position,s.id) as items,
                coalesce(bool_or(s.state='AWAITING'),false) as awaiting, coalesce(bool_or(s.state='EXCLUDED'),false) as excluded
            from (
                select a.id, r.position, case
                    when exists (select 1 from catalog_enrichment_excluded_asset e
                        where e.asset_id=a.id or e.content_sha256=a.catalog_sha256) then 'EXCLUDED'
                    when (a.kind='GENERATED_IMAGE' and a.provider='AI') or exists (
                        select 1 from catalog_enrichment_clean_asset c join material_asset ca on ca.id=c.asset_id
                        join lesson_material cm on cm.id=ca.material_id join lesson_material own on own.id=p.id
                        where c.asset_id=a.id or (cast(c.asset_id as text)=md.j->>'copiedFromAssetId'
                            and cm.owner_teacher_user_id=own.owner_teacher_user_id and cm.status<>'ARCHIVED')) then 'CONFIRMED'
                    when coalesce(md.j->>'mimeType','') not in ('image/jpeg','image/png','image/webp') then 'UNSUPPORTED'
                    else 'AWAITING' end as state
                from (select asset_id,min(page_position) as position from image_refs i where i.material_id=p.id group by asset_id) r
                join material_asset a on a.id=r.asset_id
                cross join lateral (select case when a.metadata is json object then cast(a.metadata as jsonb) else '{}'::jsonb end as j) md
            ) s
        ) pics
    ) desk on :unsorted), '[]'::jsonb) as items
