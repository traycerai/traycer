import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import {
  isSandboxAtRest,
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  wakeVerbFor,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { UnconfirmedStartLine } from "@/components/sandboxes/unconfirmed-start-line";
import {
  restedWithoutEvidence,
  sandboxStartEvidence,
  wakeBaseline,
} from "@/lib/sandboxes/sandbox-start-evidence";
import { SandboxUnansweredError } from "@/hooks/sandboxes/sandbox-operation-request";
import { takeWakeResend } from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { useSandboxActionCheck } from "@/hooks/sandboxes/use-sandbox-action-check";
import { SandboxOutcomeLine } from "@/components/hosts/sandbox-operation-outcome";
import { watchWholeDrafts } from "@/lib/drafts/save-unsent-whole-draft";
import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import {
  acknowledgeMarkedWakeCheck,
  claimMarkedPendingDispatch,
  holdMarkedWake,
  markedDispatchRetryable,
  pendingDispatchInFlight,
  recordMarkedWakeFailure,
  recordObservedMarkedUncertainty,
  retryMarkedPendingDispatch,
  runMarkedPendingDispatch,
  runPendingDispatch,
} from "@/lib/sandboxes/pending-sandbox-dispatch";
import { appLogger } from "@/lib/logger";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { resolveAnnotationImageAtoms } from "@/lib/composer/annotation-image-atoms";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  settleDesktopChatDraftSend,
  trackDesktopChatDraftSend,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { SandboxRetryApplyingButton } from "@/components/sandboxes/sandbox-retry-applying-button";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { unnamedTeamCreditsRanOut } from "@/components/hosts/sandbox-card-model";
import {
  useComposerSurfaceHostKey,
  useComposerSurfaceHostPin,
} from "@/hooks/host/use-composer-surface-host-pin";
import { useSurfaceHostPinWithDefault } from "@/hooks/host/use-surface-host-pin";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useStageFallbackHostLine } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import {
  sandboxApplyingSettings,
  sandboxApplyFailed,
} from "@/lib/sandboxes/sandbox-settings-receipt";
import {
  sandboxSettingsFailureLine,
  sandboxSettingsEvidence,
  sandboxSettingsStepsLine,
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
import { useQueryClient } from "@tanstack/react-query";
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
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type {
  SandboxSummary,
  SandboxOperationEvidence,
} from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  PendingSandboxMessage,
  SandboxReadyLine,
  SandboxSetupLine,
  type SandboxSetupLineActions,
  type SandboxSetupLineFacts,
} from "@/components/composer/sandbox-setup-line";
import { RestedTaskMessageLine } from "@/components/sandboxes/rested-task-message-line";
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
  mintPendingSandboxTerminalTile,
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
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import {
  useSandboxList,
  useSandboxRecheck,
  sandboxListReadSentAt,
  sandboxListReadSequence,
  sandboxListReadBoundary,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  decodePendingSandboxObservation,
  wakeReadBoundary,
  type PendingSandboxObservation,
  type UnconfirmedWake,
} from "@/lib/sandboxes/pending-sandbox-observation";
import {
  useSandboxVerb,
  type SandboxVerbOutcome,
} from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useBillingUrlOf } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { useOpenLink } from "@/lib/links/open-link";
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";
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
import {
  startSandboxWake,
  type SandboxWakeAnswer,
} from "@/lib/sandboxes/sandbox-wake";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  chatOpencodeLine,
  isOpencodeFamilyHarness,
} from "@/lib/chat/opencode-line";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { openChatClone } from "@/lib/chats/chat-clone-registry";
import { openActiveModelPickerForHarness } from "@/lib/commands/active-model-picker-registry";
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
import { resolveSeededProfileId } from "@/lib/composer/resolve-seeded-profile-id";
import {
  removedProfilesForProvider,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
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
  landingGiveBackShape,
  returnMarkedPendingSandboxSend,
  stagedSandboxDestination,
  confirmExistingMarkedSend,
  dropSourcePresentMarkedSend,
  dropTakenSourceMarkedSend,
  markedSourceStillPresent,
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
  APPLYING_SETTINGS,
  CHOOSE_ANOTHER_HOST,
  WAITING_FOR_SANDBOX,
  sandboxOperationMessage,
  CHECK_AGAIN,
  stoppingSandboxLine,
  couldntStopLine,
  RETRY,
  STOP,
  DETAILS,
  teamCreditsRanOutLine,
} from "@/lib/sandboxes/sandbox-strings";
import { sandboxSupportReference } from "@traycer/protocol/host/sandbox-control";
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
  UNCHECKED_REPORT_CONTEXT,
} from "@/lib/bots-in-tasks/chat-powers";
import { CHAT_NOT_CHECKED_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import { AGENT_CHAT_NOTICE } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import {
  hostRunsOlderTraycer,
  OlderComputerError,
  olderComputerNotice,
} from "@/lib/bots-in-tasks/older-computer";
import { toastFromHostError } from "@/lib/host-error-toast";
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
  guestSetupReport,
  settleVerdict,
  stagedRunActive,
  stagedWakeRefusalMessage,
  wakeRefusalMessage,
} from "@/lib/sandboxes/staged-sandbox-run";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { notifySandboxDraftSaveFailed } from "@/lib/sandboxes/pending-stage-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  hasSavedApplyingStep,
  holdHandoffOwner,
  readStagedSandbox,
  stagedCreateKeySaved,
  stagedCreateNeedsFreshKey,
  stagedSandboxProvedGone,
  stagedSandboxRested,
  useStagedSandbox,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandbox,
  type StagedSandboxFailure,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
  type PendingSandboxSendFacts,
  type PendingSandboxSendRequest,
  pendingSandboxSendFacts,
  pendingSandboxDispatchCurrent,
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
    attention !== undefined &&
    attention.userId === (useAuthStore.getState().profile?.userId ?? null);
  let destination: ReturnedSandbox | null = null;
  if (stage !== undefined && (here || rowState === "suspended")) {
    const pick = returnedSandboxPick(send, stage, rowState);
    destination = {
      target: pick.target,
      clientRequestId: pick.kind === "stage" ? pick.clientRequestId : null,
    };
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

function giveBackStopped(
  send: PendingSandboxSend,
  stage: StagedSandbox | undefined,
  attention: StopAttention | undefined,
  rowState: HostSandboxState | null,
): ReturnedPendingSandboxSend {
  if (attention === undefined) {
    return rowState === "suspended" && stage !== undefined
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
  if (!Object.hasOwn(usePendingSandboxSendStore.getState().sends, id)) {
    const attempt = stopsInFlight.get(id);
    if (attempt !== undefined) attempt.returned = true;
    if (stage !== undefined) {
      recordStopReceipt(send, stage, returned, rowState);
    }
  }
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
  useEffect(watchWholeDrafts, []);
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
  return (
    <>
      <StoppedSandboxSendReceipts />
      {ids.map((id) => (
        <OwnedPendingSendDriver key={id} id={id} />
      ))}
    </>
  );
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
  return <ActivePendingSendDriver {...props} />;
}

/** How long a held give-back or a lookup that could not tell waits before it asks again. */
const UNCONFIRMED_LOOKUP_RETRY_MS = 30_000;

/**
 * Settle an unconfirmed marked send its landing left, as a held Start-page
 * Send is: a create this window proved never sent goes back to Drafts at
 * once. Otherwise only the host the task was created on decides: a task it
 * finds is confirmed through main, and one it proves absent goes back. Past
 * the held-landing deadline anything but a found task goes back, so the
 * message is never kept where nothing shows it.
 */
function settleLeftMarkedSend(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox | null;
  readonly client: EpicExistenceClient | null;
  readonly isCurrent: () => boolean;
  readonly retryIn: (ms: number) => void;
}): void {
  const { send, stage, client, isCurrent, retryIn } = input;
  const accountId = send.userId;
  const sameAccount = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === accountId;
  const returnToDrafts = (): void => {
    void returnMarkedPendingSandboxSend(
      send.id,
      {
        ended: null,
        destination: stage === null ? null : stagedSandboxDestination(stage),
      },
      sameAccount,
    ).then((returned) => {
      logLandingSendStop("left-send", {
        pendingId: send.id,
        step: "return",
        returned,
      });
      if (!returned) {
        retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
        return;
      }
      // Nobody may be looking at its task: say where the message went.
      recordRecoveredSandboxSend(send, {
        kind: "landing-draft",
        draftId: pendingSandboxRecoveryDraftId(send.id),
      });
    });
  };
  // A draft main proves another send took is not given back as a second copy.
  const giveBack = (reason: string): void => {
    logLandingSendStop("left-send", {
      pendingId: send.id,
      step: "give-back",
      reason,
    });
    void dropTakenSourceMarkedSend(send.id, sameAccount).then((dropped) => {
      if (!dropped) returnToDrafts();
    });
  };
  if (pendingSandboxLandingIssue(send.id) === "never") {
    giveBack("never-issued");
    return;
  }
  const undecided = (reason: string): void => {
    const left = send.createdAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now();
    if (left <= 0) giveBack(reason);
    else retryIn(Math.min(UNCONFIRMED_LOOKUP_RETRY_MS, left));
  };
  if (client === null) {
    undecided("no-client");
    return;
  }
  void probeEpicExistence(client, send.epicId).then((verdict) => {
    logLandingSendStop("left-send", {
      pendingId: send.id,
      step: "lookup",
      verdict,
      current: isCurrent(),
    });
    if (!isCurrent()) return;
    if (verdict === "exists")
      void confirmExistingMarkedSend(send.id, sameAccount).then((confirmed) => {
        if (!confirmed) {
          logLandingSendStop("left-send", {
            pendingId: send.id,
            step: "confirm-existing-held",
          });
          retryIn(UNCONFIRMED_LOOKUP_RETRY_MS);
        }
      });
    else if (verdict === "absent") giveBack("absent");
    else undecided("lookup-undecided");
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
    if (!canCancelMarkedPendingSandboxSend(send.id)) return cleanup;
    settleLeftMarkedSend({
      send,
      stage,
      client: taskHostId === null ? null : client,
      isCurrent: () => !disposed,
      retryIn,
    });
    return cleanup;
  }, [attempt, binding, client, landing, send, stage, taskHost, taskHostId]);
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
    void resumePendingSandboxMessageReturnOnMount(id, eligible).catch(
      () => undefined,
    );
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
    // As it was decided when it began, sandbox and all.
    void resumePendingSandboxMessageReturn(id).catch(() => undefined);
  }, [id, observedIntent, mainCoverage, mainDraftRevision]);
  return null;
}

function ActivePendingSendDriver(props: { readonly id: string }): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const surfaceKey = pendingSendSurfaceKey(props.id);
  const observedStage = useStagedSandbox(surfaceKey);
  const stage = observedStage ?? send?.stopStage ?? null;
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

function returnsPendingMessage(plan: PendingSendTransition): boolean {
  return (
    plan.effects.includes("return-message") || plan.effects.includes("remove")
  );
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
  const hydrated = useSyncExternalStore(
    useStagedSandboxStore.persist.onFinishHydration,
    useStagedSandboxStore.persist.hasHydrated,
  );
  // A confirmed marked send whose stage is gone goes back through main, with
  // no sandbox. Main's record is what it returns: a return main did not
  // finish runs again after a wait, or once main serves other bytes.
  const stagelessReturn =
    hydrated &&
    send !== null &&
    Object.hasOwn(send, "landingSource") &&
    send.epicConfirmed &&
    (stage === null ||
      pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS).lostCreateKey) &&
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
    // A failed read or unfinished migration cannot establish that the stage
    // was lost. A load that finishes later decides it then.
    if (send === null || !hydrated || stagelessReturn !== null) return;
    const facts = pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS);
    const lost = stage === null || facts.lostCreateKey;
    const plan = transitionPendingSend(
      pendingSendState(send, stageBlocker(stage)),
      lost ? "stage-lost" : "reload",
      facts,
    );
    if (returnsPendingMessage(plan)) {
      const returned = lost
        ? returnPendingSandboxSend(id)
        : returnPendingSandboxSendOnItsSandbox(id);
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
  }, [hydrated, id, send, stage, stagelessReturn]);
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
  const runner = useStagedSandboxRunner();
  const surfaceKey = pendingSendSurfaceKey(send.id);
  const sandbox = useWatchedSandboxRow(
    stage.createdSandboxId,
    surfaceKey,
    send,
  );
  const { rowState } = sandbox;
  const { client, requested, model, environment } = usePendingDeliveryReadiness(
    send,
    stage,
    sandbox.environment,
    props.chatLineReady,
  );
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
  useEffect(() => {
    const resolved = pendingStageObservation(
      send.id,
      stage,
      environment,
      rowState,
    );
    if (resolved === null || executePendingStageDecision(resolved, runner))
      return;
    executePendingReadiness({
      decision: resolved.decision,
      send: resolved.send,
      stage: resolved.stage,
      client,
      prepareFixFile,
      requested: {
        readiness: requested.readiness,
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
    requested.profiles,
    requested.readiness,
    requested.removedProfiles,
    prepareFixFile,
    rowState,
    send,
    stage,
    surfaceKey,
  ]);
  return null;
}

interface PendingStageObservation {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly action: PendingStageRetryAction;
  readonly retrySource: "press" | "mailbox" | null;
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
  if (stage === null) return null;
  const retry = stage.retryRequest;
  const action = retry?.action ?? "send-again";
  const requestedRetry =
    retry !== undefined &&
    retry.userId === send.userId &&
    retry.clientRequestId === stage.clientRequestId &&
    retry.id !== stage.retryHandledId &&
    !retryAimsAtGoneSandbox(action, stage);
  const event = sandboxObservation(stageBlocker(stage), environment);
  const decision = transitionPendingSend(
    pendingSendState(send, stageBlocker(stage)),
    requestedRetry ? "consume-retry" : event,
    pendingSendFactsFor(send, {
      ...environment,
      stageStatus: stage.phase,
      stageGone: stagedSandboxProvedGone(stage.failure),
      stageCurrent:
        stage.clientRequestId === captured.clientRequestId &&
        stage.createdHostId === captured.createdHostId &&
        stage.phase === "handoff",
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
    retrySource: requestedRetry ? "mailbox" : null,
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
    const current = readStagedSandbox(surfaceKey);
    return (
      desktopUndeliveredSends() ||
      !decision.effects.includes("retry") ||
      (current?.retryHandledId === requestId &&
        stagedCreateKeySaved(surfaceKey, current.clientRequestId))
    );
  } catch {
    return !decision.effects.includes("retry");
  }
}

/** Stage work needs the captured failure; readiness retries may clear only its projection. */
function executePendingStageDecision(
  plan: PendingStageObservation,
  runner: StagedSandboxRunner,
): boolean {
  const { send, stage, retrySource, decision, rowState } = plan;
  if (
    decision.effects.includes("retry") &&
    (Object.hasOwn(send, "landingSource")
      ? holdMarkedPendingObservation(send, decision)
      : usePendingSandboxSendStore
          .getState()
          .holdObservation(send.id, decision)) === null
  ) {
    if (retrySource === "press" && !desktopUndeliveredSends())
      notifySandboxDraftSaveFailed();
    return true;
  }
  const running = decision.effects.includes("run-stage");
  if (decision.effects.includes("retry") && !running)
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(send.id), { failure: null });
  if (running) {
    if (retrySource !== null && decision.effects.includes("retry"))
      executePendingStageRetry(plan, runner);
    else executePendingStageRun(send, stage, runner);
    return true;
  }
  if (returnsPendingMessage(decision)) {
    returnWatchedSend(send, stage, rowState, null);
    return true;
  }
  return false;
}

/** Executes the query and preparation effects after the owner checked identity and mailbox. */
function executePendingReadiness(input: {
  readonly decision: PendingSendTransition;
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly prepareFixFile: PrepareSetupFixFile;
  readonly requested: Pick<
    PendingAgentReadiness,
    "readiness" | "profiles" | "removedProfiles"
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
    send,
    stage: current,
    client,
    prepareFixFile: input.prepareFixFile,
    model: model.model,
    profiles: requested.profiles,
    removedProfiles: requested.removedProfiles,
    opencodeLine: requested.readiness.opencodeLine,
  });
}

/** Executes preparation against the same destination observation the kernel authorized. */
function preparePendingReadySend(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly prepareFixFile: PrepareSetupFixFile;
  readonly model: string | null;
  readonly profiles: ReadonlyArray<ProviderProfile> | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, stage, client } = input;
  const settings = {
    ...send.settings,
    model: input.model ?? send.settings.model,
    profileId:
      send.request.kind === "chat"
        ? send.settings.profileId
        : resolveSeededProfileId(
            send.settings.profileId,
            input.profiles,
            input.removedProfiles,
            true,
          ),
  };
  const hostId = stage.createdHostId;
  if (hostId === null) return;
  if (send.request.kind === "fork")
    deliverPendingFork({
      send,
      request: send.request,
      stage,
      hostId,
      settings,
      opencodeLine: input.opencodeLine,
    });
  else if (client !== null)
    prepareAndDeliverSend({
      send,
      hostId,
      client,
      settings,
      prepareFixFile: input.prepareFixFile,
      opencodeLine: input.opencodeLine,
    });
}

interface PendingAgentReadiness {
  readonly readiness: RequestedAgentReadiness | null;
  readonly profiles: ReadonlyArray<ProviderProfile> | undefined;
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly refetch: () => void;
}

/** Delivery and explicit Retry observe the same destination query facts. */
function usePendingDeliveryReadiness(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  sandbox: PendingSendFacts,
  chatLineReady: boolean,
): {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly requested: PendingAgentReadiness;
  readonly model: SandboxDefaultModel;
  readonly environment: PendingSendFacts;
} {
  const client = useHostClientForHostId(stage?.createdHostId ?? null);
  const opencodeLine = useChatOpencodeLine();
  const active =
    stage?.phase === "handoff" &&
    send.request.kind !== "terminal" &&
    chatLineReady;
  const requested = useRequestedAgentOnHost(
    active ? client : null,
    active,
    send,
    opencodeLine,
  );
  const needsModel = send.settings.model.length === 0;
  const model = useSandboxDefaultModel({
    client: active && needsModel ? client : null,
    hostId: stage?.createdHostId ?? null,
    requestId: send.id,
    harnessId: send.settings.harnessId,
    profileId: send.request.kind === "chat" ? send.settings.profileId : null,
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

/**
 * The agent's setup readiness on the sandbox. Requests with an inherited
 * profile also resolve it here. Requests start once the sandbox is active.
 */
function useRequestedAgentOnHost(
  client: HostClient<HostRpcRegistry> | null,
  active: boolean,
  send: PendingSandboxSend,
  opencodeLine: OpencodeLine | null,
): PendingAgentReadiness {
  const { harnessId } = send.settings;
  const activity = { enabled: active, subscribed: active };
  const harnesses = useGuiHarnessesQueryForClient(client, activity);
  const providers = useProvidersListForClient(client, activity);
  const providerRows = providers.data?.providers;
  const isNewChat = send.request.kind === "chat";
  const launchReadiness = isNewChat
    ? stagedChatAgentReadiness
    : requestedAgentReadiness;
  const readiness = active
    ? launchReadiness(
        harnessId,
        harnesses.data?.harnesses,
        providerRows,
        opencodeLine,
      )
    : null;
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
  const refetchHarnesses = harnesses.refetch;
  const refetchProviders = providers.refetch;
  const refetch = useCallback((): void => {
    void refetchHarnesses();
    void refetchProviders();
  }, [refetchHarnesses, refetchProviders]);
  return { readiness, profiles, removedProfiles, refetch };
}

/**
 * The sandbox's own row, read again from here on: a send taken up after a
 * gap may wait on a sandbox destroyed meanwhile, whose host never answers.
 * Only a read sent after the pending request counts, so an older list
 * never reads as its sandbox being gone. A row that failed is said
 * on the line; `failed` is whether it did.
 */
interface PendingSandboxRowFacts {
  readonly row: SandboxSummary | null;
  readonly observation: PendingSandboxObservation;
  readonly known: boolean;
  readonly ready: boolean;
  /** The guest set up, or an existing sandbox whose host never reports it. */
  readonly guestReady: boolean;
  readonly failure: StagedSandboxFailure | null;
  readonly terminal: boolean;
  readonly refetch: () => Promise<unknown>;
}

const TERMINAL_SANDBOX_STATES = new Set<HostSandboxState>([
  "failed",
  "destroying",
  "destroyed",
]);

/** A frozen resting sandbox needs credits too; its request remains accountable. */
function pendingSandboxFailure(
  row: SandboxSummary | null,
  target: StagedSandboxTarget["kind"],
): StagedSandboxFailure | null {
  if (row?.frozen === true && !TERMINAL_SANDBOX_STATES.has(row.state)) {
    return { kind: "credits", shortfallMc: null };
  }
  const verdict = settleVerdict(row, target);
  return verdict?.kind === "failure" ? verdict.failure : null;
}

function authoritativeSandboxRows(input: {
  readonly sandboxId: string | null;
  readonly owner: string | null;
  readonly currentUserId: string | null;
  readonly failed: boolean;
  readonly rows: readonly SandboxSummary[] | null;
}): readonly SandboxSummary[] | null {
  if (
    input.owner !== input.currentUserId ||
    input.sandboxId === null ||
    input.sandboxId === ""
  )
    return null;
  if (input.failed) return null;
  return input.rows;
}

function pendingRowHost(row: SandboxSummary | null): PendingSendFacts["host"] {
  if (row === null || TERMINAL_SANDBOX_STATES.has(row.state)) return "ended";
  if (row.state === "awake") return "awake";
  if (isSandboxAtRest(row.state)) return "resting";
  return "waking";
}

/** Only a successful fresh read made for this account can settle its sandbox. */
function usePendingSandboxRowFacts(
  sandboxId: string | null,
  userId: string | null,
  hostId: string | null,
  {
    sendId,
    target,
  }: { sendId: string | null; target: StagedSandboxTarget["kind"] },
): PendingSandboxRowFacts {
  const [mountedAt] = useState(() => Date.now());
  const currentUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const sandboxList = useSandboxList();
  const refetchQuery = sandboxList.refetch;
  const refetch = useCallback(
    () => refetchQuery({ cancelRefetch: false }),
    [refetchQuery],
  );
  useEffect(() => {
    if (sendId !== null)
      usePendingSandboxSendStore.getState().ensureObservationBoundary(sendId);
  }, [sendId, sandboxList.data]);
  const send = usePendingSandboxSendStore((state) =>
    sendId === null ? null : (state.sends[sendId] ?? null),
  );
  const rows = authoritativeSandboxRows({
    sandboxId,
    owner: userId,
    currentUserId,
    failed: sandboxList.isError,
    rows: sandboxList.data?.sandboxes ?? null,
  });
  const row =
    rows === null ? null : (rows.find((item) => item.id === sandboxId) ?? null);
  const observation = pendingRowRead(send, row, sandboxList.data, {
    mountedAt,
    sandboxId,
  });
  const identityMatches =
    rows !== null && (row === null || row.hostId === hostId);
  useEffect(() => {
    if (
      sendId !== null &&
      sandboxId !== null &&
      row !== null &&
      identityMatches
    )
      markPendingSandboxRowSeen(sendId, sandboxId, {
        kind: "list",
        sentAt: sandboxListReadSentAt(sandboxList.data),
        mountedAt,
      });
  }, [sendId, sandboxId, row, identityMatches, sandboxList.data, mountedAt]);
  return {
    ...pendingSandboxRowProjection(send, row, observation, {
      identityMatches,
      target,
    }),
    refetch,
  };
}

/** A post-reply read of this row observes the same wake. A missing row,
 * a subsequent Stop and other actions still require their own observations. */
function pendingRowRead(
  send: PendingSandboxSend | null,
  row: SandboxSummary | null,
  data: SandboxListResponse | null | undefined,
  { mountedAt, sandboxId }: { mountedAt: number; sandboxId: string | null },
): PendingSandboxObservation {
  const held = send?.dispatch?.wakeUnconfirmed;
  if (
    held &&
    !send.stopRequested &&
    held.requestedAt === send.observationRequestedAt
  ) {
    const boundary = wakeReadBoundary(held, sandboxListReadBoundary());
    if (data && row) {
      const sequence = sandboxListReadSequence(data);
      if (sequence === null || sequence <= boundary) return { kind: "none" };
      return { kind: "wake-result", requestedAt: held.requestedAt };
    }
  }
  return {
    kind: "list",
    sentAt: sandboxListReadSentAt(data),
    mountedAt,
    missingSandboxId: row === null ? (sandboxId ?? undefined) : undefined,
  };
}

/** A row's identity and decoded provenance must both admit its visible projection. */
function pendingSandboxRowProjection(
  send: PendingSandboxSend | null,
  row: SandboxSummary | null,
  observation: PendingSandboxObservation,
  {
    identityMatches,
    target,
  }: { identityMatches: boolean; target: StagedSandboxTarget["kind"] },
): Omit<PendingSandboxRowFacts, "refetch"> {
  const host = identityMatches ? pendingRowHost(row) : "unknown";
  const observedHost =
    send === null
      ? decodePendingSandboxObservation(null, host, observation)
      : pendingSendFactsFor(send, {
          ...UNKNOWN_PENDING_SEND_FACTS,
          host,
          observation,
        }).host;
  const matching = identityMatches && observedHost !== "unknown";
  const verdict = matching ? settleVerdict(row, target) : null;
  const terminal =
    matching && (row === null || TERMINAL_SANDBOX_STATES.has(row.state));
  return {
    row: matching ? row : null,
    observation,
    known: matching,
    ready: verdict?.kind === "awake",
    guestReady:
      matching && row !== null && guestSetupReport(row, target) === true,
    failure: matching ? pendingSandboxFailure(row, target) : null,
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

function stageRestedAt(
  stage: StagedSandbox | null,
  rowState: HostSandboxState | null,
): boolean {
  return (
    stage !== null && stagedSandboxRested(stage, isSandboxAtRest(rowState))
  );
}

/** Only a sandbox this send created waits for its guest's first report. */
function stageTargetKind(
  stage: StagedSandbox | null | undefined,
  send: PendingSandboxSend | null | undefined,
): StagedSandboxTarget["kind"] {
  if (stage) return stage.target.kind;
  return send?.createdSandbox === undefined ? "existing" : "new";
}

/** Only an existing sandbox can hand off on a host predating environment.status. */
function pendingSettingsReady(
  settings: { readonly ready: boolean; readonly unsupported: boolean },
  target: StagedSandboxTarget["kind"],
): boolean {
  return settings.ready || (settings.unsupported && target === "existing");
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
  readonly rowState: HostSandboxState | null;
} {
  const stage = readStagedSandbox(surfaceKey) ?? send?.stopStage ?? null;
  const target = stageTargetKind(stage, send);
  const row = usePendingSandboxRowFacts(
    sandboxId,
    send?.userId ?? null,
    stage?.createdHostId ?? null,
    {
      sendId: send === null ? null : send.id,
      target,
    },
  );
  const settings = useSandboxSettingsStatus(row.row);
  const rowState = row.row?.state ?? null;
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    settingsReady: pendingSettingsReady(settings, target),
    clientReady: true,
    stageStatus: stage?.phase ?? "missing",
    stageCurrent: stage?.phase === "handoff",
    wakeInFlight: stagedRunActive(surfaceKey),
    stageRested: stageRestedAt(stage, rowState),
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
    if (returnsPendingMessage(decision)) {
      returnWatchedSend(send, stage, rowState, null);
    }
  }, [decision, environment, row.failure, rowState, send, stage, surfaceKey]);
  return {
    failed: row.failure !== null,
    ready: row.ready,
    refetch: row.refetch,
    environment,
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
  if (!Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id))
    recordSandboxStateSend(send, stage, returned, resting ? "rested" : "ended");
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
    destination = {
      target: pick.target,
      clientRequestId: pick.kind === "stage" ? pick.clientRequestId : null,
    };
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
    return {
      kind: "stage",
      target,
      clientRequestId: stagedCreateNeedsFreshKey(stage)
        ? null
        : stage.clientRequestId,
    };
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

/**
 * The message's images go to the sandbox first, by hash where it takes
 * them and inline where it does not, as any first message's do; then the
 * message is delivered, unless the send moved on meanwhile.
 */
function prepareAndDeliverSend(input: {
  readonly send: PendingSandboxSend;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly prepareFixFile: PrepareSetupFixFile;
  readonly settings: PendingSandboxSend["settings"];
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, hostId, settings } = input;
  const surfaceKey = pendingSendSurfaceKey(send.id);
  if (deliveriesPreparing.has(send.id)) return;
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
  deliveriesPreparing.add(send.id);
  const browserAnnotations =
    send.request.kind === "chat" ? (send.request.browserAnnotations ?? []) : [];
  void preparePendingChatContent(hostId, input.client, send.content, {
    browserAnnotations,
    ownerUserId: send.userId,
  })
    .then(async (prepared) => {
      if (
        !preparingSendCurrent(send) ||
        !sendsAsQueueOwner(input.client, send.userId)
      )
        return;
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
      if (send.sandboxSetupFixFile !== undefined) {
        await input.prepareFixFile(
          send.sandboxSetupFixFile,
          prepared.content,
          { hostId, client: input.client },
          () =>
            preparingSendCurrent(send) &&
            sendsAsQueueOwner(input.client, send.userId),
        );
        if (
          !preparingSendCurrent(send) ||
          !sendsAsQueueOwner(input.client, send.userId)
        )
          return;
      }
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
        send,
        stage: latest,
        hostId,
        settings,
        content: prepared.content,
        attachmentsByHash: prepared.attachmentsByHash,
        opencodeLine: input.opencodeLine,
      });
    })
    .catch(() => {
      const decision = transitionPendingSend(
        pendingSendState(send, stageBlocker(readStagedSandbox(surfaceKey))),
        "prepare-failed",
        pendingSendFactsFor(send, UNKNOWN_PENDING_SEND_FACTS),
      );
      if (decision.effects.includes("report-not-sent")) notSent(surfaceKey);
    })
    .finally(() => deliveriesPreparing.delete(send.id));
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
  "Update the host to start an agent with this capture.";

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
  client: HostClient<HostRpcRegistry>,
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

/** Sends preparing images before their durable dispatch claim. */
const deliveriesPreparing = new Set<string>();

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
  client: HostClient<HostRpcRegistry>,
  content: JsonContent,
  ownerUserId: string | null,
): Promise<{
  readonly content: JsonContent;
  readonly attachmentsByHash: boolean;
} | null> {
  const ownerClient: DraftBlobClient = {
    request: (method, params) =>
      sendsAsQueueOwner(client, ownerUserId)
        ? client.request(method, params)
        : Promise.reject(new Error("Queued send account changed")),
    requestWithOptions: (method, params, options) =>
      sendsAsQueueOwner(client, ownerUserId)
        ? client.requestWithOptions(method, params, options)
        : Promise.reject(new Error("Queued send account changed")),
  };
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
          client: ownerClient,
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
) => Promise<CreateChatResponseV12>;

/** Records the exact chat payload durably before any host request can begin. */
function deliverPendingSend(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly hostId: string;
  readonly settings: PendingSandboxSend["settings"];
  readonly content: JsonContent;
  readonly attachmentsByHash: boolean;
  readonly opencodeLine: OpencodeLine | null;
}): void {
  const { send, hostId, settings } = input;
  if (send.request.kind !== "chat" && send.request.kind !== "message") return;
  claimPendingDispatch(send, input.stage, {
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
            accountContext: useAccountContextStore.getState().accountContext,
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
  claimPendingDispatch(send, stage, {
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
  if (Object.hasOwn(send, "landingSource")) {
    claimMarkedPendingSend(send, stage, input, delivery);
    return;
  }
  const claimed = usePendingSandboxSendStore.getState().beginDispatch(send.id, {
    input,
    status: "sending",
    delivery,
  });
  if (!claimed) {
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
  input: PendingSandboxSendDispatch["input"],
  delivery: PendingSandboxSendDispatch["delivery"],
): void {
  const latest = readPendingSandboxSend(send.id);
  const reservation = capturePendingSandboxSendReservation(send.id);
  if (latest === null || reservation === null) return;
  void claimMarkedPendingDispatch(latest, input, delivery, reservation).then(
    (claimed) => {
      if (claimed !== "held") return;
      const decision = transitionPendingSend(
        pendingSendState(latest, stageBlocker(stage)),
        "claim-write-failed",
        pendingSendFactsFor(latest, UNKNOWN_PENDING_SEND_FACTS),
      );
      if (decision.effects.includes("report-not-sent"))
        notSent(pendingSendSurfaceKey(send.id));
    },
    () => undefined,
  );
}

function PendingDispatchDriver(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
}): ReactNode {
  const { send, dispatch } = props;
  const client = useHostClientForHostId(dispatch.input.hostId);
  const policy = usePendingDispatchLifecycle(send, dispatch, client === null);
  if (Object.hasOwn(send, "landingSource"))
    return send.request.kind === "chat" ? (
      <MarkedPendingDispatchDriver
        send={send}
        dispatch={dispatch}
        client={client}
        policy={policy}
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
  const createChat = useEpicCreateChatForPendingSandbox(client, send.userId);
  const createChatAsync = createChat.mutateAsync;
  const navigateNestedFocus = useEpicNestedFocusNavigation();
  useEffect(() => {
    if (!policy.dispatchAllowed) return;
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready
      .then((granted) => {
        if (!disposed && granted) {
          return runPendingDispatch(send, dispatch, {
            environment: policy.environment,
            create: () =>
              createSandboxChat(send, dispatch.input, createChatAsync, null),
            register: () => registerDispatchHandoff(send, dispatch),
            refuse: () => refusePendingDispatch(send, dispatch),
            finish: (response) =>
              finishDispatchUi(send, dispatch, response, navigateNestedFocus),
            fail: (error) =>
              handlePendingDispatchFailure(send, dispatch, error),
          });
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
    createChatAsync,
    dispatch,
    navigateNestedFocus,
    policy.dispatchAllowed,
    policy.environment,
    send,
  ]);
  return null;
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
  if (outcome?.kind === "awake") {
    void refetchRows();
    return "awake";
  }
  const after = readPendingSandboxSend(id);
  const dispatch = after?.dispatch ?? null;
  if (
    after === null ||
    dispatch === null ||
    after.observationRequestedAt !== boundary ||
    !reservation()
  )
    return "settled";
  const { observation } = wakeResultEvent(outcome, boundary);
  const environment = claim.environment();
  const record = {
    send: after,
    dispatch,
    environment,
    recordCurrent: reservation,
  };
  if (observation.unconfirmed) {
    await holdMarkedWake(record, observation.unconfirmed);
  } else if (outcome?.kind === "rested") {
    await returnMarkedPendingSandboxSend(
      id,
      {
        ended: {
          ...environment,
          host: "resting",
          inFlight: pendingDispatchInFlight(id),
          observation: { ...observation, rested: true },
        },
      },
      reservation,
    );
  } else if (outcome !== null) {
    await recordMarkedWakeFailure(record, {
      requestedAt: boundary,
      failureCode: observation.failureCode,
    });
  }
  void refetchRows();
  return "settled";
}

interface MarkedClaimWake {
  readonly id: string;
  readonly reservation: () => boolean;
  /** Read at the write. */
  readonly environment: () => PendingSendFacts;
  readonly wake: () => Promise<SandboxWakeAnswer | null>;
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

type MarkedRecordDue =
  | "end"
  | "retry"
  | "uncertain"
  | "check"
  | "hold"
  | "wake-failed";

function markedWakeDue(
  send: PendingSandboxSend,
  policy: PendingDispatchPolicy,
): MarkedRecordDue | null {
  const held = send.dispatch?.wakeUnconfirmed;
  if (!held) return null;
  const { observation } = policy.environment;
  if (observation.kind === "wake-result") {
    if (policy.wakeFailed) return "wake-failed";
    if (observation.unconfirmed) return "hold";
    if (observation.rested || policy.environment.host === "awake") return null;
  }
  return held.source &&
    !held.resent &&
    send.retryRequest?.checkWakeAt === held.requestedAt &&
    send.retryRequest.id !== send.retryHandledId
    ? "check"
    : null;
}

interface MarkedRecordAsk {
  readonly due: MarkedRecordDue;
  readonly checkWake: () => void;
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly event: PendingSendObservation;
  readonly reservation: () => boolean;
  /** Read at the write; a render alone must not ask main again. */
  readonly environment: () => PendingSendFacts;
  /** Whether the Retry asks for a wake, which this driver then marks. */
  readonly retryWakes: boolean;
  readonly setWaking: (waking: boolean) => void;
  readonly wake: () => Promise<SandboxWakeAnswer | null>;
  readonly refetchRows: () => Promise<unknown>;
}

async function askMarkedWake(ask: MarkedRecordAsk): Promise<boolean> {
  const { send, dispatch, reservation } = ask;
  const environment = ask.environment();
  const claim = { send, dispatch, environment, recordCurrent: reservation };
  if (ask.due === "check") {
    const request = send.retryRequest;
    if (request?.checkWakeAt === undefined) return false;
    const result = await acknowledgeMarkedWakeCheck(
      claim,
      request.id,
      request.checkWakeAt,
    );
    if (result === "recorded" && reservation()) ask.checkWake();
    return result !== "held";
  }
  const { observation } = environment;
  if (observation.kind !== "wake-result" || observation.requestedAt === null)
    return false;
  if (ask.due === "hold")
    return (
      observation.unconfirmed !== undefined &&
      (await holdMarkedWake(claim, observation.unconfirmed)) !== "held"
    );
  return (
    (await recordMarkedWakeFailure(claim, {
      requestedAt: observation.requestedAt,
      failureCode: observation.failureCode,
    })) !== "held"
  );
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
  if (ask.due !== "retry") return askMarkedWake(ask);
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

function markedRetryRequested(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
): boolean {
  const retry = send.retryRequest;
  return (
    markedDispatchRetryable(dispatch) &&
    retry !== undefined &&
    retry.checkWakeAt === undefined &&
    retry.id !== send.retryHandledId
  );
}

/**
 * A marked send's claimed create. Main writes its record, so a run starts
 * only while this window holds main's bytes, and proves them at each step.
 */
function MarkedPendingDispatchDriver(props: {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly policy: PendingDispatchPolicy;
}): ReactNode {
  const { send, dispatch, client, policy } = props;
  const { environment } = policy;
  const createChat = useEpicCreateChatForPendingSandbox(client, send.userId);
  const createChatAsync = createChat.mutateAsync;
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
  const sandboxList = useSandboxList();
  const refetchSandboxList = sandboxList.refetch;
  const refetchRows = useCallback(
    () => refetchSandboxList({ cancelRefetch: false }),
    [refetchSandboxList],
  );
  // The wake this driver started for the person's Retry, as legacy's
  // lifecycle tracks its own: while it runs, a resting claim is not uncertain.
  const [waking, setWaking] = useState(false);
  const stored = pendingSendState(send, "none");
  const served = markedPendingSendFacts(
    send.id,
    {
      ...environment,
      inFlight: pendingDispatchInFlight(send.id),
      wakeInFlight: waking || dispatch.wakeUnconfirmed !== undefined,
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
  const retryDecision = markedRetryRequested(send, dispatch)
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
  // Legacy ends its wake once the row leaves rest or the wake was refused.
  if (waking && (environment.host !== "resting" || dispatch.blocker === "wake"))
    setWaking(false);
  // Polls while the kernel asks, as the legacy lifecycle does.
  const polling = observed.effects.includes("poll");
  useEffect(() => {
    if (!polling) return;
    return startVisibleInterval({
      tick: () => {
        void refetchRows();
      },
      intervalMs: READINESS_POLL_MS,
      fireOnShow: true,
    });
  }, [polling, refetchRows]);
  const recordDue =
    markedWakeDue(send, policy) ??
    markedRecordDue(dispatch, observed, retryDue);
  const checkWake = useDispatchWakeCheck(send, dispatch, refetchRows);
  const wake = useRef<AbortController | null>(null);
  useEffect(() => () => wake.current?.abort(), [send.id]);
  // Read at the write; a render alone must not ask main again.
  const latestEnvironment = useRef(environment);
  useLayoutEffect(() => {
    latestEnvironment.current = environment;
  }, [environment]);
  // One ask per served record and outcome: an answer main may or may not
  // have written reloads the record, and the same bytes are not asked again.
  const askedRecord = useRef<string | null>(null);
  const mayRecord = served.owns && served.current && served.accountActive;
  useEffect(() => {
    if (recordDue === null || !mayRecord) return;
    const asked = `${recordDue}:${event}:${recordDue === "retry" || recordDue === "check" ? (send.retryRequest?.id ?? "") : ""}:${pendingSandboxSendRecordText(send)}`;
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
          checkWake,
          send,
          dispatch,
          event,
          reservation,
          environment: () => latestEnvironment.current,
          retryWakes,
          setWaking,
          wake: () => {
            const controller = new AbortController();
            wake.current?.abort();
            wake.current = controller;
            return startSandboxWake(
              { client: queryClient, signal: controller.signal },
              binding,
              dispatch.input.hostId,
              "send",
            );
          },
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
    checkWake,
    dispatch,
    event,
    queryClient,
    recordDue,
    mayRecord,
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
        return runMarkedPendingDispatch(send, dispatch, {
          environment,
          operationCurrent: () => reservation() && clientCurrent(),
          recordCurrent: reservation,
          create: (issueCurrent) =>
            createSandboxChat(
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
          refusal: pendingDispatchRefusal,
          reportRefusal: (error, reportNotSent) => {
            if (reportNotSent) reportMarkedDispatchNotSent(send, dispatch);
            if (error !== null) sayPendingDispatchRefusal(send, error);
          },
        });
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
  ]);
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
  const snapshot = useStore(
    handle.store,
    useShallow((state) => ({
      epoch: state.connectionEpoch,
      status: state.connectionStatus,
      loaded: state.snapshotLoaded,
      canAct: state.access?.canAct === true,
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
      !sendsAsQueueOwner(client, send.userId)
    )
      return;
    if (
      usePendingSandboxSendStore.getState().holdObservation(send.id, plan) ===
      null
    )
      return;
    attempt.current = { handle, epoch: state.connectionEpoch };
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
    if (
      usePendingSandboxSendStore
        .getState()
        .markDelivered(send.id, dispatch.delivery)
    ) {
      useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(send.id));
    }
    return true;
  }
  if (outcome !== "rejected" || !dispatchAllowed) return false;
  refusePendingDispatch(send, dispatch);
  sayChatRefusal(state, message.clientActionId, pendingSendChatKind(send));
  state.ackRetainedRejectedSend(message.clientActionId);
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
    case CHAT_NOT_CHECKED_CODE:
      reportableWarningToast(
        chatPowersNotice("unchecked", chatKind),
        undefined,
        UNCHECKED_REPORT_CONTEXT,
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
    state.access?.canAct !== true ||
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
): PendingSandboxSendFacts {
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
    if (sandboxStartEvidence(row.row)?.result === "unproved") host = "waking";
    else if (row.row.state === "awake") host = "awake";
    else if (isSandboxAtRest(row.row.state)) host = "resting";
    else host = "waking";
  }
  return {
    ...environment,
    observation: row.observation,
    host,
    frozen: row.row?.frozen ?? false,
    settingsReady:
      host !== "awake" || (row.guestReady && environment.settingsReady),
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
  readonly wakeFailed: boolean;
  readonly dispatchAllowed: boolean;
  readonly environment: PendingSendFacts;
}

/** Only return the saved message after its exact claim has ended durably. */
function endPendingDispatch(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  environment: PendingSendFacts,
  row: SandboxSummary | null,
): void {
  const rested =
    environment.observation.kind === "wake-result" &&
    environment.observation.rested;
  const event = rested ? "observe" : "terminal-row";
  if (
    !usePendingSandboxSendStore
      .getState()
      .endDispatch(send.id, dispatch, event, environment)
  )
    return;
  if (rested && row)
    returnWatchedSend(
      send,
      readStagedSandbox(pendingSendSurfaceKey(send.id)),
      row.state,
      null,
    );
  else returnPendingSandboxSend(send.id);
}

/** The window that owns delivery also owns the repeat. A check from
 * another window is tied to the wake it saw, never to a later Retry. */
function useDispatchWakeCheck(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  refetch: PendingSandboxRowFacts["refetch"],
): () => void {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const { checkAgain } = useSandboxRecheck(dispatch.delivery.sandboxId);
  const checking = useRef(false);
  return () => {
    const held = dispatch.wakeUnconfirmed;
    if (
      held &&
      send.retryRequest?.checkWakeAt === held.requestedAt &&
      !checking.current &&
      binding &&
      usePendingSandboxSendStore.getState().sends[send.id]?.retryHandledId ===
        send.retryRequest.id
    ) {
      const { auth } = binding;
      const chosen = auth.chosenSignIn();
      checking.current = true;
      void checkAgain()
        .then(async (fresh) => {
          if (
            !fresh ||
            fresh.hostId !== dispatch.input.hostId ||
            !auth.signInCurrent(chosen) ||
            chosen.userId !== send.userId ||
            pendingDispatchInFlight(send.id)
          )
            return;
          const verb = takeWakeResend(
            { client: queryClient, userId: send.userId },
            fresh,
            held,
            () =>
              usePendingSandboxSendStore
                .getState()
                .markWakeResent(send.id, held),
          );
          if (!verb) return;
          await auth
            .runSandboxVerb(
              fresh.id,
              verb,
              "send",
              SANDBOX_VERB_FETCH_TIMEOUT_MS,
            )
            .catch(() => null);
          if (auth.signInCurrent(chosen)) await refetch();
        })
        .finally(() => {
          checking.current = false;
        });
    }
  };
}

/** The same kernel controls replay, wake, terminal recovery, and blocked views. */
function usePendingDispatchLifecycle(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  clientMissing: boolean,
): PendingDispatchPolicy {
  const stage =
    useStagedSandbox(pendingSendSurfaceKey(send.id)) ?? send.stopStage;
  const target = stageTargetKind(stage, send);
  const row = usePendingSandboxRowFacts(
    dispatch.delivery.sandboxId,
    send.userId,
    dispatch.input.hostId,
    { sendId: send.id, target },
  );
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const wakeRequested = useRef(false);
  const wake = useRef<AbortController | null>(null);
  const [owned, setOwned] = useState(() => ownsPendingSandboxSend(send.id));
  const settings = useSandboxSettingsStatus(row.row);
  useEffect(() => {
    let disposed = false;
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready.then((granted) => {
      if (!disposed) setOwned(granted);
    });
    return () => {
      disposed = true;
      wake.current?.abort();
      wake.current = null;
      wakeRequested.current = false;
      ownership.release();
    };
  }, [send.id]);
  const { evidence, ended, observed } = dispatchWakeEvidence(send, row);
  const environment = sandboxEnvironment(
    { ...row, observation: observed },
    {
      ...UNKNOWN_PENDING_SEND_FACTS,
      clientReady: !clientMissing,
      settingsReady: pendingSettingsReady(settings, target),
      agentReady: true,
      modelReady: true,
      wakeInFlight: dispatch.wakeUnconfirmed !== undefined,
      inFlight: pendingDispatchInFlight(send.id),
    },
  );
  const observation = sandboxObservation(
    dispatch.blocker ?? "none",
    environment,
  );
  const event =
    dispatch.wakeUnconfirmed &&
    (evidence?.result === "failed" || ended === "failed")
      ? "wake-failed"
      : observation;
  const plan = transitionPendingSend(
    pendingSendState(send, "none"),
    event,
    pendingSendFactsFor(send, environment),
  );
  const marked = Object.hasOwn(send, "landingSource");
  const polling = !marked && plan.effects.includes("poll");
  const refetch = row.refetch;
  useEffect(() => {
    if (!polling) return;
    return startVisibleInterval({
      tick: () => {
        void refetch();
      },
      intervalMs: READINESS_POLL_MS,
      fireOnShow: true,
    });
  }, [polling, refetch]);
  const retryRequested =
    send.retryRequest !== undefined &&
    send.retryRequest.id !== send.retryHandledId;
  const checkWake = useDispatchWakeCheck(send, dispatch, refetch);
  useEffect(() => {
    if (!owned || marked) return;
    const decision = usePendingSandboxSendStore
      .getState()
      .dispatchEvent(send.id, retryRequested ? "consume-retry" : event, {
        ...environment,
        retryAction: "send-again",
        retryObservation: observation,
        wakeInFlight:
          wakeRequested.current || dispatch.wakeUnconfirmed !== undefined,
      });
    if (decision === null) return;
    if (retryRequested) checkWake();
    if (decision.effects.includes("rehydrate"))
      rehydratePendingSandboxSend(send.id);
    if (decision.effects.includes("end-host")) {
      endPendingDispatch(send, dispatch, environment, row.row);
      return;
    }
    if (returnsPendingMessage(decision)) returnPendingSandboxSend(send.id);
    if (decision.state.blocker === "wake" || environment.host !== "resting")
      wakeRequested.current = false;
    if (!decision.effects.includes("wake") || wakeRequested.current) return;
    const wakeBoundary = usePendingSandboxSendStore
      .getState()
      .holdObservation(send.id, decision);
    if (wakeBoundary === null) return;
    wakeRequested.current = true;
    const controller = new AbortController();
    wake.current?.abort();
    wake.current = controller;
    void startSandboxWake(
      { client: queryClient, signal: controller.signal },
      binding,
      dispatch.input.hostId,
      "send",
    ).then((outcome) => {
      if (controller.signal.aborted) return;
      wake.current = null;
      const result = wakeResultEvent(outcome, wakeBoundary);
      if (result.observation.unconfirmed)
        wakeReadBoundary(
          result.observation.unconfirmed,
          sandboxListReadBoundary(),
        );
      if (outcome?.kind === "rested") {
        wakeRequested.current = false;
        const facts: PendingSendFacts = {
          ...environment,
          host: "resting",
          inFlight: pendingDispatchInFlight(send.id),
          observation: { ...result.observation, rested: true },
        };
        endPendingDispatch(send, dispatch, facts, null);
        return;
      }
      const settled = usePendingSandboxSendStore
        .getState()
        .dispatchEvent(send.id, result.event, {
          ...environment,
          wakeInFlight: true,
          observation: result.observation,
        });
      if (settled?.effects.includes("poll")) void refetch();
    });
  }, [
    binding,
    checkWake,
    dispatch,
    environment,
    event,
    observation,
    marked,
    owned,
    queryClient,
    refetch,
    row.row,
    send,
    retryRequested,
  ]);
  return {
    dispatchAllowed: owned && plan.effects.includes("dispatch"),
    wakeFailed: event === "wake-failed",
    environment,
  };
}

async function createSandboxChat(
  send: PendingSandboxSend,
  input: CreateChatMutationInput,
  createChat: CreateChatAsync,
  issueCurrent: PendingChatMutationInput["issueCurrent"],
): Promise<CreateChatResponseV12> {
  const { initialMessage, hostId, epicId, chatId } = input;
  const accountId = send.userId;
  const drafts = send.draftDeliveries;
  if (
    drafts === undefined ||
    initialMessage === undefined ||
    initialMessage === null
  )
    return createChat({ request: input, issueCurrent });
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

  const response = await createChat({ request: input, issueCurrent });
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
]);

/** A refusal is definite; every other failed response may have accepted the create. */
function handlePendingDispatchFailure(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  error: unknown,
): void {
  if (pendingDispatchRefusal(error)) {
    refusePendingDispatch(send, dispatch);
    sayPendingDispatchRefusal(send, error);
  } else {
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
      error.code === "E_FORK_BOUNDARY_NOT_PUBLISHED" ||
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
  else if (error instanceof HostRpcError && error.code === "removed-by-person")
    toastFromHostError(error, REMOVED_PROFILE_PIN_TEXT);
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
  // The host accepted the create: the send's own record keeps the message,
  // so a handoff that was not saved only loses the eager tile open.
  registerInitialChatHandoff({
    hostId: dispatch.input.hostId,
    userId: send.userId,
    epicId: send.epicId,
    chatId: dispatch.input.chatId,
    content: initialMessage.content,
    browserAnnotations: initialMessage.browserAnnotations,
    accountContext: initialMessage.accountContext,
    settings: dispatch.input.settings,
    worktreeIntent: null,
    placement: send.request.placement,
    opensNewTask: false,
    ...(send.draftDeliveries === undefined
      ? {}
      : { draftDeliveries: send.draftDeliveries }),
    messageId: initialMessage.messageId,
    clientActionId: initialMessage.clientActionId,
    createdAt: Date.now(),
  });
  useEpicCanvasStore.getState().markChatTitlePending(dispatch.input.chatId, "");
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
  response: CreateChatResponseV12,
  navigateNestedFocus: NavigateNestedFocus,
): void {
  if (send.request.kind === "chat") {
    if (response.initialTurnStarted === true) {
      useInitialChatHandoffStore.getState().markInitialTurnStarted(
        {
          hostId: dispatch.input.hostId,
          userId: send.userId,
          epicId: send.epicId,
        },
        dispatch.input.chatId,
      );
    }
    return;
  }
  if (send.request.kind !== "fork") return;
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
}): ReactNode {
  const send = usePendingSandboxSendStore(
    (state): PendingSandboxSend | null => state.sends[props.id] ?? null,
  );
  const stage = useStagedSandbox(pendingSendSurfaceKey(props.id));
  const target = stageTargetKind(stage ?? send?.stopStage, send);
  const row = usePendingSandboxRowFacts(
    props.dispatch.delivery.sandboxId,
    props.userId,
    props.dispatch.input.hostId,
    {
      sendId: props.id,
      target,
    },
  );
  const client = useHostClientForHostId(props.dispatch.input.hostId);
  const captureNeedsUpdate = usePendingCaptureNeedsHostUpdate(
    props.dispatch.input,
  );
  const settings = useSandboxSettingsStatus(row.row);
  if (send === null) return null;
  const environment = sandboxEnvironment(row, {
    ...UNKNOWN_PENDING_SEND_FACTS,
    clientReady: client !== null,
    settingsReady: pendingSettingsReady(settings, target),
    inFlight: pendingDispatchInFlight(props.id),
    wakeInFlight: props.dispatch.wakeUnconfirmed !== undefined,
    agentReady: true,
    modelReady: true,
  });
  const stored = pendingSendState(send, "none");
  // A marked claim shows what main recorded and serves, as legacy shows its own.
  const facts = Object.hasOwn(send, "landingSource")
    ? markedPendingSendFacts(props.id, environment, "served")
    : pendingSandboxSendFacts(props.id, environment);
  const { view } = transitionPendingSend(
    stored,
    sandboxObservation(props.dispatch.blocker ?? "none", environment),
    facts,
  );
  // The view can run ahead of the stored record, which is what a Retry asks.
  const retryable =
    view.canRetry &&
    transitionPendingSend(
      stored,
      "request-dispatch-retry",
      facts,
    ).effects.includes("request-dispatch-retry");
  const { evidence } = dispatchWakeEvidence(send, row);
  const checking = unconfirmedWake(props.dispatch, evidence, environment.host);
  if (
    !checking &&
    stage &&
    (view.line === "waiting" || view.line === "creating")
  )
    return <PendingStagedSendItem send={send} tabId={props.tabId} />;
  const title = dispatchTitle({
    checking,
    evidence,
    row: row.row,
    line: view.line,
    captureNeedsUpdate,
    kind: send.request.kind,
    stage,
    dispatch: props.dispatch,
    status: settings.data,
  });
  return (
    <div
      className="flex w-full flex-col gap-2"
      data-testid="pending-sandbox-send"
    >
      <div
        className="flex flex-wrap items-center gap-2 text-ui-xs"
        data-testid="pending-sandbox-dispatch"
      >
        {checking || STATIONARY_DISPATCH_LINES.has(view.line) ? null : (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        )}
        <span>{title}</span>
        <DispatchRemedies
          line={view.line}
          row={row.row}
          status={settings.data}
          dispatch={props.dispatch}
          userId={props.userId}
        />
        {checking ? (
          <>
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              onClick={() => {
                if (
                  !props.dispatch.wakeUnconfirmed?.source ||
                  props.dispatch.wakeUnconfirmed.resent ||
                  usePendingSandboxSendStore
                    .getState()
                    .requestDispatchRetry(props.id) === null
                )
                  void row.refetch();
              }}
            >
              {CHECK_AGAIN}
            </Button>
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              onClick={() =>
                openSandboxDetails(props.dispatch.delivery.sandboxId)
              }
            >
              {DETAILS}
            </Button>
          </>
        ) : null}
        {!checking && retryable ? (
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
      <PendingSendMessage send={send} />
    </div>
  );
}

/** What a finished wake tells the send: an awake, rested or unanswered wake
 * is observed through the row; anything else failed with its server code. */
function wakeResultEvent(
  outcome: SandboxWakeAnswer | null,
  requestedAt: number,
): {
  readonly event: "observe" | "wake-failed";
  readonly observation: Extract<
    PendingSandboxObservation,
    { kind: "wake-result" }
  >;
} {
  const unconfirmed =
    outcome?.kind === "unconfirmed" ? { ...outcome, requestedAt } : undefined;
  const failureCode =
    outcome?.kind === "failed" || outcome?.kind === "operation-failed"
      ? (outcome.failureCode ?? undefined)
      : undefined;
  return {
    event:
      outcome?.kind === "awake" || outcome?.kind === "rested" || unconfirmed
        ? "observe"
        : "wake-failed",
    observation: { kind: "wake-result", requestedAt, unconfirmed, failureCode },
  };
}

/** An older read cannot turn the previous operation into a fresh refusal. */
function dispatchWakeEvidence(
  send: PendingSandboxSend,
  { row, observation }: PendingSandboxRowFacts,
): {
  evidence: SandboxOperationEvidence | null;
  ended: "failed" | "rested" | null;
  observed: PendingSandboxObservation;
} {
  const held = send.dispatch?.wakeUnconfirmed;
  const baseline = wakeBaseline(row, held ?? null);
  if (
    !row ||
    baseline !== "other" ||
    (held && observation.kind !== "wake-result")
  )
    return { evidence: null, ended: null, observed: observation };
  const evidence = sandboxStartEvidence(row);
  const ended =
    held?.source !== undefined || held?.previousAt !== undefined
      ? restedWithoutEvidence(row, held.previousAt)
      : null;
  if (observation.kind !== "wake-result")
    return { evidence, ended, observed: observation };
  return {
    evidence,
    ended,
    observed: {
      ...observation,
      unconfirmed: serverWake(held, evidence, row),
      rested: ended === "rested" ? true : undefined,
      failureCode: row.failureCode ?? row.operation?.outcomeDetail ?? undefined,
    },
  };
}

/** A server report replaces the local loss. It can settle on a later
 * operation, but no longer authorizes another local press. */
function serverWake(
  held: UnconfirmedWake | undefined,
  evidence: SandboxOperationEvidence | null,
  row: SandboxSummary,
): UnconfirmedWake | undefined {
  if (
    !held ||
    evidence?.result !== "unproved" ||
    (held.source === undefined && row.operation?.at === held.previousAt)
  )
    return undefined;
  return {
    kind: "unconfirmed",
    name: row.displayName,
    requestedAt: held.requestedAt,
    previousAt: row.operation?.at,
    evidence,
  };
}

function unconfirmedWake(
  dispatch: PendingSandboxSendDispatch,
  evidence: SandboxOperationEvidence | null,
  host: PendingSendFacts["host"],
): boolean {
  if (evidence) return evidence.result === "unproved";
  return dispatch.wakeUnconfirmed !== undefined && host !== "awake";
}

interface DispatchLineProps {
  readonly line: PendingSendView["line"];
  readonly row: SandboxSummary | null;
  readonly status: EnvironmentStatusResponseV11 | undefined;
  readonly dispatch: PendingSandboxSendDispatch;
}

function dispatchTitle(
  props: DispatchLineProps & {
    readonly checking: boolean;
    readonly evidence: SandboxOperationEvidence | null;
    readonly captureNeedsUpdate: boolean;
    readonly kind: PendingSandboxSendRequest["kind"];
    readonly stage: StagedSandbox | null;
  },
): ReactNode {
  const { row, evidence, line } = props;
  if (props.checking)
    return (
      <UnconfirmedStartLine
        name={row?.displayName ?? props.dispatch.wakeUnconfirmed?.name ?? ""}
        evidence={evidence ?? props.dispatch.wakeUnconfirmed?.evidence}
      />
    );
  if (line === "not-sent" && row && evidence?.result === "failed")
    return sandboxOperationMessage(row.displayName, evidence);
  if (props.captureNeedsUpdate) return CAPTURE_HOST_UPDATE_LINE;
  if (line === "settings") return pendingSettingsTitle(row, props.status);
  return (
    <PendingDispatchLine
      kind={props.kind}
      line={line}
      row={row}
      wakeRefusal={
        stagedWakeRefusalMessage(props.stage, row) ??
        wakeRefusalMessage(props.dispatch.wakeFailureCode, row)
      }
    />
  );
}

function DispatchRemedies(
  props: DispatchLineProps & { readonly userId: string | null },
): ReactNode {
  return (
    <>
      {props.line === "settings" ? (
        <PendingDispatchSettingsDetail row={props.row} status={props.status} />
      ) : null}
      {props.line === "credits" ||
      (props.line === "settings" &&
        (props.row?.guestConfigured === false ||
          sandboxApplyFailed(props.status))) ? (
        <PendingDispatchRemedy
          id={props.dispatch.delivery.sandboxId}
          userId={props.userId}
          row={props.row}
          failure={props.line}
        />
      ) : null}
    </>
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
  status: EnvironmentStatusResponseV11 | undefined,
): string {
  if (row === null) return WAITING_FOR_SANDBOX;
  const configuration =
    status?.principal?.kind === "team" ? status.principal.teamName : "Personal";
  if (!sandboxApplyFailed(status) && row.guestConfigured !== false)
    return sandboxApplyingSettings(status) && status?.principal
      ? APPLYING_SETTINGS
      : WAITING_FOR_SANDBOX;
  return sandboxSettingsFailureLine(row.displayName, configuration, "SBX-0520");
}

function PendingDispatchSettingsDetail(props: {
  readonly row: SandboxSummary | null;
  readonly status: EnvironmentStatusResponseV11 | undefined;
}): ReactNode {
  if (!sandboxApplyFailed(props.status) && props.row?.guestConfigured !== false)
    return null;
  return (
    <div className="flex w-full flex-col gap-1">
      <p>Compute is charged while it is awake.</p>
      <p>
        {sandboxSettingsStepsLine(
          sandboxSettingsEvidence(
            props.status?.items ?? [],
            props.row?.guestConfigured ?? null,
          ),
        )}
      </p>
      <p>Your message waits until they apply.</p>
    </div>
  );
}

function pendingDispatchLineCopy(
  kind: PendingSandboxSendRequest["kind"],
  line: Exclude<PendingSendView["line"], "settings" | "not-sent">,
): string {
  const message = kind === "message";
  const copy: Readonly<
    Record<Exclude<PendingSendView["line"], "settings" | "not-sent">, string>
  > = {
    hidden: "",
    waiting: WAITING_FOR_SANDBOX,
    creating: message ? "Sending message…" : "Creating agent…",
    uncertain: message
      ? "Couldn't confirm the message was sent."
      : "Couldn't confirm the agent was created.",
    credits: "Add credits to resume this sandbox.",
    model: "Waiting for a model…",
    provider: "Waiting for the agent…",
    delivered: message ? "Message sent." : "Agent ready.",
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
  if (props.line === "not-sent")
    return props.wakeRefusal ?? notSentWakeLine(props.row);
  return pendingDispatchLineCopy(props.kind, props.line);
}

/**
 * The wake that wasn't sent names its verb: a rolled-back wake's operation
 * says where it started, otherwise the row's state chose the verb sent.
 */
function notSentWakeLine(row: SandboxSummary | null): string {
  const operation = row?.operation ?? null;
  const evidenceVerb = operation?.evidence?.verb;
  const verb =
    (operation?.outcomeCause === "failure"
      ? wakeVerbFor(operation.fromState)
      : null) ??
    (evidenceVerb === "start" || evidenceVerb === "resume"
      ? evidenceVerb
      : null) ??
    wakeVerbFor(row?.state ?? null);
  return verb === "start"
    ? "Couldn't start this sandbox."
    : "Couldn't resume this sandbox.";
}

function PendingDispatchCreditsLine(props: {
  readonly kind: PendingSandboxSendRequest["kind"];
  readonly row: SandboxSummary | null;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const configuration =
    props.row === null
      ? null
      : sandboxConfigurationOf(props.row, configurations);
  const offersAddCredits = useOffersAddCredits(configuration);
  // Not known whose: a team's row (only a team agent sandbox names a creator)
  // reads as the sandbox page's header does for a team it cannot name; a row
  // not in hand, or one that may be the person's own, has no line.
  if (configuration === null)
    return props.row !== null && props.row.createdBy !== null
      ? unnamedTeamCreditsRanOut(configurations.complete)
      : null;
  if (configuration.kind === "team" && !offersAddCredits)
    return teamCreditsRanOutLine(configuration.teamName);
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
  const configuration =
    props.row === null
      ? null
      : sandboxConfigurationOf(props.row, configurations);
  const billingUrlOf = useBillingUrlOf();
  const openLink = useOpenLink();
  const addCredits =
    useOffersAddCredits(configuration) && props.failure === "credits";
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
        if (addCredits && configuration !== null)
          void openLink(billingUrlOf(configuration), "account", null);
        else openSandboxDetails(props.id);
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
 * place, with its remedies; the message is kept on every branch.
 */
export function PendingSandboxSendStrip(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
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
  return (
    <>
      <StoppedSandboxSendReceiptStrip
        epicId={props.epicId}
        tabId={props.tabId}
      />
      {ids.length === 0 ? (
        <RestedTaskMessageLine epicId={props.epicId} tabId={props.tabId} />
      ) : (
        <div
          className="flex w-full flex-col gap-3 px-4 py-3"
          data-testid="pending-sandbox-sends"
        >
          {ids.map((id) => (
            <PendingSendItem key={id} id={id} tabId={props.tabId} />
          ))}
        </div>
      )}
    </>
  );
}

/** A bound send's setup and pending bubble stay beside that chat on every copy. */
export function PendingSandboxSendForChat(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly tabId: string;
}): ReactNode {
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
      />
      {ids.map((id) => (
        <PendingSendItem key={id} id={id} tabId={props.tabId} />
      ))}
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
  return {
    legacy: ready && canWithdrawPendingSandboxSend(id),
    marked: ready && canCancelMarkedPendingSandboxSend(id),
  };
}

/**
 * The person's Cancel of a confirmed, unclaimed marked send: main records the
 * return, and the message goes back to its Start-page draft, as a legacy
 * Cancel records its receipt. Held or uncertain leaves the row and its Cancel.
 */
function cancelMarkedPendingSend(send: PendingSandboxSend): void {
  const accountId = send.userId;
  void returnMarkedPendingSandboxSend(
    send.id,
    { ended: null },
    () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
  ).then(
    (returned) => {
      const left = readPendingSandboxSend(send.id);
      if (returned && left === null)
        recordCancelledSandboxSend(send, {
          kind: "landing-draft",
          draftId: pendingSandboxRecoveryDraftId(send.id),
        });
      // Main kept the message here: the row and its Cancel stay.
      else if (!returned && left !== null && left.returnRequested === undefined)
        toast.error("Couldn't cancel this message.");
    },
    () => undefined,
  );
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
 * picker. Each opens the draft, where legacy opens the task composer.
 */
function markedGiveBackActions(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly rowState: HostSandboxState | null;
  readonly router: KeybindingRouter | null;
  readonly startPageKey: string;
}): MarkedGiveBackActions {
  const { send, stage, rowState, router, startPageKey } = input;
  const accountId = send.userId;
  const returnedDraftId = pendingSandboxRecoveryDraftId(send.id);
  const current = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === accountId;
  const giveBack = (
    destination: ReturnedSandbox | null,
    opened: () => void,
  ): void => {
    void returnMarkedPendingSandboxSend(
      send.id,
      { ended: null, destination },
      current,
    ).then(
      (returned) => {
        if (!returned) {
          if (
            Object.hasOwn(usePendingSandboxSendStore.getState().sends, send.id)
          )
            toast.error("Couldn't give this message back.");
          return;
        }
        openMarkedReturnedDraft(send.id, router);
        opened();
      },
      () => undefined,
    );
  };
  return {
    onChangeShape: () => {
      const destination = { target: stage.target, clientRequestId: null };
      giveBack(destination, () =>
        whenStartPageStaged(startPageKey, returnedDraftId, stage.target, () =>
          openStagedShapeSheet(startPageKey),
        ),
      );
    },
    onChooseAnotherHost: () => giveBack(null, () => undefined),
    onChooseModel: () => {
      const pick = returnedSandboxPick(send, stage, rowState);
      giveBack(
        {
          target: pick.target,
          clientRequestId: pick.kind === "stage" ? pick.clientRequestId : null,
        },
        () => whenStartPagePicker(startPageKey, returnedDraftId),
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
  const landing = useSyncExternalStore(subscribePendingSandboxLandings, () =>
    pendingSandboxLandingInFlight(props.id),
  );
  if (send === null) return null;
  // An unconfirmed marked send its landing left is settled by its task
  // lookup alone: its task may hold the message already, so it offers no
  // give-back, Stop or change here.
  if (
    !landing &&
    Object.hasOwn(send, "landingSource") &&
    !send.epicConfirmed &&
    (send.dispatch ?? null) === null &&
    send.returnRequested === undefined
  )
    return null;
  if (send.returnRequested !== undefined)
    return <PendingMessageReturnItem send={send} />;
  const dispatch = send.dispatch ?? null;
  if (dispatch === null)
    return <PendingStagedSendItem send={send} tabId={props.tabId} />;
  return (
    <PendingDispatchItem
      id={send.id}
      userId={send.userId}
      dispatch={dispatch}
      tabId={props.tabId}
    />
  );
}

const RETURN_REFUSED = "Couldn't return your message. It is still kept here.";

function ReturnRefusedNotice(props: { readonly failed: boolean }): ReactNode {
  if (!props.failed) return null;
  return (
    <p role="status" className="text-ui-xs text-muted-foreground">
      {RETURN_REFUSED}
    </p>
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
    <div
      className="flex w-full flex-col gap-2"
      data-testid="pending-sandbox-send"
    >
      <p role="status" className="text-ui-xs text-muted-foreground">
        {failed ? RETURN_REFUSED : "Returning your message…"}
      </p>
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        aria-busy={!failed}
        disabled={!failed}
        onClick={() => {
          setFailed(false);
          setAttempt((value) => value + 1);
        }}
      >
        Cancel the message
      </Button>
      <PendingSendMessage send={send} />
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

/** Manual stage retries preserve the captured failure until the runner has read it. */
function executePendingStageRetry(
  plan: PendingStageObservation,
  runner: StagedSandboxRunner,
): void {
  const { send, stage, action, retrySource } = plan;
  let fresh = false;
  if (action === "retry-creation") fresh = true;
  else if (action === "retry-stage") fresh = stagedCreateNeedsFreshKey(stage);
  runner(pendingSendSurfaceKey(send.id), fresh, {
    taskId: send.epicId,
    ...(retrySource === "press" ? { press: true as const } : {}),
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
            if (id !== null) return;
            if (desktopUndeliveredSends())
              toast.error("Couldn't retry this message.");
            else notifySandboxDraftSaveFailed();
          });
      }
      executePendingStageDecision(
        {
          send: sends[send.id],
          stage: current,
          action,
          retrySource: "press",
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
  } catch (error) {
    if (error instanceof SandboxUnansweredError) return;
    const failed = pendingStopDecision(id, "stop-failed", "unknown", boundary);
    if (failed?.outcome === "applied") {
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
  if (outcome.kind === "settled" && isSandboxAtRest(outcome.state))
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

function PendingStopLine(props: {
  readonly row: SandboxSummary | undefined;
  readonly name: string;
  readonly sandboxId: string;
  readonly configuration: StageConfiguration;
  readonly costLine: string;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly canWithdraw: boolean;
  readonly stop: () => void;
}): ReactNode {
  const operation = useSandboxOperation(props.row ?? props.sandboxId);
  const retry = props.canWithdraw ? props.stop : null;
  const checkAgain = useSandboxActionCheck(props.sandboxId, "stop", retry);
  if (operation?.kind === "evidence" && operation.verb === "stop") {
    return (
      <SandboxOutcomeLine
        sandboxId={props.sandboxId}
        name={props.name}
        outcome={operation}
        onCheck={() => void checkAgain()}
        onRetry={retry}
      />
    );
  }
  const failure =
    operation?.kind === "failed" && operation.verb === "stop" && !props.pending
      ? operation
      : null;
  return (
    <div data-testid="sandbox-setup-line" className="flex flex-col gap-2">
      <p className="m-0">{props.costLine}</p>
      {failure !== null ? (
        <SandboxOperationFailure
          sandboxId={props.sandboxId}
          name={props.name}
          configuration={props.configuration}
          operation={failure}
          busy={props.pending}
          onRetry={retry}
        />
      ) : (
        <PendingStopFallback
          name={props.name}
          sandboxId={props.sandboxId}
          pending={props.pending}
          failed={props.failed}
          canWithdraw={props.canWithdraw}
          stop={props.stop}
        />
      )}
    </div>
  );
}

/** A held Stop stays readable while its outcome is pending or no longer cached. */
function PendingStopFallback(props: {
  readonly name: string;
  readonly sandboxId: string;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly canWithdraw: boolean;
  readonly stop: () => void;
}): ReactNode {
  return (
    <>
      <span>
        {!props.failed || props.pending
          ? stoppingSandboxLine(props.name)
          : `${couldntStopLine(props.name)} · ${sandboxSupportReference("stop")}`}
      </span>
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
            onClick={() => openSandboxDetails(props.sandboxId)}
          >
            {DETAILS}
          </Button>
        ) : null}
      </div>
    </>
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
      void returnPendingSandboxMessage(send.id, false, true).catch(
        () => undefined,
      );
      openActiveModelPickerForHarness("traycer", null);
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
 * composer's chip will not show its host.
 */
function usePendingGiveBackLabel(
  send: PendingSandboxSend,
  taskDraftOccupied: boolean,
): string {
  const taskKey = newConversationSurfaceKey(send.epicId);
  const startPageKey = useComposerSurfaceHostKey();
  const taskPin = useSurfaceHostPinWithDefault(
    taskKey,
    useEpicSessionHostIdForEpic(send.epicId),
  );
  const startPagePin = useComposerSurfaceHostPin();
  const toDrafts =
    !send.epicConfirmed || (send.request.kind === "chat" && taskDraftOccupied);
  const destinationStage = useStagedSandbox(toDrafts ? startPageKey : taskKey);
  const destinationPin = toDrafts ? startPagePin : taskPin;
  return useStageFallbackHostLine(
    destinationStage === null ? destinationPin.resolvedHostId : null,
  );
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
      modelPickerHarnessId: "traycer",
    });
  };
}

function PendingStagedSendItem(props: {
  readonly send: PendingSandboxSend;
  readonly tabId: string;
}): ReactNode {
  const { send } = props;
  const [returnRefused, setReturnRefused] = useState(false);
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
  const giveBackLabel = usePendingGiveBackLabel(send, taskDraftOccupied);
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
  const facts = useSetupLineFacts(stage);
  const runner = useStagedSandboxRunner();
  const retrySend = usePendingStagedSendRetry(send, runner);
  const sandboxId = stage?.createdSandboxId ?? "";
  const verb = useSandboxVerb(sandboxId);
  const activeVerbs = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.verb(sandboxId),
  });
  const sandboxList = useSandboxList();
  const { openTile } = useEpicTileNavigation();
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
        press: true,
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
        openTile(
          tileIntent(
            mintPendingSandboxTerminalTile({ ...target, epicId }, send.id),
            { tabId: props.tabId },
            "explicit",
            "direct_ui",
          ),
          provenance,
        );
      },
    }),
    [epicId, openTile, send.id, props.tabId],
  );
  const newHost = useNewHostActions(
    surfaceKey,
    stage?.createdHostId ?? null,
    terminal,
    run,
  );
  useOpenTerminalWhenUp(send, stage, newHost.onOpenTerminal);
  if (stage === null || facts === null) {
    return <PendingSendMessage send={send} />;
  }
  const sandbox = sandboxList.data?.sandboxes.find(
    (row) => row.id === stage.createdSandboxId,
  );
  const rowState = sandbox?.state ?? null;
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
      },
      () => sandboxList.refetch({ cancelRefetch: false }),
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
      markedGiveBackActions({ send, stage, rowState, router, startPageKey }),
    chooseModel,
    backToComposer,
  });
  const lineRemedies = pendingMessageRemedies(send, {
    onChooseModel: giveBacks.onChooseModel,
    onChooseAnotherHost: giveBacks.onChooseAnotherHost,
    chooseAnotherHostLabel: giveBackLabel,
  });
  return (
    <div
      className="flex w-full flex-col gap-2"
      data-testid="pending-sandbox-send"
    >
      {pendingSendState(send, stageBlocker(stage)).blocker === "stop" ? (
        <PendingStopLine
          row={sandbox}
          name={name}
          sandboxId={sandboxId}
          configuration={stage.target.configuration}
          costLine={facts.costLine}
          pending={verb.isPending || activeVerbs > 0}
          failed={verb.error !== null || isStopFailure(stage.failure)}
          canWithdraw={giveBacks.canWithdraw}
          stop={stop}
        />
      ) : (
        <PendingSendSetupLine
          request={send.request}
          harnessId={send.settings.harnessId}
          withdrawalAllowed={giveBacks.canWithdraw}
          stage={stage}
          name={name}
          facts={facts}
          actions={{
            onCancel: () => {
              if (marked) {
                cancelMarkedPendingSend(send);
                return;
              }
              if (send.request.kind === "message") {
                void returnPendingSandboxMessage(send.id, false, true).then(
                  (result) =>
                    setReturnRefused(result.kind === "return-refused"),
                  () => setReturnRefused(true),
                );
                return;
              }
              const returned = backToComposer(
                false,
                returnedSandboxPick(send, stage, rowState),
              );
              if (
                !Object.hasOwn(
                  usePendingSandboxSendStore.getState().sends,
                  send.id,
                )
              )
                recordCancelledSandboxSend(send, returned);
              else if (send.request.kind === "chat")
                setReturnRefused(
                  returned.kind === "none" ||
                    returned.kind === "return-refused",
                );
            },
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
            onOpenTerminal: terminalOpenButtonAction(newHost.onOpenTerminal),
            onChooseModel: lineRemedies.onChooseModel,
          }}
        />
      )}
      <ReturnRefusedNotice failed={returnRefused} />
      <PendingSendMessage send={send} />
    </div>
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
  readonly actions: SandboxSetupLineActions;
}): ReactNode {
  const { request, actions, stage, ...line } = props;
  const captureNeedsUpdate = usePendingCaptureNeedsHostUpdate({
    hostId: stage.createdHostId,
    initialMessage: request.kind === "chat" ? request : null,
  });
  return (
    <SandboxSetupLine
      {...line}
      stage={hasSavedApplyingStep(stage) ? { ...stage, step: "woken" } : stage}
      actions={
        request.kind === "message"
          ? { ...actions, onChangeShape: null }
          : actions
      }
      notSentMessage={captureNeedsUpdate ? CAPTURE_HOST_UPDATE_LINE : undefined}
    />
  );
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
  readonly hostId: string | null;
  readonly ready: boolean;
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
  const hostId = stage?.createdHostId ?? null;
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
    hostId,
    ready: watching && stage?.phase === "handoff" && sandboxRow.ready,
    environment: sandboxRow.environment,
  };
}

/**
 * `Open terminal instead`: the terminal opens here once the sandbox is up,
 * and the send ends with it.
 */
function useOpenTerminalWhenUp(
  send: PendingSandboxSend | null,
  stage: StagedSandbox | null,
  openTerminal: ((provenance: NestedFocusProvenance) => void) | null,
): void {
  const sendId = send?.request.kind === "terminal" ? send.id : null;
  const userId = send?.userId ?? null;
  const surfaceKey = sendId === null ? "" : pendingSendSurfaceKey(sendId);
  const owned = usePendingTerminalOwnership(sendId, userId, surfaceKey);
  const sandboxRow = usePendingTerminalSandbox(send, stage, owned);
  const hostId = sandboxRow.hostId;
  const terminalReady = sandboxRow.ready && openTerminal !== null;
  useEffect(() => {
    if (!terminalReady || sendId === null) return;
    const { sends } = usePendingSandboxSendStore.getState();
    if (!Object.hasOwn(sends, sendId)) return;
    const current = sends[sendId];
    const currentStage = readStagedSandbox(surfaceKey);
    const decision = transitionPendingSend(
      pendingSendState(current, stageBlocker(currentStage)),
      "observe",
      pendingSandboxSendFacts(sendId, {
        ...sandboxRow.environment,
        clientReady: true,
        stageStatus: currentStage?.phase ?? "missing",
        stageCurrent:
          currentStage?.createdHostId === hostId &&
          currentStage.phase === "handoff",
      }),
    );
    if (!decision.effects.includes("open-terminal")) return;
    // Readiness may resume a persisted ask; it is not a new button click.
    openTerminal("automatic");
    completePendingSandboxTerminal(sendId);
  }, [
    hostId,
    openTerminal,
    sandboxRow.environment,
    sendId,
    surfaceKey,
    terminalReady,
  ]);
}

/**
 * Ends the send and puts the message back in this task's new-agent
 * composer, opened unnamed so its picker stays live. `pick` keeps it on the
 * sandbox the send was made on (a Stop's give-back, Cancel, a model
 * recovery), staged when it rests so the composer's Send wakes it again;
 * `null` leaves the person to pick a host. `restage` stages the same
 * sandbox's shape there, for a shape change. A fork has no message to put
 * back: it ends, and the chat it came from is where to fork again.
 */
function endSendBackToComposer(input: {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly tabId: string;
  readonly restage: boolean;
  readonly pick: ReturnedSandboxPick | null;
  readonly modelPickerHarnessId?: GuiHarnessId;
}): ReturnedPendingSandboxSend {
  const { send } = input;
  if (
    input.modelPickerHarnessId !== undefined &&
    isNewConversationDraftOccupied(
      useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId],
      send.userId,
    )
  )
    return { kind: "none" };
  const returned =
    input.pick === null
      ? returnPendingSandboxSend(send.id)
      : returnPendingSandboxSendToSandbox(send.id, input.pick);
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
  const row =
    useSandboxList().data?.sandboxes.find(
      (candidate) => candidate.id === sandboxId,
    ) ?? null;
  if (delivered === null || delivered.delivery === null) return null;
  return (
    <SandboxReadyLine
      name={row?.displayName ?? stagedSandboxFallbackName(delivered.text)}
      readySeconds={delivered.delivery.readySeconds}
      idleMinutes={row?.idleMinutes ?? null}
    />
  );
}
