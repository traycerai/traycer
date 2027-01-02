import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { drawHostMintOrder } from "./host-mint-order";
import {
  readAccessTokenExpiryMs,
  readAccessTokenFamilyId,
  readHostTokenOrderClaims,
  type HostTokenOrderClaims,
} from "./jwt-exp";
import {
  hostTokenSessionKey,
  isUsableHostToken,
  type HostToken,
  type HostTokenChange,
  type HostTokenTable,
} from "./host-token-store";

// `not-a-member` is the only answer that says the computer is a team's.
export type HostTokenMintOutcome =
  | { readonly kind: "ok"; readonly token: HostToken }
  /** 403 `team_membership_required`: a live team computer, and not a member. */
  | { readonly kind: "not-a-member" }
  /** A bare 404: another person's computer, an unknown, deregistered or revoked one. */
  | { readonly kind: "not-admitted" }
  /** 402 `sandbox_frozen`. */
  | { readonly kind: "sandbox-frozen" }
  /** authn refused the sign-in token itself (401): the sign-in recovers, not the host. */
  | { readonly kind: "sign-in-rejected" }
  /** A transport failure or a 5xx: authn could not be reached. */
  | { readonly kind: "unavailable"; readonly detail: string }
  | { readonly kind: "no-sign-in" }
  | { readonly kind: "superseded" }
  /**
   * The host process the ask was for was replaced before its mint could
   * start, and no token is held: no mint started. Nothing to show the
   * person; the caller asks again for the process observed now.
   */
  | { readonly kind: "process-replaced" };

/**
 * The host process an ask is for: its host id and the observer's identity for
 * that process (`null` until one is observed). A `HostInstance` is one; across
 * the desktop bridge it is the value the window read when it asked.
 */
export interface HostMintOwner {
  readonly hostId: string;
  readonly observed: string | null;
}

/** Only values for comparison. The receiving process supplies its own admission. */
export interface RemoteTokenBinding {
  readonly registry: string;
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly owner: HostOwnerPrincipal | null;
  readonly registrationRevision?: string;
}

type SessionCheck = (() => boolean) & {
  readonly remote?: RemoteTokenBinding | undefined;
  /** In-process only. Identifies the document taking the invoke reply. */
  readonly origin?: object | undefined;
};

/**
 * What an `obtain` is asked with: the signal that cancels its mint, and the
 * host process it is for (`null`: none). An owned ask also says which process
 * its caller observes for the host id NOW: a mint for an observed process is
 * written only while that is still the one observed, read in the same step as
 * the write.
 */
export type HostTokenAsk = {
  /** Rechecked separately for each session sharing the request. */
  readonly sessionCurrent?: SessionCheck | undefined;
} & (
  | { readonly signal: AbortSignal | null; readonly owner: null }
  | {
      readonly signal: AbortSignal | null;
      readonly owner: HostMintOwner;
      readonly observedNow: () => string | null;
    }
);

/** How a pair's `obtain` can end without a token. */
export type HostTokenMintFailure = Exclude<
  HostTokenMintOutcome,
  { readonly kind: "ok" }
>["kind"];

/**
 * How each host instance's asks for a person ended. Each ask takes its place
 * in the order as it starts, before any wait; a result is recorded only if no
 * ask that started later has already recorded one in the same era, so a late
 * refusal never replaces a newer success. Keyed by the instance itself: a
 * replaced process starts with no record. Process memory only.
 *
 * Each result belongs to the sign-in its mint was sent with (`signIn`: its
 * key, {@link hostSignInKey}): it is read only for that same key, never for
 * an unknown one (`null`), and a result for another sign-in replaces it
 * whatever its place in the order.
 */
export interface HostMintRecords {
  readonly start: () => number;
  readonly record: (
    owner: HostMintOwner,
    userId: string,
    era: number,
    signIn: string | null,
    started: number,
    kind: HostTokenMintOutcome["kind"],
  ) => void;
  readonly lastFailureOf: (
    owner: HostMintOwner,
    userId: string,
    era: number,
    isCurrent: (signIn: string) => boolean,
  ) => HostTokenMintFailure | null;
}

// A sign-in is identified by itself: a SHA-256 digest of the whole token
// (lowercase hex), computed in memory. Two sign-ins never share it, whatever
// claims they share.
function tokenDigest(token: string): string {
  return bytesToHex(sha256(utf8ToBytes(token)));
}

/**
 * A sign-in's key ({@link tokenDigest}): what a mint's flight, its refresh
 * mark and the record of how it ended are kept under; `null` with no sign-in,
 * which matches nothing. Never logged, written to disk or sent off the
 * machine; only this crosses to a window, never the sign-in itself.
 */
export function hostSignInKey(signInToken: string | null): string | null {
  return signInToken === null ? null : tokenDigest(signInToken);
}

// Persistence can finish after a registering caller has lost its authority.
// Only a caller whose writer check carries this second one is asked again.
export type PublicationGuardedWrite = SessionCheck & {
  readonly mayPublish: () => boolean;
};

function isPublicationGuarded(
  mayWrite: () => boolean,
): mayWrite is PublicationGuardedWrite {
  return "mayPublish" in mayWrite;
}

// A token write: the era it began in, the writer's own check, and the token
// the writer asked to replace (`null`: none). All three, and the order, are
// read in the same step as the write.
interface TableWrite {
  readonly era: number;
  readonly mayWrite: () => boolean;
  readonly replaces: string | null;
  readonly keepLive: boolean;
  readonly signal?: AbortSignal;
}

// How a write ended: kept (`written`: false when the identical token was
// already held, so nothing was written or announced again; `above`: it
// supersedes the token it replaced, or none was held); dropped because the
// era moved, or because the writer's own check failed; or declined because
// the token held for the pair stays (`held`, see {@link hostTokenWrite}).
type TableWriteResult =
  | {
      readonly kind: "kept";
      readonly written: boolean;
      readonly above: boolean;
    }
  | { readonly kind: "era-moved" }
  | { readonly kind: "not-wanted" }
  | { readonly kind: "older"; readonly held: HostToken };

/**
 * The claim at which a token is ordered above the one held, or `null` when it
 * is not, in the order a host keeps a person's host-only tokens by:
 * `tokenVersion`; then `sharingGeneration`, since a fresh open is admitted
 * only at the host's own generation, which only rises; then `iat`; then
 * `team.accessRevision`. The higher wins at the first claim both carry and
 * differ on. No released host orders by `exp`, so two that differ only in
 * when they end tie, and a tie keeps the held one.
 */
function orderedAboveAt(
  next: HostTokenOrderClaims,
  current: HostTokenOrderClaims,
): keyof HostTokenOrderClaims | null {
  for (const claim of [
    "tokenVersion",
    "sharingGeneration",
    "issuedAtSeconds",
    "accessRevision",
  ] as const) {
    const ours = next[claim];
    const theirs = current[claim];
    if (ours !== null && theirs !== null && ours !== theirs)
      return ours > theirs ? claim : null;
  }
  return null;
}

/**
 * How a write of `writing` stands against `held`, the write being asked to
 * replace `replaces` (`null`: none). `"supersedes"` when it is ordered above
 * it ({@link orderedAboveAt}), or when either has no readable `iat`;
 * `"named"` when it is not, but the ask named `held`, refused or unusable;
 * `null` when the held one stays. Never a token bought with a sign-in that
 * ends earlier than the one `held` was bought with, from before a rotation:
 * one ordered above only by a later issue second, with no higher access
 * revision, that ends earlier. One sign-in buys no earlier end for a later
 * issue, and a recovery's own sign-in, or a newer one, never does either.
 * Read from the two tokens alone (unverified), so every process sharing the
 * file, and every window, decides alike.
 */
export function hostTokenWrite(
  writing: HostToken,
  held: HostToken,
  replaces: string | null,
): "supersedes" | "named" | null {
  const next = readHostTokenOrderClaims(writing.token);
  const current = readHostTokenOrderClaims(held.token);
  if (next === null || current === null) return "supersedes";
  const above = orderedAboveAt(next, current);
  if (above === "issuedAtSeconds") {
    if (
      next.accessRevision !== null &&
      current.accessRevision !== null &&
      next.accessRevision > current.accessRevision
    )
      return "supersedes";
    const writingEnd = readAccessTokenExpiryMs(writing.token);
    const heldEnd = readAccessTokenExpiryMs(held.token);
    if (writingEnd !== null && heldEnd !== null && writingEnd < heldEnd)
      return null;
  }
  if (above !== null) return "supersedes";
  return held.token === replaces ? "named" : null;
}

/**
 * A paired OPEN may use its own grant even when another window won a table
 * write. A newer owner rules it out. So does a longer renewal that the host
 * could not apply after this OPEN, including a tie in the host's order.
 */
export function hostTokenOpenConflict(
  opening: HostToken,
  held: HostToken | null,
): "obsolete" | "shorter" | null {
  if (held === null || held.token === opening.token) return null;
  const next = readHostTokenOrderClaims(opening.token);
  const current = readHostTokenOrderClaims(held.token);
  if (next === null || current === null) return null;
  const heldAbove = orderedAboveAt(current, next);
  if (heldAbove === "tokenVersion" || heldAbove === "sharingGeneration")
    return "obsolete";
  if (heldAbove !== null) return null;
  if (hostTokenWrite(opening, held, null) !== null) return null;
  const openingEnd = readAccessTokenExpiryMs(opening.token);
  const heldEnd = readAccessTokenExpiryMs(held.token);
  return openingEnd !== null && heldEnd !== null && openingEnd < heldEnd
    ? "shorter"
    : null;
}

/**
 * Authn issues `iat` in whole seconds: a request sent this long after an
 * answer is issued in a later second than it, whatever either clock reads.
 */
const ISSUE_SECOND_MS = 1_000;

/**
 * Whether a mint with the sign-in ending at `signInEndsAt` (`null`: unknown)
 * can buy a token outliving `held` by `byMs`. Authn caps a host-only token at
 * the sign-in's end, so one ending with it is outlived only by the next
 * sign-in. Both ends are authn's `exp` claims, so neither clock's skew moves
 * the answer; a held token with no readable `exp` is read by its end as
 * received.
 */
export function signInOutlivesHostToken(
  signInEndsAt: number | null,
  held: HostToken,
  byMs: number,
): boolean {
  if (signInEndsAt === null) return true;
  const heldEnd = readAccessTokenExpiryMs(held.token) ?? held.expiresAtMs;
  return signInEndsAt - heldEnd >= byMs;
}

// An observed process's own flight key: the pair's flight key and that process.
function ownerKey(flightKey: string, observed: string): string {
  return `${flightKey}\u0000${observed}`;
}

// Whose ask starts or joins a mint: none (a renewal), an owner not yet
// observed, or an observed process, with its caller's read of the process
// observed now.
type MintAsker =
  | { readonly kind: "none" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "known";
      readonly observed: string;
      readonly observedNow: () => string | null;
    };

const NO_ASKER: MintAsker = { kind: "none" };

// Read once, as the ask starts.
function askerOf(ask: HostTokenAsk): MintAsker {
  if (ask.owner === null) return NO_ASKER;
  const observed = ask.owner.observed;
  return observed === null
    ? { kind: "unknown" }
    : { kind: "known", observed, observedNow: ask.observedNow };
}

// A mint's write check: a renewal, and an owner not yet observed, are no
// attempt for a known host process, so era and order are their only checks.
function mayWriteFor(asker: MintAsker): () => boolean {
  if (asker.kind !== "known") return () => true;
  return () => asker.observedNow() === asker.observed;
}

const SUPERSEDED_MINT: IdentifiedMintOutcome = {
  outcome: { kind: "superseded" },
  signIn: null,
  order: null,
  purchase: null,
};

// An ask's answer, and the order of the request behind it (`null`: none was
// sent), which the source compares with the pair's kept writes.
interface MintAnswer {
  readonly identified: IdentifiedMintOutcome;
  readonly order: number | null;
}

// A mint as asked: the key of the sign-in it was sent with (`null`: none
// sent), and its answer.
interface MintSent {
  readonly sentWith: string | null;
  readonly outcome: Promise<MintAnswer>;
}

// What a mint is asked with, beyond the pair and era: `owner` is whom a
// purchase is evidence for (`null`: a renewal or an ask with no owner).
interface MintAsk {
  readonly signal: AbortSignal | null;
  readonly asker: MintAsker;
  readonly sessionCurrent: HostTokenAsk["sessionCurrent"];
  readonly owner: HostMintOwner | null;
  readonly replaces: string | null;
}

export function createHostMintRecords(): HostMintRecords {
  let order = 0;
  const records = new WeakMap<
    HostMintOwner,
    Map<
      string,
      {
        readonly era: number;
        readonly signIn: string | null;
        readonly started: number;
        readonly failure: HostTokenMintFailure | null;
      }
    >
  >();
  return {
    start: () => ++order,
    record: (owner, userId, era, signIn, started, kind) => {
      let byUser = records.get(owner);
      if (byUser === undefined) {
        byUser = new Map();
        records.set(owner, byUser);
      }
      const recorded = byUser.get(userId);
      if (
        recorded !== undefined &&
        recorded.era === era &&
        recorded.signIn === signIn &&
        recorded.started > started
      )
        return;
      byUser.set(userId, {
        era,
        signIn,
        started,
        failure: kind === "ok" ? null : kind,
      });
    },
    lastFailureOf: (owner, userId, era, isCurrent) => {
      const recorded = records.get(owner)?.get(userId);
      // Checking the current sign-in can cross a process boundary. Only a
      // recorded failure in this era could depend on that answer.
      return recorded !== undefined &&
        recorded.failure !== null &&
        recorded.era === era &&
        recorded.signIn !== null &&
        isCurrent(recorded.signIn)
        ? recorded.failure
        : null;
    },
  };
}

// `delayed`: hosts whose mint could not reach authn; each keeps the token it holds.
export type HostTokenRenewal =
  | { readonly kind: "renewed"; readonly delayed: readonly string[] }
  | { readonly kind: "already-current" }
  | { readonly kind: "no-sign-in" }
  | { readonly kind: "superseded" };

/**
 * A mint dependency's answer when it draws the request order itself: `order`
 * is drawn as the actual authn request is sent (a joiner of a request gets
 * that request's; `null` when none was sent). A dependency that answers a
 * bare outcome sent the request for this call: the source draws its order as
 * it sends. Both draw from the one process clock ({@link drawHostMintOrder}),
 * so every order in a process is on the same scale.
 */
export interface OrderedMintAnswer {
  readonly outcome: HostTokenMintOutcome;
  readonly order: number | null;
}

export type HostTokenMint = (
  hostId: string,
  signInToken: string,
  signal: AbortSignal | null,
) => Promise<HostTokenMintOutcome | OrderedMintAnswer>;

export type VerifiedSignIn = (userId: string) => string | null;

interface HostTokenSessionWrite {
  readonly table: HostTokenTable;
  /** null when cancellation skipped the stored-login comparison. */
  readonly current: boolean | null;
}

export interface HostTokenPersistence {
  load(): Promise<HostTokenTable>;
  /** Applies `change` to the latest persisted table and returns the result, atomically. */
  update(
    change: (table: HostTokenTable) => HostTokenTable,
  ): Promise<HostTokenTable>;
  readonly updateWithSignal?: (
    change: (table: HostTokenTable) => HostTokenTable,
    signal: AbortSignal,
  ) => Promise<HostTokenTable>;
  readonly writeSessionWithSignal?: (
    userId: string,
    familyId: string,
    change: (table: HostTokenTable) => HostTokenTable,
    signal: AbortSignal,
  ) => Promise<HostTokenSessionWrite>;
  readonly writeSession?: (
    userId: string,
    familyId: string,
    change: (table: HostTokenTable) => HostTokenTable,
  ) => Promise<HostTokenSessionWrite>;
}

export interface HostTokenSource {
  /** Only a token stored in the person's current era is returned. */
  current(userId: string, hostId: string): HostToken | null;
  /**
   * The stored tokens are read: until then `current` knows none of them, and
   * none is known to be missing. A local read, never the cloud.
   */
  loaded(): boolean;
  /** Settles once {@link loaded}; never rejects. */
  whenLoaded(): Promise<void>;
  /** Every token {@link current} returns for the person, by host id. */
  heldFor(userId: string): ReadonlyMap<string, HostToken>;
  /**
   * Concurrent asks for one pair share a mint only within one owner: an ask
   * for an observed process joins that process's mint, an ask for an owner
   * not yet observed joins another such ask's, and either joins a running
   * renewal; neither joins the other's. An ask with no owner joins the pair's
   * latest mint and records nothing.
   */
  obtain(
    userId: string,
    hostId: string,
    fresh: boolean,
    ask: HostTokenAsk,
  ): Promise<HostTokenMintOutcome>;
  /**
   * How `owner`'s last {@link obtain} for the person ended without a token
   * (see {@link HostMintRecords}): `null` until one failed, and again once one
   * started later succeeds, the person's era moves, or the sign-in they hold
   * is no longer the one that mint was sent with.
   */
  lastFailureOf(
    userId: string,
    owner: HostMintOwner,
  ): HostTokenMintFailure | null;
  /** One refresh buys at most one token per host, however many windows ask. */
  renew(userId: string, hostIds: readonly string[]): Promise<HostTokenRenewal>;
  /**
   * Whether the token was kept. Dropped if the person signed out or was
   * replaced since `era`, if the token held for the pair stays
   * ({@link hostTokenWrite}), or
   * if `stillWanted` is false when the token would be written: it is read in
   * the same step as the write.
   */
  adopt(
    userId: string,
    hostId: string,
    token: HostToken,
    era: number,
    stillWanted: SessionCheck,
  ): Promise<boolean>;
  readonly adoptWithSignal?: (
    userId: string,
    hostId: string,
    token: HostToken,
    era: number,
    stillWanted: () => boolean,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** Retires the sign-in this source holds for the account. */
  forgetUser(userId: string): Promise<void>;
  readonly forgetSession?: (
    userId: string,
    familyId: string | null,
  ) => Promise<void>;
  /** The disk-backed source owns session retirement. */
  readonly sessionScoped?: boolean;
  /** Work begun in an earlier era is dropped; a value `isIssuedHostTokenEra` refuses starts nothing. */
  era(userId: string): number;
  /**
   * The key ({@link hostSignInKey}) of the sign-in a mint for the person
   * would be sent with now: {@link lastFailureOf} answers only for it.
   */
  signInKey(userId: string): string | null;
  /**
   * When the sign-in a mint for the person would be sent with now ends
   * (wall-clock ms, its `exp`), or `null` with no sign-in or none readable:
   * authn caps every host-only token it buys at that end.
   */
  signInEndsAt(userId: string): number | null;
  bindSignIn(signIn: VerifiedSignIn): void;
  /**
   * Brings this process's sign-in up to date with the store it is kept in:
   * awaited before a refused mint is compared with the sign-in held and
   * recorded, so a refusal of a sign-in another process has since replaced
   * is dropped. Bound where the process reads the shared file itself and
   * judges a sign-in from its records (the command line). Unbound (`null`)
   * where the process mints only with a sign-in it is handed: desktop main
   * mints with the verified session its windows push, which they re-read
   * from the shared file when it changes, so a record there names the
   * sign-in main still holds and moves with it. A reader of the record never
   * needs it: a record is written only for the sign-in held after it.
   */
  bindSignInSync(sync: (() => Promise<void>) | null): void;
  subscribe(listener: (change: HostTokenChange) => void): () => void;
}

/**
 * The source KEPT this asker's own write (`written`) of the token that
 * request `order` bought on `signIn`, for `owner`, whose process check still
 * held at the answer. The first write of a token's bytes is the one written,
 * so one request's askers publish it once, starter or joiner, with the
 * request's order. A cache hit, a token read from the file, an unkept write
 * and a retired process's answer are none.
 */
export interface MintPurchase {
  readonly owner: HostMintOwner;
  readonly signIn: string;
  readonly order: number;
}

/**
 * A mint's outcome and what it stands for, by sign-in key ({@link
 * hostSignInKey}). `signIn`: for `sign-in-rejected`, the sign-in the refused
 * request was sent with; for `ok`, the sign-in the token handed back was
 * minted with (`null` when this source did not mint it); `null` for every
 * other kind. `order`: the answered request's order, on `sign-in-rejected`
 * and the host-specific failures (`not-a-member`, `not-admitted`,
 * `sandbox-frozen`) only. `purchase`: see {@link MintPurchase}. All of it
 * travels beside the outcome, never on it, so nothing that receives an
 * outcome (a listener, a log, an error, the desktop bridge) receives any of
 * it.
 */
export interface IdentifiedMintOutcome {
  readonly outcome: HostTokenMintOutcome;
  readonly signIn: string | null;
  readonly order: number | null;
  readonly purchase: MintPurchase | null;
}

/** The shared source, with the one read that carries a mint's sign-in. */
export interface IdentifyingHostTokenSource extends HostTokenSource {
  forgetSession(userId: string, familyId: string | null): Promise<void>;
  /** {@link HostTokenSource.obtain}, with the sign-in its outcome stands for. */
  obtainIdentified(
    userId: string,
    hostId: string,
    fresh: boolean,
    ask: HostTokenAsk,
  ): Promise<IdentifiedMintOutcome>;
}

export function isIssuedHostTokenEra(era: number): boolean {
  return Number.isSafeInteger(era) && era >= 0;
}

// Per host process, then pair, the highest order of that process's own
// purchase, shared by every source in this process: a failure that process
// was answered for an earlier request is outlived by it. Orders come from the
// one process clock, so every request sent after a sign-out orders above
// every purchase made before it, and a request sent before a sign-out cannot
// purchase after it (its write is refused as `era-moved`).
const purchasedOrder = new WeakMap<HostMintOwner, Map<string, number>>();
const outlivedBy = (owner: HostMintOwner, key: string): number | null =>
  purchasedOrder.get(owner)?.get(key) ?? null;
// The failures authn answered for this host: each carries its request's order.
const carriesOrder = (kind: HostTokenMintOutcome["kind"]): boolean =>
  kind === "not-a-member" ||
  kind === "not-admitted" ||
  kind === "sandbox-frozen";

export function createHostTokenSource(deps: {
  readonly persistence: HostTokenPersistence;
  readonly mint: HostTokenMint;
  readonly signIn: VerifiedSignIn | null;
  readonly now: () => number;
  /** Retire a live lease when a locked write finds a different file session. */
  readonly retireSignIn?: () => void;
}): IdentifyingHostTokenSource {
  let signIn = deps.signIn;
  let syncSignIn: (() => Promise<void>) | null = null;
  // A sync that fails leaves the sign-in as this process holds it: the
  // compare after it reads that.
  const signInUpToDate = async (): Promise<void> => {
    const sync = syncSignIn;
    if (sync === null) return;
    try {
      await sync();
    } catch {
      return;
    }
  };
  let table: HostTokenTable = new Map();
  let isLoaded = false;
  // A table that could not be read is as loaded as an empty one: nothing more
  // will come of waiting.
  const loaded = deps.persistence.load().then(
    (persisted) => {
      table = persisted;
      isLoaded = true;
    },
    () => {
      isLoaded = true;
    },
  );
  const listeners = new Set<(change: HostTokenChange) => void>();
  // Per flight key: every mint still running, in start order, of which an ask
  // with no owner joins the newest; the mint an ask with no owner started (a
  // renewal), which every ask joins; the mint an owner not yet observed
  // started, which only such owners join; and each observed process's own,
  // under `ownerKey`. An observed owner never joins a mint started for an
  // owner not yet observed, nor the reverse.
  const runningFlights = new Map<string, Promise<OrderedMintAnswer>[]>();
  const newestRunning = (
    flightKey: string,
  ): Promise<OrderedMintAnswer> | undefined => {
    const running = runningFlights.get(flightKey);
    return running?.[running.length - 1];
  };
  const renewFlights = new Map<string, Promise<OrderedMintAnswer>>();
  const unknownFlights = new Map<string, Promise<OrderedMintAnswer>>();
  const observedFlights = new Map<string, Promise<OrderedMintAnswer>>();
  // Each pair's minting sign-in (its key, never the token), so a refresh mints
  // once per host; and the sign-in the pair's latest mint was sent with, so a
  // late flight sent with an earlier one never moves it back. Process memory
  // only: a restart mints once more at most.
  const mintedWith = new Map<string, string>();
  const sentLatest = new Map<string, string>();
  // Per pair, the token this source last wrote from a mint and the sign-in
  // that mint was sent with: who a token handed back stands for. A token it
  // did not mint (read at start, adopted) stands for no known sign-in.
  const mintedToken = new Map<
    string,
    { readonly token: string; readonly signIn: string; readonly era: number }
  >();
  const mintedBy = (
    userId: string,
    hostId: string,
    token: HostToken,
  ): string | null => {
    const entry = mintedToken.get(keyOf(userId, hostId));
    return entry !== undefined &&
      entry.era === eraOf(userId) &&
      entry.token === token.token
      ? entry.signIn
      : null;
  };
  const records = createHostMintRecords();
  const writeSession = deps.persistence.writeSession;
  const familyOf = (userId: string): string | null => {
    if (writeSession === undefined) return null;
    const bearer = signIn?.(userId) ?? null;
    return bearer === null ? null : readAccessTokenFamilyId(bearer);
  };
  const partitionOf = (userId: string, familyId: string | null): string =>
    writeSession === undefined || familyId === null
      ? userId
      : hostTokenSessionKey(userId, familyId);
  const eras = new Map<
    string,
    { readonly era: number; readonly session: string | null }
  >();
  const eraOf = (userId: string): number => {
    const previous = eras.get(userId);
    if (writeSession === undefined) return previous?.era ?? 0;
    const family = familyOf(userId);
    const session =
      family !== null
        ? hostTokenSessionKey(userId, family)
        : hostSignInKey(signIn?.(userId) ?? null);
    if (previous?.session === session) return previous.era;
    const era = previous === undefined ? 0 : previous.era + 1;
    eras.set(userId, { era, session });
    return era;
  };
  const keyOf = (userId: string, hostId: string): string =>
    `${userId}\u0000${hostId}`;
  // A token is read back only in the era it was stored in, so advancing an era hides
  // every token of that person at once, before the delete lands.
  const storedIn = new Map<string, number>();
  // A mint may be usable before it can be saved. Keep only these rows across
  // a disk reload that omits them. Omitted saved rows have been removed.
  const liveOnly = new Map<string, Set<string>>();
  // A different save can read our write before our own transaction returns.
  // Keep changed values private until a writer can publish them. A rejected
  // value stays private in this source even across a whole-table reload.
  // Retain its digest only, never the rejected credential itself.
  const unpublished = new Map<string, Set<string>>();
  const hidden = (partition: string, hostId: string, token: string): boolean =>
    unpublished.get(keyOf(partition, hostId))?.has(tokenDigest(token)) === true;

  const visibleRows = (
    partition: string,
    rows: ReadonlyMap<string, HostToken>,
  ) => {
    let filtered: Map<string, HostToken> | undefined;
    for (const [id, value] of rows) {
      if (!hidden(partition, id, value.token)) continue;
      filtered ??= new Map(rows);
      const previous = table.get(partition)?.get(id);
      if (previous && !hidden(partition, id, previous.token))
        filtered.set(id, previous);
      else filtered.delete(id);
    }
    return filtered ?? rows;
  };
  const visibleTable = (loaded: HostTokenTable): HostTokenTable => {
    if (!unpublished.size) return loaded;
    const next = new Map(loaded);
    for (const [partition, rows] of loaded)
      next.set(partition, visibleRows(partition, rows));
    return next;
  };
  const held = (userId: string, hostId: string): HostToken | null => {
    const era = eraOf(userId);
    const family = familyOf(userId);
    const partition = partitionOf(userId, family);
    const token = table.get(partition)?.get(hostId) ?? null;
    if (token && hidden(partition, hostId, token.token)) return null;
    if (token === null || (writeSession !== undefined && family !== null))
      return token;
    return (storedIn.get(keyOf(userId, hostId)) ?? 0) === era ? token : null;
  };
  const heldFor = (userId: string): ReadonlyMap<string, HostToken> => {
    const tokens = new Map<string, HostToken>();
    for (const hostId of table
      .get(partitionOf(userId, familyOf(userId)))
      ?.keys() ?? []) {
      const token = held(userId, hostId);
      if (token !== null) tokens.set(hostId, token);
    }
    return tokens;
  };
  // The key of the person's sign-in as a mint would be sent with it now: a
  // mint's result is recorded and read only under it.
  const signInKeyOf = (userId: string): string | null =>
    hostSignInKey(signIn?.(userId) ?? null);

  const announce = (change: HostTokenChange, current: () => boolean): void => {
    for (const listener of Array.from(listeners)) {
      if (!current()) break;
      listener(change);
    }
  };

  // After the table is taken from the file: each token of this person's held
  // now and not `before`, another process's included, since an open connection
  // told nothing would keep the one before until the host ends it. Nobody
  // else's: the desktop app sends every announced token to its windows.
  const announceHeldSince = (
    userId: string,
    before: ReadonlyMap<string, HostToken>,
    current: () => boolean,
    own: { hostId: string; token: string; origin: object } | null,
  ): void => {
    for (const [hostId, { token }] of heldFor(userId)) {
      const replaced = before.get(hostId)?.token ?? null;
      if (token !== replaced)
        announce(
          {
            userId,
            hostId,
            replaced,
            ...(own?.hostId === hostId && own.token === token
              ? { origin: own.origin }
              : {}),
          },
          () => current() && held(userId, hostId)?.token === token,
        );
    }
  };

  // Every token write. Checked inside the atomic update, against what the
  // file holds then (another process may have written it), so it is ordered
  // against the update that forgets this person and against every other
  // writer of the file.
  const store = async (
    userId: string,
    hostId: string,
    token: HostToken,
    write: TableWrite,
  ): Promise<TableWriteResult> => {
    const aborted = (): boolean => write.signal?.aborted === true;
    const mayPublish = (): boolean =>
      !aborted() &&
      (!isPublicationGuarded(write.mayWrite) || write.mayWrite.mayPublish());
    // Set inside the update's step; a holder, so the read after it is not
    // narrowed to the value before it.
    const decided: { result: TableWriteResult; live: HostToken | null } = {
      result: { kind: "era-moved" },
      live: null,
    };
    // Decided here, in the step that writes. A process replaced while the
    // file is written cannot retract that write. Publication into this
    // source is a separate effect, guarded when persistence returns.
    const family = familyOf(userId);
    const partition = partitionOf(userId, family);
    const pair = keyOf(partition, hostId);
    // A joiner can be the first to publish our write even when it found
    // the same bytes on disk. An independent import has no pending digest.
    let released = false;
    const publish = (): boolean => {
      if (eraOf(userId) !== write.era || !mayPublish()) return false;
      if (decided.result.kind === "kept") {
        const pending = unpublished.get(pair);
        released = pending?.delete(tokenDigest(token.token)) === true;
        if (pending?.size === 0) unpublished.delete(pair);
      }
      return true;
    };
    const change = (latest: HostTokenTable): HostTokenTable => {
      if (eraOf(userId) !== write.era) {
        decided.result = { kind: "era-moved" };
        return latest;
      }
      if (!write.mayWrite()) {
        decided.result = { kind: "not-wanted" };
        return latest;
      }
      const checkedLive = liveOnly.get(partition)?.has(hostId)
        ? held(userId, hostId)
        : null;
      decided.live = checkedLive;
      const liveVerdict =
        checkedLive === null || checkedLive.token === token.token
          ? "supersedes"
          : hostTokenWrite(token, checkedLive, write.replaces);
      if (checkedLive !== null && liveVerdict === null) {
        decided.result = { kind: "older", held: checkedLive };
        return latest;
      }
      const inFile =
        family === null && writeSession !== undefined
          ? held(userId, hostId)
          : (latest.get(partition)?.get(hostId) ?? null);
      // The identical token already in the file is kept as it stands, with no
      // second write.
      if (inFile !== null && inFile.token === token.token) {
        decided.result = { kind: "kept", written: false, above: false };
        return latest;
      }
      const verdict =
        inFile === null
          ? "supersedes"
          : hostTokenWrite(token, inFile, write.replaces);
      if (inFile !== null && verdict === null) {
        decided.result = { kind: "older", held: inFile };
        return latest;
      }
      decided.result = {
        kind: "kept",
        written: true,
        above: verdict === "supersedes" && liveVerdict === "supersedes",
      };
      const next = new Map(latest);
      if (held(userId, hostId)?.token !== token.token) {
        const pending = unpublished.get(pair) ?? new Set<string>();
        pending.add(tokenDigest(token.token));
        unpublished.set(pair, pending);
      }
      const forUser = new Map(latest.get(partition) ?? []);
      forUser.set(hostId, token);
      next.set(partition, forUser);
      return next;
    };
    if (!mayPublish()) return { kind: "not-wanted" };
    let before: ReadonlyMap<string, HostToken>;
    if (writeSession === undefined) {
      const reloaded =
        write.signal !== undefined &&
        deps.persistence.updateWithSignal !== undefined
          ? await deps.persistence.updateWithSignal(change, write.signal)
          : await deps.persistence.update(change);
      before = heldFor(userId);
      if (!publish()) return { kind: "not-wanted" };
      table = visibleTable(reloaded);
    } else {
      let persisted: HostTokenSessionWrite | undefined;
      if (family !== null) {
        if (write.signal === undefined) {
          persisted = await writeSession(userId, family, change).catch(
            () => undefined,
          );
        } else if (deps.persistence.writeSessionWithSignal !== undefined) {
          persisted = await deps.persistence
            .writeSessionWithSignal(userId, family, change, write.signal)
            .catch(() => undefined);
        } else {
          persisted = await writeSession(userId, family, change).catch(
            () => undefined,
          );
        }
      }
      // A returned transaction can only publish into the partition that
      // started it. A cache-save failure leaves this session's live pass.
      if (eraOf(userId) !== write.era) return { kind: "era-moved" };
      if (persisted?.current === false) {
        // A running command can finish on passes it already held. A pass
        // removed from this partition by the sibling's cleanup is gone.
        const saved = persisted.table.get(partition);
        const remaining = new Map(
          Array.from(table.get(partition) ?? []).filter(
            ([id, grant]) => saved?.get(id)?.token === grant.token,
          ),
        );
        table = new Map(table).set(partition, remaining);
        liveOnly.delete(partition);
        deps.retireSignIn?.();
        return { kind: "era-moved" };
      }
      if (persisted?.current === null || !mayPublish())
        return { kind: "not-wanted" };
      before = heldFor(userId);
      if (persisted === undefined) {
        // A relay attachment owns its unsaved pass and presents it itself.
        if (!write.keepLive) return { kind: "not-wanted" };
        const next = change(table);
        if (!publish()) return { kind: "not-wanted" };
        table = next;
        if (decided.result.kind === "kept" && decided.result.written) {
          const hosts = liveOnly.get(partition) ?? new Set<string>();
          hosts.add(hostId);
          liveOnly.set(partition, hosts);
        }
      } else {
        if (!publish()) return { kind: "not-wanted" };
        const rows = new Map(
          visibleRows(partition, persisted.table.get(partition) ?? new Map()),
        );
        const hosts = liveOnly.get(partition);
        for (const id of hosts ?? []) {
          const live = before.get(id);
          // A filtered row can stand for the previous live pass. It is
          // still live-only until that same pass is actually saved.
          const saved = persisted.table.get(partition)?.get(id);
          if (saved && hidden(partition, id, saved.token)) continue;
          const accepted =
            id === hostId &&
            decided.result.kind === "kept" &&
            live === decided.live;
          if (
            live === undefined ||
            saved?.token === live.token ||
            accepted ||
            (saved !== undefined &&
              readHostTokenOrderClaims(saved.token) !== null &&
              readHostTokenOrderClaims(live.token) !== null &&
              hostTokenWrite(saved, live, null) === "supersedes")
          ) {
            hosts?.delete(id);
          } else {
            rows.set(id, live);
            if (id === hostId) decided.result = { kind: "older", held: live };
          }
        }
        if (hosts?.size === 0) liveOnly.delete(partition);
        table = new Map(table).set(partition, rows);
      }
    }
    const { result } = decided;
    // Marked only once the file write has landed: a failed write marks
    // nothing. The token held now, written or kept over it, is this era's.
    if (
      result.kind === "kept" ||
      (result.kind === "older" && !hidden(partition, hostId, result.held.token))
    )
      storedIn.set(keyOf(userId, hostId), write.era);
    const current = () => eraOf(userId) === write.era && mayPublish();
    const origin =
      isPublicationGuarded(write.mayWrite) && write.mayWrite.origin;
    announceHeldSince(
      userId,
      before,
      current,
      origin && result.kind === "kept" && (result.written || released)
        ? { hostId, token: token.token, origin }
        : null,
    );
    if (!current()) return { kind: "not-wanted" };
    return result;
  };

  // What a mint hands back once its write has ended, decided after the
  // announce, since a listener may have moved the era meanwhile: the token
  // held for the pair now, one kept over it included. A mint its own
  // process check declined answers as a retired attempt always has, with its
  // own token, which nothing stored.
  const answerAfter = (
    userId: string,
    hostId: string,
    era: number,
    written: TableWriteResult,
    minted: HostToken,
  ): HostTokenMintOutcome => {
    if (written.kind === "era-moved" || eraOf(userId) !== era)
      return { kind: "superseded" };
    if (hidden(partitionOf(userId, familyOf(userId)), hostId, minted.token))
      return { kind: "superseded" };
    if (written.kind === "not-wanted") return { kind: "ok", token: minted };
    return { kind: "ok", token: held(userId, hostId) ?? minted };
  };

  const mintOnce = (
    userId: string,
    hostId: string,
    era: number,
    { signal, asker, owner, replaces, sessionCurrent }: MintAsk,
  ): MintSent => {
    if (eraOf(userId) !== era || sessionCurrent?.() === false)
      return {
        sentWith: null,
        outcome: Promise.resolve({
          identified: SUPERSEDED_MINT,
          order: null,
        }),
      };
    const signInToken = signIn?.(userId) ?? null;
    if (signInToken === null)
      return {
        sentWith: null,
        outcome: Promise.resolve({
          identified: {
            outcome: { kind: "no-sign-in" },
            signIn: null,
            order: null,
            purchase: null,
          },
          order: null,
        }),
      };
    const key = keyOf(userId, hostId);
    const mark = tokenDigest(signInToken);
    // Keyed by sign-in and era too: a mint begun before a refresh or a
    // sign-out must not stand in for a later ask.
    const flightKey = `${key}\u0000${mark}\u0000${era}`;
    sentLatest.set(key, mark);
    const running =
      asker.kind === "none"
        ? newestRunning(flightKey)
        : asker.kind === "unknown"
          ? (unknownFlights.get(flightKey) ?? renewFlights.get(flightKey))
          : (observedFlights.get(ownerKey(flightKey, asker.observed)) ??
            renewFlights.get(flightKey));
    // Only a kept write a host keeps too moves the pair's refresh, and only
    // to the sign-in its latest mint was sent with: a late flight sent with an
    // earlier one leaves the newer refresh standing.
    const refreshMoved = (written: TableWriteResult): void => {
      if (
        written.kind !== "kept" ||
        !written.above ||
        sentLatest.get(key) !== mark
      )
        return;
      mintedWith.set(key, mark);
    };
    // A flight shares the request, never the write: authn's answer is shared,
    // and every asker, starter and joiner alike, writes the token itself under
    // its own rule (its era, its own check, its own `replaces`) and is answered
    // from its own write. A second write of the same token changes nothing.
    // A refusal stands for the sign-in it was sent with; a token handed back
    // for the sign-in it was minted with. A purchase is read from this
    // asker's own write: kept and written, while its process check holds.
    const answerFor = async (
      flight: OrderedMintAnswer,
    ): Promise<MintAnswer> => {
      const { outcome, order } = flight;
      if (outcome.kind === "sign-in-rejected")
        return {
          identified: { outcome, signIn: mark, order, purchase: null },
          order,
        };
      if (outcome.kind !== "ok")
        return {
          identified: {
            outcome,
            signIn: null,
            order: carriesOrder(outcome.kind) ? order : null,
            purchase: null,
          },
          order,
        };
      const processCurrent = mayWriteFor(asker);
      const mayWrite = sessionCurrent
        ? Object.assign(() => sessionCurrent() && processCurrent(), {
            mayPublish: sessionCurrent,
            origin: sessionCurrent.origin,
          })
        : processCurrent;
      const written = await store(userId, hostId, outcome.token, {
        era,
        mayWrite,
        replaces,
        keepLive: true,
        ...(signal !== null ? { signal } : {}),
      });
      if (sessionCurrent?.() === false)
        return { identified: SUPERSEDED_MINT, order };
      if (
        written.kind === "kept" &&
        held(userId, hostId)?.token === outcome.token.token
      ) {
        refreshMoved(written);
        mintedToken.set(key, { token: outcome.token.token, signIn: mark, era });
      }
      const answer = answerAfter(userId, hostId, era, written, outcome.token);
      if (answer.kind !== "ok")
        return {
          identified: {
            outcome: answer,
            signIn: null,
            order: null,
            purchase: null,
          },
          order,
        };
      const purchase: MintPurchase | null =
        owner !== null &&
        order !== null &&
        written.kind === "kept" &&
        written.written &&
        held(userId, hostId)?.token === outcome.token.token &&
        mayWrite()
          ? { owner, signIn: mark, order }
          : null;
      if (
        purchase !== null &&
        (outlivedBy(purchase.owner, key) ?? 0) < purchase.order
      ) {
        let byPair = purchasedOrder.get(purchase.owner);
        if (byPair === undefined) {
          byPair = new Map();
          purchasedOrder.set(purchase.owner, byPair);
        }
        byPair.set(key, purchase.order);
      }
      return {
        identified: {
          outcome: answer,
          signIn:
            written.kind === "not-wanted"
              ? mark
              : mintedBy(userId, hostId, answer.token),
          order: null,
          purchase,
        },
        order,
      };
    };
    if (running !== undefined)
      return { sentWith: mark, outcome: running.then(answerFor) };
    const attempt = (async (): Promise<OrderedMintAnswer> => {
      // Drawn as this source sends, used only if the dependency draws none.
      const drawn = drawHostMintOrder();
      const answer = await deps.mint(hostId, signInToken, signal);
      const flight: OrderedMintAnswer =
        "kind" in answer ? { outcome: answer, order: drawn } : answer;
      return eraOf(userId) !== era
        ? { ...flight, outcome: { kind: "superseded" } }
        : flight;
    })();
    const starterAnswer = attempt.then(answerFor);
    // The flight stays joinable until its starter's own write has settled, so
    // an ask in between joins authn's answer instead of minting again. Each
    // map entry is removed only while it is still this flight.
    const leave = (): void => {
      if (asker.kind === "none") {
        if (renewFlights.get(flightKey) === attempt)
          renewFlights.delete(flightKey);
      } else if (asker.kind === "unknown") {
        if (unknownFlights.get(flightKey) === attempt)
          unknownFlights.delete(flightKey);
      } else if (
        observedFlights.get(ownerKey(flightKey, asker.observed)) === attempt
      )
        observedFlights.delete(ownerKey(flightKey, asker.observed));
      const stillRunning = runningFlights.get(flightKey);
      const at = stillRunning?.indexOf(attempt) ?? -1;
      if (stillRunning === undefined || at === -1) return;
      stillRunning.splice(at, 1);
      if (stillRunning.length === 0) runningFlights.delete(flightKey);
    };
    void starterAnswer.then(leave, leave);
    if (asker.kind === "none") renewFlights.set(flightKey, attempt);
    else if (asker.kind === "unknown") unknownFlights.set(flightKey, attempt);
    else observedFlights.set(ownerKey(flightKey, asker.observed), attempt);
    const startedBefore = runningFlights.get(flightKey);
    if (startedBefore === undefined) runningFlights.set(flightKey, [attempt]);
    else startedBefore.push(attempt);
    return { sentWith: mark, outcome: starterAnswer };
  };

  const obtainIdentified = async (
    userId: string,
    hostId: string,
    fresh: boolean,
    ask: HostTokenAsk,
  ): Promise<IdentifiedMintOutcome> => {
    const { signal, owner, sessionCurrent } = ask;
    const era = eraOf(userId);
    const current = () => eraOf(userId) === era && sessionCurrent?.() !== false;
    // The process the ask is for, as observed when it was asked.
    const asker = askerOf(ask);
    // Its place in the order, before the load wait: two asks in one load
    // window never tie.
    const started = records.start();
    await loaded;
    if (!current()) return SUPERSEDED_MINT;
    const family = familyOf(userId);
    if (family !== null && !fresh && held(userId, hostId) === null) {
      const partition = partitionOf(userId, family);
      const latest = await deps.persistence.load().catch(() => null);
      if (!current()) return SUPERSEDED_MINT;
      const cached = latest?.get(partition);
      if (cached !== undefined && held(userId, hostId) === null) {
        const before = heldFor(userId);
        const next = new Map(table);
        next.set(
          partition,
          new Map([
            ...visibleRows(partition, cached),
            ...(table.get(partition) ?? []),
          ]),
        );
        table = next;
        announceHeldSince(userId, before, current, null);
        if (!current()) return SUPERSEDED_MINT;
      }
    }
    const token = held(userId, hostId);
    // An answer from an era the person has left, or for a sign-in the
    // person no longer holds, says nothing of the one they hold now:
    // compared as it is written (a refusal after the sign-in is brought up
    // to date, see `bindSignInSync`), and again as it is read. A failure
    // answered for a request is recorded only while no kept write stored a
    // token a later-ordered request bought for the pair.
    const record = (
      kind: HostTokenMintOutcome["kind"],
      sentWith: string | null,
      order: number | null,
    ): void => {
      if (
        owner === null ||
        sentWith === null ||
        !current() ||
        signInKeyOf(userId) !== sentWith
      )
        return;
      if (
        kind !== "ok" &&
        order !== null &&
        (outlivedBy(owner, keyOf(userId, hostId)) ?? 0) > order
      )
        return;
      records.record(owner, userId, era, sentWith, started, kind);
    };
    if (!fresh && isUsableHostToken(token, deps.now())) {
      record("ok", signInKeyOf(userId), null);
      return {
        outcome: { kind: "ok", token },
        signIn: mintedBy(userId, hostId, token),
        order: null,
        purchase: null,
      };
    }
    // No mint starts for a process no longer the one observed, as none
    // starts in an era the person has left: the same comparison as the
    // write's. It answers as a retired attempt does, with what is held.
    if (asker.kind === "known" && asker.observedNow() !== asker.observed)
      return token === null
        ? {
            outcome: { kind: "process-replaced" },
            signIn: null,
            order: null,
            purchase: null,
          }
        : {
            outcome: { kind: "ok", token },
            signIn: mintedBy(userId, hostId, token),
            order: null,
            purchase: null,
          };
    // The token this ask was sent to replace, refused or unusable: a mint
    // for it replaces it whatever their order.
    const { sentWith, outcome: minting } = mintOnce(userId, hostId, era, {
      signal,
      sessionCurrent,
      asker,
      owner,
      replaces: token?.token ?? null,
    });
    let answered: MintAnswer;
    try {
      answered = await minting;
    } catch (cause) {
      // A token that could not be saved leaves none to present, like an
      // unreachable authn: an earlier refusal no longer stands.
      if (owner !== null) await signInUpToDate();
      record("unavailable", sentWith, null);
      throw cause;
    }
    const { identified, order } = answered;
    // Up to date first, then compared, then recorded. A token answers
    // without waiting: recording it only ends a refusal.
    if (owner !== null && identified.outcome.kind !== "ok")
      await signInUpToDate();
    if (!current()) return SUPERSEDED_MINT;
    record(identified.outcome.kind, sentWith, order);
    return identified;
  };

  const retireUser = (userId: string): void => {
    const next = eraOf(userId) + 1;
    eras.set(userId, { era: next, session: eras.get(userId)?.session ?? null });
    for (const key of Array.from(mintedWith.keys()))
      if (key.startsWith(`${userId}\u0000`)) mintedWith.delete(key);
    for (const key of Array.from(sentLatest.keys()))
      if (key.startsWith(`${userId}\u0000`)) sentLatest.delete(key);
    for (const key of Array.from(mintedToken.keys()))
      if (key.startsWith(`${userId}\u0000`)) mintedToken.delete(key);
    for (const key of Array.from(storedIn.keys()))
      if (key.startsWith(`${userId}\u0000`)) storedIn.delete(key);
  };

  const forgetSession = async (
    userId: string,
    familyId: string | null,
  ): Promise<void> => {
    const partition = partitionOf(userId, familyId);
    const current = familyOf(userId) === familyId;
    if (current) retireUser(userId);
    const remove = (latest: HostTokenTable): HostTokenTable => {
      if (!latest.has(partition)) return latest;
      const next = new Map(latest);
      next.delete(partition);
      return next;
    };
    const heldRows = table.get(partition);
    const era = eraOf(userId);
    table = remove(table);
    liveOnly.delete(partition);
    for (const hostId of heldRows?.keys() ?? [])
      announce(
        { userId, hostId, replaced: null },
        () => eraOf(userId) === era && !table.get(partition)?.has(hostId),
      );
    await loaded;
    table = remove(table);
    if (writeSession === undefined) {
      table = visibleTable(await deps.persistence.update(remove));
    } else if (familyId !== null) {
      await deps.persistence.update(remove);
    }
  };

  const adoptToken = async (
    userId: string,
    hostId: string,
    token: HostToken,
    era: number,
    stillWanted: () => boolean,
    signal: AbortSignal | null,
  ): Promise<boolean> => {
    const aborted = (): boolean => signal?.aborted === true;
    if (eraOf(userId) !== era || aborted()) return false;
    await loaded;
    if (aborted()) return false;
    const written = await store(userId, hostId, token, {
      era,
      mayWrite: stillWanted,
      replaces: null,
      keepLive: false,
      ...(signal === null ? {} : { signal }),
    });
    if (written.kind === "kept") mintedToken.delete(keyOf(userId, hostId));
    return written.kind === "kept" && eraOf(userId) === era;
  };

  return {
    forgetSession,
    sessionScoped: writeSession !== undefined,
    current: held,
    loaded: () => isLoaded,
    whenLoaded: () => loaded,
    heldFor,

    obtain: (userId, hostId, fresh, ask) =>
      obtainIdentified(userId, hostId, fresh, ask).then(
        (identified) => identified.outcome,
      ),

    obtainIdentified,

    lastFailureOf: (userId, owner) =>
      records.lastFailureOf(
        owner,
        userId,
        eraOf(userId),
        (signIn) => signInKeyOf(userId) === signIn,
      ),

    renew: async (userId, hostIds) => {
      const era = eraOf(userId);
      await loaded;
      if (eraOf(userId) !== era) return { kind: "superseded" };
      const signInToken = signIn?.(userId) ?? null;
      if (signInToken === null) return { kind: "no-sign-in" };
      const mark = tokenDigest(signInToken);
      const due = Array.from(new Set(hostIds)).filter(
        (hostId) => mintedWith.get(keyOf(userId, hostId)) !== mark,
      );
      if (due.length === 0) return { kind: "already-current" };
      // A renewal is for a person and host id, not an attempt for a host
      // process: era and order are its write's only checks.
      const renewOnce = (hostId: string): Promise<MintAnswer> =>
        mintOnce(userId, hostId, era, {
          signal: null,
          asker: NO_ASKER,
          sessionCurrent: undefined,
          owner: null,
          replaces: null,
        }).outcome;
      // A token the held one is ordered at or above records no renewal: a
      // host keeps the held one. Unless one is recorded for the pair
      // meanwhile, or a mint with a later sign-in has taken it over, it is
      // asked for once more once authn's issue second has moved on, and that
      // one every host keeps over the held one.
      const settled = (hostId: string): boolean => {
        const key = keyOf(userId, hostId);
        return mintedWith.get(key) === mark || sentLatest.get(key) !== mark;
      };
      const outcomes = await Promise.all(
        due.map(async (hostId) => {
          const first = await renewOnce(hostId);
          if (first.identified.outcome.kind !== "ok" || settled(hostId))
            return first;
          await new Promise((resolve) => setTimeout(resolve, ISSUE_SECOND_MS));
          return eraOf(userId) !== era || settled(hostId)
            ? first
            : renewOnce(hostId);
        }),
      );
      if (eraOf(userId) !== era) return { kind: "superseded" };
      return {
        kind: "renewed",
        // Delayed only where authn could not be reached. A renewal never
        // meets `process-replaced`: that answer comes only from an owned
        // obtain, before any mint starts.
        delayed: due.filter(
          (_, index) =>
            outcomes[index]?.identified.outcome.kind === "unavailable",
        ),
      };
    },

    adopt: (userId, hostId, token, era, stillWanted) =>
      adoptToken(userId, hostId, token, era, stillWanted, null),
    adoptWithSignal: (userId, hostId, token, era, stillWanted, signal) =>
      adoptToken(userId, hostId, token, era, stillWanted, signal),

    forgetUser: (userId) => forgetSession(userId, familyOf(userId)),

    era: eraOf,

    signInKey: signInKeyOf,

    signInEndsAt: (userId) => {
      const signInToken = signIn?.(userId) ?? null;
      return signInToken === null ? null : readAccessTokenExpiryMs(signInToken);
    },

    bindSignInSync: (next) => {
      syncSignIn = next;
    },

    bindSignIn: (next) => {
      signIn = next;
    },

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createMemoryHostTokenPersistence(): HostTokenPersistence {
  let table: HostTokenTable = new Map();
  return {
    load: () => Promise.resolve(table),
    update: (change) => {
      table = change(table);
      return Promise.resolve(table);
    },
  };
}
