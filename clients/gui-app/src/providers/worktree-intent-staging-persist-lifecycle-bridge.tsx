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
        deleteNamedPersistedBucket(worktreeIntentStagingKey(accountId));
        const state = useAuthStore.getState();
        const still =
          state.profile?.userId === accountId && admitsLocalPlane(state.status);
        if (!still) return;
        useWorktreeIntentStagingStore.setState(
          useWorktreeIntentStagingStore.getInitialState(),
        );
      }),
    [],
  );

  return <>{props.children}</>;
}
