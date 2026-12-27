import {
  outsideArrival,
  outsidePost,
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
import { activityId, conversationId } from "./outside-fold-open";
import {
  activityLine,
  conversationDemand,
  deliveries,
  previewConversations,
  recordDelivery,
  type Delivery,
  type ActivityItem,
  type ActivityLine,
  type ActivitySource,
  type OutsidePart,
} from "./outside-activity";
import { assistantTurnPartSegments } from "@/stores/chats/assistant-turn-parts";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { MessageSegment } from "@/stores/composer/chat-store";
import {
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
  complete: boolean;
}
interface Inputs {
  readonly rows: readonly TranscriptListRow[];
  readonly turnEvents: OutsideTurnEvents;
  readonly skeleton: TranscriptWindow["skeleton"];
  readonly opened: ReadonlySet<string>;
}
type Disposition = "fold" | "end" | "quiet";
function disposition(segment: MessageSegment, only: boolean): Disposition {
  if (isCourierLine(segment)) return "quiet";
  switch (segment.kind) {
    case "tool":
      if (segment.feedbackDraft) return "end";
      return outsideBlockDisposition({ ...segment, type: "tool_call" }, only);
    case "text":
      if (segment.connectorPost) return "fold";
      if (segment.externalReply?.status === "refused") return "end";
      if (isCourierPersonSend(segment))
        return only && segment.reading === "skippable" ? "fold" : "end";
      if (isRecoveryReply(segment)) return "end";
      return outsideBlockDisposition(
        { type: "text", answersEvent: courierAnsweredEvent(segment) },
        only,
      );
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
      if (segment.children.some((child) => disposition(child, only) !== "fold"))
        return "quiet";
      break;
  }
  return only ? "fold" : "quiet";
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
    segments.length === row.model.segments.length
  )
    return row;
  const key =
    index === 0
      ? row.key
      : JSON.stringify([row.key, segments[0]?.id ?? "stopped"]);
  return {
    ...row,
    key,
    part: null,
    model: {
      ...row.model,
      segments,
      stopped: null,
      showCompletionFooter: false,
    },
  };
}

interface Walk {
  readonly indexed: boolean;
  readonly index: Delivery;
  readonly pieces: Map<string, Loaded[]>;
  readonly order: (TranscriptListRow | Interval)[];
  current: Interval | null;
  after: string;
  day: number;
  uncertain: boolean;
}

function addPart(walk: Walk, part: OutsidePart): void {
  const day = courierLocalDay(part.at);
  if (!walk.current || day !== walk.day) {
    if (walk.current)
      walk.after = walk.current.parts[walk.current.parts.length - 1].row.key;
    walk.current = {
      id: activityId(day, walk.after),
      day,
      parts: [],
      complete: !walk.uncertain,
    };
    walk.day = day;
    walk.order.push(walk.current);
  }
  walk.current.parts.push(part);
  if (part.arrival)
    walk.index.arrivals.set(part.arrival.messageId, part.arrival);
  if (part.post) recordDelivery(walk.index, part.post);
}

function boundary(walk: Walk, row: TranscriptListRow): void {
  walk.current = null;
  walk.after = row.key;
  walk.uncertain = false;
  walk.order.push(row);
}

function cold(
  walk: Walk,
  row: Extract<ActivitySource, { kind: "placeholder" }>,
  fact: OutsideRow | undefined,
): void {
  const entry = row.entry;
  if (!fact && walk.indexed && entry) {
    if (entry.role === "user" && !entry.sentByAgent && !entry.personReaction)
      return boundary(walk, row);
    walk.order.push(row);
    return;
  }
  if (!fact || fact.kind === "mixed") {
    if (walk.current) walk.current.complete = false;
    boundary(walk, row);
    walk.uncertain = true;
    return;
  }
  if (fact.kind === "end") return boundary(walk, row);
  const at = fact.at ?? row.entry?.createdAt ?? 0;
  if (fact.kind === "arrival") {
    addPart(walk, {
      row,
      at,
      arrival: fact,
      post: null,
      answers: undefined,
      send: null,
    });
    return;
  }
  if (fact.posts?.length) {
    for (const post of fact.posts)
      addPart(walk, {
        row,
        at: post.at,
        arrival: null,
        post,
        answers: post.answers,
        send: null,
      });
  } else
    addPart(walk, {
      row,
      at,
      arrival: null,
      post: null,
      answers: fact.target,
      send: null,
    });
}

function incoming(
  row: Loaded,
  fact: OutsideRow | undefined,
): OutsideArrival | null {
  const { externalMessage, id } = row.model;
  if (fact?.kind === "arrival") return fact;
  if (!externalMessage) return null;
  if (isFinishedOutside(row.model))
    return outsideArrival(externalMessage, id, "ended");
  const active =
    externalMessage.deliveryId !== undefined &&
    externalMessage.note === undefined;
  return outsideArrival(externalMessage, id, active ? "active" : "unknown");
}

function segmentAt(segment: MessageSegment, at: number): number {
  if (segment.kind === "tool") return segment.startedAt;
  if (segment.kind === "text" && segment.sentAt !== undefined)
    return segment.sentAt;
  return courierItemTime(segment, at);
}

interface Slice {
  readonly outsideOnly: boolean;
  readonly target?: string;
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
    const ordinal = skeletonOrdinalByRowId(input.skeleton).get(origin);
    fact = ordinal === undefined ? undefined : input.skeleton[ordinal]?.outside;
  }
  if (fact?.kind === "work" || fact?.kind === "mixed") return fact;
  const events = input.turnEvents.get(origin) ?? NO_EVENTS;
  if (events.length === 1) return { outsideOnly: true, target: events[0] };
  return outsideInputs?.byRow.get(origin) ?? { outsideOnly: events.length > 0 };
}

interface SegmentPart {
  readonly segment: MessageSegment;
  readonly kind: Disposition;
  readonly answers: string | undefined;
  readonly at: number;
}

function drawPart(
  walk: Walk,
  row: Loaded,
  part: SegmentPart,
  originalKey: string,
): void {
  const { kind, segment, answers, at } = part;
  if (kind === "end") return boundary(walk, row);
  if (kind === "quiet") {
    walk.order.push(row);
    return;
  }
  const stamp =
    segment.kind === "text" || segment.kind === "tool"
      ? segment.connectorPost
      : undefined;
  const post = stamp ? outsidePost(stamp, segment.id, at, answers) : null;
  const sent = courierReplyTime(segment, row.model);
  addPart(walk, {
    row,
    at,
    answers,
    post,
    arrival: null,
    send:
      sent === null
        ? null
        : { blockId: segment.id, at: sent, rowKey: originalKey },
  });
}

function assistant(
  walk: Walk,
  row: Loaded,
  fact: OutsideRow | undefined,
  input: Inputs,
): void {
  const model = row.model;
  const segments = assistantTurnPartSegments(model.segments, row.part);
  let at = courierRowTime(model);
  const parts = segments.map((segment) => {
    const { outsideOnly, target } = inputsAt(input, row, segment, fact);
    const answers = courierAnsweredEvent(segment) ?? target;
    if (
      answers &&
      (segment.kind === "text" || segment.kind === "tool") &&
      segment.externalReply?.status === "posted"
    )
      walk.index.posted.add(answers);
    at = segmentAt(segment, at);
    return { segment, at, answers, kind: disposition(segment, outsideOnly) };
  });
  if (fact?.kind === "end") return boundary(walk, row);
  if (!parts.some((p) => p.kind === "fold")) {
    if (
      parts.some((p) => p.kind === "end") ||
      model.stopped ||
      model.manualRungAnchorId
    )
      boundary(walk, row);
    else walk.order.push(row);
    return;
  }
  const pieces: Loaded[] = [];
  walk.pieces.set(row.key, pieces);
  for (const [i, part] of parts.entries()) {
    const item = piece(row, [part.segment], i);
    pieces.push(item);
    drawPart(walk, item, part, row.key);
  }
  if (model.stopped && (!row.part || row.part.index === row.part.count - 1)) {
    const stop = {
      ...row,
      key: JSON.stringify([row.key, "stopped"]),
      part: null,
      model: { ...model, segments: [] },
    };
    pieces.push(stop);
    boundary(walk, stop);
  }
}

function visit(walk: Walk, row: TranscriptListRow, input: Inputs): void {
  if (row.kind === "fold") return boundary(walk, row);
  if (row.kind === "placeholder") return cold(walk, row, row.entry?.outside);
  const fact =
    row.ordinal === null ? undefined : input.skeleton[row.ordinal]?.outside;
  if (row.model.role === "assistant") return assistant(walk, row, fact, input);
  if (fact?.kind === "end") return boundary(walk, row);
  if (row.model.agentSenderInfo || courierExchangeOf(row.model)) {
    walk.order.push(row);
    return;
  }
  const arrival = incoming(row, fact);
  if (!arrival) return boundary(walk, row);
  addPart(walk, {
    row,
    at: arrival.at ?? courierRowTime(row.model),
    arrival,
    post: null,
    answers: undefined,
    send: null,
  });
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
  if (!visible) {
    closedOver.set(row.key, target.line);
    if (part.send) closedOver.set(part.send.blockId, target.line);
  }
  if (!targets.has(row.key)) targets.set(row.key, target);
  if (part.post) targets.set(part.post.blockId, target);
  if (part.arrival) targets.set(part.arrival.messageId, target);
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
    part.send && output.closedOver.has(part.send.blockId) ? [part.send] : [],
  );
  const at = line.conversations[0].at;
  rows.push(
    marker(line.id, at, {
      line,
      open,
      content: { kind: "head", sends },
      first: true,
      last: !open,
      demand: [],
    }),
  );
  if (!open) return;
  drawPreview(line, expanded, rows);
}

function drawPreview(
  line: ActivityLine,
  expanded: ReadonlySet<string>,
  rows: TranscriptListRow[],
): void {
  const open = true;
  const at = line.conversations[0].at;
  const preview = previewConversations(line, expanded);
  const all = line.conversations.some(
    (group) =>
      !preview.includes(group) &&
      (!group.unanswered || group.answered || group.active || group.failed),
  );
  const more = all || line.unanswered > 0;
  const headings =
    line.conversations.length > 4 ||
    line.conversations.some((c) => c.place !== line.conversations[0].place);
  let place: string | null = null;
  for (const [i, group] of preview.entries()) {
    const key = conversationId(line.id, group.id);
    const showing = expanded.has(group.id);
    const demand = conversationDemand(group, showing);
    const last = i === preview.length - 1 && !more;
    const loaded = showing
      ? group.parts.flatMap(({ row }) => (row.kind === "hydrated" ? [row] : []))
      : [];
    rows.push(
      marker(key, at, {
        line,
        open,
        content: {
          kind: "preview",
          group,
          heading: headings && !group.failed && group.place !== place,
          expanded: showing,
        },
        first: i === 0,
        last: last && !loaded.length,
        demand,
      }),
    );
    if (!group.failed) place = group.place;
    for (const [j, row] of loaded.entries())
      rows.push({
        ...row,
        activity: {
          line,
          open,
          content: { kind: "thread", group },
          first: false,
          last: last && j === loaded.length - 1,
          demand: [],
        },
      });
  }
  if (more)
    rows.push(
      marker(line.id + ":more", at, {
        line,
        open,
        content: { kind: "more", all },
        first: !preview.length,
        last: true,
        demand: [],
      }),
    );
}

export function foldOutsideActivity(input: Inputs): FoldedOutsideRows {
  const walk: Walk = {
    indexed: input.skeleton.some((entry) => entry?.outside !== undefined),
    pieces: new Map(),
    index: deliveries(),
    order: [],
    current: null,
    after: "",
    day: 0,
    uncertain: false,
  };
  for (const row of input.rows) visit(walk, row, input);
  const rows: TranscriptListRow[] = [];
  const targets = new Map<string, ActivityTarget>();
  const closedOver = new Map<string, string>();
  const lines = new Map<string, ActivityLine>();
  for (const item of walk.order) {
    if ("kind" in item) {
      rows.push(item);
      continue;
    }
    const line = activityLine(item, walk.index);
    lines.set(line.id, line);
    materialize(line, input.opened, { rows, targets, closedOver }, item.parts);
  }
  return { rows, pieces: walk.pieces, targets, closedOver, lines };
}
