import { resolveSyncConfig } from "../shared/config.js";
import type { SessionPublish } from "../shared/types.js";

const PUBLISH_TIMEOUT_MS = 2_000;

function baseUrl(): string {
  const config = resolveSyncConfig();
  return `http://${config.serverHost}:${config.serverPort}`;
}

function authHeaders(): Record<string, string> {
  const config = resolveSyncConfig();
  return config.hasToken ? { Authorization: `Bearer ${config.deviceToken}` } : {};
}

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(`${baseUrl()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`Sync publish failed: ${response.status} ${response.statusText}`);
  }
}

/** Publish this session's state; the daemon aggregates it with the rest. */
export async function publishSession(payload: SessionPublish): Promise<void> {
  await post("/publish", payload);
}

/**
 * Retire this session and keep the others.
 *
 * This is what a session sends when it ends. Telling the daemon to clear
 * everything would wipe the presence of every other open session.
 */
export async function retireSession(sessionId: string): Promise<void> {
  await post("/retire", { sessionId });
}
