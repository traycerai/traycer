import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  drawsExternalEvent,
  externalEventName,
  externalWriterAndPlace,
  isExternalNoteLine,
  type ExternalEvent,
} from "@/components/chat/external-sender-label";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { courierIncidentsOf } from "@/components/courier/courier-incidents";
import { isCourierLine } from "@/components/courier/courier-lines";
import {
  courierAnsweredEvent,
  courierItemTime,
  courierLocalDay,
  courierRowTime,
  isCourierPersonSend,
  waitsOnPerson,
} from "@/components/courier/courier-transcript-projection";
import {
  NO_EVENTS,
  stampedEvent,
  type OutsideTurnEvents,
} from "@/components/courier/outside-events";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

type HydratedRow = Extract<TranscriptListRow, { readonly kind: "hydrated" }>;

export interface FoldedOutsideRows {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  /** The message each item under a closed fold answers, by the item's list key. */
  readonly closedOver: ReadonlyMap<string, string>;
  /** The rows a closed fold leaves with nothing drawn, by id. */
  readonly hiddenRowIds: ReadonlySet<string>;
  /** What the next draw goes by, `null` when nothing from outside can fold. */
  readonly drawnIssues: DrawnIssues | null;
}

/** How the issues triggers brought were drawn, each by its message's id. */
export interface DrawnIssues {
  readonly folding: ReadonlySet<string>;
  /** Those of `folding` that stand open though the reader opened none of them. */
  readonly keptOpen: ReadonlySet<string>;
  /** The list keys of each issue drawn in full: its card, then what the bot did. */
  readonly rowKeys: ReadonlyMap<string, ReadonlyArray<string>>;
  /** The last message the reader sent, by id. */
  readonly lastSent: string | null;
}

const NO_CLOSED_ROWS: ReadonlyMap<string, string> = new Map();
const NO_HIDDEN_ROWS: ReadonlySet<string> = new Set();
const NONE_WAITING: ReadonlySet<string> = new Set();
const NONE_KEPT: ReadonlySet<string> = new Set();

/** A message from outside that can fold, and what the bot did with it. */
interface Exchange {
  readonly event: HydratedRow;
  /** An event a trigger brought: its answers are messages to the person. */
  readonly issue: boolean;
  readonly label: string;
  /** What it counts, where the label does not say it. */
  readonly noun?: string;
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
 * for the person, while a post of it is not confirmed or did not go out, when
 * the bot wrote to the person in it, and when it acted by itself on a message
 * it only heard. A row that is not loaded ends what stands before it.
 *
 * An issue a trigger brought ({@link issueOf}) folds instead once a message to the person names
 * it and something newer follows, so the latest answer is never folded away. A
 * message to the person that does not name it is never part of it. One the
 * reader has on the screen when it would fold gets its divider and stays open,
 * until something newer finds it off the screen or, following the chat's end,
 * they send a message.
 */
export function foldOutsideExchanges(input: {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly turnEvents: OutsideTurnEvents;
  readonly waitingEvents: ReadonlySet<string>;
  /** The messages whose folds the reader opened, and closed, by id. */
  readonly openEvents: ReadonlySet<string>;
  readonly closedEvents: ReadonlySet<string>;
  /** The issues as last drawn, `null` before the first draw. */
  readonly before: DrawnIssues | null;
  readonly isOnScreen: (rowKey: string) => boolean;
  /** Whether the reader follows the chat's end, not reading further up. */
  readonly followsEnd: boolean;
}): FoldedOutsideRows {
  const { rows, turnEvents, waitingEvents } = input;
  const exchanges = foldableExchanges(rows);
  if (exchanges.size === 0) return unfoldedOutsideRows(rows);
  const owners = itemOwners(rows, exchanges, turnEvents);
  const latest = owners.at(-1) ?? null;
  const folding = new Set(
    [...exchanges.values()].filter((exchange) =>
      exchange.issue
        ? exchange !== latest &&
          !waitingEvents.has(exchange.event.model.id) &&
          issueFolds(exchange)
        : folds(exchange),
    ),
  );
  const keptOpen = issuesKeptOpen({ ...input, folding });
  const issues = { exchanges, folding, keptOpen };
  if (folding.size === 0) {
    return {
      ...unfoldedOutsideRows(rows),
      drawnIssues: drawnIssues({ ...issues, rows, closedOver: NO_CLOSED_ROWS }),
    };
  }

  const openEvents = new Set([...input.openEvents, ...keptOpen]);
  const drawn: TranscriptListRow[] = [];
  const closedOver = new Map<string, string>();
  let group: Exchange[] = [];
  const closeGroup = (next: Exchange | null): void => {
    if (group.length > 0) {
      // The rules of the divider that follows an open issue close it.
      const closingLine = group[0].issue ? next : null;
      const closingRule = closingLine === null;
      const endsAtLine =
        closingLine !== null && openEvents.has(closingLine.event.model.id);
      drawGroup(
        { group, closingRule, endsAtLine, openEvents },
        drawn,
        closedOver,
      );
    }
    group = [];
  };
  for (const [index, row] of rows.entries()) {
    const owner = owners[index];
    if (owner === null || !folding.has(owner)) {
      closeGroup(null);
      drawn.push(row);
      continue;
    }
    if (owner.event !== row) continue;
    const last = group.at(-1);
    if (
      last !== undefined &&
      (keptOpen.has(last.event.model.id) !==
        keptOpen.has(owner.event.model.id) ||
        !sharesDivider(last, owner))
    ) {
      closeGroup(owner);
    }
    group.push(owner);
  }
  closeGroup(null);
  return {
    rows: drawn,
    closedOver,
    hiddenRowIds: hiddenRows(rows, drawn),
    drawnIssues: drawnIssues({ ...issues, rows, closedOver }),
  };
}

/** `rows` with none of them folded. */
export function unfoldedOutsideRows(
  rows: ReadonlyArray<TranscriptListRow>,
): FoldedOutsideRows {
  return {
    rows,
    closedOver: NO_CLOSED_ROWS,
    hiddenRowIds: NO_HIDDEN_ROWS,
    drawnIssues: null,
  };
}

/**
 * The folding issues that stay open by themselves. Each time another issue
 * starts to fold, these are the ones drawn in full and on the screen. What the
 * reader closes folds, and so does what stands before a message they have now
 * sent, unless they have scrolled up from the chat's end.
 */
function issuesKeptOpen(input: {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly folding: ReadonlySet<Exchange>;
  readonly closedEvents: ReadonlySet<string>;
  readonly before: DrawnIssues | null;
  readonly isOnScreen: (rowKey: string) => boolean;
  readonly followsEnd: boolean;
}): ReadonlySet<string> {
  const { rows, folding, closedEvents, before, isOnScreen, followsEnd } = input;
  if (before === null) return NONE_KEPT;
  const issues = [...folding].filter(({ issue }) => issue);
  const another = issues.some(
    ({ event }) => !before.folding.has(event.model.id),
  );
  const sent = lastSentRow(rows);
  const foldsAbove =
    followsEnd && sent !== null && sent.id !== before.lastSent
      ? sent.index
      : -1;
  return new Set(
    issues
      .filter(({ event }) => rows.indexOf(event) > foldsAbove)
      .map(({ event }) => event.model.id)
      .filter((id) => !closedEvents.has(id))
      .filter((id) =>
        another
          ? before.rowKeys.get(id)?.some(isOnScreen) === true
          : before.keptOpen.has(id),
      ),
  );
}

/** The last message the reader sent, but for an answer to a request. */
function lastSentRow(
  rows: ReadonlyArray<TranscriptListRow>,
): { readonly id: string; readonly index: number } | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row.kind === "hydrated" && isReadersMessage(row.model)) {
      return { id: row.model.id, index };
    }
  }
  return null;
}

function isReadersMessage(message: ChatMessage): boolean {
  return (
    message.role === "user" &&
    message.externalMessage === undefined &&
    message.slackMessage === undefined &&
    message.agentSenderInfo === null &&
    message.senderUserId === undefined &&
    message.questionAnswers === undefined &&
    requestIdOfAnswerMessage(message.id) === null
  );
}

function drawnIssues(input: {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly exchanges: ReadonlyMap<string, Exchange>;
  readonly folding: ReadonlySet<Exchange>;
  readonly keptOpen: ReadonlySet<string>;
  readonly closedOver: ReadonlyMap<string, string>;
}): DrawnIssues {
  const { rows, exchanges, folding, keptOpen, closedOver } = input;
  return {
    folding: new Set([...folding].map(({ event }) => event.model.id)),
    keptOpen,
    rowKeys: new Map(
      [...exchanges]
        .filter(([, { issue, event }]) => issue && !closedOver.has(event.key))
        .map(([id, { event, items }]) => [
          id,
          [event, ...items].map(({ key }) => key),
        ]),
    ),
    lastSent: lastSentRow(rows)?.id ?? null,
  };
}

function foldableExchanges(
  rows: ReadonlyArray<TranscriptListRow>,
): ReadonlyMap<string, Exchange> {
  const exchanges = new Map<string, Exchange>();
  for (const row of rows) {
    if (row.kind !== "hydrated") continue;
    const external = row.model.externalMessage;
    if (external === undefined) continue;
    const event = issueOf(external);
    if (event === null && external.ended !== true) continue;
    const named = nameOf(row.model, external);
    const exchange: Exchange = {
      event: row,
      issue: event !== null,
      ...named,
      placeKey: JSON.stringify([
        external.sender.provider,
        external.place?.id ?? null,
        named.label,
      ]),
      asked: external.place?.asked !== false,
      items: [],
    };
    // A card of many incidents is one exchange: the bot's work on any of them
    // is part of it.
    for (const id of messagesOf(row)) exchanges.set(id, exchange);
  }
  return exchanges;
}

/**
 * What the divider calls a message: its writer and place, or its event. A card
 * of incidents of several services goes by how many they are.
 */
function nameOf(
  row: ChatMessage,
  external: NonNullable<ChatMessage["externalMessage"]>,
): Pick<Exchange, "label" | "noun"> {
  const { event, sender } = external;
  if (event === undefined) return { label: externalWriterAndPlace(external) };
  return courierIncidentsOf(row)?.service === null
    ? { label: connectorProviderLabel(sender.provider), noun: "incidents" }
    : { label: externalEventName(sender, event) };
}

/**
 * The event a message brought when it folds as an issue does, once answered.
 * A PagerDuty incident is not one: an open incident stays in full however often
 * the bot has answered it, and folds when the work on it is over.
 */
function issueOf(
  external: NonNullable<ChatMessage["externalMessage"]>,
): ExternalEvent | null {
  return external.sender.provider === "pagerduty"
    ? null
    : (external.event ?? null);
}

/** The messages a row stands for. */
function messagesOf(row: HydratedRow): ReadonlyArray<string> {
  const incidents = courierIncidentsOf(row.model);
  return incidents === null ? [row.model.id] : [...incidents.messageIds];
}

/**
 * The exchange each row belongs to, `null` for none; what the bot did is added
 * to its exchange. A block that names no message belongs to the only one its
 * turn holds, and in a turn that holds several, to the exchange before it when
 * the one after it is of the same writer and place. A row with a message to the
 * person belongs to an issue only when that message names it.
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
      const segments = rowSegments(row);
      const event =
        answeredEvent(segments) ?? (held.length === 1 ? held[0] : null);
      if (event !== null) owner = exchanges.get(event) ?? null;
      else if (held.length > 1) {
        owner = exchangeAround(
          owners.at(-1) ?? null,
          rows.slice(index + 1),
          exchanges,
        );
      }
      if (holdsOtherSend(segments, owner)) owner = null;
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

/** Whether `segments` hold a message to the person that does not name the issue `owner`. */
function holdsOtherSend(
  segments: ReadonlyArray<MessageSegment>,
  owner: Exchange | null,
): boolean {
  return (
    owner?.issue === true &&
    segments
      .filter(isCourierPersonSend)
      .some((send) => courierAnsweredEvent(send) !== owner.event.model.id)
  );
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
  if (segments.some(isCourierPersonSend) || segments.some(waitsForPerson)) {
    return false;
  }
  return exchange.asked || !segments.some(isPost);
}

/** Whether the bot answered an issue, and nothing among its rows waits. */
function issueFolds({ event, items }: Exchange): boolean {
  const { id } = event.model;
  const segments = items.flatMap(rowSegments);
  return (
    !segments.some(waitsForPerson) &&
    segments.some(
      (segment) =>
        (isCourierPersonSend(segment) || isPost(segment)) &&
        courierAnsweredEvent(segment) === id,
    )
  );
}

/**
 * The messages from outside, by id, that a question or a card for the person
 * still waits over: the one it names, else all its turn held before the person
 * wrote in it. `messages` are all of the chat's loaded rows, as a bot's
 * conversation leaves an open question to the message box.
 */
export function waitingOutsideEvents(input: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly turnEvents: OutsideTurnEvents;
  readonly judgingApprovalIds: ReadonlySet<string>;
}): ReadonlySet<string> {
  const { messages, turnEvents, judgingApprovalIds } = input;
  if (turnEvents.size === 0) return NONE_WAITING;
  return new Set(
    messages.flatMap(({ id, segments }) =>
      segments
        .flatMap(withChildren)
        .filter(
          (segment) =>
            waitsForPerson(segment) ||
            waitsOnPerson(segment, judgingApprovalIds),
        )
        .flatMap((segment) => {
          const named = stampedEvent(segment);
          return named === null ? eventsOfTurn(id, turnEvents) : [named];
        }),
    ),
  );
}

/** A segment, or what a subagent did in its place. */
function withChildren(segment: MessageSegment): ReadonlyArray<MessageSegment> {
  return segment.kind === "subagent"
    ? segment.children.flatMap(withChildren)
    : [segment];
}

function eventsOfTurn(
  rowId: string,
  turnEvents: OutsideTurnEvents,
): ReadonlyArray<string> {
  const turn = assistantRowTurnKey(rowId);
  return [...turnEvents].flatMap(([id, events]) =>
    assistantRowTurnKey(id) === turn ? events : [],
  );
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
  input: {
    readonly group: ReadonlyArray<Exchange>;
    /** Whether a rule closes the group when it is open. */
    readonly closingRule: boolean;
    /** Whether the line of the next open fold does. */
    readonly endsAtLine: boolean;
    readonly openEvents: ReadonlySet<string>;
  },
  drawn: TranscriptListRow[],
  closedOver: Map<string, string>,
): void {
  const { group, closingRule, openEvents } = input;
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
    ...(group[0].noun === undefined ? {} : { noun: group[0].noun }),
    count: messages.flatMap(({ event }) => messagesOf(event)).length,
    written: group.some(
      ({ event: { model } }) =>
        !isExternalNoteLine(model) && !drawsExternalEvent(model),
    ),
    open,
    sentAt: group.flatMap(({ items }) => items.flatMap(sendTimes)),
  };
  if (!open) {
    drawn.push({
      ...rows[0],
      outsideFold: { head, end: false, endsAtLine: false },
    });
    for (const { event, items } of group) {
      for (const { key } of [event, ...items]) {
        closedOver.set(key, event.model.id);
      }
    }
    return;
  }
  for (const [index, row] of rows.entries()) {
    const first = index === 0;
    const last = index === rows.length - 1;
    const end = last && closingRule;
    const endsAtLine = last && input.endsAtLine;
    drawn.push(
      first || end || endsAtLine
        ? {
            ...row,
            outsideFold: { head: first ? head : null, end, endsAtLine },
          }
        : row,
    );
  }
}

function sendTimes(row: HydratedRow): ReadonlyArray<number> {
  return rowSegments(row)
    .filter(isCourierPersonSend)
    .map((send) => courierItemTime(send, courierRowTime(row.model)));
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
