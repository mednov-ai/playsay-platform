import { publicSiteUrl } from "@playsay/shared-ui";
import { AlertCircle, CheckCircle2, KeyRound, Loader2, Mail, UserPlus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { startLogin } from "../../../shared/api/playsay";
import {
  confirmRegistrationRequest,
  forgotPasswordRequest,
  isRegistrationContractError,
  isRegistrationRateLimitError,
  isRegistrationUnavailableError,
  PasswordResetRejectedError,
  resendRegistrationRequest,
  resetPasswordRequest,
  startRegistrationRequest,
} from "../../../shared/api/registration";
import { useAppTranslation } from "../../../shared/i18n";
import { LanguageSwitcher } from "../../../shared/i18n/ui/LanguageSwitcher";
import { BrandMark } from "../../../shared/ui/BrandMark";
import { Button } from "../../../components/ui/button";
import { ThemeToggle } from "../../../shared/theme/ThemeToggle";
import { useAppTheme } from "../../../app/AppProviders";
import type { RegistrationRoute } from "../../../app/routes";
import { checkPassword, passwordIssueFromReason, type PasswordCheck, type PasswordIssue } from "../model/passwordPolicy";
import {
  validateStartRegistration,
  type RegistrationField,
  type RegistrationValidationError,
} from "../model/registrationValidation";

type ResetOutcome = "changed" | "alreadyChanged";
type StartFormStatus = "idle" | "validating" | "submitting" | "succeeded" | "failed";

const initialTouchedFields: Record<RegistrationField, boolean> = {
  email: false,
  password: false,
  passwordConfirm: false,
};

export function RegistrationPage({ route }: { route: RegistrationRoute }) {
  const { i18n, t } = useAppTranslation();
  const theme = useAppTheme();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialReturnTo = params.get("returnTo") ?? "";
  const [email, setEmail] = useState(params.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [resetCode, setResetCode] = useState(params.get("code") ?? "");
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
  const [resetOutcome, setResetOutcome] = useState<ResetOutcome | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [rateLimitDialogOpen, setRateLimitDialogOpen] = useState(false);
  const [startSuccessHref, setStartSuccessHref] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmedContinueUrl, setConfirmedContinueUrl] = useState<string | null>(null);
  const [startSubmitted, setStartSubmitted] = useState(false);
  const [startStatus, setStartStatus] = useState<StartFormStatus>("idle");
  const [startTouched, setStartTouched] = useState(initialTouchedFields);
  const startRequestInFlight = useRef(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const passwordConfirmInputRef = useRef<HTMLInputElement>(null);
  const startValidation = useMemo(
    () => validateStartRegistration(email, password, passwordConfirm, displayName),
    [displayName, email, password, passwordConfirm],
  );
  const startPasswordCheck = startValidation.passwordCheck;
  const resetPasswordCheck = useMemo(
    () => checkPassword(newPassword, email),
    [email, newPassword],
  );

  useEffect(() => {
    if (route.kind !== "confirm") {
      return;
    }
    const token = params.get("token") ?? "";
    if (!token) {
      setMessage(t("registration.messages.missingToken"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setMessage(null);
    void confirmRegistrationRequest({ token })
      .then((result) => {
        if (cancelled) {
          return;
        }
        setConfirmedContinueUrl(result.continueUrl ?? null);
        setMessage(t("registration.messages.confirmed"));
      })
      .catch(() => {
        if (!cancelled) {
          setMessage(t("registration.messages.confirmFailed"));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [params, route.kind, t]);

  async function submitStart() {
    if (startRequestInFlight.current) {
      return;
    }
    setStartSubmitted(true);
    setStartStatus("validating");
    setMessage(null);
    if (!startValidation.isValid) {
      setStartStatus("failed");
      focusStartField(startValidation.firstInvalidField);
      return;
    }
    startRequestInFlight.current = true;
    setStartStatus("submitting");
    setLoading(true);
    try {
      await startRegistrationRequest({
        displayName: displayName.trim() || undefined,
        email: email.trim(),
        locale: i18n.language,
        password,
        returnTo: initialReturnTo || undefined,
      });
      const next = new URL("/register/check-email", window.location.origin);
      next.searchParams.set("email", email.trim());
      if (initialReturnTo) {
        next.searchParams.set("returnTo", initialReturnTo);
      }
      setStartSuccessHref(next.pathname + next.search);
      setStartStatus("succeeded");
    } catch (caught) {
      setStartStatus("failed");
      if (isRegistrationRateLimitError(caught)) {
        setRateLimitDialogOpen(true);
      } else if (isRegistrationContractError(caught)) {
        setMessage(t("registration.messages.contractRejected"));
      } else if (isRegistrationUnavailableError(caught)) {
        setMessage(t("registration.messages.unavailable"));
      } else {
        setMessage(t("registration.messages.startFailed"));
      }
    } finally {
      startRequestInFlight.current = false;
      setLoading(false);
    }
  }

  function markStartFieldTouched(field: RegistrationField) {
    setStartTouched((current) => current[field] ? current : { ...current, [field]: true });
  }

  function focusStartField(field: RegistrationField | null) {
    const input = field === "email"
      ? emailInputRef.current
      : field === "password"
        ? passwordInputRef.current
        : field === "passwordConfirm"
          ? passwordConfirmInputRef.current
          : null;
    input?.focus();
  }

  function visibleStartError(field: RegistrationField): RegistrationValidationError | null {
    if (!startSubmitted && !startTouched[field]) {
      return null;
    }
    return startValidation.fieldErrors[field] ?? null;
  }

  function startErrorMessage(field: RegistrationField): string | null {
    const error = visibleStartError(field);
    return error ? t(`registration.validation.${error}`) : null;
  }

  async function submitForgotPassword() {
    setLoading(true);
    setMessage(null);
    try {
      await forgotPasswordRequest({
        email: email.trim(),
        locale: i18n.language,
        returnTo: initialReturnTo || undefined,
      });
      const next = new URL("/reset-password", window.location.origin);
      next.searchParams.set("email", email.trim());
      if (initialReturnTo) {
        next.searchParams.set("returnTo", initialReturnTo);
      }
      setMessage(t("registration.messages.resetCodeSent"));
      window.history.pushState({}, document.title, next.pathname + next.search);
    } catch (caught) {
      handleRegistrationError(caught, t("registration.messages.resetStartFailed"));
    } finally {
      setLoading(false);
    }
  }

  async function submitResetPassword() {
    if (!resetPasswordCheck.isValid || newPassword !== newPasswordConfirm) {
      setMessage(t("registration.messages.passwordInvalid"));
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      await resetPasswordRequest({
        code: resetCode.trim(),
        email: email.trim(),
        newPassword,
      });
      setResetCode("");
      setNewPassword("");
      setNewPasswordConfirm("");
      setResetOutcome("changed");
    } catch (caught) {
      if (caught instanceof PasswordResetRejectedError && caught.errorCode === "RESET_CODE_USED") {
        setResetOutcome("alreadyChanged");
        return;
      }
      handleRegistrationError(caught, resetFailureMessage(caught));
    } finally {
      setLoading(false);
    }
  }

  function resetFailureMessage(caught: unknown): string {
    if (caught instanceof PasswordResetRejectedError && caught.errorCode === "RESET_CODE_INVALID") {
      return t("registration.messages.resetCodeInvalid");
    }
    if (caught instanceof PasswordResetRejectedError && caught.errorCode === "PASSWORD_POLICY") {
      const rules = caught.violations
        .map(passwordIssueFromReason)
        .flatMap((issue) => issue ? [t(`registration.password.${issue}`)] : []);
      if (rules.length > 0) return `${t("registration.messages.resetPasswordPolicy")} ${rules.join("; ")}`;
    }
    return t("registration.messages.resetFailed");
  }

  // Signing in from here must not lead back to the form the person has just finished with.
  function signIn() {
    void startLogin(undefined, {
      loginHint: email.trim() || undefined,
      returnPath: sameOriginPath(initialReturnTo),
    });
  }

  async function resend() {
    setLoading(true);
    setMessage(null);
    try {
      await resendRegistrationRequest({
        email: email.trim(),
        locale: i18n.language,
        returnTo: initialReturnTo || undefined,
      });
      setMessage(t("registration.messages.resent"));
    } catch (caught) {
      handleRegistrationError(caught, t("registration.messages.resendFailed"));
    } finally {
      setLoading(false);
    }
  }

  function handleRegistrationError(caught: unknown, fallbackMessage: string) {
    if (isRegistrationRateLimitError(caught)) {
      setRateLimitDialogOpen(true);
      return;
    }
    setMessage(fallbackMessage);
  }

  const newCodeParams = new URLSearchParams({
    ...(email.trim() ? { email: email.trim() } : {}),
    ...(initialReturnTo ? { returnTo: initialReturnTo } : {}),
  }).toString();
  const newCodeHref = `/forgot-password${newCodeParams ? `?${newCodeParams}` : ""}`;
  const resetFinished = route.kind === "reset-password" && resetOutcome != null;

  return (
    <main className="min-h-screen bg-background text-foreground">
      <section className="mx-auto flex min-h-screen w-full max-w-4xl flex-col gap-6 px-5 py-6 sm:px-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <BrandMark />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <LanguageSwitcher disabled={loading} />
            <ThemeToggle mode={theme.mode} onModeChange={theme.setMode} resolvedTheme={theme.resolvedTheme} />
            <Button onClick={signIn} type="button" variant="outline">
              {t("auth.login")}
            </Button>
          </div>
        </header>

        <section className="grid flex-1 content-center gap-5">
          <div className="rounded-[1.5rem] border border-border bg-background/85 p-5 shadow-sm sm:p-7">
            <div className="flex items-center gap-3 border-b border-border pb-5">
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-primary text-primary-foreground">
                {route.kind === "confirm" || resetFinished ? (
                  <CheckCircle2 className="h-5 w-5" />
                ) : route.kind === "check-email" || route.kind === "forgot-password" ? (
                  <Mail className="h-5 w-5" />
                ) : route.kind === "reset-password" ? (
                  <KeyRound className="h-5 w-5" />
                ) : (
                  <UserPlus className="h-5 w-5" />
                )}
              </span>
              <div>
                <h1 className="text-2xl font-extrabold">
                  {t(resetFinished ? "registration.resetDone.title" : `registration.${route.kind}.title`)}
                </h1>
                {resetFinished ? null : (
                  <p className="text-sm font-semibold text-muted-foreground">{t(`registration.${route.kind}.subtitle`)}</p>
                )}
              </div>
            </div>

            {route.kind === "start" ? (
              <form
                aria-busy={startStatus === "submitting"}
                className="grid gap-4 pt-5"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitStart();
                }}
              >
                <div className="grid gap-1 text-sm font-bold">
                  <label htmlFor="registration-email">{t("registration.form.email")}</label>
                  <input
                    aria-describedby={startErrorMessage("email") ? "registration-email-error" : undefined}
                    aria-invalid={Boolean(startErrorMessage("email"))}
                    className="playsay-input"
                    disabled={loading}
                    id="registration-email"
                    maxLength={320}
                    onBlur={() => markStartFieldTouched("email")}
                    onChange={(event) => setEmail(event.target.value)}
                    ref={emailInputRef}
                    required
                    type="email"
                    value={email}
                  />
                  <RegistrationFieldError id="registration-email-error" message={startErrorMessage("email")} />
                </div>
                <div className="grid gap-1 text-sm font-bold">
                  <label htmlFor="registration-password">{t("registration.form.password")}</label>
                  <input
                    aria-describedby={startErrorMessage("password") ? "registration-password-error registration-password-hints" : "registration-password-hints"}
                    aria-invalid={Boolean(startErrorMessage("password"))}
                    className="playsay-input"
                    disabled={loading}
                    id="registration-password"
                    minLength={8}
                    maxLength={128}
                    onBlur={() => markStartFieldTouched("password")}
                    onChange={(event) => setPassword(event.target.value)}
                    ref={passwordInputRef}
                    required
                    type="password"
                    value={password}
                  />
                  <RegistrationFieldError id="registration-password-error" message={startErrorMessage("password")} />
                </div>
                <div className="grid gap-1 text-sm font-bold">
                  <label htmlFor="registration-password-confirm">{t("registration.form.confirmPassword")}</label>
                  <input
                    aria-describedby={startErrorMessage("passwordConfirm") ? "registration-password-confirm-error registration-password-hints" : "registration-password-hints"}
                    aria-invalid={Boolean(startErrorMessage("passwordConfirm"))}
                    className="playsay-input"
                    disabled={loading}
                    id="registration-password-confirm"
                    minLength={8}
                    maxLength={128}
                    onBlur={() => markStartFieldTouched("passwordConfirm")}
                    onChange={(event) => setPasswordConfirm(event.target.value)}
                    ref={passwordConfirmInputRef}
                    required
                    type="password"
                    value={passwordConfirm}
                  />
                  <RegistrationFieldError id="registration-password-confirm-error" message={startErrorMessage("passwordConfirm")} />
                </div>
                <PasswordHints check={startPasswordCheck} confirmValue={passwordConfirm} id="registration-password-hints" passwordValue={password} t={t} />
                <label className="grid gap-1 text-sm font-bold">
                  <span>{t("registration.form.displayName")}</span>
                  <input className="playsay-input" disabled={loading} maxLength={120} onChange={(event) => setDisplayName(event.target.value)} type="text" value={displayName} />
                </label>
                {startSubmitted && !startValidation.isValid ? (
                  <RegistrationValidationSummary
                    errors={startValidation.fieldErrors}
                    messageForError={(error) => t(`registration.validation.${error}`)}
                    onFocusField={focusStartField}
                    title={t("registration.validation.summary")}
                  />
                ) : null}
                {message ? <RegistrationMessage message={message} /> : null}
                <Button disabled={loading} type="submit">
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                  {t(loading ? "registration.actions.creating" : "registration.actions.create")}
                </Button>
                <a className="text-sm font-extrabold text-primary" href={`/forgot-password${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ""}`}>
                  {t("registration.actions.forgotPassword")}
                </a>
              </form>
            ) : null}

            {route.kind === "check-email" ? (
              <div className="grid gap-4 pt-5">
                <RegistrationMessage message={message ?? t("registration.messages.checkEmail", { email })} />
                <div className="flex flex-wrap gap-2">
                  <Button disabled={loading || !email} onClick={() => void resend()} type="button">
                    {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                    {t("registration.actions.resend")}
                  </Button>
                  <Button onClick={signIn} type="button" variant="outline">
                    {t("auth.login")}
                  </Button>
                </div>
              </div>
            ) : null}

            {route.kind === "confirm" ? (
              <div className="grid gap-4 pt-5">
                <RegistrationMessage message={message ?? t("registration.messages.confirming")} />
                <RegistrationConfirmActions
                  continueLabel={t("registration.actions.openTrainer")}
                  continueUrl={confirmedContinueUrl}
                  loading={loading}
                  onSignIn={signIn}
                  signInLabel={confirmedContinueUrl ? t("registration.actions.signInOnline") : t("registration.actions.signIn")}
                />
              </div>
            ) : null}

            {route.kind === "forgot-password" ? (
              <form
                className="grid gap-4 pt-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!event.currentTarget.checkValidity()) {
                    event.currentTarget.reportValidity();
                    return;
                  }
                  void submitForgotPassword();
                }}
              >
                <div className="grid gap-1 text-sm font-bold">
                  <label htmlFor="password-recovery-email">{t("registration.form.email")}</label>
                  <input
                    aria-describedby="password-recovery-email-hint"
                    className="playsay-input"
                    disabled={loading}
                    id="password-recovery-email"
                    maxLength={320}
                    onChange={(event) => setEmail(event.target.value)}
                    required
                    type="email"
                    value={email}
                  />
                  <p className="text-xs font-semibold text-muted-foreground" id="password-recovery-email-hint">
                    {t("registration.form.fullProfileEmailHint")}
                  </p>
                </div>
                {message ? <RegistrationMessage message={message} /> : null}
                <Button disabled={loading || !email.trim()} type="submit">
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                  {t("registration.actions.sendResetCode")}
                </Button>
                <a className="text-sm font-extrabold text-primary" href="/register">
                  {t("registration.actions.backToRegister")}
                </a>
              </form>
            ) : null}

            {resetFinished ? (
              <div className="grid gap-4 pt-5">
                <p className="text-sm font-semibold text-muted-foreground" role="status">
                  {t(`registration.resetDone.${resetOutcome}`)}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <Button autoFocus onClick={signIn} type="button">
                    <KeyRound className="h-4 w-4" />
                    {t("registration.actions.signIn")}
                  </Button>
                  {resetOutcome === "alreadyChanged" ? (
                    <a className="text-sm font-extrabold text-primary" href={newCodeHref}>
                      {t("registration.actions.requestNewCode")}
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}

            {route.kind === "reset-password" && !resetFinished ? (
              <form
                className="grid gap-4 pt-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitResetPassword();
                }}
              >
                <div className="grid gap-1 text-sm font-bold">
                  <label htmlFor="password-recovery-email">{t("registration.form.email")}</label>
                  <input
                    aria-describedby="password-recovery-email-hint"
                    className="playsay-input"
                    disabled={loading}
                    id="password-recovery-email"
                    maxLength={320}
                    onChange={(event) => setEmail(event.target.value)}
                    required
                    type="email"
                    value={email}
                  />
                  <p className="text-xs font-semibold text-muted-foreground" id="password-recovery-email-hint">
                    {t("registration.form.fullProfileEmailHint")}
                  </p>
                </div>
                <label className="grid gap-1 text-sm font-bold">
                  <span>{t("registration.form.code")}</span>
                  <input className="playsay-input" disabled={loading} inputMode="numeric" maxLength={12} minLength={6} onChange={(event) => setResetCode(event.target.value)} required type="text" value={resetCode} />
                </label>
                <label className="grid gap-1 text-sm font-bold">
                  <span>{t("registration.form.newPassword")}</span>
                  <input className="playsay-input" disabled={loading} minLength={8} maxLength={128} onChange={(event) => setNewPassword(event.target.value)} required type="password" value={newPassword} />
                </label>
                <label className="grid gap-1 text-sm font-bold">
                  <span>{t("registration.form.confirmPassword")}</span>
                  <input className="playsay-input" disabled={loading} minLength={8} maxLength={128} onChange={(event) => setNewPasswordConfirm(event.target.value)} required type="password" value={newPasswordConfirm} />
                </label>
                <PasswordHints check={resetPasswordCheck} confirmValue={newPasswordConfirm} passwordValue={newPassword} t={t} />
                {message ? <RegistrationMessage message={message} /> : null}
                <div className="flex flex-wrap gap-2">
                  <Button disabled={loading || !resetCode.trim() || !resetPasswordCheck.isValid || newPassword !== newPasswordConfirm} type="submit">
                    {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                    {t("registration.actions.resetPassword")}
                  </Button>
                  <Button onClick={signIn} type="button" variant="outline">
                    {t("auth.login")}
                  </Button>
                </div>
                <a className="text-sm font-extrabold text-primary" href={newCodeHref}>
                  {t("registration.actions.requestNewCode")}
                </a>
              </form>
            ) : null}

            <a className="mt-5 inline-flex text-sm font-extrabold text-primary" href={publicSiteUrl}>
              {t("welcome.returnToSite")}
            </a>
          </div>
        </section>
      </section>
      <RegistrationRateLimitDialog
        body={t("registration.rateLimit.body")}
        closeLabel={t("common.actions.close")}
        onClose={() => setRateLimitDialogOpen(false)}
        open={rateLimitDialogOpen}
        title={t("registration.rateLimit.title")}
      />
      <RegistrationStartSuccessDialog
        body={t("registration.startSuccess.body", { email: email.trim() })}
        checkEmailHref={startSuccessHref ?? "/register/check-email"}
        closeLabel={t("common.actions.close")}
        continueLabel={t("registration.actions.checkEmailPage")}
        onClose={() => setStartSuccessHref(null)}
        open={startSuccessHref != null}
        returnToSiteHref={publicSiteUrl}
        returnToSiteLabel={t("welcome.returnToSite")}
        title={t("registration.startSuccess.title")}
      />
    </main>
  );
}

export function RegistrationStartSuccessDialog({
  body,
  checkEmailHref,
  closeLabel,
  continueLabel,
  onClose,
  open,
  returnToSiteHref,
  returnToSiteLabel,
  title,
}: {
  body: string;
  checkEmailHref: string;
  closeLabel: string;
  continueLabel: string;
  onClose: () => void;
  open: boolean;
  returnToSiteHref: string;
  returnToSiteLabel: string;
  title: string;
}) {
  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-foreground/35 px-4 py-6">
      <div
        aria-labelledby="registration-start-success-title"
        aria-modal="true"
        className="grid w-full max-w-md gap-4 rounded-[1.5rem] border border-border bg-background p-5 text-foreground shadow-xl"
        role="dialog"
      >
        <div className="grid gap-2">
          <h2 className="text-xl font-extrabold" id="registration-start-success-title">
            {title}
          </h2>
          <p className="text-sm font-semibold leading-6 text-muted-foreground">{body}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <a className="inline-flex h-10 items-center justify-center px-2 text-sm font-extrabold text-primary" href={returnToSiteHref}>
            {returnToSiteLabel}
          </a>
          <Button onClick={onClose} type="button" variant="outline">
            {closeLabel}
          </Button>
          <Button asChild>
            <a href={checkEmailHref}>{continueLabel}</a>
          </Button>
        </div>
      </div>
    </div>
  );
}

export function RegistrationConfirmActions({
  continueLabel,
  continueUrl,
  loading,
  onSignIn,
  signInLabel,
}: {
  continueLabel: string;
  continueUrl: string | null;
  loading: boolean;
  onSignIn: () => void;
  signInLabel: string;
}) {
  if (continueUrl) {
    return (
      <div className="flex flex-wrap gap-2">
        <Button asChild disabled={loading}>
          <a href={continueUrl}>
            <CheckCircle2 className="h-4 w-4" />
            {continueLabel}
          </a>
        </Button>
        <Button disabled={loading} onClick={onSignIn} type="button" variant="outline">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
          {signInLabel}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button disabled={loading} onClick={onSignIn} type="button">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
        {signInLabel}
      </Button>
    </div>
  );
}

export function RegistrationRateLimitDialog({
  body,
  closeLabel,
  onClose,
  open,
  title,
}: {
  body: string;
  closeLabel: string;
  onClose: () => void;
  open: boolean;
  title: string;
}) {
  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-foreground/35 px-4 py-6">
      <div
        aria-labelledby="registration-rate-limit-title"
        aria-modal="true"
        className="grid w-full max-w-md gap-4 rounded-[1.5rem] border border-border bg-background p-5 text-foreground shadow-xl"
        role="dialog"
      >
        <div className="grid gap-2">
          <h2 className="text-xl font-extrabold" id="registration-rate-limit-title">
            {title}
          </h2>
          <p className="text-sm font-semibold leading-6 text-muted-foreground">{body}</p>
        </div>
        <div className="flex justify-end">
          <Button onClick={onClose} type="button">
            {closeLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A return destination inside this site; anything else falls back to the start page. */
function sameOriginPath(value: string): string {
  try {
    const url = new URL(value, window.location.origin);
    return value && url.origin === window.location.origin ? `${url.pathname}${url.search}${url.hash}` : "/";
  } catch {
    return "/";
  }
}

function RegistrationMessage({ message }: { message: string }) {
  return (
    <div className="rounded-2xl border border-border bg-muted/70 p-3 text-sm font-semibold text-muted-foreground" role="status">
      {message}
    </div>
  );
}

export function PasswordHints({
  check,
  confirmValue,
  id,
  passwordValue,
  t,
}: {
  check: PasswordCheck;
  confirmValue: string;
  id?: string;
  passwordValue: string;
  t: (key: string) => string;
}) {
  const issues: PasswordIssue[] = ["tooShort", "needsVariety", "tooCommon", "containsEmail", "containsName", "tooLong"];
  const passwordsMatch = Boolean(passwordValue) && Boolean(confirmValue) && passwordValue === confirmValue;

  return (
    <div className="grid gap-2 rounded-2xl border border-border bg-muted/60 p-3" id={id}>
      <div className="flex gap-1" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <span
            className={index < check.score ? "h-1.5 flex-1 rounded-full bg-primary" : "h-1.5 flex-1 rounded-full bg-border"}
            key={index}
          />
        ))}
      </div>
      <ul className="grid gap-1 text-xs font-semibold text-muted-foreground">
        {issues.map((issue) => {
          const satisfied = !check.issues.includes(issue);
          return (
            <PasswordHintItem
              key={issue}
              label={t(`registration.password.${issue}`)}
              satisfied={satisfied}
              statusLabel={t(`registration.password.${satisfied ? "satisfied" : "notSatisfied"}`)}
            />
          );
        })}
        <PasswordHintItem
          label={t("registration.password.match")}
          satisfied={passwordsMatch}
          statusLabel={t(`registration.password.${passwordsMatch ? "satisfied" : "notSatisfied"}`)}
        />
      </ul>
    </div>
  );
}

function PasswordHintItem({ label, satisfied, statusLabel }: { label: string; satisfied: boolean; statusLabel: string }) {
  return (
    <li className={`flex items-start gap-2 ${satisfied ? "text-primary" : ""}`} data-status={satisfied ? "satisfied" : "not-satisfied"}>
      {satisfied ? (
        <CheckCircle2 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      ) : (
        <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      )}
      <span>{label}</span>
      <span className="ml-auto shrink-0 pl-2">{statusLabel}</span>
    </li>
  );
}

function RegistrationFieldError({ id, message }: { id: string; message: string | null }) {
  return message ? <span className="text-xs font-semibold text-destructive" id={id}>{message}</span> : null;
}

function RegistrationValidationSummary({
  errors,
  messageForError,
  onFocusField,
  title,
}: {
  errors: Partial<Record<RegistrationField, RegistrationValidationError>>;
  messageForError: (error: RegistrationValidationError) => string;
  onFocusField: (field: RegistrationField) => void;
  title: string;
}) {
  return (
    <div className="grid gap-2 rounded-2xl border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
      <strong>{title}</strong>
      <ul className="grid gap-1">
        {(Object.entries(errors) as [RegistrationField, RegistrationValidationError][]).map(([field, error]) => (
          <li key={field}>
            <a
              className="font-semibold text-destructive underline underline-offset-2"
              href={`#registration-${field === "passwordConfirm" ? "password-confirm" : field}`}
              onClick={(event) => {
                event.preventDefault();
                onFocusField(field);
              }}
            >
              {messageForError(error)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
