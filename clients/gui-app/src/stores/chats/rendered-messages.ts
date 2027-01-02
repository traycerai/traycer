import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  connectorOmissions,
  type ConnectorOmissionGroup,
} from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import { decodedLocalImageSource } from "@/lib/images/assistant-image-resolution";
import {
  isKnownInterviewDisplayToolName,
  toolUseIdFromInterviewBlockId,
} from "@traycer/protocol/host/agent/gui/interview-tools";
import {
  useMessageIndex,
  type TurnDraft,
  type TurnMessageUpdate,
} from "@/components/courier/use-focused-live-message";
import {
  blockKey,
  segmentSources,
  setSegmentSource,
  type BlockKey,
  segmentBlockKey,
  imageCardId,
  segmentKey,
} from "./segment-block-ids";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  matchesRangeInterview,
  mergeInterviewFact,
} from "@/stores/chats/range-interview-authority";
import { approvalDisplay } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { leavesRequestOpen } from "@traycer/protocol/persistence/chat-transcript/focused-outside";
import {
  hasOutsideStamp,
  outsideTurnInputs,
  outsideBlockRows,
} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import {
  codexRetryVisibility,
  codexRetryTitle,
} from "@traycer/protocol/host/agent/gui/retry-feedback";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { profileLabelFromSnapshot } from "@traycer/protocol/host/agent/gui/profile-label";
import { useMemo, useState } from "react";
import {
  resolveTurnPresentation,
  type PendingTurn,
  type TurnPresentation,
} from "@/stores/chats/chat-send-state";
import type {
  AssistantTurnProfile,
  ChatSessionAnchor,
} from "@traycer/protocol/persistence/epic/schemas";
import type {
  BotAnnouncement,
  BotQuestion,
  BotSurfaceReference,
  BotFeedbackDraftProjection,
} from "@traycer/protocol/persistence/epic/messages";
import type {
  BotSendReceipt,
  ImageGenerationResult,
  ChatRequestStamp,
  ExternalReplyStamp,
  ToolCallPersonReaction,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  AnswersEvent,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type {
  ChatActiveTurn,
  ChatApprovalState,
  ChatRequest,
  ChatFileEditApprovalState,
  ChatPendingInterviewState,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  ChatRunStatus,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { steeredMessageIdsFromEvents } from "@traycer/protocol/persistence/chat-transcript/steer-lifecycle";
// The ONE comparator. The host numbers rows with it to build the windowed
// transcript's skeleton, and this is where those ordinals get drawn - so a
// second, locally-written `a.createdAt - b.createdAt` here would be a silent
// way for the two sides to disagree about which row an ordinal names.
import {
  autoJudgeNoticeRowSource,
  autoJudgeUnattendedDenialRowSource,
  compareCanonicalRowOrder,
  forkedChatLinkRowSource,
  importedChatMarkerRowSource,
  notificationAnchorRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-order";
// Identity of the assistant turn a record contributes to (records sharing a key
// accumulate into ONE rendered turn). Shared rather than local because the
// host's fork-boundary derivation groups by the same key, and a chat must not
// change where it forks depending on which side computed it.
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
// The row ENUMERATION - which rows a chat has, and in what order. The host
// numbers ordinals from these exact functions, so every decision that changes a
// row's existence, id, or position is consumed from here rather than restated:
// the steer split, the trailing-boundary rule, steered-user suppression, the
// stopped-turn fold, and every row id.
import {
  assistantRowId,
  assistantRowTurnKey,
  assistantSliceRowId,
  assistantTurnNeedsTrailingRow,
  autoJudgeNoticeRowId,
  autoJudgeUnattendedDenialRowId,
  chatTranscriptEventRowId,
  forkedChatLinkRowId,
  importedChatMarkerRowId,
  nestedSteeredMessageIds,
  planAssistantTurnRows,
  queueSteerRowId,
  setupCardRowId,
  turnKeysWithUnprovableProfileWalk,
  turnStoppedInfoByTurnKey,
  type AssistantTurnRowPlan,
  type TurnStoppedInfo,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { TranscriptRowContext } from "@traycer/protocol/persistence/chat-transcript/row-context";
import {
  checkpointEventTurnKey,
  isNoOpCheckpointEntry,
  latestCheckpointPerTurn,
  overlappingCheckpointIds,
  turnCheckpointManifestSchema,
  type TurnCheckpointManifest,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";

import {
  buildAttachmentsFromJSONContent,
  extractPlainTextFromComposerJSONContent,
} from "@/lib/composer/tiptap-json-content";
import { isRenderableSubAgentBlock } from "@/lib/chat/subagent-blocks";
import { isDrainingQueueItem } from "@/lib/chat/draining-queue-item";
import { isSkillChangeToolName } from "@/lib/chat/skill-change-tools";
import { traycerToolName } from "@traycer/protocol/host/agent/gui/traycer-tool-name";
import { skillCallDisplayInput } from "@/lib/chat/skill-tool-call";
import { groupArtifactFolderChanges } from "@/lib/chat/artifact-folder-bundles";
import {
  liveMessageImages,
  transientMessageImages,
  type MessageImages,
} from "./assistant-message-images";
import {
  isTransientLiveAssistantMessageId,
  transientLiveAssistantMessageId,
} from "@/lib/chat/transient-live-assistant-message-id";
import { externalSenderName } from "@/components/chat/external-sender-label";
import type {
  AssistantTurnMeta,
  AssistantMarkdownImageResolution,
  AssistantMarkdownImageTarget,
  ChatMessage as ChatMessageModel,
  ChatMessageRunState,
  ChatMessageStoppedInfo,
  ArtifactChangeEntry,
  ArtifactChangeRow,
  ChatMessageSteerBadge,
  FileChangeSegment,
  FileEditRequest,
  MessageSegment,
  SegmentEndState,
  SegmentTodoItem,
  SubagentChildSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import { WAITING_STATUS_LABEL } from "@/stores/composer/chat-store";
import {
  isOptimisticQueuedItem,
  optimisticQueuedItemClientActionId,
} from "@/stores/chats/optimistic-queue";
import type { AgentSenderDisplay } from "@/lib/chat/sender-display";
import {
  isConnectorCard,
  sessionContinuation,
  CONTINUATION_STARTED,
} from "@/stores/chats/hidden-transcript-notices";
import { manualRungAnchorSegmentId } from "@/stores/chats/manual-rung-anchor";
import { routingSettledNoticeSegmentId } from "@/stores/chats/routing-settled-notice";
import type {
  LiveAssistantMessage,
  PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import {
  mergeSnapshotSourceBlockIds,
  singleSnapshotSourceBlockId,
} from "@/lib/chat/snapshot-source-block-ids";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import {
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";
import { isPersonReplyToolName } from "@/lib/chat/traycer-tool-name";
import {
  buildSetupCardRows,
  type SetupCardWindows,
  type SetupCardRow,
} from "@/stores/chats/setup-card-rows";

import type {
  OpenAgentSender,
  OpenAssistantMessage,
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
  OpenUserMessage,
  OpenUserMessageSender,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";

type PlanContentBlock = Extract<OpenContentBlock, { type: "plan" }>;

/**
 * Fallback React row key for the pre-turn assistant placeholder when the host
 * reports `running` before exposing an active turn id. As soon as a turn id is
 * known, in-progress and persisted assistant rows use `assistant:<turnId>` so
 * the message list updates completion in place instead of replacing the row.
 */
export const LIVE_ASSISTANT_ROW_ID = "assistant:live";

function isRenderablePlanBlock(block: PlanContentBlock): boolean {
  // Render a plan only once it carries content. A status-only block (e.g. an
  // empty `ready` finalizer) must NOT render as a blank card. `planStatus` is
  // deliberately NOT a render trigger - a content-less plan is never shown.
  return (
    block.markdownPreview.length > 0 ||
    block.steps.length > 0 ||
    block.fullContentRef !== null
  );
}

export interface RenderedMessagesDisplayContext {
  /** Per reader, stable while only the people directory changes. */
  readonly modelDisplay?: object;
  readonly resolveProfileLabel?: (profileId: string | null) => string | null;
  readonly resolveUserSenderLabel: (sender: OpenUserMessageSender) => string;
  /** The sender's picture, or null to show none (every chat but a bot's). */
  readonly resolveUserSenderAvatarUrl: (
    sender: OpenUserMessageSender,
  ) => string | null;
  /**
   * The member a user row names as its sender, for a chat that draws its
   * members (a bot's); absent where a row carries no sender id.
   */
  readonly resolveUserSenderId?: (
    sender: OpenUserMessageSender,
  ) => string | null;
  readonly resolveAgentSenderDisplay: (
    sender: OpenAgentSender,
  ) => AgentSenderDisplay;
  readonly resolveAgentReasoningLabel: (
    sender: OpenAgentSender,
    reasoningEffort: string | null,
  ) => string | null;
  readonly resolveAgentServiceTierLabel: (
    sender: OpenAgentSender,
    serviceTier: string | null,
  ) => string | null;
  readonly contentBlocksPreview: (
    blocks: ReadonlyArray<OpenContentBlock>,
  ) => string;
}

interface RecordProjection {
  readonly recordTurns?: TranscriptWindow["turns"];
  readonly recordView?: "focused" | "detailed" | null;
  readonly messageUpdate?: TurnMessageUpdate;
}

export function recordProjection(
  window: TranscriptWindow | null,
  focused: boolean,
): RecordProjection {
  if (window?.turns === undefined) return {};
  return {
    recordTurns: window.turns,
    recordView: focused ? "focused" : "detailed",
    messageUpdate: window.messageUpdate,
  };
}

export interface RenderedMessagesInput extends RecordProjection {
  /** Also covers later turns whose records are outside the loaded window. */
  readonly skeleton?: readonly ({ readonly rowId: string } | undefined)[];
  /** In Focused, the full chat's last settled assistant record, or its index. */
  readonly latestForkable?: string | null;
  readonly detailedSkeleton?: RenderedMessagesInput["skeleton"];
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly events: ReadonlyArray<OpenChatEvent>;
  /**
   * `ChatSessionState.transcriptRowContext` - what the host says each hydrated
   * row renders WITH, by row id (`row-context.ts`).
   *
   * The derivations below that look at the rows AROUND the one they are drawing
   * cannot answer from a bounded window, so on the windowed line they read this
   * instead and fall back to their own walk only where it says nothing. Empty on
   * the legacy line, where the whole transcript is materialized and every walk
   * is already correct.
   */
  readonly rowContext: Readonly<Record<string, TranscriptRowContext>>;
  /**
   * `ChatSessionState.setupCardWindows` - the host's WHOLE-LOG setup partition.
   *
   * Separate from {@link rowContext} because the repair it makes possible
   * cannot be keyed by row id: a setup card's row id contains the very window
   * index the client would be looking the correction up to obtain. Empty on the
   * legacy line, where the local partition already sees every event. See
   * `adoptWholeLogIdentity`.
   */
  readonly setupCardWindows: SetupCardWindows;
  readonly pendingUserMessages: ReadonlyArray<PendingUserMessage>;
  readonly reconnectOrder?: readonly string[];
  readonly pendingTurn?: PendingTurn | null;
  readonly turnObservedAt?: number;
  /**
   * Prompt ids the host still has in the queue. An optimistic row with one of
   * these ids is bookkeeping for a send that already has a queue row, so the
   * transcript does not draw it. Absent means this caller has no queue.
   */
  readonly queuedPromptMessageIds?: ReadonlySet<string>;
  /**
   * Client action ids still waiting for the host's answer
   * (`unansweredActionIds`). This device's queue echo of a send reads
   * "Sending" while its id is here and waiting for the bot once the host has
   * answered; a refused send takes its echo with it. Absent: none.
   */
  readonly unansweredSendIds?: ReadonlySet<string>;
  /**
   * The queued items the transcript draws rather than the queue panel
   * (`splitWaitingPersonSends`): reactions, and in a bot's conversation what
   * people sent into the running turn and its waiting service messages.
   * Absent: none.
   */
  readonly waitingPersonSends?: ReadonlyArray<OpenChatQueuedPromptItem>;
  /**
   * The host's queue, as the chat projects it. A new task's first message
   * the host holds there is drawn from its item once its handoff is over.
   * Absent: none.
   */
  readonly queueItems?: ReadonlyArray<OpenChatQueuedItem>;
  /**
   * The opening the host's delivery view says is withdrawn, or `null`
   * (`withdrawnMessageDeliveryId`). Its user row, persisted or optimistic, is
   * hidden once its prompt has been restored to the composer (or a visible
   * draft-save failure action has taken over); the host's own removal can trail
   * the view by a round trip.
   */
  readonly withdrawnMessageId: string | null;
  /**
   * The withdrawn opening whose prompt is still being written back into the
   * composer (`useChatMessageDeliveryRestoreDriver`), or `null` once the
   * restore has landed or a visible draft-save failure action has taken over.
   * Keeps the user row on screen across the asynchronous draft write so no
   * frame shows the prompt missing from both the transcript and the composer.
   */
  readonly restoringWithdrawnDelivery?: {
    readonly messageId: string;
    readonly content: OpenChatQueuedPromptItem["message"]["content"];
    readonly timestamp?: number;
    readonly sender?: OpenChatQueuedPromptItem["sender"];
    readonly attachments?: PendingUserMessage["attachments"] | null;
    readonly browserAnnotations?: PendingUserMessage["attachments"];
    readonly settings?: PendingUserMessage["settings"] | null;
  } | null;
  /**
   * The opening the host's delivery view reports as `"started"`
   * (`startedMessageDeliveryId`), or `null`. Once started, the host owns the
   * row's lifecycle (including removal on edit or scrolling out of a windowed
   * transcript), so an unconsumed handoff must not resurrect `opening.message`.
   * Queued follow-ups remain unaffected.
   */
  readonly startedMessageId?: string | null;
  /**
   * A new task's first message while it is on its way (`selectOpeningHandoff`),
   * and the messages queued behind it, or `null`. Each is drawn until a copy
   * of it is here, keyed by its message id. The first message and every copy
   * of it are drawn as sent, never "Sending"; the queued ones wait for the bot.
   */
  readonly opening?: OpeningRows | null;
  readonly liveAssistantMessage: LiveAssistantMessage | null;
  readonly activeTurn: ChatActiveTurn | null;
  readonly pendingApprovals?: ReadonlyArray<ChatApprovalState>;
  readonly pendingRequests?: readonly ChatRequest[];
  readonly pendingFileEditApprovals?: ReadonlyArray<ChatFileEditApprovalState>;
  readonly pendingInterviews?: ReadonlyArray<ChatPendingInterviewState>;
  /**
   * Drives the in-progress indicator on the active assistant turn's row
   * (`running` → "Working…", `stopping` → "Stopping…"). `idle` leaves every
   * row indicator-free.
   *
   * NOT the raw host `runStatus` - that also reads `"running"` while a
   * queued item is pending or visible background work (Bash
   * `run_in_background` / a subagent / Monitor) outlives the turn, neither of
   * which this indicator belongs to. Passing it raw synthesizes a duplicate,
   * live "Working…" row alongside the real turn's already-settled "done"
   * footer. Pass the caller's narrowed turn-status derivation instead (see
   * `resolvedTurnStatus` in `chat-tile-session-state.ts`), mapping its
   * `null` to `"idle"`.
   */
  readonly runStatus: ChatRunStatus;
  /**
   * Whether the host reports the chat as anything but idle - the RAW
   * `runStatus` that {@link RenderedMessagesInput.runStatus} deliberately is
   * not. Read for one thing: a background event's card at the transcript's
   * tail does not say "Agent not resumed" while the host is still working
   * toward handing that outcome to the agent (`withOwedAutonomousResume`).
   * Absent means idle, so a caller with no live session draws every ending.
   */
  readonly chatWorking?: boolean;
  /**
   * Chat-tile binding identity, threaded straight into `buildSetupCardRows` so
   * a synthesized setup-card row can route its per-workspace retry mutation and
   * scope the terminal-liveness query. These are tile-owned and stable across
   * renders (they never change for a mounted chat), so they make churn-free
   * memo deps.
   */
  readonly epicId: string;
  readonly ownerId: string;
  readonly ownerKind: WorktreeBindingOwnerKind;
  /**
   * Tab-scoped id the setup card needs for its focus-terminal path. Carried on
   * the synthesized (never-persisted) setup-card segment rather than as a
   * per-row prop so it doesn't bust the message-virtualizer cache.
   */
  readonly viewTabId: string;
}

/*
 * Per-Message cache for user rows. `Message` references are stable across
 * snapshot deltas (the protocol re-issues the same object identity), so a
 * WeakMap keyed on the message needs only a sender check when people change.
 */
interface CachedUserRow {
  readonly context: RenderedMessagesDisplayContext;
  readonly model: ChatMessageModel;
}
const renderCache = new WeakMap<object, WeakMap<OpenMessage, CachedUserRow>>();

/*
 * Per-assistant-turn cache. Unlike user messages, assistant turns are
 * synthesized by coalescing one-or-more `Message`s sharing a `turnId` (plus
 * optional live-blocks injection), so there's no single `Message` reference
 * to key on. Instead we hash the turn's blocks into a `signature` and reuse
 * the cached `ChatMessageModel` whenever the signature matches the last
 * call. During streaming the live turn's signature changes on block status,
 * timestamp, or renderable text updates, so it recomputes; every other
 * persisted turn returns a reference-stable model that lets `React.memo` on
 * `ChatMessage` skip rendering. Without this cache, all visible rows
 * re-render per delta because the assistant model is rebuilt fresh each
 * call.
 */
interface AssistantTurnCacheEntry {
  cacheKey: string;
  models: ReadonlyArray<ChatMessageModel>;
}

const TURN_SIGNATURE_HASH_OFFSET = 2166136261;
const TURN_SIGNATURE_HASH_PRIME = 16777619;

const assistantTurnCache = new WeakMap<
  object,
  Map<string, AssistantTurnCacheEntry>
>();

function userCacheForContext(
  ctx: RenderedMessagesDisplayContext,
): WeakMap<OpenMessage, CachedUserRow> {
  const existing = renderCache.get(ctx.modelDisplay ?? ctx);
  if (existing !== undefined) return existing;
  const created = new WeakMap<OpenMessage, CachedUserRow>();
  renderCache.set(ctx.modelDisplay ?? ctx, created);
  return created;
}

function assistantTurnCacheForContext(
  ctx: RenderedMessagesDisplayContext,
): Map<string, AssistantTurnCacheEntry> {
  const existing = assistantTurnCache.get(ctx.modelDisplay ?? ctx);
  if (existing !== undefined) return existing;
  const created = new Map<string, AssistantTurnCacheEntry>();
  assistantTurnCache.set(ctx.modelDisplay ?? ctx, created);
  return created;
}

function turnSignature(blocks: ReadonlyArray<OpenContentBlock>): string {
  if (blocks.length === 0) return "0";

  let hash = hashNumberField(TURN_SIGNATURE_HASH_OFFSET, blocks.length);
  for (const block of blocks) {
    hash = hashStringField(hash, block.blockId);
    hash = hashStringField(hash, block.type);
    hash = hashStringField(hash, block.status);
    hash = hashNumberField(hash, block.timestamp);
    hash = hashNumberField(hash, blockContentVersion(block));
    // Parentage is a rendered field: it decides whether a block draws flat in
    // the transcript or inside its subagent's card, so a block whose parent
    // resolves after its first render must not serve the cached flat segment.
    hash = hashStringField(hash, block.parentBlockId ?? "");
  }
  return `${blocks.length}:${hash}`;
}

function blockContentVersion(block: OpenContentBlock): number {
  // `text.delta` / `reasoning.delta` only ever append to `text` / `content`, so
  // length alone catches every accumulator update. Avoid hashing the full body
  // — this signature runs once per block per render during streaming.
  switch (block.type) {
    case "text":
      return answersEventVersion(
        externalReplyVersion(
          textBlockContentVersion(block),
          block.externalReply,
        ),
        block.answersEvent,
      );
    case "interview":
      return answersEventVersion(0, block.answersEvent);
    case "reasoning":
      return block.content.length;
    case "error":
      return errorBlockContentVersion(block);
    case "steer":
      return extractPlainTextFromComposerJSONContent(block.content).length;
    case "plan":
      return planBlockContentVersion(block);
    case "tool_call":
      return externalReplyVersion(
        toolCallBlockContentVersion(block),
        block.externalReply,
      );
    case "approval":
      return connectorLineVersion(
        requestStampVersion(block),
        block.connectorLine,
      );
    case "file_change":
      return requestStampVersion(block);
    default:
      return 0;
  }
}

function externalReplyVersion(
  previous: number,
  stamp: ExternalReplyStamp | undefined,
): number {
  if (stamp === undefined) return previous;
  return hashStringField(hashStringField(previous, stamp.sendId), stamp.status);
}

function answersEventVersion(
  previous: number,
  stamp: AnswersEvent | undefined,
): number {
  return stamp === undefined
    ? previous
    : hashStringField(previous, stamp.messageId);
}

/** A connector's line lands on a block that has already ended. */
function connectorLineVersion(
  previous: number,
  line: ConnectorLine | undefined,
): number {
  return line === undefined
    ? previous
    : hashStringField(previous, JSON.stringify(line));
}

/** A request stamp lands, and settles, without a status change. */
function requestStampVersion(
  block: Extract<
    OpenContentBlock,
    { type: "tool_call" | "approval" | "file_change" }
  >,
): number {
  // A record from before the stamp may hold no key at all.
  const stamp: unknown = block.request;
  if (stamp === undefined || block.request === null) return 0;
  return block.request.settlement === null ? 1 : 2;
}

/**
 * A sent-message card keeps changing after its call settles: the host stamps
 * `agentMessageDelivery` (queued, then possibly expired or failed) and
 * `agentMessageReceipt` as an ordinary row update that leaves the block's
 * status and timestamp alone. Without `blocksVersion` those are all
 * `turnSignature` sees, so a card would keep its cached sent segment; both
 * stamps are hashed here. A setup proposal stamp, a trigger proposal stamp, a
 * webhook stamp, and an async request stamp (`block.request`, which opens and
 * settles without a status change) land the same way and are included too.
 * Dismissing a connector proposal flips `dismissed` on the same block without a
 * status change, so that stamp is hashed too, as are the stamps of a bot's
 * outside conversations: a post goes from checking to posted or failed on a
 * settled call. Every other tool call keeps the cheap `0`.
 */
function toolCallBlockContentVersion(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): number {
  const delivery = absentAsNull(block.agentMessageDelivery);
  const receipt = absentAsNull(block.agentMessageReceipt);
  const proposal = block.sandboxSetupProposal;
  const connectorProposal = block.connectorProposal;
  const triggerProposal =
    block.triggerProposal ?? block.deferredTriggerProposal ?? block.webhook;
  const requestVersion = requestStampVersion(block);
  const outside = [
    block.connectorPost,
    block.reading,
    block.connectorLine,
    block.answersEvent,
  ].filter((stamp) => stamp !== undefined);
  if (
    outside.length === 0 &&
    delivery === null &&
    receipt === null &&
    proposal === undefined &&
    connectorProposal === undefined &&
    triggerProposal === undefined
  ) {
    return requestVersion;
  }
  let hash = hashStringField(
    TURN_SIGNATURE_HASH_OFFSET,
    JSON.stringify(delivery),
  );
  hash = hashStringField(hash, JSON.stringify(receipt));
  if (proposal !== undefined) {
    hash = hashStringField(hash, JSON.stringify(proposal));
  }
  if (connectorProposal !== undefined) {
    hash = hashStringField(hash, JSON.stringify(connectorProposal));
  }
  if (triggerProposal !== undefined) {
    hash = hashStringField(hash, JSON.stringify(triggerProposal));
  }
  if (outside.length > 0) {
    hash = hashStringField(hash, JSON.stringify(outside));
  }
  if (requestVersion !== 0) {
    hash = hashNumberField(hash, requestVersion);
  }
  return hash;
}

function errorBlockContentVersion(
  block: Extract<OpenContentBlock, { type: "error" }>,
): number {
  let hash = hashStringField(TURN_SIGNATURE_HASH_OFFSET, block.code ?? "");
  hash = hashStringField(hash, block.message);
  hash = hashNumberField(hash, block.recoverable ? 1 : 0);
  hash = hashStringField(hash, block.failure?.reason ?? "");
  hash = hashStringField(hash, block.failure?.resetsAt?.toString() ?? "");
  hash = hashStringField(hash, block.failure?.resetsAtSource ?? "");
  hash = hashStringField(hash, block.failure?.scope ?? "");
  return hashStringField(hash, block.failure?.providerDetail ?? "");
}

/**
 * A provider-notice text block is upserted atomically (its rendered fields
 * replace in place, they never append), so `text.length` alone can't catch a
 * same-length title/message/detail update. Hash the rendered fields instead;
 * an ordinary text block (no notice) keeps the cheap length signature.
 *
 * `noticeKind` is one of those rendered fields and not an identity, which is
 * the correction this hash carries: `provider_notice.upsert` rebuilds the WHOLE
 * `providerNotice` object for an existing `blockId` (see the accumulator in
 * `protocol/src/host/agent/gui/agent-runtime-accumulator.ts`), so a repeat
 * upsert can land a different kind on the same block. `block.timestamp` and
 * `block.status` — the two fields `turnSignature` hashes beside this one —
 * usually move with it and hide the miss, which is exactly why the kind cannot
 * be left to them: two upserts inside one millisecond at an unchanged status
 * leave every hashed field equal and the turn serves its cached segment. The
 * projected kind decides how the row paints — `fallback_applied` prints its
 * title without its message — so a stale one paints the wrong row silently:
 * e.g. a block re-upserted from `fallback_applied` to another kind still
 * hiding the message it now has to show.
 */
function textBlockContentVersion(
  block: Extract<OpenContentBlock, { type: "text" }>,
): number {
  if (block.browserSession !== undefined) {
    return hashStringField(
      TURN_SIGNATURE_HASH_OFFSET,
      JSON.stringify(block.browserSession),
    );
  }
  const notice = block.providerNotice;
  if (notice === null) return block.text.length;
  let hash = hashStringField(TURN_SIGNATURE_HASH_OFFSET, notice.noticeKind);
  hash = hashStringField(hash, notice.tone);
  hash = hashStringField(hash, notice.title);
  hash = hashStringField(hash, notice.message ?? "");
  hash = notice.details.reduce((next, detail) => {
    const withLabel = hashStringField(next, detail.label);
    return hashStringField(withLabel, detail.value);
  }, hash);
  // The receipt is a rendered field too, and the one that turns a divider into
  // the settled card: a re-upsert that only ADDS it (or clears it, when a
  // later settlement supersedes this one) must not serve the cached segment.
  // JSON rather than a field walk: every value in it is a rendered string or
  // a timestamp, and its shape is the protocol's to grow.
  return hashStringField(hash, JSON.stringify(notice.receipt ?? null));
}

function planBlockContentVersion(
  block: Extract<OpenContentBlock, { type: "plan" }>,
): number {
  let hash = hashStringField(TURN_SIGNATURE_HASH_OFFSET, block.planStatus);
  hash = hashStringField(hash, planContentIdentity(block));
  hash = hashStringField(hash, block.title ?? "");
  hash = hashStringField(hash, block.summary ?? "");
  // Hash the full preview, not just its length: a same-length edit (no
  // fullContentRef/revision change, e.g. a short inline plan) would otherwise
  // reuse a stale cached segment.
  hash = hashStringField(hash, block.markdownPreview);
  hash = hashStringField(hash, block.approvalId ?? "");
  hash = hashStringField(hash, block.supersededByPlanId ?? "");
  hash = block.steps.reduce((next, step) => {
    let stepHash = hashStringField(next, step.id ?? "");
    stepHash = hashStringField(stepHash, step.status);
    stepHash = hashStringField(stepHash, step.text);
    return hashStringField(stepHash, step.activeForm ?? "");
  }, hash);
  return block.actions.reduce((next, action) => {
    let actionHash = hashStringField(next, action.id);
    actionHash = hashStringField(actionHash, action.label);
    actionHash = hashStringField(actionHash, action.decision);
    return hashStringField(actionHash, action.variant);
  }, hash);
}

function hashStringField(hash: number, value: string): number {
  let next = hashNumberField(hash, value.length);
  for (let index = 0; index < value.length; index += 1) {
    next ^= value.charCodeAt(index);
    next = Math.imul(next, TURN_SIGNATURE_HASH_PRIME);
  }
  return next >>> 0;
}

function hashNumberField(hash: number, value: number): number {
  let next = hash;
  const normalized = Number.isFinite(value) ? Math.trunc(value) : 0;
  const low = normalized >>> 0;
  const high = Math.floor(normalized / 0x100000000) >>> 0;
  next ^= low;
  next = Math.imul(next, TURN_SIGNATURE_HASH_PRIME);
  next ^= high;
  next = Math.imul(next, TURN_SIGNATURE_HASH_PRIME);
  return next >>> 0;
}

function checkpointSignature(view: CheckpointManifestView | null): string {
  if (view === null) return "checkpoint:none";
  return [
    "checkpoint",
    view.manifest.checkpointId,
    view.hasLaterOverlappingChanges ? "overlap" : "base",
    view.manifest.entries
      .map((entry) =>
        [
          entry.filePath,
          entry.operation,
          entry.undoable ? "undoable" : "not-undoable",
          entry.reason ?? "",
          entry.beforeHash ?? "",
          entry.afterHash ?? "",
        ].join(":"),
      )
      .join("|"),
  ].join(";");
}

/**
 * `turn.stopped` folding lives in the shared row projection: a stopped turn can
 * ADD a row (the synthesized boundary after a trailing steer) and can BE a row
 * (a Stop that landed before any assistant record), so the host numbers
 * ordinals from this exact fold. Consumed here rather than mirrored.
 */
type TurnStoppedEventInfo = TurnStoppedInfo & { readonly earlierReply?: true };

// A Stop can belong to a new launch with no row of its own. Keep the
// previous part out of this turn's elapsed time and copy action.
function stopsWithEarlierReplies(
  events: readonly OpenChatEvent[],
  messages: readonly OpenMessage[],
  timings: ReadonlyMap<string, TurnLifecycleTiming>,
): ReadonlyMap<string, TurnStoppedEventInfo> {
  const stops = turnStoppedInfoByTurnKey(events);
  if (!stops.size) return stops;
  const replies = new Map<string, string>();
  // Focused copies omit the starter on turn.started, but keep it on Stop.
  let prompt: string | null = null;
  for (const message of messages) {
    if (message.role === "user") {
      prompt = message.messageId;
      continue;
    }
    const key = assistantTurnKey(message);
    const request = timings.get(key)?.first ?? prompt;
    if (
      request &&
      message.blocks.some((block) =>
        block.type === "text"
          ? !block.providerNotice && block.text.trim().length > 0
          : block.type === "tool_call" &&
            (block.botSendReceipt?.kind === "reply" ||
              block.externalReply?.status === "posted" ||
              (personMessageOf(block)?.reached && !block.externalReply)),
      )
    )
      replies.set(key, request);
  }
  const answered = new Set<string>();
  const result = new Map<string, TurnStoppedEventInfo>(stops);
  for (const event of events) {
    if (event.turnId === null) continue;
    if (event.type === "turn.interrupted") {
      const request = replies.get(event.turnId);
      if (request) answered.add(request);
    }
    if (event.type === "turn.stopped") {
      const stop = stops.get(event.turnId);
      if (stop?.messageId && answered.has(stop.messageId))
        result.set(event.turnId, { ...stop, earlierReply: true });
    }
  }
  return result;
}

function omissionMessage(group: ConnectorOmissionGroup): string {
  if (group.reason === "settings") {
    return (
      PROVIDER_DISPLAY_NAMES[group.provider] + "'s settings could not be read."
    );
  }
  if (group.reason === "unconfirmed")
    return "Traycer couldn't check whether the bot has its own.";
  if (group.keys.length === 1) {
    const why =
      group.reason === "name"
        ? "Traycer uses that name itself."
        : "Traycer can't use that name here.";
    return why + " Give the connector another name.";
  }
  const why =
    group.reason === "name"
      ? "Traycer uses those names itself."
      : "Traycer can't use those names here.";
  return why + " Give the connectors different names.";
}

const connectorNames = new Intl.ListFormat("en");

function connectorCard(
  group: ConnectorOmissionGroup,
  id: string,
): MessageSegment {
  const { keys, reason } = group;
  const single = keys.length === 1;
  const thisMessage = reason === "settings" || reason === "unconfirmed";
  const catalogueId = (key: string) =>
    group.services && Object.hasOwn(group.services, key)
      ? group.services[key]
      : null;
  const labels = keys.map((key) => {
    if (key === "A connector") return key;
    if (!thisMessage) return '"' + key + '"';
    const id = catalogueId(key);
    return id ? (connectorCatalogueName(id) ?? key) : key;
  });
  const names = connectorNames.format(labels);
  let subject = names;
  if (!thisMessage && !keys.includes("A connector")) {
    subject = (single ? "The connector " : "The connectors ") + names;
  }
  const title =
    subject +
    (single ? " isn't" : " aren't") +
    (thisMessage ? " available for this message." : " available in this chat.");
  const message = omissionMessage(group);
  return {
    kind: "provider_notice",
    id,
    title,
    message,
    connectorMark: {
      name: keys[0],
      catalogueId: catalogueId(keys[0]),
    },
    status: "completed",
    noticeKind: "harness_message",
    tone: "info",
    details: [],
    receipt: null,
    parentId: null,
  };
}

function startCards(
  seen: Set<string>,
  event: OpenChatEvent,
  previous: TurnLifecycleTiming | undefined,
): readonly MessageSegment[] {
  const groups = connectorOmissions(event.metadata?.["connectorOmissions"]);
  const earlier = cardsFor(previous);
  if (groups.length === 0) return earlier;
  const cards = [...earlier];
  for (const [i, group] of groups.entries()) {
    const reason = group.reason === "alias" ? "name" : group.reason;
    const keys = group.keys.filter((key) => {
      const pair = JSON.stringify([event.turnId, reason, key]);
      if (seen.has(pair)) return false;
      seen.add(pair);
      return true;
    });
    if (keys.length)
      cards.push(
        connectorCard(
          { ...group, keys },
          "connector:" + event.eventId + ":" + i,
        ),
      );
  }
  return cards;
}

function cardsFor(
  lifecycle: TurnLifecycleTiming | null | undefined,
): readonly MessageSegment[] {
  return lifecycle?.connectorCards ?? [];
}

interface TurnLifecycleTiming {
  readonly connectorCards?: readonly MessageSegment[];
  readonly first: string | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  /** The turn ended by itself: not stopped, interrupted or failed. */
  readonly completed: boolean;
  readonly continuedMove?: true;
}

// Detailed keeps the move event after the host removes the provisional
// warning. Only the next start of the same request can confirm it.
function markContinuedMove(
  timings: Map<string, TurnLifecycleTiming>,
  moved: string,
  start: OpenChatEvent,
): void {
  const cut = timings.get(moved);
  if (
    cut &&
    start.turnId !== moved &&
    cut.first !== null &&
    cut.first === start.messageId
  )
    timings.set(moved, { ...cut, continuedMove: true });
}

/**
 * Durable evidence and timing for provider turns, keyed by `turnId`.
 *
 * An autonomous-resume block can be persisted before the provider resumes: it
 * first serves as the visible background-completion notification and is only
 * later adopted if the adapter emits autonomous activity. A lifecycle entry
 * proves the row crossed the provider-turn boundary; its timestamps keep a
 * silent resume's elapsed interval separate from the earlier notification.
 *
 * The entry is the turn's LATEST attempt window, not a min/max collapse:
 * safe-point steering continuations legitimately reuse a turnId, so a later
 * `turn.started` opens a fresh window — retaining the earliest start would
 * stretch a silent resume's elapsed interval across the pre-steer attempt. A
 * terminal event closes the open window; a duplicate terminal after a closed
 * window is ignored (the host's terminal latch makes that defensive only).
 */
function turnLifecycleTimingFromEvents(
  events: ReadonlyArray<OpenChatEvent>,
): ReadonlyMap<string, TurnLifecycleTiming> {
  const out = new Map<string, TurnLifecycleTiming>();
  const seenConnectors = new Set<string>();
  let moved: string | null = null;
  for (const event of events) {
    if (event.turnId === null) continue;
    switch (event.type) {
      case "turn.started": {
        if (moved !== null) {
          markContinuedMove(out, moved, event);
          moved = null;
        }
        const previous = out.get(event.turnId);
        out.set(event.turnId, {
          connectorCards: startCards(seenConnectors, event, previous),
          first:
            previous && previous.first !== event.messageId
              ? null
              : event.messageId,
          startedAt: event.timestamp,
          endedAt: null,
          completed: false,
        });
        break;
      }
      case "turn.completed":
      case "turn.stopped":
      case "turn.interrupted": {
        if (
          event.type === "turn.interrupted" &&
          event.metadata?.["moved"] === true
        )
          moved = event.turnId;
        if (event.type === "turn.stopped") moved = null;
        const current = out.get(event.turnId) ?? {
          first: null,
          startedAt: null,
          endedAt: null,
          completed: false,
        };
        if (current.endedAt === null) {
          out.set(event.turnId, {
            ...current,
            endedAt: event.timestamp,
            completed: event.type === "turn.completed",
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * The turn that took in each webhook request, by the request's message id, for
 * the turns that ended by themselves: the latest turn started on it, or the one
 * it was steered into. A turn in `running` is not over, whatever its events say.
 * A request whose turn a person wrote into after it is left out: what the turn
 * did from there on can be about either. So is one whose turn left something
 * open: see `leavesRequestOpen`.
 */
function finishedWebhookTurns(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly events: ReadonlyArray<OpenChatEvent>;
  readonly lifecycles: ReadonlyMap<string, TurnLifecycleTiming>;
  readonly running: ReadonlyArray<string | null>;
}): ReadonlyMap<string, string> {
  const { messages, events, lifecycles, running } = input;
  const kinds = new Map<string, WebhookTurnMessageKind>();
  for (const message of messages) {
    if (message.role === "user") {
      kinds.set(message.messageId, webhookTurnMessageKind(message.message));
    }
  }
  if (![...kinds.values()].includes("request")) return NO_FINISHED_TURNS;
  const turnOf = new Map(
    startedTurns(events).filter(([id]) => kinds.get(id) === "request"),
  );
  const followedByPerson = new Set<string>();
  for (const { messageId, turnKey, byAgent } of steeredMessages(messages)) {
    const kind = kinds.get(messageId) ?? (byAgent ? "other" : "person");
    if (kind === "request" && !turnOf.has(messageId)) {
      turnOf.set(messageId, turnKey);
    }
    if (kind !== "person") continue;
    for (const [request, turn] of turnOf) {
      if (turn === turnKey) followedByPerson.add(request);
    }
  }
  const blocksOf = blocksByTurn(messages, new Set(turnOf.values()));
  return new Map(
    [...turnOf].filter(
      ([request, turnKey]) =>
        !followedByPerson.has(request) &&
        !running.includes(turnKey) &&
        lifecycles.get(turnKey)?.completed === true &&
        !blocksAfter(blocksOf.get(turnKey) ?? [], request).some((block) =>
          leavesRequestOpen(block, request),
        ),
    ),
  );
}

type AssistantBlock = Extract<
  OpenMessage,
  { readonly role: "assistant" }
>["blocks"][number];

function blocksByTurn(
  messages: ReadonlyArray<OpenMessage>,
  turnKeys: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyArray<AssistantBlock>> {
  const blocksOf = new Map<string, AssistantBlock[]>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const turnKey = assistantTurnKey(message);
    if (!turnKeys.has(turnKey)) continue;
    const blocks = blocksOf.get(turnKey);
    if (blocks === undefined) blocksOf.set(turnKey, [...message.blocks]);
    else blocks.push(...message.blocks);
  }
  return blocksOf;
}

/** What a turn did once it had `request`: all of it, or what follows its steer. */
function blocksAfter(
  blocks: ReadonlyArray<AssistantBlock>,
  request: string,
): ReadonlyArray<AssistantBlock> {
  const taken = blocks.findIndex(
    (block) => block.type === "steer" && block.messageId === request,
  );
  return blocks.slice(taken + 1);
}

/** Each turn started on a message, with the message's id before it, in order. */
function startedTurns(
  events: ReadonlyArray<OpenChatEvent>,
): ReadonlyArray<readonly [string, string]> {
  return events.flatMap(({ type, messageId, turnId }) =>
    type === "turn.started" && messageId !== null && turnId !== null
      ? [[messageId, turnId] as const]
      : [],
  );
}

/** The messages each turn took in while it ran, in order. */
function steeredMessages(messages: ReadonlyArray<OpenMessage>): ReadonlyArray<{
  readonly messageId: string;
  readonly turnKey: string;
  readonly byAgent: boolean;
}> {
  return messages.flatMap((message) =>
    message.role !== "assistant"
      ? []
      : message.blocks.flatMap((block) =>
          block.type !== "steer"
            ? []
            : [
                {
                  messageId: block.messageId,
                  turnKey: assistantTurnKey(message),
                  byAgent: block.sender?.type === "agent",
                },
              ],
        ),
  );
}

type WebhookTurnMessageKind = "request" | "person" | "other";

function webhookTurnMessageKind(
  message: OpenUserMessage["message"],
): WebhookTurnMessageKind {
  if (message.kind === "user" || message.kind === "slack") return "person";
  return message.kind === "external" && message.webhook !== undefined
    ? "request"
    : "other";
}

/** `rows`, with each webhook request that is done with naming its turn. */
function withFinishedTurns(
  rows: ReadonlyArray<ChatMessageModel>,
  finished: ReadonlyMap<string, string>,
): ReadonlyArray<ChatMessageModel> {
  if (finished.size === 0) return rows;
  return rows.map((row) => {
    const turnKey = finished.get(row.id);
    return turnKey === undefined ? row : { ...row, finishedInTurn: turnKey };
  });
}

/**
 * Whether the turn's latest attempt window is provably finished: both the
 * matching `turn.started` and a terminal event exist. A start alone is not
 * completion evidence — a fatal connection close clears the active turn
 * while the provider may still be running, and fabricating a completion
 * there would render a zero-length "Resumed" footer for a turn that never
 * ended.
 */
function hasCompletedProviderTurn(timing: TurnLifecycleTiming | null): boolean {
  return (
    timing !== null && timing.startedAt !== null && timing.endedAt !== null
  );
}

function retryTurnHasEnded(
  stopped: TurnStoppedEventInfo | null,
  timing: TurnLifecycleTiming | null,
): boolean {
  return stopped !== null || (timing !== null && timing.endedAt !== null);
}

function nestedSteeredUsersSignature(
  blocks: ReadonlyArray<OpenContentBlock>,
  userMessagesById: ReadonlyMap<string, OpenUserMessage>,
  ctx: RenderedMessagesDisplayContext,
): string {
  const parts = blocks.flatMap((block) => {
    if (block.type !== "steer") return [];
    const message = userMessagesById.get(block.messageId);
    // A turn may draw a nested person, even if only the steer block survived.
    if (message === undefined) {
      const sender = block.sender;
      return sender
        ? [
            JSON.stringify([
              ctx.resolveUserSenderLabel(sender),
              ctx.resolveUserSenderAvatarUrl(sender),
              ctx.resolveUserSenderId?.(sender),
            ]),
          ]
        : [];
    }
    return [
      [
        message.messageId,
        message.timestamp,
        JSON.stringify(userRowSenderFields(message, ctx)),
        outsideInputSignature(message),
        extractPlainTextFromComposerJSONContent(message.message.content),
      ].join(":"),
    ];
  });
  return parts.length === 0 ? "steer-users:none" : parts.join("|");
}

function completedSteerBadge(
  mode: ChatMessageSteerBadge["mode"],
): ChatMessageSteerBadge {
  return { status: "steered", mode };
}

// Identity-stable empties for the head/tail partition's no-merge fast path.
const NO_MESSAGES: ReadonlyArray<OpenMessage> = [];
const NO_RENDERED_MESSAGES: ReadonlyArray<ChatMessageModel> = [];
const NO_ATTACHMENTS: ChatMessageModel["attachments"] = [];
const NO_DEDUPLICATED_IMAGE_TARGETS: ReadonlyMap<
  string,
  AssistantMarkdownImageTarget
> = new Map();
const NO_STEERED_IDS: ReadonlySet<string> = new Set();
const NO_FINISHED_TURNS: ReadonlyMap<string, string> = new Map();
const NO_QUEUED_PROMPT_IDS: ReadonlySet<string> = new Set();
const NO_UNANSWERED_SEND_IDS: ReadonlySet<string> = new Set();
const NO_WAITING_SENDS: ReadonlyArray<OpenChatQueuedPromptItem> = [];
const NO_PENDING_APPROVALS: ReadonlyArray<ChatApprovalState> = [];
const NO_PENDING_FILE_EDIT_APPROVALS: ReadonlyArray<ChatFileEditApprovalState> =
  [];
const NO_PENDING_INTERVIEWS: ReadonlyArray<ChatPendingInterviewState> = [];

interface TurnPauseAccounting {
  readonly pausedDurationMs: number;
  readonly pausedSinceMs: number | null;
  /** Merged, start-sorted user-wait intervals backing the totals above. */
  readonly intervals: ReadonlyArray<PauseInterval>;
}

interface PauseInterval {
  readonly startedAt: number;
  readonly endedAt: number | null;
}

interface PendingPauseRequest {
  readonly turnId: string;
  readonly startedAt: number;
}

interface PendingTurnMetaInput {
  readonly harnessId: OpenAgentSender["harnessId"] | null;
  readonly model: string | null;
  readonly profileLabel: string | null;
  readonly reasoningEffort: string | null;
  readonly serviceTier: string | null;
}

const NO_TURN_PAUSE: TurnPauseAccounting = {
  pausedDurationMs: 0,
  pausedSinceMs: null,
  intervals: [],
};

const NO_PENDING_TURN_META_INPUT: PendingTurnMetaInput = {
  harnessId: null,
  model: null,
  profileLabel: null,
  reasoningEffort: null,
  serviceTier: null,
};

function turnPauseSignature(pause: TurnPauseAccounting): string {
  return `${pause.pausedDurationMs}:${pause.pausedSinceMs ?? "none"}`;
}

function stoppedSignature(stopped: TurnStoppedEventInfo | null): string {
  return stopped === null
    ? "stopped:none"
    : `stopped:${Boolean(stopped.earlierReply)}:${stopped.stoppedAt}:${stopped.reason ?? ""}`;
}

/** What the walk below learned about one durable assistant turn. */
interface WalkedTurnProfile {
  /** This turn's OWN recorded snapshot, from any record that carries one. */
  recorded: AssistantTurnProfile | null;
  /** The anchor in effect at this turn, from the running walk. */
  walkedAnchor: ChatSessionAnchor | null;
  /** The turn's own sender harness, for the anchor-agreement gate. */
  harnessId: OpenAgentSender["harnessId"];
}

/**
 * Which account produced each assistant turn, as a label per turn key.
 *
 * ## The recorded snapshot is the answer wherever it exists
 *
 * An assistant row created by a current host carries `turnProfile`: the
 * profile that turn was DISPATCHED on, stamped at row creation. That is a fact
 * about the turn, so it outranks everything derived and needs no
 * harness-agreement gate - it was stamped from the same run settings as the
 * row's own `sender.harnessId`.
 *
 * ## Why anything else is needed at all
 *
 * Rows written before that field existed carry nothing, and the only evidence
 * left is the `sessionAnchor` on the user row that started the turn, kept in
 * effect across continuation records by the running `currentAnchor` below.
 * (`contextByTurnKey` is the host's answer for a turn whose anchor was
 * established outside a hydrated window; it is the same running walk run over
 * whole history, so it is the same KIND of evidence, not a corrective.)
 *
 * ## Why that evidence is not always usable - the absent-snapshot rule
 *
 * A provider fallback hop re-dispatches ONE user message onto a second attempt,
 * and `recordNativeUserMessageAnchor` then REWRITES that user row's anchor to
 * the replacement's. The original attempt's row is unchanged, so walking to the
 * anchor hands it the account that did not produce it. On a profile-only hop
 * the harness is identical, so the agreement gate below does not catch it.
 *
 * `turnKeysWithUnprovableProfileWalk` owns that rule - the definition of a
 * dispatch attempt, the one-attempt carve-out that preserves every historical
 * label, and the autonomous-turn exclusion. It is IMPORTED rather than restated
 * here: the host runs the identical function over whole history, and two copies
 * of "what counts as an attempt" would drift in the place where the drift shows
 * up as an account name rather than as a failure.
 *
 * Two sources, unioned, because each covers what the other cannot:
 *
 * - the HOST's `profileWalkUnprovable`, which saw whole history. A bounded
 *   window holding one of two attempts counts one and would walk;
 * - this walk's own answer, for the legacy line and full-materialize mode,
 *   where no context is served at all.
 *
 * Absent means NOT RECORDED, never "no profile" - a turn that ran on the
 * ambient login records `{ profileId: null }` and is labelled from it.
 */
function profileLabelsByTurnKeyFromMessages(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly contextByTurnKey: ReadonlyMap<string, TranscriptRowContext>;
  readonly activeTurnId: string | null;
  readonly activeTurnUserMessageId: string | null;
  readonly activeTurnHarnessId: OpenAgentSender["harnessId"] | null;
  readonly activeTurnProfileId: string | null;
}): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  // This client's own answer, over whatever span it holds. Unioned below with
  // the host's, never used instead of it.
  const locallyUnprovable = turnKeysWithUnprovableProfileWalk(input.messages);
  const walk = walkTurnProfiles(input);
  for (const [turnKey, turn] of walk.turns) {
    const label = walkedTurnProfileLabel({
      turn,
      unprovable:
        locallyUnprovable.has(turnKey) ||
        input.contextByTurnKey.get(turnKey)?.profileWalkUnprovable === true,
    });
    if (label !== null) labels.set(turnKey, label);
  }
  // Last, so it can override the walked label for the same turn - exactly
  // when its own conditions hold, and never over a recorded snapshot.
  const active = activeTurnProfileLabel({
    turns: walk.turns,
    activeTurnAnchor: walk.activeTurnAnchor,
    activeTurnId: input.activeTurnId,
    activeTurnHarnessId: input.activeTurnHarnessId,
    activeTurnProfileId: input.activeTurnProfileId,
  });
  if (active !== null) labels.set(active.turnKey, active.label);
  return labels;
}

/**
 * The running anchor walk behind {@link profileLabelsByTurnKeyFromMessages}:
 * one entry per assistant turn, plus the anchor in effect for the active
 * turn's user row. Split out only to keep each half within the complexity
 * budget - the rules are documented on the caller.
 */
function walkTurnProfiles(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly contextByTurnKey: ReadonlyMap<string, TranscriptRowContext>;
  readonly activeTurnUserMessageId: string | null;
}): {
  readonly turns: ReadonlyMap<string, WalkedTurnProfile>;
  readonly activeTurnAnchor: ChatSessionAnchor | null;
} {
  const turns = new Map<string, WalkedTurnProfile>();
  let currentAnchor: ChatSessionAnchor | null = null;
  let activeTurnAnchor: ChatSessionAnchor | null = null;
  for (const message of input.messages) {
    if (message.role === "user") {
      if (message.sessionAnchor !== null) {
        currentAnchor = message.sessionAnchor;
      }
      if (message.messageId === input.activeTurnUserMessageId) {
        activeTurnAnchor = currentAnchor;
      }
      continue;
    }
    const turnKey = assistantTurnKey(message);
    const existing = turns.get(turnKey);
    // A steer can change the anchor, so the last anchor and harness win.
    const walkedAnchor =
      input.contextByTurnKey.get(turnKey)?.sessionAnchor ?? currentAnchor;
    if (existing === undefined) {
      turns.set(turnKey, {
        recorded: message.turnProfile ?? null,
        walkedAnchor,
        harnessId: message.sender.harnessId,
      });
      continue;
    }
    existing.walkedAnchor = walkedAnchor;
    existing.harnessId = message.sender.harnessId;
    if (message.turnProfile !== undefined) {
      existing.recorded = message.turnProfile;
    }
  }
  return { turns, activeTurnAnchor };
}

/**
 * One walked turn's label, or `null` when nothing may be named: a recorded
 * snapshot wins outright; without one, an unprovable walk (either side's
 * verdict) names nothing, and the walked anchor counts only when its harness
 * agrees with the row's.
 */
function walkedTurnProfileLabel(input: {
  readonly turn: WalkedTurnProfile;
  readonly unprovable: boolean;
}): string | null {
  const { turn } = input;
  if (turn.recorded !== null) return profileLabelFromSnapshot(turn.recorded);
  if (input.unprovable) return null;
  if (turn.walkedAnchor === null) return null;
  if (turn.walkedAnchor.harnessId !== turn.harnessId) return null;
  return profileLabelFromSnapshot(turn.walkedAnchor);
}

/**
 * The active turn's label from the anchor in effect for its user row, when
 * that anchor agrees with the live execution on harness AND profile.
 */
function activeTurnProfileLabel(input: {
  readonly turns: ReadonlyMap<string, WalkedTurnProfile>;
  readonly activeTurnAnchor: ChatSessionAnchor | null;
  readonly activeTurnId: string | null;
  readonly activeTurnHarnessId: OpenAgentSender["harnessId"] | null;
  readonly activeTurnProfileId: string | null;
}): { readonly turnKey: string; readonly label: string } | null {
  const anchor = input.activeTurnAnchor;
  if (input.activeTurnId === null || anchor === null) return null;
  // A recorded snapshot on the active turn's own row is authoritative and
  // must not be displaced by this weaker derivation, which reads today's
  // anchor rather than the row's stamped fact.
  if ((input.turns.get(input.activeTurnId)?.recorded ?? null) !== null) {
    return null;
  }
  if (anchor.harnessId !== input.activeTurnHarnessId) return null;
  if (anchor.profileId !== input.activeTurnProfileId) return null;
  return {
    turnKey: input.activeTurnId,
    label: profileLabelFromSnapshot(anchor),
  };
}

function buildTurnPauseAccounting(input: {
  readonly events: ReadonlyArray<OpenChatEvent>;
  readonly activeTurnId: string | null;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
}): ReadonlyMap<string, TurnPauseAccounting> {
  const intervalsByTurn = new Map<string, PauseInterval[]>();
  const pendingRequests = new Map<string, PendingPauseRequest>();
  const livePendingKeys = livePendingPauseKeys(input);

  const startRequest = (
    key: string,
    turnId: string | null,
    startedAt: number,
  ): void => {
    if (turnId === null) return;
    pendingRequests.set(key, { turnId, startedAt });
  };
  const finishRequest = (key: string, endedAt: number): void => {
    const pending = pendingRequests.get(key);
    if (pending === undefined) return;
    addPauseInterval(intervalsByTurn, pending.turnId, {
      startedAt: pending.startedAt,
      endedAt,
    });
    pendingRequests.delete(key);
  };

  for (const event of input.events) {
    if (event.type === "approval.requested" && event.approvalId !== null) {
      startRequest(
        approvalPauseKey(event.approvalId),
        event.turnId,
        event.timestamp,
      );
      continue;
    }
    if (isApprovalWaitEndEvent(event) && event.approvalId !== null) {
      finishRequest(approvalPauseKey(event.approvalId), event.timestamp);
      continue;
    }
    if (event.type === "interview.requested" && event.blockId !== null) {
      startRequest(
        interviewPauseKey(event.blockId),
        event.turnId,
        event.timestamp,
      );
      continue;
    }
    if (isInterviewWaitEndEvent(event) && event.blockId !== null) {
      finishRequest(interviewPauseKey(event.blockId), event.timestamp);
    }
  }

  for (const [key, pending] of pendingRequests) {
    if (!livePendingKeys.has(key)) continue;
    addPauseInterval(intervalsByTurn, pending.turnId, {
      startedAt: pending.startedAt,
      endedAt: null,
    });
  }

  if (input.activeTurnId !== null) {
    addFallbackLivePendingIntervals(input, intervalsByTurn, pendingRequests);
  }

  return pauseAccountingFromIntervals(intervalsByTurn);
}

function livePendingPauseKeys(input: {
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
}): ReadonlySet<string> {
  return new Set([
    ...input.pendingApprovals.map((approval) =>
      approvalPauseKey(approval.approvalId),
    ),
    ...input.pendingFileEditApprovals.map((approval) =>
      approvalPauseKey(approval.approvalId),
    ),
    ...input.pendingInterviews.map((interview) =>
      interviewPauseKey(interview.blockId),
    ),
  ]);
}

function addFallbackLivePendingIntervals(
  input: {
    readonly activeTurnId: string | null;
    readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
    readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
    readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
  },
  intervalsByTurn: Map<string, PauseInterval[]>,
  pendingRequests: ReadonlyMap<string, PendingPauseRequest>,
): void {
  const activeTurnId = input.activeTurnId;
  if (activeTurnId === null) return;
  const addIfMissing = (key: string, requestedAt: number): void => {
    if (pendingRequests.has(key)) return;
    addPauseInterval(intervalsByTurn, activeTurnId, {
      startedAt: requestedAt,
      endedAt: null,
    });
  };
  input.pendingApprovals.forEach((approval) =>
    addIfMissing(approvalPauseKey(approval.approvalId), approval.requestedAt),
  );
  input.pendingFileEditApprovals.forEach((approval) =>
    addIfMissing(approvalPauseKey(approval.approvalId), approval.requestedAt),
  );
  input.pendingInterviews.forEach((interview) =>
    addIfMissing(interviewPauseKey(interview.blockId), interview.requestedAt),
  );
}

function pauseAccountingFromIntervals(
  intervalsByTurn: ReadonlyMap<string, ReadonlyArray<PauseInterval>>,
): ReadonlyMap<string, TurnPauseAccounting> {
  const out = new Map<string, TurnPauseAccounting>();
  for (const [turnId, intervals] of intervalsByTurn) {
    out.set(turnId, mergePauseIntervals(intervals));
  }
  return out;
}

function mergePauseIntervals(
  intervals: ReadonlyArray<PauseInterval>,
): TurnPauseAccounting {
  const sorted = [...intervals]
    .filter(
      (interval) =>
        interval.endedAt === null || interval.endedAt > interval.startedAt,
    )
    .sort((a, b) => a.startedAt - b.startedAt);
  const merged: PauseInterval[] = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last === undefined) {
      merged.push(interval);
      continue;
    }
    // An open interval absorbs everything after it.
    if (last.endedAt === null) continue;
    if (interval.startedAt > last.endedAt) {
      merged.push(interval);
      continue;
    }
    merged[merged.length - 1] = {
      startedAt: last.startedAt,
      endedAt:
        interval.endedAt === null
          ? null
          : Math.max(last.endedAt, interval.endedAt),
    };
  }
  return pauseAccountingFromMergedIntervals(merged);
}

function pauseAccountingFromMergedIntervals(
  merged: ReadonlyArray<PauseInterval>,
): TurnPauseAccounting {
  let pausedDurationMs = 0;
  let pausedSinceMs: number | null = null;
  for (const interval of merged) {
    if (interval.endedAt === null) {
      pausedSinceMs = interval.startedAt;
    } else {
      pausedDurationMs += interval.endedAt - interval.startedAt;
    }
  }
  return { pausedDurationMs, pausedSinceMs, intervals: merged };
}

/**
 * Clip whole-turn pause accounting to the displayed lifecycle window. Pause
 * intervals accumulate per turnId across every attempt, but a row rendered
 * from its latest attempt window (an adopted autonomous resume) measures only
 * that window - subtracting an earlier attempt's user-wait would under-report
 * the resumed attempt's duration. The persisted-timing path passes `null` and
 * keeps whole-turn accounting.
 */
function pauseScopedToWindow(
  pause: TurnPauseAccounting,
  windowStartedAt: number | null,
): TurnPauseAccounting {
  if (windowStartedAt === null || pause.intervals.length === 0) return pause;
  const clipped = pause.intervals.flatMap((interval) => {
    if (interval.endedAt !== null && interval.endedAt <= windowStartedAt) {
      return [];
    }
    if (interval.startedAt >= windowStartedAt) return [interval];
    return [{ startedAt: windowStartedAt, endedAt: interval.endedAt }];
  });
  return pauseAccountingFromMergedIntervals(clipped);
}

function addPauseInterval(
  intervalsByTurn: Map<string, PauseInterval[]>,
  turnId: string,
  interval: PauseInterval,
): void {
  const existing = intervalsByTurn.get(turnId);
  if (existing === undefined) {
    intervalsByTurn.set(turnId, [interval]);
    return;
  }
  existing.push(interval);
}

function approvalPauseKey(approvalId: string): string {
  return `approval:${approvalId}`;
}

function interviewPauseKey(blockId: string): string {
  return `interview:${blockId}`;
}

function isApprovalWaitEndEvent(event: OpenChatEvent): boolean {
  return (
    event.type === "approval.resolved" ||
    event.type === "approval.denied" ||
    event.type === "approval.abandoned"
  );
}

function isInterviewWaitEndEvent(event: OpenChatEvent): boolean {
  return (
    event.type === "interview.resolved" || event.type === "interview.errored"
  );
}

// A provider can rename the running turn before its new bodies arrive.
// Keep the working indicator on the published assistant until the same
// message moves. A dependency or a shared steer alone isn't a rename.
function drawnActiveTurnId(
  turnId: string,
  turns: TranscriptWindow["turns"],
): string {
  const next = "t/" + turnId;
  if (!turns?.frozen.has(next) || turns.published.has(next)) return turnId;
  const group = turns.linked.get(next);
  const target = turns.targets?.get(next);
  if (!group || !target) return turnId;
  for (const owner of group) {
    const previous = turns.published.get(owner);
    if (!previous) continue;
    for (const ref of target.manifest.order) {
      if (ref.kind !== "message") continue;
      const message = previous.get(ref)?.record;
      if (message && "role" in message && message.role === "assistant")
        return message.turnId ?? turnId;
    }
  }
  return turnId;
}

/**
 * The active turn's stable primitive fields, or all-`null` when no turn is
 * running. Spelled out once here so `useRenderedMessages` reads them as plain
 * values: a per-field `activeTurn?.x ?? null` at the call site is five
 * branches in the hook body for no gain, and the absent turn is one decision,
 * not five.
 */
function activeTurnPrimitives(
  activeTurn: ChatActiveTurn | null,
  turns: TranscriptWindow["turns"],
): {
  readonly turnId: string | null;
  readonly userMessageId: string | null;
  readonly harnessId: ChatActiveTurn["harnessId"] | null;
  readonly profileId: string | null;
} {
  if (activeTurn === null) {
    return {
      turnId: null,
      userMessageId: null,
      harnessId: null,
      profileId: null,
    };
  }
  return {
    turnId: drawnActiveTurnId(activeTurn.turnId, turns),
    userMessageId: activeTurn.userMessageId,
    harnessId: activeTurn.harnessId,
    profileId: activeTurn.profileId,
  };
}

function openApprovalBlocks(
  approvals: readonly ChatApprovalState[],
  requests: readonly ChatRequest[] | undefined,
): Map<string, Extract<OpenContentBlock, { type: "approval" }>> {
  const blocks = new Map<
    string,
    Extract<OpenContentBlock, { type: "approval" }>
  >();
  const add = (
    card: ChatApprovalState,
    id: string,
    request: ChatRequestStamp | null,
  ) => {
    if (card.kind !== "tool") return;
    blocks.set(id, {
      type: "approval",
      blockId: id,
      status: "streaming",
      timestamp: card.requestedAt,
      toolName: card.toolName,
      ...approvalDisplay(card.toolName, card.description, card.input),
      decision: null,
      request,
    });
  };
  for (const card of approvals) add(card, card.approvalId, null);
  for (const request of requests ?? []) {
    if (request.kind !== "permission" || request.settlement !== null) continue;
    const { approval, change, listening } = request.payload;
    if (approval.kind === "tool")
      add(approval.card, request.blockId, {
        requestId: request.id,
        input: null,
        secret: null,
        settlement: null,
        change,
        listening,
      });
  }
  return blocks;
}

// On reconnect a Focused tail can omit a turn whose only block is an
// open approval. Its live card still precedes a steer accepted before the
// next snapshot. Supply the missing block for display only.
function withJoiningApprovals(
  live: LiveAssistantMessage | null,
  joiningTurnId: string | null,
  approvals: readonly ChatApprovalState[],
  requests: readonly ChatRequest[] | undefined,
): LiveAssistantMessage | null {
  if (
    !live ||
    joiningTurnId !== live.turnId ||
    (!approvals.length && !requests?.length)
  )
    return live;
  const missing = openApprovalBlocks(approvals, requests);
  for (const block of live.blocks) missing.delete(block.blockId);
  const joined = [...missing.values()].filter(
    (block) => block.timestamp >= live.startedAt,
  );
  return joined.length
    ? { ...live, blocks: [...live.blocks, ...joined] }
    : live;
}

function useTurnPartition(
  input: RenderedMessagesInput,
  activeTurnId: string | null,
) {
  const records = input.recordView !== undefined && input.recordView !== null;
  const legacyLive = records ? null : input.liveAssistantMessage;
  const legacyTurn = legacyLive?.turnId ?? null;
  const { messages: indexedMessages, drafts } = useMessageIndex(
    input.messages,
    records,
    input.recordView === "focused" ? activeTurnId : null,
    input.messageUpdate,
  );
  // Only old hosts send a separate live message to fold into the tail.
  const partition = useMemo(() => {
    if (legacyTurn === null)
      return { settled: indexedMessages, changingRecords: NO_MESSAGES };
    const changingRecords: OpenMessage[] = [];
    const settled = indexedMessages.filter((message) => {
      if (message.role !== "assistant" || message.turnId !== legacyTurn)
        return true;
      changingRecords.push(message);
      return false;
    });
    return {
      settled: changingRecords.length ? settled : indexedMessages,
      changingRecords,
    };
  }, [indexedMessages, legacyTurn]);
  return {
    records,
    legacyLive,
    liveTurnKey: records ? activeTurnId : legacyTurn,
    indexedMessages,
    drafts,
    ...partition,
  };
}

export function useRenderedMessages(
  input: RenderedMessagesInput,
  displayContext: RenderedMessagesDisplayContext,
): ReadonlyArray<ChatMessageModel> {
  // The `activeTurn` object changes when any part of it does (its status, its
  // settings), so a memo that needs only these depends on them alone.
  const {
    turnId: activeTurnId,
    userMessageId: activeTurnUserMessageId,
    harnessId: activeTurnHarnessId,
    profileId: activeTurnProfileId,
  } = activeTurnPrimitives(input.activeTurn, input.recordTurns);
  const {
    records,
    legacyLive,
    liveTurnKey,
    indexedMessages,
    settled,
    drafts,
    changingRecords,
  } = useTurnPartition(input, activeTurnId);
  // Re-keyed from ROW ids to TURN keys once per publish. Every row of a turn
  // carries the same context object, so the map is at most one entry per
  // hydrated turn, and the derivations below all hold a turn key rather than a
  // row id. Non-assistant rows drop out here and are read by row id where they
  // are needed.
  const contextByTurnKey = useMemo(() => {
    const byTurnKey = new Map<string, TranscriptRowContext>();
    for (const rowId of Object.keys(input.rowContext)) {
      const turnKey = assistantRowTurnKey(rowId);
      if (turnKey === null || turnKey === "") continue;
      byTurnKey.set(turnKey, input.rowContext[rowId]);
    }
    return byTurnKey;
  }, [input.rowContext]);
  const profileLabelsByTurnKey = useMemo(
    () =>
      profileLabelsByTurnKeyFromMessages({
        messages: indexedMessages,
        contextByTurnKey,
        activeTurnId,
        activeTurnUserMessageId,
        activeTurnHarnessId,
        activeTurnProfileId,
      }),
    [
      indexedMessages,
      contextByTurnKey,
      activeTurnId,
      activeTurnUserMessageId,
      activeTurnHarnessId,
      activeTurnProfileId,
    ],
  );
  const pendingTurn = input.pendingTurn ?? null;
  const [firstObservedAt] = useState(() => Date.now());
  const observedAt = input.turnObservedAt ?? firstObservedAt;
  const localPrompt = useMemo(
    () =>
      localPromptForPresentation(
        indexedMessages,
        input.pendingUserMessages,
        activeTurnUserMessageId,
        pendingTurn,
      ),
    [
      indexedMessages,
      input.pendingUserMessages,
      activeTurnUserMessageId,
      pendingTurn,
    ],
  );
  const presentation = resolveTurnPresentation({
    chatId: input.ownerId,
    pendingTurn,
    activeTurn: input.activeTurn,
    observedAt,
    localMessageCreatedAt: localPrompt?.timestamp ?? null,
    hostAnchorAt: input.activeTurn?.startedAt ?? null,
  });
  const activeTurnMetaInput = useMemo(
    () =>
      presentationTurnMeta(
        presentation.settings,
        profileLabelsByTurnKey.get(activeTurnId ?? ""),
        displayContext.resolveProfileLabel,
      ),
    [
      presentation.settings,
      profileLabelsByTurnKey,
      activeTurnId,
      displayContext.resolveProfileLabel,
    ],
  );
  const activeRunMeta = useMemo(
    () => pendingTurnMeta(activeTurnMetaInput, displayContext),
    [activeTurnMetaInput, displayContext],
  );
  const activeRunState = pendingRunState(input.runStatus, pendingTurn);
  const pendingApprovals = input.pendingApprovals ?? NO_PENDING_APPROVALS;
  const pendingFileEditApprovals =
    input.pendingFileEditApprovals ?? NO_PENDING_FILE_EDIT_APPROVALS;
  const pendingInterviews = input.pendingInterviews ?? NO_PENDING_INTERVIEWS;
  const queuedPromptMessageIds =
    input.queuedPromptMessageIds ?? NO_QUEUED_PROMPT_IDS;
  const waitingPersonSends = input.waitingPersonSends ?? NO_WAITING_SENDS;
  const unansweredSendIds = input.unansweredSendIds ?? NO_UNANSWERED_SEND_IDS;
  const { restoringWithdrawn, hiddenWithdrawnMessageId } =
    resolveWithdrawnTranscriptState(
      input.withdrawnMessageId,
      input.restoringWithdrawnDelivery,
    );
  const startedMessageId = input.startedMessageId;
  const turnPauseAccounting = useMemo(
    () =>
      buildTurnPauseAccounting({
        events: input.events,
        activeTurnId,
        pendingApprovals,
        pendingFileEditApprovals,
        pendingInterviews,
      }),
    [
      input.events,
      activeTurnId,
      pendingApprovals,
      pendingFileEditApprovals,
      pendingInterviews,
    ],
  );

  // Rescan on event or row-context changes, skipping pure streamed deltas.
  const checkpointViews = useMemo(
    () => checkpointManifestViewsFromEvents(input.events, contextByTurnKey),
    [input.events, contextByTurnKey],
  );
  const steeredMessageIds = useMemo(
    () => completedSteerMessageIds(input.events, input.rowContext),
    [input.events, input.rowContext],
  );
  const turnLifecycleTimingByTurnKey = useMemo(
    () => turnLifecycleTimingFromEvents(input.events),
    [input.events],
  );
  const turnStoppedByTurnKey = useMemo(
    () =>
      stopsWithEarlierReplies(
        input.events,
        indexedMessages,
        turnLifecycleTimingByTurnKey,
      ),
    [input.events, indexedMessages, turnLifecycleTimingByTurnKey],
  );
  // The setup card row(s) are derived from the same event log, keyed on events
  // plus the (stable) binding identity, so a streamed delta doesn't re-scan or
  // re-partition the setup lifecycle windows.
  const epicId = input.epicId;
  const ownerId = input.ownerId;
  const ownerKind = input.ownerKind;
  const viewTabId = input.viewTabId;
  const setupCardWindows = input.setupCardWindows;
  const setupCardRows = useMemo(
    () =>
      buildSetupCardRows(
        input.events,
        { epicId, ownerId, ownerKind },
        setupCardWindows,
      ),
    [input.events, epicId, ownerId, ownerKind, setupCardWindows],
  );
  // Project each row into its transcript card PLUS the placement signals the
  // final merge needs (anchor target + genesis-pin discriminator), so that merge
  // never has to index `setupCardRows` positionally in parallel with the cards.
  const setupCardEntries = useMemo(
    () =>
      setupCardRows.map((row) => ({
        // The HOST's window index, not this array's position - see
        // `adoptWholeLogIdentity`. Indexing positionally here is what made the
        // card compute a row id the skeleton never published.
        message: buildSetupCardMessage(row, ownerId, viewTabId),
        anchorId: row.triggeringMessageId,
        isGenesisPin: row.isGenesisPin,
      })),
    [setupCardRows, ownerId, viewTabId],
  );
  const forkedChatLinkMessages = useMemo(
    () => buildForkedChatLinkMessages(input.events, viewTabId),
    [input.events, viewTabId],
  );
  const notificationAnchorMessages = useMemo(
    () => buildNotificationAnchorMessages(input.events),
    [input.events],
  );

  const autoJudgeUnattendedDenialMessages = useMemo(
    () => buildAutoJudgeUnattendedDenialMessages(input.events),
    [input.events],
  );

  const autoJudgeNoticeMessages = useMemo(
    () => buildAutoJudgeNoticeMessages(input.events),
    [input.events],
  );

  const importedChatMarkerMessages = useMemo(
    () => buildImportedChatMarkerMessages(input.events),
    [input.events],
  );

  // User records can be referenced from either partition (steer rows render
  // inside their nesting turn); build the lookup once per snapshot and thread
  // it everywhere instead of letting each walk rebuild it.
  const activeStartedAt = input.activeTurn?.startedAt;
  const { userMessagesById, joiningTurnId } = useMemo(
    () =>
      indexUserMessages(
        indexedMessages,
        activeTurnId,
        activeTurnUserMessageId,
        activeStartedAt,
      ),
    [indexedMessages, activeTurnId, activeTurnUserMessageId, activeStartedAt],
  );

  // On legacy streams the live row merges into a turn only when a persisted
  // assistant message already shares its `turnId` (multi-record / post-snapshot
  // turns). The store routes streamed deltas to EITHER `messages` or
  // `liveAssistantMessage`, never both, so in the common streaming case the
  // live row stands alone and the persisted render is independent of it.
  const liveAssistant = useMemo(
    () =>
      withJoiningApprovals(
        legacyLive,
        joiningTurnId,
        pendingApprovals,
        input.pendingRequests,
      ),
    [legacyLive, joiningTurnId, pendingApprovals, input.pendingRequests],
  );
  const liveMergesIntoPersisted = changingRecords.length > 0;

  // A withdrawn opening anchors nothing: its row is hidden below, and a
  // record-less `turn.stopped` naming it (a legacy chat's stop during the old
  // setup window, migrated on upgrade) would otherwise draw an orphan stopped
  // boundary until the host's own removal of the row lands.
  const retainedUsers = useMemo(() => {
    const users = new Map<string, OpenUserMessage | undefined>(
      userMessagesById,
    );
    for (const { messageId } of input.pendingUserMessages) {
      if (!users.has(messageId)) users.set(messageId, undefined);
    }
    if (hiddenWithdrawnMessageId !== null)
      users.delete(hiddenWithdrawnMessageId);
    return users;
  }, [userMessagesById, input.pendingUserMessages, hiddenWithdrawnMessageId]);

  const activeTurnSteeredIdsKey = useMemo(
    () => activeTurnSteeredIdsContentKey(changingRecords, liveAssistant),
    [changingRecords, liveAssistant],
  );
  const activeTurnSteeredMessageIds = useMemo(
    (): ReadonlySet<string> =>
      new Set(
        activeTurnSteeredIdsKey === ""
          ? []
          : activeTurnSteeredIdsKey.split("\n"),
      ),
    [activeTurnSteeredIdsKey],
  );

  // Turns present in the snapshot (plus the live turn) survive the cache
  // sweep; anything else fell out of the transcript (branch edits, deletes).
  const retainedTurnKeys = useMemo((): ReadonlySet<string> => {
    const keys = new Set(
      indexedMessages
        .filter(
          (message): message is OpenAssistantMessage =>
            message.role === "assistant",
        )
        .map(assistantTurnKey),
    );
    if (liveTurnKey !== null) keys.add(liveTurnKey);
    return keys;
  }, [indexedMessages, liveTurnKey]);
  const stoppedWithoutAssistantRecords = useMemo(
    () =>
      renderStoppedTurnsWithoutAssistantRecords(
        turnStoppedByTurnKey,
        retainedTurnKeys,
        activeTurnId,
        retainedUsers,
      ),
    [turnStoppedByTurnKey, retainedTurnKeys, activeTurnId, retainedUsers],
  );

  const finishedTurns = useMemo(
    () =>
      finishedWebhookTurns({
        messages: indexedMessages,
        events: input.events,
        lifecycles: turnLifecycleTimingByTurnKey,
        running: [activeTurnId, liveTurnKey],
      }),
    [
      indexedMessages,
      input.events,
      turnLifecycleTimingByTurnKey,
      activeTurnId,
      liveTurnKey,
    ],
  );
  const renderHead = useMemo(() => {
    const projection: PersistedMessagesRenderInput = {
      messages: settled,
      records,
      continuation: {
        running: activeTurnId ?? liveTurnKey,
        activeTurnUserMessageId,
        activating:
          activeTurnId === null &&
          liveTurnKey === null &&
          pendingTurn === null &&
          activeRunState === "running",
        skeleton: input.skeleton,
        latestForkable: input.latestForkable,
        detailedSkeleton: input.detailedSkeleton,
      },
      userMessagesById,
      profileLabelsByTurnKey,
      contextByTurnKey,
      liveAssistant: null,
      externallyNestedSteeredMessageIds: activeTurnSteeredMessageIds,
      checkpointViews,
      activeTurnId,
      activeRunState,
      turnPauseAccounting,
      steeredMessageIds,
      turnStoppedByTurnKey,
      turnLifecycleTimingByTurnKey,
      sweepRetainedTurnKeys: retainedTurnKeys,
      ctx: displayContext,
      epicId,
      chatId: ownerId,
    };
    return prepareTranscript(projection, finishedTurns);
  }, [
    finishedTurns,
    input.skeleton,
    input.latestForkable,
    input.detailedSkeleton,
    activeTurnUserMessageId,
    pendingTurn,
    liveTurnKey,
    settled,
    records,
    userMessagesById,
    profileLabelsByTurnKey,
    contextByTurnKey,
    activeTurnSteeredMessageIds,
    retainedTurnKeys,
    checkpointViews,
    activeTurnId,
    activeRunState,
    turnPauseAccounting,
    steeredMessageIds,
    turnStoppedByTurnKey,
    turnLifecycleTimingByTurnKey,
    displayContext,
    epicId,
    ownerId,
  ]);

  // Legacy live blocks merge with their persisted records here.
  const tail = useMemo(
    () =>
      changingRecords.length === 0
        ? NO_RENDERED_MESSAGES
        : renderPersistedMessages({
            messages: changingRecords,
            records,
            userMessagesById,
            profileLabelsByTurnKey,
            contextByTurnKey,
            liveAssistant,
            externallyNestedSteeredMessageIds: NO_STEERED_IDS,
            checkpointViews,
            activeTurnId,
            activeRunState,
            turnPauseAccounting,
            steeredMessageIds,
            turnStoppedByTurnKey,
            turnLifecycleTimingByTurnKey,
            // The tail walk runs per streamed delta; only the settled-head
            // walk (once per snapshot) sweeps the turn cache.
            sweepRetainedTurnKeys: null,
            ctx: displayContext,
            epicId,
            chatId: ownerId,
          }).rows,
    [
      changingRecords,
      records,
      userMessagesById,
      profileLabelsByTurnKey,
      contextByTurnKey,
      liveAssistant,
      checkpointViews,
      activeTurnId,
      activeRunState,
      turnPauseAccounting,
      steeredMessageIds,
      turnStoppedByTurnKey,
      turnLifecycleTimingByTurnKey,
      displayContext,
      epicId,
      ownerId,
    ],
  );

  const persisted = useMemo(() => {
    const rows = renderHead(drafts);
    return tail.length ? [...rows, ...tail] : rows;
  }, [renderHead, drafts, tail]);

  const turnRunning = input.activeTurn !== null;
  const waiting = useMemo(
    () =>
      waitingPersonSends.flatMap((item) =>
        renderWaitingPersonSend(
          item,
          unansweredSendIds,
          turnRunning,
          displayContext,
        ),
      ),
    [waitingPersonSends, unansweredSendIds, turnRunning, displayContext],
  );
  const { opening, openingId } = useKeptOpening({
    handed: input.opening,
    pending: input.pendingUserMessages,
    hostRows: [persisted, waiting],
    queue: input.queueItems,
    withdrawnMessageId: hiddenWithdrawnMessageId,
  });
  const pending = useMemo(
    () =>
      renderPendingRows(
        input.pendingUserMessages,
        opening,
        openingId,
        displayContext,
      ),
    [input.pendingUserMessages, opening, openingId, displayContext],
  );
  const projectedWithdrawnUserRow = useMemo(
    () =>
      restoringWithdrawn === null
        ? null
        : renderRestoringWithdrawnUserRow({
            restoring: restoringWithdrawn,
            fallbackTimestamp: observedAt,
            fallbackUserId: ownerId,
            ctx: displayContext,
          }),
    [restoringWithdrawn, observedAt, ownerId, displayContext],
  );

  const live = useMemo(
    () =>
      renderLiveAssistant({
        connectorCards:
          (liveAssistant &&
            turnLifecycleTimingByTurnKey.get(liveAssistant.turnId)
              ?.connectorCards) ||
          [],
        first:
          liveAssistant === null
            ? null
            : (turnLifecycleTimingByTurnKey.get(liveAssistant.turnId)?.first ??
              null),
        liveAssistant,
        userMessagesById,
        profileLabelsByTurnKey,
        mergesIntoPersisted: liveMergesIntoPersisted,
        checkpointViews,
        activeRunState,
        turnPauseAccounting,
        ctx: displayContext,
        epicId,
        chatId: ownerId,
      }),
    [
      liveAssistant,
      turnLifecycleTimingByTurnKey,
      userMessagesById,
      profileLabelsByTurnKey,
      liveMergesIntoPersisted,
      checkpointViews,
      activeRunState,
      turnPauseAccounting,
      displayContext,
      epicId,
      ownerId,
    ],
  );

  const rows = useMemo(() => {
    // Keep a withdrawn prompt visible during draft restoration. Then hide
    // persisted and optimistic copies until the host removes the row,
    // which can take a reindex and a new snapshot.
    const requeued = waitingDeliveries(waiting);
    const shownPersisted = withoutWithdrawnUserRow(
      withoutRequeued(persisted, requeued),
      hiddenWithdrawnMessageId,
    );
    const shownPending = withoutWithdrawnUserRow(
      pending,
      hiddenWithdrawnMessageId,
    );
    // A transcript send owns its working row from Enter. The host turn later
    // replaces the placeholder id; its presentation keeps the same send origin.
    // Local message timestamps also floor the row's position below its prompt.
    // Suppress the pre-turn "Working…" indicator only while the LIVE setup
    // lifecycle is in flight: the open (current) window has a workspace still
    // `setting-up`, so the card itself stands in for the awaited turn. Two
    // guards matter:
    //  - `row.isActive` (NOT the row state): a window closed by a boundary
    //    (`worktree.missing` / re-bind) can be stranded at `setting-up` when the
    //    worktree vanished mid-setup, and that historical card must never gate a
    //    later normal turn.
    //  - per-workspace `setting-up` (NOT the rolled-up `aggregate.state`): the
    //    rollup ranks `failed` above `setting-up`, so a multi-repo window with
    //    one failed + one still-running repo rolls up to `failed`; keying off the
    //    aggregate would wrongly un-suppress the indicator while a repo is still
    //    in flight (a stray "Working…" beside the live card).
    const setupGating = setupCardRows.some(
      (row) =>
        row.isActive &&
        row.model.workspaces.some(
          (workspace) =>
            workspace.state === "creating" || workspace.state === "setting-up",
        ),
    );
    const trailing =
      setupGating && pendingTurn === null
        ? []
        : renderPendingRunIndicator({
            activeRunState,
            activeTurnId,
            activeTurnStartedAt: presentation.elapsedStartedAt,
            activeTurnMeta: activeRunMeta,
            turnPauseAccounting,
            rendered: [...shownPersisted, ...shownPending, ...live],
          });

    // A prompt is drawn in one place.
    //
    // The optimistic row covers the instant after send, before the host has
    // queued or persisted it. Once the host has that prompt in the queue, the
    // queue row is the copy that survives a reload and a paused setup, so the
    // optimistic row stays in the store (a queued send is not a lost send) and
    // is not drawn. Once the host has persisted the message, that transcript
    // row is the copy; the optimistic row shares its id and drops.
    const persistedIds = new Set(shownPersisted.map((message) => message.id));
    // A waiting message's transcript row is its copy once the host has
    // delivered it, which can be a frame before its queue item leaves.
    const shownWaiting = withoutWithdrawnUserRow(
      waiting,
      hiddenWithdrawnMessageId,
    ).filter((message) => !persistedIds.has(message.id));
    // A new task's first message yields to a queue item only where the queue
    // item is drawn as a row.
    const openingQueuedUndrawn =
      openingId !== null &&
      !shownWaiting.some((message) => message.id === openingId);
    const dedupedPending = shownPending.filter(
      (message) =>
        !persistedIds.has(message.id) &&
        !(
          openingId !== null &&
          message.id === openingId &&
          message.id === startedMessageId
        ) &&
        (!queuedPromptMessageIds.has(message.id) ||
          (message.id === openingId && openingQueuedUndrawn)),
    );

    const heldWithdrawnRows = selectHeldWithdrawnUserRows(
      projectedWithdrawnUserRow,
      persistedIds,
      shownWaiting,
      dedupedPending,
    );

    // `baseRows` = everything that sorts by `createdAt`. Assembled before the
    // cards so the common case can early-out without the anchor machinery. The
    // imported-chat markers are deliberately NOT here - they are pinned (see
    // `pinImportedChatMarkers`), so sorting them would only file them wrongly.
    const baseRows = [
      ...shownPersisted,
      ...placeOpeningFollowUps(opening, dedupedPending, [
        shownPersisted,
        shownWaiting,
      ]),
      ...shownWaiting,
      ...heldWithdrawnRows,
      ...live,
      ...stoppedWithoutAssistantRecords,
      ...forkedChatLinkMessages,
      ...notificationAnchorMessages,
      // After the anchors, because `projectTranscriptRows` appends its passes
      // in this same order and a tie between two events sharing a timestamp is
      // resolved by that order alone. Moving any of these lists moves ordinals.
      ...autoJudgeUnattendedDenialMessages,
      ...autoJudgeNoticeMessages,
      ...trailing,
    ].map((row) =>
      row.role === "assistant" &&
      row.runState !== null &&
      localPrompt !== undefined
        ? {
            ...row,
            createdAt: Math.max(row.createdAt, localPrompt.timestamp + 1),
          }
        : row,
    );

    const ordered = (rows: ChatMessageModel[]) =>
      placeReconnectRows(
        rows.sort(compareCanonicalRowOrder),
        input.reconnectOrder,
        {
          pending: dedupedPending,
          waiting: waitingPersonSends,
          persisted: persistedIds,
        },
      );

    // Overwhelmingly common case - this chat has no worktree setup card: a plain
    // `createdAt` sort. Skips the per-render anchor Set/Map/weave entirely. This
    // memo re-runs on every streamed delta, so the no-card path must stay cheap.
    if (setupCardEntries.length === 0) {
      return pinImportedChatMarkers(
        importedChatMarkerMessages,
        ordered(baseRows),
      );
    }

    // Only the initial worktree of an unforked chat pins above its history.
    // A fork's own setup belongs after the inherited conversation; the shared
    // whole-log partition supplies that decision even for a cold range.
    const pinGenesisCard = setupCardEntries[0].isGenesisPin;

    // Every OTHER (mid-chat) setup card anchors DIRECTLY above the user message
    // whose send created it - by message id (`anchorId`), NOT `createdAt`. The
    // card is broadcast before the slow `git worktree add` while its message
    // persists only AFTER the add, so a timestamp sort would drop the card below
    // the message and then jump it above once the persisted message lands.
    // Anchoring by id keeps the card pinned immediately above its message across
    // the optimistic-echo -> persisted-message swap (both share the id).
    const baseIds = new Set(baseRows.map((message) => message.id));
    const cardsByAnchor = new Map<string, ChatMessageModel[]>();
    const floatingCards: ChatMessageModel[] = [];
    setupCardEntries.forEach((entry, index) => {
      if (pinGenesisCard && index === 0) return;
      // Anchor only when the triggering message is an actual transcript row. It
      // is NOT for: a send still QUEUED behind an active turn (rendered as a
      // queue item, not a row), a STEERED send (nested inside its turn), or a
      // message later BRANCHED/DELETED away. Those fall back to a `createdAt`
      // float so the card still renders - near the tail for a fresh creation,
      // chronologically for a historical one - rather than vanishing, and it
      // re-anchors on its own once/if the message becomes a transcript row.
      if (entry.anchorId !== null && baseIds.has(entry.anchorId)) {
        const list = cardsByAnchor.get(entry.anchorId);
        if (list === undefined) {
          cardsByAnchor.set(entry.anchorId, [entry.message]);
        } else {
          list.push(entry.message);
        }
      } else {
        floatingCards.push(entry.message);
      }
    });

    const sorted = ordered([...baseRows, ...floatingCards]);

    // Weave each anchored card in immediately above its message. A push loop
    // (not flatMap) avoids allocating a wrapper array per transcript row.
    let woven: ReadonlyArray<ChatMessageModel> = sorted;
    if (cardsByAnchor.size > 0) {
      const interleaved: ChatMessageModel[] = [];
      for (const message of sorted) {
        const anchored = cardsByAnchor.get(message.id);
        if (anchored !== undefined) interleaved.push(...anchored);
        interleaved.push(message);
      }
      woven = interleaved;
    }
    return pinImportedChatMarkers(
      importedChatMarkerMessages,
      pinGenesisCard ? [setupCardEntries[0].message, ...woven] : woven,
    );
  }, [
    persisted,
    pending,
    waiting,
    live,
    stoppedWithoutAssistantRecords,
    forkedChatLinkMessages,
    importedChatMarkerMessages,
    notificationAnchorMessages,
    autoJudgeUnattendedDenialMessages,
    autoJudgeNoticeMessages,
    setupCardRows,
    setupCardEntries,
    queuedPromptMessageIds,
    input.reconnectOrder,
    waitingPersonSends,
    opening,
    openingId,
    hiddenWithdrawnMessageId,
    projectedWithdrawnUserRow,
    startedMessageId,
    activeRunState,
    activeTurnId,
    activeRunMeta,
    pendingTurn,
    localPrompt,
    presentation.elapsedStartedAt,
    turnPauseAccounting,
  ]);
  // A memo of its own, off the one above: `chatWorking` flips with every
  // background edge and must not rebuild the row list to restamp one row.
  const chatWorking = input.chatWorking ?? false;
  const presentRow = useMemo(
    () =>
      activeRowPresenter({
        records,
        joiningTurnId,
        input: { ownerId: input.ownerId, activeTurn: input.activeTurn },
        pendingTurn,
        observedAt,
        localPrompt,
        meta: activeRunMeta,
      }),
    [
      records,
      joiningTurnId,
      input.ownerId,
      input.activeTurn,
      pendingTurn,
      observedAt,
      localPrompt,
      activeRunMeta,
    ],
  );
  return useMemo(
    () => withOwedAutonomousResume(rows.map(presentRow), chatWorking),
    [rows, presentRow, chatWorking],
  );
}

function pendingRunState(
  runStatus: ChatRunStatus,
  pendingTurn: PendingTurn | null,
): ChatMessageRunState | null {
  if (runStatus !== "idle") return runStatus;
  return pendingTurn === null ? null : "running";
}

function localPromptForPresentation(
  messages: readonly OpenMessage[],
  pending: readonly PendingUserMessage[],
  activeUserId: string | null,
  pendingTurn: PendingTurn | null,
): PendingUserMessage | undefined {
  const id = activeUserId ?? pendingTurn?.messageId;
  if (
    id === undefined ||
    !pending.length ||
    messages.some((message) => message.messageId === id)
  )
    return undefined;
  return pending.find((message) => message.messageId === id);
}

function activePresentationMeta(
  resolved: AssistantTurnMeta | null,
  recorded: AssistantTurnMeta | null,
): AssistantTurnMeta | null {
  if (resolved === null) return recorded;
  const envCredentialVar = recorded?.envCredentialVar ?? null;
  const costUsd = recorded?.costUsd ?? null;
  if (envCredentialVar === null && costUsd === null) return resolved;
  const costEstimated =
    costUsd === null
      ? resolved.costEstimated
      : (recorded?.costEstimated ?? false);
  return { ...resolved, envCredentialVar, costUsd, costEstimated };
}

function activeRowPresenter(args: {
  readonly joiningTurnId: string | null;
  readonly records: boolean;
  readonly input: Pick<RenderedMessagesInput, "ownerId" | "activeTurn">;
  readonly pendingTurn: PendingTurn | null;
  readonly observedAt: number;
  readonly localPrompt: PendingUserMessage | undefined;
  readonly meta: AssistantTurnMeta | null;
}): (row: ChatMessageModel) => ChatMessageModel {
  const { input, pendingTurn, observedAt, localPrompt, meta } = args;
  // messageAccepted can precede the steer block. Keep the request on its
  // own turn even when an optimistic send sorts after the incoming event.
  const joining = args.joiningTurnId;
  const cache = args.records
    ? new WeakMap<ChatMessageModel, ChatMessageModel>()
    : null;
  return (row) => {
    if (row.role !== "assistant") return row;
    const cached = cache?.get(row);
    if (cached) return cached;
    const current =
      joining !== null &&
      row.turnId === joining &&
      !row.outsideInputs?.byRow.size
        ? { ...row, joiningOutside: true }
        : row;
    if (row.runState === null) {
      if (current !== row) cache?.set(row, current);
      return current;
    }
    const resolved = resolveTurnPresentation({
      chatId: input.ownerId,
      pendingTurn,
      activeTurn: input.activeTurn,
      observedAt,
      localMessageCreatedAt: localPrompt?.timestamp ?? null,
      hostAnchorAt: row.createdAt,
    });
    const presented = {
      ...current,
      createdAt: resolved.rowAnchorAt,
      elapsedStartedAt: resolved.elapsedStartedAt,
      workingVerbSeed: resolved.verbSeed,
      assistantMeta: activePresentationMeta(meta, row.assistantMeta),
    };
    cache?.set(row, presented);
    return presented;
  };
}

/**
 * Marks a background event at the transcript's tail as still owed to the
 * agent while the host reports the chat working.
 *
 * A notification row no provider turn has adopted is the same row whether the
 * resume is still coming or never will: nothing durable tells the two apart.
 * The chat's own run state does. The host counts a settled outcome it has yet
 * to hand over as work, so while that reads true the row has not ended and
 * must not say it did; once the chat goes idle, or anything follows the row,
 * it has.
 *
 * Only the last row is read. Background work unrelated to the note also keeps
 * the chat working, and that is why this holds the ending back rather than
 * asserting a resume: all it knows is that the agent may yet be woken.
 */
function withOwedAutonomousResume(
  rows: ReadonlyArray<ChatMessageModel>,
  chatWorking: boolean,
): ReadonlyArray<ChatMessageModel> {
  if (!chatWorking) return rows;
  const last = rows.at(-1);
  if (
    last === undefined ||
    last.role !== "assistant" ||
    last.turnHasOnlyAutonomousResumeSegments !== true ||
    last.showCompletionFooter !== false ||
    last.stopped !== null
  ) {
    return rows;
  }
  return [...rows.slice(0, -1), { ...last, autonomousResumeOwed: true }];
}

// A stopped steer can return to the queue under a new prompt id before its
// old transcript row disappears. The service delivery survives that change.
function waitingDeliveries(waiting: readonly ChatMessageModel[]) {
  const deliveries = new Map<string, ChatMessageModel>();
  for (const row of waiting) {
    const delivery = row.externalMessage?.deliveryId;
    if (delivery) deliveries.set(delivery, row);
  }
  return deliveries;
}

function withoutRequeued(
  rows: readonly ChatMessageModel[],
  deliveries: ReadonlyMap<string, ChatMessageModel>,
) {
  if (!deliveries.size) return rows;
  return rows.filter((row) => {
    const delivery = row.externalMessage?.deliveryId;
    if (!delivery) return true;
    const queued = deliveries.get(delivery);
    // On resume the new transcript row can arrive before the queue clears.
    return !queued || (queued.id === row.id && !queued.heldOutside);
  });
}

/**
 * The rows without the user row of a withdrawn opening - the same array when
 * there is none. Keyed by row id, which a user row and its optimistic echo
 * share (both are the message id).
 */
function withoutWithdrawnUserRow(
  rows: ReadonlyArray<ChatMessageModel>,
  withdrawnMessageId: string | null,
): ReadonlyArray<ChatMessageModel> {
  if (withdrawnMessageId === null) return rows;
  return rows.filter(
    (row) => row.role !== "user" || row.id !== withdrawnMessageId,
  );
}

function resolveWithdrawnTranscriptState(
  withdrawnMessageId: string | null,
  restoringWithdrawnDelivery: RenderedMessagesInput["restoringWithdrawnDelivery"],
): {
  readonly restoringWithdrawn: NonNullable<
    RenderedMessagesInput["restoringWithdrawnDelivery"]
  > | null;
  readonly hiddenWithdrawnMessageId: string | null;
} {
  const restoringWithdrawn =
    restoringWithdrawnDelivery !== undefined &&
    restoringWithdrawnDelivery !== null &&
    restoringWithdrawnDelivery.messageId === withdrawnMessageId
      ? restoringWithdrawnDelivery
      : null;
  return {
    restoringWithdrawn,
    hiddenWithdrawnMessageId:
      restoringWithdrawn === null ? withdrawnMessageId : null,
  };
}

function selectHeldWithdrawnUserRows(
  projected: ChatMessageModel | null,
  persistedIds: ReadonlySet<string>,
  shownWaiting: ReadonlyArray<ChatMessageModel>,
  dedupedPending: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<ChatMessageModel> {
  if (projected === null) return NO_RENDERED_MESSAGES;
  if (
    persistedIds.has(projected.id) ||
    shownWaiting.some((row) => row.id === projected.id) ||
    dedupedPending.some((row) => row.id === projected.id)
  ) {
    return NO_RENDERED_MESSAGES;
  }
  return [projected];
}

function renderRestoringWithdrawnUserRow(input: {
  readonly restoring: NonNullable<
    RenderedMessagesInput["restoringWithdrawnDelivery"]
  >;
  readonly fallbackTimestamp: number;
  readonly fallbackUserId: string;
  readonly ctx: RenderedMessagesDisplayContext;
}): ChatMessageModel {
  const { restoring, fallbackTimestamp, fallbackUserId, ctx } = input;
  const annotations = restoring.browserAnnotations ?? [];
  const attachments =
    restoring.attachments ??
    (annotations.length === 0
      ? buildAttachmentsFromJSONContent(restoring.content)
      : [
          ...buildAttachmentsFromJSONContent(restoring.content),
          ...annotations,
        ]);
  return renderUnstoredUserRow(
    {
      messageId: restoring.messageId,
      content: restoring.content,
      attachments,
      settings: restoring.settings ?? null,
      timestamp: restoring.timestamp ?? fallbackTimestamp,
      sender: restoring.sender ?? { type: "user", userId: fallbackUserId },
    },
    null,
    ctx,
  );
}

/**
 * Whether the rendered transcript carries a worktree setup card, in any state.
 * While it does, an unstarted opening prompt drops its own "Setting up" status:
 * the card, or the pre-turn "Working…" row once the card is no longer in flight
 * (`setupGating` above), already shows that wait.
 */
export function transcriptShowsSetupCard(
  rows: ReadonlyArray<ChatMessageModel>,
): boolean {
  return rows.some((row) =>
    row.segments.some((segment) => segment.kind === "setup-card"),
  );
}

/**
 * Whether the rendered transcript carries an in-progress assistant row: the
 * trailing pre-turn "Working…" row `renderPendingRunIndicator` adds, or the
 * turn's own row once it has one. While it does, an unstarted opening prompt
 * drops its own "Setting up" status, because that row already shows the wait.
 */
export function transcriptShowsWorkingRow(
  rows: ReadonlyArray<ChatMessageModel>,
): boolean {
  return rows.some((row) => row.role === "assistant" && row.runState !== null);
}

function presentationTurnMeta(
  settings: TurnPresentation["settings"],
  recordedProfile: string | undefined,
  resolveProfileLabel: RenderedMessagesDisplayContext["resolveProfileLabel"],
): PendingTurnMetaInput {
  if (settings === null) return NO_PENDING_TURN_META_INPUT;
  return {
    harnessId: settings.harnessId,
    model: settings.model,
    profileLabel:
      recordedProfile ?? resolveProfileLabel?.(settings.profileId) ?? null,
    reasoningEffort: settings.reasoningEffort,
    serviceTier: settings.serviceTier,
  };
}

/**
 * Project one `SetupCardRow` into a `role: "system"` transcript row carrying the
 * synthetic `setup-card` segment. The row id is keyed on `ownerId` + the
 * window's ordinal (its position in the chronological window list) so it is
 * stable across streamed deltas AND unique even if two lifecycle windows share
 * the same genesis `createdAt` (the genesis alone would collide on the React /
 * virtualizer key). Windows are append-only, so a window's ordinal never shifts.
 * `createdAt` (the window genesis) still drives the stable sort so the card
 * drops at the genesis / re-bind point. Every other `ChatMessage` field is
 * null/empty - the card owns its own rendering.
 */
function buildSetupCardMessage(
  row: SetupCardRow,
  ownerId: string,
  viewTabId: string,
): ChatMessageModel {
  // THROUGH the shared builder, not a matching template literal beside it. The
  // id has to be byte-identical to the one the host published or the card is
  // unplaceable, and a second copy of the format is exactly the drift
  // `row-projection.ts` keeps this builder exported to prevent.
  const id = setupCardRowId(ownerId, row.windowIndex, row.createdAt);
  return {
    id,
    role: "system",
    content: "",
    segments: [
      {
        id: `${id}:card`,
        kind: "setup-card",
        model: row.model,
        viewTabId,
        anchorMessageId: row.triggeringMessageId,
        isGenesisPin: row.isGenesisPin,
      },
    ],
    structuredContent: null,
    attachments: NO_ATTACHMENTS,
    settings: null,
    createdAt: row.createdAt,
    completedAt: null,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    runState: null,
    agentSenderInfo: null,
    agentMessage: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

function buildForkedChatLinkMessages(
  events: ReadonlyArray<OpenChatEvent>,
  viewTabId: string,
): ReadonlyArray<ChatMessageModel> {
  return events.flatMap((event) => {
    // Through the shared predicate, not beside it: this decides whether the
    // event OCCUPIES AN ORDINAL, and the host numbers rows from the same
    // function. A second copy that agreed by inspection is what put an
    // empty-string guard on one side only.
    const source = forkedChatLinkRowSource(event);
    if (source === null) return [];
    const { sourceChatId, sourceHostId } = source;
    const sourceChatTitle = source.sourceChatTitle ?? "Untitled agent";
    const id = forkedChatLinkRowId(event.eventId);
    return [
      {
        id,
        role: "system",
        content: "",
        segments: [
          {
            id: `${id}:link`,
            kind: "forked-chat-link",
            viewTabId,
            sourceChatId,
            sourceChatTitle,
            sourceHostId,
          },
        ],
        structuredContent: null,
        attachments: NO_ATTACHMENTS,
        settings: null,
        createdAt: event.timestamp,
        completedAt: null,
        stopped: null,
        persistentMessageId: null,
        senderLabel: null,
        assistantMeta: null,
        statusLabel: null,
        runState: null,
        agentSenderInfo: null,
        agentMessage: null,
        sessionAnchor: null,
        steerBadge: null,
      },
    ];
  });
}

/**
 * Pin the imported-chat provenance markers above everything else.
 *
 * Two reasons they cannot sort by `createdAt` like ordinary rows. Their
 * timestamp is the IMPORT time, which is later than every message they
 * introduce, so a chronological sort files them at the very bottom - under the
 * transcript they are meant to introduce. And what they say ("Imported from
 * Claude Code") is about the whole chat's origin, which is why they sit above
 * even a pinned genesis setup card: the workspace that card describes was
 * bound to this chat after the transcript already existed elsewhere.
 */
function pinImportedChatMarkers(
  markers: ReadonlyArray<ChatMessageModel>,
  rows: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<ChatMessageModel> {
  return markers.length === 0 ? rows : [...markers, ...rows];
}

/**
 * Project a `chat.imported` event into the transcript's provenance row.
 *
 * Filtered and identified THROUGH the projection's own helpers: the host
 * numbers this row's ordinal from `importedChatMarkerRowSource`, and a row that
 * existed here but not there is exactly what the windowed transcript used to
 * lose - an event no row needs is never served on reopen.
 */
function buildImportedChatMarkerMessages(
  events: ReadonlyArray<OpenChatEvent>,
): ReadonlyArray<ChatMessageModel> {
  return events.flatMap((event) => {
    const source = importedChatMarkerRowSource(event);
    if (source === null) return [];
    const id = importedChatMarkerRowId(event.eventId);
    return [
      {
        id,
        role: "system",
        content: "",
        segments: [
          {
            id: `${id}:marker`,
            kind: "imported-chat-marker",
            sourceProvider: source.sourceProvider,
            importedAt: source.importedAt,
            sourceCwd: source.sourceCwd,
          },
        ],
        structuredContent: null,
        attachments: NO_ATTACHMENTS,
        settings: null,
        createdAt: event.timestamp,
        completedAt: null,
        stopped: null,
        persistentMessageId: null,
        senderLabel: null,
        assistantMeta: null,
        statusLabel: null,
        runState: null,
        agentSenderInfo: null,
        agentMessage: null,
        sessionAnchor: null,
        steerBadge: null,
      },
    ];
  });
}

/**
 * Some failures happen before a queued message is accepted, so no message row
 * can own the error. The durable `send.failed` event is still part of chat
 * history; project only explicitly marked occurrences into an assistant error
 * row so notification activation has an exact, stable transcript destination.
 */
function buildNotificationAnchorMessages(
  events: ReadonlyArray<OpenChatEvent>,
): ReadonlyArray<ChatMessageModel> {
  return events.flatMap((event) => {
    // Shared with the host's ordinal numbering - see the forked-link builder.
    const anchor = notificationAnchorRowSource(event);
    if (anchor === null) return [];
    const id = chatTranscriptEventRowId(event.eventId);
    return [
      {
        id,
        role: "assistant",
        content: anchor.message,
        segments: [
          {
            id: `${id}:error`,
            kind: "error",
            message: anchor.message,
            recoverable: false,
            code: anchor.code,
            // A session-anchor row is synthesized here from an EVENT, not
            // projected from an error block, so there is no typed failure to
            // carry - and inventing one would put fallback affordances on a
            // row no turn produced.
            failure: null,
            hostTimestamp: event.timestamp,
          },
        ],
        structuredContent: null,
        attachments: NO_ATTACHMENTS,
        settings: null,
        createdAt: event.timestamp,
        completedAt: null,
        stopped: null,
        persistentMessageId: null,
        senderLabel: null,
        assistantMeta: null,
        statusLabel: null,
        runState: null,
        agentSenderInfo: null,
        agentMessage: null,
        sessionAnchor: null,
        steerBadge: null,
      },
    ];
  });
}

/**
 * Project an auto-mode refusal that nobody was there to be asked about.
 *
 * Hosts used to refuse, rather than park, a judge-escalated approval in a chat
 * running for another agent: the model read a tool error and the human read
 * nothing, so a person opening that chat later could not tell "refused without
 * asking anyone" from "a judge refused". This row is the only reader those
 * journaled denials have. Hosts now park the approval and write none.
 *
 * Filtered and identified THROUGH the projection's own helper, like the fork
 * link and the provenance marker above it - the host numbers this row's
 * ordinal from `autoJudgeUnattendedDenialRowSource`, and a row that existed
 * here but not there is exactly what a windowed transcript loses.
 */
function buildAutoJudgeUnattendedDenialMessages(
  events: ReadonlyArray<OpenChatEvent>,
): ReadonlyArray<ChatMessageModel> {
  return events.flatMap((event) => {
    const denial = autoJudgeUnattendedDenialRowSource(event);
    if (denial === null) return [];
    const id = autoJudgeUnattendedDenialRowId(event.eventId);
    return [
      {
        id,
        role: "system",
        content: "",
        segments: [
          {
            id: `${id}:denial`,
            kind: "auto-judge-unattended-denial",
            rule: denial.rule,
            reason: denial.reason,
          },
        ],
        structuredContent: null,
        attachments: NO_ATTACHMENTS,
        settings: null,
        createdAt: event.timestamp,
        completedAt: null,
        stopped: null,
        persistentMessageId: null,
        senderLabel: null,
        assistantMeta: null,
        statusLabel: null,
        runState: null,
        agentSenderInfo: null,
        agentMessage: null,
        sessionAnchor: null,
        steerBadge: null,
      },
    ];
  });
}

/**
 * Project a LEGACY auto-mode judge notice row.
 *
 * Hosts used to journal a `permission.blocked` event carrying a notice (the
 * judge could not run, a policy file was not wholly applied, Automatic moved
 * the judge's billing to the conversation's provider). They no longer write
 * one, but rows already on disk keep their ordinal: the host still numbers
 * them from `autoJudgeNoticeRowSource`, so this list enumerates them too -
 * the row-projection equivalence suite holds it to the host's list, row for
 * row. Filtered and identified THROUGH the projection's own helper, like the
 * refusal row above.
 *
 * Nothing draws the row. The chat tile withholds it before the list is built
 * (`withholdUnpaintedRows` in `chat-special-segment.ts`), and
 * `transcriptListRows` then omits its ordinal the way it omits a row the
 * pinned-todo pass withholds.
 */
function buildAutoJudgeNoticeMessages(
  events: ReadonlyArray<OpenChatEvent>,
): ReadonlyArray<ChatMessageModel> {
  return events.flatMap((event) => {
    const notice = autoJudgeNoticeRowSource(event);
    if (notice === null) return [];
    const id = autoJudgeNoticeRowId(event.eventId);
    return [
      {
        id,
        role: "system",
        content: "",
        segments: [
          {
            id: `${id}:notice`,
            kind: "auto-judge-notice",
            marker: notice.marker,
            message: notice.message,
          },
        ],
        structuredContent: null,
        attachments: NO_ATTACHMENTS,
        settings: null,
        createdAt: event.timestamp,
        completedAt: null,
        stopped: null,
        persistentMessageId: null,
        senderLabel: null,
        assistantMeta: null,
        statusLabel: null,
        runState: null,
        agentSenderInfo: null,
        agentMessage: null,
        sessionAnchor: null,
        steerBadge: null,
      },
    ];
  });
}

/**
 * Build the run-metadata for the pre-turn pending indicator from the active
 * turn's primitive fields, mirroring what `renderAssistantTurnSlice` derives
 * for the live/persisted row so the provider icon + hover tooltip are present
 * during setup too. The pending send supplies these values before activation.
 */
function pendingTurnMeta(
  turn: PendingTurnMetaInput,
  ctx: RenderedMessagesDisplayContext,
): AssistantTurnMeta | null {
  if (turn.harnessId === null) return null;
  const sender: OpenAgentSender = {
    type: "agent",
    harnessId: turn.harnessId,
    agentId: turn.model ?? turn.harnessId,
    displayName: turn.model,
    reply: { expectsReply: false },
    inReplyTo: null,
  };
  const display = ctx.resolveAgentSenderDisplay(sender);
  return {
    provider: turn.harnessId,
    providerLabel: display.providerLabel,
    profileLabel: turn.profileLabel,
    modelLabel: display.modelLabel,
    reasoningEffort: turn.reasoningEffort,
    reasoningEffortLabel: ctx.resolveAgentReasoningLabel(
      sender,
      turn.reasoningEffort,
    ),
    serviceTier: turn.serviceTier,
    serviceTierLabel: ctx.resolveAgentServiceTierLabel(
      sender,
      turn.serviceTier,
    ),
    // Every field above is settings-derived - what the user PICKED - which is
    // all that exists pre-turn. The credential a spawn actually used is not
    // knowable yet (this indicator renders during setup, before the provider
    // has been spawned), and unlike the others it is a claim about what
    // happened rather than what was requested. So it stays null here and
    // arrives with the turn's own record, which is the only thing that ever
    // knows it. Nothing is lost: the annotation belongs to the turn-end footer.
    envCredentialVar: null,
    // Cost is unknown until the turn completes; the pending/live footer omits it.
    costUsd: null,
    costEstimated: false,
  };
}

interface AssistantTurnAccumulator {
  messageId: string;
  /**
   * Every contributing record's id once a second record folds in, `null`
   * while the turn has one: the common turn allocates nothing for it. See
   * `ChatMessage.turnMessageIds`.
   */
  turnMessageIds: string[] | null;
  /**
   * Which record holds each of the turn's sends to the person, once a second
   * record folds in; `null` while the turn has one. See
   * `ChatMessage.sendRecordIds`.
   */
  sendRecordIds: Map<string, string> | null;
  imageRecordIds?: Map<readonly ImageGenerationResult[], string>;
  /**
   * How many of `blocks` are already mapped in `sendRecordIds`: each merge
   * maps only the blocks the previous record brought, so a turn of many
   * records indexes each block once.
   */
  sendRecordIndexedBlocks: number;
  /**
   * The record's OWN `turnId`, not this turn's accumulator key.
   *
   * The two differ, and the difference is load-bearing: `assistantTurnKey`
   * falls back to `ts:<timestamp>` for a record persisted before `turnId`
   * existed, so the key is always a string while the turn identity may be
   * absent. Anything matching against a host-supplied turn id - the error
   * card's manual-rung affordances, whose whole correctness rests on naming
   * the right attempt - has to compare against this, and a legacy row must
   * fail that comparison rather than match a synthetic key.
   *
   * Records of one turn agree by construction (the key is derived from this
   * field), so there is no first-wins/last-wins question the way there is for
   * the run metadata above.
   */
  turnId: string | null;
  sender: OpenAgentSender;
  /**
   * Earliest wall-clock the host attributed to this turn. Sourced from
   * `message.startedAt` (schema field, never rewritten); when multiple
   * `AssistantMessage` records share one `turnId`, we take the min so the
   * turn start anchors at the FIRST record, not the most recently coalesced.
   * Null if every contributing record predates the `startedAt` schema field.
   */
  startedAt: number | null;
  /**
   * Latest wall-clock attributed to this turn. Host rewrites per delta on
   * the active record, and may also bump across multiple records sharing a
   * `turnId`; we take the max so `completedAt` reflects the actual turn end,
   * not just the first record's last delta.
   */
  timestamp: number;
  blocks: OpenContentBlock[];
  /**
   * False while `blocks` still ALIASES a contributing record's own array.
   * Every mutation goes through `ownedTurnBlocks` first, so the common
   * single-record turn never pays an array copy on a render pass - which it
   * used to, once per turn, making each pass O(blocks in the transcript).
   */
  blocksOwned: boolean;
  /**
   * One signature fragment per contributing record (plus one for appended
   * live blocks). Each fragment is derived per record and memoized on that
   * record's object identity, so a settled turn costs nothing to re-sign and
   * the pass is O(records in the turn) rather than O(blocks in the turn).
   */
  signatureParts: string[];
  /** Profile label captured on the user message that initiated this turn. */
  profileLabel: string | null;
  /**
   * Per-turn run metadata mirrored from the contributing `AssistantMessage`
   * records (identical across records of one turn). Drives the elapsed
   * footer's info tooltip. `null` for turns persisted before these fields
   * existed.
   */
  reasoningEffort: string | null;
  serviceTier: string | null;
  /**
   * Env variable whose credential authenticated the turn, recorded by the host
   * at spawn time; `null` when the profile sign-in was used. See
   * `AssistantTurnMeta.envCredentialVar`.
   */
  envCredentialVar: string | null;
  /** Cumulative turn cost (USD) from the contributing record's final usage. */
  costUsd: number | null;
  costEstimated: boolean;
  /** The bot announcement a channel's bot row is; `null` on every other turn. */
  announcement: BotAnnouncement | null;
  /** The choices a bot reply offers; `null` on every other turn. */
  options: ReadonlyArray<string> | null;
  /** The questions a bot's row asks and their settlements; `null` on every other turn. */
  question: BotQuestion | null;
  /** What in a task a bot's post points at, with its resolution; `null` on every other turn. */
  surface: BotSurfaceReference | null;
  feedbackDraft: BotFeedbackDraftProjection | null;
  /** The member's post a bot's direct reply answers; `null` on every other turn. */
  repliesTo: string | null;
  blockOwners: Map<OpenContentBlock, string> | null;
  imageResolutions: Map<
    string,
    ReadonlyArray<AssistantMarkdownImageResolution>
  >;
  imageCardsByHash: Map<string, ImageCards>;
}

interface ImageCards {
  readonly first: string;
  readonly byOwner: Map<string, string>;
}

interface PersistedMessagesRenderInput {
  readonly records: boolean;
  readonly continuation?: {
    readonly running: string | null;
    readonly activeTurnUserMessageId: string | null;
    readonly activating: boolean;
    readonly skeleton: RenderedMessagesInput["skeleton"];
    readonly latestForkable: RenderedMessagesInput["latestForkable"];
    readonly detailedSkeleton: RenderedMessagesInput["skeleton"];
  };
  /** Records whose rows this call emits (one head/tail partition). */
  readonly messages: ReadonlyArray<OpenMessage>;
  /**
   * Snapshot-wide user lookup (steered user records render inside assistant
   * turns that may live in the other partition).
   */
  readonly userMessagesById: ReadonlyMap<string, OpenUserMessage>;
  /** Immutable profile-label snapshots keyed by assistant turn identity. */
  readonly profileLabelsByTurnKey: ReadonlyMap<string, string>;
  /**
   * The host's per-row projection context, re-keyed by turn - see
   * `RenderedMessagesInput.rowContext`. Empty on the legacy line.
   */
  readonly contextByTurnKey: ReadonlyMap<string, TranscriptRowContext>;
  readonly liveAssistant: LiveAssistantMessage | null;
  /**
   * Steered user ids nested inside turns OUTSIDE this partition; their user
   * rows must be skipped here exactly as if the nesting turn were local.
   */
  readonly externallyNestedSteeredMessageIds: ReadonlySet<string>;
  readonly checkpointViews: ReadonlyMap<string, CheckpointManifestView>;
  readonly activeTurnId: string | null;
  readonly activeRunState: ChatMessageRunState | null;
  readonly turnPauseAccounting: ReadonlyMap<string, TurnPauseAccounting>;
  readonly steeredMessageIds: ReadonlySet<string>;
  /** `turn.stopped` event info by `turnId`. See `turnStoppedInfoByTurnKey`. */
  readonly turnStoppedByTurnKey: ReadonlyMap<string, TurnStoppedEventInfo>;
  /** Provider-turn lifecycle evidence and timing by `turnId`. */
  readonly turnLifecycleTimingByTurnKey: ReadonlyMap<
    string,
    TurnLifecycleTiming
  >;
  /**
   * Turn keys to retain in the per-context assistant-turn cache; entries for
   * any other turn are evicted after the walk. Non-null only on the
   * settled-head walk (once per snapshot) - the per-delta tail walk passes
   * `null` so streaming never pays or races the sweep.
   */
  readonly sweepRetainedTurnKeys: ReadonlySet<string> | null;
  readonly ctx: RenderedMessagesDisplayContext;
  readonly epicId: string;
  readonly chatId: string;
}

interface RenderLiveAssistantInput {
  readonly connectorCards: readonly MessageSegment[];
  readonly first: string | null;
  readonly liveAssistant: LiveAssistantMessage | null;
  /** Snapshot-wide user lookup for steer rows nested in the live turn. */
  readonly userMessagesById: ReadonlyMap<string, OpenUserMessage>;
  /** Immutable profile-label snapshots keyed by assistant turn identity. */
  readonly profileLabelsByTurnKey: ReadonlyMap<string, string>;
  // Whether a persisted assistant message already shares the live turnId; the
  // hook derives this once from the head/tail partition and threads it in so
  // we don't re-scan the snapshot for the same predicate every streamed frame.
  readonly mergesIntoPersisted: boolean;
  readonly checkpointViews: ReadonlyMap<string, CheckpointManifestView>;
  readonly activeRunState: ChatMessageRunState | null;
  readonly turnPauseAccounting: ReadonlyMap<string, TurnPauseAccounting>;
  readonly ctx: RenderedMessagesDisplayContext;
  readonly epicId: string;
  readonly chatId: string;
}

interface TurnPosition {
  readonly indices: number[];
  readonly start: number;
  readonly count: number;
  readonly lastUserTimestamp: number | null;
  readonly isLastTurn: boolean;
}

function renderDraft(
  input: PersistedMessagesRenderInput,
  turnKey: string,
  position: TurnPosition,
  draft: TurnDraft,
): readonly ChatMessageModel[] {
  const updated = new Map<string, AssistantTurnAccumulator>();
  for (const index of position.indices) {
    const message = draft.get(index) ?? input.messages[index];
    if (message.role === "assistant")
      addAssistantMessageToAccumulator(updated, message, input, undefined);
  }
  const acc = updated.get(turnKey);
  if (!acc) return [];
  return renderPersistedAssistantMessageTurn({
    input,
    turnKey,
    acc,
    turnCache: assistantTurnCacheForContext(input.ctx),
    isLastTurn: position.isLastTurn,
    lastUserTimestamp: position.lastUserTimestamp,
  });
}

// A turn can emit several rows or none. Apply the latest drafts at their
// original positions, from right to left so earlier offsets stay valid.
function prepareTranscript(
  input: PersistedMessagesRenderInput,
  finished: ReadonlyMap<string, string>,
): (drafts: ReadonlyMap<string, TurnDraft>) => readonly ChatMessageModel[] {
  const { rows, turns } = renderPersistedMessages(input);
  const base = withFinishedTurns(rows, finished);
  const cache = new WeakMap<TurnDraft, readonly ChatMessageModel[]>();
  return (drafts) => {
    if (!drafts.size) return base;
    const patches = [];
    for (const [key, draft] of drafts) {
      const position = turns.get(key);
      if (!position) continue;
      let replacement = cache.get(draft);
      if (!replacement) {
        replacement = withFinishedTurns(
          renderDraft(input, key, position, draft),
          finished,
        );
        cache.set(draft, replacement);
      }
      patches.push({ position, replacement });
    }
    const out = base.slice();
    patches.sort((a, b) => b.position.indices[0] - a.position.indices[0]);
    for (const { position, replacement } of patches)
      out.splice(position.start, position.count, ...replacement);
    return out;
  };
}

function renderPersistedMessages(input: PersistedMessagesRenderInput): {
  rows: readonly ChatMessageModel[];
  turns: ReadonlyMap<string, TurnPosition>;
} {
  const userCache = userCacheForContext(input.ctx);
  const turnCache = assistantTurnCacheForContext(input.ctx);
  const turnAccumulator = new Map<string, AssistantTurnAccumulator>();
  const positions = liveBlockPositions(input.liveAssistant);
  for (const message of input.messages) {
    if (message.role !== "assistant") continue;
    addAssistantMessageToAccumulator(
      turnAccumulator,
      message,
      input,
      positions && input.liveAssistant?.turnId === assistantTurnKey(message)
        ? positions
        : undefined,
    );
  }
  appendLiveAssistantBlocks(turnAccumulator, input.liveAssistant, positions);
  const userMessagesById = input.userMessagesById;
  const nestedSteeredMessageIds = new Set([
    ...nestedSteeredMessageIdsFromTurns(turnAccumulator, userMessagesById),
    ...input.externallyNestedSteeredMessageIds,
  ]);

  const turns = new Map<string, TurnPosition>();
  const out: ChatMessageModel[] = [];
  // Prefer `assistantMessage.startedAt` (schema field, set at turn-start and
  // never overwritten). Legacy records persisted before that field exists come
  // through as null; for those we fall back to the most recent user-send
  // timestamp (set once at submit, also never rewritten) so the elapsed footer
  // has a meaningful anchor instead of collapsing onto the (per-delta
  // rewritten) `acc.timestamp`. `acc.timestamp` is the last-resort floor.
  let lastUserTimestamp: number | null = null;
  for (const [index, message] of input.messages.entries()) {
    if (message.role === "user") {
      if (nestedSteeredMessageIds.has(message.messageId)) {
        // A steered user message is a mid-turn interjection rendered INSIDE its
        // assistant turn, not the user-send that triggers a following turn.
        // Updating the fallback anchor here would mis-anchor a later turn's
        // startedAt on the steer instant, so skip it entirely.
        continue;
      }
      lastUserTimestamp = message.timestamp;
      out.push(renderPersistedUserMessage(message, input, userCache));
      continue;
    }
    const turnKey = assistantTurnKey(message);
    const earlier = turns.get(turnKey);
    if (earlier) {
      earlier.indices.push(index);
      continue;
    }
    const acc = turnAccumulator.get(turnKey);
    if (!acc) continue;
    const isLastTurn = turns.size + 1 === turnAccumulator.size;
    const models = renderPersistedAssistantMessageTurn({
      input,
      turnKey,
      acc,
      isLastTurn,
      turnCache,
      lastUserTimestamp,
    });
    turns.set(turnKey, {
      indices: [index],
      start: out.length,
      count: models.length,
      isLastTurn,
      lastUserTimestamp,
    });
    out.push(...models);
  }
  if (input.sweepRetainedTurnKeys !== null) {
    sweepAssistantTurnCache(input.ctx, input.sweepRetainedTurnKeys);
  }
  return { rows: out, turns };
}

/**
 * Evict cached turn models whose turns left the transcript (branch edits,
 * deleted messages). Runs once per snapshot, at the end of the settled-head
 * walk (the only caller passing non-null retain keys); without it the
 * per-context cache retains one rendered model array for every turn ever
 * seen, for the tile's whole lifetime.
 */
function sweepAssistantTurnCache(
  ctx: RenderedMessagesDisplayContext,
  retainTurnKeys: ReadonlySet<string>,
): void {
  const turnCache = assistantTurnCacheForContext(ctx);
  for (const key of turnCache.keys()) {
    if (!retainTurnKeys.has(key)) turnCache.delete(key);
  }
}

/**
 * Stable content key for the steered user ids nested inside the active turn
 * (its records, if any are held yet, plus the live blocks). Those user rows
 * render inside the turn's own rows, so the settled walk must skip them exactly
 * as if the nesting turn were local. String-keyed so a plain text delta leaves the
 * derived set referentially stable; only a newly landed steer (a rare,
 * discrete event) invalidates the settled head.
 */
function activeTurnSteeredIdsContentKey(
  activeTurnRecords: ReadonlyArray<OpenMessage>,
  liveAssistant: LiveAssistantMessage | null,
): string {
  const ids = [
    ...activeTurnRecords.flatMap((message) =>
      message.role === "assistant" ? message.blocks : [],
    ),
    ...(liveAssistant === null ? [] : liveAssistant.blocks),
  ]
    .filter(
      (block): block is Extract<OpenContentBlock, { type: "steer" }> =>
        block.type === "steer",
    )
    .map((block) => block.messageId);
  return [...new Set(ids)].sort().join("\n");
}

function indexUserMessages(
  messages: ReadonlyArray<OpenMessage>,
  activeTurnId: string | null,
  starterId: string | null,
  startedAt: number | undefined,
) {
  const userMessagesById = new Map<string, OpenUserMessage>();
  let inTurn = false;
  let joined = false;
  let laterArrival = false;
  for (const message of messages) {
    if (message.role !== "user") {
      if (activeTurnId !== null && message.turnId === activeTurnId)
        inTurn = true;
      continue;
    }
    userMessagesById.set(message.messageId, message);
    // The starter and an incoming steer can have the very same timestamp.
    // The transcript orders them even before the steer block is available.
    if (message.messageId === starterId) inTurn = true;
    else if (
      message.message.kind === "external" &&
      message.providerHistory !== "excluded"
    ) {
      if (inTurn) joined = true;
      else if (startedAt !== undefined && message.timestamp > startedAt)
        laterArrival = true;
    }
  }
  // A live approval can have neither a starter nor a persisted assistant row.
  // Only then can a strictly later acceptance stand in for transcript order.
  const joining = inTurn ? joined : laterArrival;
  return { userMessagesById, joiningTurnId: joining ? activeTurnId : null };
}

/**
 * Which user rows render the completed-steer badge.
 *
 * The local fold over whatever events this client holds, WIDENED by the rows
 * the host marked. Both halves are load-bearing and neither subsumes the other:
 *
 * - The local fold is the only answer for the live tail, whose `queue.*` events
 *   arrive as deltas rather than through a range.
 * - The carried flag is the only answer for cold history. `rowRecordIds` serves
 *   a user row its message and no events at all, so this fold sees nothing to
 *   badge it with - the badge was present all session and vanished the moment
 *   the row was evicted and re-hydrated.
 *
 * A union rather than a preference, and the asymmetry is deliberate: the host
 * speaks only when the answer is TRUE (see `completedSteer` on the schema), so
 * there is no "host says no" to honour - absence is the projection declining to
 * speak, and this fold is the fallback the schema's contract asks for.
 *
 * The one case the union gets arguably wrong is a `queue.fallback` RETRACTING a
 * badge for a row whose carried context predates the retraction: the local fold
 * drops it, the stale flag re-adds it. That is bounded rather than permanent -
 * a retraction lands on a row in the live tail, which is re-published with fresh
 * context on the next snapshot - and it is the same context-staleness every
 * field on this channel has, since `TranscriptRowContext` rides the RANGE and a
 * context-only change moves no skeleton field. The alternative is dropping the
 * badge from all cold history, which is the bug.
 */
function completedSteerMessageIds(
  events: ReadonlyArray<OpenChatEvent>,
  rowContext: Readonly<Record<string, TranscriptRowContext>>,
): ReadonlySet<string> {
  const folded = steeredMessageIdsFromEvents(events);
  const carried = Object.keys(rowContext).filter(
    (rowId) => rowContext[rowId].completedSteer === true,
  );
  if (carried.length === 0) return folded;
  // A user row's id IS its message id, which is what makes this lookup direct
  // rather than a parse - `completedSteer` is only ever set on a user row.
  const widened = new Set(folded);
  for (const rowId of carried) widened.add(rowId);
  return widened;
}

/*
 * Steered-user suppression decides whether a persisted user record occupies a
 * top-level row, so it decides an ordinal. Shared with the host - see
 * `row-projection.ts`.
 */
function nestedSteeredMessageIdsFromTurns(
  turnAccumulator: ReadonlyMap<string, AssistantTurnAccumulator>,
  usersById: ReadonlyMap<string, OpenUserMessage>,
): ReadonlySet<string> {
  return nestedSteeredMessageIds(turnAccumulator.values(), usersById);
}

function renderPersistedUserMessage(
  message: OpenUserMessage,
  input: PersistedMessagesRenderInput,
  userCache: WeakMap<OpenMessage, CachedUserRow>,
): ChatMessageModel {
  const steerBadge = input.steeredMessageIds.has(message.messageId)
    ? completedSteerBadge(null)
    : null;
  if (steerBadge !== null) {
    return renderUserMessage(message, input.ctx, steerBadge);
  }
  const cached = userCache.get(message);
  if (cached) {
    if (cached.context === input.ctx) return cached.model;
    const sender = userRowSenderFields(message, input.ctx);
    const { model } = cached;
    if (
      sender.senderLabel === model.senderLabel &&
      sender.senderAvatarUrl === model.senderAvatarUrl &&
      sender.senderUserId === model.senderUserId
    ) {
      userCache.set(message, { context: input.ctx, model });
      return model;
    }
  }
  const model = renderUserMessage(message, input.ctx, null);
  userCache.set(message, { context: input.ctx, model });
  return model;
}

interface PersistedAssistantTurnRenderInput {
  readonly input: PersistedMessagesRenderInput;
  readonly turnKey: string;
  readonly acc: AssistantTurnAccumulator;
  readonly isLastTurn: boolean;
  readonly turnCache: Map<string, AssistantTurnCacheEntry>;
  readonly lastUserTimestamp: number | null;
}

function hasOnlyAutonomousResumeAssistantBlocks(
  blocks: ReadonlyArray<OpenContentBlock>,
): boolean {
  let foundAutonomousResume = false;
  for (const block of blocks) {
    if (block.type === "steer") continue;
    if (block.type !== "autonomous_resume") return false;
    foundAutonomousResume = true;
  }
  return foundAutonomousResume;
}

/**
 * Whether the turn began as an autonomous resume: its first non-steer block
 * is the resume divider. Unlike `hasOnlyAutonomousResumeAssistantBlocks` this
 * stays true after the resumed provider turn produces response blocks, so an
 * adopted resume keeps measuring from its provider start instead of jumping
 * back to the pre-resume persisted timestamp once output arrives.
 */
function turnInitiatedByAutonomousResume(
  blocks: ReadonlyArray<OpenContentBlock>,
): boolean {
  return autonomousResumeNotifiedAt(blocks) !== null;
}

/**
 * Timestamp of the resume divider (the first non-steer block, when it is an
 * `autonomous_resume`), or `null` for a turn not initiated by one. An explicit
 * in-turn delivery never establishes a new lifecycle window, even if the
 * provider had not produced any other block when it arrived.
 */
function autonomousResumeNotifiedAt(
  blocks: ReadonlyArray<OpenContentBlock>,
): number | null {
  for (const block of blocks) {
    if (block.type === "steer") continue;
    return block.type === "autonomous_resume" &&
      block.deliveryPlacement !== "in_turn"
      ? block.timestamp
      : null;
  }
  return null;
}

/**
 * The lifecycle window as evidence for the row's resume state. A reused
 * `turnId` can carry a completed attempt from BEFORE the resume divider was
 * persisted (an interrupted pre-steer run whose notification landed later);
 * that window predates the thing it would prove, so it can neither adopt the
 * notification nor lend it timing — discard it. A same-timestamp start stays:
 * the host stamps the divider before launching the adopting provider turn.
 * Non-resume turns and windows without a start pass through unchanged (a
 * bare terminal event is already rejected by `hasCompletedProviderTurn`).
 */
function lifecycleWindowSinceResume(
  timing: TurnLifecycleTiming | null,
  blocks: ReadonlyArray<OpenContentBlock>,
): TurnLifecycleTiming | null {
  if (timing === null || timing.startedAt === null) return timing;
  const notifiedAt = autonomousResumeNotifiedAt(blocks);
  if (notifiedAt === null || timing.startedAt >= notifiedAt) return timing;
  return null;
}

function isNotificationOnlyAutonomousResume(
  turnComplete: boolean,
  hasCompletedLifecycle: boolean,
  blocks: ReadonlyArray<OpenContentBlock>,
): boolean {
  return (
    turnComplete &&
    !hasCompletedLifecycle &&
    hasOnlyAutonomousResumeAssistantBlocks(blocks)
  );
}

interface AssistantTurnTimingInput {
  readonly lifecycle: TurnLifecycleTiming | null;
  readonly blocks: ReadonlyArray<OpenContentBlock>;
  readonly persistedStartedAt: number | null;
  /**
   * The projection's own anchor for a turn persisted before `startedAt`
   * existed, when it carried one - see `TranscriptRowContext`.
   *
   * Ahead of {@link AssistantTurnTimingInput.lastUserTimestamp} because that is
   * the re-derivation this replaces: the walk's running user stamp is `null` in
   * a span that does not reach the preceding user row, and the anchor then
   * collapses onto the assistant record's COMPLETION stamp, shrinking the
   * displayed elapsed time - often to zero. Behind `persistedStartedAt` only
   * for symmetry: the host carries this exclusively when `startedAt` is absent,
   * so the two are never both present.
   */
  readonly legacyRowAnchorAt: number | null;
  readonly lastUserTimestamp: number | null;
  readonly persistedCompletedAt: number;
  readonly stoppedAt: number | null;
}

interface AssistantTurnTiming {
  readonly rowAnchorAt: number;
  readonly elapsedStartedAt: number;
  readonly completedAt: number;
  readonly cacheToken: string;
  /**
   * Start of the lifecycle window the row displays, when timing selected one;
   * `null` on the persisted-timing path. Pause accounting is clipped to this
   * so an earlier attempt's user-wait never subtracts from the resumed
   * attempt's duration.
   */
  readonly lifecycleWindowStartedAt: number | null;
}

function assistantTurnTiming(
  input: AssistantTurnTimingInput,
): AssistantTurnTiming {
  const fallbackStartedAt =
    input.persistedStartedAt ??
    input.legacyRowAnchorAt ??
    input.lastUserTimestamp ??
    input.persistedCompletedAt;
  const fallbackCompletedAt = input.stoppedAt ?? input.persistedCompletedAt;
  if (
    input.lifecycle === null ||
    !turnInitiatedByAutonomousResume(input.blocks) ||
    input.lifecycle.startedAt === null
  ) {
    return {
      rowAnchorAt: fallbackStartedAt,
      elapsedStartedAt: fallbackStartedAt,
      completedAt: fallbackCompletedAt,
      cacheToken: "lifecycle:none",
      lifecycleWindowStartedAt: null,
    };
  }
  const elapsedStartedAt = input.lifecycle.startedAt;
  const terminalAt = input.stoppedAt ?? input.lifecycle.endedAt;
  // A start without terminal proof adopts the live timer only: completion
  // stays anchored to persisted state, and the classification keeps such a
  // row footerless until the matching terminal event lands.
  if (terminalAt === null) {
    return {
      rowAnchorAt: fallbackStartedAt,
      elapsedStartedAt,
      completedAt: fallbackCompletedAt,
      cacheToken: `lifecycle:${elapsedStartedAt}:pending`,
      lifecycleWindowStartedAt: elapsedStartedAt,
    };
  }
  return {
    rowAnchorAt: fallbackStartedAt,
    elapsedStartedAt,
    completedAt: Math.max(elapsedStartedAt, terminalAt),
    cacheToken: `lifecycle:${elapsedStartedAt}:${terminalAt}`,
    lifecycleWindowStartedAt: elapsedStartedAt,
  };
}

function assistantCompletionCacheToken(
  turnComplete: boolean,
  notificationOnlyAutonomousResume: boolean,
  timestamp: number,
): string {
  if (!turnComplete) return "live";
  const state = notificationOnlyAutonomousResume ? "notification" : "done";
  return `${state}:${timestamp}`;
}

/**
 * The projection's own anchor for this turn, or `null` when it carried none.
 */
function legacyRowAnchorFor(
  contextByTurnKey: ReadonlyMap<string, TranscriptRowContext>,
  turnKey: string,
): number | null {
  return contextByTurnKey.get(turnKey)?.legacyRowAnchorAt ?? null;
}

// The host stores this exact promise on both clean shutdown and crash
// recovery. Other endings can ask the person to send a message instead.
function promisesContinuation(
  block: OpenContentBlock,
): block is Extract<OpenContentBlock, { type: "error" }> {
  return (
    block.type === "error" &&
    block.failure === null &&
    sessionContinuation(block.code, block.message) === "pending"
  );
}

export function lastTurnPromisesContinuation(
  messages: readonly OpenMessage[],
): boolean {
  let last: string | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== "assistant") continue;
    const key = assistantTurnKey(message);
    if (last !== undefined && last !== key) break;
    if (message.blocks.some(promisesContinuation)) return true;
    last = key;
  }
  return false;
}

function hasContinued(args: PersistedAssistantTurnRenderInput): boolean {
  const { acc, turnKey } = args;
  const evidence = args.input.continuation;
  if (!evidence || !acc.blocks.some(promisesContinuation)) return false;
  // Each turn enters the accumulator once, in transcript order. A person's
  // next message alone does not mean work has started.
  if (!args.isLastTurn) return true;
  const { running, skeleton } = evidence;
  if (running !== null && running !== turnKey) return true;
  // A turn can start and end without leaving an assistant record.
  for (const [key, timing] of args.input.turnLifecycleTimingByTurnKey) {
    if (
      key !== turnKey &&
      timing.startedAt !== null &&
      timing.startedAt > acc.timestamp
    )
      return true;
  }
  // A cut with this error is itself a fork boundary. Focused receives
  // the full chat's latest boundary even when it hides that turn. Ignore
  // a boundary still naming an earlier loaded record after a live update.
  const latest = evidence.latestForkable ?? null;
  if (
    latest !== null &&
    running === null &&
    !args.input.messages.some((record) => record.messageId === latest)
  )
    return true;
  return (
    laterTurnInIndex(skeleton, turnKey) ||
    laterTurnInIndex(evidence.detailedSkeleton, turnKey)
  );
}

function laterTurnInIndex(
  skeleton: RenderedMessagesInput["skeleton"],
  turnKey: string,
): boolean {
  // A cold window can have the cut turn but only the later turn's row id.
  if (!skeleton?.length) return false;
  const index = skeleton.findLastIndex(
    (row) => row && assistantRowTurnKey(row.rowId) === turnKey,
  );
  return (
    index >= 0 &&
    skeleton.findLastIndex(
      (row) => row && assistantRowTurnKey(row.rowId) !== null,
    ) > index
  );
}

function displayTurnEnding(
  acc: AssistantTurnAccumulator,
  continued: boolean,
): AssistantTurnAccumulator {
  if (!continued) return acc;
  return {
    ...acc,
    blocks: acc.blocks.map((block) =>
      promisesContinuation(block)
        ? { ...block, message: CONTINUATION_STARTED }
        : block,
    ),
  };
}

function movedEnding(block: OpenContentBlock): boolean {
  return (
    block.type === "error" &&
    block.failure === null &&
    sessionContinuation(block.code, block.message) === "moved"
  );
}

// Only the host can retire a moved ending. A later turn could be a new
// request, and a Focused copy can omit the original request id entirely.
function hideMoveEnding(
  args: PersistedAssistantTurnRenderInput,
  lifecycle: TurnLifecycleTiming | null,
): boolean {
  if (!args.acc.blocks.some(movedEnding))
    return lifecycle?.continuedMove === true;
  const first = lifecycle?.first ?? null;
  const { continuation, activeRunState } = args.input;
  if (!continuation || activeRunState !== "running") return false;
  // Before the host names the running turn, only the tail is awaiting it.
  if (continuation.activating) return args.isLastTurn;
  return first !== null && continuation.activeTurnUserMessageId === first;
}

function outsideInputSignature(record: OpenUserMessage | undefined): string {
  if (record?.message.kind !== "external") return "";
  return JSON.stringify([
    record.messageId,
    record.providerHistory === "excluded",
    record.message.webhook?.test,
    record.message.note?.kind,
  ]);
}

function turnStarter(
  timing: TurnLifecycleTiming | null,
  users: ReadonlyMap<string, OpenUserMessage>,
) {
  const first = timing?.first ?? null;
  const starter = first === null ? undefined : users.get(first);
  // A missing starter can leave a provisional stop on the cached turn.
  // Loading even a personal prompt must clear that uncertainty.
  return {
    first,
    signature:
      first !== null && starter === undefined
        ? `unloaded:${first}`
        : outsideInputSignature(starter),
  };
}

function renderPersistedAssistantMessageTurn(
  args: PersistedAssistantTurnRenderInput,
): ReadonlyArray<ChatMessageModel> {
  const { input, turnKey, acc, turnCache } = args;
  const continued = hasContinued(args);

  const checkpointView = input.checkpointViews.get(turnKey) ?? null;
  // The "Changes" group is held back until the assistant turn completes, so
  // the cache key must distinguish active (streaming) from complete turns —
  // otherwise a turn that finishes without a block-status flip keeps the
  // group suppressed.
  const turnComplete = input.activeTurnId !== turnKey;
  const runState = turnComplete ? null : input.activeRunState;
  const stopped = input.turnStoppedByTurnKey.get(turnKey) ?? null;
  const lifecycle = input.turnLifecycleTimingByTurnKey.get(turnKey) ?? null;
  const lifecycleTiming = lifecycleWindowSinceResume(lifecycle, acc.blocks);
  const retryTurnEnded = retryTurnHasEnded(stopped, lifecycleTiming);
  const notificationOnlyAutonomousResume = isNotificationOnlyAutonomousResume(
    turnComplete,
    hasCompletedProviderTurn(lifecycleTiming),
    acc.blocks,
  );
  const timing = assistantTurnTiming({
    lifecycle: lifecycleTiming,
    blocks: acc.blocks,
    persistedStartedAt: acc.startedAt,
    legacyRowAnchorAt: legacyRowAnchorFor(input.contextByTurnKey, turnKey),
    lastUserTimestamp: args.lastUserTimestamp,
    persistedCompletedAt: acc.timestamp,
    stoppedAt: stopped?.stoppedAt ?? null,
  });
  const pause = pauseScopedToWindow(
    input.turnPauseAccounting.get(turnKey) ?? NO_TURN_PAUSE,
    timing.lifecycleWindowStartedAt,
  );
  // Signature includes the persisted timing plus the lifecycle timing token,
  // so either a canonicalized snapshot timestamp or a later terminal event
  // invalidates the cached model. Without both, a stale `completedAt`/elapsed
  // would be served for the lifetime of the ctx.
  const completionToken = assistantCompletionCacheToken(
    turnComplete,
    notificationOnlyAutonomousResume,
    acc.timestamp,
  );
  const { first, signature } = turnStarter(lifecycle, input.userMessagesById);
  const hideMovedEnding = hideMoveEnding(args, lifecycle);
  const connectorCards = cardsFor(lifecycle);
  const cacheKey = [
    acc.messageId,
    turnBlocksSignature(acc),
    checkpointSignature(checkpointView),
    nestedSteeredUsersSignature(acc.blocks, input.userMessagesById, input.ctx),
    completionToken,
    String(retryTurnEnded),
    String(continued),
    String(hideMovedEnding),
    timing.cacheToken,
    signature,
    runState ?? "none",
    String(timing.rowAnchorAt),
    String(timing.elapsedStartedAt),
    acc.profileLabel ?? "profile:none",
    // Listed for the same reason `profileLabel` is: a tooltip-only field that
    // no other part of this key covers. It is also stamped mid-turn (the row
    // exists before `turn.started` lands), so the cached model can predate it -
    // and the annotation it drives is a security disclosure, which must not be
    // the thing a stale render drops.
    acc.envCredentialVar ?? "envcred:none",
    turnPauseSignature(pause),
    JSON.stringify(connectorCards),
    stoppedSignature(stopped),
    questionSignature(acc.question),
    surfaceSignature(acc.surface),
    JSON.stringify(acc.feedbackDraft),
  ].join(":");
  const cached = turnCache.get(turnKey);
  if (cached !== undefined && cached.cacheKey === cacheKey) {
    return cached.models;
  }
  const models = renderAssistantTurnRows({
    connectorCards,
    first,
    acc: displayTurnEnding(acc, continued),
    hideMovedEnding,
    turnKey,
    checkpointView,
    turnComplete,
    retryTurnEnded,
    // A plain completion/interruption without a matching start remains a
    // notification-only row. A user Stop is itself a transcript boundary and
    // must retain its stopped marker even when it lands before `turn.started`.
    showCompletionFooter: !notificationOnlyAutonomousResume || stopped !== null,
    completedAt: timing.completedAt,
    runState,
    pause,
    stopped,
    userMessagesById: input.userMessagesById,
    rowAnchorAt: timing.rowAnchorAt,
    elapsedStartedAt: timing.elapsedStartedAt,
    ctx: input.ctx,
    epicId: input.epicId,
    chatId: input.chatId,
  });
  turnCache.set(turnKey, { cacheKey, models });
  return models;
}

/**
 * A bot row's questions as the turn cache keys them: a settlement lands on
 * the row without touching its blocks, so nothing else in the key sees it.
 */
function questionSignature(question: BotQuestion | null): string {
  return question === null ? "question:none" : JSON.stringify(question);
}

/** A bot post's surface as the turn cache keys it: its resolution lands on the same row. */
function surfaceSignature(surface: BotSurfaceReference | null): string {
  return surface === null ? "surface:none" : JSON.stringify(surface);
}

/**
 * A bot row's announcement, options, question and the post it answers, first
 * non-null: the host writes them on the one record a bot row is, and a
 * sibling record never unsets them.
 */
function mergeBotRowFields(
  existing: AssistantTurnAccumulator,
  message: OpenAssistantMessage,
): void {
  existing.announcement = existing.announcement ?? message.announcement ?? null;
  existing.options = existing.options ?? message.options ?? null;
  existing.question = existing.question ?? message.question ?? null;
  existing.surface = existing.surface ?? message.surface ?? null;
  existing.feedbackDraft =
    existing.feedbackDraft ?? message.feedbackDraft ?? null;
  existing.repliesTo = existing.repliesTo ?? message.repliesTo ?? null;
}

/** A tool block that is one of the bot's messages to the person. */
function isPersonSendBlock(block: OpenContentBlock): boolean {
  return block.type === "tool_call" && personMessageOf(block) !== null;
}

function recordedUsageCost(usage: OpenAssistantMessage["usage"]): {
  readonly costUsd: number | null;
  readonly costEstimated: boolean;
} {
  if (usage?.costUsd === undefined) {
    return { costUsd: null, costEstimated: false };
  }
  return {
    costUsd: usage.costUsd,
    costEstimated: usage.costEstimated === true,
  };
}

// Map only the previous record's blocks, before advancing the owner.
function indexPreviousRecord(
  existing: AssistantTurnAccumulator,
  records: boolean,
) {
  // On the records line each send carries its source even if IDs repeat.
  const sendRecordIds = records
    ? null
    : (existing.sendRecordIds ?? new Map<string, string>());
  for (
    let index = existing.sendRecordIndexedBlocks;
    index < existing.blocks.length;
    index += 1
  ) {
    const block = existing.blocks[index];
    // Tool ids can collide with a reaction target in another message.
    // A segment with an explicit source takes priority over this fallback.
    if (block.type === "tool_call" && block.imageResults.length) {
      (existing.imageRecordIds ??= new Map()).set(
        block.imageResults,
        existing.messageId,
      );
    }
    if (
      sendRecordIds &&
      isPersonSendBlock(block) &&
      !sendRecordIds.has(block.blockId)
    ) {
      sendRecordIds.set(block.blockId, existing.messageId);
    }
  }
  existing.sendRecordIds = sendRecordIds;
  existing.sendRecordIndexedBlocks = existing.blocks.length;
}

function addAssistantMessageToAccumulator(
  turnAccumulator: Map<string, AssistantTurnAccumulator>,
  message: OpenAssistantMessage,
  input: PersistedMessagesRenderInput,
  positions: LivePositions | undefined,
): void {
  const turnKey = assistantTurnKey(message);
  const { records } = input;
  const profileLabel = input.profileLabelsByTurnKey.get(turnKey) ?? null;
  const existing = turnAccumulator.get(turnKey);
  if (existing !== undefined) {
    indexPreviousRecord(existing, records);
    existing.turnMessageIds = [
      ...(existing.turnMessageIds ?? [existing.messageId]),
      message.messageId,
    ];
    existing.messageId = message.messageId;
    ownedTurnBlocks(existing).push(...message.blocks);
    addAssistantBlockProjection(
      existing,
      message.blocks,
      storedImageProjection(message, records),
      positions,
    );
    existing.signatureParts.push(assistantRecordSignature(message, records));
    // A turn split across multiple AssistantMessage records (subagent flows,
    // legacy/migrated snapshots) must merge timestamps, not keep the FIRST
    // record's: completedAt = max(timestamp) so the elapsed reflects the real
    // turn end, and startedAt = min(startedAt) so the anchor is the earliest
    // recorded turn-start. Null `startedAt` (legacy records) loses to a real
    // value via `minNullable`.
    if (message.timestamp > existing.timestamp) {
      existing.timestamp = message.timestamp;
    }
    existing.startedAt = minNullable(existing.startedAt, message.startedAt);
    // Keep the first non-null run metadata; records of one turn agree, and a
    // legacy record's null must not overwrite a real value from a sibling.
    existing.reasoningEffort =
      existing.reasoningEffort ?? message.reasoningEffort;
    existing.serviceTier = existing.serviceTier ?? message.serviceTier;
    // Same first-non-null rule, and it matters more here: every record of one
    // turn came from one spawn, so they cannot honestly disagree - but the row
    // is created before `turn.started` lands, so the FIRST record can carry a
    // not-yet-stamped null while a sibling has the real value. Overwriting with
    // a later null would turn a recorded bypass back into "signed in normally".
    existing.envCredentialVar =
      existing.envCredentialVar ?? message.envCredentialVar;
    existing.profileLabel = existing.profileLabel ?? profileLabel;
    // `costUsd` is cumulative-to-turn-end and lands on the completing record,
    // which may be processed after an earlier sibling. Take the LATEST non-null
    // (last-wins) so the final cumulative cost is not pinned to a stale partial.
    const nextCost = recordedUsageCost(message.usage);
    if (nextCost.costUsd !== null) {
      existing.costUsd = nextCost.costUsd;
      existing.costEstimated = nextCost.costEstimated;
    }
    mergeBotRowFields(existing, message);
    return;
  }
  const created: AssistantTurnAccumulator = {
    messageId: message.messageId,
    turnMessageIds: null,
    sendRecordIds: null,
    sendRecordIndexedBlocks: 0,
    turnId: message.turnId,
    sender: message.sender,
    startedAt: message.startedAt,
    timestamp: message.timestamp,
    // Alias, not a copy - `ownedTurnBlocks` clones on the first mutation.
    blocks: message.blocks,
    blocksOwned: false,
    signatureParts: [assistantRecordSignature(message, records)],
    profileLabel,
    reasoningEffort: message.reasoningEffort,
    serviceTier: message.serviceTier,
    envCredentialVar: message.envCredentialVar,
    ...recordedUsageCost(message.usage),
    announcement: null,
    options: null,
    question: null,
    surface: null,
    feedbackDraft: null,
    repliesTo: null,
    blockOwners: records ? new Map() : null,
    imageResolutions: new Map(),
    imageCardsByHash: new Map(),
  };
  mergeBotRowFields(created, message);
  addAssistantBlockProjection(
    created,
    message.blocks,
    storedImageProjection(message, records),
    positions,
  );
  turnAccumulator.set(turnKey, created);
}

function storedImageProjection(
  message: OpenAssistantMessage & {
    readonly [transientMessageImages]?: MessageImages;
  },
  records: boolean,
): MessageImages {
  if (!records && message[transientMessageImages])
    return message[transientMessageImages];
  return {
    current: assistantImageResolutions(message).map((entry) => ({
      messageId: message.messageId,
      entry,
    })),
  };
}

function addAssistantBlockProjection(
  acc: AssistantTurnAccumulator,
  blocks: ReadonlyArray<OpenContentBlock>,
  images: MessageImages,
  positions: LivePositions | undefined,
): void {
  // The plan can split and rehome blocks. A block id can repeat across
  // records, so keep its owner even when that record has no resolutions.
  const owner = acc.messageId;
  if (acc.blockOwners) acc.imageResolutions.set(owner, images.current);
  const offset = acc.blocks.length - blocks.length;
  let part = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const match = positions?.[block.type]?.get(block.blockId);
    if (match) match.index = match.index === undefined ? offset + i : null;
    const generated =
      block.type === "tool_call" && block.toolName === "image_generation";
    if (acc.blockOwners) {
      // Shared immutable blocks can occur in two different records.
      let occurrence = block;
      if (acc.blockOwners.has(block)) {
        occurrence = { ...block };
        ownedTurnBlocks(acc)[offset + i] = occurrence;
      }
      acc.blockOwners.set(occurrence, owner);
    } else if (block.type === "steer") {
      part++;
    } else if (block.type === "text" || hasReplyImage(block)) {
      acc.imageResolutions.set(
        block.blockId,
        images.beforeSteer?.[part] ?? images.current,
      );
    }
    if (generated) addGeneratedImageCard(acc, block);
  }
}

function addGeneratedImageCard(
  acc: AssistantTurnAccumulator,
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): void {
  const owner = acc.messageId;
  const cardId = acc.blockOwners
    ? imageCardId(owner, block.blockId)
    : block.blockId;
  for (const { attachmentHash } of block.imageResults) {
    let cards = acc.imageCardsByHash.get(attachmentHash);
    if (!cards) {
      cards = { first: cardId, byOwner: new Map() };
      acc.imageCardsByHash.set(attachmentHash, cards);
    }
    if (acc.blockOwners && !cards.byOwner.has(owner))
      cards.byOwner.set(owner, cardId);
  }
}

function minNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

// Only look for live ids in the existing image walk. A command and its
// approval can share an id, so only repetitions within a type are ambiguous.
interface LivePosition {
  // Unseen until the first match. A second match makes the position ambiguous.
  index: number | undefined | null;
}
type LivePositions = Partial<
  Record<OpenContentBlock["type"], Map<string, LivePosition>>
>;

function liveBlockPositions(
  live: LiveAssistantMessage | null,
): LivePositions | undefined {
  if (!live?.blocks.length) return undefined;
  const positions: LivePositions = {};
  for (const { type, blockId } of live.blocks) {
    const byId = (positions[type] ??= new Map<string, LivePosition>());
    byId.set(blockId, { index: byId.has(blockId) ? null : undefined });
  }
  return positions;
}

function appendLiveAssistantBlocks(
  turnAccumulator: Map<string, AssistantTurnAccumulator>,
  liveAssistant: LiveAssistantMessage | null,
  positions: LivePositions | undefined,
): void {
  if (liveAssistant === null) return;
  const acc = turnAccumulator.get(liveAssistant.turnId);
  if (acc === undefined) return;
  const stored = ownedTurnBlocks(acc);
  for (const block of liveAssistant.blocks) {
    const match = positions?.[block.type]?.get(block.blockId);
    if (match && typeof match.index === "number") {
      const once = sharedDisplayBlock(stored[match.index], block);
      // For equal or prefix-related text, the longer copy contains both
      // inputs. An image can have different owners even for identical text.
      if (once && (once.type !== "text" || !mayContainImage(once.text))) {
        stored[match.index] = once;
        continue;
      }
    }
    stored.push(block);
  }
  // The live record carries a monotonic version, so the streaming turn
  // re-signs in O(1) per delta instead of re-hashing its whole block list.
  acc.signatureParts.push(
    `live:${liveAssistant.blocksVersion}:${identityToken(liveAssistant.blocks)}:images:${liveAssistant.imageResolutionsVersion}`,
  );
  addLiveAssistantImageProjection(acc, liveAssistant);
}

function hasReplyImage(block: OpenContentBlock): boolean {
  if (block.type !== "tool_call") return false;
  const reply = personMessageOf(block);
  return reply?.reached === true && mayContainImage(reply.text);
}

// Inline, reference and incomplete Markdown images all start with ![.
// The raw HTML parser also accepts <image> as an alias for <img>.
function mayContainImage(text: string): boolean {
  return (
    text.includes("![") || (text.includes("<") && /<im(?:g|age)/i.test(text))
  );
}

// Live and stored versions count different writes. Only collapse copies
// when equality, interview settlement or append-only content proves overlap.
function sharedDisplayBlock(
  stored: OpenContentBlock,
  live: OpenContentBlock,
): OpenContentBlock | null {
  if (
    stored.type === "interview" &&
    live.type === "interview" &&
    matchesRangeInterview(stored, live)
  )
    return mergeInterviewFact(stored, live);
  if (jsonValuesEqual(stored, live)) return stored;
  if (stored.parentBlockId !== live.parentBlockId) return null;
  if (
    stored.type === "text" &&
    live.type === "text" &&
    !stored.providerNotice &&
    !live.providerNotice &&
    jsonValuesEqual(stored.browserSession, live.browserSession) &&
    jsonValuesEqual(stored.answersEvent, live.answersEvent) &&
    jsonValuesEqual(stored.externalReply, live.externalReply)
  ) {
    return longerContent(stored, live, stored.text, live.text);
  }
  if (stored.type === "reasoning" && live.type === "reasoning")
    return longerContent(stored, live, stored.content, live.content);
  return null;
}

function longerContent(
  stored: Extract<OpenContentBlock, { type: "text" | "reasoning" }>,
  live: Extract<OpenContentBlock, { type: "text" | "reasoning" }>,
  a: string,
  b: string,
): OpenContentBlock | null {
  if (!a.startsWith(b) && !b.startsWith(a)) return null;
  const longer = a.length >= b.length ? stored : live;
  const other = longer === stored ? live : stored;
  return longer.status === "streaming" && other.status === "completed"
    ? {
        ...longer,
        status: "completed",
        timestamp: Math.max(longer.timestamp, other.timestamp),
      }
    : longer;
}

function addLiveAssistantImageProjection(
  acc: AssistantTurnAccumulator,
  liveAssistant: LiveAssistantMessage,
): void {
  addAssistantBlockProjection(
    acc,
    liveAssistant.blocks,
    liveMessageImages(
      liveAssistant,
      isTransientLiveAssistantMessageId(acc.messageId) ? null : acc.messageId,
    ),
    undefined,
  );
}

/**
 * Clone-on-first-write for a turn's block list. Until something appends, the
 * accumulator aliases the contributing record's own array; aliasing is safe
 * only because every mutation site routes through here.
 */
function ownedTurnBlocks(acc: AssistantTurnAccumulator): OpenContentBlock[] {
  if (acc.blocksOwned) return acc.blocks;
  acc.blocks = [...acc.blocks];
  acc.blocksOwned = true;
  return acc.blocks;
}

/**
 * Signature for one contributing record.
 *
 * `blocksVersion` is the host's own monotonic marker and is free when present.
 * Otherwise the block list is hashed once and memoized against the record's
 * OBJECT IDENTITY - which is the correct invalidation key here even though a
 * settled turn is not strictly immutable: detached backgrounded-subagent
 * events and snapshot replacement both write settled turns, and both mint a
 * new message object rather than mutating in place. Keying on "the turn is
 * complete" would have been wrong; keying on identity is not.
 */
const assistantRecordSignatureCache = new WeakMap<
  OpenAssistantMessage,
  string
>();

/**
 * Stable identity for an immutable record or a legacy block array.
 *
 * `blocksVersion` alone is not sufficient even for a single record: an
 * authoritative snapshot can replace a record's blocks while preserving its
 * `messageId`, its timestamp AND its persisted counter (counters restart at 0
 * on a rebuild), which produces an identical key for different content and
 * serves the previous render indefinitely. Hashing the blocks instead would
 * reintroduce the O(blocks-in-transcript) work per pass that keying on a
 * counter exists to avoid.
 *
 * A replacement always mints a NEW array, so array identity separates the two
 * cases at O(1): same array plus same counter really is the same content;
 * a new array is a replacement regardless of what the counter says.
 */
let identityCounter = 0;
const recordIdentity = new WeakMap<object, number>();
function identityToken(value: object): number {
  const existing = recordIdentity.get(value);
  if (existing !== undefined) return existing;
  identityCounter += 1;
  recordIdentity.set(value, identityCounter);
  return identityCounter;
}

/**
 * The empty list every record without `imageResolutions` shares.
 *
 * One module-level array, deliberately not a fresh `[]` per call:
 * `imageResolutionsIdentityToken` keys a WeakMap on this value to build a memo
 * signature, so a new array per read would change that signature on every
 * projection and defeat the cache it exists to feed.
 *
 * Distinct from `NO_IMAGE_RESOLUTIONS` below, which is the empty PROJECTION
 * (`AssistantMarkdownImageResolution`, entries already paired with their owning
 * message id). This one is the empty PERSISTED list a record carries.
 */
const NO_PERSISTED_IMAGE_RESOLUTIONS: OpenAssistantMessage["imageResolutions"] =
  [];

/**
 * `imageResolutions` for a persisted assistant record, tolerating one that
 * never carried the field.
 *
 * The type says it is always present, and for a record parsed off the wire it
 * is. A snapshot on the live schema line takes `ChatStreamClient`'s SHALLOW
 * parse path, which validates `chat.messages` with
 * `z.custom<Message>(isStructuralRecord)` - a structural check only, so none of
 * the zod defaults run and `imageResolutions: z.array(...).default([])` never
 * fills. When a host replays a record that predates the field, the record
 * reaches us unchanged. Its `imageResolutions` is `undefined`, which cannot
 * serve as the WeakMap key for `imageResolutionsIdentityToken`.
 *
 * The tolerance belongs here and not in the transport: the shallow path is
 * structural by design - that is what makes it cheap - and a contract test in
 * `chat-stream-client.test.ts` pins it to hand a live snapshot's message
 * through structurally unchanged.
 */
function assistantImageResolutions(
  message: OpenAssistantMessage,
): OpenAssistantMessage["imageResolutions"] {
  // Read through `unknown` deliberately. The declared field type is not
  // optional, so annotating a local `| undefined` does not survive: TypeScript
  // narrows a `const` to its initializer's type and `no-unnecessary-condition`
  // then rejects the `??` as dead. `unknown` is the honest declaration here -
  // the type system cannot express the runtime shape this guards against.
  const resolutions: unknown = message.imageResolutions;
  return Array.isArray(resolutions)
    ? message.imageResolutions
    : NO_PERSISTED_IMAGE_RESOLUTIONS;
}

let imageResolutionsIdentityCounter = 0;
const imageResolutionsIdentity = new WeakMap<
  OpenAssistantMessage["imageResolutions"],
  number
>();
function imageResolutionsIdentityToken(
  imageResolutions: OpenAssistantMessage["imageResolutions"],
): number {
  const existing = imageResolutionsIdentity.get(imageResolutions);
  if (existing !== undefined) return existing;
  imageResolutionsIdentityCounter += 1;
  imageResolutionsIdentity.set(
    imageResolutions,
    imageResolutionsIdentityCounter,
  );
  return imageResolutionsIdentityCounter;
}

function assistantRecordSignature(
  message: OpenAssistantMessage,
  records: boolean,
): string {
  // A published record is immutable. Its identity covers the owner as
  // well as whole-body replacements with unchanged lengths or counters.
  if (records) return `record:${identityToken(message)}`;
  const imageIdentity = imageResolutionsIdentityToken(
    assistantImageResolutions(message),
  );
  const version = message.blocksVersion;
  if (version !== undefined) {
    return `v:${version}#${identityToken(message.blocks)}#i:${imageIdentity}`;
  }
  const cached = assistantRecordSignatureCache.get(message);
  if (cached !== undefined) return cached;
  const computed = `h:${turnSignature(message.blocks)}#i:${imageIdentity}`;
  assistantRecordSignatureCache.set(message, computed);
  return computed;
}

/**
 * Cache key for a turn's merged block list.
 *
 * A single-record turn keys on that record's signature, which pairs its
 * `blocksVersion` with its blocks' array identity so a replacement is caught
 * even when the counter is preserved (see `assistantRecordSignature`).
 *
 * Immutable records fully describe the merged list in order.
 * A legacy MULTI-record turn needs more than that. Records are minted at
 * `blocksVersion: 0`, so joining per-record parts positionally is only as
 * strong as the weakest part, and the merged list is what the render actually
 * consumes: two different merges can be assembled from parts that each look
 * unchanged. So the moment a second record joins, hash the merged list. That
 * is what the pre-accumulator code did, and it is what makes this class of
 * stale-cache miss impossible rather than merely unlikely.
 */
function turnBlocksSignature(acc: AssistantTurnAccumulator): string {
  if (acc.signatureParts.length === 1) return acc.signatureParts[0];
  if (acc.blockOwners) return acc.signatureParts.join("|");
  return `h:${turnSignature(acc.blocks)}#records:${acc.signatureParts.join("|")}`;
}

interface AssistantTurnRenderInput {
  readonly connectorCards: readonly MessageSegment[];
  readonly hideMovedEnding: boolean;
  readonly first: string | null;
  readonly acc: AssistantTurnAccumulator;
  readonly turnKey: string;
  readonly checkpointView: CheckpointManifestView | null;
  readonly turnComplete: boolean;
  /** Durable terminal evidence, independent of whether a live turn is loaded. */
  readonly retryTurnEnded: boolean;
  /** False for a background notification row that no provider turn adopted. */
  readonly showCompletionFooter: boolean;
  /** Wall-clock terminal instant stamped onto the completed assistant row. */
  readonly completedAt: number;
  readonly runState: ChatMessageRunState | null;
  readonly pause: TurnPauseAccounting;
  /** `turn.stopped` event info for this turn, if any. See `withTurnCompletion`. */
  readonly stopped: TurnStoppedEventInfo | null;
  readonly userMessagesById: ReadonlyMap<string, OpenUserMessage>;
  /** Stable transcript-sort anchor for every row this turn emits. */
  readonly rowAnchorAt: number;
  /** Wall-clock turn start used only for elapsed-duration calculations. */
  readonly elapsedStartedAt: number;
  readonly ctx: RenderedMessagesDisplayContext;
  readonly epicId: string;
  readonly chatId: string;
}

/** Infer legacy placement before steer boundaries split a turn into rows. */
function resolveResumeDeliveryPlacements(
  blocks: ReadonlyArray<OpenContentBlock>,
  owners: Map<OpenContentBlock, string> | null,
): ReadonlyArray<OpenContentBlock> {
  let hasAssistantWork = false;
  return blocks.map((block) => {
    if (block.type === "autonomous_resume") {
      const placement = block.deliveryPlacement ?? null;
      if (placement !== null) return block;
      const placed: OpenContentBlock = {
        ...block,
        deliveryPlacement: hasAssistantWork ? "in_turn" : "turn_start",
      };
      const owner = owners?.get(block);
      if (owner !== undefined) owners?.set(placed, owner);
      return placed;
    }
    // Use the renderer's existing block vocabulary and visibility rules.
    // Steer markers map to null; notifications were handled above and do not
    // constitute assistant work by themselves.
    if (!hasAssistantWork && blockToSegment(block) !== null) {
      hasAssistantWork = true;
    }
    return block;
  });
}

function activityInputs(
  input: AssistantTurnRenderInput,
  blocks: readonly OpenContentBlock[],
  plan: AssistantTurnRowPlan,
  homed: boolean,
): ChatMessageModel["outsideInputs"] {
  const first = input.first;
  const origins = homed
    ? outsideBlockRows(input.turnKey, blocks, plan)
    : undefined;
  const starter =
    first === null ? undefined : input.userMessagesById.get(first);
  if (
    starter?.message.kind !== "external" &&
    !blocks.some((block) =>
      block.type === "steer"
        ? input.userMessagesById.get(block.messageId)?.message.kind ===
          "external"
        : hasOutsideStamp(block),
    )
  ) {
    // The opening tail may omit the starter. Let the index decide whether
    // a stop, approval or question belongs to an outside turn.
    if (
      first !== null &&
      !starter &&
      (input.stopped !== null ||
        blocks.some(
          (block) => block.type === "approval" || block.type === "interview",
        ))
    )
      return { origins, byRow: new Map(), unloadedStarter: first };
    return origins ? { origins, byRow: new Map() } : undefined;
  }
  const facts = outsideTurnInputs(first, blocks, input.userMessagesById, plan);
  const byRow = new Map<string, { outsideOnly: boolean; target?: string }>();
  for (const [chunkIndex, fact] of facts)
    byRow.set(assistantSliceRowId(input.turnKey, chunkIndex, plan.split), fact);
  return { origins, byRow };
}

/**
 * Renders one turn's rows from the SHARED plan.
 *
 * The plan - which blocks group into which slice, where the steer bubbles fall,
 * whether an empty turn still draws a row - is `planAssistantTurnRows` in
 * `@traycer/protocol`, because it decides this turn's row COUNT and the host
 * numbers ordinals from the same function. This body renders the plan; it does
 * not re-derive it. A chunking loop here that agreed with that one by
 * inspection is precisely the drift the projection exists to prevent.
 */
function renderAssistantTurnRows(
  input: AssistantTurnRenderInput,
): ReadonlyArray<ChatMessageModel> {
  const blocks = resolveResumeDeliveryPlacements(
    input.acc.blocks,
    input.acc.blockOwners,
  );
  const plan = planAssistantTurnRows(blocks);
  const cards = indexTurnCards(blocks, input.acc.blockOwners);
  const homedSlices = sliceBlockIndicesHomedToCards(plan, blocks, cards);
  const rowIdByBlockId = assistantRowIdsByBlockId(
    plan,
    homedSlices,
    blocks,
    input,
  );

  const outsideInputs = activityInputs(
    input,
    blocks,
    plan,
    homedSlices.size > 0,
  );
  const hiddenSliceIds = new Set<string>();
  let previousSlice: string | undefined;
  const rows = plan.entries.map((entry): ChatMessageModel => {
    if (entry.kind === "steer") {
      const block = blocks[entry.blockIndex];
      if (block.type !== "steer") {
        throw new Error("rendered-messages: plan named a non-steer block");
      }
      // Anchor the nested steer row at the turn start too, so it stays
      // contiguous with its surrounding slices under the stable `createdAt`
      // sort instead of jumping out by its own block timestamp.
      //
      // That anchor is a sort position, NOT when the steer was sent - a turn
      // that started at 10:00 can carry a steer sent at 10:20. `sentAt`
      // captures whatever instant the renderer produced before the re-anchor,
      // which is the real send time down either branch (a persisted user
      // message's, or the block's), so the transcript stamp reports the
      // moment the person actually typed rather than the turn's start.
      const steerRow = renderSteerBlockUserMessage(
        block,
        input.ctx,
        input.userMessagesById.get(block.messageId) ?? null,
      );
      return {
        ...steerRow,
        ...(previousSlice ? { steeredAfterRowId: previousSlice } : {}),
        sentAt: steerRow.createdAt,
        createdAt: input.rowAnchorAt,
      };
    }
    const planned = (
      homedSlices.get(entry.chunkIndex) ?? entry.blockIndices
    ).map((index) => blocks[index]);
    // Hide after planning so the host's slice ids remain stable. A slice
    // emptied by this or by homing children should leave no bare row.
    const sliceBlocks = input.hideMovedEnding
      ? planned.filter((block) => !movedEnding(block))
      : planned;
    if (
      (sliceBlocks.length === 0 && entry.blockIndices.length > 0) ||
      (sliceBlocks.length > 0 &&
        sliceBlocks.every(
          (block) =>
            block.type === "error" &&
            codexRetryVisibility(
              input.acc.sender.harnessId,
              block.code,
              input.retryTurnEnded,
            ) === "hidden",
        ))
    ) {
      hiddenSliceIds.add(
        assistantSliceRowId(input.turnKey, entry.chunkIndex, plan.split),
      );
    }
    const slice = renderAssistantTurnSlice({
      acc: input.acc,
      turnKey: input.turnKey,
      checkpointView: input.checkpointView,
      turnComplete: input.turnComplete,
      retryTurnEnded: input.retryTurnEnded,
      // A split turn's run indicator belongs on the trailing slice, which
      // `attachRunStateToTrailingAssistantSlice` resolves once for the turn.
      runState: plan.split ? null : input.runState,
      pause: input.pause,
      ctx: input.ctx,
      epicId: input.epicId,
      chatId: input.chatId,
      blocks: sliceBlocks,
      chunkIndex: entry.chunkIndex,
      split: plan.split,
      rowAnchorAt: input.rowAnchorAt,
      elapsedStartedAt: input.elapsedStartedAt,
      rowIdByBlockId,
      parentKey: cards.parentKey,
    });
    previousSlice = slice.id;
    const visible = input.hideMovedEnding
      ? {
          ...slice,
          segments: slice.segments.map((segment) =>
            segment.kind === "tool" &&
            segment.endState === "interrupted" &&
            !segment.stopped &&
            isPersonReplyToolName(segment.toolName)
              ? { ...segment, endState: null }
              : segment,
          ),
        }
      : slice;
    const decorated = outsideInputs ? { ...visible, outsideInputs } : visible;
    if (entry.chunkIndex !== 0 || !input.connectorCards.length)
      return decorated;
    hiddenSliceIds.delete(slice.id);
    return {
      ...decorated,
      segments: [...input.connectorCards, ...decorated.segments],
    };
  });

  // Visibility never renumbers the shared plan. A hidden trailing slice must
  // still carry the turn boundary below the last steer, even when an earlier
  // assistant slice remains visible.
  const needsBoundary =
    input.runState !== null ||
    input.stopped !== null ||
    (plan.split &&
      input.turnComplete &&
      input.showCompletionFooter &&
      rows.some(
        (row) => row.role === "assistant" && !hiddenSliceIds.has(row.id),
      ));
  const boundaryRow = needsBoundary ? rows.at(-1) : undefined;
  const visibleRows = rows.filter(
    (row) => !hiddenSliceIds.has(row.id) || row === boundaryRow,
  );
  // Stamp the recovery-action anchor last: completion/run-state passes rebuild
  // row objects, so they must finish before its single owner is selected.
  const completedRows = withSavedReactionOrder(
    withTurnCompletion(
      plan.split
        ? attachRunStateToTrailingAssistantSlice(
            visibleRows,
            input,
            plan,
            rowIdByBlockId,
          )
        : visibleRows,
      input,
    ),
    blocks,
  );
  // Share the turn's order, including hidden slices and any boundary
  // synthesized after a final steer. A range may seat just one of these
  // siblings. The list can use its id without projecting the chat again.
  if (plan.split) {
    const splitTurnRowIds = rows.map((row) => row.id);
    if (completedRows.length > visibleRows.length)
      splitTurnRowIds.push(completedRows[visibleRows.length].id);
    for (const row of completedRows) row.splitTurnRowIds = splitTurnRowIds;
  }
  const { feedbackDraft } = input.acc;
  if (feedbackDraft === null) return withManualRungAnchor(completedRows);
  const firstAssistantIndex = completedRows.findIndex(
    (row) => row.role === "assistant",
  );
  // Select after hidden slices and trailing boundaries have been resolved.
  return withManualRungAnchor(
    completedRows.map((row, index) =>
      index === firstAssistantIndex ? { ...row, feedbackDraft } : row,
    ),
  );
}

/**
 * Gives a turn's rows the bot's reactions in saved block order
 * (`ChatMessage.savedReactions`) where the drawn order loses it: a reaction
 * made inside a card is drawn at the card's place, in the card's row. A turn
 * with none keeps its rows by reference: they are drawn in saved order.
 */
function withSavedReactionOrder(
  rows: ReadonlyArray<ChatMessageModel>,
  blocks: ReadonlyArray<OpenContentBlock>,
): ReadonlyArray<ChatMessageModel> {
  const savedReactions: ToolCallPersonReaction[] = [];
  let insideCard = false;
  for (const block of blocks) {
    if (block.type !== "tool_call") continue;
    const reaction = personReactionOf(block);
    if (reaction === null) continue;
    savedReactions.push(reaction);
    if ((block.parentBlockId ?? null) !== null) insideCard = true;
  }
  if (!insideCard) return rows;
  return rows.map((row) =>
    row.role === "assistant" ? { ...row, savedReactions } : row,
  );
}

/**
 * Names the ONE error segment of this turn that carries the manual recovery
 * actions, and stamps it on the single row that contains it.
 *
 * Steers can split a failure across assistant rows. Choose once per turn
 * so the same failure never gets two sets of recovery actions.
 *
 * Rows that do not contain the anchor are returned by REFERENCE, unchanged -
 * `chat-stable-rows.ts` compares `manualRungAnchorId` like every other field,
 * and handing back a fresh object for a row whose answer is "not you" would
 * churn a row per projection to say nothing.
 *
 * The anchor's row also learns whether it holds the settled routing notice
 * (`routingSettledNoticeSegmentId`, asked of that ROW only): the settled card
 * is the anchor's card with the notice folded in, so the two stamps are made
 * together and cannot name different rows.
 */
function withManualRungAnchor(
  rows: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<ChatMessageModel> {
  const anchorId = manualRungAnchorSegmentId(assistantTurnSegments(rows));
  // The common case by a wide margin: a turn with no error segment at all.
  if (anchorId === null) return rows;
  return rows.map((row) => {
    if (
      row.role !== "assistant" ||
      !row.segments.some((segment) => segmentKey(segment) === anchorId)
    ) {
      return row;
    }
    const settledId = routingSettledNoticeSegmentId(row.segments);
    return settledId === null
      ? { ...row, manualRungAnchorId: anchorId }
      : {
          ...row,
          manualRungAnchorId: anchorId,
          routingSettledNoticeId: settledId,
        };
  });
}

/**
 * The turn's assistant segments in turn order - the list the split took apart.
 *
 * `plan.entries` are ordered and each entry's `blockIndices` are ordered, so
 * concatenating the assistant rows' segments reconstructs the pre-split order
 * exactly. Steer rows are skipped: they are user rows, and their content is
 * the steer bubble, not the turn's blocks.
 *
 * Preserve block order because the predicate chooses the last candidate.
 * Flatten the rows so we can reuse that predicate across a split turn.
 */
function assistantTurnSegments(
  rows: ReadonlyArray<ChatMessageModel>,
): ReadonlyArray<MessageSegment> {
  const perRow: Array<ReadonlyArray<MessageSegment>> = [];
  for (const row of rows) {
    if (row.role === "assistant") perRow.push(row.segments);
  }
  return perRow.flat();
}

/**
 * Stamp `completedAt`, footer visibility, and (when the turn ended via a user
 * Stop) `stopped` onto the LAST assistant row of a completed turn. This gives
 * every completed row terminal state while allowing a notification-only row
 * to suppress the elapsed footer. When visible, the footer renders once on
 * the turn's final slice and measures from that row's separate
 * `elapsedStartedAt`. Live turns get `null` for terminal fields until
 * completion - `input.stopped` is looked up unconditionally by the caller, but
 * only takes effect here behind the same `turnComplete` gate as `completedAt`.
 */
function withTurnCompletion(
  visibleRows: ReadonlyArray<ChatMessageModel>,
  input: AssistantTurnRenderInput,
): ReadonlyArray<ChatMessageModel> {
  if (!input.turnComplete) return visibleRows;
  const lastAssistantIndex = lastAssistantRowIndex(visibleRows);
  if (lastAssistantIndex === -1) return visibleRows;
  const rows = withTurnArtifacts(
    visibleRows,
    lastAssistantIndex,
    input.checkpointView,
  );
  // The stamped row is sometimes a content-less boundary marker (synthesized
  // after a trailing steer bubble by `attachRunStateToTrailingAssistantSlice`),
  // so both "did the turn produce response output", "is this a silent
  // autonomous resume", and "what is the turn's copyable reply text" must be
  // derived across every row of the turn, not just the one being stamped -
  // otherwise a turn that DID answer before the steer would misreport as
  // having produced nothing, and its copy button would have no text to copy
  // (the boundary row's own segments are empty).
  const turnReplySegments = rows.flatMap((row) =>
    row.role === "assistant"
      ? row.segments.filter((segment) => !isConnectorCard(segment))
      : [],
  );
  const turnHasOnlyAutonomousResumeSegments =
    turnReplySegments.length > 0 &&
    turnReplySegments.every(
      (segment) =>
        segment.kind === "autonomous_resume" &&
        segment.deliveryPlacement !== "in_turn",
    );
  const stopped: ChatMessageStoppedInfo | null =
    input.stopped === null
      ? null
      : {
          stoppedAt: input.stopped.stoppedAt,
          reason: input.stopped.reason,
          ...(input.stopped.earlierReply ? { earlierReply: true } : {}),
          turnHadOutput: turnReplySegments.some(
            (segment) => segment.kind !== "autonomous_resume",
          ),
          turnReplySegments,
        };
  // The final row owns both footer actions. Reuse this turn's existing
  // projection only when the reply can extend beyond that row.
  const splitReply =
    rows.findIndex((row) => row.role === "assistant") !== lastAssistantIndex;
  return rows.map((row, index) =>
    index === lastAssistantIndex
      ? {
          ...row,
          ...(splitReply ? { splitReplySegments: turnReplySegments } : {}),
          turnHasOnlyAutonomousResumeSegments,
          showCompletionFooter: input.showCompletionFooter,
          completedAt: input.completedAt,
          stopped,
        }
      : row,
  );
}

const NO_HOMED_SLICES: ReadonlyMap<number, ReadonlyArray<number>> = new Map();

/**
 * Each assistant slice's block indices with every subagent child moved into
 * the slice that holds its card (keyed by `chunkIndex`), or an empty map when
 * no child sits outside its card's slice.
 *
 * A steer splits a turn into slices, and each slice builds its segments on its
 * own - so a card's children that stream in after a steer land in a LATER
 * slice than the card, find no card there, and render flat in the parent
 * agent's voice. This homes each child block to its ROOT card's slice (a
 * nested agent follows its own parent), in block order. Membership only: the
 * plan, its row count and every row id are untouched, so the host's ordinals
 * still agree. Every slice gets a bucket, so a slice whose blocks all moved
 * out reads as EMPTY rather than falling back to its planned blocks; the
 * renderer hides that slice exactly like a slice of hidden retries.
 */
function sliceBlockIndicesHomedToCards(
  plan: AssistantTurnRowPlan,
  blocks: ReadonlyArray<OpenContentBlock>,
  cards: TurnCards,
): ReadonlyMap<number, ReadonlyArray<number>> {
  if (!plan.split) return NO_HOMED_SLICES;
  const sliceByIndex = new Map<number, number>();
  const homed = new Map<number, number[]>();
  for (const entry of plan.entries) {
    if (entry.kind === "steer") continue;
    homed.set(entry.chunkIndex, []);
    for (const index of entry.blockIndices) {
      sliceByIndex.set(index, entry.chunkIndex);
    }
  }
  let moved = false;
  for (let index = 0; index < blocks.length; index += 1) {
    const own = sliceByIndex.get(index);
    if (own === undefined) continue;
    const home =
      sliceByIndex.get(rootCardBlockIndex(blocks, cards, index)) ?? own;
    if (home !== own) moved = true;
    homed.get(home)?.push(index);
  }
  return moved ? homed : NO_HOMED_SLICES;
}

type ParentKey = (
  sourceMessageId: string | undefined,
  parentId: string,
) => BlockKey | undefined;
interface TurnCards {
  readonly parentKey: ParentKey;
  readonly indexOfParent: (
    block: OpenContentBlock,
    parentId: string,
  ) => number | undefined;
}

/** Resolve parents once over the whole turn, before splitting it. A child
 * may continue a worker from another record only if the reference is
 * unambiguous. Splitting first could make two candidates look unique. */
function indexTurnCards(
  blocks: readonly OpenContentBlock[],
  owners: ReadonlyMap<OpenContentBlock, string> | null,
): TurnCards {
  if (!blocks.some((block) => (block.parentBlockId ?? null) !== null))
    return { parentKey: blockKey, indexOfParent: () => undefined };
  const indices = new Map<BlockKey, number>();
  const unique = new Map<string, BlockKey | null>();
  blocks.forEach((block, index) => {
    if (
      block.type !== "tool_call" &&
      !(block.type === "subagent" && isRenderableSubAgentBlock(block))
    )
      return;
    const key = blockKey(owners?.get(block), block.blockId);
    // A subagent wins over its tool in the same record.
    if (block.type === "subagent" || !indices.has(key)) indices.set(key, index);
    if (owners === null) return;
    const prior = unique.get(block.blockId);
    unique.set(
      block.blockId,
      prior === undefined || prior === key ? key : null,
    );
  });
  const parentKey: ParentKey = (source, id) => {
    const key = blockKey(source, id);
    if (owners === null || indices.has(key)) return key;
    return unique.get(id) ?? undefined;
  };
  return {
    parentKey,
    indexOfParent(block, id) {
      const key = parentKey(owners?.get(block), id);
      return key === undefined ? undefined : indices.get(key);
    },
  };
}

/**
 * The index of the outermost card a block nests under (itself when it nests
 * under none), following `parentBlockId` through blocks that nest - the block
 * counterpart of `isSubagentChildSegment`. A cycle stops where it closes.
 */
function rootCardBlockIndex(
  blocks: ReadonlyArray<OpenContentBlock>,
  cards: TurnCards,
  start: number,
): number {
  const seen = new Set<number>([start]);
  let current = start;
  for (;;) {
    const block = blocks[current];
    const parentId = nestsUnderCard(block)
      ? (block.parentBlockId ?? null)
      : null;
    const parentIndex =
      parentId === null ? undefined : cards.indexOfParent(block, parentId);
    if (parentIndex === undefined || seen.has(parentIndex)) return current;
    seen.add(parentIndex);
    current = parentIndex;
  }
}

function nestsUnderCard(block: OpenContentBlock): boolean {
  switch (block.type) {
    case "text":
    case "reasoning":
    case "error":
    case "file_change":
    case "command":
    case "subagent":
      return true;
    case "tool_call":
      return block.toolName !== "image_generation";
    default:
      return false;
  }
}

/**
 * Which row each block ended up on, for in-turn block targeting (jump-to-block,
 * image resolution). Read off the plan and the same homed membership the rows
 * render from, so it cannot disagree with the rows actually rendered.
 */
function assistantRowIdsByBlockId(
  plan: AssistantTurnRowPlan,
  homedSlices: ReadonlyMap<number, ReadonlyArray<number>>,
  blocks: ReadonlyArray<OpenContentBlock>,
  { turnKey, acc }: AssistantTurnRenderInput,
): ReadonlyMap<string, string> {
  const rowIdByBlockId = new Map<string, string>();
  for (const entry of plan.entries) {
    if (entry.kind === "steer") continue;
    const rowId = assistantSliceRowId(turnKey, entry.chunkIndex, plan.split);
    const indices = homedSlices.get(entry.chunkIndex) ?? entry.blockIndices;
    for (const index of indices) {
      const block = blocks[index];
      if (
        acc.blockOwners &&
        (block.type !== "tool_call" || block.toolName !== "image_generation")
      )
        continue;
      const owner = acc.blockOwners?.get(block);
      const id =
        owner === undefined ? block.blockId : imageCardId(owner, block.blockId);
      rowIdByBlockId.set(id, rowId);
    }
  }
  return rowIdByBlockId;
}

interface AssistantTurnSliceRenderInput {
  readonly acc: AssistantTurnAccumulator;
  readonly turnKey: string;
  readonly checkpointView: CheckpointManifestView | null;
  readonly turnComplete: boolean;
  /** Durable terminal evidence, independent of whether a live turn is loaded. */
  readonly retryTurnEnded: boolean;
  readonly runState: ChatMessageRunState | null;
  readonly pause: TurnPauseAccounting;
  readonly ctx: RenderedMessagesDisplayContext;
  readonly blocks: ReadonlyArray<OpenContentBlock>;
  readonly chunkIndex: number;
  readonly split: boolean;
  readonly rowAnchorAt: number | null;
  readonly elapsedStartedAt: number;
  readonly epicId: string;
  readonly chatId: string;
  readonly rowIdByBlockId: ReadonlyMap<string, string>;
  readonly parentKey: ParentKey;
}

function renderAssistantTurnSlice(
  input: AssistantTurnSliceRenderInput,
): ChatMessageModel {
  const agentSender = input.ctx.resolveAgentSenderDisplay(input.acc.sender);
  const assistantMeta: AssistantTurnMeta = {
    provider: input.acc.sender.harnessId,
    providerLabel: agentSender.providerLabel,
    profileLabel: input.acc.profileLabel,
    modelLabel: agentSender.modelLabel,
    reasoningEffort: input.acc.reasoningEffort,
    reasoningEffortLabel: input.ctx.resolveAgentReasoningLabel(
      input.acc.sender,
      input.acc.reasoningEffort,
    ),
    serviceTier: input.acc.serviceTier,
    serviceTierLabel: input.ctx.resolveAgentServiceTierLabel(
      input.acc.sender,
      input.acc.serviceTier,
    ),
    envCredentialVar: input.acc.envCredentialVar,
    costUsd: input.acc.costUsd,
    costEstimated: input.acc.costEstimated,
  };
  const visibleBlocks = input.blocks.filter(
    (block) =>
      block.type !== "error" ||
      codexRetryVisibility(
        input.acc.sender.harnessId,
        block.code,
        input.retryTurnEnded,
      ) !== "hidden",
  );
  const firstBlock = input.blocks.at(0) ?? null;
  const createdAt =
    input.rowAnchorAt !== null
      ? input.rowAnchorAt
      : (firstBlock?.timestamp ?? input.acc.timestamp);
  return {
    id: assistantSliceRowId(input.turnKey, input.chunkIndex, input.split),
    role: "assistant",
    content: input.ctx.contentBlocksPreview(visibleBlocks),
    segments: buildAssistantSegments(
      visibleBlocks,
      input.checkpointView,
      input.turnComplete,
      {
        harnessId: input.acc.sender.harnessId,
        retryTurnEnded: input.retryTurnEnded,
        epicId: input.epicId,
        chatId: input.chatId,
        blockOwners: input.acc.blockOwners,
        resolutions: input.acc.imageResolutions,
        imageCardsByHash: input.acc.imageCardsByHash,
        rowIdByBlockId: input.rowIdByBlockId,
        parentKey: input.parentKey,
      },
    ),
    structuredContent: null,
    attachments: NO_ATTACHMENTS,
    settings: null,
    createdAt,
    ...(input.elapsedStartedAt === createdAt
      ? {}
      : { elapsedStartedAt: input.elapsedStartedAt }),
    // Stamped onto the turn's last slice by `withTurnCompletion`; null on
    // every other slice and while the turn is still live.
    completedAt: null,
    stopped: null,
    pausedDurationMs: input.pause.pausedDurationMs,
    pausedSinceMs: input.pause.pausedSinceMs,
    persistentMessageId: input.acc.messageId,
    ...(input.acc.turnMessageIds === null
      ? {}
      : { turnMessageIds: input.acc.turnMessageIds }),
    ...(input.acc.imageRecordIds && {
      imageRecordIds: input.acc.imageRecordIds,
    }),
    ...(input.acc.sendRecordIds === null
      ? {}
      : { sendRecordIds: input.acc.sendRecordIds }),
    // Spread rather than set: `turnId` is absent when the record carries none,
    // and an explicit `undefined` would be a present key whose value is the
    // one thing a reader must not treat as an identity.
    ...(input.acc.turnId === null ? {} : { turnId: input.acc.turnId }),
    // Only a bot channel's bot rows carry one; absent everywhere else.
    ...(input.acc.announcement === null
      ? {}
      : { announcement: input.acc.announcement }),
    // Only a bot reply that asks carries them; absent everywhere else.
    ...(input.acc.options === null ? {} : { options: input.acc.options }),
    // Only a bot's row that asks without waiting carries it; absent everywhere else.
    ...(input.acc.question === null ? {} : { question: input.acc.question }),
    // Only a bot post that points into a task carries it; absent everywhere else.
    ...(input.acc.surface === null ? {} : { surface: input.acc.surface }),
    // Only a bot's direct reply in its channel carries it; absent everywhere else.
    ...(input.acc.repliesTo === null ? {} : { repliesTo: input.acc.repliesTo }),
    // Assistant rows render no provider/model label above the bubble (it moved
    // to the elapsed-footer hover, which reads `assistantMeta`), so there's no
    // sender label to carry here.
    senderLabel: null,
    assistantMeta,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: input.runState,
    sessionAnchor: null,
    steerBadge: null,
  };
}

function deduplicatedAssistantImageTargets(
  imageCardsByHash: ReadonlyMap<string, ImageCards>,
  rowIdByBlockId: ReadonlyMap<string, string>,
  resolutions: ReadonlyArray<AssistantMarkdownImageResolution>,
): ReadonlyMap<string, AssistantMarkdownImageTarget> {
  if (imageCardsByHash.size === 0) {
    return NO_DEDUPLICATED_IMAGE_TARGETS;
  }

  const targetsBySource = new Map<string, AssistantMarkdownImageTarget>();
  for (const resolution of resolutions) {
    const entry = resolution.entry;
    if (entry.state !== "resolved") continue;
    // A later record can echo an earlier card. Prefer its own generation
    // when both records produced identical bytes, else keep the first match.
    const cards = imageCardsByHash.get(entry.attachmentHash);
    if (!cards) continue;
    const toolBlockId = cards.byOwner.get(resolution.messageId) ?? cards.first;
    const rowId = rowIdByBlockId.get(toolBlockId);
    if (rowId === undefined) continue;
    const target = { toolBlockId, rowId };
    targetsBySource.set(entry.source, target);
    targetsBySource.set(entry.canonicalSource, target);
  }
  return targetsBySource.size === 0
    ? NO_DEDUPLICATED_IMAGE_TARGETS
    : targetsBySource;
}

function attachRunStateToTrailingAssistantSlice(
  rows: ReadonlyArray<ChatMessageModel>,
  input: AssistantTurnRenderInput,
  plan: AssistantTurnRowPlan,
  rowIdByBlockId: ReadonlyMap<string, string>,
): ReadonlyArray<ChatMessageModel> {
  // Whether this turn gains a trailing row is a ROW-COUNT decision, so it is
  // the shared projection's to make (`assistantTurnNeedsTrailingRow`) - it is
  // also the reason a turn's durable row count depends on an event and not
  // only on its records. The `hasRunState` arm is the live half, which the
  // durable projection passes as `false`.
  const needsTrailingRow = assistantTurnNeedsTrailingRow({
    plan,
    turnComplete: input.turnComplete,
    stopped: input.stopped !== null,
    hasRunState: input.runState !== null,
  });
  if (!needsTrailingRow) {
    // No row is added - but a LIVE turn whose last row is already an assistant
    // row still takes the indicator in place. That combination is the only way
    // to reach here with a run state, and it guarantees the last row is the
    // assistant one, so no empty-result guard is needed (or reachable).
    if (input.runState === null) return rows;
    const lastIndex = lastAssistantRowIndex(rows);
    return rows.map((row, index) =>
      index === lastIndex ? { ...row, runState: input.runState } : row,
    );
  }
  // Live case (unchanged): bump past every existing row so the trailing
  // indicator sorts last.
  // Stopped case: every other row in this turn already anchors `createdAt` to
  // `input.rowAnchorAt` (see the steer-row comment below) and relies on push
  // order + the stable `createdAt` sort for position, not on a numerically
  // later value - reuse that anchor exactly. Elapsed timing is carried
  // separately by `elapsedStartedAt`.
  const createdAt =
    input.runState !== null
      ? rows.reduce((latest, row) => Math.max(latest, row.createdAt), 0) + 1
      : input.rowAnchorAt;
  const trailing = renderAssistantTurnSlice({
    acc: input.acc,
    turnKey: input.turnKey,
    checkpointView: input.checkpointView,
    turnComplete: input.turnComplete,
    retryTurnEnded: input.retryTurnEnded,
    runState: input.runState,
    pause: input.pause,
    ctx: input.ctx,
    epicId: input.epicId,
    chatId: input.chatId,
    blocks: [],
    chunkIndex: plan.nextChunkIndex,
    split: true,
    rowAnchorAt: createdAt,
    elapsedStartedAt: input.elapsedStartedAt,
    rowIdByBlockId,
    parentKey: blockKey,
  });
  // A steer before any output leaves the plan with only user rows.
  if (plan.nextChunkIndex === 0 && input.connectorCards.length > 0) {
    return [...rows, { ...trailing, segments: input.connectorCards }];
  }
  return [...rows, trailing];
}

function lastAssistantRowIndex(rows: ReadonlyArray<ChatMessageModel>): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index]?.role === "assistant") return index;
  }
  return -1;
}

/**
 * Renders a `steer` block's message row. The steered USER row (`block.messageId`)
 * is the preferred source - it carries the full message, its sender, and its
 * session anchor.
 *
 * The fallback below runs when that row is absent: the block and the row have
 * asymmetric durability (the block is rewritten on every checkpoint, the row is
 * written once), so a mid-turn reload can leave the block orphaned. It renders
 * from the block alone, and `block.sender` is what keeps provenance intact - an
 * orphaned agent-to-agent steer must still render as an agent card, never as a
 * plain user-authored bubble. Blocks persisted before that field carry `null`
 * and render as a "you" row exactly as before.
 */
function renderSteerBlockUserMessage(
  block: Extract<OpenContentBlock, { type: "steer" }>,
  ctx: RenderedMessagesDisplayContext,
  userMessage: OpenUserMessage | null,
): ChatMessageModel {
  if (userMessage !== null) {
    return renderUserMessage(userMessage, ctx, completedSteerBadge(block.mode));
  }
  return renderSteeredUserMessage({
    id: queueSteerRowId(block.queueItemId),
    content: block.content,
    timestamp: block.timestamp,
    persistentMessageId: null,
    sender: block.sender,
    senderLabel:
      block.sender === null ? null : ctx.resolveUserSenderLabel(block.sender),
    senderAvatarUrl:
      block.sender === null
        ? null
        : ctx.resolveUserSenderAvatarUrl(block.sender),
    senderUserId:
      block.sender === null
        ? null
        : (ctx.resolveUserSenderId?.(block.sender) ?? null),
    settings: null,
    steerBadge: {
      status: "steered",
      mode: block.mode,
    },
  });
}

function renderSteeredUserMessage(input: {
  readonly id: string;
  readonly content: OpenChatQueuedPromptItem["message"]["content"];
  readonly timestamp: number;
  readonly persistentMessageId: string | null;
  readonly sender: OpenUserMessageSender | null;
  readonly senderLabel: string | null;
  readonly senderAvatarUrl: string | null;
  readonly senderUserId: string | null;
  readonly settings: ChatMessageModel["settings"];
  readonly steerBadge: ChatMessageSteerBadge;
}): ChatMessageModel {
  const text = extractPlainTextFromComposerJSONContent(input.content);
  return {
    id: input.id,
    role: "user",
    content: text,
    segments:
      text.length > 0
        ? [
            {
              id: `${input.id}:text`,
              kind: "text",
              markdown: text,
              isStreaming: false,
            },
          ]
        : [],
    structuredContent: input.content,
    attachments: buildAttachmentsFromJSONContent(input.content),
    settings: input.settings,
    createdAt: input.timestamp,
    completedAt: null,
    stopped: null,
    persistentMessageId: input.persistentMessageId,
    senderLabel: input.senderLabel,
    ...senderAvatarField(input.senderAvatarUrl),
    ...senderUserIdField(input.senderUserId),
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo:
      input.sender === null ? null : agentSenderInfoFromSender(input.sender),
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: input.steerBadge,
  };
}

/**
 * Surface inter-agent provenance for a `role: "user"` row whose sender
 * is another agent (via `agent.sendMessage`). The receiver GUI uses
 * this to style the row distinctly from a human-authored message and
 * to render the "from agent / reply with `traycer agent send`" footer.
 * Returns `null` for human senders.
 */
function agentSenderInfoFromSender(
  sender: OpenUserMessageSender,
): ChatMessageModel["agentSenderInfo"] {
  if (sender.type !== "agent") return null;
  return {
    agentId: sender.agentId,
    senderTitle: sender.displayName,
    expectReply: sender.reply.expectsReply,
    responseId: sender.reply.expectsReply ? sender.reply.responseId : null,
  };
}

function renderUserMessage(
  message: OpenUserMessage,
  ctx: RenderedMessagesDisplayContext,
  steerBadge: ChatMessageSteerBadge | null,
): ChatMessageModel {
  const text = extractPlainTextFromComposerJSONContent(message.message.content);
  return {
    id: message.messageId,
    role: "user",
    content: text,
    segments:
      text.length > 0
        ? [
            {
              id: `${message.messageId}:text`,
              kind: "text",
              markdown: text,
              isStreaming: false,
            },
          ]
        : [],
    structuredContent: message.message.content,
    attachments: buildAttachmentsFromJSONContent(message.message.content),
    browserAnnotations:
      message.message.kind === "user" ? message.message.browserAnnotations : [],
    settings: null,
    createdAt: message.timestamp,
    completedAt: null,
    stopped: null,
    persistentMessageId: message.messageId,
    ...userRowSenderFields(message, ctx),
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: agentSenderInfoFromSender(message.sender),
    agentMessage: message.message.kind === "agent" ? message.message : null,
    runState: null,
    sessionAnchor: message.sessionAnchor,
    steerBadge,
    // Only a bot conversation's user rows carry one; the key stays absent
    // everywhere else so no row outside a conversation grows a request state.
    ...(message.conversationRequest === undefined
      ? {}
      : { conversationRequest: message.conversationRequest }),
    ...(message.questionAnswers === undefined
      ? {}
      : { questionAnswers: message.questionAnswers }),
    ...(message.repliesTo === undefined
      ? {}
      : { repliesTo: message.repliesTo }),
    ...(message.message.kind === "slack"
      ? { slackMessage: message.message }
      : {}),
    ...(message.message.kind === "external"
      ? {
          // Vendor `occurredAt` stays on `externalMessage` for the row's own
          // clock. `sentAt` is an admission-ordered instant (a steer), and
          // Courier's day dividers, floor and seen-watermark read it as one.
          externalMessage: message.message,
          ...(message.providerHistory === "excluded"
            ? { excludedOutside: true }
            : {}),
        }
      : {}),
  };
}

/**
 * Who a user row names. The host stores a message from outside under the
 * chat's owner, who did not write it, so its writer is read from the message:
 * their name, no picture, and a key of their own where a member has their id.
 * No person wrote a webhook's request, so it has its webhook's name and no key.
 */
function userRowSenderFields(
  message: OpenUserMessage,
  ctx: RenderedMessagesDisplayContext,
): Pick<ChatMessageModel, "senderLabel" | "senderAvatarUrl" | "senderUserId"> {
  if (message.message.kind !== "external") {
    return {
      senderLabel: ctx.resolveUserSenderLabel(message.sender),
      ...senderAvatarField(ctx.resolveUserSenderAvatarUrl(message.sender)),
      ...senderUserIdField(ctx.resolveUserSenderId?.(message.sender) ?? null),
    };
  }
  const { sender, webhook } = message.message;
  if (webhook !== undefined) {
    return { senderLabel: connectorHeaderLabel(webhook.name) };
  }
  const name = externalSenderName(sender);
  return {
    senderLabel: name,
    ...senderUserIdField(
      ctx.resolveUserSenderId === undefined
        ? null
        : `outside:${sender.accountId ?? name}`,
    ),
  };
}

/**
 * A user row's `senderAvatarUrl`: the key only when there is a picture, so
 * no row outside a bot conversation grows one.
 */
function senderAvatarField(
  avatarUrl: string | null,
): Pick<ChatMessageModel, "senderAvatarUrl"> {
  return avatarUrl === null ? {} : { senderAvatarUrl: avatarUrl };
}

/** A user row's `senderUserId`: the key only in a chat that draws its members. */
function senderUserIdField(
  userId: string | null,
): Pick<ChatMessageModel, "senderUserId"> {
  return userId === null ? {} : { senderUserId: userId };
}

/**
 * A new task's opening as the chat draws it: as handed while its handoff
 * lives, with its first message from the host's queue item once the host
 * holds one, so an edit there shows. Acceptance can retire the handoff
 * before the local copy is replaced. Keep its identity until neither the
 * pending list nor the queue needs it, or the transcript takes over.
 */
function useKeptOpening(input: {
  readonly handed: OpeningRows | null | undefined;
  readonly pending: ReadonlyArray<PendingUserMessage>;
  readonly hostRows: ReadonlyArray<ReadonlyArray<ChatMessageModel>>;
  readonly queue: ReadonlyArray<OpenChatQueuedItem> | undefined;
  readonly withdrawnMessageId: string | null;
}): {
  readonly opening: OpeningRows | null;
  readonly openingId: string | null;
} {
  const { hostRows, withdrawnMessageId } = input;
  const handed = input.handed ?? null;
  const queue = input.queue ?? NO_WAITING_SENDS;
  const [kept, setKept] = useState<OpeningUserRow | null>(null);
  if (handed !== null && handed.message !== kept) setKept(handed.message);
  const first = handed?.message ?? kept;
  const openingId = first === null ? null : first.messageId;
  const queued = queuedUserMessage(queue, openingId);
  const fromQueue = useQueuedOpening(kept, queued, handed);
  if (handed !== null) return { opening: fromQueue ?? handed, openingId };
  const held =
    openingId !== null &&
    (queued !== undefined ||
      input.pending.some((message) => message.messageId === openingId)) &&
    !drawnElsewhere(openingId, withdrawnMessageId, hostRows);
  if (kept !== null && !held) setKept(null);
  return held
    ? { opening: fromQueue, openingId }
    : { opening: null, openingId: null };
}

/** The first message is withdrawn, or drawn from the host's own rows. */
function drawnElsewhere(
  openingId: string | null,
  withdrawnMessageId: string | null,
  hostRows: ReadonlyArray<ReadonlyArray<ChatMessageModel>>,
): boolean {
  return (
    openingId === withdrawnMessageId ||
    hostRows.some((rows) => rows.some((row) => row.id === openingId))
  );
}

/**
 * The opening with its first message as the host's queue item for it holds
 * it now, edits included, while the handoff lives or after; `null` while
 * the host holds no such item.
 */
function useQueuedOpening(
  first: OpeningUserRow | null,
  queued: QueuedUserMessage | undefined,
  handed: OpeningRows | null,
): OpeningRows | null {
  const followUps = handed === null ? NO_OPENING_FOLLOW_UPS : handed.followUps;
  return useMemo(
    () =>
      first === null || queued === undefined
        ? null
        : { message: queuedOpeningRow(first, queued), followUps },
    [first, queued, followUps],
  );
}

const NO_OPENING_FOLLOW_UPS: ReadonlyArray<OpeningUserRow> = [];

type QueuedUserMessage = Extract<
  OpenChatQueuedPromptItem["message"],
  { readonly kind: "user" }
>;

function queuedUserMessage(
  queue: ReadonlyArray<OpenChatQueuedItem>,
  messageId: string | null,
): QueuedUserMessage | undefined {
  for (const item of queue) {
    if (
      item.kind === "prompt" &&
      item.messageId === messageId &&
      item.message.kind === "user"
    )
      return item.message;
  }
  return undefined;
}

/** A new task's first message as the host's queue item for it now holds it. */
function queuedOpeningRow(
  first: OpeningUserRow,
  message: QueuedUserMessage,
): OpeningUserRow {
  return {
    ...first,
    content: message.content,
    attachments: [
      ...buildAttachmentsFromJSONContent(message.content),
      ...message.browserAnnotations,
    ],
  };
}

/**
 * A new task's opening rows where no chat is drawn yet, as the chat draws them
 * before it has a copy of any.
 */
export function renderOpeningRows(
  opening: OpeningRows,
  ctx: RenderedMessagesDisplayContext,
): ChatMessageModel[] {
  return renderPendingRows([], opening, opening.message.messageId, ctx);
}

/**
 * A host copy can be stamped later than the next local press. A local row
 * (including this device's queue echo) may follow its predecessor, never
 * overtake it. Move only those rows, before weaving in their setup cards.
 * Host order, timestamps and transcript ordinals stay as supplied.
 */
function placeReconnectRows(
  rows: readonly ChatMessageModel[],
  order: readonly string[] | undefined,
  sources: {
    readonly pending: readonly ChatMessageModel[];
    readonly waiting: readonly OpenChatQueuedPromptItem[];
    readonly persisted: ReadonlySet<string>;
  },
): readonly ChatMessageModel[] {
  const { pending, waiting, persisted } = sources;
  if (
    !order ||
    order.length < 2 ||
    (pending.length === 0 && waiting.length === 0)
  )
    return rows;
  const local = new Set(pending.map((row) => row.id));
  for (const item of waiting) {
    if (isOptimisticQueuedItem(item) && !persisted.has(item.messageId))
      local.add(item.messageId);
  }
  if (!order.some((id) => local.has(id))) return rows;

  const batch = new Set(order);
  const positions = new Map<string, number>();
  rows.forEach((row, index) => {
    if (batch.has(row.id)) positions.set(row.id, index);
  });
  let last = -1;
  const moved = new Set<number>();
  const after = new Map<number, ChatMessageModel[]>();
  for (const id of order) {
    const index = positions.get(id);
    if (index === undefined) continue;
    if (index > last) last = index;
    else if (local.has(id)) {
      const group = after.get(last) ?? [];
      group.push(rows[index]);
      after.set(last, group);
      moved.add(index);
    }
  }
  if (moved.size === 0) return rows;
  const placed: ChatMessageModel[] = [];
  rows.forEach((row, index) => {
    if (!moved.has(index)) placed.push(row);
    const group = after.get(index);
    if (group) placed.push(...group);
  });
  return placed;
}

/**
 * The host can timestamp the first prompt after the person queued its replies.
 * Only the temporary rows move. Keep the host's own timestamps untouched.
 */
function placeOpeningFollowUps(
  opening: OpeningRows | null,
  pending: readonly ChatMessageModel[],
  hostRows: readonly (readonly ChatMessageModel[])[],
): readonly ChatMessageModel[] {
  if (opening === null || opening.followUps.length === 0) return pending;
  const times = new Map<string, number>();
  for (const rows of hostRows) {
    for (const row of rows) times.set(row.id, row.createdAt);
  }
  let previous =
    times.get(opening.message.messageId) ?? opening.message.timestamp;
  for (const followUp of opening.followUps) {
    previous =
      times.get(followUp.messageId) ??
      Math.max(previous + 1, followUp.timestamp);
    times.set(followUp.messageId, previous);
  }
  return pending.map((row) => {
    const time = times.get(row.id);
    return time === undefined || time === row.createdAt
      ? row
      : { ...row, createdAt: time };
  });
}

/**
 * This device's copies of its sends, and a new task's opening messages that
 * have no copy here yet, each keyed by its message id.
 */
function renderPendingRows(
  pendingUserMessages: ReadonlyArray<PendingUserMessage>,
  opening: OpeningRows | null,
  openingId: string | null,
  ctx: RenderedMessagesDisplayContext,
): ChatMessageModel[] {
  // Dispatch may be much later than the press. A pending copy keeps its
  // position among the messages already drawn while the host was opening.
  if (opening === null && openingId === null)
    return pendingUserMessages.map((message) =>
      renderPendingUserMessage(message, ctx),
    );
  const timestamps = new Map<string, number>();
  if (opening !== null) {
    for (const row of opening.followUps)
      timestamps.set(row.messageId, row.timestamp);
  }
  const rows = pendingUserMessages.map((message) => {
    // The host can edit the queued prompt while the local copy still has
    // its original text and attachments.
    if (message.messageId === openingId)
      return renderUnstoredUserRow(opening?.message ?? message, null, ctx);
    const timestamp = timestamps.get(message.messageId);
    return renderPendingUserMessage(
      timestamp === undefined ? message : { ...message, timestamp },
      ctx,
    );
  });
  if (opening === null) return rows;
  const drawn = new Set(rows.map((row) => row.id));
  const undrawn = [
    ...(drawn.has(opening.message.messageId)
      ? []
      : [renderUnstoredUserRow(opening.message, null, ctx)]),
    ...opening.followUps
      .filter((message) => !drawn.has(message.messageId))
      .map((message) => renderUnstoredUserRow(message, "Sending", ctx)),
  ];
  return undrawn.length === 0 ? rows : [...rows, ...undrawn];
}

/**
 * This device's copy of a send: "Sending" until the host acknowledges it,
 * then waiting for the bot like the host's own queued copy, until the stored
 * message replaces it. The receipt is the row's own, so nothing that retires
 * the accepted record can turn it back to "Sending".
 */
function renderPendingUserMessage(
  message: PendingUserMessage,
  ctx: RenderedMessagesDisplayContext,
): ChatMessageModel {
  return renderUnstoredUserRow(
    message,
    message.hostAcknowledged ? WAITING_STATUS_LABEL : "Sending",
    ctx,
  );
}

/**
 * A person's message sent while a turn ran and not delivered yet, drawn as
 * the sent message it is. Once the host has it - its own queue item, or this
 * device's queue echo of a send it has answered - its label says it waits for
 * the bot; until then, "Sending". One the host holds for the next turn while
 * `turnRunning` also names its queue item (`waitingForTurn`). None for a
 * payload that is not a typed message.
 */
function renderWaitingPersonSend(
  item: OpenChatQueuedPromptItem,
  unansweredSendIds: ReadonlySet<string>,
  turnRunning: boolean,
  ctx: RenderedMessagesDisplayContext,
): ChatMessageModel[] {
  const message = item.message;
  if (message.kind === "external") {
    const row = renderUserMessage(
      {
        role: "user",
        messageId: item.messageId,
        sender: item.sender,
        message,
        timestamp: item.createdAt,
        sessionAnchor: null,
      },
      ctx,
      null,
    );
    return [
      {
        ...row,
        persistentMessageId: null,
        queuedPrompt: true,
        ...(item.status === "paused" ? { heldOutside: true } : {}),
      },
    ];
  }
  if (message.kind !== "user") return [];
  const row = renderUnstoredUserRow(
    {
      messageId: item.messageId,
      content: message.content,
      attachments: [
        ...buildAttachmentsFromJSONContent(message.content),
        ...message.browserAnnotations,
      ],
      settings: item.settings,
      timestamp: item.createdAt,
      sender: item.sender,
    },
    awaitsHostAnswer(item, unansweredSendIds)
      ? "Sending"
      : WAITING_STATUS_LABEL,
    ctx,
  );
  return [
    {
      ...row,
      queuedPrompt: true,
      ...(turnRunning && waitsForNextTurn(item)
        ? { waitingForTurn: { queueItemId: item.queueItemId } }
        : {}),
    },
  ];
}

/**
 * The host holds the message for the next turn rather than steering it into
 * the running one: a plain send, or a steer it turned down. This device's
 * own echo is not the host's item yet, and a copy kept on screen after the
 * host removed it (`isDrainingQueueItem`) is no longer in its queue.
 */
function waitsForNextTurn(item: OpenChatQueuedPromptItem): boolean {
  return (
    optimisticQueuedItemClientActionId(item.queueItemId) === null &&
    !isDrainingQueueItem(item) &&
    item.delivery === "next_turn" &&
    (item.status === "pending" || item.status === "fallback")
  );
}

/** This device's queue echo of a send the host has not answered yet. */
function awaitsHostAnswer(
  item: OpenChatQueuedPromptItem,
  unansweredSendIds: ReadonlySet<string>,
): boolean {
  const clientActionId = optimisticQueuedItemClientActionId(item.queueItemId);
  return clientActionId !== null && unansweredSendIds.has(clientActionId);
}

/** A message of a new task's opening, drawn before its chat has it. */
export type OpeningUserRow = Pick<
  PendingUserMessage,
  "messageId" | "content" | "attachments" | "settings" | "timestamp" | "sender"
>;

/** A new task's first message and the messages queued behind it. */
export interface OpeningRows {
  readonly message: OpeningUserRow;
  readonly followUps: ReadonlyArray<OpeningUserRow>;
}

/**
 * A user row the host has stored no message for yet: a local copy
 * ("Sending"), a message in the host's queue (`WAITING_STATUS_LABEL`), or a
 * new task's first message, drawn as sent (`null`).
 */
function renderUnstoredUserRow(
  message: Pick<
    PendingUserMessage,
    "messageId" | "content" | "attachments" | "timestamp"
  > & {
    readonly settings: PendingUserMessage["settings"] | null;
    readonly sender: OpenChatQueuedPromptItem["sender"];
  },
  statusLabel: "Sending" | typeof WAITING_STATUS_LABEL | null,
  ctx: RenderedMessagesDisplayContext,
): ChatMessageModel {
  const text = extractPlainTextFromComposerJSONContent(message.content);
  return {
    // Key by `messageId` (not `clientActionId`) so a pending/seeded message and
    // its persisted counterpart share a row key - the snapshot reconciliation
    // then updates the row in place instead of remounting it (no flicker).
    id: message.messageId,
    role: "user",
    content: text,
    segments:
      text.length > 0
        ? [
            {
              id: `${message.messageId}:text`,
              kind: "text",
              markdown: text,
              isStreaming: false,
            },
          ]
        : [],
    structuredContent: message.content,
    attachments: message.attachments,
    browserAnnotations: message.attachments.filter(
      (attachment) => attachment.kind === "browser-annotation",
    ),
    settings: message.settings,
    createdAt: message.timestamp,
    completedAt: null,
    stopped: null,
    persistentMessageId: null,
    senderLabel: ctx.resolveUserSenderLabel(message.sender),
    ...senderAvatarField(ctx.resolveUserSenderAvatarUrl(message.sender)),
    ...senderUserIdField(ctx.resolveUserSenderId?.(message.sender) ?? null),
    assistantMeta: null,
    statusLabel,
    agentSenderInfo: agentSenderInfoFromSender(message.sender),
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

function renderLiveAssistant(
  input: RenderLiveAssistantInput,
): ReadonlyArray<ChatMessageModel> {
  const liveAssistant = input.liveAssistant;
  if (liveAssistant === null) return [];
  // The live row merges INTO a persisted turn (rendered there) when one already
  // shares its turnId; in that case it isn't rendered standalone here.
  if (input.mergesIntoPersisted) {
    return [];
  }
  const acc: AssistantTurnAccumulator = {
    messageId: transientLiveAssistantMessageId(liveAssistant.turnId),
    turnMessageIds: null,
    sendRecordIds: null,
    sendRecordIndexedBlocks: 0,
    // The live row always has a real turn id - it is what the host is
    // streaming against - so no `ts:` synthetic can reach here.
    turnId: liveAssistant.turnId,
    sender: liveAssistant.sender,
    startedAt: liveAssistant.startedAt,
    timestamp: liveAssistant.timestamp,
    // A standalone live row owns its list from the start: it is built fresh
    // here each pass and never aliases a persisted record.
    blocks: [...liveAssistant.blocks],
    blocksOwned: true,
    signatureParts: [
      `live:${liveAssistant.blocksVersion}:${identityToken(liveAssistant.blocks)}:images:${liveAssistant.imageResolutionsVersion}`,
    ],
    profileLabel:
      input.profileLabelsByTurnKey.get(liveAssistant.turnId) ?? null,
    reasoningEffort: liveAssistant.reasoningEffort,
    serviceTier: liveAssistant.serviceTier,
    // Same reasoning as `costUsd` below, and the same for the same structural
    // reason: the live row is built from `LiveAssistantMessage`, which mirrors
    // the turn's SETTINGS. The credential a spawn used is a host-recorded fact
    // that only reaches the persisted record, so it surfaces when this turn
    // re-renders through that path rather than being guessed here.
    envCredentialVar: null,
    // A live turn has no final cost yet; it surfaces once the turn completes
    // and re-renders via the persisted path. The live footer is suppressed.
    costUsd: null,
    costEstimated: false,
    // An announcement, like a reply's options, is a host-written record,
    // never a streamed turn.
    announcement: null,
    options: null,
    question: null,
    surface: null,
    feedbackDraft: null,
    repliesTo: null,
    blockOwners: null,
    imageResolutions: new Map(),
    imageCardsByHash: new Map(),
  };
  addLiveAssistantImageProjection(acc, liveAssistant);
  return renderAssistantTurnRows({
    connectorCards: input.connectorCards,
    first: input.first,
    acc,
    hideMovedEnding: false,
    turnKey: liveAssistant.turnId,
    checkpointView: input.checkpointViews.get(liveAssistant.turnId) ?? null,
    // Live turn is by definition still streaming — hold back the group.
    turnComplete: false,
    retryTurnEnded: false,
    showCompletionFooter: true,
    // Unused while `turnComplete` is false; keep the input total and explicit.
    completedAt: liveAssistant.timestamp,
    // Track the host's run state exactly: a live row lingering for one frame
    // after the turn completes (runStatus idle) must not show a spinner.
    runState: input.activeRunState,
    // Scoped to the live attempt's own start: a steer continuation reuses the
    // turnId, and an earlier attempt's user-wait must not subtract from an
    // elapsed measured from this attempt's start.
    pause: pauseScopedToWindow(
      input.turnPauseAccounting.get(liveAssistant.turnId) ?? NO_TURN_PAUSE,
      liveAssistant.startedAt,
    ),
    // A live turn is never `turnComplete`, so `withTurnCompletion` never stamps
    // this - the persisted re-render (once the `turn.stopped` event lands)
    // owns the stopped marker.
    stopped: null,
    userMessagesById: input.userMessagesById,
    // Anchor on the turn-start (mirrors `ChatActiveTurn.startedAt`, set once at
    // turn-start) so the live row sorts at the same `createdAt` the persisted
    // form will use post-swap - prevents a sort-position jump at
    // live→persisted reconciliation.
    rowAnchorAt: liveAssistant.startedAt,
    elapsedStartedAt: liveAssistant.startedAt,
    ctx: input.ctx,
    epicId: input.epicId,
    chatId: input.chatId,
  }).map((message) =>
    message.role === "assistant"
      ? { ...message, statusLabel: "Streaming" }
      : message,
  );
}

/**
 * Synthesizes the trailing pending-assistant row for the pre-turn window - when
 * the host's `runStatus` is `running`/`stopping` but no assistant turn has
 * materialized yet. Returns `[]` once any in-progress assistant row exists (the
 * live row or a persisted active turn already carries the indicator) or when
 * the chat is idle. It uses the active turn id when available, falling back to
 * `LIVE_ASSISTANT_ROW_ID` only for the short window before the turn id lands.
 */
function renderPendingRunIndicator(input: {
  readonly activeRunState: ChatMessageRunState | null;
  readonly activeTurnId: string | null;
  /**
   * The turn's real wall-clock start, or `null` in the short window before a
   * turn id (and so a turn) exists. `createdAt` below cannot serve as one:
   * it is a list anchor, so the elapsed timer would measure from the previous
   * row's position rather than from when the turn actually began.
   */
  readonly activeTurnStartedAt: number | null;
  readonly activeTurnMeta: AssistantTurnMeta | null;
  readonly turnPauseAccounting: ReadonlyMap<string, TurnPauseAccounting>;
  readonly rendered: ReadonlyArray<ChatMessageModel>;
}): ReadonlyArray<ChatMessageModel> {
  const {
    activeRunState,
    activeTurnId,
    activeTurnStartedAt,
    activeTurnMeta,
    turnPauseAccounting,
    rendered,
  } = input;
  if (activeRunState === null) return [];
  if (transcriptShowsWorkingRow(rendered)) return [];
  const latestCreatedAt = rendered.reduce(
    (max, message) => Math.max(max, message.createdAt),
    0,
  );
  const pause =
    activeTurnId === null
      ? NO_TURN_PAUSE
      : (turnPauseAccounting.get(activeTurnId) ?? NO_TURN_PAUSE);
  return [
    {
      id:
        activeTurnId === null
          ? LIVE_ASSISTANT_ROW_ID
          : assistantRowId(activeTurnId),
      role: "assistant",
      content: "",
      segments: [],
      structuredContent: null,
      attachments: NO_ATTACHMENTS,
      settings: null,
      // A list anchor, not an instant: it exists to sort this row last. The
      // turn's real start rides `elapsedStartedAt` beside it, which is what
      // the elapsed timer measures from.
      createdAt: latestCreatedAt + 1,
      ...(activeTurnStartedAt === null
        ? {}
        : { elapsedStartedAt: activeTurnStartedAt }),
      completedAt: null,
      stopped: null,
      pausedDurationMs: pause.pausedDurationMs,
      pausedSinceMs: pause.pausedSinceMs,
      persistentMessageId: null,
      senderLabel: null,
      assistantMeta: activeTurnMeta,
      statusLabel: "Streaming",
      runState: activeRunState,
      agentSenderInfo: null,
      agentMessage: null,
      sessionAnchor: null,
      steerBadge: null,
    },
  ];
}

/**
 * A Stop can settle during the accepted pre-turn setup window, before either
 * the snapshot or live stream has materialized an assistant record. The
 * durable event must still own a transcript boundary; otherwise the pending
 * "Stopping…" row disappears at idle and leaves the user message unanswered.
 *
 * Existing assistant/live records remain the authoritative render path. A
 * retained triggering-user id anchors the otherwise record-less event and
 * prevents append-only events from resurrecting turns removed by a branch
 * edit. The active-turn guard preserves the snapshot-race contract: if the
 * event arrives while that turn is still active, keep rendering the
 * live/pending state until the snapshot clears it.
 */
function renderStoppedTurnsWithoutAssistantRecords(
  stoppedByTurnKey: ReadonlyMap<string, TurnStoppedEventInfo>,
  retainedTurnKeys: ReadonlySet<string>,
  activeTurnId: string | null,
  users: ReadonlyMap<string, OpenUserMessage | undefined>,
): ReadonlyArray<ChatMessageModel> {
  return [...stoppedByTurnKey.entries()]
    .filter(
      ([turnKey, stopped]) =>
        turnKey !== activeTurnId &&
        !retainedTurnKeys.has(turnKey) &&
        stopped.messageId !== null &&
        users.has(stopped.messageId),
    )
    .map(([turnKey, stopped]) => ({
      id: assistantRowId(turnKey),
      ...(stopped.messageId !== null &&
      users.get(stopped.messageId)?.message.kind === "external"
        ? {
            outsideInputs: {
              origins: undefined,
              byRow: new Map([
                [
                  assistantRowId(turnKey),
                  { outsideOnly: true, target: stopped.messageId },
                ],
              ]),
            },
          }
        : {}),
      role: "assistant",
      content: "",
      segments: [],
      structuredContent: null,
      attachments: NO_ATTACHMENTS,
      settings: null,
      createdAt: stopped.stoppedAt,
      completedAt: stopped.stoppedAt,
      stopped: {
        stoppedAt: stopped.stoppedAt,
        reason: stopped.reason,
        ...(stopped.earlierReply ? { earlierReply: true } : {}),
        turnHadOutput: false,
        turnReplySegments: [],
      },
      pausedDurationMs: 0,
      pausedSinceMs: null,
      persistentMessageId: null,
      senderLabel: null,
      assistantMeta: null,
      statusLabel: "Completed",
      runState: null,
      agentSenderInfo: null,
      agentMessage: null,
      sessionAnchor: null,
      steerBadge: null,
    }));
}

const NO_IMAGE_RESOLUTIONS: ReadonlyArray<AssistantMarkdownImageResolution> =
  [];

function objectArtifactInsertionIndex(
  ordered: ReadonlyArray<OpenContentBlock>,
  timestamp: number,
  sweep: boolean,
): number {
  // Older sweep cards carry the drain time rather than the write time.
  // Their last activity is the best available anchor in saved history.
  const legacySweep =
    sweep && ordered.every((candidate) => candidate.timestamp <= timestamp);
  let insertion = -1;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const candidate = ordered[index];
    const activity =
      candidate.type === "tool_call" ||
      candidate.type === "command" ||
      candidate.type === "file_change";
    // Tool and subagent completion advances timestamp past artifacts they created.
    const anchorTimestamp =
      candidate.type === "tool_call" || candidate.type === "subagent"
        ? (candidate.startedAt ?? candidate.timestamp)
        : candidate.timestamp;
    if (anchorTimestamp <= timestamp && (!legacySweep || activity)) {
      insertion = index + 1;
      break;
    }
  }
  if (insertion === -1) {
    const closingText = ordered.findLastIndex(
      (candidate) => candidate.type === "text",
    );
    insertion = closingText === -1 ? ordered.length : closingText;
  }
  while (
    ordered[insertion]?.type === "artifact_operation" &&
    ordered[insertion].timestamp <= timestamp
  )
    insertion += 1;
  return insertion;
}

/**
 * HTML and canvas create / update cards can be emitted after the turn's later
 * blocks (HTML ones at turn end), so they move back beside the activity that
 * wrote them, before the closing reply.
 */
function placeObjectArtifactCards(
  blocks: ReadonlyArray<OpenContentBlock>,
): ReadonlyArray<OpenContentBlock> {
  const ordered: OpenContentBlock[] = [];
  for (const block of blocks) {
    if (
      block.type !== "artifact_operation" ||
      block.operation === "delete" ||
      (block.kind !== "html" && block.kind !== "canvas")
    ) {
      ordered.push(block);
      continue;
    }
    const insertion = objectArtifactInsertionIndex(
      ordered,
      block.timestamp,
      block.blockId.startsWith("artifact-create-sweep:"),
    );
    ordered.splice(insertion, 0, block);
  }
  return ordered;
}

// A card can stand in for a call that the activity timeline hides. Attach
// the call before nesting or filtering, while these segments are still private.
function addressRepresentedCalls(rows: readonly MessageSegment[]): void {
  if (!rows.some((row) => row.kind === "subagent" || row.kind === "interview"))
    return;
  const cards = new Map<BlockKey, MessageSegment>();
  const questions = new Map<string, MessageSegment>();
  for (const row of rows) {
    if (row.kind === "subagent" && row.spawnToolCallId !== null)
      cards.set(blockKey(row.sourceMessageId, row.spawnToolCallId), row);
    if (row.kind !== "interview" || row.sourceMessageId === undefined) continue;
    const id = toolUseIdFromInterviewBlockId(row.id);
    if (id !== null) cards.set(blockKey(row.sourceMessageId, id), row);
    if (row.toolName !== null && isKnownInterviewDisplayToolName(row.toolName))
      questions.set(row.sourceMessageId, row);
  }
  attachRepresentedCalls(rows, cards, questions);
}

function attachRepresentedCalls(
  rows: readonly MessageSegment[],
  cards: ReadonlyMap<BlockKey, MessageSegment>,
  questions: ReadonlyMap<string, MessageSegment>,
): void {
  for (const row of rows) {
    if (row.kind !== "tool" || row.sourceMessageId === undefined) continue;
    const card =
      cards.get(segmentBlockKey(row)) ?? questions.get(row.sourceMessageId);
    if (
      !card ||
      (card.kind === "interview" &&
        !isKnownInterviewDisplayToolName(row.toolName))
    )
      continue;
    Object.assign(card, segmentSources(card, [row]));
  }
}

function buildAssistantSegments(
  blocks: ReadonlyArray<OpenContentBlock>,
  checkpointView: CheckpointManifestView | null,
  turnComplete: boolean,
  imageProjection: {
    readonly harnessId: string;
    readonly retryTurnEnded: boolean;
    readonly epicId: string;
    readonly chatId: string;
    readonly blockOwners: ReadonlyMap<OpenContentBlock, string> | null;
    readonly resolutions: ReadonlyMap<
      string,
      ReadonlyArray<AssistantMarkdownImageResolution>
    >;
    readonly imageCardsByHash: ReadonlyMap<string, ImageCards>;
    readonly rowIdByBlockId: ReadonlyMap<string, string>;
    readonly parentKey: ParentKey;
  },
): ReadonlyArray<MessageSegment> {
  const flat: MessageSegment[] = [];
  const targetsByResolutions = new Map<
    ReadonlyArray<AssistantMarkdownImageResolution>,
    ReadonlyMap<string, AssistantMarkdownImageTarget>
  >();
  const targetsFor = (
    resolutions: ReadonlyArray<AssistantMarkdownImageResolution>,
  ): ReadonlyMap<string, AssistantMarkdownImageTarget> => {
    const cached = targetsByResolutions.get(resolutions);
    if (cached !== undefined) return cached;
    const computed = deduplicatedAssistantImageTargets(
      imageProjection.imageCardsByHash,
      imageProjection.rowIdByBlockId,
      resolutions,
    );
    targetsByResolutions.set(resolutions, computed);
    return computed;
  };
  const withImageContext = (
    segment: MessageSegment,
    block: OpenContentBlock,
    sourceMessageId: string | undefined,
  ): MessageSegment => {
    if (
      segment.kind !== "text" &&
      !(segment.kind === "tool" && hasReplyImage(block))
    ) {
      return segment;
    }
    const key =
      imageProjection.blockOwners === null ? block.blockId : sourceMessageId;
    const all =
      key === undefined
        ? NO_IMAGE_RESOLUTIONS
        : (imageProjection.resolutions.get(key) ?? NO_IMAGE_RESOLUTIONS);
    // Text can record an unavailable remote source. Person replies have
    // their own HTTPS renderer, so they inherit local attachments only.
    const resolutions =
      segment.kind === "tool"
        ? all.filter(
            ({ entry }) => decodedLocalImageSource(entry.source) !== null,
          )
        : all;
    if (segment.kind === "tool" && resolutions.length === 0) {
      return segment;
    }
    return {
      ...segment,
      assistantImageContext: {
        sourceBlockId: block.blockId,
        epicId: imageProjection.epicId,
        chatId: imageProjection.chatId,
        resolutions,
        // A reply survives Focused projection even when its generation
        // card does not. Its image must stand on its own.
        deduplicatedTargetsBySource:
          segment.kind === "tool"
            ? NO_DEDUPLICATED_IMAGE_TARGETS
            : targetsFor(resolutions),
      },
    };
  };
  for (const block of placeObjectArtifactCards(blocks)) {
    const sourceMessageId = imageProjection.blockOwners?.get(block);
    if (
      block.type === "error" &&
      codexRetryVisibility(
        imageProjection.harnessId,
        block.code,
        imageProjection.retryTurnEnded,
      ) === "active"
    ) {
      const notice: MessageSegment = {
        id: block.blockId,
        kind: "provider_notice",
        status: "streaming",
        noticeKind: "harness_message",
        presentation: "retry",
        tone: "info",
        title: codexRetryTitle(block.message),
        message: null,
        details: [{ label: "Reported by Codex", value: block.message }],
        receipt: null,
        parentId: block.parentBlockId ?? null,
      };
      if (sourceMessageId !== undefined)
        setSegmentSource(notice, sourceMessageId);
      flat.push(notice);
      continue;
    }
    const segment = blockToSegment(block);
    if (segment === null) continue;
    if (sourceMessageId !== undefined)
      setSegmentSource(segment, sourceMessageId);
    flat.push(withImageContext(segment, block, sourceMessageId));
  }
  const { rows, eventRows } = dedupeAndFoldRequestRows(flat);
  if (imageProjection.blockOwners !== null) addressRepresentedCalls(rows);
  const nested = suppressRedundantResumeMarkers(
    nestSubagentChildren(rows, imageProjection.parentKey),
  );
  // Auth errors (`code: "auth"`) deliberately render as normal error segments:
  // suppressing them made a headless (A2A-triggered) auth failure completely
  // invisible after the transient re-auth banner cleared. Like rate-limit
  // errors, the transcript row and the composer banner now coexist.
  const visible = suppressEditToolCalls(suppressSubagentSpawnToolCalls(nested));
  // The card's merged change rides on the `artifact_operation` block itself
  // (set at emit from the turn's checkpoint builder), so no manifest enrichment
  // is needed for the card - it's available the moment the edit completes.
  return groupFileChangeRuns(visible, eventRows, checkpointView, turnComplete);
}

// Artifact rows for a turn's "Changes" group, from the manifest's tagged
// entries: one row per markdown or file artifact, and one bundle per html or
// canvas artifact holding each of its changed files with its merged
// before/after hashes for a click → diff.
function artifactChangeEntriesFromManifest(
  manifest: TurnCheckpointManifest,
): ReadonlyArray<ArtifactChangeEntry> {
  const rows = manifest.entries.flatMap((entry): ArtifactChangeRow[] => {
    if (!entry.artifact) return [];
    // A net-zero artifact (touched but left byte-identical this turn) is not a
    // change - drop it so the "Changes" group matches the Undo modal / restore,
    // mirroring the equal-hash drop the file side does in mergeFileChangesByPath.
    if (isNoOpCheckpointEntry(entry)) return [];
    return [
      {
        artifactId: entry.artifact.artifactId,
        artifactKind: entry.artifact.kind,
        title: entry.artifact.title,
        operation: entry.operation,
        filePath: entry.filePath,
        beforeHash: entry.beforeHash,
        afterHash: entry.afterHash,
      },
    ];
  });
  return groupArtifactFolderChanges(rows, (row) => ({
    artifactId: row.artifactId,
    kind: row.artifactKind,
    title: row.title,
  }));
}

function isSubagentChildSegment(
  segment: MessageSegment,
): segment is SubagentChildSegment {
  // artifact_operation is intentionally excluded — artifact cards stay
  // top-level (see the BLOCK_HANDLERS["artifact_operation"] handler). A nested
  // subagent (fan-out at any depth) IS eligible - see nestSubagentChildren.
  // provider_notice IS eligible too - a notice on a subagent's own thread
  // nests under that card instead of interrupting the top-level transcript;
  // one with no matching parent (or none) falls through to topLevel below.
  // text / reasoning / error are the subagent's own conversation: left
  // top-level they would render flat, in the parent agent's voice (the
  // Codex/OpenCode import leak). Image-generation cards stay top-level: they
  // are the turn's prominent outcome, not a step of the subagent's work.
  return (
    (segment.kind === "tool" && segment.toolName !== "image_generation") ||
    segment.kind === "file_change" ||
    segment.kind === "command" ||
    segment.kind === "subagent" ||
    segment.kind === "provider_notice" ||
    segment.kind === "text" ||
    segment.kind === "reasoning" ||
    segment.kind === "error"
  );
}

/** A child-eligible segment's owner, normalizing the absent key to null. */
function subagentChildParentId(segment: SubagentChildSegment): string | null {
  return segment.parentId ?? null;
}

/**
 * The card-parent predicate: a segment draws a card when some block NAMES it
 * as its parent - never by tool name. A `subagent` block is one by
 * construction; a `tool` row becomes one when it owns parented children, which
 * is how a model-invoked `Skill` fork arrives on import (its sidechain is
 * parented to the `Skill` tool-use id, not to a subagent block). Without this
 * those children would name a plain tool row that never draws them, and fall
 * back to the top level - flat, in the parent agent's voice.
 */
function withToolCardParents(
  flat: ReadonlyArray<MessageSegment>,
  parentKey: ParentKey,
): ReadonlyArray<MessageSegment> {
  const ownerIds = new Set<BlockKey>();
  for (const segment of flat) {
    if (!isSubagentChildSegment(segment)) continue;
    const parentId = subagentChildParentId(segment);
    if (parentId === null) continue;
    const owner = parentKey(segment.sourceMessageId, parentId);
    if (owner !== undefined) ownerIds.add(owner);
  }
  if (ownerIds.size === 0) return flat;
  let promoted = false;
  // The tool's own failure has no place in a card header, so it rides as the
  // LAST entry of the card's conversation instead of being dropped - appended
  // after every block, since children bucket in flat order.
  const failures: MessageSegment[] = [];
  const out: MessageSegment[] = [];
  for (const segment of flat) {
    if (segment.kind !== "tool" || !ownerIds.has(segmentBlockKey(segment))) {
      out.push(segment);
      continue;
    }
    promoted = true;
    const failure = toolCardFailure(segment);
    if (failure !== null) failures.push(failure);
    out.push(toolCardParent(segment));
  }
  return promoted ? [...out, ...failures] : flat;
}

/**
 * A tool row re-cast as the card its children draw in. The row's identity is
 * kept (same id, so jump-to-block and find still address it), the tool name is
 * the card's name and its input summary the task. It has no spawn tool call of
 * its own to suppress - it IS the row.
 */
function toolCardParent(tool: ToolSegment): SubagentSegment {
  return {
    ...segmentSources(tool, []),
    id: tool.id,
    kind: "subagent",
    toolImageResults: tool.imageResults,
    name: tool.toolName,
    agentType: null,
    task: tool.inputSummary,
    progressUpdates: [],
    result: null,
    isStreaming: tool.isStreaming,
    endState: tool.endState,
    stopped: tool.stopped,
    startedAt: tool.startedAt,
    durationMs: tool.durationMs,
    spawnToolCallId: null,
    parentId: tool.parentId,
    workflowMeta: null,
    children: [],
  };
}

function toolCardFailure(tool: ToolSegment): MessageSegment | null {
  if (tool.stopped || tool.error === null || tool.error.length === 0) {
    return null;
  }
  return {
    ...(tool.sourceMessageId === undefined
      ? {}
      : { sourceMessageId: tool.sourceMessageId }),
    id: `${tool.id}:error`,
    kind: "error",
    message: tool.error,
    recoverable: false,
    code: null,
    failure: null,
    // The tool row keeps when the call started, not when its error landed;
    // its start is not the failure time, so the report carries none.
    hostTimestamp: null,
    parentId: tool.id,
  };
}

/**
 * Fold subagent-owned segments into the `children` of their owning subagent
 * segment so the renderer nests them under that block - RECURSIVELY, since a
 * nested agent can itself own further nested agents (any spawn depth).
 * Segments whose `parentId` matches a known subagent segment (top-level OR
 * already-nested) are removed from the top-level flow; everything else -
 * including a subagent-owned segment whose `parentId` matches no block (the
 * subagent.started that owned it was dropped) - stays top-level rather than
 * being silently lost. Order is preserved at every level.
 */
function nestSubagentChildren(
  input: ReadonlyArray<MessageSegment>,
  parentKey: ParentKey,
): ReadonlyArray<MessageSegment> {
  const flat = withToolCardParents(input, parentKey);
  const subagentSegmentsById = new Map<BlockKey, SubagentSegment>();
  for (const segment of flat) {
    if (segment.kind === "subagent")
      subagentSegmentsById.set(segmentBlockKey(segment), segment);
  }
  if (subagentSegmentsById.size === 0) return flat;

  const childrenByParent = new Map<BlockKey, SubagentChildSegment[]>();
  const topLevel: MessageSegment[] = [];
  for (const segment of flat) {
    if (isSubagentChildSegment(segment)) {
      const parentId = subagentChildParentId(segment);
      const key =
        parentId === null
          ? undefined
          : parentKey(segment.sourceMessageId, parentId);
      if (key !== undefined && subagentSegmentsById.has(key)) {
        const bucket = childrenByParent.get(key);
        if (bucket) bucket.push(segment);
        else childrenByParent.set(key, [segment]);
        continue;
      }
    }
    topLevel.push(segment);
  }
  if (childrenByParent.size === 0) return flat;

  // A parentId cycle (host invariants rule it out, but a malformed/replayed
  // chain must never hang OR disappear) buckets every member under some other
  // member's children, so none of them ever lands in `topLevel` for
  // `resolveSubagentChildren`'s ancestor guard to run on - the whole island
  // would otherwise vanish silently. Walk reachability from the real
  // top-level subagents first, then surface any subagent left unreached as
  // its own top-level fallback.
  const reached = new Set<BlockKey>();
  const markReached = (id: BlockKey): void => {
    if (reached.has(id)) return;
    reached.add(id);
    for (const child of childrenByParent.get(id) ?? []) {
      if (child.kind === "subagent") markReached(segmentBlockKey(child));
    }
  };
  for (const segment of topLevel) {
    if (segment.kind === "subagent") markReached(segmentBlockKey(segment));
  }
  const fallback = [...subagentSegmentsById.entries()].flatMap(
    ([id, segment]) => (reached.has(id) ? [] : [segment]),
  );

  const resolve = (segment: MessageSegment): MessageSegment =>
    segment.kind === "subagent"
      ? resolveSubagentChildren(segment, childrenByParent, new Set())
      : segment;
  return [...topLevel, ...fallback].map(resolve);
}

/**
 * Recursively resolve one subagent segment's `children`, descending into any
 * nested subagent children to resolve THEIR children too. `ancestors` guards
 * against a `parentId` cycle (which the host invariants rule out, but a
 * malformed/replayed chain must never hang the renderer) - a segment already
 * on the ancestor path is left with whatever children it already has instead
 * of recursing again.
 */
function resolveSubagentChildren(
  segment: SubagentSegment,
  childrenByParent: ReadonlyMap<BlockKey, ReadonlyArray<SubagentChildSegment>>,
  ancestors: ReadonlySet<BlockKey>,
): SubagentSegment {
  const key = segmentBlockKey(segment);
  if (ancestors.has(key)) return segment;
  const rawChildren = childrenByParent.get(key);
  if (rawChildren === undefined) return segment;
  const nextAncestors = new Set(ancestors).add(key);
  const resolvedChildren = rawChildren.map((child) =>
    child.kind === "subagent"
      ? resolveSubagentChildren(child, childrenByParent, nextAncestors)
      : child,
  );
  return { ...segment, children: coalesceSubagentChildren(resolvedChildren) };
}

/**
 * Prepare a subagent's nested activity for display: drop raw edit tool_calls
 * superseded by their file_change card, then collapse repeated edits to the
 * same file into one row (first edit's pre-state -> last edit's post-state, the
 * net diff) using the same `mergeFileChangesByPath` that powers the top-level
 * "Changes" block.
 *
 * The card draws its children as ONE ordered list, so the collapse runs within
 * each contiguous run of activity (tool, file change, command) and never across
 * anything else - the subagent's prose, a notice, a nested card. Merging across
 * those would pull a later edit above the text that preceded it. A card with no
 * such entries is one run, so it coalesces exactly as before. The turn-level
 * "Changes" group still merges every edit of the turn.
 */
function coalesceSubagentChildren(
  children: ReadonlyArray<SubagentChildSegment>,
): ReadonlyArray<SubagentChildSegment> {
  const out: SubagentChildSegment[] = [];
  let run: SubagentChildSegment[] = [];
  for (const segment of suppressEditToolCalls(children)) {
    if (
      segment.kind === "tool" ||
      segment.kind === "file_change" ||
      segment.kind === "command"
    ) {
      run.push(segment);
      continue;
    }
    out.push(...coalesceSubagentActivityRun(run), segment);
    run = [];
  }
  out.push(...coalesceSubagentActivityRun(run));
  return out;
}

/**
 * One contiguous activity run of a card: tool calls and denied/failed edits
 * keep their order and position; the merged file rows land where the run's
 * first real edit appeared.
 */
function coalesceSubagentActivityRun(
  run: ReadonlyArray<SubagentChildSegment>,
): ReadonlyArray<SubagentChildSegment> {
  const realChanges = run.filter(
    (segment): segment is FileChangeSegment =>
      segment.kind === "file_change" && isRealFileChange(segment),
  );
  if (realChanges.length <= 1) return run;

  const merged = mergeFileChangesByPath(realChanges);
  let inserted = false;
  const out: SubagentChildSegment[] = [];
  for (const segment of run) {
    if (segment.kind === "file_change" && isRealFileChange(segment)) {
      if (!inserted) {
        out.push(...merged);
        inserted = true;
      }
      continue;
    }
    out.push(segment);
  }
  return out;
}

/**
 * Drop `tool` segments that a sibling segment has superseded - shared by the
 * file-edit and sub-agent-spawn suppression policies so both apply the identical
 * rule. `shouldDrop` decides per tool-call id. Operates on whatever segment list
 * it is given (the top level, or a sub-agent's nested children).
 */
function rejectToolSegments<T extends MessageSegment>(
  segments: ReadonlyArray<T>,
  shouldDrop: (tool: ToolSegment) => boolean,
): ReadonlyArray<T> {
  return segments.filter(
    (segment) => segment.kind !== "tool" || !shouldDrop(segment),
  );
}

/**
 * When a backgrounded command/monitor/subagent settles while its own turn is
 * still streaming, the host appends the resume trigger right after that
 * block's own segment (see chat-session-manager.ts
 * `appendAutonomousResumeNotificationToActiveTurn`). With nothing else
 * streamed in between, the "X completed" marker lands directly under the
 * card that already shows its own completed status - pure duplication. Drop
 * a trigger whose blockId is the immediately preceding segment.
 *
 * Must run on the post-`nestSubagentChildren` (visible) order, not the raw
 * flat block order: a subagent's own trigger's `blockId` targets the
 * subagent segment itself, but in raw order the block right before the
 * trigger is often the subagent's *last child* (its own activity streamed
 * after the subagent block started). Comparing against that child would
 * never match the subagent's id, so the redundant marker would leak through
 * under the parent card the user actually sees. A resume segment left with
 * zero triggers is removed outright.
 */
function suppressRedundantResumeMarkers(
  nested: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  return nested.flatMap((segment, index): MessageSegment[] => {
    if (segment.kind !== "autonomous_resume" || index === 0) return [segment];
    const previous = nested[index - 1];
    const previousKey = segmentBlockKey(previous);
    const triggers = segment.triggers.filter(
      (trigger) =>
        trigger.kind === "wakeup" ||
        blockKey(segment.sourceMessageId, trigger.blockId) !== previousKey,
    );
    if (triggers.length === segment.triggers.length) return [segment];
    if (triggers.length === 0) return [];
    return [{ ...segment, triggers }];
  });
}

/**
 * A file-edit tool produces both a `tool_call` block (the raw Edit/Write/
 * apply_patch invocation) and a `file_change` block (the rendered diff /
 * status). We surface the edit through the `file_change` only - uniform across
 * harnesses (Codex never emits the tool_call) and avoids showing the same edit
 * twice. The coordinator names the file_change block `${toolCallId}:...`, so a
 * tool_call is dropped when some file_change's id is prefixed by it.
 */
function suppressEditToolCalls<T extends MessageSegment>(
  flat: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const changes = flat.filter((segment) => segment.kind === "file_change");
  if (changes.length === 0) return flat;
  return rejectToolSegments(flat, (tool) => {
    const edit = changes.find(
      (change) =>
        change.sourceMessageId === tool.sourceMessageId &&
        change.id.startsWith(`${tool.id}:`),
    );
    if (!edit) return false;
    Object.assign(edit, segmentSources(edit, [tool]));
    return true;
  });
}

/**
 * Claude's `Task`/`Agent` spawn tool surfaces BOTH a `tool_call` block (the raw
 * spawn invocation) and a `subagent` block (the card). We surface the spawn
 * through the card only - the same policy `suppressEditToolCalls` applies to
 * file-edit tool calls, and parity with Codex/OpenCode which emit no separate
 * spawn tool call. The subagent block carries its spawning tool_call id as
 * `spawnToolCallId`, so a tool segment owning that id is dropped at ANY nesting
 * depth: a nested agent's own spawning tool call is a sibling inside its
 * PARENT's children (both carry the parent's `parentId`), so both the id
 * collection and the drop must walk the already-folded tree, not just the top
 * level and one level of children. Only suppresses when the card actually
 * renders (a non-rendering subagent leaves no segment, so its spawn tool stays
 * visible as the lone signal).
 */
function suppressSubagentSpawnToolCalls(
  flat: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  const spawnToolCallIds = collectSpawnToolCallIds(flat);
  if (spawnToolCallIds.size === 0) return flat;
  const shouldDrop = (tool: ToolSegment): boolean =>
    spawnToolCallIds.has(segmentBlockKey(tool));
  return dropSpawnToolCallsRecursively(flat, shouldDrop);
}

function collectSpawnToolCallIds(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlySet<BlockKey> {
  const ids = new Set<BlockKey>();
  for (const segment of segments) {
    if (segment.kind !== "subagent") continue;
    if (segment.spawnToolCallId !== null)
      ids.add(blockKey(segment.sourceMessageId, segment.spawnToolCallId));
    for (const id of collectSpawnToolCallIds(segment.children)) ids.add(id);
  }
  return ids;
}

function dropSpawnToolCallsRecursively<T extends MessageSegment>(
  flat: ReadonlyArray<T>,
  shouldDrop: (tool: ToolSegment) => boolean,
): ReadonlyArray<T> {
  return rejectToolSegments(flat, shouldDrop).map((segment) =>
    segment.kind === "subagent" && segment.children.length > 0
      ? {
          ...segment,
          children: dropSpawnToolCallsRecursively(segment.children, shouldDrop),
        }
      : segment,
  );
}

interface ParsedCheckpointManifest {
  readonly turnId: string;
  readonly manifest: TurnCheckpointManifest;
}

interface CheckpointManifestView {
  readonly manifest: TurnCheckpointManifest;
  readonly hasLaterOverlappingChanges: boolean;
}

/**
 * The restore affordance's per-turn view, and the ONE derivation here that a
 * window can get wrong.
 *
 * `hasLaterOverlappingChanges` is a whole-history fact: it asks whether a LATER
 * checkpoint rewrites a file this one touches. Deriving it from `events` is
 * correct on the legacy line, where that array is the whole log, and wrong on
 * the windowed line, where it is whatever is hydrated - a span holding an old
 * turn but none of the later checkpoints concludes `false` and the restore
 * dialog silently drops its warning that later turns' files will also be
 * rewound. On an irreversible action.
 *
 * So the projection carries the answer per row and it wins here. The local
 * derivation is kept, not replaced, because it is still the only answer on the
 * legacy line - and it runs through the SHARED `overlappingCheckpointIds`, so
 * the two lines cannot reach different verdicts from the same input.
 *
 * Reading `=== true` rather than a truthy check is the row-context contract:
 * an ABSENT field is the projection declining to speak, not an assertion of
 * `false`, so absence falls through to the derivation below.
 *
 * Each turn's view is its LAST checkpoint, and only those are weighed against
 * each other - through the same `latestCheckpointPerTurn` the projection uses,
 * so a turn whose checkpoint was rewritten is not flagged by its own rewrite on
 * either line.
 */
function checkpointManifestViewsFromEvents(
  events: ReadonlyArray<OpenChatEvent>,
  contextByTurnKey: ReadonlyMap<string, TranscriptRowContext>,
): ReadonlyMap<string, CheckpointManifestView> {
  // Select from the RAW events, then parse what survived - see
  // `latestCheckpointPerTurn`. Parsing first drops an unreadable rewrite
  // before it can supersede anything, which would render this turn from the
  // manifest that rewrite replaced.
  const checkpoints = latestCheckpointPerTurn(
    events.filter((event) => event.type === "checkpoint.captured"),
    checkpointEventTurnKey,
  ).flatMap((event) => {
    const checkpoint = checkpointManifestFromEvent(event);
    return isParsedCheckpointManifest(checkpoint) ? [checkpoint] : [];
  });
  const overlapping = overlappingCheckpointIds(
    checkpoints.map((checkpoint) => checkpoint.manifest),
  );
  return new Map(
    checkpoints.map((checkpoint) => [
      checkpoint.turnId,
      {
        manifest: checkpoint.manifest,
        hasLaterOverlappingChanges:
          contextByTurnKey.get(checkpoint.turnId)
            ?.hasLaterOverlappingChanges === true ||
          overlapping.has(checkpoint.manifest.checkpointId),
      },
    ]),
  );
}

function checkpointManifestFromEvent(
  event: OpenChatEvent,
): ParsedCheckpointManifest | null {
  if (event.type !== "checkpoint.captured") return null;
  if (event.turnId === null || event.metadata === null) return null;
  const parsed = turnCheckpointManifestSchema.safeParse(event.metadata);
  if (!parsed.success) return null;
  return { turnId: event.turnId, manifest: parsed.data };
}

function isParsedCheckpointManifest(
  value: ParsedCheckpointManifest | null,
): value is ParsedCheckpointManifest {
  return value !== null;
}

function groupFileChangeRuns(
  visible: ReadonlyArray<MessageSegment>,
  eventRows: ReadonlyArray<MessageSegment>,
  checkpointView: CheckpointManifestView | null,
  turnComplete: boolean,
): ReadonlyArray<MessageSegment> {
  if (!turnComplete) return visible;
  // The nested display puts a child's later edits at its spawn point.
  const files = eventRows.filter((segment) => segment.kind === "file_change");
  // The file_change rows stay inline (as the per-edit activity); the aggregated
  // "Changes" block is appended in addition. Only *actual* changes are grouped
  // - denied/failed edits never changed the file, so they're not counted as
  // changes (they still show inline with their status). Repeated edits to the
  // same file are merged into a single row whose diff spans the first edit's
  // pre-state to the last edit's post-state.
  const realChanges = mergeFileChangesByPath(files.filter(isRealFileChange));
  if (realChanges.length === 0) return visible;
  return [
    ...visible,
    {
      id: `${realChanges[0].id}:group`,
      kind: "file_change_group",
      files: realChanges,
      artifacts: [],
      checkpointManifest: checkpointView?.manifest ?? null,
      hasLaterOverlappingChanges:
        checkpointView?.hasLaterOverlappingChanges ?? false,
    },
  ];
}

// A steer splits inline edits across rows, but the checkpoint describes the
// entire turn. Attach its artifacts once, before any empty trailing boundary.
function withTurnArtifacts(
  rows: ReadonlyArray<ChatMessageModel>,
  lastAssistantIndex: number,
  checkpoint: CheckpointManifestView | null,
): ReadonlyArray<ChatMessageModel> {
  if (checkpoint === null) return rows;
  const artifacts = artifactChangeEntriesFromManifest(checkpoint.manifest);
  if (artifacts.length === 0) return rows;
  const lastContent = rows.findLastIndex(
    (row) => row.role === "assistant" && row.segments.length > 0,
  );
  const index = lastContent < 0 ? lastAssistantIndex : lastContent;
  const row = rows[index];
  const segments = [...row.segments];
  const group = segments.at(-1);
  if (group?.kind === "file_change_group") {
    segments[segments.length - 1] = { ...group, artifacts };
  } else {
    segments.push({
      id: `${checkpoint.manifest.checkpointId}:group`,
      kind: "file_change_group",
      files: [],
      artifacts,
      checkpointManifest: checkpoint.manifest,
      hasLaterOverlappingChanges: checkpoint.hasLaterOverlappingChanges,
    });
  }
  return rows.map((item, i) => (i === index ? { ...item, segments } : item));
}

function mergeFileChangesByPath(
  files: ReadonlyArray<FileChangeSegment>,
): ReadonlyArray<FileChangeSegment> {
  const order: string[] = [];
  const byPath = new Map<string, FileChangeSegment>();
  for (const file of files) {
    const existing = byPath.get(file.filePath);
    if (existing === undefined) {
      order.push(file.filePath);
      byPath.set(file.filePath, file);
      continue;
    }
    byPath.set(file.filePath, {
      ...file,
      ...segmentSources(file, [existing]),
      id: `${existing.id}+${file.id}`,
      // The merged row spans the path's earliest before → latest after (the
      // `...file` spread already carries `afterHash`); keep the first snapshot's
      // `beforeHash` so an expand reconstructs the full first→last diff.
      beforeHash: existing.beforeHash,
      // Approximate the merged counts by summing the per-edit counts. The exact
      // net diff is recomputed from content when the row is expanded; the
      // collapsed header only needs an indicative magnitude.
      additions: existing.additions + file.additions,
      deletions: existing.deletions + file.deletions,
      sourceBlockIds: mergeSnapshotSourceBlockIds(
        existing.sourceBlockIds,
        file.sourceBlockIds,
      ),
      isStreaming: existing.isStreaming || file.isStreaming,
      // The merged row shows the path's FINAL outcome, so the later edit's
      // end-state wins (the `...file` spread already carries it; stated
      // explicitly here alongside isStreaming so the merge rule is unambiguous).
      endState: file.endState,
    });
  }
  return order.flatMap((path) => {
    const merged = byPath.get(path);
    if (merged === undefined) return [];
    // Net no-op (edited back to the original, or created-then-deleted): the
    // content-addressed endpoints match, so drop the row from the "Changes"
    // group. Equal hashes (incl. both null) ⇒ identical content.
    return merged.beforeHash === merged.afterHash ? [] : [merged];
  });
}

/**
 * True when the file was actually changed (so it belongs in the aggregated
 * "Changes" block). "denied" / "capture_failed" edits never touched the file
 * and stay inline with their status instead.
 */
function isRealFileChange(segment: FileChangeSegment): boolean {
  return segment.reason !== "denied" && segment.reason !== "capture_failed";
}

// Surface the terminal `interrupted`/`superseded` status to action segments so
// they render a neutral "stopped"/"superseded" badge instead of a spinner (the
// turn ended before the block's own completion event arrived). The normal
// streaming/completed/errored lifecycle carries no end-state. Exhaustive switch
// (no default): adding a new block status fails to compile here until it is
// explicitly classified, so a new terminal state can't silently render nothing.
function segmentEndState(status: OpenContentBlock["status"]): SegmentEndState {
  switch (status) {
    case "interrupted":
    case "superseded":
      return status;
    case "streaming":
    case "completed":
    case "errored":
      return null;
  }
}

/**
 * Total run duration of a finished action block: its immutable `startedAt` (the
 * first event) to its `timestamp` (completion). Only a cleanly COMPLETED block
 * has a meaningful total - a force-finalized (interrupted/superseded) or errored
 * block's `timestamp` is the turn-end, not the real finish, so it returns null
 * and the end-state badge conveys the outcome instead. Null while streaming or
 * for blocks persisted before `startedAt` existed. Shared by the reasoning and
 * sub-agent handlers so their duration semantics stay identical.
 */
function completedDurationMs(
  status: OpenContentBlock["status"],
  startedAt: number | null,
  timestamp: number,
): number | null {
  if (status !== "completed" || startedAt === null) return null;
  return Math.max(0, timestamp - startedAt);
}

function backgroundToolDurationMs(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): number | null {
  if (!block.backgroundTask) return null;
  if (block.status !== "completed" && block.status !== "errored") return null;
  if (block.startedAt === null || block.endedAt === null) return null;
  const durationMs = block.endedAt - block.startedAt;
  return durationMs > 0 ? durationMs : null;
}

/**
 * Todo-block → item mapping for the rendered todo segment, including the
 * synthetic `${blockId}:item:${index}` id fallback for items persisted
 * without ids.
 */
function todoItemsFromBlock(
  block: Extract<OpenContentBlock, { type: "todo" }>,
): ReadonlyArray<SegmentTodoItem> {
  return block.items.map((item, index) => ({
    id: item.id ?? `${block.blockId}:item:${index}`,
    status: item.status,
    text: item.text,
    priority: item.priority,
    activeForm: item.activeForm,
  }));
}

function hasSnapshotHash(hash: string | null | undefined): hash is string {
  return hash !== null && hash !== undefined;
}

/**
 * The `parentId` key for a text / reasoning / error segment: present only on a
 * parented block, so a main-agent segment keeps exactly the shape it always
 * had (the `browserSession` convention on the same handler).
 */
function parentIdField(parentBlockId: string | null | undefined): {
  readonly parentId?: string;
} {
  return parentBlockId === null || parentBlockId === undefined
    ? {}
    : { parentId: parentBlockId };
}

/** An artifact stamp, or `null`, normalizing older records that omit the field. */
function toolCallArtifactStamp(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): Extract<OpenContentBlock, { type: "tool_call" }>["artifact"] {
  const artifact: unknown = block.artifact;
  return artifact === undefined ? null : block.artifact;
}

/**
 * A tool block field the shallow parse path may hand over absent, as `null`,
 * normalizing older records that omit the field. Used for the agent-message
 * fields a sent-message card reads: each is defaulted `null` by the schema, and
 * the card treats anything but `null` as present, so an absent one would be
 * read as a value and throw.
 */
function absentAsNull<T>(value: T | null): T | null {
  // Read through `unknown` for the reason `assistantImageResolutions` gives.
  const read: unknown = value;
  return read === undefined ? null : value;
}

/**
 * A bot send's receipt, or `null`, normalizing older records: one from
 * before the receipt's `slack` member (S4b) names a Traycer post.
 */
function botSendReceiptOf(
  receipt: BotSendReceipt | null,
): BotSendReceipt | null {
  const read = absentAsNull(receipt);
  return read === null ? null : { ...read, slack: absentAsNull(read.slack) };
}

/** A tool call's app stamp, or `null`, normalizing older records that omit the field. */
function toolCallMcpAppStamp(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): Extract<OpenContentBlock, { type: "tool_call" }>["mcpApp"] {
  const mcpApp: unknown = block.mcpApp;
  return mcpApp === undefined ? null : block.mcpApp;
}

/** A tool call's feedback draft, or `null`, normalizing older records that omit the field. */
function toolCallFeedbackDraftStamp(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): Extract<OpenContentBlock, { type: "tool_call" }>["feedbackDraft"] {
  const feedbackDraft: unknown = block.feedbackDraft;
  return feedbackDraft === undefined ? null : block.feedbackDraft;
}

/**
 * A tool call's request stamp as a segment field, where the call itself draws
 * the card: a question, a secret, or more to hear in a place. Absent for a
 * call that asked for none, and for a record from before the stamp.
 */
function toolCallRequestField(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): { readonly request?: ChatRequestStamp } {
  const request: unknown = block.request;
  return request === undefined ||
    block.request === null ||
    (block.request.input === null &&
      block.request.secret === null &&
      block.request.listening === undefined)
    ? {}
    : { request: block.request };
}

/** An approval's permission stamp as a segment field, absent like the tool's. */
function approvalRequestField(
  block: Extract<OpenContentBlock, { type: "approval" }>,
): { readonly request?: ChatRequestStamp } {
  const request: unknown = block.request;
  return request === undefined || block.request === null
    ? {}
    : { request: block.request };
}

/** A file edit's permission stamp as a segment field, absent like the tool's. */
function fileChangeRequestField(
  block: Extract<OpenContentBlock, { type: "file_change" }>,
): { readonly request?: FileEditRequest } {
  const request: unknown = block.request;
  return request === undefined || block.request === null
    ? {}
    : { request: { stamp: block.request, paths: [block.filePath] } };
}

const FILE_EDIT_BLOCK_MARKER = ":file-change:";

/** `${approvalId}:file-change:` for a file edit's row, else `null`. */
function fileEditApprovalPrefix(blockId: string): string | null {
  const at = blockId.lastIndexOf(FILE_EDIT_BLOCK_MARKER);
  return at < 0 ? null : blockId.slice(0, at + FILE_EDIT_BLOCK_MARKER.length);
}

/**
 * Draws each tool, approval and file-change row once, as its stamped copy
 * when it has one (see the first loop). A file-edit approval that became a
 * request stamps only its first path's row; its other paths' rows share the
 * row id's `${approvalId}:file-change:` prefix. They fold into the stamped
 * row, whose card names every path, for as long as the stamp is there, open
 * or settled. Changes uses the deduplicated events before folding or nesting.
 */
function dedupeAndFoldRequestRows(rows: ReadonlyArray<MessageSegment>): {
  readonly rows: ReadonlyArray<MessageSegment>;
  readonly eventRows: ReadonlyArray<MessageSegment>;
} {
  // A block a request can stamp can reach the list from the saved record and
  // the live turn at once while the turn runs, with the stamp on one copy only;
  // it draws once, as its stamped copy, else as its later (live) one.
  // Keyed by kind too: a Codex approval can share its command's id.
  const chosen = new Map<string, MessageSegment>();
  const keyOf = (segment: MessageSegment): string | null => {
    if (
      segment.kind === "tool" ||
      segment.kind === "file_change" ||
      segment.kind === "approval"
    )
      return `${segment.kind}:${segmentKey(segment)}`;
    return null;
  };
  const isStamped = (segment: MessageSegment): boolean =>
    (segment.kind === "file_change" ||
      segment.kind === "approval" ||
      segment.kind === "tool") &&
    segment.request !== undefined;
  for (const segment of rows) {
    const key = keyOf(segment);
    if (key === null) continue;
    const earlier = chosen.get(key);
    if (earlier === undefined || !isStamped(earlier) || isStamped(segment)) {
      chosen.set(key, segment);
    }
  }
  const flat = rows.filter((segment) => {
    const key = keyOf(segment);
    return key === null || chosen.get(key) === segment;
  });
  // Look up the same group by prefix when folding and by row when rendering.
  const byPrefix = new Map<BlockKey, FileChangeSegment[]>();
  const folded = new Map<BlockKey, ReadonlyArray<FileChangeSegment>>();
  for (const segment of flat) {
    if (segment.kind !== "file_change" || segment.request === undefined) {
      continue;
    }
    const prefix = fileEditApprovalPrefix(segment.id);
    if (prefix === null) continue;
    const into: FileChangeSegment[] = [];
    byPrefix.set(blockKey(segment.sourceMessageId, prefix), into);
    folded.set(segmentBlockKey(segment), into);
  }
  if (byPrefix.size === 0) return { rows: flat, eventRows: flat };
  const kept = flat.filter((segment) => {
    if (segment.kind !== "file_change" || segment.request !== undefined) {
      return true;
    }
    const prefix = fileEditApprovalPrefix(segment.id);
    const into =
      prefix === null
        ? undefined
        : byPrefix.get(blockKey(segment.sourceMessageId, prefix));
    if (into === undefined) return true;
    into.push(segment);
    return false;
  });
  const shown = kept.map((segment) => {
    if (segment.kind !== "file_change" || segment.request === undefined) {
      return segment;
    }
    const rest = folded.get(segmentBlockKey(segment)) ?? [];
    return rest.length === 0
      ? segment
      : {
          ...segment,
          ...segmentSources(segment, rest),
          request: {
            ...segment.request,
            paths: [
              ...segment.request.paths,
              ...rest.map((row) => row.filePath),
            ],
          },
        };
  });
  return { rows: shown, eventRows: flat };
}

/** The sandbox of the host's block for one, as the segment carries it; nothing for any other call or an older record that omits the field. */
function toolCallSandboxField(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): Pick<ToolSegment, "sandbox"> {
  const sandbox = absentAsNull(block.sandbox);
  return sandbox === null ? {} : { sandbox };
}

/** What a call did in a service outside, each field absent where it did none. */
function toolCallOutsideFields(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): Pick<
  ToolSegment,
  "connectorPost" | "connectorLine" | "answersEvent" | "reading"
> {
  const { connectorPost, connectorLine, answersEvent } = block;
  return {
    ...(block.reading === undefined ? {} : { reading: block.reading }),
    ...(connectorPost === undefined ? {} : { connectorPost }),
    ...(connectorLine === undefined ? {} : { connectorLine }),
    ...(answersEvent === undefined ? {} : { answersEvent }),
  };
}

/** A call's segment, with every stamp its block carries. */
function toolCallSegment(
  block: Extract<OpenContentBlock, { type: "tool_call" }>,
): Omit<ToolSegment, "id"> {
  return {
    kind: "tool",
    toolName: block.toolName,
    ...skillCallDisplayInput(block.toolName, {
      inputSummary: block.inputSummary,
      inputDetail: block.inputDetail,
    }),
    taskTodoItems: block.taskTodoItems,
    error: block.error,
    agentMessageSend: absentAsNull(block.agentMessageSend),
    ...(block.externalReply === undefined
      ? {}
      : { externalReply: block.externalReply }),
    managedCommand: block.managedCommand,
    agentMessageReceipt: absentAsNull(block.agentMessageReceipt),
    agentMessageDelivery: absentAsNull(block.agentMessageDelivery),
    botSendReceipt: botSendReceiptOf(block.botSendReceipt),
    status: block.status,
    isStreaming: block.status === "streaming",
    endState: segmentEndState(block.status),
    stopped: block.stopped,
    progress: block.progress,
    backgroundOutput: block.backgroundOutput,
    backgroundTask: block.backgroundTask,
    startedAt: block.startedAt ?? block.timestamp,
    durationMs: backgroundToolDurationMs(block),
    parentId: block.parentBlockId ?? null,
    imageResults: block.imageResults,
    artifact: toolCallArtifactStamp(block),
    mcpApp: toolCallMcpAppStamp(block),
    feedbackDraft: toolCallFeedbackDraftStamp(block),
    ...toolCallRequestField(block),
    ...toolCallOutsideFields(block),
    ...(block.sandboxSetupProposal === undefined
      ? {}
      : { sandboxSetupProposal: block.sandboxSetupProposal }),
    ...(block.connectorProposal === undefined
      ? {}
      : { connectorProposal: block.connectorProposal }),
    ...(block.deferredTriggerProposal === undefined
      ? {}
      : { deferredTriggerProposal: block.deferredTriggerProposal }),
    ...(block.webhook === undefined ? {} : { webhook: block.webhook }),
    ...(block.triggerProposal === undefined
      ? {}
      : { triggerProposal: block.triggerProposal }),
    ...toolCallSandboxField(block),
    ...(block.quotedPersonMessage === undefined
      ? {}
      : { quotedPersonMessage: block.quotedPersonMessage }),
    ...(block.nextSteps === undefined || block.nextSteps.length === 0
      ? {}
      : { nextSteps: block.nextSteps }),
    ...(block.personReaction === undefined
      ? {}
      : { personReaction: block.personReaction }),
    ...(block.skillChange === undefined
      ? {}
      : { skillChange: block.skillChange }),
  };
}

const BLOCK_HANDLERS: {
  [K in OpenContentBlock["type"]]: (
    block: Extract<OpenContentBlock, { type: K }>,
  ) => Omit<MessageSegment, "id"> | null;
} = {
  text: (block) => {
    const notice = block.providerNotice;
    if (notice !== null) {
      return {
        kind: "provider_notice",
        status: block.status,
        // Straight across, and hashed by `textBlockContentVersion` like every
        // other notice field projected here. It is NOT fixed at creation: a
        // repeat `provider_notice.upsert` on the same `blockId` replaces the
        // whole notice object, kind included.
        noticeKind: notice.noticeKind,
        tone: notice.tone,
        title: notice.title,
        message: notice.message,
        details: notice.details,
        // Absent (an older host, or a notice persisted before the key) and
        // `null` (a superseded settlement) are one answer here: a divider.
        receipt: notice.receipt ?? null,
        parentId: block.parentBlockId ?? null,
      };
    }
    if (block.text.length === 0 && block.externalReply === undefined) {
      return null;
    }
    return {
      kind: "text",
      markdown: block.text,
      ...(block.externalReply === undefined
        ? {}
        : { externalReply: block.externalReply }),
      ...(block.answersEvent === undefined
        ? {}
        : { answersEvent: block.answersEvent }),
      ...((block.externalReply ?? block.answersEvent) === undefined
        ? {}
        : { sentAt: block.timestamp }),
      ...(block.browserSession === undefined
        ? {}
        : { browserSession: block.browserSession }),
      isStreaming: block.status === "streaming",
      ...parentIdField(block.parentBlockId),
    };
  },
  reasoning: (block) =>
    block.content.length === 0
      ? null
      : {
          kind: "reasoning",
          markdown: block.content,
          isStreaming: block.status === "streaming",
          // `timestamp` is the completion time once finalized; `startedAt` is the
          // immutable first-delta time.
          durationMs: completedDurationMs(
            block.status,
            block.startedAt,
            block.timestamp,
          ),
          ...parentIdField(block.parentBlockId),
        },
  tool_call: (block) =>
    (block.skillChange === undefined &&
      isSkillChangeToolName(block.toolName)) ||
    // The host stamps a separate card, or the quiet line of a trigger it set.
    // Never render the agent's arguments as a second proposal alongside it.
    (block.triggerProposal === undefined &&
      block.deferredTriggerProposal === undefined &&
      block.connectorLine === undefined &&
      block.webhook === undefined &&
      traycerToolName(block.toolName) === "traycer_propose_trigger")
      ? null
      : toolCallSegment(block),
  file_change: (block) => ({
    kind: "file_change",
    filePath: block.filePath,
    operation: block.operation,
    diffSource: block.diffSource,
    beforeHash: block.beforeHash,
    afterHash: block.afterHash,
    additions: block.additions,
    deletions: block.deletions,
    sourceBlockIds: singleSnapshotSourceBlockId(block.blockId),
    reason: block.reason,
    isStreaming: block.status === "streaming",
    endState: segmentEndState(block.status),
    parentId: block.parentBlockId ?? null,
    ...fileChangeRequestField(block),
  }),
  command: (block) => ({
    kind: "command",
    command: block.command,
    cwd: block.cwd,
    exitCode: block.exitCode,
    isStreaming: block.status === "streaming",
    endState: segmentEndState(block.status),
    // No command-progress signal today; the field exists for footer symmetry.
    progress: null,
    startedAt: block.timestamp,
    backgroundTask: block.backgroundTask,
    stopped: block.stopped,
    parentId: block.parentBlockId ?? null,
  }),
  subagent: (block) =>
    isRenderableSubAgentBlock(block)
      ? {
          kind: "subagent",
          toolImageResults: [],
          name: block.name,
          agentType: block.agentType,
          task: block.task,
          progressUpdates: block.progressUpdates,
          result: block.result,
          isStreaming: block.status === "streaming",
          endState: segmentEndState(block.status),
          stopped: block.stopped,
          startedAt: block.startedAt,
          // While streaming the card ticks live from `startedAt`; once cleanly
          // completed it shows the spawn->completion total. An interrupted/
          // superseded card shows only its end-state badge, not a (turn-end-
          // inflated) duration - see completedDurationMs.
          durationMs: completedDurationMs(
            block.status,
            block.startedAt,
            block.timestamp,
          ),
          spawnToolCallId: block.spawnToolCallId ?? null,
          // Owning PARENT subagent's block id (nested fan-out), not the
          // spawning tool call - `nestSubagentChildren` folds on this.
          parentId: block.parentBlockId ?? null,
          workflowMeta: block.workflowMeta,
          children: [],
        }
      : null,
  approval: (block) => ({
    kind: "approval",
    toolName: block.toolName,
    description: block.description,
    inputSummary: block.inputSummary,
    inputDetail: block.inputDetail,
    decision: block.decision,
    ...approvalRequestField(block),
    ...(block.connectorLine === undefined
      ? {}
      : { connectorLine: block.connectorLine }),
  }),
  steer: () => null,
  todo: (block) => ({
    kind: "todo",
    items: todoItemsFromBlock(block),
  }),
  plan: (block) =>
    isRenderablePlanBlock(block)
      ? {
          kind: "plan",
          planId: block.planId,
          planStatus: block.planStatus,
          harnessId: block.harnessId,
          source: block.source,
          title: block.title,
          summary: block.summary,
          markdownPreview: block.markdownPreview,
          fullContentRef: block.fullContentRef,
          steps: block.steps,
          actions: block.actions,
          approvalId: block.approvalId,
          supersededByPlanId: block.supersededByPlanId,
          isStreaming: block.status === "streaming",
          contentIdentity: planContentIdentity(block),
        }
      : null,
  error: (block) => ({
    kind: "error",
    message: block.message,
    recoverable: block.recoverable,
    code: block.code,
    // Straight across, no re-derivation. `failure.reason` is the same
    // classification the fallback engine acted on, and the error row's
    // affordances turn on it - so reading it here and inferring it from
    // `message`/`code` anywhere else would be two answers to one question.
    failure: block.failure,
    // The Host's time on the `error` event, which the accumulator writes onto
    // the block - the fault time, not the time this row was drawn or reported.
    hostTimestamp: block.timestamp,
    ...parentIdField(block.parentBlockId),
  }),
  compaction: (block) => ({
    kind: "compaction",
    status: block.status,
    notApplied: block.notApplied,
    trigger: block.trigger,
    preTokens: block.preTokens,
    postTokens: block.postTokens,
    durationMs: block.durationMs,
    summary: block.summary,
    error: block.error,
  }),
  autonomous_resume: (block) => ({
    kind: "autonomous_resume",
    triggers: block.triggers,
    deliveryPlacement: block.deliveryPlacement ?? null,
  }),
  interview: (block) => ({
    kind: "interview",
    status: block.status,
    toolName: block.toolName,
    // The block's card-level `title` / `description` are persisted for
    // history but deliberately not projected: the GUI renders only the
    // per-question header, so nothing downstream reads them.
    questions: block.questions,
    answers: block.answers,
    draftAnswers: block.draftAnswers,
    outcome: block.outcome,
    settlement: block.settlement,
    error: block.error,
    delivery: block.delivery,
    forkedWithoutAnswer: block.metadata?.["forkedWithoutAnswer"] === true,
    ...(block.answersEvent === undefined
      ? {}
      : { answersEvent: block.answersEvent }),
  }),
  // Artifact-operation cards render top-level regardless of the authoring agent
  // (main or subagent) and are intentionally NOT folded into a subagent's
  // children. Subagent summaries omit artifact operations, so nesting would
  // hide the clickable card. Leave parentBlockId off the segment.
  artifact_operation: (block) => ({
    kind: "artifact_operation",
    operation: block.operation,
    // `kind` is the segment discriminant, so the artifact's own kind rides as
    // `artifactKind`. Title / status / tombstone are resolved live in the card;
    // block.title is only a fallback for the brief delete tombstone gap.
    artifactKind: block.kind,
    artifactId: block.artifactId,
    title: block.title,
    // The merged change (first-before → last-after) rides on the block itself,
    // set at emit time from the turn's checkpoint builder - so the diff toggle
    // appears the moment the edit completes, not at turn end. Null when
    // uncaptured (bash delete / post-hoc edit).
    change:
      hasSnapshotHash(block.beforeHash) || hasSnapshotHash(block.afterHash)
        ? {
            beforeHash: block.beforeHash ?? null,
            afterHash: block.afterHash ?? null,
          }
        : null,
    changedAt: block.timestamp,
  }),
};

function planContentIdentity(
  block: Extract<OpenContentBlock, { type: "plan" }>,
): string {
  if (block.fullContentRef !== null) return block.fullContentRef.hash;
  const planRevision = block.metadata?.["planRevision"];
  if (typeof planRevision === "string" || typeof planRevision === "number") {
    return String(planRevision);
  }
  return String(block.timestamp);
}

/**
 * What a block draws in the row its turn's plan puts it in, or `null` when that
 * is nothing or depends on more than the block: a child is drawn in its card's
 * row, and an error that is a retry can be hidden.
 */
export function segmentInOwnRow(
  block: OpenContentBlock,
): MessageSegment | null {
  if (block.type === "error") return null;
  if (nestsUnderCard(block) && (block.parentBlockId ?? null) !== null)
    return null;
  return blockToSegment(block);
}

function blockToSegment(block: OpenContentBlock): MessageSegment | null {
  const handler = BLOCK_HANDLERS[block.type] as
    | ((b: OpenContentBlock) => Omit<MessageSegment, "id"> | null)
    | undefined;
  if (handler === undefined) {
    // Forward-compat: a newer host may emit a block.type the current GUI
    // bundle does not know about. Drop it instead of crashing the chat.
    return null;
  }
  const partial = handler(block);
  if (partial === null) return null;
  return { ...partial, id: block.blockId } as MessageSegment;
}
