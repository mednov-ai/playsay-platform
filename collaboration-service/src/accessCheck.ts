import type { WebSocket } from "ws";

/** The API did not answer the access question, so access is neither confirmed nor revoked. */
export class AccessCheckUnavailableError extends Error {}

/** Asks the API whether a participant still has access. Only a 4xx answer counts as a refusal. */
export async function requestAccessPolicy(
  config: { playsayApiBaseUrl: string; collaborationServiceToken: string },
  path: string,
  body: Record<string, unknown>,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(new URL(path, config.playsayApiBaseUrl), {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
      headers: { "content-type": "application/json", "x-playsay-collaboration-service-token": config.collaborationServiceToken },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AccessCheckUnavailableError("access check failed");
  }
  if (response.ok) return response;
  await response.body?.cancel().catch(() => undefined);
  const refused = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
  if (refused) throw new Error("access refused");
  throw new AccessCheckUnavailableError("access check failed");
}

/** Both outcomes disconnect. 1013 lets the client ask for fresh access; 1008 is final. */
export function closeAfterAccessFailure(ws: Pick<WebSocket, "close">, error: unknown, refusedReason: string): void {
  if (error instanceof AccessCheckUnavailableError) ws.close(1013, "access check unavailable");
  else ws.close(1008, refusedReason);
}
