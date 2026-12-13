, vocabulary as (
    -- Governed vocabulary: editors add entries and synonyms; stored classifications keep their concept codes.
    select field, concept, label_en, label_ru, replace(synonyms, '|', ' ') as synonyms, string_to_array(synonyms, '|') as synonym_list
    from catalog_vocabulary
), legacy as (
    select distinct m.id, t.field, (d.concept is not null) as controlled, coalesce(d.concept, lower(tag.value collate "unicode")) as concept,
        coalesce(d.label_en,tag.value) as label_en, coalesce(d.label_ru,tag.value) as label_ru
    from permitted m cross join lateral (values ('TOPIC',m.topic_tags),('SKILL',m.skill_tags)) t(field,tags)
    cross join lateral jsonb_array_elements_text(case when t.tags is json array then cast(t.tags as jsonb) else '[]'::jsonb end) tag(value)
    left join vocabulary d on d.field=t.field and (lower(trim(tag.value) collate "unicode") in (
        lower(d.label_en),lower(d.label_ru collate "unicode"),d.concept
    ) or lower(trim(tag.value) collate "unicode") = any(d.synonym_list))
    where not m.read_only and trim(tag.value) <> ''
), free_tags as (
    select id,string_agg(label_en,' ') as terms from legacy where not controlled group by id
), effective as (
    select v.material_id, v.page_id, v.field,v.concept,v.label_en,v.label_ru,v.source,v.evidence,v.evidence_page_id
    from catalog_enrichment_value v join permitted m on m.id=v.material_id
    where not m.read_only and (v.source in ('TEACHER','STRUCTURE','MCP') or (v.source='AI' and exists (
        select 1 from catalog_enrichment_job j where j.material_id=m.id and j.state='DONE' and j.observed_at=m.updated_at
    )))
    and not (v.page_id='' and v.source='AI' and exists (
        select 1 from legacy t where t.id=m.id and t.field=v.field and t.concept=v.concept
    ))
    union all
    select t.id,'',t.field,t.concept,t.label_en,t.label_ru,'TEACHER',null,null from legacy t where t.controlled and not exists (
        select 1 from catalog_enrichment_value v where v.material_id=t.id and v.page_id=''
          and v.field=t.field and v.concept=t.concept and v.source in ('TEACHER','REJECTED','MCP')
    )
), scope_values as (
    select v.material_id, v.page_id,
        jsonb_agg(jsonb_build_object('field',v.field,'concept',v.concept,'labelEn',coalesce(d.label_en,v.label_en),
           'labelRu',coalesce(d.label_ru,v.label_ru),
           'source',v.source,'evidence',v.evidence,'evidencePageId',v.evidence_page_id) order by v.field,v.concept) as vals,
        string_agg(concat_ws(' ',v.concept,v.label_en,v.label_ru,d.synonyms), ' ') as terms,
        max(case when v.field='LEVEL' then v.label_en end) as cefr
    from effective v left join vocabulary d on d.field=v.field and d.concept=v.concept group by v.material_id,v.page_id
)
