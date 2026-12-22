import { ArrowLeft, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  fetchHomeworkStudentProgress,
  fetchHomeworkStudentProgressDetail,
  type HomeworkStudentProgress,
  type HomeworkStudentProgressDetail,
} from "../../../shared/api/playsay";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";
import { formatHomeworkDate } from "../model/homeworkUtils";
import { HomeworkEvidenceLine } from "./HomeworkEvidenceLine";

/** One learner's standing: a marker on a red-to-green track plus the zone in words, never colour alone. */
export function HomeworkIndicatorScale({ student }: { student: Pick<HomeworkStudentProgress, "indicator" | "score"> }) {
  const { t } = useAppTranslation();
  const percent = typeof student.score === "number" ? Math.round(student.score * 100) : null;
  return (
    <div className="playsay-homework-indicator" data-indicator={student.indicator}>
      <span className="playsay-homework-indicator-label">{t(`homework.progressSection.indicator.${student.indicator}`)}</span>
      {percent === null ? null : (
        <span
          aria-label={t("homework.progressSection.scaleAria", { percent })}
          className="playsay-homework-indicator-track"
          role="img"
        >
          <span className="playsay-homework-indicator-marker" style={{ left: `${percent}%` }} />
        </span>
      )}
    </div>
  );
}

export function HomeworkProgressSection() {
  const { t } = useAppTranslation();
  const [students, setStudents] = useState<HomeworkStudentProgress[] | null>(null);
  const [detail, setDetail] = useState<HomeworkStudentProgressDetail | null>(null);
  const [openingSubject, setOpeningSubject] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setStudents(await fetchHomeworkStudentProgress());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function openStudent(subject: string) {
    setOpeningSubject(subject);
    setFailed(false);
    try {
      setDetail(await fetchHomeworkStudentProgressDetail(subject));
    } catch {
      setFailed(true);
    } finally {
      setOpeningSubject(null);
    }
  }

  if (failed && !students) {
    return (
      <div className="playsay-homework-state" role="alert">
        <p>{t("homework.progressSection.loadFailed")}</p>
        <Button onClick={() => void load()} type="button" variant="outline">{t("homework.queue.retry")}</Button>
      </div>
    );
  }
  if (!students) {
    return (
      <div className="playsay-homework-state" aria-live="polite">
        <Loader2 className="h-5 w-5 animate-spin" />
        <p>{t("homework.progressSection.loading")}</p>
      </div>
    );
  }

  if (detail) {
    const name = detail.student.studentName ?? detail.student.studentSubject;
    return (
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => setDetail(null)} type="button" variant="outline">
            <ArrowLeft className="h-4 w-4" />
            {t("homework.progressSection.back")}
          </Button>
          <h3 className="text-lg font-extrabold">{name}</h3>
        </div>
        <HomeworkIndicatorScale student={detail.student} />
        <h4 className="text-sm font-extrabold">{t("homework.progressSection.history")}</h4>
        <ul className="grid gap-2">
          {detail.items.map((item) => (
            <li className="playsay-homework-history-item" data-outcome={item.outcome} key={item.assignmentId}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <strong className="text-sm">{item.title}</strong>
                <span className="text-xs font-bold text-muted-foreground">
                  {item.weight > 0
                    ? t("homework.progressSection.weight", { percent: Math.round(item.weight * 100) })
                    : t("homework.progressSection.noWeight")}
                </span>
              </div>
              <p className="playsay-homework-history-outcome">{t(`homework.progressSection.outcome.${item.outcome}`)}</p>
              <p className="text-xs font-bold text-muted-foreground">
                {formatHomeworkDate(item.dueAt ?? item.assignedAt)}
              </p>
              <HomeworkEvidenceLine evidence={item.evidence} submitted={false} />
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (students.length === 0) {
    return <div className="playsay-homework-state"><p>{t("homework.progressSection.empty")}</p></div>;
  }

  return (
    <div className="grid gap-3">
      <p className="text-sm font-semibold text-muted-foreground">{t("homework.progressSection.hint")}</p>
      {failed ? <p className="playsay-homework-inline-message" role="alert">{t("homework.progressSection.loadFailed")}</p> : null}
      <ul className="grid gap-2">
        {students.map((student) => {
          const name = student.studentName ?? student.studentSubject;
          return (
            <li className="playsay-homework-progress-row" key={student.studentUserId}>
              <button
                aria-label={t("homework.progressSection.openHistory", { name })}
                className="playsay-homework-progress-name"
                disabled={openingSubject !== null}
                onClick={() => void openStudent(student.studentSubject)}
                type="button"
              >
                {openingSubject === student.studentSubject ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {name}
              </button>
              <HomeworkIndicatorScale student={student} />
              <dl className="playsay-homework-progress-counts">
                <Count label={t("homework.progressSection.counts.assigned")} value={student.assignedCount} />
                <Count label={t("homework.progressSection.counts.submitted")} value={student.submittedCount} />
                <Count alert label={t("homework.progressSection.counts.notOpened")} value={student.notOpenedCount} />
                <Count alert label={t("homework.progressSection.counts.empty")} value={student.emptyCount} />
                <Count label={t("homework.progressSection.counts.awaiting")} value={student.awaitingReviewCount} />
              </dl>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Count({ alert = false, label, value }: { alert?: boolean; label: string; value: number }) {
  return (
    <div data-alert={alert && value > 0 ? "true" : undefined}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
