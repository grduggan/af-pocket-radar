export interface AuthEnv {
  RADAR_ACCESS_CODE?: string;
  RADAR_SYNC_TOKEN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
}

export interface AuthContext {
  authenticated: boolean;
  mode: "cloudflare-access" | "passcode" | "sync-token" | "open-local" | "unconfigured-closed";
  userLabel: string;
  canSync: boolean;
}

export interface AccessJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
}

const COOKIE_NAME = "pr_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days for personal pocket PWA

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(digest);
}

export async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: BufferSource, b: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(hashA, hashB);
  }
  let diff = 0;
  for (let i = 0; i < hashA.length; i += 1) {
    diff |= hashA[i] ^ hashB[i];
  }
  return diff === 0;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeJwtJson<T>(segment: string): T | null {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(segment))) as T;
  } catch {
    return null;
  }
}

async function signPayload(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`pocket-radar-session:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function createSessionCookie(secret: string, isHttps: boolean): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const nonce = crypto.randomUUID();
  const payload = `${exp}.${nonce}`;
  const sig = await signPayload(payload, secret);
  const secureFlag = isHttps ? "; Secure" : "";
  return `${COOKIE_NAME}=${payload}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secureFlag}`;
}

export function clearSessionCookie(isHttps: boolean): string {
  const secureFlag = isHttps ? "; Secure" : "";
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    if (trimmed.slice(0, eqIndex) === name) {
      return trimmed.slice(eqIndex + 1);
    }
  }
  return null;
}

export async function verifySessionToken(token: string, secret: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  if (!nonce || !sig) return false;
  const expectedSig = await signPayload(`${expStr}.${nonce}`, secret);
  return timingSafeStringEqual(sig, expectedSig);
}

interface CfJwtHeader {
  alg?: string;
  kid?: string;
}

interface CfJwtPayload {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  email?: string;
  sub?: string;
}

function normalizeTeamOrigin(rawDomain: string): string {
  const cleaned = rawDomain.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return `https://${cleaned}`;
}

export async function verifyCloudflareAccessJwt(
  jwt: string,
  teamDomain: string,
  expectedAud: string,
  jwksOverride?: AccessJwk[]
): Promise<{ valid: boolean; email?: string }> {
  const parts = jwt.split(".");
  if (parts.length !== 3) return { valid: false };
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtJson<CfJwtHeader>(headerB64);
  const payload = decodeJwtJson<CfJwtPayload>(payloadB64);
  if (!header || !payload || header.alg !== "RS256" || !header.kid) return { valid: false };

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) return { valid: false };
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return { valid: false };

  const expectedIss = normalizeTeamOrigin(teamDomain);
  if (payload.iss !== expectedIss) return { valid: false };

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(expectedAud)) return { valid: false };

  let keys: AccessJwk[] = jwksOverride ?? [];
  if (!jwksOverride) {
    try {
      const certsRes = await fetch(`${expectedIss}/cdn-cgi/access/certs`, {
        cf: { cacheTtl: 300, cacheEverything: true },
      });
      if (!certsRes.ok) return { valid: false };
      const body = (await certsRes.json()) as { keys?: AccessJwk[] };
      keys = Array.isArray(body.keys) ? body.keys : [];
    } catch {
      return { valid: false };
    }
  }

  const matchingKey = keys.find((k) => k.kid === header.kid);
  if (!matchingKey) return { valid: false };

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      matchingKey,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      base64UrlToBytes(sigB64),
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!verified) return { valid: false };
    return {
      valid: true,
      email: typeof payload.email === "string" && payload.email ? payload.email : payload.sub,
    };
  } catch {
    return { valid: false };
  }
}

function isLocalhostRequest(request: Request): boolean {
  try {
    const host = new URL(request.url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export async function resolveAuth(
  request: Request,
  env: AuthEnv,
  jwksOverride?: AccessJwk[]
): Promise<AuthContext> {
  // 1. Machine-to-machine sync token (for FACTORIES/home/src/briefing/pocket_sync.py)
  const syncToken = env.RADAR_SYNC_TOKEN?.trim();
  const authHeader = request.headers.get("Authorization");
  if (syncToken && authHeader?.startsWith("Bearer ")) {
    const candidate = authHeader.slice("Bearer ".length).trim();
    if (await timingSafeStringEqual(candidate, syncToken)) {
      return {
        authenticated: true,
        mode: "sync-token",
        userLabel: "Home Vault Sync",
        canSync: true,
      };
    }
  }

  // 2. Cryptographically verified Cloudflare Access JWT
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = env.CF_ACCESS_AUD?.trim();
  if (teamDomain && expectedAud) {
    const jwt = request.headers.get("Cf-Access-Jwt-Assertion")?.trim();
    if (jwt) {
      const verified = await verifyCloudflareAccessJwt(jwt, teamDomain, expectedAud, jwksOverride);
      if (verified.valid) {
        return {
          authenticated: true,
          mode: "cloudflare-access",
          userLabel: verified.email ?? "Pilot",
          canSync: true,
        };
      }
    }
  }

  // 3. Passcode mode (case-insensitive secret RADAR_ACCESS_CODE)
  const accessCode = env.RADAR_ACCESS_CODE?.trim().toLowerCase();
  if (accessCode) {
    if (authHeader?.startsWith("Bearer ")) {
      const candidate = authHeader.slice("Bearer ".length).trim().toLowerCase();
      if (await timingSafeStringEqual(candidate, accessCode)) {
        return { authenticated: true, mode: "passcode", userLabel: "Pilot", canSync: true };
      }
    }
    const cookieToken = readCookie(request, COOKIE_NAME);
    if (cookieToken && (await verifySessionToken(cookieToken, accessCode))) {
      return { authenticated: true, mode: "passcode", userLabel: "Pilot", canSync: true };
    }
    return { authenticated: false, mode: "passcode", userLabel: "Guest", canSync: false };
  }

  // 4. Fail-closed on non-localhost if neither Access nor Passcode is configured!
  if (teamDomain && expectedAud) {
    return { authenticated: false, mode: "cloudflare-access", userLabel: "Guest", canSync: false };
  }
  if (!isLocalhostRequest(request)) {
    return { authenticated: false, mode: "unconfigured-closed", userLabel: "Locked", canSync: false };
  }

  // 5. Localhost dev mode only
  return { authenticated: true, mode: "open-local", userLabel: "Local Dev Pilot", canSync: true };
}
