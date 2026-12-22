import test from "node:test";
import assert from "node:assert/strict";
import { parseTodoStatus, todoStatusLabel, type TodoStatus } from "../client/src/components/TodoTasks.tsx";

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
