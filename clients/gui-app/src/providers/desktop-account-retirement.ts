import type { StagingCutoffs } from "@traycer-clients/shared/preference-field-edits";
import { createContext } from "react";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";
import {
  rendererAccountRetirementKey,
  worktreeIntentStagingKeyPrefix,
} from "@/lib/persist/keys";
import {
  ACCOUNT_PREFERENCE_KEYS,
  EMAIL_BUCKETED_ACCOUNT_KEYS,
} from "@/lib/persist/routed-preference-keys";
import { emitNamedAccountRetirement } from "@/lib/persist/named-account-retirement";
import {
  publishWorktreeStagingScope,
  savedStagingGeneration,
  stagingCutoff,
} from "@/lib/worktree/worktree-staging-lifetime";
import { readDesktopWriteAdmission } from "@/lib/persist/preference-storage";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  holdStagingAccount,
  reloadMountedStaging,
  releaseStagingAccounts,
  trackStagingRetirements,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";

export const DesktopStagingReadyContext = createContext(true);

const stagingPrefix = worktreeIntentStagingKeyPrefix();
const accountPrefixes = ACCOUNT_PREFERENCE_KEYS.map((key) => `${key}:`);
const emailPrefixes = new Set(
  EMAIL_BUCKETED_ACCOUNT_KEYS.map((key) => `${key}:`),
);
const bucketPrefixes = [stagingPrefix, ...accountPrefixes];

function removeRetiredBuckets(receipt: RendererAccountRetirementStatus): void {
  const storage = window.localStorage;
  const marker = rendererAccountRetirementKey(receipt.accountHash);
  if (storage.getItem(marker) === receipt.id) return;
  const emailHashes = new Set(receipt.emailHashes);
  const keys = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  );
  for (const key of keys) {
    if (key === null) continue;
    const prefix = bucketPrefixes.find((name) => key.startsWith(name));
    if (prefix === undefined) continue;
    const bucket = key.slice(prefix.length);
    if (bucket === "anon") continue;
    const hash = accountBucketHash(bucket);
    // The legacy schema has one bucket per email, with no account owner.
    // Decline that shared source as main does. Canonical buckets use account ids.
    if (
      hash === receipt.accountHash ||
      ((prefix === stagingPrefix || emailPrefixes.has(prefix)) &&
        emailHashes.has(hash))
    ) {
      storage.removeItem(key);
    }
  }
  // Local Storage owns both the buckets and this replay fence. It covers
  // a renderer or main process exiting before the ledger saves the ack.
  storage.setItem(marker, receipt.id);
}

function refreshMountedBucket(hash: string): void {
  const name = useWorktreeIntentStagingStore.persist.getOptions().name;
  if (name?.startsWith(stagingPrefix) === true) {
    const mounted = name.slice(stagingPrefix.length);
    if (mounted !== "anon" && accountBucketHash(mounted) === hash) {
      publishWorktreeStagingScope(mounted);
      reloadMountedStaging(() => emitNamedAccountRetirement(mounted));
      return;
    }
  }
  const account = useAuthStore.getState().profile?.userId;
  if (account !== undefined && accountBucketHash(account) === hash) {
    publishWorktreeStagingScope(account);
    emitNamedAccountRetirement(account);
  }
}

function sweepObsoleteStaging(cutoffs: StagingCutoffs | undefined): void {
  if (
    cutoffs === undefined ||
    (cutoffs.global === 0 && Object.keys(cutoffs.accounts).length === 0)
  )
    return;
  const storage = window.localStorage;
  const stagingNames = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  );
  for (const name of stagingNames) {
    if (name === null || !name.startsWith(stagingPrefix)) continue;
    const hash = accountBucketHash(name.slice(stagingPrefix.length));
    if (
      savedStagingGeneration(storage.getItem(name)) <
      stagingCutoff(cutoffs, hash)
    ) {
      storage.removeItem(name);
    }
  }
}

/** One origin lock protects shared buckets. Each window refreshes its own mounted copy. */
export function startDesktopAccountRetirements(options: {
  readonly read: () => Promise<
    readonly RendererAccountRetirementStatus[] | null
  >;
  readonly acknowledge: (
    receipts: readonly RendererAccountRetirement[],
  ) => Promise<void>;
  readonly ready: () => void;
  readonly failed: (error: unknown) => void;
}): { hear(hash: string): void; dispose(): void } {
  const seen = new Map<string, string>();
  const stopTracking = trackStagingRetirements({
    mounted: seen,
    current: async (hash) => {
      const receipts = await options.read();
      if (receipts === null) return undefined;
      return (
        receipts.find((receipt) => receipt.accountHash === hash)?.id ?? null
      );
    },
  });
  let disposed = false;
  const isDisposed = (): boolean => disposed;
  let inFlight = false;
  let revision = 0;
  let retry: number | null = null;
  const sync = async (): Promise<
    readonly RendererAccountRetirement[] | null
  > => {
    const receipts = await options.read();
    if (disposed || receipts === null) return null;
    const admission = await readDesktopWriteAdmission();
    if (isDisposed() || admission?.stagingCutoffs === null) return null;
    sweepObsoleteStaging(admission?.stagingCutoffs);
    const completed: RendererAccountRetirement[] = [];
    for (const receipt of receipts) {
      if (receipt.pending) {
        removeRetiredBuckets(receipt);
        completed.push({ accountHash: receipt.accountHash, id: receipt.id });
      } else {
        const marker = rendererAccountRetirementKey(receipt.accountHash);
        if (window.localStorage.getItem(marker) !== receipt.id)
          window.localStorage.setItem(marker, receipt.id);
      }
      if (seen.get(receipt.accountHash) !== receipt.id) {
        refreshMountedBucket(receipt.accountHash);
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
    const pending = Promise.resolve(withAccountStorageLock(sync));
    void pending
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
        if (startedAt !== revision) {
          run();
        } else if (synced) {
          releaseStagingAccounts();
          options.ready();
        } else {
          retry = window.setTimeout(run, 1_000);
        }
      });
  };
  run();
  return {
    hear: (hash) => {
      revision += 1;
      holdStagingAccount(hash);
      run();
    },
    dispose: () => {
      disposed = true;
      if (retry !== null) window.clearTimeout(retry);
      stopTracking();
      releaseStagingAccounts();
    },
  };
}
