import { ExternalLink, Loader2, RotateCcw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import {
  fetchVocabularyPracticeSession,
  recordVocabularyAttempt,
  revealVocabularyPracticeItem,
  type VocabularyAttemptInput,
  isApiStatus,
  type VocabularyAttemptResult,
  type VocabularyPracticeRating,
  type VocabularyPracticeSession,
  type VocabularyPracticeWord,
} from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { useActiveDuration } from "../hooks/useActiveDuration";
import { VocabularyMatchingExercise } from "./VocabularyMatchingExercise";
import { VocabularyPracticeFeedback } from "./VocabularyPracticeFeedback";
import { VocabularyPracticeSummary, type VocabularySummaryActions } from "./VocabularyPracticeSummary";
import { VocabularySpeakButton } from "./VocabularySpeakButton";
import { VocabularyWordCard } from "./VocabularyWordCard";

export function VocabularyPracticePlayer(props: {
  initialSession: VocabularyPracticeSession;
  onSessionChange?: (session: VocabularyPracticeSession) => void;
  readOnly?: boolean;
  summaryActions?: VocabularySummaryActions;
}) {
  return <PracticePlayerSession key={props.initialSession.id} {...props} />;
}

function PracticePlayerSession({
  initialSession,
  onSessionChange,
  readOnly = false,
  summaryActions,
}: {
  initialSession: VocabularyPracticeSession;
  onSessionChange?: (session: VocabularyPracticeSession) => void;
  readOnly?: boolean;
  summaryActions?: VocabularySummaryActions;
}) {
  const { t } = useAppTranslation();
  const [session, setSession] = useState(initialSession);
  const [answer, setAnswer] = useState("");
  const [phrase, setPhrase] = useState<Array<{ id: string; label: string }>>([]);
  const [revealed, setRevealed] = useState(false);
  const [revealedAnswer, setRevealedAnswer] = useState<string | null>(null);
  const [revealedWord, setRevealedWord] = useState<VocabularyPracticeWord | null>(null);
  const [feedback, setFeedback] = useState<{ item: VocabularyPracticeSession["currentItem"]; result: VocabularyAttemptResult } | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const pendingAttempt = useRef<VocabularyAttemptInput | null>(null);
  const pendingItem = useRef<VocabularyPracticeSession["currentItem"]>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const sessionRef = useRef(session);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const blocked = readOnly || ["PAUSED", "COMPLETED", "CANCELLED"].includes(session.status);

  function acceptSession(next: VocabularyPracticeSession) {
    if (!mounted.current || next.id !== sessionRef.current.id || next.revision < sessionRef.current.revision) return;
    sessionRef.current = next;
    setSession(next);
  }
  const item = session.currentItem;
  const matchingContent = item?.content && "left" in item.content && "right" in item.content ? item.content : null;
  const introduction = item?.exerciseType === "FLASHCARD" ? item.word : null;
  const phraseContent = item?.content && "tokens" in item.content ? item.content : null;

  const activeDuration = useActiveDuration(`${item?.id}:${feedback ? "feedback" : "question"}`);
  const heading = useRef<HTMLHeadingElement>(null);
  const answeredOnce = useRef(false);

  useEffect(() => {
    acceptSession(initialSession);
  }, [initialSession]);

  useEffect(() => {
    resetAnswer();
  }, [item?.id]);

  // The control used last is gone after an answer, so keyboard users continue from the new question.
  useEffect(() => {
    if (answeredOnce.current && !feedback && !document.activeElement?.matches("input")) heading.current?.focus();
  }, [feedback, item?.id]);

  function resetAnswer() {
    setAnswer("");
    setPhrase([]);
    setRevealed(false);
    setRevealedAnswer(null);
    setRevealedWord(null);
  }

  useEffect(() => {
    if (item?.exerciseType !== "KEYBOARD" || readOnly) return undefined;
    let cancelled = false;
    async function refreshAfterKey() {
      if (document.visibilityState === "hidden") return;
      const refreshed = await fetchVocabularyPracticeSession(session.id).catch(() => null);
      if (cancelled || !refreshed || refreshed.revision <= sessionRef.current.revision) return;
      acceptSession(refreshed);
      onSessionChange?.(refreshed);
    }
    function onVisibilityChange() {
      if (document.visibilityState === "visible") void refreshAfterKey();
    }
    window.addEventListener("focus", refreshAfterKey);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const timer = window.setInterval(() => void refreshAfterKey(), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshAfterKey);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [item?.id, item?.exerciseType, onSessionChange, readOnly, session.id, session.revision]);

  const progress = useMemo(
    () => session.totalItems > 0 ? Math.round((session.completedItems / session.totalItems) * 100) : 100,
    [session.completedItems, session.totalItems],
  );

  async function submit(rating?: VocabularyPracticeRating, value = answer) {
    if (inFlight.current || unavailable || (!pendingAttempt.current && (!item || blocked))) return;
    inFlight.current = true;
    setSaving(true);
    setMessage(null);
    if (!pendingAttempt.current) pendingItem.current = item;
    const request = pendingAttempt.current ?? {
      answer: value,
      clientAttemptId: crypto.randomUUID(),
      durationMs: activeDuration(),
      hintsUsed: session.teacherHint ? 1 : 0,
      itemId: item!.id,
      rating,
      sessionRevision: session.revision,
    };
    pendingAttempt.current = request;
    try {
      const result = await recordVocabularyAttempt(session.id, request);
      if (!mounted.current) return;
      pendingAttempt.current = null;
      answeredOnce.current = true;
      // A card shows its answer before it is rated, so there is nothing left to explain.
      if (pendingItem.current?.exerciseType === "FLASHCARD") resetAnswer();
      else setFeedback({ item: pendingItem.current, result });
      pendingItem.current = null;
      acceptSession(result.session);
      onSessionChange?.(sessionRef.current);
    } catch (caught) {
      if (!mounted.current) return;
      if (isApiStatus(caught, 403) || isApiStatus(caught, 404)) {
        pendingAttempt.current = null;
        setFeedback(null);
        setUnavailable(true);
      } else if (isApiStatus(caught, 409) || isApiStatus(caught, 400)) {
        pendingAttempt.current = null;
      }
      setMessage(t("vocabulary.practice.errors.save"));
      try {
        const refreshed = await fetchVocabularyPracticeSession(session.id);
        if (!mounted.current) return;
        acceptSession(refreshed);
        onSessionChange?.(sessionRef.current);
      } catch {
        // Retry the unchanged pending payload when the outcome is unknown.
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function continuePractice() {
    setFeedback(null);
    resetAnswer();
    pendingAttempt.current = null;
  }

  async function revealFlashcard() {
    if (!item || blocked || inFlight.current || item.exerciseType !== "FLASHCARD") return;
    inFlight.current = true;
    const revealedItemId = item.id;
    setSaving(true);
    setMessage(null);
    try {
      const result = await revealVocabularyPracticeItem(session.id, item.id);
      if (!mounted.current || sessionRef.current.currentItem?.id !== revealedItemId) return;
      setRevealedAnswer(result.expectedAnswer);
      setRevealedWord(result.word ?? null);
      setRevealed(true);
    } catch {
      if (mounted.current) setMessage(t("vocabulary.practice.errors.save"));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  if (unavailable) return <p role="alert">{t("vocabulary.practice.errors.save")}</p>;

  if (pendingAttempt.current && message) return (
    <section role="alert" className="grid gap-3 p-4">
      <p>{message}</p>
      <Button disabled={saving} onClick={() => void submit()}>{t("vocabulary.practice.actions.retry")}</Button>
    </section>
  );

  if (!feedback && (session.status === "COMPLETED" || session.status === "CANCELLED" || (!item && session.totalItems === session.completedItems))) {
    return <VocabularyPracticeSummary actions={summaryActions} session={session} />;
  }

  return (
    <section className="mx-auto w-full max-w-2xl rounded-3xl border border-border bg-white p-4 shadow-sm sm:p-6">
      <div aria-live="polite" className="flex items-center justify-between gap-3 text-sm font-extrabold text-muted-foreground">
        <span>{t("vocabulary.practice.progress", { current: Math.min(session.completedItems + 1, session.totalItems), total: session.totalItems })}</span>
        <span>{progress}%</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progress}%` }} />
      </div>

      {feedback ? (
        <VocabularyPracticeFeedback item={feedback.item ?? null} onContinue={continuePractice} result={feedback.result} />
      ) : item ? (
        <div className="mt-6">
          <h2 className="mx-auto max-w-xl text-center focus:outline-none" ref={heading} tabIndex={-1}>
            <span className="block text-sm font-bold text-primary">{t(introduction ? "vocabulary.practice.introduction.title" : `vocabulary.practice.exercise.${item.exerciseType}`)}</span>
            {introduction || !item.prompt ? null : <span className="mt-2 block break-words text-2xl font-black leading-snug sm:text-3xl">{item.prompt}</span>}
          </h2>
          {/* Only these exercises already show the English word, so its sound gives nothing away. */}
          {!introduction && item.prompt && (item.exerciseType === "MEANING_CHOICE" || (item.exerciseType === "FLASHCARD" && !revealed)) ? (
            <div className="mt-3 text-center"><VocabularySpeakButton text={item.prompt} /></div>
          ) : null}
          {session.teacherHint ? (
            <p className="mx-auto mt-4 max-w-md rounded-2xl border border-primary/20 bg-[#fff7f0] p-3 text-center font-black text-primary">
              {t("vocabulary.practice.teacherHint", { hint: session.teacherHint })}
            </p>
          ) : null}

          {introduction ? (
            <div className="mt-4 grid gap-4">
              <VocabularyWordCard word={introduction} />
              <Button className="h-12" disabled={saving || blocked} onClick={() => void submit("GOOD")} onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }} type="button">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{t("vocabulary.practice.introduction.next")}
              </Button>
            </div>
          ) : item.exerciseType === "FLASHCARD" ? (
            <div className="mt-6 grid gap-4">
              {revealed && revealedWord ? <VocabularyWordCard word={revealedWord} /> : revealed ? (
                <div className="rounded-2xl border border-primary/25 bg-[#fff8f3] p-5 text-center text-xl font-extrabold text-primary">
                  {revealedAnswer}
                </div>
              ) : (
                <Button disabled={saving || blocked} onClick={() => void revealFlashcard()} type="button" variant="outline">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {t("vocabulary.practice.actions.reveal")}
                </Button>
              )}
              {revealed ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Button disabled={saving || blocked} onClick={() => void submit("AGAIN")} type="button" variant="outline">{t("vocabulary.practice.rating.AGAIN")}</Button>
                  <Button disabled={saving || blocked} onClick={() => void submit("HARD")} type="button" variant="outline">{t("vocabulary.practice.rating.HARD")}</Button>
                  <Button disabled={saving || blocked} onClick={() => void submit("GOOD")} type="button">{t("vocabulary.practice.rating.GOOD")}</Button>
                </div>
              ) : null}
            </div>
          ) : item.exerciseType === "MEANING_CHOICE" ? (
            <div className="mt-6 grid gap-2 sm:grid-cols-2">
              {item.options.map((option) => (
                <Button className="h-auto min-h-12 whitespace-normal" disabled={saving || blocked} key={option} onClick={() => void submit(undefined, option)} type="button" variant="outline">
                  {option}
                </Button>
              ))}
            </div>
          ) : item.exerciseType === "MATCHING" && matchingContent ? (
            <VocabularyMatchingExercise
              disabled={blocked || saving}
              key={`${item.id}:${session.attemptCount}`}
              left={matchingContent.left}
              onSubmit={(value) => void submit(undefined, value)}
              right={matchingContent.right}
              saving={saving}
            />
          ) : item.exerciseType === "PHRASE_BUILDER" ? (
            <div className="mt-6 grid gap-4">
              <div className="min-h-14 rounded-2xl border border-border bg-muted/50 p-3 text-center font-extrabold">
                {phrase.length ? (
                  <span className="flex flex-wrap justify-center gap-2">
                    {phrase.map((part) => (
                      <button
                        aria-label={t("vocabulary.practice.phrase.remove", { word: part.label })}
                        className="rounded-lg bg-white px-2 py-1 shadow-sm"
                        key={part.id}
                        onClick={() => setPhrase((current) => current.filter((itemPart) => itemPart.id !== part.id))}
                        type="button"
                      >
                        {part.label} <X className="inline h-3.5 w-3.5" />
                      </button>
                    ))}
                  </span>
                ) : t("vocabulary.practice.phrase.placeholder")}
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {(phraseContent?.tokens ?? item.options.map((label, index) => ({ id: `legacy-${index}`, label }))).map((part) => (
                  <Button
                    disabled={blocked || saving || phrase.some((selected) => selected.id === part.id)}
                    key={part.id}
                    onClick={() => setPhrase((current) => [...current, part])}
                    type="button"
                    variant="outline"
                  >
                    {part.label}
                  </Button>
                ))}
                <Button aria-label={t("vocabulary.practice.phrase.reset")} disabled={blocked || saving || phrase.length === 0} onClick={() => setPhrase([])} type="button" variant="outline"><RotateCcw className="h-4 w-4" /></Button>
              </div>
              <Button disabled={saving || blocked || phrase.length === 0} onClick={() => void submit(undefined, phrase.map((part) => part.label).join(" "))} type="button">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{t("vocabulary.practice.actions.check")}
              </Button>
            </div>
          ) : item.exerciseType === "KEYBOARD" ? (
            <div className="mt-6 grid gap-3">
              <Button asChild disabled={blocked}>
                <a href={blocked ? undefined : keyPracticeUrl(session.id)} aria-disabled={blocked} rel="noopener noreferrer" target="_blank">
                  <ExternalLink className="h-4 w-4" />{t("vocabulary.practice.actions.openKey")}
                </a>
              </Button>
              <p className="text-center text-sm font-semibold text-muted-foreground">{t("vocabulary.practice.keyHint")}</p>
            </div>
          ) : (
            <form className="mt-6 grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
              <label className="sr-only" htmlFor={`vocabulary-answer-${item.id}`}>{t("vocabulary.practice.answerLabel")}</label>
              <input
                autoComplete="off"
                autoFocus
                className="playsay-input min-h-12 text-center text-lg font-bold"
                disabled={blocked || saving}
                id={`vocabulary-answer-${item.id}`}
                onChange={(event) => setAnswer(event.target.value)}
                placeholder={t("vocabulary.practice.answerPlaceholder")}
                value={answer}
              />
              <Button disabled={saving || blocked || !answer.trim()} type="submit">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{t("vocabulary.practice.actions.check")}
              </Button>
            </form>
          )}
          {["MEANING_CHOICE", "PHRASE_BUILDER", "FORM_INPUT", "CONTEXT_GAP"].includes(item.exerciseType) ? (
            <Button className="mt-3 h-11 w-full" disabled={saving || blocked} onClick={() => void submit("AGAIN", "")} type="button" variant="outline">
              {t("vocabulary.practice.actions.dontKnow")}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      )}
      {message ? <p aria-live="assertive" className="mt-4 text-center text-sm font-bold text-destructive">{message}</p> : null}
    </section>
  );
}

function keyPracticeUrl(sessionId: string): string {
  const returnTo = window.location.href;
  const params = new URLSearchParams({ vocabularySessionId: sessionId, returnTo });
  return `${keyboardOrigin()}/?${params.toString()}`;
}

function keyboardOrigin(): string {
  const configured = import.meta.env.VITE_KEYBOARD_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const current = new URL(window.location.origin);
  const localDevelopment = current.hostname === "localhost" || current.hostname === "127.0.0.1";
  if (current.hostname.startsWith("dev.online.")) current.hostname = current.hostname.replace(/^dev\.online\./, "dev.key.");
  else if (current.hostname.startsWith("online.")) current.hostname = current.hostname.replace(/^online\./, "key.");
  current.port = localDevelopment ? "5175" : "";
  current.pathname = "";
  return current.origin;
}
