import {
  blockKey,
  segmentBlockKey,
  segmentKey,
} from "@/stores/chats/segment-block-ids";
import {
  isWorkerSkillSegment,
  type WorkerSkillSegment,
} from "@/components/chat/segments/worker-skills";
import {
  isMonitorActivitySegment,
  type MonitorDeliverySegment,
} from "./chat-monitor-delivery";
import {
  isKnownInterviewDisplayToolName,
  toolUseIdFromInterviewBlockId,
} from "@traycer/protocol/host/agent/gui/interview-tools";
import { pastEventsOf } from "@/components/chat/segments/past-events";
import { drawnConnectorLine } from "@/components/courier/courier-connector-lines";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import { filePathFromInputDetail } from "@/lib/segment-summary";
import {
  deniedCommandAttemptIds,
  isRepeatWaitingOnRequest,
  type CommandAttemptEntry,
} from "@/lib/chat/denied-command-attempts";
import type {
  ApprovalSegment,
  CommandSegment,
  FileChangeSegment,
  MessageSegment,
  ReasoningSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import {
  deriveActivityGroupRenderId,
  derivePromotedSubagentRenderId,
} from "./chat-collapsible-key";
import {
  activityLabelLine,
  activityToolKind,
  bareToolName,
  commandActivityLabel,
  normalizedToolName,
  toolCallActivityLabel,
} from "@traycer/protocol/host/agent/gui/activity-step-label";
import {
  activitySummaryOf,
  thoughtClockDuration,
  type ActivitySummaryStep,
} from "@traycer/protocol/host/agent/gui/activity-summary";
import { drawnPlaceLine } from "@/components/courier/courier-places";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import type {
  ToolCallMcpAppStamp,
  ToolCallSandboxCreated,
} from "@traycer/protocol/persistence/epic/content-blocks";

export type ActivitySegment =
  | ToolSegment
  | CommandSegment
  | FileChangeSegment
  | SubagentSegment
  | ApprovalSegment
  | MonitorDeliverySegment;

// Reasoning folds into the surrounding activity group for its whole life -
// streaming AND completed - and its duration accumulates into the "Thought for
// Xm Ys" summary clause. Streaming affects presentation only. Moving a
// completed block into a collapsed group would make it disappear.
export type ActivityGroupDetailSegment = ActivitySegment | ReasoningSegment;

export interface ActivityGroupModel {
  readonly id: string;
  readonly segments: ReadonlyArray<ActivityGroupDetailSegment>;
  readonly isActive: boolean;
  readonly isStreaming: boolean;
  readonly label: string;
  readonly summary: string;
  /**
   * Start (epoch ms) of the currently-streaming tool/command child, or null
   * when nothing nestable is in flight. Drives the elapsed heartbeat on the
   * (collapsed-by-default) active group header - the only always-visible
   * surface for a top-level tool's "still working / how long".
   */
  readonly activeStartedAt: number | null;
}

/** The host's own block for a sandbox the agent created. */
export type SandboxCreatedSegment = ToolSegment & {
  readonly sandbox: ToolCallSandboxCreated;
};

export type ChatActivityTimelineItem =
  | {
      readonly kind: "segment";
      readonly id: string;
      readonly segment: MessageSegment;
    }
  | {
      readonly kind: "activity_group";
      readonly id: string;
      readonly group: ActivityGroupModel;
    }
  | {
      /**
       * The sandboxes created between two messages, oldest first, drawn as one
       * card where the first of them was created. A bot's chat brings those of
       * later turns into the first one's row (`courier-sandbox-lines.ts`).
       */
      readonly kind: "sandbox_group";
      readonly id: string;
      readonly segments: ReadonlyArray<SandboxCreatedSegment>;
    }
  | {
      /**
       * Skill changes the chat's workers made in one environment with nothing
       * in between, oldest first, drawn as one row where they were made.
       */
      readonly kind: "worker_skills";
      readonly id: string;
      readonly segments: ReadonlyArray<WorkerSkillSegment>;
    }
  | {
      readonly kind: "promoted_subagent";
      /** Bare tab preference and record-local expansion, respectively. */
      readonly id: string;
      readonly renderId: string;
      readonly segment: SubagentSegment;
    };

const EMPTY_QUESTION_TOOL_IDS: ReadonlySet<string> = new Set();
const EMPTY_PROMOTED_TOOL_BLOCK_IDS: ReadonlySet<string> = new Set();

export type ActivityTimelineTurnState = "active" | "complete";

export interface ActivityTimelineOptions {
  readonly turnState: ActivityTimelineTurnState;
  readonly promotedToolBlockIds: ReadonlySet<string>;
  /**
   * Layout > Chat > Thinking is Hidden: reasoning is left out of each run
   * once it is grouped, so a run of nothing but reasoning draws no row and a
   * mixed run's summary drops its "thought for" clause. The run keeps the id
   * its first member gave it, so toggling the setting never re-keys a group
   * and the reader's open/closed choice survives it (L-176). Every caller that must group as
   * the renderer does (Find, block reveal) passes the same answer.
   */
  readonly hideReasoning: boolean;
}

interface TimelineCacheEntry {
  readonly base: ReadonlyArray<ChatActivityTimelineItem>;
  active: ReadonlyArray<ChatActivityTimelineItem> | null;
}

// Cache by segment identity and reasoning visibility. Promotion can change
// membership without changing either, so nonempty promotions bypass the
// cache. Only the trailing active marker depends on turn state.
const timelineCache = new WeakMap<
  ReadonlyArray<MessageSegment>,
  TimelineCacheEntry
>();
const hiddenReasoningTimelineCache = new WeakMap<
  ReadonlyArray<MessageSegment>,
  TimelineCacheEntry
>();

export function buildChatActivityTimeline(
  segments: ReadonlyArray<MessageSegment>,
  options: ActivityTimelineOptions,
): ReadonlyArray<ChatActivityTimelineItem> {
  const { hideReasoning } = options;
  if (options.promotedToolBlockIds.size > 0) {
    const base = buildChatActivityTimelineImpl(
      segments,
      options.promotedToolBlockIds,
      hideReasoning,
    );
    return options.turnState === "complete"
      ? base
      : markTrailingActivityGroupActive(base);
  }
  const cache = hideReasoning ? hiddenReasoningTimelineCache : timelineCache;
  let entry = cache.get(segments);
  if (entry === undefined) {
    entry = {
      base: buildChatActivityTimelineImpl(
        segments,
        EMPTY_PROMOTED_TOOL_BLOCK_IDS,
        hideReasoning,
      ),
      active: null,
    };
    cache.set(segments, entry);
  }
  if (options.turnState === "complete") return entry.base;
  if (entry.active === null) {
    entry.active = markTrailingActivityGroupActive(entry.base);
  }
  return entry.active;
}

function buildChatActivityTimelineImpl(
  segments: ReadonlyArray<MessageSegment>,
  promotedToolBlockIds: ReadonlySet<string>,
  hideReasoning: boolean,
): ReadonlyArray<ChatActivityTimelineItem> {
  const matchedQuestionToolIds = buildMatchedQuestionToolIds(segments);
  // A call that never ran is no work, its request open or not: its denial
  // already shows, as a card or as the run's "denied" row.
  const deniedAttempts = deniedCommandAttemptIds(
    segments.map(commandAttemptEntryOf),
  );
  const questionRecords = new Set(
    segments
      .filter(
        (segment) =>
          segment.kind === "interview" &&
          segment.toolName !== null &&
          isKnownInterviewDisplayToolName(segment.toolName),
      )
      .map((segment) => segment.sourceMessageId),
  );
  const out: ChatActivityTimelineItem[] = [];
  let run: ActivityGroupDetailSegment[] = [];
  let openSandboxGroup: SandboxCreatedSegment[] | null = null;

  // Group even a single visible reasoning block so a later tool can join
  // without changing the block's container.
  // ActivityGroupSegment handles header history when a group shrinks.
  const flushRun = (): void => {
    if (run.length === 0) return;
    // Reasoning never splits a run, so leaving it out here rather than before
    // grouping draws the same runs, under the id the whole run's first member
    // gives it whether or not that member is reasoning.
    const members = hideReasoning
      ? run.filter((segment) => segment.kind !== "reasoning")
      : run;
    if (members.length > 0) {
      const group = activityGroupFromRun(
        deriveActivityGroupRenderId(run[0].id),
        members,
      );
      out.push({ kind: "activity_group", id: group.id, group });
    }
    run = [];
  };

  for (const segment of segments) {
    if (
      deniedAttempts.has(segmentKey(segment)) ||
      isRepeatWaitingOnRequest(segment)
    ) {
      continue;
    }
    if (shouldSuppressInlineSegment(segment)) {
      flushRun();
      continue;
    }
    if (
      isSuppressedQuestionTool(
        segment,
        matchedQuestionToolIds,
        questionRecords.has(segment.sourceMessageId),
      )
    ) {
      continue;
    }
    if (endsSandboxGroup(segment)) openSandboxGroup = null;
    if (isWorkerSkillSegment(segment)) {
      flushRun();
      pushWorkerSkill(out, segment);
      continue;
    }
    if (isSandboxCreatedSegment(segment)) {
      // A later sandbox joins the card already drawn, so the run it interrupts
      // carries on.
      if (openSandboxGroup !== null) {
        openSandboxGroup.push(segment);
        continue;
      }
      flushRun();
      openSandboxGroup = [segment];
      out.push({
        kind: "sandbox_group",
        id: segment.id,
        segments: openSandboxGroup,
      });
      continue;
    }
    if (segment.kind === "interview") {
      flushRun();
      out.push({ kind: "segment", id: segment.id, segment });
      continue;
    }
    if (segment.kind === "subagent") {
      flushRun();
      out.push({
        kind: "promoted_subagent",
        id: derivePromotedSubagentRenderId(segment.id),
        renderId: derivePromotedSubagentRenderId(segmentKey(segment)),
        segment,
      });
      continue;
    }
    if (isPromotedCall(segment, promotedToolBlockIds)) {
      flushRun();
      out.push({ kind: "segment", id: segment.id, segment });
      continue;
    }
    if (isActivitySegment(segment)) {
      run.push(segment);
      continue;
    }
    // Everything else - text, errors, plans, etc. - stands on its own in
    // chronological position rather than folding into the activity group.
    // Reasoning is NOT in this bucket at any point in its life.
    flushRun();
    out.push({ kind: "segment", id: segment.id, segment });
  }

  flushRun();
  return out;
}

/**
 * Adds a worker's skill change to the row of them just drawn, or opens one:
 * whatever stands in between ends it, and so does another environment.
 */
function pushWorkerSkill(
  out: ChatActivityTimelineItem[],
  segment: WorkerSkillSegment,
): void {
  const last = out.at(-1);
  if (
    last?.kind === "worker_skills" &&
    last.segments[0].skillChange.environmentId ===
      segment.skillChange.environmentId
  )
    out[out.length - 1] = { ...last, segments: [...last.segments, segment] };
  else out.push({ kind: "worker_skills", id: segment.id, segments: [segment] });
}

/**
 * A call drawn on its own although it is work. That can start MID-TURN for a
 * segment already sitting in a rendered group: the durable marker is fixed, but
 * the host's `backgroundItems` set is transient and grows while the turn runs.
 * The run then splits around a member it used to contain.
 */
function isPromotedCall(
  segment: MessageSegment,
  promotedToolBlockIds: ReadonlySet<string>,
): boolean {
  if (segment.kind === "tool")
    return shouldPromoteToolSegment(segment, promotedToolBlockIds);
  return (
    segment.kind === "command" &&
    shouldPromoteCommandSegment(segment, promotedToolBlockIds)
  );
}

export function activityGroupSummary(
  segments: ReadonlyArray<ActivityGroupDetailSegment>,
): string {
  return activitySummaryOf(segments.flatMap(activitySummaryStepsOf));
}

/** What one segment adds to its group's label (the shared rule, `activitySummaryOf`). */
function activitySummaryStepsOf(
  segment: ActivityGroupDetailSegment,
): ActivitySummaryStep[] {
  switch (segment.kind) {
    case "autonomous_resume":
      return segment.triggers.map((trigger) =>
        trigger.managedCommand?.monitoring === false
          ? { kind: "shell_update" }
          : { kind: "monitor_update" },
      );
    case "reasoning":
      return [
        {
          kind: "reasoning",
          streaming: segment.isStreaming,
          durationMs: segment.durationMs,
        },
      ];
    case "command":
      return [{ kind: "command" }];
    case "file_change":
      return [{ kind: "file_change", filePath: segment.filePath }];
    case "subagent":
      return [{ kind: "subagent" }];
    case "approval":
      return [
        { kind: "approval", approved: segment.decision?.approved === true },
      ];
    case "tool":
      return [
        {
          kind: "tool",
          toolName: segment.toolName,
          editKey: filePathFromInputDetail(segment.inputDetail) ?? segment.id,
        },
      ];
  }
}

/**
 * A lone reasoning block can omit its duplicate header. A mixed group
 * needs the block's own header and collapse control. Keep the group
 * summary and reasoningSummaryLabel in sync.
 *
 * Promotion or suppression can remove other members without changing the
 * group id, even upstream of this builder. The current shape cannot tell
 * whether the reader already saw a header. The open store's headedIds
 * preserves those headers across a shrink.
 */
export function hidesSoleReasoningHeader(
  segments: ReadonlyArray<ActivityGroupDetailSegment>,
): boolean {
  return segments.length === 1 && segments[0].kind === "reasoning";
}

/**
 * Whether a run is nothing but reasoning, which makes it Thinking's row rather
 * than Tool activity's: its header reads "Thought for Xs" and opening it shows
 * the trace, so the Thinking setting decides how it opens and what a
 * right-click on it offers.
 */
export function isReasoningOnlyRun(
  segments: ReadonlyArray<ActivityGroupDetailSegment>,
): boolean {
  return segments.every((segment) => segment.kind === "reasoning");
}

/**
 * What a reasoning block calls itself, in one place. A streaming block reads
 * "Thinking" and ignores whatever duration it may already carry; a finished one
 * reads its total.
 *
 * The thinking clause of `activitySummaryOf` is held to producing exactly these three strings, lower-cased,
 * for a group whose only segment is one reasoning block - which is the entire
 * basis on which `hidesSoleReasoningHeader` deletes the block's own header.
 */
export function reasoningBlockLabel(
  isStreaming: boolean,
  durationMs: number | null,
): string {
  return isStreaming ? "Thinking" : reasoningSummaryLabel(durationMs);
}

/** The label any activity-group child shows for itself, reasoning included. */
export function activityChildLabel(
  segment: ActivityGroupDetailSegment,
): string {
  if (segment.kind === "reasoning") {
    return reasoningBlockLabel(segment.isStreaming, segment.durationMs);
  }
  return latestActivityLabel(segment);
}

export function latestActivityLabel(segment: ActivitySegment): string {
  switch (segment.kind) {
    case "autonomous_resume":
      return activityLabelLine(
        segment.triggers
          .map((trigger) => `${trigger.title} · ${trigger.summary}`)
          .join(", "),
      );
    case "command":
      return commandActivityLabel(segment.command);
    case "file_change":
      return fileChangeActivityLabel(segment);
    case "subagent":
      return subagentActivityLabel(segment);
    case "approval":
      return approvalActivityLabel(segment);
    case "tool":
      return toolCallActivityLabel(segment.toolName, segment.inputSummary);
    default: {
      const _exhaustive: never = segment;
      void _exhaustive;
      return "Ran activity";
    }
  }
}

function fileChangeActivityLabel(segment: FileChangeSegment): string {
  return `${fileOperationVerb(segment.operation)} ${activityLabelLine(
    segment.filePath,
  )}`;
}

function subagentActivityLabel(segment: SubagentSegment): string {
  const name = segment.name ?? "subagent";
  const task = segment.task ?? segment.result;
  return task === null
    ? `Spawned ${name}`
    : `Spawned ${name}: ${activityLabelLine(task)}`;
}

function approvalActivityLabel(segment: ApprovalSegment): string {
  const label =
    (segment.toolName === null ? null : bareToolName(segment.toolName)) ??
    segment.description ??
    "request";
  if (segment.decision === null) return `Requested ${activityLabelLine(label)}`;
  return segment.decision.approved
    ? `Approved ${activityLabelLine(label)}`
    : `Denied ${activityLabelLine(label)}`;
}

/**
 * "This tool call renders as an MCP App row": the host stamped the app it
 * rendered. Keyed on the stamp alone - a harness without app support never
 * stamps, and its call stays an ordinary row in the group.
 */
export function isMcpAppToolCall(call: {
  readonly mcpApp: ToolCallMcpAppStamp | null;
}): boolean {
  return call.mcpApp !== null;
}

export function isSandboxCreatedSegment(
  segment: MessageSegment,
): segment is SandboxCreatedSegment {
  return segment.kind === "tool" && segment.sandbox !== undefined;
}

/**
 * Whether the sandboxes created after `segment` start a card of their own: it
 * is something the agent told or asked the person. Every segment that opens a turn
 * part (`assistant-turn-parts.ts`) is one, so a group never spans two parts.
 */
export function endsSandboxGroup(segment: MessageSegment): boolean {
  switch (segment.kind) {
    case "text":
    case "interview":
    case "plan":
      return true;
    case "approval":
    case "file_change":
      return segment.request !== undefined;
    case "tool":
      return (
        segment.request !== undefined ||
        segment.feedbackDraft !== null ||
        isProposalCard(segment) ||
        segment.connectorPost !== undefined ||
        personMessageOf(segment) !== null
      );
    default:
      return false;
  }
}

function isProposalCard(segment: ToolSegment): boolean {
  return (
    segment.connectorProposal !== undefined ||
    segment.deferredTriggerProposal !== undefined ||
    segment.webhook !== undefined ||
    segment.triggerProposal !== undefined ||
    segment.sandboxSetupProposal !== undefined
  );
}

/**
 * A card the host wrote itself rather than a call the agent made: a proposal
 * or a changed skill (whose card is the change's only mark), or a list
 * of past events. None folds into "Used N tools".
 */
function isHostMadeCard(segment: ToolSegment): boolean {
  return (
    isProposalCard(segment) ||
    segment.skillChange !== undefined ||
    pastEventsOf(segment) !== null
  );
}

/**
 * Whether a line stands under the call: about one of the bot's services, or
 * who a place there is given to.
 */
function hasServiceLine({ connectorLine }: ToolSegment): boolean {
  return (
    drawnConnectorLine(connectorLine) !== null ||
    drawnPlaceLine(connectorLine) !== null
  );
}

function shouldPromoteToolSegment(
  segment: ToolSegment,
  promotedToolBlockIds: ReadonlySet<string>,
): boolean {
  if (segment.toolName === "image_generation") return true;
  if (segment.artifact !== null) return true;
  // An app is the call's result, rendered where the call was made.
  if (isMcpAppToolCall(segment)) return true;
  // A feedback draft waits on the reader: its card stands on its own.
  if (segment.feedbackDraft !== null) return true;
  if (isHostMadeCard(segment)) return true;
  if (hasServiceLine(segment)) return true;
  // So does a dashboard preview, for its Keep and Discard.
  if (dashboardPreviewCall(segment) !== null) return true;
  // So does a question the agent raised.
  if (segment.request !== undefined) return true;
  if (segment.agentMessageSend !== null) return true;
  // So does a message posted into a service.
  if (segment.connectorPost !== undefined) return true;
  // A shell the agent ran or restarted (`traycer_run_shell` /
  // `traycer_restart_shell`, host-stamped) is a background process that
  // outlives the turn, exactly what the backgrounded-command rule below is for:
  // its card is the shell's own surface in the feed - live status, the door to
  // its output - and folding it into "Used N tools" would hide the one thing
  // in the group that keeps going after the turn ends. Keyed on the durable
  // block marker, so it holds after reload and for legacy-free stamped blocks.
  if (segment.managedCommand !== null) return true;
  if (segment.imageResults.length > 0) return true;
  // A backgrounded command/Monitor stays a standalone card for its whole life -
  // running, completed, stopped, errored, and after reload - keyed on the
  // persistent block marker. This is the durable signal: it is stamped at birth
  // from the tool input (`run_in_background` / Monitor) and is sticky, so it
  // covers the running phase too. The transient host `backgroundItems` set
  // (`promotedToolBlockIds`) keeps the card live while the host tracks it.
  if (segment.backgroundTask) return true;
  if (promotedToolBlockIds.has(segment.id)) return true;
  // Background-only terminal fallback: some terminal paths surface
  // `backgroundOutput` without the durable marker. Foreground commands never
  // capture background output, so this never promotes them. Deliberately NOT
  // keyed on `isStreaming`/`error` - those fire for foreground commands too and
  // would flash every normal command into a standalone card while it runs,
  // then collapse it back into the activity group on completion.
  return (
    isCommandLikeTool(segment.toolName) && segment.backgroundOutput !== null
  );
}

// Promote running and settled commands by their background marker or the
// host's live set. Command segments have no background output to fall back
// on, so the marker keeps the card separate after reload.
function shouldPromoteCommandSegment(
  segment: CommandSegment,
  promotedToolBlockIds: ReadonlySet<string>,
): boolean {
  if (segment.backgroundTask === true) return true;
  return promotedToolBlockIds.has(segment.id);
}

function isCommandLikeTool(toolName: string): boolean {
  return (
    activityToolKind(toolName) === "run" ||
    normalizedToolName(toolName) === "monitor"
  );
}

function activityGroupFromRun(
  id: string,
  segments: ReadonlyArray<ActivityGroupDetailSegment>,
): ActivityGroupModel {
  const summary = activityGroupSummary(segments);
  const isStreaming = segments.some(isStreamingActivitySegment);
  return {
    id,
    segments,
    isActive: isStreaming,
    isStreaming,
    label: summary,
    summary,
    activeStartedAt: activeChildStartedAt(segments),
  };
}

/**
 * Start of the currently-running tool/command (the most recently started still-
 * streaming one - tools run sequentially, so this tracks the current operation).
 * null when nothing nestable is in flight (a streaming subagent/file_change, or
 * a trailing group kept active only because the turn continues, carry no start).
 */
function activeChildStartedAt(
  segments: ReadonlyArray<ActivityGroupDetailSegment>,
): number | null {
  let latest: number | null = null;
  for (const segment of segments) {
    if (
      (segment.kind === "tool" || segment.kind === "command") &&
      segment.isStreaming &&
      (latest === null || segment.startedAt > latest)
    ) {
      latest = segment.startedAt;
    }
  }
  return latest;
}

function markTrailingActivityGroupActive(
  timeline: ReadonlyArray<ChatActivityTimelineItem>,
): ReadonlyArray<ChatActivityTimelineItem> {
  // A worker's change is not the agent's work: what the agent does goes on
  // behind it.
  const at = timeline.findLastIndex((item) => item.kind !== "worker_skills");
  const last = timeline.at(at);
  if (last?.kind !== "activity_group" || last.group.isActive) {
    return timeline;
  }
  return timeline.with(at, {
    ...last,
    group: {
      ...last.group,
      isActive: true,
    },
  });
}

function isActivitySegment(
  segment: MessageSegment,
): segment is ActivityGroupDetailSegment {
  if (isMonitorActivitySegment(segment)) return true;
  if (
    segment.kind === "tool" ||
    segment.kind === "command" ||
    segment.kind === "subagent"
  ) {
    return true;
  }
  // A permission request stands on its own card, like a question.
  if (segment.kind === "file_change") return segment.request === undefined;
  if (segment.kind === "approval") {
    return segment.decision !== null && segment.request === undefined;
  }
  // Unconditional, streaming included - see `ActivityGroupDetailSegment`. A
  // reasoning block must occupy the same container from its first token to the
  // end of the turn.
  if (segment.kind === "reasoning") return true;
  return false;
}

function commandAttemptEntryOf(segment: MessageSegment): CommandAttemptEntry {
  const id = segmentKey(segment);
  if (segment.kind === "approval" && segment.decision?.approved === false) {
    const { toolName, inputSummary } = segment;
    return { id, kind: "deniedApproval", toolName, inputSummary };
  }
  if (segment.kind === "tool" && segment.status === "errored") {
    const { toolName, inputSummary } = segment;
    return { id, kind: "failedCall", toolName, inputSummary };
  }
  return { id, kind: "other", toolName: null, inputSummary: null };
}

function isStreamingActivitySegment(
  segment: ActivityGroupDetailSegment,
): boolean {
  if (segment.kind === "approval" || segment.kind === "autonomous_resume")
    return false;
  return segment.isStreaming;
}

function shouldSuppressInlineSegment(segment: MessageSegment): boolean {
  if (segment.kind === "interview" && segment.status === "streaming") {
    return true;
  }
  return (
    segment.kind === "approval" &&
    segment.decision === null &&
    segment.request === undefined
  );
}

function buildMatchedQuestionToolIds(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlySet<string> {
  let ids: Set<string> | null = null;
  for (const segment of segments) {
    if (segment.kind !== "interview") continue;
    const toolUseId = toolUseIdFromInterviewBlockId(segment.id);
    if (toolUseId === null) continue;
    if (ids === null) ids = new Set();
    ids.add(blockKey(segment.sourceMessageId, toolUseId));
  }
  return ids ?? EMPTY_QUESTION_TOOL_IDS;
}

function isSuppressedQuestionTool(
  segment: MessageSegment,
  matchedQuestionToolIds: ReadonlySet<string>,
  hasQuestionInterview: boolean,
): boolean {
  return (
    segment.kind === "tool" &&
    isKnownInterviewDisplayToolName(segment.toolName) &&
    (matchedQuestionToolIds.has(segmentBlockKey(segment)) ||
      hasQuestionInterview)
  );
}

/**
 * Match the group summary. A measured zero milliseconds rounds up to
 * "Thought for 1s". Missing timing data yields just "Thought".
 */
export function reasoningSummaryLabel(durationMs: number | null): string {
  if (durationMs === null) return "Thought";
  return `Thought for ${thoughtClockDuration(durationMs)}`;
}

function fileOperationVerb(operation: string): string {
  const normalized = operation.toLowerCase();
  if (normalized === "create" || normalized === "add") return "Created";
  if (normalized === "delete" || normalized === "remove") return "Deleted";
  if (normalized === "rename" || normalized === "move") return "Moved";
  return "Edited";
}
