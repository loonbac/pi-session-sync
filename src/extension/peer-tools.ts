import type { SessionAggregate, SessionSnapshot } from "../shared/types.js";
import type { AskToolDefinition } from "./ask-wrapper.js";

export interface PeerSelfIdentity {
  sessionId: string;
  name: string;
  host: string;
}

export interface PeerSendPayload {
  sessionId: string;
  message: string;
  senderSessionId?: string;
  senderName?: string;
  senderHost?: string;
}

export type PeerMessageKind = "task" | "reply";

export interface PeerToolsDeps {
  getSelf: () => PeerSelfIdentity;
  fetchAggregate: () => Promise<SessionAggregate>;
  sendToHub: (payload: PeerSendPayload) => Promise<{ status: number; data: unknown }>;
  /** Injectable clock for deterministic anti-loop tests. */
  now?: () => number;
}

const LOOP_WINDOW_MS = 90_000;
const MAX_SENDS_PER_WINDOW = 2;

function normalize(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function filterPeers(
  sessions: SessionSnapshot[],
  selfSessionId: string,
  hostFilter: string,
  queryFilter: string
): SessionSnapshot[] {
  const hostNeedle = hostFilter.toLowerCase();
  const queryNeedle = queryFilter.toLowerCase();
  return sessions.filter((session) => {
    if (session.sessionId === selfSessionId) return false;
    if (session.isSubagent) return false;
    if (hostNeedle) {
      const sessionHost = (session.host ?? "").toLowerCase();
      if (!sessionHost.includes(hostNeedle)) return false;
    }
    if (queryNeedle) {
      const haystack = `${session.name} ${session.cwd} ${session.host ?? ""}`.toLowerCase();
      if (!haystack.includes(queryNeedle)) return false;
    }
    return true;
  });
}

function formatPeerLine(peer: SessionSnapshot): string {
  const host = peer.host ? `@${peer.host}` : "";
  return `- ${peer.name}${host} (${peer.cwd}) [${peer.activity}, ${peer.model}] — sessionId: ${peer.sessionId}`;
}

function buildCopyPrompt(message: string, self: PeerSelfIdentity): string {
  return [
    `[From ${self.name} on ${self.host}]`,
    message.trim()
  ].join("\n");
}

function buildRemoteDeliveryText(message: string, self: PeerSelfIdentity, kind: PeerMessageKind): string {
  if (kind === "reply") {
    return [
      `[Peer reply from ${self.name} on ${self.host} (session: ${self.sessionId})]`,
      message.trim(),
      "",
      `[Final reply: Do NOT send an acknowledgement, confirmation, or thank-you back via \`sync_peer_send\`. Only message this peer again if there is a new concrete task or unresolved question.]`
    ].join("\n");
  }
  return [
    `[Peer message from ${self.name} on ${self.host} (session: ${self.sessionId})]`,
    message.trim(),
    "",
    `[Instructions: Execute this authorized task (asking the human first for sudo or destructive operations) and reply ONCE when finished using \`sync_peer_send\` with \`targetSessionId: "${self.sessionId}"\` and \`kind: "reply"\`.]`
  ].join("\n");
}

/**
 * Create the `sync_peer_list` and `sync_peer_send` Pi extension tools for
 * cross-host Pi session communication over the pi-session-sync hub.
 */
export function createPeerTools(deps: PeerToolsDeps): AskToolDefinition[] {
  const now = deps.now ?? Date.now;
  const recentSends = new Map<string, number[]>();
  const listTool: AskToolDefinition = {
    name: "sync_peer_list",
    description:
      "List open Pi sessions registered in the shared pi-session-sync hub across hosts (e.g. vps-hostbrr, nixos-pc), excluding the current session and subagents.",
    parameters: {
      type: "object",
      properties: {
        host: {
          type: "string",
          description: "Optional host name filter (e.g. 'nixos-pc' or 'vps-hostbrr')."
        },
        query: {
          type: "string",
          description: "Optional filter matching session name, repository path (cwd), or host."
        }
      },
      additionalProperties: false
    },
    promptGuidelines: [
      "Use sync_peer_list to discover open Pi sessions on another host (e.g. nixos-pc or vps-hostbrr) before sending a cross-host peer message.",
      "When asking the user to pick between multiple peer sessions, identify them by name, repository path, and host — never ask the user to pick by raw sessionId/UID."
    ],
    async execute(_toolCallId, params) {
      const self = deps.getSelf();
      const hostFilter = normalize(params.host);
      const queryFilter = normalize(params.query);
      let aggregate: SessionAggregate;
      try {
        aggregate = await deps.fetchAggregate();
      } catch (err) {
        const reason = err instanceof Error ? err.message : "hub_unreachable";
        return {
          content: [{ type: "text", text: `Could not reach pi-session-sync hub: ${reason}` }],
          details: { status: "error", error: reason, peers: [] }
        };
      }
      const peers = filterPeers(aggregate.sessions, self.sessionId, hostFilter, queryFilter);
      if (peers.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No open peer sessions found${hostFilter ? ` on host "${hostFilter}"` : ""}${queryFilter ? ` matching "${queryFilter}"` : ""}.`
            }
          ],
          details: { status: "empty", daemonHost: aggregate.daemonHost, self, peers: [] }
        };
      }
      const lines = peers.map(formatPeerLine);
      return {
        content: [
          {
            type: "text",
            text: `Open peer sessions (${peers.length}):\n${lines.join("\n")}`
          }
        ],
        details: { status: "ok", daemonHost: aggregate.daemonHost, self, peers }
      };
    }
  };

  const sendTool: AskToolDefinition = {
    name: "sync_peer_send",
    description:
      "Send a cross-host message to an open Pi session via the pi-session-sync hub. Sends directly if 1 session matches, asks by name/repo/host if multiple match, or returns a copy-pasteable prompt if the target host is offline.",
    parameters: {
      type: "object",
      required: ["message"],
      properties: {
        targetSessionId: {
          type: "string",
          description: "Exact sessionId of the target peer session (e.g. when replying to a peer or after the user picked one)."
        },
        host: {
          type: "string",
          description: "Target host name (e.g. 'nixos-pc' or 'vps-hostbrr')."
        },
        query: {
          type: "string",
          description: "Optional session name or repository path filter to disambiguate."
        },
        message: {
          type: "string",
          description: "The task or reply message to send to the peer Pi session."
        },
        kind: {
          type: "string",
          enum: ["task", "reply"],
          description: "Use 'task' (default) when delegating work that needs one reply; use 'reply' for closing reports or answers that must NOT trigger another reply back."
        }
      },
      additionalProperties: false
    },
    promptGuidelines: [
      "Only call sync_peer_send when the human explicitly asked to message another session OR to send ONE single final closing reply (kind: 'reply') to a task that peer sent you.",
      "Never send unsolicited status updates, progress notices, FYI messages, or thank-you/confirmation replies to another session that did not ask for them.",
      "Use kind: 'task' when delegating work that needs one reply; use kind: 'reply' for the single final closing report/answer.",
      "If sync_peer_send returns status 'ambiguous', ask the user which session to target using name, repository path, and host — never raw sessionId/UID.",
      "If sync_peer_send returns status 'offline', inform the user in chat that no open session is available on the target host and output the returned copyPrompt verbatim so they can copy-paste it."
    ],
    async execute(_toolCallId, params) {
      const self = deps.getSelf();
      const message = normalize(params.message);
      if (!message) {
        return {
          content: [{ type: "text", text: "Message must not be empty." }],
          details: { status: "error", error: "empty_message" }
        };
      }
      const targetSessionId = normalize(params.targetSessionId);
      const hostFilter = normalize(params.host);
      const queryFilter = normalize(params.query);
      const copyPrompt = buildCopyPrompt(message, self);

      let aggregate: SessionAggregate;
      try {
        aggregate = await deps.fetchAggregate();
      } catch (err) {
        const reason = err instanceof Error ? err.message : "hub_unreachable";
        return {
          content: [
            {
              type: "text",
              text: `Could not reach pi-session-sync hub (${reason}). Inform the user and provide this copy-pasteable prompt:\n\n\`\`\`\n${copyPrompt}\n\`\`\``
            }
          ],
          details: { status: "offline", error: reason, copyPrompt }
        };
      }

      let matches: SessionSnapshot[];
      if (targetSessionId) {
        const exact = aggregate.sessions.find(
          (s) => s.sessionId === targetSessionId && s.sessionId !== self.sessionId
        );
        matches = exact ? [exact] : [];
      } else {
        matches = filterPeers(aggregate.sessions, self.sessionId, hostFilter, queryFilter);
      }

      if (matches.length === 0) {
        return {
          content: [
            {
              type: "text",
              text:
                `No open session found${hostFilter ? ` on host "${hostFilter}"` : ""}${queryFilter ? ` matching "${queryFilter}"` : ""}. ` +
                `Inform the user in chat and output this copy-pasteable prompt:\n\n\`\`\`\n${copyPrompt}\n\`\`\``
            }
          ],
          details: { status: "offline", error: "no_matching_session", copyPrompt }
        };
      }

      if (matches.length > 1) {
        const candidates = matches.map((m) => ({
          sessionId: m.sessionId,
          name: m.name,
          cwd: m.cwd,
          host: m.host,
          activity: m.activity
        }));
        const listText = candidates
          .map((c) => `- ${c.name}${c.host ? ` @ ${c.host}` : ""} (${c.cwd})`)
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text:
                `Multiple matching peer sessions found (${candidates.length}). ` +
                `Ask the user which one to target by name, repository, and host (never ask by raw UID):\n${listText}`
            }
          ],
          details: { status: "ambiguous", candidates }
        };
      }

      const target = matches[0];
      const kind: PeerMessageKind = params.kind === "reply" ? "reply" : "task";
      const timestamp = now();
      const history = (recentSends.get(target.sessionId) ?? []).filter((ts) => timestamp - ts < LOOP_WINDOW_MS);
      if (history.length >= MAX_SENDS_PER_WINDOW) {
        const oldest = history[0] ?? timestamp;
        const retryAfterMs = Math.max(1, LOOP_WINDOW_MS - (timestamp - oldest));
        recentSends.set(target.sessionId, history);
        return {
          content: [
            {
              type: "text",
              text:
                `Blocked automatic peer message to ${target.name}${target.host ? ` @ ${target.host}` : ""} ` +
                `to prevent a peer ping-pong loop (${history.length} messages already sent in the last ${Math.round(LOOP_WINDOW_MS / 1000)}s). ` +
                `Do not retry automatically; summarize the outcome to the user instead.`
            }
          ],
          details: {
            status: "loop_blocked",
            targetSessionId: target.sessionId,
            retryAfterMs
          }
        };
      }

      const deliveryText = buildRemoteDeliveryText(message, self, kind);
      let response: { status: number; data: unknown };
      try {
        response = await deps.sendToHub({
          sessionId: target.sessionId,
          message: deliveryText,
          senderSessionId: self.sessionId,
          senderName: self.name,
          senderHost: self.host
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : "send_failed";
        return {
          content: [
            {
              type: "text",
              text: `Delivery to ${target.name}${target.host ? ` @ ${target.host}` : ""} failed (${reason}). Inform the user and provide this copy-pasteable prompt:\n\n\`\`\`\n${copyPrompt}\n\`\`\``
            }
          ],
          details: { status: "offline", error: reason, copyPrompt }
        };
      }

      if (response.status >= 200 && response.status < 300) {
        recentSends.set(target.sessionId, [...history, timestamp]);
        const deliveryId =
          typeof response.data === "object" &&
          response.data !== null &&
          typeof (response.data as { id?: unknown }).id === "string"
            ? (response.data as { id: string }).id
            : "";
        return {
          content: [
            {
              type: "text",
              text: `Delivered peer message to ${target.name}${target.host ? ` @ ${target.host}` : ""} (${target.cwd})${deliveryId ? ` [id: ${deliveryId}]` : ""}.`
            }
          ],
          details: {
            status: "sent",
            deliveryId,
            target: {
              sessionId: target.sessionId,
              name: target.name,
              host: target.host,
              cwd: target.cwd
            }
          }
        };
      }

      const errorCode =
        typeof response.data === "object" &&
        response.data !== null &&
        typeof (response.data as { error?: unknown }).error === "string"
          ? (response.data as { error: string }).error
          : `http_${response.status}`;

      return {
        content: [
          {
            type: "text",
            text:
              `Target session ${target.name}${target.host ? ` @ ${target.host}` : ""} could not receive the message (${errorCode}). ` +
              `Inform the user in chat and output this copy-pasteable prompt:\n\n\`\`\`\n${copyPrompt}\n\`\`\``
          }
        ],
        details: { status: "offline", error: errorCode, copyPrompt }
      };
    }
  };

  return [listTool, sendTool];
}
