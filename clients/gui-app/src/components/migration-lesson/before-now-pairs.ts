import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { countOf } from "@/lib/task-bots/bot-rules-copy";

type BeforeNowKind = "bot" | "thread" | "worker";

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
}

export interface BeforeNowRow {
  readonly chat: BeforeNowChat;
  /** How many steps in from the first row it stands under. */
  readonly depth: number;
}

/** What stands together on the Now side: a bot with its threads and workers. */
export interface NowGroup {
  /** A bot, or a chat whose upper chat cannot be shown. */
  readonly top: BeforeNowChat;
  readonly threads: readonly BeforeNowRow[];
  /**
   * At any depth, also those under a thread. A thread that stands under one of
   * them is here too, at its place.
   */
  readonly workers: readonly BeforeNowRow[];
}

/** One old top chat with all that stood under it, and what came out of it. */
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
  const chats: Chats = new Map(list.map((chat) => [chat.id, chat]));
  const lowerBefore = lowerChats(
    chats,
    soundLinks(chats, (chat) => chat.wasUnder),
  );
  const nowLinks = linksNow(chats);
  const lowerNow = lowerChats(chats, nowLinks);
  return (lowerBefore.get(null) ?? []).map((top): BeforeNowPair => {
    const before: BeforeNowRow[] = [];
    addBefore(before, top, 0, lowerBefore);
    const now = before.flatMap(({ chat }) =>
      nowLinks.get(chat.id) === null ? [nowGroup(chat, lowerNow)] : [],
    );
    return {
      id: top.id,
      before,
      now,
      movedUnder: now.length === 0 ? topNow(chats, nowLinks, top) : null,
    };
  });
}

/** "5 bots, 2 threads, 4 workers", without a part that has none. */
export function nowCounts(pairs: readonly BeforeNowPair[]): string {
  const kinds = pairs
    .flatMap((pair) => pair.now)
    .flatMap(({ top, threads, workers }) => [
      top.kind,
      ...[...threads, ...workers].map(({ chat }) => chat.kind),
    ]);
  return (["bot", "thread", "worker"] as const)
    .map((kind) => ({ kind, n: kinds.filter((each) => each === kind).length }))
    .flatMap(({ kind, n }) => (n === 0 ? [] : [countOf(n, kind)]))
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

/** A bot stands at the top. A thread with a cut link stands under its bot. */
function linksNow(chats: Chats): Links {
  const links = soundLinks(chats, (chat) =>
    chat.kind === "bot" ? null : chat.isUnder,
  );
  for (const { id, kind, threadOf } of chats.values()) {
    if (kind !== "thread" || threadOf === null || links.get(id) !== null)
      continue;
    if (chats.get(threadOf)?.kind === "bot") links.set(id, threadOf);
  }
  return links;
}

function lowerChats(chats: Chats, links: Links): Lower {
  const lower = new Map<string | null, BeforeNowChat[]>();
  for (const chat of chats.values()) {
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

function nowGroup(top: BeforeNowChat, lower: Lower): NowGroup {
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
  return { top, threads, workers };
}

function topNow(
  chats: Chats,
  links: Links,
  chat: BeforeNowChat,
): BeforeNowChat {
  const upper = chats.get(links.get(chat.id) ?? "");
  return upper === undefined ? chat : topNow(chats, links, upper);
}
