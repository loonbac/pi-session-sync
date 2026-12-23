/**
 * Builds an Authorization header only when a device bearer token is present.
 * Behind Cloudflare Access the session cookie authenticates requests without a token.
 */
export function authHeaders(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}
