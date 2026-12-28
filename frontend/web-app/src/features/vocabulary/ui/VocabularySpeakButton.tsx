import { Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { createEnglishUtterance } from "../../../shared/audio/englishSpeech";
import { useAppTranslation } from "../../../shared/i18n";

export function VocabularySpeakButton({ text }: { text: string }) {
  const { t } = useAppTranslation();
  const [unavailable, setUnavailable] = useState(false);
  const active = useRef<SpeechSynthesisUtterance | null>(null);

  useEffect(() => {
    // Browsers load the voice list lazily; asking early makes the first press work.
    window.speechSynthesis?.getVoices();
    return () => {
      if (active.current) window.speechSynthesis.cancel();
      active.current = null;
    };
  }, [text]);

  function speak() {
    const utterance = createEnglishUtterance(text, "en-US");
    if (!utterance) {
      setUnavailable(true);
      return;
    }
    setUnavailable(false);
    active.current = utterance;
    utterance.onend = () => { if (active.current === utterance) active.current = null; };
    utterance.onerror = () => {
      if (active.current !== utterance) return;
      active.current = null;
      setUnavailable(true);
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button aria-label={t("vocabulary.practice.word.listen", { word: text })} className="h-11 w-11 shrink-0 px-0" onClick={speak} type="button" variant="outline">
        <Volume2 aria-hidden className="h-5 w-5" />
      </Button>
      {unavailable ? <span className="text-xs font-semibold text-muted-foreground" role="status">{t("vocabulary.practice.word.noVoice")}</span> : null}
    </span>
  );
}
