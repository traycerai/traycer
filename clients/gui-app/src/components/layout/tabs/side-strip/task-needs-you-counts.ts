import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  botsForPane,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  chatLookupRevision,
  chatMayArrive,
  subscribeChatLookups,
} from "@/lib/chats/ensure-chats-held";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { reconcileStoreSubscriptions } from "@/lib/registries/reconcile-store-subscriptions";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import type { ChatRecordRefs } from "@/stores/epics/open-epic/chat-record-refs";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import {
  needsYouItemChatId,
  needsYouItemEpicId,
  needsYouItemWorkerBot,
  useFiledNeedsYouItems,
  type NeedsYouItem,
} from "@/stores/notifications/needs-you-items";
import {
  useNeedsYouItemsUnsettled,
  useNeedsYouPrompts,
  type NeedsYouPrompt,
} from "@/stores/task-bots/needs-you-prompts";

/**
 * How many conversations wait on the person in each task `ancestries` reads
 * (and every other task with a request), the one count every task row's amber
 * ping draws: the desktop list and the phone's strip both read it here, so
 * they cannot disagree. A task with nothing filed and nothing waiting is
 * absent.
 */
export function useTaskNeedsYouCounts(
  ancestries: TaskAncestries,
): ReadonlyMap<string, number> {
  const filed = useFiledNeedsYouItems("all");
  const prompts = useNeedsYouPrompts(null);
  return useMemo(
    () => needsYouConversationsByEpic(filed, prompts, ancestries),
    [filed, prompts, ancestries],
  );
}

/**
 * {@link useTaskNeedsYouCounts} for one task, from that task's prompts alone,
 * for a row outside a list's count scope. `0` where the task has requests
 * that are known and count for nothing (a hidden chat's, or one its chat's
 * live session has answered); `null` where it has none to count, and for no
 * task.
 */
export function useTaskNeedsYouCountAlone(
  epicId: string | null,
): number | null {
  const epicIds = useMemo(() => (epicId === null ? [] : [epicId]), [epicId]);
  const filed = useFiledNeedsYouItems(epicId === null ? null : { epicId });
  const prompts = useNeedsYouPrompts(epicId ?? NO_TASK);
  const ancestries = useOpenTaskAncestries(epicIds);
  return useMemo(() => {
    if (epicId === null) return null;
    return (
      needsYouConversationsByEpic(filed, prompts, ancestries).get(epicId) ??
      null
    );
  }, [epicId, filed, prompts, ancestries]);
}

/**
 * How many of a task's counted conversations the rows drawn under it stand
 * for: its count, less the count of the requests no drawn row represents, so
 * a conversation the count leaves out is never taken from it. `drawnChats` are
 * the chats the drawn rows are of; `drawnUnchatted` is how many drawn rows
 * are of a request that names no chat.
 */
export function useTaskNeedsYouSaid(
  epicId: string | null,
  drawnChats: ReadonlySet<string>,
  drawnUnchatted: number,
): number {
  const epicIds = useMemo(() => (epicId === null ? [] : [epicId]), [epicId]);
  const prompts = useNeedsYouPrompts(epicId ?? NO_TASK);
  const ancestries = useOpenTaskAncestries(epicIds);
  return useMemo(() => {
    if (epicId === null) return 0;
    const ancestry = ancestries.get(epicId);
    let unchattedLeft = drawnUnchatted;
    const undrawn = prompts.filter((prompt) => {
      if (prompt.chatId === null) {
        unchattedLeft -= 1;
        return unchattedLeft < 0;
      }
      const place = placeOf(prompt.chatId, ancestry);
      return !(
        drawnChats.has(prompt.chatId) ||
        (place.kind === "conversation" && drawnChats.has(place.id))
      );
    });
    const countOf = (of: ReadonlyArray<NeedsYouPrompt>): number =>
      needsYouConversationsByEpic(NO_FILED, of, ancestries).get(epicId) ?? 0;
    return countOf(prompts) - countOf(undrawn);
  }, [epicId, prompts, ancestries, drawnChats, drawnUnchatted]);
}

const NO_FILED: ReadonlyArray<NeedsYouItem> = [];
/** The id no task has, for the one-task reads of a row with no task. */
const NO_TASK = "";

/** An amber pill's reading: a count, or a flag known only from the indicator. */
export interface NeedsYouReading {
  readonly count: number;
  readonly counted: boolean;
}

/** The amber flag: the indicator says the task waits, and nothing can be counted. */
export const FLAGGED_NEEDS_YOU: NeedsYouReading = { count: 1, counted: false };

/** Whether a chat of a task counts toward a conversation its panel shows. */
export function shownInPanel(
  chatId: string,
  ancestry: TaskAncestry | undefined,
): boolean {
  return placeOf(chatId, ancestry).kind !== "hidden";
}

/** A task's chats: what a request's conversation is found from. */
interface TaskAncestry {
  readonly chats: ChatsSlice;
  /** Whether the task's chat list has answered. */
  readonly chatsListed: boolean;
  /** With {@link TaskAncestry.lookups}, what {@link TaskAncestry.mayArrive} reads. */
  readonly references: ChatRecordRefs["byKey"];
  /** {@link chatLookupRevision}. */
  readonly lookups: string;
  /** {@link chatMayArrive}, of a chat {@link TaskAncestry.chats} lacks. */
  readonly mayArrive: (chatId: string) => boolean;
  /** The open task's census, as its panel reads its chats. */
  readonly census: TaskChatCensus;
}

export type TaskAncestries = ReadonlyMap<string, TaskAncestry>;

const EMPTY_TASK_ANCESTRIES: TaskAncestries = new Map();
// Open tasks can share the same empty chat list. Keep each session's
// snapshot stable even when another task has different ancestry.
const ancestryByHandle = new WeakMap<OpenEpicStoreHandle, TaskAncestry>();

function readTaskAncestry(handle: OpenEpicStoreHandle): TaskAncestry {
  const state = taskAsDrawn(handle.store.getState());
  const census = taskChatCensus(state);
  const lookups = chatLookupRevision(handle);
  const cached = ancestryByHandle.get(handle);
  if (
    cached !== undefined &&
    cached.chats === state.chats &&
    cached.chatsListed === state.chatRecordListAuthoritative &&
    cached.references === state.chatRecordRefs.byKey &&
    cached.lookups === lookups &&
    cached.census === census
  ) {
    return cached;
  }
  const ancestry: TaskAncestry = {
    chats: state.chats,
    chatsListed: state.chatRecordListAuthoritative,
    references: state.chatRecordRefs.byKey,
    lookups,
    mayArrive: (chatId) => chatMayArrive(handle, chatId),
    census,
  };
  ancestryByHandle.set(handle, ancestry);
  return ancestry;
}

/** Keep counts current when a task's records and migration result arrive separately. */
export function useOpenTaskAncestries(
  epicIds: ReadonlyArray<string>,
): TaskAncestries {
  const registry = getOpenEpicRegistry();
  const readHandles = useCallback(
    () =>
      epicIds.flatMap((epicId) => {
        const handle = registry.peek(epicId);
        return handle === null ? [] : [handle];
      }),
    [epicIds, registry],
  );
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      const subscriptions = new Map<OpenEpicStoreHandle, () => void>();
      const resync = (): void => {
        reconcileStoreSubscriptions(readHandles(), subscriptions, (handle) => {
          let previous = readTaskAncestry(handle);
          return subscribeChatLookups(handle, () => {
            const ancestry = readTaskAncestry(handle);
            if (ancestry === previous) return;
            previous = ancestry;
            onChange();
          });
        });
        onChange();
      };
      const stopRegistry = registry.subscribe(resync);
      resync();
      return () => {
        stopRegistry();
        for (const stop of subscriptions.values()) stop();
      };
    },
    [readHandles, registry],
  );
  const readAncestries = useShallow(
    (handles: ReadonlyArray<OpenEpicStoreHandle>): TaskAncestries =>
      new Map(
        handles.map((handle) => [handle.epicId, readTaskAncestry(handle)]),
      ),
  );
  return useSyncExternalStore(
    subscribe,
    () => readAncestries(readHandles()),
    () => EMPTY_TASK_ANCESTRIES,
  );
}

/**
 * How many conversations wait on the person in each task: a bot or a thread
 * counts once however many requests it holds. In an open task a request from
 * an agent a bot or thread started counts as that conversation's, and one the
 * panel lists no conversation for (an archived bot's) counts for nothing. A
 * request whose chat is not placed yet (the task is not open in this window or
 * still loading, or nothing has said yet whether the chat is one of its own)
 * counts under the bot its row says its worker was started under, else its
 * own chat: a near count only for a thread's worker, which counts under its
 * bot until it is placed. A task with a filed request is
 * counted even when none of its requests waits (each answered by its own
 * chat's live session): a known zero, which no indicator flag overrides.
 */
function needsYouConversationsByEpic(
  filed: ReadonlyArray<NeedsYouItem>,
  prompts: ReadonlyArray<NeedsYouPrompt>,
  ancestries: TaskAncestries,
): ReadonlyMap<string, number> {
  const byEpic = new Map<string, NeedsYouPrompt[]>();
  for (const prompt of prompts) {
    const group = byEpic.get(prompt.epicId);
    if (group === undefined) byEpic.set(prompt.epicId, [prompt]);
    else group.push(prompt);
  }
  const counts = new Map<string, number>();
  for (const item of filed) {
    const epicId = needsYouItemEpicId(item);
    if (epicId !== null) counts.set(epicId, 0);
  }
  for (const [epicId, group] of byEpic) {
    const ancestry = ancestries.get(epicId);
    const conversations = new Set<string>();
    for (const [index, prompt] of group.entries()) {
      if (prompt.chatId === null) {
        conversations.add(`request:${String(index)}`);
        continue;
      }
      const place = placeOf(prompt.chatId, ancestry);
      if (place.kind === "conversation") conversations.add(place.id);
      if (place.kind === "unplaced") {
        conversations.add(`unplaced:${prompt.workerBotId ?? prompt.chatId}`);
      }
    }
    counts.set(epicId, conversations.size);
  }
  return counts;
}

/** One bot or thread waiting on the person, or a request that names no chat. */
export interface NeedsYouConversation {
  /**
   * The row it draws: its newest request, which a press opens, named for the
   * bot or thread it is counted under and saying how many requests it holds.
   */
  readonly item: NeedsYouItem;
  /** Every request it holds, the newest first. */
  readonly items: ReadonlyArray<NeedsYouItem>;
}

/**
 * The conversations `items` wait in, in the order their first request is
 * given, counted as the task rows count them
 * (`needsYouConversationsByEpic`): the bell's number and the rows of its
 * Needs you group are this one list. A request that names no task or no chat
 * stands alone.
 */
export function needsYouConversations(
  items: ReadonlyArray<NeedsYouItem>,
  ancestries: TaskAncestries,
): ReadonlyArray<NeedsYouConversation> {
  const byKey = new Map<
    string,
    { readonly name: string | null; readonly items: NeedsYouItem[] }
  >();
  for (const item of items) {
    const found = conversationOfItem(item, ancestries);
    if (found === null) continue;
    const group = byKey.get(found.key);
    if (group === undefined) {
      byKey.set(found.key, { name: found.name, items: [item] });
    } else group.items.push(item);
  }
  return [...byKey.values()].map((group) => ({
    item: conversationRow(group.items, group.name),
    items: group.items,
  }));
}

function conversationRow(
  items: ReadonlyArray<NeedsYouItem>,
  name: string | null,
): NeedsYouItem {
  const newest = items[0];
  if (items.length === 1 && name === null) return newest;
  return {
    ...newest,
    ask:
      items.length === 1
        ? newest.ask
        : `${String(items.length)} requests waiting`,
    agentTitle: name ?? newest.agentTitle,
  };
}

/**
 * The conversation a request counts toward, or `null` for one the panel lists
 * no conversation for. `name` is the bot's or thread's own where a worker
 * under it asked, so the row names what it is counted under, by the task's
 * chats where it is open here and by the request's own sender where not;
 * `null` keeps the name the request was filed with.
 */
function conversationOfItem(
  item: NeedsYouItem,
  ancestries: TaskAncestries,
): { readonly key: string; readonly name: string | null } | null {
  const epicId = needsYouItemEpicId(item);
  const chatId = needsYouItemChatId(item);
  if (epicId === null || chatId === null) {
    return { key: `request:${item.row.feedId}`, name: null };
  }
  const place = placeOf(chatId, ancestries.get(epicId));
  if (place.kind === "hidden") return null;
  if (place.kind === "unplaced") {
    const bot = needsYouItemWorkerBot(item);
    return bot === null
      ? { key: `${epicId}:${chatId}`, name: null }
      : { key: `${epicId}:${bot.chatId}`, name: nameOrNull(bot.title) };
  }
  return {
    key: `${epicId}:${place.id}`,
    name: place.id === chatId ? null : nameOrNull(place.title),
  };
}

function nameOrNull(title: string): string | null {
  return title.length === 0 ? null : title;
}

/**
 * {@link needsYouConversations} for `items`, read against the tasks open in
 * this window and less the requests a live session here says are answered.
 */
export function useNeedsYouConversations(
  items: ReadonlyArray<NeedsYouItem>,
): ReadonlyArray<NeedsYouConversation> {
  const waiting = useNeedsYouItemsUnsettled(items);
  const epicIds = useMemo(
    () => [
      ...new Set(
        waiting.flatMap((item) => {
          const epicId = needsYouItemEpicId(item);
          return epicId === null ? [] : [epicId];
        }),
      ),
    ],
    [waiting],
  );
  const ancestries = useOpenTaskAncestries(epicIds);
  return useMemo(
    () => needsYouConversations(waiting, ancestries),
    [waiting, ancestries],
  );
}

/** Where a chat of a task stands in its panel. */
type ChatPlace =
  /** It counts toward `id`, a bot or thread the panel lists. */
  | {
      readonly kind: "conversation";
      readonly id: string;
      readonly title: string;
    }
  /** The panel lists no conversation it counts toward. */
  | { readonly kind: "hidden" }
  /** The task's chats do not say where it belongs yet. */
  | { readonly kind: "unplaced" };

const HIDDEN: ChatPlace = { kind: "hidden" };
const UNPLACED: ChatPlace = { kind: "unplaced" };

function placeOf(
  chatId: string,
  ancestry: TaskAncestry | undefined,
): ChatPlace {
  if (ancestry === undefined) return UNPLACED;
  const {
    chats: { byId: chats },
    census,
  } = ancestry;
  const id = conversationOf(chatId, chats, census);
  if (Object.hasOwn(chats, id)) {
    return isListedConversation(chats[id], chats, census)
      ? { kind: "conversation", id, title: chats[id].title }
      : HIDDEN;
  }
  return ancestry.chatsListed && !ancestry.mayArrive(id) ? HIDDEN : UNPLACED;
}

/**
 * Whether the panel lists a chat as a conversation: one of its bots, or an
 * active thread of one.
 */
function isListedConversation(
  chat: ChatProjection,
  chats: ChatsSlice["byId"],
  census: TaskChatCensus,
): boolean {
  if (isListedBot(chat, census)) return true;
  const record = classifiableChat(chat);
  if (record.archivedAt !== null || record.threadOf === null) return false;
  if (classifyTaskChat(record, census) !== "thread") return false;
  const botId = record.threadOf;
  return Object.hasOwn(chats, botId) && isListedBot(chats[botId], census);
}

function isListedBot(chat: ChatProjection, census: TaskChatCensus): boolean {
  return botsForPane([classifiableChat(chat)], census).length > 0;
}

/**
 * The bot or thread a chat belongs to, by the panel's own classification:
 * an agent's chat answers to its parent, up to the first chat that is not an
 * agent.
 */
function conversationOf(
  chatId: string,
  chats: ChatsSlice["byId"],
  census: TaskChatCensus,
): string {
  const seen = new Set<string>();
  let id = chatId;
  while (!seen.has(id)) {
    seen.add(id);
    if (Object.hasOwn(chats, id)) {
      const chat = chats[id];
      const parentId = chat.parentId;
      if (
        parentId === null ||
        classifyTaskChat(classifiableChat(chat), census) !== "agent"
      ) {
        return id;
      }
      id = parentId;
    } else {
      return id;
    }
  }
  return id;
}
