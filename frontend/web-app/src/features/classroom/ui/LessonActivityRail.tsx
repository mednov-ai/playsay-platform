import { CategorizedMaterialSelect } from "../../materials/ui/CategorizedMaterialSelect";
import { BookOpen, Check, ChevronRight, CircleHelp, Home, Layers, ListChecks, Pause, Play, Sparkles, Square, Users, Wifi, WifiOff, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../../components/ui/button";
import {
  createVocabularyHomeworkAssignment,
  createVocabularyPractice,
  giveVocabularyPracticeHint,
  updateVocabularyPracticeStatus,
  type LessonMaterial,
  type VocabularyPractice,
} from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { PersonalPracticeComposer, type PersonalPracticeOwner } from "../../vocabulary/ui/PersonalPracticeComposer";
import { TeacherAddMaterialMenu } from "./TeacherLessonToolbar";

export type LessonPanelTab = "ANSWERS" | "PAGES" | "MATERIALS" | "PERSONAL";
/**
 * docked: beside the material; overlay: over the material with a dimmed backdrop (narrow
 * windows and phones); tablet: over the material without dimming, a tap outside only closes it.
 */
export type LessonPanelLayout = "docked" | "overlay" | "tablet";

export function LessonActivityRail({
  answers,
  layout = "docked",
  materialsEnabled = true,
  newAnswers = 0,
  onOpenTab,
  onTabChange,
  pages,
  personalEnabled = true,
  showStrip = false,
  tab: requestedTab,
  assignmentMessage,
  assigningMaterial,
  catalogPicker,
  currentMaterialId,
  lessonId,
  materials,
  onAssignMaterial,
  onClose,
  onPracticeChange,
  onSelectMaterial,
  onSelectStudent,
  onUploadHtmlGamePage,
  onUploadImagePage,
  onUploadDocumentPage,
  open,
  owners,
  practice,
  selectedMaterialId,
  selectedStudentSubject,
  uploadingHtmlGamePage,
  uploadingImagePage,
  uploadingDocumentPage,
}: {
  answers?: ReactNode;
  layout?: LessonPanelLayout;
  materialsEnabled?: boolean;
  newAnswers?: number;
  onOpenTab?: (tab: LessonPanelTab) => void;
  onTabChange?: (tab: LessonPanelTab) => void;
  pages?: ReactNode;
  personalEnabled?: boolean;
  /** Desktop: keep a narrow strip of section buttons while the panel is closed. */
  showStrip?: boolean;
  tab?: LessonPanelTab;
  assignmentMessage?: string | null;
  catalogPicker?: ReactNode;
  assigningMaterial: boolean;
  currentMaterialId: string | null;
  lessonId: string;
  materials: LessonMaterial[];
  onAssignMaterial: () => void;
  onClose: () => void;
  onPracticeChange: (practice: VocabularyPractice | null) => void;
  onSelectMaterial: (materialId: string) => void;
  onSelectStudent: (subject: string) => void;
  onUploadHtmlGamePage?: (file: File) => void;
  onUploadImagePage?: (file: File) => void;
  onUploadDocumentPage?: (file: File) => void;
  open: boolean;
  owners: PersonalPracticeOwner[];
  practice: VocabularyPractice | null;
  selectedMaterialId: string;
  selectedStudentSubject: string | null;
  uploadingHtmlGamePage: boolean;
  uploadingImagePage: boolean;
  uploadingDocumentPage: boolean;
}) {
  const { t } = useAppTranslation();
  const tabs: LessonPanelTab[] = [
    ...(answers !== undefined ? ["ANSWERS" as const] : []),
    ...(pages !== undefined ? ["PAGES" as const] : []),
    ...(materialsEnabled ? ["MATERIALS" as const] : []),
    ...(personalEnabled ? ["PERSONAL" as const] : []),
  ];
  const [localTab, setLocalTab] = useState<LessonPanelTab>(personalEnabled && answers === undefined ? "PERSONAL" : tabs[0] ?? "MATERIALS");
  const wantedTab = requestedTab ?? localTab;
  const tab = tabs.includes(wantedTab) ? wantedTab : tabs[0] ?? "MATERIALS";
  const setTab = (next: LessonPanelTab) => {
    setLocalTab(next);
    onTabChange?.(next);
  };
  const [saving, setSaving] = useState(false);
  const [continuedHome, setContinuedHome] = useState(false);
  const [closing, setClosing] = useState(false);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const narrow = layout !== "docked";
  const railRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || !narrow || !railRef.current) return;
    const rail = railRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || rail.querySelector("dialog[open]")) return;
      if (event.key === "Escape") {
        // An open child menu owns the first Escape and restores focus to its trigger.
        if (rail.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"], dialog[open]')) return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = [...rail.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
      )].filter((element) => {
        if (element.tabIndex < 0 || !element.getClientRects().length || getComputedStyle(element).visibility === "hidden"
          || element.closest('[inert], [aria-hidden="true"]')) return false;
        for (let parent = element.parentElement; parent && parent !== rail; parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement && !parent.open && !parent.querySelector(":scope > summary")?.contains(element)) return false;
        }
        return true;
      });
      const first = controls[0] ?? rail;
      const last = controls[controls.length - 1] ?? rail;
      if (!rail.contains(document.activeElement) || (event.shiftKey && document.activeElement === first)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [open, narrow]);

  const selectedSession = practice?.sessions.find((session) => session.ownerSubject === selectedStudentSubject)
    ?? practice?.sessions[0]
    ?? null;

  async function changeStatus(status: "ACTIVE" | "PAUSED" | "COMPLETED") {
    if (!practice) return;
    setSaving(true);
    setDeliveryError(null);
    try {
      onPracticeChange(await updateVocabularyPracticeStatus(practice.id, status));
      setDeliveryError(null);
    } catch {
      setDeliveryError(t("vocabulary.practice.errors.save"));
    } finally {
      setSaving(false);
    }
  }

  async function hint() {
    if (!practice || !selectedSession) return;
    setSaving(true);
    setDeliveryError(null);
    try {
      const updated = await giveVocabularyPracticeHint(selectedSession.id);
      onPracticeChange({
        ...practice,
        sessions: practice.sessions.map((session) => session.id === updated.id ? updated : session),
      });
    } catch {
      setDeliveryError(t("vocabulary.practice.errors.save"));
    } finally {
      setSaving(false);
    }
  }

  async function continueHome() {
    if (!practice) return;
    const remaining = practice.sessions.filter((session) => session.completedItems < session.totalItems);
    if (!remaining.length) return;
    setSaving(true);
    setDeliveryError(null);
    try {
      await createVocabularyHomeworkAssignment({
        mode: practice.mode,
        sourcePracticeId: practice.id,
        studentSubjects: remaining.map((session) => session.ownerSubject),
        title: t("vocabulary.live.homeworkTitle"),
        wordLimit: 30,
      });
      setContinuedHome(true);
      setDeliveryError(null);
    } catch {
      setDeliveryError(t("vocabulary.practice.errors.save"));
    } finally {
      setSaving(false);
    }
  }

  async function closePractice(continueAtHome: boolean) {
    if (!practice) return;
    setSaving(true);
    setDeliveryError(null);
    try {
      const completed = await updateVocabularyPracticeStatus(practice.id, "COMPLETED");
      onPracticeChange(completed);
      setClosing(false);
      if (!continueAtHome) return;
      const remaining = completed.sessions.filter((session) => session.completedItems < session.totalItems);
      if (!remaining.length) return;
      await createVocabularyHomeworkAssignment({
        completionPolicy: "MEANINGFUL_ACTIVITY",
        mode: completed.mode,
        sourcePracticeId: completed.id,
        studentSubjects: remaining.map((session) => session.ownerSubject),
        title: t("vocabulary.live.homeworkTitle"),
        wordLimit: 30,
      });
      setContinuedHome(true);
    } catch {
      setDeliveryError(t("vocabulary.practice.errors.save"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {open && narrow ? <button aria-hidden="true" className="playsay-activity-rail-backdrop" data-layout={layout} onClick={onClose} onPointerDown={(event) => event.preventDefault()} tabIndex={-1} type="button" /> : null}
      {showStrip && !open ? (
        <nav aria-label={t("classroom.activityRail.aria")} className="playsay-lesson-panel-strip">
          {tabs.map((item) => {
            const Icon = lessonPanelTabIcon[item];
            const label = item === "ANSWERS" && newAnswers > 0
              ? t("classroom.lessonPanel.newAnswers", { count: newAnswers })
              : t(lessonPanelTabLabel[item]);
            return (
              <button aria-label={label} key={item} onClick={() => onOpenTab?.(item)} title={label} type="button">
                <Icon aria-hidden="true" className="h-4 w-4" />
                {item === "ANSWERS" && newAnswers > 0 ? <span className="playsay-lesson-panel-badge">{newAnswers}</span> : null}
              </button>
            );
          })}
        </nav>
      ) : null}
      <aside aria-label={t("classroom.activityRail.aria")} aria-modal={narrow && open ? true : undefined} className="playsay-activity-rail" data-layout={layout} data-open={open ? "true" : "false"} ref={railRef} role={narrow && open ? "dialog" : undefined} tabIndex={narrow && open ? -1 : undefined}>
        <header className="flex items-center justify-between gap-2 border-b border-border p-3">
          <strong>{practice ? t("vocabulary.live.supervision") : t("classroom.activityRail.title")}</strong>
          <Button aria-label={t("common.actions.close")} className="h-9 w-9 px-0" onClick={onClose} ref={closeRef} type="button" variant="outline"><X className="h-4 w-4" /></Button>
        </header>
        {open && assignmentMessage ? (
          <div className="playsay-lesson-inline-message m-3" role="alert" tabIndex={0}>{assignmentMessage}</div>
        ) : null}

        {practice ? (
          <div className="grid gap-3 overflow-y-auto p-3">
            <div className="flex flex-wrap gap-2">
              {practice.status === "PAUSED" ? (
                <Button className="min-h-9 px-3 py-1.5 text-sm" disabled={saving} onClick={() => void changeStatus("ACTIVE")} type="button"><Play className="h-4 w-4" />{t("vocabulary.live.resume")}</Button>
              ) : (
                <Button className="min-h-9 px-3 py-1.5 text-sm" disabled={saving || practice.status === "COMPLETED"} onClick={() => void changeStatus("PAUSED")} type="button" variant="outline"><Pause className="h-4 w-4" />{t("vocabulary.live.pause")}</Button>
              )}
              <Button className="min-h-9 px-3 py-1.5 text-sm" disabled={saving || practice.status === "COMPLETED"} onClick={() => setClosing(true)} type="button" variant="outline"><Square className="h-4 w-4" />{t("vocabulary.live.stop")}</Button>
            </div>
            {closing ? (
              <div className="grid gap-2 rounded-2xl border border-primary/20 bg-[#fff8f3] p-3">
                <strong className="text-sm">{t("vocabulary.live.closeTitle")}</strong>
                <p className="text-xs font-bold text-muted-foreground">{t("vocabulary.live.closeDescription")}</p>
                <Button disabled={saving} onClick={() => void closePractice(true)} type="button"><Home className="h-4 w-4" />{t("vocabulary.live.stopAndContinueHome")}</Button>
                <Button disabled={saving} onClick={() => void closePractice(false)} type="button" variant="outline"><Square className="h-4 w-4" />{t("vocabulary.live.stopOnly")}</Button>
                <Button disabled={saving} onClick={() => setClosing(false)} type="button" variant="outline">{t("common.actions.cancel")}</Button>
              </div>
            ) : null}
            {deliveryError ? <p role="alert" className="rounded-xl border border-destructive/25 bg-destructive/5 p-3 text-xs font-bold text-destructive">{t("vocabulary.live.deliveryRecoverable")} {deliveryError}</p> : null}
            {practice.sessions.map((session) => (
              <button
                className="rounded-2xl border border-border bg-white p-3 text-left"
                data-active={session.ownerSubject === selectedSession?.ownerSubject ? "true" : "false"}
                key={session.id}
                onClick={() => onSelectStudent(session.ownerSubject)}
                type="button"
              >
                <span className="flex items-center justify-between gap-2">
                  <strong className="truncate">{session.ownerName ?? session.ownerSubject}</strong>
                  {session.completedItems === session.totalItems ? <Check className="h-4 w-4 text-[#197a45]" /> : <Users className="h-4 w-4 text-primary" />}
                </span>
                <span className="mt-2 block text-xs font-bold text-muted-foreground">
                  {t("vocabulary.live.studentProgress", {
                    accuracy: session.accuracy == null ? "—" : `${Math.round(session.accuracy * 100)}%`,
                    completed: session.completedItems,
                    total: session.totalItems,
                  })}
                </span>
                <span className="mt-2 grid grid-cols-2 gap-1 text-[11px] font-bold text-muted-foreground">
                  <span className="inline-flex items-center gap-1">{isRecentlyConnected(session.updatedAt) ? <Wifi className="h-3 w-3 text-[#197a45]" /> : <WifiOff className="h-3 w-3" />}{t(`vocabulary.live.connection.${isRecentlyConnected(session.updatedAt) ? "ONLINE" : "STALE"}`)}</span>
                  <span>{t("vocabulary.live.position", { current: Math.min(session.completedItems + 1, session.totalItems), total: session.totalItems })}</span>
                  <span>{t("vocabulary.live.activity", { count: session.attemptCount })}</span>
                  <span>{t("vocabulary.live.hints", { count: session.teacherHint ? 1 : 0 })}</span>
                </span>
                {session.helpRequested ? <span className="mt-2 inline-flex items-center gap-1 text-xs font-black text-primary"><CircleHelp className="h-3.5 w-3.5" />{t("vocabulary.live.helpRequested")}</span> : null}
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-primary" style={{ width: `${session.totalItems ? Math.round((session.completedItems / session.totalItems) * 100) : 100}%` }} />
                </span>
              </button>
            ))}
            <Button disabled={!selectedSession || selectedSession.status === "COMPLETED" || saving} onClick={() => void hint()} type="button" variant="outline">
              {t("vocabulary.live.giveHint")}
            </Button>
            {practice.status === "COMPLETED" ? (
              <>
                {practice.sessions.some((session) => session.completedItems < session.totalItems) ? (
                  <Button disabled={saving || continuedHome} onClick={() => void continueHome()} type="button">
                    {continuedHome ? <Check className="h-4 w-4" /> : <Home className="h-4 w-4" />}
                    {continuedHome ? t("vocabulary.live.continuedHome") : t("vocabulary.live.continueHome")}
                  </Button>
                ) : null}
                <Button onClick={() => onPracticeChange(null)} type="button" variant="outline">
                  <ChevronRight className="h-4 w-4" />{t("vocabulary.live.returnToLesson")}
                </Button>
              </>
            ) : null}
          </div>
        ) : (
          <>
            {tabs.length > 1 ? (
              <div className="playsay-lesson-panel-tabs" role="tablist">
                {tabs.map((item) => (
                  <Button aria-selected={tab === item} key={item} onClick={() => setTab(item)} role="tab" type="button" variant={tab === item ? "default" : "outline"}>
                    {t(lessonPanelTabLabel[item])}
                    {item === "ANSWERS" && newAnswers > 0 ? <span className="playsay-lesson-panel-badge">{newAnswers}</span> : null}
                  </Button>
                ))}
              </div>
            ) : null}
            <div className="overflow-y-auto p-3">
              {tab === "ANSWERS" ? (
                <div className="playsay-lesson-panel-answers">{answers ?? null}</div>
              ) : tab === "PAGES" ? (
                pages
              ) : tab === "MATERIALS" ? (
                <div className="grid gap-3">
                  {catalogPicker ?? <><label className="grid gap-1 text-sm font-black">
                    {t("classroom.material.pickerLabel")}
                    <CategorizedMaterialSelect materials={materials} className="playsay-input" disabled={assigningMaterial || materials.length === 0} onChange={(event) => onSelectMaterial(event.target.value)} value={selectedMaterialId}>
                      <option value="">{t("classroom.material.pickerEmpty")}</option>

                    </CategorizedMaterialSelect>
                  </label>
                  <Button disabled={assigningMaterial || selectedMaterialId === (currentMaterialId ?? "")} onClick={onAssignMaterial} type="button">
                    <BookOpen className="h-4 w-4" />{t("classroom.actions.assign")}
                  </Button></>}
                  <TeacherAddMaterialMenu
                    onUploadHtmlGamePage={onUploadHtmlGamePage}
                    onUploadImagePage={onUploadImagePage}
                    onUploadDocumentPage={onUploadDocumentPage}
                    uploadingHtmlGamePage={uploadingHtmlGamePage}
                    uploadingImagePage={uploadingImagePage}
                    uploadingDocumentPage={uploadingDocumentPage}
                  />
                </div>
              ) : (
                <PersonalPracticeComposer
                  actionLabel={t("vocabulary.practice.composer.startNow")}
                  delivery="LIVE"
                  lessonId={lessonId}
                  onPublish={async (preview, settings) => {
                    onPracticeChange(await createVocabularyPractice({
                      ...settings,
                      delivery: "LIVE",
                      lessonId,
                      planId: preview.planId,
                      planRevision: preview.revision,
                    }));
                  }}
                  owners={owners}
                />
              )}
            </div>
          </>
        )}
      </aside>
    </>
  );
}

const lessonPanelTabLabel: Record<LessonPanelTab, string> = {
  ANSWERS: "classroom.lessonPanel.answers",
  MATERIALS: "classroom.activityRail.materials",
  PAGES: "classroom.lessonPanel.pages",
  PERSONAL: "classroom.activityRail.personal",
};

const lessonPanelTabIcon: Record<LessonPanelTab, typeof BookOpen> = {
  ANSWERS: ListChecks,
  MATERIALS: BookOpen,
  PAGES: Layers,
  PERSONAL: Sparkles,
};

function isRecentlyConnected(updatedAt: string): boolean {
  return Date.now() - new Date(updatedAt).getTime() < 90_000;
}
