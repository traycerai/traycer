import { toast } from "sonner";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRpcError,
  type RequestOfMethod,
  type RequiredHostMethodVersion,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { hostQueryKeys, worktreeMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";

export interface SetRepoScriptsMutationContext {
  readonly hostId: string | null;
}

export type SetRepoScriptsVariables = RequestOfMethod<
  HostRpcRegistry,
  "worktree.setRepoScripts"
> & {
  /** Send nothing to a host that would not check `requireWorktreeRoot`. */
  readonly refuseOlderHost: boolean;
};

export const SCRIPTS_CHANGED =
  "The scripts changed since you opened this window. Copy your text, then close and open it again.";

/** The first host version that checks `requireWorktreeRoot`. */
const WORKTREE_ROOT_CHECK: RequiredHostMethodVersion = {
  method: "worktree.setRepoScripts",
  version: { major: 1, minor: 1 },
};

// Scripts ride pre-epic workspace summaries and the host worktrees list
// (`WorktreeHostEntry.scripts`, which the Environment footer prefills an
// existing worktree from), so a save must refresh both so the next read
// reflects the edit. So must a save refused because they changed.
const SET_REPO_SCRIPTS_INVALIDATIONS: ReadonlyArray<
  keyof HostRpcRegistry & string
> = ["worktree.listByWorkspacePaths", "worktree.listAllForHost"];

/**
 * Persists per-repo setup/teardown scripts to `<repoRoot>/.traycer/environment.json`
 * on an EXPLICIT host client (built via `useHostClientFor` /
 * `useTabHostClient` / the active-host binding). The Environment chip passes
 * `epicId: ""` pre-epic - the host resolver is authn-only for the empty epic
 * and editor-gated for a real one - so the same call shape works on the landing
 * page and in an epic.
 *
 * A `null` client makes the mutation a rejecting no-op, matching the other
 * `*For` worktree hooks - `useHostMutation`'s own `client === null` guard
 * covers it.
 */
export function useWorktreeSetRepoScriptsFor(
  client: HostClient<HostRpcRegistry> | null,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "worktree.setRepoScripts">,
  HostRpcError,
  SetRepoScriptsVariables,
  SetRepoScriptsMutationContext
> {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "worktree.setRepoScripts",
    SetRepoScriptsMutationContext,
    SetRepoScriptsVariables
  >({
    client,
    method: "worktree.setRepoScripts",
    mapVariables: ({ refuseOlderHost: _, ...request }) => request,
    requiredHostMethodVersion: (variables) =>
      variables.refuseOlderHost ? WORKTREE_ROOT_CHECK : null,
    options: {
      mutationKey: worktreeMutationKeys.setRepoScripts(),
      onMutate: () => ({
        hostId: client === null ? null : client.getActiveHostId(),
      }),
      onSuccess: (data, _variables, mutationContext) => {
        if (data.reason === "changed") {
          toast.error(SCRIPTS_CHANGED);
        } else if (!data.updated) {
          toast.error("Couldn't save the scripts.");
          return;
        } else {
          Analytics.getInstance().track(AnalyticsEvent.SetupScriptsSaved, {
            script_count: [_variables.setup, _variables.teardown].filter(
              (script) =>
                Object.values(script).some(
                  (command) => command !== null && command.trim().length > 0,
                ),
            ).length,
          });
        }
        if (mutationContext.hostId === null) return;
        for (const method of SET_REPO_SCRIPTS_INVALIDATIONS) {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(mutationContext.hostId, method),
          });
        }
      },
      onError: (error) => {
        if (error instanceof HostMethodVersionUnsatisfiedError) {
          toast.error(
            "Update Traycer on the computer with this worktree to save its scripts.",
          );
          return;
        }
        toastFromHostError(error, "Couldn't save the scripts.");
      },
    },
  });
}
