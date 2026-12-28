import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { fetchVocabularyMediaBlob, type VocabularyPracticeWord } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { VocabularySpeakButton } from "./VocabularySpeakButton";

/** Everything worth remembering about a word. Rendered only when the answer may be shown. */
export function VocabularyWordCard({ word }: { word: VocabularyPracticeWord }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-primary/20 bg-[#fff8f3] text-left" data-testid="vocabulary-word-card">
      {word.image ? <WordImage image={word.image} key={word.image.contentUrl} word={word.sourceText} /> : null}
      <div className="grid gap-3 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="break-words text-2xl font-black leading-tight sm:text-3xl" lang="en">{word.sourceText}</p>
            <p className="mt-1 break-words text-lg font-bold text-primary">{word.translation}</p>
            {word.partOfSpeech ? <p className="text-sm font-semibold text-muted-foreground">{word.partOfSpeech}</p> : null}
          </div>
          <VocabularySpeakButton text={word.sourceText} />
        </div>
        {word.example ? (
          <div className="border-t border-primary/15 pt-3">
            <p className="font-semibold leading-relaxed" lang="en">{word.example}</p>
            {word.exampleTranslation ? <p className="mt-1 text-sm font-semibold text-muted-foreground">{word.exampleTranslation}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A picture is a bonus: while it loads or when it fails, the card simply has no picture. */
function WordImage({ image, word }: { image: NonNullable<VocabularyPracticeWord["image"]>; word: string }) {
  const { t, i18n } = useAppTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const blob = useQuery({
    queryFn: ({ signal }) => fetchVocabularyMediaBlob(image.contentUrl, signal),
    queryKey: ["vocabulary-practice-image", image.contentUrl],
    retry: false,
    staleTime: 10 * 60_000,
  }).data;
  useEffect(() => {
    if (!blob) return undefined;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  if (!url) return null;
  const language = i18n.resolvedLanguage?.split("-")[0] ?? "en";
  const alt = image.altText[language] ?? image.altText.en ?? t("vocabulary.media.altFallback", { word });
  return <img alt={alt} className="h-44 w-full bg-white object-contain sm:h-56" onError={() => setUrl(null)} src={url} />;
}
