import { type BlockAddress } from "@/stores/chats/segment-block-ids";
import { v4 as uuidv4 } from "uuid";
import { create } from "zustand";
import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import type { AutoJudgeNoticeMarker } from "@traycer/protocol/persistence/chat-transcript/row-order";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  BotAnnouncement,
  BotQuestion,
  BotQuestionAnswerSet,
  BotSurfaceReference,
  BotFeedbackDraftProjection,
  ConversationRequest,
  ExternalUserMessage,
} from "@traycer/protocol/persistence/epic/messages";
import type {
  ChatQueueSteerMode,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ApprovalDecision,
  ChatSessionAnchor,
  GuiHarnessId,
  InterviewAnswer,
  InterviewDeliveryProjection,
  InterviewOutcome,
  InterviewQuestion,
  InterviewSettlementAuthority,
  ImageResolutionEntry,
  ImageGenerationResult,
  TodoItem,
  AgentUserMessage,
  BrowserAnnotationRecord,
  SlackUserMessage,
} from "@traycer/protocol/persistence/epic/schemas";
import type {
  AgentMessageDelivery,
  AgentMessageReceipt,
  AgentMessageSend,
  ArtifactOperationAction,
  BackgroundTaskOutput,
  BotSendReceipt,
  BrowserSessionReference,
  DiffSource,
  FileEditReason,
  PlanAction,
  PlanContentRef,
  AutonomousResumeTrigger,
  AutonomousResumeDeliveryPlacement,
  PlanStatus,
  PlanStep,
  AgentFailure,
  ProviderNoticeDetail,
  ProviderNoticeKind,
  ProviderNoticeReceipt,
  ProviderNoticeTone,
  ToolCallManagedCommand,
  ToolCallPersonReaction,
  ToolCallMcpAppStamp,
  ToolCallFeedbackDraftStamp,
  ToolCallSandboxCreated,
  ToolCallSkillChange,
  ToolCallSandboxSetupProposalStamp,
  ChatRequestStamp,
  ToolCallArtifactStamp,
  ToolCallQuotedPersonMessage,
  ToolInputDetail,
  WorkflowMeta,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ConnectorProposalStamp,
  TriggerProposalStamp,
  DeferredTriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import type {
  AnswersEvent,
  ConnectorLine,
  ConnectorPostStamp,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ParsedTaskTodo } from "@traycer/protocol/host/agent/gui/task-todo-tools";

export type {
  DiffSource,
  FileEditReason,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { Attachment } from "@/lib/composer/types";
import type {
  EpicArtifactKind,
  JsonContent,
} from "@traycer/protocol/common/registry";
import type {
  CheckpointFileOperation,
  TurnCheckpointManifest,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type { SnapshotSourceBlockIds } from "@/lib/chat/snapshot-source-block-ids";
import type { ArtifactFolderGrouping } from "@/lib/chat/artifact-folder-bundles";
import type { SetupCardViewModel } from "@/components/chat/segments/setup-card-segment";

import type {
  OpenContentBlock,
  OpenPlanSource,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";

export type ChatMessageRole = "user" | "assistant" | "system";

// Terminal outcome for an action segment whose turn ended before its own
// completion event arrived: `interrupted` (the user hit Stop) or `superseded`
// (a steer-restart replaced the turn). Null for the normal lifecycle
// (streaming / completed / errored) - in those cases `isStreaming` and `error`
// already carry the state. Derived from the persisted block-status enum (via
// Extract) so it stays in lockstep with it - a renamed/removed status fails to
// compile here rather than silently dropping a badge.
export type SegmentEndState = Extract<
  OpenContentBlock["status"],
  "interrupted" | "superseded"
> | null;

export interface SegmentTodoItem {
  id: string;
  status: TodoItem["status"];
  text: string;
  priority: string | null;
  activeForm: string | null;
}

export interface AssistantMarkdownImageResolution {
  readonly messageId: string;
  readonly entry: ImageResolutionEntry;
}

export interface AssistantMarkdownImageTarget {
  readonly toolBlockId: string;
  readonly rowId: string;
}

export interface AssistantMarkdownImageContext {
  readonly sourceBlockId?: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly resolutions: ReadonlyArray<AssistantMarkdownImageResolution>;
  readonly deduplicatedTargetsBySource: ReadonlyMap<
    string,
    AssistantMarkdownImageTarget
  >;
}

export interface FileChangeSegment extends SegmentSource {
  id: string;
  kind: "file_change";
  filePath: string;
  operation: string;
  diffSource: DiffSource;
  // Content-addressed snapshot refs; the before/after text is lazy-fetched on
  // expand via `snapshots.readSnapshotDiff` (not inlined in the chat doc).
  beforeHash: string | null;
  afterHash: string | null;
  // +N/−M counts persisted on the block so the collapsed header needs no fetch.
  additions: number;
  deletions: number;
  sourceBlockIds: SnapshotSourceBlockIds;
  reason: FileEditReason;
  isStreaming: boolean;
  // Terminal outcome when the turn ended mid-flight (else null). See SegmentEndState.
  endState: SegmentEndState;
  // Owning subagent block id when this change was made by a subagent (nests
  // under that subagent block). Null for top-level / main-agent changes.
  parentId: string | null;
  // The permission request this edit became (`chat.subscribe@1.54`), drawn as
  // the permission card where it sits. `paths` is every path the edit asked
  // for: this row's, then those of the approval's unstamped rows, which fold
  // into it. Absent for every other edit and from an older host.
  readonly request?: FileEditRequest;
}

export interface FileEditRequest {
  readonly stamp: ChatRequestStamp;
  readonly paths: ReadonlyArray<string>;
}

/** The worker that made a skill change shown in the chat of the bot or thread it works for. */
export interface SkillChangeWorker {
  readonly chatId: string;
  readonly name: string;
  /** Its chat is gone, so there is none to open. */
  readonly deleted: boolean;
}

/** The record supplying this block, absent for legacy and synthetic content. */
export interface SegmentSource {
  /** The original block first, then any blocks folded into its drawing. */
  blockAddresses?: readonly BlockAddress[];
  sourceMessageId?: string;
}

export interface ToolSegment extends SegmentSource {
  /** Carried into the Markdown bubble of a reply to the person. */
  assistantImageContext?: AssistantMarkdownImageContext;
  id: string;
  /** Only for locally addressing the card when two records reuse a tool id. */
  imageCardId?: string;
  kind: "tool";
  toolName: string;
  // Precomputed display data (the raw harness input is no longer persisted): the
  // ≤80-char header line + the optional expand body. `taskTodoItems` is the call
  // parsed into todo item(s) for the pinned-todo stack (null for non-task tools).
  inputSummary: string | null;
  inputDetail: ToolInputDetail | null;
  taskTodoItems: ReadonlyArray<ParsedTaskTodo> | null;
  error: string | null;
  agentMessageSend: AgentMessageSend | null;
  externalReply?: ExternalReplyStamp;
  // The shell a `traycer_run_shell` call created, stamped on the block at
  // completion. Null for every other tool call; also null on a run_shell block
  // written before the host carried this, which the start card reads as "no
  // live status to show" rather than as a deleted shell.
  managedCommand: ToolCallManagedCommand | null;
  // Where a `traycer_send_message` call landed: the receiver's transcript
  // message id, stamped on the block at completion. Lets the "Sent message"
  // card jump to that row in the receiver's scrollback. Null for every other
  // tool call, for a TUI receiver, and for sends persisted before the host
  // carried this (the card then just opens the receiver's tile).
  agentMessageReceipt: AgentMessageReceipt | null;
  // Where a cross-host send stands: queued for the other host, delivered,
  // expired or refused. Null for every other tool call, for a send delivered
  // on the same host, and for sends persisted before the host carried this.
  agentMessageDelivery: AgentMessageDelivery | null;
  // The channel post a bot's send wrote, stamped on the block at completion
  // (Tracy Bots T94). Null for every other tool call and for sends persisted
  // before the host carried this.
  botSendReceipt: BotSendReceipt | null;
  // The block's own status. Only this tells a completed call from an errored
  // one whose `error` is null; `isStreaming` and `endState` derive from it.
  status: Extract<OpenContentBlock, { type: "tool_call" }>["status"];
  isStreaming: boolean;
  // Terminal outcome when the turn ended mid-flight (else null). See SegmentEndState.
  endState: SegmentEndState;
  // True when `status === "errored"` was an explicit stop (deadline-killed
  // Monitor, user-stopped command) rather than a genuine failure. Drives a
  // neutral "stopped" badge in place of the destructive error treatment.
  stopped: boolean;
  // Latest intermediate progress line for an in-flight call (replace-latest;
  // null when the harness reports none). Shown only while streaming.
  progress: string | null;
  // Capped terminal output from a backgrounded command/monitor once it settles.
  backgroundOutput: BackgroundTaskOutput | null;
  // Persistent: true for a backgrounded command/Monitor (Bash run_in_background
  // or the Monitor tool). Drives standalone-card promotion across the whole
  // lifecycle - running -> completed/stopped/errored -> reload - so it never
  // collapses back into the generic activity group. `null` means "not yet
  // known" (mid-stream, before the classifier has seen enough input) -
  // consumers treat it like `false` (no promotion) without treating it as a
  // confirmed negative.
  backgroundTask: boolean | null;
  // Wall-clock start of the call. Drives the elapsed heartbeat while running.
  startedAt: number;
  // Completed background command/Monitor duration; null while streaming, for
  // non-background tools, or when persisted data predates immutable tool start.
  durationMs: number | null;
  // Owning subagent block id when this call was made by a subagent (nests under
  // that subagent block). Null for top-level / main-agent tool calls.
  parentId: string | null;
  /** Generated images carried by chat.subscribe@1.6. Normalized at projection. */
  imageResults: ReadonlyArray<ImageGenerationResult>;
  artifact: ToolCallArtifactStamp | null;
  // The MCP App the call rendered, stamped by the host (`chat.subscribe@1.22`).
  // Null for every other call, and on a harness without app support.
  mcpApp: ToolCallMcpAppStamp | null;
  // Feedback the call drafted for the reader to send or skip (null for every
  // other call). Routes the call to the draft's card.
  feedbackDraft: ToolCallFeedbackDraftStamp | null;
  readonly sandboxSetupProposal?: ToolCallSandboxSetupProposalStamp;
  // A connector the host proposed on this call. Absent for every other call
  // and from an older host. The card reads the catalogue id and dismissal.
  readonly connectorProposal?: ConnectorProposalStamp;
  readonly triggerProposal?: TriggerProposalStamp;
  readonly deferredTriggerProposal?: DeferredTriggerProposalStamp;
  // A webhook the bot added, showed or asked for. Absent for every other call.
  readonly webhook?: WebhookStamp;
  // A message the call posted into a service: drawn as the message, with what
  // became of it under it.
  readonly connectorPost?: ConnectorPostStamp;
  readonly reading?: "must_read" | "skippable";
  // The one quiet line the call leaves in the conversation.
  readonly connectorLine?: ConnectorLine;
  // The outside message this call answers, which it folds with.
  readonly answersEvent?: AnswersEvent;
  // The question or secret request this call raised for a person
  // (`chat.subscribe@1.54`), or its request to hear more in a place: one of
  // `input`, `secret` and `listening` is always there.
  // Absent for every other call and from an older host.
  readonly request?: ChatRequestStamp;
  // A sandbox the agent created, on the block the host writes for it beside
  // the agent's own call. Routes the block to the sandbox card. Absent for
  // every call the agent made.
  readonly sandbox?: ToolCallSandboxCreated;
  // A skill an agent's skill tool changed, on the block the host writes for it
  // (`chat.subscribe@1.61`). Routes the block to the skill card. Absent for
  // every call the agent made.
  readonly skillChange?: ToolCallSkillChange;
  // Whose change that is, when one of the chat's workers made it: a segment the
  // app lays into the turn it was made in, which no block of the chat holds.
  // Absent for the agent's own.
  readonly skillChangeBy?: SkillChangeWorker;
  // Set with `skillChangeBy`: whether that change decided what waited on the
  // skill. `skillChange` reads as any live change's, even when it left the
  // skill as it was.
  readonly skillChangeSettles?: boolean;
  // The person's message a send to them answers, as the host read it from the
  // conversation when it accepted the send (`chat.subscribe@1.52`). Absent for
  // every other call and from an older host.
  quotedPersonMessage?: ToolCallQuotedPersonMessage;
  // The messages the person can send back with one click, on a send to them
  // the host accepted (`chat.subscribe@1.59`). Absent for every other call,
  // for a send that offers none, and from an older host.
  readonly nextSteps?: readonly string[];
  // The bot's reaction to one of the person's messages, on the `traycer_react`
  // call the host accepted (`chat.subscribe@1.53`). Absent for every other
  // call and from an older host. Never a send: no reader of a bot's message to
  // the person sees it.
  readonly personReaction?: ToolCallPersonReaction;
}

// Recursive: a subagent's own children can themselves be nested subagent
// cards (any spawn depth). Every entry renders, in order, inside the owning
// card through the ordinary segment renderers (`SubagentConversation` in
// `subagent-conversation.tsx`): the subagent's prose and reasoning, its tool /
// command / file-change activity, notices, errors and nested agents. The same
// list also feeds spawn-row suppression, the turn-level "Changes" group and
// jump-to-block.
export type SubagentChildSegment =
  | ToolSegment
  | FileChangeSegment
  | CommandSegment
  | SubagentSegment
  | ProviderNoticeSegment
  | TextSegment
  | ReasoningSegment
  | ErrorSegment;

// A durable provider-generated notice (Codex model reroute / safety
// verification / buffering, and future harness equivalents), projected from a
// `text` content block whose `providerNotice` enrichment is set. Renders as a
// compact row - see `ProviderNoticeSegment` in
// `components/chat/segments/provider-notice-segment.tsx`.
export interface ProviderNoticeSegment {
  id: string;
  kind: "provider_notice";
  status: "streaming" | "completed" | "errored";
  // WHICH notice this is, carried straight off the block's `providerNotice`.
  // Dropped here until the provider-fallback surfaces needed it: the fallback
  // arms render differently from the harness ones - `fallback_applied` prints
  // its title without its message, a receipt-carrying `fallback_settled` is
  // absorbed into the settled card, and the live announcer speaks only the
  // fallback kinds - and none of that can be inferred from a tone and a title.
  noticeKind: ProviderNoticeKind;
  /** Local display choice for a transient Codex retry; never persisted. */
  presentation?: "retry";
  tone: ProviderNoticeTone;
  title: string;
  message: string | null;
  details: ReadonlyArray<ProviderNoticeDetail>;
  /**
   * The settled routing account (`chat.subscribe@1.18`), or `null`.
   *
   * Non-null on exactly one notice per ended traversal - the `fallback_settled`
   * notice the host writes onto the latest attempt's row - and that is what
   * composes the settled card (`routingSettledNoticeId`). `null` covers both
   * "recorded, no receipt" (every superseded settlement notice) and "never
   * recorded" (an older host, whose key is absent): both stay dividers, so the
   * projection folds the wire's absent key with `?? null` rather than carrying
   * the distinction.
   *
   * Required rather than optional so every builder of this segment states it:
   * the wire key is optional, and a copy that picks fields instead of spreading
   * them drops it without the compiler noticing.
   */
  receipt: ProviderNoticeReceipt | null;
  // Owning subagent block id when this notice arrived on a subagent's thread
  // (nests under that subagent block). Null for a top-level notice.
  parentId: string | null;
}

export interface ReasoningSegment {
  id: string;
  kind: "reasoning";
  markdown: string;
  isStreaming: boolean;
  // Thinking duration once completed (`null` while streaming or for blocks
  // persisted before `startedAt` existed). Drives the "Thought for Xs" label.
  durationMs: number | null;
  // Owning block id when a subagent did the thinking (nests under that card).
  // Present only on a parented block, like `browserSession` on text.
  parentId?: string;
}

// A subagent's prose nests under its card through `parentId`, exactly like its
// reasoning; a top-level (main-agent) text segment carries none.
export type TextSegment = Extract<MessageSegment, { kind: "text" }>;

// An error on a subagent's own thread (an OpenCode import parents the child's
// abort) nests under that card through `parentId`.
export type ErrorSegment = Extract<MessageSegment, { kind: "error" }>;

export interface CommandSegment {
  id: string;
  kind: "command";
  command: string;
  cwd: string | null;
  exitCode: number | null;
  isStreaming: boolean;
  // Terminal outcome when the turn ended mid-flight (else null). See SegmentEndState.
  endState: SegmentEndState;
  // Latest intermediate progress line, mirroring `ToolSegment.progress` so the
  // streaming footer is one shared component. Commands carry no progress signal
  // today (always null); kept for symmetry and a future `command.progress`.
  progress: string | null;
  // Wall-clock start of the command (block timestamp; stays anchored while
  // streaming). Drives the elapsed heartbeat shown while it runs.
  startedAt: number;
  // Persistent: true once the harness promoted this command to a backgrounded
  // one (Codex yields a long-running exec to the background at the parent
  // turn's end). Drives standalone-card promotion across the whole lifecycle -
  // running -> completed/stopped -> reload - exactly like
  // `ToolSegment.backgroundTask`. `null` means "not yet known" and is treated
  // like `false` without being a confirmed negative.
  backgroundTask: boolean | null;
  // True when the terminal outcome was an explicit stop (the host terminated
  // the backgrounded command) rather than a real non-zero exit. Drives a
  // neutral "Stopped" badge in place of the destructive exit-code treatment.
  stopped: boolean;
  // Owning subagent block id when this command was run by a subagent (nests
  // under that subagent block). Null for top-level / main-agent commands.
  parentId: string | null;
}

export interface SubagentSegment extends SegmentSource {
  id: string;
  kind: "subagent";
  // A tool owning child blocks is re-cast as this card. Keep that tool's own
  // results visible on the parent card; ordinary subagents carry an empty list.
  toolImageResults: ReadonlyArray<ImageGenerationResult>;
  name: string | null;
  agentType: string | null;
  task: string | null;
  progressUpdates: ReadonlyArray<string>;
  result: string | null;
  isStreaming: boolean;
  // Terminal outcome when the turn ended mid-flight (else null). See SegmentEndState.
  endState: SegmentEndState;
  // True when `status === "errored"` was an explicit stop rather than a
  // genuine failure - mirrors ToolSegment.stopped. Drives a neutral "stopped"
  // badge in place of the destructive error treatment.
  stopped: boolean;
  // Immutable spawn time, driving the live elapsed heartbeat on the card while
  // running. Null for blocks persisted before this field existed.
  startedAt: number | null;
  // Total run duration once finished (spawn -> completion); null while streaming
  // or when `startedAt` is unknown. Drives the static "Ns" label, mirroring
  // reasoning's "Thought for Xs".
  durationMs: number | null;
  // The spawning tool_call block id (Claude's Task/Agent tool). The timeline
  // builder drops the matching top-level tool segment so the card is the sole
  // representation. Null for harnesses that emit no separate spawn tool call.
  spawnToolCallId: string | null;
  // Owning subagent block id when this agent was itself spawned by another
  // agent (nests under that parent's card, any depth). Null for a top-level
  // agent.
  parentId: string | null;
  // Present iff this card is a workflow run's dual-written card - the rich
  // fleet data (intent, activity timeline, fleet counts, tokens) an old reader
  // can't render. Null for an ordinary agent card.
  workflowMeta: WorkflowMeta | null;
  // The subagent's own conversation nested under this block, keyed off each
  // child segment's `parentId === this.id` - prose, reasoning, tool calls,
  // file changes, commands, notices, errors AND nested agent cards (any
  // depth), in block order. All of it renders inside the card.
  children: ReadonlyArray<SubagentChildSegment>;
}

export interface ApprovalSegment {
  id: string;
  kind: "approval";
  toolName: string | null;
  description: string | null;
  // Precomputed expand body for the pending tool's input (raw input not stored).
  inputSummary: string | null;
  inputDetail: ToolInputDetail | null;
  decision: ApprovalDecision | null;
  // The permission request this prompt became (`chat.subscribe@1.54`): drawn
  // as the permission card where it sits. Absent for every other prompt and
  // from an older host.
  readonly request?: ChatRequestStamp;
  // How the change this prompt asked about ended (`chat.subscribe@1.74`).
  // Absent until it has, for every other prompt and from an older host.
  readonly connectorLine?: ConnectorLine;
}

export interface PlanSegmentModel {
  id: string;
  kind: "plan";
  planId: string;
  planStatus: PlanStatus;
  harnessId: string;
  source: OpenPlanSource;
  title: string | null;
  summary: string | null;
  markdownPreview: string;
  fullContentRef: PlanContentRef | null;
  steps: ReadonlyArray<PlanStep>;
  actions: ReadonlyArray<PlanAction>;
  approvalId: string | null;
  supersededByPlanId: string | null;
  isStreaming: boolean;
  contentIdentity: string;
}

/**
 * The merged file change behind an artifact card (first-before → last-after
 * across any coalesced edits), carried on the `artifact_operation` block itself
 * so it's available the moment the edit completes - no wait for turn-end
 * checkpoint capture. Null when no snapshot was captured (bash delete / post-hoc
 * edit). The card lazy-fetches the before/after by hash on expand.
 */
export interface ArtifactSegmentChange {
  beforeHash: string | null;
  afterHash: string | null;
}

/**
 * A semantic artifact create / update / delete card. The card resolves the live
 * title / ticket status / deletion tombstone reactively from the open-epic
 * projection by `artifactId`; `title` is a fallback when no projection
 * title is available. `kind` is the segment
 * discriminant, so the artifact's own kind is named `artifactKind`.
 */
export interface ArtifactOperationSegment extends SegmentSource {
  id: string;
  kind: "artifact_operation";
  operation: ArtifactOperationAction;
  artifactKind: EpicArtifactKind;
  artifactId: string;
  title: string | null;
  change: ArtifactSegmentChange | null;
  /** When the block last changed: its latest edit, for the day it is drawn in. */
  changedAt: number;
}

/**
 * One artifact row inside a "Changes" group / accumulated panel, derived from a
 * checkpoint manifest entry's artifact tag. Title/kind are fallbacks; the live
 * title is re-resolved from the open-epic projection by `artifactId`. The hashes
 * back a click → merged-diff open.
 */
export interface ArtifactChangeRow {
  artifactId: string | null;
  artifactKind: EpicArtifactKind | null;
  title: string | null;
  operation: CheckpointFileOperation;
  filePath: string;
  beforeHash: string | null;
  afterHash: string | null;
}

/**
 * One row of the "Changes" group's artifact list: a single artifact change, or
 * every changed file of one html / canvas artifact.
 */
export type ArtifactChangeEntry = ArtifactFolderGrouping<ArtifactChangeRow>;

export type MessageSegment = SegmentContent & SegmentSource;

type SegmentContent =
  | {
      id: string;
      kind: "text";
      markdown: string;
      externalReply?: ExternalReplyStamp;
      /** Set on a message the bot posted into a service, drawn from its call. */
      connectorPost?: ConnectorPostStamp;
      reading?: "must_read" | "skippable";
      /** The outside message it is about, which it folds with. */
      answersEvent?: AnswersEvent;
      /**
       * The messages the person can send back with one click, on a bot's
       * message to the person the Focused view draws from its send. Absent
       * on every other text and on a message that offers none.
       */
      nextSteps?: readonly string[];
      /** The text block's own timestamp, so a later status does not move it. */
      sentAt?: number;
      browserSession?: BrowserSessionReference;
      isStreaming: boolean;
      assistantImageContext?: AssistantMarkdownImageContext;
      // Owning subagent block id when this is a subagent's prose; absent for
      // the main agent's own text. See `ReasoningSegment.parentId`.
      parentId?: string;
    }
  | ReasoningSegment
  | ToolSegment
  | FileChangeSegment
  | {
      id: string;
      kind: "file_change_group";
      files: ReadonlyArray<FileChangeSegment>;
      // Artifact changes in the same turn, rendered as titled rows alongside
      // the file rows. Derived from the checkpoint manifest's artifact entries.
      artifacts: ReadonlyArray<ArtifactChangeEntry>;
      checkpointManifest: TurnCheckpointManifest | null;
      hasLaterOverlappingChanges: boolean;
    }
  | CommandSegment
  | SubagentSegment
  | ApprovalSegment
  | ArtifactOperationSegment
  | PlanSegmentModel
  | ProviderNoticeSegment
  | {
      id: string;
      kind: "todo";
      items: ReadonlyArray<SegmentTodoItem>;
    }
  | {
      id: string;
      kind: "error";
      message: string;
      recoverable: boolean;
      code: string | null;
      /**
       * The host's typed description of WHY the turn died, stamped once at the
       * emitter and carried unchanged. `null` on rows persisted before the
       * field existed, and on any row from a host below the line that sends it.
       *
       * Read rather than re-derived, which is the whole point of the payload:
       * `message` and `code` are provider prose, and the fallback affordances
       * on this row (which rungs are eligible, whether a reset time may be
       * rendered as a time) turn on a classification that must agree with the
       * one the engine acted on.
       */
      failure: AgentFailure | null;
      /**
       * When the failure happened, in the Host's clock: the persisted block's
       * own `timestamp`, which the Host stamps on the `error` event at the
       * fault. A report filed from this row carries it, since the report
       * click can come long after. `null` where the row has no Host time of
       * its own (a tool's failure, projected from a tool row that keeps only
       * its start).
       */
      hostTimestamp: number | null;
      // Owning subagent block id when the error ended a subagent's own thread;
      // absent for a turn-level error. See `ReasoningSegment.parentId`.
      parentId?: string;
    }
  | {
      id: string;
      kind: "compaction";
      status: "streaming" | "completed" | "errored";
      notApplied: boolean;
      trigger: "auto" | "manual" | null;
      preTokens: number | null;
      postTokens: number | null;
      durationMs: number | null;
      summary: string | null;
      error: string | null;
    }
  | {
      id: string;
      kind: "autonomous_resume";
      deliveryPlacement?: AutonomousResumeDeliveryPlacement;
      triggers: ReadonlyArray<AutonomousResumeTrigger>;
    }
  | InterviewSegment
  | {
      id: string;
      kind: "forked-chat-link";
      viewTabId: string;
      sourceChatId: string;
      sourceChatTitle: string;
      sourceHostId: string;
    }
  | {
      id: string;
      kind: "auto-judge-unattended-denial";
      /**
       * Synthesized in `rendered-messages` from an `approval.denied` event
       * whose auto-mode journal metadata says nobody was there to ask - the
       * event itself is the record. Both fields are `null` when the journal
       * recorded no rule or reason; the row exists on the attendance fact
       * alone.
       */
      rule: string | null;
      reason: string | null;
    }
  | {
      id: string;
      kind: "auto-judge-notice";
      /**
       * Synthesized in `rendered-messages` from the `permission.blocked` event
       * a host journals for an auto-mode judge notice - the event itself is
       * the record. `message` is the host's notice, drawn verbatim; `marker`
       * says which of the three it is.
       */
      marker: AutoJudgeNoticeMarker;
      message: string;
    }
  | {
      id: string;
      kind: "imported-chat-marker";
      /**
       * Synthesized in `rendered-messages` from the chat's `chat.imported`
       * event and never persisted - the event itself is the record.
       */
      sourceProvider: GuiHarnessId;
      importedAt: number;
      sourceCwd: string;
    }
  | {
      id: string;
      kind: "setup-card";
      /**
       * Consolidated worktree-setup view-model (deriver output). The segment
       * is synthesized in `rendered-messages` for a `role: "system"` row and is
       * never persisted, so it carries the tab-scoped `viewTabId` the card needs
       * for its focus-terminal path rather than threading a per-row prop.
       */
      model: SetupCardViewModel;
      viewTabId: string;
      /**
       * The raw triggering message id this card is
       * associated with (`SetupCardRow.triggeringMessageId`) - `null` only
       * for the genesis card or a defensive creating-event-without-id shape.
       * A card whose trigger never became (or no longer is) an anchor
       * target - queued/steered/branched/deleted - keeps this id but FLOATS
       * by `createdAt` instead of interleaving (`rendered-messages.ts`'s
       * `floatingCards`), so it can land directly above a completely
       * unrelated row by coincidence. Anchor-target substitution must
       * verify this identity against the row it's evaluating, not just
       * array adjacency, which a floating card can satisfy by chance.
       */
      anchorMessageId: string | null;
      /**
       * True only for the pinned genesis card
       * (the chat's back-filled initial worktree, unconditionally unshifted
       * to row index 0 - it has no triggering send to match against, so it
       * substitutes for whatever the chat's first row is).
       */
      isGenesisPin: boolean;
    };

export interface InterviewSegment extends SegmentSource {
  id: string;
  kind: "interview";
  /** Block status: "streaming" while pending, otherwise resolved/errored. */
  status: "streaming" | "completed" | "errored";
  toolName: string | null;
  questions: ReadonlyArray<InterviewQuestion>;
  answers: ReadonlyArray<InterviewAnswer>;
  draftAnswers: ReadonlyArray<InterviewAnswer>;
  outcome: InterviewOutcome | null;
  settlement: InterviewSettlementAuthority | null;
  error: string | null;
  delivery: InterviewDeliveryProjection | null;
  /**
   * True when this question was carried into a fork without being answered
   * (the host settles the copied block with a `forkedWithoutAnswer` marker).
   * Rendered as inline reference — expanded, with carried-from-the-original
   * copy — instead of a misleading "Answered 0 of N" summary.
   */
  forkedWithoutAnswer: boolean;
  /** The outside message it is asked for, which it folds with. */
  answersEvent?: AnswersEvent;
}

/**
 * Inter-agent provenance attached to a `role: "user"` message whose
 * sender was another agent (via `agent.sendMessage`). `null` for
 * human-authored user messages and for assistant turns. The receiver
 * GUI renders an agent-sourced row with distinct styling and a footer
 * that surfaces the sender id and (when `expectReply` is true)
 * instructions for replying via the CLI.
 */
export interface AgentSenderInfo {
  readonly agentId: string;
  /**
   * Sender's chat/agent title captured when the message was delivered.
   * Used as the display name fallback when the sender is no longer in the
   * live epic projection (e.g. cross-host) so we still show a name rather
   * than a raw id.
   */
  readonly senderTitle: string | null;
  readonly expectReply: boolean;
  readonly responseId: string | null;
}

/**
 * In-progress run state of the assistant turn this row renders. Mirrors the
 * host-owned chat `runStatus` (minus `idle`) and is only non-null for the
 * single active turn, so the response row can show a "Working…" indicator
 * for the whole turn (first message and every multi-turn send) and flip to
 * "Stopping…" the moment a stop is requested. Always `null` for user rows
 * and completed assistant turns.
 */
export type ChatMessageRunState = "running" | "stopping";

export interface ChatMessageSteerBadge {
  readonly status: "requested" | "steering" | "steered";
  readonly mode: ChatQueueSteerMode | null;
}

/**
 * Per-turn agent run metadata for an assistant row, surfaced in the elapsed
 * footer's info tooltip (provider, profile, model, reasoning effort, fast
 * mode). Only
 * set on assistant rows; `null` for user/system rows and assistant turns that
 * predate the persisted `reasoningEffort` / `serviceTier` fields.
 */
export interface AssistantTurnMeta {
  /**
   * Raw harness id, used to pick the provider's mono icon for the footer. An
   * open string: a transcript row's sender may name a harness this build does
   * not know (`chat.subscribe@1.22`), and `HarnessIcon` draws a neutral square
   * for one.
   */
  readonly provider: string;
  readonly providerLabel: string;
  /** Profile label snapshotted when the turn's provider session was minted. */
  readonly profileLabel: string | null;
  /**
   * NAME of the environment variable whose credential actually authenticated
   * this turn, recorded by the host at spawn time; `null` when the turn ran on
   * the profile named by `profileLabel`.
   *
   * The two fields answer different questions and can disagree - that
   * disagreement is the whole point. `profileLabel` is the account the user
   * SELECTED; this is the credential the provider CLI actually USED, and a CLI
   * prefers an env key/token over its own signed-in store. When this is
   * non-null the tooltip annotates the profile row, because "Local sign-in"
   * on its own would otherwise be a confident, wrong answer to "what ran this?"
   *
   * Read, never derived: the host stamps it on the turn record from the spawn
   * env. Recomputing it here would describe today's environment rather than
   * this turn's.
   */
  readonly envCredentialVar: string | null;
  readonly modelLabel: string | null;
  /** Raw persisted reasoning effort id from the host turn. */
  readonly reasoningEffort: string | null;
  /** Picker-style label resolved from the selected model's reasoning options. */
  readonly reasoningEffortLabel: string | null;
  readonly serviceTier: string | null;
  readonly serviceTierLabel: string | null;
  /**
   * Cumulative cost for the turn in USD, from the turn's final usage (either
   * reported by the provider SDK or estimated from public catalog rates).
   * `null` when unavailable and for live/pending turns whose cost isn't known
   * until completion.
   */
  readonly costUsd: number | null;
  /**
   * `true` when `costUsd` was estimated from public catalog rates rather than
   * reported directly by the provider SDK. `false` when exact or absent.
   */
  readonly costEstimated: boolean;
}

/**
 * Present when the user (or a cascaded `agent.stop`) ended this turn via the
 * persisted `turn.stopped` chat event, rather than the turn finishing
 * naturally. Drives the "Stopped · Nm Xs" elapsed-footer variant and its
 * tooltip detail. Stamped only on the completed turn's last assistant row
 * (mirrors `completedAt`); `null` for every other terminal outcome - a
 * natural completion (`turn.completed`) or an interruption (`turn.interrupted`,
 * e.g. a steer-restart). Determined solely by which event landed, not by the
 * turn's segment content: a stopped turn whose last segment happens to be an
 * `error` block still gets this stamped (a mid-turn failure doesn't change
 * why the turn actually ended).
 */
export interface ChatMessageStoppedInfo {
  readonly stoppedAt: number;
  readonly reason: string | null;
  /**
   * Whether the TURN (not necessarily this specific row) produced response
   * output before it was stopped. An `autonomous_resume` divider is a turn
   * boundary, not a response. A split turn's stamped row is sometimes a
   * content-less boundary marker synthesized after a trailing steer bubble -
   * its own `segments` are empty even though an earlier row in the same turn
   * has real content. `false` drives a short Stop note; `true`
   * drives the full "Stopped · Nm Xs" footer even on a row with no segments
   * of its own.
   */
  readonly turnHadOutput: boolean;
  /** A previous, interrupted part of the same answer already said something. */
  readonly earlierReply?: true;
  /**
   * Every assistant segment in the turn, in order and BY REFERENCE. A
   * content-less boundary row's own segments can never supply copyable text,
   * so the elapsed footer's copy button reads these instead of the row-local
   * ones whenever the row itself is empty - see `AssistantMessageBody`, which
   * runs `collectAssistantReplyText` over them at render time.
   *
   * Deliberately not the joined string: materializing it here kept a second
   * full copy of the turn's prose alive for every stopped turn in the
   * transcript, for the sake of a copy button that needs it only when the row
   * it belongs to is on screen. The pointer array costs a word per segment.
   */
  readonly turnReplySegments: ReadonlyArray<MessageSegment>;
}

/**
 * How a finished background-event turn ended when it drew no reply: a provider
 * turn ran and said nothing (`no-reply`, with its elapsed time), or no turn
 * picked the event up at all (`not-resumed`).
 */
export type BackgroundEventEnding =
  | { readonly kind: "no-reply"; readonly elapsedMs: number }
  | { readonly kind: "not-resumed" };

/** One background event whose own row was folded into a later card. */
export interface FoldedBackgroundEvent {
  /** Unique per entry: the folded row's id and the trigger's place in it. */
  readonly key: string;
  readonly trigger: AutonomousResumeTrigger;
  readonly ending: BackgroundEventEnding;
}

/** One message Traycer sent the agent, in a row that draws a run of them. */
export interface TraycerNotice {
  /** The id of the notice's own row. */
  readonly id: string;
  readonly text: string;
  readonly sentAt: number;
}

/**
 * The `statusLabel` of a person's message the host has and no turn has taken
 * yet: in the host's queue, waiting for a safe point in a running turn or for
 * the next one, or a send of this device's the host has acknowledged. A copy
 * the host has not acknowledged yet says "Sending".
 */
export const WAITING_STATUS_LABEL = "Sent";

export interface ChatMessage {
  readonly workingVerbSeed?: string;
  id: string;
  role: ChatMessageRole;
  /**
   * The row's words as plain text. Empty on another agent's message whose
   * text the focused view was not sent: `structuredContent` says so
   * (`isTextLeftOut`).
   */
  content: string;
  segments: ReadonlyArray<MessageSegment>;
  /**
   * The request this user row opened in a bot conversation (Tracy Bots), or
   * absent on every row outside one. `resolvedAt: null` is an OPEN request;
   * a resolved one may name the bot's reply row by `resolvedByMessageId`.
   * Carried from the persisted row untouched: the resolution state lives on
   * the USER row, never on the reply, so this is the one place a surface
   * reads it.
   */
  conversationRequest?: ConversationRequest;
  /**
   * A member's answers to a bot's question card sent together (T167): each
   * question with its answer, or Skipped, drawn in place of the row's text.
   * Absent on every other row.
   */
  questionAnswers?: BotQuestionAnswerSet;
  /**
   * The Slack message this user row is, in a bot session that runs a Slack
   * thread or DM: who wrote it in Slack, and the files it did not carry.
   * Absent on every other row.
   */
  slackMessage?: SlackUserMessage;
  outsideInputs?: {
    readonly unloadedStarter?: string;
    readonly origins: ReadonlyMap<string, string> | undefined;
    readonly byRow: ReadonlyMap<
      string,
      { outsideOnly: boolean; target?: string }
    >;
  };
  joiningOutside?: boolean;
  excludedOutside?: true;
  /** Drawn from the projected queue, including a waiting service message. */
  queuedPrompt?: true;
  /** A service message waiting for this bot's paused queue to resume. */
  heldOutside?: true;
  /** Attributed vendor sender, present only on an external message. */
  externalMessage?: Pick<
    ExternalUserMessage,
    | "sender"
    | "replyable"
    | "late"
    | "deliveryId"
    | "occurredAt"
    | "fromCreator"
    | "place"
    | "note"
    | "event"
    | "ended"
    | "webhook"
  >;
  /**
   * The key of the turn that took in this webhook request, once that turn has
   * ended by itself. Absent while the turn runs or is not loaded, when it was
   * stopped, interrupted or failed, and on every other row.
   */
  finishedInTurn?: string;
  /**
   * The announcement this assistant row is, on a bot channel (Tracy Bots):
   * its kind and the one thing it points at. Absent on every other row.
   */
  announcement?: BotAnnouncement;
  /**
   * The choices a bot reply offers the person (Tracy Bots, decision 56),
   * each a button that posts it as their next message on that surface.
   * Absent on every other row.
   */
  options?: ReadonlyArray<string>;
  /**
   * The questions a bot's row asks without waiting (Tracy Bots, decision
   * 121), each with how it was settled: drawn as the question card in place
   * of the row's text and `options`, which are there for an older client.
   * Absent on every other row.
   */
  question?: BotQuestion;
  /**
   * What in a task a bot's post points at (Tracy Bots T89) - a question, an
   * approval, a browser session or an artifact - with how it was settled:
   * drawn as a card under the row's text, which stands alone for an older
   * client. Absent on every other row.
   */
  surface?: BotSurfaceReference;
  feedbackDraft?: BotFeedbackDraftProjection;
  /**
   * The message a row answers, by its message id: on a bot's row, the
   * member's post its direct reply answers (Tracy Bots, reply mode
   * `direct`); on a member's row, the message they chose to reply to.
   * Absent on every other row.
   */
  repliesTo?: string;
  /**
   * The picture of the member who wrote this user row, in a bot
   * conversation whose member directory knows one. Absent on every other
   * row, and on a member with no picture.
   */
  senderAvatarUrl?: string;
  /**
   * The member who wrote this user row, in a bot conversation: what the
   * row's picture is hashed from when it has none, as everywhere else the
   * member is drawn. For a message from outside, a key of its writer's own
   * (`outside:`), never a member's id. Absent on every other row.
   */
  senderUserId?: string;
  structuredContent: JsonContent | null;
  attachments: ReadonlyArray<Attachment>;
  browserAnnotations?: ReadonlyArray<BrowserAnnotationRecord>;
  settings: ChatRunSettings | null;
  createdAt: number;
  /**
   * Wall-clock time this row's event actually happened, which is what the
   * transcript stamp reads. Defaults to `createdAt`.
   *
   * The two differ wherever a row's `createdAt` has been moved to keep the
   * transcript in order: `createdAt` is the canonical SORT key, so a nested
   * steer bubble is re-anchored to its turn's start to stay contiguous with
   * the slices around it. That anchor is not when the person sent the steer,
   * and rendering it as one would silently report the wrong time.
   */
  sentAt?: number;
  /**
   * Wall-clock start of the assistant turn: the elapsed timer measures from
   * it, and the footer's hover card reports it as `Started`. Defaults to
   * `createdAt`; differs when a persisted notification is adopted by a later
   * provider run but must keep its original transcript position.
   */
  elapsedStartedAt?: number;
  /**
   * Whether every assistant segment in this completed turn is an
   * `autonomous_resume` divider. Stamped only on the turn's final assistant
   * row; `undefined` on live and non-final rows.
   */
  turnHasOnlyAutonomousResumeSegments?: boolean;
  /**
   * Set on the transcript's last row when it is a background event no
   * provider turn has adopted AND the host still reports the chat working:
   * the event may yet be handed to the agent, so its card does not say how
   * the turn ended. Absent everywhere else, including on the same row once
   * the chat goes idle - at which point the card reads "Agent not resumed".
   */
  autonomousResumeOwed?: boolean;
  /**
   * Earlier background events from the same source that the agent let pass,
   * oldest first, which this row's background card shows in place of their
   * own rows (`foldBackgroundEventRows`). Absent on every row that folds
   * nothing in, and on the folded rows themselves, which leave the list.
   */
  foldedBackgroundEvents?: ReadonlyArray<FoldedBackgroundEvent>;
  /**
   * The notices this row draws, its own last: one, or a run of them with
   * nothing between (`foldTraycerNoticeRows`). Absent on every other row.
   */
  traycerNotices?: ReadonlyArray<TraycerNotice>;
  /** Drawn with a small gap under it, beside a notice from Traycer. */
  closeToNext?: boolean;
  /**
   * The host turn this assistant row belongs to. Absent on user rows, on
   * synthesized event rows, and on records persisted before `turnId` existed.
   *
   * It exists so a row can be matched against a turn id the HOST names - the
   * error card's manual-rung affordances, which must attach to the one failed
   * attempt the host is describing and to no other row, so a transcript
   * holding three failed attempts offers them once rather than three times.
   *
   * Deliberately NOT the row id, which is `assistant:<turnKey>` and is a
   * presentation key: `assistantTurnKey` synthesizes `ts:<timestamp>` for a
   * legacy record, so splitting the row id would compare a timestamp against a
   * turn id. Absent here means "this row has no turn identity", which is the
   * same answer as "not the failed attempt" - so a row that never sets it
   * renders no actions rather than the wrong ones.
   */
  turnId?: string;
  /**
   * The id of the ONE error segment on this row that carries the manual
   * recovery actions (Retry / Switch… / Wait), or absent when this row carries
   * none.
   *
   * `turnId` says which host attempt a row belongs to; this says which SEGMENT
   * inside the row the affordances hang off. Both are needed, and neither
   * substitutes for the other: a failed turn routinely carries several error
   * blocks that all share one `turnId` (the queue-pause notice the host appends
   * beside the failure, a non-terminal extension error before the real
   * terminal), and a turn that was steered splits into several ROWS that also
   * all share it. Turn identity alone therefore selects a set, not a place.
   *
   * Resolved once per turn over the complete pre-split block list by
   * `manualRungAnchorSegmentId` - read its doc for the predicate and for why
   * the per-row walk it replaced was wrong across a split - and stamped on the
   * single row that contains the chosen segment. Every other row of the turn
   * leaves it absent, which is the same answer a row with no error at all
   * gives, so a reader needs no special case for either.
   *
   * Absent rather than `null` for `turnId`'s reason one field up: an explicit
   * `undefined` would be a present key whose value must not be read as an
   * identity.
   *
   * `renderAssistantTurnRows` is the only writer, and that is safe rather than
   * merely tidy: of the three other assistant rows `rendered-messages.ts`
   * builds, two carry `segments: []` and can hold no anchor, and the third -
   * the synthesized notification-anchor row - carries one error segment on
   * purpose and no `turnId`, so it offered no rungs before this field existed
   * and offers none now. Absence here and absence there agree.
   */
  manualRungAnchorId?: string;
  /**
   * The settled routing notice this row's recovery card absorbs, or absent.
   *
   * Set only beside {@link manualRungAnchorId}, and only when the SAME row also
   * carries a top-level provider notice with a non-null `receipt` - the one
   * notice a failure settlement writes onto the latest attempt's row. The row
   * then renders ONE settled card where the anchor error was (headline, receipt,
   * actions) and the notice renders nothing of its own; without it the notice
   * stays a divider and the error card keeps its actions, which is what an
   * older host's transcript gets.
   *
   * Stamped by the same pass as the anchor (`withManualRungAnchor`) and for the
   * same reason: a turn split by a steer is several rows, and the pairing is a
   * fact about the row that holds both halves.
   */
  routingSettledNoticeId?: string;
  /**
   * Whether this completed row should render the elapsed footer. `false` for
   * a background-completion notification that no provider turn adopted; its
   * non-null `completedAt` still records terminal state for transcript
   * consumers.
   */
  showCompletionFooter?: boolean;
  /**
   * Wall-clock time the assistant turn finished, in ms. Non-null only for
   * completed assistant rows. It records terminal state; the optional
   * `showCompletionFooter` flag controls whether that state also renders a
   * "Worked for Nm Xs" footer. Always `null` for user rows, pending rows, and
   * in-progress assistant turns.
   */
  completedAt: number | null;
  /** See `ChatMessageStoppedInfo`. */
  stopped: ChatMessageStoppedInfo | null;
  /**
   * User-wait time already accumulated during this assistant turn. The
   * assistant timer subtracts this so it measures agent work rather than time
   * blocked on approvals or questions.
   */
  pausedDurationMs?: number;
  /**
   * Start of the currently-open user-wait interval, if this turn is waiting on
   * the user now. While set, the live assistant timer freezes.
   */
  pausedSinceMs?: number | null;
  persistentMessageId: string | null;
  /**
   * Every persisted record this assistant row's turn folds, in fold order,
   * when there is more than one. A turn split across several records
   * (subagent flows, legacy and migrated snapshots) renders under ONE
   * `persistentMessageId` - the last record's - so a reference that starts
   * from an earlier record (a History hit, a find index hit) resolves here.
   * Absent on a single-record turn and on every other row.
   */
  turnMessageIds?: ReadonlyArray<string>;
  /** One shared row order per split reply, including nested steers and hidden slices. */
  splitTurnRowIds?: ReadonlyArray<string>;
  /**
   * Which record holds each of the turn's sends to the person, by tool block
   * id, on a turn folded from several records: a person's reaction names the
   * record its bubble's send is in (`onMessageId`). Absent on a single-record
   * turn, where every send is in `persistentMessageId`, and on every other row.
   */
  sendRecordIds?: ReadonlyMap<string, string>;
  imageRecordIds?: ReadonlyMap<readonly ImageGenerationResult[], string>;
  /**
   * The bot's reactions of the row's whole turn, in the order they were
   * saved, on every assistant row of a turn that made one inside a card, whose
   * place in `segments` is the card's. Absent where the order of `segments` is
   * the saved one.
   */
  savedReactions?: ReadonlyArray<ToolCallPersonReaction>;
  senderLabel: string | null;
  assistantMeta: AssistantTurnMeta | null;
  statusLabel: string | null;
  agentSenderInfo: AgentSenderInfo | null;
  agentMessage: AgentUserMessage | null;
  runState: ChatMessageRunState | null;
  sessionAnchor: ChatSessionAnchor | null;
  steerBadge: ChatMessageSteerBadge | null;
  /**
   * The host's queue item of a person's message that must wait for the
   * running turn to end: held for the next turn, not steered into this one.
   * Its bubble's "Waiting" is a button that offers to end the turn. Absent on
   * every other row, including a steer on its way, whose "Waiting" is text.
   */
  waitingForTurn?: { readonly queueItemId: string };
}

/**
 * Whether this row is a person's send the host has stored no message for
 * yet: a local copy, or a message the host holds for a turn to take - the
 * user rows with a label of their own, "Sending" or `WAITING_STATUS_LABEL`.
 * Its time is not a stored message's.
 */
export function isUnstoredLocalSend(message: ChatMessage): boolean {
  return message.role === "user" && message.statusLabel !== null;
}

export interface ChatMessageInput {
  role: ChatMessageRole;
  content: JsonContent;
  contentText: string;
  attachments: ReadonlyArray<Attachment>;
  settings: ChatRunSettings | null;
}

interface ChatStore {
  messagesByTaskId: Record<string, ReadonlyArray<ChatMessage>>;
  appendMessage: (taskId: string, input: ChatMessageInput) => void;
  clearMessages: (taskId: string) => void;
}

export const useChatStore = create<ChatStore>((set) => ({
  messagesByTaskId: {},
  appendMessage: (taskId, input) => {
    set((state) => {
      const existing = state.messagesByTaskId[taskId] ?? [];
      const messageId = uuidv4();
      const segments: ReadonlyArray<MessageSegment> =
        input.contentText.length > 0
          ? [
              {
                id: `${messageId}:text`,
                kind: "text",
                markdown: input.contentText,
                isStreaming: false,
              },
            ]
          : [];
      const next: ChatMessage = {
        id: messageId,
        role: input.role,
        content: input.contentText,
        segments,
        structuredContent: input.content,
        attachments: input.attachments,
        settings: input.settings,
        createdAt: Date.now(),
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
      };
      return {
        messagesByTaskId: {
          ...state.messagesByTaskId,
          [taskId]: [...existing, next],
        },
      };
    });
  },
  clearMessages: (taskId) => {
    set((state) => {
      if (!(taskId in state.messagesByTaskId)) {
        return state;
      }
      const next = { ...state.messagesByTaskId };
      delete next[taskId];
      return { messagesByTaskId: next };
    });
  },
}));
