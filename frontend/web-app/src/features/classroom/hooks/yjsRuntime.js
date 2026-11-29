/* global Blob, TextDecoder, TextEncoder, WebSocket, window */

import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import {
  estimateAnnotationTextSize,
  shouldRestoreAnnotationTextAutosize,
} from "../model/annotation";
import { isMaterialViewportNewer } from "../model/materialViewport";

const messageSync = 0;
const messageAwareness = 1;
const messageEphemeral = 2;
// Type 3 carries distinct JSON envelopes: viewport commands or game stop/results.
const messageMaterialViewport = 3;
const messageHtmlGameLifecycle = 3;
const annotationElementKinds = new Set([
  "arrow",
  "ellipse",
  "line",
  "mindMapNode",
  "rectangle",
  "stickyNote",
  "stroke",
  "text",
]);

export function createYjsWorkspaceRuntime({
  color,
  additionalSnapshot,
  onAnnotationChange,
  onHtmlGameEffectsChange,
  onHtmlGameInputsChange,
  onHtmlGamePatchesChange = () => undefined,
  onHtmlGamePresentationChange = () => undefined,
  onHtmlGameLifecycleChange = () => undefined,
  onHtmlGameSdkMessage = () => undefined,
  onHtmlGameSdkActionsChange = () => undefined,
  onHtmlGameSdkCheckpointsChange = () => undefined,
  onHtmlGameSdkEffectsChange = () => undefined,
  onHtmlGameSdkRequestsChange = () => undefined,
  onHtmlGameSnapshotsChange,
  onMaterialAnswersChange = () => undefined,
  onMaterialViewportChange = () => undefined,
  onVideoPlaybackChange = () => undefined,
  onAnnotationUndoStateChange = () => undefined,
  onDocumentUpdate,
  onParticipantsChange,
  onTextChange,
  participantName,
  snapshot,
}) {
  const ydoc = new Y.Doc();
  applyPersistedSnapshot(ydoc, snapshot);
  applyPersistedSnapshot(ydoc, additionalSnapshot);
  const ytext = ydoc.getText("workspace");
  const yannotations = ydoc.getMap("annotations");
  const yhtmlGameSnapshots = ydoc.getMap("htmlGameSnapshots");
  const yhtmlGameInputs = ydoc.getArray("htmlGameInputs");
  const yhtmlGameEffects = ydoc.getArray("htmlGameEffects");
  const yhtmlGameSdkCheckpoints = ydoc.getMap("htmlGameSdkCheckpoints");
  const yhtmlGamePresentation = ydoc.getMap("htmlGamePresentation");
  const yhtmlGameStoppedRuns = ydoc.getMap("htmlGameStoppedRuns");
  const pendingGameStops = new Map();
  let gameStopSupported = false;
  const ymaterialAnswerFields = ydoc.getMap("materialAnswerFields");
  const ymaterialViewport = ydoc.getMap("materialViewport");
  const awareness = new awarenessProtocol.Awareness(ydoc);
  const localAnnotationOrigin = {};
  const annotationUndoManager = new Y.UndoManager(yannotations, {
    captureTimeout: 500,
    trackedOrigins: new Set([localAnnotationOrigin]),
  });
  let socket = null;
  let disposed = false;
  let materialViewportState = null;
  let videoPlaybackStates = {};
  let transientHtmlGameInputs = yhtmlGameInputs.toArray();
  let transientHtmlGameEffects = yhtmlGameEffects.toArray();
  let transientHtmlGamePatches = [];
  let transientHtmlGameSdkActions = [];
  let transientHtmlGameSdkEffects = [];
  let transientHtmlGameSdkRequests = [];
  const pendingEphemeralMessages = new Map();
  const seenEphemeralKeys = new Set([
    ...transientHtmlGameInputs.map(input => ephemeralKey("html-game-input", input)),
    ...transientHtmlGameEffects.map(effect => ephemeralKey("html-game-effect", effect)),
  ].filter(Boolean));

  const updateLocalText = () => {
    if (!disposed) {
      onTextChange(ytext.toString());
    }
  };
  const updateLocalAnnotations = () => {
    if (!disposed) {
      onAnnotationChange(annotationElementsFromMap(yannotations));
    }
  };
  const updateHtmlGameLifecycle = () => {
    if (disposed) return;
    pendingGameStops.forEach((request, blockId) => {
      if (yhtmlGameStoppedRuns.get(request.runId) === blockId) pendingGameStops.delete(blockId);
    });
    onHtmlGameLifecycleChange({
      stoppedRuns: Object.fromEntries(yhtmlGameStoppedRuns.entries()),
      requests: Object.fromEntries(pendingGameStops.entries()),
    });
  };
  const sendGameStop = (request) => {
    if (!gameStopSupported || !isSocketOpen(socket)) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageHtmlGameLifecycle);
    encoding.writeVarString(encoder, JSON.stringify({ type: "stop", blockId: request.blockId, runId: request.runId, launchId: request.launchId }));
    socket.send(encoding.toUint8Array(encoder));
  };
  const receiveGameLifecycle = (message) => {
    if (message?.type === "hello" && message.version === 1) {
      gameStopSupported = true;
      pendingGameStops.forEach(sendGameStop);
    } else if (message?.type === "result") {
      const pending = pendingGameStops.get(message.blockId);
      if (pending?.runId === message.runId) {
        if (message.result === "stopped" || (message.result === "stale" && yhtmlGamePresentation.get("launchId") !== pending.launchId)) pendingGameStops.delete(message.blockId);
        else if (message.result === "incompatible") pendingGameStops.set(message.blockId, { ...pending, phase: "incompatible" });
      }
    }
    updateHtmlGameLifecycle();
  };
  const updateHtmlGameSnapshots = () => {
    if (!disposed) onHtmlGameSnapshotsChange(Object.fromEntries(Array.from(yhtmlGameSnapshots.entries()).filter(([, value]) => !yhtmlGameStoppedRuns.has(value?.runId))));
  };
  const updateHtmlGameInputs = () => {
    if (!disposed) {
      transientHtmlGameInputs = mergeBoundedById(
        yhtmlGameInputs.toArray(),
        transientHtmlGameInputs,
        200,
      );
      onHtmlGameInputsChange(transientHtmlGameInputs);
    }
  };
  const updateHtmlGameEffects = () => {
    if (!disposed) {
      transientHtmlGameEffects = mergeBoundedById(
        yhtmlGameEffects.toArray(),
        transientHtmlGameEffects,
        120,
      );
      onHtmlGameEffectsChange(transientHtmlGameEffects);
    }
  };
  const updateHtmlGameSdkCheckpoints = () => {
    if (!disposed) {
      onHtmlGameSdkCheckpointsChange(Object.fromEntries(Array.from(yhtmlGameSdkCheckpoints.entries()).filter(([, value]) => !yhtmlGameStoppedRuns.has(value?.runId))));
    }
  };
  const applyEphemeralMessage = (message) => {
    const key = ephemeralKey(message?.kind, message?.payload);
    if (!key || yhtmlGameStoppedRuns.has(message?.payload?.runId)) return;
    // A replica can receive the original before its iframe attaches or before a
    // missing revision. The SDK session decides which ordered revisions it applied.
    if (message.kind === "html-game-sdk-action") {
      onHtmlGameSdkMessage({ action: message.payload, kind: "ordered-action" });
    }
    if (seenEphemeralKeys.has(key)) return;
    seenEphemeralKeys.add(key);
    if (seenEphemeralKeys.size > 500) {
      const oldest = seenEphemeralKeys.values().next().value;
      if (oldest) seenEphemeralKeys.delete(oldest);
    }
    if (message.kind === "html-game-input") {
      transientHtmlGameInputs = appendBounded(transientHtmlGameInputs, message.payload, 200);
      onHtmlGameInputsChange(transientHtmlGameInputs);
    } else if (message.kind === "html-game-effect") {
      transientHtmlGameEffects = appendBounded(transientHtmlGameEffects, message.payload, 120);
      onHtmlGameEffectsChange(transientHtmlGameEffects);
    } else if (message.kind === "html-game-patch") {
      transientHtmlGamePatches = appendBounded(transientHtmlGamePatches, message.payload, 120);
      onHtmlGamePatchesChange(transientHtmlGamePatches);
    } else if (message.kind === "html-game-sdk-request") {
      transientHtmlGameSdkRequests = appendBounded(transientHtmlGameSdkRequests, message.payload, 200);
      onHtmlGameSdkRequestsChange(transientHtmlGameSdkRequests);
      onHtmlGameSdkMessage({ kind: "action-request", request: message.payload });
    } else if (message.kind === "html-game-sdk-action") {
      transientHtmlGameSdkActions = appendBounded(transientHtmlGameSdkActions, message.payload, 200);
      onHtmlGameSdkActionsChange(transientHtmlGameSdkActions);
    } else if (message.kind === "html-game-sdk-effect") {
      transientHtmlGameSdkEffects = appendBounded(transientHtmlGameSdkEffects, message.payload, 120);
      onHtmlGameSdkEffectsChange(transientHtmlGameSdkEffects);
      onHtmlGameSdkMessage({ effect: message.payload, kind: "effect" });
    } else if (message.kind === "html-game-sdk-control" && (message.payload.kind === "resume" || message.payload.kind === "recovery-required")) {
      onHtmlGameSdkMessage(message.payload);
    }
  };
  const publishEphemeral = (kind, payload) => {
    const key = ephemeralKey(kind, payload);
    if (!key) return;
    applyEphemeralMessage({ kind, payload });
    pendingEphemeralMessages.set(key, { kind, payload });
    while (pendingEphemeralMessages.size > 200) {
      pendingEphemeralMessages.delete(pendingEphemeralMessages.keys().next().value);
    }
    sendEphemeralMessage(socket, { kind, payload });
  };
  const updateHtmlGamePresentation = () => {
    if (!disposed) onHtmlGamePresentationChange(asString(yhtmlGamePresentation.get("activeBlockId")) || null, asString(yhtmlGamePresentation.get("launchId")) || null);
  };
  const updateMaterialAnswers = () => {
    if (!disposed) onMaterialAnswersChange(materialAnswersFromFields(ymaterialAnswerFields));
  };
  const updateMaterialViewport = () => {
    if (disposed) return;
    const persisted = normalizeMaterialViewport(ymaterialViewport.get("state"));
    if (isMaterialViewportNewer(persisted, materialViewportState)) {
      materialViewportState = persisted;
      onMaterialViewportChange(materialViewportState);
      awareness.setLocalStateField("materialViewport", materialViewportState);
    }
  };
  const updateAnnotationUndoState = () => {
    if (!disposed) {
      onAnnotationUndoStateChange({
        canRedo: annotationUndoManager.redoStack.length > 0,
        canUndo: annotationUndoManager.undoStack.length > 0,
      });
    }
  };
  const updateVideoPlayback = () => {
    if (disposed) return;
    videoPlaybackStates = latestVideoPlaybackStates(awareness, videoPlaybackStates);
    onVideoPlaybackChange(videoPlaybackStates);
  };
  const syncUpdateHandler = (update, origin) => {
    onDocumentUpdate?.(update, !socket || origin !== socket);
    if (origin !== socket) {
      sendSyncUpdate(socket, update);
    }
  };
  const awarenessUpdateHandler = (changes, origin) => {
    updateParticipants(awareness, onParticipantsChange);
    updateVideoPlayback();
    const latestViewport = latestMaterialViewport(awareness, materialViewportState);
    if (isMaterialViewportNewer(latestViewport, materialViewportState)) {
      materialViewportState = latestViewport;
      onMaterialViewportChange(materialViewportState);
      const localViewport = normalizeMaterialViewport(awareness.getLocalState()?.materialViewport);
      if (isMaterialViewportNewer(materialViewportState, localViewport)) {
        awareness.setLocalStateField("materialViewport", materialViewportState);
      }
    }
    if (origin !== socket) {
      sendAwarenessUpdate(socket, awareness, [
        ...changes.added,
        ...changes.updated,
        ...changes.removed,
      ]);
    }
  };

  ytext.observe(updateLocalText);
  yannotations.observeDeep(updateLocalAnnotations);
  yhtmlGameSnapshots.observe(updateHtmlGameSnapshots);
  yhtmlGameInputs.observe(updateHtmlGameInputs);
  yhtmlGameEffects.observe(updateHtmlGameEffects);
  yhtmlGameSdkCheckpoints.observe(updateHtmlGameSdkCheckpoints);
  yhtmlGamePresentation.observe(updateHtmlGamePresentation);
  yhtmlGameStoppedRuns.observe(updateHtmlGameLifecycle);
  ymaterialAnswerFields.observe(updateMaterialAnswers);
  ymaterialViewport.observe(updateMaterialViewport);
  ydoc.on("update", syncUpdateHandler);
  awareness.on("update", awarenessUpdateHandler);
  annotationUndoManager.on("stack-item-added", updateAnnotationUndoState);
  annotationUndoManager.on("stack-item-popped", updateAnnotationUndoState);
  annotationUndoManager.on("stack-cleared", updateAnnotationUndoState);
  annotationUndoManager.on("stack-item-updated", updateAnnotationUndoState);
  awareness.setLocalState({
    cursor: null,
    exerciseInteraction: null,
    htmlGameAuthorities: {},
    htmlGameStopVersion: 1,
    materialViewport: materialViewportState,
    videoPlayback: {},
    user: { color, name: participantName },
  });
  updateLocalText();
  updateLocalAnnotations();
  updateHtmlGameLifecycle();
  updateHtmlGameSnapshots();
  updateHtmlGameInputs();
  updateHtmlGameEffects();
  updateHtmlGameSdkCheckpoints();
  onHtmlGamePatchesChange(transientHtmlGamePatches);
  onHtmlGameSdkActionsChange(transientHtmlGameSdkActions);
  onHtmlGameSdkEffectsChange(transientHtmlGameSdkEffects);
  onHtmlGameSdkRequestsChange(transientHtmlGameSdkRequests);
  updateHtmlGamePresentation();
  updateMaterialAnswers();
  updateMaterialViewport();
  updateAnnotationUndoState();
  updateVideoPlayback();

  return {
    applyAnnotationChanges({ deleteIds, upserts }) {
      const nextElements = normalizeAnnotationElements(upserts);
      ydoc.transact(() => {
        deleteIds.forEach((id) => yannotations.delete(id));
        nextElements.forEach((element) => writeAnnotationElement(yannotations, element));
      }, localAnnotationOrigin);
    },
    destroy() {
      disposed = true;
      socket = null;
      awareness.destroy();
      annotationUndoManager.destroy();
      ytext.unobserve(updateLocalText);
      yannotations.unobserveDeep(updateLocalAnnotations);
      yhtmlGameSnapshots.unobserve(updateHtmlGameSnapshots);
      yhtmlGameInputs.unobserve(updateHtmlGameInputs);
      yhtmlGameEffects.unobserve(updateHtmlGameEffects);
      yhtmlGameSdkCheckpoints.unobserve(updateHtmlGameSdkCheckpoints);
      yhtmlGamePresentation.unobserve(updateHtmlGamePresentation);
      yhtmlGameStoppedRuns.unobserve(updateHtmlGameLifecycle);
      ymaterialAnswerFields.unobserve(updateMaterialAnswers);
      ymaterialViewport.unobserve(updateMaterialViewport);
      ydoc.off("update", syncUpdateHandler);
      ydoc.destroy();
      onParticipantsChange([]);
    },
    getClientId() {
      return ydoc.clientID;
    },
    getText() {
      return ytext.toString();
    },
    publishHtmlGameEffect(effect) {
      publishEphemeral("html-game-effect", effect);
    },
    publishHtmlGameInput(event) {
      publishEphemeral("html-game-input", event);
    },
    publishHtmlGamePatch(patch) {
      publishEphemeral("html-game-patch", patch);
    },
    publishHtmlGameSdkAction(action) {
      publishEphemeral("html-game-sdk-action", action);
    },
    publishHtmlGameSdkEffect(effect) {
      publishEphemeral("html-game-sdk-effect", effect);
    },
    publishHtmlGameSdkControl(message) {
      publishEphemeral("html-game-sdk-control", { ...message, id: globalThis.crypto.randomUUID(), at: Date.now() });
    },
    publishHtmlGameSdkRequest(request) {
      publishEphemeral("html-game-sdk-request", request);
    },
    redoAnnotation() {
      annotationUndoManager.redo();
    },
    separateAnnotationHistory() {
      annotationUndoManager.stopCapturing();
    },
    handleSocketMessage(data) {
      handleMessage(ydoc, awareness, socket, data, applyEphemeralMessage, receiveGameLifecycle);
    },
    setSocket(nextSocket) {
      socket = nextSocket;
      if (!nextSocket) gameStopSupported = false;
    },
    setAnnotationElements(elements) {
      const nextElements = normalizeAnnotationElements(elements);
      ydoc.transact(() => {
        const nextIds = new Set(nextElements.map((element) => element.id));
        yannotations.forEach((_value, id) => {
          if (!nextIds.has(id)) {
            yannotations.delete(id);
          }
        });
        nextElements.forEach((element) => {
          writeAnnotationElement(yannotations, element);
        });
      }, localAnnotationOrigin);
    },
    stopHtmlGameRun(blockId, runId, launchId) {
      if (!blockId || !runId) return;
      const request = { blockId, runId, launchId, phase: gameStopSupported || !isSocketOpen(socket) ? "pending" : "incompatible" };
      pendingGameStops.set(blockId, request);
      sendGameStop(request);
      updateHtmlGameLifecycle();
    },
    setHtmlGameSnapshot(blockId, snapshot) {
      if (yhtmlGameStoppedRuns.has(snapshot?.runId)) return;
      yhtmlGameSnapshots.set(blockId, fitHtmlGameSnapshot(snapshot));
    },
    setHtmlGameSdkCheckpoint(blockId, checkpoint) {
      if (yhtmlGameStoppedRuns.has(checkpoint?.runId)) return;
      yhtmlGameSdkCheckpoints.set(blockId, checkpoint);
    },
    setHtmlGamePresentedBlock(blockId) {
      const cleanBlockId = asString(blockId);
      if (cleanBlockId) {
        ydoc.transact(() => {
          yhtmlGamePresentation.set("activeBlockId", cleanBlockId);
          yhtmlGamePresentation.set("launchId", globalThis.crypto.randomUUID());
        });
      } else {
        yhtmlGamePresentation.delete("activeBlockId");
      }
    },
    seedMaterialAnswers(answers) {
      if (ymaterialAnswerFields.size > 0) {
        return;
      }
      const normalized = normalizeJsonRecord(answers);
      ydoc.transact(() => {
        Object.entries(normalized).forEach(([blockId, answer]) => {
          writeMaterialAnswerFields(ymaterialAnswerFields, blockId, answer);
        });
      });
    },
    setMaterialAnswer(blockId, answer) {
      const cleanBlockId = asString(blockId);
      const normalized = normalizeJsonObject(answer);
      if (!cleanBlockId || !normalized) {
        return;
      }
      ydoc.transact(() => writeMaterialAnswerFields(ymaterialAnswerFields, cleanBlockId, normalized));
    },
    setMaterialViewport(viewport, { presentationChanged = false } = {}) {
      const revision = Math.max(
        Date.now(),
        finiteNumberOr(materialViewportState?.revision, 0) + 1,
      );
      const normalized = normalizeMaterialViewport({
        ...viewport,
        presentationRevision: presentationChanged
          ? revision
          : finiteNumberOr(
            materialViewportState?.presentationRevision,
            materialViewportState?.revision ?? revision,
          ),
        revision,
        sourceClientId: ydoc.clientID,
      });
      if (normalized) {
        materialViewportState = normalized;
        onMaterialViewportChange(normalized);
        awareness.setLocalStateField("materialViewport", normalized);
        sendMaterialViewportCommand(socket, normalized, presentationChanged);
      }
    },
    setVideoPlayback(blockId, state, { heartbeat = false } = {}) {
      const cleanBlockId = asString(blockId);
      const current = videoPlaybackStates[cleanBlockId];
      const positionSeconds = Math.max(0, finiteNumberOr(state?.positionSeconds, 0));
      if (!cleanBlockId || !["pause", "play", "seek"].includes(state?.action)) return;
      const next = normalizeVideoPlaybackState({
        action: state.action,
        blockId: cleanBlockId,
        heartbeat: heartbeat && current ? current.heartbeat + 1 : 0,
        playing: Boolean(state.playing),
        positionSeconds,
        revision: heartbeat && current
          ? current.revision
          : finiteNumberOr(current?.revision, 0) + 1,
        sourceClientId: ydoc.clientID,
      });
      if (!next) return;
      const localStates = normalizeVideoPlaybackRecord(awareness.getLocalState()?.videoPlayback);
      localStates[cleanBlockId] = next;
      videoPlaybackStates = { ...videoPlaybackStates, [cleanBlockId]: next };
      onVideoPlaybackChange(videoPlaybackStates);
      awareness.setLocalStateField("videoPlayback", localStates);
    },
    isPersisted(stateVectorBase64, deleteSetBase64) {
      try {
        if (ydoc.store.pendingStructs || ydoc.store.pendingDs) return false;
        const persisted = Y.decodeStateVector(base64ToUint8Array(stateVectorBase64));
        const vector = Y.encodeStateVector(ydoc);
        const covered = [...Y.decodeStateVector(vector)].every(([id, clock]) => (persisted.get(id) ?? 0) >= clock);
        return covered && uint8ArrayToBase64(Y.encodeStateAsUpdate(ydoc, vector)) === deleteSetBase64;
      } catch {
        return false;
      }
    },
    snapshot() {
      return {
        schemaVersion: 1,
        encoding: "yjs-update-v1",
        yjsUpdateBase64: uint8ArrayToBase64(Y.encodeStateAsUpdate(ydoc)),
        savedAt: new Date().toISOString(),
      };
    },
    startSocketSync(nextSocket) {
      // A server removes disconnected awareness with the next clock. Advance
      // beyond that tombstone before reclaiming the same client on reconnect.
      const localState = awareness.getLocalState();
      if (localState) { awareness.setLocalState(localState); awareness.setLocalState(localState); }
      socket = nextSocket;
      sendSyncStep1(nextSocket, ydoc);
      sendAwarenessUpdate(nextSocket, awareness, [ydoc.clientID]);
      const now = Date.now();
      pendingEphemeralMessages.forEach((message, key) => {
        const age = now - finiteNumberOr(message?.payload?.at, 0);
        const maxAge = message.kind === "html-game-effect" ? 5_000 : 15_000;
        if (age >= 0 && age <= maxAge && !yhtmlGameStoppedRuns.has(message?.payload?.runId)) sendEphemeralMessage(nextSocket, message);
        else pendingEphemeralMessages.delete(key);
      });
    },
    undoAnnotation() {
      annotationUndoManager.undo();
    },
    updateCursor(cursor) {
      awareness.setLocalStateField("cursor", cursor);
    },
    updateExerciseInteraction(interaction) {
      awareness.setLocalStateField("exerciseInteraction", normalizeExerciseInteraction(interaction));
    },
    updateHtmlGameAuthority(blockId, runId) {
      awareness.setLocalStateField(
        "htmlGameAuthorities",
        updateHtmlGameAuthorityRuns(awareness.getLocalState()?.htmlGameAuthorities, blockId, runId),
      );
    },
    updateText(nextText) {
      if (ytext.toString() === nextText) {
        return;
      }
      ytext.doc?.transact(() => {
        ytext.delete(0, ytext.length);
        ytext.insert(0, nextText);
      });
      onTextChange(nextText);
    },
  };
}

function materialAnswersFromFields(fields) {
  const answers = {};
  fields.forEach((value, encodedPath) => {
    const path = materialAnswerPath(encodedPath);
    if (!path) {
      return;
    }
    const [blockId, ...answerPath] = path;
    const normalized = normalizeJsonValue(value);
    if (normalized === undefined) {
      return;
    }
    const answer = answers[blockId] ?? {};
    setJsonPath(answer, answerPath, normalized);
    answers[blockId] = answer;
  });
  return answers;
}

function writeMaterialAnswerFields(fields, blockId, answer) {
  const nextFields = new Map();
  flattenJsonObject(answer, [], nextFields);
  fields.forEach((_value, encodedPath) => {
    const path = materialAnswerPath(encodedPath);
    if (path?.[0] === blockId && !nextFields.has(JSON.stringify(path.slice(1)))) {
      fields.delete(encodedPath);
    }
  });
  nextFields.forEach((value, encodedAnswerPath) => {
    const answerPath = JSON.parse(encodedAnswerPath);
    const encodedPath = JSON.stringify([blockId, ...answerPath]);
    if (!valuesEqual(fields.get(encodedPath), value)) {
      fields.set(encodedPath, value);
    }
  });
}

function flattenJsonObject(value, path, result) {
  Object.entries(value).forEach(([key, item]) => {
    const nextPath = [...path, key];
    const normalizedObject = normalizeJsonObject(item);
    if (normalizedObject) {
      flattenJsonObject(normalizedObject, nextPath, result);
      return;
    }
    const normalized = normalizeJsonValue(item);
    if (normalized !== undefined) {
      result.set(JSON.stringify(nextPath), normalized);
    }
  });
}

function materialAnswerPath(value) {
  try {
    const path = JSON.parse(value);
    return Array.isArray(path) && path.length >= 2 && path.every((item) => typeof item === "string" && item)
      ? path
      : null;
  } catch {
    return null;
  }
}

function setJsonPath(target, path, value) {
  if (path.length === 0) {
    return;
  }
  let current = target;
  path.slice(0, -1).forEach((key) => {
    const child = asObject(current[key]) ?? {};
    current[key] = child;
    current = child;
  });
  current[path.at(-1)] = value;
}

function normalizeJsonRecord(value) {
  return normalizeJsonObject(value) ?? {};
}

function normalizeJsonObject(value) {
  const object = asObject(value);
  if (!object) {
    return null;
  }
  return Object.fromEntries(Object.entries(object).flatMap(([key, item]) => {
    const normalized = normalizeJsonValue(item);
    return normalized === undefined ? [] : [[key, normalized]];
  }));
}

function normalizeJsonValue(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const normalized = normalizeJsonValue(item);
      return normalized === undefined ? [] : [normalized];
    });
  }
  return normalizeJsonObject(value) ?? undefined;
}

export function normalizeExerciseInteraction(value) {
  const interaction = asObject(value);
  const blockId = asString(interaction?.blockId);
  const kind = asString(interaction?.kind);
  if (!blockId) {
    return null;
  }
  if (kind === "wordBankDrag") {
    const optionId = asString(interaction?.optionId);
    const targetItemKey = asString(interaction?.targetItemKey);
    return optionId ? {
      blockId,
      kind,
      optionId,
      ...(targetItemKey ? { targetItemKey } : {}),
    } : null;
  }
  if (kind === "matchingSelection") {
    const leftId = asString(interaction?.leftId);
    const rightId = asString(interaction?.rightId);
    const worksheetGroupId = asString(interaction?.worksheetGroupId);
    return leftId ? {
      blockId,
      kind,
      leftId,
      ...(rightId ? { rightId } : {}),
      ...(worksheetGroupId ? { worksheetGroupId } : {}),
    } : null;
  }
  return null;
}

export function updateHtmlGameAuthorityRuns(current, blockId, runId) {
  const next = normalizeStringRecord(current);
  if (!blockId) {
    return next;
  }
  if (runId) {
    next[blockId] = runId;
  } else {
    delete next[blockId];
  }
  return next;
}

function annotationElementsFromMap(yannotations) {
  return normalizeAnnotationElements([...yannotations.values()].map(annotationElementFromYjs))
    .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
}

function annotationElementFromYjs(value) {
  return value instanceof Y.Map ? value.toJSON() : value;
}

function writeAnnotationElement(yannotations, element) {
  let yElement = yannotations.get(element.id);
  if (!(yElement instanceof Y.Map)) {
    yElement = new Y.Map();
    yannotations.set(element.id, yElement);
  }

  const nextKeys = new Set(Object.keys(element));
  yElement.forEach((_value, key) => {
    if (!nextKeys.has(key)) {
      yElement.delete(key);
    }
  });

  Object.entries(element).forEach(([key, value]) => {
    if (key === "text" && typeof value === "string") {
      writeAnnotationText(yElement, value);
      return;
    }
    if (key === "points" && Array.isArray(value)) {
      writeAnnotationPoints(yElement, value);
      return;
    }
    const current = yElement.get(key);
    if (!valuesEqual(current, value)) {
      yElement.set(key, value);
    }
  });
}

function writeAnnotationText(yElement, nextText) {
  let yText = yElement.get("text");
  if (!(yText instanceof Y.Text)) {
    yText = new Y.Text();
    yElement.set("text", yText);
  }

  const currentText = yText.toString();
  if (currentText === nextText) return;
  let prefixLength = 0;
  while (
    prefixLength < currentText.length
    && prefixLength < nextText.length
    && currentText[prefixLength] === nextText[prefixLength]
  ) {
    prefixLength += 1;
  }
  let suffixLength = 0;
  while (
    suffixLength < currentText.length - prefixLength
    && suffixLength < nextText.length - prefixLength
    && currentText[currentText.length - suffixLength - 1] === nextText[nextText.length - suffixLength - 1]
  ) {
    suffixLength += 1;
  }
  const removedLength = currentText.length - prefixLength - suffixLength;
  if (removedLength > 0) yText.delete(prefixLength, removedLength);
  const insertedText = nextText.slice(prefixLength, nextText.length - suffixLength);
  if (insertedText) yText.insert(prefixLength, insertedText);
}

function writeAnnotationPoints(yElement, points) {
  let yPoints = yElement.get("points");
  if (!(yPoints instanceof Y.Array)) {
    yPoints = new Y.Array();
    yElement.set("points", yPoints);
  }

  const currentPoints = yPoints.toArray();
  if (
    currentPoints.length <= points.length &&
    (currentPoints.length === 0 || valuesEqual(currentPoints.at(-1), points[currentPoints.length - 1]))
  ) {
    if (currentPoints.length < points.length) {
      yPoints.push(points.slice(currentPoints.length));
    }
    return;
  }

  let sharedPrefixLength = 0;
  while (
    sharedPrefixLength < currentPoints.length &&
    sharedPrefixLength < points.length &&
    valuesEqual(currentPoints[sharedPrefixLength], points[sharedPrefixLength])
  ) {
    sharedPrefixLength += 1;
  }

  if (sharedPrefixLength < currentPoints.length) {
    yPoints.delete(sharedPrefixLength, currentPoints.length - sharedPrefixLength);
  }
  if (sharedPrefixLength < points.length) {
    yPoints.push(points.slice(sharedPrefixLength));
  }
}

function valuesEqual(left, right) {
  if (left === right) {
    return true;
  }
  if (
    left instanceof Y.Map
    || left instanceof Y.Array
    || left instanceof Y.Text
    || right instanceof Y.Map
    || right instanceof Y.Array
    || right instanceof Y.Text
  ) {
    return false;
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

function normalizeAnnotationElements(elements) {
  if (!Array.isArray(elements)) {
    return [];
  }
  return elements
    .map((element, index) => normalizeAnnotationElement(element, index))
    .filter((element) => element !== null);
}

function normalizeAnnotationElement(value, index) {
  const element = asObject(value);
  const id = asString(element?.id);
  const color = asString(element?.color) || "#ff5c00";
  const anchorId = asString(element?.anchorId);
  const pageId = asString(element?.pageId) || "material";
  const kind = annotationElementKind(element?.kind, element?.points);
  const createdAt = finiteNumberOr(element?.createdAt, index);
  if (!id || !kind) {
    return null;
  }
  const base = { ...(anchorId ? { anchorId } : {}), color, createdAt, id, pageId };

  if (kind === "stroke") {
    const points = Array.isArray(element?.points)
      ? element.points
        .map((point) => normalizeAnnotationPoint(point, pageId))
        .filter((point) => point !== null)
      : [];
    return points.length === 0
      ? null
      : { ...base, kind, points, strokeWidth: normalizeStrokeWidth(element?.strokeWidth) };
  }
  if (kind === "line" || kind === "arrow") {
    const start = normalizeAnnotationPoint(element?.start, pageId);
    const end = normalizeAnnotationPoint(element?.end, pageId);
    return start && end
      ? { ...base, end, kind, start, strokeWidth: normalizeStrokeWidth(element?.strokeWidth) }
      : null;
  }

  const x = finiteNumberOr(element?.x, null);
  const y = finiteNumberOr(element?.y, null);
  const width = finiteNumberOr(element?.width, null);
  const height = finiteNumberOr(element?.height, null);
  if (x === null || y === null || width === null || height === null) {
    return null;
  }
  if (kind === "mindMapNode") {
    const parentId = asString(element?.parentId) || null;
    const mapId = asString(element?.mapId) || (parentId ? "" : id);
    if (!mapId) return null;
    const fontSize = normalizeFontSize(element?.fontSize, parentId === null ? 18 : 14);
    const text = annotationText(element?.text).slice(0, 500);
    const size = normalizeMindMapSize(parentId, width, height);
    return {
      ...base,
      fill: asString(element?.fill) || "#ffffff",
      fontSize,
      height: size.height,
      kind,
      mapId,
      order: finiteNumberOr(element?.order, index),
      parentId,
      side: parentId === null ? "root" : element?.side === "left" ? "left" : "right",
      text,
      width: size.width,
      x: clampCoordinate(x),
      y: clampCoordinate(y),
    };
  }
  if (kind === "text") {
    const restoreAutosize = shouldRestoreAnnotationTextAutosize({
      autoHeight: element?.autoHeight,
      autoWidth: element?.autoWidth,
      width,
    });
    const autoWidth = restoreAutosize || element?.autoWidth !== false;
    const autoHeight = element?.autoHeight === undefined ? autoWidth : element.autoHeight !== false;
    const normalized = {
      ...base,
      autoHeight,
      autoWidth,
      fill: "transparent",
      fontSize: normalizeFontSize(element?.fontSize, 30),
      height: clampSize(height, 56, 320),
      kind,
      text: annotationText(element?.text),
      width: autoWidth ? clampSize(width, 72, 360) : Math.max(36, width),
      x: clampCoordinate(x),
      y: clampCoordinate(y),
    };
    if (!restoreAutosize) {
      return normalized;
    }
    const size = estimateAnnotationTextSize(normalized);
    return {
      ...normalized,
      ...size,
      x: Math.min(normalized.x, 1000 - size.width),
      y: Math.min(normalized.y, 1000 - size.height),
    };
  }
  if (kind === "stickyNote") {
    return {
      ...base,
      autoHeight: false,
      autoWidth: false,
      fill: asString(element?.fill) || "#fff0a8",
      fontSize: normalizeFontSize(element?.fontSize, 30),
      height: Math.max(36, height),
      kind,
      text: annotationText(element?.text),
      width: Math.max(36, width),
      x: clampCoordinate(x),
      y: clampCoordinate(y),
    };
  }
  return {
    ...base,
    fill: asString(element?.fill) || "transparent",
    height: Math.max(36, height),
    kind,
    strokeWidth: normalizeStrokeWidth(element?.strokeWidth),
    width: Math.max(36, width),
    x: clampCoordinate(x),
    y: clampCoordinate(y),
  };
}

function normalizeAnnotationPoint(value, fallbackPageId) {
  const point = asObject(value);
  const x = asFiniteNumber(point?.x);
  const y = asFiniteNumber(point?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return {
    pageId: asString(point?.pageId) || fallbackPageId,
    x: clampCoordinate(x),
    y: clampCoordinate(y),
  };
}

function normalizeMaterialViewport(value) {
  const viewport = asObject(value);
  const materialId = asString(viewport?.materialId);
  const pageId = asString(viewport?.pageId);
  const presentationMode = asString(viewport?.presentationMode);
  const scrollContainer = viewport?.scrollContainer === "image" ? "image" : "document";
  const sourceClientId = finiteNumberOr(viewport?.sourceClientId, null);
  const revision = finiteNumberOr(viewport?.revision, null);
  if (
    !materialId
    || !pageId
    || sourceClientId === null
    || revision === null
    || !["default", "html-game-focus", "image-focus", "document-focus", "external-activity-focus"].includes(presentationMode)
  ) {
    return null;
  }
  const focusedBlockId = asString(viewport?.focusedBlockId);
  const presentationRevision = finiteNumberOr(viewport?.presentationRevision, revision);
  const documentBlockId = asString(viewport?.documentBlockId);
  const documentRevision = asString(viewport?.documentRevision);
  const documentPageIndex = finiteNumberOr(viewport?.documentPageIndex, null);
  const documentPdfLayout = viewport?.documentPdfLayout === "SPREAD" ? "SPREAD" : "SINGLE";
  return {
    ...(focusedBlockId ? { focusedBlockId } : {}),
    ...(documentBlockId && documentRevision && documentPageIndex !== null ? {
      documentBlockId,
      documentPageIndex: Math.max(0, Math.floor(documentPageIndex)),
      documentPdfLayout,
      documentPdfSeparateCover: viewport?.documentPdfSeparateCover !== false,
      documentRevision,
    } : {}),
    materialId,
    pageId,
    presentationRevision,
    presentationMode,
    revision,
    scrollContainer,
    sourceClientId,
    x: clamp01(finiteNumberOr(viewport?.x, 0)),
    y: clamp01(finiteNumberOr(viewport?.y, 0)),
  };
}

function latestMaterialViewport(awareness, fallback) {
  let latest = fallback;
  awareness.getStates().forEach((state) => {
    const candidate = normalizeMaterialViewport(state?.materialViewport);
    if (isMaterialViewportNewer(candidate, latest)) latest = candidate;
  });
  return latest;
}

function latestVideoPlaybackStates(awareness, fallback) {
  const latest = { ...fallback };
  awareness.getStates().forEach((state) => {
    const states = normalizeVideoPlaybackRecord(state?.videoPlayback);
    Object.entries(states).forEach(([blockId, candidate]) => {
      if (isVideoPlaybackNewer(candidate, latest[blockId])) latest[blockId] = candidate;
    });
  });
  return latest;
}

function normalizeVideoPlaybackRecord(value) {
  const record = asObject(value);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record)
      .map(([blockId, state]) => [blockId, normalizeVideoPlaybackState(state)])
      .filter((entry) => Boolean(entry[1])),
  );
}

function normalizeVideoPlaybackState(value) {
  const state = asObject(value);
  const action = asString(state?.action);
  const blockId = asString(state?.blockId);
  const sourceClientId = Math.floor(finiteNumberOr(state?.sourceClientId, 0));
  if (!blockId || !["pause", "play", "seek"].includes(action) || sourceClientId <= 0) return null;
  return {
    action,
    blockId,
    heartbeat: Math.max(0, Math.floor(finiteNumberOr(state?.heartbeat, 0))),
    playing: Boolean(state?.playing),
    positionSeconds: Math.max(0, finiteNumberOr(state?.positionSeconds, 0)),
    revision: Math.max(0, Math.floor(finiteNumberOr(state?.revision, 0))),
    sourceClientId,
  };
}

function isVideoPlaybackNewer(candidate, current) {
  if (!candidate) return false;
  if (!current) return true;
  return candidate.revision > current.revision
    || (candidate.revision === current.revision && candidate.heartbeat > current.heartbeat)
    || (
      candidate.revision === current.revision
      && candidate.heartbeat === current.heartbeat
      && candidate.sourceClientId > current.sourceClientId
    );
}

function annotationElementKind(kind, legacyPoints) {
  return annotationElementKinds.has(kind)
    ? kind
    : Array.isArray(legacyPoints)
      ? "stroke"
      : null;
}

function normalizeStrokeWidth(value) {
  const width = finiteNumberOr(value, 8);
  return width === 4 || width === 16 ? width : 8;
}

function normalizeFontSize(value, fallback) {
  const fontSize = asFiniteNumber(value);
  return fontSize === 14 || fontSize === 18 || fontSize === 24 || fontSize === 30 || fontSize === 32
    ? fontSize
    : fallback;
}

function normalizeMindMapSize(parentId, width, height) {
  const root = parentId === null;
  return {
    height: clampSize(height, root ? 40 : 34, 160),
    width: clampSize(width, root ? 96 : 72, root ? 260 : 220),
  };
}

function clampSize(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function finiteNumberOr(value, fallback) {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clampCoordinate(value) {
  return Math.max(0, Math.min(1000, value));
}

function handleMessage(ydoc, awareness, socket, data, onEphemeralMessage, onGameLifecycle) {
  const decoder = decoding.createDecoder(rawMessageToUint8Array(data));
  const messageType = decoding.readVarUint(decoder);
  if (messageType === messageHtmlGameLifecycle) {
    onGameLifecycle(JSON.parse(decoding.readVarString(decoder)));
    return;
  }
  if (messageType === messageSync) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.readSyncMessage(decoder, encoder, ydoc, socket);
    if (encoding.length(encoder) > 1) {
      socket?.send(encoding.toUint8Array(encoder));
    }
    return;
  }

  if (messageType === messageAwareness) {
    awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), socket);
    return;
  }

  if (messageType === messageEphemeral) {
    try {
      const payload = decoding.readVarUint8Array(decoder);
      onEphemeralMessage(JSON.parse(new TextDecoder().decode(payload)));
    } catch {
      // Ignore malformed transient room events without affecting Yjs document sync.
    }
  }
}

function sendEphemeralMessage(socket, message) {
  if (!isSocketOpen(socket)) return;
  const payload = new TextEncoder().encode(JSON.stringify(message));
  if (payload.byteLength > 64 * 1024) return;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageEphemeral);
  encoding.writeVarUint8Array(encoder, payload);
  socket.send(encoding.toUint8Array(encoder));
}

function sendMaterialViewportCommand(socket, viewport, presentationChanged) {
  if (!isSocketOpen(socket)) return;
  const payload = new TextEncoder().encode(JSON.stringify({ presentationChanged, viewport }));
  if (payload.byteLength > 16 * 1024) return;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageMaterialViewport);
  encoding.writeVarUint8Array(encoder, payload);
  socket.send(encoding.toUint8Array(encoder));
}

// A request and its ordered action intentionally share the SDK event ID.
function ephemeralKey(kind, payload) {
  const id = asString(payload?.id);
  return id ? JSON.stringify([kind, payload.blockId, payload.runId, id]) : null;
}

function appendBounded(current, value, limit) {
  const next = [...current, value];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

function fitHtmlGameSnapshot(snapshot) {
  const maxSnapshotCharacters = 240_000;
  if (!snapshot?.canvases || JSON.stringify(snapshot).length <= maxSnapshotCharacters) {
    return snapshot;
  }
  const canvases = { ...snapshot.canvases };
  const bySizeDescending = Object.entries(canvases)
    .sort((left, right) => right[1].length - left[1].length);
  const next = { ...snapshot, canvases };
  for (const [canvasId] of bySizeDescending) {
    delete canvases[canvasId];
    if (JSON.stringify(next).length <= maxSnapshotCharacters) break;
  }
  return next;
}

function mergeBoundedById(...args) {
  const limit = args.pop();
  const byId = new Map();
  args.flat().forEach((value) => {
    const id = asString(value?.id);
    if (id) byId.set(id, value);
  });
  const merged = [...byId.values()];
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

function sendSyncStep1(socket, ydoc) {
  if (!isSocketOpen(socket)) {
    return;
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeSyncStep1(encoder, ydoc);
  socket.send(encoding.toUint8Array(encoder));
}

function sendSyncUpdate(socket, update) {
  if (!isSocketOpen(socket)) {
    return;
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeUpdate(encoder, update);
  socket.send(encoding.toUint8Array(encoder));
}

function sendAwarenessUpdate(socket, awareness, changedClients) {
  if (!isSocketOpen(socket) || changedClients.length === 0) {
    return;
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageAwareness);
  encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients));
  socket.send(encoding.toUint8Array(encoder));
}

function updateParticipants(awareness, onParticipantsChange) {
  const nextParticipants = [...awareness.getStates()]
    .filter(([clientId]) => clientId !== awareness.clientID)
    .map(([clientId, state]) => {
      const root = asObject(state);
      const user = asObject(root?.user);
      const cursor = asObject(root?.cursor);
      const htmlGameAuthority = asObject(root?.htmlGameAuthority);
      const htmlGameAuthorityRuns = normalizeStringRecord(root?.htmlGameAuthorities);
      const legacyBlockId = asString(htmlGameAuthority?.blockId);
      const legacyRunId = asString(htmlGameAuthority?.runId);
      if (legacyBlockId && legacyRunId && !htmlGameAuthorityRuns[legacyBlockId]) {
        htmlGameAuthorityRuns[legacyBlockId] = legacyRunId;
      }
      return {
        clientId,
        color: asString(user?.color) || "#2574ff",
        cursor: cursor ? {
          ...(asString(cursor.anchorId) ? { anchorId: asString(cursor.anchorId) } : {}),
          x: clamp01(asNumber(cursor.x)),
          y: clamp01(asNumber(cursor.y)),
        } : null,
        exerciseInteraction: normalizeExerciseInteraction(root?.exerciseInteraction),
        htmlGameAuthorityRuns,
        name: asString(user?.name) || "Honey School",
      };
    });
  onParticipantsChange(nextParticipants);
}

function applyPersistedSnapshot(ydoc, snapshot) {
  if (!snapshot || snapshot.encoding !== "yjs-update-v1" || typeof snapshot.yjsUpdateBase64 !== "string") {
    return;
  }
  try {
    Y.applyUpdate(ydoc, base64ToUint8Array(snapshot.yjsUpdateBase64));
  } catch {
    // Ignore malformed snapshots and let the live room become the source of truth.
  }
}

function rawMessageToUint8Array(data) {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (data instanceof Blob) {
    throw new Error("Blob websocket messages are not supported");
  }
  return new Uint8Array(data);
}

function isSocketOpen(socket) {
  return Boolean(socket && socket.readyState === WebSocket.OPEN);
}

function uint8ArrayToBase64(value) {
  let binary = "";
  value.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return window.btoa(binary);
}

function base64ToUint8Array(value) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function asObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function normalizeStringRecord(value) {
  const record = asObject(value);
  if (!record) {
    return {};
  }
  return Object.fromEntries(Object.entries(record)
    .map(([key, item]) => [asString(key), asString(item)])
    .filter(([key, item]) => key && item));
}

function annotationText(value) {
  return typeof value === "string" ? value : "";
}

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function asNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asFiniteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}
