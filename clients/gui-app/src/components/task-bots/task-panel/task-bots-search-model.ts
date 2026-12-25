import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { chatSearchMatcher } from "@/components/epic-canvas/sidebar/chat-search-fuzzy";
import { threadWritten } from "@/components/task-bots/chat-authority";
import {
  awaitsParentKind,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  chatSearchSlice,
  isBotByCensusAlone,
  titleContains,
} from "@/lib/bots-in-tasks/chat-search-slice";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import { chatProjectionFromAnswer } from "@/stores/epics/open-epic/projection-helpers";
import { agreedChatRetraction } from "@/stores/epics/open-epic/chat-retraction";
import type { ConfirmedChatDeletion } from "@/stores/epics/open-epic/store";
import type {
  ChatProjection,
  ChatRetractions,
} from "@/stores/epics/open-epic/types";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import type { TeammateTaskBot } from "./teammate-task-chats";
import type { ThreadsOfOwnBots } from "./use-teammate-task-bots";

/** What a search result is, as the Bots panel names and opens it. */
export type TaskSearchSubject =
  | {
      readonly kind: "bot";
      readonly chat: TaskChatRow;
      readonly ordinaryTeamChat?: true;
    }
  | {
      readonly kind: "thread";
      readonly chat: TaskChatRow;
      readonly bot: TaskChatRow;
    }
  /** Started under `bot` or under one of its threads, at any depth. */
  | {
      readonly kind: "agent";
      readonly chat: TaskChatRow;
      readonly bot: TaskChatRow;
    }
  | { readonly kind: "teammate-bot"; readonly chat: CloudChatSummaryV14 }
  | {
      readonly kind: "teammate-thread";
      readonly chat: CloudChatSummaryV14;
    }
  /**
   * A chat of the task the Bots list has no place for: an artifact's chat, an
   * archived chat, an agent under no listed bot, or one the open task does not
   * hold.
   */
  | {
      readonly kind: "other";
      readonly chatId: string;
      readonly title: string;
      readonly titleKind: ChatTitleKind;
      /** A nested chat of the task that no computer has stated a kind for. */
      readonly unstatedNested: boolean;
      /**
       * Whose chat it is and the computer it is on, where known. Another
       * chat can hold the same id, and is not this one.
       */
      readonly ownerUserId: string | null;
      readonly hostId: string | null;
    };

/**
 * Which message search a match came from. A bot's and a thread's chats are
 * searched in what the bots view draws (`own-words`): the person's own
 * messages and what the bot sent them, or, on a host that cannot search the
 * bot's replies, the person's own messages alone. Their other text (the
 * bot's hidden prose, tool output, other agents' messages) would land on
 * what the bots view does not draw.
 */
export type TaskSearchMessageSource = "own-words";

export interface TaskSearchMessageHit {
  readonly match: ChatSearchMessageMatch;
  readonly source: TaskSearchMessageSource;
}

export interface TaskSearchResult {
  readonly key: string;
  readonly subject: TaskSearchSubject;
  /** Its matching messages, when its message text matched. */
  readonly message: TaskSearchMessageHit | null;
  /** The chat a host's title row named, for one of the person's own. */
  readonly identity: TaskSearchChatIdentity | null;
}

export interface TaskSearchResults {
  /** The task's bots, their threads and their agents, own and teammates'. */
  readonly inBots: ReadonlyArray<TaskSearchResult>;
  readonly other: ReadonlyArray<TaskSearchResult>;
}

/** A chat matched by its title, under the key its result takes. */
export interface TaskSearchTitleMatch {
  readonly key: string;
  readonly subject: TaskSearchSubject;
  /**
   * The chat the host's row names, for a bot or thread of the person's own
   * it matched: what the result shows and opens, exactly. `null` where the
   * panel matched the title itself, and for a teammate's, which opens by its
   * published entry.
   */
  readonly identity: TaskSearchChatIdentity | null;
}

/** A chat by its owner, its id and the computer that made it. */
export interface TaskSearchChatIdentity {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly hostId: string;
}

/**
 * Whether a held chat is exactly the chat `identity` names. A held chat that
 * names no computer is on the session's host, and one that names no owner
 * is the viewer's.
 */
export function heldChatIs(
  held: { readonly hostId: string | null; readonly userId: string | null },
  identity: TaskSearchChatIdentity,
  session: {
    readonly sessionHostId: string | null;
    readonly viewerUserId: string;
  },
): boolean {
  return (
    (held.hostId ?? session.sessionHostId) === identity.hostId &&
    (held.userId ?? session.viewerUserId) === identity.ownerUserId
  );
}

const TITLE_KIND_OF_ROLE: Readonly<Record<TaskChatRole, ChatTitleKind>> = {
  bot: "bot",
  thread: "thread",
  agent: "agent",
  "artifact-chat": "chat",
};

/**
 * What a search of the task reads that its query does not change: where each
 * chat sits in the panel, and the titles a query is matched against. A
 * keystroke reuses it, so it walks only the titles, and only the last
 * query's matches where those are all the new query can match.
 */
export interface TaskSearchIndex {
  readonly subjects: ReadonlyMap<string, TaskSearchSubject>;
  /** The listed chats whose title matches `query`, best first. */
  readonly matchTitles: (query: string) => ReadonlyArray<TaskSearchTitleMatch>;
}

/**
 * Titles are read from what the panel lists: chats that are not archived
 * unless `showArchived`, threads someone has written in, and teammates' bots
 * and threads.
 */
export function taskSearchIndex(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly teammates: ReadonlyArray<TeammateTaskBot>;
  readonly threadsOfOwnBots: ThreadsOfOwnBots;
  readonly showArchived: boolean;
}): TaskSearchIndex {
  const subjects = taskSearchSubjects(input);
  const candidates = titleCandidates(input, subjects);
  const match = chatSearchMatcher(
    [...candidates].map(([id, subject]) => ({ id, title: titleOf(subject) })),
  );
  return {
    subjects,
    matchTitles: (query) => {
      return match(query).flatMap((row) => {
        const subject = candidates.get(row.id);
        return subject === undefined
          ? []
          : [{ key: row.id, subject, identity: null }];
      });
    },
  };
}

/**
 * The task's bots and threads matched by title (from one character) and by
 * message text (the host's answers), each chat once: a chat that matched both keeps its
 * title rank and carries its messages. Title matches come first, best first,
 * then chats that matched by message alone, in the host's order.
 *
 * A message match is kept whatever its chat's state, as the host answers it,
 * from `ownWords`, for a bot or a thread.
 */
export function taskSearchResults(
  index: TaskSearchIndex,
  input: {
    readonly query: string;
    /** Matches in what the bots view draws: the person's words and the bot's replies. */
    readonly ownWords: ReadonlyArray<ChatSearchMessageMatch>;
  },
): TaskSearchResults {
  const { subjects } = index;
  // The matcher answers a blank query with every row; a blank query matches
  // no title here.
  const titleMatches =
    input.query.trim().length === 0 ? [] : index.matchTitles(input.query);
  const hits = messageHitsByChat(input, subjects);
  const results: TaskSearchResult[] = [];
  const listed = new Set<string>();
  for (const { key, subject } of titleMatches) {
    const ownChat = isOwnSubject(subject);
    results.push({
      key,
      subject,
      message: ownChat ? (hits.get(key) ?? null) : null,
      identity: null,
    });
    if (ownChat) listed.add(key);
  }
  results.push(...messageOnlyResults(hits, listed, subjects));
  const found = results.filter((result) => isSearchable(result.subject));
  return {
    inBots: found.filter((result) => result.subject.kind !== "other"),
    other: found.filter((result) => result.subject.kind === "other"),
  };
}

/**
 * The results of a search whose titles a host matched: `titles` in the
 * host's order, every one under Results wherever the panel places its chat,
 * each with its own chat's message hit when it has one; then the chats that
 * matched by message alone, as {@link taskSearchResults} places them.
 *
 * A message hit is in a chat on `messageHostId`, the host that searched its
 * messages and the session's. A held chat of the same id that is another
 * owner's, or on another computer, is another chat: the hit is not its, and
 * stands nowhere, as the panel cannot tell what its own chat is.
 */
export function servedTaskSearchResults(
  index: TaskSearchIndex,
  input: {
    readonly titles: ReadonlyArray<TaskSearchTitleMatch>;
    readonly ownWords: ReadonlyArray<ChatSearchMessageMatch>;
    readonly messageHostId: string;
    readonly viewerUserId: string;
  },
): TaskSearchResults {
  const { subjects } = index;
  const hits = new Map(
    [...messageHitsByChat(input, subjects)].filter(([chatId, hit]) =>
      hitIsInChat(hit, subjects.get(chatId), input),
    ),
  );
  const titled: TaskSearchResult[] = [];
  const listed = new Set<string>();
  for (const { key, subject, identity } of input.titles) {
    if (!isSearchable(subject)) continue;
    const chatId = ownChatIdOf(subject);
    titled.push({
      key,
      subject,
      message: chatId === null ? null : (hits.get(chatId) ?? null),
      identity,
    });
    if (chatId !== null) listed.add(chatId);
  }
  const messageOnly = messageOnlyResults(hits, listed, subjects).filter(
    (result) => isSearchable(result.subject),
  );
  return {
    inBots: [
      ...titled,
      ...messageOnly.filter((result) => result.subject.kind !== "other"),
    ],
    other: messageOnly.filter((result) => result.subject.kind === "other"),
  };
}

/** The chats that matched by message alone, in the host's order. */
function messageOnlyResults(
  hits: ReadonlyMap<string, TaskSearchMessageHit>,
  listed: ReadonlySet<string>,
  subjects: ReadonlyMap<string, TaskSearchSubject>,
): TaskSearchResult[] {
  const results: TaskSearchResult[] = [];
  for (const [chatId, hit] of hits) {
    if (listed.has(chatId)) continue;
    results.push({
      key: chatId,
      subject: subjects.get(chatId) ?? {
        kind: "other",
        chatId,
        title: hit.match.title,
        titleKind: "chat",
        unstatedNested: false,
        ownerUserId: hit.match.ownerUserId,
        hostId: null,
      },
      message: hit,
      identity: null,
    });
  }
  return results;
}

/**
 * Whether `hit`, found on `messageHostId`, is in the chat `subject` is: the
 * same owner and that host. A chat that names no owner is the viewer's, and
 * one that names no computer is on the session's, which searched it.
 */
function hitIsInChat(
  hit: TaskSearchMessageHit,
  subject: TaskSearchSubject | undefined,
  session: { readonly messageHostId: string; readonly viewerUserId: string },
): boolean {
  if (subject === undefined) return false;
  return (
    (ownerOf(subject) ?? session.viewerUserId) === hit.match.ownerUserId &&
    (hostOf(subject) ?? session.messageHostId) === session.messageHostId
  );
}

/** The id of a result's chat where it is the person's own, else `null`. */
function ownChatIdOf(subject: TaskSearchSubject): string | null {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "agent":
      return subject.chat.id;
    case "other":
      return subject.chatId;
    case "teammate-bot":
    case "teammate-thread":
      return null;
  }
}

/** The computer a result's chat is on, where the task knows it. */
function hostOf(subject: TaskSearchSubject): string | null {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "agent":
      return subject.chat.hostId;
    case "other":
      return subject.hostId;
    case "teammate-bot":
    case "teammate-thread":
      return subject.chat.ownerHostId;
  }
}

/** Whose chat a result is, where the task knows. */
function ownerOf(subject: TaskSearchSubject): string | null {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "agent":
      return subject.chat.userId;
    case "other":
      return subject.ownerUserId;
    case "teammate-bot":
    case "teammate-thread":
      return subject.chat.identity.ownerUserId;
  }
}

/** What a host's title rows name that the panel may yet draw. */
export interface ServedTitlesPending {
  /**
   * A row names a teammate's unarchived chat the cloud list does not, which
   * may only be late: what it says of the search is not known yet.
   */
  readonly awaitsTeammates: boolean;
  /**
   * The keys of the rows naming a bot or thread of the person's own that the
   * task, listing every chat, does not hold yet: each draws once the task
   * holds it.
   */
  readonly awaitedOwn: ReadonlyArray<string>;
}

/** A host's title matches as the panel's results. */
export interface ServedTitleMatches extends ServedTitlesPending {
  readonly matches: ReadonlyArray<TaskSearchTitleMatch>;
}

/**
 * A host's title matches as the panel's results, in its order, each keyed by
 * the row's owner, id and computer, the chat it names whether the task holds
 * it or not. A row whose chat this app has since deleted (`deleted`, by its
 * owner, id and computer) matches nothing. Otherwise:
 *  - a chat the task holds as that chat ({@link heldChatIs}) is placed as
 *    the panel places it, while the saved filter shows it: an archived one
 *    only while archived chats show (`showArchived`), as the task holds it
 *    now. One being moved to another computer is left out, as the list
 *    leaves it;
 *  - a teammate's bot or thread is the one the panel lists from the cloud
 *    under that owner, id and computer, read again from the same rows when
 *    the cloud list catches up. The panel lists no archived teammate chat,
 *    so a row the host says is archived finds none either. That
 *    list alone says a teammate's chat is gone: no retraction (`retracted`)
 *    takes one away or ends the wait for one;
 *  - a bot or thread of the person's own (as the row's origin and owner
 *    say) the task does not hold is drawn from its row, under the row's own
 *    name, where the task reads a chat it does not hold by id (`readsUnheld`)
 *    and so can open it. Where it lists every chat, the row draws once the
 *    task holds its chat. A chat that was retracted matches nothing. One a
 *    replaced session still shows under the id waits for this session's
 *    first answer, as one not held does.
 * A held chat of another owner or computer under the same id is another
 * chat: it never stands in for the row, and the row's own chat, which the
 * task cannot hold beside it, is left out unless it is a teammate's.
 *
 * The held bots no host names ({@link isBotByCensusAlone}) follow, matched
 * here by the same rule. One whose row now states its kind is matched above.
 */
export function servedTitleMatches(
  input: ServedTitleInput,
): ServedTitleMatches {
  const held = new Map(input.chats.map((chat) => [chat.id, chat]));
  const teammates = teammateSubjects(input.teammates, input.threadsOfOwnBots);
  const matches: TaskSearchTitleMatch[] = [];
  const awaitedOwn: string[] = [];
  let awaitsTeammates = false;
  for (const row of input.rows) {
    const place = titleRowPlace(row, held.get(row.chatId), teammates, input);
    switch (place.kind) {
      case "match":
        matches.push(place.match);
        break;
      case "awaits-own":
        awaitedOwn.push(place.key);
        break;
      case "awaits-teammate":
        awaitsTeammates = true;
        break;
      case "none":
        break;
    }
  }
  const placed = new Set(matches.map((match) => match.subject));
  for (const match of censusBotMatches(input)) {
    if (!placed.has(match.subject)) matches.push(match);
  }
  return { matches, awaitsTeammates, awaitedOwn };
}

/** The held bots only the task's census reads as bots whose title contains the query. */
function censusBotMatches(
  input: ServedTitleInput,
): ReadonlyArray<TaskSearchTitleMatch> {
  const { census, provisional, query, showArchived, subjects } = input;
  return input.chats.flatMap((chat): TaskSearchTitleMatch[] => {
    const subject = subjects.get(chat.id);
    if (
      subject === undefined ||
      Object.hasOwn(provisional, chat.id) ||
      (chat.archivedAt !== null && !showArchived) ||
      !isBotByCensusAlone(classifiableChat(chat), census) ||
      !titleContains(chat.title, query)
    ) {
      return [];
    }
    return [{ key: chat.id, subject, identity: null }];
  });
}

interface ServedTitleInput {
  /** The text the host answered for. */
  readonly query: string;
  readonly census: TaskChatCensus;
  readonly rows: ReadonlyArray<ChatRecordSummaryV116>;
  readonly subjects: ReadonlyMap<string, TaskSearchSubject>;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly teammates: ReadonlyArray<TeammateTaskBot>;
  readonly threadsOfOwnBots: ThreadsOfOwnBots;
  readonly viewerUserId: string;
  readonly sessionHostId: string;
  readonly readsUnheld: boolean;
  readonly showArchived: boolean;
  readonly retracted: ChatRetractions;
  readonly deleted: ReadonlyArray<ConfirmedChatDeletion>;
  /**
   * The rows a replaced session showed, held until this session's first
   * list answer (`recordStandIns.provisionalChatSourceHosts`).
   */
  readonly provisional: Readonly<Record<string, unknown>>;
}

/** What one title row comes to in the panel. */
type TitleRowPlace =
  | { readonly kind: "match"; readonly match: TaskSearchTitleMatch }
  | { readonly kind: "awaits-own"; readonly key: string }
  | { readonly kind: "awaits-teammate" }
  | { readonly kind: "none" };

const NO_PLACE: TitleRowPlace = { kind: "none" };

function titleRowPlace(
  row: ChatRecordSummaryV116,
  chat: TaskChatRow | undefined,
  teammates: ReadonlyMap<string, TaskSearchSubject>,
  input: ServedTitleInput,
): TitleRowPlace {
  if (deletedHere(input.deleted, row)) return NO_PLACE;
  const key = rowIdentityKey(row);
  const identity = rowIdentity(row);
  const heldAs =
    chat === undefined ? "unheld" : heldRowAgrees(chat, identity, input);
  if (heldAs === "hidden") return NO_PLACE;
  const { viewerUserId } = input;
  const projected = chatProjectionFromAnswer(row, viewerUserId);
  if (heldAs === "same") {
    const subject = input.subjects.get(row.chatId);
    return subject === undefined ||
      (subject.kind === "thread" && !threadWritten(subject.chat))
      ? NO_PLACE
      : { kind: "match", match: { key, subject, identity } };
  }
  if (!projected.ownedByViewer) return teammateRowPlace(row, key, teammates);
  // A chat a replaced session showed under the id is not this session's
  // answer for it: the row waits for that answer, as one not held does.
  if (heldAs === "provisional") return { kind: "awaits-own", key };
  if (
    heldAs === "other" ||
    agreedChatRetraction(input.retracted, identity) !== null
  ) {
    return NO_PLACE;
  }
  const subject = ownUnheldSubject(row, projected);
  if (subject === null) return NO_PLACE;
  return input.readsUnheld
    ? { kind: "match", match: { key, subject, identity } }
    : { kind: "awaits-own", key };
}

/**
 * A teammate's row: the bot or thread the cloud list publishes under its
 * owner, id and computer, or, while it lists none, a wait on that list. A
 * retraction does not end it: that list alone says a teammate's chat is gone.
 */
function teammateRowPlace(
  row: ChatRecordSummaryV116,
  key: string,
  teammates: ReadonlyMap<string, TaskSearchSubject>,
): TitleRowPlace {
  if (row.archived) return NO_PLACE;
  const subject = teammates.get(key);
  return subject === undefined
    ? { kind: "awaits-teammate" }
    : { kind: "match", match: { key, subject, identity: null } };
}

/**
 * Whether the held `chat` is the chat `identity` names (`same`), another
 * under its id (`other`), that chat left out of the list (`hidden`: being
 * moved to another computer, or archived while archived chats do not show),
 * or a row a replaced session showed, which says neither (`provisional`).
 */
function heldRowAgrees(
  chat: TaskChatRow,
  identity: TaskSearchChatIdentity,
  session: {
    readonly sessionHostId: string;
    readonly viewerUserId: string;
    readonly showArchived: boolean;
    readonly provisional: Readonly<Record<string, unknown>>;
  },
): "same" | "other" | "hidden" | "provisional" {
  if (Object.hasOwn(session.provisional, chat.id)) return "provisional";
  if (!heldChatIs(chat, identity, session)) return "other";
  const hidden =
    chat.pendingMove || (chat.archivedAt !== null && !session.showArchived);
  return hidden ? "hidden" : "same";
}

/** Whether this app deleted the chat `row` names, and its host confirmed it. */
function deletedHere(
  deleted: ReadonlyArray<ConfirmedChatDeletion>,
  row: ChatRecordSummaryV116,
): boolean {
  return deleted.some(
    (deletion) =>
      deletion.chatId === row.chatId &&
      deletion.ownerUserId === row.ownerUserId &&
      deletion.originHostId === row.originHostId,
  );
}

function rowIdentity(row: ChatRecordSummaryV116): TaskSearchChatIdentity {
  return {
    chatId: row.chatId,
    ownerUserId: row.ownerUserId,
    hostId: row.originHostId,
  };
}

function rowIdentityKey(row: ChatRecordSummaryV116): string {
  return JSON.stringify([row.ownerUserId, row.chatId, row.originHostId]);
}

/** The teammates' bots and threads the panel lists, by owner, id and computer. */
function teammateSubjects(
  teammates: ReadonlyArray<TeammateTaskBot>,
  threadsOfOwnBots: ThreadsOfOwnBots,
): ReadonlyMap<string, TaskSearchSubject> {
  const byIdentity = new Map<string, TaskSearchSubject>();
  const keyOf = (chat: CloudChatSummaryV14): string =>
    JSON.stringify([
      chat.identity.ownerUserId,
      chat.identity.chatId,
      chat.ownerHostId,
    ]);
  for (const bot of teammates) {
    byIdentity.set(keyOf(bot.chat), { kind: "teammate-bot", chat: bot.chat });
  }
  const threads = [
    ...teammates.map((bot) => bot.threads),
    ...threadsOfOwnBots.values(),
  ].flat();
  for (const thread of threads) {
    byIdentity.set(keyOf(thread), { kind: "teammate-thread", chat: thread });
  }
  return byIdentity;
}

/**
 * The person's own bot or thread a row names that the task does not hold, as
 * `chat`, its projection, places it; `null` for a worker, a thread nobody has
 * written in, or one being moved.
 */
function ownUnheldSubject(
  row: ChatRecordSummaryV116,
  chat: ChatProjection,
): TaskSearchSubject | null {
  if (chat.pendingMove) return null;
  const slice = chatSearchSlice(classifiableChat(chat));
  if (slice === "workers") return null;
  if (slice === "threads" && !threadWritten(chat)) return null;
  return {
    kind: "other",
    chatId: row.chatId,
    title: row.title,
    titleKind: slice === "bots" ? "bot" : "thread",
    unstatedNested: false,
    ownerUserId: row.ownerUserId,
    hostId: row.originHostId,
  };
}

/**
 * Whether the search shows a result: a bot or a thread, the person's or a
 * teammate's, and a nested chat no computer has stated a kind for. The panel
 * lists no worker, so its search finds none, by title or by message. A nested
 * chat with no stated kind reads as a worker by its position alone, yet a
 * person may have written it, and the search can be its only way in.
 */
function isSearchable(subject: TaskSearchSubject): boolean {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "teammate-bot":
    case "teammate-thread":
      return true;
    case "agent":
      return subject.chat.chatKind === null;
    case "other":
      return (
        subject.unstatedNested ||
        subject.titleKind === "bot" ||
        subject.titleKind === "thread"
      );
  }
}

/**
 * Each bot's and thread's message hit, in the order the host ranked them.
 */
function messageHitsByChat(
  input: {
    readonly ownWords: ReadonlyArray<ChatSearchMessageMatch>;
  },
  subjects: ReadonlyMap<string, TaskSearchSubject>,
): ReadonlyMap<string, TaskSearchMessageHit> {
  const hits = new Map<string, TaskSearchMessageHit>();
  for (const match of input.ownWords) {
    const subject = subjects.get(match.chatId);
    if (subject === undefined || !searchedInOwnWords(subject)) continue;
    hits.set(match.chatId, { match, source: "own-words" });
  }
  return hits;
}

/**
 * A bot's or a thread's chat, listed or not: an archived one, or a thread of
 * an archived bot, still draws as a bot's conversation.
 */
function searchedInOwnWords(subject: TaskSearchSubject): boolean {
  switch (subject.kind) {
    case "bot":
    case "thread":
      return true;
    case "other":
      return subject.titleKind === "bot" || subject.titleKind === "thread";
    case "agent":
    case "teammate-bot":
    case "teammate-thread":
      return false;
  }
}

/**
 * The rows the title search reads, by the key their result takes: the
 * person's own chats the panel lists, and their teammates' bots and threads.
 */
function titleCandidates(
  input: {
    readonly chats: ReadonlyArray<TaskChatRow>;
    readonly teammates: ReadonlyArray<TeammateTaskBot>;
    readonly threadsOfOwnBots: ThreadsOfOwnBots;
    readonly showArchived: boolean;
  },
  subjects: ReadonlyMap<string, TaskSearchSubject>,
): ReadonlyMap<string, TaskSearchSubject> {
  const candidates = new Map<string, TaskSearchSubject>();
  for (const chat of input.chats) {
    if (chat.pendingMove) continue;
    if (chat.archivedAt !== null && !input.showArchived) continue;
    const subject = subjects.get(chat.id);
    if (subject === undefined) continue;
    if (subject.kind === "thread" && !threadWritten(chat)) continue;
    candidates.set(chat.id, subject);
  }
  for (const bot of input.teammates) {
    candidates.set(bot.key, { kind: "teammate-bot", chat: bot.chat });
    for (const thread of bot.threads) {
      // The person's own is among `chats` above once its record has arrived.
      if (thread.isOwnedByViewer && subjects.has(thread.identity.chatId))
        continue;
      candidates.set(`${bot.key}:${thread.identity.chatId}`, {
        kind: "teammate-thread",
        chat: thread,
      });
    }
  }
  for (const threads of input.threadsOfOwnBots.values()) {
    for (const thread of threads) {
      candidates.set(cloudChatRowKey(thread.identity), {
        kind: "teammate-thread",
        chat: thread,
      });
    }
  }
  return candidates;
}

/** The title a result is matched by: the name its row shows. */
export function titleOf(subject: TaskSearchSubject): string {
  switch (subject.kind) {
    case "bot":
      return displayTitle(subject.chat.title, "bot");
    case "thread":
      return displayTitle(subject.chat.title, "thread");
    case "agent":
      return displayTitle(subject.chat.title, "agent");
    case "teammate-bot":
      return displayTitle(subject.chat.title ?? "", "bot");
    case "teammate-thread":
      return displayTitle(subject.chat.title ?? "", "thread");
    case "other":
      return displayTitle(subject.title, subject.titleKind);
  }
}

function isOwnSubject(subject: TaskSearchSubject): boolean {
  return subject.kind !== "teammate-bot" && subject.kind !== "teammate-thread";
}

/**
 * Where each of the task's chats sits in the Bots panel: a listed bot, a
 * thread of one, an agent under one, or nowhere in it.
 */
function taskSearchSubjects(input: {
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReadonlyMap<string, TaskSearchSubject> {
  const census = censusOf({
    chatIds: input.chats.map((chat) => chat.id),
    uncheckedChatIds: input.uncheckedChatIds,
  });
  const byId = new Map(input.chats.map((chat) => [chat.id, chat]));
  const placed = input.chats.map((chat) => ({
    chat,
    role: classifyTaskChat(classifiableChat(chat), census),
  }));
  const roles = new Map(placed.map(({ chat, role }) => [chat.id, role]));
  const botsById = new Map(input.bots.map((bot) => [bot.chat.id, bot]));
  const listedBotOf = (chat: TaskChatRow): TaskBotSummary | null => {
    const seen = new Set<string>();
    let current: TaskChatRow | undefined = chat;
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      // Under an archived thread or agent, it is in no listed bot's group.
      if (current.archivedAt !== null) return null;
      const role = roles.get(current.id);
      if (role === "bot") return botsById.get(current.id) ?? null;
      if (role === "thread") {
        return current.threadOf === null
          ? null
          : (botsById.get(current.threadOf) ?? null);
      }
      if (role !== "agent" || current.parentId === null) return null;
      current = byId.get(current.parentId);
    }
    return null;
  };
  const subjects = new Map<string, TaskSearchSubject>();
  for (const { chat, role } of placed) {
    subjects.set(chat.id, subjectOf(chat, role, listedBotOf(chat)));
  }
  return subjects;
}

function subjectOf(
  chat: TaskChatRow,
  role: TaskChatRole,
  bot: TaskBotSummary | null,
): TaskSearchSubject {
  if (bot !== null) {
    if (role === "bot") {
      return {
        kind: "bot",
        chat,
        ...(bot.ordinaryTeamChat === true ? { ordinaryTeamChat: true } : {}),
      };
    }
    if (role === "thread") return { kind: "thread", chat, bot: bot.chat };
    if (role === "agent") return { kind: "agent", chat, bot: bot.chat };
  }
  return {
    kind: "other",
    chatId: chat.id,
    title: chat.title,
    unstatedNested: role === "agent" && chat.chatKind === null,
    // A chat whose parent's kind is not confirmed yet is no bot to name.
    titleKind: awaitsParentKind(classifiableChat(chat))
      ? "chat"
      : TITLE_KIND_OF_ROLE[role],
    ownerUserId: chat.userId,
    hostId: chat.hostId,
  };
}
