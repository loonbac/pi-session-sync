import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { parseTodoStatus, todoStatusLabel, type TodoStatus } from "../client/src/components/TodoTasks.tsx";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("parseTodoStatus normalizes known and unknown values", () => {
  const known: TodoStatus[] = ["pending", "in_progress", "blocked", "done", "dropped"];
  for (const status of known) {
    assert.equal(parseTodoStatus(status), status);
  }
  assert.equal(parseTodoStatus("unknown-value"), "pending");
  assert.equal(parseTodoStatus(""), "pending");
});

test("todoStatusLabel maps every TodoStatus exhaustively", () => {
  assert.equal(todoStatusLabel("done"), "Hecha");
  assert.equal(todoStatusLabel("in_progress"), "En curso");
  assert.equal(todoStatusLabel("blocked"), "Bloqueada");
  assert.equal(todoStatusLabel("dropped"), "Descartada");
  assert.equal(todoStatusLabel("pending"), "Pendiente");
});

test("TodoTasks starts collapsed on mobile with capped scroll height and stays open on desktop", () => {
  const todoSource = readFileSync(join(repoRoot, "client", "src", "components", "TodoTasks.tsx"), "utf8");
  assert.match(todoSource, /defaultOpen\s*=\s*true/, "desktop default stays open");
  assert.match(todoSource, /useState\(defaultOpen\)/, "initial open state comes from defaultOpen");
  assert.match(todoSource, /open\s*\?\s*"mb-1\.5 flex items-center gap-2"\s*:\s*"flex items-center gap-2"/, "no bottom gap when collapsed");

  const chatSource = readFileSync(join(repoRoot, "client", "src", "chat.tsx"), "utf8");
  assert.match(
    chatSource,
    /max-h-\[40vh\][^\n]*md:hidden[\s\S]{0,160}<TodoTasks tasks=\{todos\} defaultOpen=\{false\} \/>/,
    "mobile TodoTasks starts collapsed inside a height-capped scrollable strip"
  );
  assert.match(
    chatSource,
    /<aside[^>]*md:flex[\s\S]{0,200}<TodoTasks tasks=\{todos\} \/>/,
    "desktop sidebar TodoTasks keeps default open state"
  );
});

test("boot skeleton reserves the desktop todo sidebar slot by default", () => {
  const mainSource = readFileSync(join(repoRoot, "client", "src", "main.tsx"), "utf8");
  const bootStart = mainSource.indexOf("function BootSkeletonScreen()");
  const bootEnd = mainSource.indexOf("function App()", bootStart);
  assert.ok(bootStart >= 0 && bootEnd > bootStart, "BootSkeletonScreen is locatable");
  const bootSource = mainSource.slice(bootStart, bootEnd);
  assert.match(
    bootSource,
    /<aside[^>]*w-80[^>]*border-l[^>]*md:flex[^>]*aria-hidden="true"/,
    "boot loading screen includes the right sidebar slot"
  );
});

test("desktop sidebar slot is always reserved so the column never recenters when tasks appear or vanish", () => {
  const chatSource = readFileSync(join(repoRoot, "client", "src", "chat.tsx"), "utf8");
  assert.match(
    chatSource,
    /<aside\s+className="hidden w-80 shrink-0 flex-col border-l border-line bg-canvas md:flex"\s+aria-hidden=\{todos\.length === 0\}/,
    "the 320px desktop sidebar slot is always mounted, aria-hidden only while empty"
  );
  assert.match(
    chatSource,
    /initialLoading && renderedEntries\.length === 0 && !isStarting[\s\S]{0,200}anim-skeleton/,
    "a skeleton fills the slot while the thread loads"
  );
  assert.doesNotMatch(
    chatSource,
    /\{todos\.length > 0 && \(\s*<aside/,
    "the aside is not conditionally mounted on tasks existing"
  );
});
