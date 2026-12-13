import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostBinding } from "@/lib/host";
import { hostLabelAtSentenceStart } from "@/lib/host/host-name";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import {
  computerGroupName,
  taskListEnvironments,
  type TaskListEnvironmentOption,
  type TaskListLocalHost,
} from "./task-list-grouping";

/** Stable while the directory has not answered, so the memo below holds. */
const EMPTY_DIRECTORY: readonly EnvironmentDescriptorV11[] = [];

const NO_LOCAL_HOSTS: readonly TaskListLocalHost[] = [];

/**
 * The list's environments: Personal, each team, and a group for each computer
 * that keeps tasks only on itself. The app's host has its group always, so a
 * computer-only task can be started there with none open; any other computer
 * has one while the list files a task under it. Each computer's group goes by
 * that host's directory label, as the host pickers name it, and as a host's
 * heading does "The host" while it has none; two computers of one name are
 * still two groups.
 */
export function useTaskListEnvironments(): readonly TaskListEnvironmentOption[] {
  return useTaskListEnvironmentsRead().environments;
}

function useConfirmedTeamsWhileLoading(
  environments: readonly TaskListEnvironmentOption[],
  answered: boolean,
): readonly TaskListEnvironmentOption[] {
  const viewerId = useAuthStore((state) => state.profile?.userId ?? null);
  const teams = useAuthStore((state) => state.shareableTeams);
  const drafts = useLandingDraftStore((state) =>
    answered || viewerId === null || teams.length === 0 ? null : state.drafts,
  );
  const sent = useHostLocalTasksStore((state) =>
    !answered && state.accountId === viewerId ? state.teamEnvironmentIds : null,
  );
  return useMemo(() => {
    if (drafts === null) return environments;
    // A provisional selection inherits the team option's directory id.
    // Keep it even if the draft that supplied it closes before the read
    // finishes. Only current memberships can supply an option.
    const known = new Map(sent);
    for (const draft of drafts) {
      const { intro } = draft;
      if (
        intro?.accountId === viewerId &&
        intro.environment.bucket === "team" &&
        intro.environment.ownerId !== null &&
        isOpenLandingDraft(draft)
      ) {
        known.set(intro.environment.ownerId, intro.environment.id);
      }
    }
    const options: TaskListEnvironmentOption[] = [];
    for (const { teamId, slug } of teams) {
      const id = known.get(teamId);
      if (id !== undefined) {
        options.push({
          id,
          directoryId: id,
          ownerId: teamId,
          bucket: "team",
          label: slug,
          hostId: null,
        });
      }
    }
    if (options.length === 0) return environments;
    return [...environments.slice(0, 1), ...options, ...environments.slice(1)];
  }, [drafts, environments, sent, teams, viewerId]);
}

/** The list's environments, and how far the directory behind them has got. */
export interface TaskListEnvironmentsRead {
  readonly environments: readonly TaskListEnvironmentOption[];
  /** The directory has answered: Personal and the teams are the real ones. */
  readonly answered: boolean;
}

/** {@link useTaskListEnvironments}, with where its directory read stands. */
export function useTaskListEnvironmentsRead(): TaskListEnvironmentsRead {
  const query = useEnvironmentListQuery(true);
  const directory = query.data?.environments ?? EMPTY_DIRECTORY;
  const appHostId = useEffectiveHostId();
  const filedHostIds = useHostLocalTasksStore(
    (state) => state.localGroupHostIds,
  );
  const hostIds = useMemo(
    () =>
      appHostId === null
        ? filedHostIds
        : [appHostId, ...filedHostIds.filter((id) => id !== appHostId)],
    [appHostId, filedHostIds],
  );
  const localHosts = useHostNames(hostIds);
  const listed = useMemo(
    () => taskListEnvironments(directory, localHosts),
    [directory, localHosts],
  );
  const answered = query.data !== undefined;
  const environments = useConfirmedTeamsWhileLoading(listed, answered);
  return useMemo(() => ({ environments, answered }), [environments, answered]);
}

/**
 * Each of `hostIds` with its name from the host directory, which is held
 * offline too: the rows `useHostDirectoryEntry` reads, watched as it watches
 * them. Each name is its own entry, whatever it contains.
 */
function useHostNames(
  hostIds: ReadonlyArray<string>,
): readonly TaskListLocalHost[] {
  const directory = useHostBinding()?.directory ?? null;
  const held = useRef<readonly TaskListLocalHost[]>(NO_LOCAL_HOSTS);
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (directory === null) return () => undefined;
      const unsubscribeRows = hostIds.map((hostId) =>
        subscribeHostRowChanged(hostId, onChange),
      );
      const subscription = directory.onChange(() => {
        onChange();
      });
      return () => {
        subscription.dispose();
        for (const unsubscribe of unsubscribeRows) unsubscribe();
      };
    },
    [directory, hostIds],
  );
  // The same list while no name has changed, so an unchanged directory reads
  // as the same snapshot.
  const getSnapshot = useCallback(() => {
    const next = hostIds.map((hostId) => ({
      hostId,
      label: hostLabelAtSentenceStart(
        computerGroupName(directory?.findById(hostId)?.label ?? null, hostId),
      ),
    }));
    if (sameLocalHosts(held.current, next)) return held.current;
    held.current = next;
    return next;
  }, [directory, hostIds]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function sameLocalHosts(
  left: readonly TaskListLocalHost[],
  right: readonly TaskListLocalHost[],
): boolean {
  return (
    left.length === right.length &&
    left.every((host, index) => {
      const other = right.at(index);
      return host.hostId === other?.hostId && host.label === other.label;
    })
  );
}
