import { Sparkles } from "lucide-react";
import type { HomeworkScreening } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";

/** The automatic first check. It is advice for the teacher only and never a grade. */
export function HomeworkScreeningNote({ screening }: { screening?: HomeworkScreening | null }) {
  const { t } = useAppTranslation();
  if (!screening) return null;
  return (
    <div className="playsay-homework-screening" data-status={screening.status} data-verdict={screening.verdict ?? undefined}>
      <p className="playsay-homework-screening-title">
        <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
        {t("homework.screening.title")}
      </p>
      {screening.status === "PENDING" ? (
        <p>{t("homework.screening.pending")}</p>
      ) : screening.status === "UNAVAILABLE" ? (
        <p>{t("homework.screening.unavailable")}</p>
      ) : (
        <>
          <p className="playsay-homework-screening-verdict">{t(`homework.screening.verdict.${screening.verdict ?? "UNCERTAIN"}`)}</p>
          {screening.summary ? <p>{screening.summary}</p> : null}
          {screening.findings.length > 0 ? (
            <>
              <p className="font-extrabold">{t("homework.screening.findings")}</p>
              <ul>
                {screening.findings.map((finding, index) => <li key={`${index}:${finding.note}`}>{finding.note}</li>)}
              </ul>
            </>
          ) : null}
          <p className="playsay-homework-screening-advisory">{t("homework.screening.advisory")}</p>
        </>
      )}
    </div>
  );
}
