import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { countOf } from "@/lib/task-bots/bot-rules-copy";

/** `not-known`: its computer has not said yet what the chat is. */
type BeforeNowKind = "bot" | "thread" | "worker" | "not-known";

/** One chat of the task: where it stood before, and what it is now. */
export interface BeforeNowChat {
  readonly id: string;
  readonly name: string;
  /** The look of a bot's face, `null` for the one its id gives. */
  readonly appearance: ChatAppearance | null;
  readonly wasUnder: string | null;
  readonly kind: BeforeNowKind;
  /** The chat it stands under now. A thread can stand under another thread. */
  readonly isUnder: string | null;
  /** The bot a thread belongs to. */
  readonly threadOf: string | null;
  readonly isNew: boolean;
  /**
   * Drawn only while another chat stands under it, so that one keeps its
   * place. It is in no number of its own.
   */
  readonly isArchived: boolean;
  readonly searchOnly?: boolean;
}

export interface BeforeNowRow {
  readonly chat: BeforeNowChat;
  /** How many steps in from the first row it stands under. */
  readonly depth: number;
}

/** What stands together on the Now side: a bot with its threads and workers. */
export interface NowGroup {
  /** A bot, a chat not known yet, or one whose upper chat cannot be shown. */
  readonly top: BeforeNowChat;
  readonly threads: readonly BeforeNowRow[];
  /**
   * At any depth, also those under a thread. A thread that stands under one of
   * them is here too, at its place.
   */
  readonly workers: readonly BeforeNowRow[];
  /** How many archived workers it has that are not among them. */
  readonly archivedWorkers: number;
}

/**
 * One old top chat with all that stood under it, and what came out of it. With
 * `before` empty, a chat at the top of Now that Before does not show.
 */
export interface BeforeNowPair {
  readonly id: string;
  readonly before: readonly BeforeNowRow[];
  readonly now: readonly NowGroup[];
  /** With `now` empty, the chat its old top chat is drawn under. */
  readonly movedUnder: BeforeNowChat | null;
}

type Chats = ReadonlyMap<string, BeforeNowChat>;
type Links = Map<string, string | null>;
/** The chats right under each chat, in the list's order. `null`: the top ones. */
type Lower = ReadonlyMap<string | null, readonly BeforeNowChat[]>;

/** The two sides of a task's chats, in the order of the list. */
export function beforeNowPairs(
  list: readonly BeforeNowChat[],
): readonly BeforeNowPair[] {
  const chats = byId(list);
  const old = byId(list.filter((chat) => !chat.isNew));
  const lowerBefore = lowerChats(
    old,
    soundLinks(old, (chat) => chat.wasUnder),
  );
  const nowLinks = linksNow(chats);
  const lowerNow = lowerChats(chats, nowLinks);
  const archived = archivedWorkers(chats, nowLinks, lowerNow);
  const nowGroup = (top: BeforeNowChat): NowGroup => ({
    top,
    ...chatsUnder(top, lowerNow),
    archivedWorkers: archived.get(top.id) ?? 0,
  });
  const topsNow = new Set(lowerNow.get(null));
  const pairs = (lowerBefore.get(null) ?? []).map((top): BeforeNowPair => {
    const before: BeforeNowRow[] = [];
    addBefore(before, top, 0, lowerBefore);
    const now = before.flatMap(({ chat }) =>
      topsNow.delete(chat) ? [nowGroup(chat)] : [],
    );
    const first = firstCounted(before);
    return {
      id: top.id,
      before,
      now,
      movedUnder:
        now.length === 0 && first !== null
          ? topNow(chats, nowLinks, first)
          : null,
    };
  });
  const others = [...topsNow].map((top): BeforeNowPair => ({
    id: top.id,
    before: [],
    now: [nowGroup(top)],
    movedUnder: null,
  }));
  return [...pairs, ...others];
}

export function withoutArchivedWorkerCounts(
  pairs: readonly BeforeNowPair[],
): readonly BeforeNowPair[] {
  return pairs.map((pair) => ({
    ...pair,
    now: pair.now.map((group) =>
      group.archivedWorkers === 0 ? group : { ...group, archivedWorkers: 0 },
    ),
  }));
}

function byId(list: readonly BeforeNowChat[]): Chats {
  return new Map(list.map((chat) => [chat.id, chat]));
}

/** The first chat of the rows that is in the numbers. */
export function firstCounted(
  rows: readonly BeforeNowRow[],
): BeforeNowChat | null {
  return rows.find(({ chat }) => !chat.isArchived)?.chat ?? null;
}

/** How many chats of the rows are in the numbers. */
export function countChats(rows: readonly BeforeNowRow[]): number {
  return rows.filter(({ chat }) => !chat.isArchived).length;
}

/** How many archived chats each side leaves out. */
export function archivedChats(
  list: readonly BeforeNowChat[],
  pairs: readonly BeforeNowPair[],
): { readonly before: number; readonly now: number } {
  const archived = list.filter((chat) => chat.isArchived);
  const before = new Set(pairs.flatMap((pair) => pair.before.map(chatOf)));
  const now = new Set(chatsNow(pairs));
  return {
    before: archived.filter((chat) => !chat.isNew && !before.has(chat)).length,
    now: archived.filter((chat) => !now.has(chat)).length,
  };
}

/** The chats with `text` in their name, and those that are `kept`. */
export function chatsWithName(
  chats: readonly BeforeNowChat[],
  text: string,
  kept: ReadonlySet<string>,
): readonly BeforeNowChat[] {
  const wanted = text.toLowerCase();
  return chats.filter(
    ({ id, name }) => name.toLowerCase().includes(wanted) || kept.has(id),
  );
}

/** The rows of some chats. Those above can be gone: all stand at `depth`. */
function rowsOf(
  rows: readonly BeforeNowRow[],
  ids: ReadonlySet<string>,
  depth: number,
): readonly BeforeNowRow[] {
  return rows.flatMap(({ chat }) =>
    ids.has(chat.id) ? [{ chat, depth }] : [],
  );
}

/** What the groups have of some chats, each with the chat at its top. */
function groupsWithChats(
  groups: readonly NowGroup[],
  ids: ReadonlySet<string>,
): readonly NowGroup[] {
  return groups.flatMap((group) => {
    const threads = rowsOf(group.threads, ids, 0);
    const workers = rowsOf(group.workers, ids, 0);
    return ids.has(group.top.id) || threads.length + workers.length > 0
      ? [{ ...group, threads, workers }]
      : [];
  });
}

/** The same for the pairs: one stays with such a chat on either side. */
export function pairsWithChats(
  pairs: readonly BeforeNowPair[],
  ids: ReadonlySet<string>,
): readonly BeforeNowPair[] {
  return pairs.flatMap((pair) => {
    const top = pair.before.slice(0, 1);
    const inside = rowsOf(pair.before.slice(1), ids, 1);
    const now = groupsWithChats(pair.now, ids);
    return rowsOf(top, ids, 0).length + inside.length + now.length > 0
      ? [{ ...pair, before: [...top, ...inside], now }]
      : [];
  });
}

/** The chats of both sides, pair by pair. One can be there twice. */
export function chatsOfPairs(
  pairs: readonly BeforeNowPair[],
): readonly BeforeNowChat[] {
  return pairs.flatMap((pair) => [
    ...pair.before.map(chatOf),
    ...chatsOfGroups(pair.now),
  ]);
}

export function chatsOfGroups(
  groups: readonly NowGroup[],
): readonly BeforeNowChat[] {
  return groups.flatMap(({ top, threads, workers }) => [
    top,
    ...threads.map(chatOf),
    ...workers.map(chatOf),
  ]);
}

/** The chat and all that goes along with it, nothing for one not among them. */
export function chatWithAllUnder(
  groups: readonly NowGroup[],
  chatId: string,
): readonly BeforeNowChat[] {
  for (const { top, threads, workers } of groups) {
    const chats = [top, ...[...threads, ...workers].map(chatOf)];
    const first = chats.find(({ id }) => id === chatId);
    if (first === undefined) continue;
    const found = new Set([first]);
    // A set also walks what is added to it meanwhile.
    for (const { id } of found)
      for (const chat of chats) if (chat.isUnder === id) found.add(chat);
    return [...found];
  }
  return [];
}

function chatOf(row: BeforeNowRow): BeforeNowChat {
  return row.chat;
}

function chatsNow(pairs: readonly BeforeNowPair[]): readonly BeforeNowChat[] {
  return chatsOfGroups(pairs.flatMap((pair) => pair.now));
}

/** "5 bots, 2 threads, 1 not updated yet", without a part that has none. */
export function nowCounts(pairs: readonly BeforeNowPair[]): string {
  return countsByKind(chatsNow(pairs));
}

/** The same words for some chats of the Now side. */
export function countsByKind(chats: readonly BeforeNowChat[]): string {
  const kinds = chats.flatMap((chat) => (chat.isArchived ? [] : [chat.kind]));
  return (["bot", "thread", "worker", "not-known"] as const)
    .map((kind) => ({ kind, n: kinds.filter((each) => each === kind).length }))
    .flatMap(({ kind, n }) => {
      if (n === 0) return [];
      return kind === "not-known"
        ? [`${String(n)} not updated yet`]
        : [countOf(n, kind)];
    })
    .join(", ");
}

/**
 * The upper chat of each chat, `null` for none. A link that names no chat of
 * the list, or that is part of a circle (a chat under itself is one), is cut.
 */
function soundLinks(
  chats: Chats,
  linkOf: (chat: BeforeNowChat) => string | null,
): Links {
  const upper = (chat: BeforeNowChat): BeforeNowChat | null => {
    const link = linkOf(chat);
    return link === null ? null : (chats.get(link) ?? null);
  };
  const links: Links = new Map();
  for (const first of chats.values()) {
    const path = new Set<BeforeNowChat>();
    let chat: BeforeNowChat | null = first;
    while (chat !== null && !links.has(chat.id) && !path.has(chat)) {
      path.add(chat);
      chat = upper(chat);
    }
    // The walk came back to `chat`, so from there on the path is a circle.
    let inCircle = false;
    for (const step of path) {
      inCircle ||= step === chat;
      links.set(step.id, inCircle ? null : (upper(step)?.id ?? null));
    }
  }
  return links;
}

/**
 * A bot stands at the top, and so does a chat not known yet. A thread with a
 * cut link stands under its bot.
 */
function linksNow(chats: Chats): Links {
  const links = soundLinks(chats, (chat) =>
    chat.kind === "bot" || chat.kind === "not-known" ? null : chat.isUnder,
  );
  for (const { id, kind, threadOf } of chats.values()) {
    if (kind !== "thread" || threadOf === null || links.get(id) !== null)
      continue;
    if (chats.get(threadOf)?.kind === "bot") links.set(id, threadOf);
  }
  return links;
}

/** Leaves out an archived chat with no other chat under it. */
function lowerChats(chats: Chats, links: Links): Lower {
  const drawn = new Set<string>();
  for (const chat of chats.values()) {
    if (chat.isArchived) continue;
    let id: string | null = chat.id;
    while (id !== null && !drawn.has(id)) {
      drawn.add(id);
      id = links.get(id) ?? null;
    }
  }
  const lower = new Map<string | null, BeforeNowChat[]>();
  for (const chat of chats.values()) {
    if (!drawn.has(chat.id)) continue;
    const upper = links.get(chat.id) ?? null;
    const beside = lower.get(upper);
    if (beside === undefined) lower.set(upper, [chat]);
    else beside.push(chat);
  }
  return lower;
}

function addBefore(
  rows: BeforeNowRow[],
  chat: BeforeNowChat,
  depth: number,
  lower: Lower,
): void {
  rows.push({ chat, depth });
  for (const next of lower.get(chat.id) ?? [])
    addBefore(rows, next, depth + 1, lower);
}

function chatsUnder(
  top: BeforeNowChat,
  lower: Lower,
): Pick<NowGroup, "threads" | "workers"> {
  const threads: BeforeNowRow[] = [];
  const workers: BeforeNowRow[] = [];
  const addUnderWorker = (chat: BeforeNowChat, depth: number): void => {
    for (const next of lower.get(chat.id) ?? []) {
      workers.push({ chat: next, depth });
      addUnderWorker(next, depth + 1);
    }
  };
  const addUnder = (chat: BeforeNowChat, depth: number): void => {
    for (const next of lower.get(chat.id) ?? []) {
      if (next.kind === "thread") {
        threads.push({ chat: next, depth });
        addUnder(next, depth + 1);
      } else {
        workers.push({ chat: next, depth: 0 });
        addUnderWorker(next, 1);
      }
    }
  };
  addUnder(top, 0);
  return { threads, workers };
}

/** The archived workers `lower` leaves out, by the chat at their top. */
function archivedWorkers(
  chats: Chats,
  links: Links,
  lower: Lower,
): ReadonlyMap<string, number> {
  const drawn = new Set([...lower.values()].flat());
  const counts = new Map<string, number>();
  for (const chat of chats.values()) {
    if (chat.kind !== "worker" || drawn.has(chat)) continue;
    const { id } = topNow(chats, links, chat);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function topNow(
  chats: Chats,
  links: Links,
  chat: BeforeNowChat,
): BeforeNowChat {
  const upper = chats.get(links.get(chat.id) ?? "");
  return upper === undefined ? chat : topNow(chats, links, upper);
}
