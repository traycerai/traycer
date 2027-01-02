import { usePendingTaskStatus } from "@/hooks/host/use-pending-task-status";
/**
 * The background worker that delivers messages waiting for a sandbox. It runs
 * from the app's start, so this file and what it imports may draw nothing: an
 * import of a chat's parts here puts them back into the app's first download.
 */
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
import { heldBackAnswer } from "@/lib/chats/held-back-message";
import { tellHostOwnerChanged } from "@/lib/host/host-owner-notice";
import {
  stagedSandboxOwner,
  stagedSandboxOwnerChanged,
  stageUnderNewOwner,
} from "@/lib/sandboxes/sandbox-owner-change";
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
import { accountContextSchema } from "@traycer/protocol/common/schemas";
import type { PendingStageRetryRequest } from "@/lib/sandboxes/pending-stage-storage";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { resolveAnnotationImageAtoms } from "@/lib/composer/annotation-image-atoms";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import {
  settleDesktopChatDraftSend,
  trackDesktopChatDraftSend,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import {
  useSandboxSettingsStatus,
  type SandboxSettingsStatusNow,
} from "@/hooks/sandboxes/use-sandbox-settings-status";
import {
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
import {
  pendingSandboxSendActionId,
  pendingSandboxSendChatId,
  pendingSandboxSendMessageId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useStore } from "zustand";
import { usePreparingDeliveries } from "./preparing-deliveries";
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
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  useAsksAgentsEarly,
  useReadinessAfterEarlyCheck,
} from "@/components/sandboxes/use-early-agent-check";
import {
  queueOwnerBlobClient,
  useEarlyImageUpload,
} from "@/components/sandboxes/use-early-image-upload";
import { StoppedSandboxSendReceipts } from "@/components/sandboxes/stopped-sandbox-send-receipts";
import { useStagedSandboxRunner } from "@/components/composer/use-staged-sandbox-send";
import { chatForkTargetSupport } from "@/components/chat/chat-fork-target";
import { resolveBase64ByHash } from "@/components/home/hooks/use-landing-composer-actions";
import {
  useEpicCreateChatForPendingSandbox,
  type CreateChatMutationInput,
  type PendingChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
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
  recordCancelledSandboxSend,
  recordRecoveredSandboxSend,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { type SandboxWakeOutcome } from "@traycer-clients/shared/host-client/sandbox-control";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  chatOpencodeLine,
  isOpencodeFamilyHarness,
} from "@/lib/chat/opencode-line";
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
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  hostCreatesChatWithAnnotations,
  readNegotiatedMethodVersion,
} from "@/lib/host/read-negotiated-method-version";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import { holdMarkedWakeBoundary } from "@/lib/sandboxes/pending-stage-authority";
import {
  canCancelMarkedPendingSandboxSend,
  endMarkedPendingSandboxSend,
  landingGiveBackShape,
  returnMarkedPendingSandboxSend,
  stagedSandboxDestination,
  confirmExistingMarkedSend,
  dropSourcePresentMarkedSend,
  dropTakenSourceMarkedSend,
  markedSourceStillPresent,
  afterSandboxReturn,
  cameBack,
  returnPendingSandboxMessage,
  returnPendingSandboxSend,
  returnPendingSandboxSendToSandbox,
  resumePendingSandboxMessageReturn,
  resumePendingSandboxMessageReturnAfterCurrent,
  resumePendingSandboxMessageReturnOnMount,
  capturePendingLandingReturnWake,
  type PendingLandingReturnWake,
  returnPendingSandboxSendOnItsSandbox,
  pendingSandboxRecoveryDraftId,
  requestedAgentReadiness,
  stagedChatAgentReadiness,
  type ReturnedPendingSandboxSend,
  type RequestedAgentReadiness,
} from "@/lib/sandboxes/pending-sandbox-send";
import { SANDBOX_CAPACITY_WAIT_CANCELLED } from "@traycer/protocol/host/sandbox-control";
import {
  reportableErrorToast,
  reportableWarningToast,
} from "@/lib/reportable-error-toast";
import {
  AGENT_CHAT_NOTICE,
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
import {
  OlderComputerError,
  olderComputerNotice,
} from "@/lib/bots-in-tasks/older-computer";
import { hostRunsOlderTraycer } from "@/lib/host/older-host";
import { dropDeliveredNewBotPin } from "@/lib/composer/new-bot-pick";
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
  stagedRunActive,
  pendingProbePauseMs,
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
  stagedSandboxProvedGone,
  useStagedSandbox,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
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
  type PendingSendObservation,
  type PendingSendFacts,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import {
  stageBlocker,
  pendingSendFactsFor,
  executePendingStageRun,
  useWatchedSandboxRow,
  sameHandoffTarget,
  type ConfirmedClaim,
  sandboxObservation,
  READINESS_POLL_MS,
  executePendingStageDecision,
  type PendingStageObservation,
  retryAimsAtGoneSandbox,
  clearPendingSandboxFailure,
  claimedStartCurrent,
  isCurrentHandoff,
  CAPTURE_HOST_UPDATE_LINE,
  confirmedClaimEpisodes,
  mayHaveIssued,
  returnedSandboxPick,
  usePendingSandboxRowFacts,
  sandboxEnvironment,
  claimSettingsReady,
} from "@/components/sandboxes/pending-sandbox-send-facts";
import { KeptPicksAfterSend } from "@/components/sandboxes/kept-picks-after-send";
import { afterOpeningComposed } from "@/lib/sandboxes/opening-tile-place";
import {
  deliverOpeningSend,
  followOpeningSends,
} from "@/lib/sandboxes/opening-send-delivery";
import { followTypedCopies } from "@/lib/sandboxes/opening-typed-copy";
import { followStartPageOpenings } from "@/lib/sandboxes/start-page-opening";
import { isDocumentVisible } from "@/lib/dom/document-visibility";
import {
  readOpeningSend,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";
import { useNewChatDraftHost } from "@/hooks/epic/use-new-chat-draft-host";

/**
 * A claimed message goes out on a list read sent after its claim, so that read
 * is asked for at once and again soon, but only this long after the claim.
 */
const DELIVERY_POLL_MS = 500;
const DELIVERY_POLL_WINDOW_MS = 10_000;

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
  const { epicId, id } = send;
  return useMemo(
    () =>
      teamId === null || taskAttachedThisRun(epicId, teamId)
        ? null
        : () => {
            const readStage = () =>
              readStagedSandbox(pendingSendSurfaceKey(id));
            const asked = readStage();
            return attachEnvironment({
              epicId,
              teamId,
              operation: takeOperation === null ? null : takeOperation(),
              // The send can go back, and its stage with it, before this ends.
              ownerKept: () =>
                readPendingSandboxSend(id) !== null &&
                !stagedSandboxOwnerChanged(readStage() ?? asked),
            });
          },
    [attachEnvironment, epicId, id, takeOperation, teamId],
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
        // Its own driver gives it back, and says why.
        if (sendOwnerChanged(send.id)) {
          setChecked(true);
          return;
        }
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

/** A send going back to Drafts, and whether its sandbox's new owner is why. */
interface RecoveredReturn {
  readonly send: PendingSandboxSend;
  readonly newOwner: boolean;
}

/**
 * Sends going back to Drafts with nobody at the keyboard. Whichever finishes
 * the return, its caller or the return driver, says where the message went,
 * and that a new owner sent it back.
 */
const recoveredReturns = new Map<string, RecoveredReturn>();

function signedInAs(userId: string | null): boolean {
  return (useAuthStore.getState().profile?.userId ?? null) === userId;
}

function recordRecoveredReturn(
  id: string,
  returned: ReturnedPendingSandboxSend,
): void {
  const back = recoveredReturns.get(id);
  if (back === undefined || returned.kind !== "landing-draft") return;
  recoveredReturns.delete(id);
  recordRecoveredSandboxSend(back.send, returned);
  if (back.newOwner && signedInAs(back.send.userId)) tellHostOwnerChanged();
}

/**
 * Gives a marked send back to Drafts and says why and where. Resolves whether
 * it goes back: once main recorded the return, its own driver finishes it.
 */
async function returnMarkedSendToDrafts(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  notice: MarkedReturnNotice | "new-owner" | null,
): Promise<boolean> {
  const sameAccount = (): boolean => signedInAs(send.userId);
  const newOwner = notice === "new-owner";
  // A return under way already keeps its own entry.
  const underWay = recoveredReturns.has(send.id);
  if (!underWay) recoveredReturns.set(send.id, { send, newOwner });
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
    if (!underWay) recoveredReturns.delete(send.id);
    return false;
  }
  if (notice !== null && !newOwner && sameAccount())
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
    notice: MarkedReturnNotice | "new-owner" | null,
  ): void => {
    logLandingSendStop("left-send", {
      pendingId: send.id,
      step: "give-back",
      reason,
    });
    void dropTakenSourceMarkedSend(send.id, sameAccount).then(
      async (dropped) => {
        const destination =
          notice === "new-owner" && stage !== null
            ? stageUnderNewOwner(stage)
            : stage;
        if (
          dropped ||
          (await returnMarkedSendToDrafts(send, destination, notice))
        )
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
        if (sendOwnerChanged(send.id)) giveBack("new-owner", "new-owner");
        else if (stagedAttachRefused(error))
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
 * Gives a message back that waited while its sandbox changed owner: one to a
 * chat stays there as "Not sent", a first message goes to its box, still on
 * that sandbox. A claimed one is not touched, and a terminal or a fork carries
 * no message.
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
    void returnMarkedSendToDrafts(send, stageUnderNewOwner(stage), "new-owner");
    return;
  }
  if (send.request.kind === "message") {
    void returnPendingSandboxMessage(id, false, false).then(
      (returned) => afterSandboxReturn(id, returned, tellCameBack),
      () => undefined,
    );
    return;
  }
  const { request } = send;
  // A return already asked for keeps its own reason.
  if (request.kind !== "chat" || send.returnRequested !== undefined) return;
  const named = stageUnderNewOwner(stage);
  const returned =
    named === null
      ? returnPendingSandboxSend(id)
      : returnPendingSandboxSendToSandbox(
          id,
          returnedSandboxPick(send, named, "awake"),
        );
  afterSandboxReturn(id, returned, (completed) => {
    // One with a capture is put in Drafts later, by then out of sight.
    if (
      completed.kind === "landing-draft" &&
      (request.browserAnnotations?.length ?? 0) > 0
    )
      recordCancelledSandboxSend(send, completed);
    tellCameBack(completed);
  });
}

function tellCameBack(returned: ReturnedPendingSandboxSend): void {
  if (cameBack(returned)) tellHostOwnerChanged();
}

/**
 * The kind of the chat a held message is for, as its tile names it; `chat`
 * for a send that makes a new chat, which has no kind yet.
 */
function pendingSendChatKind(send: PendingSandboxSend): ChatTitleKind {
  return send.request.kind === "message"
    ? chatTitleKindForTask(send.epicId, send.request.chatId)
    : "chat";
}

/**
 * Whether the chat `chatId` on `hostId` is on an older computer, as its tile
 * reads it. With its task not open, no row says the chat's kind, and an older
 * Traycer states none: the host's version alone decides.
 */
function olderComputerSend(
  epicId: string,
  chatId: string,
  hostId: string,
): boolean {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return hostRunsOlderTraycer(hostId);
  return readChatPowers(handle, chatId, hostId) === "older";
}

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
            if (reportNotSent) showDispatchNotSent(send, dispatch);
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
 * What the screen says of a create that was refused: no pending title, and a
 * chat's first message reads as failed. A marked send calls this only once
 * main recorded the refusal and the stage's not-sent failure.
 */
function showDispatchNotSent(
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
    showDispatchNotSent(send, dispatch);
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
