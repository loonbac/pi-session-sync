import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo, Server } from "node:http";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncServer } from "../src/sync/server.js";

/**
 * The daemon also serves the PWA shell from the same origin, so the client
 * never needs CORS for the sessions API. Like the mobile shell: the shell
 * itself needs no token, everything stateful does.
 */
async function withServer(
  assetsDir: string | null,
  run: (context: { base: string }) => Promise<void>
): Promise<void> {
  const registry = createSessionRegistry({ sessionTtlMs: 0 });
  const server: Server = createSyncServer({
    registry,
    token: "secreto",
    ...(assetsDir === null ? {} : { assetsDir })
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
    server.listen(0, "127.0.0.1");
  });
  const port = (server.address() as AddressInfo).port;
  try {
    await run({ base: `http://127.0.0.1:${port}` });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test("the shell is served without a token; the API still requires it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-pwa-"));
  try {
    writeFileSync(join(dir, "index.html"), "<h1>pi</h1>");
    await withServer(dir, async ({ base }) => {
      const shell = await fetch(`${base}/`);
      assert.equal(shell.status, 200);
      assert.match(shell.headers.get("content-type") ?? "", /text\/html/);
      assert.match(await shell.text(), /<h1>pi<\/h1>/);

      const denied = await fetch(`${base}/sessions`);
      assert.equal(denied.status, 401);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("paths that escape the shell directory are never served", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-pwa-"));
  try {
    writeFileSync(join(dir, "index.html"), "<h1>pi</h1>");
    await withServer(dir, async ({ base }) => {
      for (const path of ["/../secreto", "/..%2fsecreto", "/sub/../../x"]) {
        const response = await fetch(`${base}${path}`);
        assert.ok(response.status === 404 || response.status === 400, `${path} -> ${response.status}`);
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without a shell directory the daemon is API-only", async () => {
  await withServer(null, async ({ base }) => {
    const missing = await fetch(`${base}/`);
    assert.equal(missing.status, 404);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 204);
  });
});
