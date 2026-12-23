import { readHostTokenOrderClaims } from "../../auth/jwt-exp";

/** The facts of a verified host-only token the host orders it by. */
type HostOnlyTokenFacts = {
  readonly tokenVersion: number;
  readonly accessRevision: number | null;
  readonly issuedAtMs: number;
};

/**
 * Version first: higher supersedes, lower never does. At an equal version the later issue time, then a
 * strictly greater `accessRevision`; never by `exp`. A non-superseding token changes nothing.
 */
function tokenSupersedes(
  next: HostOnlyTokenFacts,
  current: HostOnlyTokenFacts,
): boolean {
  if (next.tokenVersion !== current.tokenVersion) {
    return next.tokenVersion > current.tokenVersion;
  }
  if (next.issuedAtMs !== current.issuedAtMs) {
    return next.issuedAtMs > current.issuedAtMs;
  }
  return (
    next.accessRevision !== null &&
    current.accessRevision !== null &&
    next.accessRevision > current.accessRevision
  );
}

function factsOf(token: string): HostOnlyTokenFacts | null {
  const claims = readHostTokenOrderClaims(token);
  if (claims === null) return null;
  return {
    tokenVersion: claims.tokenVersion ?? 0,
    accessRevision: claims.accessRevision,
    issuedAtMs: claims.issuedAtSeconds * 1000,
  };
}

/**
 * Whether a host keeps the host-only token a `credentialUpdate` brings over
 * the one it holds, as staging through `host-v1.5.5-staging.370.gd58debd`
 * decides it: the host's `tokenSupersedes`, above as that tag has it, which
 * never orders by `exp`. Production (`host-v1.5.4`) offers a session opened
 * on a host-only token no `credentialUpdate` at all. A test token with no
 * claims to order by stands for a verified one, and is kept.
 */
export function stagingKeepsUpdate(next: string, held: string): boolean {
  const nextFacts = factsOf(next);
  const heldFacts = factsOf(held);
  return (
    nextFacts === null ||
    heldFacts === null ||
    tokenSupersedes(nextFacts, heldFacts)
  );
}
