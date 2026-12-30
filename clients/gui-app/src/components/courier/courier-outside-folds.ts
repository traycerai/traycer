import { shallow } from "zustand/shallow";
import { isTranscriptListRowUnchanged } from "@/components/chat/chat-stable-rows";
import {
  outsideArrival,
  retryDeliveryId,
  outsidePost,
  outsidePartTime,
  outsideBlockDisposition,
} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import type {
  OutsideRow,
  OutsideArrival,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { isRecoveryReply } from "@traycer/protocol/persistence/chat-transcript/reply-bubble";

import { courierExchangeOf } from "./courier-bot-exchanges";
import { isCourierLine } from "./courier-lines";
import {
  courierAnsweredEvent,
  courierItemTime,
  courierLocalDay,
  courierReplyTime,
  courierRowTime,
  isCourierPersonSend,
} from "./courier-transcript-projection";
import {
  isFinishedOutside,
  NO_EVENTS,
  type OutsideTurnEvents,
} from "./outside-events";
import {
  activityId,
  conversationId,
  activityPartTargetKey,
  activitySourceId,
  activityTargetKey,
  type ActivityAnchor,
} from "./outside-fold-open";
import {
  activityLine,
  canHaveCheckingPost,
  deliveries,
  groupPostedAnswers,
  hasReplyFor,
  previewConversations,
  type Delivery,
  type ActivityItem,
  type ActivityLine,
  type ActivitySource,
  type OutsidePart,
} from "./outside-activity";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import {
  isUnstoredLocalSend,
  type MessageSegment,
  type SubagentChildSegment,
  type SubagentSegment,
} from "@/stores/composer/chat-store";
import {
  hasNoOutsideFacts,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

type Loaded = Extract<ActivitySource, { kind: "hydrated" }>;
export interface ActivityTarget {
  readonly line: string;
  readonly conversation: string;
  readonly key: string;
}
export interface FoldedOutsideRows {
  readonly rows: readonly TranscriptListRow[];
  readonly pieces: ReadonlyMap<string, readonly Loaded[]>;
  readonly closedOver: ReadonlyMap<string, string>;
  readonly targets: ReadonlyMap<string, ActivityTarget>;

  readonly lines: ReadonlyMap<string, ActivityLine>;
}
interface Interval {
  id: string;
  day: number;
  parts: OutsidePart[];
  checkPostsAfter: number | null;
  complete: boolean;
}
interface Inputs {
  readonly checkingPosts?: TranscriptWindow["checkingPosts"];
  readonly focused?: boolean;
  readonly rows: readonly TranscriptListRow[];
  readonly turnEvents: OutsideTurnEvents;
  readonly skeleton: TranscriptWindow["skeleton"];
  readonly carried?: TranscriptWindow["skeleton"];
  readonly awaitingIndex?: boolean;
  readonly opened: ReadonlySet<string>;
}
type Disposition = "fold" | "end" | "quiet";
function textDisposition(
  segment: Extract<MessageSegment, { kind: "text" }>,
  only: boolean,
): Disposition {
  if (segment.connectorPost) return "fold";
  if (segment.externalReply?.status === "refused") return "end";
  if (isCourierPersonSend(segment))
    return only && segment.reading === "skippable" ? "fold" : "end";
  if (isRecoveryReply(segment)) return "end";
  return outsideBlockDisposition(
    {
      type: "text",
      browserSession: segment.browserSession,
      answersEvent: courierAnsweredEvent(segment),
    },
    only,
  );
}

function disposition(segment: MessageSegment, only: boolean): Disposition {
  if (isCourierLine(segment)) return "quiet";
  switch (segment.kind) {
    case "tool":
      return outsideBlockDisposition({ ...segment, type: "tool_call" }, only);
    case "text":
      return textDisposition(segment, only);
    case "approval":
    case "interview":
    case "error":
    case "provider_notice":
    case "plan":
    case "setup-card":
      return "end";
    case "file_change":
      if (segment.request) return "end";
      break;
    case "subagent":
      return childDisposition(segment.children, only);
  }
  return only ? "fold" : "quiet";
}

function childDisposition(
  children: readonly MessageSegment[],
  only: boolean,
): Disposition {
  let kind: Disposition = only ? "fold" : "quiet";
  for (const child of children) {
    const childKind = disposition(child, only);
    if (childKind === "end") return "end";
    if (childKind === "quiet") kind = "quiet";
  }
  return kind;
}

function piece(
  row: Loaded,
  segments: readonly MessageSegment[],
  index: number,
): Loaded {
  if (
    row.part === null &&
    !row.model.stopped &&
    !row.model.showCompletionFooter &&
    segments.length === row.model.segments.length &&
    segments[0] === row.model.segments[0]
  )
    return row;
  const key =
    index === 0
      ? row.key
      : JSON.stringify([row.key, segments[0]?.id ?? "stopped"]);
  return {
    ...row,
    key,
    activityPieceOf: row.key,
    part: null,
    model: {
      ...row.model,
      segments,
      stopped: null,
      showCompletionFooter: false,
    },
  };
}

type VisibleRow = {
  readonly kind: "end" | "quiet" | "gap";
  readonly row: TranscriptListRow;
};
type Action = OutsidePart | VisibleRow;
type ExternalCopy = { readonly target: string; readonly confirmed: boolean };

type Decision = (
  | VisibleRow
  | {
      readonly kind: "activity";
      readonly row: TranscriptListRow;
      readonly actions: readonly Action[];
      readonly proseFor?: string;
      readonly pieces?: readonly Loaded[];
    }
) & {
  readonly copies?: readonly ExternalCopy[];
  readonly personReplies?: readonly string[];
};

interface Walk {
  readonly checkingPosts?: TranscriptWindow["checkingPosts"];
  readonly index: Delivery;
  readonly pieces: Map<string, readonly Loaded[]>;
  readonly order: (TranscriptListRow | Interval)[];
  current: Interval | null;
  after: TranscriptListRow | null;
  day: number;
  uncertain: boolean;
  lastMixedGap: number;
}

// Across rows only the source identity survives splitting and hydration.
// Inside one row two controls can each start a different interval.
function lineAnchor(walk: Walk, part: OutsidePart): ActivityAnchor {
  if (walk.current) {
    const previous = walk.current.parts[walk.current.parts.length - 1];
    const key = activitySourceId(previous.row);
    // Nested calls can cross midnight more than once in display order.
    return key === activitySourceId(part.row)
      ? ["day", key, previous.post?.blockId ?? previous.row.key]
      : ["day", key];
  }
  if (!walk.after) return "";
  const key = activitySourceId(walk.after);
  if (key === activitySourceId(part.row)) return ["part", key, walk.after.key];
  // The first steer renames the existing assistant row after acceptance.
  return key.startsWith("assistant:") ? key.replace(/:part:0$/, "") : key;
}

function addPart(walk: Walk, part: OutsidePart): void {
  const day = courierLocalDay(part.at);
  if (!walk.current || day !== walk.day) {
    walk.current = {
      id: activityId(day, lineAnchor(walk, part)),
      day,
      parts: [],
      checkPostsAfter: null,
      complete: !walk.uncertain,
    };
    // The gap can extend this interval, but cannot cross the next day boundary.
    walk.uncertain = false;
    walk.day = day;
    walk.order.push(walk.current);
  }
  if (
    walk.current.checkPostsAfter === null &&
    part.arrival &&
    canHaveCheckingPost(part.arrival)
  )
    walk.current.checkPostsAfter = part.row.ordinal;
  walk.current.parts.push(part);
  if (part.arrival) {
    walk.index.arrivals.set(part.arrival.messageId, part);
    if (part.arrival.deliveryId)
      walk.index.arrivals.set(part.arrival.deliveryId, part);
  }
  const post = part.post;
  if (
    post?.answers !== undefined &&
    (post.status === "posted" || post.status === "checking")
  )
    walk.index[post.status].add(post.answers);
  if (part.stampedAnswer) walk.index.stampedAnswers.add(part.stampedAnswer);
}

function noteMixedGap(
  walk: Walk,
  entry: NonNullable<TranscriptWindow["skeleton"][number]>,
  ordinal: number,
): void {
  walk.lastMixedGap = Math.max(walk.lastMixedGap, ordinal);
  const scanned = walk.checkingPosts?.get(entry.rowId);
  if (scanned && scanned.bodyDigest === entry.bodyDigest) {
    for (const { target, kind } of scanned.posts) walk.index[kind].add(target);
  }
}

function applyAction(walk: Walk, action: Action): void {
  if (!("kind" in action)) return addPart(walk, action);
  if (action.kind !== "quiet") {
    if (action.kind === "gap") {
      if (walk.current) walk.current.complete = false;
      if (
        action.row.kind === "placeholder" &&
        action.row.entry?.outside?.kind === "mixed"
      )
        noteMixedGap(walk, action.row.entry, action.row.ordinal);
    }
    // Local sends can move on acknowledgement. They cut the line, but only
    // a stored boundary or the preceding line's last source can name its successor.
    walk.after =
      action.row.kind === "hydrated" && isUnstoredLocalSend(action.row.model)
        ? (walk.current?.parts.at(-1)?.row ?? walk.after)
        : action.row;
    walk.current = null;
    walk.uncertain = action.kind === "gap";
  }
  walk.order.push(action.row);
}

function isPerson(
  entry: NonNullable<TranscriptWindow["skeleton"][number]>,
): boolean {
  return entry.role === "user" && !entry.sentByAgent && !entry.personReaction;
}

function proseTarget(fact: OutsideRow | undefined): string | undefined {
  return fact?.kind === "work" && fact.proseOnly ? fact.target : undefined;
}

function cold(
  row: Extract<ActivitySource, { kind: "placeholder" }>,
  indexed: boolean,
): Decision {
  const entry = row.entry;
  const fact = entry?.outside;
  if (!fact && indexed && entry)
    return { row, kind: isPerson(entry) ? "end" : "quiet" };
  if (!fact || fact.kind === "mixed") return { row, kind: "gap" };
  if (fact.kind === "end") return { row, kind: "end" };
  const at = fact.at ?? entry.createdAt;
  const part: OutsidePart = {
    row,
    at,
    arrival: null,
    post: null,
    answers: undefined,
    send: null,
  };
  if (fact.kind === "arrival")
    return { row, kind: "activity", actions: [{ ...part, arrival: fact }] };
  if (!fact.posts?.length)
    return {
      row,
      kind: "activity",
      proseFor: proseTarget(fact),
      actions: [{ ...part, answers: fact.target }],
    };
  const actions = fact.posts.map((post, index) => ({
    ...part,
    row:
      index === 0
        ? row
        : {
            ...row,
            key: activityTargetKey(activitySourceId(row), post.blockId),
          },
    at: post.at,
    post,
    answers: post.answers,
  }));
  return { row, kind: "activity", actions };
}

function incoming(
  row: Loaded,
  fact: OutsideRow | undefined,
): OutsideArrival | null {
  const { externalMessage, id } = row.model;
  if (fact?.kind === "arrival") {
    // Older indexes only know the row id. The loaded body still knows the delivery.
    if (fact.deliveryId || !externalMessage || fact.messageId !== id)
      return fact;
    const deliveryId = retryDeliveryId(externalMessage, fact.messageId);
    return deliveryId ? { ...fact, deliveryId } : fact;
  }
  if (
    !externalMessage ||
    row.model.excludedOutside ||
    row.model.statusLabel !== null
  )
    return null;
  if (isFinishedOutside(row.model))
    return outsideArrival(externalMessage, id, "ended");
  const active =
    externalMessage.deliveryId !== undefined &&
    externalMessage.note === undefined;
  return outsideArrival(externalMessage, id, active ? "active" : "unknown");
}

interface Slice {
  readonly outsideOnly: boolean;
  readonly target?: string;
}

function originFact(input: Inputs, origin: string): OutsideRow | undefined {
  const ordinal = skeletonOrdinalByRowId(input.skeleton).get(origin);
  return ordinal === undefined ? undefined : input.skeleton[ordinal]?.outside;
}

function inputsAt(
  input: Inputs,
  row: Loaded,
  segment: MessageSegment,
  fact: OutsideRow | undefined,
): Slice {
  const { id, outsideInputs } = row.model;
  const origin = outsideInputs?.origins?.get(segment.id) ?? id;
  if (origin !== id) {
    fact = originFact(input, origin);
  }
  if (fact?.kind === "work" || fact?.kind === "mixed") return fact;
  const events = input.turnEvents.get(origin) ?? NO_EVENTS;
  if (events.length === 1) return { outsideOnly: true, target: events[0] };
  return outsideInputs?.byRow.get(origin) ?? { outsideOnly: events.length > 0 };
}

interface SegmentPart {
  readonly segment: MessageSegment;
  readonly stamped: string | null;
  readonly kind: Disposition;
  readonly post: OutsidePart["post"];
  readonly answers: string | undefined;
  readonly at: number;
}

// A compact index supplies the first post directly. A mixed or unindexed
// row may be split into several list parts, all sharing one source model.
function firstPost(
  row: Loaded,
  fact: OutsideRow | undefined,
  input: Inputs,
  parts: readonly SegmentPart[],
): OutsidePart["post"] {
  if (fact?.kind === "work") return fact.posts?.[0] ?? null;
  if (!row.part) return parts.find((part) => part.post)?.post ?? null;
  const first = row.model.segments.find(
    (segment) =>
      (segment.kind === "text" || segment.kind === "tool") &&
      segment.connectorPost,
  );
  if (!first) return null;
  const target =
    courierAnsweredEvent(first) ?? inputsAt(input, row, first, fact).target;
  return postAt(first, fact, courierRowTime(row.model), target);
}

function segmentAction(
  row: Loaded,
  part: SegmentPart,
  originalKey: string,
  placementPost: OutsidePart["post"],
): Action {
  const { kind, segment, answers, at, post } = part;
  if (kind !== "fold") return { kind, row };
  const sent = courierReplyTime(segment, row.model);
  const stampedAnswer =
    !post &&
    placementPost &&
    part.stamped !== placementPost.answers &&
    part.stamped;
  return {
    row,
    at,
    answers,
    post,
    ...(!post && placementPost ? { placementPost } : {}),
    ...(stampedAnswer ? { stampedAnswer } : {}),
    arrival: null,
    send:
      sent === null
        ? null
        : { blockId: segment.id, at: sent, rowKey: originalKey },
  };
}

function postAt(
  segment: MessageSegment,
  fact: OutsideRow | undefined,
  at: number,
  answers: string | undefined,
): OutsidePart["post"] {
  if (segment.kind !== "text" && segment.kind !== "tool") return null;
  if (!segment.connectorPost) return null;
  if (fact?.kind === "work" || fact?.kind === "mixed") {
    const post = fact.posts?.find((p) => p.blockId === segment.id);
    if (post) return post;
  }
  return outsidePost(segment.connectorPost, segment.id, at, answers);
}

function delivery(segment: SubagentChildSegment): boolean {
  if (segment.kind === "tool" && segment.agentMessageSend) return true;
  return (
    (segment.kind === "tool" || segment.kind === "text") &&
    Boolean(segment.connectorPost || segment.externalReply)
  );
}

// A helper can own calls made after a steer. Give each delivery its own
// position and original input facts, leaving unrelated work in the card.
function helperParts(card: SubagentSegment): readonly SubagentChildSegment[] {
  const kept: SubagentChildSegment[] = [];
  const calls: SubagentChildSegment[] = [];
  let position: number | null = null;
  for (const child of card.children) {
    const nested = child.kind === "subagent" ? helperParts(child) : [child];
    for (const item of nested) {
      if (delivery(item)) calls.push(item);
      else {
        position ??= calls.length;
        kept.push(item);
      }
    }
  }
  if (!calls.length) return [card];
  calls.splice(position ?? 0, 0, { ...card, children: kept });
  return calls;
}

function activitySegments(
  segments: readonly MessageSegment[],
): readonly MessageSegment[] {
  if (!segments.some((segment) => segment.kind === "subagent")) return segments;
  return segments.flatMap<MessageSegment>((segment) =>
    segment.kind === "subagent" ? helperParts(segment) : [segment],
  );
}

function assistant(
  row: Loaded,
  fact: OutsideRow | undefined,
  input: Inputs,
): Decision {
  let copies: ExternalCopy[] | undefined;
  let personReplies: string[] | undefined;
  const model = row.model;
  const segments = assistantTurnPartSegments(model.segments, row.part);
  // Every list part starts a fresh walk. A continuation without a clock
  // inherits the indexed time, even if the turn started the previous day.
  let at =
    (fact?.kind === "work" ? fact.at : undefined) ?? courierRowTime(model);
  const parts = activitySegments(segments).map((segment) => {
    const { outsideOnly, target } = inputsAt(input, row, segment, fact);
    const stamped = courierAnsweredEvent(segment);
    if (stamped && isCourierPersonSend(segment))
      (personReplies ??= []).push(stamped);
    const answers = stamped ?? target;
    if (
      answers &&
      (segment.kind === "text" || segment.kind === "tool") &&
      segment.externalReply !== undefined
    )
      (copies ??= []).push({
        target: answers,
        confirmed: segment.externalReply.status === "posted",
      });
    at = outsidePartTime(courierItemTime(segment, at), segment);
    const post = postAt(segment, fact, at, answers);
    return {
      segment,
      stamped,
      at: post?.at ?? at,
      answers: post ? post.answers : answers,
      post,
      kind: disposition(segment, outsideOnly),
    };
  });
  if (fact?.kind === "end") return { row, kind: "end", copies, personReplies };
  if (!parts.some((p) => p.kind === "fold")) {
    const end =
      parts.some((p) => p.kind === "end") ||
      model.stopped ||
      model.manualRungAnchorId;
    return { row, kind: end ? "end" : "quiet", copies, personReplies };
  }
  const placementPost = firstPost(row, fact, input, parts);
  const pieces: Loaded[] = [];
  const actions: Action[] = [];
  for (const [i, part] of parts.entries()) {
    const item = piece(row, [part.segment], i);
    pieces.push(item);
    actions.push(segmentAction(item, part, row.key, placementPost));
  }
  if (model.stopped && (!row.part || row.part.index === row.part.count - 1)) {
    const stop = {
      ...row,
      key: JSON.stringify([row.key, "stopped"]),
      activityPieceOf: row.key,
      part: null,
      model: { ...model, segments: [] },
    };
    pieces.push(stop);
    actions.push({ kind: "end", row: stop });
  }
  return {
    row,
    kind: "activity",
    pieces,
    actions,
    copies,
    personReplies,
    proseFor: proseTarget(fact),
  };
}

function factFor(row: Loaded, input: Inputs): OutsideRow | undefined {
  const entry = row.ordinal === null ? undefined : input.skeleton[row.ordinal];
  if (entry?.rowId === row.model.id || entry?.rowId === row.key)
    return entry.outside;
  if (!input.carried?.length) return entry?.outside;
  const at = skeletonOrdinalByRowId(input.carried).get(row.model.id);
  return at === undefined ? undefined : input.carried[at]?.outside;
}

function classifyRow(
  row: TranscriptListRow,
  input: Inputs,
  indexed: boolean,
): Decision {
  if (row.kind === "fold") return { row, kind: "end" };
  if (row.kind === "placeholder") return cold(row, indexed);
  const fact = factFor(row, input);
  if (row.model.role === "assistant") return assistant(row, fact, input);
  if (fact?.kind === "end") return { row, kind: "end" };
  if (row.model.agentSenderInfo || courierExchangeOf(row.model))
    return { row, kind: "quiet" };
  const arrival = incoming(row, fact);
  if (!arrival) return { row, kind: "end" };
  return {
    row,
    kind: "activity",
    actions: [
      {
        row,
        at: arrival.at ?? courierRowTime(row.model),
        arrival,
        post: null,
        answers: undefined,
        send: null,
      },
    ],
  };
}

function marker(key: string, at: number, activity: ActivityItem): Loaded {
  return {
    kind: "hydrated",
    key,
    ordinal: null,
    part: null,
    activity,
    model: {
      id: key,
      role: "assistant",
      content: "",
      segments: [],
      structuredContent: null,
      attachments: [],
      settings: null,
      createdAt: at,
      completedAt: null,
      stopped: null,
      persistentMessageId: null,
      senderLabel: null,
      assistantMeta: null,
      statusLabel: null,
      agentSenderInfo: null,
      agentMessage: null,
      runState: null,
      sessionAnchor: null,
      steerBadge: null,
    },
  };
}

interface Output {
  rows: TranscriptListRow[];
  targets: Map<string, ActivityTarget>;
  closedOver: Map<string, string>;
}

function linkPart(
  output: Output,
  part: OutsidePart,
  target: ActivityTarget,
  visible: boolean,
): void {
  const { targets, closedOver } = output;
  const row = part.row;
  const partKey = activityPartTargetKey(part);
  if (!visible || row.kind === "placeholder") {
    closedOver.set(row.key, target.line);
    if (part.send) closedOver.set(partKey, target.line);
  }
  if (!targets.has(row.key)) targets.set(row.key, target);
  targets.set(partKey, target);
  if (part.post) targets.set(part.post.blockId, target);
  if (part.arrival) {
    targets.set(part.arrival.messageId, target);
    const delivery =
      part.arrival.deliveryId ??
      (row.kind === "hydrated"
        ? row.model.externalMessage?.deliveryId
        : undefined);
    if (delivery && !targets.has(delivery)) targets.set(delivery, target);
  }
  if (row.kind === "hydrated") {
    if (!targets.has(row.model.id)) targets.set(row.model.id, target);
    for (const segment of assistantTurnPartSegments(
      row.model.segments,
      row.part,
    ))
      targets.set(segment.id, target);
  }
}

function materialize(
  line: ActivityLine,
  opened: ReadonlySet<string>,
  output: Output,
  parts: readonly OutsidePart[],
): void {
  const { rows } = output;
  const open = opened.has(line.id);
  const expanded = new Set<string>();
  for (const group of line.conversations) {
    const conversation = conversationId(line.id, group.id);
    const visible = open && opened.has(conversation);
    if (visible) expanded.add(group.id);
    for (const part of group.parts)
      linkPart(
        output,
        part,
        { line: line.id, conversation, key: part.row.key },
        visible,
      );
  }
  const sends = parts.flatMap((part) =>
    part.send && output.closedOver.has(activityPartTargetKey(part))
      ? [part.send]
      : [],
  );
  const at = line.conversations[0].at;
  rows.push(
    marker(line.id, at, {
      line,
      open,
      content: { kind: "head", sends },
      demand: [],
    }),
  );
  if (!open) return;
  drawPreview(line, expanded, rows);
}

/** Opening a saved line changes only its presentation, never its membership. */
export function heldLineRows(
  line: ActivityLine,
  opened: ReadonlySet<string>,
): readonly TranscriptListRow[] {
  const output = newOutput();
  materialize(
    line,
    opened,
    output,
    line.conversations.flatMap((group) => group.parts),
  );
  return output.rows;
}

function drawPreview(
  line: ActivityLine,
  expanded: ReadonlySet<string>,
  rows: TranscriptListRow[],
): void {
  const cards = previewConversations(line);
  const previews = cards.flatMap((card) => card.rows);
  const more = previews.length < line.conversations.length;
  const demand = new Set<number>();
  const hold = (part: OutsidePart | null) => {
    if (part && part.row.ordinal !== null) demand.add(part.row.ordinal);
  };
  for (const preview of previews) {
    hold(preview.latest);
    hold(preview.failure);
    if (preview.failure?.recipient) hold(preview.failure.recipient);
  }
  // Open threads are independent of the preview limit, including jump targets.
  const threads: ActivitySource[] = [];
  for (const group of line.conversations) {
    if (!expanded.has(group.id)) continue;
    for (const part of group.parts) {
      hold(part);
      // Keep the indexed position and key so scrolling into a gap requests
      // its body even when the preview has left the viewport.
      if (part.row.kind === "placeholder") {
        threads.push(part.row);
        continue;
      }
      threads.push({
        ...part.row,
        activity: {
          line,
          open: true,
          content: { kind: "thread", group },
          demand: [],
        },
      });
    }
  }
  rows.push(
    marker(line.id + ":cards", line.conversations[0].at, {
      line,
      open: true,
      content: { kind: "preview", cards, expanded, more },
      demand: [...demand],
    }),
    ...threads,
  );
}

// Match unpostedOutsideTexts even when the delivery and the original
// prose are on opposite sides of the loaded window.
function supersededDrafts(decisions: readonly Decision[]): ReadonlySet<string> {
  const answers = new Set<string>();
  const requests = new Set<string>();
  for (const decision of decisions) {
    if (decision.copies)
      for (const copy of decision.copies) answers.add(copy.target);
    if (decision.kind !== "activity") continue;
    for (const action of decision.actions) {
      if ("kind" in action) continue;
      if (action.post?.answers) answers.add(action.post.answers);
      if (action.arrival?.category === "request")
        requests.add(action.arrival.messageId);
    }
  }
  if (requests.size) {
    for (const { personReplies } of decisions) {
      if (!personReplies) continue;
      for (const target of personReplies)
        if (requests.has(target)) answers.add(target);
    }
  }
  return answers;
}

// A stopped steer comes back with a fresh message id but keeps the same
// delivery. Its first arrival used the delivery id as its message id, which
// the transcript index still has even when the body is outside the window.
function waitingServiceDeliveries(decisions: readonly Decision[]) {
  const ids = new Set<string>();
  for (const { row } of decisions) {
    if (row.kind !== "hydrated" || row.model.persistentMessageId !== null)
      continue;
    const delivery = row.model.externalMessage?.deliveryId;
    if (delivery) ids.add(delivery);
  }
  return ids;
}

function groupRows(input: Inputs, decisions: readonly Decision[]): Walk {
  const walk: Walk = {
    checkingPosts: input.checkingPosts,
    pieces: new Map(),
    index: deliveries(),
    order: [],
    current: null,
    after: null,
    day: 0,
    uncertain: false,
    lastMixedGap: -1,
  };
  function superseded(
    decision: Extract<Decision, { kind: "activity" }>,
  ): boolean {
    if (!input.focused) return false;
    if (decision.row.kind === "placeholder") {
      const arrival = decision.row.entry?.outside;
      if (arrival?.kind === "arrival") {
        waiting ??= waitingServiceDeliveries(decisions);
        return waiting.has(arrival.deliveryId ?? arrival.messageId);
      }
    }
    if (!decision.proseFor) return false;
    drafts ??= supersededDrafts(decisions);
    return drafts.has(decision.proseFor);
  }
  let drafts: ReadonlySet<string> | undefined;
  let waiting: ReadonlySet<string> | undefined;
  for (const decision of decisions) {
    decision.copies?.forEach((copy) => {
      if (copy.confirmed) walk.index.posted.add(copy.target);
    });
    if (decision.kind === "activity") {
      if (superseded(decision)) continue;
      if (decision.pieces) walk.pieces.set(decision.row.key, decision.pieces);
      for (const action of decision.actions) applyAction(walk, action);
    } else applyAction(walk, decision);
  }
  if (input.awaitingIndex && !input.carried?.length) {
    for (const item of walk.order) if (!("kind" in item)) item.complete = false;
  }
  return walk;
}

interface CachedInterval {
  readonly interval: Interval;
  readonly line: ActivityLine;
  readonly output: Output;
  readonly opened: readonly string[];
}

function sameDelivery(
  arrival: OutsideArrival,
  before: Delivery,
  now: Delivery,
): boolean {
  return (
    hasReplyFor(before.posted, arrival) === hasReplyFor(now.posted, arrival) &&
    hasReplyFor(before.confirmedInGaps, arrival) ===
      hasReplyFor(now.confirmedInGaps, arrival) &&
    hasReplyFor(before.checking, arrival) === hasReplyFor(now.checking, arrival)
  );
}

function sameAnswerTarget(
  part: OutsidePart,
  before: Delivery,
  now: Delivery,
): boolean {
  if (part.answers === undefined) return true;
  const prior = before.arrivals.get(part.answers);
  const current = now.arrivals.get(part.answers);
  if (!shallow(prior?.arrival, current?.arrival)) return false;
  // The writer comes from the message body, even if its index entry stayed put.
  if (part.post?.status === "failed" && prior && current)
    return isTranscriptListRowUnchanged(prior.row, current.row);
  return true;
}

function samePart(
  a: OutsidePart,
  b: OutsidePart,
  before: Delivery,
  now: Delivery,
): boolean {
  if (
    a.row.key !== b.row.key ||
    a.at !== b.at ||
    a.answers !== b.answers ||
    !isTranscriptListRowUnchanged(a.row, b.row)
  )
    return false;
  if (!shallow(a.post, b.post) || !shallow(a.arrival, b.arrival)) return false;
  if (a.arrival && !sameDelivery(a.arrival, before, now)) return false;
  return sameAnswerTarget(a, before, now);
}

function reuseInterval(
  item: Interval,
  previous: CachedInterval | undefined,
  before: Delivery,
  now: Delivery,
): boolean {
  if (
    !previous ||
    previous.interval.complete !== item.complete ||
    previous.interval.checkPostsAfter !== item.checkPostsAfter ||
    previous.interval.parts.length !== item.parts.length
  )
    return false;
  return item.parts.every((p, i) =>
    samePart(previous.interval.parts[i], p, before, now),
  );
}

function newOutput(): Output {
  return { rows: [], targets: new Map(), closedOver: new Map() };
}

function appendInterval(output: Output, drawn: Output): void {
  for (const row of drawn.rows) output.rows.push(row);
  for (const [id, target] of drawn.targets)
    if (!output.targets.has(id)) output.targets.set(id, target);
  for (const [key, id] of drawn.closedOver) output.closedOver.set(key, id);
}

interface Revision {
  readonly input: Inputs;
  readonly indexed: boolean;
  readonly decisions: Decision[];
}

interface Projection extends Revision {
  readonly index: Delivery;
  readonly positions: ReadonlyMap<string, number>;
  readonly intervals: ReadonlyMap<string, CachedInterval>;
  readonly result: FoldedOutsideRows;
}

function sameIndex(a: Inputs, b: Inputs): boolean {
  return (
    a.carried === b.carried &&
    (a.skeleton === b.skeleton ||
      (a.skeleton.length === 0 && b.skeleton.length === 0))
  );
}

type IndexEvidence = "absent" | "ends" | "activity";

function indexEvidence(input: Inputs): IndexEvidence {
  let evidence: IndexEvidence = "absent";
  for (const entries of [input.skeleton, input.carried]) {
    if (!entries || hasNoOutsideFacts(entries)) continue;
    for (const entry of entries) {
      if (!entry?.outside) continue;
      if (entry.outside.kind !== "end") return "activity";
      evidence = "ends";
    }
  }
  return evidence;
}

function outsideStamp(segment: MessageSegment): boolean {
  if (segment.kind === "subagent") return segment.children.some(outsideStamp);
  if (segment.kind !== "tool" && segment.kind !== "text") return false;
  return (
    Boolean(segment.connectorPost) || courierAnsweredEvent(segment) !== null
  );
}

// Unindexed chats can start with a post, even without a visible arrival.
// The immutable segment array belongs to the message, not its list wrapper.
const ordinarySegments = new WeakSet<readonly MessageSegment[]>();

function mayFold(row: TranscriptListRow): boolean {
  if (row.kind === "placeholder") {
    const outside = row.entry?.outside;
    return outside !== undefined && outside.kind !== "end";
  }
  if (row.kind !== "hydrated") return false;
  const { model } = row;
  if (model.role !== "assistant") return model.externalMessage !== undefined;
  if (model.outsideInputs?.byRow.size) return true;
  if (ordinarySegments.has(model.segments)) return false;
  if (model.segments.some(outsideStamp)) return true;
  ordinarySegments.add(model.segments);
  return false;
}

function sameEvidenceSources(a: Inputs, b: Inputs): boolean {
  return a.turnEvents === b.turnEvents && sameIndex(a, b);
}

function sameEvidence(row: Loaded, input: Inputs, before: Inputs): boolean {
  const changedIndex = !sameIndex(before, input);
  const changedEvents = before.turnEvents !== input.turnEvents;
  const { id, outsideInputs } = row.model;
  if (changedIndex && factFor(row, input) !== factFor(row, before))
    return false;
  if (
    changedEvents &&
    !shallow(before.turnEvents.get(id), input.turnEvents.get(id))
  )
    return false;
  if (!outsideInputs?.origins) return true;
  for (const origin of outsideInputs.origins.values()) {
    if (
      changedEvents &&
      !shallow(before.turnEvents.get(origin), input.turnEvents.get(origin))
    )
      return false;
    if (
      changedIndex &&
      originFact(input, origin) !== originFact(before, origin)
    )
      return false;
  }
  return true;
}

// The index echoes a served suffix one page at a time. Until the last
// page, keep identical arrivals as display-only sources. The final index
// must publish its authoritative rows for the follow proof.
function confirmsCarriedArrival(
  row: TranscriptListRow,
  old: TranscriptListRow,
  input: Inputs,
): boolean {
  return (
    !!input.carried?.length &&
    row.kind === "placeholder" &&
    old.kind === "placeholder" &&
    old.provenance === "carried" &&
    row.provenance === "index" &&
    row.ordinal === old.ordinal &&
    row.key === old.key &&
    row.entry?.outside?.kind === "arrival" &&
    row.entry === old.entry &&
    row.unavailable === old.unavailable
  );
}

function reusableRow(
  row: TranscriptListRow,
  old: TranscriptListRow,
  next: Revision,
  prior: Projection,
): boolean {
  if (!isTranscriptListRowUnchanged(row, old))
    return confirmsCarriedArrival(row, old, next.input);
  if (sameEvidenceSources(next.input, prior.input)) return true;
  if (row.kind === "placeholder") return prior.indexed === next.indexed;
  return row.kind === "fold" || sameEvidence(row, next.input, prior.input);
}

function visibleRows(
  prior: Projection,
  changes: readonly TranscriptListRow[],
): FoldedOutsideRows {
  const { result, positions } = prior;
  if (!changes.length) return result;
  const rows = result.rows.slice();
  for (const row of changes) {
    const index = positions.get(row.key);
    if (index === undefined)
      throw new Error("Visible row missing from activity projection");
    rows[index] = row;
  }
  return { ...result, rows };
}

function patchable(old: Decision, next: Decision): boolean {
  return (
    old.kind !== "activity" &&
    old.kind === next.kind &&
    !old.personReplies &&
    !next.personReplies &&
    !old.copies &&
    !next.copies
  );
}

function sameLayout(input: Inputs, before: Inputs): boolean {
  return (
    input.checkingPosts === before.checkingPosts &&
    input.focused === before.focused &&
    input.rows.length === before.rows.length &&
    input.awaitingIndex === before.awaitingIndex &&
    Boolean(input.carried?.length) === Boolean(before.carried?.length) &&
    shallow(input.opened, before.opened)
  );
}

// The decisions belong to this reader, never to the published result.
// A stream flush can replace every row wrapper but change only one model.
function revise(next: Revision, prior: Projection): TranscriptListRow[] | null {
  const { input, indexed, decisions } = next;
  let changes: TranscriptListRow[] | null = sameLayout(input, prior.input)
    ? []
    : null;
  const sameFacts = sameEvidenceSources(input, prior.input);
  if (sameFacts && input.rows === prior.input.rows) return changes;
  let moved: Map<string, Decision> | undefined;
  for (let i = 0; i < input.rows.length; i++) {
    const row = input.rows[i];
    if (!moved && i < decisions.length && decisions[i].row.key !== row.key) {
      moved = new Map(decisions.slice(i).map((plan) => [plan.row.key, plan]));
      changes = null;
    }
    const old = moved ? moved.get(row.key) : decisions[i];
    if (old && reusableRow(row, old.row, next, prior)) {
      if (moved) decisions[i] = old;
      continue;
    }
    const decision = classifyRow(row, input, indexed);
    decisions[i] = decision;
    if (!old || !patchable(old, decision)) changes = null;
    else changes?.push(row);
  }
  decisions.length = input.rows.length;
  return changes;
}

function project(
  input: Inputs,
  prior: Projection | null,
  indexed: boolean,
): Projection {
  const decisions =
    prior?.decisions ??
    input.rows.map((row) => classifyRow(row, input, indexed));
  const next = { input, indexed, decisions };
  if (prior) {
    const changes = revise(next, prior);
    if (changes)
      return { ...prior, ...next, result: visibleRows(prior, changes) };
  }
  return assemble(next, prior);
}

function assemble(next: Revision, prior: Projection | null): Projection {
  const { input, decisions } = next;
  const positions = new Map<string, number>();
  const output = newOutput();
  const lines = new Map<string, ActivityLine>();
  const intervals = new Map<string, CachedInterval>();
  if (!decisions.some((row) => row.kind === "activity")) {
    return {
      ...next,
      positions,
      intervals,
      index: deliveries(),
      result: { ...output, rows: input.rows, pieces: new Map(), lines },
    };
  }
  const walk = groupRows(input, decisions);
  groupPostedAnswers(walk.order, walk.index);
  for (const item of walk.order) {
    if ("kind" in item) {
      positions.set(item.key, output.rows.length);
      output.rows.push(item);
      continue;
    }
    if (!item.parts.length) continue;
    if (
      item.checkPostsAfter !== null &&
      item.checkPostsAfter >= walk.lastMixedGap
    )
      item.checkPostsAfter = null;
    const previous = prior?.intervals.get(item.id);
    const reusable =
      previous &&
      prior &&
      reuseInterval(item, previous, prior.index, walk.index);
    const line = reusable ? previous.line : activityLine(item, walk.index);
    const opened = [...input.opened].filter(
      (key) => key === item.id || key.startsWith(item.id + ":"),
    );
    let drawn = previous?.output;
    if (!drawn || !reusable || !shallow(opened, previous.opened)) {
      drawn = newOutput();
      materialize(line, input.opened, drawn, item.parts);
    }
    intervals.set(item.id, { interval: item, line, output: drawn, opened });
    lines.set(item.id, line);
    appendInterval(output, drawn);
  }
  return {
    ...next,
    positions,
    index: walk.index,
    intervals,
    result: { ...output, pieces: walk.pieces, lines },
  };
}

export function foldOutsideActivity(input: Inputs): FoldedOutsideRows {
  return createActivityProjection()(input);
}

/** One previous projection per reader. Nothing in the cache owns session lifetime. */
export function createActivityProjection(): (
  input: Inputs,
) => FoldedOutsideRows {
  let previous: Projection | null = null;
  let last: Inputs | null = null;
  let evidence: IndexEvidence = "absent";
  return (input) => {
    if (!last || !sameIndex(input, last)) evidence = indexEvidence(input);
    last = input;
    if (
      !previous &&
      evidence !== "activity" &&
      !input.turnEvents.size &&
      !input.rows.some(mayFold)
    )
      return {
        rows: input.rows,
        targets: new Map(),
        closedOver: new Map(),
        lines: new Map(),
        pieces: new Map(),
      };
    const next = project(input, previous, evidence !== "absent");
    previous = next.result.lines.size ? next : null;
    return next.result;
  };
}
