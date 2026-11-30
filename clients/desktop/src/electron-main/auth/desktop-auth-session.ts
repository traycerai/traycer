import { EventEmitter } from "node:events";
import type { DesktopAuthSessionSnapshot } from "../../ipc-contracts/window-types";
import { readBearerExpiryMs } from "./bearer-verifier";

/**
 * What main HOLDS, as opposed to what a renderer sent: the same snapshot plus
 * whether main verified the bearer itself (`auth/bearer-verifier.ts`) rather
 * than taking the renderer's word for it. Only a signed-in session can carry
 * `verified: true`, and the flag is set by the ONE caller that ran the
 * verification - it is not a field a renderer can push.
 *
 * Consumers that speak FOR the account - the jar plane above all - assert it.
 */
export interface VerifiedDesktopAuthSessionSnapshot extends DesktopAuthSessionSnapshot {
  readonly verified: boolean;
}

type DesktopAuthSessionListener = (
  snapshot: VerifiedDesktopAuthSessionSnapshot,
) => void;

/**
 * The bearer verifier's own tolerance on `exp`, so a revocation is remembered
 * for exactly as long as the bearer could still pass verification.
 */
const REVOCATION_CLOCK_TOLERANCE_MS = 60_000;

/**
 * Ceiling on how long any single revocation is remembered, whatever `exp` the
 * token claims. Authn's interactive bearer lives hours (`ACCESS_TOKEN_EXPIRY_IN_
 * HOURS`, default 4), so a real bearer is always well inside this; the ceiling
 * exists for the OTHER input - a renderer can revoke any string, and one that
 * decodes as a JWT with a far-future `exp` would otherwise be remembered
 * forever. The residual is that a compromised renderer can grow the map by one
 * entry per distinct token-shaped string until each ages out; it cannot
 * DISPLACE a real revocation, which is what a count-bounded ring let it do.
 */
const MAX_REVOCATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

export class DesktopAuthSession {
  private readonly events = new EventEmitter();
  private snapshotValue: VerifiedDesktopAuthSessionSnapshot = {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
    verified: false,
  };
  /**
   * Bearers a renderer revoked, each with the instant after which the
   * revocation no longer matters - the bearer's own `exp` (plus the
   * verifier's tolerance), because past it no set for that bearer can verify
   * anyway. `setVerified` consults this, so a verification that lands after
   * its bearer's terminal verdict installs the session UNVERIFIED instead of
   * re-enabling the jar plane on a credential authn already rejected.
   *
   * Bounded by TIME, never by count. The eight-entry ring this replaces
   * evicted the oldest entry on the ninth revoke, and the revoke IPC accepts
   * any string from any renderer - so eight bogus revocations pushed a real
   * bearer's out, and a set for that still-unexpired bearer then verified
   * clean and restored `verified: true` after authn had terminally rejected
   * it. A string that does not decode as a bearer with an `exp` is not
   * retained at all: it could never have verified, so remembering it protects
   * nothing and would only be the growth the ceiling above guards against.
   */
  private readonly revokedBearers = new Map<string, number>();
  /**
   * Sets are fenced by GENERATION, and only a COMMITTED set supersedes.
   *
   * A verified set awaits JWKS before it can store, and IPC across renderers
   * is unordered, so a set begun earlier can complete later - after a sibling
   * window's fresh sign-in was verified and stored, or after a sign-out.
   * Committing it then replaced the newer session with the older one: a stale
   * signed-in snapshot fanned out to every window, and the jar plane's
   * principal moved to an account nobody is signed in to any more.
   *
   * The fence is against sets that COMMITTED, not sets that merely began: a
   * newer set that authn refused, or that is still verifying, installed
   * nothing, and dropping the older valid one behind it would leave main on
   * the previous (or empty) session while telling the older set's sender it
   * was accepted - a sender that then never retries. Restoring a local pair
   * does not supersede verification of that same pair (`setVerified`).
   */
  private nextGeneration = 0;
  private latestCommittedGeneration = 0;
  // Local restoration must not cancel verification already in flight for the
  // same stored pair. Explicit session transitions still fence that promotion.
  // A tokenless snapshot and a retirement of some other credential never move
  // this: either one used to, and a pending verification of B was dropped
  // because A's display write looked newer.
  private latestTransitionGeneration = 0;
  private nextCredentialVersion = 0;
  private committedAccountId: string | null = null;
  private committedCredentialVersion = 0;
  private readonly pendingCredentials = new Map<
    number,
    {
      readonly accountId: string;
      readonly credentialVersion: number;
      readonly token: string;
    }
  >();
  /** Credential versions whose set must not commit, including one still at JWKS. */
  private readonly endedCredentialVersions = new Set<number>();
  /**
   * Per account, the highest `beginSet` generation a retirement has already
   * passed. A local restore of that account begun at or before it must not
   * commit. A different account is not in the map, so a pending B is not
   * dropped, and `latestTransitionGeneration` stays where the last committed
   * transition left it.
   */
  private readonly localRestoreFloor = new Map<string, number>();

  get(): VerifiedDesktopAuthSessionSnapshot {
    return this.snapshotValue;
  }

  /**
   * Marks the start of a deferred set (JWKS verification or a local store
   * read). The returned generation fences its eventual commit against newer
   * committed transitions.
   * Taken BEFORE the verification, not after: the fence is about which
   * intent is newest, and the intent is formed when the renderer sends it.
   */
  beginSet(): number {
    this.nextGeneration += 1;
    return this.nextGeneration;
  }

  /**
   * A credential-bearing set. The version is assigned here, before JWKS, so a
   * retirement of this credential can fence the set while it is still pending.
   * The same token already committed keeps its version.
   */
  beginCredentialSet(snapshot: DesktopAuthSessionSnapshot): number {
    const generation = this.beginSet();
    const accountId = snapshot.profile?.userId ?? "";
    const sameCommitted =
      this.committedCredentialVersion > 0 &&
      this.committedAccountId === accountId &&
      this.snapshotValue.token === snapshot.token;
    const credentialVersion = sameCommitted
      ? this.committedCredentialVersion
      : (this.nextCredentialVersion += 1);
    this.pendingCredentials.set(generation, {
      accountId,
      credentialVersion,
      token: snapshot.token ?? "",
    });
    return generation;
  }

  /**
   * Deletes nothing by itself. Ends the committed session only when
   * `credentialVersion` is the one main still holds for `accountId`. Ending it
   * also fences a set of that account already waiting on JWKS. A set begun
   * after this call still commits, and so does a newer committed version of
   * the same account. A version of `0` names a credential that never
   * committed: it fences a pending set of `accountId` only while main holds
   * no credential. Any other account keeps its pending set.
   *
   * Does not move `latestTransitionGeneration`.
   */
  retireCredential(accountId: string, credentialVersion: number): boolean {
    if (credentialVersion > 0) {
      this.endedCredentialVersions.add(credentialVersion);
    }
    const ends =
      this.committedAccountId === accountId &&
      credentialVersion > 0 &&
      this.committedCredentialVersion === credentialVersion;
    let fencedPending = false;
    for (const pending of this.pendingCredentials.values()) {
      if (pending.accountId !== accountId) continue;
      // Ending the session also drops a set of that account still at JWKS.
      // A set that begins afterwards is not pending yet, so a later sign-in
      // of the same account still commits. Another account's pending set is
      // not in this loop.
      // Ending this version does not fence a different pending version of
      // the same account. A1's removal must leave a fresh A2, committed or
      // still at JWKS, able to commit.
      const fencesPending =
        (credentialVersion === 0 && this.committedCredentialVersion === 0) ||
        (credentialVersion > 0 &&
          pending.credentialVersion === credentialVersion);
      if (fencesPending) {
        this.endedCredentialVersions.add(pending.credentialVersion);
        fencedPending = true;
      }
    }
    // A restore begun before this retirement must not resurrect the account.
    // A newer pending version of the same account is not fenced above, and
    // this floor is not set for it, so that set still commits.
    if (
      ends ||
      fencedPending ||
      (credentialVersion === 0 && this.committedCredentialVersion === 0)
    ) {
      this.localRestoreFloor.set(accountId, this.nextGeneration);
    }
    if (!ends) return false;
    this.committedAccountId = null;
    this.committedCredentialVersion = 0;
    this.commit(
      {
        status: "signed-out",
        token: null,
        profile: null,
        credentialVersion: 0,
      },
      false,
      this.latestCommittedGeneration,
    );
    return true;
  }

  /**
   * Drops one pending set, the one whose bearer is `token`. Does not end the
   * committed session and does not fence any other pending version.
   */
  fencePendingToken(token: string): void {
    for (const pending of this.pendingCredentials.values()) {
      if (pending.token !== token) continue;
      this.endedCredentialVersions.add(pending.credentialVersion);
    }
  }

  /**
   * Ends the committed session when it is `accountId`, whatever bearer it
   * holds, and fences only a pending set of the removed token. A newer
   * committed bearer is the caller's to skip; this method is the removal
   * itself. Does not move `latestTransitionGeneration`.
   */
  endRemovedToken(accountId: string, token: string): boolean {
    this.fencePendingToken(token);
    if (this.snapshotValue.profile?.userId !== accountId) return false;
    this.committedAccountId = null;
    this.committedCredentialVersion = 0;
    this.commit(
      {
        status: "signed-out",
        token: null,
        profile: null,
        credentialVersion: 0,
      },
      false,
      this.latestCommittedGeneration,
    );
    return true;
  }

  /**
   * Adopts a session main has NOT authenticated. Nothing that speaks for the
   * account may rest on one - it is the shape-only trust the jar plane was
   * found resting on - so the stored snapshot says so.
   *
   * Synchronous, so it begins and commits in one step: a verified set still
   * in flight from before it is superseded (a sign-out must not be undone by
   * the sign-in it followed).
   */
  set(snapshot: DesktopAuthSessionSnapshot): void {
    // A snapshot with no bearer is presentation or an unclassified sign-out.
    // It must not replace a verified session and must not advance the fence
    // a pending verification of another account is waiting on.
    if (snapshot.token === null || snapshot.profile === null) return;
    const generation = this.beginCredentialSet(snapshot);
    this.latestTransitionGeneration = generation;
    this.finishCredentialCommit(snapshot, false, generation);
  }

  /**
   * Restores main's file-backed identity for local host selection. A sibling's
   * verified session or an interactive transition wins over this offline read.
   * The caller reads the stored pair after beginSet; no renderer profile or
   * cloud verification is accepted through this path.
   */
  setLocal(snapshot: DesktopAuthSessionSnapshot, generation: number): boolean {
    const accountId = snapshot.profile?.userId ?? "";
    const floor = this.localRestoreFloor.get(accountId) ?? 0;
    if (
      snapshot.status !== "unverified" ||
      snapshot.token === null ||
      snapshot.profile === null ||
      generation <= floor ||
      generation < this.latestCommittedGeneration ||
      this.snapshotValue.status === "signing-in" ||
      (this.snapshotValue.status === "signed-in" &&
        this.snapshotValue.profile?.userId === snapshot.profile?.userId)
    ) {
      return false;
    }
    this.finishCredentialCommit(snapshot, false, generation);
    return true;
  }

  /**
   * Adopts a session whose bearer main verified itself
   * (`auth/bearer-verifier.ts`): the signature, the issuer and audience, the
   * expiry, and the subject against `profile.userId`.
   *
   * `generation` is what `beginSet` returned when this set began. A newer
   * explicit transition supersedes it. A local restore only supersedes a
   * different pair: verification already in flight for the restored pair may
   * still promote it, without replacing a newer sign-in or undoing sign-out.
   */
  setVerified(
    snapshot: DesktopAuthSessionSnapshot,
    generation: number,
  ): boolean {
    const pending = this.pendingCredentials.get(generation);
    if (
      pending !== undefined &&
      this.endedCredentialVersions.has(pending.credentialVersion)
    ) {
      this.pendingCredentials.delete(generation);
      return false;
    }
    const accountId = snapshot.profile?.userId ?? "";
    const floor = this.localRestoreFloor.get(accountId) ?? 0;
    // A pending credential whose version was not ended is a newer session of
    // this account, or another account's set. The floor only stops a restore
    // that never took a version.
    if (pending === undefined && generation <= floor) return false;
    if (generation < this.latestTransitionGeneration) {
      this.pendingCredentials.delete(generation);
      return false;
    }
    if (
      generation < this.latestCommittedGeneration &&
      (snapshot.token !== this.snapshotValue.token ||
        snapshot.profile?.userId !== this.snapshotValue.profile?.userId)
    ) {
      this.pendingCredentials.delete(generation);
      return false;
    }
    // A bearer revoked while its verification was in flight (see
    // `revokedBearers`) lands as the session it is, minus the verification
    // the renderer has already withdrawn for it.
    const revoked =
      snapshot.token !== null && this.isRevoked(snapshot.token, Date.now());
    this.latestTransitionGeneration = generation;
    this.finishCredentialCommit(snapshot, !revoked, generation);
    return true;
  }

  private finishCredentialCommit(
    snapshot: DesktopAuthSessionSnapshot,
    verified: boolean,
    generation: number,
  ): void {
    const pending = this.pendingCredentials.get(generation);
    this.pendingCredentials.delete(generation);
    const credentialVersion =
      pending?.credentialVersion ??
      (snapshot.credentialVersion > 0
        ? snapshot.credentialVersion
        : (this.nextCredentialVersion += 1));
    this.committedAccountId = snapshot.profile?.userId ?? null;
    this.committedCredentialVersion = credentialVersion;
    this.commit({ ...snapshot, credentialVersion }, verified, generation);
  }

  /**
   * Withdraws main's verification of the session it holds, leaving the
   * session itself in place. The renderer calls this on a TERMINAL verdict
   * loss (authn rejected the refresh credential): the bearer it verified may
   * still be inside its expiry, so nothing about the token tells main, and
   * local restoration deliberately preserves an existing signed-in session,
   * so it cannot convey this loss of verification.
   *
   * Everything that speaks for the account reads `verified`, so this is the
   * whole of the teardown: the jar plane's principal reads `null` from the
   * next change, and the status the change fans out is unchanged, so no
   * renderer applies a transition it did not make. A no-op when nothing was
   * verified.
   *
   * FENCED to the bearer the renderer is rejecting. IPC from different
   * renderers is unordered, so a terminal demotion in one window can land
   * after a sibling window's fresh sign-in was verified here; an unfenced
   * revoke would then strip the NEW session's verification and tear the jar
   * plane down for an account the cloud still vouches for. A revoke naming a
   * bearer this session does not hold never touches the held session.
   *
   * Every revoke is RETAINED (`revokedBearers`), the held bearer's included:
   * `authSessionSet` awaits JWKS verification before storing, so a set for
   * the revoked bearer - a sibling window's, or one still in flight for the
   * bearer main already holds - can complete after this revoke, and its
   * `setVerified` must land unverified. A genuinely stale revoke (a bearer a
   * sibling window has already replaced) is retained harmlessly: nothing
   * legitimately re-verifies a rejected bearer.
   */
  /** Drops a credential set that verification refused, before it can commit. */
  discardCredentialSet(generation: number): void {
    this.pendingCredentials.delete(generation);
  }

  revokeVerification(rejectedToken: string): void {
    // Retained whether or not main holds the bearer: another window's
    // `authSessionSet` for this SAME bearer may still be awaiting JWKS, and
    // its `setVerified` landing after this revoke must not restore the
    // verification the renderer has already withdrawn.
    this.retainRevocation(rejectedToken, Date.now());
    if (this.snapshotValue.token !== rejectedToken) return;
    this.commit(this.snapshotValue, false, this.latestCommittedGeneration);
  }

  private retainRevocation(rejectedToken: string, now: number): void {
    this.pruneRevocations(now);
    const expiresAt = readBearerExpiryMs(rejectedToken);
    if (expiresAt === null) return;
    const retainUntil = Math.min(
      expiresAt + REVOCATION_CLOCK_TOLERANCE_MS,
      now + MAX_REVOCATION_RETENTION_MS,
    );
    if (retainUntil <= now) return;
    this.revokedBearers.set(rejectedToken, retainUntil);
  }

  private isRevoked(token: string, now: number): boolean {
    this.pruneRevocations(now);
    return this.revokedBearers.has(token);
  }

  private pruneRevocations(now: number): void {
    for (const [token, retainUntil] of this.revokedBearers) {
      if (retainUntil <= now) this.revokedBearers.delete(token);
    }
  }

  private commit(
    snapshot: DesktopAuthSessionSnapshot,
    verified: boolean,
    generation: number,
  ): void {
    this.latestCommittedGeneration = Math.max(
      this.latestCommittedGeneration,
      generation,
    );
    const base = normalizeDesktopAuthSession(snapshot);
    const normalized: VerifiedDesktopAuthSessionSnapshot = {
      ...base,
      verified: base.status === "signed-in" && verified,
    };
    if (authSessionsEqual(this.snapshotValue, normalized)) {
      return;
    }
    this.snapshotValue = normalized;
    this.events.emit("change", normalized);
  }

  on(event: "change", listener: DesktopAuthSessionListener): void {
    this.events.on(event, listener);
  }

  off(event: "change", listener: DesktopAuthSessionListener): void {
    this.events.off(event, listener);
  }
}

export function normalizeDesktopAuthSession(
  snapshot: DesktopAuthSessionSnapshot,
): DesktopAuthSessionSnapshot {
  const credentialVersion =
    Number.isInteger(snapshot.credentialVersion) &&
    snapshot.credentialVersion > 0
      ? snapshot.credentialVersion
      : 0;
  if (
    (snapshot.status === "signed-in" || snapshot.status === "unverified") &&
    snapshot.token !== null &&
    snapshot.profile !== null
  ) {
    return { ...snapshot, credentialVersion };
  }
  if (snapshot.status === "signing-in") {
    return {
      status: "signing-in",
      token: null,
      profile: null,
      credentialVersion: 0,
    };
  }
  return {
    status: "signed-out",
    token: null,
    profile: null,
    credentialVersion: 0,
  };
}

function authSessionsEqual(
  a: VerifiedDesktopAuthSessionSnapshot,
  b: VerifiedDesktopAuthSessionSnapshot,
): boolean {
  return (
    a.status === b.status &&
    a.token === b.token &&
    a.credentialVersion === b.credentialVersion &&
    a.verified === b.verified &&
    // The canonical id, not just the display fields: two accounts can share
    // an email and a userName, and a switch between them is a change.
    a.profile?.userId === b.profile?.userId &&
    a.profile?.userName === b.profile?.userName &&
    a.profile?.email === b.profile?.email
  );
}
