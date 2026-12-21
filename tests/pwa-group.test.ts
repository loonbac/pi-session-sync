import test from "node:test";
import assert from "node:assert/strict";
import { groupByProject, projectNameOf, sortGroupsByOpenTime } from "../pwa/group.js";

function session(over = {}) {
  return {
    sessionId: "s1",
    name: "unnamed",
    cwd: "/home/loonbac/Proyectos/pi-custom",
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    activity: "idle",
    startedAt: 1_700_000_000,
    approvals: [],
    lastSeen: 1_700_000_000_000,
    ...over
  };
}

test("projectNameOf is the last directory of the cwd, never empty", () => {
  assert.equal(projectNameOf("/home/loonbac/Proyectos/pi-custom"), "pi-custom");
  assert.equal(projectNameOf("/"), "/");
  assert.equal(projectNameOf(""), "sin proyecto");
});

test("sessions group by their project root, which is what a PORT space is", () => {
  const groups = groupByProject([
    session({ sessionId: "a", cwd: "/home/loonbac/Proyectos/mdm-gestor" }),
    session({ sessionId: "b", cwd: "/home/loonbac/Proyectos/pi-custom" }),
    session({ sessionId: "c", cwd: "/home/loonbac/Proyectos/mdm-gestor" })
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].name, "mdm-gestor");
  assert.deepEqual(groups[0].sessions.map((s) => s.sessionId), ["a", "c"]);
  assert.equal(groups[1].name, "pi-custom");
});

test("an empty list groups to nothing, never to an invented space", () => {
  assert.deepEqual(groupByProject([]), []);
});

test("sessions without a cwd fall back to their published name", () => {
  const groups = groupByProject([session({ sessionId: "a", cwd: "", name: "huerfana" })]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, "huerfana");
});


test("the rail order is static by session open time", () => {
  const groups = sortGroupsByOpenTime(
    groupByProject([
      session({ sessionId: "late", cwd: "/p", startedAt: 300 }),
      session({ sessionId: "early", cwd: "/p", startedAt: 100 }),
      session({ sessionId: "mid", cwd: "/p", startedAt: 200 }),
      session({ sessionId: "other", cwd: "/q", startedAt: 50 })
    ])
  );
  assert.equal(groups[0].name, "q");
  assert.equal(groups[1].name, "p");
  assert.deepEqual(groups[1].sessions.map((s) => s.sessionId), ["early", "mid", "late"]);
  // Re-shuffled input gives the same stable order.
  const again = sortGroupsByOpenTime(
    groupByProject([
      session({ sessionId: "mid", cwd: "/p", startedAt: 200 }),
      session({ sessionId: "late", cwd: "/p", startedAt: 300 }),
      session({ sessionId: "other", cwd: "/q", startedAt: 50 }),
      session({ sessionId: "early", cwd: "/p", startedAt: 100 })
    ])
  );
  assert.deepEqual(again.map((g) => g.name), ["q", "p"]);
  assert.deepEqual(again[1].sessions.map((s) => s.sessionId), ["early", "mid", "late"]);
});
