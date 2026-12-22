import { AlertTriangle } from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";
import type { HomeworkMaterialKind } from "../model/homeworkEffort";

/** Asks the learner to look again before sending work that shows no sign of being done. */
export function HomeworkEmptySubmitDialog({
  kind,
  onBack,
  onSubmitAnyway,
}: {
  kind: HomeworkMaterialKind;
  onBack: () => void;
  onSubmitAnyway: () => void;
}) {
  const { t } = useAppTranslation();
  const titleId = useId();
  const textId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    backRef.current?.focus();
    return () => previous?.focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onBack();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return createPortal(
    <div className="playsay-homework-dialog-backdrop" onClick={onBack}>
      <div
        aria-describedby={textId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="playsay-homework-dialog"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
        ref={panelRef}
        role="alertdialog"
      >
        <AlertTriangle aria-hidden="true" className="playsay-homework-dialog-icon h-6 w-6" />
        <h3 className="text-lg font-extrabold" id={titleId}>{t("homework.emptySubmit.title")}</h3>
        <p className="text-sm font-semibold text-muted-foreground" id={textId}>{t(`homework.emptySubmit.${kind}`)}</p>
        <div className="playsay-homework-dialog-actions">
          <Button onClick={onBack} ref={backRef} type="button">{t("homework.emptySubmit.back")}</Button>
          <Button onClick={onSubmitAnyway} type="button" variant="outline">{t("homework.emptySubmit.submitAnyway")}</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
