import test from "node:test";
import assert from "node:assert/strict";
import { resolveSyncConfig } from "../src/shared/config.js";

function env(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const base = { ...process.env };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base as NodeJS.ProcessEnv;
}

function cleanEnv(): NodeJS.ProcessEnv {
  return env({
    PI_SYNC_HOST: undefined,
    PI_SYNC_PORT: undefined,
    PI_SYNC_TOKEN: undefined,
    PI_SYNC_SESSION_TTL_MS: undefined,
    PI_SYNC_SUBAGENT_TASKS_DIR: undefined,
    PI_SYNC_SUBAGENT_REFRESH_MS: undefined,
    PI_SYNC_HEARTBEAT_MS: undefined
  });
}

test("defaults are loopback, a fixed port and generous timeouts", () => {
  const config = resolveSyncConfig(cleanEnv());
  assert.equal(config.serverHost, "127.0.0.1");
  assert.equal(config.serverPort, 42771);
  assert.equal(config.sessionTtlMs, 300_000);
  assert.equal(config.subagentRefreshMs, 15_000);
  assert.equal(config.heartbeatMs, 60_000);
  assert.equal(config.deviceToken, "");
});

test("the operator overrides host, port, token and timeouts by environment", () => {
  const config = resolveSyncConfig(env({
    PI_SYNC_HOST: "127.0.0.1",
    PI_SYNC_PORT: "44000",
    PI_SYNC_TOKEN: "secreto",
    PI_SYNC_SESSION_TTL_MS: "60000"
  }));
  assert.equal(config.serverPort, 44000);
  assert.equal(config.deviceToken, "secreto");
  assert.equal(config.sessionTtlMs, 60_000);
});

test("a garbage port or timeout never becomes a listening socket or a dead TTL", () => {
  const config = resolveSyncConfig(env({ PI_SYNC_PORT: "nonsense", PI_SYNC_SESSION_TTL_MS: "-5" }));
  assert.equal(config.serverPort, 42771);
  assert.ok(config.sessionTtlMs > 0);
});

test("port zero stays zero: it means ephemeral, not garbage", () => {
  const config = resolveSyncConfig(env({ PI_SYNC_PORT: "0" }));
  assert.equal(config.serverPort, 0);
});

test("a blank token is no token: the daemon refuses to serve without one", () => {
  const config = resolveSyncConfig(env({ PI_SYNC_TOKEN: "   " }));
  assert.equal(config.deviceToken, "");
  assert.equal(config.hasToken, false);

  const withToken = resolveSyncConfig(env({ PI_SYNC_TOKEN: "secreto" }));
  assert.equal(withToken.hasToken, true);
});

test("autoAnswerReversible defaults on and only 0/false disable it", () => {
  const base = cleanEnv();
  assert.equal(resolveSyncConfig({ ...base, PI_SYNC_AUTOANSWER_REVERSIBLE: undefined }).autoAnswerReversible, true);
  assert.equal(resolveSyncConfig({ ...base, PI_SYNC_AUTOANSWER_REVERSIBLE: "1" }).autoAnswerReversible, true);
  assert.equal(resolveSyncConfig({ ...base, PI_SYNC_AUTOANSWER_REVERSIBLE: "0" }).autoAnswerReversible, false);
  assert.equal(resolveSyncConfig({ ...base, PI_SYNC_AUTOANSWER_REVERSIBLE: "false" }).autoAnswerReversible, false);
  assert.equal(resolveSyncConfig({ ...base, PI_SYNC_AUTOANSWER_REVERSIBLE: "FALSE" }).autoAnswerReversible, false);
});
