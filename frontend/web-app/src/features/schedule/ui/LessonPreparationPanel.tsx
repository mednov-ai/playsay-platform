import { teacherMaterialCatalogEnabled } from "../../../shared/config/teacherMaterialCatalog";
import { CategorizedMaterialSelect } from "../../materials/ui/CategorizedMaterialSelect";
import { fetchScheduledLesson } from "../../../shared/api/schedule";
import { isApiStatus } from "../../../shared/api/errors";
import { assignCatalogMaterial } from "../../../shared/api/materialCatalog";
import { CatalogPreviewButton, TeacherCatalogPicker } from "../../materials/ui/TeacherMaterialCatalog";
import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowLeft, BookOpen, CalendarClock, Check, CircleAlert, Copy, Loader2, Play, Users } from "lucide-react";
import { Button } from "../../../components/ui/button";
import { formatDateTime, isJoinableScheduledLesson, isScheduledLessonReadyToStart, lessonAccessOpensAt } from "../../../entities/schedule/model";
import type { LessonAccessOrigin, LessonMaterial, ScheduledLesson } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { LessonAdmissionPanel } from "../../lesson-access/ui/LessonAdmissionPanel";

const MaterialPlayPreviewDialog = lazy(() => (
  import("../../materials/ui/MaterialPlayPreviewDialog").then((module) => ({ default: module.MaterialPlayPreviewDialog }))
));

export function LessonPreparationPanel({
  disabled,
  lesson,
  materials,
  message,
  onAssignMaterial,
  onAssigned,
  onBack,
  onCopyLinks,
  onOpenMaterials,
  onStart,
}: {
  disabled: boolean;
  lesson: ScheduledLesson;
  materials: LessonMaterial[];
  message: string | null;
  onAssigned?: (lesson: ScheduledLesson) => void;
  onAssignMaterial: (lessonId: string, materialId: string | null) => Promise<ScheduledLesson | null>;
  onBack: () => void;
  onCopyLinks: (lesson: ScheduledLesson, origin?: LessonAccessOrigin) => Promise<boolean>;
  onOpenMaterials: () => void;
  onStart: (lesson: ScheduledLesson) => Promise<void>;
}) {
  const { t } = useAppTranslation();
  const [currentLesson, setCurrentLesson] = useState(lesson);
  const [previewMaterial, setPreviewMaterial] = useState<LessonMaterial | null>(null);
  const [catalogStale, setCatalogStale] = useState(false);
  const [linksCopied, setLinksCopied] = useState(false);
  const [targetSubject, setTargetSubject] = useState("");
  const catalogEnabled = teacherMaterialCatalogEnabled();
  const parallel = catalogEnabled && currentLesson.workMode === "PARALLEL";
  const participant = parallel ? currentLesson.participants.find(person => person.subject === targetSubject) ?? currentLesson.participants[0] : undefined;
  const selectedId = participant?.materialId ?? currentLesson.materialId;
  const activeMaterials = materials.filter((material) => material.status !== "ARCHIVED");
  const selectedMaterial = activeMaterials.find((material) => material.id === selectedId) ?? null;
  const selectedTitle = selectedMaterial?.title ?? participant?.materialTitle ?? currentLesson.materialTitle;
  const translate = (key: string, options?: Record<string, unknown>) => t(key, options);
  const isClosed = currentLesson.status === "COMPLETED" || currentLesson.status === "CANCELLED";
  const nowMs = Date.now();
  const joinable = isJoinableScheduledLesson(currentLesson, nowMs);
  const readyToStart = isScheduledLessonReadyToStart(currentLesson, nowMs);
  const accessOpensAt = lessonAccessOpensAt(currentLesson);

  useEffect(() => setCurrentLesson(lesson), [lesson]);

  async function assignMaterial(materialId: string) {
    if (parallel && !participant) return false;
    setCatalogStale(false);
    let updated: ScheduledLesson | null;
    try {
      updated = catalogEnabled && materialId
        ? await assignCatalogMaterial(currentLesson.id, {materialId, expectedMaterialId: selectedId ?? null, participantSubject: participant?.subject ?? null})
        : await onAssignMaterial(currentLesson.id, materialId || null);
    } catch (error) {
      if (isApiStatus(error, 409)) {
        setCatalogStale(true);
        const refreshed = await fetchScheduledLesson(currentLesson.id);
        setCurrentLesson(refreshed);
        onAssigned?.(refreshed);
      }
      throw error;
    }
    if (updated) {
      setCurrentLesson(updated);
      if (catalogEnabled && materialId) onAssigned?.(updated);
      const result = parallel ? updated.participants.find(p => p.subject === participant?.subject)?.materialId : updated.materialId;
      return (result ?? null) === (materialId || null);
    }
    return false;
  }

  async function copyLinks(origin: LessonAccessOrigin) {
    if (await onCopyLinks(currentLesson, origin)) {
      setLinksCopied(true);
      window.setTimeout(() => setLinksCopied(false), 1800);
    }
  }

  return (
    <section className="playsay-preparation-shell">
      <header className="playsay-preparation-header">
        <Button onClick={onBack} type="button" variant="outline">
          <ArrowLeft className="h-4 w-4" />{t("schedule.preparation.back")}
        </Button>
        <div>
          <span>{t("schedule.preparation.eyebrow")}</span>
          <h1>{currentLesson.lessonTitle ?? currentLesson.courseTitle ?? t("schedule.lessonFallbackTitle")}</h1>
          <p>{t("schedule.preparation.subtitle")}</p>
        </div>
        {readyToStart || joinable ? (
          <Button disabled={disabled || isClosed} onClick={() => void onStart(currentLesson)} type="button">
            {disabled ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {joinable ? t("schedule.preparation.enterLesson") : t("schedule.preparation.startLesson")}
          </Button>
        ) : (
          <div className="playsay-schedule-join-note" data-schedule-join-status="early">
            {accessOpensAt
              ? t("schedule.preparation.opensAt", { time: formatDateTime(accessOpensAt, translate) })
              : t("schedule.actions.joinUnavailable")}
          </div>
        )}
      </header>

      {catalogStale && <p className="playsay-schedule-message" role="status">{t("catalog.stale")}</p>}
      {message ? <div className="playsay-schedule-message">{message}</div> : null}

      <div className="playsay-preparation-grid">
        <main className="playsay-preparation-main">
          <div className="playsay-preparation-section-head">
            <div>
              <span>{t("schedule.preparation.materialEyebrow")}</span>
              <h2>{t("schedule.preparation.materialTitle")}</h2>
            </div>
            {catalogEnabled && selectedId ? (
              <CatalogPreviewButton key={`plan/${currentLesson.id}/${participant?.subject ?? ""}/${selectedId}`}
                lessonId={currentLesson.id} participantSubject={participant?.subject} materialId={selectedId}
                title={selectedTitle || t("catalog.section.PLAN")} trigger={t("schedule.preparation.preview")} />
            ) : selectedMaterial ? (
              <Button onClick={() => setPreviewMaterial(selectedMaterial)} type="button" variant="outline">
                <BookOpen className="h-4 w-4" />{t("schedule.preparation.preview")}
              </Button>
            ) : null}
          </div>
          <div className="playsay-preparation-material-picker">
            {parallel && <label>{t("catalog.target")}<select className="playsay-input" value={participant?.subject ?? ""} onChange={e => setTargetSubject(e.target.value)}>
              {currentLesson.participants.map(person => <option key={person.subject} value={person.subject}>{person.displayName ?? person.username ?? person.subject}</option>)}
            </select></label>}
            {catalogEnabled ? <TeacherCatalogPicker key={[currentLesson.id, participant?.subject, selectedId, isClosed].join("/")}
              lessonId={currentLesson.id} participantSubject={participant?.subject} entryPoint="PREPARATION"
              disabled={disabled || isClosed || currentLesson.status === "IN_PROGRESS" || (parallel && !participant)}
              actionLabel={participant ? t("catalog.assignTarget", {name: participant.displayName ?? participant.username ?? participant.subject}) : t("catalog.assign")}
              onChoose={assignMaterial}/> : <CategorizedMaterialSelect materials={activeMaterials} className="playsay-input" disabled={disabled || isClosed}
              value={currentLesson.materialId ?? ""} onChange={e => void assignMaterial(e.target.value)}><option value="">{t("schedule.form.noMaterial")}</option></CategorizedMaterialSelect>}
            {catalogEnabled && selectedId && !parallel && <Button type="button" variant="outline" disabled={disabled || isClosed || currentLesson.status === "IN_PROGRESS"} onClick={() => void assignMaterial("")}>{t("catalog.removeAssignment")}</Button>}
            {selectedMaterial || (catalogEnabled && selectedId) ? (
              <div className="playsay-preparation-material-card">
                <BookOpen className="h-6 w-6" />
                <div>
                  <strong>{selectedTitle || t("catalog.section.PLAN")}</strong>
                  {selectedMaterial && <span>{selectedMaterial.cefrLevel} · {t("schedule.wizard.blocks", { count: selectedMaterial.blockCount })}</span>}
                </div>
                <Check className="h-5 w-5" />
              </div>
            ) : (
              <div className="playsay-preparation-empty-material">
                <CircleAlert className="h-6 w-6" />
                <div><strong>{t("schedule.preparation.noMaterialTitle")}</strong><span>{t("schedule.preparation.noMaterialSubtitle")}</span></div>
                <Button onClick={onOpenMaterials} type="button" variant="outline">{t("schedule.wizard.createMaterial")}</Button>
              </div>
            )}
          </div>
        </main>

        <aside className="playsay-preparation-sidebar">
          <section>
            <h2>{t("schedule.preparation.summaryTitle")}</h2>
            <dl>
              <div><dt><CalendarClock className="h-4 w-4" />{t("schedule.preparation.time")}</dt><dd>{formatDateTime(currentLesson.scheduledStart, translate)} — {formatDateTime(currentLesson.scheduledEnd, translate)}</dd></div>
              <div><dt><Users className="h-4 w-4" />{t("schedule.form.students")}</dt><dd>{currentLesson.participants.map((participant) => participant.displayName ?? participant.username ?? participant.subject).join(", ") || t("schedule.participants.none")}</dd></div>
            </dl>
          </section>
          <section>
            <h2>{t("schedule.preparation.checklistTitle")}</h2>
            <ul className="playsay-preparation-checklist">
              <li data-ready={currentLesson.participants.length > 0 ? "true" : "false"}><Check />{t("schedule.preparation.studentsReady")}</li>
              <li data-ready={selectedId ? "true" : "false"}><Check />{t("schedule.preparation.materialReady")}</li>
              <li data-ready="true"><Check />{t("schedule.preparation.videoReady")}</li>
            </ul>
          </section>
          <div className="grid gap-2">
            <Button disabled={disabled || currentLesson.participants.length === 0} onClick={() => void copyLinks("RU")} type="button" variant="outline">
              <Copy className="h-4 w-4" />{linksCopied ? t("schedule.clipboard.copied") : t("schedule.lessonAccessPanel.copyRu")}
            </Button>
            <Button disabled={disabled || currentLesson.participants.length === 0} onClick={() => void copyLinks("SCHOOL")} type="button" variant="outline">
              <Copy className="h-4 w-4" />{t("schedule.lessonAccessPanel.copySchool")}
            </Button>
          </div>
          <LessonAdmissionPanel lesson={currentLesson} />
        </aside>
      </div>

      {previewMaterial ? (
        <Suspense fallback={null}>
          <MaterialPlayPreviewDialog material={previewMaterial} onClose={() => setPreviewMaterial(null)} open />
        </Suspense>
      ) : null}
    </section>
  );
}
