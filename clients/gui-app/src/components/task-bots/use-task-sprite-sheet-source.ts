import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  groupInputFromTask,
  resolveCloudEnvironmentPlacement,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useTaskListing } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { useTaskListEnvironmentsRead } from "@/components/layout/tabs/side-strip/use-task-list-environments";
import { spriteSheetGridOf } from "@traycer/protocol/host/environment/sprite-sheets";
import { SPRITE_SHEETS_LIST_METHOD } from "@/hooks/environment/use-sprite-sheet-queries";
import { useSpriteSheetReadHosts } from "@/hooks/environment/use-sprite-sheet-read-hosts";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useTaskSessionHostId } from "@/hooks/epics/use-task-session-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import {
  loadSpriteSheetImage,
  readSpriteSheetImage,
  subscribeSpriteSheetImages,
} from "@/lib/task-bots/sprite-sheet-images";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_TASK_IDS: readonly string[] = [];

/** Where a task's sprite sheets are read from. */
export interface TaskSpriteSheetSource {
  readonly client: HostClient<HostRpcRegistry> | null;
  /** The computer the sheets are asked of; `null` while none is ready. */
  readonly hostId: string | null;
  /** The task's environment; `null` until one is known. */
  readonly environmentId: string | null;
  /** Whether that computer lists sheets for the environment. */
  readonly supported: boolean;
}

/** A sheet whose image this app holds: how it is cut and where to draw it from. */
export interface LoadedSpriteSheet {
  readonly columns: number;
  readonly rows: number;
  readonly url: string;
}

/**
 * The environment `row`'s task is in. The task list's section key is not
 * one: its Personal section has a key of its own, so only a real environment
 * id is answered.
 */
function taskEnvironmentId(
  row: TaskListGroupInput,
  environments: readonly TaskListEnvironmentOption[],
  viewerId: string | null,
  directoryLoaded: boolean,
): string | null {
  const owner = row.ownerEnvironmentId ?? "";
  if (owner.length > 0) return owner;
  return resolveCloudEnvironmentPlacement(
    {
      ownerEnvironmentId: row.ownerEnvironmentId,
      accessType: row.accessType,
      permissionRole: row.permissionRole,
      permissionUserId: row.permissionUserId,
      organizationId: row.organizationId,
    },
    environments,
    viewerId,
    directoryLoaded,
  ).directoryId;
}

/**
 * The computer and environment task `taskId`'s sprite sheets come from: the
 * computer serving its open session, else the one this app follows, and the
 * environment that owns the task, else the one the task list files it under.
 * The task list's own row answers where it speaks for the task; that
 * computer is asked about the task only when it does not.
 */
export function useTaskSpriteSheetSource(
  taskId: string | null,
): TaskSpriteSheetSource {
  const client = useHostClientForHostId(useTaskSessionHostId(taskId ?? ""));
  const { hostId } = useReactiveHostReadiness(client);
  const listing = useTaskListing();
  const { environments, answered } = useTaskListEnvironmentsRead();
  const listedRow =
    taskId !== null &&
    (hostId === listing.listHostId || listing.cloudHomedIds.has(taskId))
      ? (listing.listed.get(taskId) ?? null)
      : null;
  const asked = useMemo(
    () =>
      taskId === null || hostId === null || listedRow !== null
        ? NO_TASK_IDS
        : [taskId],
    [hostId, listedRow, taskId],
  );
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const read = useEpicGetTaskContextsForClient(
    client,
    asked,
    listing.viewerId,
    { enabled: cloudAuthorized },
  );
  const answer =
    taskId !== null && read.resolutionsById.has(taskId)
      ? (read.tasksById.get(taskId) ?? null)
      : null;
  // With no computer to say otherwise, the task list's row of that id stands.
  const row =
    listedRow ??
    (answer === null ? null : groupInputFromTask(answer)) ??
    (taskId === null ? null : (listing.listed.get(taskId) ?? null));
  const environmentId =
    row === null
      ? null
      : taskEnvironmentId(row, environments, listing.viewerId, answered);
  const supported = useHostSupportsMethod(hostId, {
    method: SPRITE_SHEETS_LIST_METHOD,
    environmentId,
  });
  return { client, hostId, environmentId, supported };
}

/**
 * Sheet `fileName` of task `taskId`'s environment once its image is held,
 * else `null`: no task, a name that is no sheet's, or no copy anywhere. The
 * name says how the sheet is cut; every mark drawing from one sheet shares
 * one image.
 */
export function useTaskSpriteSheet(
  taskId: string | null,
  fileName: string,
): LoadedSpriteSheet | null {
  const { environmentId } = useTaskSpriteSheetSource(taskId);
  const hosts = useSpriteSheetReadHosts(taskId, environmentId);
  return useEnvironmentSpriteSheet(environmentId, fileName, hosts);
}

/**
 * Sheet `fileName` of environment `environmentId` once its image is held,
 * read from `hosts`; `null` as {@link useTaskSpriteSheet} is.
 */
export function useEnvironmentSpriteSheet(
  environmentId: string | null,
  fileName: string,
  hosts: readonly HostClient<HostRpcRegistry>[],
): LoadedSpriteSheet | null {
  const grid = useMemo(() => spriteSheetGridOf(fileName), [fileName]);
  const wantedIn = grid === null ? null : environmentId;
  const readImage = useCallback(
    () => (wantedIn === null ? null : readSpriteSheetImage(wantedIn, fileName)),
    [fileName, wantedIn],
  );
  const image = useSyncExternalStore(
    subscribeSpriteSheetImages,
    readImage,
    readImage,
  );
  useEffect(() => {
    if (wantedIn !== null) void loadSpriteSheetImage(wantedIn, fileName, hosts);
  }, [fileName, hosts, wantedIn]);
  const url = image?.url ?? null;
  return useMemo(
    () =>
      grid === null || url === null
        ? null
        : { columns: grid.columns, rows: grid.rows, url },
    [grid, url],
  );
}
