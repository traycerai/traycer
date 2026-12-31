import { savedPlaceName } from "@traycer/protocol/environment/connector-provider-labels";
import {
  isRequestAnswerMessageId,
  sliceBlockIndicesHomedToCards,
  focusedWorkDraws,
} from "./bots-view";
import {
  assistantSliceRowId,
  planAssistantTurnRows,
  type AssistantTurnRowPlan,
  type TranscriptRowDescriptor,
  type TranscriptRowSource,
} from "./row-projection";
import { personMessageOf } from "./person-message";
import { isOutsideProse, leavesRequestOpen } from "./focused-outside";
import type { TranscriptRecordLookup } from "./read-range";
import type { OpenMessage, OpenChatEvent } from "../epic/open-harness-records";
import { OUTSIDE_POST_LIMIT, type OutsideRow } from "./row-skeleton";

import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ExternalUserMessage } from "@traycer/protocol/persistence/epic/messages";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { OutsideArrival, OutsidePost } from "./row-skeleton";

export type { OutsideArrival, OutsidePost, OutsideRow } from "./row-skeleton";

type Arrival = Pick<
  ExternalUserMessage,
  | "workerAnswer"
  | "deliveryId"
  | "sender"
  | "replyable"
  | "place"
  | "note"
  | "event"
  | "webhook"
  | "occurredAt"
>;

function shortName(name: string): string {
  return name.slice(0, 100).replace(/[\uD800-\uDBFF]$/u, "");
}

function issuePlace(provider: string): boolean {
  return provider === "jira" || provider === "linear";
}

export function outsideCategory({
  sender,
  webhook,
  event,
  note,
}: Pick<
  Arrival,
  "sender" | "webhook" | "event" | "note"
>): OutsideArrival["category"] {
  if (webhook !== undefined) return "request";
  if (note !== undefined) return "event";
  if (event !== undefined) {
    if (sender.provider === "pagerduty") return "incident";
    if (
      issuePlace(sender.provider) ||
      sender.provider === "sentry" ||
      event.facts[0]?.startsWith("Issue ")
    )
      return "issue";
    return "event";
  }
  if (sender.displayName === null) return "event";
  return issuePlace(sender.provider) ||
    sender.provider === "github" ||
    sender.provider === "gitlab"
    ? "comment"
    : "message";
}

/** Whether a person wrote it, rather than the service reporting an event. */
export function isWrittenByPerson(
  category: OutsideArrival["category"],
): boolean {
  return category === "message" || category === "comment";
}

function incidentService(facts: readonly string[]): string {
  const last = facts.at(-1);
  return facts.length < 2 ||
    last === undefined ||
    last === "High" ||
    last === "Low"
    ? ""
    : last;
}

function endsLine({ webhook, note }: Arrival): boolean {
  return (
    webhook?.test === true ||
    note?.kind === "missed" ||
    note?.kind === "events_ended" ||
    note?.kind === "account_changed" ||
    note?.kind === "paused"
  );
}

/** A retried place message has a new row id but still receives replies by delivery. */
export function retryDeliveryId(
  message: Arrival,
  messageId: string,
): string | undefined {
  return message.place &&
    !message.note &&
    !message.event &&
    !message.webhook &&
    message.deliveryId !== messageId
    ? message.deliveryId
    : undefined;
}

/** Null means a service or account notice that must stay in the transcript. */
export function outsideArrival(
  message: Arrival,
  messageId: string,
  activity: OutsideArrival["activity"],
): OutsideArrival | null {
  const {
    place,
    note,
    event,
    webhook,
    sender: { provider },
  } = message;
  if (endsLine(message)) return null;
  const deliveryId = retryDeliveryId(message, messageId);
  const category = outsideCategory(message);
  const incident = category === "incident";
  const service =
    incident && event !== undefined ? incidentService(event.facts) : "";
  const issue = issuePlace(provider)
    ? (place?.threadReference ?? place?.threadKey ?? event?.reference)
    : undefined;
  const incidentId = event?.reference ?? event?.url ?? messageId;
  const at = message.occurredAt ?? 0;
  const state = event?.state;
  const incidents =
    !incident || event === undefined
      ? undefined
      : (event.incidents?.map((item) => ({
          id: item.reference ?? item.url ?? item.id,
          resolved: item.state.resolved,
          at: item.state.at ?? at,
        })) ??
        (event.batch == null
          ? [
              {
                id: incidentId,
                resolved:
                  state !== undefined && state.at > at
                    ? state.resolved
                    : event.facts[0] === "Incident resolved",
                at: Math.max(at, state?.at ?? at),
              },
            ]
          : undefined));
  const followUp =
    note?.kind === "edited" ||
    note?.kind === "deleted" ||
    note?.kind === "reaction";
  return {
    kind: "arrival",
    ...(message.workerAnswer && { workerAnswer: message.workerAnswer }),
    messageId,
    ...(deliveryId && { deliveryId }),
    provider,
    placeId: webhook?.bindingId ?? issue ?? place?.id ?? (service || provider),
    name: shortName(
      webhook?.name ??
        issue ??
        (place ? savedPlaceName(message.sender, place) : service),
    ),
    conversation:
      webhook !== undefined
        ? messageId
        : (place?.answerIn ??
          place?.thread ??
          issue ??
          place?.message ??
          (incident ? incidentId : messageId)),
    category,
    count: followUp ? 0 : (event?.batch?.count ?? 1),
    // A post to the place can answer a direct message, mention or assignment
    // even when the service has no direct reply route.
    replyable:
      message.replyable ||
      (place?.asked === true && isWrittenByPerson(category)),
    // Trigger deliveries also have IDs, but only held place messages get an end mark.
    activity:
      activity === "active" && (!place || event || webhook || note)
        ? "unknown"
        : activity,
    ...(incidents === undefined ? {} : { incidents }),
  };
}

export function outsidePost(
  post: ConnectorPostStamp,
  blockId: string,
  at: number,
  answers: string | undefined,
): OutsidePost {
  const issue = issuePlace(post.provider)
    ? (post.threadReference ?? post.place.threadKey)
    : undefined;
  return {
    blockId,
    at,
    provider: post.provider,
    placeId: issue ?? post.place.id,
    name: shortName(issue ?? savedPlaceName(post, post.place)),
    conversation: post.thread ?? issue ?? blockId,
    status:
      post.status === "failed" && post.dismissed ? "dismissed" : post.status,
    ...(answers === undefined ? {} : { answers }),
  };
}

/** Only stamps that affect visibility. Rendered parts can supply the same facts. */
export interface OutsideBlock {
  readonly type: OpenContentBlock["type"];
  readonly status?: string;
  readonly error?: unknown;
  readonly request?: unknown;
  readonly webhook?: unknown;
  readonly feedbackDraft?: unknown;
  readonly connectorProposal?: unknown;
  readonly triggerProposal?: unknown;
  readonly deferredTriggerProposal?: unknown;
  readonly sandboxSetupProposal?: unknown;
  readonly sandbox?: unknown;
  readonly connectorPost?: unknown;
  readonly connectorLine?: unknown;
  readonly agentMessageSend?: { readonly receiverAgentId: string } | null;
  readonly reading?: string;
  readonly externalReply?: { readonly status: string };
  readonly providerNotice?: unknown;
  readonly browserSession?: unknown;
  readonly answersEvent?: unknown;
  readonly personReaction?: unknown;
}

export function hasOutsideStamp(block: OpenContentBlock): boolean {
  return (
    (block.type === "tool_call" && block.connectorPost !== undefined) ||
    ((block.type === "tool_call" || block.type === "text") &&
      (block.answersEvent !== undefined || block.externalReply !== undefined))
  );
}

export function outsideBlockDisposition(
  block: OutsideBlock,
  outsideOnly: boolean,
): "fold" | "quiet" | "end" {
  if (
    block.request != null ||
    block.providerNotice != null ||
    block.browserSession !== undefined
  )
    return "end";
  switch (block.type) {
    case "plan":
    case "approval":
    case "interview":
    case "error":
    case "steer":
    case "autonomous_resume":
      return "end";
    case "tool_call":
      if (
        block.webhook != null ||
        block.feedbackDraft != null ||
        block.connectorProposal != null ||
        block.triggerProposal != null ||
        block.deferredTriggerProposal != null ||
        block.sandboxSetupProposal != null
      )
        return "end";
      if (block.agentMessageSend != null) {
        if (block.agentMessageSend.receiverAgentId !== COURIER_PERSON_RECIPIENT)
          return "quiet";
        return outsideOnly &&
          block.reading === "skippable" &&
          block.status === "completed" &&
          block.error === null &&
          block.externalReply?.status !== "refused"
          ? "fold"
          : "end";
      }
      if (block.connectorPost != null) return "fold";
      if (
        block.sandbox != null ||
        block.personReaction != null ||
        block.connectorLine != null
      )
        return "quiet";
  }
  return outsideOnly || block.answersEvent != null ? "fold" : "quiet";
}

type Lookup = TranscriptRecordLookup<OpenMessage, OpenChatEvent>;
type Slice = Extract<TranscriptRowSource, { kind: "assistant-slice" }>;
type Inputs = { outsideOnly: boolean; target?: string };
type Turn = {
  inputs: ReadonlyMap<number, Inputs>;
  stopped: boolean;
  homed: boolean;
  plainBatch?: boolean;
  finished: boolean;
};

function fromOutside(input: OpenMessage | undefined): boolean {
  return (
    input?.role === "user" &&
    input.message.kind === "external" &&
    input.providerHistory !== "excluded" &&
    !endsLine(input.message)
  );
}

function latestLifecycle(events: readonly OpenChatEvent[]) {
  return events.findLast(
    (event) =>
      event.type === "turn.started" ||
      event.type === "turn.interrupted" ||
      event.type === "turn.stopped" ||
      event.type === "turn.completed",
  );
}

export function outsideTurnStopped(events: readonly OpenChatEvent[]): boolean {
  const terminal = latestLifecycle(events);
  return (
    terminal?.type === "turn.interrupted" ||
    terminal?.type === "turn.stopped" ||
    terminal?.severity === "error"
  );
}

/** A child can be drawn under an earlier card. It still answers the inputs at its original position. */
export function outsideBlockRows(
  turnKey: string,
  blocks: readonly OpenContentBlock[],
  plan: AssistantTurnRowPlan,
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const entry of plan.entries) {
    if (entry.kind === "steer") continue;
    const rowId = assistantSliceRowId(turnKey, entry.chunkIndex, plan.split);
    for (const index of entry.blockIndices)
      result.set(blocks[index].blockId, rowId);
  }
  return result;
}

function firstInput(
  first: string | null,
  users: ReadonlyMap<string, OpenMessage>,
): Inputs {
  const exclusive =
    first != null &&
    first.length > 0 &&
    first.length <= 255 &&
    fromOutside(users.get(first));
  return exclusive
    ? { outsideOnly: true, target: first }
    : { outsideOnly: false };
}

export function outsideTurnInputs(
  first: string | null,
  blocks: readonly OpenContentBlock[],
  users: ReadonlyMap<string, OpenMessage>,
  plan: AssistantTurnRowPlan,
): ReadonlyMap<number, Inputs> {
  let facts = firstInput(first, users);
  const inputs = new Map<number, Inputs>();
  inputs.set(0, facts);
  for (const entry of plan.entries) {
    if (entry.kind === "slice") inputs.set(entry.chunkIndex, facts);
    else {
      const block = blocks[entry.blockIndex];
      const outsideOnly =
        facts.outsideOnly &&
        block.type === "steer" &&
        fromOutside(users.get(block.messageId));
      facts = { outsideOnly };
    }
  }
  return inputs;
}

function finishedInput(
  id: string,
  lookup: Lookup,
  events: readonly OpenChatEvent[],
  source: Slice,
): boolean {
  const record = lookup.messagesById.get(id);
  if (record?.role !== "user" || record.message.kind !== "external")
    return false;
  if (record.message.ended === true) return true;
  if (!record.message.webhook || source.split) return false;
  return (
    latestLifecycle(events)?.type === "turn.completed" &&
    !source.messageIds.some((key) => {
      const assistant = lookup.messagesById.get(key);
      return (
        assistant?.role === "assistant" &&
        assistant.blocks.some((block) => leavesRequestOpen(block, id))
      );
    })
  );
}

function plainOutsideBatch(
  starter: string | undefined,
  blocks: readonly OpenContentBlock[],
  lookup: Lookup,
): boolean {
  function ordinary(id: string) {
    const row = lookup.messagesById.get(id);
    return (
      row?.role === "user" &&
      row.message.kind === "external" &&
      !row.message.webhook &&
      fromOutside(row)
    );
  }
  return (
    starter !== undefined &&
    ordinary(starter) &&
    blocks.every((block) =>
      block.type === "steer"
        ? ordinary(block.messageId)
        : isOutsideProse(block) && !block.answersEvent && !block.externalReply,
    )
  );
}

function turnOf(source: Slice, lookup: Lookup): Turn {
  const events = source.decoratingEventIds
    .map((id) => lookup.eventsById.get(id))
    .filter((event) => event !== undefined);
  const starts = events.filter((event) => event.type === "turn.started");
  const first = starts[0]?.messageId;
  const starter =
    first != null && starts.every((event) => event.messageId === first)
      ? first
      : null;
  const stopped = outsideTurnStopped(events);
  const initial = firstInput(starter, lookup.messagesById);
  const finished =
    initial.target !== undefined &&
    finishedInput(initial.target, lookup, events, source);
  if (!source.split)
    return { inputs: new Map([[0, initial]]), homed: false, stopped, finished };
  const blocks = source.messageIds.flatMap((id) => {
    const record = lookup.messagesById.get(id);
    return record?.role === "assistant" ? record.blocks : [];
  });
  const hasActivity =
    initial.outsideOnly ||
    blocks.some(
      (block) =>
        (block.type === "steer" &&
          fromOutside(lookup.messagesById.get(block.messageId))) ||
        outsideBlockDisposition(block, false) === "fold" ||
        ((block.type === "tool_call" || block.type === "text") &&
          block.externalReply !== undefined),
    );
  if (!hasActivity)
    return { inputs: new Map(), homed: false, stopped, finished };
  const plan = planAssistantTurnRows(blocks);
  const inputs = outsideTurnInputs(starter, blocks, lookup.messagesById, plan);
  return {
    inputs,
    finished,
    plainBatch: plainOutsideBatch(initial.target, blocks, lookup),
    homed: sliceBlockIndicesHomedToCards(plan, blocks).size > 0,
    stopped,
  };
}

// A normal text block's timestamp is when the words finished streaming.
// Only a send has its own time. Untimed work stays with the preceding part.
export function outsidePartTime(
  previous: number,
  part:
    | OpenContentBlock
    | {
        readonly kind: string;
        readonly startedAt?: number | null;
        readonly sentAt?: number;
      },
): number {
  if (!("type" in part)) {
    if (part.kind === "tool") return part.startedAt ?? previous;
    return part.sentAt ?? previous;
  }
  if (part.type === "tool_call") return part.startedAt ?? part.timestamp;
  if (
    part.type === "text" &&
    (part.externalReply !== undefined || part.answersEvent !== undefined)
  )
    return part.timestamp;
  return previous;
}

function workOf(
  source: Slice,
  turn: Turn,
  blocks: ReadonlyMap<string, OpenContentBlock>,
  rowTime: number,
  last: boolean,
): OutsideRow | undefined {
  if (source.synthesizedBoundary) return { kind: "end" };
  const inputs = turn.inputs.get(source.chunkIndex) ?? { outsideOnly: false };
  const posts: OutsidePost[] = [];
  let end = last && turn.stopped;
  let fold = false;
  let visibleInFocused = false;
  let unpostedWords = false;
  let quiet = false;
  let at: number | undefined;
  let time = rowTime;
  let mixed = turn.homed;
  let nonPost = false;
  let foldedTargets: Set<string> | undefined;
  let spansBoundary = false;
  for (const id of source.blockIds) {
    const block = blocks.get(id);
    if (block === undefined) {
      mixed = true;
      continue;
    }
    time = outsidePartTime(time, block);
    const disposition = outsideBlockDisposition(block, inputs.outsideOnly);
    if (disposition === "end") end = true;
    else if (disposition === "quiet") quiet = true;
    else {
      fold = true;
      // A document change becomes a quiet line in Focused, but a worker
      // keeps it with the work. Prose can be superseded in another slice.
      if (block.type === "artifact_operation") mixed = true;
      if (block.type === "text") {
        if (isOutsideProse(block)) {
          const target = block.answersEvent?.messageId ?? inputs.target;
          // After a second ordinary input, unstamped words have no single
          // addressee. Only the first slice can show an unposted draft.
          if (
            !turn.plainBatch &&
            (source.split || !target || target !== inputs.target)
          )
            mixed = true;
          else if (target && turn.finished) unpostedWords = true;
        }
      } else if (focusedWorkDraws(block)) visibleInFocused = true;
      at ??= time;
      // The reader's local midnight can fall on any quarter hour in UTC.
      if (block.type !== "tool_call" || block.connectorPost === undefined) {
        nonPost = true;
        if (
          (block.type === "tool_call" || block.type === "text") &&
          block.answersEvent
        )
          (foldedTargets ??= new Set()).add(block.answersEvent.messageId);
      }
      if (Math.floor(time / 900_000) !== Math.floor(at / 900_000))
        spansBoundary = true;
    }
    if (
      (block.type === "tool_call" || block.type === "text") &&
      block.externalReply !== undefined
    )
      mixed = true;
    // A later person send can finish an earlier webhook's draft.
    if (
      block.type === "tool_call" &&
      block.answersEvent !== undefined &&
      block.answersEvent.messageId !== inputs.target &&
      personMessageOf(block)?.reached
    )
      mixed = true;
    if (block.type === "tool_call" && block.connectorPost !== undefined) {
      if (
        posts.length === OUTSIDE_POST_LIMIT ||
        id.length > 255 ||
        id === "" ||
        (block.connectorPost.place.threadKey?.length ?? 0) > 255
      )
        mixed = true;
      else
        posts.push(
          outsidePost(
            block.connectorPost,
            id,
            time,
            block.answersEvent?.messageId ?? inputs.target,
          ),
        );
    }
  }
  // The compact row only represents posts. A folded reply to a different
  // question needs its own position, even when it precedes the first post.
  if (posts.length && foldedTargets) {
    for (const target of foldedTargets)
      if (target !== posts[0].answers) mixed = true;
  }
  if (mixed || (nonPost && spansBoundary) || (fold && (end || quiet)))
    return { kind: "mixed", ...inputs };
  if (end) return { kind: "end" };
  if (!fold) return undefined;
  return {
    kind: "work",
    ...inputs,
    ...(!visibleInFocused && !unpostedWords ? { workerOnly: true } : {}),
    ...(!visibleInFocused && unpostedWords ? { proseOnly: true } : {}),
    ...(at === undefined ? {} : { at }),
    ...(posts.length === 0 ? {} : { posts }),
  };
}

/** The same walk serves one changed unit and a complete transcript. */
export function outsideRows(lookup: Lookup) {
  const turns = new Map<string, Turn>();
  return (
    row: TranscriptRowDescriptor,
    last: boolean,
    blocks: ReadonlyMap<string, OpenContentBlock>,
  ): OutsideRow | undefined => {
    const source = row.source;
    switch (source.kind) {
      case "user":
      case "steer": {
        const id =
          source.kind === "user" ? source.messageId : source.steeredMessageId;
        if (id === null) return undefined;
        const record = lookup.messagesById.get(id);
        if (record?.role !== "user") return undefined;
        const message = record.message;
        if (message.kind !== "external")
          return isRequestAnswerMessageId(id) ? { kind: "end" } : undefined;
        if (record.providerHistory === "excluded") return { kind: "end" };
        const arrival = outsideArrival(
          message,
          id,
          message.ended === true
            ? "ended"
            : message.deliveryId !== undefined && message.note === undefined
              ? "active"
              : "unknown",
        );
        if (arrival === null) return { kind: "end" };
        if (
          id === "" ||
          id.length > 255 ||
          arrival.provider.length > 255 ||
          arrival.placeId.length > 255 ||
          arrival.conversation.length > 255 ||
          arrival.incidents?.some((item) => item.id.length > 255)
        )
          return { kind: "mixed", outsideOnly: false };
        if (record.timestamp !== row.createdAt) arrival.at = record.timestamp;
        return arrival;
      }
      case "assistant-slice": {
        let turn = turns.get(source.turnKey);
        if (turn === undefined) {
          turn = turnOf(source, lookup);
          turns.set(source.turnKey, turn);
        }
        return workOf(source, turn, blocks, row.createdAt, last);
      }
      case "stopped-turn":
      case "notification-anchor":
      case "auto-judge-unattended-denial":
      case "auto-judge-notice":
      case "setup-card":
        return { kind: "end" };
      default:
        return undefined;
    }
  };
}
