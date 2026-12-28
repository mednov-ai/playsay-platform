import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Play } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../../../components/ui/button";
import {
  previewRecommendedVocabularyPractice,
  startSelfVocabularyPractice,
  type VocabularyDashboard,
  type VocabularyPracticeSession,
} from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { refreshVocabularyQueries } from "../api/refreshVocabularyQueries";

const WORD_LIMIT = 10;

/** One decision for the learner: start, continue, or see that nothing is left for today. */
export function VocabularyTodayCard({
  activeSession,
  dashboard,
  onOpenWords,
  onStart,
}: {
  activeSession?: VocabularyPracticeSession;
  dashboard: VocabularyDashboard;
  onOpenWords: () => void;
  onStart: (session: VocabularyPracticeSession) => void;
}) {
  const { t, i18n } = useAppTranslation();
  const queryClient = useQueryClient();
  const dueCount = dashboard.dueCount;
  const newCount = dashboard.newCount ?? 0;
  const practicable = dashboard.entries.filter(({ entry }) => !entry.practicePaused && entry.translation);
  const settings = {
    mode: "BALANCED" as const,
    selection: {
      // Reviews take most of the practice; with none waiting, new words may take half of it.
      maxNewItems: dueCount > 0 ? 3 : 5,
      sources: ["DUE", "NEW"] as Array<"DUE" | "NEW" | "FULL_DICTIONARY">,
    },
    wordLimit: WORD_LIMIT,
  };
  // Only an estimate: the practice can be started while it loads or when it fails.
  const preview = useQuery({
    enabled: !activeSession && dueCount + newCount > 0,
    queryFn: ({ signal }) => previewRecommendedVocabularyPractice({ ...settings, delivery: "SELF" }, signal),
    queryKey: ["vocabulary-self-preview", "today", dueCount, newCount],
  }).data;
  const words = preview?.owners[0]?.selectedCount;
  const start = useMutation({
    mutationFn: async (extra: boolean) => {
      const practice = await startSelfVocabularyPractice(
        extra ? { ...settings, selection: { ...settings.selection, sources: ["FULL_DICTIONARY"] } } : settings,
      );
      const session = practice.sessions[0];
      if (!session) throw new Error("Missing session");
      return session;
    },
    onError: () => void refreshVocabularyQueries(queryClient),
    onSuccess: (session) => onStart(session),
  });
  const nextReview = nextReviewDate(practicable);

  if (activeSession) {
    return (
      <Card
        action={t("vocabulary.today.continue")}
        description={t("vocabulary.today.continueHint", { completed: activeSession.completedItems, total: activeSession.totalItems })}
        onAction={() => onStart(activeSession)}
        title={t("vocabulary.today.continueTitle")}
      />
    );
  }
  if (practicable.length === 0) {
    return dashboard.totalCount > 0
      ? <Card action={t("vocabulary.today.openWords")} description={t("vocabulary.today.needsTranslationHint")} icon={null} onAction={onOpenWords} title={t("vocabulary.today.needsTranslation")} />
      : <Card description={t("vocabulary.today.noWordsHint")} title={t("vocabulary.today.noWords")} />;
  }
  const failed = start.isError ? t("vocabulary.practice.errors.start") : undefined;
  if (dueCount + newCount === 0) {
    return (
      <Card
        action={t("vocabulary.today.extra")}
        description={nextReview
          ? t("vocabulary.today.doneNext", { date: new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: "long" }).format(nextReview) })
          : undefined}
        error={failed}
        onAction={() => start.mutate(true)}
        pending={start.isPending}
        secondary
        title={t("vocabulary.today.done")}
      />
    );
  }
  return (
    <Card
      action={t("vocabulary.today.start")}
      description={t("vocabulary.today.counts", { due: dueCount, fresh: newCount })}
      detail={words ? t("vocabulary.today.estimate", { words, minutes: preview.estimatedMinutes }) : undefined}
      error={failed}
      onAction={() => start.mutate(false)}
      pending={start.isPending}
      title={t("vocabulary.today.title")}
    />
  );
}

function Card({ action, description, detail, error, icon = <Play aria-hidden className="h-5 w-5" />, onAction, pending = false, secondary = false, title }: {
  action?: string;
  description?: string;
  detail?: string;
  error?: string;
  icon?: ReactNode;
  onAction?: () => void;
  pending?: boolean;
  secondary?: boolean;
  title: string;
}) {
  return (
    <div className="mt-6 grid justify-items-center gap-3 rounded-3xl border border-primary/20 bg-[#fff7f0] px-5 py-8 text-center" data-testid="vocabulary-today">
      <h2 className="text-2xl font-black">{title}</h2>
      {description ? <p className="font-semibold text-muted-foreground">{description}</p> : null}
      {detail ? <p className="text-sm font-semibold text-muted-foreground">{detail}</p> : null}
      {action ? (
        <Button className="mt-2 h-12 w-full px-8 text-base font-bold sm:w-auto" disabled={pending} onClick={onAction} type="button" variant={secondary ? "outline" : "default"}>
          {pending ? <Loader2 className="h-5 w-5 animate-spin" /> : icon}{action}
        </Button>
      ) : null}
      {error ? <p className="text-sm font-bold text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}

function nextReviewDate(entries: VocabularyDashboard["entries"]): Date | null {
  const dates = entries.flatMap(({ skills }) => skills
    .filter((skill) => skill.available !== false && skill.lastPracticedAt)
    .map((skill) => Date.parse(skill.dueAt)));
  return dates.length ? new Date(Math.min(...dates)) : null;
}
