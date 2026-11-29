import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  accountPreferencesServedByMainProcess,
  bindAccountPreferences,
  installedAccountPreferences,
  removeLegacyAccountBuckets,
  resetAccountPreferenceStores,
  type AccountPreferenceTarget,
  subscribeAccountPreferences,
  subscribeAccountPreferencesCleared,
} from "@/lib/persist/preference-storage";
import type { PersistLifecycleStore } from "@/lib/persist/zustand-persist-lifecycle";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useGithubMentionFilterStore } from "@/stores/composer/github-mention-filter-store";

interface AccountStore {
  readonly rehydrate: () => void;
  readonly reset: () => void;
}

function accountStore<State>(
  store: PersistLifecycleStore<State>,
): AccountStore {
  return {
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
  accountStore(useComposerRunSettingsStore),
  accountStore(useComposerHarnessMemoryStore),
  accountStore(useWorktreeIntentMemoryStore),
  accountStore(useSurfaceHostSelectionStore),
  accountStore(useGithubMentionFilterStore),
];

/** The longest a launch waits for the account's records before it shows the app. */
export const ACCOUNT_LAUNCH_WAIT_MS = 2_000;

export interface AccountPreferencesGateProps {
  readonly children: ReactNode;
}

/**
 * Keeps the per-account stores on the records of the account this window is
 * signed in as.
 *
 * At launch it shows nothing until those records install, for at most
 * `ACCOUNT_LAUNCH_WAIT_MS`; after that the app shows with the stores running
 * in memory until they do. After launch the app stays mounted through every
 * sign-in, switch and sign-out, as it always has; the stores start from their
 * defaults, and when the new account's records install they replace whatever
 * the stores held meanwhile.
 *
 * It sits below every lifecycle bridge, so its effects run before theirs: an
 * account switch drops the old account's records before the bridges retarget
 * the stores, and a sign-out lets go of them before the bridges delete the
 * bucket. It follows the same identity transitions the bridges do, so a
 * held sign-in attempt changes nothing here either. On the web and the phone
 * nothing is waited for.
 */
export function AccountPreferencesGate(
  props: AccountPreferencesGateProps,
): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // Only to name the account's old email-named buckets; NOT an identity.
  const legacyEmail = useAuthStore((state) => state.profile?.email ?? null);
  // The account the launch waits for; the first render already waits.
  const [launchAccount, setLaunchAccount] = useState<string | null>(() =>
    admitsLocalPlane(status) ? nonEmpty(userId) : null,
  );
  const bound = useRef<AccountPreferenceTarget | null>(null);
  const [launchWaitOver, setLaunchWaitOver] = useState(false);

  useEffect(() => {
    if (launchAccount === null) return;
    const timer = window.setTimeout(() => {
      setLaunchWaitOver(true);
    }, ACCOUNT_LAUNCH_WAIT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [launchAccount]);

  // Declared before the transition hook: its effect subscribes first, so it
  // hears the install that the bind below can start. The saved records
  // replace what the stores held in memory, edits made meanwhile included.
  useEffect(
    () =>
      subscribeAccountPreferences(() => {
        if (!accountPreferencesServedByMainProcess()) return;
        if (installedAccountPreferences() === null) return;
        resetAccountPreferenceStores(() => {
          for (const store of ACCOUNT_STORES) store.reset();
        });
        for (const store of ACCOUNT_STORES) store.rehydrate();
      }),
    [],
  );

  // A reset cleared the account's records: back to defaults, not to what the
  // stores held, and without writing the defaults back as records.
  useEffect(
    () =>
      subscribeAccountPreferencesCleared(() => {
        resetAccountPreferenceStores(() => {
          for (const store of ACCOUNT_STORES) store.reset();
        });
      }),
    [],
  );

  // Heard synchronously, inside the auth store's own update, so the old
  // account's pending install is cancelled at the identity edge, before any
  // component renders the new identity or a bridge sends a sign-out's
  // deletes. A direct switch also puts the stores back to their defaults, so
  // no commit shows the new account with the old one's picks. A held sign-in
  // attempt changes nothing. The transition below then binds and retargets
  // as usual.
  useEffect(
    () =>
      useAuthStore.subscribe((state) => {
        const shown = bound.current?.accountId ?? null;
        if (shown === null) return;
        if (
          state.status === "signed-out" &&
          state.signedOutCause === "retired"
        ) {
          bindAccountPreferences(null);
          return;
        }
        const next = admitsLocalPlane(state.status)
          ? nonEmpty(state.profile?.userId ?? null)
          : null;
        if (next === null || next === shown) return;
        bindAccountPreferences(null);
        resetAccountPreferenceStores(() => {
          for (const store of ACCOUNT_STORES) store.reset();
        });
      }),
    [],
  );

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      const accountId =
        transition.kind === "signedOut" ? null : nonEmpty(transition.userId);
      const target = accountId === null ? null : { accountId, legacyEmail };
      const previous = bound.current;
      bound.current = target;
      bindAccountPreferences(target);
      if (transition.kind === "signedOut" && previous !== null) {
        removeLegacyAccountBuckets(previous);
      }
      if (transition.kind !== "signedIn" || !transition.isInitialMount) {
        setLaunchAccount(null);
      }
    },
    [legacyEmail],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  const installed = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
  );
  // Local Storage serves every bucket at once: only the desktop waits.
  if (
    launchAccount !== null &&
    !launchWaitOver &&
    accountPreferencesServedByMainProcess() &&
    installed !== launchAccount
  ) {
    return null;
  }
  return <>{props.children}</>;
}

function nonEmpty(value: string | null): string | null {
  return value === null || value.length === 0 ? null : value;
}
