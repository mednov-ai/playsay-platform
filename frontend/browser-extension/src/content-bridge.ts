import {
  extensionReadyEvent,
  inputResult,
  isPingCommand,
  parseInputResult,
  parsePageCommand,
  type PageCommand,
} from "./protocol";

export async function forwardPageCommand(
  command: PageCommand,
  send: (command: PageCommand) => Promise<unknown>,
  post: (event: unknown) => void,
): Promise<void> {
  try {
    const response = await send(command);
    if (command.type !== "INPUT") return;
    post(parseInputResult(response, command) ?? inputResult(command, "BRIDGE_UNAVAILABLE"));
  } catch {
    if (command.type === "INPUT") post(inputResult(command, "BRIDGE_UNAVAILABLE"));
  }
}

export type PageMessage = {
  data: unknown;
  origin: string;
  source: unknown;
};

/**
 * Routes one `window` message on a trusted Honey School page. Only same-window, same-origin
 * messages on the page channel are considered; a probe is answered locally and a valid command is
 * forwarded to the service worker.
 */
export function routePageMessage(
  message: PageMessage,
  page: { channel: string; origin: string; window: unknown },
  deps: {
    extensionVersion: string;
    post: (event: unknown) => void;
    send: (command: PageCommand) => Promise<unknown>;
  },
): "ping" | "command" | "ignored" {
  if (message.source !== page.window || message.origin !== page.origin) return "ignored";
  const data = message.data as { channel?: unknown; command?: unknown } | null;
  if (!data || typeof data !== "object" || data.channel !== page.channel) return "ignored";
  if (isPingCommand(data.command)) {
    deps.post(extensionReadyEvent(deps.extensionVersion));
    return "ping";
  }
  const command = parsePageCommand(data.command);
  if (!command) return "ignored";
  void forwardPageCommand(command, deps.send, deps.post);
  return "command";
}
