import { useId } from "react";
import type { LessonGuestSettings } from "../../../shared/api/lessonAccess";
import { useAppTranslation } from "../../../shared/i18n";

export const maxLessonGuests = 20;

/**
 * Guest entry controls shared by lesson creation and the lesson access panel. Automatic entry is
 * only available while guest entry is on and never beside the student of an individual lesson,
 * which has exactly one guest seat.
 */
export function LessonGuestSettingsFields({
  besideStudent = false,
  disabled,
  lessonType,
  onChange,
  value,
}: {
  /** The individual lesson already has its student. */
  besideStudent?: boolean;
  disabled?: boolean;
  lessonType: string;
  onChange: (value: LessonGuestSettings) => void;
  value: LessonGuestSettings;
}) {
  const { t } = useAppTranslation();
  const id = useId();
  const individual = lessonType === "INDIVIDUAL";
  const autoAdmitUnavailable = individual && besideStudent;

  function setEnabled(enabled: boolean) {
    onChange(enabled
      ? { enabled: true, autoAdmit: value.autoAdmit, maxGuests: individual ? 1 : Math.max(1, value.maxGuests || 1) }
      : { enabled: false, autoAdmit: false, maxGuests: 0 });
  }

  return (
    <fieldset className="grid gap-3" disabled={disabled}>
      <legend className="text-sm font-extrabold">{t("schedule.guestAccess.title")}</legend>
      <label className="flex items-start gap-3 text-sm font-semibold">
        <input checked={value.enabled} className="mt-1 h-4 w-4" onChange={(event) => setEnabled(event.target.checked)} type="checkbox" />
        <span>{t(individual ? "schedule.guestAccess.enableIndividual" : "schedule.guestAccess.enable")}</span>
      </label>
      <label className="flex items-start gap-3 text-sm font-semibold">
        <input
          aria-describedby={`${id}-auto-hint`}
          checked={value.enabled && value.autoAdmit}
          className="mt-1 h-4 w-4"
          disabled={!value.enabled || autoAdmitUnavailable}
          onChange={(event) => onChange({ ...value, autoAdmit: event.target.checked })}
          type="checkbox"
        />
        <span>{t("schedule.guestAccess.autoAdmit")}</span>
      </label>
      <p className="text-xs text-muted-foreground" id={`${id}-auto-hint`}>
        {t(autoAdmitUnavailable ? "schedule.guestAccess.autoAdmitIndividualHint" : "schedule.guestAccess.autoAdmitHint")}
      </p>
      {value.enabled && !individual ? (
        <label className="grid gap-1 text-sm font-semibold" htmlFor={`${id}-max`}>
          {t("schedule.guestAccess.maxGuests")}
          <input
            className="playsay-input w-28"
            id={`${id}-max`}
            max={maxLessonGuests}
            min={1}
            onChange={(event) => onChange({ ...value, maxGuests: clampGuests(Number(event.target.value)) })}
            type="number"
            value={value.maxGuests}
          />
        </label>
      ) : null}
    </fieldset>
  );
}

function clampGuests(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(maxLessonGuests, Math.max(1, Math.round(value)));
}
