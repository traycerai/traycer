import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";
import {
  ACCOUNT_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
} from "@/lib/persist/routed-preference-keys";
import { publishWorktreeStagingScope } from "@/lib/worktree/worktree-staging-lifetime";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  expectRetirementReceipts,
  noteRetirementReceipts,
  releaseAccountCacheWriters,
} from "@/lib/auth/account-cache-lifetime";
import {
  browserChatPartCacheStorage,
  sweepRetiredChatParts,
} from "@/lib/chats/cloud-chat-part-cache";
import { forgetEndedProfiles } from "@/stores/auth/verified-profile-cache-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const accountPrefixes = ACCOUNT_PREFERENCE_KEYS.map((key) => `${key}:`);
// Staging never adopts an email-named bucket, but an old one still goes.
const emailPrefixes = new Set([
  ...EMAIL_BUCKETED_ACCOUNT_KEYS.map((key) => `${key}:`),
  "traycer-gui-app:worktree-intent-staging:",
]);

/**
 * Remove a retired account's Local Storage buckets. Main owns the records and
 * has already declined importing these, so this only tidies Chromium's copy;
 * repeating it is harmless, because nothing writes these buckets while main
 * serves the keys.
 */
function removeRetiredBuckets(receipt: RendererAccountRetirementStatus): void {
  const storage = window.localStorage;
  const emailHashes = new Set(receipt.emailHashes);
  const keys = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  );
  for (const key of keys) {
    if (key === null) continue;
    const prefix = accountPrefixes.find((name) => key.startsWith(name));
    if (prefix === undefined) continue;
    const bucket = key.slice(prefix.length);
    if (bucket === "anon") continue;
    const hash = accountBucketHash(bucket);
    // The legacy schema has one bucket per email, with no account owner.
    // Decline that shared source as main does. Canonical buckets use account ids.
    if (
      hash === receipt.accountHash ||
      (emailPrefixes.has(prefix) && emailHashes.has(hash))
    ) {
      storage.removeItem(key);
    }
  }
}

/** A write captured before the retirement no longer applies. */
function retireCapturedWrites(hash: string): void {
  const account = useAuthStore.getState().profile?.userId;
  if (account !== undefined && accountBucketHash(account) === hash) {
    publishWorktreeStagingScope(account);
  }
}

/** One origin lock protects the shared buckets. */
export function startDesktopAccountRetirements(options: {
  readonly read: () => Promise<
    readonly RendererAccountRetirementStatus[] | null
  >;
  readonly acknowledge: (
    receipts: readonly RendererAccountRetirement[],
  ) => Promise<void>;
  readonly failed: (error: unknown) => void;
}): { hear(): void; dispose(): void } {
  expectRetirementReceipts();
  const seen = new Map<string, string>();
  let disposed = false;
  let inFlight = false;
  let revision = 0;
  let retry: number | null = null;
  const sync = async (): Promise<
    readonly RendererAccountRetirement[] | null
  > => {
    const receipts = await options.read();
    if (disposed || receipts === null) return null;
    // Account caches written before a receipt go before it is acknowledged,
    // and on every read: a delete that failed or never ran after an earlier
    // acknowledgement is retried here.
    noteRetirementReceipts(receipts);
    for (const receipt of receipts)
      await forgetEndedProfiles(receipt.accountHash, receipt.id);
    releaseAccountCacheWriters();
    await sweepRetiredChatParts(browserChatPartCacheStorage(), receipts);
    const completed: RendererAccountRetirement[] = [];
    for (const receipt of receipts) {
      if (receipt.pending) {
        removeRetiredBuckets(receipt);
        completed.push({ accountHash: receipt.accountHash, id: receipt.id });
      }
      if (seen.get(receipt.accountHash) !== receipt.id) {
        retireCapturedWrites(receipt.accountHash);
        seen.set(receipt.accountHash, receipt.id);
      }
    }
    return completed;
  };
  const run = (): void => {
    if (disposed || inFlight) return;
    if (retry !== null) window.clearTimeout(retry);
    retry = null;
    inFlight = true;
    const startedAt = revision;
    void Promise.resolve(withAccountStorageLock(sync))
      .then(async (completed) => {
        if (completed === null) return false;
        if (completed.length > 0) await options.acknowledge(completed);
        return true;
      })
      .catch((error: unknown) => {
        if (!disposed) options.failed(error);
        return false;
      })
      .then((synced) => {
        inFlight = false;
        if (disposed) return;
        if (startedAt !== revision) run();
        else if (!synced) retry = window.setTimeout(run, 1_000);
      });
  };
  run();
  return {
    hear: () => {
      revision += 1;
      run();
    },
    dispose: () => {
      disposed = true;
      if (retry !== null) window.clearTimeout(retry);
    },
  };
}
