import { requestAccessPolicy } from "./accessCheck.js";
import type { CollaborationClaims } from "./rooms.js";

/** Revalidate material access independently of the lifetime of an issued websocket token. */
export async function requireMaterialAccess(
  config: { playsayApiBaseUrl: string; collaborationServiceToken: string },
  claims: CollaborationClaims,
): Promise<void> {
  const response = await requestAccessPolicy(
    config,
    `/internal/collaboration-documents/${claims.documentId}/policy`,
    { subject: claims.subject },
  );
  await response.body?.cancel();
}
