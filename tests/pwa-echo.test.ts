import test from "node:test";
import assert from "node:assert/strict";
import { pruneEchoes, type LocalEcho } from "../client/src/lib/echo.ts";

const echo = (text: string, id = `local-${text}`): LocalEcho => ({ id, text });

test("sent messages stay visible until the server confirms them", () => {
  const kept = pruneEchoes(new Set(["otro"]), [echo("hola")]);
  assert.deepEqual(kept.map((e) => e.text), ["hola"], "sin confirmación se conserva");
});

test("the echo vanishes once the server thread carries the text", () => {
  const kept = pruneEchoes(new Set(["hola"]), [echo("hola"), echo("pendiente")]);
  assert.deepEqual(kept.map((e) => e.text), ["pendiente"], "el confirmado se retira, el resto sigue");
});
