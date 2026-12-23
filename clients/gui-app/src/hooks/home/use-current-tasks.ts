import { useMemo, useState } from "react";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  buildHistoryItemsFromTasks,
  EMPTY_LOCAL_HOMED_TASK_IDS,
} from "@/components/home/data/home-page.data";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicGetTaskContexts } from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  isHostUnsupportedError,
  useEpicListPinned,
  useEpicListPinnedPeerId,
} from "@/hooks/epic/use-epic-list-pinned-query";
import { useLocalHomedOpenTaskRows } from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useOpenTabEpicIds } from "@/hooks/home/use-open-tab-epic-ids";
import { useRecentLocalHomes } from "@/hooks/home/use-optimistic-activity-history-items";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import {
  historyPageFromAddress,
  withHistoryRowPeer,
} from "@/lib/history-composition/history-row-peer";
import {
  groupCurrentTasks,
  type CurrentTaskGroups,
} from "@/lib/home/current-tasks";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import {
  rereadAgentActivity,
  useActivityFleetCoverage,
  type ActivityFleetCoverage,
} from "@/stores/agent-activity-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useWorkingEpicIds } from "@/stores/use-working-epic-ids";

interface CurrentTaskPins {
  readonly fetchedItems: readonly HistoryItem[];
  readonly pinnedItems: readonly HistoryItem[];
  readonly userId: string | null;
  readonly listPeerId: string | null;
  readonly pinnedPeerId: string | null;
  readonly pinnedListServed: boolean;
  readonly pinsComplete: boolean;
  readonly isPending: boolean;
}

interface CurrentTaskHydrationInput {
  readonly fetchedItems: readonly HistoryItem[];
  readonly workingEpicIds: ReadonlySet<string>;
  readonly openEpicIds: readonly string[];
  readonly userId: string | null;
  readonly nowMs: number;
}

export interface CurrentTasks {
  readonly groups: CurrentTaskGroups;
  /**
   * The tasks the side task list has a row for: this window's open tabs and
   * the account's pins, where the host serves a list of them.
   */
  readonly sideListEpicIds: ReadonlySet<string>;
  readonly userId: string | null;
  readonly listPeerId: string | null;
  readonly pinnedPeerId: string | null;
  readonly pinsComplete: boolean;
  readonly activityCoverage: ActivityFleetCoverage;
  readonly isPending: boolean;
  /** Asks again for what is running: the activity plane and failed reads. */
  readonly retryActivity: () => void;
}

export function useCurrentTasks(): CurrentTasks {
  const [nowMs] = useState(() => Date.now());
  const pins = useCurrentTaskPins(nowMs);
  const workingEpicIds = useWorkingEpicIds();
  const openEpicIds = useOpenTabEpicIds();
  const servingPeerHostId = useServingPeerHostId();
  const hydration = useCurrentTaskHydration({
    fetchedItems: pins.fetchedItems,
    workingEpicIds,
    openEpicIds,
    userId: pins.userId,
    nowMs,
  });
  const items = useMemo(
    () => deduplicateItems([...hydration.items, ...pins.fetchedItems]),
    [hydration.items, pins.fetchedItems],
  );
  const itemsWithCurrentHome = useRecentLocalHomes(
    items,
    pins.userId,
    servingPeerHostId,
  );
  const pinnedItemsWithCurrentHome = useRecentLocalHomes(
    pins.pinnedItems,
    pins.userId,
    servingPeerHostId,
  );
  const groups = useMemo(
    () =>
      groupCurrentTasks(
        itemsWithCurrentHome,
        workingEpicIds,
        openEpicIds,
        pinnedItemsWithCurrentHome,
      ),
    [
      itemsWithCurrentHome,
      openEpicIds,
      pinnedItemsWithCurrentHome,
      workingEpicIds,
    ],
  );
  const { pinnedItems, pinnedListServed } = pins;
  const sideListEpicIds = useMemo(
    () =>
      new Set([
        ...openEpicIds,
        ...(pinnedListServed ? pinnedItems.map((item) => item.epicId) : []),
      ]),
    [openEpicIds, pinnedItems, pinnedListServed],
  );
  const activityCoverage = useActivityFleetCoverage();
  return {
    groups,
    sideListEpicIds,
    userId: pins.userId,
    listPeerId: pins.listPeerId,
    pinnedPeerId: pins.pinnedPeerId,
    pinsComplete: pins.pinsComplete,
    activityCoverage:
      activityCoverage === "fleet" && hydration.hasOwnerReadError
        ? "partial"
        : activityCoverage,
    isPending: pins.isPending || hydration.isFetching,
    retryActivity: () => {
      rereadAgentActivity();
      hydration.refetchOwnerReads();
    },
  };
}

function useCurrentTaskPins(nowMs: number): CurrentTaskPins {
  const cloudTasks = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  const viewerUserId = useCloudChatViewerId();
  const pinnedQuery = useEpicListPinned();
  const pinnedPeerId = useEpicListPinnedPeerId();
  const firstPage = cloudTasks.query.data;
  const { hostId } = cloudTasks;
  const userId =
    cloudTasks.currentUserId ?? (viewerUserId.length > 0 ? viewerUserId : null);
  const pinnedUnsupported =
    pinnedQuery.isError && isHostUnsupportedError(pinnedQuery.error);

  const firstItems = useMemo(() => {
    if (firstPage === undefined || hostId === null) return [];
    return buildHistoryItemsFromTasks(
      historyPageFromAddress(firstPage, hostId).tasks,
      nowMs,
      userId,
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );
  }, [hostId, userId, firstPage, nowMs]);

  const pinnedItems = useMemo(() => {
    if (pinnedUnsupported) {
      return firstItems.filter((item) => item.isPinned);
    }
    const data = pinnedQuery.data;
    if (data === undefined || pinnedPeerId === null) return [];
    return buildHistoryItemsFromTasks(
      data.tasks.map((task) => withHistoryRowPeer(task, pinnedPeerId)),
      nowMs,
      userId,
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );
  }, [
    firstItems,
    nowMs,
    pinnedPeerId,
    pinnedQuery.data,
    pinnedUnsupported,
    userId,
  ]);

  const fetchedItems = useMemo(
    () => deduplicateItems([...firstItems, ...pinnedItems]),
    [firstItems, pinnedItems],
  );

  const status = resolveCurrentTaskPinsStatus({
    initialLegRefused: cloudTasks.initialLegRefused,
    cloudPagePending: cloudTasks.isCloudPagePending,
    firstPage,
    firstPagePending: cloudTasks.query.isPending,
    firstPagePlaceholder: cloudTasks.query.isPlaceholderData,
    viewerUserId,
    pinnedUnsupported,
    pinnedPending: pinnedQuery.isPending,
    pinnedPlaceholder: pinnedQuery.isPlaceholderData,
    pinnedSuccess: pinnedQuery.isSuccess,
    pinnedError: pinnedQuery.isError,
  });

  return {
    fetchedItems,
    pinnedItems,
    userId,
    listPeerId: hostId,
    pinnedPeerId: pinnedUnsupported ? hostId : pinnedPeerId,
    pinnedListServed: !pinnedUnsupported,
    ...status,
  };
}

function resolveCurrentTaskPinsStatus(input: {
  readonly initialLegRefused: boolean;
  readonly cloudPagePending: boolean;
  readonly firstPage:
    | {
        readonly completeness?: {
          readonly cloudPage?: string;
          readonly localRows?: string;
        };
      }
    | undefined;
  readonly firstPagePending: boolean;
  readonly firstPagePlaceholder: boolean;
  readonly viewerUserId: string;
  readonly pinnedUnsupported: boolean;
  readonly pinnedPending: boolean;
  readonly pinnedPlaceholder: boolean;
  readonly pinnedSuccess: boolean;
  readonly pinnedError: boolean;
}): { readonly pinsComplete: boolean; readonly isPending: boolean } {
  const firstPagePending =
    input.cloudPagePending ||
    (!input.initialLegRefused &&
      (input.firstPagePending || input.firstPagePlaceholder));
  if (input.pinnedUnsupported) {
    return {
      pinsComplete: isFirstPagePinsComplete(input),
      isPending: firstPagePending,
    };
  }
  const pinnedWaiting =
    input.viewerUserId.length > 0 &&
    !input.pinnedError &&
    (input.pinnedPending || input.pinnedPlaceholder);
  return {
    pinsComplete:
      input.pinnedSuccess && !input.pinnedPlaceholder && !input.pinnedError,
    isPending: firstPagePending || pinnedWaiting,
  };
}

function isFirstPagePinsComplete(input: {
  readonly initialLegRefused: boolean;
  readonly cloudPagePending: boolean;
  readonly firstPage:
    | {
        readonly completeness?: {
          readonly cloudPage?: string;
          readonly localRows?: string;
        };
      }
    | undefined;
  readonly firstPagePlaceholder: boolean;
}): boolean {
  if (
    input.initialLegRefused ||
    input.cloudPagePending ||
    input.firstPage === undefined ||
    input.firstPagePlaceholder
  ) {
    return false;
  }
  const completeness = input.firstPage.completeness;
  return (
    completeness?.cloudPage !== "unavailable" &&
    completeness?.localRows !== "truncated" &&
    completeness?.localRows !== "suppressed-unprovable-filter"
  );
}

function useCurrentTaskHydration(input: CurrentTaskHydrationInput): {
  readonly items: readonly HistoryItem[];
  readonly isFetching: boolean;
  readonly hasOwnerReadError: boolean;
  readonly refetchOwnerReads: () => void;
} {
  const localRows = useLocalHomedOpenTaskRows(input.openEpicIds, input.userId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const hydrationIds = useMemo(() => {
    const fetchedEpicIds = new Set(
      input.fetchedItems.map((item) => item.epicId),
    );
    return [...new Set([...input.workingEpicIds, ...input.openEpicIds])]
      .filter(
        (epicId) =>
          !fetchedEpicIds.has(epicId) && !localRows.hostIds.has(epicId),
      )
      .sort();
  }, [
    input.fetchedItems,
    input.openEpicIds,
    input.workingEpicIds,
    localRows.hostIds,
  ]);
  const taskContexts = useEpicGetTaskContexts(hydrationIds, input.userId, {
    enabled: cloudAuthorized,
  });
  const items = useMemo(
    () => [
      ...buildHistoryItemsFromTasks(
        localRows.tasks.flatMap(({ task, hostId }) =>
          task.home === "local" &&
          localRows.hostIds.get(task.epic?.light?.id ?? "") === hostId
            ? [withHistoryRowPeer(task, hostId)]
            : [],
        ),
        input.nowMs,
        input.userId,
        EMPTY_LOCAL_HOMED_TASK_IDS,
      ).map((item) => ({
        ...item,
        hostId: localRows.hostIds.get(item.epicId),
      })),
      ...buildHistoryItemsFromTasks(
        [...taskContexts.tasksById.values()],
        input.nowMs,
        input.userId,
        taskContexts.localHomedTaskIds,
      ),
    ],
    [
      input.nowMs,
      input.userId,
      taskContexts.localHomedTaskIds,
      taskContexts.tasksById,
      localRows.tasks,
      localRows.hostIds,
    ],
  );
  return {
    items,
    isFetching: taskContexts.isFetching || localRows.isFetching,
    hasOwnerReadError: localRows.hasError,
    refetchOwnerReads: localRows.refetchFailed,
  };
}

function deduplicateItems(items: readonly HistoryItem[]): HistoryItem[] {
  const byId = new Map<string, HistoryItem>();
  for (const item of items) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()];
}
