import { CollaborationSuspensionContext } from "../model/collaborationSuspension";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent, Track, VideoPreset, type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication, type TrackPublishOptions } from "livekit-client";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { MaterialEditorBlock, MaterialExternalActivitySync } from "../../materials/model/materialDocument";
import {
  externalActivityCaptureErrorCode,
  externalActivityCaptureConstraints,
  externalActivityCursorColor,
  externalActivityCursorTopic,
  externalActivityExtensionChannel,
  externalActivityExtensionErrorCode,
  externalActivityHostTopic,
  externalActivityInputReliable,
  externalActivityInputTopic,
  externalActivityPageChannel,
  externalActivitySessionIdFromTrackName,
  externalActivityParticipantPhase,
  externalActivityTrackName,
  externalActivityTrackPrefix,
  externalActivityWireInput,
  extensionSupportsDragPath,
  extensionSupportsFrameAspect,
  extensionSupportsTrustedInput,
  isCurrentExternalActivityCapture,
  parseExternalActivityMessage,
  parseExtensionEvent,
  parseExtensionReady,
  participantCanHostExternalActivity,
  type ExternalActivityBlock,
  type ExternalActivityInput,
  type ExternalActivityInputResultCode,
  type ExternalActivityMessage,
  type ExternalActivityRealtime,
  type ExternalActivityState,
} from "../model/externalActivityProtocol";
import { createExternalActivityDiagnostics } from "../model/externalActivityDiagnostics";
import { playExternalActivityAudioLocally } from "../model/externalActivityLocalAudio";

// Worksheets are text: keep resolution under pressure and give constrained receivers a low layer.
// Chrome slows the capture itself, and so the teacher's own picture, to the fastest active layer.
// Often only the low layer is active, so it must keep the full capture frame rate.
export const externalActivityVideoPublishOptions = {
  degradationPreference: "maintain-resolution",
  screenShareEncoding: {
    maxBitrate: 2_500_000,
    maxFramerate: 30,
  },
  screenShareSimulcastLayers: [new VideoPreset(960, 540, 600_000, 30)],
  simulcast: true,
  videoCodec: "vp8",
} satisfies TrackPublishOptions;

// With "detail" the encoder dropped more than half of the frames while a page scrolled.
export const externalActivityVideoContentHint = "motion";

export const externalActivityExtensionDetectionMs = 2_000;
export const externalActivityExtensionAcknowledgementMs = 10_000;

const frameRefreshDelayMs = 50;
const frameRefreshHoldMs = 300;

/**
 * Chrome can drop a tab change painted right after another frame and then send nothing until the next
 * change. Attaching a new consumer to the captured track makes it deliver the current picture.
 */
function requestFreshFrame(track: MediaStreamTrack) {
  const copy = track.clone();
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = new MediaStream([copy]);
  void video.play().catch(() => undefined);
  window.setTimeout(() => {
    video.srcObject = null;
    copy.stop();
  }, frameRefreshHoldMs);
}

/**
 * livekit-client remembers a data publish that failed because the transport did not exist yet and
 * rejects every later one with the same error, so nothing may be published before the room connects.
 */
function roomAcceptsData(state: ConnectionState): boolean {
  return state === ConnectionState.Connected || state === ConnectionState.SignalReconnecting;
}

export function useExternalActivitySession({
  blocks,
  enabled,
  isHost,
  participantColor,
  participantName,
  realtime,
  trustedHostIdentity,
  suspended = false,
}: {
  blocks: MaterialEditorBlock[];
  enabled: boolean;
  isHost: boolean;
  participantColor: string;
  participantName: string;
  realtime?: ExternalActivityRealtime | null;
  trustedHostIdentity?: string | null;
  suspended?: boolean;
}): MaterialExternalActivitySync {
  const room = useRoomContext();
  const contextSuspended = useContext(CollaborationSuspensionContext);
  const suspendedRef = useRef(false); suspendedRef.current = suspended || contextSuspended;
  const [active, setActive] = useState<ExternalActivityState | null>(null);
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const [cursorsByIdentity, setCursorsByIdentity] = useState<Record<string, { identity: string; name: string; color: string; x: number; y: number }>>({});
  const [inputStatus, setInputStatus] = useState<{
    code: ExternalActivityInputResultCode;
    correlationId: string;
    transport: "local" | "fast-lane" | "livekit";
  } | null>(null);
  const diagnosticsRef = useRef(createExternalActivityDiagnostics());
  const [diagnosticFailures, setDiagnosticFailures] = useState(diagnosticsRef.current.failures);
  const activeRef = useRef<ExternalActivityState | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const stopLocalAudioRef = useRef<(() => void) | null>(null);
  const extensionNonceRef = useRef<string | null>(null);
  const sendFrameAspectRef = useRef(false);
  const extensionTimerRef = useRef<number | null>(null);
  const detectionTimerRef = useRef<number | null>(null);
  const bridgeSeenRef = useRef(false);
  // Drag-path movement is best effort: no acknowledgement timer, fallback or degraded state.
  const bestEffortEventsRef = useRef(new Set<string>());
  const frameRefreshTimerRef = useRef<number | null>(null);
  const blocksRef = useRef(blocks);
  const handledInputEventsRef = useRef(new Set<string>());
  const inputResultsRef = useRef(new Map<string, ExternalActivityInputResultCode>());
  const pendingInputsRef = useRef(new Map<string, {
    ackTimer: number;
    fallbackTimer?: number;
    origin: "local" | "participant";
    transport: "local" | "fast-lane" | "livekit";
  }>());
  const stateResponseReceivedRef = useRef(false);
  const sessionGenerationRef = useRef(0);
  const remoteTrackLossTimerRef = useRef<number | null>(null);
  const remoteTrackSeenSessionRef = useRef<string | null>(null);

  useEffect(() => { blocksRef.current = blocks; }, [blocks]);
  useEffect(() => { activeRef.current = active; }, [active]);

  const publish = useCallback(async (message: ExternalActivityMessage, topic: string, reliable: boolean) => {
    if (!enabled || !roomAcceptsData(room.state)) return;
    const bytes = new TextEncoder().encode(JSON.stringify(message));
    await room.localParticipant.publishData(bytes, { reliable, topic }).catch(() => undefined);
  }, [enabled, room]);

  const postExtensionCommand = useCallback((command: Record<string, unknown>) => {
    const settings = command.type === "INPUT" && sendFrameAspectRef.current
      ? localStreamRef.current?.getVideoTracks()[0]?.getSettings()
      : undefined;
    const framed = settings?.width && settings.height
      ? { ...command, frameAspect: settings.width / settings.height }
      : command;
    window.postMessage({ channel: externalActivityPageChannel, command: framed }, window.location.origin);
  }, []);

  const broadcastState = useCallback((state: ExternalActivityState) => {
    activeRef.current = state;
    setActive(state);
    void publish({
      version: 1,
      type: "HOST_STATE",
      blockId: state.blockId,
      sessionId: state.sessionId,
      phase: externalActivityParticipantPhase(state.phase),
      studentsLocked: state.studentsLocked,
      visible: state.visible,
      ...(state.dragInput === undefined ? {} : { dragInput: state.dragInput }),
    }, externalActivityHostTopic, true);
  }, [publish]);

  const clearTimers = useCallback(() => {
    if (extensionTimerRef.current !== null) window.clearTimeout(extensionTimerRef.current);
    extensionTimerRef.current = null;
    if (detectionTimerRef.current !== null) window.clearTimeout(detectionTimerRef.current);
    detectionTimerRef.current = null;
  }, []);

  const rememberBestEffort = useCallback((eventId: string) => {
    const events = bestEffortEventsRef.current;
    events.add(eventId);
    if (events.size > 500) {
      const oldest = events.values().next().value;
      if (oldest) events.delete(oldest);
    }
  }, []);

  const scheduleFrameRefresh = useCallback(() => {
    if (frameRefreshTimerRef.current !== null) window.clearTimeout(frameRefreshTimerRef.current);
    frameRefreshTimerRef.current = window.setTimeout(() => {
      frameRefreshTimerRef.current = null;
      const track = localStreamRef.current?.getVideoTracks()[0];
      if (track) requestFreshFrame(track);
    }, frameRefreshDelayMs);
  }, []);

  const clearInputTimers = useCallback(() => {
    if (frameRefreshTimerRef.current !== null) window.clearTimeout(frameRefreshTimerRef.current);
    frameRefreshTimerRef.current = null;
    pendingInputsRef.current.forEach(({ ackTimer, fallbackTimer }) => {
      window.clearTimeout(ackTimer);
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    });
    pendingInputsRef.current.clear();
  }, []);

  const settleInput = useCallback((
    eventId: string,
    result: ExternalActivityInputResultCode,
    transport?: "local" | "fast-lane" | "livekit",
  ) => {
    const pending = pendingInputsRef.current.get(eventId);
    if (pending) {
      window.clearTimeout(pending.ackTimer);
      if (pending.fallbackTimer !== undefined) window.clearTimeout(pending.fallbackTimer);
      pendingInputsRef.current.delete(eventId);
    }
    if (result === "DISPATCHED") {
      diagnosticsRef.current.recordSuccess("dispatch", transport ?? pending?.transport ?? "local");
      setInputStatus(null);
    } else {
      diagnosticsRef.current.recordFailure({
        correlationId: eventId,
        result,
        stage: result === "ACK_TIMEOUT" ? "acknowledgement" : "extension",
        timestamp: new Date().toISOString(),
        transport: transport ?? pending?.transport ?? "local",
      });
      setDiagnosticFailures(diagnosticsRef.current.failures());
      setInputStatus({
        code: result,
        correlationId: eventId,
        transport: transport ?? pending?.transport ?? "local",
      });
    }
  }, []);

  const broadcastInputResult = useCallback((
    blockId: string,
    sessionId: string,
    eventId: string,
    result: ExternalActivityInputResultCode,
  ) => {
    realtime?.publish({ blockId, sessionId, eventId, result, kind: "external-result" });
    void publish({
      version: 1,
      type: "INPUT_RESULT",
      blockId,
      sessionId,
      eventId,
      result,
    }, externalActivityInputTopic, true);
  }, [publish, realtime]);

  const dispatchParticipantInput = useCallback((message: {
    blockId: string;
    eventId: string;
    input: ExternalActivityInput;
    sessionId: string;
  }) => {
    if (suspendedRef.current) return;
    const remembered = inputResultsRef.current.get(message.eventId);
    if (remembered) {
      broadcastInputResult(message.blockId, message.sessionId, message.eventId, remembered);
      return;
    }
    if (handledInputEventsRef.current.has(message.eventId)) return;
    const dragMove = message.input.type === "pointer" && message.input.action === "move";
    if (dragMove && !activeRef.current?.dragInput) return;
    handledInputEventsRef.current.add(message.eventId);
    if (handledInputEventsRef.current.size > 500) {
      const oldest = handledInputEventsRef.current.values().next().value;
      if (oldest) handledInputEventsRef.current.delete(oldest);
    }
    const nonce = extensionNonceRef.current;
    if (dragMove) {
      if (!nonce) return;
      rememberBestEffort(message.eventId);
      postExtensionCommand({
        version: 1,
        type: "INPUT",
        sessionId: message.sessionId,
        nonce,
        eventId: message.eventId,
        input: externalActivityWireInput(message.input),
      });
      return;
    }
    if (!nonce) {
      inputResultsRef.current.set(message.eventId, "STALE_SESSION");
      broadcastInputResult(message.blockId, message.sessionId, message.eventId, "STALE_SESSION");
      return;
    }
    const ackTimer = window.setTimeout(() => {
      inputResultsRef.current.set(message.eventId, "ACK_TIMEOUT");
      settleInput(message.eventId, "ACK_TIMEOUT", "local");
      broadcastInputResult(message.blockId, message.sessionId, message.eventId, "ACK_TIMEOUT");
    }, 2_500);
    pendingInputsRef.current.set(message.eventId, { ackTimer, origin: "participant", transport: "local" });
    postExtensionCommand({
      version: 1,
      type: "INPUT",
      sessionId: message.sessionId,
      nonce,
      eventId: message.eventId,
      input: externalActivityWireInput(message.input),
    });
  }, [broadcastInputResult, postExtensionCommand, rememberBestEffort, settleInput]);

  const clearRemoteTrackLossTimer = useCallback(() => {
    if (remoteTrackLossTimerRef.current !== null) window.clearTimeout(remoteTrackLossTimerRef.current);
    remoteTrackLossTimerRef.current = null;
  }, []);

  const clearRemoteSession = useCallback((sessionId?: string) => {
    if (sessionId && activeRef.current?.sessionId !== sessionId) return;
    clearRemoteTrackLossTimer();
    remoteTrackSeenSessionRef.current = null;
    activeRef.current = null;
    setActive(null);
    setMediaStream(null);
    setCursorsByIdentity({});
    clearInputTimers();
    setInputStatus(null);
  }, [clearInputTimers, clearRemoteTrackLossTimer]);

  const unpublishLocalStream = useCallback(async () => {
    const stream = localStreamRef.current;
    localStreamRef.current = null;
    stopLocalAudioRef.current?.();
    stopLocalAudioRef.current = null;
    setMediaStream(null);
    if (!stream) return;
    for (const track of stream.getTracks()) {
      await room.localParticipant.unpublishTrack(track).catch(() => undefined);
      track.stop();
    }
  }, [room.localParticipant]);

  const stopHostSession = useCallback(async (notify = true) => {
    const current = activeRef.current;
    if (!current || !isHost) return;
    sessionGenerationRef.current += 1;
    clearTimers();
    clearInputTimers();
    setInputStatus(null);
    const nonce = extensionNonceRef.current;
    if (nonce) postExtensionCommand({ version: 1, type: "STOP", sessionId: current.sessionId, nonce });
    extensionNonceRef.current = null;
    if (notify) await publish({ version: 1, type: "STOPPED", sessionId: current.sessionId, blockId: current.blockId }, externalActivityHostTopic, true);
    await unpublishLocalStream();
    activeRef.current = null;
    setActive(null);
    setCursorsByIdentity({});
    if (notify) await publish({ version: 1, type: "HOST_IDLE", sessionId: current.sessionId, blockId: current.blockId }, externalActivityHostTopic, true);
  }, [clearInputTimers, clearTimers, isHost, postExtensionCommand, publish, unpublishLocalStream]);

  const startHostSession = useCallback(async (blockId: string, sessionId: string) => {
    if (!isHost) return;
    const block = blocksRef.current.find((candidate): candidate is ExternalActivityBlock => (
      candidate.id === blockId && candidate.type === "externalActivity" && Boolean(candidate.url?.trim())
    ));
    if (!block) return;
    const current = activeRef.current;
    if (current) await stopHostSession(false);
    const generation = ++sessionGenerationRef.current;
    const nonce = crypto.randomUUID();
    extensionNonceRef.current = nonce;
    bridgeSeenRef.current = false;
    const next: ExternalActivityState = {
      blockId,
      sessionId,
      hostIdentity: room.localParticipant.identity,
      phase: "OPENING_PROVIDER",
      studentsLocked: false,
      visible: true,
    };
    broadcastState(next);
    postExtensionCommand({ version: 1, type: "PING" });
    postExtensionCommand({ version: 1, type: "PREPARE", sessionId, nonce, url: block.url });
    // No bridge answer on this page within the detection window: the extension is missing,
    // disabled, or was installed after the lesson page loaded.
    detectionTimerRef.current = window.setTimeout(() => {
      detectionTimerRef.current = null;
      if (
        !bridgeSeenRef.current
        && sessionGenerationRef.current === generation
        && activeRef.current?.sessionId === sessionId
        && activeRef.current.phase === "OPENING_PROVIDER"
      ) {
        broadcastState({ ...next, phase: "ERROR", errorCode: "EXTENSION_NOT_DETECTED" });
      }
    }, externalActivityExtensionDetectionMs);
    extensionTimerRef.current = window.setTimeout(() => {
      if (
        sessionGenerationRef.current === generation
        && activeRef.current?.sessionId === sessionId
        && activeRef.current.phase === "OPENING_PROVIDER"
      ) {
        broadcastState({ ...next, phase: "ERROR", errorCode: "EXTENSION_NOT_DETECTED" });
      }
    }, externalActivityExtensionAcknowledgementMs);
  }, [broadcastState, clearTimers, isHost, postExtensionCommand, room.localParticipant.identity, stopHostSession]);

  useEffect(() => {
    if (!enabled) return undefined;
    const handleData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      if (![externalActivityInputTopic, externalActivityCursorTopic, externalActivityHostTopic].includes(topic ?? "")) return;
      let decoded: unknown;
      try { decoded = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
      const message = parseExternalActivityMessage(decoded);
      if (!message || !participant) return;

      if (message.type === "REQUEST_STATE" && isHost) {
        const current = activeRef.current;
        if (current) {
          broadcastState(current);
        } else {
          void publish({ version: 1, type: "HOST_IDLE", sessionId: "current", blockId: "current" }, externalActivityHostTopic, true);
        }
        return;
      }
      if (message.type === "REQUEST_OPEN" && isHost) {
        void startHostSession(message.blockId, message.sessionId);
        return;
      }
      if (message.type === "REQUEST_CLOSE" && isHost && activeRef.current?.sessionId === message.sessionId) {
        void stopHostSession();
        return;
      }
      if (message.type === "INPUT" && isHost && message.input && activeRef.current?.sessionId === message.sessionId) {
        dispatchParticipantInput({
          blockId: message.blockId,
          eventId: message.eventId!,
          input: message.input,
          sessionId: message.sessionId,
        });
        return;
      }
      if (message.type === "INPUT_RESULT" && !isHost && message.result && activeRef.current?.sessionId === message.sessionId) {
        settleInput(message.eventId!, message.result, "livekit");
        return;
      }
      if (message.type === "CURSOR" && message.cursor && activeRef.current?.sessionId === message.sessionId) {
        setCursorsByIdentity((current) => ({
          ...current,
          [participant.identity]: {
            identity: participant.identity,
            name: message.cursor?.name || participant.name || participant.identity,
            color: message.cursor?.color || "#ff5c00",
            x: message.cursor!.x,
            y: message.cursor!.y,
          },
        }));
        return;
      }
      if (message.type === "STOPPED") {
        if (!participantCanHostExternalActivity(participant.metadata, participant.identity, trustedHostIdentity)) return;
        stateResponseReceivedRef.current = true;
        const current = activeRef.current;
        if (
          current
          && (!current.hostIdentity || current.hostIdentity === participant.identity)
          && (current.sessionId === message.sessionId || (!current.hostIdentity && current.phase === "REQUESTED"))
        ) {
          // A request published before the host joined is not replayed by LiveKit. The
          // trusted host's stop is authoritative even when it belongs to another session.
          if (!current.hostIdentity && current.phase === "REQUESTED") clearRemoteSession();
          else clearRemoteSession(message.sessionId);
        }
        return;
      }
      if (message.type === "HOST_IDLE") {
        if (!participantCanHostExternalActivity(participant.metadata, participant.identity, trustedHostIdentity)) return;
        stateResponseReceivedRef.current = true;
        const current = activeRef.current;
        if (message.sessionId === "current") clearRemoteSession();
        else if (current?.sessionId === message.sessionId) clearRemoteSession(message.sessionId);
        else if (!current?.hostIdentity && current?.phase === "REQUESTED") clearRemoteSession();
        return;
      }
      if (message.type === "HOST_STATE" && message.phase) {
        if (!participantCanHostExternalActivity(participant.metadata, participant.identity, trustedHostIdentity)) return;
        stateResponseReceivedRef.current = true;
        const current = activeRef.current;
        if (current?.hostIdentity && current.hostIdentity !== participant.identity) return;
        const nextState: ExternalActivityState = {
          blockId: message.blockId,
          sessionId: message.sessionId,
          hostIdentity: participant.identity,
          phase: message.phase,
          studentsLocked: Boolean(message.studentsLocked),
          errorCode: message.errorCode,
          visible: message.visible !== false,
          dragInput: message.dragInput === true,
        };
        activeRef.current = nextState;
        setActive(nextState);
      }
    };
    room.on(RoomEvent.DataReceived, handleData);
    return () => { room.off(RoomEvent.DataReceived, handleData); };
  }, [clearRemoteSession, dispatchParticipantInput, enabled, isHost, room, settleInput, startHostSession, stopHostSession, trustedHostIdentity]);

  useEffect(() => {
    if (!enabled || !realtime) return undefined;
    return realtime.acquire((message) => {
      const current = activeRef.current;
      if (!current || current.sessionId !== message.sessionId || current.blockId !== message.blockId) return;
      if (message.kind === "external-input") {
        if (!isHost) return;
        dispatchParticipantInput(message);
        return;
      }
      if (message.kind === "external-result") {
        if (!isHost) settleInput(message.eventId, message.result, "fast-lane");
        return;
      }
      if (
        Number.isFinite(message.x)
        && Number.isFinite(message.y)
        && message.x >= 0
        && message.x <= 1
        && message.y >= 0
        && message.y <= 1
      ) {
        setCursorsByIdentity((currentCursors) => ({
          ...currentCursors,
          [message.identity]: {
            identity: message.identity,
            name: message.name || message.identity,
            color: message.color || "#ff5c00",
            x: message.x,
            y: message.y,
          },
        }));
      }
    });
  }, [dispatchParticipantInput, enabled, isHost, realtime, settleInput]);

  useEffect(() => {
    if (!enabled) return undefined;
    const announceOrRequestState = () => {
      if (isHost) {
        const current = activeRef.current;
        if (current) broadcastState(current);
        else void publish({ version: 1, type: "HOST_IDLE", sessionId: "current", blockId: "current" }, externalActivityHostTopic, true);
      } else {
        stateResponseReceivedRef.current = false;
        void publish({ version: 1, type: "REQUEST_STATE", sessionId: "current", blockId: "current" }, externalActivityHostTopic, true);
      }
    };
    let retryCount = 0;
    const retryTimer = isHost ? null : window.setInterval(() => {
      if (stateResponseReceivedRef.current || retryCount >= 5) {
        if (retryTimer !== null) window.clearInterval(retryTimer);
        return;
      }
      if (!roomAcceptsData(room.state)) return;
      retryCount += 1;
      void publish({ version: 1, type: "REQUEST_STATE", sessionId: "current", blockId: "current" }, externalActivityHostTopic, true);
    }, 1_000);
    const handleParticipantDisconnected = (participant: RemoteParticipant) => {
      if (activeRef.current?.hostIdentity !== participant.identity) return;
      clearRemoteSession();
      stateResponseReceivedRef.current = false;
    };
    room.on(RoomEvent.Connected, announceOrRequestState);
    room.on(RoomEvent.ParticipantConnected, announceOrRequestState);
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    room.on(RoomEvent.Reconnected, announceOrRequestState);
    announceOrRequestState();
    return () => {
      if (retryTimer !== null) window.clearInterval(retryTimer);
      room.off(RoomEvent.Connected, announceOrRequestState);
      room.off(RoomEvent.ParticipantConnected, announceOrRequestState);
      room.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
      room.off(RoomEvent.Reconnected, announceOrRequestState);
    };
  }, [broadcastState, clearRemoteSession, enabled, isHost, publish, room]);

  useEffect(() => {
    if (!enabled || isHost) return undefined;
    const discoverPublishedSession = () => {
      const current = activeRef.current;
      for (const participant of room.remoteParticipants.values()) {
        if (!participantCanHostExternalActivity(participant.metadata, participant.identity, trustedHostIdentity)) continue;
        for (const publication of participant.trackPublications.values()) {
          const sessionId = externalActivitySessionIdFromTrackName(publication.trackName);
          if (!sessionId || !publication.trackName.endsWith("-video")) continue;
          if (current?.hostIdentity && current.hostIdentity !== participant.identity) continue;
          if (
            current
            && current.sessionId !== sessionId
            && (current.hostIdentity || current.phase !== "REQUESTED")
          ) continue;
          const block = blocksRef.current.find((candidate): candidate is ExternalActivityBlock => (
            candidate.id === current?.blockId
            && candidate.type === "externalActivity"
            && Boolean(candidate.url?.trim())
          )) ?? blocksRef.current.find((candidate): candidate is ExternalActivityBlock => (
            candidate.type === "externalActivity" && Boolean(candidate.url?.trim())
          ));
          if (!block) return;
          if (!publication.track?.mediaStreamTrack) {
            publication.setSubscribed(true);
            continue;
          }
          // The track proves only that the session is active. Lock, visibility and drag support come
          // from the host state, so keep what is known and ask for it when nothing is.
          const known = current?.sessionId === sessionId && current.hostIdentity ? current : null;
          const discovered: ExternalActivityState = {
            blockId: block.id,
            sessionId,
            hostIdentity: participant.identity,
            phase: "ACTIVE",
            studentsLocked: known?.studentsLocked ?? false,
            visible: known?.visible ?? true,
            ...(known?.dragInput === undefined ? {} : { dragInput: known.dragInput }),
          };
          if (!known) {
            void publish({ version: 1, type: "REQUEST_STATE", sessionId: "current", blockId: "current" }, externalActivityHostTopic, true);
          }
          stateResponseReceivedRef.current = true;
          activeRef.current = discovered;
          setActive(discovered);
          return;
        }
      }
    };
    discoverPublishedSession();
    room.on(RoomEvent.TrackPublished, discoverPublishedSession);
    room.on(RoomEvent.TrackSubscribed, discoverPublishedSession);
    return () => {
      room.off(RoomEvent.TrackPublished, discoverPublishedSession);
      room.off(RoomEvent.TrackSubscribed, discoverPublishedSession);
    };
  }, [enabled, isHost, publish, room, trustedHostIdentity]);

  useEffect(() => {
    if (!enabled || !isHost) return undefined;
    const handleExtensionEvent = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin || event.data?.channel !== externalActivityExtensionChannel) return;
      if (parseExtensionReady(event.data.event) !== null) {
        bridgeSeenRef.current = true;
        return;
      }
      const current = activeRef.current;
      if (!current) return;
      const extensionEvent = parseExtensionEvent(event.data.event, current.sessionId);
      if (!extensionEvent) return;
      const awaitingAcknowledgement = current.phase === "OPENING_PROVIDER"
        // A slow extension can acknowledge after the detection window; recover the same session.
        || (current.phase === "ERROR" && current.errorCode === "EXTENSION_NOT_DETECTED");
      if (extensionEvent.type === "AWAITING_ACTION" && awaitingAcknowledgement) {
        bridgeSeenRef.current = true;
        clearTimers();
        sendFrameAspectRef.current = extensionSupportsFrameAspect(extensionEvent.extensionVersion);
        const { errorCode: _previousError, ...settled } = current;
        broadcastState(extensionSupportsTrustedInput(extensionEvent.extensionVersion)
          ? { ...settled, phase: "AWAITING_ACTION", dragInput: extensionSupportsDragPath(extensionEvent.extensionVersion) }
          : { ...settled, phase: "ERROR", errorCode: "EXTENSION_UPDATE_REQUIRED" });
      } else if (extensionEvent.type === "CAPTURE_READY") {
        const generation = sessionGenerationRef.current;
        if (extensionTimerRef.current !== null) window.clearTimeout(extensionTimerRef.current);
        extensionTimerRef.current = null;
        const next = { ...current, phase: "STARTING" as const };
        broadcastState(next);
        void consumeCapture(String(extensionEvent.streamId), current.sessionId)
          .then(async (stream) => {
            if (!isCurrentExternalActivityCapture(
              generation,
              current.sessionId,
              sessionGenerationRef.current,
              activeRef.current,
            )) {
              stream.getTracks().forEach((track) => track.stop());
              return;
            }
            localStreamRef.current = stream;
            setMediaStream(stream);
            const video = stream.getVideoTracks()[0];
            const audio = stream.getAudioTracks()[0];
            if (video) {
              video.contentHint = externalActivityVideoContentHint;
              await room.localParticipant.publishTrack(video, {
                ...externalActivityVideoPublishOptions,
                name: externalActivityTrackName(current.sessionId, "video"),
                source: Track.Source.ScreenShare,
              });
            }
            if (!isCurrentExternalActivityCapture(
              generation,
              current.sessionId,
              sessionGenerationRef.current,
              activeRef.current,
            )) {
              await unpublishLocalStream();
              return;
            }
            if (audio) {
              await room.localParticipant.publishTrack(audio, { name: externalActivityTrackName(current.sessionId, "audio"), source: Track.Source.ScreenShareAudio });
              stopLocalAudioRef.current?.();
              stopLocalAudioRef.current = playExternalActivityAudioLocally(audio);
            }
            if (!isCurrentExternalActivityCapture(
              generation,
              current.sessionId,
              sessionGenerationRef.current,
              activeRef.current,
            )) {
              await unpublishLocalStream();
              return;
            }
            if (extensionTimerRef.current !== null) window.clearTimeout(extensionTimerRef.current);
            broadcastState({ ...next, phase: "ACTIVE" });
          })
          .catch((error: unknown) => {
            if (isCurrentExternalActivityCapture(
              generation,
              current.sessionId,
              sessionGenerationRef.current,
              activeRef.current,
            )) {
              broadcastState({ ...next, phase: "ERROR", errorCode: externalActivityCaptureErrorCode(error) });
            }
          });
      } else if (extensionEvent.type === "INPUT_RESULT") {
        const eventId = String(extensionEvent.eventId);
        if (bestEffortEventsRef.current.delete(eventId)) return;
        const result = extensionEvent.result as ExternalActivityInputResultCode;
        const pending = pendingInputsRef.current.get(eventId);
        inputResultsRef.current.set(eventId, result);
        settleInput(eventId, result, pending?.transport);
        if (result === "DISPATCHED") scheduleFrameRefresh();
        if (pending?.origin === "participant") {
          broadcastInputResult(current.blockId, current.sessionId, eventId, result);
        }
      } else if (["TAB_CLOSED", "DEBUGGER_DETACHED", "ERROR"].includes(String(extensionEvent.type))) {
        clearTimers();
        broadcastState({
          ...current,
          phase: "ERROR",
          errorCode: externalActivityExtensionErrorCode(extensionEvent.type, extensionEvent.error),
        });
      }
    };
    window.addEventListener("message", handleExtensionEvent);
    return () => window.removeEventListener("message", handleExtensionEvent);
  }, [broadcastInputResult, broadcastState, enabled, isHost, room.localParticipant, settleInput, unpublishLocalStream]);

  useEffect(() => {
    if (!enabled || isHost || !active) return undefined;
    const observedTracks = new Set<MediaStreamTrack>();
    const matchingRemoteTracks = (excludedTrack?: MediaStreamTrack, excludedPublication?: RemoteTrackPublication) => {
      const tracks: Array<{ track: MediaStreamTrack; video: boolean }> = [];
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) {
          if (publication === excludedPublication) continue;
          if (!publication.trackName?.startsWith(`${externalActivityTrackPrefix}${active.sessionId}-`)) continue;
          const track = publication.track?.mediaStreamTrack;
          if (!track || track === excludedTrack || track.readyState === "ended") continue;
          tracks.push({ track, video: publication.trackName.endsWith("-video") });
        }
      }
      return tracks;
    };
    const updateRemoteStream = (excludedTrack?: MediaStreamTrack, excludedPublication?: RemoteTrackPublication) => {
      const matches = matchingRemoteTracks(excludedTrack, excludedPublication);
      if (matches.some(({ video }) => video)) {
        clearRemoteTrackLossTimer();
        remoteTrackSeenSessionRef.current = active.sessionId;
        for (const { track } of matches) {
          if (observedTracks.has(track) || typeof track.addEventListener !== "function") continue;
          observedTracks.add(track);
          track.addEventListener("ended", handleTrackEnded, { once: true });
        }
        setMediaStream(new MediaStream(matches.map(({ track }) => track)));
        return;
      }
      setMediaStream(null);
      if (
        remoteTrackSeenSessionRef.current !== active.sessionId
        || remoteTrackLossTimerRef.current !== null
      ) {
        return;
      }
      void publish({
        version: 1,
        type: "REQUEST_STATE",
        sessionId: active.sessionId,
        blockId: active.blockId,
      }, externalActivityHostTopic, true);
      remoteTrackLossTimerRef.current = window.setTimeout(() => {
        remoteTrackLossTimerRef.current = null;
        if (
          activeRef.current?.sessionId === active.sessionId
          && !matchingRemoteTracks(excludedTrack, excludedPublication).some(({ video }) => video)
        ) {
          clearRemoteSession(active.sessionId);
        }
      }, 1_000);
    };
    const handleTrackEnded = (event: Event) => updateRemoteStream(event.currentTarget as MediaStreamTrack);
    const handleTrackSubscribed = () => updateRemoteStream();
    const handleTrackUnsubscribed = (track: RemoteTrack) => updateRemoteStream(track.mediaStreamTrack);
    const handleTrackUnpublished = (publication: RemoteTrackPublication) => {
      if (!publication.trackName?.startsWith(`${externalActivityTrackPrefix}${active.sessionId}-`)) return;
      updateRemoteStream(publication.track?.mediaStreamTrack, publication);
    };
    updateRemoteStream();
    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    room.on(RoomEvent.TrackUnpublished, handleTrackUnpublished);
    return () => {
      room.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
      room.off(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
      room.off(RoomEvent.TrackUnpublished, handleTrackUnpublished);
      observedTracks.forEach((track) => track.removeEventListener?.("ended", handleTrackEnded));
      clearRemoteTrackLossTimer();
    };
  }, [active?.blockId, active?.sessionId, clearRemoteSession, clearRemoteTrackLossTimer, enabled, isHost, publish, room]);

  useEffect(() => () => {
    clearTimers();
    clearInputTimers();
    clearRemoteTrackLossTimer();
    if (isHost) void stopHostSession();
  }, [clearInputTimers, clearRemoteTrackLossTimer, clearTimers, isHost, stopHostSession]);

  const open = useCallback((block: MaterialEditorBlock) => {
    if (suspendedRef.current) return;
    if (block.type !== "externalActivity" || !block.url) return;
    const sessionId = crypto.randomUUID();
    if (!enabled) {
      const unavailable: ExternalActivityState = {
        blockId: block.id,
        sessionId,
        hostIdentity: isHost ? room.localParticipant.identity : null,
        phase: "ERROR",
        studentsLocked: false,
        errorCode: "FEATURE_UNAVAILABLE",
        visible: true,
      };
      activeRef.current = unavailable;
      setActive(unavailable);
      return;
    }
    if (isHost) {
      void startHostSession(block.id, sessionId);
    } else {
      const requested: ExternalActivityState = { blockId: block.id, sessionId, hostIdentity: null, phase: "REQUESTED", studentsLocked: false, visible: true };
      activeRef.current = requested;
      setActive(requested);
      void publish({ version: 1, type: "REQUEST_OPEN", sessionId, blockId: block.id }, externalActivityHostTopic, true);
    }
  }, [enabled, isHost, publish, room.localParticipant.identity, startHostSession]);

  const retry = useCallback(() => {
    const current = activeRef.current;
    if (!current || !isHost || !enabled) return;
    void startHostSession(current.blockId, crypto.randomUUID());
  }, [enabled, isHost, startHostSession]);

  const returnToLesson = useCallback(() => {
    if (isHost) {
      void stopHostSession();
    } else {
      clearRemoteSession();
    }
  }, [clearRemoteSession, isHost, stopHostSession]);

  const sendInput = useCallback((surfaceInput: ExternalActivityInput) => {
    if (suspendedRef.current) return;
    const input = externalActivityWireInput(surfaceInput);
    const current = activeRef.current;
    if (!current || current.phase !== "ACTIVE") return;
    const eventId = crypto.randomUUID();
    if (input.type === "pointer" && input.action === "move") {
      if (!current.dragInput) return;
      if (isHost) {
        const nonce = extensionNonceRef.current;
        if (!nonce) return;
        rememberBestEffort(eventId);
        postExtensionCommand({ version: 1, type: "INPUT", sessionId: current.sessionId, nonce, eventId, input });
        return;
      }
      const sent = realtime?.publish({
        blockId: current.blockId,
        eventId,
        input,
        kind: "external-input",
        sessionId: current.sessionId,
      }) === true;
      if (!sent) {
        void publish(
          { version: 1, type: "INPUT", sessionId: current.sessionId, blockId: current.blockId, eventId, input },
          externalActivityInputTopic,
          externalActivityInputReliable(input),
        );
      }
      return;
    }
    const ackTimer = window.setTimeout(() => {
      const pending = pendingInputsRef.current.get(eventId);
      settleInput(eventId, "ACK_TIMEOUT", pending?.transport);
    }, 2_500);
    if (isHost) {
      const nonce = extensionNonceRef.current;
      pendingInputsRef.current.set(eventId, { ackTimer, origin: "local", transport: "local" });
      if (nonce) {
        postExtensionCommand({ version: 1, type: "INPUT", sessionId: current.sessionId, nonce, eventId, input });
      } else {
        settleInput(eventId, "STALE_SESSION", "local");
      }
    } else {
      const message = {
        blockId: current.blockId,
        eventId,
        input,
        kind: "external-input",
        sessionId: current.sessionId,
      } as const;
      const fastLaneSent = realtime?.publish(message) === true;
      const pending = {
        ackTimer,
        origin: "participant" as const,
        transport: fastLaneSent ? "fast-lane" as const : "livekit" as const,
        fallbackTimer: undefined as number | undefined,
      };
      pendingInputsRef.current.set(eventId, pending);
      const sendLiveKitFallback = () => {
        const currentPending = pendingInputsRef.current.get(eventId);
        if (!currentPending) return;
        currentPending.transport = "livekit";
        void publish(
          { version: 1, type: "INPUT", sessionId: current.sessionId, blockId: current.blockId, eventId, input },
          externalActivityInputTopic,
          externalActivityInputReliable(input),
        );
      };
      if (fastLaneSent) {
        pending.fallbackTimer = window.setTimeout(sendLiveKitFallback, 700);
      } else {
        sendLiveKitFallback();
      }
    }
  }, [isHost, postExtensionCommand, publish, realtime, rememberBestEffort, settleInput]);

  const sendCursor = useCallback((x: number, y: number) => {
    const current = activeRef.current;
    if (!current || current.phase !== "ACTIVE") return;
    const color = externalActivityCursorColor(participantColor, isHost);
    if (realtime?.publish({
      blockId: current.blockId,
      color,
      identity: room.localParticipant.identity,
      kind: "external-cursor",
      name: participantName,
      sessionId: current.sessionId,
      x,
      y,
    })) return;
    void publish({
      version: 1,
      type: "CURSOR",
      sessionId: current.sessionId,
      blockId: current.blockId,
      cursor: { x, y, name: participantName, color },
    }, externalActivityCursorTopic, false);
  }, [isHost, participantColor, participantName, publish, realtime, room.localParticipant.identity]);

  const reload = useCallback(() => {
    const current = activeRef.current;
    const nonce = extensionNonceRef.current;
    if (current && nonce && isHost) postExtensionCommand({ version: 1, type: "RELOAD", sessionId: current.sessionId, nonce });
  }, [isHost, postExtensionCommand]);

  return useMemo(() => ({
    active,
    cursors: Object.values(cursorsByIdentity),
    diagnostics: diagnosticFailures,
    exportDiagnostics: diagnosticsRef.current.exportJson,
    isHost,
    inputStatus,
    mediaStream,
    open,
    reload,
    retry,
    returnToLesson,
    sendCursor,
    sendInput: sendInput as MaterialExternalActivitySync["sendInput"],
  }), [active, cursorsByIdentity, diagnosticFailures, inputStatus, isHost, mediaStream, open, reload, retry, returnToLesson, sendCursor, sendInput]);
}

async function consumeCapture(streamId: string, sessionId: string): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getUserMedia(externalActivityCaptureConstraints(streamId));
  if (!stream.getVideoTracks().length) throw new Error(`CAPTURE_WITHOUT_VIDEO:${sessionId}`);
  return stream;
}
