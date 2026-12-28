import { Clock3, KeyRound, Loader2, Mail, UserRound, Users } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useAppTheme } from "../../../app/AppProviders";
import { Button } from "../../../components/ui/button";
import {
  getLessonAccessStatus,
  requestLessonEmailCode,
  requestLessonGuest,
  requestLessonLobby,
  resumeRememberedLessonAccess,
  startCompactLessonAccess,
  startLessonAccess,
  startLessonCodeAccess,
  verifyLessonEmailCode,
  type LessonAccessAttempt,
} from "../../../shared/api/lessonAccess";
import { authConfig, buildLogoutUrl, clearTokens, readTokens, startSilentLogin } from "../../../shared/auth/oidc";
import { useAppTranslation } from "../../../shared/i18n";
import { LanguageSwitcher } from "../../../shared/i18n/ui/LanguageSwitcher";
import { ThemeToggle } from "../../../shared/theme/ThemeToggle";
import { BrandMark } from "../../../shared/ui/BrandMark";
import { FormField } from "../../../shared/ui/FormField";
import {
  accountLabelFromIdToken,
  isTemporaryFailure,
  lessonTokenFromHash,
  stepForPollFailure,
  stepForStartFailure,
  stepForStatus,
  type LessonEntryStep,
} from "../model/state";
import { ApiError, isApiStatus } from "../../../shared/api/errors";
import { isValidGuestName, kickedGuestAttempt, normalizeGuestName, rememberGuestAttempt } from "../model/guest";

const codeStorageKey = "honey.lesson-access.code";

type AttemptBinding = { id: string; secret: string };
type EntryWay = "guest" | "email" | "lobby";
type CodeProblem = "invalid" | "offline";

/** The server silently ignores a request for another email sooner than this. */
const resendDelaySeconds = 60;

export function LessonAccessPage({ lessonId, code: linkCode }: { lessonId?: string; code?: string }) {
  const { t, i18n } = useAppTranslation();
  const theme = useAppTheme();
  const lastResolution = useRef<string | null>(null);
  const [attempt, setAttempt] = useState<AttemptBinding | null>(null);
  const [resolvedLessonId, setResolvedLessonId] = useState<string | null>(lessonId ?? null);
  const [step, setStep] = useState<LessonEntryStep>("starting");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeProblem, setCodeProblem] = useState<CodeProblem | null>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const [emailOffline, setEmailOffline] = useState(false);
  const [emailOffered, setEmailOffered] = useState(true);
  const [resendIn, setResendIn] = useState(0);
  const [displayLabel, setDisplayLabel] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [way, setWay] = useState<EntryWay>("email");
  const [guestOffered, setGuestOffered] = useState(false);
  const [guestName, setGuestName] = useState("");
  const [guestError, setGuestError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [typedCode, setTypedCode] = useState("");
  const [codeRejected, setCodeRejected] = useState(false);
  const [linkAccepted, setLinkAccepted] = useState(false);
  const [activeAccountMismatch, setActiveAccountMismatch] = useState(false);
  const [resolutionRevision, setResolutionRevision] = useState(0);
  const [activeAccount, setActiveAccount] = useState<string | null>(() => accountLabelFromIdToken(readTokens()?.idToken));
  const compact = !lessonId;
  const entryPath = compact ? "/l" : `/lesson-access/${encodeURIComponent(lessonId)}`;
  const pendingTokenKey = compact ? "honey.lesson-access.alias" : `honey.lesson-access.token:${lessonId}`;
  const silentAttemptKey = compact ? "honey.lesson-access.silent:compact" : `honey.lesson-access.silent:${lessonId}`;

  useEffect(() => {
    if (linkCode) {
      // The code stays out of the address bar, history and referrers once the page has read it.
      // Continue with the stored code here: the App router subscribes to history in its own effect,
      // which runs after this one, so it may never re-render this page without the code.
      window.sessionStorage.setItem(codeStorageKey, linkCode);
      window.history.replaceState({}, document.title, "/l");
    }
    const fragmentToken = tokenFromFragment(compact);
    if (fragmentToken) window.sessionStorage.setItem(pendingTokenKey, fragmentToken);
    clearFragment();
    const storedCode = compact && !fragmentToken ? window.sessionStorage.getItem(codeStorageKey) : null;
    const token = fragmentToken ?? storedCode ?? window.sessionStorage.getItem(pendingTokenKey);
    if (!token) {
      setStep(compact ? "enter-code" : "error");
      return;
    }
    const resolutionKey = `${resolutionRevision}:${token}`;
    if (lastResolution.current === resolutionKey) return;
    lastResolution.current = resolutionKey;
    if (!readTokens() && window.sessionStorage.getItem(silentAttemptKey) !== "done") {
      window.sessionStorage.setItem(silentAttemptKey, "done");
      void startSilentLogin(authConfig, entryPath);
      return;
    }
    window.sessionStorage.removeItem(silentAttemptKey);
    const start = storedCode
      ? startLessonCodeAccess(storedCode)
      : compact ? startCompactLessonAccess(token) : startLessonAccess(lessonId, token);
    void start
      .then(async (result) => {
        if (!result.attemptSecret) throw new Error("attempt secret missing");
        const activeLessonId = result.lessonId ?? lessonId;
        if (!activeLessonId) throw new Error("lesson id missing");
        setResolvedLessonId(activeLessonId);
        setLinkAccepted(true);
        setCodeRejected(false);
        setGuestOffered(Boolean(result.guestAccess));
        // An older server does not send the flag; email entry was always offered then.
        const emailAvailable = result.emailCodeAvailable !== false;
        setEmailOffered(emailAvailable);
        // Without a session the visitor most likely has no account, so a name comes first.
        const fallbackWay = emailAvailable ? "email" : "lobby";
        setWay(result.guestAccess && (!readTokens() || !emailAvailable) ? "guest" : fallbackWay);
        setGuestError(null);
        setActiveAccountMismatch(false);
        const binding = { id: result.attemptId, secret: result.attemptSecret };
        setAttempt(binding);
        if (readTokens()) {
          setActiveAccount(accountLabelFromIdToken(readTokens()?.idToken));
          try {
            const remembered = await resumeRememberedLessonAccess(activeLessonId, binding.id, binding.secret);
            if (remembered.status === "AUTHENTICATED_READY") window.sessionStorage.removeItem(pendingTokenKey);
            acceptResult(remembered, setStep);
            return;
          } catch (caught) {
            if (isApiStatus(caught, 404)) {
              setActiveAccountMismatch(true);
            }
          }
        }
        acceptResult(result, setStep);
      })
      .catch((caught) => {
        const failure = stepForStartFailure(caught);
        if (failure) {
          setStep(failure);
          return;
        }
        if (storedCode) {
          window.sessionStorage.removeItem(codeStorageKey);
          setCodeRejected(true);
          setStep("enter-code");
          return;
        }
        setStep("error");
      });
  }, [compact, entryPath, lessonId, linkCode, pendingTokenKey, resolutionRevision, silentAttemptKey]);

  useEffect(() => {
    function restartForNewFragment() {
      const token = tokenFromFragment(compact);
      if (!token) return;
      window.sessionStorage.setItem(pendingTokenKey, token);
      window.sessionStorage.setItem(silentAttemptKey, "done");
      clearFragment();
      setAttempt(null);
      setLinkAccepted(false);
      setActiveAccountMismatch(false);
      setResolvedLessonId(lessonId ?? null);
      setStep("starting");
      setResolutionRevision((revision) => revision + 1);
    }
    window.addEventListener("hashchange", restartForNewFragment);
    return () => window.removeEventListener("hashchange", restartForNewFragment);
  }, [compact, lessonId, pendingTokenKey, silentAttemptKey]);

  useEffect(() => {
    if (step !== "waiting" || !attempt || !resolvedLessonId) return;
    let active = true;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void getLessonAccessStatus(resolvedLessonId, attempt.id, attempt.secret)
        .then((result) => {
          if (!active) return;
          setReconnecting(false);
          acceptResult(result, setStep);
        })
        .catch((caught) => {
          if (!active) return;
          const failure = stepForPollFailure(caught);
          setReconnecting(failure === null);
          if (failure) setStep(failure);
        })
        .finally(() => { inFlight = false; });
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [attempt, resolvedLessonId, step]);

  const resendWaiting = step === "email-code" && resendIn > 0;
  useEffect(() => {
    if (!resendWaiting) return;
    const timer = window.setInterval(() => setResendIn((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [resendWaiting]);

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    void sendEmailCode();
  }

  async function sendEmailCode() {
    if (!attempt || !resolvedLessonId) return;
    setBusy(true);
    setEmailOffline(false);
    try {
      const result = await requestLessonEmailCode(resolvedLessonId, attempt.id, attempt.secret, email, i18n.language);
      window.sessionStorage.removeItem(pendingTokenKey);
      setCode("");
      setCodeProblem(null);
      setResendIn(resendDelaySeconds);
      setStep(stepForStatus(result.status));
    } catch (caught) {
      const failure = stepForPollFailure(caught);
      if (failure) {
        setStep(failure);
      } else if (step === "email-code") {
        setCodeProblem("offline");
      } else {
        setEmailOffline(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (!attempt || !resolvedLessonId) return;
    setBusy(true);
    setCodeProblem(null);
    try {
      acceptResult(await verifyLessonEmailCode(resolvedLessonId, attempt.id, attempt.secret, code, rememberMe), setStep);
    } catch (caught) {
      if (isApiStatus(caught, 400)) {
        setCodeProblem("invalid");
        codeInputRef.current?.focus();
      } else {
        const failure = stepForPollFailure(caught);
        if (failure) setStep(failure);
        else setCodeProblem("offline");
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitLobby(event: FormEvent) {
    event.preventDefault();
    if (!attempt || !resolvedLessonId) return;
    setBusy(true);
    try {
      const result = await requestLessonLobby(resolvedLessonId, attempt.id, attempt.secret, displayLabel);
      window.sessionStorage.removeItem(pendingTokenKey);
      setStep(stepForStatus(result.status));
    } catch {
      setStep("error");
    } finally {
      setBusy(false);
    }
  }

  function submitTypedCode(event: FormEvent) {
    event.preventDefault();
    const value = typedCode.trim();
    if (!value) return;
    window.sessionStorage.setItem(codeStorageKey, value);
    window.sessionStorage.removeItem(pendingTokenKey);
    setStep("starting");
    setResolutionRevision((revision) => revision + 1);
  }

  async function submitGuest(event: FormEvent) {
    event.preventDefault();
    if (!attempt || !resolvedLessonId || !isValidGuestName(guestName)) return;
    setBusy(true);
    setGuestError(null);
    try {
      rememberGuestAttempt(resolvedLessonId, attempt.id);
      const result = await requestLessonGuest(
        resolvedLessonId,
        attempt.id,
        attempt.secret,
        normalizeGuestName(guestName),
        kickedGuestAttempt(resolvedLessonId),
      );
      window.sessionStorage.removeItem(pendingTokenKey);
      window.sessionStorage.removeItem(codeStorageKey);
      acceptResult(result, setStep);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 429) {
        setGuestError(caught.message);
      } else if (isTemporaryFailure(caught)) {
        // The request may have been stored although its answer was lost: the status poll finds out,
        // and brings the form back if it was not.
        setReconnecting(true);
        setStep("waiting");
      } else {
        setStep(isApiStatus(caught, 410) ? "closed" : "error");
      }
    } finally {
      setBusy(false);
    }
  }

  function retryStart() {
    window.sessionStorage.setItem(silentAttemptKey, "done");
    setStep("starting");
    setResolutionRevision((revision) => revision + 1);
  }

  function useAnotherAccount() {
    const logoutUrl = new URL(buildLogoutUrl(authConfig));
    logoutUrl.searchParams.set("post_logout_redirect_uri", `${window.location.origin}${entryPath}`);
    clearTokens();
    window.location.assign(logoutUrl.toString());
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <section className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-5 py-6 sm:px-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <BrandMark />
          <div className="flex items-center gap-2">
            <LanguageSwitcher disabled={busy} />
            <ThemeToggle mode={theme.mode} onModeChange={theme.setMode} resolvedTheme={theme.resolvedTheme} />
          </div>
        </header>
        <section className="grid flex-1 content-center">
          <div className="grid gap-5 rounded-[1.5rem] border border-border bg-background/90 p-5 shadow-sm sm:p-7">
            <div className="flex items-center gap-3 border-b border-border pb-5">
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-primary text-primary-foreground">
                {step === "waiting" ? <Clock3 className="h-5 w-5" /> : <KeyRound className="h-5 w-5" />}
              </span>
              <div>
                <h1 className="text-2xl font-extrabold">{t("registration.lessonAccess.title")}</h1>
                <p className="text-sm font-semibold text-muted-foreground">
                  {t(step === "choose" && way === "guest" ? "registration.lessonAccess.guestSubtitle" : "registration.lessonAccess.subtitle")}
                </p>
              </div>
            </div>

            {activeAccount ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-muted/50 p-3 text-sm">
                <span>{t("registration.lessonAccess.activeAccount", { account: activeAccount })}</span>
                <Button disabled={busy} onClick={useAnotherAccount} type="button" variant="outline">
                  {t("registration.lessonAccess.notMe")}
                </Button>
              </div>
            ) : null}

            {step === "choose" && way !== "guest" && linkAccepted && emailOffered ? (
              <Status text={t("registration.lessonAccess.linkAccepted")} />
            ) : null}
            {step === "choose" && activeAccountMismatch ? (
              <Status text={t(emailOffered ? "registration.lessonAccess.accountMismatch" : "registration.lessonAccess.accountMismatchNoEmail")} />
            ) : null}

            {step === "starting" ? <Status icon={<Loader2 className="h-4 w-4 animate-spin" />} text={t("registration.lessonAccess.starting")} /> : null}
            {step === "waiting" ? <Status icon={<Clock3 className="h-4 w-4" />} text={t("registration.lessonAccess.waiting")} /> : null}
            {step === "waiting" && reconnecting ? <Status icon={<Loader2 className="h-4 w-4 animate-spin" />} text={t("registration.lessonAccess.reconnecting")} /> : null}
            {step === "denied" ? <Status text={t("registration.lessonAccess.denied")} /> : null}
            {step === "closed" ? <Status text={t("registration.lessonAccess.closed")} /> : null}
            {step === "expired" ? <Status text={t("registration.lessonAccess.expired")} /> : null}
            {step === "offline" ? (
              <>
                <Status text={t("registration.lessonAccess.offline")} />
                <Button onClick={retryStart} type="button">{t("registration.lessonAccess.tryAgain")}</Button>
              </>
            ) : null}
            {step === "error" ? <Status text={t("registration.lessonAccess.error")} /> : null}

            {step === "enter-code" ? (
              <form className="grid gap-4" onSubmit={submitTypedCode}>
                {codeRejected ? <Status text={t("registration.lessonAccess.codeRejected")} /> : null}
                <FormField label={t("registration.lessonAccess.lessonCodeLabel")}>
                  <input
                    autoCapitalize="characters"
                    autoComplete="off"
                    className={`${inputClass} font-mono uppercase tracking-[0.2em]`}
                    maxLength={16}
                    placeholder="XXXXX-XXXXX"
                    required
                    spellCheck={false}
                    value={typedCode}
                    onChange={(event) => setTypedCode(event.target.value)}
                  />
                </FormField>
                <p className="text-sm text-muted-foreground">{t("registration.lessonAccess.lessonCodeHint")}</p>
                <Button disabled={busy} type="submit">{t("registration.lessonAccess.lessonCodeSubmit")}</Button>
              </form>
            ) : null}

            {step === "choose" && way === "guest" ? (
              <form className="grid gap-4" onSubmit={submitGuest}>
                <FormField label={t("registration.lessonAccess.guestNameLabel")}>
                  <input className={inputClass} autoComplete="nickname" maxLength={60} required value={guestName} onChange={(event) => setGuestName(event.target.value)} />
                </FormField>
                <p className="text-sm text-muted-foreground">{t("registration.lessonAccess.guestPrivacy")}</p>
                <Button disabled={busy || !isValidGuestName(guestName)} type="submit"><UserRound className="h-4 w-4" />{t("registration.lessonAccess.guestSubmit")}</Button>
                {guestError ? <p className="text-sm font-semibold text-destructive" role="alert">{guestError}</p> : null}
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                  <p className="w-full text-sm text-muted-foreground">{t("registration.lessonAccess.haveAccount")}</p>
                  {emailOffered ? (
                    <Button disabled={busy} onClick={() => setWay("email")} type="button" variant="outline">
                      <Mail className="h-4 w-4" />{t("registration.lessonAccess.useEmail")}
                    </Button>
                  ) : null}
                  <Button disabled={busy} onClick={() => setWay("lobby")} type="button" variant="outline">
                    <Users className="h-4 w-4" />{t("registration.lessonAccess.noEmail")}
                  </Button>
                </div>
              </form>
            ) : null}

            {step === "choose" && way === "email" ? (
              <form className="grid gap-4" onSubmit={submitEmail}>
                <FormField label={t("registration.lessonAccess.emailLabel")}>
                  <input className={inputClass} autoComplete="email" required type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
                </FormField>
                {emailOffline ? <Problem text={t("registration.lessonAccess.offline")} /> : null}
                <Button disabled={busy} type="submit"><Mail className="h-4 w-4" />{t("registration.lessonAccess.sendCode")}</Button>
                <Button disabled={busy} onClick={() => setWay("lobby")} type="button" variant="outline">
                  <Users className="h-4 w-4" />{t("registration.lessonAccess.noEmail")}
                </Button>
                {guestOffered ? (
                  <Button disabled={busy} onClick={() => setWay("guest")} type="button" variant="outline">
                    <UserRound className="h-4 w-4" />{t("registration.lessonAccess.joinAsGuest")}
                  </Button>
                ) : null}
              </form>
            ) : null}

            {step === "choose" && way === "lobby" ? (
              <form className="grid gap-4" onSubmit={submitLobby}>
                <FormField label={t("registration.lessonAccess.lobbyLabel")}>
                  <input className={inputClass} maxLength={120} required value={displayLabel} onChange={(event) => setDisplayLabel(event.target.value)} />
                </FormField>
                <p className="text-sm text-muted-foreground">{t("registration.lessonAccess.lobbyPrivacy")}</p>
                <Button disabled={busy} type="submit">{t("registration.lessonAccess.askTeacher")}</Button>
                {emailOffered ? (
                  <Button disabled={busy} onClick={() => setWay("email")} type="button" variant="outline">{t("registration.lessonAccess.useEmail")}</Button>
                ) : guestOffered ? (
                  <Button disabled={busy} onClick={() => setWay("guest")} type="button" variant="outline">
                    <UserRound className="h-4 w-4" />{t("registration.lessonAccess.joinAsGuest")}
                  </Button>
                ) : null}
              </form>
            ) : null}

            {step === "email-code" ? (
              <form className="grid gap-4" onSubmit={submitCode}>
                <Status text={t("registration.lessonAccess.codeSent")} />
                <FormField label={t("registration.lessonAccess.codeLabel")}>
                  <input
                    aria-describedby={codeProblem ? "lesson-email-code-problem" : undefined}
                    aria-invalid={codeProblem === "invalid"}
                    autoComplete="one-time-code"
                    className={inputClass}
                    inputMode="numeric"
                    maxLength={12}
                    minLength={6}
                    required
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    ref={codeInputRef}
                  />
                </FormField>
                {codeProblem ? (
                  <Problem
                    id="lesson-email-code-problem"
                    text={t(codeProblem === "invalid" ? "registration.lessonAccess.emailCodeInvalid" : "registration.lessonAccess.offline")}
                  />
                ) : null}
                <label className="flex items-start gap-3 text-sm font-semibold">
                  <input checked={rememberMe} className="mt-1 h-4 w-4" onChange={(event) => setRememberMe(event.target.checked)} type="checkbox" />
                  <span>{t("registration.lessonAccess.rememberMe")}</span>
                </label>
                <p className="text-xs text-muted-foreground">{t("registration.lessonAccess.rememberHint")}</p>
                <Button disabled={busy} type="submit">{t("registration.lessonAccess.confirmCode")}</Button>
                <Button className="tabular-nums" disabled={busy || resendIn > 0} onClick={() => void sendEmailCode()} type="button" variant="outline">
                  <Mail className="h-4 w-4" />
                  {resendIn > 0
                    ? t("registration.lessonAccess.resendCodeIn", { seconds: resendIn })
                    : t("registration.lessonAccess.resendCode")}
                </Button>
              </form>
            ) : null}
          </div>
        </section>
      </section>
    </main>
  );
}

function acceptResult(result: LessonAccessAttempt, setStep: (step: LessonEntryStep) => void) {
  if ((result.status === "AUTHORIZATION_READY" || result.status === "AUTHENTICATED_READY") && result.authorizationUrl) {
    window.location.assign(result.authorizationUrl);
    return;
  }
  setStep(stepForStatus(result.status));
}

function tokenFromFragment(compact: boolean): string | null {
  if (!compact) return lessonTokenFromHash(window.location.hash);
  const alias = window.location.hash.replace(/^#/, "");
  return /^[A-Za-z0-9_-]{16}$/.test(alias) ? alias : null;
}

function clearFragment() {
  window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`);
}

function Problem({ id, text }: { id?: string; text: string }) {
  return <p className="text-sm font-semibold text-red-700 dark:text-red-300" id={id} role="alert">{text}</p>;
}

function Status({ icon, text }: { icon?: ReactNode; text: string }) {
  return <div aria-live="polite" className="flex items-center gap-2 rounded-2xl border border-border bg-muted/60 p-4 text-sm font-bold text-muted-foreground">{icon}{text}</div>;
}

const inputClass = "h-11 rounded-xl border border-input bg-background px-3 text-sm text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";
