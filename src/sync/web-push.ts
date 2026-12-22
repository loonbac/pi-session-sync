import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { dirname } from "node:path";
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject
} from "node:crypto";
import type { PushPayload, PushSubscriptionRecord } from "../shared/types.js";

export interface VapidKeys {
  /** Base64url-encoded 65-byte uncompressed P-256 public key (`0x04 || x || y`). */
  publicKey: string;
  /** Base64url-encoded 32-byte raw P-256 private scalar (`d`). */
  privateKey: string;
  /** Contact URI (`mailto:` or `https://`) for the RFC 8292 `sub` claim. */
  subject: string;
}

export interface PushSubscriptionStore {
  list(): PushSubscriptionRecord[];
  upsert(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }): PushSubscriptionRecord;
  remove(endpoint: string): boolean;
}

export interface WebPushSendResult {
  ok: boolean;
  status: number;
  gone: boolean;
}

export interface WebPushService {
  readonly publicKey: string;
  readonly store: PushSubscriptionStore;
  notify(payload: PushPayload): Promise<void>;
}

const MAX_BODY_CHARS = 500;
const RECORD_SIZE = 4096;
const VAPID_TTL_SECONDS = 12 * 3600;
const PUSH_TTL_SECONDS = 300;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writePrivateFileAtomic(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, filePath);
}

function decodeBase64UrlExact(value: string, expectedBytes: number): Buffer | null {
  if (!value || !BASE64URL_RE.test(value)) return null;
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length !== expectedBytes) return null;
  return decoded;
}

function parseVapidKeys(raw: unknown, configuredSubject: string): VapidKeys | null {
  if (!isRecord(raw)) return null;
  const publicKey = typeof raw.publicKey === "string" ? raw.publicKey.trim() : "";
  const privateKey = typeof raw.privateKey === "string" ? raw.privateKey.trim() : "";
  const subject = configuredSubject.trim();
  const pubBuf = decodeBase64UrlExact(publicKey, 65);
  const privBuf = decodeBase64UrlExact(privateKey, 32);
  if (!pubBuf || pubBuf[0] !== 0x04 || !privBuf) return null;
  if (!isValidVapidSubject(subject)) return null;
  return { publicKey, privateKey, subject };
}

function isValidVapidSubject(subject: string): boolean {
  return subject.startsWith("mailto:") || subject.startsWith("https://");
}

function privateKeyObjectFromVapid(keys: VapidKeys): KeyObject {
  const pub = Buffer.from(keys.publicKey, "base64url");
  const x = pub.subarray(1, 33).toString("base64url");
  const y = pub.subarray(33, 65).toString("base64url");
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x,
      y,
      d: keys.privateKey
    },
    format: "jwk"
  });
}

export function generateVapidKeys(subject = "https://github.com/loonbac/pi-session-sync"): VapidKeys {
  if (!isValidVapidSubject(subject)) {
    throw new Error(`Invalid VAPID subject: ${subject}`);
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as { x?: string; y?: string; d?: string };
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error("Failed to export generated P-256 JWK");
  }
  const xBuf = Buffer.from(jwk.x, "base64url");
  const yBuf = Buffer.from(jwk.y, "base64url");
  const dBuf = Buffer.from(jwk.d, "base64url");
  if (xBuf.length !== 32 || yBuf.length !== 32 || dBuf.length !== 32) {
    throw new Error("Unexpected P-256 key component length");
  }
  const publicKey = Buffer.concat([Buffer.from([0x04]), xBuf, yBuf]).toString("base64url");
  return { publicKey, privateKey: dBuf.toString("base64url"), subject };
}

export function loadOrCreateVapidKeys(filePath: string, subject: string): VapidKeys {
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      const keys = parseVapidKeys(parsed, subject);
      if (keys) return keys;
    } catch {
      // Regenerate below if unreadable/corrupt? No: fail loudly instead of silently invalidating subscriptions.
      throw new Error(`Invalid VAPID key file at ${filePath}`);
    }
    throw new Error(`Invalid VAPID key file at ${filePath}`);
  }
  const generated = generateVapidKeys(subject);
  writePrivateFileAtomic(filePath, JSON.stringify(generated, null, 2) + "\n");
  return generated;
}

export function validatePushSubscription(
  input: unknown
): { endpoint: string; keys: { p256dh: string; auth: string } } | null {
  if (!isRecord(input)) return null;
  const endpointRaw = typeof input.endpoint === "string" ? input.endpoint.trim() : "";
  if (!endpointRaw || /\s/.test(endpointRaw)) return null;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(endpointRaw);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "https:") return null;
  if (!isRecord(input.keys)) return null;
  const p256dh = typeof input.keys.p256dh === "string" ? input.keys.p256dh.trim() : "";
  const auth = typeof input.keys.auth === "string" ? input.keys.auth.trim() : "";
  const p256dhBuf = decodeBase64UrlExact(p256dh, 65);
  const authBuf = decodeBase64UrlExact(auth, 16);
  if (!p256dhBuf || p256dhBuf[0] !== 0x04 || !authBuf) return null;
  return {
    endpoint: parsedUrl.toString(),
    keys: {
      p256dh: p256dhBuf.toString("base64url"),
      auth: authBuf.toString("base64url")
    }
  };
}

export function createVapidAuthHeader(
  keys: VapidKeys,
  endpoint: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): string {
  const audience = new URL(endpoint).origin;
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      aud: audience,
      exp: nowSec + VAPID_TTL_SECONDS,
      sub: keys.subject
    })
  ).toString("base64url");
  const signingInput = `${header}.${claims}`;
  const sig = sign("sha256", Buffer.from(signingInput), {
    key: privateKeyObjectFromVapid(keys),
    dsaEncoding: "ieee-p1363"
  });
  return `vapid t=${signingInput}.${sig.toString("base64url")}, k=${keys.publicKey}`;
}

/**
 * Encrypt a Web Push payload according to RFC 8291 (`aes128gcm`) and RFC 8188
 * content coding using Node's built-in `node:crypto` primitives.
 */
export function encryptWebPushPayload(
  plaintext: Buffer,
  subscription: { keys: { p256dh: string; auth: string } }
): Buffer {
  const uaPublic = Buffer.from(subscription.keys.p256dh, "base64url");
  const authSecret = Buffer.from(subscription.keys.auth, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid subscription p256dh key");
  }
  if (authSecret.length !== 16) {
    throw new Error("Invalid subscription auth secret");
  }

  const sender = createECDH("prime256v1");
  sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const ecdhSecret = sender.computeSecret(uaPublic);
  const salt = randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12));

  // RFC 8188 single-record padding delimiter: 0x02 marks the final record.
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  if (padded.length + 16 > RECORD_SIZE) {
    throw new Error("Web Push payload exceeds single aes128gcm record size");
  }

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext]);
}

function truncatePushPayload(payload: PushPayload): Buffer {
  const safeBody =
    payload.body.length > MAX_BODY_CHARS ? payload.body.slice(0, MAX_BODY_CHARS - 1) + "…" : payload.body;
  return Buffer.from(JSON.stringify({ ...payload, body: safeBody }), "utf8");
}

export async function sendWebPushNotification(
  subscription: PushSubscriptionRecord,
  payload: PushPayload,
  keys: VapidKeys,
  fetchImpl: typeof fetch = fetch
): Promise<WebPushSendResult> {
  const body = encryptWebPushPayload(truncatePushPayload(payload), subscription);
  const auth = createVapidAuthHeader(keys, subscription.endpoint);
  const urgency = payload.kind === "done" ? "normal" : "high";
  try {
    const response = await fetchImpl(subscription.endpoint, {
      method: "POST",
      headers: {
        authorization: auth,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(PUSH_TTL_SECONDS),
        urgency
      },
      body: new Uint8Array(body)
    });
    const status = response.status;
    return {
      ok: response.ok,
      status,
      gone: status === 404 || status === 410
    };
  } catch {
    return { ok: false, status: 0, gone: false };
  }
}

export function createPushSubscriptionStore(filePath: string, now: () => number = Date.now): PushSubscriptionStore {
  const records = new Map<string, PushSubscriptionRecord>();

  if (existsSync(filePath)) {
    try {
      const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (Array.isArray(raw)) {
        for (const entry of raw) {
          const valid = validatePushSubscription(entry);
          if (!valid) continue;
          const createdAt =
            isRecord(entry) && typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt)
              ? entry.createdAt
              : now();
          records.set(valid.endpoint, { ...valid, createdAt });
        }
      }
    } catch {
      // Corrupt subscriptions file starts empty rather than blocking daemon startup.
    }
  }

  const persist = (): void => {
    writePrivateFileAtomic(filePath, JSON.stringify(Array.from(records.values()), null, 2) + "\n");
  };

  return {
    list() {
      return Array.from(records.values());
    },
    upsert(subscription) {
      const existing = records.get(subscription.endpoint);
      const record: PushSubscriptionRecord = {
        endpoint: subscription.endpoint,
        keys: { ...subscription.keys },
        createdAt: existing?.createdAt ?? now()
      };
      records.set(record.endpoint, record);
      try {
        persist();
      } catch (err) {
        if (existing) records.set(record.endpoint, existing);
        else records.delete(record.endpoint);
        throw err;
      }
      return record;
    },
    remove(endpoint) {
      const existing = records.get(endpoint);
      if (!existing) return false;
      records.delete(endpoint);
      try {
        persist();
      } catch (err) {
        records.set(endpoint, existing);
        throw err;
      }
      return true;
    }
  };
}

export function createWebPushService(options: {
  vapidFilePath: string;
  subscriptionsFilePath: string;
  subject: string;
  fetchImpl?: typeof fetch;
}): WebPushService {
  const keys = loadOrCreateVapidKeys(options.vapidFilePath, options.subject);
  const store = createPushSubscriptionStore(options.subscriptionsFilePath);
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    publicKey: keys.publicKey,
    store,
    async notify(payload) {
      const subscriptions = store.list();
      if (subscriptions.length === 0) return;
      await Promise.allSettled(
        subscriptions.map(async (subscription) => {
          const result = await sendWebPushNotification(subscription, payload, keys, fetchImpl);
          if (result.gone) {
            store.remove(subscription.endpoint);
          }
        })
      );
    }
  };
}
