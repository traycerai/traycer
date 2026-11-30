import {
  composerHarnessMemoryKey,
  composerRunSettingsKey,
  githubMentionFiltersKey,
  surfaceHostSelectionKey,
  worktreeIntentMemoryKey,
  worktreeIntentStagingKey,
} from "@/lib/persist";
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
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
} from "@/lib/persist/preference-storage";
import { emitNamedAccountRetirement } from "@/lib/persist/named-account-retirement";
import {
  clearAndResetPersistedStore,
  deleteNamedPersistedBucket,
  type PersistLifecycleStore,
} from "@/lib/persist/zustand-persist-lifecycle";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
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

interface AccountStore {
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
 * and the phone it deletes that account's buckets. It does not ask the
 * desktop main process. The named retirement command did that.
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

/**
 * Accounts a named retirement has already deleted in this window. A later
 * display of signed-out finishes leaving that account. A signed-out that
 * never named one (a failed attempt, an unreadable store) is not in here,
 * so it leaves the binding where it was.
 */
const locallyRetiredAccounts = new Set<string>();

/** Whether a named retirement of `accountId` has already run in this window. */
export function accountWasNamedRetired(accountId: string): boolean {
  return locallyRetiredAccounts.has(accountId);
}

function leaveNamedAccount(
  bound: AccountPreferenceTarget,
  started: boolean,
  onLaterEdge: () => void,
): void {
  if (accountPreferencesServedByMainProcess()) {
    forgetDepartingBuckets(bound);
  }
  bindAccountPreferences(null);
  if (!accountPreferencesServedByMainProcess()) {
    for (const store of ACCOUNT_STORES) store.leave();
    removeLegacyAccountBuckets(bound);
  } else {
    for (const store of ACCOUNT_STORES) store.retarget(null);
  }
  useAuthStore.getState().noteNamedRetirement(bound.accountId);
  if (started) onLaterEdge();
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
 * named retirement command, which asks the main process and cannot throw
 * into the auth update. This edge only rebinds. On the web and the phone the
 * stores' own buckets go with that same command, the old email-named ones
 * included. On the desktop the stores run in memory until the main process's
 * admission and this window's account agree and that admission's records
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
    const bound = boundAccountPreferences();
    // The named command deleted this account while the window was still on
    // it. The committed sign-out is display; this is the leave it completes.
    if (
      state.status === "signed-out" &&
      state.namedRetirementAccountId === null &&
      bound !== null &&
      locallyRetiredAccounts.has(bound.accountId)
    ) {
      leaveNamedAccount(bound, started, input.onLaterEdge);
      return;
    }
    rebindAccount(state, bound, started, input.onLaterEdge);
  };
  const stopInstall = subscribeAccountPreferences(() => {
    if (!accountPreferencesServedByMainProcess()) return;
    if (installedAccountPreferences() === null) return;
    resetStores();
    for (const store of ACCOUNT_STORES) store.rehydrate();
  });
  const stopReset = subscribeAccountPreferencesReset(resetStores);
  const stopAuth = useAuthStore.subscribe(hear);
  hear(useAuthStore.getState());
  started = true;
  return () => {
    stopAuth();
    stopReset();
    stopInstall();
  };
}

/**
 * Local half of a named retirement. Deletes that account's staging bucket
 * whether or not it is the mounted one. When this window is still on the
 * account, the stores go back to defaults and stay on its key. When it is
 * not, they leave the account. Desktop record deletion is the caller's IPC.
 */
export function releaseRetiredAccountLocally(accountId: string): void {
  locallyRetiredAccounts.add(accountId);
  emitNamedAccountRetirement(accountId);
  try {
    deleteNamedPersistedBucket(worktreeIntentStagingKey(accountId));
  } catch (error) {
    // A storage fault here must not skip the sign-out publication.
    console.error("could not delete the retired staging bucket", error);
  }
  const bound = boundAccountPreferences();
  if (bound?.accountId !== accountId) return;
  const state = useAuthStore.getState();
  const still =
    state.profile?.userId === accountId && admitsLocalPlane(state.status);
  if (still) {
    forgetAccountPreferenceBuckets(bound);
    resetAccountPreferenceStores(() => {
      for (const store of ACCOUNT_STORES) store.reset();
    });
    const stagingKey = worktreeIntentStagingKey(accountId);
    if (
      useWorktreeIntentStagingStore.persist.getOptions().name === stagingKey
    ) {
      useWorktreeIntentStagingStore.setState(
        useWorktreeIntentStagingStore.getInitialState(),
      );
    }
    return;
  }
  if (accountPreferencesServedByMainProcess()) {
    forgetAccountPreferenceBuckets(bound);
    bindAccountPreferences(null);
    for (const store of ACCOUNT_STORES) store.retarget(null);
  } else {
    for (const store of ACCOUNT_STORES) store.leave();
    removeLegacyAccountBuckets(bound);
    bindAccountPreferences(null);
  }
  useAuthStore.getState().noteNamedRetirement(accountId);
}
