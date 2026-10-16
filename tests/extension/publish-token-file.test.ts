import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishSession } from "../../src/extension/transport.js";

interface Captured {
  url: string;
  authorization: string | null;
}

function interceptFetchHeaders(): { captured: Captured[]; restore: () => void } {
  const captured: Captured[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    captured.push({ url, authorization: headers.get("authorization") });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { captured, restore: () => { globalThis.fetch = original; } };
}

const PAYLOAD = {
  sessionId: "session-123",
  name: "pi-custom",
  cwd: "/home/loonbac/Proyectos/pi-custom",
  provider: "opencode-go",
  model: "deepseek-v4.1-flash",
  activity: "idle",
  startedAt: 1,
  lastPromptAtMs: 1,
  approvals: []
};

test("publish authenticates from the token file when the session has no env token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-token-"));
  writeFileSync(join(dir, "token"), "file-token-abc\n");
  const savedEnvToken = process.env.PI_SYNC_TOKEN;
  const savedEnvFile = process.env.PI_SYNC_TOKEN_FILE;
  delete process.env.PI_SYNC_TOKEN;
  process.env.PI_SYNC_TOKEN_FILE = join(dir, "token");
  const { captured, restore } = interceptFetchHeaders();
  try {
    await publishSession(PAYLOAD);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].authorization, "Bearer file-token-abc");
  } finally {
    restore();
    rmSync(dir, { recursive: true, force: true });
    if (savedEnvToken === undefined) delete process.env.PI_SYNC_TOKEN;
    else process.env.PI_SYNC_TOKEN = savedEnvToken;
    if (savedEnvFile === undefined) delete process.env.PI_SYNC_TOKEN_FILE;
    else process.env.PI_SYNC_TOKEN_FILE = savedEnvFile;
  }
});

test("the env token still wins over the token file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-sync-token-"));
  writeFileSync(join(dir, "token"), "file-token-abc\n");
  const savedEnvToken = process.env.PI_SYNC_TOKEN;
  const savedEnvFile = process.env.PI_SYNC_TOKEN_FILE;
  process.env.PI_SYNC_TOKEN = "env-token-xyz";
  process.env.PI_SYNC_TOKEN_FILE = join(dir, "token");
  const { captured, restore } = interceptFetchHeaders();
  try {
    await publishSession(PAYLOAD);
    assert.equal(captured[0].authorization, "Bearer env-token-xyz");
  } finally {
    restore();
    rmSync(dir, { recursive: true, force: true });
    if (savedEnvToken === undefined) delete process.env.PI_SYNC_TOKEN;
    else process.env.PI_SYNC_TOKEN = savedEnvToken;
    if (savedEnvFile === undefined) delete process.env.PI_SYNC_TOKEN_FILE;
    else process.env.PI_SYNC_TOKEN_FILE = savedEnvFile;
  }
});
