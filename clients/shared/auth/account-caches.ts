/**
 * Account caches the desktop main process governs: the published-chat parts a
 * window keeps in Cache Storage, and the last validated identity a launch
 * paints with before it validates.
 *
 * Both follow the preference ledger's retirement rule. A sign-out receipt or a
 * Clear retires an account's caches; an account switch made outside the app
 * keeps them, like the account's picks. Main grants a window a lease for the
 * admitted account's current cache generation, and every chat-part read and
 * write and every identity read goes through one. A lease ends when that
 * generation or admission does, and then nothing read under it may be applied
 * and nothing written under it lands. A validation's identity is saved under
 * a fence main issued before the validation started, in the generation its
 * account had then.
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
  /** The Cache Storage bucket a chat-parts lease may open; `null` for identity. */
  readonly bucket: string | null;
}

export type AccountCacheLeaseResult =
  | { readonly kind: "granted"; readonly lease: AccountCacheLease }
  /** Not now: the account is not admitted, its bearer is not the saved one, or its cutoff is unproven. */
  | { readonly kind: "held" };

export type AccountCacheLeaseRequest =
  /** The admitted account's chat parts, in its current generation. */
  | { readonly purpose: "chat-parts"; readonly accountId: string }
  /**
   * Reading the saved identity of the account whose credential main holds on
   * disk, while that credential's bearer is `token`.
   */
  | { readonly purpose: "identity"; readonly token: string };

/**
 * A validation's place in main's order, taken before it starts. Opaque to a
 * window: main judges every field when the result is saved.
 */
export interface IdentityFence {
  /** The main process that issued it; a fence from another is refused. */
  readonly boot: string;
  /**
   * The newest cache generation the ledger had issued. A save is refused for
   * an account whose generation is above it: a Clear or retirement came after.
   */
  readonly ceiling: number;
  /** Strictly increasing within `boot`, in the order validations started. */
  readonly order: number;
}

export interface AccountCacheAuthority {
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
   * A fence for a validation about to start; `null` when main issues none.
   * Awaited before the validation's request goes out, so nothing the request
   * returns predates it.
   */
  identityFence(): Promise<IdentityFence | null>;
  /**
   * Save `identity`, which a validation of `token` fenced by `fence` returned
   * for `accountId`. Main saves it only while its credentials file holds that
   * bearer for that account, in the cache generation the account had at the
   * fence, and never over a validation main fenced later.
   */
  writeIdentity(
    fence: IdentityFence,
    token: string,
    accountId: string,
    identity: string,
  ): Promise<void>;
  /** Main ended a lease this window holds. */
  onRevoked(listener: (leaseId: string) => void): () => void;
  /** What main may grant or retire changed; a held window asks again. */
  onAuthorityChanged(listener: () => void): () => void;
}
