import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type ClientErrorKind =
  | "js_error"
  | "unhandled_rejection"
  | "react_boundary"
  | "network"
  | "lifecycle";

export type ClientDevicePlatform = "ios" | "android" | "desktop" | "unknown";

export interface ClientErrorDevice {
  ua: string;
  platform: ClientDevicePlatform;
  standalone: boolean;
  viewport?: string;
}

export type ClientErrorContextValue = string | number | boolean | null;

export interface ClientErrorRecord {
  id: string;
  receivedAt: string;
  clientAt?: string;
  kind: ClientErrorKind;
  message: string;
  stack?: string;
  componentStack?: string;
  url?: string;
  sessionId?: string;
  appVersion?: string;
  device: ClientErrorDevice;
  context?: Record<string, ClientErrorContextValue>;
}

export interface ClientErrorListOptions {
  limit?: number;
  sessionId?: string;
  kind?: ClientErrorKind;
}

export interface ClientErrorLogOptions {
  /** Optional JSONL file path for persisting errors across daemon restarts. */
  file?: string;
  /** Maximum number of records retained in memory and after compaction (default 200). */
  maxEntries?: number;
  /** Clock override for deterministic tests. */
  now?: () => Date;
  /** Optional hook invoked after each accepted record (e.g. structured journal logging). */
  onRecord?: (record: ClientErrorRecord) => void;
}

export interface ClientErrorLog {
  record(input: unknown, fallbackUserAgent?: string): ClientErrorRecord | null;
  list(options?: ClientErrorListOptions): ClientErrorRecord[];
}

const VALID_KINDS = new Set<ClientErrorKind>([
  "js_error",
  "unhandled_rejection",
  "react_boundary",
  "network",
  "lifecycle"
]);

const VALID_PLATFORMS = new Set<ClientDevicePlatform>(["ios", "android", "desktop", "unknown"]);

const DEFAULT_MAX_ENTRIES = 200;
const MAX_MESSAGE_LEN = 1000;
const MAX_STACK_LEN = 4000;
const MAX_COMPONENT_STACK_LEN = 2000;
const MAX_URL_LEN = 512;
const MAX_UA_LEN = 300;
const MAX_CONTEXT_KEYS = 16;
const MAX_CONTEXT_STR_LEN = 256;

const SENSITIVE_KEY_PATTERN = /token|secret|password|authorization|cookie|jwt|key/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  // Strip CR/LF and control chars so client-supplied fields cannot forge
  // extra journal lines or inject terminal escape sequences.
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

/**
 * Strips credentials, bearer tokens, and `?token=` query params so secrets
 * never land in client error logs or systemd journals.
 */
export function sanitizeClientUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    parsed.username = "";
    parsed.password = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    const result = parsed.origin === "https://local.invalid"
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : parsed.toString();
    return result.length > MAX_URL_LEN ? `${result.slice(0, MAX_URL_LEN - 1)}…` : result;
  } catch {
    const redacted = trimmed.replace(/([?&](?:token|auth|key|jwt)=)[^&#]*/gi, "$1[redacted]");
    return redacted.length > MAX_URL_LEN ? `${redacted.slice(0, MAX_URL_LEN - 1)}…` : redacted;
  }
}

export function inferPlatformFromUa(ua: string): ClientDevicePlatform {
  const lower = ua.toLowerCase();
  if (!lower) return "unknown";
  if (/iphone|ipad|ipod/.test(lower)) return "ios";
  if (/android/.test(lower)) return "android";
  if (/macintosh|windows|linux|x11|cros/.test(lower)) return "desktop";
  return "unknown";
}

function sanitizeContext(raw: unknown): Record<string, ClientErrorContextValue> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, ClientErrorContextValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_CONTEXT_KEYS) break;
    if (!key || key.length > 64 || SENSITIVE_KEY_PATTERN.test(key)) continue;
    if (value === null || typeof value === "boolean") {
      out[key] = value;
      count++;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
      count++;
    } else if (typeof value === "string") {
      out[key] = value.length > MAX_CONTEXT_STR_LEN ? `${value.slice(0, MAX_CONTEXT_STR_LEN - 1)}…` : value;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

export function formatClientErrorLogLine(record: ClientErrorRecord): string {
  const parts = [
    "[client-error]",
    `id=${record.id}`,
    `kind=${record.kind}`,
    `platform=${record.device.platform}`,
    `standalone=${record.device.standalone ? "1" : "0"}`,
    `v=${record.appVersion ?? "-"}`,
    `session=${record.sessionId ?? "-"}`,
    `msg=${JSON.stringify(record.message)}`
  ];
  if (record.url) parts.push(`url=${JSON.stringify(record.url)}`);
  if (record.context) parts.push(`ctx=${JSON.stringify(record.context)}`);
  return parts.join(" ");
}

export function parseClientErrorKind(raw: unknown): ClientErrorKind | null {
  return typeof raw === "string" && VALID_KINDS.has(raw as ClientErrorKind)
    ? (raw as ClientErrorKind)
    : null;
}

export function createClientErrorLog(options: ClientErrorLogOptions = {}): ClientErrorLog {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const now = options.now ?? (() => new Date());
  const file = options.file;
  const entries: ClientErrorRecord[] = [];
  let linesOnDisk = 0;

  if (file) {
    try {
      const raw = readFileSync(file, "utf8");
      const lines = raw.split("\n").filter((line) => line.trim().length > 0);
      linesOnDisk = lines.length;
      for (const line of lines.slice(-maxEntries)) {
        try {
          const parsed: unknown = JSON.parse(line);
          if (
            isRecord(parsed) &&
            typeof parsed.id === "string" &&
            typeof parsed.receivedAt === "string" &&
            parseClientErrorKind(parsed.kind) !== null &&
            typeof parsed.message === "string" &&
            isRecord(parsed.device)
          ) {
            entries.push(parsed as unknown as ClientErrorRecord);
          }
        } catch {
          // Ignore corrupt JSONL lines so one bad write never loses the log.
        }
      }
    } catch {
      // Missing log file on first boot is normal.
    }
  }

  const persist = (record: ClientErrorRecord): void => {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (linesOnDisk >= maxEntries * 2) {
        const tmp = `${file}.tmp`;
        const body = `${entries.map((item) => JSON.stringify(item)).join("\n")}\n`;
        writeFileSync(tmp, body, "utf8");
        renameSync(tmp, file);
        linesOnDisk = entries.length;
      } else {
        appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
        linesOnDisk++;
      }
    } catch {
      // Best-effort persistence: never crash the sync daemon over error log I/O.
    }
  };

  return {
    record(input: unknown, fallbackUserAgent?: string): ClientErrorRecord | null {
      if (!isRecord(input)) return null;
      const kind = parseClientErrorKind(input.kind);
      const message = clampString(input.message, MAX_MESSAGE_LEN);
      if (!kind || !message) return null;

      const rawDevice = isRecord(input.device) ? input.device : {};
      const ua = clampString(rawDevice.ua, MAX_UA_LEN) ?? clampString(fallbackUserAgent, MAX_UA_LEN) ?? "";
      const platform =
        typeof rawDevice.platform === "string" && VALID_PLATFORMS.has(rawDevice.platform as ClientDevicePlatform)
          ? (rawDevice.platform as ClientDevicePlatform)
          : inferPlatformFromUa(ua);
      const standalone = rawDevice.standalone === true;
      const viewport = clampString(rawDevice.viewport, 32);

      const clientAtRaw = clampString(input.clientAt, 64);
      const clientAt = clientAtRaw && Number.isFinite(Date.parse(clientAtRaw)) ? clientAtRaw : undefined;
      const rawUrl = clampString(input.url, MAX_URL_LEN);
      const url = rawUrl ? sanitizeClientUrl(rawUrl) : undefined;
      const stack = clampString(input.stack, MAX_STACK_LEN);
      const componentStack = clampString(input.componentStack, MAX_COMPONENT_STACK_LEN);
      const sessionId = clampString(input.sessionId, 128);
      const appVersion = clampString(input.appVersion, 32);
      const context = sanitizeContext(input.context);

      const nowDate = now();
      const id = `err-${nowDate.getTime().toString(36)}-${randomBytes(3).toString("hex")}`;
      const record: ClientErrorRecord = {
        id,
        receivedAt: nowDate.toISOString(),
        ...(clientAt ? { clientAt } : {}),
        kind,
        message,
        ...(stack ? { stack } : {}),
        ...(componentStack ? { componentStack } : {}),
        ...(url ? { url } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(appVersion ? { appVersion } : {}),
        device: {
          ua,
          platform,
          standalone,
          ...(viewport ? { viewport } : {})
        },
        ...(context ? { context } : {})
      };

      entries.push(record);
      if (entries.length > maxEntries) {
        entries.splice(0, entries.length - maxEntries);
      }
      persist(record);
      options.onRecord?.(record);
      return record;
    },

    list(listOptions: ClientErrorListOptions = {}): ClientErrorRecord[] {
      const limit = Math.min(maxEntries, Math.max(1, listOptions.limit ?? 50));
      const filtered: ClientErrorRecord[] = [];
      for (let i = entries.length - 1; i >= 0 && filtered.length < limit; i--) {
        const item = entries[i];
        if (listOptions.sessionId && item.sessionId !== listOptions.sessionId) continue;
        if (listOptions.kind && item.kind !== listOptions.kind) continue;
        filtered.push(item);
      }
      return filtered;
    }
  };
}
