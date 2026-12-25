import { abortCauseOf, composeRequestAbort } from "./request-abort";

/**
 * Google's documented JWT-bearer exchange for a service-account key, the one
 * google-auth-library makes for a key file, with no platform API of its own:
 * the caller supplies the key's JSON and the RS256 signer its runtime has. The
 * desktop and the CLI sign with `node:crypto` (`google-service-account.ts`),
 * the phone with WebCrypto (`signRs256WithWebCrypto`).
 *
 * The key and every token are credentials: nothing here logs them, and a
 * failure is reported by classification only.
 */

/** Google's OAuth token endpoint: the JWT's audience and where it is exchanged. */
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** A Google token lives an hour; the host refreshes at 55 minutes less 5. */
const TOKEN_TTL_MS = 55 * 60 * 1000;
const REFRESH_LEEWAY_MS = 5 * 60 * 1000;

/** Bounds one acquisition, as the host does, so a wedged endpoint cannot hold the cache. */
export const ACQUISITION_TIMEOUT_MS = 15_000;

/** Fixed pause after a failed acquisition so callers do not hammer the token endpoint. */
const FAILURE_PAUSE_MS = 5_000;

/** The assertion's own lifetime, Google's maximum. */
const ASSERTION_LIFETIME_S = 3600;

export interface ServiceAccountKey {
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly privateKeyId: string | null;
}

export type GoogleTokenProvider = () => Promise<string | null>;

/**
 * Signs `signingInput` with the PEM private key, RSASSA-PKCS1-v1_5 over
 * SHA-256, and answers the signature base64url-encoded.
 */
export type Rs256Signer = (
  signingInput: string,
  privateKeyPem: string,
) => Promise<string>;

interface GoogleTokenExchangeOptions {
  /** The service-account key's JSON; rejects when it cannot be read. */
  readonly readKey: () => Promise<string>;
  readonly sign: Rs256Signer;
  /**
   * The claim saying what the token is for: `target_audience` asks for an
   * id-token, `scope` for an access token.
   */
  readonly grant: Readonly<Record<string, string>>;
  /** The member of the endpoint's answer that holds the token. */
  readonly tokenField: "id_token" | "access_token";
  /** Names the token in a warning. */
  readonly label: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Told why an acquisition failed, never with the key or a token. */
  readonly warn: (message: string) => void;
}

interface CachedToken {
  readonly token: string;
  readonly expiresAt: number;
}

type AcquireResult =
  | { readonly kind: "ok"; readonly token: string }
  | {
      readonly kind: "failed";
      readonly failureKind: string;
      readonly message: string;
    };

/**
 * A cached provider: one acquisition at a time, reused until five minutes
 * before its expiry. A failed acquisition answers `null`, pauses further
 * attempts for five seconds, and warns once per failure kind until the kind
 * changes or an acquisition succeeds.
 */
export function createCachedGoogleTokenExchange(
  options: GoogleTokenExchangeOptions,
): GoogleTokenProvider {
  let cached: CachedToken | null = null;
  let inflight: Promise<string | null> | null = null;
  let retryAfter: number | null = null;
  let lastFailureKind: string | null = null;
  return async () => {
    const now = options.now();
    if (cached !== null && cached.expiresAt - REFRESH_LEEWAY_MS > now) {
      return cached.token;
    }
    if (inflight === null) {
      if (retryAfter !== null && now < retryAfter) {
        return null;
      }
      inflight = acquire(options)
        .then((result) => {
          const settledAt = options.now();
          if (result.kind === "ok") {
            cached = {
              token: result.token,
              expiresAt: settledAt + TOKEN_TTL_MS,
            };
            retryAfter = null;
            lastFailureKind = null;
            return result.token;
          }
          retryAfter = settledAt + FAILURE_PAUSE_MS;
          if (lastFailureKind !== result.failureKind) {
            lastFailureKind = result.failureKind;
            options.warn(result.message);
          }
          return null;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  };
}

async function acquire(
  options: GoogleTokenExchangeOptions,
): Promise<AcquireResult> {
  const { label } = options;
  let key: ServiceAccountKey | null;
  try {
    key = parseServiceAccountKey(await options.readKey());
  } catch {
    key = null;
  }
  if (key === null) {
    return {
      kind: "failed",
      failureKind: "unreadable",
      message: `${label} unavailable: the key file is unreadable`,
    };
  }
  let assertion: string;
  try {
    assertion = await signAssertion(
      key,
      options.grant,
      options.now(),
      options.sign,
    );
  } catch {
    return {
      kind: "failed",
      failureKind: "sign",
      message: `${label} unavailable: the key could not sign`,
    };
  }
  // Not `AbortSignal.timeout`, which the phone's iOS WebView floor lacks; see
  // `request-abort.ts`. The deadline bounds the body read too.
  const abort = composeRequestAbort(null, ACQUISITION_TIMEOUT_MS);
  try {
    return await exchangeAssertion(options, assertion, abort.signal);
  } finally {
    abort.clear();
  }
}

/** The token Google's endpoint answers for `assertion`, read under `signal`. */
async function exchangeAssertion(
  options: GoogleTokenExchangeOptions,
  assertion: string,
  signal: AbortSignal,
): Promise<AcquireResult> {
  const { label, tokenField } = options;
  let response: Response;
  try {
    response = await options.fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
      signal,
    });
  } catch {
    return {
      kind: "failed",
      failureKind: "network",
      message: `${label} unavailable: the token request never completed`,
    };
  }
  if (!response.ok) {
    return {
      kind: "failed",
      failureKind: `http:${response.status}`,
      message: `${label} unavailable: the token endpoint answered HTTP ${response.status}`,
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (abortCauseOf(error) === "timeout") {
      return {
        kind: "failed",
        failureKind: "timeout",
        message: `${label} unavailable: the token endpoint's answer did not arrive within ${ACQUISITION_TIMEOUT_MS / 1000} s`,
      };
    }
    body = null;
  }
  const token =
    typeof body === "object" && body !== null
      ? Reflect.get(body, tokenField)
      : null;
  if (typeof token !== "string" || token.length === 0) {
    return {
      kind: "failed",
      failureKind: "missing-field",
      message: `${label} unavailable: the answer carried no ${tokenField}`,
    };
  }
  return { kind: "ok", token };
}

/** The key a service-account JSON names, or `null` when it is not one. */
export function parseServiceAccountKey(json: string): ServiceAccountKey | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const clientEmail = "client_email" in parsed ? parsed.client_email : null;
  const privateKey = "private_key" in parsed ? parsed.private_key : null;
  const privateKeyId =
    "private_key_id" in parsed ? parsed.private_key_id : null;
  if (typeof clientEmail !== "string" || typeof privateKey !== "string") {
    return null;
  }
  return {
    clientEmail,
    privateKey,
    privateKeyId: typeof privateKeyId === "string" ? privateKeyId : null,
  };
}

/** The service account's signed JWT-bearer assertion for what `grant` asks. */
async function signAssertion(
  key: ServiceAccountKey,
  grant: Readonly<Record<string, string>>,
  nowMs: number,
  sign: Rs256Signer,
): Promise<string> {
  const issuedAt = Math.floor(nowMs / 1000);
  const header =
    key.privateKeyId === null
      ? { alg: "RS256", typ: "JWT" }
      : { alg: "RS256", typ: "JWT", kid: key.privateKeyId };
  const claims = {
    iss: key.clientEmail,
    sub: key.clientEmail,
    aud: GOOGLE_TOKEN_URL,
    iat: issuedAt,
    exp: issuedAt + ASSERTION_LIFETIME_S,
    ...grant,
  };
  const signingInput = `${base64UrlOfText(JSON.stringify(header))}.${base64UrlOfText(JSON.stringify(claims))}`;
  const signature = await sign(signingInput, key.privateKey);
  return `${signingInput}.${signature}`;
}

/**
 * The RS256 signer of any runtime with WebCrypto: the phone's WebView, which
 * has no `node:crypto`. A service-account key's PEM is PKCS#8.
 */
export const signRs256WithWebCrypto: Rs256Signer = async (
  signingInput,
  privateKeyPem,
) => {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8Der(privateKeyPem),
    algorithm,
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    algorithm,
    key,
    new TextEncoder().encode(signingInput),
  );
  return base64UrlOfBytes(new Uint8Array(signature));
};

function pkcs8Der(pem: string): Uint8Array<ArrayBuffer> {
  const binary = atob(
    pem.replace(/-----(?:BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, ""),
  );
  const der = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    der[index] = binary.charCodeAt(index);
  }
  return der;
}

function base64UrlOfText(value: string): string {
  return base64UrlOfBytes(new TextEncoder().encode(value));
}

function base64UrlOfBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
