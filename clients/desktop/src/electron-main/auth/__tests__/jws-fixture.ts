import {
  generateKeyPairSync,
  sign as signBytes,
  type KeyObject,
} from "node:crypto";

/** The 22-byte SPKI prefix that precedes a raw ML-DSA-65 public key. */
const SPKI_PREFIX_LENGTH = 22;

/** The kid of the RSA key that makes every token's outer RS256 signature. */
const RSA_KID = "rsa-kid";

const rsaKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });

/**
 * The RSA public JWK authn-v3 would publish beside the ML-DSA entries, so a
 * test can prove a token is refused although its RS256 part is valid.
 */
export function rsaPublicJwk(signingClass: string): Record<string, unknown> {
  return {
    ...rsaKeys.publicKey.export({ format: "jwk" }),
    kid: RSA_KID,
    alg: "RS256",
    use: "sig",
    traycer_class: signingClass,
  };
}

/** The separate pieces a side-by-side token is joined from. */
export interface TokenSegments {
  readonly payload: string;
  readonly pqHeader: string;
  readonly pqSignature: string;
}

/**
 * A real ML-DSA-65 signing key plus the AKP JWK authn-v3 would publish for it,
 * so the bearer-verification suites drive the actual crypto rather than a
 * stubbed "is valid" answer. Shared with the auth-IPC arms in
 * `runner-ipc.test.ts`.
 */
export interface BearerSigningKey {
  readonly kid: string;
  /** The raw public key, canonical unpadded base64url. */
  readonly pub: string;
  /** The published public JWK, tagged with its signing class. */
  readonly publicJwk: Record<string, unknown>;
  /** The segments of a side-by-side token over `payload`. */
  signSegments(payload: Record<string, unknown>): TokenSegments;
  sign(payload: Record<string, unknown>): string;
}

export function createSigningKey(
  kid: string,
  signingClass: string,
): BearerSigningKey {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const pub = rawPublicKey(publicKey);
  const signSegments = (payload: Record<string, unknown>): TokenSegments => {
    const payloadSegment = encodeSegment(payload);
    const pqHeader = encodeSegment({ alg: "ML-DSA-65", kid });
    const signature = signBytes(
      null,
      Buffer.from(`${pqHeader}.${payloadSegment}`, "ascii"),
      privateKey,
    );
    return {
      payload: payloadSegment,
      pqHeader,
      pqSignature: signature.toString("base64url"),
    };
  };
  return {
    kid,
    pub,
    publicJwk: {
      kty: "AKP",
      alg: "ML-DSA-65",
      pub,
      kid,
      use: "sig",
      traycer_class: signingClass,
    },
    signSegments,
    sign: (payload) => joinToken(signSegments(payload), {}),
  };
}

/**
 * Joins segments into a compact token whose outer RS256 signature is a real
 * one over `<outer header>.<payload>`. `outer` members override the default
 * outer header; a member set to `undefined` is left out. The signature is made
 * after the override, so a changed header is always re-signed.
 */
export function joinToken(
  segments: TokenSegments,
  outer: Record<string, unknown>,
): string {
  const header = encodeSegment({
    alg: "RS256",
    typ: "JWT",
    kid: RSA_KID,
    pq: `${segments.pqHeader}..${segments.pqSignature}`,
    ...outer,
  });
  const signature = signBytes(
    "RSA-SHA256",
    Buffer.from(`${header}.${segments.payload}`, "ascii"),
    rsaKeys.privateKey,
  );
  return `${header}.${segments.payload}.${signature.toString("base64url")}`;
}

/** The claim set authn-v3 mints on an interactive user bearer. */
export function userBearerClaims(
  userId: string,
  expiresAtMs: number,
): Record<string, unknown> {
  return {
    id: userId,
    tokenVersion: 1,
    iss: "traycer-auth",
    aud: "traycer",
    typ: "bearer",
    exp: Math.floor(expiresAtMs / 1_000),
  };
}

export function encodeSegment(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** A `fetch` double that answers one JWKS body and counts the calls. */
export function jwksResponse(
  keys: readonly Record<string, unknown>[],
): Response {
  return new Response(JSON.stringify({ keys }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function rawPublicKey(key: KeyObject): string {
  return key
    .export({ format: "der", type: "spki" })
    .subarray(SPKI_PREFIX_LENGTH)
    .toString("base64url");
}
