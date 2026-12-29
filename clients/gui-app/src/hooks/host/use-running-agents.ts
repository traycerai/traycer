import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  useEpicGetTaskContexts,
  type EpicTaskContexts,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export interface RunningAgent {
  readonly agentId: string;
  readonly title: string | null;
  readonly hostId: string | null;
}
export interface RunningTask {
  readonly epicId: string;
  readonly agents: ReadonlyArray<RunningAgent>;
}

export function useRunningAgents(): ReadonlyArray<RunningTask> {
  const byHost = useAgentActivityStore((state) => state.byHost);
  const refs = useMemo(() => {
    const tasks = new Map<string, Map<string, string | null>>();
    // A cloud stream reports the whole fleet. Only a local stream can
    // identify its own host as the machine running an agent.
    for (const hostId of Array.from(byHost.keys()).sort()) {
      const host = byHost.get(hostId);
      if (!host) continue;
      for (const [epicId, activity] of host.byEpic) {
        for (const agentId of activity.working) {
          const agents = tasks.get(epicId) ?? new Map<string, string | null>();
          agents.set(
            agentId,
            agents.get(agentId) ?? (host.servedBy === "local" ? hostId : null),
          );
          tasks.set(epicId, agents);
        }
      }
    }
    return Array.from(tasks, ([epicId, agents]) => ({ epicId, agents }));
  }, [byHost]);
  const epicIds = useMemo(() => refs.map((ref) => ref.epicId), [refs]);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );

  const { tasksById } = useEpicGetTaskContexts(epicIds, userId, {
    enabled: cloudAuthorized,
  });
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribeByHandle = new Map<OpenEpicStoreHandle, () => void>();
      const reconcileHandleSubscriptions = (): void => {
        const currentHandles = new Set<OpenEpicStoreHandle>();
        for (const ref of refs) {
          const handle = registry.peek(ref.epicId);
          if (handle === null || currentHandles.has(handle)) continue;
          currentHandles.add(handle);
          if (!unsubscribeByHandle.has(handle)) {
            unsubscribeByHandle.set(handle, handle.store.subscribe(listener));
          }
        }
        for (const [handle, unsubscribe] of unsubscribeByHandle) {
          if (currentHandles.has(handle)) continue;
          unsubscribe();
          unsubscribeByHandle.delete(handle);
        }
      };
      reconcileHandleSubscriptions();
      const unsubscribeRegistry = registry.subscribe(() => {
        reconcileHandleSubscriptions();
        listener();
      });
      return () => {
        unsubscribeRegistry();
        for (const unsubscribe of unsubscribeByHandle.values()) unsubscribe();
      };
    },
    [refs, registry],
  );

  const snapshot = useMemo(
    () => createAgentSnapshot(refs, registry, tasksById),
    [refs, registry, tasksById],
  );
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function createAgentSnapshot(
  refs: ReadonlyArray<{
    readonly epicId: string;
    readonly agents: ReadonlyMap<string, string | null>;
  }>,
  registry: OpenEpicSessionRegistry,
  tasksById: EpicTaskContexts["tasksById"],
): () => ReadonlyArray<RunningTask> {
  // Ignore transcript updates that leave the running agents unchanged.
  let key: string | undefined;
  let current: ReadonlyArray<RunningTask> = [];
  return () => {
    const next = refs.map(({ epicId, agents }) => {
      const chats = registry.peek(epicId)?.store.getState().chats.byId;
      const hosts = tasksById.get(epicId)?.chatHostIds;
      const soleHost = hosts?.length === 1 ? hosts[0] : null;
      return {
        epicId,
        agents: Array.from(agents, ([agentId, localHost]) => {
          const chat =
            chats && Object.hasOwn(chats, agentId) ? chats[agentId] : undefined;
          return {
            agentId,
            title: chat?.title || null,
            hostId: chat === undefined ? (soleHost ?? localHost) : chat.hostId,
          };
        }),
      };
    });
    const nextKey = JSON.stringify(next);
    if (key !== nextKey) {
      key = nextKey;
      current = next;
    }
    return current;
  };
}
