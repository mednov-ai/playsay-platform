import { ApiError, isApiStatus } from "../../../shared/api/errors";

export type LessonEntryStep =
  | "starting"
  | "enter-code"
  | "choose"
  | "email-code"
  | "waiting"
  | "denied"
  | "closed"
  | "expired"
  | "offline"
  | "error";

export function stepForStatus(status: string): LessonEntryStep {
  switch (status) {
    case "CONFIRMATION_REQUIRED": return "choose";
    case "CODE_SENT_IF_ELIGIBLE": return "email-code";
    case "WAITING_FOR_WINDOW":
    case "WAITING_FOR_TEACHER": return "waiting";
    case "DENIED": return "denied";
    case "CLOSED": return "closed";
    default: return "error";
  }
}

/** The server could not be reached or is briefly unavailable, so its answer is still unknown. */
export function isTemporaryFailure(caught: unknown): boolean {
  return caught instanceof ApiError && (caught.status === 0 || caught.status === 429 || caught.status >= 500);
}

/** The step a failed link or code leads to; null when the link itself was not accepted. */
export function stepForStartFailure(caught: unknown): LessonEntryStep | null {
  if (isApiStatus(caught, 410)) return "closed";
  return isTemporaryFailure(caught) ? "offline" : null;
}

/** Why a waiting page must stop; null while it should keep waiting. */
export function stepForPollFailure(caught: unknown): LessonEntryStep | null {
  if (isTemporaryFailure(caught)) return null;
  if (isApiStatus(caught, 410)) return "closed";
  return isApiStatus(caught, 404) ? "expired" : "error";
}

export function accountLabelFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null;
  try {
    const payload = idToken.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=");
    const claims = JSON.parse(globalThis.atob(normalized)) as Record<string, unknown>;
    for (const key of ["email", "preferred_username", "name"]) {
      const value = claims[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export function lessonTokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
  return token?.trim() || null;
}
