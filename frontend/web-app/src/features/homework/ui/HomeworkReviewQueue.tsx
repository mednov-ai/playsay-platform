import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  fetchHomeworkReviewQueue,
  fetchHomeworkSubmissionResult,
  type HomeworkReviewQueueItem,
  type TeacherHomeworkSubmissionDetail,
} from "../../../shared/api/playsay";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";
import { ControlledAnnotationCanvas } from "../../classroom";
import { annotationContentFromJson } from "../../classroom/model/annotation";
import { materialAnswersFromSubmission } from "../../materials";
import { subscribeHomeworkAssignmentChanges } from "../model/homeworkRealtime";
import { formatHomeworkDate } from "../model/homeworkUtils";
import { HomeworkEvidenceLine } from "./HomeworkEvidenceLine";
import { HomeworkReviewControls } from "./HomeworkReviewControls";
import { HomeworkScreeningNote } from "./HomeworkScreeningNote";

const itemKey = (item: HomeworkReviewQueueItem) => `${item.assignmentId}:${item.studentUserId}`;

/** Submitted work that waits for the teacher, the longest-waiting first. */
export function HomeworkReviewQueue({ onOpenAssignment }: { onOpenAssignment: (assignmentId: string) => void }) {
  const { t } = useAppTranslation();
  const [items, setItems] = useState<HomeworkReviewQueueItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [opened, setOpened] = useState<{ key: string; result: TeacherHomeworkSubmissionDetail } | null>(null);
  const [openingKey, setOpeningKey] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    try {
      setItems(await fetchHomeworkReviewQueue());
      setLoadFailed(false);
    } catch {
      if (!silent) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    return subscribeHomeworkAssignmentChanges(() => void load(true));
  }, [load]);

  async function openWork(item: HomeworkReviewQueueItem) {
    if (!item.submissionId) return;
    const key = itemKey(item);
    setOpeningKey(key);
    setOpenFailed(false);
    try {
      setOpened({ key, result: await fetchHomeworkSubmissionResult(item.assignmentId, item.submissionId) });
    } catch {
      setOpenFailed(true);
    } finally {
      setOpeningKey(null);
    }
  }

  if (loadFailed && !items) {
    return (
      <div className="playsay-homework-state" role="alert">
        <p>{t("homework.queue.loadFailed")}</p>
        <Button onClick={() => void load()} type="button" variant="outline">{t("homework.queue.retry")}</Button>
      </div>
    );
  }
  if (!items) {
    return (
      <div className="playsay-homework-state" aria-live="polite">
        <Loader2 className="h-5 w-5 animate-spin" />
        <p>{t("homework.queue.loading")}</p>
      </div>
    );
  }
  if (items.length === 0) {
    return <div className="playsay-homework-state"><p>{t("homework.queue.empty")}</p></div>;
  }

  return (
    <div className="grid gap-3">
      {loadFailed ? <p className="playsay-homework-inline-message" role="alert">{t("homework.queue.loadFailed")}</p> : null}
      {openFailed ? <p className="playsay-homework-inline-message" role="alert">{t("homework.messages.detailLoadFailed")}</p> : null}
      <ul className="grid gap-3">
        {items.map((item) => {
          const key = itemKey(item);
          const vocabulary = item.contentKind === "VOCABULARY_PRACTICE";
          const work = opened?.key === key ? opened.result : null;
          return (
            <li className="playsay-homework-review-card" data-effort={item.effortState} key={key}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="text-base font-extrabold">{item.studentName ?? item.studentSubject}</h3>
                {item.submittedAt ? (
                  <span className="text-xs font-bold text-muted-foreground">
                    {t("homework.queue.submittedAt", { time: formatHomeworkDate(item.submittedAt) })}
                  </span>
                ) : null}
              </div>
              <p className="text-sm font-semibold text-muted-foreground">{item.assignmentTitle}</p>
              <HomeworkEvidenceLine effortState={item.effortState} evidence={item.evidence} submitted />
              <HomeworkScreeningNote screening={item.screening} />
              {work ? (
                <div className="grid gap-2 rounded-2xl border border-primary/20 bg-[#fff8f3] p-3">
                  <ControlledAnnotationCanvas
                    answers={materialAnswersFromSubmission(work.submission)}
                    content={annotationContentFromJson(work.submission.content.annotations)}
                    material={work.material}
                    onChange={() => undefined}
                    readOnly
                    score={work.submission.score}
                  />
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {vocabulary ? (
                  <Button onClick={() => onOpenAssignment(item.assignmentId)} type="button" variant="outline">
                    {t("homework.queue.openAssignment")}
                  </Button>
                ) : work ? (
                  <Button onClick={() => setOpened(null)} type="button" variant="outline">{t("homework.queue.closeWork")}</Button>
                ) : (
                  <Button disabled={openingKey === key} onClick={() => void openWork(item)} type="button" variant="outline">
                    {openingKey === key ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {t("homework.queue.open")}
                  </Button>
                )}
              </div>
              {vocabulary ? null : (
                <HomeworkReviewControls
                  assignmentId={item.assignmentId}
                  onReviewed={() => {
                    setItems((current) => current?.filter((candidate) => itemKey(candidate) !== key) ?? current);
                    setOpened((current) => (current?.key === key ? null : current));
                  }}
                  studentSubject={item.studentSubject}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
