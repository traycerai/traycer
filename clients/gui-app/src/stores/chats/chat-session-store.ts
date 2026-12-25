import { replaceEqualDeep } from "@tanstack/react-query";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  acknowledgeDesktopDraftRestore,
  desktopLandingSends,
  consumeMainDraftHandBack,
  peekMainDraftHandBack,
  desktopQueueEditProofTargets,
  observeDesktopChatDraftSends,
  observeDesktopQueueEditDrafts,
  prepareDesktopChatImageRetry,
  readDesktopDisplacedChatDrafts,
  readDesktopChatDraftTakes,
  returnDesktopDraftTake,
  trackDesktopChatDraftSend,
  trackDesktopQueueEditDraft,
  settleDesktopQueueEditDraft,
  settleDesktopChatDraftSend,
  finishDesktopDisplacedDraftReturn,
  hasSavedLandingRecovery,
  useLandingSendStamps,
  type DesktopDraftDelivery,
  type MainDraftHandBack,
} from "@/lib/persist/landing-sends-port";
import {
  composerShowsHandBack,
  useComposerDraftProjection,
} from "@/stores/composer/composer-draft-store";
import type {
  ChatDraftRestoreClaim,
  ChatDraftTakeProjection,
  QueueEditDraftEvidence,
  QueueEditDraftProof,
} from "@traycer-clients/shared/landing-send-operations";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { WaitingTriggers } from "./waiting-triggers";
import { SavedSecrets } from "./saved-secrets";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  chatRecoveryDraftId,
  parseMirroredDraftRow,
} from "@traycer-clients/shared/landing-send-operations";
import {
  timeOpenStream,
  type OpenStreamMark,
} from "@traycer-clients/shared/host-transport/open-timing";
import { PoolChatHandshakeChanged } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  isPoolChatCopyFallbackClose,
  type PoolChatCopyRefusal,
  type PoolChatStreamHandshake,
} from "@/lib/chats/pool-chat-copy-fallback";
import { profileBindingsEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import { SendTimings } from "@traycer/protocol/host/agent/gui/send-timing";
import {
  sendPlacement,
  reconcileSendState,
  queueWithDrainingPrompts,
  type PendingTurn,
} from "@/stores/chats/chat-send-state";
import type { ChatMessageDeliveryV169 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type {
  ChatAccessVerdict,
  ChatPublicationFact,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import {
  ownerControlAnswer,
  subscriberMayActAfterSnapshot,
} from "@/stores/chats/subscriber-may-act";
import {
  addAcceptedAction,
  confirmAcceptedSendByMessageId,
  noticeCarriesOnlyCopy,
  noticeIsHeldUntilDelivered,
  keptQueueEditSubmissionNotice,
  namedSettingsChanges,
  QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
  QUEUE_EDIT_SAVED_AFTER_RETURN_NOTICE_CODE,
  QUEUE_EDIT_WORKSPACE_UNCONFIRMED_MESSAGE,
  QUEUE_EDIT_WORKSPACE_UNCONFIRMED_NOTICE_CODE,
  unrecoverableSendNotice,
  unrecoverableSendPrompt,
  type UnrecoverableSend,
  type UnrecoverableSendPrompt,
  pruneAcceptedActions,
  withoutResolvedAcceptedQueueCancellations,
  withoutSettledAcceptedQueueStatusActions,
  restoreOutcomesFrom,
  retransmittableRestoreActions,
  settleObservedRestoreSlot,
  settleRestoreAttemptsByEvidence,
  type SettledRestoreCompletion,
  consumeSettledRestoreCompletion,
  withoutSettledRestoreCompletionsBefore,
  withoutEarliestAcceptedRestoreActionFor,
  withRetransmittedRestoreActions,
  reconcileQueueChange,
  reconcileSnapshotChange,
  reconcileTurnSettled,
  PERSON_REACTION_NOT_SENT_MESSAGE,
  type ReturnedDraftSend,
  sweepStalePendingActions,
  SEND_RESTORED_NOTICE_CODE,
  turnSettledFromStatus,
  withoutPendingAction,
  deadSendAccountClauses,
  displacedRestorationNotice,
  EMPTY_DEAD_SEND_ACCOUNT,
  worktreeSweepFor,
  type DeadSendAccount,
  type WorktreeSweepAccount,
  type WorktreePartitionFn,
} from "@/stores/chats/chat-queue-reconciler";
import {
  appendOptimisticQueuedItem,
  isOptimisticQueuedItem,
  mergeQueueWithOptimisticQueuedItems,
  optimisticQueuedItemId,
  removeOptimisticQueuedItemByClientActionId,
  removeOptimisticQueuedItemByMessageId,
} from "@/stores/chats/optimistic-queue";
import {
  BUDGET_PLANE_IDS,
  createGenerationGuard,
  guardHandler,
  type GenerationGuard,
  type RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { NO_TRANSCRIPT_BASELINE } from "@/stores/chats/chat-announcements";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { TranscriptRowContext } from "@traycer/protocol/persistence/chat-transcript/row-context";
import {
  assistantRowTurnKey,
  queueSteerRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type {
  ChatAccumulatedFileChangeSummary,
  OpenChatRangeResponse,
  ChatTranscriptDerived,
  InterviewAnswerability,
  SetupCardWindowIdentity,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  createImageWitnessStore,
  type ImageWitnessStore,
} from "@/stores/chats/image-witness-store";
import {
  MAX_OUTSTANDING_HYDRATION_REQUESTS,
  createRecoveryLedger,
  type PassiveRangeRead,
  type RecoveryRangeEntry,
} from "@/stores/chats/recovery-ledger";
import {
  UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS,
  accountForQueueEdits,
  foldQueueEditAck,
  foldQueueEditSteerAwaitingConfirmation,
  hasUnconfirmedQueueEdit,
  queueEditRecordForAction,
  queueEditRecordsInCustody,
  queueEditContentMatches,
  queueEditDraftEvidence,
  queueEditHostContentFingerprint,
  queueEditWorktreeIntent,
  answerQueueEditAwaitingConfirmation,
  withoutReturnedQueueEditsForRow,
  withQueueEditRecord,
  withoutQueueEditRecord,
  type QueueEditEvidence,
  type QueueEditFoldersBeneath,
  type QueueEditFold,
  type QueueEditFollowUpReplacement,
  type QueueEditIntent,
  type QueueEditRecord,
  type QueueEditRecords,
  type QueueEditReturnCause,
  type QueueEditSettlement,
} from "@/stores/chats/queue-edit-custody";
import { nextTurnLifecycleRevision } from "@/stores/chats/chat-turn-lifecycle";
import {
  thinkingTokensAfterFrame,
  thinkingTokensAfterTurnState,
  thinkingTokensFromSnapshot,
  type ChatThinkingTokensReading,
} from "@/stores/chats/chat-thinking-tokens";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  appendLiveRecords,
  bodyInvalidatingOrdinals,
  classifyRewrittenRows,
  currentRangePart,
  EAGER_TAIL_ROW_COUNT,
  emptyTranscriptWindow,
  evictTranscriptWindowToBudget,
  heldMessageCopy,
  hydratedRecords,
  holdsActiveTurnAssistantMessage,
  hydratedRowContext,
  isOrdinalSeated,
  isStaleSnapshotEpoch,
  isTailHydrated,
  mapWindowMessages,
  messagesRewrittenInPlace,
  hasIndexedTurnBodyFence,
  indexedInterviewRows,
  planPassiveFollowBodyRefresh,
  planTranscriptHydration,
  provenRangePart,
  activeTurnOrdinalsOf,
  rangeRecordScopes,
  rangeRecordsInstalled,
  rangeSeatsActiveTurn,
  recordSharingOrdinals,
  partialRewriteMatcher,
  refreshSeatedRows,
  restreamBodyObservations,
  retireRows,
  refreshDeferredTurn,
  skeletonOrdinalByRowId,
  streamWindowMessage,
  touchTranscriptRange,
  transcriptHydrationGaps,
  turnsReachedBy,
  updateWindowMessage,
  withholdOvertakenUnavailableProof,
  updatedPositionalBodyOrdinals,
  withholdUnavailableProofForTurn,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  type InterviewSeatAuthority,
  type SnapshotInterviewSeatAuthority,
  type OrdinalRange,
  type RangeBodyAuthority,
  type RecordLedger,
  type RewrittenRows,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  RANGE_RECORD_CACHE_MAX_BYTES,
  createRangeRecordCache,
  type RangeDeclaration,
} from "@/stores/chats/range-record-cache";
import { validateRangeAnswer } from "@/stores/chats/range-answer-validation";
import {
  createRetiredRangeReads,
  type HeldRangeAnswer,
  type RetiredRangeRead,
} from "@/stores/chats/retired-range-reads";
import { createSkeletonResumeOfferHolder } from "@/stores/chats/skeleton-resume-offer";
import {
  forgetAllSkeletonsForResume,
  readSkeletonForResume,
  rememberSkeletonForResume,
  type SkeletonResumeCacheKey,
} from "@/stores/chats/skeleton-resume-cache";
import { ensureProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  createChatOwnedStateAccount,
  noteLiveTextAppend,
} from "@/stores/replica-memory/chat-owned-state-account";
import {
  retainedValueSize,
  type RetainedValueSize,
} from "@/stores/replica-memory/retained-value-size";
import {
  CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES,
  CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
  chatHolderId,
  chatSessionEstimatedHeapBytes,
  chatWholeSetSliceBytes,
  estimatedTranscriptWindowBytes,
  evictChatWindowForAccountant,
  legacyTranscriptResidencyBytes,
  type ChatWholeSetSlices,
} from "@/stores/replica-memory/chat-window-budget";
import type {
  StreamFlushCoordinator,
  StreamFlushLease,
} from "@/stores/chats/stream-flush-coordinator";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  accountContextsEqual,
  useAccountContextStore,
} from "@/stores/auth/account-context-store";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import {
  settleInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  chatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { endedSandboxHost } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { isChatMovingOrMovedAwayFromHost } from "@/lib/chats/chat-live-move-state";
import { resolveCurrentChatOwnerHostId } from "@/lib/chats/chat-tab-ownership";
import { queryClient } from "@/lib/query-client";
import {
  liveChatCompletionAcknowledgementMatches,
  liveChatCompletionAcknowledgements,
  type LiveChatCompletionAcknowledgementTransport,
} from "@/lib/notifications/live-chat-completion-acknowledgements";
import type { RemovedWorktreeRefs } from "@/lib/worktree/removed-worktree-refs";
import {
  readStagedWorktreeIntent,
  stagedDispatchDisplacement,
  stagedWorktreeIntentAwaitsDispatchFrom,
  stagedWorktreeIntentAwaitsDispatchOutcome,
  stagedWorktreeIntentDiffersFrom,
  partitionSweptIntent,
  partitionIntentAgainstSweptRefs,
  mergeRemovedWorktreeRefs,
  queueEditStagingKey,
  sessionSweptRefsForHost,
  stagedWorktreeIntentIsSuspended,
  applyWorktreeStagingWrite,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import { chatNoun } from "@/lib/display-title";
// Runtime import, and cycle-free: `setup-card-rows` reaches
// `setup-card-segment` only through `import type`, which is erased, and nothing
// in its graph imports this store back.
import {
  buildSetupCardRows,
  setupCardWindowsWithOwnedEvents,
  type SetupCardRow,
} from "@/stores/chats/setup-card-rows";
import {
  isTransientLiveAssistantMessageId,
  transientLiveAssistantMessageId,
} from "@/lib/chat/transient-live-assistant-message-id";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  interviewBlockIdIsRepeated,
  interviewProgressKey,
  interviewBodyConfirms,
  matchingRangeInterview,
  mergeSeatedInterviewProgress,
  observedInterviewProgress,
  seatedInterviewProgress,
  withRuntimeDisposalRetiredForInterview,
  type InterviewBlock,
  type RangeInterviewProgress,
  type RangeInterviewObservation,
} from "@/stores/chats/range-interview-authority";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { appLogger } from "@/lib/logger";
import type {
  ChatStreamCallbacks,
  ChatStreamClient,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import { SESSION_SILENCE_TIMEOUT_MS } from "@traycer-clients/shared/host-transport/remote/config";
import {
  createLegacyChatTranscriptAdapter,
  type LegacyChatTranscriptSnapshotEvent,
} from "@/stores/chats/legacy-chat-transcript-adapter";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  jsonContentRecordV100,
  type JsonContent,
} from "@traycer/protocol/common/registry";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import type { Attachment } from "@/lib/composer/types";
import type { SendableContent } from "@/lib/composer/message-files";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  collectAnnotationImageHashes,
  parseBrowserAnnotationRecords,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  registerContentRootSource,
  registerExtraImageRootSource,
} from "@/lib/composer/landing-image-budget";
import { notifyDraftTargetsGone } from "@/lib/drafts/draft-local-edits";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";
import { addWithFifoEviction } from "@/lib/bounded-set";
import type { RuntimeApprovalDecision } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { AUTH_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  accumulateTurnContent,
  finalizeStreamingActionBlocks,
  reopenStreamingSubagentBlocks,
  type FinalizedActionStatus,
} from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  applyInterviewSettlement,
  isInterviewBlockSettled,
  type InterviewSettlementSource,
} from "@traycer/protocol/host/agent/gui/interview-settlement";
import type {
  ChatManagedCommand,
  HeldManagedCommandUpdate,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import type {
  BackgroundItem,
  ChatAccess,
  ChatAccumulatedFileChange,
  ChatActiveTurn,
  ChatApprovalState,
  ChatErrorNotice,
  ChatFileEditApprovalState,
  ChatPendingInterviewState,
  ChatRequest,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  ChatQueueDeliveryPolicy,
  OpenChatQueueState,
  ChatRunSettings,
  ChatRunStatus,
  ChatQueueSteerRestartReason,
  ChatSubscribeClientFrame,
  LastFailedAttempt,
  LastFallbackOutcome,
  PendingFallback,
  PendingReturn,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
  CHAT_SET_ASIDE_CODE,
  QUEUE_STEER_RESTART_UNCONFIRMED_CODE,
  CHAT_KIND_CONFLICT_CODE,
  CHAT_NOT_CHECKED_CODE,
  type ChatPersonWriteRefusal,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { hostRunsOlderTraycer } from "@/lib/host/older-host";
import type {
  ChatKind,
  ChatRevisionedHistoryFact,
} from "@traycer/protocol/host/epic/chat-records";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";
import type {
  WorktreeBinding,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  clearHostOlderThanDataRefusal,
  readHostOlderThanDataRefusalClose,
  stampHostOlderThanDataRefusal,
} from "@/lib/chats/host-older-than-data-refusals";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { RestoreResultEntry } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatRunSettingsPreUltracode,
  PermissionMode,
  TokenUsage,
} from "@traycer/protocol/persistence/epic/foundation";
import type {
  Chat,
  ImageResolutionEntry,
  InterviewAnswer,
} from "@traycer/protocol/persistence/epic/schemas";
import { latestAssistantAuthFailureTurnKey } from "@traycer/protocol/persistence/chat-transcript/provider-auth-failure";
import { v4 as uuidv4 } from "uuid";
import {
  buildTextOnlyPromptHandoff,
  buildUnrecordedPromptHandoff,
} from "@/lib/drafts/unrecorded-prompt-handoff";
import {
  isRemovedProfileRefusalCode,
  messageNotAcceptedCircumstance,
  messageNotAcceptedNoticeCircumstance,
  rejectionReasonText,
  withAppWordsAfterReason,
} from "@/lib/chats/rejected-frame-reason";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import {
  containsImageAtoms,
  hashOnlyImageHashes,
} from "@/lib/composer/image-atoms";
import { containsFileAttachments } from "@/lib/composer/file-attachments";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  invalidateDraftBlobConfirmations,
  markDraftBlobUnbridgeable,
} from "@/lib/drafts/draft-blob-transport";
import {
  decideDraftImageRefusal,
  type DraftImageRefusalCause,
} from "@/lib/drafts/draft-image-send-refusal";
import { reinlineRefusedSendContent } from "@/lib/drafts/draft-image-retry-content";
import {
  readPersistedDeliveryRestoreAck,
  writePersistedDeliveryRestoreAck,
} from "@/lib/chats/delivery-restore-ack-persistence";
import {
  EVICTED_SEND_FAILED_MESSAGE,
  isEvictedChatRefusal,
} from "@/lib/chats/evicted-chat-refusal";
import { create, type StoreApi, type UseBoundStore } from "zustand";

import type {
  OpenChat,
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
  OpenRuntimeEvent,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
// The sender this client SENDS is its own - a user, or an agent on a harness
// this build knows - so the send path keeps the closed shape; only what it
// receives is open (`OpenMessage` above).
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/schemas";
import type { OpenChatSnapshot } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRetirementHold } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpencodeLineHeld } from "@traycer/protocol/common/opencode-line";

/**
 * The serving host's refusals of an open by address. The host sends them only
 * in reply to an expectation, and the tile that stated it closes itself with
 * its own notice (`useCloseRefusedAddressOpen`), so they raise no "closed
 * unexpectedly" notification of their own.
 */
const ADDRESS_OPEN_REFUSAL_CODES: ReadonlySet<string> = new Set([
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
]);

export type ChatStreamClientHandle = Pick<
  ChatStreamClient,
  | "sendAction"
  | "close"
  | "sameTurnSteeringProtocolSupported"
  | "draftBlobBridgeSupported"
  // The two windowed READS. Required rather than optional even though every
  // implementation but the real client is a test double: the store calls them
  // unconditionally, and an optional method invoked through `?.()` is a silent
  // no-op - which on this line means a chat that asks for its tail, never
  // sends the request, and renders empty forever.
  | "requestTranscriptRange"
  | "requestResnapshot"
  // Required for the same reason: a production wrapper that left it out
  // would never declare a held record.
  | "heldRecordsLine"
> &
  Partial<
    Pick<
      ChatStreamClient,
      | "queuedSteerRestartConfirmationSupported"
      | "steerWithOtherSettingsEndsTurn"
      | "interviewSettlementActionsProtocolSupported"
      // Optional for the same reason as its neighbour, and its ABSENCE is
      // read as `null` ("this handle cannot say") rather than `false`. A
      // double that never implemented the probe is not a line that refused
      // `auto`, and collapsing the two would veto the mode across every
      // fixture that predates it.
      | "autoPermissionModeProtocolSupported"
      | "ultracodeProtocolSupported"
      | "deferredTriggerProtocolSupported"
      | "requestsProtocolSupported"
      | "secretSavedProtocolSupported"
      // Optional, and absent reads as `null`, for the same reason.
      | "queuePauseReasonProtocolSupported"
      | "managedCommandsOpenOnlyProtocolSupported"
      | "historyFactProtocolSupported"
      | "queuedWorktreeIntentProtocolSupported"
      | "accessPublicationProtocolSupported"
    >
  >;

export type ChatStreamClientFactory = (
  epicId: string,
  chatId: string,
  callbacks: ChatStreamCallbacks,
) => ChatStreamClientHandle;

type ChatOwnerActionFrame = Exclude<
  ChatSubscribeClientFrame,
  { readonly kind: "ping" }
>;

export type RequestDecision = Extract<
  ChatOwnerActionFrame,
  { readonly kind: "requestDecide" }
>["decision"];

/** Omitted means unchanged (a host below 1.55 never sends it); only an explicit null releases the hold. */
function retirementHoldAfter(
  incoming: ChatRetirementHold | null | undefined,
  current: ChatRetirementHold | null | undefined,
): ChatRetirementHold | null {
  return incoming === undefined ? (current ?? null) : incoming;
}

/** See `readLocalHostIdSnapshot`: stamped beside `accountContext` at send time. */
function sentFromHostIdSnapshot(): string | null {
  return readLocalHostIdSnapshot();
}
type ChatActionAckFrame = Parameters<ChatStreamCallbacks["onActionAck"]>[0];

/**
 * A grace-hold lease, from the frame that asked for it to the ack that minted
 * it. See `ChatSessionState.fallbackChoiceLease`.
 */
export interface FallbackChoiceLease {
  readonly traversalId: string;
  /** The `fallback.holdForChoice` frame this lease is the answer to. */
  readonly clientActionId: string;
  /** The host's token, once the ack carries one. `null` while `pending`. */
  readonly token: string | null;
  readonly status: "pending" | "held" | "refused";
  /**
   * The menu closed while the hold was still `pending` - so this lease OWES a
   * release that it has no token to send yet.
   *
   * Menu visibility and lease lifetime are different facts, and conflating
   * them is what froze the countdown: dropping the slot on close discarded
   * the correlation, the ack that followed found no lease to mint into, and
   * the host went on holding a window nobody could give back. The obligation
   * outlives the popover instead; `dispatchPendingChoiceRelease` discharges
   * it the moment the token arrives.
   */
  readonly releaseRequested: boolean;
  /**
   * The connection this lease was minted on, so a snapshot can tell a REAL
   * detach from a same-subscription refresh.
   *
   * A snapshot is not evidence of reattachment: the host answers a resnapshot
   * without replacing the subscriber and broadcasts one on every sibling-count
   * change. Only a dropped connection resumes the frozen remainder host-side,
   * and only a dropped connection moves this number - the same rule
   * `sweepStaleRestoreSlot` and `retireBeforeConnectionEpoch` already retire
   * their slots by.
   */
  readonly connectionEpoch: number;
}
/**
 * A manual fallback action the HOST confirmed, for the transcript announcer.
 *
 * The error card's rungs are the one fallback action with no DTO behind them.
 * A grace or waiting card's pick is visible as a `pendingFallback` state
 * transition, so a surface watching the stream sees it happen; the error card
 * acts on a failed ATTEMPT precisely because no traversal is live, and there
 * is nothing on any frame that says "this switch was applied". Without a
 * record the announcer would have to infer the outcome from the absence of
 * something, which is the mistake `pendingFallback`'s own contract warns about.
 *
 * Written from the MUTATION's `onSuccess` rather than a call site's, and that
 * is the load-bearing detail: the popover closes on `applied`, so by the time
 * the answer arrives the component that sent it is gone. TanStack runs a
 * `useMutation`-level callback from the Mutation in the cache, which outlives
 * the observer; the per-call `mutate(vars, { onSuccess })` handlers do not run
 * at all after unmount.
 */
export interface ConfirmedManualFallbackAction {
  readonly hostId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly rung: "retry" | "switch" | "wait_once";
  /**
   * The attempt the action named - BOTH halves, because the reuse path
   * re-sends one persisted user message across retries, so `userMessageId`
   * alone cannot tell an attempt from a replay of it.
   */
  readonly userMessageId: string;
  readonly turnId: string;
  /**
   * Where a switch went, as reported by the frozen fallback unary. This
   * announcement metadata carries no assertion about the chat's saved request.
   * `null` for `retry` and `wait_once`, which stay put.
   */
  readonly target: ChatRunSettingsPreUltracode | null;
  /**
   * Monotonic per store instance - the consumer's dedupe key.
   *
   * A counter and not a timestamp: two identical switches must be
   * distinguishable ("announce this one again" has to be expressible), and the
   * store's injected test clock is frozen, so a timestamp would collide on
   * exactly the case a dedupe key exists for.
   */
  readonly sequence: number;
}

/**
 * A fallback action's answer that arrived with nowhere to render it.
 *
 * The sibling case to {@link ConfirmedManualFallbackAction}, and the one MF11
 * found. A destination pick is answered by the host asynchronously, and the
 * surface that sent it is a POPOVER on a card the traversal's own next
 * transition removes: `waiting -> switching` replaces the waiting subtree
 * wholesale, so a losing pick's refusal can land with the menu, its inline
 * refusal line and its live region all gone. TanStack skips a per-call
 * `mutate(vars, { onSuccess })` handler once its observer has no listeners, so
 * that refusal was not merely invisible - it was never delivered anywhere.
 *
 * `text` is the already-rendered sentence rather than the raw outcome, and
 * deliberately: the wording is the chat surfaces' (`describeFallbackOutcome`),
 * and re-deriving it in the announcer would be a second copy table for one set
 * of facts - which is exactly how the two would come to disagree.
 *
 * Only outcomes NO mounted surface will report reach this record. A menu that
 * is still open answers inline, where the user is looking; this is the
 * fallback for when there is nowhere left to look. An `applied` outcome never
 * reaches it at all - the frame that follows, and the host's own durable
 * notice, are that outcome's feedback, and a second announcement would be the
 * duplicate the finding rules out.
 */
export interface UnattendedFallbackOutcome {
  readonly hostId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  /** The sentence to speak, already resolved by the surface's copy table. */
  readonly text: string;
  /**
   * Monotonic per store instance - the consumer's dedupe key, for the same
   * reason {@link ConfirmedManualFallbackAction.sequence} is one: two refusals
   * of the same pick are distinguishable only by this counter.
   */
  readonly sequence: number;
}

// The legacy callback delivers the closed full snapshot; the store also BUILDS
// one from its windowed transcript, whose rows are open on `1.22`, so the one
// snapshot type the store applies is the open one (the closed frame is
// assignable to it).
type ChatSnapshotFrame = Omit<
  Parameters<ChatStreamCallbacks["onSnapshot"]>[0],
  "snapshot"
> & {
  readonly snapshot: OpenChatSnapshot;
};
type ChatWindowedSnapshotFrame = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

interface SnapshotProof {
  readonly chat: Pick<OpenChat, "id" | "hostId" | "userId">;
  readonly access: ChatAccess;
  readonly connectionEpoch: number;
}

/**
 * A chat's own host's answer to a person's write: the kind it has committed
 * (`null`: none) and its refusal (`null`: it takes the write).
 */
export interface ChatPersonWriteAnswer {
  readonly chatKind: ChatKind | null;
  readonly refusal: ChatPersonWriteRefusal | null;
}

export const PENDING_CHAT_ACCESS_VERDICT: ChatAccessVerdict = {
  kind: "pending",
};

export const PENDING_CHAT_ROLE_FACT: ChatRoleFact = {
  kind: "pending",
};

/**
 * The access verdict in force: the last one a connection's snapshot or frame
 * stated for this chat, kept across a reconnect until the new connection's
 * answer replaces it; `pending` only before any connection has answered.
 */
export function effectiveChatAccessVerdict(
  state: Pick<ChatSessionState, "accessVerdict" | "accessVerdictEpoch">,
): ChatAccessVerdict {
  return state.accessVerdictEpoch === null
    ? PENDING_CHAT_ACCESS_VERDICT
    : state.accessVerdict;
}

/**
 * The access verdict the open connection itself stated: its snapshot's, or a
 * frame's after that snapshot; `pending` until then. A send held for anything
 * else dispatches only on this, never on a verdict kept from an earlier
 * connection, so a send made before access was removed is never sent rather
 * than refused.
 */
export function connectionChatAccessVerdict(
  state: Pick<
    ChatSessionState,
    "accessVerdict" | "accessVerdictEpoch" | "connectionEpoch"
  >,
): ChatAccessVerdict {
  return state.accessVerdictEpoch === state.connectionEpoch
    ? state.accessVerdict
    : PENDING_CHAT_ACCESS_VERDICT;
}

/** Whether a verdict ends a send, instead of leaving it to wait. */
export function accessRefusesSend(verdict: ChatAccessVerdict): boolean {
  return (
    verdict.kind === "refused" &&
    verdict.code !== "read-only-pool" &&
    verdict.code !== "updating"
  );
}

/**
 * The chat role fact in force, kept across a reconnect as
 * {@link effectiveChatAccessVerdict} is; `pending` only before any answer.
 */
export function effectiveChatRole(
  state: Pick<ChatSessionState, "chatRole" | "accessVerdictEpoch">,
): ChatRoleFact {
  return state.accessVerdictEpoch === null
    ? PENDING_CHAT_ROLE_FACT
    : state.chatRole;
}

/**
 * Derives `{ chatRole, accessVerdict, publication }` on a `< 1.63` stream from
 * the snapshot's own `access` and `personWrite` (`1.52–1.62`) facts plus the
 * complete-handshake check (`hostRunsOlderTraycer`, lacking
 * `epic.retryChatMigration`). Viewers and read-only pool streams keep their
 * viewer/pool verdicts; `1.52–1.62` hosts keep their person-write answers; and
 * `older-host` appears only for an acting owner on a host whose complete
 * handshake lacks `epic.retryChatMigration`.
 */
function derivePreV163AccessPublication(input: {
  readonly servingHostId: string;
  readonly access: ChatAccess;
  readonly personWrite: ChatPersonWriteAnswer | null;
}): Pick<ChatSessionState, "chatRole" | "accessVerdict" | "publication"> {
  const { servingHostId, access, personWrite } = input;
  const knownRole: ChatRoleFact =
    personWrite !== null && personWrite.chatKind !== null
      ? { kind: personWrite.chatKind }
      : { kind: "unavailable", reason: "missing-chat-facts" };
  if (servingHostId === POOL_HOST_ID) {
    return {
      chatRole: knownRole,
      accessVerdict: { kind: "refused", code: "read-only-pool" },
      publication: null,
    };
  }
  if (access.role !== "owner" || !access.canAct) {
    return {
      chatRole: knownRole,
      accessVerdict: { kind: "refused", code: "not-owner" },
      publication: null,
    };
  }
  if (hostRunsOlderTraycer(servingHostId)) {
    return {
      chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
      accessVerdict: { kind: "unavailable", reason: "older-host" },
      publication: null,
    };
  }
  if (personWrite === null) {
    return {
      chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
      accessVerdict: { kind: "unavailable", reason: "missing-chat-facts" },
      publication: null,
    };
  }
  if (
    personWrite.chatKind === "agent" ||
    personWrite.refusal?.code === "AGENT_CHAT_READ_ONLY"
  ) {
    return {
      chatRole: { kind: "agent" },
      accessVerdict: { kind: "refused", code: "agent" },
      publication: null,
    };
  }
  if (personWrite.refusal !== null) {
    switch (personWrite.refusal.code) {
      case "CHAT_BEING_UPDATED":
        return {
          chatRole: { kind: "historical", historical: { state: "updating" } },
          accessVerdict: { kind: "refused", code: "updating" },
          publication: null,
        };
      case CHAT_NOT_CHECKED_CODE:
        return {
          chatRole: {
            kind: "historical",
            historical: { state: "unchecked", reason: "unreachable" },
          },
          accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
          publication: null,
        };
      case CHAT_KIND_CONFLICT_CODE:
        return {
          chatRole: knownRole,
          accessVerdict: { kind: "refused", code: "conflict" },
          publication: null,
        };
      default:
        return {
          chatRole: knownRole,
          accessVerdict: { kind: "unavailable", reason: "missing-chat-facts" },
          publication: null,
        };
    }
  }
  return {
    chatRole:
      personWrite.chatKind !== null
        ? { kind: personWrite.chatKind }
        : { kind: "pending" },
    accessVerdict: { kind: "allowed" },
    publication: null,
  };
}

function openConnectionProtocolFlags(
  status: StreamConnectionStatus,
  client: ChatStreamClientHandle | null,
): Pick<
  ChatSessionState,
  | "draftBlobBridgeSupported"
  | "ultracodeProtocolSupported"
  | "deferredTriggerProtocolSupported"
  | "queuedWorktreeIntentProtocolSupported"
> {
  if (status !== "open") {
    return {
      draftBlobBridgeSupported: false,
      ultracodeProtocolSupported: false,
      deferredTriggerProtocolSupported: false,
      queuedWorktreeIntentProtocolSupported: null,
    };
  }
  return {
    draftBlobBridgeSupported: client?.draftBlobBridgeSupported() ?? false,
    ultracodeProtocolSupported: client?.ultracodeProtocolSupported?.() === true,
    deferredTriggerProtocolSupported:
      client?.deferredTriggerProtocolSupported?.() === true,
    queuedWorktreeIntentProtocolSupported:
      client?.queuedWorktreeIntentProtocolSupported?.() ?? null,
  };
}

/** The answer a snapshot states, `null` when it states none. */
function personWriteOf(snapshot: {
  readonly chatKind?: ChatKind | null;
  readonly personWriteRefusal?: ChatPersonWriteRefusal | null;
}): ChatPersonWriteAnswer | null {
  if (snapshot.personWriteRefusal === undefined) return null;
  return {
    chatKind: snapshot.chatKind ?? null,
    refusal: snapshot.personWriteRefusal,
  };
}
/**
 * The windowed snapshot fields a LATER frame can supersede.
 *
 * Exactly the ones `applyAuthoritativeSnapshot` copies across from
 * `frame.snapshot` without consulting the transcript, plus `queue`, whose
 * merge takes the authoritative list as an input. Everything else the fold
 * produces is derived from the transcript or from store state the delta frames
 * have already updated in place, so replaying it is not a regression.
 *
 * Listed rather than `Partial<...>` of the whole snapshot: a field added to the
 * snapshot that a delta frame can also change has to be added here
 * deliberately, and a `Partial` would silently accept the omission.
 */
type DeferredWindowedSnapshotAux = Pick<
  ChatWindowedSnapshotFrame["snapshot"],
  | "queue"
  | "messageDelivery"
  | "runStatus"
  | "retirementHold"
  | "activeTurn"
  | "turnInProgress"
  | "sendWouldQueue"
  | "backgroundItems"
  | "pendingApprovals"
  | "pendingFileEditApprovals"
  | "pendingInterviews"
  | "worktreeBinding"
  | "missingWorktreePaths"
  | "managedCommands"
  | "heldUpdates"
  | "portForwards"
  // The fallback DTOs qualify under this type's own rule: they are on the
  // windowed snapshot AND `turnStateChanged` supersedes them. Omitting them
  // here would not merely replay a stale value - it would replay it
  // PERMANENTLY, because nothing re-sends a card that has already cleared, so
  // a deferred snapshot landing after a settle would put a dead grace
  // countdown back on screen for the rest of the session.
  | "pendingFallback"
  | "pendingReturn"
  | "lastFailedAttempt"
  // The outcome (D215) is here for the replay rule above AND for a second
  // reason the other three do not have: it is the only one of the four with a
  // consumer that must speak it EXACTLY ONCE. A stale replay is not a stale
  // card there, it is a false announcement of a result that was superseded.
  | "lastFallbackOutcome"
  // The `1.20` live-only estimate, under this type's own rule: a
  // `thinkingTokens` frame or a turn end supersedes it, and replaying it would
  // put back a number from before the newest one.
  | "thinkingTokensEstimate"
>;

function deferredWindowedSnapshotAuxOf(
  snapshot: ChatWindowedSnapshotFrame["snapshot"],
): DeferredWindowedSnapshotAux {
  return {
    queue: snapshot.queue,
    messageDelivery: snapshot.messageDelivery,
    runStatus: snapshot.runStatus,
    retirementHold: snapshot.retirementHold,
    activeTurn: snapshot.activeTurn,
    turnInProgress: snapshot.turnInProgress,
    sendWouldQueue: snapshot.sendWouldQueue,
    backgroundItems: snapshot.backgroundItems,
    pendingApprovals: snapshot.pendingApprovals,
    pendingFileEditApprovals: snapshot.pendingFileEditApprovals,
    pendingInterviews: snapshot.pendingInterviews,
    worktreeBinding: snapshot.worktreeBinding,
    missingWorktreePaths: snapshot.missingWorktreePaths,
    managedCommands: snapshot.managedCommands,
    heldUpdates: snapshot.heldUpdates,
    portForwards: snapshot.portForwards,
    pendingFallback: snapshot.pendingFallback,
    pendingReturn: snapshot.pendingReturn,
    lastFailedAttempt: snapshot.lastFailedAttempt,
    lastFallbackOutcome: snapshot.lastFallbackOutcome,
    thinkingTokensEstimate: snapshot.thinkingTokensEstimate,
  };
}
type ChatSessionSetState = StoreApi<ChatSessionState>["setState"];
type ChatSessionGetState = StoreApi<ChatSessionState>["getState"];
type SendActionInput = {
  readonly set: ChatSessionSetState;
  readonly get: ChatSessionGetState;
  readonly frame: ChatOwnerActionFrame;
  readonly pending: PendingChatActionSeed;
  readonly pendingUserMessage: PendingUserMessage | null;
  readonly retriesActionId?: string;
  /** Requires a grant on the submitting connection before a fresh action is queued. */
  readonly requiresConnectionGrant?: true;
  /** Keeps queued transport work within the account and clear lifetime. */
  readonly transportIsCurrent?: () => boolean;
  /** Settles a request whose responders the host checks; see `sendAction`. */
  readonly responderAction?: true;
};

/**
 * What a send hands back to the composer if it never lands - the pre-submit
 * document plus the annotation cards that left with it. One value so a new
 * restorable composer artifact costs no call-site edits.
 */
export interface ChatSendRestore {
  readonly content: JsonContent;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
  readonly draftDeliveries?: readonly DesktopDraftDelivery[];
  readonly lifetime?: AccountWriteLifetime;
  /** Main still owns this refusal until a window returns the complete prompt. */
  readonly mainDisplaced?: true;
}

function stampChatRestore(
  restore: ChatSendRestore,
  lifetime: AccountWriteLifetime,
): ChatSendRestore {
  return restore.lifetime === undefined ? { ...restore, lifetime } : restore;
}

/** {@link stampChatRestore} for a send that may carry no restore copy. */
function stampedChatRestore(
  restore: ChatSendRestore | null,
  lifetime: AccountWriteLifetime,
): ChatSendRestore | null {
  return restore === null ? null : stampChatRestore(restore, lifetime);
}

/**
 * The composer's staged worktree pick, as a send uses it: whether the slot is
 * suspended, the pick it carries, and the consume at dispatch, which answers
 * how to put the slot back if the send never reaches the wire. A send that is
 * not the composer's (`restore: null`, a person's reaction) leaves the slot
 * alone: the pick belongs to the composer's next message.
 */
interface SendWorktreeStaging {
  readonly suspended: boolean;
  readonly intent: WorktreeIntent | null;
  readonly consume: (clientActionId: string) => () => void;
}

const NO_SEND_WORKTREE_STAGING: SendWorktreeStaging = {
  suspended: false,
  intent: null,
  consume: () => () => undefined,
};

function sendWorktreeStaging(
  restore: ChatSendRestore | null,
  key: WorktreeStagingKey,
): SendWorktreeStaging {
  if (restore === null) return NO_SEND_WORKTREE_STAGING;
  const suspended = stagedWorktreeIntentIsSuspended(key);
  const intent = suspended ? null : readStagedWorktreeIntent(key);
  return {
    suspended,
    intent,
    consume: (clientActionId) => {
      const stagingStore = useWorktreeIntentStagingStore.getState();
      // Unconditional: a dispatch is this slot's current state whether or
      // not it took a pick. Skipping the intent-free case left an earlier
      // action's mark standing, so that action could hand back a choice this
      // send had already superseded. Captured first so a send REFUSED later
      // can put back what this consume displaces - see `rollBackDispatch`.
      const displaced = stagedDispatchDisplacement(key);
      stagingStore.consumeForDispatch(key, clientActionId);
      // The slot goes back exactly as it was found - the pick AND everything
      // the consume displaced. An unconditional consume needs an
      // unconditional rollback.
      return () => {
        stagingStore.rollBackDispatch(key, { intent, displaced });
      };
    },
  };
}

function withDisplacedCustody(
  restore: ChatSendRestore,
  mainDisplaced: boolean,
): ChatSendRestore {
  return mainDisplaced ? { ...restore, mainDisplaced: true } : restore;
}

function withRefusedActionCustody(
  pending: PendingChatAction | null,
  mainDisplaced: boolean,
): PendingChatAction | null {
  return mainDisplaced && pending !== null && pending.restore !== null
    ? { ...pending, restore: withDisplacedCustody(pending.restore, true) }
    : pending;
}

function chatReturnExpired(
  restore: ChatSendRestore,
  actionId: string,
  outstanding: ReadonlySet<string> | null,
): boolean {
  return (
    (restore.lifetime !== undefined &&
      !draftWriteStillCurrent(restore.lifetime)) ||
    (restore.mainDisplaced === true &&
      outstanding !== null &&
      !outstanding.has(actionId))
  );
}

/**
 * One queued row's prompt, held across its cancel's round trip. See
 * {@link ChatSessionState.pendingCancelRestorations}.
 */
export interface PendingCancelRestoration {
  /**
   * The row this cancel targets. The reconnect arm has no ack to read, so the
   * snapshot's queue is its evidence: row gone means the host honoured the
   * cancel, row present means it did not.
   */
  readonly queueItemId: string;
  readonly restore: ChatSendRestore;
}

/** One edited queued prompt, as the composer submitted it. */
export interface SubmitQueueEditInput {
  readonly queueItemId: string;
  /** The editing session whose picked folders the edit carries. */
  readonly editSessionId: string;
  /** The document that goes on the wire in the `queueEdit` frame. */
  readonly content: SendableContent;
  /** The composer's own document and annotation cards - what a hand-back returns. */
  readonly restore: ChatSendRestore;
  readonly settings: ChatRunSettings;
  readonly intent: QueueEditIntent;
  /**
   * The person already confirmed ending the running turn for this steer (the
   * composer's dialog for a settings change). Unconfirmed, a host that would
   * have to end the turn refuses the steer and the queue's dialog asks.
   */
  readonly steerRestartConfirmed: boolean;
  /** The tile submitting the edit: a refusal of its steer opens its dialog. */
  readonly steerInitiatorId: string;
}

/** Who sent a queued steer, and what a queue edit asked for with it. */
export interface QueuedSteerOrigin {
  /** The tile that sent it: a refusal opens that tile's dialog. */
  readonly initiatorId: string;
  /** See {@link SteerRestartRefusal.editSettings}. */
  readonly editSettings: ChatRunSettings | null;
}

/** A queued steer the host refused until the person confirms ending the turn. */
export interface SteerRestartRefusal {
  readonly clientActionId: string;
  readonly queueItemId: string;
  /** The settings the refused steer carried, sent again on confirm. */
  readonly newSettings: ChatRunSettings | null;
  readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
  /**
   * The tile answering the steer. Only its dialog asks while it is live;
   * `null` after it closes lets a surviving or newly opened tile claim it.
   */
  readonly initiatorId: string | null;
  /**
   * The turn running when the host refused. Confirming ends only that turn:
   * once another has started, the steer goes again unconfirmed and the host
   * asks about the turn now running.
   */
  readonly turnId: string | null;
  /**
   * The settings a queue edit asked for, which rode only on this steer: the
   * dialog saves them when the person declines the steer. `null` for a row's
   * own Steer, which changes no settings by itself.
   */
  readonly editSettings: ChatRunSettings | null;
}

export interface PendingUserMessage {
  readonly clientActionId: string;
  readonly messageId: string;
  readonly content: JsonContent;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly sender: UserMessageSender;
  readonly settings: ChatRunSettings;
  readonly timestamp: number;
  /**
   * Pre-submit composer document (no crop atoms) plus its annotation cards.
   * Used when a settled turn never recorded the send, so restore does not
   * inline the wire image atoms or drop the records. `null` for a send that
   * was never the composer's (a person's reaction): there is nothing to hand
   * back, so no pass puts it in the message box or keeps it as a last copy.
   */
  readonly restore: ChatSendRestore | null;
  /**
   * The billing context this send was stamped with at dispatch. Retained for
   * the same reason `settings` is: it dies with the action, so a resend picks
   * up whatever the account picker holds NOW, and billing a different account
   * is exactly the surprise the drift statement exists to prevent.
   */
  readonly accountContext: AccountContext;
  /**
   * The delivery the send was dispatched with. Retained for the same reason
   * `settings` and `accountContext` are: it dies with the action, and a resend
   * takes whatever the composer's submit gesture implies now - so a message
   * queued to land after a safe point can come back and interrupt instead.
   */
  readonly deliveryPolicy: ChatQueueDeliveryPolicy | null;
  /**
   * The staged worktree choice this send consumed at dispatch, carried here so
   * it OUTLIVES the accepted ack. It is copied onto the accepted record too
   * (`AcceptedChatAction.restoreWorktreeIntent`), because the pending action -
   * the other copy - is dropped the moment the ack lands. A send stopped after
   * acceptance but before `messageAccepted` is restored to the composer by the
   * settled pass, and one that dies on a dropped connection by the accepted
   * pass in `reconcileSnapshotChange`; restoring either prompt without its
   * worktree is the silent-local-run {@link restoreStagedWorktreeIntent}
   * exists to prevent.
   */
  readonly restoreWorktreeIntent: WorktreeIntent | null;
  readonly worktreeWriteLifetime?: AccountWriteLifetime;
  /**
   * The host has acknowledged this send: it has the message, so the row is
   * no longer on its way and reads as waiting for the bot. Kept on the row
   * itself, because the accepted record that also says so can be consumed
   * (an opening's handoff) or pruned before `messageAccepted` replaces it.
   */
  readonly hostAcknowledged: boolean;
}

/**
 * The durable outbox tuple a retry may requeue. `generation` is the compare-
 * and-swap guard that prevents a stale card from requeueing a newer attempt;
 * a later host projection also supersedes the accepted renderer action.
 */
export interface InterviewDeliveryRetryIdentity {
  readonly blockId: string;
  readonly settlementId: string;
  readonly deliveryId: string;
  readonly generation: number;
}

export interface PendingChatAction {
  readonly clientActionId: string;
  readonly action: ChatOwnerActionFrame["kind"];
  readonly resumedDraftTake?: true;
  /**
   * Queue row targeted by a queue mutation - edit, cancel, reorder, steer,
   * abort-steer, settings update - and `null` for every other action. The
   * row's own in-flight state is derived from it (`queueItemsInFlight`), which
   * is what stops a second click from sending a second frame before the first
   * is answered. Only `queueCancel` is read for the cancel projection.
   */
  readonly queueItemId: string | null;
  /**
   * Checkpoint targeted by a `restoreCheckpoint`; `null` for every other
   * action. With `revertArtifacts` it is the whole restore frame, so the
   * accepted record can RETRANSMIT the action after a reconnect: the host
   * answers a retried client action id from its durable outcome (or runs the
   * restore again when it never finished), which is the only completion
   * evidence a windowed reconnect can recover - its snapshot carries hydrated
   * transcript rows, and the restore outcome is not one.
   */
  readonly checkpointId: string | null;
  /** See {@link PendingChatAction.checkpointId}; `null` for every other action. */
  readonly revertArtifacts: boolean | null;
  // For `interviewAnswer` / `interviewError`, the interview block this action
  // targets; `null` for every other action. Lets the UI gate exactly the card
  // whose answer/skip is in flight (or accepted-but-unresolved) rather than all
  // interviews, and lets lifecycle resolution drop this block's stale actions.
  readonly interviewBlockId: string | null;
  /** Immutable retry identity; null for all non-delivery-retry actions. */
  readonly interviewDeliveryRetry: InterviewDeliveryRetryIdentity | null;
  /**
   * For `approvalDecision`, the approval it decides; absent for every other
   * action. While the decision is in flight or accepted, the approval takes no
   * second one (`existingApprovalActionId`).
   */
  readonly approvalId?: string;
  /**
   * For `requestAnswer`, `requestDecide` and `requestProvideSecret`, the
   * request it settles, and for `requestInterruptNow` the request it
   * hurries; absent for every other action. While a settling one is in flight or accepted, the request takes
   * no second one (`existingRequestActionId`).
   */
  readonly requestId?: string;
  readonly messageId: string | null;
  readonly restore: ChatSendRestore | null;
  /**
   * The attachment hashes this action put ON THE WIRE, for the ack memo
   * retraction - and carried SEPARATELY from {@link restore} on purpose.
   *
   * `restore` means "the prompt to hand back to the composer", which is a
   * send-only notion and is deliberately `null` for an edit: an edit re-opens
   * its own editor rather than restoring a draft. But the memo retraction is
   * not about restoring anything - it is about the renderer's belief that this
   * host holds these bytes, which a `MISSING_ATTACHMENT_BYTES` refusal falsifies
   * for whatever action carried them. Keying the retraction off `restore` tied
   * the two together and left every edit-and-resend refusal with a stale memo,
   * so the next Edit skipped the upload and was refused again, forever.
   *
   * `null` for actions that carry no content.
   */
  readonly sentContentHashes: ReadonlyArray<string> | null;
  readonly sender: UserMessageSender | null;
  readonly settings: ChatRunSettings | null;
  /** See {@link PendingUserMessage.accountContext}. */
  readonly accountContext: AccountContext | null;
  /**
   * The `sentFromHostId` the frame went out with, frozen here for the same
   * reason `accountContext` is: a hash-only retry re-dispatches the SAME
   * logical send, and the ambient value can move under it. The local identity
   * is not fixed for the app's lifetime - the host directory reseeds it from
   * `null` once the local host enrolls, and adopts a re-enrolled id - so a
   * send made before it resolved must retry naming no machine, not the one
   * that turned up since; the host would otherwise place the retry's routed
   * realm on a machine the user never sent from. `null` for actions that
   * carry no message.
   */
  readonly sentFromHostId: string | null;
  /** See {@link PendingUserMessage.deliveryPolicy}. */
  readonly deliveryPolicy: ChatQueueDeliveryPolicy | null;
  /**
   * Workspace selection consumed when a send goes on the wire. A rejected
   * send restores it to the owner's staging slot together with the composer
   * content, so retrying cannot silently fall back to the prior binding.
   */
  readonly restoreWorktreeIntent: WorktreeIntent | null;
  readonly worktreeWriteLifetime?: AccountWriteLifetime;
  /**
   * Render-only copy of the consumed worktree choice. Unlike the restore copy,
   * this is retired once the host records the message, so retained action
   * bookkeeping cannot mask a newer binding after transcript-window eviction.
   */
  readonly displayWorktreeIntent: WorktreeIntent | null;
  /**
   * A live `messageAccepted` sighting retained across transcript-window
   * eviction until the action ack copies it to `AcceptedChatAction`.
   */
  readonly messageConfirmedByHost: boolean;
  /**
   * Whether this send IS the one inline retry of a refused hash-only send. A
   * `MISSING_ATTACHMENT_BYTES` rejection of a record carrying this surfaces the
   * host's reason rather than retrying again - the retry already carried the
   * bytes, so a second refusal is not about bytes we failed to send.
   */
  readonly hashOnlyRetry: boolean;
  /**
   * The document this action actually SENT, for a `send`; `null` for every
   * other action kind.
   *
   * Distinct from `restore.content` on purpose, and the distinction is the
   * whole point: `restore.content` is the composer's own document, captured
   * before submission appends annotation crop atoms and converts slash
   * commands, and it is what goes back into the composer on a hand-back. This
   * is what the host was given. A retry must rebuild from THIS or it silently
   * drops whatever submission added.
   */
  readonly wireContent: JsonContent | null;
  /**
   * Staging revision immediately after the send consumes its selection. A
   * rejection restores only when the user has made no newer picker choice.
   */
  readonly createdAt: number;
  /**
   * The connection epoch the action's frame was dispatched on (stamped by
   * `sendAction`). An epoch older than the one that produced the current
   * authoritative snapshot means the frame's ack can never arrive (frames
   * and acks are fire-and-forget per connection), so snapshot reconciliation
   * drops such non-message pendings instead of leaving their controls
   * disabled forever. Only `send` is excluded - it reconciles by messageId
   * with composer restoration. A stale `editUserMessage` is swept (its
   * applied edit still shows in the snapshot's messages either way; only
   * its accepted-action bookkeeping entry is skipped).
   */
  readonly connectionEpoch: number;
}

/**
 * A pending action as its creator builds it - `sendAction` stamps the
 * `connectionEpoch` centrally at dispatch time.
 */
export type PendingChatActionSeed = Omit<PendingChatAction, "connectionEpoch">;

export interface FailedSendRestorationState extends ChatSendRestore {
  readonly clientActionId: string;
  /**
   * The message this prompt was sent as, or `null` when the slot's author has
   * no message behind it (a cancelled queue row). Read to find the slot a
   * withdrawn opening must not keep: the host's delivery view is that
   * message's one restorer - see {@link ChatSessionState.messageDelivery}.
   */
  readonly messageId: string | null;
  readonly reason: string;
  /**
   * Whether the path that created this slot ALREADY said the reason on a
   * surface the user can see.
   *
   * Each restored prompt's account is spoken exactly once. The rejection path
   * owns an `errorNotice` and states things there - that is deliberate, and
   * why it is `true` for that path. The two reconcile passes have no such
   * surface, so `ackFailedSendRestoration` speaks for them when the draft
   * lands in the composer.
   *
   * Without this the rejection path would say the same sentence twice, once
   * bare from its own notice and once qualified from the ack.
   */
  readonly stated: boolean;
  /** Decides by the code alone that the app's words go on the next line, and that its notices keep that break. */
  readonly reasonIsRemovedProfile: boolean;
  /**
   * The same account, told for a prompt that could NOT reach the composer.
   *
   * Baked here rather than derived at displacement, on the same rule the rest
   * of this family follows: the evidence is in hand when the slot is built and
   * gone by the time anyone consumes it. The only difference from
   * {@link reason} is `handedBack` - a displaced prompt's binding is released
   * rather than returned, so its worktree clauses have to ask for a re-pick
   * instead of reporting one already made.
   */
  readonly displacedReason: string;
  /**
   * The folders a returned queue edit was saving for its message, which go
   * into the chat's staging slot only when the composer TAKES this draft
   * (`ackFailedSendRestoration`). Staged any earlier, they would ride the
   * chat's next, unrelated send if the draft never got there. A displaced
   * draft or one stashed at teardown names them in `displacedReason` instead.
   * `null` for every other slot: a send's folders go back through its own
   * restore.
   */
  readonly worktreeIntent: WorktreeIntent | null;
}

export interface LiveAssistantMessage {
  readonly turnId: string;
  readonly sender: Extract<
    OpenMessage,
    { readonly role: "assistant" }
  >["sender"];
  readonly blocks: ReadonlyArray<OpenContentBlock>;
  /**
   * `ChatActiveTurn.startedAt` - set once at turn-start and never updated.
   * Mirrors the schema field on persisted `AssistantMessage` so the live row
   * and its persisted form share the same wall-clock anchor.
   */
  readonly startedAt: number;
  readonly blocksVersion: number;
  readonly imageResolutions: ReadonlyArray<{
    readonly messageId: string;
    readonly entry: ImageResolutionEntry;
  }>;
  /** Message owner of the currently streamed blocks' image resolutions. */
  readonly imageResolutionOwnerMessageId?: string | null;
  readonly imageResolutionsVersion: number;
  readonly timestamp: number;
  /**
   * Reasoning effort + service tier the turn is running with, mirrored from
   * `ChatActiveTurn` so the live row and its persisted `AssistantMessage` form
   * carry the same per-turn run metadata.
   */
  readonly reasoningEffort: string | null;
  readonly serviceTier: string | null;
}

export interface SentChatMessageAction {
  readonly clientActionId: string;
  readonly messageId: string;
}

/**
 * A withdrawn opening's prompt, read for the composer by
 * `peekMessageDeliveryRestoration`.
 */
export interface MessageDeliveryRestoration {
  readonly messageId: string;
  /**
   * The delivery revision the prompt was taken from - the one the
   * acknowledgement names.
   */
  readonly revision: number;
  readonly content: JsonContent;
}

/** See {@link ChatSessionState.unacknowledgedDeliveryRestore}. */
export interface UnacknowledgedDeliveryRestore {
  readonly messageId: string;
  readonly expectedRevision: number;
  /** The acknowledgement on the wire, or `null` while none is. */
  readonly clientActionId: string | null;
}

export interface EditUserMessageInput {
  readonly targetMessageId: string;
  readonly content: SendableContent;
  readonly sender: UserMessageSender;
  readonly settings: ChatRunSettings;
  readonly revertFileChanges: boolean;
  // When reverting, also revert the artifact changes in scope (the dialog's
  // checked-by-default "Also revert N artifacts" opt-out). Ignored when
  // revertFileChanges is false.
  readonly revertArtifacts: boolean;
}

export interface AcceptedChatAction {
  readonly clientActionId: string;
  readonly action: ChatOwnerActionFrame["kind"];
  /** Carries an accepted queueCancel projection until host queue truth lands. */
  readonly queueItemId: string | null;
  /** See {@link PendingChatAction.checkpointId}. */
  readonly checkpointId: string | null;
  /** See {@link PendingChatAction.checkpointId}. */
  readonly revertArtifacts: boolean | null;
  // Carried over from the originating `PendingChatAction` so an accepted-but-
  // unresolved interview answer/skip keeps gating its card. `null` for every
  // non-interview action.
  readonly interviewBlockId: string | null;
  readonly interviewDeliveryRetry: InterviewDeliveryRetryIdentity | null;
  /** See {@link PendingChatAction.approvalId}. */
  readonly approvalId?: string;
  /** See {@link PendingChatAction.requestId}. */
  readonly requestId?: string;
  readonly messageId: string | null;
  readonly acceptedAt: number;
  /** Original Enter time, retained across acknowledgement. */
  readonly sentAt?: number;
  /**
   * Structured prompt content carried over from the originating
   * `PendingChatAction` when the host accepts a `send`. The content survives
   * `actionAck`/`messageAccepted` and lives on the accepted record so a later
   * setup-gating `setup.failed` for the same `messageId` can still restore the
   * prompt to the composer, AND so a reconnect snapshot can settle an accepted
   * send that died before the host recorded it - see
   * {@link reconcileSnapshotChange}. `null` for non-`send` actions and after
   * the content has been consumed once by `takeSetupFailedRestoration`.
   */
  readonly restore: ChatSendRestore | null;
  /**
   * The rest of the recovery tuple, for `send` records only.
   *
   * This record used to keep "only what action bookkeeping needs", and that
   * was the whole defect: a send accepted while a turn was running renders as
   * a QUEUED item rather than a `pendingUserMessage`, so `pendingActions` was
   * the only place its recovery fields lived - and the accepted ack moved it
   * here, dropping them. If the connection then died before `queueChanged` or
   * `messageAccepted`, no pass could see it: the snapshot reconciler walks
   * `pendingActions`, the settled pass walks `pendingUserMessages`, and this
   * record was read by nothing. The draft went with it, silently - a dead send
   * with no account, which is the one thing this whole surface promises cannot
   * happen.
   *
   * `null` on every non-`send` action.
   */
  readonly sender: UserMessageSender | null;
  readonly settings: ChatRunSettings | null;
  readonly accountContext: AccountContext | null;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy | null;
  readonly restoreWorktreeIntent: WorktreeIntent | null;
  readonly worktreeWriteLifetime?: AccountWriteLifetime;
  /** See {@link PendingChatAction.displayWorktreeIntent}. */
  readonly displayWorktreeIntent: WorktreeIntent | null;
  /**
   * The connection this send was DISPATCHED on, carried across the accepted
   * ack. Absence from a snapshot is only evidence against an earlier
   * connection's dispatch - the same bar {@link reconcileSnapshotChange}
   * applies to pending sends, and for the same reason.
   */
  readonly connectionEpoch: number;
  /**
   * Whether the HOST has ever confirmed this send - reported it in the
   * transcript, or parked in the queue.
   *
   * Named for the fact rather than the messenger, because confirmation
   * arrives four ways and only one of them is a snapshot: a live
   * `queueChanged` (the common case - it fires promptly on the dispatching
   * connection), a snapshot's messages or queue, `messageAccepted` reporting
   * the message in the transcript, and - for the order where that frame
   * outran the ack - the transcript already holding the message when the ack
   * births this record. The ack itself confirms only that the host RECEIVED
   * the frame and so never counts on its own. A name that said "in snapshot"
   * would be false for the doors most sends actually come through.
   *
   * Absence stops being evidence once presence has been seen. A queued send
   * the user then CANCELS is absent from every later snapshot, and without
   * this the reconnect pass read that absence as death and pushed the
   * deliberately-discarded prompt back at them - on top of the copy the cancel
   * UX already put in the composer (`use-chat-queue-actions` replaces the
   * draft with the canceled item's content). The host's queue is DURABLE
   * across restarts - it is persisted on the chat record and rehydrated on
   * boot - so for an observed send, later absence can only mean the user
   * canceled it or the agent consumed it. Neither is a loss, and neither is
   * ours to narrate.
   *
   * It also covers the cross-client case a clear-on-cancel would miss: another
   * window of the same user cancels, and this client - which observed the item
   * - simply stays quiet.
   */
  readonly confirmedByHost: boolean;
}

/**
 * Discriminated restore-flow state. Collapses the previous trio of
 * mutually-exclusive nullable slots (`restoreInFlight`, `restoreProgress`,
 * `lastRestoreResult`) into a single value so consumers can branch on
 * `restore?.kind` without re-deriving "which slot wins."
 *
 * Lifecycle:
 *   null
 *   → onRestoreStarted    → { kind: "in-flight",   checkpointId, ... }
 *   → onRestoreProgress   → { kind: "progressing", checkpointId, ..., counts }
 *   → onRestoreCompleted  → { kind: "completed",   checkpointId, results }
 *
 * The `kind: "completed"` slot persists after the flow ends so toast and
 * dialog consumers can react to the latest result; a subsequent restore
 * overwrites it.
 */
export type ChatRestoreSlot =
  | {
      readonly kind: "in-flight";
      readonly checkpointId: string;
      readonly restoringUserId: string;
      readonly restoringHostId: string;
      readonly startedAt: number;
      /**
       * Connection epoch the `restoreStarted` frame arrived on. The slot is
       * frame-driven with no snapshot representation, so an in-flight slot
       * whose `restoreCompleted` was lost to a drop would spin forever; the
       * first authoritative snapshot of a NEWER connection clears such a
       * stale slot instead. Trade-off: progress frames refine only an
       * existing slot, so a restore genuinely still running re-surfaces only
       * at its `restoreCompleted` (progress shown until then is lost).
       */
      readonly connectionEpoch: number;
    }
  | {
      readonly kind: "progressing";
      readonly checkpointId: string;
      readonly restoringUserId: string;
      readonly restoringHostId: string;
      readonly startedAt: number;
      readonly processedCount: number;
      readonly totalCount: number;
      /** See the `in-flight` variant. */
      readonly connectionEpoch: number;
    }
  | {
      readonly kind: "completed";
      readonly checkpointId: string;
      readonly finishedAt: number;
      readonly results: ReadonlyArray<RestoreResultEntry>;
    };

type MissingWorktreePathsUpdate =
  | ReadonlyArray<string>
  | ((current: ReadonlyArray<string>) => ReadonlyArray<string>);

/**
 * The chat record MINUS its transcript spine.
 *
 * `ChatSessionState` keeps the transcript in its own `messages`/`events`
 * fields, and the snapshot's `chat` carries the same arrays a second time.
 * Storing both meant every session retained the whole transcript TWICE - on a
 * 40 MB chat across the ~30 live subscriptions a multi-pane workspace holds,
 * that second copy is the larger half of the store's footprint - to serve four
 * scalar reads (`title`, `isTitleEditedByUser`, `settings`, `parentId`).
 *
 * The fields are omitted from the TYPE rather than merely left unassigned, so
 * the compiler is what proves nothing reads them. Anything that needs the
 * transcript reads `state.messages` / `state.events`, which is where the
 * merge, the row projection and (with the windowed transcript) hydration all
 * already look.
 */
export type ChatSessionRecord = Omit<Chat, "messages" | "events">;

/**
 * Drops the transcript arrays off a snapshot's chat record.
 *
 * Written as a destructure so adding a transcript-bearing field to `Chat`
 * cannot silently start being retained again: the omission is expressed once,
 * here and in {@link ChatSessionRecord}, and the two are checked against each
 * other by the return type.
 */
function chatRecordWithoutTranscript(chat: OpenChat): ChatSessionRecord {
  const { messages: _messages, events: _events, ...record } = chat;
  return record;
}

/**
 * What the connection attempts BEFORE the first snapshot have produced - the
 * evidence the chat tile's pre-content body reads (`chat-pre-content.ts`).
 *
 * It exists because a stream can fail forever without ever going terminal. A
 * host that refuses `chat.subscribe` with a RETRYABLE fatal (host 1.2.0 on a
 * chat store a 1.3 host migrated answers `CHAT_OPEN_FAILED` that way, per open
 * attempt, indefinitely) is handled inside the transport as an ordinary drop:
 * it reconnects on its own backoff, so `fatalClose` stays `null` and
 * `snapshotLoaded` stays `false` with nothing to end the spinner. Counting the
 * attempts here - where they are already observed - is what lets the tile say
 * so.
 */
export interface PreSnapshotRetryEvidence {
  /** Failed attempts observed while this session had no snapshot. */
  readonly count: number;
  /** When the first of them was observed (epoch ms). */
  readonly firstAt: number;
  /** The same failure on the local elapsed clock, independent of corrections to Date. */
  readonly firstElapsedAt: number;
  /**
   * The host's own code and reason from the most recent attempt that carried
   * them - an attempt that carries none leaves the last pair standing rather
   * than erasing it. A close for good erases it.
   *
   * Both transports publish a retryable close's details as the `retryCause`
   * of the `reconnecting` transition it causes - a host's `CHAT_OPEN_FAILED`,
   * or a chat session's lifecycle refusal such as `SESSION_NOT_READY` - and
   * that is what fills these. A dropped socket or a failed dial has no cause,
   * so it counts without touching them. They are what the tile's report
   * carries as the host's code.
   */
  readonly code: string | null;
  readonly reason: string | null;
}

/**
 * The streak after one more failed pre-snapshot attempt.
 *
 * `now` is passed in rather than read here so the fold stays pure - the clock
 * read belongs to the caller that observed the failure.
 */
function countPreSnapshotRetry(
  previous: PreSnapshotRetryEvidence | null,
  details: FatalErrorDetails | null,
  now: number,
  elapsedNow: number,
): PreSnapshotRetryEvidence {
  return {
    count: (previous?.count ?? 0) + 1,
    // Stamped by the FIRST failure and never moved: a tile that mounts into
    // this streak dates its wait from here (`chatLoadWaitBeganAt`), which asks
    // how long this load has been failing, not how long ago the newest
    // attempt died.
    firstAt: previous?.firstAt ?? now,
    firstElapsedAt: previous?.firstElapsedAt ?? elapsedNow,
    code: details?.code ?? previous?.code ?? null,
    reason: details?.reason ?? previous?.reason ?? null,
  };
}

export interface ChatSessionState {
  readonly sendWouldQueue?: boolean;
  readonly pendingTurn?: PendingTurn | null;
  readonly turnObservedAt?: number;
  readonly queueTurnContinuity?: boolean;
  readonly heldStop?: {
    readonly messageId: string;
    readonly clientActionId: string;
    /** One cancellation attempt; the Stop still owns this message until it settles. */
    readonly queueCancellation?: {
      readonly clientActionId: string;
      readonly queueItemId: string;
      readonly connectionEpoch: number;
    };
    readonly savedRevision?: number;
  } | null;
  readonly pendingTurnEvidence?: {
    readonly messageId: string;
    readonly turnSeen: boolean;
    readonly savedRevision: number | null;
  } | null;
  readonly sendHostFrameRevision?: number;
  readonly lastSendSnapshotRevision?: number;
  readonly unplacedSendIds?: ReadonlySet<string>;
  readonly drainingQueueItems?: ReadonlyArray<OpenChatQueuedPromptItem>;
  readonly epicId: string;
  readonly chatId: string;
  readonly connectionStatus: StreamConnectionStatus;
  /**
   * Set when the host terminates the `chat.subscribe` stream with a
   * `fatalError` (e.g. `CHAT_INVALID` or `CHAT_NOT_VISIBLE`, each sent under
   * its own code). Drives the tile's error state instead of an indefinite
   * loading spinner when a snapshot never arrives. Cleared on every fresh
   * (re)connect attempt.
   */
  readonly fatalClose: FatalErrorDetails | null;
  readonly poolCopyRefusal: PoolChatCopyRefusal | null;
  readonly poolStreamHandshake: PoolChatStreamHandshake | null;
  readonly snapshotLoaded: boolean;
  /** A checked window on this pool subscription, scoped to one session store. */
  readonly poolSnapshotSubscriptionId: string | null;
  readonly poolChatIdentityMismatch: boolean;
  /**
   * See {@link PreSnapshotRetryEvidence}. `null` while nothing has failed -
   * a fresh session, or one whose snapshot has landed.
   */
  readonly preSnapshotRetries: PreSnapshotRetryEvidence | null;
  /**
   * When a LOADED session was last dropped back into a pre-snapshot wait, or
   * `null` while this session has never finished one.
   *
   * `retry()` clears `snapshotLoaded`, and its two automatic callers - the
   * wake pulse and the host-version move - both
   * reach a session whose transcript is already on screen. The tile's own
   * anchor is its FIRST render for the chat, so without this stamp a tile
   * mounted longer than the deadline would declare the replacement
   * subscription overdue on sight and put the "hasn't loaded yet" card over a
   * fresh attempt that has had no time at all. See `useChatTileLoadWait`.
   *
   * Stamped only when a snapshot HAD landed, so the ordinary first load - and
   * a Try again pressed during one - keeps the tile's anchor and the
   * handle-pending half of the wait still restarts nothing.
   */
  readonly preSnapshotReloadStartedAt: {
    readonly startedAt: number;
    readonly elapsedStart: number;
  } | null;
  /**
   * The connection whose authoritative snapshot established the CURRENT
   * transcript, or `NO_TRANSCRIPT_BASELINE` before the first one lands.
   *
   * Consumers that must tell a live arrival from transcript history read
   * this instead of inferring it from row shape (see `useChatAnnouncements`):
   * a changed value means the transcript was (re)hydrated wholesale - mount,
   * or a reconnect that can backfill rows written while this client was
   * away - so whatever is visible is history. An unchanged value means the
   * client has been connected and watching since the last observation, so
   * anything that appears or settles is live, however it sorts and whenever
   * its timestamps say it happened. Steady-state snapshots on the SAME
   * connection (an authoritative host-side refresh) deliberately keep the
   * value, since those carry live news too.
   */
  readonly transcriptBaselineEpoch: number;
  /**
   * The connection generation, mirrored into state so it can be SUBSCRIBED to.
   *
   * Its partner is {@link transcriptBaselineEpoch}, which is set to this value
   * when a snapshot seats. So the two together answer a question neither can
   * answer alone: `transcriptBaselineEpoch === connectionEpoch` means the
   * visible transcript was hydrated on the connection that is live NOW, and an
   * inequality means THE CURRENT CONNECTION HAS NOT SEATED ITS BASELINE.
   *
   * That is deliberately weaker than "the client reconnected", because two
   * different states produce the inequality and only one of them is a
   * reconnect: a cold mount has never seated anything, and its baseline is
   * `NO_TRANSCRIPT_BASELINE` (**-1**, not `0`) against an epoch of `0`. Both
   * states correctly mean "do not treat what you see as live news yet", which
   * is why one predicate serves both. A consumer that needs to tell them apart
   * tests `transcriptBaselineEpoch === NO_TRANSCRIPT_BASELINE`; it must never
   * infer "reconnecting" from the inequality alone.
   *
   * The reconnect window is short and invisible from outside, and it is exactly
   * where a consumer can mistake reconnect history for live news.
   *
   * A warm remount is the case this exists for. A tile can close and reopen
   * across an automatic reconnect while the store and transport survive: a
   * freshly mounted consumer never personally observed the disconnect, and
   * `snapshotLoaded` still describes the OLD connection. Comparing these two
   * epochs is recoverable from state alone and needs no status history.
   *
   * MIRRORED, not authoritative. The counter itself is a closure variable
   * written only by `bumpConnectionEpoch`, which exists so this field cannot
   * drift from it - a `+= 1` that forgets the mirror would leave every
   * subscriber reading a stale generation with nothing to signal the error.
   * Deliberately NOT `snapshotLoaded`: that flag renders the cached transcript
   * (`ChatSessionMessagesSurface`) and clearing it on reconnect would blank a
   * transcript the reader can legitimately still see.
   */
  readonly connectionEpoch: number;
  /**
   * Bumped whenever a range response seated rows the reader SCROLLED to.
   *
   * The third way transcript data reaches this client, and the one
   * `transcriptBaselineEpoch` cannot describe. That epoch separates "the
   * transcript was rehydrated wholesale" from "we have been watching since the
   * last observation", and on the windowed line neither fits a range: the
   * connection is unchanged and watching, yet the rows that just appeared are
   * settled history the reader travelled backwards to reach, not news.
   *
   * Consumers that would otherwise read a newly-present settled row as a live
   * arrival (see `useChatAnnouncements`, which would announce a turn from last
   * week as it scrolled into view) absorb rows that appear across a change in
   * this counter. Always `0` off the windowed line, where nothing hydrates
   * ranges.
   */
  readonly transcriptHydrationSequence: number;
  /**
   * What each hydrated row renders WITH, by row id.
   *
   * The host projects a row against whole history; a range serves that row's
   * records alone. Every derivation that reads the rows AROUND the one it is
   * drawing therefore gets a different answer from a bounded subset - and in
   * two cases the re-derived row id then disagrees with the skeleton, so the
   * ordinal is suppressed and the row draws unplaced. Those derivations read
   * this instead. See `row-context.ts`.
   *
   * Published in the SAME `set` as the records it describes, so no consumer
   * can observe rows against a previous hydration's context. Empty off the
   * windowed line, where `messages` is the whole transcript and every
   * derivation can still see everything it needs.
   */
  readonly transcriptRowContext: Readonly<Record<string, TranscriptRowContext>>;
  readonly chat: ChatSessionRecord | null;
  readonly access: ChatAccess | null;
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly events: ReadonlyArray<OpenChatEvent>;
  readonly queue: OpenChatQueueState;
  /**
   * The host's delivery view of this chat's opening prompt
   * (`chat.subscribe@1.15`), or `null`: no opening, or a host older than the
   * view, where every path below behaves exactly as it always has.
   *
   * While it names a message - in ANY phase - it is that message's one
   * restorer. No local copy may hand the message back or state it: not a
   * pending or accepted send, not its optimistic row, not the restoration slot,
   * not a setup-failure restore. When it turns `withdrawn`, every such copy is
   * dropped in the same update that seats it, and what goes back to the
   * composer is the view's own `restore`, through
   * `peekMessageDeliveryRestoration`.
   */
  readonly messageDelivery: ChatMessageDeliveryV169 | null;
  /**
   * A withdrawn opening this client put back in its composer and has not yet
   * told the host about (`messageDeliveryRestored`). Kept until that action is
   * acknowledged or the view stops waiting for it: sent as soon as the session
   * can act, and again after a reconnect whose snapshot finds the earlier frame
   * lost with its connection.
   *
   * Mirrored to this device's storage for as long as it is held
   * (`delivery-restore-ack-persistence.ts`), because the composer draft the
   * prompt went into survives a reload and this record would not. A store
   * created for the chat afterwards starts from the mirrored record, so it
   * resends the acknowledgement instead of taking the prompt a second time.
   */
  readonly unacknowledgedDeliveryRestore: UnacknowledgedDeliveryRestore | null;
  /**
   * Host-owned chat run state (`idle | running | stopping`). The single
   * source of truth the GUI reads for its in-progress indicators (response
   * row, composer stop button, sidebar/tab marker). Carried by every
   * `chat.subscribe` snapshot and `turnStateChanged` frame so it covers the
   * first create turn and every multi-turn send, and flips to `stopping` the
   * moment a stop is requested. Never derived on the renderer.
   */
  readonly runStatus: ChatRunStatus;
  readonly retirementHold: ChatRetirementHold | null;
  readonly activeTurn: ChatActiveTurn | null;
  /** Counts observed turn boundaries, including separate ID-less activations. */
  readonly turnLifecycleRevision: number;
  /**
   * Whether the tab's negotiated `chat.subscribe` protocol version understands
   * the `after_safe_point` explicit-steer delivery policy (host handshake
   * minor >= 5). A new renderer paired with a released <=1.4 host must NOT emit
   * `after_safe_point`: that host predates same-turn steering and would inject
   * the message under whatever ordering/settings it does understand. Captured
   * once the stream reaches `open` (the version is stable per connection);
   * `false` until then and on any non-open status, so `Mod-Enter` degrades to
   * the plain-Enter queue alias until steer support is confirmed.
   */
  readonly steerProtocolSupported: boolean;
  /** Own stream's draft-blob bridge capability; false until open and on disconnect. */
  readonly draftBlobBridgeSupported: boolean;
  /** Read the live session before deferring queued-steer consent to the host. */
  readonly queuedSteerRestartConfirmationSupported: () => boolean;
  /**
   * Read the live session: a person's steer with other settings ends the
   * running turn (`true`) or runs after it.
   */
  readonly steerWithOtherSettingsEndsTurn: () => boolean;
  /** `chat.subscribe@1.7` support for detached interview delivery retries. */
  readonly interviewDeliveryRetryProtocolSupported: boolean;
  /**
   * Whether THIS tab's negotiated `chat.subscribe` line can carry
   * `permissionMode: "auto"` on a client frame (`@1.13`), or `null` while the
   * session cannot say - not yet `open`, or a handle without the probe.
   *
   * The mode is OFFERED from the harness catalog line
   * (`agent.gui.listHarnesses@9.1`) and CARRIED on this one, which are
   * different methods and negotiate independently. A composer that gates only
   * on the catalog can light up Auto on a line that then refuses the frame -
   * `projectChatClientFrameForVersion` throws rather than dropping it - so a
   * chat composer has to hold both and this is the half only a session knows.
   */
  readonly autoPermissionModeProtocolSupported: boolean | null;
  readonly ultracodeProtocolSupported: boolean;
  readonly deferredTriggerProtocolSupported: boolean;
  /**
   * Whether THIS tab's line carries requests an agent raised
   * (`chat.subscribe@1.54`). `false` until `open` and on any other status: it
   * gates what this client sends (`requestAnswer`, `attention`).
   */
  readonly requestsProtocolSupported: boolean;
  /**
   * Whether THIS tab's line lets an edit of a queued message carry the folders
   * it should run in (`chat.subscribe@1.47`). `null` until `open` and on any
   * other status, while the session cannot say. The picker stays read-only
   * during a queued row's edit unless this is `true`, and tells the person to
   * update the host only when it is `false`: a reconnect is not an old host.
   */
  readonly queuedWorktreeIntentProtocolSupported: boolean | null;
  /**
   * Whether THIS tab's negotiated `chat.subscribe` line publishes the queue's
   * `pausedReason` (`@1.18`), or `null` while the session cannot say.
   *
   * It decides whether the transcript draws the host's queue-pause notice
   * (`queuePausedNoticeHidden`), which an older line's user needs and a newer
   * line's pill already says. So it gates what a PAST row shows rather than
   * what a frame may carry, and unlike the flags above it keeps its answer
   * through `reconnecting`: dropping to `null` there would take an older
   * host's notices off screen on every reconnect and put them back on the next
   * `open`. The next `open` re-answers it. Keep it with a retained transcript
   * until then, and clear it when the transcript is dropped.
   */
  readonly queuePauseReasonProtocolSupported: boolean | null;
  /**
   * Whether THIS tab's negotiated `chat.subscribe` line sends only open
   * managed commands (`@1.51`), or `null` while the session cannot say.
   * Kept across reconnects like {@link queuePauseReasonProtocolSupported}.
   */
  readonly managedCommandsOpenOnly: boolean | null;
  /**
   * Whether THIS tab's negotiated `chat.subscribe` line carries revisioned
   * history facts (`@1.64`), or `null` while the session cannot say. Kept
   * across reconnects like {@link queuePauseReasonProtocolSupported}.
   */
  readonly historyFactProtocolSupported: boolean | null;
  /**
   * The host's own `isTurnInProgress()`: is a turn genuinely active or
   * activating right now? Narrower than `runStatus !== "idle"`, which also
   * reads "running" for a pending queued item or visible background work
   * outliving the turn - neither of which this corresponds to. `undefined`
   * means an older host that predates this field; consumers should fall back
   * to their own `runStatus`/`activeTurn`/`queue`/`backgroundItems`-derived
   * approximation (see `chat-tile-session-state.ts`) rather than treat a
   * missing value as a fixed true/false for the whole session.
   */
  readonly turnInProgress: boolean | undefined;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly pendingInterviews: ReadonlyArray<ChatPendingInterviewState>;
  /**
   * The chat's open requests, and the settled ones whose answer has not
   * reached the agent yet (`chat.subscribe@1.54`). Empty on an older line.
   */
  readonly pendingRequests: ReadonlyArray<ChatRequest>;
  /**
   * The settlements the stream has told this client, by request id. A closed
   * request leaves {@link pendingRequests} before its settled row is read, and
   * a settlement is final, so a card reads it here until the row says so.
   */
  readonly settledRequests: ReadonlyMap<string, ChatRequestSettlement>;
  /**
   * Requests whose "Interrupt now" the host refused: there was no turn left to
   * end. Only a refusal drops the button, so a reconnect that lost the
   * interrupt's ack leaves it for another press.
   */
  readonly refusedInterruptRequestIds: ReadonlyArray<string>;
  readonly accumulatedFileChanges: ReadonlyArray<ChatAccumulatedFileChange>;
  /**
   * The transcript index and whichever bodies are hydrated, on the windowed
   * line. Empty on every other line, where the whole transcript rides the
   * snapshot and {@link messages} is complete by construction.
   *
   * `messages`/`events` are DERIVED from this on the windowed line - they hold
   * what is hydrated, not what exists. `transcriptWindow.rowCount` is what
   * exists.
   */
  readonly transcriptWindow: TranscriptWindow;
  /**
   * Whole-transcript folds the host computed because a windowed client cannot:
   * the pinned-todo stack, the latest usage, the fork boundary, and the
   * restorable setup interruption (whose event occupies no ordinal at all).
   * `null` off the windowed line, where each is still derived locally.
   */
  readonly transcriptDerived: ChatTranscriptDerived | null;
  /**
   * How many files this chat has touched, per the windowed snapshot - what the
   * accumulated-changes panel paints its collapsed header from before any
   * summary chunk lands. `0` off the windowed line, where
   * {@link accumulatedFileChanges} carries the whole set.
   */
  readonly accumulatedFileChangeCount: number;
  /**
   * Rows rewritten while their span was EVICTED, so the rewrite was dropped.
   *
   * Provenance, not content: the body itself is recovered by the next
   * hydration. What this preserves is that the row's next appearance is NEWS
   * rather than history - see `rewriteMessageInPlace` and
   * `ChatAnnouncementsInput.coldRewrittenMessageIds`. Empty on the legacy
   * line, which evicts nothing.
   */
  readonly coldRewrittenMessageIds: ReadonlySet<string>;
  /**
   * An ordinal a pending transcript JUMP needs hydrated, or `null`.
   *
   * Set by the surface that holds the jump request when its target resolves to
   * a row outside the retained spans, and cleared when the jump is consumed.
   * See {@link requiredHydrationOrdinalsOf}.
   */
  readonly jumpTargetOrdinal: number | null;
  /**
   * The one row chat find needs hydrated to confirm an index hit, or `null`.
   *
   * The host's find index counts text the client may never paint, so an index
   * hit is a CANDIDATE until the client scan reads the row. This names that
   * row's ordinal as required hydration - never a viewport move: the reader
   * stays where they are while find reads.
   *
   * Separate from {@link jumpTargetOrdinal} rather than sharing it, because the
   * two are held by different surfaces with different lifetimes: a reader's
   * jump must not clobber a find read, or the reverse. See
   * {@link requiredHydrationOrdinalsOf}.
   */
  readonly findReadOrdinal: number | null;
  /**
   * The rows a surface outside the transcript shows and so needs hydrated,
   * one entry per hold: a bot thread's post, shown in its thread panel from
   * the channel's row (Tracy Bots T65). Never a viewport move. Separate
   * from the jump and the find read for the same reason they are separate
   * from each other. See {@link requiredHydrationOrdinalsOf}.
   */
  readonly heldReadOrdinals: ReadonlyArray<number>;
  /**
   * The active reader anchor row(s) held by the scrolling timeline, one entry
   * per hold. Protects seated anchor spans from eviction like
   * {@link heldReadOrdinals}, while deferring cold anchor fetches behind
   * settled viewport hydration so moving reader anchors do not send per-step
   * singletons during scroll bursts.
   */
  readonly readerHeldOrdinals: ReadonlyArray<number>;
  /**
   * The accumulated-change SUMMARIES, assembled from the chunk frames.
   *
   * Separate from {@link accumulatedFileChanges} rather than replacing it,
   * because they are different types: a summary carries a digest and counts,
   * not the before/after CONTENTS. `accumulatedFileChanges` stays empty on this
   * line and nothing reads it here - the panel takes a content-free row model
   * both lines produce (`accumulated-change-rows.ts`), and the contents are
   * fetched by digest only by the diff tile a row click opens.
   */
  readonly accumulatedFileChangeSummaries: ReadonlyArray<ChatAccumulatedFileChangeSummary>;
  /**
   * Whether any chunk of the CURRENT summary generation has been accepted.
   *
   * The array above is deliberately retained across a rebuild (see the
   * generation reset), so between the reset and the first replacement chunk it
   * holds the PREVIOUS generation's entries - with the previous digests. A
   * length comparison cannot see that: when the replacement stream's total
   * happens to equal the retained length, which is the common case for a set
   * that has not changed and the certain case for a set that fits one chunk,
   * "delivered === authoritative" is true over entries no chunk of this
   * generation ever sent.
   *
   * So completeness is answered by GENERATION, not by length: false here means
   * the retained array cannot vouch for anything, whatever its length.
   */
  readonly accumulatedSummaryGenerationSeated: boolean;
  /**
   * Whether a replacement generation is being assembled off-screen right now.
   *
   * The public face of the store's private assembly buffer, and the reason it
   * has one: unseated-plus-zero-count is BOTH "a chat with no accumulated
   * changes", which is complete, and "a generation mid-flight whose count a
   * delayed same-epoch snapshot rewound to zero", which is not. Nothing
   * outside this store could tell those apart, so
   * {@link accumulatedSummarySetComplete} read the second as the first and
   * every consumer of it treated an empty published array as authoritative -
   * bundle paths absent from it reading as reverted.
   */
  readonly accumulatedSummaryAssemblyStarted: boolean;
  readonly backgroundItems: ReadonlyArray<BackgroundItem> | undefined;
  /**
   * The live fallback traversal on this chat (`chat.subscribe@1.10`), or
   * `undefined` when there is none.
   *
   * DERIVED per frame by the host and NEVER accumulated here: the durable
   * record outlives the session that produced it, so every frame carrying this
   * key is the whole truth as of that frame. That is why the appliers below
   * assign it straight across instead of taking the `??` fallback
   * {@link backgroundItems} takes - for that field an omitted key means
   * "unchanged", but here `undefined` means "there is no traversal", which is
   * exactly the value that clears the card. A `??` would pin a grace countdown
   * on screen for the rest of the session, and it is the same value an older
   * host's silence produces, so one code path serves both.
   *
   * `undefined` also covers every pre-`1.10` host: the key is stripped from
   * those lines by the host's own projection, so a client on an old host simply
   * never offers the affordances.
   */
  readonly pendingFallback: PendingFallback | undefined;
  /**
   * The switch-back offer (`chat.subscribe@1.10`), or `undefined` when none is
   * up.
   *
   * Same derived-per-frame contract as {@link pendingFallback}, and the same
   * assign-straight-across rule. Read this by VALUE and never by key presence:
   * on a live `1.10` frame the KEY is always set - the host's builders write it
   * unconditionally, with `undefined` meaning "clear the banner" - so a
   * presence test (`"pendingReturn" in frame`) reads as "offer up" forever.
   * The host's own projection tests the key, because ITS question is the mirror
   * one (may this peer see the key at all); a renderer's question is whether
   * there is an offer.
   */
  readonly pendingReturn: PendingReturn | undefined;
  /**
   * The chat's latest terminal failure, when the host would admit a manual
   * rung on it (`chat.subscribe@1.10`, D152/D156) - the error card's Retry /
   * Switch… / Wait-until affordances and nothing else.
   *
   * Same derived-per-frame contract and the same assign-straight-across rule
   * as the two above, and the same BY-VALUE read. Two things about this one
   * specifically:
   *
   * **Never accumulate it.** `undefined` is what HIDES the affordances, and a
   * store that kept its last value would offer Retry on a turn that has since
   * succeeded - the defect D122 closed on the host, arriving through the
   * renderer instead.
   *
   * **`eligibleRungs: []` is a different fact from an absent value.** Absent
   * means no affordances at all; empty means the host walked its guard chain
   * and admitted nothing for this failure (`auth` is exactly that shape). A
   * reader that falls back to offering all three on an empty array rebuilds
   * the dead-button case the field exists to remove.
   */
  readonly lastFailedAttempt: LastFailedAttempt | undefined;
  /**
   * The last CONFIRMED fallback result for the current incident
   * (`chat.subscribe@1.10`, D215), or `undefined` when there is none.
   *
   * Same derived-per-frame contract, same assign-straight-across rule and same
   * BY-VALUE read as the three above. What is different is what a reader may
   * conclude from it, and the two rules below are the host's, not this store's.
   *
   * **Absence is not an outcome.** The key clears when a new traversal arms, so
   * absent means "no confirmed outcome for the current incident" - never
   * success, cancellation or failure. Do not infer one from this key
   * disappearing, and do not infer one from {@link pendingFallback}
   * disappearing either: terminal success, cancel and failure are all absent
   * there too. A consumer that treats absence as a result announces outcomes
   * that never happened.
   *
   * **`sequence` is not a cross-incident counter.** It is a total order over
   * writes to THIS slot, starting at 1 and reset when a new traversal arms, so
   * incident B's `2` is not after incident A's `7`. It orders one incident's
   * writes and nothing else; identity and dedupe belong to `blockId`, which is
   * minted deterministically so a replayed phase re-derives the same string.
   *
   * It replaced a `revision` that could TIE. The settled notice is appended
   * BEFORE the terminal transition commits, so a settle with no intervening
   * transition carried the identical number as the preceding hop's `applied` -
   * and `applied` → `applied` → `settled` is the ordinary shape, not a corner
   * case. `sequence` is minted at the write site from the slot being replaced,
   * so it cannot tie.
   *
   * Not to be confused with `PendingFallback.revision`: a different field on a
   * different DTO, NOT renamed, and the one the cancel verb presents. Two
   * fields named `revision` on neighbouring fallback DTOs is exactly the shape
   * that gets one read for the other, which is half of why this one moved.
   *
   * `assistantMessageId` may point OUTSIDE the bounded tail - that is the whole
   * reason the field exists - so treat it as an anchor for later hydration,
   * never as a row readable from the frame that carried it.
   */
  readonly lastFallbackOutcome: LastFallbackOutcome | undefined;
  /**
   * Why the host keeps this chat on its recorded OpenCode line although the
   * saved selection names the other one (`chat.subscribe@1.38`), for the
   * composer's one line. Snapshot-only, where an ABSENT key clears: the host
   * re-sends the snapshot when the chat moves or the hold changes. `undefined`
   * against a host below `1.38`.
   */
  readonly opencodeLineHeld: OpencodeLineHeld | undefined;
  /**
   * The active turn's thinking-token estimate (`chat.subscribe@1.20`), for the
   * streaming "Thinking" label. Seeded by the snapshot's
   * `thinkingTokensEstimate` (so a reconnect mid-thought is not blank), moved
   * by the light `thinkingTokens` frame, and cleared on the turn-end state
   * `turnStateChanged` already carries. Keyed by the turn it measures; readers
   * go through {@link selectActiveThinkingTokensEstimate}.
   *
   * An estimate for a progress label, never usage.
   */
  readonly thinkingTokens: ChatThinkingTokensReading | null;
  /**
   * The shells this chat created, whatever state they are in - not a subset
   * of {@link backgroundItems}, since a shell outlives the turn that started
   * it. Carried whole by every snapshot and every `managedCommandsChanged`
   * frame, so keeping it current is one assignment.
   *
   * Always an array, never `undefined`: a host too old to send the field has no
   * managed-command subsystem, so it owns no commands and `[]` is the truth
   * rather than a fallback. The surfaces are presence-based and render "old
   * host" and "none yet" identically.
   */
  readonly managedCommands: ReadonlyArray<ChatManagedCommand>;
  /**
   * The subset of {@link managedCommands} whose last output a committed Stop
   * fence is holding back. Carried whole by every snapshot and every
   * `heldUpdatesChanged` frame, so keeping it current is one assignment.
   *
   * Its own field rather than a flag on the command row because a hold is not a
   * property of the command: it belongs to the Stop that captured it, appears
   * and clears without the command's own status moving, and outlives the host
   * process that installed it. Always an array, for the same reason
   * {@link managedCommands} is - a host too old to send it cannot install holds
   * either, so `[]` is the truth and not a fallback.
   */
  readonly heldUpdates: ReadonlyArray<HeldManagedCommandUpdate>;
  /**
   * This agent's port forwards (`chat.subscribe@1.14`). Carried whole by every
   * snapshot and every `portForwardsChanged` frame, so keeping it current is
   * one assignment - the same contract {@link managedCommands} has, and `[]`
   * for the same reason: a host too old to send the field cannot forward a
   * port, so "none" is the truth and not a fallback.
   *
   * The row has no byte or connection counters on purpose (they would re-send
   * this whole set per packet); those live on the host-level listing.
   *
   * Not one of the budgeted whole-set slices, like {@link heldUpdates}: a
   * forward is a deliberate act and its row is a few short strings, so the set
   * cannot grow into something the chat-windows accountant needs to see.
   */
  readonly portForwards: ReadonlyArray<ChatPortForward>;
  /**
   * What the chat's own host answers a person's write (`chat.subscribe@1.52`),
   * from its snapshot and each `personWriteChanged`. A snapshot's answer lands
   * in the same notification as the transcript it was stated beside, on its
   * fold or its deferral; a held snapshot's later fold leaves it as the
   * latest `personWriteChanged` set it. `null` while that host has not said: a
   * host below `1.52`, a copy another serves, or a value that could not be
   * read. A reader takes `null` as unknown, never as open.
   */
  readonly personWrite: ChatPersonWriteAnswer | null;
  /**
   * The serving host's independent role fact and per-subscriber write verdict
   * (`chat.subscribe@1.63`). {@link accessVerdictEpoch} is the connection
   * whose snapshot last stated them, `null` before any did. A reconnect keeps
   * them in force until the new connection's snapshot replaces them, and a
   * refusal the new connection states applies at once. Use
   * {@link effectiveChatRole} and {@link effectiveChatAccessVerdict}, which
   * read `{ kind: "pending" }` only before the first answer.
   */
  readonly chatRole: ChatRoleFact;
  readonly accessVerdict: ChatAccessVerdict;
  readonly publication: ChatPublicationFact | null;
  readonly accessVerdictEpoch: number | null;
  /**
   * The last answer the host gave about whether this subscriber may act.
   * `null` until one has arrived for this account, task and chat. A reconnect
   * leaves it: `pending` and `unavailable` do not decide, and owner controls
   * keep this answer until a deciding verdict, or a snapshot's own
   * `access.canAct` beside an `unavailable` verdict, replaces it.
   */
  readonly subscriberMayAct: boolean | null;
  /**
   * The chat's revisioned history fact (`chat.subscribe@1.64`), from its
   * snapshot and each `chatHistoryChanged`. `null` while the host has not said
   * (before the first snapshot, on a host below `1.64`, or on a published copy).
   */
  readonly history: ChatRevisionedHistoryFact | null;
  /**
   * The `history.revision` a person's `retryHistoryBackfill` press was sent
   * from, until an advanced revision arrives or the connection drops; `null`
   * when no retry is in flight.
   */
  readonly retryingHistoryFromRevision: number | null;
  /**
   * A Codex chat's latest goal (`chat.subscribe@1.67`), from its snapshot and
   * each `codexGoalChanged`; `null` when the thread holds none, on any other
   * chat, or on a host below `1.67`.
   */
  readonly codexGoal: CodexGoal | null;
  /**
   * In-flight per-item background stops, keyed by `taskId` → the
   * `clientActionId` of the stop frame that was sent. An entry exists from the
   * moment its Stop frame is dispatched until the host either removes that item
   * from {@link backgroundItems} (its terminal) or rejects the stop. Drives
   * per-row Stop disabling and the no-duplicate-frame guard - a repeat stop for
   * an already-stopping task is a no-op.
   */
  readonly pendingBackgroundStops: Readonly<Record<string, string>>;
  /**
   * The in-flight "Stop all" background request (its `clientActionId`), or
   * null. Used only while the stop-all frame is outstanding before its ack; the
   * matching ack clears it. Accepted task ids from that ack move into
   * `pendingBackgroundStops`, which then owns per-row disabling until those
   * tasks leave the running list.
   */
  readonly pendingBackgroundStopAll: {
    readonly clientActionId: string;
    readonly taskIds: ReadonlySet<string>;
  } | null;
  /**
   * The in-flight session-scoped background stop (the escalation for commands
   * carrying `individualStopUnavailable`), or null. Two phases:
   * `awaitingTurnEnd` means the turn-stop frame went out first and the
   * session-stop frame is dispatched the moment a turn-state frame reports
   * the turn settled - the host refuses a session stop under a live turn, so
   * the client owns this sequencing. `clientActionId` is the ack handle of
   * whichever frame the current phase is waiting on: the turn-stop frame
   * while `awaitingTurnEnd`, the session-stop frame after. Tracking the
   * phase-one id lets a rejected turn stop (turn genuinely still running)
   * release the escalation instead of stranding it, and lets the reconnect
   * sweep drop either phase when its frame died with the connection.
   * `turnId` is the turn phase one stopped (null when unknown or in phase
   * two): if a DIFFERENT turn is ever seen active, the escalation is stale -
   * a queued turn started meanwhile - and firing at that turn's end would
   * take work the user never confirmed stopping.
   */
  readonly pendingBackgroundSessionStop: {
    readonly clientActionId: string;
    readonly awaitingTurnEnd: boolean;
    readonly turnId: string | null;
  } | null;
  /**
   * The grace-hold lease taken by the destination menu, or `null`.
   *
   * A STREAM lease, which is why it lives here and not in the menu's own React
   * state. `fallback.holdForChoice` freezes the remaining grace window and the
   * host mints a token that binds to this subscription's `connectionId`; the
   * token arrives on the action ack rather than on a frame of its own, so the
   * only place that can see it is the code that reconciles acks.
   *
   * `status` is what the menu renders against. `pending` means the frame is out
   * and the window may still be running - the menu must not claim a pause the
   * engine has not granted, and the card says "countdown paused" only once the
   * DTO itself reports `choosing`. `held` carries the token every later
   * `chat.fallback.chooseTarget` presents. `refused` is a hold the host
   * declined, and the menu closes on it rather than picking against a window it
   * does not hold. `refused` does NOT mean the traversal advanced: an accepted
   * ack that mints no token lands here too (`reconcileFallbackChoiceAck`), and
   * reopening from `choosing` is a normal path since B1.
   *
   * Its lifetime is the SUBSCRIPTION's, not the popover's. A close that
   * beats the ack leaves the obligation standing
   * (`FallbackChoiceLease.releaseRequested`), and an authoritative frame ends
   * the lease only on a real detach or a traversal the host says is over -
   * `reconcileFallbackChoiceLeaseWithFrame` owns both rules.
   */
  readonly fallbackChoiceLease: FallbackChoiceLease | null;
  /**
   * The last manual fallback action the host confirmed, or `null`.
   *
   * An EVENT record rather than a piece of chat state: nothing on the wire
   * clears it, because nothing on the wire un-happens it. Consumers dedupe on
   * `sequence`. See {@link ConfirmedManualFallbackAction}.
   */
  readonly confirmedManualFallbackAction: ConfirmedManualFallbackAction | null;
  /**
   * A fallback action outcome that reached no surface, or `null`.
   *
   * The same kind of EVENT record as {@link confirmedManualFallbackAction}
   * above and cleared by nothing, for the same reason. See
   * {@link UnattendedFallbackOutcome}.
   */
  readonly unattendedFallbackOutcome: UnattendedFallbackOutcome | null;
  readonly restore: ChatRestoreSlot | null;
  /**
   * Restore attempts whose record the durable outcome retired ahead of their
   * `restoreCompleted` frame - the frames still owed on this connection.
   * `onRestoreCompleted` answers a frame from here before it retires a
   * record, so a completion the event already settled does not retire a
   * later attempt's record. See {@link SettledRestoreCompletion}.
   */
  readonly settledRestoreCompletions: ReadonlyArray<SettledRestoreCompletion>;
  readonly pendingActions: Readonly<Record<string, PendingChatAction>>;
  readonly acceptedActions: Readonly<Record<string, AcceptedChatAction>>;
  readonly pendingUserMessages: ReadonlyArray<PendingUserMessage>;
  readonly errorNotices: ReadonlyArray<ChatErrorNotice>;
  /** Last evicted-send refusal, independent of the prompt restoration slot. */
  readonly evictedSendRefusal: { readonly clientActionId: string } | null;
  /**
   * Notices the toast layer has actually SHOWN, by `clientActionId`.
   *
   * Only the eviction rule reads it, and only for `SEND_RESTORED`: that notice
   * is replayable on focus, and the ring is its only replay source, so
   * evicting it before the pane came back deleted the qualifications outright.
   * Once shown it ages like ordinary history. Bounded by the same FIFO cap as
   * the toast layer's own tracker, since an unbounded set keyed by action id
   * grows for the life of a chat.
   */
  readonly deliveredNoticeActionIds: ReadonlySet<string>;
  /**
   * Actions whose LAST-COPY notice (`noticeCarriesOnlyCopy`) the toast layer
   * has shown - the parking hold's release, and only that.
   *
   * A separate axis from {@link deliveredNoticeActionIds} on both counts
   * that matter to a hold. Key: that set answers "did ANY speaker for this
   * action reach the user", and a rejection's own `ACTION_REJECTED` toast
   * shown while the pane was focused answers yes for an action whose
   * `SEND_NOT_RECORDED` notice was stated a moment later, after focus left -
   * so the draft it carries was never seen and the hold read it as released
   * (Codex on 4df091443). Lifetime: that set is a FIFO, and a flood of
   * ordinary notices forgets a draft that WAS shown while its record stays
   * in the ring (last-copy records are never evicted), which turns a shown
   * draft into a permanent veto no refocus can repair - the toaster's own
   * retained tracker suppresses the repeat that would re-mark it. This set
   * is deliberately UNBOUNDED, the same lifetime as the records it answers
   * for and the toaster's `retainedClientActionIds`: one entry per settled
   * send, deduped on insert, and a session loses drafts in ones.
   */
  readonly deliveredLastCopyActionIds: ReadonlySet<string>;
  /**
   * The DOCUMENTS behind the last-copy notices still in the ring, keyed by
   * action id.
   *
   * A last-copy notice is a presentation, and for these sends it is the only
   * custody there is: the action is settled, the prompt is out of
   * `pendingActions`, and the notice's `message` holds the draft only as
   * rendered text. So the handoff at teardown needs the real document, and
   * `ChatErrorNotice` cannot carry it - it is a protocol type, so a field on
   * it would be a wire change.
   *
   * Written wherever a last-copy notice is appended (this store's two sites
   * and the reconciler's `appendedLastCopyPrompts`), dropped when the notice
   * is DELIVERED - the same release point as
   * {@link ChatSessionState.deliveredLastCopyActionIds}, because a prompt the
   * user has actually been shown is no longer the only copy.
   *
   * SIZE: one document per draft this session has actually lost. That is the
   * same ceiling `appendErrorNotice` already argues for its un-evictable
   * last-copy records, deduped on the same key - and this map is strictly
   * shorter-lived than that exemption, which never releases. The documents
   * are ordinarily hash-only (the bytes live in the image partition, which is
   * this epic's whole point); a draft that still carries inline base64 is
   * held whole, which is the cost of being able to hand it back at all.
   */
  readonly lastCopyPrompts: Readonly<Record<string, UnrecoverableSendPrompt>>;
  /**
   * Block ids this session has already OPENED a subagent/workflow card for.
   *
   * The one thing that tells a first `subagent.started` from a late re-emit of
   * it, because nothing on the wire does: a `blockDelta` frame carries no turn
   * identity, and the two events are otherwise the same shape. A repeat is
   * definitionally a SECOND start for a block id, so remembering the first is
   * the whole discriminator.
   *
   * It matters because the two want opposite answers when no row owns the
   * block. A first start must create its card - that is the birth of every
   * subagent card. A re-emit must not: the accumulator deliberately permits one
   * after its turn has completed (Codex resolves the agent nickname
   * asynchronously and re-emits `subagent.started` when it lands), so on the
   * windowed line its row may have been evicted by then, and creating from it
   * would mint a copy of an OLD turn's card under whatever turn is running now.
   *
   * Bounded by the same FIFO shape as {@link deliveredNoticeActionIds}: an
   * unbounded set keyed by block id grows for the life of a chat. Eviction is
   * safe in the direction that matters - a forgotten id only means a re-emit
   * that old is treated as a first start again, which is the behaviour this
   * replaces, and block ids are unique per run so a stale entry cannot deny a
   * genuinely new card.
   */
  readonly openedSubagentCardBlockIds: ReadonlySet<string>;
  /**
   * Content a `queueCancel` will hand back to the composer IF the host accepts
   * it, keyed by the cancel's `clientActionId`.
   *
   * Only rows whose worktree provisioning FAILED get an entry: cancelling one
   * of those is the user abandoning a prompt that never ran, and the prompt is
   * theirs to keep. A row that ran, or is queued behind a healthy setup, is
   * cancelled the way it always was.
   *
   * WHY A SEPARATE SLOT AND NOT `PendingChatAction.restore`. That field is not
   * free storage - {@link acceptedActionHoldsUnrecoveredSend} reads it as the
   * FACT "this record holds the only copy of an unconfirmed send", explicitly
   * "not the action kind, because `restore` already IS this fact: it is `null`
   * on every non-`send` action". A cancel carrying one would read as an
   * unrecovered send that can never be confirmed, and pin its accepted record
   * open against the settlement pass. Same reason it is not on the queue row.
   *
   * WHY CAPTURED AT DISPATCH. The cancelled row leaves `queue.items`, so by ack
   * time its content is gone; and it cannot be handed over at dispatch either,
   * because the host may refuse the cancel and keep the row - see the
   * `WORKTREE_CREATE_FAILED` arm in `onActionAck`. So it is held here across
   * exactly that round trip and consumed by whichever arm answers.
   *
   * TWO ARMS ANSWER, NOT ONE. The ack is the ordinary one; the other is the
   * reconnect snapshot. A cancel the host accepted and acted on can lose its
   * ack to a dying connection, and the snapshot fold then sweeps its pending as
   * an older-epoch non-send - so an ack-only consumer would leave the promised
   * prompt unreturned and this entry orphaned for the life of the store, with
   * its image bytes rooted behind it. {@link PendingCancelRestoration.queueItemId}
   * is carried for exactly that arm: the snapshot's own queue is the evidence
   * of whether the cancel landed.
   */
  readonly pendingCancelRestorations: Readonly<
    Record<string, PendingCancelRestoration | undefined>
  >;
  readonly failedSendRestoration: FailedSendRestorationState | null;
  /**
   * Edited queued prompts whose two frames the host has not both answered,
   * keyed by the `queueEdit` action's id. See {@link QueueEditRecord}: between
   * the composer clearing and those answers this is the only copy of what the
   * user typed, so the image-root sources read it and both the ack and the
   * reconnect snapshot account for it before its action ids go.
   */
  readonly queueEditRecords: QueueEditRecords;
  /**
   * Each queued steer the host refused because it would end the running turn
   * and the person had not confirmed that, from a row's Steer button or a
   * queue edit's Cmd/Ctrl+Enter, oldest first. Two rows steered within one
   * round trip are both refused, so each waits here until its owning tile's
   * confirm dialog takes it ({@link ChatSessionState.takeSteerRestartRefusal}),
   * asks, and sends it again confirmed; the host's notice for a refusal is not
   * shown. A closing tile releases its ownership for another tile to claim.
   */
  readonly steerRestartRefusals: ReadonlyArray<SteerRestartRefusal>;
  /**
   * Sends that have gone {@link UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS} on an
   * open stream without an ack. A DISPLAY fact and nothing else: the pending
   * action is untouched, so a late ack or a later snapshot settles the send
   * exactly as it would have. Read through
   * {@link unconfirmedSendActionIdsOf}, which drops ids whose send has since
   * been answered.
   */
  readonly unconfirmedSendActionIds: ReadonlySet<string>;
  /**
   * Refused hash-only sends this client is quietly re-inlining and resending,
   * keyed by the SETTLED action id each replaces.
   *
   * A map rather than one slot, and that is not a capacity nicety. A single
   * slot made concurrent refusals - ordinary for a host that has lost its blob
   * store - compete for one piece of custody: the second either clobbered the
   * first's record and roots, or was refused recovery and took the loud path,
   * where it then occupied `failedSendRestoration` and left the first with
   * nowhere to hand its prompt back to. Both prompts are real, both need an
   * owner, so each gets one.
   *
   * Every lifecycle consumer that reasons about pending work has to see these:
   * reconciliation (a recovering message is still pending, not stranded),
   * queue merges (its optimistic row is retained by the RECOVERY, since its
   * action is gone), parking (a recovering chat is not idle), the GC root
   * sources, and disposal (which must abandon rather than leave a continuation
   * writing into a dead store).
   */
  readonly hashOnlyRecoveries: Readonly<Record<string, HashOnlyRecoveryState>>;
  readonly currentComposerSettings: ChatRunSettings | null;
  readonly liveAssistantMessage: LiveAssistantMessage | null;
  /**
   * Live token usage for the most recent turn, populated from `usage.updated`
   * runtime events the host emits during streaming and CARRIED through
   * `turn.completed` (with the final event's usage value, if any). The "%
   * context left" chip prefers this over the persisted assistant message's
   * usage, so the value updates live during the turn AND smoothly
   * transitions to the final number at completion (no flash to the prior
   * turn's value while waiting for the post-completion snapshot).
   *
   * Cleared on:
   *   - `turn.started` blockDelta (new turn opens; old value would
   *     mis-attribute)
   *   - `turnStateChanged` with a different activeTurn.turnId (covers
   *     transitions that bypass turn.started, e.g. queue-resume)
   *   - any chat.subscribe snapshot ingest (snapshot is authoritative;
   *     the assistant message's persisted usage takes over)
   *
   * All four harnesses now emit `usage.updated`: Claude via per-message
   * BetaUsage, Codex via thread/tokenUsage/updated, OpenCode via
   * message.updated, Cursor via SendOptions.onDelta.
   */
  readonly liveTurnUsage: TokenUsage | null;
  /**
   * Local-only worktree binding projected from the host's SQLite layer.
   * `null` until the host decides a binding for this owner. Populated by
   * the `chat.subscribe` snapshot and refreshed by `worktreeStateChanged`
   * frames. Not part of the cloud-synced chat record.
   */
  readonly worktreeBinding: WorktreeBinding | null;

  /**
   * `workspacePath`s of binding entries whose effective run directory is missing
   * on disk, computed host-side and carried on the snapshot + every
   * `worktreeStateChanged` frame. Non-empty → the composer blocks send (the
   * host rejects the turn with WORKTREE_MISSING) and offers recovery. Empty
   * under the normal case; never silently demoted to Local.
   *
   * Primary writer is the host stream (snapshot + `worktreeStateChanged`).
   * The chat tile additionally refreshes it from an on-focus
   * `worktree.getBinding` re-query via {@link refreshMissingWorktreePaths} so a
   * restored folder lifts the send-disable without a send or reload.
   */
  readonly missingWorktreePaths: ReadonlyArray<string>;

  /**
   * Overwrite {@link missingWorktreePaths} from an out-of-band fresh recompute -
   * the chat tile's on-focus / pane-activation `worktree.getBinding` re-query,
   * which recomputes the missing set server-side. Lets restoring a missing
   * folder + returning to the window auto-clear the composer's send-disable,
   * the independent recompute trigger that keeps the disable from stranding
   * recovery. A no-op once disposed.
   */
  refreshMissingWorktreePaths: (update: MissingWorktreePathsUpdate) => void;

  /** See the implementation - names the ordinal a pending jump is waiting on. */
  requestTranscriptOrdinal: (ordinal: number | null) => void;
  /** See the implementation - names the ordinal a find index read needs. */
  requestFindReadOrdinal: (ordinal: number | null) => void;
  /** Revalidate the rendered suffix this reader's passive follow attempt needs. */
  requestPassiveFollowBodyProof: (
    fromOrdinal: number,
    readerId: string,
  ) => void;
  /** Retire a reader's attempt after its rendered suffix proves or the view closes. */
  completePassiveFollowBodyProof: (readerId: string) => void;
  /** See the implementation - holds a row hydrated for a surface that shows it. */
  holdTranscriptOrdinal: (ordinal: number) => () => void;
  /** See the implementation - holds the scrolling reader's anchor row hydrated. */
  holdReaderTranscriptOrdinal: (ordinal: number) => () => void;
  /**
   * Re-subscribe after a fatal close. Tears down the existing stream and opens
   * a fresh `chat.subscribe`, clearing `fatalClose` and `snapshotLoaded`. Drives
   * the tile error state's retry affordance.
   */
  retry: () => void;
  retryPoolStream: (handshake: PoolChatStreamHandshake) => void;
  /**
   * {@link retry}, escalated to a transport re-dial first when - and only
   * when - this chat's own transport reports itself SILENT.
   *
   * The entry point for a PERSON: the pane's Retry button. `retry()` alone
   * re-subscribes on the existing session, which is the right answer for every
   * automatic caller and the wrong one for the state this exists for - a
   * session whose host stopped answering, where a fresh `chat.subscribe` would
   * be sent down the same dead channel and the person would press the button
   * again.
   *
   * Deliberately a SECOND action rather than a gate inside `retry()`.
   * `retry()` has two automatic callers - the wake pulse and the host-version
   * move - and neither may drop a socket: they fire on their own schedule,
   * against sessions that are usually healthy, and a gate inside `retry()`
   * would hand both a redial as a side effect.
   */
  retryFromUser: () => void;
  /** Keep the cached transcript readable and report whether a live read started. */
  retryKeepingTranscript: () => boolean | void;
  retryHistoryBackfill: () => void;
  /**
   * Stops this session's transport waiting out its backoff and re-dials now.
   *
   * Keeps the transcript, the snapshot and every pending action exactly as
   * they are - see {@link ChatSessionStoreOptions.wakeTransport} for why that
   * distinction matters, and why this is not {@link retry}.
   */
  wake: () => void;
  /**
   * Which ordinals the transcript viewport is currently showing, from the
   * timeline's viewability pass - the second obligation
   * `planTranscriptHydration` folds in (the first is the tail). `null` means
   * "no placed row is visible" (the pending tail, a concealed surface, the
   * legacy line), which clears the viewport obligation rather than requesting
   * anything. A no-op off the windowed line and once disposed; repeats of the
   * same range are absorbed here, and an identical planned request is not
   * re-sent while the one in flight is unanswered.
   */
  reportVisibleTranscriptRange: (range: OrdinalRange | null) => void;
  sendMessage: (
    input: SendChatSessionMessageInput,
  ) => SentChatMessageAction | null;
  /**
   * Gives a seeded message that is not to be sent back to the composer, the way
   * a refused send comes back.
   */
  returnSeededUserMessage: (input: {
    readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
    readonly draftDeliveries: readonly DesktopDraftDelivery[] | undefined;
    readonly accountContext: AccountContext | undefined;
    readonly messageId: string;
    readonly clientActionId: string;
    readonly content: JsonContent;
    readonly sender: UserMessageSender;
    readonly settings: ChatRunSettings;
    readonly reason: string;
  }) => void;
  /**
   * Sends the initial handoff message reusing its pre-minted ids (shared with
   * the host turn-overlap idempotency gate). The driver's fallback `send`
   * path uses this when the host did not already start the turn from
   * `epic.createChat`'s `initialMessage`, so the same message never double-runs.
   */
  sendSeededUserMessage: (input: {
    readonly browserAnnotations?: ReadonlyArray<BrowserAnnotationRecord>;
    readonly draftDeliveries?: readonly DesktopDraftDelivery[] | undefined;
    readonly deliveryPolicy?: ChatQueueDeliveryPolicy;
    readonly accountContext?: AccountContext | undefined;
    readonly messageId: string;
    readonly clientActionId: string;
    readonly content: SendableContent;
    readonly sender: UserMessageSender;
    readonly settings: ChatRunSettings;
    /**
     * The handoff's own worktree intent - the one the create carried. Rides
     * this frame because the resend can be the first thing that reaches a host
     * which provisioned SYNCHRONOUSLY (a `@1.1` host, a create with no opt-in,
     * a create the host's post-condition sent down its synchronous fallback):
     * there `handleSend` materializes it against the worktree `resolveIntent`
     * already made and adopts it. On the deferred path the resend is a
     * duplicate and this frame is never read.
     */
    readonly worktreeIntent: WorktreeIntent | null;
  }) => SentChatMessageAction | null;
  deleteMessageSuffix: (fromMessageId: string) => string | null;
  editUserMessage: (
    input: EditUserMessageInput,
  ) => SentChatMessageAction | null;
  revertFileChanges: (
    fromMessageId: string | null,
    filePaths: ReadonlyArray<string> | null,
    revertArtifacts: boolean,
  ) => string | null;
  stopTurn: () => string | null;
  /**
   * Open the destination menu on a live grace window: freeze the remainder and
   * ask for a lease. Returns the `clientActionId`, or `null` when there is
   * nothing to hold - no traversal, a traversal in a state the hold does not
   * apply to, or a hold already in flight for it.
   *
   * Reopening while a close's release is still owed returns the IN-FLIGHT
   * request's id and sends no second frame; see
   * `FallbackChoiceLease.releaseRequested`.
   */
  fallbackHoldForChoice: (traversalId: string) => string | null;
  /**
   * Close the menu and resume the frozen remainder.
   *
   * Returns the release frame's `clientActionId` only when a token was
   * actually handed back. `null` covers two different situations: a `refused`
   * hold, which minted nothing, and a `pending` one, whose token has not
   * arrived - the second RECORDS the obligation and discharges it on the ack
   * rather than dropping it. The host resumes the remainder on detach, close
   * and restart regardless, which is why it can never treat this frame as the
   * only way a hold ends.
   */
  fallbackReleaseChoice: () => string | null;
  /**
   * Record a manual fallback action the host answered `applied` to.
   *
   * The store is a MAILBOX here, not a decider: it stamps the sequence and
   * holds the last one. Whether an action is worth announcing, and in what
   * words, belongs to the announcer.
   */
  publishConfirmedManualFallbackAction: (
    input: Omit<ConfirmedManualFallbackAction, "sequence">,
  ) => void;
  /**
   * Record a fallback outcome whose initiating surface had already gone.
   *
   * The same mailbox contract as the action above: the CALLER decides that no
   * mounted surface will report this one, and supplies the sentence. The store
   * stamps a sequence and holds the last.
   */
  publishUnattendedFallbackOutcome: (
    input: Omit<UnattendedFallbackOutcome, "sequence">,
  ) => void;
  stopBackgroundItem: (taskId: string) => string | null;
  stopAllBackgroundItems: () => string | null;
  stopBackgroundSession: () => string | null;
  pauseQueue: () => string | null;
  resumeQueue: () => string | null;
  /**
   * Tell the host this client put a withdrawn opening's prompt back in its
   * composer, naming the revision it restored from, so the host may stop
   * keeping that copy. Recorded first
   * ({@link ChatSessionState.unacknowledgedDeliveryRestore}) and sent when the
   * session can act - now, or after the next snapshot - so a restore made
   * while the connection is down is still acknowledged. Returns the action id
   * when a frame went out, `null` while it waits.
   */
  messageDeliveryRestored: (input: {
    readonly messageId: string;
    readonly expectedRevision: number;
  }) => string | null;
  queueEdit: (queueItemId: string, content: JsonContent) => string | null;
  /**
   * Submit an edited queued prompt as the two frames it travels in, holding the
   * whole submission in a {@link QueueEditRecord} until the host has answered
   * for both. Returns the `queueEdit` action id, or `null` when nothing was
   * dispatched - in which case the caller must leave the draft in the composer.
   */
  submitQueueEdit: (input: SubmitQueueEditInput) => string | null;
  /**
   * Ask the host what became of a send it has not acknowledged, through the
   * recovery this stream already has: a resnapshot while the stream is live,
   * a transport re-dial when the transport itself reports silence (or the line
   * has no resnapshot). Keeps the transcript on screen either way. Never
   * retransmits, and never reads a relay pong as acceptance - only a snapshot
   * naming the message, or its ack, confirms it.
   */
  checkSendDelivery: () => void;
  queueCancel: (queueItemId: string) => string | null;
  queueReorder: (
    queueItemId: string,
    beforeQueueItemId: string | null,
  ) => string | null;
  queueSteerNow: (
    queueItemId: string,
    newSettings: ChatRunSettings | null,
    restartConfirmed: boolean,
    origin: QueuedSteerOrigin,
  ) => string | null;
  /**
   * Removes and returns the steer refusal named, or `null` when it is no
   * longer held. Its tile calls it once the person answers the dialog, after
   * dispatching the frame the answer sent in the steer's place (`null` when it
   * sent none), and the queue edit the steer belonged to follows that frame.
   */
  takeSteerRestartRefusal: (
    clientActionId: string,
    replacement: QueueEditFollowUpReplacement | null,
  ) => SteerRestartRefusal | null;
  /** Release a closed tile's pending and held steers without dropping their payloads. */
  releaseSteerRestartInitiator: (initiatorId: string) => void;
  /** Claim an orphan only if it is still unowned and this tile has no question yet. */
  claimSteerRestartRefusal: (
    clientActionId: string,
    initiatorId: string,
  ) => void;
  queueAbortSteer: (queueItemId: string) => string | null;
  queueSettingsUpdate: (
    queueItemId: string,
    settings: ChatRunSettings,
  ) => string | null;
  updateActivePermissionMode: (permissionMode: PermissionMode) => string | null;
  /**
   * Narrow in-flight profile switch, parallel to
   * `updateActivePermissionMode`: tells the host the chat's CURRENT work
   * should run on `profileId` (of `harnessId` - profile ids are
   * harness-scoped). The host stamps a pre-spawn override from the frame at
   * intake, so a turn still parked on worktree setup adopts the switch
   * before it spawns. Deliberately not a whole-settings frame: model/harness
   * never late-bind into an accepted turn.
   */
  updateActiveProfile: (
    harnessId: GuiHarnessId,
    profileId: string | null,
  ) => string | null;
  // Live-mirror: atomically re-stamp every non-transient pending queued item
  // with the current toolbar settings so the host's stored copy stays current
  // for auto-send. Transient items (steer_requested/steering/injected) keep the
  // settings they locked at steer start and are skipped. `excludeQueueItemId`
  // skips the item open in the composer for editing (it commits its own settings
  // on submit). No-op updates (settings already equal) are not sent.
  restampQueuedItemSettings: (
    settings: ChatRunSettings,
    excludeQueueItemId: string | null,
  ) => void;
  approvalDecision: (
    approvalId: string,
    decision: RuntimeApprovalDecision,
  ) => string | null;
  fileEditApprovalDecision: (
    approvalId: string,
    decision: RuntimeApprovalDecision,
  ) => string | null;
  restoreCheckpoint: (
    checkpointId: string,
    revertArtifacts: boolean,
  ) => string | null;
  interviewAnswer: (
    blockId: string,
    answers: ReadonlyArray<InterviewAnswer>,
  ) => string | null;
  interviewSkip: (
    blockId: string,
    reason: string,
    draftAnswers: ReadonlyArray<InterviewAnswer> | undefined,
  ) => string | null;
  /**
   * Answers a question an agent raised, or skips it with `null`. One answer
   * per request; nothing is sent below `chat.subscribe@1.54`.
   */
  requestAnswer: (
    requestId: string,
    answers: ChatRequestSettlement["answers"] | null,
  ) => string | null;
  /**
   * Decides a permission an agent raised; `note` rides a denial only. One
   * decision per request, as `requestAnswer`.
   */
  decideRequest: (
    requestId: string,
    decision: RequestDecision,
    note: string | null,
  ) => string | null;
  /**
   * Saves the secret a request asked for, or skips it with `null`. One per
   * request, as `requestAnswer`. The value rides the frame only: no state
   * here keeps it.
   */
  provideRequestSecret: (
    requestId: string,
    value: string | null,
  ) => string | null;
  /**
   * Ends the running turn so the agent takes a settled request's answer now.
   * One in flight per request; the host rejects it when nothing runs.
   */
  interruptRequestNow: (requestId: string) => string | null;
  interviewDeliveryRetry: (
    identity: InterviewDeliveryRetryIdentity,
  ) => string | null;
  ackAcceptedAction: (clientActionId: string) => void;
  ackFailedSendRestoration: (clientActionId: string) => void;
  /** A durable send record owns this rejected prompt and its recovery UI. */
  ackRetainedRejectedSend: (clientActionId: string) => void;
  /**
   * Record that THIS notice reached the screen. Called by the toast layer,
   * which is the only thing that knows - see
   * {@link ChatSessionState.deliveredNoticeActionIds}. Takes the notice, not
   * its action id, because the store keeps two delivery axes and the
   * notice's code decides which it writes: every notice marks its action
   * delivered (any speaker), and a last-copy notice also marks
   * {@link ChatSessionState.deliveredLastCopyActionIds}, the parking hold's
   * release. A notice without an action id has nothing to mark.
   */
  markNoticeDelivered: (notice: ChatErrorNotice) => void;
  /**
   * Settle the restoration slot by STATING its prompt instead of handing it to
   * the composer - see {@link displacedRestorationNotice}. Used when the
   * composer already holds a newer draft that must not be overwritten.
   */
  stateFailedSendRestoration: (clientActionId: string) => void;
  /**
   * Returns the locally-cached structured prompt content keyed by
   * `messageId` (the persistent id the host attaches to `setup.failed`)
   * so the chat composer can restore the prompt to the editor.
   *
   * The lookup walks three retention slots in order so worktree setup
   * gating can restore the prompt no matter how the accepted-send acks
   * interleave with the gating event:
   *
   *  1. `pendingUserMessages` - pre-ack send still in flight.
   *  2. `pendingActions` - `messageAccepted` already cleared the user
   *     message buffer but `actionAck` has not yet landed.
   *  3. `acceptedActions` - both `actionAck` and `messageAccepted`
   *     arrived first; the host then rejected the send during
   *     setup gating.
   *
   * Subsequent calls for the same `messageId` return `null` (the
   * `pendingUserMessages` entry is removed; `pendingActions` /
   * `acceptedActions` entries have their `restore` field nulled
   * out) so a duplicate or replayed `setup.failed` event does not
   * double-restore. The matching action records stay in their slots so
   * downstream ack/accept reconciliation continues to work.
   *
   * Always `null` for a message the host's delivery view names
   * ({@link ChatSessionState.messageDelivery}): the view restores that one.
   * Also `null`, with every slot left as it was, while the send still waits on
   * the desktop to settle its draft take
   * ({@link setupFailedRestorationAwaitsCustody}).
   */
  takeSetupFailedRestoration: (messageId: string) => JsonContent | null;
  /**
   * What {@link ChatSessionState.takeSetupFailedRestoration} would hand back
   * for `messageId`, read without clearing any slot: a restore reads it,
   * lands it, and only then takes it.
   */
  peekSetupFailedRestoration: (messageId: string) => JsonContent | null;
  /**
   * The withdrawn opening's prompt, for the composer - once, and only when this
   * client is the one to restore it: the view says `withdrawn` with a
   * `restore`, the viewer owns the chat, neither this store nor another on
   * this device has put it back already (see
   * {@link ChatSessionState.unacknowledgedDeliveryRestore}), and either this
   * store watched the message pending or preparing or no composer has claimed
   * it yet (`restoreClaimed`). A client that watched the
   * withdrawal happen takes the prompt even when another device already has;
   * one that opens the chat afterwards does not push an old prompt into a
   * composer that has moved on.
   *
   * Reading it consumes nothing: the prompt stays claimable until
   * {@link ChatSessionState.settleMessageDeliveryRestoration}. A withdrawal
   * with nothing to restore (an agent's opening, or one a later message
   * already released) is marked handled and returns `null`.
   */
  peekMessageDeliveryRestoration: () => MessageDeliveryRestoration | null;
  /**
   * A peeked prompt that landed: in this window's composer (`restoredHere`),
   * or in the slot another window's restore claimed first. Marks the message
   * handled and retracts the blob acks its images rode on - the host may have
   * withdrawn it for bytes it no longer holds - and, when it landed here, says
   * why it came back, as the restoration slot does. The caller acknowledges
   * with `messageDeliveryRestored` only for a prompt restored here.
   */
  settleMessageDeliveryRestoration: (
    restoration: MessageDeliveryRestoration,
    restoredHere: boolean,
  ) => void;
  /**
   * Registers what a mounted composer of this chat would restore into now
   * (`null` while it cannot take a restore), until the returned call; bound
   * in the commit that mounts it, so no frame can find a mounted composer
   * unregistered. A draft main hands back after a reconnect is called
   * restored only when one of these shows its slot, waits while one cannot
   * take a restore yet, and is given as a copy when none is mounted.
   */
  bindComposerRestoreTarget: (
    resolve: () => ChatDraftAddress | null,
  ) => () => void;
  /**
   * What a restore into this chat's composer claims on this device: the
   * withdrawn message (`message-delivery`), the setup interruption
   * (`setup-interruption`), the refused send (`refused-send`) or the handoff
   * opening whose follow-ups go back (`handoff-follow-ups`) `id` names.
   * `null` without a signed-in owner.
   */
  draftRestoreClaim: (
    kind: ChatDraftRestoreClaim["kind"],
    id: string,
  ) => ChatDraftRestoreClaim | null;
  setCurrentComposerSettings: (settings: ChatRunSettings) => void;
  dispose: () => void;
}

export interface ChatSessionStoreOptions {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly userId: string | null;
  /** A live directory read, also usable while the chat has no mounted reader. */
  readonly readServingHostVersion?: (() => string | null) | undefined;
  /**
   * Injected so this factory never touches `window`. Production passes
   * `createRendererRuntimeEnvironment()`; tests pass a fake.
   */
  readonly environment: RuntimeEnvironment;
  readonly streamClientFactory: ChatStreamClientFactory;
  /**
   * Decides when buffered `blockDelta` batches are folded into the store. A
   * streaming turn can emit dozens of text deltas per second; applying each
   * one as its own `set()` drives a full render-tree rebuild + markdown
   * re-lex per token, which is the dominant source of the renderer's
   * streaming GC churn. Production injects the process-wide coordinator
   * (one rAF + timeout-fallback tick shared by every chat store, with
   * visibility-tiered flush rates); tests inject
   * `IMMEDIATE_STREAM_FLUSH_COORDINATOR` so assertions land on the same tick.
   */
  readonly streamFlushCoordinator: StreamFlushCoordinator;
  readonly onAuthError: (() => void) | null;
  /**
   * Fired when the chat stream delivers a recoverable `code: "auth"` error frame
   * - the host's live signal that the tab's provider CLI signed out mid-turn.
   * The registry wires this to a plain `providers.list` invalidate so the
   * composer's re-auth gate refetches and reads the host's poisoned
   * `unauthenticated` (the host→renderer error frame is the only live push;
   * `providers.list` has no subscription). Distinct from `onAuthError`, which is
   * the Traycer *session* auth (an unauthorized stream close).
   */
  readonly onProviderAuthError: (() => void) | null;
  /**
   * Collapse this session's own transport backoff and re-dial NOW, keeping
   * everything the session holds.
   *
   * Deliberately NOT {@link ChatSessionState.retry}, and the difference is what
   * makes it safe behind a button someone presses while reading. `retry()`
   * tears the stream down and clears `snapshotLoaded`, so the transcript on
   * screen is replaced by its loading state - and any surface gating on
   * "content is showing" loses its own precondition at the same moment. A wake
   * touches no state at all: the socket is already redialing on a backoff, and
   * this only declines to wait for it.
   *
   * Injected because the session owns its transport but the store does not see
   * it. The registry builds the socket, so only the registry can name the
   * connection this wakes - and it must be THIS chat's, never the app-wide one.
   * `null` where no transport was built (a test factory), which reads as
   * nothing to wake.
   */
  readonly wakeTransport: (() => void) | null;
  /**
   * Whether this chat's own transport has been READY and silent for `ms` - the
   * gate on {@link ChatSessionState.retryFromUser}'s escalation.
   *
   * Injected for the same reason as {@link wakeTransport}, and answered by the
   * same socket: the store owns the session, the registry owns the connection,
   * and a predicate resolved anywhere else would report on a transport the
   * person is not waiting for.
   *
   * OPTIONAL, unlike `wakeTransport`, and the asymmetry is deliberate: this is
   * a read whose ABSENCE has a correct answer ("not measured", i.e. never
   * silent, i.e. no escalation), while a missing wake would silently disable a
   * button that exists. Absent and `null` mean the same thing here, so the
   * forty-odd suites that build these options by hand keep the plain
   * re-subscribe without stating it - the same call the transport layer's own
   * `IHostStreamClient.isSilentFor?` makes for the same reason.
   */
  readonly transportSilentFor?: ((ms: number) => boolean) | null;
  /**
   * Redials the computer this chat's transport is opened on, for a person's
   * {@link ChatSessionState.retryFromUser}: a remote session to it that is not
   * ready stops waiting out its backoff rung. Injected because only the
   * registry knows the serving host, which can differ from `hostId`.
   *
   * OPTIONAL for the reason {@link transportSilentFor} is: absent means no
   * redial, the behaviour of the suites that build these options by hand.
   */
  readonly redialTransportHost?: (() => void) | null;
  /**
   * Whether an adjudicated fatal close raises the app's "Agent stream closed
   * unexpectedly" notification. `silent` for a session whose surface says the
   * failure itself, in its own view: a bot's channel and threads, whose
   * opener sets it. OPTIONAL for the reason {@link transportSilentFor} is:
   * absent is `raise`, the behaviour every other session and the suites that
   * build these options by hand already have.
   */
  readonly fatalCloseNotification?: "raise" | "silent";
  /**
   * Whether the chat's own task refuses this person too. While it does not, a
   * chat refused before it ever loaded is still opening (a new task's computer
   * can refuse it before the cloud has the task), so its close raises no
   * notification. OPTIONAL for the reason {@link transportSilentFor} is:
   * absent, every refusal is final.
   */
  readonly taskRefusesAccess?: () => boolean;
  /** An address-open refusal is handled by the tile that filed the expectation. */
  readonly openedByAddress?: boolean;
  /** This attempt starts as a probe until a live view takes over its open stream. */
  readonly backgroundRecovery?: boolean;
  readonly poolRead?: {
    readonly expectedOwnerUserId: string | null;
    readonly requiredHandshake?: PoolChatStreamHandshake;
    /** Called once, on the first snapshot that matched the expected owner. */
    readonly onIdentityMatched?: () => void;
  };
  readonly servingHostId?: string;
}

/**
 * Per-session tracker for error notices already surfaced as toasts. Lives
 * on the store handle (not in React state) so dedupe survives component
 * unmount/remount - switching chat tabs and back must not replay toasts.
 *
 * - `clientActionIds`: notices carrying a client action id dedupe by that
 *   id. Stable across object-identity changes.
 * - `notices`: WeakSet keyed by notice object identity for anonymous
 *   notices (`clientActionId === null`). The notice ring is immutable, so
 *   refs stay stable for the lifetime of the store.
 */
export interface DeliveredNoticeTracker {
  readonly notices: WeakSet<ChatErrorNotice>;
  readonly clientActionIds: Set<string>;
  /**
   * Delivery state for notices the ring never evicts (see
   * `noticeCarriesOnlyCopy`). Deliberately UNBOUNDED, mirroring the exemption
   * on the records themselves: bounded delivery state under an unbounded
   * record set forgets that a draft was already shown, and the next notice to
   * arrive re-traverses the ring and fires the never-expiring toast again.
   * Bounded in practice by the same argument as the ring - one entry per
   * settled send, deduped, and a session loses drafts in ones.
   */
  readonly retainedClientActionIds: Set<string>;
}

interface ChatStreamStatus {
  readonly status: StreamConnectionStatus;
  readonly reason: StreamCloseReason | null;
  readonly retryCause: FatalErrorDetails | null;
  readonly continuity: StreamContinuity;
  readonly poolHandshake: PoolChatStreamHandshake | null;
}

interface StreamNotificationAttempt {
  open: boolean;
  mayNotify: boolean;
}

export interface ChatSessionStoreHandle {
  readonly waitingTriggers?: WaitingTriggers;
  readonly savedSecrets?: SavedSecrets;
  readonly epicId: string;
  readonly chatId: string;
  readonly servingHostId?: string;
  readonly readServingHostVersion?: () => string | null;
  readonly userId: string | null;
  readonly poolOwnerUserId?: string | null;
  /** Hold live demand so a recovery stream can return to ordinary notifications. */
  readonly retainLiveView?: () => () => void;
  /**
   * This live session's place in the order the window built them, fixed when
   * its store is created. The registry replaces a session it evicted with a
   * new store for the same chat whose connection epochs start again, so a
   * transcript baseline names this as well as its epoch. `0` on a published
   * copy, which is no live session and backs no bot's question card.
   */
  readonly sessionGeneration: number;
  readonly store: UseBoundStore<StoreApi<ChatSessionState>>;
  readonly deliveredNotices: DeliveredNoticeTracker;
  /**
   * Beside the ring because `ChatErrorNotice` is a protocol type; keyed by identity,
   * since the ring never copies a notice.
   */
  readonly lineBreakNotices: WeakSet<ChatErrorNotice>;
  /**
   * Completed restores already surfaced as toasts. Completion state remains in
   * the store for the dialog, so delivery lives on the handle to survive task-
   * tab focus changes and component remounts without replaying the result.
   */
  readonly deliveredRestoreCompletionKeys: Set<string>;
  /**
   * Per-surface visibility report feeding the stream-flush coordinator's
   * tiered flush rate. The same chat can render in several surfaces (split
   * panes, keep-alive tabs); the chat counts as visible when ANY reporting
   * surface is visible, and defaults to visible while nothing reports so an
   * unreported store never starves.
   */
  readonly setSurfaceVisibility: (surfaceId: string, visible: boolean) => void;
  readonly clearSurfaceVisibility: (surfaceId: string) => void;
  /**
   * Whether one surface shows this chat in a visible, focused window. The
   * chat attends while ANY surface does; the host is told on each change and
   * on each connection (`attention`, never below `chat.subscribe@1.54`).
   */
  readonly setSurfaceAttending: (surfaceId: string, attending: boolean) => void;
  readonly dispose: () => void;
}

export function isChatRunInProgress(runStatus: ChatRunStatus): boolean {
  return runStatus === "running" || runStatus === "stopping";
}

/**
 * How long an unanswered range or resnapshot request is waited on before its
 * dedup latch is released and the plan re-issued.
 *
 * Generous, because an oversized range rides the BULK lane behind whatever else
 * is queued there. Releasing the latch does NOT cancel the request: the earlier
 * answer stays eligible to seat (its recovery-ledger entry survives), so this
 * deadline governs only how long a possibly-dropped request may suppress a
 * re-ask. Timing it too tight therefore costs a redundant round trip, never a
 * discarded answer - which is what makes a generous value safe on both sides.
 *
 * Module scope rather than the store closure so the helpers that arm it cannot
 * out-order its declaration.
 */
export const HYDRATION_REQUEST_TIMEOUT_MS = 30_000;

// Leave room in the recovery ledger for jumps, questions and the live tail.
// A lost reply must not hold a settled viewport until the request timeout.
const VIEWPORT_READ_CONCURRENCY = 2;
const VIEWPORT_SETTLE_MS = 100;
const VIEWPORT_PRESSURE_SETTLE_MS = 750;

// Leave several scroll steps for the next range to arrive. The host also
// bounds each response by bytes, independently of the number of rows.
const MIN_MOVING_HISTORY_READ_ROWS = 50;
const MAX_HISTORY_READ_ROWS = 80;
const HISTORY_READ_STEPS = 5;
const UPCOMING_READ_SUPPRESS_MS = 750;

// A passive read gets one replacement if it is lost or a live write overtakes it.
const MAX_PASSIVE_READ_ATTEMPTS = 2;

/**
 * How many sent-and-unanswered range requests keep their staleness record.
 *
 * Reached only when the host answers nothing for several timeouts running, so
 * the value just has to be comfortably above the number of re-asks a live
 * connection can stack up. Small enough that the map cannot become a leak on a
 * tab left open against a wedged host.
 *
 * That premise is a constraint on the CALLERS, not a property of the cap: it
 * holds only while nothing mints a request for a range already being answered.
 * Releasing the dedup slot on a frame that did not end the request breaks it -
 * eight aux rebroadcasts then evict the very entry the outstanding answer needs
 * - so a new clear site has to justify itself against this number.
 *
 * The value itself lives on the recovery ledger now, which owns the eviction;
 * re-exported here for the consumers that size scenarios by it.
 */
export { MAX_OUTSTANDING_HYDRATION_REQUESTS };

/**
 * How long a chunked delivery may go quiet before it is treated as stalled
 * rather than slow.
 *
 * Longer than {@link HYDRATION_REQUEST_TIMEOUT_MS} on purpose. That deadline
 * governs a single round trip the client asked for; this one governs the gap
 * BETWEEN chunks of a stream the host is pushing, and firing it early costs a
 * whole-transcript resnapshot rather than one re-request.
 */
export const STREAM_COMPLETION_TIMEOUT_MS = 45_000;

/**
 * How many times a stalled stream may be restarted within one epoch.
 *
 * The recovery restarts the very stream that stalled, so an unbounded retry is
 * a self-sustaining loop against a link that keeps dropping the last frame.
 * Past the cap the client keeps its partial state rather than asking again -
 * which is exactly the behaviour that existed before the watchdog, so the cap
 * degrades to the status quo instead of to something worse.
 */
export const MAX_WATCHDOG_RESTREAMS_PER_EPOCH = 3;

/**
 * How many catch-ups one provisionally seated body may ask for.
 *
 * A catch-up is answered with a slice, and a slice taken while the turn is still
 * writing can be overtaken before it lands: the client then holds a body with
 * the later writes and the answer carries the earlier one, and no merge of the
 * two is sound. Asking again is the repair - the next slice is taken later - but
 * a stream that keeps overtaking would make that a request per round trip for
 * the length of the turn. Past the cap the client keeps what it has and stops
 * asking; the turn's completion rebase re-seats the row from the host, so the
 * cap costs a delayed repair rather than a permanent one.
 */
export const MAX_PROVISIONAL_CATCH_UP_ROUNDS = 3;

/**
 * Is this stream event evidence that the host wrote to the STREAMING turn?
 *
 * Read by the write mark, so it errs towards yes: over-counting costs a request,
 * under-counting can certify an answer that is short of the host. The one thing
 * it rules out is an event the reducer itself will reject as another turn's - a
 * late `usage.updated` from the previous turn, say (see `applyBlockDelta`) -
 * which changes nothing about the active body and so is no evidence at all.
 */
function countsAsActiveTurnWrite(
  event: OpenRuntimeEvent,
  activeTurnId: string,
): boolean {
  if (!("turnId" in event) || typeof event.turnId !== "string") return true;
  return event.turnId === activeTurnId;
}

const EMPTY_QUEUE: OpenChatQueueState = { status: "idle", items: [] };

function chatRunSettingsEqual(a: ChatRunSettings, b: ChatRunSettings): boolean {
  // Keyed by every `ChatRunSettings` field via `satisfies`: adding a field to
  // the type forces an entry here (compile error otherwise), so the
  // comparison can't silently ignore a new field.
  const fieldsEqual = {
    harnessId: a.harnessId === b.harnessId,
    model: a.model === b.model,
    permissionMode: a.permissionMode === b.permissionMode,
    reasoningEffort: a.reasoningEffort === b.reasoningEffort,
    serviceTier: a.serviceTier === b.serviceTier,
    agentMode: a.agentMode === b.agentMode,
    ultracode: a.ultracode === b.ultracode,
    // `??` guards a pre-profile queued item (the field is missing, not
    // `null`, on an old serialized `ChatRunSettings`) so it still compares
    // equal to a fresh ambient commit instead of spuriously restamping.
    profileId: (a.profileId ?? null) === (b.profileId ?? null),
    profileBinding: profileBindingsEqual(a.profileBinding, b.profileBinding),
  } satisfies Record<keyof ChatRunSettings, boolean>;
  return Object.values(fieldsEqual).every((equal) => equal);
}

function nullableChatRunSettingsEqual(
  a: ChatRunSettings | null,
  b: ChatRunSettings | null,
): boolean {
  if (a === null || b === null) return a === b;
  return chatRunSettingsEqual(a, b);
}

export const ACCEPTED_CHAT_ACTION_RETENTION_MS = 5 * 60 * 1_000;
export const MAX_ACCEPTED_CHAT_ACTION_RECORDS = 64;
/**
 * Cap the per-chat error-notice ring. Without this the array grows
 * unbounded - a noisy chat session (lots of rejected actions or repeated
 * errorNotice frames) would leak memory and force every `useShallow`
 * subscriber to compare a longer array on every state update.
 *
 * `ChatTileErrorNoticeToasts` only needs recent entries for toast emission, so
 * older entries are rotated out under FIFO.
 */
export const MAX_ERROR_NOTICE_RECORDS = 32;
/**
 * Cap the delivered-notice client-action-id tracker. Notices with a
 * `clientActionId` are deduped by string id, but strings don't GC out of
 * a `Set` like `WeakSet` entries do - so without a cap the set would grow
 * unbounded over a long-lived chat session. Sized at 4× the notice ring
 * to leave generous headroom for rapid eviction churn while still keeping
 * memory bounded.
 */
export const MAX_DELIVERED_CLIENT_ACTION_IDS = MAX_ERROR_NOTICE_RECORDS * 4;

/**
 * How many opened subagent/workflow card block ids a session remembers.
 *
 * Sized for "cards a live chat can open before an old one's re-emit stops
 * mattering" rather than for the transcript: the window the memory has to
 * cover is one async nickname lookup, and a chat that has opened 256 further
 * cards since is long past it.
 */
export const MAX_OPENED_SUBAGENT_CARD_BLOCK_IDS = 256;
/** Bounds string-key retention while comfortably covering recent restores. */
export const MAX_DELIVERED_RESTORE_COMPLETIONS = 32;

/**
 * Append a reconciler's notice DELTA onto the store's ring. Returns the ring
 * unchanged (same reference) for an empty delta, so a pass with nothing to say
 * never touches the slice.
 */
function appendErrorNoticeDelta(
  notices: ReadonlyArray<ChatErrorNotice>,
  delta: ReadonlyArray<ChatErrorNotice>,
  delivered: ReadonlySet<string>,
): ReadonlyArray<ChatErrorNotice> {
  return delta.reduce(
    (next, notice) => appendErrorNotice(next, notice, delivered),
    notices,
  );
}

function appendErrorNotice(
  notices: ReadonlyArray<ChatErrorNotice>,
  next: ChatErrorNotice,
  /** Ids the toast layer has already shown - see the `SEND_RESTORED` rule. */
  delivered: ReadonlySet<string>,
): ReadonlyArray<ChatErrorNotice> {
  // A last-copy notice is the user's draft, not notice history: the reconcile
  // that emitted it dropped the send's row, so evicting the record destroys
  // the text outright. Before that change an eviction cost a pointer and the
  // row still held the words; now it is the whole loss, so these records are
  // exempt below.
  //
  // Deduping on insert is what keeps that exemption bounded, and it answers
  // the re-emission hazard in the same stroke: at most one un-evictable
  // record per settled send, and a send settles once (its action is dropped
  // when it is stated). So the ring's ceiling is the number of drafts a
  // session has actually lost - ones, in the half-open double-send window
  // that produces them - plus the cap for ordinary history.
  if (noticeCarriesOnlyCopy(next)) {
    const alreadyStated = notices.some(
      (notice) =>
        noticeCarriesOnlyCopy(notice) &&
        notice.clientActionId === next.clientActionId,
    );
    // Never capped, and never counted against ordinary history below.
    return alreadyStated ? notices : [...notices, next];
  }
  // A `SEND_RESTORED` notice is replayable ON PURPOSE - it may arrive while
  // the pane is unfocused, and the qualifications it carries are the only
  // warning that the restored prompt will resend under something else. But
  // the ring is the ONLY replay source, so 32 ordinary notices arriving first
  // silently deleted it before the pane ever came back. It is not a last-copy
  // notice (the draft is safe in the composer, so no permanent pin) - the
  // axis is different: survive EVICTION until DELIVERED, then age normally
  // like any other warning. The same holds for the warning that a handed-back
  // queue edit was saved after all - see `noticeIsHeldUntilDelivered`.
  if (
    noticeIsHeldUntilDelivered(next) &&
    next.clientActionId !== null &&
    !delivered.has(next.clientActionId)
  ) {
    return [...notices, next];
  }
  // The cap applies to ORDINARY history only. Counting total length made the
  // exemption's cost fall on ordinary notices: with the ring full of retained
  // drafts there was one usable slot left, so the next ordinary error evicted
  // the previous one before an inactive pane could ever show it. The exemption
  // protects drafts; it must not quietly shrink everything else.
  const isProtected = (notice: ChatErrorNotice): boolean =>
    noticeCarriesOnlyCopy(notice) ||
    (noticeIsHeldUntilDelivered(notice) &&
      notice.clientActionId !== null &&
      !delivered.has(notice.clientActionId));
  const ordinaryCount = notices.filter((notice) => !isProtected(notice)).length;
  if (ordinaryCount < MAX_ERROR_NOTICE_RECORDS) {
    return [...notices, next];
  }
  const evictable = notices.findIndex((notice) => !isProtected(notice));
  if (evictable === -1) return [...notices, next];
  return [
    ...notices.slice(0, evictable),
    ...notices.slice(evictable + 1),
    next,
  ];
}

/**
 * The two fields a revision-guarded re-stage needs. Structural rather than
 * tied to `PendingChatAction`, because the binding has to survive past the
 * accepted ack that drops the action - `PendingUserMessage` carries the same
 * pair for exactly that reason, and both restore through one guard.
 */
export interface StagedWorktreeIntentSource {
  readonly restoreWorktreeIntent: WorktreeIntent | null;
  readonly worktreeWriteLifetime?: AccountWriteLifetime;
  /**
   * Whose hand-back this is. NOT an ownership CLAIM on the pick - a restored
   * prompt takes the slot whoever consumed it last, which is the whole point
   * of {@link stagedWorktreeIntentAwaitsDispatchOutcome} being ownership-blind.
   * It is here so the staging store can tell its OWN bookkeeping apart from a
   * different, still-pending dispatch's: see `restoreIntentForDispatch`.
   */
  readonly clientActionId: string;
}

/**
 * A swept action's claim on the staged pick.
 *
 * It carries the action id because a sweep hand-back is a PICK hand-back for
 * one specific action, and a pick may only go back to the action that took it
 * - the same rule the rejection ack applies through `rejectionOwnsSlot`. A
 * prompt hand-back is deliberately NOT this type: a restored prompt claims the
 * slot on behalf of whatever the user is about to resend, so it matches on no
 * owner at all.
 */
interface SweptWorktreeClaimant extends StagedWorktreeIntentSource {
  readonly clientActionId: string;
}

/**
 * Keep the background-stop slices in lockstep with the running-only list: a
 * task that has left it has settled, so its Stop is no longer in flight.
 * Extracted so the turn-state updater stays under the complexity budget.
 */
function backgroundStopSlices(
  state: ChatSessionState,
  nextBackgroundItems: ChatSessionState["backgroundItems"],
): Pick<
  ChatSessionState,
  "pendingBackgroundStops" | "pendingBackgroundStopAll"
> {
  return {
    pendingBackgroundStops: reconcileBackgroundStops(
      state.pendingBackgroundStops,
      nextBackgroundItems,
    ),
    pendingBackgroundStopAll: reconcileBackgroundStopAll(
      state.pendingBackgroundStopAll,
      nextBackgroundItems,
    ),
  };
}

/** Drop one last-copy document. `Record` spread is additive, so this is a doing. */
function withoutLastCopyPrompt(
  prompts: Readonly<Record<string, UnrecoverableSendPrompt>>,
  clientActionId: string,
): Readonly<Record<string, UnrecoverableSendPrompt>> {
  const { [clientActionId]: _delivered, ...remaining } = prompts;
  return remaining;
}

/** Merge a reconcile pass's last-copy documents into the map. */
function withLastCopyPrompts(
  prompts: Readonly<Record<string, UnrecoverableSendPrompt>>,
  appended: ReadonlyArray<UnrecoverableSendPrompt>,
): Readonly<Record<string, UnrecoverableSendPrompt>> {
  if (appended.length === 0) return prompts;
  const next = { ...prompts };
  for (const prompt of appended) {
    next[prompt.clientActionId] = { ...next[prompt.clientActionId], ...prompt };
  }
  return next;
}

/** Add a last-copy document to the map, or leave it alone for a `null` send. */
function recordLastCopyPrompt(
  prompts: Readonly<Record<string, UnrecoverableSendPrompt>>,
  send: UnrecoverableSend | null,
): Readonly<Record<string, UnrecoverableSendPrompt>> {
  if (send === null) return prompts;
  return withLastCopyPrompts(prompts, [unrecoverableSendPrompt(send)]);
}

/**
 * The send a rejection is about to state as UNRECOVERABLE, or `null` when this
 * rejection is not one.
 *
 * Shared by the notice and by the `lastCopyPrompts` record beside it, so
 * "which rejections are last copies" is decided once. Two copies of this
 * condition would drift, and the failure mode is silent: a notice with no
 * document behind it looks exactly like a notice.
 */
function rejectionLastCopySend(input: {
  readonly frame: {
    readonly reason: string | null;
    readonly code: string | null;
    readonly clientActionId: string;
  };
  readonly pending: PendingChatAction | null;
  readonly displaced: boolean;
  readonly account: DeadSendAccount | null;
}): UnrecoverableSend | null {
  const pending = input.pending;
  if (
    !input.displaced ||
    pending === null ||
    pending.action !== "send" ||
    pending.restore === null
  ) {
    return null;
  }
  return {
    clientActionId: input.frame.clientActionId,
    ...pending.restore,
    circumstance: messageNotAcceptedCircumstance(
      input.frame.code,
      input.frame.reason,
    ),
    reasonIsRemovedProfile: isRemovedProfileRefusalCode(input.frame.code),
    account: input.account ?? EMPTY_DEAD_SEND_ACCOUNT,
  };
}

/**
 * The statement a rejected action earns.
 *
 * A rejected SEND that could not claim the restoration slot is a dead send
 * neither restored nor stated - the same hole the settle passes closed in
 * rounds 1-4, on the one surface that kept a reason-only notice. It routes
 * through the SAME builder they use rather than a parallel one, so it inherits
 * the inlined text and every qualification clause automatically; a second
 * notice shape here would drift from those the moment either changed.
 *
 * Everything else - a non-send, a send that DID claim the slot, an action with
 * no content - keeps the host's reason, and a non-displaced send with an
 * account adds `deadSendAccountClauses` to it.
 */
function rejectionNotice(input: {
  readonly frame: {
    readonly reason: string | null;
    readonly code: string | null;
    readonly clientActionId: string;
  };
  readonly pending: PendingChatAction | null;
  readonly displaced: boolean;
  /**
   * This send's account, gathered BEFORE the restore ran - `null` when the
   * rejection is not a restorable send. Prepared rather than derived here so
   * the sweep evidence is read while it still exists.
   */
  readonly account: DeadSendAccount | null;
}): ChatErrorNotice {
  const lastCopy = rejectionLastCopySend(input);
  if (lastCopy !== null) {
    // The record keeps the saved draft's form of the sentence; the notice
    // opens with its own.
    return unrecoverableSendNotice({
      ...lastCopy,
      circumstance: messageNotAcceptedNoticeCircumstance(
        input.frame.code,
        input.frame.reason,
      ),
    });
  }
  const reason = rejectionReasonText(
    input.frame.code,
    input.frame.reason,
    "Action rejected.",
  );
  // A rejected send that WINS the slot is restored, so it never reaches
  // `unrecoverableSendNotice` - this is the surface that speaks for it, and
  // `handedBack` is true because its surviving binding went back with it.
  return {
    code: input.frame.code ?? "ACTION_REJECTED",
    message: withAppWordsAfterReason(
      reason,
      input.account === null || input.displaced
        ? ""
        : deadSendAccountClauses(input.account, true),
      isRemovedProfileRefusalCode(input.frame.code),
    ),
    severity: "warning",
    clientActionId: input.frame.clientActionId,
  };
}

/**
 * This rejection's account, or `null` when the frame is not a restorable send
 * and so has nothing to say.
 *
 * Takes the sweep as an ARGUMENT rather than reading it: the caller gathers it
 * before the restore runs, because the restore's own staging write clears the
 * record this describes.
 */
function rejectionEvidence(
  pending: PendingChatAction | null,
  worktree: WorktreeSweepAccount,
  superseded: boolean,
  currentSettings: ChatRunSettings | null,
): DeadSendAccount | null {
  if (pending === null || pending.action !== "send") return null;
  if (pending.restore === null) return null;
  return {
    worktree: { ...worktree, superseded },
    sentSettings: pending.settings,
    currentSettings,
    sentAccountContext: pending.accountContext,
    currentAccountContext: useAccountContextStore.getState().accountContext,
    sentDeliveryPolicy: pending.deliveryPolicy,
  };
}

/**
 * The slot a rejected SEND claims, or `null` when this rejection claims none.
 *
 * Third winner path, same obligation: the send whose prompt is going back to
 * the composer is the one about to be resent, so it is the one that has to
 * hear what changed underneath it. Worktree first, then the run
 * qualifications - the same clause order the statement path uses.
 */
function rejectionRestoration(input: {
  readonly state: ChatSessionState;
  readonly pending: PendingChatAction | null;
  readonly frame: {
    readonly clientActionId: string;
    readonly reason: string | null;
    readonly code: string | null;
  };
  readonly account: DeadSendAccount | null;
}): FailedSendRestorationState | null {
  const { state, pending, frame } = input;
  if (state.failedSendRestoration !== null) return null;
  if (pending?.action !== "send" || pending.restore === null) {
    return null;
  }
  const reason = rejectionReasonText(
    frame.code,
    frame.reason,
    "Message was not accepted.",
  );
  const reasonIsRemovedProfile = isRemovedProfileRefusalCode(frame.code);
  return {
    clientActionId: frame.clientActionId,
    messageId: pending.messageId,
    ...pending.restore,
    reason: withAppWordsAfterReason(
      reason,
      input.account === null ? "" : deadSendAccountClauses(input.account, true),
      reasonIsRemovedProfile,
    ),
    displacedReason: withAppWordsAfterReason(
      reason,
      input.account === null
        ? ""
        : deadSendAccountClauses(input.account, false),
      reasonIsRemovedProfile,
    ),
    // This path owns a notice and says it there, so the ack stays quiet.
    stated: true,
    reasonIsRemovedProfile,
    worktreeIntent: null,
  };
}

/**
 * A delayed frame cannot withdraw an opening already known to have started.
 * Revisions are comparable only for the same message.
 */
function latestMessageDelivery(
  current: ChatMessageDeliveryV169 | null,
  next: ChatMessageDeliveryV169 | null | undefined,
): ChatMessageDeliveryV169 | null {
  return current &&
    next &&
    current.messageId === next.messageId &&
    current.revision > next.revision
    ? current
    : (next ?? null);
}

/** The message a delivery view names, or `null` without one. */
function deliveryMessageIdOf(
  delivery: ChatMessageDeliveryV169 | null,
): string | null {
  return delivery === null ? null : delivery.messageId;
}

/**
 * What a rejected action leaves behind for the user: a person's reaction's
 * ({@link refusedReactionSurfaces}), or any other action's
 * ({@link actionRejectionSurfaces}).
 */
function rejectionSurfaces(input: {
  readonly lineBreakNotices: WeakSet<ChatErrorNotice>;
  readonly state: ChatSessionState;
  readonly pending: PendingChatAction | null;
  readonly frame: {
    readonly reason: string | null;
    readonly code: string | null;
    readonly clientActionId: string;
  };
  readonly account: DeadSendAccount | null;
}): Pick<
  ChatSessionState,
  "failedSendRestoration" | "errorNotices" | "lastCopyPrompts"
> {
  return refusedReactionSurfaces(input) ?? actionRejectionSurfaces(input);
}

/**
 * A person's reaction the host refused is said, and nothing comes back: it
 * never was text in the message box, and its mark goes with its row. Read from
 * what went on the wire: a reaction carries no restore copy. `null` for every
 * other action.
 */
function refusedReactionSurfaces(input: {
  readonly lineBreakNotices: WeakSet<ChatErrorNotice>;
  readonly state: ChatSessionState;
  readonly pending: PendingChatAction | null;
  readonly frame: {
    readonly reason: string | null;
    readonly code: string | null;
    readonly clientActionId: string;
  };
  readonly account: DeadSendAccount | null;
}): Pick<
  ChatSessionState,
  "failedSendRestoration" | "errorNotices" | "lastCopyPrompts"
> | null {
  const { state, pending, frame } = input;
  if (
    pending?.action !== "send" ||
    pending.wireContent === null ||
    personReactionOfContent(pending.wireContent) === null
  ) {
    return null;
  }
  return {
    failedSendRestoration: state.failedSendRestoration,
    errorNotices: appendErrorNotice(
      state.errorNotices,
      {
        code: frame.code ?? "ACTION_REJECTED",
        // An evicted chat's refusal fails in the words of any failed send:
        // a reaction's own (`actionRejectionSurfaces` for a message's).
        message: isEvictedChatRefusal(frame.code)
          ? PERSON_REACTION_NOT_SENT_MESSAGE
          : rejectionReasonText(
              frame.code,
              frame.reason,
              PERSON_REACTION_NOT_SENT_MESSAGE,
            ),
        severity: "warning",
        clientActionId: frame.clientActionId,
      },
      state.deliveredNoticeActionIds,
    ),
    lastCopyPrompts: state.lastCopyPrompts,
  };
}

/**
 * What a rejected action leaves behind for the user: the restoration slot it
 * claims, the notice that says why, and the last copy of a prompt that lost the
 * slot.
 *
 * Nothing, for a send of a message the host's delivery view names: the view is
 * that prompt's one restorer ({@link ChatSessionState.messageDelivery}) and says
 * why itself, so a slot here would put the prompt in the composer a second time
 * and a notice would tell the user twice. The host refuses such a resend only
 * once the opening is withdrawn, with the reason the view already carries.
 */
function actionRejectionSurfaces(input: {
  readonly lineBreakNotices: WeakSet<ChatErrorNotice>;
  readonly state: ChatSessionState;
  readonly pending: PendingChatAction | null;
  readonly frame: {
    readonly reason: string | null;
    readonly code: string | null;
    readonly clientActionId: string;
  };
  readonly account: DeadSendAccount | null;
}): Pick<
  ChatSessionState,
  "failedSendRestoration" | "errorNotices" | "lastCopyPrompts"
> {
  const { state, pending, account } = input;
  // A send the host refused for an evicted chat fails in the words of any
  // failed send, whichever surface ends up saying it.
  const frame =
    pending?.action === "send" && isEvictedChatRefusal(input.frame.code)
      ? { ...input.frame, reason: EVICTED_SEND_FAILED_MESSAGE }
      : input.frame;
  if (
    (pending?.action === "send" &&
      messageDeliveryNames(state.messageDelivery, pending.messageId)) ||
    // A refused frame of a queue-edit submission is stated by its record
    // (`queueEditSurfacesForAck`), which knows what the bare refusal cannot:
    // whether the edited text is coming back, or was saved with only the
    // settings or the steer left out. The generic notice here would say "the
    // queued prompt is no longer pending" once per frame and neither.
    queueEditRecordForAction(state.queueEditRecords, frame.clientActionId) !==
      null ||
    // A steer refused for want of confirmation is asked about by the queue's
    // confirm dialog (`steerRestartRefusals`), not reported as a failure.
    frame.code === QUEUE_STEER_RESTART_UNCONFIRMED_CODE ||
    // An interrupt refused for want of a turn to end is no failure: the
    // request's card drops its button.
    pending?.action === "requestInterruptNow"
  ) {
    return {
      failedSendRestoration: state.failedSendRestoration,
      errorNotices: state.errorNotices,
      lastCopyPrompts: state.lastCopyPrompts,
    };
  }
  const noticeInput = {
    frame,
    pending,
    // Displaced: the slot was already taken when this rejection landed, so
    // first-writer-wins gave this prompt nothing.
    displaced: state.failedSendRestoration !== null,
    account,
  };
  const notice: ChatErrorNotice = lostRequestRace(pending, frame.code)
    ? {
        code: "REQUEST_ALREADY_ANSWERED",
        message: "This was already answered.",
        severity: "info",
        clientActionId: frame.clientActionId,
      }
    : rejectionNotice(noticeInput);
  if (isRemovedProfileRefusalCode(frame.code)) {
    input.lineBreakNotices.add(notice);
  }
  return {
    // Single slot, first writer wins until `ackFailedSendRestoration` clears
    // it - the same rule `reconcileSnapshotChange` and the settled-turn pass
    // already follow. Two rejections landing before the composer consumes the
    // first would otherwise leave the earlier (longer-waiting) content
    // unreachable.
    failedSendRestoration:
      rejectionRestoration({ state, pending, frame, account }) ??
      state.failedSendRestoration,
    errorNotices: appendErrorNotice(
      state.errorNotices,
      notice,
      state.deliveredNoticeActionIds,
    ),
    lastCopyPrompts: recordLastCopyPrompt(
      state.lastCopyPrompts,
      rejectionLastCopySend(noticeInput),
    ),
  };
}

/**
 * Whether a refused answer to a request lost the race to another window's or
 * a teammate's. Nothing failed, so it is said calmly, with nothing to report,
 * and the host's own warning for it is not shown.
 */
function lostRequestRace(
  pending: PendingChatAction | null,
  code: string | null,
): boolean {
  return (
    (pending?.action === "requestAnswer" ||
      pending?.action === "requestDecide" ||
      pending?.action === "requestProvideSecret") &&
    (code === "REQUEST_SETTLED" || code === "REQUEST_NOT_FOUND")
  );
}

/**
 * Whether `userId` sent the opening `state.messageDelivery` describes, so its
 * withdrawn prompt goes back to that person's composer. A chat on a Team
 * computer belongs to the computer, so the host names the sender. A host below
 * `chat.subscribe@1.69` does not, and the chat's owner is the sender there.
 */
export function messageDeliveryIsFrom(
  state: Pick<ChatSessionState, "access" | "messageDelivery">,
  userId: string | null,
): boolean {
  const senderUserId = state.messageDelivery?.senderUserId;
  if (senderUserId !== undefined) return senderUserId === userId;
  return state.access?.role === "owner" && state.access.ownerUserId === userId;
}

/**
 * Whether the host's delivery view names this message, in any phase - which
 * makes the view its one restorer and every local copy of it silent. See
 * {@link ChatSessionState.messageDelivery}.
 */
function messageDeliveryNames(
  delivery: ChatMessageDeliveryV169 | null,
  messageId: string | null,
): boolean {
  return delivery !== null && delivery.messageId === messageId;
}

/**
 * The message a withdrawn opening names, or `null` for every other view. The
 * rendered transcript drops that row the moment the view says so, rather than
 * when the host's own removal arrives - on the windowed line that is a reindex
 * and a resnapshot later.
 */
export function withdrawnMessageDeliveryId(
  delivery: ChatMessageDeliveryV169 | null,
): string | null {
  return delivery?.state.phase === "withdrawn" ? delivery.messageId : null;
}

/**
 * The opening message whose delivery has reached `"started"`, or `null`.
 * Once started, the host owns the row's lifecycle (including removal on edit),
 * so an unconsumed handoff must not resurrect it from the client's opening copy.
 */
export function startedMessageDeliveryId(
  delivery: ChatMessageDeliveryV169 | null,
): string | null {
  return delivery?.state.phase === "started" ? delivery.messageId : null;
}

/**
 * Whether the host is still keeping `messageId`'s withdrawn prompt for a
 * composer to claim - the one thing a `messageDeliveryRestored` tells it. Once
 * the view names another message, a later message has released the prompt, or
 * a composer has claimed it, an acknowledgement changes nothing.
 */
function deliveryAwaitsRestoreAck(
  delivery: ChatMessageDeliveryV169,
  messageId: string,
): boolean {
  if (delivery.messageId !== messageId) return false;
  const state = delivery.state;
  return (
    state.phase === "withdrawn" &&
    state.restore !== null &&
    !state.restoreClaimed
  );
}

type OpeningCopySlices = Pick<
  ChatSessionState,
  | "pendingActions"
  | "acceptedActions"
  | "pendingUserMessages"
  | "queue"
  | "hashOnlyRecoveries"
  | "failedSendRestoration"
>;

/**
 * Every copy this client still holds of an opening the host has withdrawn,
 * dropped - a patch for the update that seats the withdrawal to spread, so no
 * frame ever shows the withdrawal beside a copy of what it withdrew.
 *
 * The view is that prompt's one restorer
 * ({@link ChatSessionState.messageDelivery}), so a copy that outlived the
 * withdrawal would be a second one waiting for a door: a send record
 * `takeSetupFailedRestoration` or a later reconcile could hand back once the
 * view moves on, an optimistic row keeping edit and delete gated off, a
 * recovery that would resend a message the host has closed, a restoration slot
 * the handoff driver would put in the composer. Empty for every other view,
 * which leaves the slices exactly as they were.
 */
function withoutWithdrawnOpeningCopies(
  slices: OpeningCopySlices,
  delivery: ChatMessageDeliveryV169 | null,
): Partial<OpeningCopySlices> {
  const messageId = withdrawnMessageDeliveryId(delivery);
  if (messageId === null) return {};
  const isCopy = (record: {
    readonly action: ChatOwnerActionFrame["kind"];
    readonly messageId: string | null;
  }): boolean => record.action === "send" && record.messageId === messageId;
  return {
    pendingActions: withoutMatchingRecords(slices.pendingActions, isCopy),
    acceptedActions: withoutMatchingRecords(slices.acceptedActions, isCopy),
    pendingUserMessages: slices.pendingUserMessages.some(
      (message) => message.messageId === messageId,
    )
      ? slices.pendingUserMessages.filter(
          (message) => message.messageId !== messageId,
        )
      : slices.pendingUserMessages,
    queue: removeOptimisticQueuedItemByMessageId(slices.queue, messageId),
    hashOnlyRecoveries: withoutMatchingRecords(
      slices.hashOnlyRecoveries,
      (recovery) => recovery.messageId === messageId,
    ),
    failedSendRestoration:
      slices.failedSendRestoration?.messageId === messageId
        ? null
        : slices.failedSendRestoration,
  };
}

/** The record without the entries `matches` picks - the same object when none. */
function withoutMatchingRecords<T>(
  record: Readonly<Record<string, T>>,
  matches: (value: T) => boolean,
): Readonly<Record<string, T>> {
  const kept = Object.entries(record).filter(([, value]) => !matches(value));
  return kept.length === Object.keys(record).length
    ? record
    : Object.fromEntries(kept);
}

/**
 * Drop the accepted records a settling pass - snapshot or live turn-state -
 * just declared dead. `Record` spread is additive, so a removal needs doing
 * rather than expressing.
 */
function withoutSettledAcceptedActions(
  acceptedActions: Readonly<Record<string, AcceptedChatAction>>,
  settled: ReadonlySet<string>,
): Readonly<Record<string, AcceptedChatAction>> {
  if (settled.size === 0) return acceptedActions;
  return Object.fromEntries(
    Object.entries(acceptedActions).filter(([id]) => !settled.has(id)),
  );
}

/**
 * ...and the optimistic queue rows that were standing in for them. A settled
 * send will never be confirmed, so its row would otherwise sit in the queue
 * claiming a message the host does not have.
 */
function queueWithoutSettledAcceptedSends(
  queue: OpenChatQueueState,
  settled: ReadonlySet<string>,
): OpenChatQueueState {
  if (settled.size === 0) return queue;
  return [...settled].reduce(
    (next, clientActionId) =>
      removeOptimisticQueuedItemByClientActionId(next, clientActionId),
    queue,
  );
}

/**
 * Whether the restoration slot is already promised to a DIFFERENT action's
 * prompt.
 *
 * The prompt slot and the staging slot are one pair, and a binding may only be
 * handed back to sit under its OWN prompt. Every individual hand-back rule
 * here is about a single action's right to its own pick; this is the rule
 * about the pair, and it is the one two locally-correct decisions can violate
 * between them.
 *
 * Deliberately NOT expressed as a terminal claim on the staging slot by
 * whichever prompt wins. Closing the slot would also close it for the
 * legitimate later pairing - once the composer consumes the restored prompt
 * the slot frees, and a subsequent restore of the OTHER send's prompt should
 * still bring its own binding with it - and a terminal claim that outlived the
 * prompt would block the winner's own sweep hand-back, which is the
 * cross-owner staging hazard arriving from the other side. Asking the question
 * at hand-back time costs nothing and keeps both doors open.
 */
function restorationSlotHeldByOther(
  restoration: FailedSendRestorationState | null,
  clientActionId: string,
): boolean {
  return restoration !== null && restoration.clientActionId !== clientActionId;
}

/**
 * Decide the slot between claimants that a reconnect killed together.
 *
 * The restored PROMPT is terminal, and terminal either way. If it carried a
 * worktree, that worktree is staged with it; if it was deliberately sent
 * WITHOUT one, the slot stays empty - that is its dispatch state, and it is
 * just as much a decision. What must not happen is a lower-priority claimant
 * filling the gap: an unrelated action's binding attaching itself to this
 * prompt is the wrong-binding hazard, and a prompt sent with no worktree is
 * exactly where it used to slip in, because a null claim looked like no claim.
 *
 * Only when NO prompt came back do the swept actions get their bindings, which
 * is the case the sweep's own reasoning was written for.
 */
function restoreOneWorktreeIntent(
  restoredPrompt: StagedWorktreeIntentSource | null,
  sweptClaimants: ReadonlyArray<SweptWorktreeClaimant | undefined>,
  stagingKey: WorktreeStagingKey,
  /**
   * Who the restoration slot is promised to right now. A prompt handed back by
   * THIS pass is already it, so only the swept-claimant fallback below has to
   * ask - see {@link restorationSlotHeldByOther}.
   */
  restoration: FailedSendRestorationState | null,
): boolean {
  if (restoredPrompt !== null) {
    // Reported ONLY for the restored prompt. The swept-claimant fallback below
    // belongs to a different `clientActionId`, is never queried at
    // displacement, and the revision guard already declines to touch it.
    return restoreStagedWorktreeIntent(restoredPrompt, stagingKey);
    // A prompt that HAD a binding and did not get it back because a sweep ran
    // mid-flight comes back unbound through no decision of the user's - the
    // one refusal worth saying out loud. A refusal caused by their own newer
    // pick is not: they chose it, and claiming their worktree was deleted
    // would be a lie.
  }
  // OWNERSHIP, not merely "a consumption is outstanding". The mark names
  // whichever dispatch consumed last, and that dispatch may have gone on to be
  // ACCEPTED - a later send taking the slot and succeeding leaves the mark
  // its own, the slot empty, and this swept action with no claim on either.
  // Handing its pick back there stages a binding over one an accepted send
  // already ran against, which is the silent-local-run this restore exists to
  // prevent, arriving by the other door.
  //
  // And the slot must not already be promised to somebody else's prompt. This
  // fallback defers to a prompt handed back by its OWN pass, but a prompt
  // handed back by an earlier one is still sitting there unconsumed, and
  // staging a swept action's binding underneath it is the same mismatch the
  // rejection path had.
  const owed = sweptClaimants.find(
    (claimant) =>
      claimant !== undefined &&
      !restorationSlotHeldByOther(restoration, claimant.clientActionId) &&
      claimant.restoreWorktreeIntent !== null &&
      stagedWorktreeIntentAwaitsDispatchFrom(
        stagingKey,
        claimant.clientActionId,
      ),
  );
  restoreStagedWorktreeIntent(owed ?? null, stagingKey);
  return false;
}

/**
 * Put a consumed worktree pick back, unless the user has since said otherwise.
 *
 * The discriminator is "is this slot still awaiting THIS dispatch's outcome" -
 * empty, and untouched since a send took it. A revision comparison answered a
 * different question, how far the counter moved, and the two diverge when a
 * SECOND send stages and consumes its own pick: the counter advances twice and
 * the slot ends empty, so the first send's binding was suppressed to protect a
 * selection that no longer existed, and its restored prompt silently resent
 * against the chat's previous worktree.
 *
 * Occupancy alone is not enough either: an explicit user clear also leaves the
 * slot empty, and that IS a choice to send without one. The store's marker
 * separates the two - only a dispatch sets it, every user mutation drops it.
 *
 * The slot holds ONE pick, so when several dead actions each want theirs back
 * the caller decides precedence: the action whose PROMPT is handed to the
 * composer wins, because a prompt and the worktree it was written for have to
 * travel together. See the snapshot handler.
 */
function restoreStagedWorktreeIntent(
  source: StagedWorktreeIntentSource | null,
  stagingKey: WorktreeStagingKey,
): boolean {
  if (source === null || source.restoreWorktreeIntent === null) return false;
  if (!stagedWorktreeIntentAwaitsDispatchOutcome(stagingKey)) return false;
  // Tested against THIS intent, not the mark's entries - the mark describes
  // whichever dispatch consumed last, which need not be this one.
  //
  // PER ENTRY, because a `WorktreeIntent` is one binding per workspace folder
  // and those are independent. Refusing the whole intent because one folder's
  // worktree was swept threw away every surviving folder's binding too, and
  // the survivors then resent against whatever the chat is bound to now -
  // silently, since the statement spoke of a single missing worktree.
  const { survivors } = partitionSweptIntent(
    stagingKey,
    source.restoreWorktreeIntent,
  );
  if (survivors === null) return false;
  // A hand-back, NOT a user pick - so it may only clear its own dispatch's
  // records. The gate above is ownership-blind, so the mark standing here
  // often belongs to a newer, still-pending send whose sweep evidence its
  // rejection has not read yet.
  const lifetime = source.worktreeWriteLifetime;
  if (lifetime === undefined) return false;
  let restoring = false;
  applyWorktreeStagingWrite(lifetime, (staging) => {
    restoring = staging.restoreIntentForDispatch(
      stagingKey,
      survivors,
      source.clientActionId,
    );
  });
  return restoring;
}

const liveChatSessionStores = new Set<{
  getState: () => ChatSessionState;
}>();

/** A send's annotation records to keep, none for a send with no restore copy. */
function restoreAnnotationsOf(
  restore: ChatSendRestore | null,
): ReadonlyArray<BrowserAnnotationRecord> {
  return restore === null ? [] : restore.browserAnnotations;
}

function collectPendingAnnotationImageHashes(): ReadonlyArray<string> {
  const records: BrowserAnnotationRecord[] = [];
  for (const sessionStore of liveChatSessionStores) {
    const state = sessionStore.getState();
    for (const pending of Object.values(state.pendingActions)) {
      if (pending.restore !== null) {
        records.push(...pending.restore.browserAnnotations);
      }
    }
    for (const message of state.pendingUserMessages) {
      records.push(...restoreAnnotationsOf(message.restore));
    }
    if (state.failedSendRestoration !== null) {
      records.push(...state.failedSendRestoration.browserAnnotations);
    }
    // Held across a cancel the host may still refuse. Same argument as
    // `failedSendRestoration` one slot up: the composer cleared on dispatch,
    // so between the cancel and its ack this row is the only thing naming
    // these crops.
    for (const entry of Object.values(state.pendingCancelRestorations)) {
      if (entry === undefined) continue;
      records.push(...entry.restore.browserAnnotations);
    }
    // An edited queued prompt between the composer clearing and the host
    // answering for it: the record is the only thing naming these crops.
    for (const entry of Object.values(state.queueEditRecords)) {
      if (entry === undefined) continue;
      records.push(...entry.restore.browserAnnotations);
    }
    // A queued prompt is re-derived from this payload at DRAIN time, so its
    // sidecar has to outlive every slot above. This is also what covers the
    // queued-blob repair: the repair only runs for an item still IN the
    // queue, so the item's own root already spans the window between
    // `send.failed` and the re-upload.
    //
    // A managed-command item carries no message at all, and an AGENT-authored
    // prompt carries content but no annotation sidecar - hence both guards.
    // The carry owns these crops until the transcript row takes over, even
    // though the host has already removed the item from its queue.
    for (const item of queueWithDrainingPrompts(state).items) {
      if (item.kind !== "prompt") continue;
      if (item.message.kind !== "user") continue;
      records.push(...item.message.browserAnnotations);
    }
    // A recovery's annotation crops need rooting for exactly the reason its
    // document does: its action is gone from `pendingActions`, and a queued
    // send has no echo either, so for the length of the recovery nothing else
    // names these records. The crop atoms travel in `wireContent`, but the
    // RECORDS are what a hand-back restores and what the retry re-attaches -
    // and their bytes live under the annotation hash, not the document's.
    for (const recovery of Object.values(state.hashOnlyRecoveries)) {
      records.push(...recovery.restore.browserAnnotations);
    }
    // A LAST-COPY prompt's sidecar, for the reason its document already had
    // its own collector here: the action is settled and gone and the echo is
    // retired, so until the handoff writes it nothing else names these crops.
    for (const prompt of Object.values(state.lastCopyPrompts)) {
      records.push(...prompt.browserAnnotations);
    }
  }
  // Anything a disposal is still CAPTURING. The session's own roots go with
  // it synchronously, but the handoff reads crops asynchronously afterwards,
  // so for that window these records are named by nothing at all.
  for (const capture of handoffCaptureRoots.values()) {
    records.push(...capture.browserAnnotations);
  }
  return collectAnnotationImageHashes(records);
}

registerExtraImageRootSource({
  hashes: collectPendingAnnotationImageHashes,
});

/**
 * The same slots, walked for the images in the recovery DOCUMENT rather
 * than the annotation cards beside it.
 *
 * The annotation source above collects `browserAnnotations` only, which is the
 * sidecar array - it says nothing about the `imageAttachment` nodes in the
 * prompt itself. So a send whose upload failed, followed by a reconcile, lost
 * the only bytes the restored draft could be re-inlined from: the composer had
 * already cleared, the draft row was gone, and nothing else named the hash.
 * Restoration hands the user back a prompt, and a prompt with a dead image in
 * it is not the prompt they wrote.
 *
 * Separate from the annotation source rather than folded into it because the
 * two answer different questions about the same records, and a reader of
 * either should not have to untangle which half it is looking at.
 */
function pendingRestoreContents(): ReadonlyArray<JsonContent> {
  const contents: JsonContent[] = [];
  for (const sessionStore of liveChatSessionStores) {
    const state = sessionStore.getState();
    for (const pending of Object.values(state.pendingActions)) {
      if (pending.restore !== null) {
        contents.push(pending.restore.content);
      }
    }
    for (const message of state.pendingUserMessages) {
      // BOTH documents. The restore is what a hand-back returns; the row's own
      // `content` is what the transcript is rendering, and the two are not
      // guaranteed to name the same hashes once a send goes out hash-only.
      // Rooting a hash twice costs nothing; rooting one of them not at all
      // deletes bytes the other is still showing.
      if (message.restore !== null) {
        contents.push(message.restore.content);
      }
      contents.push(message.content);
    }
    if (state.failedSendRestoration !== null) {
      contents.push(state.failedSendRestoration.content);
    }
    // Held across a cancel the host may still refuse, so the document has the
    // same custody gap as `failedSendRestoration`: the composer cleared on
    // dispatch and nothing else names these hashes until the ack lands.
    for (const entry of Object.values(state.pendingCancelRestorations)) {
      if (entry === undefined) continue;
      contents.push(entry.restore.content);
    }
    // The same gap for an edited queued prompt: the composer cleared on
    // dispatch, and if the host refuses the edit this document is what comes
    // back. Both documents, as for a pending user message - the one that
    // returns and the one that went out.
    for (const entry of Object.values(state.queueEditRecords)) {
      if (entry === undefined) continue;
      contents.push(entry.restore.content);
      contents.push(entry.wireContent);
    }
    // A queued prompt is re-derived from THIS payload at drain time, so its
    // bytes have to outlive every slot above - and no other root names them,
    // because a queued item has no pending action and no optimistic echo.
    //
    // Content is taken from both prompt variants. An agent-authored prompt's
    // images are ordinarily the host's to resolve, so rooting them looks
    // redundant; but a hash whose bytes were never local roots nothing, while
    // guessing wrong the other way deletes bytes a drain still needs.
    // A drain releases host queue membership before it releases local bytes.
    for (const item of queueWithDrainingPrompts(state).items) {
      if (item.kind !== "prompt") continue;
      contents.push(item.message.content);
    }
    // A recovery in flight owns bytes nothing else names: its action is
    // settled and gone from `pendingActions`, and a QUEUED send has no
    // optimistic echo either. Without this the sweep could delete the very
    // bytes the retry is waiting on, and a second refusal would then hand back
    // a document whose hashes resolve nowhere. BOTH documents: the wire one is
    // what the retry re-inlines, the restore one is what a hand-back returns.
    for (const recovery of Object.values(state.hashOnlyRecoveries)) {
      contents.push(recovery.wireContent);
      contents.push(recovery.restore.content);
    }
    // A LAST-COPY prompt is rooted by nothing else, for the same reason it
    // needed its own collector: the action is settled and gone, the echo is
    // retired, and the notice holds only rendered text. Unrooted, the sweep
    // deletes the bytes and the eventual handoff stashes a document whose
    // hashes resolve nowhere - which reads to the user as the image being
    // dropped, not as the send having failed.
    for (const prompt of Object.values(state.lastCopyPrompts)) {
      contents.push(prompt.content);
    }
  }
  // Anything a disposal is still CAPTURING. The session's own roots go with it
  // synchronously, but the handoff reads images asynchronously afterwards, so
  // for that window these hashes are named by nothing at all.
  for (const capture of handoffCaptureRoots.values()) {
    contents.push(capture.content);
  }
  return contents;
}

/**
 * What a disposal's handoff has not finished reading: the document AND the
 * annotation sidecar beside it. Both need rooting for the same reason and
 * neither covers the other - the crops live under the annotation hash, not
 * inside the document.
 *
 * Held from just before the capture starts until the handoff settles, because
 * `dispose()` removes the store from `liveChatSessionStores` in the same tick
 * and every root above is derived from that set. Keyed by a capture id minted
 * per handoff, which is what the `finally` has in hand.
 */
interface HandoffCaptureRoot {
  readonly content: JsonContent;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
}

const handoffCaptureRoots = new Map<string, HandoffCaptureRoot>();

registerContentRootSource({ contents: pendingRestoreContents });

/** Live sessions this window has built; see `sessionGeneration`. */
let chatSessionsBuilt = 0;

export function createChatSessionStore(
  options: ChatSessionStoreOptions,
): ChatSessionStoreHandle {
  return createChatSessionStoreWithNotificationDependencies(options, {
    completionAcknowledgements: liveChatCompletionAcknowledgements,
    appLocalNotifications: useAppLocalNotificationsStore,
  });
}

export interface ChatSessionNotificationDependencies {
  readonly completionAcknowledgements: LiveChatCompletionAcknowledgementTransport;
  readonly appLocalNotifications: Pick<
    typeof useAppLocalNotificationsStore,
    "getState"
  >;
}

/**
 * The six slices charged to the chat-windows plane alongside the transcript.
 *
 * THE OBLIGATION: every write to one of these must be followed by a budget
 * re-settle. The transcript paths get theirs from `commitChatWindowBudget` /
 * `commitLegacyTranscriptBudget`; everything else calls
 * `commitWholeSetSliceBudget`. A write with no re-settle behind it leaves the
 * accountant holding a stale figure for as long as this chat stays quiet on
 * the transcript, which is the whole of the growth it is supposed to bound.
 * Adding a slice here adds that obligation to its writers too.
 */
function chatSlicesOf(state: ChatSessionState): ChatWholeSetSlices {
  return {
    queue: queueWithDrainingPrompts(state),
    pendingApprovals: state.pendingApprovals,
    pendingFileEditApprovals: state.pendingFileEditApprovals,
    pendingInterviews: state.pendingInterviews,
    pendingRequests: state.pendingRequests,
    backgroundItems: state.backgroundItems,
    managedCommands: state.managedCommands,
  };
}

export function createChatSessionStoreWithNotificationDependencies(
  options: ChatSessionStoreOptions,
  notificationDependencies: ChatSessionNotificationDependencies,
): ChatSessionStoreHandle {
  const servingHostId = options.servingHostId ?? options.hostId;
  const namedOwner =
    servingHostId === options.hostId && servingHostId !== POOL_HOST_ID;
  const refusalAddress = { hostId: servingHostId, epicId: options.epicId };
  const noteClosedQuestions = (
    closed: (blockId: string) => boolean,
    listedOnly: boolean,
  ): void => {
    notifyDraftTargetsGone({
      hostId: options.hostId,
      includes: ({ epicId, chatId, blockId }, computer) =>
        epicId === options.epicId &&
        chatId === options.chatId &&
        blockId !== null &&
        closed(blockId) &&
        (computer === null || computer === options.hostId),
      ...(listedOnly ? { listedOnly: true } : {}),
    });
  };
  // A snapshot is authoritative for which interviews are still pending, so any
  // stored draft whose block has left the set is an orphan (its interview
  // resolved, possibly while this window was offline). Prune those keys;
  // currently-pending drafts survive. Runs on every accepted snapshot, so cold
  // start and reconnect both reap orphans. One that the pool serves lists no question,
  // whether or not one is open.
  const pruneClosedQuestionDrafts = (frame: ChatSnapshotFrame): void => {
    if (servingHostId === POOL_HOST_ID) return;
    const open = frame.snapshot.pendingInterviews.map(
      (interview) => interview.blockId,
    );
    noteClosedQuestions((blockId) => !open.includes(blockId), true);
    useInterviewDraftStore
      .getState()
      .pruneChatDrafts(
        { epicId: options.epicId, chatId: options.chatId },
        new Set(open),
        options.userId === null
          ? null
          : { hostId: options.hostId, accountId: options.userId },
      );
  };
  const readServingHostVersion =
    options.readServingHostVersion ??
    (() => readHostDirectoryEntry(servingHostId)?.version ?? null);
  // A read can disprove only the refusal already recorded when it began.
  let ownerRefusalAtRead: FatalErrorDetails | undefined;
  const captureOwnerRefusalAtRead = (): void => {
    if (namedOwner) {
      ownerRefusalAtRead = readHostOlderThanDataRefusalClose(refusalAddress);
    }
  };
  let ownerCloses: WeakMap<FatalErrorDetails, FatalErrorDetails> | null = null;
  const recordFatalClose = ({
    status,
    reason,
  }: ChatStreamStatus): FatalErrorDetails | null => {
    if (status !== "closed" || reason?.kind !== "fatalError") return null;
    const { details } = reason;
    if (details.code !== HOST_OLDER_THAN_DATA_FATAL_CODE || !namedOwner) {
      return details;
    }
    const previous = ownerCloses?.get(details);
    if (previous !== undefined) return previous;
    const fatalClose = { ...details };
    (ownerCloses ??= new WeakMap()).set(details, fatalClose);
    stampHostOlderThanDataRefusal({
      ...refusalAddress,
      fatalClose,
      hostVersion: readServingHostVersion(),
      now: Date.now(),
    });
    return fatalClose;
  };
  // What this chat is called in the sentences the store writes ("the bot
  // closed"), read when each is written: its task's panel names it then.
  const chatNounNow = (): string =>
    chatNoun(chatTitleKindForTask(options.epicId, options.chatId));
  let sendTimingEnabled = false;
  try {
    sendTimingEnabled = localStorage.getItem("traycer:send-timing") === "1";
  } catch {
    // Diagnostics must not make storage access a prerequisite for sending.
  }
  const sendTimings = new SendTimings(
    { side: "gui", epicId: options.epicId, chatId: options.chatId },
    (batch) => {
      // appLogger retains at most 20 array items. Chunk before sanitization so
      // a batch of concurrent sends cannot silently lose its last phases.
      for (let offset = 0; offset < batch.entries.length; offset += 20) {
        appLogger.info("ChatSendTiming", {
          entries: batch.entries
            .slice(offset, offset + 20)
            .map((entry) => ({ ...entry })),
          droppedEntries: offset === 0 ? batch.droppedEntries : 0,
        });
      }
    },
    sendTimingEnabled,
  );
  const chatDraftScope =
    options.userId === null
      ? null
      : {
          accountId: options.userId,
          hostId: options.hostId,
          epicId: options.epicId,
          chatId: options.chatId,
        };
  const draftRestoreClaim = (
    kind: ChatDraftRestoreClaim["kind"],
    id: string,
  ): ChatDraftRestoreClaim | null =>
    chatDraftScope === null ? null : { ...chatDraftScope, kind, id };
  /** Main keeps the restored row for the withdrawn message until this lands. */
  const acknowledgeDeliveryRestoreClaim = (messageId: string): void => {
    const claim = draftRestoreClaim("message-delivery", messageId);
    if (claim !== null) acknowledgeDesktopDraftRestore(claim);
  };
  const noteSendAck = (
    action: PendingChatAction | null,
    status: "accepted" | "rejected",
  ): void => {
    if (action?.action !== "send") return;
    const messageId = action.messageId;
    if (messageId === null) return;
    sendTimings.mark(
      messageId,
      status === "accepted" ? "ack_accepted" : "ack_rejected",
    );
  };
  const noteSendSnapshot = (
    messages: readonly { readonly messageId: string }[],
    queue: OpenChatQueueState,
  ): void => {
    observeDesktopChatDraftSends(chatDraftScope, [
      ...messages.map(({ messageId }) => messageId),
      ...queue.items.flatMap((item) =>
        item.kind === "prompt" ? [item.messageId] : [],
      ),
    ]);
    if (!sendTimings.enabled) return;
    for (const message of messages)
      sendTimings.mark(message.messageId, "transcript_received");
    for (const item of queue.items) {
      if (item.kind === "prompt")
        sendTimings.mark(item.messageId, "queue_received");
    }
  };
  const noteQueueEditContent = (
    messages: readonly OpenMessage[],
    queue: OpenChatQueueState | null,
  ): void => {
    if (!desktopLandingSends() || chatDraftScope === null) return;
    if (messages.length === 0 && (queue === null || queue.items.length === 0))
      return;
    const wanted = desktopQueueEditProofTargets(chatDraftScope);
    if (wanted?.size === 0) return;
    const proofs: QueueEditDraftProof[] = [];
    const record = (messageId: string, content: JsonContent): void => {
      if (wanted !== null && !wanted.has(messageId)) return;
      const fingerprint = queueEditHostContentFingerprint(content);
      if (fingerprint !== null) proofs.push({ messageId, fingerprint });
    };
    for (const message of messages) {
      if (message.role === "user")
        record(message.messageId, message.message.content);
    }
    for (const item of queue?.items ?? []) {
      if (item.kind === "prompt") record(item.messageId, item.message.content);
    }
    observeDesktopQueueEditDrafts(chatDraftScope, proofs);
  };
  let unsubscribeSendTimings: (() => void) | null = null;
  const notificationUserId = options.userId;
  const memory = ensureProcessMemoryRuntime(options.environment);
  const holderId = chatHolderId(options.hostId, options.epicId, options.chatId);
  const ownedStateAccount = createChatOwnedStateAccount();
  const lineBreakNotices = new WeakSet<ChatErrorNotice>();
  let settleOwnedStateBudget = (): void => undefined;
  let retireSweptEvidence: (clientActionId: string) => void = () => undefined;
  let unsubscribeOwnedState = (): void => undefined;
  let recencyStamp = 0;
  let disposed = false;
  let streamClient: ChatStreamClientHandle | null = null;
  // The connection epoch on which the host sent an answer no conforming host
  // sends. Reads on that connection declare nothing, so the host costs one
  // timeout per connection; a resume that holds the connection keeps the stop.
  let heldRecordsStoppedAt: number | null = null;
  // The surfaces attending this chat (`setSurfaceAttending`), and what this
  // connection last sent: `null` until it sends one, so each connection is told.
  const attendingSurfaces = new Set<string>();
  let attendingSent: boolean | null = null;
  // Owner controls retain some past answers. Trigger reads require a grant
  // on this subscription, from its snapshot or a later access publication.
  const triggerGrant = (state: ChatSessionState): boolean =>
    state.chatRole.kind === "bot" &&
    connectionChatAccessVerdict(state).kind === "allowed";
  let triggerMayAct = false;
  const waitingTriggers = new WaitingTriggers(
    { hostId: options.hostId, epicId: options.epicId, chatId: options.chatId },
    attendingSurfaces,
    () =>
      !disposed &&
      namedOwner &&
      attendingSent !== null &&
      store.getState().deferredTriggerProtocolSupported &&
      triggerMayAct
        ? streamClient
        : null,
  );
  const savedSecrets = new SavedSecrets({
    epicId: options.epicId,
    chatId: options.chatId,
    client: () =>
      !disposed &&
      store.getState().connectionStatus === "open" &&
      streamClient?.secretSavedProtocolSupported?.() === true
        ? streamClient
        : null,
    requestOpen: (requestId) =>
      store
        .getState()
        .pendingRequests.some(
          (request) => request.id === requestId && request.settlement === null,
        ),
    answeredByOther: (name) =>
      store.setState((state) => ({
        errorNotices: appendErrorNotice(
          state.errorNotices,
          {
            code: "REQUEST_ALREADY_ANSWERED",
            message: `${name} is saved. This request was already answered.`,
            severity: "info",
            clientActionId: null,
          },
          state.deliveredNoticeActionIds,
        ),
      })),
  });
  // Assigned synchronously inside the `create()` initializer below, where the
  // delta buffer lives; read by the handle's surface-visibility rollup.
  let flushLease: StreamFlushLease | null = null;
  /**
   * The counter half of this store's stream guard - shared, so the check that
   * keeps a superseded socket's frames out of the live store exists once rather
   * than once per plane.
   *
   * The DISPOSAL half is this store's own and is composed over it in
   * {@link streamGuard}, not folded into the shared counter: a retired
   * generation and a dead store are different facts, and only one of them is
   * about which socket a frame came from.
   */
  const streamGenerations = createGenerationGuard();
  /**
   * What every stream handler is actually guarded on: a live store AND a
   * current generation.
   *
   * `disposed` is deliberately kept as its own conjunct rather than argued
   * redundant. It IS redundant on the path anyone would check - `dispose()`
   * calls `closeStreamClient()`, which retires the generation - but only while
   * `streamClient !== null`, since that method early-returns otherwise, and
   * only for as long as nothing builds a stream after disposal. Both of those
   * are properties of code elsewhere in this file, not of the guard, so the
   * conjunct stays where it cannot be invalidated from a distance.
   */
  const streamGuard: GenerationGuard = {
    current: () => streamGenerations.current(),
    next: () => streamGenerations.next(),
    isCurrent: (candidate) =>
      !disposed && streamGenerations.isCurrent(candidate),
  };
  let fatalCloseNotificationGeneration: number | null = null;
  let notificationAttempt: StreamNotificationAttempt | null = null;
  let liveViewDemand = 0;
  const trackAttemptOpen = (
    attempt: StreamNotificationAttempt,
    status: ChatStreamStatus["status"],
  ): void => {
    attempt.open = status === "open";
    if (attempt.open && liveViewDemand > 0) {
      attempt.mayNotify = true;
    }
  };
  const retainLiveView = (): (() => void) => {
    liveViewDemand += 1;
    if (notificationAttempt?.open === true) {
      notificationAttempt.mayNotify = true;
    }
    return () => {
      liveViewDemand -= 1;
    };
  };
  // `activeTurn` is cleared as soon as a stream fatally closes. Retain the
  // turn that produced that close so another renderer's later live completion
  // can still acknowledge this renderer's matching failure. A subsequent
  // active turn or fatal close supersedes this slot.
  let fatalCloseTurnId: string | null = null;
  let unsubscribeLiveCompletionAcknowledgements = (): void => undefined;
  // Bumped whenever the connection the pendings were dispatched on is gone: a
  // transport `reconnecting`/`closed` status, or a stream-client replacement
  // (`retry`). Pending actions are stamped with this at dispatch, and the
  // next authoritative snapshot drops non-message pendings from an older
  // epoch - their ack can never arrive. Never acted on at the connection
  // event itself: a wobble that reconnects cancels nothing by itself.
  let connectionEpoch = 0;
  const poolSessionId = options.poolRead === undefined ? null : uuidv4();
  const expectedPoolOwner = options.poolRead?.expectedOwnerUserId ?? null;
  /**
   * Whether {@link store} has been ASSIGNED - false for the whole of the
   * `create()` initializer below, and false forever if that initializer throws.
   *
   * Not a redundant reading of `store`: until `create()` returns, `store` is in
   * its temporal dead zone, so touching it at all throws a `ReferenceError`
   * rather than yielding `undefined`. A flag is the only thing that can be
   * asked the question.
   *
   * The window is real and reachable, not defensive tidiness. The factory runs
   * INSIDE the initializer and `LogicalStream.onStatusChange` replays a terminal
   * `closed` SYNCHRONOUSLY to a handler installed after the transition - which
   * is exactly what `ChatStreamClient`'s constructor does - so a remote chat
   * dialled against an already-closed stream runs this store's status handler
   * from inside its own initializer. The factory-throw rollback below already
   * records the general shape of this: "that ordering would depend on no factory
   * callback settling synchronously, which nothing enforces".
   */
  let storeReady = false;
  const settlePrivateStringSetCharge = (): void => {
    // An inherited delivery marker can be seated before create() returns.
    // The initial whole-state settlement below picks that charge up.
    if (!storeReady || disposed) return;
    const size = ownedStateAccount.size();
    memory.chatWindows.recordOwnedStateSize(
      holderId,
      size.rawBytes,
      size.estimatedHeapBytes,
    );
    settleOwnedStateBudget();
  };
  const settleImageWitnessSize = (size: RetainedValueSize): void => {
    if (
      disposed ||
      !ownedStateAccount.updateImageWitnessSize(size) ||
      !storeReady
    ) {
      return;
    }
    const total = ownedStateAccount.size();
    memory.chatWindows.recordOwnedStateSize(
      holderId,
      total.rawBytes,
      total.estimatedHeapBytes,
    );
    settleOwnedStateBudget();
  };
  // A received answer's window changes are charged once, with its records.
  let rangeAnswerCharging = false;
  /**
   * What a request that has been SENT and not yet answered still promises.
   *
   * Kept per request id rather than on the dedup slot below, because the two
   * answer different questions and their lifetimes are not the same. The
   * slot asks "is there an outstanding ask for this range, so I should not
   * re-send it"; this ledger asks "is the answer that just arrived still
   * describing rows this client can trust". Releasing the first must not
   * forget the second: a request the timeout gave up waiting for is one
   * whose answer is LATE, and late is not the same as wrong.
   *
   * That distinction is the whole fix for a loop this store shipped once. A
   * range response is deliberately unbounded for a single folded row (see
   * `read-range.ts`) and rides the relay's BULK lane, so exceeding any
   * client-side deadline is an ordinary slow answer, not evidence of a drop.
   * With one slot holding both roles, the timeout's re-issue replaced the id
   * the original answer would be matched against, so that answer was
   * discarded on arrival and its replacement re-armed the same deadline -
   * every answer thrown away, every discard minting one more request.
   *
   * `superseded` is the other half of the hazard, and it is why an answer
   * cannot simply be trusted because it parses. An oversized `range`
   * response is the one frame on this line the relay may reclassify to BULK,
   * where it can be reordered behind INTERACTIVE deltas - so an
   * `indexChanged` naming a row that response is carrying can arrive FIRST.
   * An `updated` deliberately keeps both the epoch and the row id (see
   * `diffRowSkeleton`: a row id that moved is a `reindexed` instead), so
   * NEITHER check inside {@link applyRangeResponse} can see the staleness.
   * The pre-update body seats, passes every check, and nothing re-requests
   * it - a row frozen at a previous revision for the life of the epoch.
   */
  // The ledger those questions now live on - range obligations, resnapshot
  // dedup, skeleton-completion, and the summary-assembly trust state, one
  // record per fact. See the module doc for the entry state machine. An ended
  // declaration can have been the last holder of a body.
  const recovery = createRecoveryLedger(() => {
    if (storeReady && !rangeAnswerCharging)
      settleRangeRecordCache(
        rangeRecordCache.settle(store.getState().transcriptWindow.records),
      );
  });
  const retiredReads = createRetiredRangeReads(RANGE_RECORD_CACHE_MAX_BYTES);
  /**
   * Records `chat.subscribe@1.60` answers served whole, so a later ask can
   * declare them and the host can leave their bodies out. Nothing in it is
   * drawn except where an answer names its exact tag as current.
   */
  const rangeRecordCache = createRangeRecordCache(
    RANGE_RECORD_CACHE_MAX_BYTES,
    () => [...recovery.declarations(), ...retiredReads.pins()],
  );
  /** Charge the cache at `size`; whether the charge moved. */
  const chargeRangeRecordCache = (size: RetainedValueSize): boolean =>
    !disposed && ownedStateAccount.updateRangeRecordCacheSize(size);
  /** After the cache itself changed; window changes are {@link updateOwnedStateCharge}'s. */
  const settleRangeRecordCache = (size: RetainedValueSize): void => {
    if (!storeReady || !chargeRangeRecordCache(size)) return;
    const total = ownedStateAccount.size();
    memory.chatWindows.recordOwnedStateSize(
      holderId,
      total.rawBytes,
      total.estimatedHeapBytes,
    );
    settleOwnedStateBudget();
  };
  /**
   * The ONLY writer of {@link connectionEpoch}.
   *
   * A function rather than the two `+= 1` sites it replaces, because the
   * counter now has a mirror in state (`ChatSessionState.connectionEpoch`) that
   * consumers subscribe to. Two write sites and a mirror is three things to
   * keep in step; one writer is one. A future third bump site inherits the
   * mirror instead of silently omitting it - and an omission would be invisible
   * from outside, since a stale generation still reads as a plausible number.
   *
   * Reaching `store` from out here is the file's existing shape (see the
   * `store.getState()` calls in the handle). The `storeReady` gate states the
   * relationship the two halves actually have rather than assuming a caller:
   * the COUNTER is authoritative and the state field is only its mirror, so a
   * bump with no store yet still counts, and the initial state below publishes
   * it by seeding from this variable rather than from a literal `0`.
   *
   * SECOND line, not the first. The one construction-time caller - a status
   * replayed synchronously by the factory - is deferred at the callback so the
   * whole handler runs against a real store; this is what keeps a future bump
   * site added inside the initializer from throwing a `ReferenceError` on
   * `store` instead of simply counting.
   */
  const bumpConnectionEpoch = (): void => {
    triggerMayAct = false;
    waitingTriggers.reset();
    savedSecrets.paused(false);
    connectionEpoch += 1;
    // No answer crosses a connection.
    retiredReads.clear();
    captureOwnerRefusalAtRead();
    if (!storeReady) return;
    // The last confirmed role and verdict stay in force: a reconnect waits
    // for nothing it already knows, and the new snapshot replaces them.
    store.setState({
      connectionEpoch,
      poolSnapshotSubscriptionId: null,
    });
  };
  const surfaceVisibility = new Map<string, boolean>();

  const pushSurfaceVisibility = (): void => {
    if (flushLease === null) return;
    const visible =
      surfaceVisibility.size === 0 ||
      Array.from(surfaceVisibility.values()).some((value) => value);
    flushLease.setVisible(visible);
  };

  // This chat's staging slot, and the question both reconcile passes have to
  // be able to ask about it. Bound once here because the passes are pure: they
  // STATE displaced sends, and a statement that names a swept worktree as
  // re-pickable is the same defect the restore paths already guard against.
  const ownerStagingKey: WorktreeStagingKey = {
    surface: "owner",
    hostId: options.hostId,
    epicId: options.epicId,
    ownerKind: "chat",
    ownerId: options.chatId,
  };
  /**
   * The staging revision each restored prompt's hand-back left behind, so a
   * later displacement can take that pick back WITHOUT touching one anybody
   * else owns. Captured at re-stage time - evidence in hand, never re-read
   * from live records at displacement.
   */
  const stagingRevisionByRestoredAction = new Map<
    string,
    {
      readonly lifetime: AccountWriteLifetime;
      readonly revision: number;
    }
  >();
  const recordStagedRevisionFor = (
    source: StagedWorktreeIntentSource | null,
    handedBack: boolean,
  ): void => {
    // The hand-back's revision lets a release withdraw that operation.
    // A refused guard expires the revision even if the live pick looks the same.
    const lifetime = source?.worktreeWriteLifetime;
    if (!handedBack || source === null || lifetime === undefined) return;
    stagingRevisionByRestoredAction.set(source.clientActionId, {
      lifetime,
      revision:
        useWorktreeIntentStagingStore.getState().revisionByKey[
          worktreeStagingKeyString(ownerStagingKey)
        ] ?? 0,
    });
  };
  const worktreePartition: WorktreePartitionFn = (intent) =>
    partitionSweptIntent(ownerStagingKey, intent);

  /** The second frame of a queue-edit submission: the steer, or the settings. */
  const sendQueueEditFollowUpFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly clientActionId: string;
    readonly queueItemId: string;
    readonly settings: ChatRunSettings;
    readonly intent: QueueEditIntent;
    readonly steerRestartConfirmed: boolean;
    readonly steerInitiatorId: string;
    /** The settings to save if the person declines the steer; `null` when the row already has them. */
    readonly steerEditSettings: ChatRunSettings | null;
  }): string | null =>
    input.intent === "steer"
      ? sendQueueSteerNowFrame({
          set: input.set,
          get: input.get,
          clientActionId: input.clientActionId,
          queueItemId: input.queueItemId,
          newSettings: input.settings,
          restartConfirmed: input.steerRestartConfirmed,
          initiatorId: input.steerInitiatorId,
          editSettings: input.steerEditSettings,
        })
      : sendQueueSettingsUpdateFrame({
          set: input.set,
          get: input.get,
          clientActionId: input.clientActionId,
          queueItemId: input.queueItemId,
          settings: input.settings,
        });

  /**
   * One timer per dispatched send, each firing once at the display deadline.
   * It changes what the row SAYS and nothing else: the pending action stays
   * exactly as dispatched, so a late ack or a later snapshot still settles the
   * send, and nothing here rejects it or sends it again.
   */
  const unconfirmedSendTimers = new Set<number>();
  const clearUnconfirmedSendTimers = (): void => {
    for (const timer of unconfirmedSendTimers) window.clearTimeout(timer);
    unconfirmedSendTimers.clear();
  };
  const armUnconfirmedSendDeadline = (
    input: Pick<SendActionInput, "set" | "get">,
    clientActionId: string,
  ): void => {
    const timer = window.setTimeout(() => {
      unconfirmedSendTimers.delete(timer);
      if (disposed) return;
      const pending = pendingActionForId(
        input.get().pendingActions,
        clientActionId,
      );
      if (pending === null || pending.action !== "send") return;
      // `messageAccepted` can arrive ahead of the ack, and it is the host
      // saying it has the message. Nothing about that send is unconfirmed.
      if (pending.messageConfirmedByHost) return;
      // A send from an earlier connection is the reconnect's to settle: its
      // snapshot either names the message or hands the prompt back. Saying
      // "not confirmed" over a stream already known to be down would only
      // restate what the reconnect state beside the composer is showing.
      if (pending.connectionEpoch !== connectionEpoch) {
        // Not shown to the user (the reconnect settles it), but triage could
        // not otherwise tell a send that outlived its connection from a lost
        // one. Ids and a status only: no draft text, no account identifier.
        appLogger.info("[chat] send deadline fired after a reconnect", {
          chatId: options.chatId,
          hostId: options.hostId,
          connectionStatus: input.get().connectionStatus,
          reason: "send-from-earlier-connection",
        });
        return;
      }
      input.set((state) => ({
        unconfirmedSendActionIds: new Set([
          ...state.unconfirmedSendActionIds,
          clientActionId,
        ]),
      }));
    }, UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS);
    unconfirmedSendTimers.add(timer);
  };

  const flushAttention = (get: () => ChatSessionState): void => {
    const client = streamClient;
    const attending = attendingSurfaces.size > 0;
    if (
      disposed ||
      client === null ||
      !get().requestsProtocolSupported ||
      attendingSent === attending
    ) {
      return;
    }
    attendingSent = attending;
    client.sendAction({
      kind: "attention",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      attending,
    });
  };

  const requestsSupportedOn = (status: StreamConnectionStatus): boolean =>
    status === "open" && streamClient?.requestsProtocolSupported?.() === true;

  // A new connection is told the current attention once it opens.
  const noteAttentionConnection = (
    { status, continuity }: ChatStreamStatus,
    get: () => ChatSessionState,
  ): void => {
    if (status === "open") {
      flushAttention(get);
      waitingTriggers.open(continuity === "continued");
      if (continuity === "continued") savedSecrets.resumed();
    } else {
      attendingSent = null;
      savedSecrets.paused(continuity === "held");
      if (continuity === "held") waitingTriggers.hold();
      else waitingTriggers.reset();
    }
  };

  const canSendAction = (get: () => ChatSessionState): boolean => {
    if (disposed) return false;
    if (streamClient === null) return false;
    const state = get();
    return state.connectionStatus === "open" && state.access?.canAct === true;
  };

  // A question opened to members is answerable by a viewer who cannot
  // otherwise act; the host checks the request's responders.
  const canSendResponderAction = (get: () => ChatSessionState): boolean =>
    !disposed && streamClient !== null && get().connectionStatus === "open";

  const canSendInput = (input: SendActionInput): boolean =>
    input.responderAction === true
      ? canSendResponderAction(input.get)
      : canSendAction(input.get);

  /**
   * A dispatched action a transport dropped unsent because its write lifetime
   * ended: nothing reached the host, so it settles as the check before
   * dispatch settles it, handing nothing back.
   */
  const settleWithdrawnAction = (
    input: SendActionInput,
    clientActionId: string,
  ): void => {
    if (pendingActionForId(input.get().pendingActions, clientActionId) === null)
      return;
    if (
      input.frame.kind === "send" &&
      input.pending.restore?.draftDeliveries !== undefined
    )
      settleDesktopChatDraftSend(chatDraftScope, input.frame.messageId, false);
    retireSweptEvidence(clientActionId);
    input.set((state) => ({
      pendingActions: withoutPendingAction(
        state.pendingActions,
        clientActionId,
      ),
      pendingUserMessages: state.pendingUserMessages.filter(
        (message) => message.clientActionId !== clientActionId,
      ),
      queue: removeOptimisticQueuedItemByClientActionId(
        state.queue,
        clientActionId,
      ),
    }));
    settleOwnedStateBudget();
  };

  const sendAction = (input: SendActionInput): string | null => {
    if (!canSendInput(input)) return null;
    const client = streamClient;
    if (client === null) return null;
    const submissionEpoch = connectionEpoch;
    const submissionIsCurrent = (): boolean =>
      input.transportIsCurrent?.() !== false &&
      (input.requiresConnectionGrant !== true ||
        (streamClient === client &&
          connectionEpoch === submissionEpoch &&
          canSendInput(input) &&
          connectionChatAccessVerdict(input.get()).kind === "allowed"));
    if (!submissionIsCurrent()) return null;
    if (input.frame.kind === "send") {
      if (
        !trackDesktopChatDraftSend(
          chatDraftScope,
          input.frame.messageId,
          input.pending.restore?.draftDeliveries,
          { ...input.frame, retriesActionId: input.retriesActionId },
        )
      )
        return null;
      sendTimings.begin(
        input.frame.messageId,
        input.frame.clientActionId,
        null,
      );
    }
    const worktreeWriteLifetime = captureAccountWriteLifetime();
    const nextPendingUser =
      input.pendingUserMessage === null
        ? null
        : {
            ...input.pendingUserMessage,
            restore: stampedChatRestore(
              input.pendingUserMessage.restore,
              worktreeWriteLifetime,
            ),
            worktreeWriteLifetime,
          };
    const pending: PendingChatAction = {
      ...input.pending,
      restore:
        input.pending.restore === null
          ? null
          : stampChatRestore(input.pending.restore, worktreeWriteLifetime),
      connectionEpoch,
      worktreeWriteLifetime,
    };
    input.set((state) => ({
      pendingActions: {
        ...state.pendingActions,
        [pending.clientActionId]: pending,
      },
      // Dedupe by `messageId` so a real send for an already-seeded optimistic
      // message replaces the seed in place instead of rendering it twice.
      pendingUserMessages:
        nextPendingUser === null
          ? state.pendingUserMessages
          : [
              ...state.pendingUserMessages.filter(
                (message) => message.messageId !== nextPendingUser.messageId,
              ),
              nextPendingUser,
            ],
    }));
    if (input.frame.kind === "send" && nextPendingUser !== null) {
      sendTimings.mark(input.frame.messageId, "optimistic_pending_published");
    }
    if (!submissionIsCurrent()) {
      input.set((state) => ({
        pendingActions: withoutPendingAction(
          state.pendingActions,
          pending.clientActionId,
        ),
        pendingUserMessages: state.pendingUserMessages.filter(
          (message) => message.clientActionId !== pending.clientActionId,
        ),
      }));
      return null;
    }
    // The stream owns the action after submission. A later access update
    // cannot silently cancel its queued frame before the host settles it.
    const transportIsCurrent = input.transportIsCurrent;
    const frame =
      transportIsCurrent === undefined
        ? input.frame
        : guardHostDispatch({ ...input.frame }, () => {
            if (transportIsCurrent()) return true;
            // A transport asks just before the frame's first byte and drops
            // it unsent on `false`; an ended write lifetime never comes back.
            // It asks from inside its queue scan, where a throw would end
            // the connection, so the settle runs once the scan is over.
            queueMicrotask(() => {
              settleWithdrawnAction(input, pending.clientActionId);
            });
            return false;
          });
    client.sendAction(frame);
    if (input.frame.kind === "send") {
      sendTimings.mark(input.frame.messageId, "dispatched");
      armUnconfirmedSendDeadline(input, input.frame.clientActionId);
    }
    return input.pending.clientActionId;
  };

  // The three frames a queue-edit submission is made of, each taking the
  // action id it goes out under. `submitQueueEdit` mints both ids first so its
  // custody record exists BEFORE either frame is on the wire: an ack can then
  // never arrive for an action the record does not yet name.
  const sendQueueEditFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly clientActionId: string;
    readonly queueItemId: string;
    readonly content: JsonContent;
    /** Non-null only on a line that carries it; see `submitQueueEdit`. */
    readonly worktreeIntent: WorktreeIntent | null;
    readonly queueEditProof?: QueueEditDraftEvidence | undefined;
    readonly draftDeliveries?: readonly DesktopDraftDelivery[] | undefined;
  }): string | null => {
    if (
      !canSendAction(input.get) ||
      !trackDesktopQueueEditDraft(
        chatDraftScope,
        input.clientActionId,
        input.draftDeliveries,
        input.queueEditProof,
      )
    )
      return null;
    const frame: ChatOwnerActionFrame = {
      kind: "queueEdit",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      clientActionId: input.clientActionId,
      queueItemId: input.queueItemId,
      content: input.content,
      worktreeIntent: input.worktreeIntent,
    };
    const sent = sendAction({
      set: input.set,
      get: input.get,
      frame,
      pending: {
        ...basicPending(input.clientActionId, "queueEdit"),
        queueItemId: input.queueItemId,
      },
      pendingUserMessage: null,
    });
    if (sent === null)
      settleDesktopQueueEditDraft(chatDraftScope, input.clientActionId, false);
    return sent;
  };
  /**
   * The folders a queue edit carries, from the edit session's own slot (never
   * the chat's: see `queueEditStagingKey`), or `null` when the edit must not go
   * yet: a picked folder's metadata is unresolved, or the edit changes folders
   * on a line that can no longer carry them. Below that line the projection
   * refuses the frame outright, and a text-only save would drop the picks
   * without a word; the draft and the picks stay, and the composer says why.
   */
  const queueEditWorkspaceFor = (
    queueItemId: string,
    editSessionId: string,
    held: WorktreeIntent | null,
    beneath: QueueEditFoldersBeneath,
  ): {
    readonly key: WorktreeStagingKey;
    readonly picked: WorktreeIntent | null;
    readonly worktreeIntent: WorktreeIntent | null;
  } | null => {
    const key = queueEditStagingKey(
      options.hostId,
      options.epicId,
      options.chatId,
      { queueItemId, sessionId: editSessionId },
    );
    if (stagedWorktreeIntentIsSuspended(key)) return null;
    const picked = readStagedWorktreeIntent(key);
    const worktreeIntent = queueEditWorktreeIntent(picked, held, beneath);
    if (streamClient?.queuedWorktreeIntentProtocolSupported?.() === true) {
      return { key, picked, worktreeIntent };
    }
    return worktreeIntent === null
      ? { key, picked: null, worktreeIntent: null }
      : null;
  };
  // Each queued steer's settings and owning tile: a steer the host refuses
  // unconfirmed is asked about in that tile and sent again confirmed with the
  // same tuple. Closing the tile releases its ownership without losing the
  // payload. Held from before the frame goes out, since its ack can arrive
  // synchronously, until the steer can no longer get one: its ack, a dispatch
  // the store refused, the reconnect sweep that drops it with its connection,
  // or disposal.
  const steersAwaitingAck = new Map<
    string,
    {
      readonly newSettings: ChatRunSettings | null;
      readonly initiatorId: string | null;
      readonly editSettings: ChatRunSettings | null;
    }
  >();
  const sendQueueSteerNowFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly clientActionId: string;
    readonly queueItemId: string;
    readonly newSettings: ChatRunSettings | null;
    readonly restartConfirmed: boolean;
    readonly initiatorId: string;
    readonly editSettings: ChatRunSettings | null;
  }): string | null => {
    const frame: ChatOwnerActionFrame = {
      kind: "queueSteerNow",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      clientActionId: input.clientActionId,
      queueItemId: input.queueItemId,
      newSettings: input.newSettings,
      restartConfirmed: input.restartConfirmed,
    };
    steersAwaitingAck.set(input.clientActionId, {
      newSettings: input.newSettings,
      initiatorId: input.initiatorId,
      editSettings: input.editSettings,
    });
    const clientActionId = sendAction({
      set: input.set,
      get: input.get,
      frame,
      pending: {
        ...basicPending(input.clientActionId, "queueSteerNow"),
        queueItemId: input.queueItemId,
      },
      pendingUserMessage: null,
    });
    if (clientActionId === null) steersAwaitingAck.delete(input.clientActionId);
    return clientActionId;
  };
  const sendQueueSettingsUpdateFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly clientActionId: string;
    readonly queueItemId: string;
    readonly settings: ChatRunSettings;
  }): string | null => {
    const frame: ChatOwnerActionFrame = {
      kind: "queueSettingsUpdate",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      clientActionId: input.clientActionId,
      queueItemId: input.queueItemId,
      settings: input.settings,
      accountContext: useAccountContextStore.getState().accountContext,
    };
    return sendAction({
      set: input.set,
      get: input.get,
      frame,
      pending: {
        ...basicPending(input.clientActionId, "queueSettingsUpdate"),
        queueItemId: input.queueItemId,
      },
      pendingUserMessage: null,
    });
  };

  // The target is chosen by the caller: an owned send's named turn, or the
  // host turn explicitly targeted by a session-scoped background stop.
  const sendTurnStopFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly clientActionId: string;
    readonly source: "stopButton" | "backgroundSession";
    readonly turnId: string | null;
  }): string | null =>
    sendAction({
      set: input.set,
      get: input.get,
      frame: {
        kind: "stop",
        hasBinaryPayload: false,
        epicId: options.epicId,
        chatId: options.chatId,
        clientActionId: input.clientActionId,
        turnId: input.turnId,
        ...(input.source === "stopButton" ? { fromStopButton: true } : {}),
      },
      pending: basicPending(input.clientActionId, "stop"),
      pendingUserMessage: null,
    });

  const sendQueueCancelFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly clientActionId: string;
    readonly queueItemId: string;
  }): string | null => {
    const { set, get, clientActionId, queueItemId } = input;
    const frame: ChatOwnerActionFrame = {
      kind: "queueCancel",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      clientActionId,
      queueItemId,
    };
    // RETURN-TO-COMPOSER FOR A ROW WHOSE PROVISIONING FAILED.
    //
    // `takeSetupFailedRestoration` deliberately declines while the row is
    // still queued - the prompt is visible and editable in the dock, so
    // handing a second copy to the composer would fork it. But the driver's
    // `eventId` dedupe consumes the `setup.failed` either way, so once the
    // user cancels the row, that copy was the last one and it goes with it.
    // Cancel is therefore where the prompt has to come back, and the only
    // place it still exists to be read.
    //
    // Captured here, released at the ack. Deliberately NOT written into
    // `failedSendRestoration` yet: the host materializes the worktree
    // before it honours a cancel and REJECTS with `WORKTREE_CREATE_FAILED`
    // when that fails, leaving the row exactly where it was. Restoring
    // optimistically would flash the prompt into a composer that still has
    // its row in the dock, then have to take it back.
    const cancelRestore = setupFailedQueueRowRestore(
      get(),
      options.epicId,
      options.chatId,
      queueItemId,
    );
    const sent = sendAction({
      set,
      get,
      frame,
      pending: {
        ...basicPending(clientActionId, "queueCancel"),
        queueItemId,
      },
      pendingUserMessage: null,
    });
    // Only for a cancel that actually reached the wire: a frame that never
    // left has no ack coming, so an entry recorded here would never be
    // consumed by either arm.
    if (sent !== null && cancelRestore !== null) {
      set((state) => ({
        pendingCancelRestorations: {
          ...state.pendingCancelRestorations,
          [clientActionId]: {
            queueItemId,
            restore: stampChatRestore(
              cancelRestore,
              captureAccountWriteLifetime(),
            ),
          },
        },
      }));
    }
    return sent;
  };

  // Phase two of the session-scoped background stop: the actual frame. Split
  // from the store method because it has two dispatch moments - immediately
  // when no turn is running, or from `onTurnStateChanged` once a stopped
  // turn's settled frame arrives.
  const sendBackgroundSessionStopFrame = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
  }): string | null => {
    const clientActionId = uuidv4();
    const frame: ChatOwnerActionFrame = {
      kind: "stopBackgroundSession",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      clientActionId,
    };
    const sent = sendAction({
      set: input.set,
      get: input.get,
      frame,
      pending: basicPending(clientActionId, "stopBackgroundSession"),
      pendingUserMessage: null,
    });
    input.set(() => ({
      pendingBackgroundSessionStop:
        sent === null
          ? null
          : { clientActionId: sent, awaitingTurnEnd: false, turnId: null },
    }));
    return sent;
  };

  // Hands a minted token back and empties the slot. Two callers, deliberately
  // sharing one implementation: the ordinary menu close, and the ack that
  // arrives after a close (see `FallbackChoiceLease.releaseRequested`). A
  // second copy of the frame would be a second place for the token to go
  // missing.
  const sendFallbackChoiceRelease = (input: {
    readonly set: SendActionInput["set"];
    readonly get: SendActionInput["get"];
    readonly traversalId: string;
    readonly token: string;
  }): string | null => {
    const clientActionId = uuidv4();
    const frame: ChatOwnerActionFrame = {
      kind: "fallback.releaseChoice",
      hasBinaryPayload: false,
      epicId: options.epicId,
      chatId: options.chatId,
      clientActionId,
      traversalId: input.traversalId,
      token: input.token,
    };
    return sendAction({
      set: input.set,
      get: input.get,
      frame,
      pending: basicPending(clientActionId, "fallback.releaseChoice"),
      pendingUserMessage: null,
    });
  };

  // The release a closed menu still owes, discharged the moment the token it
  // was waiting for exists.
  //
  // State-based and called after every action ack, for the same reason
  // `maybeDispatchPendingBackgroundSessionStop` is: the arrival that completes
  // the obligation is a frame, not a click, and the surface that took the hold
  // is gone by then. Clearing the slot here (rather than on the eventual
  // release ack) is what lets the next open ask for a fresh hold - the token
  // has been handed back, so there is nothing left to correlate.
  const dispatchPendingChoiceRelease = (
    set: ChatSessionSetState,
    get: ChatSessionGetState,
  ): void => {
    const lease = get().fallbackChoiceLease;
    if (lease === null || !lease.releaseRequested) return;
    if (lease.status !== "held" || lease.token === null) return;
    set(() => ({ fallbackChoiceLease: null }));
    sendFallbackChoiceRelease({
      set,
      get,
      traversalId: lease.traversalId,
      token: lease.token,
    });
  };

  // The graceful downgrade for a confirmed session stop whose gated command
  // settled on its own: stop the remaining rows individually so wakeups stay
  // scheduled (the confirmation's count excluded them) and rows whose stop
  // is already in flight are left alone rather than tripping stop-all's
  // in-flight guard into stopping nothing.
  const stopRemainingItemsIndividually = (
    get: ChatSessionGetState,
    items: readonly BackgroundItem[],
  ): void => {
    for (const item of items) {
      if (item.kind === "wakeup") continue;
      get().stopBackgroundItem(item.taskId);
    }
  };

  // Deliberately state-based rather than edge-based: called after every
  // turn-state, action-ack AND snapshot reduction, so a phase-one turn stop
  // that races the turn's natural end (its `stop` rejected with
  // NO_ACTIVE_TURN, no further turn frame due) or a reconnect that ate the
  // settled frame still advances instead of waiting forever.
  const maybeDispatchPendingBackgroundSessionStop = (
    set: ChatSessionSetState,
    get: ChatSessionGetState,
  ): void => {
    const state = get();
    let pending = state.pendingBackgroundSessionStop;
    if (pending === null || !pending.awaitingTurnEnd) return;
    const activeTurnId = state.activeTurn?.turnId ?? null;
    if (pending.turnId === null && activeTurnId !== null) {
      // Confirmed during the request-to-turn activation window, before the
      // turn had an id. Latch the first id observed so a LATER turn still
      // reads as different and cancels the escalation.
      pending = { ...pending, turnId: activeTurnId };
      const latched = pending;
      set(() => ({ pendingBackgroundSessionStop: latched }));
    }
    if (
      pending.turnId !== null &&
      activeTurnId !== null &&
      activeTurnId !== pending.turnId
    ) {
      // A different turn than the one the user confirmed against is running
      // (a queued turn started meanwhile, possibly while disconnected).
      // Firing at ITS end would take work the user never asked to stop -
      // release the escalation instead.
      set(() => ({ pendingBackgroundSessionStop: null }));
      return;
    }
    const turnActive = state.turnInProgress ?? state.activeTurn !== null;
    if (turnActive) return;
    const items = state.backgroundItems ?? [];
    if (items.length === 0) {
      // Everything settled with the turn - the session stop has nothing left
      // to do.
      set(() => ({ pendingBackgroundSessionStop: null }));
      return;
    }
    if (
      !items.some(
        (item) =>
          item.kind === "command" && item.individualStopUnavailable !== null,
      )
    ) {
      // The gated command settled on its own while the turn wound down, so
      // the reason for killing the provider session is gone. Honor the
      // confirmed "stop my background work" with graceful per-item stops
      // instead of the process kill.
      set(() => ({ pendingBackgroundSessionStop: null }));
      stopRemainingItemsIndividually(get, items);
      return;
    }
    sendBackgroundSessionStopFrame({ set, get });
  };

  /**
   * Openings the host's delivery view has named while pending or preparing -
   * the ones this store WATCHED. A client that watched a withdrawal takes the
   * prompt back even if another device already claimed it: this one was showing
   * the row, so the prompt returning to its composer is what the user saw
   * happen. See `peekMessageDeliveryRestoration`.
   */
  const watchedMessageDeliveryIds = ownedStateAccount.createPrivateStringSet(
    "watchedMessageDeliveryIds",
    settlePrivateStringSetCharge,
  );
  /**
   * Withdrawn openings this store has answered - restored, or found with
   * nothing to restore. Never cleared: a withdrawal is final, so a message
   * handled once has nothing left to hand back, and a second take would put the
   * same prompt in the composer twice.
   */
  const handledMessageDeliveryIds = ownedStateAccount.createPrivateStringSet(
    "handledMessageDeliveryIds",
    settlePrivateStringSetCharge,
  );
  // Replay only a receipt for this account, host, task and chat. Older
  // task/chat markers named neither owner nor host and could precede a
  // failed draft write. Trusting one could discard the only restore copy.
  const inheritedDeliveryRestoreAck =
    readPersistedDeliveryRestoreAck(chatDraftScope);
  if (inheritedDeliveryRestoreAck !== null) {
    handledMessageDeliveryIds.add(inheritedDeliveryRestoreAck.messageId);
  }

  /**
   * Send the acknowledgement a restored opening still owes, if it can go now.
   *
   * State-based and called from every point that can make it sendable - the
   * restore itself, each authoritative snapshot, each delivery change - for
   * the reason `maybeDispatchPendingBackgroundSessionStop` is: what completes
   * the obligation is the session becoming able to act, which arrives as a
   * frame rather than a click.
   *
   * Nothing goes while one is in flight, while the session has no view (a line
   * older than `1.15` cannot carry the frame, and the next snapshot says which
   * line this is), or while it cannot act (`sendAction` refuses). A view that
   * has moved on - to another message, to a prompt a later message released,
   * or to one a composer already claimed - leaves nothing to acknowledge, so
   * the marker goes. A frame lost with its connection is swept with that
   * connection's pendings, and the next snapshot's call sends it again.
   */
  const flushUnacknowledgedDeliveryRestore = (
    set: ChatSessionSetState,
    get: ChatSessionGetState,
  ): string | null => {
    const state = get();
    const marker = state.unacknowledgedDeliveryRestore;
    if (marker === null) return null;
    if (
      marker.clientActionId !== null &&
      Object.hasOwn(state.pendingActions, marker.clientActionId)
    ) {
      return null;
    }
    if (
      state.messageDelivery === null ||
      !messageDeliveryIsFrom(state, options.userId)
    )
      return null;
    if (!deliveryAwaitsRestoreAck(state.messageDelivery, marker.messageId)) {
      set(() => ({ unacknowledgedDeliveryRestore: null }));
      writePersistedDeliveryRestoreAck(chatDraftScope, null);
      acknowledgeDeliveryRestoreClaim(marker.messageId);
      return null;
    }
    const clientActionId = uuidv4();
    // Stamped BEFORE the frame goes, so no answer can outrun the id it settles.
    // A frame that does not go leaves an id no pending action carries, which
    // the next call reads as not in flight.
    set(() => ({
      unacknowledgedDeliveryRestore: { ...marker, clientActionId },
    }));
    return sendAction({
      set,
      get,
      frame: {
        kind: "messageDeliveryRestored",
        hasBinaryPayload: false,
        epicId: options.epicId,
        chatId: options.chatId,
        clientActionId,
        messageId: marker.messageId,
        expectedRevision: marker.expectedRevision,
      },
      pending: basicPending(clientActionId, "messageDeliveryRestored"),
      pendingUserMessage: null,
    });
  };

  /**
   * The acknowledgement answered, whichever way: the host takes any revision it
   * has reached and never refuses one, so there is nothing to retry.
   */
  const settleUnacknowledgedDeliveryRestore = (
    set: ChatSessionSetState,
    get: ChatSessionGetState,
    clientActionId: string,
  ): void => {
    const marker = get().unacknowledgedDeliveryRestore;
    if (marker === null || marker.clientActionId !== clientActionId) return;
    set(() => ({ unacknowledgedDeliveryRestore: null }));
    writePersistedDeliveryRestoreAck(chatDraftScope, null);
    acknowledgeDeliveryRestoreClaim(marker.messageId);
  };

  const closeStreamClient = (): void => {
    if (streamClient === null) return;
    const client = streamClient;
    streamClient = null;
    // The replacement is a new connection, which must be told the attention.
    attendingSent = null;
    if (notificationAttempt !== null) notificationAttempt.open = false;
    streamGuard.next();
    // A replaced client is a new connection - the old one's `closed` status
    // event is suppressed by the generation guard, so bump here too.
    bumpConnectionEpoch();
    client.close();
  };

  const store = create<ChatSessionState>()((rawSet, get) => {
    let openTiming: OpenStreamMark | undefined;
    const finishOpen = (outcome: "snapshot" | "failed"): void => {
      if (!openTiming) return;
      if (outcome === "snapshot") openTiming.receive(outcome);
      else openTiming.failed();
      openTiming = undefined;
    };
    // Keep send custody and its presentation in the same publication. Host
    // frames can move a prompt between surfaces before the action ack arrives.
    const set: SendActionInput["set"] = (update) => {
      rawSet((state) => {
        const patch = typeof update === "function" ? update(state) : update;
        if (patch === state) return state;
        const next = { ...state, ...patch };
        return { ...patch, ...reconcileSendState(state, next) };
      });
      flushHeldStop();
    };

    function flushHeldStop(): void {
      const state = get();
      const held = state.heldStop;
      if (
        !held ||
        !canSendAction(get) ||
        state.transcriptBaselineEpoch !== state.connectionEpoch
      )
        return;
      if (state.activeTurn?.userMessageId !== held.messageId) {
        cancelHeldQueuedPrompt(held, state);
        return;
      }
      rawSet({ heldStop: null });
      const sent = sendTurnStopFrame({
        source: "stopButton",
        set,
        get,
        clientActionId: held.clientActionId,
        turnId: state.activeTurn.turnId,
      });
      if (sent === null && get().heldStop === null) rawSet({ heldStop: held });
    }

    function cancelHeldQueuedPrompt(
      held: NonNullable<ChatSessionState["heldStop"]>,
      state: ChatSessionState,
    ): void {
      const queued = state.queue.items.find(
        (item) => item.kind === "prompt" && item.messageId === held.messageId,
      );
      if (queued !== undefined && !isOptimisticQueuedItem(queued)) {
        const attempt = held.queueCancellation;
        if (
          attempt !== undefined &&
          attempt.queueItemId === queued.queueItemId &&
          attempt.connectionEpoch === state.connectionEpoch
        )
          return;
        const clientActionId = uuidv4();
        // Bind before dispatch: sendAction publishes its pending record
        // synchronously and re-enters this wrapper.
        rawSet({
          heldStop: {
            ...held,
            queueCancellation: {
              clientActionId,
              queueItemId: queued.queueItemId,
              connectionEpoch: state.connectionEpoch,
            },
          },
        });
        const sent = sendQueueCancelFrame({
          set,
          get,
          clientActionId,
          queueItemId: queued.queueItemId,
        });
        if (
          sent === null &&
          get().heldStop?.queueCancellation?.clientActionId === clientActionId
        )
          rawSet({ heldStop: held });
      }
    }
    interface BufferedBlockDelta {
      readonly event: OpenRuntimeEvent;
      readonly turnId: string | null;
      readonly writeMark: number;
    }

    interface UnconfirmedColdWrite {
      readonly writeMark: number;
      readonly rounds: number;
      /** Exact row ordinals retired for this target, or `null` when unknown. */
      readonly pendingOrdinals: readonly number[] | null;
      /**
       * When a demoted span's row positions were unknown (unnamed mixed span
       * or invalidated across a coordinate-space boundary), charging is
       * deferred until a range minted after this sequence number actually
       * serves this target, so unrelated single-row reads never spend its
       * rounds while real repairs remain bounded by the cap.
       */
      readonly deferredChargeAfterSeq: number | null;
      /**
       * The most recently charged range request for this target, if minted at
       * send time. Retained while still in flight so an intervening auxiliary
       * snapshot cannot delete eligibility for the final round before its
       * answer lands.
       */
      readonly lastChargedRequestId: string | null;
    }

    // Cold writes dropped before seating a replacement body (deferred cold-turn
    // deltas or cold image-resolution updates). Retained across rebased and
    // back-to-back null-revision snapshots until a post-write range proves the
    // body current, the turn/message genuinely disappears, or the bounded
    // repair cap is reached. Rounds are charged ONLY when an actual covering
    // range request is minted (or, for unnamed mixed spans, when a post-demotion
    // response proves ownership), never on deduplicated span demotions. Every
    // retained key, metadata object and `pendingOrdinals` array is charged
    // incrementally to `ownedStateAccount` so unconfirmed writes are never
    // silently dropped to bound memory.
    const unconfirmedColdTurns = new Map<string, UnconfirmedColdWrite>();
    const unconfirmedColdMessages = new Map<string, UnconfirmedColdWrite>();
    let unconfirmedColdWriteBytes = { rawBytes: 0, estimatedHeapBytes: 0 };

    // Matches `retainedValueSize(map)` for a Map of `[id, entry]` pairs:
    // JSON `[[k,v],...]` uses 4 delimiter bytes per entry plus 1 for the outer
    // brackets (`4n + 1`); heap uses 32 per Map slot plus 48 per non-empty Map.
    const measureUnconfirmedColdEntry = (
      id: string,
      entry: UnconfirmedColdWrite,
    ): RetainedValueSize => {
      const keySize = retainedValueSize(id);
      const valueSize = retainedValueSize(entry);
      return {
        rawBytes: keySize.rawBytes + valueSize.rawBytes + 4,
        estimatedHeapBytes:
          keySize.estimatedHeapBytes + valueSize.estimatedHeapBytes + 32,
      };
    };

    const settleUnconfirmedColdWriteSize = (): void => {
      const nonEmptyMaps =
        (unconfirmedColdTurns.size > 0 ? 1 : 0) +
        (unconfirmedColdMessages.size > 0 ? 1 : 0);
      const next: RetainedValueSize = {
        rawBytes: unconfirmedColdWriteBytes.rawBytes + nonEmptyMaps,
        estimatedHeapBytes:
          unconfirmedColdWriteBytes.estimatedHeapBytes + nonEmptyMaps * 48,
      };
      if (
        !ownedStateAccount.updateUnconfirmedColdWriteSize(next) ||
        disposed ||
        !storeReady
      ) {
        return;
      }
      const total = ownedStateAccount.size();
      memory.chatWindows.recordOwnedStateSize(
        holderId,
        total.rawBytes,
        total.estimatedHeapBytes,
      );
      settleOwnedStateBudget();
    };

    const writeUnconfirmedColdEntry = (
      target: Map<string, UnconfirmedColdWrite>,
      id: string,
      entry: UnconfirmedColdWrite,
    ): void => {
      const previous = target.get(id);
      if (previous !== undefined) {
        const previousSize = measureUnconfirmedColdEntry(id, previous);
        unconfirmedColdWriteBytes = {
          rawBytes: unconfirmedColdWriteBytes.rawBytes - previousSize.rawBytes,
          estimatedHeapBytes:
            unconfirmedColdWriteBytes.estimatedHeapBytes -
            previousSize.estimatedHeapBytes,
        };
      }
      const nextSize = measureUnconfirmedColdEntry(id, entry);
      target.set(id, entry);
      unconfirmedColdWriteBytes = {
        rawBytes: unconfirmedColdWriteBytes.rawBytes + nextSize.rawBytes,
        estimatedHeapBytes:
          unconfirmedColdWriteBytes.estimatedHeapBytes +
          nextSize.estimatedHeapBytes,
      };
    };

    const removeUnconfirmedColdEntry = (
      target: Map<string, UnconfirmedColdWrite>,
      id: string,
    ): boolean => {
      const previous = target.get(id);
      if (previous === undefined) return false;
      target.delete(id);
      const previousSize = measureUnconfirmedColdEntry(id, previous);
      unconfirmedColdWriteBytes = {
        rawBytes: unconfirmedColdWriteBytes.rawBytes - previousSize.rawBytes,
        estimatedHeapBytes:
          unconfirmedColdWriteBytes.estimatedHeapBytes -
          previousSize.estimatedHeapBytes,
      };
      return true;
    };

    const setUnconfirmedColdWrite = (
      target: Map<string, UnconfirmedColdWrite>,
      id: string,
      entry: UnconfirmedColdWrite,
    ): void => {
      writeUnconfirmedColdEntry(target, id, entry);
      settleUnconfirmedColdWriteSize();
    };

    const deleteUnconfirmedColdWrite = (
      target: Map<string, UnconfirmedColdWrite>,
      id: string,
    ): void => {
      if (removeUnconfirmedColdEntry(target, id)) {
        settleUnconfirmedColdWriteSize();
      }
    };

    const hasInFlightColdRepair = (entry: UnconfirmedColdWrite): boolean =>
      entry.lastChargedRequestId !== null &&
      hydrationRequestMarks.has(entry.lastChargedRequestId);

    const recordUnconfirmedColdWrite = (
      target: Map<string, UnconfirmedColdWrite>,
      id: string,
      writeMark: number,
    ): void => {
      const existing = target.get(id);
      if (
        existing === undefined ||
        (writeMark > existing.writeMark &&
          existing.rounds >= MAX_PROVISIONAL_CATCH_UP_ROUNDS)
      ) {
        setUnconfirmedColdWrite(target, id, {
          writeMark,
          rounds: 0,
          pendingOrdinals: null,
          deferredChargeAfterSeq: null,
          lastChargedRequestId: null,
        });
      } else if (writeMark > existing.writeMark) {
        setUnconfirmedColdWrite(target, id, {
          writeMark,
          rounds: existing.rounds,
          pendingOrdinals: existing.pendingOrdinals,
          deferredChargeAfterSeq: existing.deferredChargeAfterSeq,
          lastChargedRequestId: existing.lastChargedRequestId,
        });
      }
    };

    const clearUnconfirmedColdWrites = (): void => {
      if (
        unconfirmedColdTurns.size === 0 &&
        unconfirmedColdMessages.size === 0
      ) {
        return;
      }
      unconfirmedColdTurns.clear();
      unconfirmedColdMessages.clear();
      unconfirmedColdWriteBytes = { rawBytes: 0, estimatedHeapBytes: 0 };
      settleUnconfirmedColdWriteSize();
    };

    const invalidateUnconfirmedColdOrdinals = (): void => {
      if (
        unconfirmedColdTurns.size === 0 &&
        unconfirmedColdMessages.size === 0
      ) {
        return;
      }
      for (const [turnId, entry] of [...unconfirmedColdTurns]) {
        writeUnconfirmedColdEntry(unconfirmedColdTurns, turnId, {
          writeMark: entry.writeMark,
          rounds: entry.rounds,
          pendingOrdinals: null,
          deferredChargeAfterSeq:
            entry.deferredChargeAfterSeq ?? mintedRangeSeq,
          lastChargedRequestId: null,
        });
      }
      for (const [messageId, entry] of [...unconfirmedColdMessages]) {
        writeUnconfirmedColdEntry(unconfirmedColdMessages, messageId, {
          writeMark: entry.writeMark,
          rounds: entry.rounds,
          pendingOrdinals: null,
          deferredChargeAfterSeq:
            entry.deferredChargeAfterSeq ?? mintedRangeSeq,
          lastChargedRequestId: null,
        });
      }
      settleUnconfirmedColdWriteSize();
    };

    // `blockDelta` coalescing. Deltas accumulate here and are folded into a
    // single `set()` per coordinator tick (one animation frame in production)
    // instead of one `set()` per token. Each entry records the writing turn
    // active on arrival so a deferred snapshot's pending turn can never fold
    // into an older published turn.
    let bufferedDeltas: BufferedBlockDelta[] = [];

    // `providers.list` nudge driven by the DURABLE auth-failure signal: an
    // error block tagged `code: "auth"` persisted on the latest assistant row
    // (a trailing user row - e.g. a message accepted after the failure - does
    // not hide it). Live failures already nudge via the `onBlockDelta` error
    // frame below; this covers failures that happened headlessly (an
    // A2A-triggered turn with no live subscriber) and only surface on
    // subscribe/rehydrate - reload, host restart, reconnect, or opening the
    // tab after the fact. Deduped by the failed turn's `turnId` (shared by the
    // live and persisted paths - `ChatActiveTurn.turnId` mirrors 1:1 onto the
    // eventual `AssistantMessage.turnId`), NOT once per store lifetime: a
    // reconnect can surface a NEW headless failure after the user already
    // re-authed the first one, and that later snapshot must still invalidate
    // the (long-staleTime) provider query. Re-delivery of the SAME row across
    // reconnects, or a snapshot arriving right after the live nudge already
    // fired for the same turn, stays a single nudge; a stale nudge is a
    // harmless refetch either way (the gate is a pure predicate).
    let nudgedAuthErrorTurnId: string | null = null;

    /**
     * Act on the whole-transcript answer, whichever line produced it.
     *
     * The SELECTION moved to `provider-auth-failure.ts` and the two lines get
     * it from different places - the legacy caller runs it over the snapshot's
     * full record array, the windowed caller reads the host's scalar. What
     * stays here is the dedupe, because the marker it compares against is also
     * written by the live `blockDelta` path below and neither line can see
     * that.
     *
     * `null` means "the latest turn did not fail on a credential", on both
     * lines. It never means "could not tell": that ambiguity is precisely what
     * the derived scalar exists to remove.
     */
    const nudgeProviderAuthFailure = (turnKey: string | null): void => {
      if (options.onProviderAuthError === null) return;
      if (turnKey === null) return;
      if (nudgedAuthErrorTurnId === turnKey) return;
      nudgedAuthErrorTurnId = turnKey;
      options.onProviderAuthError();
    };

    const applyBufferedDeltaBatch = (
      batch: ReadonlyArray<BufferedBlockDelta>,
    ): void => {
      if (batch.length === 0 || disposed) return;
      set((state) => {
        // Fold the batch through the same reducer used for a single delta,
        // threading the accumulated state so later deltas see earlier ones.
        // `applyBlockDelta` returns the input state (identity) or an empty
        // object on a no-op; skip both to keep the result reference stable
        // when nothing changed (zustand then fires no listeners).
        let merged: ChatSessionState = state;
        for (const entry of batch) {
          const partial = applyBlockDelta(
            merged,
            entry.event,
            imageWitnesses,
            entry.turnId,
          );
          if (partial === merged || Object.keys(partial).length === 0) {
            continue;
          }
          merged = { ...merged, ...partial };
        }
        const pendingActions = withoutSupersededInterviewDeliveryRetryActions(
          merged.pendingActions,
          merged.messages,
          merged.liveAssistantMessage,
          null,
        );
        const acceptedActions = withoutSupersededInterviewDeliveryRetryActions(
          merged.acceptedActions,
          merged.messages,
          merged.liveAssistantMessage,
          null,
        );
        return pendingActions === merged.pendingActions &&
          acceptedActions === merged.acceptedActions
          ? merged
          : { ...merged, pendingActions, acceptedActions };
      });
      evictWindowAfterInPlaceGrowth();
      // A streaming turn is under-read for its duration: block deltas defer
      // measurement, and `evictChatWindowForAccountant` settles before
      // deciding. The eviction above does not change that - it is gated on
      // `hydratedBytes`, which a `deferred` charge leaves unmoved, so it fires
      // only where a settled write already grew the tier and never serializes
      // the growing row. Recency stays the only budget fact this path can
      // honestly stamp without paying for that.
      //
      // Order carries no meaning: the eviction reads `hydratedBytes`, the
      // viewport range and the required ordinals, and publishes; the stamp
      // writes recency. Neither reads what the other writes. The eviction runs
      // first only so the stamp describes a settled window.
      recencyStamp = memory.stampChatRecency();
    };

    const drainBufferedDeltas = (): void => {
      if (bufferedDeltas.length === 0) return;
      const batch = bufferedDeltas;
      bufferedDeltas = [];
      applyBufferedDeltaBatch(batch);
    };

    const noteDroppedColdDelta = (
      entry: BufferedBlockDelta,
      incomingMessages: ReadonlyArray<OpenMessage>,
    ): void => {
      if (entry.event.type === "image_resolution.updated") {
        imageWitnesses.record(entry.event.messageId, entry.event.entry);
        recordUnconfirmedColdWrite(
          unconfirmedColdMessages,
          entry.event.messageId,
          entry.writeMark,
        );
        return;
      }
      const detachedTarget = detachedSubagentOwnerTarget(entry.event);
      if (detachedTarget !== null) {
        const owner = incomingMessages.find((message) =>
          assistantMessageOwnsBlock(message, detachedTarget.ownerBlockId),
        );
        if (owner !== undefined && owner.role === "assistant") {
          if (owner.turnId !== null) {
            recordUnconfirmedColdWrite(
              unconfirmedColdTurns,
              owner.turnId,
              entry.writeMark,
            );
          } else {
            recordUnconfirmedColdWrite(
              unconfirmedColdMessages,
              owner.messageId,
              entry.writeMark,
            );
          }
          return;
        }
      }
      const droppedTurnId = eventTurnIdOf(entry.event) ?? entry.turnId;
      if (droppedTurnId !== null) {
        recordUnconfirmedColdWrite(
          unconfirmedColdTurns,
          droppedTurnId,
          entry.writeMark,
        );
      }
    };

    // Reconcile buffered deltas against an incoming range or snapshot body
    // BEFORE seating it. Outside deferral, every buffered delta drains as
    // before. While a snapshot is deferred, only deltas targeting a row that
    // is BOTH held in `before` and present in `incomingMessages` apply into
    // `before` (by their stamped `turnId`, never against a mismatched published
    // `activeTurn`); deltas for a cold row that `incomingMessages` is about
    // to seat are dropped and recorded as unconfirmed cold writes so they can
    // neither mutate an unrelated turn nor replay onto a current body while
    // surviving across snapshot seats until proven current; unmatched deltas
    // stay buffered until their turn is served or deferral finishes.
    const drainBufferedDeltasBeforeSeat = (
      incomingMessages: ReadonlyArray<OpenMessage>,
    ): void => {
      if (bufferedDeltas.length === 0) return;
      if (deferredWindowedSnapshot === null) {
        drainBufferedDeltas();
        return;
      }
      const state = get();
      const incomingAssistantTurnIds = new Set<string>();
      const incomingMessageIds = new Set<string>();
      for (const message of incomingMessages) {
        if (message.role !== "assistant") continue;
        incomingMessageIds.add(message.messageId);
        if (message.turnId !== null) {
          incomingAssistantTurnIds.add(message.turnId);
        }
      }
      const toApply: BufferedBlockDelta[] = [];
      const retained: BufferedBlockDelta[] = [];
      const incoming = {
        messages: incomingMessages,
        assistantTurnIds: incomingAssistantTurnIds,
        messageIds: incomingMessageIds,
      };
      for (const entry of bufferedDeltas) {
        const disposition = deferredSeatDeltaDisposition(
          state,
          entry,
          incoming,
        );
        if (disposition === "apply") {
          toApply.push(entry);
        } else if (disposition === "retain") {
          retained.push(entry);
        } else {
          noteDroppedColdDelta(entry, incomingMessages);
        }
      }
      bufferedDeltas = retained;
      applyBufferedDeltaBatch(toApply);
    };

    const drainBufferedDeltasBeforeWindowedSnapshot = (
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
    ): void => {
      const currentWindow = get().transcriptWindow;
      if (
        snapshot.transcriptEpoch === currentWindow.epoch &&
        snapshot.indexRevision !== null &&
        !currentWindow.indexRevisionRebuilding &&
        snapshot.indexRevision < currentWindow.indexRevision
      ) {
        return;
      }
      drainBufferedDeltasBeforeSeat(snapshot.tail.messages);
    };

    const clearBufferedDeltasForSnapshotBoundary = (
      rebased: boolean,
      window: TranscriptWindow,
    ): void => {
      if (!rebased && isTailHydrated(window)) return;
      for (const entry of bufferedDeltas) {
        noteDroppedColdDelta(entry, []);
      }
      clearBufferedDeltas();
    };

    const pruneRemovedUnconfirmedColdWrites = (
      window: TranscriptWindow,
      activeTurnId: string | null,
      rebased: boolean,
    ): void => {
      if (!isTailHydrated(window)) return;
      let removed = false;
      for (const turnId of [...unconfirmedColdTurns.keys()]) {
        if (
          turnId !== activeTurnId &&
          !hasAssistantMessageForTurn(window, turnId)
        ) {
          if (removeUnconfirmedColdEntry(unconfirmedColdTurns, turnId)) {
            removed = true;
          }
        }
      }
      if (rebased) {
        for (const messageId of [...unconfirmedColdMessages.keys()]) {
          if (!window.records.messages.has(messageId)) {
            if (
              removeUnconfirmedColdEntry(unconfirmedColdMessages, messageId)
            ) {
              removed = true;
            }
          }
        }
      }
      if (removed) settleUnconfirmedColdWriteSize();
    };

    const retireUnconfirmedColdTurnSpan = (
      window: TranscriptWindow,
      turnId: string,
      entry: UnconfirmedColdWrite,
      activeTurnId: string | null,
    ): TranscriptWindow => {
      const rounds = Math.max(entry.rounds, budgetForTurn(turnId).rounds);
      if (rounds >= MAX_PROVISIONAL_CATCH_UP_ROUNDS) {
        if (!hasInFlightColdRepair(entry)) {
          deleteUnconfirmedColdWrite(unconfirmedColdTurns, turnId);
        }
        return window;
      }
      if (!hasFreshSpanForTurn(window, turnId)) return window;
      const knownOrdinals = knownFreshRowOrdinalsForTurn(window, turnId);
      const next = refreshDeferredTurn(window, turnId);
      if (next === window) return window;
      // Do NOT charge a round here: repeated deduplicated snapshots retire
      // without minting a request. Known ordinals charge at the mint; unknown
      // positions defer charging until a post-demotion answer proves ownership.
      const pendingOrdinals = knownOrdinals.length > 0 ? knownOrdinals : null;
      const deferredChargeAfterSeq =
        pendingOrdinals === null
          ? (entry.deferredChargeAfterSeq ?? mintedRangeSeq)
          : null;
      setUnconfirmedColdWrite(unconfirmedColdTurns, turnId, {
        writeMark: entry.writeMark,
        rounds,
        pendingOrdinals,
        deferredChargeAfterSeq,
        lastChargedRequestId: entry.lastChargedRequestId,
      });
      if (turnId === activeTurnId) {
        catchUpBudget = { turnId, unsound: true, rounds };
        pendingCatchUp =
          pendingOrdinals === null
            ? null
            : { turnId, ordinals: pendingOrdinals };
      }
      return next;
    };

    const retireUnconfirmedColdMessageSpan = (
      window: TranscriptWindow,
      messageId: string,
      entry: UnconfirmedColdWrite,
      activeTurnId: string | null,
    ): TranscriptWindow => {
      const record = window.records.messages.get(messageId)?.record;
      const turnId = record?.role === "assistant" ? record.turnId : null;
      const rounds =
        turnId !== null
          ? Math.max(entry.rounds, budgetForTurn(turnId).rounds)
          : entry.rounds;
      if (rounds >= MAX_PROVISIONAL_CATCH_UP_ROUNDS) {
        if (!hasInFlightColdRepair(entry)) {
          deleteUnconfirmedColdWrite(unconfirmedColdMessages, messageId);
        }
        return window;
      }
      const spanStarts = freshSpanStartOrdinalsForMessage(window, messageId);
      if (spanStarts.length === 0) return window;
      const knownOrdinals = knownFreshRowOrdinalsForMessage(
        window,
        messageId,
        turnId,
      );
      const next = refreshSeatedRows(window, spanStarts);
      if (next === window) return window;
      const pendingOrdinals = knownOrdinals.length > 0 ? knownOrdinals : null;
      const deferredChargeAfterSeq =
        pendingOrdinals === null
          ? (entry.deferredChargeAfterSeq ?? mintedRangeSeq)
          : null;
      setUnconfirmedColdWrite(unconfirmedColdMessages, messageId, {
        writeMark: entry.writeMark,
        rounds,
        pendingOrdinals,
        deferredChargeAfterSeq,
        lastChargedRequestId: entry.lastChargedRequestId,
      });
      if (turnId !== null && turnId === activeTurnId) {
        catchUpBudget = { turnId, unsound: true, rounds };
        pendingCatchUp =
          pendingOrdinals === null
            ? null
            : { turnId, ordinals: pendingOrdinals };
      }
      return next;
    };

    const rangeOverlapsOrdinals = (
      range: OrdinalRange,
      ordinals: readonly number[] | null,
    ): boolean =>
      ordinals !== null &&
      ordinals.some(
        (ordinal) => ordinal >= range.fromOrdinal && ordinal < range.toOrdinal,
      );

    const chargedColdWriteEntry = (input: {
      readonly requestId: string;
      readonly entry: UnconfirmedColdWrite;
      readonly range: OrdinalRange;
      readonly turnId: string | null;
      readonly chargedCatchUpTurnId: string | null;
      readonly chargedCatchUpRounds: number | null;
    }): UnconfirmedColdWrite | null => {
      const overlapped = rangeOverlapsOrdinals(
        input.range,
        input.entry.pendingOrdinals,
      );
      const syncedWithActive =
        input.turnId !== null &&
        input.turnId === input.chargedCatchUpTurnId &&
        input.chargedCatchUpRounds !== null;
      if (!overlapped && !syncedWithActive) return null;
      const nextRounds = syncedWithActive
        ? Math.max(
            input.entry.rounds + (overlapped ? 1 : 0),
            input.chargedCatchUpRounds,
          )
        : input.entry.rounds + 1;
      return {
        writeMark: input.entry.writeMark,
        rounds: nextRounds,
        pendingOrdinals: null,
        deferredChargeAfterSeq: null,
        lastChargedRequestId: input.requestId,
      };
    };

    const chargeUnconfirmedColdWritesForRange = (input: {
      readonly requestId: string;
      readonly range: OrdinalRange;
      readonly chargedCatchUpTurnId: string | null;
      readonly chargedCatchUpRounds: number | null;
      readonly chargedRoundsByTurn: Map<string, number>;
    }): void => {
      const {
        requestId,
        range,
        chargedCatchUpTurnId,
        chargedCatchUpRounds,
        chargedRoundsByTurn,
      } = input;
      let mutated = false;
      for (const [turnId, entry] of [...unconfirmedColdTurns]) {
        const updated = chargedColdWriteEntry({
          requestId,
          entry,
          range,
          turnId,
          chargedCatchUpTurnId,
          chargedCatchUpRounds,
        });
        if (updated !== null) {
          writeUnconfirmedColdEntry(unconfirmedColdTurns, turnId, updated);
          mutated = true;
          chargedRoundsByTurn.set(
            turnId,
            Math.max(chargedRoundsByTurn.get(turnId) ?? 0, updated.rounds),
          );
        }
      }
      const records = get().transcriptWindow.records.messages;
      for (const [messageId, entry] of [...unconfirmedColdMessages]) {
        const record = records.get(messageId)?.record;
        const turnId = record?.role === "assistant" ? record.turnId : null;
        const updated = chargedColdWriteEntry({
          requestId,
          entry,
          range,
          turnId,
          chargedCatchUpTurnId,
          chargedCatchUpRounds,
        });
        if (updated !== null) {
          writeUnconfirmedColdEntry(
            unconfirmedColdMessages,
            messageId,
            updated,
          );
          mutated = true;
          if (turnId !== null) {
            chargedRoundsByTurn.set(
              turnId,
              Math.max(chargedRoundsByTurn.get(turnId) ?? 0, updated.rounds),
            );
          }
        }
      }
      if (mutated) settleUnconfirmedColdWriteSize();
    };

    const syncDeferredChargeBudget = (
      turnId: string,
      rounds: number,
      activeTurnId: string | null,
    ): void => {
      if (turnId !== activeTurnId && catchUpBudget?.turnId !== turnId) return;
      const unsound =
        catchUpBudget?.turnId === turnId ? catchUpBudget.unsound : true;
      catchUpBudget = { turnId, unsound, rounds };
    };

    const chargeDeferredColdTurnWrite = (input: {
      readonly turnId: string;
      readonly requestSeq: number;
      readonly activeTurnId: string | null;
      readonly chargedRoundsByTurn: Map<string, number>;
    }): boolean => {
      const entry = unconfirmedColdTurns.get(input.turnId);
      if (
        entry === undefined ||
        entry.deferredChargeAfterSeq === null ||
        input.requestSeq <= entry.deferredChargeAfterSeq
      ) {
        return false;
      }
      const alreadyCharged = input.chargedRoundsByTurn.get(input.turnId);
      const nextRounds =
        alreadyCharged !== undefined
          ? Math.max(entry.rounds + 1, alreadyCharged)
          : Math.max(entry.rounds, budgetForTurn(input.turnId).rounds) + 1;
      writeUnconfirmedColdEntry(unconfirmedColdTurns, input.turnId, {
        writeMark: entry.writeMark,
        rounds: nextRounds,
        pendingOrdinals: null,
        deferredChargeAfterSeq: null,
        lastChargedRequestId: null,
      });
      if (alreadyCharged === undefined) {
        input.chargedRoundsByTurn.set(input.turnId, nextRounds);
        syncDeferredChargeBudget(input.turnId, nextRounds, input.activeTurnId);
      }
      return true;
    };

    const chargeDeferredColdMessageWrite = (input: {
      readonly messageId: string;
      readonly turnId: string | null;
      readonly requestSeq: number;
      readonly activeTurnId: string | null;
      readonly chargedRoundsByTurn: Map<string, number>;
    }): boolean => {
      const entry = unconfirmedColdMessages.get(input.messageId);
      if (
        entry === undefined ||
        entry.deferredChargeAfterSeq === null ||
        input.requestSeq <= entry.deferredChargeAfterSeq
      ) {
        return false;
      }
      const alreadyChargedTurnRounds =
        input.turnId === null
          ? undefined
          : input.chargedRoundsByTurn.get(input.turnId);
      const nextRounds =
        alreadyChargedTurnRounds !== undefined
          ? Math.max(entry.rounds + 1, alreadyChargedTurnRounds)
          : (input.turnId !== null
              ? Math.max(entry.rounds, budgetForTurn(input.turnId).rounds)
              : entry.rounds) + 1;
      writeUnconfirmedColdEntry(unconfirmedColdMessages, input.messageId, {
        writeMark: entry.writeMark,
        rounds: nextRounds,
        pendingOrdinals: null,
        deferredChargeAfterSeq: null,
        lastChargedRequestId: null,
      });
      if (alreadyChargedTurnRounds === undefined && input.turnId !== null) {
        input.chargedRoundsByTurn.set(input.turnId, nextRounds);
        syncDeferredChargeBudget(input.turnId, nextRounds, input.activeTurnId);
      }
      return true;
    };

    const chargeDeferredUnconfirmedColdWrites = (
      response: OpenChatRangeResponse,
      sentUnderMark: HydrationRequestMark | undefined,
    ): void => {
      if (
        sentUnderMark === undefined ||
        (unconfirmedColdTurns.size === 0 && unconfirmedColdMessages.size === 0)
      ) {
        return;
      }
      const activeTurnId = writingTurnId();
      const chargedRoundsByTurn = new Map<string, number>(
        sentUnderMark.chargedTurnRounds ?? undefined,
      );
      let mutated = false;
      for (const message of response.messages) {
        if (message.role !== "assistant") continue;
        if (
          message.turnId !== null &&
          chargeDeferredColdTurnWrite({
            turnId: message.turnId,
            requestSeq: sentUnderMark.seq,
            activeTurnId,
            chargedRoundsByTurn,
          })
        ) {
          mutated = true;
        }
        if (
          chargeDeferredColdMessageWrite({
            messageId: message.messageId,
            turnId: message.turnId,
            requestSeq: sentUnderMark.seq,
            activeTurnId,
            chargedRoundsByTurn,
          })
        ) {
          mutated = true;
        }
      }
      if (mutated) settleUnconfirmedColdWriteSize();
    };

    // A bulk replacement snapshot (same-epoch or rebased) can arrive sliced
    // BEFORE a buffered cold write, and a second null-revision snapshot can
    // cancel the first repair before it returns. Prune genuinely removed
    // targets, then retire unproven fresh spans for every surviving cold write
    // into the stale tier so `requestPlannedHydration` immediately fetches an
    // authoritative post-write range.
    const reconcileUnconfirmedColdSnapshotWrites = (input: {
      readonly window: TranscriptWindow;
      readonly snapshot: ChatWindowedSnapshotFrame["snapshot"];
      readonly snapshotAccepted: boolean;
      readonly rebased: boolean;
    }): TranscriptWindow => {
      if (
        !input.snapshotAccepted ||
        (unconfirmedColdTurns.size === 0 && unconfirmedColdMessages.size === 0)
      ) {
        return input.window;
      }
      const activeTurnId = input.snapshot.activeTurn?.turnId ?? null;
      pruneRemovedUnconfirmedColdWrites(
        input.window,
        activeTurnId,
        input.rebased,
      );
      let repaired = input.window;
      for (const [turnId, entry] of [...unconfirmedColdTurns]) {
        repaired = retireUnconfirmedColdTurnSpan(
          repaired,
          turnId,
          entry,
          activeTurnId,
        );
      }
      for (const [messageId, entry] of [...unconfirmedColdMessages]) {
        repaired = retireUnconfirmedColdMessageSpan(
          repaired,
          messageId,
          entry,
          activeTurnId,
        );
      }
      return repaired;
    };

    const chargeCatchUpRepairForRange = (
      requestId: string,
      range: OrdinalRange,
      repairs: boolean,
    ): ReadonlyMap<string, number> | null => {
      let chargedTurnId: string | null = null;
      let chargedRounds: number | null = null;
      const chargedRoundsByTurn = new Map<string, number>();
      if (repairs) {
        pendingCatchUp = null;
        if (catchUpBudget !== null) {
          catchUpBudget = {
            ...catchUpBudget,
            rounds: catchUpBudget.rounds + 1,
          };
          chargedTurnId = catchUpBudget.turnId;
          chargedRounds = catchUpBudget.rounds;
          chargedRoundsByTurn.set(chargedTurnId, chargedRounds);
        }
      }
      chargeUnconfirmedColdWritesForRange({
        requestId,
        range,
        chargedCatchUpTurnId: chargedTurnId,
        chargedCatchUpRounds: chargedRounds,
        chargedRoundsByTurn,
      });
      return chargedRoundsByTurn.size === 0 ? null : chargedRoundsByTurn;
    };

    const settleUnconfirmedColdMessageWrite = (input: {
      readonly next: TranscriptWindow;
      readonly before: TranscriptWindow;
      readonly seated: TranscriptWindow;
      readonly message: Extract<OpenMessage, { role: "assistant" }>;
      readonly sentUnderMark: HydrationRequestMark | undefined;
      readonly activeTurnId: string | null;
    }): TranscriptWindow => {
      const msgEntry = unconfirmedColdMessages.get(input.message.messageId);
      if (msgEntry === undefined) return input.next;
      const seatedEntry = input.seated.records.messages.get(
        input.message.messageId,
      );
      const installed =
        seatedEntry !== undefined &&
        seatedEntry.servedAt > input.before.clock &&
        seatedEntry.record.role === "assistant" &&
        jsonValuesEqual(
          seatedEntry.record.imageResolutions,
          input.message.imageResolutions,
        ) &&
        jsonValuesEqual(seatedEntry.record.blocks, input.message.blocks);
      if (
        input.sentUnderMark !== undefined &&
        input.sentUnderMark.body >= msgEntry.writeMark &&
        installed
      ) {
        deleteUnconfirmedColdWrite(
          unconfirmedColdMessages,
          input.message.messageId,
        );
        return input.next;
      }
      return retireUnconfirmedColdMessageSpan(
        input.next,
        input.message.messageId,
        msgEntry,
        input.activeTurnId,
      );
    };

    const settleUnconfirmedColdRangeWrites = (input: {
      readonly response: OpenChatRangeResponse;
      readonly before: TranscriptWindow;
      readonly seated: TranscriptWindow;
      readonly sentUnderMark: HydrationRequestMark | undefined;
      readonly markIsCurrent: boolean;
    }): TranscriptWindow => {
      if (
        unconfirmedColdTurns.size === 0 &&
        unconfirmedColdMessages.size === 0
      ) {
        return input.seated;
      }
      const { response, before, seated, sentUnderMark, markIsCurrent } = input;
      const activeTurnId = writingTurnId();
      let next = seated;
      for (const message of response.messages) {
        if (message.role !== "assistant") continue;
        if (message.turnId !== null) {
          const turnEntry = unconfirmedColdTurns.get(message.turnId);
          if (turnEntry !== undefined) {
            const installed = rangeRecordsInstalled(
              before,
              seated,
              response.messages,
              message.turnId,
            );
            const turnMarkCurrent =
              sentUnderMark !== undefined &&
              sentUnderMark.body >= turnEntry.writeMark &&
              (message.turnId !== activeTurnId || markIsCurrent);
            if (turnMarkCurrent && installed) {
              deleteUnconfirmedColdWrite(unconfirmedColdTurns, message.turnId);
            } else {
              next = retireUnconfirmedColdTurnSpan(
                next,
                message.turnId,
                turnEntry,
                activeTurnId,
              );
            }
          }
        }
        next = settleUnconfirmedColdMessageWrite({
          next,
          before,
          seated,
          message,
          sentUnderMark,
          activeTurnId,
        });
      }
      return next;
    };

    // Coordinator ticks and non-seating consuming frames hold deltas while a
    // windowed snapshot waits for its tail; seating paths (`seatRangeAnswer`,
    // `onWindowedSnapshot`) reconcile via `drainBufferedDeltasBeforeSeat`.
    const applyBufferedDeltas = (): void => {
      if (bufferedDeltas.length === 0 || deferredWindowedSnapshot !== null) {
        return;
      }
      drainBufferedDeltas();
    };

    /**
     * Run the fresh tier's eviction after an in-place rewrite grew it.
     *
     * `rewriteWindowMessage` recomputes `hydratedBytes` exactly for a CHARGED
     * write and then applies only `boundStaleTierToBudget`, which by
     * construction cannot drop a fresh span - and the reducers' callers publish
     * the returned window directly. So repeated growth on an already-settled
     * turn (a detached subagent's progress, an image resolving) could hold the
     * fresh tier above the budget for as long as no range or snapshot was
     * seated, and keep growing.
     *
     * Here rather than inside the window module, because the eviction's
     * protections are the CALLER's to supply: `visibleTranscriptRange` and the
     * rows a pending question sits on. The latter especially cannot be retained
     * on the window the way the viewport can - `onWindowedSnapshot` passes the
     * FRAME's pair precisely because protecting the rows the previous snapshot
     * was blocked on would protect the wrong ones - so it is derived from
     * current state at the moment of use, exactly as `onRange` does.
     *
     * Gated on `hydratedBytes` alone, which is what makes this affordable on
     * the delta path. The figure is exact after a `now` charge and deliberately
     * UNMOVED by a `deferred` one, so the streaming row's growth cannot trip
     * this and `settleWindowBytes` is never paid per token - which is the whole
     * reason the deferred charge exists.
     */
    function evictWindowAfterInPlaceGrowth(): void {
      if (disposed) return;
      const state = get();
      if (!isWindowedTranscript(state)) return;
      if (state.transcriptWindow.hydratedBytes <= TRANSCRIPT_WINDOW_MAX_BYTES) {
        return;
      }
      const evicted = evictTranscriptWindowToBudget(
        state.transcriptWindow,
        TRANSCRIPT_WINDOW_MAX_BYTES,
        visibleTranscriptRange,
        requiredHydrationOrdinalsOf(state).protectedOrdinals,
      );
      if (evicted === state.transcriptWindow) return;
      publishWindowedTranscript(evicted, null);
    }

    const lease = options.streamFlushCoordinator.register({
      flush: applyBufferedDeltas,
      hasPending: () => bufferedDeltas.length > 0,
    });
    flushLease = lease;

    const clearBufferedDeltas = (): void => {
      bufferedDeltas = [];
    };

    // Synchronous pre-frame flush used by consuming frames. The coordinator's
    // armed tick then no-ops for this store (`hasPending` is false).
    const flushBlockDeltas = (): void => {
      applyBufferedDeltas();
    };

    const mainStillHoldsDisplaced = (actionId: string): boolean =>
      readDesktopDisplacedChatDrafts(chatDraftScope)?.some(
        (draft) => draft.actionId === actionId,
      ) === true;

    const adoptDisplacedCustody = (actionId: string): boolean => {
      const state = get();
      const restoration = state.failedSendRestoration;
      if (restoration?.clientActionId === actionId) {
        if (restoration.mainDisplaced !== true)
          set({
            failedSendRestoration: { ...restoration, mainDisplaced: true },
          });
        return true;
      }
      if (!Object.hasOwn(state.lastCopyPrompts, actionId)) return false;
      const prompt = state.lastCopyPrompts[actionId];
      if (prompt.mainDisplaced !== true)
        set({
          lastCopyPrompts: withLastCopyPrompts(state.lastCopyPrompts, [
            { ...prompt, mainDisplaced: true },
          ]),
        });
      return true;
    };

    const returnReconciledDraftSends = (
      sends: readonly ReturnedDraftSend[],
    ): void => {
      for (const { clientActionId, messageId } of sends) {
        if (
          chatDraftScope !== null &&
          returnDesktopDraftTake(chatDraftScope, messageId, {
            clientActionId,
            fromChat: true,
          }) === "displaced"
        )
          adoptDisplacedCustody(clientActionId);
      }
    };

    const returnReconciledQueueEdits = (
      settlements: readonly QueueEditSettlement[],
    ): void => {
      for (const settlement of settlements) {
        if (
          settlement.kind === "content_returned" &&
          settlement.cause === "not_applied" &&
          settlement.restore.draftDeliveries !== undefined &&
          settleDesktopQueueEditDraft(
            chatDraftScope,
            settlement.clientActionId,
            false,
          )
        ) {
          adoptDisplacedCustody(settlement.clientActionId);
        }
      }
    };

    /** What each mounted composer of this chat would restore into now. */
    const composerRestoreTargets = new Set<() => ChatDraftAddress | null>();
    /**
     * Takes main put back in a slot after a reconnect whose hand-back waits
     * to be judged: the composers of this chat mounted here take no restore
     * yet, or main holds the draft in a composer's slot and the projection
     * here does not show it yet. Judged again when a composer binds or
     * unbinds or a projection lands. Each keeps the desktop clear revision it
     * first waited under.
     */
    const pendingResumedHandBacks = new Map<
      string,
      {
        readonly take: ChatDraftTakeProjection;
        readonly clearRevision: number | null;
      }
    >();
    const resumedHandBackShown = (
      handBack: MainDraftHandBack | null,
    ): "shown" | "hidden" | "pending" => {
      if (handBack === null || composerRestoreTargets.size === 0)
        return "hidden";
      const verdicts = [...composerRestoreTargets].flatMap((resolve) => {
        const address = resolve();
        return address === null
          ? []
          : [composerShowsHandBack(address, handBack)];
      });
      if (verdicts.includes("shown")) return "shown";
      return verdicts.length === 0 || verdicts.includes("pending")
        ? "pending"
        : "hidden";
    };
    /**
     * A draft main put back in a slot after a reconnect: restored only where
     * a composer of this chat shows it; a slot none shows is kept as a copy to
     * take, not called restored. Main is read again at each judgement: the
     * draft can leave the slot while the composer is still opening.
     */
    const settleResumedHandBack = (
      take: ChatDraftTakeProjection,
      clearRevision: number | null,
    ): void => {
      const shown = resumedHandBackShown(
        peekMainDraftHandBack(take.messageId, take.actionId),
      );
      if (shown === "pending") {
        pendingResumedHandBacks.set(take.actionId, { take, clearRevision });
        return;
      }
      pendingResumedHandBacks.delete(take.actionId);
      consumeMainDraftHandBack(take.messageId, take.actionId);
      if (shown === "hidden") {
        // A clear applied since removed the hand-back on purpose: no copy
        // brings back what it cleared.
        if (currentDesktopClearRevision() !== clearRevision) return;
        const copy = submittedSendCopy(
          take.actionId,
          take.submitted,
          captureAccountWriteLifetime(),
        );
        if (copy !== null)
          set((current) => ({
            errorNotices: appendErrorNotice(
              current.errorNotices,
              unrecoverableSendNotice(copy),
              current.deliveredNoticeActionIds,
            ),
            lastCopyPrompts: recordLastCopyPrompt(
              current.lastCopyPrompts,
              copy,
            ),
          }));
        return;
      }
      set((current) => ({
        errorNotices: appendErrorNotice(
          current.errorNotices,
          {
            code: SEND_RESTORED_NOTICE_CODE,
            message:
              "Message was not confirmed after reconnect. Your draft was restored.",
            severity: "warning",
            clientActionId: take.actionId,
          },
          current.deliveredNoticeActionIds,
        ),
      }));
    };
    const reviewPendingResumedHandBacks = (): void => {
      if (disposed) return;
      for (const { take, clearRevision } of [
        ...pendingResumedHandBacks.values(),
      ])
        settleResumedHandBack(take, clearRevision);
    };
    let resumedDraftDeadlineTimer: number | null = null;
    const resumedDraftDeadlinePassed = (
      take: ChatDraftTakeProjection,
    ): boolean => {
      const remaining = take.resumedRecoveryReadyAt - Date.now();
      if (remaining <= 0) return true;
      resumedDraftDeadlineTimer ??= window.setTimeout(() => {
        resumedDraftDeadlineTimer = null;
        reviewResumedDraftTakes();
      }, remaining);
      return false;
    };

    const settleResumedDraftTake = (
      state: ChatSessionState,
      take: ChatDraftTakeProjection,
    ): void => {
      const { scope } = take;
      if (take.queueEdit) {
        settleDesktopQueueEditDraft(
          scope,
          take.actionId,
          resumedQueueEditMatches(state, take),
        );
        return;
      }
      if (resumedSendMatches(state, take.messageId)) {
        observeDesktopChatDraftSends(scope, [take.messageId]);
        return;
      }
      if (
        returnDesktopDraftTake(scope, take.messageId, {
          clientActionId: take.actionId,
          fromChat: true,
        }) !== "slot"
      )
        return;
      settleResumedHandBack(take, currentDesktopClearRevision());
    };

    const reviewResumedDraftTakes = (): void => {
      const state = get();
      const scope = chatDraftScope;
      if (
        disposed ||
        scope === null ||
        !desktopLandingSends() ||
        !hasCompleteLiveTranscript(state, connectionEpoch)
      )
        return;
      const takes = readDesktopChatDraftTakes(scope.accountId);
      if (takes === null) return;
      for (const take of takes) {
        if (!matchesResumedDraftTake(take, scope)) continue;
        if (!resumedDraftDeadlinePassed(take)) continue;
        settleResumedDraftTake(state, take);
      }
    };

    const restorePendingDraftTakes = (): void => {
      if (chatDraftScope === null || !desktopLandingSends()) return;
      const takes = readDesktopChatDraftTakes(chatDraftScope.accountId);
      if (takes === null) return;
      const state = get();
      const settings =
        state.currentComposerSettings ??
        state.chat?.settings ??
        pendingDraftTakeRunSettings(options.hostId);
      const lifetime = captureAccountWriteLifetime();
      const resumedSends = takes.filter(
        (take) =>
          !take.queueEdit && matchesResumedDraftTake(take, chatDraftScope),
      );
      const obsolete = Object.values(state.pendingActions).filter(
        (action) =>
          action.resumedDraftTake === true &&
          !resumedSends.some(
            ({ actionId }) => actionId === action.clientActionId,
          ),
      );
      const pending = { ...state.pendingActions };
      let users = state.pendingUserMessages;
      if (obsolete.length > 0) {
        for (const { clientActionId } of obsolete)
          delete pending[clientActionId];
        users = users.filter(
          (user) =>
            Object.hasOwn(pending, user.clientActionId) ||
            !obsolete.some(
              ({ clientActionId }) => user.clientActionId === clientActionId,
            ),
        );
      }
      for (const take of resumedSends) {
        const { actionId, messageId } = take;
        if (
          Object.hasOwn(pending, actionId) ||
          state.messages.some((message) => message.messageId === messageId) ||
          state.queue.items.some(
            (item) => item.kind === "prompt" && item.messageId === messageId,
          ) ||
          users.some((user) => user.messageId === messageId)
        )
          continue;
        const projected = pendingDraftTakeMessage(
          take,
          settings,
          lifetime,
          connectionEpoch,
        );
        if (projected === null) continue;
        pending[actionId] = projected.pending;
        users = [...users, projected.user];
      }
      if (users !== state.pendingUserMessages)
        set({ pendingActions: pending, pendingUserMessages: users });
    };

    const restoreDisplacedChatDrafts = (): void => {
      const state = get();
      const drafts = readDesktopDisplacedChatDrafts(chatDraftScope);
      const outstanding =
        drafts === null
          ? null
          : new Set(drafts.map(({ actionId }) => actionId));
      const expired = new Set(
        Object.values(state.lastCopyPrompts)
          .filter((prompt) =>
            chatReturnExpired(prompt, prompt.clientActionId, outstanding),
          )
          .map((prompt) => prompt.clientActionId),
      );
      const restoration = state.failedSendRestoration;
      if (
        restoration !== null &&
        chatReturnExpired(restoration, restoration.clientActionId, outstanding)
      )
        expired.add(restoration.clientActionId);
      if (expired.size > 0)
        set({
          failedSendRestoration:
            restoration !== null && expired.has(restoration.clientActionId)
              ? null
              : restoration,
          lastCopyPrompts: Object.fromEntries(
            Object.entries(state.lastCopyPrompts).filter(
              ([id]) => !expired.has(id),
            ),
          ),
          errorNotices: state.errorNotices.filter(
            (notice) => !expired.has(notice.clientActionId ?? ""),
          ),
        });
      const lifetime = captureAccountWriteLifetime();
      if (drafts === null || !draftWriteStillCurrent(lifetime)) return;
      for (const { actionId, submitted } of drafts) {
        const state = get();
        if (adoptDisplacedCustody(actionId)) continue;
        if (state.deliveredLastCopyActionIds.has(actionId)) continue;
        const copy = submittedSendCopy(actionId, submitted, lifetime);
        if (copy === null) continue;
        const refused: UnrecoverableSend = { ...copy, mainDisplaced: true };
        set({
          errorNotices: appendErrorNotice(
            state.errorNotices,
            unrecoverableSendNotice(refused),
            state.deliveredNoticeActionIds,
          ),
          lastCopyPrompts: recordLastCopyPrompt(state.lastCopyPrompts, refused),
        });
      }
    };

    /**
     * The authoritative-snapshot fold, shared by BOTH lines.
     *
     * Named and hoisted rather than left inline because the windowed line
     * needs exactly this - the pending-send reconcile, the queue merge, the
     * worktree-intent hand-back, the interview-draft reap - over a transcript
     * that arrives differently. Re-implementing it for the windowed peer
     * would be a second copy of the most intricate fold in this store, and
     * the two would drift on the first bug fixed in one of them.
     *
     * It takes a LEGACY-shaped snapshot; the windowed caller adapts. See
     * `applyWindowedSnapshotFrame` for what that adaptation is and is not.
     *
     * `extra` is merged into the fold's own `set`, so state that must land
     * ATOMICALLY with the published transcript can. The windowed caller passes
     * the new `transcriptWindow` (and its snapshot aux) through here rather
     * than setting it in its own earlier `set`, because the row merge treats
     * "span names a row `rendered` lacks" as deliberate renderer suppression -
     * and a store state holding new spans beside old rendered models makes
     * that judgement about a legitimate new row. The legacy caller passes
     * either `null` or the windowed-state RESET (a downgrade is the same
     * atomicity argument in reverse).
     *
     * `authFailureTurnKey` is passed in rather than scanned from `frame`
     * because THIS is the one question the adaptation cannot carry: the
     * windowed caller's `frame.snapshot.chat.messages` is the hydrated subset,
     * so a scan here would answer "no failure" for a failure that is merely
     * cold. Each caller supplies the whole-transcript answer its own line has -
     * the legacy scan, or the host's scalar - and the two agree by running the
     * same selection.
     */
    const applyAuthoritativeSnapshot = (
      frame: ChatSnapshotFrame,
      extra: Partial<ChatSessionState> | null,
      authFailureTurnKey: string | null,
      evidence: {
        readonly proof: SnapshotProof | null;
        /** Its own transcript was taken: the open questions it lists are current. */
        readonly accepted: boolean;
        /** See `ReconcileSnapshotInput.tailMessageIds`. */
        readonly tailMessageIds: ReadonlySet<string> | null;
        readonly flushPendingDeltas: "before" | "after";
      },
    ): void => {
      const { proof, accepted, tailMessageIds, flushPendingDeltas } = evidence;
      if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
        return;
      }
      const opening = !get().snapshotLoaded;
      if (opening) restoreDisplacedChatDrafts();
      nudgeProviderAuthFailure(authFailureTurnKey);
      if (flushPendingDeltas === "before") {
        flushBlockDeltas();
      }
      // Pendings dispatched on an earlier connection never see their ack, so
      // the snapshot drops them (below). Computed here, before the set, so a
      // swept `editUserMessage` gets its staged worktree intent restored the
      // same way a rejected one does - the drop otherwise leaves the slot
      // cleared and the next resend runs against the prior binding. Reads
      // `get()` (no pendingActions mutation happens before the set), so it
      // sees the same state the updater will.
      const sweep = sweepStalePendingActions(
        get().pendingActions,
        connectionEpoch,
      );
      // A swept steer will never get its ack, the only reader of its entry.
      for (const sweptId of sweep.sweptActionIds) {
        steersAwaitingAck.delete(sweptId);
      }
      // Every swept id came from this same `pendingActions` snapshot, so the
      // lookup is always present. DEFERRED past the reconcile rather than
      // applied here: the slot holds one pick, and a swept edit is not the
      // only claimant. See `restoreOneWorktreeIntent` below for who wins.
      const sweptPendings = get().pendingActions;
      const sweptWorktreeIntents = [...sweep.sweptActionIds].map(
        (sweptId) => sweptPendings[sweptId],
      );
      let restoredWorktreeIntentForSnapshot: StagedWorktreeIntentSource | null =
        null;
      let returnedDraftSends: readonly ReturnedDraftSend[] = [];
      // A cancel whose ack died with the old connection: the sweep above has
      // just declared it unanswerable, so this snapshot's queue decides it
      // instead. Computed (and its memo retracted) here rather than in the
      // updater, for the same reason the rejection arm reads its evidence
      // early - `forgetRefusedContentBlobAcks` is a side effect and the
      // updater must stay pure.
      const cancelSettlement = settleCancelRestorations(
        get().pendingCancelRestorations,
        sweep.sweptActionIds,
        frame.snapshot.queue,
      );
      for (const honoured of cancelSettlement.honoured) {
        forgetRefusedContentBlobAcks(options.hostId, honoured.restore.content);
      }
      // The queue-edit records whose acks died with that connection, accounted
      // for BEFORE the sweep's ids are dropped, together with any an earlier
      // reconnect left unconfirmed. Only what this snapshot SHOWS settles one:
      // the edited text on the row or on the message the row became says it
      // landed, and an edit nothing confirms hands its text back while its
      // record keeps watching, rather than vanishing with its action.
      //
      const queueEditSettlement = accountForQueueEdits({
        mainOwnsDraft: desktopLandingSends(),
        records: get().queueEditRecords,
        sweptActionIds: sweep.sweptActionIds,
        evidence: queueEditEvidence({
          queue: frame.snapshot.queue,
          messages: frame.snapshot.chat.messages,
        }),
      });
      forgetReturnedQueueEditBlobAcks(
        options.hostId,
        queueEditSettlement.settlements,
      );
      // Filled by the updater, sent after it: the frames go out only once the
      // records are re-stamped, so a re-entrant snapshot cannot send them twice.
      let retransmitRestoreActions: ReadonlyArray<AcceptedChatAction> = [];
      // The delivery view this snapshot seats. Both reconcile passes read the
      // message it names - that message is the view's to restore - and a
      // withdrawal drops every local copy in the same update.
      const snapshotDelivery = latestMessageDelivery(
        get().messageDelivery,
        frame.snapshot.messageDelivery,
      );
      const deliveryViewMessageId = deliveryMessageIdOf(snapshotDelivery);
      noteMessageDelivery(snapshotDelivery);
      // An auxiliary update may have overtaken the accepted transcript
      // while its tail loaded. Only that transcript establishes a baseline.
      const transcriptBaselineEpoch =
        proof?.connectionEpoch ?? get().transcriptBaselineEpoch;
      set((state) => {
        const previousTurnId = snapshotPreviousTurnId(
          state.activeTurn,
          state.liveAssistantMessage,
          frame.snapshot.activeTurn,
        );
        const messages = messagesForTurnStateChange(
          frame.snapshot.chat.messages,
          {
            previousTurnId,
            nextTurnId: frame.snapshot.activeTurn?.turnId ?? null,
          },
        );
        // A changed persisted tuple is an authoritative host-side update
        // (for example `agent.configure`) and must replace the live picker.
        // An unchanged tuple is ordinary stream traffic, so keep any local
        // composer edits that have not been committed by a send yet.
        const authoritativeSettingsChanged =
          state.chat === null ||
          !nullableChatRunSettingsEqual(
            state.chat.settings,
            frame.snapshot.chat.settings,
          );
        // What a RESEND would run under after this snapshot lands. The
        // drift statement compares against this, not the persisted tuple:
        // a local pick the user just made is what the composer will send.
        const nextComposerSettings = authoritativeSettingsChanged
          ? frame.snapshot.chat.settings
          : state.currentComposerSettings;
        const now = Date.now();
        // This snapshot is the authority for everything a lost connection
        // left in limbo: pendings dispatched on an earlier connection will
        // never see their ack, so drop them (via `sweep`, computed above so
        // swept edits restore their staged worktree intent). Controls
        // re-enable; the user can re-issue against the state the snapshot
        // shows. Message sends stay - `reconcileSnapshotChange` settles those
        // by messageId with composer restoration, and only for sends from
        // an earlier epoch: this same connection's in-flight sends keep
        // waiting for their ack (a steady-state refresh snapshot is not
        // evidence they were lost).
        const pending = reconcileSnapshotChange({
          pendingActions: sweep.pendingActions,
          pendingUserMessages: state.pendingUserMessages,
          messages,
          queue: frame.snapshot.queue,
          failedSendRestoration: state.failedSendRestoration,
          connectionEpoch,
          currentSettings: nextComposerSettings,
          currentAccountContext:
            useAccountContextStore.getState().accountContext,
          worktreePartition,
          acceptedActions: state.acceptedActions,
          deliveryViewMessageId,
          tailMessageIds,
          nowMs: now,
        });
        // `reconcileSnapshotChange` only settles sends still awaiting their
        // ack. A send whose accepted ack landed before the connection died
        // has already left `pendingActions`, so its optimistic user message
        // needs its own settled pass: when this authoritative snapshot
        // reports no turn in progress, an entry with no remaining path to
        // materialization will never be cleared by a later frame - drop it
        // (restoring its content if the transcript never recorded it).
        const settled = reconcileTurnSettled(
          turnSettledFromStatus(
            frame.snapshot.turnInProgress,
            frame.snapshot.runStatus,
          ),
          {
            pendingActions: pending.pendingActions,
            recoveringActionIds: new Set(Object.keys(get().hashOnlyRecoveries)),
            pendingUserMessages: pending.pendingUserMessages,
            messages,
            queue: frame.snapshot.queue,
            failedSendRestoration: pending.failedSendRestoration,
            currentSettings: nextComposerSettings,
            currentAccountContext:
              useAccountContextStore.getState().accountContext,
            worktreePartition,
            acceptedActions: state.acceptedActions,
            deliveryViewMessageId,
          },
        );
        restoredWorktreeIntentForSnapshot =
          settled.restoredWorktreeIntent ?? pending.restoredWorktreeIntent;
        returnedDraftSends = [
          ...(pending.returnedDraftSends ?? []),
          ...(settled.returnedDraftSends ?? []),
        ];
        // The honoured cancels join the SAME single-slot contest the two
        // reconcile passes above just ran, folded after them so a send whose
        // restoration has been waiting since before the reconnect keeps the
        // slot. Whoever loses keeps its document, exactly as the two passes
        // above do: the notice is the rendering, the prompt is the copy.
        //
        // The fold can produce SEVERAL losers - one reconnect can settle many
        // stranded cancels and only the first can have the slot - which is
        // precisely why they are accumulated rather than carried singly.
        //
        // The document is built HERE, beside the notice, rather than by mapping
        // the accumulated sends at the state patch below. Both orders record the
        // same prompts, but only this one puts the construction in the same
        // block as the notice it belongs to - which is exactly what
        // `last-copy-notice-producer-scan` reads, and what it could not see
        // when the two halves sat in different scopes. It also makes this arm
        // the same TYPE as the two it is spread beside, instead of the only one
        // needing a `.map` at the seam.
        const cancelRestorationsForSnapshot = cancelSettlement.honoured.reduce<{
          slot: FailedSendRestorationState | null;
          readonly notices: ChatErrorNotice[];
          readonly appendedLastCopyPrompts: UnrecoverableSendPrompt[];
        }>(
          (carried, honoured) => {
            const awarded = awardHandBackSlot(
              carried.slot,
              honoured.clientActionId,
              { restore: honoured.restore, worktreeIntent: null },
              CANCELLED_AFTER_SETUP_FAILED_COPY,
            );
            if (awarded.notice !== null) carried.notices.push(awarded.notice);
            if (awarded.lastCopy !== null) {
              carried.appendedLastCopyPrompts.push(
                unrecoverableSendPrompt(awarded.lastCopy),
              );
            }
            return {
              slot: awarded.failedSendRestoration,
              notices: carried.notices,
              appendedLastCopyPrompts: carried.appendedLastCopyPrompts,
            };
          },
          {
            slot: settled.failedSendRestoration,
            notices: [],
            appendedLastCopyPrompts: [],
          },
        );
        // The returned edits join that same contest last, behind the sends and
        // the cancels that were already waiting on this reconnect.
        const handBacksForSnapshot = foldQueueEditSettlementsForSnapshot(
          cancelRestorationsForSnapshot,
          queueEditSettlement,
          lineBreakNotices,
        );
        const pendingActions = withoutSupersededInterviewDeliveryRetryActions(
          pending.pendingActions,
          messages,
          state.liveAssistantMessage,
          null,
        );
        // Restore attempts, in three steps. (1) Evidence: on the legacy line
        // the snapshot's events carry the durable `checkpoint.restored`
        // outcome for a completion frame that was lost, and it retires the
        // record and completes the spinner from the recorded result; the
        // windowed line's tail is hydrated rows and never carries it, which
        // is what step 3 is for. (2) The spinner, AFTER the evidence so a
        // completion the evidence proved is kept for the toast consumers: an
        // in-flight slot still stamped on an older connection is swept - its
        // frames died with that connection. (3) Retransmit: every surviving
        // record dispatched on an older connection is re-sent after this
        // pass (`retransmitRestoreActions`) so the host re-answers it from
        // its journal, and re-stamped here so a record is retried once per
        // reconnect, not once per snapshot.
        // The completion ledger is scoped to a connection: an entry from an
        // older one waited for a frame that died with it, so it goes before
        // this snapshot's evidence can add entries for the current one.
        const settledRestores = settleRestoreAttemptsByEvidence(
          {
            acceptedActions: state.acceptedActions,
            restore: state.restore,
            settledRestoreCompletions: withoutSettledRestoreCompletionsBefore(
              state.settledRestoreCompletions,
              connectionEpoch,
            ),
          },
          restoreOutcomesFrom(frame.snapshot.chat.events),
          connectionEpoch,
        );
        const restoreSettlement = {
          acceptedActions: settledRestores.acceptedActions,
          restore: sweepStaleRestoreSlot(
            settledRestores.restore,
            connectionEpoch,
          ),
          settledRestoreCompletions: settledRestores.settledRestoreCompletions,
        };
        const restoreRetransmits = retransmittableRestoreActions(
          restoreSettlement.acceptedActions,
          connectionEpoch,
        );
        retransmitRestoreActions = restoreRetransmits;
        // The resolved-cancellation retirement runs on BOTH doors now. It used
        // to be on `queueChanged` only, so a `queueCancel` accepted just before
        // a reconnect kept its record through every later snapshot: the cap and
        // the retention window skip it (it is lifecycle-locked), and the one
        // pass that retires it was never reached from here. Same authoritative
        // queue, same rule, so the record expires whichever door delivers the
        // truth.
        const acceptedActions = withoutSettledAcceptedQueueStatusActions(
          withoutResolvedAcceptedQueueCancellations(
            withoutSupersededInterviewDeliveryRetryActions(
              pruneAcceptedActions(
                {
                  ...withoutSettledAcceptedActions(
                    // Restore attempts settled by the snapshot's evidence,
                    // and the survivors re-stamped for retransmission - see
                    // `restoreSettlement` above.
                    withRetransmittedRestoreActions(
                      restoreSettlement.acceptedActions,
                      restoreRetransmits,
                      connectionEpoch,
                    ),
                    // BOTH passes retire records: the snapshot pass for sends
                    // it settled itself, the settled pass for rows it
                    // recovered.
                    new Set([
                      ...pending.settledAcceptedActionIds,
                      ...settled.settledAcceptedActionIds,
                    ]),
                  ),
                  // Confirmation stamps first, then this pass's own additions -
                  // an id cannot be in both, but ordering the merge makes that
                  // independent of whether it ever could be.
                  ...pending.confirmedAcceptedActions,
                  ...pending.acceptedActions,
                },
                now,
              ),
              messages,
              state.liveAssistantMessage,
              connectionEpoch,
            ),
            frame.snapshot.queue,
          ),
          frame.snapshot.queue,
        );
        const queue = mergeQueueWithOptimisticQueuedItems(
          frame.snapshot.queue,
          queueWithoutSettledAcceptedSends(
            state.queue,
            pending.settledAcceptedActionIds,
          ),
          new Set([
            ...Object.keys(pending.pendingActions),
            ...Object.keys(state.hashOnlyRecoveries),
          ]),
        );
        const openingCopies = withoutWithdrawnOpeningCopies(
          {
            pendingActions,
            acceptedActions,
            pendingUserMessages: settled.pendingUserMessages,
            queue,
            hashOnlyRecoveries: state.hashOnlyRecoveries,
            failedSendRestoration: handBacksForSnapshot.slot,
          },
          snapshotDelivery,
        );
        return {
          // Destructured rather than spread-and-overwritten: the point is
          // that neither array is RETAINED, and `{...chat, messages: []}`
          // would still hold `events` (and any transcript-bearing field a
          // later minor adds). See `ChatSessionRecord`.
          chat: chatRecordWithoutTranscript(frame.snapshot.chat),
          currentComposerSettings: nextComposerSettings,
          access: frame.snapshot.access,
          messages,
          events: frame.snapshot.chat.events,
          queue,
          sendWouldQueue: frame.snapshot.sendWouldQueue,
          sendHostFrameRevision: (state.sendHostFrameRevision ?? 0) + 1,
          lastSendSnapshotRevision: (state.sendHostFrameRevision ?? 0) + 1,
          runStatus: frame.snapshot.runStatus,
          retirementHold: frame.snapshot.retirementHold ?? null,
          activeTurn: frame.snapshot.activeTurn,
          turnInProgress: frame.snapshot.turnInProgress,
          turnLifecycleRevision: nextTurnLifecycleRevision(state, {
            activeTurn: frame.snapshot.activeTurn,
            turnInProgress: frame.snapshot.turnInProgress,
            runStatus: frame.snapshot.runStatus,
          }),
          pendingApprovals: frame.snapshot.pendingApprovals,
          pendingFileEditApprovals: frame.snapshot.pendingFileEditApprovals,
          pendingInterviews: frame.snapshot.pendingInterviews,
          accumulatedFileChanges: frame.snapshot.accumulatedFileChanges,
          backgroundItems: frame.snapshot.backgroundItems,
          // Straight across, deliberately WITHOUT the `??` fallback the
          // neighbours take: for these two `undefined` is a value ("no
          // traversal", "no offer") rather than an omission, and it is the one
          // that clears the card. See `ChatSessionState.pendingFallback`.
          messageDelivery: snapshotDelivery,
          pendingFallback: frame.snapshot.pendingFallback,
          pendingReturn: frame.snapshot.pendingReturn,
          lastFailedAttempt: frame.snapshot.lastFailedAttempt,
          lastFallbackOutcome: frame.snapshot.lastFallbackOutcome,
          // Absent unless the caller's `extra` seats it: the full snapshot
          // this fold reads carries no hold, and only a windowed snapshot on
          // `1.38` does. So every other replacement - a legacy snapshot, or a
          // downgrade onto the legacy line - clears a hold an earlier host
          // reported, which the current one never said.
          opencodeLineHeld: undefined,
          // Paired with the snapshot's OWN active turn, so a reconnect
          // mid-thought seats the number under the turn it measured.
          thinkingTokens: thinkingTokensFromSnapshot(
            frame.snapshot.activeTurn,
            frame.snapshot.thinkingTokensEstimate,
          ),
          // NOT unconditionally cleared, and that was the blocker: a snapshot
          // is not a detach. See `reconcileFallbackChoiceLeaseWithFrame` for
          // the two facts that do end a lease.
          fallbackChoiceLease: reconcileFallbackChoiceLeaseWithFrame(
            state.fallbackChoiceLease,
            frame.snapshot.pendingFallback,
            connectionEpoch,
          ),
          managedCommands: frame.snapshot.managedCommands,
          heldUpdates: frame.snapshot.heldUpdates,
          portForwards: frame.snapshot.portForwards,
          // Drop per-item stops whose task has left the running-only list
          // (its terminal landed) and clear the stop-all flag once nothing
          // is left running, so settled rows never stay disabled. A stop
          // whose FRAME died with a dropped connection never terminates its
          // task, so also drop entries whose generic pending was just swept
          // (same clientActionId) - an ack-ACCEPTED stop has no generic
          // pending left and correctly stays disabled until its terminal.
          pendingBackgroundStops: reconcileBackgroundStops(
            withoutBackgroundStopsForActions(
              state.pendingBackgroundStops,
              sweep.sweptActionIds,
            ),
            frame.snapshot.backgroundItems,
          ),
          pendingBackgroundStopAll:
            state.pendingBackgroundStopAll !== null &&
            sweep.sweptActionIds.has(
              state.pendingBackgroundStopAll.clientActionId,
            )
              ? null
              : reconcileBackgroundStopAll(
                  state.pendingBackgroundStopAll,
                  frame.snapshot.backgroundItems,
                ),
          // A session stop whose in-flight frame died with the connection
          // (either phase) was just swept - drop it so Stop all re-enables.
          // One whose frame was already accepted survives; the dispatch
          // call after this set advances or clears it against the
          // snapshot's turn and item state.
          pendingBackgroundSessionStop:
            state.pendingBackgroundSessionStop !== null &&
            sweep.sweptActionIds.has(
              state.pendingBackgroundSessionStop.clientActionId,
            )
              ? null
              : state.pendingBackgroundSessionStop,
          pendingActions,
          acceptedActions,
          pendingUserMessages: settled.pendingUserMessages,
          // Every swept cancel is settled here whichever way it went, so none
          // can outlive the connection that stranded it.
          pendingCancelRestorations: withoutCancelRestorations(
            state.pendingCancelRestorations,
            cancelSettlement.settledActionIds,
          ),
          failedSendRestoration: handBacksForSnapshot.slot,
          queueEditRecords: queueEditSettlement.records,
          // Whatever this snapshot settled is no longer unconfirmed.
          unconfirmedSendActionIds: unconfirmedSendActionIdsOf({
            unconfirmedSendActionIds: state.unconfirmedSendActionIds,
            pendingActions,
          }),
          // Statements both reconcile passes owe the user: a send whose
          // restoration lost the single-slot race on reconnect, and a
          // stranded send the settled pass dropped without the slot.
          // Appended through the same ring/cap as the rejection path's
          // notice - the honoured cancels' displaced statements included,
          // since they lose the same single slot to the same winner.
          errorNotices: appendErrorNoticeDelta(
            state.errorNotices,
            [
              ...pending.appendedErrorNotices,
              ...settled.appendedErrorNotices,
              ...handBacksForSnapshot.notices,
            ],
            state.deliveredNoticeActionIds,
          ),
          // The documents behind those notices, from the same three passes -
          // the honoured cancels included, since a prompt that loses the slot
          // needs its copy kept for the same reason theirs do.
          lastCopyPrompts: withLastCopyPrompts(state.lastCopyPrompts, [
            ...pending.appendedLastCopyPrompts,
            ...settled.appendedLastCopyPrompts,
            ...handBacksForSnapshot.appendedLastCopyPrompts,
          ]),
          restore: restoreSettlement.restore,
          settledRestoreCompletions:
            restoreSettlement.settledRestoreCompletions,
          snapshotLoaded: true,
          // The load this session was waiting on has arrived, so whatever it
          // took to get here is no longer evidence of anything - the next
          // stalled load has to accumulate its own. Cleared HERE rather than
          // on the `open` status because a connection that opens and then
          // never delivers is precisely the failure the gate exists for.
          preSnapshotRetries: null,
          transcriptBaselineEpoch,
          // A transcript snapshot decodes the workspace again. Keep equal
          // inputs stable for the composer's folder controls and fork action.
          worktreeBinding: replaceEqualDeep(
            state.worktreeBinding,
            frame.snapshot.worktreeBinding,
          ),
          missingWorktreePaths: replaceEqualDeep(
            state.missingWorktreePaths,
            frame.snapshot.missingWorktreePaths,
          ),
          liveAssistantMessage: liveAssistantForTurnStateFrame({
            current: state.liveAssistantMessage,
            previousTurnId,
            previousTurnStatus: activeTurnStatusOf(state.activeTurn),
            activeTurn: frame.snapshot.activeTurn,
            messages,
          }),
          // Snapshot is authoritative - the assistant message's
          // persisted `usage` field now carries any final state. Clear
          // the transient liveTurnUsage so a stale value from a
          // disconnected/abandoned turn can't survive a reconnect or
          // route swap. The chip falls back to messages[last].usage
          // (which the new snapshot just refreshed) until the next
          // live `usage.updated` arrives.
          liveTurnUsage: null,
          // Over the slices above: a withdrawn opening takes every local copy
          // of itself with it in this same update (see
          // `withoutWithdrawnOpeningCopies`).
          ...openingCopies,
          // Last, on purpose: the caller's atomically-co-published state (see
          // the function doc) wins over anything the fold computed.
          ...extra,
        };
      });
      acceptOwnerStoreProof(proof);
      if (opening) restorePendingDraftTakes();
      reviewResumedDraftTakes();
      returnReconciledDraftSends(returnedDraftSends);
      returnReconciledQueueEdits(queueEditSettlement.settlements);
      // The retransmit itself, after the records are re-stamped. The same
      // frame the action first went out as - same client action id, so the
      // host's journal recognises the command - through the client's raw send
      // rather than `sendAction`: this is not a new pending action, and the
      // accepted ack it earns is a no-op on a record that already exists.
      // The client is non-null here: a snapshot only arrives through it.
      if (retransmitRestoreActions.length > 0 && streamClient !== null) {
        for (const action of retransmitRestoreActions) {
          if (action.checkpointId === null || action.revertArtifacts === null) {
            continue;
          }
          streamClient.sendAction({
            kind: "restoreCheckpoint",
            hasBinaryPayload: false,
            epicId: options.epicId,
            chatId: options.chatId,
            clientActionId: action.clientActionId,
            checkpointId: action.checkpointId,
            revertArtifacts: action.revertArtifacts,
          });
        }
      }
      // A prompt handed back to the composer takes its staged worktree with
      // it, or the resubmit silently runs against the chat's previous
      // binding.
      //
      // PRECEDENCE, because the slot holds one pick and a reconnect can kill
      // several actions that each want theirs back. The prompt in the
      // composer wins: a prompt and the worktree it was written for have to
      // travel together, and staging an unrelated action's binding beside it
      // is worse than staging none - the resend looks right and runs
      // somewhere else. A swept edit only gets its binding back when no
      // prompt is being handed back, which is the case the sweep's own
      // reasoning was written for (an edit dropped before its ack never runs
      // the rejection path, so nothing else would restore it).
      const handedBackForSnapshot = restoreOneWorktreeIntent(
        restoredWorktreeIntentForSnapshot,
        sweptWorktreeIntents,
        {
          surface: "owner",
          hostId: options.hostId,
          epicId: options.epicId,
          ownerKind: "chat",
          ownerId: options.chatId,
        },
        // Read AFTER the reconcile `set`, so this is who holds the slot now -
        // this pass's own restored prompt, or an earlier pass's still waiting
        // to be consumed.
        get().failedSendRestoration,
      );
      recordStagedRevisionFor(
        restoredWorktreeIntentForSnapshot,
        handedBackForSnapshot,
      );
      // A deferred session stop that survived the sweep (its turn stop was
      // accepted before the connection dropped) may never see another
      // turn-state frame - the turn could have settled while offline - so
      // advance it against the snapshot state directly.
      maybeDispatchPendingBackgroundSessionStop(set, get);
      // The same for a restored opening's acknowledgement: this snapshot is
      // what says the session can act again, and whether the view still
      // wants one.
      flushUnacknowledgedDeliveryRestore(set, get);
      // One whose transcript was refused is older than what is held here.
      if (accepted) pruneClosedQuestionDrafts(frame);
    };

    let provenOwnerUserId: string | null = null;
    function acceptOwnerStoreProof(proof: SnapshotProof | null): void {
      if (
        !namedOwner ||
        proof?.connectionEpoch !== connectionEpoch ||
        get().connectionStatus !== "open"
      ) {
        return;
      }
      const { chat, access } = proof;
      if (
        chat.id !== options.chatId ||
        chat.hostId !== servingHostId ||
        chat.userId !== access.ownerUserId
      ) {
        return;
      }
      const expectedOwnerUserId =
        provenOwnerUserId ?? (access.role === "owner" ? options.userId : null);
      if (
        expectedOwnerUserId !== null &&
        access.ownerUserId !== expectedOwnerUserId
      ) {
        return;
      }
      provenOwnerUserId = access.ownerUserId;
      const fatalClose = ownerRefusalAtRead;
      ownerRefusalAtRead = undefined;
      if (fatalClose !== undefined) {
        clearHostOlderThanDataRefusal({ ...refusalAddress, fatalClose });
      }
    }

    // ─── The windowed line (`chat.subscribe@1.8`) ───────────────────────────

    /**
     * A windowed snapshot whose TAIL had no bodies, held until it does.
     *
     * The wait-for-tail rule lives here. The fold above answers "did the
     * transcript record this message?" by looking in the records it was
     * handed, and on this line absence means "not hydrated" rather than "never
     * landed" - so running it against an empty window restores an already-sent
     * message into the composer and the user sends it twice.
     *
     * A pending send is recent by construction, so if it landed it is at the
     * tail. That makes the tail's presence exactly the condition under which
     * the fold's question is answerable, and holding the WHOLE snapshot until
     * then is the simple correct move: the alternative - applying aux state now
     * and reconciling later - splits one authoritative frame into two
     * half-applications for a case that only arises when a chat's last row is
     * over the host's 256 KB tail budget. Rare enough to pay a round trip for;
     * not rare enough to get wrong.
     */
    let deferredWindowedSnapshot: ChatWindowedSnapshotFrame | null = null;
    let deferredWindowedSnapshotProof: SnapshotProof | null = null;
    /** False for a straggler, which only borrows the proof held before it. */
    let deferredWindowedSnapshotAccepted = false;

    /**
     * The held snapshot's AUX state, advanced by every frame that arrives while
     * it waits.
     *
     * A deferred snapshot is authoritative about the transcript it was sent
     * with, and about nothing that happened afterwards - but the frames that
     * carry "afterwards" are applied immediately, because only the transcript
     * half of the fold is what the tail gates. A range answer can ride the BULK
     * lane and land well after a `queueChanged`, a `turnStateChanged` or an
     * `approvalRequested`, so replaying the frame's own aux at that point
     * reinstates values those frames had already replaced - and it does so
     * PERMANENTLY, because nothing re-sends them. An approval can vanish from
     * the panel while the agent stays blocked waiting for it.
     *
     * So the snapshot's aux is kept live rather than frozen: this starts as the
     * frame's own copy and each later frame applies the SAME update to it that
     * it applies to the store. Two baselines, one rule per site - never two
     * copies of the rule. The result is the union the frames would have
     * produced had they arrived in order, which neither "frame wins" nor "store
     * wins" can express: the snapshot may add an approval the store has never
     * seen while a later frame adds another the snapshot predates.
     *
     * `null` whenever nothing is deferred, which is the ordinary state - every
     * advance below is then a no-op.
     */
    let deferredWindowedSnapshotAux: DeferredWindowedSnapshotAux | null = null;

    const advanceDeferredSnapshotAux = (
      update: (
        aux: DeferredWindowedSnapshotAux,
      ) => Partial<DeferredWindowedSnapshotAux>,
    ): void => {
      if (deferredWindowedSnapshotAux === null) return;
      deferredWindowedSnapshotAux = {
        ...deferredWindowedSnapshotAux,
        ...update(deferredWindowedSnapshotAux),
      };
    };

    const forgetDeferredWindowedSnapshot = (): void => {
      deferredWindowedSnapshot = null;
      deferredWindowedSnapshotProof = null;
      deferredWindowedSnapshotAccepted = false;
      deferredWindowedSnapshotAux = null;
    };

    let historyConnectionEpoch = -1;

    const nextSnapshotHistory = (snapshot: {
      readonly history?: ChatRevisionedHistoryFact;
    }): {
      readonly history: ChatRevisionedHistoryFact | null;
      readonly retryingHistoryFromRevision: number | null;
    } => {
      const incoming = snapshot.history ?? null;
      if (historyConnectionEpoch !== connectionEpoch) {
        historyConnectionEpoch = connectionEpoch;
        return { history: incoming, retryingHistoryFromRevision: null };
      }
      const current = get().history;
      const retrying = get().retryingHistoryFromRevision;
      if (
        current !== null &&
        incoming !== null &&
        incoming.revision < current.revision
      ) {
        return { history: current, retryingHistoryFromRevision: retrying };
      }
      return {
        history: incoming,
        retryingHistoryFromRevision:
          incoming === null ||
          (retrying !== null && incoming.revision > retrying)
            ? null
            : retrying,
      };
    };

    /**
     * Whether this session negotiated the windowed line.
     *
     * Set by the first windowed snapshot rather than read from the transport,
     * because it is the SHAPE of what arrived that the appliers below have to
     * branch on, and that shape is what the frame proves. The negotiated minor
     * is fixed for a CONNECTION, not for this closure: `retry()` builds a new
     * stream client inside the same store, and the new connection negotiates
     * its own minor - a host rolled back below `1.8` between the two answers
     * with a LEGACY snapshot. `onSnapshot` therefore resets this flag and
     * drops the windowed state outright, because a skeleton and spans built
     * under the old line describe a coordinate space no current peer serves,
     * and merging a whole legacy transcript against them would omit and
     * duplicate rows.
     */
    let windowedLine = false;

    /**
     * The witnessed image-resolution write stream - the directional evidence
     * the settled arm's image tiebreak compares (see
     * {@link ImageWitnessStore}). Lives and dies with the WINDOW, never the
     * connection: replaced on a windowed-to-legacy downgrade, where its
     * ordinals' whole coordinate space becomes unaddressable, and otherwise
     * carried across reconnects exactly as the window's spans are.
     */
    let imageWitnesses = createImageWitnessStore();
    imageWitnesses.setRetainedSizeListener(settleImageWitnessSize);

    /**
     * The ordinal range the transcript viewport is showing, as last reported
     * by {@link ChatSessionState.reportVisibleTranscriptRange}. Fed into every
     * hydration plan so scrolling into unhydrated history fetches what the
     * reader is looking at. Survives a reconnect (it describes the viewport,
     * not the connection), and the timeline re-reports on its next
     * viewability pass anyway.
     */
    let visibleTranscriptRange: OrdinalRange | null = null;
    let suppressViewportReadAhead = false;
    let olderReadRows = 0;

    /**
     * The summary re-stream this client is currently assembling.
     *
     * `-1` rather than 0 so the FIRST generation the host sends (1) is already
     * a change - a client starting at 0 would match generation 0 and accept a
     * mid-stream chunk before ever seeing an index-0 one.
     *
     * Compared for INEQUALITY, never for ordering. The counter is the host's
     * PER-SUBSCRIBER one, so a reconnect mints a fresh subscriber that starts
     * over at 1 - lower than whatever this client accumulated on the previous
     * connection. What matters is only "is this the stream I am assembling",
     * and a `>` test here would reject every chunk after a reconnect and leave
     * the panel permanently empty.
     *
     * Which is also why inequality ALONE is not enough, and this is reset at
     * the rebuild boundary in `onWindowedSnapshot`. Restarting at 1 does not
     * merely produce a lower number - it produces a COLLIDING one whenever the
     * held value is also 1, and one rebuild per subscriber is the modal case.
     * A colliding generation reads as "the stream I am assembling", so a chunk
     * from the new stream whose index-0 predecessor was dropped splices into
     * the RETAINED previous-generation array instead of asking for a re-stream.
     * The reset makes the new stream's first chunk a change again.
     *
     * Reset at `indexRevision === null` specifically - the documented "the host
     * holds no index for this subscriber and is rebuilding one" signal, which
     * is the same condition under which the host emits these chunks at all. An
     * aux-only snapshot must NOT reset it: no chunks accompany one, so the next
     * chunk of the stream still in flight would read as foreign and buy a
     * re-stream, over and over for as long as aux traffic keeps arriving.
     */
    let accumulatedSummaryGeneration = -1;
    /**
     * The replacement summary generation being assembled, unpublished.
     *
     * `null` when no chunk of the current generation has arrived yet. Kept
     * out of the store so the panel renders the previous COMPLETE set while
     * a replacement streams in - publishing partial assemblies is the
     * "2 files changed" flash mid-restream.
     *
     * Its EXISTENCE is public even though its contents are not, as
     * `accumulatedSummaryAssemblyStarted` - the two move together at every one
     * of the three sites that assign this. Keeping the fact of an in-flight
     * generation private made the trust gate outside this store unable to see
     * it, and `accumulatedSummarySetComplete` then read an assembling
     * generation whose count had been rewound to zero as a finished one.
     */
    let assemblingSummaries:
      | readonly ChatAccumulatedFileChangeSummary[]
      | null = null;
    const accountSummaryAssembly = (
      assembly: readonly ChatAccumulatedFileChangeSummary[] | null,
    ): void => {
      if (
        disposed ||
        !ownedStateAccount.updateSummaryAssembly(
          assembly,
          get().accumulatedFileChangeSummaries,
        )
      ) {
        return;
      }
      const size = ownedStateAccount.size();
      memory.chatWindows.recordOwnedStateSize(
        holderId,
        size.rawBytes,
        size.estimatedHeapBytes,
      );
      settleOwnedStateBudget();
    };

    /**
     * The range request currently in flight, so a stream of identical
     * viewport reports does not re-send the same ask while the host is
     * answering it. Cleared when a range response arrives (whatever it held -
     * a partial answer changes the next plan anyway), cleared on a windowed
     * snapshot that RESET this client's connection or its coordinate space (a
     * reconnect's request died with its connection, and the transcript epoch
     * can survive one - without the clear, an identical re-plan would be
     * suppressed forever), and superseded by any differently-planned request.
     *
     * On a snapshot that did NEITHER - an aux-only rebroadcast - it is
     * deliberately kept. The request it names is still being answered, so
     * releasing the key would let the same range be asked again per aux frame;
     * see the clear site in `onWindowedSnapshot` for why that also destroys the
     * answer it was waiting for.
     *
     * Holds no staleness state of its own: that lives on the recovery
     * ledger's range entries, keyed by the id this names.
     */
    interface HydrationRequest {
      readonly requestId: string;
      readonly epoch: number;
      readonly range: OrdinalRange;
      readonly deadline: number;
      readonly speculative: boolean;
    }
    let inFlightHydrationRequest: HydrationRequest | null = null;
    // A required row can temporarily take over the wait for the final row.
    // Keep that request's original deadline, without a second timer.
    let pendingTail: HydrationRequest | null = null;
    interface PassiveFollowReadAttempt {
      readonly read: PassiveRangeRead;
      readonly request: HydrationRequest;
      readonly attempts: number;
      status: "awaiting" | "retryable" | "settled";
      interviewProgress: RecoveryRangeEntry["interviewProgress"] | undefined;
    }
    interface PassiveFollowDemand {
      readonly proofId: symbol;
      // Hold the outcomes until the suffix proves. Two reads can evict
      // each other's coverage under the shared budget.
      readonly reads: Map<number, PassiveFollowReadAttempt>;
      pending: {
        readonly kind: "proof" | "retry";
        readonly fromOrdinal: number;
      } | null;
    }
    interface PlannedPassiveRead {
      readonly demand: PassiveFollowDemand;
      readonly read: PassiveRangeRead;
      readonly range: OrdinalRange;
      readonly previous: PassiveFollowReadAttempt | undefined;
      readonly interviewProgress:
        | RecoveryRangeEntry["interviewProgress"]
        | undefined;
    }
    const passiveFollowDemands = new Map<string, PassiveFollowDemand>();
    const hasPendingPassiveFollowDemand = (): boolean =>
      [...passiveFollowDemands.values()].some(
        ({ pending }) => pending !== null,
      );
    const passiveRetryTimers = new Map<string, number>();

    const clearPassiveRetry = (requestId: string): void => {
      const timer = passiveRetryTimers.get(requestId);
      if (timer === undefined) return;
      window.clearTimeout(timer);
      passiveRetryTimers.delete(requestId);
    };

    /**
     * How many writes to the streaming turn this client has seen, from any
     * source: block deltas it applied, block deltas it had nowhere to put, and
     * accepted index echoes reporting a write the host made.
     *
     * Monotonic, never decremented, and deliberately NOT a count of outstanding
     * work. Its whole purpose is to date a `range` answer against the writes it
     * MAY be missing. A request records the value it was sent under
     * ({@link hydrationRequestMarks}); the host slices its answer at some point
     * after that, which may be before or after any given write. So the mark
     * answers one question, in one direction only, and that is the whole of what
     * is needed here:
     *
     *   sentUnderMark.write === activeTurnWriteMark  =>  no write was observed
     *   between this request going out and its answer arriving, so what it
     *   carries plus what the client has applied since is the whole of the turn.
     *
     * The converse does NOT hold: a write observed in that interval may still be
     * in the answer, because the host may have sliced after it. Nothing here
     * claims otherwise - an observed write means coverage is not ESTABLISHED,
     * which is why the response is to ask again rather than to discard anything.
     * The clock also sees only what reaches this client's callbacks, never every
     * write the host made.
     *
     * Counting EVERY write, rather than only the ones the client dropped, is
     * what makes that implication hold. An earlier version
     * compared the held copy's
     * `blocksVersion` before and after the fold to spot a write that overtook a
     * catch-up. That reading is a per-SEAT baseline, so one answer installing a
     * body reset it and the next answer read "unchanged" and discharged the
     * obligation while the write was still missing; and `blocksVersion` is
     * optional on the wire, so where the host omits it every reading
     * normalised to the same number and no overtaking write was ever visible.
     * A mark carried by each REQUEST has neither problem: it is per-answer
     * provenance rather than shared state, and it does not depend on a field
     * the schema lets the host leave out.
     */
    let bodyWriteMark = 0;
    let activeTurnWriteMark = 0;
    let mintedRangeSeq = 0;

    /**
     * The write mark and original wait for each outstanding range request.
     * The saved row and the viewport can take turns driving the same planner.
     * Changing which one owns the timer doesn't cancel the other read.
     *
     * Retired when its answer arrives, whatever became of it, so this tracks
     * the ledger's open ranges rather than accumulating. The bulk clears sit
     * beside the ledger's own (`authorityBoundary`, `dropAll`), because a
     * request those abandon is one no answer will ever retire.
     */
    interface HydrationRequestMark {
      readonly seq: number;
      readonly sentAt: number;
      readonly connectionEpoch: number;
      readonly viewportRead: boolean;
      readonly write: number;
      readonly body: number;
      readonly completeIndex: boolean;
      readonly chargedTurnRounds: ReadonlyMap<string, number> | null;
      writtenTurns: Set<string> | null;
      partialRewrites: Set<number> | null;
      /** Rows rewritten since that joined the running turn. */
      joinedRewrites: Set<number> | null;
      wait: HydrationRequest | null;
    }
    const hydrationRequestMarks = new Map<string, HydrationRequestMark>();

    // The answer can still come, and the index can judge it. What tracked its
    // rows is gone.
    const retireRangeRead = (
      requestId: string,
      reason: RetiredRangeRead["reason"],
      declaration: RangeDeclaration | null,
    ): void => {
      const mark = hydrationRequestMarks.get(requestId);
      if (mark?.connectionEpoch !== connectionEpoch) return;
      retiredReads.retire(requestId, {
        sentAt: mark.sentAt,
        reason,
        declaration,
      });
    };

    // Writes belong to the snapshot being assembled. Its active turn can
    // start or finish before the store publishes the first tail.
    const writingTurnId = (): string | null => {
      const state = deferredWindowedSnapshotAux ?? get();
      return state.activeTurn?.turnId ?? null;
    };
    const observedTurnWriteMarks = new Map<string, number>();
    interface ObservedInterviewSettlement extends RangeInterviewObservation {
      readonly awaitingBody: boolean;
      readonly mark: number;
    }
    const observedInterviewSettlements = new Map<
      string,
      Map<string, ObservedInterviewSettlement>
    >();
    let observedInterviewEpoch: number | null = null;

    const setObservedInterviewEpoch = (epoch: number | null): void => {
      if (observedInterviewEpoch === epoch) return;
      observedInterviewSettlements.clear();
      observedInterviewEpoch = epoch;
    };

    interface FencedInterviewProgress {
      readonly epoch: number;
      readonly rowId: string;
      readonly progress: RecoveryRangeEntry["interviewProgress"];
    }
    const fencedInterviewProgress = new Map<number, FencedInterviewProgress>();

    const noteActiveTurnWrite = (turnId: string): void => {
      activeTurnWriteMark = ++bodyWriteMark;
      if (hydrationRequestMarks.size > 0)
        observedTurnWriteMarks.set(turnId, activeTurnWriteMark);
    };

    const retireObservedTurnWrites = (): void => {
      if (
        observedTurnWriteMarks.size === 0 &&
        observedInterviewSettlements.size === 0
      )
        return;
      let oldest = bodyWriteMark;
      for (const mark of hydrationRequestMarks.values()) {
        oldest = Math.min(oldest, mark.body);
      }
      for (const [turnId, mark] of observedTurnWriteMarks) {
        if (mark <= oldest) observedTurnWriteMarks.delete(turnId);
      }
      for (const [messageId, settlements] of observedInterviewSettlements) {
        for (const [blockId, settlement] of settlements) {
          if (!settlement.awaitingBody && settlement.mark <= oldest)
            settlements.delete(blockId);
        }
        if (settlements.size === 0)
          observedInterviewSettlements.delete(messageId);
      }
    };

    const carryRemappedTurnWrite = (
      previousTurnId: string | null,
      nextTurnId: string | null,
    ): void => {
      if (
        previousTurnId === null ||
        nextTurnId === null ||
        previousTurnId === nextTurnId
      )
        return;
      const mark = observedTurnWriteMarks.get(previousTurnId);
      if (
        mark !== undefined &&
        mark > (observedTurnWriteMarks.get(nextTurnId) ?? 0)
      )
        observedTurnWriteMarks.set(nextTurnId, mark);
      if (bufferedDeltas.length > 0) {
        bufferedDeltas = bufferedDeltas.map((entry) =>
          entry.turnId === previousTurnId
            ? { ...entry, turnId: nextTurnId }
            : entry,
        );
      }
      const previousCold = unconfirmedColdTurns.get(previousTurnId);
      if (previousCold !== undefined) {
        deleteUnconfirmedColdWrite(unconfirmedColdTurns, previousTurnId);
        recordUnconfirmedColdWrite(
          unconfirmedColdTurns,
          nextTurnId,
          previousCold.writeMark,
        );
      }
    };

    /** The mark a request was sent under, retired from the map. */
    const takeHydrationRequestMark = (
      requestId: string,
    ): HydrationRequestMark | undefined => {
      const mark = hydrationRequestMarks.get(requestId);
      hydrationRequestMarks.delete(requestId);
      return mark;
    };

    /**
     * The streaming turn whose held body is UNSOUND, with the repair budget
     * spent on it so far.
     *
     * Unsound means the client's copy is not what the host would serve: either
     * nothing is held, or a write arrived with no body to apply it to and the
     * body seated afterwards is torn around the gap. It is set when such a write
     * is dropped and cleared only by an answer that provably closes the gap -
     * one whose request saw no write between going out and coming back.
     *
     * `rounds` counts catch-up requests actually SENT for this turn, charged at
     * the mint in {@link requestPlannedHydration} rather than at the demotion
     * that asks for one. The two differ: a demotion whose re-plan is suppressed
     * by an outstanding request for the same rows sends nothing, and charging it
     * let a queue of old answers spend the whole budget without a single
     * corrective request reaching the host.
     *
     * Kept for the turn once exhausted, which is why `rounds` lives here rather
     * than beside the obligation it bounds: forgetting the record at the cap let
     * a late answer that predated the write start the budget over, and the cap
     * has to be a per-turn total. Keyed by `turnId` for the opposite reason - a
     * NEXT turn must not inherit an exhausted budget and give up before asking
     * once.
     */
    let catchUpBudget: {
      readonly turnId: string;
      /** The held body is known to be short of the host. */
      readonly unsound: boolean;
      /** Catch-up requests sent for this turn. */
      readonly rounds: number;
    } | null = null;

    /**
     * The ordinals a demotion retired, waiting for the re-plan to turn them
     * back into a request.
     *
     * The ORDINALS and not a bare flag, because the next request the planner
     * mints need not be the repair: the reader can scroll away between the
     * demotion and the re-plan, and the requests that follow are then for
     * scrollback that owes nothing. Charging the budget for those spent it on
     * history and left the streaming row with no rounds when the reader came
     * back to it. A round is charged only by a request that covers the rows the
     * demotion opened.
     */
    let pendingCatchUp: {
      readonly turnId: string;
      readonly ordinals: readonly number[];
    } | null = null;

    const forgetCatchUpBudget = (): void => {
      catchUpBudget = null;
      pendingCatchUp = null;
    };

    /** The budget for `turnId`, fresh when the turn is new. */
    const budgetForTurn = (
      turnId: string,
    ): { readonly unsound: boolean; readonly rounds: number } =>
      catchUpBudget?.turnId === turnId
        ? catchUpBudget
        : { unsound: false, rounds: 0 };

    // A turn can start and finish inside a single read. Record the first
    // write per turn since the latest request, leaving subsequent deltas O(1).
    let markedWriter: string | null = null;
    const recordTurnWrite = (
      turnId: string | null,
      echoWhileUnheld: boolean,
      window: TranscriptWindow,
    ): TranscriptWindow => {
      if (turnId === null) return window;
      noteActiveTurnWrite(turnId);
      // A deferred snapshot buffers deltas until its tail arrives. Even a
      // held sibling cannot absorb this write yet. Use the same bounded
      // catch-up as an index echo that arrived with no local copy.
      const alreadyUnsound =
        catchUpBudget?.turnId === turnId && catchUpBudget.unsound;
      if (
        echoWhileUnheld ||
        (deferredWindowedSnapshot !== null &&
          (turnId !== markedWriter ||
            (!alreadyUnsound &&
              !holdsActiveTurnAssistantMessage(window, turnId))))
      ) {
        catchUpBudget = {
          turnId,
          unsound: true,
          rounds: budgetForTurn(turnId).rounds,
        };
      }
      if (turnId === markedWriter) return window;
      markedWriter = turnId;
      for (const mark of hydrationRequestMarks.values()) {
        mark.writtenTurns ??= new Set();
        mark.writtenTurns.add(turnId);
      }
      // The next answer can belong to a different turn, and a reconnect
      // or a second writer can replace the budget before that answer.
      // Retire this turn's prefix at the write, keeping its text visible.
      return deferredWindowedSnapshot === null
        ? window
        : refreshDeferredTurn(window, turnId);
    };

    let resnapshotRequestTimer: number | null = null;

    const clearResnapshotRequestTimer = (): void => {
      if (resnapshotRequestTimer === null) return;
      window.clearTimeout(resnapshotRequestTimer);
      resnapshotRequestTimer = null;
    };

    /**
     * Ask for a `resnapshot`, at most one per epoch - and not forever.
     *
     * The dedup lives on the ledger's `resnapshot` entry, and it would wedge
     * for exactly the reason an unanswered range request does (see
     * {@link clearInFlightHydration}): a request or its answer dropped on a
     * stream that stays OPEN clears nothing, and only authority movement
     * closes the entry - which is the very thing that is not coming. The
     * consequence is worse here than for a range, because an invalidated
     * window is the WHOLE transcript rather than one visible gap: every
     * ordinal belongs to a coordinate space this client has left, so nothing
     * on screen can be repaired until a snapshot lands.
     *
     * Same bounded wait, and the retry has TWO shapes because this request
     * serves two recoveries. Releasing the entry is enough for the invalidated
     * index: the next windowed frame re-plans, sees the invalidation and asks
     * again. It is not enough for a stalled summary stream, whose transcript is
     * valid and often fully hydrated - the planner measures the transcript, so
     * it looks at that state and asks for nothing. That one is re-armed on the
     * completion watchdog instead, inside the timeout below.
     *
     * An aux-only snapshot deliberately closes NOTHING here: the pending
     * answer is a rebuild that repairs everything this entry was opened for,
     * and releasing per aux frame would re-send once per approval or queue
     * change. Only the rebuild announcement, a rebase, or a voided index -
     * the authority-boundary cases - replace the entry, plus the bounded wait
     * below.
     *
     * A late answer to the abandoned request costs nothing either way - a
     * resnapshot is idempotent, and the snapshot it produces closes the entry
     * whichever request it answers.
     */
    const requestResnapshotOnceForEpoch = (epoch: number): void => {
      const client = streamClient;
      if (client === null) return;
      if (!recovery.openResnapshot(epoch)) return;
      clearResnapshotRequestTimer();
      resnapshotRequestTimer = window.setTimeout(() => {
        resnapshotRequestTimer = null;
        if (disposed || !recovery.hasOpenResnapshot(epoch)) return;
        recovery.releaseResnapshot(epoch);
        requestPlannedHydration();
        // `requestPlannedHydration` retries only what it can SEE, and it looks
        // at the transcript: an invalidated window re-asks here, and a planned
        // range covers a visible gap. Neither describes a summary-only stall -
        // that transcript is valid and often fully hydrated, so the planner
        // returns having asked for nothing, while the watchdog timer that
        // started this recovery has already fired and cleared itself.
        //
        // Nothing else re-arms it. The watchdog is restarted by delivery
        // progress or a snapshot, and the whole premise of this timeout is that
        // neither arrived - so on an idle chat the summary set stays incomplete
        // for the life of the connection while the retry budget still reads as
        // unspent.
        //
        // Re-arming here is what makes that budget real. It cannot spin: the
        // watchdog spends `MAX_WATCHDOG_RESTREAMS_PER_EPOCH` before it will ask
        // again, and `readCompleteness` disarms it outright once the delivery
        // is whole - so an answered resnapshot ends the loop on the next fire
        // rather than starting another.
        armStreamCompletionWatchdog({
          readCompleteness: true,
          restartDeadline: true,
        });
      }, HYDRATION_REQUEST_TIMEOUT_MS);
      client.requestResnapshot();
    };

    /**
     * Ask the host to start the accumulated-summary stream over.
     *
     * A `resnapshot`, because there is no narrower request: the summaries are
     * emitted while the host rebuilds a subscriber's index, and a resnapshot
     * is what puts it back into that state (it clears the host's per-subscriber
     * record of which set this client holds, so the reconcile actually
     * re-streams instead of short-circuiting on an identity match).
     *
     * Deduped on the same recovery-ledger resnapshot entry the invalidated
     * index uses, and deliberately the SAME entry rather than a second one:
     * one resnapshot repairs both, so two independent obligations would send
     * two for a frame that stales both at once.
     */
    const requestSummaryRestream = (): void => {
      requestResnapshotOnceForEpoch(get().transcriptWindow.epoch);
    };

    /**
     * The ONE derivation of both summary trust flags, from the ledger's
     * summary-assembly entry. The code note at the old assignment sites said
     * the two move together at every site; deriving them from one entry is
     * that note made structural - hand-setting either is how the trust gate
     * outside this store reads an assembling generation as a finished one.
     */
    const summaryTrustState = (): {
      readonly accumulatedSummaryGenerationSeated: boolean;
      readonly accumulatedSummaryAssemblyStarted: boolean;
    } => {
      const trust = recovery.summaryTrust();
      return {
        accumulatedSummaryGenerationSeated: trust.seated,
        accumulatedSummaryAssemblyStarted: trust.started,
      };
    };

    let streamCompletionTimer: number | null = null;
    let watchdogRestreamsForEpoch: { epoch: number; count: number } | null =
      null;

    const clearStreamCompletionWatchdog = (): void => {
      if (streamCompletionTimer === null) return;
      window.clearTimeout(streamCompletionTimer);
      streamCompletionTimer = null;
    };

    /**
     * Is a chunked delivery still missing part of what it promised?
     *
     * Read off the TOTALS the snapshot states, and deliberately not off
     * whether a chunk was ever received. An earlier version gated both streams
     * behind "this stream has delivered something", to stop a chat that was
     * never going to stream from reading as stalled. That gate is unsound, and
     * unsound in exactly the case the watchdog exists for: when a stream's
     * whole content fits in ONE chunk and that sole chunk is dropped, the gate
     * never closes, and a stall that loses everything is the one stall it
     * cannot see. The same hole swallows the summaries whenever the skeleton
     * arrives and the summary stream's first chunk does not.
     *
     * The premise behind it was wrong too. No chat rides the snapshot without a
     * skeleton stream: `chunkRowSkeleton` states that an EMPTY skeleton yields
     * one empty final chunk rather than zero, precisely so "this chat has no
     * rows" is distinguishable from "chunks were lost", and the host streams it
     * on every bootstrap (`reconcileWindowedIndex`'s `state.kind === "none"`).
     * A receipt gate on the client threw that distinction away again.
     *
     * So the totals answer it directly:
     *
     * - The skeleton is owed until `skeletonComplete`, which only a chunk
     *   carrying `isFinal` sets, and only once its coverage agrees.
     * - The summaries are owed while a generation is mid-ASSEMBLY, or while
     *   the published count DISAGREES with `accumulatedFileChangeCount` -
     *   self-gating, because a chat with no accumulated changes promises
     *   none, assembles nothing, and `0 !== 0` is false.
     *
     * The assembly half is not redundant with the count: the count is aux and
     * can be rewound under a generation that is still arriving, and the array
     * it would be measured against has not been published yet. See the guard
     * itself.
     *
     * Still not the same predicate as `accumulatedSummarySetComplete`, which
     * the UI's visibility and action gates share: that one asks whether the
     * PUBLISHED set is trustworthy, this one whether a delivery is still owed.
     * But they are not independent, and reading them as two clean questions
     * was the mistake - a published set cannot be trusted while its
     * replacement is mid-flight, so "a delivery is owed" is an INPUT to
     * trustworthiness. Both now open on the same clause over the same public
     * state; what stays private is the assembly's CONTENTS, which is all the
     * panel needed kept back to keep rendering the previous complete set.
     *
     * Any mismatch, not just a short prefix. A revert LOWERS the count, and
     * the snapshot path deliberately retains the previous summary array until
     * a replacement chunk starting at index 0 arrives - so if that first
     * replacement chunk is dropped, the retained array is LONGER than the
     * count it is being measured against. A `<` reads that as complete,
     * disarms the watchdog, and leaves reverted paths and stale digests in
     * the panel for the rest of the connection. Overshoot is exactly as much
     * evidence of a broken stream as shortfall.
     *
     * Neither can indict a healthy chat, because the only state that reads as
     * incomplete is one where a resnapshot genuinely repairs something:
     * `handleResnapshot` resets the subscriber's index to `none` and its
     * summary belief to `null`, so the answer to it is always a full skeleton
     * and a full summary re-stream.
     */
    const chunkedDeliveryIncomplete = (): boolean => {
      const state = get();
      if (!state.transcriptWindow.skeletonComplete) return true;
      // A rebuild is in flight and its replacement stream has not landed. The
      // length check below cannot answer this: the retained array is the
      // previous generation's, and when the counts coincide it reads as a
      // finished delivery over stale digests - so the watchdog would disarm on
      // the one state it exists to notice.
      //
      // An unvouched-for ASSEMBLY proves that independently of the count, and
      // has to, because the count is aux and last-write-wins: a delayed
      // same-epoch snapshot can rewind it to zero mid-generation, and against
      // a published array that is still empty a count test then reads
      // `0 !== 0` as a finished delivery and disarms the watchdog on a
      // generation that never published.
      //
      // Read from STATE rather than from `assemblingSummaries` directly, and
      // the same clause is now the first thing
      // {@link accumulatedSummarySetComplete} asks. That predicate answers a
      // different question - whether the PUBLISHED set can be trusted, not
      // whether a delivery is owed - but the answers are not independent: a
      // set cannot be trusted while its replacement is in flight. Leaving the
      // in-flight fact private here is what let that predicate call an
      // assembling zero-count generation complete.
      if (
        !state.accumulatedSummaryGenerationSeated &&
        (state.accumulatedSummaryAssemblyStarted ||
          state.accumulatedFileChangeCount > 0)
      ) {
        return true;
      }
      return (
        state.accumulatedFileChangeSummaries.length !==
        state.accumulatedFileChangeCount
      );
    };

    /**
     * Notice a chunked delivery that STOPPED rather than finished.
     *
     * Both of these streams close their loop only when the final chunk
     * arrives - `applySkeletonChunk` reads completeness off `chunk.isFinal`,
     * and the summaries' gap check only runs when a LATER chunk exposes the
     * hole. Losing exactly the last frame is therefore silent: the skeleton
     * suffix keeps no metadata and `userRowPresence` answers `"unknown"`
     * forever, the file rows stay missing with `Review all` held back by a
     * nonzero undelivered count, and neither repairs before a reconnect. The
     * window's own doc already says what that state is worth: "`skeletonComplete`
     * merely goes false, which requests no repair."
     *
     * An IDLE timeout, re-armed by every chunk, rather than one deadline for
     * the whole stream. The failure being detected is a STALL, so a stream
     * that is merely slow but still arriving must not be restarted - it would
     * be torn down and re-sent precisely when the link is least able to afford
     * it. Re-arming makes the question "has anything arrived lately", which is
     * the question that actually distinguishes the two.
     *
     * Bounded by {@link MAX_WATCHDOG_RESTREAMS_PER_EPOCH}. A resnapshot
     * restarts the very stream whose stall triggered it, so an unbounded
     * version is a self-sustaining loop against a link that keeps dropping the
     * last frame - the same shape as the range-request loop this store already
     * shipped once. Past the cap it stops asking and leaves the partial state,
     * which is no worse than the behaviour this replaces.
     */
    const armStreamCompletionWatchdog = (input: {
      /**
       * Whether to read completeness before arming.
       *
       * `false` for a caller whose state has not landed yet - a snapshot can be
       * DEFERRED, so reading completeness here would read the window the
       * snapshot is about to replace. Arming costs one idle timer; the
       * fire-time check below is the authoritative one either way, and a missed
       * arm is the failure that matters.
       */
      readonly readCompleteness: boolean;
      /**
       * Whether this caller is DELIVERY PROGRESS, and so entitled to restart
       * the idle clock.
       *
       * The watchdog measures "has anything arrived lately", so only something
       * that actually carries stream content may reset it. A chunk qualifies. A
       * REBUILD snapshot qualifies - a fresh stream is starting behind it. An
       * aux-only snapshot does not: it carries no chunk, and an active chat
       * re-broadcasts one on every queue change and approval. Letting those
       * restart the deadline postpones the stall detector for as long as the
       * chat stays busy, which is exactly when a dropped chunk is most likely
       * and least affordable - the transcript keeps its missing rows for the
       * rest of the connection and nothing ever asks again.
       */
      readonly restartDeadline: boolean;
    }): void => {
      // Teardown first, and it always CLEARS - the guard below must never be
      // able to leave a timer running on a disposed store.
      if (disposed || !windowedLine) {
        clearStreamCompletionWatchdog();
        return;
      }
      // A non-progress arm with a deadline already running is a no-op: the
      // timer in flight is the one measuring this stall, and replacing it with
      // an identical one that starts now is the postponement itself.
      if (!input.restartDeadline && streamCompletionTimer !== null) return;
      clearStreamCompletionWatchdog();
      if (input.readCompleteness && !chunkedDeliveryIncomplete()) {
        // Completed: the next stall starts from a clean budget.
        watchdogRestreamsForEpoch = null;
        return;
      }
      const epoch = get().transcriptWindow.epoch;
      streamCompletionTimer = window.setTimeout(() => {
        streamCompletionTimer = null;
        if (disposed || !windowedLine) return;
        // A stream belonging to a coordinate space this client has left says
        // nothing about the one it is in now.
        if (get().transcriptWindow.epoch !== epoch) return;
        if (!chunkedDeliveryIncomplete()) return;
        const spent =
          watchdogRestreamsForEpoch?.epoch === epoch
            ? watchdogRestreamsForEpoch.count
            : 0;
        if (spent >= MAX_WATCHDOG_RESTREAMS_PER_EPOCH) {
          // Past the budget it stops asking and leaves the partial state -
          // and the ledger says so: the epoch's open recovery entries move to
          // the ABANDONED terminal, rendered-but-degraded via the existing
          // surfaces rather than silently reading as still-in-flight. The
          // planner keeps running over whatever the partial skeleton
          // delivered; abandonment is about streams nothing will re-ask for.
          recovery.abandonEpochRecovery(epoch);
          return;
        }
        watchdogRestreamsForEpoch = { epoch, count: spent + 1 };
        requestResnapshotOnceForEpoch(epoch);
      }, STREAM_COMPLETION_TIMEOUT_MS);
    };

    let hydrationRequestTimer: number | null = null;
    let viewportSettleTimer: number | null = null;
    let viewportSettleFireAt = 0;
    let viewportDemandAt = 0;
    let upcomingReadTimer: number | null = null;

    const clearViewportSettle = (): void => {
      if (viewportSettleTimer === null) return;
      window.clearTimeout(viewportSettleTimer);
      viewportSettleTimer = null;
      viewportSettleFireAt = 0;
    };

    const clearUpcomingRead = (): void => {
      if (upcomingReadTimer === null) return;
      window.clearTimeout(upcomingReadTimer);
      upcomingReadTimer = null;
    };

    const liveHydrationEntry = (
      id: string,
      mark: HydrationRequestMark,
      now: number,
    ): RecoveryRangeEntry | undefined =>
      now - mark.sentAt < HYDRATION_REQUEST_TIMEOUT_MS
        ? recovery.range(id)
        : undefined;

    const hasLiveHydrationRequests = (now: number): boolean => {
      for (const [id, mark] of hydrationRequestMarks) {
        if (liveHydrationEntry(id, mark, now) !== undefined) return true;
      }
      return false;
    };

    const viewportSettleDueAt = (now: number): number => {
      if (hydrationRequestMarks.size < VIEWPORT_READ_CONCURRENCY) return 0;
      let pending = 0;
      let current = 0;
      let viewportCurrent = 0;
      let latestViewportSentAt: number | null = null;
      for (const [id, mark] of hydrationRequestMarks) {
        const entry = liveHydrationEntry(id, mark, now);
        if (entry === undefined) continue;
        // Even an overtaken read occupies its slot until its reply arrives.
        // Reserve space for a jump and a tail read during a burst of writes.
        pending += 1;
        if (mark.viewportRead) {
          latestViewportSentAt =
            latestViewportSentAt === null
              ? mark.sentAt
              : Math.max(latestViewportSentAt, mark.sentAt);
        }
        if (entry.superseded === "all" || entry.superseded.size !== 0) continue;
        current += 1;
        if (mark.viewportRead) viewportCurrent += 1;
      }
      const pendingFull = pending >= MAX_OUTSTANDING_HYDRATION_REQUESTS - 2;
      if (!pendingFull && current < VIEWPORT_READ_CONCURRENCY) return 0;
      const settleAt = viewportDemandAt + VIEWPORT_SETTLE_MS;
      return latestViewportSentAt !== null &&
        (pendingFull || viewportCurrent > VIEWPORT_READ_CONCURRENCY)
        ? Math.max(settleAt, latestViewportSentAt + VIEWPORT_PRESSURE_SETTLE_MS)
        : settleAt;
    };

    const armViewportSettleAt = (now: number, dueAt: number): void => {
      clearViewportSettle();
      viewportSettleFireAt = dueAt;
      viewportSettleTimer = window.setTimeout(
        () => {
          viewportSettleTimer = null;
          viewportSettleFireAt = 0;
          requestPlannedHydration();
        },
        Math.max(0, dueAt - now),
      );
    };

    const armViewportSettle = (now: number): boolean => {
      viewportDemandAt = now;
      const dueAt = viewportSettleDueAt(now);
      if (dueAt <= now) return false;
      armViewportSettleAt(now, dueAt);
      return true;
    };

    const syncViewportSettle = (): void => {
      if (viewportSettleTimer === null) return;
      const now = performance.now();
      const dueAt = viewportSettleDueAt(now);
      if (dueAt <= now) {
        clearViewportSettle();
        return;
      }
      if (dueAt < viewportSettleFireAt) armViewportSettleAt(now, dueAt);
    };

    /**
     * Release the slot an unanswered range request is holding.
     *
     * Only the current plan owns a timer. A later plan for a range already
     * on the wire can resume its original wait until the deadline. That is
     * right for a request that is going to be answered, and a wedge for one
     * that is not - a `loadRange` or its response dropped on a stream that
     * stays OPEN clears nothing, and the visible gap then stays placeholders
     * for as long as the viewport does not move. Nothing else recovers it:
     * `applyVisibleTranscriptRange` returns early on an unchanged report, and
     * the other two clear sites are a snapshot and a downgrade, both of which
     * need a reconnect.
     *
     * So the wait is bounded ({@link HYDRATION_REQUEST_TIMEOUT_MS}) and the
     * plan is simply re-issued.
     *
     * Releasing the slot says nothing about the request's ANSWER: its
     * recovery-ledger entry survives, so an answer that merely took longer
     * than the deadline still seats. The states in which the ordinals no
     * longer name anything usable - an authority boundary, a downgrade - are
     * the ledger's own transitions (`authorityBoundary`, `dropAll`), taken
     * beside this release, never instead of it.
     *
     * The converse is not a free action, which is the trap this pairing hides.
     * Releasing the slot while KEEPING the ledger looks like the conservative
     * half of the choice and is the one that loses the answer: the re-plan it
     * permits asks for the same range again, and the new request's ledger entry
     * evicts an older one at the cap. Call this only for a request that is
     * genuinely gone, never as a precaution.
     */
    const clearInFlightHydration = (): void => {
      inFlightHydrationRequest = null;
      if (hydrationRequestTimer === null) return;
      window.clearTimeout(hydrationRequestTimer);
      hydrationRequestTimer = null;
    };

    // Either the per-chat budget or the shared process budget can evict
    // part of a truncated response. Compare the next gap with what the host
    // served, so a lost prefix cannot starve the protected final row.
    let servedPrefix: {
      readonly epoch: number;
      readonly rowCount: number;
      readonly toOrdinal: number;
    } | null = null;

    // A bot row can disappear when its body arrives. Fill a short run
    // starting at the visible gap so each newly exposed row doesn't need
    // another round trip. Leave the live tail alone.
    const botRunBelow = (
      transcript: TranscriptWindow,
      gap: OrdinalRange,
      visible: OrdinalRange,
    ): OrdinalRange | null => {
      const tailStart = transcript.rowCount - EAGER_TAIL_ROW_COUNT;
      if (gap.toOrdinal !== visible.toOrdinal || gap.toOrdinal >= tailStart)
        return null;
      const run = transcriptHydrationGaps(transcript, {
        fromOrdinal: gap.fromOrdinal,
        toOrdinal: Math.min(gap.fromOrdinal + EAGER_TAIL_ROW_COUNT, tailStart),
      }).at(0);
      return run?.fromOrdinal === gap.fromOrdinal &&
        run.toOrdinal > gap.toOrdinal
        ? run
        : null;
    };

    // A bot chat's end can hold few rows it draws, so the rows above them
    // fill the view, and most of those draw nothing once loaded. Until the
    // index is complete no older-history read runs ahead of the view, so
    // read a run upwards here, or each few rows cost their own round trip.
    const botRunAbove = (
      transcript: TranscriptWindow,
      gap: OrdinalRange,
      visible: OrdinalRange,
    ): OrdinalRange | null => {
      if (
        transcript.skeletonComplete ||
        gap.fromOrdinal !== visible.fromOrdinal ||
        gap.toOrdinal >= visible.toOrdinal
      )
        return null;
      const run = transcriptHydrationGaps(transcript, {
        fromOrdinal: Math.max(0, gap.toOrdinal - EAGER_TAIL_ROW_COUNT),
        toOrdinal: gap.toOrdinal,
      }).at(-1);
      return run !== undefined && run.fromOrdinal < gap.fromOrdinal
        ? run
        : null;
    };

    const planViewportRead = (
      state: ChatSessionState,
      required: readonly number[],
    ): OrdinalRange | null => {
      const transcript = state.transcriptWindow;
      // Only the moving viewport waits behind active pressure, never a
      // required row or the live tail.
      const visible =
        viewportSettleTimer === null ? visibleTranscriptRange : null;
      const planned = planTranscriptHydration(transcript, visible, required);
      if (
        suppressViewportReadAhead ||
        visible === null ||
        planned === null ||
        required.includes(planned.fromOrdinal) ||
        effectiveChatRole(state).kind !== "bot"
      )
        return planned;
      return (
        botRunBelow(transcript, planned, visible) ??
        botRunAbove(transcript, planned, visible) ??
        planned
      );
    };

    const noteStaleRange = (range: OpenChatRangeResponse): void => {
      // A write beyond the viewport can stale the whole reply. Retry
      // just the visible gap so edits outside it can't starve it.
      const visible = visibleTranscriptRange;
      if (visible === null) return;
      const servedEnd = range.fromOrdinal + range.rowIds.length;
      if (
        (range.fromOrdinal < visible.toOrdinal &&
          servedEnd > visible.toOrdinal) ||
        (range.fromOrdinal < visible.fromOrdinal &&
          servedEnd > visible.fromOrdinal)
      )
        suppressViewportReadAhead = true;
    };

    const planOrdinaryHydration = (
      state: ChatSessionState,
      required: {
        readonly blocking: readonly number[];
        readonly all: readonly number[];
      },
    ): OrdinalRange | null => {
      const transcript = state.transcriptWindow;
      const { blocking, all } = required;
      // A hold must not change the usual transcript order among questions,
      // jumps and Find results. Plan those ahead of surface/restore holds, and
      // defer moving reader-anchor holds until the settled viewport is warm.
      const priority =
        blocking.length > 0 && all.length > blocking.length
          ? planTranscriptHydration(transcript, null, blocking)
          : null;
      return (
        priority ??
        planViewportRead(state, all) ??
        (viewportSettleTimer === null && state.readerHeldOrdinals.length > 0
          ? planTranscriptHydration(transcript, null, state.readerHeldOrdinals)
          : null)
      );
    };

    const nextHydrationRange = (
      state: ChatSessionState,
      required: {
        readonly blocking: readonly number[];
        readonly all: readonly number[];
      },
    ): OrdinalRange | null => {
      const transcript = state.transcriptWindow;
      const { all } = required;
      const planned = planOrdinaryHydration(state, required);
      if (servedPrefix === null) return planned;
      if (
        servedPrefix.epoch !== transcript.epoch ||
        servedPrefix.rowCount !== transcript.rowCount ||
        planned?.toOrdinal !== transcript.rowCount
      ) {
        servedPrefix = null;
        return planned;
      }
      // A subscriber may replan before shared-budget eviction runs. Keep the
      // boundary until the tail lands, even if the first plan made progress.
      if (planned.fromOrdinal >= servedPrefix.toOrdinal) return planned;
      // Resume at the first unserved row so sibling slices still share one
      // response. A jump or question in the lost prefix takes priority and
      // is protected from eviction for as long as it is required.
      const resumeAt = Math.min(servedPrefix.toOrdinal, planned.toOrdinal - 1);
      let target = resumeAt;
      for (const ordinal of all) {
        if (ordinal >= planned.fromOrdinal && ordinal < target)
          target = ordinal;
      }
      return {
        fromOrdinal: target,
        toOrdinal: target < resumeAt ? target + 1 : planned.toOrdinal,
      };
    };

    const resetHydration = (interviewEpoch: number | null): void => {
      clearViewportSettle();
      viewportDemandAt = 0;
      clearUpcomingRead();
      olderReadRows = 0;
      suppressViewportReadAhead = false;
      clearInFlightHydration();
      pendingTail = null;
      passiveFollowDemands.clear();
      for (const timer of passiveRetryTimers.values())
        window.clearTimeout(timer);
      passiveRetryTimers.clear();
      servedPrefix = null;
      if (interviewEpoch === null) retiredReads.clear();
      else
        for (const id of hydrationRequestMarks.keys())
          retireRangeRead(id, "reset", recovery.range(id)?.declaration ?? null);
      hydrationRequestMarks.clear();
      observedTurnWriteMarks.clear();
      // The old requests lose authority at a restream. An unconfirmed
      // decision for the same durable record still needs a compatible body.
      setObservedInterviewEpoch(interviewEpoch);
      retireObservedTurnWrites();
      fencedInterviewProgress.clear();
    };

    const hydrationWaitWasSuperseded = (request: HydrationRequest): boolean =>
      recovery.rangeAnswerIsStale({
        requestId: request.requestId,
        fromOrdinal: request.range.fromOrdinal,
        servedCount: request.range.toOrdinal - request.range.fromOrdinal,
      });

    const reconsiderPassiveRead = (
      request: RecoveryRangeEntry | undefined,
    ): boolean => {
      const read = request?.passiveRead;
      if (
        request === undefined ||
        read === undefined ||
        request.epoch !== get().transcriptWindow.epoch
      )
        return false;
      const demand = passiveFollowDemands.get(read.readerId);
      if (demand?.proofId !== read.proofId) return false;
      const attempt = demand.reads.get(request.range.fromOrdinal);
      if (
        attempt?.request.requestId !== request.requestId ||
        attempt.status === "settled"
      )
        return false;
      attempt.status = "retryable";
      if (request.interviewProgress.size > 0)
        attempt.interviewProgress = request.interviewProgress;
      demand.pending ??= { kind: "proof", fromOrdinal: read.fromOrdinal };
      return true;
    };

    const markHydrationRangesSuperseded = (input: {
      readonly epoch: number;
      readonly invalidated: readonly number[] | "all";
    }): void => {
      recovery.markRangesSuperseded(input);
      // The ordinary wait may already have displaced an open passive read.
      // Once its body is superseded it need not wait out the lost-reply grace.
      for (const requestId of passiveRetryTimers.keys()) {
        if (requestId === inFlightHydrationRequest?.requestId) continue;
        const request = recovery.range(requestId);
        if (request?.epoch !== input.epoch) continue;
        if (request.superseded === "all" || request.superseded.size > 0)
          reconsiderPassiveRead(request);
      }
    };

    const armPassiveRetry = (request: HydrationRequest): void => {
      const { requestId, deadline } = request;
      // This wake belongs to the ledger entry. Viewport hydration may take
      // over the wait while an unchanged passive reply is still outstanding.
      const retryAt = deadline + HYDRATION_REQUEST_TIMEOUT_MS;
      const timer = window.setTimeout(
        () => {
          passiveRetryTimers.delete(requestId);
          if (!disposed && reconsiderPassiveRead(recovery.range(requestId)))
            requestPlannedHydration();
        },
        Math.max(0, retryAt - performance.now()),
      );
      passiveRetryTimers.set(requestId, timer);
    };

    const awaitHydration = (request: HydrationRequest): void => {
      const displaced = inFlightHydrationRequest;
      if (displaced !== null && displaced !== request) {
        const previous = recovery.range(displaced.requestId);
        if (hydrationWaitWasSuperseded(displaced))
          reconsiderPassiveRead(previous);
        else resumeLaterPassiveRetries(previous);
      }
      clearInFlightHydration();
      inFlightHydrationRequest = request;
      hydrationRequestTimer = window.setTimeout(
        () => {
          if (disposed || inFlightHydrationRequest !== request) return;
          hydrationRequestTimer = null;
          inFlightHydrationRequest = null;
          if (pendingTail === request) pendingTail = null;
          const entry = recovery.range(request.requestId);
          if (hydrationWaitWasSuperseded(request)) reconsiderPassiveRead(entry);
          else resumeLaterPassiveRetries(entry);
          const mark = hydrationRequestMarks.get(request.requestId);
          if (mark !== undefined) mark.wait = null;
          // Release the wait, but a late answer can still seat via the ledger.
          requestPlannedHydration();
        },
        Math.max(0, request.deadline - performance.now()),
      );
    };

    const resumeMatchingRead = (
      range: OrdinalRange,
      epoch: number,
      now: number,
    ): boolean => {
      // During a live turn a later read can carry writes a previous one
      // missed. Leave the streaming repair sequence in charge of those reads.
      if (writingTurnId() !== null) return false;
      // Only an exact match is safe for a middle gap. A wider request can
      // be truncated before the saved row. This map shares the ledger's cap.
      for (const { write, wait } of hydrationRequestMarks.values()) {
        if (
          wait !== null &&
          !wait.speculative &&
          wait.epoch === epoch &&
          wait.range.fromOrdinal === range.fromOrdinal &&
          wait.range.toOrdinal === range.toOrdinal &&
          wait.deadline > now &&
          write === activeTurnWriteMark &&
          !recovery.rangeAnswerIsStale({
            requestId: wait.requestId,
            fromOrdinal: range.fromOrdinal,
            servedCount: range.toOrdinal - range.fromOrdinal,
          })
        ) {
          awaitHydration(wait);
          return true;
        }
      }
      return false;
    };

    const fitsSingleRangeHint = (
      transcript: TranscriptWindow,
      fromOrdinal: number,
      toOrdinal: number,
    ): boolean => {
      let bytes = 0;
      for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
        bytes += transcript.skeleton[ordinal]?.byteLength ?? 0;
        if (bytes >= TRANSCRIPT_RANGE_MAX_BYTES) return false;
      }
      return true;
    };

    const upcomingReadCanCover = (
      id: string,
      mark: HydrationRequestMark,
      target: {
        readonly range: OrdinalRange;
        readonly transcript: TranscriptWindow;
        readonly now: number;
      },
    ): number => {
      const { range, transcript, now } = target;
      const { sentAt, write, partialRewrites, wait } = mark;
      const expiresAt = sentAt + UPCOMING_READ_SUPPRESS_MS;
      if (
        wait === null ||
        partialRewrites !== null ||
        expiresAt <= now ||
        wait.deadline <= now ||
        wait.epoch !== transcript.epoch ||
        write !== activeTurnWriteMark ||
        wait.range.fromOrdinal > range.fromOrdinal ||
        wait.range.toOrdinal < range.toOrdinal
      )
        return 0;
      const entry = liveHydrationEntry(id, mark, now);
      if (
        entry === undefined ||
        entry.superseded === "all" ||
        entry.superseded.size !== 0 ||
        !fitsSingleRangeHint(
          transcript,
          wait.range.fromOrdinal,
          range.toOrdinal,
        )
      )
        return 0;
      return expiresAt;
    };

    // Suppress a duplicate visible ask only briefly while a recent covering
    // read is in flight, so truncation or a dropped reply cannot block visible
    // rows until the full request timeout.
    const holdForUpcomingRead = (
      range: OrdinalRange,
      transcript: TranscriptWindow,
      now: number,
    ): boolean => {
      if (
        !transcript.skeletonComplete ||
        range.toOrdinal >= transcript.rowCount ||
        writingTurnId() !== null
      )
        return false;
      let suppressUntil = 0;
      for (const [id, mark] of hydrationRequestMarks) {
        suppressUntil = Math.max(
          suppressUntil,
          upcomingReadCanCover(id, mark, { range, transcript, now }),
        );
      }
      if (suppressUntil <= now) return false;
      clearUpcomingRead();
      upcomingReadTimer = window.setTimeout(
        () => {
          upcomingReadTimer = null;
          if (!disposed && windowedLine) requestPlannedHydration();
        },
        Math.max(0, suppressUntil - now),
      );
      return true;
    };

    const keepPendingTailWait = (
      range: OrdinalRange,
      transcript: TranscriptWindow,
      now: number,
    ): boolean => {
      const tail = pendingTail;
      if (
        tail === null ||
        tail.epoch !== transcript.epoch ||
        range.toOrdinal !== transcript.rowCount ||
        tail.range.toOrdinal !== range.toOrdinal ||
        tail.deadline <= now ||
        hydrationWaitWasSuperseded(tail)
      )
        return false;
      // The start may have moved as spans were seated or evicted. A live
      // request through the same end still owns that tail until it answers.
      if (tail !== inFlightHydrationRequest) awaitHydration(tail);
      return true;
    };

    const keepHydrationWait = (
      range: OrdinalRange,
      transcript: TranscriptWindow,
      options: { readonly passive: boolean; readonly required: boolean },
    ): boolean => {
      const active = inFlightHydrationRequest;
      if (
        active !== null &&
        !active.speculative &&
        active.epoch === transcript.epoch &&
        active.range.fromOrdinal === range.fromOrdinal &&
        active.range.toOrdinal === range.toOrdinal
      )
        return true;
      const now = performance.now();
      if (!options.passive && resumeMatchingRead(range, transcript.epoch, now))
        return true;
      if (
        !options.passive &&
        !options.required &&
        holdForUpcomingRead(range, transcript, now)
      )
        return true;
      return keepPendingTailWait(range, transcript, now);
    };

    const passiveReadMatches = (
      read: PassiveRangeRead,
      window: TranscriptWindow,
      ordinal: number,
    ): boolean => {
      const entry = window.skeleton[ordinal];
      return (
        entry?.rowId === read.rowId && entry.bodyDigest === read.bodyDigest
      );
    };

    const passiveReadCanBeReissued = (
      attempt: PassiveFollowReadAttempt,
    ): boolean => {
      if (
        attempt.attempts >= MAX_PASSIVE_READ_ATTEMPTS ||
        attempt.status === "settled"
      )
        return false;
      const { request } = attempt;
      // The ordinary wait can expire before a bulk reply gets through.
      // Let a later proof check replace a still unanswered read after a
      // second interval, while the ledger can still accept its old reply.
      return (
        attempt.status === "retryable" ||
        (recovery.range(request.requestId) !== undefined &&
          (hydrationWaitWasSuperseded(request) ||
            performance.now() >=
              request.deadline + HYDRATION_REQUEST_TIMEOUT_MS))
      );
    };

    const indexedPassiveAttempt = (
      demand: PassiveFollowDemand,
      window: TranscriptWindow,
      ordinal: number,
    ): PassiveFollowReadAttempt | undefined => {
      const attempt = demand.reads.get(ordinal);
      return attempt !== undefined &&
        passiveReadMatches(attempt.read, window, ordinal)
        ? attempt
        : undefined;
    };

    const pendingPassiveRetry = (
      window: TranscriptWindow,
      demand: PassiveFollowDemand,
      fromOrdinal: number,
    ): OrdinalRange | null => {
      let next = window.rowCount;
      for (const [ordinal, attempt] of demand.reads) {
        if (
          ordinal < fromOrdinal ||
          ordinal >= next ||
          attempt.status !== "retryable" ||
          !passiveReadMatches(attempt.read, window, ordinal) ||
          !passiveReadCanBeReissued(attempt)
        )
          continue;
        const narrow = planPassiveFollowBodyRefresh(window, {
          fromOrdinal: ordinal,
          toOrdinal: ordinal + 1,
        });
        if (narrow !== null) next = ordinal;
      }
      return next === window.rowCount
        ? null
        : { fromOrdinal: next, toOrdinal: next + 1 };
    };

    const resumeLaterPassiveRetries = (
      request: RecoveryRangeEntry | undefined,
    ): void => {
      const read = request?.passiveRead;
      if (request === undefined || read === undefined) return;
      const demand = passiveFollowDemands.get(read.readerId);
      if (demand?.proofId !== read.proofId) return;
      const attempt = demand.reads.get(request.range.fromOrdinal);
      // Yielding an exhausted wait can release retries beyond that range.
      // The exhausted request keeps its own attempt count and ledger entry.
      if (
        attempt?.request.requestId !== request.requestId ||
        attempt.attempts < MAX_PASSIVE_READ_ATTEMPTS
      )
        return;
      const retry = pendingPassiveRetry(
        get().transcriptWindow,
        demand,
        request.range.toOrdinal,
      );
      if (retry !== null)
        demand.pending ??= {
          kind: "retry",
          fromOrdinal: request.range.toOrdinal,
        };
    };

    const eligiblePassiveRange = (
      window: TranscriptWindow,
      demand: PassiveFollowDemand,
      fromOrdinal: number,
    ): OrdinalRange | null => {
      const planned = planPassiveFollowBodyRefresh(window, {
        fromOrdinal,
        toOrdinal: window.rowCount,
      });
      if (planned === null) return null;
      const first = indexedPassiveAttempt(demand, window, planned.fromOrdinal);
      if (first === undefined || passiveReadCanBeReissued(first))
        return planned;
      if (
        first.status === "awaiting" &&
        first.attempts < MAX_PASSIVE_READ_ATTEMPTS
      )
        return null;

      // Keep the exhausted row fenced, but service a later row whose admitted
      // reply established a distinct retry obligation.
      return pendingPassiveRetry(window, demand, fromOrdinal);
    };

    const mergePassiveInterviewSources = (
      sources: ReadonlyMap<RecoveryRangeEntry["interviewProgress"], boolean>,
      coveredTurns: ReadonlySet<string>,
    ): RecoveryRangeEntry["interviewProgress"] | undefined => {
      if (sources.size === 0) return undefined;
      const progress = new Map<string, RangeInterviewProgress>();
      for (const [facts, coversSource] of sources) {
        for (const [key, observed] of facts) {
          if (coversSource || coveredTurns.has(observed.turnId))
            progress.set(
              key,
              mergeSeatedInterviewProgress(progress.get(key), observed),
            );
        }
      }
      return progress;
    };

    const carryOverlappingPassiveInterviews = (
      window: TranscriptWindow,
      demand: PassiveFollowDemand,
      range: OrdinalRange,
      progress: Map<string, RangeInterviewProgress>,
    ): void => {
      // The original request can outlive its wait. Its starting ordinal can
      // be outside the new read even though it carries the same assistant body.
      for (const entry of recovery.passiveInterviewRanges(
        window.epoch,
        demand.proofId,
      )) {
        const superseded = entry.superseded;
        if (superseded === "all") continue;
        const from = Math.max(range.fromOrdinal, entry.range.fromOrdinal);
        const to = Math.min(range.toOrdinal, entry.range.toOrdinal);
        const overlappingTurns = new Set<string>();
        let carriesSharedRecords = false;
        for (let ordinal = from; ordinal < to; ordinal += 1) {
          if (superseded.has(ordinal)) continue;
          const row = window.skeleton[ordinal];
          if (row === undefined) continue;
          const turn = assistantRowTurnKey(row.rowId);
          // A persisted steer carries its assistant record under a user row ID.
          if (turn === null) carriesSharedRecords = true;
          else overlappingTurns.add(turn);
        }
        for (const [key, fact] of entry.interviewProgress) {
          if (carriesSharedRecords || overlappingTurns.has(fact.turnId))
            progress.set(
              key,
              mergeSeatedInterviewProgress(progress.get(key), fact),
            );
        }
      }
    };

    const passiveInterviewProgressForRange = (
      window: TranscriptWindow,
      demand: PassiveFollowDemand,
      range: OrdinalRange,
    ): RecoveryRangeEntry["interviewProgress"] | undefined => {
      const coveredTurns = new Set<string>();
      const sources = new Map<
        RecoveryRangeEntry["interviewProgress"],
        boolean
      >();
      for (
        let ordinal = range.fromOrdinal;
        ordinal < range.toOrdinal;
        ordinal += 1
      ) {
        const row = window.skeleton[ordinal];
        const turn = row === undefined ? null : assistantRowTurnKey(row.rowId);
        if (turn !== null) coveredTurns.add(turn);
        const attempt = indexedPassiveAttempt(demand, window, ordinal);
        if (attempt === undefined || attempt.request.epoch !== window.epoch)
          continue;
        const facts = attempt.interviewProgress;
        if (
          facts === undefined ||
          facts.size === 0 ||
          recovery.range(attempt.request.requestId) !== undefined
        )
          continue;
        const prior = attempt.request.range;
        // The first read's ledger already scoped its facts. A replacement
        // covering it, or following a steer, may carry its shared records.
        const coversSource =
          turn === null ||
          (range.fromOrdinal <= prior.fromOrdinal &&
            range.toOrdinal >= prior.toOrdinal);
        sources.set(facts, coversSource || sources.get(facts) === true);
      }
      const progress = new Map(
        mergePassiveInterviewSources(sources, coveredTurns),
      );
      carryOverlappingPassiveInterviews(window, demand, range, progress);
      return progress.size === 0 ? undefined : progress;
    };

    const nextPassiveFollowRange = (
      window: TranscriptWindow,
    ): PlannedPassiveRead | null => {
      for (const [readerId, demand] of passiveFollowDemands) {
        const pending = demand.pending;
        if (pending === null) continue;
        const { fromOrdinal } = pending;
        const range =
          pending.kind === "retry"
            ? pendingPassiveRetry(window, demand, fromOrdinal)
            : eligiblePassiveRange(window, demand, fromOrdinal);
        if (range !== null) {
          const ordinal = range.fromOrdinal;
          const entry = window.skeleton[ordinal];
          if (entry !== undefined) {
            return {
              demand,
              range,
              read: {
                readerId,
                proofId: demand.proofId,
                fromOrdinal,
                rowId: entry.rowId,
                bodyDigest: entry.bodyDigest,
              },
              previous: indexedPassiveAttempt(demand, window, ordinal),
              interviewProgress: passiveInterviewProgressForRange(
                window,
                demand,
                range,
              ),
            };
          }
        }
        demand.pending = null;
      }
      return null;
    };

    const passiveReplyNeedsCurrentBody = (
      target: { readonly ordinal: number; readonly rowId: string },
      response: OpenChatRangeResponse,
      window: TranscriptWindow,
      sentUnderMark: number | undefined,
    ): boolean => {
      const { ordinal, rowId } = target;
      // The wire answered the read, but an overtaking write made its declared
      // absence provisional. Charge the replacement to the same proof demand.
      if (
        window.unavailableRowProofWithheld.get(ordinal) === rowId &&
        response.incompleteRowIds?.includes(rowId) === true
      )
        return true;
      const turnId = assistantRowTurnKey(rowId);
      return (
        turnId !== null &&
        sentUnderMark !== undefined &&
        window.passiveFollowBodyFences.get(ordinal) === rowId &&
        ((observedTurnWriteMarks.get(turnId) ?? 0) > sentUnderMark ||
          interviewWriteOvertookRange(response, turnId, sentUnderMark)) &&
        rangeSeatsActiveTurn(response, turnId)
      );
    };

    const settlePassiveRangeAttempts = (
      demand: PassiveFollowDemand,
      request: HydrationRequest,
      response: OpenChatRangeResponse,
      interviewProgress: RecoveryRangeEntry["interviewProgress"],
    ): void => {
      const { fromOrdinal, toOrdinal } = request.range;
      const servedEnd = response.fromOrdinal + response.rowIds.length;
      for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
        const attempt = demand.reads.get(ordinal);
        if (attempt?.request !== request) continue;
        if (
          ordinal > fromOrdinal &&
          (ordinal < response.fromOrdinal || ordinal >= servedEnd)
        ) {
          // The bounded range can return a prefix. Its omitted rows can still
          // use their replacement even though the first row was answered.
          demand.reads.set(ordinal, {
            ...attempt,
            attempts: attempt.attempts - 1,
            status: "retryable",
            interviewProgress,
          });
        } else {
          attempt.status = "settled";
          attempt.interviewProgress = undefined;
        }
      }
    };

    const settleServedPassiveRows = (input: {
      readonly demand: PassiveFollowDemand;
      readonly attempt: PassiveFollowReadAttempt;
      readonly request: RecoveryRangeEntry;
      readonly response: OpenChatRangeResponse;
      readonly window: TranscriptWindow;
      readonly sentUnderMark: number | undefined;
      readonly unconfirmedInterviewRows: ReadonlySet<number>;
    }): void => {
      const {
        demand,
        attempt,
        request,
        response,
        window,
        sentUnderMark,
        unconfirmedInterviewRows,
      } = input;
      // An overtaken serve can leave any of its rows fenced. Charge the retry
      // to that read even if the first row proved.
      const { range } = attempt.request;
      settlePassiveRangeAttempts(
        demand,
        attempt.request,
        response,
        request.interviewProgress,
      );
      for (const [offset, rowId] of response.rowIds.entries()) {
        const servedOrdinal = response.fromOrdinal + offset;
        const indexed = window.skeleton[servedOrdinal];
        if (
          servedOrdinal < range.fromOrdinal ||
          servedOrdinal >= range.toOrdinal ||
          indexed?.rowId !== rowId ||
          (!unconfirmedInterviewRows.has(servedOrdinal) &&
            !passiveReplyNeedsCurrentBody(
              { ordinal: servedOrdinal, rowId },
              response,
              window,
              sentUnderMark,
            ))
        )
          continue;
        // Keep the challenge that made this reply inconclusive until its
        // bounded reread answers. A second singleton is still inconclusive.
        const progress =
          unconfirmedInterviewRows.has(servedOrdinal) &&
          attempt.attempts < MAX_PASSIVE_READ_ATTEMPTS
            ? request.interviewProgress
            : undefined;
        const matching = indexedPassiveAttempt(demand, window, servedOrdinal);
        if (matching?.request === attempt.request) {
          matching.status = "retryable";
          matching.interviewProgress = progress;
          continue;
        }
        if (matching !== undefined && matching.status !== "retryable") continue;
        demand.reads.set(servedOrdinal, {
          ...attempt,
          read: { ...attempt.read, rowId, bodyDigest: indexed.bodyDigest },
          attempts: Math.max(attempt.attempts, (matching?.attempts ?? 0) + 1),
          status: "retryable",
          interviewProgress: progress,
        });
      }
    };

    const settlePassiveFollowReply = (input: {
      readonly request: RecoveryRangeEntry | undefined;
      readonly response: OpenChatRangeResponse;
      readonly window: TranscriptWindow;
      readonly sentUnderMark: number | undefined;
      readonly unconfirmedInterviewRows: ReadonlySet<number>;
    }): void => {
      const { request, window } = input;
      const read = request?.passiveRead;
      if (request === undefined || read === undefined || window.invalidated)
        return;
      const demand = passiveFollowDemands.get(read.readerId);
      if (demand?.proofId !== read.proofId) return;
      const ordinal = request.range.fromOrdinal;
      const attempt = demand.reads.get(ordinal);
      if (attempt?.request.requestId !== request.requestId) return;
      if (
        request.epoch !== window.epoch ||
        !passiveReadMatches(read, window, ordinal)
      ) {
        reconsiderPassiveRead(request);
        return;
      }
      settleServedPassiveRows({ ...input, request, demand, attempt });
      // Settle before publication can evict coverage and trigger another check.
      if (pendingPassiveRetry(window, demand, read.fromOrdinal) !== null)
        demand.pending ??= { kind: "proof", fromOrdinal: read.fromOrdinal };
      else if (demand.pending?.fromOrdinal === read.fromOrdinal)
        demand.pending = null;
    };

    /** Keep a complete answer's records and charge the cache once for it. */
    const keepServedRecords = (range: OpenChatRangeResponse): void => {
      rangeAnswerCharging = false;
      settleRangeRecordCache(
        rangeRecordCache.remember(
          range,
          streamClient?.heldRecordsLine() ?? null,
          get().transcriptWindow.records,
        ),
      );
    };

    /** What a read of `range` declares it holds; nothing on a stopped connection. */
    const declareHeldRecords = (
      client: ChatStreamClientHandle,
      range: OrdinalRange,
    ): RangeDeclaration | null =>
      heldRecordsStoppedAt === connectionEpoch
        ? null
        : rangeRecordCache.declare(
            client.heldRecordsLine(),
            turnsReachedBy(get().transcriptWindow, range),
          );

    const sendLoadRange = (
      client: ChatStreamClientHandle,
      request: HydrationRequest,
      declaration: RangeDeclaration | null,
    ): void => {
      client.requestTranscriptRange({
        requestId: request.requestId,
        epoch: request.epoch,
        fromOrdinal: request.range.fromOrdinal,
        // The two bounds mean different things and the conversion is here.
        // `OrdinalRange.toOrdinal` is EXCLUSIVE (see its declaration);
        // `ChatLoadRangeRequest.toOrdinal` is inclusive at both ends, as is the
        // `sliceTranscriptRange` that serves it. Forwarding it unchanged asked
        // for one row more than the plan on every request - and at a gap
        // boundary that extra row is the first row of the span already held,
        // so it also pulled a body the client did not need across the wire.
        //
        // `planTranscriptHydration` never returns an empty range, so
        // `toOrdinal - 1` cannot fall below `fromOrdinal`.
        toOrdinal: request.range.toOrdinal - 1,
        // The host clamps this to its own ceiling regardless, so asking for the
        // full frame budget is asking for "as much as one frame holds" rather
        // than a number this side has to keep in step.
        maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
        ...(declaration === null
          ? {}
          : {
              held: [...declaration.copies.values()].map(
                ({ kind, id, tag }) => ({ kind, id, tag }),
              ),
            }),
      });
    };

    const sendHydrationRequest = (
      client: ChatStreamClientHandle,
      request: HydrationRequest,
      passive: PlannedPassiveRead | null,
      viewportRead: boolean,
    ): void => {
      const passiveRead = passive?.read;
      const { requestId, epoch, range: next } = request;
      const declaration = declareHeldRecords(client, next);
      const { capEvicted } = recovery.openRange({
        requestId,
        epoch,
        range: next,
        passiveRead,
        interviewProgress: passive?.interviewProgress,
        declaration,
      });
      // The repair budget is charged HERE, at the mint, and not at the demotion
      // that asks for one. A demotion is a request to re-plan, not a request on
      // the wire: when an outstanding request already covers the same rows the
      // re-plan is deduplicated and nothing is sent. Charging the demotion let a
      // queue of answers older than the write spend the whole budget while the
      // dedup slot suppressed every send - the client then warned that it was
      // giving up after three rounds having asked the host exactly nothing.
      // Owned by the turn that asked for it, as well as by the rows: a demotion
      // whose re-plan never went out can outlive its turn, and without the turn
      // check the NEXT turn's first request over those same rows was charged as
      // that turn's first repair before it had asked for anything.
      const repairs =
        pendingCatchUp !== null &&
        pendingCatchUp.turnId === catchUpBudget?.turnId &&
        pendingCatchUp.ordinals.some(
          (ordinal) => ordinal >= next.fromOrdinal && ordinal < next.toOrdinal,
        );
      // Dated on the way out: what this answer can be missing is decided by the
      // writes already made when it was asked for, never by what the window
      // happens to hold when it lands.
      markedWriter = null;
      const requestMark = {
        seq: ++mintedRangeSeq,
        sentAt: performance.now(),
        connectionEpoch,
        viewportRead,
        write: activeTurnWriteMark,
        body: bodyWriteMark,
        completeIndex: get().transcriptWindow.skeletonComplete,
        writtenTurns: null,
        partialRewrites: null,
        joinedRewrites: null,
      };
      const chargedTurnRounds = chargeCatchUpRepairForRange(
        requestId,
        next,
        repairs,
      );
      const mark: HydrationRequestMark = {
        ...requestMark,
        chargedTurnRounds,
        wait: writingTurnId() === null ? request : null,
      };
      hydrationRequestMarks.set(requestId, mark);
      sendLoadRange(client, request, declaration);
      // The cap binding is a SUPERSEDE-AND-REPLAN, never silent trust: the
      // evicted oldest entries are replaced by one NEW wider request covering
      // their rows, whose own entry carries the obligation. A response to an
      // evicted requestId is discarded exactly as any unrecorded response is,
      // and only the wider request's own accepted answer closes its entry -
      // no path lets one member's response discharge another's obligation.
      // The ledger evicted enough to fit this one back under the cap.
      if (capEvicted.length > 0) {
        // The marks go with the entries, always. `takeHydrationRequestMark`
        // retires a mark when its answer ARRIVES, and for these ids no answer
        // ever will be accepted - the ledger dropped them, so the response path
        // refuses them exactly as it refuses an unrecorded id. Leaving the marks
        // behind grew the map without bound on any stream that keeps losing
        // requests or answers: the 30-second timeout re-asks, each re-ask can
        // evict at the cap, and none of it is visible to the ledger's own byte
        // accounting because these entries sit outside it.
        let evictedViewportRead = false;
        for (const entry of capEvicted) {
          if (hydrationRequestMarks.get(entry.requestId)?.viewportRead === true)
            evictedViewportRead = true;
          retireRangeRead(entry.requestId, "evicted", entry.declaration);
          hydrationRequestMarks.delete(entry.requestId);
          clearPassiveRetry(entry.requestId);
          reconsiderPassiveRead(entry);
        }
        retireObservedTurnWrites();
        settleRangeRecordCache(
          rangeRecordCache.settle(get().transcriptWindow.records),
        );
        const evictedFrom = Math.min(
          ...capEvicted.map((entry) => entry.range.fromOrdinal),
        );
        const evictedTo = Math.max(
          ...capEvicted.map((entry) => entry.range.toOrdinal),
        );
        const widerRequestId = uuidv4();
        const widerRange = { fromOrdinal: evictedFrom, toOrdinal: evictedTo };
        const widerDeclaration = declareHeldRecords(client, widerRange);
        recovery.openRange({
          requestId: widerRequestId,
          epoch,
          range: widerRange,
          declaration: widerDeclaration,
        });
        // Dated like any other request. It replaces the evicted entries'
        // obligations, and it inherits nothing from them: it is sent NOW, so
        // what it can contain is what the current mark says.
        hydrationRequestMarks.set(widerRequestId, {
          ...requestMark,
          seq: ++mintedRangeSeq,
          viewportRead: evictedViewportRead,
          sentAt: performance.now(),
          chargedTurnRounds: null,
          wait: null,
        });
        sendLoadRange(
          client,
          {
            requestId: widerRequestId,
            epoch,
            range: widerRange,
            deadline: performance.now() + HYDRATION_REQUEST_TIMEOUT_MS,
            speculative: false,
          },
          widerDeclaration,
        );
      }
    };

    const registerPassiveRead = (
      passive: PlannedPassiveRead,
      request: HydrationRequest,
      window: TranscriptWindow,
    ): void => {
      const previous = passive.demand.reads.get(request.range.fromOrdinal);
      if (previous !== undefined) clearPassiveRetry(previous.request.requestId);
      const previousAttempts = passive.previous?.attempts ?? 0;
      passive.demand.pending = null;
      passive.demand.reads.set(request.range.fromOrdinal, {
        read: passive.read,
        request,
        attempts: previousAttempts + 1,
        status: "awaiting",
        interviewProgress: undefined,
      });
      if (previousAttempts === 0) armPassiveRetry(request);
      // A contiguous replacement spends the retry for every pending row it
      // covers. Losing this request must not grant an extra read to a sibling.
      for (
        let ordinal = request.range.fromOrdinal + 1;
        ordinal < request.range.toOrdinal;
        ordinal += 1
      ) {
        const covered = indexedPassiveAttempt(passive.demand, window, ordinal);
        if (
          covered?.status !== "retryable" ||
          !passiveReadCanBeReissued(covered)
        )
          continue;
        passive.demand.reads.set(ordinal, {
          ...covered,
          request,
          attempts: covered.attempts + 1,
          status: "awaiting",
        });
      }
    };

    const olderHistoryBounds = (
      transcript: TranscriptWindow,
      toOrdinal: number,
      rows: number,
    ): OrdinalRange => {
      const floor = Math.max(0, toOrdinal - rows);
      let fromOrdinal = toOrdinal;
      let bytes = 0;
      while (fromOrdinal > floor) {
        const nextBytes =
          bytes + (transcript.skeleton[fromOrdinal - 1]?.byteLength ?? 0);
        if (fromOrdinal < toOrdinal && nextBytes >= TRANSCRIPT_RANGE_MAX_BYTES)
          break;
        fromOrdinal -= 1;
        bytes = nextBytes;
        if (bytes >= TRANSCRIPT_RANGE_MAX_BYTES) break;
      }
      return { fromOrdinal, toOrdinal };
    };

    // The host can truncate at a byte boundary. Keep a speculative page
    // separate so that a long earlier row cannot delay a visible one.
    const planOlderHistory = (
      transcript: TranscriptWindow,
    ): OrdinalRange | null => {
      if (
        olderReadRows === 0 ||
        visibleTranscriptRange === null ||
        viewportSettleTimer !== null ||
        !transcript.skeletonComplete ||
        hasLiveHydrationRequests(performance.now())
      )
        return null;
      const rows = olderReadRows;
      olderReadRows = 0;
      const start = visibleTranscriptRange.fromOrdinal;
      if (start <= 0 || start >= transcript.rowCount) return null;
      const watermark =
        rows === EAGER_TAIL_ROW_COUNT ? EAGER_TAIL_ROW_COUNT / 2 : rows;
      const trigger = transcriptHydrationGaps(transcript, {
        fromOrdinal: Math.max(0, start - watermark - 1),
        toOrdinal: start,
      }).at(-1);
      if (trigger === undefined || start - trigger.toOrdinal > watermark)
        return null;
      return (
        transcriptHydrationGaps(
          transcript,
          olderHistoryBounds(transcript, trigger.toOrdinal, rows),
        ).at(-1) ?? null
      );
    };

    const requestPlannedHydration = (): void => {
      const client = streamClient;
      if (client === null) return;
      // A reply or an elapsed pressure window can release the latest demand.
      syncViewportSettle();
      if (viewportSettleTimer === null || writingTurnId() !== null)
        clearUpcomingRead();
      const state = get();
      const transcriptWindow = state.transcriptWindow;
      if (transcriptWindow.invalidated) {
        // A void index cannot be repaired by a range: every ordinal it would
        // name belongs to a coordinate space this client has left.
        requestResnapshotOnceForEpoch(transcriptWindow.epoch);
        return;
      }
      const required = requiredHydrationOrdinalsOf(state);
      const ordinary = nextHydrationRange(state, required);
      const passive =
        ordinary === null ? nextPassiveFollowRange(transcriptWindow) : null;
      const next =
        ordinary ?? passive?.range ?? planOlderHistory(transcriptWindow);
      if (next === null) return;
      const requiredRead = required.all.some(
        (ordinal) => ordinal >= next.fromOrdinal && ordinal < next.toOrdinal,
      );
      if (
        keepHydrationWait(next, transcriptWindow, {
          passive: passive !== null,
          required: requiredRead,
        })
      )
        return;
      clearUpcomingRead();
      const requestId = uuidv4();
      const now = performance.now();
      const isTail = next.toOrdinal === transcriptWindow.rowCount;
      const request: HydrationRequest = {
        requestId,
        epoch: transcriptWindow.epoch,
        range: next,
        deadline: now + HYDRATION_REQUEST_TIMEOUT_MS,
        speculative: ordinary === null && passive === null,
      };
      if (passive !== null)
        registerPassiveRead(passive, request, transcriptWindow);
      if (isTail) {
        pendingTail = request;
      }
      awaitHydration(request);
      sendHydrationRequest(
        client,
        request,
        passive,
        passive === null && !requiredRead && !isTail,
      );
    };

    /**
     * Record that a delta invalidated bodies a range request is still waiting
     * for.
     *
     * Reads the SAME predicates {@link applyIndexChange} folds with
     * ({@link bodyInvalidatingOrdinals}, then {@link recordSharingOrdinals})
     * rather than re-deriving "which ordinals does this frame stale" from
     * `changes` here - a second copy of that rule would drift from the one that
     * decides which spans to drop, and the two disagreeing is exactly the state
     * this guards against.
     *
     * ## An ordinal is not the unit a response is stale in
     *
     * The ordinals a request ASKED for are not the rows its answer can carry a
     * stale copy of. A range serves a row from its turn's shared records, so a
     * response for slice 10 generated before an `updated` for sibling slice 12
     * seats that turn's pre-update records - and an intersection on requested
     * ordinals is empty, so the answer is accepted. Slice 10 is then covered,
     * slice 12 need not be visible, and nothing refetches either.
     *
     * So the frame's ordinals are widened to the turn before they are matched
     * against a range. The widening is deliberately conservative: superseding a
     * request that would have been fine costs one discard and one refetch,
     * while accepting one that was not costs a body no gap will ever re-ask
     * for.
     */
    const supersedeInFlightHydration = (
      input: {
        readonly epoch: number;
        /** The rewritten rows the delta stream does not mirror. */
        readonly bodyInvalidated: readonly number[] | "all";
      },
      accepted: TranscriptWindow,
    ): void => {
      if (!recovery.hasOpenRanges()) return;
      const before = get().transcriptWindow;
      const { bodyInvalidated } = input;
      if (bodyInvalidated !== "all" && !accepted.invalidated) {
        const positional = new Set(
          updatedPositionalBodyOrdinals(before, accepted, bodyInvalidated),
        );
        const changed = bodyInvalidated.filter(
          (ordinal) =>
            positional.has(ordinal) ||
            before.skeleton[ordinal]?.bodyDigest !==
              accepted.skeleton[ordinal]?.bodyDigest,
        );
        if (changed.length > 0)
          recovery.observeIndexedBodies(accepted.skeleton, changed);
      }
      // Against the window as the requests were framed against it - this runs
      // before the fold, and an `updated` never renumbers a row, so the turn a
      // widened ordinal belongs to is the same either side of it.
      //
      // The per-entry rules live on the ledger and are unchanged: EVERY open
      // request is marked, not just the one holding the dedup slot; a
      // `reindexed` - or a NEWER epoch, which is a reindexed this client
      // learned about late - voids every entry's answer outright; a same-epoch
      // `updated` accumulates its ordinals per intersecting entry (exclusive
      // at the range top, matching the wire's inclusive-bound conversion).
      // A missing steer can hide the connection between two slices. Keep
      // the affected ordinals with the existing open requests so we can
      // check the records actually served, even if the index fills in later.
      if (
        !before.skeletonComplete &&
        bodyInvalidated !== "all" &&
        bodyInvalidated.length > 0
      ) {
        for (const mark of hydrationRequestMarks.values()) {
          mark.partialRewrites ??= new Set();
          for (const ordinal of bodyInvalidated)
            mark.partialRewrites.add(ordinal);
        }
      }
      const invalidated =
        bodyInvalidated === "all"
          ? "all"
          : recordSharingOrdinals(before, bodyInvalidated);
      markHydrationRangesSuperseded({ epoch: input.epoch, invalidated });
    };

    /** Tell the open requests what one accepted index frame rewrote. */
    const supersedeRewrittenRows = (
      epoch: number,
      /** `null` for a reindex, which leaves no answer standing. */
      rewritten: RewrittenRows | null,
      accepted: TranscriptWindow,
    ): void => {
      if (rewritten === null) {
        supersedeInFlightHydration({ epoch, bodyInvalidated: "all" }, accepted);
        return;
      }
      const { echoed, joined, other } = rewritten;
      if (echoed.length === 0 || other.length > 0)
        supersedeInFlightHydration({ epoch, bodyInvalidated: other }, accepted);
      if (joined.length === 0) return;
      for (const mark of hydrationRequestMarks.values()) {
        mark.joinedRewrites ??= new Set();
        for (const ordinal of joined) mark.joinedRewrites.add(ordinal);
      }
    };

    /**
     * Seat an answer that may predate the rewrite of a message that joined the
     * running turn.
     *
     * Any row of the turn is served with every message that joined it, so an
     * answer for other rows can carry the older copy too. A copy already held
     * stays, since the answer may be the older of the two. The rewritten row,
     * when the answer covers it, is then asked for again unless a later serve
     * has already seated it.
     */
    const seatAroundJoinedRewrites = (
      response: OpenChatRangeResponse,
      sentUnderMark: HydrationRequestMark | undefined,
      seat: (response: OpenChatRangeResponse) => TranscriptWindow,
    ): TranscriptWindow => {
      const rewritten = [...(sentUnderMark?.joinedRewrites ?? [])];
      if (rewritten.length === 0) return seat(response);
      const before = get().transcriptWindow;
      const joinedIds = new Set(
        rewritten.map((ordinal) => before.skeleton[ordinal]?.rowId),
      );
      const seated = seat({
        ...response,
        messages: response.messages.map((message) =>
          joinedIds.has(message.messageId)
            ? (heldMessageCopy(before, message.messageId) ?? message)
            : message,
        ),
      });
      return retireRows(
        seated,
        rewritten.filter(
          (ordinal) =>
            ordinal >= response.fromOrdinal &&
            ordinal < response.fromOrdinal + response.rowIds.length &&
            !isOrdinalSeated(before, ordinal),
        ),
      );
    };

    // A fact can repair an interview block. A durable record still needs a
    // held copy when an active write overtook the request before turn end.
    const canReconcileWrittenInterview = (
      response: OpenChatRangeResponse,
      turn: string,
    ): boolean => {
      const window = get().transcriptWindow;
      const requestProgress = recovery.range(
        response.requestId,
      )?.interviewProgress;
      const live = window.liveMessages.find(
        (message) =>
          message.role === "assistant" &&
          assistantTurnKey(message) === turn &&
          isTransientLiveAssistantMessageId(message.messageId),
      );
      return response.messages.every((wire) => {
        if (wire.role !== "assistant" || assistantTurnKey(wire) !== turn)
          return true;
        const held =
          window.records.messages.get(wire.messageId)?.record ??
          window.liveMessages.find(
            (message) => message.messageId === wire.messageId,
          );
        if (held?.role === "assistant" && assistantTurnKey(held) === turn) {
          return (
            held.blocks.some(
              (block) =>
                block.type === "interview" && isInterviewBlockSettled(block),
            ) ||
            (observedInterviewSettlements.get(wire.messageId)?.size ?? 0) > 0 ||
            [...(requestProgress?.values() ?? [])].some(
              (fact) =>
                fact.messageId === wire.messageId && fact.turnId === turn,
            )
          );
        }
        // The range reconciler can transfer an interview from the provisional
        // body. An observation without that body cannot supply sibling text.
        return (
          live?.role === "assistant" &&
          wire.blocks.some(
            (block) =>
              block.type === "interview" &&
              live.blocks.some(
                (provisional) =>
                  provisional.type === "interview" &&
                  provisional.blockId === block.blockId &&
                  isInterviewBlockSettled(provisional),
              ),
          )
        );
      });
    };

    const supersededReason = (requestId: string) => {
      const request = recovery.range(requestId);
      if (request === undefined)
        return retiredReads.get(requestId)?.reason ?? "untracked";
      if (request.epoch !== get().transcriptWindow.epoch)
        return "epoch-changed";
      if (request.superseded === "all") return "reindexed";
      return "updated";
    };

    /**
     * Which evidence rules out seating this complete answer?
     *
     * Tested against what the response actually SERVED - a truncated answer
     * that stopped before the invalidated ordinal is still current, and
     * discarding it would cost a round trip for nothing.
     *
     * An untracked response is never trusted on its request's word. A record
     * is absent only because a snapshot or a downgrade dropped it (see the
     * ledger's `authorityBoundary`/`dropAll`) or the cap evicted it, and that
     * is precisely the state in which nothing recorded what happened to these
     * ordinals while the answer was in the air. Only the index can say which
     * of its rows are current (`provenRangePart`).
     *
     * Matched against the response's OWN request rather than whichever one
     * currently holds the dedup slot. A slow answer is late, not wrong: the
     * question is what happened to the ordinals THIS request asked for, and
     * the request that replaced it in the slot cannot answer that.
     */
    const rangeRejection = (response: OpenChatRangeResponse) => {
      if (
        recovery.rangeAnswerIsStale({
          requestId: response.requestId,
          fromOrdinal: response.fromOrdinal,
          servedCount: response.rowIds.length,
        })
      )
        return supersededReason(response.requestId);
      if (response.epoch < get().transcriptWindow.epoch) return "older-index";
      if (
        recovery.rangeRecordBodiesAreStale(
          response.requestId,
          response.messages,
        )
      )
        return "indexed-record";
      const mark = hydrationRequestMarks.get(response.requestId);
      if (mark === undefined) return "untracked";
      // Once this turn settles, the streaming catch-up path no longer
      // repairs a body that missed writes while its range was in flight.
      if (mark.writtenTurns !== null) {
        const active = writingTurnId();
        for (const turn of mark.writtenTurns) {
          if (turn === active || !rangeSeatsActiveTurn(response, turn))
            continue;
          if (!canReconcileWrittenInterview(response, turn))
            return "finished-turn";
        }
      }
      return mark.partialRewrites !== null &&
        partialRewriteMatcher(
          get().transcriptWindow,
          mark.partialRewrites,
        )(response)
        ? "partial-rewrite"
        : null;
    };

    /** Did the request's own evidence rule on the answer's rows one by one? */
    const isRowVerdict = (reason: string | null): boolean =>
      reason === "updated" ||
      reason === "indexed-record" ||
      reason === "finished-turn";

    /**
     * The rows of a rejected answer that nothing rules out, or `null`.
     *
     * Read while the request is still tracked. A reindex, a lost request and a
     * partial index leave no row to judge by, so those keep the whole verdict.
     */
    const currentPartOfRejected = (
      response: OpenChatRangeResponse,
      reason: string,
    ): OpenChatRangeResponse | null => {
      if (!isRowVerdict(reason)) return null;
      const { requestId } = response;
      const rewritten = recovery.range(requestId)?.superseded;
      const mark = hydrationRequestMarks.get(requestId);
      if (
        rewritten === undefined ||
        rewritten === "all" ||
        mark === undefined ||
        mark.partialRewrites !== null
      )
        return null;
      const writing = writingTurnId();
      return currentRangePart(get().transcriptWindow, response, {
        rewritten,
        mayPredateWrite: (message) =>
          recovery.rangeRecordBodiesAreStale(requestId, [message]) ||
          (message.role === "assistant" &&
            assistantTurnKey(message) !== writing &&
            mark.writtenTurns?.has(assistantTurnKey(message)) === true),
        writingTurnId: writing,
        servedRowsOnly: mustLimitCoverage(mark),
      });
    };

    const retireRangeAnswerMark = (response: OpenChatRangeResponse) => {
      const receivedAt = performance.now();
      const reason = rangeRejection(response);
      const current =
        reason === null ? response : currentPartOfRejected(response, reason);
      const sentUnderMark = takeHydrationRequestMark(response.requestId);
      const sentAt =
        sentUnderMark?.sentAt ?? retiredReads.get(response.requestId)?.sentAt;
      retiredReads.answered(response.requestId);
      const sendToAnswerMs =
        sentAt === undefined ? null : Math.round(receivedAt - sentAt);
      return { reason, current, sentUnderMark, sendToAnswerMs };
    };

    const rememberRangePrefix = (
      response: OpenChatRangeResponse,
      window: TranscriptWindow,
    ): void => {
      if (response.truncatedAtOrdinal === undefined) return;
      // Rows above the visible gap used up the answer. Ask for the gap alone.
      if (
        visibleTranscriptRange !== null &&
        response.fromOrdinal < visibleTranscriptRange.fromOrdinal &&
        response.truncatedAtOrdinal < visibleTranscriptRange.toOrdinal
      )
        suppressViewportReadAhead = true;
      servedPrefix = {
        epoch: window.epoch,
        rowCount: window.rowCount,
        toOrdinal: response.truncatedAtOrdinal,
      };
    };

    /**
     * What every log line about a range answer names.
     *
     * Every discarded answer is logged, at the one level the desktop log keeps
     * for the renderer. A range that never seats has no other trace: the
     * placeholder it would have filled looks exactly like one nothing has asked
     * for yet, and the loop this store shipped twice - every answer thrown
     * away, every discard minting one more request - was invisible from
     * outside until a screenshot arrived.
     */
    const rangeAnswerLogFields = (
      response: OpenChatRangeResponse,
    ): {
      readonly epicId: string;
      readonly chatId: string;
      readonly requestId: string;
      readonly epoch: number;
      readonly fromOrdinal: number;
      readonly rows: number;
      readonly activeTurnId: string | null;
    } => ({
      epicId: options.epicId,
      chatId: options.chatId,
      requestId: response.requestId,
      epoch: response.epoch,
      fromOrdinal: response.fromOrdinal,
      rows: response.rowIds.length,
      activeTurnId: get().activeTurn?.turnId ?? null,
    });

    /**
     * The complete answer `range` stands for, before anything reads it. `null`
     * is a lost answer: the request keeps its wait and ledger entry, and a
     * tracked request's connection declares nothing more.
     */
    const admitRangeAnswer = (
      range: OpenChatRangeResponse,
    ): OpenChatRangeResponse | null => {
      const read =
        recovery.range(range.requestId) ?? retiredReads.get(range.requestId);
      const complete = validateRangeAnswer(
        range,
        read?.declaration ?? null,
        streamClient?.heldRecordsLine() ?? null,
      );
      if (complete !== null) return complete;
      if (read !== undefined) heldRecordsStoppedAt = connectionEpoch;
      appLogger.warn(
        read === undefined
          ? "[transcript] dropped a range answer whose read is forgotten"
          : "[transcript] dropped a range answer no conforming host sends",
        rangeAnswerLogFields(range),
      );
      return null;
    };

    /**
     * May this answer install over a body the client knows is unsound?
     *
     * Every condition here is about there being a REPAIR behind the forfeit.
     * Handing the served body the seat is only acceptable because something
     * comes after it to correct what it in turn is missing; where nothing can,
     * the ordinary held-copy preference is what protects the drawn body, and
     * that is also exactly what base does.
     */
    const mayRepairUnsoundBody = (input: {
      readonly budget: {
        readonly unsound: boolean;
        readonly rounds: number;
      } | null;
      readonly turnOrdinals: readonly number[];
      readonly markIsCurrent: boolean;
      readonly deferred: boolean;
    }): boolean => {
      const { budget } = input;
      if (budget === null || !budget.unsound) return false;
      // Nothing of the turn's OWN rows to retire means no repair can follow, so
      // a forfeit here is just a worse body installed with no gap left to
      // re-request it. In a published turn, a steer alone carries the whole
      // body but cannot retire the assistant row that would own the repair.
      if (input.turnOrdinals.length === 0) return false;
      // During deferral writes are buffered. A repair requested after the
      // last write already includes it. A turn-state frame can publish the
      // turn ID in the meantime without making the held copy current.
      if (input.deferred) return input.markIsCurrent;
      // Either this answer is itself the whole truth, or another repair can
      // still follow it.
      return (
        input.markIsCurrent || budget.rounds < MAX_PROVISIONAL_CATCH_UP_ROUNDS
      );
    };

    const repairsUnconfirmedColdActiveTurn = (input: {
      readonly response: OpenChatRangeResponse;
      readonly activeTurnId: string | null;
      readonly sentUnderMark: HydrationRequestMark | undefined;
      readonly markIsCurrent: boolean;
    }): boolean => {
      const { response, activeTurnId, sentUnderMark, markIsCurrent } = input;
      if (
        activeTurnId === null ||
        !markIsCurrent ||
        sentUnderMark === undefined ||
        !rangeSeatsActiveTurn(response, activeTurnId)
      ) {
        return false;
      }
      const turnEntry = unconfirmedColdTurns.get(activeTurnId);
      if (
        turnEntry !== undefined &&
        sentUnderMark.body >= turnEntry.writeMark
      ) {
        return true;
      }
      return response.messages.some((message) => {
        if (message.role !== "assistant" || message.turnId !== activeTurnId) {
          return false;
        }
        const msgEntry = unconfirmedColdMessages.get(message.messageId);
        return (
          msgEntry !== undefined && sentUnderMark.body >= msgEntry.writeMark
        );
      });
    };

    /** An indexed repair may replace a live copy under its own current write mark. */
    const rangeHeldCopyTurn = (input: {
      readonly window: TranscriptWindow;
      readonly response: OpenChatRangeResponse;
      readonly activeTurnId: string | null;
      readonly markIsCurrent: boolean;
      readonly repairsUnsoundBody: boolean;
      readonly repairsUnconfirmedCold: boolean;
    }): string | null => {
      const {
        window,
        response,
        activeTurnId,
        markIsCurrent,
        repairsUnsoundBody,
        repairsUnconfirmedCold,
      } = input;
      if (
        repairsUnsoundBody ||
        repairsUnconfirmedCold ||
        activeTurnId === null
      ) {
        return null;
      }
      return markIsCurrent &&
        deferredWindowedSnapshot === null &&
        hasIndexedTurnBodyFence(window, activeTurnId) &&
        rangeSeatsActiveTurn(response, activeTurnId)
        ? null
        : activeTurnId;
    };

    const pruneFencedInterviewProgress = (window: TranscriptWindow): void => {
      // A digest also covers decorating events. A change there can leave the
      // decision's own block projection just as far behind.
      for (const [ordinal, evidence] of fencedInterviewProgress) {
        const entry = window.skeleton[ordinal];
        if (
          window.invalidated ||
          window.epoch !== evidence.epoch ||
          window.passiveFollowBodyFences.get(ordinal) !== evidence.rowId ||
          entry?.rowId !== evidence.rowId
        )
          fencedInterviewProgress.delete(ordinal);
      }
    };

    const interviewProgressForServe = (
      window: TranscriptWindow,
      messages: readonly OpenMessage[],
      requestProgress: RecoveryRangeEntry["interviewProgress"] | undefined,
    ): Map<string, RangeInterviewProgress> => {
      pruneFencedInterviewProgress(window);
      const progress = new Map(requestProgress);
      if (fencedInterviewProgress.size === 0) return progress;
      const records = new Set(messages.map(({ messageId }) => messageId));
      const sources = new Set(
        [...fencedInterviewProgress.values()].map(
          ({ progress: facts }) => facts,
        ),
      );
      for (const source of sources) {
        for (const [key, fact] of source) {
          if (records.has(fact.messageId))
            progress.set(
              key,
              mergeSeatedInterviewProgress(progress.get(key), fact),
            );
        }
      }
      return progress;
    };

    const retainEarlierInterviewRecords = (
      admitted: RecoveryRangeEntry["interviewProgress"],
      previous: RecoveryRangeEntry["interviewProgress"] | undefined,
    ): RecoveryRangeEntry["interviewProgress"] => {
      if (previous === undefined) return admitted;
      const missing = [...previous].filter(([key]) => !admitted.has(key));
      return missing.length === 0
        ? admitted
        : new Map([...admitted, ...missing]);
    };

    const retainFencedInterviewProgress = (input: {
      readonly window: TranscriptWindow;
      readonly rows: ReadonlySet<number>;
      readonly progress: RecoveryRangeEntry["interviewProgress"];
      readonly request: RecoveryRangeEntry | undefined;
      readonly retryRows: Set<number> | undefined;
    }): void => {
      const { window, rows, progress, request, retryRows } = input;
      pruneFencedInterviewProgress(window);
      if (rows.size === 0) return;
      const byTurn = new Map<string, Map<string, RangeInterviewProgress>>();
      for (const [key, fact] of progress) {
        const group = byTurn.get(fact.turnId);
        if (group === undefined)
          byTurn.set(fact.turnId, new Map([[key, fact]]));
        else group.set(key, fact);
      }
      const requestTurns = new Set<string>();
      for (const fact of request?.interviewProgress.values() ?? [])
        requestTurns.add(fact.turnId);
      for (const ordinal of rows) {
        const entry = window.skeleton[ordinal];
        if (
          entry === undefined ||
          window.passiveFollowBodyFences.get(ordinal) !== entry.rowId
        )
          continue;
        const turn = assistantRowTurnKey(entry.rowId);
        if (turn === null) continue;
        const group = byTurn.get(turn);
        if (group === undefined) continue;
        const previous = fencedInterviewProgress.get(ordinal);
        // A retained challenge keeps proof fenced without granting a new retry.
        if (previous !== undefined && !requestTurns.has(turn))
          retryRows?.delete(ordinal);
        fencedInterviewProgress.set(ordinal, {
          epoch: window.epoch,
          rowId: entry.rowId,
          progress: retainEarlierInterviewRecords(group, previous?.progress),
        });
      }
    };

    const retainDiscardedInterviewProgress = (
      response: OpenChatRangeResponse,
      request: RecoveryRangeEntry | undefined,
      mark: HydrationRequestMark | undefined,
    ): void => {
      const window = get().transcriptWindow;
      const written = mark?.writtenTurns ?? null;
      if (
        request === undefined ||
        request.epoch !== window.epoch ||
        window.invalidated ||
        written === null ||
        request.interviewProgress.size === 0
      )
        return;

      // These facts came from accepted seats during the read, independently
      // of the returned records that an intervening body write invalidated.
      const active = writingTurnId();
      const recordTurns = new Map<string, string>();
      for (const message of response.messages) {
        if (message.role !== "assistant") continue;
        const turn = assistantTurnKey(message);
        if (turn !== active && written.has(turn))
          recordTurns.set(message.messageId, turn);
      }
      const progress = new Map(
        [
          ...interviewProgressForServe(
            window,
            response.messages,
            request.interviewProgress,
          ),
        ].filter(([, fact]) => recordTurns.get(fact.messageId) === fact.turnId),
      );
      const rows = indexedInterviewRows(
        window,
        response,
        new Map(
          [...progress.values()].map(({ messageId, turnId }) => [
            messageId,
            turnId,
          ]),
        ),
      );
      if (rows.size === 0) return;

      const fenced = {
        ...window,
        passiveFollowBodyFences: new Map([
          ...window.passiveFollowBodyFences,
          ...rows,
        ]),
      };
      retainFencedInterviewProgress({
        window: fenced,
        rows: new Set(rows.keys()),
        progress,
        request,
        retryRows: undefined,
      });
      publishWindowedTranscript(fenced, null);
    };

    const observedRangeBodyAuthority = (
      activeTurnId: string | null,
      preferredTurnId: string | null,
      evidence: {
        readonly sentUnderMark: number | undefined;
        readonly messages: readonly OpenMessage[];
        readonly unconfirmedInterviewRows: Set<number>;
        readonly interviewFenceRows: Set<number>;
        readonly servedInterviewProgress:
          | ReadonlyMap<string, RangeInterviewProgress>
          | undefined;
      },
    ): RangeBodyAuthority | string | null => {
      const {
        sentUnderMark,
        messages,
        servedInterviewProgress,
        unconfirmedInterviewRows,
        interviewFenceRows,
      } = evidence;
      if (sentUnderMark === undefined) return preferredTurnId;
      const writtenTurns = new Set<string>();
      for (const [turnId, mark] of observedTurnWriteMarks) {
        // The active turn's catch-up rules still own its copy selection.
        if (turnId !== activeTurnId && mark > sentUnderMark)
          writtenTurns.add(turnId);
      }
      const interviewObservations: RangeInterviewObservation[] = [];
      const records = new Set(messages.map(({ messageId }) => messageId));
      for (const [messageId, settlements] of observedInterviewSettlements) {
        const servesRecord = records.has(messageId);
        for (const observation of settlements.values()) {
          if (
            observation.mark > sentUnderMark ||
            (servesRecord && observation.awaitingBody)
          )
            interviewObservations.push(observation);
        }
      }
      return {
        activeTurnId: preferredTurnId,
        writtenTurns,
        interviewObservations,
        unconfirmedInterviewRows,
        interviewFenceRows,
        servedInterviewProgress:
          servedInterviewProgress === undefined
            ? []
            : [...servedInterviewProgress.values()],
      };
    };

    const addSeatedLiveInterviewProgress = (
      window: TranscriptWindow,
      beforeClock: number,
      authority: InterviewSeatAuthority | string | null,
      progress: Map<string, RangeInterviewProgress>,
    ): void => {
      if (
        authority === null ||
        typeof authority !== "object" ||
        authority.interviewFenceRows.size === 0
      )
        return;
      // A live observation can retire with older requests while its body
      // still needs confirmation. Carry decisions for durable records this
      // serve actually seated.
      for (const observation of authority.interviewObservations) {
        if (isTransientLiveAssistantMessageId(observation.messageId)) continue;
        const entry = window.records.messages.get(observation.messageId);
        if (
          entry === undefined ||
          entry.servedAt <= beforeClock ||
          entry.record.role !== "assistant" ||
          assistantTurnKey(entry.record) !== observation.turnId
        )
          continue;
        const fact = observedInterviewProgress(observation);
        const key = interviewProgressKey(fact);
        progress.set(
          key,
          mergeSeatedInterviewProgress(progress.get(key), fact),
        );
      }
    };

    // A deferred snapshot can already have a running turn while the
    // published state still lacks it. Even a retry with the full index
    // must not extend that turn's coverage beyond the rows served.
    const mustLimitCoverage = (
      mark: HydrationRequestMark | undefined,
    ): boolean =>
      !mark?.completeIndex ||
      (deferredWindowedSnapshotAux?.activeTurn ?? null) !== null;

    const rangeWritesBeforeSeat = (
      current: boolean,
      response: OpenChatRangeResponse,
    ): ReadonlyMap<string, number> | null =>
      current || !response.incompleteRowIds?.length
        ? null
        : new Map(observedTurnWriteMarks);

    const limitRangeAuthority = (
      authority: RangeBodyAuthority | string | null,
      limit: boolean,
    ): RangeBodyAuthority | string | null =>
      typeof authority === "object" && authority !== null
        ? { ...authority, servedOnly: limit }
        : authority;

    /**
     * Seat one non-stale `range` answer, logging the two ways the fold can
     * still refuse it, and re-ask for a body that predates a dropped write.
     */
    const seatRangeAnswer = (
      response: OpenChatRangeResponse,
      request: RecoveryRangeEntry | undefined,
      /**
       * The write mark this answer's request was sent under, or `undefined` for
       * a request nothing recorded - a cap-evicted or boundary-abandoned id,
       * whose answer the ledger has already refused.
       */
      sentUnderMark: HydrationRequestMark | undefined,
      unconfirmedInterviewRows: Set<number>,
    ): TranscriptWindow => {
      // The deferred turn owns the repair even before publication.
      // Only the published turn can prefer a copy updated by live deltas.
      const activeTurnIdBeforeFlush = writingTurnId();
      // Forfeiting the held copy's authority is only ever worth it because a
      // repair is in play: the served body may be older than what is on screen,
      // and what makes that acceptable is either that THIS answer is the repair,
      // or that one can still follow it. An old answer arriving once neither
      // holds would replace the best body the client has with a worse one and
      // nothing would put it back, so past that point the ordinary held-copy
      // preference protects what is drawn - while the exhausted budget is still
      // retained, so nothing restarts the rounds.
      //
      // The first disjunct is not redundant, and leaving it out broke the LAST
      // repair of every episode. Rounds are charged when a request is SENT, so
      // by the time the third one's own answer arrives the budget already reads
      // as spent; asking "may I authorise another" there rejected the very body
      // that repair had been authorised to fetch and certified the torn copy in
      // its place. Asking instead whether THIS answer saw no write in flight
      // gets that case right, and is strictly better than a "was this the
      // repair" stamp would be: an authorised repair that a write DID overtake
      // is not preferred either, so the newer text on screen survives it.
      const markIsCurrent = sentUnderMark?.write === activeTurnWriteMark;
      const writesBeforeSeat = rangeWritesBeforeSeat(markIsCurrent, response);
      // The rows this answer could retire, decided before the seat because the
      // forfeit below depends on it.
      const turnOrdinals = activeTurnOrdinalsOf(
        response,
        activeTurnIdBeforeFlush,
        deferredWindowedSnapshot !== null,
      );
      const repairsUnsoundBody = mayRepairUnsoundBody({
        budget:
          activeTurnIdBeforeFlush === null
            ? null
            : budgetForTurn(activeTurnIdBeforeFlush),
        turnOrdinals,
        markIsCurrent,
        deferred: deferredWindowedSnapshot !== null,
      });
      // Drain the coalescing buffer BEFORE seating, as the snapshot path does,
      // so the window this answer folds into is what the client has actually
      // received rather than what the flush coordinator has got round to
      // applying. Any seat that hands the served body the row - the repair
      // arm, or a held copy the served one is ahead of - would otherwise have
      // a delta still in the buffer applied on top of a body the host had
      // ALREADY applied it to: a block twice, and a `blocksVersion` ahead of
      // the host's that refuses every later serve of the row. Drained first,
      // a served body that covers the deltas ties the held copy, and an older
      // one is behind it and kept out by the held-copy rules. The mark cannot
      // see the gap either, since it counts a write when the frame arrives.
      //
      // Reconcile buffered deltas against `response.messages` BEFORE seating so
      // matching held rows absorb their writes prior to comparison, cold rows
      // seated here cannot replay covered writes, and unrelated deferred writes
      // never spill into another published turn.
      drainBufferedDeltasBeforeSeat(response.messages);
      const before = get().transcriptWindow;
      const activeTurnId = get().activeTurn?.turnId ?? null;
      const servedInterviewProgress = interviewProgressForServe(
        before,
        response.messages,
        request?.interviewProgress,
      );
      const interviewFenceRows = new Set<number>();
      const repairsUnconfirmedCold = repairsUnconfirmedColdActiveTurn({
        response,
        activeTurnId,
        sentUnderMark,
        markIsCurrent,
      });
      const authority = observedRangeBodyAuthority(
        activeTurnId,
        rangeHeldCopyTurn({
          window: before,
          response,
          activeTurnId,
          markIsCurrent,
          repairsUnsoundBody,
          repairsUnconfirmedCold,
        }),
        {
          sentUnderMark: sentUnderMark?.body,
          messages: response.messages,
          unconfirmedInterviewRows,
          interviewFenceRows,
          servedInterviewProgress,
        },
      );
      const folded = applyRangeResponse(
        before,
        response,
        limitRangeAuthority(
          authority,
          repairsUnsoundBody || mustLimitCoverage(sentUnderMark),
        ),
        imageWitnesses,
      );
      const seated =
        writesBeforeSeat === null
          ? folded
          : withholdOvertakenUnavailableProof(
              before,
              folded,
              response,
              (turnId) =>
                turnId === null ||
                sentUnderMark === undefined ||
                (writesBeforeSeat.get(turnId) ?? 0) > sentUnderMark.body,
            );
      if (seated === before) {
        // The fold returns its input by identity on an empty answer, which
        // seats no row.
        appLogger.warn("[transcript] discarded a range answer unseated", {
          ...rangeAnswerLogFields(response),
          windowEpoch: before.epoch,
        });
        return seated;
      }
      if (!before.invalidated && seated.invalidated) {
        appLogger.warn(
          response.epoch > before.epoch
            ? "[transcript] discarded a range answer from ahead of the window; a reindex was missed, index voided"
            : "[transcript] discarded a range answer that contradicted the skeleton; index voided",
          { ...rangeAnswerLogFields(response), windowEpoch: before.epoch },
        );
        return seated;
      }
      addSeatedLiveInterviewProgress(
        seated,
        before.clock,
        authority,
        servedInterviewProgress,
      );
      retainFencedInterviewProgress({
        window: seated,
        rows: interviewFenceRows,
        progress: servedInterviewProgress,
        request,
        retryRows: unconfirmedInterviewRows,
      });
      chargeDeferredUnconfirmedColdWrites(response, sentUnderMark);
      const caughtUp = settleActiveTurnCatchUp({
        response,
        before,
        seated,
        activeTurnId: writingTurnId(),
        markIsCurrent,
        turnOrdinals,
      });
      return settleUnconfirmedColdRangeWrites({
        response,
        before,
        seated: caughtUp,
        sentUnderMark,
        markIsCurrent,
      });
    };

    /**
     * Decide what the answer just seated leaves owed for the streaming turn:
     * nothing, or another catch-up.
     *
     * Split out of {@link seatRangeAnswer} for the complexity budget, and the
     * split falls where the two halves genuinely differ - above is "did this
     * answer seat at all", here is "is what it seated the whole of the turn".
     */
    const settleActiveTurnCatchUp = (input: {
      readonly response: OpenChatRangeResponse;
      /** The window the answer was applied to. */
      readonly before: TranscriptWindow;
      readonly seated: TranscriptWindow;
      readonly activeTurnId: string | null;
      /** No write was observed between this answer's request and its arrival. */
      readonly markIsCurrent: boolean;
      /** The active turn's own rows among the ones this answer served. */
      readonly turnOrdinals: readonly number[];
    }): TranscriptWindow => {
      const {
        response,
        before,
        seated,
        activeTurnId,
        markIsCurrent,
        turnOrdinals,
      } = input;
      // The turn's RECORDS are what a write staled, so records are what this
      // asks about. Scrollback from the same era is current and must not be
      // re-fetched; a sibling row of the turn is stale even though the echo
      // named a different ordinal. And "seats" rather than "carries": a row the
      // host declared incomplete takes its whole turn out of the fold, so an
      // answer that carries the turn and withholds it has installed nothing -
      // reading the raw records there retired a COMPLETE historical row served
      // in the same answer and asked for it again, discarding valid hydration
      // to chase a body that never seated.
      if (activeTurnId === null) return seated;
      if (!rangeSeatsActiveTurn(response, activeTurnId)) return seated;
      const budget = budgetForTurn(activeTurnId);
      // Nothing is owed for a turn whose held copy is sound: the deltas have
      // been landing on it, so it is already what the host would serve, and the
      // active arm of the fold kept it over this answer for exactly that reason.
      if (!budget.unsound) return seated;
      // Closing the gap takes BOTH halves, and each rules out a different way
      // of being wrong.
      //
      // The mark answers "did any write happen between this request going out
      // and its answer coming back". If none did, the answer carries every
      // write up to its slice and the client has applied every write since, so
      // together they are the turn. It is per-ANSWER provenance, which is what
      // makes it hold when several answers are outstanding at once: a shared
      // "has the body changed since the last seat" baseline cannot, because the
      // first answer to install resets it and the next then reads "unchanged"
      // and discharges the obligation with the write still missing.
      //
      // But a mark describes the ANSWER, and the answer is not necessarily what
      // the window ended up holding - the fold can substitute a held copy for
      // the served one. Certifying on the mark alone then declared the row
      // current while the body on screen was the torn one this answer had been
      // sent to replace. So the records have to have actually landed.
      const closesTheGap =
        markIsCurrent &&
        rangeRecordsInstalled(before, seated, response.messages, activeTurnId);
      if (closesTheGap) {
        catchUpBudget = { ...budget, turnId: activeTurnId, unsound: false };
        // And the demotion that never became a request is cancelled with it.
        // Left standing, the next request to cover these rows - a plain
        // re-visit, once the turn is sound again - would be charged as a repair
        // for a turn that no longer owes one.
        pendingCatchUp = null;
        return seated;
      }
      if (budget.rounds >= MAX_PROVISIONAL_CATCH_UP_ROUNDS) {
        // Writes have overtaken every catch-up actually sent. Keep what is on
        // screen and stop: the completion rebase re-seats the turn from the
        // host, and a request per round trip for the rest of a long turn is a
        // worse failure than a body that repairs late.
        //
        // The exhausted budget is KEPT, not forgotten. Dropping it let a late
        // answer - one that predated the write and had been in flight through
        // the whole episode - find a fresh budget and start the rounds over,
        // which is the cap failing to be a cap.
        appLogger.warn(
          "[transcript] giving up on catching a streaming row up; leaving it to the completion rebase",
          { ...rangeAnswerLogFields(response), rounds: budget.rounds },
        );
        pendingCatchUp = null;
        return seated;
      }
      // The ACTIVE TURN's rows only, widened to the turn inside
      // `refreshSeatedRows`: a slice and its steer siblings share the records
      // that went stale, so retiring one without the others would leave the
      // same trailing body drawn under a neighbouring ordinal. A settled row
      // served in the same answer is not retired and is not repair work -
      // taking every ordinal the answer happened to carry threw away a complete
      // historical row's hydration, and then let a later visit to that row be
      // charged against the streaming row's repair budget. The seat stays
      // rendered - the stale tier still draws - and the gap it opens is what
      // the planner turns back into a request.
      const refreshed = refreshSeatedRows(seated, turnOrdinals);
      if (refreshed === seated) return seated;
      // Asking for the re-plan, not charging for it. The budget moves only if
      // this turns into a request on the wire - see the mint in
      // `requestPlannedHydration`.
      catchUpBudget = { ...budget, turnId: activeTurnId };
      pendingCatchUp = { turnId: activeTurnId, ordinals: turnOrdinals };
      appLogger.info(
        "[transcript] re-asking for a range answer that predates a write",
        {
          ...rangeAnswerLogFields(response),
          // Which half of the gap test refused it: `false` means a write was
          // observed while it was in flight, `true` means the fold kept a held
          // copy over the one it served.
          markIsCurrent,
          activeTurnWriteMark,
          rounds: budget.rounds,
        },
      );
      return refreshed;
    };

    const olderHistoryReadRows = (
      previous: OrdinalRange | null,
      next: OrdinalRange | null,
      rowCount: number,
    ): number => {
      if (
        next === null ||
        previous === null ||
        next.fromOrdinal >= previous.fromOrdinal ||
        next.toOrdinal <= previous.fromOrdinal ||
        next.toOrdinal > previous.toOrdinal
      )
        return 0;
      // Collapsing bot rows can expose more history at a stationary
      // lower edge. Keep that first buffer small until both edges move,
      // and skip it while a turn is writing at the live tail.
      if (next.toOrdinal === previous.toOrdinal) {
        return writingTurnId() !== null && next.toOrdinal >= rowCount
          ? 0
          : EAGER_TAIL_ROW_COUNT;
      }
      return Math.min(
        MAX_HISTORY_READ_ROWS,
        Math.max(
          MIN_MOVING_HISTORY_READ_ROWS,
          (previous.fromOrdinal - next.fromOrdinal) * HISTORY_READ_STEPS,
        ),
      );
    };

    const replanStandingHolds = (): void => {
      const state = get();
      const readerSettling =
        state.readerHeldOrdinals.length > 0 &&
        armViewportSettle(performance.now());
      if (
        state.heldReadOrdinals.length > 0 ||
        (state.readerHeldOrdinals.length > 0 && !readerSettling)
      )
        requestPlannedHydration();
    };

    /** {@link ChatSessionState.reportVisibleTranscriptRange}'s implementation;
     *  hoisted beside the planner it drives rather than defined inline in the
     *  state object two thousand lines below. */
    const applyVisibleTranscriptRange = (range: OrdinalRange | null): void => {
      const unchanged =
        (range === null && visibleTranscriptRange === null) ||
        (range !== null &&
          visibleTranscriptRange !== null &&
          range.fromOrdinal === visibleTranscriptRange.fromOrdinal &&
          range.toOrdinal === visibleTranscriptRange.toOrdinal);
      if (unchanged) return;
      const transcript = get().transcriptWindow;
      olderReadRows = olderHistoryReadRows(
        visibleTranscriptRange,
        range,
        transcript.rowCount,
      );
      visibleTranscriptRange = range;
      // Off the windowed line the value is recorded (the line can be
      // negotiated by a later reconnect) but nothing here could mean anything
      // yet.
      if (!windowedLine || disposed) return;
      suppressViewportReadAhead = false;
      // Warm the LRU for what the reader is looking at BEFORE planning. An
      // already-hydrated visible span plans no fetch, so this report is the
      // only event that ever re-touches it - without it, returning to old
      // scrollback leaves it "coldest" for the next eviction even while it is
      // on screen.
      //
      // A `null` report reaches this too, and must: it warms nothing, but the
      // window RETAINS the range to protect the carry the reader is on, and a
      // retained one would go on exempting spans they have scrolled away from.
      const touched = touchTranscriptRange(transcript, range);
      if (touched !== transcript) set({ transcriptWindow: touched });
      clearViewportSettle();
      // What `null` does only CLEAR is the standing obligation - there is
      // nothing to fetch for "no placed row visible".
      if (range === null) {
        clearUpcomingRead();
        replanStandingHolds();
        return;
      }
      // Sending each intermediate span can evict the declarations needed
      // to use replies already on the wire. Replan from the latest report.
      armViewportSettle(performance.now());
      requestPlannedHydration();
    };

    /**
     * Re-point `messages`/`events` at what the window now holds.
     *
     * The steady-state path for every windowed frame that changes hydration
     * without being authoritative about anything else.
     */
    const commitChatWindowBudget = (window: TranscriptWindow): void => {
      recencyStamp = memory.stampChatRecency();
      memory.chatWindows.settle(
        memory.accountant,
        holderId,
        chatSessionEstimatedHeapBytes(window, chatSlicesOf(get())) +
          ownedStateAccount.size().estimatedHeapBytes,
      );
      memory.accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
    };

    const legacyTranscriptChargeBytes = (state: ChatSessionState): number =>
      legacyTranscriptResidencyBytes(state.messages, state.events) +
      chatWholeSetSliceBytes(chatSlicesOf(state)) +
      CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
      (state.messages.length + state.events.length) *
        CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES +
      ownedStateAccount.size().estimatedHeapBytes;

    const commitLegacyTranscriptBudget = (): void => {
      recencyStamp = memory.stampChatRecency();
      memory.chatWindows.settle(
        memory.accountant,
        holderId,
        legacyTranscriptChargeBytes(get()),
      );
      memory.accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
    };

    /**
     * Re-settle after a WHOLE-SET slice moved while the transcript did not.
     *
     * Both charge formulas fold {@link chatSlicesOf}'s six slices in, but only
     * the transcript paths used to re-settle. An auxiliary frame - managed
     * commands, the queue, an approval, an interview, background items - wrote
     * its slice into the store and left the accountant holding the previous
     * figure, so that growth sat outside the process-wide chat budget until
     * some unrelated transcript frame happened to arrive and recompute it.
     *
     * Picks the arm the same way the accountant's own `evict` does, off
     * `windowedLine`, so the two can never disagree about what this holder is
     * charged for.
     *
     * Deliberately does NOT stamp recency, unlike the two commits above.
     * Recency orders LRU eviction, and a frame arriving is not evidence anyone
     * is READING this chat; stamping here would quietly reorder eviction as a
     * side effect of an accounting fix.
     */
    const commitWholeSetSliceBudget = (): void => {
      if (disposed) return;
      const state = get();
      memory.chatWindows.settle(
        memory.accountant,
        holderId,
        windowedLine
          ? chatSessionEstimatedHeapBytes(
              state.transcriptWindow,
              chatSlicesOf(state),
            ) + ownedStateAccount.size().estimatedHeapBytes
          : legacyTranscriptChargeBytes(state),
      );
      memory.accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
    };
    settleOwnedStateBudget = commitWholeSetSliceBudget;

    /**
     * Account again for the queue edits no ack will ever answer, from what the
     * host shows NOW.
     *
     * A reconnect that could not settle an edit leaves its record unconfirmed
     * rather than guessing. This is where the later evidence reaches it: a
     * queue change that shows the edited text on the row (a host that was
     * still installing the edit when the connection dropped), or a transcript
     * body arriving - loaded on the windowed line, accepted on the legacy one -
     * that shows what the prompt ran as. The snapshot handler does the same
     * accounting itself, inside its own update.
     *
     * A no-op without such a record, which is every chat almost all the time.
     */
    const reviewUnconfirmedQueueEdits = (): void => {
      if (disposed || !hasUnconfirmedQueueEdit(get().queueEditRecords)) return;
      const state = get();
      const fold = accountForQueueEdits({
        mainOwnsDraft: desktopLandingSends(),
        records: state.queueEditRecords,
        sweptActionIds: NO_SWEPT_ACTION_IDS,
        evidence: queueEditEvidence({
          queue: state.queue,
          messages: state.messages,
        }),
      });
      if (fold.records === state.queueEditRecords) return;
      forgetReturnedQueueEditBlobAcks(options.hostId, fold.settlements);
      set((current) => ({
        queueEditRecords: fold.records,
        ...withQueueEditSettlements(
          {
            failedSendRestoration: current.failedSendRestoration,
            errorNotices: current.errorNotices,
            lastCopyPrompts: current.lastCopyPrompts,
          },
          fold.settlements,
          current.deliveredNoticeActionIds,
          lineBreakNotices,
        ),
      }));
      returnReconciledQueueEdits(fold.settlements);
    };

    const withholdWrittenTurnUnavailableProof = (turnId: string): void => {
      if (!windowedLine) return;
      const previous = get().transcriptWindow;
      const next = withholdUnavailableProofForTurn(previous, turnId);
      if (next !== previous) set({ transcriptWindow: next });
    };

    const publishWindowedTranscript = (
      window: TranscriptWindow,
      // How the rows got here, when that is something a consumer has to know.
      // `null` for the ordinary frames, which say nothing beyond "this is what
      // the window holds now"; a range response passes its counter bump so the
      // rows and their provenance land in ONE `set`.
      provenance: Pick<ChatSessionState, "transcriptHydrationSequence"> | null,
    ): void => {
      const previousWindow = get().transcriptWindow;
      pruneFencedInterviewProgress(window);
      const records = hydratedRecords(window);
      noteQueueEditContent(records.messages, null);
      set({
        transcriptWindow: window,
        messages: records.messages,
        events: records.events,
        transcriptRowContext: records.rowContext,
        ...(provenance ?? {}),
      });
      commitChatWindowBudget(window);
      reviewUnconfirmedQueueEdits();
      if (
        window.skeletonComplete &&
        !window.invalidated &&
        (!previousWindow.skeletonComplete || previousWindow.invalidated)
      )
        reviewResumedDraftTakes();
    };

    memory.chatWindows.attach({
      holderId,
      touchedAt: () => recencyStamp,
      evict: (overBytes) => {
        const state = get();
        if (!windowedLine) {
          const transcriptBytes = legacyTranscriptResidencyBytes(
            state.messages,
            state.events,
          );
          const transcriptEstimatedBytes =
            transcriptBytes +
            (state.messages.length + state.events.length) *
              CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES;
          const requiredBytes =
            chatWholeSetSliceBytes(chatSlicesOf(state)) +
            CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
            ownedStateAccount.size().estimatedHeapBytes;
          // No ordinal/range exists on the legacy line, so this transcript is
          // the sole recoverable copy rather than an evictable window.
          memory.chatWindows.settle(
            memory.accountant,
            holderId,
            transcriptBytes +
              chatWholeSetSliceBytes(chatSlicesOf(state)) +
              CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
              (state.messages.length + state.events.length) *
                CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES +
              ownedStateAccount.size().estimatedHeapBytes,
          );
          return {
            reclaimedBytes: 0,
            protectedBytesByKind: [
              ...(transcriptEstimatedBytes === 0
                ? []
                : [
                    {
                      kind: "sole-copy" as const,
                      bytes: transcriptEstimatedBytes,
                    },
                  ]),
              { kind: "required" as const, bytes: requiredBytes },
            ],
          };
        }
        const current = estimatedTranscriptWindowBytes(state.transcriptWindow);
        const { window, outcome } = evictChatWindowForAccountant(
          state.transcriptWindow,
          Math.max(0, current - overBytes),
          visibleTranscriptRange,
          requiredHydrationOrdinalsOf(state).protectedOrdinals,
        );
        if (window !== state.transcriptWindow) {
          publishWindowedTranscript(window, null);
        }
        memory.chatWindows.settle(
          memory.accountant,
          holderId,
          chatSessionEstimatedHeapBytes(window, chatSlicesOf(get())) +
            ownedStateAccount.size().estimatedHeapBytes,
        );
        const requiredBytes =
          chatWholeSetSliceBytes(chatSlicesOf(get())) +
          CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
          ownedStateAccount.size().estimatedHeapBytes;
        return {
          ...outcome,
          protectedBytesByKind: [
            ...outcome.protectedBytesByKind,
            { kind: "required", bytes: requiredBytes },
          ],
        };
      },
    });

    /**
     * Route a record that arrived with no ordinal into the window.
     *
     * The append half of "state.messages is DERIVED on this line". An applier
     * that appended to the published array instead would have its work erased
     * by the very next windowed frame - a skeleton chunk, an index delta, a
     * range - because that array is rebuilt from the window each time. The
     * legacy line has the same shape and does not notice, because there the only
     * rebuild is a snapshot, which carries the record anyway.
     *
     * {@link rewriteMessageInPlace} is the same rule for a record that already
     * HAS an ordinal.
     */
    const takeLiveRecords = (input: {
      readonly messages: readonly OpenMessage[];
      readonly events: readonly OpenChatEvent[];
    }): void => {
      publishWindowedTranscript(
        appendLiveRecords(get().transcriptWindow, input),
        null,
      );
    };

    const interviewWriteOvertookRange = (
      response: OpenChatRangeResponse,
      turnId: string,
      sentUnderMark: number,
    ): boolean => {
      const provisionalId = transientLiveAssistantMessageId(turnId);
      const recordIds = response.messages.flatMap((message) =>
        message.role === "assistant" && assistantTurnKey(message) === turnId
          ? [message.messageId]
          : [],
      );
      for (const id of [...recordIds, provisionalId]) {
        const settlements = observedInterviewSettlements.get(id);
        if (settlements === undefined) continue;
        for (const settlement of settlements.values()) {
          if (settlement.mark > sentUnderMark) return true;
        }
      }
      return false;
    };

    const rememberLiveDecisionAtFences = (
      window: TranscriptWindow,
      observation: RangeInterviewObservation,
    ): void => {
      pruneFencedInterviewProgress(window);
      const fact = observedInterviewProgress(observation);
      const key = interviewProgressKey(fact);
      for (const [ordinal, rowId] of window.passiveFollowBodyFences) {
        if (
          window.skeleton[ordinal]?.rowId !== rowId ||
          assistantRowTurnKey(rowId) !== fact.turnId
        )
          continue;
        const progress = new Map(
          fencedInterviewProgress.get(ordinal)?.progress,
        );
        progress.set(
          key,
          mergeSeatedInterviewProgress(progress.get(key), fact),
        );
        fencedInterviewProgress.set(ordinal, {
          epoch: window.epoch,
          rowId,
          progress,
        });
      }
    };

    const rememberInterviewObservation = (
      observation: RangeInterviewObservation,
      awaitingBody: boolean,
    ): void => {
      let settlements = observedInterviewSettlements.get(observation.messageId);
      if (settlements === undefined) {
        settlements = new Map();
        observedInterviewSettlements.set(observation.messageId, settlements);
      }
      settlements.set(observation.block.blockId, {
        ...observation,
        awaitingBody,
        mark: ++bodyWriteMark,
      });
    };

    const rememberInterviewSettlement = (
      message: {
        readonly messageId: string;
        readonly turnId: string;
        readonly blocks: readonly OpenContentBlock[];
      },
      frame: InterviewLifecycleProjection,
      window: TranscriptWindow | null,
    ): void => {
      const hasRead = hydrationRequestMarks.size > 0;
      const servedAt = window?.records.messages.get(
        message.messageId,
      )?.servedAt;
      // A carried record from a prior epoch may still be visible when the
      // live event arrives. Only a serve in this epoch establishes its owner.
      if (
        window !== null &&
        servedAt !== undefined &&
        servedAt <= window.epochStartedAfter
      )
        return;
      const awaitingBody =
        window !== null && (!window.invalidated || servedAt !== undefined);
      // A host publication can lag the live decision even on a quiet transcript.
      if (!hasRead && !awaitingBody) return;
      setObservedInterviewEpoch(window?.epoch ?? get().transcriptWindow.epoch);
      const block = message.blocks.findLast(
        (candidate): candidate is InterviewBlock =>
          candidate.type === "interview" &&
          candidate.blockId === frame.blockId &&
          (candidate.settlement?.settlementId ?? null) === frame.settlementId &&
          (candidate.status === "completed" || candidate.status === "errored"),
      );
      if (block === undefined) return;
      const observation: RangeInterviewObservation = {
        messageId: message.messageId,
        turnId: message.turnId,
        block,
        reusedBlockId: interviewBlockIdIsRepeated(
          message.blocks,
          block.blockId,
        ),
        resolvedAt: frame.resolvedAt,
      };
      if (awaitingBody && window.passiveFollowBodyFences.size > 0)
        rememberLiveDecisionAtFences(window, observation);
      rememberInterviewObservation(observation, awaitingBody);
    };

    const updateObservedInterviewProgress = (
      record: OpenMessage,
      observations: Map<string, ObservedInterviewSettlement>,
    ): void => {
      if (record.role !== "assistant") return;
      const turnId = assistantTurnKey(record);
      for (const previous of observations.values()) {
        if (previous.turnId !== turnId) continue;
        const blockId = previous.block.blockId;
        const reusedBlockId =
          previous.reusedBlockId ||
          interviewBlockIdIsRepeated(record.blocks, blockId);
        if (reusedBlockId !== previous.reusedBlockId)
          observations.set(blockId, { ...previous, reusedBlockId });
        const block = matchingRangeInterview(
          record,
          previous.block,
          !reusedBlockId,
        );
        if (
          block === undefined ||
          !isInterviewBlockSettled(block) ||
          (reusedBlockId &&
            (block.settlement === null ||
              !jsonValuesEqual(previous.block.settlement, block.settlement))) ||
          jsonValuesEqual(previous.block, block)
        )
          continue;
        observations.set(blockId, {
          ...previous,
          block,
          reusedBlockId,
          mark: ++bodyWriteMark,
          resolvedAt:
            previous.block.settlement?.settlementId ===
            block.settlement?.settlementId
              ? previous.resolvedAt
              : null,
        });
      }
    };

    const confirmObservedInterviewBodies = (
      wire: OpenMessage,
      installed: OpenMessage,
      observations: Map<string, ObservedInterviewSettlement>,
    ): void => {
      updateObservedInterviewProgress(installed, observations);
      for (const [blockId, observation] of observations) {
        // A copy rewritten with local evidence is not confirmation from the host.
        if (
          observation.awaitingBody &&
          interviewBodyConfirms(wire, observation) &&
          interviewBodyConfirms(installed, observation)
        )
          observations.set(blockId, { ...observation, awaitingBody: false });
      }
    };

    const rememberSeatedInterviewProgress = (
      response: Pick<
        OpenChatRangeResponse,
        "fromOrdinal" | "rowIds" | "messages" | "events"
      >,
      window: TranscriptWindow,
      beforeClock: number,
      onlyRecords: ReadonlySet<string> | undefined,
    ): void => {
      const hasOpenRanges = recovery.hasOpenRanges();
      if (
        window.invalidated ||
        (!hasOpenRanges && observedInterviewSettlements.size === 0)
      )
        return;
      const facts = new Map<string, readonly RangeInterviewProgress[]>();
      const turnByMessageId = new Map<string, string>();
      for (const wire of response.messages) {
        const { messageId } = wire;
        if (onlyRecords !== undefined && !onlyRecords.has(messageId)) continue;
        const entry = window.records.messages.get(messageId);
        if (
          entry === undefined ||
          entry.servedAt <= beforeClock ||
          entry.record.role !== "assistant"
        )
          continue;
        const observed = observedInterviewSettlements.get(messageId);
        if (observed !== undefined)
          confirmObservedInterviewBodies(wire, entry.record, observed);
        if (!hasOpenRanges) continue;
        const progress = seatedInterviewProgress(entry.record);
        if (progress.length === 0) continue;
        facts.set(messageId, progress);
        turnByMessageId.set(messageId, progress[0].turnId);
      }
      if (facts.size === 0) return;
      const scopes = rangeRecordScopes(window, response, turnByMessageId);
      for (const [messageId, progress] of facts) {
        const scope = scopes.get(messageId);
        if (scope === undefined) continue;
        recovery.rememberInterviewProgress({
          epoch: window.epoch,
          scope,
          skeleton: window.skeleton,
          progress,
        });
      }
    };

    /**
     * Settle an interview, on whichever line this session is on.
     *
     * The shared path for `onInterviewAnswered` and `onInterviewErrored`, which
     * differ only in the projection they build. Both used to write the
     * lifecycle result to `state.messages` alone, and on the windowed line that
     * array is DERIVED: the very next skeleton chunk, index delta, range or
     * appended event rebuilds it from `transcriptWindow` and the interview
     * block reverts to unresolved - with `pendingInterviews` already cleared,
     * so nothing re-settles it and the row stays stuck showing a question the
     * user has answered.
     *
     * A settlement that landed on the LIVE row needs no window write:
     * `liveAssistantMessage` is not a window record and both lines hold it the
     * same way.
     */
    const interviewLifecycleTranscript = (
      state: ChatSessionState,
      projection: InterviewLifecycleProjection,
    ): {
      readonly patch: Pick<
        ChatSessionState,
        "messages" | "liveAssistantMessage" | "transcriptWindow"
      >;
      readonly resolvedPendingOwner: boolean;
      readonly matchedOwner: boolean;
    } => {
      const lifecycle = withInterviewLifecycleState(
        state.messages,
        state.liveAssistantMessage,
        projection,
      );
      const usesWindow = isWindowedTranscript(state);
      const activeTurnId = state.activeTurn?.turnId;
      const live = lifecycle.liveAssistantMessage;
      if (usesWindow && live !== null && live !== state.liveAssistantMessage) {
        rememberInterviewSettlement(
          {
            messageId: transientLiveAssistantMessageId(live.turnId),
            turnId: live.turnId,
            blocks: live.blocks,
          },
          projection,
          null,
        );
        if (live.turnId === activeTurnId) noteActiveTurnWrite(live.turnId);
      }
      const rewrittenId = lifecycle.rewrittenMessageId;
      const settled =
        rewrittenId === null || !usesWindow
          ? undefined
          : lifecycle.messages.find(
              (message) => message.messageId === rewrittenId,
            );
      if (rewrittenId === null || settled === undefined) {
        return {
          patch: {
            messages: lifecycle.messages,
            liveAssistantMessage: lifecycle.liveAssistantMessage,
            transcriptWindow: state.transcriptWindow,
          },
          resolvedPendingOwner: lifecycle.resolvedPendingOwner,
          matchedOwner: lifecycle.matchedOwner,
        };
      }
      const applied = updateWindowMessage(
        state.transcriptWindow,
        rewrittenId,
        () => settled,
        imageWitnesses,
      );
      if (
        settled.role === "assistant" &&
        applied.window !== state.transcriptWindow
      ) {
        // The rewrite can evict its own stale body when settling its byte cost.
        rememberInterviewSettlement(
          {
            messageId: settled.messageId,
            turnId: assistantTurnKey(settled),
            blocks: settled.blocks,
          },
          projection,
          state.transcriptWindow,
        );
        // Persisted steers share the assistant's records. A reply overtaken
        // during streaming still goes through the active body freshness check.
        if (activeTurnId !== undefined && settled.turnId === activeTurnId)
          noteActiveTurnWrite(activeTurnId);
      }
      return {
        patch: {
          // `held: false` means the row left the window between the fold above
          // and here. Publishing the fold's array anyway would reintroduce a
          // record the window no longer holds; the host's emit-after-persist
          // invariant means the eventual re-hydration serves it settled.
          messages: applied.held
            ? hydratedRecords(applied.window).messages
            : state.messages,
          liveAssistantMessage: lifecycle.liveAssistantMessage,
          transcriptWindow: applied.window,
        },
        resolvedPendingOwner: lifecycle.resolvedPendingOwner,
        matchedOwner: lifecycle.matchedOwner,
      };
    };

    /**
     * The windowed snapshot as the shared fold expects it.
     *
     * The chat record regains its two transcript arrays - from the WINDOW, so
     * they hold what is hydrated rather than what exists - and every other
     * field maps across unchanged, because the two snapshot shapes differ in
     * exactly the transcript and the accumulated changes.
     *
     * `accumulatedFileChanges` is deliberately empty. The windowed line carries
     * SUMMARIES (a digest and counts, no before/after contents), which is a
     * different type from what this field holds; they land in
     * `accumulatedFileChangeSummaries` instead, and every surface that used to
     * read this field now reads the row model derived from whichever of the two
     * this line delivers.
     */
    const adaptWindowedSnapshot = (
      frame: ChatWindowedSnapshotFrame,
      window: TranscriptWindow,
      // The frame's aux as of NOW rather than as of when it was sent - see
      // {@link deferredWindowedSnapshotAux}. `null` for a snapshot applied on
      // arrival, which is every snapshot whose tail was already in.
      aux: DeferredWindowedSnapshotAux | null,
    ): ChatSnapshotFrame => {
      const records = hydratedRecords(window);
      const current = aux ?? deferredWindowedSnapshotAuxOf(frame.snapshot);
      return {
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: frame.epicId,
        chatId: frame.chatId,
        snapshot: {
          chat: {
            ...frame.snapshot.chat,
            messages: [...records.messages],
            events: [...records.events],
          },
          access: frame.snapshot.access,
          queue: current.queue,
          messageDelivery: current.messageDelivery,
          runStatus: current.runStatus,
          retirementHold: current.retirementHold,
          activeTurn: current.activeTurn,
          pendingApprovals: current.pendingApprovals,
          pendingInterviews: current.pendingInterviews,
          worktreeBinding: current.worktreeBinding,
          missingWorktreePaths: current.missingWorktreePaths,
          pendingFileEditApprovals: current.pendingFileEditApprovals,
          accumulatedFileChanges: [],
          backgroundItems: current.backgroundItems,
          managedCommands: current.managedCommands,
          heldUpdates: current.heldUpdates,
          portForwards: current.portForwards,
          turnInProgress: current.turnInProgress,
          sendWouldQueue: current.sendWouldQueue,
          pendingFallback: current.pendingFallback,
          pendingReturn: current.pendingReturn,
          lastFailedAttempt: current.lastFailedAttempt,
          lastFallbackOutcome: current.lastFallbackOutcome,
          thinkingTokensEstimate: current.thinkingTokensEstimate,
        },
      };
    };

    const observedSnapshotInterviews = (
      messages: readonly OpenMessage[],
      onlyUnconfirmed: boolean,
    ): readonly RangeInterviewObservation[] => {
      const observations: RangeInterviewObservation[] = [];
      if (observedInterviewSettlements.size > 0) {
        for (const message of messages) {
          const settlements = observedInterviewSettlements.get(
            message.messageId,
          );
          if (
            settlements === undefined ||
            message.role !== "assistant" ||
            isTransientLiveAssistantMessageId(message.messageId)
          )
            continue;
          const turn = assistantTurnKey(message);
          for (const observation of settlements.values()) {
            if (
              observation.turnId === turn &&
              (!onlyUnconfirmed || observation.awaitingBody)
            )
              observations.push(observation);
          }
        }
      }
      return observations;
    };

    const snapshotInterviewEvidence = (
      window: TranscriptWindow,
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
    ):
      | {
          readonly rowIds: readonly string[];
          readonly progress: Map<string, RangeInterviewProgress>;
          readonly authority: SnapshotInterviewSeatAuthority;
        }
      | undefined => {
      const { transcriptEpoch, indexRevision, tail } = snapshot;
      if (tail.rowIds === undefined) return undefined;
      const sameEpoch = window.epoch === transcriptEpoch;
      if (sameEpoch) setObservedInterviewEpoch(transcriptEpoch);
      const hasMatchingIndex =
        sameEpoch &&
        window.skeletonComplete &&
        !window.invalidated &&
        indexRevision === window.indexRevision;
      // A named body can seat while its index is being repaired. Unconfirmed
      // decisions travel with the durable owner across that gap.
      const progress = hasMatchingIndex
        ? interviewProgressForServe(window, tail.messages, undefined)
        : new Map<string, RangeInterviewProgress>();
      const provisional = window.liveMessages.filter(
        (message) =>
          message.role === "assistant" &&
          isTransientLiveAssistantMessageId(message.messageId) &&
          message.blocks.some(
            (block) =>
              block.type === "interview" && isInterviewBlockSettled(block),
          ),
      );
      const observations = sameEpoch
        ? [
            ...observedSnapshotInterviews(tail.messages, !hasMatchingIndex),
            ...provisional.flatMap((live) => {
              const settlements = observedInterviewSettlements.get(
                live.messageId,
              );
              return settlements === undefined
                ? []
                : [...settlements.values()].filter((observation) =>
                    interviewBodyConfirms(live, observation),
                  );
            }),
          ]
        : [];
      if (
        progress.size === 0 &&
        observations.length === 0 &&
        provisional.length === 0
      )
        return undefined;
      return {
        rowIds: tail.rowIds,
        progress,
        authority: {
          interviewObservations: observations,
          servedInterviewProgress: [...progress.values()],
          interviewFenceRows: new Set(),
          transferredInterviews: [],
        },
      };
    };

    const seatWindowedSnapshot = (
      before: TranscriptWindow,
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
      activeTurnId: string | null,
    ): TranscriptWindow => {
      const {
        transcriptEpoch: epoch,
        rowCount,
        indexRevision,
        tail,
      } = snapshot;
      const evidence = snapshotInterviewEvidence(before, snapshot);
      const window = applyWindowedSnapshot(
        before,
        {
          epoch,
          rowCount,
          indexRevision,
          tail,
          interviewAuthority: evidence?.authority,
        },
        activeTurnId,
        imageWitnesses,
      );
      if (evidence === undefined) {
        pruneFencedInterviewProgress(window);
        return window;
      }
      const { rowIds, progress, authority } = evidence;
      if (authority.transferredInterviews.length > 0) {
        setObservedInterviewEpoch(window.epoch);
        for (const observation of authority.transferredInterviews) {
          if (
            !observedInterviewSettlements
              .get(observation.messageId)
              ?.has(observation.block.blockId)
          )
            rememberInterviewObservation(observation, true);
        }
      }
      const observations = [
        ...authority.interviewObservations,
        ...authority.transferredInterviews,
      ];
      // The snapshot may establish the fence before the older read retires.
      addSeatedLiveInterviewProgress(
        window,
        before.clock,
        { ...authority, interviewObservations: observations },
        progress,
      );
      retainFencedInterviewProgress({
        window,
        rows: authority.interviewFenceRows,
        progress,
        request: undefined,
        retryRows: undefined,
      });
      // A current body can close its fence while older reads are still open.
      rememberSeatedInterviewProgress(
        { ...tail, rowIds: [...rowIds] },
        window,
        before.clock,
        new Set(
          [...authority.servedInterviewProgress, ...observations].map(
            ({ messageId }) => messageId,
          ),
        ),
      );
      retireObservedTurnWrites();
      return window;
    };

    const accessPublicationFromSnapshot = (snapshot: {
      readonly access: ChatAccess;
      readonly chatKind?: ChatKind | null;
      readonly personWriteRefusal?: ChatPersonWriteRefusal | null;
      readonly chatRole?: ChatRoleFact;
      readonly accessVerdict?: ChatAccessVerdict;
      readonly publication?: ChatPublicationFact;
    }): Pick<
      ChatSessionState,
      | "chatRole"
      | "accessVerdict"
      | "publication"
      | "accessVerdictEpoch"
      | "subscriberMayAct"
    > => {
      const stated = statedAccessPublication(snapshot);
      return {
        ...stated,
        subscriberMayAct: subscriberMayActAfterSnapshot(
          stated.accessVerdict,
          snapshot.access.canAct,
          get().subscriberMayAct,
        ),
      };
    };
    const statedAccessPublication = (snapshot: {
      readonly access: ChatAccess;
      readonly chatKind?: ChatKind | null;
      readonly personWriteRefusal?: ChatPersonWriteRefusal | null;
      readonly chatRole?: ChatRoleFact;
      readonly accessVerdict?: ChatAccessVerdict;
      readonly publication?: ChatPublicationFact;
    }): Pick<
      ChatSessionState,
      "chatRole" | "accessVerdict" | "publication" | "accessVerdictEpoch"
    > => {
      if (
        snapshot.chatRole !== undefined &&
        snapshot.accessVerdict !== undefined &&
        snapshot.publication !== undefined
      ) {
        return {
          chatRole: snapshot.chatRole,
          accessVerdict: snapshot.accessVerdict,
          publication: snapshot.publication,
          accessVerdictEpoch: connectionEpoch,
        };
      }
      if (streamClient?.accessPublicationProtocolSupported?.() === false) {
        return {
          ...derivePreV163AccessPublication({
            servingHostId,
            access: snapshot.access,
            personWrite: personWriteOf(snapshot),
          }),
          accessVerdictEpoch: connectionEpoch,
        };
      }
      return {
        chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
        accessVerdict: { kind: "unavailable", reason: "missing-chat-facts" },
        publication: { kind: "unavailable", reason: "missing-chat-facts" },
        accessVerdictEpoch: connectionEpoch,
      };
    };

    /**
     * Runs the shared fold if the tail is in, or holds the frame until it is.
     * The one place the wait-for-tail rule is enforced.
     *
     * `aux` is the state that must land WITH the published transcript - the
     * new window above all (see `applyAuthoritativeSnapshot`'s doc for why
     * setting it in a separate earlier `set` mis-suppresses rows). When the
     * fold runs, `aux` rides its atomic `set`; when the frame defers, `aux`
     * rides a single `set` with the window's own hydrated records.
     *
     * Those records go out on the DEFERRAL path too, and that is the point.
     * The deferral cases are a rebase (no spans) or a same-epoch snapshot whose
     * retained spans already agree with the rendered models - so publishing is
     * a no-op in the second and the whole fix in the first. A rebase moves the
     * transcript into a new coordinate space and `applyWindowedSnapshot`
     * returns an empty window for it; leaving `messages`/`events` alone there
     * keeps the PREVIOUS epoch's rows on screen, where the row merge reads them
     * as unplaced rows of the new space. If the tail that would replace them is
     * slow or lost, the reader keeps seeing a transcript that no longer exists.
     */
    const applyOrDeferWindowedSnapshot = (
      frame: ChatWindowedSnapshotFrame,
      window: TranscriptWindow,
      proof: SnapshotProof | null,
      aux: Partial<ChatSessionState>,
    ): void => {
      if (!isTailHydrated(window)) {
        const records = hydratedRecords(window);
        noteQueueEditContent(records.messages, null);
        // D215: the OUTCOME is seated immediately, alone among the four
        // fallback DTOs, and the asymmetry is deliberate.
        //
        // The other three are transcript-coupled CARD state: publishing them a
        // beat early makes the row merge read a real row as renderer-suppressed
        // (see `applyAuthoritativeSnapshot`'s doc). An outcome has no such
        // coupling - it is a fact about an incident, not a row - and it has a
        // consumer that must speak it exactly once. Holding it costs an
        // announcement outright, because `appendFallbackNoticeBlock` publishes
        // a SNAPSHOT and guarantees no later `turnStateChanged`: there is no
        // second carrier to rescue a deferred snapshot-only outcome.
        //
        // Read the HELD aux, never `frame.snapshot`. This branch re-runs on
        // every range response that does not complete the tail, and the stash
        // below is guarded on the frame being NEW - so on re-entry the held aux
        // carries the supersessions `advanceDeferredSnapshotAux` has collected
        // and the frame carries the value it arrived with. Reading the frame
        // here would re-apply a withdrawn outcome on each pass, which is the
        // exact defect the aux exists to prevent.
        const heldAux =
          frame === deferredWindowedSnapshot
            ? deferredWindowedSnapshotAux
            : null;
        const seatedAux =
          heldAux ?? deferredWindowedSnapshotAuxOf(frame.snapshot);
        // The delivery view is seated now too, and for the outcome's reason:
        // it is a fact about one message rather than about the transcript
        // the tail gates, and a withdrawal it carries must take its row off
        // screen now rather than when the tail arrives.
        const heldDelivery = latestMessageDelivery(
          get().messageDelivery,
          seatedAux.messageDelivery,
        );
        noteMessageDelivery(heldDelivery);
        set((state) => ({
          ...aux,
          messageDelivery: heldDelivery,
          retirementHold: seatedAux.retirementHold ?? null,
          ...withoutWithdrawnOpeningCopies(state, heldDelivery),
          lastFallbackOutcome: seatedAux.lastFallbackOutcome,
          messages: records.messages,
          events: records.events,
          transcriptRowContext: records.rowContext,
        }));
        // Re-entry with the frame already held keeps the supersessions
        // collected since it arrived. A straggler can replace the aux while
        // the accepted transcript's identity and connection still prove the
        // baseline once its tail is hydrated.
        if (frame !== deferredWindowedSnapshot) {
          markedWriter = null;
          deferredWindowedSnapshot = frame;
          deferredWindowedSnapshotProof =
            proof ?? deferredWindowedSnapshotProof;
          deferredWindowedSnapshotAccepted = proof !== null;
          deferredWindowedSnapshotAux = seatedAux;
        }
        return;
      }
      const superseded =
        frame === deferredWindowedSnapshot ? deferredWindowedSnapshotAux : null;
      const baselineProof = proof ?? deferredWindowedSnapshotProof;
      const accepted =
        frame === deferredWindowedSnapshot
          ? deferredWindowedSnapshotAccepted
          : proof !== null;
      forgetDeferredWindowedSnapshot();
      // The adapted snapshot's records ARE `hydratedRecords(window)`, so its
      // context has to ride the same apply. Left out, a snapshot would seat
      // rows against whatever context the previous hydration published.
      const adapted = adaptWindowedSnapshot(frame, window, superseded);
      noteQueueEditContent(adapted.snapshot.chat.messages, null);
      applyAuthoritativeSnapshot(
        adapted,
        {
          ...aux,
          transcriptRowContext: hydratedRowContext(window),
          // Straight across: absent is "not held", and it is the value that
          // clears the line.
          opencodeLineHeld: frame.snapshot.opencodeLineHeld,
        },
        // The HOST's answer, not a scan of the adapted frame: those records are
        // the hydrated subset, and a failure several user rows back is exactly
        // the shape that falls outside the inline tail.
        frame.snapshot.derived.latestAssistantAuthFailureTurnKey,
        {
          proof: baselineProof,
          accepted,
          // The records are the hydrated subset; the tail is the stretch that
          // reaches the newest row.
          tailMessageIds: new Set(
            frame.snapshot.tail.messages.map((message) => message.messageId),
          ),
          flushPendingDeltas: "after",
        },
      );
      // Any deltas retained across deferral for rows not covered by the seat
      // (or for a live unmaterialized turn whose `activeTurn` just published)
      // now fold against the published window and active turn.
      flushBlockDeltas();
    };

    const evictAroundReader = (seated: TranscriptWindow): TranscriptWindow =>
      evictTranscriptWindowToBudget(
        seated,
        TRANSCRIPT_WINDOW_MAX_BYTES,
        // What the reader is looking at is never evicted - see the
        // function's own doc for the oversized-row re-fetch loop this
        // forecloses.
        visibleTranscriptRange,
        // And the row a pending question lives on, which is re-planned with
        // no viewport to scroll away from and would loop hardest of all.
        requiredHydrationOrdinalsOf(get()).protectedOrdinals,
      );

    const publishSeatedRange = (window: TranscriptWindow): void => {
      // Rides the same `set` as the rows it describes, so no consumer can
      // observe the rows without the fact that a range delivered them.
      const hydrated = {
        transcriptHydrationSequence: get().transcriptHydrationSequence + 1,
      };
      const deferred = deferredWindowedSnapshot;
      if (deferred === null) {
        publishWindowedTranscript(window, hydrated);
        return;
      }
      // The tail this response was asked for may have arrived. The fold
      // publishes `messages`/`events` itself - with the window riding the
      // same `set` - so it replaces the steady-state publish above.
      applyOrDeferWindowedSnapshot(
        deferred,
        window,
        deferredWindowedSnapshotProof,
        { transcriptWindow: window, ...hydrated },
      );
      commitChatWindowBudget(window);
    };

    const heldAnswerLogFields = (answer: HeldRangeAnswer) => ({
      ...rangeAnswerLogFields(answer.range),
      awaited: answer.awaited,
      reason: answer.reason,
      sendToAnswerMs: answer.sendToAnswerMs,
    });

    const holdRangeAnswer = (answer: HeldRangeAnswer): void => {
      appLogger.info(
        "[transcript] held a range answer until the index is complete",
        heldAnswerLogFields(answer),
      );
      retiredReads.hold(answer);
    };

    const indexIsComplete = (): boolean => {
      const { skeletonComplete, invalidated } = get().transcriptWindow;
      return skeletonComplete && !invalidated;
    };

    /**
     * Seat the rows of an answer that the complete index proves current.
     *
     * Nothing the request recorded is used: its ordinals and its age belong to
     * an index that was replaced.
     */
    const seatProvenRows = (answer: HeldRangeAnswer): void => {
      const { part, seated, writing } = provenRangePart(
        get().transcriptWindow,
        answer.range,
        writingTurnId(),
      );
      if (part === null) {
        appLogger.warn("[transcript] discarded a range answer as stale", {
          ...heldAnswerLogFields(answer),
          seated,
          writing,
        });
        return;
      }
      appLogger.info("[transcript] kept the current part of a range answer", {
        ...rangeAnswerLogFields(part),
        served: answer.range.rowIds.length,
        reason: answer.reason,
        sendToAnswerMs: answer.sendToAnswerMs,
        seated,
        writing,
      });
      const window = evictAroundReader(
        seatRangeAnswer(part, undefined, undefined, new Set()),
      );
      waitingTriggers.observe(part.messages, false);
      publishSeatedRange(window);
    };

    /**
     * What becomes of an answer its request cannot vouch for. The rows that are
     * not seated stay unhydrated, so the caller's re-plan asks for them again:
     * a discarded row costs a round trip, a seated stale one never corrects
     * itself.
     */
    const settleUnseatedAnswer = (answer: HeldRangeAnswer): void => {
      if (isRowVerdict(answer.reason)) {
        appLogger.warn(
          "[transcript] discarded a range answer as stale",
          heldAnswerLogFields(answer),
        );
        keepServedRecords(answer.range);
      } else if (indexIsComplete()) {
        keepServedRecords(answer.range);
        seatProvenRows(answer);
      } else {
        holdRangeAnswer(answer);
        keepServedRecords(answer.range);
      }
    };

    /**
     * Runs wherever the index can become complete, so an answer seats the same
     * rows whether it lands before, during or after a rebuild.
     */
    const seatHeldAnswers = (): void => {
      if (!indexIsComplete()) return;
      const answers = retiredReads.takeHeld();
      if (answers.length === 0) return;
      for (const answer of answers) seatProvenRows(answer);
      settleRangeRecordCache(
        rangeRecordCache.settle(get().transcriptWindow.records),
      );
    };

    function setTriggerAccess(allowed: boolean): void {
      triggerMayAct = allowed;
      if (!allowed) waitingTriggers.clear();
    }

    function noteTriggerSnapshot(
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
      epoch: number,
      accepted: boolean,
    ): void {
      if (epoch !== connectionEpoch) return;
      const { chat, access } = snapshot;
      const owner =
        chat.id === options.chatId &&
        chat.hostId === servingHostId &&
        chat.userId === access.ownerUserId
          ? access.ownerUserId
          : null;
      const allowed = access.canAct && triggerGrant(get());
      if (accepted) {
        setTriggerAccess(allowed);
        // A previously observed proposal can settle while its editor is away.
        const trackRows =
          snapshot.chatRole?.kind === "bot" ||
          waitingTriggers.hasObservedProposals;
        waitingTriggers.accept(owner, trackRows ? snapshot.tail.messages : []);
      } else if (
        !allowed &&
        owner !== null &&
        owner === waitingTriggers.ownerUserId
      ) {
        // Index revisions order the transcript only. The host can publish
        // a denial here without sending another access change.
        setTriggerAccess(false);
      }
    }

    /** What the cards' controllers take from a snapshot the store holds. */
    function noteCardSnapshot(
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
      epoch: number,
      accepted: boolean,
    ): void {
      noteTriggerSnapshot(snapshot, epoch, accepted);
      if (accepted) {
        savedSecrets.snapshot(snapshot.environmentSecretsUsable ?? null);
      }
    }

    /** Whether the ack was a card controller's, which reports it itself. */
    function acknowledgedByCard(frame: ChatActionAckFrame): boolean {
      if (frame.action === "dismissWaitingTrigger") {
        waitingTriggers.acknowledge(
          frame.clientActionId,
          frame.status === "accepted",
          frame.code,
        );
        return true;
      }
      if (!savedSecrets.acknowledge(frame)) return false;
      // The host sends a refusal's words again, as a notice of its own.
      if (frame.status === "rejected") {
        suppressNoticeAfterDispatch(frame.clientActionId);
      }
      return true;
    }

    function noteTriggerCompletion(event: OpenRuntimeEvent): void {
      if (
        event.type === "tool_call.completed" &&
        event.deferredTriggerProposal?.state === "waiting"
      ) {
        waitingTriggers.completed(event.blockId);
      }
    }

    function noteAcceptedWindowedSnapshot(
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
      accepted: boolean,
    ): SnapshotProof | null {
      if (!accepted) return null;
      // Queue evidence is complete on admission, even while the tail hydrates.
      noteQueueEditContent(snapshot.tail.messages, snapshot.queue);
      return {
        chat: snapshot.chat,
        access: snapshot.access,
        connectionEpoch,
      };
    }

    const applyLegacyTranscriptEvent = (
      event: LegacyChatTranscriptSnapshotEvent,
    ): void => {
      const { frame } = event;
      if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
        return;
      }
      noteQueueEditContent(frame.snapshot.chat.messages, frame.snapshot.queue);
      const { chat, access } = frame.snapshot;
      const proof = { chat, access, connectionEpoch };
      if (!windowedLine) {
        // The legacy line's `messages` IS the transcript, so the scan is the
        // whole-transcript answer here and needs no host help.
        //
        // This event is also a whole-transcript RESIDENCY claim, not merely a
        // decode buffer: `applyAuthoritativeSnapshot` retains both arrays in the
        // replica. The process-wide accountant must charge that complete cost;
        // this line has no ordinal/range mechanism with which to evict part of
        // it and later recover it.
        applyAuthoritativeSnapshot(
          frame,
          // The host's answer to a person's write lands with the transcript.
          {
            personWrite: personWriteOf(frame.snapshot),
            ...accessPublicationFromSnapshot(frame.snapshot),
            ...nextSnapshotHistory(frame.snapshot),
            codexGoal: frame.snapshot.codexGoal ?? null,
          },
          latestAssistantAuthFailureTurnKey(frame.snapshot.chat.messages),
          {
            proof,
            accepted: true,
            tailMessageIds: null,
            flushPendingDeltas: "before",
          },
        );
        commitLegacyTranscriptBudget();
        return;
      }
      // A LEGACY snapshot on a session that had negotiated `1.8`: the
      // reconnect renegotiated onto an older line (a host rolled back below
      // `1.8`, or a fallback route to an older peer). The windowed state is
      // not stale-but-usable, it is unaddressable - no current peer serves
      // the epoch its ordinals live in, so stale placeholders could never
      // hydrate - and left in place it would make the appliers treat this
      // WHOLE transcript as a hydrated subset and merge it against a dead
      // skeleton. Drop all of it, atomically with the snapshot's own publish
      // (`extra` below), and fall back to the legacy shape the discriminator
      // now reports.
      windowedLine = false;
      resetHydration(null);
      rangeRecordCache.clear();
      clearStreamCompletionWatchdog();
      // Not merely unawaited: this line no longer HAS ordinals, so an answer
      // still in the air describes a coordinate space nothing here can read.
      // The whole ledger drops with the window - ranges, recovery entries
      // and summary trust alike.
      recovery.dropAll();
      settleRangeRecordCache(
        rangeRecordCache.settle(get().transcriptWindow.records),
      );
      // The window itself is going: whatever body was seated in it is not
      // there to repair any more.
      forgetCatchUpBudget();
      clearUnconfirmedColdWrites();
      clearResnapshotRequestTimer();
      forgetDeferredWindowedSnapshot();
      // The buffer belongs to the windowed line too. Left behind, the flag
      // below and it disagree at the one site whose own comment demands a
      // blank slate for a later re-upgrade.
      assemblingSummaries = null;
      accountSummaryAssembly(null);
      // The witness store's evidence orders copies within the windowed
      // coordinate space this line is abandoning; a later re-upgrade starts
      // a new lineage and must not inherit stamps from the old one.
      imageWitnesses.setRetainedSizeListener(null);
      imageWitnesses = createImageWitnessStore();
      imageWitnesses.setRetainedSizeListener(settleImageWitnessSize);
      settleImageWitnessSize(imageWitnesses.retainedSize());
      applyAuthoritativeSnapshot(
        frame,
        {
          personWrite: personWriteOf(frame.snapshot),
          ...accessPublicationFromSnapshot(frame.snapshot),
          ...nextSnapshotHistory(frame.snapshot),
          codexGoal: frame.snapshot.codexGoal ?? null,
          transcriptWindow: emptyTranscriptWindow(),
          transcriptDerived: null,
          // The rest of the windowed line's aux state, back to its initial
          // values: nothing reads either once `transcriptDerived` is null,
          // but a LATER re-upgrade must start from the same blank state a
          // fresh store does.
          accumulatedFileChangeCount: 0,
          // A line below requests cannot answer one the newer line opened.
          pendingRequests: [],
          coldRewrittenMessageIds: EMPTY_COLD_REWRITTEN_IDS,
          jumpTargetOrdinal: null,
          findReadOrdinal: null,
          // `heldReadOrdinals` and `readerHeldOrdinals` stay: each hold belongs
          // to the surface still showing its row and ends only by that
          // surface's release, so a re-upgrade keeps the row held and no
          // earlier release can take a later hold of the same ordinal.
          accumulatedFileChangeSummaries: [],
          accumulatedSummaryGenerationSeated: false,
          accumulatedSummaryAssemblyStarted: false,
        },
        // A downgrade frame is a LEGACY snapshot - full records - so the
        // scan is again the whole-transcript answer.
        latestAssistantAuthFailureTurnKey(frame.snapshot.chat.messages),
        {
          proof,
          accepted: true,
          tailMessageIds: null,
          flushPendingDeltas: "before",
        },
      );
      commitLegacyTranscriptBudget();
    };

    const legacyTranscriptAdapter = createLegacyChatTranscriptAdapter();
    legacyTranscriptAdapter.attach({
      environment: options.environment,
      emit: applyLegacyTranscriptEvent,
      // Pre-windowed chat has no cursor and therefore no resume outcome.
      reportResume: () => {},
      // The multiplexed `ChatStreamClient` owns connection status; this decode
      // arm receives only the legacy snapshot callback.
      reportStatus: () => {},
      // No epoch/cursor exists on this line from which an authority-side
      // replacement could be inferred. In particular, this is not a client
      // reseed escape hatch: AdapterHost intentionally has no such capability.
      requestReplacement: () => {},
    });

    /**
     * Action ids whose follow-up `errorNotice` must still be swallowed, and
     * the timer that stops swallowing.
     *
     * Suppressing only while the recovery record exists was not enough. The
     * host's rejection is a SEQUENCE - the ack, then an awaited failure-event
     * append, then a separate `errorNotice` - and local byte recovery can be
     * quick enough to dispatch the retry before that notice arrives. The
     * record is gone by then, the notice no longer matches, and a successful
     * retry ends with the user reading a missing-attachment warning for a
     * message that went through.
     *
     * Bounded rather than permanent: a notice that never comes must not leave
     * an id suppressed for the life of the session, because the id could be
     * reused by nothing else but the SET would grow. Cleared when the notice
     * is observed, or after the window.
     */
    const noticesSuppressedAfterDispatch = new Map<string, number>();
    const suppressNoticeAfterDispatch = (clientActionId: string): void => {
      const existing = noticesSuppressedAfterDispatch.get(clientActionId);
      if (existing !== undefined) window.clearTimeout(existing);
      noticesSuppressedAfterDispatch.set(
        clientActionId,
        window.setTimeout(() => {
          noticesSuppressedAfterDispatch.delete(clientActionId);
        }, POST_DISPATCH_NOTICE_SUPPRESSION_MS),
      );
    };
    /** True once, then stops: the notice this was waiting for has arrived. */
    const consumeSuppressedNotice = (clientActionId: string): boolean => {
      const timer = noticesSuppressedAfterDispatch.get(clientActionId);
      if (timer === undefined) return false;
      window.clearTimeout(timer);
      noticesSuppressedAfterDispatch.delete(clientActionId);
      return true;
    };
    /**
     * Whether a rejected ack speaks for its action, so the `errorNotice` the
     * host follows it with must not speak again. For a frame of a queue-edit
     * submission the record states the refusal, with the text or the settings
     * it concerns, and may be gone by the time that notice lands. A send
     * refused for an evicted chat is stated by the rejection's own surfaces,
     * and the notice would repeat it in the host's words. An interrupt is
     * refused when there is nothing left to interrupt, which is no failure:
     * its card drops the button and says nothing. An answer that lost a race
     * is said calmly by the ack ({@link lostRequestRace}). Asked at the ack, while the
     * record and the pending action still answer for the id.
     */
    const ackStatesItsRefusal = (frame: ChatActionAckFrame): boolean => {
      if (frame.status !== "rejected") return false;
      const { clientActionId } = frame;
      if (
        queueEditRecordForAction(get().queueEditRecords, clientActionId) !==
        null
      ) {
        return true;
      }
      const pending = pendingActionForId(get().pendingActions, clientActionId);
      if (pending?.action === "requestInterruptNow") return true;
      if (lostRequestRace(pending, frame.code)) return true;
      return pending?.action === "send" && isEvictedChatRefusal(frame.code);
    };
    const clearSuppressedNotices = (): void => {
      for (const timer of noticesSuppressedAfterDispatch.values()) {
        window.clearTimeout(timer);
      }
      noticesSuppressedAfterDispatch.clear();
    };

    /**
     * Release the staging revision this action left behind, leaving a NEWER
     * entry alone.
     *
     * `stateFailedSendRestoration` does the same thing for a prompt that is
     * not going back to the composer. A dispatched retry is the other case
     * with the same need: it consumed a pick of its own, so the entry the
     * settled action recorded is stale, and leaving it lets a later
     * displacement release a binding that belongs to whatever the user has
     * staged since.
     */
    const releaseStagingRevisionFor = (clientActionId: string): void => {
      const claim = stagingRevisionByRestoredAction.get(clientActionId);
      if (claim === undefined) return;
      applyWorktreeStagingWrite(claim.lifetime, (staging) => {
        staging.releaseIntentForDispatch(ownerStagingKey, claim.revision);
      });
      stagingRevisionByRestoredAction.delete(clientActionId);
    };

    /**
     * The folders of a returned queue edit whose draft the composer has just
     * taken, staged on the chat's slot to go with it: merged per folder over
     * what the chat already had staged. A worktree removed since it was picked
     * is dropped, as the send path's own hand-back drops one, and the clause
     * returned names it: the draft would otherwise run somewhere else with
     * nothing said. Empty when nothing was dropped.
     */
    const stageAdoptedQueueEditFolders = (clientActionId: string): string => {
      const restoration = get().failedSendRestoration;
      if (
        restoration?.clientActionId !== clientActionId ||
        restoration.worktreeIntent === null
      ) {
        return "";
      }
      const { survivors, swept } = partitionIntentAgainstSweptRefs(
        restoration.worktreeIntent,
        sessionSweptRefsForHost(options.hostId),
      );
      const dropped = deadSendAccountClauses(
        {
          ...EMPTY_DEAD_SEND_ACCOUNT,
          worktree: { survivors, swept, superseded: false },
        },
        true,
      );
      if (survivors === null) return dropped;
      useWorktreeIntentStagingStore
        .getState()
        .adoptReturnedWorktreeIntent(
          ownerStagingKey,
          survivors,
          clientActionId,
        );
      return dropped;
    };

    /**
     * What a delivery view means for this store, noted just before every update
     * that seats one - snapshot, deferred snapshot or `messageDeliveryChanged`.
     *
     * A message named pending or preparing is WATCHED
     * (`watchedMessageDeliveryIds`). A withdrawal whose message still holds the
     * restoration slot gives back the staging pick that slot's hand-back left,
     * as `stateFailedSendRestoration` does for a prompt that is not going to
     * the composer: the seat drops the slot (`withoutWithdrawnOpeningCopies`),
     * and the view restores the prompt without it.
     */
    const noteMessageDelivery = (
      delivery: ChatMessageDeliveryV169 | null,
    ): void => {
      if (delivery === null) return;
      const phase = delivery.state.phase;
      if (phase === "started")
        settleDesktopChatDraftSend(chatDraftScope, delivery.messageId, true);
      if (phase === "pending" || phase === "preparing") {
        watchedMessageDeliveryIds.add(delivery.messageId);
        return;
      }
      if (phase !== "withdrawn") return;
      const slot = get().failedSendRestoration;
      if (slot?.messageId === delivery.messageId) {
        releaseStagingRevisionFor(slot.clientActionId);
      }
    };

    /**
     * Put whatever prompt exists only in this store into the Drafts control,
     * as a closed start-page draft.
     *
     * Best effort and deliberately fire-and-forget: `dispose` is synchronous
     * and the shared registry gives it no await, so blocking is not on the
     * table. The install outlives this turn, which is the whole point - the
     * alternative is not "a slower handoff", it is none.
     */
    const handOffUnrecordedPromptToStash = (): void => {
      const state = get();
      // PLURAL, matching `holdsUnrecordedPrompt`'s four states. A first version
      // handed off the single best source and repeated the defect this whole
      // thread is about: `failedSendRestoration` is still ONE slot, so when two
      // refusals abandon together the loser's prompt lives only inside a notice
      // MESSAGE - a string, with no document behind it to stash later. Nothing
      // would have noticed, because the one that won the slot was handed off
      // and the stash had an entry in it.
      //
      // The last-copy documents now come from `lastCopyPrompts`, not from a
      // list this disposal happened to build: a notice-only state that has
      // been sitting in the ring since long before teardown is exactly the
      // one that reaches the hour cap, and a list of "what THIS disposal
      // abandoned" is empty for it.
      // A prompt the host's delivery view names is recorded, not lost: the view
      // hands it back itself, so stashing it would be a second copy.
      const delivery = state.messageDelivery;
      for (const source of unrecordedPromptSources({
        restoration: messageDeliveryNames(
          delivery,
          state.failedSendRestoration?.messageId ?? null,
        )
          ? null
          : state.failedSendRestoration,
        actions: Object.values(state.pendingActions).filter(
          (action) =>
            !(
              desktopLandingSends() &&
              action.restore?.draftDeliveries !== undefined
            ) && !messageDeliveryNames(delivery, action.messageId),
        ),
        // No `deliveredLastCopyActionIds` filter here, and it would now be
        // actively wrong. Delivery deletes the entry for a TEXT-ONLY prompt,
        // in the same updater that adds the id to that set, so for those a
        // filter would be a second guard on the first one's result - and an
        // unreachable guard is worse than none: it attracts tests that then
        // pass for a reason other than their name. For an ANNOTATED prompt
        // the entry deliberately survives delivery, because the notice never
        // showed the sidecar, and filtering on the delivered set would skip
        // exactly the prompt this handoff exists to save. One mechanism,
        // stated where it lives: the map holds what still needs stashing.
        lastCopies: Object.values(state.lastCopyPrompts),
        chatNoun: chatNounNow(),
        // An edit to a queued prompt still in custody: not handed back, and
        // not yet answered for both frames, so this store is the only holder
        // of the submission.
        queueEdits: queueEditRecordsInCustody(state.queueEditRecords),
        accountForRetry: retryHandoffAccountFor,
      })) {
        const lifetime = source.lifetime ?? captureAccountWriteLifetime();
        const startedAtGeneration = identityGeneration;
        const stillCurrent = (): boolean =>
          identityGeneration === startedAtGeneration &&
          draftWriteStillCurrent(lifetime) &&
          (source.mainDisplaced !== true ||
            mainStillHoldsDisplaced(source.clientActionId));
        if (!stillCurrent()) continue;
        const captureId = uuidv4();
        // Root the bytes for the capture. Registered BEFORE the first await:
        // `dispose()` drops this store from `liveChatSessionStores`
        // synchronously, so from that instant until the read completes nothing
        // else names these hashes and a concurrent sweep is free to delete
        // them.
        handoffCaptureRoots.set(captureId, {
          content: source.content,
          browserAnnotations: source.browserAnnotations,
        });
        // Stamped before the first await, re-asked synchronously right before
        // the install. See `identityGeneration`: the synchronous flag cannot
        // fence a capture that was already in flight when the account changed,
        // and installing then would file the outgoing account's prompt in the
        // incoming account's Drafts list - and root its images in that
        // account's landing partition.
        // Released once the handoff's READS have settled, which is not the
        // same moment as its install. The image resolution is bounded but not
        // cancellable, so a deadline that fires leaves the original import
        // still reading blobs while the text-only fallback installs - and from
        // the instant `dispose()` dropped this store, these roots are the only
        // thing naming those hashes. `PromptHandoffOutcome.readsSettled` is
        // that second moment; on every other path it is already resolved.
        const releaseCaptureRoots = (): void => {
          handoffCaptureRoots.delete(captureId);
        };
        // Every attempt for this prompt lands in one draft: an install whose
        // write is refused keeps its row in memory, and the next attempt
        // takes that row rather than adding another copy.
        const recovery = {
          draftId: chatRecoveryDraftId(source.clientActionId),
          settings: null,
          ...(source.mainDisplaced !== true || chatDraftScope === null
            ? {}
            : {
                displacedRecovery: {
                  scope: chatDraftScope,
                  actionId: source.clientActionId,
                  clearRevision: lifetime.clearRevision,
                },
              }),
        };
        void buildUnrecordedPromptHandoff({
          recovery,
          content: source.content,
          browserAnnotations: source.browserAnnotations,
          reason: source.reason,
          reasonIsRemovedProfile: source.reasonIsRemovedProfile,
          stillCurrent,
          // The SAME resolver the composer's own draft images use. Passing an
          // empty image map instead - which this did - made every hash-only
          // handoff throw and vanish.
          readHashImage: (hash) =>
            resolveDraftImageBytes(
              hash,
              draftImageByteTargetForHost(options.hostId),
            ),
          returnedSandbox: null,
          // The session is torn down: a row only memory holds is still the
          // last copy the person can read.
          durability: "in-memory",
        })
          // SECOND chance, text-only. The handoff's own fallback covers a
          // document whose IMAGES it cannot resolve; this covers an install
          // that threw, which is a different failure at a later stage.
          //
          // `buildTextOnlyPromptHandoff` rather than a null resolver: an
          // INLINE image is read from the node before any resolver is
          // consulted, so the null-resolver version of this re-imported the
          // same oversized document and was refused all over again.
          .catch(() =>
            buildTextOnlyPromptHandoff({
              recovery,
              content: source.content,
              // Not carried - a landing draft owns no annotation sidecar - but
              // passed so the draft can SAY the sidecar was dropped rather
              // than looking like a complete capture.
              browserAnnotations: source.browserAnnotations,
              reason: source.reason,
              reasonIsRemovedProfile: source.reasonIsRemovedProfile,
              cause: "capacity",
              stillCurrent,
              returnedSandbox: null,
              durability: "in-memory",
            }),
          )
          // The roots outlive the INSTALL, not just the call: see
          // `releaseCaptureRoots` above.
          .then(async (outcome) => {
            const draft = useLandingDraftStore
              .getState()
              .drafts.find(({ id }) => id === outcome.draftId);
            try {
              if (
                source.mainDisplaced !== true &&
                outcome.complete &&
                draft !== undefined &&
                chatDraftScope !== null
              ) {
                await flushLandingDraftProjection();
                if (
                  stillCurrent() &&
                  hasSavedLandingRecovery(draft.id, draft.content) === true
                )
                  finishDesktopDisplacedDraftReturn(
                    chatDraftScope,
                    source.clientActionId,
                  );
              }
            } finally {
              await outcome.readsSettled;
            }
          })
          // Swallowed to match this store's own fire-and-forget convention,
          // and because there is nothing left to fall back to: the session is
          // already torn down by the time this settles. A draft that cannot be
          // installed is one the user cannot read either, so the failure is
          // visible there.
          .catch(() => undefined)
          .finally(releaseCaptureRoots);
      }
    };

    /**
     * The account clauses for a prompt that never got one composed - an
     * in-flight retry, whose send was still alive when the chat closed.
     *
     * Built from the action's OWN frozen values, so a multi-folder staging
     * keeps every entry, its branch and its worktree ref. The first version
     * passed a single `workspacePath` to the handoff builder, which silently
     * dropped an import worktree's ref, its branch, and every folder after
     * the first.
     */
    const retryHandoffAccountFor = (action: PendingChatAction): string => {
      const state = get();
      return deadSendAccountClauses(
        {
          // The HOST-level set, not the per-slot partition. This was the one
          // account builder left reading `worktreePartition`, whose evidence
          // is dropped by every mutation that resolves a slot - so a retry's
          // handoff could still say a swept worktree is fine to re-pick while
          // every other statement about the same send said it was gone.
          worktree: sweepAccountForIntent(
            action.restoreWorktreeIntent,
            action.clientActionId,
          ),
          sentSettings: action.settings ?? state.currentComposerSettings,
          currentSettings: state.currentComposerSettings,
          sentAccountContext:
            action.accountContext ??
            useAccountContextStore.getState().accountContext,
          currentAccountContext:
            useAccountContextStore.getState().accountContext,
          sentDeliveryPolicy: action.deliveryPolicy ?? "auto",
        },
        false,
      );
    };

    /**
     * The worktree half of a recovery's account, from evidence that OUTLIVED
     * the staging store's own record of it. See `stickySweptByAction`.
     */
    const recoverySweepAccount = (
      recovery: HashOnlyRecoveryState,
    ): WorktreeSweepAccount =>
      sweepAccountForIntent(recovery.worktreeIntent, recovery.clientActionId);

    /**
     * Deletion facts this consumer has OBSERVED about its own frozen intent,
     * keyed by the action that owns them, and never retracted.
     *
     * The host ledger is the observation feed; this is the per-consumer
     * projection of it. The distinction is the whole of R7F3: the ledger is
     * shared, so chat B staging a path clears a fact that was still owed to
     * chat A's already-dispatched retry - and staging does not even prove
     * recreation, since `stageEntry` is called verbatim by the workspace
     * selector's automatic remembered-default seeding. A fact, once owed to a
     * particular send, is that send's to keep.
     *
     * Bounded by the number of live consumers: entries are dropped when their
     * action settles.
     */
    const stickySweptByAction = new Map<string, RemovedWorktreeRefs>();
    retireSweptEvidence = (clientActionId) => {
      stickySweptByAction.delete(clientActionId);
    };

    /** Fold whatever the host ledger currently says about `intent` into the record. */
    const observeSweptForAction = (
      clientActionId: string,
      intent: WorktreeIntent | null,
    ): RemovedWorktreeRefs | null => {
      const held = stickySweptByAction.get(clientActionId) ?? null;
      if (intent === null) return held;
      const observed = sessionSweptRefsForHost(options.hostId);
      if (observed === null) return held;
      // Only the facts that bear on THIS intent, so one consumer's record does
      // not accumulate the whole host's history.
      const relevant = partitionIntentAgainstSweptRefs(intent, observed).swept;
      if (relevant === null) return held;
      const merged = mergeRemovedWorktreeRefs(held, {
        worktreePaths: new Set(
          relevant.entries.flatMap((entry) =>
            "worktreePath" in entry && typeof entry.worktreePath === "string"
              ? [entry.workspacePath, entry.worktreePath]
              : [entry.workspacePath],
          ),
        ),
        branches: observed.branches,
      });
      if (merged !== null) stickySweptByAction.set(clientActionId, merged);
      return merged;
    };

    /** One answer to "what has been swept from this staging", for every speaker. */
    const sweepAccountForIntent = (
      intent: WorktreeIntent | null,
      clientActionId: string,
    ): WorktreeSweepAccount => {
      if (intent === null) {
        return { survivors: null, swept: null, superseded: false };
      }
      // Asked of the SESSION ledger, live, at the moment the statement is
      // made. The earlier shape - a snapshot on the record, folded forward by
      // a staging-store subscription - lost the evidence in three ordinary
      // sequences, all of them the same root: `sweptRefsByKey` is recorded
      // only against a slot with a live dispatch mark and is dropped by every
      // mutation that resolves one. A sweep after the ack restored staging had
      // no mark to record against; a partial sweep's evidence went when the
      // survivors were restaged, before the snapshot was taken; and a retry
      // holding a captured record spoke from a copy a later sweep had already
      // replaced. `sessionSweptRefsByHost` is never cleared, so a frozen ref
      // can be asked about at any later time.
      const { survivors, swept } = partitionIntentAgainstSweptRefs(
        intent,
        observeSweptForAction(clientActionId, intent),
      );
      return { survivors, swept, superseded: false };
    };

    /**
     * Capture deletion facts for every live consumer, before anything can
     * clear them.
     *
     * Without this the record is only ever filled in when a consumer SPEAKS,
     * so a sweep followed by another chat staging that path - between the send
     * and the handoff - is observed by nobody and the fact is gone. The
     * subscription is cheap: it returns immediately when this session owns no
     * unrecorded prompt, which is almost always.
     */
    const observeSweptForLiveConsumers = (): void => {
      const state = get();
      for (const recovery of Object.values(state.hashOnlyRecoveries)) {
        observeSweptForAction(recovery.clientActionId, recovery.worktreeIntent);
      }
      for (const action of Object.values(state.pendingActions)) {
        if (!action.hashOnlyRetry) continue;
        observeSweptForAction(
          action.clientActionId,
          action.restoreWorktreeIntent,
        );
      }
    };

    /**
     * Retire a settled action's sweep evidence.
     *
     * Cleanup used to happen solely on abandonment - the path a send takes
     * when it FAILS - so every send that simply succeeded left its evidence
     * behind for the session's life.
     *
     * The `rejected` exclusion is now LOAD-BEARING, and this comment used to
     * say the opposite. When it was written, a retry's second refusal stated
     * itself through `worktreePartition` and never touched this map, so no
     * sequence read an entry after a rejected ack deleted it. `rejectionSweepFor`
     * changed that: a `hashOnlyRetry` action's refusal now reads exactly this
     * map to build its terminal account. Retiring on a rejected ack would hand
     * that statement an empty ledger - the one fact the map exists to keep -
     * for the send most likely to need it.
     *
     * Its own retirement happens after that read instead, in
     * {@link retireConsumedRetryEvidence}.
     *
     * A named function rather than an inline branch because `onActionAck` sits
     * one step under this workspace's complexity ceiling, and an added `if`
     * there fails the build.
     */
    const retireSweptEvidenceOnAck = (frame: ChatActionAckFrame): void => {
      if (frame.status === "rejected") return;
      stickySweptByAction.delete(frame.clientActionId);
    };

    /**
     * The worktree account a rejection states.
     *
     * A hash-only RETRY's second refusal is its send's TERMINAL statement, and
     * it is the one rejection that must not re-derive from the live per-slot
     * partition. That partition answers "what is staged now", so once the user
     * has picked a newer worktree it reports the frozen one as fine - and both
     * the loud restoration and the stashed copy then tell them to re-pick a
     * directory that was deleted. The transferred sticky evidence is what this
     * send actually knows, carried across from its recovery at dispatch.
     *
     * Every other rejection keeps the live read: its pick is still the current
     * one, and the slot is the right place to ask.
     *
     * A named function rather than an inline ternary because `onActionAck`
     * sits at this workspace's complexity ceiling, where one more branch fails
     * the build.
     */
    const rejectionSweepFor = (
      pending: PendingChatAction | null,
    ): WorktreeSweepAccount => {
      if (pending?.hashOnlyRetry === true) {
        return sweepAccountForIntent(
          pending.restoreWorktreeIntent,
          pending.clientActionId,
        );
      }
      return worktreeSweepFor(
        pending?.restoreWorktreeIntent ?? null,
        worktreePartition,
        false,
      );
    };

    /**
     * Retire a retry's evidence once its SECOND refusal has consumed it.
     *
     * Called after the rejection updater has built its account, not before:
     * that statement is the last reader, and this entry is terminal from the
     * moment it is made. Without it the record survives to disposal, which is
     * the retention the ack cleanup exists to prevent - just on the one path
     * the ack cleanup deliberately skips.
     */
    const retireConsumedRetryEvidence = (
      pending: PendingChatAction | null,
    ): void => {
      if (pending === null || !pending.hashOnlyRetry) return;
      stickySweptByAction.delete(pending.clientActionId);
    };

    const abandonAllHashOnlyRecoveries = (reason: string): void => {
      for (const recovery of Object.values(get().hashOnlyRecoveries)) {
        abandonHashOnlyRecovery(recovery, reason, true);
      }
      // No return value any more. This used to hand the caller the prompts it
      // could not slot, so disposal could stash them - which covered only the
      // abandonments made DURING that disposal. A notice-only state that has
      // been sitting in the ring for an hour is precisely the one that reaches
      // the deferral cap, and it was invisible to that list. The notice site
      // now records into `lastCopyPrompts`, which the handoff reads, so the
      // two cases are the same case.
    };

    /**
     * Hand a stalled recovery back to the composer, loudly - the ordinary
     * refusal outcome, reached late.
     *
     * A torn-down session or a refused `sendAction` comes here. Without it the
     * prompt's only record was an async closure, and a reconnect during
     * recovery lost it outright - no pending action, no queue row, no
     * restoration, and for a QUEUED send not even an optimistic echo, because
     * queued sends never get one.
     */
    const abandonHashOnlyRecovery = (
      recovery: HashOnlyRecoveryState,
      reason: string,
      closing: boolean,
    ): void => {
      const state = get();
      if (!Object.hasOwn(state.hashOnlyRecoveries, recovery.clientActionId))
        return;
      const alreadyRecorded = messageDeliveryNames(
        state.messageDelivery,
        recovery.messageId,
      );
      const mainDisplaced =
        !alreadyRecorded &&
        recovery.restore.draftDeliveries !== undefined &&
        settleDesktopChatDraftSend(chatDraftScope, recovery.messageId, false);
      const restore = withDisplacedCustody(recovery.restore, mainDisplaced);
      const mainKeptPrompt =
        closing &&
        consumeMainDraftHandBack(
          recovery.messageId,
          recovery.clientActionId,
        ) !== null;
      // ONE account for all three outcomes, computed BEFORE the updater so the
      // caller can have the same sentence the notice got. The notice path
      // already rendered an account; the restoration path stored the host's
      // raw reason and rendered nothing, so a prompt handed back to the
      // composer arrived with no statement of the worktree it was written for
      // - and `displacedRestorationNotice`, which expects the clauses baked
      // in, later repeated that silence.
      const account: DeadSendAccount = {
        worktree: recoverySweepAccount(recovery),
        sentSettings: recovery.settings,
        currentSettings: get().currentComposerSettings,
        sentAccountContext: recovery.accountContext,
        currentAccountContext: useAccountContextStore.getState().accountContext,
        sentDeliveryPolicy: recovery.deliveryPolicy,
      };
      // The `handedBack` axis every other builder of this slot uses: `reason`
      // is read when the prompt IS back in the composer with its binding,
      // `displacedReason` when it never got there.
      const handedBackReason = `${reason}${deadSendAccountClauses(account, true)}`;
      const displacedReason = `${reason}${deadSendAccountClauses(account, false)}`;
      // Built once, so the notice and the prompt recorded beside it are two
      // views of the same send rather than two constructions of it.
      const lastCopy: UnrecoverableSend = {
        clientActionId: recovery.clientActionId,
        ...restore,
        circumstance: reason.replace(/\.$/, ""),
        // A recovery holds a `MISSING_ATTACHMENT_BYTES` refusal's reason or an
        // app sentence; a refused retry goes through `rejectionSurfaces`.
        reasonIsRemovedProfile: false,
        account,
      };
      set((state): Partial<ChatSessionState> => {
        if (!Object.hasOwn(state.hashOnlyRecoveries, recovery.clientActionId))
          return {};
        const { [recovery.clientActionId]: _retired, ...remaining } =
          state.hashOnlyRecoveries;
        const retired = {
          hashOnlyRecoveries: remaining,
          queue: removeOptimisticQueuedItemByClientActionId(
            state.queue,
            recovery.clientActionId,
          ),
          pendingUserMessages: state.pendingUserMessages.filter(
            (message) => message.clientActionId !== recovery.clientActionId,
          ),
        };
        // The host's delivery view names this message, so the host has it and
        // the view is its one restorer: handing it back here or stating it
        // would be a second copy. Only the recovery's own presentation goes.
        if (
          alreadyRecorded ||
          mainKeptPrompt ||
          !draftWriteStillCurrent(recovery.lifetime)
        ) {
          return retired;
        }
        // The restoration slot holds ONE prompt, and another refusal may
        // already own it. The first version kept the incumbent with `??` and
        // dropped this recovery's record, queue row and echo - destroying the
        // last copy of a prompt because a different one got there first. It
        // said nothing, either.
        //
        // So the slot is taken only when free, and when it is not, this prompt
        // is still ACCOUNTED FOR: the notice carries its reason and says the
        // content was displaced, which is the same machinery an ordinary
        // rejection uses when it loses the slot race. Nothing is silently
        // discarded.
        const slotFree = state.failedSendRestoration === null;
        return {
          ...retired,
          failedSendRestoration: slotFree
            ? {
                clientActionId: recovery.clientActionId,
                messageId: recovery.messageId,
                ...restore,
                reason: handedBackReason,
                // Nothing has said this yet - the whole point of the silent
                // branch is that the first refusal made no noise, so the
                // hand-back is the first and only statement.
                stated: false,
                // A `MISSING_ATTACHMENT_BYTES` reason or an app sentence.
                reasonIsRemovedProfile: false,
                displacedReason,
                worktreeIntent: null,
              }
            : state.failedSendRestoration,
          errorNotices: slotFree
            ? state.errorNotices
            : appendErrorNotice(
                state.errorNotices,
                // The REAL last-copy machinery, not a sentence about it - and
                // `unrecoverableSendNotice` rather than
                // `displacedRestorationNotice`, which is the correction this
                // finding is about.
                //
                // Both quote the draft under `SEND_NOT_RECORDED`. The
                // difference is the ACCOUNT TAIL: `displacedRestorationNotice`
                // expects a reason whose worktree and settings clauses are
                // already baked in by whichever pass built the restoration
                // slot, and renders none of its own. Recovery has no such pass
                // - it passed the raw host reason - so the notice told the
                // user their prompt was lost without telling them its worktree
                // went with it. Following it would resend A against whatever
                // is staged now, which after a concurrent refusal is B's.
                //
                // `unrecoverableSendNotice` renders the account itself, from
                // the recovery's FROZEN intent, so the re-pick instruction
                // names the workspace this send actually had.
                unrecoverableSendNotice(lastCopy),
                state.deliveredNoticeActionIds,
              ),
          // The DOCUMENT behind that notice. Without it the notice is the only
          // custody and it holds the draft as rendered text, so a teardown an
          // hour later has nothing to hand the stash.
          lastCopyPrompts: slotFree
            ? state.lastCopyPrompts
            : {
                ...state.lastCopyPrompts,
                [recovery.clientActionId]: unrecoverableSendPrompt(lastCopy),
              },
        };
      });
      // The queue is one of the six budgeted slices, so every write to it owes
      // a re-settle. Recovery mutates it twice - here and at repaint - and
      // both were missing it, leaving the accountant holding a stale figure
      // for as long as the chat stayed quiet on the transcript.
      commitWholeSetSliceBudget();
      // This consumer has spoken; its facts are in the statement now. Bounds
      // the map to LIVE consumers rather than every send the session made.
      stickySweptByAction.delete(recovery.clientActionId);
      // A prompt that did NOT go back to the composer must not leave its
      // worktree binding attached to whatever is there now - the same rule
      // `stateFailedSendRestoration` follows for a displaced restoration, and
      // the same silent wrong-checkout submit if it is skipped. Scoped by the
      // revision this action left, so a newer pick is untouched.
      // Derived from COMMITTED state rather than a flag set inside the
      // updater: React may replay a functional updater, so nothing outside one
      // may depend on a value computed inside it.
      if (
        get().failedSendRestoration?.clientActionId !== recovery.clientActionId
      ) {
        releaseStagingRevisionFor(recovery.clientActionId);
      }
    };

    /**
     * The silent half of the hash-only refusal path: re-inline the refused
     * content and send it once more, carrying its bytes.
     *
     * Three things this deliberately does NOT do, each of which was a defect:
     *
     *  - It does not rebuild from `restore.content`. That document predates
     *    submission's annotation crop atoms and slash-command conversion, so a
     *    retry built from it delivered the prompt with the annotation
     *    screenshot silently gone. `wireContent` is what the host was given.
     *  - It does not call `sendMessage`. That reads the staged worktree pick
     *    and the account context from AMBIENT state at dispatch time, so a user
     *    who staged a new workspace during recovery had this older prompt
     *    consume it - the old message running in the new workspace, and the new
     *    pick gone. Every such value is frozen on the recovery record and
     *    passed explicitly here.
     *  - It does not retire the original's presentation until the retry is
     *    actually on the wire. `sendAction` can refuse (reconnecting, access
     *    lost), and until it has not, the recovery record is the only thing
     *    rooting these bytes against GC.
     *
     * Sent even when some digest resolved nowhere: a retry still carrying a
     * bare hash is refused again, and THAT rejection is loud because its record
     * is marked `hashOnlyRetry`. One statement either way, one implementation.
     */
    const runHashOnlyInlineRetry = async (
      recovery: HashOnlyRecoveryState,
    ): Promise<void> => {
      const { content } = await reinlineRefusedSendContent({
        content: recovery.wireContent,
        hostId: options.hostId,
      });
      if (disposed) {
        abandonHashOnlyRecovery(recovery, recovery.reason, false);
        return;
      }
      // Retired while the bytes were read - a withdrawn opening drops its
      // recovery with every other copy (`withoutWithdrawnOpeningCopies`) - so
      // there is nothing left to send, and sending would resend a message the
      // host has closed.
      if (!Object.hasOwn(get().hashOnlyRecoveries, recovery.clientActionId)) {
        return;
      }
      if (!draftWriteStillCurrent(recovery.lifetime)) {
        abandonHashOnlyRecovery(recovery, recovery.reason, false);
        return;
      }
      const clientActionId = uuidv4();
      const frame: ChatOwnerActionFrame = {
        kind: "send",
        hasBinaryPayload: false,
        epicId: options.epicId,
        chatId: options.chatId,
        clientActionId,
        // The ORIGINAL message id. A new action id is required - the host
        // replays the stored ack for a settled one, so a same-id resend is
        // answered with its own rejection and never re-executed - but the
        // transcript dedupes by message id, so reusing it is what keeps the
        // optimistic row from blinking out and back.
        messageId: recovery.messageId,
        content,
        sender: recovery.sender,
        settings: recovery.settings,
        // Frozen, not re-read: this is the same logical send, not a new user
        // action, and the ambient values have had a whole recovery to move.
        accountContext: recovery.accountContext,
        // Frozen too, and for a reason that is easy to get backwards: the
        // machine the app runs on does not change, but its ID can - the
        // directory reseeds `null` -> id once the local host enrolls, and
        // adopts a re-enrolled id - and a send made while it was unknown must
        // not retry as if the user had sent from a machine they had not.
        sentFromHostId: recovery.sentFromHostId,
        deliveryPolicy: recovery.deliveryPolicy,
        worktreeIntent: recovery.worktreeIntent,
        browserAnnotations: [...recovery.restore.browserAnnotations],
      };
      const sent = sendAction({
        set,
        get,
        frame,
        retriesActionId: recovery.clientActionId,
        // The rejection settled the original action. The retry needs a grant
        // from the connection that would send it.
        requiresConnectionGrant: true,
        transportIsCurrent: () => draftWriteStillCurrent(recovery.lifetime),
        pending: {
          clientActionId,
          action: "send",
          queueItemId: null,
          checkpointId: null,
          revertArtifacts: null,
          interviewBlockId: null,
          interviewDeliveryRetry: null,
          messageId: recovery.messageId,
          restore: recovery.restore,
          sender: recovery.sender,
          settings: recovery.settings,
          accountContext: recovery.accountContext,
          sentFromHostId: recovery.sentFromHostId,
          // The digests THIS dispatch still sends bare, off the re-inlined
          // document rather than `wireContent` or `restore.content`.
          //
          // Not `null`: the docblock above says this retry goes out "even when
          // some digest resolved nowhere", so a recovery resend can and does
          // carry hash-only nodes, and the second refusal has to be able to
          // retract their acks.
          //
          // Not covered by the `restore`-keyed arm either, which is the reason
          // this is not redundant: that arm walks `restore.content`, the
          // PRE-SUBMISSION draft, while the retry is built from `wireContent`
          // - the submitted document, which carries annotation crop atoms the
          // draft never had. A crop digest sent bare here would be retracted by
          // nothing without this field.
          sentContentHashes: hashOnlyImageHashes(content),
          restoreWorktreeIntent: recovery.worktreeIntent,
          displayWorktreeIntent: recovery.worktreeIntent,
          messageConfirmedByHost: false,
          deliveryPolicy: recovery.deliveryPolicy,
          // The marker that makes this the LAST attempt: a second refusal of
          // this record surfaces instead of retrying again.
          hashOnlyRetry: true,
          wireContent: content,
          createdAt: recovery.sentAt,
        },
        // Re-keyed to the NEW action id. Carrying the original echo through
        // unchanged registered it under the SETTLED id, which the cleanup
        // below then removed as a leftover - so the row vanished entirely,
        // the exact failure the message-id reuse exists to prevent.
        // `sendAction` dedupes by message id, so this REPLACES the old echo
        // in place rather than adding a second.
        pendingUserMessage:
          recovery.pendingUserMessage === null
            ? null
            : { ...recovery.pendingUserMessage, clientActionId },
      });
      if (sent === null) {
        abandonHashOnlyRecovery(recovery, recovery.reason, false);
        return;
      }
      // The sticky sweep evidence follows the send, not the id. A retry mints
      // a NEW `clientActionId`, so without this hand-across the record is
      // keyed to an action that no longer exists and the retry's own handoff
      // starts from nothing - which reads as "the worktree is still there"
      // for a directory this send already knows is gone. Same frozen intent,
      // same facts, new owner.
      const carriedEvidence = stickySweptByAction.get(recovery.clientActionId);
      if (carriedEvidence !== undefined) {
        stickySweptByAction.set(clientActionId, carriedEvidence);
        stickySweptByAction.delete(recovery.clientActionId);
      }
      // Only now. `sendAction` already deduped `pendingUserMessages` by message
      // id, so the echo was replaced rather than doubled; what is left is the
      // settled original's queue row and the recovery record itself, retired
      // in one step so nothing renders twice and nothing is unrooted in
      // between.
      // R6: the host's follow-up notice for the ORIGINAL refusal can arrive
      // after this dispatch (it appends and awaits a failure event first), so
      // retiring the recovery here would let that notice through and make a
      // successful retry loud. The id stays suppressed until the notice is
      // actually seen, or a bounded time elapses.
      suppressNoticeAfterDispatch(recovery.clientActionId);
      set((state) => ({
        hashOnlyRecoveries: withoutRecordKeyGeneric(
          state.hashOnlyRecoveries,
          recovery.clientActionId,
        ),
        // The settled action's row goes and the retry's takes its place, in
        // ONE step so the user never sees a gap. `sendAction` does not paint
        // this - `sendMessage` appends it separately - so without re-painting
        // here a queued send's row simply vanished on dispatch and did not
        // come back until the host's next queue snapshot. Only re-painted
        // when the original actually had one: the retry must reproduce what
        // that send did, not invent a row for a send that never had one.
        queue: repaintOptimisticQueueRowForRetry({
          queue: removeOptimisticQueuedItemByClientActionId(
            state.queue,
            recovery.clientActionId,
          ),
          recovery,
          clientActionId,
          content,
        }),
        // Only the SETTLED action's echo, which `sendAction`'s message-id
        // dedupe has normally already replaced. A safety net for the case
        // where it has not, and it cannot touch the retry's own row because
        // that one carries the new id.
        pendingUserMessages: state.pendingUserMessages.filter(
          (message) => message.clientActionId !== recovery.clientActionId,
        ),
      }));
      // The retry TAKES OVER the pick, rather than merely releasing the
      // original's bookkeeping.
      //
      // Releasing alone (the first version) left the re-staged pick with no
      // dispatch owner at all: the retry carried it on the wire, but
      // `stagedWorktreeIntentAwaitsDispatchFrom(key, retryId)` answered false,
      // so if the retry was ALSO refused the loud hand-back returned the text
      // without the worktree. For a queued send that is the whole exposure -
      // the host defers materialization to dequeue, so neither attempt ever
      // applied the pick, and the user's next Enter would run the restored
      // prompt against the chat's previous binding with no sign anything was
      // dropped.
      //
      // Order matters: release the ORIGINAL's revision entry first (scoped, so
      // a newer user pick is untouched), then consume under the retry's id so
      // the mark names the action that is actually in flight.
      // Transfer dispatch ownership to the retry, but ONLY while the slot
      // still holds the pick this recovery re-staged.
      //
      // `consumeForDispatch` is unconditional - it takes whatever is standing
      // there - so calling it blind consumed a pick the USER staged during the
      // recovery, for their next prompt. That is the exact overwrite this
      // finding warned against, and two existing tests caught it immediately.
      //
      // The recorded revision is the evidence, the same evidence
      // `releaseStagingRevisionFor` scopes its release by: if anything has
      // touched the slot since the re-stage, the newer pick is not ours, the
      // retry does not own it, and a second refusal correctly declines to hand
      // it back. Read BEFORE the release, which clears the entry.
      const ownedRevision = stagingRevisionByRestoredAction.get(
        recovery.clientActionId,
      );
      const slotUntouched =
        ownedRevision !== undefined &&
        accountWriteLifetimeCurrent(ownedRevision.lifetime) &&
        (useWorktreeIntentStagingStore.getState().revisionByKey[
          worktreeStagingKeyString(ownerStagingKey)
        ] ?? 0) === ownedRevision.revision;
      releaseStagingRevisionFor(recovery.clientActionId);
      if (slotUntouched) {
        // Marks the slot dispatched BY this action id - the evidence
        // `stagedWorktreeIntentAwaitsDispatchFrom` reads when deciding whether
        // a rejection of the RETRY may hand the pick back with the prompt.
        // Without it the retry carried the pick on the wire but owned nothing,
        // so a second refusal returned the text and silently dropped the
        // worktree.
        useWorktreeIntentStagingStore
          .getState()
          .consumeForDispatch(ownerStagingKey, clientActionId);
      }
      // The queue slice moved here too.
      commitWholeSetSliceBudget();
    };

    /**
     * Hold a steer the host refused because it would end the running turn and
     * was sent unconfirmed. The queue's confirm dialog asks the person
     * (`steerRestartRefusals`), so the refusal is not an error to show.
     *
     * A named function rather than an inline branch because `onActionAck` is
     * already at this workspace's complexity ceiling.
     */
    const holdSteerRestartRefusal = (frame: ChatActionAckFrame): void => {
      const steer = steersAwaitingAck.get(frame.clientActionId);
      steersAwaitingAck.delete(frame.clientActionId);
      if (
        frame.status !== "rejected" ||
        frame.action !== "queueSteerNow" ||
        frame.code !== QUEUE_STEER_RESTART_UNCONFIRMED_CODE
      ) {
        return;
      }
      const refusedSteer = pendingActionForId(
        get().pendingActions,
        frame.clientActionId,
      );
      if (
        steer === undefined ||
        refusedSteer === null ||
        refusedSteer.queueItemId === null
      ) {
        return;
      }
      suppressNoticeAfterDispatch(frame.clientActionId);
      const refusal: SteerRestartRefusal = {
        clientActionId: frame.clientActionId,
        queueItemId: refusedSteer.queueItemId,
        newSettings: steer.newSettings,
        reasons: frame.steerRestartReasons ?? [],
        initiatorId: steer.initiatorId,
        turnId: get().activeTurn?.turnId ?? null,
        editSettings: steer.editSettings,
      };
      set((state) => ({
        steerRestartRefusals: [...state.steerRestartRefusals, refusal],
      }));
    };

    /**
     * Take over a `MISSING_ATTACHMENT_BYTES` rejection this client can quietly
     * fix, and answer whether it did.
     *
     * A named function rather than an inline branch because `onActionAck` is
     * already at this workspace's complexity ceiling, and because "did the
     * silent path claim this ack" is exactly the kind of question a caller
     * should be able to read in one line.
     *
     * Placed by its CALLER after the worktree re-stage and before every
     * surface - see the call site for why both halves of that position matter.
     */
    const beginHashOnlyRecovery = (
      frame: ChatActionAckFrame,
      rejectedPending: PendingChatAction,
    ): boolean => {
      const retry = hashOnlyRetryForRejection(
        frame,
        rejectedPending,
        options.hostId,
      );
      if (retry === null) return false;
      // The host refuses a resend of a message its delivery view names only
      // once that opening is withdrawn, and a withdrawal is final: a retry
      // would be refused the same way. The view hands the prompt back, and the
      // loud path below stays silent for it (`rejectionSurfaces`).
      if (messageDeliveryNames(get().messageDelivery, retry.messageId)) {
        return false;
      }
      // No first-writer-wins any more: the map gives every refusal its own
      // custody, so two hash-only sends refused close together BOTH recover.
      // The old single slot forced a choice between clobbering the first and
      // pushing the second onto the loud path, where it then took the
      // restoration slot and left the first with nowhere to hand back to.
      // Re-entry for the SAME action is still refused - that would be a second
      // recovery of one send.
      if (Object.hasOwn(get().hashOnlyRecoveries, frame.clientActionId)) {
        return false;
      }
      if (
        retry.restore.draftDeliveries !== undefined &&
        !prepareDesktopChatImageRetry(
          chatDraftScope,
          retry.messageId,
          retry.clientActionId,
        )
      )
        return false;
      // Carried so the retry can re-register the same echo under its new
      // action id. A QUEUED send has none - which is exactly why the recovery
      // record has to exist at all, since for those it is the only trace of
      // the send while recovery runs.
      const echo =
        get().pendingUserMessages.find(
          (message) => message.clientActionId === frame.clientActionId,
        ) ?? null;
      const recovery: HashOnlyRecoveryState = {
        ...retry,
        pendingUserMessage: echo,
        hadOptimisticQueueRow: get().queue.items.some(
          (item) =>
            item.queueItemId === optimisticQueuedItemId(frame.clientActionId),
        ),
      };
      // The settled ACTION goes - the host has answered it, and leaving it in
      // `pendingActions` would have it pretending to be a wire request a
      // reconcile could hand back. Everything that PRESENTS the send stays:
      // the optimistic queue row, and the transcript echo if it has one. The
      // recovery record takes over custody of both, so the send is
      // continuously rooted, continuously visible and continuously restorable
      // for the whole of the await that follows. Nothing is retired until the
      // retry is actually on the wire.
      set((state) => ({
        pendingActions: withoutPendingAction(
          state.pendingActions,
          frame.clientActionId,
        ),
        hashOnlyRecoveries: {
          ...state.hashOnlyRecoveries,
          [frame.clientActionId]: recovery,
        },
      }));
      // SYNCHRONOUSLY, before anything can run. The subscription only watches
      // consumers that already exist, so a deletion fact sitting in the host
      // ledger at this moment belongs to this recovery and nothing will tell
      // it: the next stage from another chat clears the ledger and the
      // subscription's first callback finds nothing to capture. Observing
      // here is what makes the sticky record an actual record of what was
      // true when this send's custody began.
      observeSweptForAction(frame.clientActionId, recovery.worktreeIntent);
      void runHashOnlyInlineRetry(recovery);
      return true;
    };

    const recoverOrRefuseTakenSend = (
      frame: ChatActionAckFrame,
      pending: PendingChatAction | null,
    ): "retrying" | "displaced" | "ordinary" => {
      if (pending === null) return "ordinary";
      if (beginHashOnlyRecovery(frame, pending)) return "retrying";
      if (
        pending.action === "send" &&
        pending.messageId !== null &&
        pending.restore?.draftDeliveries !== undefined
      )
        return chatDraftScope !== null &&
          returnDesktopDraftTake(chatDraftScope, pending.messageId, {
            clientActionId: pending.clientActionId,
            fromChat: true,
          }) === "displaced"
          ? "displaced"
          : "ordinary";
      return "ordinary";
    };

    /**
     * The blob-ack retractions this ack owes, and the one record its updater
     * still needs afterwards.
     *
     * The arms and why they divide are enumerated on
     * {@link forgetRefusedContentBlobAcks}; they are gathered here because they
     * are one class, and because `onActionAck` is at this workspace's
     * complexity ceiling with them inlined.
     *
     * RETURNING the cancel restoration rather than letting the caller re-read
     * it is the load-bearing part. It has to be read BEFORE the `set` that
     * clears the entry, and a second read is a second chance to get that order
     * wrong - which is not hypothetical here, since the whole reason this
     * record exists is that the accepted cancellation destroys the row it
     * describes.
     *
     * Called AFTER `beginHashOnlyRecovery` has declined, never before: see the
     * ordering docblock on the handler for why nothing here may run on an ack
     * the silent recovery took over.
     */
    const retractRefusedBlobAcksForAck = (
      frame: ChatActionAckFrame,
      rejectedPending: PendingChatAction | null,
    ): PendingCancelRestoration | null => {
      // THE arm a `MISSING_ATTACHMENT_BYTES` refusal actually reaches.
      if (rejectedPending !== null && rejectedPending.restore !== null) {
        forgetRefusedContentBlobAcks(
          options.hostId,
          rejectedPending.restore.content,
        );
      }
      // The same retraction for an action that carried content but hands back
      // no prompt - today, edit-and-resend. `restore` is null there by design
      // (an edit re-opens its own editor), so the branch above cannot see it,
      // and gating the memo on `restore` is what left every refused edit
      // believing this host still held its bytes: the next Edit skipped the
      // upload at `confirmAttachmentsByHash` and was refused identically, with
      // no way out but reloading the window.
      if (
        rejectedPending !== null &&
        rejectedPending.sentContentHashes !== null
      ) {
        invalidateDraftBlobConfirmations(
          options.hostId,
          rejectedPending.sentContentHashes,
        );
      }
      // A REFUSED content edit hands its text back as well, so whatever it is
      // sent as next must re-upload its bytes for the same reason.
      const refusedQueueEdit =
        frame.status === "rejected"
          ? queueEditRecordForAction(
              get().queueEditRecords,
              frame.clientActionId,
            )
          : null;
      if (refusedQueueEdit?.editActionId === frame.clientActionId) {
        forgetRefusedContentBlobAcks(
          options.hostId,
          refusedQueueEdit.restore.content,
        );
        // The frame's own document as well: it can name an image the
        // composer's does not (an annotation crop added on the way out), and a
        // resend would otherwise send that hash bare into the same refusal.
        forgetRefusedContentBlobAcks(
          options.hostId,
          refusedQueueEdit.wireContent,
        );
      }
      // Arm 4 of the same class: an ACCEPTED cancel of a setup-failed row hands
      // its prompt back, so the resend must re-upload its bytes for the same
      // reason a refused send must.
      const cancelRestoration =
        frame.status === "accepted"
          ? (get().pendingCancelRestorations[frame.clientActionId] ?? null)
          : null;
      if (cancelRestoration !== null) {
        forgetRefusedContentBlobAcks(
          options.hostId,
          cancelRestoration.restore.content,
        );
      }
      return cancelRestoration;
    };

    // What this chat offered the host on its latest subscribe, and the rewrite
    // of the host's resumed answer back into a whole stream. See
    // `skeleton-resume-offer.ts`.
    const skeletonResumeOffers = createSkeletonResumeOfferHolder();
    // This chat's slot in the bounded resume cache. A completed stream writes
    // it once; disposal never hashes or serializes a transcript.
    const skeletonCacheKey: SkeletonResumeCacheKey = {
      userId: options.userId,
      hostId: options.hostId,
      epicId: options.epicId,
      chatId: options.chatId,
    };

    let identityMatchReported = false;

    function mayUsePoolChatIdentity(): boolean {
      return (
        expectedPoolOwner === null || get().poolSnapshotSubscriptionId !== null
      );
    }

    function isQualifiedTurnCompletion(turnId: string): boolean {
      return get().activeTurn?.turnId === turnId && mayUsePoolChatIdentity();
    }

    function acceptPoolSnapshot(snapshot: {
      readonly chat: { readonly id: string; readonly userId: string };
      readonly access: { readonly ownerUserId: string };
    }): boolean {
      if (expectedPoolOwner === null) return true;
      // The access owner comes from the cloud row and the payload identity
      // from its indexed head. The head's host is only capture provenance:
      // an authority transfer can leave the same head on a different host.
      if (
        snapshot.access.ownerUserId === expectedPoolOwner &&
        snapshot.chat.userId === expectedPoolOwner &&
        snapshot.chat.id === options.chatId
      ) {
        if (!identityMatchReported && !disposed) {
          identityMatchReported = true;
          options.poolRead?.onIdentityMatched?.();
        }
        return true;
      }
      set({
        connectionStatus: "closed",
        snapshotLoaded: false,
        poolSnapshotSubscriptionId: null,
        poolChatIdentityMismatch: true,
      });
      closeStreamClient();
      return false;
    }

    function acceptedWindowedSnapshotState(
      snapshot: ChatWindowedSnapshotFrame["snapshot"],
      accepted: boolean,
    ): Partial<ChatSessionState> {
      if (!accepted) return {};
      return {
        codexGoal: snapshot.codexGoal ?? null,
        ...(poolSessionId !== null
          ? {
              poolSnapshotSubscriptionId: `${poolSessionId}:${connectionEpoch}`,
            }
          : {}),
      };
    }

    /**
     * Whether a close is said where it happens, so no notification repeats
     * it: a pool index close, or a chat its host set aside, whose card says
     * so with Report.
     */
    function closeExplainsItself(reason: StreamCloseReason | null): boolean {
      return (
        poolIndexCloseCode(reason) !== null ||
        (reason?.kind === "fatalError" &&
          reason.details.code === CHAT_SET_ASIDE_CODE)
      );
    }

    function poolIndexCloseCode(
      reason: StreamCloseReason | null,
    ): string | null {
      if (poolSessionId === null || reason?.kind !== "fatalError") return null;
      const { code } = reason.details;
      return code === "CHAT_INDEX_BUILD_FAILED" ||
        code === "CHAT_INDEX_UNAVAILABLE"
        ? code
        : null;
    }

    const callbacks: Omit<ChatStreamCallbacks, "onConnectionStatus"> & {
      readonly applyStatus: (
        event: ChatStreamStatus,
        poolCopyRefusal: PoolChatCopyRefusal | null,
      ) => void;
    } = {
      onSnapshot: (frame) => {
        // The adapter emits synchronously. Keeping the callback itself free of
        // projection writes is the proof that the legacy arm is behind the
        // runtime seam rather than a parallel store mutation path.
        legacyTranscriptAdapter.ingestSnapshot(frame);
      },
      onWorktreeStateChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set({
          worktreeBinding: frame.worktreeBinding,
          missingWorktreePaths: frame.missingWorktreePaths,
        });
        advanceDeferredSnapshotAux(() => ({
          worktreeBinding: frame.worktreeBinding,
          missingWorktreePaths: frame.missingWorktreePaths,
        }));
      },
      onManagedCommandsChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // The frame carries the whole set, so a dropped one can never strand a
        // stale row - the next frame replaces everything either way.
        set({ managedCommands: frame.managedCommands });
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux(() => ({
          managedCommands: frame.managedCommands,
        }));
      },
      onHeldUpdatesChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // Whole set, same as the command list above: a hold clearing is the
        // ABSENCE of a row, so a delta shape would need a removal frame the
        // host has no reason to send.
        set({ heldUpdates: frame.heldUpdates });
        advanceDeferredSnapshotAux(() => ({ heldUpdates: frame.heldUpdates }));
      },
      onPersonWriteChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        const nextPersonWrite: ChatPersonWriteAnswer = {
          chatKind: frame.chatKind,
          refusal: frame.personWriteRefusal,
        };
        const current = get();
        if (
          streamClient?.accessPublicationProtocolSupported?.() === false &&
          current.accessVerdictEpoch === connectionEpoch &&
          current.access !== null
        ) {
          const derived = derivePreV163AccessPublication({
            servingHostId,
            access: current.access,
            personWrite: nextPersonWrite,
          });
          set({
            personWrite: nextPersonWrite,
            ...derived,
            subscriberMayAct: subscriberMayActAfterSnapshot(
              derived.accessVerdict,
              current.access.canAct,
              current.subscriberMayAct,
            ),
          });
          return;
        }
        set({ personWrite: nextPersonWrite });
      },
      onAccessPublicationChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // Before the new connection's snapshot, only a refusal applies: a
        // removed access wins at once, and a grant waits for the snapshot.
        const current = get();
        if (
          current.accessVerdictEpoch !== connectionEpoch &&
          (current.accessVerdictEpoch === null ||
            frame.accessVerdict.kind !== "refused")
        ) {
          return;
        }
        set((state) => ({
          chatRole: frame.chatRole,
          accessVerdict: frame.accessVerdict,
          publication: frame.publication,
          // The frame carries no `access`: an `unavailable` verdict here
          // leaves the last answer as it was.
          subscriberMayAct: ownerControlAnswer(
            frame.accessVerdict,
            state.subscriberMayAct,
          ),
        }));
        setTriggerAccess(triggerGrant(get()));
        waitingTriggers.refresh();
      },
      onChatHistoryChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        const current = get().history;
        if (
          historyConnectionEpoch === connectionEpoch &&
          current !== null &&
          frame.history.revision < current.revision
        ) {
          return;
        }
        historyConnectionEpoch = connectionEpoch;
        set((state) => ({
          history: frame.history,
          retryingHistoryFromRevision:
            state.retryingHistoryFromRevision !== null &&
            frame.history.revision > state.retryingHistoryFromRevision
              ? null
              : state.retryingHistoryFromRevision,
        }));
      },
      onCodexGoalChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set({ codexGoal: frame.codexGoal });
      },
      onPortForwardsChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // Whole set, same as the two above: a stopped forward is the ABSENCE
        // of a row, so there is no removal frame to lose.
        set({ portForwards: frame.portForwards });
        advanceDeferredSnapshotAux(() => ({
          portForwards: frame.portForwards,
        }));
      },
      onThinkingTokens: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // Turn-scoped: applied only while `turnId` is the live active turn. A
        // frame that races past its own turn's end is simply not applied - the
        // turn-end `turnStateChanged` already cleared the number.
        const reading = { turnId: frame.turnId, estimate: frame.estimate };
        const current = get().thinkingTokens;
        const next = thinkingTokensAfterFrame(
          current,
          get().activeTurn,
          reading,
        );
        if (next !== current) set({ thinkingTokens: next });
        advanceDeferredSnapshotAux((held) => ({
          thinkingTokensEstimate:
            thinkingTokensAfterFrame(
              thinkingTokensFromSnapshot(
                held.activeTurn,
                held.thinkingTokensEstimate,
              ),
              held.activeTurn,
              reading,
            )?.estimate ?? held.thinkingTokensEstimate,
        }));
      },
      // ─── The windowed line (`chat.subscribe@1.8`) ────────────────────────
      //
      // Live: `chatSubscribeV18` is registered, so two `1.8`-capable peers
      // negotiate onto this handler. Against an older peer negotiation still
      // settles on that peer's minor and the legacy handlers above serve the
      // session instead.
      onWindowedSnapshot: (frame) => {
        const snapshotConnectionEpoch = connectionEpoch;
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        if (
          isStaleSnapshotEpoch(
            get().transcriptWindow.epoch,
            frame.snapshot.transcriptEpoch,
            frame.snapshot.indexRevision,
          )
        ) {
          return;
        }
        if (!acceptPoolSnapshot(frame.snapshot)) return;
        finishOpen("snapshot");
        noteSendSnapshot(frame.snapshot.tail.messages, frame.snapshot.queue);
        windowedLine = true;
        // NEITHER the dedup slot nor the ledger is cleared here, and both
        // decisions are deferred to below for the same reason. A snapshot is
        // not only a reconnection on this line: an aux-only rebroadcast (a
        // queue change, an approval) arrives through this same handler at the
        // SAME epoch and preserves every span, and treating one as a
        // connection reset makes a large `loadRange` answer still travelling on
        // the BULK lane arrive untracked and be rejected as stale. Repeated aux
        // snapshots could therefore discard every slow response in turn and
        // leave the visible gap unhydrated indefinitely.
        const epochBeforeSnapshot = get().transcriptWindow.epoch;
        // The resnapshot entry deliberately does NOT close here. The answer
        // that obligation is waiting for is authority movement - a rebuild
        // announcement, a rebase, or a void - and the boundary block after
        // the fold closes it there. An aux-only rebroadcast through this same
        // handler is not that answer, and closing per aux frame would re-send
        // one resnapshot per approval or queue change while the real answer
        // is still streaming.
        //
        // Before the fold: reconcile buffered deltas against the incoming tail
        // so matching held rows fold first, cold rows seated by this tail do
        // not replay covered deltas, and deferred writes for another turn never
        // mutate an older published turn. Skip a same-epoch straggler whose
        // transcript tail `seatWindowedSnapshot` will refuse.
        drainBufferedDeltasBeforeWindowedSnapshot(frame.snapshot);
        // Budgeted here as well as in `onRange`, because seating a tail is the
        // OTHER way this window grows: `insertSpan` has exactly two callers
        // (`applyWindowedSnapshot` and `applyRangeResponse`) and leaving one
        // unbudgeted means a reader who hydrated scrollback and then stopped
        // asking for ranges accumulates every completed turn's tail without
        // the budget ever running.
        const windowBeforeSnapshot = get().transcriptWindow;
        const seated = seatWindowedSnapshot(
          windowBeforeSnapshot,
          frame.snapshot,
          // The STORE's active turn, not the frame's: the held-copy
          // preference is about the client's current delta-rewrite state,
          // and a completion snapshot whose frame already settled the turn
          // must still not displace a fresher held copy while the store is
          // mid-handoff.
          get().activeTurn?.turnId ?? null,
        );
        // The fold returns its input BY IDENTITY when it refuses the frame (a
        // stale-epoch snapshot with a concrete revision, a same-epoch
        // straggler), and every acceptance mints a new window - so identity IS
        // the acceptance fact, read before the evict below can obscure it.
        const snapshotAccepted = seated !== windowBeforeSnapshot;
        const proof = noteAcceptedWindowedSnapshot(
          frame.snapshot,
          snapshotAccepted,
        );
        let window = evictTranscriptWindowToBudget(
          seated,
          TRANSCRIPT_WINDOW_MAX_BYTES,
          visibleTranscriptRange,
          // The FRAME's pair, not the store's: this runs before the snapshot's
          // judgement and pending list are published, and protecting the rows
          // the PREVIOUS snapshot was blocked on would protect the wrong ones
          // for exactly the beat that matters. A held read (a bot thread's
          // post on show) is the store's own and outlives every frame.
          [
            ...pendingInterviewOrdinals(
              frame.snapshot.derived.interviewAnswerability,
              frame.snapshot.pendingInterviews,
            ),
            ...get().heldReadOrdinals,
            ...get().readerHeldOrdinals,
          ],
        );
        // NOW the boundary decision, with the applied window in hand - the
        // fold runs FIRST, deliberately, so everything below reads post-fold
        // authority.
        //
        // Three cases and only three, the same three the dedup slot has
        // always released on: a rebuild announcement (`indexRevision: null` -
        // a reconnect mints a fresh subscriber whose index state is `none`,
        // and its request really did die with the previous connection), a
        // REBASE (the epoch moved, so every outstanding ordinal denotes a row
        // in a space this client has left), and a VOIDED index (this snapshot
        // proved the held index unusable). An aux-only rebroadcast is none of
        // them and releases nothing: aux frames arrive per approval and queue
        // change while preserving every span, and treating one as a boundary
        // would let a steady drip discard every slow `loadRange` answer in
        // turn - the starvation the old same-epoch protection existed for.
        //
        // At a boundary the ledger SUBSUMES rather than merely clears. Every
        // open range entry is replaced at once - its ordinals and its age say
        // nothing in the rebuilt index, so its answer seats only the rows
        // whose bodies that index describes (`provenRangePart`) - and a
        // rebuild announcement opens the skeleton-completion entry that
        // carries the subsumed obligations to a
        // guaranteed-within-budget close, after which the planner (which is
        // never gated on the open entry) re-derives every remaining gap from
        // the fresh skeleton. The lineage evidence the image tiebreak reads
        // is invalidated on the same edge. A row seated from an answer framed
        // before the boundary needs none: its digest covers its images.
        const rebased = window.epoch !== epochBeforeSnapshot;
        // Gated on the fold ACCEPTING the frame, not only on what the frame
        // claims: a refused straggler leaves the window unchanged, and if
        // that window was already invalidated (a void awaiting its rebuild),
        // an ungated boundary would fire on a frame that moved nothing -
        // dropping the open resnapshot entry in exactly the invalidated
        // stretch its dedup protects, and wiping lineage evidence for
        // comparisons still in the air.
        if (
          snapshotAccepted &&
          (frame.snapshot.indexRevision === null ||
            rebased ||
            window.invalidated)
        ) {
          resetHydration(window.epoch);
          recovery.authorityBoundary({
            epoch: window.epoch,
            announcesRebuild: frame.snapshot.indexRevision === null,
          });
          // The boundary subsumes the repair obligation, budget included. An
          // authoritative snapshot re-seats the turn's body from the host,
          // which IS the repair the catch-up was asking for - carrying the
          // obligation across would retire the row the boundary just made
          // current, and carrying an exhausted budget across would deny the
          // next episode the rounds it is entitled to.
          forgetCatchUpBudget();
          invalidateUnconfirmedColdOrdinals();
          imageWitnesses.invalidateAll();
          clearBufferedDeltasForSnapshotBoundary(rebased, window);
        }
        window = reconcileUnconfirmedColdSnapshotWrites({
          window,
          snapshot: frame.snapshot,
          snapshotAccepted,
          rebased,
        });
        if (window.skeletonComplete) {
          recovery.skeletonCompleted(window.epoch);
        }
        // The rebuild boundary for the summary generation tracker. `null` is
        // the host saying it holds no index for THIS subscriber and is about
        // to rebuild one (see `applyWindowedSnapshot`'s own doc) - and the
        // summary chunks are emitted only during that rebuild, so a `null`
        // revision is exactly "a re-stream is coming, from a counter that may
        // have restarted". Resetting to `-1` makes whatever generation that
        // re-stream carries - including the host's first, `1` - a change.
        //
        // Keyed on the revision and NOT on "a snapshot arrived": an aux-only
        // re-broadcast comes through this same handler at a live revision and
        // sends no chunks at all, so resetting there would make the next chunk
        // of the CURRENT stream look foreign and fire `requestSummaryRestream`
        // - a restream livelock under any steady aux traffic. Same reasoning
        // as the summaries themselves, below.
        if (frame.snapshot.indexRevision === null) {
          accumulatedSummaryGeneration = -1;
          assemblingSummaries = null;
          accountSummaryAssembly(null);
          recovery.resetSummaryStream();
          // The retained array is now the PREVIOUS generation's, so it vouches
          // for nothing until a replacement chunk lands - including when its
          // length already equals the authoritative count.
          set(summaryTrustState());
        }
        // The window and the snapshot's aux ride the fold's own `set` (or the
        // deferral's single `set`) rather than being published here first - a
        // beat of "new spans, old rendered models" reads to the row merge as
        // renderer suppression of a real row.
        applyOrDeferWindowedSnapshot(frame, window, proof, {
          transcriptWindow: window,
          // The chat's own host's answer to a person's write lands with the
          // transcript it was stated beside, in the same notification.
          personWrite: personWriteOf(frame.snapshot),
          ...accessPublicationFromSnapshot(frame.snapshot),
          ...nextSnapshotHistory(frame.snapshot),
          ...acceptedWindowedSnapshotState(frame.snapshot, snapshotAccepted),
          transcriptDerived: frame.snapshot.derived,
          // Seated at arrival on both paths: a card reads its block from the
          // transcript, so an entry ahead of its row draws nothing.
          pendingRequests: frame.snapshot.pendingRequests,
          settledRequests: withSettledRequests(
            get().settledRequests,
            frame.snapshot.pendingRequests,
          ),
          accumulatedFileChangeCount: frame.snapshot.accumulatedFileChangeCount,
          // A rebase replaces the coordinate space, so a pending "this row was
          // rewritten while cold" note is about rows that no longer exist under
          // these ordinals. The announcements hook drops its own consumption
          // record on the same edge.
          ...(rebased
            ? { coldRewrittenMessageIds: EMPTY_COLD_REWRITTEN_IDS }
            : {}),
          // Deliberately NOT resetting `accumulatedFileChangeSummaries` here.
          //
          // A re-stream already resets it: the host chunks the whole set from
          // `fromIndex: 0`, and the splice below turns that first chunk into
          // `slice(0, 0) + summaries`, so the assembled list ends at exactly
          // the new total and no entry of a previous set can outlive it.
          //
          // And a snapshot is NOT proof that a re-stream is coming. The host
          // re-streams the summaries whenever they CHANGED - the reconcile runs
          // ahead of every index branch, so a turn that replaces them while
          // leaving every ordinal intact still delivers them - but it compares
          // what this subscriber was last sent by identity, so an UNCHANGED set
          // is never re-sent. An aux-only re-broadcast - a queue change, an
          // approval - therefore carries no chunks at all, and clearing here
          // would empty the panel on the next approval and leave it empty, with
          // the header still counting the files it can no longer list.
        });
        noteCardSnapshot(
          frame.snapshot,
          snapshotConnectionEpoch,
          snapshotAccepted,
        );
        commitChatWindowBudget(window);
        // An aux-only re-broadcast - a queue change, an approval - clears the
        // resnapshot latch and `invalidated` while sending no chunks at all
        // (see the comment just above). If the re-stream this client asked for
        // was itself dropped, nothing else would ever ask again: the partial
        // index would simply read as valid. `true` because the apply above may
        // have DEFERRED, so completeness cannot be read here yet.
        armStreamCompletionWatchdog({
          readCompleteness: false,
          // A rebuild is a fresh stream starting, so it restarts the clock; an
          // aux-only re-broadcast carries no chunk and must not. Same
          // `indexRevision === null` discriminator the summary-generation reset
          // above and the window's own skeleton-coverage reset read.
          //
          // OR a rebase, which is not the same condition and is easy to miss: a
          // reindex can move the epoch while the host still HOLDS this
          // subscriber's index, so the revision is a real number. A timer left
          // running from the previous epoch is inert - its fire-time check
          // returns on the epoch mismatch - so preserving it there would leave
          // the new coordinate space with no watchdog at all.
          restartDeadline: frame.snapshot.indexRevision === null || rebased,
        });
        seatHeldAnswers();
        requestPlannedHydration();
      },
      onSkeletonChunk: (frame) => {
        // `!windowedLine` covers the downgrade reset in `onSnapshot` above: a
        // windowed frame straggling in after a legacy snapshot has replaced
        // the transcript must not rebuild windowed state - or worse, republish
        // `messages` from the emptied window over the legacy transcript.
        if (
          disposed ||
          !windowedLine ||
          !matchesChat(options, frame.epicId, frame.chatId)
        ) {
          return;
        }
        // Can DROP bodies, not just add entries: this is where a tail seated
        // with no ids to check against finally meets the rows it claimed.
        //
        // A resumed stream's first chunk is applied as the whole-stream chunk
        // it stands for, so everything below sees an ordinary stream.
        const before = get().transcriptWindow;
        const chunk = skeletonResumeOffers.resolveChunk(
          frame.chunk,
          frame.retainedRows,
        );
        const window = applySkeletonChunk(before, chunk);
        if (recovery.hasOpenRanges()) {
          const revised = restreamBodyObservations(before, chunk);
          if (revised.length > 0) {
            recovery.observeIndexedBodies(window.skeleton, revised);
            markHydrationRangesSuperseded({
              epoch: window.epoch,
              invalidated: recordSharingOrdinals(before, revised),
            });
            const waiting = inFlightHydrationRequest;
            if (waiting !== null && hydrationWaitWasSuperseded(waiting)) {
              reconsiderPassiveRead(recovery.range(waiting.requestId));
              clearInFlightHydration();
            }
          }
        }
        // The rebuild's guaranteed close: `skeletonComplete` is what
        // discharges the skeleton-completion entry the announcement opened.
        if (window.skeletonComplete) {
          recovery.skeletonCompleted(window.epoch);
        }
        publishWindowedTranscript(window, null);
        if (window.skeletonComplete && !window.invalidated) {
          if (expectedPoolOwner === null)
            rememberSkeletonForResume(skeletonCacheKey, window);
        }
        // Re-arms while the skeleton is still short, disarms once it covers
        // `rowCount`. A stream that simply stops after a non-final chunk is
        // otherwise indistinguishable from one still in progress.
        armStreamCompletionWatchdog({
          readCompleteness: true,
          restartDeadline: true,
        });
        seatHeldAnswers();
        requestPlannedHydration();
      },
      onIndexChanged: (frame) => {
        // Same downgrade guard as `onSkeletonChunk`.
        if (
          disposed ||
          !windowedLine ||
          !matchesChat(options, frame.epicId, frame.chatId)
        ) {
          return;
        }
        const activeTurnId = writingTurnId();
        // The streaming turn's own index echo supersedes nothing: the deltas
        // that produced it have already rewritten the held records, so an
        // answer in flight for that turn's rows is not stale. Discarding it
        // anyway is a starvation loop on a chat dominated by one long turn -
        // every answer arrives after the next echo and hydration never lands.
        //
        // The exemption is NOT gated on the client holding a copy of the
        // turn, and it used to be. That gate read as the conservative half of
        // the choice and was the loop's own trigger: the state in which the
        // window holds no copy - the live record retired by a seated span,
        // that span then dropped or its answer discarded - is precisely the
        // state every later echo then re-created. Each echo superseded the
        // request in flight for the row, the discarded answer re-planned a
        // new one, and the next echo (one per approval on a tool-heavy turn,
        // sixty-odd on the turn that surfaced this) caught that one too. The
        // row stayed a placeholder for the life of the turn and, with nothing
        // backing it, the turn's live copy was not drawn either - only the
        // status chip. The completion rebase was the first thing that seated
        // it.
        //
        // What the gate was protecting is real and is handled differently: a
        // copy the window does not hold is not being rewritten - its deltas
        // are dropped - so an answer sliced before those deltas seats a body
        // that trails the host, and a hydrated row is never re-asked for. So
        // the seat is allowed, and the row is marked UNSOUND instead
        // (`catchUpBudget`, read in `onRange`): the client's copy is not what
        // the host would serve, and stays so until an answer provably closes
        // the gap. That puts a trailing body on screen for a round trip rather
        // than no body for the whole turn.
        //
        // Folded FIRST, but not published yet - the two orderings this has to
        // satisfy pull in opposite directions and this is what satisfies both.
        //
        // `supersedeInFlightHydration` must read the PRE-fold window, because
        // it compares against the epoch each in-flight request was framed
        // against and the fold can move it. But it must not run for a frame
        // the window REJECTS: `applyIndexChange` drops a duplicated or
        // reordered same-epoch frame on `indexRevision <= window.indexRevision`
        // and changes nothing, while the supersede has already marked a valid
        // in-flight request - so its answer is discarded and re-asked for a
        // frame that moved nothing, extending the placeholders it was going to
        // fill. Repeated stragglers can keep a range from ever settling.
        //
        // Computing the fold without `set` gives both: `get()` still returns
        // the pre-fold window below, and identity tells us whether the frame
        // was accepted. Deliberately NOT a second copy of the acceptance rule -
        // the epoch, revision and rebuild-suspension checks are intricate
        // enough that a mirror of them here would drift.
        const beforeFold = get().transcriptWindow;
        let window = applyIndexChange(beforeFold, {
          epoch: frame.epoch,
          rowCount: frame.rowCount,
          indexRevision: frame.indexRevision,
          changes: frame.changes,
          activeTurnId,
        });
        const rewritten =
          bodyInvalidatingOrdinals(frame.changes) === "all"
            ? null
            : classifyRewrittenRows(window, frame.changes, activeTurnId);
        if (window !== beforeFold)
          supersedeRewrittenRows(frame.epoch, rewritten, window);
        if (
          window !== beforeFold &&
          activeTurnId !== null &&
          rewritten !== null &&
          rewritten.echoed.length > 0
        ) {
          // The holds scan is gated on there being an outstanding request at
          // all, so it never runs on the bare per-token path.
          const echoWhileUnheld =
            recovery.hasOpenRanges() &&
            !holdsActiveTurnAssistantMessage(beforeFold, activeTurnId);
          // Same acceptance gate as the supersede: a frame the window rejected
          // reports no write. An accepted one reports a write the host made,
          // and every write moves the mark whether or not this client had a
          // body to put it in - that is what lets a request's own mark decide
          // whether its answer could have contained it.
          window = recordTurnWrite(activeTurnId, echoWhileUnheld, window);
          if (recovery.hasOpenRanges()) {
            const revised = updatedPositionalBodyOrdinals(
              beforeFold,
              window,
              rewritten.echoed,
            );
            if (revised.length > 0) {
              recovery.observeIndexedBodies(window.skeleton, revised);
              markHydrationRangesSuperseded({
                epoch: window.epoch,
                invalidated: recordSharingOrdinals(window, revised),
              });
            }
          }
        }
        setObservedInterviewEpoch(window.epoch);
        publishWindowedTranscript(window, null);
        seatHeldAnswers();
        // Covers the `reindexed` case too: `requestPlannedHydration` sends a
        // `resnapshot` rather than a range when the window is invalidated.
        requestPlannedHydration();
      },
      onRange: (incoming) => {
        // Same downgrade guard as `onSkeletonChunk`.
        if (
          disposed ||
          !windowedLine ||
          !matchesChat(options, incoming.epicId, incoming.chatId)
        ) {
          return;
        }
        const complete = admitRangeAnswer(incoming.range);
        if (complete === null) return;
        rangeAnswerCharging = true;
        try {
          const frame = { ...incoming, range: complete };
          const tracked =
            inFlightHydrationRequest?.requestId === frame.range.requestId
              ? inFlightHydrationRequest
              : null;
          // Retire the mark even when the answer is stale or refused by the fold.
          const { reason, current, sentUnderMark, sendToAnswerMs } =
            retireRangeAnswerMark(frame.range);
          // This request is answered: it can neither be superseded nor seat
          // anything again, whichever way the staleness check just went.
          const answered = recovery.closeRange(frame.range.requestId);
          clearPassiveRetry(frame.range.requestId);
          if (pendingTail?.requestId === frame.range.requestId)
            pendingTail = null;
          // Clear the slot ONLY for the request this response actually answers.
          //
          // Clearing it unconditionally forgets a replacement that is still on
          // the wire, and the re-plan below then re-issues it under a new id -
          // whose own answer arrives to find the slot mismatched again. Every
          // answer discarded, every discard minting exactly one more request:
          // a self-sustaining loop in which the visible gap never hydrates.
          //
          // Reached by ordinary scrolling: replanning while a request is
          // outstanding replaces the slot, so the first answer back is already
          // one this store has moved on from.
          if (tracked !== null) clearInFlightHydration();
          if (current !== frame.range) {
            noteStaleRange(frame.range);
            retainDiscardedInterviewProgress(
              frame.range,
              answered,
              sentUnderMark,
            );
          }
          if (current === null) {
            reconsiderPassiveRead(answered);
            retireObservedTurnWrites();
            settleUnseatedAnswer({
              range: frame.range,
              // Whether the dedup slot still named this request. `false` is the
              // late-answer shape (the timeout re-asked, or a re-plan replaced
              // it); `true` is an answer superseded by an index change while it
              // was the one being waited for.
              awaited: tracked !== null,
              reason,
              sendToAnswerMs,
            });
            requestPlannedHydration();
            return;
          }
          const beforeClock = get().transcriptWindow.clock;
          const unconfirmedInterviewRows = new Set<number>();
          if (current !== frame.range) {
            appLogger.info(
              "[transcript] kept the current part of a range answer",
              {
                ...rangeAnswerLogFields(current),
                served: frame.range.rowIds.length,
                reason,
                sendToAnswerMs,
              },
            );
          }
          const seated = seatAroundJoinedRewrites(
            current,
            sentUnderMark,
            (range) =>
              seatRangeAnswer(
                range,
                answered,
                sentUnderMark,
                unconfirmedInterviewRows,
              ),
          );
          // The missed reindex this answer betrays is asked for by the void it
          // caused. The index that comes back can still prove its rows.
          if (frame.range.epoch > seated.epoch)
            holdRangeAnswer({
              range: frame.range,
              awaited: tracked !== null,
              reason: "newer-index",
              sendToAnswerMs,
            });
          setObservedInterviewEpoch(seated.epoch);
          // A passive read vouches for the row it started from.
          if (current.fromOrdinal === frame.range.fromOrdinal) {
            settlePassiveFollowReply({
              request: answered,
              response: current,
              window: seated,
              sentUnderMark: sentUnderMark?.body,
              unconfirmedInterviewRows,
            });
          } else {
            reconsiderPassiveRead(answered);
          }
          rememberSeatedInterviewProgress(
            current,
            seated,
            beforeClock,
            undefined,
          );
          retireObservedTurnWrites();
          const window = evictAroundReader(seated);
          waitingTriggers.observe(current.messages, false);
          rememberRangePrefix(frame.range, window);
          publishSeatedRange(window);
          keepServedRecords(frame.range);
          requestPlannedHydration();
        } finally {
          rangeAnswerCharging = false;
        }
      },
      readSkeletonResume: () =>
        // The first subscribe is read from inside the store's own initializer,
        // before `get()` has a state to return - and a chat that has not been
        // built yet holds no skeleton to describe anyway.
        skeletonResumeOffers.offer(
          storeReady && !disposed ? get().transcriptWindow : null,
          () =>
            expectedPoolOwner === null
              ? readSkeletonForResume(skeletonCacheKey)
              : null,
        ),
      onAccumulatedChanges: (frame) => {
        // Same downgrade guard as `onSkeletonChunk`, and it is not symmetry
        // for its own sake: `onSnapshot` clears the summaries when it falls
        // back to the legacy line, where `accumulatedFileChanges` is the
        // authoritative set - and nothing clears them a second time. A
        // straggling chunk repopulating them here leaves the panel serving
        // rows from an abandoned windowed epoch for the life of the session.
        if (
          disposed ||
          !windowedLine ||
          !matchesChat(options, frame.epicId, frame.chatId)
        ) {
          return;
        }
        // The summaries are the ONE windowed stream whose chunks do not pass
        // through a function that holds the epoch - `applySkeletonChunk` and
        // `applyRangeResponse` both open with this comparison, and both can
        // because they fold into the window. These land in a store field of
        // their own, so the check has to be made here or not at all.
        //
        // Dropped on any mismatch, exactly as those two do. A resnapshot or
        // reindex advances the epoch while a chunk is still in flight, and a
        // stale one beginning at index 0 would otherwise REPLACE the current
        // set: the splice below treats `fromIndex: 0` as "a fresh set starts
        // here", so an abandoned epoch's paths and digests become the panel's,
        // and if its length happens to match the new count the completeness
        // check reads them as the whole story.
        //
        // Dropped without asking for a re-stream, deliberately. The chunk
        // carries no evidence that the CURRENT epoch is short - the host
        // re-emits these only when the summary set itself changed, so a stale
        // chunk arriving at a client that is already complete would buy a
        // whole-transcript resnapshot for nothing. Whether anything is
        // actually missing is what the completion watchdog reads off the
        // totals, and it is the one place that question is answerable.
        if (frame.chunk.epoch !== get().transcriptWindow.epoch) return;
        // Every same-epoch chunk is an OBSERVATION of its generation's
        // assembly, recorded on the ledger before anything is judged: a new
        // generation's entry replaces the previous one (whatever its state -
        // a dropped final chunk for gen N cannot hold the seated flag hostage
        // once gen N+1 is observed), and a chunk of the current generation
        // re-opens a closed entry, which is what "a non-final chunk actively
        // un-seats" means now. The restream entry, if one was open, is
        // consumed: the stream it asked for is arriving.
        recovery.observeSummaryChunk(frame.chunk.generation);
        // Chunks are contiguous and in order from `fromIndex`, so a chunk
        // starting at 0 begins a fresh set and any other extends the one being
        // assembled. Splicing at `fromIndex` rather than appending makes a
        // re-sent chunk idempotent instead of duplicating its entries.
        // Which re-stream this client is assembling. A chunk from a LATER
        // generation than the one in hand is only seatable at index 0, which is
        // where every generation starts; anything else means its predecessors -
        // including that index-0 chunk - were dropped.
        //
        // This is the case the gap check below cannot see. The client retains
        // the previous generation's array until a replacement at index 0
        // arrives, so when a file changes without changing the COUNT that array
        // is still at the authoritative length: a later chunk's `fromIndex` is
        // not greater than it, and it splices cleanly into the wrong
        // generation. The result is a prefix of the old set with a suffix of
        // the new one, whose stale digests make every content fetch return
        // `stale`, and both the gap check and the count watchdog read it as
        // healthy.
        if (frame.chunk.generation !== accumulatedSummaryGeneration) {
          if (frame.chunk.fromIndex !== 0) {
            // The chunk itself cannot seat - its predecessors were dropped -
            // but the generation WAS observed above, so the trust flags
            // already read the replacement stream as running. Publishing that
            // is the fix for the previous shape, which returned here leaving
            // `accumulatedSummaryGenerationSeated` vouching for the previous
            // generation while its replacement was known to be in flight.
            set(summaryTrustState());
            requestSummaryRestream();
            return;
          }
          accumulatedSummaryGeneration = frame.chunk.generation;
          // A fresh generation assembles OFF-SCREEN. Publishing its first
          // chunk immediately repainted the panel with a partial replacement
          // - "2 files changed" flashing mid-restream over a 6-file set - so
          // the previous complete set stays published until the replacement
          // reaches the authoritative count. The seated flag goes false so
          // the completion watchdog measures the ASSEMBLY, not the retained
          // array whose length may coincide with the count.
          assemblingSummaries = [];
          accountSummaryAssembly(assemblingSummaries);
          set(summaryTrustState());
        }
        // A chunk starting PAST the end is a chunk whose predecessor was
        // dropped. `slice(0, fromIndex)` cannot express that - on a shorter
        // array it silently returns the whole thing and appends, so every
        // entry from here on sits at an index below the one the host gave
        // it, and the panel's rows are then attributed to the wrong files.
        //
        // Dropped rather than seated at the wrong offset - but dropping
        // alone is not a recovery. The host re-streams these chunks when the
        // summaries CHANGE, and it records the set it just sent: a chunk lost
        // in transit leaves the host believing this subscriber holds that
        // generation, so ordinary traffic over an unchanged set sends nothing
        // and the panel stays short - "Review all" held back - for the rest
        // of the connection. A resnapshot is what restarts the stream, and it
        // is the same recovery a void index uses.
        const assembled =
          assemblingSummaries ?? get().accumulatedFileChangeSummaries;
        if (frame.chunk.fromIndex > assembled.length) {
          // The observation above re-opened the entry, so a late gap chunk
          // after a seated final publishes the un-seat it proves.
          set(summaryTrustState());
          requestSummaryRestream();
          return;
        }
        const summaries = [
          ...assembled.slice(0, frame.chunk.fromIndex),
          ...frame.chunk.summaries,
        ];
        assemblingSummaries = summaries;
        // This array is retained privately until final. The published state
        // still owns the previous generation, so a store subscriber alone
        // cannot see these bytes. The account caches row sizes by identity.
        accountSummaryAssembly(frame.chunk.isFinal ? null : summaries);
        // Published only once whole. Until then the previous set keeps the
        // panel honest, and the watchdog - armed below off the un-seated
        // flag - is what recovers a replacement stream that stops short.
        //
        // Whole means the host SAID so, not that the length agrees.
        // `isFinal` is the chunk contract's own statement that the generation
        // is complete; `accumulatedFileChangeCount` is an aux field, and aux
        // is last-write-wins, so a delayed same-epoch snapshot restores an
        // older, smaller count for a frame. Only one of those two can answer
        // the question.
        //
        // Requiring the count to AGREE as well was the same defect this whole
        // change exists to remove, one field over: the client holds the
        // complete generation the host declared final, and a transient aux
        // value made it discard that and keep rendering the previous set,
        // with no route back. A count that disagrees with a FINAL assembly is
        // evidence the count is stale, and `chunkedDeliveryIncomplete` already
        // reads that disagreement as a reason to keep the watchdog armed until
        // a snapshot corrects it - recovery, rather than a refusal to publish.
        //
        // A non-final chunk actively un-seats, so a generation can never stay
        // seated across one, and a prefix whose length coincides with the
        // count is no longer seatable on that coincidence.
        if (frame.chunk.isFinal) {
          recovery.closeSummaryAssembly(frame.chunk.generation);
          set({
            accumulatedFileChangeSummaries: summaries,
            ...summaryTrustState(),
          });
        } else if (get().accumulatedSummaryGenerationSeated) {
          // The observation at the top re-opened the entry; this publishes it.
          set(summaryTrustState());
        }
        // The gap check above only fires when a LATER chunk exposes the hole,
        // so it cannot see the stream simply stopping. Armed after the `set`
        // so the watchdog reads the assembled length this chunk produced.
        armStreamCompletionWatchdog({
          readCompleteness: true,
          restartDeadline: true,
        });
      },
      /**
       * TWO BLOB-ACK RETRACTIONS LIVE IN THIS HANDLER, AND THEY DO NOT
       * DOUBLE-FIRE. The order is the whole of the argument, so it is written
       * down rather than left to be re-derived. Both reach the same primitive
       * (`invalidateDraftBlobConfirmations`) and differ only in WHICH digests
       * they name, so "they call different functions" is not what separates
       * them and never was.
       *
       * 1. `beginHashOnlyRecovery` goes FIRST on a `MISSING_ATTACHMENT_BYTES`
       *    rejection, and when it takes the ack over it RETURNS out of this
       *    handler entirely. Its retraction is
       *    `invalidateDraftBlobConfirmations(hostId, decision.hashes)` - scoped
       *    to exactly the digests the host refused, because it is about to
       *    re-inline those and must not have the send gate trust the memo that
       *    just proved wrong. Nothing below runs for that ack.
       * 2. {@link retractRefusedBlobAcksForAck} is the FALLBACK, on the path
       *    where the silent recovery declined: a cause of `unsupported-format`
       *    or `too-large`, a retry already spent, an action that cannot send
       *    bare, or a code that is not `MISSING_ATTACHMENT_BYTES` at all. Those
       *    refusals surface, the content goes back to the user, and its acks
       *    are dropped wholesale - a wider retraction than (1) deliberately,
       *    because nothing is being re-sent here and an over-forget costs one
       *    re-upload.
       *
       * So the two are mutually exclusive by CONTROL FLOW, not by a predicate
       * either of them evaluates - which is why inserting anything between the
       * recovery fork and that call, or removing its `return`, would make them
       * both run on the same ack. The extraction moved the arms out of this
       * function but deliberately NOT out of that order: the call sits exactly
       * where the arms did.
       *
       * The cancel arm is outside that alternation on a third axis: it reads
       * `pendingCancelRestorations` and fires only on `status: "accepted"`,
       * and every path above is a REJECTION. An accepted ack never reaches the
       * recovery fork, and a rejected one never finds a cancel restoration.
       */
      onActionAck: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        if (acknowledgedByCard(frame)) return;
        noteSendAck(
          pendingActionForId(get().pendingActions, frame.clientActionId),
          frame.status,
        );
        if (frame.action === "queueEdit")
          settleDesktopQueueEditDraft(
            chatDraftScope,
            frame.clientActionId,
            frame.status === "accepted",
          );
        retireSweptEvidenceOnAck(frame);
        if (ackStatesItsRefusal(frame)) {
          suppressNoticeAfterDispatch(frame.clientActionId);
        }
        holdSteerRestartRefusal(frame);
        const rejectedPending =
          frame.status === "rejected"
            ? pendingActionForId(get().pendingActions, frame.clientActionId)
            : null;
        const rejectionStagingKey: WorktreeStagingKey = {
          surface: "owner",
          hostId: options.hostId,
          epicId: options.epicId,
          ownerKind: "chat",
          ownerId: options.chatId,
        };
        const rejectionOwnsSlot =
          rejectedPending !== null &&
          stagedWorktreeIntentAwaitsDispatchFrom(
            rejectionStagingKey,
            rejectedPending.clientActionId,
          );
        // Asked BEFORE the hand-back below, because a successful restore
        // stages the survivors through `setIntent`, and every user-mutation
        // Read BEFORE anything below stages or clears, because the evidence
        // is destroyed by the very operation it describes: the restore stages
        // survivors through the staging store, and that write drops the
        // dispatch mark and the swept-refs record with it. Reading afterwards
        // finds an empty record and says nothing was swept - which is how the
        // partial sentence went missing once already.
        const rejectionSweep = rejectionSweepFor(rejectedPending);
        const worktreeGoneForRejection = rejectionSweep.swept !== null;
        // Only the dispatch that TOOK the slot may put its pick back. An
        // earlier action's rejection arriving after a later dispatch consumed
        // its own pick would otherwise steal a slot that dispatch still needs,
        // and revive a choice the user superseded when they staged the newer
        // one. The restoration paths deliberately do NOT match on owner - they
        // hand back a prompt, and the last consumer is not
        // necessarily the one whose prompt returns.
        //
        // Owning the mark is necessary but NOT sufficient, because the two
        // slots have to move together. Two rejections can each decide
        // correctly on their own terms and still combine into a mismatch: the
        // first wins the PROMPT slot without owning the mark, the second owns
        // the mark but has its prompt displaced, and the composer ends up
        // holding one send's text over another send's worktree - a resend that
        // looks right and runs somewhere else.
        if (
          rejectedPending !== null &&
          rejectionOwnsSlot &&
          !restorationSlotHeldByOther(
            get().failedSendRestoration,
            rejectedPending.clientActionId,
          )
        ) {
          // Third re-stage site. Same rule as the two reconcile paths: capture
          // only what the hand-back actually left, so a later displacement can
          // take back its own write and nothing else.
          recordStagedRevisionFor(
            rejectedPending,
            restoreStagedWorktreeIntent(rejectedPending, rejectionStagingKey),
          );
        }
        // The hash-only refusal fork.
        //
        // Placed AFTER the worktree re-stage above and BEFORE every surface
        // below, and both halves of that position are load-bearing. The
        // re-stage has to have run, because the recovery record freezes the
        // pick this send was made under and a retry cannot go out without one.
        // Returning before the surfaces is what makes the first refusal
        // silent.
        const refusal = recoverOrRefuseTakenSend(frame, rejectedPending);
        if (refusal === "retrying") return;
        // Third surface, same rule. This path refuses the hand-back exactly as
        // the reconnect paths do, but it states things through its own
        // errorNotice rather than `failedSendRestoration.reason` - so without
        // this the refusal was silent here while being spoken everywhere else.
        // Still never said for a user's own newer pick: only a sweep.
        // The third way a prompt comes back unbound, and the only one that was
        // silent. `stagedWorktreeIntentAwaitsDispatchOutcome` splits the
        // refusals exactly: it is FALSE when a pick stands in the slot (the
        // user can see their own choice, so saying anything would narrate it
        // back at them) and FALSE when no mark stands at all (they cleared it,
        // or never had one). It is TRUE only when the slot is empty because a
        // dispatch took it - and since this rejection does not own that mark,
        // a LATER one did. That is the misleading shape: the pick is gone,
        // nothing stands in its place, and nothing said so.
        //
        // The sweep wins when both are true. "Your worktree is gone" is the
        // more specific fact and the more actionable one; adding "and it was
        // also superseded" is noise on top of it.
        const worktreeSupersededForRejection =
          rejectedPending !== null &&
          rejectedPending.restoreWorktreeIntent !== null &&
          !rejectionOwnsSlot &&
          !worktreeGoneForRejection &&
          stagedWorktreeIntentAwaitsDispatchOutcome(rejectionStagingKey);
        // One account, both surfaces. Built from evidence already in hand so
        // nothing below can read a record the restore has since cleared.
        const rejectionAccountForFrame = rejectionEvidence(
          rejectedPending,
          rejectionSweep,
          worktreeSupersededForRejection,
          get().currentComposerSettings,
        );
        // Step (2) of the ordering above: the FALLBACK retractions, reached
        // only because `beginHashOnlyRecovery` declined this ack and returned
        // false. This call must stay between that fork and the `set` below -
        // after the fork because nothing here may run on an ack the silent
        // recovery took over, and before the `set` because the cancel record it
        // returns is destroyed by that very update.
        const cancelRestoration = retractRefusedBlobAcksForAck(
          frame,
          rejectedPending,
        );
        set((state) => {
          const pending = pendingActionForId(
            state.pendingActions,
            frame.clientActionId,
          );
          const nextPending = withoutPendingAction(
            state.pendingActions,
            frame.clientActionId,
          );
          const nextPendingUsers =
            frame.status === "accepted" && pending?.action === "send"
              ? withHostAcknowledged(
                  state.pendingUserMessages,
                  frame.clientActionId,
                )
              : state.pendingUserMessages.filter(
                  (message) => message.clientActionId !== frame.clientActionId,
                );
          const backgroundStopAck = reconcileBackgroundStopAck(state, frame);
          const choiceLease = reconcileFallbackChoiceAck(
            state.fallbackChoiceLease,
            frame,
          );
          const nextHeldStop = heldStopAfterActionAck(state, frame);
          const nextSessionStop = reconcileSessionStopAck(
            state.pendingBackgroundSessionStop,
            frame,
            state.turnInProgress ?? state.activeTurn !== null,
          );
          // Consumed on BOTH arms and on both accepted shapes: an entry whose
          // ack has been answered is spent, and one left behind would be handed
          // to the composer by a later cancel that reused the id.
          const nextCancelRestorations = withoutCancelRestoration(
            state.pendingCancelRestorations,
            frame.clientActionId,
          );
          // The single-slot contest, in {@link cancelRestorationSettlementForAck}.
          // All three land on BOTH accepted shapes below, because which of them
          // runs is decided by whether the ACK's own action is still pending - a
          // fact about the cancel's bookkeeping that says nothing about whether
          // a prompt just lost the slot.
          const {
            failedSendRestoration: nextFailedSendRestoration,
            errorNotices: nextErrorNotices,
            lastCopyPrompts: nextLastCopyPrompts,
            queueEditRecords: ackedQueueEditRecords,
          } = queueEditSurfacesForAck(
            state,
            frame,
            cancelRestorationSettlementForAck(
              state,
              frame.clientActionId,
              cancelRestoration,
            ),
            lineBreakNotices,
          );
          const nextQueueEditRecords = queueEditRecordsAfterCancelAck(
            ackedQueueEditRecords,
            frame,
            pending,
          );
          // An answered send is no longer unconfirmed, whichever way it went.
          const nextUnconfirmedSends = withoutUnconfirmedSend(
            state.unconfirmedSendActionIds,
            frame.clientActionId,
          );
          if (frame.status === "accepted") {
            if (pending === null) {
              return {
                pendingActions: nextPending,
                pendingUserMessages: nextPendingUsers,
                pendingBackgroundStops: backgroundStopAck.pendingStops,
                pendingBackgroundStopAll: backgroundStopAck.pendingStopAll,
                pendingBackgroundSessionStop: nextSessionStop,
                heldStop: nextHeldStop,
                fallbackChoiceLease: choiceLease,
                pendingCancelRestorations: nextCancelRestorations,
                failedSendRestoration: nextFailedSendRestoration,
                errorNotices: nextErrorNotices,
                lastCopyPrompts: nextLastCopyPrompts,
                queueEditRecords: nextQueueEditRecords,
                unconfirmedSendActionIds: nextUnconfirmedSends,
              };
            }
            return {
              pendingCancelRestorations: nextCancelRestorations,
              failedSendRestoration: nextFailedSendRestoration,
              errorNotices: nextErrorNotices,
              lastCopyPrompts: nextLastCopyPrompts,
              queueEditRecords: nextQueueEditRecords,
              unconfirmedSendActionIds: nextUnconfirmedSends,
              pendingActions: nextPending,
              acceptedActions: addAcceptedAction(
                state.acceptedActions,
                pending,
                Date.now(),
                {
                  // An ack confirms the host RECEIVED the frame, nothing about
                  // whether the message exists - that rule stands. What CAN
                  // confirm at this door is the transcript the record is born
                  // into: `messageAccepted` legitimately arrives BEFORE the ack
                  // (`takeSetupFailedRestoration` slot 2 documents the order),
                  // and in that order door 5 fired while the send was still
                  // pending, found no accepted record to stamp, and this birth
                  // is the only chance to carry that sighting. A hardcoded
                  // `false` here re-opened the resurrection through the other
                  // arm of the same race.
                  //
                  // The transcript ONLY - deliberately not `state.queue`, which
                  // is merged with locally-minted optimistic items, so reading
                  // it would let our own write confirm our own send. A false
                  // confirmation fails in the dangerous direction (quiet about
                  // a real loss); queue-parked sends are covered in both orders
                  // by the queue and snapshot doors.
                  confirmedByHost:
                    pending.messageConfirmedByHost ||
                    (pending.messageId !== null &&
                      messageExists(state.messages, pending.messageId)),
                  messageConfirmedByHost:
                    pending.messageConfirmedByHost ||
                    (pending.messageId !== null &&
                      messageExists(state.messages, pending.messageId)),
                },
              ),
              pendingUserMessages: nextPendingUsers,
              pendingBackgroundStops: backgroundStopAck.pendingStops,
              pendingBackgroundStopAll: backgroundStopAck.pendingStopAll,
              pendingBackgroundSessionStop: nextSessionStop,
              heldStop: nextHeldStop,
              fallbackChoiceLease: choiceLease,
            };
          }
          return {
            // The rejected arm drops the entry WITHOUT restoring: the host
            // materializes before it honours a cancel and refuses with
            // `WORKTREE_CREATE_FAILED` when that fails, leaving the row in the
            // queue. The prompt is still in the dock, so handing a copy to the
            // composer would fork it - the same reason the queued guard
            // declines. `failedSendRestoration` below stays the rejection
            // path's own.
            pendingCancelRestorations: nextCancelRestorations,
            pendingActions: nextPending,
            pendingUserMessages: nextPendingUsers,
            pendingBackgroundStops: backgroundStopAck.pendingStops,
            pendingBackgroundStopAll: backgroundStopAck.pendingStopAll,
            pendingBackgroundSessionStop: nextSessionStop,
            heldStop: nextHeldStop,
            fallbackChoiceLease: choiceLease,
            queue: removeOptimisticQueuedItemByClientActionId(
              state.queue,
              frame.clientActionId,
            ),
            // A rejection naming an ACCEPTED restore is the host refusing its
            // retransmit (`retransmittableRestoreActions`): no restore under
            // this action id is running or will run, so the record and its
            // spinner settle here - the fourth evidence door.
            ...settleRestoreAttemptsByEvidence(
              state,
              [{ clientActionId: frame.clientActionId, kind: "refusal" }],
              connectionEpoch,
            ),
            unconfirmedSendActionIds: nextUnconfirmedSends,
            refusedInterruptRequestIds: refusedInterruptsAfterRejection(
              state.refusedInterruptRequestIds,
              pending,
            ),
            evictedSendRefusal:
              pending?.action === "send" && isEvictedChatRefusal(frame.code)
                ? { clientActionId: frame.clientActionId }
                : state.evictedSendRefusal,
            // The rejection's own surfaces first, then whatever this refusal
            // settles of a queue-edit submission laid over them - one slot,
            // one contest, in the order the two were decided.
            ...queueEditSurfacesForAck(
              state,
              frame,
              rejectionSurfaces({
                lineBreakNotices,
                state,
                pending: withRefusedActionCustody(
                  pending,
                  refusal === "displaced",
                ),
                frame,
                account: rejectionAccountForFrame,
              }),
              lineBreakNotices,
            ),
          };
        });
        // `queue` is one of the six, and this handler removes an optimistic
        // item from it. The direction is the OPPOSITE of the growth cases
        // above, and it is a defect for the same reason: the accountant keeps
        // over-charging this holder and evicts it ahead of chats that really
        // are that large. The obligation `chatSlicesOf` states is about every
        // write, not every growth.
        commitWholeSetSliceBudget();
        // AFTER the updater above, which is this evidence's last reader.
        retireConsumedRetryEvidence(rejectedPending);
        settleUnacknowledgedDeliveryRestore(set, get, frame.clientActionId);
        maybeDispatchPendingBackgroundSessionStop(set, get);
        // AFTER the reduction above, never inside it: the ack this handler is
        // processing may be the very one that mints the token a closed menu is
        // waiting to hand back, and the frame that hands it back cannot be
        // sent from inside a `set`.
        dispatchPendingChoiceRelease(set, get);
      },
      onMessageAccepted: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        noteQueueEditContent([frame.message], null);
        sendTimings.mark(frame.message.messageId, "acceptance_received");
        settleDesktopChatDraftSend(
          chatDraftScope,
          frame.message.messageId,
          true,
        );
        flushBlockDeltas();
        set((state) => {
          const pendingUserMessages = state.pendingUserMessages.filter(
            (message) => message.messageId !== frame.message.messageId,
          );
          // The fifth confirmation door. Applied on BOTH arms: whether the
          // message is new to us or already in `messages`, the frame is the
          // host reporting it in the transcript, and that is the fact the
          // stamp records.
          const acceptedActions = confirmAcceptedSendByMessageId(
            state.acceptedActions,
            frame.message.messageId,
          );
          const pendingActions = releasePendingWorktreeIntentDisplayByMessageId(
            state.pendingActions,
            frame.message.messageId,
          );
          // On the windowed line the record goes into the WINDOW instead (see
          // `takeLiveRecords`), and `messages` is republished from there - so
          // the existence check moves with it, because `state.messages` here
          // holds only what is hydrated. `appendLiveRecords` runs the same
          // check against the live set AND the spans.
          if (
            windowedLine ||
            messageExists(state.messages, frame.message.messageId)
          ) {
            return {
              acceptedActions,
              pendingActions,
              pendingUserMessages,
              queue: removeOptimisticQueuedItemByMessageId(
                state.queue,
                frame.message.messageId,
              ),
            };
          }
          return {
            acceptedActions,
            pendingActions,
            messages: [...state.messages, frame.message],
            pendingUserMessages,
            queue: removeOptimisticQueuedItemByMessageId(
              state.queue,
              frame.message.messageId,
            ),
          };
        });
        if (windowedLine) {
          takeLiveRecords({ messages: [frame.message], events: [] });
          sendTimings.mark(frame.message.messageId, "acceptance_applied");
          return;
        }
        // THE LEGACY ARM'S SETTLE. `takeLiveRecords` re-settles through
        // `publishWindowedTranscript` for the windowed line, and the legacy
        // line had nothing - it appends straight into `messages` and left the
        // accountant on the previous figure. `commitLegacyTranscriptBudget`
        // rather than `commitWholeSetSliceBudget` so both arms of the SAME
        // handler agree about recency: the windowed arm stamps it, and a
        // message landing means the same thing on either line.
        commitLegacyTranscriptBudget();
        sendTimings.mark(frame.message.messageId, "acceptance_applied");
        // The windowed arm reaches this through `publishWindowedTranscript`.
        // Here the message is the evidence itself: the row a queue edit was
        // aimed at has just become this message, and what it holds says
        // whether an unconfirmed edit landed first.
        reviewUnconfirmedQueueEdits();
      },
      onMessageDeliveryChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId))
          return;
        if (
          latestMessageDelivery(get().messageDelivery, frame.delivery) !==
          frame.delivery
        )
          return;
        noteMessageDelivery(frame.delivery);
        set((state) => ({
          messageDelivery: frame.delivery,
          ...withoutWithdrawnOpeningCopies(state, frame.delivery),
        }));
        // A withdrawal takes the opening's optimistic queue row with it, and
        // the queue is one of the six budgeted slices.
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux(() => ({ messageDelivery: frame.delivery }));
        // A view that moved on retires an acknowledgement still waiting for it.
        flushUnacknowledgedDeliveryRestore(set, get);
      },
      onQueueChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        noteSendSnapshot([], frame.queue);
        noteQueueEditContent([], frame.queue);
        set((state) => {
          const now = Date.now();
          const patch = reconcileQueueChange({
            pendingActions: state.pendingActions,
            pendingUserMessages: state.pendingUserMessages,
            queue: frame.queue,
            acceptedActions: state.acceptedActions,
            nowMs: now,
          });
          return {
            sendWouldQueue: frame.sendWouldQueue ?? state.sendWouldQueue,
            queue: mergeQueueWithOptimisticQueuedItems(
              frame.queue,
              state.queue,
              // A recovering send's row is retained by the RECOVERY, not by a
              // pending action - its action is gone by design. Without this the
              // next unrelated queue update drops the row, and for a queued send
              // that row is the only thing the user can see.
              new Set([
                ...Object.keys(patch.pendingActions),
                ...Object.keys(state.hashOnlyRecoveries),
              ]),
            ),
            pendingActions: patch.pendingActions,
            acceptedActions: withoutSettledAcceptedQueueStatusActions(
              withoutResolvedAcceptedQueueCancellations(
                pruneAcceptedActions(
                  {
                    ...state.acceptedActions,
                    // Confirmation stamps for records that were already
                    // accepted when this frame arrived, then this pass's own
                    // transitions.
                    ...patch.confirmedAcceptedActions,
                    ...patch.acceptedActions,
                  },
                  now,
                ),
                frame.queue,
              ),
              frame.queue,
            ),
            pendingUserMessages: patch.pendingUserMessages,
          };
        });
        // The AUTHORITATIVE queue, not the merged one the store now holds:
        // that is what the deferred fold's own merge takes as its input, and
        // handing it a list the optimistic items are already in would keep an
        // item whose pending action has since settled.
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          queue: frame.queue,
          sendWouldQueue: frame.sendWouldQueue ?? held.sendWouldQueue,
        }));
        reviewUnconfirmedQueueEdits();
        reviewResumedDraftTakes();
      },
      onTurnStateChanged: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // Captured for the re-stage after the set - a restored prompt must
        // take its staged worktree back with it (see the snapshot handler).
        let restoredWorktreeIntentForTurnState: StagedWorktreeIntentSource | null =
          null;
        let returnedDraftSends: readonly ReturnedDraftSend[] = [];
        // Materializes the live row into `messages`; flush first so the turn's
        // final buffered deltas are captured before it freezes.
        flushBlockDeltas();
        set((state) => {
          const retirementHold = retirementHoldAfter(
            frame.retirementHold,
            state.retirementHold,
          );
          // Resolved ONCE and reused: the same two ids drove four separate
          // `?.turnId ?? null` reads, which is both noise and four extra
          // branches in an updater already at the complexity budget.
          const previousTurnId = state.activeTurn?.turnId ?? null;
          const nextTurnId = frame.activeTurn?.turnId ?? null;
          const materialized = materializedLiveAssistant(
            state.messages,
            state.liveAssistantMessage,
            {
              previousActiveTurnStatus: activeTurnStatusOf(state.activeTurn),
              previousActiveTurnId: previousTurnId,
              nextActiveTurnId: nextTurnId,
            },
          );
          // The frozen row goes into the WINDOW on the windowed line, not into
          // the published array. It has no ordinal yet - the host indexes it
          // and tells us in a later `appended` index change - so it is a LIVE
          // record, the same home `onEventAppended` uses. Written to
          // `state.messages` instead it would survive only until the next
          // windowed frame republished that array from `transcriptWindow`, and
          // the turn that just finished would vanish from the transcript until
          // some later snapshot or range happened to restore it.
          const windowed = isWindowedTranscript(state);
          const seated =
            materialized === null || !windowed
              ? state.transcriptWindow
              : appendLiveRecords(state.transcriptWindow, {
                  messages: [materialized],
                  events: [],
                });
          // The steer-restart remap is the SAME rule one step on: it renames a
          // `turnId` across every row carrying it, and on this line those rows
          // live in the window too. Applied to the published array alone it
          // would be undone by the next republish exactly as the frozen row
          // above was, leaving the moved rows attributed to a turn that no
          // longer exists.
          const remap = turnRemapFor({ previousTurnId, nextTurnId });
          carryRemappedTurnWrite(previousTurnId, nextTurnId);
          const nextWindow =
            remap === null || !windowed
              ? seated
              : mapWindowMessages(seated, remap, imageWitnesses);
          const nextMessages = turnStateMessages({
            windowed,
            previousMessages: state.messages,
            previousWindow: state.transcriptWindow,
            nextWindow,
            materialized,
            turnIds: { previousTurnId, nextTurnId },
          });
          // Clear liveTurnUsage on any turn transition (turnId changes or
          // activeTurn settles to null). The new turn hasn't emitted its
          // own usage.updated yet, and keeping the previous turn's value
          // would briefly attribute the wrong number to the new turn.
          // Chip falls back to messages[last].usage during the gap.
          const turnIdChanged = previousTurnId !== nextTurnId;
          const nextBackgroundItems =
            frame.backgroundItems ?? state.backgroundItems;
          // A frame reporting the turn settled (the host's `turnInProgress`
          // when present, `runStatus` idle for an older host) is the point
          // where a send stopped during activation can be declared dead:
          // its accepted ack kept the optimistic user message waiting for a
          // `messageAccepted` that will now never arrive. Drop such stranded
          // entries and restore their content to the composer.
          const settledPatch = reconcileTurnSettled(
            turnSettledFromStatus(frame.turnInProgress, frame.runStatus),
            {
              pendingActions: state.pendingActions,
              recoveringActionIds: new Set(
                Object.keys(state.hashOnlyRecoveries),
              ),
              pendingUserMessages: state.pendingUserMessages,
              messages: nextMessages,
              queue: state.queue,
              failedSendRestoration: state.failedSendRestoration,
              // The LIVE composer tuple, not the last snapshot's persisted
              // one: a resend runs under what the composer holds now, and a
              // settle can arrive before any snapshot carries a just-made
              // change - which is precisely when the warning matters.
              currentSettings: state.currentComposerSettings,
              currentAccountContext:
                useAccountContextStore.getState().accountContext,
              worktreePartition,
              acceptedActions: state.acceptedActions,
              deliveryViewMessageId: deliveryMessageIdOf(state.messageDelivery),
            },
          );
          restoredWorktreeIntentForTurnState =
            settledPatch.restoredWorktreeIntent;
          returnedDraftSends = settledPatch.returnedDraftSends ?? [];
          return {
            // Taken FIELD BY FIELD, never spread. Two of the patch's keys -
            // `appendedErrorNotices` and `restoredWorktreeIntent` - are
            // reconcile plumbing, not state, and a spread writes them into
            // the store where every `useShallow` subscriber compares them for
            // the rest of the session. The delta feeds `errorNotices`, which
            // the spread would not have written anyway.
            pendingUserMessages: settledPatch.pendingUserMessages,
            failedSendRestoration: settledPatch.failedSendRestoration,
            // A record is retired by whichever pass recovers its send - the
            // reconciler's contract - and this caller recovered it, so the
            // retirement happens here exactly as at the snapshot site. Left
            // unretired, the unconfirmed record survived the live settle and
            // the next snapshot recovered the same send a second time.
            // Removal only, no `pruneAcceptedActions` wrap: this site never
            // adds a record, and TTL pruning stays a snapshot-pass concern.
            acceptedActions: withoutSettledAcceptedActions(
              state.acceptedActions,
              settledPatch.settledAcceptedActionIds,
            ),
            errorNotices: appendErrorNoticeDelta(
              state.errorNotices,
              settledPatch.appendedErrorNotices,
              state.deliveredNoticeActionIds,
            ),
            lastCopyPrompts: withLastCopyPrompts(
              state.lastCopyPrompts,
              settledPatch.appendedLastCopyPrompts,
            ),
            messages: nextMessages,
            // Same object when nothing above touched it, so the windowed
            // subscribers that compare by identity see no change on the
            // ordinary turn transition.
            transcriptWindow: nextWindow,
            sendWouldQueue: frame.sendWouldQueue ?? state.sendWouldQueue,
            sendHostFrameRevision: (state.sendHostFrameRevision ?? 0) + 1,
            runStatus: frame.runStatus,
            retirementHold,
            activeTurn: frame.activeTurn,
            turnInProgress: frame.turnInProgress ?? state.turnInProgress,
            turnLifecycleRevision: nextTurnLifecycleRevision(state, {
              activeTurn: frame.activeTurn,
              turnInProgress: frame.turnInProgress ?? state.turnInProgress,
              runStatus: frame.runStatus,
            }),
            backgroundItems: nextBackgroundItems,
            // No `??` here, unlike the two lines above, and the difference is
            // the point: those fields are omitted by an older host and
            // "omitted" means "unchanged", whereas a live `1.10` peer sets
            // these keys on EVERY frame with `undefined` meaning "the
            // traversal is over". Taking the fallback would make a settled
            // grace card immortal - the host never re-sends a card it has
            // cleared, so nothing would ever take it back down.
            pendingFallback: frame.pendingFallback,
            pendingReturn: frame.pendingReturn,
            lastFailedAttempt: frame.lastFailedAttempt,
            lastFallbackOutcome: frame.lastFallbackOutcome,
            // The turn-end state this frame already carries is the estimate's
            // clear: it survives only while the same turn is still live.
            thinkingTokens: thinkingTokensAfterTurnState(
              state.thinkingTokens,
              frame.activeTurn,
            ),
            // The settle usually arrives HERE rather than as a snapshot, and
            // this handler used not to touch the slot at all - so a traversal
            // that ended through the commoner frame type left a dead lease
            // standing, which the next open then read as a hold already in
            // flight. Same reconciler as the snapshot path: one rule, two
            // readers.
            fallbackChoiceLease: reconcileFallbackChoiceLeaseWithFrame(
              state.fallbackChoiceLease,
              frame.pendingFallback,
              connectionEpoch,
            ),
            // Keep background-stop pending state in lockstep with the
            // running-only list: a task that has left the list settled, so its
            // Stop is no longer in flight.
            ...backgroundStopSlices(state, nextBackgroundItems),
            liveAssistantMessage: liveAssistantForTurnStateFrame({
              current: state.liveAssistantMessage,
              previousTurnId,
              previousTurnStatus: activeTurnStatusOf(state.activeTurn),
              activeTurn: frame.activeTurn,
              messages: nextMessages,
            }),
            ...(turnIdChanged ? { liveTurnUsage: null } : {}),
          };
        });
        returnReconciledDraftSends(returnedDraftSends);
        // The other path that grows the window without seating a range:
        // `appendLiveRecords` adds the materialized row and `mapWindowMessages`
        // rewrites every record carrying the remapped turn. Same reason, same
        // guard - a no-op unless the fresh tier is genuinely over budget.
        evictWindowAfterInPlaceGrowth();
        // ...and the eviction guard is NOT the re-settle. It returns without
        // touching the accountant whenever the window is under
        // `TRANSCRIPT_WINDOW_MAX_BYTES`, and immediately on the legacy line -
        // so this handler wrote `backgroundItems` and seated the turn's frozen
        // row while the accountant kept the pre-turn figure. Buffered deltas
        // deliberately leave a streaming turn under-read, which makes the
        // completed turn the moment its real size first exists; a multi-megabyte
        // response followed by no range or snapshot stayed charged at the
        // pre-turn size for as long as the chat then stayed quiet.
        commitWholeSetSliceBudget();
        // Routed through the shared decider rather than calling
        // `restoreStagedWorktreeIntent` directly, so the swept-claimant rule
        // is applied here too.
        const handedBackForTurnState = restoreOneWorktreeIntent(
          restoredWorktreeIntentForTurnState,
          [],
          {
            surface: "owner",
            hostId: options.hostId,
            epicId: options.epicId,
            ownerKind: "chat",
            ownerId: options.chatId,
          },
          get().failedSendRestoration,
        );
        recordStagedRevisionFor(
          restoredWorktreeIntentForTurnState,
          handedBackForTurnState,
        );
        maybeDispatchPendingBackgroundSessionStop(set, get);
        // Same `??` fallbacks as the updater above, against the deferred
        // snapshot's own baseline rather than the store's: an older host omits
        // both fields, and "omitted" means "unchanged", not "cleared".
        advanceDeferredSnapshotAux((held) => ({
          sendWouldQueue: frame.sendWouldQueue ?? held.sendWouldQueue,
          runStatus: frame.runStatus,
          retirementHold: retirementHoldAfter(
            frame.retirementHold,
            held.retirementHold,
          ),
          activeTurn: frame.activeTurn,
          turnInProgress: frame.turnInProgress ?? held.turnInProgress,
          backgroundItems: frame.backgroundItems ?? held.backgroundItems,
          // Same rule as the store write above - "one rule per site, never two
          // copies of the rule". Without these two the held snapshot would
          // replay its own (older) card state when its tail arrives, and
          // because nothing re-sends a cleared card that replay is permanent.
          pendingFallback: frame.pendingFallback,
          pendingReturn: frame.pendingReturn,
          lastFailedAttempt: frame.lastFailedAttempt,
          // The supersession half of D215. Without this a held snapshot
          // replays the outcome it was sent with even after this frame cleared
          // it, and the announcer speaks a result that was withdrawn.
          lastFallbackOutcome: frame.lastFallbackOutcome,
          // Kept only while the held snapshot's turn is still this frame's
          // live turn; a turn end or a new turn drops the held number.
          thinkingTokensEstimate: thinkingTokensAfterTurnState(
            thinkingTokensFromSnapshot(
              held.activeTurn,
              held.thinkingTokensEstimate,
            ),
            frame.activeTurn,
          )?.estimate,
        }));
        if (upcomingReadTimer !== null && writingTurnId() !== null) {
          clearUpcomingRead();
          if (windowedLine) requestPlannedHydration();
        }
      },
      onBlockDelta: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        noteTriggerCompletion(frame.event);
        // The chat stream is the only source that can prove a success happened
        // after a renderer-local transport failure. Notification-feed rows
        // arrive on an independent replicated stream, so their arrival order
        // cannot establish lifecycle order. A live terminal completion can:
        // acknowledge only this host-bound chat's earlier local failure.
        // Matching the active turn also keeps a late terminal delta from an
        // older turn from consuming a failure that belongs to the current
        // one. If the connection closes after this event, the recurring
        // failure write below flips the row unread again.
        if (
          frame.event.type === "turn.completed" &&
          isQualifiedTurnCompletion(frame.event.turnId) &&
          notificationUserId !== null &&
          notificationDependencies.appLocalNotifications.getState()
            .activeUserId === notificationUserId
        ) {
          const observedAt = Date.now();
          notificationDependencies.appLocalNotifications
            .getState()
            .markEntityAsRead(
              options.hostId,
              { epicId: options.epicId, chatId: options.chatId },
              observedAt,
            );
          // Every renderer has its own app-local Zustand store. Broadcast the
          // same live, causally-qualified proof so a sibling window whose
          // stream died can acknowledge its copy of the earlier failure too.
          // This is deliberately ephemeral: replaying a retained completion
          // could consume a failure from a later connection lifecycle.
          notificationDependencies.completionAcknowledgements.publish({
            userId: notificationUserId,
            originHostId: options.hostId,
            epicId: options.epicId,
            chatId: options.chatId,
            turnId: frame.event.turnId,
            observedAt,
          });
        }
        // A block delta is the most direct evidence of a write to the streaming
        // turn this client ever gets - it needs no index echo to follow it and
        // no `blocksVersion` to be present. Counted here, before the fold that
        // may or may not find a body to apply it to, because the mark asks what
        // the HOST did while the request was in the air, not what this client
        // could do with it. An echo for the same write counts again; the mark is
        // a monotonic clock, so double-counting one write costs nothing.
        //
        // Except for an event the reducer will reject as belonging to a
        // different turn - a late `usage.updated` from the previous turn on
        // OpenCode's SSE ordering, say (see `applyBlockDelta`'s own check). That
        // is not a write to the streaming turn's body at all, and counting it
        // retired a perfectly current catch-up answer and spent a round asking
        // the host to re-send a body that had not changed.
        const writingTurn = writingTurnId();
        if (
          writingTurn !== null &&
          countsAsActiveTurnWrite(frame.event, writingTurn)
        ) {
          const before = get().transcriptWindow;
          const window = recordTurnWrite(writingTurn, false, before);
          if (window !== before) publishWindowedTranscript(window, null);
          withholdWrittenTurnUnavailableProof(writingTurn);
        } else if (frame.event.type !== "usage.updated") {
          // Advance only `bodyWriteMark` (never `activeTurnWriteMark`) so
          // non-active content writes (detached subagent terminals, image
          // resolutions, late turn terminals) cannot be mistaken as predating
          // an already in-flight range without disturbing an unrelated turn.
          bodyWriteMark += 1;
        }
        bufferedDeltas.push({
          event: frame.event,
          turnId: writingTurn,
          writeMark: bodyWriteMark,
        });
        lease.requestFlush();
        // The `code: "auth"` error frame is the one live push that flips the
        // re-auth banner on mid-session. The failed turn's error block also
        // renders in the transcript as the failure's durable record; failures
        // with no live subscriber are instead caught on snapshot by
        // `nudgeProviderAuthFromPersistedError` above.
        if (
          frame.event.type === "error" &&
          frame.event.code === AUTH_ERROR_CODE
        ) {
          // Nudge `providers.list` to refetch (and read the host's poisoned
          // `unauthenticated`) so the banner mounts + send blocks. Record the
          // SAME turnId marker `nudgeProviderAuthFromPersistedError` uses, so
          // the snapshot that follows this live failure (on this connection
          // or after a reconnect) doesn't nudge a second time for the
          // identical turn.
          if (options.onProviderAuthError !== null) {
            nudgedAuthErrorTurnId = get().activeTurn?.turnId ?? null;
            options.onProviderAuthError();
          }
        }
      },
      onApprovalRequested: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => ({
          pendingApprovals: upsertApproval(
            state.pendingApprovals,
            frame.approval,
          ),
        }));
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingApprovals: [
            ...upsertApproval(held.pendingApprovals, frame.approval),
          ],
        }));
      },
      onApprovalResolved: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => ({
          pendingApprovals: state.pendingApprovals.filter(
            (approval) => approval.approvalId !== frame.approvalId,
          ),
        }));
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingApprovals: held.pendingApprovals.filter(
            (approval) => approval.approvalId !== frame.approvalId,
          ),
        }));
      },
      onRequestFrame: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => {
          if (frame.kind === "requestClosed") {
            return {
              pendingRequests: state.pendingRequests.filter(
                (request) => request.id !== frame.requestId,
              ),
            };
          }
          const next = frame.request;
          return {
            settledRequests: withSettledRequests(state.settledRequests, [next]),
            pendingRequests: state.pendingRequests.some(
              (request) => request.id === next.id,
            )
              ? state.pendingRequests.map((request) =>
                  request.id === next.id ? next : request,
                )
              : [...state.pendingRequests, next],
          };
        });
        commitWholeSetSliceBudget();
      },
      onFileEditApprovalRequested: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => ({
          pendingFileEditApprovals: upsertFileEditApproval(
            state.pendingFileEditApprovals,
            frame.approval,
          ),
        }));
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingFileEditApprovals: [
            ...upsertFileEditApproval(
              held.pendingFileEditApprovals,
              frame.approval,
            ),
          ],
        }));
      },
      onFileEditApprovalResolved: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => ({
          pendingFileEditApprovals: state.pendingFileEditApprovals.filter(
            (approval) => approval.approvalId !== frame.approvalId,
          ),
        }));
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingFileEditApprovals: held.pendingFileEditApprovals.filter(
            (approval) => approval.approvalId !== frame.approvalId,
          ),
        }));
      },
      onInterviewRequested: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // Consuming frame: the host emits this interview's `blockDelta` first,
        // but that delta is still buffered until the next coordinator tick.
        // Publishing the pending id ahead of its block would expose a
        // host-pending interview with no `streaming` segment - which
        // `findUnanswerableInterviews` reads as permanently stuck and answers
        // with the destructive dismiss affordance, mid-normal-Q&A.
        flushBlockDeltas();
        set((state) => ({
          pendingInterviews: upsertPendingInterview(state.pendingInterviews, {
            blockId: frame.blockId,
            requestedAt: frame.requestedAt,
          }),
        }));
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingInterviews: [
            ...upsertPendingInterview(held.pendingInterviews, {
              blockId: frame.blockId,
              requestedAt: frame.requestedAt,
            }),
          ],
        }));
      },
      onInterviewAnswered: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        const state = get();
        const lifecycle = interviewLifecycleTranscript(state, {
          kind: "answered",
          blockId: frame.blockId,
          settlementId: frame.settlementId,
          settlementSource: frame.settlementSource,
          resolvedAt: frame.resolvedAt,
          answers: frame.answers,
          reason: null,
          outcome: "answered",
          draftAnswers: [],
          delivery: frame.delivery,
        });
        const resolvedPendingOwner =
          lifecycle.resolvedPendingOwner ||
          (!lifecycle.matchedOwner &&
            state.pendingInterviews.some(
              (interview) => interview.blockId === frame.blockId,
            ));
        const { messages, liveAssistantMessage } = lifecycle.patch;
        set({
          ...lifecycle.patch,
          pendingInterviews: resolvedPendingOwner
            ? withoutPendingInterview(state.pendingInterviews, frame.blockId)
            : state.pendingInterviews,
          pendingActions: resolvedPendingOwner
            ? withoutInterviewActionsForBlock(
                state.pendingActions,
                frame.blockId,
              )
            : state.pendingActions,
          acceptedActions: withoutSupersededInterviewDeliveryRetryActions(
            resolvedPendingOwner
              ? withoutInterviewActionsForBlock(
                  state.acceptedActions,
                  frame.blockId,
                )
              : state.acceptedActions,
            messages,
            liveAssistantMessage,
            null,
          ),
        });
        // Unconditional, unlike the store write above. `resolvedPendingOwner`
        // asks whether the STORE still listed this interview; a deferred
        // snapshot is a different list and may still carry it. Settled is
        // settled on either.
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingInterviews: [
            ...withoutPendingInterview(held.pendingInterviews, frame.blockId),
          ],
        }));
        if (resolvedPendingOwner) {
          noteClosedQuestions((blockId) => blockId === frame.blockId, false);
          settleInterviewDraft(
            { epicId: options.epicId, chatId: options.chatId },
            frame.blockId,
            options.userId === null
              ? null
              : { hostId: options.hostId, accountId: options.userId },
          );
        }
      },
      onInterviewErrored: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        const state = get();
        const lifecycle = interviewLifecycleTranscript(state, {
          kind: "errored",
          blockId: frame.blockId,
          settlementId: frame.settlementId,
          settlementSource: frame.settlementSource,
          resolvedAt: frame.resolvedAt,
          answers: [],
          reason: frame.reason,
          outcome: frame.outcome,
          draftAnswers: frame.draftAnswers,
          delivery: frame.delivery,
        });
        const resolvedPendingOwner =
          lifecycle.resolvedPendingOwner ||
          (!lifecycle.matchedOwner &&
            state.pendingInterviews.some(
              (interview) => interview.blockId === frame.blockId,
            ));
        const { messages, liveAssistantMessage } = lifecycle.patch;
        set({
          ...lifecycle.patch,
          pendingInterviews: resolvedPendingOwner
            ? withoutPendingInterview(state.pendingInterviews, frame.blockId)
            : state.pendingInterviews,
          pendingActions: resolvedPendingOwner
            ? withoutInterviewActionsForBlock(
                state.pendingActions,
                frame.blockId,
              )
            : state.pendingActions,
          acceptedActions: withoutSupersededInterviewDeliveryRetryActions(
            resolvedPendingOwner
              ? withoutInterviewActionsForBlock(
                  state.acceptedActions,
                  frame.blockId,
                )
              : state.acceptedActions,
            messages,
            liveAssistantMessage,
            null,
          ),
        });
        // Unconditional, unlike the store write above. `resolvedPendingOwner`
        // asks whether the STORE still listed this interview; a deferred
        // snapshot is a different list and may still carry it. Settled is
        // settled on either.
        commitWholeSetSliceBudget();
        advanceDeferredSnapshotAux((held) => ({
          pendingInterviews: [
            ...withoutPendingInterview(held.pendingInterviews, frame.blockId),
          ],
        }));
        if (resolvedPendingOwner) {
          noteClosedQuestions((blockId) => blockId === frame.blockId, false);
          settleInterviewDraft(
            { epicId: options.epicId, chatId: options.chatId },
            frame.blockId,
            options.userId === null
              ? null
              : { hostId: options.hostId, accountId: options.userId },
          );
        }
      },
      onEventAppended: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // The durable outcome of a restore names its action, so it retires
        // the accepted `restoreCheckpoint` record exactly - the door for a
        // `restoreCompleted` frame that never arrives. Before the transcript
        // arms below, which differ by line; the record is line-independent.
        if (frame.event.type === "checkpoint.restored") {
          set((state) => {
            const evidence = restoreOutcomesFrom([frame.event]);
            const settled = settleRestoreAttemptsByEvidence(
              state,
              evidence,
              connectionEpoch,
            );
            return {
              acceptedActions: settled.acceptedActions,
              settledRestoreCompletions: settled.settledRestoreCompletions,
              // Also for a spinner this window did not originate (no record
              // to match through): a live outcome is in order, so it is the
              // slot's own attempt.
              restore: settleObservedRestoreSlot(settled.restore, evidence),
            };
          });
        }
        if (windowedLine) {
          takeLiveRecords({ messages: [], events: [frame.event] });
          return;
        }
        set((state) => ({
          events: eventExists(state.events, frame.event.eventId)
            ? state.events
            : [...state.events, frame.event],
        }));
        // Same asymmetry as `onMessageAccepted`, and the same remedy: the
        // early return above settles through `takeLiveRecords`, this arm did
        // not settle at all.
        commitLegacyTranscriptBudget();
      },
      onRestoreStarted: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        // The accepted `restoreCheckpoint` record is NOT retired here. This
        // slot is the spinner, and a reconnect snapshot sweeps it
        // (`sweepStaleRestoreSlot`); the record is the parking hold, and it
        // keeps holding until completion evidence (`onRestoreCompleted`, the
        // durable `checkpoint.restored` event, an error notice for the
        // action). Retiring it at the start handed the hold to a slot that
        // did not survive the reconnect, and the epic parked over a restore
        // still writing files.
        set({
          restore: {
            kind: "in-flight",
            checkpointId: frame.checkpointId,
            restoringUserId: frame.restoringUserId,
            restoringHostId: frame.restoringHostId,
            startedAt: frame.startedAt,
            connectionEpoch,
          },
        });
      },
      onRestoreProgress: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => {
          const prev = state.restore;
          // Progress frames only refine the matching in-flight/progress
          // entry. Late-arriving progress for a previous checkpoint or
          // for a flow that already completed is ignored.
          if (
            prev === null ||
            prev.kind === "completed" ||
            prev.checkpointId !== frame.checkpointId
          ) {
            return state;
          }
          return {
            restore: {
              kind: "progressing",
              checkpointId: prev.checkpointId,
              restoringUserId: prev.restoringUserId,
              restoringHostId: prev.restoringHostId,
              startedAt: prev.startedAt,
              processedCount: frame.processedCount,
              totalCount: frame.totalCount,
              // A progress frame is live proof the restore is still running
              // on THIS connection - refresh the stamp so the next snapshot
              // does not clear an actively-progressing slot.
              connectionEpoch,
            },
          };
        });
      },
      onRestoreCompleted: (frame) => {
        if (disposed || !matchesChat(options, frame.epicId, frame.chatId)) {
          return;
        }
        set((state) => {
          // One attempt finished. The frame carries no client action id, so
          // the ledger answers first: a completion whose durable outcome
          // reached this client ahead of the frame (a snapshot serialized in
          // the host's journal-then-broadcast gap) has already retired its
          // record exactly, and retiring "the earliest for this checkpoint"
          // here would take a second attempt's record instead
          // Otherwise retire ONE record, the earliest accepted,
          // which is the attempt the host reached first; a second attempt
          // accepted behind it keeps its own record until its own completion.
          const answered = consumeSettledRestoreCompletion(
            state.settledRestoreCompletions,
            frame.checkpointId,
            frame.finishedAt,
          );
          return {
            restore: {
              kind: "completed",
              checkpointId: frame.checkpointId,
              finishedAt: frame.finishedAt,
              results: [...frame.results],
            },
            settledRestoreCompletions: answered.entries,
            acceptedActions: answered.consumed
              ? state.acceptedActions
              : withoutEarliestAcceptedRestoreActionFor(
                  state.acceptedActions,
                  frame.checkpointId,
                ),
          };
        });
      },
      onErrorNotice: (frame) => {
        if (
          disposed ||
          !matchesChat(options, frame.epicId, frame.chatId) ||
          !mayUsePoolChatIdentity()
        ) {
          return;
        }
        // The host does not stop at the rejected ack. `rejectAction` persists
        // and broadcasts the failure and then sends a SEPARATE `errorNotice`
        // carrying the same client action id - so returning early from
        // `onActionAck` suppressed only the notice that callback synthesizes,
        // and the host's own arrived a moment later and made the "silent"
        // first refusal loud after all. A successful retry still showed the
        // user a missing-attachment warning for a message that went through.
        //
        // Suppressed by ACTION ID and only while that exact action is the one
        // being recovered, so the retry's own new id stays loud and a second
        // refusal says its piece.
        const noticeActionId = frame.notice.clientActionId;
        if (
          noticeActionId !== null &&
          (Object.hasOwn(get().hashOnlyRecoveries, noticeActionId) ||
            consumeSuppressedNotice(noticeActionId))
        ) {
          return;
        }
        // The computer's notice for a removed-account refusal carries the
        // same sentence as its acknowledgement, which the app never shows.
        const notice = isRemovedProfileRefusalCode(frame.notice.code)
          ? { ...frame.notice, message: REMOVED_PROFILE_PIN_TEXT }
          : frame.notice;
        set((state) => ({
          errorNotices: appendErrorNotice(
            state.errorNotices,
            notice,
            state.deliveredNoticeActionIds,
          ),
          // A notice naming an accepted restore is the host saying that
          // attempt is over without a completion - the third retirement
          // door, so a failed restore does not hold the epic resident. Its
          // spinner goes with it.
          ...(frame.notice.clientActionId === null
            ? {}
            : settleRestoreAttemptsByEvidence(
                state,
                [
                  {
                    clientActionId: frame.notice.clientActionId,
                    kind: "refusal",
                  },
                ],
                connectionEpoch,
              )),
        }));
      },
      applyStatus: (event, poolCopyRefusal) => {
        if (disposed) return;
        const { status, reason, retryCause, continuity, poolHandshake } = event;
        const receivedFatalClose = recordFatalClose(event);
        const keepsPoolCopyRefusal =
          status === "closed" && reason?.kind !== "fatalError";
        const lostConnection =
          continuity !== "held" &&
          (status === "reconnecting" || status === "closed");
        const poolBuildFailed =
          poolIndexCloseCode(reason) === "CHAT_INDEX_BUILD_FAILED";
        if (lostConnection) {
          if (sendTimings.enabled) {
            for (const action of Object.values(get().pendingActions)) {
              if (action.action === "send" && action.messageId !== null)
                sendTimings.mark(action.messageId, "transport_closed");
            }
          }
          // Frames dispatched on the lost connection can no longer be
          // answered. Only stamps get older here - nothing is cancelled
          // until an authoritative post-reconnect snapshot arrives.
          bumpConnectionEpoch();
        }
        const resetHistoryRetry =
          status === "open" ? null : { retryingHistoryFromRevision: null };
        set((state) => {
          const turn =
            status === "closed"
              ? { activeTurn: null, runStatus: "idle" as const }
              : { activeTurn: state.activeTurn, runStatus: state.runStatus };
          // Capture a fatal close so the tile can show the host's reason
          // (e.g. CHAT_INVALID) instead of spinning forever. A non-fatal close
          // (caller teardown) keeps any prior value; any (re)connect clears it.
          const resolveFatalClose = () => {
            if (status !== "closed") return null;
            return receivedFatalClose ?? state.fatalClose;
          };
          // The negotiated `chat.subscribe` version is stable per connection and
          // available once the handshake completes (status `open`). Capture the
          // steer-protocol capability there so the composer only resolves
          // `after_safe_point` against a host that understands it; a non-open
          // status drops it back to `false` so a reconnect re-confirms.
          const resolveSteerProtocolSupported = () => {
            if (status === "open") {
              return streamClient?.sameTurnSteeringProtocolSupported() ?? false;
            }
            return false;
          };
          const resolveInterviewDeliveryRetryProtocolSupported = () => {
            if (status === "open") {
              return (
                streamClient?.interviewSettlementActionsProtocolSupported?.() ??
                false
              );
            }
            return false;
          };
          // THREE states, unlike the two gates above, and the third is the
          // point. `null` is "this session cannot say yet" - the handshake has
          // not completed, or a handle that predates the probe - and a surface
          // reading it falls back to what the harness CATALOG line proves.
          // `false` is a line that answered and cannot carry `auto`.
          //
          // Collapsing the unknown into `false` would veto Auto on every
          // not-yet-open session and every older fixture, which is a much
          // louder wrong answer than the latent case this gate exists for.
          const resolveAutoPermissionModeProtocolSupported = () => {
            if (status !== "open") return null;
            return (
              streamClient?.autoPermissionModeProtocolSupported?.() ?? null
            );
          };
          // Three states like the auto flag, but KEPT off `open`: it decides
          // whether past rows show, not what a frame may carry (see the
          // field).
          const resolveQueuePauseReasonProtocolSupported = () => {
            if (status !== "open") {
              return state.queuePauseReasonProtocolSupported;
            }
            return streamClient?.queuePauseReasonProtocolSupported?.() ?? null;
          };
          const resolveManagedCommandsOpenOnly = () => {
            if (status !== "open") {
              return state.managedCommandsOpenOnly;
            }
            return (
              streamClient?.managedCommandsOpenOnlyProtocolSupported?.() ?? null
            );
          };
          const resolveHistoryFactProtocolSupported = () => {
            if (status !== "open") {
              return state.historyFactProtocolSupported;
            }
            return streamClient?.historyFactProtocolSupported?.() ?? null;
          };
          // One attempt that failed before delivering a snapshot, counted for
          // the tile's bounded loading gate (see `PreSnapshotRetryEvidence`).
          //
          // `reconnecting` is the whole trigger because it is what every such
          // failure looks like from here: the transport publishes it once per
          // dropped socket, failed dial and retryable fatal, and then
          // re-dials. A retryable fatal's details come with it as
          // `retryCause`. The two statuses that are NOT counted each already
          // have their own surface - a terminal `closed` carries
          // `fatalClose`, and `open`/`connecting` are attempts still in
          // flight.
          //
          // A close for good is the host's newer answer: what it said on the
          // refusals before it no longer holds, their count does.
          const fatalClose = resolveFatalClose();
          const resolvePreSnapshotRetries = () => {
            if (fatalClose !== null && state.preSnapshotRetries !== null) {
              return { ...state.preSnapshotRetries, code: null, reason: null };
            }
            if (
              state.snapshotLoaded ||
              status !== "reconnecting" ||
              continuity === "held"
            ) {
              return state.preSnapshotRetries;
            }
            return countPreSnapshotRetry(
              state.preSnapshotRetries,
              retryCause,
              Date.now(),
              performance.now(),
            );
          };
          return {
            connectionStatus: status,
            ...resetHistoryRetry,
            snapshotLoaded: poolBuildFailed ? false : state.snapshotLoaded,
            ...turn,
            retirementHold: status === "closed" ? null : state.retirementHold,
            turnLifecycleRevision: nextTurnLifecycleRevision(state, {
              ...turn,
              turnInProgress: state.turnInProgress,
            }),
            steerProtocolSupported: resolveSteerProtocolSupported(),
            ...openConnectionProtocolFlags(status, streamClient),
            interviewDeliveryRetryProtocolSupported:
              resolveInterviewDeliveryRetryProtocolSupported(),
            autoPermissionModeProtocolSupported:
              resolveAutoPermissionModeProtocolSupported(),
            requestsProtocolSupported: requestsSupportedOn(status),
            queuePauseReasonProtocolSupported:
              resolveQueuePauseReasonProtocolSupported(),
            managedCommandsOpenOnly: resolveManagedCommandsOpenOnly(),
            historyFactProtocolSupported: resolveHistoryFactProtocolSupported(),
            fatalClose,
            poolStreamHandshake: poolHandshake ?? state.poolStreamHandshake,
            poolCopyRefusal: keepsPoolCopyRefusal
              ? state.poolCopyRefusal
              : poolCopyRefusal,
            preSnapshotRetries: resolvePreSnapshotRetries(),
          };
        });
        if (status === "closed") {
          advanceDeferredSnapshotAux(() => ({ retirementHold: null }));
        }
        noteAttentionConnection(event, get);
        if (
          isUnauthorizedClose(status, reason) &&
          options.onAuthError !== null
        ) {
          options.onAuthError();
        }
      },
    };

    /**
     * The stream-facing callbacks: every frame this store accepts, each inert
     * once its generation is retired.
     *
     * The guard used to be written out by hand on all twenty-seven, and the bug
     * it prevents - a superseded socket's frame landing in the live store -
     * returned the moment a twenty-eighth was added without the line. The
     * pass-through frames now wire it through the shared {@link guardHandler},
     * which is the same check in one place; the three that do more than forward
     * keep their bodies and check {@link streamGuard} themselves, because the
     * work they do after the frame is this store's, not the guard's.
     *
     * `callbacks.onX` is read here, when the handler is wired, rather than per
     * frame. Nothing reassigns a member of that object, and a future change
     * that wants to swap one at runtime has to take that up with this line.
     */
    const makeCallbacks = (
      streamGeneration: number,
      requiredHandshake: PoolChatStreamHandshake | undefined,
      refusedHandshake: PoolChatStreamHandshake | undefined,
      attempt: StreamNotificationAttempt,
    ): ChatStreamCallbacks => {
      let poolHandshake: PoolChatStreamHandshake | null = null;
      const guarded = <TArgs extends unknown[]>(
        handler: (...args: TArgs) => void,
      ): ((...args: TArgs) => void) =>
        guardHandler(streamGuard, streamGeneration, handler);
      /**
       * Everything this store does with a status, split out from the callback so
       * the callback can hold ONE extra decision: whether there is a store yet.
       *
       * Every line here needs one. `get()` below reads state zustand assigns
       * only after the initializer RETURNS, the epoch mirror writes
       * `store.setState`, and `callbacks.applyStatus` ends in a `set()`
       * whose updater is handed `undefined` during construction. Splitting keeps
       * that one decision at the boundary instead of growing a second,
       * construction-time copy of this logic.
       */
      // The pool refusing the stated owner is the identity outcome, not a
      // refusal of an address's computer check: the tile shows the identity
      // notice, or a fresh tile closes alone, and nothing is notified.
      const poolExpectationClose = (
        reason: StreamCloseReason | null,
      ): boolean =>
        poolSessionId !== null &&
        reason?.kind === "fatalError" &&
        ADDRESS_OPEN_REFUSAL_CODES.has(reason.details.code);
      // A fenced old host closing a migrating or already-moved tab with
      // `CHAT_NOT_VISIBLE` is an expected handoff: the tab follows the bot to
      // its new host silently without raising a stream-failure toast or badge.
      const movedAwayNotVisibleClose = (reason: StreamCloseReason): boolean =>
        reason.kind === "fatalError" &&
        reason.details.code === "CHAT_NOT_VISIBLE" &&
        (isChatMovingOrMovedAwayFromHost(
          options.epicId,
          options.chatId,
          options.hostId,
        ) ||
          resolveCurrentChatOwnerHostId({
            queryClient,
            epicId: options.epicId,
            chatId: options.chatId,
            staleHostId: options.hostId,
            ownerUserId: undefined,
          }) !== null);
      // A sandbox a member destroyed ends its session as a revocation; the
      // chat says who destroyed it, and nothing needs attention. A refused
      // open by address closes its own tile with its own notice.
      const fatalCloseHasOwnSurface = (reason: StreamCloseReason): boolean =>
        poolIndexCloseCode(reason) !== null ||
        endedSandboxHost(options.hostId) !== null ||
        poolExpectationClose(reason) ||
        movedAwayNotVisibleClose(reason) ||
        (options.openedByAddress === true &&
          reason.kind === "fatalError" &&
          ADDRESS_OPEN_REFUSAL_CODES.has(reason.details.code));
      const refusalUnsettled = (reason: StreamCloseReason): boolean =>
        reason.kind === "fatalError" &&
        reason.details.code === "EPIC_ACCESS_DENIED" &&
        !get().snapshotLoaded &&
        options.taskRefusesAccess?.() === false;
      // The set-aside card says why too (`closeExplainsItself`), and a chat
      // whose refusal isn't settled still shows that it is opening.
      const closeHasOwnSurface = (reason: StreamCloseReason): boolean =>
        refusalUnsettled(reason) ||
        fatalCloseHasOwnSurface(reason) ||
        closeExplainsItself(reason);
      const recordPoolExpectationClose = (event: ChatStreamStatus): void => {
        if (
          storeReady &&
          event.status === "closed" &&
          poolExpectationClose(event.reason)
        ) {
          set({ poolChatIdentityMismatch: true });
        }
      };
      const applyConnectionStatus = (event: ChatStreamStatus): void => {
        if (!streamGuard.isCurrent(streamGeneration)) return;
        const { status, reason, poolHandshake } = event;
        trackAttemptOpen(attempt, status);
        recordPoolExpectationClose(event);
        const poolCopyRefusal =
          poolSessionId !== null &&
          status === "closed" &&
          isPoolChatCopyFallbackClose(reason)
            ? { handshake: poolHandshake }
            : null;
        // A RETRYABLE fatalError is the transport saying "not now" - the client
        // is already reconnecting on its own backoff and the user needs to do
        // nothing. Notifying on it turned an overnight sleep into a stack of
        // "Agent stream closed unexpectedly" rows (one per dark wake), which
        // read as data loss when nothing was lost. Only an adjudicated close -
        // one the user must act on - is worth a notification.
        if (
          status === "closed" &&
          reason?.kind === "fatalError" &&
          reason.details.retryable !== true &&
          fatalCloseNotificationGeneration !== streamGeneration
        ) {
          finishOpen("failed");
          fatalCloseNotificationGeneration = streamGeneration;
          fatalCloseTurnId = get().activeTurn?.turnId ?? null;
          if (
            attempt.mayNotify &&
            !get().poolChatIdentityMismatch &&
            options.fatalCloseNotification !== "silent" &&
            !closeHasOwnSurface(reason)
          ) {
            notificationDependencies.appLocalNotifications
              .getState()
              .upsertRecurringFailure(
                chatStreamErrorNotification({
                  hostId: options.hostId,
                  epicId: options.epicId,
                  chatId: options.chatId,
                  details: reason.details,
                }),
              );
          }
        }
        callbacks.applyStatus(event, poolCopyRefusal);
      };
      return {
        onOpenStream: openTiming?.bind,
        ...(requiredHandshake === undefined
          ? {}
          : { requiredPoolStreamHandshake: requiredHandshake }),
        ...(refusedHandshake === undefined
          ? {}
          : { refusedPoolStreamHandshake: refusedHandshake }),
        onPoolStreamHandshake: (handshake) => {
          poolHandshake = handshake;
        },
        onSnapshot: (frame) => {
          if (!streamGuard.isCurrent(streamGeneration)) return;
          if (matchesChat(options, frame.epicId, frame.chatId)) {
            if (!acceptPoolSnapshot(frame.snapshot)) return;
            finishOpen("snapshot");
            noteSendSnapshot(
              frame.snapshot.chat.messages,
              frame.snapshot.queue,
            );
          }
          callbacks.onSnapshot(frame);
          const activeTurnId = get().activeTurn?.turnId ?? null;
          if (activeTurnId !== null && activeTurnId !== fatalCloseTurnId) {
            fatalCloseTurnId = null;
          }
        },
        onWorktreeStateChanged: guarded(callbacks.onWorktreeStateChanged),
        onManagedCommandsChanged: guarded(callbacks.onManagedCommandsChanged),
        onHeldUpdatesChanged: guarded(callbacks.onHeldUpdatesChanged),
        onPersonWriteChanged: guarded(callbacks.onPersonWriteChanged),
        onAccessPublicationChanged: guarded(
          callbacks.onAccessPublicationChanged,
        ),
        onChatHistoryChanged: guarded(callbacks.onChatHistoryChanged),
        onCodexGoalChanged: guarded(callbacks.onCodexGoalChanged),
        onPortForwardsChanged: guarded(callbacks.onPortForwardsChanged),
        onThinkingTokens: guarded(callbacks.onThinkingTokens),
        onRequestFrame: guarded(callbacks.onRequestFrame),
        // Guarded like every frame above rather than passed through: whatever
        // binds these must not apply a hydration response from a stream
        // generation this store has already replaced.
        onWindowedSnapshot: guarded(callbacks.onWindowedSnapshot),
        onSkeletonChunk: guarded(callbacks.onSkeletonChunk),
        onIndexChanged: guarded(callbacks.onIndexChanged),
        onRange: guarded(callbacks.onRange),
        onAccumulatedChanges: guarded(callbacks.onAccumulatedChanges),
        // A retired generation's socket must not record an offer the live
        // connection's first chunk would then be read against.
        readSkeletonResume: () =>
          streamGuard.isCurrent(streamGeneration)
            ? callbacks.readSkeletonResume()
            : null,
        onActionAck: guarded(callbacks.onActionAck),
        onMessageAccepted: guarded(callbacks.onMessageAccepted),
        onQueueChanged: guarded(callbacks.onQueueChanged),
        onMessageDeliveryChanged: guarded(callbacks.onMessageDeliveryChanged),
        onTurnStateChanged: (frame) => {
          if (!streamGuard.isCurrent(streamGeneration)) return;
          callbacks.onTurnStateChanged(frame);
          const activeTurnId = get().activeTurn?.turnId ?? null;
          if (activeTurnId !== null && activeTurnId !== fatalCloseTurnId) {
            fatalCloseTurnId = null;
          }
        },
        onWaitingTriggerStatus: guarded((frame) =>
          waitingTriggers.status(frame),
        ),
        onBlockDelta: guarded(callbacks.onBlockDelta),
        onApprovalRequested: guarded(callbacks.onApprovalRequested),
        onApprovalResolved: guarded(callbacks.onApprovalResolved),
        onFileEditApprovalRequested: guarded(
          callbacks.onFileEditApprovalRequested,
        ),
        onFileEditApprovalResolved: guarded(
          callbacks.onFileEditApprovalResolved,
        ),
        onInterviewRequested: guarded(callbacks.onInterviewRequested),
        onInterviewAnswered: guarded(callbacks.onInterviewAnswered),
        onInterviewErrored: guarded(callbacks.onInterviewErrored),
        onEventAppended: guarded(callbacks.onEventAppended),
        onRestoreStarted: guarded(callbacks.onRestoreStarted),
        onRestoreProgress: guarded(callbacks.onRestoreProgress),
        onRestoreCompleted: guarded(callbacks.onRestoreCompleted),
        onErrorNotice: guarded(callbacks.onErrorNotice),
        // The one frame that can arrive before this store EXISTS.
        //
        // `createStreamClient()` runs inside the `create()` initializer, and
        // `LogicalStream.onStatusChange` replays a terminal `closed`
        // SYNCHRONOUSLY to a handler installed after that transition - which is
        // precisely how `ChatStreamClient`'s constructor installs its own. So a
        // remote chat dialled against an already-closed logical stream lands
        // here from inside the initializer, where `get()` returns `undefined`,
        // `set()`'s updater is handed `undefined`, and `store` is in its
        // temporal dead zone. It threw, the factory's `catch` rolled the store
        // back and rethrew, and the tile got no session at all - a crash where
        // the honest answer was a closed chat.
        //
        // Deferred to a microtask rather than reimplemented for the
        // construction case: `create()` is synchronous, so by the time this
        // runs the store exists and the SAME handler applies the status through
        // the same path. It is also the answer this transport stack already
        // gives to this hazard - `createInertStreamSession` in
        // `ws-stream-client.ts` defers its terminal status for one microtask
        // "so a wrapper constructor finishes wiring its handlers first".
        //
        // Nothing can interleave in the gap: construction runs to completion in
        // one task, so the only thing this reorders against is the rest of that
        // construction, and the epoch bump inside is counted either way.
        onConnectionStatus: (status, reason, retryCause, continuity) => {
          const event = {
            status,
            reason,
            retryCause,
            continuity,
            poolHandshake,
          };
          if (storeReady) {
            applyConnectionStatus(event);
            return;
          }
          queueMicrotask(() => {
            // Construction can also FAIL - the factory throws, `create()` never
            // returns, and `storeReady` never flips. Re-read rather than assume:
            // a status deferred out of a doomed construction has nothing to land
            // on, and running it would trade a synchronous throw for an
            // unhandled one in a microtask.
            if (!storeReady) return;
            applyConnectionStatus(event);
          });
        },
      };
    };

    const createStreamClient = (
      requiredHandshake: PoolChatStreamHandshake | undefined,
      refusedHandshake: PoolChatStreamHandshake | undefined,
      background: boolean,
    ): ChatStreamClientHandle => {
      const streamGeneration = streamGuard.next();
      captureOwnerRefusalAtRead();
      // A background probe only earns the ordinary policy once a live view
      // owns this open attempt. Future attempts make their own decision.
      const attempt: StreamNotificationAttempt = {
        open: false,
        mayNotify: !background,
      };
      // Zustand hands this same getState function to each consuming tile.
      openTiming = timeOpenStream?.(options.epicId, options.chatId, get);
      const client = options.streamClientFactory(
        options.epicId,
        options.chatId,
        makeCallbacks(
          streamGeneration,
          requiredHandshake,
          refusedHandshake,
          attempt,
        ),
      );
      notificationAttempt = attempt;
      return client;
    };

    const retryStream = (
      handshake: PoolChatStreamHandshake | undefined,
      background: boolean,
      keepTranscript: boolean,
    ): boolean => {
      if (disposed) return false;
      const prior = get();
      closeStreamClient();
      clearBufferedDeltas();
      set({
        connectionStatus: "connecting",
        steerProtocolSupported: false,
        draftBlobBridgeSupported: false,
        interviewDeliveryRetryProtocolSupported: false,
        autoPermissionModeProtocolSupported: null,
        ultracodeProtocolSupported: false,
        deferredTriggerProtocolSupported: false,
        requestsProtocolSupported: false,
        queuedWorktreeIntentProtocolSupported: null,
        queuePauseReasonProtocolSupported: keepTranscript
          ? prior.queuePauseReasonProtocolSupported
          : null,
        managedCommandsOpenOnly: keepTranscript
          ? prior.managedCommandsOpenOnly
          : null,
        historyFactProtocolSupported: keepTranscript
          ? prior.historyFactProtocolSupported
          : null,
        fatalClose: null,
        poolCopyRefusal: null,
        poolStreamHandshake: handshake ?? null,
        snapshotLoaded: keepTranscript && prior.snapshotLoaded,
        poolSnapshotSubscriptionId: null,
        poolChatIdentityMismatch: false,
        // A LATER pre-snapshot wait begins here, and the tile's anchor
        // describes one that already ended. Stamped only when a snapshot
        // had landed: a retry before the first one is still the same wait,
        // whose clock the tile owns (see `preSnapshotReloadStartedAt`).
        preSnapshotReloadStartedAt:
          prior.snapshotLoaded && !keepTranscript
            ? { startedAt: Date.now(), elapsedStart: performance.now() }
            : prior.preSnapshotReloadStartedAt,
      });
      try {
        streamClient = createStreamClient(
          handshake,
          prior.poolCopyRefusal?.handshake ?? undefined,
          background,
        );
      } catch (cause) {
        // The replacement factory can throw (durable-transport wiring throws
        // on a failed subscription). Without this restore the session would
        // strand in "connecting" with NO stream client - nothing ever moves
        // it again, and recovery passes (the wake retry, the tile's retry
        // affordance) all key off a terminal status. Restore the pre-attempt
        // terminal state so the next pulse or click can try again, then
        // rethrow for the caller to report.
        set({
          connectionStatus: "closed",
          fatalClose: prior.fatalClose,
          poolCopyRefusal: prior.poolCopyRefusal,
          poolStreamHandshake: prior.poolStreamHandshake,
          snapshotLoaded: prior.snapshotLoaded,
          // The restored rows must still use their original display capabilities.
          queuePauseReasonProtocolSupported:
            prior.queuePauseReasonProtocolSupported,
          managedCommandsOpenOnly: prior.managedCommandsOpenOnly,
          historyFactProtocolSupported: prior.historyFactProtocolSupported,
          poolChatIdentityMismatch: prior.poolChatIdentityMismatch,
          // No attempt began, so no later wait did either.
          preSnapshotReloadStartedAt: prior.preSnapshotReloadStartedAt,
        });
        if (!(cause instanceof PoolChatHandshakeChanged)) throw cause;
        return false;
      }
      return true;
    };

    try {
      streamClient = createStreamClient(
        options.poolRead?.requiredHandshake,
        undefined,
        options.backgroundRecovery === true,
      );
    } catch (cause) {
      // The flush-coordinator lease is registered above, before the first
      // stream is built. If the factory throws (e.g. a transport that fails to
      // construct), `dispose()` is never reachable, so release the lease here -
      // otherwise the coordinator keeps invoking this store's flush/hasPending
      // callbacks for the lifetime of the process.
      lease.unregister();
      // The budget holder is attached before the factory runs, and the same
      // reasoning applies to it: no handle is returned, so `dispose()` - which
      // holds this exact pair - is unreachable for this id.
      //
      // Not hygiene. The leaked `evict` closure calls `get()`, which zustand
      // has not assigned yet, so measuring residency off `state.messages`
      // throws a TypeError - and `reconcile` has no catch, so it escapes into
      // whichever LIVE chat's frame path happened to cross the soft limit.
      // `touchedAt` is 0 for a holder that never settled, so it sorts first in
      // LRU order and is the one asked first, every time.
      //
      // Rolled back here rather than by moving the attach after the factory:
      // that ordering would depend on no factory callback settling
      // synchronously, which nothing enforces.
      memory.chatWindows.detach(holderId);
      memory.accountant.release(BUDGET_PLANE_IDS.chatWindows, holderId);
      throw cause;
    }

    // A failed initial stream build never returns a store or runs dispose.
    // Subscribe to renderer-wide stores only once that build has succeeded.
    const unsubscribeSweptObserver = useWorktreeIntentStagingStore.subscribe(
      observeSweptForLiveConsumers,
    );
    const stopResumedHandBackReview = useComposerDraftProjection.subscribe(
      reviewPendingResumedHandBacks,
    );
    const stopDisplacedRecovery = desktopLandingSends()
      ? useLandingSendStamps.subscribe(({ view }, previous) => {
          if (
            view?.displacedDraftRevision ===
            previous.view?.displacedDraftRevision
          )
            return;
          queueMicrotask(() => {
            if (!disposed && get().snapshotLoaded) {
              restoreDisplacedChatDrafts();
              restorePendingDraftTakes();
              reviewResumedDraftTakes();
            }
          });
        })
      : null;

    return {
      epicId: options.epicId,
      chatId: options.chatId,
      connectionStatus: "connecting",
      fatalClose: null,
      poolCopyRefusal: null,
      poolStreamHandshake: options.poolRead?.requiredHandshake ?? null,
      snapshotLoaded: false,
      poolSnapshotSubscriptionId: null,
      poolChatIdentityMismatch: false,
      preSnapshotRetries: null,
      preSnapshotReloadStartedAt: null,
      transcriptBaselineEpoch: NO_TRANSCRIPT_BASELINE,
      // The live counter, not a literal `0`, because this field IS that
      // counter's mirror and the two must not be able to disagree. They are
      // equal here today - the one construction-time bump path is deferred at
      // the status callback - so this is the statement of the invariant rather
      // than the repair of a live drift: a bump that ever lands before the
      // store exists writes no mirror, and a literal seed would then publish an
      // epoch one BEHIND the stamps `sendAction` is already writing, which
      // reads as pending actions belonging to a future connection.
      connectionEpoch,
      transcriptHydrationSequence: 0,
      transcriptRowContext: {},
      chat: null,
      access: null,
      messages: [],
      events: [],
      queue: EMPTY_QUEUE,
      messageDelivery: null,
      unacknowledgedDeliveryRestore:
        inheritedDeliveryRestoreAck === null
          ? null
          : { ...inheritedDeliveryRestoreAck, clientActionId: null },
      runStatus: "idle",
      activeTurn: null,
      turnLifecycleRevision: 0,
      steerProtocolSupported: false,
      draftBlobBridgeSupported: false,
      queuedSteerRestartConfirmationSupported: () =>
        !disposed &&
        get().connectionStatus === "open" &&
        streamClient?.queuedSteerRestartConfirmationSupported?.() === true,
      steerWithOtherSettingsEndsTurn: () =>
        !disposed &&
        get().connectionStatus === "open" &&
        streamClient?.steerWithOtherSettingsEndsTurn?.() === true,
      interviewDeliveryRetryProtocolSupported: false,
      // `null`, not `false` - no session has answered yet, so the catalog line
      // decides alone rather than the mode being vetoed before a handshake.
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      deferredTriggerProtocolSupported: false,
      requestsProtocolSupported: false,
      queuedWorktreeIntentProtocolSupported: null,
      queuePauseReasonProtocolSupported: null,
      managedCommandsOpenOnly: null,
      historyFactProtocolSupported: null,
      turnInProgress: undefined,
      sendWouldQueue: undefined,
      sendHostFrameRevision: 0,
      lastSendSnapshotRevision: 0,
      pendingTurn: null,
      turnObservedAt: undefined,
      queueTurnContinuity: false,
      pendingTurnEvidence: null,
      heldStop: null,
      unplacedSendIds: new Set<string>(),
      drainingQueueItems: [],
      pendingApprovals: [],
      pendingFileEditApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      settledRequests: new Map(),
      refusedInterruptRequestIds: [],
      accumulatedFileChanges: [],
      transcriptWindow: emptyTranscriptWindow(),
      transcriptDerived: null,
      accumulatedFileChangeCount: 0,
      coldRewrittenMessageIds: EMPTY_COLD_REWRITTEN_IDS,
      jumpTargetOrdinal: null,
      findReadOrdinal: null,
      heldReadOrdinals: [],
      readerHeldOrdinals: [],
      accumulatedFileChangeSummaries: [],
      accumulatedSummaryGenerationSeated: false,
      accumulatedSummaryAssemblyStarted: false,
      backgroundItems: undefined,
      pendingFallback: undefined,
      pendingReturn: undefined,
      lastFailedAttempt: undefined,
      lastFallbackOutcome: undefined,
      opencodeLineHeld: undefined,
      retirementHold: null,
      thinkingTokens: null,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      personWrite: null,
      chatRole: PENDING_CHAT_ROLE_FACT,
      accessVerdict: PENDING_CHAT_ACCESS_VERDICT,
      publication: null,
      accessVerdictEpoch: null,
      subscriberMayAct: null,
      history: null,
      retryingHistoryFromRevision: null,
      codexGoal: null,
      fallbackChoiceLease: null,
      confirmedManualFallbackAction: null,
      unattendedFallbackOutcome: null,
      pendingBackgroundStops: {},
      pendingBackgroundStopAll: null,
      pendingBackgroundSessionStop: null,
      restore: null,
      settledRestoreCompletions: [],
      pendingActions: {},
      acceptedActions: {},
      pendingUserMessages: [],
      errorNotices: [],
      evictedSendRefusal: null,
      deliveredNoticeActionIds: new Set<string>(),
      deliveredLastCopyActionIds: new Set<string>(),
      lastCopyPrompts: {},
      openedSubagentCardBlockIds: new Set<string>(),
      pendingCancelRestorations: {},
      failedSendRestoration: null,
      queueEditRecords: {},
      steerRestartRefusals: [],
      unconfirmedSendActionIds: EMPTY_UNCONFIRMED_SEND_ACTION_IDS,
      hashOnlyRecoveries: {},
      currentComposerSettings: null,
      liveAssistantMessage: null,
      liveTurnUsage: null,
      worktreeBinding: null,
      missingWorktreePaths: [],

      reportVisibleTranscriptRange: (range) => {
        if (disposed) return;
        applyVisibleTranscriptRange(range);
      },

      retryHistoryBackfill: () => {
        if (
          disposed ||
          streamClient === null ||
          get().connectionStatus !== "open"
        ) {
          return;
        }
        const current = get().history;
        if (current === null || current.value.state !== "pending") return;
        set({ retryingHistoryFromRevision: current.revision });
        streamClient.sendAction({
          kind: "retryHistoryBackfill",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
        });
      },

      /**
       * Name (or clear) the ordinal a pending transcript jump is waiting on.
       *
       * Called by the surface holding the jump request when its target is not
       * in the hydrated set. Hydration is otherwise driven by the VIEWPORT, and
       * the jump does not move the viewport until its target arrives - so
       * without this the request waits on a row nothing will fetch.
       */
      requestTranscriptOrdinal: (ordinal: number | null) => {
        if (get().jumpTargetOrdinal === ordinal) return;
        set({ jumpTargetOrdinal: ordinal });
        if (
          ordinal !== null ||
          get().heldReadOrdinals.length > 0 ||
          get().readerHeldOrdinals.length > 0 ||
          hasPendingPassiveFollowDemand()
        )
          requestPlannedHydration();
      },

      /**
       * Name (or clear) the ordinal a chat find index read is waiting on.
       *
       * The same shape as `requestTranscriptOrdinal`, for the same reason: the
       * row is outside the viewport, and hydration is otherwise driven by the
       * viewport. Unlike a jump, a find read never moves the viewport at all,
       * so this is the ONLY thing that will ever fetch the row.
       */
      requestFindReadOrdinal: (ordinal: number | null) => {
        if (get().findReadOrdinal === ordinal) return;
        set({ findReadOrdinal: ordinal });
        if (
          ordinal !== null ||
          get().heldReadOrdinals.length > 0 ||
          get().readerHeldOrdinals.length > 0 ||
          hasPendingPassiveFollowDemand()
        )
          requestPlannedHydration();
      },

      requestPassiveFollowBodyProof: (fromOrdinal, readerId) => {
        if (disposed) return;
        const demand = passiveFollowDemands.get(readerId);
        if (demand === undefined) {
          passiveFollowDemands.set(readerId, {
            proofId: Symbol(),
            reads: new Map(),
            pending: { kind: "proof", fromOrdinal },
          });
        } else {
          demand.pending = { kind: "proof", fromOrdinal };
        }
        requestPlannedHydration();
      },
      completePassiveFollowBodyProof: (readerId) => {
        const demand = passiveFollowDemands.get(readerId);
        if (demand === undefined) return;
        for (const { request } of demand.reads.values())
          clearPassiveRetry(request.requestId);
        passiveFollowDemands.delete(readerId);
      },

      /**
       * Holds the row at `ordinal` hydrated until the returned release: for
       * a surface outside the transcript that shows the row, such as a bot
       * thread's post in its panel. Like a find read, it never moves the
       * viewport, so this is what fetches the row; held, not one-shot, so the
       * row stays while the surface shows it.
       */
      holdTranscriptOrdinal: (ordinal: number) => {
        set({ heldReadOrdinals: [...get().heldReadOrdinals, ordinal] });
        requestPlannedHydration();
        let released = false;
        return () => {
          if (released || disposed) return;
          released = true;
          const held = get().heldReadOrdinals;
          const at = held.indexOf(ordinal);
          if (at === -1) return;
          set({
            heldReadOrdinals: [...held.slice(0, at), ...held.slice(at + 1)],
          });
          if (
            get().heldReadOrdinals.length > 0 ||
            get().readerHeldOrdinals.length > 0 ||
            hasPendingPassiveFollowDemand()
          )
            requestPlannedHydration();
        };
      },
      /**
       * Holds the scrolling reader's anchor row at `ordinal` against eviction
       * while coalescing moving reader demand behind settled viewport reads.
       */
      holdReaderTranscriptOrdinal: (ordinal: number) => {
        set({ readerHeldOrdinals: [...get().readerHeldOrdinals, ordinal] });
        if (windowedLine && !disposed) {
          syncViewportSettle();
          if (
            viewportSettleTimer === null &&
            !armViewportSettle(performance.now())
          )
            requestPlannedHydration();
        }
        let released = false;
        return () => {
          if (released || disposed) return;
          released = true;
          const held = get().readerHeldOrdinals;
          const at = held.indexOf(ordinal);
          if (at === -1) return;
          set({
            readerHeldOrdinals: [...held.slice(0, at), ...held.slice(at + 1)],
          });
          if (
            get().heldReadOrdinals.length > 0 ||
            get().readerHeldOrdinals.length > 0 ||
            hasPendingPassiveFollowDemand()
          )
            requestPlannedHydration();
        };
      },
      wake: () => {
        if (disposed) return;
        // No state written, deliberately. The status stays whatever the
        // transport reports; if the re-dial succeeds the stream reports `open`
        // through its normal callback, and if it fails the backoff re-arms.
        // Writing an optimistic "connecting" here would claim progress this
        // has no way to observe.
        options.wakeTransport?.();
      },
      retryFromUser: () => {
        if (disposed) return;
        // A not-ready remote session to the serving computer redials now; a
        // ready one is left alone, so a blip stays the plain re-subscribe.
        options.redialTransportHost?.();
        // The escalation, in this order and no other: drop the socket FIRST,
        // then re-subscribe. `wake` writes no store state and drops the
        // session synchronously, so the fresh `chat.subscribe` below is
        // adopted by the same session while it is reconnecting and released at
        // its open-ack - a re-subscribe sent before the drop would be enqueued
        // onto the very channel the drop is about to discard.
        //
        // The gate is the TRANSPORT's verdict, not a timestamp of our own:
        // `isSilentFor` includes the session's readiness, so a Retry pressed
        // while the relay reports the host merely DETACHED stays a plain
        // re-subscribe. Forcing there would put a fresh handshake in front of a
        // host that blipped, and its timeout would bank a refusal against it.
        if (options.transportSilentFor?.(SESSION_SILENCE_TIMEOUT_MS) === true) {
          get().wake();
        }
        retryStream(undefined, false, false);
      },
      retry: () =>
        retryStream(undefined, notificationAttempt?.mayNotify === false, false),
      retryKeepingTranscript: () =>
        retryStream(undefined, notificationAttempt?.mayNotify === false, true),
      retryPoolStream: (handshake) => retryStream(handshake, true, false),
      refreshMissingWorktreePaths: (update) => {
        if (disposed) return;
        // Skip the write (and the re-render) when the on-focus recompute matches
        // what the stream already gave us - the common steady-state case.
        const current = get().missingWorktreePaths;
        const next = [
          ...(typeof update === "function" ? update(current) : update),
        ];
        if (
          current.length === next.length &&
          current.every((value, index) => value === next[index])
        ) {
          return;
        }
        set({ missingWorktreePaths: next });
      },
      sendMessage: (input) => {
        const clientActionId = uuidv4();
        const messageId = uuidv4();
        // A worktree staged mid-chat ("Create new worktree") rides on this send;
        // the host creates it at turn-start before gating on setup. Mirrors
        // the landing page bundling its intent with `epic.create`. A send that
        // is not the composer's (`restore: null`) leaves the slot alone
        // (`sendWorktreeStaging`).
        const staging = sendWorktreeStaging(input.restore, {
          surface: "owner",
          hostId: options.hostId,
          epicId: options.epicId,
          ownerKind: "chat",
          ownerId: options.chatId,
        });
        if (staging.suspended) return null;
        const worktreeIntent = staging.intent;
        const browserAnnotations = input.attachments.filter(
          (attachment): attachment is BrowserAnnotationRecord =>
            attachment.kind === "browser-annotation",
        );
        const frame: ChatOwnerActionFrame = {
          kind: "send",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          messageId,
          content: input.content,
          sender: input.sender,
          settings: input.settings,
          accountContext: useAccountContextStore.getState().accountContext,
          sentFromHostId: sentFromHostIdSnapshot(),
          deliveryPolicy: input.deliveryPolicy,
          worktreeIntent,
          browserAnnotations,
        };
        // Consume before dispatch so the pending action captures precisely the
        // revision it may later restore. A synchronous action rejection cannot
        // race ahead of this transition.
        const putBackStaging = staging.consume(clientActionId);
        const placementState = get();
        const snapshotCurrent =
          placementState.transcriptBaselineEpoch ===
          placementState.connectionEpoch;
        const placement = snapshotCurrent
          ? sendPlacement(placementState)
          : "transcript";
        const sentAt = Date.now();
        const rendersAsPendingUserMessage = placement === "transcript";
        if (!snapshotCurrent) {
          set({
            unplacedSendIds: new Set([
              ...(placementState.unplacedSendIds ?? []),
              messageId,
            ]),
          });
        }
        const sentClientActionId = sendAction({
          set,
          get,
          frame,
          pending: {
            clientActionId,
            action: "send",
            queueItemId: null,
            checkpointId: null,
            revertArtifacts: null,
            interviewBlockId: null,
            interviewDeliveryRetry: null,
            messageId,
            restore: input.restore,
            sender: input.sender,
            settings: input.settings,
            accountContext: frame.accountContext,
            sentFromHostId: frame.sentFromHostId,
            sentContentHashes: null,
            restoreWorktreeIntent: worktreeIntent,
            displayWorktreeIntent: worktreeIntent,
            messageConfirmedByHost: false,
            deliveryPolicy: frame.deliveryPolicy,
            hashOnlyRetry: false,
            // The document that actually went on the wire, which is NOT
            // `restore.content`: the composer appends annotation crop atoms
            // and converts slash commands AFTER capturing the restore
            // document. A retry rebuilt from the restore document delivered
            // the prompt with the annotation screenshot silently missing.
            wireContent: frame.content,
            createdAt: sentAt,
          },
          // Echo the user message optimistically so it paints INSTANTLY on send -
          // including a worktree-creating send. The host announces the setup
          // card before the slow `git worktree add` and persists the message only
          // AFTER it, so without an echo the message would visibly lag the card by
          // the worktree-add latency. The earlier jump (card flipping from below
          // to above the message) is gone because the setup card now anchors to
          // this message by id (`triggeringMessageId`), not by timestamp - see
          // rendered-messages.ts. The persisted message later replaces this echo
          // by shared `messageId` (the `dedupedPending` guard), and the card stays
          // pinned immediately above it throughout.
          pendingUserMessage: rendersAsPendingUserMessage
            ? {
                clientActionId,
                messageId,
                content: input.content,
                attachments: input.attachments,
                sender: input.sender,
                settings: input.settings,
                timestamp: sentAt,
                restore: input.restore,
                accountContext: frame.accountContext,
                deliveryPolicy: frame.deliveryPolicy,
                restoreWorktreeIntent: worktreeIntent,
                hostAcknowledged: false,
              }
            : null,
        });
        if (sentClientActionId === null) {
          // This send never reached the wire, so the slot goes back.
          putBackStaging();
          return null;
        }
        const optimisticQueuedItem = optimisticQueuedItemForSend({
          placement,
          clientActionId,
          messageId,
          content: input.content,
          sender: input.sender,
          settings: input.settings,
          browserAnnotations,
          deliveryPolicy: frame.deliveryPolicy,
          accountContext: frame.accountContext,
          sentFromHostId: frame.sentFromHostId,
          sentAt,
        });
        if (optimisticQueuedItem !== null) {
          set((state) => ({
            queue: appendOptimisticQueuedItem(
              state.queue,
              optimisticQueuedItem,
            ),
          }));
          commitWholeSetSliceBudget();
          sendTimings.mark(messageId, "optimistic_queue_published");
        } else if (!rendersAsPendingUserMessage) {
          sendTimings.mark(messageId, "optimistic_not_published");
        }
        // Consume the staged worktree once it's on the wire so a later send
        // doesn't re-create it (the frame carries it across transport retries).
        // Remember it per-epic so reopening this epic restores the same picks.
        if (worktreeIntent !== null) {
          useWorktreeIntentMemoryStore
            .getState()
            .setEpicIntent(
              options.epicId,
              options.hostId,
              worktreeIntent,
              Date.now(),
            );
          get().refreshMissingWorktreePaths([]);
        }
        return { clientActionId: sentClientActionId, messageId };
      },

      setCurrentComposerSettings: (settings) => {
        set((state) => {
          if (
            state.currentComposerSettings !== null &&
            chatRunSettingsEqual(state.currentComposerSettings, settings)
          ) {
            return state;
          }
          return { currentComposerSettings: settings };
        });
      },
      returnSeededUserMessage: (input) => {
        const recovery: HashOnlyRecoveryState = {
          sentAt: Date.now(),
          lifetime: captureAccountWriteLifetime(),
          clientActionId: input.clientActionId,
          messageId: input.messageId,
          wireContent: input.content,
          restore: {
            content: input.content,
            browserAnnotations: input.browserAnnotations,
            ...(input.draftDeliveries === undefined
              ? {}
              : { draftDeliveries: input.draftDeliveries }),
          },
          sender: input.sender,
          settings: input.settings,
          deliveryPolicy: "auto",
          // The chat already runs in the folders it was created with.
          worktreeIntent: null,
          accountContext:
            input.accountContext ??
            useAccountContextStore.getState().accountContext,
          sentFromHostId: sentFromHostIdSnapshot(),
          pendingUserMessage: null,
          hadOptimisticQueueRow: false,
          reason: input.reason,
        };
        set((state) => ({
          hashOnlyRecoveries: {
            ...state.hashOnlyRecoveries,
            [input.clientActionId]: recovery,
          },
        }));
        abandonHashOnlyRecovery(recovery, input.reason, false);
      },
      sendSeededUserMessage: (input) => {
        // Sends the first message using the handoff's PRE-MINTED ids (shared
        // with the optimistic seed and the host's turn-overlap idempotency
        // gate), so the seed reconciles cleanly and the host never double-runs
        // the turn. Used by the driver's fallback `send` path.
        const restore: ChatSendRestore = {
          content: input.content,
          browserAnnotations: input.browserAnnotations ?? [],
          ...(input.draftDeliveries === undefined
            ? {}
            : { draftDeliveries: input.draftDeliveries }),
        };
        const seededStagingKey: WorktreeStagingKey = {
          surface: "owner",
          hostId: options.hostId,
          epicId: options.epicId,
          ownerKind: "chat",
          ownerId: options.chatId,
        };
        // CLAIM THE SLOT, but only when this send carries an intent AND the
        // slot is not holding a competing one.
        //
        // Why claim at all: `restoreWorktreeIntent` on the pending action below
        // is inert on its own. The rejection path hands a pick back only to the
        // dispatch that OWNS the slot's consumption mark
        // (`stagedWorktreeIntentAwaitsDispatchFrom`), and without a consume
        // there is no mark, so a `WORKTREE_CREATE_FAILED` rejection would
        // restore the prompt UNBOUND - the silent-local-run the restore exists
        // to prevent. The mark is what makes the hand-back this send's to make.
        //
        // Why not unconditionally, the way `sendMessage` does it: THIS send's
        // intent comes from the HANDOFF, not from the slot. `sendMessage` is
        // the slot's own dispatch and consuming is how it takes its pick; here
        // the slot is someone else's, and the handoff can sit for a long time -
        // waiting on image recovery or on the connection - with the chat's
        // workspace selector live the whole while (`chat-tile.tsx`,
        // `disabled={false}`). So two things are gated:
        //
        //  - a null intent claims nothing: the intent-free resend, the
        //    overwhelmingly common one, has nothing to hand back and leaves the
        //    slot exactly as it found it.
        //  - a slot holding a DIFFERENT pick claims nothing either. That pick
        //    is a newer choice the user made during the wait, and consuming it
        //    would both discard it on success and - through the mark - let this
        //    send's older intent be restored over it on a rejection. This send
        //    still goes out with its OWN intent on the frame (the handoff's is
        //    what this message was written against); the newer pick simply
        //    stays staged and applies to the user's next send, which is what
        //    staging it meant. The cost is that a rejection then hands this
        //    prompt back unbound - correctly, because the slot the composer
        //    would show it against is already showing the user's own newer
        //    choice, and overwriting that is the worse failure.
        //  - a slot ALREADY CONSUMED by another dispatch claims nothing either,
        //    and this is not the same condition as the one above. An empty slot
        //    is not the same thing as an unowned one: if the user picked Y and
        //    SENT it while this handoff was still waiting, Y's own dispatch took
        //    the pick and left its consumption mark behind, so the slot reads
        //    empty with nothing visible to protect. Consuming there writes OUR
        //    `clientActionId` over Y's mark, and `consumeForDispatch` keeps one
        //    mark per slot - so if Y is then rejected while this send is still
        //    pending, `rejectionOwnsSlot` is false for Y and Y cannot hand its
        //    own worktree back. Y's rejection is the case that most needs the
        //    slot, and stealing the mark is what silently denies it.
        const seededSlotHoldsNewerPick =
          input.worktreeIntent !== null &&
          stagedWorktreeIntentDiffersFrom(
            seededStagingKey,
            input.worktreeIntent,
          );
        // "Awaits an outcome" IS "empty because a dispatch took it" - the store
        // separates that from an empty-because-cleared slot precisely so this
        // question is answerable. Narrowed to OTHER dispatches so a re-entry
        // that already owns the mark is not refused by its own claim.
        const seededSlotAwaitsOtherDispatch =
          stagedWorktreeIntentAwaitsDispatchOutcome(seededStagingKey) &&
          !stagedWorktreeIntentAwaitsDispatchFrom(
            seededStagingKey,
            input.clientActionId,
          );
        const seededClaimsSlot =
          input.worktreeIntent !== null &&
          !seededSlotHoldsNewerPick &&
          !seededSlotAwaitsOtherDispatch;
        const seededDisplacement = seededClaimsSlot
          ? stagedDispatchDisplacement(seededStagingKey)
          : null;
        const seededSlotPick = seededClaimsSlot
          ? readStagedWorktreeIntent(seededStagingKey)
          : null;
        if (seededClaimsSlot) {
          useWorktreeIntentStagingStore
            .getState()
            .consumeForDispatch(seededStagingKey, input.clientActionId);
        }
        const frame: ChatOwnerActionFrame = {
          kind: "send",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId: input.clientActionId,
          messageId: input.messageId,
          content: input.content,
          sender: input.sender,
          settings: input.settings,
          accountContext:
            input.accountContext ??
            useAccountContextStore.getState().accountContext,
          sentFromHostId: sentFromHostIdSnapshot(),
          deliveryPolicy: input.deliveryPolicy ?? "auto",
          // The handoff's intent rides the frame as well as `epic.create`. On
          // the deferred path this resend is a duplicate of the seeded message
          // and the frame is never read; on every SYNCHRONOUS path it can win
          // the race with the host's own initial turn, and `handleSend` then
          // materializes this intent against the worktree the pre-commit
          // `resolveIntent` already created - adopted, so one worktree and one
          // turn. Sending `null` there would run the turn in the source
          // checkout if the resend won.
          worktreeIntent: input.worktreeIntent,
          browserAnnotations: [...restore.browserAnnotations],
        };
        const sentClientActionId = sendAction({
          set,
          get,
          frame,
          pending: {
            clientActionId: input.clientActionId,
            action: "send",
            queueItemId: null,
            checkpointId: null,
            revertArtifacts: null,
            interviewBlockId: null,
            interviewDeliveryRetry: null,
            messageId: input.messageId,
            restore,
            sender: input.sender,
            settings: input.settings,
            // Both copies, so a `WORKTREE_CREATE_FAILED` rejection of this
            // resend on a synchronous host restores the composer WITH the
            // intent rather than without it - a prompt handed back without its
            // worktree is the silent-local-run these fields exist to prevent.
            //
            // Carried even when this send did NOT claim the slot, and that is
            // safe rather than sloppy: the hand-back is gated on the mark this
            // send then never wrote, so `restoreStagedWorktreeIntent` refuses
            // and the user's newer pick stands. What the field still buys there
            // is the SWEEP account - `worktreeSweepFor` reads it to say "your
            // worktree is gone", which is true of this send's intent however
            // the slot ended up.
            sentContentHashes: null,
            restoreWorktreeIntent: input.worktreeIntent,
            displayWorktreeIntent: input.worktreeIntent,
            messageConfirmedByHost: false,
            // The DISPATCHED context, not a default. A Team-billed first
            // message that strands would otherwise report that it was going
            // to bill personal - a drift statement lying about the very thing
            // it exists to warn about.
            accountContext: frame.accountContext,
            sentFromHostId: frame.sentFromHostId,
            deliveryPolicy: frame.deliveryPolicy,
            hashOnlyRetry: false,
            wireContent: null,
            createdAt: Date.now(),
          },
          pendingUserMessage: {
            clientActionId: input.clientActionId,
            messageId: input.messageId,
            content: input.content,
            attachments: buildAttachmentsFromJSONContent(input.content),
            sender: input.sender,
            settings: input.settings,
            accountContext: frame.accountContext,
            deliveryPolicy: frame.deliveryPolicy,
            timestamp: Date.now(),
            restore,
            // DELIBERATELY null while the pending ACTION above carries it. This
            // copy outlives the ack (it is what the accepted record restores
            // from on a dropped connection), and by then the intent has either
            // been materialized by the host or is riding the seeded queue item
            // - so handing it back to the staging slot would stage a SECOND
            // worktree create for the user's next send. The pending action's
            // copy dies with the ack, which is exactly the rejection window the
            // restore is for.
            restoreWorktreeIntent: null,
            hostAcknowledged: false,
          },
        });
        if (sentClientActionId === null) {
          // Never reached the wire, so the slot goes back exactly as it was
          // found - the pick AND everything the consume displaced. Unconditional
          // rollback for a conditional consume: `seededDisplacement` is `null`
          // only where no consume ran.
          if (seededDisplacement !== null) {
            useWorktreeIntentStagingStore
              .getState()
              .rollBackDispatch(seededStagingKey, {
                intent: seededSlotPick,
                displaced: seededDisplacement,
              });
          }
          return null;
        }
        return {
          clientActionId: sentClientActionId,
          messageId: input.messageId,
        };
      },
      deleteMessageSuffix: (fromMessageId) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "deleteMessageSuffix",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          fromMessageId,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "deleteMessageSuffix"),
          pendingUserMessage: null,
        });
      },
      editUserMessage: (input) => {
        const clientActionId = uuidv4();
        const messageId = uuidv4();
        const stagedKey: WorktreeStagingKey = {
          surface: "owner",
          hostId: options.hostId,
          epicId: options.epicId,
          ownerKind: "chat",
          ownerId: options.chatId,
        };
        if (stagedWorktreeIntentIsSuspended(stagedKey)) return null;
        const worktreeIntent = readStagedWorktreeIntent(stagedKey);
        const frame: ChatOwnerActionFrame = {
          kind: "editUserMessage",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          targetMessageId: input.targetMessageId,
          messageId,
          content: input.content,
          sender: input.sender,
          settings: input.settings,
          accountContext: useAccountContextStore.getState().accountContext,
          sentFromHostId: sentFromHostIdSnapshot(),
          worktreeIntent,
          revertFileChanges: input.revertFileChanges,
          revertArtifacts: input.revertArtifacts,
        };
        // Consume before dispatch, exactly like `sendMessage`: the pending
        // action captures the staging revision it may later restore, so a
        // rejected edit (e.g. the staged worktree failed to materialize) puts
        // the selection back unless the user re-picked meanwhile. Without
        // this, the folder chip silently reverts to the prior binding and the
        // next resend runs there - the silent-local-run the reject exists to
        // prevent.
        const stagingStore = useWorktreeIntentStagingStore.getState();
        // Unconditional: a dispatch is this slot's current state whether or
        // not it took a pick. Skipping the intent-free case left an earlier
        // action's mark standing, so that action could hand back a choice this
        // send had already superseded. Captured first so an edit REFUSED below
        // can put back what this consume displaces - see `rollBackDispatch`.
        const displaced = stagedDispatchDisplacement(stagedKey);
        stagingStore.consumeForDispatch(stagedKey, clientActionId);
        const sentClientActionId = sendAction({
          set,
          get,
          frame,
          pending: {
            clientActionId,
            action: "editUserMessage",
            queueItemId: null,
            checkpointId: null,
            revertArtifacts: null,
            interviewBlockId: null,
            interviewDeliveryRetry: null,
            messageId,
            restore: null,
            sender: null,
            settings: null,
            // The hashes this edit put on the wire BARE. Kept here rather than
            // read off `restore` (null for an edit) so a refused edit still
            // retracts its acks - and, since `hashOnlyRetryForRejection` now
            // classifies edits too, so the refusal marks exactly the digests
            // this edit asked the host to resolve from its own store.
            //
            // The narrow reading deliberately: `blobHashesFromContent` would
            // also name digests this edit inlined, and an `unsupported-format`
            // refusal would then mark bytes undecodable that the host never had
            // to decode from a hash. The retraction below is unharmed either
            // way (over-forgetting costs one re-upload); the marking is not.
            sentContentHashes: hashOnlyImageHashes(input.content),
            restoreWorktreeIntent: worktreeIntent,
            displayWorktreeIntent: worktreeIntent,
            messageConfirmedByHost: false,
            accountContext: null,
            sentFromHostId: frame.sentFromHostId,
            deliveryPolicy: null,
            hashOnlyRetry: false,
            wireContent: null,
            createdAt: Date.now(),
          },
          pendingUserMessage: null,
        });
        if (sentClientActionId === null) {
          // Same rule as `sendMessage`: a refused dispatch restores everything
          // it displaced, not just the pick.
          stagingStore.rollBackDispatch(stagedKey, {
            intent: worktreeIntent,
            displaced,
          });
          return null;
        }
        if (worktreeIntent !== null) {
          useWorktreeIntentMemoryStore
            .getState()
            .setEpicIntent(
              options.epicId,
              options.hostId,
              worktreeIntent,
              Date.now(),
            );
          get().refreshMissingWorktreePaths([]);
        }
        return { clientActionId: sentClientActionId, messageId };
      },
      revertFileChanges: (fromMessageId, filePaths, revertArtifacts) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "revertFileChanges",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          fromMessageId,
          filePaths: filePaths === null ? null : [...filePaths],
          revertArtifacts,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "revertFileChanges"),
          pendingUserMessage: null,
        });
      },
      stopTurn: () => {
        const clientActionId = uuidv4();
        const state = get();
        const pending = state.pendingTurn;
        if (
          state.sendWouldQueue !== undefined &&
          pending !== null &&
          pending !== undefined &&
          state.activeTurn?.userMessageId !== pending.messageId
        ) {
          set({ heldStop: { messageId: pending.messageId, clientActionId } });
          return clientActionId;
        }
        return sendTurnStopFrame({
          source: "stopButton",
          set,
          get,
          clientActionId,
          turnId: state.activeTurn?.turnId ?? null,
        });
      },
      fallbackHoldForChoice: (traversalId) => {
        const state = get();
        // The DTO is the capability gate. `pendingFallback` exists only on a
        // live `chat.subscribe@1.10` frame, so a host that has no handler for
        // this action is also a host that never gave us a traversal to hold -
        // no separate version check, and none that could drift from this one.
        const pending = state.pendingFallback;
        if (pending === undefined) return null;
        if (pending.traversalId !== traversalId) return null;
        // Only a live window can be frozen. `switching` has committed and
        // `waiting` never had a countdown; both open their menu with no hold at
        // all, so asking for one here would be asking the host to freeze
        // something that is not running.
        //
        // `choosing` IS admitted, and that is the reacquisition half of the
        // blocker. The window is frozen with no deadline and no host-side
        // timer, so a client that cannot re-ask has no way back at all - and
        // the host is willing: it re-delivers the existing token to the SAME
        // subscriber rather than minting a second lease. Refusing here meant a
        // reopened menu sat on "Pausing the countdown…" for the life of the
        // chat.
        if (pending.state !== "hold" && pending.state !== "choosing") {
          return null;
        }
        const lease = state.fallbackChoiceLease;
        if (lease !== null && lease.traversalId === traversalId) {
          // Reopened while a close's release was still owed. The token this
          // request would wait for is the one already in flight, so the honest
          // answer is to WITHDRAW the obligation rather than send a second
          // frame: a new `clientActionId` would overwrite the correlation the
          // pending release is keyed by, and the first token would then be the
          // orphan instead.
          if (lease.releaseRequested && lease.status === "pending") {
            set(() => ({
              fallbackChoiceLease: { ...lease, releaseRequested: false },
            }));
            return lease.clientActionId;
          }
          // A hold already in flight or already granted for this traversal: a
          // second frame would mint a second lease and orphan the first. A
          // `refused` one falls through - there is nothing to orphan.
          if (lease.status !== "refused") return null;
        }
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "fallback.holdForChoice",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          traversalId,
        };
        const sent = sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "fallback.holdForChoice"),
          pendingUserMessage: null,
        });
        if (sent === null) return null;
        set(() => ({
          fallbackChoiceLease: {
            traversalId,
            clientActionId: sent,
            token: null,
            status: "pending",
            releaseRequested: false,
            connectionEpoch,
          },
        }));
        return sent;
      },
      fallbackReleaseChoice: () => {
        const lease = get().fallbackChoiceLease;
        if (lease === null) return null;
        // A `pending` hold has no token to hand back YET - which is not the
        // same as having nothing to hand back. Dropping the slot here is what
        // stranded the window: the ack that followed found no lease to mint
        // into, so the token the host had already committed to was discarded
        // and the freeze became permanent. The slot stays, carrying the
        // obligation, and `dispatchPendingChoiceRelease` discharges it.
        if (lease.status === "pending") {
          if (lease.releaseRequested) return null;
          set(() => ({
            fallbackChoiceLease: { ...lease, releaseRequested: true },
          }));
          return null;
        }
        // `held` (hand the token back) and `refused` (nothing was ever minted)
        // both empty the slot: the menu is closing either way and a stale slot
        // would block the next open.
        set(() => ({ fallbackChoiceLease: null }));
        if (lease.status !== "held" || lease.token === null) return null;
        return sendFallbackChoiceRelease({
          set,
          get,
          traversalId: lease.traversalId,
          token: lease.token,
        });
      },
      publishConfirmedManualFallbackAction: (input) => {
        if (disposed) return;
        set((state) => ({
          confirmedManualFallbackAction: {
            ...input,
            // Off the PREVIOUS record rather than a separate counter, so the
            // number is a property of the sequence itself and cannot drift out
            // of step with what is stored.
            sequence: (state.confirmedManualFallbackAction?.sequence ?? 0) + 1,
          },
        }));
      },
      publishUnattendedFallbackOutcome: (input) => {
        if (disposed) return;
        set((state) => ({
          unattendedFallbackOutcome: {
            ...input,
            sequence: (state.unattendedFallbackOutcome?.sequence ?? 0) + 1,
          },
        }));
      },
      stopBackgroundItem: (taskId) => {
        const state = get();
        const items = state.backgroundItems;
        // Unsupported by this provider (sentinel), a stop-all already in
        // flight, this task already stopping, or the task no longer in the
        // host's running-only list: no-op, so no duplicate stop frame is sent.
        if (items === undefined) return null;
        if (state.pendingBackgroundStopAll !== null) return null;
        if (Object.hasOwn(state.pendingBackgroundStops, taskId)) return null;
        if (!items.some((item) => item.taskId === taskId)) return null;
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "stopBackgroundItem",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          taskId,
        };
        const sent = sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "stopBackgroundItem"),
          pendingUserMessage: null,
        });
        if (sent === null) return null;
        set((current) => ({
          pendingBackgroundStops: {
            ...current.pendingBackgroundStops,
            [taskId]: sent,
          },
        }));
        return sent;
      },
      stopAllBackgroundItems: () => {
        const state = get();
        const items = state.backgroundItems;
        // Unsupported sentinel, a stop-all already in flight, an accepted row
        // stop still pending, or nothing running: ignore so a rapid repeat does
        // not enqueue duplicate stop frames.
        if (items === undefined) return null;
        if (state.pendingBackgroundStopAll !== null) return null;
        if (Object.keys(state.pendingBackgroundStops).length > 0) return null;
        if (items.length === 0) return null;
        const taskIds = new Set(items.map((item) => item.taskId));
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "stopAllBackgroundItems",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
        };
        const sent = sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "stopAllBackgroundItems"),
          pendingUserMessage: null,
        });
        if (sent === null) return null;
        set(() => ({
          pendingBackgroundStopAll: { clientActionId: sent, taskIds },
        }));
        return sent;
      },
      stopBackgroundSession: () => {
        const state = get();
        const items = state.backgroundItems;
        // Only meaningful when the host flagged a command as not individually
        // stoppable - which also proves the host understands this action, so
        // the capability field doubles as the send gate.
        if (items === undefined || items.length === 0) return null;
        if (state.pendingBackgroundSessionStop !== null) return null;
        if (state.pendingBackgroundStopAll !== null) return null;
        if (
          !items.some(
            (item) =>
              item.kind === "command" &&
              item.individualStopUnavailable !== null,
          )
        ) {
          return null;
        }
        const turnActive = state.turnInProgress ?? state.activeTurn !== null;
        if (turnActive) {
          // Phase one: end the turn cleanly first. The host refuses a session
          // stop under a live turn (killing the provider mid-turn reads as a
          // crash), so the session-stop frame waits for the turn-settled
          // frame - see `onTurnStateChanged`.
          // This confirmation names the current HOST turn. A separate local
          // send may still be waiting for admission; its held Stop must not
          // intercept this session-scoped action.
          const stopSent = sendTurnStopFrame({
            source: "backgroundSession",
            set,
            get,
            clientActionId: uuidv4(),
            turnId: state.activeTurn?.turnId ?? null,
          });
          if (stopSent === null) return null;
          set(() => ({
            pendingBackgroundSessionStop: {
              clientActionId: stopSent,
              awaitingTurnEnd: true,
              turnId: state.activeTurn?.turnId ?? null,
            },
          }));
          return stopSent;
        }
        return sendBackgroundSessionStopFrame({ set, get });
      },
      pauseQueue: () => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "pauseQueue",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "pauseQueue"),
          pendingUserMessage: null,
        });
      },
      resumeQueue: () => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "resumeQueue",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "resumeQueue"),
          pendingUserMessage: null,
        });
      },
      messageDeliveryRestored: (input) => {
        // One acknowledgement per message: a second call while the first is
        // still owed keeps the record it has, in flight or not.
        if (
          get().unacknowledgedDeliveryRestore?.messageId !== input.messageId
        ) {
          set(() => ({
            unacknowledgedDeliveryRestore: {
              messageId: input.messageId,
              expectedRevision: input.expectedRevision,
              clientActionId: null,
            },
          }));
          // Kept beside the persisted draft the prompt just went into, so a
          // reload before the host answers resends this rather than restoring
          // the prompt a second time.
          writePersistedDeliveryRestoreAck(chatDraftScope, {
            messageId: input.messageId,
            expectedRevision: input.expectedRevision,
          });
        }
        return flushUnacknowledgedDeliveryRestore(set, get);
      },
      queueEdit: (queueItemId, content) =>
        sendQueueEditFrame({
          set,
          get,
          clientActionId: uuidv4(),
          queueItemId,
          content,
          worktreeIntent: null,
        }),
      submitQueueEdit: (input) => {
        if (!canSendAction(get)) return null;
        const row = get().queue.items.find(
          (item) => item.queueItemId === input.queueItemId,
        );
        // Nothing to edit: the row has already left this client's queue. The
        // caller keeps the draft in the composer, which is where it is safe.
        if (row === undefined || row.kind !== "prompt") return null;
        const { messageDelivery, worktreeBinding } = get();
        const editWorkspace = queueEditWorkspaceFor(
          input.queueItemId,
          input.editSessionId,
          row.worktreeIntent ?? null,
          {
            owed:
              seededWorktreeIntentForDisplay(messageDelivery, worktreeBinding)
                ?.intent ?? null,
            binding: worktreeBinding,
          },
        );
        if (editWorkspace === null) return null;
        const { key: editStagingKey, picked, worktreeIntent } = editWorkspace;
        // A row with a workspace choice of its own cannot join the running
        // turn, so a save-and-steer that changes the workspace is a save.
        const intent: QueueEditIntent =
          worktreeIntent === null ? input.intent : "save";
        const editActionId = uuidv4();
        const followUpActionId = uuidv4();
        const accountContext = useAccountContextStore.getState().accountContext;
        // The record FIRST. Once the composer clears it is the only copy of
        // the edited text, and an ack must never find an action it does not
        // name yet.
        set((state) => ({
          queueEditRecords: withQueueEditRecord(state.queueEditRecords, {
            queueItemId: input.queueItemId,
            messageId: row.messageId,
            intent,
            restore: stampChatRestore(
              input.restore,
              captureAccountWriteLifetime(),
            ),
            wireContent: input.content,
            changesText: !queueEditContentMatches(
              input.content,
              row.message.content,
            ),
            worktreeIntent,
            settings: input.settings,
            accountContext,
            // A plain save that asks for the settings and account the row
            // already has cannot leave the submission half applied.
            followUpIsNoOp:
              intent === "save" &&
              chatRunSettingsEqual(row.settings, input.settings) &&
              accountContextsEqual(row.accountContext, accountContext),
            requestedChanges: namedSettingsChanges({
              requested: input.settings,
              held: row.settings,
              requestedAccount: accountContext,
              heldAccount: row.accountContext,
            }),
            editActionId,
            followUpActionId,
            edit: "pending",
            followUp: "pending",
            followUpReason: null,
            followUpCode: null,
            contentReturned: false,
            dispatchedAt: Date.now(),
          }),
        }));
        // Taken before dispatch, as `sendMessage` takes the chat's slot, and
        // put back below if the submission does not go out whole.
        const displacedEditStaging = stagedDispatchDisplacement(editStagingKey);
        if (picked !== null) {
          useWorktreeIntentStagingStore
            .getState()
            .consumeForDispatch(editStagingKey, editActionId);
        }
        const editSent = sendQueueEditFrame({
          set,
          get,
          clientActionId: editActionId,
          queueItemId: input.queueItemId,
          content: input.content,
          worktreeIntent,
          draftDeliveries: input.restore.draftDeliveries,
          queueEditProof:
            input.restore.draftDeliveries === undefined
              ? undefined
              : queueEditDraftEvidence(
                  row.messageId,
                  input.content,
                  row.message.content,
                ),
        });
        // Save-and-steer (decision 14): the steer carries the settings and the
        // host picks safe-point vs interrupt-restart. A plain save restamps
        // them. Either way it is a SECOND frame, sent without waiting for the
        // first one's ack, so the two can be answered differently.
        const followUpSent =
          editSent === null
            ? null
            : sendQueueEditFollowUpFrame({
                set,
                get,
                clientActionId: followUpActionId,
                queueItemId: input.queueItemId,
                settings: input.settings,
                intent,
                steerRestartConfirmed: input.steerRestartConfirmed,
                steerInitiatorId: input.steerInitiatorId,
                steerEditSettings: chatRunSettingsEqual(
                  row.settings,
                  input.settings,
                )
                  ? null
                  : input.settings,
              });
        if (editSent === null || followUpSent === null) {
          // The submission did not go out whole, so the composer is not
          // cleared and the draft there is still the copy. Dropping the record
          // is what keeps the text from being handed back a second time. The
          // folders stay with that draft, in the edit's slot.
          set((state) => ({
            queueEditRecords: withoutQueueEditRecord(
              state.queueEditRecords,
              editActionId,
            ),
          }));
          if (picked !== null) {
            useWorktreeIntentStagingStore
              .getState()
              .rollBackDispatch(editStagingKey, {
                intent: picked,
                displaced: displacedEditStaging,
              });
          }
          return null;
        }
        return editActionId;
      },
      checkSendDelivery: () => {
        if (disposed || get().connectionStatus !== "open") return;
        // Never `retry()`: that closes the stream and puts the loading state
        // where the transcript was, which is not what checking on one message
        // should cost. A line with no resnapshot, or a transport that itself
        // reports silence, re-dials instead - `wake` keeps the transcript, the
        // snapshot and every pending action, and the reconnect's own snapshot
        // is what settles the send. On a live windowed stream the resnapshot
        // asks without a connection boundary at all, so a host that is merely
        // slow cannot have its unanswered send read as absent and handed back
        // while it still runs.
        if (
          !windowedLine ||
          options.transportSilentFor?.(SESSION_SILENCE_TIMEOUT_MS) === true
        ) {
          get().wake();
          return;
        }
        requestResnapshotOnceForEpoch(get().transcriptWindow.epoch);
      },
      queueCancel: (queueItemId) =>
        sendQueueCancelFrame({
          set,
          get,
          clientActionId: uuidv4(),
          queueItemId,
        }),
      queueReorder: (queueItemId, beforeQueueItemId) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "queueReorder",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          queueItemId,
          beforeQueueItemId,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "queueReorder"),
            queueItemId,
          },
          pendingUserMessage: null,
        });
      },
      queueSteerNow: (queueItemId, newSettings, restartConfirmed, origin) =>
        sendQueueSteerNowFrame({
          set,
          get,
          clientActionId: uuidv4(),
          queueItemId,
          newSettings,
          restartConfirmed,
          initiatorId: origin.initiatorId,
          editSettings: origin.editSettings,
        }),
      takeSteerRestartRefusal: (clientActionId, replacement) => {
        const refusals = get().steerRestartRefusals;
        const refusal =
          refusals.find((held) => held.clientActionId === clientActionId) ??
          null;
        if (refusal === null) return null;
        set((state) => ({
          steerRestartRefusals: refusals.filter((held) => held !== refusal),
          queueEditRecords: answerQueueEditAwaitingConfirmation(
            state.queueEditRecords,
            clientActionId,
            replacement,
          ),
        }));
        return refusal;
      },
      releaseSteerRestartInitiator: (initiatorId) => {
        if (disposed) return;
        for (const [actionId, steer] of steersAwaitingAck) {
          if (steer.initiatorId === initiatorId) {
            steersAwaitingAck.set(actionId, { ...steer, initiatorId: null });
          }
        }
        const refusals = get().steerRestartRefusals;
        if (!refusals.some((held) => held.initiatorId === initiatorId)) return;
        set({
          steerRestartRefusals: refusals.map((held) =>
            held.initiatorId === initiatorId
              ? { ...held, initiatorId: null }
              : held,
          ),
        });
      },
      claimSteerRestartRefusal: (clientActionId, initiatorId) => {
        if (disposed) return;
        const refusals = get().steerRestartRefusals;
        if (refusals.some((held) => held.initiatorId === initiatorId)) return;
        const refusal = refusals.find(
          (held) => held.clientActionId === clientActionId,
        );
        // Re-read ownership here: another pane can claim between rendering
        // the orphan and running its effect. Only the first claimant asks.
        if (refusal === undefined || refusal.initiatorId !== null) return;
        set({
          steerRestartRefusals: refusals.map((held) =>
            held === refusal ? { ...held, initiatorId } : held,
          ),
        });
      },
      queueAbortSteer: (queueItemId) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "queueAbortSteer",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          queueItemId,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "queueAbortSteer"),
            queueItemId,
          },
          pendingUserMessage: null,
        });
      },
      restampQueuedItemSettings: (settings, excludeQueueItemId) => {
        // Only still-pending items live-mirror. Items mid-steer
        // (steer_requested/steering/injected) locked their settings at steer
        // start; paused items keep their own. The edited item is excluded (it
        // commits on submit), and items already on these settings are skipped.
        // Received A2A responses (agent sender) are system-owned and excluded -
        // the host refuses to restamp them, so they must not live-mirror either.
        // Managed-command items carry no settings stamp at all (they dispatch on
        // the chat's current settings), so there is nothing to restamp.
        const pendingItems = get().queue.items.filter(
          (item: OpenChatQueuedItem) =>
            item.kind === "prompt" &&
            item.sender.type !== "agent" &&
            item.status === "pending" &&
            item.queueItemId !== excludeQueueItemId &&
            !chatRunSettingsEqual(item.settings, settings),
        );
        if (pendingItems.length === 0) return;
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "queueSettingsRestamp",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          settings,
          // Account context is GLOBAL, not per-chat: read the live selection at
          // dispatch as a sibling of the per-chat `settings`.
          accountContext: useAccountContextStore.getState().accountContext,
          excludeQueueItemId,
        };
        sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "queueSettingsRestamp"),
          pendingUserMessage: null,
        });
      },
      queueSettingsUpdate: (queueItemId, settings) =>
        sendQueueSettingsUpdateFrame({
          set,
          get,
          clientActionId: uuidv4(),
          queueItemId,
          settings,
        }),
      updateActivePermissionMode: (permissionMode) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "activePermissionModeUpdate",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          permissionMode,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "activePermissionModeUpdate"),
          pendingUserMessage: null,
        });
      },
      updateActiveProfile: (harnessId, profileId) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "activeProfileUpdate",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          harnessId,
          profileId,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "activeProfileUpdate"),
          pendingUserMessage: null,
        });
      },
      approvalDecision: (approvalId, decision) => {
        // One decision per approval: a second click, or Deny after Allow
        // once, sends nothing while the first is in flight or accepted.
        const existing = existingApprovalActionId(get(), approvalId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "approvalDecision",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          approvalId,
          decision,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "approvalDecision"),
            approvalId,
          },
          pendingUserMessage: null,
        });
      },
      fileEditApprovalDecision: (approvalId, decision) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "fileEditApprovalDecision",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          approvalId,
          decision,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: basicPending(clientActionId, "fileEditApprovalDecision"),
          pendingUserMessage: null,
        });
      },
      restoreCheckpoint: (checkpointId, revertArtifacts) => {
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "restoreCheckpoint",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          checkpointId,
          revertArtifacts,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "restoreCheckpoint"),
            checkpointId,
            revertArtifacts,
          },
          pendingUserMessage: null,
        });
      },
      interviewAnswer: (blockId, answers) => {
        // Defense-in-depth against a duplicate store dispatch: the UI already
        // gates on the busy state, but never send a second answer/skip for a
        // block whose action is still in flight or accepted-but-unresolved.
        const existing = existingInterviewActionId(get(), blockId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "interviewAnswer",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          blockId,
          answers: [...answers],
        };
        const sentClientActionId = sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "interviewAnswer"),
            interviewBlockId: blockId,
          },
          pendingUserMessage: null,
        });
        return sentClientActionId;
      },
      requestAnswer: (requestId, answers) => {
        if (!get().requestsProtocolSupported) return null;
        const existing = existingRequestActionId(get(), requestId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        return sendAction({
          set,
          get,
          frame: {
            kind: "requestAnswer",
            hasBinaryPayload: false,
            epicId: options.epicId,
            chatId: options.chatId,
            clientActionId,
            requestId,
            answers: answers === null ? null : [...answers],
          },
          pending: {
            ...basicPending(clientActionId, "requestAnswer"),
            requestId,
          },
          pendingUserMessage: null,
          responderAction: true,
        });
      },
      decideRequest: (requestId, decision, note) => {
        if (!get().requestsProtocolSupported) return null;
        const existing = existingRequestActionId(get(), requestId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        return sendAction({
          set,
          get,
          frame: {
            kind: "requestDecide",
            hasBinaryPayload: false,
            epicId: options.epicId,
            chatId: options.chatId,
            clientActionId,
            requestId,
            decision,
            note,
          },
          pending: {
            ...basicPending(clientActionId, "requestDecide"),
            requestId,
          },
          pendingUserMessage: null,
        });
      },
      provideRequestSecret: (requestId, value) => {
        if (!get().requestsProtocolSupported) return null;
        const existing = existingRequestActionId(get(), requestId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        return sendAction({
          set,
          get,
          frame: {
            kind: "requestProvideSecret",
            hasBinaryPayload: false,
            epicId: options.epicId,
            chatId: options.chatId,
            clientActionId,
            requestId,
            value,
          },
          pending: {
            ...basicPending(clientActionId, "requestProvideSecret"),
            requestId,
          },
          pendingUserMessage: null,
        });
      },
      interruptRequestNow: (requestId) => {
        if (!get().requestsProtocolSupported) return null;
        const existing = pendingRequestInterruptId(get(), requestId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        return sendAction({
          set,
          get,
          frame: {
            kind: "requestInterruptNow",
            hasBinaryPayload: false,
            epicId: options.epicId,
            chatId: options.chatId,
            clientActionId,
            requestId,
          },
          pending: {
            ...basicPending(clientActionId, "requestInterruptNow"),
            requestId,
          },
          pendingUserMessage: null,
        });
      },
      interviewSkip: (blockId, reason, draftAnswers) => {
        const existing = existingInterviewActionId(get(), blockId);
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "interviewError",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          blockId,
          reason,
          settlement:
            draftAnswers === undefined
              ? null
              : { outcome: "skipped", draftAnswers: [...draftAnswers] },
        };
        const sentClientActionId = sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "interviewError"),
            interviewBlockId: blockId,
          },
          pendingUserMessage: null,
        });
        return sentClientActionId;
      },
      interviewDeliveryRetry: (identity) => {
        // The retry action is additive in protocol 1.7. Do not let a renderer
        // paired with an older host emit an unknown frame.
        if (!get().interviewDeliveryRetryProtocolSupported) return null;
        const existing = existingInterviewDeliveryRetryActionId(
          get(),
          identity,
        );
        if (existing !== null) return existing;
        const clientActionId = uuidv4();
        const frame: ChatOwnerActionFrame = {
          kind: "interviewDeliveryRetry",
          hasBinaryPayload: false,
          epicId: options.epicId,
          chatId: options.chatId,
          clientActionId,
          blockId: identity.blockId,
          settlementId: identity.settlementId,
          deliveryId: identity.deliveryId,
          generation: identity.generation,
        };
        return sendAction({
          set,
          get,
          frame,
          pending: {
            ...basicPending(clientActionId, "interviewDeliveryRetry"),
            interviewDeliveryRetry: identity,
          },
          pendingUserMessage: null,
        });
      },
      ackAcceptedAction: (clientActionId) => {
        set((state) => {
          if (!Object.hasOwn(state.acceptedActions, clientActionId)) {
            return state;
          }
          const next = { ...state.acceptedActions };
          delete next[clientActionId];
          return { acceptedActions: next };
        });
      },
      markNoticeDelivered: (notice) => {
        const clientActionId = notice.clientActionId;
        if (clientActionId === null) return;
        const copies = get().lastCopyPrompts;
        const shown = Object.hasOwn(copies, clientActionId)
          ? copies[clientActionId]
          : null;
        if (
          shown !== null &&
          (chatReturnExpired(shown, clientActionId, null) ||
            (shown.mainDisplaced === true &&
              !mainStillHoldsDisplaced(clientActionId)))
        )
          return;
        const quoted = noticeCarriesOnlyCopy(notice);
        const handedBack =
          quoted &&
          shown !== null &&
          shown.mainDisplaced !== true &&
          shown.browserAnnotations.length === 0 &&
          !containsImageAtoms(shown.content) &&
          !containsFileAttachments(shown.content);
        set((state) => {
          let deliveredNoticeActionIds = state.deliveredNoticeActionIds;
          if (!deliveredNoticeActionIds.has(clientActionId)) {
            const next = new Set(deliveredNoticeActionIds);
            addWithFifoEviction(
              next,
              clientActionId,
              MAX_DELIVERED_CLIENT_ACTION_IDS,
            );
            deliveredNoticeActionIds = next;
          }
          // The hold's release: unbounded, see the field. A store write even
          // when the action-wide set already had the id, because that set
          // may have been written by another speaker for the action, and
          // this write is what the parking watcher re-evaluates on.
          let deliveredLastCopyActionIds = state.deliveredLastCopyActionIds;
          if (
            noticeCarriesOnlyCopy(notice) &&
            !deliveredLastCopyActionIds.has(clientActionId)
          ) {
            deliveredLastCopyActionIds = new Set([
              ...deliveredLastCopyActionIds,
              clientActionId,
            ]);
          }
          // The prompt has been SHOWN, so this record is no longer the only
          // copy and the handoff must not stash it.
          //
          // Except that a notice shows the WORDS and only the words:
          // `unrecoverableSendNotice` renders `quotedDraftOf(content)` and
          // never looks at `browserAnnotations`. For an annotated prompt the
          // toast hands the user the text while the records stay uncopied, so
          // dropping the row here would take the last copy of the sidecar AND
          // unroot its crops, which `collectPendingAnnotationImageHashes`
          // names through this very map. Custody moves for what was actually
          // delivered; the rest keeps its row until the handoff stashes it.
          //
          // This is why the row and the HOLD are no longer released from one
          // condition. They now fail in opposite directions and only one of
          // those is harmful: a hold with no row is a session pinned for a
          // prompt the handoff cannot find, while a row with no hold simply
          // means eviction comes sooner and disposal stashes the prompt on
          // its way out. The words have genuinely been shown, so the hold is
          // right to release.
          const lastCopyPrompts = handedBack
            ? withoutLastCopyPrompt(state.lastCopyPrompts, clientActionId)
            : state.lastCopyPrompts;
          if (
            deliveredNoticeActionIds === state.deliveredNoticeActionIds &&
            deliveredLastCopyActionIds === state.deliveredLastCopyActionIds &&
            lastCopyPrompts === state.lastCopyPrompts
          ) {
            return {};
          }
          return {
            deliveredNoticeActionIds,
            deliveredLastCopyActionIds,
            lastCopyPrompts,
          };
        });
      },
      stateFailedSendRestoration: (clientActionId) => {
        // The prompt is NOT going to the composer, so the binding its
        // hand-back staged must not stay attached to the newer draft - that is
        // a silent wrong-checkout submit, which "visible in the picker" does
        // not prevent. Scoped by the revision the hand-back left: if anything
        // has touched the slot since, this is a no-op.
        releaseStagingRevisionFor(clientActionId);
        set((state) => {
          const restoration = state.failedSendRestoration;
          if (restoration?.clientActionId !== clientActionId) return {};
          return {
            failedSendRestoration: null,
            errorNotices: appendErrorNotice(
              state.errorNotices,
              displacedRestorationNotice(
                clientActionId,
                restoration.content,
                // The DISPLACED variant, baked at slot creation: its worktree
                // clauses read `handedBack: false`, because the binding is not
                // going back with the prompt and has just been released.
                restoration.displacedReason,
                restoration.reasonIsRemovedProfile,
              ),
              state.deliveredNoticeActionIds,
            ),
            // THIS producer was missing. The restoration slot is being cleared
            // and the prompt is not going to the composer, so from here the
            // notice is its only custody - and a notice holds the draft as
            // rendered text. If the pane's toaster is inactive when a newer
            // draft displaces this one, nothing is ever delivered, so nothing
            // releases the hold, and the session sits held until the deferral
            // cap with an EMPTY collector: held for a prompt the handoff could
            // not then find.
            //
            // `displacedReason` rather than `reason` for the same reason the
            // notice uses it: this prompt is not handed back, so its account
            // must name the worktree and ask for a re-pick.
            lastCopyPrompts: withLastCopyPrompts(state.lastCopyPrompts, [
              {
                ...restoration,
                reason: restoration.displacedReason,
              },
            ]),
          };
        });
      },
      ackRetainedRejectedSend: (clientActionId) => {
        // The pending sandbox send keeps the content, sidecars and intent.
        // Release only the revision this session restored, never a newer pick.
        releaseStagingRevisionFor(clientActionId);
        set((state) => {
          const deliveredNoticeActionIds = new Set(
            state.deliveredNoticeActionIds,
          );
          addWithFifoEviction(
            deliveredNoticeActionIds,
            clientActionId,
            MAX_DELIVERED_CLIENT_ACTION_IDS,
          );
          return {
            failedSendRestoration:
              state.failedSendRestoration?.clientActionId === clientActionId
                ? null
                : state.failedSendRestoration,
            lastCopyPrompts: withoutLastCopyPrompt(
              state.lastCopyPrompts,
              clientActionId,
            ),
            errorNotices: state.errorNotices.filter(
              (notice) => notice.clientActionId !== clientActionId,
            ),
            deliveredNoticeActionIds,
          };
        });
      },
      ackFailedSendRestoration: (clientActionId) => {
        // The composer TOOK the prompt, so its binding stays staged with it.
        stagingRevisionByRestoredAction.delete(clientActionId);
        const droppedFolders = stageAdoptedQueueEditFolders(clientActionId);
        set((state) => {
          const restoration = state.failedSendRestoration;
          if (restoration?.clientActionId !== clientActionId) return {};
          // Spoken exactly once - but "spoken" means REACHED THE USER, not
          // "was appended". The rejection path owns a notice and says the
          // account there, so `stated` is right; what it could not know is
          // whether anyone saw it. `useActivePaneEffect` tears the toast
          // subscription down while the pane is unfocused, so a rejection that
          // lands then sits in the ring unseen (and can be evicted by a flood
          // before the pane returns). Deferring to a notice that was never
          // shown left the prompt in the composer with silently changed
          // semantics - the exact silent-resend this surface exists to stop.
          //
          // `deliveredNoticeActionIds` is the delivery axis for the whole
          // surface and is accurate here: `markNoticeDelivered` fires only
          // where a toast is actually shown. So a stated-and-DELIVERED account
          // stays quiet, and a stated-but-undelivered one is said here.
          if (
            restoration.stated &&
            state.deliveredNoticeActionIds.has(clientActionId) &&
            droppedFolders === ""
          ) {
            return { failedSendRestoration: null };
          }
          // The draft has just landed in the composer, so this is the moment
          // its account is worth reading - and the only moment both handoff
          // branches share. `markFailedByAction` does not ack, but it flips
          // the handoff to `failed`, which sends the very next transition
          // down `restoreAndAckFailed`; so every restored prompt passes
          // through here exactly once.
          const restored: ChatErrorNotice = {
            code: SEND_RESTORED_NOTICE_CODE,
            message: `${restoration.reason}${droppedFolders}`,
            severity: "warning",
            clientActionId,
          };
          if (restoration.reasonIsRemovedProfile) {
            lineBreakNotices.add(restored);
          }
          return {
            failedSendRestoration: null,
            errorNotices: appendErrorNotice(
              state.errorNotices,
              restored,
              state.deliveredNoticeActionIds,
            ),
          };
        });
      },
      peekSetupFailedRestoration: (messageId) => {
        const state = get();
        if (
          messageDeliveryNames(state.messageDelivery, messageId) ||
          state.queue.items.some(
            (item) => item.kind === "prompt" && item.messageId === messageId,
          )
        )
          return null;
        return setupFailedRestorationMatch(state, messageId)?.restored ?? null;
      },
      takeSetupFailedRestoration: (messageId) => {
        const state = get();
        // The host's delivery view is this message's one restorer (see
        // `ChatSessionState.messageDelivery`). The `setup.cancelled` a
        // withdrawal emits names the same message, and it lands while the
        // view still says pending.
        if (messageDeliveryNames(state.messageDelivery, messageId)) {
          return null;
        }
        // STILL QUEUED means there is nothing to restore. Restoring pulls the
        // prompt into the composer and drops its optimistic echo, which is
        // right when the send was REJECTED - the message then exists nowhere
        // else - and wrong for a row the host is holding for Retry + resume:
        // the user would be looking at the prompt in the composer AND in the
        // queue, and could run it twice.
        //
        // The guard is on the predicate "the message is still queued" rather
        // than on the async-create path, so it also covers today's queued
        // per-message intent that fails at dequeue and stays paused. A rejected
        // send never entered the queue, so its `setup.failed` still restores.
        const stillQueued = state.queue.items.some(
          (item) => item.kind === "prompt" && item.messageId === messageId,
        );
        if (stillQueued) return null;
        const match = setupFailedRestorationMatch(state, messageId);
        if (match === null) return null;
        const {
          restored,
          pendingUserMatch,
          pendingActionMatch,
          acceptedActionMatch,
        } = match;
        // Clear every restorable slot in lockstep so a duplicate
        // `setup.failed` event cannot double-restore. The action records
        // themselves stay in place - only their `restore` slot is
        // nulled - so downstream ack/accept reconciliation continues to
        // work.
        set({
          ...restoredSendOwnership(state, messageId),
          pendingUserMessages:
            pendingUserMatch === undefined
              ? state.pendingUserMessages
              : state.pendingUserMessages.filter(
                  (message) => message.messageId !== messageId,
                ),
          pendingActions:
            pendingActionMatch === null
              ? state.pendingActions
              : {
                  ...state.pendingActions,
                  [pendingActionMatch.entry.clientActionId]: {
                    ...pendingActionMatch.entry,
                    restore: null,
                  },
                },
          acceptedActions:
            acceptedActionMatch === null
              ? state.acceptedActions
              : {
                  ...state.acceptedActions,
                  [acceptedActionMatch.entry.clientActionId]: {
                    ...acceptedActionMatch.entry,
                    restore: null,
                  },
                },
        });
        // Arm 2 of the class in {@link forgetRefusedContentBlobAcks}: this door
        // hands hash-carrying content back to the composer, so a resend of it
        // would meet the same ack memo. Defensive rather than the reached path
        // - this door is driven only by `setup.failed` / `setup.cancelled`, and
        // neither missing-bytes site emits those.
        forgetRefusedContentBlobAcks(options.hostId, restored);
        return restored;
      },
      peekMessageDeliveryRestoration: () => {
        const state = get();
        const delivery = state.messageDelivery;
        if (delivery === null) return null;
        const withdrawn = delivery.state;
        if (withdrawn.phase !== "withdrawn") return null;
        const messageId = delivery.messageId;
        if (handledMessageDeliveryIds.has(messageId)) return null;
        if (!messageDeliveryIsFrom(state, options.userId)) return null;
        // Another store on this device already put this prompt back in this
        // chat's composer - a window that also watched it, or this window
        // before a reload - and the host has not answered yet. Taking it again
        // would merge it into that composer a second time.
        if (
          readPersistedDeliveryRestoreAck(chatDraftScope)?.messageId ===
          messageId
        ) {
          handledMessageDeliveryIds.add(messageId);
          return null;
        }
        if (withdrawn.restore === null) {
          handledMessageDeliveryIds.add(messageId);
          return null;
        }
        if (
          withdrawn.restoreClaimed &&
          !watchedMessageDeliveryIds.has(messageId)
        ) {
          return null;
        }
        return {
          messageId,
          revision: delivery.revision,
          content: withdrawn.restore.content,
        };
      },
      bindComposerRestoreTarget: (resolve) => {
        composerRestoreTargets.add(resolve);
        queueMicrotask(reviewPendingResumedHandBacks);
        return () => {
          composerRestoreTargets.delete(resolve);
          // With no composer left to show it, a waiting return settles as a
          // copy; another composer still resolving keeps it waiting.
          queueMicrotask(reviewPendingResumedHandBacks);
        };
      },
      draftRestoreClaim,
      settleMessageDeliveryRestoration: (restoration, restoredHere) => {
        const { messageId, content } = restoration;
        if (handledMessageDeliveryIds.has(messageId)) return;
        handledMessageDeliveryIds.add(messageId);
        // Arm 5 of the class in {@link forgetRefusedContentBlobAcks}: the host
        // can withdraw an opening for bytes it no longer holds
        // (`missingHashes`), and the resend of this prompt must not trust the
        // memo that said it did.
        forgetRefusedContentBlobAcks(options.hostId, content);
        const delivery = get().messageDelivery;
        const withdrawn =
          delivery?.messageId === messageId ? delivery.state : null;
        if (!restoredHere || withdrawn?.phase !== "withdrawn") return;
        const { reason } = withdrawn;
        // The restoration slot's feedback, spoken the same way: the prompt is
        // back in the composer and this is why.
        set((current) => ({
          errorNotices: appendErrorNotice(
            current.errorNotices,
            {
              code: SEND_RESTORED_NOTICE_CODE,
              message: reason,
              severity: "warning",
              clientActionId: uuidv4(),
            },
            current.deliveredNoticeActionIds,
          ),
        }));
      },
      dispose: () => {
        if (disposed) return;
        stopDisplacedRecovery?.();
        stopResumedHandBackReview();
        if (resumedDraftDeadlineTimer !== null)
          window.clearTimeout(resumedDraftDeadlineTimer);
        unsubscribeSendTimings?.();
        sendTimings.clear();
        // BEFORE `disposed = true` and before the store leaves
        // `liveChatSessionStores`, because abandonment has to actually land:
        // it writes the prompt into `failedSendRestoration` (or states it),
        // and both the write and its GC roots are worthless once this store is
        // unregistered. The old shape left the continuation to discover
        // disposal on its own and write into a dead store after its UI driver
        // had unmounted - the prompt existed nowhere a replacement store could
        // find it.
        //
        // A recovery has exactly one terminal outcome. Anything still
        // recovering at teardown takes the hand-back one, now.
        abandonAllHashOnlyRecoveries(
          `The ${chatNounNow()} closed before the image could be re-attached.`,
        );
        // DURABLE HANDOFF, after the abandonment above has put every recovery
        // into a restoration or a notice.
        //
        // Retention alone cannot be the answer, and this is the line that says
        // so. Every hold in the registry is bounded: the idle deferral caps at
        // `MAX_ACTIVE_CHAT_IDLE_DEFER_MS`, and at that boundary the shared
        // registry disposes whatever the predicate says. A longer timer is not
        // a handoff. So before this store goes, anything that exists ONLY here
        // is installed as a closed start-page draft - the app's durable,
        // user-visible home for an unsent prompt, which outlives the
        // session and has its own UI, the composer's Drafts control, for
        // finding and reopening it.
        //
        // Every disposal route lands here: warm-cap overflow and idle expiry
        // both end at `policy.dispose(handle)`, which is `handle.dispose()`.
        // Suppressed across an identity change - see
        // `identityTeardownInProgress`. The prompt is dropped with the
        // outgoing account rather than written where the next one would find
        // it.
        if (!identityTeardownInProgress) handOffUnrecordedPromptToStash();
        clearSuppressedNotices();
        unsubscribeSweptObserver();
        stickySweptByAction.clear();
        steersAwaitingAck.clear();
        savedSecrets.dispose();
        disposed = true;
        liveChatSessionStores.delete(store);
        unsubscribeLiveCompletionAcknowledgements();
        lease.unregister();
        clearBufferedDeltas();
        resetHydration(null);
        rangeRecordCache.clear();
        recovery.dropAll();
        forgetCatchUpBudget();
        clearUnconfirmedColdWrites();
        clearResnapshotRequestTimer();
        clearUnconfirmedSendTimers();
        clearStreamCompletionWatchdog();
        legacyTranscriptAdapter.detach("disposed");
        unsubscribeOwnedState();
        memory.chatWindows.detach(holderId);
        memory.accountant.release(BUDGET_PLANE_IDS.chatWindows, holderId);
        closeStreamClient();
        // Disposal suppresses the stream's close callback, so `onConnectionStatus`
        // never runs here and nothing recomputes these. Every per-stream
        // capability is meaningful ONLY while the status is `open`, so each has
        // to be retired by hand or a store held past disposal keeps advertising
        // a stream it no longer has.
        //
        // Clear them as a SET, and keep this list identical to `retry()`'s. The
        // two teardown paths drifting apart is the defect here, and it has now
        // happened TWICE: first when the draft-blob flag was added and cleared
        // only here, then when `autoPermissionModeProtocolSupported` was added
        // and cleared only in `retry()`. A new capability must join both.
        //
        // `null`, not `false`, for the auto flag: absence means "this handle
        // cannot say", and a disposed store has not refused `auto` - it has
        // stopped being able to answer. That is the same value `retry()` and
        // the initial state use.
        set({
          steerProtocolSupported: false,
          draftBlobBridgeSupported: false,
          interviewDeliveryRetryProtocolSupported: false,
          autoPermissionModeProtocolSupported: null,
          ultracodeProtocolSupported: false,
          deferredTriggerProtocolSupported: false,
          requestsProtocolSupported: false,
          queuedWorktreeIntentProtocolSupported: null,
          queuePauseReasonProtocolSupported: null,
          managedCommandsOpenOnly: null,
          historyFactProtocolSupported: null,
        });
      },
    };
  });
  // The first statement after the assignment, deliberately: everything between
  // here and the `create()` above is the window `storeReady` exists to name, and
  // anything inserted before this line silently joins it.
  storeReady = true;
  const updateOwnedStateCharge = (
    state: ChatSessionState,
    previous: ChatSessionState | null,
  ): void => {
    if (disposed) return;
    // Every change of the window's records passes here, so a record the cache
    // shared and the window replaced or dropped is charged to the cache at once.
    const before = previous?.transcriptWindow.records;
    const after = state.transcriptWindow.records;
    const cacheMoved =
      !rangeAnswerCharging &&
      after !== before &&
      chargeRangeRecordCache(rechargedCache(before, after));
    if (!ownedStateAccount.update(state) && !cacheMoved) return;
    const size = ownedStateAccount.size();
    memory.chatWindows.recordOwnedStateSize(
      holderId,
      size.rawBytes,
      size.estimatedHeapBytes,
    );
    settleOwnedStateBudget();
  };
  /** The cache's charge after the window went from `before` to `after`. */
  function rechargedCache(
    before: RecordLedger | undefined,
    after: RecordLedger,
  ): RetainedValueSize {
    const rewritten =
      before === undefined ? null : messagesRewrittenInPlace(before, after);
    return before === undefined || rewritten === null
      ? rangeRecordCache.settle(after)
      : rangeRecordCache.recharge(rewritten, before, after);
  }
  updateOwnedStateCharge(store.getState(), null);
  unsubscribeOwnedState = store.subscribe(updateOwnedStateCharge);

  if (notificationUserId !== null) {
    unsubscribeLiveCompletionAcknowledgements =
      notificationDependencies.completionAcknowledgements.subscribe(
        (acknowledgement) => {
          const state = store.getState();
          if (
            expectedPoolOwner !== null &&
            state.poolSnapshotSubscriptionId === null
          )
            return;
          const activeTurnId = state.activeTurn?.turnId ?? null;
          const recoverableTurnId = activeTurnId ?? fatalCloseTurnId;
          if (
            !liveChatCompletionAcknowledgementMatches(acknowledgement, {
              userId: notificationUserId,
              originHostId: options.hostId,
              epicId: options.epicId,
              chatId: options.chatId,
              recoverableTurnId,
            })
          ) {
            return;
          }
          const notifications =
            notificationDependencies.appLocalNotifications.getState();
          if (notifications.activeUserId !== notificationUserId) return;
          // Renderer clocks share one machine clock. Preserve timestamp ties
          // and anything later so an ambiguous or genuinely newer disconnect
          // remains red; only clearly older failures are superseded.
          notifications.markEntityAsReadBefore(
            options.hostId,
            { epicId: options.epicId, chatId: options.chatId },
            Date.now(),
            acknowledgement.observedAt,
          );
          if (activeTurnId === null) fatalCloseTurnId = null;
        },
      );
  }

  // Observe the same three reconciliation doors that hide an optimistic row.
  // A transport receipt is earlier than this state publication, and neither
  // is a browser paint. Do no transcript scans when no send is pending.
  unsubscribeSendTimings = store.subscribe((state, previous) => {
    if (
      !sendTimings.enabled ||
      disposed ||
      previous.pendingUserMessages.length === 0
    )
      return;
    if (
      state.pendingUserMessages === previous.pendingUserMessages &&
      state.messages === previous.messages &&
      state.queue === previous.queue
    )
      return;
    for (const pending of previous.pendingUserMessages) {
      if (!sendTimings.pendingIsUnreconciled(pending.messageId)) continue;
      if (
        sendTimings.hasPhase(pending.messageId, "acceptance_received") &&
        !state.pendingUserMessages.some(
          (message) => message.messageId === pending.messageId,
        )
      ) {
        sendTimings.reconcilePending(
          pending.messageId,
          "pending_replaced_by_acceptance",
        );
      } else if (messageExists(state.messages, pending.messageId)) {
        sendTimings.reconcilePending(
          pending.messageId,
          "pending_replaced_by_transcript",
        );
      } else if (
        state.queue.items.some(
          (item) =>
            item.kind === "prompt" && item.messageId === pending.messageId,
        )
      ) {
        sendTimings.reconcilePending(
          pending.messageId,
          "pending_replaced_by_queue",
        );
      } else if (
        !state.pendingUserMessages.some(
          (message) => message.messageId === pending.messageId,
        )
      ) {
        sendTimings.reconcilePending(pending.messageId, "pending_removed");
      }
    }
  });

  liveChatSessionStores.add(store);

  chatSessionsBuilt += 1;
  return {
    epicId: options.epicId,
    chatId: options.chatId,
    ...(options.servingHostId === undefined
      ? {}
      : { servingHostId: options.servingHostId }),
    readServingHostVersion,
    userId: options.userId,
    sessionGeneration: chatSessionsBuilt,
    waitingTriggers,
    savedSecrets,
    ...(poolSessionId === null ? {} : { poolOwnerUserId: expectedPoolOwner }),
    retainLiveView,
    store,
    lineBreakNotices,
    deliveredNotices: {
      notices: new WeakSet<ChatErrorNotice>(),
      retainedClientActionIds: ownedStateAccount.createPrivateStringSet(
        "deliveredRetainedNoticeClientActionIds",
        settlePrivateStringSetCharge,
      ),
      clientActionIds: ownedStateAccount.createPrivateStringSet(
        "deliveredNoticeClientActionIds",
        settlePrivateStringSetCharge,
      ),
    },
    deliveredRestoreCompletionKeys: ownedStateAccount.createPrivateStringSet(
      "deliveredRestoreCompletionKeys",
      settlePrivateStringSetCharge,
    ),
    setSurfaceVisibility: (surfaceId, visible) => {
      if (surfaceVisibility.get(surfaceId) === visible) return;
      surfaceVisibility.set(surfaceId, visible);
      pushSurfaceVisibility();
    },
    setSurfaceAttending: (surfaceId, attending) => {
      if (attending) attendingSurfaces.add(surfaceId);
      else attendingSurfaces.delete(surfaceId);
      flushAttention(store.getState);
      waitingTriggers.refresh();
    },
    clearSurfaceVisibility: (surfaceId) => {
      if (!surfaceVisibility.delete(surfaceId)) return;
      pushSurfaceVisibility();
    },
    dispose: () => store.getState().dispose(),
  };
}

function matchesChat(
  options: Pick<ChatSessionStoreOptions, "epicId" | "chatId">,
  epicId: string,
  chatId: string,
): boolean {
  return options.epicId === epicId && options.chatId === chatId;
}

function isUnauthorizedClose(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
): boolean {
  return (
    status === "closed" &&
    reason !== null &&
    reason.kind === "fatalError" &&
    reason.details.code === "UNAUTHORIZED"
  );
}

/**
 * What `ackFailedSendRestoration` says when this prompt lands in the composer.
 *
 * States the CAUSE, not the gesture: the user knows they pressed Cancel, and
 * what they need told is why the prompt came back to them rather than being
 * discarded like every other cancelled row.
 */
const CANCELLED_AFTER_SETUP_FAILED_REASON =
  "Folder setup failed, so this message was never sent. It's back in the composer.";

/**
 * The same cause, for a prompt that did NOT reach the composer.
 *
 * Stops at the loss, because {@link displacedRestorationNotice} appends "It was
 * not put back in the composer, because you have started another message
 * there." and quotes the draft. Sharing one string would have the notice claim
 * the prompt is back in the composer and then, one clause later, that it is
 * not - which is the `reason` / `displacedReason` split on
 * {@link FailedSendRestorationState} existing for a reason.
 */
const CANCELLED_AFTER_SETUP_FAILED_DISPLACED_REASON =
  "Folder setup failed, so this message was never sent.";

/**
 * How this prompt died, phrased to open an {@link unrecoverableSendNotice}
 * statement - no trailing period, because both renderings continue the
 * sentence. The notice appends ", and another unsent message is already waiting
 * in the composer."; the stash prompt's `reason` appends "." and the account.
 */
const CANCELLED_AFTER_SETUP_FAILED_CIRCUMSTANCE =
  "Folder setup failed, so a cancelled message was never sent";

/** The three ways one hand-back is told, depending on where the prompt lands. */
interface HandBackCopy {
  /** Said when the prompt lands in the composer. */
  readonly reason: string;
  /** Said when a newer draft kept it out - stops at the loss. */
  readonly displacedReason: string;
  /** Opens the last-copy statement - no trailing period. */
  readonly circumstance: string;
  readonly reasonIsRemovedProfile: boolean;
}

interface HandBackSlotAward {
  readonly failedSendRestoration: FailedSendRestorationState | null;
  readonly notice: ChatErrorNotice | null;
  readonly lastCopy: UnrecoverableSend | null;
}

const CANCELLED_AFTER_SETUP_FAILED_COPY: HandBackCopy = {
  reason: CANCELLED_AFTER_SETUP_FAILED_REASON,
  displacedReason: CANCELLED_AFTER_SETUP_FAILED_DISPLACED_REASON,
  circumstance: CANCELLED_AFTER_SETUP_FAILED_CIRCUMSTANCE,
  reasonIsRemovedProfile: false,
};

/**
 * Award the single restoration slot to a prompt that is the user's own gesture
 * coming back - a cancelled setup-failed row, or an edit to a queued prompt the
 * host did not save - or take custody of it.
 *
 * The invariant the rejection paths and `reconcileTurnSettled` already keep:
 * there is ONE slot, first writer wins, and a prompt that loses it is never
 * dropped. Dropping was the defect here - the comment reasoned that the row was
 * still in the dock, which is true right up until the accepted cancellation
 * removes it, and then the only remaining copy was the one this function
 * discarded.
 *
 * The loser becomes an {@link UnrecoverableSend} rather than a bare
 * `displacedRestorationNotice`, because upstream's custody model is strictly
 * the stronger answer to the same problem: the notice is only a rendering, and
 * a user who never reads that toast still loses the text, while a LAST-COPY
 * prompt is also rooted against the image sweep and stashed at teardown. The
 * caller is what completes it - this function cannot write state - so a caller
 * that takes the `notice` and drops the `lastCopy` has reintroduced the defect
 * in a quieter form.
 */
function awardHandBackSlot(
  current: FailedSendRestorationState | null,
  clientActionId: string,
  returned: {
    readonly restore: ChatSendRestore;
    /** A returned queue edit's folders; see {@link FailedSendRestorationState.worktreeIntent}. */
    readonly worktreeIntent: WorktreeIntent | null;
  },
  copy: HandBackCopy,
): HandBackSlotAward {
  const { restore, worktreeIntent } = returned;
  if (current !== null) {
    const lastCopy: UnrecoverableSend = {
      clientActionId,
      ...restore,
      circumstance: copy.circumstance,
      reasonIsRemovedProfile: copy.reasonIsRemovedProfile,
      // This path composed no account and must not invent one: the cancel is
      // the user's own gesture on a row whose worktree never materialized, so
      // there is no surviving binding to go re-pick and no settings drift to
      // report. `EMPTY_DEAD_SEND_ACCOUNT` is how that is SAID rather than
      // guessed - the field is required precisely so a caller with nothing to
      // say has to say so. A returned queue edit's folders are the one thing
      // it has: named, so they can be picked again.
      account: queueEditFoldersAccount(worktreeIntent),
    };
    return {
      failedSendRestoration: current,
      notice: unrecoverableSendNotice(lastCopy),
      lastCopy,
    };
  }
  return {
    lastCopy: null,
    failedSendRestoration: {
      clientActionId,
      // A cancelled queue row: its prompt goes back as the user's own gesture,
      // never as a message the host's delivery view could name.
      messageId: null,
      ...restore,
      reason: copy.reason,
      displacedReason: copy.displacedReason,
      // No notice of its own - this path is a direct answer to the user's own
      // Cancel, so `ackFailedSendRestoration` speaks once when the draft lands
      // rather than narrating a failure they just acted on.
      stated: false,
      reasonIsRemovedProfile: copy.reasonIsRemovedProfile,
      worktreeIntent,
    },
    notice: null,
  };
}

/** A returned queue edit's folders as a dead send's account: named to re-pick. */
function queueEditFoldersAccount(
  worktreeIntent: WorktreeIntent | null,
): DeadSendAccount {
  if (worktreeIntent === null) return EMPTY_DEAD_SEND_ACCOUNT;
  return {
    ...EMPTY_DEAD_SEND_ACCOUNT,
    worktree: { survivors: worktreeIntent, swept: null, superseded: false },
  };
}

/**
 * The three state slices an accepted cancel's restoration decides, folded into
 * one place because they are one decision answered three ways: who holds the
 * slot, what is said about it, and which document is kept.
 *
 * Module-level and pure, taking `state` rather than closing over the store:
 * the single-slot invariant is the whole content of this function, and it
 * should be checkable without the ack handler around it. The call site is
 * `onActionAck`'s updater, which was over the complexity ceiling with this
 * inlined and where these were the only lines about the cancel arm at all.
 *
 * A `null` restoration returns the state's own values untouched - the ordinary
 * ack, where nothing was cancelled and nothing contends for the slot.
 */
function cancelRestorationSettlementForAck(
  state: ChatSessionState,
  clientActionId: string,
  cancelRestoration: PendingCancelRestoration | null,
): {
  readonly failedSendRestoration: FailedSendRestorationState | null;
  readonly errorNotices: ReadonlyArray<ChatErrorNotice>;
  readonly lastCopyPrompts: Readonly<Record<string, UnrecoverableSendPrompt>>;
} {
  if (cancelRestoration === null) {
    return {
      failedSendRestoration: state.failedSendRestoration,
      errorNotices: state.errorNotices,
      lastCopyPrompts: state.lastCopyPrompts,
    };
  }
  // First-writer-wins on the single slot - and the LOSER IS KEPT, not dropped.
  // The first version of this reasoned that a displaced cancel's prompt was
  // still safe in the dock; it is not, because the very cancellation being
  // acked is what removes that row, so the discarded copy was the last one.
  const awarded = awardHandBackSlot(
    state.failedSendRestoration,
    clientActionId,
    { restore: cancelRestoration.restore, worktreeIntent: null },
    CANCELLED_AFTER_SETUP_FAILED_COPY,
  );
  return {
    failedSendRestoration: awarded.failedSendRestoration,
    errorNotices:
      awarded.notice === null
        ? state.errorNotices
        : appendErrorNotice(
            state.errorNotices,
            awarded.notice,
            state.deliveredNoticeActionIds,
          ),
    // The document behind that notice, written on the same pass. Taking the
    // notice and leaving this behind would reintroduce the dropped prompt in a
    // quieter form - the toast would still appear and the text would be gone.
    lastCopyPrompts: recordLastCopyPrompt(
      state.lastCopyPrompts,
      awarded.lastCopy,
    ),
  };
}

/**
 * The host's refusal as a parenthesis, or nothing when it gave no reason. The removed-account code
 * is never said in the parenthesis.
 */
function hostReasonClause(
  hostReason: string | null,
  hostCode: string | null,
): string {
  if (hostReason === null || isRemovedProfileRefusalCode(hostCode)) return "";
  return ` (${hostReason.replace(/\.$/, "")})`;
}

/** The pin's words on a line above a queue-edit sentence, for that code only. */
function hostRefusalLead(hostCode: string | null): string {
  return isRemovedProfileRefusalCode(hostCode)
    ? `${REMOVED_PROFILE_PIN_TEXT}\n`
    : "";
}

/** What became of the edit, in the words each cause can honestly use. */
function queueEditReturnedBecause(
  cause: QueueEditReturnCause,
  hostReason: string | null,
  hostCode: string | null,
): string {
  switch (cause) {
    case "refused":
      return `was not saved${hostReasonClause(hostReason, hostCode)}`;
    case "not_applied":
      return "was not saved: the queued message had already started with its earlier text";
    case "unconfirmed":
      return "could not be confirmed after reconnecting, and may still have been saved - check the queued message before sending this again";
  }
}

/**
 * How a returned edit is told. A refusal, or a prompt seen to have run as
 * something else, is a fact ("was not saved"). After a reconnect that settles
 * nothing it is only what this client can know ("could not be confirmed"),
 * and it says so, because the copy going back may duplicate a prompt the host
 * did save. None of them says what became of the ORIGINAL prompt: that is the
 * host's to show, in the queue or the transcript, and it is never re-sent.
 */
function queueEditHandBackCopy(
  cause: QueueEditReturnCause,
  hostReason: string | null,
  hostCode: string | null,
  worktreeIntent: WorktreeIntent | null,
): HandBackCopy {
  const what = queueEditReturnedBecause(cause, hostReason, hostCode);
  const lead = hostRefusalLead(hostCode);
  // Kept out of the composer, the folders go back no further than a mention.
  const folders = deadSendAccountClauses(
    queueEditFoldersAccount(worktreeIntent),
    false,
  );
  return {
    reason: `${lead}Your edit to a queued message ${what}. The edited text is back in the composer as an unsent draft. Nothing was sent again.`,
    displacedReason: `${lead}Your edit to a queued message ${what}.${folders}`,
    circumstance: `${lead}An edit to a queued message ${what}`,
    reasonIsRemovedProfile: isRemovedProfileRefusalCode(hostCode),
  };
}

/** What was asked for, as a sentence tail - or nothing when nothing was. */
function requestedChangesClause(
  requestedChanges: ReadonlyArray<string>,
): string {
  return requestedChanges.length === 0
    ? ""
    : `. You asked for ${requestedChanges.join(", ")}`;
}

/**
 * What a stashed queue edit says about itself, as what this client knew when
 * its session closed and no more.
 *
 * Two states reach the stash and they must not read alike. With the text's own
 * frame unanswered the edit may or may not have been saved. With it accepted
 * the text IS saved and only the second frame is open - so the copy is kept
 * for what else the submission carried, and sending it again would duplicate a
 * prompt the host already holds.
 */
function queueEditHandoffReason(record: QueueEditRecord, noun: string): string {
  if (record.edit === "accepted") {
    return `Text saved; settings/steering were not confirmed before the ${noun} closed${requestedChangesClause(record.requestedChanges)}. It is already saved on the queued message, so do not send it again.`;
  }
  return `The ${noun} closed before the host confirmed your edit to a queued message. It may still have been saved - check the queued message before sending this again.${deadSendAccountClauses(queueEditFoldersAccount(record.worktreeIntent), false)}`;
}

/**
 * The submission a partial result keeps for the user, as a last-copy record.
 *
 * `refused` is the host saying no to the second frame; otherwise its ack died
 * with a connection and nothing the host shows confirms it, which is said as
 * exactly that rather than as a failure.
 */
function partialQueueEditLastCopy(
  settlement: Extract<QueueEditSettlement, { readonly kind: "partial" }>,
): UnrecoverableSend {
  const outcome = settlement.refused
    ? `${hostRefusalLead(settlement.hostCode)}Text saved; settings/steering were not applied${hostReasonClause(settlement.hostReason, settlement.hostCode)}`
    : "Text saved; settings/steering were not confirmed after reconnecting";
  // What was asked for, said here because nothing else still holds it: the
  // composer's picker has moved on, and the row may have left the queue.
  const asked = requestedChangesClause(settlement.requestedChanges);
  return {
    clientActionId: settlement.clientActionId,
    ...settlement.restore,
    circumstance: `${outcome}${asked}`,
    reasonIsRemovedProfile:
      settlement.refused && isRemovedProfileRefusalCode(settlement.hostCode),
    // No staged worktree and no delivery to account for: the prompt is on the
    // host's queue, under whatever binding that row already has.
    account: EMPTY_DEAD_SEND_ACCOUNT,
  };
}

/**
 * What a notice that settles a queue edit says of its second frame: `applied`
 * when it applied, the host's refusal and its reason when that is known, and
 * "not confirmed" only when nothing answered for it.
 */
function secondFrameClause(
  settlement: Extract<
    QueueEditSettlement,
    { readonly kind: "saved_after_return" | "workspace_unconfirmed" }
  >,
  applied: string,
): string {
  if (settlement.followUpApplied) return applied;
  if (settlement.followUpRefused) {
    return ` Its settings/steering were not applied${hostReasonClause(settlement.hostReason, settlement.hostCode)}.`;
  }
  return " Its settings/steering were not confirmed.";
}

/** Told once, when an edit handed back as unconfirmed turns out to be saved. */
function queueEditSavedAfterReturnNotice(
  settlement: Extract<
    QueueEditSettlement,
    { readonly kind: "saved_after_return" }
  >,
): ChatErrorNotice {
  // Nothing to add when it applied: "saved after all" covers the whole edit.
  const secondFrame = secondFrameClause(settlement, "");
  return {
    code: QUEUE_EDIT_SAVED_AFTER_RETURN_NOTICE_CODE,
    message: `${hostRefusalLead(settlement.hostCode)}Your edit to a queued message was saved after all.${secondFrame} The copy handed back to you is a duplicate - do not send it again.`,
    severity: "warning",
    clientActionId: settlement.clientActionId,
  };
}

/**
 * Told once, when the host refused an edit's text and applied the rest of the
 * submission to the queued message as it stood.
 */
function queueEditFollowUpAloneNotice(
  settlement: Extract<
    QueueEditSettlement,
    { readonly kind: "follow_up_alone" }
  >,
): ChatErrorNotice {
  const happened =
    settlement.intent === "steer"
      ? "the queued message was still steered into the running turn with its earlier text"
      : `the queued message still took the settings change${requestedChangesClause(settlement.requestedChanges)}. It keeps its earlier text`;
  return {
    code: QUEUE_EDIT_FOLLOW_UP_ALONE_NOTICE_CODE,
    message: `Your edit to a queued message was not saved, but ${happened}.`,
    severity: "warning",
    clientActionId: settlement.clientActionId,
  };
}

/**
 * Told once, when an edit's folder change can be neither confirmed nor handed
 * back, with what became of the rest of the submission.
 */
function queueEditWorkspaceUnconfirmedNotice(
  settlement: Extract<
    QueueEditSettlement,
    { readonly kind: "workspace_unconfirmed" }
  >,
): ChatErrorNotice {
  const secondFrame = secondFrameClause(
    settlement,
    settlement.followUpIsNoOp ? "" : " Its settings/steering were applied.",
  );
  return {
    code: QUEUE_EDIT_WORKSPACE_UNCONFIRMED_NOTICE_CODE,
    message: `${hostRefusalLead(settlement.hostCode)}${QUEUE_EDIT_WORKSPACE_UNCONFIRMED_MESSAGE}${secondFrame}`,
    severity: "warning",
    clientActionId: settlement.clientActionId,
  };
}

/** The settlements told as a notice alone: no document moves for any. */
function queueEditStatedNotice(
  settlement: Extract<
    QueueEditSettlement,
    {
      readonly kind:
        | "saved_after_return"
        | "follow_up_alone"
        | "workspace_unconfirmed";
    }
  >,
  lineBreakNotices: WeakSet<ChatErrorNotice>,
): ChatErrorNotice {
  if (settlement.kind === "follow_up_alone") {
    return queueEditFollowUpAloneNotice(settlement);
  }
  const notice =
    settlement.kind === "workspace_unconfirmed"
      ? queueEditWorkspaceUnconfirmedNotice(settlement)
      : queueEditSavedAfterReturnNotice(settlement);
  if (isRemovedProfileRefusalCode(settlement.hostCode)) {
    lineBreakNotices.add(notice);
  }
  return notice;
}

interface SnapshotHandBacks {
  readonly slot: FailedSendRestorationState | null;
  readonly notices: ReadonlyArray<ChatErrorNotice>;
  readonly appendedLastCopyPrompts: ReadonlyArray<UnrecoverableSendPrompt>;
}

/**
 * The reconnect's accounted queue edits, folded onto the hand-backs the
 * snapshot has already decided. Same contest and same rule as the ack path
 * ({@link withQueueEditSettlements}); a separate function only because the
 * snapshot accumulates notices and documents as deltas for its own patch.
 */
function foldQueueEditSettlementsForSnapshot(
  carried: SnapshotHandBacks,
  fold: QueueEditFold,
  lineBreakNotices: WeakSet<ChatErrorNotice>,
): SnapshotHandBacks {
  return fold.settlements.reduce<SnapshotHandBacks>((next, settlement) => {
    if (
      settlement.kind === "saved_after_return" ||
      settlement.kind === "follow_up_alone" ||
      settlement.kind === "workspace_unconfirmed"
    ) {
      return {
        ...next,
        notices: [
          ...next.notices,
          queueEditStatedNotice(settlement, lineBreakNotices),
        ],
      };
    }
    if (settlement.kind === "partial") {
      const kept = partialQueueEditLastCopy(settlement);
      return {
        ...next,
        notices: [...next.notices, keptQueueEditSubmissionNotice(kept)],
        appendedLastCopyPrompts: [
          ...next.appendedLastCopyPrompts,
          unrecoverableSendPrompt(kept),
        ],
      };
    }
    const awarded = awardHandBackSlot(
      next.slot,
      settlement.clientActionId,
      settlement,
      queueEditHandBackCopy(
        settlement.cause,
        settlement.hostReason,
        settlement.hostCode,
        settlement.worktreeIntent,
      ),
    );
    return {
      slot: awarded.failedSendRestoration,
      notices:
        awarded.notice === null
          ? next.notices
          : [...next.notices, awarded.notice],
      appendedLastCopyPrompts:
        awarded.lastCopy === null
          ? next.appendedLastCopyPrompts
          : [
              ...next.appendedLastCopyPrompts,
              unrecoverableSendPrompt(awarded.lastCopy),
            ],
    };
  }, carried);
}

type HandBackSurfaces = Pick<
  ChatSessionState,
  "failedSendRestoration" | "errorNotices" | "lastCopyPrompts"
>;

/**
 * What accounted queue-edit records owe the user, folded onto the three slices
 * every hand-back shares.
 *
 * A returned edit joins the SAME single-slot contest a rejected send and a
 * cancelled setup-failed row run: it takes the composer when the slot is free,
 * and keeps its document as a last-copy prompt when it is not. So the composer
 * handoff driver needs nothing new - an empty composer takes the text as an
 * unsent draft, and a newer draft there keeps the composer while the edit is
 * stated with its text quoted.
 *
 * A partial result never enters that contest. Its text is on the host, so the
 * submission is kept as a last-copy record and the composer is left alone.
 */
function withQueueEditSettlements(
  surfaces: HandBackSurfaces,
  settlements: ReadonlyArray<QueueEditSettlement>,
  delivered: ReadonlySet<string>,
  lineBreakNotices: WeakSet<ChatErrorNotice>,
): HandBackSurfaces {
  return settlements.reduce<HandBackSurfaces>((carried, settlement) => {
    if (
      settlement.kind === "saved_after_return" ||
      settlement.kind === "follow_up_alone" ||
      settlement.kind === "workspace_unconfirmed"
    ) {
      return {
        ...carried,
        errorNotices: appendErrorNotice(
          carried.errorNotices,
          queueEditStatedNotice(settlement, lineBreakNotices),
          delivered,
        ),
      };
    }
    if (settlement.kind === "partial") {
      const kept = partialQueueEditLastCopy(settlement);
      return {
        ...carried,
        errorNotices: appendErrorNotice(
          carried.errorNotices,
          keptQueueEditSubmissionNotice(kept),
          delivered,
        ),
        lastCopyPrompts: recordLastCopyPrompt(carried.lastCopyPrompts, kept),
      };
    }
    const awarded = awardHandBackSlot(
      carried.failedSendRestoration,
      settlement.clientActionId,
      settlement,
      queueEditHandBackCopy(
        settlement.cause,
        settlement.hostReason,
        settlement.hostCode,
        settlement.worktreeIntent,
      ),
    );
    return {
      failedSendRestoration: awarded.failedSendRestoration,
      errorNotices:
        awarded.notice === null
          ? carried.errorNotices
          : appendErrorNotice(carried.errorNotices, awarded.notice, delivered),
      lastCopyPrompts: recordLastCopyPrompt(
        carried.lastCopyPrompts,
        awarded.lastCopy,
      ),
    };
  }, surfaces);
}

/**
 * One `actionAck` folded into the queue-edit records, with whatever that
 * settles laid over `surfaces` - the slices the ack's own arm already decided.
 */
function queueEditSurfacesForAck(
  state: ChatSessionState,
  frame: ChatActionAckFrame,
  surfaces: HandBackSurfaces,
  lineBreakNotices: WeakSet<ChatErrorNotice>,
): HandBackSurfaces & Pick<ChatSessionState, "queueEditRecords"> {
  // A steer refused for want of confirmation is not a failed submission: the
  // confirm dialog takes it over and sends it again, so the edit says nothing
  // about it - neither "not applied" nor that it went ahead.
  const fold =
    frame.status === "rejected" &&
    frame.code === QUEUE_STEER_RESTART_UNCONFIRMED_CODE
      ? foldQueueEditSteerAwaitingConfirmation(
          state.queueEditRecords,
          frame.clientActionId,
        )
      : foldQueueEditAck(state.queueEditRecords, {
          clientActionId: frame.clientActionId,
          status: frame.status,
          reason: frame.reason ?? null,
          code: frame.code ?? null,
        });
  return {
    queueEditRecords: fold.records,
    ...withQueueEditSettlements(
      surfaces,
      fold.settlements,
      state.deliveredNoticeActionIds,
      lineBreakNotices,
    ),
  };
}

/** A setup-failed hand-back releases only that message's local ownership. */
function restoredSendOwnership(
  state: ChatSessionState,
  messageId: string,
): Pick<
  ChatSessionState,
  "pendingTurn" | "pendingTurnEvidence" | "heldStop" | "drainingQueueItems"
> {
  return {
    // The composer now owns this failed send again. Retained action
    // metadata is correlation history, not an outstanding local turn.
    pendingTurn:
      state.pendingTurn?.messageId === messageId ? null : state.pendingTurn,
    pendingTurnEvidence:
      state.pendingTurnEvidence?.messageId === messageId
        ? null
        : state.pendingTurnEvidence,
    heldStop: state.heldStop?.messageId === messageId ? null : state.heldStop,
    drainingQueueItems: state.drainingQueueItems?.some(
      (item) => item.messageId === messageId,
    )
      ? state.drainingQueueItems.filter((item) => item.messageId !== messageId)
      : state.drainingQueueItems,
  };
}

/** A refused interrupt is recorded against its request; nothing else is. */
function refusedInterruptsAfterRejection(
  refused: ReadonlyArray<string>,
  pending: PendingChatAction | null,
): ReadonlyArray<string> {
  return pending?.action === "requestInterruptNow" &&
    pending.requestId !== undefined
    ? [...refused, pending.requestId]
    : refused;
}

/** Cancel success or a terminal send refusal discharges only its own Stop. */
function heldStopAfterActionAck(
  state: ChatSessionState,
  frame: ChatActionAckFrame,
): ChatSessionState["heldStop"] {
  const held = state.heldStop;
  if (
    frame.status === "accepted" &&
    held?.queueCancellation?.clientActionId === frame.clientActionId
  )
    return null;
  const accepted = Object.hasOwn(state.acceptedActions, frame.clientActionId)
    ? state.acceptedActions[frame.clientActionId]
    : null;
  const action =
    pendingActionForId(state.pendingActions, frame.clientActionId) ?? accepted;
  // Silent hash-only recovery intercepts its refusal before this ACK fold.
  if (
    frame.status === "rejected" &&
    action?.action === "send" &&
    action.messageId === held?.messageId
  )
    return null;
  return held;
}

/**
 * The records left once an accepted cancel has removed its row: a returned
 * edit that was still being watched for a late save has nothing to watch.
 */
function queueEditRecordsAfterCancelAck(
  records: QueueEditRecords,
  frame: ChatActionAckFrame,
  pending: PendingChatAction | null,
): QueueEditRecords {
  if (
    frame.status !== "accepted" ||
    pending === null ||
    pending.action !== "queueCancel" ||
    pending.queueItemId === null
  ) {
    return records;
  }
  return withoutReturnedQueueEditsForRow(records, pending.queueItemId);
}

/** What the host can be seen to hold, as the queue-edit accounting reads it. */
function queueEditEvidence(input: {
  readonly queue: OpenChatQueueState;
  readonly messages: ReadonlyArray<OpenMessage>;
}): QueueEditEvidence {
  return {
    queue: input.queue,
    messages: input.messages,
    settingsEqual: chatRunSettingsEqual,
    accountContextEqual: accountContextsEqual,
  };
}

/** No reconnect swept anything: the accounting is a review of old records. */
const NO_SWEPT_ACTION_IDS: ReadonlySet<string> = new Set();

/**
 * A handed-back edit must re-upload its bytes whatever it is sent as next, for
 * the reason a refused send must: the host was never shown to hold them. Both
 * documents are forgotten, because the frame's can name images the composer's
 * does not - an annotation crop is added on the way out.
 */
function forgetReturnedQueueEditBlobAcks(
  hostId: string,
  settlements: ReadonlyArray<QueueEditSettlement>,
): void {
  for (const settlement of settlements) {
    if (settlement.kind !== "content_returned") continue;
    forgetRefusedContentBlobAcks(hostId, settlement.restore.content);
    forgetRefusedContentBlobAcks(hostId, settlement.wireContent);
  }
}

/** No send has passed its display deadline - shared so the slice stays stable. */
const EMPTY_UNCONFIRMED_SEND_ACTION_IDS: ReadonlySet<string> = new Set();

/** The set minus one answered send; the same set when it never held it. */
function withoutUnconfirmedSend(
  ids: ReadonlySet<string>,
  clientActionId: string,
): ReadonlySet<string> {
  if (!ids.has(clientActionId)) return ids;
  const next = new Set(ids);
  next.delete(clientActionId);
  return next.size === 0 ? EMPTY_UNCONFIRMED_SEND_ACTION_IDS : next;
}

/**
 * The sends still unanswered past the display deadline: the recorded ids that
 * are STILL pending sends the host has not named. Filtered on read, so every path that settles a send
 * - ack, snapshot, turn-settled, withdrawal - clears its uncertainty without
 * each having to remember this slice.
 */
export function unconfirmedSendActionIdsOf(
  state: Pick<ChatSessionState, "unconfirmedSendActionIds" | "pendingActions">,
): ReadonlySet<string> {
  if (state.unconfirmedSendActionIds.size === 0) {
    return EMPTY_UNCONFIRMED_SEND_ACTION_IDS;
  }
  const live = [...state.unconfirmedSendActionIds].filter((clientActionId) => {
    const pending = pendingActionForId(state.pendingActions, clientActionId);
    // Still a pending send, and not one the host has since named through
    // `messageAccepted`: that frame can arrive while the ack never does.
    return (
      pending !== null &&
      pending.action === "send" &&
      !pending.messageConfirmedByHost
    );
  });
  return live.length === 0 ? EMPTY_UNCONFIRMED_SEND_ACTION_IDS : new Set(live);
}

/**
 * The client action ids still waiting for the host's answer: dispatched and
 * not acknowledged, or refused for bytes the host lacked and being retried.
 * A rejected action leaves both, and so does its queue echo.
 */
export function unansweredActionIds(
  pendingActions: ChatSessionState["pendingActions"],
  hashOnlyRecoveries: ChatSessionState["hashOnlyRecoveries"],
): ReadonlySet<string> {
  return new Set([
    ...Object.keys(pendingActions),
    ...Object.keys(hashOnlyRecoveries),
  ]);
}

/**
 * Settle the cancel restorations whose acks died with an old connection.
 *
 * Scoped to SWEPT ids only. An entry whose cancel is still pending on the
 * current epoch has an ack that can still arrive, and settling it here would
 * race the arm that actually knows the answer; the sweep is precisely the set
 * the fold has just declared unanswerable.
 *
 * The snapshot's queue is the verdict. Row gone - the host honoured the cancel
 * before the connection died, and the prompt is owed to the composer. Row still
 * there - the cancel never landed, the row is the user's to see and cancel
 * again, and handing a copy to the composer would fork it.
 */
function settleCancelRestorations(
  restorations: Readonly<Record<string, PendingCancelRestoration | undefined>>,
  sweptActionIds: ReadonlySet<string>,
  queue: OpenChatQueueState,
): {
  readonly settledActionIds: ReadonlySet<string>;
  readonly honoured: ReadonlyArray<{
    readonly clientActionId: string;
    readonly restore: ChatSendRestore;
  }>;
} {
  const settledActionIds = new Set<string>();
  const honoured: {
    readonly clientActionId: string;
    readonly restore: ChatSendRestore;
  }[] = [];
  for (const [clientActionId, entry] of Object.entries(restorations)) {
    if (entry === undefined || !sweptActionIds.has(clientActionId)) continue;
    settledActionIds.add(clientActionId);
    const rowStillQueued = queue.items.some(
      (item) => item.queueItemId === entry.queueItemId,
    );
    if (!rowStillQueued) {
      honoured.push({ clientActionId, restore: entry.restore });
    }
  }
  return { settledActionIds, honoured };
}

/** The map minus a settled set; unchanged when it held none of them. */
function withoutCancelRestorations(
  restorations: Readonly<Record<string, PendingCancelRestoration | undefined>>,
  settledActionIds: ReadonlySet<string>,
): Readonly<Record<string, PendingCancelRestoration | undefined>> {
  if (settledActionIds.size === 0) return restorations;
  return Object.fromEntries(
    Object.entries(restorations).filter(([id]) => !settledActionIds.has(id)),
  );
}

/** The map minus one spent entry; unchanged when it never held that id. */
function withoutCancelRestoration(
  restorations: Readonly<Record<string, PendingCancelRestoration | undefined>>,
  clientActionId: string,
): Readonly<Record<string, PendingCancelRestoration | undefined>> {
  if (restorations[clientActionId] === undefined) return restorations;
  return Object.fromEntries(
    Object.entries(restorations).filter(([id]) => id !== clientActionId),
  );
}

/**
 * The content a `queueCancel` owes the composer, or `null` when it owes
 * nothing.
 *
 * Non-null only when the row is a PROMPT still in the queue AND the setup card
 * window its message triggered has rolled up to `failed`. Both halves matter:
 *
 *  - a row whose setup is `creating` or `ready` is being cancelled for ordinary
 *    reasons, and today's silent removal is what the user is asking for;
 *  - a row with no window at all (the overwhelmingly common cancel) is not a
 *    provisioning casualty either.
 *
 * The LAST window for that message id, matching
 * `use-epic-create-seed-hold-driver`'s rule: a Retry opens a fresh window under
 * the same triggering id, and the live one is the answer - a row whose retry
 * succeeded must not read as failed off its first window.
 */
function setupFailedQueueRowRestore(
  state: ChatSessionState,
  epicId: string,
  chatId: string,
  queueItemId: string,
): ChatSendRestore | null {
  const row = state.queue.items.find(
    (item) => item.queueItemId === queueItemId,
  );
  if (row === undefined || row.kind !== "prompt") return null;
  // USER-AUTHORED ONLY. A queued prompt's payload is a union, and the agent
  // member is a message another agent sent into this chat over A2A - nobody
  // typed it here, so there is no composer draft it came from and none it can
  // go back to. Handing one to the composer would put words in the user's
  // mouth. (It also has no `browserAnnotations`: the restore contract needs
  // that field, which is itself the union telling us these are different
  // things.)
  if (row.message.kind !== "user") return null;
  const rows = buildSetupCardRows(
    state.events,
    { epicId, ownerId: chatId, ownerKind: "chat" },
    setupCardWindowsWithOwnedEvents(
      state.transcriptDerived?.setupCardWindows ?? EMPTY_SETUP_CARD_WINDOWS,
      chatId,
      state.transcriptWindow,
    ),
  );
  let window: SetupCardRow | null = null;
  for (const candidate of rows) {
    if (candidate.triggeringMessageId === row.messageId) window = candidate;
  }
  if (window === null || window.model.aggregate.state !== "failed") return null;
  return {
    content: row.message.content,
    browserAnnotations: row.message.browserAnnotations,
  };
}

/** See the identically-named constant in the seed-hold driver. */
const EMPTY_SETUP_CARD_WINDOWS: ReadonlyArray<SetupCardWindowIdentity> = [];

function hasCompleteLiveTranscript(
  state: ChatSessionState,
  connectionEpoch: number,
): boolean {
  return (
    state.snapshotLoaded &&
    state.transcriptBaselineEpoch === connectionEpoch &&
    state.connectionStatus === "open" &&
    state.access?.canAct === true &&
    (!isWindowedTranscript(state) ||
      (state.transcriptWindow.skeletonComplete &&
        !state.transcriptWindow.invalidated))
  );
}

function matchesResumedDraftTake(
  take: ChatDraftTakeProjection,
  scope: ChatDraftTakeProjection["scope"],
): boolean {
  return (
    take.resumed &&
    !take.returned &&
    !take.initialCreate &&
    take.scope.accountId === scope.accountId &&
    take.scope.hostId === scope.hostId &&
    take.scope.epicId === scope.epicId &&
    take.scope.chatId === scope.chatId
  );
}

function resumedSendMatches(
  state: ChatSessionState,
  messageId: string,
): boolean {
  if (isWindowedTranscript(state)) {
    const { skeleton } = state.transcriptWindow;
    const ordinal = skeletonOrdinalByRowId(skeleton).get(messageId);
    if (ordinal !== undefined && skeleton[ordinal]?.role === "user")
      return true;
  }
  return (
    state.messages.some(
      (message) => message.role === "user" && message.messageId === messageId,
    ) ||
    state.queue.items.some(
      (item) => item.kind === "prompt" && item.messageId === messageId,
    )
  );
}

function resumedQueueEditMatches(
  state: ChatSessionState,
  take: ChatDraftTakeProjection,
): boolean {
  const proof = take.queueEditProof;
  if (proof === undefined) return false;
  const { messageId, fingerprint } = proof;
  const submitted =
    fingerprint === undefined
      ? jsonContentRecordV100.schema.safeParse(
          parseMirroredDraftRow(take.submitted)?.content,
        )
      : null;
  const matches = (content: JsonContent): boolean =>
    fingerprint === undefined
      ? submitted?.success === true &&
        queueEditContentMatches(submitted.data, content)
      : queueEditHostContentFingerprint(content) === fingerprint;
  return (
    state.queue.items.some(
      (row) =>
        row.kind === "prompt" &&
        row.messageId === messageId &&
        matches(row.message.content),
    ) ||
    state.messages.some(
      (row) =>
        row.role === "user" &&
        row.messageId === messageId &&
        matches(row.message.content),
    )
  );
}

function pendingDraftTakeRunSettings(hostId: string): ChatRunSettings {
  const remembered = useComposerRunSettingsStore
    .getState()
    .getGlobalRunSettings(hostId);
  if (remembered !== null) return remembered;
  const defaults = useSettingsStore.getState();
  return buildChatRunSettings({
    selection: defaults.defaultSelection,
    permission: defaults.defaultPermission,
    reasoning: defaults.defaultReasoning,
    serviceTier: defaults.defaultServiceTier,
    ultracode: false,
  });
}

function pendingDraftTakeMessage(
  take: ChatDraftTakeProjection,
  settings: ChatRunSettings,
  lifetime: AccountWriteLifetime,
  connectionEpoch: number,
): {
  readonly pending: PendingChatAction;
  readonly user: PendingUserMessage;
} | null {
  const { scope, actionId, messageId, submitted } = take;
  const row = parseMirroredDraftRow(submitted);
  const content = jsonContentRecordV100.schema.safeParse(row?.content);
  if (!content.success) return null;
  const sender = { type: "user" as const, userId: scope.accountId };
  const accountContext = useAccountContextStore.getState().accountContext;
  const restore: ChatSendRestore = {
    content: content.data,
    browserAnnotations: parseBrowserAnnotationRecords(row?.browserAnnotations),
    draftDeliveries: [],
    lifetime,
  };
  const timestamp =
    typeof row?.lastTouchedAt === "number" ? row.lastTouchedAt : Date.now();
  const pending: PendingChatAction = {
    ...basicPending(actionId, "send"),
    resumedDraftTake: true,
    messageId,
    restore,
    sender,
    settings,
    accountContext,
    createdAt: timestamp,
    connectionEpoch,
  };
  const user: PendingUserMessage = {
    clientActionId: actionId,
    messageId,
    content: content.data,
    attachments: buildAttachmentsFromJSONContent(content.data),
    sender,
    settings,
    timestamp,
    restore,
    accountContext,
    deliveryPolicy: null,
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
  return { pending, user };
}

function basicPending(
  clientActionId: string,
  action: ChatOwnerActionFrame["kind"],
): PendingChatActionSeed {
  return {
    clientActionId,
    action,
    queueItemId: null,
    checkpointId: null,
    revertArtifacts: null,
    interviewBlockId: null,
    interviewDeliveryRetry: null,
    messageId: null,
    restore: null,
    sender: null,
    settings: null,
    sentContentHashes: null,
    restoreWorktreeIntent: null,
    displayWorktreeIntent: null,
    messageConfirmedByHost: false,
    accountContext: null,
    sentFromHostId: null,
    deliveryPolicy: null,
    hashOnlyRetry: false,
    wireContent: null,
    createdAt: Date.now(),
  };
}

/**
 * View projection for queue cancels whose durable host disposition is still
 * outstanding. The authoritative queue remains intact in store state, so a
 * rejection or reconnect sweep restores the row simply by removing the
 * pending action; an accepted action holds the projection across the
 * ack-before-queueChanged window.
 */
export function projectQueueWithPendingCancellations(
  queue: OpenChatQueueState,
  pendingActions: Readonly<Record<string, PendingChatAction>>,
  acceptedActions: Readonly<Record<string, AcceptedChatAction>>,
): OpenChatQueueState {
  const hiddenQueueItemIds = new Set(
    [
      ...Object.values(pendingActions),
      ...Object.values(acceptedActions),
    ].flatMap((action) =>
      action.action === "queueCancel" && action.queueItemId !== null
        ? [action.queueItemId]
        : [],
    ),
  );
  if (hiddenQueueItemIds.size === 0) return queue;
  const items = queue.items.filter(
    (item) => !hiddenQueueItemIds.has(item.queueItemId),
  );
  return items.length === queue.items.length ? queue : { ...queue, items };
}

/**
 * The worktree choice owned by the dispatch that most recently consumed this
 * chat's staging slot. This is a render-only bridge across the interval where
 * the picker choice has left staging but the host has not yet published the
 * replacement binding.
 *
 * The transcript message is the authoritative end of that interval: on an
 * ordered connection the host publishes the replacement binding before
 * `messageAccepted`, while queued sends do not enter the transcript until
 * their deferred worktree setup has completed. Accepted action records may be
 * retained after that point for recovery bookkeeping, so message presence is
 * also what prevents a retained record from masking later binding changes.
 */
export function dispatchedWorktreeIntentForDisplay(
  pendingActions: Readonly<Record<string, PendingChatAction>>,
  acceptedActions: Readonly<Record<string, AcceptedChatAction>>,
  clientActionId: string | null,
): WorktreeIntent | null {
  if (clientActionId === null) return null;
  let action: PendingChatAction | AcceptedChatAction | null = null;
  if (Object.hasOwn(pendingActions, clientActionId)) {
    action = pendingActions[clientActionId];
  } else if (Object.hasOwn(acceptedActions, clientActionId)) {
    action = acceptedActions[clientActionId];
  }
  return action?.displayWorktreeIntent ?? null;
}

export interface SeededWorktreeIntentDisplay {
  readonly intent: WorktreeIntent;
  /** The delivery is past `pending` and `preparing` without these landing. */
  readonly failed: boolean;
}

/**
 * The worktrees a seeded chat still owes, which the picker shows in place of
 * the placeholder binding a deferred `epic.create` opens against. Render-only,
 * like the dispatched overlay above.
 *
 * Whatever the delivery phase. The host keeps the intent until the worktree
 * lands or a send with its own choice discharges it, a withdrawal included,
 * because the obligation is the chat's. While the delivery is `pending` or
 * `preparing` the worktree is still being set up; after that it `failed`. A
 * failed folder still reads as a worktree, not as the placeholder's Local, so
 * picking Local for it is a change the next send carries.
 *
 * Per folder: an entry drops out once the binding has a worktree for its path,
 * so one landed folder never hides a sibling still owed. Other kinds are
 * skipped, because the placeholder binding already shows a local folder.
 */
export function seededWorktreeIntentForDisplay(
  delivery: ChatMessageDeliveryV169 | null,
  binding: WorktreeBinding | null,
): SeededWorktreeIntentDisplay | null {
  if (delivery === null || delivery.worktreeIntent === null) return null;
  const entries = delivery.worktreeIntent.entries.filter(
    (entry) =>
      entry.kind === "worktree" &&
      !(binding?.entries ?? []).some(
        (bound) =>
          bound.workspacePath === entry.workspacePath &&
          bound.mode === "worktree",
      ),
  );
  if (entries.length === 0) return null;
  const { phase } = delivery.state;
  return {
    intent: { entries },
    failed: phase !== "pending" && phase !== "preparing",
  };
}

const NO_FAILED_WORKTREE_PATHS: ReadonlyArray<string> = [];

/**
 * The folders the picker shows as a failed worktree: a failed seed's folders
 * that no dispatched entry re-targets, matching the merge order below. A
 * staged pick also wins its folder, which the picker applies itself.
 */
export function failedWorktreePathsForDisplay(
  seeded: SeededWorktreeIntentDisplay | null,
  dispatched: WorktreeIntent | null,
): ReadonlyArray<string> {
  if (seeded === null || !seeded.failed) return NO_FAILED_WORKTREE_PATHS;
  const retargeted = new Set(
    (dispatched?.entries ?? []).map((entry) => entry.workspacePath),
  );
  return seeded.intent.entries
    .map((entry) => entry.workspacePath)
    .filter((workspacePath) => !retargeted.has(workspacePath));
}

/**
 * The picker's in-flight overlay. Seeded entries come first because the picker
 * lets a later entry for the same path win, so a newer send that re-targets a
 * folder replaces the seed for that folder only. Returns a lone overlay as is,
 * which keeps its identity stable for the picker's memos.
 */
export function mergeWorktreeIntentsForDisplay(
  seeded: WorktreeIntent | null,
  dispatched: WorktreeIntent | null,
): WorktreeIntent | null {
  if (seeded === null) return dispatched;
  if (dispatched === null) return seeded;
  return { entries: [...seeded.entries, ...dispatched.entries] };
}

function releasePendingWorktreeIntentDisplayByMessageId(
  pendingActions: Readonly<Record<string, PendingChatAction>>,
  messageId: string,
): Readonly<Record<string, PendingChatAction>> {
  const pending = Object.values(pendingActions).find(
    (candidate) =>
      candidate.action === "send" &&
      candidate.messageId === messageId &&
      (!candidate.messageConfirmedByHost ||
        candidate.displayWorktreeIntent !== null),
  );
  if (pending === undefined) return pendingActions;
  return {
    ...pendingActions,
    [pending.clientActionId]: {
      ...pending,
      displayWorktreeIntent: null,
      messageConfirmedByHost: true,
    },
  };
}

// The client action id of an in-flight or accepted decision for
// `approvalId`, or null: the one decision that approval takes.
function existingApprovalActionId(
  state: ChatSessionState,
  approvalId: string,
): string | null {
  const action = [
    ...Object.values(state.pendingActions),
    ...Object.values(state.acceptedActions),
  ].find((candidate) => candidate.approvalId === approvalId);
  return action?.clientActionId ?? null;
}

/**
 * The client action id of an in-flight or accepted answer or decision to
 * `requestId`, or null: the one settlement that request takes. A card reads it
 * as its busy gate.
 */
export function existingRequestActionId(
  state: Pick<ChatSessionState, "pendingActions" | "acceptedActions">,
  requestId: string,
): string | null {
  const action = [
    ...Object.values(state.pendingActions),
    ...Object.values(state.acceptedActions),
  ].find(
    (candidate) =>
      candidate.requestId === requestId &&
      candidate.action !== "requestInterruptNow",
  );
  return action?.clientActionId ?? null;
}

/** The client action id of an interrupt for `requestId` still in flight. */
export function pendingRequestInterruptId(
  state: Pick<ChatSessionState, "pendingActions">,
  requestId: string,
): string | null {
  const action = Object.values(state.pendingActions).find(
    (candidate) =>
      candidate.requestId === requestId &&
      candidate.action === "requestInterruptNow",
  );
  return action?.clientActionId ?? null;
}

// The client action id of an in-flight (pending) or accepted-but-unresolved
// interview action for `blockId`, or null. Used both to refuse a duplicate
// dispatch and to derive the UI busy gate for that block's card.
function existingInterviewActionId(
  state: ChatSessionState,
  blockId: string,
): string | null {
  const pending = Object.values(state.pendingActions).find(
    (action) => action.interviewBlockId === blockId,
  );
  if (pending !== undefined) return pending.clientActionId;
  const accepted = Object.values(state.acceptedActions).find(
    (action) => action.interviewBlockId === blockId,
  );
  return accepted?.clientActionId ?? null;
}

function sameInterviewDeliveryRetryIdentity(
  left: InterviewDeliveryRetryIdentity,
  right: InterviewDeliveryRetryIdentity,
): boolean {
  return (
    left.blockId === right.blockId &&
    left.settlementId === right.settlementId &&
    left.deliveryId === right.deliveryId &&
    left.generation === right.generation
  );
}

// Delivery retry is deliberately independent of answer/skip's block-wide
// guard. A historical retry may only dedupe the exact settled outbox attempt.
function existingInterviewDeliveryRetryActionId(
  state: ChatSessionState,
  identity: InterviewDeliveryRetryIdentity,
): string | null {
  const actions = [
    ...Object.values(state.pendingActions),
    ...Object.values(state.acceptedActions),
  ];
  const existing = actions.find(
    (action) =>
      action.interviewDeliveryRetry !== null &&
      sameInterviewDeliveryRetryIdentity(
        action.interviewDeliveryRetry,
        identity,
      ),
  );
  return existing?.clientActionId ?? null;
}

// Drop every pending/accepted action targeting `blockId`'s interview. Called
// when the host authoritatively resolves the interview so a lingering
// accepted-but-unacked entry can never keep a later card gated. Returns the
// same reference when nothing matches so zustand skips a redundant notify.
function withoutInterviewActionsForBlock<
  T extends { readonly interviewBlockId: string | null },
>(
  actions: Readonly<Record<string, T>>,
  blockId: string,
): Readonly<Record<string, T>> {
  const entries = Object.entries(actions).filter(
    ([, action]) => action.interviewBlockId !== blockId,
  );
  if (entries.length === Object.keys(actions).length) return actions;
  return Object.fromEntries(entries);
}

function isCurrentRetryableInterviewDelivery(
  messages: ReadonlyArray<OpenMessage>,
  liveAssistantMessage: LiveAssistantMessage | null,
  identity: InterviewDeliveryRetryIdentity,
): boolean {
  const matchesBlock = (block: OpenContentBlock): boolean =>
    block.type === "interview" &&
    block.blockId === identity.blockId &&
    block.settlement?.settlementId === identity.settlementId &&
    block.delivery?.deliveryId === identity.deliveryId &&
    block.delivery.generation === identity.generation &&
    block.delivery.status === "failed" &&
    block.delivery.retryable;
  return (
    messages.some(
      (message) =>
        message.role === "assistant" && message.blocks.some(matchesBlock),
    ) ||
    (liveAssistantMessage?.blocks.some(matchesBlock) ?? false)
  );
}

// An accepted retry is not its own terminal state. The card's authoritative
// delivery projection is: any status, generation, or identity change retires
// the old action. A later retryable failure has a new generation and therefore
// renders a fresh Retry affordance instead of reviving a stale accepted id.
function withoutSupersededInterviewDeliveryRetryActions<
  T extends {
    readonly interviewDeliveryRetry: InterviewDeliveryRetryIdentity | null;
    readonly connectionEpoch: number;
  },
>(
  actions: Readonly<Record<string, T>>,
  messages: ReadonlyArray<OpenMessage>,
  liveAssistantMessage: LiveAssistantMessage | null,
  retireBeforeConnectionEpoch: number | null,
): Readonly<Record<string, T>> {
  const entries = Object.entries(actions).filter(
    ([, action]) =>
      action.interviewDeliveryRetry === null ||
      (retireBeforeConnectionEpoch !== null &&
      action.connectionEpoch < retireBeforeConnectionEpoch
        ? false
        : isCurrentRetryableInterviewDelivery(
            messages,
            liveAssistantMessage,
            action.interviewDeliveryRetry,
          )),
  );
  if (entries.length === Object.keys(actions).length) return actions;
  return Object.fromEntries(entries);
}

/**
 * Drops per-task background-stop entries whose stop frame's generic pending
 * was swept as stale (the frame/ack died with a dropped connection, so the
 * task will never terminate on its account). Keyed by the shared
 * `clientActionId` both records carry.
 */
function withoutBackgroundStopsForActions(
  pendingStops: Readonly<Record<string, string>>,
  sweptActionIds: ReadonlySet<string>,
): Readonly<Record<string, string>> {
  if (sweptActionIds.size === 0) return pendingStops;
  const entries = Object.entries(pendingStops).filter(
    ([, clientActionId]) => !sweptActionIds.has(clientActionId),
  );
  if (entries.length === Object.keys(pendingStops).length) {
    return pendingStops;
  }
  return Object.fromEntries(entries);
}

/**
 * Clears a frame-driven restore slot that a lost connection stranded: an
 * in-flight/progressing slot stamped on an older connection than the
 * authoritative snapshot would otherwise show "restoring" forever, because
 * its `restoreCompleted` died with the dropped stream. A restore that is
 * genuinely still running re-surfaces at its `restoreCompleted` (which sets
 * the slot unconditionally); progress frames only refine an existing slot,
 * so intermediate progress after the clear is not re-shown - an accepted
 * trade-off against the forever-spinner.
 */
function sweepStaleRestoreSlot(
  slot: ChatRestoreSlot | null,
  connectionEpoch: number,
): ChatRestoreSlot | null {
  if (slot === null || slot.kind === "completed") return slot;
  return slot.connectionEpoch < connectionEpoch ? null : slot;
}

function pendingActionForId(
  pendingActions: Readonly<Record<string, PendingChatAction>>,
  clientActionId: string,
): PendingChatAction | null {
  if (!Object.hasOwn(pendingActions, clientActionId)) return null;
  return pendingActions[clientActionId];
}

// The `taskId` whose in-flight stop carries `clientActionId`, or null. Used by
// the ack handler to clear the right per-item pending entry.
function backgroundStopTaskIdForActionId(
  pendingBackgroundStops: Readonly<Record<string, string>>,
  clientActionId: string,
): string | null {
  for (const taskId of Object.keys(pendingBackgroundStops)) {
    if (pendingBackgroundStops[taskId] === clientActionId) return taskId;
  }
  return null;
}

function reconcileBackgroundStopAck(
  state: ChatSessionState,
  frame: ChatActionAckFrame,
): {
  readonly pendingStops: Readonly<Record<string, string>>;
  readonly pendingStopAll: ChatSessionState["pendingBackgroundStopAll"];
} {
  // A stop stays "in flight" until the host running-only list drops the item(s),
  // so accepted acks keep disabled state tied to stream truth instead of ack
  // timing. Rejected acks clear only the failed request's pending state.
  const ackTaskId = backgroundStopTaskIdForActionId(
    state.pendingBackgroundStops,
    frame.clientActionId,
  );
  const stopAllAcked =
    state.pendingBackgroundStopAll?.clientActionId === frame.clientActionId;
  const basePendingStops =
    ackTaskId !== null && frame.status === "rejected"
      ? withoutRecordKey(state.pendingBackgroundStops, ackTaskId)
      : state.pendingBackgroundStops;
  const pendingStops = stopAllAcked
    ? withBackgroundStopTaskIds(
        basePendingStops,
        frame.backgroundStopTaskIds,
        frame.clientActionId,
      )
    : basePendingStops;
  return {
    pendingStops,
    pendingStopAll: stopAllAcked ? null : state.pendingBackgroundStopAll,
  };
}

const MISSING_ATTACHMENT_BYTES_CODE = "MISSING_ATTACHMENT_BYTES";

/**
 * How long after a retry dispatches its predecessor's follow-up notice is
 * still swallowed. Generous relative to the host's ack-then-notice gap (one
 * awaited event append) and short relative to anything a user would connect to
 * a later action.
 */
export const POST_DISPATCH_NOTICE_SUPPRESSION_MS = 10_000;

/** `withoutRecordKey` for a record of any value type. */
function withoutRecordKeyGeneric<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!Object.hasOwn(record, key)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * True while an AUTH IDENTITY teardown is disposing sessions.
 *
 * The durable handoff must never cross accounts. A handed-off prompt becomes a
 * closed start-page draft in the Drafts control, and the landing draft store is
 * per WINDOW rather than per account, so a draft installed during a sign-out or
 * user-switch is a draft the NEXT person to sign in opens and finds - with its
 * images rooted in their landing partition. That is precisely
 * what `EpicSessionLifecycleBridge` exists to prevent - it already dismisses
 * the retained-draft TOAST on this boundary for the same reason, and the
 * handoff quietly inverted that policy by writing the same text somewhere
 * durable instead.
 *
 * It is also worse than a race with the sign-out wipe: the handoff is
 * fire-and-forget and resolves images first, so its install lands SECONDS after
 * disposal - after a wipe has run, into the store the next identity will use.
 *
 * So on this boundary the prompt is DROPPED, matching the bridge's existing
 * policy for the toast. The disposal is TOLD this by
 * {@link disposingForIdentityTeardown} rather than inferring it: a store
 * cannot tell "this tab closed" from "the account went away" by looking at
 * itself, and guessing wrong in one direction loses a prompt while guessing
 * wrong in the other leaks one.
 */
let identityTeardownInProgress = false;

/**
 * Bumped by every identity teardown. A handoff stamps this before its first
 * await and re-checks it synchronously at the install boundary.
 *
 * The boolean above is a START-TIME question and cannot answer a LIFETIME one.
 * An ordinary disposal - a closed tab - begins a capture and leaves the
 * registry; the user then signs out while that image read is still pending.
 * The wrapped teardown cannot reach an in-flight job it never knew about, the
 * flag is back to `false` by the time the read returns, and the install puts
 * the previous account's prompt into the next one's drafts list. The flag
 * is necessary (it stops a teardown's OWN disposals from stashing) and it is
 * not sufficient.
 *
 * Modelled on `OpenEpicSessionRegistry.disposalGeneration`, which exists for
 * exactly this: an async tail learning that the world it was retaining into is
 * gone.
 */
let identityGeneration = 0;

/**
 * Run an auth-identity teardown with the cross-account handoff suppressed.
 *
 * Wraps the WHOLE teardown, not just the chat registry's own `disposeAll`,
 * because a chat session can also be disposed transitively by an epic session
 * going down in the same transition.
 */
export function disposingForIdentityTeardown(run: () => void): void {
  // Bumped FIRST, so a capture already in flight is stale before any of the
  // teardown below runs.
  identityGeneration += 1;
  // The closed chats' skeletons belong to the identity that is leaving.
  forgetAllSkeletonsForResume();
  // Bumping it is now enough on its own. The handoff's last step is a
  // synchronous `installLandingDraft` guarded by a re-check of this same
  // generation, so there is no open transaction between the sample and the
  // effect for a "stop what is running" call to roll back - which is what the
  // retired prompt stash's awaited multi-step write needed.
  identityTeardownInProgress = true;
  try {
    run();
  } finally {
    identityTeardownInProgress = false;
  }
}

/**
 * What `sendMessage` takes. NAMED because three consumers had hand-typed their
 * own copy of it - `useChatActions`, its test's store fake, and the composer
 * submit hook's local slice - and a copy is only correct until this one moves.
 * The last time it did, a copy that had drifted stayed green under compile and
 * went red only when someone ran the file.
 */
export interface SendChatSessionMessageInput {
  readonly content: SendableContent;
  readonly sender: UserMessageSender;
  readonly settings: ChatRunSettings;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  /**
   * The composer's document, handed back if the send fails. `null` for a send
   * that is not the composer's (a person's reaction): it carries no copy to
   * hand back, and it neither takes nor waits on the worktree pick staged for
   * the composer's next message.
   */
  readonly restore: ChatSendRestore | null;
}

/**
 * A refused hash-only send that this client is quietly recovering, held in the
 * store for exactly as long as the recovery runs.
 *
 * It exists because the recovery has an await in the middle of it, and during
 * that await the send must still be SOMETHING. The first version kept it only
 * in an async closure, which meant that for the length of a byte resolution the
 * prompt had no pending action, no queue row, no restoration slot and - for a
 * QUEUED send, which never gets an optimistic echo - no presence at all. A
 * reconnect in that window lost the message outright, and the GC root collector
 * (which walks pending actions, pending users and the restoration slot) could
 * release the very bytes the retry was waiting for.
 *
 * So this is custody: the store owns the send until the retry is dispatched or
 * it is handed back. Everything `sendMessage` would otherwise re-read from
 * ambient state at dispatch time is frozen here instead, because the ambient
 * values belong to whatever the user is doing NOW, not to this send.
 */
function draftWriteStillCurrent(lifetime: AccountWriteLifetime): boolean {
  const clear = currentDesktopClearRevision();
  return (
    (clear === null || clear === lifetime.clearRevision) &&
    accountWriteLifetimeCurrent(lifetime)
  );
}

interface HashOnlyRecoveryState {
  readonly sentAt: number;
  readonly lifetime: AccountWriteLifetime;
  /** The settled action this replaces, still owning its queue row until dispatch. */
  readonly clientActionId: string;
  /** Reused by the retry, so the optimistic transcript row never moves. */
  readonly messageId: string;
  /** What was actually SENT - not `restore.content`. See `PendingChatAction.wireContent`. */
  readonly wireContent: JsonContent;
  /** The composer's own document, for a hand-back. */
  readonly restore: ChatSendRestore;
  readonly sender: UserMessageSender;
  readonly settings: ChatRunSettings;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  /**
   * The worktree pick THIS send was made under. Frozen because the staging slot
   * is shared and mutable: a user staging a new workspace mid-recovery would
   * otherwise have this older prompt consume it.
   */
  readonly worktreeIntent: PendingChatAction["restoreWorktreeIntent"];
  /** The account context this send was made under, frozen for the same reason. */
  readonly accountContext: AccountContext;
  /**
   * The machine this send named as its sender, frozen for the same reason
   * again - see {@link PendingChatAction.sentFromHostId} for why the local
   * identity is not a constant.
   */
  readonly sentFromHostId: string | null;
  /** The optimistic echo to re-register with the retry, or `null` for a queued send. */
  readonly pendingUserMessage: PendingUserMessage | null;
  /**
   * Whether the original send painted an optimistic QUEUE row - the queued
   * send's equivalent of the transcript echo, and for those sends the only
   * thing the user can see. Recorded rather than re-derived so the retry
   * reproduces what the original actually did, instead of asking the live
   * state (which has had a whole recovery to change its mind).
   */
  readonly hadOptimisticQueueRow: boolean;
  /** The host's reason, kept for the hand-back if recovery never dispatches. */
  readonly reason: string;
}

/** A prompt that would be destroyed by teardown, and what to say about it. */
interface UnrecordedPrompt extends ChatSendRestore {
  readonly clientActionId: string;
  /**
   * Already account-qualified by whoever produced it, in the NOT-handed-back
   * wording: every one of these is going to the stash rather than back to a
   * composer, so each needs its worktree named and a re-pick asked for.
   */
  readonly reason: string;
  readonly reasonIsRemovedProfile: boolean;
}

/**
 * EVERY prompt a disposing store still owns, deduplicated by action id.
 *
 * Plural because `holdsUnrecordedPrompt` is: a session is held back from
 * eviction for five distinct states, and a handoff covering fewer of them
 * leaves the registry refusing to dispose for a reason the handoff cannot
 * discharge - which is the deferral cap arriving and destroying it anyway.
 *
 * `displaced` are the abandonment losers: prompts that could not take the
 * single restoration slot and exist only inside a notice's text.
 */
function unrecordedPromptSources(sources: {
  readonly restoration: FailedSendRestorationState | null;
  readonly actions: ReadonlyArray<PendingChatAction>;
  readonly lastCopies: ReadonlyArray<UnrecoverableSendPrompt>;
  readonly queueEdits: ReadonlyArray<QueueEditRecord>;
  readonly accountForRetry: (action: PendingChatAction) => string;
  /** What the chat is called: "bot", "thread" or "agent". */
  readonly chatNoun: string;
}): ReadonlyArray<UnrecordedPrompt> {
  const { restoration, actions, lastCopies, queueEdits, accountForRetry } =
    sources;
  const noun = sources.chatNoun;
  const byAction = new Map<string, UnrecordedPrompt>();
  if (restoration !== null) {
    byAction.set(restoration.clientActionId, {
      ...restoration,
      // The DISPLACED variant, not `reason`. The prompt is going to the stash,
      // not back to a composer with its binding, so the reader needs the
      // worktree named and a re-pick asked for - which is exactly what the
      // handed-back wording omits. Using `reason` here stashed a prompt whose
      // workspace was never stated while `displacedReason`, which said it,
      // sat unused on the same record.
      reason: restoration.displacedReason,
      reasonIsRemovedProfile: restoration.reasonIsRemovedProfile,
    });
  }
  for (const action of actions) {
    if (!action.hashOnlyRetry || action.restore === null) continue;
    if (byAction.has(action.clientActionId)) continue;
    byAction.set(action.clientActionId, {
      clientActionId: action.clientActionId,
      ...action.restore,
      // Nothing composed an account for an in-flight retry, so one is built
      // here from the action's own frozen values - every staged entry, its
      // branch and its worktree ref, not just a primary workspace path.
      reason: `The ${noun} closed before the host confirmed this message.${accountForRetry(action)}`,
      reasonIsRemovedProfile: false,
    });
  }
  for (const prompt of lastCopies) {
    const current = byAction.get(prompt.clientActionId);
    byAction.set(prompt.clientActionId, { ...prompt, ...current });
  }
  for (const record of queueEdits) {
    if (byAction.has(record.editActionId)) continue;
    byAction.set(record.editActionId, {
      clientActionId: record.editActionId,
      ...record.restore,
      reason: queueEditHandoffReason(record, noun),
      // The app's own sentence; it carries no computer reason.
      reasonIsRemovedProfile: false,
    });
  }
  return [...byAction.values()];
}

/**
 * The digests this action asked the host to resolve from its own store - the
 * ones a `MISSING_ATTACHMENT_BYTES` refusal is actually ABOUT.
 *
 * Two shapes, because the two actions that can send bare keep their document in
 * different places. A `send` freezes the whole prompt in `restore`, so the set
 * is read off that document. An `editUserMessage` has no `restore` at all - it
 * re-opens its own editor rather than handing anything back - so the hashes are
 * recorded at dispatch instead (`sentContentHashes`), which is the only trace
 * of what that edit put on the wire.
 *
 * Empty for everything else, which is what keeps the marking below scoped to
 * the two actions that can earn it.
 */
function refusedHashOnlyDigests(
  pending: PendingChatAction,
): ReadonlyArray<string> {
  if (pending.action === "send") {
    return pending.restore === null
      ? []
      : hashOnlyImageHashes(pending.restore.content);
  }
  if (pending.action === "editUserMessage") {
    return pending.sentContentHashes ?? [];
  }
  return [];
}

/**
 * Whether this rejection is a hash-only refusal this client should quietly fix,
 * and what to re-inline if so.
 *
 * Returns `null` for every rejection that is not one - a different code, an
 * action that cannot send bare, a record with no frozen content to retry, or a
 * refusal whose cause says retrying would change nothing. Those all fall
 * through to the loud path unchanged.
 *
 * The `unsupported-format` marking happens HERE rather than on the loud path,
 * because it must happen whether or not anything is retried: the point of the
 * mark is that the node stops travelling bare from now on.
 *
 * ## The two halves divide at the decision, not at the door
 *
 * MARKING runs for `send` AND `editUserMessage`; the silent inline RETRY is
 * send-only. Gating the whole function on `send` is what made a refused edit
 * permanent: the edit path became hash-only, so an `unsupported-format` refusal
 * of an edit reached nothing that could record the verdict, and every later
 * edit of that message sent the same undecodable digest bare and was refused
 * identically, with no way out but reloading the window.
 *
 * The retry stays send-only deliberately, and not for symmetry: re-sending a
 * send's bytes inline replays a message the host never recorded, while
 * re-sending an EDIT inline would silently rewrite a message the user is
 * looking at. A refused edit is the user's to decide about, so it surfaces.
 */
function hashOnlyRetryForRejection(
  frame: ChatActionAckFrame,
  pending: PendingChatAction,
  hostId: string,
): HashOnlyRecoveryState | null {
  if (frame.code !== MISSING_ATTACHMENT_BYTES_CODE) return null;
  const decision = decideDraftImageRefusal({
    cause: refusalCauseOf(frame),
    hashOnlyHashes: refusedHashOnlyDigests(pending),
    alreadyRetried: pending.hashOnlyRetry,
  });
  if (decision.kind === "surface") {
    for (const hash of decision.unbridgeable) {
      markDraftBlobUnbridgeable(hostId, hash);
    }
    return null;
  }
  // Past the marking, and therefore into the SILENT half. Everything below
  // rebuilds and re-dispatches the message, which only a `send` may do - and an
  // edit reaching here has consumed no `hashOnlyRetry`, because nothing has
  // been retried and the flag is only ever stamped on a retry's own record.
  if (pending.action !== "send") return null;
  const restore = pending.restore;
  const messageId = pending.messageId;
  if (restore === null || messageId === null) return null;
  // The memo said this host held these digests and it does not. Drop those
  // claims BEFORE the re-inline, so the resolver actually goes looking for
  // bytes instead of the gate trusting the same wrong answer on the way out.
  invalidateDraftBlobConfirmations(hostId, decision.hashes);
  const { sender, settings, wireContent, accountContext } = pending;
  // A send always has all four. Bailing rather than defaulting: a retry that
  // invented a sender, settings, an account context or a document would be a
  // different message from the one the user sent.
  if (
    sender === null ||
    settings === null ||
    wireContent === null ||
    accountContext === null ||
    pending.worktreeWriteLifetime === undefined
  ) {
    return null;
  }
  return {
    clientActionId: frame.clientActionId,
    sentAt: pending.createdAt,
    lifetime: pending.worktreeWriteLifetime,
    messageId,
    wireContent,
    restore,
    sender,
    settings,
    // `auto` where the record kept none: a retry must still be delivered, and
    // a steer/queue policy only ever narrows delivery, so this cannot make the
    // retry more intrusive than the send it replaces.
    deliveryPolicy: pending.deliveryPolicy ?? "auto",
    worktreeIntent: pending.restoreWorktreeIntent,
    accountContext,
    sentFromHostId: pending.sentFromHostId,
    // All three filled in by the caller, which is the only place that can see
    // the live presentation this send currently has, and the staging key its
    // sweep evidence is recorded under.
    pendingUserMessage: null,
    hadOptimisticQueueRow: false,
    reason: frame.reason ?? "The host could not attach the image.",
  };
}

/** The 1.12 typed cause, or `null` on a session that strips it. */
function refusalCauseOf(
  frame: ChatActionAckFrame,
): DraftImageRefusalCause | null {
  const cause: unknown = (frame as { readonly cause?: unknown }).cause;
  if (
    cause === "unsupported-format" ||
    cause === "too-large" ||
    cause === "not-on-host"
  ) {
    return cause;
  }
  return null;
}

/**
 * The ack that mints, refuses, or does not concern a grace-hold lease.
 *
 * The token rides the ACK rather than a frame of its own so the lease and the
 * acceptance are one message - a token delivered separately could arrive after
 * the client had given up on the hold - which makes this the only place in the
 * renderer that can see it.
 *
 * `status: "rejected"` becomes `refused` rather than `null`, deliberately. The
 * menu has to tell "the host declined this hold" from "no hold was ever asked
 * for": the first puts "Couldn't pause the countdown." on the chooser's footer
 * - no cause, since a refusal proves no advancement - the second is the
 * ordinary closed state, and collapsing them would make a refusal look like a
 * menu that simply never opened.
 */
function reconcileFallbackChoiceAck(
  lease: ChatSessionState["fallbackChoiceLease"],
  frame: ChatActionAckFrame,
): ChatSessionState["fallbackChoiceLease"] {
  if (lease === null) return null;
  if (lease.clientActionId !== frame.clientActionId) return lease;
  if (frame.status !== "accepted" || frame.token === null) {
    // An accepted hold with no token is a host that took the freeze and minted
    // nothing - treated as a refusal, because a pick with no token to present
    // is `choice_lease_stale` at the verb and the menu is better off closing
    // here than offering rows that cannot be chosen.
    //
    // A refusal ends a pending release OBLIGATION too, and by discharging it
    // rather than deferring it: there is no token, so there is nothing to hand
    // back, and the surface that would have read the refusal has already
    // closed. Dropping the slot outright leaves the next open unblocked.
    return lease.releaseRequested
      ? null
      : { ...lease, token: null, status: "refused" };
  }
  return { ...lease, token: frame.token, status: "held" };
}

/**
 * The lease slot after an AUTHORITATIVE frame (snapshot or turn-state).
 *
 * Two facts end a lease, and a snapshot arriving is neither of them.
 *
 * **The connection went away.** Subscriber detach resumes the frozen remainder
 * host-side, so a lease minted on an older connection names a hold that no
 * longer exists. `connectionEpoch` moves only when the client is actually gone
 * (`closeStreamClient`, and a `reconnecting`/`closed` status) - never on a
 * resnapshot, which the host answers without replacing the subscriber, and
 * never on the sibling-count snapshot it broadcasts to every chat mid-switch.
 * Clearing on every snapshot treated all three as a detach and threw away
 * proof of a lease the host was still holding.
 *
 * **The traversal ended or moved past the window.** The DTO is the host's own
 * account of it: absent means settled, a different `traversalId` means this one
 * is over, and any state but `hold`/`choosing` means the window has been spent
 * or committed. Applied on the turn-state path as well as the snapshot path,
 * because the settle usually arrives as a turn-state frame - which previously
 * did not touch the slot at all, leaving a dead lease standing.
 *
 * TWO call sites is the COMPLETE set, and the windowed line is not a missing
 * third: `adaptWindowedSnapshot` turns a windowed frame into a
 * `ChatSnapshotFrame` and hands it to the same `applyAuthoritativeSnapshot`,
 * so that line is already covered. A call added on the windowed path would run
 * the rule twice on one frame.
 */
function reconcileFallbackChoiceLeaseWithFrame(
  lease: ChatSessionState["fallbackChoiceLease"],
  pendingFallback: PendingFallback | undefined,
  connectionEpoch: number,
): ChatSessionState["fallbackChoiceLease"] {
  if (lease === null) return null;
  if (lease.connectionEpoch !== connectionEpoch) return null;
  if (pendingFallback === undefined) return null;
  if (pendingFallback.traversalId !== lease.traversalId) return null;
  if (
    pendingFallback.state !== "hold" &&
    pendingFallback.state !== "choosing"
  ) {
    return null;
  }
  return lease;
}

function reconcileSessionStopAck(
  sessionStop: ChatSessionState["pendingBackgroundSessionStop"],
  frame: ChatActionAckFrame,
  turnActive: boolean,
): ChatSessionState["pendingBackgroundSessionStop"] {
  if (sessionStop === null) return null;
  if (sessionStop.clientActionId !== frame.clientActionId) return sessionStop;
  if (!sessionStop.awaitingTurnEnd) {
    // Phase two (the session-stop frame itself): either verdict ends the
    // in-flight state - on accept the panel empties via the host's broadcast,
    // on reject the generic errorNotice carries the host's reason.
    return null;
  }
  // Phase one (the turn stop). Accepted: keep waiting for the settled frame.
  // Rejected with the turn genuinely still running: the escalation is dead,
  // release it so Stop all re-enables. Rejected because the turn already
  // ended on its own (the NO_ACTIVE_TURN race): keep the slot - the
  // state-based dispatch that runs after every ack advances it to phase two.
  if (frame.status === "accepted") return sessionStop;
  return turnActive ? null : sessionStop;
}

function withoutRecordKey(
  record: Readonly<Record<string, string>>,
  key: string,
): Readonly<Record<string, string>> {
  if (!Object.hasOwn(record, key)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function withBackgroundStopTaskIds(
  record: Readonly<Record<string, string>>,
  taskIds: ReadonlyArray<string>,
  clientActionId: string,
): Readonly<Record<string, string>> {
  if (taskIds.length === 0) return record;
  return {
    ...record,
    ...Object.fromEntries(taskIds.map((taskId) => [taskId, clientActionId])),
  };
}

// Keep only the per-item stops whose task is still in the host's running-only
// list; a task that has left the list reached its terminal and is no longer
// stopping. Returns the same reference when nothing changes so zustand skips a
// redundant notification.
function reconcileBackgroundStops(
  pendingBackgroundStops: Readonly<Record<string, string>>,
  items: ReadonlyArray<BackgroundItem> | undefined,
): Readonly<Record<string, string>> {
  const taskIds = Object.keys(pendingBackgroundStops);
  if (taskIds.length === 0) return pendingBackgroundStops;
  const running =
    items === undefined ? null : new Set(items.map((i) => i.taskId));
  const kept = taskIds.filter(
    (taskId) => running !== null && running.has(taskId),
  );
  if (kept.length === taskIds.length) return pendingBackgroundStops;
  return Object.fromEntries(
    kept.map((taskId) => [taskId, pendingBackgroundStops[taskId]]),
  );
}

// The stop-all flag clears once the running list has fully drained (or the
// provider stopped reporting one); otherwise it persists until its ack.
function reconcileBackgroundStopAll(
  pendingBackgroundStopAll: {
    readonly clientActionId: string;
    readonly taskIds: ReadonlySet<string>;
  } | null,
  items: ReadonlyArray<BackgroundItem> | undefined,
): {
  readonly clientActionId: string;
  readonly taskIds: ReadonlySet<string>;
} | null {
  if (pendingBackgroundStopAll === null) return null;
  if (items === undefined || items.length === 0) return null;
  const running = new Set(items.map((item) => item.taskId));
  const covered = Array.from(pendingBackgroundStopAll.taskIds).filter(
    (taskId) => running.has(taskId),
  );
  if (covered.length === 0) return null;
  if (covered.length === pendingBackgroundStopAll.taskIds.size) {
    return pendingBackgroundStopAll;
  }
  return {
    clientActionId: pendingBackgroundStopAll.clientActionId,
    taskIds: new Set(covered),
  };
}

/**
 * Retract this host's blob acks for content a host refusal has just handed
 * back, so the resend re-uploads instead of shipping the same dead hashes.
 *
 * WHY THIS EXISTS. `confirmedBlobsByHost` records that a host acked a digest,
 * and the submit path skips the upload for anything it holds. The host's
 * staging tier sweeps on quota and idle age, so an entry can outlive the bytes.
 * That is not one lost message but a cycle with no exit: the refusal hands the
 * prompt back, the prompt carries the same hashes, the memo still says
 * confirmed, and the resend uploads nothing and is refused again. This call is
 * the exit.
 *
 * WHERE IT BELONGS - the class, enumerated by "returns refused content to the
 * composer" rather than by any one function name, because the first version of
 * this fix sat on the wrong door and its test passed by calling that door
 * directly:
 *
 *  1. THE LIVE SEND, and the only arm a `MISSING_ATTACHMENT_BYTES` refusal
 *     actually reaches. The host rejects the send FRAME
 *     (`chat-session-manager.ts:~24774`, `eventType: "send.failed"`); the
 *     renderer sees it in `onActionAck`, `rejectionRestoration` puts the
 *     content in `failedSendRestoration`, and the handoff driver hands it to
 *     the composer. Called from that rejection branch.
 *  2. THE SETUP-GATING RESTORE (`takeSetupFailedRestoration`), driven ONLY by
 *     `setup.failed` / `setup.cancelled`
 *     (`RESTORABLE_SETUP_INTERRUPTION_EVENT_TYPES`). No missing-bytes refusal
 *     emits either - both host sites emit `send.failed` - so this one is
 *     defensive: it restores hash-carrying content, and a resend of it would
 *     meet the same memo.
 *  3. THE QUEUED DRAIN is still not in this class, but it is no longer an open
 *     gap - it is answered somewhere else, and the reason is that it is not a
 *     RESTORE at all. `failQueuedPromptPreparation`
 *     (`chat-session-manager.ts:~25041`) writes a `send.failed` row and PAUSES
 *     the queue with the item retained: nothing is handed back to the composer,
 *     so there is no restore arm here to hang a retraction on. What closes it is
 *     `use-queued-prompt-blob-repair.ts` over `queued-prompt-blob-repair.ts`,
 *     which reads that durable row's typed metadata, retracts these same acks
 *     through {@link invalidateDraftBlobConfirmations}, re-uploads the named
 *     hashes and resumes the queue. It calls
 *     {@link invalidateDraftBlobConfirmations} directly rather than this helper
 *     because it is handed the missing HASHES by the host and has no restored
 *     document to walk.
 *  4. CANCELLING A SETUP-FAILED QUEUED ROW, which IS a restore and so belongs
 *     in this class (see {@link ChatSessionState.pendingCancelRestorations}).
 *     The accepted `queueCancel` hands the row's prompt to the composer, so its
 *     hashes are retracted exactly as a refused send's are. Arms 3 and 4 are
 *     the two answers a queued row can get, and they divide by what each hands
 *     back: arm 3 REPAIRS a row the user is keeping - it stays queued, the
 *     bytes are re-uploaded under it and the drain resumes - while this arm
 *     answers the user ABANDONING one, so the row goes and its content returns
 *     to the composer as the only copy left.
 *  5. A WITHDRAWN OPENING (`settleMessageDeliveryRestoration`). The host hands the
 *     prompt back through its delivery view, and it can withdraw one for bytes
 *     it no longer holds (`missingHashes`). Retracted over the whole document
 *     rather than those hashes alone, by the asymmetry below: the view's code is
 *     not parsed here either.
 *
 * EVERY refusal reaching arm 1, not only the missing-bytes code: nothing in the
 * renderer parses that code, and the two errors are not symmetric - an
 * over-forget costs one re-upload of bytes this window still holds, an
 * under-forget costs the loop above. Deliberately NOT called from the
 * connection-death restore paths in `chat-queue-reconciler.ts`: a dropped
 * socket is not the host retracting anything, and forgetting there would make
 * every reconnect-restored send re-upload.
 *
 * EVERY hash the document names, not only the ones it currently carries bare.
 * `blobHashesFromContent` is the wider of the two readings and the right one
 * HERE, by that same asymmetry: a node that still holds inline bytes today can
 * lose them to a reconcile sweep and be sent bare tomorrow, and it would then
 * consult exactly the ack this retraction failed to drop. The narrow reading
 * (`hashOnlyImageHashes`) belongs to the MARKING decision, where over-reach
 * would declare a digest undecodable that was never sent bare at all.
 */
function forgetRefusedContentBlobAcks(
  hostId: string,
  content: JsonContent,
): void {
  invalidateDraftBlobConfirmations(hostId, blobHashesFromContent(content));
}

/**
 * The restore copy `setup.failed` hands back for `messageId`, and every slot
 * holding it. `null` while a desktop take still holds its custody: the
 * rejection that settles the take needs this send's restore copy and action
 * id to hand the draft back through main. A send with no restore copy (a
 * person's reaction) was never the composer's, so nothing of it goes back.
 */
function setupFailedRestorationMatch(
  state: Pick<
    ChatSessionState,
    "pendingUserMessages" | "pendingActions" | "acceptedActions"
  >,
  messageId: string,
) {
  if (setupFailedRestorationAwaitsCustody(state, messageId)) return null;
  const pendingUserMatch = state.pendingUserMessages.find(
    (message) => message.messageId === messageId && message.restore !== null,
  );
  const pendingActionMatch = findRestorableSendByMessageId(
    Object.values(state.pendingActions),
    messageId,
  );
  const acceptedActionMatch = findRestorableSendByMessageId(
    Object.values(state.acceptedActions),
    messageId,
  );
  const restored =
    pendingUserMatch?.content ??
    pendingActionMatch?.content ??
    acceptedActionMatch?.content ??
    null;
  return restored === null
    ? null
    : { restored, pendingUserMatch, pendingActionMatch, acceptedActionMatch };
}

/** A draft main took for a send, as a copy the user can take back. */
function submittedSendCopy(
  actionId: string,
  submitted: string,
  lifetime: AccountWriteLifetime,
): UnrecoverableSend | null {
  const draft = parseMirroredDraftRow(submitted);
  const content = jsonContentRecordV100.schema.safeParse(draft?.content);
  if (!content.success) return null;
  return {
    clientActionId: actionId,
    content: content.data,
    browserAnnotations: parseBrowserAnnotationRecords(
      draft?.browserAnnotations,
    ),
    circumstance: "A message was not confirmed after reconnect",
    reasonIsRemovedProfile: false,
    account: EMPTY_DEAD_SEND_ACCOUNT,
    lifetime,
  };
}

/**
 * Whether a send of `messageId` still waits on the desktop to settle the draft
 * it took. Its restore copy records a take (`draftDeliveries`, an empty list
 * included), and the host has not confirmed the message: `messageAccepted`, or
 * another confirmation door for an accepted record. An accepted `actionAck`
 * only says the host received the frame. While this holds, a setup failure
 * does not restore the send. The rejection or reconcile that settles the take
 * hands the draft back through main, which holds the lease the take left at
 * the composer's slot.
 */
export function setupFailedRestorationAwaitsCustody(
  state: Pick<
    ChatSessionState,
    "pendingUserMessages" | "pendingActions" | "acceptedActions"
  >,
  messageId: string,
): boolean {
  const takes = (restore: ChatSendRestore | null): boolean =>
    restore?.draftDeliveries !== undefined;
  return (
    state.pendingUserMessages.some(
      (message) => message.messageId === messageId && takes(message.restore),
    ) ||
    Object.values(state.pendingActions).some(
      (action) =>
        action.action === "send" &&
        action.messageId === messageId &&
        !action.messageConfirmedByHost &&
        takes(action.restore),
    ) ||
    Object.values(state.acceptedActions).some(
      (action) =>
        action.action === "send" &&
        action.messageId === messageId &&
        !action.confirmedByHost &&
        takes(action.restore),
    )
  );
}

/**
 * Resolves the restorable `send` record for a `messageId` across either
 * the `pendingActions` or `acceptedActions` map. Returns the matched
 * entry plus a non-null `content` reference so the caller can both
 * restore the prompt and clear the slot in a single update.
 */
function findRestorableSendByMessageId<
  T extends {
    readonly clientActionId: string;
    readonly action: ChatOwnerActionFrame["kind"];
    readonly messageId: string | null;
    readonly restore: ChatSendRestore | null;
  },
>(
  entries: ReadonlyArray<T>,
  messageId: string,
): { readonly entry: T; readonly content: JsonContent } | null {
  for (const entry of entries) {
    if (
      entry.action === "send" &&
      entry.messageId === messageId &&
      entry.restore !== null
    ) {
      return { entry, content: entry.restore.content };
    }
  }
  return null;
}

type OptimisticQueuedItemForSendInput = {
  readonly placement: "transcript" | "queue";
  readonly clientActionId: string;
  readonly messageId: string;
  readonly content: JsonContent;
  readonly sender: UserMessageSender;
  readonly settings: ChatRunSettings;
  readonly browserAnnotations: ReadonlyArray<BrowserAnnotationRecord>;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy | null;
  readonly accountContext: AccountContext;
  readonly sentFromHostId: string | null;
  readonly sentAt: number;
};

/**
 * Put the retry's optimistic queue row where the settled send's used to be.
 *
 * Only when the original had one. Placement reads live state, and by now
 * the turn it was queued behind may have ended -
 * asking it again would invent a row for a send that never showed one, or drop
 * one the user has been looking at since before the refusal. What the original
 * did is the fact worth reproducing, so it is recorded on the recovery.
 */
function repaintOptimisticQueueRowForRetry(input: {
  readonly queue: ChatSessionState["queue"];
  readonly recovery: HashOnlyRecoveryState;
  readonly clientActionId: string;
  readonly content: JsonContent;
}): ChatSessionState["queue"] {
  if (!input.recovery.hadOptimisticQueueRow) return input.queue;
  const now = input.recovery.sentAt;
  return appendOptimisticQueuedItem(input.queue, {
    kind: "prompt",
    queueItemId: optimisticQueuedItemId(input.clientActionId),
    // The ORIGINAL message id, exactly as the transcript echo reuses it, so
    // the host's eventual queue snapshot reconciles onto the same row.
    messageId: input.recovery.messageId,
    message: {
      kind: "user",
      content: input.content,
      // Optimistic local echo only, exactly as the original row was built -
      // the host's `queue.added` reconciles it once it arrives.
      browserAnnotations: [...input.recovery.restore.browserAnnotations],
    },
    sender: input.recovery.sender,
    settings: input.recovery.settings,
    // Frozen with the rest of the execution context, not re-read: this is the
    // same logical send, and the live selection has had a whole recovery to
    // move.
    accountContext: input.recovery.accountContext,
    sentFromHostId: input.recovery.sentFromHostId,
    delivery:
      input.recovery.deliveryPolicy === "after_safe_point"
        ? "same_turn"
        : "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: now,
    updatedAt: now,
  });
}

function optimisticQueuedItemForSend(
  input: OptimisticQueuedItemForSendInput,
): OpenChatQueuedPromptItem | null {
  if (input.placement !== "queue") return null;
  const now = input.sentAt;
  return {
    kind: "prompt",
    queueItemId: optimisticQueuedItemId(input.clientActionId),
    messageId: input.messageId,
    message: {
      kind: "user",
      content: input.content,
      // Optimistic local echo only - the real `queue.added` event reconciles
      // this row once it arrives.
      browserAnnotations: [...input.browserAnnotations],
    },
    sender: input.sender,
    settings: input.settings,
    accountContext: input.accountContext,
    sentFromHostId: input.sentFromHostId,
    delivery:
      input.deliveryPolicy === "after_safe_point" ? "same_turn" : "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: now,
    updatedAt: now,
  };
}

function messageExists(
  messages: ReadonlyArray<OpenMessage>,
  messageId: string,
): boolean {
  return messages.some(
    (message) => message.role === "user" && message.messageId === messageId,
  );
}

function eventExists(
  events: ReadonlyArray<OpenChatEvent>,
  eventId: string,
): boolean {
  return events.some((event) => event.eventId === eventId);
}

function upsertApproval(
  approvals: ReadonlyArray<ChatApprovalState>,
  approval: ChatApprovalState,
): ReadonlyArray<ChatApprovalState> {
  if (
    approvals.some((candidate) => candidate.approvalId === approval.approvalId)
  ) {
    return approvals.map((candidate) =>
      candidate.approvalId === approval.approvalId ? approval : candidate,
    );
  }
  return [...approvals, approval];
}

function upsertFileEditApproval(
  approvals: ReadonlyArray<ChatFileEditApprovalState>,
  approval: ChatFileEditApprovalState,
): ReadonlyArray<ChatFileEditApprovalState> {
  if (
    approvals.some((candidate) => candidate.approvalId === approval.approvalId)
  ) {
    return approvals.map((candidate) =>
      candidate.approvalId === approval.approvalId ? approval : candidate,
    );
  }
  return [...approvals, approval];
}

function upsertPendingInterview(
  interviews: ReadonlyArray<ChatPendingInterviewState>,
  interview: ChatPendingInterviewState,
): ReadonlyArray<ChatPendingInterviewState> {
  if (interviews.some((candidate) => candidate.blockId === interview.blockId)) {
    return interviews.map((candidate) =>
      candidate.blockId === interview.blockId ? interview : candidate,
    );
  }
  return [...interviews, interview];
}

function withoutPendingInterview(
  interviews: ReadonlyArray<ChatPendingInterviewState>,
  blockId: string,
): ReadonlyArray<ChatPendingInterviewState> {
  if (!interviews.some((interview) => interview.blockId === blockId)) {
    return interviews;
  }
  return interviews.filter((interview) => interview.blockId !== blockId);
}

function eventTurnIdOf(event: OpenRuntimeEvent): string | null {
  return "turnId" in event && typeof event.turnId === "string"
    ? event.turnId
    : null;
}

function hasAssistantMessageForTurn(
  window: TranscriptWindow,
  turnId: string,
): boolean {
  if (
    window.liveMessages.some(
      (message) => message.role === "assistant" && message.turnId === turnId,
    )
  ) {
    return true;
  }
  for (const entry of window.records.messages.values()) {
    if (entry.record.role === "assistant" && entry.record.turnId === turnId) {
      return true;
    }
  }
  return false;
}

function hasFreshSpanForTurn(
  window: TranscriptWindow,
  turnId: string,
): boolean {
  return window.spans.some((span) =>
    span.messageIds.some((id) => {
      const entry = window.records.messages.get(id);
      return (
        entry !== undefined &&
        entry.record.role === "assistant" &&
        entry.record.turnId === turnId
      );
    }),
  );
}

function steerRowIdsForTurnInSpan(
  window: TranscriptWindow,
  span: TranscriptWindow["spans"][number],
  turnId: string,
): ReadonlySet<string> {
  const steers = new Set<string>();
  for (const id of span.messageIds) {
    const entry = window.records.messages.get(id);
    if (
      entry === undefined ||
      entry.record.role !== "assistant" ||
      entry.record.turnId !== turnId
    ) {
      continue;
    }
    for (const block of entry.record.blocks) {
      if (block.type !== "steer") continue;
      steers.add(queueSteerRowId(block.queueItemId));
      steers.add(block.messageId);
    }
  }
  return steers;
}

// Returns only the ordinals provably owned by `turnId` in fresh spans: named
// assistant rows first, then steer rows carrying that turn's blocks (matching
// `activeTurnOrdinalsOf`). Unknown positions in a mixed/unnamed span are NOT
// attributed to `turnId` so single-row reads for unrelated rows never spend
// `turnId`'s repair budget.
function knownFreshRowOrdinalsForTurn(
  window: TranscriptWindow,
  turnId: string,
): number[] {
  const ordinals: number[] = [];
  for (const span of window.spans) {
    const holdsTurnRecord = span.messageIds.some((id) => {
      const entry = window.records.messages.get(id);
      return (
        entry !== undefined &&
        entry.record.role === "assistant" &&
        entry.record.turnId === turnId
      );
    });
    if (!holdsTurnRecord) continue;
    let matchedInSpan = false;
    for (let offset = 0; offset < span.rowIds.length; offset += 1) {
      if (assistantRowTurnKey(span.rowIds[offset]) === turnId) {
        ordinals.push(span.fromOrdinal + offset);
        matchedInSpan = true;
      }
    }
    if (matchedInSpan) continue;
    const steers = steerRowIdsForTurnInSpan(window, span, turnId);
    if (steers.size === 0) continue;
    for (let offset = 0; offset < span.rowIds.length; offset += 1) {
      if (steers.has(span.rowIds[offset])) {
        ordinals.push(span.fromOrdinal + offset);
      }
    }
  }
  return ordinals;
}

function knownFreshRowOrdinalsForMessage(
  window: TranscriptWindow,
  messageId: string,
  turnId: string | null,
): number[] {
  if (turnId !== null) {
    return knownFreshRowOrdinalsForTurn(window, turnId);
  }
  const ordinals: number[] = [];
  for (const span of window.spans) {
    if (
      span.rowIds.length === 1 &&
      span.messageIds.length === 1 &&
      span.messageIds[0] === messageId
    ) {
      ordinals.push(span.fromOrdinal);
    }
  }
  return ordinals;
}

function freshSpanStartOrdinalsForMessage(
  window: TranscriptWindow,
  messageId: string,
): number[] {
  const ordinals: number[] = [];
  for (const span of window.spans) {
    if (span.messageIds.includes(messageId)) {
      ordinals.push(span.fromOrdinal);
    }
  }
  return ordinals;
}

function deferredSeatDeltaDisposition(
  state: ChatSessionState,
  entry: { readonly event: OpenRuntimeEvent; readonly turnId: string | null },
  incoming: {
    readonly messages: ReadonlyArray<OpenMessage>;
    readonly assistantTurnIds: ReadonlySet<string>;
    readonly messageIds: ReadonlySet<string>;
  },
): "apply" | "drop" | "retain" {
  const { event, turnId } = entry;
  if (event.type === "usage.updated") return "retain";
  if (event.type === "image_resolution.updated") {
    const heldInBefore = state.messages.some(
      (message) =>
        message.role === "assistant" && message.messageId === event.messageId,
    );
    if (heldInBefore) return "apply";
    return incoming.messageIds.has(event.messageId) ? "drop" : "retain";
  }
  const detachedTarget = detachedSubagentOwnerTarget(event);
  if (detachedTarget !== null) {
    if (
      state.messages.some((message) =>
        assistantMessageOwnsBlock(message, detachedTarget.ownerBlockId),
      )
    ) {
      return "apply";
    }
    if (
      incoming.messages.some((message) =>
        assistantMessageOwnsBlock(message, detachedTarget.ownerBlockId),
      )
    ) {
      return "drop";
    }
    if (
      detachedTarget.ownerMustExist ||
      state.openedSubagentCardBlockIds.has(detachedTarget.ownerBlockId)
    ) {
      return "retain";
    }
  }
  const effectiveTurnId = eventTurnIdOf(event) ?? turnId;
  if (effectiveTurnId === null) return "retain";
  const heldInBefore =
    findAssistantMessageIndex(state.messages, effectiveTurnId) >= 0;
  const servedInIncoming = incoming.assistantTurnIds.has(effectiveTurnId);
  if (heldInBefore && servedInIncoming) return "apply";
  if (!heldInBefore && servedInIncoming) return "drop";
  return "retain";
}

function applyBlockDelta(
  state: ChatSessionState,
  event: OpenRuntimeEvent,
  witnesses: ImageWitnessStore | null,
  targetTurnId: string | null | undefined,
): Partial<ChatSessionState> {
  return event.type === "image_resolution.updated"
    ? applyImageResolutionDelta(state, event, witnesses)
    : applyContentDelta(state, event, witnesses, targetTurnId);
}

function applyImageResolutionDelta(
  state: ChatSessionState,
  event: Extract<OpenRuntimeEvent, { type: "image_resolution.updated" }>,
  witnesses: ImageWitnessStore | null,
): Partial<ChatSessionState> {
  // Recorded FIRST, and unconditionally: the witness is evidence about the
  // source's write stream, not about the client's holdings, so an unheld or
  // unreachable row records exactly as a held one does - that is what stamps
  // a later first hydration correctly.
  const witnessSeq = witnesses?.record(event.messageId, event.entry) ?? null;
  const messageIndex = state.messages.findIndex(
    (message) =>
      message.role === "assistant" && message.messageId === event.messageId,
  );
  if (messageIndex < 0) {
    const activeTurn = state.activeTurn;
    if (
      activeTurn === null ||
      event.turnId === null ||
      event.turnId !== activeTurn.turnId
    ) {
      return {};
    }
    const liveAssistant = liveAssistantForActiveTurn(
      state.liveAssistantMessage,
      activeTurn,
    );
    const resolutionIndex = liveAssistant.imageResolutions.findIndex(
      (resolution) =>
        resolution.messageId === event.messageId &&
        resolution.entry.canonicalSource === event.entry.canonicalSource,
    );
    const imageResolutions =
      resolutionIndex < 0
        ? [
            ...liveAssistant.imageResolutions,
            {
              messageId: event.messageId,
              entry: event.entry,
            },
          ]
        : liveAssistant.imageResolutions.map((resolution, index) =>
            index === resolutionIndex
              ? { ...resolution, entry: event.entry }
              : resolution,
          );
    return {
      liveAssistantMessage: {
        ...liveAssistant,
        imageResolutionOwnerMessageId: event.messageId,
        imageResolutions,
        imageResolutionsVersion: liveAssistant.imageResolutionsVersion + 1,
        timestamp: event.timestamp,
      },
    };
  }
  const message = state.messages[messageIndex];
  if (message.role !== "assistant") return {};
  const entryIndex = message.imageResolutions.findIndex(
    (entry) => entry.canonicalSource === event.entry.canonicalSource,
  );
  const imageResolutions =
    entryIndex < 0
      ? [...message.imageResolutions, event.entry]
      : message.imageResolutions.map((entry, index) =>
          index === entryIndex ? event.entry : entry,
        );
  // A no-op rather than `{}` if the row is unreachable: the caller has already
  // decided this event belongs to a persisted row rather than the live one, so
  // falling back would re-run that decision with a worse answer.
  const patch =
    rewriteMessageInPlace(
      state,
      message.messageId,
      (target) =>
        target.role === "assistant" ? { ...target, imageResolutions } : target,
      { charge: "now", witnesses },
    ) ?? {};
  // An APPLIED write stamps exactly - the applied witness names its own
  // sequence, and `rewriteWindowMessage` rewrote every holder, so every copy
  // of the record in the new window carries it.
  if (
    witnesses !== null &&
    witnessSeq !== null &&
    "transcriptWindow" in patch &&
    patch.transcriptWindow !== undefined
  ) {
    witnesses.stampRewrittenCopies(
      patch.transcriptWindow,
      event.messageId,
      event.entry.canonicalSource,
      witnessSeq,
    );
  }
  return patch;
}

function usageUpdateMatchesTurn(
  state: ChatSessionState,
  eventTurnId: string,
  targetTurnId: string | null | undefined,
): boolean {
  const liveTurnId =
    state.activeTurn?.turnId ?? state.liveAssistantMessage?.turnId ?? null;
  if (liveTurnId !== null && eventTurnId !== liveTurnId) return false;
  if (
    targetTurnId !== undefined &&
    targetTurnId !== null &&
    eventTurnId !== targetTurnId
  ) {
    return false;
  }
  return true;
}

function applyContentDelta(
  state: ChatSessionState,
  event: Exclude<OpenRuntimeEvent, { type: "image_resolution.updated" }>,
  witnesses: ImageWitnessStore | null,
  targetTurnId: string | null | undefined,
): Partial<ChatSessionState> {
  // `usage.updated` carries the live in-flight context usage so the
  // "% context left" composer chip can update during the turn. It must
  // NOT flow through the block accumulator (no message content to
  // append) and must NOT clear `liveAssistantMessage`. Validate the
  // event's turnId against activeTurn so a late-arriving emit from the
  // previous turn (possible on OpenCode's SSE event ordering) can't
  // pollute the new turn's chip.
  if (event.type === "usage.updated") {
    return usageUpdateMatchesTurn(state, event.turnId, targetTurnId)
      ? { liveTurnUsage: event.usage }
      : {};
  }
  // `turn.started` opens a new turn - drop the previous turn's live
  // value (it would briefly attribute the prior turn's number to the
  // new turn until its first usage.updated arrives), unless a late event
  // belongs to a different turn than the currently active one.
  if (event.type === "turn.started") {
    const partial = applyContentBlockDelta(
      state,
      event,
      witnesses,
      targetTurnId,
    );
    if (
      state.liveTurnUsage === null ||
      !usageUpdateMatchesTurn(state, event.turnId, targetTurnId)
    ) {
      return partial;
    }
    return { ...partial, liveTurnUsage: null };
  }
  // `turn.completed` / `turn.stopped` / `turn.interrupted` / `error`:
  // CARRY the final usage forward instead of clearing. The persisted
  // assistant message's `usage` field doesn't land until the next
  // snapshot arrives (one network round-trip later), so clearing
  // immediately would briefly fall back to the PREVIOUS turn's
  // persisted usage - visible regression-then-jump on every turn end.
  // Keeping liveTurnUsage populated bridges the gap; it's cleared on
  // the next turn.started or snapshot (already wired above). For
  // turn.completed.usage carrying the final number, prefer it over the
  // previously cached liveTurnUsage only when it belongs to the live turn.
  if (
    event.type === "turn.completed" ||
    event.type === "turn.stopped" ||
    event.type === "turn.interrupted" ||
    event.type === "error"
  ) {
    const partial = applyContentBlockDelta(
      state,
      event,
      witnesses,
      targetTurnId,
    );
    const finalUsage =
      event.type === "turn.completed" &&
      event.usage !== undefined &&
      usageUpdateMatchesTurn(state, event.turnId, targetTurnId)
        ? event.usage
        : state.liveTurnUsage;
    return finalUsage === state.liveTurnUsage
      ? partial
      : { ...partial, liveTurnUsage: finalUsage };
  }
  return applyContentBlockDelta(state, event, witnesses, targetTurnId);
}

// The block id whose OWNING message a detached backgrounded-subagent event
// targets, plus whether that owner MUST already exist:
//   - `subagent.*` / `workflow.*` → the subagent block (`event.blockId`).
//   - a terminal `tool_call.*` / `command.completed` → its non-empty
//     `parentBlockId` when it is a subagent CHILD; otherwise its own `blockId`
//     (a genuinely top-level background terminal - Claude backgrounds through a
//     `tool_call`, Codex through a plain `command`).
//   - any other nested event  → its `parentBlockId`.
// Null for everything else (text/reasoning/top-level tool deltas), so the
// common high-frequency path skips the owner lookup.
//
// `workflow.*` is here because it is the SAME CARD: all three write a
// `subagent` block through `makeSubAgentBlock`, addressed by `event.blockId`,
// with `started` opening and `progress`/`completed` updating-or-synthesizing -
// the accumulator's workflow arm mirrors its subagent arm case for case. A
// Workflow run is a fleet that outlives its spawning turn exactly as a
// background subagent does, so leaving it out of this table was not a
// narrower policy, it was the same hazard with no guard on it.
//
// `ownerMustExist` decides what happens when the scan finds NO owner, and it
// says what it means rather than proxying it through how the owner is named.
// The distinction it draws is whether this event OPENS its own card or updates
// one:
//
//   - `subagent.started` / `workflow.started` open it - the FIRST time.
//     `accumulateTurnContent` builds the block FROM this event, so "no message
//     owns it" is the ordinary birth of every such card, not evidence of a
//     detached one. Dropping it there means the card is never created - and
//     then its own progress and completion have no owner either, so nothing
//     about that run ever renders. A REPEAT of one is an update wearing a
//     start's clothes and is held to the update rule instead; the caller
//     supplies that, since only the session's memory knows which it is (see
//     `ChatSessionState.openedSubagentCardBlockIds`).
//   - the matching `progress` / `completed` update it. They ALSO build a card
//     when none exists (see the accumulator), which is exactly the synthesis
//     that must not happen under an unrelated turn: their card's row is
//     evictable on the windowed line, so an ownerless one means gone, not new.
//   - a `parentBlockId` owner, or a parentless BACKGROUND terminal, belongs to
//     an older row for the same reason and never falls through.
//
// A parentless FOREGROUND terminal keeps the fall-through it has always had:
// with the active turn's own row consulted (see `activeTurnOwnsBlock`) a live
// call's terminal never reaches here, so what is left is a terminal whose
// `started` was genuinely never seen, and completing it beats stranding it.
// Does this event OPEN a subagent/workflow card, as opposed to updating one?
// Named because two places need the same answer for different reasons: the
// owner rule below, and the session memory that tells a first one from a
// repeat.
function isSubagentCardOpeningEvent(
  event: OpenRuntimeEvent,
): event is Extract<
  OpenRuntimeEvent,
  { type: "subagent.started" | "workflow.started" }
> {
  return event.type === "subagent.started" || event.type === "workflow.started";
}

// The `subagent.*` / `workflow.*` arm, split out so the opens-versus-updates
// rule reads as two branches rather than a negated conjunction hidden in a
// flag - and so the parent function stays under the complexity ceiling as the
// pair grows. Both triples address the SAME card by their own `blockId`; the
// only thing that differs between them is which event opens it.
function subagentCardOwnerTarget(
  event: OpenRuntimeEvent,
): { readonly ownerBlockId: string; readonly ownerMustExist: boolean } | null {
  if (isSubagentCardOpeningEvent(event)) {
    return { ownerBlockId: event.blockId, ownerMustExist: false };
  }
  if (
    event.type === "subagent.progress" ||
    event.type === "subagent.completed" ||
    event.type === "workflow.progress" ||
    event.type === "workflow.completed"
  ) {
    return { ownerBlockId: event.blockId, ownerMustExist: true };
  }
  return null;
}

function detachedSubagentOwnerTarget(
  event: OpenRuntimeEvent,
): { readonly ownerBlockId: string; readonly ownerMustExist: boolean } | null {
  const parentBlockId =
    "parentBlockId" in event &&
    typeof event.parentBlockId === "string" &&
    event.parentBlockId.length > 0
      ? event.parentBlockId
      : null;
  const cardTarget = subagentCardOwnerTarget(event);
  if (cardTarget !== null) return cardTarget;
  if (
    event.type === "tool_call.completed" ||
    event.type === "tool_call.errored" ||
    event.type === "command.completed"
  ) {
    if (parentBlockId !== null) {
      return { ownerBlockId: parentBlockId, ownerMustExist: true };
    }
    return {
      ownerBlockId: event.blockId,
      ownerMustExist:
        "backgroundTask" in event && event.backgroundTask === true,
    };
  }
  if (parentBlockId !== null) {
    return { ownerBlockId: parentBlockId, ownerMustExist: true };
  }
  return null;
}

// Does the ACTIVE TURN's row already own this block?
//
// The active turn writes to one of two places, and which one is not a detail
// this check can skip: `state.messages[assistantIndex]` once the turn has
// materialized a row, and `liveAssistantMessage` before it does - which is the
// ordinary case for a turn that is still streaming. `liveAssistantMessage` is
// NOT in `state.messages`, so a scan of `state.messages` alone answers "no row
// owns this block" for every card the active turn is currently building, and
// the detached branch then drops the turn's own tool calls and subagent cards.
//
// The live row counts only while it IS the active turn's. A completed turn's
// row stays visible after the next turn starts (see
// `liveAssistantForActiveTurnState`), and an event for a block it owns is not
// the active turn's to accumulate - letting it pass here would write that
// block into the NEW turn's row instead.
function activeTurnOwnsBlock(
  state: ChatSessionState,
  assistantIndex: number,
  blockId: string,
  effectiveTurnId: string | null,
): boolean {
  if (
    assistantIndex >= 0 &&
    assistantMessageOwnsBlock(state.messages[assistantIndex], blockId)
  ) {
    return true;
  }
  const live = state.liveAssistantMessage;
  const activeTurnId = state.activeTurn?.turnId ?? null;
  return (
    live !== null &&
    activeTurnId !== null &&
    effectiveTurnId === activeTurnId &&
    live.turnId === activeTurnId &&
    live.blocks.some((block) => block.blockId === blockId)
  );
}

/**
 * Is this session on the windowed line?
 *
 * `transcriptDerived` is the discriminator because it is the one field only a
 * windowed snapshot sets and every windowed snapshot sets - the host computes
 * those folds precisely because a windowed client cannot. Named here so the
 * rule is stated once: it is read by the row appliers below, by the context
 * chip's usage selector, and by the composer-restore selector, and three
 * hand-written `transcriptDerived !== null` checks would be three places to
 * forget it.
 *
 * What it MEANS is the important part: on this line `state.messages` holds what
 * is HYDRATED, not what exists, and it is DERIVED - rebuilt from
 * `transcriptWindow` by `publishWindowedTranscript` on every windowed frame. So
 * "not found in `state.messages`" is not "absent", and a write to
 * `state.messages` is not a write at all.
 */
export function isWindowedTranscript<
  T extends Pick<ChatSessionState, "transcriptDerived">,
>(
  state: T,
): state is T & { readonly transcriptDerived: ChatTranscriptDerived } {
  return state.transcriptDerived !== null;
}

/**
 * Rows the chat is BLOCKED on - the hydration obligation the viewport cannot
 * express.
 *
 * A pending interview's answer card renders in the composer slot, off a
 * `streaming` interview block found by walking the rendered rows. Scrolling
 * never brings it into view, so viewport-driven hydration will not fetch it,
 * and a chat whose question sits outside the retained window has no affordance
 * at all: the card cannot render, and the dismiss notice is (correctly) held
 * back because the host says the question is answerable. Naming the ordinal is
 * what closes that.
 *
 * Intersected with the store's OWN pending list rather than taken from the
 * host's judgement wholesale. The two are the same set at the snapshot that
 * produced them, and they diverge afterwards in exactly one direction that
 * matters: an interview settled by a live frame is dropped from `state`
 * immediately, and re-fetching a row for a question already answered would be
 * work with nothing on the other end of it.
 *
 * Empty on the legacy line, where `transcriptDerived` is null and the whole
 * transcript is materialized anyway.
 */
function pendingInterviewOrdinals(
  answerability: ReadonlyArray<InterviewAnswerability> | null,
  pendingInterviews: ReadonlyArray<ChatPendingInterviewState>,
): ReadonlyArray<number> {
  if (answerability === null) return [];
  if (pendingInterviews.length === 0) return [];
  const pending = new Set(
    pendingInterviews.map((interview) => interview.blockId),
  );
  const ordinals: number[] = [];
  for (const entry of answerability) {
    // `null` is "no row renders it" - genuinely stuck, and nothing to fetch.
    if (entry.ordinal === null) continue;
    if (!pending.has(entry.blockId)) continue;
    ordinals.push(entry.ordinal);
  }
  return ordinals;
}

function appendDistinctOrdinals(
  base: readonly number[],
  extra: readonly number[],
): readonly number[] {
  if (extra.length === 0) return base;
  const seen = new Set(base);
  const out = [...base];
  for (const ordinal of extra) {
    if (seen.has(ordinal)) continue;
    seen.add(ordinal);
    out.push(ordinal);
  }
  return out.length === base.length ? base : out;
}

/**
 * The ordinals hydration must reach beyond the viewport, as the STORE currently
 * holds them.
 *
 * Questions, jumps and Find reads block a user action. Other surfaces
 * can hold rows without moving the viewport. Every one of these rows
 * needs eviction protection even when a blocking read goes first.
 *
 * The jump one is not an optimization. A cross-tile jump waits for its target
 * to appear before it scrolls, and a scroll is what moves the viewport, which
 * is what drives hydration - so for a target outside the retained spans the
 * request waits on a row that nothing will ever ask for, and the jump parks
 * forever. Naming the ordinal here is what breaks that circle.
 *
 * The find read is the same circle with no scroll at all at the end of it: it
 * never moves the viewport, so nothing but this list will ever fetch its row.
 */
function requiredHydrationOrdinalsOf(state: ChatSessionState): {
  readonly blocking: readonly number[];
  readonly all: readonly number[];
  readonly protectedOrdinals: readonly number[];
} {
  let blocking = pendingInterviewOrdinals(
    state.transcriptDerived?.interviewAnswerability ?? null,
    state.pendingInterviews,
  );
  for (const ordinal of [state.jumpTargetOrdinal, state.findReadOrdinal]) {
    if (ordinal !== null && !blocking.includes(ordinal)) {
      blocking = [...blocking, ordinal];
    }
  }
  const all = appendDistinctOrdinals(blocking, state.heldReadOrdinals);
  const protectedOrdinals = appendDistinctOrdinals(
    all,
    state.readerHeldOrdinals,
  );
  return { blocking, all, protectedOrdinals };
}

/**
 * `state.coldRewrittenMessageIds` with one more id, bounded.
 *
 * A new Set per call, because the value is state and the store's consumers
 * compare identities. The cap is what keeps this from being a leak on a long
 * session: the set exists only so a row's FIRST post-hydration appearance can
 * be classified, and the oldest entries are the ones least likely to still be
 * waiting for that. Dropping one costs a missed announcement, never
 * correctness.
 */
const MAX_COLD_REWRITTEN_MESSAGE_IDS = 256;

/** Stable empty identity, so a reset does not look like a change. */
const EMPTY_COLD_REWRITTEN_IDS: ReadonlySet<string> = new Set();

function withColdRewrite(
  state: ChatSessionState,
  messageId: string,
): ReadonlySet<string> {
  if (state.coldRewrittenMessageIds.has(messageId)) {
    return state.coldRewrittenMessageIds;
  }
  const next = new Set(state.coldRewrittenMessageIds);
  next.add(messageId);
  while (next.size > MAX_COLD_REWRITTEN_MESSAGE_IDS) {
    const oldest = next.values().next();
    if (oldest.done === true) break;
    next.delete(oldest.value);
  }
  return next;
}

/**
 * Rewrite one row in place, on whichever line this session is on.
 *
 * The shared path for the row-targeted delta appliers - an image resolving, a
 * detached subagent's card, a block carried to the frozen half of a split turn.
 * Each locates its own target (they key on a block, not a message id), then
 * hands the row and its rewrite here.
 *
 * On the windowed line the write goes into the WINDOW. That is not a detail of
 * where the data lives: `state.messages` is rebuilt from the window by the next
 * windowed frame of ANY kind, so an applier that spliced the published array
 * would have its work erased by the next skeleton chunk, index delta, range or
 * appended event - whichever arrived first. `05577d2f` settled that for records
 * arriving with no ordinal; this is the same rule for records that have one.
 *
 * `null` means the row is not reachable and the change is DROPPED. That is
 * sound rather than lossy, and only because of the host's emit-after-persist
 * invariant: the host wrote the row before it told us about the change, so the
 * `loadRange` that eventually hydrates that ordinal serves a body that already
 * contains it. Dropping loses nothing; applying to a copy the next frame
 * overwrites loses the same thing while looking like it worked.
 *
 * `charge` says when the window's byte figure is brought back in line, and it
 * follows from how often the caller runs rather than from what it wants. The
 * row-targeted appliers pass `"now"`. The ACTIVE TURN's streaming row passes
 * `"deferred"`, because charging it exactly would serialize a growing record
 * on every buffered delta - see `unsettledByteMessageIds` in
 * `transcript-window`.
 */
function rewriteMessageInPlace(
  state: ChatSessionState,
  messageId: string,
  update: (message: OpenMessage) => OpenMessage,
  apply: {
    readonly charge: "now" | "deferred";
    readonly witnesses: ImageWitnessStore | null;
  },
): Partial<ChatSessionState> | null {
  const { charge, witnesses } = apply;
  if (!isWindowedTranscript(state)) {
    const index = state.messages.findIndex(
      (message) => message.messageId === messageId,
    );
    if (index < 0) return null;
    const messages = state.messages.slice();
    messages[index] = update(state.messages[index]);
    return { messages };
  }
  const applied =
    charge === "deferred"
      ? streamWindowMessage(
          state.transcriptWindow,
          messageId,
          update,
          witnesses,
        )
      : updateWindowMessage(
          state.transcriptWindow,
          messageId,
          update,
          witnesses,
        );
  if (!applied.held) {
    // The row's span is evicted, so the delta is deliberately dropped: the
    // persisted host body carries it at the next hydration. What is NOT
    // recoverable is the fact that it happened - the row then first becomes
    // observable across a hydration-sequence bump, which every consumer reads
    // as "history arriving late". For the announcements hook that is the
    // difference between a screen-reader user hearing a detached background
    // task complete and never learning of it at all.
    //
    // Recorded rather than announced here: this is a pure reducer over a
    // record, and which of these is worth saying out loud is the hook's
    // question, not this function's.
    return { coldRewrittenMessageIds: withColdRewrite(state, messageId) };
  }
  return {
    transcriptWindow: applied.window,
    // `messages` only: republishing `events` from the same fold would hand
    // every event consumer a new array identity for a change that touched no
    // event.
    messages: hydratedRecords(applied.window).messages,
  };
}

type InterviewLifecycleProjection = {
  readonly kind: "answered" | "errored";
  readonly blockId: string;
  readonly settlementId: string | null;
  readonly settlementSource: InterviewSettlementSource | null;
  readonly resolvedAt: number;
  readonly answers: ReadonlyArray<InterviewAnswer>;
  readonly reason: string | null;
  readonly outcome: InterviewBlock["outcome"];
  readonly draftAnswers: ReadonlyArray<InterviewAnswer>;
  readonly delivery: InterviewBlock["delivery"];
};

function withInterviewLifecycleBlocks(
  blocks: ReadonlyArray<OpenContentBlock>,
  projection: InterviewLifecycleProjection,
  allowUnresolvedFallback: boolean,
): ReadonlyArray<OpenContentBlock> {
  const targetIndex = interviewLifecycleBlockIndex(
    blocks,
    projection,
    allowUnresolvedFallback,
  );
  if (targetIndex < 0) return blocks;
  const block = blocks[targetIndex];
  if (block.type !== "interview") return blocks;
  let updated: OpenContentBlock;
  if (
    projection.settlementId !== null &&
    projection.settlementSource !== null &&
    projection.outcome !== null
  ) {
    const reduced = applyInterviewSettlement(block, {
      settlementId: projection.settlementId,
      source: projection.settlementSource,
      outcome: projection.outcome,
      answers: [...projection.answers],
      draftAnswers: [...projection.draftAnswers],
      reason: projection.reason,
      diagnostic: null,
      delivery: projection.delivery,
      timestamp: projection.resolvedAt,
    });
    updated = reduced.changed ? { ...block, ...reduced.patch } : block;
  } else if (block.settlement !== null || block.outcome !== null) {
    // A partial legacy tuple cannot weaken a terminal fact already projected
    // for this row. This also makes duplicate legacy cleanup frames monotonic.
    updated = block;
  } else {
    const delivery = block.delivery;
    updated =
      projection.kind === "answered"
        ? {
            ...block,
            status: "completed",
            answers: [...projection.answers],
            error: null,
            outcome: "answered",
            draftAnswers: [],
            delivery,
          }
        : {
            ...block,
            status: "errored",
            error: projection.reason,
            outcome: projection.outcome,
            draftAnswers:
              projection.outcome === "skipped"
                ? [...projection.draftAnswers]
                : [],
            delivery,
          };
  }
  let settled: ReadonlyArray<OpenContentBlock> = blocks;
  if (updated !== block) {
    const next = blocks.slice();
    next[targetIndex] = updated;
    settled = next;
  }
  // Mirror of the host's settlement projection: an ANSWERED interview resumes
  // the provider session on a fresh runtime, so the disposal error that was
  // waiting on this interview stops explaining why the turn stopped and starts
  // reading as "answering failed". The host removes it in the settlement's own
  // durable write; folding it here is what a client that already hydrated this
  // row needs, since a bounded windowed snapshot may never resend an
  // arbitrarily old row. The host stays the policy owner - this only makes its
  // accepted projection visible immediately.
  //
  // Only this code, and only the disposal correlated to THIS interview by both
  // position and chronology. An unrelated error and a still-actionable
  // `QUEUE_PAUSED_AFTER_ERROR` notice both stay, as do a later interview's own
  // disposal and one that followed work this answer released.
  if (!lifecycleFrameOwnsInterviewSettlement(updated, projection)) {
    return settled;
  }
  return withRuntimeDisposalRetiredForInterview(
    settled,
    targetIndex,
    projection.resolvedAt,
  );
}

/**
 * Whether this frame is entitled to date the settled interview's answer.
 *
 * Retirement needs a canonical acceptance time, and `resolvedAt` is only that
 * when the frame speaks for the block's OWN settlement authority. A frame
 * carrying a different settlementId is a loser or a stale duplicate of some
 * other settlement and says nothing about when THIS answer was accepted; a
 * legacy/partial tuple carries no settlementId at all. Both retain and wait
 * for the host's authoritative row, which has already made the durable call.
 *
 * Deliberately not the block's own `timestamp`: the reducer advances that on
 * every contributing settlement, so a losing cleanup can drag it past a
 * disposal the answer truly predates.
 */
function lifecycleFrameOwnsInterviewSettlement(
  settledInterview: Extract<OpenContentBlock, { type: "interview" }>,
  projection: InterviewLifecycleProjection,
): boolean {
  if (settledInterview.outcome !== "answered") return false;
  const authority = settledInterview.settlement;
  return (
    authority !== null &&
    projection.settlementId !== null &&
    projection.settlementId === authority.settlementId
  );
}

function interviewLifecycleBlockIndex(
  blocks: ReadonlyArray<OpenContentBlock>,
  projection: InterviewLifecycleProjection,
  allowUnresolvedFallback: boolean,
): number {
  if (projection.settlementId !== null) {
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const block = blocks[index];
      if (
        block.type === "interview" &&
        block.blockId === projection.blockId &&
        block.settlement?.settlementId === projection.settlementId
      ) {
        return index;
      }
    }
  }
  if (!allowUnresolvedFallback) return -1;
  // A first lifecycle frame installs authority only on the newest unresolved
  // owner. Never fall back to an older terminal row that merely reused the id.
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (
      block.type === "interview" &&
      block.blockId === projection.blockId &&
      block.status === "streaming" &&
      block.settlement === null
    ) {
      return index;
    }
  }
  return -1;
}

function withInterviewLifecycleProjectionPass(
  messages: ReadonlyArray<OpenMessage>,
  projection: InterviewLifecycleProjection,
  allowUnresolvedFallback: boolean,
): {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly matched: boolean;
  /**
   * The one row this pass rewrote, or `null` if it rewrote none.
   *
   * Reported rather than left to be recovered by diffing the two arrays,
   * because the windowed line needs to write that row back into
   * `transcriptWindow` and "whichever element changed identity" is a fact this
   * function already knows and the caller would have to re-derive.
   */
  readonly rewrittenMessageId: string | null;
} {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "assistant") continue;
    if (
      interviewLifecycleBlockIndex(
        message.blocks,
        projection,
        allowUnresolvedFallback,
      ) < 0
    ) {
      continue;
    }
    const blocks = withInterviewLifecycleBlocks(
      message.blocks,
      projection,
      allowUnresolvedFallback,
    );
    if (blocks === message.blocks) {
      return { messages, matched: true, rewrittenMessageId: null };
    }
    const next = messages.slice();
    next[index] = { ...message, blocks: [...blocks] };
    return {
      messages: next,
      matched: true,
      rewrittenMessageId: message.messageId,
    };
  }
  return { messages, matched: false, rewrittenMessageId: null };
}

function withInterviewLifecycleState(
  messages: ReadonlyArray<OpenMessage>,
  liveAssistantMessage: LiveAssistantMessage | null,
  projection: InterviewLifecycleProjection,
): {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly liveAssistantMessage: LiveAssistantMessage | null;
  readonly matchedOwner: boolean;
  readonly resolvedPendingOwner: boolean;
  /** See {@link withInterviewLifecycleProjectionPass}'s field of this name. */
  readonly rewrittenMessageId: string | null;
} {
  if (projection.settlementId !== null) {
    const exactMessages = withInterviewLifecycleProjectionPass(
      messages,
      projection,
      false,
    );
    if (exactMessages.matched) {
      return {
        messages: exactMessages.messages,
        liveAssistantMessage,
        matchedOwner: true,
        resolvedPendingOwner: false,
        rewrittenMessageId: exactMessages.rewrittenMessageId,
      };
    }
    if (liveAssistantMessage !== null) {
      const exactLiveMatched =
        interviewLifecycleBlockIndex(
          liveAssistantMessage.blocks,
          projection,
          false,
        ) >= 0;
      const exactLiveBlocks = withInterviewLifecycleBlocks(
        liveAssistantMessage.blocks,
        projection,
        false,
      );
      if (exactLiveMatched) {
        return {
          messages,
          liveAssistantMessage:
            exactLiveBlocks === liveAssistantMessage.blocks
              ? liveAssistantMessage
              : { ...liveAssistantMessage, blocks: exactLiveBlocks },
          matchedOwner: true,
          resolvedPendingOwner: false,
          // The live row is not a window record - it is `liveAssistantMessage`,
          // which both lines hold the same way.
          rewrittenMessageId: null,
        };
      }
    }
  }
  if (liveAssistantMessage !== null) {
    const liveMatched =
      interviewLifecycleBlockIndex(
        liveAssistantMessage.blocks,
        projection,
        true,
      ) >= 0;
    const liveBlocks = withInterviewLifecycleBlocks(
      liveAssistantMessage.blocks,
      projection,
      true,
    );
    if (liveMatched) {
      return {
        messages,
        liveAssistantMessage:
          liveBlocks === liveAssistantMessage.blocks
            ? liveAssistantMessage
            : { ...liveAssistantMessage, blocks: liveBlocks },
        matchedOwner: true,
        resolvedPendingOwner: true,
        rewrittenMessageId: null,
      };
    }
  }
  const unresolvedMessages = withInterviewLifecycleProjectionPass(
    messages,
    projection,
    true,
  );
  return {
    messages: unresolvedMessages.messages,
    liveAssistantMessage,
    matchedOwner: unresolvedMessages.matched,
    resolvedPendingOwner: unresolvedMessages.matched,
    rewrittenMessageId: unresolvedMessages.rewrittenMessageId,
  };
}

function assistantMessageOwnsBlock(
  message: OpenMessage,
  blockId: string,
): boolean {
  return (
    message.role === "assistant" &&
    message.blocks.some((block) => block.blockId === blockId)
  );
}

// Applies a block event to the frozen pre-split row of the active turn that
// owns it, when a steer split left that block still streaming there. A child
// event whose parent lives in such a row follows its parent (the accumulator
// creates it beside the parent). The sibling scan runs only when the active
// row does not own the block (a block's first event, or a carryover event).
// The row's timestamp is deliberately NOT advanced: the frozen row keeps its
// split-time position semantics (mirrors the host's carryover writer and the
// detached writer). Returns null when the event is not a carryover (caller
// falls through to active-row routing).
function applySteerSplitCarryoverEvent(
  state: ChatSessionState,
  assistantIndex: number,
  event: OpenRuntimeEvent,
  witnesses: ImageWitnessStore | null,
): Partial<ChatSessionState> | null {
  if (assistantIndex < 0) return null;
  const active = state.messages[assistantIndex];
  if (active.role !== "assistant" || !("blockId" in event)) return null;
  if (assistantMessageOwnsBlock(active, event.blockId)) return null;
  const siblingIndex = earlierSameTurnRowOwningEventBlock(
    state.messages,
    assistantIndex,
    active.turnId ?? null,
    event,
  );
  if (siblingIndex < 0) return null;
  const sibling = state.messages[siblingIndex];
  if (sibling.role !== "assistant") return null;
  const content = accumulateTurnContent(
    { blocks: sibling.blocks, blocksVersion: sibling.blocksVersion ?? 0 },
    event,
  );
  if (content.blocks === sibling.blocks) return {};
  // `{}` and not `null` when the row is unreachable: `null` here means "this is
  // not a carryover event", and the caller answers it by routing to the ACTIVE
  // row - which is the duplicate-card outcome this function exists to prevent.
  // A sibling we found but cannot write to is still a carryover.
  return (
    rewriteMessageInPlace(
      state,
      sibling.messageId,
      (target) =>
        target.role === "assistant"
          ? {
              ...target,
              blocks: content.blocks,
              ...(target.blocksVersion === undefined
                ? {}
                : { blocksVersion: content.blocksVersion }),
            }
          : target,
      { charge: "now", witnesses },
    ) ?? {}
  );
}

// Finds the EARLIER assistant row of the same turn that owns this event's
// block (or its parent block) - the frozen pre-split row a steer split left
// behind while the block was still streaming. Restricted to same-turn rows so
// a provider blockId reused across turns (e.g. a resumed agent) can never
// resurrect an unrelated old row. Returns -1 when no sibling owns it.
function earlierSameTurnRowOwningEventBlock(
  messages: ReadonlyArray<OpenMessage>,
  activeIndex: number,
  turnId: string | null,
  event: OpenRuntimeEvent,
): number {
  if (turnId === null || !("blockId" in event)) return -1;
  const parentBlockId =
    "parentBlockId" in event && typeof event.parentBlockId === "string"
      ? event.parentBlockId
      : null;
  for (let index = activeIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    // Steered user rows sit between split siblings: skip, don't stop.
    if (message.role !== "assistant" || message.turnId !== turnId) continue;
    if (
      assistantMessageOwnsBlock(message, event.blockId) ||
      (parentBlockId !== null &&
        assistantMessageOwnsBlock(message, parentBlockId))
    ) {
      return index;
    }
  }
  return -1;
}

// Apply a detached backgrounded-subagent event to the SETTLED message that owns
// its card (its spawning turn already ended), so the card keeps updating instead
// of being dropped (no active turn) or mis-applied to a later turn's row. Returns
// null when no message owns the block (caller falls back to active-turn routing).
function applyEventToOwningMessage(
  state: ChatSessionState,
  event: OpenRuntimeEvent,
  ownerBlockId: string,
  witnesses: ImageWitnessStore | null,
): Partial<ChatSessionState> | null {
  const index = state.messages.findIndex((message) =>
    assistantMessageOwnsBlock(message, ownerBlockId),
  );
  if (index < 0) return null;
  const target = state.messages[index];
  if (target.role !== "assistant") return null;
  const content = accumulateTurnContent(
    { blocks: target.blocks, blocksVersion: target.blocksVersion ?? 0 },
    event,
  );
  if (content.blocks === target.blocks) return {};
  return (
    rewriteMessageInPlace(
      state,
      target.messageId,
      (message) =>
        message.role !== "assistant"
          ? message
          : {
              ...message,
              blocks: content.blocks,
              ...(message.blocksVersion === undefined
                ? {}
                : { blocksVersion: content.blocksVersion }),
              // Preserve the settled row's `timestamp` (its completed-at). A
              // detached subagent's later activity must NOT advance the turn's
              // completed-at / cache token - the host detached writer only
              // replaces blocks/blocksVersion, and this mirrors it so the turn
              // doesn't appear to "complete later".
            },
      { charge: "now", witnesses },
    ) ?? {}
  );
}

/**
 * Reduces a single runtime delta event onto the session state, and remembers
 * the cards it opened.
 *
 * The memory is kept HERE rather than inside the reducer because it is one
 * fact about one event kind, and every branch below would otherwise have to
 * carry it. Recorded only when the event actually landed - `applied === state`
 * is the reducer's own identity signal for "dropped" - so a start that was
 * refused (no active turn, say) does not leave a note that would make its
 * legitimate re-delivery look like a repeat.
 */
function applyContentBlockDelta(
  state: ChatSessionState,
  event: OpenRuntimeEvent,
  witnesses: ImageWitnessStore | null,
  targetTurnId: string | null | undefined,
): Partial<ChatSessionState> {
  const applied = reduceContentBlockDelta(
    state,
    event,
    witnesses,
    targetTurnId,
  );
  if (applied === state) return applied;
  if (
    event.type === "text.delta" &&
    state.liveAssistantMessage !== null &&
    applied.liveAssistantMessage !== undefined &&
    applied.liveAssistantMessage !== null
  ) {
    noteLiveTextAppend(
      state.liveAssistantMessage.blocks,
      applied.liveAssistantMessage.blocks,
      event.blockId,
      event.delta,
    );
  }
  if (!isSubagentCardOpeningEvent(event)) return applied;
  if (state.openedSubagentCardBlockIds.has(event.blockId)) return applied;
  const opened = new Set(state.openedSubagentCardBlockIds);
  addWithFifoEviction(
    opened,
    event.blockId,
    MAX_OPENED_SUBAGENT_CARD_BLOCK_IDS,
  );
  return { ...applied, openedSubagentCardBlockIds: opened };
}

// Reduces a single runtime delta event onto the session state. The branches map
// one-to-one to the distinct block/delta kinds; flattening that mapping is
// clearer than threading the dispatch through extra indirection.
// eslint-disable-next-line complexity
function reduceContentBlockDelta(
  state: ChatSessionState,
  event: OpenRuntimeEvent,
  witnesses: ImageWitnessStore | null,
  targetTurnId: string | null | undefined,
): Partial<ChatSessionState> {
  const effectiveTurnId =
    eventTurnIdOf(event) ??
    (targetTurnId !== undefined
      ? targetTurnId
      : (state.activeTurn?.turnId ??
        state.liveAssistantMessage?.turnId ??
        null));
  const assistantIndex = findAssistantMessageIndex(
    state.messages,
    effectiveTurnId,
  );
  // Detached backgrounded-subagent activity: its card lives in an earlier,
  // already-settled message. Route the event to that message when the active
  // turn's row does not own the block, so the card keeps updating live. Gated to
  // subagent-context events; the active turn's own subagent skips this.
  const detachedTarget = detachedSubagentOwnerTarget(event);
  if (
    detachedTarget !== null &&
    !activeTurnOwnsBlock(
      state,
      assistantIndex,
      detachedTarget.ownerBlockId,
      effectiveTurnId,
    )
  ) {
    const routed = applyEventToOwningMessage(
      state,
      event,
      detachedTarget.ownerBlockId,
      witnesses,
    );
    if (routed !== null) return routed;
    // A detached event whose owning message is gone must NOT fall through to
    // the active turn: the accumulator would append its terminal as a duplicate
    // top-level card on an unrelated turn. The owner is its only legitimate
    // target, so drop it (identity = no-op) instead.
    //
    // Gated on `ownerMustExist`, which is the direct question and not the
    // `parentBlockId`-versus-own-`blockId` proxy this used to read. That proxy
    // was sound only while the transcript was whole: on the windowed line a
    // `subagent.progress/completed` names its own card's block and that card's
    // row is EVICTABLE, so a background subagent outliving its spawning turn
    // finds its owner gone for a reason that has nothing to do with the event
    // - and synthesizes its progress or completion under whatever turn happens
    // to be active. Those two are `ownerMustExist` now, so they still drop.
    //
    // What must NOT drop is an event that opens its own card FOR THE FIRST
    // TIME, because "no owner" is its normal starting condition rather than
    // evidence of anything. `subagent.started` is that event, and dropping it
    // took the subagent card with it - see `detachedSubagentOwnerTarget`.
    //
    // A REPEAT of a start is the other thing entirely, and the exemption above
    // is a door it would otherwise walk straight through. The accumulator
    // deliberately accepts a `subagent.started` re-emitted after its turn has
    // COMPLETED - Codex resolves the agent nickname asynchronously and re-emits
    // when it lands - so on the windowed line that late arrival can find its
    // row evicted while a newer turn is running, which is the synthesis case
    // exactly. The session's own memory is what separates the two, because
    // nothing on the wire does: a `blockDelta` carries no turn identity, and a
    // re-emit is otherwise indistinguishable from a start.
    //
    // Dropping is safe precisely because eviction is recoverable: the row is
    // re-served whole by the range that re-hydrates it, carrying this update
    // already folded in. Falling through is not - it writes a card under a turn
    // that never spawned it, and no later frame corrects that.
    if (
      detachedTarget.ownerMustExist ||
      state.openedSubagentCardBlockIds.has(detachedTarget.ownerBlockId)
    ) {
      return state;
    }
  }
  // Steer-split carryover: a block that was still STREAMING when a steered
  // user message split the turn lives in an EARLIER assistant row of the SAME
  // turn (the split freezes that row and continues in a fresh one). Route the
  // block's later events - deltas, completion - to the row that owns it, so
  // the block completes in place above the steer bubble instead of
  // re-materializing as a duplicate in the continuation row.
  const carryoverRouted = applySteerSplitCarryoverEvent(
    state,
    assistantIndex,
    event,
    witnesses,
  );
  if (carryoverRouted !== null) return carryoverRouted;
  // A background workflow can start its next agent after its own turn, when no
  // turn runs or while an unrelated one does. That card belongs in the settled
  // message that holds the workflow.
  const detachedParentBlockId = detachedParentOfNewCard(
    state,
    assistantIndex,
    effectiveTurnId,
    event,
  );
  if (detachedParentBlockId !== null) {
    const routed = applyEventToOwningMessage(
      state,
      event,
      detachedParentBlockId,
      witnesses,
    );
    if (routed !== null) return routed;
  }
  if (assistantIndex >= 0) {
    const target = state.messages[assistantIndex];
    if (target.role !== "assistant") {
      return state;
    }
    // The ACTIVE TURN's row - the highest-frequency writer in the store, and
    // the one the consumer sweep missed. It goes through the same window
    // write-through as the row-targeted appliers: `state.messages` is DERIVED
    // on the windowed line, so accumulating into it alone meant the next
    // appended event republished from the window and erased everything
    // streamed since the last snapshot. The row is at the tail and hydrated by
    // construction, which is why this reads as "always worked" - being
    // hydrated is what makes the write land, not what makes it survive.
    //
    // `deferred` because this runs per buffered delta on a GROWING row; the
    // byte figure is trued up before eviction reads it.
    const content = accumulateTurnContent(
      {
        blocks: target.blocks,
        blocksVersion: target.blocksVersion ?? 0,
      },
      event,
    );
    if (content.blocks === target.blocks) return state;
    const streamed = rewriteMessageInPlace(
      state,
      target.messageId,
      (message) =>
        message.role !== "assistant"
          ? message
          : {
              ...message,
              blocks: content.blocks,
              ...(message.blocksVersion === undefined
                ? {}
                : { blocksVersion: content.blocksVersion }),
              timestamp: event.timestamp,
            },
      { charge: "deferred", witnesses },
    );
    const clearLive =
      state.liveAssistantMessage !== null &&
      state.liveAssistantMessage.turnId === effectiveTurnId;
    return {
      ...(streamed ?? {}),
      ...(clearLive ? { liveAssistantMessage: null } : {}),
    };
  }

  const activeTurn = state.activeTurn;
  if (activeTurn === null) {
    // The turn already settled (activeTurn cleared - e.g. on disconnect, which
    // nulls activeTurn but keeps the not-yet-materialized live row). ONLY a
    // terminal turn event for that row may still apply here, finalizing its
    // in-flight blocks so it never freezes with a spinner. Every other event is
    // dropped, as before: with no active turn there is nothing legitimate for a
    // non-terminal delta to mutate, and admitting one would re-open a streaming
    // block on a frozen row. (A terminal turn event carries `turnId`; after the
    // narrow it is always present, so match it directly.)
    if (
      event.type !== "turn.completed" &&
      event.type !== "turn.stopped" &&
      event.type !== "turn.interrupted"
    ) {
      return state;
    }
    const live = state.liveAssistantMessage;
    if (live === null) return state;
    if (event.turnId !== live.turnId) return state;
    const settledContent = accumulateTurnContent(
      { blocks: [...live.blocks], blocksVersion: live.blocksVersion },
      event,
    );
    if (settledContent.blocksVersion === live.blocksVersion) return state;
    return {
      liveAssistantMessage: {
        ...live,
        blocks: settledContent.blocks,
        blocksVersion: settledContent.blocksVersion,
        timestamp: event.timestamp,
      },
    };
  }
  if (effectiveTurnId !== activeTurn.turnId) {
    return state;
  }
  const liveAssistant = liveAssistantForActiveTurn(
    state.liveAssistantMessage,
    activeTurn,
  );
  const priorBlocks = liveAssistant.blocks;
  const content = accumulateTurnContent(
    {
      blocks: [...priorBlocks],
      blocksVersion: liveAssistant.blocksVersion,
    },
    event,
  );
  if (content.blocksVersion === liveAssistant.blocksVersion) return state;
  return {
    liveAssistantMessage: {
      ...liveAssistant,
      blocks: content.blocks,
      blocksVersion: content.blocksVersion,
      timestamp: event.timestamp,
    },
  };
}

/**
 * The parent block a new subagent or workflow card names, when the active turn
 * holds neither the card nor that parent. Null for every other event.
 */
function detachedParentOfNewCard(
  state: ChatSessionState,
  assistantIndex: number,
  effectiveTurnId: string | null,
  event: OpenRuntimeEvent,
): string | null {
  if (!isSubagentCardOpeningEvent(event)) return null;
  const parentBlockId = event.parentBlockId ?? null;
  if (parentBlockId === null) return null;
  const activeTurnOwnsCardOrParent = [event.blockId, parentBlockId].some(
    (blockId) =>
      activeTurnOwnsBlock(state, assistantIndex, blockId, effectiveTurnId),
  );
  return activeTurnOwnsCardOrParent ? null : parentBlockId;
}

function findAssistantMessageIndex(
  messages: ReadonlyArray<OpenMessage>,
  turnId: string | null,
): number {
  if (turnId === null) return -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant" && message.turnId === turnId) {
      return index;
    }
  }
  return -1;
}

function snapshotPreviousTurnId(
  activeTurn: ChatActiveTurn | null,
  liveAssistant: LiveAssistantMessage | null,
  snapshotActiveTurn: ChatActiveTurn | null,
): string | null {
  const nextTurnId = snapshotActiveTurn?.turnId ?? null;
  if (activeTurn !== null && activeTurn.turnId !== nextTurnId) {
    return activeTurn.turnId;
  }
  if (liveAssistant !== null && liveAssistant.turnId !== nextTurnId) {
    return liveAssistant.turnId;
  }
  return activeTurn?.turnId ?? liveAssistant?.turnId ?? null;
}

/**
 * What `messages` becomes across a turn transition, on either line.
 *
 * The two lines differ in WHERE the records live, which is the whole reason
 * this is one function rather than a conditional at the call site. On the
 * windowed line both the frozen row and the steer remap have already been
 * applied to the window, so the published array is simply re-derived from it -
 * and re-derived only when the window actually moved, so an ordinary turn
 * transition hands subscribers the same array identity they already had. On
 * the legacy line there is no window, so the same two edits are made to the
 * array directly.
 */
function turnStateMessages(input: {
  readonly windowed: boolean;
  readonly previousMessages: ReadonlyArray<OpenMessage>;
  readonly previousWindow: TranscriptWindow;
  readonly nextWindow: TranscriptWindow;
  readonly materialized: OpenMessage | null;
  readonly turnIds: {
    readonly previousTurnId: string | null;
    readonly nextTurnId: string | null;
  };
}): ReadonlyArray<OpenMessage> {
  if (input.windowed) {
    return input.nextWindow === input.previousWindow
      ? input.previousMessages
      : hydratedRecords(input.nextWindow).messages;
  }
  const base =
    input.materialized === null
      ? input.previousMessages
      : [...input.previousMessages, input.materialized];
  return messagesForTurnStateChange(base, input.turnIds);
}

/**
 * The per-record rewrite a steer restart implies, or `null` when it is a no-op.
 *
 * ONE definition with two appliers, because the two transcript lines hold their
 * records in different places: {@link messagesForTurnStateChange} maps the
 * legacy line's published array with it, and `mapWindowMessages` maps the
 * window with it. Stated once rather than twice - a second copy of a predicate
 * this quiet is the kind that drifts without either copy looking wrong.
 */
function turnRemapFor(turnIds: {
  readonly previousTurnId: string | null;
  readonly nextTurnId: string | null;
}): ((message: OpenMessage) => OpenMessage) | null {
  const previousTurnId = turnIds.previousTurnId;
  const nextTurnId = turnIds.nextTurnId;
  if (
    previousTurnId === null ||
    nextTurnId === null ||
    previousTurnId === nextTurnId
  ) {
    return null;
  }
  return (message: OpenMessage): OpenMessage =>
    message.role === "assistant" && message.turnId === previousTurnId
      ? { ...message, turnId: nextTurnId }
      : message;
}

function messagesForTurnStateChange(
  messages: ReadonlyArray<OpenMessage>,
  turnIds: {
    readonly previousTurnId: string | null;
    readonly nextTurnId: string | null;
  },
): ReadonlyArray<OpenMessage> {
  const remap = turnRemapFor(turnIds);
  return remap === null ? messages : messages.map(remap);
}

/**
 * The row a settling turn's live assistant must be frozen into, or `null`.
 *
 * Returns the RECORD rather than a rewritten array, because the two lines put
 * it in different places and only the caller knows which one it is on: the
 * legacy line appends it to `state.messages`, the windowed line appends it to
 * the window's live records. Handing back an array here is what made the
 * windowed line lose it - `state.messages` is derived from `transcriptWindow`
 * there, so the append survived only until the next windowed frame of any kind
 * republished the array from a window that never received the row.
 */
function materializedLiveAssistant(
  messages: ReadonlyArray<OpenMessage>,
  liveAssistant: LiveAssistantMessage | null,
  turnIds: {
    readonly previousActiveTurnId: string | null;
    readonly previousActiveTurnStatus?: ChatActiveTurn["status"];
    readonly nextActiveTurnId: string | null;
  },
): OpenMessage | null {
  if (liveAssistant === null) return null;
  if (
    liveAssistant.blocks.length === 0 &&
    turnIds.previousActiveTurnStatus === "starting"
  )
    return null;
  if (liveAssistantCoveredByMessages(liveAssistant, messages)) return null;
  if (
    turnIds.nextActiveTurnId !== null &&
    liveAssistant.turnId === turnIds.nextActiveTurnId
  ) {
    return null;
  }
  if (
    turnIds.previousActiveTurnId !== null &&
    liveAssistant.turnId === turnIds.previousActiveTurnId &&
    turnIds.nextActiveTurnId !== null
  ) {
    return null;
  }
  // Invariant: a frozen (materialized) assistant row can never contain a
  // `streaming` action block. The terminal `blockDelta` normally finalizes the
  // live blocks before this runs (onTurnStateChanged flushes the delta buffer
  // first); this is the safety net for when that delta was dropped/reordered.
  // A genuine steer-restart never reaches here - it is handled by the terminal
  // delta plus the live-row remap to the new turn (the prev===live && next
  // guard above returns early), so this path cannot reliably distinguish
  // "superseded" from "interrupted" and uses the generic cut-off status. The
  // authoritative status (and any "superseded") arrives with the next snapshot.
  return assistantMessageFromLiveAssistant(liveAssistant, "interrupted");
}

function assistantMessageFromLiveAssistant(
  liveAssistant: LiveAssistantMessage,
  fallbackStatus: FinalizedActionStatus,
): Extract<OpenMessage, { role: "assistant" }> {
  // Spread converts the readonly live blocks to the mutable array the accumulator
  // signature takes (it does not mutate in place).
  const liveBlocks = [...liveAssistant.blocks];
  // Finalize the row's streaming blocks for this transient safety-net placeholder,
  // but keep a still-`streaming` (backgrounded) subagent card "running" - mirroring
  // the accumulator's terminal handling. Force-finalizing it to `interrupted` here
  // would briefly flicker a legitimately-running detached subagent until the host's
  // authoritative snapshot (which carries the real status) replaces this row.
  const finalizedBlocks = reopenStreamingSubagentBlocks(
    liveBlocks,
    finalizeStreamingActionBlocks(
      liveBlocks,
      liveAssistant.timestamp,
      fallbackStatus,
    ),
  );
  const ownerMessageId = liveAssistant.imageResolutionOwnerMessageId;
  const imageResolutions =
    ownerMessageId === undefined
      ? liveAssistant.imageResolutions.map((resolution) => resolution.entry)
      : liveAssistant.imageResolutions
          .filter((resolution) => resolution.messageId === ownerMessageId)
          .map((resolution) => resolution.entry);
  return {
    role: "assistant",
    // This frozen row is a transient safety-net placeholder that the host's
    // authoritative snapshot replaces. Mark the stand-in id so fork actions can
    // wait for a durable assistant message id from persistence.
    messageId: transientLiveAssistantMessageId(liveAssistant.turnId),
    sender: liveAssistant.sender,
    blocks: finalizedBlocks,
    startedAt: liveAssistant.startedAt,
    blocksVersion: liveAssistant.blocksVersion,
    timestamp: liveAssistant.timestamp,
    turnId: liveAssistant.turnId,
    usage: null,
    reasoningEffort: liveAssistant.reasoningEffort,
    serviceTier: liveAssistant.serviceTier,
    // Unlike the two above - mirrored from `ChatActiveTurn`, which knows what
    // the user PICKED - the credential a spawn used is a host-side fact this
    // transient placeholder never receives. Left null rather than guessed: the
    // authoritative snapshot that replaces this row carries the real value, and
    // a wrong `null` here would only ever be visible for the moment before it.
    envCredentialVar: null,
    imageResolutions,
  };
}

function liveAssistantForActiveTurnState(input: {
  readonly current: LiveAssistantMessage | null;
  readonly previousTurnId: string | null;
  readonly activeTurn: ChatActiveTurn;
  readonly messages: ReadonlyArray<OpenMessage>;
}): LiveAssistantMessage | null {
  const current =
    input.current !== null &&
    input.previousTurnId !== null &&
    input.current.turnId === input.previousTurnId &&
    input.current.turnId !== input.activeTurn.turnId
      ? { ...input.current, turnId: input.activeTurn.turnId }
      : input.current;
  if (
    current !== null &&
    liveAssistantCoveredByMessages(current, input.messages)
  ) {
    return null;
  }
  if (
    input.messages.some(
      (message) =>
        message.role === "assistant" &&
        message.turnId === input.activeTurn.turnId,
    )
  ) {
    return null;
  }
  return liveAssistantForActiveTurn(current, input.activeTurn);
}

function liveAssistantForTurnStateFrame(input: {
  readonly current: LiveAssistantMessage | null;
  readonly previousTurnId: string | null;
  readonly previousTurnStatus?: ChatActiveTurn["status"];
  readonly activeTurn: ChatActiveTurn | null;
  readonly messages: ReadonlyArray<OpenMessage>;
}): LiveAssistantMessage | null {
  if (input.activeTurn === null) {
    if (
      liveAssistantCoveredByMessages(input.current, input.messages) ||
      (input.previousTurnStatus === "starting" &&
        input.current !== null &&
        input.current.blocks.length === 0)
    ) {
      return null;
    }
    return input.current;
  }
  return liveAssistantForActiveTurnState({
    current: input.current,
    previousTurnId: input.previousTurnId,
    activeTurn: input.activeTurn,
    messages: input.messages,
  });
}

function liveAssistantForActiveTurn(
  current: LiveAssistantMessage | null,
  activeTurn: ChatActiveTurn,
): LiveAssistantMessage {
  if (current !== null && current.turnId === activeTurn.turnId) {
    return current;
  }
  return {
    turnId: activeTurn.turnId,
    sender: {
      type: "agent",
      harnessId: activeTurn.harnessId,
      agentId: activeTurn.model,
      displayName: activeTurn.model,
      // Live assistant turns never participate in inter-agent broker
      // threads; replies are meaningful only on `role: "user"` agent senders.
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [],
    startedAt: activeTurn.startedAt,
    blocksVersion: 0,
    imageResolutions: [],
    imageResolutionOwnerMessageId: null,
    imageResolutionsVersion: 0,
    timestamp: activeTurn.updatedAt,
    reasoningEffort: activeTurn.reasoningEffort,
    serviceTier: activeTurn.serviceTier,
  };
}

function liveAssistantCoveredByMessages(
  liveAssistant: LiveAssistantMessage | null,
  messages: ReadonlyArray<OpenMessage>,
): boolean {
  if (liveAssistant === null) return true;
  return messages.some(
    (message) =>
      message.role === "assistant" && message.turnId === liveAssistant.turnId,
  );
}

function activeTurnStatusOf(
  turn: ChatActiveTurn | null,
): ChatActiveTurn["status"] | undefined {
  return turn?.status;
}

/**
 * The pending rows with the one `clientActionId` names marked as acknowledged
 * by the host; the same array when none is, or it already was.
 */
function withHostAcknowledged(
  messages: ReadonlyArray<PendingUserMessage>,
  clientActionId: string,
): ReadonlyArray<PendingUserMessage> {
  const index = messages.findIndex(
    (message) => message.clientActionId === clientActionId,
  );
  if (index === -1 || messages[index].hostAcknowledged) return messages;
  return messages.with(index, { ...messages[index], hostAcknowledged: true });
}

/** `held` with each settlement `requests` carries; `held` itself when none is new. */
function withSettledRequests(
  held: ReadonlyMap<string, ChatRequestSettlement>,
  requests: ReadonlyArray<ChatRequest>,
): ReadonlyMap<string, ChatRequestSettlement> {
  let next: Map<string, ChatRequestSettlement> | null = null;
  for (const { id, settlement } of requests) {
    if (settlement === null || held.has(id)) continue;
    next ??= new Map(held);
    next.set(id, settlement);
  }
  return next ?? held;
}
