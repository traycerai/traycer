import { useCallback, useEffect, type ReactNode } from "react";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { worktreeIntentStagingKey } from "@/lib/persist";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { subscribeNamedAccountRetirement } from "@/lib/persist/named-account-retirement";
import {
  clearAndResetPersistedStore,
  deleteNamedPersistedBucket,
  retargetPersistedStore,
} from "@/lib/persist/zustand-persist-lifecycle";

export interface WorktreeIntentStagingPersistLifecycleBridgeProps {
  readonly children: ReactNode;
}

/** Accounts whose staging bucket a retirement already removed. */
const retiredStagingKeys = new Set<string>();

function dropRetiredStaging(accountId: string): void {
  const key = worktreeIntentStagingKey(accountId);
  retiredStagingKeys.add(key);
  try {
    deleteNamedPersistedBucket(key);
  } catch (error) {
    // The retirement fan-out still has to reach the other subscribers.
    console.error("could not delete the retired staging bucket", error);
  }
}

function resetMountedStaging(accountId: string): void {
  const key = worktreeIntentStagingKey(accountId);
  // The mounted name can still be the previous account: a display change and
  // this event land in one turn, before the retarget effect runs.
  if (useWorktreeIntentStagingStore.persist.getOptions().name !== key) return;
  useWorktreeIntentStagingStore.setState(
    useWorktreeIntentStagingStore.getInitialState(),
  );
}

export function WorktreeIntentStagingPersistLifecycleBridge(
  props: WorktreeIntentStagingPersistLifecycleBridgeProps,
): ReactNode {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // Only to name the pre-userId key for one-time adoption; NOT an identity.
  const legacyEmail = useAuthStore((state) => state.profile?.email ?? null);

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      if (
        transition.kind === "signedIn" ||
        transition.kind === "userSwitched"
      ) {
        retargetPersistedStore({
          store: useWorktreeIntentStagingStore,
          name: worktreeIntentStagingKey(transition.userId),
          // Never the anonymous bucket: a null email must not adopt shared state into an account.
          legacyName:
            legacyEmail === null ? null : worktreeIntentStagingKey(legacyEmail),
        });
        // Retarget writes the initial document when the key is empty. A
        // retirement that landed before the retarget must stay empty.
        const retired = worktreeIntentStagingKey(transition.userId);
        if (!retiredStagingKeys.has(retired)) return;
        try {
          deleteNamedPersistedBucket(retired);
        } catch (error) {
          console.error("could not delete the retired staging bucket", error);
        }
        return;
      }
      // signedOut: wipe the current user's bucket and reset to anonymous. Staged
      // intent carries local paths, so it must not survive a user switch on a
      // shared install.
      clearAndResetPersistedStore({
        store: useWorktreeIntentStagingStore,
        anonymousName: worktreeIntentStagingKey(null),
      });
    },
    [legacyEmail],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  useEffect(
    () =>
      subscribeNamedAccountRetirement((accountId) => {
        // The event's account, read here, not a later look at the store: a
        // display change can land in the same turn and move `userId`.
        dropRetiredStaging(accountId);
        const state = useAuthStore.getState();
        const still =
          state.profile?.userId === accountId && admitsLocalPlane(state.status);
        if (!still) return;
        resetMountedStaging(accountId);
      }),
    [],
  );

  return <>{props.children}</>;
}
