import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectAiTutorSession, fetchTutorLiveState, type TurnEvaluation } from "../../../shared/api/aiTutor";
import { ApiError } from "../../../shared/api/errors";
import { connectRealtimeConversation } from "./realtimeConversation";

vi.mock("../../../shared/api/aiTutor", () => ({ connectAiTutorSession: vi.fn(), fetchTutorLiveState: vi.fn() }));
const connected = { answerSdp: "answer", expiresAt: "2030-01-01T00:00:00Z", allowance: {
  limited: true, remainingDialogs: 1, canStart: false, maxDurationSeconds: 600, nextAction: "NONE" as const,
} };
const evaluation: TurnEvaluation = { clientTurnId: "turn", verdict: "IMPROVE", goalResult: "PARTIAL",
  original: "I am swim.", improved: "I am swimming.", explanation: "Use the -ing form.",
  category: "GRAMMAR", encouragement: "Good start." };

class Channel {
  send = vi.fn();
  close = vi.fn();
  onmessage?: (event: MessageEvent) => void;
  receive(type: string) { this.onmessage?.({ data: JSON.stringify({ type }) } as MessageEvent); }
}
class Peer extends EventTarget {
  channel = new Channel();
  createDataChannel = vi.fn(() => this.channel);
  addTrack = vi.fn();
  createOffer = vi.fn(async () => ({ type: "offer", sdp: "before ICE" }));
  setLocalDescription = vi.fn(async () => undefined);
  localDescription = { sdp: "with ICE candidates" };
  setRemoteDescription = vi.fn(async () => undefined);
  close = vi.fn();
  iceGatheringState = "gathering";
  connectionState = "new";
  onconnectionstatechange?: () => void;
  ontrack?: (e: RTCTrackEvent) => void;
  completeIce() { this.iceGatheringState = "complete"; this.dispatchEvent(new Event("icegatheringstatechange")); }
  connect() {
    this.connectionState = "connected";
    this.onconnectionstatechange?.();
    this.ontrack?.({ streams: [{}], track: { kind: "audio" } } as unknown as RTCTrackEvent);
  }
}
function fixture() {
  const peer = new Peer();
  const track = { stop: vi.fn(), enabled: true };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  const controller = new AbortController();
  const input = { signal: controller.signal, sessionId: "school-id", onActivityChange: vi.fn(),
    onRemoteAudioStream: vi.fn(), onPlaybackBlocked: vi.fn(), onEvaluation: vi.fn(), onEnd: vi.fn() };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("RTCPeerConnection", class { constructor() { return peer; } });
  vi.stubGlobal("Audio", class { play = vi.fn(async () => undefined); pause = vi.fn(); });
  return { peer, track, stream, getUserMedia, controller, input };
}
describe("school Live WebRTC", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    vi.mocked(connectAiTutorSession).mockResolvedValue(connected);
    vi.mocked(fetchTutorLiveState).mockResolvedValue({ status: "STARTED", evaluations: [] });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it("waits for ICE, remote media and school's confirmed started, then displays only persisted assessments once", async () => {
    const { peer, track, input } = fixture();
    vi.mocked(fetchTutorLiveState).mockResolvedValueOnce({ status: "CONNECTING", evaluations: [] })
      .mockResolvedValue({ status: "STARTED", evaluations: [evaluation] });
    const task = connectRealtimeConversation(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(connectAiTutorSession).not.toHaveBeenCalled();
    expect(track.enabled).toBe(false);
    peer.completeIce();
    await vi.advanceTimersByTimeAsync(0);
    expect(connectAiTutorSession).toHaveBeenCalledWith("school-id", expect.any(String), "with ICE candidates", expect.any(AbortSignal));
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "answer" });
    expect(peer.createDataChannel).toHaveBeenCalledWith("oai-events");
    peer.connect();
    peer.channel.receive("session.started");
    peer.channel.receive("response.done");
    expect(track.enabled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    const conversation = await task;
    expect(track.enabled).toBe(true);
    expect(input.onEvaluation).toHaveBeenCalledWith(evaluation);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(input.onEvaluation).toHaveBeenCalledOnce();
    expect(peer.channel.send).not.toHaveBeenCalled();
    peer.channel.receive("session.paused");
    expect(track.enabled).toBe(false);
    peer.channel.receive("session.resumed");
    expect(track.enabled).toBe(true);
    conversation.close(); conversation.close();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(peer.close).toHaveBeenCalledOnce();
    expect(input.onRemoteAudioStream).toHaveBeenLastCalledWith(null);
  });
  it("retries an uncertain school request with identical SDP and connection id and closes on link loss", async () => {
    const { peer, track, input } = fixture();
    vi.mocked(connectAiTutorSession).mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "network"));
    peer.completeIce();
    const task = connectRealtimeConversation(input);
    await vi.advanceTimersByTimeAsync(0);
    peer.connect();
    await task;
    expect(vi.mocked(connectAiTutorSession).mock.calls[1]).toEqual(vi.mocked(connectAiTutorSession).mock.calls[0]);
    peer.connectionState = "disconnected";
    peer.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(input.onEnd).toHaveBeenCalledWith(false);
  });
  it("speaks the saved correction once with an on-device English voice and releases the microphone", async () => {
    const { peer, track, input } = fixture();
    const local = { localService: true, lang: "en-GB" };
    const speak = vi.fn();
    const synth = { getVoices: () => [{ localService: false, lang: "en-GB" }, local], speak, cancel: vi.fn() };
    vi.stubGlobal("window", { speechSynthesis: synth });
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text: string) {} });
    peer.completeIce(); const task = connectRealtimeConversation(input);
    await vi.advanceTimersByTimeAsync(0); peer.connect();
    const connection = await task;
    const unavailable = vi.fn();
    connection.repeat(evaluation.improved, "en-GB", unavailable);
    connection.repeat(evaluation.improved, "en-GB", unavailable);
    expect(speak).toHaveBeenCalledOnce();
    const utterance = speak.mock.calls[0][0];
    expect(utterance).toMatchObject({ voice: local, text: evaluation.improved });
    expect(track.enabled).toBe(false);
    utterance.onend();
    expect(track.enabled).toBe(true);
    connection.close();
  });
  it("lets the learner enable blocked remote playback without reconnecting or charging again", async () => {
    const { peer, input, track } = fixture();
    const play = vi.fn().mockRejectedValueOnce(new DOMException("gesture needed", "NotAllowedError")).mockResolvedValue(undefined);
    vi.stubGlobal("Audio", class { play = play; pause = vi.fn(); });
    peer.completeIce();
    const task = connectRealtimeConversation(input);
    await vi.advanceTimersByTimeAsync(0); peer.connect();
    const connection = await task;
    expect(track.enabled).toBe(false);
    input.onPlaybackBlocked.mock.calls[0][0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(track.enabled).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);
    expect(connectAiTutorSession).toHaveBeenCalledOnce();
    connection.close();
  });
  it("times out without sending an incomplete offer and releases all tracks", async () => {
    const { track, peer, input } = fixture();
    const result = expect(connectRealtimeConversation(input)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(45_000);
    await result;
    expect(connectAiTutorSession).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(peer.close).toHaveBeenCalledOnce();
  });
  it("releases a late microphone grant after navigation, and never sends SDP after denial", async () => {
    const { controller, getUserMedia, stream, track, input } = fixture();
    let grant!: () => void;
    getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = () => resolve(stream); }));
    const task = connectRealtimeConversation(input);
    controller.abort();
    await expect(task).rejects.toThrow();
    grant();
    await vi.advanceTimersByTimeAsync(0);
    expect(track.stop).toHaveBeenCalledOnce();
    getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    await expect(connectRealtimeConversation({ ...input, signal: new AbortController().signal })).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(connectAiTutorSession).not.toHaveBeenCalled();
  });
});
