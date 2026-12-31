import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { withHostMutationErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { withHostMutationLifecycleBoundary } from "@/hooks/host/use-host-query";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useHostClient,
  useHostDirectory,
  type HostRpcRegistry,
} from "@/lib/host";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { hostQueryKeys, terminalMutationKeys } from "@/lib/query-keys";
import {
  landingTabRefKey,
  landingTerminalPendingKills,
  useLandingPanelStore,
  type LandingPanelTabIdentity,
} from "@/stores/home/landing-panel-store";

export interface LandingTerminalKillVariables {
  readonly hostId: string;
  readonly sessionId: string;
}

/**
 * Host-routed kill mutation used by the panel's durable tombstone lifecycle.
 * The tab's bound host is resolved at mutation time; it never falls through to
 * a newly selected app-default host.
 */
export function useLandingTerminalKill(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "terminal.kill">,
  HostRpcError,
  LandingTerminalKillVariables
> {
  const queryClient = useQueryClient();
  const defaultClient = useHostClient();
  const directory = useHostDirectory();

  return useMutation(
    withHostMutationLifecycleBoundary("terminal.kill", {
      mutationKey: terminalMutationKeys.kill(),
      mutationFn: (variables) =>
        withHostMutationErrorBoundary("terminal.kill", () => {
          const client = clientForLandingTerminal(
            defaultClient,
            directory.findById(variables.hostId),
          );
          if (client === null) {
            return Promise.reject(hostClientUnavailableError("terminal.kill"));
          }
          return client.request("terminal.kill", {
            sessionId: variables.sessionId,
          });
        }),
      onSuccess: (response, variables) => {
        // Clear only the terminal tombstone after acknowledgement. A false
        // kill can precede a pending create under the same client-chosen ID.
        // Keep the tombstone and retry with backoff. The unmounted tile can
        // miss a failed create or early exit, so the recovery bridge bounds
        // missing-session answers with PENDING_CREATE_KILL_ANSWER_BUDGET.
        const identity: LandingPanelTabIdentity = {
          kind: "terminal",
          hostId: variables.hostId,
          sessionId: variables.sessionId,
        };
        const key = landingTabRefKey(identity);
        const stillPendingCreate = landingTerminalPendingKills(
          useLandingPanelStore.getState().pendingKills,
        ).some(
          (pending) =>
            landingTabRefKey(pending) === key && pending.pendingCreate,
        );
        if (!(!response.killed && stillPendingCreate)) {
          useLandingPanelStore.getState().clearPendingKill(identity);
        }
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            variables.hostId,
            "terminal.list",
          ),
        });
      },
    }),
  );
}

function clientForLandingTerminal(
  defaultClient: HostClient<HostRpcRegistry>,
  entry: HostDirectoryEntry | null,
): HostClient<HostRpcRegistry> | null {
  if (entry === null) return null;
  // The app-default client resolves its endpoint on every retry. Always use a
  // transient client pinned to the tab host, even when that host is selected,
  // so a host switch during backoff can never redirect a destructive RPC.
  return buildDialableHostClient(defaultClient, entry);
}
