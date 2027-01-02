/**
 * Reads the `exp` claim from a host access token WITHOUT verifying it.
 *
 * The host is the sole authority on token validity (signature, owner binding,
 * revocation). The client decodes `exp` only to schedule a *proactive* refresh
 * shortly before the token would expire, so a long-open session never carries a
 * dead bearer into a live cloud call. A token that cannot be decoded simply
 * disables proactive scheduling for that token - the reactive refresh-on-401
 * path still covers it - so every failure maps to `null` rather than throwing.
 */

/**
 * Epoch milliseconds at which `token` expires, or `null` when the token is not
 * a decodable JWT or carries no finite numeric `exp` claim. The returned value
 * is in milliseconds (the JWT `exp` claim is seconds since the epoch per
 * RFC 7519; this multiplies into the millisecond clock the schedulers use).
 */
export function readAccessTokenExpiryMs(token: string): number | null {
  const segments = token.split(".");
  if (segments.length < 2) {
    return null;
  }
  const expSeconds = readNumericClaim(decodeJwtSegment(segments[1]), "exp");
  return expSeconds === null ? null : Math.trunc(expSeconds * 1000);
}

/** The claims a host orders two host-only tokens of one person by. */
export interface HostTokenOrderClaims {
  readonly tokenVersion: number | null;
  readonly sharingGeneration: number | null;
  readonly issuedAtSeconds: number;
  readonly accessRevision: number | null;
}

/**
 * `token`'s {@link HostTokenOrderClaims}, read without verifying them:
 * `tokenVersion`, `sharingGeneration`, `iat` and `team.accessRevision`
 * (`null` without a `team`). `null` when `token` is not a decodable JWT with a
 * finite numeric `iat`; any other claim missing or not a finite number reads
 * as `null`.
 */
export function readHostTokenOrderClaims(
  token: string,
): HostTokenOrderClaims | null {
  const segments = token.split(".");
  if (segments.length < 2) {
    return null;
  }
  const payload = decodeJwtSegment(segments[1]);
  const issuedAtSeconds = readNumericClaim(payload, "iat");
  if (issuedAtSeconds === null) {
    return null;
  }
  const team: unknown =
    typeof payload === "object" && payload !== null
      ? Reflect.get(payload, "team")
      : null;
  return {
    tokenVersion: readNumericClaim(payload, "tokenVersion"),
    sharingGeneration: readNumericClaim(payload, "sharingGeneration"),
    issuedAtSeconds,
    accessRevision: readNumericClaim(team, "accessRevision"),
  };
}

/**
 * The session family `token` belongs to (its `familyId` claim, read without
 * verifying it), or `null` when it is not a decodable JWT with a non-empty
 * string `familyId`. Used only to tell one login from another on this device;
 * authn verifies the bearer itself.
 */
export function readAccessTokenFamilyId(token: string): string | null {
  return readStringClaim(token, "familyId");
}

/**
 * The person `token` acts as (its `id` claim, read without verifying it), or
 * `null` when it is not a decodable JWT with a non-empty string `id`.
 */
export function readAccessTokenUserId(token: string): string | null {
  return readStringClaim(token, "id");
}

/** Compare sign-in identity across credential refreshes. */
export function sameSignInSession(
  expected: string | null,
  actual: string | null,
): boolean {
  if (expected === actual) return true;
  if (expected === null || actual === null) return false;
  const familyId = readAccessTokenFamilyId(expected);
  return familyId !== null && familyId === readAccessTokenFamilyId(actual);
}

/**
 * Whether the host-only `token` was issued for a computer a team owned (its
 * `team` claim, read without verifying it). `false` for one that is not a
 * decodable JWT.
 */
export function hostTokenNamesTeam(token: string): boolean {
  const segments = token.split(".");
  if (segments.length < 2) {
    return false;
  }
  const payload = decodeJwtSegment(segments[1]);
  return (
    typeof payload === "object" &&
    payload !== null &&
    "team" in payload &&
    payload.team !== null
  );
}

/**
 * Decodes one base64url JWT segment into its parsed JSON value, or `null` if
 * the segment is not valid base64url-encoded JSON.
 */
function decodeJwtSegment(segment: string): unknown {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  let json: string;
  try {
    json = atob(padded);
  } catch {
    return null;
  }
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** A non-empty string claim of `token`, or `null` for anything else. */
function readStringClaim(token: string, claim: string): string | null {
  const segments = token.split(".");
  if (segments.length < 2) {
    return null;
  }
  const payload = decodeJwtSegment(segments[1]);
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const read: unknown = Reflect.get(payload, claim);
  return typeof read === "string" && read.length > 0 ? read : null;
}

function readNumericClaim(value: unknown, claim: string): number | null {
  if (typeof value !== "object" || value === null || !(claim in value)) {
    return null;
  }
  const read: unknown = Reflect.get(value, claim);
  return typeof read === "number" && Number.isFinite(read) ? read : null;
}
