import { useCallback, useMemo } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { replaceMovedChatTabs } from "@/hooks/chats/use-chat-continue-here";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import type { EnvironmentListResponse } from "@traycer/protocol/host/environment/contracts";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useTaskMoveQuery } from "@/hooks/task-move/use-task-move-calls";
import { useMergedNotificationSelector } from "@/stores/notifications/merged-notifications";
import {
  useEpicAgentActivityTiers,
  useEpicArtifactRecords,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { displayTitle } from "@/lib/display-title";
import { releaseMovedChatSessions } from "@/lib/registries/chat-session-registry";
import type { EpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { isEditableRole } from "@/lib/epic-permissions";
import { useHostBinding, useHostClient } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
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

const NUDGE_METHOD = "epic.move.nudge";
const NO_ENTRIES: readonly HostDirectoryEntry[] = [];

/**
 * The task's newest move, read every 2 seconds while it freezes the task.
 * The task's own `get` answers it, so a reopened app finds a move under way.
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
  return useTaskMoveRead(editable || asked ? taskId : null);
}

function useTaskMoveRead(taskId: string | null): TaskMove | null {
  const read = useTaskMoveQuery(taskId, "while-moving").data;
  return read?.kind === "move" ? read.move : null;
}

/**
 * The move freezing the task now, as its moving layer published it, or
 * `null`. Reads no move itself, so any task surface can ask.
 */
export function useTaskMoveFreeze(taskId: string): FrozenTaskMove | null {
  return useTaskMoveDialogStore(
    (state) => state.frozenTasks.get(taskId) ?? null,
  );
}

/**
 * Where a tab's agent went when its task moved and the tab still points at
 * the computer it left: the move's target by name, and `open`, which swaps
 * the tab there. `null` for a chat the task's latest move did not take.
 */
export function useMovedChatOffer(
  taskId: string,
  chatId: string,
  sourceHostId: string,
  name: string,
): { readonly label: string; readonly open: () => void } | null {
  const move = useTaskMove(taskId);
  const target =
    move?.state === "done" &&
    move.targetHostId !== sourceHostId &&
    move.chats.some((chat) => chat.chatId === chatId)
      ? move.targetHostId
      : null;
  const label = useHostDirectoryEntry(target)?.label ?? "its new computer";
  if (target === null) return null;
  return {
    label,
    open: () => {
      replaceMovedChatTabs({
        epicId: taskId,
        chatId,
        sourceHostId,
        ownerHostId: target,
        name,
      });
    },
  };
}

/**
 * Asks every computer of the move this person can reach, that has the
 * method, to settle what it owes the move now rather than at its next timer.
 * Fire and forget: the move itself is read from Traycer cloud.
 */
export function useTaskMoveNudge(
  taskId: string,
  hostIds: ReadonlyArray<string>,
): () => void {
  const binding = useHostBinding();
  const directory = useHostDirectoryList().data ?? NO_ENTRIES;
  return useCallback(() => {
    const known = new Set(directory.map((entry) => entry.hostId));
    for (const hostId of new Set(hostIds)) {
      if (!known.has(hostId)) continue;
      if (readHostMethodSupport(hostId, NUDGE_METHOD) === false) continue;
      const client = resolveNamedHostClient(binding, hostId);
      if (client === null) continue;
      void client.request(NUDGE_METHOD, { epicId: taskId }).catch(() => {
        // An older or unreachable computer catches up on its own timer.
      });
    }
  }, [binding, directory, hostIds, taskId]);
}

/** People by user id and teams by environment id, as the task names them. */
function namesOf(
  collaborators: EpicCollaboratorsView | undefined,
  environments: EnvironmentListResponse["environments"],
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  // The owning team's members too: a request names the member it asks.
  for (const person of [
    ...(collaborators?.directUsers ?? []),
    ...(collaborators?.ownerTeam?.members ?? []),
  ]) {
    // People are named by display name only, never by email.
    if (person.userId === null || person.displayName.length === 0) continue;
    names.set(person.userId, person.displayName);
  }
  for (const environment of environments) {
    names.set(environment.environmentId, environment.label);
  }
  return names;
}

/** Where the move goes, by name; the started move's team before it reads. */
function toNameOf(
  move: TaskMove | null,
  names: ReadonlyMap<string, string>,
  startedTeamName: string | null,
  viewerId: string,
): string {
  const to = move?.to ?? null;
  if (to === null) return startedTeamName ?? "the team";
  if (to.kind === "personal") {
    if (to.userId === viewerId) return "Personal";
    return names.get(to.userId) ?? "a teammate";
  }
  if (to.kind === "unknown") return startedTeamName ?? "the team";
  return names.get(to.environmentId) ?? startedTeamName ?? "the team";
}

/**
 * What the moving dialog names: the open task's agents and where they ran,
 * which of them is in a turn, computer, team and people names, and what the
 * viewer may do. Read inside the open task.
 */
export function useTaskMoveSurroundings(
  taskId: string,
  move: TaskMove | null,
  started: StartedTaskMove | null,
): TaskMoveSurroundings {
  const own = started !== null && started.moveId === move?.moveId;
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
    return {
      toName: toNameOf(move, names, started?.teamName ?? null, viewerId),
      // Named as the task's sidebar names them.
      agentTitles: new Map(
        chats.map((record) => [record.id, displayTitle(record.name, "chat")]),
      ),
      agentHosts: new Map(chats.map((record) => [record.id, record.hostId])),
      // A turn holds the move; background work does not.
      busyChatIds: new Set(
        [...tiers].flatMap(([chatId, tier]) =>
          tier === "turn" ? [chatId] : [],
        ),
      ),
      hostLabels: new Map(
        directory.map((entry) => [entry.hostId, entry.label]),
      ),
      names,
      plan: own ? started.plan : null,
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
    own,
    started,
    tiers,
    viewerId,
  ]);
}

/**
 * Whether an open tab of a chat `move` re-owned, in `epicId`'s task tabs,
 * still names another computer: one opened after the swap, from a
 * notification sent before the move, a reopened closed tab or a restored
 * layout. A boolean, so a selector over it changes only when such a tab
 * appears or goes.
 */
export function movedChatTileOffTarget(
  state: Pick<EpicCanvasStore, "tabsById" | "canvasByTabId">,
  epicId: string,
  move: TaskMove,
): boolean {
  const targetHostId = move.targetHostId;
  if (targetHostId === null) return false;
  const moved = new Set(
    move.chats
      .filter((chat) => chat.state === "rekeyed")
      .map((chat) => chat.chatId),
  );
  for (const tab of Object.values(state.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type === "chat" &&
          moved.has(tile.id) &&
          tile.hostId !== targetHostId
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Swaps every open tab of every chat `move` re-owned onto its target
 * computer, and ends their sessions on any other computer. Answers whether
 * any tab was swapped.
 */
export function swapMovedTaskTabs(
  epicId: string,
  move: TaskMove,
  titles: ReadonlyMap<string, string>,
): boolean {
  const targetHostId = move.targetHostId;
  if (targetHostId === null) return false;
  let swapped = false;
  for (const chat of move.chats) {
    if (chat.state !== "rekeyed") continue;
    swapped =
      replaceMovedChatTabs({
        epicId,
        chatId: chat.chatId,
        sourceHostId: null,
        ownerHostId: targetHostId,
        name: titles.get(chat.chatId) ?? displayTitle("", "chat"),
      }) || swapped;
  }
  releaseMovedChatSessions(
    epicId,
    new Set(
      move.chats
        .filter((chat) => chat.state === "rekeyed")
        .map((chat) => chat.chatId),
    ),
    targetHostId,
  );
  return swapped;
}
