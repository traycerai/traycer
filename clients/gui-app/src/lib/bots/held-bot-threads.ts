import {
  notifyManager,
  type QueryCacheNotifyEvent,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  BotThreadListResponse,
  BotThreadSummary,
} from "@traycer/protocol/host/bot/conversation-schemas";
import {
  currentBotLifetime,
  registerBotLifetimeClient,
  retireAtBotLifetimeEdge,
} from "@/lib/bots/bot-lifetime";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { movesQueryState } from "@/lib/query/subscribe-to-query-family";

/** A thread the window holds, with the bot whose channel it hangs off. */
export interface HeldBotThread {
  readonly botId: string;
  readonly thread: BotThreadSummary;
  readonly botLifetime: number;
}

/** The spoken label matching `ThreadReferenceChip` ("thread" + optional excerpt). */
export function heldBotThreadSpokenLabel(held: HeldBotThread): string {
  const excerpt = held.thread.anchor?.excerpt?.trim() ?? "";
  return excerpt.length > 0 ? `thread ${excerpt}` : "thread";
}

const THREAD_LIST_METHOD = "bot.thread.list";

/**
 * The threads every bot's thread list read so far holds for the current bot
 * lifetime, whichever host answered it: their ids lower-cased and sorted, each
 * beside its thread and bot, and a thread two hosts' lists hold with the copy
 * answered last first. Built once per query client and shared by every chip,
 * and rebuilt on the first read after a thread list is read, re-read, dropped
 * or retired across an account change: a message holding many id-shaped tokens
 * resolves each against this instead of walking the query cache once per token,
 * as the task chips do.
 */
interface HeldBotThreads {
  entries: ReadonlyArray<
    readonly [lowerCased: string, held: HeldBotThread]
  > | null;
  entriesLifetime: number;
  /** Bot lifetime when this tracker attached to the QueryClient. */
  readonly initialLifetime: number;
  /**
   * Per cached `bot.thread.list` query: the bot lifetime its answer belongs
   * to, or `null` when explicitly revoked (cross-switch fetch or lasting refusal).
   */
  readonly entryLifetime: WeakMap<object, number | null>;
  /** Per `bot.thread.list` query: the bot lifetime its in-flight fetch started in. */
  readonly fetchStartedInLifetime: WeakMap<object, number>;
  readonly listeners: Set<() => void>;
}

const heldBotThreadsByClient = new WeakMap<QueryClient, HeldBotThreads>();

// One entry per listed thread and bot, so a snapshot read from the same cached
// answer is the same object and a subscriber renders only when it moves.
const heldEntries = new WeakMap<BotThreadSummary, Map<string, HeldBotThread>>();

/**
 * Install when the QueryClient is created, above error boundaries and before
 * any `bot.thread.list` read lands, so every cached thread list carries the
 * bot lifetime it was written in and retires synchronously on account change
 * even when every consuming component is unmounted.
 */
export function installHeldBotThreads(queryClient: QueryClient): void {
  heldBotThreadsFor(queryClient);
}

retireAtBotLifetimeEdge((clients) => {
  for (const client of clients) {
    const held = heldBotThreadsByClient.get(client);
    if (held === undefined) continue;
    held.entries = null;
    for (const listener of held.listeners) listener();
  }
});

/**
 * The one thread the window holds that `referenceId` names (Tracy Bots T160):
 * its id, else the one id it begins. `null` when it names none, or begins
 * several. A thread no list here holds is not looked up.
 */
export function findHeldBotThread(
  queryClient: QueryClient,
  referenceId: string,
): HeldBotThread | null {
  const held = heldBotThreadsFor(queryClient);
  const activeLifetime = currentBotLifetime();
  if (held.entries === null || held.entriesLifetime !== activeLifetime) {
    held.entries = scanHeldBotThreads(queryClient, held, activeLifetime);
    held.entriesLifetime = activeLifetime;
  }
  const entries = held.entries;
  const normalized = referenceId.toLowerCase();
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle][0] < normalized) low = middle + 1;
    else high = middle;
  }
  // An id sorts before every id it begins, so the thread it names in full
  // comes first. One thread listed twice (two hosts answered) is one thread,
  // read from its copy answered last, which comes first.
  let found: HeldBotThread | null = null;
  for (let index = low; index < entries.length; index += 1) {
    const [lowerCased, entry] = entries[index];
    if (!lowerCased.startsWith(normalized)) break;
    if (lowerCased === normalized) return entry;
    if (found === null) found = entry;
    else if (found.thread.threadId !== entry.thread.threadId) return null;
  }
  return found;
}

/**
 * Calls `onChange` when a bot's thread list is read, re-read, dropped or
 * retired across an account change: what {@link findHeldBotThread} reads may
 * have moved. Returns the unsubscribe.
 */
export function subscribeToHeldBotThreads(
  queryClient: QueryClient,
  onChange: () => void,
): () => void {
  const held = heldBotThreadsFor(queryClient);
  const listener = notifyManager.batchCalls(onChange);
  held.listeners.add(listener);
  return () => {
    held.listeners.delete(listener);
  };
}

/**
 * One query-cache listener per client, installed with its index and kept for
 * the client's life, so no reader sees an index built before a change it did
 * not hear about: the listener drops the index inside the cache event itself,
 * before anything can read again. Its readers are told through the query
 * library's own scheduler, since the event may come as a component renders.
 */
function heldBotThreadsFor(queryClient: QueryClient): HeldBotThreads {
  const known = heldBotThreadsByClient.get(queryClient);
  if (known !== undefined) return known;
  registerBotLifetimeClient(queryClient);
  const initialLifetime = currentBotLifetime();
  const held: HeldBotThreads = {
    entries: null,
    entriesLifetime: initialLifetime,
    initialLifetime,
    entryLifetime: new WeakMap(),
    fetchStartedInLifetime: new WeakMap(),
    listeners: new Set(),
  };
  queryClient.getQueryCache().subscribe((event) => {
    if (!recordThreadListEvent(held, event)) return;
    held.entries = null;
    for (const listener of held.listeners) listener();
  });
  heldBotThreadsByClient.set(queryClient, held);
  return held;
}

/**
 * Stamps or revokes a `bot.thread.list` query's bot lifetime for `event`,
 * returning `true` when the held-thread index must rebuild.
 */
function recordThreadListEvent(
  held: HeldBotThreads,
  event: QueryCacheNotifyEvent,
): boolean {
  if (!movesQueryState(event)) return false;
  const queryKey: unknown = event.query.queryKey;
  if (
    !Array.isArray(queryKey) ||
    !hostQueryKeys.matchesMethodOnAnyHost(queryKey, THREAD_LIST_METHOD)
  ) {
    return false;
  }
  if (event.type === "added") {
    // A list added before its answer holds no thread until that answer lands.
    if (event.query.state.data === undefined) return false;
    held.entryLifetime.set(event.query, currentBotLifetime());
    return true;
  }
  if (event.type === "removed") {
    held.entryLifetime.set(event.query, null);
    held.fetchStartedInLifetime.delete(event.query);
    return true;
  }
  if (event.type === "updated") {
    return recordThreadListUpdate(held, event);
  }
  return false;
}

function recordThreadListUpdate(
  held: HeldBotThreads,
  event: Extract<QueryCacheNotifyEvent, { readonly type: "updated" }>,
): boolean {
  const { action, query } = event;
  if (action.type === "fetch") {
    held.fetchStartedInLifetime.set(query, currentBotLifetime());
    return false;
  }
  if (action.type === "error") {
    if (
      lastingHostRefusal(action.error) === null &&
      query.state.data !== undefined
    ) {
      return false;
    }
    held.entryLifetime.set(query, null);
    return true;
  }
  if (action.type === "success") {
    held.entryLifetime.set(
      query,
      resolvedSuccessLifetime(held, query, action.manual === true),
    );
    return true;
  }
  if (query.state.data === undefined) {
    held.entryLifetime.set(query, null);
  }
  return true;
}

function resolvedSuccessLifetime(
  held: HeldBotThreads,
  query: Extract<QueryCacheNotifyEvent, { readonly type: "updated" }>["query"],
  manual: boolean,
): number | null {
  if (query.state.data === undefined) return null;
  const active = currentBotLifetime();
  if (manual) return active;
  return held.fetchStartedInLifetime.get(query) === active ? active : null;
}

function scanHeldBotThreads(
  queryClient: QueryClient,
  held: HeldBotThreads,
  activeLifetime: number,
): ReadonlyArray<readonly [string, HeldBotThread]> {
  const entries: Array<{
    readonly lowerCased: string;
    readonly held: HeldBotThread;
    readonly answeredAt: number;
  }> = [];
  for (const query of queryClient.getQueryCache().findAll({
    predicate: (query) =>
      hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, THREAD_LIST_METHOD),
  })) {
    const stamped = held.entryLifetime.get(query);
    const lifetime = stamped === undefined ? held.initialLifetime : stamped;
    if (lifetime !== activeLifetime) continue;
    const botId = threadListBotId(query.queryKey);
    const response = queryClient.getQueryData<BotThreadListResponse>(
      query.queryKey,
    );
    if (botId === null || response === undefined) continue;
    for (const thread of response.threads) {
      entries.push({
        lowerCased: thread.threadId.toLowerCase(),
        held: heldEntry(botId, thread, activeLifetime),
        answeredAt: query.state.dataUpdatedAt,
      });
    }
  }
  return entries
    .sort((a, b) => {
      const byId = compareCodeUnits(a.lowerCased, b.lowerCased);
      return byId !== 0 ? byId : b.answeredAt - a.answeredAt;
    })
    .map(({ lowerCased, held }): readonly [string, HeldBotThread] => [
      lowerCased,
      held,
    ]);
}

/** The order `<` reads strings in, which the prefix search relies on. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** The bot a thread list was read for: its params follow the method in the key. */
function threadListBotId(queryKey: QueryKey): string | null {
  const params = queryKey[queryKey.indexOf(THREAD_LIST_METHOD) + 1];
  if (typeof params !== "object" || params === null) return null;
  if (!("botId" in params) || typeof params.botId !== "string") return null;
  return params.botId;
}

function heldEntry(
  botId: string,
  thread: BotThreadSummary,
  botLifetime: number,
): HeldBotThread {
  let byBot = heldEntries.get(thread);
  if (byBot === undefined) {
    byBot = new Map();
    heldEntries.set(thread, byBot);
  }
  const key = `${botId}\u0000${botLifetime}`;
  let entry = byBot.get(key);
  if (entry === undefined) {
    entry = { botId, thread, botLifetime };
    byBot.set(key, entry);
  }
  return entry;
}
