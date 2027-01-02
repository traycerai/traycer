import {
  localAttachmentEligible,
  primaryHistory,
  useLocalChatAttachmentLog,
} from "./use-local-chat-attachment-log";
import {
  ChatComputerMoving,
  useTaskOutcome,
  TaskCanvasBlocked,
} from "@/hooks/epic/use-task-computer-move";
import { ChatWaitLine } from "../first-chat-wait";
import { useMovingHost } from "@/stores/settings/move-activity";
import {
  publicIdOfHeldChat,
  publicIdOfListedChat,
  statedCloudChatPublicId,
} from "@/lib/chats/held-chat-public-id";
import {
  heldPromptActions,
  transcriptQueue,
  transcriptPendingRows,
  transcriptSendSource,
} from "@/components/chat/transcript-queue";
import { useAwayChatDraft } from "./use-away-chat-draft";
import { useFocusedLiveMessage } from "@/components/courier/use-focused-live-message";
import { computerReturnPossible } from "@/stores/chats/chat-owner-return";
import { unreadSource } from "@/components/courier/unread-reply";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  ChatModelContext,
  useChatModelScope,
} from "@/components/chat/chat-model-label";
import {
  CalmChatWait,
  ChatRecovery,
  ChatPreparation,
} from "../first-chat-wait";
import {
  FirstChatInstance,
  isFirstChatHidden,
  useFirstChatHidden,
  useFirstTranscript,
} from "../first-chat-pending";
import { CHAT_SET_ASIDE_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatUnreadScope } from "@/components/courier/courier-thread-provider";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { threadBotId } from "@/stores/epics/open-epic/projection-helpers";
import { cn } from "@/lib/utils";
import {
  AGENT_CHAT_NOTICE,
  chatPowersNotice,
  conflictChatNotice,
  unavailableAccessNotice,
  unconfirmedAccessNotice,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  ChatReadOnlyReasonContext,
  closedInputForTask,
  type ChatReadOnlyReason,
} from "./chat-read-only-reason-context";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { TASK_MOVING_MESSAGE } from "@/lib/task-move/task-move-progress";
import type { CreateChatResponseV17 } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatAccessVerdict } from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { usePublishedChatOwner } from "@/lib/chats/published-chat-owner";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import {
  opensOnCopy,
  useChatPeer,
  type ChatPeerState,
} from "@/lib/chats/chat-peer-state";
import {
  clearChatLiveMove,
  endPendingChatMove,
  endPendingChatMoveOnHost,
  settleChatLiveMoveFromStream,
  isEarlierMoveClose,
  useChatLiveMove,
  type ChatLiveMoveState,
} from "@/lib/chats/chat-live-move-state";
import { useChatLiveTransferTargetHostId } from "@/lib/chats/chat-serving-witness";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { SandboxSetupTaskTranscript } from "@/components/sandbox-setup/sandbox-setup-task-transcript";
import type { ChatCatchingUpReason } from "@traycer/protocol/host/chat-serving/index";
import { ComposerDropPane } from "@/components/chat/composer/composer-drop-pane";
import {
  OpenRequestsShownContext,
  useOpenRequestsShownSlot,
} from "@/components/chat/open-requests-shown";
import {
  useDetailedViewForLink,
  useLandedViewPick,
} from "@/stores/courier/courier-detailed-view-store";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { DetailedBotScope } from "@/components/courier/detailed-bot-scope";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import { ChatGreetingHeader } from "@/components/task-bots/intro-conversation";
import { useNewBotUnwritten } from "@/components/task-bots/new-bot-conversation";
import { transcriptOpening } from "@/lib/bots-in-tasks/bot-greeting-row";
import { markEmptyBotUngreeted } from "@/stores/task-bots/chat-greeting-store";
import {
  CourierJudgingApprovalsContext,
  CourierOldHistoryContext,
  CourierBotDoingContext,
  CourierSkinContext,
  CourierWorkingContext,
  botChatView,
  useCourierSkin,
} from "@/components/courier/courier-skin-context";
import { courierBotDoing } from "@/components/courier/courier-bot-doing";
import { withHeldReplyQuote } from "@/components/courier/courier-reply-quote";
import {
  ChatSessionHandleContext,
  PublishedCloudChatHistoryContext,
  type PublishedCloudChatHistoryInfo,
} from "@/components/courier/chat-history-fact";
import { ChatHistoryIssueNotice } from "./chat-history-issue-notice";
import {
  useChatViewPending,
  useTranscriptHeldForList,
  useCourierChatSkin,
  useCourierViewSwitchOffered,
  useIsCourierChat,
  useDrawnOldHistory,
  courierHasMessages,
  useMarkCourierChatSeen,
  OpeningBotContext,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
import type {
  ChatOldHistory,
  ChatHistoryFact,
} from "@traycer/protocol/host/epic/chat-records";
import { STARTING_CONTROLS_CLASS } from "@/components/chat/composer/composer-frame";
import { useFirstChatPaint } from "./use-first-chat-paint";
import { useNotePainted } from "./use-note-painted";
import {
  ChatFirstPaintContext,
  FirstComposerContext,
  ChatReadyForTypingContext,
} from "@/components/chat/chat-first-paint";
import { TranscriptShownContext } from "@/components/chat/transcript-shown-context";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import {
  dropStartupKeysFor,
  type StartupChatTile,
} from "@/lib/composer/startup-keys";
import {
  OpeningChatTerminal,
  ChatLowerDock,
} from "@/components/chat/composer/opening-chat-composer";
import { OpeningComposerContext } from "@/components/chat/composer/opening-chat-composer-context";
import { keepReturningBox } from "@/lib/composer/returning-box";
import {
  boxSandboxOf,
  sandboxLineTakesMove,
  UNREACHABLE_SANDBOX_COPY_NOTICE,
  footerReplacesBox,
  resolveChatSandbox,
  type ChatBoxSandbox,
  type ChatSandboxLine,
  type ChatSandboxState,
  type ChatSandboxView,
} from "@/lib/sandboxes/chat-sandbox-state";
import {
  chatSandboxStateLine,
  sandboxFooterLine,
  sandboxWaitLine,
} from "./chat-sandbox-state-line";
import {
  ChatSandboxFooterBlocksComposerContext,
  ChatSandboxLineContext,
  ChatStateLineContext,
  type ChatStateLine,
} from "./chat-state-line";
import {
  ChatTileCompositionContext,
  reportChatTileComposing,
  useChatTileComposition,
} from "@/components/chat/composer/composer-composition";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { reportSentChatMessage } from "@/components/share-on-x/sent-messages";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import {
  useChatSandboxStart,
  useHeldChatMessage,
  type ChatSandboxStart,
} from "@/hooks/sandboxes/use-chat-sandbox-start";
import { useSandboxSendRefusal } from "@/hooks/sandboxes/use-sandbox-send-refusal";
import { useViewBehind } from "@/hooks/chats/use-view-behind";
import {
  useLiveChatSandboxState,
  type HostCopyOnScreen,
} from "@/hooks/sandboxes/use-live-chat-sandbox-state";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import { TaskSandboxEndDetails } from "@/components/hosts/task-sandbox-end-details";
import { Button } from "@/components/ui/button";
import { useBoundSandboxSend } from "@/hooks/sandboxes/use-bound-sandbox-send";
import { PendingSandboxSendForChat } from "@/components/sandboxes/pending-sandbox-sends";
import { SandboxReadyLineForChat } from "@/components/sandboxes/pending-sandbox-sends";
import { queuedPromptHasBegun } from "@/stores/chats/chat-effective-queue";
import { useFollowedFallbackProfileLabels } from "@/components/chat/fallback/fallback-identity";
import { ChatSandboxDestroyedLine } from "@/components/chat/chat-sandbox-destroyed-line";
import { TranscriptFadeTargetContext } from "@/components/chat/transcript-enter-fade";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import {
  memo,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  ChatOpencodeLineContext,
  ChatOpencodeLineHeldContext,
} from "@/hooks/harnesses/chat-opencode-line-context";
import { chatOpencodeLine } from "@/lib/chat/opencode-line";
import { ChatRetirementHoldContext } from "@/components/chat/composer/chat-retirement-hold-context";
import type { SetupCardWindowIdentity } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  useMeasuredElement,
  type MeasuredElement,
} from "@/hooks/ui/use-measured-element-height";
import {
  useChatMessageActions,
  type ChatForkParent,
} from "./use-chat-message-actions";
import {
  useChatQueueActions,
  type ChatQueueActionsResult,
} from "./use-chat-queue-actions";
import {
  useQueueEditWorkspace,
  type QueueEditWorkspace,
} from "./use-queue-edit-workspace";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  useFollowedAccounts,
  type FollowedAccounts,
} from "@/hooks/providers/use-providers-list-query";
import { TombstonedProfileProvider } from "@/components/chat/tombstoned-profile-provider";
import type { InterviewAnswer } from "@traycer/protocol/persistence/epic/schemas";
import { importedProvenance } from "@traycer/protocol/persistence/epic/chat-events";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import type {
  BackgroundItem,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeBinding,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
  type ChatTranscriptLayoutHandle,
} from "@/components/chat/chat-messages";
import {
  jumpLandingPlace,
  jumpToOpenAt,
} from "@/components/chat/chat-messages-scroll-helpers";
import {
  isWaitingServiceMessage,
  localSendHiddenPromptIds,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import {
  ChatForkDialog,
  type ChatForkDialogTarget,
} from "@/components/chat/chat-fork-dialog";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
  type DiffRowTarget,
} from "@/components/chat/chat-diff-target";
import {
  ChatHoldDetailedRowContext,
  ChatScrollToBlockContext,
  type ChatScrollCardKind,
  type HoldDetailedRow,
} from "@/components/chat/chat-scroll-to-block";
import { PENDING_CARD_HIGHLIGHT_DURATION_MS } from "@/components/chat/chat-navigation-highlight";
import {
  ChatLoadAutofocusContext,
  useChatLoadFocusHold,
} from "@/components/chat/chat-load-focus-hold";
import { PaneActivationFocusIntentContext } from "@/components/epic-canvas/pane-activation";
import {
  ChatPlanActionsContext,
  type ChatPlanActionsContextValue,
} from "@/components/chat/chat-plan-actions-context";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import {
  ChatSurfaceAttentionContext,
  createChatSurfaceAttention,
} from "@/components/chat/chat-surface-attention-context";
import {
  WorkingVerbContext,
  useWorkingVerb,
} from "@/components/chat/working-verb";
import {
  ThinkingTokensSourceContext,
  type ThinkingTokensSource,
} from "@/components/chat/thinking-tokens-source";
import { computeEffectiveContextUsage } from "@/components/chat/context-usage";
import { ContextUsageChip } from "@/components/chat/context-usage-chip";
import { ChatRestoreProvider } from "@/components/chat/chat-restore-context";
import { RevertOnEditDialog } from "@/components/chat/segments/revert-on-edit-dialog";
import { SteerSettingsConflictDialog } from "@/components/chat/segments/steer-settings-conflict-dialog";
import {
  HeldSendContext,
  UnsentSendContext,
  type LocalSend,
  WaitingSendContext,
} from "@/components/chat/waiting-send-context";
import {
  hostAccumulatedChangeRows,
  accumulatedSummarySetComplete,
  undeliveredHostChangeCount,
} from "@/lib/chat/accumulated-change-rows";
import { useAccumulatedChangeRows } from "@/lib/chat/use-accumulated-change-rows";
import { TeardownCommitDialog } from "@/components/worktree/teardown-commit-dialog";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import {
  droppedRunDirectoriesFromDraft,
  teardownHolderSetDrifted,
  worktreeDraftCommitsRebind,
  worktreesLeftByQueueEdit,
} from "@/lib/worktree/owner-teardown-snapshot";
import {
  takeArmedTeardownSubmit,
  worktreeCommitCaptureIsStale,
  type ArmedTeardownSubmit,
  type WorktreeCommitCapture,
} from "@/lib/worktree/worktree-commit-capture";
import { useOwnerTeardownSnapshot } from "@/hooks/worktree/use-owner-teardown-snapshot";
import {
  queueEditOpenForChat,
  queueEditStagingIsOpen,
  queueEditStagingKey,
  readStagedWorktreeIntent,
  stagedWorktreeIntentRevision,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { pinnedTodoSnapshotsEqual } from "@/components/chat/chat-pinned-todos";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { isQueuedPersonReaction } from "@/lib/chat/person-reaction-rows";
import {
  courierReactionsEqual,
  pairCourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import { CourierReactionsContext } from "@/components/courier/courier-reactions-context";
import { ChatSendOffReasonContext } from "@/components/chat/chat-send-off-reason-context";
import { usePersonReactionsValue } from "@/components/epic-canvas/renderers/use-person-reactions-value";
import {
  usePaintedChatRows,
  useJudgingApprovalIds,
} from "@/components/chat/use-painted-chat-rows";
import type { WorkerSkillChangesByTurn } from "@/components/chat/worker-skill-changes";
import {
  QuoteSinkContext,
  chatQuoteDestination,
  type ReadQuoteDestination,
} from "@/components/chat/quote/quote-sink-context";
import { workerQuoteDestination } from "@/components/chat/quote/worker-quote";
import { WorkerSkillChangesContext } from "@/components/chat/worker-skill-changes-context";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
} from "@/components/chat/chat-quote-jump";
import type { ChatMessageActions } from "@/components/chat/chat-message";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import {
  OTHER_TAB_WAITING,
  type ShowTabBlocked,
} from "@/components/chat/composer/use-draft-handover";
import type {
  ChatComposerSideChatInput,
  ChatComposerSubmitInput,
} from "@/components/chat/composer/chat-composer";
import {
  sideChatPlacementForTile,
  startSideChat,
} from "@/lib/commands/actions/start-side-chat";
import {
  openAskedThread,
  openForkedThread,
  sideConversationOf,
} from "@/lib/bots-in-tasks/start-thread";
import type { CancelFn } from "@/lib/commands/actions/new-chat";
import {
  threadForkWorktreeIntent,
  visibleWorktreeIntent,
} from "@/lib/worktree/fork-workspace-seed";
import { useShownPayer } from "@/hooks/traycer-accounts/use-shown-payer";
import { readMessageAccount } from "@/lib/traycer-accounts/traycer-accounts";
import {
  useChatById,
  useEpicPermissionRole,
  useEpicChatPendingMove,
  useEpicChatRetraction,
  useOpenEpicId,
  useOwnerCheckedLiveChatTitle,
  type ChatTitleOwner,
} from "@/lib/epic-selectors";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { CHAT_LOAD_DEADLINE_MS } from "./chat-pre-content";
import { isEditableRole } from "@/lib/epic-permissions";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useWaitingTriggerEditor } from "@/components/chat/segments/use-waiting-trigger-editor";
import { TriggerProposalProvider } from "@/components/chat/segments/trigger-proposal-provider";
import { useThreadBot } from "@/components/chat/segments/webhook/use-thread-bot";
import {
  sameChat,
  type EpicNodeRef,
  type SnapshotDiffTileRef,
} from "@/stores/epics/canvas/types";
import {
  mentionRootsFromWorktreeBinding,
  mentionRootsFromWorktreeBindingAndIntent,
  runDirectoryFromWorktreeBindingAndIntent,
  useWorkspaceMentionRoots,
  worktreeBindingIsFolderless,
} from "@/hooks/composer/use-workspace-mention-roots";
import {
  type CopyOwnerRead,
  legacyOwnerBaseline,
  useChatTileSessionBinding,
  useOwnerStreamVerdict,
  useRecordTileSession,
  useComputerReturnPossible,
  useLiveEditorCanWait,
  retryChatAccess,
  useHeldComputerRead,
} from "@/lib/registries/chat-session-registry";
import { useAgentChipIdentityMismatch } from "@/components/chat/focus-loading-agent-tile";
import { useReportChatTileKeepsScreen } from "@/lib/chats/chat-tile-flag";
import { useChatTileLiveSurface } from "@/lib/chats/chat-tile-surface-owner";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { notifyChatTileSessionAcquired } from "@/components/epic-canvas/chat-prewarm-handoff";
import { useEpicParked } from "@/lib/epics/epic-parking";
import {
  retireInitialChatLanded,
  useInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import { useEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
} from "@/lib/composer/composer-content-image-roots";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

import {
  dispatchedWorktreeIntentForDisplay,
  failedWorktreePathsForDisplay,
  isWindowedTranscript,
  mergeWorktreeIntentsForDisplay,
  seededWorktreeIntentForDisplay,
  unansweredActionIds,
  accessRefusesSend,
  connectionChatAccessVerdict,
  effectiveChatAccessVerdict,
  effectiveChatRole,
  unconfirmedSendActionIdsOf,
  recoverableSend,
  startedMessageDeliveryId,
  withdrawnMessageDeliveryId,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type PreSnapshotRetryEvidence,
} from "@/stores/chats/chat-session-store";
import { chatAccessWait } from "@/stores/chats/chat-access-wait";
import { sleepWasAsked } from "@/stores/chats/asked-chat-sleeps";
import { useRememberLiveUsage } from "@/stores/chats/last-live-chat";
import { ownerControlAnswer } from "@/stores/chats/subscriber-may-act";
import type { ChatStopConfirmationTarget } from "@/stores/chats/chat-turn-lifecycle";
import {
  queueEditWorktreeIntent,
  queueItemsInFlight,
  queuedRowWorktreeIntentAfterEdit,
} from "@/stores/chats/queue-edit-custody";
import { queueItemRestartsTurn } from "@/lib/chat/queue-item-predicates";
import {
  composerStopAction,
  QueueChatSettingsContext,
  QueuedMessageStagesContext,
  type QueuedMessageStages,
} from "@/components/chat/queued-message-stages";
import {
  transcriptIndexOf,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { holdDetailedRow } from "@/stores/chats/hold-detailed-row";
import {
  useChatTranscriptJumpStore,
  type BotChatView,
  type ChatTranscriptJumpRequest,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import { useSubagentOpenStore } from "@/stores/chats/subagent-open-store";
import {
  SubagentContinueAsChatContext,
  useSubagentContinueAsChat,
} from "@/components/chat/segments/subagent-continue-as-chat";
import {
  useSubagentDockView,
  type SubagentDockView,
  useSubagentDrillIn,
  type SubagentDrillIn,
} from "@/components/chat/segments/subagent-open-as-chat";
import { isLocalBlockTarget } from "@/stores/chats/segment-block-ids";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import {
  lastTurnPromisesContinuation,
  transcriptShowsSetupCard,
  transcriptShowsWorkingRow,
  recordProjection,
  useRenderedMessages,
  type OpeningUserRow,
} from "@/stores/chats/rendered-messages";
import { setupCardWindowsWithOwnedEvents } from "@/stores/chats/setup-card-rows";
import {
  signedInUserId,
  useAuthStore,
  type AuthProfile,
} from "@/stores/auth/auth-store";
import { useChatOwnerCopyFacts } from "@/hooks/environment/use-team-environment-ownership";
import {
  CourierTeamChatContext,
  CourierTeammateChatContext,
} from "@/components/courier/courier-thread-context";
import { useReopenContinuedChatTab } from "@/hooks/chats/use-continued-chat";
import { useChatOwnerAdmits } from "@/hooks/chats/use-chat-owner-admits";
import {
  useBackgroundTranscript,
  type BackgroundTranscript,
} from "@/hooks/chats/use-background-transcript";
import { useChatTranscriptIndex } from "@/hooks/chats/use-chat-transcript-index";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { pendingHydrationRestore } from "@/stores/chats/chat-tab-pending-hydration-restore";
import {
  peekSavedChatTabState,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import { noteShownTranscript } from "@/stores/chats/drawn-screen";
import { canResumeTranscript } from "@/stores/chats/use-first-screen-loaded";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import {
  isFromTaskHost,
  sessionWithOpening,
  type ChatOpeningTranscript,
} from "@/stores/chats/opening-transcript";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import { useChatExchangePeers } from "@/components/courier/use-courier-exchange-peers";
import { useEpicChatInitialPermissionMode } from "@/hooks/chats/use-epic-chat-initial-permission-mode";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { EVICTED_SEND_FAILED_MESSAGE } from "@/lib/chats/evicted-chat-refusal";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { TranscriptRowLocator } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  coldJumpOrdinal,
  approvalPlanLanding,
  canAskForRow,
  heldRowOfBlock,
  HELD_ROW_WAIT_MS,
  hostLocatorForJumpTarget,
  isStreamingInterviewBlock,
  landingOfJumpTarget,
  locatedLanding,
  messageIdForBlock,
  detailedMessageRow,
  resolveApprovalJumpLanding,
  resolveRequestJumpTarget,
  scrollRequestRowToLoad,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { TranscriptQueuePauseReasonSupportContext } from "@/components/chat/use-transcript-queue-pause-reason-support";
import {
  currentChatStream,
  useChatLocateRowAnswer,
  useFocusedLocate,
  type ChatLocateRowAnswer,
  type ChatLocateRowArgs,
} from "@/hooks/chats/use-chat-locate-row";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  isMachineHostDirectoryEntry,
  type ChatServingKey,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { describeCloudChatRefusal } from "@/lib/chats/cloud-chat-refusal";
import { useRecoveredLocalReader } from "./use-recovered-local-reader";
import { useHostBinding } from "@/lib/host";
import {
  ChatTileSessionContext,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import {
  ChatHostContext,
  ChatOwnerContext,
} from "@/components/chat/chat-transcript-context";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  useHostReachability,
  useRemoteSessionPollReadiness,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import {
  useUnrecordedChat,
  type StatedChat,
} from "@/hooks/chats/use-unrecorded-chat";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { usePoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useChatServing } from "@/lib/chats/chat-serving-witness";
import { createReconnectOwner } from "@/hooks/chats/reconnect-send-owner";
import {
  CHAT_ACCESS_LOST,
  CHAT_CLOSED,
  createReconnectSubmitCheck,
  type ParkedEvictedSend,
  pendingRowsWithParked,
  useEvictedChatSend,
  type EvictedChatSend,
} from "@/hooks/chats/use-evicted-chat-send";
import {
  unsentMessageRow,
  useUnsentMessages,
  useUnsentSends,
} from "@/hooks/chats/use-unsent-messages";
import {
  unsentFolders,
  useUnsentMessageStore,
  type UnsentMessage,
} from "@/stores/chats/unsent-message-store";
import { useEvictedSendAckRefusals } from "@/hooks/chats/use-evicted-send-ack-refusals";
import { useOpenChangeHost } from "./use-open-change-host";
import {
  useChatCloneOffer,
  useMayMoveChat,
  type ChatOfferSource,
} from "./use-chat-clone-offer";
import { useHostGone } from "@/hooks/chats/use-chat-move-destinations";
import {
  useEpicCreateChatForHost,
  type CreateChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import {
  useChatCloneTargetLabel,
  type ChatCloneOnHostSwitch,
} from "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch";
import {
  useChatSettingsWrites,
  type ChatSettingsWrites,
} from "@/hooks/chats/use-chat-settings-writes";
import {
  useComposedWordHolds,
  useShownChatSession,
} from "@/hooks/chats/use-shown-chat-session";
import {
  useReachedBeforeOpening,
  useSandboxArrival,
  type SandboxArrival,
} from "@/hooks/sandboxes/use-sandbox-arrival";
import {
  useSandboxHostListed,
  useSandboxRow,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useChatTileKeptPicks,
  useKeepExplicitPick,
  useKeptPicksSettingsChange,
} from "@/components/epic-canvas/renderers/use-chat-tile-kept-picks";
import { HeldPresses } from "@/components/epic-canvas/renderers/held-presses";
import { useLastKnownWorkspaceControls } from "@/components/epic-canvas/renderers/use-last-known-workspace-controls";
import {
  useDrawnSession,
  useOpeningText,
  type DrawnSession,
} from "@/components/epic-canvas/renderers/use-opening-text";
import {
  readKeptPicks,
  withPick,
  type KeptPick,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";
import {
  NO_LOCAL_SLASH_COMMANDS,
  useSlashCommandsRead,
} from "@/hooks/composer/use-slash-commands";
import { actsOnServingHost } from "./chat-tile-activation-query-policy";
import {
  ChatDeadTileBanner,
  ChatCatchingUpBanner,
  ChatHostStartingBanner,
  type ChatDeadTileBannerReason,
} from "./dead-tile-banner";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { useQueryClient } from "@tanstack/react-query";
import { useRecordHostOlderThanDataRefusal } from "@/hooks/chats/use-host-refuses-epic-store";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostRecoversMissingFolders } from "@/hooks/workspace/use-host-recovers-missing-folders";
import { useChatTileAttachmentScope } from "@/hooks/chats/use-chat-tile-attachment-scope";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useQueuedPromptBlobRepair } from "@/hooks/chats/use-queued-prompt-blob-repair";
import {
  useCloudChatList,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { cloudRowKeepsChatTileLive } from "@/lib/chats/unified-chat-list";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  readChatOpenExpectation,
  useAdmittedChatOpenMember,
  useChatOpenExpectation,
  useChatOpenInstanceCreatedHere,
  useChatTitleOwner,
  useConfirmedChatOpenMember,
} from "@/lib/chats/chat-open-expectations";
import { flattenCollaborators } from "@/hooks/epics/use-epic-collaborators-query";
import {
  canReadCachedCollaborators,
  epicCollaboratorsQueryScope,
} from "@/hooks/epics/epic-collaborators-query-key";
import { useGuiHarnessCatalogForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import {
  useChatActions,
  type ChatActions,
} from "@/hooks/chats/use-chat-actions";
import { useChatSetupFailureRestoreDriver } from "@/hooks/chats/use-chat-setup-failure-restore-driver";
import { useChatMessageDeliveryRestoreDriver } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import { useChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import { useEpicCreateSeedHoldDriver } from "@/hooks/chats/use-epic-create-seed-hold-driver";
import { useSetupTerminalListRefreshDriver } from "@/hooks/chats/use-setup-terminal-list-refresh-driver";
import { useSetupTerminalTabRegisterDriver } from "@/hooks/chats/use-setup-terminal-tab-register-driver";
import { useCloneSourceProjection } from "@/hooks/chats/use-clone-source-listing";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useChatListed } from "@/hooks/epic/use-chats-ahead";
import { TileChatRowsScope } from "@/components/epic-canvas/renderers/tile-chats-ahead";
import { useShowChatsAhead } from "@/components/epic-canvas/renderers/use-show-chats-ahead";
import {
  createOpenChatRows,
  type OpenChatRows,
} from "@/providers/open-chat-rows-context";
import {
  openingStopFor,
  stopOpening,
  localOpeningSeed,
  selectChatCreateUnanswered,
  selectOpeningHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  openingQueueItems,
  enqueueFollowUp,
  useOpeningPress,
  queueWithOpeningFollowUps,
  sessionDrawsOpening,
  useChatTileOpening,
  useRetiredSentDraft,
  useKeptOpeningFollowUps,
  useOpeningBinding,
  useOpeningWorktreeIntent,
  waitsForOpeningSend,
  type ChatTileOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import {
  buildSubmittedChatJSONContent,
  type SlashCommandCatalog,
} from "@/lib/composer/tiptap-json-content";
import {
  buildChatRunSettings,
  importedChatSettingsSeed,
} from "@/lib/composer/chat-run-settings";
import {
  autoModeOfferableHere,
  normalizePermissionMode,
  type ProviderId,
} from "@/components/home/data/landing-options";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  deriveWorktreeBindingWorkspaceAvailability,
  sendBlockingMissingWorktreePaths,
  effectiveMissingWorktreePaths,
  WORKSPACE_COMPOSER_READY,
  type WorkspaceComposerAvailability,
} from "@/lib/composer/workspace-composer-availability";
import { useChatSendGateWorkspaceBindingsForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import {
  renderedMessagesDisplayContext,
  type SenderDisplayContext,
} from "@/lib/chat/sender-display";
import { getModelLabelIndex } from "@/lib/chat/model-label-index";
import {
  selectEpicRunSettingsEntry,
  selectGlobalLastRunSettings,
  useComposerRunSettingsStore,
  type ComposerRunSettingsEntry,
} from "@/stores/composer/composer-run-settings-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  useAnySystemOverlayActive,
  useSystemTabModalActions,
} from "@/stores/tabs/use-system-tab-modal";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";
import { autoModeRuleDraftWorkspace } from "@/lib/auto-mode/auto-mode-rule-copy";
import {
  recordLocalChatDraftOwner,
  tagMatchedChatTile,
  tagRecordedChatTile,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  makeSnapshotCumulativeBundleDiffTile,
  makeSnapshotCumulativeDiffTile,
  makeSnapshotHashDiffTile,
  makeSnapshotTextDiffTile,
  makeSnapshotSegmentDiffTile,
  withSnapshotDiffChatHost,
} from "@/lib/chat/snapshot-diff-tile";
import { useHeldPaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  localSnapshotsClearedAt,
  useLocalSnapshotClearStore,
} from "@/stores/settings/local-snapshot-clear-store";
import { ChatTileErrorNoticeToasts } from "./chat-tile-error-notice-toasts";
import { ChatTileRestoreResultToasts } from "./chat-tile-restore-result-toasts";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import type { NextStepSend } from "@/components/chat/segments/next-steps-action-group";
import { UnsentPersonMessagesProvider } from "@/components/chat/segments/unsent-person-messages";
import { triedEventContent } from "@traycer/protocol/host/courier/tried-event";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import { withFileOnDevice } from "@/lib/composer/landing-image-store";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  messageFiles,
  NO_FILES,
  type SendableContent,
  sendableOrTold,
  suppliedOrTold,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import {
  useSupplyMessageFiles,
  type ChatFilesSupply,
} from "@/hooks/composer/use-supply-message-files";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import type { ComposerFilesSupply } from "@/components/chat/composer/use-chat-composer-submit";
import {
  ChatDockWorkspaceControls,
  ChatTileLowerSurfaces,
  type ChatLowerAccessState,
  type ChatLowerRuntimeState,
} from "./chat-tile-lower-surfaces";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { FallbackRetryRow } from "@/components/chat/fallback/fallback-retry-row";
import type { ChatProviderFallbackState } from "@/components/chat/fallback/fallback-state";
import {
  approvalAwaitingJudge,
  composerHasBlockingApprovals,
} from "./chat-approval-visibility";
import { chatActivityIndicator } from "@/stores/chats/chat-run-activity";
import {
  useShownOnce,
  useTileBodyVisible,
  useTileBodyVisibleWhile,
} from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useSurfaceViewStore } from "@/stores/chats/surface-view-store";
import {
  TranscriptOnScreenContext,
  useTranscriptOnScreen,
  type ChatTranscriptReader,
} from "@/stores/chats/use-transcript-on-screen";
import type { StoreApi } from "zustand/vanilla";
import { displayChatStore } from "@/lib/perf/open-timing";
import { useChatTileRevealPaintHold } from "./chat-tile-reveal-paint-hold";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
  normalizeInlineEditForSession,
  canModifyChatMessages,
  refusingPersonWrites,
  shouldGenerateChatTitleForSubmittedMessage,
  userMessageSenderForProfile,
  composerTurnStatus,
  resolvedTurnStatus,
  chatMoveActiveHere,
  chatProposalRights,
  liveBotProposalOwner,
  sessionLetsAct,
  chatTileCanAct,
  findPendingInterview,
  findUnanswerableInterviews,
  selectContextUsage,
  selectProviderUsage,
  type ChatTileUiAction,
} from "./chat-tile-session-state";
import { toast } from "sonner";
import type { ChatSurfaceNode } from "./chat-tile-types";
import {
  ChatOriginalComputerRetryButton,
  ChatOriginalComputerRetryRow,
  ChatTilePendingMove,
  ChatTileSetAside,
  ChatTilePreContent,
} from "./chat-tile-runtime-gate";
import { PublishedChatNotice } from "./published-chat-notice";
import {
  CHAT_COMPUTER_RETURN,
  hostCannotOpenReason,
  publishedChatLockReason,
} from "./published-chat-lock-reason";
import {
  useChatAccessDenial,
  useChatComputerReturn,
  useComputerLeaseAllowsReturn,
  useRecoveringComputer,
} from "./use-chat-computer-return";
import { useHostReportsCurrentTraycer } from "@/lib/bots-in-tasks/older-computer-version";
import { useEpicChatRecordHead } from "@/hooks/chats/use-epic-chat-record-head";
import {
  isUnlabelledCloudChat,
  useListedChatTitleKind,
  useListedCloudChat,
} from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { useHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { MobileDrawerVisibleTilePaintReporter } from "@/components/layout/shell/mobile-drawer-history-gate";
import {
  canChangeHostFromBanner,
  hostAnsweredForReason,
  chatPreContentStrip,
  type ChatOriginalComputerRetry,
  type ChatTilePreContentFrame,
} from "./chat-pre-content";
import { useChatMovePreContentSession } from "./use-chat-move-pre-content-session";
import {
  SubstitutedChatOccurrenceContext,
  useChatTileLoadWait,
} from "./use-chat-tile-load-wait";
import { useChatOriginalComputerRetryAction } from "./use-chat-original-computer-retry";
import {
  useChatRefusalUnsettled,
  useReopenRefusedChat,
} from "./use-reopen-refused-chat";
import { useChatTileHostLabel } from "./use-chat-tile-host-label";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { chatTileCatalogActivity } from "./chat-tile-surface-activity";
import { ChatTileOnScreen, type ChatTileInstalls } from "./chat-tile-on-screen";
import {
  useChatAgentInstall,
  type ChatAgentInstall,
} from "./use-chat-agent-install";
import {
  DIFF_TILE_DND_TYPE,
  type EpicCanvasDiffTileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  tileIntent,
  type TileOpenGesture,
} from "@/lib/canvas/tile-open/intent";
import { chatNoun } from "@/lib/display-title";
import {
  useChatTitleKind,
  useChatTitleKindForProjection,
} from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import {
  statedChatTitleKind,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { ThreadStartTileScope } from "@/components/courier/thread-start-tile-scope";

import type { UserMessageSender } from "@traycer/protocol/persistence/epic/schemas";

const EMPTY_WORKSPACE_PATH_SET: ReadonlySet<string> = new Set();
const EMPTY_BACKGROUND_STOP_TASK_IDS: ReadonlySet<string> = new Set();

/**
 * Stable identity for the legacy line's "no whole-log partition".
 *
 * A fresh `[]` per render would change the identity of a `useMemo` dependency
 * every time and re-partition the setup lifecycle on every streamed token.
 */
const EMPTY_SETUP_CARD_WINDOWS: ReadonlyArray<SetupCardWindowIdentity> = [];
const NO_OPENING_FOLLOW_UPS: ReadonlyArray<OpeningUserRow> = [];
const NO_ACCOUNTS: FollowedAccounts = { providers: [], removedProfiles: [] };

/**
 * The sentence a person's write to the chat is refused with, or `null` while
 * it takes one: an agent's chat's, else its read-only reason's. Said as a
 * write is refused; the notice in place of the box names the computer.
 */
function personWriteRefusalNotice(
  verdict: ChatAccessVerdict,
  reason: ChatReadOnlyReason | null,
  chatKind: ChatTitleKind,
): string | null {
  if (reason === "task-moving") return TASK_MOVING_MESSAGE;
  if (verdict.kind === "allowed") return null;
  if (verdict.kind === "pending")
    return "Checking access. Try again in a moment.";
  if (verdict.kind === "refused" && verdict.code === "agent")
    return AGENT_CHAT_NOTICE;
  if (reason !== null) {
    if (reason === "unchecked" || reason === "unchecked-elsewhere")
      return chatPowersNotice("unchecked", chatKind);
    if (reason === "updating" || reason === "set-aside")
      return chatPowersNotice(reason, chatKind);
    if (reason === "conflict") return conflictChatNotice(chatKind);
    if (reason === "access-unconfirmed")
      return unconfirmedAccessNotice(chatKind);
    if (reason === "access-unavailable")
      return unavailableAccessNotice(chatKind);
    return chatPowersNotice("older", chatKind);
  }
  return "You don't have permission to send.";
}

interface ChatTileProps {
  node: EpicNodeRef;
  viewTabId: string;
  tileId: string;
  /**
   * True when this tile is the active leaf in the epic canvas. The
   * value is drilled into `ChatComposer` so only the active tile's
   * composer registers itself with the focused-composer-controls
   * registry that powers the command palette's "Switch model" etc.
   */
  isActive: boolean;
}

interface ChatTileSessionViewProps {
  readonly titleOwner?: ChatTitleOwner;
  readonly cloudChat?: CloudChatSummaryV13;
  /** What a live chat with no record in the task is, as {@link useUnrecordedChat} says. */
  readonly statedChat?: StatedChat;
  /** {@link statedChat} is on its way: which view to draw is not known yet. */
  readonly statedChatAwaited?: boolean;
  /** The transcript was on screen before {@link statedChat} was known. */
  readonly drawnBeforeStated?: boolean;
  readonly onRetryPublishedRead?: () => void;
  readonly ownerHostId?: string;
  /** The person whose chat a published copy is, as its tile names them. */
  readonly ownerUserId?: string;
  readonly restingSandbox?: ChatBoxSandbox;
  /** Starts that sandbox with no message to hold. */
  readonly onStartSandbox?: ChatSandboxStart["start"];
  /** The line under the chat, for what its sandbox is. */
  readonly sandboxLine: ChatSandboxLine | null;
  /**
   * The road for a message to a chat its host may have dropped the records
   * of. Held by the live tile above its session, so a parked message outlives
   * the session's move from the pool to the host; absent on a published copy.
   */
  readonly evictedSend?: EvictedChatSend;
  readonly awayDraft?: string | null;
  readonly handle: ChatSessionStoreHandle;
  /** The computer that read a copy's text, asked for its images as well. */
  readonly attachmentHostId?: string;
  readonly node: ChatSurfaceNode;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly isActive: boolean;
  readonly currentEpicId: string;
  /**
   * Why this surface's composer is locked, apart from viewer permissions.
   * Resting copies have no lock notice because they can enqueue a message.
   */
  readonly readOnlyNotice: string | null;
  /**
   * Whether this view is driven by a live `chat.subscribe` session, as opposed
   * to a published copy's synthesized state.
   *
   * Independent of `readOnlyNotice`: a resting copy can send a message without
   * becoming a live session or gaining authority on its serving host.
   */
  readonly isLiveSession: boolean;
  /** A kept Auto is not in force in time: the chat is shown on its own mode. */
  readonly keptAutoLate?: boolean;
  /** Whether the chat's own host is a sandbox, which can go to sleep. */
  readonly onSandbox?: boolean;
  /**
   * True while a live move (`chat.continueHere` or live-host transfer catchup)
   * is keeping this conversation mounted in place and locking only the composer.
   */
  readonly liveMoveInPlace?: boolean;
  /**
   * Outgoing transcript snapshot carried across a live-move tab swap until the
   * destination host delivers its first snapshot.
   */
  readonly carriedMoveTranscript?: CarriedMoveTranscript;
  /**
   * The wait `ChatTile` records above its handle branch, for the body shown
   * before the first snapshot. `null` for a published copy, whose state is
   * synthesized loaded and never waits.
   */
  readonly preContent: ChatTilePreContentFrame | null;
}

/**
 * A published copy heads a thread only when its tile names both the computer
 * and the person whose chat it is; an unnamed owner could be anyone's thread.
 */
function copyOwnerKnown(owner: TileChatOwner): boolean {
  return (
    owner.hostId !== null && owner.hostId.length > 0 && owner.userId !== null
  );
}

/**
 * Chat history rendered from `chat.subscribe`. The Epic session still supplies
 * the chat tile identity, title, tree placement, and mention catalog, but chat
 * content now comes from the host-owned per-chat stream.
 *
 * Keyed by the chat and occurrence so a different tile starts its own wait.
 */
export function ChatTile(props: ChatTileProps) {
  useReopenContinuedChatTab({
    chatId: props.node.id,
    viewTabId: props.viewTabId,
    paneId: props.tileId,
    instanceId: props.node.instanceId,
  });
  return (
    <ChatTileForChat
      key={JSON.stringify([props.node.id, props.node.instanceId])}
      node={props.node}
      viewTabId={props.viewTabId}
      tileId={props.tileId}
      isActive={props.isActive}
    />
  );
}

function useChatTileOwnerScope(node: EpicNodeRef, servingKey: ChatServingKey) {
  const tag = node.type === "chat" ? node.ownerUserId : undefined;
  const { state: hostState, held } = useChatPeer(servingKey);
  const publishedOwner = useTagPublishedChatTile(servingKey, node.instanceId, {
    untagged: node.type === "chat" && tag === undefined,
    hostState,
  });
  const ownerUserId = tag ?? publishedOwner ?? undefined;
  // A tile opened by reference is untagged until its own pool read matches;
  // it routes by the owner its expectation names from placement on.
  const admitted = useAdmittedChatOpenMember(servingKey, node.instanceId);
  const routingOwnerUserId = ownerUserId ?? admitted?.expected.ownerUserId;
  const ownerPoolState =
    routingOwnerUserId === undefined ? "legacy" : hostState;
  useTagMatchedChatTile({
    servingKey,
    instanceId: node.instanceId,
    tagged: ownerUserId !== undefined,
    eligible: ownerPoolState !== "legacy",
  });
  return {
    ownerUserId,
    routingOwnerUserId,
    ownerPoolState,
    dropHeld: held,
    // The registry supplies an admitted instance's owner. This arm supplies
    // only a saved tag, under the same legacy eligibility as an ordinary tile.
    sessionOwnerUserId: ownerPoolState === "legacy" ? undefined : ownerUserId,
  };
}

/**
 * Tags a chat tile that was opened before its chat had a copy in Traycer
 * cloud, or before that was known, with the chat's owner, and answers that
 * owner for the draws before the tag is on it. Untagged, it shares one session
 * address between its host and Traycer cloud and cannot hold both.
 * The task's list of cloud chats is read only while the tile would read a copy
 * and its host's rows say of none, as an older host's never do.
 */
function useTagPublishedChatTile(
  servingKey: ChatServingKey,
  instanceId: string,
  tile: {
    readonly untagged: boolean;
    readonly hostState: ChatPeerState;
  },
): string | null {
  const { untagged, hostState } = tile;
  const { epicId, chatId, hostId } = servingKey;
  const record = useChatById(untagged ? chatId : null);
  const expected = useChatOpenExpectation(servingKey) !== null;
  const recordUserId =
    record?.hostId === hostId ? (record.userId ?? null) : null;
  const recordedOwner = usePublishedChatOwner(epicId, {
    chatId,
    hostId,
    userId: recordUserId,
  });
  const listed = useCloudChatList({
    client: useEpicSessionHostClient(),
    taskId: epicId,
    enabled: untagged && opensOnCopy(hostState) && recordedOwner === null,
  }).data?.chats.find(
    (chat) =>
      chat.identity.chatId === chatId &&
      chat.ownerHostId === hostId &&
      (recordUserId === null || chat.identity.ownerUserId === recordUserId) &&
      chat.headSha256 !== null,
  );
  // An open by address tags the tiles it expects by its own proof.
  const ownerUserId =
    untagged && !expected
      ? (recordedOwner ?? listed?.identity.ownerUserId ?? null)
      : null;
  useEffect(() => {
    if (ownerUserId === null) return;
    tagRecordedChatTile({
      address: { epicId, chatId, hostId },
      instanceId,
      ownerUserId,
    });
  }, [ownerUserId, epicId, chatId, hostId, instanceId]);
  return ownerUserId;
}

/**
 * Tags a tile this instance's own placement created once its own pool read
 * matched, by the ordinary constructor's eligibility, so it keeps its owner as
 * an ordinary owner-tagged tile after the expectation is gone. A tile that was
 * already open when the expectation was filed is never retagged.
 */
function useTagMatchedChatTile(input: {
  readonly servingKey: ChatServingKey;
  readonly instanceId: string;
  readonly tagged: boolean;
  readonly eligible: boolean;
}): void {
  const { servingKey, instanceId, tagged, eligible } = input;
  const confirmed = useConfirmedChatOpenMember(servingKey, instanceId);
  const createdHere = useChatOpenInstanceCreatedHere(servingKey, instanceId);
  // A computer's acceptance confirms the address and tags nothing.
  const matchedOnPool = confirmed !== null && !confirmed.checked;
  const token = confirmed?.token ?? null;
  const ownerUserId = confirmed?.expected.ownerUserId ?? null;
  const { epicId, chatId, hostId } = servingKey;
  useEffect(() => {
    if (!matchedOnPool || !createdHere || tagged || !eligible) return;
    if (token === null || ownerUserId === null) return;
    const address = { epicId, chatId, hostId };
    tagMatchedChatTile({
      address,
      token,
      instanceId,
      ownerUserId,
      isCurrent: () => readChatOpenExpectation(address)?.token === token,
    });
  }, [
    matchedOnPool,
    createdHere,
    tagged,
    eligible,
    token,
    ownerUserId,
    epicId,
    chatId,
    hostId,
    instanceId,
  ]);
}

/**
 * The owner routing the tile's session binding acts on. A word being composed
 * in the message box keeps the session the box is in: routing to another
 * session (the owner lost, Traycer cloud's session not yet answered) removes
 * the editor, and the word with it, so the routing stands still until the
 * word is in the draft.
 */
function useRoutingHeldWhileComposing(
  ownerPoolState: ChatPeerState,
  composing: boolean,
): ChatPeerState {
  const [routed, setRouted] = useState(ownerPoolState);
  if (!composing && routed !== ownerPoolState) setRouted(ownerPoolState);
  return routed;
}

interface ReturnHold {
  chat: ChatServingKey;
  continued: boolean;
}

function heldForChat(hold: ReturnHold | null, chat: ChatServingKey) {
  return hold?.chat.hostId === chat.hostId &&
    hold.chat.epicId === chat.epicId &&
    hold.chat.chatId === chat.chatId
    ? hold
    : null;
}

// The restart announcement may outlive the third confirmed refusal.
// Only a tile that actually waited can observe the end of this hold.
function useReturningRoute(
  chat: ChatServingKey,
  waiting: "recovery" | "directory" | null,
  peer: ChatPeerState,
  { liveOwner, continued }: { liveOwner: boolean; continued: boolean },
): ChatPeerState {
  const [held, setHeld] = useState<ReturnHold | null>(null);
  const current = heldForChat(held, chat);
  if (waiting) {
    // Keeping the editor through a directory gap does not start another
    // recovery. Only a matching authority deadline can reset the marker.
    if (!current || (current.continued && waiting === "recovery"))
      setHeld({ chat, continued: false });
    return peer === "offline" ? "connecting" : peer;
  }
  // A refusal can take away the live owner in the very commit that
  // retires a continued reader. Its expired hold still owes the fallback.
  const ended =
    current && peer === "holding" && (liveOwner || current.continued);
  if (ended) {
    if (continued && !current.continued) setHeld({ chat, continued: true });
  } else if (held) setHeld(null);
  if (ended && !continued) return "offline";
  return peer;
}

function sameChatOwner(
  handle: ChatSessionStoreHandle | null,
  chat: ChatServingKey,
  viewer: string | null,
): boolean {
  return (
    handle?.epicId === chat.epicId &&
    handle.chatId === chat.chatId &&
    handle.servingHostId === chat.hostId &&
    viewer !== null &&
    handle.userId === viewer
  );
}

function editorBinding(
  recovery: {
    readonly local: { readonly teamId: string | null } | null;
    readonly keepShown: boolean;
    readonly deferRelay: boolean;
    readonly fallback: boolean;
  },
  ownerPoolState: ChatPeerState,
  listed: boolean,
) {
  const { keepShown, deferRelay, fallback, local } = recovery;
  const keepOwner = keepShown && (ownerPoolState !== "ready" || deferRelay);
  const holdRelay = deferRelay || (fallback && local !== null);
  // With no pool route, a missing local row cannot serve a fresh binding.
  // The shown session owns a lease until the same computer can bind again.
  const personal = local?.teamId === null;
  const missingLocal = !listed && personal;
  const waitForLocal = missingLocal && ownerPoolState === "legacy";
  return {
    keepOwner,
    missingLocal,
    // The same team's local row can still look remote when the deadline
    // expires. Let the pool start, but keep the shown editor through the swap.
    deferRelay: holdRelay,
    canAcquire:
      !deferRelay &&
      !waitForLocal &&
      (!keepOwner || listed || ownerPoolState !== "offline"),
    // Acquisition happens in an effect after the directory row returns.
    keepShown: keepShown || holdRelay || (personal && listed && !fallback),
  };
}

// A cold tile never borrows a warm registry entry to postpone the copy.
function useReturningChatOwner(
  servingKey: ChatServingKey,
  previous: ChatSessionStoreHandle | null,
  ownerPoolState: ChatPeerState,
  { parked, continued }: { parked: boolean; continued: boolean },
) {
  const { hostId } = servingKey;
  const viewer = useAuthStore(signedInUserId);
  const returningOwner = useLiveEditorCanWait(previous);
  const listed = useHostDirectoryEntry(hostId) !== null;
  const liveOwner =
    !parked &&
    returningOwner &&
    sameChatOwner(previous, servingKey, viewer) &&
    ownerPoolState !== "dropped";
  const ownerSession = liveOwner ? previous : null;
  const recovery = useRecoveringComputer(
    hostId,
    ownerSession,
    useOwnerStreamVerdict(ownerSession, viewer, undefined) === "snapshot",
  );
  const binding = editorBinding(recovery, ownerPoolState, listed);
  const wait = recovery.recovering ? "recovery" : "directory";
  const route = useReturningRoute(
    servingKey,
    binding.keepOwner ? wait : null,
    recovery.fallback ? "offline" : ownerPoolState,
    { liveOwner, continued },
  );
  return { ...binding, viewer, servingKey, route };
}

function useChatAcquisitionEnabled(
  servingKey: ChatServingKey,
  canOpen: boolean,
  parked: boolean,
  routedPoolState: ChatPeerState,
) {
  // A chat whose folded create this renderer saw land needs no record: the
  // host answered only once the chat was committed, so the subscribe-first
  // race the record gate closes cannot occur. The marker stands in only until
  // the gate's own evidence arrives.
  const { epicId, chatId, hostId } = servingKey;
  const createLanded = useInitialChatLanded(hostId, epicId, chatId);

  useEffect(() => {
    if (canOpen && createLanded)
      retireInitialChatLanded(hostId, epicId, chatId);
  }, [canOpen, createLanded, hostId, epicId, chatId]);
  return !parked && (canOpen || createLanded || routedPoolState !== "legacy");
}

function mayProbeOwner(deferRelay: boolean, state: ChatPeerState) {
  return !deferRelay && state === "ready";
}

function computerAway(
  owner: { readonly keepOwner: boolean; readonly missingLocal: boolean },
  route: ChatPeerState,
  handle: ChatSessionStoreHandle | null,
  opensForDropped: boolean,
) {
  // An editor held through a restart can be routed as connecting even when
  // the personal computer is absent. Sending stays paused during that gap.
  if (owner.missingLocal) return true;
  return (
    !owner.keepOwner &&
    (route === "offline" ||
      (handle?.servingHostId === POOL_HOST_ID && !opensForDropped))
  );
}

/**
 * The arrival a chat says it waits for. A dropped chat is read from the cloud,
 * so nothing arrives for it. One opened over the session waits for its sandbox
 * only once refused for now, and until the cloud's copy leaves the tile: its
 * message box may hold a word being composed.
 */
function useShownArrival(
  tile: {
    readonly arrival: SandboxArrival;
    readonly reachedBeforeOpening: boolean;
  },
  opensForDropped: boolean,
  arriving: boolean,
  handle: ChatSessionStoreHandle | null,
): SandboxArrival {
  const [refused, setRefused] = useState(arriving);
  const waits = arriving || (refused && handle?.servingHostId === POOL_HOST_ID);
  if (waits !== refused) setRefused(waits);
  if (opensForDropped) return null;
  return tile.reachedBeforeOpening && !waits ? null : tile.arrival;
}

function useChatTileTranscript(
  node: EpicNodeRef,
  servingKey: ChatServingKey,
  admission: ChatTileOpenEvidence,
  tile: {
    readonly parked: boolean;
    readonly composing: boolean;
    readonly arrival: SandboxArrival;
    readonly reachedBeforeOpening: boolean;
  },
) {
  const { hostId, chatId } = servingKey;
  const {
    ownerUserId,
    routingOwnerUserId,
    ownerPoolState,
    dropHeld,
    sessionOwnerUserId,
  } = useChatTileOwnerScope(node, servingKey);
  const [previous, setPrevious] = useState<ChatSessionStoreHandle | null>(null);
  const recovery = useRecoveredLocalReader(
    servingKey,
    node.instanceId,
    routingOwnerUserId,
    { parked: tile.parked, dropHeld, peer: ownerPoolState },
  );
  const returning = useReturningChatOwner(
    servingKey,
    previous,
    ownerPoolState,
    { parked: tile.parked, continued: recovery.continued },
  );
  const { keepOwner, route, canAcquire, keepShown, deferRelay } = returning;
  const routedPoolState = useRoutingHeldWhileComposing(route, tile.composing);
  const { epicId } = servingKey;
  const enabled = useChatAcquisitionEnabled(
    servingKey,
    admission.known,
    tile.parked,
    routedPoolState,
  );
  const ownerProbeReady = mayProbeOwner(deferRelay, ownerPoolState);
  const {
    binding: next,
    ownerVerdict,
    ownerEnabled,
    ownerSessionAllowed,
    ownerScope,
    ownerHandle,
    servingHostId,
    retryAcquisition,
    retryComputer,
    retryOwnerProbe,
    hostRefuses,
    hostCannotOpen,
    ownerRead,
  } = useChatTileSessionBinding(chatId, hostId, {
    enabled: enabled && canAcquire,
    instanceId: node.instanceId,
    ownerUserId: sessionOwnerUserId,
    ownerPoolState: routedPoolState,
    // A ready owner can seat its baseline while the visible reader is held
    // for composition. Only the display switch has to wait.
    ownerProbeReady,
    holdOwnerReturn: tile.composing,
    recordedOnceShown: true,
  });
  useLayoutEffect(() => {
    // A displayed writer can outlive its selected reader.
    recovery.remember(
      next?.handle === ownerHandle &&
        ownerVerdict === "snapshot" &&
        ownerEnabled &&
        ownerSessionAllowed &&
        ownerScope
        ? next
        : null,
    );
  });
  const sandboxRow = useSandboxRow("hostId", hostId, true);
  const returnsToHost = useDroppedChatReturns(ownerPoolState);
  const shown = useShownChatSession({
    chat: servingKey,
    next: { binding: next, servingHostId },
    keepOwner: keepShown && enabled,
    deferRelay,
    composing: tile.composing,
    onSandbox: sandboxRow !== undefined,
    hostArrives:
      returnsToHost ||
      (sandboxRow !== undefined &&
        (sandboxRow.state !== "awake" || tile.arrival !== null)),
  });
  useRecordTileSession(epicId, node.instanceId, shown.binding);
  const handle = shown.binding?.handle ?? null;
  if (handle !== previous) setPrevious(handle);
  const address = shown.binding?.address ?? null;
  function attachmentInput() {
    const attachment = localAttachmentEligible(
      returning,
      tile.parked,
      hostRefuses || hostCannotOpen,
      ownerPoolState === "dropped" || routedPoolState === "dropped",
    );
    if (!attachment) return null;
    const baseline =
      routedPoolState === "legacy"
        ? legacyOwnerBaseline(ownerHandle, ownerRead)
        : ownerVerdict === "snapshot";
    if (baseline === true) return "baseline" as const;
    function tileVerdict() {
      if (!ownerHandle) return "unbound";
      if (baseline === "unknown") return "unknown";
      if (typeof ownerVerdict === "object" || ownerVerdict === "failed")
        return "failed";
      return "unproven";
    }
    return {
      tileVerdict: tileVerdict(),
      shown: shown.binding?.servingHostId,
      routed: routedPoolState,
      enabled: ownerEnabled,
      sessionAllowed: ownerSessionAllowed,
      scope: ownerScope,
      ownerProbeReady,
      ownerState: ownerPoolState,
      deferRelay,
    };
  }
  const attachment = attachmentInput();
  const history = useLocalChatAttachmentLog(
    returning,
    routingOwnerUserId,
    ownerHandle,
    attachment,
  );
  // Keep only the primary write record when this committed owner is released.
  const captureOwner = useEffectEvent(() => {
    if (!attachment || !handle || ownerHandle !== handle) return;
    return primaryHistory(history, returning, routingOwnerUserId, {
      source: "shown-release",
      session: handle,
      bound: ownerHandle,
    }).remember;
  });
  // The selected live binding alone can adopt an open recovery attempt.
  useLayoutEffect(() => {
    const release = handle?.retainLiveView?.();
    const remember = captureOwner();
    return () => {
      remember?.();
      release?.();
    };
  }, [handle]);
  useChatTileLiveSurface({
    epicId: servingKey.epicId,
    chatId,
    hostId,
    instanceId: node.instanceId,
    ownerTag: ownerUserId,
    handle,
    address,
  });
  // A sandbox on its way to the chat has not had its time to open it yet.
  const arriving = hostCannotOpen && tile.arrival !== null;
  const cannotOpen = hostCannotOpen && !arriving;
  const opensForDropped = boxOpensForDropped({
    ownerPoolState,
    returnsToHost,
    cannotOpen,
    handle,
  });
  const shownArrival = useShownArrival(tile, opensForDropped, arriving, handle);
  const streamEvidence = useChatTileStreamEvidence(handle, servingKey);
  const retryLiveAcquisition = useCallback(
    (beginWait: () => void) => {
      beginWait();
      retryAcquisition();
    },
    [retryAcquisition],
  );
  return {
    computerMoving: shown.computerMoving,
    returnTimedOut: shown.returnTimedOut,
    // The next visible session can still be a cloud copy.
    retryComputer: (beginWait: () => void) => {
      if (enabled) retryComputer();
      else admission.retry?.(beginWait);
    },
    handle: shown.handle,
    ownerHandle,
    snapshotLoaded: shown.snapshotLoaded,
    keepOwner,
    computerAway: computerAway(
      returning,
      routedPoolState,
      handle,
      opensForDropped,
    ),
    keptAutoLate: shown.keptAutoLate,
    address,
    servingHostId,
    retryAcquisition: enabled ? retryLiveAcquisition : admission.retry,
    waitingForRecord: !enabled && !tile.parked,
    retryOwnerProbe,
    routingOwnerUserId,
    eviction: {
      served: opensForDropped,
      ownerPoolState,
      held: dropHeld,
      hostRefuses: hostRefuses && !arriving,
    },
    hostCannotOpen: cannotOpen,
    shownArrival,
    ownerRead,
    ...streamEvidence,
  };
}

/**
 * The message box takes messages for a chat its running host dropped until the
 * host's own copy is on screen, or the host says that it cannot open the chat.
 */
function boxOpensForDropped(input: {
  readonly ownerPoolState: ChatPeerState;
  readonly returnsToHost: boolean;
  readonly cannotOpen: boolean;
  readonly handle: ChatSessionStoreHandle | null;
}): boolean {
  return (
    input.ownerPoolState === "dropped" ||
    (input.returnsToHost &&
      !input.cannotOpen &&
      input.handle?.servingHostId === POOL_HOST_ID)
  );
}

/**
 * Whether the chat's running host dropped it, or did and is bringing it back.
 * Ends when the host goes away.
 */
function useDroppedChatReturns(ownerPoolState: ChatPeerState): boolean {
  const [dropped, setDropped] = useState(false);
  const returns =
    ownerPoolState === "dropped" || (dropped && ownerPoolState === "ready");
  if (returns !== dropped) setDropped(returns);
  return returns;
}

function useChatTileStreamEvidence(
  handle: ChatSessionStoreHandle | null,
  servingKey: ChatServingKey,
) {
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const identityMismatch = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().poolChatIdentityMismatch === true,
  );
  const snapshotOwnerUserId = useSyncExternalStore(subscribe, () =>
    handle === null ? null : sessionSnapshotOwner(handle.store.getState()),
  );
  const connectionStatus = useSyncExternalStore<StreamConnectionStatus | null>(
    subscribe,
    () => handle?.store.getState().connectionStatus ?? null,
  );
  const fatalClose = useSyncExternalStore(
    subscribe,
    () => handle?.store.getState().fatalClose ?? null,
  );
  const viewerId = useAuthStore(signedInUserId);
  const taskMove = useTaskMoveFreeze(servingKey.epicId);
  const proposalOwnerId = useSyncExternalStore(subscribe, () => {
    if (
      taskMove !== null ||
      handle === null ||
      handle.userId !== viewerId ||
      handle.epicId !== servingKey.epicId ||
      handle.chatId !== servingKey.chatId ||
      handle.servingHostId !== servingKey.hostId
    )
      return null;
    return liveBotProposalOwner(handle, handle.store.getState());
  });
  const hostLetsAct = useSyncExternalStore(
    subscribe,
    () =>
      handle !== null &&
      sessionLetsAct(handle.store.getState(), handle.servingHostId),
  );
  return {
    hostLetsAct,
    proposalOwnerId,
    identityMismatch,
    snapshotOwnerUserId,
    connectionStatus,
    fatalClose,
  };
}

/**
 * The waiting message open in the message box, while it waits. Only its own
 * host says that: the cloud's copy lists no queue, so over it the tile keeps
 * the message as the host last listed it.
 */
function useEditedQueueItem(
  items: ReadonlyArray<OpenChatQueuedItem>,
  editingQueueItemId: string | null,
  servedByPool: boolean,
): OpenChatQueuedPromptItem | null {
  const listed =
    items.find(
      (item): item is OpenChatQueuedPromptItem =>
        item.kind === "prompt" && item.queueItemId === editingQueueItemId,
    ) ?? null;
  const [kept, setKept] = useState(listed);
  const item =
    listed === null &&
    servedByPool &&
    kept !== null &&
    kept.queueItemId === editingQueueItemId
      ? kept
      : listed;
  if (item !== kept) setKept(item);
  return item;
}

/** No later message may overtake the opening or its queued messages. */
function openingSendRoute(
  chat: OpeningChat,
  opening: ChatTileOpening | null,
  state: ChatSessionState,
  editingQueueItemId: string | null,
): "wait" | "enqueue" | "live" {
  if (openingStopFor(useInitialChatHandoffStore.getState(), chat))
    return opening && editingQueueItemId === null ? "enqueue" : "wait";
  return editingQueueItemId === null &&
    waitsForOpeningSend(opening, state, selectUserMessageIds(state))
    ? "enqueue"
    : "live";
}

/** Whose chat the session says it is, once its snapshot is loaded. */
function sessionSnapshotOwner(state: ChatSessionState): string | null {
  return state.snapshotLoaded ? (state.access?.ownerUserId ?? null) : null;
}

/**
 * A chat the host is still converting from a terminal agent mounts none of the
 * live tile: no `chat.subscribe`, so nothing starts a session on it, whichever
 * path put the tile on the canvas - a restored layout, a notification focusing
 * an open tile, a drag. The upsert that ends the conversion swaps in the live
 * tile, which acquires its session and starts its load wait from then.
 */
function ChatTileForChat(props: ChatTileProps) {
  const tabHostId = useTabHostId();
  const epicHostId = useMaybeOpenEpicHandle()?.hostId ?? null;
  const chatId = props.node.id;
  // The tile's own host: a same-id agent moving on another host holds
  // nothing here, so this tile's live session mounts as usual.
  const pendingMove = useEpicChatPendingMove(chatId, tabHostId);
  // Set aside: its data could not be converted, so it mounts none of the live
  // tile either, and reads nothing, while the reason holds.
  const setAside = useSetAsideChat(chatId, tabHostId);
  if (setAside) {
    return (
      <div
        data-testid="chat-tile"
        data-node-id={props.node.id}
        className="flex h-full min-h-0 flex-col"
      >
        <ChatInputTerminal {...props} sourceHostId={epicHostId} />
        <ChatTileSetAside
          chatId={props.node.id}
          testId={`chat-tile-set-aside-${props.node.id}`}
        />
      </div>
    );
  }
  if (pendingMove) {
    return (
      <div
        data-testid="chat-tile"
        data-node-id={props.node.id}
        className="flex h-full min-h-0 flex-col"
      >
        <ChatInputTerminal {...props} sourceHostId={epicHostId} />
        <ChatTilePendingMove
          chatId={chatId}
          testId={`chat-tile-pending-move-${props.node.id}`}
        />
      </div>
    );
  }
  return <LiveChatTile {...props} />;
}

function ChatInputTerminal(
  props: ChatTileProps & { readonly sourceHostId: string | null },
): ReactNode {
  const epicId = useOpenEpicId();
  const owner = use(OpeningComposerContext);
  const {
    viewTabId,
    node: { id: chatId, instanceId: tileInstanceId },
  } = props;
  useLayoutEffect(() => {
    dropStartupKeysFor({ epicId, chatId, viewTabId, tileInstanceId });
  }, [epicId, chatId, viewTabId, tileInstanceId]);
  if (owner?.binding.hostId !== props.sourceHostId) return null;
  return (
    <OpeningChatTerminal
      tile={{
        epicId,
        chatId: props.node.id,
        viewTabId: props.viewTabId,
        tileInstanceId: props.node.instanceId,
      }}
    />
  );
}

/**
 * Existence evidence for a chat with no record here that this tile did not
 * open across hosts: a published cloud row, or an open by address.
 */
interface ChatTileOpenEvidence {
  readonly known: boolean;
  readonly retry: ChatTilePreContentFrame["retryAcquisition"];
}

function useRecordlessOpenEvidence(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabHostId: string;
  readonly wanted: boolean;
}): ChatTileOpenEvidence {
  const { epicId } = args;
  const tabHostClientForRecordEvidence = useTabHostClient();
  const queryClient = useQueryClient();
  const cloudChatsForRecordEvidence = useCloudChatList({
    client: tabHostClientForRecordEvidence,
    taskId: args.epicId,
    enabled: args.wanted,
  });
  // The id alone is not the identity: `chatId` is host-minted and the list
  // deliberately carries every task-visible row including collaborators'. A
  // row proves this tab's chat when it is the viewer's own, or when the tab's
  // host owns it, since that host minted the id: a collaborator's chat opened
  // on the host serving this task. A collaborator's row on another host is a
  // different chat. Same predicate the canvas's two record gates read.
  const isCloudKnown =
    args.wanted &&
    (cloudChatsForRecordEvidence.data?.chats.some(
      (chat) =>
        chat.identity.chatId === args.chatId &&
        cloudRowKeepsChatTileLive(chat, args.tabHostId),
    ) ??
      false);
  // An open by address is evidence too: the click that filed it had the agent
  // confirmed by the cloud or found in this task's list, so the chat exists
  // even when it is not the viewer's own and has no record here. The serving
  // host still refuses it if it is not the chat the click named.
  const openedByAddress =
    useChatOpenExpectation({
      epicId: args.epicId,
      chatId: args.chatId,
      hostId: args.tabHostId,
    }) !== null;
  const { isEnabled, fetchStatus, refetch } = cloudChatsForRecordEvidence;
  const retry = useCallback(
    (beginWait: () => void) => {
      // Refetch joins a pending query, including its retry backoff. Keep the
      // existing deadline visible until a click starts a fresh request.
      const listKey = cloudChatListQueryKey({
        hostId: tabHostClientForRecordEvidence?.getActiveHostId() ?? null,
        viewerUserId: cloudChatViewerIdSnapshot(),
        taskId: epicId,
      });
      const current =
        queryClient.getQueryState(listKey)?.fetchStatus ?? fetchStatus;
      void refetch({ cancelRefetch: false });
      if (current === "idle") beginWait();
    },
    [epicId, fetchStatus, queryClient, refetch, tabHostClientForRecordEvidence],
  );
  return {
    known: isCloudKnown || openedByAddress,
    retry: args.wanted && isEnabled ? retry : undefined,
  };
}

function useChatTileOpenAdmission(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabHostId: string;
  readonly hasLocalRecord: boolean;
  readonly liveMoveKnown: boolean;
}): { readonly parked: boolean; readonly evidence: ChatTileOpenEvidence } {
  const { epicId, chatId, tabHostId, hasLocalRecord, liveMoveKnown } = input;
  // A peer chat may never have a local record, so its tab opens without one.
  // Decide at mount because tabs keep their host even when the active host
  // changes.
  const hostBinding = useHostBinding();
  // Use the session's projection host like tab-group-view and route sync.
  // It can differ from the effective host during a re-point.
  const projectionHostId = useCanvasHostId();
  const [isCrossHostOpen] = useState(() => {
    // A null host id is ignorance (binding still resolving), not evidence of
    // a cross-host open - exempting on it would reopen the subscribe-first
    // race for every chat mounted during bootstrap. Only a KNOWN, different
    // host earns the exemption.
    // A derived id is still unresolved until its directory row arrives.
    const projectionEntry =
      hostBinding === null || projectionHostId === null
        ? null
        : hostBinding.hostClient.resolveHostById(projectionHostId);
    return projectionEntry !== null && projectionEntry.hostId !== tabHostId;
  });
  // The tab of a chat being created opens with the create's request, and its
  // computer can read the two in either order. One it has not created yet is
  // refused for good.
  const createUnanswered = useInitialChatHandoffStore((state) =>
    selectChatCreateUnanswered(state, epicId, chatId),
  );
  // The record-less same-host case: a published cloud row is
  // existence evidence too, and it is the ONLY evidence a swept chat has
  // left locally. Consulted only when the two gates above have already
  // refused, so the ordinary live path costs nothing extra.
  //
  // This cannot reopen the create race it replaces evidence for. A chat is
  // published by its owning host well AFTER `epic.createChat` returns, so a
  // create in flight is cloud-UNKNOWN by construction and stays gated - the
  // suppression for that window remains the canvas's
  // `pendingCreateArtifactIds` (`tab-group-view.tsx`) and the handoff
  // driver's own readiness deadline, neither of which this touches.
  //
  // `useTabHostClient` rather than the app-wide client: this is a tab, and
  // the tab's bound host is the one whose registry would have to hold the
  // chat. For a same-host tab that resolves to the same host id the canvas's
  // `useCloudChatList` already keyed its copy of `epic.listCloudChats` under,
  // so the two share one cache entry and one request.
  const recordlessEvidence = useRecordlessOpenEvidence({
    epicId,
    chatId,
    tabHostId,
    wanted: !hasLocalRecord && !isCrossHostOpen,
  });
  // Renderer parking: a parked epic holds no
  // `chat.subscribe`, because that subscription claims a VISIBLE lease on the
  // epic through the host's chat session and one survivor pins the slot.
  // The registry releases sessions at park time. Without this gate,
  // a still-mounted tile could reacquire one on its next render.
  const parked = useEpicParked(epicId);
  return {
    parked,
    evidence: {
      known:
        hasLocalRecord ||
        (isCrossHostOpen && !createUnanswered) ||
        recordlessEvidence.known ||
        liveMoveKnown,
      retry: parked ? undefined : recordlessEvidence.retry,
    },
  };
}

/** A fork can share the open chat's id without sharing its owner's card rights. */
function chatForProposals(
  record: ChatProjection | null,
  ownerUserId: string | undefined,
): ChatProjection | null {
  return ownerUserId !== undefined &&
    record !== null &&
    record.userId !== null &&
    record.userId !== ownerUserId
    ? null
    : record;
}

/**
 * The bot a chat's cards read, and whether the person may answer them. The
 * task lists only the person's own chats, so for anyone else the bot is named
 * by the owner the tile or its session knows.
 */
function useTriggerSession({
  chatId,
  chat,
  ownerUserId,
  session,
  handle,
  chatKind,
  proposalOwnerId,
  liveMoveActiveHere,
  hostLetsAct,
  canEditTask,
  readOnlyNotice,
}: {
  chatId: string;
  chat: ChatProjection | null;
  ownerUserId: string | undefined;
  session: ChatTileSessionValue | null;
  handle: ChatSessionStoreHandle | null;
  chatKind: ChatTitleKind;
  proposalOwnerId: string | null;
  liveMoveActiveHere: boolean;
  hostLetsAct: boolean;
  canEditTask: boolean;
  readOnlyNotice: string | null;
}) {
  const bot =
    session === null
      ? null
      : connectorBotKeyOf(session.epicId, {
          id: chatId,
          userId: chat?.userId ?? ownerUserId ?? null,
        });
  const { canWrite, canEdit, canDismissConnect } = chatProposalRights({
    chat,
    liveMoveActiveHere,
    confirmedOwner:
      proposalOwnerId !== null && proposalOwnerId === bot?.botOwnerKey,
    hostLetsAct,
    canEditTask,
    readOnlyNotice,
  });
  // Without a record, canEdit already requires this host to name a bot.
  const eligible = useWaitingTriggerEditor(
    bot,
    canEdit &&
      (chat === null ||
        (chatKind === "bot" && chat.hostId === session?.hostId)),
  );
  const threadBot = useThreadBot(bot, ownerUserId);
  return {
    bot,
    threadBot,
    canEdit,
    canWrite,
    canDismissConnect,
    waitingTriggers: eligible ? handle?.waitingTriggers : undefined,
  };
}

function useLiveChatBanner(input: {
  readonly computerMoving: boolean;
  readonly eviction: {
    readonly served: boolean;
    readonly hostRefuses: boolean;
    readonly ownerPoolState: ChatPeerState;
  };
  readonly keepOwner: boolean;
  readonly hasSandboxLine: boolean;
  readonly reachabilityStatus: HostReachability["status"];
  readonly lease: HostLeaseSnapshot | null;
  readonly hasReadySession: boolean;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly chatId: string;
  readonly tabHostId: string;
  readonly liveCloneOwner: string | undefined;
  readonly hostLabel: string | null;
  readonly snapshotLoaded: boolean;
  readonly originalComputerRetry: ChatOriginalComputerRetry | null;
}): {
  readonly banner: ReactNode;
  readonly offline: boolean;
  readonly retryRowAction: ChatOriginalComputerRetry | null;
} {
  // A dropped chat can stay on its copy indefinitely. Once its computer
  // takes it back, only a manual Retry can restart a silent first read.
  const { served, hostRefuses, ownerPoolState } = input.eviction;
  const stalledReturn = useLoadDeadline(
    served && ownerPoolState === "ready" ? input.tabHostId : null,
    CHAT_LOAD_DEADLINE_MS,
  );
  // The sandbox or reconnecting line already explains the wait.
  const strip =
    input.keepOwner || input.hasSandboxLine
      ? null
      : chatPreContentStrip(
          input.reachabilityStatus,
          input.lease,
          input.hasReadySession,
        );
  if (input.computerMoving)
    return { offline: strip === "offline", retryRowAction: null, banner: null };
  if (strip === "offline") {
    const retryAction = input.snapshotLoaded
      ? input.originalComputerRetry
      : null;
    return {
      offline: true,
      retryRowAction: null,
      banner: (
        <ChatDeadTileBannerContainer
          epicId={input.epicId}
          tabId={input.viewTabId}
          chatId={input.chatId}
          sourceHostId={input.tabHostId}
          sourceOwnerUserId={input.liveCloneOwner}
          hostLabel={input.hostLabel}
          reason="host-offline"
          // This mount's body is a load state or a cached live session -
          // never a published copy the banner could truthfully point at.
          showsPublishedCopy={false}
          renderExtraActions={
            retryAction !== null
              ? (inBanner) =>
                  inBanner ? (
                    <ChatOriginalComputerRetryButton
                      key={retryAction.hostId}
                      action={retryAction}
                      label="Retry"
                      row={false}
                    />
                  ) : (
                    <ChatOriginalComputerRetryRow action={retryAction} />
                  )
              : undefined
          }
          testId={`chat-dead-tile-${input.chatId}`}
        />
      ),
    };
  }
  const retryRowAction =
    input.snapshotLoaded && (!served || hostRefuses || stalledReturn)
      ? input.originalComputerRetry
      : null;
  if (strip === "starting") {
    // The bound host is coming back: this machine's host hasn't published
    // yet (boot/ensure/wake), or the host's lease vouches for a restart it
    // announced, remote hosts included. Never offer Clone here -
    // cloning would fork a healthy thread.
    return {
      offline: false,
      retryRowAction,
      banner: (
        <ChatHostStartingBanner
          className={undefined}
          testId={`chat-host-starting-${input.chatId}`}
        />
      ),
    };
  }
  return { offline: false, retryRowAction, banner: null };
}

function LiveChatIdentityMismatchNotice(props: {
  readonly tileProps: ChatTileProps;
  readonly servingHostId: string;
  readonly hostLabel: string | null;
  readonly chatKind: ChatTitleKind;
}): ReactNode {
  const outcome = {
    kind: "ambiguous-identity",
    resolvedOwnerUserId: null,
  } as const;
  return (
    <>
      <ChatInputTerminal
        {...props.tileProps}
        sourceHostId={props.servingHostId}
      />
      <PublishedChatNotice
        state={{ kind: "refused", read: { chat: null, outcome } }}
        ownerLabel={props.hostLabel ?? ""}
        chatKind={props.chatKind}
        refusal={describeCloudChatRefusal(outcome, props.chatKind)}
      />
    </>
  );
}

/** The outgoing conversation of a live move to this tile's computer. */
interface CarriedMoveTranscript {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  /** Whether a close of the session here is an earlier move's, not this one's. */
  readonly isEarlierClose: (fatalClose: FatalErrorDetails) => boolean;
}

function useLiveChatMoveState(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabHostId: string;
  readonly servingKey: ChatServingKey;
}): {
  readonly liveMove: ChatLiveMoveState | null;
  readonly liveMoveTargetsHere: boolean;
  readonly liveMoveActiveHere: boolean;
  readonly carriedMoveTranscript: CarriedMoveTranscript | undefined;
} {
  const { epicId, chatId, tabHostId, servingKey } = input;
  const liveMove = useChatLiveMove(epicId, chatId);
  const remoteLiveTransfer =
    useChatLiveTransferTargetHostId(servingKey) !== null;
  const liveMoveTargetsHere =
    liveMove?.phase === "moving" && liveMove.targetHostId === tabHostId;
  const liveMoveActiveHere = chatMoveActiveHere(
    tabHostId,
    liveMove,
    remoteLiveTransfer,
  );
  const carriedMoveTranscript = useMemo(
    () =>
      liveMoveTargetsHere && liveMove.carriedMessages !== null
        ? {
            messages: liveMove.carriedMessages,
            transcriptWindow: liveMove.carriedTranscriptWindow,
            isEarlierClose: (fatalClose: FatalErrorDetails) =>
              isEarlierMoveClose(liveMove, tabHostId, fatalClose.code),
          }
        : undefined,
    [liveMove, liveMoveTargetsHere, tabHostId],
  );
  return {
    liveMove,
    liveMoveTargetsHere,
    liveMoveActiveHere,
    carriedMoveTranscript,
  };
}

function destinationMoveRecoveredLive(input: {
  readonly liveMove: ChatLiveMoveState;
  readonly tabHostId: string;
  readonly handle: ChatSessionStoreHandle | null;
  readonly connectionStatus: StreamConnectionStatus | null;
  readonly snapshotLoaded: boolean;
  readonly fatalClose: FatalErrorDetails | null;
}): boolean {
  const {
    liveMove,
    tabHostId,
    handle,
    connectionStatus,
    snapshotLoaded,
    fatalClose,
  } = input;
  if (
    liveMove.targetHostId !== tabHostId ||
    liveMove.targetHostId === liveMove.sourceHostId
  ) {
    return false;
  }
  return (
    handle?.servingHostId === tabHostId &&
    connectionStatus === "open" &&
    snapshotLoaded &&
    fatalClose === null
  );
}

function useSettleLiveChatMove(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabHostId: string;
  readonly liveMove: ChatLiveMoveState | null;
  readonly liveMoveTargetsHere: boolean;
  readonly handle: ChatSessionStoreHandle | null;
  readonly connectionStatus: StreamConnectionStatus | null;
  readonly snapshotLoaded: boolean;
  readonly fatalClose: FatalErrorDetails | null;
  readonly reachabilityStatus: HostReachability["status"];
  readonly leaseStatus: HostLeaseSnapshot["status"] | undefined;
}): void {
  const {
    epicId,
    chatId,
    tabHostId,
    liveMove,
    liveMoveTargetsHere,
    handle,
    connectionStatus,
    snapshotLoaded,
    fatalClose,
    reachabilityStatus,
    leaseStatus,
  } = input;
  useEffect(() => {
    const destinationLost =
      reachabilityStatus === "unreachable" || leaseStatus === "dead";
    if (liveMove === null) {
      if (destinationLost || fatalClose !== null)
        endPendingChatMoveOnHost(epicId, chatId, tabHostId);
      return;
    }
    if (
      destinationMoveRecoveredLive({
        liveMove,
        tabHostId,
        handle,
        connectionStatus,
        snapshotLoaded,
        fatalClose,
      })
    ) {
      settleChatLiveMoveFromStream(liveMove, null);
      return;
    }
    if (!liveMoveTargetsHere) return;
    if (destinationLost) {
      endPendingChatMove(epicId, chatId, liveMove.operationId);
      clearChatLiveMove(epicId, chatId);
      return;
    }
    if (
      fatalClose === null ||
      isEarlierMoveClose(liveMove, tabHostId, fatalClose.code)
    ) {
      return;
    }
    if (fatalClose.code === "CHAT_NOT_VISIBLE") {
      endPendingChatMove(epicId, chatId, liveMove.operationId);
      clearChatLiveMove(epicId, chatId);
    } else {
      settleChatLiveMoveFromStream(liveMove, fatalClose);
    }
  }, [
    chatId,
    connectionStatus,
    epicId,
    fatalClose,
    handle,
    leaseStatus,
    liveMove,
    liveMoveTargetsHere,
    reachabilityStatus,
    snapshotLoaded,
    tabHostId,
  ]);
}

function openChatRowsOrNull(
  rows: OpenChatRows,
  fatalClose: ChatSessionState["fatalClose"],
): OpenChatRows | null {
  return fatalClose === null ? rows : null;
}

function ChatReturnRetry({
  timedOut,
  retryComputer,
}: {
  readonly timedOut: boolean;
  readonly retryComputer: () => void;
}) {
  const taskBlocked = use(TaskCanvasBlocked);
  if (!timedOut || taskBlocked) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-2 px-3 py-1.5 text-ui-sm text-muted-foreground"
    >
      {CHAT_COMPUTER_RETURN}
      <Button size="xs" variant="outline" type="button" onClick={retryComputer}>
        Retry
      </Button>
    </div>
  );
}

function LiveChatTile(props: ChatTileProps) {
  const chipIdentityMismatch = useAgentChipIdentityMismatch(
    props.node.instanceId,
  );
  const { node, viewTabId, isActive } = props;
  const epicId = useOpenEpicId();
  const chatKind = useChatTitleKind(node.id);
  const tabOwnerUserId = node.type === "chat" ? node.ownerUserId : undefined;
  const titleOwner = useChatTitleOwner(
    node.type === "chat"
      ? { epicId, chatId: node.id, hostId: node.hostId }
      : null,
    node.instanceId,
    tabOwnerUserId,
  );
  const chatRecord = useChatById(node.id);
  const [chatRows] = useState(() => createOpenChatRows(node.id));
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const tabHostId = useTabHostId();
  const servingKey = { hostId: tabHostId, epicId, chatId: node.id };
  const listed = useChatListed(chatRecord !== null, {
    ...servingKey,
    ownerUserId: tabOwnerUserId,
  });
  const {
    liveMove,
    liveMoveTargetsHere,
    liveMoveActiveHere,
    carriedMoveTranscript,
  } = useLiveChatMoveState({
    epicId,
    chatId: node.id,
    tabHostId,
    servingKey,
  });
  const { evidence, parked } = useChatTileOpenAdmission({
    epicId,
    chatId: node.id,
    tabHostId,
    hasLocalRecord: listed,
    liveMoveKnown: liveMoveTargetsHere,
  });
  // Held here, above the session routing, so a word being composed keeps the
  // session its box is in, and reported to the tab body, which holds its swap
  // to the published copy.
  const composition = useChatTileComposition();
  useEffect(() => {
    reportChatTileComposing(node.instanceId, composition.composing);
    return () => {
      reportChatTileComposing(node.instanceId, false);
    };
  }, [node.instanceId, composition.composing]);
  const arrival = useSandboxArrival(tabHostId);
  const reachedBeforeOpening = useReachedBeforeOpening(tabHostId);
  const {
    handle,
    snapshotLoaded,
    keptAutoLate,
    computerMoving,
    returnTimedOut,
    retryComputer,
    keepOwner,
    computerAway,
    address,
    servingHostId,
    retryAcquisition,
    waitingForRecord,
    retryOwnerProbe,
    routingOwnerUserId,
    ownerHandle,
    eviction,
    hostCannotOpen,
    shownArrival,
    ownerRead,
    identityMismatch,
    hostLetsAct,
    proposalOwnerId,
    snapshotOwnerUserId,
    connectionStatus,
    fatalClose,
  } = useChatTileTranscript(node, servingKey, evidence, {
    parked,
    composing: useComposedWordHolds(composition.composing),
    arrival,
    reachedBeforeOpening,
  });
  const unrecordedChat = useUnrecordedChat({
    epicId,
    chatId: node.id,
    hostId: tabHostId,
    ownerUserId: routingOwnerUserId ?? snapshotOwnerUserId ?? undefined,
    record: chatRecord,
    snapshotLoaded,
  });
  const onSandbox = useSandboxHostListed(tabHostId);
  // The session this tile acquired, for the transcript's own readers of it.
  const tileSession = useMemo<ChatTileSessionValue | null>(
    () => (address === null ? null : { epicId, address, hostId: tabHostId }),
    [address, epicId, tabHostId],
  );
  useEffect(() => {
    if (handle !== null) {
      notifyChatTileSessionAcquired(
        epicId,
        tabHostId,
        node.id,
        node.instanceId,
      );
    }
  }, [handle, epicId, tabHostId, node.id, node.instanceId]);
  const evictedSend = useEvictedChatSend({
    epicId,
    chatId: node.id,
    hostId: tabHostId,
    served: eviction.served,
    held: eviction.held,
    hostRefuses: eviction.hostRefuses,
  });
  useWaitingSendRefusal(
    ownerHandle,
    servingHostId === POOL_HOST_ID,
    evictedSend,
  );
  const reachability = useHostReachability(servingHostId);
  const hostLabel = useChatTileHostLabel(reachability, servingHostId);
  const {
    sandbox,
    sandboxState,
    startSandbox,
    explainsLoad,
    sandboxBody,
    readOnlyNotice,
  } = useChatTileSandboxPresentation({
    epicId,
    node,
    handle,
    snapshotLoaded,
    arrival: shownArrival,
    hostCannotOpen,
    ownerRead,
    tabHostId,
    projectedOwnerUserId: chatRecord?.userId,
  });
  const liveCloneOwner =
    titleOwner.ownerUserId ?? snapshotOwnerUserId ?? undefined;
  const proposals = useTriggerSession({
    chatId: node.id,
    chat: chatForProposals(chatRecord, liveCloneOwner),
    ownerUserId: liveCloneOwner,
    session: tileSession,
    handle,
    chatKind,
    proposalOwnerId,
    liveMoveActiveHere,
    hostLetsAct,
    canEditTask,
    readOnlyNotice,
  });
  const lease = useHostLease(servingHostId);
  const hasReadySession = useRemoteSessionPollReadiness(servingHostId);
  useSettleLiveChatMove({
    epicId,
    chatId: node.id,
    tabHostId,
    liveMove,
    liveMoveTargetsHere,
    handle,
    connectionStatus,
    snapshotLoaded,
    fatalClose,
    reachabilityStatus: reachability.status,
    leaseStatus: lease?.status,
  });
  useReopenRefusedChat({
    handle,
    epicId,
    chatId: node.id,
    snapshotLoaded,
    fatalClose,
  });
  const ownerRetryAction = useChatOriginalComputerRetryAction(
    { ...servingKey, instanceId: node.instanceId },
    routingOwnerUserId,
    retryOwnerProbe,
  );
  const originalComputerRetry = explainsLoad ? null : ownerRetryAction;
  const awayDraft = useAwayChatDraft({
    handle,
    owner: ownerHandle,
    hostId: tabHostId,
    snapshotOwner: snapshotOwnerUserId,
    canEditTask,
    onSandbox,
    sandboxLine: sandbox.line !== null,
    snapshotLoaded,
    identityMismatch,
    hostCannotOpen,
    closed: fatalClose !== null,
    missing: ownerRead === "missing",
    writable: hostLetsAct,
    away: computerAway,
  });
  useReportChatTileKeepsScreen(
    node.instanceId,
    keepsScreen({
      awayDraft,
      keepOwner,
      snapshotLoaded,
      fatalClose,
      connectionStatus,
      sandbox,
    }),
  );
  // The chat's own bounded load (invariant 6), for both halves of the wait:
  // while `handle === null`, and after it until the first snapshot. The
  // handle-pending half has THREE causes that look identical from here: the
  // tab's host client is null so every `useHostQuery` disabled itself,
  // the subscription is live but nothing has arrived, or the
  // directory has not answered at all (`checking`). The reader cannot act
  // on the difference, so all three share the same bounded load body and
  // deadline. The wait is recorded here, above the branch, so the handle
  // arriving restarts none of its deadlines.
  const { wait, restartWait } = useChatTileLoadWait({
    identity: {
      epicId,
      chatId: node.id,
      instanceId: node.instanceId,
      hostId: tabHostId,
    },
    viewTabId,
    handle,
    snapshotLoaded,
  });
  const preContentFrame = useMemo<ChatTilePreContentFrame>(
    () => ({
      wait,
      restartWait,
      servingHostId,
      retryAcquisition,
      waitingForRecord,
      originalComputerRetry,
      reachability,
      hasReadySession,
      sandbox: sandboxBody,
    }),
    [
      wait,
      restartWait,
      servingHostId,
      retryAcquisition,
      waitingForRecord,
      originalComputerRetry,
      reachability,
      hasReadySession,
      sandboxBody,
    ],
  );
  // A new task's chat is drawn from its first message by the record that
  // hosts it until this tile draws its own (`OpeningChatTranscript`): an
  // ordinary wait draws nothing over it, and only there.
  const profileUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const recordOpening = use(OpeningBotContext);
  const drawnOpening = useInitialChatHandoffStore(
    (state) =>
      recordOpening?.chatId === node.id &&
      selectOpeningHandoff(state, {
        userId: profileUserId,
        hostId: tabHostId,
        epicId,
        chatId: node.id,
      }) !== null,
  );
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const loadFocusHold = useChatLoadFocusHold({
    loaded: snapshotLoaded,
    active: isActive,
    surface: surfaceRef,
  });
  // The clone-offer hook runs `useEpicCreateChatForHostClient`, which
  // subscribes to
  // the host runtime. Mount it only when the banner is actually
  // shown so the live render path does not pay the subscription cost
  // (and tests that omit the host runtime provider stay green).
  //
  // The strip is the one `chatPreContentStrip` names, so the body below it
  // reads the same answer: a lease that reads dead and offline draws the
  // offline strip and its recovery action while the directory still says the
  // host is reachable.
  const {
    banner: deadTileBanner,
    retryRowAction,
    offline,
  } = useLiveChatBanner({
    computerMoving,
    eviction,
    keepOwner,
    hasSandboxLine: sandbox.line !== null,
    reachabilityStatus: reachability.status,
    lease,
    hasReadySession,
    epicId,
    viewTabId,
    chatId: node.id,
    tabHostId,
    liveCloneOwner,
    hostLabel,
    snapshotLoaded,
    originalComputerRetry,
  });

  // The one line a sandbox's state says, in the composer's place once the
  // transcript is in and as the body before it.
  const offerSource: ChatOfferSource = {
    epicId,
    tabId: viewTabId,
    chatId: node.id,
    sourceHostId: tabHostId,
    sourceOwnerUserId: liveCloneOwner,
  };
  const stateLine = chatSandboxStateLine(
    sandbox.line,
    <SandboxLineActions chat={offerSource} sandbox={sandboxState} />,
  );

  const hideCatchingUp =
    computerMoving || sandbox.line !== null || liveMoveActiveHere;
  if (identityMismatch || chipIdentityMismatch) {
    return (
      <LiveChatIdentityMismatchNotice
        tileProps={props}
        servingHostId={servingHostId}
        hostLabel={hostLabel}
        chatKind={chatKind}
      />
    );
  }

  const recovery = (
    <ChatReturnRetry
      timedOut={returnTimedOut}
      retryComputer={() => retryComputer(() => preContentFrame.restartWait(0))}
    />
  );

  if (handle === null) {
    return (
      <ChatComputerMoving value={computerMoving}>
        <div
          ref={surfaceRef}
          data-testid="chat-tile"
          data-node-id={node.id}
          className="flex h-full min-h-0 flex-col"
        >
          {recovery}
          {deadTileBanner}
          <ChatTileCatchingUpBanner
            chat={servingKey}
            sandboxSays={hideCatchingUp}
          />
          <ChatStateLineContext value={stateLine}>
            <ChatTilePreContent
              chatId={node.id}
              testId={`chat-tile-pre-content-${node.id}`}
              frame={preContentFrame}
              session={null}
              calmWait={drawnOpening ? "transcript" : "body"}
            />
          </ChatStateLineContext>
          <ChatSandboxFooter
            line={sandboxFooterLine(sandbox.line, !drawnOpening)}
            typingStarts={false}
            changeHost={<ChatFooterChangeHost chat={offerSource} />}
          />
        </div>
      </ChatComputerMoving>
    );
  }

  return (
    <ChatComputerMoving value={computerMoving}>
      {recovery}
      <div
        ref={surfaceRef}
        inert={computerMoving}
        className="flex h-full min-h-0 flex-col"
        data-node-id={node.id}
      >
        <ChatRecovery active={offline} />
        {deadTileBanner}
        <ChatTileCatchingUpBanner
          chat={servingKey}
          sandboxSays={hideCatchingUp}
        />
        <ChatOriginalComputerRetryRow action={retryRowAction} />
        <PendingSandboxSendForChat
          epicId={epicId}
          chatId={node.id}
          tabId={viewTabId}
        />
        <TileRemovedProfiles hostId={tabHostId}>
          <ChatSandboxLineContext value={sandbox.line !== null}>
            <ChatSandboxFooterBlocksComposerContext
              value={footerReplacesBox(sandbox)}
            >
              <ChatStateLineContext value={stateLine}>
                <PaneActivationFocusIntentContext value={loadFocusHold.intent}>
                  <ChatLoadAutofocusContext value={loadFocusHold.loadAutofocus}>
                    <ChatTileSessionContext value={tileSession}>
                      <TriggerProposalProvider
                        hostId={tabHostId}
                        surfaceId={viewTabId}
                        {...proposals}
                      >
                        <ChatTileCompositionContext value={composition}>
                          <TileChatRowsScope
                            handle={handle}
                            rows={openChatRowsOrNull(chatRows, fatalClose)}
                          >
                            <ChatTileSessionView
                              titleOwner={titleOwner}
                              statedChat={unrecordedChat.stated}
                              statedChatAwaited={unrecordedChat.awaited}
                              drawnBeforeStated={unrecordedChat.drawnBefore}
                              handle={handle}
                              node={node}
                              viewTabId={viewTabId}
                              tileId={props.tileId}
                              isActive={isActive}
                              currentEpicId={epicId}
                              ownerHostId={tabHostId}
                              restingSandbox={boxSandboxOf(sandbox)}
                              onStartSandbox={startSandbox}
                              sandboxLine={sandbox.line}
                              evictedSend={evictedSend}
                              awayDraft={awayDraft}
                              readOnlyNotice={readOnlyNotice}
                              isLiveSession
                              keptAutoLate={keptAutoLate}
                              onSandbox={onSandbox}
                              liveMoveInPlace={liveMoveActiveHere}
                              carriedMoveTranscript={carriedMoveTranscript}
                              preContent={preContentFrame}
                            />
                          </TileChatRowsScope>
                        </ChatTileCompositionContext>
                      </TriggerProposalProvider>
                    </ChatTileSessionContext>
                  </ChatLoadAutofocusContext>
                </PaneActivationFocusIntentContext>
              </ChatStateLineContext>
            </ChatSandboxFooterBlocksComposerContext>
          </ChatSandboxLineContext>
        </TileRemovedProfiles>
      </div>
    </ChatComputerMoving>
  );
}

/**
 * "Ran on <label> (removed)" for a message anchored to a since-tombstoned
 * profile. It follows the list the tile asks for anyway, apart from the tile,
 * so an account removed while the chat is hidden is right in the first frame
 * of its return. `hostId` goes along because this list is evidence about a
 * profile only for anchors minted on THIS host - an anchor a fork carried
 * from another machine names a profile id that is host-local there and can
 * never match here.
 */
function TileRemovedProfiles(props: {
  readonly hostId: string;
  readonly children: ReactNode;
}): ReactNode {
  const accounts =
    useFollowedAccounts(
      useTabHostClient(),
      useShownOnce(useTileBodyVisible()),
    ) ?? NO_ACCOUNTS;
  return (
    <TombstonedProfileProvider
      providers={accounts.providers}
      removedProfiles={accounts.removedProfiles}
      hostId={props.hostId}
    >
      {props.children}
    </TombstonedProfileProvider>
  );
}

/**
 * The serving handoff's line, unless the chat's sandbox says its own one
 * line: a sandbox chat shows exactly one.
 */
function ChatTileCatchingUpBanner(props: {
  readonly chat: ChatServingKey;
  readonly sandboxSays: boolean;
}): ReactNode {
  const serving = useChatServing(props.chat);
  const chatKind = useChatTitleKind(props.chat.chatId);
  if (
    props.sandboxSays ||
    serving?.state !== "catching-up" ||
    serving.catchingUp === null
  )
    return null;
  return (
    <ChatCatchingUpBanner
      reason={serving.catchingUp}
      chatKind={chatKind}
      testId={`chat-catching-up-${props.chat.chatId}`}
    />
  );
}

/**
 * A published copy's catching-up line, unless the owner sandbox says its own
 * one line, as {@link ChatTileCatchingUpBanner} yields on the live tile.
 */
export function SubstitutedCatchingUpBanner(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerHostId: string;
  readonly reason: ChatCatchingUpReason;
  readonly testId: string;
}): ReactNode {
  const reachability = useHostReachability(props.ownerHostId);
  const reachable = reachability.status === "reachable";
  const chatKind = useChatTitleKind(props.chatId);
  const state = useChatSandboxState(props.epicId, props.ownerHostId, reachable);
  const view = resolveChatSandbox(state, {
    reachable,
    ownedByViewer: false,
    environmentOwned: false,
    startAsked: false,
  });
  if (view.line !== null) return null;
  return (
    <ChatCatchingUpBanner
      reason={props.reason}
      chatKind={chatKind}
      testId={props.testId}
    />
  );
}

/** The load body and composer yield to the same sandbox line. */
function useChatTileSandboxPresentation(input: {
  readonly epicId: string;
  readonly node: EpicNodeRef;
  readonly handle: ChatSessionStoreHandle | null;
  readonly snapshotLoaded: boolean;
  readonly arrival: SandboxArrival;
  readonly hostCannotOpen: boolean;
  readonly ownerRead: CopyOwnerRead;
  readonly tabHostId: string;
  readonly projectedOwnerUserId: string | null | undefined;
}) {
  const { epicId, node, handle, tabHostId, projectedOwnerUserId } = input;
  const ownerReachability = useHostReachability(tabHostId);
  const ownerLease = useHostLease(tabHostId);
  const ownerSessionReady = useRemoteSessionPollReadiness(tabHostId);
  const { state: sandboxState, reachable: ownerReachable } =
    useLiveChatSandboxState({
      epicId,
      chatId: node.id,
      hostId: tabHostId,
      ownerReachable:
        chatPreContentStrip(
          ownerReachability.status,
          ownerLease,
          ownerSessionReady,
        ) === "none",
      hostCopy: useHostCopyOnScreen(tabHostId, handle, input.snapshotLoaded),
      arrival: input.arrival,
    });
  const clickedPoolOwner =
    handle?.poolOwnerUserId !== undefined &&
    handle.poolOwnerUserId !== null &&
    node.type === "chat"
      ? node.ownerUserId
      : undefined;
  const copyFacts = useChatOwnerCopyFacts(
    clickedPoolOwner ?? projectedOwnerUserId ?? null,
    tabHostId,
    node.id,
  );
  const start = useChatSandboxStart(
    { epicId, chatId: node.id },
    sandboxState,
    useHeldChatMessage(epicId, node.id),
  );
  const sandbox = resolveChatSandbox(sandboxState, {
    ...copyFacts,
    reachable: ownerReachable,
    startAsked: start.asked,
  });
  const poolReadOnlyNotice = usePoolChatReadOnlyNotice({
    handle,
    epicId,
    chatId: node.id,
    ownerUserId: clickedPoolOwner,
    ownerHostId: tabHostId,
    ownerReachability,
    ownerCannotOpen: input.hostCannotOpen,
    ownerRead: input.ownerRead,
    copyFacts,
  });
  const { line } = sandbox;
  const explainsLoad = line?.place === "footer" && !ownerReachable;
  const sandboxBody = useMemo<ChatTilePreContentFrame["sandbox"]>(() => {
    const wait = sandboxWaitLine(line);
    if (wait === null) return explainsLoad ? "footer" : null;
    return { line: wait, hostAnswers: ownerReachable };
  }, [line, explainsLoad, ownerReachable]);
  return {
    sandbox,
    sandboxState,
    startSandbox: start.start,
    explainsLoad,
    sandboxBody,
    readOnlyNotice:
      line !== null && closesToItsSandbox(line, ownerSessionReady)
        ? line.text
        : besideSandboxLine(line, poolReadOnlyNotice),
  };
}

/** The copy's own notice, which must not call a running sandbox offline. */
function besideSandboxLine(
  line: ChatSandboxLine | null,
  copyNotice: string | null,
): string | null {
  return copyNotice !== null && line?.state.kind === "unreachable"
    ? UNREACHABLE_SANDBOX_COPY_NOTICE
    : copyNotice;
}

/** Whether a tile leaves its sandbox alone while the chat has this line. */
function closesToItsSandbox(
  line: ChatSandboxLine,
  sessionReady: boolean,
): boolean {
  if (line.place === "slot") return true;
  return (
    line.state.kind === "moving" ||
    (line.state.kind === "connecting" && !sessionReady)
  );
}

/**
 * Whether the tile keeps its screen in a build with no pool, where the tab
 * turns to the published copy as soon as its host reads unreachable. A chat
 * with its stream open is served, and a sandbox coming awake reads
 * unreachable until Traycer is connected.
 */
function keepsScreen(tile: {
  readonly awayDraft: string | null;
  readonly keepOwner: boolean;
  readonly snapshotLoaded: boolean;
  readonly fatalClose: FatalErrorDetails | null;
  readonly connectionStatus: StreamConnectionStatus | null;
  readonly sandbox: ChatSandboxView;
}): boolean {
  return (
    tile.awayDraft !== null ||
    tile.keepOwner ||
    (tile.snapshotLoaded &&
      tile.fatalClose === null &&
      (tile.connectionStatus === "open" ||
        tile.sandbox.composer.kind === "waiting"))
  );
}

function useHostCopyOnScreen(
  hostId: string,
  handle: ChatSessionStoreHandle | null,
  snapshotLoaded: boolean,
): HostCopyOnScreen {
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const verdict = useOwnerStreamVerdict(handle, viewer, undefined);
  if (handle?.servingHostId !== hostId) return "none";
  if (verdict === "snapshot") return snapshotLoaded ? "current" : "none";
  if (verdict !== "unproven") return "refused";
  return snapshotLoaded ? "dropped" : "none";
}

/** The kind the open stream states for its chat, `chat` until it states one. */
function useStreamedChatTitleKind(
  handle: ChatSessionStoreHandle | null,
): ChatTitleKind {
  return useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        handle === null ? () => undefined : handle.store.subscribe(listener),
      [handle],
    ),
    () => {
      if (handle === null) return "chat";
      const { kind } = effectiveChatRole(handle.store.getState());
      return kind === "bot" || kind === "thread" || kind === "agent"
        ? kind
        : "chat";
    },
  );
}

/** The kind the notice names the chat by: as listed, else as its stream states. */
function useNoticeChatTitleKind(
  chat: {
    readonly handle: ChatSessionStoreHandle | null;
    readonly chatId: string;
    readonly ownerUserId: string | undefined;
    readonly ownerHostId: string;
  },
  listed: CloudChatSummaryV13 | null,
): ChatTitleKind {
  const listedKind = useListedChatTitleKind(
    { ...chat, ownerUserId: chat.ownerUserId ?? null },
    listed === null ? "chat" : statedChatTitleKind(listed),
  );
  const streamedKind = useStreamedChatTitleKind(chat.handle);
  return listedKind === "chat" ? streamedKind : listedKind;
}

/** Whether another person owns the chat: neither the viewer nor a team environment. */
function isTeammateChat(copyFacts: {
  readonly ownedByViewer: boolean;
  readonly environmentOwned: boolean;
}): boolean {
  return !copyFacts.ownedByViewer && !copyFacts.environmentOwned;
}

function usePoolChatReadOnlyNotice(input: {
  readonly handle: ChatSessionStoreHandle | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string | undefined;
  readonly ownerHostId: string;
  readonly ownerReachability: HostReachability;
  readonly ownerCannotOpen: boolean;
  readonly ownerRead: CopyOwnerRead;
  readonly copyFacts: {
    readonly ownedByViewer: boolean;
    readonly environmentOwned: boolean;
  };
}): string | null {
  const { epicId, ownerUserId, ownerHostId, ownerReachability, copyFacts } =
    input;
  const listed = useListedCloudChat({
    epicId,
    ownerUserId: ownerUserId ?? null,
    chatId: input.chatId,
  });
  const chatKind = useNoticeChatTitleKind(input, listed);
  const recordHead = useEpicChatRecordHead(
    epicId,
    ownerUserId ?? null,
    ownerHostId,
    input.chatId,
  );
  const appHostId = useServingPeerHostId();
  const ownerName = useCollaboratorDisplayName(
    ownerUserId === undefined ? "" : epicId,
    ownerUserId ?? null,
  );
  const ownerLabel = useChatTileHostLabel(ownerReachability, ownerHostId);
  const ownerRefusesStore = useHostRefusesEpicStore(
    ownerUserId === undefined ? null : ownerHostId,
    epicId,
  );
  const ownerReportsCurrent = useHostReportsCurrentTraycer(ownerHostId);
  const { returning, ownerRead } = useChatComputerReturn(
    input,
    ownerRefusesStore,
  );
  if (ownerUserId === undefined) return null;
  if (input.ownerCannotOpen)
    return hostCannotOpenReason({
      hostIsThisHost: appHostId === ownerHostId,
      hostLabel: ownerLabel ?? "The host",
      chatKind,
    });
  if (returning) return CHAT_COMPUTER_RETURN;
  // The message box offers a computer by itself, but a teammate's chat has none.
  if (appHostId === POOL_HOST_ID && !isTeammateChat(copyFacts)) return null;
  return publishedChatLockReason({
    ...copyFacts,
    ownerName,
    unlabelled: listed !== null && isUnlabelledCloudChat(listed),
    ownerReportsCurrent,
    ownerLabel: ownerLabel ?? "the host",
    ownerIsReachable: ownerReachability.status === "reachable",
    ownerRefusesStore,
    ownerIsThisHost: appHostId === ownerHostId,
    ownerRead,
    unreadableCount: 0,
    fidelityNotice: null,
    // Each source can be ahead: the record is pushed, the list is re-read.
    publishedAt: latestPublication(
      recordHead?.publishedAt,
      listed?.publishedAt,
    ),
    refresh: { kind: "idle" },
    chatKind,
  });
}

/** The later of two publication times, or `null` when neither is known. */
function latestPublication(
  left: number | null | undefined,
  right: number | null | undefined,
): number | null {
  if (left === null || left === undefined) return right ?? null;
  if (right === null || right === undefined) return left;
  return Math.max(left, right);
}

interface ChatDeadTileBannerContainerProps extends ChatOfferSource {
  /** `null` while the directory has not resolved one; the banner says "the host". */
  readonly hostLabel: string | null;
  readonly reason: ChatDeadTileBannerReason;
  readonly testId: string;
  /**
   * Whether the mounting surface renders a readable copy under this banner.
   * The published tile and the canvas substitution do; this live tile does
   * not (the body below it is a load state or a cached live session). See
   * `ChatDeadTileBannerProps.showsPublishedCopy`.
   */
  readonly showsPublishedCopy: boolean;
  readonly renderExtraActions?: (inBanner: boolean) => ReactNode;
}

interface ChatDeadTileFallbackBannerProps {
  readonly chat: ChatOfferSource;
  readonly sourceTitle: string;
  readonly hostLabel: string | null;
  readonly reason: ChatDeadTileBannerReason;
  readonly ownedByViewer: boolean;
  readonly ownerName: string | null;
  readonly cloneTargetLabel: string | null;
  readonly environmentOwned: boolean;
  readonly showsPublishedCopy: boolean;
  /** The viewer may move this chat; everyone else is offered Clone. */
  readonly moves: boolean;
  readonly offer: ChatCloneOnHostSwitch;
  readonly chatKind: ChatTitleKind;
  readonly extraActions: ReactNode;
  readonly testId: string;
}

function ChatDeadTileFallbackBanner(
  props: ChatDeadTileFallbackBannerProps,
): ReactNode {
  const openChangeHost = useOpenChangeHost();
  const { moves, offer } = props;
  const hostAnswered = hostAnsweredForReason(props.reason);
  const gone = useHostGone(props.chat.sourceHostId) && moves && !hostAnswered;
  const clones = !useIsAssistantTask(props.chat.epicId);
  const clone = (): void => {
    if (!offer.readUnavailableOnPool()) offer.clone();
  };
  const act = (): void => {
    if (moves) {
      openChangeHost({
        chat: props.chat,
        name: props.sourceTitle,
        pickedHostId: null,
      });
    } else clone();
  };
  return (
    <ChatDeadTileBanner
      hostLabel={props.hostLabel}
      reason={gone ? "host-gone" : props.reason}
      ownedByViewer={props.ownedByViewer}
      ownerName={props.ownerName}
      cloneTargetLabel={props.cloneTargetLabel}
      environmentOwned={props.environmentOwned}
      showsPublishedCopy={props.showsPublishedCopy}
      chatKind={props.chatKind}
      onAction={moves || clones ? act : null}
      actionUnavailable={!moves && offer.unavailableOnPool}
      actionPending={offer.cloning}
      onClone={moves && clones && hostAnswered ? clone : null}
      cloneUnavailable={offer.unavailableOnPool}
      extraActions={props.extraActions}
      className={gone ? "order-last border-b-0 border-t" : undefined}
      testId={props.testId}
    />
  );
}

/** The dead-tile banner and its recovery action. */
export function ChatDeadTileBannerContainer(
  props: ChatDeadTileBannerContainerProps,
): ReactNode {
  const {
    sourceOwnerUserId,
    sourceTitle,
    ownedByViewer,
    environmentOwned,
    chatKind,
    offer,
  } = useChatCloneOffer(props);
  // These reasons come from a reachable host's answer, so an awake sandbox
  // keeps the missing-history explanation and its Clone offer.
  const hostAnswered = hostAnsweredForReason(props.reason);
  const sandboxState = useChatSandboxState(
    props.epicId,
    props.sourceHostId,
    hostAnswered,
  );
  const sandbox = resolveChatSandbox(sandboxState, {
    reachable: hostAnswered,
    ownedByViewer,
    environmentOwned,
    startAsked: false,
  });
  const ownerName = useCollaboratorDisplayName(props.epicId, sourceOwnerUserId);
  const cloneTargetLabel = useChatCloneTargetLabel();
  const moving = useMovingHost(props.sourceHostId);
  if (moving && !hostAnswered) return props.renderExtraActions?.(false) ?? null;
  // A sandbox's footer under the chat says its state, while any recovery
  // action or probe still mounts standalone so it is never dropped.
  if (sandbox.line?.place === "footer") {
    return props.renderExtraActions?.(false) ?? null;
  }
  const stateLine = chatSandboxStateLine(
    sandbox.line,
    <SandboxLineActions chat={props} sandbox={sandboxState} />,
  );
  // A copy says the same line, with these same actions, in its own place;
  // keep any recovery action or probe mounted standalone.
  if (stateLine !== null && props.showsPublishedCopy) {
    return props.renderExtraActions?.(false) ?? null;
  }
  const extraActions = props.renderExtraActions?.(true);
  if (stateLine !== null) {
    return (
      <div
        role="status"
        data-testid={props.testId}
        className="order-last flex flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
      >
        <span className="min-w-0 flex-1">{stateLine.line}</span>
        {extraActions}
        {stateLine.actions}
      </div>
    );
  }
  return (
    <ChatDeadTileFallbackBanner
      chat={props}
      sourceTitle={sourceTitle}
      hostLabel={props.hostLabel}
      reason={props.reason}
      ownedByViewer={ownedByViewer}
      ownerName={ownerName}
      cloneTargetLabel={cloneTargetLabel}
      environmentOwned={environmentOwned}
      showsPublishedCopy={props.showsPublishedCopy}
      moves={canChangeHostFromBanner(props.reason, {
        ownedByViewer,
        environmentOwned,
      })}
      offer={offer}
      chatKind={chatKind}
      extraActions={extraActions}
      testId={props.testId}
    />
  );
}

/** Change host in the footer line, for whoever may move the chat. */
function ChatFooterChangeHost(props: {
  readonly chat: ChatOfferSource;
}): ReactNode {
  const { sourceTitle, sourceOwnerUserId } = useChatCloneOffer(props.chat);
  const moves = useMayMoveChat(props.chat, sourceOwnerUserId);
  const openChangeHost = useOpenChangeHost();
  if (!moves) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() =>
        openChangeHost({
          chat: props.chat,
          name: sourceTitle,
          pickedHostId: null,
        })
      }
    >
      Change host
    </Button>
  );
}

/**
 * What a sandbox's line in the message box's place offers for the chat: Change
 * host. A resting or ended one also has Details, and an ended one Clone for
 * someone who cannot move the chat, but in the assistant task, which holds one
 * bot.
 */
export function SandboxLineActions(props: {
  readonly chat: ChatOfferSource;
  readonly sandbox: ChatSandboxState;
}): ReactNode {
  const ended = props.sandbox.kind === "destroyed" ? props.sandbox.ended : null;
  const resting =
    props.sandbox.kind === "resting" ? props.sandbox.sandbox : null;
  const {
    offer,
    sourceTitle,
    sourceOwnerUserId,
    ownedByViewer,
    environmentOwned,
  } = useChatCloneOffer(props.chat);
  const mayMove = useMayMoveChat(props.chat, sourceOwnerUserId);
  const openChangeHost = useOpenChangeHost();
  // An ended one offers Clone to everyone else, so an owner not yet told
  // apart keeps the move there.
  const moves = ended === null ? mayMove : ownedByViewer || environmentOwned;
  const clones = !useIsAssistantTask(props.chat.epicId);
  return (
    <>
      {moves || (clones && ended !== null) ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={offer.cloning}
          onClick={
            moves
              ? () =>
                  openChangeHost({
                    chat: props.chat,
                    name: sourceTitle,
                    pickedHostId: null,
                  })
              : offer.clone
          }
        >
          {moves ? "Change host" : "Clone"}
        </Button>
      ) : null}
      {ended === null ? null : <TaskSandboxEndDetails ended={ended} />}
      {resting === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => requestSandboxPage(resting.id, null)}
        >
          Details
        </Button>
      )}
    </>
  );
}

function waitingForChatConnection(
  state: Pick<
    ChatSessionState,
    | "snapshotLoaded"
    | "fatalClose"
    | "connectionStatus"
    | "connectionEpoch"
    | "accessVerdict"
    | "accessVerdictEpoch"
  >,
): boolean {
  return (
    state.snapshotLoaded &&
    state.fatalClose === null &&
    state.connectionStatus !== "closed" &&
    effectiveChatAccessVerdict(state).kind === "allowed" &&
    (state.connectionStatus !== "open" ||
      connectionChatAccessVerdict(state).kind === "pending")
  );
}

function useWaitingSendRefusal(
  ownerHandle: ChatSessionStoreHandle | null,
  showingCopy: boolean,
  evictedSend: EvictedChatSend,
) {
  // The displayed reader may be the cloud copy throughout a refusal. Watch
  // the owner, including a decision made before its probe was bound again.
  const waitingForOwner = evictedSend.parked[0]?.session !== undefined;
  const { returnWaiting } = evictedSend;
  useLayoutEffect(() => {
    if (!waitingForOwner || !ownerHandle) return;
    const checkOwner = (
      live: ChatSessionState,
      previous: ChatSessionState | null,
    ) => {
      if (ownerHandle.userId !== useAuthStore.getState().profile?.userId)
        return;
      if (
        live.connectionStatus === "closed" &&
        (showingCopy || live.fatalClose?.code === "TEAM_MEMBER_REMOVED") &&
        // Starting the replacement spends the old snapshot before it clears
        // the close. Only a new close can refuse that replacement.
        ((previous?.connectionStatus === "closed" &&
          previous.fatalClose === live.fatalClose) ||
          computerReturnPossible(ownerHandle, live))
      )
        return;
      if (reconnectChatClosed(live)) returnWaiting(CHAT_CLOSED);
      else if (evictedSendAccessDisposition(live) === "refuse")
        returnWaiting(CHAT_ACCESS_LOST);
    };
    checkOwner(ownerHandle.store.getState(), null);
    return ownerHandle.store.subscribe(checkOwner);
  }, [ownerHandle, returnWaiting, showingCopy, waitingForOwner]);
}

function reconnectChatClosed(state: ChatSessionState): boolean {
  return (
    state.fatalClose !== null ||
    state.connectionStatus === "closed" ||
    (state.chat !== null && state.chat.archivedAt !== null)
  );
}

function waitingForTurnDecision(state: ChatSessionState): boolean {
  return (
    state.pendingApprovals.length > 0 ||
    state.pendingFileEditApprovals.length > 0 ||
    state.pendingInterviews.length > 0 ||
    state.activeTurn?.status === "stopping" ||
    (state.activeTurn !== null &&
      Object.values(state.pendingActions).some(
        (action) => action.action === "stop",
      ))
  );
}

function reconnectRelease(input: {
  readonly first: ParkedEvictedSend;
  readonly waitingForEarlier: boolean;
  readonly session: ChatSessionStoreHandle["store"];
  readonly permitted: boolean;
  readonly live: ChatSessionState;
}): string {
  const { first, live, session } = input;
  if (first.session !== session || reconnectChatClosed(live))
    return CHAT_CLOSED;
  if (!input.permitted || evictedSendAccessDisposition(live) === "refuse")
    return CHAT_ACCESS_LOST;
  if (waitingForTurnDecision(live)) return "wait";
  if (live.pendingResume) {
    live.pendingResume();
    return "wait";
  }
  return input.waitingForEarlier ? "wait" : "release";
}

function evictedSendAccessDisposition(
  state: ChatSessionState,
): "allow" | "wait" | "refuse" {
  const effectiveVerdict = effectiveChatAccessVerdict(state);
  const verdict =
    effectiveVerdict.kind === "refused"
      ? effectiveVerdict
      : connectionChatAccessVerdict(state);
  if (verdict.kind === "allowed")
    return state.snapshotLoaded && state.connectionStatus === "open"
      ? "allow"
      : "wait";
  return accessRefusesSend(verdict) ? "refuse" : "wait";
}

interface ChatTileAccessFlags {
  readonly isViewer: boolean;
}

function chatTileAccessFlags(verdict: ChatAccessVerdict): ChatTileAccessFlags {
  return {
    isViewer:
      verdict.kind === "inapplicable" ||
      (verdict.kind === "refused" &&
        (verdict.code === "not-owner" ||
          verdict.code === "task-denied" ||
          verdict.code === "not-live-owner" ||
          verdict.code === "read-only-pool")),
  };
}

/** Whether the chat's host or the cloud answered that this person has no such chat. */
function chatRefusedToReader(
  fatalClose: FatalErrorDetails | null,
  verdict: ChatAccessVerdict,
): boolean {
  return (
    fatalClose?.code === "CHAT_NOT_VISIBLE" ||
    (verdict.kind === "refused" &&
      (verdict.code === "task-denied" || verdict.code === "not-live-owner"))
  );
}

interface BackgroundClickTarget {
  readonly blockId: string;
  readonly card: ChatScrollCardKind;
}

// Both a plain agent and a workflow run render as a `subagent`-block card (a
// workflow is a dedicated rendering of that same block, never a distinct
// persisted type), so either kind opens via the same subagent open-store.
function backgroundItemCardKind(
  kind: BackgroundItem["kind"],
): ChatScrollCardKind {
  return kind === "subagent" || kind === "workflow" ? "subagent" : "tool";
}

/**
 * A nested agent - and anything it owns (commands/monitors, or a workflow's
 * fleet-attributed background work) - has no card of its own in the
 * transcript; it only renders inside its top-level ancestor's "Sub-agents"
 * section. Clicking its panel row must therefore scroll to and expand the
 * ANCESTOR card, walking up `parentTaskId` until a top-level item (null
 * parent) is reached. If the chain runs into an ancestor that already
 * settled (no longer in the live `allItems` list, so its blockId is
 * unknown) or a cycle, the walk stops at the deepest item it could still
 * resolve - an honest best-effort target rather than a wrong guess.
 */
function resolveBackgroundClickTarget(
  item: BackgroundItem,
  allItems: ReadonlyArray<BackgroundItem>,
): BackgroundClickTarget {
  const itemsByTaskId = new Map(
    allItems.map((entry) => [entry.taskId, entry] as const),
  );
  const visited = new Set<string>([item.taskId]);
  let current = item;
  while (current.parentTaskId !== null && !visited.has(current.parentTaskId)) {
    const parent = itemsByTaskId.get(current.parentTaskId);
    if (parent === undefined) break;
    visited.add(parent.taskId);
    current = parent;
  }
  return {
    blockId: current.blockId,
    card: backgroundItemCardKind(current.kind),
  };
}

/** A scroll request's glide (`ChatMessageScrollRequest`): none, or a reply
 *  quote's. */
type QuoteGlide = Pick<
  Extract<ChatMessageScrollRequest, { readonly kind: "message" }>,
  "glide" | "jump"
>;
const NO_GLIDE: QuoteGlide = {};

/**
 * The parked jump this view takes. A reply quote's jump belongs to the view of
 * the chat it was pressed in: the other view never takes it, and `retire`
 * drops it there, so a switch while its row was being fetched does not carry
 * it across.
 */
function useQuoteJumpForView(
  parked: ChatTranscriptJumpRequest | undefined,
  view: BotChatView,
  retire: (requestId: number) => void,
): ChatTranscriptJumpRequest | undefined {
  const foreignId =
    parked?.glide !== undefined && parked.glide !== view
      ? parked.requestId
      : null;
  useEffect(() => {
    if (foreignId !== null) retire(foreignId);
  }, [foreignId, retire]);
  return foreignId === null ? parked : undefined;
}

/** The glide a parked jump lands with: a reply quote's, unless it was held
 *  for its row to be fetched (`held`), which lands in one frame as before. */
function quoteGlideOf(
  request: ChatTranscriptJumpRequest,
  held: boolean,
): QuoteGlide {
  return request.glide === undefined || held
    ? NO_GLIDE
    : { glide: request.glide };
}

/**
 * Which open-store a cross-tile block jump should expand. A block that names a
 * live background item follows that item's card kind; anything else (a settled
 * tool card - the usual shape for a file-write anchor) opens as a tool card.
 */
function transcriptJumpCardKind(
  blockId: string,
  backgroundItems: ReadonlyArray<BackgroundItem>,
): ChatScrollCardKind {
  const item = backgroundItems.find((entry) => entry.blockId === blockId);
  if (item === undefined) return "tool";
  return backgroundItemCardKind(item.kind);
}

function useComposerNavigationHighlight(): {
  readonly blockId: string | null;
  readonly generation: number;
  readonly highlightComposerBlock: (blockId: string) => void;
  readonly clearComposerHighlight: () => void;
} {
  const [composerHighlight, setComposerHighlight] = useState<{
    readonly id: string;
    readonly generation: number;
  } | null>(null);
  // The ring's time runs only while the card can paint: a jump can land while
  // this tile is kept mounted under `display:none` and shown a moment later,
  // and the CSS animation only starts then too.
  const shown = useTileBodyVisibleWhile(composerHighlight !== null);
  useEffect(() => {
    if (composerHighlight === null || !shown) return;
    const timer = window.setTimeout(() => {
      setComposerHighlight(null);
    }, PENDING_CARD_HIGHLIGHT_DURATION_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [composerHighlight, shown]);
  const clearComposerHighlight = useCallback((): void => {
    setComposerHighlight(null);
  }, []);
  const highlightComposerBlock = useCallback((blockId: string): void => {
    setComposerHighlight((current) => ({
      id: blockId,
      generation: (current?.generation ?? 0) + 1,
    }));
  }, []);
  return {
    blockId: composerHighlight?.id ?? null,
    generation: composerHighlight?.generation ?? 0,
    highlightComposerBlock,
    clearComposerHighlight,
  };
}

/**
 * Provides the chat's OpenCode line above everything the tile renders, its
 * view model included, so every model and command catalog the tile reads (the
 * composer's and the transcript labels') is the line the chat runs. Beside it,
 * why the host holds the chat on that line, for the composer's line.
 */
export function ChatTileSessionView(props: ChatTileSessionViewProps) {
  const tileChatKind = useChatTitleKind(props.node.id);
  const fromTask = isFromTaskHost(
    useMaybeOpenEpicHandle()?.hostId ?? null,
    props.handle.servingHostId,
  );
  const opencodeLine = useStore(props.handle.store, (s) => {
    const chat =
      s.chat ?? (fromTask ? s.openingTranscript?.chat : null) ?? null;
    return chat === null ? null : chatOpencodeLine(chat);
  });
  const opencodeLineHeld = useStore(
    props.handle.store,
    (s) => s.opencodeLineHeld ?? null,
  );
  const retirementHeld = useStore(
    props.handle.store,
    (s) => s.retirementHold?.kind === "previous_run",
  );
  const statedChat = props.cloudChat ?? props.statedChat;
  const cloudHistoryContext =
    useMemo((): PublishedCloudChatHistoryInfo | null => {
      if (
        statedChat === undefined &&
        !props.drawnBeforeStated &&
        props.onRetryPublishedRead === undefined
      ) {
        return null;
      }
      return {
        chatId: props.node.id,
        chatKind: statedChat?.chatKind,
        threadOf: statedChat?.threadOf,
        oldHistory: statedChat?.oldHistory,
        drawnBefore: props.drawnBeforeStated,
        restartRead: props.onRetryPublishedRead,
      };
    }, [
      statedChat,
      props.drawnBeforeStated,
      props.node.id,
      props.onRetryPublishedRead,
    ]);
  return (
    <ChatSessionHandleContext value={props.handle}>
      <PublishedCloudChatHistoryContext value={cloudHistoryContext}>
        <ChatOpencodeLineContext.Provider value={opencodeLine}>
          <ChatOpencodeLineHeldContext.Provider value={opencodeLineHeld}>
            <ChatRetirementHoldContext value={retirementHeld}>
              <ChatTitleKindContext value={tileChatKind}>
                <ChatTileTranscriptView {...props} />
              </ChatTitleKindContext>
            </ChatRetirementHoldContext>
          </ChatOpencodeLineHeldContext.Provider>
        </ChatOpencodeLineContext.Provider>
      </PublishedCloudChatHistoryContext>
    </ChatSessionHandleContext>
  );
}

interface ChatTileLocateArgs {
  readonly handle: ChatSessionStoreHandle;
  readonly tileInstanceId: string;
  readonly ownerClient: ChatLocateRowArgs["client"];
  readonly target: ChatLocateRowArgs["target"];
  readonly epoch: number;
  readonly focused: ChatLocateRowArgs["focused"];
}

function useChatTileLocate(args: ChatTileLocateArgs): {
  readonly answer: ChatLocateRowAnswer;
  readonly poolStream: ChatLocateRowArgs["poolStream"];
} {
  const { handle, tileInstanceId, ownerClient, target, epoch, focused } = args;
  const fromPool = handle.servingHostId === POOL_HOST_ID;
  const subscriptionId = useStore(handle.store, readOpenPoolSubscription);
  const readCurrent = useCallback(
    () => readOpenPoolSubscription(handle.store.getState()),
    [handle],
  );
  const poolStream = useMemo(
    () =>
      fromPool ? { tileInstanceId, subscriptionId, readCurrent } : undefined,
    [fromPool, tileInstanceId, subscriptionId, readCurrent],
  );
  const answer = useChatLocateRowAnswer({
    client: ownerClient,
    epicId: handle.epicId,
    chatId: handle.chatId,
    target,
    epoch,
    focused,
    ...(poolStream === undefined ? {} : { poolStream }),
    ...(handle.servingHostId === undefined
      ? {}
      : { servingHostId: handle.servingHostId }),
  });
  return { answer, poolStream };
}

function readOpenPoolSubscription(state: ChatSessionState): string | null {
  return state.connectionStatus === "open"
    ? state.poolSnapshotSubscriptionId
    : null;
}

function useCanAskHost(
  handle: ChatSessionStoreHandle,
  computerOutOfReach: boolean,
): boolean {
  const servedFromPool = handle.servingHostId === POOL_HOST_ID;
  return useStore(handle.store, (s) =>
    canAskForRow({
      connectionStatus: s.connectionStatus,
      servedFromPool,
      poolSubscriptionId: s.poolSnapshotSubscriptionId,
      computerOutOfReach,
    }),
  );
}

/**
 * Whether a jump stops waiting for the host. The clock is the tile's own: a
 * request to a peer that went silent settles only after its dials run out,
 * which can outlast the jump.
 */
function useLocateGivenUp(args: {
  readonly canAsk: boolean;
  readonly jump: ChatTranscriptJumpRequest | undefined;
  /** What the host is asked for, or `null` while it is asked for nothing. */
  readonly target: TranscriptRowLocator | null;
  readonly status: ChatLocateRowAnswer["status"];
}): boolean {
  const { canAsk, jump, status, target } = args;
  const wait =
    jump === undefined || target === null
      ? null
      : `${String(jump.requestId)}:${status}`;
  const [spentWait, setSpentWait] = useState<string | null>(null);
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => {
      setSpentWait(wait);
    }, HELD_ROW_WAIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [wait]);
  return !canAsk || (wait !== null && spentWait === wait);
}

const LOCATE_WAITING: ChatLocateRowAnswer = { status: "waiting" };

function checkedLocateAnswer(
  answer: ChatLocateRowAnswer,
  poolStream: ChatLocateRowArgs["poolStream"],
): ChatLocateRowAnswer {
  return currentChatStream(poolStream) ? answer : LOCATE_WAITING;
}

interface IssuedScrollRequest {
  readonly request: ChatMessageScrollRequest;
  readonly session: StoreApi<ChatSessionState>;
}

/** Expands the card `blockId` is drawn as; an inline plan has nothing to open. */
function openBlockCard(
  tileInstanceId: string,
  blockId: string,
  card: ChatScrollCardKind,
): void {
  if (card === "subagent") {
    useSubagentOpenStore.getState().setOpen(tileInstanceId, blockId, true);
  } else if (card === "tool") {
    useToolOpenStore.getState().setOpen(tileInstanceId, blockId, true);
  }
}

/** `null` on a copy whose one window serves both views. */
function useHoldRowInDetailed(
  handle: ChatSessionStoreHandle,
): HoldDetailedRow | null {
  const { transcripts } = handle;
  return useMemo(
    () =>
      transcripts === undefined
        ? null
        : (rowId) => holdDetailedRow(transcripts, rowId),
    [transcripts],
  );
}

/**
 * The scroll request the list on screen gets. One made in the other view waits
 * until its row is loaded here: each view may have a window of its own, and a
 * list opens the cards around a row only when it holds the row. A list the
 * person has left gets none, so the request lands in the view they chose.
 */
function useScrollRequestForView(args: {
  readonly issued: IssuedScrollRequest | null;
  /** The person chose the other view, which is drawn once it is loaded. */
  readonly leaving: boolean;
  readonly session: StoreApi<ChatSessionState>;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly transcriptWindow: TranscriptWindow | null;
}): ChatMessageScrollRequest | null {
  const { issued, leaving, messages, session } = args;
  const { transcriptWindow } = args;
  const toLoad = useMemo(
    () =>
      issued === null || issued.session === session
        ? null
        : scrollRequestRowToLoad(issued.request, messages, transcriptWindow),
    [issued, messages, session, transcriptWindow],
  );
  const ordinal = toLoad?.ordinal ?? null;
  const jump = issued?.request.jump;
  useEffect(() => {
    if (ordinal === null || leaving) return;
    const hold = session.getState().holdJumpTranscriptOrdinal;
    if (jump !== undefined) jump.hold(hold, ordinal);
    else return hold(ordinal);
  }, [ordinal, jump, leaving, session]);
  return leaving || toLoad !== null || jump?.signal.aborted
    ? null
    : (issued?.request ?? null);
}

function chatTileOwnerUserId(props: ChatTileSessionViewProps): string | null {
  return (
    props.ownerUserId ??
    props.titleOwner?.ownerUserId ??
    props.cloudChat?.identity.ownerUserId ??
    null
  );
}

/** The chat this view shows, for a move or a clone from `sourceHostId`. */
function sessionOfferSource(
  props: ChatTileSessionViewProps,
  sourceHostId: string,
  sessionOwnerUserId: string | null,
): ChatOfferSource {
  return {
    epicId: props.currentEpicId,
    tabId: props.viewTabId,
    chatId: props.node.id,
    sourceHostId,
    sourceOwnerUserId:
      chatTileOwnerUserId(props) ?? sessionOwnerUserId ?? undefined,
    publishedSourceListing: props.cloudChat ?? null,
  };
}

/** Reads what a view of the chat opens on, as its list does when it mounts. */
function useReadViewOpening(
  props: Pick<ChatTileSessionViewProps, "currentEpicId" | "node">,
  courierSkin: boolean,
): () => ViewOpening {
  const { currentEpicId } = props;
  const { id: chatId, instanceId } = props.node;
  const hostId = useTabHostId();
  const { oldHistory } = useDrawnOldHistory(chatId, courierSkin);
  return useCallback(() => {
    const view = chatViewPersistenceIdentity(
      { tileInstanceId: instanceId, epicId: currentEpicId, chatId, hostId },
      courierSkin,
    );
    return {
      identity: view,
      savedPlace: pendingHydrationRestore(view) ?? peekSavedChatTabState(view),
      oldHistory,
    };
  }, [chatId, courierSkin, currentEpicId, hostId, instanceId, oldHistory]);
}

/** Reads what the view that is not on screen would open on if it were picked. */
function useReadPickedOpening(
  props: Pick<ChatTileSessionViewProps, "currentEpicId" | "node">,
  courierSkin: boolean,
  onScreen: RefObject<ChatTranscriptLayoutHandle | null>,
): () => ViewOpening {
  const readOpening = useReadViewOpening(props, courierSkin);
  return () => {
    const opening = readOpening();
    const place = onScreen.current?.placeForOtherView() ?? opening.savedPlace;
    return { ...opening, savedPlace: place };
  };
}

/**
 * What the view of the chat to be drawn opens on: the row of a jump that is
 * under way, or else the reader's place in that view. Rows at a place the jump
 * leaves would only keep the view away.
 */
function useViewOpening(
  props: Pick<ChatTileSessionViewProps, "currentEpicId" | "node">,
  courierSkin: boolean,
  issued: ChatMessageScrollRequest | null,
): ViewOpening {
  const readOpening = useReadViewOpening(props, courierSkin);
  const opening = useMemo(() => readOpening(), [readOpening]);
  const jump = jumpToOpenAt(issued);
  return useMemo(() => {
    if (jump === null) return opening;
    const landing = jumpLandingPlace(jump.messageId, jump.messageId);
    return {
      ...opening,
      // A view with no such row opens at the reader's place, as its list does.
      savedPlace: { ...landing, standIns: rowsOfPlace(opening.savedPlace) },
    };
  }, [jump, opening]);
}

/** The row a place opens at, and those that stand in for it. */
function rowsOfPlace(place: SavedChatTabScrollState | null): readonly string[] {
  if (place?.mode !== "free-scrolling") return [];
  const row = place.anchorRowKey ?? place.anchorMessageId;
  return row === null ? [] : [row, ...(place.standIns ?? [])];
}

/**
 * `text` while the tile is `seen` with it. A hidden tile draws its text until
 * its transcript has caught up (`held`), and lets go of it then. One it has
 * never been seen with is not drawn yet.
 */
function textStillDrawn(
  text: ChatOpeningTranscript | null,
  seen: ChatOpeningTranscript | null,
  held: ChatOpeningTranscript | null,
): ChatOpeningTranscript | null {
  return text?.frame === held?.frame && text?.frame === seen?.frame
    ? text
    : null;
}

function useClearAbortedScrollRequest(
  issued: IssuedScrollRequest | null,
  setIssued: Dispatch<SetStateAction<IssuedScrollRequest | null>>,
): void {
  const signal = issued?.request.jump?.signal;
  useLayoutEffect(() => {
    if (signal === undefined) return;
    const clear = () =>
      setIssued((current) => (current === issued ? null : current));
    if (signal.aborted) {
      clear();
      return;
    }
    signal.addEventListener("abort", clear, { once: true });
    return () => signal.removeEventListener("abort", clear);
  }, [issued, setIssued, signal]);
}

/**
 * The turn of the session in `view`. Rows that stand in for a session still
 * loading come from the one before it, whose turn may be long over: the turn is
 * then that of `handle`, the session that loads.
 */
function useDrawnTurn(
  view: StoreApi<ChatSessionState>,
  rows: {
    readonly handle: ChatSessionStoreHandle;
    readonly standsIn: boolean;
  },
): DrawnTurnFields {
  return useStore(
    rows.standsIn ? rows.handle.store : view,
    useShallow(selectDrawnTurnFields),
  );
}

/**
 * Hands the tile's body its transcript. Hiding and revealing switch the store
 * it is read from during render, but not the fields, unless the chat missed
 * something: only then is the body drawn, in the render that shows it.
 */
function ChatTileTranscriptView(props: ChatTileSessionViewProps) {
  const visible = useTileBodyVisible();
  const courierSkin = useCourierChatSkin(props.node.id);
  const [drawnText, setDrawnText] = useState<ChatOpeningTranscript | null>(
    null,
  );
  const [issuedScrollRequest, setIssuedScrollRequest] =
    useState<IssuedScrollRequest | null>(null);
  useClearAbortedScrollRequest(issuedScrollRequest, setIssuedScrollRequest);
  const opening = useViewOpening(
    props,
    courierSkin,
    issuedScrollRequest === null ? null : issuedScrollRequest.request,
  );
  const knownIndex = useChatTranscriptIndex(props.handle);
  const wantedIndex = props.statedChatAwaited === true ? null : knownIndex;
  const carriedMove = props.carriedMoveTranscript;
  const occurrence = use(SubstitutedChatOccurrenceContext);
  const jumpInstanceId = occurrence?.instanceId ?? props.node.instanceId;
  const openingText = useOpeningText({
    tabId: props.viewTabId,
    handle: props.handle,
    tileInstanceId: props.node.instanceId,
    jumpInstanceId,
    wanted: wantedIndex,
    opening,
    carried: carriedMove !== undefined,
    drawn: drawnText,
    visible,
  });
  // A hidden tile holds its text for longer than its host lets anyone know
  // which view the chat shows. The text is in that view.
  const textIndex =
    openingText === null
      ? null
      : transcriptIndexOf(openingText.transcriptWindow);
  const tabHostId = useTabHostId();
  const tileRef = useRef<HTMLDivElement | null>(null);
  useShowChatsAhead(props.handle, visible ? openingText : null, tileRef);
  const openingFrame = carriedMove ?? openingText;
  const {
    index,
    session: transcriptSession,
    sendSession,
    loaded: opensLoaded,
  } = useTranscriptOnScreen(
    props.handle,
    wantedIndex ?? textIndex,
    openingFrame === null ? null : openingFrame.transcriptWindow,
    {
      opening,
      newestFirst: useIsMobileViewport(),
      waitForFirstPage: props.isLiveSession && props.liveMoveInPlace !== true,
    },
  );
  const { store, reveal } = useSurfaceViewStore(
    transcriptSession,
    visible,
    DRAWN_VIEW_POLICY,
  );
  const sessionTranscript = useStore(store, useShallow(selectTranscriptFields));
  const drawnTurn = useDrawnTurn(store, {
    handle: props.handle,
    standsIn: transcriptSession !== sendSession,
  });
  const stillDrawn = textStillDrawn(
    openingText,
    visible ? openingText : drawnText,
    sessionTranscript.openingTranscript,
  );
  if (stillDrawn !== drawnText) setDrawnText(stillDrawn);
  const shownOnce = useShownOnce(visible);
  const transcriptLayoutHandleRef = useRef<ChatTranscriptLayoutHandle | null>(
    null,
  );
  useChatTileRevealPaintHold({
    instanceId: props.node.instanceId,
    epicId: props.currentEpicId,
    chatId: props.node.id,
    visible,
    reveal,
    layoutHandleRef: transcriptLayoutHandleRef,
  });
  return (
    <ChatOwnerContext value={chatTileOwnerUserId(props)}>
      <ChatHostContext value={props.ownerHostId ?? tabHostId}>
        <TranscriptOnScreenContext
          value={
            props.handle.transcripts === undefined ? null : transcriptSession
          }
        >
          <ChatTileSessionViewBody
            {...props}
            courierSkin={index === "focused"}
            transcriptSession={transcriptSession}
            sendSession={sendSession}
            sessionTranscript={sessionTranscript}
            drawnTurn={drawnTurn}
            opening={courierSkin === (index === "focused") ? opening : null}
            openingText={openingText}
            opensLoaded={opensLoaded}
            jumpInstanceId={jumpInstanceId}
            issuedScrollRequest={issuedScrollRequest}
            setIssuedScrollRequest={setIssuedScrollRequest}
            transcriptLayoutHandleRef={transcriptLayoutHandleRef}
            tileRef={tileRef}
            shownOnce={shownOnce}
          />
        </TranscriptOnScreenContext>
      </ChatHostContext>
    </ChatOwnerContext>
  );
}

interface ChatTileSessionViewBodyProps extends ChatTileSessionViewProps {
  /** A view switch can still be drawing the previous index. Do not give
   * its rows to the requested view. */
  readonly opening: ViewOpening | null;
  /** Whether the transcript on screen is drawn as a conversation. */
  readonly courierSkin: boolean;
  /**
   * The chat's session with the transcript window of the view on screen, live
   * even while the tile is hidden. An ordinal, the epoch it was read under and
   * the function it is handed to all come from this one store.
   */
  readonly transcriptSession: StoreApi<ChatSessionState>;
  /** Where a message sent now waits for its row: {@link useTranscriptOnScreen}. */
  readonly sendSession: StoreApi<ChatSessionState>;
  /** What the tile draws: that session's, or its snapshot's while hidden. */
  readonly sessionTranscript: TranscriptFields;
  /** What the tile draws of the chat's turn, held still while hidden too. */
  readonly drawnTurn: DrawnTurnFields;
  /** The chat as the tile draws it until the session has its first snapshot. */
  readonly openingText: ChatOpeningTranscript | null;
  /** Whether that view has the rows it opens on. */
  readonly opensLoaded: boolean;
  /** The jump the transcript's list has not reported landed or dropped yet. */
  readonly jumpInstanceId: string;
  readonly issuedScrollRequest: IssuedScrollRequest | null;
  readonly setIssuedScrollRequest: Dispatch<
    SetStateAction<IssuedScrollRequest | null>
  >;
  readonly transcriptLayoutHandleRef: RefObject<ChatTranscriptLayoutHandle | null>;
  /** The tile's own element, which a wait over it hides. */
  readonly tileRef: RefObject<HTMLDivElement | null>;
  /** On screen now or before: the lists it draws from are followed. */
  readonly shownOnce: boolean;
}

/**
 * Whether `handle`'s transcript is on screen now, or was before. One that went
 * back to loading opens anew.
 */
function useDrawnOnce(
  handle: ChatSessionStoreHandle,
  drawn: boolean,
  loading: boolean,
): boolean {
  const [drawnFor, setDrawnFor] = useState<ChatSessionStoreHandle | null>(null);
  if (drawn && drawnFor !== handle) setDrawnFor(handle);
  if (!drawn && loading && drawnFor !== null) setDrawnFor(null);
  return drawn || (!loading && drawnFor === handle);
}

/**
 * The sandbox's line stands under the chat. Of a sandbox on its way, a body
 * that still loads the chat says it instead, and someone with no box of their
 * own reads it in the box's place.
 */
function useSandboxLinePlace(
  line: ChatSandboxLine | null,
  chat: { readonly isViewer: boolean; readonly bodyLoads: boolean },
): {
  readonly boxStateLine: ChatStateLine | null;
  readonly footerLine: ChatSandboxLine | null;
} {
  const { isViewer, bodyLoads } = chat;
  const tileStateLine = use(ChatStateLineContext);
  return useMemo(() => {
    const boxSays = isViewer ? sandboxWaitLine(line) : null;
    return {
      boxStateLine: boxSays ?? tileStateLine,
      footerLine: sandboxFooterLine(line, isViewer || bodyLoads),
    };
  }, [isViewer, bodyLoads, line, tileStateLine]);
}

/** What picking a host in the message box's own computer control does. */
function useMoveToPickedHost(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly ownerUserId: string | null;
  readonly name: string;
}): (hostId: string) => void {
  const { epicId, tabId, chatId, sourceHostId, ownerUserId, name } = input;
  const openChangeHost = useOpenChangeHost();
  return useCallback(
    (hostId) =>
      openChangeHost({
        chat: {
          epicId,
          tabId,
          chatId,
          sourceHostId,
          sourceOwnerUserId: ownerUserId ?? undefined,
        },
        name,
        pickedHostId: hostId,
      }),
    [chatId, epicId, name, openChangeHost, ownerUserId, sourceHostId, tabId],
  );
}

/**
 * What keeps the view of a bot's chat that is not on screen ready for the
 * switch. `ChatTileOnScreen` runs the load itself.
 */
function useOtherViewInBackground(input: {
  readonly exchangePeers: CourierExchangePeers;
  readonly handle: ChatSessionStoreHandle;
  readonly transcriptSession: StoreApi<ChatSessionState>;
  readonly courierSkin: boolean;
  readonly loaded: boolean;
  /** What that view opens on. */
  readonly readOpening: () => ViewOpening;
}): BackgroundTranscript {
  const { chatId, setExchangePeers, transcripts } = input.handle;
  const switchOffered = useCourierViewSwitchOffered(chatId);
  const { exchangePeers } = input;
  // Before paint, so that a view never plans its loads around rows it hides.
  useLayoutEffect(() => {
    setExchangePeers?.(exchangePeers);
  }, [exchangePeers, setExchangePeers]);
  return useBackgroundTranscript({
    store: input.transcriptSession,
    transcripts: switchOffered ? transcripts : undefined,
    exchangePeers,
    readOpening: input.readOpening,
    onScreen: input.courierSkin ? "focused" : "detailed",
    loaded: input.loaded,
  });
}

/** Whether the tile shows a message box whose next edit starts its sandbox. */
function typingStartsSandbox(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sandbox: ChatBoxSandbox | undefined;
  readonly runtime: ChatLowerRuntimeState;
  readonly subagentView: SubagentDockView | null;
  readonly access: {
    readonly isViewer: boolean;
    readonly messageInput: boolean;
  };
}): boolean {
  return (
    input.sandbox?.kind === "resting" &&
    !sleepWasAsked(input, input.sandbox.sandbox) &&
    showChatComposer(input.runtime) &&
    input.subagentView === null &&
    !input.access.isViewer &&
    input.access.messageInput
  );
}

function useShowUnreadReplies(courierChat: boolean): boolean {
  const kind = use(ChatTitleKindContext);
  return courierChat || kind === "agent";
}

// Drawn neither when its task leaves nor when it returns: what must follow the
// screen is in `ChatTileOnScreen` and in the small components that ask for it.
/** Only the record currently supplying the transcript can state its identity. */
function useDrawnChatJumpIdentity(
  view: {
    readonly drawnSession: DrawnSession;
    readonly currentEpicId: string;
    readonly node: { readonly id: string };
  },
  listed: CloudChatSummaryV13 | undefined,
  copyOwnerHostId: string | undefined,
) {
  const drawnChat = useStore(view.drawnSession, (state) => state.chat);
  const chatId = drawnChat?.id ?? listed?.identity.chatId ?? view.node.id;
  const owner =
    listed === undefined
      ? {
          ownerHostId: copyOwnerHostId ?? drawnChat?.hostId ?? null,
          ownerUserId: drawnChat?.userId ?? null,
        }
      : {
          ownerHostId: listed.ownerHostId,
          ownerUserId: listed.identity.ownerUserId,
        };
  const address = { taskId: view.currentEpicId, chatId, ...owner };
  const recordPublicId = useMaybeEpicStore(
    (state) => publicIdOfHeldChat(address, state.chatRecordRefs),
    null,
  );
  return {
    chatId,
    publicId:
      (listed === undefined ? null : statedCloudChatPublicId(listed)) ??
      recordPublicId ??
      (copyOwnerHostId === undefined && listed === undefined
        ? null
        : publicIdOfListedChat(address)),
  };
}

function usePendingChatJump(args: {
  readonly tileInstanceId: string;
  readonly chatId: string;
  readonly publicId: string | null;
  readonly loaded: boolean;
  readonly issued: IssuedScrollRequest | null;
  readonly quoteView: BotChatView;
}) {
  const { tileInstanceId, chatId, publicId, loaded, issued, quoteView } = args;
  const parked = useChatTranscriptJumpStore(
    (state) => state.requestsByTileId[tileInstanceId],
  );
  const finishJump = useCallback(
    (requestId: number) => {
      useChatTranscriptJumpStore
        .getState()
        .finishJump(tileInstanceId, requestId);
    },
    [tileInstanceId],
  );
  const wrongChat =
    loaded && parked !== undefined && !sameChat(parked, { chatId, publicId });
  useLayoutEffect(() => {
    if (wrongChat) finishJump(parked.requestId);
  }, [wrongChat, parked, finishJump]);
  const transcriptJump = useQuoteJumpForView(
    !loaded || wrongChat || issued?.request.jump === parked
      ? undefined
      : parked,
    quoteView,
    finishJump,
  );
  return { finishJump, transcriptJump };
}

const ChatTileSessionViewBody = memo(function ChatTileSessionViewBody(
  props: ChatTileSessionViewBodyProps,
) {
  const {
    blockId: composerHighlightBlockId,
    generation: composerHighlightGeneration,
    highlightComposerBlock,
    clearComposerHighlight,
  } = useComposerNavigationHighlight();
  const view = useChatTileSessionViewModel(
    props,
    composerHighlightBlockId,
    composerHighlightGeneration,
  );
  const { courierSkin } = props;
  const quoteView = botChatView(courierSkin);
  // The line above the message box says what the bot is doing in both views.
  const { courierChat } = view;
  const showUnreadReplies = useShowUnreadReplies(courierChat);
  const { oldHistory, historyState } = useDrawnOldHistory(
    view.node.id,
    courierSkin,
  );
  const hasMessages = courierHasMessages(view.messages, view.transcriptWindow);
  // The tile's own owner: the live tile's tab names it, a published copy's
  // tile does, and its cloud row when it has one.
  const ownerUserId = chatTileOwnerUserId(props);
  const tileChatOwner = useMemo(
    () => ({ hostId: props.ownerHostId ?? null, userId: ownerUserId }),
    [ownerUserId, props.ownerHostId],
  );
  // Viewport → hydration bridge: `ChatMessages` computes which ordinals the
  // reader is looking at; the session store turns that into range requests.
  // Keyed on the session so a reconnected store keeps receiving reports.
  const viewHandle = view.handle;
  // The header's thread path is drawn only for the owner the session names.
  const sessionOwnerUserId = useStore(view.drawnSession, sessionSnapshotOwner);
  const chatOwner = useChatOwnerCopyFacts(
    ownerUserId ?? sessionOwnerUserId,
    tileChatOwner.hostId,
    view.node.id,
  );
  const readSessionOwnerUserId = useCallback(
    () => sessionSnapshotOwner(viewHandle.store.getState()),
    [viewHandle],
  );
  const { transcriptSession } = props;
  const exchangePeers = useChatExchangePeers(viewHandle.chatId);
  const otherView = useOtherViewInBackground({
    exchangePeers,
    handle: viewHandle,
    transcriptSession,
    courierSkin,
    loaded: view.ownRowsLoaded,
    readOpening: useReadPickedOpening(
      props,
      !courierSkin,
      props.transcriptLayoutHandleRef,
    ),
  });
  const onVisibleOrdinalRangeChange = useCallback(
    (range: OrdinalRange | null): void => {
      transcriptSession.getState().reportVisibleTranscriptRange(range);
    },
    [transcriptSession],
  );
  const holdTranscriptOrdinal = useCallback(
    (ordinal: number) =>
      transcriptSession.getState().holdTranscriptOrdinal(ordinal),
    [transcriptSession],
  );
  // Find → hydration bridge: the row chat find reads to confirm an index hit.
  // Required hydration beside the viewport's, never a move of it.
  const onFindReadOrdinalChange = useCallback(
    (ordinal: number | null): void => {
      transcriptSession.getState().requestFindReadOrdinal(ordinal);
    },
    [transcriptSession],
  );
  // The transcript's hidden-row rule reads its OWN session's answer, from
  // whichever handle this view renders - a published or replica handle is
  // never registered, so this is the only route that reaches it.
  const { queuePauseReasonSupport, currentSnapshot } = useStore(
    viewHandle.store,
    useShallow((s) => ({
      queuePauseReasonSupport: s.queuePauseReasonProtocolSupported,
      currentSnapshot:
        s.snapshotLoaded &&
        s.connectionStatus === "open" &&
        s.transcriptBaselineEpoch === s.connectionEpoch,
    })),
  );
  const judgingApprovalIds = useJudgingApprovalIds(viewHandle.store);
  const courierWorking = view.hasTurnActivity;
  // A string, so the working line re-renders when the step changes and not
  // on every token the rows take.
  const courierDoing = useMemo(
    () =>
      courierChat
        ? courierBotDoing(view.messages, view.activeTurnId, (chatId) =>
            chatTitleKindForTask(view.currentEpicId, chatId),
          )
        : "working",
    [courierChat, view.messages, view.activeTurnId, view.currentEpicId],
  );
  const hostId = useTabHostId();
  // The tile reads its thread's start once, on this one identity, for the
  // opening line and the header: a published copy (not live) claims nothing.
  const threadStartTile = useMemo(
    () => ({
      live: props.isLiveSession,
      owner: tileChatOwner,
      sessionHostId: hostId,
    }),
    [hostId, props.isLiveSession, tileChatOwner],
  );
  // The BUILD, not just the id: a host can be upgraded in place under the same
  // `hostId`, and a verdict keyed by it retires on the upgrade.
  const hostVersion = useHostDirectoryEntry(hostId)?.version ?? null;
  // What this live open learned about its host, for the sidebar's and the
  // canvas's NEXT open decision: a `HOST_OLDER_THAN_DATA` close means every
  // chat in this epic is unreadable on this host build, so their rows route
  // to the published copy until the host is updated (the build key above is
  // what retires that verdict) or a snapshot lands here again.
  useRecordHostOlderThanDataRefusal({
    hostId,
    epicId: view.currentEpicId,
    hostVersion,
    fatalClose: view.fatalClose,
    snapshotLoaded: currentSnapshot,
    isLiveSession: props.isLiveSession,
    servingHostId: viewHandle.servingHostId,
    retry: view.onChatRetry,
  });
  // The tile's one routed client, resolved once: resolving it is a
  // directory-query subscription.
  const tabHostClient = useTabHostClient();
  const attachmentScope = useChatTileAttachmentScope({
    attachmentHostId: props.attachmentHostId,
    servingHostId: viewHandle.servingHostId,
    tabHostId: hostId,
    tabHostClient,
    epicId: view.currentEpicId,
    chatId: view.node.id,
  });
  const canAskHost = useCanAskHost(
    viewHandle,
    attachmentScope.computerOutOfReach,
  );
  const systemOverlayActive = useAnySystemOverlayActive();
  const { openTile } = useEpicTileNavigation();
  const { issuedScrollRequest, setIssuedScrollRequest } = props;
  const transcriptEpoch = view.transcriptWindow?.epoch ?? 0;
  const stream = useStore(transcriptSession, (s) => s.transcriptBaselineEpoch);
  const focusedLocate = useFocusedLocate(view.transcriptWindow, stream);
  const backgroundScrollRequestIdRef = useRef(0);
  const nextScrollRequestId = useCallback((): number => {
    backgroundScrollRequestIdRef.current += 1;
    return backgroundScrollRequestIdRef.current;
  }, []);
  const { jumpInstanceId } = props;
  const { chatId, publicId: drawnPublicId } = useDrawnChatJumpIdentity(
    view,
    props.cloudChat,
    props.isLiveSession ? undefined : props.ownerHostId,
  );
  const dropJump = useCallback(() => {
    useChatTranscriptJumpStore.getState().finishJump(jumpInstanceId, null);
  }, [jumpInstanceId]);
  const issueScrollRequest = useCallback(
    (request: ChatMessageScrollRequest): void => {
      if (request.jump?.signal.aborted) return;
      if (request.jump === undefined) dropJump();
      setIssuedScrollRequest({ request, session: transcriptSession });
    },
    [dropJump, setIssuedScrollRequest, transcriptSession],
  );
  // Open-as-chat: one subagent card's conversation drawn over the transcript.
  // Held here because both halves of the tile follow it - the transcript draws
  // the view, and the lower dock stops offering the PARENT chat's composer,
  // model and running work as though they were that subagent's.
  const subagentDrillIn = useSubagentDrillIn(view.transcriptLoaded);
  const subagentDockView = useSubagentDockView(
    subagentDrillIn,
    view.messages,
    view.lower.backgroundItems,
  );
  // "Continue as chat" for the open card. Built here, beside the drill-in,
  // because both places that draw it - the view's header and the dock's
  // notice - sit under this tile.
  const subagentContinueAsChat = useSubagentContinueAsChat({
    drillIn: subagentDrillIn,
    messages: view.messages,
    epicId: view.currentEpicId,
    chatId: view.node.id,
    hostId,
    viewTabId: view.viewTabId,
    settings: view.lower.composer.sessionSettingsSeed,
    canAct: view.lower.access.canAct,
    isLiveSession: props.isLiveSession,
  });
  const pendingComposerInterviewBlockId =
    view.lower.interview.pending?.blockId ?? null;
  // Replies flow behind the dock. ChatTileOnScreen measures the entire
  // overlay as one unit. A concealed tile
  // holds the height against its composer's focused-only banners, which drop
  // when it is concealed and return when it is shown; anything else the dock
  // gains or loses while concealed still moves it.
  const dock = useMeasuredElement();
  const {
    setElement: setLowerSurfacesElement,
    element: lowerSurfacesElement,
    height: lowerSurfacesHeight,
  } = dock;
  // Every bubble holds the jump, so it reads the messages and their window when
  // it runs instead of being remade with each of them. Written before the
  // effects that jump.
  const messagesRef = useRef(view.messages);
  const transcriptWindowRef = useRef(view.transcriptWindow);
  useLayoutEffect(() => {
    messagesRef.current = view.messages;
    transcriptWindowRef.current = view.transcriptWindow;
  }, [view.messages, view.transcriptWindow]);
  // Shared transcript jump: resolve the owning message, expand the card via its
  // open-store, and bump the scroll request the messages surface watches. Both
  // the Background panel rows and the autonomous-resume marker route through
  // here so the two navigations behave identically.
  // `locatedRowId` is the row to land on when the held rows cannot place the
  // block: what a parked jump found, or a held row the caller settles for.
  const scrollToBlock = useCallback(
    (
      blockId: string,
      card: ChatScrollCardKind,
      glide: QuoteGlide,
      locatedRowId: string | null,
    ): void => {
      const messages = messagesRef.current;
      const transcriptWindow = transcriptWindowRef.current;
      if (
        pendingComposerInterviewBlockId === blockId ||
        isStreamingInterviewBlock(messages, blockId)
      ) {
        if (glide.jump === undefined) dropJump();
        highlightComposerBlock(blockId);
        return;
      }
      clearComposerHighlight();
      const localCard = isLocalBlockTarget(transcriptWindow, blockId);
      // A named jump has already chosen the occurrence and its row.
      const messageId =
        localCard && locatedRowId !== null
          ? locatedRowId
          : (heldRowOfBlock(messages, blockId, transcriptWindow) ??
            locatedRowId);
      if (messageId === null) {
        // On a window of the chat, a block the held rows cannot place may sit
        // in an unloaded row, or in one Focused left out: park the press so
        // the host locates its first row, loads it when the view shows it, and
        // goes with the person to the other view.
        if (transcriptWindow !== null && !localCard) {
          useChatTranscriptJumpStore.getState().requestJump({
            tileInstanceId: jumpInstanceId,
            chatId,
            publicId: drawnPublicId,
            target: { kind: "block", blockId },
            card,
          });
        }
        return;
      }
      if (!localCard) openBlockCard(props.node.instanceId, blockId, card);
      else if (
        glide.jump?.target.kind === "block" &&
        blockId.startsWith("part:")
      ) {
        openBlockCard(props.node.instanceId, glide.jump.target.blockId, card);
      }
      issueScrollRequest({
        kind: "message",
        messageId,
        blockId,
        requestId: nextScrollRequestId(),
        ...glide,
      });
    },
    [
      clearComposerHighlight,
      dropJump,
      chatId,
      drawnPublicId,
      jumpInstanceId,
      highlightComposerBlock,
      issueScrollRequest,
      nextScrollRequestId,
      pendingComposerInterviewBlockId,
      props.node.instanceId,
    ],
  );
  const scrollToTranscriptBlock = useCallback(
    (blockId: string, card: ChatScrollCardKind): void => {
      // The block is in a row on screen, and "Open in Detailed view" needs its
      // landing set before Detailed's first frame.
      const heldRowId = messageIdForBlock(messagesRef.current, blockId);
      scrollToBlock(blockId, card, NO_GLIDE, heldRowId);
    },
    [scrollToBlock],
  );
  const scrollToBackgroundItem = useCallback(
    (item: BackgroundItem): void => {
      const target = resolveBackgroundClickTarget(
        item,
        view.lower.backgroundItems ?? [],
      );
      const heldRowId = canAskHost
        ? null
        : messageIdForBlock(messagesRef.current, target.blockId);
      scrollToBlock(target.blockId, target.card, NO_GLIDE, heldRowId);
    },
    [canAskHost, scrollToBlock, view.lower.backgroundItems],
  );
  // Anchor on a message rather than on a card. The transcript's scroll request
  // wants a message id either way; `blockId: null` says "there is no card to
  // expand here", which is the shape a delivered A2A message has.
  const scrollToMessage = useCallback(
    (messageId: string, glide: QuoteGlide): void => {
      clearComposerHighlight();
      issueScrollRequest({
        kind: "message",
        messageId,
        blockId: null,
        requestId: nextScrollRequestId(),
        ...glide,
      });
    },
    [clearComposerHighlight, issueScrollRequest, nextScrollRequestId],
  );
  const scrollToTranscriptEnd = useCallback(
    (animated: boolean, jump: ChatTranscriptJumpRequest | undefined): void => {
      issueScrollRequest({
        kind: "end",
        requestId: nextScrollRequestId(),
        animated,
        ...(jump === undefined ? {} : { jump }),
      });
    },
    [issueScrollRequest, nextScrollRequestId],
  );
  const pendingInlineEditMessageId = view.pendingInlineEditMessageId;
  const reopenedInlineEditTargetMessageId =
    view.reopenedInlineEditTargetMessageId;
  const followedInlineEditMessageIdRef = useRef<string | null>(null);
  const restoredInlineEditMessageIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (
      pendingInlineEditMessageId === null ||
      pendingInlineEditMessageId === followedInlineEditMessageIdRef.current
    ) {
      return;
    }
    followedInlineEditMessageIdRef.current = pendingInlineEditMessageId;
    // Editing rewrites the transcript suffix. The windowed index briefly loses
    // measured heights while it is rebuilt, so a detached viewport can land
    // several turns above the replacement and stay there as the new turn runs.
    // The submit is an explicit move to the replacement tail; grant end-follow
    // before the host's reindex can change the list geometry.
    scrollToTranscriptEnd(false, undefined);
  }, [pendingInlineEditMessageId, scrollToTranscriptEnd]);
  useLayoutEffect(() => {
    if (
      pendingInlineEditMessageId === null ||
      reopenedInlineEditTargetMessageId === null ||
      pendingInlineEditMessageId !== followedInlineEditMessageIdRef.current ||
      pendingInlineEditMessageId === restoredInlineEditMessageIdRef.current
    ) {
      return;
    }
    restoredInlineEditMessageIdRef.current = pendingInlineEditMessageId;
    // A rejected send keeps the original row and reopens its editor. Return
    // there after the speculative move to the tail so the draft stays visible.
    scrollToMessage(reopenedInlineEditTargetMessageId, NO_GLIDE);
  }, [
    pendingInlineEditMessageId,
    reopenedInlineEditTargetMessageId,
    scrollToMessage,
  ]);
  const { finishJump, transcriptJump } = usePendingChatJump({
    tileInstanceId: jumpInstanceId,
    chatId,
    publicId: drawnPublicId,
    loaded: view.ownRowsLoaded,
    issued: issuedScrollRequest,
    quoteView,
  });
  const holdJumpOrdinal = useStore(
    transcriptSession,
    (state) => state.holdJumpTranscriptOrdinal,
  );
  const openRequestBlockId = useStore(viewHandle.store, (s) => {
    const target = transcriptJump?.target;
    if (target?.kind !== "request") return null;
    return (
      s.pendingRequests.find((request) => request.id === target.requestId)
        ?.blockId ?? null
    );
  });
  const transcriptJumpTarget = useMemo(
    () =>
      transcriptJump === undefined
        ? null
        : resolveRequestJumpTarget(
            view.messages,
            transcriptJump.target,
            openRequestBlockId,
          ),
    [openRequestBlockId, transcriptJump, view.messages],
  );
  /** The parked jump last held back for its row to be fetched. */
  const heldTranscriptJumpIdRef = useRef<number | null>(null);
  const onSurfaceScrollRequestSettled = useCallback(
    (requestId: number): void => {
      const issued = issuedScrollRequest?.request;
      if (issued?.requestId !== requestId) return;
      if (issued.jump !== undefined) finishJump(issued.jump.requestId);
      setIssuedScrollRequest((current) =>
        current?.request === issued ? null : current,
      );
    },
    [finishJump, issuedScrollRequest, setIssuedScrollRequest],
  );
  // A jump target this client cannot place on its own, once it is clear it
  // cannot. Failing to match here does not mean "not delivered yet" the way it
  // does elsewhere - it means "not hydrated, and hydration is exactly what the
  // jump is blocked on" - so the host is asked where the row is. The per-kind
  // rule is {@link hostLocatorForJumpTarget}'s.
  const hostLocatorTarget = useMemo<TranscriptRowLocator | null>(() => {
    if (transcriptJumpTarget === null) return null;
    return hostLocatorForJumpTarget({
      target: transcriptJumpTarget,
      transcriptWindow: view.transcriptWindow,
      messages: view.messages,
      pendingInterviewBlockId: pendingComposerInterviewBlockId,
      pendingApprovals: view.lower.approvals.pendingApprovals,
      pendingFileEditApprovals: view.lower.approvals.pendingFileEditApprovals,
    });
  }, [
    pendingComposerInterviewBlockId,
    transcriptJumpTarget,
    view.lower.approvals.pendingApprovals,
    view.lower.approvals.pendingFileEditApprovals,
    view.messages,
    view.transcriptWindow,
  ]);
  const { answer: locateAnswer, poolStream } = useChatTileLocate({
    handle: viewHandle,
    tileInstanceId: view.node.instanceId,
    ownerClient: tabHostClient,
    target: hostLocatorTarget,
    epoch: transcriptEpoch,
    focused: focusedLocate,
  });
  // Find reads the same chat as a jump, even when the tab's computer is off.
  const servingPeer = viewHandle.servingHostId;
  const readerSession = useMemo(
    () => ({
      store: transcriptSession,
      ...(servingPeer === undefined ? {} : { servingHostId: servingPeer }),
      ...(poolStream === undefined ? {} : { poolStream }),
    }),
    [transcriptSession, servingPeer, poolStream],
  );
  const locateGivenUp = useLocateGivenUp({
    canAsk: canAskHost,
    jump: transcriptJump,
    target: hostLocatorTarget,
    status: locateAnswer.status,
  });
  const holdRowInDetailed = useHoldRowInDetailed(viewHandle);
  const leaving = useCourierChatSkin(view.node.id) !== courierSkin;
  const { open: openDetailedForLink, cancel: cancelLinkedSwitch } =
    useDetailedViewForLink(props.node.id, courierSkin);
  const scrollRequest = useScrollRequestForView({
    issued: issuedScrollRequest,
    leaving,
    session: transcriptSession,
    messages: view.messages,
    transcriptWindow: view.transcriptWindow,
  });
  // The list cancels a landing it has received. Until then the tile owns
  // the lookup and any jump waiting for the other view's first page.
  const { onReaderScrolled } = otherView;
  const onReaderMoved = useCallback(() => {
    onReaderScrolled();
    cancelLinkedSwitch();
    dropJump();
  }, [onReaderScrolled, cancelLinkedSwitch, dropJump]);
  // HOLD UNTIL THE TARGET RESOLVES, not merely until the snapshot loaded. The
  // chat transcript streams independently of the graph stream, so a warm tile
  // routinely learns about a message from the timeline BEFORE its own stream
  // delivers the row. Installing the scroll request then would burn it: the
  // transcript marks the request handled and only afterwards discovers it has
  // no index entry for that message, and the row arrives to find nothing
  // parked. So the request stays in the store until the row is actually
  // present; `view.messages` changing re-runs this, which is the retry.
  useEffect(() => {
    if (transcriptJump === undefined || transcriptJumpTarget === null) return;
    if (transcriptJump.signal.aborted) return;
    const jump = transcriptJump;
    const located = checkedLocateAnswer(locateAnswer, poolStream);
    const locatedOrdinal = located.status === "found" ? located.ordinal : null;
    const target = transcriptJumpTarget;
    if (
      target.kind === "block" &&
      (pendingComposerInterviewBlockId === target.blockId ||
        isStreamingInterviewBlock(view.messages, target.blockId))
    ) {
      highlightComposerBlock(target.blockId);
      finishJump(jump.requestId);
      return;
    }
    if (target.kind === "approval") {
      const landing = resolveApprovalJumpLanding({
        approvalId: target.approvalId,
        pendingApprovals: view.lower.approvals.pendingApprovals,
        pendingFileEditApprovals: view.lower.approvals.pendingFileEditApprovals,
        messages: view.messages,
      });
      if (landing.kind === "composer") {
        highlightComposerBlock(landing.approvalId);
        finishJump(jump.requestId);
        return;
      }
      const plan = approvalPlanLanding(
        landing,
        locatedLanding(located, view.messages),
      );
      if (plan === null) {
        // Not in the composer queue and no plan card in the hydrated
        // window: a cold inline plan is the same deadlock as a cold block,
        // so name the ordinal (once the host answers) and retry when the
        // row lands. A tool approval that has not streamed in yet also
        // holds; locate misses and the pending-approvals update is the
        // retry.
        jump.hold(
          holdJumpOrdinal,
          coldJumpOrdinal(view.transcriptWindow, target, locatedOrdinal),
        );
        return;
      }
      queueMicrotask(() => {
        scrollToBlock(plan.blockId, "plan", { jump }, plan.rowId);
      });
      // The list keeps the jump's ordinal until the plan card lands.
      return;
    }
    if (target.kind === "end") {
      scrollToTranscriptEnd(true, jump);
      return;
    }
    const landing = landingOfJumpTarget({
      target,
      messages: view.messages,
      transcriptWindow: view.transcriptWindow,
      located,
      locateGivenUp,
    });
    const detailedRow = detailedMessageRow({
      focused: courierSkin,
      target,
      landing,
      messages: view.messages,
      oldHistory,
      exchangePeers,
      judgingApprovalIds,
      transcriptWindow: view.transcriptWindow,
      located,
    });
    if (detailedRow !== null) {
      if (!leaving) openDetailedForLink();
      // A quote's glide belongs to the view it came from. Hand the new
      // view an ordinary row jump, which waits for its own copy to load.
      scrollToMessage(detailedRow, { jump });
      return;
    }
    if (landing === null) {
      // Unresolved, and on the windowed line that is routinely because the
      // target row is COLD rather than because it does not exist yet. Waiting
      // alone deadlocks: the scroll is what moves the viewport, the viewport is
      // what drives hydration, and the scroll is what we are holding back. So
      // name the ordinal and let the planner fetch it; this effect re-runs when
      // the row lands.
      //
      // Only for a target whose ROW ID is derivable client-side - a user
      // message and an event anchor, whose row ids are the message id and
      // `chatTranscriptEventRowId`. A block, sent-message or receipt anchor
      // is identified by walking rendered models, which a cold row has none of,
      // and resolving those needs the host to locate the row.
      jump.hold(
        holdJumpOrdinal,
        coldJumpOrdinal(view.transcriptWindow, target, locatedOrdinal),
      );
      heldTranscriptJumpIdRef.current = transcriptJump.requestId;
      return;
    }
    const glide = {
      ...quoteGlideOf(jump, heldTranscriptJumpIdRef.current === jump.requestId),
      jump,
    };
    const { blockId: landingBlockId, rowId: landingRowId } = landing;
    // A target that names a CARD scrolls to that card rather than to its
    // owning row.
    if (landingBlockId !== null) {
      queueMicrotask(() => {
        scrollToBlock(
          landingBlockId,
          transcriptJump.card ??
            transcriptJumpCardKind(
              landingBlockId,
              view.lower.backgroundItems ?? [],
            ),
          glide,
          landingRowId,
        );
      });
    } else {
      // Row-landing kinds: delivered A2A, user prompts, events, first-message.
      queueMicrotask(() => {
        scrollToMessage(landingRowId, glide);
      });
    }
    // The ordinal it named stays held until the messages surface reports the
    // landing's outcome (`onScrollRequestSettled`) - the target row must not
    // be evictable while the viewport is still on its way there.
  }, [
    finishJump,
    courierSkin,
    leaving,
    openDetailedForLink,
    exchangePeers,
    judgingApprovalIds,
    oldHistory,
    highlightComposerBlock,
    // The host's answer arrives asynchronously, so it is the retry signal for
    // the two target kinds that need it - exactly as `view.messages` is for
    // every other kind.
    locateAnswer,
    locateGivenUp,
    poolStream,
    pendingComposerInterviewBlockId,
    holdJumpOrdinal,
    scrollToBlock,
    scrollToMessage,
    scrollToTranscriptEnd,
    transcriptJump,
    transcriptJumpTarget,
    view.lower.approvals.pendingApprovals,
    view.lower.approvals.pendingFileEditApprovals,
    view.lower.backgroundItems,
    view.messages,
    view.transcriptWindow,
  ]);
  // Canvas-owned implementation of the chat file-change contract. The chat
  // components receive only inert row targets; they do not know about canvas
  // stores, tab ids, or tile factories. A diff reads the chat where this view
  // does, and keeps the host the chat lives on for its reason.
  const diffChatHostId = view.chatHostId;
  const diffOpener = useMemo<ChatSnapshotDiffOpener>(() => {
    const chat = { hostId, chatId: view.node.id };
    const openDiff = (tile: SnapshotDiffTileRef, gesture: TileOpenGesture) =>
      openTile(
        tileIntent(tile, { tabId: view.viewTabId }, gesture, "direct_ui"),
        "user",
      );
    const dragDataOf = (
      tile: SnapshotDiffTileRef,
    ): EpicCanvasDiffTileDragData => ({
      kind: DIFF_TILE_DND_TYPE,
      epicId: view.currentEpicId,
      viewTabId: view.viewTabId,
      tile,
    });
    const rowTarget = (diff: SnapshotDiffTileRef): DiffRowTarget => {
      const tile = withSnapshotDiffChatHost(diff, diffChatHostId);
      return {
        onClick: () => openDiff(tile, "single"),
        onDoubleClick: () => openDiff(tile, "double"),
        dragData: dragDataOf(tile),
      };
    };
    return {
      segment: (request) =>
        rowTarget(makeSnapshotSegmentDiffTile({ ...chat, ...request })),
      cumulative: (filePath) =>
        rowTarget(makeSnapshotCumulativeDiffTile({ ...chat, filePath })),
      cumulativeBundle: (filePaths) => {
        const tile = withSnapshotDiffChatHost(
          makeSnapshotCumulativeBundleDiffTile({ ...chat, filePaths }),
          diffChatHostId,
        );
        return {
          onClick: () => openDiff(tile, "explicit"),
          dragData: dragDataOf(tile),
        };
      },
      hash: (request) =>
        rowTarget(makeSnapshotHashDiffTile({ ...chat, ...request })),
      text: (request) =>
        rowTarget(makeSnapshotTextDiffTile({ ...chat, ...request })),
    };
  }, [
    diffChatHostId,
    hostId,
    openTile,
    view.currentEpicId,
    view.node.id,
    view.viewTabId,
  ]);

  // In a bot's chat or thread, in either view, a reply's quote takes the
  // reader to the message it answers through this tile's own transcript jump,
  // keyed as the tile consumes it, so the jump lands here and nowhere else the
  // chat is open, and only in the view it was pressed in. The landing scrolls
  // visibly, so the reader sees which way they went. Any other chat draws a
  // quote as written.
  const quoteJumpTarget = useCallback(
    (target: ChatTranscriptJumpTarget) => {
      useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: jumpInstanceId,
        chatId,
        publicId: drawnPublicId,
        target,
        glide: quoteView,
      });
    },
    [chatId, drawnPublicId, jumpInstanceId, quoteView],
  );
  const identifyPerson = usePersonIdentityResolver();
  const memberName = useCallback(
    (memberId: string): string | null =>
      identifyPerson(memberId)?.displayName ?? null,
    [identifyPerson],
  );
  const quoteJump = useChatQuoteJumpValue({
    enabled: courierChat,
    jump: quoteJumpTarget,
    messages: view.messages,
    transcriptWindow: view.transcriptWindow,
    memberName,
  });

  // Where text typed while the window was starting can be delivered: this
  // tile, in this view. A chat open in two tiles is two different targets.
  const startupTile = useMemo<StartupChatTile>(
    () => ({
      epicId: view.currentEpicId,
      chatId: view.node.id,
      viewTabId: view.viewTabId,
      tileInstanceId: view.node.instanceId,
    }),
    [view.currentEpicId, view.node.id, view.node.instanceId, view.viewTabId],
  );
  useRecordLocalDraftOwner(startupTile, hostId, view.handle, {
    active: props.isActive,
    isCopy: view.lower.access.isCopy,
    messageInput: view.lower.access.messageInput,
  });
  const composerRuntime = view.lower.runtime;
  const { tileRef } = props;
  const { hasOpeningDock, showDock, startupForEditor, paint } = useChatArrival(
    view,
    startupTile,
    dock,
    props,
  );
  const { boxStateLine, footerLine } = useSandboxLinePlace(props.sandboxLine, {
    isViewer: view.lower.access.isViewer,
    bodyLoads:
      !view.transcriptLoaded && !view.drawsOpening && view.preContent !== null,
  });

  // Held here, over the transcript and the lower surfaces both: the arrows by
  // the message box step to a request, and its card in the transcript is marked.
  const requestsSlot = useOpenRequestsShownSlot(
    view.currentEpicId,
    view.node.id,
  );

  // The chat's reactions reach every bubble under it from here, around the
  // whole tile, so no part of the tree below is wrapped for them.
  const attachmentScopeWithJump = useMemo(
    () => ({
      ...attachmentScope,
      transcriptJump: {
        tileInstanceId: jumpInstanceId,
        publicId: drawnPublicId,
      },
    }),
    [attachmentScope, drawnPublicId, jumpInstanceId],
  );
  const tile = (
    <ChatAttachmentScopeContext.Provider value={attachmentScopeWithJump}>
      <ChatDiffTargetContext.Provider value={diffOpener}>
        <ChatScrollToBlockContext.Provider value={scrollToTranscriptBlock}>
          <SubagentContinueAsChatContext.Provider
            value={subagentContinueAsChat}
          >
            <ThreadStartTileScope
              taskId={view.currentEpicId}
              chatId={view.node.id}
              tile={threadStartTile}
            >
              <HeldPresses
                ref={tileRef}
                asksAccess={view.asksAccess}
                isRefused={view.isAccessRefused}
                onRefused={view.onAccessRefused}
                opened={view.snapshotLoaded}
                data-testid="chat-tile"
                data-node-id={view.node.id}
                data-chat-keyboard-scroll-scope=""
                data-active={props.isActive ? "true" : "false"}
                className={cn(
                  "flex h-full min-h-0 flex-col",
                  paint.hiddenClass,
                )}
                inert={paint.inert}
                onPointerDownCapture={clearComposerHighlight}
              >
                {props.isLiveSession || copyOwnerKnown(tileChatOwner) ? (
                  <CourierThreadHeader
                    taskId={view.currentEpicId}
                    chatId={view.node.id}
                    sessionHostId={hostId}
                    owner={tileChatOwner}
                    instanceId={view.node.instanceId}
                    live={props.isLiveSession}
                    sessionOwnerUserId={sessionOwnerUserId}
                    readSessionOwnerUserId={readSessionOwnerUserId}
                  />
                ) : null}
                {/* A flex CONTAINER (not just an item): ChatSessionMessagesSurface's
                 * transcript root relies on `flex-1` from ITS immediate parent to
                 * get a definite height (h-full on LegendList needs a real
                 * containing block all the way up). The overlay dock below is
                 * absolutely positioned, so it does not participate in this flex
                 * layout regardless. The definite flex height also makes this a
                 * size container for the dock panel's proportional height. */}
                <ComposerDropPane
                  data-chat-pane=""
                  className={cn(
                    "relative flex min-h-0 flex-1 flex-col [container-type:size]",
                    { "[anchor-name:--opening-chat-pane]": hasOpeningDock },
                  )}
                >
                  <CourierSkinContext value={courierSkin}>
                    <ChatSandboxDestroyedLine hostId={view.tabHostId} />
                    <ChatHistoryIssueNotice
                      chatId={view.node.id}
                      handle={view.handle}
                      isLiveSession={props.isLiveSession}
                      opening={view.drawsOpening}
                    />
                    <SandboxSetupTaskTranscript
                      hostId={view.tabHostId}
                      epicId={view.currentEpicId}
                      chatId={view.node.id}
                      canAct={view.canUseSandboxSetup}
                      worktreeBinding={view.worktreeBinding}
                    >
                      <TranscriptQueuePauseReasonSupportContext
                        value={queuePauseReasonSupport}
                      >
                        <CourierJudgingApprovalsContext
                          value={judgingApprovalIds}
                        >
                          <CourierWorkingContext value={courierWorking}>
                            <ChatViewerContext
                              value={view.lower.access.sandboxesReadOnly}
                            >
                              <ChatQuoteJumpContext value={quoteJump}>
                                <UnsentPersonMessagesProvider
                                  epicId={view.currentEpicId}
                                  chatId={view.node.id}
                                  queued={view.lower.queue.value.items}
                                >
                                  <HeldSendContext value={view.heldSends}>
                                    <UnsentSendContext value={view.unsentSends}>
                                      <WaitingSendContext
                                        value={view.waitingSend}
                                      >
                                        <ChatSessionMessagesSurface
                                          waitingForTranscript={awaitsEmptyTranscript(
                                            props.isLiveSession,
                                            currentSnapshot,
                                            hasMessages,
                                            view,
                                          )}
                                          readerSession={readerSession}
                                          canSwitchView={courierChat}
                                          historyState={historyState}
                                          oldHistory={oldHistory}
                                          teamChat={chatOwner.environmentOwned}
                                          teammateChat={isTeammateChat(
                                            chatOwner,
                                          )}
                                          workerSkillChanges={
                                            view.workerSkillChanges
                                          }
                                          snapshotLoaded={view.transcriptLoaded}
                                          opening={view.drawsOpening}
                                          awaitsAccess={view.drawsOpeningText}
                                          messageInput={
                                            view.lower.access.messageInput
                                          }
                                          thinkingTokensSource={
                                            view.handle.store
                                          }
                                          connectionStatus={
                                            view.connectionStatus
                                          }
                                          fatalClose={view.fatalClose}
                                          preSnapshotRetries={
                                            view.preSnapshotRetries
                                          }
                                          onRetry={view.onChatRetryFromUser}
                                          preContent={view.preContent}
                                          restoreContext={view.restoreContext}
                                          node={view.node}
                                          taskTitle={view.taskTitle}
                                          epicId={view.currentEpicId}
                                          viewTabId={view.viewTabId}
                                          tabHostId={view.tabHostId}
                                          ownerUserId={
                                            view.lower.access.ownerUserId
                                          }
                                          workspaceRoots={
                                            view.linkResolutionRoots
                                          }
                                          messages={view.messages}
                                          activeTurnId={view.activeTurnId}
                                          transcriptWindow={
                                            view.transcriptWindow
                                          }
                                          holdTranscriptOrdinal={
                                            holdTranscriptOrdinal
                                          }
                                          onRowsDrawn={otherView.onRowsDrawn}
                                          onReaderMoved={onReaderMoved}
                                          transcriptJumpPending={
                                            transcriptJump !== undefined
                                          }
                                          onVisibleOrdinalRangeChange={
                                            onVisibleOrdinalRangeChange
                                          }
                                          onFindReadOrdinalChange={
                                            onFindReadOrdinalChange
                                          }
                                          baselineEpoch={
                                            view.transcriptBaselineEpoch
                                          }
                                          layoutHandleRef={
                                            props.transcriptLayoutHandleRef
                                          }
                                          hydrationSequence={
                                            view.transcriptHydrationSequence
                                          }
                                          coldRewrittenMessageIds={
                                            view.coldRewrittenMessageIds
                                          }
                                          backgroundItems={
                                            view.lower.backgroundItems
                                          }
                                          scrollRequest={scrollRequest}
                                          onEndRequestTaken={
                                            onSurfaceScrollRequestSettled
                                          }
                                          onScrollRequestSettled={
                                            onSurfaceScrollRequestSettled
                                          }
                                          systemOverlayActive={
                                            systemOverlayActive
                                          }
                                          getMessageActions={
                                            view.getMessageActions
                                          }
                                          nextStepActions={view.nextStepActions}
                                          planActions={view.planActions}
                                          composerOverlayHeight={
                                            lowerSurfacesElement === null
                                              ? 0
                                              : lowerSurfacesHeight
                                          }
                                          subagentDrillIn={subagentDrillIn}
                                        />
                                      </WaitingSendContext>
                                    </UnsentSendContext>
                                  </HeldSendContext>
                                </UnsentPersonMessagesProvider>
                              </ChatQuoteJumpContext>
                            </ChatViewerContext>
                          </CourierWorkingContext>
                        </CourierJudgingApprovalsContext>
                      </TranscriptQueuePauseReasonSupportContext>
                    </SandboxSetupTaskTranscript>
                    {/*
                     * SurfaceActivityProvider narrows catalog/provider query subscriptions
                     * to the one focused pane+tab. A visible split partner keeps rendering
                     * its transcript and scroll state, but releases catalog/provider query
                     * observers and cannot own palette/composer-global work. A
                     * task behind the screen keeps its value, so the message box is
                     * not drawn at a switch; its reads and that work stop there by
                     * `ChatComposerListReads` and `SurfacePresenceContext`.
                     *
                     * Absolutely overlays the transcript instead of
                     * pushing its height via flex, so streamed replies flow visually
                     * behind it; `lowerSurfacesHeight` (measured here) feeds the
                     * transcript's bottom content inset. The full-width positioning
                     * layer must remain both pointer- and paint-transparent so it
                     * cannot cover the transcript scrollbar or its edge lanes.
                     * Centered lower surfaces opt back into pointer handling and own
                     * their opaque backplates (including the bottom seam seal), so
                     * transcript content cannot show through the actual chrome.
                     */}
                    <CourierViewEyeScope
                      chatId={view.node.id}
                      loaded={view.drawnLoaded}
                      hasMessages={hasMessages}
                    >
                      <CourierFloatingEye
                        hidden={subagentDockView !== null}
                        dock={lowerSurfacesElement}
                      />
                      {showDock ? (
                        <ChatLowerDock
                          tile={startupTile}
                          onElement={setLowerSurfacesElement}
                          useOpeningDock={hasOpeningDock}
                        >
                          <div className="pointer-events-none">
                            <SurfaceActivityProvider
                              active={view.composerFocused}
                            >
                              {/*
                               * Above the dock and outside the lower surfaces: this row
                               * is a turn-tail status line, not composer chrome, and it
                               * belongs to the transcript side of the seam. It renders
                               * `null` for every traversal state but `retrying`, so it
                               * is mounted unconditionally and owns the predicate.
                               */}
                              <FallbackRetryRow
                                pending={view.lower.fallback.pending}
                                client={tabHostClient}
                              />
                              <UnsentSendContext value={view.unsentSends}>
                                <QueuedMessageStagesContext
                                  value={view.lower.queueStages}
                                >
                                  <QueueChatSettingsContext
                                    value={view.lower.chatSettings}
                                  >
                                    {/* The working line above the box reads the
                                same "bot is working" as the conversation. */}
                                    <CourierWorkingContext
                                      value={courierWorking}
                                    >
                                      <CourierBotDoingContext
                                        value={courierDoing}
                                      >
                                        <ChatReadOnlyReasonContext
                                          value={view.lower.readOnlyReason}
                                        >
                                          <ComposerStartupTileContext
                                            value={startupForEditor}
                                          >
                                            <ChatStateLineContext
                                              value={boxStateLine}
                                            >
                                              <ChatTileLowerSurfaces
                                                courierChat={courierChat}
                                                epicId={view.currentEpicId}
                                                viewTabId={view.viewTabId}
                                                chatId={view.node.id}
                                                hostId={hostId}
                                                runtime={composerRuntime}
                                                access={view.lower.access}
                                                turn={view.lower.turn}
                                                interview={view.lower.interview}
                                                approvals={view.lower.approvals}
                                                queue={view.lower.queue}
                                                composer={view.lower.composer}
                                                todo={view.todo}
                                                codexGoal={view.lower.codexGoal}
                                                restoreContext={
                                                  view.restoreContext
                                                }
                                                providerFallback={
                                                  view.lower.fallback
                                                }
                                                backgroundItems={
                                                  view.lower.backgroundItems
                                                }
                                                backgroundStopPendingTaskIds={
                                                  view.lower
                                                    .backgroundStopPendingTaskIds
                                                }
                                                backgroundStopAllPending={
                                                  view.lower
                                                    .backgroundStopAllPending
                                                }
                                                backgroundSessionStopPending={
                                                  view.lower
                                                    .backgroundSessionStopPending
                                                }
                                                onBackgroundItemClick={
                                                  scrollToBackgroundItem
                                                }
                                                subagentView={subagentDockView}
                                              />
                                            </ChatStateLineContext>
                                          </ComposerStartupTileContext>
                                        </ChatReadOnlyReasonContext>
                                      </CourierBotDoingContext>
                                    </CourierWorkingContext>
                                  </QueueChatSettingsContext>
                                </QueuedMessageStagesContext>
                              </UnsentSendContext>
                            </SurfaceActivityProvider>
                          </div>
                        </ChatLowerDock>
                      ) : null}
                    </CourierViewEyeScope>
                  </CourierSkinContext>
                </ComposerDropPane>
                <ChatSandboxFooter
                  line={footerLine}
                  typingStarts={typingStartsSandbox({
                    epicId: view.currentEpicId,
                    chatId: view.node.id,
                    sandbox: props.restingSandbox,
                    runtime: composerRuntime,
                    subagentView: subagentDockView,
                    access: view.lower.access,
                  })}
                  changeHost={
                    <ChatFooterChangeHost
                      chat={sessionOfferSource(
                        props,
                        view.chatHostId,
                        sessionOwnerUserId,
                      )}
                    />
                  }
                />
                <ChatTileErrorNoticeToasts handle={view.handle} />
                <ChatTileRestoreResultToasts handle={view.handle} />
                <RevertOnEditDialog
                  previewUndo={view.restoreContext.previewUndo}
                  targetMessageId={view.revertOnEdit.targetMessageId}
                  open={view.revertOnEdit.open}
                  onOpenChange={view.revertOnEdit.onOpenChange}
                  revertArtifacts={view.revertOnEdit.revertArtifacts}
                  onRevertArtifactsChange={
                    view.revertOnEdit.onRevertArtifactsChange
                  }
                  onRevert={view.revertOnEdit.onRevert}
                  onDontRevert={view.revertOnEdit.onDontRevert}
                  artifactCount={view.revertOnEdit.artifactCount}
                  queuedCount={view.revertOnEdit.queuedCount}
                />
                <SteerSettingsConflictDialog
                  key={view.steerRestart.identity}
                  open={view.steerRestart.open}
                  onOpenChange={view.steerRestart.onOpenChange}
                  onRestart={view.steerRestart.onRestart}
                  onWait={null}
                  reasons={view.steerRestart.reasons}
                  changed={view.steerRestart.changed}
                  agentSwitch={view.steerRestart.agentSwitch}
                  waiting={view.steerRestart.waiting}
                />
                <TeardownCommitDialog
                  open={view.teardownCommit.open}
                  choice={view.teardownCommit.choice}
                  holders={view.teardownCommit.holders}
                  immediateDisabled={view.teardownCommit.immediateDisabled}
                  refusalReason={view.teardownCommit.refusalReason}
                  onImmediate={view.teardownCommit.onImmediate}
                  onDismiss={view.teardownCommit.onDismiss}
                />
                <ChatForkDialog
                  open={view.fork.open}
                  target={view.fork.target}
                  epicId={view.currentEpicId}
                  tabId={view.viewTabId}
                  onOpenChange={view.fork.onOpenChange}
                />
              </HeldPresses>
            </ThreadStartTileScope>
          </SubagentContinueAsChatContext.Provider>
        </ChatScrollToBlockContext.Provider>
      </ChatDiffTargetContext.Provider>
    </ChatAttachmentScopeContext.Provider>
  );
  return (
    <CourierReactionsContext value={view.reactions}>
      <ChatSurfaceAttentionContext value={view.surfaceAttention}>
        <ChatSendOffReasonContext value={view.sendOffReason}>
          <ChatHoldDetailedRowContext value={holdRowInDetailed}>
            <ChatReadyForTypingContext value={paint.readyForTyping}>
              <ChatFirstPaintContext value={paint.hold}>
                <TranscriptShownContext value={paint.transcript}>
                  <ChatModelContext value={view.modelScope}>
                    <ChatUnreadScope
                      chatId={view.node.id}
                      bot={showUnreadReplies}
                      source={unreadSource({
                        bot: showUnreadReplies,
                        transcript: view.transcriptWindow,
                        currentSnapshot,
                        canAskHost,
                        live: props.isLiveSession,
                        peer: readerSession,
                        client: tabHostClient,
                        chatId: view.node.id,
                        epicId: view.currentEpicId,
                        focused: focusedLocate,
                        stream,
                      })}
                    >
                      <FirstComposerContext value={paint.reportComposer}>
                        <OpenRequestsShownContext value={requestsSlot}>
                          <QuoteSinkContext value={view.quoteDestination}>
                            {tile}
                          </QuoteSinkContext>
                        </OpenRequestsShownContext>
                      </FirstComposerContext>
                    </ChatUnreadScope>
                  </ChatModelContext>
                </TranscriptShownContext>
              </ChatFirstPaintContext>
            </ChatReadyForTypingContext>
            {paint.loading}
          </ChatHoldDetailedRowContext>
        </ChatSendOffReasonContext>
        <ChatReadReceipt
          opening={props.opening}
          session={transcriptSession}
          wholeMessages={props.sessionTranscript.messages}
          chatId={view.node.id}
          snapshotLoaded={paint.receiptReady}
          failed={view.fatalClose !== null}
          isLiveSession={props.isLiveSession}
          messages={view.messages}
          transcriptWindow={view.transcriptWindow}
        />
        <ChatTileOnScreen
          handle={view.handle}
          epicId={view.currentEpicId}
          chatId={view.node.id}
          viewTabId={view.viewTabId}
          isActive={props.isActive}
          isCopy={!props.isLiveSession}
          readOnlyNotice={props.readOnlyNotice}
          asksAccess={view.asksAccess}
          worktreeBinding={view.worktreeBinding}
          refreshMissingWorktreePaths={view.refreshMissingWorktreePaths}
          courierChat={courierChat}
          surfaceAttention={view.surfaceAttention}
          dock={dock}
          commands={view.commandsScope}
          installs={view.installs}
          otherView={otherView.work}
        />
      </ChatSurfaceAttentionContext>
    </CourierReactionsContext>
  );
});

interface ChatReadReceiptProps {
  readonly opening: ViewOpening | null;
  readonly session: StoreApi<ChatSessionState>;
  readonly wholeMessages: TranscriptFields["messages"];
  readonly chatId: string;
  readonly snapshotLoaded: boolean;
  readonly failed: boolean;
  readonly isLiveSession: boolean;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly transcriptWindow: TranscriptWindow | null;
}

// Keep presence changes local to the receipt. The pane and transcript can
// still register a cover or a history hold in layout after this render.
function ChatReadReceipt(props: ChatReadReceiptProps) {
  const instance = use(FirstChatInstance) ?? "";
  const covered = useFirstChatHidden(instance);
  const visible = useTileBodyVisible() && !covered;
  const { session, snapshotLoaded, failed } = props;
  const identity = props.opening?.identity;
  const scope =
    props.transcriptWindow === null
      ? props.wholeMessages
      : props.transcriptWindow.screenScope;
  const hasRows = props.messages.length > 0;
  useEffect(() => {
    if (!visible || isFirstChatHidden(instance)) return;
    if (snapshotLoaded && !failed && hasRows && identity && scope)
      noteShownTranscript(scope, identity, session);
  }, [
    visible,
    instance,
    snapshotLoaded,
    failed,
    hasRows,
    identity,
    scope,
    session,
  ]);
  useMarkCourierChatSeen({ ...props, visible });
  return null;
}

/** Whether the host was refused the chat it shows ahead, and asks why. */
function isAskedWhyRefused({
  openingTaskChats,
}: Pick<ChatSessionState, "openingTaskChats">): boolean {
  return openingTaskChats?.word === "questioned";
}

function ChatWaitControls({
  access,
}: {
  readonly access: ChatLowerAccessState;
}) {
  return (
    <>
      <CalmChatWait active={!access.accessPending} />
      {access.accessPending && access.onRetryAccess ? (
        <Button
          variant="outline"
          size="sm"
          className="absolute bottom-6 left-1/2 -translate-x-1/2"
          onClick={access.onRetryAccess}
        >
          Retry access
        </Button>
      ) : null}
    </>
  );
}

// Opening text can be withdrawn while the host checks access. Keep the
// message box with the rows until the chat has its own writable snapshot.
function usePrewarmedComposer(
  waiting: boolean,
  ownRowsLoaded: boolean,
  access: ChatLowerAccessState,
) {
  const ready =
    ownRowsLoaded &&
    access.messageInput &&
    access.canAct &&
    !access.isCopy &&
    !access.isViewer &&
    !access.accessPending;
  const [readyAtMount] = useState(ready);
  const [mounted, report] = useState(false);
  const eligible = waiting && readyAtMount && ready;
  return {
    prewarmed: eligible && mounted,
    reportComposer: eligible ? report : null,
  };
}

function matchesChatDock(
  hostId: string,
  servingHostId: string | undefined,
  access: ChatLowerAccessState,
) {
  return (
    hostId === servingHostId ||
    (!!access.awayDraft && hostId === access.ownerHostId)
  );
}

/** The box drawn ahead of this chat, when it is this chat's to take over. */
function useOpeningDock(view: {
  readonly handle: ChatSessionStoreHandle;
  readonly lower: { readonly access: ChatLowerAccessState };
}) {
  const owner = use(OpeningComposerContext);
  return owner !== null &&
    matchesChatDock(
      owner.binding.hostId,
      view.handle.servingHostId,
      view.lower.access,
    )
    ? owner.binding
    : null;
}

function useChatArrival(
  view: {
    readonly handle: ChatSessionStoreHandle;
    readonly node: { readonly id: string };
    readonly lower: {
      readonly access: ChatLowerAccessState;
      readonly runtime: ChatLowerRuntimeState;
      readonly composer: {
        readonly sessionSettingsSeed: ChatRunSettings | null;
      };
    };
    readonly drawsOpening: boolean;
    readonly openingFrame: ChatOpeningTranscript["frame"] | null;
    readonly transcriptLoaded: boolean;
    readonly ownRowsLoaded: boolean;
    readonly fatalClose: FatalErrorDetails | null;
    readonly preContent: ChatTilePreContentFrame | null;
    readonly snapshotLoaded: boolean;
  },
  tile: StartupChatTile,
  dock: MeasuredElement,
  props: Pick<
    ChatTileSessionViewBodyProps,
    "opening" | "transcriptSession" | "transcriptLayoutHandleRef" | "tileRef"
  >,
) {
  const dockBinding = useOpeningDock(view);
  const terminal =
    !view.snapshotLoaded && view.fatalClose?.code === CHAT_SET_ASIDE_CODE;
  useLayoutEffect(() => {
    if (terminal) dropStartupKeysFor(tile);
  }, [tile, terminal]);
  const { access, runtime } = view.lower;
  const opening =
    dockBinding?.returning === false ||
    view.drawsOpening ||
    runtime.movingInPlace === true;
  useFirstTranscript(
    view.transcriptLoaded,
    view.fatalClose !== null || access.accessPending,
  );
  const paint = useFirstChatPaint({
    canResume: () =>
      props.opening !== null &&
      canResumeTranscript(props.transcriptSession, props.opening),
    loaded: view.transcriptLoaded,
    opening,
    dock,
    transcript: props.transcriptLayoutHandleRef,
  });
  useNotePainted(view.openingFrame, props.tileRef, "in the tile");
  const { prewarmed, reportComposer } = usePrewarmedComposer(
    paint.waiting,
    view.ownRowsLoaded,
    access,
  );
  useKeepReturningBox(tile, view);
  return {
    hasOpeningDock: dockBinding !== null,
    showDock: showChatComposer(runtime) && (opening || view.transcriptLoaded),
    startupForEditor: access.isCopy && !access.parksEvictedSend ? null : tile,
    paint: {
      ...paint,
      reportComposer,
      inert: paint.waiting && !prewarmed,
      loading: paint.waiting ? (
        <>
          <ChatPreparation delay={prewarmed} copy={view.preContent === null} />
          <ChatWaitControls access={access} />
        </>
      ) : null,
      hiddenClass:
        paint.waiting &&
        (prewarmed
          ? "invisible [&_[data-chat-composer]]:visible [&_[data-chat-transcript]]:opacity-0"
          : "invisible opacity-0"),
      receiptReady: view.ownRowsLoaded && !paint.waiting,
    },
  };
}

/** Remembers the box for the next page, or that this chat takes no message. */
function useKeepReturningBox(
  tile: StartupChatTile,
  view: {
    readonly handle: ChatSessionStoreHandle;
    readonly snapshotLoaded: boolean;
    readonly lower: {
      readonly access: ChatLowerAccessState;
      readonly composer: {
        readonly sessionSettingsSeed: ChatRunSettings | null;
      };
    };
  },
): void {
  const { access, composer } = view.lower;
  const { userId, servingHostId } = view.handle;
  const writable =
    access.messageInput && access.canAct && !access.isCopy && !access.isViewer;
  const refused = useStore(
    view.handle.store,
    (state) =>
      state.fatalClose !== null ||
      accessRefusesSend(connectionChatAccessVerdict(state)),
  );
  const takesMessage = writable && !refused;
  const settings = takesMessage ? composer.sessionSettingsSeed : null;
  // A box that takes a message but has no settings yet says nothing.
  const settled =
    refused ||
    (view.snapshotLoaded &&
      !access.accessPending &&
      (!takesMessage || settings !== null));
  const { epicId, chatId } = tile;
  useEffect(() => {
    if (!settled || userId === null || servingHostId === undefined) return;
    keepReturningBox(
      { userId, hostId: servingHostId, epicId, chatId },
      settings,
    );
  }, [chatId, epicId, servingHostId, settings, settled, userId]);
}

function showChatComposer(runtime: ChatLowerRuntimeState): boolean {
  return (
    runtime.snapshotLoaded ||
    runtime.opening === true ||
    runtime.movingInPlace === true
  );
}

function useRecordLocalDraftOwner(
  tile: StartupChatTile,
  hostId: string,
  handle: ChatSessionStoreHandle,
  view: {
    readonly active: boolean;
    readonly messageInput: boolean;
    readonly isCopy: boolean;
  },
): void {
  const writable = view.active && view.messageInput && !view.isCopy;
  const host = useHostDirectoryEntry(writable ? hostId : null);
  const ownerUserId = useStore(handle.store, (state) =>
    state.connectionStatus === "open" &&
    state.transcriptBaselineEpoch === state.connectionEpoch &&
    state.snapshotLoaded &&
    state.fatalClose === null &&
    state.access?.role === "owner" &&
    state.access.canAct
      ? state.access.ownerUserId
      : null,
  );
  const proof =
    writable &&
    host?.kind === "local" &&
    handle.servingHostId === hostId &&
    ownerUserId !== null &&
    handle.userId === ownerUserId;
  useEffect(() => {
    if (!proof || useAuthStore.getState().profile?.userId !== ownerUserId)
      return;
    recordLocalChatDraftOwner({
      ...tile,
      tabId: tile.viewTabId,
      instanceId: tile.tileInstanceId,
      hostId,
      ownerUserId,
    });
  }, [hostId, ownerUserId, proof, tile]);
}

// eslint-disable-next-line complexity
function teardownSendRefusalReason(
  canAct: boolean,
  signedIn: boolean,
): string | undefined {
  if (!canAct) return "You don't have permission to send.";
  if (!signedIn) return "Sign in to send this message.";
  return undefined;
}

/**
 * A send held by the rebind-consent dialog: the input to re-dispatch on
 * confirm, the PATH-SPECIFIC dispatch that must run it — a confirmed queued
 * message's edit still saves as an edit, not as a new send — and the path's
 * LIVE eligibility recheck. The values a
 * path examined at click time may be a whole open dialog older by the time
 * the user confirms (a blocking approval can arrive, the turn can start
 * stopping), so `refusal` reads current state and returns the sentence to
 * surface instead of dispatching, or `null` when the send is still
 * eligible. Never a silent no-op: an ineligible confirm states why. That
 * holds for a queued message's edit too. When its row begins or leaves the
 * queue, the dialog closes at that moment and says why, and a confirm
 * that still finds the edit ended says the same.
 * `folders` names what the gate judges the send's rebind by.
 */
type GatedChatSend = {
  readonly submit: ChatComposerSubmitInput;
  readonly fromEviction: boolean;
  readonly dispatch: (input: ChatComposerSubmitInput) => boolean;
  readonly refusal: () => string | null;
  readonly folders: GatedSendFolders;
};

// The folders a gated send would commit: the chat's staged pick for a send,
// the message's own for one sent again from its "Not sent" copy, or, for a queued message's edit, that message's own folders as saving it
// would leave them. `messageId` tells a row that began from one removed.
type GatedSendFolders =
  | { readonly kind: "staged" }
  | {
      readonly kind: "unsent";
      readonly worktreeIntent: WorktreeIntent | null;
    }
  | {
      readonly kind: "queue-edit";
      readonly queueItemId: string;
      readonly messageId: string;
      readonly editSessionId: string;
    };

const STAGED_SEND_FOLDERS: GatedSendFolders = { kind: "staged" };

const QUEUE_EDIT_DIALOG_ROW_STARTED =
  "This message already started in its original folder. Nothing was changed.";
const QUEUE_EDIT_DIALOG_ROW_REMOVED =
  "This message was removed from the queue. Nothing was changed.";

// Said as the folder dialog closes on a queued message's edit whose row has
// left the queue, begun or removed: nothing was saved.
function sayQueueEditDialogClosed(
  folders: GatedSendFolders,
  live: ChatSessionState,
): void {
  if (folders.kind !== "queue-edit") return;
  toast(
    queuedPromptHasBegun(live, folders.messageId)
      ? QUEUE_EDIT_DIALOG_ROW_STARTED
      : QUEUE_EDIT_DIALOG_ROW_REMOVED,
  );
}

// A queued message's edit is confirmed by saving it; the switch comes when
// the message is sent from the queue.
function teardownChoiceFor(folders: GatedSendFolders): "submit" | "save" {
  return folders.kind === "queue-edit" ? "save" : "submit";
}

// A gated send's rebind as live state judges it, when the send is armed and
// again when its consent is confirmed: what to compare for drift, whether it
// rebinds at all, and the holders to disclose.
type GatedSendJudgement = {
  readonly capture: WorktreeCommitCapture;
  readonly commitsRebind: boolean;
  readonly holders: readonly WorktreeBusyHolder[];
};

// What the rebind gate did with a send: dispatched it (accepted or refused
// at once), or armed the teardown dialog, in which case `accepted` settles
// with the dialog - `true` once its confirm dispatched it, `false` on
// dismiss or when the armed send is dropped. The composer keeps its text
// until then and clears only on `true`.
type GatedChatSendOutcome =
  | { readonly kind: "dispatched"; readonly accepted: boolean }
  | { readonly kind: "armed"; readonly accepted: Promise<boolean> };

// An armed send with the settle of its promised outcome. Re-arming after a
// drift re-disclosure keeps the same settle: the composer asked once.
type ArmedChatSend = {
  readonly send: GatedChatSend;
  readonly settle: (accepted: boolean) => void;
};

// The composer submit's own eligibility (access + sign-in) is re-checked
// live by the dialog's confirm handler itself, so its slot carries the
// always-eligible refusal. Module scope for a stable identity.
const NO_LIVE_SEND_REFUSAL = (): string | null => null;

/**
 * When a hidden chat tile's transcript keeps up: no turn is streaming, or the
 * turn stopped to ask the person something (an interview, whose card the tile
 * draws from its rows, or an approval only they can answer), so nothing
 * streams until they answer. An approval under a judge is not a stop: the
 * stream resumes on its own when the judge answers.
 */
function transcriptAtRest(session: ChatSessionState): boolean {
  return (
    chatActivityIndicator(session) !== "turn" ||
    session.pendingInterviews.length > 0 ||
    session.pendingApprovals.some(
      (approval) => !approvalAwaitingJudge(approval),
    ) ||
    session.pendingFileEditApprovals.length > 0
  );
}

/** Whether a hidden tile already draws a transcript (not its loading body). */
function transcriptDrawn(session: ChatSessionState): boolean {
  return session.snapshotLoaded;
}

const DRAWN_VIEW_POLICY = {
  atRest: transcriptAtRest,
  drawsSnapshot: transcriptDrawn,
  select: (session: ChatSessionState) => ({
    ...selectTranscriptFields(session),
    ...selectDrawnTurnFields(session),
  }),
};

/**
 * `compute` once per input array: a live selector runs on every store update
 * of every mounted tile, and most updates leave these arrays as they were.
 */
function computedPerArray<A extends object, R>(
  compute: (input: A) => R,
): (input: A) => R {
  const results = new WeakMap<A, { readonly value: R }>();
  return (input) => {
    const hit = results.get(input);
    if (hit !== undefined) return hit.value;
    const value = compute(input);
    results.set(input, { value });
    return value;
  };
}

const sendFailedEventsOf = computedPerArray(
  (events: ChatSessionState["events"]): ChatSessionState["events"] =>
    events.filter((event) => event.type === "send.failed"),
);

function selectSendFailedEvents(
  session: ChatSessionState,
): ChatSessionState["events"] {
  return sendFailedEventsOf(session.events);
}

const userMessageIdsOf = computedPerArray(
  (messages: ChatSessionState["messages"]): readonly string[] =>
    messages.flatMap((message) =>
      message.role === "user" ? [message.messageId] : [],
    ),
);

function selectUserMessageIds(session: ChatSessionState): readonly string[] {
  return userMessageIdsOf(session.messages);
}

const importedSourceProviderOf = computedPerArray(
  (events: ChatSessionState["events"]) =>
    importedProvenance(events)?.sourceProvider ?? null,
);

function selectImportedSourceProvider(session: ChatSessionState) {
  return importedSourceProviderOf(session.events);
}

function selectTranscriptEmpty(session: ChatSessionState): boolean {
  return (
    session.transcriptWindow.rowCount === 0 &&
    session.messages.length === 0 &&
    // The Focused index lists no settled setup card, and a chat that has one
    // is not empty.
    (session.transcriptDerived?.setupCardWindows.length ?? 0) === 0
  );
}

/**
 * Until a live move's destination delivers its own snapshot, the conversation
 * carried from the source stands in for it, so it never blanks mid-move.
 * Substituted here, in the session's own message shape, so it is rendered
 * exactly as delivered rows are.
 */
function transcriptWithCarriedMove<
  Transcript extends Pick<
    ChatSessionState,
    "snapshotLoaded" | "messages" | "transcriptWindow"
  >,
>(
  session: Transcript,
  fatalClose: FatalErrorDetails | null,
  carried: CarriedMoveTranscript | undefined,
): Transcript {
  if (
    session.snapshotLoaded ||
    carried === undefined ||
    (fatalClose !== null && !carried.isEarlierClose(fatalClose))
  ) {
    return session;
  }
  return {
    ...session,
    snapshotLoaded: true,
    messages: carried.messages,
    transcriptWindow: carried.transcriptWindow ?? session.transcriptWindow,
  };
}

/**
 * The session fields a chat tile only draws: its transcript. A hidden tile
 * reads them from the snapshot `useSurfaceViewStore` keeps (see there); every
 * other field the tile reads stays live, because something acts on it while
 * the tile is hidden.
 */
type TranscriptFields = Pick<
  ChatSessionState,
  | "snapshotLoaded"
  | "transcriptBaselineEpoch"
  | "transcriptHydrationSequence"
  | "coldRewrittenMessageIds"
  | "messages"
  | "events"
  | "transcriptRowContext"
  | "transcriptWindow"
  | "transcriptDerived"
  | "liveAssistantMessage"
  | "openingTranscript"
>;

/**
 * What a chat tile only draws of the chat's turn. A hidden tile reads them from
 * the same snapshot as its {@link TranscriptFields}.
 */
type DrawnTurnFields = Pick<
  ChatSessionState,
  | "activeTurn"
  | "backgroundItems"
  | "pendingApprovals"
  | "pendingFileEditApprovals"
  | "pendingInterviews"
  | "pendingRequests"
  | "pendingTurn"
  | "turnObservedAt"
>;

function selectDrawnTurnFields(session: ChatSessionState): DrawnTurnFields {
  return {
    activeTurn: session.activeTurn,
    backgroundItems: session.backgroundItems,
    pendingApprovals: session.pendingApprovals,
    pendingFileEditApprovals: session.pendingFileEditApprovals,
    pendingInterviews: session.pendingInterviews,
    pendingRequests: session.pendingRequests,
    pendingTurn: session.pendingTurn,
    turnObservedAt: session.turnObservedAt,
  };
}

function selectTranscriptFields(session: ChatSessionState): TranscriptFields {
  return {
    // Whether the rows below are a loaded transcript at all: drawn from the
    // same snapshot, so a hidden tile never mounts its list on a live "loaded"
    // over rows it has not caught up to yet.
    snapshotLoaded: session.snapshotLoaded,
    transcriptBaselineEpoch: session.transcriptBaselineEpoch,
    transcriptHydrationSequence: session.transcriptHydrationSequence,
    coldRewrittenMessageIds: session.coldRewrittenMessageIds,
    messages: session.messages,
    events: session.events,
    // Written in the same `set` as the two arrays above, so subscribing costs
    // no extra render and no frame can render rows against the previous
    // hydration's context.
    transcriptRowContext: session.transcriptRowContext,
    // Both already change identity on every windowed frame (they are rebuilt
    // from the window), so subscribing to the window itself costs no extra
    // render. The revert-scope resolution needs it to know whether the two
    // arrays are the whole transcript or a slice of one.
    transcriptWindow: session.transcriptWindow,
    transcriptDerived: session.transcriptDerived,
    liveAssistantMessage: session.liveAssistantMessage,
    openingTranscript: session.openingTranscript,
  };
}

/**
 * Where a fork of the tile's chat goes. The session record's `parentId` names
 * the chat a thread was started from and the record states no `threadOf`, so a
 * thread's bot comes from the row the task projects, else from the same
 * chat's cloud row. With neither, a chat its host says is a thread waits for
 * its bot; any other chat keeps the session record's parent, which for a
 * worker is the chat that started it. A chat whose record states no parent (a
 * bot, a published copy) forks with none, whatever its owner's row says.
 * In the assistant task no chat is forked at all.
 */
function chatForkParent(input: {
  readonly projected: ChatProjection | null;
  readonly cloudRow: CloudChatSummaryV13 | null;
  readonly sessionSaysThread: boolean;
  readonly sessionParentId: string | null;
  readonly assistantTask: boolean;
}): ChatForkParent {
  if (input.assistantTask) return { kind: "none" };
  if (input.sessionParentId === null) return { kind: "known", parentId: null };
  const facts = input.projected ?? input.cloudRow;
  if (facts === null && input.sessionSaysThread) {
    return { kind: "awaiting-bot" };
  }
  return {
    kind: "known",
    parentId: threadBotId(facts?.threadOf) ?? input.sessionParentId,
  };
}

/**
 * Takes a settings change from the composer and ends the draft default.
 *
 * A hook of its own because a callback keeps every value captured in the scope
 * it was made in: see `useChatForkActions`.
 */
function useComposerSettingsChange(input: {
  readonly chatId: string;
  readonly defaultsSignedOutAccount: boolean;
  readonly setEditedChatId: (chatId: string) => void;
  readonly handleComposerSettingsChange: ChatQueueActionsResult["handleComposerSettingsChange"];
}): (
  settings: ChatRunSettings,
  accountChosen: boolean,
  fallbackSettings: ChatRunSettings | null,
) => void {
  const {
    chatId,
    defaultsSignedOutAccount,
    setEditedChatId,
    handleComposerSettingsChange,
  } = input;
  return useCallback(
    (
      settings: ChatRunSettings,
      _accountChosen: boolean,
      fallbackSettings: ChatRunSettings | null,
    ) => {
      // End the draft default even before the host echoes the explicit edit.
      if (defaultsSignedOutAccount) setEditedChatId(chatId);
      handleComposerSettingsChange(fallbackSettings ?? settings, settings);
    },
    [
      defaultsSignedOutAccount,
      handleComposerSettingsChange,
      setEditedChatId,
      chatId,
    ],
  );
}

/**
 * `/btw` / `/side`: fork this chat and ask there, in a bot's or a thread's chat
 * into a new thread of the bot (`sideConversationOf`). The tile contributes
 * what only it knows about its own chat - owner, title, lineage, workspace,
 * pane - and `startSideChat` owns the create, its recovery, and the open.
 * Deliberately not gated on `canAct`: a viewer of someone else's chat can still
 * fork it (the fork dialog allows exactly that), and the side chat is the
 * viewer's own.
 * Keep this hook separate to limit what its callback captures.
 */
function useStartSideChatFromComposer(tile: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly viewTabId: string;
  readonly chatKind: ChatTitleKind;
  readonly chat: ChatSessionState["chat"];
  readonly worktreeBinding: ChatSessionState["worktreeBinding"];
  readonly profile: AuthProfile | null;
  readonly chatActions: ChatActions;
  readonly createSideChat: (
    request: CreateChatMutationInput,
  ) => Promise<CreateChatResponseV17>;
  readonly dispatchUi: Dispatch<ChatTileUiAction>;
  readonly activeEditingQueueItemId: string | null;
  readonly queueEditWorkspace: QueueEditWorkspace | null;
  /** Starts the sandbox under the box; `null` unless it sleeps. */
  readonly startAsleepSandbox: (() => void) | null;
}): (input: ChatComposerSideChatInput) => boolean | Promise<boolean> {
  const {
    epicId,
    chatId,
    hostId,
    viewTabId,
    chatKind,
    chat,
    worktreeBinding,
    profile,
    chatActions,
    createSideChat,
    dispatchUi,
    activeEditingQueueItemId,
    queueEditWorkspace,
    startAsleepSandbox,
  } = tile;
  const sideChatCancelsRef = useRef(new Set<CancelFn>());
  // A side chat whose create is still out. Its question stays in the box until
  // the host answers, so a second submit would ask it twice. Held here, not
  // in the composer: ending a queue edit remounts the composer.
  const sideChatOutRef = useRef(false);
  useEffect(() => {
    const cancels = sideChatCancelsRef.current;
    return () => {
      for (const cancel of cancels) cancel();
      cancels.clear();
    };
  }, []);
  return useCallback(
    (input: ChatComposerSideChatInput): boolean | Promise<boolean> => {
      if (profile === null || sideChatOutRef.current) return false;
      if (startAsleepSandbox !== null) {
        // The side chat is made on the sandbox, so its question waits in the box.
        startAsleepSandbox();
        return false;
      }
      const sourceOwnerUserId = chat?.userId ?? null;
      const side = sideConversationOf(
        epicId,
        chatId,
        hostId,
        sourceOwnerUserId,
      );
      if (side.kind === "refused") {
        toast.error(side.message);
        return false;
      }
      const stagedKey: WorktreeStagingKey = {
        surface: "owner",
        hostId,
        epicId,
        ownerKind: "chat",
        ownerId: chatId,
      };
      const started = startSideChat({
        epicId,
        tabId: viewTabId,
        hostId,
        userId: profile.userId,
        sourceChatId: chatId,
        sourceChatTitle: chat?.title ?? "",
        sourceOwnerUserId,
        command: input.command,
        browserAnnotations: input.browserAnnotations,
        content: input.content,
        files: input.files,
        settings: input.settings,
        historyOverride: input.historyOverride,
        ...(input.draftDeliveries === undefined
          ? {}
          : { draftDeliveries: input.draftDeliveries }),
        accountContext: readMessageAccount(input.settings, hostId),
        // The source's visible workspace - its binding overlaid with any unsent
        // staged pick, or, while a queued message is edited, with that
        // message's own folders, since the side chat replaces it - so the fork
        // works where the source's composer shows. A thread also keeps a
        // folderless source folderless rather than taking its bot's folders.
        worktreeIntent: (side.kind === "thread"
          ? threadForkWorktreeIntent
          : visibleWorktreeIntent)(
          worktreeBinding,
          queueEditWorkspace === null
            ? readStagedWorktreeIntent(stagedKey)
            : queueEditWorkspace.worktreeIntent,
        ),
        placement: sideChatPlacementForTile(viewTabId, chatId),
        createChat: (request, callbacks) => {
          void createSideChat(request).then((result) => {
            // Consume the captured queue edit only once the side chat exists
            // and asks a question in its place: a failed create, or a bare
            // `/btw` that asks nothing, leaves the queued prompt intact.
            if (
              result.refusal === undefined &&
              (request.initialMessage ?? null) !== null &&
              activeEditingQueueItemId !== null
            ) {
              chatActions.queueCancel(activeEditingQueueItemId);
            }
            callbacks.onSuccess(result);
          }, callbacks.onError);
        },
        thread:
          side.kind === "thread"
            ? {
                botChatId: side.botChatId,
                open: (threadId, name) => {
                  openAskedThread({
                    taskId: epicId,
                    chatId: threadId,
                    hostId,
                    ownerUserId: profile.userId,
                    name,
                  });
                },
                openCreated: (threadId, name) => {
                  openForkedThread({
                    taskId: epicId,
                    chatId: threadId,
                    hostId,
                    ownerUserId: profile.userId,
                    name,
                  });
                },
              }
            : null,
        onHistoryUnavailable: (reason) => {
          toast(
            reason === "no-checkpoint"
              ? `This ${chatNoun(chatKind)} hasn't replied yet, so the side conversation starts without its history.`
              : "This host can't fork conversation history yet, so the side conversation starts without it.",
          );
        },
      });
      if (started === null) {
        toast.error("Couldn't start the side conversation. Try again.");
        return false;
      }
      sideChatCancelsRef.current.add(started.cancel);
      // End a queue edit now, so a delayed create cannot clear a later one; a
      // create that fails leaves the queued message itself in place.
      if (activeEditingQueueItemId !== null) {
        dispatchUi({ type: "endQueueEdit" });
      }
      // The composer keeps the question until the side chat is made.
      sideChatOutRef.current = true;
      return started.created.then((created) => {
        sideChatOutRef.current = false;
        return created;
      });
    },
    [
      hostId,
      activeEditingQueueItemId,
      chatActions,
      chatKind,
      createSideChat,
      epicId,
      dispatchUi,
      chatId,
      profile,
      queueEditWorkspace,
      chat?.title,
      chat?.userId,
      worktreeBinding,
      viewTabId,
      startAsleepSandbox,
    ],
  );
}

// eslint-disable-next-line complexity
function useChatTileSessionViewModel(
  props: ChatTileSessionViewBodyProps,
  composerHighlightBlockId: string | null,
  composerHighlightGeneration: number,
) {
  const { handle, node, viewTabId, tileId, isActive, currentEpicId } = props;
  const { drawnTurn, shownOnce } = props;
  const isCopy = !props.isLiveSession;
  // The chat's own host, which a published copy names apart from the host
  // serving it: its row there says its kind, and its reasons are that host's.
  const viewModelHostId = useTabHostId();
  const titleOwner = props.titleOwner ?? {
    ownerUserId: props.cloudChat?.identity.ownerUserId ?? null,
    withheld: false,
  };
  const profile = useAuthStore((state) => state.profile);
  const openingChat = useMemo<OpeningChat>(
    () => ({
      userId: profile?.userId ?? null,
      hostId: viewModelHostId,
      epicId: currentEpicId,
      chatId: node.id,
    }),
    [currentEpicId, node.id, profile?.userId, viewModelHostId],
  );
  const opening = useChatTileOpening(openingChat, !isCopy);
  const captureOpeningPress = useOpeningPress(openingChat, isActive);
  const heldOpening = useInitialChatHandoffStore((state) =>
    openingStopFor(state, openingChat),
  );
  const handoffSeed = useInitialChatHandoffStore((state) =>
    localOpeningSeed(state, openingChat),
  );
  // The handoff can be consumed by a preparing delivery before the host
  // publishes the turn ID. Retain only the address of this tile's first Send.
  const [firstSeed] = useState(() =>
    handoffSeed
      ? {
          userId: handoffSeed.userId,
          chatId: handoffSeed.chatId,
          hostId: handoffSeed.hostId,
          epicId: handoffSeed.epicId,
          opensNewTask: handoffSeed.opensNewTask,
          key: handoffSeed.key,
          messageId: handoffSeed.messageId,
          clientActionId: handoffSeed.clientActionId,
        }
      : null,
  );
  const seed =
    handoffSeed ??
    (firstSeed &&
    firstSeed.hostId === openingChat.hostId &&
    firstSeed.epicId === openingChat.epicId &&
    firstSeed.chatId === openingChat.chatId &&
    firstSeed.userId === openingChat.userId
      ? firstSeed
      : null);
  useLayoutEffect(() => {
    if (
      heldOpening &&
      !isCopy &&
      (handle.servingHostId ?? openingChat.hostId) === openingChat.hostId
    )
      handle.store.getState().adoptOpeningStop(heldOpening);
  }, [handle, heldOpening, isCopy, openingChat.hostId]);
  // A new task's first message stands for its chat until that is loaded.
  const openingText = opening === null ? props.openingText : null;
  // What the tile draws the chat from. What acts on the chat reads the session
  // itself, which holds nothing before its host says that it may be opened.
  const drawnSession = useDrawnSession(handle.store, openingText);
  const sessionLoaded = useStore(handle.store, (s) => s.snapshotLoaded);
  const ownerCheckedTitle = useOwnerCheckedLiveChatTitle(node.id, titleOwner);
  // Before this tile's own read matched, only its saved name: the drawn row's.
  const projectedChatTitle = titleOwner.withheld
    ? node.name
    : ownerCheckedTitle;
  const chatHostId = props.ownerHostId ?? viewModelHostId;
  const sessionOwner = useStore(
    drawnSession,
    (s) => s.access?.ownerUserId ?? null,
  );
  const sourceOwnerUserId = chatTileOwnerUserId(props) ?? sessionOwner;
  const qualifiedRecord = useCloneSourceProjection({
    epicId: currentEpicId,
    chatId: node.id,
    sourceHostId: chatHostId,
    sourceOwnerUserId,
  });
  const unqualifiedKind = useChatTitleKind(
    sourceOwnerUserId === null ? node.id : null,
  );
  const qualifiedKind = useChatTitleKindForProjection(qualifiedRecord);
  const chatKind = sourceOwnerUserId === null ? unqualifiedKind : qualifiedKind;
  // The fork's parent reads the row `chatKind` reads, and the cloud list when
  // there is none: the list that admits a live tile opened with no record.
  const byIdRecord = useMaybeEpicStore<ChatProjection | null>(
    (s) =>
      sourceOwnerUserId === null && Object.hasOwn(s.chats.byId, node.id)
        ? s.chats.byId[node.id]
        : null,
    null,
  );
  const projectedRecord =
    sourceOwnerUserId === null ? byIdRecord : qualifiedRecord;
  const forkCloudChatsClient = useTabHostClient();
  const forkCloudChats = useCloudChatList({
    client: forkCloudChatsClient,
    taskId: currentEpicId,
    enabled: projectedRecord === null,
  });
  const sessionSaysThread = useStore(
    handle.store,
    (s) => effectiveChatRole(s).kind === "thread",
  );
  // A chat whose STATED kind is agent takes no person's message, from anyone
  // and switches in place when the record is labelled. A chat of
  // the same id on another host is not this chat.
  const laneHostId = useEpicSessionHostId();
  const openEpic = useMaybeOpenEpicHandle();
  const accessVerdict = useStore(drawnSession, effectiveChatAccessVerdict);
  const connectionAccessVerdict = useStore(
    handle.store,
    connectionChatAccessVerdict,
  );
  // A moving task is read-only: the same closed input, with its own reason.
  const taskMoving = useTaskMoveFreeze(currentEpicId) !== null;
  const closedInput = useMemo(
    () =>
      closedInputForTask(taskMoving, accessVerdict, {
        hostId: chatHostId,
        onLaneHost: chatHostId === laneHostId,
      }),
    [accessVerdict, chatHostId, laneHostId, taskMoving],
  );
  const readOnlyReason = closedInput.reason;
  const retraction = useEpicChatRetraction(
    readOnlyReason === "unchecked" ? node.id : null,
    chatHostId,
    sourceOwnerUserId,
  );
  const inputClosed = closedInput.closed;
  // Read live: a send that waits for its files outlives the draw it began in.
  const taskMovingNow = useCallback(
    (): boolean =>
      useTaskMoveDialogStore.getState().frozenTasks.has(currentEpicId),
    [currentEpicId],
  );
  const closedInputNow = useCallback(() => {
    const verdictNow = effectiveChatAccessVerdict(handle.store.getState());
    return {
      verdict: verdictNow,
      decision: closedInputForTask(taskMovingNow(), verdictNow, {
        hostId: chatHostId,
        onLaneHost:
          openEpic !== null &&
          chatHostId === getEpicSessionHandleHostId(openEpic),
      }),
    };
  }, [chatHostId, handle, openEpic, taskMovingNow]);
  const personWriteBlockedNow = useCallback(
    (): boolean =>
      taskMovingNow() ||
      effectiveChatAccessVerdict(handle.store.getState()).kind !== "allowed",
    [handle, taskMovingNow],
  );
  const personWriteRefusal = useCallback((): string | null => {
    const current = closedInputNow();
    return personWriteRefusalNotice(
      current.verdict,
      current.decision.reason,
      chatKind,
    );
  }, [closedInputNow, chatKind]);
  const restoreReadOnlyNotice = useMemo(
    () =>
      inputClosed
        ? personWriteRefusalNotice(accessVerdict, readOnlyReason, chatKind)
        : null,
    [accessVerdict, chatKind, inputClosed, readOnlyReason],
  );
  // What the message box draws by: kept while the task is behind the screen.
  const composerFocused = chatTileCatalogActivity(
    useHeldPaneFocused(),
    useTabBodySelected(),
    isActive,
  );
  // Whether the person attends to this surface, for the child agents whose
  // cards the tile's bar draws. An external store, so that a change of focus
  // draws the bar and not the tile.
  const surfaceAttention = useMemo(
    () => createChatSurfaceAttention(viewTabId),
    [viewTabId],
  );
  const [uiState, dispatchUi] = useReducer(
    chatTileUiReducer,
    undefined,
    createInitialChatTileUiState,
  );
  const [forkTarget, setForkTarget] = useState<ChatForkDialogTarget | null>(
    null,
  );
  const [prevForkNodeId, setPrevForkNodeId] = useState(node.id);
  if (node.id !== prevForkNodeId) {
    setPrevForkNodeId(node.id);
    setForkTarget(null);
  }
  const replaceDraftContent = useComposerDraftStore(
    (state) => state.replaceDraft,
  );
  const clearDraftContent = useComposerDraftStore((state) => state.clearDraft);
  const defaultPermission = useSettingsStore(
    (state) => state.defaultPermission,
  );
  const defaultSelection = useSettingsStore((state) => state.defaultSelection);
  const defaultReasoning = useSettingsStore((state) => state.defaultReasoning);
  const defaultServiceTier = useSettingsStore(
    (state) => state.defaultServiceTier,
  );
  const defaultRunSettings = useMemo(
    () =>
      buildChatRunSettings({
        selection: defaultSelection,
        permission: defaultPermission,
        reasoning: defaultReasoning,
        serviceTier: defaultServiceTier,
        ultracode: false,
      }),
    [defaultPermission, defaultReasoning, defaultServiceTier, defaultSelection],
  );
  const activeHostId = useTabHostId();
  const currentUserId = profile?.userId ?? null;
  // The `/btw` side chat's create, on this tab's own host client: the fork is
  // bound to the source's host for life, like the source itself.
  const { mutateAsync: createSideChat } = useEpicCreateChatForHost();
  const localSnapshotClearMarker = useLocalSnapshotClearStore((store) =>
    localSnapshotsClearedAt(
      store.clearedAtByScope,
      currentUserId,
      activeHostId,
    ),
  );
  const collaborators = useCachedCollaborators(currentEpicId);
  // Label-only, cache-only projection: this tile's own composer (which fetches
  // the TAB host's catalog) owns the fetch; this reads that host-keyed cache
  // (never fetches) so ANY visible transcript — including a restored
  // terminal-focused split with an inactive chat and no live catalog publisher
  // — renders friendly model/reasoning labels immediately, and a host/user
  // switch re-keys the queries and swaps labels. Followed from the first time
  // the tile is on screen on, so a return draws none of its rows again.
  //
  // ONE slot, the tab host's - never layered over the default host's. This
  // transcript describes turns that ran on the TAB host, so a slug that host
  // does not advertise must degrade to the raw slug rather than borrow a label
  // (or a reasoning-effort label, which is version-specific) from a host that
  // never served the turn. Labels appear as that host's per-harness slots
  // warm: this tile's own composer warms its selected harness on mount, and
  // its picker warms whatever the user browses. The catalog fan-out itself is
  // `"cached-only"`.
  const tabHostCatalogClient = useTabHostClient();
  const tabModelCatalog = useGuiHarnessCatalogForClient(
    tabHostCatalogClient,
    null,
    { enabled: false, subscribed: shownOnce, modelsFetch: "cached-only" },
  );
  const displayCatalog = tabModelCatalog.harnesses;
  const { modelLabels, modelReasoningLabels, modelServiceTierLabels } = useMemo(
    () => getModelLabelIndex(displayCatalog),
    [displayCatalog],
  );
  const handoffScope = useMemo<InitialChatHandoffScope>(
    () => ({
      hostId: activeHostId,
      userId: profile?.userId ?? null,
      epicId: currentEpicId,
    }),
    [activeHostId, currentEpicId, profile?.userId],
  );
  // The handoff state is owned by `useInitialChatHandoffDriver` below;
  // this component does not subscribe to the handoff store to avoid
  // re-rendering the entire tile whenever the handoff transitions.
  const state = useStore(
    drawnSession,
    useShallow((s) => ({
      connectionStatus: s.connectionStatus,
      connectionEpoch: s.connectionEpoch,
      awaitingComputerAccess: s.isAwaitingComputerAccess(),
      pendingResume: s.pendingResume,
      fatalClose: s.fatalClose,
      snapshotLoaded: s.snapshotLoaded,
      // Written only while `snapshotLoaded` is false and cleared by the
      // snapshot, so a loaded tile's renders never move with it.
      preSnapshotRetries: s.preSnapshotRetries,
      chat: s.chat,
      access: s.access,
      accessVerdict: s.accessVerdict,
      accessVerdictEpoch: s.accessVerdictEpoch,
      subscriberMayAct: s.subscriberMayAct,
      queue: s.queue,
      messageDelivery: s.messageDelivery,
      restoringWithdrawnMessageId: s.restoringWithdrawnMessageId,
      restoringWithdrawnOrigin: s.restoringWithdrawnOrigin,
      runStatus: s.runStatus,
      activeTurn: s.activeTurn,
      steerProtocolSupported: s.steerProtocolSupported,
      autoPermissionModeProtocolSupported:
        s.autoPermissionModeProtocolSupported,
      ultracodeProtocolSupported: s.ultracodeProtocolSupported,
      queuedWorktreeIntentProtocolSupported:
        s.queuedWorktreeIntentProtocolSupported,
      draftBlobBridgeSupported: s.draftBlobBridgeSupported,
      interviewDeliveryRetryProtocolSupported:
        s.interviewDeliveryRetryProtocolSupported,
      turnInProgress: s.turnInProgress,
      pendingApprovals: s.pendingApprovals,
      pendingFileEditApprovals: s.pendingFileEditApprovals,
      pendingInterviews: s.pendingInterviews,
      accumulatedFileChanges: s.accumulatedFileChanges,
      accumulatedFileChangeSummaries: s.accumulatedFileChangeSummaries,
      accumulatedSummaryGenerationSeated: s.accumulatedSummaryGenerationSeated,
      accumulatedSummaryAssemblyStarted: s.accumulatedSummaryAssemblyStarted,
      accumulatedFileChangeCount: s.accumulatedFileChangeCount,
      backgroundItems: s.backgroundItems,
      codexGoal: s.codexGoal,
      // Both change only when a traversal transitions - a handful of times per
      // failure, against `backgroundItems`' every background event - so they
      // ride this slice rather than earning a second subscription path.
      pendingFallback: s.pendingFallback,
      pendingReturn: s.pendingReturn,
      pendingBackgroundStops: s.pendingBackgroundStops,
      pendingBackgroundStopAll: s.pendingBackgroundStopAll,
      pendingBackgroundSessionStop: s.pendingBackgroundSessionStop,
      restore: s.restore,
      pendingActions: s.pendingActions,
      hashOnlyRecoveries: s.hashOnlyRecoveries,
      unconfirmedSendActionIds: s.unconfirmedSendActionIds,
      acceptedActions: s.acceptedActions,
      pendingUserMessages: s.pendingUserMessages,
      pendingTurn: s.pendingTurn,
      queueTurnContinuity: s.queueTurnContinuity,
      heldStop: s.heldStop,
      lastAcceptedStopId: s.lastAcceptedStopId,
      currentComposerSettings: s.currentComposerSettings,
      worktreeBinding: s.worktreeBinding,
      missingWorktreePaths: s.missingWorktreePaths,
      refreshMissingWorktreePaths: s.refreshMissingWorktreePaths,
    })),
  );
  // The chat's host still asks: the message box and the presses in the tile
  // wait for its answer, also while the tile is hidden.
  const asksAccess = state.snapshotLoaded && !sessionLoaded;
  const isAccessRefused = useStore(handle.store, isAskedWhyRefused);
  const onAccessRefused = useCallback(
    (listener: () => void) =>
      handle.store.subscribe((session, before) => {
        if (
          isAskedWhyRefused(session)
            ? !isAskedWhyRefused(before)
            : before.openingTranscript !== null &&
              session.openingTranscript === null &&
              !session.snapshotLoaded
        )
          listener();
      }),
    [handle.store],
  );
  // A writable chat can arrive before the task projects its first bot.
  // Until dispatch, an empty snapshot cannot take over the opening turn.
  // A refusal the task contradicts is a wait too: the first message stays.
  const refusalUnsettled = useChatRefusalUnsettled(state.fatalClose);
  const drawsOpening =
    opening !== null &&
    sessionDrawsOpening(
      refusalUnsettled ? { ...state, fatalClose: null } : state,
      opening.awaitingDispatch,
    );
  const ownTranscript = transcriptWithCarriedMove(
    props.sessionTranscript,
    state.fatalClose,
    props.carriedMoveTranscript,
  );
  const transcript = sessionWithOpening(ownTranscript, openingText);
  // The chat's own first snapshot has not come: its rows are here to be read.
  const drawsOpeningText = transcript !== ownTranscript;
  // Rows that stood in for the session's own keep the list on screen.
  const opensLoaded = useDrawnOnce(
    handle,
    props.opensLoaded || drawsOpening || transcript !== props.sessionTranscript,
    !transcript.snapshotLoaded,
  );
  // Read live, hidden or not: the queue projection decides which queued prompt
  // an open queue edit still names, and the composer's signed-out defaults
  // apply only to a chat with no rows yet.
  const sends = transcriptSendSource(
    handle.store,
    props.sendSession,
    useStore(props.sendSession, (s) => !!s.transcriptWindow.turns),
  );
  const drainingQueueItems = useStore(sends, (s) => s.drainingQueueItems);
  const directRows = useStore(
    sends === handle.store ? drawnSession : sends,
    useShallow(transcriptPendingRows),
  );
  const userMessageIds = useStore(sends, useShallow(selectUserMessageIds));
  useRetiredSentDraft(openingChat, userMessageIds);
  const transcriptEmpty = useStore(drawnSession, selectTranscriptEmpty);
  // An added bot whose own live session loads empty never showed the fixed
  // greeting it was recorded with, in either view: none is drawn above the
  // first message it is later sent. A published copy only reads.
  const loadedEmptyLive = !isCopy && state.snapshotLoaded && transcriptEmpty;
  useEffect(() => {
    if (loadedEmptyLive) markEmptyBotUngreeted(currentEpicId, node.id);
  }, [currentEpicId, loadedEmptyLive, node.id]);
  const projectedQueue = useMemo(
    () =>
      transcriptQueue(
        {
          queue: state.queue,
          drainingQueueItems,
          pendingActions: state.pendingActions,
          acceptedActions: state.acceptedActions,
        },
        userMessageIds.map((messageId) => ({ role: "user", messageId })),
      ),
    [
      state.acceptedActions,
      userMessageIds,
      state.pendingActions,
      state.queue,
      drainingQueueItems,
    ],
  );
  // Switching views changes where pending sends appear without changing delivery.
  const steerByDefault = useCourierChatSkin(node.id);
  const courierChat = useIsCourierChat(node.id);
  const viewPending = useChatViewPending(node.id, courierChat);
  const isOthersChat =
    sourceOwnerUserId !== null && sourceOwnerUserId !== profile?.userId;
  const heldForList = useTranscriptHeldForList({
    chatId: node.id,
    // The task lists only the viewer's own chats. What says how to draw
    // another's is waited for above (`statedChatAwaited`).
    pending:
      viewPending && !isCopy && (chatHostId === laneHostId || !isOthersChat),
    loaded: sessionLoaded || transcript.snapshotLoaded,
    onTaskHost: chatHostId === laneHostId,
  });
  // A whole legacy transcript has no event lines to receive these messages.
  const { historyState } = useDrawnOldHistory(node.id, steerByDefault);
  const foldServiceMessages = steerByDefault && historyState !== "unfolded";
  const queueSplit = useMemo(() => {
    const split = splitWaitingPersonSends(projectedQueue, steerByDefault);
    if (!steerByDefault || foldServiceMessages) return split;
    return {
      ...split,
      waiting: split.waiting.filter((item) => !isWaitingServiceMessage(item)),
    };
  }, [projectedQueue, steerByDefault, foldServiceMessages]);
  // A new task's follow-ups wait in the same split as a running chat's sends,
  // under ids no host knows, until the chat's own queue holds each.
  const openingFollowUps = useKeptOpeningFollowUps(
    opening?.rows.followUps ?? NO_OPENING_FOLLOW_UPS,
    state,
    userMessageIds,
  );
  const openingQueue = useMemo(
    () => openingQueueItems(openingFollowUps, steerByDefault),
    [openingFollowUps, steerByDefault],
  );
  const panelQueue = useMemo(
    () => queueWithOpeningFollowUps(queueSplit.panel, openingQueue),
    [openingQueue, queueSplit.panel],
  );
  // The optimistic chat row yields to any host queue item for the same
  // prompt, and to its copy while it drains.
  const queuedPromptIds = useMemo(
    () =>
      localSendHiddenPromptIds({
        queue: state.queue,
        drainingQueueItems,
      }),
    [state.queue, drainingQueueItems],
  );
  // A follow-up's transcript rows yield to its row in the panel the same way.
  const transcriptQueuedIds = useMemo(
    () =>
      new Set([
        ...queuedPromptIds,
        ...openingQueue.map((item) => item.messageId),
      ]),
    [openingQueue, queuedPromptIds],
  );
  const unansweredSendIds = useMemo(
    () => unansweredActionIds(state.pendingActions, state.hashOnlyRecoveries),
    [state.pendingActions, state.hashOnlyRecoveries],
  );
  const chatWorktreeStagingKeyId = useMemo(
    () =>
      worktreeStagingKeyString({
        surface: "owner",
        hostId: viewModelHostId,
        epicId: currentEpicId,
        ownerKind: "chat",
        ownerId: node.id,
      }),
    [currentEpicId, node.id, viewModelHostId],
  );
  const stagedChatWorktreeIntent = useWorktreeIntentStagingStore(
    (s) => s.intentByKey[chatWorktreeStagingKeyId],
  );
  const consumedWorktreeIntentClientActionId = useWorktreeIntentStagingStore(
    (s) =>
      s.consumedForDispatchByKey[chatWorktreeStagingKeyId]?.clientActionId ??
      null,
  );
  const dispatchedChatWorktreeIntent = dispatchedWorktreeIntentForDisplay(
    state.pendingActions,
    state.acceptedActions,
    consumedWorktreeIntentClientActionId,
  );
  const seededChatWorktreeIntent = useMemo(
    () =>
      seededWorktreeIntentForDisplay(
        state.messageDelivery,
        state.worktreeBinding,
      ),
    [state.messageDelivery, state.worktreeBinding],
  );
  const inFlightChatWorktreeIntent = useMemo(
    () =>
      mergeWorktreeIntentsForDisplay(
        seededChatWorktreeIntent?.intent ?? null,
        dispatchedChatWorktreeIntent,
      ),
    [seededChatWorktreeIntent, dispatchedChatWorktreeIntent],
  );
  const failedChatWorktreePaths = useMemo(
    () =>
      failedWorktreePathsForDisplay(
        seededChatWorktreeIntent,
        dispatchedChatWorktreeIntent,
      ),
    [seededChatWorktreeIntent, dispatchedChatWorktreeIntent],
  );
  const stagedChatWorkspacePaths = useMemo<ReadonlySet<string>>(() => {
    if (stagedChatWorktreeIntent === undefined) {
      return EMPTY_WORKSPACE_PATH_SET;
    }
    return new Set(
      stagedChatWorktreeIntent.entries.map((entry) => entry.workspacePath),
    );
  }, [stagedChatWorktreeIntent]);
  // Only a prompt item can be loaded into the composer for editing, so narrow
  // here rather than at each consumer: this feeds the composer's settings seed
  // and its remount key, neither of which a content-free managed-command item
  // could supply.
  const editingQueueItem = useEditedQueueItem(
    projectedQueue.items,
    uiState.editingQueueItemId,
    handle.servingHostId === POOL_HOST_ID,
  );
  const activeEditingQueueItemId = editingQueueItem?.queueItemId ?? null;
  const activeEditingMessageId = editingQueueItem?.messageId ?? null;
  const queueEditWorkspace = useQueueEditWorkspace({
    hostId: viewModelHostId,
    epicId: currentEpicId,
    chatId: node.id,
    edit:
      activeEditingQueueItemId === null || uiState.queueEditSessionId === null
        ? null
        : {
            queueItemId: activeEditingQueueItemId,
            sessionId: uiState.queueEditSessionId,
          },
    rowWorktreeIntent: editingQueueItem?.worktreeIntent ?? null,
    seeded: seededChatWorktreeIntent,
    binding: state.worktreeBinding,
    carriesWorktreeIntent: state.queuedWorktreeIntentProtocolSupported,
    missingWorktreePaths: state.missingWorktreePaths,
  });
  // While a queued message is edited, Save is gated on THAT message's folders,
  // the ones the picker shows, not on what the chat's next send would use.
  const chatMissingPaths = effectiveMissingWorktreePaths(
    state.missingWorktreePaths,
    stagedChatWorkspacePaths,
  );
  const effectiveMissingPaths =
    queueEditWorkspace === null
      ? chatMissingPaths
      : queueEditWorkspace.missingWorktreePaths;
  const refreshMissingWorktreePaths = state.refreshMissingWorktreePaths;
  const clearMissingPathsAfterBindingCommit = useCallback(
    (changedWorkspacePaths: ReadonlyArray<string>): void => {
      if (changedWorkspacePaths.length === 0) return;
      const changedPathSet = new Set(changedWorkspacePaths);
      refreshMissingWorktreePaths((current) =>
        current.filter((workspacePath) => !changedPathSet.has(workspacePath)),
      );
    },
    [refreshMissingWorktreePaths],
  );

  // A chat's mention roots are its own working directories, taken from the
  // per-device worktree binding (the source the host workspace selector
  // renders). The epic snapshot's workspace folders are a separate,
  // epic-level set that can be empty even when the chat is bound to a folder.
  const mentionRoots = useMemo(
    () => mentionRootsFromWorktreeBinding(state.worktreeBinding),
    [state.worktreeBinding],
  );
  // Composer-scoped roots: the staged worktree intent layers over the binding
  // (`stagedEntry ?? bindingEntry`), matching what the send path will
  // materialize. Next-message surfaces - the composer's mention search and
  // slash-command discovery (outside a queued message's edit, see below), and
  // the inline-edit composer whose resend also carries the staged intent -
  // read these, so a staged replacement stops discovery from probing the
  // superseded (possibly deleted) worktree path.
  // History-scoped link resolution below intentionally stays on the committed
  // binding: existing messages ran in the old workspace.
  const nextSendMentionRoots = useMemo(
    () =>
      mentionRootsFromWorktreeBindingAndIntent(
        state.worktreeBinding,
        stagedChatWorktreeIntent ?? null,
      ),
    [state.worktreeBinding, stagedChatWorktreeIntent],
  );
  // While a queued message is edited the composer holds THAT message, so its
  // discovery follows that message's own folders, as the chat's next send
  // follows its staged pick. The inline edit of a sent message resends with
  // the chat's staged pick and keeps the roots above.
  const composerWorktreeIntent =
    queueEditWorkspace === null
      ? (stagedChatWorktreeIntent ?? null)
      : queueEditWorkspace.worktreeIntent;
  const composerMentionRoots = useMemo(
    () =>
      mentionRootsFromWorktreeBindingAndIntent(
        state.worktreeBinding,
        composerWorktreeIntent,
      ),
    [state.worktreeBinding, composerWorktreeIntent],
  );
  // The folder alias routes are read in for the run the composer's message
  // starts, from the same choice as the composer's roots.
  const composerRunWorkingDirectory = useMemo(
    () =>
      runDirectoryFromWorktreeBindingAndIntent(
        state.worktreeBinding,
        composerWorktreeIntent,
      ),
    [state.worktreeBinding, composerWorktreeIntent],
  );
  const isFolderlessWorkspace = worktreeBindingIsFolderless(
    state.worktreeBinding,
  );
  // Roots that markdown link resolution (the chat link policy) resolves
  // relative assistant links against. In inherited workspace mode, an empty
  // binding falls back to the Epic folders. Explicit folderless mode disables
  // that fallback so workspace file/folder links don't resolve through unrelated
  // global roots.
  const linkResolutionRoots = useWorkspaceMentionRoots(
    mentionRoots,
    !isFolderlessWorkspace,
    activeHostId,
  );
  // The roots the tile's own send paths - next steps, a sent message's inline
  // edit - find their slash commands under. They send to the chat's next-send
  // folders, so they read those, resolved with the same fallback flag
  // `ChatComposerImpl` applies to `composerMentionRoots`. Outside a queued
  // message's edit the two are equal, so the action catalog lands on the SAME
  // `agent.gui.listCommands`
  // cache entry the composer already warmed instead of opening a second one
  // with a different (and, on a folder-fallback chat, narrower) working
  // directory set.
  const resolvedNextSendMentionRoots = useWorkspaceMentionRoots(
    nextSendMentionRoots,
    !isFolderlessWorkspace,
    activeHostId,
  );
  // The composer is runnable when the chat carries its own folder binding OR
  // when the epic has at least one workspace folder (the chat then runs local
  // against it). The workspace selector itself stays owner-scoped to the
  // chat's binding so sibling chat folders do not appear in this chip.
  const { workspaceAvailability, inheritedFolder } =
    useChatWorkspaceAvailability({
      isCopy,
      resting: props.restingSandbox !== undefined,
      dropped: props.evictedSend?.served,
      opening: drawsOpening,
      currentEpicId,
      worktreeBinding: state.worktreeBinding,
      snapshotLoaded: state.snapshotLoaded,
      missingWorktreePaths: effectiveMissingPaths,
    });
  // The tile's own sends act on the serving host: its commands are followed,
  // and `ChatTileOnScreen` asks for them.
  const ownSends = actsOnServingHost({
    isCopy,
    readOnlyNotice: props.readOnlyNotice,
  });
  const followsCommands = ownSends && shownOnce;
  const modelDisplay = useMemo(
    () => ({ modelLabels, modelReasoningLabels, modelServiceTierLabels }),
    [modelLabels, modelReasoningLabels, modelServiceTierLabels],
  );
  const resolveRunProfileLabel = useFollowedFallbackProfileLabels(
    tabHostCatalogClient,
    shownOnce,
  );
  const identifyPerson = usePersonIdentityResolver();
  const renderedDisplayContext = useMemo(
    () => ({
      ...renderedMessagesDisplayContext(
        { ...modelDisplay, profile, collaborators },
        identifyPerson,
        resolveRunProfileLabel,
      ),
      modelDisplay,
    }),
    [
      modelDisplay,
      profile,
      collaborators,
      identifyPerson,
      resolveRunProfileLabel,
    ],
  );
  // Read from the full store: its effective activity includes the handoff
  // carry, even before the next host turn is named.
  const hasTurnActivity =
    useStore(
      drawnSession,
      (session) => chatActivityIndicator(session) === "turn",
    ) || drawsOpening;
  const activeTurnId = state.activeTurn?.turnId ?? null;
  // The host's run status is narrowed to actual turn work, then augmented
  // with the local send and the composer's queue-drain continuity.
  const activeTurnStatus = composerTurnStatus(state.runStatus);
  // Several consumers below (the row indicator, the composer Stop/Send
  // toggle, restore gating) need a narrower question than the label above:
  // `runStatus` also reads "running" while a queued item is pending or
  // visible background work outlives the turn (Bash `run_in_background` / a
  // subagent / Monitor) - neither of which corresponds to an active turn
  // they can act on or attribute an indicator to. See
  // `resolvedTurnStatus`'s doc comment for the exact derivation.
  const turnStatus = resolvedTurnStatus(state, activeTurnStatus);
  const composerActiveTurnStatus =
    turnStatus ??
    (drawsOpening ||
    (seed &&
      state.messageDelivery?.messageId === seed.messageId &&
      (state.messageDelivery.state.phase === "pending" ||
        state.messageDelivery.state.phase === "preparing"))
      ? "running"
      : null);
  const workingRowStatus = resolvedTurnStatus(
    { ...state, queueTurnContinuity: false },
    activeTurnStatus,
  );
  // A parked message reads as any send on its way. Handing it to the session
  // swaps this row for the store's own in one commit.
  const parkedEvictedSends = props.evictedSend?.parked;
  const offers = useUnsentMessages({
    state,
    userId: profile?.userId ?? null,
    epicId: currentEpicId,
    chatId: node.id,
  });
  const unsentMessages = useMemo(
    () =>
      parkedEvictedSends?.length
        ? offers.filter(
            (offer) =>
              !parkedEvictedSends.some(
                ({ row }) => row.messageId === offer.messageId,
              ),
          )
        : offers,
    [offers, parkedEvictedSends],
  );
  const pendingUserMessages = useMemo(() => {
    const pending = pendingRowsWithParked(
      directRows,
      parkedEvictedSends,
      profile?.userId,
    );
    return unsentMessages.length === 0
      ? pending
      : [...unsentMessages.map(unsentMessageRow), ...pending];
  }, [parkedEvictedSends, profile?.userId, directRows, unsentMessages]);
  const setupCardWindows = useMemo(
    () =>
      setupCardWindowsWithOwnedEvents(
        transcript.transcriptDerived?.setupCardWindows ??
          EMPTY_SETUP_CARD_WINDOWS,
        node.id,
        {
          spans: transcript.transcriptWindow.spans,
          staleSpans: transcript.transcriptWindow.staleSpans,
          snapshotProvisionalEventIds:
            transcript.transcriptWindow.snapshotProvisionalEventIds,
        },
      ),
    [
      transcript.transcriptDerived,
      node.id,
      transcript.transcriptWindow.spans,
      transcript.transcriptWindow.staleSpans,
      transcript.transcriptWindow.snapshotProvisionalEventIds,
    ],
  );
  const restoringWithdrawnDelivery = useMemo(() => {
    const delivery = state.messageDelivery;
    if (
      delivery === null ||
      state.restoringWithdrawnMessageId !== delivery.messageId ||
      delivery.state.phase !== "withdrawn" ||
      delivery.state.restore === null
    ) {
      return null;
    }
    const origin =
      state.restoringWithdrawnOrigin?.messageId === delivery.messageId
        ? state.restoringWithdrawnOrigin
        : null;
    return {
      messageId: delivery.messageId,
      content: delivery.state.restore.content,
      ...(origin === null
        ? {}
        : {
            timestamp: origin.timestamp,
            sender: origin.sender,
            attachments: origin.attachments,
            browserAnnotations: origin.browserAnnotations,
            settings: origin.settings,
          }),
    };
  }, [
    state.messageDelivery,
    state.restoringWithdrawnMessageId,
    state.restoringWithdrawnOrigin,
  ]);
  // Focused can omit a whole settled turn. Only watch Detailed's index
  // when that could leave a promise on screen. Never open it for this.
  const focused = transcript.transcriptWindow.focused !== null;
  const checkContinuation = useMemo(
    () =>
      focused &&
      activeTurnId === null &&
      lastTurnPromisesContinuation(transcript.messages),
    [focused, activeTurnId, transcript.messages],
  );
  const detailedSkeleton = useStore(
    handle.transcripts?.storeOf("detailed") ?? handle.store,
    (session) =>
      checkContinuation && session.transcriptWindow.focused === null
        ? session.transcriptWindow.skeleton
        : undefined,
  );
  const liveAssistantMessage = useFocusedLiveMessage(
    transcript.liveAssistantMessage,
    props.courierSkin,
  );
  const renderedMessages = useRenderedMessages(
    {
      ...recordProjection(transcript.transcriptWindow, props.courierSkin),
      messages: transcript.messages,
      events: transcript.events,
      // Published in the same `set` as `messages`, so the rows and what they
      // render WITH can never be a frame apart - see `row-context.ts`.
      rowContext: transcript.transcriptRowContext,
      skeleton: transcript.transcriptWindow.skeleton,
      latestForkable: checkContinuation
        ? (transcript.transcriptDerived?.latestForkableAssistantMessageId ??
          null)
        : null,
      detailedSkeleton,
      setupCardWindows,
      pendingUserMessages,
      reconnectOrder: props.evictedSend?.reconnectOrder,
      pendingTurn: drawnTurn.pendingTurn,
      turnObservedAt: drawnTurn.turnObservedAt,
      queuedPromptMessageIds: transcriptQueuedIds,
      unansweredSendIds,
      waitingPersonSends: queueSplit.waiting,
      queueItems: projectedQueue.items,
      withdrawnMessageId: withdrawnMessageDeliveryId(state.messageDelivery),
      restoringWithdrawnDelivery,
      startedMessageId: startedMessageDeliveryId(state.messageDelivery),
      opening: opening?.rows ?? null,
      liveAssistantMessage,
      activeTurn: drawnTurn.activeTurn,
      pendingApprovals: drawnTurn.pendingApprovals,
      pendingRequests: drawnTurn.pendingRequests,
      pendingFileEditApprovals: drawnTurn.pendingFileEditApprovals,
      pendingInterviews: drawnTurn.pendingInterviews,
      // Narrowed, not the raw `state.runStatus`: this drives the per-row
      // "Working…"/"Stopping…" indicator, which belongs to a genuinely
      // active turn - passing the raw value synthesizes a duplicate, live
      // indicator row during background-only phase (no active turn) even
      // after the real row has already settled to its "done" footer.
      runStatus: workingRowStatus ?? "idle",
      // The raw value this time, and for the one reader that wants it: a
      // background event's card holds back its ending while the host still
      // counts the chat as working.
      chatWorking: state.runStatus !== "idle",
      // The epic scopes terminal liveness. Retry also needs the chat owner.
      // Use viewTabId to focus the terminal in the right tab.
      epicId: currentEpicId,
      ownerId: node.id,
      ownerKind: "chat",
      viewTabId,
    },
    renderedDisplayContext,
  );
  const chatSettingsSeed = state.chat?.settings ?? null;
  const computer = useHostDirectoryEntry(chatHostId);
  const modelScope = useChatModelScope({
    personalComputer:
      computer !== null &&
      isMachineHostDirectoryEntry(computer) &&
      computer.owner?.kind === "user" &&
      computer.owner.id === currentUserId,
    online: state.connectionStatus === "open",
    current: state.currentComposerSettings,
    stillAuthorized: useCallback(() => {
      const live = handle.store.getState();
      return (
        live.subscriberMayAct === true &&
        effectiveChatAccessVerdict(live).kind === "allowed" &&
        live.chat?.settings === chatSettingsSeed &&
        live.chat.userId === state.chat?.userId &&
        live.chat.hostId === chatHostId &&
        live.chat.id === node.id &&
        live.access?.canAct === true &&
        live.access.ownerUserId === live.chat.userId
      );
    }, [handle, chatSettingsSeed, state.chat?.userId, chatHostId, node.id]),
    node,
    tabId: viewTabId,
    epicId: currentEpicId,
    hostId: chatHostId,
    viewer: currentUserId,
    owner: state.chat?.userId ?? null,
    authorized:
      !isCopy &&
      !titleOwner.withheld &&
      accessVerdict.kind === "allowed" &&
      state.subscriberMayAct === true &&
      handle.userId === currentUserId &&
      handle.servingHostId === chatHostId &&
      chatHostId !== POOL_HOST_ID &&
      chatHostId === activeHostId &&
      state.chat?.hostId === chatHostId &&
      state.chat.id === node.id &&
      state.access?.canAct === true &&
      state.access.ownerUserId === state.chat.userId &&
      (titleOwner.ownerUserId === null ||
        titleOwner.ownerUserId === state.chat.userId),
    settings: chatSettingsSeed,
  });
  // Live, hidden or not: it picks the composer's seed, which a chat that loads
  // while hidden commits as its settings.
  const importedSourceProvider = useStore(
    drawnSession,
    selectImportedSourceProvider,
  );
  const initialPermissionMode = useEpicChatInitialPermissionMode(
    currentEpicId,
    state.chat?.userId ?? null,
    chatHostId,
    node.id,
  );
  const {
    composerFallbackSettingsSeed,
    initialComposerSettings,
    setEpicRunSettings,
  } = useChatTileComposerSettingsSeeds({
    currentEpicId,
    persistedChatSettings: chatSettingsSeed,
    defaultRunSettings,
    importedSourceProvider,
    initialPermissionMode,
  });
  useInitializeChatComposerSettings({
    snapshotLoaded: state.snapshotLoaded,
    currentComposerSettings: state.currentComposerSettings,
    initialSettings: initialComposerSettings,
    setCurrentComposerSettings:
      handle.store.getState().setCurrentComposerSettings,
  });

  // Read from the STORE at submit time, not from the projected boolean below.
  // The projection is a value from the last committed render and a ref of it is
  // the last committed effect; a stream transition to a non-bridging session
  // can be queued in the store while an image preparation is mid-flight, and
  // neither copy knows it yet. The send gate's whole job is to answer "can this
  // session resolve a bare hash", and only the store can answer it at the
  // moment it is asked.
  const getDraftBlobBridgeSupported = useCallback(
    () => handle.store.getState().draftBlobBridgeSupported,
    [handle.store],
  );
  const getEditCommentsSupported = useCallback(
    () => handle.store.getState().editCommentsProtocolSupported,
    [handle.store],
  );
  // Any pane's edit, not this tile's alone: the composer draft is the chat's.
  const isQueueEditOpen = useCallback(
    () => queueEditOpenForChat(viewModelHostId, currentEpicId, node.id),
    [currentEpicId, node.id, viewModelHostId],
  );
  const getQueuedSteerRestartConfirmationSupported =
    handle.store.getState().queuedSteerRestartConfirmationSupported;
  const getSteerWithOtherSettingsEndsTurn =
    handle.store.getState().steerWithOtherSettingsEndsTurn;
  // Whether this tile's composer takes a person's input now: the chat's write
  // refusal as rendered and as it stands, and no sandbox footer replacing the
  // composer.
  const sandboxFooterBlocksComposer = use(
    ChatSandboxFooterBlocksComposerContext,
  );
  const composerTakesRestore = useCallback(
    () =>
      !sandboxFooterBlocksComposer &&
      !inputClosed &&
      !closedInputNow().decision.closed,
    [closedInputNow, inputClosed, sandboxFooterBlocksComposer],
  );
  // Every restorer below writes to the same draft as the tile’s composer.
  const restoreDraftTarget = useChatRestoreDraftTarget({
    tile: {
      epicId: currentEpicId,
      chatId: node.id,
      viewTabId,
      tileInstanceId: node.instanceId,
    },
    tabHostId: viewModelHostId,
    servingHostId: handle.servingHostId,
    composerWritable: composerTakesRestore,
  });
  useLayoutEffect(
    () =>
      handle.store
        .getState()
        .bindComposerRestoreTarget(restoreDraftTarget.resolve),
    [handle.store, restoreDraftTarget],
  );
  const tabHostClient = useTabHostClient();
  const takeWritePress = useWritePress();
  const supplyMessageFiles = useSupplyMessageFiles();
  const supplyChatFiles = useCallback<ChatFilesSupply>(
    (content, press) =>
      supplyMessageFiles({
        content,
        target:
          tabHostClient === null
            ? null
            : {
                hostId: activeHostId,
                client: tabHostClient,
                epicId: currentEpicId,
                chatId: node.id,
              },
        press,
        signal: null,
        readKept: null,
      }),
    [activeHostId, currentEpicId, node.id, supplyMessageFiles, tabHostClient],
  );
  // Define getDraftBlobBridgeSupported before this handoff driver,
  // which also needs the store's answer at submit time.
  const waitingForFollowUps = useInitialChatHandoffDriver({
    handle,
    nodeId: node.id,
    draftTarget: restoreDraftTarget,
    scope: handoffScope,
    profileUserId: profile?.userId ?? null,
    getDraftBlobBridgeSupported,
    isQueueEditOpen,
    supplyFiles: supplyChatFiles,
  });
  useChatSetupFailureRestoreDriver({
    handle,
    draftTarget: restoreDraftTarget,
  });
  // The opening the host withdrew before it started (`chat.subscribe@1.15`'s
  // delivery view) comes back from the view alone, ahead of any draft - every
  // local copy of that message stands aside for it.
  useChatMessageDeliveryRestoreDriver({
    waitingForFollowUps,
    handle,
    draftTarget: restoreDraftTarget,
    profileUserId: profile?.userId ?? null,
  });
  // Ends the create-time binding-seed hold once THIS chat's worktree
  // provisioning has an outcome. A no-op for every tile whose (epic, chat) pair
  // did not register one, which is every chat but a just-created one.
  useEpicCreateSeedHoldDriver({ handle });
  // Surface the server-spawned setup terminal in the Terminals sidebar while it
  // runs - its PTY isn't created via the renderer, so nothing else refetches
  // `terminal.list`.
  useSetupTerminalListRefreshDriver({ handle });
  // Persist the setup terminal as a saved (background) canvas tab so it survives
  // a restart like a user-opened terminal, instead of vanishing (no saved tab).
  useSetupTerminalTabRegisterDriver({
    handle,
    viewTabId,
    owningTileInstanceId: node.instanceId,
  });

  // A chat is editable only by its own owner; every other user is read-only.
  // Gate on a KNOWN non-owner (access resolved AND not the owner) rather than a
  // positive `role === "viewer"` check, so any non-owner is treated as
  // read-only. During the optimistic create-flow window `access` is null
  // (unknown) - the creator owns the chat, so we must not flash a viewer banner
  // then; the real snapshot resolves the role.
  const isPoolAtRest =
    accessVerdict.kind === "refused" && accessVerdict.code === "read-only-pool";
  const accessFlags = chatTileAccessFlags(accessVerdict);
  // Owner controls (Stop, approvals, question cards, the queue, sandbox
  // actions) follow the host's answer for this subscriber. `pending` and
  // `unavailable` close only the message box: the last answer stays in
  // force, and none before the first one is no right at all.
  const ownerAnswer = ownerControlAnswer(accessVerdict, state.subscriberMayAct);
  const servedByPool = handle.servingHostId === POOL_HOST_ID;
  const canAct = chatTileCanAct(
    state.connectionStatus,
    !servedByPool && ownerAnswer === true,
    profile !== null,
  );
  const stoppingOtherDraft =
    !!heldOpening?.target.sentDraftId &&
    !!state.activeTurn &&
    state.activeTurn.userMessageId !== heldOpening.target.messageId;
  const stopAction = useMemo(
    () =>
      composerStopAction({
        pendingActions: state.pendingActions,
        heldStop:
          stoppingOtherDraft && state.heldStop?.opening === heldOpening
            ? null
            : state.heldStop,
        lastAcceptedStopId: state.lastAcceptedStopId,
        connectionEpoch: state.connectionEpoch,
      }),
    [
      stoppingOtherDraft,
      heldOpening,
      state.pendingActions,
      state.heldStop,
      state.lastAcceptedStopId,
      state.connectionEpoch,
    ],
  );
  const stopPending =
    stopAction.pendingId !== undefined ||
    (heldOpening !== undefined && !stoppingOtherDraft);
  const approvalDecisionPending = Object.values(state.pendingActions).some(
    (action) => action.action === "approvalDecision",
  );
  const turnStopBusy = stopPending || composerActiveTurnStatus === "stopping";
  // The chat can already be writable while the first send is waiting
  // for its bot record. A painted Working row alone has no turn to stop.
  const stopUnavailable = !canAct || connectionAccessVerdict.kind === "pending";
  const stoppingSeed =
    seed &&
    !isCopy &&
    !servedByPool &&
    seed.messageId &&
    seed.clientActionId &&
    openingChat.userId &&
    !accessRefusesSend(connectionAccessVerdict) &&
    state.access?.canAct !== false &&
    (!state.activeTurn ||
      (state.activeTurn.userMessageId === seed.messageId && stopUnavailable)) &&
    (drawsOpening ||
      (state.messageDelivery?.messageId === seed.messageId &&
        (state.messageDelivery.state.phase === "pending" ||
          state.messageDelivery.state.phase === "preparing")));
  const readOpeningTarget = useCallback(() => {
    if (
      !seed?.messageId ||
      !seed.clientActionId ||
      !openingChat.userId ||
      openingChat.userId !== signedInUserId(useAuthStore.getState()) ||
      handle.userId !== openingChat.userId ||
      handle.servingHostId !== openingChat.hostId
    )
      return null;
    const live = handle.store.getState();
    if (
      !stillOpeningSeed(openingChat, seed.messageId, seed.clientActionId, live)
    )
      return null;
    if (live.activeTurn && live.activeTurn.userMessageId !== seed.messageId)
      return null;
    return {
      ...openingChat,
      userId: openingChat.userId,
      ...(seed.opensNewTask ? {} : { sentDraftId: seed.key }),
      messageId: seed.messageId,
      clientActionId: seed.clientActionId,
    };
  }, [seed, openingChat, handle]);
  const requestOpeningStop = useCallback(() => {
    const target = readOpeningTarget();
    if (!target) return null;
    const stop = stopOpening(target);
    handle.store.getState().adoptOpeningStop(stop);
    return stop.id;
  }, [handle, readOpeningTarget]);
  const stopInert = drawsOpening && (stopUnavailable || turnStatus === null);
  const stopDisabled =
    turnStopBusy || (!stoppingSeed && !drawsOpening && stopUnavailable);

  const sessionChatActions = useChatActions(handle);
  const chatActions = useMemo(
    () => refusingPersonWrites(sessionChatActions, personWriteBlockedNow),
    [sessionChatActions, personWriteBlockedNow],
  );
  // Restore bytes on the chat's own host. Only that host can tell whether
  // the original hold still belongs to the repaired message.
  const repairHostId = useTabHostId();
  const repairHostClient = useTabHostClient();
  // Live, hidden or not: a hidden chat's queue waits on this repair.
  const sendFailedEvents = useStore(
    handle.store,
    useShallow(selectSendFailedEvents),
  );
  useQueuedPromptBlobRepair({
    hostId: repairHostId,
    client: repairHostClient,
    events: sendFailedEvents,
    queue: state.queue,
    canAct,
  });
  const restoreActionPending = useMemo(
    () =>
      Object.values(state.pendingActions).some(
        (action) =>
          action.action === "restoreCheckpoint" ||
          action.action === "revertFileChanges" ||
          // A revert-on-edit runs its cumulative revert under the
          // `editUserMessage` action (before the new turn starts), so include
          // it here to keep the accumulated-changes panel locked during it.
          action.action === "editUserMessage",
      ),
    [state.pendingActions],
  );
  const windowedTranscript = isWindowedTranscript(transcript);
  const accumulatedHostRows = useMemo(
    () =>
      hostAccumulatedChangeRows({
        windowed: windowedTranscript,
        changes: state.accumulatedFileChanges,
        summaries: state.accumulatedFileChangeSummaries,
      }),
    [
      state.accumulatedFileChangeSummaries,
      state.accumulatedFileChanges,
      windowedTranscript,
    ],
  );
  const accumulatedFileChanges = useAccumulatedChangeRows(
    renderedMessages,
    accumulatedHostRows,
    activeTurnId,
  );
  const undeliveredChangeCount = undeliveredHostChangeCount({
    windowed: windowedTranscript,
    hostChangeCount: state.accumulatedFileChangeCount,
    deliveredSummaryCount: state.accumulatedFileChangeSummaries.length,
  });
  // Carried BESIDE the count rather than derived from it downstream, because
  // the two answer different questions and differ in exactly the case that
  // matters. `undeliveredChangeCount` clamps at zero, so an OVERSHOOT - a
  // revert lowering the host's count while the client still holds the previous
  // summary array - reports `0`, which every gate reads as "complete".
  const accumulatedSetComplete = accumulatedSummarySetComplete({
    windowed: windowedTranscript,
    hostChangeCount: state.accumulatedFileChangeCount,
    deliveredSummaryCount: state.accumulatedFileChangeSummaries.length,
    generationSeated: state.accumulatedSummaryGenerationSeated,
    assemblyStarted: state.accumulatedSummaryAssemblyStarted,
  });
  const laterChangesUnknown = useViewBehind(
    handle.transcripts ?? null,
    props.courierSkin ? "focused" : "detailed",
  );
  const previewSupported =
    useHostMethodSchemaVersion(activeHostId, "chat.previewUndo") !== null;
  // This read must start over on every press, even for identical parameters.
  const { mutateAsync: checkUndo } = useHostMutation({
    client: tabHostClient,
    method: "chat.previewUndo",
    mapVariables: (input) => input,
    signalFor: () => AbortSignal.timeout(5000),
    options: { retry: false, networkMode: "always" },
  });
  const previewUndo = useMemo<ChatRestoreContextValue["previewUndo"]>(() => {
    if (!previewSupported || !tabHostClient) return undefined;
    return async (scope) => {
      const answer = await checkUndo({
        epicId: currentEpicId,
        chatId: node.id,
        scope,
      });
      const roots = state.worktreeBinding?.entries;
      if (roots?.length !== 1 || scope.checkpointId !== null) return answer;
      const prefix = (roots[0].worktreePath ?? roots[0].workspacePath).replace(
        /[\\/]$/,
        "",
      );
      return {
        ...answer,
        changes: answer.changes.map(({ filePath: file, artifact }) => ({
          artifact,
          filePath:
            file.startsWith(prefix + "/") || file.startsWith(prefix + "\\")
              ? file.slice(prefix.length + 1)
              : file,
        })),
      };
    };
  }, [
    previewSupported,
    checkUndo,
    tabHostClient,
    currentEpicId,
    node.id,
    state.worktreeBinding,
  ]);
  const restoreContext = useMemo(
    () => ({
      previewUndo,
      accessRole: state.access?.role ?? null,
      activeHostId,
      // Restore and revert must not conflict with a writing turn. Use
      // Stop's narrowed status so background-only work doesn't block them.
      activeTurnStatus: composerActiveTurnStatus,
      localSnapshotsClearedAt: localSnapshotClearMarker,
      restore: state.restore,
      restoreActionPending,
      laterChangesUnknown,
      readOnlyNotice: restoreReadOnlyNotice,
      restoreCheckpoint: chatActions.restoreCheckpoint,
      accumulatedFileChanges,
      undeliveredChangeCount,
      accumulatedSetComplete,
      revertFileChanges: chatActions.revertFileChanges,
    }),
    [
      previewUndo,
      accumulatedFileChanges,
      undeliveredChangeCount,
      accumulatedSetComplete,
      activeHostId,
      composerActiveTurnStatus,
      chatActions.restoreCheckpoint,
      chatActions.revertFileChanges,
      localSnapshotClearMarker,
      restoreActionPending,
      laterChangesUnknown,
      restoreReadOnlyNotice,
      state.access?.role,
      state.restore,
    ],
  );
  // Memoize: `currentSettingsForChatTile` returns a fresh object every call, so
  // without this `currentComposerSettings` churns identity every render. It feeds
  // `steerQueuedItemNow` (→ lowerQueue → composerModel), so an unstable identity
  // defeats the `ChatComposerRegion` memo and re-renders the whole composer on
  // every streamed token. Inputs are stream-stable. See RENDER_PERF_INVARIANTS.md.
  const ownComposerSettings = useMemo(
    () =>
      currentSettingsForChatTile({
        liveSettings: state.currentComposerSettings,
        editingQueueItemSettings:
          editingQueueItem === null ? null : editingQueueItem.settings,
        persistedChatSettings: state.chat?.settings ?? null,
        fallbackSettingsSeed: composerFallbackSettingsSeed,
        defaultRunSettings,
      }),
    [
      state.currentComposerSettings,
      editingQueueItem,
      state.chat?.settings,
      composerFallbackSettingsSeed,
      defaultRunSettings,
    ],
  );
  const overCopy = isCopy || servedByPool;
  const keptPicks = useChatTileKeptPicks({
    chat: { epicId: currentEpicId, chatId: node.id, hostId: chatHostId },
    own: ownComposerSettings,
    // A write to a sandbox that is going to sleep, or whose session is down,
    // may not arrive.
    keeps:
      overCopy ||
      props.restingSandbox !== undefined ||
      (props.onSandbox === true && state.connectionStatus !== "open"),
    autoLate: props.keptAutoLate === true,
    harnesses: displayCatalog,
  });
  const settingsWrites = useChatSettingsWrites({
    handle,
    epicId: currentEpicId,
    chatId: node.id,
    keptPicksChat: keptPicks.chat,
  });
  const { accountChangeRefusal } = settingsWrites;
  const currentComposerSettings = keptPicks.forSend;
  // Next steps, implement-plan and inline edits bypass the toolbar store.
  // Apply its permission clamp here too, or a retained mode like Auto
  // can be refused when the selected harness no longer supports it.
  //
  // Same three inputs the composer uses, read off what this tile already holds:
  // the row from the tab-host catalog, and the pair of proofs
  // `autoModeOfferableHere` needs (the catalog line, plus THIS chat's
  // `chat.subscribe` line from the session probe). A catalog that has not
  // answered leaves the row `null`, which `normalizePermissionMode` reads as
  // "cannot say" and passes through - the same direction the composer takes on
  // a cold load, and never a clamp invented from missing evidence.
  const tileListHarnessesLine = useHostMethodSchemaVersion(
    activeHostId,
    "agent.gui.listHarnesses",
  );
  const clampForTileSend = useCallback(
    (settings: ChatRunSettings): ChatRunSettings => {
      const row = displayCatalog.find(
        (harness) => harness.id === settings.harnessId,
      );
      const clamped = normalizePermissionMode(
        settings.permissionMode,
        row?.supportedPermissionModes ?? null,
        autoModeOfferableHere(
          tileListHarnessesLine,
          state.autoPermissionModeProtocolSupported,
        ),
      );
      // Hand back the SAME object when nothing was clamped, which is a narrower
      // claim than it looks: `useMemo` already stops a fresh object per render,
      // so this is not what keeps the memoized composer region stable across
      // ordinary renders. What it covers is a recompute triggered by a dep that
      // does not change the ANSWER - a catalog refetch moving `displayCatalog`'s
      // identity, say - where a spread would mint a new settings object that is
      // field-for-field equal and still churn every consumer downstream of it.
      return clamped === settings.permissionMode
        ? settings
        : { ...settings, permissionMode: clamped };
    },
    [
      displayCatalog,
      tileListHarnessesLine,
      state.autoPermissionModeProtocolSupported,
    ],
  );
  const payer = useShownPayer({
    handle,
    hostId: activeHostId,
    client: tabHostClient,
    resting: props.restingSandbox?.configuration,
    active:
      ownSends &&
      shownOnce &&
      (currentComposerSettings.harnessId === "traycer" ||
        chatSettingsSeed?.harnessId === "traycer"),
  });
  const nextStepSettings = useMemo(
    () =>
      clampForTileSend(
        payer.onShownAccount(currentComposerSettings) ??
          currentComposerSettings,
      ),
    [clampForTileSend, currentComposerSettings, payer],
  );
  // "Send now" on a waiting message is no new message of the person's.
  const sendNowSettings = useMemo(
    () =>
      clampForTileSend(
        payer.onShownAccount(keptPicks.withoutPress) ?? keptPicks.withoutPress,
      ),
    [clampForTileSend, keptPicks.withoutPress, payer],
  );
  const editSettings = nextStepSettings;
  const sandboxSend = useSandboxSendRefusal({
    epicId: currentEpicId,
    chatId: node.id,
    box: props.restingSandbox,
  });
  const { refusalNow: sandboxSendRefusalNow } = sandboxSend;
  const agentInstall = useChatAgentInstall(
    tabHostClient,
    nextStepSettings.harnessId,
  );
  const sendWait = useTileSendWait({
    keptPicks,
    sandboxSend,
    agentInstall,
    accountChangeRefusal,
    accountRefusal: payer.accountRefusal(nextStepSettings),
  });
  const { refusal: sendWaitsRefusal } = sendWait;
  const { refusal: sendNowInstallRefusal, drawn: sendNowInstall } =
    useChatAgentInstall(tabHostClient, sendNowSettings.harnessId);
  const [, drawInstallsAgain] = useReducer((draws: number) => draws + 1, 0);
  const installs: ChatTileInstalls = {
    nextStep: agentInstall.drawn,
    sendNow: sendNowInstall,
    onMoved: drawInstallsAgain,
  };
  const sendNowAccountRefusal = payer.accountRefusal(sendNowSettings);
  const sendNowRefusal = useCallback(
    () =>
      sandboxSendRefusalNow() ??
      accountChangeRefusal() ??
      sendNowAccountRefusal ??
      sendNowInstallRefusal(),
    [
      accountChangeRefusal,
      sandboxSendRefusalNow,
      sendNowAccountRefusal,
      sendNowInstallRefusal,
    ],
  );
  const { harnessId: commandsHarnessId, profileId: commandsProfileId } =
    currentComposerSettings;
  const commandsScope = useMemo(
    () => ({
      harnessId: commandsHarnessId,
      profileId: commandsProfileId,
      workingDirectories: resolvedNextSendMentionRoots,
      agentSkills: {
        epicId: currentEpicId,
        chat: { kind: "existing" as const, chatId: node.id },
      },
    }),
    [
      commandsHarnessId,
      commandsProfileId,
      currentEpicId,
      node.id,
      resolvedNextSendMentionRoots,
    ],
  );
  const {
    data: slashCommands,
    isLoading: slashCommandsLoading,
    error: slashCommandsError,
  } = useSlashCommandsRead(
    "",
    {
      hostClient: tabHostClient,
      ...commandsScope,
      enabled: ownSends,
      localCommands: NO_LOCAL_SLASH_COMMANDS,
    },
    { enabled: false, subscribed: followsCommands },
  );
  // Null until loaded, which makes a `$` prompt stay plain text rather than
  // chip against a catalog we have not seen yet.
  // `error` is part of the gate, not a detail. A failed `listCommands` leaves
  // TanStack at `isLoading === false` with `data === []`, which would otherwise
  // read as a legitimately EMPTY catalog - "loaded, this workspace has no
  // commands" - and chip nothing while looking resolved. An unanswered query is
  // unresolved, not empty. The `$` then stays prose, which the host still
  // resolves lexically; the cost is the pill, never the skill.
  const slashCatalog = useMemo<SlashCommandCatalog | null>(
    () =>
      ownSends && !slashCommandsLoading && slashCommandsError === null
        ? new Map(
            slashCommands.map((command) => [
              command.name.toLowerCase(),
              command,
            ]),
          )
        : null,
    [ownSends, slashCommands, slashCommandsLoading, slashCommandsError],
  );
  const canModifyMessages = canModifyChatMessages({
    canAct,
    messageInput: !inputClosed,
    state,
  });
  // Live, hidden or not: an accepted edit has to end here, or the park veto
  // below keeps the epic resident for an edit that already landed.
  const activeInlineEdit = useStore(
    props.transcriptSession,
    useShallow((session) =>
      normalizeInlineEditForSession(uiState.inlineEdit, session),
    ),
  );
  // The park veto (`lib/epics/epic-draft-guard.ts`). An inline edit's
  // `currentContent` lives in this tile's own `chatTileUiReducer` state and is
  // written nowhere else until Submit, so a park - which unmounts this tile
  // with the rest of the canvas - would take it with it. The composer's own
  // draft needs no such guard: it snapshots into `composer-draft-store` on
  // every document change and outlives the unmount.
  //
  // `dirty` and not merely "an edit is open": opening one seeds
  // `currentContent` from the saved message, so a pristine edit loses nothing
  // and must not hold the epic resident.
  useEpicDraftGuard(currentEpicId, activeInlineEdit?.dirty ?? false);
  // The byte-custody twin of that veto. `landing-image-gc.reconcile` deletes
  // every stored hash outside the live roots, and an inline edit's images are
  // named by nothing else - not a composer-draft row, not a chat session slice -
  // so without this a reconcile while an edit is open reaps the bytes the
  // submit is about to inline. Not gated on `dirty`: a pristine edit still
  // REFERENCES those hashes, and only the park question cares whether the user
  // has typed.
  //
  // Key holders by tile instance. Several tiles can edit one chat, and
  // unmounting one must not release another editor's image roots.
  useEffect(() => {
    const holderId = `inline-edit:${node.instanceId}`;
    if (activeInlineEdit !== null) {
      holdComposerContentImageRoots(holderId, activeInlineEdit.currentContent);
    }
    return () => {
      releaseComposerContentImageRoots(holderId);
    };
  }, [activeInlineEdit, node.instanceId]);

  const displayedMessages = useMemo(() => {
    if (activeInlineEdit === null) return renderedMessages;
    if (
      renderedMessages.some(
        (message) =>
          message.persistentMessageId === activeInlineEdit.targetMessageId,
      )
    ) {
      return renderedMessages;
    }
    return [...renderedMessages, activeInlineEdit.originalMessage];
  }, [activeInlineEdit, renderedMessages]);
  const { workerSkillChanges, pinnedTodoRenderState } = usePaintedChatRows({
    taskId: currentEpicId,
    chatId: node.id,
    displayedMessages,
    foldWindow: windowedTranscript ? transcript.transcriptWindow : null,
    transcriptDerived: transcript.transcriptDerived,
    activeTurnId,
    courierSkin: props.courierSkin,
  });
  // Reactions are paired from the chat's rows: a person's reaction is a row
  // the view never draws (it withholds it after its projection), read here as
  // a mark under the bot's bubble it names. The rows change on every streamed
  // token; a pairing equal to the last is kept, so no mark redraws for one.
  const pairedReactions = useMemo(
    () => pairCourierReactions(displayedMessages),
    [displayedMessages],
  );
  const reactions = useStableValue(pairedReactions, courierReactionsEqual);
  // The fold above re-runs on every streamed flush and builds a new snapshot
  // each time, so the dock's todo chip and list are handed the checklist they
  // already show by value only.
  const pinnedTodo = useStableValue(
    pinnedTodoRenderState.todo,
    pinnedTodoSnapshotsEqual,
  );
  const hostPendingInterviewIds = useMemo(
    () =>
      new Set(state.pendingInterviews.map((interview) => interview.blockId)),
    [state.pendingInterviews],
  );
  // First host-pending streaming interview block found in chat history.
  // Rendered in the composer slot; inline rendering is suppressed in
  // `chat-message-assistant-body.tsx`.
  const pendingInterview = useMemo(
    () =>
      findPendingInterview(renderedMessages, (id) =>
        hostPendingInterviewIds.has(id),
      ),
    [hostPendingInterviewIds, renderedMessages],
  );
  // Block IDs whose answer/skip action is still in flight or accepted-but-
  // unresolved. Recomputes only when actions change (not per streaming token),
  // and yields a stable `false` whenever no interview is pending, so the
  // composer memo below never churns during normal streaming.
  const interviewActionBlockIds = useMemo(
    () =>
      new Set(
        [
          ...Object.values(state.pendingActions),
          ...Object.values(state.acceptedActions),
        ]
          .map((action) => action.interviewBlockId)
          .filter((blockId): blockId is string => blockId !== null),
      ),
    [state.pendingActions, state.acceptedActions],
  );
  const interviewBusy =
    pendingInterview !== null &&
    interviewActionBlockIds.has(pendingInterview.blockId);
  // Host-pending blocks this transcript renders no card for. Yields a stable
  // empty array whenever nothing is stuck, so the composer memo chain below
  // does not churn per streaming token.
  //
  // On the windowed line the rendered scan is a scan of a SUBSET, so the host's
  // judgement decides which of its misses are real - see the function's own
  // doc. `null` is the legacy line, where absence in the transcript is proof.
  const unanswerableInterviews = useMemo(
    () =>
      findUnanswerableInterviews(
        renderedMessages,
        state.pendingInterviews,
        transcript.transcriptDerived === null
          ? null
          : transcript.transcriptDerived.interviewAnswerability,
      ),
    [renderedMessages, state.pendingInterviews, transcript.transcriptDerived],
  );
  const unanswerableInterviewsBusy = unanswerableInterviews.some((interview) =>
    interviewActionBlockIds.has(interview.blockId),
  );
  // All pending approvals route to the composer slot - single or many
  // share one canonical surface. Inline rendering for pending approvals
  // is suppressed; resolved approvals stay inline as turn history.
  const dispatchApprovalDecision = useCallback(
    (approvalId: string, approved: boolean) => {
      chatActions.approvalDecision(approvalId, { approved });
    },
    [chatActions],
  );
  const dispatchFileEditApprovalDecision = useCallback(
    (approvalId: string, approved: boolean) => {
      chatActions.fileEditApprovalDecision(approvalId, { approved });
    },
    [chatActions],
  );
  const handleInterviewAnswer = useCallback(
    (blockId: string, answers: ReadonlyArray<InterviewAnswer>) => {
      return chatActions.interviewAnswer(blockId, answers);
    },
    [chatActions],
  );
  const handleInterviewSkip = useCallback(
    (
      blockId: string,
      reason: string,
      draftAnswers: ReadonlyArray<InterviewAnswer> | undefined,
    ) => {
      return chatActions.interviewSkip(blockId, reason, draftAnswers);
    },
    [chatActions],
  );
  const setupCardShown = useMemo(
    () => transcriptShowsSetupCard(renderedMessages),
    [renderedMessages],
  );
  const workingRowShown = useMemo(
    () => transcriptShowsWorkingRow(renderedMessages),
    [renderedMessages],
  );
  const sessionParentId = state.chat?.parentId ?? null;
  const forkOwnerUserId = sourceOwnerUserId ?? state.chat?.userId ?? null;
  const forkCloudRow = useMemo(
    () =>
      forkCloudChats.data?.chats.find(
        (chat) =>
          chat.identity.taskId === currentEpicId &&
          chat.identity.chatId === node.id &&
          chat.identity.ownerUserId === forkOwnerUserId &&
          chat.ownerHostId === chatHostId,
      ) ?? null,
    [chatHostId, currentEpicId, forkCloudChats.data, forkOwnerUserId, node.id],
  );
  const assistantTask = useIsAssistantTask(currentEpicId);
  const forkParent = useMemo(
    () =>
      chatForkParent({
        projected: projectedRecord,
        cloudRow: forkCloudRow,
        sessionSaysThread,
        sessionParentId,
        assistantTask,
      }),
    [
      assistantTask,
      forkCloudRow,
      projectedRecord,
      sessionParentId,
      sessionSaysThread,
    ],
  );
  const { messageActionsFor, cloneChat, continueOnTeamHosts, revertOnEdit } =
    useChatMessageActions({
      dispatchUi,
      activeInlineEdit,
      canModifyMessages,
      sendWaits: sendWait.waits,
      sendWaitsRefusal,
      canAct,
      interviewDeliveryRetryProtocolSupported:
        state.interviewDeliveryRetryProtocolSupported,
      currentComposerSettings,
      editSettings,
      slashCatalog,
      mentionRoots: nextSendMentionRoots,
      fallbackToGlobalMentionRoots: !isFolderlessWorkspace,
      isActive,
      currentEpicId,
      node,
      ownerHostId: chatHostId,
      chatTitle: projectedChatTitle ?? state.chat?.title ?? null,
      forkParent,
      messages: transcript.messages,
      messageDelivery: state.messageDelivery,
      setupCardShown,
      workingRowShown,
      events: transcript.events,
      // `transcriptDerived !== null` is the line discriminator: on the legacy
      // line the window is an inert empty value and `messages`/`events` are
      // already whole, so handing it over would make the revert scan think it
      // was looking at an empty transcript and answer "unknown" forever.
      transcriptWindow: isWindowedTranscript(transcript)
        ? transcript.transcriptWindow
        : null,
      transcripts: handle.transcripts,
      profile,
      chatActions,
      pendingActions: state.pendingActions,
      acceptedActions: state.acceptedActions,
      confirmingDeleteMessageId: uiState.confirmingDeleteMessageId,
      setForkTarget,
      worktreeBinding: state.worktreeBinding,
      revertOnEditOpen: uiState.revertOnEditOpen,
      revertOnEditRevertArtifacts: uiState.revertOnEditRevertArtifacts,
      messageInput: !inputClosed,
      // A queued reaction is no message: the edit dialog counts messages.
      queuedCount: state.queue.items.filter(
        (item) => !isQueuedPersonReaction(item),
      ).length,
      // The same getter the composer's submit and the handoff driver take, and
      // for the same reason: an edit's image preparation is asynchronous, so the
      // capability has to be read where it is used rather than captured here.
      getDraftBlobBridgeSupported,
      getEditCommentsSupported,
      supplyFiles: supplyChatFiles,
    });

  const snapshotTeardownHolders = useOwnerTeardownSnapshot({
    epicId: currentEpicId,
    hostId: activeHostId,
    ownerKind: "chat",
    ownerId: node.id,
    ownerLabel: node.name,
    hasActiveTurn: composerActiveTurnStatus !== null,
  });
  // A queued message's edit stops nothing when it is saved. When its row
  // starts, the host stops this chat's own shells in a worktree the row
  // leaves, and never a turn: the row starts only once the turn has ended. So
  // its disclosure leaves the turn out, and with it every shell outside the
  // worktrees left (only stopping the turn reaches those).
  const snapshotQueuedRowTeardownHolders = useOwnerTeardownSnapshot({
    epicId: currentEpicId,
    hostId: activeHostId,
    ownerKind: "chat",
    ownerId: node.id,
    ownerLabel: node.name,
    hasActiveTurn: false,
  });
  const [teardownDialog, setTeardownDialog] = useState<{
    readonly fromEviction: boolean;
    readonly holders: readonly WorktreeBusyHolder[];
    readonly choice: "submit" | "save";
  } | null>(null);
  const pendingSubmitRef = useRef<ArmedTeardownSubmit<ArmedChatSend> | null>(
    null,
  );
  const [teardownOwnerId, setTeardownOwnerId] = useState(node.id);
  if (node.id !== teardownOwnerId) {
    setTeardownOwnerId(node.id);
    setTeardownDialog(null);
  }
  useEffect(() => {
    // A send awaiting consent belongs to this mounted page and chat. Refuse
    // it before either goes away, including a page retained in the back cache.
    const cancelPending = (): void => {
      pendingSubmitRef.current?.input.settle(false);
      pendingSubmitRef.current = null;
    };
    const onPageHide = (): void => {
      cancelPending();
      setTeardownDialog(null);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      cancelPending();
    };
  }, [node.id]);

  // A standalone published copy has no local queue but can still wake its sandbox.
  const tileMaySubmit = props.evictedSend?.maySubmit;
  const maySubmit = useMemo(
    () =>
      tileMaySubmit ??
      createReconnectSubmitCheck(
        createReconnectOwner(),
        currentEpicId,
        node.id,
      ),
    [currentEpicId, tileMaySubmit, node.id],
  );

  const dispatchUserSend = useCallback(
    (
      input: ChatComposerSubmitInput,
      parked: ParkedEvictedSend | null,
    ): boolean => {
      if (!canAct) return false;
      if (profile === null) return false;
      if (parked === null && !maySubmit(input, profile.userId)) return false;
      const content = sendableOrTold(input.content, input.files);
      if (content === null) return false;
      const sender: UserMessageSender = {
        type: "user",
        userId: profile.userId,
      };
      const expectedTitle = state.chat?.title ?? node.name;
      // Read whole from the store rather than from the tile's `useShallow`
      // selection. The transcript window changes on every windowed frame, so
      // subscribing the tile to it would widen a hot render path for a value
      // only this handler reads - and reading it at SUBMIT time is what the
      // question is about anyway.
      const titleState = handle.store.getState();
      const shouldMarkTitlePending = shouldGenerateChatTitleForSubmittedMessage(
        {
          chat: titleState.chat,
          messages: titleState.messages,
          pendingUserMessages: titleState.pendingUserMessages,
          transcriptWindow: titleState.transcriptWindow,
          transcriptDerived: titleState.transcriptDerived,
          content: input.content,
        },
      );
      const sent = chatActions.sendMessage({
        desktopAttempt: input.desktopAttempt,
        submittedAt: parked === null ? input.submittedAt : undefined,
        ...(parked?.session === undefined
          ? {}
          : {
              parkedIdentity: {
                clientActionId: parked.row.clientActionId,
                messageId: parked.row.messageId,
                timestamp: parked.row.timestamp,
                defer: (write) => props.evictedSend?.defer(parked, write),
              },
            }),
        content,
        sender,
        settings: input.settings,
        attachments: input.attachments,
        deliveryPolicy: input.deliveryPolicy,
        restore: input.restore,
      });
      if (sent === null) return false;
      if (shouldMarkTitlePending) {
        useEpicCanvasStore
          .getState()
          .markChatTitlePending(node.id, expectedTitle);
      }
      return true;
    },
    [
      canAct,
      chatActions,
      handle.store,
      maySubmit,
      node.id,
      node.name,
      profile,
      props.evictedSend,
      state.chat?.title,
    ],
  );

  // A gated send's rebind, judged when the gate runs and again at confirm:
  // `null` when the queued message whose edit it judges has left the queue.
  const judgeGatedSend = useCallback(
    (folders: GatedSendFolders): GatedSendJudgement | null => {
      if (folders.kind !== "queue-edit") {
        const binding =
          folders.kind === "staged"
            ? state.worktreeBinding
            : handle.store.getState().worktreeBinding;
        const stagedKey: WorktreeStagingKey = {
          surface: "owner",
          hostId: activeHostId,
          epicId: currentEpicId,
          ownerKind: "chat",
          ownerId: node.id,
        };
        const draft =
          folders.kind === "staged"
            ? readStagedWorktreeIntent(stagedKey)
            : folders.worktreeIntent;
        // A person's send while a turn runs never stops it, in any view: its
        // host runs it once the turn has ended, so, as for a queued row, its
        // disclosure leaves the turn out.
        const runsAfterTurn = composerActiveTurnStatus !== null;
        const snapshot = (
          runsAfterTurn
            ? snapshotQueuedRowTeardownHolders
            : snapshotTeardownHolders
        )(
          droppedRunDirectoriesFromDraft({
            binding,
            draft,
            removedWorkspacePaths: [],
          }),
        );
        return {
          capture: {
            draft,
            revision: stagedWorktreeIntentRevision(stagedKey),
            binding,
          },
          commitsRebind: worktreeDraftCommitsRebind({ binding, draft }),
          holders: snapshot.holders,
        };
      }
      // A queued message's edit is judged by what `submitQueueEdit` will
      // send, read as it reads it: live, not from this render. The composer
      // can save through the closure of the render that began the save, once
      // its images are ready, and a pick made in between still rides it.
      const editKey = queueEditStagingKey(
        viewModelHostId,
        currentEpicId,
        node.id,
        { queueItemId: folders.queueItemId, sessionId: folders.editSessionId },
      );
      // The edit has ended, and its picks with it, though the session's queue
      // can still list the row: the panel drops a row whose message has just
      // been persisted, a frame before the queue does.
      if (!queueEditStagingIsOpen(editKey)) return null;
      const live = handle.store.getState();
      const row = live.queue.items.find(
        (item) => item.queueItemId === folders.queueItemId,
      );
      if (
        row === undefined ||
        row.kind !== "prompt" ||
        row.messageId !== folders.messageId
      )
        return null;
      const picked = readStagedWorktreeIntent(editKey);
      const rowIntent = row.worktreeIntent ?? null;
      const editedIntent = queuedRowWorktreeIntentAfterEdit(rowIntent, picked);
      // Only a save that changes the message's folders commits them; it stops
      // shells in every bound worktree the row then leaves.
      const changesFolders =
        live.queuedWorktreeIntentProtocolSupported === true &&
        queueEditWorktreeIntent(picked, rowIntent, {
          owed:
            seededWorktreeIntentForDisplay(
              live.messageDelivery,
              live.worktreeBinding,
            )?.intent ?? null,
          binding: live.worktreeBinding,
        }) !== null;
      const left = changesFolders
        ? worktreesLeftByQueueEdit({
            binding: live.worktreeBinding,
            editedIntent,
          })
        : [];
      const snapshot = snapshotQueuedRowTeardownHolders(left);
      return {
        capture: {
          draft: editedIntent,
          revision: stagedWorktreeIntentRevision(editKey),
          binding: live.worktreeBinding,
        },
        commitsRebind: left.length > 0,
        holders: snapshot.holders,
      };
    },
    [
      activeHostId,
      composerActiveTurnStatus,
      currentEpicId,
      handle.store,
      node.id,
      snapshotQueuedRowTeardownHolders,
      snapshotTeardownHolders,
      state.worktreeBinding,
      viewModelHostId,
    ],
  );

  // The one rebind-consent gate for every send-shaped path this tile owns —
  // composer submits, next-step clicks, implement-plan, and the
  // save of a queued message's edit that changes its folders. A path
  // that calls `chatActions.sendMessage` without passing through here
  // reopens one of two holes: a phantom disclosure on a no-op draft, or a
  // staged rebind committing silently.
  const submitThroughRebindGate = useCallback(
    (send: GatedChatSend): GatedChatSendOutcome => {
      const { submit, dispatch } = send;
      const dispatched = (): GatedChatSendOutcome => ({
        kind: "dispatched",
        accepted: dispatch(submit),
      });
      const judged = judgeGatedSend(send.folders);
      if (judged === null) return { kind: "dispatched", accepted: false };
      // The disclosure is consent for the rebind a send would commit. A send
      // whose draft commits nothing (none staged, or one that restates the
      // committed binding) has no rebind to consent to — gating it would put
      // "Send in the new folder?" in front of every steer of a busy agent.
      if (!judged.commitsRebind) return dispatched();
      if (judged.holders.length > 0) {
        // One armed send at a time: a second one arriving while the dialog
        // asks about the first (a composer send whose image preparation
        // finished after a next-step click armed it) would replace the send
        // the dialog is about, and its confirm would dispatch the wrong
        // prompt. It is refused instead, so its text stays put.
        if (pendingSubmitRef.current !== null) {
          return { kind: "dispatched", accepted: false };
        }
        let settle: (accepted: boolean) => void = () => undefined;
        const accepted = new Promise<boolean>((resolve) => {
          settle = resolve;
        });
        pendingSubmitRef.current = {
          input: { send, settle },
          capture: judged.capture,
          ownerId: node.id,
        };
        setTeardownDialog({
          fromEviction: send.fromEviction,
          holders: judged.holders,
          choice: teardownChoiceFor(send.folders),
        });
        return { kind: "armed", accepted };
      }
      return dispatched();
    },
    [judgeGatedSend, node.id],
  );

  const sendUnsent = useCallback(
    (
      message: UnsentMessage,
      content: SendableContent,
      dispatch: () => boolean,
    ): boolean | Promise<boolean> =>
      submitThroughRebindGate({
        submit: {
          content,
          files: NO_FILES,
          contentText: "",
          attachments: [],
          settings: message.settings,
          deliveryPolicy: message.deliveryPolicy,
          restore: { content, browserAnnotations: [] },
          restartConfirmed: false,
        },
        fromEviction: false,
        dispatch: () =>
          !personWriteBlockedNow() &&
          evictedSendAccessDisposition(handle.store.getState()) === "allow" &&
          !reconnectChatClosed(handle.store.getState()) &&
          dispatch(),
        refusal: NO_LIVE_SEND_REFUSAL,
        folders: {
          kind: "unsent",
          worktreeIntent: unsentFolders(message, viewModelHostId),
        },
      }).accepted,
    [
      handle.store,
      personWriteBlockedNow,
      submitThroughRebindGate,
      viewModelHostId,
    ],
  );
  const supplyUnsentFiles = useCallback(
    (content: Parameters<ChatFilesSupply>[0]) =>
      supplyChatFiles(content, takeWritePress()),
    [supplyChatFiles, takeWritePress],
  );
  const unconfirmedIds = useMemo(
    () =>
      unconfirmedSendActionIdsOf({
        unconfirmedSendActionIds: state.unconfirmedSendActionIds,
        pendingActions: state.pendingActions,
      }),
    [state.unconfirmedSendActionIds, state.pendingActions],
  );

  const recoveryMessages = useMemo(() => {
    if (unconfirmedIds.size === 0) return unsentMessages;
    const rows = [...unsentMessages];
    for (const id of unconfirmedIds) {
      const send = state.pendingActions[id];
      if (send.spoken || send.restore === null) continue;
      const message = recoverableSend(send, null);
      if (message !== null)
        rows.push({
          ...message,
          userId: handle.userId,
          hostId: viewModelHostId,
          epicId: currentEpicId,
          chatId: node.id,
        });
    }
    return rows;
  }, [
    unconfirmedIds,
    unsentMessages,
    state.pendingActions,
    handle.userId,
    viewModelHostId,
    currentEpicId,
    node.id,
  ]);
  const undelivered = useUnsentSends({
    messages: recoveryMessages,
    handle,
    hostId: viewModelHostId,
    epicId: currentEpicId,
    chatId: node.id,
    canAct:
      canAct &&
      !isCopy &&
      !taskMoving &&
      connectionAccessVerdict.kind === "allowed",
    draftTarget: restoreDraftTarget,
    isQueueEditOpen,
    accountChangeRefusal,
    payer,
    supplyFiles: supplyUnsentFiles,
    send: sendUnsent,
  });

  const submitBoundSandboxMessage = useBoundSandboxSend({
    epicId: currentEpicId,
    chatId: node.id,
    target:
      props.restingSandbox?.kind === "resting" ? props.restingSandbox : null,
  });
  const { onStartSandbox } = props;
  const sandboxSleeps = props.restingSandbox?.kind === "resting";
  const evictedSend = props.evictedSend ?? null;
  const tabBlockedRef = useRef<ShowTabBlocked | null>(null);
  const reportTabBlocked = useCallback<ShowTabBlocked>((subscribe) => {
    // A full interview can replace the box while a plan is still actionable.
    if (tabBlockedRef.current === null) toast(OTHER_TAB_WAITING);
    else tabBlockedRef.current(subscribe);
  }, []);
  const maySendToSandbox = useCallback(
    (onTabBlocked: ShowTabBlocked | undefined) =>
      profile !== null &&
      maySubmit(
        { onTabBlocked: onTabBlocked ?? reportTabBlocked },
        profile.userId,
      ),
    [maySubmit, profile, reportTabBlocked],
  );
  // An upload, a queue edit or a side question can ask only for a wake.
  const startFromComposer = useMemo<
    ChatSandboxStart["start"] | undefined
  >(() => {
    if (!sandboxSleeps || onStartSandbox === undefined) return onStartSandbox;
    return (cause) => {
      if (cause === "use" || maySendToSandbox(undefined)) onStartSandbox(cause);
    };
  }, [maySendToSandbox, onStartSandbox, sandboxSleeps]);
  const startAsleepSandbox = useMemo(
    () =>
      sandboxSleeps && startFromComposer !== undefined
        ? () => startFromComposer("send")
        : null,
    [startFromComposer, sandboxSleeps],
  );
  const firstWaiting = evictedSend?.parked[0];
  const reconnectingQueue = firstWaiting?.session !== undefined;
  const submitHeldMessage = useCallback(
    (
      submit: ChatComposerSubmitInput,
      source: "composer" | "action" | "deferred-action",
    ): boolean => {
      // A sibling can claim the chat while a next step's file is being saved.
      if (!maySendToSandbox(submit.onTabBlocked)) return false;
      if (
        source === "composer" &&
        (reconnectingQueue || evictedSend?.awaitingAck === true)
      )
        return false;
      // Only the running sandbox can say what a folder change would stop.
      const rebind =
        judgeGatedSend(STAGED_SEND_FOLDERS)?.commitsRebind === true;
      if (rebind && sandboxSleeps) onStartSandbox?.("send");
      const held = !rebind && submitBoundSandboxMessage(submit);
      if (!held && source === "deferred-action")
        toast("Message not sent. Try again.");
      return held;
    },
    [
      evictedSend?.awaitingAck,
      judgeGatedSend,
      maySendToSandbox,
      onStartSandbox,
      reconnectingQueue,
      sandboxSleeps,
      submitBoundSandboxMessage,
    ],
  );
  // The ordinary road for a message on this session: the parked message of an
  // evicted chat takes it too, once the session is the host's.
  const submitLiveMessage = useCallback(
    (
      input: ChatComposerSubmitInput,
      onDispatch: ((accepted: boolean) => void) | null,
      parked: ParkedEvictedSend | null,
    ): boolean | Promise<boolean> => {
      if (!canAct) return false;
      const onOriginSignIn =
        parked === null
          ? null
          : () =>
              parked.onOriginSignIn() &&
              props.evictedSend?.holds(parked) === true &&
              (parked.session === undefined ||
                (parked.session === handle.store &&
                  handle.store.getState().pendingResume === undefined &&
                  !reconnectChatClosed(handle.store.getState()) &&
                  !waitingForTurnDecision(handle.store.getState()) &&
                  !personWriteBlockedNow()));
      // Armed behind the folder dialog, the composer gets the promise and
      // clears its text only once "Send and switch" dispatches the send.
      return submitThroughRebindGate({
        submit: input,
        fromEviction: onOriginSignIn !== null,
        dispatch: (message) => {
          if (
            onOriginSignIn !== null &&
            (!onOriginSignIn() ||
              evictedSendAccessDisposition(handle.store.getState()) !== "allow")
          )
            return false;
          const accepted = dispatchUserSend(message, parked);
          // Transfer custody and report at dispatch, before a consent promise
          // continuation or the next parked send can run.
          onDispatch?.(accepted);
          void reportSentChatMessage(accepted, {
            text: input.contentText,
            epicId: currentEpicId,
            hostId: activeHostId,
          });
          return accepted;
        },
        refusal:
          onOriginSignIn === null
            ? NO_LIVE_SEND_REFUSAL
            : () => {
                if (!onOriginSignIn()) return EVICTED_SEND_FAILED_MESSAGE;
                const disposition = evictedSendAccessDisposition(
                  handle.store.getState(),
                );
                if (disposition === "allow") return null;
                if (disposition === "refuse")
                  return EVICTED_SEND_FAILED_MESSAGE;
                return "Wait for the chat to confirm access, then try sending again.";
              },
        folders: STAGED_SEND_FOLDERS,
      }).accepted;
    },
    [
      canAct,
      dispatchUserSend,
      props.evictedSend,
      personWriteBlockedNow,
      submitThroughRebindGate,
      handle.store,
      currentEpicId,
      activeHostId,
    ],
  );
  const handBackParked = evictedSend?.handBackParked ?? null;
  const dropArmedEvictedSend = useCallback((): void => {
    const armed = pendingSubmitRef.current;
    if (armed?.ownerId !== node.id || !armed.input.send.fromEviction) return;
    pendingSubmitRef.current = null;
    armed.input.settle(false);
    setTeardownDialog(null);
  }, [node.id]);
  const returnWaiting = evictedSend?.returnWaiting;
  const handBackEvictedSends = useCallback((): void => {
    returnWaiting?.(CHAT_ACCESS_LOST);
    handBackParked?.();
    dropArmedEvictedSend();
  }, [dropArmedEvictedSend, handBackParked, returnWaiting]);
  // The folder dialog asks about a held message: once that is back in the box,
  // confirming would send it a second time.
  const holdsMessage = (evictedSend?.parked.length ?? 0) > 0;
  useLayoutEffect(() => {
    if (!holdsMessage) dropArmedEvictedSend();
  }, [dropArmedEvictedSend, holdsMessage]);
  const isAtRest =
    props.restingSandbox !== undefined || evictedSend?.served === true;
  // Keep the read enabled once requested while mounted, so rest transitions do
  // not toggle it off and on and bypass the query's mount-retry pause.
  const [keepsReadingTeams, setKeepsReadingTeams] = useState(isAtRest);
  if (isAtRest && !keepsReadingTeams) setKeepsReadingTeams(true);
  const readsTeams = isAtRest || (keepsReadingTeams && "retained");
  // This only chooses local capture while the read-only pool serves the chat.
  // The host's fresh access verdict still decides whether a captured send goes.
  const ownerAdmitsViewer = useChatOwnerAdmits(state.chat?.userId, readsTeams);
  // An agent's chat takes no person's message. The copy says so in its verdict
  // to the chat's creator only, and names the kind to everyone.
  const chatRole = useStore(drawnSession, (s) => effectiveChatRole(s).kind);
  const isAgentChat = chatRole === "agent";
  const quoteInBot =
    isAgentChat || (chatRole === "pending" && chatKind === "agent");
  const quoteDestination = useMemo<ReadQuoteDestination | null>(() => {
    if (!quoteInBot) return inputClosed ? null : chatQuoteDestination;
    if (!openEpic || !laneHostId || taskMoving) return null;
    return () =>
      workerQuoteDestination(openEpic, laneHostId, node.id, chatHostId);
  }, [
    quoteInBot,
    inputClosed,
    openEpic,
    laneHostId,
    taskMoving,
    node.id,
    chatHostId,
  ]);
  const canParkMessage =
    isAtRest &&
    !inputClosed &&
    !isAgentChat &&
    ownerAdmitsViewer &&
    (!isPoolAtRest || handle.poolOwnerUserId === state.chat?.userId);
  const canHoldHere =
    evictedSend !== null &&
    !isAtRest &&
    !servedByPool &&
    !isCopy &&
    !isAgentChat &&
    !inputClosed &&
    !taskMoving &&
    profile !== null &&
    state.chat?.archivedAt === null &&
    handle.userId === profile.userId &&
    props.liveMoveInPlace !== true &&
    props.readOnlyNotice === null;
  const mayReturn = useComputerReturnPossible(handle);
  const sendingPausedForAccess =
    !isCopy &&
    mayReturn &&
    state.connectionStatus !== "open" &&
    (state.fatalClose?.code === "TEAM_MEMBER_REMOVED" ||
      (state.fatalClose === null && state.awaitingComputerAccess));

  // A retry hides its saved offer while pending. The offer still holds its
  // place until the host accepts the retry or the person withdraws it.
  const earlierSaved = useUnsentMessageStore((saved) =>
    Object.values(saved.messages).some(
      (message) =>
        message.userId === handle.userId &&
        message.epicId === currentEpicId &&
        message.chatId === node.id &&
        !message.spoken &&
        !parkedEvictedSends?.some(
          ({ row }) => row.messageId === message.messageId,
        ),
    ),
  );
  const earlierPending = Object.values(state.pendingActions).some(
    (action) =>
      action.action === "send" &&
      action.wireContent !== null &&
      (reconnectingQueue ||
        action.resent === true ||
        action.hashOnlyRetry ||
        unconfirmedIds.has(action.clientActionId)) &&
      !action.spoken &&
      action.restore !== null &&
      !action.messageConfirmedByHost,
  );
  // The computer has refused the hash. Until the bytes are read there
  // is no pending action. A local hand-back has no submission time.
  const waitingForEarlier =
    earlierPending ||
    earlierSaved ||
    Object.values(state.hashOnlyRecoveries).some(
      (recovery) => recovery.submittedAt !== undefined,
    );
  const captureConnection =
    canHoldHere && (waitingForEarlier || waitingForChatConnection(state));
  const showOrder =
    state.connectionStatus === "open" &&
    connectionAccessVerdict.kind === "allowed" &&
    !state.pendingResume;
  const unsentSends = useMemo(() => {
    const waiting = evictedSend !== null && reconnectingQueue;
    if (!waiting) return undelivered;
    const rows = new Map<string, LocalSend>(undelivered);
    for (const send of evictedSend.parked) {
      const withdraw = (edit: boolean) => {
        if (edit && isQueueEditOpen()) {
          toast("Finish editing the queued message first.");
          return false;
        }
        const armed = evictedSend.holds(send);
        const withdrawn = evictedSend.withdraw(send, edit);
        if (armed && !evictedSend.holds(send)) dropArmedEvictedSend();
        return withdrawn;
      };
      rows.set(send.row.messageId, {
        waiting: true,
        afterEarlier:
          showOrder &&
          (waitingForEarlier ||
            send.turn?.active() === false ||
            send !== firstWaiting ||
            evictedSend.awaitingAck),
        edit: () => withdraw(true),
        remove: () => {
          void withdraw(false);
        },
      });
    }
    return rows;
  }, [
    dropArmedEvictedSend,
    evictedSend,
    showOrder,
    waitingForEarlier,
    firstWaiting,
    isQueueEditOpen,
    reconnectingQueue,
    undelivered,
  ]);

  const submitOrdinaryMessage = useCallback(
    (
      input: ChatComposerSubmitInput,
      liveState: ChatSessionState,
      userId: string,
    ): boolean | Promise<boolean> => {
      if (
        liveState.isAwaitingComputerAccess() &&
        liveState.connectionStatus !== "open"
      )
        return false;
      if (evictedSend === null) return submitLiveMessage(input, null, null);
      if (!evictedSend.maySubmit(input, userId)) return false;
      if (
        reconnectingQueue ||
        evictedSend.awaitingAck ||
        waitingForEarlier ||
        (!evictedSend.parks && waitingForChatConnection(liveState))
      ) {
        if (
          !canHoldHere ||
          personWriteBlockedNow() ||
          reconnectChatClosed(liveState) ||
          input.deliveryPolicy === "after_safe_point"
        )
          return false;
        return evictedSend.parkForConnection(
          { ...input, deliveryPolicy: "after_turn" },
          { type: "user", userId },
          handle,
        );
      }
      if (evictedSend.parks) {
        return evictedSend.park(input, {
          type: "user",
          userId,
        });
      }
      return submitLiveMessage(input, null, null);
    },
    [
      canHoldHere,
      evictedSend,
      handle,
      personWriteBlockedNow,
      reconnectingQueue,
      waitingForEarlier,
      submitLiveMessage,
    ],
  );

  // The folder dialog asking about an edit's Save closes the moment the
  // edit's row leaves the queue, saying why: nothing is left to save, and
  // its Save button goes with it.
  const closeTeardownForDepartedRow = useCallback(
    (queueItemId: string): void => {
      const armed = pendingSubmitRef.current;
      if (armed === null) return;
      const { folders } = armed.input.send;
      if (folders.kind !== "queue-edit" || folders.queueItemId !== queueItemId)
        return;
      pendingSubmitRef.current = null;
      armed.input.settle(false);
      setTeardownDialog(null);
      sayQueueEditDialogClosed(folders, handle.store.getState());
    },
    [handle.store],
  );
  const editPending = useCallback(
    () =>
      queueEditWorkspace?.changesWorkspace === true ||
      pendingSubmitRef.current !== null,
    [queueEditWorkspace?.changesWorkspace],
  );
  const {
    finishQueueEdit,
    editBoxRef,
    editQueuedItem,
    cancelQueuedItem,
    abortSteerQueuedItem,
    cancelQueueEditMode,
    reorderQueuedItem,
    steerQueuedItemNow,
    waitingSend,
    handleComposerSettingsChange,
    steerRestart,
  } = useChatQueueActions({
    chatActions,
    handle,
    nodeId: node.id,
    tileInstanceId: node.instanceId,
    replaceDraftContent,
    clearDraftContent,
    // A change is measured against the chat's own values: a pick made over the
    // cloud's copy is one to it.
    currentComposerSettings: ownComposerSettings,
    nextStepSettings: sendNowSettings,
    currentEpicId,
    editingQueueItemId: uiState.editingQueueItemId,
    activeEditingQueueItemId,
    dispatchUi,
    setEpicRunSettings,
    settingsWrites,
    onEditedRowLeftQueue: closeTeardownForDepartedRow,
    editPending,
    personWriteRefusal,
    sendWaitsRefusal: sendNowRefusal,
  });

  const submitMessage = useCallback(
    (input: ChatComposerSubmitInput): boolean | Promise<boolean> => {
      if (profile === null) return false;
      const accountWait = accountChangeRefusal();
      if (accountWait !== null) {
        toast(accountWait);
        return false;
      }
      const liveState = handle.store.getState();
      const route = openingSendRoute(
        openingChat,
        opening,
        liveState,
        activeEditingQueueItemId,
      );
      if (route === "wait") return false;
      if (route === "enqueue") {
        return enqueueFollowUp(
          openingChat,
          input,
          steerByDefault &&
            (liveState.connectionStatus !== "open" ||
              !liveState.snapshotLoaded ||
              liveState.steerProtocolSupported),
          captureOpeningPress(null),
        );
      }
      const liveVerdict = effectiveChatAccessVerdict(liveState);
      if (liveVerdict.kind !== "allowed" && !canParkMessage) {
        return false;
      }
      if (activeEditingQueueItemId !== null) {
        const editSessionId = uiState.queueEditSessionId;
        const messageId = activeEditingMessageId;
        if (!canAct || editSessionId === null || messageId === null) {
          return false;
        }
        // For `after_safe_point`, save the edit and steer. The steer
        // carries the settings and the host picks safe-point vs interrupt-restart
        // (any drift was already confirmed by the composer's steer dialog).
        // Plain Enter just saves the edit with its restamped settings.
        //
        // ONE call for both frames, so the store holds the whole submission -
        // text, annotation cards, settings, intent - from before the dispatch
        // returns `true` and the composer clears. A `null` means nothing is
        // held, and the draft stays where it is.
        //
        // A save that moves the message off a worktree this chat's shells run
        // in asks first, through the same gate as a send, judged by the
        // message's own folders. Cancelling leaves the edit open, its text and
        // picks untouched.
        const queueItemId = activeEditingQueueItemId;
        const replyQuote = uiState.queueEditReplyQuote;
        const address = { epicId: currentEpicId, chatId: node.id };
        const before = readComposerDraftSnapshot(address);
        return submitThroughRebindGate({
          submit: input,
          dispatch: (message) => {
            const live = readComposerDraftSnapshot(address);
            if (
              live.draftId !== before.draftId ||
              live.draftEditId !== before.draftEditId ||
              live.resetEpoch !== before.resetEpoch ||
              live.revision !== before.revision ||
              message.queueEdit?.current() === false
            )
              return false;
            const content = sendableOrTold(
              replyQuote === null
                ? message.content
                : withHeldReplyQuote(replyQuote, message.content),
              message.files,
            );
            if (content === null) return false;
            const actionId = chatActions.submitQueueEdit({
              queueItemId,
              editSessionId,
              content,
              // A save the host refuses hands this back to the person, a
              // reply's held quote in front as in the queued message.
              restore:
                replyQuote === null
                  ? message.restore
                  : {
                      ...message.restore,
                      content: withHeldReplyQuote(
                        replyQuote,
                        message.restore.content,
                      ),
                    },
              settings: message.settings,
              intent:
                message.deliveryPolicy === "after_safe_point"
                  ? "steer"
                  : "save",
              // Confirmed only when the composer's settings dialog asked.
              // Every other cause to end the turn, a settings change on a
              // harness the composer does not ask for included, is asked by
              // the queue's dialog when the host refuses the steer.
              steerRestartConfirmed:
                message.deliveryPolicy === "after_safe_point" &&
                message.restartConfirmed,
              steerInitiatorId: node.instanceId,
            });
            if (actionId === null) return false;
            message.queueEdit?.clear();
            finishQueueEdit();
            return true;
          },
          refusal: NO_LIVE_SEND_REFUSAL,
          fromEviction: false,
          folders: {
            kind: "queue-edit",
            queueItemId,
            messageId,
            editSessionId,
          },
        }).accepted;
      }
      if (props.restingSandbox !== undefined)
        return submitHeldMessage(input, "composer");
      return submitOrdinaryMessage(input, liveState, profile.userId);
    },
    [
      accountChangeRefusal,
      activeEditingQueueItemId,
      activeEditingMessageId,
      uiState.queueEditReplyQuote,
      uiState.queueEditSessionId,
      props.restingSandbox,
      submitHeldMessage,
      submitOrdinaryMessage,
      submitThroughRebindGate,
      canAct,
      chatActions,
      finishQueueEdit,
      currentEpicId,
      node.id,
      node.instanceId,
      profile,
      handle.store,
      canParkMessage,
      opening,
      captureOpeningPress,
      openingChat,
      steerByDefault,
    ],
  );
  // A message `submitMessage` would hold is given its files on delivery. A side
  // chat is asked of this computer at once, whatever this chat waits for, unless
  // its sandbox sleeps: the press then starts that and leaves the question here.
  const supplyComposerFiles = useCallback<ComposerFilesSupply>(
    (content, press, toSideChat) => {
      const live = handle.store.getState();
      const held = toSideChat
        ? props.restingSandbox?.kind === "resting"
        : activeEditingQueueItemId === null &&
          (waitsForOpeningSend(opening, live, selectUserMessageIds(live)) ||
            props.restingSandbox !== undefined ||
            evictedSend?.parks === true ||
            evictedSend?.awaitingAck === true ||
            (canHoldHere &&
              (waitingForEarlier || waitingForChatConnection(live))));
      return held ? null : supplyChatFiles(content, press);
    },
    [
      activeEditingQueueItemId,
      canHoldHere,
      waitingForEarlier,
      evictedSend?.parks,
      evictedSend?.awaitingAck,
      handle.store,
      opening,
      props.restingSandbox,
      supplyChatFiles,
    ],
  );
  // A refusal during hydration can precede a grant in the same render.
  useLayoutEffect(() => {
    if (handBackParked === null || servedByPool || reconnectingQueue) return;
    return handle.store.subscribe((live) => {
      if (handle.userId !== useAuthStore.getState().profile?.userId) return;
      if (evictedSendAccessDisposition(live) === "refuse")
        handBackEvictedSends();
    });
  }, [
    handBackParked,
    handBackEvictedSends,
    handle,
    reconnectingQueue,
    servedByPool,
  ]);
  // A host snapshot, not the at-rest hint, decides whether locally captured messages go.
  const releaseReady =
    evictedSend?.ready === true && !evictedSend.served && canAct;
  const mayResumeQueue =
    !servedByPool &&
    handle.userId === profile?.userId &&
    !sendingPausedForAccess;
  useEffect(() => {
    if (evictedSend === null || !mayResumeQueue) return;
    if (firstWaiting?.session !== undefined) {
      const live = handle.store.getState();
      const decision = reconnectRelease({
        first: firstWaiting,
        session: handle.store,
        permitted: canHoldHere,
        live,
        waitingForEarlier,
      });
      if (decision === "wait") return;
      if (decision !== "release") {
        evictedSend.returnWaiting(decision);
        dropArmedEvictedSend();
        return;
      }
    }
    for (;;) {
      const disposition = evictedSendAccessDisposition(handle.store.getState());
      if (disposition === "refuse") {
        evictedSend.handBackParked();
        return;
      }
      if (disposition === "wait" || !releaseReady) return;
      const send = evictedSend.take().at(0);
      if (send === undefined) break;
      const deliver = (files: SuppliedFiles): boolean | Promise<boolean> =>
        submitLiveMessage(
          { ...send.input, files },
          (result) => evictedSend.settle(send, result),
          send,
        );
      const { content } = send.input;
      const accepted =
        messageFiles(content).length === 0
          ? deliver(NO_FILES)
          : supplyChatFiles(content, takeWritePress()).then((outcome) => {
              // A closed tile gave the message back to the composer meanwhile.
              if (!evictedSend.holds(send)) return false;
              const live = handle.store.getState();
              if (
                send.session !== undefined &&
                (waitingForChatConnection(live) || waitingForTurnDecision(live))
              ) {
                evictedSend.resumeLater(send);
                return false;
              }
              if (outcome.kind === "supplied") return deliver(outcome.files);
              if (outcome.kind !== "ended")
                evictedSend.returnForFiles(send, outcome);
              return false;
            });
      if (typeof accepted === "boolean") {
        evictedSend.settle(send, accepted);
        if (send.session !== undefined) break;
      } else {
        // Consent owns this send until it settles. Later messages stay parked;
        // settlement schedules the next pass without retaining a stale batch.
        void accepted.then((result) => evictedSend.settle(send, result));
        break;
      }
    }
  }, [
    evictedSend,
    canHoldHere,
    firstWaiting,
    waitingForEarlier,
    dropArmedEvictedSend,
    state.activeTurn,
    state.pendingApprovals,
    state.pendingFileEditApprovals,
    state.pendingInterviews,
    state.pendingActions,
    state.acceptedActions,
    state.fatalClose,
    state.queue,
    userMessageIds,
    accessVerdict,
    connectionAccessVerdict,
    releaseReady,
    mayResumeQueue,
    submitLiveMessage,
    supplyChatFiles,
    takeWritePress,
    handle.store,
    sessionLoaded,
    state.connectionStatus,
    state.pendingResume,
  ]);
  useEvictedSendAckRefusals(handle, evictedSend?.refuse ?? null);
  const startSideChatFromComposer = useStartSideChatFromComposer({
    epicId: currentEpicId,
    chatId: node.id,
    hostId: activeHostId,
    viewTabId,
    chatKind,
    chat: state.chat,
    worktreeBinding: state.worktreeBinding,
    profile,
    chatActions,
    createSideChat,
    dispatchUi,
    activeEditingQueueItemId,
    queueEditWorkspace,
    startAsleepSandbox,
  });
  // Over a sleeping sandbox these send as the message box does there.
  const sendsHeld = sandboxSleeps && canParkMessage;
  const takesSends =
    !inputClosed &&
    !turnStopBusy &&
    !composerHasBlockingApprovals(
      state.pendingApprovals,
      state.pendingFileEditApprovals.length,
    );
  const canSendOnceReady = (canAct || sendsHeld) && takesSends;
  // The computer can drop out of the fleet before its stream closes.
  // A step, its file upload and its confirmation follow the box throughout.
  const awayDraft =
    inputClosed || isAgentChat ? null : (props.awayDraft ?? null);
  const pausedForComputer = awayDraft !== null;
  const pausedNow = useRef(pausedForComputer);
  useLayoutEffect(() => {
    pausedNow.current = pausedForComputer;
    return () => {
      pausedNow.current = true;
    };
  }, [pausedForComputer]);
  const canSendNextStep =
    canSendOnceReady && !sendWait.waits && !pausedForComputer;
  // Where nothing can go out yet, only a sandbox on its way is worth a reason.
  const sendOffReason = canSendOnceReady
    ? sendWait.reason
    : sandboxSend.refusal;
  // `canSendNextStep`, re-derived from LIVE store state for the consent
  // dialog's deferred dispatch. The render-scope boolean above is what the
  // click checked, and it can be a whole open dialog stale by confirm time —
  // reading the stores imperatively is the point, not a shortcut.
  const nextStepSendRefusal = useCallback((): string | null => {
    if (pausedNow.current) return CHAT_COMPUTER_RETURN;
    const live = handle.store.getState();
    const liveVerdict = effectiveChatAccessVerdict(live);
    if (
      taskMovingNow() ||
      !chatTileCanAct(
        live.connectionStatus,
        liveVerdict.kind === "allowed",
        useAuthStore.getState().profile !== null,
      )
    ) {
      return personWriteRefusal() ?? "You don't have permission to send.";
    }
    const liveStopPending = Object.values(live.pendingActions).some(
      (action) => action.action === "stop",
    );
    if (
      liveStopPending ||
      resolvedTurnStatus(live, composerTurnStatus(live.runStatus)) ===
        "stopping"
    ) {
      return "The agent is stopping — send again once it settles.";
    }
    if (
      composerHasBlockingApprovals(
        live.pendingApprovals,
        live.pendingFileEditApprovals.length,
      )
    ) {
      return "Resolve the pending approval before sending.";
    }
    return sendWaitsRefusal();
  }, [handle.store, personWriteRefusal, sendWaitsRefusal, taskMovingNow]);
  const sendNextStep = useCallback(
    (step: NextStepSend): boolean | Promise<boolean> => {
      if (!canSendNextStep) return false;
      const accountWait = accountChangeRefusal();
      if (accountWait !== null) {
        toast(accountWait);
        return false;
      }
      if (userMessageSenderForProfile(profile) === null) return false;
      const content =
        step.tried === undefined
          ? buildSubmittedChatJSONContent(
              promptWithFileContent(step.prompt, step.file?.attrs ?? null),
              slashCatalog,
            )
          : triedEventContent(step.tried, step.prompt);
      const submit: ChatComposerSubmitInput = {
        content,
        files: NO_FILES,
        contentText: step.prompt,
        attachments: [],
        settings: nextStepSettings,
        deliveryPolicy: "auto",
        restore: { content, browserAnnotations: [] },
        restartConfirmed: false,
      };
      const { file } = step;
      if (sendsHeld && file === undefined)
        return submitHeldMessage(submit, "action");
      // An armed send is not yet a send: the dialog's confirm dispatches it.
      const send = (files: SuppliedFiles): boolean | Promise<boolean> =>
        submitThroughRebindGate({
          submit: { ...submit, files },
          dispatch: (message) => dispatchUserSend(message, null),
          refusal: nextStepSendRefusal,
          fromEviction: false,
          folders: STAGED_SEND_FOLDERS,
        }).accepted;
      if (file === undefined) return send(NO_FILES);
      // The press has long returned when these end, so a refusal is told here.
      const hold = (press: WritePress): boolean => {
        if (writePressEnded(press)) return false;
        return submitHeldMessage(submit, "deferred-action");
      };
      const supplyAndSend = async (press: WritePress): Promise<boolean> => {
        const outcome = await supplyChatFiles(content, press);
        const files = suppliedOrTold(outcome, "message");
        if (files === null) return false;
        const refusal = nextStepSendRefusal();
        const sent = refusal === null && send(files);
        if (sent === false) toast(refusal ?? "Message not sent. Try again.");
        return sent;
      };
      const press = takeWritePress();
      // The computer is given the file from this device, now or once it wakes.
      return withFileOnDevice(file.attrs.hash, file.bytes, () =>
        sendsHeld ? Promise.resolve(hold(press)) : supplyAndSend(press),
      ).catch((error: unknown) => {
        appLogger.warn("[chat-tile] keeping a step's file failed", {
          error: describeLogError(error),
        });
        if (!writePressEnded(press)) toast("Message not sent. Try again.");
        return false;
      });
    },
    [
      accountChangeRefusal,
      canSendNextStep,
      dispatchUserSend,
      nextStepSendRefusal,
      nextStepSettings,
      profile,
      sendsHeld,
      slashCatalog,
      submitHeldMessage,
      submitThroughRebindGate,
      supplyChatFiles,
      takeWritePress,
    ],
  );
  const reactionsValue = usePersonReactionsValue({
    store: handle.store,
    reactions,
    viewerUserId: profile === null ? null : profile.userId,
    hostId: handle.servingHostId ?? chatHostId,
    settings: chatSettingsSeed,
    payer,
    canSend: canAct && canSendOnceReady,
    sendWaitsRefusal,
    chatActions,
    queue: state.queue,
  });
  const nextStepActions = useMemo(
    () => ({
      canSend: canSendNextStep,
      onSend: sendNextStep,
    }),
    [canSendNextStep, sendNextStep],
  );
  // Implement-plan is a submit like any next-step, so it takes the SAME
  // eligibility rule at every point: the button (`canSend` below), this click
  // gate, and the consent dialog's deferred confirm (`nextStepSendRefusal`).
  // Checking canAct alone would bypass blocking approvals.
  const sendImplementPlanMessage = useCallback((): boolean => {
    if (!canSendNextStep) return false;
    const accountWait = accountChangeRefusal();
    if (accountWait !== null) {
      toast(accountWait);
      return false;
    }
    if (userMessageSenderForProfile(profile) === null) return false;
    const content = buildSubmittedChatJSONContent(
      plainTextPromptContent("Implement the plan above."),
      slashCatalog,
    );
    const submit: ChatComposerSubmitInput = {
      content,
      files: NO_FILES,
      contentText: "Implement the plan above.",
      attachments: [],
      settings: nextStepSettings,
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: [] },
      restartConfirmed: false,
    };
    if (sendsHeld) return submitHeldMessage(submit, "action");
    const outcome = submitThroughRebindGate({
      submit,
      dispatch: (message) => dispatchUserSend(message, null),
      refusal: nextStepSendRefusal,
      fromEviction: false,
      folders: STAGED_SEND_FOLDERS,
    });
    return outcome.kind === "dispatched" && outcome.accepted;
  }, [
    accountChangeRefusal,
    canSendNextStep,
    dispatchUserSend,
    nextStepSendRefusal,
    nextStepSettings,
    profile,
    sendsHeld,
    slashCatalog,
    submitHeldMessage,
    submitThroughRebindGate,
  ]);
  const planActions = useMemo<ChatPlanActionsContextValue>(
    () => ({
      epicId: currentEpicId,
      chatId: node.id,
      canSend: canSendNextStep,
      pending: approvalDecisionPending,
      onImplement: sendImplementPlanMessage,
    }),
    [
      approvalDecisionPending,
      canSendNextStep,
      currentEpicId,
      node.id,
      sendImplementPlanMessage,
    ],
  );
  const handleForkOpenChange = useCallback(
    (open: boolean): void => {
      if (!open) setForkTarget(null);
    },
    [setForkTarget],
  );
  // The chip renders as a sibling block below the composer (mirroring
  // the landing page) so the input box stays focused on prompt editing
  // and the binding affordances live alongside it. The selector reads
  // the chat session's `worktreeBinding` (populated from
  // `chat.subscribe`) and the cascading menu drives create / import /
  // re-bind through the existing modals.
  const unwrittenNewBot = useNewBotUnwritten(node.id, {
    snapshotLoaded: state.snapshotLoaded,
    empty: transcriptEmpty,
  });
  // Until the chat's own binding arrives, a new task's first message shows
  // the folders it was sent with.
  const showOpeningFolders = drawsOpening && state.worktreeBinding === null;
  const openingBinding = useOpeningBinding(openingChat, showOpeningFolders);
  const openingIntent = useOpeningWorktreeIntent(
    openingChat,
    showOpeningFolders,
  );
  const moveToPickedHost = useMoveToPickedHost({
    epicId: currentEpicId,
    tabId: viewTabId,
    chatId: node.id,
    sourceHostId: chatHostId,
    ownerUserId: sourceOwnerUserId,
    name: projectedChatTitle ?? state.chat?.title ?? node.name,
  });
  // A sandbox's own session cannot allow the move while it sleeps or is out of
  // reach: whoever may send there may move the chat. While it is on its way up
  // or down nobody does, though its session may already be back.
  const lineTakesMove = sandboxLineTakesMove(props.sandboxLine);
  const movesPastSandbox =
    lineTakesMove && (canParkMessage || ownerAnswer === true);
  const movesLiveChat = canAct && (props.sandboxLine === null || lineTakesMove);
  const picksHost = !inputClosed && (movesLiveChat || movesPastSandbox);
  const hostWorkspaceSelector = useMemo(
    () => (
      <HostWorkspaceSelector
        disabled={unwrittenNewBot}
        surface={{
          kind: "chat",
          hostId: activeHostId,
          epicId: currentEpicId,
          tabId: viewTabId,
          ownerId: node.id,
          binding: state.worktreeBinding ?? openingBinding,
          isOwnerActive:
            activeTurnStatus !== null ||
            composerActiveTurnStatus !== null ||
            hasTurnActivity,
          hasActiveTurn: composerActiveTurnStatus !== null,
          ownerLabel: node.name,
          // While a queued message is edited the picker shows that message's
          // folders: its own choice over the chat's owed request.
          inFlightWorktreeIntent:
            queueEditWorkspace === null
              ? (inFlightChatWorktreeIntent ?? openingIntent)
              : queueEditWorkspace.inFlightWorktreeIntent,
          failedWorktreePaths:
            queueEditWorkspace === null
              ? failedChatWorktreePaths
              : queueEditWorkspace.failedWorktreePaths,
          queueEdit: queueEditWorkspace?.surface ?? null,
          missingWorktreePaths: effectiveMissingPaths,
          bindingResolved: state.snapshotLoaded || openingBinding !== null,
          onBindingCommitted: clearMissingPathsAfterBindingCommit,
          onMoveToHost: picksHost ? moveToPickedHost : null,
          readOnly: inputClosed,
          folderless: assistantTask,
          inheritedFolder:
            !isFolderlessWorkspace &&
            queueEditWorkspace === null &&
            openingBinding === null
              ? inheritedFolder
              : null,
        }}
      />
    ),
    [
      assistantTask,
      isFolderlessWorkspace,
      inheritedFolder,
      unwrittenNewBot,
      activeHostId,
      currentEpicId,
      node.id,
      node.name,
      state.worktreeBinding,
      openingBinding,
      openingIntent,
      inFlightChatWorktreeIntent,
      failedChatWorktreePaths,
      queueEditWorkspace,
      effectiveMissingPaths,
      state.snapshotLoaded,
      activeTurnStatus,
      composerActiveTurnStatus,
      hasTurnActivity,
      clearMissingPathsAfterBindingCommit,
      picksHost,
      inputClosed,
      moveToPickedHost,
      viewTabId,
    ],
  );
  const usagePhase = firstUsagePhase({
    opening,
    harnessId: sendNowSettings.harnessId,
    refused: state.fatalClose !== null || accessVerdict.kind === "refused",
    withdrawn: withdrawnMessageDeliveryId(state.messageDelivery) !== null,
  });
  const usageChip = useMemo(
    () => (
      <ContextUsageChipForChat
        usagePhase={usagePhase}
        handle={handle}
        session={drawnSession}
        epicId={currentEpicId}
        chatId={node.id}
        hostId={activeHostId}
      />
    ),
    [handle, drawnSession, currentEpicId, node.id, activeHostId, usagePhase],
  );
  const lastKnownWorkspaceControls = useLastKnownWorkspaceControls({
    chat: { epicId: currentEpicId, chatId: node.id, hostId: chatHostId },
    overCopy,
    notVisible: chatRefusedToReader(state.fatalClose, accessVerdict),
    onMoveToHost: canParkMessage && movesPastSandbox ? moveToPickedHost : null,
  });
  // Composer v3 cluster: host select + Workspace rail picker on the left, with
  // the context-usage leaf owning its trailing chip and optional full-width
  // pinned strip. Per-folder Environment config lives inside the selected
  // Workspace panel.
  //
  // Avoid a second shell menu. Start cards link to output, Background
  // lists running shells, and the output window manages them. Keep the
  // host and workspace selectors first so changing chips do not shift
  // them. Memoize this node across unrelated dock count changes.
  const workspaceControls = useMemo(
    () =>
      overCopy ? (
        lastKnownWorkspaceControls
      ) : (
        <ChatDockWorkspaceControls
          hostWorkspaceSelector={
            <div
              className={cn(
                "contents",
                drawsOpening && STARTING_CONTROLS_CLASS,
              )}
            >
              {hostWorkspaceSelector}
            </div>
          }
          usageChip={usageChip}
        />
      ),
    [
      overCopy,
      lastKnownWorkspaceControls,
      drawsOpening,
      hostWorkspaceSelector,
      usageChip,
    ],
  );

  const accessWait = useMemo(
    () => chatAccessWait(handle.store),
    [handle.store],
  );
  const lowerRuntime = useMemo(
    () => ({
      snapshotLoaded: state.snapshotLoaded,
      opening: drawsOpening,
      movingInPlace: props.liveMoveInPlace === true,
      awaitsAccess: asksAccess ? accessWait : undefined,
    }),
    [
      state.snapshotLoaded,
      drawsOpening,
      props.liveMoveInPlace,
      asksAccess,
      accessWait,
    ],
  );

  const retryAccessFromUser = useCallback(() => {
    handle.store.getState().retryKeepingTranscript();
  }, [handle.store]);
  const accessPending =
    state.snapshotLoaded &&
    state.connectionStatus === "open" &&
    accessVerdict.kind === "pending";
  const restingViewer =
    isAtRest &&
    accessVerdict.kind === "pending" &&
    state.snapshotLoaded &&
    profile !== null &&
    state.subscriberMayAct !== true;
  const readsOnly = (accessFlags.isViewer || restingViewer) && !canParkMessage;
  const sandboxesReadOnly = servedByPool || ownerAnswer !== true;
  // The pool can take over before the stream closes. Keep a loaded owner's
  // editor mounted while its computer can return. The stream still owns Send.
  const editorCanWait = useLiveEditorCanWait(handle);
  const ownerUnavailable = usePoolComputerUnavailable(chatHostId);
  const ownLiveChat =
    !isCopy &&
    !readsOnly &&
    !servedByPool &&
    profile !== null &&
    profile.userId === handle.userId &&
    handle.servingHostId === chatHostId;
  const awaitingBaseline =
    state.snapshotLoaded && connectionAccessVerdict.kind === "pending";
  const waitingForComputer = useComputerLeaseAllowsReturn(
    ownLiveChat && editorCanWait && (ownerUnavailable || awaitingBaseline)
      ? chatHostId
      : null,
    "live",
  );
  const showingCopy = isCopy || isPoolAtRest;
  // If the host sets the chat aside, keep the space the copy had already
  // reserved. A chat that opened set aside has no composer to make room for.
  const copyWithInput = showingCopy && !inputClosed;
  const showedCopyWithInput = useShownOnce(copyWithInput);
  const reserveComposer =
    (copyWithInput ||
      (showedCopyWithInput && readOnlyReason === "set-aside")) &&
    (qualifiedRecord?.ownedByViewer === true ||
      (currentUserId !== null && sourceOwnerUserId === currentUserId));
  const lowerAccess = useMemo(
    () => ({
      ownerHostId: props.ownerHostId,
      ownerUserId: sourceOwnerUserId,
      isCopy: showingCopy,
      reserveComposer,
      awayDraft,
      isViewer: readsOnly,
      sandboxesReadOnly,
      canAct,
      readOnlyNotice: props.readOnlyNotice,
      messageInput: !inputClosed,
      accessPending,
      onRetryAccess: retryAccessFromUser,
      restingSandbox: props.restingSandbox,
      sandboxSendRefusal: sandboxSend.refusal,
      onStartSandbox: startFromComposer,
      parksEvictedSend:
        !sendingPausedForAccess && (captureConnection || evictedSend?.parks),
    }),
    [
      showingCopy,
      reserveComposer,
      awayDraft,
      readsOnly,
      sandboxesReadOnly,
      canAct,
      props.ownerHostId,
      sourceOwnerUserId,
      props.readOnlyNotice,
      inputClosed,
      accessPending,
      retryAccessFromUser,
      props.restingSandbox,
      sandboxSend.refusal,
      startFromComposer,
      sendingPausedForAccess,
      captureConnection,
      evictedSend?.parks,
    ],
  );

  // Steer capability is a stable boolean (flips only when the running turn's
  // harness changes), so it never churns the memoized composer per streamed
  // token. `getActiveTurnForSteer` reads the live turn at submit time for the
  // settings-drift comparison, avoiding a reactive activeTurn prop.
  const steerCapable = state.activeTurn?.sameTurnSteeringSupported ?? false;
  // Focused view normally steers on Enter. While the first message is still
  // local or opening follow-ups remain ahead of new sends, direct steering
  // waits for the opening handoff.
  const steerProtocolSupported =
    state.steerProtocolSupported &&
    (activeEditingQueueItemId !== null ||
      (!captureConnection &&
        !reconnectingQueue &&
        evictedSend?.awaitingAck !== true)) &&
    !waitsForOpeningSend(opening, state, userMessageIds);
  // Same stability argument as `steerProtocolSupported`: fixed once the
  // handshake lands, so it never churns the memoized composer per token.
  const autoPermissionModeProtocolSupported =
    state.autoPermissionModeProtocolSupported;
  const ultracodeProtocolSupported = state.ultracodeProtocolSupported;
  const getActiveTurnForSteer = useCallback(
    () => handle.store.getState().activeTurn,
    [handle.store],
  );
  const getStopConfirmationTarget =
    useCallback((): ChatStopConfirmationTarget => {
      const live = handle.store.getState();
      return {
        turnId: live.activeTurn?.turnId ?? null,
        revision: live.turnLifecycleRevision,
        connectionEpoch: live.connectionEpoch,
      };
    }, [handle.store]);
  const liveStop = stopInert ? null : chatActions.stopTurn;
  const lowerTurn = useMemo(
    () => ({
      // The local Stop can precede the host's stopping frame.
      activeTurnStatus: stopPending
        ? ("stopping" as const)
        : composerActiveTurnStatus,
      steerCapable,
      steerProtocolSupported,
      autoPermissionModeProtocolSupported,
      ultracodeProtocolSupported,
      getDraftBlobBridgeSupported,
      getQueuedSteerRestartConfirmationSupported,
      getSteerWithOtherSettingsEndsTurn,
      getActiveTurnForSteer,
      getStopConfirmationTarget,
      stopDisabled,
      openingStop: stoppingSeed ? readOpeningTarget : null,
      onStopTurn: stoppingSeed ? requestOpeningStop : liveStop,
    }),
    [
      stopPending,
      composerActiveTurnStatus,
      steerCapable,
      steerProtocolSupported,
      autoPermissionModeProtocolSupported,
      ultracodeProtocolSupported,
      getDraftBlobBridgeSupported,
      getQueuedSteerRestartConfirmationSupported,
      getSteerWithOtherSettingsEndsTurn,
      getActiveTurnForSteer,
      getStopConfirmationTarget,
      stopDisabled,
      stoppingSeed,
      readOpeningTarget,
      requestOpeningStop,
      liveStop,
    ],
  );

  const lowerInterview = useMemo(
    () => ({
      pending: pendingInterview,
      isBusy: interviewBusy,
      unanswerable: unanswerableInterviews,
      unanswerableBusy: unanswerableInterviewsBusy,
      onAnswer: handleInterviewAnswer,
      onSkip: handleInterviewSkip,
      highlightedBlockId: composerHighlightBlockId,
      highlightedGeneration: composerHighlightGeneration,
    }),
    [
      composerHighlightBlockId,
      composerHighlightGeneration,
      pendingInterview,
      interviewBusy,
      unanswerableInterviews,
      unanswerableInterviewsBusy,
      handleInterviewAnswer,
      handleInterviewSkip,
    ],
  );

  // The remote and branch this chat's binding records, which is what an
  // approval card's "Allow from now on…" narrows its drafted rule by.
  const ruleDraftWorkspace = useMemo(
    () => autoModeRuleDraftWorkspace(state.worktreeBinding),
    [state.worktreeBinding],
  );
  const { openSettings } = useSystemTabModalActions();
  // The card's settings links open on THIS tab's machine: the judge and the
  // rules it names are the ones this conversation's host applies.
  const openSettingsOnTabHost = useCallback(
    (opts: TabHostSettingsOpts) => {
      openSettings({ ...opts, hostId: viewModelHostId });
    },
    [openSettings, viewModelHostId],
  );
  const lowerApprovals = useMemo(
    () => ({
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingApprovals: state.pendingApprovals,
      onFileEditDecision: dispatchFileEditApprovalDecision,
      onApprovalDecision: dispatchApprovalDecision,
      highlightedApprovalId: composerHighlightBlockId,
      highlightedGeneration: composerHighlightGeneration,
      ruleDraftWorkspace,
      onOpenSettings: openSettingsOnTabHost,
    }),
    [
      composerHighlightBlockId,
      composerHighlightGeneration,
      state.pendingFileEditApprovals,
      state.pendingApprovals,
      dispatchFileEditApprovalDecision,
      dispatchApprovalDecision,
      ruleDraftWorkspace,
      openSettingsOnTabHost,
    ],
  );

  // Local facts about this client's own unanswered frames, for the queue rows
  // and the line beside the composer. Derived from the pending actions, so
  // they clear on the ack or the reconnect sweep and on nothing else.
  const heldRead = useHeldComputerRead(handle);
  const accessDenial = useChatAccessDenial(handle);
  const stalledRead = useLoadDeadline(
    heldRead
      ? JSON.stringify([
          handle.chatId,
          handle.servingHostId,
          state.connectionEpoch,
        ])
      : null,
    CHAT_LOAD_DEADLINE_MS,
  );
  const offerRetry = stalledRead || accessDenial === "unconfirmed";
  const steerRestartPending = state.queue.items.some(queueItemRestartsTurn);
  const queueStages = useMemo<QueuedMessageStages>(
    () => ({
      steerRestartPending,
      inFlight: queueItemsInFlight(state.pendingActions),
      stop: stopAction,
      unconfirmedSendActionIds: unconfirmedIds,
      onCheckDelivery: chatActions.checkSendDelivery,
      sendingPausedForAccess,
      awaitingReconnectAccess:
        !isCopy &&
        state.snapshotLoaded &&
        state.connectionStatus === "open" &&
        (connectionAccessVerdict.kind === "pending" ||
          (reconnectingQueue && state.pendingResume !== undefined)),
      accessDenial,
      onRetryConnection: offerRetry ? () => retryChatAccess(handle) : null,
      // A published copy's stream is not down, it never existed: the copy is
      // frozen `closed`, and nothing will ever reconnect it.
      streamReconnecting:
        !isCopy &&
        state.snapshotLoaded &&
        state.connectionStatus !== "open" &&
        (state.fatalClose === null ||
          (mayReturn && state.fatalClose.code === "TEAM_MEMBER_REMOVED")),
      waitingForComputer,
      connectionStatus: state.connectionStatus,
    }),
    [
      steerRestartPending,
      isCopy,
      chatActions.checkSendDelivery,
      connectionAccessVerdict.kind,
      reconnectingQueue,
      state.pendingResume,
      state.connectionStatus,
      state.fatalClose,
      mayReturn,
      sendingPausedForAccess,
      waitingForComputer,
      handle,
      accessDenial,
      offerRetry,
      stopAction,
      state.pendingActions,
      state.snapshotLoaded,
      unconfirmedIds,
    ],
  );

  const legacyPauseSkeleton = useStore(handle.store, (session) => {
    if (session.queue.pausedReason !== "user") return null;
    const window = session.transcriptWindow;
    if (
      isWindowedTranscript(session) &&
      (!window.skeletonComplete || window.invalidated)
    ) {
      return null;
    }
    return window.skeleton;
  });
  // A persisted prompt can be outside the loaded transcript. Read the
  // skeleton only for legacy manual pauses, scanning it once per change.
  const allLegacyPromptsUnsent = useMemo(() => {
    if (legacyPauseSkeleton === null) return false;
    const queuedMessageIds = new Set<string>();
    for (const item of state.queue.items) {
      if (item.kind !== "prompt") return false;
      queuedMessageIds.add(item.messageId);
    }
    return (
      !userMessageIds.some((id) => queuedMessageIds.has(id)) &&
      !legacyPauseSkeleton.some(
        (entry) => entry !== undefined && queuedMessageIds.has(entry.rowId),
      )
    );
  }, [legacyPauseSkeleton, state.queue.items, userMessageIds]);
  const heldSends = useMemo(() => {
    if (!foldServiceMessages) return null;
    return heldPromptActions(
      state.queue,
      queueStages.inFlight,
      canAct && !isCopy ? cancelQueuedItem : null,
    );
  }, [
    foldServiceMessages,
    state.queue,
    canAct,
    isCopy,
    queueStages.inFlight,
    cancelQueuedItem,
  ]);
  const legacyResume =
    state.queue.pausedReason === "user" &&
    state.queue.items.length === queueSplit.panel.items.length &&
    allLegacyPromptsUnsent &&
    !Object.values(state.pendingActions).some(
      (action) => action.action === "resumeQueue",
    )
      ? chatActions.resumeQueue
      : null;
  const editWaitingMessage = useCallback(
    (item: OpenChatQueuedPromptItem) => {
      const live = handle.store.getState();
      if (
        personWriteRefusal() !== null ||
        queuedPromptHasBegun(live, item.messageId)
      )
        return;
      if (
        editingQueueItem &&
        (queuedPromptHasBegun(live, editingQueueItem.messageId) ||
          !live.queue.items.some(
            (candidate) =>
              candidate.kind === "prompt" &&
              candidate.queueItemId === editingQueueItem.queueItemId &&
              candidate.messageId === editingQueueItem.messageId,
          ))
      )
        return;
      const row = live.queue.items.find(
        (candidate) => candidate.queueItemId === item.queueItemId,
      );
      if (
        row?.kind !== "prompt" ||
        row.delivery !== item.delivery ||
        row.messageId !== item.messageId
      )
        return;
      editQueuedItem(row);
    },
    [handle.store, personWriteRefusal, editQueuedItem, editingQueueItem],
  );
  const lowerQueue = useMemo(
    () => ({
      editBoxRef,
      editingItem: editingQueueItem,
      editingItemId: activeEditingQueueItemId,
      editChangesWorkspace: queueEditWorkspace?.changesWorkspace === true,
      editFoldersBlocked: queueEditWorkspace?.foldersBlocked === true,
      value: panelQueue,
      onEdit: editWaitingMessage,
      onCancel: cancelQueuedItem,
      onAbortSteer: abortSteerQueuedItem,
      onCancelEdit: cancelQueueEditMode,
      onStopBackgroundItem: chatActions.stopBackgroundItem,
      onStopAllBackgroundItems: chatActions.stopAllBackgroundItems,
      onStopBackgroundSession: chatActions.stopBackgroundSession,
      onReorder: reorderQueuedItem,
      onLegacyResume: legacyResume,
      onSteerNow: steerQueuedItemNow,
    }),
    [
      editBoxRef,
      editingQueueItem,
      activeEditingQueueItemId,
      queueEditWorkspace,
      legacyResume,
      panelQueue,
      editWaitingMessage,
      cancelQueuedItem,
      abortSteerQueuedItem,
      cancelQueueEditMode,
      chatActions.stopBackgroundItem,
      chatActions.stopAllBackgroundItems,
      chatActions.stopBackgroundSession,
      reorderQueuedItem,
      steerQueuedItemNow,
    ],
  );

  const [editedChatId, setEditedChatId] = useState<string | null>(null);
  const defaultsSignedOutAccount =
    !isCopy &&
    state.snapshotLoaded &&
    state.chat !== null &&
    chatSettingsSeed === null &&
    editedChatId !== node.id &&
    transcriptEmpty &&
    pendingUserMessages.length === 0 &&
    projectedQueue.items.length === 0;
  const rememberRunSettings = useCallback(
    (settings: ChatRunSettings) =>
      setEpicRunSettings(currentEpicId, settings, Date.now()),
    [setEpicRunSettings, currentEpicId],
  );
  const onKeptPicksSettingsChange = useKeptPicksSettingsChange({
    picks: keptPicks,
    own: ownComposerSettings,
    overCopy,
    remember: rememberRunSettings,
    writeLive: handleComposerSettingsChange,
  });
  const onComposerSettingsChange = useComposerSettingsChange({
    chatId: node.id,
    defaultsSignedOutAccount,
    setEditedChatId,
    handleComposerSettingsChange: onKeptPicksSettingsChange,
  });
  const onExplicitPick = useKeepExplicitPick({
    chat: keptPicks.chat,
    keeps: keptPicks.keeps,
    own: ownComposerSettings,
    record: overCopy ? null : state.chat,
  });
  const { inBox: keptInBox, repick } = keptPicks;
  const composerKeptPicks = useMemo(
    () => ({ onExplicitPick, repick }),
    [onExplicitPick, repick],
  );

  const lowerComposer = useMemo(
    () => ({
      sessionSettingsSeed: seedUnderKeptPicks(
        state.currentComposerSettings ??
          chatSettingsSeed ??
          (drawsOpening ? opening.settings : null),
        ownComposerSettings,
        keptInBox,
      ),
      fallbackSettingsSeed: composerFallbackSettingsSeed,
      defaultsSignedOutAccount,
      nodeId: node.id,
      isActive,
      mentionRoots: composerMentionRoots,
      runWorkingDirectory: composerRunWorkingDirectory,
      fallbackToGlobalMentionRoots: !isFolderlessWorkspace,
      currentEpicId,
      tabBlockedRef,
      onSubmitMessage: submitMessage,
      supplyFiles: supplyComposerFiles,
      onSideChat: assistantTask ? null : startSideChatFromComposer,
      onClone: cloneChat,
      onSettingsChange: onComposerSettingsChange,
      keptPicks: composerKeptPicks,
      keptAutoLate: props.keptAutoLate,
      workspaceControls,
      workspaceAvailability,
      onContinueOnTeamHosts: continueOnTeamHosts,
    }),
    [
      state.currentComposerSettings,
      chatSettingsSeed,
      drawsOpening,
      opening,
      ownComposerSettings,
      keptInBox,
      composerKeptPicks,
      props.keptAutoLate,
      composerFallbackSettingsSeed,
      defaultsSignedOutAccount,
      node.id,
      isActive,
      composerMentionRoots,
      composerRunWorkingDirectory,
      isFolderlessWorkspace,
      currentEpicId,
      submitMessage,
      supplyComposerFiles,
      assistantTask,
      startSideChatFromComposer,
      cloneChat,
      onComposerSettingsChange,
      workspaceControls,
      workspaceAvailability,
      continueOnTeamHosts,
    ],
  );

  const backgroundStopPendingTaskIds = useMemo<ReadonlySet<string>>(() => {
    const taskIds = [
      ...Object.keys(state.pendingBackgroundStops),
      ...(state.pendingBackgroundStopAll === null
        ? []
        : Array.from(state.pendingBackgroundStopAll.taskIds)),
    ];
    if (taskIds.length === 0) return EMPTY_BACKGROUND_STOP_TASK_IDS;
    return new Set(taskIds);
  }, [state.pendingBackgroundStopAll, state.pendingBackgroundStops]);

  // One group rather than two peer fields: the fallback surfaces are a set that
  // appears and disappears together, and grouping them keeps the threading
  // through the lower surfaces to a single prop.
  //
  // Memoized like its neighbours and for the same reason: this hook's return
  // object is rebuilt on every render, so a bare literal here would hand the
  // composer a new `providerFallback` per streamed token and defeat its memo.
  // On the overwhelmingly common chat both fields are `undefined` forever, so
  // this memo returns one identity for the life of the tile.
  const lowerProviderFallback = useMemo<ChatProviderFallbackState>(
    () => ({
      pending: state.pendingFallback,
      pendingReturn: state.pendingReturn,
    }),
    [state.pendingFallback, state.pendingReturn],
  );

  const pauseConfirmation =
    pausedForComputer &&
    teardownDialog?.choice === "submit" &&
    !teardownDialog.fromEviction;

  function takeConsentedTeardownSubmit(): ArmedTeardownSubmit<ArmedChatSend> | null {
    if (pauseConfirmation) return null;
    if (
      pendingSubmitRef.current?.input.send.fromEviction === true &&
      evictedSendAccessDisposition(handle.store.getState()) === "refuse"
    ) {
      handBackEvictedSends();
      return null;
    }
    if (profile === null) {
      toast("Sign in to send this message.");
      return null;
    }
    // Labelled an agent's chat or closed by a verdict while the dialog sat
    // open: it takes no person's message and says why.
    const writeRefusal = personWriteRefusal();
    if (writeRefusal !== null) {
      toast(writeRefusal);
      return null;
    }
    if (!canAct) {
      toast("You don't have permission to send.");
      return null;
    }
    // A blocking approval or a stopping turn can arrive while consent waits,
    // and its sandbox can go to sleep. Check before taking the armed send so a
    // temporary refusal keeps it.
    const armedSend = pendingSubmitRef.current?.input.send;
    const armedRefusal =
      armedSend?.refusal() ??
      (armedSend?.fromEviction === true ? null : sandboxSendRefusalNow());
    if (armedRefusal !== null) {
      toast(armedRefusal);
      return null;
    }
    return takeArmedTeardownSubmit(pendingSubmitRef);
  }

  const chatStateTitle = state.chat?.title ?? "";
  const transcriptLoaded =
    opensLoaded &&
    transcript.snapshotLoaded &&
    props.statedChatAwaited !== true &&
    !heldForList;
  return {
    handle,
    node,
    chatHostId,
    canUseSandboxSetup: lowerAccess.canAct && !isCopy,
    worktreeBinding: state.worktreeBinding,
    // Prefer the current title. node.name can predate title generation.
    taskTitle:
      projectedChatTitle ??
      (chatStateTitle.length > 0 ? chatStateTitle : node.name),
    viewTabId,
    tileId,
    tabHostId: activeHostId,
    linkResolutionRoots,
    currentEpicId,
    snapshotLoaded: sessionLoaded,
    drawnSession,
    asksAccess,
    isAccessRefused,
    onAccessRefused,
    courierChat,
    modelScope,
    transcriptLoaded,
    /** Loaded with the session's own rows, so that one can be asked for. */
    ownRowsLoaded: transcriptLoaded && !drawsOpeningText,
    drawsOpening,
    /** The rows are here ahead of the chat's first snapshot, to be read. */
    drawsOpeningText,
    openingFrame:
      drawsOpeningText && transcriptLoaded
        ? (openingText?.frame ?? null)
        : null,
    /** Loaded, or drawn as loaded from text that is here before it is. */
    drawnLoaded: state.snapshotLoaded || drawsOpening,
    /** The bot is working: its turn runs, or its first message is on its way. */
    hasTurnActivity,
    transcriptBaselineEpoch: transcript.transcriptBaselineEpoch,
    transcriptHydrationSequence: transcript.transcriptHydrationSequence,
    coldRewrittenMessageIds: transcript.coldRewrittenMessageIds,
    connectionStatus: state.connectionStatus,
    fatalClose: state.fatalClose,
    preSnapshotRetries: state.preSnapshotRetries,
    preContent: props.preContent,
    // TWO retries, deliberately, and they are not interchangeable.
    //
    // `onChatRetry` is the AUTOMATIC one: `useRecordHostOlderThanDataRefusal`
    // above calls it once per host version move, so it must stay the plain
    // re-subscribe. A person's click goes to `onChatRetryFromUser` below,
    // which additionally drops a transport the session itself reports silent.
    // Wiring the button to this one is how the escalation was lost before;
    // wiring the effect to that one would drop a socket on every host upgrade.
    onChatRetry: () => handle.store.getState().retry(),
    onChatRetryFromUser: () => handle.store.getState().retryFromUser(),
    restoreContext,
    messages: pinnedTodoRenderState.messages,
    reactions: reactionsValue,
    sendOffReason: takesSends && !readsOnly ? sendOffReason : null,
    pendingInlineEditMessageId: uiState.inlineEdit?.pendingMessageId ?? null,
    reopenedInlineEditTargetMessageId:
      uiState.inlineEdit?.pendingMessageId &&
      activeInlineEdit?.pendingMessageId === null
        ? activeInlineEdit.targetMessageId
        : null,
    activeTurnId,
    // Same line discriminator as the revert-scope resolution above: on the
    // legacy line the window is an inert empty value whose `rowCount` of 0
    // would make the merge treat every rendered row as an unplaced tail row.
    transcriptWindow: windowedTranscript ? transcript.transcriptWindow : null,
    workerSkillChanges,
    quoteDestination,
    composerFocused,
    surfaceAttention,
    commandsScope,
    installs,
    refreshMissingWorktreePaths: state.refreshMissingWorktreePaths,
    getMessageActions: messageActionsFor,
    nextStepActions,
    planActions,
    lower: {
      runtime: lowerRuntime,
      access: lowerAccess,
      turn: lowerTurn,
      interview: lowerInterview,
      approvals: lowerApprovals,
      queue: lowerQueue,
      queueStages,
      chatSettings: chatSettingsSeed,
      composer: lowerComposer,
      backgroundItems: drawnTurn.backgroundItems,
      codexGoal: state.codexGoal,
      backgroundStopPendingTaskIds,
      backgroundStopAllPending:
        state.pendingBackgroundStopAll !== null ||
        backgroundStopPendingTaskIds.size > 0,
      backgroundSessionStopPending: state.pendingBackgroundSessionStop !== null,
      fallback: lowerProviderFallback,
      // The transcript can retain an old refusal after the task retracts
      // the chat or its stream closes. Only offer retry on a current one.
      readOnlyReason:
        readOnlyReason === "unchecked" &&
        (retraction !== null ||
          state.fatalClose !== null ||
          connectionAccessVerdict.kind === "pending")
          ? "unchecked-elsewhere"
          : readOnlyReason,
    },
    todo: pinnedTodo,
    revertOnEdit,
    steerRestart,
    waitingSend,
    heldSends,
    unsentSends,
    teardownCommit: {
      open: teardownDialog !== null,
      choice: teardownDialog?.choice ?? "submit",
      holders: teardownDialog?.holders ?? [],
      immediateDisabled:
        pauseConfirmation || (!canAct && !inputClosed) || profile === null,
      refusalReason: teardownSendRefusalReason(canAct, profile !== null),
      onImmediate: () => {
        const armed = takeConsentedTeardownSubmit();
        if (armed === null) return;
        if (armed.ownerId !== node.id) {
          armed.input.settle(false);
          setTeardownDialog(null);
          return;
        }
        const { folders } = armed.input.send;
        const live = judgeGatedSend(folders);
        // The queued message's edit it was armed for has ended, its row begun
        // or removed: nothing is left to save, and the dialog says so. See
        // `GatedChatSend`.
        if (live === null) {
          armed.input.settle(false);
          setTeardownDialog(null);
          sayQueueEditDialogClosed(folders, handle.store.getState());
          return;
        }
        const disclosedHolders = teardownDialog?.holders ?? [];
        const drifted =
          worktreeCommitCaptureIsStale(armed.capture, live.capture) ||
          teardownHolderSetDrifted(disclosedHolders, live.holders);
        // Same bar as arming the dialog: a live draft that commits no rebind
        // has nothing left to re-consent to, so a drift that CLEARED the
        // rebind sends rather than re-disclosing holders forever.
        if (drifted && live.commitsRebind && live.holders.length > 0) {
          pendingSubmitRef.current = {
            input: armed.input,
            capture: live.capture,
            ownerId: node.id,
          };
          setTeardownDialog({
            fromEviction: armed.input.send.fromEviction,
            holders: live.holders,
            choice: teardownChoiceFor(armed.input.send.folders),
          });
          return;
        }
        setTeardownDialog(null);
        // Settled with the dispatch's own answer: a send the store refused is
        // reported as not sent, so the composer keeps its text for it.
        armed.input.settle(armed.input.send.dispatch(armed.input.send.submit));
      },
      onDismiss: () => {
        pendingSubmitRef.current?.input.settle(false);
        pendingSubmitRef.current = null;
        setTeardownDialog(null);
      },
    },
    fork: {
      open: forkTarget !== null,
      target: forkTarget,
      onOpenChange: handleForkOpenChange,
    },
  };
}

function awaitsEmptyTranscript(
  live: boolean,
  current: boolean,
  hasMessages: boolean,
  view: { readonly transcriptLoaded: boolean; readonly drawsOpening: boolean },
) {
  return (
    live &&
    !current &&
    !hasMessages &&
    view.transcriptLoaded &&
    !view.drawsOpening
  );
}

function useAwaitingTranscript(props: ChatSessionMessagesSurfaceProps) {
  const moving = use(ChatComputerMoving);
  const outcome = useTaskOutcome();
  return (
    moving &&
    (outcome?.returningFromRefusal ||
      (props.waitingForTranscript && !props.fatalClose))
  );
}

export interface ChatSessionMessagesSurfaceProps {
  readonly waitingForTranscript?: boolean;
  readonly canSwitchView?: boolean;
  readonly historyState?: ChatHistoryFact["state"];
  readonly readerSession?: ChatTranscriptReader | null;
  readonly snapshotLoaded: boolean;
  /**
   * A new task's first message draws the transcript before the snapshot
   * (`drawsOpening`): the body says only a failed or overdue load over it.
   */
  readonly opening?: boolean;
  /**
   * The old conversation the list draws (`CourierOldHistoryContext`), or
   * `null` when it draws none.
   */
  readonly oldHistory: ChatOldHistory | null;
  /** Whether a team environment owns the chat (`CourierTeamChatContext`). */
  readonly teamChat: boolean;
  /** Whether another person owns the chat (`CourierTeammateChatContext`). */
  readonly teammateChat: boolean;
  /** What the chat's workers changed, which `messages` hold. */
  readonly workerSkillChanges: WorkerSkillChangesByTurn;
  /** Whether the chat's message box takes a person's message: the tile's answer. */
  readonly messageInput: boolean;
  /** See `ChatMessagesProps.layoutHandleRef`. */
  readonly layoutHandleRef: RefObject<ChatTranscriptLayoutHandle | null> | null;
  /**
   * The chat session store, handed to the streaming "Thinking" label so it can
   * subscribe to the thinking-token estimate on its own - see
   * `ThinkingTokensSourceContext` for why a source and not the number.
   */
  readonly thinkingTokensSource: ThinkingTokensSource;
  readonly connectionStatus: StreamConnectionStatus;
  readonly fatalClose: FatalErrorDetails | null;
  /** Failed pre-snapshot attempts; see `ChatTilePreContent`. */
  readonly preSnapshotRetries: PreSnapshotRetryEvidence | null;
  readonly onRetry: () => void;
  /** See `ChatTileSessionViewProps.preContent`. */
  readonly preContent: ChatTilePreContentFrame | null;
  readonly restoreContext: ChatRestoreContextValue;
  readonly node: ChatSurfaceNode;
  /** The chat's live title, for the transcript's own announcements. */
  readonly taskTitle: string;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly tabHostId: string | null;
  /** The chat's owner, when the tile knows it. */
  readonly ownerUserId?: string | null;
  readonly workspaceRoots: ReadonlyArray<string>;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  /**
   * The running turn's id, or `null`. Seeds the "thinking" verb - see the pick
   * below for why it is the turn and not a count over `messages`.
   */
  readonly activeTurnId: string | null;
  /** The transcript index on the windowed line; `null` on the legacy line.
   *  See `ChatMessagesProps.transcriptWindow`. */
  readonly transcriptWindow: TranscriptWindow | null;
  readonly holdTranscriptOrdinal?: ChatSessionState["holdTranscriptOrdinal"];
  /** See `ChatMessagesProps.onRowsDrawn`. */
  readonly onRowsDrawn?: () => void;
  /** See `ChatMessagesProps.onReaderMoved`. */
  readonly onReaderMoved?: () => void;
  readonly transcriptJumpPending?: boolean;
  /** See `ChatMessagesProps.awaitsAccess`. */
  readonly awaitsAccess?: boolean;
  /** Viewport-driven hydration report; see `ChatMessagesProps`. */
  readonly onVisibleOrdinalRangeChange: (range: OrdinalRange | null) => void;
  /** Chat find's index-read hydration; see `ChatMessagesProps`. */
  readonly onFindReadOrdinalChange: (ordinal: number | null) => void;
  /** Which connection's snapshot established `messages`; see `ChatMessages`. */
  readonly baselineEpoch: number;
  /** Whether a range seated these rows; see `ChatMessages`. */
  readonly hydrationSequence: number;
  /** Rows rewritten while cold; see `ChatMessages`. */
  readonly coldRewrittenMessageIds: ReadonlySet<string>;
  readonly backgroundItems: ReadonlyArray<BackgroundItem> | undefined;
  readonly scrollRequest: ChatMessageScrollRequest | null;
  readonly onEndRequestTaken: (requestId: number) => void;
  readonly onScrollRequestSettled: (requestId: number) => void;
  readonly systemOverlayActive: boolean;
  readonly getMessageActions: (
    message: ChatMessageModel,
  ) => ChatMessageActions | null;
  readonly nextStepActions: NextStepActionHandler;
  readonly planActions: ChatPlanActionsContextValue;
  /** Measured height of the overlaid composer/queue/pinned/agents dock. */
  readonly composerOverlayHeight: number;
  /** See `ChatMessagesProps.subagentDrillIn`. */
  readonly subagentDrillIn: SubagentDrillIn;
}

type UsagePhase = "opening" | "live" | "clear";
function firstUsagePhase(input: {
  readonly opening: ChatTileOpening | null;
  readonly harnessId: string | null;
  readonly refused: boolean;
  readonly withdrawn: boolean;
}): UsagePhase {
  if (
    input.refused ||
    input.withdrawn ||
    (input.opening?.settings.harnessId ?? input.harnessId) === "cursor"
  )
    return "clear";
  return input.opening === null ? "live" : "opening";
}

function ContextUsageChipForChat(props: {
  readonly usagePhase: UsagePhase;
  readonly handle: ChatSessionStoreHandle;
  readonly session: DrawnSession;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): ReactNode {
  const usage = useStore(props.handle.store, selectContextUsage);
  const drawn = useStore(props.session, selectContextUsage);
  const providerUsage = useStore(props.session, selectProviderUsage);
  useRememberLiveUsage(props, usage);
  // The prompt often retires the opening before the first usage arrives.
  // Remember the empty track for this session only, never as a reading.
  const clear =
    props.usagePhase === "clear" ||
    providerUsage !== undefined ||
    computeEffectiveContextUsage(drawn) !== null;
  const awaiting = useDrawnOnce(
    props.handle,
    props.usagePhase === "opening" && !clear,
    clear,
  );
  return (
    <ContextUsageChip
      usage={drawn}
      providerUsage={providerUsage}
      awaitingFirstUsage={awaiting}
    />
  );
}

export function ChatSessionMessagesSurface(
  props: ChatSessionMessagesSurfaceProps,
): ReactNode {
  const sandboxHeader = useMemo(
    () => <SandboxReadyLineForChat chatId={props.node.id} />,
    [props.node.id],
  );
  const reader = props.readerSession?.store;
  const instanceId = props.node.instanceId;
  const visible = useTileBodyVisible();
  useLayoutEffect(() => {
    if (visible && reader) return displayChatStore(instanceId, reader.getState);
  }, [instanceId, reader, visible]);
  const courierSkin = useCourierSkin();
  const canSwitchView = props.canSwitchView ?? true;
  const pick = useLandedViewPick(props.node.id, courierSkin, canSwitchView);
  const fadeTarget = useViewSwitchFade({
    chatId: props.node.id,
    pick,
    courierSkin,
    shown: props.snapshotLoaded && visible,
  });
  const workingRow = props.messages.findLast(
    (message) => message.role === "assistant" && message.runState !== null,
  );
  const workingVerb = useWorkingVerb(
    workingRow?.workingVerbSeed ??
      `${props.node.id}:${props.activeTurnId ?? ""}`,
    workingRow !== undefined,
    props.activeTurnId,
  );
  const preContentSession = useChatMovePreContentSession(
    {
      epicId: props.epicId,
      tabId: props.viewTabId,
      chatId: props.node.id,
      sourceOwnerUserId: props.ownerUserId ?? undefined,
    },
    props.tabHostId,
    {
      fatalClose: props.fatalClose,
      connectionStatus: props.connectionStatus,
      retries: props.preSnapshotRetries,
      onRetry: props.onRetry,
    },
  );
  if (useAwaitingTranscript(props)) return <ChatWaitLine />;
  // Until the real `chat.subscribe` snapshot lands (~0.5s - the host is
  // local-first) the pre-content body owns this surface: the wait, the fatal
  // close the host will never follow with a snapshot, and the streak of failed
  // attempts a host that never closes fatally would otherwise spin on forever.
  // The snapshot then renders the user message + real turn state in one
  // transition. A new task's first message is the exception: its transcript
  // is drawn from the first frame, and the same list takes the snapshot.
  const preContent =
    props.snapshotLoaded || props.preContent === null ? null : (
      <ChatTilePreContent
        chatId={props.node.id}
        testId={`chat-tile-pre-content-${props.node.id}`}
        frame={props.preContent}
        session={preContentSession}
        calmWait={props.opening === true ? "transcript" : "body"}
      />
    );
  // A published copy's state is synthesized loaded, so it never waits: it has
  // no wait to narrate and no host session to retry.
  if (!props.snapshotLoaded && props.opening !== true) return preContent;
  const transcript = (
    <WorkerSkillChangesContext value={props.workerSkillChanges}>
      <CourierOldHistoryContext value={props.oldHistory}>
        <ChatMessages
          // A local switch starts a fresh list at its handed-over position.
          // Late facts update the list that already owns the viewport.
          key={pick}
          canSwitchView={canSwitchView}
          historyState={props.historyState}
          firstMessageHeader={sandboxHeader}
          taskTitle={props.taskTitle}
          taskId={props.node.id}
          epicId={props.epicId}
          hostId={props.tabHostId}
          readerSession={props.readerSession}
          payerHostId={props.tabHostId}
          messages={props.messages}
          transcriptWindow={props.transcriptWindow}
          holdTranscriptOrdinal={props.holdTranscriptOrdinal}
          onRowsDrawn={props.onRowsDrawn}
          transcriptJumpPending={props.transcriptJumpPending}
          awaitsAccess={props.awaitsAccess}
          onVisibleOrdinalRangeChange={props.onVisibleOrdinalRangeChange}
          onFindReadOrdinalChange={props.onFindReadOrdinalChange}
          baselineEpoch={props.baselineEpoch}
          layoutHandleRef={props.layoutHandleRef}
          hydrationSequence={props.hydrationSequence}
          coldRewrittenMessageIds={props.coldRewrittenMessageIds}
          backgroundItems={props.backgroundItems}
          scrollRequest={props.scrollRequest}
          onEndRequestTaken={props.onEndRequestTaken}
          onScrollRequestSettled={props.onScrollRequestSettled}
          onReaderMoved={props.onReaderMoved ?? null}
          getMessageActions={props.getMessageActions}
          nextStepActions={props.nextStepActions}
          instanceId={props.node.instanceId}
          visible={visible}
          systemOverlayActive={props.systemOverlayActive}
          composerOverlayHeight={props.composerOverlayHeight}
          subagentDrillIn={props.subagentDrillIn}
        />
      </CourierOldHistoryContext>
    </WorkerSkillChangesContext>
  );
  const messagesView = (
    <TranscriptFadeTargetContext value={fadeTarget}>
      <CourierTeamChatContext value={props.teamChat}>
        <CourierTeammateChatContext value={props.teammateChat}>
          <div className="contents" inert={use(ChatFirstPaintContext) !== null}>
            {transcript}
          </div>
        </CourierTeammateChatContext>
      </CourierTeamChatContext>
    </TranscriptFadeTargetContext>
  );
  return (
    <>
      {preContent}
      <ChatRestoreProvider value={props.restoreContext}>
        <MobileDrawerVisibleTilePaintReporter ready />
        <ChatPlanActionsContext.Provider value={props.planActions}>
          <WorkingVerbContext.Provider value={workingVerb}>
            <ThinkingTokensSourceContext.Provider
              value={props.thinkingTokensSource}
            >
              <ChatMarkdownLinkProvider
                tabId={props.viewTabId}
                workspaceRoots={props.workspaceRoots}
              >
                <DetailedBotScope chatId={props.node.id}>
                  <CourierConversationScope
                    enabled={courierSkin}
                    taskId={props.epicId}
                    chatId={props.node.id}
                    sessionHostId={props.tabHostId}
                    messageInput={props.messageInput}
                    loaded={props.fatalClose === null}
                    messages={props.messages}
                    transcriptWindow={props.transcriptWindow}
                  >
                    <ChatGreetingHeader
                      enabled={courierSkin}
                      taskId={props.epicId}
                      chatId={props.node.id}
                      opening={transcriptOpening(
                        props.messages,
                        props.transcriptWindow,
                      )}
                    >
                      {messagesView}
                    </ChatGreetingHeader>
                  </CourierConversationScope>
                </DetailedBotScope>
              </ChatMarkdownLinkProvider>
            </ThinkingTokensSourceContext.Provider>
          </WorkingVerbContext.Provider>
        </ChatPlanActionsContext.Provider>
      </ChatRestoreProvider>
    </>
  );
}

/** How long the transcript takes to fade in after a switch of views. */
const VIEW_SWITCH_FADE_MS = 150;

/**
 * Fades the transcript in, once, right after the person switched a bot's chat
 * between its conversation and its Detailed view: one animation of the new
 * list's opacity, started after the switch commits, with nothing left behind
 * for it to clear. Only a switch of the SAME chat's view, between two loaded
 * views on screen, while motion is on, fades; a first open, a remount (a tab
 * moved, a pane split, a reopen), a snapshot arriving, another chat taking the
 * pane and a hidden pane never do. A fade already playing is not started
 * again from nothing, and losing motion or the screen stops it at once.
 * Returns where the list hands its element.
 */
function useViewSwitchFade(input: {
  readonly pick: number;
  readonly chatId: string;
  readonly courierSkin: boolean;
  /** The transcript is loaded and its pane is on screen. */
  readonly shown: boolean;
}): (node: HTMLElement | null) => void {
  const { chatId, pick, courierSkin, shown } = input;
  const motionEnabled = useMotionEnabled();
  const nodeRef = useRef<HTMLElement | null>(null);
  const laidOutRef = useRef({ chatId, pick, courierSkin, shown });
  const fadeRef = useRef<Animation | null>(null);
  const setNode = useCallback((node: HTMLElement | null) => {
    // A list going away takes a settled fade with it, so nothing keeps its
    // element; a running one lets go of itself as it settles, below.
    if (node === null && fadeRef.current?.playState !== "running") {
      fadeRef.current?.cancel();
      fadeRef.current = null;
    }
    nodeRef.current = node;
  }, []);
  useLayoutEffect(() => {
    const before = laidOutRef.current;
    laidOutRef.current = { chatId, pick, courierSkin, shown };
    if (before.courierSkin !== courierSkin && before.pick === pick) {
      fadeRef.current?.cancel();
      fadeRef.current = null;
      return;
    }
    const switched =
      before.chatId === chatId &&
      before.courierSkin !== courierSkin &&
      before.shown &&
      shown;
    const node = nodeRef.current;
    if (!switched || !motionEnabled || node === null) return;
    // jsdom has no Web Animations.
    if (typeof node.animate !== "function") return;
    const playing = fadeRef.current;
    if (playing !== null && playing.playState === "running") return;
    const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: VIEW_SWITCH_FADE_MS,
      easing: "ease-out",
    });
    fadeRef.current = fade;
    // Let go of the fade, and with it the element it animates, once it has
    // settled either way: a cancel rejects `finished`.
    const release = (): void => {
      if (fadeRef.current === fade) fadeRef.current = null;
    };
    void fade.finished.then(release, release);
  }, [chatId, pick, courierSkin, shown, motionEnabled]);
  useLayoutEffect(() => {
    if (motionEnabled && shown) return;
    fadeRef.current?.cancel();
    fadeRef.current = null;
  }, [motionEnabled, shown]);
  return setNode;
}

const AGENT_MODEL_LOADING =
  "The agent's model is loading — try again in a moment.";

/**
 * Whether a message of the tile's own has to wait: for the chat's sandbox, the
 * account that pays, the model of a kept agent or the agent's install. `reason`
 * is what a button says meanwhile, `null` where there is nothing to say;
 * `refusal` answers it as of the call.
 */
function useTileSendWait(input: {
  readonly keptPicks: {
    readonly chat: KeptPicksChat;
    readonly agentModelUnresolved: boolean;
  };
  readonly sandboxSend: {
    readonly refusal: string | null;
    readonly refusalNow: () => string | null;
  };
  readonly agentInstall: ChatAgentInstall;
  readonly accountChangeRefusal: ChatSettingsWrites["accountChangeRefusal"];
  /** Why the account the message goes out on cannot pay for it yet. */
  readonly accountRefusal: string | null;
}): {
  readonly waits: boolean;
  readonly reason: string | null;
  readonly refusal: () => string | null;
} {
  const { sandboxSend, agentInstall, accountChangeRefusal } = input;
  const { accountRefusal } = input;
  const { chat, agentModelUnresolved } = input.keptPicks;
  const { refusalNow: sandboxRefusal } = sandboxSend;
  const { refusal: installRefusal } = agentInstall;
  const refusal = useCallback(
    () =>
      sandboxRefusal() ??
      accountChangeRefusal() ??
      accountRefusal ??
      (readKeptPicks(chat)?.agent?.model === ""
        ? AGENT_MODEL_LOADING
        : installRefusal()),
    [
      accountChangeRefusal,
      accountRefusal,
      chat,
      installRefusal,
      sandboxRefusal,
    ],
  );
  const reason =
    sandboxSend.refusal ??
    accountRefusal ??
    (agentModelUnresolved ? AGENT_MODEL_LOADING : agentInstall.reason);
  return {
    waits: reason !== null || agentInstall.installing,
    reason,
    refusal,
  };
}

function useChatTileComposerSettingsSeeds(input: {
  readonly currentEpicId: string;
  readonly persistedChatSettings: ChatRunSettings | null;
  readonly defaultRunSettings: ChatRunSettings;
  /** The provider an imported chat came from, `null` for a native chat. */
  readonly importedSourceProvider: ProviderId | null;
  /** The mode the host says this settings-less chat starts in, or `null`. */
  readonly initialPermissionMode: PermissionMode | null;
}) {
  // This tile's composer is bound to the TAB host for life, so its last-run
  // fallback seeds read that host's buckets and the on-send write below lands
  // in them - another host's remembered settings never leak into this tab.
  const tabHostId = useTabHostId();
  const { globalLastRunSettings, epicRunSettingsEntry, setEpicRunSettings } =
    useComposerRunSettingsStore(
      useShallow((state) => ({
        globalLastRunSettings: selectGlobalLastRunSettings(state, tabHostId),
        epicRunSettingsEntry: selectEpicRunSettingsEntry(
          state,
          input.currentEpicId,
          tabHostId,
        ),
        setEpicRunSettings: state.setEpicRunSettings,
      })),
    );
  const epicRunSettings =
    settingsFromEpicRunSettingsEntry(epicRunSettingsEntry);
  const { defaultRunSettings, importedSourceProvider, initialPermissionMode } =
    input;
  const composerFallbackSettingsSeed = useMemo(
    () =>
      fallbackSettingsSeedForChatComposer({
        epicRunSettings,
        globalLastRunSettings,
        defaultRunSettings,
        importedSourceProvider,
        initialPermissionMode,
      }),
    [
      epicRunSettings,
      globalLastRunSettings,
      defaultRunSettings,
      importedSourceProvider,
      initialPermissionMode,
    ],
  );
  const initialComposerSettings = currentSettingsForChatTile({
    liveSettings: null,
    editingQueueItemSettings: null,
    persistedChatSettings: input.persistedChatSettings,
    fallbackSettingsSeed: composerFallbackSettingsSeed,
    defaultRunSettings,
  });
  // Consumers (the send/steer paths) keep the pre-host 3-param shape; the tab
  // host is bound here, the single site that knows it.
  const setEpicRunSettingsForTabHost = useCallback(
    (epicId: string, settings: ChatRunSettings, updatedAt: number) =>
      setEpicRunSettings(epicId, tabHostId, settings, updatedAt),
    [setEpicRunSettings, tabHostId],
  );

  return {
    composerFallbackSettingsSeed,
    initialComposerSettings,
    setEpicRunSettings: setEpicRunSettingsForTabHost,
  };
}

function useChatWorkspaceAvailability(args: {
  readonly isCopy: boolean;
  /** The chat's sandbox rests and its next message wakes it. */
  readonly resting: boolean;
  /** The chat's host dropped it and its next message brings it back. */
  readonly dropped: boolean | undefined;
  /**
   * A new task's first message is on its way (`drawsOpening`): a message
   * typed now queues behind it and goes with the folders it was sent with.
   */
  readonly opening: boolean;
  readonly currentEpicId: string;
  readonly worktreeBinding: WorktreeBinding | null;
  readonly snapshotLoaded: boolean;
  readonly missingWorktreePaths: ReadonlyArray<string>;
}): {
  workspaceAvailability: WorkspaceComposerAvailability;
  inheritedFolder: string | null;
} {
  const client = useTabHostClient();
  const sendsPastTabHost = args.isCopy || args.resting || args.dropped === true;
  const epicWorkspaces = useChatSendGateWorkspaceBindingsForClient({
    client,
    epicId: args.currentEpicId,
    enabled: !sendsPastTabHost && client !== null,
  });
  const hostRecoversMissing = useHostRecoversMissingFolders(
    client,
    !sendsPastTabHost && args.missingWorktreePaths.length > 0,
  );
  // A resting chat - its published copy, or its live tile served at rest -
  // sends to its sandbox, whose workspace is checked on delivery. The tab
  // host's folders cannot decide that send: it serves the copy, or it is the
  // resting sandbox itself and answers nothing. A dropped chat's folders are
  // with its records, which its host brings back before it takes the message.
  if (sendsPastTabHost || args.opening)
    return {
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      inheritedFolder: null,
    };
  const epicWorkspaceCount =
    epicWorkspaces.data === undefined ? null : epicWorkspaces.data.rows.length;

  const workspaceAvailability = deriveWorktreeBindingWorkspaceAvailability(
    args.worktreeBinding,
    args.snapshotLoaded,
    { count: epicWorkspaceCount, didResolutionFail: epicWorkspaces.isError },
    sendBlockingMissingWorktreePaths(
      args.missingWorktreePaths,
      hostRecoversMissing,
    ),
  );
  const inheritedFolder =
    args.snapshotLoaded && !args.worktreeBinding?.entries.length
      ? inheritedFolderLabel(
          epicWorkspaces.data?.rows,
          epicWorkspaces.isError,
          workspaceAvailability.status === "checking",
        )
      : null;
  return { workspaceAvailability, inheritedFolder };
}
function inheritedFolderLabel(
  rows:
    | readonly {
        readonly isPrimary?: boolean;
        readonly workspacePath: string;
      }[]
    | undefined,
  failed: boolean,
  pending: boolean,
): string | null {
  const inherited = rows?.find((row) => row.isPrimary) ?? rows?.at(0);
  if (inherited) return workspaceFolderName(inherited.workspacePath);
  if (failed) return "Folders unavailable";
  return pending ? "" : null;
}

/**
 * What seeds this chat until (or unless) the chat's own settings do.
 *
 * For a native chat that is the last-used pair, epic-scoped first. An imported
 * chat overrides the PROVIDER with the one it was imported from - see
 * `importedChatSettingsSeed` - because a chat whose own settings never resolved
 * would otherwise continue a Codex transcript under whatever the user last ran.
 *
 * A chat the host names an initial permission mode for (a terminal agent
 * moved into chats without a model it could resolve) starts in that mode,
 * ahead of the remembered one; the toolbar clamps it to the picked harness as
 * it clamps any mode.
 *
 * Both readers of an unsettled chat's provider take this one answer: the lower
 * composer as its `fallbackSettingsSeed`, and the tile's own send paths through
 * `currentSettingsForChatTile`. A separate mount-time choice could
 * commit remembered settings ahead of the imported fallback.
 */
function fallbackSettingsSeedForChatComposer(input: {
  readonly epicRunSettings: ChatRunSettings | null;
  readonly globalLastRunSettings: ChatRunSettings | null;
  readonly defaultRunSettings: ChatRunSettings;
  readonly importedSourceProvider: ProviderId | null;
  readonly initialPermissionMode: PermissionMode | null;
}): ChatRunSettings | null {
  const remembered = input.epicRunSettings ?? input.globalLastRunSettings;
  const seed =
    input.importedSourceProvider === null
      ? remembered
      : importedChatSettingsSeed(
          remembered,
          input.defaultRunSettings,
          input.importedSourceProvider,
        );
  if (input.initialPermissionMode === null) return seed;
  return {
    ...(seed ?? input.defaultRunSettings),
    permissionMode: input.initialPermissionMode,
  };
}

function settingsFromEpicRunSettingsEntry(
  entry: ComposerRunSettingsEntry | null,
): ChatRunSettings | null {
  return entry === null ? null : entry.settings;
}

/**
 * Commits the mount-time seed as the chat's live composer settings, once.
 *
 * The resolved-model gate is what lets an imported chat's provenance survive
 * this hop: `importedChatSettingsSeed` names the source provider and no model,
 * so nothing is committed here and the toolbar resolves that provider's own
 * catalog default instead. Committing an unresolved seed would freeze a model
 * this hook only guessed, and `state.currentComposerSettings` outranks the
 * composer's fallback seed for the rest of the chat's life.
 */
function useInitializeChatComposerSettings(input: {
  readonly snapshotLoaded: boolean;
  readonly currentComposerSettings: ChatRunSettings | null;
  readonly initialSettings: ChatRunSettings;
  readonly setCurrentComposerSettings: (settings: ChatRunSettings) => void;
}): void {
  const {
    snapshotLoaded,
    currentComposerSettings,
    initialSettings,
    setCurrentComposerSettings,
  } = input;
  useEffect(() => {
    if (!snapshotLoaded) return;
    if (currentComposerSettings !== null) return;
    if (!chatRunSettingsModelResolved(initialSettings)) return;
    setCurrentComposerSettings(initialSettings);
  }, [
    currentComposerSettings,
    initialSettings,
    setCurrentComposerSettings,
    snapshotLoaded,
  ]);
}

function chatRunSettingsModelResolved(settings: ChatRunSettings): boolean {
  return settings.model.length > 0;
}

/**
 * What this chat runs its next turn under, most specific source first.
 *
 * `fallbackSettingsSeed` is the single slot the remembered pair and an imported
 * chat's provenance share (see `fallbackSettingsSeedForChatComposer`), and it
 * sits BELOW `persistedChatSettings` on purpose: a chat whose own
 * `ChatRunSettings` resolved has already committed to a provider, and neither a
 * remembered pair nor a provenance guess may overrule it. Above that slot is
 * only what the user is doing right now - a live toolbar edit, or the queue
 * item open for editing.
 */
function currentSettingsForChatTile(input: {
  readonly liveSettings: ChatRunSettings | null;
  readonly editingQueueItemSettings: ChatRunSettings | null;
  readonly persistedChatSettings: ChatRunSettings | null;
  readonly fallbackSettingsSeed: ChatRunSettings | null;
  readonly defaultRunSettings: ChatRunSettings;
}): ChatRunSettings {
  return (
    input.liveSettings ??
    input.editingQueueItemSettings ??
    input.persistedChatSettings ??
    input.fallbackSettingsSeed ??
    input.defaultRunSettings
  );
}

/** The box's starting values: the chat's, with what is kept on top. */
function seedUnderKeptPicks(
  seed: ChatRunSettings | null,
  own: ChatRunSettings,
  kept: KeptPick | null,
): ChatRunSettings | null {
  return kept === null ? seed : withPick(seed ?? own, kept);
}

function useCachedCollaborators(
  epicId: string,
): SenderDisplayContext["collaborators"] {
  // Cache-only read (`enabled: false` below) must key where the cache is
  // WRITTEN, not where this tile happens to be bound: `epic.listCollaborators`
  // is only ever filled by the sidebar tree and the sharing panel, both keyed
  // on the Epic SESSION's host (`useEpicSessionHostClient`). The tab's host
  // owns the transcript, not the collaborator list - a tile bound to a
  // different host than the session (host B tile in an Epic served from A)
  // would key its read on B, which nobody ever populates, and collaborators
  // would stay permanently empty.
  const client = useEpicSessionHostClient();
  const viewerUserId = useCloudChatViewerId();
  const { data, error } = useHostQuery({
    ...epicCollaboratorsQueryScope(epicId, viewerUserId),
    client,
    options: { enabled: false, poll: false },
  });
  return useMemo(
    () =>
      flattenCollaborators(
        canReadCachedCollaborators(error) ? (data?.collaborators ?? []) : [],
      ),
    [data, error],
  );
}

function stillOpeningSeed(
  chat: OpeningChat,
  messageId: string,
  clientActionId: string,
  live: ChatSessionState,
): boolean {
  const current = selectOpeningHandoff(
    useInitialChatHandoffStore.getState(),
    chat,
  );
  if (current)
    return (
      current.messageId === messageId &&
      current.clientActionId === clientActionId
    );
  const delivery = live.messageDelivery;
  return (
    delivery?.messageId === messageId &&
    (delivery.state.phase === "pending" || delivery.state.phase === "preparing")
  );
}
