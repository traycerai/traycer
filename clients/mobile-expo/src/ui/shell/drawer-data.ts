import { useEffect, useMemo, useState } from "react";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  taskListEnvironments,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { ComputerClient, Task } from "../../client";
import { taskEnvironments } from "../../live/directory/environments";
import {
  recentTasks,
  type RecentTasks,
  savedRecentTasks,
} from "../../live/directory/recent-tasks";
import { pinnedTasks } from "../../live/directory/pinned-tasks";
import { useReadable } from "../../live/directory/use-readable";
import { useFrame } from "./frame-context";
import type { DrawerTask } from "./sections";
import { fixed } from "./FrameWatch";

export interface DrawerData {
  readonly tasks: readonly DrawerTask[];
  readonly status: "loading" | "ready" | "failed";
  readonly more: "none" | "ready" | "loading";
  readonly environments: readonly TaskListEnvironmentOption[];
  readonly environmentsLoaded: boolean;
  readonly viewerId: string | null;
  readonly pinOrder: readonly string[];
  readonly refresh: () => Promise<void>;
  readonly loadMore: () => void;
}

const NO_DIRECTORY = fixed({
  environments: taskListEnvironments([], []),
  answered: false,
  viewerId: null,
});
const NO_PINS = fixed<{ readonly taskIds: readonly string[] } | null>(null);

/**
 * The account's recent tasks with the ones open on this phone among them, so
 * an open task is listed even when it is older than the first page.
 */
export function useDrawerData(): DrawerData {
  const { computer, userId, frame, trouble, retry } = useFrame();
  const live = computer?.remote ? computer : null;
  const saved = useMemo(
    () =>
      fixed<RecentTasks>({
        items: (userId ? savedRecentTasks(userId) : null) ?? [],
        status: "loading",
        error: null,
        complete: true,
        loadingMore: false,
        saved: true,
      }),
    [userId],
  );
  const source = useMemo(() => (live ? recentTasks(live) : null), [live]);
  const recent = useReadable<RecentTasks>(source ?? saved);
  const directory = useMemo(
    () => (live ? taskEnvironments(live) : null),
    [live],
  );
  const places = useReadable<{
    readonly environments: readonly TaskListEnvironmentOption[];
    readonly answered: boolean;
    readonly viewerId: string | null;
  }>(directory ?? NO_DIRECTORY);
  const pins = useReadable(
    useMemo(() => (live ? pinnedTasks(live) : NO_PINS), [live]),
  );
  const samples = useSampleTasks(computer);
  const tasks = useMemo(() => {
    const rows = new Map<string, DrawerTask>();
    for (const { task } of frame.tabs)
      rows.set(task.id, {
        row: rowOf(task, places.viewerId),
        pinned: task.pinned ?? false,
      });
    for (const task of samples)
      rows.set(task.id, {
        row: rowOf(task, null),
        pinned: task.pinned ?? false,
      });
    for (const item of recent.items)
      rows.set(item.row.id, { row: item.row, pinned: item.pinned ?? false });
    return [...rows.values()];
  }, [frame.tabs, recent.items, samples, places.viewerId]);
  return {
    tasks,
    status:
      computer && !live
        ? "ready"
        : recent.status === "loading" && tasks.length
          ? "ready"
          : trouble
            ? "failed"
            : recent.status,
    more: recent.complete ? "none" : recent.loadingMore ? "loading" : "ready",
    environments: places.environments,
    environmentsLoaded: places.answered,
    viewerId: places.viewerId ?? userId,
    pinOrder: useMemo(() => pins?.taskIds ?? [], [pins]),
    async refresh() {
      if (trouble) retry();
      await Promise.all([source?.refresh(), directory?.refresh()]);
    },
    loadMore: () => void source?.loadMore(),
  };
}

const madeRows = new WeakMap<
  Task,
  { readonly viewerId: string | null; readonly row: TaskListGroupInput }
>();
/** The same row for the same task, so that its line is not drawn again. */
function rowOf(task: Task, viewerId: string | null): TaskListGroupInput {
  const held = madeRows.get(task);
  if (held?.viewerId === viewerId) return held.row;
  const row = makeRow(task, viewerId);
  madeRows.set(task, { viewerId, row });
  return row;
}
function makeRow(task: Task, viewerId: string | null): TaskListGroupInput {
  if (task.placement) return { ...task.placement, title: task.title };
  return {
    id: task.id,
    taskType: "epic",
    title: task.title,
    recentAt: task.recentAt ?? task.updatedAt ?? 0,
    kind: task.kind ?? null,
    badgeColor: null,
    ownerEnvironmentId: undefined,
    syntheticPersonal: true,
    accessType: "direct",
    permissionRole: "owner",
    permissionUserId: viewerId ?? undefined,
    organizationId: undefined,
    creatorId: viewerId,
    homeLocal: false,
    localHostId: null,
    draft: false,
  };
}

const NO_TASKS: readonly Task[] = [];
function useSampleTasks(computer: ComputerClient | null) {
  const [tasks, setTasks] = useState(NO_TASKS);
  useEffect(() => {
    if (!computer || computer.remote) return;
    let active = true;
    void computer.tasks().then((rows) => {
      if (active) setTasks(rows);
    });
    return () => {
      active = false;
    };
  }, [computer]);
  return computer && !computer.remote ? tasks : NO_TASKS;
}

export function useIdentity(computer: ComputerClient | null) {
  const [user, setUser] = useState<AuthenticatedUser["user"] | null>(null);
  const reads = computer?.accountReads;
  useEffect(() => {
    if (!reads) return;
    let active = true;
    reads.user().then(
      (account) => {
        if (active) setUser(account.user);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [reads]);
  return user;
}
