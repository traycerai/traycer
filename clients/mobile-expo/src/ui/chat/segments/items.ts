import type {
  ExternalReplyStamp,
  ToolCallQuotedPersonMessage,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import {
  buildChatActivityTimeline,
  type ChatActivityTimelineItem,
} from "@/components/chat/chat-activity-groups";
import { distinctRenderKeys } from "@/components/chat/segment-render-keys";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import { sendRecordIdOf } from "@/components/courier/courier-reaction-pairing";
import {
  courierItemTime,
  courierRowTime,
  courierSegmentQuote,
  laterTime,
} from "@/components/courier/courier-transcript-projection";
import { parseTraycerNextStepsMarkdown } from "@/markdown/traycer-next-steps";
import {
  isOldHistoryRow,
  type OldHistoryCut,
} from "@/lib/chat/old-history-cut";
import { segmentsShownInTranscript } from "@/stores/chats/hidden-transcript-notices";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { markdownBlocks } from "../parse-markdown";
import { samePeriod } from "../time";
import { segmentOwner } from "./ownership";
import { requestIdOfAnswerMessage } from "./request-answer-id";
import type { TurnInfo } from "./types";
import type { Unseen } from "./unseen";
import { heldSegments, onlyChange, sameTurnFields } from "./view-rows";
import { turnBackground } from "./work/background";

interface Placed {
  /** Stable for as long as the item is listed. */
  readonly key: string;
  readonly rowId: string;
  /** The row's place in the whole transcript, `null` when it has none yet. */
  readonly ordinal: number | null;
}

interface Joined {
  readonly at: number;
  /** A bubble of the same sender stands right above or below. */
  readonly joinTop: boolean;
  readonly joinBottom: boolean;
}

export interface PersonItem extends Placed, Joined {
  readonly kind: "person";
  readonly message: ChatMessage;
}

/** What the agent said to the person: one bubble. */
export interface ReplyItem extends Placed, Joined {
  readonly kind: "reply";
  readonly message: ChatMessage;
  readonly turn: TurnInfo;
  readonly segment: MessageSegment;
  readonly text: string;
  readonly streaming: boolean;
  readonly quote: ToolCallQuotedPersonMessage | null;
  readonly nextSteps: ReadonlyArray<string>;
  readonly externalReply: ExternalReplyStamp | null;
  /** The stored record this reply is in: what a reaction to it names. */
  readonly recordId: string | null;
}

/** One block of the agent's own prose, drawn across the full width. */
export interface ProseItem extends Placed {
  readonly kind: "prose";
  readonly turn: TurnInfo;
  readonly message: ChatMessage;
  /** The text this is a block of. It can have grown since. */
  readonly segment: MessageSegment;
  readonly text: string;
  readonly streaming: boolean;
  readonly first: boolean;
  /** On the last block of a text sent somewhere else: whether it arrived. */
  readonly externalReply: ExternalReplyStamp | null;
}

export interface SegmentRow extends Placed {
  readonly kind: "card" | "notice";
  readonly turn: TurnInfo;
  readonly segment: MessageSegment;
}

export interface WorkRow extends Placed {
  readonly kind: "work";
  readonly turn: TurnInfo;
  readonly item: ChatActivityTimelineItem;
}

/** A row drawn whole from its message. */
export interface MessageRow extends Placed {
  readonly kind:
    | "agent-message"
    | "exchange"
    | "traycer-notices"
    | "answer"
    | "system"
    | "footer"
    | "running";
  readonly message: ChatMessage;
}

export interface TimeItem extends Placed {
  readonly kind: "time";
  readonly at: number;
}

/** Where the replies the reader has not seen begin. */
export interface NewItem extends Placed {
  readonly kind: "new";
  readonly count: number;
  /** Messages not loaded yet may hold more. */
  readonly more: boolean;
}

/** Stands for the conversation from before bots in tasks, above it if open. */
export interface FoldItem extends Placed {
  readonly kind: "fold";
  readonly open: boolean;
  /** `null` while the index does not describe all of it. */
  readonly count: number | null;
}

/** What the chat says about setting up its sandbox. Mostly it draws nothing. */
interface SetupItem extends Placed {
  readonly kind: "setup";
}

export interface PlaceholderItem extends Placed {
  readonly kind: "placeholder";
  readonly entry: RowSkeletonEntry | null;
  readonly unavailable: boolean;
}

export type ListItem =
  | PersonItem
  | ReplyItem
  | ProseItem
  | SegmentRow
  | WorkRow
  | MessageRow
  | TimeItem
  | NewItem
  | FoldItem
  | SetupItem
  | PlaceholderItem;

export interface ItemOptions {
  readonly focused: boolean;
  /** Which rows Focused draws as Detailed does. */
  readonly cut: OldHistoryCut | null;
  /** Whether times stand between messages. Focused always has them. */
  readonly timed: boolean;
  readonly hideReasoning: boolean;
  readonly backgroundToolBlockIds: ReadonlySet<string>;
  readonly queuePauseReasonSupported: boolean | null;
}

/** An item of one row and when it was sent, `null` where nothing says. */
interface Timed {
  readonly item: ListItem;
  readonly at: number | null;
}

interface RowItems {
  readonly model: ChatMessage;
  readonly ordinal: number | null;
  readonly segments: ReadonlyArray<MessageSegment>;
  readonly turn: TurnInfo;
  readonly items: ReadonlyArray<Timed>;
}

interface Drawn {
  readonly joinTop: boolean;
  readonly joinBottom: boolean;
  readonly at: number;
  readonly item: ListItem;
}

const SETUP: SetupItem = {
  kind: "setup",
  key: "setup",
  rowId: "setup",
  ordinal: null,
};
const EMPTY = /^[\s\u200b]*$/;
const PICTURE = /!\[|<img\b/i;

export const hasPicture = (text: string) => PICTURE.test(text);

/**
 * Lays the transcript's rows out as the list's own items: one per bubble,
 * card, step and block of prose, with the times between them. An item keeps
 * its identity while it draws the same, so one streamed token renders one
 * item. One instance per mounted list.
 */
export class TranscriptItems {
  private rows = new Map<string, RowItems>();
  private joined = new WeakMap<ListItem, Drawn>();
  private placeholders = new Map<string, PlaceholderItem>();
  private times = new Map<string, TimeItem>();
  private fresh: NewItem | null = null;
  private fold: FoldItem | null = null;
  private options: ItemOptions | null = null;
  private result: ReadonlyArray<ListItem> = [];
  private steady: ReadonlyArray<ListItem> = [];
  /** By its place in `steady`, the item an update put there. */
  private readonly waiting = new Map<ListItem, ListItem>();
  private readonly newest = new WeakMap<ListItem, ListItem>();
  private readonly watchers = new Map<ListItem, Set<() => void>>();
  private last: {
    readonly rows: ReadonlyArray<TranscriptListRow>;
    readonly unseen: Unseen | null;
  } | null = null;

  /**
   * The items for the list engine, which reads all of a new array: the same
   * one until an item comes, goes or moves. One whose content changed keeps
   * its place here, and `now` has what it holds.
   */
  get places(): ReadonlyArray<ListItem> {
    return this.steady;
  }

  /** What an item of `places` holds. */
  now(place: ListItem): ListItem {
    return this.newest.get(place) ?? place;
  }

  watch(place: ListItem, listener: () => void): () => void {
    const listeners = this.watchers.get(place) ?? new Set();
    this.watchers.set(place, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.watchers.get(place) === listeners)
        this.watchers.delete(place);
    };
  }

  /** Shows the rows on screen what the last builds changed in them. */
  publish(): void {
    const changed = [...this.waiting];
    this.waiting.clear();
    for (const [place, item] of changed) this.newest.set(place, item);
    for (const [place] of changed)
      this.watchers.get(place)?.forEach((listener) => listener());
  }

  build(
    rows: ReadonlyArray<TranscriptListRow>,
    options: ItemOptions,
    unseen: Unseen | null,
  ): ReadonlyArray<ListItem> {
    const { last } = this;
    this.last = { rows, unseen };
    if (!sameOptions(this.options, options)) {
      this.rows = new Map();
      this.options = options;
    } else if (last?.unseen === unseen) {
      const at = onlyChange(last.rows, rows);
      if (at === -1 || (at !== null && this.redraw(rows[at], options)))
        return this.result;
    }
    const laidOut = new Map<string, RowItems>();
    const placeholders = new Map<string, PlaceholderItem>();
    const timed: Timed[] = [];
    for (const row of rows) {
      if (row.kind === "fold") {
        const { key, open, messageCount: count } = row;
        if (this.fold?.open !== open || this.fold.count !== count)
          this.fold = {
            kind: "fold",
            key,
            rowId: key,
            ordinal: null,
            open,
            count,
          };
        timed.push({ item: this.fold, at: null });
        continue;
      }
      if (row.kind === "placeholder") {
        const item = this.placeholder(row);
        placeholders.set(row.key, item);
        timed.push({ item, at: null });
        continue;
      }
      const next = this.row(row, options);
      laidOut.set(row.key, next);
      for (const item of next.items) timed.push(item);
    }
    this.rows = laidOut;
    this.placeholders = placeholders;
    const items = this.separated(
      timed,
      options.focused || options.timed,
      unseen,
    );
    // After the last word the transcript has on it, else where the chat starts.
    const said = items.findLastIndex(
      (item) => item.kind === "card" && item.segment.kind === "setup-card",
    );
    if (items.length > 0) items.splice(said + 1, 0, SETUP);
    if (
      items.length !== this.result.length ||
      items.some((item, index) => item !== this.result[index])
    ) {
      this.result = items;
      this.steady = items;
      this.waiting.clear();
    }
    return this.result;
  }

  private placeholder(
    row: Extract<TranscriptListRow, { kind: "placeholder" }>,
  ): PlaceholderItem {
    const held = this.placeholders.get(row.key);
    const unavailable = row.unavailable === true;
    if (
      held !== undefined &&
      held.entry === row.entry &&
      held.ordinal === row.ordinal &&
      held.unavailable === unavailable
    )
      return held;
    return {
      kind: "placeholder",
      key: row.key,
      rowId: row.entry?.rowId ?? row.key,
      ordinal: row.ordinal,
      entry: row.entry,
      unavailable,
    };
  }

  /**
   * Puts one row's changed items where its last ones stand. False when it
   * needs more than that, because an item came, went or changed its time.
   */
  private redraw(row: TranscriptListRow, options: ItemOptions): boolean {
    const held = this.rows.get(row.key);
    if (row.kind !== "hydrated" || held === undefined) return false;
    const next = this.row(row, options);
    const changed = next.items.filter((entry, at) => entry !== held.items[at]);
    if (
      next.items.length !== held.items.length ||
      next.items.some(
        ({ item, at }, index) =>
          item.key !== held.items[index].item.key ||
          item.kind !== held.items[index].item.kind ||
          at !== held.items[index].at,
      )
    )
      return false;
    const result = this.result.slice();
    const places = new Map<ListItem, ListItem>();
    for (const { item } of changed) {
      const at = result.findLastIndex(({ key }) => key === item.key);
      const drawn = result.at(at);
      if (at < 0 || drawn === undefined) return false;
      result[at] =
        "joinTop" in drawn
          ? this.joinedItem(item, drawn.at, drawn.joinTop, drawn.joinBottom)
          : item;
      places.set(this.steady[at], result[at]);
    }
    for (const [place, item] of places) this.waiting.set(place, item);
    this.rows.set(row.key, next);
    if (changed.length > 0) this.result = result;
    return true;
  }

  private row(
    { key, model, ordinal }: Extract<TranscriptListRow, { kind: "hydrated" }>,
    all: ItemOptions,
  ): RowItems {
    const old = all.cut !== null && isOldHistoryRow(all.cut, model);
    const options = old ? { ...all, focused: false } : all;
    const held = this.rows.get(key);
    if (held?.model === model && held.ordinal === ordinal) return held;
    const kept =
      held !== undefined &&
      model.role === "assistant" &&
      held.ordinal === ordinal &&
      sameTurnFields(held.model, model);
    const segments =
      held === undefined
        ? model.segments
        : heldSegments(held.segments, model.segments);
    if (kept && segments === held.segments) return { ...held, model };
    const turn = turnOf(model, held?.turn ?? null);
    const place = { rowId: model.id, ordinal };
    const next =
      model.role === "assistant" ||
      (model.role === "system" && model.segments.length > 0)
        ? assistantItems(key, place, { ...model, segments }, turn, options)
        : [messageItem(key, place, model)];
    return {
      model,
      ordinal,
      segments,
      turn,
      items: heldItems(kept ? held.items : [], next),
    };
  }

  /** Puts a time above the first item after a pause and joins bubbles. */
  private separated(
    timed: ReadonlyArray<Timed>,
    showTimes: boolean,
    unseen: Unseen | null,
  ): ListItem[] {
    const items: ListItem[] = [];
    const times = new Map<string, TimeItem>();
    let floor = Number.NEGATIVE_INFINITY;
    let last: number | null = null;
    let above: Timed | null = null;
    let open = false;
    let count = 0;
    let more = false;
    let line: { readonly item: ListItem; readonly index: number } | null = null;
    const placed: { item: ListItem; at: number; top: boolean }[] = [];
    for (const entry of timed) {
      const { item } = entry;
      if (item.kind === "placeholder") {
        if (item.entry !== null) {
          floor = laterTime(item.entry.createdAt, floor);
          last = floor;
        }
        placed.push({ item, at: floor, top: false });
        above = null;
        more = true;
        continue;
      }
      const at = entry.at === null ? floor : laterTime(entry.at, floor);
      floor = at;
      if (!timesItself(item)) {
        placed.push({ item, at, top: false });
        above = null;
        continue;
      }
      open = Number.isFinite(at) && (last === null || !samePeriod(last, at));
      const caught =
        unseen !== null &&
        item.kind === "reply" &&
        at > unseen.after &&
        at <= unseen.upTo;
      if (unseen !== null && at <= unseen.after) more = false;
      if (caught) count++;
      if (caught && count === 1) line = { item, index: placed.length };
      if (open && showTimes) {
        const key = `time:${item.key}`;
        const held = this.times.get(key);
        const time: TimeItem =
          held?.at === at && held.ordinal === item.ordinal
            ? held
            : {
                kind: "time",
                key,
                rowId: item.rowId,
                ordinal: item.ordinal,
                at,
              };
        times.set(key, time);
        placed.push({ item: time, at, top: false });
      }
      last = at;
      placed.push({
        item,
        at,
        top:
          !open &&
          line?.item !== item &&
          above !== null &&
          sameSender(above.item, item),
      });
      above = entry;
    }
    this.times = times;
    this.fresh = line === null ? null : this.newItem(line.item, count, more);
    if (line !== null && this.fresh !== null)
      placed.splice(line.index, 0, { item: this.fresh, at: 0, top: false });
    placed.forEach(({ item, at, top }, index) => {
      const below = placed.at(index + 1)?.top ?? false;
      items.push(this.joinedItem(item, at, top, below));
    });
    return items;
  }

  private newItem(
    { rowId, ordinal }: ListItem,
    count: number,
    more: boolean,
  ): NewItem {
    const { fresh } = this;
    return fresh?.rowId === rowId &&
      fresh.ordinal === ordinal &&
      fresh.count === count &&
      fresh.more === more
      ? fresh
      : { kind: "new", key: "new", rowId, ordinal, count, more };
  }

  private joinedItem(
    item: ListItem,
    at: number,
    joinTop: boolean,
    joinBottom: boolean,
  ): ListItem {
    if (item.kind !== "person" && item.kind !== "reply") return item;
    if (
      item.at === at &&
      item.joinTop === joinTop &&
      item.joinBottom === joinBottom
    )
      return item;
    const held = this.joined.get(item);
    if (
      held?.at === at &&
      held.joinTop === joinTop &&
      held.joinBottom === joinBottom
    )
      return held.item;
    const next = { ...item, at, joinTop, joinBottom };
    this.joined.set(item, { at, joinTop, joinBottom, item: next });
    return next;
  }
}

function sameOptions(a: ItemOptions | null, b: ItemOptions): boolean {
  return (
    a !== null &&
    a.focused === b.focused &&
    a.cut === b.cut &&
    a.timed === b.timed &&
    a.hideReasoning === b.hideReasoning &&
    a.queuePauseReasonSupported === b.queuePauseReasonSupported &&
    (a.backgroundToolBlockIds === b.backgroundToolBlockIds ||
      (a.backgroundToolBlockIds.size === b.backgroundToolBlockIds.size &&
        [...a.backgroundToolBlockIds].every((id) =>
          b.backgroundToolBlockIds.has(id),
        )))
  );
}

/** Whether an item is something somebody sent, which a time can stand above. */
function timesItself(item: ListItem): boolean {
  switch (item.kind) {
    case "person":
    case "reply":
    case "agent-message":
    case "answer":
    case "card":
      return true;
    case "prose":
      return item.first;
    default:
      return false;
  }
}

function sameSender(a: ListItem, b: ListItem): boolean {
  if (a.kind === "reply" && b.kind === "reply") return true;
  return (
    a.kind === "person" &&
    b.kind === "person" &&
    a.message.externalMessage === undefined &&
    b.message.externalMessage === undefined &&
    a.message.slackMessage === undefined &&
    b.message.slackMessage === undefined &&
    a.message.senderUserId === b.message.senderUserId
  );
}

function messageItem(
  key: string,
  place: Pick<Placed, "rowId" | "ordinal">,
  message: ChatMessage,
): Timed {
  const at = courierRowTime(message);
  if (message.role !== "user")
    return { item: { kind: "system", key, ...place, message }, at };
  if (courierExchangeOf(message) !== null)
    return { item: { kind: "exchange", key, ...place, message }, at: null };
  if (message.agentSenderInfo?.agentId === TRAYCER_SYSTEM_SENDER_AGENT_ID)
    return {
      item: {
        kind:
          requestIdOfAnswerMessage(message.id) === null
            ? "traycer-notices"
            : "answer",
        key,
        ...place,
        message,
      },
      at,
    };
  if (message.agentSenderInfo !== null)
    return { item: { kind: "agent-message", key, ...place, message }, at };
  return {
    item: {
      kind: "person",
      key,
      ...place,
      message,
      at,
      joinTop: false,
      joinBottom: false,
    },
    at,
  };
}

function assistantItems(
  key: string,
  place: Pick<Placed, "rowId" | "ordinal">,
  message: ChatMessage,
  turn: TurnInfo,
  options: ItemOptions,
): Timed[] {
  const shown = segmentsShownInTranscript(
    message.segments,
    options.queuePauseReasonSupported,
  );
  const timeline = buildChatActivityTimeline(shown, {
    turnState: turn.running ? "active" : "complete",
    promotedToolBlockIds: options.backgroundToolBlockIds,
    hideReasoning: options.hideReasoning,
  });
  const keys = distinctRenderKeys(timeline);
  const absorbed =
    turn.manualRungAnchorId === null ? null : turn.routingSettledNoticeId;
  const items: Timed[] = [];
  let at = courierRowTime(message);
  timeline.forEach((item, index) => {
    const itemKey = `${key}/${keys[index]}`;
    if (item.kind !== "segment") {
      items.push({
        item: { kind: "work", key: itemKey, ...place, turn, item },
        at: null,
      });
      return;
    }
    const { segment } = item;
    if (segment.id === absorbed && segment.kind === "provider_notice") return;
    at = segmentTime(segment, at);
    switch (segmentOwner(segment)) {
      case "none":
        return;
      case "work":
        items.push({
          item: { kind: "work", key: itemKey, ...place, turn, item },
          at: null,
        });
        return;
      case "card":
      case "notice":
        items.push({
          item: {
            kind: segmentOwner(segment) === "card" ? "card" : "notice",
            key: itemKey,
            ...place,
            turn,
            segment,
          },
          at,
        });
        return;
      case "text":
        for (const text of textItems(
          itemKey,
          place,
          message,
          turn,
          segment,
          at,
          options.focused,
        ))
          items.push({ item: text, at });
    }
  });
  if (!options.focused && message.role === "assistant") {
    const kind = turn.running ? "running" : "footer";
    items.push({
      item: { kind, key: `${key}/${kind}`, ...place, message },
      at: null,
    });
  }
  return items;
}

function textItems(
  key: string,
  place: Pick<Placed, "rowId" | "ordinal">,
  message: ChatMessage,
  turn: TurnInfo,
  segment: MessageSegment,
  at: number,
  focused: boolean,
): ListItem[] {
  const reply = replyOf(segment);
  if (reply === null) return [];
  if (EMPTY.test(reply.text) && reply.nextSteps.length === 0) return [];
  if (focused || segment.kind === "tool")
    return [
      {
        kind: "reply",
        key,
        ...place,
        message,
        turn,
        segment,
        ...reply,
        at,
        recordId: sendRecordIdOf(
          message.persistentMessageId,
          message.sendRecordIds,
          segment.id,
        ),
        joinTop: false,
        joinBottom: false,
      },
    ];
  const blocks = markdownBlocks(reply.text, reply.streaming);
  return blocks.map((block, index) => ({
    kind: "prose",
    key: `${key}/${block.key}`,
    ...place,
    turn,
    message,
    segment,
    text: block.text,
    streaming: reply.streaming && index === blocks.length - 1,
    first: index === 0,
    externalReply: index === blocks.length - 1 ? reply.externalReply : null,
  }));
}

const NO_STEPS: ReadonlyArray<string> = [];

/** Next steps an agent wrote inside its text, which are drawn as buttons. */
function withoutSteps(
  markdown: string,
  streaming: boolean,
): { readonly text: string; readonly steps: ReadonlyArray<string> } {
  if (!markdown.includes("<TRAYCER_NEXT_STEPS>"))
    return { text: markdown, steps: NO_STEPS };
  const parts = parseTraycerNextStepsMarkdown(markdown, streaming);
  return {
    text: parts
      .map((part) => (part.kind === "markdown" ? part.markdown : part.prose))
      .filter((text) => text.trim() !== "")
      .join("\n\n"),
    steps: parts.flatMap((part) =>
      part.kind === "next_steps" && part.complete
        ? part.options.map(({ prompt }) => prompt)
        : [],
    ),
  };
}

function replyOf(
  segment: MessageSegment,
): Pick<
  ReplyItem,
  "text" | "streaming" | "quote" | "nextSteps" | "externalReply"
> | null {
  if (segment.kind === "text") {
    const { text, steps } = withoutSteps(segment.markdown, segment.isStreaming);
    return {
      text,
      streaming: segment.isStreaming,
      quote: courierSegmentQuote(segment),
      nextSteps: segment.nextSteps ?? steps,
      externalReply: segment.externalReply ?? null,
    };
  }
  const sent = segment.kind === "tool" ? personMessageOf(segment) : null;
  if (sent === null) return null;
  const { text, steps } = withoutSteps(sent.text, false);
  return {
    text,
    streaming: false,
    quote: sent.quote ?? null,
    nextSteps: sent.nextSteps ?? steps,
    externalReply: sent.externalReply ?? null,
  };
}

/** When a segment was sent, never before what the turn shows above it. */
function segmentTime(segment: MessageSegment, floor: number): number {
  const shown = courierItemTime(segment, floor);
  if (shown > floor) return shown;
  if (segment.kind === "tool") return laterTime(segment.startedAt, floor);
  return segment.kind === "text" && segment.sentAt !== undefined
    ? laterTime(segment.sentAt, floor)
    : floor;
}

function turnOf(message: ChatMessage, held: TurnInfo | null): TurnInfo {
  const background = turnBackground(message);
  const next: TurnInfo = {
    rowId: message.id,
    turnId: message.turnId ?? null,
    messageId: message.persistentMessageId,
    harnessId: message.assistantMeta?.provider ?? null,
    startedAt: message.elapsedStartedAt ?? message.createdAt,
    completedAt: message.completedAt,
    running: message.runState !== null,
    manualRungAnchorId: message.manualRungAnchorId ?? null,
    routingSettledNoticeId: message.routingSettledNoticeId ?? null,
    background,
  };
  if (held === null) return next;
  return held.rowId === next.rowId &&
    held.turnId === next.turnId &&
    held.messageId === next.messageId &&
    held.harnessId === next.harnessId &&
    held.startedAt === next.startedAt &&
    held.completedAt === next.completedAt &&
    held.running === next.running &&
    held.manualRungAnchorId === next.manualRungAnchorId &&
    held.routingSettledNoticeId === next.routingSettledNoticeId &&
    sameData(held.background, next.background)
    ? held
    : next;
}

function sameData(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** `next`, with every item that draws the same replaced by the held one. */
function heldItems(
  held: ReadonlyArray<Timed>,
  next: ReadonlyArray<Timed>,
): ReadonlyArray<Timed> {
  if (held.length === 0) return next;
  const byKey = new Map(held.map((entry) => [entry.item.key, entry]));
  return next.map((entry) => {
    const prior = byKey.get(entry.item.key);
    return prior !== undefined &&
      prior.at === entry.at &&
      sameItem(prior.item, entry.item)
      ? prior
      : entry;
  });
}

/**
 * Compares what an item draws. `message` is left out for the parts of a turn:
 * the row builder makes a new one for every token, and a part reads it only
 * when it is held.
 */
function sameItem(a: ListItem, b: ListItem): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "work" && b.kind === "work")
    return a.turn === b.turn && sameWork(a.item, b.item);
  // The footer copies the reply.
  if (a.kind === "footer" && b.kind === "footer")
    return a.message.segments === b.message.segments;
  // A block of prose draws its own text, and reads the whole text it is part
  // of only for the pictures in it.
  const partOf =
    a.kind === "prose" &&
    b.kind === "prose" &&
    a.segment.id === b.segment.id &&
    (!hasPicture(a.text) || samePictures(a.segment, b.segment));
  const drawn = new Map(Object.entries(b));
  return Object.entries(a).every(
    ([field, value]) =>
      field === "message" ||
      (partOf && field === "segment") ||
      drawn.get(field) === value ||
      ((Array.isArray(value) || field === "externalReply") &&
        sameData(value, drawn.get(field))),
  );
}

function samePictures(a: MessageSegment, b: MessageSegment): boolean {
  if (a.kind !== "text" || b.kind !== "text") return a === b;
  const [one, two] = [a.assistantImageContext, b.assistantImageContext];
  return (
    one === two ||
    (one !== undefined &&
      two !== undefined &&
      sameData(one.resolutions, two.resolutions) &&
      sameData(
        [...one.deduplicatedTargetsBySource],
        [...two.deduplicatedTargetsBySource],
      ))
  );
}

function sameWork(
  a: ChatActivityTimelineItem,
  b: ChatActivityTimelineItem,
): boolean {
  if (a.kind === "activity_group" && b.kind === "activity_group")
    return sameGroup(a.group, b.group);
  if (a.kind === "segment" && b.kind === "segment")
    return a.segment === b.segment;
  if (a.kind === "promoted_subagent" && b.kind === "promoted_subagent")
    return a.segment === b.segment;
  return (
    (a.kind === "sandbox_group" || a.kind === "worker_skills") &&
    a.kind === b.kind &&
    a.segments.length === b.segments.length &&
    a.segments.every((segment, index) => segment === b.segments[index])
  );
}

function sameGroup(a: object, b: object): boolean {
  const other = new Map<string, unknown>(Object.entries(b));
  const fields = Object.entries(a);
  return (
    fields.length === other.size &&
    fields.every(([field, value]) => {
      const against = other.get(field);
      return (
        value === against ||
        (Array.isArray(value) &&
          Array.isArray(against) &&
          value.length === against.length &&
          value.every((item, index) => item === against[index]))
      );
    })
  );
}
