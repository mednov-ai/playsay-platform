import { inputResult, type ExternalInput, type InputResult, type PageCommand } from "./protocol";
import { pointerButtonMask, trustedInputCommand } from "./trusted-input";

export type DispatchViewport = {
  height: number;
  refreshedAt: number;
  revision: number;
  width: number;
};

export type DispatchSession = {
  inputEnabled: boolean;
  pressedButtons?: number;
  targetTabId: number;
  viewport?: DispatchViewport;
};

export const maximumRememberedResults = 500;

/**
 * Dispatches trusted provider input. Viewport geometry is refreshed by provider lifecycle events
 * and only fetched here when it is missing. The per-event result history used for deduplication is
 * kept in memory only, so the input path never writes extension storage.
 */
export function createInputDispatcher({
  refreshViewport,
  sendCommand,
  targetAvailable,
}: {
  refreshViewport: (session: DispatchSession) => Promise<void>;
  sendCommand: (targetTabId: number, method: string, params: Record<string, unknown>) => Promise<void>;
  targetAvailable: (targetTabId: number) => boolean | Promise<boolean>;
}) {
  const resultsBySession = new Map<string, Map<string, InputResult>>();

  function remember(command: PageCommand, result: InputResult): InputResult {
    let results = resultsBySession.get(command.sessionId);
    if (!results) {
      results = new Map();
      resultsBySession.set(command.sessionId, results);
    }
    results.set(result.eventId, result);
    if (results.size > maximumRememberedResults) {
      const oldest = results.keys().next().value;
      if (oldest !== undefined) results.delete(oldest);
    }
    return result;
  }

  const dispatch = async (command: PageCommand, session: DispatchSession | null): Promise<InputResult> => {
    const remembered = resultsBySession.get(command.sessionId)?.get(command.eventId!);
    if (remembered) return remembered;

    // A missing session is not remembered: a later session must not inherit this answer.
    if (!session) return inputResult(command, "STALE_SESSION");
    const finish = (result: InputResult) => remember(command, result);
    if (!session.inputEnabled) return finish(inputResult(command, "INPUT_DISABLED"));
    if (!await targetAvailable(session.targetTabId)) {
      return finish(inputResult(command, "TARGET_UNAVAILABLE"));
    }

    if (!session.viewport) {
      try {
        await refreshViewport(session);
      } catch {
        return finish(inputResult(command, "VIEWPORT_STALE"));
      }
    }
    const viewport = session.viewport;
    if (!viewport || viewport.width <= 0 || viewport.height <= 0) {
      return finish(inputResult(command, "VIEWPORT_STALE"));
    }

    const input = command.input as ExternalInput;
    if (input.type === "pointer") {
      const nextMask = pointerButtonMask(input);
      if (nextMask >= 0) session.pressedButtons = nextMask;
    }
    const trusted = trustedInputCommand(input, viewport, session.pressedButtons ?? 0, command.frameAspect);
    try {
      await sendCommand(session.targetTabId, trusted.method, trusted.params);
      return finish(inputResult(command, "DISPATCHED", viewport.revision));
    } catch {
      return finish(inputResult(command, "DEBUGGER_FAILED", viewport.revision));
    }
  };

  return Object.assign(dispatch, {
    forgetSession: (sessionId: string) => { resultsBySession.delete(sessionId); },
    remember,
  });
}

/** Tracks provider-tab liveness from tab lifecycle events; looks a tab up only when unknown. */
export function createTargetTracker(lookup: (targetTabId: number) => Promise<boolean>) {
  const open = new Set<number>();
  const closed = new Set<number>();
  return {
    available: (targetTabId: number): boolean | Promise<boolean> => {
      if (closed.has(targetTabId)) return false;
      if (open.has(targetTabId)) return true;
      return lookup(targetTabId).then((available) => {
        if (closed.has(targetTabId)) return false;
        (available ? open : closed).add(targetTabId);
        return available;
      });
    },
    markClosed: (targetTabId: number) => { open.delete(targetTabId); closed.add(targetTabId); },
    markOpen: (targetTabId: number) => { closed.delete(targetTabId); open.add(targetTabId); },
  };
}
