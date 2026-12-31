import { confirmLiveDraftStop } from "@/stores/epics/initial-chat-handoff-store";
import type { OpeningTarget } from "@/stores/chats/opening-stop";
import { OpeningStopContext } from "@/components/chat/opening-stop-context";
import { ChatComputerMoving } from "@/hooks/epic/use-task-computer-move";
import { OlderComputerNotice } from "./older-computer-notice";
import {
  useChatCloneOffer,
  useMayMoveChat,
  type ChatOfferSource,
} from "./use-chat-clone-offer";
import { CHAT_EDITOR_CLASS } from "@/components/chat/composer/composer-frame";
import { COMPOSER_EDITOR_CLASSNAME } from "@/components/home/composer/composer-editor-classnames";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer";
import { normalizeComposerContentWithSelection } from "@/lib/composer/composer-content-normalizer";
import { containsImageAtoms } from "@/lib/composer/image-atoms";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ImageAttachmentWarning } from "@/components/chat/composer/image-attachment-warning";
import { useGuiHarnessModelsQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { findSelectedModel } from "@/components/home/data/landing-options";
import { selectedModelRejectsImageAttachments } from "@/lib/composer/chat-run-settings";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useHeldComposerFact } from "@/stores/composer/held-composer-draft";
import { FirstComposerContext } from "@/components/chat/chat-first-paint";
import { dropStartupKeysFor } from "@/lib/composer/startup-keys";
import { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import { usePoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { releaseHeldNewBotHost } from "@/lib/composer/new-bot-pick";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { TeamEpicPersonalLine } from "@/components/chat/composer/team-epic-personal-line";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Lock, X } from "lucide-react";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { useChatMigrationRetry } from "@/components/epic-canvas/use-chat-migration-retry";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  chatPowersNotice,
  conflictChatNotice,
  conflictReportContext,
  setAsideReportContext,
  unavailableAccessNotice,
  unavailableAccessReportContext,
  uncheckedReportContext,
  unconfirmedAccessNotice,
} from "@/lib/bots-in-tasks/chat-powers";
import { HostUpdateAction } from "@/components/settings/host-scope/host-update-required-action";
import { useHostAnswersNow } from "@/hooks/chats/use-chat-move-destinations";
import {
  OlderComputerCloneAction,
  type NoticeChat,
} from "./older-computer-clone-action";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";
import { CHAT_COMPUTER_RETURN } from "./published-chat-lock-reason";
import {
  PaneActivationFocusIntentContext,
  usePaneActivationFocusIntent,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import { MessageBotButton } from "./message-bot-button";
import { WorkerRoleButtons } from "@/components/chat-role-change/worker-role-buttons";
import { StopTurnButton } from "@/components/home/composer/composer-send-button";
import {
  ChatReadOnlyReasonContext,
  type ChatReadOnlyReason,
} from "./chat-read-only-reason-context";
import {
  ChatSandboxFooterBlocksComposerContext,
  ChatSandboxLineContext,
  ChatStateLineContext,
  type ChatStateLine,
} from "./chat-state-line";
import type {
  BackgroundItem,
  ChatActiveTurn,
  ChatApprovalState,
  ChatFileEditApprovalState,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { InterviewAnswer } from "@traycer/protocol/persistence/epic/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  type ChatComposerProps,
  type ChatComposerSideChatInput,
  type ChatComposerSubmitInput,
} from "@/components/chat/composer/chat-composer";
import { ChatComposerInSlot } from "@/components/chat/composer/opening-chat-composer";
import { ChatComposerBannerPortalProvider } from "@/components/chat/composer/chat-composer-banner-portal";
import {
  ComposerCompositionContext,
  useChatTileComposition,
} from "@/components/chat/composer/composer-composition";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { useKeyboardFocusLayoutWithin } from "@/hooks/ui/use-keyboard-focus-layout";
import { AnsweredAbove } from "@/components/chat/segments/answered-above";
import { SubagentContinueAsChatButton } from "@/components/chat/segments/subagent-continue-as-chat-button";
import type { SubagentDockView } from "@/components/chat/segments/subagent-open-as-chat";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ChatProviderFallbackState } from "@/components/chat/fallback/fallback-state";
import { ChatLowerDock } from "@/components/chat/chat-lower-dock";
import {
  ChatDockRowLeadContext,
  type ChatDockRequestsLine,
  type ChatDockRowLead,
} from "@/components/chat/chat-dock-compact-context";
import { QueueMessageInputContext } from "@/components/chat/queue-message-input-context";
import { CHAT_SANDBOXES_ROW_CLASS } from "@/components/chat/chat-sandboxes-panel";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import { dockMemberMaterialised } from "@/components/chat/chat-dock-fold";
import {
  useOwnerPrItems,
  type OwnerPrItem,
} from "@/hooks/pr/use-owner-pr-references";
import type { ChatDockSection } from "@/lib/chat/chat-dock-sections";
import { useShortLandscape } from "@/hooks/ui/use-short-landscape";
import {
  type ChatLowerSurfaceTopSpacing,
  type ChatPinnedStackTopSpacing,
} from "@/components/chat/chat-pinned-stack";
import type { PinnedTodoSnapshot } from "@/components/chat/chat-pinned-todos";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { TASK_MOVING_MESSAGE } from "@/lib/task-move/task-move-progress";
import {
  useAgentStopControls,
  type AgentRow,
} from "@/hooks/agent/use-agent-stop-controls";
import { useAgentStop } from "@/hooks/agent/use-stop-agent-mutation";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { StopChildrenDialog } from "@/components/chat/chat-stop-children-dialog";
import { ConfirmTurnStop } from "@/components/chat/confirm-turn-stop";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { ChatStopConfirmationTarget } from "@/stores/chats/chat-turn-lifecycle";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { PendingInterviewCard } from "@/components/chat/segments/pending-interview/pending-interview-card";
import { CourierQuestionCard } from "@/components/courier/courier-pending-cards";
import { courierAsksSimply } from "@traycer/protocol/host/agent/gui/courier-question-shape";
import {
  CourierLineContext,
  useCourierLine,
  useCourierSkin,
  useCourierWorking,
} from "@/components/courier/courier-skin-context";
import { useIsCourierChat } from "@/components/courier/use-courier-chat";
import {
  useCourierComposerSubmit,
  whenTaken,
  type ComposerSubmit,
} from "@/components/courier/courier-reply-send";
import { heldReplyQuoteOf } from "@/components/courier/courier-reply-quote";
import { QueueEditReplyQuoteContext } from "@/components/courier/use-reply-quote-edit";
import {
  CourierWorkerList,
  CourierWorkingLine,
  CourierWorkingStatus,
} from "@/components/courier/courier-working-line";
import { courierWorkerSections } from "@/components/courier/courier-worker-sections";
import {
  useWorkerListOpen,
  type WorkerList,
} from "@/stores/task-bots/working-agents-open-store";
import {
  ComposerTopJoinContext,
  type ComposerTopJoin,
} from "@/components/home/composer/composer-top-join-context";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import {
  useCourierWorkerLists,
  type CourierWorkerLists,
} from "@/components/courier/courier-worker-lists";
import {
  CourierWorkingAnnouncer,
  type CourierWorkPhase,
} from "@/components/courier/courier-working-announcer";
import {
  useAppFullscreenBlocker,
  useFullscreenBlocker,
} from "@/lib/sandbox/overlay-owner";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { UnanswerableInterviewNotice } from "@/components/chat/segments/pending-interview/unanswerable-interview-notice";
import { ComposerSlotApprovalQueue } from "@/components/chat/segments/composer-slot-approval-queue";
import { useApprovalSettingsReach } from "@/components/chat/segments/use-approval-settings-reach";
import {
  ChildRequestSlot,
  OpenRequestsSheetChip,
  OpenRequestsStepper,
} from "@/components/chat/open-requests-bar";
import { OpenRequestsReader } from "@/components/chat/open-requests-reader";
import {
  OpenRequestsShownContext,
  leaveRequests,
  useOpenRequestsShown,
  useOpenRequestsShownSlot,
  useStandingChild,
  type OpenRequestsShown,
} from "@/components/chat/open-requests-shown";
import type { AutoModeRuleDraftWorkspace } from "@/lib/auto-mode/auto-mode-rule-copy";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";
import { ComposerSlotFileEditApprovalQueue } from "@/components/chat/segments/composer-slot-file-edit-approval-queue";
import {
  ComposerReadonlyWorkspaceModeRow,
  ComposerRowLead,
} from "@/components/home/composer/composer-workspace-mode-row";
import {
  chatBackgroundSectionVisible,
  lowerScrollRegionMaxHeightClass,
  lowerSurfaceFrame,
  type LowerSurfaceFrame,
  type LowerSurfaceFrameInput,
} from "@/lib/chat/chat-lower-scroll-budget";
import type { WorkspaceComposerAvailability } from "@/lib/composer/workspace-composer-availability";
import type { ComposerFilesSupply } from "@/components/chat/composer/use-chat-composer-submit";
import {
  CHECKING_ACCESS_COPY,
  type ChatAccessWait,
} from "@/stores/chats/chat-access-wait";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { usePortForwardsForChat } from "@/stores/port-forwards/port-forwards-for-chat";
import { useChatAgentSandboxes } from "@/hooks/sandboxes/use-chat-agent-sandboxes";
import type { ChatSandboxStart } from "@/hooks/sandboxes/use-chat-sandbox-start";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  useHeldManagedCommandsForChat,
  useManagedCommandsForChat,
  useRunningManagedCommandsForChat,
} from "@/stores/managed-commands/managed-commands-for-chat";
import { cn } from "@/lib/utils";
import {
  ChatComposerDeliveryStatus,
  ChatReconnectClock,
} from "@/components/chat/composer/chat-composer-delivery-status";
import { ChatComposerOpencodeLineHeld } from "@/components/chat/composer/chat-composer-opencode-line-held";
import {
  clearChatLiveMove,
  useChatLiveMove,
} from "@/lib/chats/chat-live-move-state";
import { useChatLiveTransferCatchingUp } from "@/lib/chats/chat-serving-witness";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useOpenChangeHost } from "./use-open-change-host";
import type { ChatBoxSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import type {
  PendingInterviewView,
  UnanswerableInterviewView,
} from "./chat-tile-types";
import {
  approvalAwaitingJudge,
  composerHasBlockingApprovals,
  humanActionableApprovals,
  visibleComposerApprovals,
} from "./chat-approval-visibility";
import {
  failedManagedCommandPulseToken,
  useChatDockChrome,
} from "./use-chat-dock-chrome";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";

type ComposerSlotBottomSpacing = "normal" | "none";

export interface ChatLowerInteractionSurfacesProps {
  readonly pullRequests?: readonly OwnerPrItem[] | null;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly chatId: string;
  /**
   * The tile's bound host, made explicit for chat-session state lookups.
   * Must match the surrounding TabHostProvider used for stop requests.
   */
  readonly hostId: string;
  readonly runtime: ChatLowerRuntimeState;
  readonly access: ChatLowerAccessState;
  readonly turn: ChatLowerTurnState;
  readonly interview: ChatLowerInterviewState;
  readonly approvals: ChatLowerApprovalsState;
  readonly queue: ChatLowerQueueState;
  readonly composer: ChatLowerComposerState;
  readonly todo: PinnedTodoSnapshot | null;
  /** A Codex chat's goal (`chat.subscribe@1.67`), `null` when it has none. */
  readonly codexGoal: CodexGoal | null;
  readonly restoreContext: ChatRestoreContextValue;
  /**
   * The chat's provider-fallback state, straight off the frame.
   *
   * It reaches two places from here and only two: the retry row that sits above
   * the dock, and the composer's banner slot (the grace card and the
   * switch-back offer). Threaded as one group rather than two props because
   * both fields travel the same hops and appear and vanish together.
   */
  readonly providerFallback: ChatProviderFallbackState;
  readonly backgroundItems: ReadonlyArray<BackgroundItem> | undefined;
  readonly backgroundStopPendingTaskIds: ReadonlySet<string>;
  readonly backgroundStopAllPending: boolean;
  readonly backgroundSessionStopPending: boolean;
  readonly onBackgroundItemClick: (item: BackgroundItem) => void;
  /**
   * Set while a subagent card's conversation covers the transcript, `null`
   * while the transcript itself is showing.
   *
   * Everything this surface draws belongs to the PARENT chat: its model, its
   * context, its workspace, its queue, its running work, and a composer that
   * messages it. Under a subagent's conversation all of that reads as the
   * subagent's, and none of it is - a message typed there went to the parent
   * and queued behind its running turn. So one notice stands in for both,
   * saying whose conversation this is and how to get back: the dock is hidden
   * and the composer is not mounted.
   * Approvals and interview questions stay: one of them may be what the
   * subagent on screen is blocked on.
   */
  readonly subagentView: SubagentDockView | null;
}

export interface ChatLowerRuntimeState {
  readonly snapshotLoaded: boolean;
  /**
   * A new task's first message stands in for the snapshot (`drawsOpening`):
   * the box and the working line show, and Enter queues behind it.
   */
  readonly opening?: boolean;
  /**
   * A live move (`chat.continueHere` or live transfer catchup) keeps the
   * conversation mounted and locks only the composer until live.
   */
  readonly movingInPlace?: boolean;
  /**
   * The chat is drawn as loaded while its host still asks whether the reader
   * may open it (`useOpeningText`). The box shows and takes text; nothing in it
   * sends, or starts the agent, before the first snapshot.
   */
  readonly awaitsAccess?: ChatAccessWait | undefined;
}

export interface ChatLowerAccessState {
  /** A published copy's owning computer, when its tile binds to a read peer. */
  readonly ownerHostId?: string;
  readonly ownerUserId?: string | null;
  /**
   * The sandbox this chat's next message wakes, or the one its box waits for;
   * only the composer can enqueue a message for it.
   */
  readonly restingSandbox?: ChatBoxSandbox;
  /** Why nobody sends from this box now because of its sandbox. */
  readonly sandboxSendRefusal?: string | null;
  readonly onStartSandbox?: ChatSandboxStart["start"];
  /**
   * Whether a message is parked while the host brings the chat's records back
   * (`useEvictedChatSend`), so the composer takes one even from the pool's
   * session, which takes none itself.
   */
  readonly parksEvictedSend?: boolean;
  readonly awayDraft?: string | null;
  /** The serving host has a copy, not authority over the owner's workspace. */
  readonly isCopy: boolean;
  /**
   * Whether the notice in the message box's place offers the move. A published
   * copy's own tile offers it in the banner above the chat instead.
   */
  readonly noticeOffersMove?: boolean;
  /** The owner's published copy can give way to a live message box. */
  readonly reserveComposer?: boolean;
  readonly isViewer: boolean;
  /**
   * The chat's sandboxes offer this person Open only. Unlike `isViewer`, a
   * viewer who may park a message in a resting chat stays read-only here.
   */
  readonly sandboxesReadOnly: boolean;
  readonly canAct: boolean;
  /**
   * Why this surface cannot be typed into, when the reason is not the ordinary
   * one. Null means the ordinary one - a viewer's permission - and the notice
   * says so itself.
   *
   * A reason rather than a second boolean because the states are not
   * alternatives to each other: "you may only watch this chat" and "this chat
   * lives on a machine that is asleep, and you are reading its last backup"
   * are both read-only, and telling a user the first when the second is true
   * sends them looking for a permission to ask for.
   */
  readonly readOnlyNotice: string | null;
  /**
   * Whether a person may write to this chat at all: false for a chat whose
   * stated kind is `agent`, which takes its work from its bot. No message
   * box, no queued edit or steer; Stop, approvals and a pending question keep
   * their own gates.
   */
  readonly messageInput: boolean;
  /** True while an open connection awaits its own snapshot's access verdict. */
  readonly accessPending: boolean;
  /** Re-subscribes the chat stream to refresh an unconfirmed or unavailable verdict. */
  readonly onRetryAccess: (() => void) | undefined;
}

/** What stands where an agent's message box would be. */
export const AGENT_CHAT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";

/**
 * Whether Send is open. Owner controls (`canAct`) keep the host's last answer
 * while the verdict in force is pending; Send waits for that verdict.
 */
function sendOpen(access: ChatLowerAccessState): boolean {
  return access.canAct && !access.accessPending;
}

/**
 * Why the composer's send is blocked, for the send button's tooltip. `canAct`
 * folds role and connection: a viewer can never act; a non-viewer with
 * `canAct === false` means the chat stream is not open (host reconnecting
 * after a drop / renderer resume) or the host has not answered yet.
 */
function chatSendDisabledHint(
  access: ChatLowerAccessState,
  chatKind: ChatTitleKind,
): string | null {
  if (sendOpen(access)) return null;
  if (access.accessPending) return CHECKING_ACCESS_COPY;
  if (access.readOnlyNotice !== null) return access.readOnlyNotice;
  if (access.isViewer)
    return `You have view-only access to this ${chatNoun(chatKind)}`;
  return "Wait for the chat to reconnect, then try again.";
}

export interface ChatLowerTurnState {
  readonly openingStop?: (() => OpeningTarget | null) | null;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  /** Host-projected same-turn steering capability of the running turn's harness. */
  readonly steerCapable: boolean;
  /**
   * Whether the tab's negotiated `chat.subscribe` version understands
   * `after_safe_point` (host handshake minor >= 5). Gates whether `Mod-Enter`
   * can steer at all, keeping a new renderer from steering a <=1.4 host.
   */
  readonly steerProtocolSupported: boolean;
  /**
   * Whether that same negotiated line can carry `permissionMode: "auto"`
   * (`@1.12`), or `null` while the session cannot say. A sibling of
   * `steerProtocolSupported` in every respect - same line, same per-session
   * scope - and it gates whether the toolbar may OFFER Auto at all.
   */
  readonly autoPermissionModeProtocolSupported: boolean | null;
  readonly ultracodeProtocolSupported: boolean;
  /** Own live stream's draft-blob bridge capability. */
  readonly getDraftBlobBridgeSupported: () => boolean;
  readonly getQueuedSteerRestartConfirmationSupported?: () => boolean;
  /** Reads the live session: a steer with other settings ends the turn. */
  readonly getSteerWithOtherSettingsEndsTurn?: () => boolean;
  /** Reads the live active turn at submit time for the Cmd+Enter drift check. */
  readonly getActiveTurnForSteer: () => ChatActiveTurn | null;
  /** Reads the live turn lifecycle, including ID-less activation boundaries. */
  readonly getStopConfirmationTarget: () => ChatStopConfirmationTarget;
  readonly stopDisabled: boolean;
  /** The toolbar offers Stop only while a handler is available. */
  readonly onStopTurn: (() => string | null) | null;
}

export interface ChatLowerInterviewState {
  readonly pending: PendingInterviewView | null;
  // True while an answer/skip for the pending block is in flight or accepted
  // but unresolved (derived from the chat session's pending/accepted actions).
  // Gates the card so the same action cannot be double-sent.
  readonly isBusy: boolean;
  // Host-pending interviews with no answerable card in this transcript. Non-
  // empty means the chat is send-locked with nothing to answer, so the escape-
  // hatch notice renders above whatever else occupies the composer slot.
  readonly unanswerable: ReadonlyArray<UnanswerableInterviewView>;
  // True while a dismissal for any `unanswerable` block is in flight.
  readonly unanswerableBusy: boolean;
  readonly onAnswer: (
    blockId: string,
    answers: ReadonlyArray<InterviewAnswer>,
  ) => string | null;
  readonly onSkip: (
    blockId: string,
    reason: string,
    draftAnswers: ReadonlyArray<InterviewAnswer> | undefined,
  ) => string | null;
  /** External jump targeting the pending composer card, or null when none. */
  readonly highlightedBlockId: string | null;
  /** Advances on each jump so a repeat to the same card restarts the pulse. */
  readonly highlightedGeneration?: number;
}

export interface ChatLowerApprovalsState {
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly onFileEditDecision: (approvalId: string, approved: boolean) => void;
  readonly onApprovalDecision: (approvalId: string, approved: boolean) => void;
  /** External jump targeting a pending composer approval row, or null. */
  readonly highlightedApprovalId: string | null;
  /** Advances on each jump so a repeat to the same row restarts the pulse. */
  readonly highlightedGeneration?: number;
  /** Where this chat runs, for the rules an approval card drafts. */
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  /** Opens Settings from an approval card's links. */
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}

export interface ChatLowerQueueState {
  readonly editingItem: OpenChatQueuedPromptItem | null;
  readonly editingItemId: string | null;
  /** Saving the edit changes the queued message's folders. */
  readonly editChangesWorkspace: boolean;
  /** The edit's folders cannot be saved on this host; see `QueueEditWorkspace`. */
  readonly editFoldersBlocked: boolean;
  readonly value: ChatSessionState["queue"];
  readonly onEdit: (item: OpenChatQueuedPromptItem) => void;
  readonly onCancel: (item: OpenChatQueuedItem) => void;
  readonly onAbortSteer: (item: OpenChatQueuedPromptItem) => void;
  readonly onCancelEdit: () => void;
  readonly onStopBackgroundItem: (taskId: string) => string | null;
  readonly onStopAllBackgroundItems: () => string | null;
  readonly onStopBackgroundSession: () => string | null;
  readonly onReorder: (
    item: OpenChatQueuedItem,
    beforeQueueItemId: string | null,
  ) => void;
  readonly onLegacyResume: (() => string | null) | null;
  readonly onSteerNow: (item: OpenChatQueuedPromptItem) => void;
}

export interface ChatLowerComposerState {
  readonly sessionSettingsSeed: ChatRunSettings | null;
  readonly fallbackSettingsSeed: ChatRunSettings | null;
  readonly defaultsSignedOutAccount?: boolean;
  readonly nodeId: string;
  readonly isActive: boolean;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly runWorkingDirectory: string | null;
  readonly fallbackToGlobalMentionRoots: boolean;
  readonly currentEpicId: string;
  readonly tabBlockedRef?: ChatComposerProps["tabBlockedRef"];
  readonly onSubmitMessage: (
    input: ChatComposerSubmitInput,
  ) => boolean | Promise<boolean>;
  readonly supplyFiles: ComposerFilesSupply;
  /**
   * `/btw` / `/side`: ask aside (`startSideChat`); see the composer's
   * `onSideChat`. `null` in the assistant task, which holds one chat.
   */
  readonly onSideChat:
    | ((input: ChatComposerSideChatInput) => boolean | Promise<boolean>)
    | null;
  readonly onClone: () => void;
  readonly onSettingsChange: ChatComposerProps["onSettingsChange"];
  readonly keptPicks?: ChatComposerProps["keptPicks"];
  /** An Auto picked for this chat is not in force yet; the box shows its mode. */
  readonly keptAutoLate?: boolean;
  /**
   * The Location / Mode+branch / Environment chip cluster (+ context usage).
   * It changes the chat's folders on the host serving it, so over a copy it is
   * the last known one, to read only, or `null`.
   */
  readonly workspaceControls: ReactNode;
  readonly workspaceAvailability: WorkspaceComposerAvailability;
  /**
   * Opens the fork dialog on these hosts only, from the Personal-settings line
   * in a team's task.
   */
  readonly onContinueOnTeamHosts: (teamHostIds: ReadonlySet<string>) => void;
}

interface ComposerSurfaceModel {
  readonly ownerHostId: string;
  /**
   * The view tab this composer is rendered in. Reaches the composer only for
   * the provider re-auth banner's terminal sign-in: the host creates the PTY
   * and the banner has to open THAT session as a tile in ITS OWN view. In a
   * split view each pane renders its own banner, so a banner that used the
   * app-wide active view would open the terminal in the other pane.
   */
  readonly viewTabId: string;
  readonly runtime: ChatLowerRuntimeState;
  readonly access: ChatLowerAccessState;
  readonly turn: ChatLowerTurnState;
  readonly interview: ChatLowerInterviewState;
  readonly approvals: ChatLowerApprovalsState;
  readonly queue: ChatLowerQueueState;
  readonly composer: ChatLowerComposerState;
  readonly providerFallback: ChatProviderFallbackState;
  readonly pendingApprovalCount: number;
  readonly hasPendingApprovals: boolean;
  /** See `ChatLowerInteractionSurfacesProps.subagentView`. */
  readonly subagentView: SubagentDockView | null;
}

interface ComposerSurfaceLayout {
  readonly topSpacing: ChatLowerSurfaceTopSpacing;
  readonly slotBottomSpacing: ComposerSlotBottomSpacing;
}

/**
 * The chat composer's bottom strip: where this chat runs, then how much
 * context is left. The chat's view eye floats over its conversation.
 *
 * The compact chips used to close the left cell, hard against the
 * context-usage cluster. They live above the composer now (A12, L-97), which
 * is where the artifact draws them and where they are adjacent to the rows
 * they open - so this row is back to the two leaves it names.
 */
export function ChatDockWorkspaceControls(props: {
  /** The host + workspace picker cluster, first and left-aligned. */
  readonly hostWorkspaceSelector: ReactNode;
  /** The context-usage leaf, which owns the row's trailing cell. */
  readonly usageChip: ReactNode;
}): ReactNode {
  return (
    <>
      {/* No passive marker on this cell: the host / workspace label marks its
          own root instead - see `host-workspace-selector.tsx`. */}
      <ComposerRowLead eye={null}>
        {props.hostWorkspaceSelector}
      </ComposerRowLead>
      {props.usageChip}
    </>
  );
}

/** Keep host PR updates local to the composer, outside the transcript. */
export const ChatTileLowerSurfaces = memo(function ChatTileLowerSurfaces(
  props: ChatLowerInteractionSurfacesProps & { readonly courierChat: boolean },
) {
  const pullRequests = useOwnerPrItems({
    hostId: props.hostId,
    epicId: props.epicId,
    ownerId: props.chatId,
    ownerKind: "chat",
    enabled: props.courierChat,
  });
  return (
    <ChatLowerInteractionSurfaces {...props} pullRequests={pullRequests} />
  );
});

/**
 * Memoized: a stream frame that changes none of these props (the transcript's
 * own frames) re-renders the tile body above, not the composer and queues.
 */
export const ChatLowerInteractionSurfaces = memo(
  function ChatLowerInteractionSurfaces(
    props: ChatLowerInteractionSurfacesProps,
  ) {
    // A bot's chat has its line above the message box in either view.
    const inheritedLine = useCourierLine();
    const courierChat = useIsCourierChat(props.chatId);
    const requestsSlot = useOpenRequestsShownSlot(props.epicId, props.chatId);
    // The provider re-renders on its own reads (the workers' failures, each
    // under its host); the body below is memoized on these same props, so
    // only a change in the lists it provides reaches it.
    return (
      <CourierLineContext value={inheritedLine || courierChat}>
        <CourierWorkersProvider epicId={props.epicId} chatId={props.chatId}>
          <OpenRequestsShownContext value={requestsSlot}>
            <ChatLowerInteractionSurfacesBody {...props} />
          </OpenRequestsShownContext>
        </CourierWorkersProvider>
      </CourierLineContext>
    );
  },
);

const ChatLowerInteractionSurfacesBody = memo(
  function ChatLowerInteractionSurfacesBody(
    props: ChatLowerInteractionSurfacesProps,
  ) {
    const stopControls = useAgentStopControls({
      epicId: props.epicId,
      rootAgentId: props.chatId,
    });
    const activeAgents = stopControls.descendants;
    const courierLine = useCourierLine();
    const tabHostClient = useTabHostClient();
    const agentStop = useAgentStop(tabHostClient);
    const [stopConfirmation, setStopConfirmation] = useState<{
      readonly kind: "turn" | "children";
      readonly agentsAtOpen: ReadonlyArray<AgentRow>;
      readonly target: ChatStopConfirmationTarget;
      readonly readTarget: () => ChatStopConfirmationTarget;
    } | null>(null);
    const { kind: stopKind, agentsAtOpen } = stopConfirmation ?? {
      kind: null,
      agentsAtOpen: activeAgents,
    };
    // The SAME signal that puts Stop beside Send (`composer-send-button`), so
    // the confirmation exists exactly where the mis-tap does and desktop is
    // untouched by construction rather than by a second rule agreeing with the
    // first.
    const phoneLayout = useIsMobileViewport();

    // Destructure the turn prop for stable use in callbacks
    const turnOnStopTurn = props.turn.onStopTurn;
    const turnActiveTurnStatus = props.turn.activeTurnStatus;
    const turnStopDisabled = props.turn.stopDisabled;
    const turnSteerCapable = props.turn.steerCapable;
    const turnSteerProtocolSupported = props.turn.steerProtocolSupported;
    const turnAutoPermissionModeProtocolSupported =
      props.turn.autoPermissionModeProtocolSupported;
    const turnUltracodeProtocolSupported =
      props.turn.ultracodeProtocolSupported;
    const turnGetDraftBlobBridgeSupported =
      props.turn.getDraftBlobBridgeSupported;
    const turnGetQueuedSteerRestartConfirmationSupported =
      props.turn.getQueuedSteerRestartConfirmationSupported;
    const turnGetSteerWithOtherSettingsEndsTurn =
      props.turn.getSteerWithOtherSettingsEndsTurn;
    const turnGetActiveTurnForSteer = props.turn.getActiveTurnForSteer;
    const turnGetStopConfirmationTarget = props.turn.getStopConfirmationTarget;

    // Read the store at confirmation time: a queued turn can start before React
    // renders again. Neither dialog may redirect the original Stop to that turn.
    const isConfirmedTurnCurrent = (): boolean => {
      if (
        stopConfirmation === null ||
        stopConfirmation.readTarget !== turnGetStopConfirmationTarget
      ) {
        return false;
      }
      const current = turnGetStopConfirmationTarget();
      return (
        current.turnId === stopConfirmation.target.turnId &&
        current.revision === stopConfirmation.target.revision &&
        current.connectionEpoch === stopConfirmation.target.connectionEpoch
      );
    };

    // Read the latest helpers at the press without re-rendering the composer
    // whenever their activity changes.
    const activeAgentsRef = useRef(activeAgents);
    useLayoutEffect(() => {
      activeAgentsRef.current = activeAgents;
    }, [activeAgents]);

    const openingGate = useContext(OpeningStopContext);
    const early = props.turn.openingStop;
    useLayoutEffect(() => {
      if (!openingGate) return;
      const ref = openingGate.offerChildren;
      ref.current = (messageId) => {
        const agents = activeAgentsRef.current;
        if (agents.length === 0) return false;
        const target = turnGetStopConfirmationTarget();
        if (
          !target.turnId ||
          turnGetActiveTurnForSteer()?.userMessageId !== messageId
        )
          return false;
        setStopConfirmation({
          kind: "children",
          agentsAtOpen: agents,
          target,
          readTarget: turnGetStopConfirmationTarget,
        });
        return true;
      };
      return () => {
        ref.current = null;
      };
    }, [openingGate, turnGetStopConfirmationTarget, turnGetActiveTurnForSteer]);

    // Intercept the composer Stop button: when this chat has active
    // sub-agents, raise the cascade prompt instead of stopping only its turn.
    // The button ignores the return value, so `null` here is just "handled".
    const requestStopTurn = useCallback((): string | null => {
      if (turnOnStopTurn === null) return null;
      if (early && phoneLayout) {
        const target = early();
        if (target?.sentDraftId) {
          confirmLiveDraftStop(target);
          return null;
        }
        if (openingGate) {
          if (target) openingGate.confirm(target);
          return null;
        }
      }
      const agentsAtOpen = activeAgentsRef.current;
      if (agentsAtOpen.length > 0 || phoneLayout) {
        // The lifecycle revision distinguishes separate activations even when
        // both have a null turn ID. Keep it through the child-agent handoff too.
        setStopConfirmation({
          kind: agentsAtOpen.length > 0 ? "children" : "turn",
          agentsAtOpen,
          target: turnGetStopConfirmationTarget(),
          readTarget: turnGetStopConfirmationTarget,
        });
        return null;
      }
      return turnOnStopTurn();
    }, [
      early,
      openingGate,
      phoneLayout,
      turnGetStopConfirmationTarget,
      turnOnStopTurn,
    ]);

    const turnWithCascade = useMemo(
      () => ({
        activeTurnStatus: turnActiveTurnStatus,
        steerCapable: turnSteerCapable,
        steerProtocolSupported: turnSteerProtocolSupported,
        autoPermissionModeProtocolSupported:
          turnAutoPermissionModeProtocolSupported,
        ultracodeProtocolSupported: turnUltracodeProtocolSupported,
        getDraftBlobBridgeSupported: turnGetDraftBlobBridgeSupported,
        getQueuedSteerRestartConfirmationSupported:
          turnGetQueuedSteerRestartConfirmationSupported,
        getSteerWithOtherSettingsEndsTurn:
          turnGetSteerWithOtherSettingsEndsTurn,
        getActiveTurnForSteer: turnGetActiveTurnForSteer,
        getStopConfirmationTarget: turnGetStopConfirmationTarget,
        openingStop: early ?? null,
        stopDisabled: turnStopDisabled,
        onStopTurn: turnOnStopTurn === null ? null : requestStopTurn,
      }),
      [
        early,
        turnActiveTurnStatus,
        turnSteerCapable,
        turnSteerProtocolSupported,
        turnAutoPermissionModeProtocolSupported,
        turnUltracodeProtocolSupported,
        turnGetDraftBlobBridgeSupported,
        turnGetQueuedSteerRestartConfirmationSupported,
        turnGetSteerWithOtherSettingsEndsTurn,
        turnGetActiveTurnForSteer,
        turnGetStopConfirmationTarget,
        turnStopDisabled,
        turnOnStopTurn,
        requestStopTurn,
      ],
    );

    // Memoize on the underlying approvals array: `visibleComposerApprovals`
    // returns a fresh array every call (`.filter`), so without this the derived
    // `composerModel` memo would get a new dependency identity each render and
    // re-render the composer on every streaming token. Render-count proof:
    // chat-tile-composer-rerender.test.tsx.
    const visiblePendingApprovals = useMemo(
      () => visibleComposerApprovals(props.approvals.pendingApprovals),
      [props.approvals.pendingApprovals],
    );
    const pendingApprovalCount =
      props.approvals.pendingFileEditApprovals.length +
      visiblePendingApprovals.length;
    const hasPendingApprovals = composerHasBlockingApprovals(
      props.approvals.pendingApprovals,
      props.approvals.pendingFileEditApprovals.length,
    );
    useFullscreenBlocker(hasPendingApprovals);
    useAppFullscreenBlocker(props.interview.pending !== null);
    // Read here rather than inside the dock: the same counts decide the dock's
    // Background section and the spacing of everything below it. Scoped to the
    // tile's bound host - that is the host the tile opened the session under,
    // and a same-id chat on another machine is a different agent. A copy opened
    // no session, so one held there under its id is not this chat's.
    const sessionHostId = props.access.isCopy ? null : props.hostId;
    const runningManagedCommands = useRunningManagedCommandsForChat({
      epicId: props.epicId,
      chatId: props.chatId,
      hostId: sessionHostId,
    });
    const runningManagedCommandCount = runningManagedCommands.length;
    // A second read rather than a bigger first one: the sets overlap, so this is
    // not a partition, and only the union decides whether the section exists. A
    // hold that only a human can clear belongs to a shell that has FINISHED, so a
    // chat holding output while running nothing - the case Deliver exists for -
    // has a running count of zero and must open the section on this alone.
    const heldManagedCommands = useHeldManagedCommandsForChat({
      epicId: props.epicId,
      chatId: props.chatId,
      hostId: sessionHostId,
    });
    const heldManagedCommandCount = heldManagedCommands.length;
    // A third read of the same slice, for the one thing the running list cannot
    // say: a shell that is no longer running because it FAILED. The Background
    // pill's ring is the section's only channel while its row is folded away,
    // and a failure is the one arrival on that strip that is not simply news, so
    // it radiates the destructive tone instead of the primary one.
    const managedCommands = useManagedCommandsForChat(
      props.epicId,
      props.chatId,
      sessionHostId,
    );
    const backgroundFailureToken = useMemo(
      () => failedManagedCommandPulseToken(managedCommands),
      [managedCommands],
    );
    // A forward outlives the turn that made it, so an otherwise idle chat can
    // still hold one; it opens the section on its own, like a hold does.
    const portForwards = usePortForwardsForChat({
      epicId: props.epicId,
      chatId: props.chatId,
      hostId: sessionHostId,
    });
    const portForwardCount = portForwards.length;
    const backgroundVisible = chatBackgroundSectionVisible({
      backgroundItemCount: props.backgroundItems?.length ?? 0,
      runningManagedCommandCount,
      heldManagedCommandCount,
      portForwardCount,
    });
    const paneVisible = usePaneVisible();
    const tabSelected = useTabBodySelected();
    const sandboxes = useChatAgentSandboxes(
      props.epicId,
      props.chatId,
      turnActiveTurnStatus === "running",
      paneVisible && tabSelected && props.subagentView === null,
    );
    const sandboxRow = useChatSandboxRow(props.access.sandboxesReadOnly);
    const activeAgentsVisible = dockListsActiveAgents(
      courierLine,
      stopControls.self,
      activeAgents,
    );
    // With the keyboard up on a short viewport and this chat's composer focused,
    // only its one row stays over the transcript, so the dock gives its height up
    // and nothing around the row spaces itself against it.
    const [lowerSurfaces, setLowerSurfaces] = useState<HTMLElement | null>(
      null,
    );
    const keyboardFocusLayout = useKeyboardFocusLayoutWithin(lowerSurfaces);
    const focusLayout = useComposerRestsOnOneRow(keyboardFocusLayout);
    const dockShown = dockDrawn(props.subagentView, keyboardFocusLayout);
    const courierWorkers = useCourierWorkerLists();
    const courierWorkingLine = useCourierWorkingLine({
      epicId: props.epicId,
      chatId: props.chatId,
      snapshotLoaded: props.runtime.snapshotLoaded,
      opening: props.runtime.opening === true,
      selfAgent: stopControls.self,
      workers: courierWorkers,
      stopTargets: activeAgents,
      approvals: props.approvals,
      interview: props.interview,
    });
    // What the open requests' reader, where they are answered, hands the line.
    const requestsShown = useOpenRequestsShown();
    const courierWorkingAnnouncer = useCourierWorkingAnnouncer({
      snapshotLoaded:
        props.runtime.snapshotLoaded || props.runtime.opening === true,
      selfAgent: stopControls.self,
      workers: courierWorkers.working.length,
    });
    const chrome = useChatDockChrome({
      pullRequests: props.pullRequests,
      snapshotLoaded: props.runtime.snapshotLoaded,
      epicId: props.epicId,
      chatId: props.chatId,
      restore: props.restoreContext,
      selfAgent: stopControls.self,
      activeAgents,
      activeAgentsVisible,
      backgroundVisible,
      backgroundItems: props.backgroundItems,
      runningManagedCommands,
      heldManagedCommands,
      backgroundFailureToken,
      portForwardCount,
      sandboxes,
      queue: props.queue.value,
      todo: props.todo,
      codexGoal: props.codexGoal,
    });
    // What each dock member DRAWS below the transcript, and what that means for
    // the composer's top edge: `lowerSurfaceFrame`
    // (`lib/chat/chat-lower-scroll-budget.ts`) is the one place that decides it,
    // and the browser fixture calls the same function. A Hidden member draws
    // nothing whatever it holds.
    const onScreen = (section: ChatDockSection, hasContent: boolean): boolean =>
      hasContent && dockMemberMaterialised(chrome.hotspots[section]);
    const {
      pinnedStackVisible,
      queueVisible,
      dockAgentsVisible,
      dockBackgroundVisible,
      dockSandboxesVisible,
      topSpacing: lowerSurfaceTopSpacing,
    } = drawnDockFrame(dockShown, {
      folded: chrome.folded,
      openSection: chrome.openSection,
      todoHasContent: onScreen(
        "todo",
        props.runtime.snapshotLoaded && props.todo !== null,
      ),
      filesChangedHasContent: onScreen(
        "filesChanged",
        chrome.hotspots.filesChanged.hasContent,
      ),
      activeAgentsHasContent: onScreen("activeAgents", activeAgentsVisible),
      backgroundHasContent: onScreen("background", backgroundVisible),
      sandboxesHasContent: onScreen(
        "sandboxes",
        chrome.hotspots.sandboxes.hasContent,
      ),
      queueItemCount: props.queue.value.items.length,
      queueFolded: chrome.queueRegion.folded,
      goalHasContent: onScreen(
        "goal",
        props.runtime.snapshotLoaded && props.codexGoal !== null,
      ),
    });
    const dockLine = drawnDockLine({
      dockShown,
      belowDock: lowerSurfaceTopSpacing,
      chips: chrome.strip.chips.length,
      courier: courierWorkingLine,
      requests: requestsShown === null ? null : requestsShown.line,
    });
    const approvalVisible = approvalSurfaceVisible(
      props.runtime.snapshotLoaded,
      props.access.isViewer,
      pendingApprovalCount,
    );
    const scrollRegionMaxHeightClass = lowerScrollRegionMaxHeightClass({
      pinnedStackVisible,
      queueVisible,
      backgroundVisible: dockBackgroundVisible,
      activeAgentsVisible: dockAgentsVisible,
      sandboxesVisible: dockSandboxesVisible,
      approvalVisible,
    });
    const pinnedStackTopSpacing: ChatPinnedStackTopSpacing = approvalVisible
      ? "compact"
      : "normal";

    // Memoize layout props since they depend on visibility flags that only change
    // when content appears/disappears, not per token
    const approvalLayout = useMemo(
      () => ({
        topSpacing: "normal" as const,
        slotBottomSpacing:
          pinnedStackVisible || queueVisible
            ? ("none" as const)
            : ("normal" as const),
      }),
      [pinnedStackVisible, queueVisible],
    );

    const composerLayout = useMemo(
      () => ({
        topSpacing: dockLine.composerTopSpacing,
        slotBottomSpacing: "normal" as const,
      }),
      [dockLine.composerTopSpacing],
    );

    const composerModel = useMemo(
      () => ({
        viewTabId: props.viewTabId,
        ownerHostId: props.access.ownerHostId ?? props.hostId,
        runtime: props.runtime,
        access: props.access,
        turn: turnWithCascade,
        interview: props.interview,
        approvals: {
          ...props.approvals,
          pendingApprovals: visiblePendingApprovals,
        },
        queue: props.queue,
        composer: props.composer,
        providerFallback: props.providerFallback,
        pendingApprovalCount,
        hasPendingApprovals,
        subagentView: props.subagentView,
      }),
      [
        props.viewTabId,
        props.hostId,
        props.runtime,
        props.access,
        turnWithCascade,
        props.interview,
        props.approvals,
        visiblePendingApprovals,
        props.queue,
        props.composer,
        props.providerFallback,
        pendingApprovalCount,
        hasPendingApprovals,
        props.subagentView,
      ],
    );

    return (
      <ChatComposerBannerPortalProvider hidden={keyboardFocusLayout}>
        <div
          ref={setLowerSurfaces}
          className="contents"
          data-chat-lower-surfaces=""
        >
          <ChatDockCompactStripProvider value={chrome.strip}>
            <RuntimeGatedApprovalSurface
              model={composerModel}
              layout={approvalLayout}
            />
            <ChildRequestSurface shown={requestsShown} />
            {/* Hidden, never unmounted, under a subagent's conversation (see
            `subagentView`) and on the focus layout: the dock holds state a remount would lose - which
            panel is open, where it is scrolled, the Background rows' own
            memory of their parents. On a phone on its side the dock scrolls
            in a strip of its own, which reaches one pixel over the box so the
            pill and the frame still cover the box's top edge there. The strip
            is a line high, and makes room for an open list beside its
            switcher, which then scrolls inside it when it is longer. */}
            <div
              className={cn(
                dockShown
                  ? "contents max-md:short-landscape:-mb-px max-md:short-landscape:block max-md:short-landscape:max-h-20 max-md:short-landscape:shrink-0 max-md:short-landscape:overflow-y-auto max-md:short-landscape:pb-px max-md:short-landscape:has-[[data-dock-list-open]]:max-h-[50dvh]"
                  : "hidden",
              )}
              inert={!dockShown}
            >
              <QueueMessageInputContext.Provider
                value={props.access.messageInput}
              >
                {/* The dock takes the composer's gutter (its one row on a
                      phone on its side). */}
                <ComposerFocusLayoutContext value={focusLayout}>
                  <ChatDockRowLeadContext value={dockLine.lead}>
                    <ChatLowerDock
                      pullRequests={props.pullRequests ?? []}
                      snapshotLoaded={props.runtime.snapshotLoaded}
                      epicId={props.epicId}
                      chatId={props.chatId}
                      viewTabId={props.viewTabId}
                      selfAgent={stopControls.self}
                      activeAgents={activeAgents}
                      todo={props.todo}
                      codexGoal={props.codexGoal}
                      restore={props.restoreContext}
                      queue={props.queue.value}
                      folded={chrome.folded}
                      dockOrder={chrome.dockOrder}
                      hotspots={chrome.hotspots}
                      queueRegion={chrome.queueRegion}
                      backgroundItems={props.backgroundItems}
                      sandboxes={sandboxes}
                      sandboxRow={sandboxRow}
                      runningManagedCommandCount={runningManagedCommandCount}
                      heldManagedCommandCount={heldManagedCommandCount}
                      portForwardCount={portForwardCount}
                      backgroundStopPendingTaskIds={
                        props.backgroundStopPendingTaskIds
                      }
                      backgroundStopAllPending={props.backgroundStopAllPending}
                      backgroundSessionStopPending={
                        props.backgroundSessionStopPending
                      }
                      activeTurnStatus={props.turn.activeTurnStatus}
                      canAct={props.access.canAct}
                      readOnly={props.access.isViewer}
                      editingQueueItemId={props.queue.editingItemId}
                      topSpacing={pinnedStackTopSpacing}
                      scrollRegionMaxHeightClass={scrollRegionMaxHeightClass}
                      onQueueEdit={props.queue.onEdit}
                      onQueueCancel={props.queue.onCancel}
                      onQueueAbortSteer={props.queue.onAbortSteer}
                      onQueueReorder={props.queue.onReorder}
                      onQueueLegacyResume={props.queue.onLegacyResume}
                      onQueueSteerNow={props.queue.onSteerNow}
                      onBackgroundItemClick={props.onBackgroundItemClick}
                      onBackgroundItemStop={props.queue.onStopBackgroundItem}
                      onBackgroundItemsStopAll={
                        props.queue.onStopAllBackgroundItems
                      }
                      onBackgroundSessionStop={
                        props.queue.onStopBackgroundSession
                      }
                    />
                  </ChatDockRowLeadContext>
                </ComposerFocusLayoutContext>
              </QueueMessageInputContext.Provider>
            </div>
            {/* Where the dock is not drawn (the keyboard's one-row layout, a
                subagent's conversation), its line keeps a row of its own
                above the box. */}
            {dockShown ? null : (
              <DocklessLine
                courier={courierWorkingLine}
                requests={requestsShown}
              />
            )}
            {courierWorkingAnnouncer}
            <ComposerFocusLayoutContext value={focusLayout}>
              <ComposerTopJoinContext value={dockLine.composerTopJoin}>
                <ChatComposerRegion
                  model={composerModel}
                  layout={composerLayout}
                />
              </ComposerTopJoinContext>
            </ComposerFocusLayoutContext>
            <StopChildrenDialog
              open={stopKind === "children"}
              onOpenChange={(open) => {
                if (!open) setStopConfirmation(null);
              }}
              agents={activeAgents.length > 0 ? activeAgents : agentsAtOpen}
              onStopAll={() => {
                setStopConfirmation(null);
                if (!isConfirmedTurnCurrent()) return;
                agentStop.mutate({
                  epicId: props.epicId,
                  agentId: props.chatId,
                  cascade: true,
                });
              }}
              onStopOnlyThis={() => {
                setStopConfirmation(null);
                if (!isConfirmedTurnCurrent()) return;
                turnOnStopTurn?.();
              }}
            />
            <ConfirmTurnStop
              open={stopKind === "turn"}
              onOpenChange={(open) => {
                if (!open) setStopConfirmation(null);
              }}
              onConfirm={() => {
                setStopConfirmation(null);
                if (stopConfirmation === null || !isConfirmedTurnCurrent())
                  return;
                // A sub-agent can start while this dialog is open. Go back through
                // the same gate, retaining the turn this confirmation belongs to.
                if (activeAgents.length > 0) {
                  setStopConfirmation({
                    ...stopConfirmation,
                    kind: "children",
                    agentsAtOpen: activeAgents,
                  });
                  return;
                }
                turnOnStopTurn?.();
              }}
            />
          </ChatDockCompactStripProvider>
        </div>
      </ChatComposerBannerPortalProvider>
    );
  },
);

/**
 * What the dock draws, given what each member has to show. The dock is not
 * drawn under a subagent's conversation (see `subagentView`) or on the focus
 * layout, so there none of its members shapes the spacing below it.
 */
function drawnDockFrame(
  dockShown: boolean,
  content: LowerSurfaceFrameInput,
): LowerSurfaceFrame {
  if (dockShown) return lowerSurfaceFrame(content);
  return lowerSurfaceFrame({
    folded: content.folded,
    openSection: null,
    todoHasContent: false,
    filesChangedHasContent: false,
    activeAgentsHasContent: false,
    backgroundHasContent: false,
    sandboxesHasContent: false,
    queueItemCount: 0,
    queueFolded: content.queueFolded,
    goalHasContent: false,
  });
}

/**
 * One sandbox in the dock's Sandboxes panel. No creation start to count from
 * here, so a sandbox still coming up shows its state without an elapsed. A
 * viewer can open the information for a sandbox in their list and changes
 * nothing from the chat.
 */
function useChatSandboxRow(
  readOnly: boolean,
): (sandbox: SandboxSummary) => ReactNode {
  return useCallback(
    (sandbox: SandboxSummary) => (
      <LiveSandboxStatusRow
        summary={sandbox}
        readOnly={readOnly}
        className={CHAT_SANDBOXES_ROW_CLASS}
        testId="chat-sandboxes-row"
      />
    ),
    [readOnly],
  );
}

interface DrawnDockLine {
  /** The bots view's part of the dock's line, where the dock is drawn. */
  readonly lead: ChatDockRowLead | null;
  /**
   * Flush (`connected`) under a dock that draws its line: the pill is a tab
   * on whatever the line stands on, and a line of status text alone keeps
   * its own gap above the box. Otherwise what the dock's frame says.
   */
  readonly composerTopSpacing: ChatLowerSurfaceTopSpacing;
  /** What stands on the box's top edge, for the corners it squares. */
  readonly composerTopJoin: ComposerTopJoin;
}

/**
 * The dock's line (`ChatLowerDock`) and what it means for the box under the
 * dock, decided from the same facts the dock draws from: the frame filled (a
 * row, the queue, an open list), the pill (a chip or a worker segment) and
 * the bots view's status text.
 */
function drawnDockLine(input: {
  readonly dockShown: boolean;
  /** What the dock's frame alone asks of the composer's top edge. */
  readonly belowDock: ChatLowerSurfaceTopSpacing;
  /** How many dock sections stand as segments of the pill. */
  readonly chips: number;
  readonly courier: CourierLine | null;
  /** The open requests' segment and list, or `null` with none shown. */
  readonly requests: ChatDockRequestsLine | null;
}): DrawnDockLine {
  if (!input.dockShown) {
    return {
      lead: null,
      composerTopSpacing: input.belowDock,
      composerTopJoin: null,
    };
  }
  const lead = input.courier === null ? null : input.courier.lead;
  const pill =
    input.chips > 0 ||
    input.requests !== null ||
    (lead !== null && lead.workerSections.length > 0);
  const frameFilled =
    input.belowDock === "connected" ||
    (lead !== null && lead.list !== null) ||
    (input.requests !== null && input.requests.list !== null);
  const drawn = pill || lead !== null;
  return {
    lead,
    composerTopSpacing: drawn ? "connected" : input.belowDock,
    composerTopJoin: composerTopJoinUnder(frameFilled, pill),
  };
}

function composerTopJoinUnder(
  frameFilled: boolean,
  pill: boolean,
): ComposerTopJoin {
  if (frameFilled) return "frame";
  return pill ? "tab" : null;
}

function dockDrawn(
  subagentView: SubagentDockView | null,
  focusLayout: boolean,
): boolean {
  return subagentView === null && !focusLayout;
}

/**
 * A phone on its side rests on the composer's one row too, or the composer
 * alone fills the screen and no transcript shows. A pull opens the full
 * composer, and the dock stays, held to a scrolling strip.
 */
function useComposerRestsOnOneRow(keyboardFocusLayout: boolean): boolean {
  const shortLandscape = useShortLandscape();
  return keyboardFocusLayout || shortLandscape;
}

function approvalSurfaceVisible(
  snapshotLoaded: boolean,
  isViewer: boolean,
  pendingApprovalCount: number,
): boolean {
  return snapshotLoaded && !isViewer && pendingApprovalCount > 0;
}

function RuntimeGatedApprovalSurface(props: {
  readonly model: ComposerSurfaceModel;
  readonly layout: ComposerSurfaceLayout;
}): ReactNode {
  const { model, layout } = props;
  // A bot's chat answers approvals in the same queue as any chat; a worker's
  // are answered in the chat above it.
  if (
    !model.runtime.snapshotLoaded ||
    model.access.isViewer ||
    model.pendingApprovalCount === 0
  ) {
    return null;
  }
  const judging = model.approvals.pendingApprovals.filter(
    approvalAwaitingJudge,
  );
  const queues = (
    fileEdits: ReadonlyArray<ChatFileEditApprovalState>,
    approvals: ReadonlyArray<ChatApprovalState>,
  ): ReactNode => (
    <PendingApprovalQueues
      pendingFileEditApprovals={fileEdits}
      pendingApprovals={approvals}
      canAct={model.access.canAct}
      onFileEditDecision={model.approvals.onFileEditDecision}
      onApprovalDecision={model.approvals.onApprovalDecision}
      highlightedApprovalId={model.approvals.highlightedApprovalId}
      highlightedGeneration={model.approvals.highlightedGeneration}
      ruleDraftWorkspace={model.approvals.ruleDraftWorkspace}
      onOpenSettings={model.approvals.onOpenSettings}
    />
  );
  return (
    <ComposerSlotShell
      topSpacing={layout.topSpacing}
      bottomSpacing={layout.slotBottomSpacing}
    >
      <AnsweredAbove
        waiting={model.hasPendingApprovals}
        kept={judging.length === 0 ? null : queues([], judging)}
      >
        {queues(
          model.approvals.pendingFileEditApprovals,
          model.approvals.pendingApprovals,
        )}
      </AnsweredAbove>
    </ComposerSlotShell>
  );
}

/**
 * Whether the dock lists the agents this chat started. A bot's chat lists
 * them on its own line above the message box instead, in either view.
 */
function dockListsActiveAgents(
  courierLine: boolean,
  selfAgent: AgentRow | null,
  activeAgents: ReadonlyArray<AgentRow>,
): boolean {
  return !courierLine && selfAgent !== null && activeAgents.length > 0;
}

interface CourierLine {
  /** Its parts, each where the dock draws it. */
  readonly lead: ChatDockRowLead;
  /** The same line as one row, where the dock is not drawn. */
  readonly row: ReactNode;
}

/**
 * A bot's or thread's working line and its workers' segments, while its turn
 * runs, a worker of it works or waits, or one has failed. While it waits on
 * the person the card they answer says what it is doing, so the line drops
 * its step and keeps the workers' segments and lists. It says the bot works
 * before the bot's own agent is known, and a new task's first message draws
 * it before the chat's snapshot. `null` when there is none.
 */
function useCourierWorkingLine(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly snapshotLoaded: boolean;
  /** A new task's first message stands in for the snapshot (`drawsOpening`). */
  readonly opening: boolean;
  readonly selfAgent: AgentRow | null;
  readonly workers: CourierWorkerLists;
  /** What the lists' Stop may stop: the chat's own working descendants. */
  readonly stopTargets: ReadonlyArray<AgentRow>;
  readonly approvals: ChatLowerApprovalsState;
  readonly interview: ChatLowerInterviewState;
}): CourierLine | null {
  const courierLine = useCourierLine();
  const working = useCourierWorking();
  const listId = useId();
  // The bot's own chat, whose lists these are; the tile's chat stands in
  // before its agent is known, when nothing is listed.
  const open = useWorkerListOpen(
    props.epicId,
    props.selfAgent?.id ?? props.chatId,
  );
  const waitingOnPerson =
    humanActionableApprovals(props.approvals.pendingApprovals).length > 0 ||
    props.approvals.pendingFileEditApprovals.length > 0 ||
    props.interview.pending !== null;
  const hasWorkers =
    props.workers.working.length > 0 || props.workers.failed.length > 0;
  if (
    !courierLine ||
    (!props.snapshotLoaded && !props.opening) ||
    (!hasWorkers && (!working || waitingOnPerson))
  ) {
    return null;
  }
  return courierLineParts({
    epicId: props.epicId,
    chatId: props.selfAgent?.id ?? props.chatId,
    self: props.selfAgent,
    workers: props.workers,
    stopTargets: props.stopTargets,
    working,
    stepShown: !waitingOnPerson,
    open,
    listId,
  });
}

/** A bot's working line, built in its parts and as one row. */
function courierLineParts(input: {
  readonly epicId: string;
  /** The bot's or thread's own chat, whose lists these are. */
  readonly chatId: string;
  /** Its own agent; `null` before it is known, when nothing is listed. */
  readonly self: AgentRow | null;
  readonly workers: CourierWorkerLists;
  readonly stopTargets: ReadonlyArray<AgentRow>;
  readonly working: boolean;
  /** Whether the line says what the chat is doing. */
  readonly stepShown: boolean;
  /** The worker list asked for, shown while it has workers to list. */
  readonly open: WorkerList | null;
  readonly listId: string;
}): CourierLine {
  const { epicId, chatId, self, workers, open, listId } = input;
  const shownList = open !== null && workers[open].length > 0 ? open : null;
  return {
    lead: {
      status: input.stepShown ? (
        <CourierWorkingStatus
          working={input.working}
          workers={workers.working.length}
        />
      ) : null,
      workerSections: courierWorkerSections({
        epicId,
        chatId,
        workers,
        shownList,
        listId,
      }),
      list:
        shownList === null || self === null ? null : (
          <CourierWorkerList
            epicId={epicId}
            chatId={chatId}
            list={shownList}
            listId={listId}
            workers={workers[shownList]}
            stopTargets={input.stopTargets}
            self={self}
            surface="dock"
          />
        ),
    },
    row: (
      <CourierWorkingLine
        epicId={epicId}
        chatId={chatId}
        self={self}
        workers={workers}
        stopTargets={input.stopTargets}
        working={input.working}
        stepShown={input.stepShown}
      />
    ),
  };
}

/**
 * What a screen reader is told of a bot's work in its chat: drawn in every
 * bot's chat once its snapshot is in, whether or not the working line is, so
 * the region is there before the change it announces. `null` elsewhere.
 */
function useCourierWorkingAnnouncer(props: {
  readonly snapshotLoaded: boolean;
  readonly selfAgent: AgentRow | null;
  readonly workers: number;
}): ReactNode {
  const courierLine = useCourierLine();
  const courierSkin = useCourierSkin();
  const working = useCourierWorking();
  if (!courierLine || !props.snapshotLoaded || props.selfAgent === null) {
    return null;
  }
  return (
    <CourierWorkingAnnouncer
      phase={courierWorkPhase(working, props.workers)}
      workers={props.workers}
      // The Detailed view's transcript says a reply has finished.
      replyEndAnnounced={!courierSkin}
    />
  );
}

function courierWorkPhase(working: boolean, workers: number): CourierWorkPhase {
  if (working) return "working";
  return workers > 0 ? "waiting" : "idle";
}

/**
 * A bot chat's pending question as the conversation's own card, while it is
 * one that card can ask and the person has not chosen to answer it some other
 * way; `null` leaves it to the full question card. So does a question whose
 * session has ended: the host takes no message before it is answered or
 * skipped, and the full card stands in place of the message box.
 */
function useCourierQuestionCard(model: ComposerSurfaceModel): ReactNode {
  const courierSkin = useCourierSkin();
  const [fullQuestionBlockId, setFullQuestionBlockId] = useState<string | null>(
    null,
  );
  const pending = model.interview.pending;
  if (
    pending === null ||
    !courierSkin ||
    model.turn.activeTurnStatus === null ||
    fullQuestionBlockId === pending.blockId ||
    !courierAsksSimply(pending.questions)
  ) {
    return null;
  }
  const { onAnswer, onSkip } = model.interview;
  // The same rule as the full card: closed with the message box.
  const answerable = interviewAnswerable(model.access);
  return (
    <CourierQuestionCard
      key={`${model.composer.nodeId}:${pending.blockId}`}
      blockId={pending.blockId}
      question={pending.questions[0]}
      isBusy={model.interview.isBusy}
      onAnswer={
        answerable
          ? (answers) => {
              onAnswer(pending.blockId, answers);
            }
          : null
      }
      onSkip={
        answerable
          ? () => {
              // An explicit Skip carries its settlement envelope, empty here
              // because the simple card holds no drafts.
              onSkip(pending.blockId, "Skipped by user", []);
            }
          : null
      }
      onSomethingElse={() => {
        setFullQuestionBlockId(pending.blockId);
      }}
      navigationHighlighted={
        model.interview.highlightedBlockId === pending.blockId
      }
      highlightGeneration={model.interview.highlightedGeneration ?? 0}
    />
  );
}

const ChatComposerRegion = memo(function ChatComposerRegion(props: {
  readonly model: ComposerSurfaceModel;
  readonly layout: ComposerSurfaceLayout;
}): ReactNode {
  const { model, layout } = props;
  const regionRef = useRef<HTMLDivElement>(null);
  const focusIntent = useFocusStaysAsBoxComes(
    regionRef,
    model.access.messageInput,
  );
  return (
    <div ref={regionRef} className="contents">
      <PaneActivationFocusIntentContext value={focusIntent}>
        <ComposerSurface model={model} layout={layout} />
      </PaneActivationFocusIntentContext>
    </div>
  );
});

/**
 * Keeps the message box from taking the focus by itself when it comes for a
 * chat that was a worker until then, and the focus is elsewhere.
 */
function useFocusStaysAsBoxComes(
  regionRef: RefObject<HTMLDivElement | null>,
  boxOpen: boolean,
): PaneActivationFocusIntent {
  const parentIntent = usePaneActivationFocusIntent();
  // The bar without another reason is the worker's.
  const isWorker = useContext(ChatReadOnlyReasonContext) === null && !boxOpen;
  const wasWorkerRef = useRef(false);
  const focusElsewhereRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    focusElsewhereRef.current =
      boxOpen && wasWorkerRef.current
        ? focusedOutside(regionRef.current)
        : null;
    wasWorkerRef.current = isWorker;
  }, [boxOpen, isWorker, regionRef]);
  return useMemo(
    () => ({
      mark: parentIntent.mark,
      shouldYieldAutoFocus: () =>
        parentIntent.shouldYieldAutoFocus() ||
        (focusElsewhereRef.current !== null &&
          focusElsewhereRef.current === document.activeElement),
    }),
    [parentIntent],
  );
}

/** What has the focus outside `region`: not the page, nor a pane around it. */
function focusedOutside(region: Element | null): Element | null {
  const active = document.activeElement;
  if (region === null || active === null) return null;
  return active.contains(region) || region.contains(active) ? null : active;
}

/**
 * What takes the composer's place: the chat's state line (with the pool's
 * actions under it when they apply), the pool's actions alone, or a viewer's
 * surface; `null` when the composer itself draws. A chat that takes no
 * person's message says why above the pool's actions, as it does where the
 * composer would be, and so does a teammate's chat.
 */
function composerStandIn(
  model: ComposerSurfaceModel,
  layout: ComposerSurfaceLayout,
  stateLine: ChatStateLine | null,
  showPoolActions: boolean,
): ReactNode {
  if (stateLine !== null) {
    return (
      <ComposerSlotShell topSpacing={layout.topSpacing} bottomSpacing="normal">
        <ReadOnlyComposerNotice
          notice={stateLine.line}
          actions={stateLine.actions}
        />
        {showPoolActions ? (
          <PoolChatActions model={model} changeHost={null} />
        ) : null}
      </ComposerSlotShell>
    );
  }
  if (showPoolActions) {
    const explanation = poolActionsExplanation(model, layout);
    const actions = (
      <PoolChatActions
        model={model}
        changeHost={<ChatChangeHost model={model} size="default" />}
      />
    );
    return (
      <>
        {explanation}
        <ComposerSlotShell
          topSpacing={explanation === null ? layout.topSpacing : "connected"}
          bottomSpacing="normal"
        >
          {explanation === null && model.access.reserveComposer ? (
            <ComposerPlaceholder reserve={model}>{actions}</ComposerPlaceholder>
          ) : (
            actions
          )}
        </ComposerSlotShell>
      </>
    );
  }
  if (model.access.isViewer) {
    return <ViewerComposerSurface model={model} layout={layout} />;
  }
  return null;
}

/**
 * Why the chat takes no message, above the pool's actions; `null` for none.
 * Clone needs a computer, so it comes back once one is connected.
 */
function poolActionsExplanation(
  model: ComposerSurfaceModel,
  layout: ComposerSurfaceLayout,
): ReactNode {
  if (model.access.isViewer) {
    return model.access.readOnlyNotice === null ? null : (
      <ComposerSlotShell topSpacing={layout.topSpacing} bottomSpacing="normal">
        <ReadOnlyComposerNotice
          notice={model.access.readOnlyNotice}
          actions={null}
        />
      </ComposerSlotShell>
    );
  }
  if (model.access.messageInput) return null;
  return (
    <AgentChatNotice
      topSpacing={layout.topSpacing}
      turn={model.turn}
      model={model}
      workspace={null}
    />
  );
}

/**
 * Whether the pending question's Answer and Skip are open: the chat's own
 * powers allow acting AND its message box is open. A chat the host keeps
 * read-only for a person refuses an answer, so the card follows the box.
 */
function interviewAnswerable(access: {
  readonly canAct: boolean;
  readonly messageInput: boolean;
}): boolean {
  return access.canAct && access.messageInput;
}

/** Keep an in-progress word in the editor before pool actions replace it. */
function poolCompositionPolicy(
  showPoolActions: boolean,
  composing: boolean,
): {
  readonly heldForComposition: boolean;
  readonly poolActionsReplaceComposer: boolean;
} {
  const heldForComposition = showPoolActions && composing;
  return {
    heldForComposition,
    poolActionsReplaceComposer: showPoolActions && !heldForComposition,
  };
}

function liveMoveComposerPolicy(input: {
  readonly model: ComposerSurfaceModel;
  readonly ownerUnavailable: boolean;
  readonly footerBlocksComposer: boolean;
  readonly stateLine: ChatStateLine | null;
  readonly liveMoving: boolean;
  readonly composing: boolean;
}): {
  readonly hideComposer: boolean;
  readonly heldForComposition: boolean;
  readonly poolActionsReplaceComposer: boolean;
} {
  const hideComposer =
    !input.liveMoving &&
    composerSlotHidden(
      input.model,
      input.ownerUnavailable,
      input.footerBlocksComposer,
    );
  const showPoolActions =
    !input.liveMoving &&
    poolActionsForChat(
      input.model,
      input.ownerUnavailable,
      hideComposer,
      input.stateLine,
    );
  const { heldForComposition, poolActionsReplaceComposer } =
    poolCompositionPolicy(showPoolActions, input.composing);
  return {
    hideComposer,
    heldForComposition,
    poolActionsReplaceComposer,
  };
}

function resolveComposerStandIn(input: {
  readonly liveMoving: boolean;
  readonly model: ComposerSurfaceModel;
  readonly layout: ComposerSurfaceLayout;
  readonly stateLine: ChatStateLine | null;
  readonly poolActionsReplaceComposer: boolean;
}): ReactNode {
  if (input.liveMoving || input.model.access.awayDraft) return null;
  return composerStandIn(
    input.model,
    input.layout,
    input.stateLine,
    input.poolActionsReplaceComposer,
  );
}

function ComposerSurface(props: {
  readonly model: ComposerSurfaceModel;
  readonly layout: ComposerSurfaceLayout;
}): ReactNode {
  const { model, layout } = props;
  const tabHostId = useTabHostId();
  const stateLine = useContext(ChatStateLineContext);
  const topJoin = useContext(ComposerTopJoinContext);
  const courierQuestion = useCourierQuestionCard(model);
  const { waitingForComputer } = useContext(QueuedMessageStagesContext);
  const ownerUnavailable =
    usePoolComputerUnavailable(model.ownerHostId) && !waitingForComputer;
  const footerBlocksComposer = useContext(
    ChatSandboxFooterBlocksComposerContext,
  );
  const composition = useChatTileComposition();
  const { composing } = composition;
  const liveMoveBanner = useChatLiveMoveComposerState(
    model.composer.currentEpicId,
    model.composer.nodeId,
    tabHostId,
  );
  const liveMoving = liveMoveBanner?.kind === "moving";
  const { hideComposer, heldForComposition, poolActionsReplaceComposer } =
    liveMoveComposerPolicy({
      model,
      ownerUnavailable,
      footerBlocksComposer,
      stateLine,
      liveMoving,
      composing,
    });
  useStartupKeysOnRefusal(model);
  if (hideComposer) return null;
  const standIn = resolveComposerStandIn({
    liveMoving,
    model,
    layout,
    stateLine,
    poolActionsReplaceComposer,
  });
  if (standIn !== null) return standIn;
  // The escape hatch stacks ABOVE the card/composer rather than replacing
  // either: a stuck block can coexist with an answerable one, and the composer
  // must stay reachable in case the host would in fact accept a send (only
  // `detached` waits gate it host-side, which the renderer cannot observe).
  const escapeHatch = composerEscapeHatch(model, layout.topSpacing);
  // The notice already paid the surface's top spacing, so whatever follows it
  // connects flush underneath.
  const belowSpacing: ChatLowerSurfaceTopSpacing =
    escapeHatch === null ? layout.topSpacing : "connected";
  // `underDock`: nothing stands between the dock and the box, so the dock's
  // frame or pill stands on the box itself and the box squares its corners
  // for it; under a notice or a card it keeps them.
  function renderComposer(
    topSpacing: ChatLowerSurfaceTopSpacing,
    underDock: boolean,
  ): ReactNode {
    return (
      // The same box with and without a card above it.
      <ComposerCompositionContext key="message-box" value={composition.report}>
        <ComposerTopJoinContext
          value={underDock && escapeHatch === null ? topJoin : null}
        >
          <LiveChatComposer
            model={model}
            topSpacing={topSpacing}
            hasPendingApprovals={model.hasPendingApprovals}
            heldForComposition={heldForComposition}
            liveMoveBanner={liveMoveBanner}
          />
        </ComposerTopJoinContext>
      </ComposerCompositionContext>
    );
  }
  // A bot's simple question stands above the message box, as its approvals
  // do, so the person can write to the bot instead of picking.
  const requestsReader = questionCardRequestsReader(model);
  if (courierQuestion !== null) {
    return (
      <>
        {escapeHatch}
        {requestsReader}
        <ComposerSlotShell topSpacing={belowSpacing} bottomSpacing="normal">
          {courierQuestion}
        </ComposerSlotShell>
        {model.access.messageInput ? (
          renderComposer("connected", false)
        ) : (
          <AgentChatNotice
            topSpacing="connected"
            turn={model.turn}
            model={model}
            workspace={model.composer.workspaceControls}
          />
        )}
      </>
    );
  }
  if (model.interview.pending !== null) {
    // A chat that takes no person's message says why above the card, and the
    // card's Answer and Skip close with the box: the chat's host refuses an
    // answer to a chat it keeps read-only for a person, so one tile follows
    // one rule. The question stays pending and opens again with the box.
    const explained = !model.access.messageInput;
    const answerable = interviewAnswerable(model.access);
    return (
      <>
        {escapeHatch}
        {requestsReader}
        {explained ? (
          <AgentChatNotice
            topSpacing={belowSpacing}
            turn={model.turn}
            model={model}
            workspace={null}
          />
        ) : null}
        <ComposerSlotShell
          topSpacing={explained ? "connected" : belowSpacing}
          bottomSpacing="normal"
        >
          <PendingInterviewCard
            key={`${model.composer.nodeId}:${model.interview.pending.blockId}`}
            chatId={model.composer.nodeId}
            blockId={model.interview.pending.blockId}
            questions={model.interview.pending.questions}
            isActive={model.composer.isActive}
            isBusy={model.interview.isBusy}
            onSubmit={answerable ? model.interview.onAnswer : null}
            onSkip={answerable ? model.interview.onSkip : null}
            epicId={model.composer.currentEpicId}
            hostId={tabHostId}
            navigationHighlighted={
              model.interview.highlightedBlockId ===
              model.interview.pending.blockId
            }
            highlightGeneration={model.interview.highlightedGeneration}
          />
        </ComposerSlotShell>
      </>
    );
  }
  // Unmounted under a subagent's conversation, not hidden: a composer that is
  // merely out of sight is still this tile's active one, so the dictation and
  // model-picker chords, the palette's composer commands and its portalled
  // banners all go on acting on the parent chat from behind the notice.
  // Unmounting is the path a pending interview already takes above.
  if (model.subagentView !== null) {
    return (
      <>
        {escapeHatch}
        <ComposerSlotShell topSpacing={belowSpacing} bottomSpacing="normal">
          <SubagentViewNotice view={model.subagentView} />
        </ComposerSlotShell>
      </>
    );
  }
  // Unmounted, not hidden, as under a subagent's conversation: its drop
  // target, chords and palette commands go with it.
  if (!model.access.messageInput) {
    return (
      <>
        {escapeHatch}
        <AgentChatNotice
          topSpacing={belowSpacing}
          turn={model.turn}
          model={model}
          workspace={model.composer.workspaceControls}
        />
      </>
    );
  }
  return (
    <>
      {escapeHatch}
      <OpenRequestsReader />
      {renderComposer(belowSpacing, true)}
    </>
  );
}

/**
 * The child agent's open permission that stands above the dock's line
 * (`useStandingChild`); none while the requests' list is open. One just answered
 * stays for its moment, when it was the last one open too.
 */
function ChildRequestSurface(props: {
  readonly shown: OpenRequestsShown | null;
}): ReactNode {
  const child = useStandingChild();
  const { shown } = props;
  if (child === null || (shown !== null && shown.line.list !== null)) {
    return null;
  }
  return (
    <ComposerSlotShell topSpacing="normal" bottomSpacing="none">
      <ChildRequestSlot entry={child} />
    </ComposerSlotShell>
  );
}

/**
 * The dock's line where the dock is not drawn: a bot's working line, and at
 * its end the open requests' chip, which lists them in a sheet, with their
 * arrows. Nothing when it has neither.
 */
function DocklessLine(props: {
  readonly courier: CourierLine | null;
  readonly requests: OpenRequestsShown | null;
}): ReactNode {
  const { courier, requests } = props;
  if (courier === null && requests === null) return null;
  return (
    <ComposerSlotShell topSpacing="normal" bottomSpacing="none">
      <div className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-2 pb-2">
        {courier === null ? null : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-2">
            {courier.row}
          </div>
        )}
        {requests === null ? null : (
          <span className="inline-flex items-center">
            <OpenRequestsSheetChip entries={requests.entries} />
            <OpenRequestsStepper entries={requests.entries} />
          </span>
        )}
      </div>
    </ComposerSlotShell>
  );
}

/**
 * The open requests' reader beside a question card: the card answers its own
 * question, and the dock's line still counts the rest. Only while the chat
 * takes the person's message, and not under a subagent's conversation, where
 * the parent's requests are not the ones in view.
 */
function questionCardRequestsReader(model: ComposerSurfaceModel): ReactNode {
  if (!model.access.messageInput || model.subagentView !== null) return null;
  return <OpenRequestsReader />;
}

/** The slot is neither hidden nor taken by a state line or pool actions. */
function composerEscapeHatch(
  model: ComposerSurfaceModel,
  topSpacing: ChatLowerSurfaceTopSpacing,
): ReactNode {
  if (model.interview.unanswerable.length === 0) return null;
  return (
    <ComposerSlotShell topSpacing={topSpacing} bottomSpacing="normal">
      <UnanswerableInterviewNotice
        interviews={model.interview.unanswerable}
        isBusy={model.interview.unanswerableBusy}
        onDismiss={
          interviewAnswerable(model.access)
            ? (blockId, reason) =>
                model.interview.onSkip(blockId, reason, undefined)
            : null
        }
      />
    </ComposerSlotShell>
  );
}

function startupInputAllowed(access: ChatLowerAccessState): boolean {
  if (access.accessPending || !access.messageInput || access.isViewer)
    return false;
  return access.parksEvictedSend === true || (!access.isCopy && access.canAct);
}

/** A temporary copy, reconnect, interview or pending access check can still
 * give way to the ordinary editor. Only a terminal decision settles typing. */
function useStartupKeysOnRefusal(model: ComposerSurfaceModel): void {
  const tile = useContext(ComposerStartupTileContext);
  const { access } = model;
  const refused =
    model.runtime.snapshotLoaded &&
    !access.isCopy &&
    !access.accessPending &&
    (access.isViewer || !access.messageInput);
  useEffect(() => {
    if (tile !== null && refused) dropStartupKeysFor(tile);
  }, [tile, refused]);
}

// A published copy can only use what this computer already knows. Never
// wake a harness or fetch an attachment to measure a draft.
function DraftImageWarning({
  hostId,
  settings,
}: {
  readonly hostId: string;
  readonly settings: ChatRunSettings;
}) {
  const client = useHostClientForHostId(hostId);
  const catalog = useGuiHarnessModelsQueryForClient(
    client,
    settings.harnessId,
    null,
    { enabled: false, subscribed: true, profileId: settings.profileId ?? null },
  );
  const selected = findSelectedModel(catalog.data?.models ?? [], {
    harnessId: settings.harnessId,
    profileId: settings.profileId ?? null,
    modelSlug: settings.model,
  });
  return selectedModelRejectsImageAttachments(selected) ? (
    <ImageAttachmentWarning />
  ) : null;
}

const draftDocument = (content: JsonContent): JsonContent => content;

// Lay out the saved document in the editor's column without mounting an editor.
// The toolbar takes 11.5 spacing units, the gap 3 and the workspace row 7
// plus two borders. The editor itself supplies the minimum and the scroll cap.
function DraftSpace({ model }: { readonly model: ComposerSurfaceModel }) {
  const address = noticeChatOf(model);
  const held = useHeldComposerFact(address, draftDocument);
  const saved = useComposerDraftStore(
    (state) => selectComposerDraft(state.drafts, address)?.content,
  );
  const draft = held ?? saved;
  const content = useMemo(
    () =>
      draft === undefined
        ? null
        : normalizeComposerContentWithSelection(draft, null).content,
    [draft],
  );
  const images = useMemo(
    () => content !== null && containsImageAtoms(content),
    [content],
  );
  const settings =
    model.composer.sessionSettingsSeed ?? model.composer.fallbackSettingsSeed;
  return (
    <div
      aria-hidden="true"
      inert
      className="invisible col-start-1 row-start-1 min-w-0"
    >
      <div className="px-4 pt-4 pb-[calc(--spacing(21.5)+2px)]">
        {images ? <div className="h-14 mb-2" /> : null}
        <div
          data-composer-draft-space=""
          className={cn(COMPOSER_EDITOR_CLASSNAME, CHAT_EDITOR_CLASS)}
        >
          {content === null ? null : (
            <ComposerContentRenderer
              content={content}
              variant="draft"
              testId={undefined}
              className={undefined}
            />
          )}
        </div>
      </div>
      {images && settings !== null ? (
        <DraftImageWarning hostId={model.ownerHostId} settings={settings} />
      ) : null}
    </div>
  );
}

function ComposerPlaceholder(props: {
  readonly reserve: ComposerSurfaceModel | "empty" | null;
  readonly children: ReactNode;
}) {
  const focusLayout = useContext(ComposerFocusLayoutContext);
  const reserve = focusLayout ? null : props.reserve;
  const notice = (
    <div className="col-start-1 row-start-1 flex min-w-0 flex-col justify-end gap-3">
      {props.children}
    </div>
  );
  if (reserve === null) return notice;
  if (reserve === "empty")
    return (
      <div className="flex min-h-[calc(--spacing(34.5)+2px)] flex-col justify-end">
        {notice}
      </div>
    );
  return (
    <div className="grid grid-cols-1">
      <DraftSpace model={reserve} />
      {notice}
    </div>
  );
}

/**
 * The composer slot of a chat that takes no person's message: an agent's chat,
 * one read-only while the task's chats are updated, or one on an older
 * computer (`ChatReadOnlyReasonContext`), which offers that computer's update.
 * The notice stands in place of a message box.
 * The composer's Stop goes with the composer, so while a turn runs the notice
 * carries it: the same stop, behind the same confirmation and gate. `turn` is
 * null for a viewer, who has no Stop.
 */
function AgentChatNotice(props: {
  readonly topSpacing: ChatLowerSurfaceTopSpacing;
  readonly turn: ChatLowerTurnState | null;
  readonly model: ComposerSurfaceModel;
  /** Where the chat runs, under the notice; `null` where a card follows it. */
  readonly workspace: ReactNode;
}): ReactNode {
  const { turn, model } = props;
  const chat = noticeChatOf(model);
  const migrationReason = useContext(ChatReadOnlyReasonContext);
  let reserve: ComposerSurfaceModel | "empty" | null = null;
  if (props.workspace !== null) {
    if (model.access.reserveComposer) reserve = model;
    else if (migrationReason === "updating") reserve = "empty";
  }
  return (
    <ComposerSlotShell topSpacing={props.topSpacing} bottomSpacing="normal">
      <ComposerPlaceholder reserve={reserve}>
        {migrationReason === null ? (
          <WorkerNotice turn={turn} chat={chat} />
        ) : (
          <ReasonNotice
            migrationReason={migrationReason}
            turn={turn}
            chat={chat}
            onRetryAccess={model.access.onRetryAccess}
          />
        )}
        {props.workspace === null ? null : (
          <ComposerReadonlyWorkspaceModeRow workspaceSlot={props.workspace} />
        )}
      </ComposerPlaceholder>
    </ComposerSlotShell>
  );
}

/**
 * A worker's notice. Under its sentence: what the person can make of the
 * worker at the left, Message <bot> and Stop at the right. With nothing to
 * press, the sentence stands alone.
 */
function WorkerNotice(props: {
  readonly turn: ChatLowerTurnState | null;
  readonly chat: NoticeChat;
}): ReactNode {
  const { turn, chat } = props;
  const status = turn?.activeTurnStatus ?? null;
  return (
    <ReadOnlyComposerNotice
      notice={AGENT_CHAT_NOTICE}
      actions={
        <div className="flex basis-full flex-wrap items-center gap-2 not-has-[button]:hidden">
          <WorkerRoleButtons chatId={chat.chatId} />
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2 empty:hidden">
            <MessageBotButton epicId={chat.epicId} chatId={chat.chatId} />
            {turn === null || status === null ? null : (
              <StopTurnButton
                stopping={status === "stopping"}
                disabled={turn.stopDisabled || turn.onStopTurn === null}
                touchSlop={false}
                press={{
                  onClick: () => {
                    turn.onStopTurn?.();
                  },
                }}
              />
            )}
          </div>
        </div>
      }
    />
  );
}

/** The notice of a chat closed for a reason other than being a worker. */
function ReasonNotice(props: {
  readonly migrationReason: ChatReadOnlyReason;
  readonly turn: ChatLowerTurnState | null;
  readonly chat: NoticeChat;
  readonly onRetryAccess: (() => void) | undefined;
}): ReactNode {
  const { migrationReason, turn, chat, onRetryAccess } = props;
  const status = turn?.activeTurnStatus ?? null;
  const chatKind = useTileChatTitleKind();
  return (
    <ReadOnlyComposerNotice
      notice={
        migrationReason === "task-moving" ? (
          <TaskMovingNotice epicId={chat.epicId} />
        ) : (
          readOnlyChatNotice(migrationReason, chatKind)
        )
      }
      actions={
        <>
          {turn === null || status === null ? null : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={turn.stopDisabled || turn.onStopTurn === null}
              onClick={() => {
                turn.onStopTurn?.();
              }}
              data-testid="chat-stop-button"
            >
              {status === "stopping" ? "Stopping" : "Stop"}
            </Button>
          )}
          <AgentChatReasonActions
            migrationReason={migrationReason}
            chatKind={chatKind}
            chat={chat}
            olderHostId={olderNoticeHostId(migrationReason)}
            onRetryAccess={onRetryAccess}
          />
        </>
      }
    />
  );
}

function AgentChatReasonActions(props: {
  readonly migrationReason: ChatReadOnlyReason;
  readonly chatKind: ChatTitleKind;
  readonly chat: NoticeChat;
  readonly olderHostId: string | null;
  readonly onRetryAccess: (() => void) | undefined;
}): ReactNode {
  const { migrationReason, chatKind, chat, olderHostId, onRetryAccess } = props;
  if (typeof migrationReason !== "string") {
    return (
      <>
        {olderHostId !== null ? (
          <HostUpdateAction
            hostId={olderHostId}
            testId="chat-older-computer-update"
            buttonVariant="outline"
          />
        ) : null}
        <OlderComputerClone chat={chat} hostId={olderHostId} />
      </>
    );
  }
  switch (migrationReason) {
    case "unchecked":
      return (
        <>
          <ChatMigrationTryAgain />
          <UncheckedChatReport />
        </>
      );
    case "unchecked-elsewhere":
      return <UncheckedChatReport />;
    case "updating":
    case "task-moving":
      return null;
    case "set-aside":
      return (
        <ReportIssueAction
          context={setAsideReportContext(chatKind)}
          presentation="text"
          variant="muted"
          className="shrink-0"
        />
      );
    case "conflict":
      return (
        <ReportIssueAction
          context={conflictReportContext(chatKind)}
          presentation="text"
          variant="muted"
          className="shrink-0"
        />
      );
    case "access-unconfirmed":
      return onRetryAccess === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onRetryAccess}
          data-testid="chat-access-retry"
        >
          Retry
        </Button>
      );
    case "access-unavailable":
      return (
        <>
          {onRetryAccess === undefined ? null : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onRetryAccess}
              data-testid="chat-access-retry"
            >
              Retry
            </Button>
          )}
          <ReportIssueAction
            context={unavailableAccessReportContext(chatKind)}
            presentation="text"
            variant="muted"
            className="shrink-0"
          />
        </>
      );
  }
}

/** The chat a composer surface's notice stands for. */
function noticeChatOf(model: ComposerSurfaceModel): NoticeChat {
  return {
    epicId: model.composer.currentEpicId,
    tabId: model.viewTabId,
    chatId: model.composer.nodeId,
    ownerUserId: model.access.ownerUserId,
  };
}

/** The computer the notice says runs an older Traycer, or `null`. */
function olderNoticeHostId(reason: ChatReadOnlyReason | null): string | null {
  if (reason === null || typeof reason === "string") return null;
  return reason.hostId;
}

/** Clone beside an older-computer notice; nothing where there is none. */
function OlderComputerClone(props: {
  readonly chat: NoticeChat;
  readonly hostId: string | null;
}): ReactNode {
  if (props.hostId === null) return null;
  return (
    <OlderComputerCloneAction chat={props.chat} sourceHostId={props.hostId} />
  );
}

/** What stands in place of the message box, for `reason`. */
function readOnlyChatNotice(
  reason: ChatReadOnlyReason,
  chatKind: ChatTitleKind,
): ReactNode {
  if (reason === "unchecked" || reason === "unchecked-elsewhere")
    return chatPowersNotice("unchecked", chatKind);
  if (reason === "updating" || reason === "set-aside")
    return chatPowersNotice(reason, chatKind);
  if (reason === "conflict") return conflictChatNotice(chatKind);
  if (reason === "access-unconfirmed") return unconfirmedAccessNotice(chatKind);
  if (reason === "access-unavailable") return unavailableAccessNotice(chatKind);
  if (reason === "task-moving") return TASK_MOVING_MESSAGE;
  return <OlderComputerNotice hostId={reason.hostId} chatKind={chatKind} />;
}

/** A moving task's chat, naming where the task goes. */
function TaskMovingNotice(props: { readonly epicId: string }): ReactNode {
  const toName = useTaskMoveFreeze(props.epicId)?.toName ?? null;
  if (toName === null) return TASK_MOVING_MESSAGE;
  return `This task is moving to ${toName}. You can message its bots when it is done.`;
}

/** Report for a chat that could not be checked. */
function UncheckedChatReport(): ReactNode {
  const chatKind = useTileChatTitleKind();
  return (
    <ReportIssueAction
      context={uncheckedReportContext(chatKind)}
      presentation="text"
      variant="muted"
      className="shrink-0"
    />
  );
}

/** The task's chat migration's Try again, where its host serves it. */
function ChatMigrationTryAgain(): ReactNode {
  const retry = useChatMigrationRetry();
  if (!retry.available) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={retry.pending}
      onClick={retry.onRetry}
      data-testid="chat-migration-retry"
    >
      Try again
      {retry.pending ? (
        <AgentSpinningDots
          className="shrink-0"
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

function composerSlotHidden(
  model: ComposerSurfaceModel,
  ownerUnavailable: boolean,
  footerBlocksComposer: boolean,
): boolean {
  return (
    (!model.runtime.snapshotLoaded &&
      model.runtime.opening !== true &&
      model.runtime.movingInPlace !== true) ||
    (ownerUnavailable && footerBlocksComposer)
  );
}

function poolActionsForChat(
  model: ComposerSurfaceModel,
  ownerUnavailable: boolean,
  hideComposer: boolean,
  stateLine: ChatStateLine | null,
): boolean {
  if (hideComposer || !ownerUnavailable || model.subagentView !== null)
    return false;
  if (stateLine === null) {
    // This composer can enqueue the message and wake its own sandbox.
    return model.access.restingSandbox === undefined || model.access.isViewer;
  }
  return stateLine.allowsPoolActions;
}

function offerSourceOf(model: ComposerSurfaceModel): ChatOfferSource {
  return {
    epicId: model.composer.currentEpicId,
    chatId: model.composer.nodeId,
    tabId: model.viewTabId,
    sourceHostId: model.ownerHostId,
    sourceOwnerUserId: model.access.ownerUserId ?? undefined,
  };
}

/** Change host in the message box's place, for whoever may move the chat. */
function ChatChangeHost(props: {
  readonly model: ComposerSurfaceModel;
  readonly size: "default" | "xs";
}): ReactNode {
  const chat = offerSourceOf(props.model);
  const { sourceTitle, sourceOwnerUserId } = useChatCloneOffer(chat);
  const moves = useMayMoveChat(chat, sourceOwnerUserId);
  const open = useOpenChangeHost();
  if (!moves) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size={props.size}
      onClick={() => open({ chat, name: sourceTitle, pickedHostId: null })}
    >
      Change host
    </Button>
  );
}

function PoolChatActions(props: {
  readonly compact?: boolean;
  readonly model: ComposerSurfaceModel;
  /** `null` where the line above it already offers the move, or nobody may. */
  readonly changeHost: ReactNode;
}): ReactNode {
  const { viewTabId, ownerHostId, composer } = props.model;
  const { currentEpicId, nodeId } = composer;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.changeHost}
      <PoolComposerActions
        compact={props.compact === true}
        epicId={currentEpicId}
        surfaceKey={JSON.stringify([currentEpicId, ownerHostId, nodeId])}
        watchPlacement={null}
        originatingChatHostId={ownerHostId}
        releaseNamedHost={() => {
          releaseHeldNewBotHost(currentEpicId);
          return true;
        }}
        releaseNamedHostOnConnect={null}
        afterSandboxReady={null}
        place={(hostId) => {
          const tabs = useEpicCanvasStore.getState();
          if (
            tabs.openTabOrder.includes(viewTabId) &&
            tabs.tabsById[viewTabId]?.epicId === currentEpicId
          ) {
            useSurfaceHostSelectionStore
              .getState()
              .setSelection(newBotSurfaceKey(currentEpicId), hostId);
          }
        }}
      />
    </div>
  );
}

/** What stands in the composer's slot for someone who cannot send. */
function ViewerComposerSurface(props: {
  readonly model: ComposerSurfaceModel;
  readonly layout: ComposerSurfaceLayout;
}): ReactNode {
  const { model, layout } = props;
  const assistantTask = useIsAssistantTask(model.composer.currentEpicId);
  // An agent's chat has no message box for anyone, its owner included: a
  // viewer gets the same notice, not the viewer's.
  if (!model.access.messageInput) {
    return (
      <AgentChatNotice
        topSpacing={layout.topSpacing}
        turn={null}
        model={model}
        workspace={model.composer.workspaceControls}
      />
    );
  }
  if (model.subagentView !== null) {
    return (
      <ComposerSlotShell topSpacing={layout.topSpacing} bottomSpacing="normal">
        <SubagentViewNotice view={model.subagentView} />
      </ComposerSlotShell>
    );
  }
  return (
    <ComposerSlotShell topSpacing={layout.topSpacing} bottomSpacing="normal">
      <ComposerPlaceholder
        reserve={model.access.reserveComposer ? model : null}
      >
        <ReadOnlyComposerNotice
          notice={model.access.readOnlyNotice}
          actions={
            model.access.readOnlyNotice?.startsWith(CHAT_COMPUTER_RETURN) ===
            true ? null : (
              // Two buttons go under the sentence in a narrow bar. One stays
              // beside it.
              <div className="flex shrink-0 justify-end gap-2 empty:hidden max-md:has-[button+button]:basis-full @max-[36rem]/read-only-notice:has-[button+button]:basis-full">
                {model.access.noticeOffersMove === true &&
                model.access.readOnlyNotice !== null ? (
                  <ChatChangeHost model={model} size="xs" />
                ) : null}
                {assistantTask ? null : (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={model.composer.onClone}
                  >
                    Clone
                  </Button>
                )}
              </div>
            )
          }
        />
        {model.composer.workspaceControls === null ? null : (
          <ComposerReadonlyWorkspaceModeRow
            workspaceSlot={model.composer.workspaceControls}
          />
        )}
      </ComposerPlaceholder>
    </ComposerSlotShell>
  );
}

/**
 * Whether the composer's send is blocked, and the tooltip saying why. A
 * resting sandbox's message and an evicted chat's parked one are taken even
 * though the serving session cannot act. Over an open edit of a waiting
 * message, Send starts the resting sandbox and leaves the edit open.
 */
function composerSendGate(
  model: ComposerSurfaceModel,
  chatKind: ChatTitleKind,
  heldForComposition: boolean,
): {
  readonly disabled: boolean;
  readonly hint: string | null;
} {
  if (heldForComposition) return { disabled: true, hint: null };
  if (model.runtime.awaitsAccess !== undefined)
    return { disabled: true, hint: CHECKING_ACCESS_COPY };
  const editing = model.queue.editingItem !== null;
  const overSandbox = model.access.restingSandbox !== undefined;
  const evictedMessage = model.access.parksEvictedSend === true && !editing;
  // Before the chat can take it, a message queues behind the first one.
  const openingMessage = model.runtime.opening === true && !editing;
  return {
    disabled:
      model.access.isViewer ||
      (!sendOpen(model.access) &&
        !overSandbox &&
        !evictedMessage &&
        !openingMessage),
    hint:
      overSandbox || evictedMessage || openingMessage
        ? null
        : chatSendDisabledHint(model.access, chatKind),
  };
}

type ChatLiveMoveComposerBanner =
  | {
      readonly kind: "moving";
      readonly carriedSettings: ChatRunSettings | null;
      readonly targetLabel: string | null;
    }
  | {
      readonly kind: "failed";
      readonly targetLabel: string | null;
      readonly errorMessage: string | null;
      readonly retry: (() => void) | null;
      readonly sourceHostId: string;
      readonly targetHostId: string;
    };

function movingStatusCopy(targetLabel: string | null): string {
  return targetLabel !== null && targetLabel.length > 0
    ? `Moving to ${targetLabel}…`
    : "Moving to another computer…";
}

function liveMoveLabelHostId(
  liveMoveTargetHostId: string | null,
  remoteTransfer: boolean,
  tabHostId: string,
): string | null {
  if (liveMoveTargetHostId !== null) return liveMoveTargetHostId;
  return remoteTransfer ? tabHostId : null;
}

function useChatLiveMoveComposerState(
  epicId: string,
  chatId: string,
  tabHostId: string,
): ChatLiveMoveComposerBanner | null {
  const liveMove = useChatLiveMove(epicId, chatId);
  const remoteTransfer = useChatLiveTransferCatchingUp({
    hostId: tabHostId,
    epicId,
    chatId,
  });
  const labelHostId = liveMoveLabelHostId(
    liveMove?.targetHostId ?? null,
    remoteTransfer,
    tabHostId,
  );
  const hostLabel = useHostDirectoryEntry(labelHostId)?.label ?? null;
  if (
    liveMove?.phase === "moving" &&
    (liveMove.targetHostId === tabHostId || liveMove.sourceHostId === tabHostId)
  ) {
    return {
      kind: "moving",
      carriedSettings: liveMove.carriedSettings,
      targetLabel: liveMove.targetLabel ?? hostLabel,
    };
  }
  if (remoteTransfer) {
    return {
      kind: "moving",
      carriedSettings: null,
      targetLabel: hostLabel,
    };
  }
  if (
    liveMove?.phase === "failed" &&
    (liveMove.targetHostId === tabHostId || liveMove.sourceHostId === tabHostId)
  ) {
    return {
      kind: "failed",
      targetLabel: liveMove.targetLabel ?? hostLabel,
      errorMessage: liveMove.errorMessage,
      retry: liveMove.retry,
      sourceHostId: liveMove.sourceHostId,
      targetHostId: liveMove.targetHostId,
    };
  }
  return null;
}

function ChatLiveMoveFailedNotice(props: {
  readonly banner: Extract<ChatLiveMoveComposerBanner, { kind: "failed" }>;
  readonly epicId: string;
  readonly chatId: string;
  readonly onChangeHost: () => void;
}): ReactNode {
  const { banner, epicId, chatId } = props;
  const targetAnswers = useHostAnswersNow(banner.targetHostId);
  const failedHeadline =
    banner.targetLabel !== null && banner.targetLabel.length > 0
      ? `Couldn't move to ${banner.targetLabel}.`
      : "Couldn't move this chat.";
  return (
    <div
      role="alert"
      data-testid="chat-live-move-failed"
      className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-foreground"
    >
      <span className="min-w-0 flex-1">
        {banner.errorMessage !== null && banner.errorMessage.length > 0
          ? `${failedHeadline} ${banner.errorMessage}`
          : failedHeadline}
      </span>
      {banner.retry === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={targetAnswers ? banner.retry : props.onChangeHost}
          data-testid="chat-live-move-retry"
        >
          Retry
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={props.onChangeHost}
        data-testid="chat-live-move-change-host"
      >
        Change host
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        onClick={() => clearChatLiveMove(epicId, chatId)}
        data-testid="chat-live-move-dismiss"
      >
        <X />
      </Button>
    </div>
  );
}

function ChatLiveMoveComposerNotice(props: {
  readonly banner: ChatLiveMoveComposerBanner | null;
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly ownerUserId: string | undefined;
}): ReactNode {
  const { banner, epicId, tabId, chatId, ownerUserId } = props;
  const openChangeHost = useOpenChangeHost();
  if (banner === null) return null;
  if (banner.kind === "moving") {
    return (
      <div
        role="status"
        data-testid="chat-live-move-status"
        className="mb-2 flex items-center gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
      >
        <AgentSpinningDots
          className={undefined}
          testId="chat-live-move-spinner"
          variant={undefined}
          tone={undefined}
        />
        <span className="min-w-0 flex-1">
          {movingStatusCopy(banner.targetLabel)}
        </span>
      </div>
    );
  }
  return (
    <ChatLiveMoveFailedNotice
      banner={banner}
      epicId={epicId}
      chatId={chatId}
      onChangeHost={() =>
        openChangeHost({
          chat: {
            epicId,
            tabId,
            chatId,
            sourceHostId: banner.sourceHostId,
            sourceOwnerUserId: ownerUserId,
          },
          name: "",
          pickedHostId: null,
        })
      }
    />
  );
}

function resolveComposerSendState(input: {
  readonly draftOnly: boolean;
  readonly awaitsAccess: boolean;
  readonly sendGate: {
    readonly disabled: boolean;
    readonly hint: string | null;
  };
  readonly liveMoveBanner: ChatLiveMoveComposerBanner | null;
  readonly sandboxSendRefusal: string | null | undefined;
}): {
  readonly isLiveMoving: boolean;
  readonly locked: boolean;
  readonly sendDisabled: boolean;
  readonly sendDisabledHint: string | null;
  readonly sendDisabledNotice: "toast" | "tooltip";
} {
  const isLiveMoving = input.liveMoveBanner?.kind === "moving";
  const locked = isLiveMoving || input.draftOnly;
  let sendDisabledHint: string | null = null;
  if (input.liveMoveBanner?.kind === "moving") {
    sendDisabledHint = movingStatusCopy(input.liveMoveBanner.targetLabel);
  } else {
    sendDisabledHint = input.sendGate.hint;
  }
  return {
    isLiveMoving,
    locked,
    sendDisabled: locked || input.sendGate.disabled,
    sendDisabledHint,
    sendDisabledNotice:
      input.awaitsAccess || (input.sandboxSendRefusal ?? null) !== null
        ? "tooltip"
        : "toast",
  };
}

function AwayChatActions({
  model,
  visible,
  onCloningChange,
}: {
  readonly model: ComposerSurfaceModel;
  readonly visible: boolean;
  readonly onCloningChange: (cloning: boolean) => void;
}) {
  const chat = offerSourceOf(model);
  const { offer, sourceTitle, sourceOwnerUserId } = useChatCloneOffer(chat);
  const moves = useMayMoveChat(chat, sourceOwnerUserId);
  const open = useOpenChangeHost();
  const changeHost = (): void =>
    open({ chat, name: sourceTitle, pickedHostId: null });
  useLayoutEffect(() => {
    onCloningChange(offer.cloning);
  }, [offer.cloning, onCloningChange]);
  if (!visible) return model.composer.workspaceControls;
  return (
    // Match the host selector's seven spacing units and two borders.
    <div className="col-span-full flex min-h-[calc(1.75rem+2px)] min-w-0 items-center">
      {!offer.hasOtherComputer ? (
        <PoolChatActions
          model={model}
          compact
          changeHost={
            moves ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={changeHost}
              >
                Change host
              </Button>
            ) : null
          }
        />
      ) : (
        <Button
          type="button"
          size="sm"
          disabled={offer.cloning}
          onClick={moves ? changeHost : offer.clone}
        >
          {moves ? "Change host" : "Clone"}
        </Button>
      )}
    </div>
  );
}

function chatEditorState(
  model: ComposerSurfaceModel,
  chatKind: ChatTitleKind,
  liveMoveBanner: ChatLiveMoveComposerBanner | null,
  {
    held,
    computerMoving,
  }: { readonly held: boolean; readonly computerMoving: boolean },
) {
  // A move banner takes the status line, never the right to send.
  const draftOnly = computerMoving || (model.access.awayDraft ?? null) !== null;
  const away =
    liveMoveBanner === null ? (model.access.awayDraft ?? null) : null;
  const returning =
    away !== null &&
    model.access.readOnlyNotice?.startsWith(CHAT_COMPUTER_RETURN) === true;
  const sendState = resolveComposerSendState({
    draftOnly,
    awaitsAccess: model.runtime.awaitsAccess !== undefined,
    sendGate: composerSendGate(model, chatKind, held || draftOnly),
    liveMoveBanner,
    sandboxSendRefusal: model.access.sandboxSendRefusal,
  });
  return {
    away,
    returning: returning ? CHAT_COMPUTER_RETURN : null,
    draftOnly,
    showActions: !computerMoving && away !== null && !returning,
    sendState,
  };
}

function useComposerWorkspaceControls(
  model: ComposerSurfaceModel,
  showActions: boolean,
) {
  // The target can still be creating the clone when the source returns.
  // Keep the offer mounted until its reply, even under the normal controls.
  const [cloning, setCloning] = useState(false);
  if (!showActions && !cloning) return model.composer.workspaceControls;
  return (
    <AwayChatActions
      model={model}
      visible={showActions}
      onCloningChange={setCloning}
    />
  );
}

function chatComposerSeed(
  model: ComposerSurfaceModel,
  liveMoveBanner: ChatLiveMoveComposerBanner | null,
) {
  // Only the locked box borrows the source picker. Even a blank destination
  // snapshot supersedes it and chooses its own defaults.
  const waitingForSettings =
    !model.runtime.snapshotLoaded && model.runtime.opening !== true;
  const settingsSeed =
    model.queue.editingItem?.settings ??
    model.composer.sessionSettingsSeed ??
    (waitingForSettings && liveMoveBanner?.kind === "moving"
      ? liveMoveBanner.carriedSettings
      : null);
  return { settingsSeed, waitingForSettings };
}

function LiveChatComposer(props: {
  readonly model: ComposerSurfaceModel;
  readonly topSpacing: ChatLowerSurfaceTopSpacing;
  readonly hasPendingApprovals: boolean;
  /** Kept only to finish a word while its chat's computer is unavailable. */
  readonly heldForComposition: boolean;
  readonly liveMoveBanner: ChatLiveMoveComposerBanner | null;
}) {
  const { model, liveMoveBanner } = props;
  const report = useContext(FirstComposerContext);
  useLayoutEffect(() => {
    if (report === null) return;
    report(true);
    return () => report(false);
  }, [report]);
  const tabHostId = useTabHostId();
  const sandboxSays = useContext(ChatSandboxLineContext);
  const focusLayout = useContext(ComposerFocusLayoutContext);
  const chatKind = useTileChatTitleKind();
  const computerMoving = useContext(ChatComputerMoving);
  const { away, returning, showActions, draftOnly, sendState } =
    chatEditorState(model, chatKind, liveMoveBanner, {
      held: props.heldForComposition,
      computerMoving,
    });
  const workspaceControls = useComposerWorkspaceControls(model, showActions);
  const accessWait = model.runtime.awaitsAccess;
  const chatId = model.composer.nodeId;
  const editingQueuedMessage = model.queue.editingItem !== null;
  const replyKey = useMemo(
    () => ({ hostId: tabHostId, chatId }),
    [chatId, tabHostId],
  );
  const requestsSlot = useContext(OpenRequestsShownContext);
  const submit = useCourierComposerSubmit({
    replyKey,
    editingQueuedMessage,
    submit: model.composer.onSubmitMessage,
  });
  // A message sent is the person going on with the chat, not its requests.
  const onSubmitMessage = useCallback<ComposerSubmit>(
    (input) =>
      whenTaken(submit(input), () => {
        if (!editingQueuedMessage) leaveRequests(requestsSlot);
      }),
    [editingQueuedMessage, requestsSlot, submit],
  );
  // A queued reply's quote is held out of the message box while it is edited
  // and drawn above it; the tile's save puts it back.
  const queueEditReplyQuote = useMemo(
    () =>
      heldReplyQuoteOf(model.queue.editingItem?.message.content ?? null)
        ?.quote ?? null,
    [model.queue.editingItem],
  );
  // Status leaves subscribe to the chat directly. Keep their slot stable
  // when the surrounding surface updates for an unrelated turn change.
  const accessPending = !computerMoving && model.access.accessPending;
  const onRetryAccess = model.access.onRetryAccess;
  const isLiveMoving = sendState.isLiveMoving;
  const keptAutoLate = model.composer.keptAutoLate === true;
  const topSlot = useMemo(
    () => (
      <>
        <div hidden={focusLayout} className="contents">
          <TeamEpicPersonalLine
            epicId={model.composer.currentEpicId}
            tabHostId={tabHostId}
            onContinue={model.composer.onContinueOnTeamHosts}
          />
        </div>
        {accessPending ? (
          <div
            className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted-foreground"
            data-testid="chat-access-pending"
          >
            <span>{CHECKING_ACCESS_COPY}</span>
            {onRetryAccess === undefined ? null : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onRetryAccess}
                data-testid="chat-access-retry"
              >
                Retry
              </Button>
            )}
          </div>
        ) : null}
        {keptAutoLate ? (
          <div
            role="status"
            className="px-3 py-1.5 text-xs text-warning-foreground"
          >
            Auto isn’t on yet. This chat may still run with Full access.
          </div>
        ) : null}
        <ChatLiveMoveComposerNotice
          banner={liveMoveBanner}
          epicId={model.composer.currentEpicId}
          tabId={model.viewTabId}
          chatId={chatId}
          ownerUserId={model.access.ownerUserId ?? undefined}
        />
        <ChatComposerDeliveryStatus
          computerMoving={computerMoving}
          offlineComputer={away}
          returning={returning}
        />
        <ChatComposerOpencodeLineHeld />
      </>
    ),
    [
      accessPending,
      computerMoving,
      chatId,
      focusLayout,
      away,
      returning,
      keptAutoLate,
      liveMoveBanner,
      model.access.ownerUserId,
      model.viewTabId,
      model.composer.currentEpicId,
      model.composer.onContinueOnTeamHosts,
      onRetryAccess,
      tabHostId,
    ],
  );
  const { settingsSeed, waitingForSettings } = chatComposerSeed(
    model,
    liveMoveBanner,
  );
  const composer = (
    <ChatComposerInSlot
      key={model.queue.editingItem?.queueItemId}
      taskId={model.composer.nodeId}
      startupInputAllowed={startupInputAllowed(model.access)}
      isActive={model.composer.isActive}
      sendDisabled={sendState.sendDisabled}
      sendDisabledHint={sendState.sendDisabledHint}
      sendDisabledNotice={sendState.sendDisabledNotice}
      sandboxSendRefusal={model.access.sandboxSendRefusal}
      tabBlockedRef={model.composer.tabBlockedRef}
      onStartSandbox={model.access.onStartSandbox}
      awaitsAccess={accessWait}
      mentionRoots={model.composer.mentionRoots}
      runWorkingDirectory={model.composer.runWorkingDirectory}
      fallbackToGlobalMentionRoots={model.composer.fallbackToGlobalMentionRoots}
      currentEpicId={model.composer.currentEpicId}
      viewTabId={model.viewTabId}
      settingsSeed={settingsSeed}
      previewSettings={waitingForSettings}
      fallbackSettingsSeed={model.composer.fallbackSettingsSeed}
      defaultsSignedOutAccount={model.composer.defaultsSignedOutAccount}
      onSubmitMessage={sendState.locked ? null : onSubmitMessage}
      supplyFiles={model.composer.supplyFiles}
      onSideChat={sendState.locked ? null : model.composer.onSideChat}
      onSettingsChange={
        sendState.locked ? null : model.composer.onSettingsChange
      }
      keptPicks={
        sendState.locked || editingQueuedMessage
          ? undefined
          : model.composer.keptPicks
      }
      activeTurnStatus={model.turn.activeTurnStatus}
      steerCapable={model.turn.steerCapable}
      steerProtocolSupported={model.turn.steerProtocolSupported}
      autoPermissionModeProtocolSupported={
        model.turn.autoPermissionModeProtocolSupported
      }
      ultracodeProtocolSupported={model.turn.ultracodeProtocolSupported}
      getDraftBlobBridgeSupported={model.turn.getDraftBlobBridgeSupported}
      getQueuedSteerRestartConfirmationSupported={
        model.turn.getQueuedSteerRestartConfirmationSupported
      }
      getSteerWithOtherSettingsEndsTurn={
        model.turn.getSteerWithOtherSettingsEndsTurn
      }
      getActiveTurnForSteer={model.turn.getActiveTurnForSteer}
      editingQueueItemId={model.queue.editingItem?.queueItemId ?? null}
      onCancelQueueEdit={model.queue.onCancelEdit}
      queueEditChangesWorkspace={model.queue.editChangesWorkspace}
      queueEditFoldersBlocked={model.queue.editFoldersBlocked}
      hasPendingApprovals={props.hasPendingApprovals}
      stopsOpening={!draftOnly && !!model.turn.openingStop}
      stopDisabled={draftOnly || model.turn.stopDisabled}
      onStopTurn={draftOnly ? null : model.turn.onStopTurn}
      workspaceControls={workspaceControls}
      workspaceAvailability={model.composer.workspaceAvailability}
      providerFallback={model.providerFallback}
      topSpacing={props.topSpacing}
      topSlot={topSlot}
      restingSandbox={model.access.restingSandbox ?? null}
    />
  );
  return (
    <QueueEditReplyQuoteContext value={queueEditReplyQuote}>
      <ChatReconnectClock
        key={chatId}
        hideReconnecting={sandboxSays || isLiveMoving}
      >
        {composer}
      </ChatReconnectClock>
    </QueueEditReplyQuoteContext>
  );
}

function PendingApprovalQueues(props: {
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly canAct: boolean;
  readonly onFileEditDecision: (approvalId: string, approved: boolean) => void;
  readonly onApprovalDecision: (approvalId: string, approved: boolean) => void;
  readonly highlightedApprovalId: string | null;
  readonly highlightedGeneration?: number;
  readonly ruleDraftWorkspace: AutoModeRuleDraftWorkspace;
  readonly onOpenSettings: (opts: TabHostSettingsOpts) => void;
}) {
  const { canOpenJudge, canDraftRule } = useApprovalSettingsReach();
  return (
    <div className="flex flex-col gap-2">
      <ComposerSlotFileEditApprovalQueue
        approvals={props.pendingFileEditApprovals}
        canAct={props.canAct}
        onDecision={props.onFileEditDecision}
        highlightedApprovalId={props.highlightedApprovalId}
        highlightedGeneration={props.highlightedGeneration}
      />
      <ComposerSlotApprovalQueue
        approvals={props.pendingApprovals}
        canAct={props.canAct}
        onDecision={props.onApprovalDecision}
        highlightedApprovalId={props.highlightedApprovalId}
        highlightedGeneration={props.highlightedGeneration}
        ruleDraftWorkspace={props.ruleDraftWorkspace}
        canDraftRule={canDraftRule}
        canOpenJudge={canOpenJudge}
        onOpenSettings={props.onOpenSettings}
      />
    </div>
  );
}

/**
 * The box every centered lower surface is painted in: the edge-lane outer, the
 * reading column, the canvas fill, the top and bottom spacing, and the
 * pseudo-element that seals the seam over the transcript's scrollbar.
 *
 * Exported for ONE other caller, the layout editor's sample workspace (L-87,
 * L-98). The sample used to hand-roll this stack and drifted: it paid no top
 * padding at all, so the pill row sat flush on the composer's border in the
 * editor while the real chat held it a clear step above (L-153). The scene is
 * a picture of the real thing, so it uses the real thing.
 */
const SLOT_TOP_PADDING: Readonly<Record<ChatLowerSurfaceTopSpacing, string>> = {
  normal: "pt-4",
  close: "pt-2",
  connected: "pt-0",
};

export function ComposerSlotShell(props: {
  readonly children: ReactNode;
  readonly topSpacing: ChatLowerSurfaceTopSpacing;
  readonly bottomSpacing: ComposerSlotBottomSpacing;
}) {
  const readingWidth = useReadingWidthStyle();
  return (
    <div className="pointer-events-none px-4">
      <div
        className={cn(
          "pointer-events-auto relative mx-auto w-full bg-canvas",
          readingWidth.className,
          SLOT_TOP_PADDING[props.topSpacing],
          props.bottomSpacing === "normal" ? "pb-4" : "pb-0",
          props.bottomSpacing === "normal" &&
            "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-px after:h-px after:bg-canvas after:content-['']",
        )}
        style={{ maxWidth: readingWidth.maxWidth }}
      >
        {props.children}
      </div>
    </div>
  );
}

/**
 * Stands where the composer does while a subagent's conversation is open. The
 * same frame as the viewer's read-only notice, because it is the same fact
 * about this surface - nothing can be typed here - for a different reason.
 */
function SubagentViewNotice(props: { readonly view: SubagentDockView }) {
  const { view } = props;
  return (
    <div
      data-testid="subagent-view-notice"
      className="flex items-center gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
    >
      <Lock className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {view.name === null
          ? "You're viewing a subagent's conversation."
          : `You're viewing ${view.name}'s conversation.`}{" "}
        Subagents can't take messages.
      </span>
      {view.runningCount > 0 ? (
        <Badge variant="secondary" className="shrink-0">
          {view.runningCount} running
        </Badge>
      ) : null}
      <SubagentContinueAsChatButton testId="subagent-view-notice-continue" />
      <Button type="button" variant="outline" size="xs" onClick={view.close}>
        Back to agent
      </Button>
    </div>
  );
}

function ReadOnlyComposerNotice(props: {
  readonly notice: ReactNode;
  readonly actions: ReactNode;
}) {
  return (
    <div
      // On touch its 24px Stop, Try again and Clone get a finger-sized hit
      // area.
      data-mobile-shell-touch-scope=""
      // A container, so a viewer's two buttons can take a row of their own in
      // a narrow bar whatever the window's width.
      className="@container/read-only-notice flex flex-wrap items-start gap-2 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
    >
      {/* The same lock the sidebar row and tab strip mark read-only chats
          with, aligned to the first line of a notice that can wrap. */}
      <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {props.notice ?? "Read-only viewer."}
      </span>
      {props.actions}
    </div>
  );
}
