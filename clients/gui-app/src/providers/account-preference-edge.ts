import {
  composerHarnessMemoryKey,
  composerRunSettingsKey,
  githubMentionFiltersKey,
  surfaceHostSelectionKey,
  worktreeIntentMemoryKey,
} from "@/lib/persist";
import { retargetAccountPreferenceStore } from "@/lib/persist/account-preference-lifecycle";
import {
  accountPreferencesServedByMainProcess,
  bindAccountPreferences,
  boundAccountPreferences,
  installedAccountPreferences,
  removeLegacyAccountBuckets,
  resetAccountPreferenceStores,
  retireAccountPreferences,
  type AccountPreferenceTarget,
  subscribeAccountPreferences,
  subscribeAccountPreferencesReset,
} from "@/lib/persist/preference-storage";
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
 * interactive attempt is in flight, or the window signed out on any cause but
 * `retired`, and the identity is still on disk. Otherwise the account to bind
 * (`null` for none), and whether the identity left (`retired`), which deletes
 * the account's records. An `unverified` identity is the same account, still
 * bound.
 */
type AccountProjection =
  | { readonly kind: "held" }
  | {
      readonly kind: "bind";
      readonly target: AccountPreferenceTarget | null;
      readonly retired: boolean;
    };

function projectAccount(state: AuthState): AccountProjection {
  if (state.status === "signing-in") return { kind: "held" };
  if (state.status === "signed-out" && state.signedOutCause !== "retired") {
    return { kind: "held" };
  }
  if (!admitsLocalPlane(state.status)) {
    return { kind: "bind", target: null, retired: true };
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
 * The one edge that binds the per-account stores to the account the auth
 * store holds. It runs inside each auth store update, so every projection is
 * seen, however React batches the renders: A to B to A is three edges, each
 * a fresh binding.
 *
 * It compares against the account the preference backend holds, never a copy
 * of its own. Every rebinding is heard whole before the next projection: the
 * stores go back to their defaults at once and move to the new account's
 * bucket, or the signed-out one. A sign-out deletes the account this window
 * is leaving, as every window always has, whoever signed out: on the desktop
 * through `retireAccountPreferences`, which asks the main process and cannot
 * throw into the auth update; on the web and the phone through the stores'
 * own buckets, the old email-named ones included. On the desktop the stores
 * run in memory until the main process's admission and this window's account
 * agree and that admission's records install. An install replaces what the
 * stores held in memory, and a reset (the two stopped agreeing, a clear, or a
 * retirement of the account) puts them back to their defaults; neither
 * writes anything.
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
    const projection = projectAccount(state);
    if (projection.kind === "held") return;
    const bound = boundAccountPreferences();
    const next = projection.target;
    if ((bound?.accountId ?? null) === (next?.accountId ?? null)) return;
    const servedByMainProcess = accountPreferencesServedByMainProcess();
    // Before the rebind, so a load this window starts next cannot adopt the
    // departing account's Local Storage buckets.
    if (projection.retired && bound !== null && servedByMainProcess) {
      retireAccountPreferences(bound);
    }
    bindAccountPreferences(next);
    if (projection.retired && bound !== null && !servedByMainProcess) {
      for (const store of ACCOUNT_STORES) store.leave();
      removeLegacyAccountBuckets(bound);
    } else {
      for (const store of ACCOUNT_STORES) store.retarget(next);
    }
    if (started) input.onLaterEdge();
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
