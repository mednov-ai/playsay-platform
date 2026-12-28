import { Loader2 } from "lucide-react";
import { useState } from "react";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";

type Card = { id: string; label: string };
type Side = "left" | "right";
type Pair = Record<Side, Card>;

/** Two presses connect a pair; pressing a connected card takes the pair apart. */
export function VocabularyMatchingExercise({
  disabled,
  left,
  onSubmit,
  right,
  saving,
}: {
  disabled: boolean;
  left: Card[];
  onSubmit: (answer: string) => void;
  right: Card[];
  saving: boolean;
}) {
  const { t } = useAppTranslation();
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [selected, setSelected] = useState<{ side: Side; card: Card } | null>(null);

  function press(side: Side, card: Card) {
    if (pairs.some((pair) => pair[side].id === card.id)) {
      setPairs((current) => current.filter((pair) => pair[side].id !== card.id));
    } else if (selected && selected.side !== side) {
      setPairs((current) => [...current, side === "left" ? { left: card, right: selected.card } : { left: selected.card, right: card }]);
      setSelected(null);
    } else {
      setSelected(selected?.card.id === card.id ? null : { side, card });
    }
  }

  function column(side: Side, cards: Card[]) {
    return (
      <div className="grid content-start gap-2">
        {cards.map((card) => {
          const pairIndex = pairs.findIndex((pair) => pair[side].id === card.id);
          const pair = pairs[pairIndex];
          const active = selected?.card.id === card.id;
          return (
            <Button
              aria-label={pair ? t("vocabulary.practice.matching.remove", { left: pair.left.label, right: pair.right.label }) : undefined}
              aria-pressed={active}
              className={`h-auto min-h-12 whitespace-normal break-words ${pair ? "border-primary/40 bg-[#fff3eb]" : ""}`}
              disabled={disabled}
              key={card.id}
              onClick={() => press(side, card)}
              type="button"
              variant={active ? "default" : "outline"}
            >
              {pair ? <span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-primary text-xs font-black text-primary-foreground">{pairIndex + 1}</span> : null}
              <span className="min-w-0">{card.label}</span>
            </Button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="mt-6 grid gap-4">
      <p className="text-center text-sm font-semibold text-muted-foreground">{t("vocabulary.practice.matching.hint")}</p>
      <div aria-label={t("vocabulary.practice.matching.label")} className="grid grid-cols-2 gap-3" role="group">
        {column("left", left)}
        {column("right", right)}
      </div>
      <p aria-live="polite" className="sr-only">{t("vocabulary.practice.matching.connected", { count: pairs.length, total: left.length })}</p>
      <Button
        className="h-12"
        disabled={disabled || pairs.length !== left.length}
        onClick={() => onSubmit(pairs.map((pair) => `${pair.left.id}:${pair.right.id}`).sort().join("|"))}
        type="button"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{t("vocabulary.practice.actions.check")}
      </Button>
    </div>
  );
}
