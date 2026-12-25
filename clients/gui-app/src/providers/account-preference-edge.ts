import {
  composerHarnessMemoryKey,
  composerRunSettingsKey,
  githubMentionFiltersKey,
  historySearchKey,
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
  subscribeAccountPreferenceRecord,
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
} from "@/lib/persist/preference-storage";
import { publishWorktreeStagingScope } from "@/lib/worktree/worktree-staging-lifetime";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  clearAndResetPersistedStore,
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
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { forgetKeptLocal } from "@/stores/settings/one-plan-move-store";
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
  /**
   * The store merges a served record over what its window shows, so a new
   * record or an install rehydrates it without a reset first.
   */
  readonly mergesServedRecord: boolean;
}

function accountStore<State>(input: {
  readonly store: PersistLifecycleStore<State>;
  readonly nameOf: (bucket: string | null) => string;
  /** The store was named by the email before account ids: its old bucket is adopted once. */
  readonly emailNamed: boolean;
  readonly mergesServedRecord: boolean;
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
    mergesServedRecord: input.mergesServedRecord,
  };
}

/** The stores that persist through `accountPreferenceStorage`. */
const ACCOUNT_STORES: readonly AccountStore[] = [
  accountStore({
    store: useHistorySearchStore,
    nameOf: historySearchKey,
    emailNamed: false,
    mergesServedRecord: false,
  }),
  accountStore({
    store: useComposerRunSettingsStore,
    nameOf: composerRunSettingsKey,
    emailNamed: true,
    mergesServedRecord: false,
  }),
  accountStore({
    store: useComposerHarnessMemoryStore,
    nameOf: composerHarnessMemoryKey,
    emailNamed: true,
    mergesServedRecord: false,
  }),
  accountStore({
    store: useWorktreeIntentMemoryStore,
    nameOf: worktreeIntentMemoryKey,
    emailNamed: true,
    mergesServedRecord: false,
  }),
  // New with account ids: no email-named bucket was ever written.
  accountStore({
    store: useSurfaceHostSelectionStore,
    nameOf: surfaceHostSelectionKey,
    emailNamed: false,
    mergesServedRecord: false,
  }),
  accountStore({
    store: useGithubMentionFilterStore,
    nameOf: githubMentionFiltersKey,
    emailNamed: true,
    mergesServedRecord: false,
  }),
  // Pending picks: an email-named bucket of these is declined, as on main.
  // Its merge keeps this window's transient slots and dispatch marks.
  accountStore({
    store: useWorktreeIntentStagingStore,
    nameOf: worktreeIntentStagingKey,
    emailNamed: false,
    mergesServedRecord: true,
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
 * Puts the stores on the account the desktop's first script bound before they
 * existed, once the auth store names an account; answers whether it has. On
 * the same account no rebinding would move them.
 */
function followEarlyBinding(
  state: AuthState,
  early: AccountPreferenceTarget,
): boolean {
  const projection = projectAccount(state);
  if (projection.kind === "held") return false;
  if (projection.target?.accountId === early.accountId) {
    for (const store of ACCOUNT_STORES) store.retarget(projection.target);
  }
  return true;
}

let runningEdges = 0;
const edgeSubscribers = new Set<() => void>();

function countRunningEdges(change: 1 | -1): void {
  runningEdges += change;
  for (const subscriber of edgeSubscribers) subscriber();
}

export function subscribeAccountPreferenceEdge(
  listener: () => void,
): () => void {
  edgeSubscribers.add(listener);
  return () => {
    edgeSubscribers.delete(listener);
  };
}

/** Whether an edge keeps the stores on the account the preferences hold. */
export function accountPreferenceEdgeRuns(): boolean {
  return runningEdges > 0;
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
  let early = accountPreferencesServedByMainProcess()
    ? boundAccountPreferences()
    : null;
  const hear = (state: AuthState): void => {
    if (early !== null && followEarlyBinding(state, early)) early = null;
    rebindAccount(state, boundAccountPreferences(), started, input.onLaterEdge);
  };
  const stopInstall = subscribeAccountPreferences(() => {
    if (!accountPreferencesServedByMainProcess()) return;
    if (installedAccountPreferences() === null) return;
    resetAccountPreferenceStores(() => {
      for (const store of ACCOUNT_STORES)
        if (!store.mergesServedRecord) store.reset();
    });
    for (const store of ACCOUNT_STORES) store.rehydrate();
  });
  const stopRecord = subscribeAccountPreferenceRecord((name) => {
    const accountId = installedAccountPreferences();
    if (accountId === null) return;
    const store = ACCOUNT_STORES.find(
      (entry) => entry.nameOf(accountId) === name,
    );
    if (store === undefined) return;
    if (!store.mergesServedRecord) resetAccountPreferenceStores(store.reset);
    store.rehydrate();
  });
  const stopReset = subscribeAccountPreferencesReset(resetStores);
  const stopAuth = useAuthStore.subscribe(hear);
  hear(useAuthStore.getState());
  started = true;
  countRunningEdges(1);
  return () => {
    stopAuth();
    stopReset();
    stopInstall();
    stopRecord();
    countRunningEdges(-1);
  };
}

interface PreparedEdge {
  onLaterEdge: () => void;
  readonly stop: () => void;
}

/** The edge started before the first drawing, until the gate takes it. */
let preparedEdge: PreparedEdge | null = null;

export function prepareAccountPreferenceEdge(): void {
  const edge = { onLaterEdge: (): void => undefined };
  const stop = startAccountPreferenceEdge({
    onLaterEdge: () => edge.onLaterEdge(),
  });
  preparedEdge = Object.assign(edge, { stop });
}

export function takeAccountPreferenceEdge(input: {
  readonly onLaterEdge: () => void;
}): () => void {
  if (preparedEdge === null) return startAccountPreferenceEdge(input);
  const edge = preparedEdge;
  preparedEdge = null;
  edge.onLaterEdge = input.onLaterEdge;
  return edge.stop;
}

function discardRetiredLocalBuckets(
  accountId: string,
  legacyEmail: string | null,
): void {
  publishWorktreeStagingScope(accountId);
  void withAccountStorageLock(() => {
    forgetDepartingBuckets({ accountId, legacyEmail });
    // Staging is not adopted from its email-named bucket, so the bucket list
    // above does not name it; a sign-out still leaves none behind.
    if (legacyEmail === null || legacyEmail === accountId) return;
    try {
      window.localStorage.removeItem(worktreeIntentStagingKey(legacyEmail));
    } catch (error) {
      console.error("[preferences] could not remove the staging bucket", {
        error,
      });
    }
  });
}

/**
 * Local half of a named retirement. Deletes that account's buckets whether
 * or not they are the mounted ones. When this window is still on the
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
  forgetKeptLocal(accountId);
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
