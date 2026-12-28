import { Check, CircleAlert, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "../../../components/ui/button";
import type { VocabularyAttemptResult, VocabularyPracticeItem } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { VocabularyWordCard } from "./VocabularyWordCard";

const appearance = {
  CORRECT: { icon: Check, title: "vocabulary.practice.feedback.correct", tone: "bg-[#effaf3] text-[#197a45]" },
  ALMOST: { icon: CircleAlert, title: "vocabulary.practice.feedback.almost", tone: "bg-[#fff7e5] text-[#8a5b17]" },
  INCORRECT: { icon: X, title: "vocabulary.practice.feedback.again", tone: "bg-[#fff0ed] text-[#b72d20]" },
} as const;

export function VocabularyPracticeFeedback({
  item,
  onContinue,
  result,
}: {
  item: VocabularyPracticeItem | null;
  onContinue: () => void;
  result: VocabularyAttemptResult;
}) {
  const { t } = useAppTranslation();
  const continueButton = useRef<HTMLButtonElement>(null);
  const verdict = result.verdict ?? (result.correct ? "CORRECT" : "INCORRECT");
  const { icon: Icon, title, tone } = appearance[verdict];
  const pairs = matchingPairs(item, result);

  useEffect(() => { continueButton.current?.focus(); }, []);

  return (
    <div className="mt-6 grid gap-4">
      <div className="flex items-center justify-center gap-3" role="status">
        <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${tone}`}><Icon aria-hidden className="h-6 w-6" /></span>
        <h2 className="text-xl font-black">{t(title)}</h2>
      </div>
      {pairs ? (
        <ul className="grid gap-2">
          {pairs.map((pair) => (
            <li className="rounded-xl border border-border p-3 font-bold" key={pair.id}>
              <span className="flex items-center gap-2">
                {pair.chosen === null ? <Check aria-hidden className="h-4 w-4 shrink-0 text-[#197a45]" /> : <X aria-hidden className="h-4 w-4 shrink-0 text-[#b72d20]" />}
                <span>{pair.left} ↔ {pair.right}</span>
              </span>
              {pair.chosen !== null ? <span className="mt-1 block pl-6 text-sm text-[#b72d20]">{t("vocabulary.practice.feedback.submitted")} {pair.chosen}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <>
          <dl className="grid gap-1 text-center text-sm font-bold text-muted-foreground">
            {verdict !== "CORRECT" ? (
              <div>
                <dt className="inline">{t("vocabulary.practice.feedback.submitted")}</dt>{" "}
                <dd className="inline text-foreground">{result.submittedAnswer?.trim() || t("vocabulary.practice.feedback.noAnswer")}</dd>
              </div>
            ) : null}
            <div>
              <dt className="inline">{t("vocabulary.practice.feedback.answer")}</dt>{" "}
              <dd className="inline text-foreground">{result.expectedAnswer}</dd>
            </div>
          </dl>
          {result.word ? <VocabularyWordCard word={result.word} /> : null}
        </>
      )}
      <Button
        className="h-12"
        onClick={onContinue}
        // A held Enter from the answer field must not skip the explanation.
        onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
        ref={continueButton}
        type="button"
      >
        {t("vocabulary.practice.actions.continue")}
      </Button>
    </div>
  );
}

function matchingPairs(item: VocabularyPracticeItem | null, result: VocabularyAttemptResult) {
  const content = item?.content;
  if (item?.exerciseType !== "MATCHING" || !content || !("left" in content) || !("right" in content)) return null;
  const split = (answer?: string | null) => new Map((answer ?? "").split("|").map((pair) => pair.split(":") as [string, string]));
  const expected = split(result.expectedAnswer);
  const submitted = split(result.submittedAnswer);
  const label = (id?: string) => content.right.find((card) => card.id === id)?.label ?? "";
  return content.left
    .map((card) => ({
      chosen: result.incorrectPairIds?.includes(card.id) ? label(submitted.get(card.id)) : null,
      id: card.id,
      left: card.label,
      right: label(expected.get(card.id)),
    }))
    .sort((first, second) => Number(first.chosen === null) - Number(second.chosen === null));
}
