import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  groupInputFromTask,
  resolveCloudEnvironmentPlacement,
  type TaskListEnvironmentOption,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useTaskListing } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { useTaskListEnvironmentsRead } from "@/components/layout/tabs/side-strip/use-task-list-environments";
import {
  spriteSheetGridOf,
  type EnvironmentSpriteSheetsListResponse,
} from "@traycer/protocol/host/environment/sprite-sheets";
import {
  SPRITE_SHEETS_LIST_METHOD,
  SPRITE_SHEET_ABSENT,
  SPRITE_SHEET_UNLISTED,
  useSpriteSheetReadQuery,
  useSpriteSheetsListQuery,
} from "@/hooks/environment/use-sprite-sheet-queries";
import { useSpriteSheetReadHosts } from "@/hooks/environment/use-sprite-sheet-read-hosts";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useTaskSessionHostId } from "@/hooks/epics/use-task-session-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import {
  readHeldSpriteSheet,
  restoreSpriteSheetImage,
  subscribeSpriteSheetImages,
  type HeldSpriteSheet,
  type SpriteSheetReadVerdict,
} from "@/lib/task-bots/sprite-sheet-images";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_TASK_IDS: readonly string[] = [];
const NOTHING_HELD: HeldSpriteSheet = { image: null, restored: false };

/**
 * What one computer says of a sheet. `passed`: it serves no copy or did not
 * answer, so the next is asked. `held`: the image this app holds is its.
 * `gone`: it has no such sheet. `waiting`: it has not said yet.
 */
type SheetAnswer = "waiting" | "held" | "gone" | "passed";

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
 * The hash a computer's list gives sheet `fileName`, or that it holds none,
 * or says nothing; `null` while the list is out. A list that failed after an
 * answer keeps the answer: losing the hash would read the whole image again.
 */
function listedAsOf(
  lists: boolean,
  list: SingleHostQueryResult<EnvironmentSpriteSheetsListResponse>,
  fileName: string,
): string | null {
  if (!lists || list.data?.outcome === "not_served") {
    return SPRITE_SHEET_UNLISTED;
  }
  if (list.data !== undefined) {
    return (
      list.data.sheets.find((sheet) => sheet.fileName === fileName)?.sha256 ??
      SPRITE_SHEET_ABSENT
    );
  }
  return list.isError ? SPRITE_SHEET_UNLISTED : null;
}

function answerOfRead(
  read: SingleHostQueryResult<SpriteSheetReadVerdict>,
): SheetAnswer {
  if (read.isError) return "passed";
  switch (read.data?.outcome) {
    case undefined:
      return "waiting";
    case "not_served":
      return "passed";
    case "not_found":
      return "gone";
    case "read":
      return "held";
  }
}

/**
 * Reads the image again when the answer kept for it is no longer the image
 * held: another computer's image, or another account's sign-out, took its
 * place. Once for each image that displaced it, or two computers holding
 * different copies would take the image from each other without end.
 * `listedAs` is `null` while the image is not being read.
 */
function useReadAgainWhenDisplaced(
  read: SingleHostQueryResult<SpriteSheetReadVerdict>,
  listedAs: string | null,
  heldSha256: string | null,
): void {
  const outdated =
    listedAs !== null &&
    read.data?.outcome === "read" &&
    read.data.sha256 !== heldSha256 &&
    !read.isFetching;
  const displaced = outdated ? `${listedAs}\n${heldSha256 ?? ""}` : null;
  const readAgain = read.refetch;
  const readAgainFor = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (displaced === null || readAgainFor.current.has(displaced)) return;
    readAgainFor.current.add(displaced);
    void readAgain({ cancelRefetch: false });
  }, [displaced, readAgain]);
}

/** Whether `answer` is the image of the hash the list gives the sheet. */
function contradicts(
  answer: SpriteSheetReadVerdict | undefined,
  listedAs: string,
): boolean {
  if (listedAs === SPRITE_SHEET_UNLISTED || listedAs === SPRITE_SHEET_ABSENT) {
    return false;
  }
  return (
    answer?.outcome === "not_found" ||
    (answer?.outcome === "read" && answer.sha256 !== listedAs)
  );
}

/**
 * Reads the image again when its answer is not the image of the listed
 * hash and was taken before a list, answered at `listedAt`, that still
 * gives that hash: the sheet changed and changed back between the two.
 * Once for each such list. `listedAs` is `null` while the image is not
 * being read.
 */
function useReadAgainWhenContradicted(
  read: SingleHostQueryResult<SpriteSheetReadVerdict>,
  listedAs: string | null,
  listedAt: number,
): void {
  const contradicted =
    listedAs !== null &&
    !read.isFetching &&
    contradicts(read.data, listedAs) &&
    read.dataUpdatedAt < listedAt;
  const readAgain = read.refetch;
  const reconciledFor = useRef<number | null>(null);
  useEffect(() => {
    if (!contradicted || reconciledFor.current === listedAt) return;
    reconciledFor.current = listedAt;
    void readAgain({ cancelRefetch: false });
  }, [contradicted, listedAt, readAgain]);
}

/**
 * What `client`'s computer says of a sheet once it is `asked`. The hash its
 * list gives the sheet is followed while a mark is drawn, and the image is
 * read only when that hash is not the held image's: a sheet changed or
 * removed elsewhere is drawn anew without reading every image on a timer. A
 * computer whose list says nothing is asked for the image itself.
 */
function useSpriteSheetOn(
  client: HostClient<HostRpcRegistry> | null,
  sheet: {
    readonly environmentId: string | null;
    readonly fileName: string;
    /** The hash of the image this app holds of it; `null` for none known. */
    readonly heldSha256: string | null;
  },
  asked: boolean,
): SheetAnswer {
  const { environmentId, fileName, heldSha256 } = sheet;
  const { hostId } = useReactiveHostReadiness(client);
  const lists = useHostSupportsMethod(hostId, {
    method: SPRITE_SHEETS_LIST_METHOD,
    environmentId,
  });
  const list = useSpriteSheetsListQuery(
    client,
    environmentId,
    asked && lists,
    true,
  );
  const listedAs = listedAsOf(lists, list, fileName);
  const drawn = listedAs !== null && listedAs === heldSha256;
  const reading = asked && listedAs !== null && !drawn;
  const read = useSpriteSheetReadQuery(
    client,
    { environmentId, fileName, listedAs: listedAs ?? SPRITE_SHEET_UNLISTED },
    reading,
  );
  useReadAgainWhenDisplaced(read, reading ? listedAs : null, heldSha256);
  useReadAgainWhenContradicted(
    read,
    reading ? listedAs : null,
    list.dataUpdatedAt,
  );
  if (!asked || listedAs === null) return "waiting";
  if (client === null) return "passed";
  return drawn ? "held" : answerOfRead(read);
}

/**
 * Sheet `fileName` of environment `environmentId` once its image is held,
 * else `null` as {@link useTaskSpriteSheet} is. The copy kept on this device
 * is drawn first, and is all there is with no computer to ask. Then `hosts`
 * are asked in order, at most three and one at a time: a computer that
 * serves no copy or fails to answer passes the question on, and any other
 * answer is the answer. Marks naming the same sheet share each read.
 */
export function useEnvironmentSpriteSheet(
  environmentId: string | null,
  fileName: string,
  hosts: readonly HostClient<HostRpcRegistry>[],
): LoadedSpriteSheet | null {
  const grid = useMemo(() => spriteSheetGridOf(fileName), [fileName]);
  const wantedIn = grid === null ? null : environmentId;
  const readHeld = useCallback(
    () =>
      wantedIn === null
        ? NOTHING_HELD
        : readHeldSpriteSheet(wantedIn, fileName),
    [fileName, wantedIn],
  );
  const held = useSyncExternalStore(
    subscribeSpriteSheetImages,
    readHeld,
    readHeld,
  );
  useEffect(() => {
    if (wantedIn !== null) void restoreSpriteSheetImage(wantedIn, fileName);
  }, [fileName, wantedIn]);
  // No computer is asked before the kept copy is known: its hash decides
  // whether the image has to be read at all.
  const asked = wantedIn !== null && held.restored;
  const heldSha256 = held.image?.sha256 ?? null;
  const sheet = { environmentId: wantedIn, fileName, heldSha256 };
  const first = useSpriteSheetOn(hosts.at(0) ?? null, sheet, asked);
  const second = useSpriteSheetOn(
    hosts.at(1) ?? null,
    sheet,
    asked && first === "passed",
  );
  const third = useSpriteSheetOn(
    hosts.at(2) ?? null,
    sheet,
    asked && first === "passed" && second === "passed",
  );
  const gone =
    [first, second, third].find((answer) => answer !== "passed") === "gone";
  const url = gone ? null : (held.image?.url ?? null);
  return useMemo(
    () =>
      grid === null || url === null
        ? null
        : { columns: grid.columns, rows: grid.rows, url },
    [grid, url],
  );
}
