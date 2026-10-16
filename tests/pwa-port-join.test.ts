import test from "node:test";
import assert from "node:assert/strict";
import { joinSpacesWithSessions } from "../pwa/group.js";

function tab(over = {}) {
  return {
    title: "terminal",
    session: 7,
    agent: "working",
    seen: true,
    cwd: "/home/loonbac/Proyectos/mdm-gestor",
    ...over
  };
}

function space(over = {}) {
  return {
    name: "gestor",
    branch: "main",
    color: null,
    active_tab: 0,
    agent: "working",
    tabs: [tab()],
    ...over
  };
}

function session(over = {}) {
  return {
    sessionId: "s1",
    name: "unnamed",
    cwd: "/home/loonbac/Proyectos/mdm-gestor",
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    activity: "thinking",
    startedAt: 1_700_000_000,
    approvals: [],
    lastSeen: 1_700_000_000_000,
    ...over
  };
}

test("a pi session lands in the PORT space whose tab shares its cwd", () => {
  const spaces = joinSpacesWithSessions([space()], [session({ sessionId: "a" })]);
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].name, "gestor");
  assert.deepEqual(
    spaces[0].piSessions.map((s) => s.sessionId),
    ["a"]
  );
});

test("a space with no pi sessions is still listed, empty", () => {
  const spaces = joinSpacesWithSessions([space()], []);
  assert.equal(spaces.length, 1);
  assert.deepEqual(spaces[0].piSessions, []);
});

test("a pi session no PORT tab covers falls back to its own project group", () => {
  const spaces = joinSpacesWithSessions(
    [space()],
    [session({ sessionId: "suelta", cwd: "/home/loonbac/Proyectos/pi-custom" })]
  );
  assert.equal(spaces.length, 2);
  assert.equal(spaces[1].name, "pi-custom");
  assert.deepEqual(
    spaces[1].piSessions.map((s) => s.sessionId),
    ["suelta"]
  );
});

test("without PORT spaces everything groups by project as today", () => {
  const spaces = joinSpacesWithSessions(
    [],
    [
      session({ sessionId: "a", cwd: "/home/loonbac/Proyectos/mdm-gestor" }),
      session({ sessionId: "b", cwd: "/home/loonbac/Proyectos/pi-custom" })
    ]
  );
  assert.equal(spaces.length, 2);
  assert.equal(spaces[0].piSessions.length, 1);
});

test("cwd match is exact: a sibling directory is another project, not this space", () => {
  const spaces = joinSpacesWithSessions(
    [space({ tabs: [tab({ cwd: "/home/loonbac/Proyectos/mdm-gestor" })] })],
    [session({ sessionId: "prima", cwd: "/home/loonbac/Proyectos/mdm-gestor-409" })]
  );
  const portSpace = spaces.find((s) => s.name === "gestor");
  assert.deepEqual(portSpace.piSessions, []);
  assert.ok(spaces.some((s) => s.name === "mdm-gestor-409"));
});
