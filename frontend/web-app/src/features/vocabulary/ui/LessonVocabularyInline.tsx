import { Loader2, Plus, RotateCw, WifiOff } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "../../../components/ui/button";
import { updateVocabularyEntry, type CreateVocabularyEntry, type VocabularyEntry } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { useLessonVocabulary } from "../hooks/useLessonVocabulary";
import { useVocabularyEntryFormController } from "./VocabularyEntryDialog";
import { VocabularyLessonDialog } from "./VocabularyLessonDialog";

/** Lesson words the inline view asks for; more are counted and left to the full vocabulary. */
export const INLINE_LESSON_WORD_LIMIT = 200;

/**
 * The lesson vocabulary that fills the space under the cameras: add words one after another, see every word of
 * this lesson and correct a translation in place. The full dialog stays one click away.
 */
export function LessonVocabularyInline({
  onStartPractice,
  ownerLabel,
  ownerSubject,
  recipientSubjects = [],
  source,
}: {
  onStartPractice?: () => void;
  ownerLabel?: string;
  ownerSubject?: string;
  recipientSubjects?: string[];
  source: Omit<CreateVocabularyEntry, "sourceText">;
}) {
  const { t } = useAppTranslation();
  const titleId = useId();
  const wordRef = useRef<HTMLInputElement>(null);
  const translationRef = useRef<HTMLInputElement>(null);
  const focusWordAfterSave = useRef(false);
  const owner = ownerSubject ?? source.ownerSubject;
  const vocabulary = useLessonVocabulary({
    enabled: true,
    lessonId: source.lessonId,
    lessonLimit: INLINE_LESSON_WORD_LIMIT,
    limit: 1,
    ownerSubject: owner,
  });
  const form = useVocabularyEntryFormController({
    active: true,
    onSaved: () => {
      focusWordAfterSave.current = true;
      void vocabulary.refresh();
    },
    source: { ...source, ownerSubject: owner },
  });

  useEffect(() => {
    if (form.saving || !focusWordAfterSave.current) return;
    focusWordAfterSave.current = false;
    wordRef.current?.focus();
  }, [form.saving]);

  function onWordKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (form.sourceText.trim()) translationRef.current?.focus();
  }

  function onTranslationKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (form.sourceText.trim()) void form.save();
  }

  const hidden = Math.max(0, vocabulary.lessonTotal - vocabulary.lessonEntries.length);
  const failed = form.message && form.message !== t("vocabulary.messages.saved") ? form.message : "";

  return (
    <section aria-labelledby={titleId} className="playsay-inline-vocabulary">
      <div className="playsay-inline-vocabulary-header">
        <h2 id={titleId}>{t("vocabulary.inline.title")}</h2>
        {vocabulary.reconnecting ? (
          <span className="playsay-inline-vocabulary-reconnecting" role="status">
            <WifiOff aria-hidden="true" className="h-3.5 w-3.5" />
            {t("vocabulary.lessonMenu.reconnecting")}
          </span>
        ) : null}
      </div>
      <div aria-busy={form.saving} className="playsay-inline-vocabulary-add">
        <input
          aria-label={t("vocabulary.fields.word")}
          className="playsay-input"
          maxLength={240}
          onChange={(event) => form.changeSourceText(event.target.value)}
          onKeyDown={onWordKeyDown}
          placeholder={t("vocabulary.inline.wordPlaceholder")}
          ref={wordRef}
          value={form.sourceText}
        />
        <input
          aria-label={t("vocabulary.inline.translation")}
          className="playsay-input"
          maxLength={500}
          onChange={(event) => form.setTranslation(event.target.value)}
          onKeyDown={onTranslationKeyDown}
          placeholder={form.translating ? t("vocabulary.messages.translating") : t("vocabulary.inline.translationPlaceholder")}
          ref={translationRef}
          value={form.translation}
        />
        <Button
          aria-label={t("vocabulary.actions.add")}
          className="playsay-inline-vocabulary-add-button"
          disabled={form.saving || !form.sourceText.trim()}
          onClick={() => void form.save()}
          title={t("vocabulary.actions.add")}
          type="button"
        >
          {form.saving ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Plus aria-hidden="true" className="h-4 w-4" />}
        </Button>
      </div>
      {failed ? <p className="playsay-inline-vocabulary-message" role="alert">{failed}</p> : null}
      <div className="playsay-inline-vocabulary-list">
        {vocabulary.loadError ? (
          <div className="playsay-inline-vocabulary-state" role="alert">
            <p>{t("vocabulary.inline.loadFailed")}</p>
            <Button onClick={() => void vocabulary.refresh()} type="button" variant="outline">
              <RotateCw aria-hidden="true" className="h-4 w-4" />
              {t("vocabulary.actions.retry")}
            </Button>
          </div>
        ) : vocabulary.loaded && vocabulary.lessonEntries.length === 0 ? (
          <p className="playsay-inline-vocabulary-state">{t("vocabulary.inline.empty")}</p>
        ) : (
          <ul aria-busy={vocabulary.loading && !vocabulary.loaded}>
            {vocabulary.lessonEntries.map((entry) => (
              <InlineVocabularyRow
                changed={entry.id === vocabulary.changedEntryId}
                entry={entry}
                key={entry.id}
                lessonId={source.lessonId}
                onSaved={vocabulary.replaceEntry}
              />
            ))}
          </ul>
        )}
        {hidden > 0 ? <p className="playsay-inline-vocabulary-more">{t("vocabulary.inline.more", { count: hidden })}</p> : null}
      </div>
      <VocabularyLessonDialog
        onStartPractice={onStartPractice}
        ownerLabel={ownerLabel}
        ownerSubject={owner}
        recipientSubjects={recipientSubjects}
        source={source}
        triggerClassName="playsay-inline-vocabulary-open"
        triggerLabel={t("vocabulary.inline.openAll")}
      />
    </section>
  );
}

function InlineVocabularyRow({
  changed,
  entry,
  lessonId,
  onSaved,
}: {
  changed: boolean;
  entry: VocabularyEntry;
  lessonId?: string;
  onSaved: (entry: VocabularyEntry) => void;
}) {
  const { t } = useAppTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancelled = useRef(false);
  const inFlight = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const shown = entry.translation ?? "";

  useEffect(() => {
    if (editing) fieldRef.current?.focus();
  }, [editing]);

  function startEditing() {
    cancelled.current = false;
    setDraft(shown);
    setFailed(false);
    setEditing(true);
  }

  async function commit() {
    if (cancelled.current || inFlight.current) return;
    const translation = draft.trim();
    if (translation === shown.trim() && !failed) {
      setEditing(false);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const saved = await updateVocabularyEntry(
        entry.id,
        { translation, translationState: translation ? "CONFIRMED" : "MISSING" },
        lessonId,
      );
      onSaved(saved);
      setEditing(false);
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelled.current = true;
      setFailed(false);
      setEditing(false);
    }
  }

  return (
    <li className="playsay-inline-vocabulary-row" data-changed={changed ? "true" : "false"}>
      <strong lang="en">{entry.sourceText}</strong>
      {editing ? (
        <span className="playsay-inline-vocabulary-edit">
          <input
            aria-invalid={failed || undefined}
            aria-label={t("vocabulary.inline.translationOf", { word: entry.sourceText })}
            className="playsay-input"
            maxLength={500}
            onBlur={() => void commit()}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            readOnly={saving}
            ref={fieldRef}
            value={draft}
          />
          {saving ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          {failed ? <span className="playsay-inline-vocabulary-message" role="alert">{t("vocabulary.inline.translationSaveFailed")}</span> : null}
        </span>
      ) : (
        <button
          aria-label={`${t("vocabulary.inline.editTranslation", { word: entry.sourceText })}: ${shown || t("vocabulary.translationMissing")}`}
          className="playsay-inline-vocabulary-translation"
          data-missing={shown ? "false" : "true"}
          onClick={startEditing}
          type="button"
        >
          {shown || t("vocabulary.translationMissing")}
        </button>
      )}
    </li>
  );
}
