// @vitest-environment jsdom

import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createCollaborationDocumentToken,
  type CollaborationDocument,
  type CollaborationDocumentToken,
} from "../../../shared/api/playsay";
import { createYjsWorkspaceRuntime } from "./yjsRuntime";
import { isInvalidCollaborationDocumentError, useYjsWorkspace } from "./useYjsWorkspace";
import { confirmParallelDraftPersisted } from "./parallelDraftGuard";

const apiMocks = vi.hoisted(() => ({ createToken: vi.fn() }));

vi.mock("../../../shared/api/playsay", () => {
  class MockApiError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    ApiError: MockApiError,
    createCollaborationDocumentToken: apiMocks.createToken,
    isApiStatus: (caught: unknown, status: number) => (
      caught instanceof MockApiError && caught.status === status
    ),
  };
});

vi.mock("./yjsRuntime", () => ({
  createYjsWorkspaceRuntime: vi.fn(() => ({
    destroy: vi.fn(),
    getClientId: () => 42,
    isPersisted: vi.fn(() => false),
    snapshot: () => ({ encoding: "yjs-update-v1", yjsUpdateBase64: "AAA=" }),
    handleSocketMessage: vi.fn(),
    setSocket: vi.fn(),
    startSocketSync: vi.fn(),
  })),
}));

vi.mock("../model/gameRealtimeClient", () => ({
  createGameRealtimeClient: () => ({ close: vi.fn(), setSuspended: vi.fn() }),
}));

vi.mock("../model/gameSyncSessionController", () => ({
  createGameSyncSessionController: () => ({
    close: vi.fn(),
    receiveFallback: vi.fn(),
    replaceCheckpoints: vi.fn(),
  }),
}));

class FakeWebSocket {
  static readonly CLOSED = 3;
  static readonly CLOSING = 2;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  binaryType = "blob";
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  readyState = FakeWebSocket.CONNECTING;
  send = vi.fn();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new CloseEvent("close", { code: 1000 }));
  }

  emitClose(code = 1006): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new CloseEvent("close", { code }));
  }

  emitSync(): void {
    this.onmessage?.(new MessageEvent("message", { data: new Uint8Array([0, 0, 1, 0]).buffer }));
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }
}

const collaborationDocument = {
  createdAt: "2026-09-02T00:00:00Z",
  documentKind: "LESSON_MATERIAL",
  id: "document-1",
  lessonId: "lesson-1",
  materialId: "material-1",
  scope: "GROUP",
  updatedAt: "2026-09-02T00:00:00Z",
  version: 1,
  yjsDocumentId: "yjs-1",
} satisfies CollaborationDocument;

function token(websocketUrl: string): CollaborationDocumentToken {
  return {
    documentId: collaborationDocument.id,
    expiresAt: "2026-09-02T01:00:00Z",
    token: "test-token",
    websocketUrl,
    yjsDocumentId: collaborationDocument.yjsDocumentId,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.mocked(createCollaborationDocumentToken).mockReset();
});

afterEach(() => {
  confirmParallelDraftPersisted("teacher:doc");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("foreground responsiveness through the connection owner", () => {
  const options = { color: "blue", document: collaborationDocument, enabled: true, participantName: "Fixture" };
  function control(socket: FakeWebSocket, value: Record<string, unknown>) {
    const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 4); encoding.writeVarString(encoder, JSON.stringify(value));
    socket.onmessage?.(new MessageEvent("message", { data: encoding.toUint8Array(encoder).buffer }));
  }
  it("suspends the material socket while retaining its runtime and resumes with fresh credentials", async () => {
    vi.mocked(createYjsWorkspaceRuntime).mockClear(); apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    const hook=renderHook(({suspended})=>useYjsWorkspace({...options,suspended}),{initialProps:{suspended:false}});
    await act(async()=>{await Promise.resolve();});act(()=>FakeWebSocket.instances[0].open());
    hook.rerender({suspended:true});await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});
    expect(FakeWebSocket.instances).toHaveLength(1);expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);
    hook.rerender({suspended:false});await act(async()=>{await Promise.resolve();});
    expect(FakeWebSocket.instances).toHaveLength(2);expect(createYjsWorkspaceRuntime).toHaveBeenCalledTimes(1);expect(hook.result.current.workspaceClientId).toBe(42);hook.unmount();
  });
  it("keeps an edited context pending until its saved state is confirmed", async () => {
    apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    vi.mocked(createYjsWorkspaceRuntime).mockClear();
    const hook = renderHook(() => useYjsWorkspace({ ...options, preserveDraftKey: "teacher:doc" }));
    await act(async () => { await Promise.resolve(); });
    const socket = FakeWebSocket.instances[0];
    act(() => socket.open());
    const runtime = vi.mocked(createYjsWorkspaceRuntime).mock.results[0].value;
    const update = vi.mocked(createYjsWorkspaceRuntime).mock.calls[0][0].onDocumentUpdate!;
    act(() => update(new Uint8Array([1]), true));
    expect(hook.result.current.hasUnconfirmedDraft).toBe(true);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    const persisted = (documentId: string) => {
      const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 6);
      encoding.writeVarString(encoder, JSON.stringify({ type: "material-persisted", version: 1, documentId, stateVector: "AA==", deleteSet: "AAA=" }));
      socket.onmessage?.(new MessageEvent("message", { data: encoding.toUint8Array(encoder).buffer }));
    };
    act(() => persisted("other-doc"));
    expect(hook.result.current.hasUnconfirmedDraft).toBe(true);
    act(() => persisted("document-1"));
    expect(hook.result.current.hasUnconfirmedDraft).toBe(true);
    vi.mocked(runtime.isPersisted).mockReturnValue(true);
    act(() => persisted("document-1"));
    expect(hook.result.current.hasUnconfirmedDraft).toBe(false);
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    hook.unmount();
  });

  it("replaces a half-open negotiated socket using a fresh token", async () => {
    vi.spyOn(globalThis.document, "visibilityState", "get").mockReturnValue("visible");
    apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); });
    const first = FakeWebSocket.instances[0];
    act(() => { first.open(); control(first, { type: "hello", version: 1, liveness: true }); window.dispatchEvent(new Event("online")); });
    expect(first.send).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(6500); });
    expect(apiMocks.createToken).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(first.readyState).toBe(FakeWebSocket.CLOSED);
    hook.unmount();
  });
  it("keeps a responsive socket and coalesces concurrent wake triggers", async () => {
    vi.spyOn(globalThis.document, "visibilityState", "get").mockReturnValue("visible");
    apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); });
    const first = FakeWebSocket.instances[0];
    act(() => { first.open(); control(first, { type: "hello", version: 1, liveness: true }); window.dispatchEvent(new Event("online")); globalThis.document.dispatchEvent(new Event("visibilitychange")); });
    expect(first.send).toHaveBeenCalledTimes(1);
    const decoder = decoding.createDecoder(first.send.mock.calls[0][0]); decoding.readVarUint(decoder);
    const probe = JSON.parse(decoding.readVarString(decoder));
    act(() => control(first, { type: "ack", version: 1, nonce: probe.nonce }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6500); });
    expect(apiMocks.createToken).toHaveBeenCalledTimes(1);
    expect(first.readyState).toBe(FakeWebSocket.OPEN);
    hook.unmount();
  });
  it("cancels terminal authorization failures instead of polling indefinitely", async () => {
    apiMocks.createToken.mockRejectedValue(new ApiError(403, "FORBIDDEN", "fixture denial"));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); await vi.advanceTimersByTimeAsync(60_000); });
    expect(apiMocks.createToken).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe("error"); hook.unmount();
  });
  it("reports a long outage and still reconnects when the service returns", async () => {
    vi.spyOn(globalThis.document, "visibilityState", "get").mockReturnValue("visible");
    apiMocks.createToken.mockResolvedValueOnce(token("wss://example.test/collab"));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); });
    const first = FakeWebSocket.instances[0];
    act(() => { first.open(); first.emitSync(); });
    expect(hook.result.current.status).toBe("connected");

    apiMocks.createToken.mockRejectedValue(new ApiError(502, "BAD_GATEWAY", "fixture outage"));
    act(() => first.emitClose(1013));
    expect(hook.result.current.status).toBe("reconnecting");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(hook.result.current.status).toBe("error");
    for (let second = 0; second < 25; second += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(hook.result.current.status).toBe("error");
    }

    apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    await act(async () => { await vi.advanceTimersByTimeAsync(13_000); });
    const recovered = FakeWebSocket.instances.at(-1)!;
    expect(recovered).not.toBe(first);
    act(() => { recovered.open(); recovered.emitSync(); });
    expect(hook.result.current.status).toBe("connected");
    hook.unmount();
  });
  it("does not reconnect after access is revoked", async () => {
    apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); });
    act(() => { FakeWebSocket.instances[0].open(); FakeWebSocket.instances[0].emitClose(1008); });
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(apiMocks.createToken).toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe("error"); hook.unmount();
  });
  it("reports half-open recovery at the foreground deadline and keeps one slow retry", async () => {
    vi.spyOn(globalThis.document, "visibilityState", "get").mockReturnValue("visible");
    apiMocks.createToken.mockResolvedValueOnce(token("wss://example.test/collab")).mockImplementation(()=>new Promise(()=>{}));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); });
    const first = FakeWebSocket.instances[0];
    act(() => { first.open(); control(first, { type: "hello", version: 1, liveness: true }); window.dispatchEvent(new Event("online")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(hook.result.current.status).toBe("error");
    const requests=apiMocks.createToken.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    const extra=apiMocks.createToken.mock.calls.length-requests;
    expect(extra).toBeGreaterThan(0); expect(extra).toBeLessThanOrEqual(4);
    expect(hook.result.current.status).toBe("error"); hook.unmount();
  });
  it("does not send probes to an older server", async () => {
    vi.spyOn(globalThis.document, "visibilityState", "get").mockReturnValue("visible");
    apiMocks.createToken.mockResolvedValue(token("wss://example.test/collab"));
    const hook = renderHook(() => useYjsWorkspace(options));
    await act(async () => { await Promise.resolve(); });
    const first = FakeWebSocket.instances[0];
    act(() => { first.open(); window.dispatchEvent(new Event("online")); });
    expect(first.send).not.toHaveBeenCalled(); hook.unmount();
  });
});

describe("isInvalidCollaborationDocumentError", () => {
  it("treats missing and retired documents as terminal for the current socket", () => {
    expect(isInvalidCollaborationDocumentError(new ApiError(404, "NOT_FOUND", "missing"))).toBe(true);
    expect(isInvalidCollaborationDocumentError(new ApiError(410, "GONE", "retired"))).toBe(true);
  });

  it("keeps transient failures on the reconnect path", () => {
    expect(isInvalidCollaborationDocumentError(new ApiError(503, "UNAVAILABLE", "retry"))).toBe(false);
    expect(isInvalidCollaborationDocumentError(new Error("network"))).toBe(false);
  });
});

describe("useYjsWorkspace socket replacement", () => {
  it("deduplicates connecting triggers and replaces a route with a fresh token", async () => {
    let resolveFirst!: (value: CollaborationDocumentToken) => void;
    vi.mocked(createCollaborationDocumentToken)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(token("wss://online.honeyschool.ru/collab/ws"));

    const { result, unmount } = renderHook(() => useYjsWorkspace({
      color: "#ff0",
      document: collaborationDocument,
      participantName: "Participant",
    }));
    await act(async () => Promise.resolve());
    act(() => {
      window.dispatchEvent(new Event("online"));
      globalThis.document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(createCollaborationDocumentToken).toHaveBeenCalledTimes(1);

    await act(async () => resolveFirst(token("wss://online.honey.school/collab/ws")));
    expect(FakeWebSocket.instances).toHaveLength(1);
    act(() => FakeWebSocket.instances[0].open());
    expect(result.current.status).toBe("connecting");
    act(() => FakeWebSocket.instances[0].emitSync());
    expect(result.current.status).toBe("connected");

    act(() => FakeWebSocket.instances[0].emitClose());
    expect(result.current.reconnectCount).toBe(1);
    await act(async () => { vi.advanceTimersByTime(1_000); await Promise.resolve(); });
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(new URL(FakeWebSocket.instances[1].url).host).toBe("online.honeyschool.ru");
    unmount();
  });

  it("ignores late close events from a superseded socket across repeated recovery", async () => {
    vi.mocked(createCollaborationDocumentToken)
      .mockResolvedValueOnce(token("wss://online.honey.school/collab/ws"))
      .mockResolvedValue(token("wss://online.honeyschool.ru/collab/ws"));
    const { result, unmount } = renderHook(() => useYjsWorkspace({
      color: "#ff0",
      document: collaborationDocument,
      participantName: "Participant",
    }));
    await act(async () => Promise.resolve());
    expect(FakeWebSocket.instances).toHaveLength(1);
    const first = FakeWebSocket.instances[0];
    act(() => first.emitClose());
    await act(async () => { vi.advanceTimersByTime(1_000); await Promise.resolve(); });
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = FakeWebSocket.instances[1];
    act(() => { second.open(); second.emitSync(); });
    const reconnectsAfterReplacement = result.current.reconnectCount;

    act(() => first.emitClose());
    expect(result.current.reconnectCount).toBe(reconnectsAfterReplacement);
    expect(createCollaborationDocumentToken).toHaveBeenCalledTimes(2);

    act(() => second.emitClose());
    await act(async () => { vi.advanceTimersByTime(1_000); await Promise.resolve(); });
    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(createCollaborationDocumentToken).toHaveBeenCalledTimes(3);
    unmount();
  });
});
