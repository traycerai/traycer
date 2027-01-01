import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";
import { notificationEntityFromPayload } from "@/lib/notifications/notification-entity";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useEpicAgentActivityWithFleetCarry } from "@/stores/agent-activity-store";
import {
  useMergedNotificationSelector,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { needsYouReasonOf } from "@/stores/notifications/needs-you-items";

interface TaskChatNotice {
  readonly occurrence: string;
  readonly chatId: string;
  readonly activeAt: number | null;
}

const NO_NOTICES: readonly TaskChatNotice[] = [];

/** The run, unread failure or open request that puts each chat in an active list. */
export function useActiveTaskChatTimes(
  taskId: string | null,
  visible: boolean,
): ReadonlyMap<string, number | null> {
  const epicId = visible ? taskId : null;
  const activity = useEpicAgentActivityWithFleetCarry(epicId);
  const notices = useTaskChatNotices(epicId);
  return useMemo(() => {
    const times = new Map<string, number | null>();
    for (const id of [
      ...activity.working,
      ...activity.turn,
      ...(activity.awaitingReplies ?? []),
    ]) {
      times.set(id, activity.since?.get(id) ?? null);
    }
    for (const { chatId, activeAt } of notices) {
      if (activeAt !== null && activeAt >= (times.get(chatId) ?? 0))
        times.set(chatId, activeAt);
    }
    return times;
  }, [activity, notices]);
}

export function useTaskChatNotices(
  epicId: string | null,
): readonly TaskChatNotice[] {
  return useMergedNotificationSelector((rows) =>
    epicId === null
      ? NO_NOTICES
      : (taskChatNoticesByEpic(rows).get(epicId) ?? NO_NOTICES),
  );
}

/**
 * The chats this task's feeds name: the agents its activity reports, its chats
 * with a session in this window, and the chats of its notifications that still
 * ask for the person. A feed is no proof the viewer may see a chat, so an id
 * is only one to read: what shows a chat takes it from the held rows. An id
 * two feeds name comes twice.
 */
export function useTaskFeedChatIds(epicId: string): readonly string[] {
  const activity = useEpicAgentActivityWithFleetCarry(epicId);
  const warm = useWarmChatIds(epicId);
  const notified = useTaskChatNotices(epicId);
  return useMemo(
    () => [
      ...activity.working,
      ...activity.turn,
      ...(activity.awaitingReplies ?? []),
      ...warm,
      ...notified.map(({ chatId }) => chatId),
    ],
    [activity, notified, warm],
  );
}

function useWarmChatIds(epicId: string): readonly string[] {
  const registry = getChatSessionRegistry();
  const subscribe = useCallback(
    (listener: () => void) => registry.subscribe(listener),
    [registry],
  );
  const read = useShallow((): readonly string[] =>
    registry
      .listHandles()
      .flatMap((handle) => (handle.epicId === epicId ? [handle.chatId] : [])),
  );
  return useSyncExternalStore(subscribe, () => read(null));
}

const notifiedByRows = new WeakMap<
  readonly MergedNotificationRow[],
  ReadonlyMap<string, readonly TaskChatNotice[]>
>();

/**
 * The chats each task's notifications name while they still ask for the
 * person: an unread row, or a prompt not yet answered, read or not. Built once
 * per list of rows, for every task that asks.
 */
function taskChatNoticesByEpic(
  rows: readonly MergedNotificationRow[],
): ReadonlyMap<string, readonly TaskChatNotice[]> {
  const held = notifiedByRows.get(rows);
  if (held !== undefined) return held;
  const found = new Map<string, TaskChatNotice[]>();
  for (const row of rows) {
    const needsYou = needsYouReasonOf(row) !== null;
    if (row.readAt !== null && !needsYou) continue;
    const entity = notifiedEntityOf(row);
    if (entity?.chatId === undefined) continue;
    const notice = {
      occurrence: JSON.stringify([row.feedId, row.sourceRef, row.createdAt]),
      chatId: entity.chatId,
      activeAt:
        needsYou || (row.readAt === null && row.outcome === "errored")
          ? row.createdAt
          : null,
    };
    const chats = found.get(entity.epicId);
    if (chats === undefined) found.set(entity.epicId, [notice]);
    else chats.push(notice);
  }
  notifiedByRows.set(rows, found);
  return found;
}

/**
 * The task and chat `row` is about: a host or cloud row's own, which its
 * payload cannot override, else its payload's. A terminal's names no chat.
 */
function notifiedEntityOf(
  row: MergedNotificationRow,
): HostNotificationsEntityRef | null {
  if (row.entity !== undefined) return row.entity;
  if (row.payload === null || row.payload.kind === "terminal") return null;
  return notificationEntityFromPayload(row.payload);
}
