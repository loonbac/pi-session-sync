import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import {
  createClientErrorLog,
  formatClientErrorLogLine,
  sanitizeClientUrl
} from "../src/sync/client-errors.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

test("sanitizeClientUrl strips token query params and credentials", () => {
  assert.equal(
    sanitizeClientUrl("https://user:pass@agents.loonbac-dev.moe/?session=abc&token=supersecret&debug=1"),
    "https://agents.loonbac-dev.moe/?session=abc&debug=1"
  );
  assert.equal(
    sanitizeClientUrl("/?token=abc&session=s1"),
    "/?session=s1"
  );
});

test("createClientErrorLog persists to JSONL, strips sensitive keys, and compacts", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-client-errors-"));
  const file = join(dir, "client-errors.jsonl");
  try {
    const logged: string[] = [];
    let tick = 1_700_000_000_000;
    const log = createClientErrorLog({
      file,
      maxEntries: 3,
      now: () => new Date((tick += 1000)),
      onRecord: (rec) => logged.push(formatClientErrorLogLine(rec))
    });

    assert.equal(log.record({ kind: "invalid", message: "nope" }), null);
    assert.equal(log.record({ kind: "js_error", message: "   " }), null);

    const first = log.record({
      kind: "react_boundary",
      message: "Cannot read properties of undefined",
      url: "https://agents.loonbac-dev.moe/?token=secret123&session=s1",
      sessionId: "s1",
      appVersion: "382",
      device: { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", standalone: true, viewport: "390x844" },
      context: { endpoint: "/thread", token: "should-be-dropped", status: 502 }
    });
    assert.ok(first);
    assert.equal(first.device.platform, "ios");
    assert.equal(first.device.standalone, true);
    assert.equal(first.url, "https://agents.loonbac-dev.moe/?session=s1");
    assert.deepEqual(first.context, { endpoint: "/thread", status: 502 });
    assert.equal(logged.length, 1);
    assert.ok(logged[0].includes("[client-error]"));
    assert.ok(logged[0].includes("platform=ios"));
    assert.ok(!logged[0].includes("secret123"));

    for (let i = 0; i < 7; i++) {
      log.record({ kind: "network", message: `err-${i}`, sessionId: i % 2 === 0 ? "s1" : "s2" });
    }

    const recent = log.list();
    assert.equal(recent.length, 3);
    assert.equal(recent[0].message, "err-6");
    assert.equal(recent[2].message, "err-4");

    // Compaction keeps file bounded instead of growing unbounded.
    const lines = readFileSync(file, "utf8").trim().split("\n");
    assert.ok(lines.length <= 6);

    // Reload from disk preserves the last maxEntries records.
    const reloaded = createClientErrorLog({ file, maxEntries: 3 });
    assert.deepEqual(
      reloaded.list().map((item) => item.message),
      ["err-6", "err-5", "err-4"]
    );
    assert.deepEqual(
      reloaded.list({ sessionId: "s1" }).map((item) => item.message),
      ["err-6", "err-4"]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST and GET /client-errors enforce auth, validate payload, and filter results", async () => {
  const token = "test-device-token";
  const server = createSyncServer({
    registry: createSessionRegistry(),
    token,
    clientErrorLog: createClientErrorLog()
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    const unauth = await fetch(`${base}/client-errors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "js_error", message: "boom" })
    });
    assert.equal(unauth.status, 401);

    const bad = await fetch(`${base}/client-errors`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "nope", message: "boom" })
    });
    assert.equal(bad.status, 400);

    const created = await fetch(`${base}/client-errors`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"
      },
      body: JSON.stringify({
        kind: "js_error",
        message: "TypeError: undefined is not an object",
        sessionId: "sess-pc-1",
        appVersion: "382"
      })
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { id: string; receivedAt: string };
    assert.match(createdBody.id, /^err-/);

    const listRes = await fetch(`${base}/client-errors?sessionId=sess-pc-1&kind=js_error`, {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      errors: Array<{ id: string; message: string; device: { platform: string } }>;
    };
    assert.equal(listBody.errors.length, 1);
    assert.equal(listBody.errors[0].id, createdBody.id);
    assert.equal(listBody.errors[0].device.platform, "ios");

    const badKind = await fetch(`${base}/client-errors?kind=unknown`, {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(badKind.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
