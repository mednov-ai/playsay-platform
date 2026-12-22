import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { reviewHomeworkAssignment, type HomeworkAssignmentDetail, type HomeworkReviewAction } from "../../../shared/api/playsay";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";
import { publishHomeworkAssignmentChange } from "../model/homeworkRealtime";

/** Accept the submitted work or send it back with a note the learner will read. */
export function HomeworkReviewControls({
  assignmentId,
  initialNote,
  onReviewed,
  studentSubject,
}: {
  assignmentId: string;
  initialNote?: string | null;
  onReviewed: (detail: HomeworkAssignmentDetail, action: HomeworkReviewAction) => void;
  studentSubject: string;
}) {
  const { t } = useAppTranslation();
  const noteId = useId();
  const [note, setNote] = useState(initialNote ?? "");
  const [pending, setPending] = useState<HomeworkReviewAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function review(action: HomeworkReviewAction) {
    setPending(action);
    setError(null);
    try {
      const detail = await reviewHomeworkAssignment(assignmentId, studentSubject, action, note);
      publishHomeworkAssignmentChange({ assignmentId, change: action === "ACCEPT" ? "REVIEW_ACCEPTED" : "REVIEW_RETURNED" });
      onReviewed(detail, action);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("homework.review.failed"));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="playsay-homework-review-controls">
      <label className="sr-only" htmlFor={noteId}>{t("homework.reviewExtra.noteLabel")}</label>
      <input
        className="playsay-input"
        id={noteId}
        maxLength={1000}
        onChange={(event) => setNote(event.target.value)}
        placeholder={t("homework.reviewExtra.returnNote")}
        value={note}
      />
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending !== null} onClick={() => void review("ACCEPT")} type="button">
          {pending === "ACCEPT" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {t("homework.review.accept")}
        </Button>
        <Button disabled={pending !== null} onClick={() => void review("RETURN")} type="button" variant="outline">
          {pending === "RETURN" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {t("homework.review.return")}
        </Button>
      </div>
      {error ? <p aria-live="assertive" className="text-xs font-bold text-destructive">{error}</p> : null}
    </div>
  );
}
