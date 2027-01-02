import { invalidateListAfterMutation } from "@/lib/list-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { RemoveHostFetchResult } from "@traycer-clients/shared/auth/remove-host";
import type { DeregisterHostFetchResult } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { authMutationKeys, authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import { useRunnerHost } from "@/providers/use-runner-host";

interface HostRemovalMutationContext {
  readonly auth: AuthService | null;
  readonly directory: HostDirectoryService | null;
  readonly userId: string | null;
}

/**
 * Turns the discriminated result into "done" or a user-facing `Error`.
 *
 * `not-found` resolves rather than throwing, and that is deliberate. The route
 * answers 404 only when the host has no row or another account owns it; a host
 * this account already removed, from this window or another, answers 200. The
 * button is offered only for a host in this account's own list, so a 404 means
 * another account now holds the computer, as when a different person signed in
 * on it after the list was read. The user's intent — "this host should not be
 * on my account" — already holds, so reporting a failure would be false.
 * `revoked` is the one refusal that must be said out loud: a revoked row is a
 * dead tombstone, not a benign removal.
 */
function unwrapDeregisterHostResult(result: DeregisterHostFetchResult): void {
  if (result.kind === "ok" || result.kind === "not-found") {
    return;
  }
  if (result.kind === "revoked") {
    throw new Error("This host was revoked and can't be removed this way.");
  }
  if (result.kind === "unauthorized") {
    throw new Error("Sign in again to try that.");
  }
  throw new Error("Couldn't reach Traycer to remove this host.");
}

function unwrapRemoveHostResult(result: RemoveHostFetchResult): void {
  switch (result.kind) {
    case "ok":
      return;
    case "not-found":
      throw new Error(
        "Nothing was removed. This computer isn't in your own account.",
      );
    case "sandbox":
      throw new Error(
        "Nothing was removed. This is a sandbox: destroy it instead.",
      );
    case "unauthorized":
      throw new Error("Sign in again to try that.");
    case "network-error":
      throw new Error("Couldn't reach Traycer to remove this host.");
  }
}

/**
 * "Remove from account" — `POST /api/v3/hosts/:hostId/deregister`, scoped to
 * one host so concurrent removals never share a pending state.
 *
 * A registry-only write: no route to the machine is required and nothing is
 * uninstalled. The computer stays out of the account, even while it runs and
 * holds its sign-in, until a sign-in made on that computer after the removal;
 * the sign-in service decides that, not the client.
 */
export function useDeregisterHostFromAccount(
  hostId: string,
): UseMutationResult<void, Error, void, HostRemovalMutationContext> {
  return useHostRemovalMutation(hostId, {
    mutationKey: authMutationKeys.deregisterHostFromAccount(hostId),
    writeName: "hosts.deregister",
    remove: async (auth) =>
      unwrapDeregisterHostResult(await auth.deregisterHostFromAccount(hostId)),
  });
}

/**
 * "Remove for good" — `DELETE /api/v3/hosts/:hostId`. The computer signs out,
 * and a later sign-in on it makes a new one.
 */
export function useRemoveHostForGood(
  hostId: string,
): UseMutationResult<void, Error, void, HostRemovalMutationContext> {
  return useHostRemovalMutation(hostId, {
    mutationKey: authMutationKeys.removeHostForGood(hostId),
    writeName: "hosts.remove",
    remove: async (auth) =>
      unwrapRemoveHostResult(await auth.removeHostForGood(hostId)),
  });
}

/**
 * `hostId` is bound at HOOK level, and the caller arms the confirmation against
 * the same captured id, so a scope change cannot re-point a removal that is
 * already in flight.
 *
 * On success BOTH caches are refreshed, and it takes both: the settings list is
 * a union of the registry query and the runtime directory's independently
 * cached entries (`buildHostScopeOptions`), so invalidating the registry alone
 * leaves the removed host on screen as a directory-only row until the
 * directory's own ~15s poll. The whole visible effect of this action is its
 * absence, so a row that survives the success toast reads as a failed removal.
 */
function useHostRemovalMutation(
  hostId: string,
  removal: {
    readonly mutationKey: readonly unknown[];
    readonly writeName: string;
    readonly remove: (auth: AuthService) => Promise<void>;
  },
): UseMutationResult<void, Error, void, HostRemovalMutationContext> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  // A SHELL capability, deliberately not the authority client - see
  // `lib/host/fleet-refresh.ts`.
  const runnerHost = useRunnerHost();

  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: removal.mutationKey,
    onMutate: (): HostRemovalMutationContext => ({
      auth: binding === null ? null : binding.auth,
      directory: binding === null ? null : binding.directory,
      userId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
    mutationFn: (_variables: void, write: WritePress) =>
      onWritePress(
        write,
        removal.writeName,
        "Couldn't remove this host.",
        async (): Promise<void> => {
          if (binding === null) {
            throw new Error("Sign in to remove this host.");
          }
          await removal.remove(binding.auth);
        },
      ),
    onSuccess: (_data, _variables, context) => {
      // Arm-time captures, not the live binding: a scope change during the
      // request must not re-point either refresh at another host's caches.
      void context.directory?.refresh();
      // Renderer state alone is not enough (F6): the selection authority
      // derives `effectiveHostId` from ITS OWN fleet, in the desktop main
      // process, and would keep deriving onto the host just removed. Only the
      // SUCCESS path announces it - a failed removal removed nothing,
      // so main's copy is not stale and a refresh there would be noise.
      requestFleetRefresh(runnerHost);
      if (context.auth === null) {
        return;
      }
      queryClient.removeQueries({
        queryKey: authQueryKeys.claimPlacement(
          context.auth,
          context.userId,
          hostId,
        ),
        exact: true,
      });
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHosts(context.auth, context.userId),
      });
    },
    onSettled: () => refreshComputerPlacementReads(queryClient, hostId),
    onError: (error) => toastFromAuthError(error, "Couldn't remove this host."),
  });
}
