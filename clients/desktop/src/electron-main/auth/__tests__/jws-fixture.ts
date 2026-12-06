import { generateKeyPairSync, sign } from "node:crypto";

/**
 * A real ML-DSA-65 signing key plus the JWK authn-v3 would publish for it, so the
 * bearer-verification suites drive the actual crypto rather than a stubbed
 * "is valid" answer. Shared with the auth-IPC arms in `runner-ipc.test.ts`.
 */
export interface BearerSigningKey {
  readonly kid: string;
  /** The published public JWK, tagged with its signing class. */
  readonly publicJwk: Record<string, unknown>;
  sign(payload: Record<string, unknown>): string;
  /** Signs the given encoded segments as they are spelled and joins them. */
  signSegments(headerSegment: string, payloadSegment: string): string;
}

const ML_DSA_65_PUBLIC_KEY_BYTES = 1_952;

export function createSigningKey(
  kid: string,
  signingClass: string,
): BearerSigningKey {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  // The raw key is the tail of the runtime's own SPKI export, so the verifier's
  // fixed SPKI prefix is checked against what the runtime itself encodes.
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pub = spki.subarray(spki.length - ML_DSA_65_PUBLIC_KEY_BYTES);
  const signSegments = (
    headerSegment: string,
    payloadSegment: string,
  ): string => {
    const signingInput = `${headerSegment}.${payloadSegment}`;
    const signature = sign(
      null,
      Buffer.from(signingInput, "utf8"),
      privateKey,
    ).toString("base64url");
    return `${signingInput}.${signature}`;
  };
  return {
    kid,
    publicJwk: {
      kty: "AKP",
      alg: "ML-DSA-65",
      pub: pub.toString("base64url"),
      kid,
      use: "sig",
      traycer_class: signingClass,
    },
    sign: (payload) =>
      signSegments(
        encodeSegment({ alg: "ML-DSA-65", kid }),
        encodeSegment(payload),
      ),
    signSegments,
  };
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

export function encodeSegment(value: Record<string, unknown>): string {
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
