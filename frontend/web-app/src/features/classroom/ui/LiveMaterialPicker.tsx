import { isApiStatus } from "../../../shared/api/errors";
import { fetchScheduledLesson } from "../../../shared/api/schedule";
import { useEffect, useRef, useState } from "react";
import { Undo2, X } from "lucide-react";
import { TeacherMaterialCatalog } from "../../materials/ui/TeacherMaterialCatalog";
import { presentCatalogMaterial, restoreCatalogPresentation } from "../../../shared/api/materialCatalog";
import type { ScheduledLesson } from "../../../shared/api/types";
import { useAppTranslation } from "../../../shared/i18n";
import { Button } from "../../../components/ui/button";

type Presentation = { commandId: string; participantSubject: string | null; targetName: string | null; at: number };

/** Minimum time the restore offer stays available after a confirmed presentation. */
export const RESTORE_OFFER_MS = 10_000;

/**
 * The picker remounts when the lesson target or mode changes, so the last confirmed presentation per
 * lesson target is kept for the page's lifetime. A newer presentation to the same target replaces it.
 */
const lastPresentations = new Map<string, Presentation>();
const targetKey = (lessonId: string, subject?: string | null) => `${lessonId}/${subject ?? ""}`;

export function LiveMaterialPicker({
  lessonId,
  expectedMaterialId,
  participant,
  disabled,
  onPresented,
  onStale,
}: {
  lessonId: string;
  expectedMaterialId: string | null;
  participant?: ScheduledLesson["participants"][number];
  onStale?: (lesson: ScheduledLesson) => void;
  disabled: boolean;
  onPresented?: (lesson: ScheduledLesson) => void;
}) {
  const { t } = useAppTranslation();
  const pending = useRef<{ materialId: string; expected: string | null; commandId: string } | null>(null);
  const key = targetKey(lessonId, participant?.subject);
  const [last, setLast] = useState<Presentation | null>(() => lastPresentations.get(key) ?? null);
  const [restoring, setRestoring] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const name = participant ? (participant.displayName ?? participant.username ?? participant.subject) : null;

  useEffect(() => {
    if (!last) return;
    const remaining = last.at + RESTORE_OFFER_MS - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), remaining);
    return () => window.clearTimeout(timer);
  }, [last]);

  function remember(value: Presentation | null) {
    if (value) lastPresentations.set(key, value);
    else lastPresentations.delete(key);
    setLast(value);
    setRestoreFailed(false);
  }

  async function present(materialId: string) {
    if (disabled) return false;
    const previous = pending.current;
    // An unconfirmed retry reuses its command only while the target still shows the same material.
    const commandId =
      previous?.materialId === materialId && previous.expected === expectedMaterialId ? previous.commandId : crypto.randomUUID();
    pending.current = { materialId, expected: expectedMaterialId, commandId };
    let result: ScheduledLesson;
    try {
      result = await presentCatalogMaterial(lessonId, {
        materialId,
        expectedMaterialId,
        commandId,
        participantSubject: participant?.subject ?? null,
      });
    } catch (error) {
      if (isApiStatus(error, 409)) {
        pending.current = null;
        onStale?.(await fetchScheduledLesson(lessonId));
      }
      throw error;
    }
    const effective = participant
      ? result.participants.find((p) => p.subject === participant.subject)?.materialId
      : result.materialId;
    if (result.id !== lessonId || effective !== materialId) return false;
    pending.current = null;
    remember(
      expectedMaterialId && expectedMaterialId !== materialId
        ? { commandId, participantSubject: participant?.subject ?? null, targetName: name, at: Date.now() }
        : null,
    );
    onPresented?.(result);
    return true;
  }

  async function restore() {
    if (!last || restoring) return;
    setRestoring(true);
    setRestoreFailed(false);
    try {
      const result = await restoreCatalogPresentation(lessonId, last.commandId, {
        participantSubject: last.participantSubject,
      });
      remember(null);
      onPresented?.(result);
    } catch (error) {
      setRestoreFailed(true);
      if (isApiStatus(error, 409)) {
        // The target changed in another way; the offer no longer applies to the current material.
        lastPresentations.delete(key);
        onStale?.(await fetchScheduledLesson(lessonId));
      }
    } finally {
      setRestoring(false);
    }
  }

  const dismissible = last ? now >= last.at + RESTORE_OFFER_MS : false;
  return (
    <div className="live-material-picker">
      {last && (
        <div className="catalog-restore" role="status">
          <span>{last.targetName ? t("catalog.presentedTo", { name: last.targetName }) : t("catalog.presentedClass")}</span>
          <Button type="button" variant="outline" disabled={restoring || disabled} onClick={() => void restore()}>
            <Undo2 aria-hidden="true" size={16} />
            {t("catalog.restore")}
          </Button>
          {dismissible && (
            <button type="button" className="catalog-restore-close" aria-label={t("catalog.restoreDismiss")} onClick={() => remember(null)}>
              <X aria-hidden="true" size={16} />
            </button>
          )}
        </div>
      )}
      {restoreFailed && (
        <p role="alert" className="catalog-error">
          {t("catalog.restoreFailed")}
        </p>
      )}
      <TeacherMaterialCatalog
        entryPoint="LESSON"
        lessonId={lessonId}
        participantSubject={participant?.subject}
        disabled={disabled}
        refreshRevision={expectedMaterialId ?? ""}
        actionLabel={name ? t("catalog.presentTarget", { name }) : t("catalog.present")}
        onChoose={present}
      />
    </div>
  );
}
