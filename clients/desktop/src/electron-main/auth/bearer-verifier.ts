import {
  createPublicKey,
  verify as verifySignature,
  type KeyObject,
} from "node:crypto";
import { z } from "zod";
import type { DesktopAuthSessionRefusalReason } from "../../ipc-contracts/window-types";
import { log } from "../app/logger";

/**
 * Local verification of the renderer-supplied user bearer, before main is
 * willing to speak for it.
 *
 * Main derives the jar plane's bearer and userId from the desktop auth
 * session, and the only writer of that session is an IPC any renderer can
 * call. Shape-parsing the snapshot is not identity: an XSS that pushes its
 * own valid Traycer token names its own host directory and gets the victim's
 * jar answered to it. So the token is verified HERE, at the set, because the
 * consumption sites (`bridge.authSession.get()`) are exactly the places where
 * the evidence is no longer around.
 *
 * The checks mirror the host's - `traycer-host/src/transport/rpc/auth/
 * host-access-token.ts` and `jwks-key-source.ts`: ML-DSA-65 only (so
 * `alg: none`, HMAC-with-a-public-key and RS256 are refused before a key is
 * looked up), the `kid` resolved ONLY against authn-v3's `bearer`-class JWKS
 * partition (a leaked attach-grant/service key must not verify a bearer),
 * `iss`/`aud` pinned as the host pins them, `exp` in the future, and the `id`
 * claim equal to the profile the renderer sent.
 *
 * It is hand-rolled on `node:crypto` rather than reusing the host's verifier:
 * that code lives in `traycer-host` and leans on `jose` and
 * `@traycerai/common`, none of which the OSS desktop workspace can import.
 * Electron's `node:crypto` runs on BoringSSL, which imports an ML-DSA-65
 * public key from SPKI DER but refuses the same key as a JWK, in `node:crypto`
 * and Web Crypto alike, so the key is wrapped in its SPKI here.
 * What it deliberately does NOT carry over is the host's persisted-JWKS
 * fallback: the renderer cannot obtain a bearer at all without reaching
 * authn-v3, so an unreachable key source here refuses a set that could not
 * have been minted offline either, rather than locking out a working session.
 */

/** authn-v3's `TOKEN_ISSUER` / `TOKEN_AUDIENCE` for the interactive bearer. */
const TOKEN_ISSUER = "traycer-auth";
const TOKEN_AUDIENCE = "traycer";
/** authn-v3's `SIGNING_KEY_CLASS.bearer` tag on a published JWK. */
const BEARER_SIGNING_CLASS = "bearer";
const BEARER_ALGORITHM = "ML-DSA-65";
/** FIPS 204 sizes for ML-DSA-65. */
const ML_DSA_65_PUBLIC_KEY_BYTES = 1_952;
const ML_DSA_65_SIGNATURE_BYTES = 3_309;
/**
 * The DER of an ML-DSA-65 `SubjectPublicKeyInfo` up to the raw public key:
 * the outer SEQUENCE, the AlgorithmIdentifier with OID 2.16.840.1.101.3.4.3.18
 * and no parameters, and the BIT STRING header with zero unused bits. Every
 * ML-DSA-65 SPKI is these 22 bytes followed by the 1,952-byte key.
 */
const ML_DSA_65_SPKI_PREFIX = Buffer.from(
  "308207b2300b0609608648016503040312038207a100",
  "hex",
);
const JWKS_PATH = "/api/jwks";
/** Same tolerances the host runs with. */
const CLOCK_TOLERANCE_MS = 30_000;
const JWKS_MAX_AGE_MS = 10 * 60_000;
const JWKS_REFETCH_COOLDOWN_MS = 60_000;
const JWKS_TIMEOUT_MS = 3_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface DesktopBearerVerifierConfig {
  /** Where authn-v3 lives; `/api/jwks` is resolved against it. */
  readonly authnBaseUrl: string;
  readonly fetchImpl: FetchLike;
  readonly now: () => number;
}

export interface DesktopBearerVerifier {
  /**
   * `null` when the token is authentic AND belongs to `expectedUserId`;
   * otherwise the reason it is not, which is the only thing about a refused
   * token that may be logged.
   */
  verify(
    token: string,
    expectedUserId: string,
  ): Promise<DesktopAuthSessionRefusalReason | null>;
}

const jwkSchema = z.object({
  kid: z.string().min(1),
  kty: z.literal("AKP"),
  alg: z.literal(BEARER_ALGORITHM),
  pub: z.string().min(1),
  // Required, not merely honoured: an untagged key is NOT bearer-class, for
  // the same reason the host says so - treating it as one restores the
  // full-set matching the class partition exists to remove.
  traycer_class: z.string(),
});

const jwksBodySchema = z.object({ keys: z.array(z.unknown()).min(1) });

const headerSchema = z.object({ alg: z.string(), kid: z.string().min(1) });

const claimsSchema = z.object({
  id: z.string().min(1),
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
});

type JwksRefreshFailure =
  | { readonly kind: "http-status"; readonly status: number }
  | { readonly kind: "invalid-body" | "no-usable-key" };

class JwksRefreshError extends Error {
  constructor(readonly failure: JwksRefreshFailure) {
    super("JWKS refresh failed");
  }
}

export function createDesktopBearerVerifier(
  config: DesktopBearerVerifierConfig,
): DesktopBearerVerifier {
  const jwksUrl = new URL(JWKS_PATH, config.authnBaseUrl).toString();
  let keys: ReadonlyMap<string, KeyObject> | null = null;
  let fetchedAtMs = 0;
  let lastAttemptAtMs = Number.NEGATIVE_INFINITY;
  /** Whether the most recent fetch ATTEMPT failed - see {@link resolveKey}. */
  let lastAttemptFailed = false;
  /** The fetch attempt still running, which every concurrent refresh awaits. */
  let inFlight: Promise<void> | null = null;

  async function fetchBearerKeys(): Promise<ReadonlyMap<string, KeyObject>> {
    const response = await config.fetchImpl(jwksUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new JwksRefreshError({
        kind: "http-status",
        status: response.status,
      });
    }
    const rawBody: unknown = await response.json().catch((error: unknown) => {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw error;
      }
      throw new JwksRefreshError({ kind: "invalid-body" });
    });
    const body = jwksBodySchema.safeParse(rawBody);
    if (!body.success) {
      throw new JwksRefreshError({ kind: "invalid-body" });
    }
    const parsed = new Map<string, KeyObject>();
    for (const raw of body.data.keys) {
      const key = jwkSchema.safeParse(raw);
      if (!key.success || key.data.traycer_class !== BEARER_SIGNING_CLASS) {
        continue;
      }
      const publicKey = decodeCanonicalBase64url(key.data.pub);
      if (
        publicKey === null ||
        publicKey.length !== ML_DSA_65_PUBLIC_KEY_BYTES
      ) {
        continue;
      }
      // Guarded per key rather than per response: a runtime that cannot
      // import the key throws from `createPublicKey`. An uncaught throw here
      // leaves the loop and rejects `fetchBearerKeys`, so one unusable entry
      // would discard every other bearer-class key in the same response and
      // turn a partial publish into a total refusal.
      try {
        parsed.set(
          key.data.kid,
          createPublicKey({
            key: Buffer.concat([ML_DSA_65_SPKI_PREFIX, publicKey]),
            format: "der",
            type: "spki",
          }),
        );
      } catch {
        // Skipped, not fatal. If it was the only key, `parsed.size === 0`
        // below still makes this a failed fetch rather than a verdict.
      }
    }
    if (parsed.size === 0) {
      // No published key was a usable bearer-class ML-DSA-65 key, so this
      // response verifies nothing. A failed fetch, not an answer: it must not overwrite a good
      // prior set nor become a verdict against every token.
      throw new JwksRefreshError({ kind: "no-usable-key" });
    }
    return parsed;
  }

  async function refresh(force: boolean): Promise<void> {
    const nowMs = config.now();
    if (keys !== null && !force && nowMs - fetchedAtMs < JWKS_MAX_AGE_MS) {
      // A set inside its max age was confirmed live when it was fetched, so
      // its silence about a `kid` is an ANSWER again - even if a later refetch
      // attempt failed in between.
      lastAttemptFailed = false;
      return;
    }
    // Joins the running attempt: its cooldown is already stamped, so returning here
    // would read a cold cache as an unavailable key source and refuse a valid bearer.
    if (inFlight !== null) {
      await inFlight;
      return;
    }
    // The cooldown applies from the FIRST attempt, cache or no cache:
    // otherwise a cold start with authn down costs two fetches per verify,
    // and a renderer looping the IPC is an amplifier onto authn.
    if (nowMs - lastAttemptAtMs < JWKS_REFETCH_COOLDOWN_MS) {
      return;
    }
    lastAttemptAtMs = nowMs;
    inFlight = attemptFetch(nowMs);
    try {
      await inFlight;
    } finally {
      inFlight = null;
    }
  }

  async function attemptFetch(nowMs: number): Promise<void> {
    try {
      keys = await fetchBearerKeys();
      fetchedAtMs = nowMs;
      lastAttemptFailed = false;
    } catch (error) {
      // Keep serving the stale set: it is public key material, and a network
      // blip must not turn every token into a forgery.
      lastAttemptFailed = true;
      log.warn(
        "[bearer-verifier] JWKS refresh failed",
        error instanceof JwksRefreshError
          ? error.failure
          : {
              kind:
                error instanceof Error && error.name === "TimeoutError"
                  ? "timeout"
                  : "network",
            },
      );
    }
  }

  async function resolveKey(
    kid: string,
  ): Promise<KeyObject | DesktopAuthSessionRefusalReason> {
    for (let attempt = 0; attempt < 2; attempt++) {
      // The second pass forces a refetch: an unrecognized `kid` is what a key
      // rotated in since the last fetch looks like.
      await refresh(attempt === 1);
      const key = keys === null ? undefined : keys.get(kid);
      if (key !== undefined) {
        return key;
      }
    }
    // "Not in the set" is only an ANSWER when the set was confirmed live.
    return keys !== null && !lastAttemptFailed
      ? "unknown-signing-key"
      : "key-source-unavailable";
  }

  return {
    async verify(token, expectedUserId) {
      const parts = token.split(".");
      if (parts.length !== 3) {
        return "malformed-token";
      }
      const [headerPart, payloadPart, signaturePart] = parts;
      const header = parseSegment(
        decodeCanonicalBase64url(headerPart),
        headerSchema,
      );
      if (header === null) {
        return "malformed-token";
      }
      if (header.alg !== BEARER_ALGORITHM) {
        return "unsupported-algorithm";
      }
      const claims = parseSegment(
        decodeCanonicalBase64url(payloadPart),
        claimsSchema,
      );
      if (claims === null) {
        return "malformed-token";
      }
      const signature = decodeCanonicalBase64url(signaturePart);
      if (
        signature === null ||
        signature.length !== ML_DSA_65_SIGNATURE_BYTES
      ) {
        return "malformed-token";
      }
      const key = await resolveKey(header.kid);
      if (typeof key === "string") {
        return key;
      }
      let authentic: boolean;
      try {
        authentic = verifySignature(
          null,
          Buffer.from(`${headerPart}.${payloadPart}`, "utf8"),
          key,
          signature,
        );
      } catch {
        // A verification the runtime cannot set up is a verdict against the
        // token, not a rejected IPC call.
        authentic = false;
      }
      if (!authentic) {
        return "bad-signature";
      }
      if (claims.exp * 1_000 + CLOCK_TOLERANCE_MS <= config.now()) {
        return "expired";
      }
      if (claims.iss !== TOKEN_ISSUER) {
        return "issuer-mismatch";
      }
      const audiences =
        typeof claims.aud === "string" ? [claims.aud] : claims.aud;
      if (!audiences.includes(TOKEN_AUDIENCE)) {
        return "audience-mismatch";
      }
      if (claims.id !== expectedUserId) {
        return "subject-mismatch";
      }
      return null;
    },
  };
}

const expiryClaimSchema = z.object({ exp: z.number() });

/**
 * The `exp` claim of a bearer, in milliseconds, read WITHOUT verifying the
 * token - `null` when the string is not a three-part JWT carrying a numeric
 * `exp`. Only a bound, never a verdict: `DesktopAuthSession` uses it to decide
 * how long a renderer's revocation of a bearer is worth remembering, and a
 * string that cannot even be decoded could never have verified either, so
 * remembering a revocation of it protects nothing.
 */
export function readBearerExpiryMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const claims = parseSegment(
    Buffer.from(parts[1], "base64url"),
    expiryClaimSchema,
  );
  return claims === null ? null : claims.exp * 1_000;
}

/**
 * The bytes `encoded` spells when it is canonical unpadded base64url
 * (RFC 7515 §2), else `null`. `Buffer.from(…, "base64url")` also takes
 * padding, whitespace, the standard alphabet and stray characters, and ignores
 * the tail bits of a partial group, so one byte string has many spellings.
 * RFC 7515 §5.2 refuses all but one for every segment of a compact JWS, and
 * revocation is remembered by the literal token string, so a second spelling
 * of a revoked bearer must not verify.
 */
function decodeCanonicalBase64url(encoded: string): Buffer | null {
  const bytes = Buffer.from(encoded, "base64url");
  return bytes.toString("base64url") === encoded ? bytes : null;
}

function parseSegment<T>(bytes: Buffer | null, schema: z.ZodType<T>): T | null {
  if (bytes === null) {
    return null;
  }
  try {
    const decoded: unknown = JSON.parse(bytes.toString("utf8"));
    const parsed = schema.safeParse(decoded);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
