import type { TFunction } from "i18next";
import { ArrowLeft, Loader2, RefreshCw, RotateCcw, Unplug } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { Button } from "../../../../components/ui/button";
import { useAppTranslation } from "../../../../shared/i18n";
import type { ExternalActivityInput, ExternalActivityPhase } from "../../../classroom/model/externalActivityProtocol";
import type { MaterialEditorBlock, MaterialExternalActivitySync } from "../../model/materialDocument";

export function externalActivityContentRect({
  surfaceHeight,
  surfaceWidth,
  videoHeight,
  videoWidth,
}: {
  surfaceHeight: number;
  surfaceWidth: number;
  videoHeight: number;
  videoWidth: number;
}) {
  if (!surfaceWidth || !surfaceHeight || !videoWidth || !videoHeight) return null;
  const scale = Math.min(surfaceWidth / videoWidth, surfaceHeight / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;

  return {
    height,
    left: (surfaceWidth - width) / 2,
    top: (surfaceHeight - height) / 2,
    width,
  };
}

export function externalActivityPoint({
  clientX,
  clientY,
  surface,
  videoHeight,
  videoWidth,
}: {
  clientX: number;
  clientY: number;
  surface: { height: number; left: number; top: number; width: number };
  videoHeight: number;
  videoWidth: number;
}) {
  const content = externalActivityContentRect({
    surfaceHeight: surface.height,
    surfaceWidth: surface.width,
    videoHeight,
    videoWidth,
  });
  if (!content) return null;
  const localX = Math.min(content.width, Math.max(0, clientX - surface.left - content.left));
  const localY = Math.min(content.height, Math.max(0, clientY - surface.top - content.top));

  return {
    normalizedX: localX / content.width,
    normalizedY: localY / content.height,
    sourceHeight: videoHeight,
    sourceWidth: videoWidth,
    x: Math.round((localX / content.width) * videoWidth),
    y: Math.round((localY / content.height) * videoHeight),
  };
}

/**
 * Press and release always reach the provider. Movement does only while a button is held and the
 * host extension supports the drag path; hover movement stays a cursor-only update.
 */
export function shouldSendExternalActivityPointerInput(
  action: "move" | "down" | "up",
  buttonHeld = false,
  dragInput = false,
) {
  return action !== "move" || (buttonHeld && dragInput);
}

export const externalActivityPointerMoveIntervalMs = 33;

export function ExternalActivityFrame({ block, sync }: { block: MaterialEditorBlock; sync: MaterialExternalActivitySync }) {
  const { t } = useAppTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  const lastMoveRef = useRef(0);
  // Sends the last throttled cursor position, so a fast movement does not end at an older point.
  const trailingCursorRef = useRef<number | null>(null);
  const buttonHeldRef = useRef(false);
  const heldButtonRef = useRef<"left" | "middle" | "right">("left");
  // Latest held-button position skipped by the move throttle; flushed before the release.
  const pendingDragMoveRef = useRef<Extract<ExternalActivityInput, { type: "pointer" }> | null>(null);
  const pendingWheelInputRef = useRef<Extract<ExternalActivityInput, { type: "scroll" }> | null>(null);
  const wheelFrameRef = useRef<number | null>(null);
  const [cursorFrame, setCursorFrame] = useState<{ height: number; left: number; top: number; width: number } | null>(null);
  const active = sync.active;

  const updateCursorFrame = useCallback(() => {
    const surface = surfaceRef.current;
    const video = videoRef.current;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    const next = externalActivityContentRect({
      surfaceHeight: rect.height,
      surfaceWidth: rect.width,
      videoHeight: video?.videoHeight || 720,
      videoWidth: video?.videoWidth || 1280,
    });
    setCursorFrame((current) => (
      current && next
      && current.height === next.height
      && current.left === next.left
      && current.top === next.top
      && current.width === next.width
        ? current
        : next
    ));
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = sync.mediaStream;
    if (sync.mediaStream) void video.play().catch(() => undefined);
    return () => { video.srcObject = null; };
  }, [sync.mediaStream]);

  useEffect(() => {
    const surface = surfaceRef.current;
    const video = videoRef.current;
    if (!surface || !video) return;
    updateCursorFrame();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateCursorFrame);
    observer?.observe(surface);
    video.addEventListener("loadedmetadata", updateCursorFrame);
    video.addEventListener("resize", updateCursorFrame);
    return () => {
      observer?.disconnect();
      video.removeEventListener("loadedmetadata", updateCursorFrame);
      video.removeEventListener("resize", updateCursorFrame);
    };
  }, [sync.mediaStream, updateCursorFrame]);

  useEffect(() => {
    if (active?.phase === "ERROR" && sync.isHost && active.errorCode !== "FEATURE_UNAVAILABLE") {
      retryButtonRef.current?.focus();
    }
  }, [active?.errorCode, active?.phase, sync.isHost]);

  const cancelTrailingCursor = useCallback(() => {
    if (trailingCursorRef.current !== null) window.clearTimeout(trailingCursorRef.current);
    trailingCursorRef.current = null;
  }, []);

  useEffect(() => cancelTrailingCursor, [active?.sessionId, cancelTrailingCursor]);

  useEffect(() => () => {
    if (wheelFrameRef.current !== null) window.cancelAnimationFrame(wheelFrameRef.current);
    wheelFrameRef.current = null;
    pendingWheelInputRef.current = null;
  }, []);

  function point(event: PointerEvent | WheelEvent) {
    const surface = surfaceRef.current;
    const video = videoRef.current;
    if (!surface) return null;
    const rect = surface.getBoundingClientRect();
    return externalActivityPoint({
      clientX: event.clientX,
      clientY: event.clientY,
      surface: rect,
      videoHeight: video?.videoHeight || 720,
      videoWidth: video?.videoWidth || 1280,
    });
  }

  function pointer(event: PointerEvent<HTMLDivElement>, action: "move" | "down" | "up") {
    const position = point(event);
    if (!position) return;
    const dragInput = Boolean(active?.dragInput);
    const input: Extract<ExternalActivityInput, { type: "pointer" }> = {
      type: "pointer",
      action,
      normalizedX: position.normalizedX,
      normalizedY: position.normalizedY,
      x: position.x,
      y: position.y,
      sourceHeight: position.sourceHeight,
      sourceWidth: position.sourceWidth,
      button: event.button === 1 ? "middle" : event.button === 2 ? "right" : "left",
      clickCount: event.detail || 1,
    };
    const now = performance.now();
    const sinceLastMove = now - lastMoveRef.current;
    cancelTrailingCursor();
    if (action === "move" && sinceLastMove < externalActivityPointerMoveIntervalMs) {
      trailingCursorRef.current = window.setTimeout(() => {
        trailingCursorRef.current = null;
        lastMoveRef.current = performance.now();
        sync.sendCursor(position.normalizedX, position.normalizedY);
      }, externalActivityPointerMoveIntervalMs - sinceLastMove);
      if (buttonHeldRef.current && dragInput) pendingDragMoveRef.current = { ...input, button: heldButtonRef.current };
      return;
    }
    lastMoveRef.current = now;
    sync.sendCursor(position.normalizedX, position.normalizedY);
    if (action === "down") {
      buttonHeldRef.current = true;
      heldButtonRef.current = input.button ?? "left";
      pendingDragMoveRef.current = null;
    }
    if (action === "up") {
      const pendingMove = pendingDragMoveRef.current;
      pendingDragMoveRef.current = null;
      if (pendingMove && buttonHeldRef.current && dragInput) sync.sendInput(pendingMove);
      buttonHeldRef.current = false;
    }
    if (!shouldSendExternalActivityPointerInput(action, buttonHeldRef.current, dragInput)) return;
    if (action === "move") {
      pendingDragMoveRef.current = null;
      sync.sendInput({ ...input, button: heldButtonRef.current });
      return;
    }
    sync.sendInput(input);
  }

  function releaseInterruptedPointer(event: PointerEvent<HTMLDivElement>) {
    // A cancelled gesture must not leave the provider with a pressed button.
    if (!buttonHeldRef.current) return;
    pointer(event, "up");
  }

  function keyboard(event: KeyboardEvent<HTMLElement>, action: "down" | "up") {
    if (event.key === "Tab") event.preventDefault();
    sync.sendInput({
      type: "key",
      action,
      key: event.key,
      code: event.code,
      text: action === "down" && event.key.length === 1 ? event.key : "",
      modifiers: (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0),
    });
  }

  function queueWheelInput(input: Extract<ExternalActivityInput, { type: "scroll" }>) {
    const pending = pendingWheelInputRef.current;
    pendingWheelInputRef.current = pending
      ? { ...input, deltaX: pending.deltaX + input.deltaX, deltaY: pending.deltaY + input.deltaY }
      : input;
    if (wheelFrameRef.current !== null) return;
    wheelFrameRef.current = window.requestAnimationFrame(() => {
      wheelFrameRef.current = null;
      const next = pendingWheelInputRef.current;
      pendingWheelInputRef.current = null;
      if (next) sync.sendInput(next);
    });
  }

  function exportDiagnostics() {
    if (!sync.exportDiagnostics) return;
    const url = URL.createObjectURL(new Blob([sync.exportDiagnostics()], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "honey-school-external-activity-diagnostics.json";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const connectingStudentStream = !sync.isHost && active?.phase === "ACTIVE" && !sync.mediaStream;
  const waiting = !active || connectingStudentStream || ["REQUESTED", "OPENING_PROVIDER", "AWAITING_EXTENSION", "AWAITING_ACTION", "STARTING"].includes(active.phase);
  const waitingCopy = externalActivityWaitingCopy(t, active?.phase, sync.isHost, connectingStudentStream);
  const errorMessage = externalActivityErrorMessage(t, active?.errorCode);
  const inputStatusMessage = externalActivityInputStatusMessage(t, sync.inputStatus?.code);

  return (
    <section className="playsay-external-activity-frame" data-phase={active?.phase ?? "IDLE"}>
      <header className="playsay-external-activity-toolbar">
        <div>
          <strong>{block.title}</strong>
          <small>{block.provider ?? "EXPERIMENTAL"}</small>
        </div>
        {sync.isHost ? (
          <div className="playsay-external-activity-actions">
            {active?.phase === "ACTIVE" ? (
              <Button onClick={sync.reload} type="button" variant="outline"><RefreshCw className="h-4 w-4" />{t("materials.externalActivity.reload")}</Button>
            ) : null}
            {active?.phase !== "ERROR" && !sync.inputStatus ? (
              <Button onClick={sync.returnToLesson} type="button"><ArrowLeft className="h-4 w-4" />{t("materials.externalActivity.returnToLesson")}</Button>
            ) : null}
          </div>
        ) : null}
      </header>

      <div
        aria-label={t("materials.externalActivity.interactionSurface")}
        className="playsay-external-activity-surface"
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => keyboard(event, "down")}
        onKeyUp={(event) => keyboard(event, "up")}
        onPointerDown={(event) => {
          event.currentTarget.focus();
          mobileInputRef.current?.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer(event, "down");
        }}
        onPointerMove={(event) => pointer(event, "move")}
        onPointerUp={(event) => pointer(event, "up")}
        onPointerCancel={releaseInterruptedPointer}
        onLostPointerCapture={releaseInterruptedPointer}
        onWheel={(event) => {
          const position = point(event);
          if (position) queueWheelInput({
            type: "scroll",
            normalizedX: position.normalizedX,
            normalizedY: position.normalizedY,
            x: position.x,
            y: position.y,
            sourceHeight: position.sourceHeight,
            sourceWidth: position.sourceWidth,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
          });
        }}
        ref={surfaceRef}
        role="application"
        tabIndex={0}
      >
        <video autoPlay className="playsay-external-activity-video" muted={sync.isHost} playsInline ref={videoRef} />
        <input
          aria-label={t("materials.externalActivity.mobileKeyboard")}
          className="playsay-external-activity-mobile-input"
          inputMode="text"
          onChange={(event) => {
            for (const character of event.currentTarget.value) {
              sync.sendInput({ type: "key", action: "down", key: character, text: character, code: "", modifiers: 0 });
              sync.sendInput({ type: "key", action: "up", key: character, text: "", code: "", modifiers: 0 });
            }
            event.currentTarget.value = "";
          }}
          onKeyDown={(event) => { event.stopPropagation(); if (event.key.length > 1) keyboard(event, "down"); }}
          onKeyUp={(event) => { event.stopPropagation(); if (event.key.length > 1) keyboard(event, "up"); }}
          ref={mobileInputRef}
          type="text"
        />
        {sync.cursors.map((cursor) => (
          <span
            className="playsay-external-activity-cursor"
            key={cursor.identity}
            style={{
              left: cursorFrame ? `${cursorFrame.left + cursor.x * cursorFrame.width}px` : `${cursor.x * 100}%`,
              top: cursorFrame ? `${cursorFrame.top + cursor.y * cursorFrame.height}px` : `${cursor.y * 100}%`,
              "--playsay-cursor-color": cursor.color,
            } as React.CSSProperties}
          >
            <i />
            <b>{cursor.name}</b>
          </span>
        ))}
        {waiting ? (
          <div aria-live="polite" className="playsay-external-activity-state" data-testid="external-activity-waiting" role="status">
            {active?.phase === "OPENING_PROVIDER" || active?.phase === "STARTING"
              ? <Loader2 className="h-8 w-8 animate-spin text-primary" />
              : <Unplug className="h-8 w-8 text-primary" />}
            <strong>{waitingCopy.title}</strong>
            <span>{waitingCopy.hint}</span>
            {waitingCopy.notice ? (
              <span className="playsay-external-activity-notice" data-testid="external-activity-debugger-notice">
                {waitingCopy.notice}
              </span>
            ) : null}
          </div>
        ) : null}
        {active?.phase === "ACTIVE" && sync.inputStatus ? (
          <div
            className="playsay-external-activity-state"
            data-input-result={sync.inputStatus.code}
            data-input-transport={sync.inputStatus.transport}
            role="alert"
          >
            <Unplug className="h-8 w-8 text-destructive" />
            <strong>{t("materials.externalActivity.inputDegraded")}</strong>
            <span>{inputStatusMessage}</span>
            <code aria-label={t("materials.externalActivity.diagnosticCode", { code: sync.inputStatus.code })}>{sync.inputStatus.code}</code>
            <details>
              <summary>{t("materials.externalActivity.diagnosticsTitle")}</summary>
              {(sync.diagnostics ?? []).slice(-5).map((record) => (
                <code key={`${record.timestamp}:${record.correlationId}`}>
                  {record.timestamp} · {record.stage} · {record.transport} · {record.result} · {record.correlationId}
                </code>
              ))}
              <Button disabled={!sync.exportDiagnostics} onClick={exportDiagnostics} type="button" variant="outline">
                {t("materials.externalActivity.exportDiagnostics")}
              </Button>
            </details>
            <div className="playsay-external-activity-state-actions">
              {sync.isHost ? (
                <Button onClick={sync.retry} type="button"><RotateCcw className="h-4 w-4" />{t("materials.externalActivity.retry")}</Button>
              ) : null}
              <Button onClick={sync.returnToLesson} type="button" variant="outline">
                <ArrowLeft className="h-4 w-4" />{t("materials.externalActivity.returnToLesson")}
              </Button>
            </div>
          </div>
        ) : null}
        {active?.phase === "ERROR" ? (
          <div className="playsay-external-activity-state" data-error-code={sync.isHost ? active.errorCode : undefined} role="alert">
            <Unplug className="h-8 w-8 text-destructive" />
            <strong>{sync.isHost ? t("materials.externalActivity.error") : t("materials.externalActivity.studentStopped")}</strong>
            <span>{sync.isHost ? errorMessage : t("materials.externalActivity.studentStoppedHint")}</span>
            {sync.isHost && active.errorCode ? (
              <code aria-label={t("materials.externalActivity.diagnosticCode", { code: active.errorCode })}>{active.errorCode}</code>
            ) : null}
            <div className="playsay-external-activity-state-actions">
              {sync.isHost && active.errorCode !== "FEATURE_UNAVAILABLE" ? (
                <Button onClick={sync.retry} ref={retryButtonRef} type="button">
                  <RotateCcw className="h-4 w-4" />{t("materials.externalActivity.retry")}
                </Button>
              ) : null}
              <Button onClick={sync.returnToLesson} type="button" variant="outline">
                <ArrowLeft className="h-4 w-4" />{t("materials.externalActivity.returnToLesson")}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function externalActivityWaitingCopy(
  t: TFunction,
  phase: ExternalActivityPhase | undefined,
  isHost: boolean,
  connectingStudentStream = false,
): { title: string; hint: string; notice?: string } {
  if (!isHost) {
    if (connectingStudentStream) {
      return {
        title: t("materials.externalActivity.connectingStream"),
        hint: t("materials.externalActivity.connectingStreamHint"),
      };
    }
    return {
      title: t("materials.externalActivity.waitingForTeacher"),
      hint: t("materials.externalActivity.waitingHint"),
    };
  }
  if (phase === "OPENING_PROVIDER") {
    return {
      title: t("materials.externalActivity.checkingExtension"),
      hint: t("materials.externalActivity.checkingExtensionHint"),
    };
  }
  if (phase === "STARTING") {
    return {
      title: t("materials.externalActivity.startingCapture"),
      hint: t("materials.externalActivity.startingCaptureHint"),
    };
  }
  return {
    title: t("materials.externalActivity.clickExtension"),
    hint: t("materials.externalActivity.clickExtensionHint"),
    notice: t("materials.externalActivity.debuggerNotice"),
  };
}

function externalActivityErrorMessage(t: TFunction, errorCode?: string): string {
  switch (errorCode) {
    case "FEATURE_UNAVAILABLE": return t("materials.externalActivity.errors.featureUnavailable");
    case "EXTENSION_NOT_DETECTED": return t("materials.externalActivity.errors.extensionNotDetected");
    case "EXTENSION_UPDATE_REQUIRED": return t("materials.externalActivity.errors.extensionUpdateRequired");
    case "TARGET_TAB_CLOSED": return t("materials.externalActivity.errors.targetTabClosed");
    case "CAPTURE_PERMISSION_DENIED": return t("materials.externalActivity.errors.capturePermissionDenied");
    case "CAPTURE_NOT_SUPPORTED": return t("materials.externalActivity.errors.captureNotSupported");
    case "CAPTURE_START_FAILED": return t("materials.externalActivity.errors.captureStartFailed");
    default: return t("materials.externalActivity.errors.extensionUnknown");
  }
}

function externalActivityInputStatusMessage(t: TFunction, code?: string): string {
  if (code === "ACK_TIMEOUT") return t("materials.externalActivity.inputErrors.transport");
  if (code === "BRIDGE_UNAVAILABLE" || code === "STALE_SESSION" || code === "INPUT_DISABLED") {
    return t("materials.externalActivity.inputErrors.bridge");
  }
  if (code === "VIEWPORT_STALE") return t("materials.externalActivity.inputErrors.viewport");
  if (code === "DEBUGGER_FAILED" || code === "TARGET_UNAVAILABLE") {
    return t("materials.externalActivity.inputErrors.debugger");
  }
  return t("materials.externalActivity.inputErrors.unknown");
}
