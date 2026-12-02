const attemptKey = (lessonId: string) => `honey.lesson-guest.attempt:${lessonId}`;
const kickedKey = (lessonId: string) => `honey.lesson-guest.kicked:${lessonId}`;

/** The browser attempt that requested guest entry; kept per tab so a later kick can be remembered. */
export function rememberGuestAttempt(lessonId: string, attemptId: string): void {
  window.sessionStorage.setItem(attemptKey(lessonId), attemptId);
}

export function takeGuestAttempt(lessonId: string): string | null {
  const value = window.sessionStorage.getItem(attemptKey(lessonId));
  window.sessionStorage.removeItem(attemptKey(lessonId));
  return value;
}

/** A removed guest's next request is sent with this attempt id, so automatic admission does not apply again. */
export function rememberKickedGuestAttempt(lessonId: string, attemptId: string): void {
  window.localStorage.setItem(kickedKey(lessonId), attemptId);
}

export function kickedGuestAttempt(lessonId: string): string | null {
  return window.localStorage.getItem(kickedKey(lessonId));
}

const guestNameWhitespace = /\s+/g;

export function normalizeGuestName(value: string): string {
  return value.replace(guestNameWhitespace, " ").trim();
}

export function isValidGuestName(value: string): boolean {
  const normalized = normalizeGuestName(value);
  return normalized.length >= 1 && normalized.length <= 60;
}
