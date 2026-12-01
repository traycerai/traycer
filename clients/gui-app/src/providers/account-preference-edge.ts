import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  composerHarnessMemoryKey,
  composerRunSettingsKey,
  githubMentionFiltersKey,
  surfaceHostSelectionKey,
  worktreeIntentMemoryKey,
  worktreeIntentStagingKey,
} from "@/lib/persist";
import { worktreeIntentStagingKeyPrefix } from "@/lib/persist/keys";
import { retargetAccountPreferenceStore } from "@/lib/persist/account-preference-lifecycle";
import {
  accountPreferencesServedByMainProcess,
  bindAccountPreferences,
  boundAccountPreferences,
  forgetAccountPreferenceBuckets,
  installedAccountPreferences,
  removeLegacyAccountBuckets,
  resetAccountPreferenceStores,
  type AccountPreferenceTarget,
  subscribeAccountPreferenceRecord,
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
} from "@/lib/persist/preference-storage";
import { emitNamedAccountRetirement } from "@/lib/persist/named-account-retirement";
import { publishWorktreeStagingScope } from "@/lib/worktree/worktree-staging-lifetime";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  clearAndResetPersistedStore,
  deleteNamedPersistedBucket,
  type PersistLifecycleStore,
} from "@/lib/persist/zustand-persist-lifecycle";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useGithubMentionFilterStore } from "@/stores/composer/github-mention-filter-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

interface AccountStore {
  readonly nameOf: (bucket: string | null) => string;
  /** Point the store at the account's record, or at the signed-out bucket. */
  readonly retarget: (target: AccountPreferenceTarget | null) => void;
  /** Delete the record the store is on, and go back to the signed-out bucket (the web and the phone). */
  readonly leave: () => void;
  readonly rehydrate: () => void;
  readonly reset: () => void;
}

function accountStore<State>(input: {
  readonly store: PersistLifecycleStore<State>;
  readonly nameOf: (bucket: string | null) => string;
  /** The store was named by the email before account ids: its old bucket is adopted once. */
  readonly emailNamed: boolean;
}): AccountStore {
  const { store, nameOf } = input;
  return {
    nameOf,
    retarget: (target) => {
      const email = input.emailNamed ? (target?.legacyEmail ?? null) : null;
      retargetAccountPreferenceStore({
        store,
        name: nameOf(target?.accountId ?? null),
        // Never the anonymous bucket: a null email must not adopt shared state into an account.
        legacyName: email === null ? null : nameOf(email),
      });
    },
    leave: () => {
      clearAndResetPersistedStore({ store, anonymousName: nameOf(null) });
    },
    rehydrate: () => {
      void store.persist.rehydrate();
    },
    reset: () => {
      store.setState(store.getInitialState());
    },
  };
}

/** The stores that persist through `accountPreferenceStorage`. */
const ACCOUNT_STORES: readonly AccountStore[] = [
  accountStore({
    store: useComposerRunSettingsStore,
    nameOf: composerRunSettingsKey,
    emailNamed: true,
  }),
  accountStore({
    store: useComposerHarnessMemoryStore,
    nameOf: composerHarnessMemoryKey,
    emailNamed: true,
  }),
  accountStore({
    store: useWorktreeIntentMemoryStore,
    nameOf: worktreeIntentMemoryKey,
    emailNamed: true,
  }),
  // New with account ids: no email-named bucket was ever written.
  accountStore({
    store: useSurfaceHostSelectionStore,
    nameOf: surfaceHostSelectionKey,
    emailNamed: false,
  }),
  accountStore({
    store: useGithubMentionFilterStore,
    nameOf: githubMentionFiltersKey,
    emailNamed: true,
  }),
];

/**
 * What one auth projection asks of the binding. `held`: keep it, because an
 * interactive attempt is in flight, or the window signed out without naming
 * an account. Otherwise the account to bind (`null` for none). `retired` is
 * the display of a session that already ended: it rebinds, and on the web
 * and the phone it deletes that account's buckets. Desktop main owns the
 * durable deletion and publishes its completed retirement.
 */
type AccountProjection =
  | { readonly kind: "held" }
  | {
      readonly kind: "bind";
      readonly target: AccountPreferenceTarget | null;
      readonly retired: boolean;
    };

function forgetDepartingBuckets(target: AccountPreferenceTarget): void {
  try {
    forgetAccountPreferenceBuckets(target);
  } catch (error) {
    console.error("[preferences] could not remove the account's buckets", {
      error,
    });
  }
}

function projectAccount(state: AuthState): AccountProjection {
  if (state.status === "signing-in") return { kind: "held" };
  if (
    state.status === "signed-out" &&
    state.namedRetirementAccountId === null
  ) {
    return { kind: "held" };
  }
  if (!admitsLocalPlane(state.status)) {
    return {
      kind: "bind",
      target: null,
      retired: state.namedRetirementAccountId !== null,
    };
  }
  const accountId = state.profile?.userId ?? null;
  return {
    kind: "bind",
    target:
      accountId === null || accountId.length === 0
        ? null
        : // Only to name the account's old email-named buckets; NOT an identity.
          { accountId, legacyEmail: state.profile?.email ?? null },
    retired: false,
  };
}

function rebindAccount(
  state: AuthState,
  bound: AccountPreferenceTarget | null,
  started: boolean,
  onLaterEdge: () => void,
): void {
  const projection = projectAccount(state);
  if (projection.kind === "held") return;
  const next = projection.target;
  if ((bound?.accountId ?? null) === (next?.accountId ?? null)) return;
  const servedByMainProcess = accountPreferencesServedByMainProcess();
  // Before the rebind, so a load this window starts next cannot adopt the
  // departing account's Local Storage buckets.
  if (projection.retired && bound !== null && servedByMainProcess) {
    forgetDepartingBuckets(bound);
  }
  bindAccountPreferences(next);
  if (projection.retired && bound !== null && !servedByMainProcess) {
    for (const store of ACCOUNT_STORES) store.leave();
    removeLegacyAccountBuckets(bound);
  } else {
    for (const store of ACCOUNT_STORES) store.retarget(next);
  }
  if (started) onLaterEdge();
}

/**
 * The one edge that binds the per-account stores to the account the auth
 * store holds. It runs inside each auth store update, so every projection is
 * seen, however React batches the renders: A to B to A is three edges, each
 * a fresh binding.
 *
 * It compares against the account the preference backend holds, never a copy
 * of its own. Every rebinding is heard whole before the next projection: the
 * stores go back to their defaults at once and move to the new account's
 * bucket, or the signed-out one. A sign-out's records are deleted by the
 * credential owner. This edge rebinds the stores and handles local buckets,
 * including the old email-named ones. On the desktop the stores run in memory
 * until the main process's admission and this window's account agree and that admission's records
 * install. An install replaces what the stores held in memory, and a reset
 * (the two stopped agreeing, a clear, or a retirement of the account) puts
 * them back to their defaults; neither writes anything.
 *
 * `onLaterEdge` hears every rebinding after the one at start. Answers the
 * stop.
 */
export function startAccountPreferenceEdge(input: {
  readonly onLaterEdge: () => void;
}): () => void {
  const resetStores = (): void => {
    resetAccountPreferenceStores(() => {
      for (const store of ACCOUNT_STORES) store.reset();
    });
  };
  let started = false;
  const hear = (state: AuthState): void => {
    rebindAccount(state, boundAccountPreferences(), started, input.onLaterEdge);
  };
  const stopInstall = subscribeAccountPreferences(() => {
    if (!accountPreferencesServedByMainProcess()) return;
    if (installedAccountPreferences() === null) return;
    resetStores();
    for (const store of ACCOUNT_STORES) store.rehydrate();
  });
  const stopRecord = subscribeAccountPreferenceRecord((name) => {
    const accountId = installedAccountPreferences();
    if (accountId === null) return;
    const store = ACCOUNT_STORES.find(
      (entry) => entry.nameOf(accountId) === name,
    );
    if (store === undefined) return;
    resetAccountPreferenceStores(store.reset);
    store.rehydrate();
  });
  const stopReset = subscribeAccountPreferencesReset(resetStores);
  const stopAuth = useAuthStore.subscribe(hear);
  hear(useAuthStore.getState());
  started = true;
  return () => {
    stopAuth();
    stopReset();
    stopInstall();
    stopRecord();
  };
}

function discardRetiredLocalBuckets(
  accountId: string,
  legacyEmail: string | null,
): void {
  publishWorktreeStagingScope(accountId);
  emitNamedAccountRetirement(accountId);
  const stagingKeys = [worktreeIntentStagingKey(accountId)];
  if (legacyEmail !== null && legacyEmail !== accountId) {
    stagingKeys.push(worktreeIntentStagingKey(legacyEmail));
  }
  void withAccountStorageLock(() => {
    forgetDepartingBuckets({ accountId, legacyEmail });
    for (const key of stagingKeys) {
      try {
        deleteNamedPersistedBucket(key);
      } catch (error) {
        console.error("could not delete the retired staging bucket", error);
      }
    }
  });
}

/** A receipt names the same local buckets without making an auth transition. */
export function releaseRetiredAccountByHash(hash: string): void {
  const bound = boundAccountPreferences();
  const profile = useAuthStore.getState().profile;
  if (bound !== null && accountBucketHash(bound.accountId) === hash) {
    discardRetiredLocalBuckets(bound.accountId, bound.legacyEmail);
    return;
  }
  if (profile !== null && accountBucketHash(profile.userId) === hash) {
    discardRetiredLocalBuckets(profile.userId, profile.email);
    return;
  }

  const prefix = worktreeIntentStagingKeyPrefix();
  const matches = (key: string | null | undefined): string | null => {
    if (key === null || key === undefined || !key.startsWith(prefix))
      return null;
    const id = key.slice(prefix.length);
    return id !== "anon" && accountBucketHash(id) === hash ? id : null;
  };
  const mounted = matches(
    useWorktreeIntentStagingStore.persist.getOptions().name,
  );
  if (mounted !== null) {
    discardRetiredLocalBuckets(mounted, null);
    return;
  }
  try {
    const storage = window.localStorage;
    for (let i = 0; i < storage.length; i += 1) {
      const id = matches(storage.key(i));
      if (id === null) continue;
      discardRetiredLocalBuckets(id, null);
      return;
    }
  } catch (error) {
    console.error("could not locate the retired staging bucket", error);
  }
}

/**
 * Local half of a named retirement. Deletes that account's staging bucket
 * whether or not it is the mounted one. When this window is still on the
 * account, the stores go back to defaults and stay on its key. When it is
 * not, they leave the account. Desktop main owns the durable record deletion.
 */
export function releaseRetiredAccountLocally(
  target: AccountPreferenceTarget,
): void {
  const { accountId } = target;
  const bound = boundAccountPreferences();
  const sameAccount = bound?.accountId === accountId;
  const legacyEmail =
    target.legacyEmail ?? (sameAccount ? bound.legacyEmail : null);
  discardRetiredLocalBuckets(accountId, legacyEmail);
  if (!sameAccount) return;
  const state = useAuthStore.getState();
  const still =
    state.profile?.userId === accountId && admitsLocalPlane(state.status);
  if (still) {
    resetAccountPreferenceStores(() => {
      for (const store of ACCOUNT_STORES) store.reset();
    });
    return;
  }
  if (accountPreferencesServedByMainProcess()) {
    bindAccountPreferences(null);
    for (const store of ACCOUNT_STORES) store.retarget(null);
  } else {
    for (const store of ACCOUNT_STORES) store.leave();
    removeLegacyAccountBuckets(bound);
    bindAccountPreferences(null);
  }
  useAuthStore.getState().noteNamedRetirement(accountId);
}
