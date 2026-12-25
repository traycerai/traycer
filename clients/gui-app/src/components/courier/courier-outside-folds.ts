import {
  externalWriterAndPlace,
  isExternalNoteLine,
} from "@/components/chat/external-sender-label";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { isCourierLine } from "@/components/courier/courier-lines";
import {
  courierAnsweredEvent,
  courierLocalDay,
  courierRowTime,
} from "@/components/courier/courier-transcript-projection";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";

type HydratedRow = Extract<TranscriptListRow, { readonly kind: "hydrated" }>;

/**
 * The messages from outside each turn holds, by the id of the turn's row: none
 * for a turn that holds anything else, or whose own messages are not loaded.
 */
export type OutsideTurnEvents = ReadonlyMap<string, ReadonlyArray<string>>;

const NO_EVENTS: ReadonlyArray<string> = [];
const NO_TURN_EVENTS: OutsideTurnEvents = new Map();

/** `messages` are all of the chat's loaded rows, those a view leaves out too. */
export function outsideTurnEvents(
  messages: ReadonlyArray<ChatMessage>,
): OutsideTurnEvents {
  if (!messages.some((message) => message.externalMessage !== undefined)) {
    return NO_TURN_EVENTS;
  }
  const events = new Map<string, ReadonlyArray<string>>();
  let turnKey: string | null = null;
  // `null` once the turn holds a message that is not from outside.
  let held: ReadonlyArray<string> | null = NO_EVENTS;
  let arrived: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role === "user") arrived.push(message);
    if (message.role !== "assistant") continue;
    const key = assistantRowTurnKey(message.id);
    if (key === null || key !== turnKey) held = NO_EVENTS;
    turnKey = key;
    if (arrived.some(({ externalMessage }) => externalMessage === undefined)) {
      held = null;
    }
    held = held === null ? null : [...held, ...arrived.map(({ id }) => id)];
    arrived = [];
    events.set(message.id, held ?? NO_EVENTS);
  }
  return events;
}

export interface FoldedOutsideRows {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  /** The message each item under a closed fold answers, by the item's list key. */
  readonly closedOver: ReadonlyMap<string, string>;
  /** The rows a closed fold leaves with nothing drawn, by id. */
  readonly hiddenRowIds: ReadonlySet<string>;
}

const NO_CLOSED_ROWS: ReadonlyMap<string, string> = new Map();
const NO_HIDDEN_ROWS: ReadonlySet<string> = new Set();

/** A message from outside whose work is over, and what the bot did with it. */
interface Exchange {
  readonly event: HydratedRow;
  readonly label: string;
  readonly placeKey: string;
  readonly asked: boolean;
  readonly items: HydratedRow[];
}

/**
 * `rows`, as the list would draw them, with each finished outside exchange
 * folded into one divider naming its writer and place: the message, and what
 * the bot did with it, wherever in the transcript that stands. Finished
 * exchanges one after another, of one writer in one place on one day, share a
 * divider while none of them posted anything.
 *
 * An exchange stays in full while its work goes on, while a card in it waits
 * for the person, while a post of it is not confirmed or did not go out, and
 * when the bot acted by itself on a message it only heard. A row that is not
 * loaded ends what stands before it.
 */
export function foldOutsideExchanges(input: {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly turnEvents: OutsideTurnEvents;
  /** The messages whose folds the reader opened, by id. */
  readonly openEvents: ReadonlySet<string>;
}): FoldedOutsideRows {
  const { rows, turnEvents, openEvents } = input;
  const exchanges = finishedExchanges(rows);
  if (exchanges.size === 0) return unfoldedOutsideRows(rows);
  const owners = itemOwners(rows, exchanges, turnEvents);
  const folding = new Set(
    [...exchanges.values()].filter((exchange) => folds(exchange)),
  );
  if (folding.size === 0) return unfoldedOutsideRows(rows);

  const drawn: TranscriptListRow[] = [];
  const closedOver = new Map<string, string>();
  let group: Exchange[] = [];
  const closeGroup = (): void => {
    if (group.length > 0) drawGroup(group, openEvents, drawn, closedOver);
    group = [];
  };
  for (const [index, row] of rows.entries()) {
    const owner = owners[index];
    if (owner === null || !folding.has(owner)) {
      closeGroup();
      drawn.push(row);
      continue;
    }
    if (owner.event !== row) continue;
    const last = group.at(-1);
    if (last !== undefined && !sharesDivider(last, owner)) closeGroup();
    group.push(owner);
  }
  closeGroup();
  return { rows: drawn, closedOver, hiddenRowIds: hiddenRows(rows, drawn) };
}

/** `rows` with none of them folded. */
export function unfoldedOutsideRows(
  rows: ReadonlyArray<TranscriptListRow>,
): FoldedOutsideRows {
  return { rows, closedOver: NO_CLOSED_ROWS, hiddenRowIds: NO_HIDDEN_ROWS };
}

function finishedExchanges(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyMap<string, Exchange> {
  const exchanges = new Map<string, Exchange>();
  for (const row of rows) {
    if (row.kind !== "hydrated") continue;
    const external = row.model.externalMessage;
    if (external?.ended !== true) continue;
    const label = externalWriterAndPlace(external);
    exchanges.set(row.model.id, {
      event: row,
      label,
      placeKey: JSON.stringify([
        external.sender.provider,
        external.place?.id ?? null,
        label,
      ]),
      asked: external.place?.asked !== false,
      items: [],
    });
  }
  return exchanges;
}

/**
 * The finished exchange each row belongs to, `null` for none; what the bot did
 * is added to its exchange. A block that names no message belongs to the only
 * one its turn holds, and in a turn that holds several, to the exchange before
 * it when the one after it is of the same writer and place.
 */
function itemOwners(
  rows: ReadonlyArray<TranscriptListRow>,
  exchanges: ReadonlyMap<string, Exchange>,
  turnEvents: OutsideTurnEvents,
): ReadonlyArray<Exchange | null> {
  const owners: (Exchange | null)[] = [];
  for (const [index, row] of rows.entries()) {
    let owner: Exchange | null = null;
    if (row.kind === "hydrated" && row.model.role === "assistant") {
      const held = turnEvents.get(row.model.id) ?? NO_EVENTS;
      const event =
        answeredEvent(rowSegments(row)) ?? (held.length === 1 ? held[0] : null);
      if (event !== null) owner = exchanges.get(event) ?? null;
      else if (held.length > 1) {
        owner = exchangeAround(
          owners.at(-1) ?? null,
          rows.slice(index + 1),
          exchanges,
        );
      }
      owner?.items.push(row);
    } else if (row.kind === "hydrated") {
      owner = exchanges.get(row.model.id) ?? null;
    }
    owners.push(owner);
  }
  return owners;
}

/** `before`, when the next message or answer in `following` is of its writer and place. */
function exchangeAround(
  before: Exchange | null,
  following: ReadonlyArray<TranscriptListRow>,
  exchanges: ReadonlyMap<string, Exchange>,
): Exchange | null {
  if (before === null) return null;
  for (const row of following) {
    if (row.kind !== "hydrated") return null;
    const event =
      row.model.role === "assistant"
        ? answeredEvent(rowSegments(row))
        : row.model.id;
    if (event === null) continue;
    return exchanges.get(event)?.placeKey === before.placeKey ? before : null;
  }
  return null;
}

function rowSegments(row: HydratedRow): ReadonlyArray<MessageSegment> {
  return assistantTurnPartSegments(row.model.segments, row.part);
}

/** The message an item answers, by its first block that names one; a line's counts last. */
function answeredEvent(segments: ReadonlyArray<MessageSegment>): string | null {
  let ofLine: string | null = null;
  for (const segment of segments) {
    const event = courierAnsweredEvent(segment);
    if (event === null) continue;
    if (!isCourierLine(segment)) return event;
    ofLine ??= event;
  }
  return ofLine;
}

function folds(exchange: Exchange): boolean {
  const segments = exchange.items.flatMap(rowSegments);
  if (segments.some(waitsForPerson)) return false;
  return exchange.asked || !segments.some(isPost);
}

function isPost(segment: MessageSegment): boolean {
  return segment.kind === "text" && segment.connectorPost !== undefined;
}

/** A card a person has still to answer, or a post that is not known to be there. */
function waitsForPerson(segment: MessageSegment): boolean {
  if (segment.kind === "text") {
    const post = segment.connectorPost;
    return post !== undefined && post.status !== "posted" && !post.dismissed;
  }
  const request = requestStampOf(segment);
  if (request !== null) return request.settlement === null;
  if (segment.kind !== "tool") return false;
  const { connectorProposal, triggerProposal, deferredTriggerProposal } =
    segment;
  return (
    segment.sandboxSetupProposal !== undefined ||
    triggerProposal?.dismissed === false ||
    deferredTriggerProposal?.state === "waiting" ||
    (connectorProposal?.dismissed === false &&
      connectorProposal.channel?.state !== "added")
  );
}

function sharesDivider(earlier: Exchange, later: Exchange): boolean {
  return (
    earlier.placeKey === later.placeKey &&
    courierLocalDay(courierRowTime(earlier.event.model)) ===
      courierLocalDay(courierRowTime(later.event.model)) &&
    ![earlier, later].some(({ items }) =>
      items.flatMap(rowSegments).some(isPost),
    )
  );
}

/** Draws one divider's exchanges, or their messages alone where each is a quiet line already. */
function drawGroup(
  group: ReadonlyArray<Exchange>,
  openEvents: ReadonlySet<string>,
  drawn: TranscriptListRow[],
  closedOver: Map<string, string>,
): void {
  const messages = group.filter(
    ({ event, items }) => items.length > 0 || !isExternalNoteLine(event.model),
  );
  const rows = group.flatMap(({ event, items }) => [event, ...items]);
  if (messages.length === 0) {
    drawn.push(...rows);
    return;
  }
  const events = group.map(({ event }) => event.model.id);
  const open = events.some((event) => openEvents.has(event));
  const head = {
    events,
    label: group[0].label,
    count: messages.length,
    open,
  };
  if (!open) {
    drawn.push({ ...rows[0], outsideFold: { head, end: false } });
    for (const { event, items } of group) {
      for (const { key } of [event, ...items]) {
        closedOver.set(key, event.model.id);
      }
    }
    return;
  }
  for (const [index, row] of rows.entries()) {
    const first = index === 0;
    const end = index === rows.length - 1;
    drawn.push(
      first || end
        ? { ...row, outsideFold: { head: first ? head : null, end } }
        : row,
    );
  }
}

function hiddenRows(
  rows: ReadonlyArray<TranscriptListRow>,
  drawn: ReadonlyArray<TranscriptListRow>,
): ReadonlySet<string> {
  if (drawn.length === rows.length) return NO_HIDDEN_ROWS;
  const drawnIds = new Set(drawn.flatMap(hydratedRowId));
  return new Set(rows.flatMap(hydratedRowId).filter((id) => !drawnIds.has(id)));
}

function hydratedRowId(row: TranscriptListRow): ReadonlyArray<string> {
  return row.kind === "hydrated" ? [row.model.id] : [];
}
