import test from "node:test";
import assert from "node:assert/strict";
import { pickPrefetchIds, prefetchThreads, shouldPrefetchConnection } from "../client/src/lib/prefetch.ts";

test("prefetch respects slow connections and data saver", () => {
  assert.equal(shouldPrefetchConnection(undefined), true, "sin API se procede");
  assert.equal(shouldPrefetchConnection({}), true, "sin pistas se procede");
  assert.equal(shouldPrefetchConnection({ effectiveType: "4g" }), true, "4g procede");
  assert.equal(shouldPrefetchConnection({ saveData: true }), false, "ahorro de datos no husmea");
  assert.equal(shouldPrefetchConnection({ effectiveType: "2g" }), false, "2g no husmea");
  assert.equal(shouldPrefetchConnection({ effectiveType: "slow-2g" }), false, "slow-2g no husmea");
});

test("prefetch picks up to 3 non-open sessions", () => {
  const ids = ["a", "b", "c", "d", "e"];
  assert.deepEqual(pickPrefetchIds(ids, "a"), ["b", "c", "d"], "excluye la abierta y topa en 3");
  assert.deepEqual(pickPrefetchIds(["a"], "a"), [], "sin otras no hay nada que calentar");
  assert.deepEqual(pickPrefetchIds(["a", "b"], null), ["a", "b"], "en la lista calienta lo visible");
});

test("prefetch warms the cache and never throws", async () => {
  const seen: string[] = [];
  const fetcher = async (id: string) => {
    seen.push(id);
    if (id === "b") throw new Error("red caída");
  };
  await prefetchThreads(fetcher, ["a", "b", "c"], 3);
  assert.deepEqual(seen, ["a", "b", "c"], "pide en orden, una a la vez");
});
