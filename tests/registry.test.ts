import test from "node:test";
import assert from "node:assert/strict";
import { createSessionRegistry, discoverSessions } from "../src/sync/registry.js";
import type { SessionPublish } from "../src/shared/types.js";

function publish(over: Partial<SessionPublish> & { sessionId: string }): SessionPublish {
  return {
    app: "pi-session-sync",
    sessionId: "s1",
    name: "unnamed",
    cwd: "/home/loonbac/Proyectos/pi-custom",
    provider: "unknown",
    model: "unknown",
    activity: "idle",
    startedAt: Math.floor(Date.now() / 1000),
    approvals: [],
    ...over
  } as SessionPublish;
}

function harness(options: { sessionTtlMs?: number } = {}) {
  let currentTime = 0;
  const registry = createSessionRegistry({
    now: () => currentTime,
    ...(options.sessionTtlMs === undefined ? {} : { sessionTtlMs: options.sessionTtlMs })
  });
  return { registry, advance: (ms: number) => { currentTime += ms; } };
}

test("no live session means an empty aggregate, never an invented one", () => {
  const { registry } = harness();
  const aggregate = registry.aggregate();
  assert.equal(aggregate.sessions.length, 0);
  assert.equal(aggregate.subagents, 0);
});

test("two live sessions are both listed with the fields the PWA needs to group them", () => {
  const { registry } = harness();
  registry.publish(publish({ sessionId: "a", name: "mdm-gestor", cwd: "/home/loonbac/Proyectos/mdm-gestor", model: "glm-5.3", activity: "thinking" }));
  registry.publish(publish({ sessionId: "b", name: "pi-custom", cwd: "/home/loonbac/Proyectos/pi-custom", model: "gpt-5.5", activity: "idle" }));

  const aggregate = registry.aggregate();
  assert.equal(aggregate.sessions.length, 2);
  const byId = new Map(aggregate.sessions.map((s) => [s.sessionId, s]));
  assert.equal(byId.get("a")?.cwd, "/home/loonbac/Proyectos/mdm-gestor");
  assert.equal(byId.get("a")?.model, "glm-5.3");
  assert.equal(byId.get("a")?.activity, "thinking");
  assert.equal(byId.get("b")?.activity, "idle");
});

test("a heartbeat that changes nothing keeps the session without duplicating it", () => {
  const { registry } = harness();
  registry.publish(publish({ sessionId: "a" }));
  registry.publish(publish({ sessionId: "a", activity: "thinking" }));

  const aggregate = registry.aggregate();
  assert.equal(aggregate.sessions.length, 1);
  assert.equal(aggregate.sessions[0].activity, "thinking");
});

test("retiring one session keeps the others and never clears the aggregate", () => {
  const { registry } = harness();
  registry.publish(publish({ sessionId: "a" }));
  registry.publish(publish({ sessionId: "b" }));

  registry.retire("a");

  const aggregate = registry.aggregate();
  assert.deepEqual(aggregate.sessions.map((s) => s.sessionId), ["b"]);
});

test("a session that stops reporting drops out once its TTL expires", () => {
  const { registry, advance } = harness({ sessionTtlMs: 5_000 });
  registry.publish(publish({ sessionId: "live" }));
  advance(1_000);
  registry.publish(publish({ sessionId: "quiet" }));
  assert.equal(registry.aggregate().sessions.length, 2);

  advance(6_000);
  registry.publish(publish({ sessionId: "live2" }));

  assert.deepEqual(
    registry.aggregate().sessions.map((s) => s.sessionId).sort(),
    ["live2"],
    "solo queda la que sigue reportando; la TTL poda a las silenciosas"
  );
});

test("pending approvals travel with their session, exactly as published", () => {
  const { registry } = harness();
  registry.publish(publish({
    sessionId: "a",
    approvals: [{ id: "q1", kind: "question", summary: "¿Mergeo el PR #2?", askedAt: 1_700_000_000 }]
  }));

  const aggregate = registry.aggregate();
  assert.equal(aggregate.sessions[0].approvals.length, 1);
  assert.equal(aggregate.sessions[0].approvals[0].summary, "¿Mergeo el PR #2?");

  registry.publish(publish({ sessionId: "a", approvals: [] }));
  assert.equal(registry.aggregate().sessions[0].approvals.length, 0);
});

test("retiring an unknown session changes nothing and clears nothing", () => {
  const { registry } = harness();
  registry.publish(publish({ sessionId: "a" }));
  registry.retire("ghost");
  assert.equal(registry.aggregate().sessions.length, 1);
});

test("PRESERVE: discoverSessions keeps every published field intact", () => {
  const { registry } = harness();
  registry.publish(publish({
    sessionId: "s-orig",
    name: "name-orig",
    cwd: "/path/to/project",
    provider: "prov",
    model: "mod",
    activity: "idle",
    approvals: [{ id: "a1", kind: "choice", summary: "summary", askedAt: 12345 }]
  }));
  const aggregate = registry.aggregate();
  const discovered = discoverSessions(aggregate.sessions);
  assert.equal(discovered.length, 1);
  const s = discovered[0];
  assert.equal(s.sessionId, "s-orig");
  assert.equal(s.name, "name-orig");
  assert.equal(s.cwd, "/path/to/project");
  assert.equal(s.provider, "prov");
  assert.equal(s.model, "mod");
  assert.equal(s.activity, "idle");
  assert.equal(s.source, "published");
  assert.equal(s.reachable, false);
  assert.equal(s.approvals.length, 1);
});

test("query methods ignore expired sessions without mutating livePartials until prune()", () => {
  const { registry, advance } = harness({ sessionTtlMs: 5_000 });
  registry.publish(publish({
    sessionId: "stale",
    cwd: "/tmp/stale",
    control: { endpoint: "/tmp/stale.sock" },
    livePartial: { text: "partial", updatedAtMs: 100 }
  }));

  advance(6_000);
  assert.equal(registry.has("stale"), false);
  assert.equal(registry.controlEndpoint("stale"), null);
  assert.equal(registry.cwdOf("stale"), null);
  assert.equal(registry.aggregate().sessions.length, 0);
  assert.equal(registry.getLivePartial("stale")?.text, "partial", "queries must not delete entries");

  registry.prune();
  assert.equal(registry.getLivePartial("stale"), undefined, "explicit prune() evicts expired partial");
});

test("prune() evicts expired sessions while keeping live ones and their partials", () => {
  const { registry, advance } = harness({ sessionTtlMs: 5_000 });
  registry.publish(publish({ sessionId: "old", livePartial: { text: "old-p", updatedAtMs: 1 } }));
  advance(3_000);
  registry.publish(publish({ sessionId: "fresh", livePartial: { text: "fresh-p", updatedAtMs: 2 } }));
  advance(3_000);

  registry.prune();
  assert.equal(registry.getLivePartial("old"), undefined);
  assert.equal(registry.getLivePartial("fresh")?.text, "fresh-p");
  assert.deepEqual(registry.aggregate().sessions.map((s) => s.sessionId), ["fresh"]);
});
