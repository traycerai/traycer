/**
 * Account caches the desktop main process governs: the published-chat parts a
 * window keeps in Cache Storage, and the last validated identity a launch
 * paints with before it validates.
 *
 * Both follow the preference ledger's retirement rule. A sign-out receipt or a
 * Clear retires an account's caches; an account switch made outside the app
 * keeps them, like the account's picks. Main grants a window a lease for the
 * admitted account's current cache generation, and every read and write goes
 * through one. A lease ends when that generation or admission does, and then
 * nothing read under it may be applied and nothing written under it lands.
 */

/** The prefix of every Cache Storage bucket that holds published-chat parts. */
export const CHAT_PART_BUCKET_PREFIX = "traycer-chat-parts-";

/** The one bucket shared by every account before buckets had generations. */
export const LEGACY_CHAT_PART_BUCKET = `${CHAT_PART_BUCKET_PREFIX}v1`;

const GENERATIONAL_PREFIX = `${CHAT_PART_BUCKET_PREFIX}v2:`;

/** The bucket of `accountHash`'s parts in cache generation `generation`. */
export function chatPartBucketName(
  accountHash: string,
  generation: number,
): string {
  return `${GENERATIONAL_PREFIX}${accountHash}:${generation}`;
}

export interface ChatPartBucket {
  readonly accountHash: string;
  readonly generation: number;
}

/** The account and generation a bucket name holds, or `null` for any other name. */
export function parseChatPartBucketName(name: string): ChatPartBucket | null {
  if (!name.startsWith(GENERATIONAL_PREFIX)) return null;
  const match = /^([0-9a-f]{16}):(0|[1-9]\d{0,15})$/.exec(
    name.slice(GENERATIONAL_PREFIX.length),
  );
  if (match === null) return null;
  const generation = Number(match[2]);
  if (!Number.isSafeInteger(generation)) return null;
  return { accountHash: match[1], generation };
}

export interface AccountCacheLease {
  readonly leaseId: string;
  readonly accountId: string;
  /** The Cache Storage bucket this lease may open. */
  readonly bucket: string;
}

export type AccountCacheLeaseResult =
  | { readonly kind: "granted"; readonly lease: AccountCacheLease }
  /** Not now: no admission for this account, or its cutoff is unproven. */
  | { readonly kind: "held" };

export interface AccountCacheLeaseRequest {
  readonly accountId: string;
  /**
   * The bearer the work started with. An identity lease is granted only while
   * main holds this bearer, so a validation that outlived its credential
   * cannot write under the next one. `null` for chat parts.
   */
  readonly token: string | null;
}

export interface AccountCacheAuthority {
  /** This page starts holding nothing: leases an earlier page left are released. */
  begin(): Promise<void>;
  lease(request: AccountCacheLeaseRequest): Promise<AccountCacheLeaseResult>;
  /** The window holds nothing open under `leaseId` and opens nothing more. */
  release(leaseId: string): Promise<void>;
  /**
   * The names among `names` that main proves retired and that no lease still
   * holds: each may be deleted now, and nothing can open it again.
   */
  retiredBuckets(names: readonly string[]): Promise<readonly string[]>;
  /** The identity saved in this lease's generation, sealed by main; `null` when none. */
  readIdentity(leaseId: string): Promise<string | null>;
  /**
   * Save `identity` under the lease. `validatedAt` is when its validation
   * started: a validation that started earlier never replaces a later one.
   */
  writeIdentity(
    leaseId: string,
    identity: string,
    validatedAt: number,
  ): Promise<void>;
  /** Remove the identity saved under the lease's generation. */
  forgetIdentity(leaseId: string): Promise<void>;
  /** Main ended a lease this window holds. */
  onRevoked(listener: (leaseId: string) => void): () => void;
  /** What main may grant or retire changed; a held window asks again. */
  onAuthorityChanged(listener: () => void): () => void;
}
