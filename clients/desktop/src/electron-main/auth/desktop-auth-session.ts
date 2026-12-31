import { EventEmitter } from "node:events";
import type {
  DesktopAuthAttempt,
  DesktopAuthProjection,
  DesktopCredentialEnd,
  DesktopAuthSessionSnapshot,
} from "../../ipc-contracts/window-types";
import { bearerFingerprint } from "./bearer-fingerprint";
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

// Allow for clock skew past exp, subject to the retention cap.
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
  private activeAttempt: DesktopAuthAttempt | null = null;
  private established = false;

  /**
   * Track revoked bearer fingerprints through expiry plus clock tolerance,
   * subject to the retention cap. If a pending set still commits while its
   * bearer is revoked, setVerified must leave it unverified.
   *
   * Expire entries by time. A count limit would let arbitrary renderer IPC
   * revocations evict a live bearer's entry. Ignore strings without a
   * readable expiry because they cannot verify and would waste space.
   */
  private readonly revokedBearers = new Map<string, number>();
  /**
   * The bearer each open credential set or local restore carries, by
   * fingerprint and keyed by its generation, until it lands, is dropped or
   * is settled. Only these can still land a removed bearer.
   */
  private readonly carriers = new Map<number, string>();
  /**
   * Sets are fenced by GENERATION, and only a COMMITTED set supersedes.
   *
   * A verified set awaits JWKS before it can store, and IPC across renderers
   * is unordered, so a set begun earlier can complete later - after a sibling
   * window's fresh sign-in was verified and stored, or after a sign-out.
   * A stale commit could restore an obsolete account in other windows
   * and switch the cookie jar to the wrong principal.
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
  // Tokenless display updates and unrelated credential retirements must
  // leave pending verification free to commit.
  private latestTransitionGeneration = 0;
  private nextCredentialVersion = 0;
  private readonly pendingCredentials = new Map<number, number>();
  /**
   * Removed bearers by fingerprint, each with the instant past which it no
   * longer verifies. One is released once that has passed and no open set
   * carries it: a later set cannot verify it, and a later local restore reads
   * a store that no longer holds it.
   */
  private readonly removedBearers = new Map<string, number>();
  private credentialEnd: DesktopCredentialEnd | null = null;

  get(): VerifiedDesktopAuthSessionSnapshot {
    return this.snapshotValue;
  }

  startAttempt(attempt: DesktopAuthAttempt): void {
    this.activeAttempt = attempt;
  }

  endAttempt(attempt: DesktopAuthAttempt): boolean {
    if (
      this.activeAttempt?.attemptId !== attempt.attemptId ||
      this.activeAttempt.ownerWindowId !== attempt.ownerWindowId
    ) {
      return false;
    }
    this.activeAttempt = null;
    return true;
  }

  getProjection(): DesktopAuthProjection {
    return {
      ...this.snapshotValue,
      established: this.established,
      attempt: this.activeAttempt,
      ...(this.credentialEnd === null
        ? {}
        : { credentialEnd: this.credentialEnd }),
    };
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

  beginLocalSet(token: string): number {
    const generation = this.beginSet();
    this.carriers.set(generation, bearerFingerprint(token));
    return generation;
  }

  /** The set begun at `generation` ended; on every path, whether or not it landed. */
  settleSet(generation: number): void {
    if (this.carriers.delete(generation))
      this.releaseRemovedBearers(Date.now());
  }

  /**
   * A credential-bearing set. The version is assigned here, before JWKS, so a
   * retirement of this credential can fence the set while it is still pending.
   * The same token already committed keeps its version.
   */
  beginCredentialSet(snapshot: DesktopAuthSessionSnapshot): number {
    const generation = this.beginSet();
    if (snapshot.token !== null)
      this.carriers.set(generation, bearerFingerprint(snapshot.token));
    const live = this.snapshotValue;
    const sameCommitted =
      live.credentialVersion > 0 &&
      live.profile?.userId === snapshot.profile?.userId &&
      live.token === snapshot.token;
    const credentialVersion = sameCommitted
      ? live.credentialVersion
      : (this.nextCredentialVersion += 1);
    this.pendingCredentials.set(generation, credentialVersion);
    return generation;
  }

  /**
   * Refuse this bearer at the commit boundary, including a set that begins
   * after the removal, for as long as any set could still land it.
   */
  fenceRemovedToken(token: string): void {
    const now = Date.now();
    const expiresAt = readBearerExpiryMs(token);
    const verifiableUntil =
      expiresAt === null
        ? now
        : Math.min(
            expiresAt + REVOCATION_CLOCK_TOLERANCE_MS,
            now + MAX_REVOCATION_RETENTION_MS,
          );
    const fingerprint = bearerFingerprint(token);
    this.removedBearers.set(
      fingerprint,
      Math.max(verifiableUntil, this.removedBearers.get(fingerprint) ?? 0),
    );
    this.releaseRemovedBearers(now);
  }

  private isRemoved(token: string): boolean {
    this.releaseRemovedBearers(Date.now());
    return this.removedBearers.has(bearerFingerprint(token));
  }

  private releaseRemovedBearers(now: number): void {
    const carried = new Set(this.carriers.values());
    for (const [fingerprint, verifiableUntil] of this.removedBearers) {
      // A set that verified it before it expired may still land it.
      if (verifiableUntil <= now && !carried.has(fingerprint))
        this.removedBearers.delete(fingerprint);
    }
  }

  /** Records the exact removal for the next projection and ends that session if held. */
  recordCredentialEnd(end: DesktopCredentialEnd): boolean {
    this.established = true;
    this.credentialEnd = end;
    this.fenceRemovedToken(end.token);
    return (
      end.committedToken !== null &&
      this.endRemovedToken(end.accountId, end.committedToken)
    );
  }

  /** Ends the identified committed credential without fencing other sets. */
  endRemovedToken(accountId: string, token: string): boolean {
    if (
      this.snapshotValue.profile?.userId !== accountId ||
      this.snapshotValue.token !== token
    ) {
      return false;
    }
    this.fenceRemovedToken(token);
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
   * An accepted credential commits synchronously and supersedes older
   * in-flight verifications. Main has not authenticated this snapshot,
   * so it cannot authorize actions on behalf of the account.
   */
  set(snapshot: DesktopAuthSessionSnapshot): void {
    // A snapshot with no bearer is presentation or an unclassified sign-out.
    // It must not replace a verified session and must not advance the fence
    // a pending verification of another account is waiting on.
    if (
      snapshot.token === null ||
      snapshot.profile === null ||
      this.isRemoved(snapshot.token)
    ) {
      return;
    }
    const generation = this.beginCredentialSet(snapshot);
    this.settleSet(generation);
    this.latestTransitionGeneration = generation;
    this.finishCredentialCommit(snapshot, false, generation);
  }

  /**
   * Restores main's file-backed identity for local host selection. A verified
   * session, a signed-in session of the same account or an interactive
   * transition wins over this offline read. So when the file switches to an
   * account that cannot be verified yet, main keeps the verified account and
   * publishes nothing until the new one verifies; with no verified session
   * held, the file's account is restored. The caller reads the stored pair
   * after beginSet; no renderer profile or cloud verification is accepted
   * through this path.
   */
  setLocal(snapshot: DesktopAuthSessionSnapshot, generation: number): boolean {
    const removed = snapshot.token !== null && this.isRemoved(snapshot.token);
    this.settleSet(generation);
    if (
      snapshot.status !== "unverified" ||
      snapshot.token === null ||
      snapshot.profile === null ||
      removed ||
      generation < this.latestCommittedGeneration ||
      this.snapshotValue.status === "signing-in" ||
      (this.snapshotValue.status === "signed-in" &&
        (this.snapshotValue.verified ||
          this.snapshotValue.profile?.userId === snapshot.profile.userId))
    ) {
      return false;
    }
    const prior = this.snapshotValue.profile;
    const samePair =
      this.snapshotValue.token === snapshot.token &&
      prior?.userId === snapshot.profile.userId;
    const priorAvatar = samePair ? prior.provisionalAvatar : undefined;
    const incomingAvatar = snapshot.profile.provisionalAvatar;
    // A terminal verdict outranks cached startup evidence for this bearer.
    const provisionalAvatar =
      priorAvatar === null || incomingAvatar === undefined
        ? priorAvatar
        : incomingAvatar;
    this.finishCredentialCommit(
      {
        ...snapshot,
        credentialVersion: samePair
          ? this.snapshotValue.credentialVersion
          : snapshot.credentialVersion,
        profile:
          provisionalAvatar === undefined
            ? snapshot.profile
            : { ...snapshot.profile, provisionalAvatar },
      },
      false,
      generation,
    );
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
    const token = snapshot.token;
    // Judged while this set is still open: it is what keeps the guard.
    if (token !== null && this.isRemoved(token)) {
      this.discardCredentialSet(generation);
      return false;
    }
    this.settleSet(generation);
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
    const revoked = token !== null && this.isRevoked(token, Date.now());
    this.latestTransitionGeneration = generation;
    this.finishCredentialCommit(snapshot, !revoked, generation);
    return true;
  }

  private finishCredentialCommit(
    snapshot: DesktopAuthSessionSnapshot,
    verified: boolean,
    generation: number,
  ): void {
    const pendingVersion = this.pendingCredentials.get(generation);
    this.pendingCredentials.delete(generation);
    const credentialVersion =
      pendingVersion ??
      (snapshot.credentialVersion > 0
        ? snapshot.credentialVersion
        : (this.nextCredentialVersion += 1));
    this.commit({ ...snapshot, credentialVersion }, verified, generation);
  }

  /** Drops a credential set that verification refused, before it can commit. */
  discardCredentialSet(generation: number): void {
    this.pendingCredentials.delete(generation);
    this.settleSet(generation);
  }

  /**
   * A terminal refresh rejection withdraws verification without signing out.
   * Local restore cannot signal this loss while the bearer is still valid.
   * Renderer IPC is unordered, so demote only the matching token to protect
   * newer sign-ins. The matching session loses its cookie jar principal
   * but keeps its status, so other windows need no sign-out transition.
   * Remember the rejected bearer even when main holds a different token.
   * Pending JWKS verification for a revoked bearer must land unverified.
   */
  revokeVerification(rejectedToken: string): void {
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
    this.revokedBearers.set(bearerFingerprint(rejectedToken), retainUntil);
  }

  private isRevoked(token: string, now: number): boolean {
    this.pruneRevocations(now);
    return this.revokedBearers.has(bearerFingerprint(token));
  }

  private pruneRevocations(now: number): void {
    for (const [fingerprint, retainUntil] of this.revokedBearers) {
      if (retainUntil <= now) this.revokedBearers.delete(fingerprint);
    }
  }

  private commit(
    snapshot: DesktopAuthSessionSnapshot,
    verified: boolean,
    generation: number,
  ): void {
    this.established = true;
    if (snapshot.status !== "signed-out") this.credentialEnd = null;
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
    a.profile?.email === b.profile?.email &&
    (a.profile?.provisionalAvatar === null) ===
      (b.profile?.provisionalAvatar === null) &&
    a.profile?.provisionalAvatar?.userName ===
      b.profile?.provisionalAvatar?.userName &&
    a.profile?.provisionalAvatar?.avatarUrl ===
      b.profile?.provisionalAvatar?.avatarUrl
  );
}
