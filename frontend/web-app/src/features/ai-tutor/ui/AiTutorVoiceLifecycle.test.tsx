// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUserProfile } from "../../../shared/api/playsay";
import * as api from "../../../shared/api/aiTutor";
import { connectRealtimeConversation } from "../model/realtimeConversation";
import { AiTutorPanel } from "./AiTutorPanel";
import { i18n } from "../../../shared/i18n";

vi.mock("../../../shared/api/aiTutor", async (original) => ({
  ...await original<typeof api>(),
  createAiTutorSession: vi.fn(), fetchAiTutorCatalog: vi.fn(), finishAiTutorSession: vi.fn(),
}));
vi.mock("../model/realtimeConversation", () => ({ connectRealtimeConversation: vi.fn() }));
const allowance: api.DialogAllowance = { limited: true, remainingDialogs: 2, canStart: true, maxDurationSeconds: 600, nextAction: "NONE" };
const base: api.AiTutorSession = {
  id: "session", personaId: "guest", scenarioId: "cafe", startedAt: new Date().toISOString(), status: "ACTIVE", feedbackMode: "SIGNIFICANT",
  realtime: { available: true, model: "fixture", voice: "fixture", transport: "CALLS_SDP" }, allowance,
};
const student = { subject: "learner", roles: ["STUDENT"], birthDate: "1980-05-07" } as AppUserProfile;
async function open() {
  const view = render(<AiTutorPanel appProfile={student} onOpenProfile={vi.fn()} />);
  const start = await screen.findByRole("button", { name: "Начать разговор" });
  await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(start);
  return view;
}
describe("tutor voice in the learner panel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.resetAllMocks();
    vi.mocked(api.fetchAiTutorCatalog).mockResolvedValue({
      allowance, personas: [{ id: "guest", name: "Guest", voice: "voice", avatarAsset: "", accent: "GENERAL_AMERICAN" }],
      scenarios: [{ id: "cafe", title: "Cafe", category: "Food", description: "", cefrLevel: "A1",
        conversationGoal: "Order a drink", successCriteria: [], turnGoals: [], freeConversation: false }],
    });
    vi.mocked(api.createAiTutorSession).mockResolvedValue(base);
    vi.mocked(api.finishAiTutorSession).mockResolvedValue({ ...base, status: "COMPLETED", liveUsageConfirmed: true });
  });
  afterEach(cleanup);
  it("waits for the voice connection, shows school feedback and repeats the verified correction", async () => {
    const repeat = vi.fn();
    const mute = vi.fn();
    vi.mocked(connectRealtimeConversation).mockImplementationOnce(async (input) => {
      input.onEvaluation({ clientTurnId: "assessment", verdict: "IMPROVE", goalResult: "PARTIAL", original: "One teas",
        improved: "One tea, please.", explanation: "Use a singular noun.", category: "GRAMMAR", encouragement: "Good." });
      return { repeat, mute, close: vi.fn(), waitForClose: vi.fn(), connected: { allowance, expiresAt: new Date(Date.now() + 600_000).toISOString(), answerSdp: "answer" } };
    });
    await open();
    await screen.findByText("One tea, please.");
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(repeat).toHaveBeenCalledWith("One tea, please.", "en-US", expect.any(Function));
    fireEvent.click(screen.getByRole("button", { name: "Завершить" }));
    await screen.findByText("Разговор сохранён.");
    expect(mute).toHaveBeenCalledOnce();
    expect(api.finishAiTutorSession).toHaveBeenCalledTimes(1);
  });
  it("reports unconfirmed final usage when the bounded school confirmation is still pending", async () => {
    const waitForClose = vi.fn(async () => undefined);
    vi.mocked(connectRealtimeConversation).mockResolvedValue({ repeat: vi.fn(), mute: vi.fn(), close: vi.fn(), waitForClose,
      connected: { allowance, expiresAt: new Date(Date.now() + 600_000).toISOString(), answerSdp: "answer" } });
    vi.mocked(api.finishAiTutorSession).mockResolvedValue({ ...base, status: "COMPLETED", liveUsageConfirmed: false });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Завершить" }));
    await screen.findByText(/Итоговые данные об использовании ещё не подтверждены/);
    expect(waitForClose).toHaveBeenCalledOnce();
    expect(api.finishAiTutorSession).toHaveBeenCalledTimes(2);
  });
  it("explains denied microphone access and finishes the reserved dialog", async () => {
    vi.mocked(connectRealtimeConversation).mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    await open();
    await screen.findByText(/Разрешите браузеру использовать микрофон/);
    expect(api.finishAiTutorSession).toHaveBeenCalledWith("session", false);
    expect(screen.queryByText("Разговор сохранён.")).toBeNull();
  });
  it("releases a school session returned after navigation without opening the microphone", async () => {
    let resolve!: (value: api.AiTutorSession) => void;
    vi.mocked(api.createAiTutorSession).mockReturnValue(new Promise((r) => { resolve = r; }));
    const screenView = await open();
    screenView.unmount();
    await act(async () => resolve(base));
    expect(connectRealtimeConversation).not.toHaveBeenCalled();
    expect(api.finishAiTutorSession).toHaveBeenCalledWith("session", true);
  });
});
