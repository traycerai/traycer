import { useMemo } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { replaceMovedChatTabs } from "@/hooks/chats/use-chat-continue-here";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useTaskMoveQuery } from "@/hooks/task-move/use-task-move-calls";
import { useMergedNotificationSelector } from "@/stores/notifications/merged-notifications";
import {
  useEpicAgentActivityTiers,
  useEpicArtifactRecords,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { displayTitle } from "@/lib/display-title";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { releaseMovedChatSessions } from "@/lib/registries/chat-session-registry";
import type { EpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { isEditableRole } from "@/lib/epic-permissions";
import { useHostClient } from "@/lib/host";
import { displayPersonName, namesOf } from "@/lib/task-move/task-move-overview";
import type { TaskMoveSurroundings } from "@/lib/task-move/task-move-progress";
import {
  useTaskMoveDialogStore,
  type FrozenTaskMove,
  type StartedTaskMove,
} from "@/stores/task-move/task-move-dialog-store";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_ENTRIES: readonly HostDirectoryEntry[] = [];

/**
 * The task's newest move, read every 2 seconds while it freezes the task.
 * An owner or editor reads it; a viewer only when a notice says the task's
 * team asks them to take it.
 */
export function useTaskMove(taskId: string): TaskMove | null {
  const editable = isEditableRole(useEpicPermissionRole());
  const asked = useMergedNotificationSelector((rows) =>
    rows.some(
      (row) =>
        row.payload?.kind === "taskMoveRequest" &&
        row.payload.epicId === taskId,
    ),
  );
  const query = useTaskMoveQuery(
    editable || asked ? taskId : null,
    "while-moving",
  );
  return query.data?.kind === "move" ? query.data.move : null;
}

/**
 * The move freezing the task now, as its moving layer published it, or `null`.
 */
export function useTaskMoveFreeze(taskId: string): FrozenTaskMove | null {
  return useTaskMoveDialogStore(
    (state) => state.frozenTasks.get(taskId) ?? null,
  );
}

function toNameOf(
  move: TaskMove | null,
  names: ReadonlyMap<string, string>,
  startedTeamName: string | null,
  viewerId: string,
): string {
  const to = move?.to ?? null;
  if (to === null || to.kind === "unknown") {
    return startedTeamName ?? "the team";
  }
  if (to.kind === "personal") {
    if (to.userId === viewerId) return "Personal";
    return displayPersonName(names.get(to.userId)) ?? "a teammate";
  }
  return names.get(to.environmentId) ?? startedTeamName ?? "the team";
}

export function useTaskMoveSurroundings(
  taskId: string,
  move: TaskMove | null,
  started: StartedTaskMove | null,
): TaskMoveSurroundings {
  const viewerId = useCloudChatViewerId();
  const records = useEpicArtifactRecords();
  const tiers = useEpicAgentActivityTiers();
  const directory = useHostDirectoryList().data ?? NO_ENTRIES;
  const environments = useEnvironmentListQuery(true).data?.environments;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const client = useHostClient();
  const collaborators = useEpicCollaboratorsQuery(taskId, {
    client,
    enabled: cloudAuthorized && move !== null,
    poll: false,
    staleTime: undefined,
  }).data;
  return useMemo(() => {
    const names = namesOf(collaborators, environments ?? []);
    const chats = records.filter((record) => record.type === "chat");
    const projected =
      getOpenEpicRegistry().peek(taskId)?.store.getState().chats.byId ?? null;
    const agentAppearances = new Map<string, ChatAppearance | null>();
    for (const record of chats) {
      agentAppearances.set(
        record.id,
        projected?.[record.id]?.appearance ?? null,
      );
    }
    return {
      toName: toNameOf(move, names, started?.teamName ?? null, viewerId),
      agentTitles: new Map(
        chats.map((record) => [record.id, displayTitle(record.name, "chat")]),
      ),
      agentAppearances,
      agentHosts: new Map(chats.map((record) => [record.id, record.hostId])),
      busyChatIds: new Set(
        [...tiers].flatMap(([chatId, tier]) =>
          tier === "turn" ? [chatId] : [],
        ),
      ),
      hostLabels: new Map(
        directory.map((entry) => [entry.hostId, entry.label]),
      ),
      names,
      viewer: {
        userId: viewerId,
        adminOfEnvironmentIds: new Set(
          environments
            ?.filter((environment) => environment.effectiveRole === "admin")
            .map((environment) => environment.environmentId),
        ),
      },
    };
  }, [
    collaborators,
    directory,
    environments,
    move,
    records,
    started,
    taskId,
    tiers,
    viewerId,
  ]);
}

interface MovedChatPlace {
  readonly ownerHostId: string;
  readonly behind: boolean;
}

function movedChatPlaces(
  move: TaskMove,
  records: ReadonlyMap<string, string>,
): ReadonlyMap<string, MovedChatPlace> {
  const places = new Map<string, MovedChatPlace>();
  for (const chat of move.chats) {
    if (chat.state !== "rekeyed") continue;
    const recordHostId = records.get(chat.chatId);
    if (recordHostId !== undefined && recordHostId !== chat.sourceHostId) {
      places.set(chat.chatId, { ownerHostId: recordHostId, behind: false });
    } else if (move.targetHostId !== null) {
      places.set(chat.chatId, {
        ownerHostId: move.targetHostId,
        behind: true,
      });
    }
  }
  return places;
}

export function movedChatTileOffTarget(
  state: Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">,
  epicId: string,
  move: TaskMove,
  records: ReadonlyMap<string, string>,
): boolean {
  const places = movedChatPlaces(move, records);
  for (const tab of Object.values(state.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (tile?.type !== "chat") continue;
        const place = places.get(tile.id);
        if (place !== undefined && tile.hostId !== place.ownerHostId) {
          return true;
        }
      }
    }
  }
  return false;
}

export function swapMovedTaskTabs(input: {
  readonly epicId: string;
  readonly move: TaskMove;
  readonly titles: ReadonlyMap<string, string>;
  readonly records: ReadonlyMap<string, string>;
}): boolean {
  const { epicId, move, titles, records } = input;
  let swapped = false;
  const owners = new Map<string, string>();
  for (const [chatId, place] of movedChatPlaces(move, records)) {
    const name = titles.get(chatId) ?? displayTitle("", "chat");
    swapped =
      replaceMovedChatTabs({
        epicId,
        chatId,
        sourceHostId: null,
        ownerHostId: place.ownerHostId,
        name,
      }) || swapped;
    if (!place.behind) owners.set(chatId, place.ownerHostId);
  }
  releaseMovedChatSessions(epicId, owners);
  return swapped;
}
