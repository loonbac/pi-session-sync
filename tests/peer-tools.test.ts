import test from "node:test";
import assert from "node:assert/strict";
import { createPeerTools } from "../src/extension/peer-tools.js";
import type { SessionAggregate, SessionSnapshot } from "../src/shared/types.js";

function makeSession(over: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    app: "pi-session-sync",
    sessionId: "sess-pc-1",
    name: "loonflakes",
    cwd: "/home/loonbac/.nixos",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    activity: "idle",
    startedAt: 1_700_000_000,
    approvals: [],
    lastSeen: Date.now(),
    host: "nixos-pc",
    reachable: true,
    ...over
  };
}

test("sync_peer_list excludes self and subagents and filters by host/query", async () => {
  const aggregate: SessionAggregate = {
    daemonHost: "vps-hostbrr",
    subagents: 1,
    sessions: [
      makeSession({ sessionId: "self-vps", name: "port", cwd: "/home/loonbac/port", host: "vps-hostbrr" }),
      makeSession({ sessionId: "pc-nixos", name: ".nixos", cwd: "/home/loonbac/.nixos", host: "nixos-pc" }),
      makeSession({ sessionId: "pc-sub", name: "sub", isSubagent: true, host: "nixos-pc" }),
      makeSession({ sessionId: "laptop-1", name: "koro", cwd: "/home/loonbac/koro", host: "nixos-laptop" })
    ]
  };
  const tools = createPeerTools({
    getSelf: () => ({ sessionId: "self-vps", name: "port", host: "vps-hostbrr" }),
    fetchAggregate: async () => aggregate,
    sendToHub: async () => ({ status: 200, data: { id: "msg-1" } })
  });
  const listTool = tools.find((t) => t.name === "sync_peer_list")!;
  assert.ok(listTool);

  const all = await listTool.execute("c1", {});
  const allDetails = all.details as { peers: SessionSnapshot[] };
  assert.equal(allDetails.peers.length, 2);
  assert.deepEqual(
    allDetails.peers.map((p) => p.sessionId),
    ["pc-nixos", "laptop-1"]
  );

  const onlyPc = await listTool.execute("c2", { host: "nixos-pc" });
  const pcDetails = onlyPc.details as { peers: SessionSnapshot[] };
  assert.equal(pcDetails.peers.length, 1);
  assert.equal(pcDetails.peers[0].name, ".nixos");
});

test("sync_peer_send sends directly when exactly 1 session matches and includes bidirectional reply header", async () => {
  const sentPayloads: Record<string, unknown>[] = [];
  const tools = createPeerTools({
    getSelf: () => ({ sessionId: "self-vps", name: "port", host: "vps-hostbrr" }),
    fetchAggregate: async () => ({
      daemonHost: "vps-hostbrr",
      subagents: 0,
      sessions: [
        makeSession({ sessionId: "self-vps", name: "port", host: "vps-hostbrr" }),
        makeSession({ sessionId: "pc-nixos", name: ".nixos", cwd: "/home/loonbac/.nixos", host: "nixos-pc" })
      ]
    }),
    sendToHub: async (payload) => {
      sentPayloads.push(payload);
      return { status: 200, data: { id: "deliv-42" } };
    }
  });
  const sendTool = tools.find((t) => t.name === "sync_peer_send")!;
  const res = await sendTool.execute("c1", { host: "nixos-pc", message: "Actualiza el paquete port a 0.2.0" });
  const details = res.details as { status: string; deliveryId: string };
  assert.equal(details.status, "sent");
  assert.equal(details.deliveryId, "deliv-42");
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].sessionId, "pc-nixos");
  assert.equal(sentPayloads[0].senderSessionId, "self-vps");
  assert.equal(sentPayloads[0].senderName, "port");
  assert.equal(sentPayloads[0].senderHost, "vps-hostbrr");
  const text = String(sentPayloads[0].message);
  assert.match(text, /port/);
  assert.match(text, /vps-hostbrr/);
  assert.match(text, /self-vps/);
  assert.match(text, /Actualiza el paquete port a 0\.2\.0/);
  assert.match(text, /sync_peer_send/);
});

test("sync_peer_send asks by name/repo/host (never raw UID) when multiple sessions match", async () => {
  const tools = createPeerTools({
    getSelf: () => ({ sessionId: "self-vps", name: "port", host: "vps-hostbrr" }),
    fetchAggregate: async () => ({
      daemonHost: "vps-hostbrr",
      subagents: 0,
      sessions: [
        makeSession({ sessionId: "pc-1", name: ".nixos", cwd: "/home/loonbac/.nixos", host: "nixos-pc" }),
        makeSession({ sessionId: "pc-2", name: "port", cwd: "/home/loonbac/Proyectos/port", host: "nixos-pc" })
      ]
    }),
    sendToHub: async () => {
      throw new Error("should not send when ambiguous");
    }
  });
  const sendTool = tools.find((t) => t.name === "sync_peer_send")!;
  const res = await sendTool.execute("c1", { host: "nixos-pc", message: "hola" });
  const details = res.details as { status: string; candidates: { name: string; host?: string; cwd: string }[] };
  assert.equal(details.status, "ambiguous");
  assert.equal(details.candidates.length, 2);
  const text = res.content[0]?.text ?? "";
  assert.match(text, /\.nixos/);
  assert.match(text, /Proyectos\/port/);
  assert.match(text, /never.*UID|no.*UID/i);
});

test("sync_peer_send returns offline fallback with copy-pasteable prompt when no session matches or hub returns 503", async () => {
  const toolsNoMatch = createPeerTools({
    getSelf: () => ({ sessionId: "self-vps", name: "port", host: "vps-hostbrr" }),
    fetchAggregate: async () => ({ daemonHost: "vps-hostbrr", subagents: 0, sessions: [] }),
    sendToHub: async () => ({ status: 200, data: { id: "x" } })
  });
  const sendNoMatch = toolsNoMatch.find((t) => t.name === "sync_peer_send")!;
  const r1 = await sendNoMatch.execute("c1", { host: "nixos-pc", message: "Actualiza flake.lock de port" });
  const d1 = r1.details as { status: string; copyPrompt: string };
  assert.equal(d1.status, "offline");
  assert.match(d1.copyPrompt, /Actualiza flake\.lock de port/);
  assert.match(r1.content[0]?.text ?? "", /Actualiza flake\.lock de port/);

  const tools503 = createPeerTools({
    getSelf: () => ({ sessionId: "self-vps", name: "port", host: "vps-hostbrr" }),
    fetchAggregate: async () => ({
      daemonHost: "vps-hostbrr",
      subagents: 0,
      sessions: [makeSession({ sessionId: "pc-1", name: ".nixos", host: "nixos-pc" })]
    }),
    sendToHub: async () => ({ status: 503, data: { error: "session_offline" } })
  });
  const send503 = tools503.find((t) => t.name === "sync_peer_send")!;
  const r2 = await send503.execute("c2", { host: "nixos-pc", message: "Recompila port" });
  const d2 = r2.details as { status: string; copyPrompt: string };
  assert.equal(d2.status, "offline");
  assert.match(d2.copyPrompt, /Recompila port/);
});

test("sync_peer_send marks kind:'reply' as final (no reply-back instruction) and blocks rapid ping-pong loops", async () => {
  let clock = 10_000;
  const sent: Record<string, unknown>[] = [];
  const tools = createPeerTools({
    getSelf: () => ({ sessionId: "self-vps", name: "port", host: "Korosoft" }),
    now: () => clock,
    fetchAggregate: async () => ({
      daemonHost: "Korosoft",
      subagents: 0,
      sessions: [
        makeSession({ sessionId: "peer-1", name: "watcher", cwd: "/home/loonbac/Proyectos/port", host: "Korosoft" })
      ]
    }),
    sendToHub: async (payload) => {
      sent.push(payload);
      return { status: 200, data: { id: `m-${sent.length}` } };
    }
  });
  const sendTool = tools.find((t) => t.name === "sync_peer_send")!;

  // 1st send: reply marks final and forbids thank-you ping-pong.
  const r1 = await sendTool.execute("c1", {
    targetSessionId: "peer-1",
    kind: "reply",
    message: "Actualización Blood 0.0.28 completa."
  });
  assert.equal((r1.details as { status: string }).status, "sent");
  const text1 = String(sent[0].message);
  assert.match(text1, /^\[Peer reply from port on Korosoft/);
  assert.match(text1, /Do NOT send an acknowledgement/i);
  assert.doesNotMatch(text1, /Execute this authorized task/);

  // 2nd send within 90s is still allowed.
  clock += 5_000;
  const r2 = await sendTool.execute("c2", { targetSessionId: "peer-1", kind: "reply", message: "Adjunto commit." });
  assert.equal((r2.details as { status: string }).status, "sent");

  // 3rd send to the same peer within 90s is deterministically blocked.
  clock += 5_000;
  const r3 = await sendTool.execute("c3", { targetSessionId: "peer-1", kind: "reply", message: "Gracias!" });
  assert.equal((r3.details as { status: string }).status, "loop_blocked");
  assert.equal(sent.length, 2, "must not call sendToHub when loop-blocked");

  // After the 90s window expires, sending is allowed again.
  clock += 95_000;
  const r4 = await sendTool.execute("c4", { targetSessionId: "peer-1", kind: "task", message: "Nueva tarea real" });
  assert.equal((r4.details as { status: string }).status, "sent");
  assert.equal(sent.length, 3);
  assert.match(String(sent[2].message), /kind: "reply"/);
});
