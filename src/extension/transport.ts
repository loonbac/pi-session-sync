import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveSyncConfig } from "../shared/config.js";
import type { SessionPublish } from "../shared/types.js";

const PUBLISH_TIMEOUT_MS = 2_000;

export function syncBaseUrl(): string {
  return resolveSyncConfig().clientBaseUrl;
}

/**
 * Where the device token lives when the session was not started with
 * PI_SYNC_TOKEN in its environment (the normal case for TUI sessions).
 * Overridable for tests; defaults to the same file the daemon was given.
 */
function tokenFilePath(): string {
  return process.env.PI_SYNC_TOKEN_FILE?.trim() || join(homedir(), ".config", "pi-sync", "token");
}

export async function syncAuthHeaders(): Promise<Record<string, string>> {
  const config = resolveSyncConfig();
  if (config.hasToken) return { Authorization: `Bearer ${config.deviceToken}` };
  try {
    const fileToken = (await readFile(tokenFilePath(), "utf8")).trim();
    if (fileToken) return { Authorization: `Bearer ${fileToken}` };
  } catch {
    // No token file: publish unauthenticated, the daemon answers 401 and the
    // caller retries later. Same as before, never a crash.
  }
  return {};
}

export async function getJson<T>(path: string, timeoutMs = PUBLISH_TIMEOUT_MS): Promise<T> {
  const response = await fetch(`${syncBaseUrl()}${path}`, {
    method: "GET",
    headers: { ...(await syncAuthHeaders()) },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) {
    throw new Error(`Sync GET ${path} failed: ${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

export async function postJson<T = unknown>(
  path: string,
  body: unknown,
  timeoutMs = PUBLISH_TIMEOUT_MS
): Promise<{ status: number; data: T | null }> {
  const response = await fetch(`${syncBaseUrl()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await syncAuthHeaders()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await response.text();
  let data: T | null = null;
  if (text.trim().length > 0) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = null;
    }
  }
  return { status: response.status, data };
}

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(`${syncBaseUrl()}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(await syncAuthHeaders()) },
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
