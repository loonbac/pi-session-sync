import { authHeaders } from "./auth-headers";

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

export interface ClientErrorPayload {
  clientAt: string;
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

export interface ReportErrorInput {
  kind: ClientErrorKind;
  message: string;
  stack?: string;
  componentStack?: string;
  sessionId?: string | null;
  context?: Record<string, ClientErrorContextValue>;
}

export interface ClientErrorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ClientErrorReporterOptions {
  getToken: () => string;
  getSessionId?: () => string | null;
  appVersion?: string;
  endpoint?: string;
  fetchImpl?: typeof fetch;
  storage?: ClientErrorStorage | null;
  getDevice?: () => ClientErrorDevice;
  getUrl?: () => string;
  now?: () => number;
  maxPerWindow?: number;
  windowMs?: number;
  dedupMs?: number;
}

export interface ClientErrorReporter {
  report(input: ReportErrorInput): Promise<string | null>;
  flushPending(): Promise<void>;
}

const STORAGE_KEY = "piClientErrorsPending";
const MAX_PENDING_QUEUE = 10;
const DEFAULT_MAX_PER_WINDOW = 10;
const DEFAULT_WINDOW_MS = 30_000;
const DEFAULT_DEDUP_MS = 5_000;
const SENSITIVE_PARAM_PATTERN = /token|secret|password|authorization|cookie|jwt|key/i;

export function sanitizeErrorUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    parsed.username = "";
    parsed.password = "";
    for (const key of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_PARAM_PATTERN.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.origin === "https://local.invalid"
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : parsed.toString();
  } catch {
    return trimmed.replace(/([?&](?:token|auth|key|jwt)=)[^&#]*/gi, "$1[redacted]");
  }
}

export function detectClientDevice(env?: {
  userAgent?: string;
  standalone?: boolean;
  innerWidth?: number;
  innerHeight?: number;
}): ClientErrorDevice {
  const ua =
    env?.userAgent ??
    (typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
      ? navigator.userAgent
      : "");
  const lower = ua.toLowerCase();
  let platform: ClientDevicePlatform = "unknown";
  if (/iphone|ipad|ipod/.test(lower)) platform = "ios";
  else if (/android/.test(lower)) platform = "android";
  else if (/macintosh|windows|linux|x11|cros/.test(lower)) platform = "desktop";

  let standalone = env?.standalone === true;
  if (env?.standalone === undefined && typeof window !== "undefined") {
    const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const displayStandalone =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches;
    standalone = navStandalone || displayStandalone;
  }

  const width = env?.innerWidth ?? (typeof window !== "undefined" ? window.innerWidth : undefined);
  const height = env?.innerHeight ?? (typeof window !== "undefined" ? window.innerHeight : undefined);
  const viewport =
    typeof width === "number" && typeof height === "number" && width > 0 && height > 0
      ? `${Math.round(width)}x${Math.round(height)}`
      : undefined;

  return {
    ua: ua.slice(0, 300),
    platform,
    standalone,
    ...(viewport ? { viewport } : {})
  };
}

export function extractErrorDetails(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    const message = error.message?.trim() || error.name || "Error";
    return { message, ...(error.stack ? { stack: error.stack } : {}) };
  }
  if (typeof error === "string") {
    return { message: error.trim() || "Error" };
  }
  if (typeof error === "object" && error !== null) {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) {
      return {
        message: record.message.trim(),
        ...(typeof record.stack === "string" ? { stack: record.stack } : {})
      };
    }
    try {
      return { message: JSON.stringify(error).slice(0, 500) };
    } catch {
      return { message: "Unknown error object" };
    }
  }
  return { message: String(error || "Unknown error") };
}

function readPendingQueue(storage: ClientErrorStorage | null): ClientErrorPayload[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ClientErrorPayload[]).slice(-MAX_PENDING_QUEUE) : [];
  } catch {
    return [];
  }
}

function writePendingQueue(storage: ClientErrorStorage | null, queue: ClientErrorPayload[]): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(queue.slice(-MAX_PENDING_QUEUE)));
  } catch {
    // Storage full or disabled (private mode): drop silently.
  }
}

export function createClientErrorReporter(options: ClientErrorReporterOptions): ClientErrorReporter {
  const endpoint = options.endpoint ?? "./client-errors";
  const fetchImpl = options.fetchImpl ?? (typeof fetch === "function" ? fetch.bind(globalThis) : undefined);
  const storage =
    options.storage !== undefined
      ? options.storage
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;
  const getDevice = options.getDevice ?? (() => detectClientDevice());
  const getUrl =
    options.getUrl ??
    (() => (typeof location !== "undefined" ? sanitizeErrorUrl(location.href) : ""));
  const now = options.now ?? (() => Date.now());
  const maxPerWindow = options.maxPerWindow ?? DEFAULT_MAX_PER_WINDOW;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const dedupMs = options.dedupMs ?? DEFAULT_DEDUP_MS;

  const recentTimestamps: number[] = [];
  const lastSeenByKey = new Map<string, number>();
  let flushing = false;

  const sendPayload = async (payload: ClientErrorPayload): Promise<{ ok: boolean; id: string | null }> => {
    if (!fetchImpl) return { ok: false, id: null };
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(options.getToken()) },
        body: JSON.stringify(payload),
        keepalive: true
      });
      if (!response.ok) return { ok: false, id: null };
      try {
        const data = (await response.json()) as { id?: unknown };
        return { ok: true, id: typeof data.id === "string" ? data.id : null };
      } catch {
        return { ok: true, id: null };
      }
    } catch {
      return { ok: false, id: null };
    }
  };

  const enqueue = (payload: ClientErrorPayload): void => {
    const queue = readPendingQueue(storage);
    queue.push(payload);
    writePendingQueue(storage, queue);
  };

  const removeFromQueue = (clientAt: string, message: string): void => {
    const queue = readPendingQueue(storage);
    const next = queue.filter((item) => !(item.clientAt === clientAt && item.message === message));
    if (next.length !== queue.length) {
      writePendingQueue(storage, next);
    }
  };

  return {
    async report(input: ReportErrorInput): Promise<string | null> {
      const message = input.message.trim();
      if (!message) return null;

      const ts = now();
      const dedupKey = `${input.kind}:${message}`;
      const previous = lastSeenByKey.get(dedupKey);
      if (previous !== undefined && ts - previous < dedupMs) {
        return null;
      }

      while (recentTimestamps.length > 0 && ts - recentTimestamps[0] >= windowMs) {
        recentTimestamps.shift();
      }
      if (recentTimestamps.length >= maxPerWindow) {
        return null;
      }

      if (lastSeenByKey.size > 200) {
        for (const [key, seenAt] of lastSeenByKey) {
          if (ts - seenAt >= dedupMs) lastSeenByKey.delete(key);
        }
      }
      lastSeenByKey.set(dedupKey, ts);
      recentTimestamps.push(ts);

      const url = sanitizeErrorUrl(getUrl());
      const sessionId = (input.sessionId ?? options.getSessionId?.() ?? "").trim() || undefined;
      const payload: ClientErrorPayload = {
        clientAt: new Date(ts).toISOString(),
        kind: input.kind,
        message: message.slice(0, 1000),
        ...(input.stack ? { stack: input.stack.slice(0, 4000) } : {}),
        ...(input.componentStack ? { componentStack: input.componentStack.slice(0, 2000) } : {}),
        ...(url ? { url } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(options.appVersion ? { appVersion: options.appVersion } : {}),
        device: getDevice(),
        ...(input.context ? { context: input.context } : {})
      };

      // Persist before sending so an immediate WebKit/PWA crash or reload
      // still delivers the error on the next boot.
      enqueue(payload);
      const result = await sendPayload(payload);
      if (result.ok) {
        removeFromQueue(payload.clientAt, payload.message);
        return result.id;
      }
      return null;
    },

    async flushPending(): Promise<void> {
      if (flushing) return;
      const queue = readPendingQueue(storage);
      if (queue.length === 0) return;
      flushing = true;
      try {
        const sentKeys = new Set<string>();
        for (const item of queue) {
          const result = await sendPayload(item);
          if (result.ok) {
            sentKeys.add(`${item.clientAt}\u0000${item.message}`);
          }
        }
        // Re-read before writing so payloads enqueued concurrently during
        // the flush are preserved instead of being overwritten.
        const current = readPendingQueue(storage).filter(
          (item) => !sentKeys.has(`${item.clientAt}\u0000${item.message}`)
        );
        writePendingQueue(storage, current);
      } finally {
        flushing = false;
      }
    }
  };
}
