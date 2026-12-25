import { QUEUE_PAUSED_AFTER_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { isKnownInterviewDisplayToolName } from "@traycer/protocol/host/agent/gui/interview-tools";
import { isRoutingCancellationNotice } from "@/stores/chats/hidden-transcript-notices";
import { segmentContainsBlockId } from "@/stores/chats/segment-block-ids";
import { isCourierLine } from "@/components/courier/courier-lines";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

/**
 * # One long agent turn, drawn as several list items
 *
 * The transcript list keeps only what is on screen mounted, but its unit is a
 * ROW, and a row is a whole turn. The row unit comes from the protocol's shared
 * projection (`planAssistantTurnRows`: "maximal runs of non-steer blocks"), so
 * a turn with no steer is one row however long it runs - a 48-minute turn with
 * hundreds of tool calls is one row of about 2,500 nodes, and every chat switch
 * mounts all of it.
 *
 * This module cuts such a row into PARTS, below the ordinal layer. Every part
 * carries its row's ordinal, so hydration (`visibleOrdinalRange` reads each
 * list item's ordinal), the skeleton index, the host's rows and the fold state
 * are all untouched; only what the list mounts changes.
 *
 * ## The cut rule, and why it reads nothing but the segments
 *
 * A cut comes before each text segment the turn draws on its own, except one
 * that nothing precedes - a part that renders zero items would be an empty list
 * row.
 *
 * "Nothing precedes it" has to be decided the same way by three readers that do
 * NOT share their inputs: this pass (which has only the model), the renderer
 * (which also has the thinking setting, the queue-pause line and the host's
 * live promotion set) and chat find (which has its own copies of two of those).
 * A rule that consulted any of them would let the list build four parts while
 * the body drew three, and the mismatch is unrepresentable rather than merely
 * unlikely only if the rule reads the segments alone.
 *
 * So {@link alwaysDrawnSegment} is deliberately CONSERVATIVE: every segment a
 * setting can hide counts as drawing nothing. The cost is at most a cut not
 * taken - a leading run of thinking rides along with the first text instead of
 * standing as its own part - and the guarantee is that no setting can empty a
 * part.
 *
 * Promotion is the one render-time input that needs no conservatism: promoting
 * a tool out of an activity run moves it out of the group and pushes it as its
 * own item at the same position, so it can only ever leave the item count the
 * same or raise it. It can never empty a part.
 *
 * ## A part is compared on the whole turn, not on its own slice
 *
 * The parts are a MOUNTING unit, not a memo unit. `buildChatActivityTimeline`
 * reads the whole turn to decide what any one part draws: a question tool in
 * part k disappears when the interview that answers it arrives in part k+1
 * (`buildMatchedQuestionToolIds`), the trailing activity group is marked active
 * only as the turn's last item, and a routing notice is painted by whichever
 * part holds its error even when the notice segment sits a part away. So a
 * later segment can change an earlier part's items, and `chat-stable-rows.ts`
 * compares every part against the whole `ChatMessage` rather than its slice of
 * segments. A slice comparison would freeze that part's body.
 *
 * It costs nothing today: `rendered-messages.ts` caches at the turn level
 * (`assistantTurnCache`, keyed by the turn's signature) and allocates fresh
 * segment objects for every block when that signature moves, so a slice
 * comparison could never bail anyway. Should a per-block segment memo ever
 * land, this stops being a wash and becomes the thing that keeps the parts
 * correct - do not reintroduce a slice comparison alongside it.
 */

/** Which slice of a split assistant turn one list row draws. */
export interface TranscriptRowPart {
  /** 0-based position among the row's parts. */
  readonly index: number;
  /** How many parts the row is drawn as. Always at least 2. */
  readonly count: number;
}

/**
 * Whether this segment draws an item of its own whatever the reader's settings
 * and whatever line the chat negotiated - see the module doc for why the
 * answer has to be settings-blind.
 *
 * Exhaustive over the segment taxonomy on purpose: a new kind that draws
 * nothing and is admitted here by a permissive default would be able to empty
 * part 0.
 */
// eslint-disable-next-line complexity
function alwaysDrawnSegment(segment: MessageSegment): boolean {
  switch (segment.kind) {
    case "text":
      return true;
    case "tool":
      // A tool whose name is one of the interview display tools is dropped
      // whenever the turn also carries the interview it belongs to.
      return !isKnownInterviewDisplayToolName(segment.toolName);
    case "file_change":
    case "file_change_group":
    case "command":
    case "subagent":
    case "artifact_operation":
    case "todo":
    case "plan":
    case "compaction":
    case "autonomous_resume":
      return true;
    case "reasoning":
      // Layout > Chat > Thinking can hide it, and a run of nothing but
      // reasoning then draws no group at all.
      return false;
    case "approval":
      // A pending approval is routed to the composer-slot queue instead; a
      // permission request draws its card where it sits.
      return segment.decision !== null || segment.request !== undefined;
    case "interview":
      return segment.status !== "streaming";
    case "error":
      // The queue-pause notice is drawn only on a line with no `pausedReason`.
      return segment.code !== QUEUE_PAUSED_AFTER_ERROR_CODE;
    case "provider_notice":
      return !isRoutingCancellationNotice(segment);
    case "setup-card":
    case "forked-chat-link":
    case "imported-chat-marker":
    case "auto-judge-unattended-denial":
    case "auto-judge-notice":
      // Synthesized `role: "system"` rows only; an assistant turn's renderer
      // draws nothing for them.
      return false;
    default: {
      const _exhaustive: never = segment;
      void _exhaustive;
      return false;
    }
  }
}

/** Where one part's segments sit in the turn: `[from, to)`. */
export interface AssistantTurnPartRange {
  readonly from: number;
  readonly to: number;
}

interface AssistantTurnPartPlan {
  /**
   * The ids of the text segments that START a part, in order. Empty for a turn
   * that stays one row.
   *
   * APPEND-ONLY while a turn streams: a new text block appends an id and leaves
   * every earlier one where it was, so a part is never rekeyed or remounted
   * mid-stream.
   */
  readonly cuts: readonly string[];
  /** One entry per part, so `ranges.length === cuts.length + 1`. */
  readonly ranges: readonly AssistantTurnPartRange[];
}

/**
 * One turn's plan, cached on its segments array.
 *
 * `transcriptListRows` and the row-reuse pass both rerun on every streaming
 * token, so an uncached walk here would be O(every segment of every rendered
 * turn) per token. Segment arrays are rebuilt only when their turn's blocks
 * change, so keying on the array both collapses that and makes staleness
 * unrepresentable.
 */
const planBySegments = new WeakMap<
  ReadonlyArray<MessageSegment>,
  AssistantTurnPartPlan
>();

/**
 * Whether `segment` opens its own part when preceded by a drawn segment.
 * Cutting before text bubbles and question cards keeps each bubble's hover
 * actions isolated to its own `data-courier-row-box` row. Interview display
 * tools are excluded (matching {@link alwaysDrawnSegment}) because the
 * timeline suppresses them when the turn carries their interview, and an
 * emitted cut missing from the timeline would stall later cuts in
 * `assistantTurnPartIndexes`.
 */
function isTurnCutSegment(segment: MessageSegment): boolean {
  if (segment.kind === "text") return true;
  if (
    segment.kind === "tool" &&
    segment.request !== undefined &&
    segment.request.secret === null &&
    segment.request.input !== null &&
    !isKnownInterviewDisplayToolName(segment.toolName)
  ) {
    return true;
  }
  return segment.kind === "interview" && segment.status !== "streaming";
}

function assistantTurnPartPlan(
  segments: ReadonlyArray<MessageSegment>,
): AssistantTurnPartPlan {
  const cached = planBySegments.get(segments);
  if (cached !== undefined) return cached;
  const cuts: string[] = [];
  const ranges: AssistantTurnPartRange[] = [];
  let from = 0;
  let drawnBefore = false;
  for (let at = 0; at < segments.length; at += 1) {
    const segment = segments[at];
    if (isTurnCutSegment(segment)) {
      if (drawnBefore) {
        cuts.push(segment.id);
        ranges.push({ from, to: at });
        from = at;
      }
      drawnBefore = true;
      continue;
    }
    // A line naming the chats a bot messaged or the documents it changed is
    // drawn above its turn's first part (`CourierTimelineRow`), and so starts
    // no part of its own.
    if (alwaysDrawnSegment(segment) && !isCourierLine(segment)) {
      drawnBefore = true;
    }
  }
  ranges.push({ from, to: segments.length });
  const plan: AssistantTurnPartPlan = { cuts, ranges };
  planBySegments.set(segments, plan);
  return plan;
}

/** See {@link AssistantTurnPartPlan.cuts}. */
export function assistantTurnPartCuts(
  segments: ReadonlyArray<MessageSegment>,
): readonly string[] {
  return assistantTurnPartPlan(segments).cuts;
}

/** The segments one part draws, or all of them for a turn drawn whole. */
export function assistantTurnPartSegments(
  segments: ReadonlyArray<MessageSegment>,
  part: TranscriptRowPart | null,
): ReadonlyArray<MessageSegment> {
  if (part === null) return segments;
  const { from, to } = assistantTurnPartPlan(segments).ranges[part.index];
  return segments.slice(from, to);
}

/**
 * The list key of one part. Part 0 keeps the ROW's key, so an unsplit turn and
 * every scroll anchor saved before this existed name the same thing they always
 * did; later parts hang off the text segment they start at, which is stable for
 * the life of the turn.
 */
export function assistantTurnPartKey(
  rowKey: string,
  cuts: readonly string[],
  index: number,
): string {
  return index === 0 ? rowKey : `${rowKey}#${cuts[index - 1]}`;
}

/**
 * Which part draws `blockId`, for navigation: a block, a find unit or a
 * fullscreen app has to resolve to the part that holds it, not to part 0.
 * Falls back to part 0 for an id this turn does not carry.
 *
 * Matched with {@link segmentContainsBlockId}, so an id NESTED in a segment -
 * a subagent's child, a file inside a change group, a promoted run's member -
 * resolves to the part drawing its owner. `messageIdForBlock` picks the owning
 * message by the same predicate, so the two cannot disagree about where a
 * navigation target lives.
 */
export function assistantTurnPartIndexOfSegment(
  segments: ReadonlyArray<MessageSegment>,
  blockId: string,
): number {
  const { ranges } = assistantTurnPartPlan(segments);
  if (ranges.length === 1) return 0;
  const at = segments.findIndex((segment) =>
    segmentContainsBlockId(segment, blockId),
  );
  if (at === -1) return 0;
  return Math.max(
    0,
    ranges.findIndex((range) => at >= range.from && at < range.to),
  );
}

/**
 * The key of the part of `message`, whose part 0 is `ownerKey`, that now
 * draws the segment a saved part key `savedKey` hangs off, when that is
 * another part: a line that came to lead the turn starts no part of its own,
 * so a part once cut after it is part of the first one now. `null` when the
 * key names no part of this turn, the turn no longer carries the segment, or
 * the part is unchanged.
 */
export function movedAssistantTurnPartKey(
  savedKey: string,
  ownerKey: string,
  message: ChatMessage,
): string | null {
  if (message.role !== "assistant") return null;
  if (!savedKey.startsWith(`${ownerKey}#`)) return null;
  const segmentId = savedKey.slice(ownerKey.length + 1);
  const { segments } = message;
  if (!segments.some((segment) => segment.id === segmentId)) return null;
  const key = assistantTurnPartKey(
    ownerKey,
    assistantTurnPartCuts(segments),
    assistantTurnPartIndexOfSegment(segments, segmentId),
  );
  return key === savedKey ? null : key;
}
