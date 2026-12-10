import { connectAiTutorSession, fetchTutorLiveState, type TutorConnectResponse, type TurnEvaluation } from "../../../shared/api/aiTutor";
import { ApiError } from "../../../shared/api/errors";
import type { AvatarActivity } from "./avatarAnimation";

export type RealtimeConversation = {
  close: () => void;
  mute: () => void;
  waitForClose: () => Promise<void>;
  repeat: (text: string, language: string, unavailable: () => void) => void;
  connected: TutorConnectResponse;
};

type LiveConversationInput = {
  sessionId: string;
  signal: AbortSignal;
  onActivityChange: (activity: AvatarActivity) => void;
  onRemoteAudioStream: (stream: MediaStream | null) => void;
  onEvaluation: (value: TurnEvaluation) => void;
  onPlaybackBlocked: (resume: (() => void) | null) => void;
  onEnd: (confirmed: boolean) => void;
};

const connectionTimeoutMs = 45_000;
const pollDelayMs = 1_000;

export async function connectRealtimeConversation(input: LiveConversationInput): Promise<RealtimeConversation> {
  const controller = new AbortController();
  const { signal } = controller;
  let stream: MediaStream | undefined;
  let peer: RTCPeerConnection | undefined;
  let events: RTCDataChannel | undefined;
  let remoteAudio: HTMLAudioElement | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let mediaAttached = false;
  let playbackBlocked = false;
  let ready = false;
  let finishing = false;
  let paused = false;
  let replay: SpeechSynthesisUtterance | undefined;
  const seenTurns = new Set<string>();
  let confirmClose!: () => void;
  const observedClose = new Promise<void>((resolve) => { confirmClose = resolve; });
  async function waitForClose() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([observedClose, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2_000); })]); }
    finally { clearTimeout(timer); }
  }
  let confirmReady!: () => void;
  const readyPromise = new Promise<void>((resolve) => { confirmReady = resolve; });

  const microphone = (enabled: boolean) => {
    stream?.getAudioTracks().forEach((track) => { track.enabled = enabled; });
  };
  const mute = () => {
    finishing = true;
    microphone(false);
    remoteAudio?.pause();
    if (replay) {
      replay = undefined;
      window.speechSynthesis.cancel();
    }
  };
  const close = () => {
    if (signal.aborted) return;
    controller.abort();
    confirmClose();
    mute();
    clearTimeout(pollTimer);
    clearTimeout(disconnectTimer);
    input.signal.removeEventListener("abort", close);
    if (events) { events.onclose = null; events.onerror = null; events.close(); }
    if (peer) { peer.onconnectionstatechange = null; peer.ontrack = null; peer.close(); }
    stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    if (remoteAudio) { remoteAudio.pause(); remoteAudio.srcObject = null; }
    input.onRemoteAudioStream(null);
    input.onPlaybackBlocked(null);
  };
  const ended = (confirmed: boolean) => {
    if (signal.aborted || finishing) return;
    close();
    if (ready) input.onEnd(confirmed);
  };
  const checkReady = () => {
    if (started && mediaAttached && peer?.connectionState === "connected") confirmReady();
  };
  let lastStateAt = Date.now();
  const poll = async () => {
    try {
      const state = await fetchTutorLiveState(input.sessionId, AbortSignal.any([signal, AbortSignal.timeout(6_000)]));
      lastStateAt = Date.now();
      if (signal.aborted) return;
      if (state.status === "CLOSED") { ended(true); return; }
      started = state.status === "STARTED";
      checkReady();
      for (const evaluation of state.evaluations) {
        if (seenTurns.has(evaluation.clientTurnId)) continue;
        seenTurns.add(evaluation.clientTurnId);
        input.onEvaluation(evaluation);
      }
    } catch (error) {
      if ((error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) || Date.now() - lastStateAt >= 15_000) {
        ended(false);
        return;
      }
    }
    if (!signal.aborted && !finishing) pollTimer = setTimeout(() => void poll(), pollDelayMs);
  };
  const repeat = (text: string, language: string, unavailable: () => void) => {
    if (replay || finishing || signal.aborted) return;
    const synth = window.speechSynthesis;
    const voices = synth?.getVoices().filter((voice) => voice.localService && /^en(?:-|$)/i.test(voice.lang)) ?? [];
    const voice = voices.find((candidate) => candidate.lang.toLowerCase() === language.toLowerCase()) ?? voices[0];
    if (!voice) { unavailable(); return; }
    const utterance = new SpeechSynthesisUtterance(text);
    replay = utterance;
    microphone(false);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 0.85;
    const resume = () => {
      if (replay !== utterance) return;
      replay = undefined;
      if (!finishing && !signal.aborted) microphone(!paused && !playbackBlocked);
    };
    utterance.onend = resume;
    utterance.onerror = () => { if (replay === utterance) { resume(); unavailable(); } };
    try { synth.speak(utterance); } catch { resume(); unavailable(); }
  };

  async function negotiate(): Promise<RealtimeConversation> {
    if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("Microphone unavailable", "NotFoundError");
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (signal.aborted) { stream.getTracks().forEach((track) => track.stop()); signal.throwIfAborted(); }
    microphone(false);
    peer = new RTCPeerConnection();
    remoteAudio = new Audio();
    remoteAudio.autoplay = true;
    events = peer.createDataChannel("oai-events");
    // Control and scoring belong to the school sideband. The browser only observes call state.
    events.onmessage = (event) => {
      try {
        const { type } = JSON.parse(String(event.data)) as { type?: string };
        if (type === "session.closed") { confirmClose(); ended(true); }
        if (type === "session.paused" || type === "session.resumed") {
          paused = type === "session.paused";
          if (ready && !finishing) {
            microphone(!paused && !replay && !playbackBlocked);
            input.onActivityChange(paused ? "thinking" : "listening");
          }
        }
      } catch { /* Ignore unrelated messages. */ }
    };
    events.onclose = () => ended(false);
    events.onerror = () => ended(false);
    peer.ontrack = (event) => {
      if (signal.aborted || !remoteAudio || event.track.kind !== "audio") return;
      const remoteStream = event.streams[0] ?? new MediaStream([event.track]);
      remoteAudio.srcObject = remoteStream;
      input.onRemoteAudioStream(remoteStream);
      // ICE connection plus an inbound audio track confirms the media path. Playback may
      // wait for the learner's first utterance, so never gate their microphone on that promise.
      mediaAttached = true;
      checkReady();
      const play = () => {
        if (signal.aborted || finishing || !remoteAudio) return;
        void remoteAudio.play().then(() => {
          if (signal.aborted || finishing) return;
          playbackBlocked = false;
          input.onPlaybackBlocked(null);
          if (ready && !replay) microphone(!paused);
        }, (error: unknown) => {
          if (signal.aborted || finishing) return;
          if (error instanceof DOMException && error.name === "NotAllowedError") {
            playbackBlocked = true;
            microphone(false);
            input.onPlaybackBlocked(play);
          } else ended(false);
        });
      };
      play();
    };
    peer.onconnectionstatechange = () => {
      clearTimeout(disconnectTimer);
      if (peer?.connectionState === "failed" || peer?.connectionState === "closed") ended(false);
      if (peer?.connectionState === "disconnected") disconnectTimer = setTimeout(() => ended(false), 4_000);
      checkReady();
    };
    stream.getAudioTracks().forEach((track) => { track.onended = () => ended(false); peer!.addTrack(track, stream!); });
    const offer = await peer.createOffer();
    signal.throwIfAborted();
    await peer.setLocalDescription(offer);
    await waitForIce(peer, signal);
    const offerSdp = peer.localDescription?.sdp;
    if (!offerSdp) throw new Error("Missing local offer");
    const requestId = crypto.randomUUID();
    const sendOffer = () => connectAiTutorSession(input.sessionId, requestId, offerSdp, signal);
    const connected = await sendOffer().catch((error: unknown) => {
      if (!signal.aborted && error instanceof ApiError && error.status === 0) return sendOffer();
      throw error;
    });
    signal.throwIfAborted();
    await peer.setRemoteDescription({ type: "answer", sdp: connected.answerSdp });
    void poll();
    await readyPromise;
    signal.throwIfAborted();
    ready = true;
    microphone(!paused && !playbackBlocked);
    input.onActivityChange(paused ? "thinking" : "listening");
    return { close, mute, repeat, waitForClose, connected };
  }

  input.signal.addEventListener("abort", close, { once: true });
  const timeout = setTimeout(close, connectionTimeoutMs);
  try {
    input.signal.throwIfAborted();
    return await Promise.race([negotiate(), new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })]);
  } catch (error) {
    close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function waitForIce(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      peer.removeEventListener("icegatheringstatechange", changed);
      signal.removeEventListener("abort", aborted);
    };
    const changed = () => {
      if (peer.iceGatheringState === "complete") { cleanup(); resolve(); }
    };
    const aborted = () => { cleanup(); reject(signal.reason); };
    peer.addEventListener("icegatheringstatechange", changed);
    signal.addEventListener("abort", aborted, { once: true });
  });
}
