import {
  useCallback,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { TaskHome as Placement } from "@traycer/protocol/environment/environment-operations";
import {
  cachedTaskHomes,
  collectListedHomes,
  subscribeToCachedTaskIds,
} from "@/lib/cloud-epic-tasks-query/cache";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  cloudEpicTasksPageIdentityMatchesScope,
  useCloudEpicTasksPagesStore,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import {
  TaskEnvironmentContext,
  type TaskHome,
} from "./task-environment-context";
import { authorizedHomes } from "./authorized-homes";

const empty: readonly Placement[] = [];
function usePlacements(userId: string | null) {
  const client = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) =>
      userId === null
        ? () => undefined
        : subscribeToCachedTaskIds(client, userId, listener),
    [client, userId],
  );
  const snapshot = useCallback(
    () => (userId === null ? empty : cachedTaskHomes(client, userId)),
    [client, userId],
  );
  const first = useSyncExternalStore(subscribe, snapshot, snapshot);
  const pages = useCloudEpicTasksPagesStore((state) =>
    userId === null ? null : state.pagesByIdentity,
  );
  return useMemo(() => {
    if (!userId || !pages) return first;
    const all = [...first];
    for (const [key, batch] of Object.entries(pages)) {
      if (cloudEpicTasksPageIdentityMatchesScope(key, null, userId))
        for (const page of batch) collectListedHomes(page, all);
    }
    return all;
  }, [userId, first, pages]);
}

// A cached page can predate a Move. Compare revisions before filtering by
// membership, so losing the new home cannot resurrect the old one.
function matchHomes(joined: readonly TaskHome[], rows: readonly Placement[]) {
  const latest = new Map<string, Placement>();
  const unavailableTaskIds = new Set<string>();
  for (const item of rows) {
    const previous = latest.get(item.taskId);
    if (
      !previous ||
      BigInt(previous.homeRevision) < BigInt(item.homeRevision)
    ) {
      latest.set(item.taskId, item);
      unavailableTaskIds.delete(item.taskId);
    } else if (
      previous.homeRevision === item.homeRevision &&
      previous.homeEnvironmentId !== item.homeEnvironmentId
    ) {
      unavailableTaskIds.add(item.taskId);
    }
  }
  const byId = new Map(joined.map((row) => [row.id, row]));
  const byTask = new Map<string, TaskHome>();
  for (const [id, row] of latest) {
    const home = byId.get(row.homeEnvironmentId);
    if (!home) unavailableTaskIds.add(id);
    else if (!unavailableTaskIds.has(id)) byTask.set(id, home);
  }
  return { byTask, unavailableTaskIds };
}

export function LiveTaskEnvironments({ children }: { children: ReactNode }) {
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const teams = useAuthStore((state) => state.shareableTeams);
  const identity = useMemo(() => scopedIdentity(metadata), [metadata]);
  const placements = usePlacements(identity?.userId ?? null);
  const directory = useMemo(() => {
    if (!identity) return null;
    const joined = authorizedHomes(identity.directory, teams, identity.userId);
    return { joined, ...matchHomes(joined, placements) };
  }, [identity, teams, placements]);
  return (
    <TaskEnvironmentContext value={directory}>
      {children}
    </TaskEnvironmentContext>
  );
}
