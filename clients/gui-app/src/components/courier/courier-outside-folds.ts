import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  externalWriterAndPlace,
  isExternalNoteLine,
} from "@/components/chat/external-sender-label";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { webhookRequestLabel } from "@/components/chat/segments/webhook/webhook-request-label";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { isCourierLine } from "@/components/courier/courier-lines";
import {
  courierAnsweredEvent,
  courierLocalDay,
  courierRowTime,
  isCourierPersonSend,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  isFinishedOutside,
  NO_EVENTS,
  type OutsideTurnEvents,
} from "@/components/courier/outside-events";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type {
  OutsideFoldHead,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import type { MessageSegment } from "@/stores/composer/chat-store";

type HydratedRow = Extract<TranscriptListRow, { readonly kind: "hydrated" }>;

export interface FoldedOutsideRows {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  /** The message each item under a closed fold answers, by the item's list key. */
  readonly closedOver: ReadonlyMap<string, string>;
  /** The rows a closed fold leaves with nothing drawn, by id. */
  readonly hiddenRowIds: ReadonlySet<string>;
}

const NO_CLOSED_ROWS: ReadonlyMap<string, string> = new Map();
const NO_HIDDEN_ROWS: ReadonlySet<string> = new Set();
const NO_APPROVALS: ReadonlySet<string> = new Set();

/** A message from outside whose work is over, and what the bot did with it. */
interface Exchange {
  readonly event: HydratedRow;
  readonly label: string;
  readonly placeKey: string;
  readonly asked: boolean;
  readonly items: HydratedRow[];
  readonly webhook: WebhookExchange | null;
}

/** What folding a webhook's request reads beyond any other message's. */
interface WebhookExchange {
  /** The webhook's name alone, the divider's label over different requests. */
  readonly name: string;
  readonly titled: boolean;
  /** The turn that took the request in, by its key. */
  readonly turnKey: string | null;
  /** What the turn drew after the request, up to its end. */
  readonly followedBy: HydratedRow[];
  /** A row of that turn may stand after the request that is not loaded. */
  partlyLoaded: boolean;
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
 * A webhook's request folds under the webhook's name and its own title, and
 * stays in full when the bot did anything on it a person is shown but quiet
 * lines and its own words. Equal ones one after another share a divider, and so
 * do those one turn answered together, whatever they say.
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
    for (const divider of dividersOver(group)) {
      drawGroup(divider, openEvents, drawn, closedOver);
    }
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

/**
 * `rows` of a worker's chat, which draws all of its work, with each webhook's
 * finished request folded as {@link foldOutsideExchanges} folds it in a bot's
 * conversation. A request the worker wrote to another agent about, its bot
 * above all, stays in full too.
 */
export function foldWorkerRequests(input: {
  readonly rows: ReadonlyArray<TranscriptListRow>;
  readonly turnEvents: OutsideTurnEvents;
  readonly openEvents: ReadonlySet<string>;
}): FoldedOutsideRows {
  const { rows, turnEvents, openEvents } = input;
  if (!rows.some(isWebhookRow)) return unfoldedOutsideRows(rows);
  const sources = new Map(rows.map((row) => [row.key, row]));
  const folded = foldOutsideExchanges({
    rows: rows.map(workerRowAsToldToPerson),
    turnEvents,
    openEvents,
  });
  return {
    ...folded,
    rows: folded.rows.map((row) => {
      const source = sources.get(row.key) ?? row;
      return row.kind === "hydrated" &&
        source.kind === "hydrated" &&
        row.outsideFold !== undefined
        ? { ...source, outsideFold: row.outsideFold }
        : source;
    }),
  };
}

function isWebhookRow(row: TranscriptListRow): boolean {
  return (
    row.kind === "hydrated" && row.model.externalMessage?.webhook !== undefined
  );
}

/**
 * A worker's row as the fold's rules read one: of its work only what a bot's
 * conversation would draw, and what it wrote to other agents.
 */
function workerRowAsToldToPerson(row: TranscriptListRow): TranscriptListRow {
  if (row.kind !== "hydrated" || isWebhookRow(row)) return row;
  const { model } = row;
  if (model.role !== "assistant") {
    return { ...row, model: { ...model, externalMessage: undefined } };
  }
  const drawn = projectCourierTranscript({
    messages: [model],
    judgingApprovalIds: NO_APPROVALS,
    exchangePeers: NO_EXCHANGE_PEERS,
  });
  const segments = [
    ...drawn.flatMap((shown) => shown.segments),
    ...model.segments.filter(
      (segment) => segment.kind === "tool" && segment.agentMessageSend !== null,
    ),
  ];
  // Every part of a split turn reads the whole of it.
  return { ...row, part: null, model: { ...model, segments } };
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
    if (external === undefined || !isFinishedOutside(row.model)) continue;
    if (external.webhook !== undefined) {
      const { bindingId, name, title } = external.webhook;
      const webhookName = webhookRequestLabel(name, null);
      const label = webhookRequestLabel(name, title);
      exchanges.set(row.model.id, {
        event: row,
        label,
        placeKey: JSON.stringify(["webhook", bindingId, webhookName]),
        asked: false,
        items: [],
        webhook: {
          name: webhookName,
          titled: label !== webhookName,
          turnKey: row.model.finishedInTurn ?? null,
          followedBy: [],
          partlyLoaded: false,
        },
      });
      continue;
    }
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
      webhook: null,
    });
  }
  return exchanges;
}

/**
 * The finished exchange each row belongs to, `null` for none; what the bot did
 * is added to its exchange. A block that names no message belongs to the only
 * one its turn holds, and in a turn that holds several, to the exchange before
 * it when the one after it is of the same writer and place. In a turn that took
 * in a webhook's requests it belongs to the last one before it.
 */
function itemOwners(
  rows: ReadonlyArray<TranscriptListRow>,
  exchanges: ReadonlyMap<string, Exchange>,
  turnEvents: OutsideTurnEvents,
): ReadonlyArray<Exchange | null> {
  const owners: (Exchange | null)[] = [];
  let requests: ReadonlyArray<Exchange> = [];
  for (const [index, row] of rows.entries()) {
    let owner: Exchange | null = null;
    requests = webhookRequestsBefore(row, requests);
    if (row.kind === "hydrated" && row.model.role === "assistant") {
      const held = turnEvents.get(row.model.id) ?? NO_EVENTS;
      const event = itemEvent(row, requests, held);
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
      if (owner?.webhook) requests = [...requests, owner];
    }
    owners.push(owner);
  }
  return owners;
}

/** The message an item is on: the one it names, the last request before it, or its turn's only one. */
function itemEvent(
  row: HydratedRow,
  requests: ReadonlyArray<Exchange>,
  held: ReadonlyArray<string>,
): string | null {
  return (
    answeredEvent(rowSegments(row)) ??
    requests.at(-1)?.event.model.id ??
    (held.length === 1 ? held[0] : null)
  );
}

/**
 * Those of `requests` whose turn `row` may still be of, each told what `row` is
 * to it. The rows of a turn stand together, with the messages it took in
 * between them.
 */
function webhookRequestsBefore(
  row: TranscriptListRow,
  requests: ReadonlyArray<Exchange>,
): ReadonlyArray<Exchange> {
  if (requests.length === 0 || row.kind === "fold") return [];
  if (row.kind === "hydrated" && row.model.role !== "assistant") {
    return requests;
  }
  const rowId = row.kind === "hydrated" ? row.model.id : row.entry?.rowId;
  const turnKey = rowId === undefined ? null : assistantRowTurnKey(rowId);
  return requests.filter(({ webhook }) => {
    if (webhook === null) return false;
    const ofTurn = turnKey !== null && turnKey === webhook.turnKey;
    if (row.kind === "hydrated") {
      if (ofTurn) webhook.followedBy.push(row);
      return ofTurn;
    }
    if (ofTurn || rowId === undefined) webhook.partlyLoaded = true;
    return ofTurn || turnKey === null;
  });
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
  if (exchange.webhook !== null) {
    return webhookRequestFolds(exchange, exchange.webhook);
  }
  const segments = exchange.items.flatMap(rowSegments);
  if (segments.some(isCourierPersonSend) || segments.some(waitsForPerson)) {
    return false;
  }
  return exchange.asked || !segments.some(isPost);
}

/**
 * Whether the bot did nothing on a webhook's request that a person is shown:
 * nothing it drew after it in its turn, but quiet lines, its own words, and
 * what names another message.
 */
function webhookRequestFolds(
  { event, items }: Exchange,
  { followedBy, partlyLoaded }: WebhookExchange,
): boolean {
  if (partlyLoaded) return false;
  return [...new Set([...items, ...followedBy])].every(
    (row) =>
      row.model.stopped === null &&
      rowSegments(row).every((segment) => {
        const named = courierAnsweredEvent(segment);
        return (
          (named !== null && named !== event.model.id) ||
          isCourierLine(segment) ||
          isOwnWords(segment)
        );
      }),
  );
}

/** The bot's own words, which it sent to nobody. */
function isOwnWords(segment: MessageSegment): boolean {
  return (
    segment.kind === "text" &&
    segment.connectorPost === undefined &&
    segment.externalReply === undefined &&
    !isCourierPersonSend(segment)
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
  const {
    connectorProposal,
    triggerProposal,
    deferredTriggerProposal,
    webhook,
  } = segment;
  return (
    segment.sandboxSetupProposal !== undefined ||
    (webhook !== undefined && webhookAsksPerson(webhook)) ||
    triggerProposal?.dismissed === false ||
    deferredTriggerProposal?.state === "waiting" ||
    (connectorProposal?.dismissed === false &&
      connectorProposal.channel?.state !== "added")
  );
}

/** Whether a webhook's card has a button for the person: Allow, or Try again. */
function webhookAsksPerson(webhook: WebhookStamp): boolean {
  return (
    webhook.forkedWithoutAnswer !== true &&
    (webhook.state === "waiting" || webhook.state === "failed")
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

/** The exchanges one divider stands for, and what it says. */
interface FoldDivider {
  readonly exchanges: ReadonlyArray<Exchange>;
  readonly label: string;
  /** It counts a webhook's requests under the webhook's name alone. */
  readonly requests: boolean;
}

/**
 * The dividers over exchanges next to each other of one writer and place. A
 * webhook's requests share one when a turn answered them together, or when
 * those next to each other are equal.
 */
function dividersOver(
  group: ReadonlyArray<Exchange>,
): ReadonlyArray<FoldDivider> {
  if (group.length === 0) return [];
  if (group[0].webhook === null) {
    return [{ exchanges: group, label: group[0].label, requests: false }];
  }
  const dividers: FoldDivider[] = [];
  for (const exchanges of webhookTurns(group)) {
    const { label, webhook } = exchanges[0];
    const equal = exchanges.every((exchange) => exchange.label === label);
    if (
      webhook !== null &&
      exchanges.length > 1 &&
      !(equal && webhook.titled)
    ) {
      dividers.push({ exchanges, label: webhook.name, requests: true });
      continue;
    }
    const last = dividers.at(-1);
    if (last !== undefined && !last.requests && last.label === label) {
      dividers.pop();
      dividers.push({ ...last, exchanges: [...last.exchanges, ...exchanges] });
    } else {
      dividers.push({ exchanges, label, requests: false });
    }
  }
  return dividers;
}

/** `exchanges` of a webhook, those one turn took in one after another together. */
function webhookTurns(
  exchanges: ReadonlyArray<Exchange>,
): ReadonlyArray<ReadonlyArray<Exchange>> {
  const turns: Exchange[][] = [];
  for (const exchange of exchanges) {
    const turnKey = exchange.webhook?.turnKey ?? null;
    const last = turns.at(-1);
    if (
      last !== undefined &&
      turnKey !== null &&
      last[0].webhook?.turnKey === turnKey
    ) {
      last.push(exchange);
    } else {
      turns.push([exchange]);
    }
  }
  return turns;
}

/** Draws one divider's exchanges, or their messages alone where each is a quiet line already. */
function drawGroup(
  divider: FoldDivider,
  openEvents: ReadonlySet<string>,
  drawn: TranscriptListRow[],
  closedOver: Map<string, string>,
): void {
  const group = divider.exchanges;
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
    label: divider.label,
    count: messages.length,
    // Nobody writes a webhook's request.
    written: group.some(
      ({ event, webhook }) =>
        webhook === null && !isExternalNoteLine(event.model),
    ),
    ...(divider.requests ? { requests: true } : {}),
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
  if (group[0].webhook !== null) {
    drawn.push(...boxedRows(group, head, divider.requests));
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

/** The rows of a webhook's open fold, in one box for each turn it stands for. */
function boxedRows(
  group: ReadonlyArray<Exchange>,
  head: OutsideFoldHead,
  titled: boolean,
): ReadonlyArray<TranscriptListRow> {
  const boxes = webhookTurns(group).map((turn) =>
    turn.flatMap(({ event, items }) => [event, ...items]),
  );
  return boxes.flatMap((rows, boxIndex) =>
    rows.map((row, index) => {
      const first = index === 0;
      const last = index === rows.length - 1;
      return {
        ...row,
        outsideFold: {
          head: first && boxIndex === 0 ? head : null,
          end: last && boxIndex === boxes.length - 1,
          box: { first, last, titled },
        },
      };
    }),
  );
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
