import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { SessionPublish } from "../shared/types.js";
import type { SessionRegistry } from "./registry.js";

export interface SyncServerOptions {
  registry: SessionRegistry;
  /** Device token every caller must present, except on `/health`. */
  token: string;
  /** Live subagents behind the aggregate; 0 when there is no evidence of any. */
  subagentCount?: () => number;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * What the daemon accepts as one session's state.
 *
 * Strict on shape, like the transport records: a payload that is not a session
 * is a 400, never a session with invented defaults. `lastPromptAtMs` is the only
 * optional field because older senders predate the foreground signal.
 */
function parsePublish(value: unknown): SessionPublish | null {
  if (!isRecord(value)) return null;
  const { app, sessionId, name, cwd, provider, model, activity, startedAt, approvals, lastPromptAtMs } = value;
  if (app !== "pi-session-sync") return null;
  if (typeof sessionId !== "string" || sessionId.length < 1) return null;
  if (typeof name !== "string" || typeof cwd !== "string") return null;
  if (typeof provider !== "string" || typeof model !== "string") return null;
  if (typeof activity !== "string" || activity.length < 1) return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  if (!Array.isArray(approvals)) return null;
  if (lastPromptAtMs !== undefined && (typeof lastPromptAtMs !== "number" || !Number.isFinite(lastPromptAtMs))) return null;
  const clean: SessionPublish = {
    app: "pi-session-sync",
    sessionId,
    name,
    cwd,
    provider,
    model,
    activity: activity as SessionPublish["activity"],
    startedAt,
    approvals: approvals.filter(isRecord).map((approval) => ({
      id: String(approval.id ?? ""),
      kind: String(approval.kind ?? ""),
      summary: String(approval.summary ?? ""),
      askedAt: typeof approval.askedAt === "number" ? approval.askedAt : 0
    }))
  };
  if (lastPromptAtMs !== undefined) clean.lastPromptAtMs = lastPromptAtMs;
  return clean;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_048_576) {
        req.destroy();
        reject(new Error("body too large"));
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

/**
 * The daemon's HTTP surface.
 *
 * `/health` answers without a token so a supervisor can tell a stopped daemon
 * from a live one. Everything else requires the device token: session cwds and
 * pending approvals are not public, and `/publish` without auth would let any
 * local process invent sessions.
 */
export function createSyncServer(options: SyncServerOptions): http.Server {
  const { registry, token } = options;
  const subagentCount = options.subagentCount ?? (() => 0);

  return http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(204).end();
      return;
    }

    const presented = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice("Bearer ".length)
      : "";
    if (!safeEqual(presented, token)) {
      res.writeHead(401).end("Unauthorized");
      return;
    }

    if (req.method === "GET" && req.url === "/sessions") {
      const aggregate = registry.aggregate();
      const body = JSON.stringify({ sessions: aggregate.sessions, subagents: subagentCount() });
      res.writeHead(200, { "content-type": "application/json" }).end(body);
      return;
    }

    if (req.method === "POST" && req.url === "/publish") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          const payload = parsePublish(value);
          if (!payload) {
            res.writeHead(400).end("Bad Request");
            return;
          }
          registry.publish(payload);
          res.writeHead(204).end();
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    if (req.method === "POST" && req.url === "/retire") {
      readBody(req).then(
        (text) => {
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch {
            res.writeHead(400).end("Bad Request");
            return;
          }
          if (!isRecord(value) || typeof value.sessionId !== "string") {
            res.writeHead(400).end("Bad Request");
            return;
          }
          registry.retire(value.sessionId);
          res.writeHead(204).end();
        },
        () => {
          res.writeHead(400).end("Bad Request");
        }
      );
      return;
    }

    res.writeHead(404).end("Not Found");
  });
}
