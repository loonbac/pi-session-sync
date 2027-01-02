import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

export type CloudflareAccessConfig =
  | { kind: "disabled" }
  | { kind: "enabled"; teamDomain: string; aud: string }
  | { kind: "invalid"; reason: string };

export interface SyncConfig {
  serverHost: string;
  serverPort: number;
  /** Base URL used by the Pi extension to reach the sync hub (PI_SYNC_URL or http://serverHost:serverPort). */
  clientBaseUrl: string;
  /** Human-readable host name published by this machine (PI_SYNC_HOST_LABEL or os.hostname()). */
  hostLabel: string;
  /** True when the extension should open an outbound SSE /inbox stream to the hub. */
  inboxEnabled: boolean;
  /** Device token callers must present; empty means the daemon must not serve. */
  deviceToken: string;
  hasToken: boolean;
  /** Optional Cloudflare Access JWT verification for browser/PWA requests. */
  cloudflareAccess: CloudflareAccessConfig;
  /** How long a session stays live without reporting, in milliseconds. */
  sessionTtlMs: number;
  /** Where the subagent task records live, when it is not the machine default. */
  subagentTasksDir?: string;
  /** How often the subagent count is re-read, in milliseconds. */
  subagentRefreshMs: number;
  /** How often an open session re-publishes to stay live, in milliseconds. */
  heartbeatMs: number;
  /** Directory outside git holding persistent daemon state (VAPID keys, push subscriptions). */
  stateDir: string;
  /** Binario Pi que el daemon lanza para sesiones gestionadas (S2). */
  piBin: string;
  /** Binario agy que el daemon usa para consultar la cuota de Antigravity. */
  agyBin: string;
  /** Raíz del sistema de archivos que el explorador de carpetas puede listar (S3). */
  fsRoot: string;
  /** Dónde persisten los workspaces gestionados (S3). */
  workspacesFile: string;
  /** Contact URI (`mailto:` or `https://`) included in VAPID JWT `sub` claim. */
  vapidSubject: string;
  /** How often the daemon checks configured Pi plugins for updates, in milliseconds. */
  pluginCheckIntervalMs: number;
  /** Auto-answer agent-declared reversible ask_user_* approvals (PI_SYNC_AUTOANSWER_REVERSIBLE=0/false disables). */
  autoAnswerReversible: boolean;
  /** Optional local CDP URL for the live browser panel (PI_SYNC_BROWSER_URL, e.g. http://127.0.0.1:9222). */
  browserCdpUrl?: string;
  /** Optional bearer token for the CDP browser endpoint (PI_SYNC_BROWSER_TOKEN). */
  browserCdpToken?: string;
}

const DEFAULT_PORT = 42771;
const TEAM_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

function resolveCloudflareAccess(
  rawTeam: string | undefined,
  rawAud: string | undefined
): CloudflareAccessConfig {
  const teamInput = rawTeam?.trim() ?? "";
  const aud = rawAud?.trim() ?? "";
  if (!teamInput && !aud) return { kind: "disabled" };
  if (!teamInput || !aud) {
    return {
      kind: "invalid",
      reason: "both PI_SYNC_CF_ACCESS_TEAM and PI_SYNC_CF_ACCESS_AUD must be set"
    };
  }
  const normalized = teamInput.replace(/^https:\/\//i, "").replace(/\/+$/, "");
  if (!TEAM_DOMAIN_PATTERN.test(normalized)) {
    return {
      kind: "invalid",
      reason: "PI_SYNC_CF_ACCESS_TEAM must be a valid hostname (e.g. team.cloudflareaccess.com)"
    };
  }
  return { kind: "enabled", teamDomain: normalized.toLowerCase(), aud };
}

function resolveAutoAnswerReversible(raw: string | undefined): boolean {
  const normalized = raw?.trim().toLowerCase() ?? "";
  return normalized !== "0" && normalized !== "false";
}

function port(value: string | undefined): number {
  if (!value) return DEFAULT_PORT;
  const parsed = Number(value);
  // 0 is a real port: ephemeral. Anything outside 0-65535 falls back.
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return DEFAULT_PORT;
  return parsed;
}

function positiveMs(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.floor(parsed);
}

function resolveClientBaseUrl(rawUrl: string | undefined, serverHost: string, serverPort: number): {
  baseUrl: string;
  isRemote: boolean;
} {
  const trimmed = rawUrl?.trim();
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const host = parsed.hostname.toLowerCase();
        const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
        return {
          baseUrl: trimmed.replace(/\/+$/, ""),
          isRemote: !isLoopback
        };
      }
    } catch {
      // Malformed PI_SYNC_URL falls back to host:port.
    }
  }
  return {
    baseUrl: `http://${serverHost}:${serverPort}`,
    isRemote: false
  };
}

function readUrlFromFile(env: NodeJS.ProcessEnv): string | undefined {
  if (env.PI_SYNC_HOST?.trim() || env.PI_SYNC_PORT?.trim()) return undefined;
  const explicitFile = env.PI_SYNC_URL_FILE?.trim();
  const filePath = explicitFile || (env.HOME?.trim() ? join(env.HOME.trim(), ".config", "pi-sync", "url") : undefined);
  if (!filePath) return undefined;
  try {
    const content = readFileSync(filePath, "utf8").trim();
    return content || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The daemon's configuration, from the environment with safe defaults.
 *
 * A garbage port never becomes a listening socket and a garbage timeout never
 * becomes a dead TTL: both fall back. A blank token is no token — the daemon
 * refuses to serve without one because session cwds and pending approvals are
 * not public, and without auth any local process could invent sessions.
 */
export function resolveSyncConfig(env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const deviceToken = env.PI_SYNC_TOKEN?.trim() ?? "";
  const stateDir =
    env.PI_SYNC_STATE_DIR?.trim() ||
    join(env.XDG_STATE_HOME?.trim() || join(homedir(), ".local", "state"), "pi-session-sync");
  const serverHost = env.PI_SYNC_HOST?.trim() || "127.0.0.1";
  const serverPort = port(env.PI_SYNC_PORT?.trim());
  const rawUrl = env.PI_SYNC_URL?.trim() || readUrlFromFile(env);
  const client = resolveClientBaseUrl(rawUrl, serverHost, serverPort);
  const hostLabel = env.PI_SYNC_HOST_LABEL?.trim() || hostname();
  const inboxEnabled = env.PI_SYNC_INBOX?.trim() === "1" || client.isRemote;
  return {
    serverHost,
    serverPort,
    clientBaseUrl: client.baseUrl,
    hostLabel,
    inboxEnabled,
    deviceToken,
    hasToken: deviceToken.length > 0,
    cloudflareAccess: resolveCloudflareAccess(env.PI_SYNC_CF_ACCESS_TEAM, env.PI_SYNC_CF_ACCESS_AUD),
    sessionTtlMs: positiveMs(env.PI_SYNC_SESSION_TTL_MS?.trim(), 300_000),
    subagentTasksDir: env.PI_SYNC_SUBAGENT_TASKS_DIR?.trim() || undefined,
    subagentRefreshMs: positiveMs(env.PI_SYNC_SUBAGENT_REFRESH_MS?.trim(), 15_000),
    heartbeatMs: positiveMs(env.PI_SYNC_HEARTBEAT_MS?.trim(), 60_000),
    stateDir,
    piBin: env.PI_SYNC_PI_BIN?.trim() || "pi",
    agyBin: env.PI_SYNC_AGY_BIN?.trim() || "agy",
    fsRoot: env.PI_SYNC_FS_ROOT?.trim() || homedir(),
    workspacesFile: env.PI_SYNC_WORKSPACES_FILE?.trim() || join(stateDir, "workspaces.json"),
    vapidSubject: env.PI_SYNC_VAPID_SUBJECT?.trim() || "https://github.com/loonbac/pi-session-sync",
    pluginCheckIntervalMs: positiveMs(env.PI_SYNC_PLUGIN_CHECK_INTERVAL_MS?.trim(), 1_800_000),
    autoAnswerReversible: resolveAutoAnswerReversible(env.PI_SYNC_AUTOANSWER_REVERSIBLE),
    ...(env.PI_SYNC_BROWSER_URL?.trim() ? { browserCdpUrl: env.PI_SYNC_BROWSER_URL.trim() } : {}),
    ...(env.PI_SYNC_BROWSER_TOKEN?.trim() ? { browserCdpToken: env.PI_SYNC_BROWSER_TOKEN.trim() } : {})
  };
}
