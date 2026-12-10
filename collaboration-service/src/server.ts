import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { tokenFromRequestUrl, verifyCollaborationToken } from "./auth.js";
import {
  sendWithBackpressure,
  type CollaborationBackpressurePolicy,
} from "./backpressure.js";
import { loadConfig } from "./config.js";
import {
  encodeGameWelcome,
  gameRealtimeSubprotocol,
  validateGameFrame,
  type GameRealtimeMode,
} from "./gameProtocol.js";
import { CollaborationMetrics } from "./metrics.js";
import { CollaborationHeartbeat } from "./heartbeat.js";
import { InvalidCollaborationDocument, SnapshotCapacityError, SnapshotQueue, materialPersistenceState } from "./snapshots.js";
import type { CollaborationClaims } from "./rooms.js";
import { assertRoomMatchesClaims } from "./rooms.js";
import { disconnectLessonSubject } from "./disconnect.js";
import { externalActivityRealtimeSubprotocol } from "./externalActivityProtocol.js";
import { relayExternalActivityFrame } from "./externalActivityRelay.js";
import {
  assertAwarenessClientOwnership,
  authorizeAwarenessUpdate,
  awarenessClientIds,
} from "./awarenessAuthorization.js";
import {
  applyMaterialViewportCommand,
  assertSyncMessageDoesNotModifyMaterialViewport,
} from "./materialViewportAuthorization.js";

import { assertGameLifecycleUpdate, encodeGameLifecycle, isHtmlGameStopMessage, messageHtmlGameLifecycle, stopHtmlGameRun } from "./htmlGameLifecycle.js";

import { decodeProbe, encodeRecovery, messageRecovery } from "./recoveryProtocol.js";

import { assertWhiteboardSync, loadWhiteboardPolicy, applyWhiteboardCamera, messageWhiteboard, messageWhiteboardPersistence } from "./whiteboardAuthorization.js";
import { closeAfterAccessFailure } from "./accessCheck.js";
import { requireMaterialAccess } from "./materialAuthorization.js";

const messageSync = 0;
const messageAwareness = 1;
const messageEphemeral = 2;
const messageMaterialViewport = 3;
const maxEphemeralPayloadBytes = 64 * 1024;

interface CollaborationRoom {
  claims: CollaborationClaims;
  snapshots: SnapshotQueue;
  invalid: boolean;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  connections: Map<WebSocket, Set<number>>;
  destroy: () => void;
  idleTimer: NodeJS.Timeout | null;
  inbound: Promise<void>;
  inboundCount: number;
  inboundBytes: number;
}

const rooms = new Map<string, Promise<CollaborationRoom>>();
const lastProbe = new WeakMap<WebSocket, number>();
const probeEnabled = new WeakSet<WebSocket>();
const connectionClaims = new Map<WebSocket, CollaborationClaims>();
let whiteboardConfig: { playsayApiBaseUrl: string; collaborationServiceToken: string };

async function main(): Promise<void> {
  const config = loadConfig();
  whiteboardConfig = config;
  const metrics = new CollaborationMetrics();
  const snapshots = new SnapshotQueue(config, metrics);
  const backpressurePolicy = {
    hardLimitBytes: config.websocketHardLimitBytes,
    softLimitBytes: config.websocketSoftLimitBytes,
  };
  const externalActivityBackpressurePolicy = {
    hardLimitBytes: config.externalActivityWebsocketHardLimitBytes,
    softLimitBytes: config.externalActivityWebsocketSoftLimitBytes,
  };
  const wss = new WebSocketServer({
    handleProtocols: (protocols) => {
      if (config.externalActivityRealtimeEnabled && protocols.has(externalActivityRealtimeSubprotocol)) {
        return externalActivityRealtimeSubprotocol;
      }
      return config.gameRealtimeMode !== "off" && protocols.has(gameRealtimeSubprotocol)
        ? gameRealtimeSubprotocol
        : false;
    },
    maxPayload: config.websocketMaxPayloadBytes,
    noServer: true,
    perMessageDeflate: false,
  });
  const server = http.createServer((request, response) => {
    if (request.url === "/healthz") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (request.url === "/metrics") {
      const bufferedBytes = [...wss.clients].reduce((total, client) => total + client.bufferedAmount, 0);
      void metrics.render({
        activeConnections: wss.clients.size,
        activeGameConnections: [...wss.clients].filter(isGameSocket).length,
        activeExternalActivityConnections: [...wss.clients].filter(isExternalActivitySocket).length,
        activeRooms: rooms.size,
        bufferedBytes,
        gameBufferedBytes: [...wss.clients]
          .filter(isGameSocket)
          .reduce((total, client) => total + client.bufferedAmount, 0),
        externalActivityBufferedBytes: [...wss.clients]
          .filter(isExternalActivitySocket)
          .reduce((total, client) => total + client.bufferedAmount, 0),
      }).then((body) => {
        response.writeHead(200, { "content-type": metrics.contentType });
        response.end(body);
      }).catch(() => {
        response.writeHead(500);
        response.end();
      });
      return;
    }
    if (request.url === "/internal/disconnect" && request.method === "POST") {
      if (!serviceTokenMatches(request.headers["x-playsay-collaboration-token"], config.collaborationServiceToken)) {
        response.writeHead(401);
        response.end();
        return;
      }
      void readJsonBody(request, 4096).then((body) => {
        const lessonId = typeof body.lessonId === "string" ? body.lessonId : "";
        const subject = typeof body.subject === "string" ? body.subject : "";
        if (!lessonId || !subject) {
          response.writeHead(400);
          response.end();
          return;
        }
        const disconnected = disconnectLessonSubject(connectionClaims, lessonId, subject);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ disconnected }));
      }).catch(() => {
        response.writeHead(400);
        response.end();
      });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const heartbeat = new CollaborationHeartbeat(
    wss,
    config.websocketHeartbeatIntervalMs,
    config.websocketHeartbeatMissedPongs,
    metrics,
  );

  snapshots.onOutcome = (claims, outcome, snapshot) => {
    void rooms.get(claims.yjsDocumentId)?.then(room => {
      if (room.claims.documentId !== claims.documentId) return;
      if (outcome === "saved" && claims.documentKind === "LESSON_WHITEBOARD" && snapshot) {
        for (const ws of room.connections.keys()) if (isYjsSocket(ws) && ws.readyState === ws.OPEN) sendWhiteboardControl(ws, messageWhiteboardPersistence, { type: "persisted", version: 1, contentEpoch: claims.contentEpoch, stateVector: snapshot.stateVectorBase64, deleteSet: snapshot.deleteSetBase64 });
      } else if (outcome === "saved" && claims.documentKind !== "LESSON_GAME" && snapshot) {
        for (const ws of room.connections.keys()) {
          if (isYjsSocket(ws)) sendMaterialPersistence(ws, claims.documentId, snapshot, backpressurePolicy, metrics);
        }
      } else if (outcome === "document_invalid") {
        room.invalid = true;
        if (rooms.get(claims.yjsDocumentId)) rooms.delete(claims.yjsDocumentId);
        for (const ws of room.connections.keys()) ws.close(4404, "document unavailable");
      } else if (outcome === "unsaved") {
        for (const ws of room.connections.keys()) ws.close(4409, "snapshot unsaved");
      }
    }).catch(() => undefined);
  };
  snapshots.start();
  heartbeat.start();

  server.on("upgrade", (request, socket, head) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    const roomName = requestUrl.searchParams.get("room")?.trim();
    const requestsGameRealtime = requestedSubprotocols(request)
      .includes(gameRealtimeSubprotocol);
    const requestsExternalActivityRealtime = requestedSubprotocols(request)
      .includes(externalActivityRealtimeSubprotocol);
    if (requestsGameRealtime && config.gameRealtimeMode === "off") {
      socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      socket.destroy();
      return;
    }
    if (requestsExternalActivityRealtime && !config.externalActivityRealtimeEnabled) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = runCatching(() => tokenFromRequestUrl(requestUrl));
    if (!roomName || token.error) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const tokenValue = token.value as string;
    void verifyCollaborationToken(tokenValue, { tokenSecret: config.collaborationTokenSecret })
      .then(async (claims) => {
        assertRoomMatchesClaims(roomName, claims);
        if (claims.documentKind === "LESSON_WHITEBOARD") await loadWhiteboardPolicy(config, claims);
        if (claims.documentKind !== "LESSON_WHITEBOARD" && claims.documentKind !== "LESSON_GAME") await requireMaterialAccess(config, claims);
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit("connection", ws, request, claims);
        });
      })
      .catch(() => {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
      });
  });

  wss.on("connection", (ws: WebSocket, request: http.IncomingMessage, claims: CollaborationClaims) => {
    heartbeat.track(ws, socketChannel(ws));
    if (config.recoveryProbesEnabled && isYjsSocket(ws)) probeEnabled.add(ws);
    connectionClaims.set(ws, claims);
    ws.once("close", () => connectionClaims.delete(ws));
    request.socket.setNoDelay(true);
    request.socket.setKeepAlive(true, 30_000);
    const pendingMessages: RawData[] = [];
    const queuePendingMessage = (message: RawData) => {
      const pendingLimit = isExternalActivitySocket(ws) ? config.externalActivityMaxPendingMessages : 100;
      if (pendingMessages.length >= pendingLimit) {
        ws.close(1009, "too many messages while restoring room");
        return;
      }
      pendingMessages.push(message);
    };
    ws.on("message", queuePendingMessage);
    void getRoom(claims, snapshots, backpressurePolicy, metrics)
      .then((room) => {
        ws.off("message", queuePendingMessage);
        if (ws.readyState !== ws.OPEN) return;
        bindWebSocket(
          room,
          ws,
          snapshots,
          backpressurePolicy,
          externalActivityBackpressurePolicy,
          metrics,
          config.gameRealtimeMode,
          pendingMessages,
        );
      })
      .catch(error => ws.close(error instanceof InvalidCollaborationDocument ? 4404 : 1011, error instanceof InvalidCollaborationDocument ? "document unavailable" : "room restore failed"));
  });

  process.on("SIGTERM", () => {
    shutdown(server, wss, snapshots, heartbeat);
  });
  process.on("SIGINT", () => {
    shutdown(server, wss, snapshots, heartbeat);
  });

  server.listen(config.port, () => {
    console.log(`collaboration-service listening on :${config.port}`);
  });
}

function sendWhiteboardControl(ws: WebSocket, type: number, value: Record<string, unknown>): void {
  const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, type); encoding.writeVarString(encoder, JSON.stringify(value)); ws.send(encoding.toUint8Array(encoder));
}

function sendMaterialPersistence(
  ws: WebSocket,
  documentId: string,
  snapshot: Record<string, unknown>,
  policy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageWhiteboardPersistence);
  encoding.writeVarString(encoder, JSON.stringify({ type: "material-persisted", version: 1, documentId,
    stateVector: snapshot.stateVectorBase64, deleteSet: snapshot.deleteSetBase64 }));
  sendWithBackpressure(ws, encoding.toUint8Array(encoder), "sync", policy, metrics);
}

function serviceTokenMatches(presented: string | string[] | undefined, expected: string): boolean {
  const value = Array.isArray(presented) ? "" : presented ?? "";
  const left = Buffer.from(value);
  const right = Buffer.from(expected);
  return left.length === right.length && right.length > 0 && timingSafeEqual(left, right);
}

async function readJsonBody(request: http.IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new Error("request body too large");
    chunks.push(buffer);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid request body");
  return parsed as Record<string, unknown>;
}

function getRoom(
  claims: CollaborationClaims,
  snapshots: SnapshotQueue,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): Promise<CollaborationRoom> {
  const existing = rooms.get(claims.yjsDocumentId);
  if (existing) {
    return existing.then(async room => {
      try { await snapshots.load(claims); }
      catch (error) {
        if (error instanceof InvalidCollaborationDocument && room.claims.documentId === claims.documentId) {
          room.invalid = true;
          for (const ws of room.connections.keys()) ws.close(4404, "document unavailable");
          if (rooms.get(claims.yjsDocumentId) === existing) rooms.delete(claims.yjsDocumentId);
        }
        throw error;
      }
      if (room.claims.documentId !== claims.documentId) {
        try { await snapshots.load(room.claims); }
        catch (error) {
          if (!(error instanceof InvalidCollaborationDocument)) throw error;
          room.invalid = true;
          for (const ws of room.connections.keys()) ws.close(4404, "document unavailable");
          if (rooms.get(claims.yjsDocumentId) === existing) rooms.delete(claims.yjsDocumentId);
          return getRoom(claims, snapshots, backpressurePolicy, metrics);
        }
        throw new InvalidCollaborationDocument();
      }
      if (room.invalid) throw new InvalidCollaborationDocument();
      return room;
    });
  }

  const roomPromise = createRoom(claims, snapshots, backpressurePolicy, metrics);
  rooms.set(claims.yjsDocumentId, roomPromise);
  void roomPromise.catch(() => {
    if (rooms.get(claims.yjsDocumentId) === roomPromise) rooms.delete(claims.yjsDocumentId);
  });
  return roomPromise;
}

async function createRoom(
  claims: CollaborationClaims,
  snapshots: SnapshotQueue,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): Promise<CollaborationRoom> {
  const persistedSnapshot = await snapshots.load(claims);
  if (claims.documentKind === "LESSON_WHITEBOARD" && persistedSnapshot) {
    const snapshot = persistedSnapshot as Record<string, unknown>;
    if (snapshot.encoding !== "yjs-update-v1" || snapshot.coordinateSpace !== "whiteboard-world" || snapshot.contentEpoch !== claims.contentEpoch || typeof snapshot.yjsUpdateBase64 !== "string") throw new Error("invalid whiteboard restore");
  }
  const doc = new Y.Doc();
  applyPersistedSnapshot(doc, persistedSnapshot);
  const room = {
    claims,
    snapshots,
    invalid: false,
    doc,
    awareness: new awarenessProtocol.Awareness(doc),
    connections: new Map(),
    destroy: () => undefined,
    idleTimer: null,
    inbound: Promise.resolve(),
    inboundCount: 0,
    inboundBytes: 0,
  } satisfies CollaborationRoom;
  const updateHandler = (update: Uint8Array, origin: unknown) => {
    if (room.invalid) return;
    snapshots.markDirty(room.claims, room.doc);
    const originSocket = room.connections.has(origin as WebSocket) ? origin as WebSocket : null;
    room.connections.forEach((_controlledIds, connection) => {
      if (
        connection !== originSocket
        && isYjsSocket(connection)
        && connection.readyState === connection.OPEN
      ) {
        sendSyncUpdate(connection, update, backpressurePolicy, metrics);
      }
    });
  };
  const awarenessHandler = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    const changedClients = [...changes.added, ...changes.updated, ...changes.removed];
    const originSocket = room.connections.has(origin as WebSocket) ? origin as WebSocket : null;
    if (originSocket) {
      const controlledIds = room.connections.get(originSocket) ?? new Set<number>();
      for (const clientId of [...changes.added, ...changes.updated]) {
        controlledIds.add(clientId);
      }
      for (const clientId of changes.removed) {
        controlledIds.delete(clientId);
      }
      room.connections.set(originSocket, controlledIds);
    }
    broadcastAwareness(room, changedClients, originSocket, backpressurePolicy, metrics);
  };
  doc.on("update", updateHandler);
  room.awareness.on("update", awarenessHandler);
  room.destroy = () => {
    if (room.idleTimer) clearTimeout(room.idleTimer);
    doc.off("update", updateHandler);
    room.awareness.off("update", awarenessHandler);
    room.awareness.destroy();
    doc.destroy();
  };
  return room;
}

function applyPersistedSnapshot(doc: Y.Doc, snapshot: unknown): void {
  if (!snapshot || typeof snapshot !== "object") return;
  const value = snapshot as Record<string, unknown>;
  if (value.encoding !== "yjs-update-v1" || typeof value.yjsUpdateBase64 !== "string") return;
  Y.applyUpdate(doc, Buffer.from(value.yjsUpdateBase64, "base64"));
}

function bindWebSocket(
  room: CollaborationRoom,
  ws: WebSocket,
  snapshots: SnapshotQueue,
  backpressurePolicy: CollaborationBackpressurePolicy,
  externalActivityBackpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
  gameRealtimeMode: GameRealtimeMode,
  pendingMessages: RawData[] = [],
): void {
  if (room.idleTimer) {
    clearTimeout(room.idleTimer);
    room.idleTimer = null;
  }
  room.connections.set(ws, new Set());

  ws.on("message", (message) => {
    enqueueMessage(room, ws, message, backpressurePolicy, externalActivityBackpressurePolicy, metrics);
  });

  ws.on("close", () => {
    const controlledIds = room.connections.get(ws);
    room.connections.delete(ws);
    if (room.claims.documentKind === "LESSON_WHITEBOARD") void room.inbound.finally(() => snapshots.flushAll());
    if (controlledIds && controlledIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(room.awareness, [...controlledIds], ws);
    }
    if (room.connections.size === 0) {
      room.idleTimer = setTimeout(() => {
        room.idleTimer = null;
        void snapshots.flushAll().finally(() => {
          if (room.connections.size === 0) {
            void rooms.get(room.claims.yjsDocumentId)?.then(current => {
              if (current === room) rooms.delete(room.claims.yjsDocumentId);
            }).catch(() => undefined);
            room.destroy();
          }
        });
      }, 30_000);
    }
  });

  if (room.claims.documentKind === "LESSON_WHITEBOARD") {
    sendWhiteboardControl(ws, messageWhiteboard, { type: "hello", version: 1, whiteboard: true });
    let checking = false;
    const policyTimer = setInterval(() => {
      if (checking || ws.readyState !== ws.OPEN) return;
      const claims = connectionClaims.get(ws); if (!claims) { ws.close(1008); return; }
      checking = true;
      void loadWhiteboardPolicy(whiteboardConfig, claims).catch((error: unknown) => closeAfterAccessFailure(ws, error, "whiteboard access expired")).finally(() => { checking = false; });
    }, 5000);
    policyTimer.unref(); ws.once("close", () => clearInterval(policyTimer));
  }
  if (room.claims.documentKind !== "LESSON_WHITEBOARD" && room.claims.documentKind !== "LESSON_GAME") {
    let checking = false;
    const policyTimer = setInterval(() => {
      if (checking || ws.readyState !== ws.OPEN) return;
      const claims = connectionClaims.get(ws); if (!claims) { ws.close(1008); return; }
      checking = true;
      void requireMaterialAccess(whiteboardConfig, claims)
        .catch((error: unknown) => closeAfterAccessFailure(ws, error, "material access expired"))
        .finally(() => { checking = false; });
    }, 5_000);
    policyTimer.unref(); ws.once("close", () => clearInterval(policyTimer));
  }
  if (isYjsSocket(ws) && probeEnabled.has(ws)) {
    ws.send(encodeRecovery({ type: "hello", version: 1, liveness: true }));
  }
  if (isGameSocket(ws)) {
    if (gameRealtimeMode === "off") {
      ws.close(1008, "game realtime is disabled");
      return;
    }
    sendWithBackpressure(
      ws,
      encodeGameWelcome(gameRealtimeMode),
      "game",
      backpressurePolicy,
      metrics,
    );
  } else if (!isExternalActivitySocket(ws)) {
    sendWithBackpressure(ws, encodeGameLifecycle({ type: "hello", version: 1 }), "sync", backpressurePolicy, metrics);
    sendSyncStep1(ws, room.doc, backpressurePolicy, metrics);
    sendCurrentAwareness(ws, room.awareness, backpressurePolicy, metrics);
  }
  pendingMessages.forEach((message) => {
    enqueueMessage(room, ws, message, backpressurePolicy, externalActivityBackpressurePolicy, metrics);
  });
}

function enqueueMessage(room: CollaborationRoom, ws: WebSocket, message: RawData, bp: CollaborationBackpressurePolicy, externalBp: CollaborationBackpressurePolicy, metrics: CollaborationMetrics): void {
  if (room.claims.documentKind !== "LESSON_WHITEBOARD") { processMessage(room, ws, message, bp, externalBp, metrics); return; }
  const queued = rawDataToUint8Array(message).byteLength;
  if (room.inboundCount >= 100 || room.inboundBytes + queued > 2 * 1024 * 1024) { ws.close(4409, "whiteboard queue limit"); return; }
  room.inboundCount++; room.inboundBytes += queued;
  room.inbound = room.inbound.then(async () => {
    if (ws.readyState !== ws.OPEN) return;
    const claims = connectionClaims.get(ws);
    if (!claims) throw new Error("missing whiteboard claims");
    const policy = await loadWhiteboardPolicy(whiteboardConfig, claims);
    if (ws.readyState !== ws.OPEN) return;
    const bytes = rawDataToUint8Array(message);
    if (bytes[0] === messageWhiteboard) {
      const decoder = decoding.createDecoder(bytes); decoding.readVarUint(decoder);
      const payload = decoding.readVarString(decoder);
      if (payload.length > 2048 || decoding.hasContent(decoder)) throw new Error("invalid whiteboard command");
      applyWhiteboardCamera(room.doc, JSON.parse(payload), policy.canManage, room.connections.get(ws) ?? new Set());
      return;
    }
    if (![messageSync, messageAwareness, messageRecovery].includes(bytes[0])) throw new Error("invalid whiteboard channel");
    assertWhiteboardSync(room.doc, bytes, claims, policy);
    processMessage(room, ws, message, bp, externalBp, metrics);
  }).catch((error: unknown) => closeAfterAccessFailure(ws, error, "whiteboard update denied")).finally(() => { room.inboundCount--; room.inboundBytes -= queued; });
}

function processMessage(
  room: CollaborationRoom,
  ws: WebSocket,
  message: RawData,
  backpressurePolicy: CollaborationBackpressurePolicy,
  externalActivityBackpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  try {
    if (room.invalid) throw new InvalidCollaborationDocument();
    const bytes = rawDataToUint8Array(message);
    if (isYjsSocket(ws) && bytes[0] === messageRecovery) {
      if (!probeEnabled.has(ws)) throw new Error("unnegotiated recovery probe");
      const nonce = decodeProbe(bytes);
      const now = performance.now();
      if (now - (lastProbe.get(ws) ?? -Infinity) < 5_000) throw new Error("recovery probe limit");
      lastProbe.set(ws, now);
      ws.send(encodeRecovery({ type: "ack", version: 1, nonce }));
      return;
    }
    if (isGameSocket(ws)) {
      handleGameMessage(room, ws, message, backpressurePolicy, metrics);
    } else if (isExternalActivitySocket(ws)) {
      handleExternalActivityMessage(room, ws, message, externalActivityBackpressurePolicy, metrics);
    } else {
      handleMessage(room, ws, message, backpressurePolicy, metrics);
    }
  } catch (error) {
    if (error instanceof SnapshotCapacityError) ws.close(4409, "snapshot unsaved");
    else if (error instanceof InvalidCollaborationDocument) ws.close(4404, "document unavailable");
    else ws.close(1003, "invalid collaboration message");
  }
}

function handleExternalActivityMessage(
  room: CollaborationRoom,
  ws: WebSocket,
  message: RawData,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const bytes = rawDataToUint8Array(message);
  relayExternalActivityFrame(room.connections.keys(), ws, bytes, backpressurePolicy, metrics);
}

function handleMessage(
  room: CollaborationRoom,
  ws: WebSocket,
  message: RawData,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const bytes = rawDataToUint8Array(message);
  const decoder = decoding.createDecoder(bytes);
  const messageType = decoding.readVarUint(decoder);

  if (messageType === messageHtmlGameLifecycle && isHtmlGameStopMessage(bytes)) {
    if (!connectionClaims.has(ws) || !room.connections.has(ws)) throw new Error("unauthorized game stop");
    const payload = decoding.readVarString(decoder);
    if (payload.length > 1024 || decoding.hasContent(decoder)) throw new Error("invalid game stop size");
    const result = stopHtmlGameRun(room.doc, Array.from(room.awareness.getStates()).filter(([id]) => id !== room.doc.clientID).map(([, state]) => state), JSON.parse(payload));
    sendWithBackpressure(ws, encodeGameLifecycle({ type: "result", ...result }), "sync", backpressurePolicy, metrics);
    return;
  }

  if (messageType === messageSync) {
    const claims = connectionClaims.get(ws);
    if (!claims) {
      throw new Error("missing collaboration claims");
    }
    if (claims.documentKind !== "LESSON_WHITEBOARD" && !claims.canPublishMaterialViewport) {
      assertSyncMessageDoesNotModifyMaterialViewport(room.doc, bytes);
    }
    const validationDecoder = decoding.createDecoder(bytes);
    decoding.readVarUint(validationDecoder);
    const syncType = decoding.readVarUint(validationDecoder);
    if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
      const update = decoding.readVarUint8Array(validationDecoder);
      if (claims.documentKind !== "LESSON_WHITEBOARD") assertGameLifecycleUpdate(room.doc, update);
      room.snapshots.assertCanApply(room.claims, room.doc, update);
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
    if (encoding.length(encoder) > 1) {
      sendWithBackpressure(
        ws,
        encoding.toUint8Array(encoder),
        "sync",
        backpressurePolicy,
        metrics,
      );
    }
    if (syncType === syncProtocol.messageYjsSyncStep2 && claims.documentKind !== "LESSON_WHITEBOARD" &&
        claims.documentKind !== "LESSON_GAME" && !room.snapshots.hasPending(claims.documentId)) {
      sendMaterialPersistence(ws, claims.documentId, materialPersistenceState(room.doc), backpressurePolicy, metrics);
    }
    return;
  }

  if (messageType === messageMaterialViewport) {
    const claims = connectionClaims.get(ws);
    if (!claims?.canPublishMaterialViewport || !claims.materialId || claims.documentKind === "LESSON_GAME") {
      throw new Error("material viewport publication is forbidden");
    }
    applyMaterialViewportCommand(
      room.doc,
      decoding.readVarUint8Array(decoder),
      claims.materialId!,
      room.connections.get(ws) ?? new Set(),
    );
    return;
  }

  if (messageType === messageAwareness) {
    const update = decoding.readVarUint8Array(decoder);
    assertAwarenessClientOwnership(ws, awarenessClientIds(update), room.connections);
    const claims = connectionClaims.get(ws);
    if (!claims) {
      throw new Error("missing collaboration claims");
    }
    awarenessProtocol.applyAwarenessUpdate(
      room.awareness,
      authorizeAwarenessUpdate(update, claims.canPublishMaterialViewport),
      ws,
    );
    return;
  }

  if (messageType === messageEphemeral) {
    const relayStartedAt = performance.now();
    const payload = decoding.readVarUint8Array(decoder);
    if (payload.byteLength > maxEphemeralPayloadBytes) {
      throw new Error("ephemeral payload is too large");
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageEphemeral);
    encoding.writeVarUint8Array(encoder, payload);
    const encoded = encoding.toUint8Array(encoder);
    room.connections.forEach((_controlledIds, connection) => {
      if (
        connection !== ws
        && isYjsSocket(connection)
        && connection.readyState === connection.OPEN
      ) {
        sendWithBackpressure(connection, encoded, "ephemeral", backpressurePolicy, metrics);
      }
    });
    metrics.recordEphemeralRelay(payload.byteLength, (performance.now() - relayStartedAt) / 1000);
    return;
  }

  throw new Error("unsupported collaboration message");
}

function handleGameMessage(
  room: CollaborationRoom,
  ws: WebSocket,
  message: RawData,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const relayStartedAt = performance.now();
  const bytes = rawDataToUint8Array(message);
  const validated = validateGameFrame(bytes);
  room.connections.forEach((_controlledIds, connection) => {
    if (
      connection !== ws
      && isGameSocket(connection)
      && connection.readyState === connection.OPEN
    ) {
      sendWithBackpressure(connection, bytes, "game", backpressurePolicy, metrics);
    }
  });
  metrics.recordGameRelay(
    validated.type,
    validated.payloadBytes,
    (performance.now() - relayStartedAt) / 1000,
  );
}

function sendSyncStep1(
  ws: WebSocket,
  doc: Y.Doc,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeSyncStep1(encoder, doc);
  sendWithBackpressure(ws, encoding.toUint8Array(encoder), "sync", backpressurePolicy, metrics);
}

function sendSyncUpdate(
  ws: WebSocket,
  update: Uint8Array,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeUpdate(encoder, update);
  sendWithBackpressure(ws, encoding.toUint8Array(encoder), "sync", backpressurePolicy, metrics);
}

function sendCurrentAwareness(
  ws: WebSocket,
  awareness: awarenessProtocol.Awareness,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  const states = [...awareness.getStates().keys()];
  if (states.length === 0) {
    return;
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageAwareness);
  encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, states));
  sendWithBackpressure(
    ws,
    encoding.toUint8Array(encoder),
    "awareness",
    backpressurePolicy,
    metrics,
  );
}

function broadcastAwareness(
  room: CollaborationRoom,
  changedClients: number[],
  origin: WebSocket | null,
  backpressurePolicy: CollaborationBackpressurePolicy,
  metrics: CollaborationMetrics,
): void {
  if (changedClients.length === 0) {
    return;
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageAwareness);
  encoding.writeVarUint8Array(
    encoder,
    awarenessProtocol.encodeAwarenessUpdate(room.awareness, changedClients),
  );
  const payload = encoding.toUint8Array(encoder);
  room.connections.forEach((_controlledIds, connection) => {
    if (
      connection !== origin
      && isYjsSocket(connection)
      && connection.readyState === connection.OPEN
    ) {
      sendWithBackpressure(connection, payload, "awareness", backpressurePolicy, metrics);
    }
  });
}

function isGameSocket(ws: WebSocket): boolean {
  return ws.protocol === gameRealtimeSubprotocol;
}

function isExternalActivitySocket(ws: WebSocket): boolean {
  return ws.protocol === externalActivityRealtimeSubprotocol;
}

function isYjsSocket(ws: WebSocket): boolean {
  return !isGameSocket(ws) && !isExternalActivitySocket(ws);
}

function socketChannel(ws: WebSocket): "yjs" | "game" | "external-activity" {
  if (isGameSocket(ws)) return "game";
  if (isExternalActivitySocket(ws)) return "external-activity";
  return "yjs";
}

function requestedSubprotocols(request: http.IncomingMessage): string[] {
  const header = request.headers["sec-websocket-protocol"];
  return typeof header === "string"
    ? header.split(",").map((value) => value.trim()).filter(Boolean)
    : [];
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data));
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function runCatching<T>(action: () => T): { value: T; error?: never } | { value?: never; error: unknown } {
  try {
    return { value: action() };
  } catch (error) {
    return { error };
  }
}

function shutdown(
  server: http.Server,
  wss: WebSocketServer,
  snapshots: SnapshotQueue,
  heartbeat: CollaborationHeartbeat,
): void {
  heartbeat.stop();
  snapshots.stop();
  void snapshots.flushAll().finally(() => {
    wss.close();
    server.close(() => {
      process.exit(0);
    });
  });
}

void main();
