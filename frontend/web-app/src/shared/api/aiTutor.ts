import { authConfig } from "./auth";
import { apiJson } from "./http";

export type AgePolicy = "CHILD" | "TEEN" | "ADULT";
export type FeedbackMode = "EVERY_TURN" | "SIGNIFICANT" | "SESSION_END";
export type TurnEvaluation = {
  clientTurnId: string;
  verdict: "ACCEPTED" | "IMPROVE";
  goalResult: "MET" | "PARTIAL" | "NOT_MET";
  original: string;
  improved: string;
  explanation: string;
  category: "GRAMMAR" | "VOCABULARY" | "RELEVANCE" | "CLARITY";
  encouragement: string;
};

export type TutorPersona = { id: string; name: string; voice: string; accent: string; avatarAsset: string };
export type ConversationScenario = { id: string; title: string; description: string; cefrLevel: string; category: string; conversationGoal: string; successCriteria: string[]; turnGoals: string[]; freeConversation: boolean };
export type DialogAllowance = {
  limited: boolean;
  remainingDialogs?: number | null;
  canStart: boolean;
  maxDurationSeconds: number;
  nextAction: "NONE" | "CONTACT_TEACHER" | "PURCHASE";
  teacherDisplayName?: string | null;
};
export type StudentDialogAllowance = {
  studentUserId: string;
  studentSubject: string;
  displayName: string;
  remainingDialogs: number;
  updatedAt?: string | null;
};
export type AiTutorSession = {
  id: string;
  status: "ACTIVE" | "COMPLETED" | "FAILED" | "EXPIRED";
  personaId: string;
  scenarioId: string;
  feedbackMode: FeedbackMode;
  startedAt: string;
  expiresAt?: string | null;
  completedAt?: string;
  liveUsageConfirmed?: boolean | null;
  realtime?: { available: boolean; transport?: "CALLS_SDP" | null; model: string; voice: string };
  summary?: { acceptedTurns: number; improvedTurns: number; goalsMet: number; recurringIssues: string[]; recommendedScenarioId: string };
  allowance?: DialogAllowance | null;
};

export async function fetchAiTutorCatalog() {
  const [personas, scenarios, allowance] = await Promise.all([
    apiJson<TutorPersona[]>("/api/ai-tutor/personas", { method: "GET" }, authConfig),
    apiJson<ConversationScenario[]>("/api/ai-tutor/scenarios", { method: "GET" }, authConfig),
    fetchDialogAllowance(),
  ]);
  return { personas, scenarios, allowance };
}

export function fetchDialogAllowance() {
  return apiJson<DialogAllowance>("/api/ai-tutor/dialog-allowance", { method: "GET" }, authConfig);
}

export function createAiTutorSession(input: {
  personaId: string;
  scenarioId: string;
  feedbackMode: FeedbackMode;
  freeTopic?: string;
  clientRequestId: string;
}) {
  return apiJson<AiTutorSession>("/api/ai-tutor/sessions", { method: "POST", signal: AbortSignal.timeout(15_000), body: JSON.stringify({ ...input, transport: "CALLS_SDP" }) }, authConfig, 201);
}

export function fetchTeacherDialogAllowances() {
  return apiJson<StudentDialogAllowance[]>("/api/ai-tutor/teacher/dialog-allowances", { method: "GET" }, authConfig);
}

export function grantTeacherDialogCredits(studentUserId: string, quantity: number, requestId: string) {
  return apiJson<StudentDialogAllowance>(
    `/api/ai-tutor/teacher/dialog-allowances/${encodeURIComponent(studentUserId)}/grants`,
    { method: "POST", body: JSON.stringify({ quantity, requestId }) },
    authConfig,
  );
}

export function finishAiTutorSession(sessionId: string, keepalive = false) {
  return apiJson<AiTutorSession>(`/api/ai-tutor/sessions/${encodeURIComponent(sessionId)}/finish`, {
    method: "POST", keepalive, signal: AbortSignal.timeout(12_000),
  }, authConfig);
}

export type TutorLiveState = { status: "CONNECTING" | "STARTED" | "CLOSED"; evaluations: TurnEvaluation[] };
export type TutorConnectResponse = { answerSdp: string; expiresAt: string; allowance: DialogAllowance };

export function connectAiTutorSession(sessionId: string, connectionRequestId: string, offerSdp: string, signal: AbortSignal) {
  return apiJson<TutorConnectResponse>(`/api/ai-tutor/sessions/${encodeURIComponent(sessionId)}/connect`, {
    method: "POST", body: JSON.stringify({ connectionRequestId, offerSdp }), signal,
  }, authConfig);
}

export function fetchTutorLiveState(sessionId: string, signal: AbortSignal) {
  return apiJson<TutorLiveState>(`/api/ai-tutor/sessions/${encodeURIComponent(sessionId)}/live-state`, {
    method: "GET", cache: "no-store", signal,
  }, authConfig);
}
