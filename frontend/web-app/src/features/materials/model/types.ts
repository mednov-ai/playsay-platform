import type { LessonMaterialAsset, LessonMaterialJson } from "../../../shared/api/playsay";
import type {
  GameActionRequest,
  GameCheckpoint,
  GameEffect,
  GameSyncOutboundMessage,
  OrderedGameAction,
} from "@playsay/game-sync";

export type MaterialBlockType =
  | "text"
  | "image"
  | "videoEmbed"
  | "flashcards"
  | "fillGaps"
  | "multipleChoice"
  | "matchingPairs"
  | "freeWriting"
  | "speakingPrompt"
  | "drawingArea"
  | "generatedImage"
  | "htmlGame"
  | "externalActivity"
  | "interactiveWorksheet"
  | "document";

export type ExternalActivityProvider =
  | "LIVEWORKSHEETS"
  | "WORDWALL"
  | "ISLCOLLECTIVE"
  | "TOPWORKSHEETS"
  | "JEOPARDYLABS"
  | "EXPERIMENTAL";

export type ExternalActivitySupportLevel = "GUARANTEED" | "EXPERIMENTAL";

export type MaterialImageSize = "SMALL" | "MEDIUM" | "LARGE" | "FULL";

export type MaterialHtmlGameInputEvent = {
  actorId?: string;
  id: string;
  runId?: string;
  sequence?: number;
  at: number;
  blockId: string;
  type:
    | "beforeinput"
    | "blur"
    | "change"
    | "click"
    | "compositionend"
    | "compositionstart"
    | "compositionupdate"
    | "dragover"
    | "dragstart"
    | "drop"
    | "focus"
    | "input"
    | "keydown"
    | "keyup"
    | "pointercancel"
    | "pointerdown"
    | "pointermove"
    | "pointerup";
  targetId: string;
  key?: string;
  code?: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  button?: number;
  buttons?: number;
  checked?: boolean;
  data?: string | null;
  inputType?: string;
  isPrimary?: boolean;
  pointerId?: number;
  pointerType?: string;
  relativeX?: number;
  relativeY?: number;
  selectedIndex?: number;
  selectionEnd?: number | null;
  selectionStart?: number | null;
  controlSequence?: number;
  value?: string;
};

export type MaterialHtmlGameEffect = {
  id: string;
  at: number;
  blockId: string;
  kind: "audio" | "speech";
  payload: Record<string, string | number | boolean>;
};

export type MaterialHtmlGamePatchOperation =
  | {
      name: string;
      targetId: string;
      type: "attribute";
      value: string | null;
    }
  | {
      targetId: string;
      type: "remove";
    }
  | {
      html: string;
      targetId: string;
      type: "replace";
    }
  | {
      beforeId?: string;
      html: string;
      parentId: string;
      targetId: string;
      type: "upsert";
    };

export type MaterialHtmlGamePatch = {
  at: number;
  blockId: string;
  id: string;
  operations: MaterialHtmlGamePatchOperation[];
  runId: string;
  sequence: number;
};

export type MaterialHtmlGameSnapshot = {
  canvases?: Record<string, string>;
  controls?: Record<string, {
    checked?: boolean;
    selectedIndex?: number;
    selectionEnd?: number | null;
    selectionStart?: number | null;
    versions?: Record<string, number>;
    value?: string;
  }>;
  html: string;
  runId?: string;
  scroll?: Record<string, { left: number; top: number }>;
  sequence: number;
  updatedAt: number;
};

export type MaterialHtmlGameSdkActionRequest = GameActionRequest & {
  at: number;
  blockId: string;
  id: string;
};

export type MaterialHtmlGameSdkOrderedAction = OrderedGameAction & {
  at: number;
  blockId: string;
  id: string;
};

export type MaterialHtmlGameSdkEffect = GameEffect & {
  at: number;
  blockId: string;
  id: string;
};

export type MaterialHtmlGameSdkCheckpoint = GameCheckpoint & {
  updatedAt: number;
};

export type MaterialHtmlGameRealtimeMessage =
  | { kind: "action-request"; request: MaterialHtmlGameSdkActionRequest }
  | { action: MaterialHtmlGameSdkOrderedAction; kind: "ordered-action" }
  | { effect: MaterialHtmlGameSdkEffect; kind: "effect" }
  | {
      actorId: string;
      blockId: string;
      eventId: string;
      kind: "ack";
      revision?: number;
      runId: string;
    }
  | {
      blockId: string;
      kind: "resume";
      lastRevision: number;
      requesterId: string;
      runId: string;
    }
  | {
      blockId: string;
      kind: "recovery-required";
      requesterId: string;
      runId: string;
    };

export type MaterialHtmlGameRealtimeRegistration = {
  blockId: string;
  getRevision: () => number;
  isAuthority: boolean;
  onMessage: (message: MaterialHtmlGameRealtimeMessage) => void;
  runId: string;
};

export type MaterialHtmlGameRealtime = {
  acquire: (registration: MaterialHtmlGameRealtimeRegistration) => () => void;
  acknowledge: (eventId: string) => void;
  publish: (message: MaterialHtmlGameRealtimeMessage) => void;
};

export type MaterialHtmlGameSdkSessionRegistration = {
  actorId: string;
  blockId: string;
  getCheckpoint: () => MaterialHtmlGameSdkCheckpoint | undefined;
  getPort: () => MessagePort | null;
  isAuthority: boolean;
  onFailure: () => void;
  runId: string;
  validateRequest: (request: MaterialHtmlGameSdkActionRequest | GameActionRequest) => boolean;
};

export type MaterialHtmlGameSdkSessionAttachment = {
  handleOutbound: (message: GameSyncOutboundMessage) => void;
  release: () => void;
};

export type MaterialHtmlGameSdkChannel = {
  acknowledge: (eventId: string) => void;
  attach: (
    registration: MaterialHtmlGameSdkSessionRegistration,
  ) => MaterialHtmlGameSdkSessionAttachment;
  getCheckpoint: (blockId: string) => MaterialHtmlGameSdkCheckpoint | undefined;
  publish: (message: MaterialHtmlGameRealtimeMessage) => void;
};

export type MaterialHtmlGameLifecycle = {
  stoppedRuns: Record<string, string>;
  requests: Record<string, { blockId: string; runId: string; launchId?: string; phase: "pending" | "incompatible" }>;
};

export type MaterialHtmlGameSync = {
  launchId?: string | null;
  lifecycle?: MaterialHtmlGameLifecycle;
  stopRun?: (blockId: string, runId: string, launchId?: string) => void;
  authorityRuns: Record<string, string>;
  clientId: number | null;
  effects: MaterialHtmlGameEffect[];
  inputs: MaterialHtmlGameInputEvent[];
  isAuthority: boolean;
  sdkChannel?: MaterialHtmlGameSdkChannel;
  patches?: MaterialHtmlGamePatch[];
  presentedBlockId: string | null;
  publishPatch?: (patch: MaterialHtmlGamePatch) => void;
  ready: boolean;
  publishEffect: (effect: MaterialHtmlGameEffect) => void;
  publishInput: (event: MaterialHtmlGameInputEvent) => void;
  publishSnapshot: (blockId: string, snapshot: MaterialHtmlGameSnapshot) => void;
  setAuthorityRun: (blockId: string, runId: string | null) => void;
  setPresentedBlock: (blockId: string | null) => void;
  snapshots: Record<string, MaterialHtmlGameSnapshot>;
};

export type MaterialVideoPlaybackAction = "pause" | "play" | "seek";

export type MaterialVideoPlaybackState = {
  action: MaterialVideoPlaybackAction;
  blockId: string;
  heartbeat: number;
  playing: boolean;
  positionSeconds: number;
  revision: number;
  sourceClientId: number;
};

export type MaterialVideoSync = {
  clientId: number | null;
  publish: (
    blockId: string,
    state: Pick<MaterialVideoPlaybackState, "action" | "playing" | "positionSeconds">,
    options?: { heartbeat?: boolean },
  ) => void;
  ready: boolean;
  states: Record<string, MaterialVideoPlaybackState>;
};

export type MaterialExternalActivitySync = {
  active: {
    blockId: string;
    sessionId: string;
    hostIdentity: string | null;
    phase: "REQUESTED" | "OPENING_PROVIDER" | "AWAITING_EXTENSION" | "AWAITING_ACTION" | "STARTING" | "ACTIVE" | "ERROR";
    studentsLocked: boolean;
    errorCode?: string;
    visible: boolean;
    dragInput?: boolean;
  } | null;
  cursors: Array<{ identity: string; name: string; color: string; x: number; y: number }>;
  diagnostics?: Array<{ timestamp: string; correlationId: string; stage: string; transport: string; result: string }>;
  exportDiagnostics?: () => string;
  isHost: boolean;
  mediaStream: MediaStream | null;
  inputStatus?: {
    code: string;
    correlationId: string;
    transport: "local" | "fast-lane" | "livekit";
  } | null;
  open: (block: MaterialEditorBlock) => void;
  retry: () => void;
  sendInput: (input: {
    type: "pointer" | "scroll" | "key";
    [key: string]: unknown;
  }) => void;
  sendCursor: (x: number, y: number) => void;
  reload: () => void;
  returnToLesson: () => void;
};

export type MaterialMatchingTargetKind = "TEXT" | "IMAGE";

export type MaterialMatchingPair = {
  id: string;
  left: string;
  right: string;
  targetKind?: MaterialMatchingTargetKind;
  imagePrompt?: string;
  imageAlt?: string;
  imageUrl?: string;
};

export type MaterialImageGenerationProgress = {
  current?: number;
  label: string;
  total: number;
};

export type MaterialAssetLibraryItem = {
  alt: string;
  asset: LessonMaterialAsset;
  materialId: string;
  materialTitle: string;
  prompt: string;
  searchText: string;
  tags: string[];
};

export type MaterialVideoEmbedFrame = {
  kind: "EMBED" | "RF_RELAY" | "PENDING" | "UNAVAILABLE";
  mode?: string;
  reason?: string | null;
  src: string;
  thumbnailUrl?: string | null;
  title: string;
};

export type MaterialVideoClip = {
  startSeconds?: number;
  endSeconds?: number;
};

export type MaterialVideoMeta = {
  sourceUrl?: string;
  durationSeconds?: number;
  language?: string;
  validationStatus?: string;
};

export type MaterialAssessmentPolicy = {
  weight?: number;
  maxAttempts?: number;
  maxErrors?: number;
  attemptPenalty?: number;
  hintCount?: number;
  hintPenalty?: number;
  lockAfterAttempts?: boolean;
};

export type MaterialAttemptEntry = {
  at: string;
  correct?: boolean;
  optionId?: string;
  value: string;
};

export type MaterialHintEntry = {
  at: string;
  label: string;
  penalty: number;
  type: string;
  value?: string;
};

export type MaterialAnswerSuggestion = {
  confidence: number;
  reason: string;
  value: string;
};

export type MaterialFillGapMode = "typed" | "singleChoice" | "wordBank" | "formTransform";

export type MaterialWordBankOption = {
  id: string;
  value: string;
};

export type MaterialAnswerStatus = {
  attemptsUsed: number;
  correct: boolean;
  incorrectAttempts: number;
  hintsUsed: number;
  kind: "empty" | "draft" | "correct" | "retry" | "hint" | "wrong" | "locked";
  label: string;
  locked: boolean;
  maxAttempts: number;
};

export type MaterialWorksheetRegion = { x: number; y: number; width: number; height: number };
export type MaterialWorksheetEndpoint = {
  region: MaterialWorksheetRegion;
  kind?: "TEXT" | "IMAGE";
  text?: string;
  imageAlt?: string;
};
export type MaterialWorksheetGroup = {
  id: string;
  order: number;
  type: "FILL_GAPS" | "MATCHING_PAIRS" | "MULTIPLE_CHOICE" | "FLASHCARDS";
  assessment?: MaterialAssessmentPolicy;
  gapMode?: "TYPED" | "SINGLE_CHOICE" | "WORD_BANK" | "FORM_TRANSFORM";
  gaps?: Array<{
    id: string;
    region: MaterialWorksheetRegion;
    acceptedAnswers?: string[];
    answer?: string;
    options?: string[];
    baseForm?: string;
    hintCount?: number;
    maxAttempts?: number;
  }>;
  pairs?: Array<{ id: string; number: number; left: MaterialWorksheetEndpoint; right: MaterialWorksheetEndpoint }>;
  questions?: Array<{
    id: string;
    prompt: string;
    promptRegion?: MaterialWorksheetRegion;
    correctOptionIds?: string[];
    options: Array<{ id: string; order: number; text: string; region?: MaterialWorksheetRegion }>;
  }>;
  cards?: Array<{ id: string; order: number; front: { kind: "TEXT" | "IMAGE"; text?: string; region?: MaterialWorksheetRegion }; back: { kind: "TEXT" | "IMAGE"; text?: string; region?: MaterialWorksheetRegion } }>;
  wordBank?: string[];
};

export type MaterialEditorBlock = {
  id: string;
  type: MaterialBlockType;
  title: string;
  assessment?: MaterialAssessmentPolicy;
  body?: string;
  prompt?: string;
  url?: string;
  provider?: string;
  externalActivitySupportLevel?: ExternalActivitySupportLevel;
  videoClip?: MaterialVideoClip;
  videoMeta?: MaterialVideoMeta;
  caption?: string;
  alt?: string;
  objectFit?: "contain" | "cover";
  imageSize?: MaterialImageSize;
  cards?: Array<{ id: string; front: string; back: string; example?: string }>;
  items?: Array<{
    id?: string;
    prompt: string;
    answer?: string;
    answerOptionId?: string;
    acceptedAnswers?: string[];
    aiSuggestedAnswers?: MaterialAnswerSuggestion[];
    baseForm?: string;
    gapMode?: MaterialFillGapMode;
    hintPrefixLength?: number;
    hintCount?: number;
    maxAttempts?: number;
    maxErrors?: number;
    options?: string[];
    threadRootItemId?: string;
    weight?: number;
  }>;
  pairs?: MaterialMatchingPair[];
  wordBankOptions?: MaterialWordBankOption[];
  height?: number;
  gameId?: string;
  gameRevisionId?: string;
  gameIconUrl?: string;
  gameSyncCompatibility?: "SDK_V1" | "LEGACY_PREDICTIVE" | "LEGACY_MIRROR" | "UNSUPPORTED";
  gameAdaptationSourceAssetId?: string;
  gameAdaptationJobId?: string;
  gameTitleSource?: "FILE" | "HTML" | "AI" | "USER";
  sourceAsset?: string;
  intrinsicWidth?: number;
  intrinsicHeight?: number;
  worksheetGroups?: MaterialWorksheetGroup[];
  documentAssetId?: string;
  documentFormat?: "PDF" | "PPTX";
  documentRevision?: string;
  documentPages?: Array<{ id: string; index: number; width: number; height: number }>;
  documentPdfLayout?: "SINGLE" | "SPREAD";
  documentPdfSeparateCover?: boolean;
};

export const MIN_MANUAL_INPUT_HINTS = 3;

export const MAX_MANUAL_INPUT_HINTS = 5;

export const emptyMaterialMatchingPairs: MaterialMatchingPair[] = [];

export type MaterialExerciseItem = NonNullable<MaterialEditorBlock["items"]>[number];

export type MaterialEditorPage = {
  id: string;
  title: string;
  layout: "FLOW" | "WORKSHEET" | "STATIC_IMAGE" | "HTML_GAME" | "DOCUMENT";
  blocks: MaterialEditorBlock[];
};

export type MaterialEditorDocument = {
  schemaVersion: 1 | 2;
  pages: MaterialEditorPage[];
};

export type MaterialRenderMode = "classroom" | "teacherPreview";

export type MaterialAuthorMode = "preview" | "edit";

export type MaterialAnswerBlock = Record<string, unknown>;

export type MaterialAnswerState = Record<string, MaterialAnswerBlock>;

export type MaterialExerciseInteraction =
  | {
    blockId: string;
    kind: "wordBankDrag";
    optionId: string;
    targetItemKey?: string;
  }
  | {
    blockId: string;
    kind: "matchingSelection";
    leftId: string;
    rightId?: string;
    worksheetGroupId?: string;
  };

export type MaterialExerciseParticipant = {
  clientId: number;
  color: string;
  interaction: MaterialExerciseInteraction;
  name: string;
};

export type MaterialExerciseSync = {
  answers: MaterialAnswerState;
  participants: MaterialExerciseParticipant[];
  ready: boolean;
  seedAnswers: (answers: MaterialAnswerState) => void;
  setAnswer: (blockId: string, answer: MaterialAnswerBlock) => void;
  updateInteraction: (interaction: MaterialExerciseInteraction | null) => void;
};

export type MaterialFormState = {
  isLessonMaterial?: boolean;
  id: string | null;
  updatedAt: string | null;
  title: string;
  description: string;
  language: string;
  cefrLevel: string;
  topicTags: string;
  skillTags: string;
  ageBand: string;
  estimatedDurationMin: string;
  visibility: "PRIVATE" | "PUBLIC";
  status: "DRAFT" | "PUBLISHED";
  sourcePrompt: string;
  document: MaterialEditorDocument;
  scoringRubric: LessonMaterialJson;
  sourceMeta: LessonMaterialJson;
};

export type MaterialDraftSourceImage = {
  dataUrl: string;
  fileName: string;
  originalSize: number;
};
