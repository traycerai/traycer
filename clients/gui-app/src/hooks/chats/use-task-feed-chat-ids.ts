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

const NO_IDS: readonly string[] = [];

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
  const notified = useMergedNotificationSelector(
    (rows) => notifiedChatIdsByEpic(rows).get(epicId) ?? NO_IDS,
  );
  return useMemo(
    () => [
      ...activity.working,
      ...activity.turn,
      ...(activity.awaitingReplies ?? []),
      ...warm,
      ...notified,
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
  ReadonlyMap<string, readonly string[]>
>();

/**
 * The chats each task's notifications name while they still ask for the
 * person: an unread row, or a prompt not yet answered, read or not. Built once
 * per list of rows, for every task that asks.
 */
function notifiedChatIdsByEpic(
  rows: readonly MergedNotificationRow[],
): ReadonlyMap<string, readonly string[]> {
  const held = notifiedByRows.get(rows);
  if (held !== undefined) return held;
  const found = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.readAt !== null && needsYouReasonOf(row) === null) continue;
    const entity = notifiedEntityOf(row);
    if (entity?.chatId === undefined) continue;
    const chats = found.get(entity.epicId);
    if (chats === undefined) found.set(entity.epicId, new Set([entity.chatId]));
    else chats.add(entity.chatId);
  }
  const byEpic = new Map(
    [...found].map(([epicId, chats]) => [epicId, [...chats]] as const),
  );
  notifiedByRows.set(rows, byEpic);
  return byEpic;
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
