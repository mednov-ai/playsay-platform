import type { LessonMaterialJson } from "../../../shared/api/playsay";
import type { AnnotationContent } from "../../classroom/model/annotation";
import type { MaterialAnswerState } from "../../materials";

/** Mirrors the server rule that marks a submission as empty, so the learner is warned before sending. */
const answerableTypes = new Set(["fillGaps", "multipleChoice", "matchingPairs", "freeWriting", "interactiveWorksheet"]);
const annotatableTypes = new Set(["image", "generatedImage", "document", "drawingArea"]);

export type HomeworkMaterialKind = "picture" | "game" | "other";

export type HomeworkMaterialTraits = {
  answerable: boolean;
  annotatable: boolean;
  hasGame: boolean;
  kind: HomeworkMaterialKind;
};

export function homeworkMaterialTraits(document: LessonMaterialJson | null | undefined): HomeworkMaterialTraits {
  const types = blockTypes(document);
  const answerable = types.some((type) => answerableTypes.has(type));
  const annotatable = types.some((type) => annotatableTypes.has(type));
  const hasGame = types.includes("htmlGame");
  const kind: HomeworkMaterialKind = hasGame && !answerable && !annotatable ? "game" : annotatable && !answerable ? "picture" : "other";
  return { answerable, annotatable, hasGame, kind };
}

export function homeworkLooksEmpty({
  activeSeconds,
  annotations,
  answers,
  document,
  gameActiveSeconds,
  thresholdSeconds,
}: {
  activeSeconds: number;
  annotations: AnnotationContent;
  answers: MaterialAnswerState;
  document: LessonMaterialJson | null | undefined;
  gameActiveSeconds: number;
  thresholdSeconds: number;
}): boolean {
  const traits = homeworkMaterialTraits(document);
  if (hasValue(answers) || annotations.elements.length > 0) return false;
  if (traits.hasGame && gameActiveSeconds >= thresholdSeconds) return false;
  const needsLearnerInput = traits.answerable || traits.annotatable || traits.hasGame;
  return needsLearnerInput || activeSeconds < thresholdSeconds;
}

function blockTypes(document: LessonMaterialJson | null | undefined): string[] {
  const pages = isRecord(document) && Array.isArray(document.pages) ? document.pages : [];
  return pages.flatMap((page) => (isRecord(page) && Array.isArray(page.blocks) ? page.blocks : []))
    .map((block) => (isRecord(block) && typeof block.type === "string" ? block.type : ""));
}

function hasValue(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return true;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.some(hasValue);
  // The block type label is written by the editor, not by the learner.
  if (isRecord(value)) return Object.entries(value).some(([key, item]) => key !== "type" && hasValue(item));
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
