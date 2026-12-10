# Material classification contract

## Teacher catalog

Library, preparation and the teacher's live picker read the same PostgreSQL projection. The original title and authored learning prompts work before enrichment. Catalog filters separate material origin, owner, language level, topic, skill and activity. Task level belongs to its individual exercise. Teachers can preview a particular occurrence of a repeated image while each lesson retains its own pages and annotations. The catalog checks current scope again for previews, linked assets and commands.

A material's usage count is the number of distinct currently accessible lessons where the authenticated teacher presented it. Recent sorts by the most recent confirmed presentation. Recommendations combine the current topic or level with this teacher's count and recency. Preparation changes only the selected assignment. An initial start with an effective material and an explicit live switch can record use. Reconnect and command retries preserve the original timestamp.

The enrichment worker polls a durable revision queue for the existing collection, subsequent edits and clean images from completed lessons. Validated values enter discovery automatically. An editor can inspect, correct or reject individual values. A revised classification cannot overwrite these decisions. Unverified lesson sources and raw teacher attachments are ineligible for external analysis. Configuration and the controlled pilot are documented in the infrastructure runbook under **Teacher material catalog and background classification**.

The classifier chooses topics, skills, activity types and grammar only from the governed `catalog_vocabulary` table. A proposal outside it is stored as a candidate (`catalog_vocabulary_candidate`) and never becomes a value. Administrators decide candidates from classifier proposals, free teacher tags and repeated searches without results: accept as a new entry, merge as a synonym, or reject. Teacher confirmations, bulk edits and title decisions record the editor in `edited_by`. When classification of a material completes, an uninformative title receives a suggested title derived from its topic and learner action; a rejection is remembered for the same content signature. Search misses keep only the normalised term, entry point and counts, and expire after `playsay.catalog.search-miss-retention-days` (default 90).

Standalone PDFs without a prepared worksheet page keep their original title search and private document preview. Eligible imported worksheet page images and approved visible slide content can be classified. Source attachments, speaker notes and raw PDF binaries are excluded from classifier inputs. An unsupported source can retain an unspecified level.

## Material origin

`isLessonMaterial` separates saved lesson results from reusable study materials; it does not change ownership, visibility, assets, document, assignment IDs or provenance.

- Boards always belong to Lesson materials and index the same board record used by lesson history. They are not copied into `lesson_material`, and cannot be assigned as ordinary lesson/homework/course material.
- New image/game lesson copies and empty lesson-created materials are flagged in the creating transaction. New PDF/PPTX materials created through the lesson flow explicitly carry the flag. Using/assigning a prepared material, answering it or annotating it does not reclassify its source.
- Ordinary material create defaults false. An omitted update flag preserves the stored value; explicit true/false is an authorized owner's category choice. The reserved origin metadata of lesson-created/copy materials survives ordinary updates.
- Backfill recognizes only exact `LIVE_LESSON_COPY` provenance with a canonical UUID `sourceLessonId`. Unknown/malformed origins remain study materials. `lesson_material_category_set` records classification/review so retries cannot overwrite a later manual choice. Backfill does not require resurrecting the source lesson or create access links.

The PostgreSQL backfill is SQL in the additive Liquibase changelog, so the normal standalone migration Job needs no application classes. It validates JSON input before parsing, including malformed legacy text. The production engine contract remains PostgreSQL 17; the local disposable-cluster fixture covers migration from the previous schema, repeated execution and preservation of explicit category choices. H2 exercises schema/API behavior but skips this PostgreSQL-specific data step.

`GET /library/items` is a typed `MATERIAL | LESSON_WHITEBOARD` index. It authorizes and filters category/kind/query/level/topic/skill before total and pagination, orders by update time/kind/ID, accepts offset ≥0 and limit 1–200, and never embeds board snapshots. Material-only APIs keep their existing shape and cannot resolve a board ID as an assignable material. Unauthorized records do not contribute to totals.

The library defaults to Study materials, offers Lesson materials / All, marks result cards and lets an ordinary material owner change its checkbox. Category, search and teaching filters survive return within the browser session. Board cards open the same authorized read-only viewer as history. A board has no invented level/topic/skill, so pedagogic filters exclude it. List fetches complete all index pages before client-side combined filtering.

Schedule/classroom/homework/course pickers default to study materials and explicitly offer including lesson materials. A selected ordinary lesson material remains resolvable and displayed when the category filter hides other results. Boards never enter these material-only pickers. All new visible/assistive labels are localized in ru/en/de/fr.

The database computes the authorized total and page inside a repeatable-read transaction. Results use summary columns, literal case-insensitive substring matching and the existing signed Java UUID ordering for timestamp ties. Board access includes current membership, active admission restrictions and teacher delegation over the whole roster. An offset beyond the end returns an empty page with the same authorized total.
