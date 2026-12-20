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
 * team asks them to take it. `readAt` is when the move was last read: it
 * moves on with every poll, so a surface can act on the poll's cadence.
 * `switchedOff`: the server stopped answering the task's moves because moving
 * is off, which a move that was being followed does when it ends.
 */
export function useTaskMove(taskId: string): {
  readonly move: TaskMove | null;
  readonly readAt: number;
  readonly switchedOff: boolean;
} {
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
  return {
    move: query.data?.kind === "move" ? query.data.move : null,
    readAt: query.dataUpdatedAt,
    switchedOff:
      query.data?.kind === "refused" && query.data.code === "FEATURE_OFF",
  };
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
 * Asks each given computer of the move this person can reach, that has the
 * method, to settle what it owes the move now rather than at its next timer.
 * Fire and forget: the move itself is read from Traycer cloud.
 */
export function useTaskMoveNudge(
  taskId: string,
): (hostIds: ReadonlyArray<string>) => void {
  const binding = useHostBinding();
  const directory = useHostDirectoryList().data ?? NO_ENTRIES;
  return useCallback(
    (hostIds: ReadonlyArray<string>) => {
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
    },
    [binding, directory, taskId],
  );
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
 * Each moved chat's computer: `record` is what its record names now, `source`
 * what the record named while the move ran.
 */
export interface MovedChatHosts {
  readonly record: ReadonlyMap<string, string>;
  readonly source: ReadonlyMap<string, string>;
}

/** Where a re-owned chat's open tabs belong, and which of them to swap. */
interface MovedChatPlace {
  readonly ownerHostId: string;
  /**
   * Only tabs on these computers are swapped; `null` (the chat's source was
   * not seen): every tab off the owner.
   */
  readonly fromHostIds: ReadonlyArray<string> | null;
  /** The record still names the source: its sessions are not ended yet. */
  readonly behind: boolean;
}

/**
 * The chat's record names its computer, but it still names the source for a
 * while after the move ends (the target announces the adopted chat only when
 * its own pass learns `done`). A record host equal to the chat's source
 * (`sourceHosts`: the host the record named while the move ran) is therefore
 * not caught up: the chat is on the move's target, and only tabs still on the
 * source are swapped. A record host that differs from both is a later move:
 * it is followed, and only tabs on the source or on the move's target (the
 * computers the chat has left) are swapped, so a tab opened on purpose on
 * another computer stays. A chat whose record host is not known is left out.
 */
function movedChatPlaces(
  move: TaskMove,
  hosts: MovedChatHosts,
): ReadonlyMap<string, MovedChatPlace> {
  const places = new Map<string, MovedChatPlace>();
  for (const chat of move.chats) {
    if (chat.state !== "rekeyed") continue;
    const recordHostId = hosts.record.get(chat.chatId);
    if (recordHostId === undefined) continue;
    const { targetHostId } = move;
    const sourceHostId = hosts.source.get(chat.chatId);
    if (targetHostId !== null && recordHostId === sourceHostId) {
      places.set(chat.chatId, {
        ownerHostId: targetHostId,
        fromHostIds: [recordHostId],
        behind: true,
      });
      continue;
    }
    const left =
      sourceHostId === undefined
        ? null
        : [sourceHostId, ...(targetHostId === null ? [] : [targetHostId])];
    places.set(chat.chatId, {
      ownerHostId: recordHostId,
      fromHostIds:
        left === null ? null : left.filter((id) => id !== recordHostId),
      behind: false,
    });
  }
  return places;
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
  hosts: MovedChatHosts,
): boolean {
  const places = movedChatPlaces(move, hosts);
  for (const tab of Object.values(state.tabsById)) {
    if (tab?.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (tile?.type !== "chat") continue;
        const place = places.get(tile.id);
        if (place?.fromHostIds?.includes(tile.hostId) === true) return true;
      }
    }
  }
  return false;
}

/**
 * Swaps the open tabs of every chat `move` re-owned that sit on a computer
 * the chat has left onto the computer the chat's record names now, or the
 * move's target while the record has not caught up (not the target
 * otherwise: the chat may have continued elsewhere since), and ends their
 * sessions on any other computer once the record agrees. A tab opened on
 * purpose on another computer stays. A chat whose source was not seen is
 * swapped by `unseenSources` alone: with no source named, every tab off its
 * computer counts, which only the first look at the move may judge. A chat
 * whose record host is not known yet is left alone. Answers whether any tab
 * was swapped.
 */
export function swapMovedTaskTabs(input: {
  readonly epicId: string;
  readonly move: TaskMove;
  readonly titles: ReadonlyMap<string, string>;
  readonly hosts: MovedChatHosts;
  readonly unseenSources: boolean;
}): boolean {
  const { epicId, move, titles, hosts, unseenSources } = input;
  let swapped = false;
  const owners = new Map<string, string>();
  for (const [chatId, place] of movedChatPlaces(move, hosts)) {
    if (place.fromHostIds === null && !unseenSources) continue;
    const name = titles.get(chatId) ?? displayTitle("", "chat");
    for (const sourceHostId of place.fromHostIds ?? [null]) {
      swapped =
        replaceMovedChatTabs({
          epicId,
          chatId,
          sourceHostId,
          ownerHostId: place.ownerHostId,
          name,
        }) || swapped;
    }
    if (!place.behind) owners.set(chatId, place.ownerHostId);
  }
  releaseMovedChatSessions(epicId, owners);
  return swapped;
}
