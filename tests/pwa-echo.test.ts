import test from "node:test";
import assert from "node:assert/strict";
import { pruneEchoes, type LocalEcho } from "../client/src/lib/echo.ts";

const echo = (text: string, id = `local-${text}`): LocalEcho => ({ id, text, createdAt: Date.now() });

test("sent messages stay visible until the server confirms them", () => {
  const now = Date.now();
  const kept = pruneEchoes(new Set(["otro"]), [echo("hola")], now);
  assert.deepEqual(kept.map((e) => e.text), ["hola"], "sin confirmación se conserva");
});

test("the echo vanishes once the server thread carries the text", () => {
  const now = Date.now();
  const kept = pruneEchoes(new Set(["hola"]), [echo("hola"), echo("pendiente")], now);
  assert.deepEqual(
    kept.map((e) => e.text),
    ["pendiente"],
    "el confirmado se retira, el resto sigue"
  );
});

test("an unconfirmed echo expires instead of haunting the bottom", () => {
  const now = Date.now();
  const old = { id: "local-viejo", text: "perdido", createdAt: now - 121_000 };
  const fresh = { id: "local-nuevo", text: "reciente", createdAt: now };
  const kept = pruneEchoes(new Set(), [old, fresh], now);
  assert.deepEqual(
    kept.map((e) => e.text),
    ["reciente"],
    "el viejo sin confirmar expira, el reciente sigue"
  );
});
