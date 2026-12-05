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
 * host-access-token.ts` and `jwks-key-source.ts`: the `kid` resolved ONLY
 * against authn-v3's `bearer`-class JWKS partition (a leaked
 * attach-grant/service key must not verify a bearer), `iss`/`aud` pinned as
 * the host pins them, `exp` in the future, and the `id` claim equal to the
 * profile the renderer sent.
 *
 * The signature that decides is the ML-DSA-65 one in the `pq` member of the
 * token's RS256 header: `pq` is `<P>..<S>`, and `<P>.<payload>.<S>` is an
 * ML-DSA-65 JWS over the token's own payload segment. The RS256 signature
 * beside it serves installed software that predates `pq` and is never checked
 * here: a token without a valid `pq` is refused, with no fall back to RS256.
 * Every segment must be canonical unpadded base64url, and a malformed token is
 * refused before any key is looked up.
 *
 * It is hand-rolled on `node:crypto` rather than reusing the host's verifier:
 * that code lives in `traycer-host` and leans on `jose` and
 * `@traycerai/common`, none of which the OSS desktop workspace can import.
 * So the `pq` and key-set rules are restated here, and they must decide
 * exactly as `@traycerai/common`'s `readSignInPq`, `verifySignInPq` and
 * `prepareMlDsa65Keys` do.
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
/** The only outer `alg` a side-by-side token carries. */
const BEARER_ALGORITHM = "RS256";
const PQ_ALGORITHM = "ML-DSA-65";
/** FIPS 204 sizes for ML-DSA-65. */
const ML_DSA_65_PUBLIC_KEY_BYTES = 1_952;
const ML_DSA_65_SIGNATURE_BYTES = 3_309;
/**
 * The DER of an ML-DSA-65 `SubjectPublicKeyInfo` up to the raw public key:
 * the outer SEQUENCE, the AlgorithmIdentifier with OID 2.16.840.1.101.3.4.3.18
 * and no parameters, and the BIT STRING header with zero unused bits. Every
 * ML-DSA-65 SPKI is these 22 bytes followed by the 1,952-byte key, and SPKI
 * DER is a form Electron's main-process `node:crypto` imports the key from.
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

/** Any `AKP` entry: what counts toward a `kid` being published twice. */
const akpEntrySchema = z.object({
  kid: z.string(),
  kty: z.literal("AKP"),
  // Required, not merely honoured: an untagged key is NOT bearer-class, for
  // the same reason the host says so - treating it as one restores the
  // full-set matching the class partition exists to remove.
  traycer_class: z.string(),
});

/**
 * A usable ML-DSA-65 verification key: no private member, `use` only `sig`,
 * `key_ops` only `["verify"]`.
 */
const jwkSchema = akpEntrySchema.extend({
  alg: z.literal(PQ_ALGORITHM),
  pub: z.string(),
  use: z.literal("sig").optional(),
  key_ops: z.tuple([z.literal("verify")]).optional(),
  ext: z.boolean().optional(),
  priv: z.never().optional(),
  d: z.never().optional(),
});

const jwksBodySchema = z.object({ keys: z.array(z.unknown()).min(1) });

const claimsSchema = z.object({
  id: z.string().min(1),
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
});

export function createDesktopBearerVerifier(
  config: DesktopBearerVerifierConfig,
): DesktopBearerVerifier {
  const jwksUrl = new URL(JWKS_PATH, config.authnBaseUrl).toString();
  let keys: ReadonlyMap<string, KeyObject> | null = null;
  let fetchedAtMs = 0;
  let lastAttemptAtMs = Number.NEGATIVE_INFINITY;
  /** Whether the most recent fetch ATTEMPT failed - see {@link resolveKey}. */
  let lastAttemptFailed = false;
  /** Whether the runtime's inability to import the keys was logged. */
  let reportedUnsupportedRuntime = false;

  async function fetchBearerKeys(): Promise<ReadonlyMap<string, KeyObject>> {
    const response = await config.fetchImpl(jwksUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`JWKS fetch returned status ${response.status}`);
    }
    const body = jwksBodySchema.parse(await response.json());
    // A `kid` two bearer-class `AKP` entries share names no one key, so
    // neither is used, whatever else either entry carries.
    const akpKidCounts = new Map<string, number>();
    for (const raw of body.keys) {
      const entry = akpEntrySchema.safeParse(raw);
      if (entry.success && entry.data.traycer_class === BEARER_SIGNING_CLASS) {
        akpKidCounts.set(
          entry.data.kid,
          (akpKidCounts.get(entry.data.kid) ?? 0) + 1,
        );
      }
    }
    const parsed = new Map<string, KeyObject>();
    let importFailures = 0;
    for (const raw of body.keys) {
      const key = jwkSchema.safeParse(raw);
      if (
        !key.success ||
        key.data.traycer_class !== BEARER_SIGNING_CLASS ||
        akpKidCounts.get(key.data.kid) !== 1
      ) {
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
        importFailures += 1;
      }
    }
    if (parsed.size === 0) {
      // Every 1,952-byte string is a well-formed ML-DSA-65 public key, so
      // when each key that reached the import failed it, the cause is this
      // runtime, not authn or the network - and the refusal every sign-in now
      // gets reads like an outage unless something names it. Once: it cannot
      // change for the life of the process.
      if (importFailures > 0 && !reportedUnsupportedRuntime) {
        reportedUnsupportedRuntime = true;
        log.warn(
          "[auth] sign-ins cannot be verified: this app's crypto library cannot load ML-DSA-65 signing keys",
        );
      }
      // No published entry was a usable bearer-class ML-DSA-65 key, so this
      // response verifies nothing. A failed fetch, not an answer: it must not
      // overwrite a good prior set nor become a verdict against every token.
      throw new Error("JWKS carried no bearer-class signing keys");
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
    // The cooldown applies from the FIRST attempt, cache or no cache:
    // otherwise a cold start with authn down costs two fetches per verify,
    // and a renderer looping the IPC is an amplifier onto authn.
    if (nowMs - lastAttemptAtMs < JWKS_REFETCH_COOLDOWN_MS) {
      return;
    }
    lastAttemptAtMs = nowMs;
    try {
      keys = await fetchBearerKeys();
      fetchedAtMs = nowMs;
      lastAttemptFailed = false;
    } catch {
      // Keep serving the stale set: it is public key material, and a network
      // blip must not turn every token into a forgery.
      lastAttemptFailed = true;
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
      const header = parseCanonicalSegment(headerPart);
      const parsedClaims = claimsSchema.safeParse(
        parseCanonicalSegment(payloadPart),
      );
      if (
        !isJsonObject(header) ||
        !parsedClaims.success ||
        decodeCanonicalBase64url(signaturePart) === null
      ) {
        return "malformed-token";
      }
      const claims = parsedClaims.data;
      // No `pq`: refused whatever the RS256 part says; only ML-DSA-65 decides.
      if (!Object.hasOwn(header, "pq") || header.alg !== BEARER_ALGORITHM) {
        return "unsupported-algorithm";
      }
      const pq = readPqMember(header);
      if (pq === null) {
        return "malformed-token";
      }
      const key = await resolveKey(pq.kid);
      if (typeof key === "string") {
        return key;
      }
      let authentic: boolean;
      try {
        authentic = verifySignature(
          null,
          Buffer.from(`${pq.protectedPart}.${payloadPart}`, "ascii"),
          key,
          pq.signature,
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
  const claims = decodeSegment(parts[1], expiryClaimSchema);
  return claims === null ? null : claims.exp * 1_000;
}

/**
 * What identifies a bearer for revocation, read WITHOUT verifying it:
 * `<P>.<payload>.<S>`, the bytes its ML-DSA-65 signature fixes, or `null`
 * when it carries no readable `pq` (so it could never verify). Not the
 * literal token: the outer header and the RS256 segment are signed by nothing
 * the verifier checks, so one bearer verifies under endlessly many spellings
 * of them. These three segments have one spelling each, and ML-DSA signing is
 * randomized, so the key names one minting of one bearer.
 */
export function readBearerRevocationKey(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = parseCanonicalSegment(parts[0]);
  const pq = isJsonObject(header) ? readPqMember(header) : null;
  return pq === null
    ? null
    : `${pq.protectedPart}.${parts[1]}.${pq.signature.toString("base64url")}`;
}

function decodeSegment<T>(segment: string, schema: z.ZodType<T>): T | null {
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(segment, "base64url").toString("utf8"),
    );
    const parsed = schema.safeParse(decoded);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

interface PqMember {
  /** `<P>`, exactly as it appears in the member: the signed bytes start with it. */
  readonly protectedPart: string;
  readonly kid: string;
  readonly signature: Buffer;
}

/**
 * The `pq` member of an outer header that has one, or `null` when the header
 * or the member is not exactly the form authn issues: a non-empty outer `kid`,
 * no `crit`, and `pq` a string `<P>..<S>`, where `<P>` is
 * `{"alg":"ML-DSA-65","kid":"<non-empty>"}` with no other member and `<S>` is
 * a 3,309-byte signature, both canonical base64url.
 */
function readPqMember(
  header: Readonly<Record<string, unknown>>,
): PqMember | null {
  if (
    typeof header.kid !== "string" ||
    header.kid.length === 0 ||
    Object.hasOwn(header, "crit") ||
    typeof header.pq !== "string"
  ) {
    return null;
  }
  const pqParts = header.pq.split(".");
  if (pqParts.length !== 3 || pqParts[1] !== "") {
    return null;
  }
  const [protectedPart, , signaturePart] = pqParts;
  const inner = parseCanonicalSegment(protectedPart);
  const signature = decodeCanonicalBase64url(signaturePart);
  if (
    !isJsonObject(inner) ||
    Object.keys(inner).length !== 2 ||
    inner.alg !== PQ_ALGORITHM ||
    typeof inner.kid !== "string" ||
    inner.kid.length === 0 ||
    signature === null ||
    signature.length !== ML_DSA_65_SIGNATURE_BYTES
  ) {
    return null;
  }
  return { protectedPart, kid: inner.kid, signature };
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The JSON value a canonical base64url segment spells in well-formed UTF-8,
 * or `undefined` when it spells none.
 */
function parseCanonicalSegment(segment: string): unknown {
  const bytes = decodeCanonicalBase64url(segment);
  if (bytes === null) {
    return undefined;
  }
  try {
    const decoded: unknown = JSON.parse(strictUtf8.decode(bytes));
    return decoded;
  } catch {
    return undefined;
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The bytes `encoded` spells when it is non-empty canonical unpadded
 * base64url (RFC 7515 §2), else `null`. `Buffer.from(…, "base64url")` also
 * takes padding, whitespace, the standard alphabet and stray characters, and
 * ignores the tail bits of a partial group, so one byte string has many
 * spellings. Every segment of a compact JWS has exactly one, and the shared
 * module refuses the rest; refusing them here too keeps the two deciding
 * alike and keeps every misspelled token from reaching a key lookup. It does
 * not make a bearer's string unique: the outer header and the RS256 segment
 * are signed by nothing this verifier checks, so a revocation is remembered
 * by {@link readBearerRevocationKey}, not by the literal token.
 */
function decodeCanonicalBase64url(encoded: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  const bytes = Buffer.from(encoded, "base64url");
  return bytes.toString("base64url") === encoded ? bytes : null;
}
