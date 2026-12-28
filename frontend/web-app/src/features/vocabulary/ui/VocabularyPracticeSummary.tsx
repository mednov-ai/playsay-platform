import { useQuery } from "@tanstack/react-query";
import { Check, Loader2, RotateCcw } from "lucide-react";
import { Button } from "../../../components/ui/button";
import { fetchVocabularyPracticeSummary, type VocabularyPracticeSession, type VocabularyPracticeSummary as Summary } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { VocabularySpeakButton } from "./VocabularySpeakButton";

export type VocabularySummaryActions = {
  failed: boolean;
  onFinish: () => void;
  onRepeat: (entryIds: string[]) => void;
  pending: boolean;
};

export function VocabularyPracticeSummary({ actions, session }: { actions?: VocabularySummaryActions; session: VocabularyPracticeSession }) {
  const { t, i18n } = useAppTranslation();
  const summaryQuery = useQuery({
    enabled: session.status === "COMPLETED" || session.status === "CANCELLED",
    queryFn: ({ signal }) => fetchVocabularyPracticeSummary(session.id, signal),
    queryKey: ["vocabulary-practice-summary", session.id],
  });
  const summary = summaryQuery.data;
  const difficult = summary?.words.filter((word) => word.difficult) ?? [];
  const remembered = summary?.words.filter((word) => !word.difficult) ?? [];

  return (
    <section className="mx-auto grid w-full max-w-2xl gap-5 rounded-3xl border border-border bg-white p-5 shadow-sm sm:p-8">
      <header className="text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#effaf3] text-[#197a45]"><Check aria-hidden className="h-7 w-7" /></span>
        <h2 className="mt-3 text-2xl font-black">{t(session.completedItems < session.totalItems ? "vocabulary.practice.complete.stopped" : "vocabulary.practice.complete.title")}</h2>
        <p className="mt-2 font-semibold text-muted-foreground">
          {t("vocabulary.practice.complete.result", { correct: session.correctCount, total: session.attemptCount })}
        </p>
        {summary?.nextReviewAt ? (
          <p className="mt-1 font-bold text-primary">
            {t("vocabulary.practice.complete.nextReview", { date: new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: "long" }).format(new Date(summary.nextReviewAt)) })}
          </p>
        ) : null}
      </header>
      {summaryQuery.isLoading ? <Loader2 aria-label={t("common.status.loading")} className="mx-auto h-6 w-6 animate-spin text-primary" role="status" /> : null}
      {summaryQuery.isError ? (
        <div className="grid justify-items-center gap-2" role="alert">
          <p className="text-sm font-semibold text-destructive">{t("vocabulary.practice.complete.loadFailed")}</p>
          <Button disabled={summaryQuery.isFetching} onClick={() => void summaryQuery.refetch()} type="button" variant="outline">{t("vocabulary.practice.actions.retry")}</Button>
        </div>
      ) : null}
      {difficult.length ? <WordList title={t("vocabulary.practice.complete.difficult")} words={difficult} /> : null}
      {remembered.length ? <WordList title={t("vocabulary.practice.complete.remembered")} words={remembered} /> : null}
      {actions ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          {difficult.length ? (
            <Button className="h-12" disabled={actions.pending} onClick={() => actions.onRepeat(difficult.map((word) => word.entryId))} type="button">
              {actions.pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw aria-hidden className="h-4 w-4" />}{t("vocabulary.practice.complete.repeat")}
            </Button>
          ) : null}
          <Button className="h-12" onClick={actions.onFinish} type="button" variant={difficult.length ? "outline" : "default"}>{t("vocabulary.practice.actions.back")}</Button>
        </div>
      ) : null}
      {actions?.failed ? <p className="text-center text-sm font-bold text-destructive" role="alert">{t("vocabulary.practice.errors.start")}</p> : null}
    </section>
  );
}

function WordList({ title, words }: { title: string; words: Summary["words"] }) {
  return (
    <section>
      <h3 className="font-black">{title}</h3>
      <ul className="mt-2 divide-y divide-border">
        {words.map((word) => (
          <li className="flex items-center justify-between gap-3 py-2" key={word.entryId}>
            <span className="min-w-0 break-words"><strong lang="en">{word.sourceText}</strong><span className="block text-sm font-semibold text-muted-foreground">{word.translation}</span></span>
            <VocabularySpeakButton text={word.sourceText} />
          </li>
        ))}
      </ul>
    </section>
  );
}
