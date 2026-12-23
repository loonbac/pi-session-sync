import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resolveSyncConfig } from "../src/shared/config.js";
import { createCloudflareAccessVerifier, type CloudflareAccessJwk } from "../src/sync/cloudflare-access.js";
import { createSyncServer } from "../src/sync/server.js";
import { createSessionRegistry } from "../src/sync/registry.js";
import { createSyncDaemon } from "../src/helper/index.js";

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function makeRsaKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as CloudflareAccessJwk;
  return {
    kid,
    privateKey,
    jwk: { ...jwk, kid, alg: "RS256", use: "sig" }
  };
}

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"]
): string {
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const signer = createSign("RSA-SHA256");
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = signer.sign(privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function env(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = { ...process.env };
  delete base.PI_SYNC_CF_ACCESS_TEAM;
  delete base.PI_SYNC_CF_ACCESS_AUD;
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base as NodeJS.ProcessEnv;
}

test("config disables Cloudflare Access by default and normalizes valid team + aud", () => {
  const off = resolveSyncConfig(env({ PI_SYNC_TOKEN: "tok" }));
  assert.deepEqual(off.cloudflareAccess, { kind: "disabled" });

  const on = resolveSyncConfig(
    env({
      PI_SYNC_TOKEN: "tok",
      PI_SYNC_CF_ACCESS_TEAM: "https://loonbac21.cloudflareaccess.com/",
      PI_SYNC_CF_ACCESS_AUD: "aud-123"
    })
  );
  assert.deepEqual(on.cloudflareAccess, {
    kind: "enabled",
    teamDomain: "loonbac21.cloudflareaccess.com",
    aud: "aud-123"
  });
});

test("config marks partial or malformed Cloudflare Access settings as invalid and daemon fails closed", async () => {
  const onlyTeam = resolveSyncConfig(
    env({ PI_SYNC_TOKEN: "tok", PI_SYNC_CF_ACCESS_TEAM: "loonbac21.cloudflareaccess.com" })
  );
  assert.equal(onlyTeam.cloudflareAccess.kind, "invalid");

  const onlyAud = resolveSyncConfig(env({ PI_SYNC_TOKEN: "tok", PI_SYNC_CF_ACCESS_AUD: "aud-123" }));
  assert.equal(onlyAud.cloudflareAccess.kind, "invalid");

  const badTeam = resolveSyncConfig(
    env({
      PI_SYNC_TOKEN: "tok",
      PI_SYNC_CF_ACCESS_TEAM: "http://evil.local/path",
      PI_SYNC_CF_ACCESS_AUD: "aud-123"
    })
  );
  assert.equal(badTeam.cloudflareAccess.kind, "invalid");

  const stateDir = mkdtempSync(join(tmpdir(), "pi-sync-cf-"));
  try {
    const daemon = createSyncDaemon({
      config: { ...onlyTeam, serverPort: 0, stateDir }
    });
    await assert.rejects(() => daemon.start(), /Cloudflare Access/i);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("verifier accepts valid RS256 JWT and rejects wrong aud, iss, exp, nbf, alg, or tampered payload", async () => {
  const key = makeRsaKey("kid-1");
  const nowMs = 1_800_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const teamDomain = "loonbac21.cloudflareaccess.com";
  const aud = "aud-agents-123";
  let fetchedUrl = "";

  const verifier = createCloudflareAccessVerifier({
    teamDomain,
    aud,
    now: () => nowMs,
    fetchJwks: async (url) => {
      fetchedUrl = url;
      return [key.jwk];
    }
  });

  const validToken = signJwt(
    { alg: "RS256", kid: key.kid, typ: "JWT" },
    { iss: `https://${teamDomain}`, aud: [aud], exp: nowSec + 3600, nbf: nowSec - 10, email: "user@example.com" },
    key.privateKey
  );
  assert.equal(await verifier.verify(validToken), true);
  assert.equal(fetchedUrl, `https://${teamDomain}/cdn-cgi/access/certs`);

  // String aud is also valid per RFC 7519
  const stringAudToken = signJwt(
    { alg: "RS256", kid: key.kid },
    { iss: `https://${teamDomain}`, aud, exp: nowSec + 60 },
    key.privateKey
  );
  assert.equal(await verifier.verify(stringAudToken), true);

  // Wrong aud
  assert.equal(
    await verifier.verify(
      signJwt(
        { alg: "RS256", kid: key.kid },
        { iss: `https://${teamDomain}`, aud: ["other-aud"], exp: nowSec + 60 },
        key.privateKey
      )
    ),
    false
  );

  // Wrong iss
  assert.equal(
    await verifier.verify(
      signJwt(
        { alg: "RS256", kid: key.kid },
        { iss: "https://attacker.cloudflareaccess.com", aud: [aud], exp: nowSec + 60 },
        key.privateKey
      )
    ),
    false
  );

  // Expired
  assert.equal(
    await verifier.verify(
      signJwt(
        { alg: "RS256", kid: key.kid },
        { iss: `https://${teamDomain}`, aud: [aud], exp: nowSec - 1 },
        key.privateKey
      )
    ),
    false
  );

  // Future nbf beyond skew
  assert.equal(
    await verifier.verify(
      signJwt(
        { alg: "RS256", kid: key.kid },
        { iss: `https://${teamDomain}`, aud: [aud], exp: nowSec + 600, nbf: nowSec + 300 },
        key.privateKey
      )
    ),
    false
  );

  // Wrong alg
  assert.equal(
    await verifier.verify(
      signJwt(
        { alg: "none", kid: key.kid },
        { iss: `https://${teamDomain}`, aud: [aud], exp: nowSec + 60 },
        key.privateKey
      )
    ),
    false
  );

  // Tampered payload
  const parts = validToken.split(".");
  const tamperedPayload = b64url(
    JSON.stringify({ iss: `https://${teamDomain}`, aud: [aud], exp: nowSec + 9999, email: "other@example.com" })
  );
  assert.equal(await verifier.verify(`${parts[0]}.${tamperedPayload}.${parts[2]}`), false);
});

test("verifier refreshes JWKS once on key rotation after minimum refresh interval", async () => {
  const key1 = makeRsaKey("kid-1");
  const key2 = makeRsaKey("kid-2");
  let nowMs = 1_800_000_000_000;
  let activeKeys: CloudflareAccessJwk[] = [key1.jwk];
  let fetchCount = 0;

  const verifier = createCloudflareAccessVerifier({
    teamDomain: "loonbac21.cloudflareaccess.com",
    aud: "aud-agents",
    now: () => nowMs,
    minRefreshIntervalMs: 60_000,
    fetchJwks: async () => {
      fetchCount += 1;
      return activeKeys;
    }
  });

  const makeToken = (k: ReturnType<typeof makeRsaKey>) =>
    signJwt(
      { alg: "RS256", kid: k.kid },
      { iss: "https://loonbac21.cloudflareaccess.com", aud: ["aud-agents"], exp: Math.floor(nowMs / 1000) + 300 },
      k.privateKey
    );

  assert.equal(await verifier.verify(makeToken(key1)), true);
  assert.equal(fetchCount, 1);

  // Immediate unknown kid within cooldown does not trigger a JWKS storm
  activeKeys = [key1.jwk, key2.jwk];
  assert.equal(await verifier.verify(makeToken(key2)), false);
  assert.equal(fetchCount, 1);

  // After cooldown elapses, unknown kid triggers one refresh and succeeds
  nowMs += 61_000;
  assert.equal(await verifier.verify(makeToken(key2)), true);
  assert.equal(fetchCount, 2);
});

test("server allows Cloudflare Access JWT on PWA routes while keeping /publish and /retire token-only", async () => {
  const key = makeRsaKey("kid-live");
  const nowMs = 1_800_000_000_000;
  const teamDomain = "loonbac21.cloudflareaccess.com";
  const aud = "aud-live";

  const verifier = createCloudflareAccessVerifier({
    teamDomain,
    aud,
    now: () => nowMs,
    fetchJwks: async () => [key.jwk]
  });

  const validJwt = signJwt(
    { alg: "RS256", kid: key.kid },
    { iss: `https://${teamDomain}`, aud: [aud], exp: Math.floor(nowMs / 1000) + 600 },
    key.privateKey
  );

  const registry = createSessionRegistry();
  const server = createSyncServer({
    registry,
    token: "device-secret",
    cloudflareAccess: verifier
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    // 1. No auth -> 401
    const unauth = await fetch(`${base}/sessions`);
    assert.equal(unauth.status, 401);

    // 2. Forged CF JWT -> 401
    const forged = await fetch(`${base}/sessions`, {
      headers: { "Cf-Access-Jwt-Assertion": "bad.jwt.value" }
    });
    assert.equal(forged.status, 401);

    // 3. Valid CF JWT on /sessions -> 200
    const cfSessions = await fetch(`${base}/sessions`, {
      headers: { "Cf-Access-Jwt-Assertion": validJwt }
    });
    assert.equal(cfSessions.status, 200);
    const body = (await cfSessions.json()) as { sessions: unknown[] };
    assert.deepEqual(body.sessions, []);

    const publishBody = JSON.stringify({
      app: "pi-session-sync",
      sessionId: "s-1",
      name: "demo",
      cwd: "/tmp",
      provider: "test",
      model: "test",
      activity: "idle",
      startedAt: 1,
      approvals: []
    });

    // 4. Valid CF JWT on /publish -> 401 (extension routes stay Bearer-token only)
    const cfPublish = await fetch(`${base}/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Cf-Access-Jwt-Assertion": validJwt
      },
      body: publishBody
    });
    assert.equal(cfPublish.status, 401);
    assert.equal(registry.has("s-1"), false, "rejected /publish leaves registry untouched");

    // 5. Valid Bearer token on /publish -> 204 and /retire -> 204
    const bearerPublish = await fetch(`${base}/publish`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: "Bearer device-secret"
      },
      body: publishBody
    });
    assert.equal(bearerPublish.status, 204);
    assert.equal(registry.has("s-1"), true);

    const cfRetire = await fetch(`${base}/retire`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Cf-Access-Jwt-Assertion": validJwt
      },
      body: JSON.stringify({ sessionId: "s-1" })
    });
    assert.equal(cfRetire.status, 401);
    assert.equal(registry.has("s-1"), true, "rejected /retire leaves session intact");

    const bearerRetire = await fetch(`${base}/retire`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: "Bearer device-secret"
      },
      body: JSON.stringify({ sessionId: "s-1" })
    });
    assert.equal(bearerRetire.status, 204);
    assert.equal(registry.has("s-1"), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
