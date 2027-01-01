import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
import { heldBackAnswer } from "@/lib/chats/held-back-message";
import { tellHostOwnerChanged } from "@/lib/host/host-owner-notice";
import {
  stagedSandboxOwner,
  stagedSandboxOwnerChanged,
  stageUnderNewOwner,
} from "@/lib/sandboxes/sandbox-owner-change";
import { usePendingTaskStatus } from "@/hooks/host/use-pending-task-status";
import { useSendInterest } from "@/hooks/host/use-send-interest";
import { withListTrigger } from "@/lib/list-reads";
import { useSignInLifetimeWhile } from "@/hooks/auth/use-verified-session";
import { signInLifetimeKey } from "@/lib/auth/sign-in-lifetime";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import {
  finishSandboxDelivery,
  markSandboxDelivery,
  markSandboxDeliveryListed,
  markSandboxDeliveryReadiness,
  type AgentGate,
  type SandboxDeliveryOutcome,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  claimMarkedPendingDispatch,
  markedDispatchRetryable,
  pendingDispatchInFlight,
  recordMarkedWakeFailure,
  recordObservedMarkedReceipt,
  recordObservedMarkedUncertainty,
  retryMarkedPendingDispatch,
  runMarkedPendingDispatch,
  runPendingDispatch,
} from "@/lib/sandboxes/pending-sandbox-dispatch";
import { appLogger } from "@/lib/logger";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import type { PendingStageRetryRequest } from "@/lib/sandboxes/pending-stage-storage";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { resolveAnnotationImageAtoms } from "@/lib/composer/annotation-image-atoms";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import {
  settleDesktopChatDraftSend,
  trackDesktopChatDraftSend,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { SandboxRetryApplyingButton } from "@/components/sandboxes/sandbox-retry-applying-button";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { unnamedTeamCreditsRanOut } from "@/components/hosts/sandbox-card-model";
import {
  useComposerSurfaceHostKey,
  useComposerSurfaceHostPin,
} from "@/hooks/host/use-composer-surface-host-pin";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useNewBotHostChoice } from "@/hooks/host/use-new-bot-host-pin";
import { dropDeliveredNewBotPin } from "@/lib/composer/new-bot-pick";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useStageFallbackHostName } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import {
  useSandboxSettingsStatus,
  type SandboxSettingsStatusNow,
} from "@/hooks/sandboxes/use-sandbox-settings-status";
import {
  sandboxSettingsFailureLine,
  sandboxSettingsStepsLine,
  type SandboxSettingsSteps,
} from "@traycer/protocol/host/sandbox-settings";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  pendingSandboxSendActionId,
  pendingSandboxSendChatId,
  pendingSandboxSendMessageId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import {
  installedAccountPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import { useChatSessionHandleForContainer } from "@/lib/registries/chat-session-registry";
import {
  connectionChatAccessVerdict,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { CreateChatResponseV17 } from "@traycer/protocol/host/epic/unary-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  PendingSandboxMessage,
  SandboxReadyLine,
  SandboxSetupLine,
  SandboxStartUnknownLine,
  type SandboxSetupLineActions,
  type SandboxSetupLineFacts,
} from "@/components/composer/sandbox-setup-line";
import { usePreparingDeliveries } from "./preparing-deliveries";
import { KeptPicksAfterSend } from "@/components/sandboxes/kept-picks-after-send";
import { RestedTaskMessageLine } from "@/components/sandboxes/rested-task-message-line";
import { useTabOpeningSendIds } from "@/components/epic-canvas/hooks/use-tab-openings";
import {
  deliverOpeningSend,
  followOpeningSends,
} from "@/lib/sandboxes/opening-send-delivery";
import { followTypedCopies } from "@/lib/sandboxes/opening-typed-copy";
import { followStartPageOpenings } from "@/lib/sandboxes/start-page-opening";
import { afterOpeningComposed } from "@/lib/sandboxes/opening-tile-place";
import {
  forgetOpeningPress,
  noteOpeningPressed,
  readOpeningSend,
  useOpeningSendStore,
  type OpeningChoice,
} from "@/stores/sandboxes/opening-send-store";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";
import {
  queueOwnerBlobClient,
  useEarlyImageUpload,
} from "@/components/sandboxes/use-early-image-upload";
import {
  useAsksAgentsEarly,
  useReadinessAfterEarlyCheck,
} from "@/components/sandboxes/use-early-agent-check";
import {
  StoppedSandboxSendReceipts,
  StoppedSandboxSendReceiptStrip,
} from "@/components/sandboxes/stopped-sandbox-send-receipts";
import {
  openStagedShapeSheet,
  restingVerb,
} from "@/components/composer/use-sandbox-staging";
import {
  stagedSandboxFallbackName,
  terminalOpenButtonAction,
  useNewHostActions,
  useSetupLineFacts,
  useStagedSandboxRunner,
  type StagedSandboxRunner,
} from "@/components/composer/use-staged-sandbox-send";
import {
  placePendingSandboxTerminalTile,
  type TerminalLaunchTarget,
} from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { chatForkTargetSupport } from "@/components/chat/chat-fork-target";
import { resolveBase64ByHash } from "@/components/home/hooks/use-landing-composer-actions";
import {
  useEpicCreateChatForPendingSandbox,
  type CreateChatMutationInput,
  type PendingChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useNewChatDraftHost } from "@/hooks/epic/use-new-chat-draft-host";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import {
  useSandboxDefaultModel,
  type SandboxDefaultModel,
} from "@/hooks/sandboxes/use-sandbox-default-model";
import {
  ChatOpencodeLineContext,
  useChatOpencodeLine,
} from "@/hooks/harnesses/chat-opencode-line-context";
import {
  useHostClientForHostId,
  useHostDirectoryEntryForHostId,
} from "@/hooks/host/use-host-client-for-host-id";
import { useProvidersChangedHost } from "@/hooks/providers/use-providers-changed-host";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import {
  sandboxListReadSentAt,
  selectNewestSandboxRowAnswer,
  useSandboxList,
  useSandboxRow,
  useSandboxSingleRow,
  type SandboxSingleRowAnswer,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  decodePendingSandboxObservation,
  type PendingSandboxObservation,
} from "@/lib/sandboxes/pending-sandbox-observation";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useBillingUrlOf } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { sandboxCreditsOf } from "@/hooks/sandboxes/sandbox-credits";
import { useSandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import { useOpenLink } from "@/lib/links/open-link";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import {
  isNewConversationDraftOccupied,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  recordCancelledSandboxSend,
  recordRecoveredSandboxSend,
  recordSandboxStateSend,
  recordStoppedSandboxSend,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import {
  sandboxCapacityWait,
  type SandboxWakeOutcome,
  SANDBOX_OUT_OF_CREDITS,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  chatOpencodeLine,
  isOpencodeFamilyHarness,
} from "@/lib/chat/opencode-line";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { openChatClone } from "@/lib/chats/chat-clone-registry";
import {
  chatModelPickerSurfaceKey,
  openActiveModelPickerForHarness,
} from "@/lib/commands/active-model-picker-registry";
import { openCreatedChatWhenProjectedWithNavigation } from "@/lib/commands/actions/new-chat";
import {
  confirmAttachmentsByHash,
  createAttachmentsByHashSupported,
  planAttachmentsByHash,
} from "@/lib/composer/attachments-by-hash";
import { inlineHashOnlyImageBytes } from "@/lib/composer/image-atoms";
import {
  useSetupFixFilePreparation,
  type PrepareSetupFixFile,
} from "@/hooks/sandbox-setup/use-setup-fix-file-preparation";
import { useSupplyMessageFiles } from "@/hooks/composer/use-supply-message-files";
import { useWritePress } from "@/hooks/use-write-press";
import {
  sendableContent,
  suppliedOrTold,
  type MessageFilesOutcome,
  type MessageFilesTarget,
  type SendableContent,
} from "@/lib/composer/message-files";
import { resolveSeededProfileId } from "@/lib/composer/resolve-seeded-profile-id";
import {
  useFirstMessageDefaultProfileId,
  type PendingOpeningScope,
} from "@/hooks/providers/use-first-message-default-profile-id";
import {
  removedProfilesForProvider,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import {
  newChatOpencodeLineFromProviders,
  providerPackPreparingForSandboxAgent,
} from "@/components/providers/provider-pack-readiness";
import { isDocumentVisible } from "@/lib/dom/document-visibility";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import type {
  NestedFocusProvenance,
  NavigateNestedFocus,
} from "@/lib/epic-nested-focus-navigation";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  hostCreatesChatWithAnnotations,
  readNegotiatedMethodVersion,
  supportsCreateChatAnnotations,
} from "@/lib/host/read-negotiated-method-version";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import {
  holdMarkedPendingObservation,
  holdMarkedWakeBoundary,
  markPendingSandboxRowSeen,
} from "@/lib/sandboxes/pending-stage-authority";
import type { ReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import {
  completePendingSandboxTerminal,
  holdMarkedPendingStop,
  canCancelMarkedPendingSandboxSend,
  canWithdrawPendingSandboxSend,
  endMarkedPendingSandboxSend,
  landingGiveBackShape,
  returnMarkedPendingSandboxSend,
  stagedSandboxDestination,
  returnedDestination,
  confirmExistingMarkedSend,
  dropSourcePresentMarkedSend,
  dropTakenSourceMarkedSend,
  markedSourceStillPresent,
  afterSandboxReturn,
  returnPendingSandboxSend,
  resumePendingSandboxMessageReturn,
  resumePendingSandboxMessageReturnAfterCurrent,
  resumePendingSandboxMessageReturnOnMount,
  capturePendingLandingReturnWake,
  type PendingLandingReturnWake,
  returnPendingSandboxMessage,
  returnPendingSandboxSendToDraft,
  returnPendingSandboxSendToSandbox,
  returnPendingSandboxSendOnItsSandbox,
  pendingSandboxRecoveryDraftId,
  requestedAgentReadiness,
  stagedChatAgentReadiness,
  type ReturnedPendingSandboxSend,
  type ReturnedSandboxPick,
  type RequestedAgentReadiness,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  CHOOSE_ANOTHER_HOST,
  stoppingSandboxLine,
  couldntStopLine,
  RETRY,
  STOP,
  DETAILS,
  ownSandboxOutOfCreditsLine,
  teamCreditsRanOutLine,
  configurationLabel,
  sandboxAwakeChargeSentence,
  type SandboxConfigurationCopy,
  stageFallbackHostLine,
} from "@/lib/sandboxes/sandbox-strings";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  sandboxSupportReference,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { draftTabIntent } from "@/lib/tab-navigation";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  reportableErrorToast,
  reportableWarningToast,
} from "@/lib/reportable-error-toast";
import {
  chatPowersNotice,
  conflictChatNotice,
  conflictReportContext,
  unavailableAccessNotice,
  unavailableAccessReportContext,
  uncheckedReportContext,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  CHAT_KIND_CONFLICT_CODE,
  CHAT_NOT_CHECKED_CODE,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { AGENT_CHAT_NOTICE } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import {
  OlderComputerError,
  olderComputerNotice,
} from "@/lib/bots-in-tasks/older-computer";
import { hostRunsOlderTraycer } from "@/lib/host/older-host";
import { toastFromHostError, toastSendRefusal } from "@/lib/host-error-toast";
import {
  SANDBOX_CANNOT_OPEN_TASK_COPY,
  STAGED_ATTACH_FAILED_COPY,
  stagedAttachRefusalLine,
  stagedAttachRefused,
  taskAttachedThisRun,
  useEpicAttachEnvironment,
  useEpicAttachmentClient,
} from "@/hooks/epic/use-epic-attach-environment-mutation";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import {
  capturePendingSandboxSendReservation,
  holdPendingSandboxSendOwnership,
  ownsPendingSandboxSend,
  ownsPendingSandboxSendExclusively,
  pendingSandboxLandingInFlight,
  pendingSandboxLandingIssue,
  subscribePendingSandboxLandings,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";
import {
  probeEpicExistence,
  type EpicExistenceClient,
} from "@/lib/epics/epic-existence-poll";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import {
  pendingProbePauseMs,
  settleVerdict,
  stagedRunActive,
  stagedWakeRefusalMessage,
  wakeRefusalMessage,
} from "@/lib/sandboxes/staged-sandbox-run";
import { OLDER_COMPUTER_ACCOUNT_HINT } from "@/lib/traycer-accounts/traycer-account-hint";
import {
  olderComputerLeavesAccount,
  readMessageAccount,
  settingsForComputer,
} from "@/lib/traycer-accounts/traycer-accounts";
import { useAuthStore } from "@/stores/auth/auth-store";
import { carryComposerDraft } from "@/lib/drafts/carry-composer-draft";
import {
  holdHandoffOwner,
  readStagedSandbox,
  pressedCreateAccount,
  stagedCreateNeedsFreshKey,
  stagedSandboxProvedGone,
  stagedSandboxRested,
  stagedWaitWithdrawal,
  useStagedSandbox,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { AlertCircle, Check } from "lucide-react";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  getOpenEpicRegistry,
  useEpicSessionHostIdForEpic,
} from "@/lib/registries/epic-session-registry";
import { readChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { toast } from "sonner";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type ConfirmedSandboxStart,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
  type PendingSandboxSendRequest,
  pendingSandboxSendFacts,
  pendingSandboxDispatchCurrent,
  pendingSandboxIssueCurrent,
  pendingSandboxSendRecordText,
  markedPendingSendFacts,
  readPendingSandboxSend,
  rehydratePendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";

import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  PENDING_STAGE_RETRY_EVENTS,
  type PendingStageRetryAction,
  type PendingSendObservation,
  type PendingSendFacts,
  type PendingSendBlocker,
  type PendingSendEvent,
  type PendingSendView,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";

/** How often a waiting send re-reads the requested agent's readiness. */
const READINESS_POLL_MS = 2_000;
/**
 * A claimed message goes out on a list read sent after its claim, so that read
 * is asked for at once and again soon, but only this long after the claim.
 */
const DELIVERY_POLL_MS = 500;
const DELIVERY_POLL_WINDOW_MS = 10_000;
const STOP_INTENT_CODE = "pending-send-stop";
const STOP_FAILED_CODE = "stop";
const stopsInFlight = new Map<string, { returned: boolean }>();
interface StopAttention {
  readonly userId: string | null;
  readonly giveBack: (rowState: HostSandboxState) => ReturnedPendingSandboxSend;
}
const stopAttention = new Map<string, StopAttention>();

/**
 * "Stopped" is only for a Stop that happened. A send that a suspend reached
 * first is an ordinary rest: Stop may yet fail, and Start would not fit.
 */
function recordStopReceipt(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  returned: ReturnedPendingSandboxSend,
  rowState: HostSandboxState | null,
): void {
  if (rowState !== "suspended") {
    recordStoppedSandboxSend(
      send,
      stage,
      stage.target.name.length > 0
        ? stage.target.name
        : stagedSandboxFallbackName(send.text),
      returned,
    );
    return;
  }
  if (send.request.kind === "chat")
    recordSandboxStateSend(send, stage, returned, "rested");
}

/** A suspend is an ordinary rest whoever is watching: the message stays on its sandbox. */
/**
 * A stopped marked send goes back to its Start-page draft through main, kept
 * on its sandbox where legacy keeps it (this window's own Stop, or a
 * suspended sandbox) and on none otherwise, with legacy's Stop receipt.
 */
function returnStoppedMarkedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox | undefined,
  attention: StopAttention | undefined,
  rowState: HostSandboxState | null,
): void {
  const accountId = send.userId;
  const here =
    stoppedFromOpening(send.id) ||
    (attention !== undefined &&
      attention.userId === (useAuthStore.getState().profile?.userId ?? null));
  let destination: ReturnedSandbox | null = null;
  if (stage !== undefined && (here || rowState === "suspended")) {
    const pick = returnedSandboxPick(send, stage, rowState);
    destination = returnedDestination(pick);
  }
  void returnMarkedPendingSandboxSend(
    send.id,
    { ended: null, destination },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (returned) => {
      // A held return keeps the Stop's sandbox for the next attempt.
      if (Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id))
        return;
      if (attention !== undefined && stopAttention.get(send.id) === attention)
        stopAttention.delete(send.id);
      if (!returned) return;
      const attempt = stopsInFlight.get(send.id);
      if (attempt !== undefined) attempt.returned = true;
      if (stage !== undefined)
        recordStopReceipt(
          send,
          stage,
          {
            kind: "landing-draft",
            draftId: pendingSandboxRecoveryDraftId(send.id),
          },
          rowState,
        );
    },
    () => undefined,
  );
}

/**
 * This window's own Stop of a send that has an opening here. It outlives the
 * item that drew the button: a phone mounts only the tile in front.
 */
function stoppedFromOpening(sendId: string): boolean {
  const opening = readOpeningSend(pendingSandboxSendChatId(sendId));
  return opening !== null && opening.pressed !== null;
}

function giveBackStopped(
  send: PendingSandboxSend,
  stage: StagedSandbox | undefined,
  attention: StopAttention | undefined,
  rowState: HostSandboxState | null,
): ReturnedPendingSandboxSend {
  if (attention === undefined) {
    return stage !== undefined &&
      (rowState === "suspended" || stoppedFromOpening(send.id))
      ? returnPendingSandboxSendToSandbox(
          send.id,
          returnedSandboxPick(send, stage, rowState),
        )
      : returnPendingSandboxSendToDraft(send.id);
  }
  return attention.userId === (useAuthStore.getState().profile?.userId ?? null)
    ? attention.giveBack(rowState === "suspended" ? "suspended" : "stopped")
    : returnPendingSandboxSendToDraft(send.id);
}

/** Attention is local to the requesting mounted strip and never persisted. */
function returnStoppedPendingSend(
  id: string,
  rowState: HostSandboxState | null,
): void {
  const attention = stopAttention.get(id);
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return;
  const send = sends[id];
  const stage = readStagedSandbox(pendingSendSurfaceKey(id)) ?? send.stopStage;
  if (Object.hasOwn(send, "landingSource")) {
    returnStoppedMarkedSend(send, stage, attention, rowState);
    return;
  }
  if (send.request.kind === "message") {
    const saveInDrafts =
      attention === undefined ||
      attention.userId !== (useAuthStore.getState().profile?.userId ?? null);
    void returnPendingSandboxMessage(id, saveInDrafts, false)
      .then((returned) => {
        if (Object.hasOwn(usePendingSandboxSendStore.getState().sends, id))
          return;
        const attempt = stopsInFlight.get(id);
        if (attempt !== undefined) attempt.returned = true;
        if (stage !== undefined)
          recordStopReceipt(send, stage, returned, rowState);
      })
      .catch(() => undefined);
    stopAttention.delete(id);
    return;
  }
  const returned = giveBackStopped(send, stage, attention, rowState);
  afterSandboxReturn(id, returned, (completed) => {
    const attempt = stopsInFlight.get(id);
    if (attempt !== undefined) attempt.returned = true;
    if (stage !== undefined) {
      recordStopReceipt(send, stage, completed, rowState);
    }
  });
  stopAttention.delete(id);
}

/**
 * A pending send's owner never goes: the send is the task's, not a
 * composer's, and it ends only when it is delivered or the person ends it.
 */
const SEND_OWNER_STAYS: HandoffOwnerWatch = () => () => undefined;

/**
 * Drives every pending send of the signed-in account,
 * whatever tab is in front: the create or wake, the wait for
 * the requested agent, and the message's delivery to it. Mounted once, at the
 * app root, so a send survives its task's tab going to the background and a
 * reload takes it up again.
 */
export function PendingSandboxSendsDriver(): ReactNode {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const stages = useStagedSandboxStore((state) => state.bySurface);
  const ids = usePendingSandboxSendStore(
    useShallow((state) =>
      Object.values(state.sends)
        .filter((send) => {
          if (send.delivery !== null || send.userId !== userId) return false;
          const stage = stages[pendingSendSurfaceKey(send.id)];
          // Once a terminal is ready, its visible task strip owns the open.
          // A background window must let that window take the lock.
          return !(
            send.request.kind === "terminal" &&
            stage?.phase === "handoff" &&
            stage.failure === null
          );
        })
        .map((send) => send.id),
    ),
  );
  useEffect(followOpeningSends, []);
  useEffect(followStartPageOpenings, []);
  useEffect(followTypedCopies, []);
  const openingTaskIds = useOpeningSendStore(
    useShallow((state) => [
      ...new Set(Object.values(state.byChatId).map(({ epicId }) => epicId)),
    ]),
  );
  return (
    <>
      <StoppedSandboxSendReceipts />
      {openingTaskIds.map((epicId) => (
        <OpeningDraftHost key={epicId} epicId={epicId} />
      ))}
      {ids.map((id) => (
        <OwnedPendingSendDriver key={id} id={id} />
      ))}
      <KeptPicksAfterSend />
    </>
  );
}

/**
 * A returned message goes to its task's New bot draft only while that draft
 * has a computer, which otherwise an open New bot box gives it.
 */
function OpeningDraftHost(props: { readonly epicId: string }): null {
  useNewChatDraftHost(props.epicId, useEpicSessionHostIdForEpic(props.epicId));
  return null;
}

/**
 * Only one window drives a send. A queued window re-reads storage when it
 * takes ownership: its hydrated copy may already have been delivered or
 * cancelled. Closing the owner releases the lock for the next window.
 */
function OwnedPendingSendDriver(props: { readonly id: string }): ReactNode {
  const [owned, setOwned] = useState(() => ownsPendingSandboxSend(props.id));
  useEffect(() => {
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(props.id);
    void ownership.ready.then((granted) => {
      if (!disposed && granted) setOwned(true);
    });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [props.id]);
  return owned ? <PendingSendDriver id={props.id} /> : null;
}

function PendingSendDriver(props: { readonly id: string }): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  useDeliveryTimingEnd(props.id, send?.dispatch?.status === "uncertain");
  if (send?.returnRequested !== undefined)
    return <PendingMessageReturnDriver send={send} />;
  // An unconfirmed marked record waits for its landing to confirm it. A
  // confirmed one is driven, and main writes its record under a fresh proof.
  if (
    send !== null &&
    Object.hasOwn(send, "landingSource") &&
    (send.dispatch ?? null) === null &&
    !send.epicConfirmed
  )
    return <UnconfirmedMarkedSendReturn send={send} />;
  if (send !== null && Object.hasOwn(send, "landingSource"))
    return <AttachedMarkedSendDriver send={send} />;
  return <ActivePendingSendDriver {...props} />;
}

/**
 * Ends the send's timing wherever delivery stops for the person, so the clock
 * of the Retry that follows does not hold the time they took to press it.
 */
function useDeliveryTimingEnd(id: string, uncertain: boolean): void {
  const stopped = useStagedSandboxStore(
    (state): SandboxDeliveryOutcome | null => {
      const stage = state.bySurface[pendingSendSurfaceKey(id)];
      if (stage === undefined) return null;
      if (stageBlocker(stage) === "stop") return "withdrawn";
      if (stage.failure !== null) return stage.failure.kind;
      return stage.phase === "handoff" ? null : "withdrawn";
    },
  );
  const outcome = stopped ?? (uncertain ? "failed" : null);
  useEffect(() => {
    if (outcome !== null) finishSandboxDelivery(id, outcome);
  }, [id, outcome]);
  useEffect(
    () => () => {
      const send = readPendingSandboxSend(id);
      if (send === null) finishSandboxDelivery(id, "withdrawn");
      // A recorded delivery writes its own line.
      else if (send.delivery === null) finishSandboxDelivery(id, "interrupted");
    },
    [id],
  );
}

/** Attaches the send's task to its sandbox's team; `null` when the sandbox may open it without. */
function useStagedTeamAttach(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
): (() => Promise<unknown>) | null {
  const taskHostId = send.taskHostId ?? null;
  const client = useHostClientForHostId(taskHostId);
  // A task created on a team's computer already belongs to that team.
  const taskTeamId = useHostOwnerTeamId(taskHostId);
  const { mutateAsync: attachEnvironment } = useEpicAttachEnvironment(
    useEpicAttachmentClient(client),
    "landing",
  );
  const takeOperation = useEnvironmentCloud();
  const sandboxTeamId =
    stage?.target.configuration.kind === "team"
      ? stage.target.configuration.teamId
      : null;
  const teamId = sandboxTeamId === taskTeamId ? null : sandboxTeamId;
  const { epicId } = send;
  return useMemo(
    () =>
      teamId === null || taskAttachedThisRun(epicId, teamId)
        ? null
        : () =>
            attachEnvironment({
              epicId,
              teamId,
              operation: takeOperation === null ? null : takeOperation(),
            }),
    [attachEnvironment, epicId, takeOperation, teamId],
  );
}

/**
 * Drives a confirmed marked send once its task's attachment is checked: a
 * send confirmed before the attachment was required, or whose team's access
 * went since, goes back with the reason instead of waiting on a sandbox that
 * cannot open the task. The check has no answer while the task's computer is
 * still being reached, so it is asked again. Past the held-landing deadline
 * the send goes on, as it may be attached: the sandbox's own answer decides.
 * A refusal is an answer: from then on the send only goes back.
 */
function AttachedMarkedSendDriver(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  const { send } = props;
  const stage = useStagedSandbox(pendingSendSurfaceKey(send.id));
  const attachTeam = useStagedTeamAttach(send, stage);
  const [checked, setChecked] = useState(false);
  const goesOnAt = useRef<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A claimed create may have reached the sandbox: its own answer decides.
  const checking =
    attachTeam !== null &&
    !checked &&
    (send.dispatch ?? null) === null &&
    send.ended !== true &&
    send.stopRequested !== true;
  useEffect(() => {
    if (!checking || stage === null) return;
    let disposed = false;
    let retry: number | null = null;
    const isCurrent = (): boolean => !disposed;
    const retryIn = (ms: number): void => {
      retry = window.setTimeout(() => setAttempt((count) => count + 1), ms);
    };
    const stop = (): void => {
      disposed = true;
      if (retry !== null) window.clearTimeout(retry);
    };
    const giveBack = async (refused: RefusedAttach): Promise<void> => {
      const returned = await giveBackRefusedSend(send, stage, refused);
      if (!returned && isCurrent()) retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
    };
    const refusedBefore = refusedAttaches.get(send.id);
    if (refusedBefore !== undefined) {
      void giveBack(refusedBefore);
      return stop;
    }
    goesOnAt.current ??= Date.now() + HELD_LANDING_SEND_DEADLINE_MS;
    const goOn = window.setTimeout(() => {
      // An attempt still pending answers too late, even before React redraws.
      disposed = true;
      setChecked(true);
    }, goesOnAt.current - Date.now());
    void attachTeam().then(
      () => {
        if (isCurrent()) setChecked(true);
      },
      (error: unknown) => {
        if (!isCurrent()) return;
        if (!stagedAttachRefused(error)) {
          retryIn(ATTACH_RECHECK_MS);
          return;
        }
        window.clearTimeout(goOn);
        const refused: RefusedAttach = {
          notice: { error, line: stagedAttachRefusalLine(error) },
          giveBack: null,
        };
        refusedAttaches.set(send.id, refused);
        void giveBack(refused);
      },
    );
    return () => {
      stop();
      window.clearTimeout(goOn);
    };
  }, [attachTeam, attempt, checking, send, stage]);
  return checking ? null : <ActivePendingSendDriver id={send.id} />;
}

/** How long a held give-back or a lookup that could not tell waits before it asks again. */
const UNCONFIRMED_LOOKUP_RETRY_MS = 30_000;

/** How long an attachment check with no answer waits: at the app's start its computer is about to connect. */
const ATTACH_RECHECK_MS = 5_000;

/** Why a send came back, for a notice of its own. */
interface MarkedReturnNotice {
  readonly error: HostRpcError;
  readonly line: string;
}

/**
 * Sends going back to Drafts with nobody at the keyboard. Whichever finishes
 * the return, its caller or the return driver, says where the message went.
 */
const recoveredReturns = new Map<string, PendingSandboxSend>();

function recordRecoveredReturn(
  id: string,
  returned: ReturnedPendingSandboxSend,
): void {
  const send = recoveredReturns.get(id);
  if (send === undefined || returned.kind !== "landing-draft") return;
  recoveredReturns.delete(id);
  recordRecoveredSandboxSend(send, returned);
}

/**
 * Gives a marked send back to Drafts and says why and where. Resolves whether
 * it goes back: once main recorded the return, its own driver finishes it.
 */
async function returnMarkedSendToDrafts(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  notice: MarkedReturnNotice | null,
): Promise<boolean> {
  const sameAccount = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === send.userId;
  recoveredReturns.set(send.id, send);
  const end = await endMarkedPendingSandboxSend(
    send.id,
    {
      ended: null,
      destination: stage === null ? null : stagedSandboxDestination(stage),
    },
    sameAccount,
  );
  logLandingSendStop("left-send", { pendingId: send.id, step: "return", end });
  if (end === "held") {
    recoveredReturns.delete(send.id);
    return false;
  }
  if (notice !== null && sameAccount())
    toastSendRefusal(notice.error, notice.line);
  if (end === "returned")
    recordRecoveredReturn(send.id, {
      kind: "landing-draft",
      draftId: pendingSandboxRecoveryDraftId(send.id),
    });
  return true;
}

/** A send whose sandbox's team refused its task. */
interface RefusedAttach {
  readonly notice: MarkedReturnNotice;
  /** The give-back under way or done; `null` once main held it. */
  giveBack: Promise<boolean> | null;
}

/** By send, for as long as this window runs: a driver mounted again gives it back too. */
const refusedAttaches = new Map<string, RefusedAttach>();

/** One give-back at a time, so the reason is said once. */
function giveBackRefusedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  refused: RefusedAttach,
): Promise<boolean> {
  refused.giveBack ??= returnMarkedSendToDrafts(
    send,
    stage,
    refused.notice,
  ).then((returned) => {
    if (!returned) refused.giveBack = null;
    return returned;
  });
  return refused.giveBack;
}

/**
 * Settle an unconfirmed marked send its landing left, as a held Start-page
 * Send is: a create this window proved never sent goes back to Drafts at
 * once. Otherwise only the host the task was created on decides: a task it
 * finds is attached to its sandbox's team and confirmed through main, and one
 * it proves absent, or the team refuses, goes back. Past the held-landing
 * deadline anything but a found and attached task goes back, so the message is
 * never kept where nothing shows it.
 */
function settleLeftMarkedSend(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox | null;
  readonly client: EpicExistenceClient | null;
  /** Attaches the task to its sandbox's team; `null` when the sandbox may open it without. */
  readonly attachTeam: (() => Promise<unknown>) | null;
  readonly isCurrent: () => boolean;
  readonly retryIn: (ms: number) => void;
}): void {
  const { send, stage, client, attachTeam, isCurrent, retryIn } = input;
  const accountId = send.userId;
  const sameAccount = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === accountId;
  // A draft main proves another send took is not given back as a second copy.
  const giveBack = (
    reason: string,
    notice: MarkedReturnNotice | null,
  ): void => {
    logLandingSendStop("left-send", {
      pendingId: send.id,
      step: "give-back",
      reason,
    });
    void dropTakenSourceMarkedSend(send.id, sameAccount).then(
      async (dropped) => {
        if (dropped || (await returnMarkedSendToDrafts(send, stage, notice)))
          return;
        retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
      },
    );
  };
  if (pendingSandboxLandingIssue(send.id) === "never") {
    giveBack("never-issued", null);
    return;
  }
  const undecided = (
    reason: string,
    notice: MarkedReturnNotice | null,
  ): void => {
    const left = send.createdAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now();
    if (left <= 0) giveBack(reason, notice);
    else retryIn(Math.min(UNCONFIRMED_LOOKUP_RETRY_MS, left));
  };
  if (client === null) {
    undecided("no-client", null);
    return;
  }
  const confirm = (): void => {
    void confirmExistingMarkedSend(send.id, sameAccount).then((confirmed) => {
      if (confirmed) return;
      logLandingSendStop("left-send", {
        pendingId: send.id,
        step: "confirm-existing-held",
      });
      retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
    });
  };
  // Its sandbox starts once it is confirmed, and a team's sandbox can open
  // the task only after this attachment.
  const attachThenConfirm = (attach: () => Promise<unknown>): void => {
    const left = send.createdAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now();
    const unanswered = hostClientUnavailableError("epic.attachEnvironment");
    let limit: number | null = null;
    // At the deadline the send goes back even if the attachment is still out,
    // and a later answer changes nothing. One asked past it, as after a
    // restart, still gets a while to answer.
    const outOfTime = new Promise<never>((_resolve, reject) => {
      limit = window.setTimeout(
        () => reject(unanswered),
        left > 0 ? left : UNCONFIRMED_LOOKUP_RETRY_MS,
      );
    });
    const answered = Promise.race([attach(), outOfTime]).finally(() => {
      if (limit !== null) window.clearTimeout(limit);
    });
    void answered.then(
      () => {
        if (isCurrent()) confirm();
      },
      (error: unknown) => {
        logLandingSendStop("left-send", {
          pendingId: send.id,
          step: "attach",
          code: error instanceof HostRpcError ? error.code : null,
          current: isCurrent(),
        });
        if (!isCurrent()) return;
        if (stagedAttachRefused(error))
          giveBack("attach-refused", {
            error,
            line: stagedAttachRefusalLine(error),
          });
        else if (error === unanswered)
          giveBack("attach-unanswered", {
            error: unanswered,
            line: STAGED_ATTACH_FAILED_COPY,
          });
        else
          undecided(
            "attach-undecided",
            error instanceof HostRpcError
              ? { error, line: STAGED_ATTACH_FAILED_COPY }
              : null,
          );
      },
    );
  };
  void probeEpicExistence(client, send.epicId).then((verdict) => {
    logLandingSendStop("left-send", {
      pendingId: send.id,
      step: "lookup",
      verdict,
      current: isCurrent(),
    });
    if (!isCurrent()) return;
    if (verdict === "absent") giveBack("absent", null);
    else if (verdict !== "exists") undecided("lookup-undecided", null);
    // Only the stage names the sandbox and its team.
    else if (stage === null) giveBack("no-stage", null);
    else if (attachTeam === null) confirm();
    else attachThenConfirm(attachTeam);
  });
}

/**
 * Drives {@link settleLeftMarkedSend} for an unconfirmed marked send no
 * landing is finishing, whose source main proves gone. It runs again after
 * a wait, and whenever the record, its stage, the window's binding, the
 * landing or its task host changes.
 */
function UnconfirmedMarkedSendReturn(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  const { send } = props;
  const landing = useSyncExternalStore(subscribePendingSandboxLandings, () =>
    pendingSandboxLandingInFlight(send.id),
  );
  const binding = useSyncExternalStore(
    subscribeHostBindingSnapshot,
    getHostBindingSnapshot,
  );
  const stage = useStagedSandbox(pendingSendSurfaceKey(send.id));
  const [attempt, setAttempt] = useState(0);
  // A null host id names the app's host, which never held this task.
  const taskHostId = send.taskHostId ?? null;
  const client = useHostClientForHostId(taskHostId);
  const taskHost = useHostDirectoryEntryForHostId(taskHostId);
  const attachTeam = useStagedTeamAttach(send, stage);
  useEffect(() => {
    if (binding === null || landing) return;
    let disposed = false;
    let retry: number | null = null;
    const retryIn = (ms: number): void => {
      if (disposed) return;
      retry = window.setTimeout(() => setAttempt((count) => count + 1), ms);
    };
    const cleanup = (): void => {
      disposed = true;
      if (retry !== null) window.clearTimeout(retry);
    };
    // Its draft is still here, the message's only copy: the send just goes.
    if (markedSourceStillPresent(send)) {
      const accountId = send.userId;
      void dropSourcePresentMarkedSend(
        send.id,
        () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
      ).then((dropped) => {
        if (!dropped) retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
      });
      return cleanup;
    }
    // Main can refuse while its window file settles a write: the same gate
    // is asked again, and the timer ends with this record, stage or binding.
    if (!canCancelMarkedPendingSandboxSend(send.id)) {
      retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
      return cleanup;
    }
    settleLeftMarkedSend({
      send,
      stage,
      client: taskHostId === null ? null : client,
      attachTeam,
      isCurrent: () => !disposed,
      retryIn,
    });
    return cleanup;
  }, [
    attachTeam,
    attempt,
    binding,
    client,
    landing,
    send,
    stage,
    taskHost,
    taskHostId,
  ]);
  return null;
}

function awaitsLandingReturnAdmission(
  send: PendingSandboxSend | null,
): boolean {
  if (send === null || !landingGiveBackShape(send) || send.ended === true)
    return false;
  // A confirmed marked send may carry the Stop that gave it back.
  return (
    send.stopRequested !== true ||
    (send.epicConfirmed && Object.hasOwn(send, "landingSource"))
  );
}

function PendingMessageReturnDriver(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  const { id, returnRequested } = props.send;
  // Desktop main can hold the return until its drafts are readable for this
  // account; it announces the release by moving these, so the return runs again.
  const mainCoverage = useLandingSendStamps((state) => state.view?.coverage);
  const mainDraftRevision = useLandingSendStamps(
    (state) => state.view?.displacedDraftRevision,
  );
  const needsLandingAdmission = awaitsLandingReturnAdmission(props.send);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!needsLandingAdmission || !desktopUndeliveredSends()) return;
    let disposed = false;
    let running = false;
    let owed: PendingLandingReturnWake | null = null;
    const accountId = props.send.userId;
    const eligible = (): boolean => {
      const current = readPendingSandboxSend(id);
      return (
        !disposed &&
        accountId !== null &&
        installedAccountPreferences() === accountId &&
        ownsPendingSandboxSendExclusively(id) &&
        current?.userId === accountId &&
        awaitsLandingReturnAdmission(current)
      );
    };
    const runWake = (witness: PendingLandingReturnWake): void => {
      if (!eligible() || !witness.sourceCurrent()) return;
      if (running) {
        owed = witness;
        return;
      }
      running = true;
      void resumePendingSandboxMessageReturnAfterCurrent(id, witness, eligible)
        .then((returned) => recordRecoveredReturn(id, returned))
        .catch(() => undefined)
        .finally(() => {
          running = false;
          const next = owed;
          owed = null;
          if (next !== null) runWake(next);
        });
    };
    const wake = (): void => {
      if (!eligible() || accountId === null) return;
      const witness = capturePendingLandingReturnWake(id, accountId);
      if (witness !== null) runWake(witness);
    };
    const stop = subscribeAccountPreferences(wake);
    // Mount can observe an intent while its original owner is still settling.
    void resumePendingSandboxMessageReturnOnMount(id, eligible)
      .then((returned) => recordRecoveredReturn(id, returned))
      .catch(() => undefined);
    return () => {
      disposed = true;
      stop();
    };
  }, [id, needsLandingAdmission, props.send.userId]);
  let observedIntent: unknown = returnRequested;
  if (needsLandingAdmission && desktopUndeliveredSends()) {
    try {
      observedIntent = JSON.stringify(returnRequested);
    } catch {
      observedIntent = null;
    }
  }
  useEffect(() => {
    if (observedIntent === null || observedIntent === undefined) return;
    let retry: number | null = null;
    let disposed = false;
    // As it was decided when it began, sandbox and all.
    void resumePendingSandboxMessageReturn(id)
      .then((returned) => recordRecoveredReturn(id, returned))
      .catch(() => undefined)
      .then(() => {
        // A finished return unmounts this driver. A held one, such as after
        // a failed save, leaves the message only here: it is asked again.
        if (disposed || !needsLandingAdmission) return;
        retry = window.setTimeout(
          () => setAttempt((count) => count + 1),
          UNCONFIRMED_LOOKUP_RETRY_MS,
        );
      });
    return () => {
      disposed = true;
      if (retry !== null) window.clearTimeout(retry);
    };
  }, [
    attempt,
    id,
    mainCoverage,
    mainDraftRevision,
    needsLandingAdmission,
    observedIntent,
  ]);
  return null;
}

function ownsNewTask(send: PendingSandboxSend | null): boolean {
  return (
    !!send?.epicConfirmed &&
    send.request.kind === "chat" &&
    !send.ended &&
    !send.stopRequested &&
    !send.delivery &&
    send.dispatch?.status !== "uncertain"
  );
}

function canOpenTask(stage: StagedSandbox | null): stage is StagedSandbox {
  return (
    stage?.failure === null &&
    stage.target.configuration.kind !== "team" &&
    (stage.phase === "creating" || stage.phase === "handoff")
  );
}

function useDestinationTask(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
) {
  const hostId = stage?.createdHostId ?? null;
  const stamp = setup.useSetupAfter((rows) => {
    const admission = rows.get(hostId ?? "");
    return admission?.proof && admission.report?.id === stage?.createdSandboxId
      ? (admission.stamp ?? null)
      : null;
  });
  const current = ownsNewTask(send) && canOpenTask(stage) && stamp !== null;
  usePendingTaskStatus({
    epicId: send?.epicId ?? null,
    userId: send?.userId ?? null,
    hostId: current ? hostId : null,
    waiting: !send?.dispatch && stage?.phase === "creating",
    admission: stamp,
  });
}

function ActivePendingSendDriver(props: { readonly id: string }): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const surfaceKey = pendingSendSurfaceKey(props.id);
  const observedStage = useStagedSandbox(surfaceKey);
  const stage = observedStage ?? send?.stopStage ?? null;
  useDestinationTask(send, stage);
  usePendingSendRecovery(props.id, send, stage);
  usePendingStagedRun(send, stage, surfaceKey);
  const dispatch = send?.dispatch ?? null;
  if (send !== null && dispatch !== null) {
    return <PendingDispatchDriver send={send} dispatch={dispatch} />;
  }
  // A terminal asked for in place of an agent waits on no agent: the task's
  // strip opens it once the sandbox is up.
  if (send === null || stage === null || send.ended === true) {
    return null;
  }
  if (
    send.request.kind === "message" &&
    isOpencodeFamilyHarness(send.settings.harnessId) &&
    stage.createdHostId !== null
  )
    return (
      <PendingMessageLineDelivery
        send={send}
        stage={stage}
        chatId={send.request.chatId}
        hostId={send.request.hostId ?? stage.createdHostId}
      />
    );
  return <PendingSendDelivery send={send} stage={stage} chatLineReady />;
}

/** Runs only an undispatched send; its captured intent survives older terminal records. */
function usePendingStagedRun(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  surfaceKey: string,
): void {
  const runner = useStagedSandboxRunner();
  useEffect(() => {
    if (send === null) return;
    const current = readStagedSandbox(surfaceKey);
    const plan = transitionPendingSend(
      pendingSendState(send, stageBlocker(current)),
      "observe",
      pendingSendFactsFor(send, {
        ...UNKNOWN_PENDING_SEND_FACTS,
        stageStatus: current?.phase ?? "missing",
        wakeInFlight: stagedRunActive(surfaceKey),
      }),
    );
    if (!plan.effects.includes("run-stage") || current === null) return;
    executePendingStageRun(send, current, runner);
  }, [runner, send, stage, surfaceKey]);
}

/** The kernel's run-stage effect preserves the original terminal/send intent and key. */
function executePendingStageRun(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  runner: StagedSandboxRunner,
): void {
  const surfaceKey = pendingSendSurfaceKey(send.id);
  if (send.request.kind === "terminal" && !stage.openTerminal)
    useStagedSandboxStore.getState().report(surfaceKey, { openTerminal: true });
  runner(surfaceKey, stagedCreateNeedsFreshKey(stage), {
    taskId: send.epicId,
    resume: stage.phase === "creating" && stage.failure === null,
  });
}

/** Retains the send's stage ownership and recovers interrupted task creation. */
function usePendingSendRecovery(
  id: string,
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
): void {
  const surfaceKey = pendingSendSurfaceKey(id);
  useEffect(
    () => holdHandoffOwner(surfaceKey, null, SEND_OWNER_STAYS),
    [surfaceKey],
  );
  // A confirmed marked send whose stage is gone goes back through main, with
  // no sandbox. Main's record is what it returns: a return main did not
  // finish runs again after a wait, or once main serves other bytes.
  const stagelessReturn =
    send !== null &&
    Object.hasOwn(send, "landingSource") &&
    send.epicConfirmed &&
    stage === null &&
    transitionPendingSend(
      pendingSendState(send, "none"),
      "stage-lost",
      pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS),
    ).effects.includes("remove")
      ? pendingSandboxSendRecordText(send)
      : null;
  const [stagelessAttempt, setStagelessAttempt] = useState(0);
  useEffect(() => {
    const live = readPendingSandboxSend(id);
    if (stagelessReturn === null || live === null) return;
    let disposed = false;
    let retry: number | null = null;
    const accountId = live.userId;
    void returnMarkedPendingSandboxSend(
      id,
      { ended: null, destination: null },
      () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
    ).then((returned) => {
      if (returned || disposed) return;
      retry = window.setTimeout(
        () => setStagelessAttempt((count) => count + 1),
        UNCONFIRMED_LOOKUP_RETRY_MS,
      );
    });
    return () => {
      disposed = true;
      if (retry !== null) window.clearTimeout(retry);
    };
  }, [id, stagelessReturn, stagelessAttempt]);
  useEffect(() => {
    if (send === null || stagelessReturn !== null) return;
    const event = stage === null ? "stage-lost" : "reload";
    const plan = transitionPendingSend(
      pendingSendState(send, stageBlocker(stage)),
      event,
      pendingSandboxSendFacts(id, UNKNOWN_PENDING_SEND_FACTS),
    );
    if (
      plan.effects.includes("return-message") ||
      plan.effects.includes("remove")
    ) {
      const returned = returnPendingSandboxSendOnItsSandbox(id);
      // A send whose window went before its task was confirmed: nothing else
      // is left to say where its message went. Stopped and rested sends have
      // receipts of their own.
      if (
        !send.epicConfirmed &&
        send.ended !== true &&
        returned.kind === "landing-draft"
      )
        recordRecoveredSandboxSend(send, returned);
    }
    if (plan.effects.includes("rehydrate")) rehydratePendingSandboxSend(id);
  }, [id, send, stage, stagelessReturn]);
}

interface PendingSendDeliveryProps {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
}

/** Read the bound chat's current line, including when its tile is closed. */
function PendingMessageLineDelivery(
  props: PendingSendDeliveryProps & {
    readonly chatId: string;
    readonly hostId: string;
  },
): ReactNode {
  const { send, stage, chatId, hostId } = props;
  const handle = useChatSessionHandleForContainer(
    send.epicId,
    chatId,
    hostId,
    stage.phase === "handoff",
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(listener),
    [handle],
  );
  const getSnapshot = useCallback(
    () => handle?.store.getState().chat ?? null,
    [handle],
  );
  const chat = useSyncExternalStore(subscribe, getSnapshot, () => null);
  return (
    <ChatOpencodeLineContext
      value={chat === null ? null : chatOpencodeLine(chat)}
    >
      <PendingSendDelivery
        send={send}
        stage={stage}
        chatLineReady={chat !== null}
      />
    </ChatOpencodeLineContext>
  );
}

/**
 * Once the sandbox is up and its host connected: waits for the agent the
 * person asked for to be ready there, then hands it the message. An agent
 * that cannot run there, or whose install failed, is said on the line in
 * place; the message is never moved to another agent.
 */
function PendingSendDelivery(
  props: PendingSendDeliveryProps & { readonly chatLineReady: boolean },
): ReactNode {
  const { send, stage } = props;
  const prepareFixFile = useSetupFixFilePreparation();
  const supplyMessageFiles = useSupplyMessageFiles();
  const takeWritePress = useWritePress();
  const runner = useStagedSandboxRunner();
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const sandbox = useWatchedSandboxRow(
    stage.createdSandboxId,
    surfaceKey,
    send,
  );
  const { rowState, opening, confirmedStart } = sandbox;
  const { client, requested, model, environment } = usePendingDeliveryReadiness(
    send,
    stage,
    sandbox,
    props.chatLineReady,
  );
  useEarlyImageUpload(send, stage, client);
  const delivering = stage.phase === "handoff" && stage.failure === null;
  const { agentsAnswered, providersAnswered, gate } = requested;
  // Open the delivery before the scoped query's mount dispatch can attach its hint.
  useLayoutEffect(() => {
    if (delivering)
      markSandboxDeliveryReadiness(
        send.id,
        environment,
        {
          agents: agentsAnswered,
          providers: providersAnswered,
          gate,
        },
        stage,
      );
  }, [
    delivering,
    send.id,
    environment,
    agentsAnswered,
    providersAnswered,
    gate,
    stage,
  ]);
  const [mountToken] = useState(() => Symbol());
  const waitingForEarlierRequest = usePreparingDeliveries((running) => {
    const earlier = running.get(send.id);
    return (
      earlier !== undefined &&
      (earlier.mountToken !== mountToken ||
        !sameHandoffTarget(earlier.stage, stage) ||
        earlier.openingId !== opening?.identity)
    );
  });
  // A new settings receipt cannot confirm an account chosen before the
  // sign-in or admission changed while this send was preparing its files.
  const liveSettings = useRef<
    ((captured: PendingOpeningScope | null) => ConfirmedClaim | null) | null
  >(null);
  useLayoutEffect(() => {
    liveSettings.current = (captured) => {
      if (
        client === null ||
        captured?.identity !== opening?.identity ||
        (captured && !captured.current())
      )
        return null;
      return confirmedStart();
    };
    return () => {
      liveSettings.current = null;
    };
  }, [client, opening, confirmedStart]);
  const event = sandboxObservation(stageBlocker(stage), environment);
  const plan = transitionPendingSend(
    pendingSendState(send, stageBlocker(stage)),
    event,
    pendingSendFactsFor(send, environment),
  );
  const polling = plan.effects.includes("poll");
  const refetchAgent = requested.refetch;
  const refetchSandboxes = sandbox.refetch;
  const refetchModel = model.refetch;
  useEffect(() => {
    if (!polling) return;
    return startVisibleInterval({
      tick: () => {
        refetchAgent();
        void refetchSandboxes();
      },
      intervalMs: READINESS_POLL_MS,
      fireOnShow: true,
    });
  }, [polling, refetchAgent, refetchSandboxes]);
  const waitingSince =
    delivering && plan.effects.includes("report-provider")
      ? stage.stepAt
      : null;
  usePendingProbeRefresh(waitingSince, requested.pendingHarness);
  usePendingProbeRefresh(waitingSince, requested.pendingProvider);
  useEffect(() => {
    const resolved = pendingStageObservation(
      send.id,
      stage,
      environment,
      rowState,
    );
    if (resolved === null || executePendingStageDecision(resolved, runner))
      return;
    if (
      waitingForEarlierRequest &&
      resolved.decision.effects.includes("prepare")
    )
      return;
    function settingsCurrent(latest: StagedSandbox) {
      return sameHandoffTarget(latest, stage)
        ? (liveSettings.current?.(opening) ?? null)
        : null;
    }
    executePendingReadiness({
      mountToken,
      opening,
      settingsCurrent,
      decision: resolved.decision,
      send: resolved.send,
      stage: resolved.stage,
      client,
      prepareFixFile,
      supplyFiles: (content, target) =>
        supplyMessageFiles({
          content,
          target,
          press: takeWritePress(),
          signal: null,
          readKept: null,
        }),
      requested: {
        readiness: requested.readiness,
        profileId: requested.profileId,
        profiles: requested.profiles,
        removedProfiles: requested.removedProfiles,
      },
      model: { model: model.model, refetch: refetchModel },
    });
  }, [
    client,
    environment,
    event,
    model.model,
    refetchModel,
    runner,
    requested.profileId,
    requested.profiles,
    requested.readiness,
    requested.removedProfiles,
    waitingForEarlierRequest,
    mountToken,
    opening,
    prepareFixFile,
    rowState,
    send,
    stage,
    supplyMessageFiles,
    surfaceKey,
    takeWritePress,
  ]);
  return null;
}

interface PendingStageObservation {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly action: PendingStageRetryAction;
  readonly manualRetry: boolean;
  /** Who a manual retry's press was shown would pay. */
  readonly pressedAccount: AccountContext | undefined;
  readonly decision: PendingSendTransition;
  /** The row the decision observed; a withdrawal keeps a resting sandbox. */
  readonly rowState: HostSandboxState | null;
}

/** Resolve and acknowledge the current mailbox before executing any accepted intent. */
function pendingStageObservation(
  id: string,
  captured: StagedSandbox,
  environment: PendingSendFacts,
  rowState: HostSandboxState | null,
): PendingStageObservation | null {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return null;
  const send = sends[id];
  const surfaceKey = pendingSendSurfaceKey(id);
  const stage = readStagedSandbox(surfaceKey);
  // A layout update can replace the request before this effect. Only
  // its own render has the readiness callback for the new handoff.
  if (
    stage === null ||
    (stage.phase === "handoff" &&
      (captured.phase !== "handoff" || !sameHandoffTarget(stage, captured)))
  )
    return null;
  const retry = stage.retryRequest;
  const action = retry?.action ?? "send-again";
  const requestedRetry =
    retry !== undefined &&
    retryStillAsked(retry, send, stage) &&
    !retryAimsAtGoneSandbox(action, stage);
  const event = sandboxObservation(stageBlocker(stage), environment);
  const decision = transitionPendingSend(
    pendingSendState(send, stageBlocker(stage)),
    requestedRetry ? "consume-retry" : event,
    pendingSendFactsFor(send, {
      ...environment,
      stageStatus: stage.phase,
      stageGone: stagedSandboxProvedGone(stage.failure),
      stageCurrent: stage.phase === "handoff",
      retryAction: action,
      retryObservation: event,
    }),
  );
  if (!acknowledgePendingStageRetry(surfaceKey, retry?.id, decision))
    return null;
  return {
    send,
    stage,
    action,
    manualRetry: requestedRetry,
    pressedAccount: retry?.pressedAccount,
    decision,
    rowState,
  };
}

/** A failed acknowledgement may hold an accepted action, never a refused observation. */
function acknowledgePendingStageRetry(
  surfaceKey: string,
  requestId: string | undefined,
  decision: PendingSendTransition,
): boolean {
  if (
    !decision.effects.includes("acknowledge-retry") ||
    requestId === undefined
  )
    return true;
  try {
    useStagedSandboxStore
      .getState()
      .report(surfaceKey, { retryHandledId: requestId });
    return true;
  } catch {
    return !decision.effects.includes("retry");
  }
}

/** Stage work needs the captured failure; readiness retries may clear only its projection. */
function executePendingStageDecision(
  plan: PendingStageObservation,
  runner: StagedSandboxRunner,
): boolean {
  const { send, stage, manualRetry, decision, rowState } = plan;
  if (
    decision.effects.includes("retry") &&
    (Object.hasOwn(send, "landingSource")
      ? holdMarkedPendingObservation(send, decision)
      : usePendingSandboxSendStore
          .getState()
          .holdObservation(send.id, decision)) === null
  )
    return true;
  const running = decision.effects.includes("run-stage");
  if (decision.effects.includes("retry") && !running)
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(send.id), { failure: null });
  if (running) {
    if (manualRetry && decision.effects.includes("retry"))
      executePendingStageRetry(plan, runner);
    else executePendingStageRun(send, stage, runner);
    return true;
  }
  if (
    decision.effects.includes("return-message") ||
    decision.effects.includes("remove")
  ) {
    returnWatchedSend(send, stage, rowState, null);
    return true;
  }
  return false;
}

interface ConfirmedClaim {
  readonly readSequence: number | null;
  readonly start: ConfirmedSandboxStart;
  readonly episode: string;
}

/** The start and episode whose settings a claim may rely on, or null: no claim now. */
type SettingsCurrent = (latest: StagedSandbox) => ConfirmedClaim | null;

/** The file step of a held message, pressed when its sandbox can take it. */
type SupplyHeldFiles = (
  content: JsonContent,
  target: MessageFilesTarget,
) => Promise<MessageFilesOutcome>;

/** Executes the query and preparation effects after the owner checked identity and mailbox. */
function executePendingReadiness(input: {
  readonly decision: PendingSendTransition;
  readonly mountToken: symbol;
  readonly opening: PendingOpeningScope | null;
  readonly settingsCurrent: SettingsCurrent;
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly prepareFixFile: PrepareSetupFixFile;
  readonly supplyFiles: SupplyHeldFiles;
  readonly requested: Pick<
    PendingAgentReadiness,
    "readiness" | "profileId" | "profiles" | "removedProfiles"
  >;
  readonly model: Pick<SandboxDefaultModel, "model" | "refetch">;
}): void {
  const { decision, send, stage: current, client, requested, model } = input;
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const refetchModel = model.refetch;
  if (
    decision.effects.includes("report-provider") &&
    requested.readiness !== null
  ) {
    agentNotReady(surfaceKey, current.failure, requested.readiness);
  }
  if (decision.effects.includes("fetch-model")) void refetchModel();
  if (decision.effects.includes("report-not-sent")) notSent(surfaceKey);
  if (
    !decision.effects.includes("prepare") ||
    requested.readiness?.kind !== "ready"
  )
    return;
  clearPendingSandboxFailure(surfaceKey);
  preparePendingReadySend({
    mountToken: input.mountToken,
    opening: input.opening,
    send,
    settingsCurrent: input.settingsCurrent,
    stage: current,
    client,
    prepareFixFile: input.prepareFixFile,
    supplyFiles: input.supplyFiles,
    model: model.model,
    profileId: requested.profileId,
    profiles: requested.profiles,
    removedProfiles: requested.removedProfiles,
    opencodeLine: requested.readiness.opencodeLine,
  });
}

/** Executes preparation against the same destination observation the kernel authorized. */
function preparePendingReadySend(input: {
  readonly send: PendingSandboxSend;
  readonly mountToken: symbol;
  readonly opening: PendingOpeningScope | null;
  readonly settingsCurrent: SettingsCurrent;
  readonly stage: StagedSandbox;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly prepareFixFile: PrepareSetupFixFile;
  readonly supplyFiles: SupplyHeldFiles;
  readonly model: string | null;
  readonly profileId: string | null;
  readonly profiles: ReadonlyArray<ProviderProfile> | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, stage, client } = input;
  const hostId = stage.createdHostId;
  if (hostId === null) return;
  // A team's sandbox is its team's to pay, whatever its version reads.
  if (
    stage.target.configuration.kind !== "team" &&
    olderComputerLeavesAccount(send.settings, hostId)
  ) {
    holdForOlderComputer(send);
    return;
  }
  const settings = settingsForComputer(
    {
      ...send.settings,
      model: input.model ?? send.settings.model,
      profileId:
        send.request.kind === "chat"
          ? input.profileId
          : resolveSeededProfileId(
              send.settings.profileId,
              input.profiles,
              input.removedProfiles,
              true,
            ),
    },
    hostId,
  );
  if (send.request.kind === "fork")
    deliverPendingFork({
      settingsCurrent: input.settingsCurrent,
      send,
      request: send.request,
      stage,
      hostId,
      settings,
      opencodeLine: input.opencodeLine,
    });
  else if (client !== null)
    prepareAndDeliverSend({
      mountToken: input.mountToken,
      opening: input.opening,
      send,
      stage,
      settingsCurrent: input.settingsCurrent,
      hostId,
      client,
      settings,
      prepareFixFile: input.prepareFixFile,
      supplyFiles: input.supplyFiles,
      opencodeLine: input.opencodeLine,
    });
}

/** Keeps what was to be sent, with Retry and give back, and says why. */
function holdForOlderComputer(send: PendingSandboxSend): void {
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const decision = transitionPendingSend(
    pendingSendState(send, stageBlocker(readStagedSandbox(surfaceKey))),
    "prepare-failed",
    pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS),
  );
  if (!decision.effects.includes("report-not-sent")) return;
  notSent(surfaceKey);
  toast.error(OLDER_COMPUTER_ACCOUNT_HINT);
}

type PendingProbe = Pick<UseQueryResult, "dataUpdatedAt" | "refetch">;

function pendingProbe<T>(
  readiness: RequestedAgentReadiness | null,
  query: UseQueryResult<T>,
  isPending: (answer: T) => boolean,
): PendingProbe | null {
  return readiness?.kind === "waiting" &&
    query.isSuccess &&
    !query.isFetching &&
    isPending(query.data)
    ? query
    : null;
}

// Probe and pack completion send no event. Schedule one read per pending answer
// from the selected agent, leaving the ordinary poll in charge on error.
function usePendingProbeRefresh(
  since: number | null,
  probe: PendingProbe | null,
): void {
  const refetch = probe?.refetch;
  const answeredAt = probe?.dataUpdatedAt;
  useEffect(() => {
    if (since === null || !refetch || answeredAt === undefined) return;
    const now = Date.now();
    const delay = pendingProbePauseMs(now - since);
    if (delay === null) return;
    const timer = window.setTimeout(
      () => {
        if (
          isDocumentVisible() &&
          pendingProbePauseMs(Date.now() - since) !== null
        )
          void refetch({ cancelRefetch: false });
      },
      Math.max(0, answeredAt + delay - now),
    );
    return () => window.clearTimeout(timer);
  }, [since, refetch, answeredAt]);
}

interface PendingAgentReadiness {
  readonly gate: AgentGate | undefined;
  readonly readiness: RequestedAgentReadiness | null;
  readonly profileId: string | null;
  readonly profiles: ReadonlyArray<ProviderProfile> | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly agentsAnswered: boolean;
  readonly providersAnswered: boolean;
  readonly pendingHarness: PendingProbe | null;
  readonly pendingProvider: PendingProbe | null;
  readonly refetch: () => void;
}

/** Delivery and explicit Retry observe the same destination query facts. */
function usePendingDeliveryReadiness(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  {
    environment: sandbox,
    opening,
  }: {
    readonly environment: PendingSendFacts;
    readonly opening: PendingOpeningScope | null;
  },
  chatLineReady: boolean,
): {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly requested: PendingAgentReadiness;
  readonly model: SandboxDefaultModel;
  readonly environment: PendingSendFacts;
} {
  const hostId = stage?.createdHostId ?? null;
  const client = useHostClientForHostId(hostId);
  const opencodeLine = useChatOpencodeLine();
  const active =
    stage?.phase === "handoff" &&
    send.request.kind !== "terminal" &&
    chatLineReady;
  const early = useAsksAgentsEarly(send, stage);
  const requested = useRequestedAgentOnHost({
    client: active || early ? client : null,
    hostId,
    active,
    early,
    opening,
    send,
    opencodeLine,
  });
  const needsModel = send.settings.model.length === 0;
  const model = useSandboxDefaultModel({
    client: active && needsModel ? client : null,
    hostId,
    requestId: send.id,
    harnessId: send.settings.harnessId,
    profileId: send.request.kind === "chat" ? requested.profileId : null,
    automatic: false,
  });
  const environment = useMemo<PendingSendFacts>(
    () => ({
      ...sandbox,
      clientReady: client !== null,
      agentReady: requested.readiness?.kind === "ready",
      modelReady: !needsModel || model.model !== null,
      modelUnavailable: needsModel && model.unavailable,
      stageCurrent: stage?.phase === "handoff",
      stageStatus: stage?.phase ?? "missing",
    }),
    [
      client,
      model.model,
      model.unavailable,
      needsModel,
      requested.readiness,
      sandbox,
      stage?.phase,
    ],
  );
  return { client, requested, model, environment };
}

function accountClient(
  input: {
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly early: boolean;
    readonly opening: PendingOpeningScope | null;
    readonly send: PendingSandboxSend;
  },
  activeChat: boolean,
) {
  if (activeChat) return input.client;
  return input.early &&
    input.opening &&
    input.send.accountFollowsDefault &&
    input.client?.getRequestContextUserId() === input.send.userId
    ? input.client
    : null;
}

/**
 * The agent's setup readiness on the sandbox. Requests with an inherited
 * profile also resolve it here. A filtered lookup can start with the harness
 * check. Keep the full list and the account decision at handoff because
 * accounts can still change while settings apply.
 */
function useRequestedAgentOnHost(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly active: boolean;
  readonly early: boolean;
  readonly opening: PendingOpeningScope | null;
  readonly send: PendingSandboxSend;
  readonly opencodeLine: OpencodeLine | null;
}): PendingAgentReadiness {
  const { client, hostId, active, early, send, opencodeLine } = input;
  const { harnessId } = send.settings;
  const asksAgents = active || early;
  const harnesses = useGuiHarnessesQueryForClient(client, {
    enabled: asksAgents,
    subscribed: asksAgents,
  });
  const providers = useProvidersListForClient(client, {
    enabled: active,
    subscribed: active,
  });
  // A setting that applies meanwhile can turn an agent on or off.
  useProvidersChangedHost(early ? hostId : null);
  const providerRows = providers.data?.providers;
  const isNewChat = send.request.kind === "chat";
  const launchReadiness = isNewChat
    ? stagedChatAgentReadiness
    : requestedAgentReadiness;
  const refetchHarnesses = harnesses.refetch;
  const baseReadiness = useReadinessAfterEarlyCheck({
    readiness: active
      ? launchReadiness(
          harnessId,
          harnesses.data?.harnesses,
          providerRows,
          opencodeLine,
        )
      : null,
    early,
    asking: harnesses.isFetching,
    answeredAt: harnesses.dataUpdatedAt,
    askAgain: refetchHarnesses,
  });
  const activeChat = active && isNewChat;
  const launchReady = baseReadiness?.kind === "ready";
  const defaultAccount = useFirstMessageDefaultProfileId({
    pendingSandbox: {
      opening: input.opening,
      fullEntryHash: providers.entryHash,
      hintBuilt: (attempt) =>
        markSandboxDelivery(send.id, attempt === 1 ? "hint1" : "hint2"),
    },
    client: accountClient(input, activeChat),
    requestId: send.id,
    active: activeChat && launchReady,
    hostId,
    harnessId,
    profileId: send.settings.profileId,
    accountFollowsDefault: send.accountFollowsDefault === true,
    providers: providers.data,
    providerUpdatedAt: providers.dataUpdatedAt,
    harnesses: harnesses.data?.harnesses,
    catalogUpdatedAt: harnesses.dataUpdatedAt,
  });
  const readiness: RequestedAgentReadiness | null = defaultAccount.waiting
    ? { kind: "waiting" }
    : baseReadiness;
  const providerId = isNewChat ? null : guiHarnessIdToProviderId(harnessId);
  const profiles = useMemo(
    () =>
      providerId === null
        ? undefined
        : providerRows?.find((provider) => provider.providerId === providerId)
            ?.profiles,
    [providerId, providerRows],
  );
  const removedProfiles = useMemo(
    () => removedProfilesForProvider(providers.data, providerId),
    [providers.data, providerId],
  );
  const refetchProviders = providers.refetch;
  const { refetchScopedProvider } = defaultAccount;
  const refetch = useCallback((): void => {
    // A slow refresh must survive the next poll. The deliberate replacement
    // of a pre-handoff read in useReadinessAfterEarlyCheck stays separate.
    void refetchHarnesses({ cancelRefetch: false });
    void refetchProviders({ cancelRefetch: false });
    void refetchScopedProvider?.({ cancelRefetch: false });
  }, [refetchHarnesses, refetchProviders, refetchScopedProvider]);
  const gate = launchReady ? defaultAccount.decision : "pending-executable";
  return {
    readiness,
    gate: isNewChat ? gate : undefined,
    profileId: defaultAccount.profileId,
    profiles,
    removedProfiles,
    agentsAnswered: harnesses.data !== undefined,
    providersAnswered: providers.data !== undefined,
    pendingHarness: pendingProbe(readiness, harnesses, (answer) =>
      answer.harnesses.some(
        (row) => row.id === harnessId && row.availabilityPending,
      ),
    ),
    pendingProvider: pendingProbe(
      readiness,
      providers,
      (answer) =>
        providerPackPreparingForSandboxAgent(
          harnessId,
          answer.providers,
          opencodeLine ?? newChatOpencodeLineFromProviders(answer.providers),
        )?.kind === "downloading",
    ),
    refetch,
  };
}

/**
 * The sandbox's own row, read again from here on: a send taken up after a
 * gap may wait on a sandbox destroyed meanwhile, whose host never answers.
 * Only a read sent after the pending request counts, so an older list
 * never reads as its sandbox being gone. A row that failed is said
 * on the line; `failed` is whether it did.
 */
interface PendingSandboxRowFacts {
  readonly readSequence: number | null;
  readonly row: SandboxSummary | null;
  readonly issuingRow: SandboxSummary | null;
  readonly waitingRow: SandboxSummary | null;
  readonly observation: PendingSandboxObservation;
  readonly known: boolean;
  readonly ready: boolean;
  readonly failure: StagedSandboxFailure | null;
  readonly terminal: boolean;
  readonly refetch: () => Promise<unknown>;
  /** A read sent now, in place of one already out. */
  readonly readNow: () => Promise<unknown>;
}

const TERMINAL_SANDBOX_STATES = new Set<HostSandboxState>([
  "failed",
  "destroying",
  "destroyed",
]);

/** A frozen resting sandbox needs credits too; its request remains accountable. */
function pendingSandboxFailure(
  row: SandboxSummary | null,
): StagedSandboxFailure | null {
  if (row?.frozen === true && !TERMINAL_SANDBOX_STATES.has(row.state)) {
    return { kind: "credits", shortfallMc: null };
  }
  const verdict = settleVerdict(row);
  return verdict?.kind === "failure" ? verdict.failure : null;
}

function pendingRowHost(row: SandboxSummary | null): PendingSendFacts["host"] {
  if (row === null || TERMINAL_SANDBOX_STATES.has(row.state)) return "ended";
  if (row.state === "awake") return "awake";
  if (row.state === "suspended" || row.state === "stopped") return "resting";
  return "waking";
}

interface AuthoritativeRowSelection {
  readonly row: SandboxSummary | null;
  readonly sentAt: number | null;
  readonly sequence: number | null;
  readonly failed: boolean;
  readonly identityMatches: boolean;
  readonly missingSandboxId: string | undefined;
}

function sandboxRowFailed(
  selected: SandboxSingleRowAnswer | null,
  rowError: boolean,
  listError: boolean,
): boolean {
  return selected?.kind === "row" ? rowError : rowError || listError;
}

function resolveAuthoritativeSandboxRow(input: {
  readonly sandboxId: string | null;
  readonly hostId: string | null;
  readonly owner: string | null;
  readonly currentUserId: string | null;
  readonly selected: SandboxSingleRowAnswer | null;
  readonly rowError: boolean;
  readonly listError: boolean;
}): AuthoritativeRowSelection {
  const { sandboxId, hostId, owner, currentUserId, selected } = input;
  const failed = sandboxRowFailed(selected, input.rowError, input.listError);
  const authoritative =
    selected !== null &&
    owner === currentUserId &&
    Boolean(sandboxId) &&
    !failed;
  const row = authoritative ? selected.row : null;
  return {
    row,
    sentAt: selected?.sentAt ?? null,
    sequence: selected?.sequence ?? null,
    failed,
    identityMatches: authoritative && (row === null || row.hostId === hostId),
    missingSandboxId: row === null ? (sandboxId ?? undefined) : undefined,
  };
}

/** Only a successful fresh read made for this account can settle its sandbox. */
function usePendingSandboxRowFacts(
  sandboxId: string | null,
  userId: string | null,
  hostId: string | null,
  sendId: string | null,
): PendingSandboxRowFacts {
  const [mountedAt] = useState(() => Date.now());
  const currentUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const sandboxRow = useSandboxSingleRow(sandboxId);
  const sandboxList = useSandboxList(false);
  const refetchQuery = sandboxRow.refetch;
  const refetch = useCallback(
    () => refetchQuery({ cancelRefetch: false }),
    [refetchQuery],
  );
  const readNow = useCallback(
    () => refetchQuery({ cancelRefetch: true }),
    [refetchQuery],
  );
  useEffect(() => {
    if (sendId !== null)
      usePendingSandboxSendStore.getState().ensureObservationBoundary(sendId);
  }, [sendId, sandboxRow.data, sandboxList.data]);
  const send = usePendingSandboxSendStore((state) =>
    sendId === null ? null : (state.sends[sendId] ?? null),
  );
  const resolved = resolveAuthoritativeSandboxRow({
    sandboxId,
    hostId,
    owner: userId,
    currentUserId,
    selected: selectNewestSandboxRowAnswer(
      sandboxId,
      sandboxRow.data,
      sandboxList.data,
      sandboxListReadSentAt,
    ),
    rowError: sandboxRow.isError,
    listError: sandboxList.isError,
  });
  const { row, sentAt, sequence, failed, identityMatches, missingSandboxId } =
    resolved;
  const observation: PendingSandboxObservation = {
    kind: "list",
    sentAt,
    mountedAt,
    missingSandboxId,
  };
  useEffect(() => {
    if (
      sendId !== null &&
      sandboxId !== null &&
      row !== null &&
      identityMatches
    )
      markPendingSandboxRowSeen(sendId, sandboxId, {
        kind: "list",
        sentAt,
        mountedAt,
      });
  }, [sendId, sandboxId, row, identityMatches, sentAt, mountedAt]);
  const held = setup.useSandboxSetupHeld(row, { isError: failed }, null);
  const guarded = setup.useSetupAfter((setups) => setups.has(hostId ?? ""));
  const stale = held || !guarded;
  const known = identityMatches && !(row && stale && setup.needsSetup(row));
  return {
    ...pendingSandboxRowProjection(send, row, observation, known),
    // A stale Awake can keep a verified connection, but can never admit
    // setup, start another dial, or supply account or delivery evidence.
    waitingRow: identityMatches ? row : null,
    readSequence: sequence,
    refetch,
    readNow,
  };
}

// A create advances the observation boundary before its frame can leave.
// Keep watching its admitted start without using that row to settle it.
function issuingCreateRow(
  send: PendingSandboxSend | null,
  row: SandboxSummary | null,
): SandboxSummary | null {
  return row !== null &&
    setup.needsSetup(row) &&
    send?.dispatch?.status === "sending" &&
    send.request.kind !== "message" &&
    pendingDispatchInFlight(send.id)
    ? row
    : null;
}

/** A row's identity and decoded provenance must both admit its visible projection. */
function pendingSandboxRowProjection(
  send: PendingSandboxSend | null,
  row: SandboxSummary | null,
  observation: PendingSandboxObservation,
  identityMatches: boolean,
): Omit<
  PendingSandboxRowFacts,
  "refetch" | "readNow" | "readSequence" | "waitingRow"
> {
  const host = identityMatches ? pendingRowHost(row) : "unknown";
  const observedHost =
    send === null
      ? decodePendingSandboxObservation(null, host, observation)
      : pendingSandboxSendFacts(send.id, {
          ...UNKNOWN_PENDING_SEND_FACTS,
          host,
          observation,
        }).host;
  const matching = identityMatches && observedHost !== "unknown";
  const verdict = matching ? settleVerdict(row) : null;
  const terminal =
    matching && (row === null || TERMINAL_SANDBOX_STATES.has(row.state));
  return {
    row: matching ? row : null,
    issuingRow: identityMatches ? issuingCreateRow(send, row) : null,
    observation,
    known: matching,
    ready: verdict?.kind === "awake",
    failure: matching ? pendingSandboxFailure(row) : null,
    terminal,
  };
}

/** The stage representation is decoded here; the kernel decides what it permits. */
function stageBlocker(stage: StagedSandbox | null): PendingSendBlocker {
  const failure = stage?.failure;
  if (failure === undefined || failure === null) return "none";
  switch (failure.kind) {
    case "credits":
      return "credits";
    case "settings":
      return failure.code === STOP_INTENT_CODE ||
        failure.code === STOP_FAILED_CODE
        ? "stop"
        : "settings";
    case "no-provider":
    case "traycer-off":
    case "agent-setup-failed":
      return "provider";
    case "failed":
      return failure.code === "wake" ? "wake" : "not-sent";
    default:
      return "not-sent";
  }
}

function stageWakeCancelled(stage: StagedSandbox | null): boolean {
  const failure = stage?.failure;
  return (
    failure?.kind === "failed" &&
    failure.failureCode === SANDBOX_CAPACITY_WAIT_CANCELLED
  );
}

function stageRestedAt(
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
): boolean {
  return (
    stage !== null &&
    stagedSandboxRested(
      stage,
      rowState === "suspended" || rowState === "stopped",
    )
  );
}

const readyStamp = (row: SandboxSummary | null) =>
  row && setup.setupFor(row.hostId)?.stamp;

/** The same row object can be admitted again under a different guard. */
function useAdmission(row: SandboxSummary | null) {
  const guard = setup.useSetupAfter((setups) => row && setups.get(row.hostId));
  return { stamp: guard?.stamp, proof: guard?.proof ?? null };
}

/** Confirming settings episode per send id on this page only; cleared when the claim ends. */
const confirmedClaimEpisodes = new Map<string, string>();

/** Claims of which something left this window, so their arrival is not known; cleared with the claim. */
const mayHaveIssued = new Set<string>();

usePendingSandboxSendStore.subscribe((next, prev) => {
  for (const id of confirmedClaimEpisodes.keys()) {
    const current = Object.hasOwn(next.sends, id) ? next.sends[id] : undefined;
    const hadDispatch = Boolean(prev.sends[id]?.dispatch);
    if (current === undefined || (hadDispatch && !current.dispatch)) {
      confirmedClaimEpisodes.delete(id);
      mayHaveIssued.delete(id);
    }
  }
});

/** A claim made on this page needs no second read while its confirming episode still holds. */
function claimedStartCurrent(
  sendId: string,
  episode: string,
  dispatch: PendingSandboxSendDispatch,
  row: SandboxSummary | null,
): boolean {
  const start = dispatch.confirmedStart;
  if (!start || !row || row.id !== dispatch.delivery.sandboxId) return false;
  if (
    start.page !== performance.timeOrigin ||
    row.lastTransitionAt !== start.lastTransitionAt
  )
    return false;
  const stamp = readyStamp(row);
  if (
    !stamp ||
    stamp !== start.stamp ||
    row.guestConfigured === false ||
    !setup.admitted(row)
  )
    return false;
  const confirmedEpisode = confirmedClaimEpisodes.get(sendId);
  return confirmedEpisode !== undefined && confirmedEpisode === episode;
}

const settingsAnswered = (settings: {
  ready: boolean;
  data: unknown;
  legacyReady: boolean;
}) => settings.ready && (!!settings.data || settings.legacyReady);

/** A claimed send's settings: live answer wins; only an unanswered read falls back to this page's claim. */
const claimSettingsReady = (
  sendId: string,
  settings: Parameters<typeof settingsAnswered>[0] & {
    readonly episode: string;
  },
  dispatch: PendingSandboxSendDispatch,
  row: SandboxSummary | null,
) =>
  settingsAnswered(settings) ||
  (settings.data === undefined &&
    claimedStartCurrent(sendId, settings.episode, dispatch, row));

/**
 * Live issue-boundary settings check: live answer wins; only an unanswered
 * read falls back to this page's claim. Names what refuses, `null` when ready.
 */
function liveClaimSettingsStop(
  sendId: string,
  settings: {
    readonly statusNow: () => SandboxSettingsStatusNow;
    readonly episodeNow: () => string;
  },
  dispatch: PendingSandboxSendDispatch,
  row: SandboxSummary | null,
): string | null {
  if (row?.guestConfigured === false) return "guest-not-configured";
  const status = settings.statusNow();
  if (status === "ready") return null;
  if (status === "unready") return "settings-unready";
  return claimedStartCurrent(sendId, settings.episodeNow(), dispatch, row)
    ? null
    : "settings-unanswered";
}

function admittedSettingsProof(
  row: SandboxSummary,
  stamp: number | null | undefined,
): WeakSet<object> | null {
  const live = setup.setupFor(row.hostId);
  return live?.stamp === stamp && setup.admitted(row)
    ? (live?.proof ?? null)
    : null;
}

function useOpeningScope(
  row: PendingSandboxRowFacts,
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  admission: {
    readonly stamp: number | undefined;
    readonly proof: WeakSet<object> | null;
    readonly episode: string;
    readonly episodeNow: () => string;
  },
): PendingOpeningScope | null {
  const binding = useHostBinding();
  const target = row.row;
  const { stamp, proof, episode, episodeNow } = admission;
  const signIn = useSignInLifetimeWhile(
    !!stamp &&
      !!proof &&
      send?.request.kind === "chat" &&
      send.accountFollowsDefault === true,
  );
  if (
    !binding ||
    !signIn ||
    !send?.userId ||
    !target?.environmentId ||
    !row.ready ||
    target.id !== stage?.createdSandboxId ||
    target.hostId !== stage.createdHostId ||
    !setup.admitted(target)
  )
    return null;
  return {
    environmentId: target.environmentId,
    identity: JSON.stringify([
      send.userId,
      signIn,
      target.id,
      target.environmentId,
      stamp,
      episode,
    ]),
    current: () =>
      signInLifetimeKey(binding.auth) === signIn &&
      useAuthStore.getState().profile?.userId === send.userId &&
      admittedSettingsProof(target, stamp) === proof &&
      episodeNow() === episode,
  };
}

function awaitingDestination(send: PendingSandboxSend | null): boolean {
  return (
    send !== null &&
    send.delivery === null &&
    !send.dispatch &&
    !send.stopRequested &&
    !send.ended &&
    !send.returnRequested
  );
}

function destinationObservation(
  hostId: string | null,
  facts: PendingSandboxRowFacts,
) {
  if (facts.waitingRow && !canWatchDestination(facts.waitingRow))
    return "blocked";
  const target = facts.row;
  if (!target) return "unknown";
  if (target.hostId !== hostId || !canWatchDestination(target))
    return "blocked";
  return target.phase === "attaching" ? "arriving" : "eligible";
}

function useWaitingDestination(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  sandboxId: string | null,
  facts: PendingSandboxRowFacts,
): void {
  const waiting =
    awaitingDestination(send) &&
    stage?.failure === null &&
    sandboxId !== null &&
    sandboxId === stage.createdSandboxId;
  const hostId =
    waiting && stage.phase === "creating" ? stage.createdHostId : null;
  const userId = send?.userId ?? null;
  const observation = destinationObservation(hostId, facts);
  useSendInterest({ hostId, userId, sendId: send?.id ?? null, observation });
}

function canWatchDestination(target: SandboxSummary): boolean {
  return (
    !target.capacityWait &&
    !target.rateLimit &&
    !target.frozen &&
    (target.state === "creating" ||
      target.state === "starting" ||
      target.state === "resuming" ||
      target.state === "awake")
  );
}

function useWatchedSandboxRow(
  sandboxId: string | null,
  surfaceKey: string,
  send: PendingSandboxSend | null,
): {
  readonly failed: boolean;
  readonly ready: boolean;
  readonly refetch: () => Promise<unknown>;
  readonly environment: PendingSendFacts;
  readonly confirmedStart: () => ConfirmedClaim | null;
  readonly opening: PendingOpeningScope | null;
  readonly rowState: HostSandboxState | null;
} {
  const stage = useStagedSandbox(surfaceKey) ?? send?.stopStage ?? null;
  const row = usePendingSandboxRowFacts(
    sandboxId,
    send?.userId ?? null,
    stage?.createdHostId ?? null,
    send === null ? null : send.id,
  );
  useWaitingDestination(send, stage, sandboxId, row);
  const settings = useSandboxSettingsStatus(row.row, true);
  const rowState = row.row?.state ?? null;
  const { stamp, proof } = useAdmission(row.row);
  const { episode, episodeNow, failureNow } = settings;

  const renderedFailure = settings.isError ? null : settings.failure;
  useEffect(() => {
    if (!row.ready || !renderedFailure) return;
    const steps = failureNow();
    if (!steps) return;
    if (!stage || !row.row || readStagedSandbox(surfaceKey) !== stage) return;
    if (row.row.guestConfigured !== false && episodeNow() !== episode) return;
    // A setup changed since this render is a new admission: its own render records its failure.
    const proof = admittedSettingsProof(row.row, stamp);
    if (!proof) return;
    if (stage.failure) {
      if (stageBlocker(stage) !== "settings") return;
      if (
        stage.failure.kind === "settings" &&
        proof.has(stage.failure) &&
        JSON.stringify(stage.failure.steps) === JSON.stringify(steps)
      )
        return;
    } else if (stage.phase !== "handoff") return;
    const failure: StagedSandboxFailure = {
      kind: "settings",
      code: "SBX-0520",
      steps,
    };
    proof.add(failure);
    useStagedSandboxStore.getState().report(surfaceKey, { failure });
  }, [
    row.ready,
    renderedFailure,
    failureNow,
    episode,
    episodeNow,
    row.row,
    stage,
    stamp,
    surfaceKey,
  ]);
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    settingsReady: settingsAnswered(settings),
    clientReady: true,
    stageStatus: stage?.phase ?? "missing",
    stageCurrent: stage?.phase === "handoff",
    wakeInFlight: stagedRunActive(surfaceKey),
    stageRested: stageRestedAt(stage, rowState),
    wakeCancelled: stageWakeCancelled(stage),
  });
  const decision =
    send === null
      ? null
      : transitionPendingSend(
          pendingSendState(send, stageBlocker(stage)),
          sandboxObservation(stageBlocker(stage), environment),
          pendingSendFactsFor(send, environment),
        );
  useEffect(() => {
    if (send === null || decision === null) return;
    projectSandboxBlocker(surfaceKey, decision.state.blocker, row.failure);
    if (
      environment.stageRested &&
      !decision.effects.includes("return-message") &&
      pendingSendFactsFor(send, environment).host === "resting"
    )
      projectSandboxRest(surfaceKey, stage);
    if (decision.effects.includes("open-terminal"))
      clearPendingSandboxFailure(surfaceKey);
    if (decision.effects.includes("end-host")) {
      // A marked send's claim, if any, ends in main with its return.
      if (Object.hasOwn(send, "landingSource"))
        returnWatchedSend(send, stage, rowState, environment);
      else if (
        usePendingSandboxSendStore
          .getState()
          .endDispatch(send.id, null, "terminal-row", environment)
      ) {
        returnWatchedSend(send, stage, rowState, null);
      }
    }
    if (decision.effects.includes("rehydrate"))
      rehydratePendingSandboxSend(send.id);
    if (
      decision.effects.includes("return-message") ||
      decision.effects.includes("remove")
    ) {
      returnWatchedSend(send, stage, rowState, null);
    }
  }, [decision, environment, row.failure, rowState, send, stage, surfaceKey]);
  return {
    failed: row.failure !== null,
    ready: row.ready,
    refetch: row.refetch,
    environment,
    opening: useOpeningScope(row, send, stage, {
      stamp,
      proof,
      episode,
      episodeNow,
    }),
    confirmedStart: () =>
      environment.host === "awake" &&
      !environment.frozen &&
      environment.settingsReady &&
      !!stamp &&
      !!row.row &&
      setup.admitted(row.row) &&
      readyStamp(row.row) === stamp &&
      settings.readyNow()
        ? {
            start: {
              lastTransitionAt: row.row.lastTransitionAt,
              stamp,
              page: performance.timeOrigin,
            },
            episode: settings.episode,
            readSequence: row.readSequence,
          }
        : null,
    rowState,
  };
}

function clearPendingSandboxFailure(surfaceKey: string): void {
  const current = readStagedSandbox(surfaceKey);
  if (current === null || current.failure === null) return;
  useStagedSandboxStore.getState().report(surfaceKey, { failure: null });
}

/**
 * A new agent's message withdrawn because its sandbox rests goes back to its
 * task's composer, still on that sandbox; one whose sandbox ended goes back
 * without it. Either way the task says the sandbox's state where its setup
 * line was. Nothing opens: neither is anybody's gesture.
 */
function returnWatchedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
  ended: PendingSendFacts | null,
): void {
  if (send.stopRequested === true) {
    returnStoppedPendingSend(send.id, rowState);
    return;
  }
  if (Object.hasOwn(send, "landingSource")) {
    returnMarkedWatchedSend(send, stage, rowState, ended);
    return;
  }
  // Ended with its sandbox still up: its task is gone, so the saved draft
  // keeps the sandbox.
  if (
    send.ended === true &&
    (rowState === "awake" || restingVerb(rowState) !== null)
  ) {
    returnPendingSandboxSendOnItsSandbox(send.id);
    return;
  }
  if (send.request.kind !== "chat" || stage === null) {
    returnPendingSandboxSend(send.id);
    return;
  }
  const resting = restingVerb(rowState) !== null;
  const returned = resting
    ? returnPendingSandboxSendToSandbox(
        send.id,
        returnedSandboxPick(send, stage, rowState),
      )
    : returnPendingSandboxSend(send.id);
  afterSandboxReturn(send.id, returned, (completed) =>
    recordSandboxStateSend(
      send,
      stage,
      completed,
      resting ? "rested" : "ended",
    ),
  );
}

/**
 * A marked send's automatic return, where legacy's `returnWatchedSend` gives
 * the message back: at rest, on a lost stage, or once its sandbox ended. It
 * goes to its Start-page draft through main's return; a resting sandbox is
 * kept as legacy's pick keeps it, and an ended one is asked for afresh. The
 * receipt follows legacy's.
 */
function returnMarkedWatchedSend(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
  ended: PendingSendFacts | null,
): void {
  const resting = ended === null && restingVerb(rowState) !== null;
  let destination: ReturnedSandbox | undefined;
  if (resting && stage !== null) {
    const pick = returnedSandboxPick(send, stage, rowState);
    destination = returnedDestination(pick);
  }
  const accountId = send.userId;
  void returnMarkedPendingSandboxSend(
    send.id,
    destination === undefined ? { ended } : { ended, destination },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (returned) => {
      if (
        returned &&
        stage !== null &&
        !Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
      )
        recordSandboxStateSend(
          send,
          stage,
          {
            kind: "landing-draft",
            draftId: pendingSandboxRecoveryDraftId(send.id),
          },
          resting ? "rested" : "ended",
        );
    },
    () => undefined,
  );
}

/**
 * The sandbox a send's message stays on in its task's composer, as that
 * composer's own pick of it would be: an awake one is its host, a resting
 * one is staged to wake, and one not created yet is its own stage again,
 * with the create's key whenever Cancel would keep it, so an accepted
 * create still unanswered is named again rather than billed twice. A
 * created sandbox only wakes, so it needs no key.
 */
function returnedSandboxPick(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  state: HostSandboxState | null,
): ReturnedSandboxPick {
  const { createdSandboxId, createdHostId, target } = stage;
  if (createdSandboxId === null || createdHostId === null)
    return { kind: "stage", ...stagedSandboxDestination(stage) };
  const created: Extract<StagedSandboxTarget, { kind: "existing" }> = {
    kind: "existing",
    hostId: createdHostId,
    sandboxId: createdSandboxId,
    name:
      target.name.length > 0
        ? target.name
        : stagedSandboxFallbackName(send.text),
    configuration: target.configuration,
    // Still on its way up, or awake: waking it joins that, or finds it up.
    verb: restingVerb(state) ?? "resume",
  };
  if (state === "awake") return { kind: "host", target: created };
  return { kind: "stage", target: created, clientRequestId: null };
}

/** Persist the kernel's live blocker in the setup line's existing representation. */
function projectSandboxBlocker(
  surfaceKey: string,
  blocker: PendingSendBlocker,
  failure: StagedSandboxFailure | null,
): void {
  if (blocker !== "credits" && blocker !== "settings") return;
  if (failure === null || failure.kind !== blocker) return;
  const current = readStagedSandbox(surfaceKey);
  if (
    current === null ||
    JSON.stringify(current.failure) === JSON.stringify(failure)
  )
    return;
  useStagedSandboxStore.getState().report(surfaceKey, { failure });
}

/**
 * A send this window can't give back keeps the person's way to wake its
 * sandbox: a stopped stage, which Retry runs again. A refusal already on the
 * stage has its own remedy; "ready, but nothing was sent" no longer holds.
 */
function projectSandboxRest(
  surfaceKey: string,
  stage: StagedSandbox | null,
): void {
  if (stage === null) return;
  if (stage.failure !== null && stage.failure.kind !== "not-sent") return;
  useStagedSandboxStore
    .getState()
    .report(surfaceKey, { phase: "creating", failure: { kind: "rested" } });
}

/**
 * Whether the requested agent cannot take the message yet: still waiting,
 * or unable to run there, in which case that is said on the line.
 */
function agentNotReady(
  surfaceKey: string,
  failure: StagedSandbox["failure"],
  readiness: RequestedAgentReadiness,
): void {
  let next: StagedSandbox["failure"];
  switch (readiness.kind) {
    case "traycer-off":
      next = { kind: "traycer-off" };
      break;
    case "unusable":
      next = { kind: "no-provider" };
      break;
    case "setup-failed":
      next = { kind: "agent-setup-failed", detail: readiness.detail };
      break;
    case "ready":
    case "waiting":
      if (!isAgentReadinessFailure(failure)) return;
      next = null;
  }
  if (JSON.stringify(next) === JSON.stringify(failure)) return;
  useStagedSandboxStore.getState().report(surfaceKey, { failure: next });
}

/** The requested agent can become ready without withdrawing the send. */
function isAgentReadinessFailure(failure: StagedSandbox["failure"]): boolean {
  return (
    failure?.kind === "no-provider" ||
    failure?.kind === "traycer-off" ||
    failure?.kind === "agent-setup-failed"
  );
}

/** Says why the files stop the message, and throws, so it is kept unsent. */
function heldContentToDeliver(
  content: JsonContent,
  outcome: MessageFilesOutcome,
): SendableContent {
  const files = suppliedOrTold(outcome, "message");
  const sendable = files === null ? null : sendableContent(content, files);
  if (sendable === null)
    throw new Error("A held message's files were not supplied.");
  return sendable;
}

/**
 * The message's images go to the sandbox first, by hash where it takes
 * them and inline where it does not, as any first message's do. Its files
 * follow, and then the message is delivered, unless the send moved on
 * meanwhile.
 */
function prepareAndDeliverSend(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly mountToken: symbol;
  readonly opening: PendingOpeningScope | null;
  readonly settingsCurrent: SettingsCurrent;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly prepareFixFile: PrepareSetupFixFile;
  readonly supplyFiles: SupplyHeldFiles;
  readonly settings: PendingSandboxSend["settings"];
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, hostId, settings } = input;
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const running = usePreparingDeliveries.getState();
  if (running.has(send.id) || !isCurrentHandoff(surfaceKey, input.stage))
    return;
  if (stagedSandboxOwnerChanged(input.stage)) {
    returnForNewOwner(send.id);
    return;
  }
  // A message to a chat its tile reads as on an older computer is not
  // delivered: that tile takes none. Its line keeps the text, with Retry and
  // give back, and the person is told what the tile says.
  if (
    send.request.kind === "message" &&
    olderComputerSend(send.epicId, send.request.chatId, hostId)
  ) {
    const stage = readStagedSandbox(surfaceKey);
    const decision = transitionPendingSend(
      pendingSendState(send, stageBlocker(stage)),
      "prepare-failed",
      pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS),
    );
    if (decision.effects.includes("report-not-sent")) notSent(surfaceKey);
    toast(
      olderComputerNotice(
        stage?.target.name ?? null,
        pendingSendChatKind(send),
      ),
    );
    return;
  }
  usePreparingDeliveries.setState(
    new Map(running).set(send.id, {
      mountToken: input.mountToken,
      stage: input.stage,
      openingId: input.opening?.identity,
    }),
    true,
  );
  const stillPreparing = () =>
    !stagedSandboxOwnerChanged(input.stage) &&
    input.opening?.current() !== false &&
    isCurrentHandoff(surfaceKey, input.stage) &&
    preparingSendCurrent(send) &&
    sendsAsQueueOwner(input.client, send.userId);
  const browserAnnotations =
    send.request.kind === "chat" ? (send.request.browserAnnotations ?? []) : [];
  markSandboxDelivery(send.id, "prepare");
  const images = queueOwnerBlobClient(input.client, send.userId, input.stage);
  void preparePendingChatContent(hostId, images, send.content, {
    browserAnnotations,
    ownerUserId: send.userId,
  })
    .then(async (prepared) => {
      if (!stillPreparing()) return;
      if (prepared?.kind !== "ready") {
        reportPendingCapturePreparationFailure(prepared?.kind ?? "missing");
        const decision = transitionPendingSend(
          pendingSendState(send, stageBlocker(readStagedSandbox(surfaceKey))),
          "prepare-failed",
          pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS),
        );
        if (decision.effects.includes("report-not-sent")) notSent(surfaceKey);
        return;
      }
      markSandboxDelivery(send.id, "content");
      if (send.sandboxSetupFixFile !== undefined) {
        await input.prepareFixFile(
          send.sandboxSetupFixFile,
          prepared.content,
          { hostId, client: input.client },
          stillPreparing,
        );
        if (!stillPreparing()) return;
      }
      const outcome = await input.supplyFiles(prepared.content, {
        hostId,
        client: input.client,
        epicId: send.epicId,
        chatId: send.request.kind === "message" ? send.request.chatId : null,
        hostOwner: stagedSandboxOwner(input.stage, send.userId),
      });
      if (!stillPreparing()) return;
      const content = heldContentToDeliver(prepared.content, outcome);
      const latest = readStagedSandbox(surfaceKey);
      const decision = transitionPendingSend(
        pendingSendState(send, "none"),
        "prepared",
        pendingSendFactsFor(send, {
          ...UNKNOWN_PENDING_SEND_FACTS,
          modelReady: true,
          stageCurrent:
            latest?.phase === "handoff" &&
            latest.createdHostId === hostId &&
            latest.failure === null,
        }),
      );
      if (!decision.effects.includes("persist-claim") || latest === null)
        return;
      return deliverPendingSend({
        settingsCurrent: input.settingsCurrent,
        send,
        stage: latest,
        hostId,
        settings,
        content,
        attachmentsByHash: prepared.attachmentsByHash,
        opencodeLine: input.opencodeLine,
      });
    })
    .catch(() => {
      if (!stillPreparing()) return;
      const decision = transitionPendingSend(
        pendingSendState(send, stageBlocker(readStagedSandbox(surfaceKey))),
        "prepare-failed",
        pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS),
      );
      if (decision.effects.includes("report-not-sent")) notSent(surfaceKey);
    })
    .finally(() => {
      const next = new Map(usePreparingDeliveries.getState());
      next.delete(send.id);
      usePreparingDeliveries.setState(next, true);
      returnForNewOwner(send.id);
    });
}

/**
 * Whether the claim is this window's own first one and nothing of it left:
 * only then is a stop for a new owner known to be unsent. Any other claim
 * stays uncertain, as today.
 */
function claimNeverIssued(send: PendingSandboxSend): boolean {
  return (
    confirmedClaimEpisodes.has(send.id) &&
    send.retryHandledId === undefined &&
    !mayHaveIssued.has(send.id)
  );
}

function sendOwnerChanged(id: string): boolean {
  return stagedSandboxOwnerChanged(
    readStagedSandbox(pendingSendSurfaceKey(id)),
  );
}

/**
 * {@link createSandboxChat} for the sandbox's owner at the press. Its claim
 * counts as issued once the create is handed over, not while it is queued.
 */
async function createForOwner(
  send: PendingSandboxSend,
  input: CreateChatMutationInput,
  createChat: CreateChatAsync,
  issueCurrent: NonNullable<PendingChatMutationInput["issueCurrent"]>,
): Promise<CreateChatResponseV17> {
  const create = { left: false };
  try {
    return await createSandboxChat(send, input, createChat, {
      issueCurrent: (executing) =>
        issueCurrent(executing) &&
        (send.request.kind === "fork" || !sendOwnerChanged(send.id)),
      onLeft: (left) => {
        create.left = left;
      },
    });
  } finally {
    if (create.left) mayHaveIssued.add(send.id);
  }
}

/** Whether a send its sandbox's new owner stopped is known to be unsent. */
function heldBackUnsent(send: PendingSandboxSend): boolean {
  return (
    sendOwnerChanged(send.id) &&
    heldBackAnswer({
      hasWords: send.request.kind !== "fork",
      mayHaveArrived: !claimNeverIssued(send),
    }) === "return"
  );
}

/**
 * Gives a message back that waited while its sandbox changed owner: to its
 * chat's box, or its task's, still on that sandbox. A claimed one is not
 * touched, and a terminal or a fork carries no message.
 */
function returnForNewOwner(id: string): void {
  const send = readPendingSandboxSend(id);
  const stage = readStagedSandbox(pendingSendSurfaceKey(id));
  if (
    send === null ||
    stage === null ||
    send.dispatch ||
    send.delivery ||
    !stagedSandboxOwnerChanged(stage)
  )
    return;
  if (Object.hasOwn(send, "landingSource")) {
    void returnMarkedSendToDrafts(send, stageUnderNewOwner(stage), null).then(
      (returned) => {
        if (returned) tellHostOwnerChanged();
      },
    );
    return;
  }
  if (send.request.kind === "message") {
    void returnPendingSandboxMessage(id, false, false).then(
      (returned) => {
        if (returned.kind !== "none") tellHostOwnerChanged();
      },
      () => undefined,
    );
    return;
  }
  if (send.request.kind !== "chat") return;
  const named = stageUnderNewOwner(stage);
  const returned =
    named === null
      ? returnPendingSandboxSend(id)
      : returnPendingSandboxSendToSandbox(
          id,
          returnedSandboxPick(send, named, "awake"),
        );
  if (returned.kind !== "none") tellHostOwnerChanged();
}

/**
 * Whether the chat `chatId` on `hostId` is on an older computer, as its tile
 * reads it. With its task not open, no row says the chat's kind, and an older
 * Traycer states none: the host's version alone decides.
 */
/**
 * The kind of the chat a held message is for, as its tile names it; `chat`
 * for a send that makes a new chat, which has no kind yet.
 */
function pendingSendChatKind(send: PendingSandboxSend): ChatTitleKind {
  return send.request.kind === "message"
    ? chatTitleKindForTask(send.epicId, send.request.chatId)
    : "chat";
}

function olderComputerSend(
  epicId: string,
  chatId: string,
  hostId: string,
): boolean {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return hostRunsOlderTraycer(hostId);
  return readChatPowers(handle, chatId, hostId) === "older";
}

const CAPTURE_HOST_UPDATE_LINE =
  "Update the host to start a bot with this capture.";

const CAPTURE_PREPARATION_FAILURES = {
  unsupported: {
    line: CAPTURE_HOST_UPDATE_LINE,
    detail: {},
    title: "Host update required for capture",
  },
  "timed-out": {
    line: "The capture's image didn't load in time.",
    detail: { description: "The capture is kept. Retry to send it." },
    title: "Capture image read timed out",
  },
  missing: {
    line: "Couldn't attach an image.",
    detail: { description: "Re-add the image and try sending again." },
    title: "Could not attach image",
  },
} as const;

function reportPendingCapturePreparationFailure(
  failure: keyof typeof CAPTURE_PREPARATION_FAILURES,
): void {
  const { line, detail, title } = CAPTURE_PREPARATION_FAILURES[failure];
  reportableErrorToast(line, detail, {
    title,
    message: null,
    code: null,
    source: "Sandbox send",
  });
}

async function preparePendingChatContent(
  hostId: string,
  client: DraftBlobClient,
  content: JsonContent,
  input: {
    readonly browserAnnotations: readonly BrowserAnnotationRecord[];
    readonly ownerUserId: string | null;
  },
) {
  const { browserAnnotations, ownerUserId } = input;
  if (browserAnnotations.length > 0 && !hostCreatesChatWithAnnotations(hostId))
    return { kind: "unsupported" as const };
  const crops = await resolveAnnotationImageAtoms(browserAnnotations);
  if (crops === "timed-out") return { kind: "timed-out" as const };
  if (crops === null) return null;
  const prepared = await contentForHost(
    hostId,
    client,
    appendImageAttachmentAtoms(content, crops),
    ownerUserId,
  );
  return prepared === null ? null : { kind: "ready" as const, ...prepared };
}

/** Preparation may outlive its composer or account; only its own send can continue. */
function preparingSendCurrent(send: PendingSandboxSend): boolean {
  const stage = readStagedSandbox(pendingSendSurfaceKey(send.id));
  return transitionPendingSend(
    pendingSendState(send, "none"),
    "prepared",
    pendingSendFactsFor(send, {
      ...UNKNOWN_PENDING_SEND_FACTS,
      modelReady: true,
      stageCurrent: stage?.phase === "handoff" && stage.failure === null,
    }),
  ).effects.includes("persist-claim");
}

function sameHandoffTarget(left: StagedSandbox, right: StagedSandbox): boolean {
  return (
    left.clientRequestId === right.clientRequestId &&
    left.createdSandboxId === right.createdSandboxId &&
    left.createdHostId === right.createdHostId
  );
}

/** The sandbox is up and the message did not reach it: Retry or another host. */
function notSent(surfaceKey: string): void {
  const current = readStagedSandbox(surfaceKey);
  if (
    current === null ||
    (current.failure !== null && !isAgentReadinessFailure(current.failure))
  ) {
    return;
  }
  useStagedSandboxStore
    .getState()
    .report(surfaceKey, { failure: { kind: "not-sent" } });
}

/**
 * The message as the sandbox can read it: each image the sandbox takes by
 * hash is uploaded to it, and every other one is inlined from this device.
 * `null` when an image's bytes are nowhere here.
 */
async function contentForHost(
  hostId: string,
  client: DraftBlobClient,
  content: JsonContent,
  ownerUserId: string | null,
): Promise<{
  readonly content: JsonContent;
  readonly attachmentsByHash: boolean;
} | null> {
  const plan = planAttachmentsByHash(content);
  if (plan.eligible.length === 0 && plan.ineligible.length === 0) {
    return { content, attachmentsByHash: false };
  }
  const confirmed =
    !plan.hasInlineHashedNode &&
    plan.eligible.length > 0 &&
    createAttachmentsByHashSupported(hostId, "epic.createChat")
      ? await confirmAttachmentsByHash({
          hostId,
          client,
          plan,
          ownerUserId,
          onProgress: null,
        })
      : {
          byHash: new Set<string>(),
          inline: [...plan.eligible, ...plan.ineligible],
        };
  if (confirmed.inline.length === 0) {
    return { content, attachmentsByHash: true };
  }
  const bytesByHash = await resolveBase64ByHash(
    confirmed.inline,
    draftImageByteTargetForHost(hostId),
  );
  if (confirmed.inline.some((hash) => !bytesByHash.has(hash))) return null;
  return {
    content: inlineHashOnlyImageBytes(content, bytesByHash),
    attachmentsByHash: confirmed.byHash.size > 0,
  };
}

type CreateChatAsync = (
  input: PendingChatMutationInput,
) => Promise<CreateChatResponseV17>;

/** Records the exact chat payload durably before any host request can begin. */
function deliverPendingSend(input: {
  readonly settingsCurrent: SettingsCurrent;
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly hostId: string;
  readonly settings: PendingSandboxSend["settings"];
  readonly content: SendableContent;
  readonly attachmentsByHash: boolean;
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, hostId, settings } = input;
  if (send.request.kind !== "chat" && send.request.kind !== "message") return;
  // Both the local claim and the desktop proof write synchronously from here.
  const confirmed = input.settingsCurrent(input.stage);
  if (confirmed === null) return;
  claimPendingDispatch(send, input.stage, confirmed, {
    epicId: send.epicId,
    hostId,
    parentId: send.request.kind === "chat" ? send.request.parentId : null,
    title: "",
    chatId:
      send.request.kind === "message"
        ? send.request.chatId
        : pendingSandboxSendChatId(send.id),
    settings,
    ...(input.opencodeLine === null
      ? {}
      : { opencodeLine: input.opencodeLine }),
    workspaceMode: "folderless",
    worktreeIntent:
      send.request.kind === "message"
        ? (send.request.worktreeIntent ?? null)
        : null,
    initialMessage:
      send.userId === null
        ? null
        : {
            messageId: pendingSandboxSendMessageId(send.id),
            clientActionId: pendingSandboxSendActionId(send.id),
            content: input.content,
            sender: { type: "user", userId: send.userId },
            settings,
            accountContext: readMessageAccount(send.settings, hostId),
            sentFromHostId: readLocalHostIdSnapshot(),
            ...(send.request.kind === "chat" &&
            send.request.browserAnnotations !== undefined
              ? { browserAnnotations: [...send.request.browserAnnotations] }
              : {}),
            ...(input.attachmentsByHash
              ? { attachmentsByHash: true as const }
              : {}),
          },
  });
}

/** Fork boundary and destination are fixed in the same durable dispatch claim. */
function deliverPendingFork(input: {
  readonly settingsCurrent: SettingsCurrent;
  readonly send: PendingSandboxSend;
  readonly request: Extract<PendingSandboxSendRequest, { kind: "fork" }>;
  readonly stage: StagedSandbox;
  readonly hostId: string;
  readonly settings: PendingSandboxSend["settings"];
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, request, stage, hostId, settings } = input;
  const support = chatForkTargetSupport(
    readNegotiatedMethodVersion(hostId, "epic.createChat"),
  );
  if (support.kind === "refused") {
    const decision = transitionPendingSend(
      pendingSendState(send, stageBlocker(stage)),
      "prepare-failed",
      pendingSandboxSendFacts(send.id, UNKNOWN_PENDING_SEND_FACTS),
    );
    if (!decision.effects.includes("report-not-sent")) return;
    notSent(pendingSendSurfaceKey(send.id));
    reportableErrorToast(
      "Couldn't fork the agent.",
      { description: support.detail },
      {
        title: "Could not fork agent",
        message: null,
        code: null,
        source: "Sandbox fork",
      },
    );
    return;
  }
  const confirmed = input.settingsCurrent(stage);
  if (confirmed === null) return;
  claimPendingDispatch(send, stage, confirmed, {
    epicId: send.epicId,
    hostId,
    parentId: request.parentId,
    title: request.title,
    chatId: pendingSandboxSendChatId(send.id),
    settings,
    ...(input.opencodeLine === null
      ? {}
      : { opencodeLine: input.opencodeLine }),
    workspaceMode: "folderless",
    worktreeIntent: null,
    initialMessage: null,
    forkSource: request.forkSource,
  });
}

function claimPendingDispatch(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  confirmed: ConfirmedClaim,
  input: PendingSandboxSendDispatch["input"],
): void {
  const now = Date.now();
  const delivery: PendingSandboxSendDispatch["delivery"] = {
    chatId: input.chatId,
    hostId: input.hostId,
    sandboxId: stage.createdSandboxId ?? "",
    readySeconds: Math.max(
      0,
      Math.round((now - (stage.startedAt ?? now)) / 1000),
    ),
  };
  const claim: PendingSandboxSendDispatch = {
    input,
    status: "sending",
    delivery,
    confirmedStart: confirmed.start,
  };
  if (Object.hasOwn(send, "landingSource")) {
    claimMarkedPendingSend(send, stage, claim, confirmed.episode);
    return;
  }
  confirmedClaimEpisodes.set(send.id, confirmed.episode);
  const claimed = usePendingSandboxSendStore
    .getState()
    .beginDispatch(send.id, claim);
  if (claimed) {
    markSandboxDelivery(send.id, "claimed");
  } else {
    confirmedClaimEpisodes.delete(send.id);
    const decision = transitionPendingSend(
      pendingSendState(send, stageBlocker(stage)),
      "claim-write-failed",
      pendingSandboxSendFacts(send.id, UNKNOWN_PENDING_SEND_FACTS),
    );
    void usePendingSandboxSendStore.persist.rehydrate();
    if (decision.effects.includes("report-not-sent"))
      notSent(pendingSendSurfaceKey(send.id));
  }
}

/**
 * A marked send's claim: main writes it under a fresh proof, in the owner's
 * reservation. A claim main refused is reported not sent, as legacy reports
 * a claim it could not save; one main may have written is reloaded; one that
 * was never asked (no proof yet) reports nothing.
 */
function claimMarkedPendingSend(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  claim: PendingSandboxSendDispatch,
  episode: string,
): void {
  const latest = readPendingSandboxSend(send.id);
  const reservation = capturePendingSandboxSendReservation(send.id);
  if (latest === null || reservation === null) return;
  confirmedClaimEpisodes.set(send.id, episode);
  void claimMarkedPendingDispatch(latest, claim, reservation).then(
    (claimed) => {
      if (claimed === "held" || claimed === "unproved")
        confirmedClaimEpisodes.delete(send.id);
      if (claimed !== "held") return;
      const decision = transitionPendingSend(
        pendingSendState(latest, stageBlocker(stage)),
        "claim-write-failed",
        pendingSendFactsFor(latest, UNKNOWN_PENDING_SEND_FACTS),
      );
      if (decision.effects.includes("report-not-sent"))
        notSent(pendingSendSurfaceKey(send.id));
    },
    () => {
      confirmedClaimEpisodes.delete(send.id);
    },
  );
}

function PendingDispatchDriver(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
}): ReactNode {
  const { send, dispatch } = props;
  const client = useHostClientForHostId(dispatch.input.hostId);
  const policy = usePendingDispatchLifecycle(send, dispatch, client);
  if (Object.hasOwn(send, "landingSource"))
    return send.request.kind === "chat" ? (
      <MarkedPendingDispatchDriver
        send={send}
        dispatch={dispatch}
        client={client}
        environment={policy.environment}
        settingsStopNow={policy.settingsStopNow}
        refetchRows={policy.refetch}
        readRowsNow={policy.readNow}
      />
    ) : null;
  return send.request.kind === "message" ? (
    <PendingMessageDispatchDriver
      send={send}
      dispatch={dispatch}
      client={client}
      policy={policy}
    />
  ) : (
    <PendingCreateDispatchDriver
      send={send}
      dispatch={dispatch}
      client={client}
      policy={policy}
    />
  );
}

function PendingCreateDispatchDriver(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly policy: PendingDispatchPolicy;
}): ReactNode {
  const { send, dispatch, client, policy } = props;
  const { settingsReadyNow } = policy;
  const createChat = useEpicCreateChatForPendingSandbox(client, send.userId);
  const createChatAsync = createChat.mutateAsync;
  const navigateNestedFocus = useEpicNestedFocusNavigation();
  useEffect(() => {
    if (!policy.dispatchAllowed) return;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready
      .then((granted) => {
        if (!disposed && granted && settingsReadyNow()) {
          return runPendingDispatch(send, dispatch, {
            environment: policy.environment,
            create: (current) =>
              createForOwner(
                send,
                dispatch.input,
                createChatAsync,
                (executing) =>
                  executing === client &&
                  sendsAsQueueOwner(executing, send.userId) &&
                  current() &&
                  settingsReadyNow(),
              ),
            register: () => registerDispatchHandoff(send, dispatch),
            refuse: () => refusePendingDispatch(send, dispatch),
            finish: (response) =>
              finishDispatchUi(send, dispatch, response, navigateNestedFocus),
            refusal: pendingDispatchRefusal,
            fail: (error, boundary) => {
              if (heldBackUnsent(send)) refusePendingDispatch(send, dispatch);
              else
                handlePendingDispatchFailure(send, dispatch, error, boundary);
            },
          }).then(() => returnForNewOwner(send.id));
        }
      })
      .catch(() => {
        appLogger.errorWithFields("[pending-send] dispatch did not finish", {
          pendingId: send.id,
        });
      });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [
    client,
    createChatAsync,
    dispatch,
    navigateNestedFocus,
    policy.dispatchAllowed,
    policy.environment,
    send,
    settingsReadyNow,
  ]);
  return null;
}

function wakeFailureCode(outcome: SandboxWakeOutcome | null) {
  if (outcome?.kind === "stopped") return outcome.detail;
  return outcome?.kind === "failed" ? outcome.failureCode : undefined;
}

const WAKE_BOUNDARY_ATTEMPTS = 3;
const WAKE_BOUNDARY_RETRY_MS = 2;

/**
 * The wake a marked Retry asked for, as the legacy lifecycle runs its own: a
 * fresh claimed proof after the Retry's write takes the wake's boundary,
 * strictly after it; an awake answer reads the row again, so the claim's run
 * is scheduled; a refused wake is recorded by main with the server's code.
 */
async function wakeMarkedClaim(
  claim: MarkedClaimWake,
): Promise<"awake" | "settled"> {
  const { id, reservation, refetchRows } = claim;
  const boundary = await holdFreshMarkedWakeBoundary(id, reservation);
  if (boundary === null || !reservation()) return "settled";
  const outcome = await claim.wake();
  if (
    !reservation() ||
    readPendingSandboxSend(id)?.observationRequestedAt !== boundary
  )
    return "settled";
  if (outcome?.kind === "awake") {
    void refetchRows();
    return "awake";
  }
  const after = readPendingSandboxSend(id);
  const dispatch = after?.dispatch ?? null;
  if (after === null || dispatch === null || !reservation()) return "settled";
  await recordMarkedWakeFailure(
    {
      send: after,
      dispatch,
      environment: claim.environment(),
      recordCurrent: reservation,
    },
    {
      requestedAt: boundary,
      failureCode: wakeFailureCode(outcome),
    },
  );
  void refetchRows();
  return "settled";
}

interface MarkedClaimWake {
  readonly id: string;
  readonly reservation: () => boolean;
  /** Read at the write. */
  readonly environment: () => PendingSendFacts;
  readonly wake: () => Promise<SandboxWakeOutcome | null>;
  readonly refetchRows: () => Promise<unknown>;
}

/**
 * Main holds a boundary in the millisecond of the Retry's own: the wake's
 * must be strictly later, so it is asked again once the clock has moved.
 */
async function holdFreshMarkedWakeBoundary(
  id: string,
  reservation: () => boolean,
): Promise<number | null> {
  for (let attempt = 0; attempt < WAKE_BOUNDARY_ATTEMPTS; attempt += 1) {
    if (attempt > 0)
      await new Promise((resolve) =>
        setTimeout(resolve, WAKE_BOUNDARY_RETRY_MS),
      );
    const send = readPendingSandboxSend(id);
    if (send === null || (send.dispatch ?? null) === null || !reservation())
      return null;
    const boundary = holdMarkedWakeBoundary(send);
    if (boundary !== null) return boundary;
  }
  return null;
}

/** What the legacy owner records for an observed claim, if anything. */
function markedRecordDue(
  dispatch: PendingSandboxSendDispatch,
  observed: PendingSendTransition,
  retryDue: boolean,
): MarkedRecordDue | null {
  // Its sandbox ended: legacy ends the claim and gives the message back.
  if (observed.effects.includes("end-host")) return "end";
  if (retryDue) return "retry";
  return dispatch.status === "sending" &&
    dispatch.blocker === undefined &&
    observed.state.phase === "uncertain" &&
    observed.effects.includes("uncertain")
    ? "uncertain"
    : null;
}

type MarkedRecordDue = "end" | "retry" | "uncertain";

interface MarkedRecordAsk {
  readonly due: MarkedRecordDue;
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly event: PendingSendObservation;
  readonly reservation: () => boolean;
  /** Read at the write; a render alone must not ask main again. */
  readonly environment: () => PendingSendFacts;
  /** Whether the Retry asks for a wake, which this driver then marks. */
  readonly retryWakes: boolean;
  readonly setWaking: (waking: boolean) => void;
  readonly wake: () => Promise<SandboxWakeOutcome | null>;
  readonly refetchRows: () => Promise<unknown>;
}

/** Ask main for the record due. `false`: main held it, so the same record may be asked again. */
async function askMarkedRecord(ask: MarkedRecordAsk): Promise<boolean> {
  const { send, dispatch, event, reservation, environment } = ask;
  if (ask.due === "end") {
    // The return driver finishes a recorded intent, and a changed record
    // asks again; a held give-back may be asked again on this record.
    const accountId = send.userId;
    return returnMarkedPendingSandboxSend(
      send.id,
      { ended: environment() },
      () =>
        reservation() &&
        (useAuthStore.getState().profile?.userId ?? null) === accountId,
    );
  }
  if (ask.due === "uncertain") {
    const answer = await recordObservedMarkedUncertainty(
      {
        send,
        dispatch,
        environment: environment(),
        recordCurrent: reservation,
      },
      event,
    );
    return answer !== "held";
  }
  // Legacy marks its wake before the Retry's own write can re-render.
  if (ask.retryWakes) ask.setWaking(true);
  const retried = await retryMarkedPendingDispatch(
    send,
    dispatch,
    { ...environment(), retryObservation: event },
    reservation,
  );
  const woke = retried.wake
    ? await wakeMarkedClaim({
        id: send.id,
        reservation,
        environment,
        wake: ask.wake,
        refetchRows: ask.refetchRows,
      })
    : "settled";
  // An awake answer keeps the wake marked until the row reads it awake,
  // as legacy's does; anything else ends it now.
  if (ask.retryWakes && woke !== "awake") ask.setWaking(false);
  return retried.result !== "held";
}

/**
 * A marked send's claimed create. Main writes its record, so a run starts
 * only while this window holds main's bytes, and proves them at each step.
 */
function MarkedPendingDispatchDriver(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly environment: PendingSendFacts;
  readonly settingsStopNow: () => string | null;
  readonly refetchRows: () => Promise<unknown>;
  readonly readRowsNow: () => Promise<unknown>;
}): ReactNode {
  const {
    send,
    dispatch,
    client,
    environment,
    settingsStopNow,
    refetchRows,
    readRowsNow,
  } = props;
  const createChat = useEpicCreateChatForPendingSandbox(client, send.userId);
  const createChatAsync = createChat.mutateAsync;
  const loggedStop = useRef<string | null>(null);
  const navigateNestedFocus = useEpicNestedFocusNavigation();
  // The committed client for this host and account. A client replaced while a
  // create waits, or during its attachment upload, must not carry its frame.
  const liveClient = useRef<HostClient<HostRpcRegistry> | null>(null);
  useLayoutEffect(() => {
    liveClient.current = client;
    return () => {
      liveClient.current = null;
    };
  }, [client]);
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  // The wake this driver started for the person's Retry, as legacy's
  // lifecycle tracks its own: while it runs, a resting claim is not uncertain.
  const [waking, setWaking] = useState(false);
  const stored = pendingSendState(send, "none");
  const served = markedPendingSendFacts(
    send.id,
    {
      ...environment,
      inFlight: pendingDispatchInFlight(send.id),
      wakeInFlight: waking,
    },
    "served",
  );
  const scheduled =
    client !== null &&
    transitionPendingSend(stored, "observe", served).effects.includes(
      "dispatch",
    );
  // What the legacy owner records for the same claim: the person's Retry of
  // an uncertain or wake-held claim, or uncertainty once its sandbox rests or
  // its client is gone. Main records each; this window only asks.
  const event = sandboxObservation(dispatch.blocker ?? "none", environment);
  const retryId = send.retryRequest?.id;
  const retryDecision =
    markedDispatchRetryable(dispatch) &&
    retryId !== undefined &&
    retryId !== send.retryHandledId
      ? transitionPendingSend(stored, "consume-retry", {
          ...served,
          retryAction: "send-again",
          retryObservation: event,
        })
      : null;
  const retryDue = retryDecision?.effects.includes("retry") === true;
  const retryWakes =
    retryDecision !== null &&
    retryDue &&
    retryDecision.effects.includes("wake");
  const observed = transitionPendingSend(stored, event, served);
  // The list can show the queue and its cancellation before the call returns.
  if (waking && (environment.host === "awake" || dispatch.blocker === "wake"))
    setWaking(false);
  useClaimedSendPolling({
    polling: observed.effects.includes("poll"),
    send,
    dispatch,
    environment,
    refetch: refetchRows,
    readNow: readRowsNow,
  });
  const recordDue = markedRecordDue(dispatch, observed, retryDue);
  // Read at the write; a render alone must not ask main again.
  const latestEnvironment = useRef(environment);
  useLayoutEffect(() => {
    latestEnvironment.current = environment;
  }, [environment]);
  // One ask per served record and outcome: an answer main may or may not
  // have written reloads the record, and the same bytes are not asked again.
  const askedRecord = useRef<string | null>(null);
  useEffect(() => {
    if (recordDue === null) return;
    const asked = `${recordDue}:${event}:${recordDue === "retry" ? (send.retryRequest?.id ?? "") : ""}:${pendingSandboxSendRecordText(send)}`;
    if (askedRecord.current === asked) return;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready
      .then(async (granted) => {
        if (disposed || !granted) return;
        const reservation = capturePendingSandboxSendReservation(send.id);
        if (reservation === null) return;
        const answered = await askMarkedRecord({
          due: recordDue,
          send,
          dispatch,
          event,
          reservation,
          environment: () => latestEnvironment.current,
          retryWakes,
          setWaking,
          wake: () =>
            startSandboxWake(
              queryClient,
              binding,
              dispatch.input.hostId,
              "send",
            ),
          refetchRows,
        });
        if (answered) askedRecord.current = asked;
      })
      .catch(() => {
        appLogger.errorWithFields(
          "[pending-send] marked outcome was not recorded",
          { pendingId: send.id },
        );
      });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [
    binding,
    dispatch,
    event,
    queryClient,
    recordDue,
    refetchRows,
    retryWakes,
    send,
  ]);
  useEffect(() => {
    if (!scheduled) return;
    const captured = client;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready
      .then((granted) => {
        if (disposed || !granted) return;
        const reservation = capturePendingSandboxSendReservation(send.id);
        if (reservation === null) return;
        const clientCurrent = (): boolean => liveClient.current === captured;
        const operationStop = (): string | null => {
          if (!reservation()) return "reservation";
          return clientCurrent() ? settingsStopNow() : "client";
        };
        return runMarkedPendingDispatch(send, dispatch, {
          environment,
          operationCurrent: () => {
            const stop = operationStop();
            // One line per change of reason: the check is asked again and again.
            if (stop !== null && stop !== loggedStop.current)
              logLandingSendStop("dispatch-not-current", {
                pendingId: send.id,
                check: stop,
              });
            loggedStop.current = stop;
            return stop === null;
          },
          recordCurrent: reservation,
          create: (issueCurrent) =>
            createForOwner(
              send,
              dispatch.input,
              createChatAsync,
              (executing) =>
                executing === captured &&
                clientCurrent() &&
                captured.getActiveHostId() === dispatch.input.hostId &&
                issueCurrent(),
            ),
          register: () => registerDispatchHandoff(send, dispatch),
          finish: (response) =>
            finishDispatchUi(send, dispatch, response, navigateNestedFocus),
          refusal: (error) =>
            heldBackUnsent(send) || pendingDispatchRefusal(error),
          reportRefusal: (error, reportNotSent) => {
            if (reportNotSent) reportMarkedDispatchNotSent(send, dispatch);
            if (error !== null) sayPendingDispatchRefusal(send, error);
          },
        }).then(() => returnForNewOwner(send.id));
      })
      .catch(() => {
        appLogger.errorWithFields("[pending-send] dispatch did not finish", {
          pendingId: send.id,
        });
      });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [
    client,
    createChatAsync,
    dispatch,
    environment,
    navigateNestedFocus,
    scheduled,
    send,
    settingsStopNow,
  ]);
  return (
    <MarkedReceiptFromChat
      send={send}
      dispatch={dispatch}
      environment={environment}
    />
  );
}

/**
 * An uncertain claim whose chat holds its message was taken by the host, so
 * its receipt is recorded and the row stops asking for a Retry. The chat
 * merely existing says nothing about the message.
 */
function MarkedReceiptFromChat(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly environment: PendingSendFacts;
}): ReactNode {
  const { send, dispatch, environment } = props;
  const messageId = dispatch.input.initialMessage?.messageId;
  // A sleeping sandbox is not dialled for this.
  const asks =
    dispatch.status === "uncertain" &&
    messageId !== undefined &&
    environment.host === "awake";
  const handle = useChatSessionHandleForContainer(
    send.epicId,
    dispatch.input.chatId,
    dispatch.input.hostId,
    asks,
  );
  return !asks || handle === null ? null : (
    <MarkedReceiptFromChatRows
      send={send}
      dispatch={dispatch}
      messageId={messageId}
      handle={handle}
    />
  );
}

function MarkedReceiptFromChatRows(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly messageId: string;
  readonly handle: ChatSessionStoreHandle;
}): ReactNode {
  const { send, dispatch, messageId, handle } = props;
  const taken = useStore(
    handle.store,
    (state) =>
      state.snapshotLoaded &&
      state.messages.some(
        (row) => row.role === "user" && row.messageId === messageId,
      ),
  );
  // Each ask reloads the record, which must not restart the delays.
  const claim = JSON.stringify([dispatch.input, dispatch.delivery]);
  const latestClaim = useRef(dispatch);
  useLayoutEffect(() => {
    latestClaim.current = dispatch;
  }, [dispatch]);
  const { id, epicId } = send;
  useEffect(() => {
    if (!taken) return;
    const asked = latestClaim.current;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(id);
    void ownership.ready
      .then(async (granted) => {
        if (disposed || !granted) return;
        const reservation = capturePendingSandboxSendReservation(id);
        if (reservation === null) return;
        const recorded = await recordObservedMarkedReceipt(
          id,
          asked,
          reservation,
          () => !disposed,
        );
        if (recorded !== "recorded") return;
        useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(id));
        dropDeliveredNewBotPin(epicId, asked.delivery.hostId);
      })
      .catch(() => {
        appLogger.errorWithFields(
          "[pending-send] marked receipt was not recorded",
          { pendingId: id },
        );
      });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [claim, epicId, id, taken]);
  return null;
}

/** The existing chat uses its ordinary seeded send and the same durable claim. */
function PendingMessageDispatchDriver(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly policy: PendingDispatchPolicy;
}): ReactNode {
  const handle = useChatSessionHandleForContainer(
    props.send.epicId,
    props.dispatch.input.chatId,
    props.dispatch.input.hostId,
    props.policy.dispatchAllowed,
  );
  return handle === null ? null : (
    <PendingMessageDispatchSession {...props} handle={handle} />
  );
}

function PendingMessageDispatchSession(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly policy: PendingDispatchPolicy;
  readonly handle: ChatSessionStoreHandle;
}): ReactNode {
  const { send, dispatch, client, policy, handle } = props;
  const { settingsReadyNow } = policy;
  const snapshot = useStore(
    handle.store,
    useShallow((state) => ({
      epoch: state.connectionEpoch,
      status: state.connectionStatus,
      loaded: state.snapshotLoaded,
      canAct: connectionChatAccessVerdict(state).kind === "allowed",
      accepted: state.acceptedActions,
      pending: state.pendingActions,
      messages: state.messages,
      delivery: state.messageDelivery,
      failed: state.failedSendRestoration,
      lastCopies: state.lastCopyPrompts,
      notices: state.errorNotices,
    })),
  );
  const attempt = useRef<PendingMessageAttempt | null>(null);
  useEffect(() => {
    const message = dispatch.input.initialMessage;
    if (
      message === null ||
      message === undefined ||
      send.request.kind !== "message" ||
      !pendingSandboxDispatchCurrent(send.id, dispatch)
    )
      return;
    const state = handle.store.getState();
    if (
      settlePendingMessage({
        send,
        dispatch,
        state,
        message,
        dispatchAllowed: policy.dispatchAllowed,
      })
    )
      return;
    if (
      !policy.dispatchAllowed ||
      !pendingMessageCanDispatch({
        send,
        dispatch,
        state,
        handle,
        attempt: attempt.current,
        actionId: message.clientActionId,
      })
    )
      return;
    const plan = transitionPendingSend(
      pendingSendState(send, "none"),
      "observe",
      pendingSandboxSendFacts(send.id, policy.environment),
    );
    // Sent only as the account that queued it, asked with no await before
    // the send; another account's leaves it held for its own.
    if (
      !plan.effects.includes("dispatch") ||
      !sendsAsQueueOwner(client, send.userId) ||
      !settingsReadyNow()
    )
      return;
    if (
      usePendingSandboxSendStore.getState().holdObservation(send.id, plan) ===
      null
    )
      return;
    if (sendOwnerChanged(send.id)) {
      if (heldBackUnsent(send)) {
        refusePendingDispatch(send, dispatch);
        returnForNewOwner(send.id);
      } else
        usePendingSandboxSendStore
          .getState()
          .markDispatchUncertain(send.id, dispatch);
      return;
    }
    mayHaveIssued.add(send.id);
    attempt.current = { handle, epoch: state.connectionEpoch };
    markSandboxDelivery(send.id, "issue");
    if (!sendPendingMessage(state, send, dispatch, message)) {
      attempt.current = null;
      usePendingSandboxSendStore
        .getState()
        .markDispatchUncertain(send.id, dispatch);
    }
  }, [
    client,
    dispatch,
    handle,
    policy.dispatchAllowed,
    policy.environment,
    send,
    settingsReadyNow,
    snapshot,
  ]);
  return null;
}

interface PendingMessageAttempt {
  readonly handle: ChatSessionStoreHandle;
  readonly epoch: number;
}

type PendingDispatchMessage = NonNullable<
  PendingSandboxSendDispatch["input"]["initialMessage"]
>;

function pendingMessageOutcome(
  state: ChatSessionState,
  message: PendingDispatchMessage,
): "accepted" | "rejected" | "waiting" {
  if (
    state.acceptedActions[message.clientActionId]?.action === "send" ||
    state.messages.some(
      (row) => row.role === "user" && row.messageId === message.messageId,
    ) ||
    state.messageDelivery?.messageId === message.messageId
  )
    return "accepted";
  // A rejection can be displaced from the composer's single recovery slot.
  // Absence from pendingActions alone is never proof of rejection.
  if (
    state.failedSendRestoration?.clientActionId === message.clientActionId ||
    Object.hasOwn(state.lastCopyPrompts, message.clientActionId) ||
    state.errorNotices.some(
      (notice) => notice.clientActionId === message.clientActionId,
    )
  )
    return "rejected";
  return "waiting";
}

function settlePendingMessage(input: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly state: ChatSessionState;
  readonly message: PendingDispatchMessage;
  readonly dispatchAllowed: boolean;
}): boolean {
  const { send, dispatch, state, message, dispatchAllowed } = input;
  const outcome = pendingMessageOutcome(state, message);
  if (outcome === "accepted") {
    markSandboxDelivery(send.id, "answer");
    // Before the receipt, which ends the hold: no moment reads as neither.
    useKeptPicksStore.getState().messageSent(
      {
        userId: send.userId,
        epicId: send.epicId,
        chatId: dispatch.input.chatId,
        hostId: dispatch.input.hostId,
      },
      {
        messageId: message.messageId,
        settings: dispatch.input.settings,
        answeredOver: state.chat,
      },
    );
    const recorded = usePendingSandboxSendStore
      .getState()
      .markDelivered(send.id, dispatch.delivery);
    if (recorded) markSandboxDelivery(send.id, "receipt");
    finishSandboxDelivery(send.id, recorded ? "delivered" : "unrecorded");
    if (recorded) {
      useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(send.id));
      if (send.request.kind === "chat")
        dropDeliveredNewBotPin(send.epicId, dispatch.delivery.hostId);
    }
    return true;
  }
  if (outcome !== "rejected" || !dispatchAllowed) return false;
  markSandboxDelivery(send.id, "answer");
  finishSandboxDelivery(send.id, "refused");
  refusePendingDispatch(send, dispatch);
  sayChatRefusal(state, message.clientActionId, pendingSendChatKind(send));
  state.ackRetainedRejectedSend(message.clientActionId);
  returnForNewOwner(send.id);
  return true;
}

/**
 * A held message the chat's host refused for what the chat is, said as its
 * tile says it when no tile has said it yet. The pending line keeps the text.
 */
function sayChatRefusal(
  state: ChatSessionState,
  clientActionId: string,
  chatKind: ChatTitleKind,
): void {
  if (state.deliveredNoticeActionIds.has(clientActionId)) return;
  const notice = state.errorNotices.find(
    (candidate) => candidate.clientActionId === clientActionId,
  );
  if (notice !== undefined) sayChatClosed(notice.code, chatKind);
}

/**
 * Says a refusal of a chat closed to people as its tile says it: an agent's
 * chat, one being updated, or one its host could not check, which also offers
 * Report.
 */
function sayChatClosed(code: string, chatKind: ChatTitleKind): void {
  switch (code) {
    case CHAT_KIND_CONFLICT_CODE:
      reportableWarningToast(
        conflictChatNotice(chatKind),
        undefined,
        conflictReportContext(chatKind),
      );
      return;
    case "CHAT_ACCESS_UNAVAILABLE":
      reportableWarningToast(
        unavailableAccessNotice(chatKind),
        undefined,
        unavailableAccessReportContext(chatKind),
      );
      return;
    case CHAT_NOT_CHECKED_CODE:
      reportableWarningToast(
        chatPowersNotice("unchecked", chatKind),
        undefined,
        uncheckedReportContext(chatKind),
      );
      return;
    case "CHAT_BEING_UPDATED":
      toast.warning(chatPowersNotice("updating", chatKind));
      return;
    case "AGENT_CHAT_READ_ONLY":
      toast.warning(AGENT_CHAT_NOTICE);
  }
}

function pendingMessageCanDispatch(input: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly state: ChatSessionState;
  readonly handle: ChatSessionStoreHandle;
  readonly attempt: PendingMessageAttempt | null;
  readonly actionId: string;
}): boolean {
  const { send, dispatch, state, handle, attempt, actionId } = input;
  const pending = Object.hasOwn(state.pendingActions, actionId);
  if (state.connectionStatus !== "open") {
    if (dispatch.status === "sending" && (attempt !== null || pending)) {
      usePendingSandboxSendStore
        .getState()
        .markDispatchUncertain(send.id, dispatch);
    }
    return false;
  }
  if (
    !state.snapshotLoaded ||
    connectionChatAccessVerdict(state).kind !== "allowed" ||
    send.userId === null ||
    pending
  )
    return false;
  return attempt?.handle !== handle || attempt.epoch !== state.connectionEpoch;
}

function sendPendingMessage(
  state: ChatSessionState,
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  message: PendingDispatchMessage,
): boolean {
  if (send.request.kind !== "message") return false;
  return (
    state.sendSeededUserMessage({
      hostOwner:
        stagedSandboxOwner(
          readStagedSandbox(pendingSendSurfaceKey(send.id)),
          send.userId,
        ) ?? undefined,
      draftDeliveries: send.draftDeliveries,
      messageId: message.messageId,
      clientActionId: message.clientActionId,
      content: message.content,
      sender: message.sender,
      settings: dispatch.input.settings,
      worktreeIntent: send.request.worktreeIntent ?? null,
      browserAnnotations: send.request.browserAnnotations,
      deliveryPolicy: send.request.deliveryPolicy,
    }) !== null
  );
}

/** Converts observations into facts; only the transition kernel chooses effects. */
/**
 * The kernel's durable facts for a send: a marked send's are the record main
 * serves, and every write it makes is proved by main again; a legacy send's
 * are its own store's, as before.
 */
function pendingSendFactsFor(
  send: PendingSandboxSend,
  environment: PendingSendFacts,
): PendingSendFacts {
  return Object.hasOwn(send, "landingSource")
    ? markedPendingSendFacts(send.id, environment, "served")
    : pendingSandboxSendFacts(send.id, environment);
}

function sandboxEnvironment(
  row: PendingSandboxRowFacts,
  environment: PendingSendFacts,
): PendingSendFacts {
  let host: PendingSendFacts["host"] = "unknown";
  if (row.terminal) host = "ended";
  else if (row.known && row.row !== null) {
    host = "waking";
    if (row.row.state === "awake") host = "awake";
    else if (row.row.state === "suspended" || row.row.state === "stopped")
      host = "resting";
  }
  return {
    ...environment,
    observation: row.observation,
    host,
    waitingForCapacity:
      row.row !== null && sandboxCapacityWait(row.row) !== null,
    frozen: row.row?.frozen ?? false,
    settingsReady:
      row.row?.guestConfigured !== false && environment.settingsReady,
  };
}

function sandboxObservation(
  blocker: PendingSendBlocker,
  environment: PendingSendFacts,
): PendingSendObservation {
  if (environment.host === "ended") return "terminal-row";
  if (
    blocker === "credits" &&
    environment.host !== "unknown" &&
    !environment.frozen
  )
    return "unfrozen";
  if (
    blocker === "settings" &&
    environment.host === "awake" &&
    environment.settingsReady
  )
    return "settings-repaired";
  if (blocker === "client" && environment.clientReady) return "client-restored";
  return "observe";
}

interface PendingDispatchPolicy {
  readonly dispatchAllowed: boolean;
  readonly environment: PendingSendFacts;
  readonly settingsReadyNow: () => boolean;
  /** What `settingsReadyNow` refuses on, for a log line; `null` when ready. */
  readonly settingsStopNow: () => string | null;
  readonly refetch: () => Promise<unknown>;
  readonly readNow: () => Promise<unknown>;
}

/**
 * Reads the sandbox list for a claimed send while the kernel asks: at once and
 * quickly while its message could go out, else at the ordinary pace.
 */
function useClaimedSendPolling(input: {
  readonly polling: boolean;
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly environment: PendingSendFacts;
  readonly refetch: () => Promise<unknown>;
  readonly readNow: () => Promise<unknown>;
}): void {
  const { polling, send, dispatch, environment, refetch, readNow } = input;
  // Not while its create runs, nor while the sandbox rests or wakes.
  const delivering =
    dispatch.status === "sending" &&
    !environment.inFlight &&
    (environment.host === "unknown" || environment.host === "awake");
  const claimedAt = send.observationRequestedAt ?? null;
  const readForClaim = useRef<number | null>(null);
  useEffect(() => {
    if (!polling) return;
    const tick = (): void => {
      void refetch();
    };
    const poll = (intervalMs: number): (() => void) =>
      startVisibleInterval({ tick, intervalMs, fireOnShow: true });
    const quickFor =
      delivering && claimedAt !== null
        ? claimedAt + DELIVERY_POLL_WINDOW_MS - Date.now()
        : 0;
    if (quickFor <= 0) return poll(READINESS_POLL_MS);
    if (isDocumentVisible()) {
      // A read already out was sent before the claim and cannot count. It is
      // replaced once a claim, so a slow list still gets to answer.
      if (readForClaim.current === claimedAt) tick();
      else void readNow();
      readForClaim.current = claimedAt;
    }
    let stop = poll(DELIVERY_POLL_MS);
    const slowDown = window.setTimeout(
      () => {
        stop();
        stop = poll(READINESS_POLL_MS);
      },
      Math.min(quickFor, DELIVERY_POLL_WINDOW_MS),
    );
    return () => {
      window.clearTimeout(slowDown);
      stop();
    };
  }, [polling, delivering, claimedAt, refetch, readNow]);
}

/** The same kernel controls replay, wake, terminal recovery, and blocked views. */
function usePendingDispatchLifecycle(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  client: HostClient<HostRpcRegistry> | null,
): PendingDispatchPolicy {
  const row = usePendingSandboxRowFacts(
    dispatch.delivery.sandboxId,
    send.userId,
    dispatch.input.hostId,
    send.id,
  );
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const wakeRequested = useRef<number | null>(null);
  const [owned, setOwned] = useState(() => ownsPendingSandboxSend(send.id));
  const settingsRow = row.row ?? row.issuingRow;
  const settings = useSandboxSettingsStatus(settingsRow, true);
  // A queued frame belongs to the episode which admitted it. A new ready
  // answer on a different registration or start cannot authorize that frame.
  const liveSettingsStop = useRef<
    | ((
        episode: string,
        captured: HostClient<HostRpcRegistry> | null,
      ) => string | null)
    | null
  >(null);
  useLayoutEffect(() => {
    liveSettingsStop.current = (episode, captured) => {
      if (client === null || captured !== client) return "client-changed";
      if (
        settingsRow === null ||
        (row.row === null && !pendingDispatchInFlight(send.id))
      )
        return "no-row";
      if (!setup.needsSetup(settingsRow)) return "not-awake";
      if (!setup.admitted(settingsRow)) return "not-admitted";
      if (settings.episode !== episode) return "episode-changed";
      return liveClaimSettingsStop(send.id, settings, dispatch, settingsRow);
    };
    return () => {
      liveSettingsStop.current = null;
    };
  }, [client, dispatch, row.row, send.id, settings, settingsRow]);
  const settingsStopNow = useCallback(
    (): string | null =>
      liveSettingsStop.current === null
        ? "not-mounted"
        : liveSettingsStop.current(settings.episode, client),
    [settings.episode, client],
  );
  const settingsReadyNow = useCallback(
    () => settingsStopNow() === null,
    [settingsStopNow],
  );
  useEffect(() => {
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready.then((granted) => {
      if (!disposed) setOwned(granted);
    });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [send.id]);
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    clientReady: client !== null,
    settingsReady: claimSettingsReady(send.id, settings, dispatch, row.row),
    agentReady: true,
    modelReady: true,
    wakeInFlight: false,
    wakeCancelled: dispatch.wakeFailureCode === SANDBOX_CAPACITY_WAIT_CANCELLED,
    inFlight: pendingDispatchInFlight(send.id),
  });
  const event = sandboxObservation(dispatch.blocker ?? "none", environment);
  const plan = transitionPendingSend(
    pendingSendState(send, "none"),
    event,
    pendingSandboxSendFacts(send.id, environment),
  );
  const { refetch, readNow } = row;
  const markedChat =
    Object.hasOwn(send, "landingSource") && send.request.kind === "chat";
  useClaimedSendPolling({
    polling: !markedChat && plan.effects.includes("poll"),
    send,
    dispatch,
    environment,
    refetch,
    readNow,
  });
  const listSentAt =
    environment.host !== "unknown" && environment.observation.kind === "list"
      ? environment.observation.sentAt
      : null;
  useEffect(() => {
    if (listSentAt !== null) markSandboxDeliveryListed(send.id, listSentAt);
  }, [listSentAt, send.id]);
  useEffect(() => {
    if (!owned) return;
    if (wakeRequested.current !== send.observationRequestedAt)
      wakeRequested.current = null;
    const decision = usePendingSandboxSendStore
      .getState()
      .dispatchEvent(
        send.id,
        send.retryRequest !== undefined &&
          send.retryRequest.id !== send.retryHandledId
          ? "consume-retry"
          : event,
        {
          ...environment,
          retryAction: "send-again",
          retryObservation: event,
          wakeInFlight: wakeRequested.current !== null,
        },
      );
    if (decision === null) return;
    if (decision.effects.includes("rehydrate"))
      rehydratePendingSandboxSend(send.id);
    if (decision.effects.includes("end-host")) {
      if (
        usePendingSandboxSendStore
          .getState()
          .endDispatch(send.id, dispatch, "terminal-row", environment)
      )
        returnPendingSandboxSend(send.id);
    }
    if (
      decision.effects.includes("return-message") ||
      decision.effects.includes("remove")
    )
      returnPendingSandboxSend(send.id);
    if (decision.state.blocker === "wake" || environment.host === "awake")
      wakeRequested.current = null;
    if (!decision.effects.includes("wake") || wakeRequested.current !== null)
      return;
    const wakeBoundary = usePendingSandboxSendStore
      .getState()
      .holdObservation(send.id, decision);
    if (wakeBoundary === null) return;
    wakeRequested.current = wakeBoundary;
    void startSandboxWake(
      queryClient,
      binding,
      dispatch.input.hostId,
      "send",
    ).then((outcome) => {
      if (wakeRequested.current !== wakeBoundary) return;
      if (outcome?.kind !== "awake") wakeRequested.current = null;
      const settled = usePendingSandboxSendStore
        .getState()
        .dispatchEvent(
          send.id,
          outcome?.kind === "awake" ? "observe" : "wake-failed",
          {
            ...environment,
            wakeInFlight: true,
            observation: {
              kind: "wake-result",
              requestedAt: wakeBoundary,
              failureCode: wakeFailureCode(outcome),
            },
          },
        );
      if (settled?.effects.includes("poll")) void refetch();
    });
  }, [
    binding,
    dispatch,
    environment,
    event,
    owned,
    queryClient,
    refetch,
    send.id,
    send.observationRequestedAt,
    send.retryRequest,
    send.retryHandledId,
  ]);
  return {
    dispatchAllowed: owned && plan.effects.includes("dispatch"),
    environment,
    settingsReadyNow,
    settingsStopNow,
    refetch,
    readNow,
  };
}

async function createSandboxChat(
  send: PendingSandboxSend,
  input: CreateChatMutationInput,
  createChat: CreateChatAsync,
  watch: Omit<PendingChatMutationInput, "request">,
): Promise<CreateChatResponseV17> {
  const { initialMessage, hostId, epicId, chatId } = input;
  const accountId = send.userId;
  const drafts = send.draftDeliveries;
  if (
    drafts === undefined ||
    initialMessage === undefined ||
    initialMessage === null
  )
    return createChat({ request: input, ...watch });
  const scope =
    accountId === null ? null : { hostId, epicId, chatId, accountId };
  const { messageId } = initialMessage;
  if (
    !trackDesktopChatDraftSend(scope, messageId, drafts, {
      ...initialMessage,
      settings: input.settings ?? null,
      worktreeIntent:
        send.request.kind === "message"
          ? send.request.worktreeIntent
          : input.worktreeIntent,
      deliveryPolicy:
        send.request.kind === "message"
          ? send.request.deliveryPolicy
          : undefined,
    })
  )
    throw new Error("Draft send association was not saved");

  const response = await createChat({ request: input, ...watch });
  // The host has answered. A draft receipt that fails now stays owed to main;
  // it must not read as a failed create, which would offer Retry.
  try {
    if (response.refusal !== undefined)
      settleDesktopChatDraftSend(scope, messageId, false);
    else if (response.initialTurnStarted === true)
      settleDesktopChatDraftSend(scope, messageId, true);
  } catch {
    appLogger.errorWithFields("[pending-send] draft receipt failed", {
      pendingId: send.id,
    });
  }
  return response;
}

/**
 * A chat's host refuses a create's first message with these when the chat is
 * closed to people: definite, never uncertain, so the message waits in its
 * Not sent line, where Cancel gives it back.
 */
const CHAT_CLOSED_CODES: ReadonlySet<string> = new Set([
  "AGENT_CHAT_READ_ONLY",
  "CHAT_BEING_UPDATED",
  CHAT_NOT_CHECKED_CODE,
  CHAT_KIND_CONFLICT_CODE,
  "CHAT_ACCESS_UNAVAILABLE",
]);

/** A refusal is definite; every other failed response may have accepted the create. */
function handlePendingDispatchFailure(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  error: unknown,
  boundary: number,
): void {
  if (pendingDispatchRefusal(error)) {
    refusePendingDispatch(send, dispatch);
    sayPendingDispatchRefusal(send, error);
  } else if (pendingSandboxIssueCurrent(send, dispatch, boundary)) {
    // A lost reply belongs to one attempt, even if another window has
    // already started the same request again.
    usePendingSandboxSendStore
      .getState()
      .markDispatchUncertain(send.id, dispatch);
  }
}

/** A definite create refusal: nothing was sent, and a retry cannot succeed. */
function pendingDispatchRefusal(error: unknown): boolean {
  if (error instanceof OlderComputerError) return true;
  return (
    error instanceof HostRpcError &&
    (CHAT_CLOSED_CODES.has(error.code) ||
      // The sandbox may not open the task: no retry of the create changes that.
      error.code === "FORBIDDEN" ||
      error.code === "E_FORK_BOUNDARY_NOT_PUBLISHED" ||
      error.code === "E_CHAT_KIND_UNSTATED" ||
      error.code === "E_CHAT_HISTORY_PENDING" ||
      error.code === "E_CHAT_HISTORY_UNAVAILABLE" ||
      error.code === "removed-by-person")
  );
}

/** What `handlePendingDispatchFailure` says of each definite refusal. */
function sayPendingDispatchRefusal(
  send: PendingSandboxSend,
  error: unknown,
): void {
  if (error instanceof OlderComputerError) toast.error(error.message);
  else if (error instanceof HostRpcError && CHAT_CLOSED_CODES.has(error.code))
    sayChatClosed(error.code, pendingSendChatKind(send));
  else if (
    error instanceof HostRpcError &&
    (error.code === "E_CHAT_KIND_UNSTATED" ||
      error.code === "E_CHAT_HISTORY_PENDING" ||
      error.code === "E_CHAT_HISTORY_UNAVAILABLE")
  )
    toastFromHostError(error, "Couldn't fork the conversation.");
  else if (error instanceof HostRpcError && error.code === "removed-by-person")
    toastFromHostError(error, REMOVED_PROFILE_PIN_TEXT);
  else if (error instanceof HostRpcError && error.code === "FORBIDDEN")
    toastSendRefusal(error, SANDBOX_CANNOT_OPEN_TASK_COPY);
}

/**
 * `refusePendingDispatch`'s report of a known refusal for a marked send, once
 * main recorded it. Main already wrote the stage's not-sent failure.
 */
function reportMarkedDispatchNotSent(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
): void {
  useEpicCanvasStore.getState().clearChatTitlePending(dispatch.input.chatId);
  const message = dispatch.input.initialMessage;
  if (send.request.kind !== "chat" || message === undefined || message === null)
    return;
  useInitialChatHandoffStore.getState().markFailedByAction(
    {
      hostId: dispatch.input.hostId,
      userId: send.userId,
      epicId: send.epicId,
    },
    dispatch.input.chatId,
    message.clientActionId,
    "Couldn't create the agent.",
  );
}

function registerDispatchHandoff(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
): void {
  if (send.request.kind !== "chat") return;
  const { initialMessage } = dispatch.input;
  if (initialMessage === undefined || initialMessage === null) return;
  const { chatId, hostId } = dispatch.input;
  const { placement } = send.request;
  const hostOwner = stagedSandboxOwner(
    readStagedSandbox(pendingSendSurfaceKey(send.id)),
    send.userId,
  );
  // The chat's opening tile leaves its box to the chat's own, never in the
  // middle of a word. A handoff registered before that would open the chat a
  // second time.
  afterOpeningComposed(chatId, () => {
    try {
      // The host accepted the create: the send's own record keeps the message,
      // so a handoff that was not saved only loses the eager tile open.
      registerInitialChatHandoff({
        hostId,
        userId: send.userId,
        epicId: send.epicId,
        chatId,
        content: initialMessage.content,
        browserAnnotations: initialMessage.browserAnnotations,
        accountContext: initialMessage.accountContext,
        settings: dispatch.input.settings,
        worktreeIntent: null,
        placement,
        // The window that shows the opening draws the chat from its first
        // message, as a new task's.
        opensNewTask: readOpeningSend(chatId) !== null,
        ...(send.draftDeliveries === undefined
          ? {}
          : { draftDeliveries: send.draftDeliveries }),
        messageId: initialMessage.messageId,
        clientActionId: initialMessage.clientActionId,
        hostOwner,
        createdAt: Date.now(),
      });
    } finally {
      deliverOpeningSend({ chatId, hostId, userId: send.userId });
    }
    useEpicCanvasStore.getState().markChatTitlePending(chatId, "");
  });
}

function refusePendingDispatch(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
): void {
  const decision = transitionPendingSend(
    pendingSendState(send, "none"),
    "known-refusal",
    pendingSandboxSendFacts(send.id, {
      ...UNKNOWN_PENDING_SEND_FACTS,
      observation: {
        kind: "dispatch-result",
        chatId: dispatch.input.chatId,
        hostId: dispatch.input.hostId,
      },
    }),
  );
  if (!decision.effects.includes("known-refusal")) return;
  if (decision.effects.includes("report-not-sent")) {
    notSent(pendingSendSurfaceKey(send.id));
    useEpicCanvasStore.getState().clearChatTitlePending(dispatch.input.chatId);
    const message = dispatch.input.initialMessage;
    if (
      send.request.kind === "chat" &&
      message !== undefined &&
      message !== null
    ) {
      useInitialChatHandoffStore.getState().markFailedByAction(
        {
          hostId: dispatch.input.hostId,
          userId: send.userId,
          epicId: send.epicId,
        },
        dispatch.input.chatId,
        message.clientActionId,
        "Couldn't create the agent.",
      );
    }
  }
  usePendingSandboxSendStore.getState().refuseDispatch(send.id, dispatch);
}

function finishDispatchUi(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  response: CreateChatResponseV17,
  navigateNestedFocus: NavigateNestedFocus,
): void {
  if (send.request.kind === "chat") {
    if (response.initialTurnStarted === true) {
      const { chatId, hostId } = dispatch.input;
      afterOpeningComposed(chatId, () =>
        useInitialChatHandoffStore
          .getState()
          .markInitialTurnStarted(
            { hostId, userId: send.userId, epicId: send.epicId },
            chatId,
          ),
      );
    }
    return;
  }
  if (send.request.kind !== "fork") return;
  if (
    send.request.carriesComposerDraft === true &&
    send.request.forkSource.boundary === "latest" &&
    response.refusal === undefined &&
    useAuthStore.getState().profile?.userId === send.userId
  ) {
    carryComposerDraft(
      { epicId: send.epicId, chatId: send.request.forkSource.sourceChatId },
      { epicId: send.epicId, chatId: response.chatId },
    );
  }
  Analytics.getInstance().track(AnalyticsEvent.ChatForked, {
    source: "direct_ui",
    include_history: true,
  });
  openCreatedChatWhenProjectedWithNavigation({
    intent: {
      epicId: send.epicId,
      tabId: send.request.tabId,
      chatId: response.chatId,
      hostId: dispatch.input.hostId,
      placement: null,
      source: "direct_ui",
      // NOT the person, though the source is a direct gesture: this queue is
      // persisted and rehydrates, so a fork whose sandbox woke after a reload
      // lands here with nobody at the keyboard. A `"user"` claim would retire
      // an artifact request the route is waiting on in that load.
      provenance: "automatic",
    },
    navigateNestedFocus,
    mobileTarget: null,
  });
}

function pendingDispatchView(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  row: PendingSandboxRowFacts,
  readiness: Pick<PendingSendFacts, "clientReady" | "settingsReady">,
): {
  readonly line: PendingSendView["line"];
  readonly retryable: boolean;
  readonly capacityWaitSummary: SandboxSummary | null;
} {
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    ...readiness,
    wakeCancelled: dispatch.wakeFailureCode === SANDBOX_CAPACITY_WAIT_CANCELLED,
    inFlight: pendingDispatchInFlight(send.id),
    agentReady: true,
    modelReady: true,
  });
  const stored = pendingSendState(send, "none");
  const facts = pendingSendFactsFor(send, environment);
  const { view } = transitionPendingSend(
    stored,
    sandboxObservation(dispatch.blocker ?? "none", environment),
    facts,
  );
  if (view.line === "settings" && !row.known)
    return { line: "waiting", retryable: false, capacityWaitSummary: null };
  // The view can run ahead of the stored record, which is what a Retry asks.
  const retryable =
    view.canRetry &&
    transitionPendingSend(
      stored,
      "request-dispatch-retry",
      facts,
    ).effects.includes("request-dispatch-retry");
  return {
    line: view.line,
    retryable,
    capacityWaitSummary:
      environment.waitingForCapacity && view.line === "waiting"
        ? row.row
        : null,
  };
}

/**
 * A claimed send. Until the sandbox takes the request, its setup line stays
 * above the message; only a refusal or a failure replaces it with the
 * dispatch line.
 */
function PendingDispatchItem(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly tabId: string;
  readonly place: PendingSendPlace;
}): ReactNode {
  const row = usePendingSandboxRowFacts(
    props.dispatch.delivery.sandboxId,
    props.userId,
    props.dispatch.input.hostId,
    props.id,
  );
  const client = useHostClientForHostId(props.dispatch.input.hostId);
  const captureNeedsUpdate = usePendingCaptureNeedsHostUpdate(
    props.dispatch.input,
  );
  const settings = useSandboxSettingsStatus(row.row, true);
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const stage = useStagedSandbox(pendingSendSurfaceKey(props.id));
  if (send === null) return null;
  const settingsReady = claimSettingsReady(
    props.id,
    settings,
    props.dispatch,
    row.row,
  );
  const { line, retryable, capacityWaitSummary } = pendingDispatchView(
    send,
    props.dispatch,
    row,
    { clientReady: client !== null, settingsReady },
  );
  if (capacityWaitSummary !== null)
    return (
      <PendingDispatchCapacityWait
        displayName={row.row?.displayName ?? null}
        summary={capacityWaitSummary}
      />
    );
  if (stage !== null && (line === "waiting" || line === "creating"))
    return (
      <PendingStagedSendItem
        send={send}
        tabId={props.tabId}
        place={props.place}
      />
    );
  return (
    <PendingDispatchStatus
      id={props.id}
      userId={props.userId}
      sandboxId={props.dispatch.delivery.sandboxId}
      send={send}
      line={line}
      retryable={retryable}
      captureNeedsUpdate={captureNeedsUpdate}
      row={row.row}
      stage={stage}
      wakeFailureCode={props.dispatch.wakeFailureCode}
      principal={settings.data?.principal}
      settingsFailure={settings.failure}
    />
  );
}

function PendingDispatchCapacityWait(props: {
  readonly displayName: string | null;
  readonly summary: SandboxSummary;
}): ReactNode {
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div
          role="status"
          className="flex items-center gap-2 text-ui-xs text-muted-foreground"
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          {props.displayName === null ? null : (
            <span className="text-foreground/85">{props.displayName}</span>
          )}
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {/* muted-fill-ok: the line renders on the chat canvas, not a raised surface */}
      <div className="mx-auto w-full min-w-0 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
        <SandboxCapacityWait summary={props.summary} />
      </div>
    </div>
  );
}

function PendingDispatchStatus(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly sandboxId: string;
  readonly send: PendingSandboxSend;
  readonly line: PendingSendView["line"];
  readonly retryable: boolean;
  readonly captureNeedsUpdate: boolean;
  readonly row: SandboxSummary | null;
  readonly stage: StagedSandbox | null;
  readonly wakeFailureCode: string | undefined;
  readonly principal: SandboxConfigurationCopy | null | undefined;
  readonly settingsFailure: SandboxSettingsSteps | null;
}): ReactNode {
  const { line, retryable, row, principal, settingsFailure, send } = props;
  const title = pendingDispatchTitle({
    captureNeedsUpdate: props.captureNeedsUpdate,
    line,
    row,
    principal,
    settingsFailure,
    kind: send.request.kind,
    stage: props.stage,
    wakeFailureCode: props.wakeFailureCode,
  });
  const hasSettingsDetail = line === "settings" && settingsFailure !== null;
  const hasRemedy = line === "credits" || line === "settings";
  const hasDrawer = hasSettingsDetail || hasRemedy || retryable;
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1 text-ui-xs"
      data-testid="pending-sandbox-dispatch"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-ui-xs text-muted-foreground wrap-anywhere"
        >
          {pendingDispatchMarkerIcon(line)}
          <span className="text-foreground/85">{title}</span>
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {hasDrawer ? (
        <PendingDispatchDrawer
          id={props.id}
          userId={props.userId}
          sandboxId={props.sandboxId}
          line={line}
          retryable={retryable}
          row={row}
          principal={principal}
          settingsFailure={settingsFailure}
        />
      ) : null}
    </div>
  );
}

function pendingDispatchTitle(input: {
  readonly captureNeedsUpdate: boolean;
  readonly line: PendingSendView["line"];
  readonly row: SandboxSummary | null;
  readonly principal: SandboxConfigurationCopy | null | undefined;
  readonly settingsFailure: SandboxSettingsSteps | null;
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly stage: StagedSandbox | null;
  readonly wakeFailureCode: string | undefined;
}): ReactNode {
  if (input.captureNeedsUpdate) return CAPTURE_HOST_UPDATE_LINE;
  if (input.line === "settings")
    return pendingSettingsTitle(
      input.row,
      input.principal,
      input.settingsFailure,
    );
  return (
    <PendingDispatchLine
      kind={input.kind}
      line={input.line}
      row={input.row}
      wakeRefusal={
        stagedWakeRefusalMessage(input.stage, input.row) ??
        wakeRefusalMessage(input.wakeFailureCode, input.row)
      }
    />
  );
}

function PendingDispatchDrawer(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly sandboxId: string;
  readonly line: PendingSendView["line"];
  readonly retryable: boolean;
  readonly row: SandboxSummary | null;
  readonly principal: SandboxConfigurationCopy | null | undefined;
  readonly settingsFailure: SandboxSettingsSteps | null;
}): ReactNode {
  const { line, retryable, row, principal, settingsFailure } = props;
  const hasRemedy = line === "credits" || line === "settings";
  return (
    // muted-fill-ok: the line renders on the chat canvas, not a raised surface
    <div className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
      {line === "settings" && settingsFailure !== null ? (
        <PendingDispatchSettingsDetail
          steps={settingsFailure}
          row={row}
          principal={principal}
        />
      ) : null}
      {hasRemedy || retryable ? (
        <div className="flex flex-wrap items-center gap-2">
          {hasRemedy ? (
            <PendingDispatchRemedy
              id={props.sandboxId}
              userId={props.userId}
              row={row}
              failure={line}
            />
          ) : null}
          {retryable ? (
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              data-testid="pending-sandbox-dispatch-retry"
              onClick={() => {
                if (
                  usePendingSandboxSendStore
                    .getState()
                    .requestDispatchRetry(props.id) === null
                )
                  toast.error("Couldn't retry this message.");
              }}
            >
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function pendingDispatchMarkerIcon(line: PendingSendView["line"]): ReactNode {
  if (line === "delivered") {
    return (
      <Check
        aria-hidden
        className="size-3.5 shrink-0 text-success-foreground"
      />
    );
  }
  if (STATIONARY_DISPATCH_LINES.has(line)) {
    return (
      <AlertCircle aria-hidden className="size-3.5 shrink-0 text-destructive" />
    );
  }
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  );
}

const STATIONARY_DISPATCH_LINES: ReadonlySet<PendingSendView["line"]> = new Set(
  ["uncertain", "credits", "settings", "not-sent"],
);

function usePendingCaptureNeedsHostUpdate(input: {
  readonly hostId: string | null;
  readonly initialMessage?:
    | {
        readonly browserAnnotations?:
          | readonly BrowserAnnotationRecord[]
          | undefined;
      }
    | null
    | undefined;
}): boolean {
  const { hostId } = input;
  const hasCapture =
    (input.initialMessage?.browserAnnotations?.length ?? 0) > 0;
  const versions = useHostNegotiatedMethodVersions(
    hostId === null || !hasCapture ? [] : [hostId],
    "epic.createChat",
  );
  const version = hostId === null ? null : (versions.get(hostId) ?? null);
  return version !== null && !supportsCreateChatAnnotations(version);
}

function pendingSettingsTitle(
  row: SandboxSummary | null,
  principal: SandboxConfigurationCopy | null | undefined,
  failedSteps: SandboxSettingsSteps | null,
): string {
  if (row === null || !failedSteps) return "Applying settings…";
  return sandboxSettingsFailureLine(
    row.displayName,
    principal ? configurationLabel(principal) : "the sandbox",
    "SBX-0520",
  );
}

function PendingDispatchSettingsDetail(props: {
  readonly steps: SandboxSettingsSteps;
  readonly row: SandboxSummary | null;
  readonly principal: SandboxConfigurationCopy | null | undefined;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const credits =
    props.row === null ? null : sandboxCreditsOf(props.row, configurations);
  // The settings' principal is whose sandbox it is, which a team can pay for.
  const funding = props.row?.payerTeamId
    ? credits
    : (props.principal ?? credits);
  return (
    <div className="flex w-full flex-col gap-1">
      <p>{sandboxAwakeChargeSentence(funding)}</p>
      <p>{sandboxSettingsStepsLine(props.steps)}</p>
      <p>Your message waits until they apply.</p>
    </div>
  );
}

function pendingDispatchLineCopy(
  kind: PendingSandboxSendRequest["kind"],
  line: Exclude<PendingSendView["line"], "settings">,
): string {
  const message = kind === "message";
  // Every other send that reaches a dispatch creates a chat, a new one or a
  // fork, and the host makes each a bot.
  const copy: Readonly<
    Record<Exclude<PendingSendView["line"], "settings">, string>
  > = {
    hidden: "",
    waiting: "Waiting for the sandbox…",
    creating: message ? "Sending message…" : "Creating bot…",
    uncertain: message
      ? "Couldn't confirm the message was sent."
      : "Couldn't confirm the bot was created.",
    credits: "Add credits to resume this sandbox.",
    "not-sent": "Couldn't resume this sandbox.",
    model: "Waiting for a model…",
    provider: "Waiting for the agent…",
    delivered: message ? "Message sent." : "Bot ready.",
  };
  return copy[line];
}

/**
 * Anyone who cannot buy a team's credits is told whose ran out, not to add them.
 * Nothing while ownership is unknown. A wake refused for want of room says so
 * instead of the generic not-sent line.
 */
function PendingDispatchLine(props: {
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly line: Exclude<PendingSendView["line"], "settings">;
  readonly row: SandboxSummary | null;
  readonly wakeRefusal: string | null;
}): ReactNode {
  if (props.line === "credits")
    return <PendingDispatchCreditsLine kind={props.kind} row={props.row} />;
  if (props.line === "not-sent" && props.wakeRefusal !== null)
    return props.wakeRefusal;
  return pendingDispatchLineCopy(props.kind, props.line);
}

function PendingDispatchCreditsLine(props: {
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly row: SandboxSummary | null;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const credits =
    props.row === null ? null : sandboxCreditsOf(props.row, configurations);
  const offersAddCredits = useOffersAddCredits(credits);
  // Not known whose: a team's row (only a team agent sandbox names a creator)
  // reads as the sandbox page's header does for a team it cannot name; a row
  // not in hand, or one that may be the person's own, has no line.
  if (credits === null) {
    if (props.row?.payerTeamId) return SANDBOX_OUT_OF_CREDITS;
    return props.row !== null && props.row.createdBy !== null
      ? unnamedTeamCreditsRanOut(configurations.complete)
      : null;
  }
  if (credits.kind === "team" && credits.paysForOwn)
    return ownSandboxOutOfCreditsLine(credits.teamName);
  if (credits.kind === "team" && !offersAddCredits)
    return teamCreditsRanOutLine(credits.teamName);
  return pendingDispatchLineCopy(props.kind, "credits");
}

/** Repairs a live sandbox without releasing a possibly accepted request. */
function PendingDispatchRemedy(props: {
  readonly id: string;
  readonly userId: string | null;
  readonly row: SandboxSummary | null;
  readonly failure: "credits" | "settings";
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const credits =
    props.row === null ? null : sandboxCreditsOf(props.row, configurations);
  const billingUrlOf = useBillingUrlOf();
  const openLink = useOpenLink();
  const addCredits =
    useOffersAddCredits(credits) && props.failure === "credits";
  if (props.failure === "settings" && props.row !== null)
    return (
      <SandboxRetryApplyingButton
        hostId={props.row.hostId}
        guestSetupFailed={props.row.guestConfigured === false}
      />
    );
  return (
    <Button
      type="button"
      variant="link"
      size="inline-xs"
      onClick={() => {
        if ((useAuthStore.getState().profile?.userId ?? null) !== props.userId)
          return;
        if (addCredits && credits !== null)
          void openLink(billingUrlOf(credits), "account", null);
        else requestSandboxPage(props.id, null);
      }}
    >
      {addCredits ? "Add credits" : "Details"}
    </Button>
  );
}

/**
 * The task's pending sends: each message
 * the person sent to a staged sandbox, with the setup line above it, until it
 * is handed to the agent there. A refusal or a failure is said on the line in
 * place, with its remedies; the message is kept on every branch. A send whose
 * opening tile is in the tab is drawn there and not here.
 */
export function PendingSandboxSendStrip(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const ids = usePendingSandboxSendStore(
    useShallow((state) =>
      Object.values(state.sends)
        .filter(
          (send) =>
            send.epicId === props.epicId &&
            send.request.kind !== "message" &&
            send.delivery === null &&
            send.userId === userId,
        )
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((send) => send.id),
    ),
  );
  const drawnInTiles = useTabOpeningSendIds(props.tabId);
  const drawnHere = ids.filter((id) => !drawnInTiles.includes(id));
  return (
    <>
      <StoppedSandboxSendReceiptStrip
        epicId={props.epicId}
        tabId={props.tabId}
        saidInTiles={drawnInTiles}
      />
      {ids.length === 0 && drawnInTiles.length === 0 ? (
        <RestedTaskMessageLine epicId={props.epicId} tabId={props.tabId} />
      ) : null}
      {drawnHere.length === 0 ? null : (
        <div
          className={cn(
            CHAT_TRANSCRIPT_COLUMN_CLASS,
            "flex flex-col gap-3 py-3",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
          data-testid="pending-sandbox-sends"
        >
          {drawnHere.map((id) => (
            <PendingSendItem key={id} id={id} tabId={props.tabId} />
          ))}
        </div>
      )}
    </>
  );
}

const NO_SEND_IDS: readonly string[] = [];

/** A bound send's setup and pending bubble stay beside that chat on every copy. */
export function PendingSandboxSendForChat(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabId: string;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const ids = usePendingSandboxSendStore(
    useShallow((state) =>
      Object.values(state.sends)
        .filter(
          (send) =>
            send.epicId === props.epicId &&
            send.userId === userId &&
            send.delivery === null &&
            send.request.kind === "message" &&
            send.request.chatId === props.chatId,
        )
        .map((send) => send.id),
    ),
  );
  return (
    <>
      <StoppedSandboxSendReceiptStrip
        epicId={props.epicId}
        tabId={props.tabId}
        chatId={props.chatId}
        saidInTiles={NO_SEND_IDS}
      />
      {ids.length === 0 ? null : (
        <div
          className={cn(
            CHAT_TRANSCRIPT_COLUMN_CLASS,
            "flex flex-col gap-3 py-2",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          {ids.map((id) => (
            <PendingSendItem key={id} id={id} tabId={props.tabId} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Whether this window may withdraw the send now. A marked send is judged
 * separately (`marked`): only a confirmed, unclaimed one, and only its Cancel.
 */
function usePendingSendWithdrawal(id: string): {
  readonly legacy: boolean;
  readonly marked: boolean;
} {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(id);
    void ownership.ready.then((granted) => {
      if (!disposed) setReady(granted);
    });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [id]);
  // Judged inside the store's subscription, so a confirmation or any other
  // change to the send is seen while its row stays on screen.
  const legacy = usePendingSandboxSendStore(
    () => ready && canWithdrawPendingSandboxSend(id),
  );
  const marked = usePendingSandboxSendStore(
    () => ready && canCancelMarkedPendingSandboxSend(id),
  );
  return { legacy, marked };
}

/**
 * The person's Cancel of a confirmed, unclaimed marked send: main records the
 * return, and the message goes back to its Start-page draft, as a legacy
 * Cancel records its receipt. Held or uncertain leaves the row and its Cancel.
 */
function cancelMarkedPendingSend(
  send: PendingSandboxSend,
  tabId: string,
): void {
  const accountId = send.userId;
  noteOpeningPressed(send, tabId, null);
  void endMarkedPendingSandboxSend(
    send.id,
    { ended: null },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (end) => {
      if (end === "returned" && readPendingSandboxSend(send.id) === null)
        recordCancelledSandboxSend(send, {
          kind: "landing-draft",
          draftId: pendingSandboxRecoveryDraftId(send.id),
        });
      // Main kept the message here: the row and its Cancel stay.
      else if (end === "held" && pressEndedNothing(send.id))
        toast.error("Couldn't cancel this message.");
    },
    () => undefined,
  );
}

/**
 * Whether the send is still held with no return under way, after a button that
 * was to give its message back. Its opening then forgets the press.
 */
function pressEndedNothing(sendId: string): boolean {
  const left = readPendingSandboxSend(sendId);
  if (left === null || left.returnRequested !== undefined) return false;
  forgetOpeningPress(sendId);
  return true;
}

/** Opens a marked send's returned Start-page draft, where legacy opens the task composer. */
function openMarkedReturnedDraft(
  id: string,
  router: KeybindingRouter | null,
): void {
  const draftId = pendingSandboxRecoveryDraftId(id);
  useLandingDraftStore.getState().openDraft(draftId);
  router?.navigateToTabIntent(draftTabIntent(draftId));
}

const RETURNED_DRAFT_SETTLE_MS = 10_000;

/**
 * The Start page's surface key can name the window, not the draft, so a
 * deferred action acts only while the returned draft is still the one shown.
 */
function startPageShows(draftId: string): boolean {
  return useLandingDraftStore.getState().activeDraftId === draftId;
}

/** Runs `then` once the Start page has staged `target` from the returned draft, or gives up. */
function whenStartPageStaged(
  surfaceKey: string,
  draftId: string,
  target: StagedSandboxTarget,
  then: () => void,
): void {
  const staged = (): boolean => {
    const stage = useStagedSandboxStore.getState().bySurface[surfaceKey];
    return stage !== undefined && jsonValuesEqual(stage.target, target);
  };
  if (staged()) {
    if (startPageShows(draftId)) then();
    return;
  }
  const stop = useStagedSandboxStore.subscribe(() => {
    if (!staged()) return;
    stop();
    clearTimeout(timer);
    if (startPageShows(draftId)) then();
  });
  const timer = setTimeout(stop, RETURNED_DRAFT_SETTLE_MS);
}

/** Opens the model picker on the Start page's composer once it is the returned draft's. */
function whenStartPagePicker(surfaceKey: string, draftId: string): void {
  const deadline = Date.now() + RETURNED_DRAFT_SETTLE_MS;
  const attempt = (): void => {
    if (
      !startPageShows(draftId) ||
      openActiveModelPickerForHarness("traycer", surfaceKey) ||
      Date.now() > deadline
    )
      return;
    setTimeout(attempt, 100);
  };
  attempt();
}

/**
 * A staged row's withdrawals. A marked send's go back to its Start-page draft
 * through main, wherever legacy offers its own.
 */
function stagedSendGiveBacks(input: {
  readonly send: PendingSandboxSend;
  readonly withdrawal: { readonly legacy: boolean; readonly marked: boolean };
  /** A marked send's own actions, built only for a marked send. */
  readonly markedActions: () => MarkedGiveBackActions;
  readonly chooseModel: (() => void) | null;
  readonly backToComposer: (
    restage: boolean,
    pick: ReturnedSandboxPick | null,
  ) => ReturnedPendingSandboxSend;
}): {
  readonly canWithdraw: boolean;
  readonly onChooseModel: (() => void) | null;
  readonly onChooseAnotherHost: () => void;
  readonly onChangeShape: () => void;
} {
  const { send, withdrawal, backToComposer } = input;
  if (!Object.hasOwn(send, "landingSource")) {
    return {
      canWithdraw: withdrawal.legacy,
      onChooseModel: input.chooseModel,
      onChooseAnotherHost: () => backToComposer(false, null),
      onChangeShape: () => backToComposer(true, null),
    };
  }
  const markedActions = input.markedActions();
  // As legacy's model recovery: a confirmed chat this window may withdraw.
  const modelRecovery =
    withdrawal.marked && send.epicConfirmed && send.ended !== true;
  return {
    canWithdraw: withdrawal.marked,
    onChooseModel: modelRecovery ? markedActions.onChooseModel : null,
    onChooseAnotherHost: markedActions.onChooseAnotherHost,
    onChangeShape: markedActions.onChangeShape,
  };
}

/** Every model recovery opens the picker on the models a sandbox can run. */
const MODEL_CHOICE = {
  kind: "model",
  harnessId: "traycer",
} satisfies OpeningChoice;

interface MarkedGiveBackActions {
  readonly onChangeShape: () => void;
  readonly onChooseAnotherHost: () => void;
  readonly onChooseModel: () => void;
}

/**
 * A marked send's line actions that give its message back, as legacy's do,
 * to its Start-page draft through main: Change shape keeps the sandbox it
 * asked for and opens the shape sheet on it; Choose another host keeps no
 * sandbox; Choose model keeps the sandbox as Cancel would and opens the
 * picker. Each opens the draft, where legacy opens the task composer. A send
 * with an opening in this window leaves both to its tile.
 */
function markedGiveBackActions(input: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
  readonly namedHostId: string | null;
  readonly stage: StagedSandbox;
  readonly rowState: HostSandboxState | null;
  readonly router: KeybindingRouter | null;
  readonly startPageKey: string;
}): MarkedGiveBackActions {
  const { send, tabId, namedHostId, stage, rowState, router, startPageKey } =
    input;
  const accountId = send.userId;
  const returnedDraftId = pendingSandboxRecoveryDraftId(send.id);
  const current = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === accountId;
  const giveBack = (
    destination: ReturnedSandbox | null,
    choice: OpeningChoice,
    opened: () => void,
  ): void => {
    const inOpening = noteOpeningPressed(send, tabId, choice);
    void endMarkedPendingSandboxSend(
      send.id,
      { ended: null, destination },
      current,
    ).then(
      (end) => {
        if (end === "held") {
          pressEndedNothing(send.id);
          if (
            Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
          )
            toast.error("Couldn't give this message back.");
          return;
        }
        // Recorded: the return's driver finishes it, and no draft holds the
        // message yet.
        if (end === "recorded" || inOpening) return;
        openMarkedReturnedDraft(send.id, router);
        opened();
      },
      () => undefined,
    );
  };
  return {
    onChangeShape: () => {
      const { target } = stage;
      const destination = { target, clientRequestId: null };
      giveBack(destination, { kind: "shape", target }, () =>
        whenStartPageStaged(startPageKey, returnedDraftId, stage.target, () =>
          openStagedShapeSheet(startPageKey),
        ),
      );
    },
    onChooseAnotherHost: () =>
      giveBack(null, { kind: "host", hostId: namedHostId }, () => undefined),
    onChooseModel: () => {
      const pick = returnedSandboxPick(send, stage, rowState);
      giveBack(returnedDestination(pick), MODEL_CHOICE, () =>
        whenStartPagePicker(startPageKey, returnedDraftId),
      );
    },
  };
}

function PendingSendItem(props: {
  readonly id: string;
  readonly tabId: string;
}): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const unconfirmed = useUnconfirmedMarkedSend(send);
  if (send === null || unconfirmed) return null;
  return (
    <div
      className="flex w-full flex-col gap-2"
      data-testid="pending-sandbox-send"
    >
      <PendingSendState send={send} tabId={props.tabId} place="strip" />
      <PendingSendMessage send={send} />
    </div>
  );
}

/** Where a held send's state is drawn: above its task's canvas, or in its chat. */
type PendingSendPlace = "strip" | "chat";

/** Before the sandbox's start is known, the strip says nothing. */
function startUnknownLine(place: PendingSendPlace): ReactNode {
  return place === "chat" ? <SandboxStartUnknownLine /> : null;
}

/**
 * A held send's state and its buttons without its message, for the chat that
 * draws the message itself. A state the strip says nothing of says here that
 * the sandbox is starting.
 */
export function PendingSendStatus(props: {
  readonly id: string;
  readonly tabId: string;
  /** Its send is gone, and its message not yet in the draft it goes back to. */
  readonly returning: boolean;
}): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const unconfirmed = useUnconfirmedMarkedSend(send);
  const stage = useStagedSandbox(pendingSendSurfaceKey(props.id));
  if (props.returning)
    return <MessageReturnLine failed={false} onTryAgain={undefined} />;
  // Delivered, it has nothing left to say: the chat's own tile is about to
  // take this one's place.
  if (send === null || send.delivery !== null) return null;
  const notBegun =
    send.returnRequested === undefined &&
    stage?.phase === "staged" &&
    stage.failure === null;
  if (unconfirmed || notBegun) return <SandboxStartUnknownLine />;
  return <PendingSendState send={send} tabId={props.tabId} place="chat" />;
}

/**
 * An unconfirmed marked send its landing left is settled by its task lookup
 * alone: its task may hold the message already, so it offers no give-back,
 * Stop or change.
 */
function useUnconfirmedMarkedSend(send: PendingSandboxSend | null): boolean {
  const landing = useSyncExternalStore(
    subscribePendingSandboxLandings,
    () => send !== null && pendingSandboxLandingInFlight(send.id),
  );
  return (
    send !== null &&
    !landing &&
    Object.hasOwn(send, "landingSource") &&
    !send.epicConfirmed &&
    (send.dispatch ?? null) === null &&
    send.returnRequested === undefined
  );
}

function PendingSendState(props: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
  readonly place: PendingSendPlace;
}): ReactNode {
  const { send, tabId, place } = props;
  if (send.returnRequested !== undefined)
    return <PendingMessageReturnItem send={send} />;
  const dispatch = send.dispatch ?? null;
  if (dispatch === null)
    return <PendingStagedSendItem send={send} tabId={tabId} place={place} />;
  return (
    <PendingDispatchItem
      id={send.id}
      userId={send.userId}
      dispatch={dispatch}
      tabId={tabId}
      place={place}
    />
  );
}

function PendingMessageReturnItem(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  const { send } = props;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // As it was decided when it began, sandbox and all.
  const giveBack = useCallback(
    () => resumePendingSandboxMessageReturn(send.id),
    [send.id],
  );
  useEffect(() => {
    let disposed = false;
    void giveBack().then(
      () => {
        if (
          !disposed &&
          Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
        )
          setFailed(true);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
    };
  }, [attempt, giveBack, send.id]);
  return (
    <MessageReturnLine
      failed={failed}
      onTryAgain={() => {
        setFailed(false);
        setAttempt((value) => value + 1);
      }}
    />
  );
}

/** A message on its way back to a draft, and once that `failed`, the way to ask again. */
function MessageReturnLine(props: {
  readonly failed: boolean;
  readonly onTryAgain: (() => void) | undefined;
}): ReactNode {
  const { failed, onTryAgain } = props;
  return (
    <div className="flex w-full min-w-0 items-center gap-3 text-ui-xs text-muted-foreground">
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-2 wrap-anywhere">
        {failed ? (
          <AlertCircle
            aria-hidden
            className="size-3.5 shrink-0 text-destructive"
          />
        ) : (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        )}
        <p role="status" className="m-0 text-foreground/85">
          {failed
            ? "Couldn't return your message. It is still kept here."
            : "Returning your message…"}
        </p>
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          aria-busy={!failed}
          disabled={!failed}
          onClick={onTryAgain}
        >
          Cancel the message
        </Button>
      </div>
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
    </div>
  );
}

/**
 * A Retry aimed at a sandbox proved gone could only repeat the not-found: the
 * line offers none, and a request published before the proof runs nothing.
 */
function retryAimsAtGoneSandbox(
  action: PendingStageRetryAction,
  stage: StagedSandbox,
): boolean {
  return (
    (action === "retry-stage" || action === "retry-creation") &&
    stagedSandboxProvedGone(stage.failure)
  );
}

/**
 * Whether a request is still this stage's to run. One whose payer cannot be
 * read runs nothing, since its Retry may create again.
 */
function retryStillAsked(
  retry: PendingStageRetryRequest,
  send: PendingSandboxSend,
  stage: StagedSandbox,
): boolean {
  return (
    retry.userId === send.userId &&
    retry.clientRequestId === stage.clientRequestId &&
    retry.id !== stage.retryHandledId &&
    (retry.pressedAccount === undefined ||
      accountContextSchema.safeParse(retry.pressedAccount).success)
  );
}

/** Manual stage retries preserve the captured failure until the runner has read it. */
function executePendingStageRetry(
  { send, stage, action, pressedAccount }: PendingStageObservation,
  runner: StagedSandboxRunner,
): void {
  const surfaceKey = pendingSendSurfaceKey(send.id);
  let fresh = false;
  if (action === "retry-creation") fresh = true;
  else if (action === "retry-stage") fresh = stagedCreateNeedsFreshKey(stage);
  if (fresh && pressedAccount !== undefined)
    useStagedSandboxStore.getState().report(surfaceKey, { pressedAccount });
  runner(surfaceKey, fresh, {
    taskId: send.epicId,
    resume: false,
  });
}

/** A queued strip publishes intent; only the owning window runs stage or host effects. */
function usePendingStagedSendRetry(
  send: PendingSandboxSend,
  runner: StagedSandboxRunner,
): (action: PendingStageRetryAction) => void {
  return useCallback(
    (action: PendingStageRetryAction) => {
      const surfaceKey = pendingSendSurfaceKey(send.id);
      const current = readStagedSandbox(surfaceKey);
      const { sends } = usePendingSandboxSendStore.getState();
      if (
        current === null ||
        !Object.hasOwn(sends, send.id) ||
        retryAimsAtGoneSandbox(action, current)
      )
        return;
      // A marked send's owner takes a stage Retry as legacy's does; every
      // write it makes to the record goes through main.
      const marked = Object.hasOwn(sends[send.id], "landingSource");
      const publish =
        action === "send-again" || !ownsPendingSandboxSend(send.id);
      const environment: PendingSendFacts = {
        ...UNKNOWN_PENDING_SEND_FACTS,
        retryAction: action,
        settingsReady: true,
        stageStatus: current.phase,
        stageGone: stagedSandboxProvedGone(current.failure),
        wakeInFlight: stagedRunActive(surfaceKey),
      };
      const plan = transitionPendingSend(
        pendingSendState(sends[send.id], stageBlocker(current)),
        publish ? "request-retry" : PENDING_STAGE_RETRY_EVENTS[action],
        marked
          ? markedPendingSendFacts(send.id, environment, "served")
          : pendingSandboxSendFacts(send.id, environment),
      );
      if (plan.effects.includes("request-retry")) {
        void useStagedSandboxStore
          .getState()
          .requestRetry(surfaceKey, send.userId, action)
          .then((id) => {
            if (id === null) toast.error("Couldn't retry this message.");
          });
      }
      executePendingStageDecision(
        {
          send: sends[send.id],
          stage: current,
          action,
          manualRetry: true,
          pressedAccount: pressedCreateAccount(current),
          decision: plan,
          rowState: null,
        },
        runner,
      );
    },
    [send, runner],
  );
}

/** The Stop's durable intent and its stage line; `false` when the intent was not held. */
function holdPendingStopIntent(id: string): boolean {
  const send = readPendingSandboxSend(id);
  // A marked send's Stop intent is recorded by main.
  const held =
    send !== null && Object.hasOwn(send, "landingSource")
      ? holdMarkedPendingStop(id)
      : usePendingSandboxSendStore.getState().holdStop(id);
  if (!held) return false;
  try {
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(id), {
      failure: { kind: "settings", code: STOP_INTENT_CODE },
    });
  } catch {
    // The pending record already holds the durable intent. A failed stage
    // projection cannot veto the authorized Stop or erase its observer.
  }
  return true;
}

/** Stop holds the unsent copy until the mutation or a fresh row proves rest. */
async function stopPendingSend(
  id: string,
  stop: () => Promise<SandboxVerbOutcome>,
  requested: () => void,
  refresh: () => Promise<unknown>,
): Promise<void> {
  const plan = pendingStopDecision(id, "stop", "unknown", null);
  if (plan?.effects.includes("hold-stop") && !holdPendingStopIntent(id)) return;
  if (!plan?.effects.includes("stop-host")) {
    if (plan?.effects.includes("remove")) {
      requested();
      returnStoppedPendingSend(id, null);
    }
    return;
  }
  const boundary =
    usePendingSandboxSendStore.getState().sends[id]?.stopRequestedAt ?? null;
  const originalSend = usePendingSandboxSendStore.getState().sends[id];
  const originalStage =
    readStagedSandbox(pendingSendSurfaceKey(id)) ?? originalSend.stopStage;
  requested();
  void refresh();
  stopsInFlight.set(id, { returned: false });
  try {
    const outcome = await stop();
    observePendingStopResult(originalSend, originalStage, boundary, outcome);
  } catch {
    const failed = pendingStopDecision(id, "stop-failed", "unknown", boundary);
    if (failed?.outcome === "applied") {
      pressEndedNothing(id);
      // Retain the failure on the existing stage across a new mutation observer.
      useStagedSandboxStore.getState().report(pendingSendSurfaceKey(id), {
        failure: { kind: "settings", code: STOP_FAILED_CODE },
      });
    }
  } finally {
    stopsInFlight.delete(id);
  }
}

/** A stop completion either gives back the held copy or points at task-loss recovery. */
function observePendingStopResult(
  originalSend: PendingSandboxSend,
  originalStage: StagedSandbox | undefined,
  boundary: number | null,
  outcome: SandboxVerbOutcome,
): void {
  const id = originalSend.id;
  const host = stoppedHostObservation(outcome);
  const rowState = outcome.kind === "settled" ? outcome.state : null;
  const settled = pendingStopDecision(id, "stop-result", host, boundary);
  if (settled?.effects.includes("remove"))
    returnStoppedPendingSend(id, rowState);
  else if (
    settled === null &&
    stopsInFlight.get(id)?.returned !== true &&
    host === "resting" &&
    originalStage !== undefined &&
    originalSend.userId === (useAuthStore.getState().profile?.userId ?? null)
  ) {
    // Task deletion may already have recovered and removed the pending send.
    // Point at that saved draft; never recreate or return its message twice.
    const draftId = pendingSandboxRecoveryDraftId(id);
    if (
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === draftId)
    ) {
      recordStopReceipt(
        originalSend,
        originalStage,
        { kind: "landing-draft", draftId },
        rowState,
      );
    }
  }
}

/** A moving or non-resting verb answer proves no completed Stop. */
function stoppedHostObservation(
  outcome: SandboxVerbOutcome,
): PendingSendFacts["host"] {
  if (outcome.kind === "gone") return "ended";
  if (
    outcome.kind === "settled" &&
    (outcome.state === "stopped" || outcome.state === "suspended")
  )
    return "resting";
  return "unknown";
}

/** Every completion rechecks the current record and the original account. */
function pendingStopDecision(
  id: string,
  event: PendingSendEvent,
  host: PendingSendFacts["host"],
  boundary: number | null,
): PendingSendTransition | null {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return null;
  const stage =
    readStagedSandbox(pendingSendSurfaceKey(id)) ?? sends[id].stopStage;
  return transitionPendingSend(
    pendingSendState(
      sends[id],
      stageBlocker(readStagedSandbox(pendingSendSurfaceKey(id))),
    ),
    event,
    pendingSendFactsFor(sends[id], {
      ...UNKNOWN_PENDING_SEND_FACTS,
      host,
      observation:
        event === "stop"
          ? { kind: "none" }
          : { kind: "stop-result", requestedAt: boundary },
      sandboxKnown: (stage?.createdSandboxId ?? null) !== null,
      inFlight: stopsInFlight.has(id),
    }),
  );
}

/** The existing failure projection retains a Stop failure across observer replacement. */
function isStopFailure(failure: StagedSandboxFailure | null): boolean {
  return failure?.kind === "settings" && failure.code === STOP_FAILED_CODE;
}

/**
 * How far a Stop is. Its answer can come while the sandbox is still stopping,
 * which the list says from then on; without either, nobody answered it.
 */
function stopProgress(stop: {
  readonly asking: boolean;
  readonly failed: boolean;
  readonly rowState: HostSandboxState | null;
}): { readonly pending: boolean; readonly failed: boolean } {
  const { asking, failed, rowState } = stop;
  return { pending: asking || (rowState === "stopping" && !failed), failed };
}

function PendingStopLine(props: {
  readonly name: string;
  readonly sandboxId: string;
  readonly configuration: StageConfiguration;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly canWithdraw: boolean;
  readonly place: PendingSendPlace;
  readonly stop: () => void;
}): ReactNode {
  const operation = useSandboxOperation(props.sandboxId);
  const failure =
    operation?.kind === "failed" && operation.verb === "stop" && !props.pending
      ? operation
      : null;
  const showError = failure !== null || (props.failed && !props.pending);
  const headerText = pendingStopHeaderText(
    props.name,
    failure !== null,
    props.failed,
    props.pending,
  );
  return (
    <div
      data-testid="sandbox-setup-line"
      className="flex w-full min-w-0 flex-col gap-1"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-ui-xs text-muted-foreground wrap-anywhere"
        >
          {showError ? (
            <AlertCircle
              aria-hidden
              className="size-3.5 shrink-0 text-destructive"
            />
          ) : (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          )}
          <span className="text-foreground/85">{headerText}</span>
        </div>
        <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      </div>
      {/* The chat's card is only for what there is to press. */}
      {props.place === "chat" && props.pending ? null : (
        // muted-fill-ok: the line renders on the chat canvas, not a raised surface
        <div className="mx-auto flex w-full min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3 text-ui-xs text-muted-foreground wrap-anywhere">
          {failure !== null ? (
            <SandboxOperationFailure
              sandboxId={props.sandboxId}
              name={props.name}
              configuration={props.configuration}
              operation={failure}
              busy={props.pending}
              onDetails={() => requestSandboxPage(props.sandboxId, null)}
              onRetry={props.canWithdraw ? props.stop : null}
            />
          ) : (
            <PendingStopFallback
              sandboxId={props.sandboxId}
              pending={props.pending}
              failed={props.failed}
              canWithdraw={props.canWithdraw}
              stop={props.stop}
            />
          )}
        </div>
      )}
    </div>
  );
}

function pendingStopHeaderText(
  name: string,
  hasOperationFailure: boolean,
  failed: boolean,
  pending: boolean,
): string {
  if (hasOperationFailure) return name;
  if (!failed || pending) return stoppingSandboxLine(name);
  return `${couldntStopLine(name)} · ${sandboxSupportReference("stop")}`;
}

/** A held Stop stays readable while its outcome is pending or no longer cached. */
function PendingStopFallback(props: {
  readonly sandboxId: string;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly canWithdraw: boolean;
  readonly stop: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap gap-2">
      {props.canWithdraw ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          data-testid="sandbox-setup-stop"
          disabled={props.pending}
          onClick={props.stop}
        >
          {props.pending ? STOP : RETRY}
        </Button>
      ) : null}
      {props.failed && !props.pending ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() => requestSandboxPage(props.sandboxId, null)}
        >
          {DETAILS}
        </Button>
      ) : null}
    </div>
  );
}

type PendingLineRemedies = Pick<
  SandboxSetupLineActions,
  "onChooseModel" | "onChooseAnotherHost" | "chooseAnotherHostLabel"
>;

/**
 * A message to an existing chat is handed back to that chat's composer first:
 * "Choose a model" opens its picker, and "Choose
 * another host" the chat's clone flow, which carries the message to the clone
 * unsent. A message the composer could not take went to Drafts instead, and
 * nothing is carried. Every other request takes `otherwise`.
 */
function pendingMessageRemedies(
  send: PendingSandboxSend,
  otherwise: PendingLineRemedies,
): PendingLineRemedies {
  const request = send.request;
  if (request.kind !== "message") return otherwise;
  return {
    onChooseModel: () => {
      void returnPendingSandboxMessage(send.id, false, true).then(
        (returned) => {
          if (returned.kind === "chat" && returned.chatId === request.chatId) {
            openActiveModelPickerForHarness(
              "traycer",
              chatModelPickerSurfaceKey({
                epicId: send.epicId,
                chatId: returned.chatId,
              }),
            );
          }
        },
        () => undefined,
      );
    },
    onChooseAnotherHost: () => {
      // Another host is the person's choice: a draft keeps no sandbox.
      void returnPendingSandboxMessage(send.id, false, false).then(
        (returned) => {
          if (returned.kind === "chat") openChatClone(request.chatId);
        },
        () => undefined,
      );
    },
    chooseAnotherHostLabel: CHOOSE_ANOTHER_HOST,
  };
}

/**
 * What the line calls giving the send back with no sandbox, named for the host
 * of the composer that shows it: its task's, or the Start Page's when the
 * message goes to Drafts. A sandbox staged there stays staged, so that
 * composer's chip will not show its host. `hostId` is the host it names.
 */
function usePendingGiveBackHost(
  send: PendingSandboxSend,
  taskDraftOccupied: boolean,
): { readonly label: string; readonly hostId: string | null } {
  const taskKey = newConversationSurfaceKey(send.epicId);
  const startPageKey = useComposerSurfaceHostKey();
  const taskPin = useNewBotHostChoice(send.epicId);
  const startPagePin = useComposerSurfaceHostPin();
  const toDrafts =
    !send.epicConfirmed || (send.request.kind === "chat" && taskDraftOccupied);
  const destinationStage = useStagedSandbox(toDrafts ? startPageKey : taskKey);
  const destinationPin = toDrafts ? startPagePin : taskPin;
  const hostId =
    destinationStage === null ? destinationPin.resolvedHostId : null;
  const name = useStageFallbackHostName(hostId);
  return {
    label: stageFallbackHostLine(name),
    hostId: name === null ? null : hostId,
  };
}

/** Model recovery needs an undispatched message and an empty destination draft. */
function pendingSandboxModelRecovery(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly tabId: string;
  readonly canWithdraw: boolean;
  readonly draftOccupied: boolean;
  readonly pick: ReturnedSandboxPick;
}): (() => void) | null {
  if (
    input.send.request.kind !== "chat" ||
    !input.send.epicConfirmed ||
    input.send.ended === true ||
    !input.canWithdraw ||
    input.draftOccupied
  )
    return null;
  return () => {
    endSendBackToComposer({
      send: input.send,
      stage: input.stage,
      tabId: input.tabId,
      restage: false,
      pick: input.pick,
      namedHostId: null,
      modelPickerHarnessId: "traycer",
    });
  };
}

function PendingStagedSendItem(props: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
  readonly place: PendingSendPlace;
}): ReactNode {
  const { send, place } = props;
  const withdrawal = usePendingSendWithdrawal(send.id);
  const canWithdraw = withdrawal.legacy;
  const marked = Object.hasOwn(send, "landingSource");
  const router = use(CommandPaletteRouterContext);
  const startPageKey = useComposerSurfaceHostKey();
  const taskDraftOccupied = useNewConversationModalStore((state) =>
    isNewConversationDraftOccupied(
      state.draftPatchesByEpicId[send.epicId],
      send.userId,
    ),
  );
  const giveBackHost = usePendingGiveBackHost(send, taskDraftOccupied);
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const observedStage = useStagedSandbox(surfaceKey);
  const stage = observedStage ?? send.stopStage ?? null;
  const attention = useRef<StopAttention | null>(null);
  useEffect(
    () => () => {
      if (stopAttention.get(send.id) === attention.current)
        stopAttention.delete(send.id);
    },
    [send.id, send.userId],
  );
  const facts = useSetupLineFacts(stage, send.request.kind === "terminal");
  // A cancelled wait ends its send only while this item still shows the start
  // the press acted on: a late answer must not end a newer one.
  const mounted = useLiveFlag(true);
  const runner = useStagedSandboxRunner();
  const retrySend = usePendingStagedSendRetry(send, runner);
  const sandboxId = stage?.createdSandboxId ?? "";
  const verb = useSandboxVerb(sandboxId);
  const activeVerbs = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.verb(sandboxId),
  });
  const queryClient = useQueryClient();
  const sandboxList = useSandboxList();
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const epicId = send.epicId;
  const run = useCallback(
    (fresh: boolean): void => {
      const { sends } = usePendingSandboxSendStore.getState();
      if (!Object.hasOwn(sends, send.id)) return;
      const current = readStagedSandbox(surfaceKey);
      let event: PendingSendEvent = "observe";
      if (current?.failure !== null && current?.failure !== undefined)
        event = "retry";
      if (current?.failure?.kind === "settings") event = "settings-repaired";
      const plan = transitionPendingSend(
        pendingSendState(sends[send.id], stageBlocker(current)),
        event,
        pendingSendFactsFor(sends[send.id], {
          ...UNKNOWN_PENDING_SEND_FACTS,
          settingsReady: true,
          stageStatus: current?.phase ?? "missing",
          wakeInFlight: stagedRunActive(surfaceKey),
        }),
      );
      if (
        event === "settings-repaired" &&
        plan.outcome === "applied" &&
        plan.state.blocker !== "stop"
      )
        useStagedSandboxStore.getState().report(surfaceKey, { failure: null });
      if (!plan.effects.includes("run-stage")) return;
      runner(surfaceKey, fresh, {
        taskId: epicId,
        resume: false,
      });
    },
    [epicId, runner, send.id, surfaceKey],
  );
  const terminal = useMemo(
    () => ({
      epicId,
      open: (
        target: TerminalLaunchTarget,
        provenance: NestedFocusProvenance,
      ) => {
        return placePendingSandboxTerminalTile(
          { ...target, epicId },
          send.id,
          (ref) => {
            const { placement } = openTileReportingPlacement(
              tileIntent(ref, { tabId: props.tabId }, "explicit", "direct_ui"),
              provenance,
            );
            return (
              placement.kind === "created" ||
              placement.kind === "focused-existing"
            );
          },
        );
      },
    }),
    [epicId, openTileReportingPlacement, send.id, props.tabId],
  );
  const newHost = useNewHostActions(
    surfaceKey,
    stage?.createdHostId ?? null,
    terminal,
    run,
  );
  useOpenTerminalWhenUp(send, stage, props.tabId, newHost.onOpenTerminal);
  if (stage === null || facts === null) return startUnknownLine(place);
  const rowState =
    sandboxList.data?.sandboxes.find((row) => row.id === stage.createdSandboxId)
      ?.state ?? null;
  const backToComposer = (
    restage: boolean,
    pick: ReturnedSandboxPick | null,
  ): ReturnedPendingSandboxSend => {
    return endSendBackToComposer({
      send,
      stage,
      tabId: props.tabId,
      restage,
      pick,
      namedHostId: giveBackHost.hostId,
    });
  };
  const stop = (): void => {
    void stopPendingSend(
      send.id,
      () => verb.mutateAsync("stop"),
      () => {
        attention.current = {
          userId: send.userId,
          // Back in this task's composer, still on its sandbox: its send
          // wakes it again.
          giveBack: (rowState) =>
            backToComposer(false, returnedSandboxPick(send, stage, rowState)),
        };
        stopAttention.set(send.id, attention.current);
        noteOpeningPressed(send, props.tabId, null);
      },
      () =>
        withListTrigger(queryClient, "sandbox-query:mutation", () =>
          sandboxList.refetch({ cancelRefetch: false }),
        ),
    );
  };
  const name =
    stage.target.name.length > 0
      ? stage.target.name
      : stagedSandboxFallbackName(send.text);
  const chooseModel = pendingSandboxModelRecovery({
    send,
    stage,
    tabId: props.tabId,
    canWithdraw,
    draftOccupied: taskDraftOccupied,
    pick: returnedSandboxPick(send, stage, rowState),
  });
  const giveBacks = stagedSendGiveBacks({
    send,
    withdrawal,
    markedActions: () =>
      markedGiveBackActions({
        send,
        tabId: props.tabId,
        namedHostId: giveBackHost.hostId,
        stage,
        rowState,
        router,
        startPageKey,
      }),
    chooseModel,
    backToComposer,
  });
  const lineRemedies = pendingMessageRemedies(send, {
    onChooseModel: giveBacks.onChooseModel,
    onChooseAnotherHost: giveBacks.onChooseAnotherHost,
    chooseAnotherHostLabel: giveBackHost.label,
  });
  const cancelSend = (): void => {
    if (marked) {
      cancelMarkedPendingSend(send, props.tabId);
      return;
    }
    if (send.request.kind === "message") {
      void returnPendingSandboxMessage(send.id, false, true).catch(
        () => undefined,
      );
      return;
    }
    const returned = backToComposer(
      false,
      returnedSandboxPick(send, stage, rowState),
    );
    afterSandboxReturn(send.id, returned, (completed) =>
      recordCancelledSandboxSend(send, completed),
    );
  };
  if (pendingSendState(send, stageBlocker(stage)).blocker === "stop")
    return (
      <PendingStopLine
        name={name}
        sandboxId={sandboxId}
        configuration={stage.target.configuration}
        {...stopProgress({
          asking: verb.isPending || activeVerbs > 0,
          failed: verb.error !== null || isStopFailure(stage.failure),
          rowState,
        })}
        canWithdraw={giveBacks.canWithdraw}
        place={place}
        stop={stop}
      />
    );
  return (
    <PendingSendSetupLine
      request={send.request}
      harnessId={send.settings.harnessId}
      withdrawalAllowed={giveBacks.canWithdraw}
      waitCancelWithdraws={place === "chat"}
      stage={stage}
      name={name}
      facts={facts}
      actions={{
        onKeepWaiting: () => retrySend("keep-waiting"),
        onCancel: cancelSend,
        onWaitCancelled: stagedWaitWithdrawal(
          surfaceKey,
          stage,
          facts.capacityWaitSummary,
          () => {
            // An opening is kept with its tile gone, as Stop's press is.
            const opening = readOpeningSend(pendingSandboxSendChatId(send.id));
            if (mounted() || opening !== null) cancelSend();
          },
        ),
        onChooseAnotherHost: lineRemedies.onChooseAnotherHost,
        chooseAnotherHostLabel: lineRemedies.chooseAnotherHostLabel,
        onRetryCreation: () => retrySend("retry-creation"),
        onRetry: () => retrySend("retry-stage"),
        onSendAgain: () => retrySend("send-again"),
        onChangeShape: giveBacks.onChangeShape,
        onRetryApplying: newHost.onRetryApplying,
        onRepairSetup: newHost.onRepairSetup,
        repairSetupPending: newHost.repairSetupPending,
        applyingPending: newHost.applyingPending,
        applyingError: newHost.applyingError,
        onStop: stop,
        onOpenTerminal: pendingTerminalButtonAction(
          send,
          stage,
          newHost.onOpenTerminal,
        ),
        onChooseModel: lineRemedies.onChooseModel,
      }}
    />
  );
}

function PendingSendMessage(props: {
  readonly send: PendingSandboxSend;
}): ReactNode {
  if (
    props.send.request.kind !== "chat" &&
    props.send.request.kind !== "message"
  )
    return null;
  return <PendingSandboxMessage text={props.send.text} />;
}

/** An existing chat keeps its binding, so its message changes no shape. */
function PendingSendSetupLine(props: {
  readonly request: PendingSandboxSendRequest;
  readonly harnessId: GuiHarnessId;
  readonly stage: StagedSandbox;
  readonly name: string;
  readonly facts: SandboxSetupLineFacts;
  readonly withdrawalAllowed: boolean;
  readonly waitCancelWithdraws: boolean;
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { request, actions, ...line } = props;
  const captureNeedsUpdate = usePendingCaptureNeedsHostUpdate({
    hostId: line.stage.createdHostId,
    initialMessage: request.kind === "chat" ? request : null,
  });
  return (
    <SandboxSetupLine
      {...line}
      actions={
        request.kind === "message"
          ? { ...actions, onChangeShape: null }
          : actions
      }
      notSentMessage={captureNeedsUpdate ? CAPTURE_HOST_UPDATE_LINE : undefined}
    />
  );
}

function pendingTerminalButtonAction(
  send: PendingSandboxSend,
  stage: StagedSandbox,
  open: ((provenance: NestedFocusProvenance) => boolean) | null,
): (() => void) | null {
  if (open === null || send.request.kind !== "terminal")
    return terminalOpenButtonAction(open);
  const surfaceKey = pendingSendSurfaceKey(send.id);
  return () => {
    if (!open("user")) return;
    // Opening marks the stage in use, so compare its target after placement.
    const live = readStagedSandbox(surfaceKey);
    if (
      live !== null &&
      sameHandoffTarget(live, stage) &&
      readPendingSandboxSend(send.id) === send
    )
      completePendingSandboxTerminal(send.id);
  };
}

/** A visible terminal ask holds its original-account ownership and repairs legacy intent. */
function usePendingTerminalOwnership(
  sendId: string | null,
  userId: string | null,
  surfaceKey: string,
): boolean {
  const [owned, setOwned] = useState(false);
  useEffect(() => {
    if (sendId === null) return;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(sendId);
    void ownership.ready.then((granted) => {
      if (disposed || !granted) return;
      if ((useAuthStore.getState().profile?.userId ?? null) !== userId) return;
      // A historical terminal record can predate the stage's intent flag.
      // Restore it before the row watcher can wake its resting sandbox.
      const current = readStagedSandbox(surfaceKey);
      if (current !== null && !current.openTerminal) {
        useStagedSandboxStore.getState().report(surfaceKey, {
          openTerminal: true,
        });
      }
      setOwned(true);
    });
    return () => {
      disposed = true;
      ownership.release();
    };
  }, [sendId, surfaceKey, userId]);
  return owned;
}

/** Observe and poll a terminal's sandbox before handoff, including a held Stop. */
function usePendingTerminalSandbox(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  owned: boolean,
): {
  readonly ready: boolean;
  readonly confirmedStart: () => ConfirmedClaim | null;
  readonly environment: PendingSendFacts;
} {
  const sendId = send?.request.kind === "terminal" ? send.id : null;
  const surfaceKey = sendId === null ? "" : pendingSendSurfaceKey(sendId);
  const sandboxId = stage?.createdSandboxId ?? null;
  const watching =
    owned &&
    sendId !== null &&
    send?.epicConfirmed === true &&
    sandboxId !== null;
  const sandboxRow = useWatchedSandboxRow(
    watching ? sandboxId : null,
    surfaceKey,
    send,
  );
  const refetchSandboxes = sandboxRow.refetch;
  useEffect(() => {
    if (!watching) return;
    return startVisibleInterval({
      tick: () => {
        void refetchSandboxes();
      },
      intervalMs: READINESS_POLL_MS,
      fireOnShow: true,
    });
  }, [refetchSandboxes, watching]);
  // An endpoint alone cannot open a terminal. The row and handoff must agree.
  return {
    ready: watching && stage?.phase === "handoff" && sandboxRow.ready,
    environment: sandboxRow.environment,
    confirmedStart: sandboxRow.confirmedStart,
  };
}

function isCurrentHandoff(
  surfaceKey: string,
  stage: StagedSandbox | null,
): boolean {
  const live = readStagedSandbox(surfaceKey);
  return (
    stage?.phase === "handoff" &&
    live?.phase === "handoff" &&
    sameHandoffTarget(live, stage)
  );
}

/**
 * `Open terminal instead`: the terminal opens here once the sandbox is up,
 * and the send ends with it.
 */
function useOpenTerminalWhenUp(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  tabId: string,
  openTerminal: ((provenance: NestedFocusProvenance) => boolean) | null,
): void {
  const sendId = send?.request.kind === "terminal" ? send.id : null;
  const userId = send?.userId ?? null;
  const surfaceKey = sendId === null ? "" : pendingSendSurfaceKey(sendId);
  const owned = usePendingTerminalOwnership(sendId, userId, surfaceKey);
  const { ready, environment, confirmedStart } = usePendingTerminalSandbox(
    send,
    stage,
    owned,
  );
  const rejected = useRef<string | null>(null);
  const terminalReady = ready && openTerminal !== null;
  useEffect(() => {
    if (!terminalReady || sendId === null || stage === null) return;
    const confirmed = confirmedStart();
    if (confirmed === null) return;
    const { sends } = usePendingSandboxSendStore.getState();
    if (!Object.hasOwn(sends, sendId)) return;
    const current = sends[sendId];
    if (!isCurrentHandoff(surfaceKey, stage)) return;
    const decision = transitionPendingSend(
      pendingSendState(current, stageBlocker(stage)),
      "observe",
      pendingSandboxSendFacts(sendId, {
        ...environment,
        clientReady: true,
        stageStatus: "handoff",
        stageCurrent: true,
      }),
    );
    if (!decision.effects.includes("open-terminal")) return;
    // A rejected placement waits for another read or admission. Publishing
    // the registration already used by this render is neither.
    const attempt = JSON.stringify([
      current.userId,
      sendId,
      tabId,
      stage.clientRequestId,
      stage.createdSandboxId,
      stage.createdHostId,
      confirmed.episode,
      confirmed.readSequence,
      environment.observation.kind === "list"
        ? environment.observation.sentAt
        : null,
    ]);
    if (rejected.current === attempt) return;
    if (!openTerminal("automatic")) {
      rejected.current = attempt;
      return;
    }
    if (isCurrentHandoff(surfaceKey, stage))
      completePendingSandboxTerminal(sendId);
  }, [
    stage,
    tabId,
    openTerminal,
    environment,
    confirmedStart,
    sendId,
    surfaceKey,
    terminalReady,
  ]);
}

interface SendBackToComposer {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly tabId: string;
  readonly restage: boolean;
  readonly pick: ReturnedSandboxPick | null;
  /** The host the button named, when it gives the sandbox up for one. */
  readonly namedHostId: string | null;
  readonly modelPickerHarnessId?: GuiHarnessId;
}

/** The control its opening's tile opens, as the task composer does. */
function openingChoice(input: SendBackToComposer): OpeningChoice | null {
  const { restage, stage, pick, modelPickerHarnessId } = input;
  if (restage) return { kind: "shape", target: stage.target };
  if (modelPickerHarnessId !== undefined)
    return { kind: "model", harnessId: modelPickerHarnessId };
  return pick === null ? { kind: "host", hostId: input.namedHostId } : null;
}

/**
 * Ends the send and puts the message back in this task's new-agent
 * composer, opened unnamed so its picker stays live. `pick` keeps it on the
 * sandbox the send was made on (a Stop's give-back, Cancel, a model
 * recovery), staged when it rests so the composer's Send wakes it again;
 * `null` leaves the person to pick a host. `restage` stages the same
 * sandbox's shape there, for a shape change. A fork has no message to put
 * back: it ends, and the chat it came from is where to fork again. A send
 * with an opening in this window opens no composer: its tile shows it.
 */
function endSendBackToComposer(
  input: SendBackToComposer,
): ReturnedPendingSandboxSend {
  const { send } = input;
  if (
    input.modelPickerHarnessId !== undefined &&
    isNewConversationDraftOccupied(
      useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId],
      send.userId,
    )
  )
    return { kind: "none" };
  const inOpening = noteOpeningPressed(send, input.tabId, openingChoice(input));
  const returned =
    input.pick === null
      ? returnPendingSandboxSend(send.id)
      : returnPendingSandboxSendToSandbox(send.id, input.pick);
  const refused = pressEndedNothing(send.id) && returned.kind === "none";
  // An opening finds its message in one draft only, which main can refuse.
  if (refused && readOpeningSend(pendingSandboxSendChatId(send.id)) !== null)
    toast.error("Couldn't give this message back.");
  if (inOpening) return returned;
  if (
    returned.kind !== "task" &&
    Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
  )
    return returned;
  // A task that never came to be: its start-task draft holds the message.
  if (
    send.request.kind === "message" ||
    send.request.kind === "fork" ||
    returned.kind === "landing-draft"
  ) {
    return returned;
  }
  if (input.restage) {
    const key = newConversationSurfaceKey(send.epicId);
    useStagedSandboxStore.getState().stage(key, input.stage.target);
    openStagedShapeSheet(key);
  }
  useNewConversationModalOpenStore.getState().open({
    epicId: send.epicId,
    tabId: input.tabId,
    placement: returned.kind === "task" ? returned.placement : null,
    parentId: returned.kind === "task" ? returned.parentId : null,
    // Unnamed: a named host stages nothing, and refuses to send while it rests.
    hostId: null,
    modelPickerHarnessId: input.modelPickerHarnessId,
    box: crypto.randomUUID(),
  });
  return returned;
}

/**
 * The settled setup line above an agent whose first message waited for its
 * sandbox: `Sandbox ready · name · 24 s`, its expansion the sandbox's idle
 * rule. Nothing for any other agent.
 */
export function SandboxReadyLineForChat(props: {
  readonly chatId: string;
}): ReactNode {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const delivered = usePendingSandboxSendStore(
    (state) =>
      Object.values(state.sends).find(
        (send) =>
          send.userId === userId && send.delivery?.chatId === props.chatId,
      ) ?? null,
  );
  const sandboxId = delivered?.delivery?.sandboxId ?? null;
  const row = useSandboxRow("id", sandboxId, true);
  if (delivered === null || delivered.delivery === null) return null;
  return (
    <SandboxReadyLine
      name={row?.displayName ?? stagedSandboxFallbackName(delivered.text)}
      readySeconds={delivered.delivery.readySeconds}
      idleMinutes={row?.idleMinutes ?? null}
    />
  );
}
