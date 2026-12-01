import { CategorizedMaterialSelect } from "../../materials/ui/CategorizedMaterialSelect";
import {
  ChevronDown,
  FileCode2,
  FileText,
  ImagePlus,
  Loader2,
  Plus,
  UserRound,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "../../../components/ui/button";
import type { LessonMaterial, ScheduledLesson } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";

type LessonParticipant = ScheduledLesson["participants"][number];

export function TeacherLessonToolbar({
  activeStudentSubject,
  assigningMaterial,
  canManageMaterial,
  canUploadDocument,
  currentMaterialId,
  materials,
  onAssignMaterial,
  onSelectMaterial,
  onSelectStudent,
  onUploadHtmlGamePage,
  onUploadImagePage,
  onUploadDocumentPage,
  participants,
  selectedMaterialId,
  uploadingHtmlGamePage,
  uploadingImagePage,
  uploadingDocumentPage,
  vocabularyAction,
  activityRailAction,
  compact = false,
  title,
  pageSelectRef,
  surfaceSwitch,
}: {
  activeStudentSubject: string | null;
  assigningMaterial: boolean;
  canManageMaterial: boolean;
  canUploadDocument: boolean;
  currentMaterialId: string | null;
  materials: LessonMaterial[];
  onAssignMaterial: () => void;
  onSelectMaterial: (materialId: string) => void;
  onSelectStudent: (subject: string) => void;
  onUploadHtmlGamePage?: (file: File) => void;
  onUploadImagePage?: (file: File) => void;
  onUploadDocumentPage?: (file: File) => void;
  participants: LessonParticipant[];
  selectedMaterialId: string;
  uploadingHtmlGamePage: boolean;
  uploadingImagePage: boolean;
  uploadingDocumentPage: boolean;
  vocabularyAction: ReactNode;
  activityRailAction?: ReactNode;
  compact?: boolean;
  /** The material title, shown in the single lesson row. */
  title?: string | null;
  /** Receives the slot for the compact page select when there is no camera column. */
  pageSelectRef?: (node: HTMLDivElement | null) => void;
  /** Material / Whiteboard switch, kept in the same row. */
  surfaceSwitch?: ReactNode;
}) {
  const { t } = useAppTranslation();
  const activeParticipant = participants.find(({ subject }) => subject === activeStudentSubject) ?? participants[0] ?? null;
  const hasTarget = Boolean(activeParticipant);
  const activeParticipantLabel = participantLabel(activeParticipant);
  const assignDisabled = assigningMaterial || selectedMaterialId === (currentMaterialId ?? "");

  return (
    <header
      aria-label={t("classroom.teacherToolbar.aria")}
      className="playsay-workbench-topbar playsay-teacher-toolbar"
      data-can-manage-material={canManageMaterial ? "true" : "false"}
      data-compact={compact ? "true" : "false"}
      data-has-target={hasTarget ? "true" : "false"}
    >
      {activeParticipant ? (
        <div className="playsay-teacher-toolbar-target">
          <UserRound aria-hidden="true" className="h-4 w-4" />
          {participants.length > 1 ? (
            <select
              aria-label={t("classroom.teacherTask.targetLabel")}
              className="playsay-teacher-toolbar-select"
              onChange={(event) => onSelectStudent(event.target.value)}
              title={t("classroom.teacherTask.targetLabel")}
              value={activeParticipant.subject}
            >
              {participants.map((participant) => (
                <option key={participant.subject} value={participant.subject}>
                  {participantLabel(participant)}
                </option>
              ))}
            </select>
          ) : (
            <span className="playsay-teacher-toolbar-student" title={activeParticipantLabel}>
              {activeParticipantLabel}
            </span>
          )}
        </div>
      ) : null}

      {canManageMaterial && !compact ? (
        <div className="playsay-teacher-toolbar-material">
          <CategorizedMaterialSelect materials={materials}
            aria-label={t("classroom.material.pickerLabel")}
            className="playsay-input playsay-teacher-toolbar-material-select"
            disabled={assigningMaterial || materials.length === 0}
            onChange={(event) => onSelectMaterial(event.target.value)}
            title={t("classroom.material.pickerLabel")}
            value={selectedMaterialId}
          >
            <option value="">{t("classroom.material.pickerEmpty")}</option>

          </CategorizedMaterialSelect>
          <Button
            className="playsay-teacher-toolbar-assign"
            disabled={assignDisabled}
            onClick={onAssignMaterial}
            type="button"
          >
            {assigningMaterial ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {t("classroom.actions.assign")}
          </Button>
        </div>
      ) : null}

      {compact && (title || pageSelectRef || surfaceSwitch) ? (
        <div className="playsay-lesson-row-context">
          {surfaceSwitch}
          {title ? <span className="playsay-lesson-row-title" title={title}>{title}</span> : null}
          {pageSelectRef ? <div className="playsay-lesson-row-pages" ref={pageSelectRef} /> : null}
        </div>
      ) : null}
      <div className="playsay-teacher-toolbar-actions">
        {vocabularyAction}
        {activityRailAction}
        {(canManageMaterial || canUploadDocument) && !compact ? (
          <TeacherAddMaterialMenu
            onUploadHtmlGamePage={canManageMaterial ? onUploadHtmlGamePage : undefined}
            onUploadImagePage={canManageMaterial ? onUploadImagePage : undefined}
            onUploadDocumentPage={onUploadDocumentPage}
            uploadingHtmlGamePage={uploadingHtmlGamePage}
            uploadingImagePage={uploadingImagePage}
            uploadingDocumentPage={uploadingDocumentPage}
          />
        ) : null}
      </div>
    </header>
  );
}

export function TeacherAddMaterialMenu({
  onUploadHtmlGamePage,
  onUploadImagePage,
  onUploadDocumentPage,
  uploadingHtmlGamePage,
  uploadingImagePage,
  uploadingDocumentPage,
}: {
  onUploadHtmlGamePage?: (file: File) => void;
  onUploadImagePage?: (file: File) => void;
  onUploadDocumentPage?: (file: File) => void;
  uploadingHtmlGamePage: boolean;
  uploadingImagePage: boolean;
  uploadingDocumentPage: boolean;
}) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const htmlInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    rootRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();

    function closeOnOutsidePointer(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }

    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      return;
    }

    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
    );
    if (items.length === 0) {
      return;
    }

    event.preventDefault();
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : event.key === "ArrowUp"
          ? (currentIndex <= 0 ? items.length - 1 : currentIndex - 1)
          : (currentIndex + 1) % items.length;
    items[nextIndex]?.focus();
  }

  function handleFileSelect(
    event: ChangeEvent<HTMLInputElement>,
    upload: (file: File) => void,
  ) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) {
      return;
    }

    setOpen(false);
    triggerRef.current?.focus();
    upload(file);
  }

  return (
    <div className="playsay-teacher-add-menu" ref={rootRef}>
      <Button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t("classroom.actions.add")}
        className="playsay-teacher-add-trigger"
        onClick={() => setOpen((current) => !current)}
        ref={triggerRef}
        title={t("classroom.actions.add")}
        type="button"
        variant="outline"
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
        <span className="playsay-teacher-toolbar-action-label">{t("classroom.actions.add")}</span>
        <ChevronDown aria-hidden="true" className="playsay-teacher-add-chevron h-3.5 w-3.5" />
      </Button>

      {open ? (
        <div
          aria-label={t("classroom.actions.add")}
          className="playsay-teacher-add-popover"
          id={menuId}
          onKeyDown={handleMenuKeyDown}
          role="menu"
        >
          {onUploadImagePage ? <button
            disabled={uploadingImagePage}
            onClick={() => imageInputRef.current?.click()}
            role="menuitem"
            type="button"
          >
            {uploadingImagePage ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
            {uploadingImagePage ? t("classroom.actions.uploadingImagePage") : t("classroom.actions.addImagePage")}
          </button> : null}
          {onUploadDocumentPage ? <button
            disabled={uploadingDocumentPage}
            onClick={() => documentInputRef.current?.click()}
            role="menuitem"
            type="button"
          >
            {uploadingDocumentPage ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
            {uploadingDocumentPage ? t("classroom.actions.uploadingDocumentPage") : t("classroom.actions.addDocumentPage")}
          </button> : null}
          {onUploadHtmlGamePage ? <button
            disabled={uploadingHtmlGamePage}
            onClick={() => htmlInputRef.current?.click()}
            role="menuitem"
            type="button"
          >
            {uploadingHtmlGamePage ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileCode2 className="h-4 w-4" />}
            {uploadingHtmlGamePage ? t("classroom.actions.uploadingHtmlGamePage") : t("classroom.actions.addHtmlGamePage")}
          </button> : null}
        </div>
      ) : null}

      {onUploadImagePage ? <input
        accept="image/jpeg,image/png,image/webp,image/svg+xml"
        aria-hidden="true"
        className="sr-only"
        disabled={uploadingImagePage}
        onChange={(event) => handleFileSelect(event, onUploadImagePage)}
        ref={imageInputRef}
        tabIndex={-1}
        type="file"
      /> : null}
      {onUploadDocumentPage ? <input
        accept="application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,.pdf,.pptx"
        aria-hidden="true"
        className="sr-only"
        disabled={uploadingDocumentPage}
        onChange={(event) => handleFileSelect(event, onUploadDocumentPage)}
        ref={documentInputRef}
        tabIndex={-1}
        type="file"
      /> : null}
      {onUploadHtmlGamePage ? <input
        accept="text/html,.html"
        aria-hidden="true"
        className="sr-only"
        disabled={uploadingHtmlGamePage}
        onChange={(event) => handleFileSelect(event, onUploadHtmlGamePage)}
        ref={htmlInputRef}
        tabIndex={-1}
        type="file"
      /> : null}
    </div>
  );
}

function participantLabel(participant: LessonParticipant | null): string {
  return participant?.displayName ?? participant?.username ?? participant?.subject ?? "";
}
