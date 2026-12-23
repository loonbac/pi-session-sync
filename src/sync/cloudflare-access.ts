import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";

export interface CloudflareAccessJwk {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

export interface CloudflareAccessVerifierOptions {
  teamDomain: string;
  aud: string;
  /** Optional JWKS fetcher override for deterministic tests. */
  fetchJwks?: (certsUrl: string) => Promise<readonly CloudflareAccessJwk[]>;
  /** Optional clock in epoch milliseconds for deterministic tests. */
  now?: () => number;
  /** Cache TTL for fetched JWKS in milliseconds (default: 1 hour). */
  cacheTtlMs?: number;
  /** Minimum interval between forced refreshes on unknown kid (default: 60s). */
  minRefreshIntervalMs?: number;
  /** Allowed clock skew for `nbf` in seconds (default: 60s). */
  clockSkewSec?: number;
}

export interface CloudflareAccessVerifier {
  verify(jwt: string): Promise<boolean>;
}

const MAX_JWT_CHARS = 8192;
const DEFAULT_CACHE_TTL_MS = 3_600_000;
const DEFAULT_MIN_REFRESH_INTERVAL_MS = 60_000;
const DEFAULT_CLOCK_SKEW_SEC = 60;
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function decodeJsonSegment(segment: string): Record<string, unknown> | null {
  if (!segment || !BASE64URL_PATTERN.test(segment)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function matchesAudience(claim: unknown, expectedAud: string): boolean {
  if (typeof claim === "string") return claim === expectedAud;
  if (Array.isArray(claim)) return claim.some((entry) => entry === expectedAud);
  return false;
}

async function fetchDefaultJwks(certsUrl: string): Promise<readonly CloudflareAccessJwk[]> {
  const response = await fetch(certsUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS)
  });
  if (!response.ok) return [];
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body.keys)) return [];
  return body.keys.filter(
    (entry): entry is CloudflareAccessJwk => isRecord(entry) && typeof entry.kty === "string"
  );
}

function indexRsaKeys(jwks: readonly CloudflareAccessJwk[]): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  for (const jwk of jwks) {
    if (jwk.kty !== "RSA" || typeof jwk.kid !== "string" || !jwk.kid) continue;
    if (typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;
    try {
      const publicKey = createPublicKey({ key: jwk as JsonWebKey, format: "jwk" });
      keys.set(jwk.kid, publicKey);
    } catch {
      // Ignore malformed JWK entries rather than failing the whole key set.
    }
  }
  return keys;
}

/**
 * Verifies Cloudflare Access `Cf-Access-Jwt-Assertion` tokens (RS256) against
 * the team's published JWKS (`/cdn-cgi/access/certs`).
 *
 * Strictly fail-closed: any malformed header/payload, wrong issuer/audience,
 * expired/future timestamp, unknown signing key, or network failure returns
 * `false`. JWKS refreshes are singleflight-deduped and rate-limited so an
 * attacker sending random `kid` values cannot trigger outbound storms.
 */
export function createCloudflareAccessVerifier(
  options: CloudflareAccessVerifierOptions
): CloudflareAccessVerifier {
  const expectedIssuer = `https://${options.teamDomain}`;
  const certsUrl = `${expectedIssuer}/cdn-cgi/access/certs`;
  const expectedAud = options.aud;
  const fetchJwks = options.fetchJwks ?? fetchDefaultJwks;
  const now = options.now ?? Date.now;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const minRefreshIntervalMs = options.minRefreshIntervalMs ?? DEFAULT_MIN_REFRESH_INTERVAL_MS;
  const clockSkewSec = options.clockSkewSec ?? DEFAULT_CLOCK_SKEW_SEC;

  let cachedKeys: Map<string, KeyObject> | null = null;
  let fetchedAtMs = -Infinity;
  let inflightRefresh: Promise<Map<string, KeyObject>> | null = null;

  async function refreshKeys(): Promise<Map<string, KeyObject>> {
    if (inflightRefresh) return inflightRefresh;
    inflightRefresh = (async () => {
      try {
        const jwks = await fetchJwks(certsUrl);
        const indexed = indexRsaKeys(jwks);
        if (indexed.size > 0) {
          cachedKeys = indexed;
        }
        fetchedAtMs = now();
        return cachedKeys ?? indexed;
      } catch {
        fetchedAtMs = now();
        return cachedKeys ?? new Map<string, KeyObject>();
      } finally {
        inflightRefresh = null;
      }
    })();
    return inflightRefresh;
  }

  async function resolveKey(kid: string): Promise<KeyObject | undefined> {
    const currentMs = now();
    const expired = cachedKeys === null || currentMs - fetchedAtMs >= cacheTtlMs;
    const keys = cachedKeys === null || expired ? await refreshKeys() : cachedKeys;
    const existing = keys.get(kid);
    if (existing) return existing;
    if (!expired && currentMs - fetchedAtMs >= minRefreshIntervalMs) {
      const refreshed = await refreshKeys();
      return refreshed.get(kid);
    }
    return undefined;
  }

  return {
    async verify(jwt: string): Promise<boolean> {
      if (typeof jwt !== "string" || jwt.length === 0 || jwt.length > MAX_JWT_CHARS) {
        return false;
      }
      const parts = jwt.split(".");
      if (parts.length !== 3) return false;
      const [headerSeg, payloadSeg, sigSeg] = parts;
      if (!headerSeg || !payloadSeg || !sigSeg || !BASE64URL_PATTERN.test(sigSeg)) {
        return false;
      }

      const header = decodeJsonSegment(headerSeg);
      if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
        return false;
      }

      const payload = decodeJsonSegment(payloadSeg);
      if (!payload) return false;
      if (payload.iss !== expectedIssuer) return false;
      if (!matchesAudience(payload.aud, expectedAud)) return false;

      const nowSec = Math.floor(now() / 1000);
      if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSec) {
        return false;
      }
      if (payload.nbf !== undefined) {
        if (
          typeof payload.nbf !== "number" ||
          !Number.isFinite(payload.nbf) ||
          payload.nbf > nowSec + clockSkewSec
        ) {
          return false;
        }
      }

      const key = await resolveKey(header.kid);
      if (!key) return false;

      try {
        const signature = Buffer.from(sigSeg, "base64url");
        return verify("RSA-SHA256", Buffer.from(`${headerSeg}.${payloadSeg}`, "utf8"), key, signature);
      } catch {
        return false;
      }
    }
  };
}
