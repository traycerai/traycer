/**
 * Pure shaping for the global chat search dialog: how the pages `chat.search`
 * answers fold into the two sections the dialog draws.
 *
 * The host already keeps a chat out of the message section when its title
 * matched, and pages each section independently. What the client adds is the
 * fold across pages: a "show more" page is a separate request, and the index
 * can move between two requests (a chat is renamed, a turn lands), so a chat
 * can come back on a later page of either section. The rule is the one the
 * host states for a single page - a chat is listed once, and a title match
 * wins over a message match - applied to everything on screen.
 */
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import type { OutsideSearchWriter } from "@traycer/protocol/host/chat-search/writer";
import { externalHead } from "@/components/chat/external-sender-label";
import type {
  ChatSearchChatMark,
  ChatSearchChatMatch,
  ChatSearchDateRange,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
  ChatSearchRange,
  ChatSearchResponse,
  ChatSearchRequest,
  ChatSearchRoleFilter,
} from "@traycer/protocol/host/chat-search/schemas";
import type {
  TaskAppearance,
  TaskKind,
} from "@traycer/protocol/host/epic/task-kind";
import { displayTitle, epicDisplayTitle } from "@/lib/display-title";
import type { ChatSearchDatePreset } from "@/stores/chat-search/chat-search-store";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";

/**
 * Filter before the host ranks and pages matches. An assistant document is
 * the bot's own prose. Only a reply document contains what it sent the person.
 * Hosts before chat.search@1.1 can search only the human half of this exchange.
 */
export function conversationSearchFilters(
  servesReplies: boolean,
  role: ChatSearchRoleFilter,
): Pick<ChatSearchRequest, "tiers" | "roleFilter"> {
  if (!servesReplies || role === "human") {
    return { tiers: ["user"], roleFilter: "human" };
  }
  if (role === "event") return { tiers: ["user"], roleFilter: "event" };
  return {
    tiers: role === "assistant" ? ["reply"] : ["user", "reply"],
    roleFilter: "person",
  };
}

/** Title-section rows per page. */
export const CHAT_SEARCH_CHAT_PAGE_SIZE = 5;
/** Message-section groups per page. */
export const CHAT_SEARCH_MESSAGE_PAGE_SIZE = 10;
/** Message rows per page inside one expanded chat. */
export const CHAT_SEARCH_EXPANSION_PAGE_SIZE = 20;
/** Quiet time after the last keystroke before a search is sent. */
export const CHAT_SEARCH_DEBOUNCE_MS = 200;
/** The host searches message text from this many characters; titles from one. */
export const CHAT_SEARCH_BODY_MIN_QUERY_CHARS = 2;

/** `(epicId, ownerUserId, chatId)` - the key the protocol groups results by. */
export function chatSearchGroupKey(group: {
  readonly epicId: string;
  readonly ownerUserId: string;
  readonly chatId: string;
}): string {
  return JSON.stringify([group.epicId, group.ownerUserId, group.chatId]);
}

export interface ChatSearchMergedResults {
  readonly chatMatches: ReadonlyArray<ChatSearchChatMatch>;
  readonly messageMatches: ReadonlyArray<ChatSearchMessageMatch>;
  /**
   * Cursor for the next title page, or `null` when there is none - or when a
   * page already asked for has not answered yet, since its answer is what
   * names the next cursor.
   */
  readonly chatNextCursor: string | null;
  readonly messageNextCursor: string | null;
}

/**
 * Folds the first page and the "show more" pages of each section into what
 * the dialog renders.
 *
 * `moreChats` pages contribute only their title rows and `moreMessages` pages
 * only their message groups: a host before `chat.search@1.2` answers rows of
 * the other section with each, which are not asked for. A page still in flight
 * is `undefined`.
 */
export function mergeChatSearchPages(input: {
  readonly first: ChatSearchResponse;
  readonly moreChats: ReadonlyArray<ChatSearchResponse | undefined>;
  readonly moreMessages: ReadonlyArray<ChatSearchResponse | undefined>;
}): ChatSearchMergedResults {
  const { first, moreChats, moreMessages } = input;
  const chatPages = [first, ...moreChats];
  const messagePages = [first, ...moreMessages];

  const seen = new Set<string>();
  const chatMatches: ChatSearchChatMatch[] = [];
  for (const page of chatPages) {
    for (const match of page?.chatMatches ?? []) {
      const key = chatSearchGroupKey(match);
      if (seen.has(key)) continue;
      seen.add(key);
      chatMatches.push(match);
    }
  }
  // After every title row, not interleaved: a title match on a LATER page
  // still takes the chat out of the message section.
  const messageMatches: ChatSearchMessageMatch[] = [];
  for (const page of messagePages) {
    for (const match of page?.messageMatches ?? []) {
      const key = chatSearchGroupKey(match);
      if (seen.has(key)) continue;
      seen.add(key);
      messageMatches.push(match);
    }
  }

  return {
    chatMatches,
    messageMatches,
    chatNextCursor: lastCursor(chatPages, (page) => page.chatNextCursor),
    messageNextCursor: lastCursor(
      messagePages,
      (page) => page.messageNextCursor,
    ),
  };
}

/** Empty pages in a row a section reads past before it waits to be asked. */
export const CHAT_SEARCH_MAX_EMPTY_PAGES = 20;

/**
 * Where a section's search goes on by itself, or `null`. The host answers a
 * page with no row and a cursor when its time for one request ran out before
 * it found any, so the search is not over and there is nothing to show for it
 * yet. Bounded, so a search nobody is watching does not go on for good.
 */
export function chatSearchUnfinishedCursor(
  pages: ReadonlyArray<ChatSearchResponse | undefined>,
  section: "chats" | "messages",
): string | null {
  const last = pages.at(-1);
  if (last === undefined) return null;
  const lastWithRows = pages.findLastIndex(
    (page) =>
      page !== undefined &&
      (section === "chats" ? page.chatMatches : page.messageMatches).length > 0,
  );
  const emptyPages = pages.length - 1 - lastWithRows;
  if (emptyPages === 0 || emptyPages > CHAT_SEARCH_MAX_EMPTY_PAGES) return null;
  return section === "chats" ? last.chatNextCursor : last.messageNextCursor;
}

function lastCursor(
  pages: ReadonlyArray<ChatSearchResponse | undefined>,
  read: (page: ChatSearchResponse) => string | null,
): string | null {
  const last = pages.at(-1);
  return last === undefined ? null : read(last);
}

/**
 * Folds the pages of one expanded chat (`scope: chat`) into its rows. A row is
 * one document, so `(messageId, tier)` is its identity: a message with both
 * prose and a notice that match is two rows, and a row repeated by a later
 * page is dropped.
 */
export function mergeChatSearchExpansionPages(
  pages: ReadonlyArray<ChatSearchResponse | undefined>,
): {
  readonly messages: ReadonlyArray<ChatSearchMessageHit>;
  readonly nextCursor: string | null;
} {
  const seen = new Set<string>();
  const messages: ChatSearchMessageHit[] = [];
  for (const page of pages) {
    for (const group of page?.messageMatches ?? []) {
      for (const hit of group.messages) {
        const key = JSON.stringify([hit.messageId, hit.tier]);
        if (seen.has(key)) continue;
        seen.add(key);
        messages.push(hit);
      }
    }
  }
  return {
    messages,
    nextCursor: lastCursor(pages, (page) => page.messageNextCursor),
  };
}

export interface HighlightSegment {
  /** UTF-16 offset of this segment in the source text. */
  readonly start: number;
  readonly text: string;
  readonly highlighted: boolean;
}

/**
 * Splits `text` at the protocol's UTF-16 highlight ranges. Ranges are sorted
 * and clamped to the text; one that overlaps an earlier range keeps only its
 * uncovered tail, so a malformed answer never repeats or reorders text.
 */
export function highlightSegments(
  text: string,
  ranges: ReadonlyArray<ChatSearchRange>,
): ReadonlyArray<HighlightSegment> {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const range of sorted) {
    const start = Math.max(cursor, Math.min(range.start, text.length));
    const end = Math.min(range.end, text.length);
    if (end <= start) continue;
    if (start > cursor) {
      segments.push({
        start: cursor,
        text: text.slice(cursor, start),
        highlighted: false,
      });
    }
    segments.push({ start, text: text.slice(start, end), highlighted: true });
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({
      start: cursor,
      text: text.slice(cursor),
      highlighted: false,
    });
  }
  return segments;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const PRESET_SPAN_MS: Readonly<
  Record<Exclude<ChatSearchDatePreset, "any">, number>
> = {
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
  year: 365 * DAY_MS,
};

/** The request's `dateRange` for a preset, measured back from `anchorMs`. */
export function chatSearchDateRange(
  preset: ChatSearchDatePreset,
  anchorMs: number,
): ChatSearchDateRange | null {
  if (preset === "any") return null;
  return { from: anchorMs - PRESET_SPAN_MS[preset], to: null };
}

export function formatMatchCount(count: number): string {
  return count === 1 ? "1 match" : `${count} matches`;
}

export interface CollapsedChatSearchSnippet {
  readonly representative: ChatSearchMessageHit;
  readonly count: number;
  readonly members: ReadonlyArray<
    Pick<ChatSearchMessageHit, "messageId" | "tier">
  >;
}

/**
 * Pass `[best, ...allFetchedHits]` for one chat, across all fetched pages.
 * Document identity is deduplicated first, keeping the first occurrence, so
 * best stays first and remains the highest-ranked representative. Then rows
 * with the same role and whitespace-normalised visible snippet collapse.
 */
export function collapseIdenticalSnippets(
  hits: ReadonlyArray<ChatSearchMessageHit>,
): ReadonlyArray<CollapsedChatSearchSnippet> {
  const seen = new Set<string>();
  const groups = new Map<
    string,
    {
      representative: ChatSearchMessageHit;
      count: number;
      members: Array<Pick<ChatSearchMessageHit, "messageId" | "tier">>;
    }
  >();
  for (const hit of hits) {
    const identity = JSON.stringify([hit.messageId, hit.tier]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const key = JSON.stringify([
      hit.tier,
      hit.writer?.kind,
      hit.writer?.kind === "external" ? hit.writer.provider : null,
      chatSearchRoleLabels(hit).short,
      hit.snippet.text.replace(/\s+/g, " ").trim(),
    ]);
    const member = { messageId: hit.messageId, tier: hit.tier };
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { representative: hit, count: 1, members: [member] });
    } else {
      group.count += 1;
      group.members.push(member);
    }
  }
  return [...groups.values()];
}

export interface ChatSearchRoleLabels {
  readonly short: string;
  readonly full: string;
}

function outsideRoleLabels(writer: OutsideSearchWriter): ChatSearchRoleLabels {
  const service = connectorHeaderLabel(connectorProviderLabel(writer.provider));
  const name = connectorHeaderLabel(writer.displayName ?? "") || service;
  const { place, number } = externalHead({
    sender: writer,
    place: writer.place,
  });
  const label = name + place + (number === null ? "" : " " + number);
  const shown = label === "You" ? `You · ${service}` : label;
  return { short: shown, full: shown };
}

function agentRoleLabels(name: string | null): ChatSearchRoleLabels {
  const label = connectorHeaderLabel(name ?? "");
  const title = label === "You" ? "You · Agent" : label;
  return {
    short: title || "Other agent",
    full: title ? "From " + title : "From another agent",
  };
}

/** Who wrote a row, with compact and accessible vocabulary. */
export function chatSearchRoleLabels(
  hit: Pick<ChatSearchMessageHit, "tier" | "interAgent" | "writer">,
): ChatSearchRoleLabels {
  switch (hit.tier) {
    case "user": {
      const { writer } = hit;
      switch (writer?.kind) {
        case "external":
          return outsideRoleLabels(writer);
        case "self":
          return { short: "You", full: "You" };
        case "agent":
          return agentRoleLabels(writer.title);
        default:
          return hit.interAgent
            ? agentRoleLabels(null)
            : { short: "Message", full: "Message" };
      }
    }
    case "assistant":
      return { short: "Agent", full: "Agent reply" };
    case "notice":
      return { short: "Notice", full: "System notice" };
    case "card":
      return { short: "Action", full: "Action" };
    case "reply":
      return { short: "Bot", full: "From the bot" };
  }
}

export interface ChatSearchOpenTarget {
  readonly epicId: string;
  readonly chatId: string;
  readonly publicId?: string | null;
  readonly ownerUserId?: string;
  /** Title hits open the chat at the reader's place. */
  readonly messageId: string | null;
  /** A single assistant record can contain several replies. */
  readonly replyTarget?: Extract<
    ChatTranscriptJumpTarget,
    { kind: "person-reply" }
  >;
}

export function chatSearchOpenTarget(
  chat: Pick<
    ChatSearchOpenTarget,
    "epicId" | "chatId" | "publicId" | "ownerUserId"
  >,
  hit: ChatSearchMessageHit | null,
): ChatSearchOpenTarget {
  const jump = hit === null ? null : chatSearchHitJumpTarget(hit);
  return {
    epicId: chat.epicId,
    chatId: chat.chatId,
    ...(typeof chat.publicId === "string" ? { publicId: chat.publicId } : {}),
    ...(chat.ownerUserId !== undefined
      ? { ownerUserId: chat.ownerUserId }
      : {}),
    messageId: hit?.messageId ?? null,
    ...(jump?.kind === "person-reply" ? { replyTarget: jump } : {}),
  };
}

/** What the host marks a snippet clipped from a longer text with. */
const CLIP_ELLIPSIS = "…";

/**
 * Where opening a message hit lands in its chat. A hit on a bot's message to
 * the person carries its snippet, without the ellipses the host clips it
 * with, and its first match's offset in that text, which together name the
 * send it matched.
 */
export function chatSearchHitJumpTarget(
  hit: ChatSearchMessageHit,
): ChatTranscriptJumpTarget {
  if (hit.tier !== "reply") {
    return { kind: "message", messageId: hit.messageId };
  }
  const { text, highlights } = hit.snippet;
  const lead = text.startsWith(CLIP_ELLIPSIS) ? CLIP_ELLIPSIS.length : 0;
  const trail =
    text.length > lead && text.endsWith(CLIP_ELLIPSIS)
      ? CLIP_ELLIPSIS.length
      : 0;
  return {
    kind: "person-reply",
    messageId: hit.messageId,
    snippet: text.slice(lead, text.length - trail),
    at: Math.max(0, (highlights[0]?.start ?? lead) - lead),
  };
}

export interface ChatSearchSnippetWindow {
  readonly text: string;
  readonly highlights: ReadonlyArray<ChatSearchRange>;
  /** UTF-16 bounds in the original text; callers can mark omitted context. */
  readonly start: number;
  readonly end: number;
}

const snippetSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

/** Centre on the first highlight, keeping complete graphemes at both edges. */
export function chatSearchSnippetWindow(
  text: string,
  ranges: ReadonlyArray<ChatSearchRange>,
  maxLength: number,
): ChatSearchSnippetWindow {
  const length = Number.isFinite(maxLength)
    ? Math.max(0, Math.floor(maxLength))
    : text.length;
  const highlights = highlightSegments(text, ranges).filter(
    (segment) => segment.highlighted,
  );
  const first = highlights.at(0);
  let start = 0;
  if (first !== undefined) {
    const context = Math.max(0, length - first.text.length);
    start = Math.max(
      0,
      Math.min(first.start - Math.floor(context / 2), text.length - length),
    );
  }
  let end = Math.min(text.length, start + length);
  const graphemes = snippetSegmenter.segment(text);
  start = graphemes.containing(start)?.index ?? start;
  const last = graphemes.containing(end - 1);
  if (length === 0) end = start;
  else if (last !== undefined) end = last.index + last.segment.length;
  return {
    text: text.slice(start, end),
    highlights: highlights.flatMap((segment) => {
      const from = Math.max(start, segment.start);
      const to = Math.min(end, segment.start + segment.text.length);
      return to > from ? [{ start: from - start, end: to - start }] : [];
    }),
    start,
    end,
  };
}

/** A thread's bot in words, or null for a chat that is of no other. */
export function chatSearchLineageLabel(
  mark: ChatSearchChatMark | null,
): string | null {
  if (mark?.chatKind !== "thread" || mark.bot === null) return null;
  return `Thread of ${displayTitle(mark.bot.title, "bot")}`;
}

/** A result's task, as its row names it. */
export interface ChatSearchTask {
  readonly title: string;
  /** Null from a host or server that does not say. */
  readonly kind: TaskKind | null;
  readonly appearance: TaskAppearance | null;
}

/** The part of a task-list row {@link chatSearchTaskIndex} reads. */
export interface ChatSearchListedTask {
  readonly kind?: TaskKind | null;
  readonly appearance?: TaskAppearance | null;
  readonly epic?: {
    readonly light: {
      readonly id: string;
      readonly title: string;
      readonly initialUserPrompt: string;
    } | null;
  } | null;
}

/**
 * Tasks by epic id from the account's task list, for results whose task this
 * window has not opened. A row with no epic contributes nothing; a listed epic
 * with an empty title gets the same derived name the task list shows.
 */
export function chatSearchTaskIndex(
  tasks: ReadonlyArray<ChatSearchListedTask>,
): ReadonlyMap<string, ChatSearchTask> {
  const index = new Map<string, ChatSearchTask>();
  for (const task of tasks) {
    const light = task.epic?.light;
    if (light === undefined || light === null) continue;
    index.set(light.id, {
      title: epicDisplayTitle(light),
      kind: task.kind ?? null,
      appearance: task.appearance ?? null,
    });
  }
  return index;
}
