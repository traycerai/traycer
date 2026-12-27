import { isReplyBubble } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type {
  WebhookRequestDrawing,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  drawsExternalEvent,
  externalEventName,
  externalHead,
  externalWriterAndPlace,
  isConnectionNote,
  isExternalNoteLine,
} from "@/components/chat/external-sender-label";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { webhookRequestLabel } from "@/components/chat/segments/webhook/webhook-request-label";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  courierIncidentsOf,
  incidentNewsOf,
  resolvedIncidents,
} from "@/components/courier/courier-incidents";
import { isCourierLine } from "@/components/courier/courier-lines";
import {
  courierAnsweredEvent,
  courierLocalDay,
  courierReplyTime,
  courierRowTime,
  isCourierPersonSend,
  projectCourierTranscript,
  waitsOnPerson,
} from "@/components/courier/courier-transcript-projection";
import {
  isFinishedOutside,
  NO_EVENTS,
  stampedEvent,
  type OutsideTurnEvents,
} from "@/components/courier/outside-events";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type {
  BotSend,
  OutsideFoldHead,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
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
const NONE_CLOSED: ReadonlySet<string> = new Set();
const NO_APPROVALS: ReadonlySet<string> = new Set();

/** A message from outside that can fold, and what the bot did with it. */
interface Exchange {
  readonly event: HydratedRow;
  /** An event a trigger brought: its answers are messages to the person. */
  readonly issue: boolean;
  /** The PagerDuty incidents it is about, none for any other exchange. */
  readonly incidents: ReadonlyArray<string>;
  /** Its messages from outside, by id: more than one only for incidents. */
  readonly messages: Set<string>;
  readonly label: string;
  /** Of the merge request or issue the message is in. */
  readonly number: string | null;
  /** What it counts, where the label does not say it. */
  readonly noun?: string;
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
 * folded together with the next finished messages of the day. The divider
 * names only what those messages share. An unloaded neighbour can extend
 * the group, so the divider omits its count until both ends are known.
 *
 * An exchange stays in full while its work goes on, while a card in it waits
 * for the person, while a post of it is not confirmed or did not go out, when
 * the bot wrote to the person in it, and when it acted by itself on a message
 * it only heard. A row that is not loaded ends what stands before it.
 *
 * An issue a trigger brought folds instead once a message to the person names
 * it and something newer follows, so the latest answer is never folded away. A
 * PagerDuty incident tells when it is over: all that comes for it is one
 * exchange, which folds once the incident is resolved, the bot is done with it
 * and something newer follows, and stands in full again when it is reopened. A
 * message to the person that does not name an issue or incident is never part
 * of it. One the reader has on the screen when it would fold gets its divider
 * and stays open, until something newer finds it off the screen or, following
 * the chat's end, they send a message.
 *
 * A webhook's request folds under the webhook's name and its own title, and
 * stays in full when the bot did anything on it a person is shown but quiet
 * lines and its own words. Equal ones one after another share a divider, and so
 * do those one turn answered together, whatever they say.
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
  const resolved = resolvedIncidents(
    rows.flatMap((row) => (row.kind === "hydrated" ? [row.model] : [])),
  );
  const folding = new Set(
    [...exchanges.values()].filter((exchange) =>
      exchange.issue
        ? issueFolds(exchange, { latest, resolved, waitingEvents })
        : !waitingEvents.has(exchange.event.model.id) && folds(exchange),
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
  let gapBefore = false;
  const closeGroup = (next: Exchange | null, gapAfter: boolean): void => {
    // The rules of the divider that follows an open issue close it.
    const closingLine = group[0]?.issue ? next : null;
    const closingRule = closingLine === null;
    const endsAtLine =
      closingLine !== null && openEvents.has(closingLine.event.model.id);
    for (const divider of dividersOver(group)) {
      drawGroup(
        {
          divider,
          closingRule,
          endsAtLine,
          openEvents,
          partial: gapBefore || gapAfter,
        },
        drawn,
        closedOver,
      );
    }
    group = [];
    gapBefore = gapAfter;
  };
  for (const [index, row] of rows.entries()) {
    const owner = owners[index];
    if (owner === null || !folding.has(owner)) {
      closeGroup(null, row.kind !== "hydrated");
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
      closeGroup(owner, false);
    }
    group.push(owner);
  }
  closeGroup(null, false);
  return {
    rows: drawn,
    closedOver,
    hiddenRowIds: hiddenRows(rows, drawn),
    drawnIssues: drawnIssues({ ...issues, rows, closedOver }),
  };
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
    // A worker's chat folds no issues, the only ones that go by these.
    waitingEvents: NONE_WAITING,
    closedEvents: NONE_CLOSED,
    before: null,
    isOnScreen: () => false,
    followsEnd: true,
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
  const ofIncidents = new Map<string, Exchange>();
  for (const row of rows) {
    if (row.kind !== "hydrated") continue;
    const external = row.model.externalMessage;
    if (external === undefined) continue;
    if (external.event === undefined && !isFinishedOutside(row.model)) continue;
    // What the bot asks after one of these is for the people here to answer.
    if (isConnectionNote(row.model)) continue;
    const incidents = incidentNewsOf(row.model).map(({ incident }) => incident);
    const exchange =
      begunExchange(incidents, ofIncidents) ??
      newExchange(row, external, incidents);
    // A card of many incidents is one exchange: the bot's work on any of them
    // is part of it.
    for (const id of messagesOf(row)) {
      exchange.messages.add(id);
      exchanges.set(id, exchange);
    }
    for (const incident of incidents) ofIncidents.set(incident, exchange);
  }
  return exchanges;
}

function newExchange(
  row: HydratedRow,
  external: NonNullable<ChatMessage["externalMessage"]>,
  incidents: ReadonlyArray<string>,
): Exchange {
  if (external.webhook !== undefined) {
    return newRequestExchange(row, external.webhook);
  }
  const named = nameOf(row.model, external);
  return {
    event: row,
    issue: external.event !== undefined,
    incidents,
    messages: new Set(),
    ...named,
    placeKey: JSON.stringify([
      external.sender.provider,
      external.place?.id ?? null,
      named.label,
      named.number,
    ]),
    asked: external.place?.asked !== false,
    items: [],
    webhook: null,
  };
}

function newRequestExchange(
  row: HydratedRow,
  { bindingId, name, title }: WebhookRequestDrawing,
): Exchange {
  const webhookName = webhookRequestLabel(name, null);
  const label = webhookRequestLabel(name, title);
  return {
    event: row,
    issue: false,
    incidents: [],
    messages: new Set(),
    label,
    number: null,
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
  };
}

/** The exchange a further message about the one incident it names belongs to. */
function begunExchange(
  incidents: ReadonlyArray<string>,
  ofIncidents: ReadonlyMap<string, Exchange>,
): Exchange | null {
  return incidents.length === 1
    ? (ofIncidents.get(incidents[0]) ?? null)
    : null;
}

/**
 * What the divider calls a message: its writer and place, or its event. A card
 * of incidents of several services goes by how many they are.
 */
function nameOf(
  row: ChatMessage,
  external: NonNullable<ChatMessage["externalMessage"]>,
): Pick<Exchange, "label" | "number" | "noun"> {
  const { event, sender } = external;
  if (event === undefined) return externalWriterAndPlace(external);
  return courierIncidentsOf(row)?.service === null
    ? {
        label: connectorProviderLabel(sender.provider),
        noun: "incidents",
        number: null,
      }
    : { label: externalEventName(sender, event), number: null };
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
 * the one after it is of the same writer and place. In a turn that took in a
 * webhook's requests it belongs to the last one before it. A further message
 * about an incident is part of the incident's exchange. A row with a message to
 * the person belongs to an issue only when that message names it.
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
    if (row.kind === "hydrated") {
      owner =
        row.model.role === "assistant"
          ? workOwner(row, {
              request: requests.at(-1)?.event.model.id ?? null,
              held: turnEvents.get(row.model.id) ?? NO_EVENTS,
              around: () =>
                exchangeAround(
                  owners.at(-1) ?? null,
                  rows.slice(index + 1),
                  exchanges,
                ),
              exchanges,
            })
          : (exchanges.get(row.model.id) ?? null);
      if (owner?.event !== row) owner?.items.push(row);
      else if (owner.webhook !== null) requests = [...requests, owner];
    }
    owners.push(owner);
  }
  return owners;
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

/**
 * The exchange that what the bot did in `row` belongs to: of the message it
 * names, the webhook's `request` before it, or the messages `held` in its turn.
 */
function workOwner(
  row: HydratedRow,
  turn: {
    readonly request: string | null;
    readonly held: ReadonlyArray<string>;
    readonly around: () => Exchange | null;
    readonly exchanges: ReadonlyMap<string, Exchange>;
  },
): Exchange | null {
  const { request, held, around, exchanges } = turn;
  const segments = rowSegments(row);
  const named = answeredEvent(segments) ?? request;
  const events = named === null ? held : [named];
  // Several messages about one incident are of one exchange.
  const about = new Set(events.map((id) => exchanges.get(id) ?? id));
  let owner: Exchange | null = null;
  if (about.size === 1) owner = exchanges.get(events[0]) ?? null;
  else if (about.size > 1) owner = around();
  return holdsOtherSend(segments, owner) ? null : owner;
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

/** Whether `segments` hold a message to the person that does not name `owner`, an issue or incident. */
function holdsOtherSend(
  segments: ReadonlyArray<MessageSegment>,
  owner: Exchange | null,
): boolean {
  return (
    owner?.issue === true &&
    segments.filter(isCourierPersonSend).some((send) => !answers(send, owner))
  );
}

function answers(segment: MessageSegment, { messages }: Exchange): boolean {
  const event = courierAnsweredEvent(segment);
  return event !== null && messages.has(event);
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
 * Whether something newer follows an issue and nothing of it waits, and its
 * incidents are over or, for any other service's, the bot answered it.
 */
function issueFolds(
  exchange: Exchange,
  chat: {
    readonly latest: Exchange | null;
    readonly resolved: ReadonlySet<string>;
    readonly waitingEvents: ReadonlySet<string>;
  },
): boolean {
  const { incidents, items, messages } = exchange;
  const segments = items.flatMap(rowSegments);
  if (
    exchange === chat.latest ||
    segments.some(waitsForPerson) ||
    [...messages].some((id) => chat.waitingEvents.has(id))
  ) {
    return false;
  }
  if (incidents.length > 0) {
    return incidents.every((incident) => chat.resolved.has(incident));
  }
  return segments.some(
    (segment) =>
      (isCourierPersonSend(segment) || isPost(segment)) &&
      answers(segment, exchange),
  );
}

/**
 * The messages from outside, by id, that a question or a card for the person
 * still waits over: the one it names, else all its turn held before the person
 * wrote in it. PagerDuty's wait for the bot too ({@link incidentsInWork}).
 * `messages` are all of the chat's loaded rows, as a bot's conversation leaves
 * an open question to the message box.
 */
export function waitingOutsideEvents(input: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly turnEvents: OutsideTurnEvents;
  readonly judgingApprovalIds: ReadonlySet<string>;
}): ReadonlySet<string> {
  const { messages, turnEvents, judgingApprovalIds } = input;
  const inWork = incidentsInWork(messages);
  if (turnEvents.size === 0 && inWork.length === 0) return NONE_WAITING;
  return new Set([
    ...inWork,
    ...messages.flatMap(({ id, segments }) =>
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
  ]);
}

/**
 * PagerDuty's messages the bot is not done with: those of the running turn, and
 * those no turn has taken up yet. Only a turn's last row says that it is over.
 */
function incidentsInWork(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyArray<string> {
  let turnKey: string | null = null;
  let running = false;
  let held: ReadonlyArray<string> = NO_EVENTS;
  let arrived: ReadonlyArray<string> = NO_EVENTS;
  for (const { id, role, externalMessage, completedAt } of messages) {
    if (externalMessage?.sender.provider === "pagerduty") {
      arrived = [...arrived, id];
    }
    const key = role === "assistant" ? assistantRowTurnKey(id) : null;
    if (key === null) continue;
    held = key === turnKey ? [...held, ...arrived] : arrived;
    arrived = NO_EVENTS;
    turnKey = key;
    running = completedAt === null;
  }
  return running ? [...held, ...arrived] : arrived;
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
    isReplyBubble(segment) &&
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
    (connectorProposal !== undefined && connectorAsksPerson(connectorProposal))
  );
}

/** Whether a service, or a place in one, is still to be added by the person. */
function connectorAsksPerson(proposal: ConnectorProposalStamp): boolean {
  return (
    !proposal.dismissed &&
    proposal.channel?.state !== "added" &&
    proposal.place?.state !== "added" &&
    proposal.repository?.state !== "added"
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
  if (
    courierLocalDay(courierRowTime(earlier.event.model)) !==
    courierLocalDay(courierRowTime(later.event.model))
  )
    return false;
  if (earlier.issue || later.issue || earlier.webhook || later.webhook) {
    return (
      earlier.placeKey === later.placeKey &&
      ![earlier, later].some(({ items }) =>
        items.flatMap(rowSegments).some(isPost),
      )
    );
  }
  return true;
}

/** Never attribute a whole group to the first writer or conversation. */
function groupName(
  group: readonly Exchange[],
): Pick<Exchange, "label" | "number" | "noun"> {
  const first = group[0];
  const external = first.event.model.externalMessage;
  if (!external || group.every((item) => item.placeKey === first.placeKey))
    return { label: first.label, number: first.number, noun: first.noun };
  const provider = external.sender.provider;
  const head = externalHead(external);
  let samePlace = true;
  for (const item of group) {
    const other = item.event.model.externalMessage;
    if (other?.sender.provider !== provider)
      return { label: "Activity", number: null, noun: "messages" };
    const next = externalHead(other);
    if (
      external.place?.id !== other.place?.id ||
      head.place !== next.place ||
      head.number !== next.number
    )
      samePlace = false;
  }
  return {
    label: connectorProviderLabel(provider) + (samePlace ? head.place : ""),
    number: samePlace ? head.number : null,
    noun: "messages",
  };
}

/** The exchanges one divider stands for, and what it says. */
interface FoldDivider {
  readonly noun?: string;
  readonly exchanges: ReadonlyArray<Exchange>;
  readonly label: string;
  readonly number: string | null;
  /** It counts a webhook's requests under the webhook's name alone. */
  readonly requests: boolean;
}

/**
 * The dividers over adjacent finished exchanges. A
 * webhook's requests share one when a turn answered them together, or when
 * those next to each other are equal.
 */
function dividersOver(
  group: ReadonlyArray<Exchange>,
): ReadonlyArray<FoldDivider> {
  if (group.length === 0) return [];
  if (group[0].webhook === null) {
    return [{ exchanges: group, ...groupName(group), requests: false }];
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
      dividers.push({
        exchanges,
        label: webhook.name,
        number: null,
        requests: true,
      });
      continue;
    }
    const last = dividers.at(-1);
    if (last !== undefined && !last.requests && last.label === label) {
      dividers.pop();
      dividers.push({ ...last, exchanges: [...last.exchanges, ...exchanges] });
    } else {
      dividers.push({ exchanges, label, number: null, requests: false });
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
  input: {
    readonly divider: FoldDivider;
    readonly partial: boolean;
    /** Whether a rule closes the group when it is open. */
    readonly closingRule: boolean;
    /** Whether the line of the next open fold does. */
    readonly endsAtLine: boolean;
    readonly openEvents: ReadonlySet<string>;
  },
  drawn: TranscriptListRow[],
  closedOver: Map<string, string>,
): void {
  const { divider, closingRule, openEvents } = input;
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
    number: divider.number,
    ...(divider.noun === undefined ? {} : { noun: divider.noun }),
    count: input.partial
      ? null
      : messages.flatMap(({ event }) => messagesOf(event)).length,
    // Nobody writes a webhook's request.
    written: group.some(
      ({ event: { model }, webhook }) =>
        webhook === null &&
        !isExternalNoteLine(model) &&
        !drawsExternalEvent(model),
    ),
    ...(divider.requests ? { requests: true } : {}),
    open,
    sends: group.flatMap(({ items }) => items.flatMap(sendsOf)),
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
  if (group[0].webhook !== null) {
    drawn.push(...boxedRows(group, head, divider.requests));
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

function sendsOf(row: HydratedRow): ReadonlyArray<BotSend> {
  return rowSegments(row).flatMap((segment) => {
    const at = courierReplyTime(segment, row.model);
    return at === null ? [] : [{ blockId: segment.id, at, rowKey: row.key }];
  });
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
          endsAtLine: false,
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
