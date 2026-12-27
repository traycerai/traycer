import { outsideTurnStopped } from "./outside-activity";
import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { codexRetryVisibility } from "@traycer/protocol/host/agent/gui/retry-feedback";
import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  drawsRequestCard,
  focusedSandboxCard,
  isUncheckedCommandNoticeId,
  sliceBlockIndicesHomedToCards,
  type FocusedRowClass,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import {
  sliceSegmentsOf,
  type FocusedSegment,
} from "@traycer/protocol/persistence/chat-transcript/focused-segments";
import { placeArtifactCards } from "@traycer/protocol/persistence/chat-transcript/focused-placement";
import {
  isSendToPerson,
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";
import type {
  OpenChatEvent,
  OpenContentBlock,
} from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # A turn as the focused view draws it
 *
 * The app draws a bot turn in two steps: the renderer turns the turn's blocks
 * into rows of segments (`rendered-messages.ts`), then the bots view keeps
 * what the person sees of each row (`projectCourierTranscript`). Which row
 * draws something, and what, depends on decisions the renderer makes over the
 * whole turn: which slice a subagent's child is drawn in, which tool call
 * becomes a card because a child names it, which spawn and edit calls are
 * left out, which error the recovery actions anchor on. This module makes
 * those same decisions on the original turn, once, so a host can classify the
 * turn's rows exactly as the app would draw them.
 *
 * Each decision names the renderer function it mirrors. A change there is a
 * change here, and a change here is a new `BOTS_VIEW_RULE_VERSION`.
 */

/** One assistant slice of a turn, as the row projection describes it. */
export interface FocusedTurnSlice {
  readonly chunkIndex: number;
  readonly split: boolean;
  readonly blockIds: readonly string[];
}

export interface FocusedTurnInput {
  /** The turn decorates an outside message that started it or steered it. */
  readonly outside?: boolean;
  readonly slices: readonly FocusedTurnSlice[];
  /** The turn's blocks by id, from the turn's own records. */
  readonly blocksById: ReadonlyMap<string, OpenContentBlock>;
  /** The turn's harness (`sender.harnessId` of its records). */
  readonly harnessId: string | null;
  /** The events that decorate the turn, for whether it has ended. */
  readonly events: readonly OpenChatEvent[];
}

/** What the focused view draws of one slice. */
export interface FocusedSliceModel {
  readonly focusedClass: FocusedRowClass;
  /**
   * Whether the slice has nothing the renderer shows: homing emptied it, or it
   * holds only hidden retries. The renderer may still keep such a row as a
   * boundary (a run indicator, a stop); the focused view draws nothing of it.
   */
  readonly hidden: boolean;
  /**
   * Top-level segments, children nested under their cards, in the order the
   * renderer draws them (late artifact cards placed, `focused-placement.ts`).
   */
  readonly segments: readonly FocusedSegment[];
  /** The blocks its late artifact cards were placed by (`focused-placement.ts`). */
  readonly cardAnchorIds: readonly string[];
  /**
   * Ids of the segments the focused view draws (lifted ones included). A set:
   * which segments are drawn, not the order they are drawn in.
   */
  readonly drawnIds: readonly string[];
  /** Ids of open questions on the slice (`interview`, streaming). */
  readonly pendingInterviewIds: readonly string[];
  /** Ids of open approvals on the slice: the bot waits on the person. */
  readonly pendingApprovalIds: readonly string[];
  /**
   * Ids of top-level calls the bots view reads as marks or card places. A
   * call stamped with a reaction is one whether or not it is also drawn.
   */
  readonly decorationIds: readonly string[];
  /**
   * Ids of top-level sends to another agent known to have reached it or
   * failed: each a line while that agent is one of the task's bots.
   */
  readonly exchangeIds: readonly string[];
  /** The agents those sends went to, each once, in order. */
  readonly exchangeAgentIds: readonly string[];
  readonly manualRungAnchorId: string | null;
  readonly routingSettledNoticeId: string | null;
}

/**
 * Every slice of the turn as the focused view draws it, by chunk index, or
 * `unknown` when a slice names a block the turn's records do not hold or a
 * block id repeats: the renderer's answer then depends on records this
 * cannot see.
 */
export function focusedTurnSlices(
  input: FocusedTurnInput,
): ReadonlyMap<number, FocusedSliceModel> | "unknown" {
  const ordered = [...input.slices].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const blocks: OpenContentBlock[] = [];
  const seen = new Set<string>();
  const entries: {
    kind: "slice";
    chunkIndex: number;
    blockIndices: number[];
  }[] = [];
  for (const slice of ordered) {
    const blockIndices: number[] = [];
    for (const blockId of slice.blockIds) {
      const block = input.blocksById.get(blockId);
      if (block === undefined || seen.has(blockId)) return "unknown";
      seen.add(blockId);
      blockIndices.push(blocks.length);
      blocks.push(block);
    }
    entries.push({ kind: "slice", chunkIndex: slice.chunkIndex, blockIndices });
  }
  const homed = sliceBlockIndicesHomedToCards(
    {
      split: ordered.some((slice) => slice.split),
      entries,
      nextChunkIndex: (ordered.at(-1)?.chunkIndex ?? -1) + 1,
    },
    blocks,
  );
  const turnEnded = retryTurnEnded(input.events, blocks);

  const sliceSegments = new Map<number, readonly FocusedSegment[]>();
  const sliceCardAnchorIds = new Map<number, readonly string[]>();
  const hiddenSlices = new Set<number>();
  for (const entry of entries) {
    const indices = homed.get(entry.chunkIndex) ?? entry.blockIndices;
    const sliceBlocks = indices.map((index) => blocks[index]);
    // `renderAssistantTurnRows`: a slice whose blocks all moved to their
    // card's slice, or that holds only retry errors no longer shown, is not
    // drawn.
    const emptiedByHoming =
      homed.size > 0 && indices.length === 0 && entry.blockIndices.length > 0;
    const onlyHiddenRetries =
      sliceBlocks.length > 0 &&
      sliceBlocks.every(
        (block) =>
          block.type === "error" &&
          codexRetryVisibility(input.harnessId, block.code, turnEnded) ===
            "hidden",
      );
    if (emptiedByHoming || onlyHiddenRetries)
      hiddenSlices.add(entry.chunkIndex);
    // `renderAssistantTurnRows` then `buildAssistantSegments`: hidden retries
    // leave the row, and late artifact cards move beside the activity that
    // wrote them, before the segments are built.
    const visible = sliceBlocks.filter(
      (block) =>
        block.type !== "error" ||
        codexRetryVisibility(input.harnessId, block.code, turnEnded) !==
          "hidden",
    );
    const placed = placeArtifactCards(visible);
    sliceCardAnchorIds.set(entry.chunkIndex, placed.anchorIds);
    sliceSegments.set(
      entry.chunkIndex,
      sliceSegmentsOf(placed.ordered, input.harnessId, turnEnded),
    );
  }

  // `withManualRungAnchor`: one error across the whole turn carries the
  // recovery actions, and the settled routing notice on its row pairs with it.
  let lastWithFailure: { id: string; chunk: number } | null = null;
  let lastCandidate: { id: string; chunk: number } | null = null;
  for (const entry of entries) {
    if (hiddenSlices.has(entry.chunkIndex)) continue;
    for (const segment of sliceSegments.get(entry.chunkIndex) ?? []) {
      if (segment.kind !== "error" || segment.block.type !== "error") continue;
      if (segment.block.code === QUEUE_PAUSED_AFTER_ERROR_CODE) continue;
      lastCandidate = { id: segment.id, chunk: entry.chunkIndex };
      if (segment.block.failure !== null) {
        lastWithFailure = { id: segment.id, chunk: entry.chunkIndex };
      }
    }
  }
  const anchor = lastWithFailure ?? lastCandidate;

  const stopped = outsideTurnStopped(input.events);
  const models = new Map<number, FocusedSliceModel>();
  for (const entry of entries) {
    const segments = sliceSegments.get(entry.chunkIndex) ?? [];
    const anchorHere = anchor !== null && anchor.chunk === entry.chunkIndex;
    const routingSettledNoticeId = anchorHere
      ? lastReceiptNoticeId(segments)
      : null;
    models.set(
      entry.chunkIndex,
      sliceModelOf(
        segments,
        sliceCardAnchorIds.get(entry.chunkIndex) ?? [],
        hiddenSlices.has(entry.chunkIndex),
        anchorHere ? anchor.id : null,
        routingSettledNoticeId,
        input.outside === true,
        stopped && entry === entries.at(-1),
      ),
    );
  }
  return models;
}

/**
 * `retryTurnHasEnded` over the turn's own events: a stop, or a terminal
 * lifecycle event in the window since a leading autonomous resume.
 */
function retryTurnEnded(
  events: readonly OpenChatEvent[],
  blocks: readonly OpenContentBlock[],
): boolean {
  if (events.some((event) => event.type === "turn.stopped")) return true;
  let startedAt: number | null = null;
  let endedAt: number | null = null;
  for (const event of events) {
    if (event.type === "turn.started") {
      startedAt = event.timestamp;
      endedAt = null;
    } else if (
      (event.type === "turn.completed" || event.type === "turn.interrupted") &&
      endedAt === null
    ) {
      endedAt = event.timestamp;
    }
  }
  const first = blocks.find((block) => block.type !== "steer");
  const notifiedAt =
    first !== undefined &&
    first.type === "autonomous_resume" &&
    first.deliveryPlacement !== "in_turn"
      ? first.timestamp
      : null;
  if (startedAt !== null && notifiedAt !== null && startedAt < notifiedAt) {
    return false;
  }
  return endedAt !== null;
}

/** `routingSettledNoticeSegmentId`: the last top-level notice with a receipt. */
function lastReceiptNoticeId(
  segments: readonly FocusedSegment[],
): string | null {
  let last: string | null = null;
  for (const segment of segments) {
    if (segment.kind !== "provider_notice") continue;
    if (segment.block.type !== "text") continue;
    if (segment.parentId !== null) continue;
    if ((segment.block.providerNotice?.receipt ?? null) === null) continue;
    last = segment.id;
  }
  return last;
}

/**
 * `projectCourierTranscript` over one slice's top-level segments: what the
 * focused view draws, waits on and reads as marks.
 */
function sliceModelOf(
  segments: readonly FocusedSegment[],
  cardAnchorIds: readonly string[],
  hidden: boolean,
  manualRungAnchorId: string | null,
  routingSettledNoticeId: string | null,
  outside: boolean,
  stopped: boolean,
): FocusedSliceModel {
  const drawnIds: string[] = [];
  const pendingInterviewIds: string[] = [];
  const pendingApprovalIds: string[] = [];
  const decorationIds: string[] = [];
  const exchangeIds: string[] = [];
  const exchangeAgentIds = new Set<string>();
  // A recovery reply the bots view draws from the agent's own text, with
  // the images that text resolves: only the whole row carries them.
  let wholeRow = stopped;
  if (!hidden) {
    // The bots view pairs the bot's reaction, or its clear, on a call under a
    // card as it does a top-level one (`pairCourierReactions` walks the
    // children): a mark under the bubble it names, so a decoration.
    for (const segment of segments) {
      decorationIds.push(...segment.children.flatMap(botReactionIds));
    }
    for (const segment of segments) {
      const block = segment.block;
      switch (segment.kind) {
        case "tool": {
          if (block.type !== "tool_call") break;
          const receiver = exchangeReceiverOf(block);
          if (receiver === null) {
            if (toolDraws(block)) drawnIds.push(segment.id);
          } else if (hasSendOutcome(block)) {
            exchangeIds.push(segment.id);
            exchangeAgentIds.add(receiver);
          }
          if (personReactionOf(block) !== null) decorationIds.push(segment.id);
          break;
        }
        case "card":
          drawnIds.push(...liftedIds(segment.children));
          break;
        case "artifact_operation":
          drawnIds.push(segment.id);
          break;
        case "interview":
          if (block.type !== "interview") break;
          if (block.metadata?.["forkedWithoutAnswer"] === true) break;
          if (block.status === "streaming")
            pendingInterviewIds.push(segment.id);
          else if (
            block.outcome === "answered" ||
            block.outcome === "skipped"
          ) {
            drawnIds.push(segment.id);
          }
          break;
        case "approval":
          if (block.type !== "approval") break;
          if (block.decision === null) pendingApprovalIds.push(segment.id);
          else if (!isRepeatWaitingOnRequest(block)) drawnIds.push(segment.id);
          break;
        case "file_change":
          if (
            block.type === "file_change" &&
            (block.request ?? null) !== null
          ) {
            drawnIds.push(segment.id);
          }
          break;
        case "error":
          if (segment.id === manualRungAnchorId) drawnIds.push(segment.id);
          break;
        case "provider_notice":
          if (
            segment.id === routingSettledNoticeId ||
            isUncheckedCommandNoticeId(segment.id)
          ) {
            drawnIds.push(segment.id);
          }
          break;
        case "text":
          if (block.type !== "text") break;
          if (block.externalReply !== undefined) wholeRow = true;
          else if (block.answersEvent !== undefined) drawnIds.push(segment.id);
          break;
        case "command":
        case "reasoning":
        case "todo":
        case "plan":
        case "compaction":
        case "autonomous_resume":
          break;
      }
    }
  }
  return {
    focusedClass: sliceClassOf(
      wholeRow,
      drawnIds,
      pendingInterviewIds.length > 0 || pendingApprovalIds.length > 0,
      decorationIds,
      exchangeIds,
      outside,
    ),
    hidden,
    segments,
    cardAnchorIds,
    drawnIds,
    pendingInterviewIds,
    pendingApprovalIds,
    decorationIds,
    exchangeIds,
    exchangeAgentIds: [...exchangeAgentIds],
    manualRungAnchorId,
    routingSettledNoticeId,
  };
}

/**
 * The agents whose being the task's bots would draw a slice's row, or `null`
 * for a row drawn or sent whole whoever they are, and for one that holds no
 * send to another agent.
 */
export function sliceExchangeAgentIds(
  model: FocusedSliceModel,
): readonly string[] | null {
  if (model.focusedClass === "drawn" || model.focusedClass === "full") {
    return null;
  }
  return model.exchangeAgentIds.length === 0 ? null : model.exchangeAgentIds;
}

/** The ids of a segment, and of those nested under it, carrying the bot's reaction. */
function botReactionIds(segment: FocusedSegment): string[] {
  const { block } = segment;
  return [
    ...(block.type === "tool_call" && personReactionOf(block) !== null
      ? [segment.id]
      : []),
    ...segment.children.flatMap(botReactionIds),
  ];
}

/** A slice's class: what the focused view sends of its row. */
function sliceClassOf(
  wholeRow: boolean,
  drawnIds: readonly string[],
  pending: boolean,
  decorationIds: readonly string[],
  exchangeIds: readonly string[],
  outside: boolean,
): FocusedRowClass {
  if (wholeRow) return "full";
  if (drawnIds.length > 0) return "drawn";
  if (pending) return "pending";
  // Only assistant slices carry the turn's events. Even a private read or
  // an exchange hidden from this viewer can decide an outside message's fold.
  if (outside || decorationIds.length > 0) return "decoration";
  if (exchangeIds.length > 0) return "exchange";
  return "none";
}

type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;

/**
 * `agentReceiverOf`: the agent a top-level send to another agent went to, or
 * `null` for any other call and for one drawn as the request it raised. Such
 * a send is its line or nothing, whatever other stamp it carries.
 */
function exchangeReceiverOf(block: ToolCallBlock): string | null {
  if (drawsRequestCard(block)) return null;
  const send = block.agentMessageSend ?? null;
  if (send === null || isSendToPerson(send)) return null;
  return block.agentMessageReceipt?.receiverAgentId ?? send.receiverAgentId;
}

/**
 * `sendOutcome`: whether a send to another agent is known to have reached it
 * or to have failed. One still going out, or cut off before its result, is
 * neither.
 */
function hasSendOutcome(block: ToolCallBlock): boolean {
  const delivery = block.agentMessageDelivery?.state;
  if (delivery === "failed" || delivery === "expired") return true;
  if (block.status === "completed") return true;
  return block.status === "errored" && !block.stopped;
}

/** `projectToolSegment`: a top-level call the bots view draws. */
function toolDraws(block: ToolCallBlock): boolean {
  if (drawsRequestCard(block)) return true;
  const message = personMessageOf(block);
  if (message !== null) return message.reached;
  return liftedToolCard(block);
}

/** A host card that survives the removal of a subagent's private work. */
function liftedToolCard(block: ToolCallBlock): boolean {
  if (
    (block.artifact ?? null) !== null ||
    block.skillChange !== undefined ||
    block.connectorPost !== undefined ||
    block.connectorLine !== undefined
  )
    return true;
  if (drawsRequestCard(block)) return false;
  return (
    (block.agentMessageSend ?? null) === null &&
    (block.webhook !== undefined ||
      block.triggerProposal !== undefined ||
      block.deferredTriggerProposal !== undefined ||
      block.connectorProposal !== undefined ||
      focusedSandboxCard(block) !== null ||
      dashboardPreviewCall(block) !== null)
  );
}

/**
 * `nestedKeptCalls`: what a card shows the person of its children, at any
 * depth: a call to the person (as `projectToolSegment` decides it) and a
 * call stamped with an artifact, a skill change, a proposal, a webhook card, a
 * created sandbox or a post or quiet line of a conversation outside Traycer, or
 * one that made a dashboard preview.
 */
function liftedIds(children: readonly FocusedSegment[]): readonly string[] {
  return children.flatMap((child) => {
    if (child.kind === "card") return liftedIds(child.children);
    if (child.kind !== "tool" || child.block.type !== "tool_call") return [];
    if (personMessageOf(child.block) !== null) {
      return toolDraws(child.block) ? [child.id] : [];
    }
    return liftedToolCard(child.block) ? [child.id] : [];
  });
}

type ApprovalBlock = Extract<OpenContentBlock, { readonly type: "approval" }>;

/** `isRepeatWaitingOnRequest`: a prompt answered as waiting on another card's request. */
function isRepeatWaitingOnRequest(block: ApprovalBlock): boolean {
  return (
    (block.request ?? null) === null &&
    block.decision !== null &&
    !block.decision.approved &&
    (block.decision.reason?.startsWith(PERMISSION_WAITING_REASON_OPENING) ??
      false)
  );
}
