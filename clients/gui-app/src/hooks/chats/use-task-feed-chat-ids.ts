import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useStore, type StoreApi } from "zustand";
import type { HostNotificationsEntityRef } from "@traycer/protocol/host/notifications/contracts";
import { conversationLinkOf } from "@/lib/bots-in-tasks";
import {
  classifiableChat,
  unresolvedTaskChatParent,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { notificationEntityFromPayload } from "@/lib/notifications/notification-entity";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useEpicAgentActivityWithFleetCarry } from "@/stores/agent-activity-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  useMergedNotificationSelector,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { needsYouReasonOf } from "@/stores/notifications/needs-you-items";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";

const CHAT_REGISTRY = getChatSessionRegistry();

const NO_IDS: readonly string[] = [];

/**
 * The chats this task's feeds name, each once, sorted: the agents its
 * activity reports, its chats with a session in this window, and the chats
 * of its notifications that still ask for the person. A feed is no proof the
 * viewer may see a chat, so each id is a hint for a read by id to check;
 * every list that shows one still takes it from the held chats. None while
 * every chat is listed, nor before the task's list first answers: that
 * answer holds every unarchived chat a feed names, so only one it leaves out
 * is read.
 */
export function useTaskFeedChatIds(
  store: StoreApi<OpenEpicState>,
): readonly string[] {
  const epicId = useStore(store, (state) =>
    state.chatListCoverage === "whole" || !state.chatRecordListAuthoritative
      ? null
      : state.epicId,
  );
  const activity = useEpicAgentActivityWithFleetCarry(epicId);
  const warm = useWarmChatIds(epicId);
  const notified = useMergedNotificationSelector((rows) =>
    epicId === null
      ? NO_IDS
      : (notifiedChatIdsByEpic(rows).get(epicId) ?? NO_IDS),
  );
  return useMemo(() => {
    if (epicId === null) return NO_IDS;
    const ids = new Set<string>([
      ...activity.working,
      ...activity.turn,
      ...(activity.awaitingReplies ?? []),
      ...activity.doing.keys(),
      ...warm,
      ...notified,
    ]);
    return ids.size === 0 ? NO_IDS : [...ids].sort();
  }, [activity, epicId, notified, warm]);
}

/** A chat a held chain is missing, `level` parents above the prompt's chat. */
export interface PromptAncestor {
  readonly chatId: string;
  readonly level: number;
}

const NO_ANCESTORS: readonly PromptAncestor[] = [];

/**
 * For each prompt of this task still waiting on the person whose chat is
 * held, the chat its walk to its bot or thread still needs, as the task
 * list's count walks it: the first link it misses, an archived agent between
 * the prompt's chat and its conversation, or, where it stops at a held chat
 * whose role waits on a parent the task does not hold, that parent. Its
 * level counts from the prompt's chat, so a link found once an earlier one
 * is held continues that count. Each once, by id; none while every chat is
 * listed or before the list first answers.
 */
export function useTaskPromptAncestors(
  store: StoreApi<OpenEpicState>,
): readonly PromptAncestor[] {
  const epicId = useStore(store, (state) => state.epicId);
  const prompts = useNeedsYouPrompts(epicId);
  const chats = useStore(store, (state) =>
    state.chatListCoverage === "whole" || !state.chatRecordListAuthoritative
      ? null
      : state.chats,
  );
  const census = useStore(store, (state) =>
    state.chatListCoverage === "whole" ? null : taskChatCensus(state),
  );
  return useMemo(() => {
    if (chats === null || census === null) return NO_ANCESTORS;
    const levels = new Map<string, number>();
    for (const { chatId } of prompts) {
      if (chatId === null || !Object.hasOwn(chats.byId, chatId)) continue;
      const needed = promptWalkNeedOf(chatId, chats.byId, census);
      if (needed === null) continue;
      const held = levels.get(needed.chatId);
      if (held === undefined || needed.level < held) {
        levels.set(needed.chatId, needed.level);
      }
    }
    if (levels.size === 0) return NO_ANCESTORS;
    return [...levels]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([chatId, level]) => ({ chatId, level }));
  }, [census, chats, prompts]);
}

/**
 * The chat the walk from `chatId` to its conversation still needs, and its
 * level above `chatId`; `null` once the walk is settled on held chats.
 */
function promptWalkNeedOf(
  chatId: string,
  byId: ChatsSlice["byId"],
  census: TaskChatCensus,
): PromptAncestor | null {
  const { id, links } = conversationLinkOf(chatId, byId, census);
  if (!Object.hasOwn(byId, id)) return { chatId: id, level: links };
  const parentId = unresolvedTaskChatParent(classifiableChat(byId[id]), census);
  return parentId === null ? null : { chatId: parentId, level: links + 1 };
}

function useWarmChatIds(epicId: string | null): readonly string[] {
  const read = useCallback(
    () => (epicId === null ? NO_IDS : warmChatIdsOf(epicId)),
    [epicId],
  );
  return useSyncExternalStore(subscribeWarmChats, read, read);
}

function subscribeWarmChats(listener: () => void): () => void {
  return CHAT_REGISTRY.subscribe(listener);
}

/** Only tasks with a session in this window, so it never outgrows the sessions. */
const warmChatIdsByEpic = new Map<string, readonly string[]>();

/** The chats of `epicId` with a session in this window, the same list while they are unchanged. */
function warmChatIdsOf(epicId: string): readonly string[] {
  const handles = CHAT_REGISTRY.listHandles();
  const warmEpicIds = new Set(handles.map((handle) => handle.epicId));
  for (const cached of warmChatIdsByEpic.keys()) {
    if (!warmEpicIds.has(cached)) warmChatIdsByEpic.delete(cached);
  }
  const ids = [
    ...new Set(
      handles
        .filter((handle) => handle.epicId === epicId)
        .map((handle) => handle.chatId),
    ),
  ].sort();
  if (ids.length === 0) return NO_IDS;
  const last = warmChatIdsByEpic.get(epicId);
  if (
    last !== undefined &&
    ids.length === last.length &&
    ids.every((id, i) => id === last[i])
  ) {
    return last;
  }
  warmChatIdsByEpic.set(epicId, ids);
  return ids;
}

const notifiedByRows = new WeakMap<
  readonly MergedNotificationRow[],
  ReadonlyMap<string, readonly string[]>
>();

/**
 * The chats each task's notifications name while they still ask for the
 * person, sorted: an unread row, or a prompt not yet answered, read or not.
 * A host or cloud row names its chat on the row, even when this build cannot
 * read its payload; a terminal's row names none. Built once per list of rows.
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
  const byEpic = new Map<string, readonly string[]>();
  for (const [epicId, chats] of found) byEpic.set(epicId, [...chats].sort());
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
