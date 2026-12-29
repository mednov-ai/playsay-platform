// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://online.honeyschool.ru/l#abcdefghijklmnop" }

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/errors";
import { LessonAccessPage } from "./LessonAccessPage";

const apiMocks = vi.hoisted(() => ({
  startCompactLessonAccess: vi.fn(),
  startLessonAccess: vi.fn(),
  startLessonCodeAccess: vi.fn(),
  resumeRememberedLessonAccess: vi.fn(),
  requestLessonEmailCode: vi.fn(),
  verifyLessonEmailCode: vi.fn(),
  requestLessonLobby: vi.fn(),
  requestLessonGuest: vi.fn(),
  getLessonAccessStatus: vi.fn(),
  tokens: null as { accessToken: string; idToken: string } | null,
}));

vi.mock("../../../shared/api/lessonAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/lessonAccess")>()),
  startCompactLessonAccess: apiMocks.startCompactLessonAccess,
  startLessonAccess: apiMocks.startLessonAccess,
  startLessonCodeAccess: apiMocks.startLessonCodeAccess,
  resumeRememberedLessonAccess: apiMocks.resumeRememberedLessonAccess,
  requestLessonEmailCode: apiMocks.requestLessonEmailCode,
  verifyLessonEmailCode: apiMocks.verifyLessonEmailCode,
  requestLessonLobby: apiMocks.requestLessonLobby,
  requestLessonGuest: apiMocks.requestLessonGuest,
  getLessonAccessStatus: apiMocks.getLessonAccessStatus,
}));
vi.mock("../../../shared/auth/oidc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/auth/oidc")>()),
  readTokens: () => apiMocks.tokens,
  startSilentLogin: vi.fn(),
}));
vi.mock("../../../app/AppProviders", () => ({
  useAppTheme: () => ({ mode: "system", resolvedTheme: "light", setMode: vi.fn() }),
}));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ i18n: { language: "ru" }, t: (key: string) => key }),
}));
vi.mock("../../../shared/i18n/ui/LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));
vi.mock("../../../shared/theme/ThemeToggle", () => ({ ThemeToggle: () => null }));

describe("LessonAccessPage compact entry", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/l#abcdefghijklmnop");
    window.sessionStorage.clear();
    window.sessionStorage.setItem("honey.lesson-access.silent:compact", "done");
    apiMocks.startCompactLessonAccess.mockResolvedValue({
      attemptId: "attempt-1",
      attemptSecret: "browser-secret",
      lessonId: "lesson-1",
      status: "CONFIRMATION_REQUIRED",
    });
    apiMocks.requestLessonEmailCode.mockResolvedValue({ status: "CODE_SENT_IF_ELIGIBLE" });
    apiMocks.requestLessonLobby.mockResolvedValue({ status: "WAITING_FOR_TEACHER" });
  });

  afterEach(() => {
    cleanup();
    apiMocks.tokens = null;
    vi.clearAllMocks();
  });

  it("resolves a typed-link code on first load even though the parent never re-renders", async () => {
    window.history.replaceState({}, "", "/l/7K3QD-9XM2P");
    apiMocks.startLessonCodeAccess.mockResolvedValue({
      attemptId: "attempt-1",
      attemptSecret: "browser-secret",
      lessonId: "lesson-1",
      status: "CONFIRMATION_REQUIRED",
      guestAccess: { enabled: true, autoAdmit: true, maxGuests: 1 },
    });
    // The App router subscribes to history in its own effect, which React runs after this child's
    // effect, so the page must not wait for a new route after hiding the code.
    render(<LessonAccessPage code="7K3QD-9XM2P" />);

    expect(window.location.pathname).toBe("/l");
    await waitFor(() => expect(apiMocks.startLessonCodeAccess).toHaveBeenCalledWith("7K3QD-9XM2P"));
    expect(apiMocks.startLessonCodeAccess).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByLabelText("registration.lessonAccess.guestNameLabel")).toBeInTheDocument());
  });

  it("captures and clears the alias fragment before resolving without a lesson id in the URL", async () => {
    render(<LessonAccessPage />);

    expect(window.location.hash).toBe("");
    await waitFor(() => expect(apiMocks.startCompactLessonAccess).toHaveBeenCalledWith("abcdefghijklmnop"));
    expect(apiMocks.startLessonAccess).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("honey.lesson-access.alias")).toBe("abcdefghijklmnop");
  });

  it("replaces the pending alias and restarts resolution when a new fragment arrives", async () => {
    render(<LessonAccessPage />);
    await waitFor(() => expect(apiMocks.startCompactLessonAccess).toHaveBeenCalledWith("abcdefghijklmnop"));
    await waitFor(() => expect(document.body.textContent).toContain("registration.lessonAccess.emailLabel"));

    act(() => {
      window.location.hash = "qrstuvwxyzABCDEF";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    await waitFor(() => expect(apiMocks.startCompactLessonAccess).toHaveBeenCalledWith("qrstuvwxyzABCDEF"));
    expect(window.location.hash).toBe("");
    expect(window.sessionStorage.getItem("honey.lesson-access.alias")).toBe("qrstuvwxyzABCDEF");
  });

  it("shows that the shared link is accepted while requiring email or teacher proof", async () => {
    render(<LessonAccessPage />);

    expect(await screen.findByText("registration.lessonAccess.linkAccepted")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("button", { name: "registration.lessonAccess.sendCode" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "registration.lessonAccess.noEmail" })).toBeEnabled();
    expect(apiMocks.resumeRememberedLessonAccess).not.toHaveBeenCalled();
  });

  it("keeps automatic entry for a matching authenticated session", async () => {
    apiMocks.tokens = activeTokens("assigned@example.test");
    apiMocks.resumeRememberedLessonAccess.mockResolvedValue({
      attemptId: "attempt-1",
      lessonId: "lesson-1",
      status: "AUTHENTICATED_READY",
    });

    render(<LessonAccessPage />);

    await waitFor(() => expect(apiMocks.resumeRememberedLessonAccess).toHaveBeenCalledWith(
      "lesson-1",
      "attempt-1",
      "browser-secret",
    ));
    expect(screen.queryByText("registration.lessonAccess.accountMismatch")).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem("honey.lesson-access.alias")).toBeNull();
  });

  it("surfaces an active-account mismatch without hiding alternative confirmation actions", async () => {
    apiMocks.tokens = activeTokens("different@example.test");
    apiMocks.resumeRememberedLessonAccess.mockRejectedValue(new Error("HTTP 404"));

    render(<LessonAccessPage />);

    expect(await screen.findByText("registration.lessonAccess.accountMismatch")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("button", { name: "registration.lessonAccess.notMe" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "registration.lessonAccess.sendCode" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "registration.lessonAccess.noEmail" })).toBeEnabled();
    expect(document.body.textContent).not.toContain("assigned@example.test");
  });

  it("keeps verified-email and teacher-Lobby confirmation usable", async () => {
    render(<LessonAccessPage />);
    await screen.findByText("registration.lessonAccess.linkAccepted");

    fireEvent.change(screen.getByLabelText("registration.lessonAccess.emailLabel"), {
      target: { value: "learner@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.sendCode" }));
    await waitFor(() => expect(apiMocks.requestLessonEmailCode).toHaveBeenCalledTimes(1));

    cleanup();
    window.history.replaceState({}, "", "/l#abcdefghijklmnop");
    window.sessionStorage.clear();
    window.sessionStorage.setItem("honey.lesson-access.silent:compact", "done");
    render(<LessonAccessPage />);
    await screen.findByText("registration.lessonAccess.linkAccepted");
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.noEmail" }));
    fireEvent.change(screen.getByLabelText("registration.lessonAccess.lobbyLabel"), {
      target: { value: "Learner" },
    });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.askTeacher" }));
    await waitFor(() => expect(apiMocks.requestLessonLobby).toHaveBeenCalledTimes(1));
  });
});

describe("LessonAccessPage guest entry", () => {
  const started = { attemptId: "attempt-1", attemptSecret: "browser-secret", lessonId: "lesson-1", status: "CONFIRMATION_REQUIRED", guestAccess: true };

  beforeEach(() => {
    window.history.replaceState({}, "", "/l/7K3QD-9XM2P");
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.sessionStorage.setItem("honey.lesson-access.silent:compact", "done");
    apiMocks.startLessonCodeAccess.mockResolvedValue(started);
    apiMocks.requestLessonGuest.mockResolvedValue({ attemptId: "attempt-1", status: "WAITING_FOR_TEACHER" });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    apiMocks.tokens = null;
    vi.resetAllMocks();
  });

  async function flush(ms = 0) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  }

  async function askToJoin() {
    vi.useFakeTimers();
    render(<LessonAccessPage code="7K3QD-9XM2P" />);
    await flush();
    fireEvent.change(screen.getByLabelText("registration.lessonAccess.guestNameLabel"), { target: { value: " Маша " } });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.guestSubmit" }));
    await flush();
  }

  it("asks only for a name first and keeps the account ways in as secondary actions", async () => {
    render(<LessonAccessPage code="7K3QD-9XM2P" />);

    expect(await screen.findByLabelText("registration.lessonAccess.guestNameLabel")).toBeInTheDocument();
    expect(screen.queryByLabelText("registration.lessonAccess.emailLabel")).not.toBeInTheDocument();
    expect(screen.queryByText("registration.lessonAccess.linkAccepted")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.useEmail" }));
    expect(screen.getByLabelText("registration.lessonAccess.emailLabel")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.joinAsGuest" }));
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.noEmail" }));
    expect(screen.getByLabelText("registration.lessonAccess.lobbyLabel")).toBeInTheDocument();
  });

  it("does not offer guest entry when the teacher closed it", async () => {
    apiMocks.startLessonCodeAccess.mockResolvedValue({ ...started, guestAccess: false });
    render(<LessonAccessPage code="7K3QD-9XM2P" />);

    expect(await screen.findByLabelText("registration.lessonAccess.emailLabel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "registration.lessonAccess.joinAsGuest" })).not.toBeInTheDocument();
  });

  it("starts with the account ways in for a browser with an active session", async () => {
    apiMocks.tokens = activeTokens("different@example.test");
    apiMocks.resumeRememberedLessonAccess.mockRejectedValue(new ApiError(404, "LESSON_ATTEMPT_INVALID", "unknown"));
    render(<LessonAccessPage code="7K3QD-9XM2P" />);

    expect(await screen.findByLabelText("registration.lessonAccess.emailLabel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "registration.lessonAccess.joinAsGuest" })).toBeEnabled();
  });

  it("says that the lesson is closed instead of blaming the code", async () => {
    apiMocks.startLessonCodeAccess.mockRejectedValue(new ApiError(410, "LESSON_ACCESS_CLOSED", "closed"));
    render(<LessonAccessPage code="7K3QD-9XM2P" />);

    expect(await screen.findByText("registration.lessonAccess.closed")).toBeInTheDocument();
    expect(screen.queryByText("registration.lessonAccess.codeRejected")).not.toBeInTheDocument();
  });

  it("keeps the code after a connection failure and lets the visitor try again", async () => {
    apiMocks.startLessonCodeAccess.mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "offline"));
    render(<LessonAccessPage code="7K3QD-9XM2P" />);

    expect(await screen.findByText("registration.lessonAccess.offline")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.tryAgain" }));

    expect(await screen.findByLabelText("registration.lessonAccess.guestNameLabel")).toBeInTheDocument();
    expect(apiMocks.startLessonCodeAccess).toHaveBeenLastCalledWith("7K3QD-9XM2P");
  });

  it("keeps waiting through temporary failures and shows the later decision", async () => {
    await askToJoin();
    expect(apiMocks.requestLessonGuest).toHaveBeenCalledWith("lesson-1", "attempt-1", "browser-secret", "Маша", null);
    apiMocks.getLessonAccessStatus
      .mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "offline"))
      .mockRejectedValueOnce(new ApiError(503, "HTTP_ERROR", "unavailable"))
      .mockResolvedValueOnce({ attemptId: "attempt-1", status: "WAITING_FOR_TEACHER" })
      .mockResolvedValueOnce({ attemptId: "attempt-1", status: "DENIED" });

    await flush(3000);
    expect(screen.getByText("registration.lessonAccess.reconnecting")).toBeInTheDocument();
    await flush(3000);
    expect(screen.getByText("registration.lessonAccess.waiting")).toBeInTheDocument();
    await flush(3000);
    expect(screen.queryByText("registration.lessonAccess.reconnecting")).not.toBeInTheDocument();
    await flush(3000);
    expect(screen.getByText("registration.lessonAccess.denied")).toBeInTheDocument();
  });

  it.each([
    ["a closed lesson", () => Promise.resolve({ attemptId: "attempt-1", status: "CLOSED" }), "closed"],
    ["a request that is no longer valid", () => Promise.reject(new ApiError(404, "LESSON_ATTEMPT_INVALID", "unknown")), "expired"],
    ["a refused poll", () => Promise.reject(new ApiError(403, "FORBIDDEN", "forbidden")), "error"],
  ])("tells the waiting guest about %s", async (_case, outcome, key) => {
    await askToJoin();
    apiMocks.getLessonAccessStatus.mockImplementation(outcome);

    await flush(3000);

    expect(screen.getByText(`registration.lessonAccess.${key}`)).toBeInTheDocument();
    await flush(9000);
    expect(apiMocks.getLessonAccessStatus).toHaveBeenCalledTimes(1);
  });

  it("checks what happened to a request whose answer was lost", async () => {
    apiMocks.requestLessonGuest.mockRejectedValue(new ApiError(0, "NETWORK_ERROR", "offline"));
    apiMocks.getLessonAccessStatus.mockResolvedValue({ attemptId: "attempt-1", status: "WAITING_FOR_TEACHER" });
    await askToJoin();

    expect(screen.getByText("registration.lessonAccess.waiting")).toBeInTheDocument();
  });

  it("explains a refused request on the form", async () => {
    apiMocks.requestLessonGuest.mockRejectedValue(new ApiError(429, "LESSON_GUEST_UNAVAILABLE", "Guest entry is unavailable"));
    await askToJoin();

    expect(screen.getByRole("alert")).toHaveTextContent("Guest entry is unavailable");
    expect(screen.getByLabelText("registration.lessonAccess.guestNameLabel")).toHaveValue(" Маша ");
  });
});

function activeTokens(email: string) {
  const payload = btoa(JSON.stringify({ email })).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return { accessToken: "test-access", idToken: `header.${payload}.signature` };
}

describe("LessonAccessPage email code", () => {
  const started = {
    attemptId: "attempt-1",
    attemptSecret: "browser-secret",
    lessonId: "lesson-1",
    status: "CONFIRMATION_REQUIRED",
  };

  beforeEach(() => {
    window.history.replaceState({}, "", "/l#abcdefghijklmnop");
    window.sessionStorage.clear();
    window.sessionStorage.setItem("honey.lesson-access.silent:compact", "done");
    apiMocks.startCompactLessonAccess.mockResolvedValue(started);
    apiMocks.requestLessonEmailCode.mockResolvedValue({ status: "CODE_SENT_IF_ELIGIBLE" });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  async function openCodeForm() {
    render(<LessonAccessPage />);
    fireEvent.change(await screen.findByLabelText("registration.lessonAccess.emailLabel"), { target: { value: "learner@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.sendCode" }));
    return screen.findByLabelText("registration.lessonAccess.codeLabel");
  }

  function submitCode(input: HTMLElement, code: string) {
    fireEvent.change(input, { target: { value: code } });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.confirmCode" }));
  }

  it("keeps the form after a mistyped code and accepts the corrected one", async () => {
    apiMocks.verifyLessonEmailCode.mockRejectedValueOnce(new ApiError(400, "LESSON_CODE_INVALID", "invalid"));
    apiMocks.verifyLessonEmailCode.mockResolvedValueOnce({ ...started, status: "WAITING_FOR_TEACHER" });
    const input = await openCodeForm();

    submitCode(input, "111111");
    expect(await screen.findByRole("alert")).toHaveTextContent("registration.lessonAccess.emailCodeInvalid");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-invalid", "true");

    submitCode(input, "222222");
    expect(await screen.findByText("registration.lessonAccess.waiting")).toBeVisible();
  });

  it("does not blame the code for a connection failure", async () => {
    apiMocks.verifyLessonEmailCode.mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "offline"));
    const input = await openCodeForm();

    submitCode(input, "111111");

    expect(await screen.findByRole("alert")).toHaveTextContent("registration.lessonAccess.offline");
    expect(input).toHaveValue("111111");
    expect(input).toHaveAttribute("aria-invalid", "false");
  });

  it.each([
    [410, "registration.lessonAccess.closed"],
    [404, "registration.lessonAccess.expired"],
  ])("explains that entry itself has ended on HTTP %s", async (status, text) => {
    apiMocks.verifyLessonEmailCode.mockRejectedValueOnce(new ApiError(status, "ENDED", "ended"));

    submitCode(await openCodeForm(), "111111");

    expect(await screen.findByText(text)).toBeVisible();
  });

  it("offers a new code once the pause between emails is over", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openCodeForm();
    expect(screen.getByRole("button", { name: "registration.lessonAccess.resendCodeIn" })).toBeDisabled();

    // The countdown starts in an effect, which must have run before the clock moves.
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.resendCode" }));

    await waitFor(() => expect(apiMocks.requestLessonEmailCode).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "registration.lessonAccess.resendCodeIn" })).toBeDisabled();
  });

  it("keeps the email form after a connection failure", async () => {
    apiMocks.requestLessonEmailCode.mockRejectedValueOnce(new ApiError(503, "UNAVAILABLE", "unavailable"));
    render(<LessonAccessPage />);
    fireEvent.change(await screen.findByLabelText("registration.lessonAccess.emailLabel"), { target: { value: "learner@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.sendCode" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("registration.lessonAccess.offline");
    expect(screen.getByLabelText("registration.lessonAccess.emailLabel")).toHaveValue("learner@example.test");
  });

  it("hides email entry when no student is assigned", async () => {
    apiMocks.startCompactLessonAccess.mockResolvedValue({ ...started, guestAccess: true, emailCodeAvailable: false });
    render(<LessonAccessPage />);

    expect(await screen.findByLabelText("registration.lessonAccess.guestNameLabel")).toBeVisible();
    expect(screen.queryByRole("button", { name: "registration.lessonAccess.useEmail" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.noEmail" }));
    expect(screen.queryByRole("button", { name: "registration.lessonAccess.useEmail" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "registration.lessonAccess.joinAsGuest" }));
    expect(screen.getByLabelText("registration.lessonAccess.guestNameLabel")).toBeVisible();
  });

  it("leaves the teacher request when neither guest nor email entry is available", async () => {
    apiMocks.startCompactLessonAccess.mockResolvedValue({ ...started, guestAccess: false, emailCodeAvailable: false });
    render(<LessonAccessPage />);

    expect(await screen.findByLabelText("registration.lessonAccess.lobbyLabel")).toBeVisible();
    expect(screen.queryByLabelText("registration.lessonAccess.emailLabel")).not.toBeInTheDocument();
  });

  it.each([true, undefined])("offers email entry when the server answers %s", async (emailCodeAvailable) => {
    apiMocks.startCompactLessonAccess.mockResolvedValue({ ...started, emailCodeAvailable });
    render(<LessonAccessPage />);

    expect(await screen.findByLabelText("registration.lessonAccess.emailLabel")).toBeVisible();
  });
});
