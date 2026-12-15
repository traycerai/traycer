import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult } from "@tanstack/react-query";
import {
  HostRpcError,
  withHostRpcErrorBoundary,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import {
  hostClientUnavailableError,
  withHostMutationLifecycleBoundary,
} from "@/hooks/host/use-host-query";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicAgentActivityTiers } from "@/lib/epic-selectors";
import { useHostDirectory, type HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isUnknownHost } from "@/lib/host/constants";
import { toastFromHostError } from "@/lib/host-error-toast";
import { agentMutationKeys, hostQueryKeys } from "@/lib/query-keys";

/** One cascading stop the Workers list's Stop all sends, on its own host. */
export interface WorkerStopRoot {
  readonly agentId: string;
  /** The host the agent runs on; `null` when its record names none. */
  readonly hostId: string | null;
}

/**
 * The agents a stop of the chat `botId` with `cascade` reaches, less the chat
 * itself, as the fewest cascading stops that reach exactly them.
 *
 * A cascade from the chat stops every agent under it that is the person's own
 * (`owned`), at any depth, whoever's agents stand between: the host filters
 * the lineage node by node. A cascade from one of those agents does the same
 * under it, so each of the person's agents nearest the chat is one root, and
 * nothing under a root is sent again. An agent that is someone else's is never
 * a root; the person's own agents under it are. A root is sent only while
 * something it reaches is at work (`active`): stopping idle agents changes
 * nothing.
 */
export function workerStopRoots(input: {
  readonly botId: string;
  readonly childrenByParent: Readonly<Record<string, readonly string[]>>;
  readonly owned: (agentId: string) => boolean;
  readonly active: (agentId: string) => boolean;
}): ReadonlyArray<string> {
  const { childrenByParent, owned, active } = input;
  const childrenOf = (id: string): readonly string[] =>
    Object.hasOwn(childrenByParent, id) ? childrenByParent[id] : [];
  const visited = new Set<string>([input.botId]);
  // Whether a cascade from `id` reaches an agent at work: an agent of the
  // person's under it, at any depth, that is working.
  const reachesWork = (id: string): boolean => {
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || seen.has(current)) continue;
      seen.add(current);
      if (owned(current) && active(current)) return true;
      stack.push(...childrenOf(current));
    }
    return false;
  };
  const roots: string[] = [];
  const stack = [...childrenOf(input.botId)].reverse();
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || visited.has(current)) continue;
    visited.add(current);
    if (owned(current)) {
      if (reachesWork(current)) roots.push(current);
      continue;
    }
    stack.push(...[...childrenOf(current)].reverse());
  }
  return roots;
}

/** {@link workerStopRoots} for the chat `botId`, each with its host. */
export function useWorkerStopRoots(
  botId: string,
): ReadonlyArray<WorkerStopRoot> {
  const tree = useEpicStore((s) => s.tree);
  const chats = useEpicStore((s) => s.chats.byId);
  const tiers = useEpicAgentActivityTiers();
  return useMemo(
    () =>
      workerStopRoots({
        botId,
        childrenByParent: tree.childrenByParent,
        owned: (id) => Object.hasOwn(chats, id) && chats[id].ownedByViewer,
        active: (id) => tiers.has(id),
      }).map((agentId) => ({ agentId, hostId: chats[agentId].hostId })),
    [botId, tree.childrenByParent, chats, tiers],
  );
}

/**
 * The client a stop for an agent on `hostId` goes out on: the tab's own for
 * the tab's host, one dialed to the agent's host otherwise; `null` when there
 * is none to send it on.
 */
function clientForHost(
  hostId: string,
  tabHostId: string,
  tabClient: HostClient<HostRpcRegistry> | null,
  findEntry: (hostId: string) => HostDirectoryEntry | null,
): HostClient<HostRpcRegistry> | null {
  if (tabClient === null) return null;
  if (hostId === tabHostId) return tabClient;
  const entry = findEntry(hostId);
  if (entry === null) return null;
  return buildDialableHostClient(tabClient, entry);
}

interface StopWorkersInput {
  readonly epicId: string;
  readonly roots: ReadonlyArray<WorkerStopRoot>;
}

/**
 * Sends every root's cascading stop, each to its own host: the tab's own
 * client for the tab's host, a client dialed to the agent's host otherwise.
 * One mutation for the whole set, pending until every stop has answered, and
 * failed if any did, after all were tried. Each host that answered has its
 * agent list dropped.
 */
export function useStopWorkers(): UseMutationResult<
  void,
  HostRpcError,
  StopWorkersInput
> {
  const tabHostId = useTabHostId();
  const tabClient = useTabHostClient();
  const directory = useHostDirectory();
  const queryClient = useQueryClient();
  return useMutation(
    withHostMutationLifecycleBoundary("agent.stop", {
      mutationKey: agentMutationKeys.stop(),
      mutationFn: async (variables: StopWorkersInput): Promise<void> => {
        const results = await Promise.allSettled(
          variables.roots.map((root) =>
            withHostRpcErrorBoundary("agent.stop", () => {
              const hostId =
                root.hostId === null || isUnknownHost(root.hostId)
                  ? tabHostId
                  : root.hostId;
              const client = clientForHost(hostId, tabHostId, tabClient, (id) =>
                directory.findById(id),
              );
              if (client === null) {
                return Promise.reject(hostClientUnavailableError("agent.stop"));
              }
              return client
                .request("agent.stop", {
                  epicId: variables.epicId,
                  agentId: root.agentId,
                  cascade: true,
                })
                .then(() => hostId);
            }),
          ),
        );
        for (const result of results) {
          if (result.status !== "fulfilled") continue;
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(result.value, "agent.list"),
          });
        }
        const failure = results.find((result) => result.status === "rejected");
        if (failure !== undefined) throw failure.reason;
      },
      onError: (error: HostRpcError) =>
        toastFromHostError(error, "Couldn't stop every worker."),
    }),
  );
}
