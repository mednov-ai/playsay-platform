import type { HomeworkEffortState, HomeworkEvidence } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { formatHomeworkDate } from "../model/homeworkUtils";

/** What the learner actually did with the homework, as separate facts a teacher can scan. */
export function HomeworkEvidenceLine({
  effortState,
  evidence,
  submitted,
}: {
  effortState?: HomeworkEffortState | null;
  evidence?: HomeworkEvidence | null;
  submitted: boolean;
}) {
  const { t } = useAppTranslation();
  if (!evidence) return null;
  const duration = (seconds: number) => seconds < 60
    ? t("homework.evidence.seconds", { count: seconds })
    : t("homework.evidence.minutes", { count: Math.round(seconds / 60) });

  if (!evidence.opened) {
    return (
      <ul className="playsay-homework-evidence" data-testid="homework-evidence">
        <li data-tone="alert">{t("homework.evidence.notOpened")}</li>
      </ul>
    );
  }

  return (
    <ul className="playsay-homework-evidence" data-testid="homework-evidence">
      {submitted && effortState === "EMPTY" ? <li data-tone="alert">{t("homework.evidence.emptySubmission")}</li> : null}
      {evidence.sessionCount > 0 ? <li>{t("homework.evidence.sessions", { count: evidence.sessionCount })}</li> : null}
      <li data-tone={evidence.activeSeconds < 30 ? "weak" : undefined}>
        {t("homework.evidence.active", { duration: duration(evidence.activeSeconds) })}
      </li>
      {evidence.actionCount > 0 ? <li>{t("homework.evidence.actions", { count: evidence.actionCount })}</li> : null}
      {typeof evidence.gameActiveSeconds === "number" ? (
        <li data-tone={evidence.gameActiveSeconds < 30 ? "weak" : undefined}>
          {t("homework.evidence.game", { duration: duration(evidence.gameActiveSeconds) })}
        </li>
      ) : null}
      {evidence.lastActiveAt ? (
        <li data-tone="quiet">{t("homework.evidence.lastActive", { time: formatHomeworkDate(evidence.lastActiveAt) })}</li>
      ) : null}
    </ul>
  );
}
