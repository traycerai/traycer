import type { EpicViewTab } from "@/stores/epics/canvas/types";
import {
  deliverStartPageOpening,
  markStartPageSending,
} from "@/lib/sandboxes/start-page-opening";
import { markSandboxCreate } from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  applyAccountWrite,
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  accountPreferencesServedByMainProcess,
  currentDesktopClearRevision,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { captureConfirmedLandingSource } from "@/lib/persist/confirmed-landing-source";
import {
  HELD_LANDING_SEND_DEADLINE_MS,
  type ConfirmedLandingDraftSource,
} from "@traycer-clients/shared/landing-send-operations";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import { useCallback, useMemo, useRef, useState } from "react";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useNavigate, type UseNavigateResult } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import {
  isEpicCreateIntentChatCommitted,
  type CreateEpicChatSeedV14,
  type CreateEpicResponseV17,
  type CreateEpicRequestV15,
  type CreateEpicWorkspaceIdentifier,
  type EpicCreateOwner,
  type TaskRepoIdentifier,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host/worktree-schemas";
import { SANDBOX_DISK_FULL_LINE } from "@traycer/protocol/host/agent/gui/sandbox-refusal-copy";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { RunHistoryOverride } from "@/stores/composer/composer-toolbar-store";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { CURRENT_EPIC_VERSION } from "@traycer-clients/shared/epic/epic-version";

import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useSetupFixFilePreparation } from "@/hooks/sandbox-setup/use-setup-fix-file-preparation";
import { useSupplyMessageFiles } from "@/hooks/composer/use-supply-message-files";
import { draftMirrorAttemptSignal } from "@/lib/drafts/draft-mirror-write-lifetime";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import {
  toastCreateOutcomeUnknown,
  useEpicCreateForClient,
} from "@/hooks/epic/use-epic-create-mutation";
import {
  epicCreatePendingIntentMessage,
  isEpicCreatePendingIntentStep,
  isEpicCreateTerminalPreChatStep,
  reportEpicCreateIntentPreChatOutcome,
} from "@/lib/epics/report-epic-create-refusal";
import {
  ATTACH_ENVIRONMENT_NEEDS_OWN_HOST_COPY,
  isAttachPromotionPending,
  pressedSignInCurrent,
  stagedAttachRefusalLine,
  stagedAttachRefused,
  stagedTeamPlanRefusalLine,
  useEpicAttachmentClient,
  useEpicAttachEnvironment,
} from "@/hooks/epic/use-epic-attach-environment-mutation";
import { useEpicDiscardCreatedIfEmpty } from "@/hooks/epic/use-epic-batch-delete-mutation";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  epicCreateOwnerFor,
  landingOwnerRefusal,
  type LandingOwnerTeam,
} from "@/components/home/composer/landing-owner-model";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { olderComputerCreateRefusal } from "@/lib/bots-in-tasks/older-computer";
import { hostRunsOlderTraycer } from "@/lib/host/older-host";
import {
  applyWorktreeStagingWrite,
  updateOpeningPick,
  readStagedWorktreeIntent,
  stagedWorktreeIntentRevision,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";
import {
  consumeConfirmedLandingDraft,
  flushLandingDraftProjection,
  placeConfirmedLandingDraft,
  retireDesktopDraftRunSelection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  draftRuntimeRegistry,
  type DraftSubmissionPlacement,
  type DraftSubmissionAttempt,
  type DraftSubmissionSettlement,
  type DraftRuntime,
} from "@/stores/home/draft-runtime-registry";
import { pendingTaskStores } from "@/stores/home/pending-task-stores";
import {
  failPendingInitialChatHandoffByAction,
  registerInitialChatHandoff,
  refreshInitialHandoff,
  selectDraftOpening,
  selectInitialChatHandoff,
  taskFollowUpBlocks,
  type TaskOpening,
  type InitialChatHandoff,
  type InitialChatHandoffScope,
  useInitialChatHandoffStore,
  type RegisterInitialChatHandoffInput,
} from "@/stores/epics/initial-chat-handoff-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  resolveTabIdForEpic,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import {
  useHostLocalTasksStore,
  type TaskSyncTarget,
} from "@/stores/layout/host-local-tasks-store";
import {
  markEpicCreatedThisSession,
  unmarkEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import { markInitialChatLanded } from "@/lib/epics/landed-initial-chats";
import { noteNewTaskBot } from "@/lib/bots-in-tasks/new-task-bot";
import {
  activateTabIntent,
  existingEpicTabIntent,
  navigateToTabIntent,
  openExactEpicTabIntent,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  buildSubmittedChatJSONContent,
  extractPlainTextFromComposerJSONContent,
  type SlashCommandCatalog,
} from "@/lib/composer/tiptap-json-content";
import { normalizeComposerContentWithSelection } from "@/lib/composer/composer-content-normalizer";
// The inline step is shared with the in-epic send, the edit-and-resend, the
// new-conversation create and the handoff resend - every surface that has to
// hand the host base64 - so "what the host receives" has one implementation.
import {
  containsImageAtoms,
  collectImageAtoms,
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { containsFileAttachments } from "@/lib/composer/file-attachments";
import {
  messageFiles,
  messageFilesRefusalText,
  NO_FILES,
  sendableOrTold,
  showMessageFilesRefusal,
  suppliedOrTold,
  type SendableContent,
  type SendableEpicCreate,
  type SendableMessage,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import {
  landingImagePartition,
  sessionImageBytes,
} from "@/lib/composer/landing-image-store";
import {
  requireAccountStorageLock,
  supportsExclusiveDraftWrites,
} from "@/lib/persist/account-storage-lock";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import {
  captureGuardedRecoveryDraftPrune,
  pruneGuardedRecoveryDraft,
} from "@/lib/tab-recovery/history";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { recordDesktopLandingDraftRetirement } from "@/lib/drafts/landing-draft-retirement";
import {
  draftImageByteWaitEnded,
  resolveDraftImageBytes,
  type DraftImageByteTarget,
} from "@/lib/drafts/resolve-draft-image-bytes";
import { bytesToBase64, bytesToBase64Async } from "@/lib/composer/image-base64";
// The by-hash half of the same question: which of those nodes need NOT be
// inlined, because the host will resolve them from this account's blob tier.
import {
  confirmAttachmentsByHash,
  createAttachmentsByHashSupported,
  exceedsCreateAttachmentHashCap,
  planAttachmentsByHash,
  reportCreateAttachmentHashCapExceeded,
  type AttachmentsByHashPlan,
} from "@/lib/composer/attachments-by-hash";
import {
  currentDraftBlobOwnerId,
  DRAFT_BLOB_UPLOAD_CONCURRENCY,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import {
  blobClientOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import {
  createLeftNoAnswer,
  createOutcomeIsDecidable,
  pollEpicExistence,
  probeEpicExistence,
} from "@/lib/epics/epic-existence-poll";
import {
  decideAtDeadline,
  rememberTaskEnvironment,
  startLandingSendDeadline,
  waitForDeadlineReadiness,
  type LandingSendDeadline,
} from "@/lib/epics/held-landing-sends";
import {
  desktopLandingSends,
  recordConfirmedLandingDraftDelivery,
} from "@/lib/persist/landing-sends-port";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  useAccountContextStore,
  type AccountContext,
} from "@/stores/auth/account-context-store";
import {
  armEpicCreateSeedHoldTimer,
  clearEpicCreateSeedPending,
  clearUnheldEpicCreateSeed,
  markEpicCreateSeedPending,
} from "@/lib/worktree/pending-epic-create-seeds";
import { shouldDeferWorktreeProvisioning } from "@/lib/worktree/defer-worktree-provisioning";
import { buildOptimisticWorkspaceBindingRows } from "@/lib/worktree/optimistic-binding-rows";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  refuseCreateWithoutCloudVerdict,
  resolveLandingPlacement,
  type LandingPlacement,
  type LandingPlacementTarget,
} from "@/lib/composer/landing-placement";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  introDraftAdmission,
  isIntroDraft,
  introDraftMarker,
  introDraftMarkedAs,
  type IntroAdmissionSandbox,
  type IntroHostOwner,
} from "@/components/task-bots/intro-drafts";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  PermissionMode,
  HarnessModelSelection,
  ReasoningLevel,
  ServiceTier,
} from "@/components/home/data/landing-options";
import {
  classifySendRefusal,
  toastFromHostError,
  toastSendRefusal,
} from "@/lib/host-error-toast";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { flattenStripItemRefs } from "@/stores/tabs/layout";
import { readTabStripLayout, useTabsStore } from "@/stores/tabs/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { toast } from "sonner";
import { isSandboxHostId } from "@/lib/sandboxes/sandbox-host-directory";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { readOpeningSend } from "@/stores/sandboxes/opening-send-store";
import {
  afterOpeningComposed,
  openingTilePlace,
  retireOpeningTile,
} from "@/lib/sandboxes/opening-tile-place";
import { showNewTaskOpening } from "@/lib/sandboxes/opening-send-start";
import { returnedSandboxMessageLine } from "@/lib/sandboxes/sandbox-strings";
import {
  readLandingWorkspaceContext,
  type LandingWorkspaceContext,
} from "./landing-workspace-context";
import {
  NEW_TASK_PRESTART_TARGET,
  type NewChatLaunch,
  startIntentOf,
  takeNewChatLaunchIds,
} from "@/lib/epics/new-chat-prestart";
import type { DesktopLandingHandoff } from "./desktop-landing-handoff";
import {
  logLandingSendStop,
  type LandingSendStopFields,
} from "@/lib/sandboxes/landing-send-log";
import type {
  LandingGiveBack,
  LandingSandboxSendHandoff,
} from "./landing-sandbox-send-handoff";

export interface LandingComposerSubmitArgs {
  /** The caller-owned draft; null creates one before the exact attempt starts. */
  readonly draftId: string | null;
  readonly onCreated?: ((epicId: string) => void) | undefined;
  readonly editor: ComposerPromptEditorHandle | null;
  /**
   * The composer's loaded command catalog, or null when it has not loaded.
   * Submit-time chip conversion resolves a written `/command` / `$skill`
   * against it - see `buildSubmittedChatJSONContent`. Read at submit time by
   * the caller, which owns the picker store.
   */
  readonly slashCatalog: SlashCommandCatalog | null;
  readonly toolbar: {
    readonly selection: HarnessModelSelection;
    readonly reasoning: ReasoningLevel;
    readonly serviceTier: ServiceTier;
    readonly permission: PermissionMode;
    readonly ultracode: boolean;
    readonly accountChosen: boolean;
    readonly historyOverride: RunHistoryOverride | undefined;
  };
  /**
   * The owner known to the caller at submit; `null` is Personal. A pending
   * local ownership read settles before the create chooses its final owner.
   */
  readonly owner: LandingOwnerTeam | null;
  /**
   * Told once whether the create went out, once `submit` returned no
   * refusal: `true` as it is dispatched, `false` where the submission stops
   * short (a hold, an image that could not be read, the draft moving or
   * closing first). `null` where the caller does not wait on it.
   */
  readonly settled: ((dispatched: boolean) => void) | null;
  /** The exact staged invocation, checked until its create is issued. */
  readonly stagedCurrent?: (() => boolean) | undefined;
  readonly stagedIssueCurrent?: (() => boolean) | undefined;
}

function stagedSubmissionCurrent(args: LandingComposerSubmitArgs): boolean {
  return args.stagedCurrent?.() ?? true;
}

/** The editor and runtime a staged Send's create starts from, or `null` once it may not start. */
function startablePreparedSubmission(
  args: LandingComposerSubmitArgs,
  attempt: DraftSubmissionAttempt,
): {
  readonly editor: ComposerPromptEditorHandle;
  readonly runtime: DraftRuntime;
} | null {
  if (!stagedSubmissionCurrent(args)) return null;
  const { editor } = args;
  if (editor === null) return null;
  const runtime = draftRuntimeRegistry.getOrHydrate(args.draftId);
  if (runtime === null || !runtime.canStartCreate(attempt)) return null;
  return { editor, runtime };
}

/** A press of Send, before its admission. */
export interface LandingTaskBeginArgs {
  readonly runtime: DraftRuntime;
  /** The editor's document at the press. */
  readonly content: JsonContent;
  readonly hostId: string;
  readonly toolbar: LandingComposerSubmitArgs["toolbar"];
  readonly slashCatalog: SlashCommandCatalog | null;
}

/** A send to a staged sandbox, which opens its task at once. */
export interface LandingStagedSandboxTaskArgs {
  /** The platform and authority that admitted the gesture, before any handoff. */
  readonly stagedDesktop?: boolean;
  readonly stagedCurrent?: () => boolean;
  readonly stagedConsumeCurrent?: () => boolean;
  readonly stagedIssueCurrent?: () => boolean;
  readonly stagedRecoveryCurrent?: () => boolean;
  readonly onTransferStopped?: () => void;
  /** The caller-owned draft the task replaces, or null. */
  readonly draftId: string | null;
  readonly onCreated?: ((epicId: string) => void) | undefined;
  /** As `LandingComposerSubmitArgs.owner`. */
  readonly owner: LandingOwnerTeam | null;
  /** The sandbox's team, independent of the task's placement and owner. */
  readonly sandboxTeamId: string | null;
  /** The message, as the task's first prompt. */
  readonly text: string;
  /**
   * Desktop hands the original draft to a guarded placement. Browser callers
   * hand the message to the new task before it opens. They `confirm` once the
   * task is created and attached to the sandbox's team, which lets the sandbox
   * start; `giveBack` returns the message to a draft that records its
   * sandbox if setup fails, for the composer showing it to stage. A
   * reused source keeps its newer choice, and the message is saved in
   * Drafts. `null` when there was nothing to hand, and nothing is created.
   */
  /** `taskHostId` is the host the task is created on. */
  readonly hand: (
    epicId: string,
    taskHostId: string,
  ) => LandingSandboxSendHandoff | null;
}

/**
 * Both actions return the submit-time placement refusal
 * instead of dispatching, or `null` otherwise; `settled` then says whether the
 * create went out. The caller renders the message inline on the composer -
 * never a toast-and-proceed, and never a silent fallback onto another host.
 */
export interface LandingComposerActions {
  readonly retryingActionId: string | null;
  readonly retryOpening: (handoff: InitialChatHandoff) => Promise<void>;
  readonly resolveOwnerForCreate: (
    owner: LandingOwnerTeam | null,
  ) => LandingOwnerTeam | null | Promise<LandingOwnerTeam | null>;
  /**
   * The refusal for a new task whose text is about to be sent, on the
   * computer the task would be created on and the sandbox staged for it
   * (`introDraftAdmission`); `null` for any other draft.
   */
  readonly admitIntroDraft: (
    draftId: string | null,
    sandbox: IntroAdmissionSandbox | null,
  ) => LandingPlacementRefusal | null | Promise<LandingPlacementRefusal | null>;
  /**
   * The press of a Send on the composer's host: fixes the task it opens and
   * saves its first message, so the draft's tab shows that task at once.
   * `false` when nothing was reserved; a record that could not be saved has
   * been reported, and nothing may be sent.
   */
  readonly beginTask: (args: LandingTaskBeginArgs) => boolean;
  readonly submit: (
    args: LandingComposerSubmitArgs,
  ) => LandingPlacementRefusal | null;
  readonly startTaskOnStagedSandbox: (
    args: LandingStagedSandboxTaskArgs,
  ) => LandingStagedSandboxResult;
  /**
   * Whether the composer's placement can take a task now. A staged sandbox
   * provides a host of its own, so a send staged where none can (no host, or
   * only a resting one) starts the sandbox first and sends on it.
   */
  readonly placementAdmitsTask: () => boolean;
  /**
   * Whether a create started here is still running.
   *
   * Exposed rather than left to the composer to observe, because the composer
   * CANNOT observe it: TanStack v5 mutation state is per-OBSERVER, so the
   * `useEpicCreateForClient` observer the composer used to build for itself
   * was a second, never-mutated observer and its
   * `isPending` was permanently false. A shared `mutationKey` would not have
   * fixed it either (keys do not sync observers; only `useIsMutating` reads
   * across them, and that is a GLOBAL count that would also light up for a
   * create fired from the new-conversation modal on the same key - trading an
   * inert read for a false-positive one).
   *
   * The observers that actually run live here, so the honest answer does too.
   */
  readonly isPending: boolean;
  /**
   * Whether the first read of the local host's owner is still running. A
   * create waits for that answer (`resolveOwnerForCreate`), so Send waits
   * too; typing and the composer's controls do not, since none of them
   * depend on who owns the host.
   */
  readonly ownerReadPending: boolean;
}

/** A desktop handoff opens its tab before the create and confirmation settle. */
export type LandingStagedSandboxResult =
  | LandingPlacementRefusal
  | null
  | Promise<void>;

export interface LandingPlacementRefusal {
  readonly message: string;
}

type LandingEpicCreateResult = CreateEpicResponseV17 & {
  readonly createdOwner: EpicCreateOwner | null;
};

function epicCreateResponseUncommitted(
  response: CreateEpicResponseV17,
): boolean {
  if (response.refusal !== undefined) return true;
  if (response.intent === undefined) return false;
  return !isEpicCreateIntentChatCommitted(response.intent.step);
}

function settleRetiredCreateResponse(input: {
  readonly response: CreateEpicResponseV17;
  readonly runtime: DraftRuntime;
  readonly attempt: DraftSubmissionAttempt;
  readonly epicId: string;
  readonly chatId: string;
  readonly clearPassed: boolean;
  readonly recordConfirmedDelivery: () => void;
}): void {
  const { response, runtime, attempt, epicId, chatId } = input;
  const intentStep = response.intent?.step;
  if (!epicCreateResponseUncommitted(response) && input.clearPassed) {
    input.recordConfirmedDelivery();
  }
  if (response.refusal !== undefined) {
    runtime.pendingTask.refused(
      attempt,
      response.refusal.kind,
      response.refusal.message,
    );
  } else if (
    intentStep !== undefined &&
    isEpicCreateTerminalPreChatStep(intentStep)
  ) {
    runtime.pendingTask.terminalIntentFailure(attempt, intentStep);
  }
  discardRetiredLandingEpic({ epicId, chatId });
  draftRuntimeRegistry.complete(attempt);
}

function settleUncommittedLiveCreateResponse(input: {
  readonly response: CreateEpicResponseV17;
  readonly runtime: DraftRuntime;
  readonly attempt: DraftSubmissionAttempt;
  readonly press: WritePress;
  readonly activeHostId: string;
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly clientActionId: string;
}): boolean {
  const {
    response,
    runtime,
    attempt,
    press,
    activeHostId,
    userId,
    epicId,
    chatId,
    clientActionId,
  } = input;
  if (response.refusal !== undefined) {
    if (response.refusal.kind === "mismatch") {
      useInitialChatHandoffStore
        .getState()
        .markFailedByAction(
          { hostId: activeHostId, userId, epicId },
          chatId,
          clientActionId,
          response.refusal.message,
        );
      runtime.pendingTask.refused(
        attempt,
        response.refusal.kind,
        response.refusal.message,
      );
      draftRuntimeRegistry.complete(attempt);
      return true;
    }
    runtime.pendingTask.refused(
      attempt,
      response.refusal.kind,
      response.refusal.message,
    );
    if (writePressEnded(press)) {
      discardRetiredLandingEpic({ epicId, chatId });
      draftRuntimeRegistry.complete(attempt);
      return true;
    }
    settleUnlandedLandingEpic({ epicId, chatId, hostId: activeHostId, userId });
    draftRuntimeRegistry.complete(attempt);
    return true;
  }
  const intentStep = response.intent?.step;
  if (intentStep === undefined) return false;
  if (isEpicCreatePendingIntentStep(intentStep)) {
    runtime.pendingTask.pendingIntent(
      attempt,
      epicCreatePendingIntentMessage(intentStep),
    );
    discardRetiredLandingEpic({ epicId, chatId });
    draftRuntimeRegistry.complete(attempt);
    return true;
  }
  if (isEpicCreateTerminalPreChatStep(intentStep)) {
    runtime.pendingTask.terminalIntentFailure(attempt, intentStep);
    if (writePressEnded(press)) {
      discardRetiredLandingEpic({ epicId, chatId });
      draftRuntimeRegistry.complete(attempt);
      return true;
    }
    settleUnlandedLandingEpic({ epicId, chatId, hostId: activeHostId, userId });
    draftRuntimeRegistry.complete(attempt);
    return true;
  }
  return false;
}

/** A pending intent revision can advance while the original create is replayed. */
function currentRetryOpening(
  row: InitialChatHandoff,
  opening: TaskOpening,
): InitialChatHandoff | null {
  const live = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    row,
  );
  if (
    !live?.opening ||
    live.status === "failed" ||
    live.opening.committed ||
    live.hostId !== row.hostId ||
    live.clientActionId !== row.clientActionId ||
    live.chatId !== row.chatId ||
    live.messageId !== row.messageId ||
    live.opening.draftId !== opening.draftId ||
    (opening.intent !== null &&
      live.opening.intent?.intentId !== opening.intent.intentId) ||
    !jsonValuesEqual(live.opening.request, opening.request) ||
    !jsonValuesEqual(live.opening.inlineHashes, opening.inlineHashes)
  )
    return null;
  return live;
}

/** An opening's request again, or `null` once `supply` has stopped its message. */
async function openingReplay(
  row: InitialChatHandoff,
  opening: TaskOpening,
  hostId: string,
  supply: (content: JsonContent) => Promise<SendableContent | null>,
): Promise<SendableEpicCreate | null> {
  const { request, inlineHashes } = opening;
  const chat = request.chat;
  const message = chat?.initialMessage;
  if (
    !chat ||
    !message ||
    chat.hostId !== hostId ||
    chat.chatId !== row.chatId ||
    request.epic.id !== row.epicId ||
    message.sender.type !== "user" ||
    message.sender.userId !== row.userId ||
    message.messageId !== row.messageId ||
    message.clientActionId !== row.clientActionId
  )
    throw new Error("Opening changed before Retry.");
  let original = message.content;
  if (inlineHashes !== undefined) {
    const bytes = await resolveBase64ByHash(
      inlineHashes,
      draftImageByteTargetForHost(hostId),
    );
    if (bytes.size !== inlineHashes.length)
      throw new Error("The original image is unavailable.");
    original = inlineHashOnlyImageBytes(original, bytes);
  }
  const content = await supply(original);
  if (content === null) return null;
  return {
    ...request,
    chat: { ...chat, initialMessage: { ...message, content } },
  };
}

function openingSource(draftId: string, hostId: string): TaskOpening["source"] {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === draftId);
  if (!draft) return undefined;
  return {
    generation: draft.generation,
    epoch: draft.ownershipEpoch ?? null,
    editId: draft.localContentEditId ?? null,
    intro: introDraftMarker(draftId),
    stagedRevision: stagedWorktreeIntentRevision({
      surface: "landing",
      hostId,
      draftId,
    }),
  };
}

// A launch may capture the global landing slot before a draft ID is minted.
function releaseRecoveredPick(
  pick: NonNullable<TaskOpening["source"]>["stagedPick"],
  hostId: string,
  userId: string,
  actionId: string | null,
): boolean {
  if (!pick) return true;
  const key = { surface: "landing", hostId, draftId: pick.draftId } as const;
  const lifetime = captureAccountWriteLifetime();
  if (lifetime.accountId !== null && lifetime.accountId !== userId)
    return false;
  if (lifetime.accountId !== null && accountPreferencesServedByMainProcess()) {
    return (
      stagedWorktreeIntentRevision(key) === pick.revision &&
      jsonValuesEqual(readStagedWorktreeIntent(key), pick.intent)
    );
  }
  return (
    actionId !== null &&
    updateOpeningPick(lifetime, key, pick.intent, { kind: "release", actionId })
  );
}

// When the pick preceded draft creation it belongs to the global slot. The
// newly minted draft may since have acquired a different pick of its own.
function submittedDraftUnchanged(
  draftId: string,
  source: NonNullable<TaskOpening["source"]>,
  live: NonNullable<TaskOpening["source"]>,
): boolean {
  return (
    (source.stagedPick?.draftId === draftId ||
      source.stagedRevision === live.stagedRevision) &&
    source.generation === live.generation &&
    source.editId === live.editId
  );
}

/**
 * Whether the draft still holds only what this opening sent, so the confirmed
 * task takes it over. A late confirmation never takes a later edit.
 */
function releaseConfirmedOpening(
  row: InitialChatHandoff,
  opening: TaskOpening,
  hostId: string,
  userId: string,
): boolean {
  const { source, draftId, confirmedSource } = opening;
  const live = openingSource(draftId, hostId);
  if (
    !source ||
    !live ||
    source.epoch !== live.epoch ||
    !introDraftMarkedAs(draftId, source.intro)
  )
    return false;
  // Typing keeps the draft but the confirmed task used its pick. Compare
  // against the snapshot above because releasing the pick bumps its revision.
  if (
    !releaseRecoveredPick(
      source.stagedPick,
      hostId,
      userId,
      row.clientActionId,
    ) ||
    !submittedDraftUnchanged(draftId, source, live)
  )
    return false;
  const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
  if (
    !runtime ||
    runtime.workInFlight() ||
    !sameDraftHostContent(runtime.store.getState().content, row.content)
  )
    return false;
  const owner = landingDraftOwner(draftId);
  if (
    confirmedSource !== undefined &&
    !recordConfirmedLandingDraftDelivery(
      draftId,
      owner === null ? null : { hostId: owner, accountId: userId },
      userId,
      confirmedSource,
    )
  )
    return false;
  return true;
}

function returnUncommittedOpening(
  row: InitialChatHandoff,
  opening: TaskOpening,
): void {
  useInitialChatHandoffStore
    .getState()
    .markFailed(row, "Couldn't create the task.");
  const unsent = taskFollowUpBlocks(row.followUps ?? []);
  draftRuntimeRegistry
    .getOrHydrate(opening.draftId)
    ?.pendingTask.settleOpening(row.epicId, unsent);
}

function openingCanSettle(
  lifetime: DraftOwnerLifetime | null,
  userId: string | null,
): boolean {
  return (
    desktopUndeliveredSends() ||
    (supportsExclusiveDraftWrites() &&
      lifetime?.owner === userId &&
      draftOwnerLifetimeCurrent(lifetime))
  );
}

/** Apply the answer and its dependent effects in the same turn as the
 * durable queue read. The create RPC has already finished before we wait. */
async function applyOpeningAnswer(input: {
  readonly scope: InitialChatHandoffScope;
  readonly actionId: string;
  readonly response: CreateEpicResponseV17;
  readonly current: () => boolean;
  readonly settle: (row: InitialChatHandoff) => void;
}): Promise<boolean> {
  const { scope, actionId, response, current, settle } = input;
  const desktop = desktopUndeliveredSends();
  const commit = (): boolean => {
    if (!desktop && !current()) return false;
    const store = useInitialChatHandoffStore.getState();
    const row = desktop
      ? selectInitialChatHandoff(store, scope)
      : refreshInitialHandoff(scope, false);
    if (
      !row?.opening ||
      row.hostId !== scope.hostId ||
      row.clientActionId !== actionId ||
      row.status === "failed" ||
      row.opening.withdrawn ||
      (!desktop && !current())
    )
      return false;
    if (
      response.refusal
        ? row.opening.committed
        : !store.recordOpeningAnswer(scope, actionId, response)
    )
      return false;
    settle(row);
    return true;
  };
  if (desktop) return commit();
  if (!supportsExclusiveDraftWrites()) return false;
  return requireAccountStorageLock(commit);
}

/** Both a deliberate Retry and a subscribed transition can answer an earlier press. */
export function settleOpeningAnswer(
  row: InitialChatHandoff,
  response: CreateEpicResponseV17,
  current: () => boolean,
  navigate: UseNavigateResult<string>,
): Promise<boolean> {
  const actionId = row.clientActionId;
  if (!actionId) return Promise.resolve(false);
  return applyOpeningAnswer({
    scope: row,
    actionId,
    response,
    current,
    settle: (live) => settleConfirmedOpening(live, response, navigate),
  });
}

function settleConfirmedOpening(
  row: InitialChatHandoff,
  response: CreateEpicResponseV17,
  navigate: UseNavigateResult<string>,
): void {
  const { opening, hostId, userId, epicId, chatId } = row;
  if (!opening || !hostId || !userId || !chatId) return;
  const step = response.intent?.step;
  if (opening.committed) return;
  if (epicCreateResponseUncommitted(response)) {
    if (step && isEpicCreatePendingIntentStep(step)) return;
    returnUncommittedOpening(row, opening);
    if (step && isEpicCreateTerminalPreChatStep(step))
      reportEpicCreateIntentPreChatOutcome(step, hostId);
    return;
  }
  useFirstTaskGuideStore.getState().dismiss();
  rememberTaskEnvironment(userId, epicId, hostId, row.taskEnvironment);
  markEpicCreatedThisSession(epicId, hostId);
  markInitialChatLanded(hostId, epicId, chatId);
  draftRuntimeRegistry
    .getOrHydrate(opening.draftId)
    ?.pendingTask.settleOpening(epicId, []);
  const { draftId } = opening;
  placeConfirmedLandingDraft(draftId, () => {
    const released = releaseConfirmedOpening(row, opening, hostId, userId);
    if (released && replaceShownDraft(draftId, epicId, navigate)) return;
    placeCreatedEpicInBackground(epicId, "");
    if (released) useLandingDraftStore.getState().deleteDraft(draftId);
  });
}

/**
 * Opens the confirmed task in the tab of the draft it came from, as a Send
 * does. `false` when the person is on another tab, the task already has one, or
 * the window has not settled which route it starts on.
 */
function replaceShownDraft(
  draftId: string,
  epicId: string,
  navigate: UseNavigateResult<string>,
): boolean {
  if (
    !tabNavigationController.hasHydrated() ||
    !draftOwnsFocusedRoute(draftId) ||
    resolveTabIdForEpic(useEpicCanvasStore.getState(), epicId) !== null
  )
    return false;
  const tabId = uuidv4();
  if (
    tabCommandCoordinator.replaceDraftWithEpic({
      draftId,
      epicId,
      epicTabId: tabId,
      epicName: "",
    }) === null
  )
    return false;
  markUntitledEpicTitlePending(epicId, "");
  scheduleLandingImageReconcile();
  activateCreatedEpicTab(navigate, epicId, tabId);
  return true;
}

function activateCreatedEpicTab(
  navigate: UseNavigateResult<string>,
  epicId: string,
  tabId: string,
): void {
  // A create can settle after the user opens Settings / History. Keep the
  // normal underlying transition from draft to Epic, but carry that foreground
  // overlay onto the Epic route so async completion cannot dismiss it.
  const preserveSystemOverlay =
    (getSystemTabModalApi()?.active ?? null) !== null;
  activateTabIntent(
    navigate,
    existingEpicTabIntent({ epicId, tabId, focus: undefined }),
    preserveSystemOverlay ? { search: (previous) => previous } : undefined,
  );
}

function supportsOpeningIntent(hostId: string): boolean {
  const create = getNegotiatedHostMethodVersion(hostId, "epic.create");
  // The unary manifest has no stream methods. Each stream negotiates on open.
  return create?.major === 1 && create.minor >= 7;
}

function usesOpeningProtocol(
  hostId: string,
  hasMessage: boolean,
  browserWithoutLocks: boolean,
): boolean {
  return supportsOpeningIntent(hostId) && (hasMessage || browserWithoutLocks);
}

function syncLandedHandoffFromCreateResponse(input: {
  readonly response: CreateEpicResponseV17;
  readonly activeHostId: string;
  readonly userId: string | null;
  readonly epicId: string;
  readonly chatId: string;
}): void {
  const { response, activeHostId, userId, epicId, chatId } = input;
  const intentStep = response.intent?.step;
  if (
    intentStep?.kind === "stopped" ||
    intentStep?.kind === "refused" ||
    intentStep?.kind === "preparation-failed"
  ) {
    useInitialChatHandoffStore
      .getState()
      .consume({ hostId: activeHostId, userId, epicId });
    return;
  }
  if (
    response.initialTurnStarted === true ||
    intentStep?.kind === "chat-committed" ||
    intentStep?.kind === "delivered" ||
    (intentStep?.kind === "awaiting-sign-in" && intentStep.chatKind !== null)
  ) {
    useInitialChatHandoffStore
      .getState()
      .markInitialTurnStarted({ hostId: activeHostId, userId, epicId }, chatId);
  }
}

function confirmedLandingSendAccount(
  hasFirstMessage: boolean,
  userId: string | null,
): string | null {
  return desktopLandingSends() && hasFirstMessage ? userId : null;
}

function landingDraftOwner(draftId: string): string | null {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === draftId);
  if (draft === undefined) return null;
  return (
    draft.ownerHostId ??
    (draft.origin !== "replica" && draft.adoption.state === "adopted"
      ? draft.adoption.hostId
      : null)
  );
}

interface StartedLandingArgs extends LandingComposerSubmitArgs {
  readonly introAtSend: LandingDraftIntro | null;
  readonly accountContext: AccountContext;
  readonly desktopAtPress: boolean;
  readonly browserWithoutLocks: boolean;
  readonly originalEpoch: string | null | undefined;
}

// Choose before uploads. Losing a grant or the manager later must
// leave a protected Send for Retry, never issue an ordinary create.
function landingStorageAtPress(): Pick<
  StartedLandingArgs,
  "desktopAtPress" | "browserWithoutLocks"
> {
  const desktopAtPress =
    desktopLandingSends() || accountPreferencesServedByMainProcess();
  return {
    desktopAtPress,
    browserWithoutLocks:
      !desktopAtPress &&
      !desktopUndeliveredSends() &&
      !supportsExclusiveDraftWrites(),
  };
}

/** A submission whose files the task's computer has. */
interface PreparedLandingSubmissionInput extends FinalizeLandingSubmissionInput {
  readonly files: SuppliedFiles;
}

interface FinalizeLandingSubmissionInput {
  /** What the HOST receives: image hashes inlined back to base64. */
  readonly resolvedContent: JsonContent;
  /**
   * The same document with its image nodes still HASH-ONLY — what the handoff
   * entry records.
   *
   * The two differ on purpose. The handoff is persisted to `localStorage` and
   * is a GC root for the bytes it names, so it must hold the hash, not a
   * megabyte of base64: storing the inlined copy is what put the image in
   * `traycer-gui-app:initial-chat-handoffs` in the first place, and the persist
   * `partialize` that now strips base64 would drop it on the next write. The
   * resend inlines from the composer image store at the moment it sends.
   */
  readonly hashOnlyContent: JsonContent;
  /**
   * Whether `resolvedContent` still carries hash-only image nodes the host must
   * resolve from this account's draft blob tier - `epic.create@1.2`'s
   * `attachmentsByHash`.
   *
   * PER MESSAGE, not per node: it says "resolve the hash-only nodes in here",
   * and inline nodes beside them stay inline. A mixed document (some images
   * confirmed on the host, some inlined because they could not be) is the
   * ordinary output of the submit gate, not an edge case.
   */
  readonly attachmentsByHash: boolean;
  readonly text: string;
  readonly args: StartedLandingArgs;
  readonly workspaceContext: LandingWorkspaceContext;
  readonly attempt: DraftSubmissionAttempt;
  /**
   * The placement host, re-validated at submit by `resolveLandingPlacement`
   * and carried down verbatim. Never re-read off a client here: a second read
   * could answer with a host the user was never shown.
   */
  readonly hostId: string;
  /** The account the Send was pressed as. */
  readonly press: WritePress;
}

/** The first check, in order, that leaves a create's Send not current; `null` while it holds. */
function createIssueStop(
  executing: HostClient<HostRpcRegistry> | null,
  submitClient: HostClient<HostRpcRegistry> | null,
  hostId: string,
  issueCurrent: () => boolean,
): string | null {
  if (executing === null) return "no-client";
  if (executing !== submitClient) return "other-client";
  if (executing.getActiveHostId() !== hostId) return "other-host";
  if (!issueCurrent()) return "send-not-current";
  if (executing.getActiveHostId() !== hostId) return "other-host";
  return null;
}

/**
 * One create's check that its Send is still current, on the client it runs
 * on. Several steps of the create ask it: a refusal is logged once per
 * change of reason.
 */
function createIssueCheck(
  submitClient: HostClient<HostRpcRegistry> | null,
  hostId: string,
  issueCurrent: () => boolean,
): (executing: HostClient<HostRpcRegistry> | null) => boolean {
  let logged: string | null = null;
  return (executing) => {
    const stop = createIssueStop(executing, submitClient, hostId, issueCurrent);
    if (stop !== null && stop !== logged)
      logLandingSendStop("create-issue-not-current", { check: stop });
    logged = stop;
    return stop === null;
  };
}
/**
 * Composes host mutations + store writes + navigation behind two stable
 * callbacks. Identities change only when the underlying mutation handles,
 * `navigate`, or the composer's PLACEMENT target change - the first two are
 * stable for the lifetime of a route, and the third moves only when the user
 * pins a different host (or the effective host moves under a following
 * composer), which is exactly when these callbacks must stop addressing the
 * old machine.
 *
 * `target` is the composer's resolved placement, and it
 * is the ONLY host any create below touches: the epic create and its folded
 * chat seed run on `target.client`, whose host
 * identity is re-validated at the top of each action. A staged sandbox's team
 * attachment alone may use another personal host; it never changes placement.
 */
export function useLandingComposerActions(
  target: LandingPlacementTarget,
): LandingComposerActions {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const auth = useHostBinding()?.auth ?? null;
  const prepareFixFile = useSetupFixFilePreparation();
  const supplyMessageFiles = useSupplyMessageFiles();
  const localHostId =
    target.client?.getActiveHost()?.kind === "local"
      ? target.resolvedHostId
      : null;
  const localOwnership = useHostOwnership(localHostId, localHostId !== null);
  const localOwnerQuery = useCallback(
    (hostId: string) => {
      if (auth === null || localHostId !== hostId) return undefined;
      return queryClient.getQueryCache().find<HostOwnership>({
        queryKey: authQueryKeys.hostOwnership(
          auth,
          useAuthStore.getState().contextMetadata?.userId ?? null,
          hostId,
        ),
        exact: true,
      });
    },
    [auth, localHostId, queryClient],
  );
  /** Where the new task lists until its first sync: under the create's owner. */
  const taskEnvironmentForCreate = useCallback(
    (
      userId: string | null,
      owner: LandingOwnerTeam | null,
      hostId: string,
    ): TaskSyncTarget | undefined => {
      const { status, contextMetadata } = useAuthStore.getState();
      if (
        userId !== contextMetadata?.userId ||
        !authorizesCloudCapability(status)
      ) {
        return undefined;
      }
      if (owner === null) return { teamId: null, environmentId: null };
      const { teamId } = owner;
      const binding = localOwnerQuery(hostId)?.state.data;
      // The query is keyed by the dispatch host and account. Only its matching
      // owner can supply the team's environment.
      return {
        teamId,
        environmentId:
          binding?.owner.kind === "team" && binding.owner.id === teamId
            ? binding.environmentId
            : null,
      };
    },
    [localOwnerQuery],
  );

  const ownerForCreate = useCallback(
    (
      hostId: string,
      fallback: LandingOwnerTeam | null,
    ): LandingOwnerTeam | null | Promise<LandingOwnerTeam | null> => {
      const query = localOwnerQuery(hostId);
      if (query === undefined) return fallback;
      const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
      const readOwner = (): LandingOwnerTeam | null => {
        if (query.state.error instanceof SupersededAuthEraError)
          throw query.state.error;
        const owner = query.state.data?.owner ?? null;
        if (owner?.kind !== "team") return null;
        return {
          teamId: owner.id,
          slug:
            useAuthStore
              .getState()
              .shareableTeams.find((team) => team.teamId === owner.id)?.slug ??
            owner.name,
        };
      };
      // A submit may hold a null owner from the render before this read settled.
      if (
        query.state.status === "pending" &&
        query.state.fetchStatus === "fetching" &&
        query.promise !== undefined
      ) {
        return query.promise
          .catch((error: unknown) => {
            if (error instanceof SupersededAuthEraError) throw error;
          })
          .then(() => {
            if (
              userId !==
              (useAuthStore.getState().contextMetadata?.userId ?? null)
            )
              throw new SupersededAuthEraError();
            return readOwner();
          });
      }
      return readOwner();
    },
    [localOwnerQuery],
  );
  const resolveOwnerForCreate = useCallback(
    (
      owner: LandingOwnerTeam | null,
    ): LandingOwnerTeam | null | Promise<LandingOwnerTeam | null> =>
      target.resolvedHostId === null
        ? owner
        : ownerForCreate(target.resolvedHostId, owner),
    [ownerForCreate, target.resolvedHostId],
  );
  // Who owns `hostId`, as a marked draft's admission needs it: never guessed,
  // so a read that has not answered is `unknown` rather than Personal.
  const readHostOwner = useCallback(
    (hostId: string): IntroHostOwner | Promise<IntroHostOwner> => {
      const query = localOwnerQuery(hostId);
      if (query === undefined) return directoryHostOwner(hostId);
      const read = (): IntroHostOwner => {
        const owner = query.state.data?.owner;
        return query.state.status === "success" && owner !== undefined
          ? owner
          : UNKNOWN_HOST_OWNER;
      };
      if (
        query.state.status === "pending" &&
        query.state.fetchStatus === "fetching" &&
        query.promise !== undefined
      ) {
        return query.promise.then(read, () => UNKNOWN_HOST_OWNER);
      }
      return read();
    },
    [localOwnerQuery],
  );
  const createEpic = useEpicCreateForClient(target.client);
  const attachClient = useEpicAttachmentClient(target.client);
  const attachEnvironment = useEpicAttachEnvironment(attachClient, "landing");
  const attachEnvironmentAsync = attachEnvironment.mutateAsync;
  const takeOperation = useEnvironmentCloud();
  const discardCreatedIfEmpty = useEpicDiscardCreatedIfEmpty();
  const createEpicMutateAsync = createEpic.mutateAsync;
  // The one client every request this hook makes goes out on - the placement's
  // own, never an app-wide read. Named here so the by-hash upload and the
  // existence poll cannot reach for a different one than the create does.
  const submitClient = target.client;
  const takeWritePress = useWritePress();

  // Guards the async (session-cold image) submit path against re-entry: on that
  // path `createEpic.isPending` — and thus the composer's `canSubmit` — only flips
  // inside the deferred `finalizeSubmission`, so without this a second submit
  // during the IndexedDB read would create a second epic.
  const submissionInFlightRef = useRef<string | null>(null);
  // Guard re-entry even when submitting the first edit in an unbound tab.
  const [preparing, setPreparing] = useState<{
    readonly retryActionId: string | null;
  } | null>(null);
  const [supplyingAttemptId, setSupplyingAttemptId] = useState<string | null>(
    null,
  );

  // Single create path shared by the chat and staged-sandbox flows so the
  // epic.create request (epic light + repos + workspaces + folded chat) - and
  // therefore the optimistic history insert in `useEpicCreate.onSuccess` - is
  // built identically and cannot drift between the entry points.
  // Resolves with the LATEST `epic.create` line's response (`@1.2`), because
  // that is what the mutation hands back: its `refusal` is the `@1.2` instance,
  // whose kind enum carries a member the released one does not. Annotating the
  // frozen type would narrow nothing here - it would simply stop describing the
  // value this returns.
  const createLandingEpic = useCallback(
    async (input: {
      readonly epicId: string;
      readonly pending?: {
        readonly runtime: DraftRuntime;
        readonly launch: NewChatLaunch;
        readonly attempt: DraftSubmissionAttempt;
        readonly press: WritePress;
        readonly intentOpening: boolean;
        readonly saveOpening: (request: CreateEpicRequestV15) => boolean;
      };
      /** The validated placement host - never re-read off a client here. */
      readonly hostId: string;
      readonly title: string;
      readonly initialUserPrompt: string;
      readonly chat:
        | (CreateEpicChatSeedV14 & {
            readonly initialMessage: SendableMessage | null;
          })
        | null;
      /** `epic.create@1.3`'s owner; `null` is the person. */
      readonly owner: LandingOwnerTeam | null;
      readonly workspaceFolders: ReadonlyArray<string>;
      readonly workspaceFolderInfoByPath: Readonly<
        Record<string, WorkspaceFolderInfo>
      >;
      readonly now: number;
      readonly deadline: LandingSendDeadline | null;
      readonly deadlineOwnsOutcome: boolean;
      readonly repairSignal: AbortSignal | null;
      readonly issueCurrent?: (() => boolean) | undefined;
      /**
       * Handed the closure that re-establishes everything this create seeded,
       * for the ONE caller that can learn a rejected create actually landed.
       *
       * The teardown in `.catch` below is right for every rejection that means
       * what it says, and it runs before any caller sees the error - so a
       * caller that then polls and finds the epic has already lost the seed,
       * the pair entry and, with it, the release invalidation and the backstop
       * that would have landed the real binding row. It cannot rebuild them:
       * the optimistic rows, the seeded query key and the `release` closure are
       * all locals of this callback.
       *
       * Passed OUT rather than deferring the teardown, deliberately: a
       * recovery nobody invokes leaves today's behaviour exactly as it is,
       * while a deferred teardown nobody completes leaks a hold that suppresses
       * this epic's binding refetches until the window is reloaded.
       */
      readonly captureSeedRecovery: (recover: () => void) => void;
    }): Promise<LandingEpicCreateResult> => {
      const owner = epicCreateOwnerFor(input.owner);
      const hostId = input.hostId;
      const optimisticRows = buildOptimisticWorkspaceBindingRows(
        input.workspaceFolders,
        input.workspaceFolderInfoByPath,
        hostId,
      );
      // The seed is keyed by the composer's PLACEMENT host - the same host the
      // new epic's chat / terminal tabs bind to, so the tab-scoped readers
      // (e.g. chat-tile's availability query, which resolves via the tab host)
      // read this seed. Keep the create-time tab binding and the placement
      // host in lockstep, or seed under the host the initial tabs bind to
      // instead. (Before the redesign this was the app-wide active host, which the
      // picker rebound; it is now the surface pin's resolved host.)
      const seededBindingsKey =
        optimisticRows.length > 0
          ? hostQueryKeys.method<
              HostRpcRegistry,
              "worktree.listBindingsForEpic"
            >(hostId, "worktree.listBindingsForEpic", {
              epicId: input.epicId,
            })
          : null;
      const seedBindings = () => {
        if (seededBindingsKey === null) return;
        queryClient.setQueryData<{
          readonly rows: WorktreeBindingSelectorRowV12[];
        }>(seededBindingsKey, { rows: [...optimisticRows] });
      };
      // Seed the binding-list query cache with the folders the user just picked
      // BEFORE the create resolves, so the in-epic chip and the command-palette
      // Files/Diff openers show them immediately instead of flashing empty
      // during the in-flight create.
      seedBindings();
      const seedChatId = input.chat?.chatId ?? null;
      // EVERY landing create registers an entry now, not only one that wrote
      // rows. Two independent facts ride it and they are not the same question:
      // `seedRows` is the `worktree.changed` burst guard's (does an optimistic
      // seed need protecting?), while `heldForDeferredCreate` is the
      // create-path refetch hold's (will the host have no binding row to answer
      // with until a post-response `git worktree add` lands?). A deferred
      // create whose picked folder produced no rows is the pair that needs
      // both answers to differ.
      //
      // While the create is in flight the seed is authoritative: a
      // `worktree.changed` burst refetch could return pre-binding
      // `{ rows: [] }` and clobber it, so the burst invalidation only MARKS
      // this epic's binding queries until the create settles - and, on the
      // deferred path, until the chat's own provisioning outcome.
      // Built once and used twice - at submit, and by the recovery below. The
      // two must be the SAME entry: a recovery that re-registered with, say,
      // `heldForDeferredCreate: false` would hand a deferred create's epic to
      // the first refetch that asked, which is the whole condition the hold
      // exists to prevent.
      const seedEntry = {
        hostId,
        seededMessageId: input.chat?.initialMessage?.messageId ?? null,
        seedRows: seededBindingsKey !== null,
        heldForDeferredCreate: input.chat?.deferWorktreeProvisioning === true,
        // The release IS an invalidate and nothing else: scoped to this epic's
        // own key (not the host-wide method scope the success path uses) and at
        // the default `refetchType: "active"`, so a mounted chip refetches now
        // and an unmounted one is marked - which is what lands the worktree row
        // on the next mount of a tile the user closed mid-window.
        release: () => {
          void queryClient.invalidateQueries({
            queryKey: hostQueryKeys.method<
              HostRpcRegistry,
              "worktree.listBindingsForEpic"
            >(hostId, "worktree.listBindingsForEpic", {
              epicId: input.epicId,
            }),
          });
        },
      };
      markEpicCreateSeedPending(input.epicId, seedChatId, seedEntry);
      input.captureSeedRecovery(() => {
        // The seeded rows first, so a chip that mounts between these two lines
        // reads folders rather than the empty listing the teardown left.
        seedBindings();
        markEpicCreateSeedPending(input.epicId, seedChatId, seedEntry);
        // ARMED HERE, and this is the part a plain re-registration would miss.
        // The backstop is normally armed by `useEpicCreateForClient.onSuccess`
        // - which never ran, because the response is exactly what was lost. An
        // entry with no timer and no response to release it would hold this
        // epic's binding listing until something unrelated refetched it, which
        // is a worse outcome than the teardown this is undoing.
        armEpicCreateSeedHoldTimer(input.epicId, seedChatId);
      });
      const issueCurrent = input.issueCurrent;
      const wire = {
        epic: buildEpicLight({
          id: input.epicId,
          title: input.title,
          initialUserPrompt: input.initialUserPrompt,
          now: input.now,
        }),
        repoIdentifiers: buildRepoIdentifiers(
          input.workspaceFolders,
          input.workspaceFolderInfoByPath,
        ),
        workspaces: buildWorkspaceAssociations(
          input.workspaceFolders,
          input.workspaceFolderInfoByPath,
        ),
        chat: input.chat,
        owner,
      };
      const pending = input.pending;
      const request =
        pending === undefined
          ? wire
          : pending.runtime.pendingTask.request(
              pending.attempt,
              wire,
              pending.launch,
              async () => {
                if (
                  submitClient === null ||
                  writePressEnded(pending.press) ||
                  submitClient.getActiveHostId() !== hostId
                )
                  return "unknown";
                const result = await probeEpicExistence(
                  submitClient,
                  input.epicId,
                );
                if (writePressEnded(pending.press) || result === "give-up")
                  return "unknown";
                if (result === "exists") {
                  markEpicCreatedThisSession(input.epicId, hostId);
                  placeCreatedEpicInBackground(input.epicId, input.title);
                }
                return result;
              },
            );
      const issue = () => {
        if (pending?.intentOpening) {
          if (!pending.saveOpening(request))
            return Promise.reject(
              new Error("Could not save the opening message."),
            );
        }
        return createEpicMutateAsync({
          ...request,
          ...(pending?.intentOpening ? { openingIntent: true as const } : {}),
          ...(input.deadline === null ? {} : { deadline: input.deadline }),
          ...(input.deadlineOwnsOutcome
            ? { deadlineOwnsOutcome: true as const }
            : {}),
          ...(input.repairSignal === null
            ? {}
            : { repairSignal: input.repairSignal }),
          ...(issueCurrent === undefined
            ? {}
            : {
                // mutateAsync can point at a later render after the projection save.
                issueCurrent: createIssueCheck(
                  submitClient,
                  hostId,
                  issueCurrent,
                ),
              }),
        });
      };
      return issue()
        .then((response) => {
          // A REFUSAL resolves, so it arrives HERE and not in the `.catch`
          // below - and the two arms want opposite things. Rolling back is
          // what a refusal needs: the seed exists to cover the in-flight
          // window for an epic that is about to exist, and after a refusal no
          // epic ever will, so re-asserting it would leave the chip and the
          // palette's Files/Diff openers listing folders for an epic id the
          // host never created. Same teardown as the rejection arm, minus the
          // rethrow: the call sites' own refusal branches settle the attempt,
          // and turning this into a rejection would route a refused create
          // into `onError`'s generic "Couldn't create task." toast, discarding
          // the host's message and the repair the typed arm exists to offer.
          if (epicCreateResponseUncommitted(response)) {
            // UNCONDITIONAL, and it has to be: `onSuccess` returned at the
            // refusal before any hold or timer, and `onError` never touches the
            // marker, so nothing else would ever remove this entry.
            clearEpicCreateSeedPending(input.epicId, seedChatId);
            if (seededBindingsKey !== null) {
              queryClient.removeQueries({ queryKey: seededBindingsKey });
            }
            return response;
          }
          // Re-assert the seed after success to overwrite a racing first fetch
          // that returned `[]` before the host's warm-slot create seed landed
          // (no flicker). `useEpicCreateForClient`'s invalidation then
          // reconciles to the host's truth, including later removals, so the
          // chip can't get stuck showing removed folders.
          seedBindings();
          // UNHELD ONLY. A held entry has to survive its own response: the hold
          // was established at submit and `onSuccess` armed its timer before
          // this arm runs, so an unconditional delete here would leave nothing
          // that ever invalidates the epic's key - the chip would sit on the
          // seeded folders with no worktree row to follow. The tile driver (or
          // that timer) releases it.
          clearUnheldEpicCreateSeed(input.epicId, seedChatId);
          return response;
        })
        .catch((error: unknown) => {
          // Unconditional, like the refusal arm. A lifecycle throw inside
          // `onSuccess` AFTER the timer arm also rejects `mutateAsync` into
          // here, so this delete is what cancels that orphaned timer; for a
          // seeded entry the `removeQueries` below then makes the lost hold a
          // cold refetch of host truth rather than a stuck chip.
          clearEpicCreateSeedPending(input.epicId, seedChatId);
          // Roll back the seed so a failed create can't leave the chip showing
          // folders for an epic that never existed.
          if (seededBindingsKey !== null) {
            queryClient.removeQueries({ queryKey: seededBindingsKey });
          }
          throw error;
        })
        .then((response) => ({ ...response, createdOwner: owner }));
    },
    [createEpicMutateAsync, queryClient, submitClient],
  );

  // Everything from building `submittedContent` through the optimistic
  // local-state writes + navigation + host create. Pulled into its own callback
  // so the dispatcher below can feed it either the synchronously re-inlined
  // content (cached images, no await) or the IndexedDB-resolved content
  // (restored draft) while the sync local-state/nav block stays byte-identical
  // across both paths.
  const finalizePreparedSubmission = useCallback(
    (input: PreparedLandingSubmissionInput, launch: NewChatLaunch) => {
      const { resolvedContent, text, args, workspaceContext, attempt } = input;
      const startable = startablePreparedSubmission(args, attempt);
      if (startable === null) {
        draftRuntimeRegistry.complete(attempt);
        return;
      }
      const activeHostId = input.hostId;
      const { toolbar } = args;
      const { editor, runtime } = startable;

      const submittedContent = sendableOrTold(
        buildSubmittedChatJSONContent(resolvedContent, args.slashCatalog),
        input.files,
      );
      if (submittedContent === null) {
        draftRuntimeRegistry.complete(attempt);
        return;
      }
      // The same document the host gets, but hash-only — for the handoff entry,
      // which is persisted and roots those bytes against GC. Built through the
      // SAME normalizer so the two can only differ in the image payload, never
      // in the slash-command chip or any other structural rewrite.
      const handoffContent = buildSubmittedChatJSONContent(
        input.hashOnlyContent,
        args.slashCatalog,
      );
      const profile = useAuthStore.getState().profile;

      const { settings } = launch;
      if (settings.model.length === 0) {
        draftRuntimeRegistry.complete(attempt);
        return;
      }
      // Global, single-selection billing context captured at create time; it
      // rides as a sibling of the per-chat settings on the initial message.
      const { introAtSend } = args;
      const accountContext = runtime.pendingTask.billingFor(
        attempt,
        args.accountContext,
      );
      // The folded chat is bound to a device for life. `activeHostId` is the
      // composer's re-validated placement host (see the input's `hostId`), so
      // there is no "no active device" arm left here - a missing/unusable
      // placement was already refused inline before this ran.
      if (refuseWorkspaceOfAnotherHost(workspaceContext, activeHostId)) {
        draftRuntimeRegistry.complete(attempt);
        return;
      }

      // Those of the agent the composer started while this draft was written
      // when it was started for exactly this launch, else fresh ones. Taking
      // them takes its stream, which is this Send's until the create below is
      // dispatched and closes it once settled: every other way out, a return
      // or a throw, closes it in the `finally`.
      // The press fixed them for its task's surface (`beginTask`); a Send
      // with no such surface takes them here.
      const launchIds = runtime.pendingTask.launch(attempt, () => {
        const taken = takeNewChatLaunchIds(
          attempt.draftId,
          activeHostId,
          launch,
        );
        return {
          epicId: taken.epicId,
          chatId: taken.chatId,
          tabId: uuidv4(),
          messageId: uuidv4(),
          clientActionId: uuidv4(),
          close: taken.close,
        };
      });
      const { epicId, chatId, tabId, messageId, clientActionId } = launchIds;
      let createDispatched = false;
      let ownerContinuationOwnsLaunch = false;
      try {
        // Pre-mint so the same ids ride on `epic.createChat`'s `initialMessage`
        // (turn-overlap) and any fallback `send`; the host dedupes on them.
        const now = Date.now();
        const userId = profile?.userId ?? null;
        const sentTask = { epicId, chatId, hostId: activeHostId, userId };
        const initialMessage =
          userId !== null
            ? {
                messageId,
                clientActionId,
                content: submittedContent,
                sender: { type: "user" as const, userId },
                settings,
                accountContext,
                // The machine this composer runs on, NOT `activeHostId` (where
                // the chat is created): read at submit exactly as a send frame
                // reads it, so the first turn's browser is placed by the same
                // fact as every later one.
                sentFromHostId: readLocalHostIdSnapshot(),
                // Spread rather than a `false` literal, like the sibling opt-in
                // below: absent and `false` read identically on the host, and a
                // request that names the key only when it is asking for something
                // keeps the wire honest about which creates carry hashes.
                ...(input.attachmentsByHash
                  ? { attachmentsByHash: true as const }
                  : {}),
              }
            : null;

        // The task and its first chat are stored untitled; the displayed
        // labels are derived at render via `epicDisplayTitle`, and the host
        // generates their titles.
        const epicTitle = "";
        const chatTitle = "";
        const confirmedAccountId = confirmedLandingSendAccount(
          initialMessage !== null,
          userId,
        );
        const sameSendingAccount = (): boolean =>
          userId === (useAuthStore.getState().profile?.userId ?? null) &&
          (confirmedAccountId === null ||
            currentDraftBlobOwnerId() === confirmedAccountId);

        let confirmedSource: ConfirmedLandingDraftSource | null = null;
        const ownsSubmittedRow = (): boolean => {
          if (
            args.originalEpoch === undefined ||
            !sameSendingAccount() ||
            !accountWriteLifetimeCurrent(workspaceContext.lifetime) ||
            !draftRuntimeRegistry.isCurrentRuntime(runtime) ||
            !runtime.ownsAttempt(attempt) ||
            runtime.store.getState().contentRevision !== attempt.contentRevision
          )
            return false;
          const row = useLandingDraftStore
            .getState()
            .drafts.find((entry) => entry.id === attempt.draftId);
          return (
            row !== undefined &&
            (row.ownershipEpoch ?? null) === args.originalEpoch &&
            introDraftMarkedAs(attempt.draftId, introAtSend)
          );
        };

        let taskEnvironmentAtDispatch: TaskSyncTarget | undefined;
        const activateCreatedEpic = (): void => {
          activateCreatedEpicTab(navigate, epicId, tabId);
        };
        // Main's confirmed source is consumed only through the guarded replace.
        const placeConfirmedLandedEpic = (
          settlement: DraftSubmissionSettlement,
          accountId: string,
          reservedTab: EpicViewTab | null,
        ): void => {
          const source = confirmedSource;
          const row = useLandingDraftStore
            .getState()
            .drafts.find((draft) => draft.id === attempt.draftId);
          if (source === null || row === undefined || !ownsSubmittedRow())
            return;
          const witness: { state: "pre" | "consumed" | "uncertain" } = {
            state: "pre",
          };
          const current = (): boolean =>
            ownsSubmittedRow() &&
            draftRuntimeRegistry.settlement(attempt).kind === settlement.kind;
          const consumed = (): boolean =>
            witness.state === "consumed" &&
            sameSendingAccount() &&
            accountWriteLifetimeCurrent(workspaceContext.lifetime) &&
            !draftRuntimeRegistry.hasRuntime(attempt.draftId) &&
            !useLandingDraftStore
              .getState()
              .drafts.some((draft) => draft.id === attempt.draftId);
          const consume = () =>
            consumeConfirmedLandingDraft({
              row,
              runtime,
              attempt,
              accountId,
              source,
              current,
              witness,
            });
          const publish = (): void => {
            markUntitledEpicTitlePending(epicId, epicTitle);
            scheduleLandingImageReconcile();
          };
          const placed =
            settlement.kind === "closed"
              ? { kind: "missing" as const }
              : tabCommandCoordinator.replaceDraftWithEpicGuarded({
                  command: {
                    draftId: attempt.draftId,
                    epicId,
                    epicTabId: tabId,
                    epicName: epicTitle,
                  },
                  reservedTab,
                  current,
                  postConsumeCurrent: consumed,
                  consume,
                  consumptionState: () => witness.state,
                  publishTaskMetadata: publish,
                });
          if (placed.kind === "veto" || placed.kind === "uncertain") return;
          if (placed.kind === "missing") {
            if (consume() !== "consumed" || !consumed()) return;
            placeCreatedEpicInBackground(epicId, epicTitle);
          }
          if (!consumed()) return;
          args.onCreated?.(epicId);
          if (
            placed.kind === "replaced" &&
            placed.activate &&
            consumed() &&
            placementOwnedFocusedRoute(attempt.placement)
          )
            activateCreatedEpic();
        };
        // A create reply and a successful deadline lookup must use the same placement.
        const placeLandedEpic = (
          settlement: DraftSubmissionSettlement,
        ): void => {
          // The placement takes the Start page away, with what was typed there.
          deliverStartPageOpening(attempt.draftId, sentTask);
          // The task's surface has shown this tab's record since the press;
          // the placement opens that record rather than a new one.
          const landed = runtime.pendingTask.landed(attempt);
          const reservedTab =
            landed !== null && landed.ids.tabId === tabId ? landed.tab : null;
          try {
            placeAnsweredEpic(settlement, reservedTab);
          } finally {
            runtime.pendingTask.settleLanded();
          }
        };
        const placeAnsweredEpic = (
          settlement: DraftSubmissionSettlement,
          reservedTab: EpicViewTab | null,
        ): void => {
          rememberTaskEnvironment(
            userId,
            epicId,
            activeHostId,
            taskEnvironmentAtDispatch,
          );
          // The draft goes with the epic only while it holds what was sent,
          // its text and its marker: one marked anew since is still a new
          // task, and stays a draft with its newer marker. A draft
          // that goes goes still marked, so it is never stored as a shared
          // draft.
          const asSent =
            settlement.kind === "current" &&
            introDraftMarkedAs(attempt.draftId, introAtSend);
          if (
            (asSent || settlement.kind === "closed") &&
            workspaceContext.lifetime.accountId !== null &&
            accountPreferencesServedByMainProcess() &&
            workspaceContext.stagedPick !== null
          ) {
            const { key, revision } = workspaceContext.stagedPick;
            applyWorktreeStagingWrite(workspaceContext.lifetime, (staging) => {
              staging.releaseIntentForDispatch(key, revision);
            });
          }
          if (
            confirmedAccountId !== null &&
            (asSent || settlement.kind === "closed")
          ) {
            placeConfirmedLandedEpic(
              settlement,
              confirmedAccountId,
              reservedTab,
            );
            return;
          }
          args.onCreated?.(epicId);
          if (asSent) {
            placeCreatedDraftEpic({
              draftId: attempt.draftId,
              epicId,
              tabId,
              epicTitle,
              editor,
              placement: attempt.placement,
              activate: activateCreatedEpic,
            });
            return;
          }
          // Content or marker changed after send: keep that later edit. A
          // close during create used to be the same branch because close
          // destroyed the row; now close retains, so `"closed"` must still
          // delete, or the sent text stays as a draft alongside the new epic.
          placeCreatedEpicInBackground(epicId, epicTitle);
          if (settlement.kind === "closed")
            useLandingDraftStore.getState().deleteDraft(attempt.draftId);
        };

        // Filled synchronously by `createLandingEpic` before it dispatches, and
        // read only on the one branch that learns a rejected create landed after
        // all. A holder rather than a bare `let` so no flow analysis has to
        // reason about an assignment that happens inside a callback.
        const seedRecovery: { run: (() => void) | null } = { run: null };
        let dispatchedOwner: string | null = null;
        let dispatchClearRevision: number | null = null;
        const clearPassed = (): boolean => {
          const revision = currentDesktopClearRevision();
          return (
            dispatchClearRevision !== null &&
            dispatchClearRevision >= 0 &&
            revision !== null &&
            revision > dispatchClearRevision
          );
        };
        const recordConfirmedDelivery = (): void => {
          const source = confirmedSource;
          if (
            runtime.sourceWasTransferred() ||
            source === null ||
            confirmedAccountId === null ||
            !sameSendingAccount() ||
            !clearPassed() ||
            runtime.store.getState().contentRevision !==
              attempt.contentRevision ||
            useLandingDraftStore
              .getState()
              .drafts.some((draft) => draft.id === attempt.draftId)
          )
            return;
          recordConfirmedLandingDraftDelivery(
            attempt.draftId,
            dispatchedOwner === null
              ? null
              : { hostId: dispatchedOwner, accountId: confirmedAccountId },
            confirmedAccountId,
            { ...source, kind: "after-clear" },
          );
        };

        const ownsDeadline = landingSendHasDeadline(initialMessage !== null);
        // The deadline starts once the create's content is final, after any
        // upload, and only for a desktop first message, as main stamps it.
        const deadline = ownsDeadline ? startLandingSendDeadline(now) : null;
        const desktopClearRequired =
          desktopLandingSends() || accountPreferencesServedByMainProcess();
        const repairSignal =
          deadline === null ? null : draftMirrorAttemptSignal(deadline.signal);
        let finished = false;
        const finish = (): boolean => {
          if (finished) return false;
          finished = true;
          if (deadline !== null) {
            deadline.signal.removeEventListener("abort", onDeadline);
            deadline.stop();
          }
          return true;
        };
        const scope = { hostId: activeHostId, userId, epicId };
        let negotiatedOpening = false;
        let intentOpening = false;
        const releasePick = (): void => {
          if (negotiatedOpening)
            updateLandingOpeningPick(
              workspaceContext,
              clientActionId,
              "release",
            );
          else clearConsumedLandingWorktreeIntent(workspaceContext);
        };
        const keepUnanswered = (): void => {
          if (!finish()) return;
          if (sameSendingAccount() && !clearPassed())
            runtime.pendingTask.pendingIntent(
              attempt,
              "Couldn’t confirm task creation. Retry to check.",
            );
          discardRetiredLandingEpic({ epicId, chatId });
          draftRuntimeRegistry.complete(attempt);
        };
        const unansweredOpening = (error: unknown): boolean =>
          intentOpening &&
          (!(error instanceof HostRpcError) ||
            createLeftNoAnswer(error) ||
            hostWriteFailureOutcome(error, activeHostId) === "unknown");
        const onDeadline = (): void => {
          if (finished) return;
          launchIds.close();
          if (createDispatched && intentOpening) {
            keepUnanswered();
            return;
          }
          void (async () => {
            const outcome =
              createDispatched && userId !== null
                ? await decideAtDeadline(
                    {
                      accountId: userId,
                      hostId: activeHostId,
                      epicId,
                      lookupBudget: "landing",
                    },
                    {
                      clientFor: (hostId) =>
                        hostId === activeHostId ? submitClient : null,
                    },
                    Date.now() + 1_000,
                  ).catch(() => "deadline-given-up" as const)
                : "deadline-given-up";
            if (!finish()) return;
            try {
              const settlement = draftRuntimeRegistry.settlement(attempt);
              if (
                clearPassed() ||
                !sameSendingAccount() ||
                writePressEnded(input.press) ||
                settlement.kind === "retired"
              ) {
                if (outcome === "landed" && clearPassed())
                  recordConfirmedDelivery();
                discardRetiredLandingEpic({ epicId, chatId });
              } else if (outcome === "landed") {
                useFirstTaskGuideStore.getState().dismiss();
                releasePick();
                markEpicCreatedThisSession(epicId, activeHostId);
                seedRecovery.run?.();
                placeLandedEpic(settlement);
              } else {
                if (outcome === "deadline-absent")
                  runtime.pendingTask.madeNothing(attempt);
                if (createDispatched)
                  settleUnlandedLandingEpic({
                    epicId,
                    chatId,
                    hostId: activeHostId,
                    userId,
                  });
                toast.error("Couldn't create task.");
              }
            } finally {
              draftRuntimeRegistry.complete(attempt);
            }
          })();
        };
        const armOwnedDeadline = (): void => {
          if (!ownsDeadline || deadline === null) return;
          deadline.signal.addEventListener("abort", onDeadline, { once: true });
          if (deadline.pastDeadline()) deadline.expire();
          else if (deadline.signal.aborted) onDeadline();
        };
        armOwnedDeadline();

        const stopBeforeDispatch = (): void => {
          if (!finish()) return;
          draftRuntimeRegistry.complete(attempt);
          launchIds.close();
        };
        // Capturing main's source can synchronously publish a Clear or end the press.
        const dispatchExpired = (): boolean =>
          finished ||
          deadline?.signal.aborted === true ||
          deadline?.pastDeadline() === true;
        const canStartOwnedCreate = (): boolean => {
          if (finished) return false;
          if (
            deadline?.signal.aborted === true ||
            deadline?.pastDeadline() === true
          ) {
            if (ownsDeadline) deadline.expire();
            else stopBeforeDispatch();
            return false;
          }
          if (
            writePressEnded(input.press) ||
            !stagedSubmissionCurrent(args) ||
            !runtime.canStartCreate(attempt)
          ) {
            finish();
            draftRuntimeRegistry.complete(attempt);
            return false;
          }
          return true;
        };
        // A message this device did not save is not sent; the draft stays, and
        // nothing is remembered for an epic that is never created.
        const savedInitialChatHandoff = (
          taskEnvironment: TaskSyncTarget | undefined,
          opening: TaskOpening | undefined,
        ): boolean => {
          if (
            saveInitialChatHandoff({
              hostId: activeHostId,
              userId,
              epicId,
              chatId,
              content: handoffContent,
              ...(opening === undefined ? {} : { opening }),
              accountContext,
              settings,
              worktreeIntent: workspaceContext.worktreeIntent,
              workspaceBindings: buildOptimisticWorkspaceBindingRows(
                workspaceContext.workspaceFolders,
                workspaceContext.workspaceFolderInfoByPath,
                activeHostId,
              ),
              placement: null,
              opensNewTask: true,
              ...(taskEnvironment === undefined ? {} : { taskEnvironment }),
              messageId,
              clientActionId,
              createdAt: Date.now(),
            })
          )
            return true;
          finish();
          if (!writePressEnded(input.press) && stagedSubmissionCurrent(args))
            reportMessageNotSaved();
          draftRuntimeRegistry.complete(attempt);
          return false;
        };
        const createNoLongerStartable = (): boolean =>
          dispatchExpired() ||
          writePressEnded(input.press) ||
          !stagedSubmissionCurrent(args) ||
          !runtime.canStartCreate(attempt);
        /** The revision main's confirmed source was captured under, else the live one. */
        const clearRevisionAtDispatch = (): number | null =>
          confirmedSource?.clearRevision ?? currentDesktopClearRevision();
        const confirmedSourceLost = (): boolean =>
          confirmedSource !== null &&
          (!ownsSubmittedRow() ||
            !runtime.canStartCreate(attempt) ||
            writePressEnded(input.press) ||
            clearPassed());
        /** A retired attempt whose rejection leaves nothing for this Send to settle. */
        const retiredWithoutOutcome = (
          error: unknown,
          leftToDeadline: boolean,
        ): boolean =>
          draftRuntimeRegistry.settlement(attempt).kind === "retired" &&
          (!clearPassed() ||
            !sameSendingAccount() ||
            (!leftToDeadline &&
              (!(error instanceof HostRpcError) ||
                !createOutcomeIsDecidable(error))));
        const dispatchWithOwner = (owner: LandingOwnerTeam | null): void => {
          try {
            if (!canStartOwnedCreate()) return;
            const taskEnvironment = taskEnvironmentForCreate(
              userId,
              owner,
              activeHostId,
            );
            taskEnvironmentAtDispatch = taskEnvironment;
            negotiatedOpening = usesOpeningProtocol(
              activeHostId,
              initialMessage !== null,
              args.browserWithoutLocks,
            );
            intentOpening = negotiatedOpening && !args.browserWithoutLocks;
            const stopUnissued = (notify: (() => void) | null): void => {
              const ownsOutcome = finish();
              try {
                if (ownsOutcome) notify?.();
              } finally {
                try {
                  failPendingInitialChatHandoffByAction(
                    { hostId: activeHostId, userId, epicId },
                    chatId,
                    clientActionId,
                    "Couldn't create the task.",
                  );
                } catch {
                  /* preserve the draft if the handoff cannot be updated */
                }
                discardRetiredLandingEpic({ epicId, chatId });
                draftRuntimeRegistry.complete(attempt);
              }
            };
            const ordinarySendCurrent = (): boolean => {
              const lifetime = workspaceContext.draftLifetime;
              return (
                lifetime?.owner === userId &&
                draftOwnerLifetimeCurrent(lifetime) &&
                unresolvedOpeningRefusal(attempt.draftId) === null &&
                selectInitialChatHandoff(
                  useInitialChatHandoffStore.getState(),
                  scope,
                )?.opening === undefined
              );
            };
            const prepareHandoff = (): boolean => {
              if (!negotiatedOpening)
                return savedInitialChatHandoff(taskEnvironment, undefined);
              if (intentOpening) {
                if (openingCanSettle(workspaceContext.draftLifetime, userId))
                  return true;
              } else if (
                ordinarySendCurrent() &&
                sendsAsQueueOwner(submitClient, userId) &&
                updateLandingOpeningPick(
                  workspaceContext,
                  clientActionId,
                  "bind",
                )
              ) {
                return savedInitialChatHandoff(taskEnvironment, undefined);
              }
              stopUnissued(reportMessageNotSaved);
              return false;
            };
            if (!prepareHandoff()) return;
            if (!stagedSubmissionCurrent(args)) {
              stopUnissued(null);
              return;
            }
            // The host request remains a one-shot mutation. Local handoff state is
            // prepared before it, but the draft/layout is deliberately untouched
            // until this exact runtime's create reports success. Last-run memory is
            // keyed by the host the chat is created on (`activeHostId`, resolved
            // and null-guarded above).
            const lastRunSettings = { ...settings, ...toolbar.historyOverride };
            applyAccountWrite(workspaceContext.lifetime, () => {
              const preferences = useComposerRunSettingsStore.getState();
              preferences.setGlobalRunSettings(
                activeHostId,
                lastRunSettings,
                now,
              );
              preferences.setEpicRunSettings(
                epicId,
                activeHostId,
                lastRunSettings,
                now,
              );
            });
            rememberLandingWorktreeIntent(workspaceContext, epicId, now);
            // Spinner anchor is the pre-generation title (empty here); it clears once
            // a non-empty title is projected or the backstop fires.
            if (initialMessage !== null) {
              // Anchor the chat-title spinner on the empty store (mirrors the epic
              // spinner above): an untitled chat's expected pre-generation value
              // is `""`. The spinner shows while the projected title is still
              // empty and clears once a non-empty AI title is projected (or the
              // 30s backstop fires).
              markUntitledChatTitlePending(chatId, chatTitle);
            }

            if (createNoLongerStartable()) {
              stopUnissued(null);
              return;
            }
            /** False when a confirmed desktop Send cannot capture main's exact source. */
            const captureDispatchSource = (): boolean => {
              if (
                (!args.desktopAtPress && !desktopClearRequired) ||
                initialMessage === null
              )
                return true;
              const row = useLandingDraftStore
                .getState()
                .drafts.find((draft) => draft.id === attempt.draftId);
              if (confirmedAccountId === null || row === undefined)
                return false;
              confirmedSource = captureConfirmedLandingSource({
                row,
                runtime,
                accountId: confirmedAccountId,
                lifetime: workspaceContext.lifetime,
                current: () =>
                  ownsSubmittedRow() &&
                  runtime.canStartCreate(attempt) &&
                  !writePressEnded(input.press) &&
                  stagedSubmissionCurrent(args),
              });
              if (confirmedSource === null) return false;
              dispatchedOwner = landingDraftOwner(attempt.draftId);
              return true;
            };
            if (!captureDispatchSource()) {
              stopUnissued(null);
              return;
            }
            if (dispatchExpired()) {
              stopUnissued(null);
              return;
            }
            if (!runtime.markCreateStarted(attempt)) {
              stopUnissued(null);
              return;
            }
            markStartPageSending(attempt.draftId, sentTask);
            dispatchClearRevision = clearRevisionAtDispatch();
            if (confirmedSourceLost()) {
              stopUnissued(null);
              return;
            }
            // Mark before the one-shot create request so the existence reconciler
            // cannot prune the result while `epic.listTasks` still lags it. The
            // create host rides along so the epic session opens against the machine
            // that holds the local-first warm slot - any other host cold-opens into
            // a cloud NOT_FOUND until the create host's background connect lands.
            markEpicCreatedThisSession(epicId, activeHostId);

            // The opt-in, on the four facts this surface has in hand. It travels with
            // the UI for the state it produces (the queued row, the setup card and
            // its Retry), which all ship in the same change - so no client ever asks
            // for a worktree created after the response without being able to show
            // the user what is happening to it.
            const deferWorktreeProvisioning = shouldDeferWorktreeProvisioning({
              hostId: activeHostId,
              method: "epic.create",
              hasInitialMessage: initialMessage !== null,
              workspaceMode: workspaceContext.workspaceMode,
              worktreeIntent: workspaceContext.worktreeIntent,
            });

            const currentStagedIssue = (): boolean =>
              stagedIssueCurrentAtDispatch(
                workspaceContext.lifetime,
                desktopClearRequired,
                () =>
                  args.stagedIssueCurrent?.() === true &&
                  deadline?.signal.aborted !== true &&
                  deadline?.pastDeadline() !== true &&
                  !writePressEnded(input.press) &&
                  !attemptAborted(attempt) &&
                  runtime.ownsAttempt(attempt),
              );
            const currentStagedPresentation = (): boolean =>
              stagedIssueCurrentAtDispatch(
                workspaceContext.lifetime,
                desktopClearRequired,
                () =>
                  args.stagedIssueCurrent?.() === true &&
                  !writePressEnded(input.press) &&
                  !attemptAborted(attempt) &&
                  runtime.ownsAttempt(attempt),
              );
            const stagedCheck =
              args.stagedIssueCurrent === undefined
                ? undefined
                : currentStagedIssue;
            const currentOpeningPress = (): boolean =>
              (intentOpening
                ? openingCanSettle(workspaceContext.draftLifetime, userId)
                : ordinarySendCurrent()) &&
              sameSendingAccount() &&
              sendsAsQueueOwner(submitClient, userId) &&
              !clearPassed() &&
              !writePressEnded(input.press) &&
              runtime.ownsAttempt(attempt) &&
              supportsOpeningIntent(activeHostId) &&
              (stagedCheck === undefined || stagedCheck());
            const created = createLandingEpic({
              pending: {
                runtime,
                attempt,
                launch,
                press: input.press,
                intentOpening,
                saveOpening: (request) => {
                  const held = selectInitialChatHandoff(
                    useInitialChatHandoffStore.getState(),
                    scope,
                  );
                  if (held !== null && held.clientActionId !== clientActionId) {
                    stopUnissued(reportMessageNotSaved);
                    return false;
                  }
                  if (!currentOpeningPress()) {
                    keepUnanswered();
                    return false;
                  }
                  const source = openingSource(attempt.draftId, activeHostId);
                  const chat = request.chat;
                  const message = chat?.initialMessage;
                  if (
                    !source ||
                    !chat ||
                    !message ||
                    collectImageAtoms(handoffContent).some(
                      (atom) => atom.hash === null || atom.b64content !== null,
                    )
                  ) {
                    stopUnissued(reportMessageNotSaved);
                    return false;
                  }
                  const bare = new Set(hashOnlyImageHashes(message.content));
                  const inlineHashes = hashOnlyImageHashes(
                    handoffContent,
                  ).filter((hash) => !bare.has(hash));
                  const pick = workspaceContext.stagedPick;
                  if (
                    !updateLandingOpeningPick(
                      workspaceContext,
                      clientActionId,
                      "bind",
                    )
                  ) {
                    stopUnissued(reportMessageNotSaved);
                    return false;
                  }
                  return savedInitialChatHandoff(taskEnvironment, {
                    draftId: attempt.draftId,
                    source:
                      pick === null
                        ? source
                        : {
                            ...source,
                            stagedPick: {
                              draftId: workspaceContext.draftId,
                              revision: pick.revision,
                              intent: pick.intent,
                            },
                          },
                    ...(confirmedSource === null ? {} : { confirmedSource }),
                    request: {
                      ...request,
                      chat: {
                        ...chat,
                        initialMessage: { ...message, content: handoffContent },
                      },
                    },
                    ...(inlineHashes.length === 0 ? {} : { inlineHashes }),
                    intent: null,
                    committed: false,
                  });
                },
              },
              epicId,
              hostId: activeHostId,
              title: epicTitle,
              initialUserPrompt: text,
              workspaceFolders: workspaceContext.workspaceFolders,
              workspaceFolderInfoByPath:
                workspaceContext.workspaceFolderInfoByPath,
              now,
              deadline,
              deadlineOwnsOutcome: ownsDeadline,
              repairSignal,
              issueCurrent: negotiatedOpening
                ? () => {
                    const live = selectInitialChatHandoff(
                      useInitialChatHandoffStore.getState(),
                      scope,
                    );
                    return (
                      live?.clientActionId === clientActionId &&
                      (!intentOpening || live.opening?.committed === false) &&
                      live.hostId === activeHostId &&
                      currentOpeningPress()
                    );
                  }
                : stagedCheck,
              captureSeedRecovery: (recover) => {
                seedRecovery.run = recover;
              },
              owner,
              chat: {
                chatId,
                parentId: null,
                hostId: activeHostId,
                // Untitled unless named above; the "Untitled agent" /
                // first-message fallback is a render concern, never baked into
                // the stored title.
                title: chatTitle,
                workspaceMode: workspaceContext.workspaceMode,
                worktreeIntent: startIntentOf(launch),
                initialMessage,
                // Spread rather than a `false` literal: absent and `false` mean the
                // same thing to the host, but a plain local-folder create on a `@1.2`
                // host is supposed to ship NO field, and a request that names the key
                // only when it is asking for something keeps the wire honest about
                // which creates opted in.
                ...(deferWorktreeProvisioning
                  ? { deferWorktreeProvisioning: true }
                  : {}),
              },
            });
            // Once the create has reached the host, closing the stream releases
            // nothing the chat uses: the host claimed its early agent, or refuses
            // its late open.
            createDispatched = true;
            void created.then(launchIds.close, launchIds.close);
            const acceptCreate = (response: LandingEpicCreateResult): void => {
              if (!finish()) return;
              const settlement = draftRuntimeRegistry.settlement(attempt);
              if (
                clearPassed() ||
                !sameSendingAccount() ||
                settlement.kind === "retired"
              ) {
                settleRetiredCreateResponse({
                  response,
                  runtime,
                  attempt,
                  epicId,
                  chatId,
                  clearPassed: clearPassed(),
                  recordConfirmedDelivery,
                });
                return;
              }
              if (
                settleUncommittedLiveCreateResponse({
                  response,
                  runtime,
                  attempt,
                  press: input.press,
                  activeHostId,
                  userId,
                  epicId,
                  chatId,
                  clientActionId,
                })
              ) {
                return;
              }
              // The server accepted the exact staged worktree intent. Failed
              // preparation and rejected create paths leave it intact for retry.
              useFirstTaskGuideStore.getState().dismiss();
              releasePick();
              // Re-anchor the create-race window on COMPLETION - see the terminal
              // flow's copy for why. This flow needs it most: the tab is opened
              // below, INSIDE this handler, so a create slower than the window
              // would hand the session an already-expired seed and open it on the
              // effective host - the exact race this marker exists to prevent.
              markEpicCreatedThisSession(epicId, activeHostId);
              // The host committed the chat before answering, so its tile may
              // subscribe without waiting for the epic projection to list it.
              markInitialChatLanded(activeHostId, epicId, chatId);
              // This window made the new task's first chat, which its host
              // makes the task's bot: it opens as the conversation, and takes
              // the person's messages, before its record arrives. A host on an
              // older Traycer labels no chat, so there it waits for the record.
              if (!hostRunsOlderTraycer(activeHostId)) {
                noteNewTaskBot(activeHostId, epicId, chatId);
              }
              if (!intentOpening)
                syncLandedHandoffFromCreateResponse({
                  response,
                  activeHostId,
                  userId,
                  epicId,
                  chatId,
                });
              try {
                placeLandedEpic(settlement);
              } finally {
                draftRuntimeRegistry.complete(attempt);
              }
            };
            void created
              .then(async (response) => {
                if (finished) return;
                if (!intentOpening) return acceptCreate(response);
                // Placement chooses where to issue. Its selection can move
                // while this host answers the already issued request.
                const current = () =>
                  !finished &&
                  openingCanSettle(workspaceContext.draftLifetime, userId) &&
                  sameSendingAccount() &&
                  !writePressEnded(input.press) &&
                  !clearPassed() &&
                  runtime.ownsAttempt(attempt);
                const accepted = await applyOpeningAnswer({
                  scope,
                  actionId: clientActionId,
                  response,
                  current,
                  settle: () => acceptCreate(response),
                });
                if (accepted) return;
                if (current()) keepUnanswered();
                else if (finish())
                  settleRetiredCreateResponse({
                    response,
                    runtime,
                    attempt,
                    epicId,
                    chatId,
                    clearPassed: clearPassed(),
                    recordConfirmedDelivery,
                  });
              })
              .catch((error: unknown) => {
                if (finished) return;
                if (unansweredOpening(error)) {
                  keepUnanswered();
                  return;
                }
                if (error instanceof HostRpcError && !createLeftNoAnswer(error))
                  runtime.pendingTask.refused(
                    attempt,
                    error.code,
                    fullDiskLine(error, activeHostId),
                  );
                if (
                  args.stagedIssueCurrent !== undefined &&
                  error instanceof HostRpcError &&
                  hostWriteFailureOutcome(error, activeHostId) === "not-sent"
                ) {
                  stopUnissued(() => {
                    if (
                      ownsDeadline &&
                      createLeftNoAnswer(error) &&
                      currentStagedPresentation()
                    )
                      toastFromHostError(error, "Couldn't create task.");
                  });
                  return;
                }
                const leftToDeadline =
                  ownsDeadline && createLeftNoAnswer(error);
                // A retired attempt takes the same exit as the success path above:
                // the id-scoped leftovers still have to go, but `markFailed` must
                // not - it would mark the outgoing identity's handoff as failed
                // after its attempt was retired.
                if (retiredWithoutOutcome(error, leftToDeadline)) {
                  finish();
                  discardRetiredLandingEpic({ epicId, chatId });
                  draftRuntimeRegistry.complete(attempt);
                  return;
                }
                if (writePressEnded(input.press)) {
                  finish();
                  discardRetiredLandingEpic({ epicId, chatId });
                  draftRuntimeRegistry.complete(attempt);
                  return;
                }
                // ONE class of rejection no longer means "the epic never landed".
                // This create carries `idempotencyKey = epicId`, so an ambiguous
                // post-send drop (or a `keyReuseConflict`) leaves an epic the host
                // can be asked about by name - and tearing local state down for an
                // epic that DOES exist is the expensive mistake here: the handoff
                // moves to `failed`, the create marker is dropped, and the user is
                // told a task they now own was not created. Every other rejection is
                // its own answer and settles immediately, as before.
                // A create the deadline cancelled is the deadline's to settle.
                if (
                  !(error instanceof HostRpcError) ||
                  error instanceof HostRequestAbortedError ||
                  !createOutcomeIsDecidable(error)
                ) {
                  if (!leftToDeadline) {
                    finish();
                    settleUnlandedLandingEpic({
                      epicId,
                      chatId,
                      hostId: activeHostId,
                      userId,
                    });
                    draftRuntimeRegistry.complete(attempt);
                  }
                  return;
                }
                // This Send owns the poll, its notice and its settlement.
                void pollEpicExistence({
                  client: submitClient,
                  hostId: activeHostId,
                  epicId,
                  isCurrent: () => !finished && !writePressEnded(input.press),
                }).then(
                  (verdict) => {
                    if (finished) return;
                    if (writePressEnded(input.press)) {
                      finish();
                      discardRetiredLandingEpic({ epicId, chatId });
                      draftRuntimeRegistry.complete(attempt);
                      return;
                    }
                    if (verdict !== "exists") {
                      if (!leftToDeadline) {
                        finish();
                        if (verdict === "absent")
                          runtime.pendingTask.madeNothing(attempt);
                        toastCreateOutcomeUnknown(error);
                        settleUnlandedLandingEpic({
                          epicId,
                          chatId,
                          hostId: activeHostId,
                          userId,
                        });
                        draftRuntimeRegistry.complete(attempt);
                      }
                      return;
                    }
                    finish();
                    // The create landed; only its answer was lost. This is the
                    // success arm above minus the two things a lost response cannot
                    // supply: the refusal check (a refusal is a RESOLVED body, so it
                    // cannot arrive here) and `initialTurnStarted`. Leaving the
                    // handoff `pending` is right rather than lossy - the driver
                    // re-sends the seeded message, and the host dedupes it on
                    // `messageId`, which is exactly the fallback path a `false`
                    // answer would have taken.
                    const settled = draftRuntimeRegistry.settlement(attempt);
                    if (
                      clearPassed() ||
                      !sameSendingAccount() ||
                      settled.kind === "retired"
                    ) {
                      if (clearPassed()) recordConfirmedDelivery();
                      discardRetiredLandingEpic({ epicId, chatId });
                      draftRuntimeRegistry.complete(attempt);
                      return;
                    }
                    releasePick();
                    // Re-anchored HERE rather than left at its submit-time stamp: the
                    // poll can run for a minute, and the marker's window is what
                    // keeps the opening session on the create host.
                    markEpicCreatedThisSession(epicId, activeHostId);
                    // And so is the binding seed, which `createLandingEpic`'s own
                    // `.catch` tore down before this poll ever started - correctly,
                    // for every rejection that means what it says. This one does not:
                    // the epic exists, the host may still be provisioning its
                    // worktree, and without the entry the tile's hold driver finds
                    // nothing to release and the listing this create seeded stays
                    // empty until an unrelated refetch. Restored BEFORE the tab is
                    // placed, so the tile mounts onto the seeded rows rather than
                    // onto the hole.
                    seedRecovery.run?.();
                    try {
                      placeLandedEpic(settled);
                    } finally {
                      draftRuntimeRegistry.complete(attempt);
                    }
                  },
                  () => {
                    if (finished) return;
                    if (writePressEnded(input.press)) {
                      finish();
                      discardRetiredLandingEpic({ epicId, chatId });
                      draftRuntimeRegistry.complete(attempt);
                      return;
                    }
                    if (!leftToDeadline) {
                      finish();
                      toastCreateOutcomeUnknown(error);
                      settleUnlandedLandingEpic({
                        epicId,
                        chatId,
                        hostId: activeHostId,
                        userId,
                      });
                      draftRuntimeRegistry.complete(attempt);
                    }
                  },
                );
              });
          } finally {
            if (!createDispatched) launchIds.close();
          }
        };
        let owner: LandingOwnerTeam | null | Promise<LandingOwnerTeam | null>;
        try {
          owner = ownerForCreate(activeHostId, args.owner);
        } catch {
          ownerContinuationOwnsLaunch = true;
          stopBeforeDispatch();
          return;
        }
        ownerContinuationOwnsLaunch = true;
        if (owner instanceof Promise) {
          continueWithOwner({
            owner,
            runtime,
            attempt,
            abort: () => {
              finish();
              launchIds.close();
            },
            dispatch: dispatchWithOwner,
            stop: stopBeforeDispatch,
          });
        } else {
          dispatchWithOwner(owner);
        }
      } finally {
        if (!ownerContinuationOwnsLaunch) launchIds.close();
      }
    },
    [
      createLandingEpic,
      navigate,
      ownerForCreate,
      submitClient,
      taskEnvironmentForCreate,
    ],
  );

  // On the desktop main's copy of the draft is brought up to date first.
  const flushThenFinalize = useCallback(
    (input: PreparedLandingSubmissionInput): void => {
      // The Send's hand-over to its create. An upload, a byte read or main's
      // copy of the draft may have been awaited since the press, and a Send
      // made as one account is never sent as the next: it ends here unsent,
      // its text still in the draft.
      const { attempt, workspaceContext } = input;
      const launch: NewChatLaunch = {
        target: NEW_TASK_PRESTART_TARGET,
        settings: buildChatRunSettings(input.args.toolbar),
        workspaceMode: workspaceContext.workspaceMode,
        worktreeIntent: workspaceContext.worktreeIntent,
        workspaceFolders: workspaceContext.workspaceFolders,
      };
      const finish = (ready: boolean): void => {
        if (
          ready &&
          !writePressEnded(input.press) &&
          stagedSubmissionCurrent(input.args)
        )
          finalizePreparedSubmission(input, launch);
        else draftRuntimeRegistry.complete(attempt);
      };
      const finalize = (): void => {
        const check = draftRuntimeRegistry
          .getOrHydrate(attempt.draftId)
          ?.pendingTask.reconcile(attempt, launch);
        if (check) void check.then(finish, () => finish(false));
        else finish(true);
      };
      if (!desktopLandingSends()) {
        finalize();
        return;
      }
      void flushLandingDraftProjection().then(finalize, () => {
        if (
          !attemptAborted(input.attempt) &&
          !writePressEnded(input.press) &&
          stagedSubmissionCurrent(input.args)
        )
          reportMessageNotSaved();
        draftRuntimeRegistry.complete(input.attempt);
      });
    },
    [finalizePreparedSubmission],
  );

  const finalizeSubmission = useCallback(
    (input: FinalizeLandingSubmissionInput): void => {
      const { attempt, hostId, press, resolvedContent } = input;
      const source = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === attempt.draftId)?.sandboxSetupFixFile;
      if (source === undefined && messageFiles(resolvedContent).length === 0) {
        flushThenFinalize({ ...input, files: NO_FILES });
        return;
      }
      const stillCurrent = () =>
        !writePressEnded(input.press) &&
        stagedSubmissionCurrent(input.args) &&
        !attemptAborted(attempt) &&
        draftRuntimeRegistry
          .getOrHydrate(attempt.draftId)
          ?.canStartCreate(attempt) === true;
      const target =
        submitClient === null ? null : { hostId, client: submitClient };
      const prepareSource = (): Promise<void> => {
        if (source === undefined) return Promise.resolve();
        return target === null
          ? Promise.reject(new Error("Could not load setup."))
          : prepareFixFile(source, resolvedContent, target, stillCurrent);
      };
      const supplyThenFinalize = async (): Promise<void> => {
        const outcome = stillCurrent()
          ? await supplyMessageFiles({
              content: resolvedContent,
              target:
                target === null
                  ? null
                  : { ...target, epicId: null, chatId: null },
              press,
              signal: attempt.abortController.signal,
              readKept: null,
            })
          : null;
        if (outcome === null || outcome.kind === "ended" || !stillCurrent()) {
          draftRuntimeRegistry.complete(attempt);
          return;
        }
        if (outcome.kind === "supplied") {
          flushThenFinalize({ ...input, files: outcome.files });
          return;
        }
        draftRuntimeRegistry
          .getOrHydrate(attempt.draftId)
          ?.pendingTask.filesStopped(attempt, messageFilesRefusalText(outcome));
        showMessageFilesRefusal(outcome, "message");
        draftRuntimeRegistry.complete(attempt);
      };
      setSupplyingAttemptId(attempt.id);
      // Every exit settles the attempt: one left open keeps the draft
      // submitting and refuses its next Send. `complete` is scoped to this
      // attempt, so a newer one is untouched.
      void prepareSource()
        .then(supplyThenFinalize)
        .catch(() => {
          if (!stillCurrent()) {
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          reportableErrorToast(
            "Could not load setup.",
            {},
            {
              title: "Could not load setup.",
              message: null,
              code: null,
              source: "Sandbox setup",
            },
          );
          draftRuntimeRegistry.complete(attempt);
        })
        .finally(() =>
          setSupplyingAttemptId((current) =>
            current === attempt.id ? null : current,
          ),
        );
    },
    [flushThenFinalize, prepareFixFile, submitClient, supplyMessageFiles],
  );

  /**
   * The authoritative cap check, on the hashes the create will actually carry.
   *
   * The pre-upload check below sees only the plan's ELIGIBLE set, which is not
   * what the host counts: `collectAttachmentHashes` counts every node still
   * holding a hash, whatever this client thought of its eligibility. On this
   * surface the two nearly always agree - an unresolvable hash is refused
   * outright a few lines down rather than shipped - so this is a backstop
   * rather than the live arm it is in the modal. It is here anyway because the
   * rule belongs to the wire, not to one surface's inlining policy, and a
   * backstop that costs one array walk is cheaper than the two surfaces
   * drifting apart.
   *
   * Returns whether it refused, having already narrated and settled the
   * attempt.
   */
  const refusedOverWireHashCap = useCallback(
    (content: JsonContent, attempt: DraftSubmissionAttempt): boolean => {
      if (!exceedsCreateAttachmentHashCap(hashOnlyImageHashes(content))) {
        return false;
      }
      reportCreateAttachmentHashCapExceeded();
      draftRuntimeRegistry.complete(attempt);
      return true;
    },
    [],
  );
  /**
   * The by-hash submit: confirm the bytes are on the placement host, inline
   * only what could not be confirmed, and send the rest as hashes.
   *
   * ALWAYS ASYNC, unlike the two inline paths beside it, because "is it on the
   * host" is not a question this window can answer synchronously. That costs
   * the landing composer its one-stack-frame submit for a message with images,
   * which is why the re-entry guard and the pending flag both cover it.
   *
   * REFUSES rather than dropping an image, which is the landing composer's own
   * rule and not a general one: a hash here names bytes that were pasted into
   * THIS window and exist nowhere else (no epic exists yet to hold them), so a
   * hash it can neither confirm nor inline is an image that would silently
   * vanish from the message. The chat and edit composers inline best-effort for
   * the opposite reason - their hashes routinely address the host's epic store.
   */
  const dispatchByHashSubmission = useCallback(
    (input: {
      readonly args: StartedLandingArgs;
      readonly attempt: DraftSubmissionAttempt;
      readonly client: HostClient<HostRpcRegistry>;
      readonly editorContent: JsonContent;
      readonly press: WritePress;
      readonly hostId: string;
      readonly plan: AttachmentsByHashPlan;
      readonly text: string;
      readonly workspaceContext: LandingWorkspaceContext;
    }) => {
      const { attempt, editorContent, press, hostId, plan } = input;
      // BEFORE the upload, on the eligible set: an eligible set already over
      // the cap can never come back under it, so this keeps an oversized
      // request off the wire without paying for the uploads first. The
      // authoritative count is the post-inlining one below, on the hashes the
      // request actually carries.
      if (exceedsCreateAttachmentHashCap(plan.eligible)) {
        reportCreateAttachmentHashCapExceeded();
        draftRuntimeRegistry.complete(attempt);
        return;
      }
      if (submissionInFlightRef.current !== null) {
        // Same reason as the async inline path's guard: the attempt is
        // per-draft while this flag is per-composer, so a re-entrant submit
        // that resolved to a DIFFERENT draft has a live attempt that nothing
        // else would settle.
        draftRuntimeRegistry.complete(attempt);
        return;
      }
      submissionInFlightRef.current = attempt.id;
      setPreparing({ retryActionId: null });
      const pressClient = blobClientOnPress(press, input.client);
      const checkStagedUpload = (): void => {
        if (stagedSubmissionCurrent(input.args)) return;
        attempt.abortController.abort();
        draftRuntimeRegistry.complete(attempt);
        throw new Error("Staged submission ended before upload.");
      };
      const stagedClient: DraftBlobClient = {
        request: (method, params) => {
          checkStagedUpload();
          return pressClient.request(method, params);
        },
        requestWithOptions: (method, params, options) => {
          checkStagedUpload();
          return pressClient.requestWithOptions(method, params, options);
        },
      };
      const pendingTask = draftRuntimeRegistry.getOrHydrate(
        attempt.draftId,
      )?.pendingTask;
      const ownerId = currentDraftBlobOwnerId();
      void confirmAttachmentsByHash({
        hostId,
        client:
          input.args.stagedCurrent === undefined ? pressClient : stagedClient,
        plan,
        ownerUserId: ownerId,
        writeSignal: draftMirrorAttemptSignal(attempt.abortController.signal),
        onProgress: null,
      })
        .then(async (confirmed) => {
          if (attemptAborted(attempt)) return;
          if (writePressEnded(press) || !stagedSubmissionCurrent(input.args)) {
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          if (confirmed.inline.length === 0) {
            if (refusedOverWireHashCap(editorContent, attempt)) return;
            finalizeSubmission({
              resolvedContent: editorContent,
              hashOnlyContent: editorContent,
              attachmentsByHash: true,
              text: input.text,
              args: input.args,
              workspaceContext: input.workspaceContext,
              attempt,
              hostId,
              press,
            });
            return;
          }
          const bytesByHash = await resolveBase64ByHash(confirmed.inline, {
            ...draftImageByteTargetForHost(hostId),
            waitSignal: attempt.abortController.signal,
          });
          if (attemptAborted(attempt)) return;
          if (writePressEnded(press) || !stagedSubmissionCurrent(input.args)) {
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          const missing = confirmed.inline.filter(
            (hash) => !bytesByHash.has(hash),
          );
          if (missing.length > 0) {
            pendingTask?.missingImages(attempt, missing);
            reportableErrorToast(
              "Couldn't attach an image.",
              { description: "Re-add the image and try sending again." },
              {
                title: "Could not attach image",
                message: null,
                code: null,
                source: "Composer",
              },
            );
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          // Only the unconfirmed hashes are in the map, so every confirmed
          // node keeps its hash and every other one comes back as base64 -
          // the mixed document `attachmentsByHash` is defined for. Counted
          // AFTER that rewrite, because that is the document the host counts.
          const resolvedContent = inlineHashOnlyImageBytes(
            editorContent,
            bytesByHash,
          );
          if (refusedOverWireHashCap(resolvedContent, attempt)) return;
          finalizeSubmission({
            resolvedContent,
            hashOnlyContent: editorContent,
            // `false` when the upload confirmed nothing at all: the document
            // then carries no hash for the host to resolve, and claiming
            // otherwise would ask it to run a resolution pass over nothing.
            attachmentsByHash: confirmed.byHash.size > 0,
            text: input.text,
            args: input.args,
            workspaceContext: input.workspaceContext,
            attempt,
            hostId,
            press,
          });
        })
        .catch(() => {
          if (attemptAborted(attempt)) return;
          if (writePressEnded(press) || !stagedSubmissionCurrent(input.args)) {
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          reportableErrorToast(
            "Couldn't attach an image.",
            { description: "Image storage is unavailable. Please try again." },
            {
              title: "Could not attach image",
              message: "Image storage was unavailable.",
              code: null,
              source: "Composer",
            },
          );
          draftRuntimeRegistry.complete(attempt);
        })
        .finally(() => {
          if (submissionInFlightRef.current === attempt.id) {
            submissionInFlightRef.current = null;
            setPreparing(null);
          }
        });
    },
    [finalizeSubmission, refusedOverWireHashCap],
  );

  /**
   * Whether a submission attempt started; one that did tells `args.settled`
   * itself (see `DraftSubmissionAttempt.onSettled`).
   */
  const dispatchSubmission = useCallback(
    (
      args: LandingComposerSubmitArgs,
      workspaceContext: LandingWorkspaceContext,
      hostId: string,
    ): boolean => {
      const { editor } = args;
      if (editor === null || !stagedSubmissionCurrent(args)) return false;
      const press = takeWritePress();

      const normalized = normalizeComposerContentWithSelection(
        editor.getJSON(),
        null,
      );
      const editorContent = normalized.content;
      const text = extractPlainTextFromComposerJSONContent(editorContent);
      const hasAttachments =
        containsImageAtoms(editorContent) ||
        containsFileAttachments(editorContent);
      if (text.trim().length === 0 && !hasAttachments) return false;
      const draftId = ensureSubmissionDraft(
        args.draftId,
        editorContent,
        hostId,
        args.toolbar.accountChosen,
      );
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null) return false;
      // The runtime's stored content already reflects the latest edit (every
      // keystroke flows through `onDocumentChange` synchronously, well before
      // a later submit click) or was just seeded verbatim by
      // `ensureSubmissionDraft` - so only a genuine legacy-shape rewrite here
      // is a real document mutation worth recording. `normalized.changed` is
      // a cheap structural flag, not a document comparison, so this never
      // walks/serializes the (possibly multi-megabyte inline-image) content.
      if (normalized.changed) {
        runtime.setSnapshot(editorContent, runtime.store.getState().selection);
      }
      let releaseAttemptUpload = (): void => {};
      const storage = landingStorageAtPress();
      const originalEpoch = draftOwnershipEpochAtPress(draftId);
      const attempt = runtime.startSubmission(
        captureSubmissionPlacement(draftId),
        (dispatched) => {
          if (!dispatched) releaseAttemptUpload();
          args.settled?.(dispatched);
        },
      );
      if (attempt === null) return false;
      releaseAttemptUpload = () => {
        if (submissionInFlightRef.current === attempt.id) {
          submissionInFlightRef.current = null;
          setPreparing(null);
        }
      };
      if (!runtime.ownsAttempt(attempt)) return true;
      runtime.pendingTask.attach(attempt, hostId);
      const exactArgs = {
        ...args,
        draftId,
        originalEpoch,
        ...storage,
        // Neither a sync nor a subscription picker change while images upload
        // may redirect the first message.
        introAtSend: introDraftMarker(draftId),
        accountContext: useAccountContextStore.getState().accountContext,
      };

      // The live editor content is hash-only (landing pastes hashes, never
      // base64). Re-inline each image hash back to base64 so the host ingests it
      // exactly like a fresh paste. Fast path: every hash is in the session cache
      // (the common "you just typed it" case) → resolve synchronously and keep
      // the optimistic local-state + navigation block synchronous. Slow path: a
      // restored (session-cold) draft → await IndexedDB BEFORE that block; a hash
      // with no bytes (manual wipe) blocks the send with a toast.
      const hashes = hashOnlyImageHashes(editorContent);
      if (hashes.length === 0) {
        finalizeSubmission({
          resolvedContent: editorContent,
          hashOnlyContent: editorContent,
          attachmentsByHash: false,
          text,
          args: exactArgs,
          workspaceContext,
          attempt,
          hostId,
          press,
        });
        return true;
      }
      // …unless the host takes the hashes THEMSELVES, which is the whole point
      // of `epic.create@1.2`: the bytes crossed the relay once at paste, and a
      // create that re-inlines them sends the same megabytes a second time
      // inside a unary request that then has to be parsed on the host loop.
      //
      // Four conditions, and each failure lands on the inline path below - the
      // one that has always worked:
      //  - a client to upload on;
      //  - no node carrying BOTH base64 and a hash (see `hasInlineHashedNode`);
      //  - at least one node the preparer marked by-hash eligible, so there is
      //    something to gain;
      //  - the negotiated minor, read at dispatch and failing closed.
      const plan = planAttachmentsByHash(editorContent);
      if (submitClient !== null && byHashCreateWorthwhile(plan, hostId)) {
        dispatchByHashSubmission({
          args: exactArgs,
          attempt,
          client: submitClient,
          editorContent,
          press,
          hostId,
          plan,
          text,
          workspaceContext,
        });
        return true;
      }
      const sessionBytes = sessionBase64ByHash(hashes, runtime);
      if (sessionBytes !== null) {
        finalizeSubmission({
          resolvedContent: inlineHashOnlyImageBytes(
            editorContent,
            sessionBytes,
          ),
          hashOnlyContent: editorContent,
          attachmentsByHash: false,
          text,
          args: exactArgs,
          workspaceContext,
          attempt,
          hostId,
          press,
        });
        return true;
      }
      // Async (session-cold / restored draft) path only — the sync paths above
      // finalize in-stack and clear the editor before any re-entry is possible, so
      // they need no guard. `.catch` surfaces an IndexedDB read failure (private
      // browsing, quota exceeded, corrupt DB) instead of failing silently; `.finally`
      // clears the flag on success, missing-bytes, and a rejected read alike, so the
      // guard can never get stuck.
      if (submissionInFlightRef.current !== null) {
        // `startSubmission` already flipped this attempt's draft to
        // `isSubmitting`, but this guard is per-composer while the attempt is
        // per-draft: a re-entrant submit that resolved to a DIFFERENT draft
        // gets a live attempt and then bails here, so without completing it
        // that draft stays `isSubmitting` with nothing left to settle it.
        draftRuntimeRegistry.complete(attempt);
        return true;
      }
      submissionInFlightRef.current = attempt.id;
      void resolveBase64ByHash(hashes, {
        ...draftImageByteTargetForHost(hostId),
        waitSignal: attempt.abortController.signal,
      })
        .then((bytesByHash) => {
          if (attemptAborted(attempt)) return;
          if (writePressEnded(press) || !stagedSubmissionCurrent(exactArgs)) {
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          const missing = hashes.filter((hash) => !bytesByHash.has(hash));
          if (missing.length > 0) {
            runtime.pendingTask.missingImages(attempt, missing);
            reportableErrorToast(
              "Couldn't attach an image.",
              {
                description: "Re-add the image and try sending again.",
              },
              {
                title: "Could not attach image",
                message: null,
                code: null,
                source: "Composer",
              },
            );
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          finalizeSubmission({
            resolvedContent: inlineHashOnlyImageBytes(
              editorContent,
              bytesByHash,
            ),
            hashOnlyContent: editorContent,
            attachmentsByHash: false,
            text,
            args: exactArgs,
            workspaceContext,
            attempt,
            hostId,
            press,
          });
        })
        .catch(() => {
          if (attemptAborted(attempt)) return;
          if (writePressEnded(press) || !stagedSubmissionCurrent(exactArgs)) {
            draftRuntimeRegistry.complete(attempt);
            return;
          }
          reportableErrorToast(
            "Couldn't attach an image.",
            {
              description: "Image storage is unavailable. Please try again.",
            },
            {
              title: "Could not attach image",
              message: "Image storage was unavailable.",
              code: null,
              source: "Composer",
            },
          );
          draftRuntimeRegistry.complete(attempt);
        })
        .finally(() => {
          if (submissionInFlightRef.current === attempt.id)
            submissionInFlightRef.current = null;
        });
      return true;
    },
    [
      dispatchByHashSubmission,
      finalizeSubmission,
      submitClient,
      takeWritePress,
    ],
  );

  // The submit-time re-validation, and the FIRST thing both
  // actions do. It runs before any store write, navigation, or optimistic
  // seed: a refusal must leave the composer exactly as the user left it, with
  // the message rendered inline next to the send button.
  //
  // `placement.hostId` is then the only host id that reaches the request, the
  // workspace-context read, the tab binding and the handoff registration - and
  // `placement.client` is the only client the requests go out on, so "created
  // on a host the chip never showed" is unreachable rather than unlikely.
  // The second submit-time gate, on the host the first one named: a session
  // without a cloud verdict may only create on a host that serves creates
  // locally, which `epic.create@1.1` now states directly (it used to be read
  // off the `epic.listTasks` line, because `epic.create` had only `@1.0` and
  // could not answer for itself). See `refuseCreateWithoutCloudVerdict`.
  const resolveAdmittedPlacement = useCallback((): LandingPlacement => {
    const placement = resolveLandingPlacement(target);
    if (placement.kind === "refused") return placement;
    return (
      refuseCreateWithoutCloudVerdict({
        status: useAuthStore.getState().status,
        negotiatedCreate: getNegotiatedHostMethodVersion(
          placement.hostId,
          "epic.create",
        ),
        hostLabel: target.hostLabel,
      }) ?? placement
    );
  }, [target]);

  const admitIntroDraft = useCallback(
    (
      draftId: string | null,
      sandbox: IntroAdmissionSandbox | null,
    ):
      | LandingPlacementRefusal
      | null
      | Promise<LandingPlacementRefusal | null> => {
      if (!isIntroDraft(draftId)) return null;
      const placement = resolveAdmittedPlacement();
      const decide = (hostOwner: IntroHostOwner | null) => {
        const message = introDraftAdmission({ draftId, hostOwner, sandbox });
        return message === null ? null : { message };
      };
      if (placement.kind === "refused") return decide(null);
      const owner = readHostOwner(placement.hostId);
      return owner instanceof Promise ? owner.then(decide) : decide(owner);
    },
    [readHostOwner, resolveAdmittedPlacement],
  );

  const submit = useCallback(
    (args: LandingComposerSubmitArgs): LandingPlacementRefusal | null => {
      const placement = resolveAdmittedPlacement();
      if (placement.kind === "refused") {
        return { message: placement.message };
      }
      const hostRefusal = refuseTaskStart(args, placement.hostId);
      if (hostRefusal !== null) return hostRefusal;
      const workspaceContext = readLandingWorkspaceContext(
        args.draftId,
        queryClient,
        placement.hostId,
      );
      if (
        workspaceContext.worktreeIntentSuspended ||
        !dispatchSubmission(args, workspaceContext, placement.hostId)
      ) {
        args.settled?.(false);
      }
      return null;
    },
    [dispatchSubmission, queryClient, resolveAdmittedPlacement],
  );

  const startTaskOnStagedSandbox = useCallback(
    (args: LandingStagedSandboxTaskArgs): LandingStagedSandboxResult => {
      const placement = resolveAdmittedPlacement();
      if (placement.kind === "refused") {
        return { message: placement.message };
      }
      const attachTeamId = sandboxTeamToJoin(args.sandboxTeamId, args.owner);
      const taskHostRefusal = (): LandingPlacementRefusal | null => {
        const hostRefusal = refuseTaskStart(args, placement.hostId);
        if (hostRefusal !== null) return hostRefusal;
        const attachmentHostId = attachClient?.getActiveHostId() ?? null;
        if (
          attachTeamId !== null &&
          (attachmentHostId === null ||
            (args.owner !== null && attachmentHostId === placement.hostId))
        ) {
          return { message: ATTACH_ENVIRONMENT_NEEDS_OWN_HOST_COPY };
        }
        return null;
      };
      const refusal = taskHostRefusal();
      if (refusal !== null) return refusal;
      const hostId = placement.hostId;
      const epicId = uuidv4();
      const desktopAtPress = args.stagedDesktop === true;
      const desktopNow = (): boolean =>
        desktopLandingSends() &&
        desktopUndeliveredSends() &&
        accountPreferencesServedByMainProcess();
      const anyDesktop = (): boolean =>
        desktopLandingSends() ||
        desktopUndeliveredSends() ||
        accountPreferencesServedByMainProcess();
      /** The desktop surface no longer answers the way it did at the press. */
      const surfaceMoved = (): boolean =>
        desktopAtPress ? !desktopNow() : anyDesktop();
      if (surfaceMoved()) return null;
      const browser = desktopAtPress ? null : args.hand(epicId, hostId);
      if (!desktopAtPress && browser === null) return null;
      const dispatchUserId = useAuthStore.getState().profile?.userId ?? null;
      const operation = takeOperation === null ? null : takeOperation();
      const lifetime = captureAccountWriteLifetime();
      const sameAccount = (): boolean =>
        pressedSignInCurrent(operation, dispatchUserId);
      const originCurrent = (): boolean =>
        desktopNow() &&
        dispatchUserId !== null &&
        lifetime.accountId === dispatchUserId &&
        sameAccount() &&
        accountWriteLifetimeCurrent(lifetime) &&
        placement.client.getActiveHostId() === hostId &&
        args.stagedIssueCurrent?.() === true;
      const tabId = uuidv4();
      // Stored untitled; the displayed label is derived at render.
      const epicTitle = "";
      const environment = listedUnderJoinedTeam(
        taskEnvironmentForCreate(dispatchUserId, args.owner, hostId),
        attachTeamId,
      );
      const desktopPressUnready = (): boolean =>
        args.draftId === null ||
        args.onTransferStopped === undefined ||
        args.stagedRecoveryCurrent === undefined ||
        args.stagedConsumeCurrent === undefined ||
        !stagedIssueCurrentAtDispatch(lifetime, true, originCurrent) ||
        args.stagedCurrent?.() !== true;
      if (desktopAtPress && desktopPressUnready()) return null;
      const handed = desktopAtPress ? args.hand(epicId, hostId) : browser;
      if (handed === null) return null;
      const desktop = handed.desktop;
      let ownsTaskSync = (): boolean => false;
      const publish = (): void => {
        markEpicCreatedThisSession(epicId, hostId);
        if (
          desktop !== undefined &&
          (!originCurrent() || !desktop.postConsumeCurrent())
        )
          return;
        rememberTaskEnvironment(dispatchUserId, epicId, hostId, environment);
        if (desktop !== undefined) {
          const sync = useHostLocalTasksStore
            .getState()
            .syncingTasks.get(epicId);
          ownsTaskSync = () => {
            const live = useHostLocalTasksStore.getState();
            return (
              live.syncingTasks.get(epicId) === sync &&
              !Object.hasOwn(live.cloudTaskIds, epicId)
            );
          };
        }
      };
      const authorized = (): boolean =>
        stagedIssueCurrentAtDispatch(lifetime, true, originCurrent);
      const reportHeld = (reason: string): void => {
        const shown = authorized();
        logLandingSendStop("report-held", { reason, authorized: shown });
        if (!shown) return;
        toast.error(
          reason === "launch-not-ready" || reason === "place-task-no-create"
            ? "Your message wasn't sent. It's waiting in this app. Check Drafts before sending again."
            : "Couldn't finish sending this message.",
        );
      };
      /** The first placement check that refused, for the log line. */
      const placementStop = (): string => {
        if (!desktopAtPress) return "not-desktop-at-press";
        if (desktop === undefined) return "no-handoff";
        if (desktop.draftId !== args.draftId) return "other-draft";
        if (dispatchUserId === null) return "no-account";
        return "issue-not-current";
      };
      let finishLaunch: (() => void) | null = null;
      let discardUnissued:
        | ((returnedDraftId: string | null) => boolean)
        | null = null;
      /** Opens the task's tab, or on desktop hands the source to main; false when it cannot. */
      const placeTask = (): boolean => {
        if (!desktopAtPress && desktop === undefined) {
          if (anyDesktop()) return false;
          publish();
          finishLaunch = openEpicBeforeCreate(navigate, {
            epicId,
            tabId,
            epicTitle,
            draftId: args.draftId,
          });
          return true;
        }
        try {
          if (
            !desktopAtPress ||
            desktop === undefined ||
            desktop.draftId !== args.draftId ||
            dispatchUserId === null ||
            !stagedIssueCurrentAtDispatch(lifetime, true, originCurrent)
          ) {
            logLandingSendStop("place-task-refused", {
              check: placementStop(),
            });
            return false;
          }
          discardUnissued = placeStagedDesktopTask({
            desktop,
            navigate,
            epicId,
            tabId,
            epicTitle,
            accountId: dispatchUserId,
            current: () =>
              originCurrent() && args.stagedConsumeCurrent?.() === true,
            originCurrent,
            publish,
          });
          if (discardUnissued === null)
            logLandingSendStop("place-task-refused", { check: "not-placed" });
          return discardUnissued !== null;
        } finally {
          if (discardUnissued === null) {
            if (
              desktop?.consumptionState() === "pre" &&
              desktop.unwindBeforeConsume()
            )
              args.onTransferStopped?.();
            else {
              // No create follows: a consumed source is the driver's to give back.
              desktop?.finishConfirmation();
              reportHeld("place-task-no-create");
            }
          }
        }
      };
      if (!placeTask()) return null;
      showNewTaskOpening(handed.sendId, tabId);
      const sourceStillGone = (): boolean =>
        desktop !== undefined &&
        desktop.consumptionState() === "consumed" &&
        !draftRuntimeRegistry.hasRuntime(desktop.draftId) &&
        !useLandingDraftStore
          .getState()
          .drafts.some((row) => row.id === desktop.draftId);
      // issueCurrent rechecks the granted reservation, main Clear and the
      // exact pending and source records. Keep both outer checks local.
      const currentDesktopIssue = (): boolean =>
        desktop !== undefined &&
        originCurrent() &&
        sourceStillGone() &&
        desktop.issueCurrent() &&
        originCurrent() &&
        sourceStillGone();
      /** The launch's own checks, for a stop's log line; the handoff logs its own. */
      const launchChecks = (step: string): LandingSendStopFields => ({
        step,
        desktopNow: desktopNow(),
        sameAccount: sameAccount(),
        lifetimeCurrent: accountWriteLifetimeCurrent(lifetime),
        clientOnHost: placement.client.getActiveHostId() === hostId,
        stagedIssueCurrent: args.stagedIssueCurrent?.() === true,
        authorized: authorized(),
        sourceStillGone: sourceStillGone(),
        consumption: desktop === undefined ? null : desktop.consumptionState(),
        sourceRowPresent:
          desktop !== undefined &&
          useLandingDraftStore
            .getState()
            .drafts.some((row) => row.id === desktop.draftId),
        sourceRuntime:
          desktop !== undefined &&
          draftRuntimeRegistry.hasRuntime(desktop.draftId),
      });
      /** A stop that leaves the send to its driver: the person is told it is held. */
      const skipSettle = (step: string): void => {
        logLandingSendStop("settle-skipped", launchChecks(step));
        // A send that has ended, or that was cancelled, is not held.
        const { sends } = usePendingSandboxSendStore.getState();
        if (
          desktop !== undefined &&
          Object.hasOwn(sends, handed.sendId) &&
          sends[handed.sendId].returnRequested === undefined
        )
          reportHeld("settle-skipped");
      };
      const toastSavedInDrafts = (draftId: string): void => {
        toast(returnedSandboxMessageLine(true), {
          action: {
            label: "Open draft",
            onClick: () => openLandingDraft(navigate, draftId),
          },
        });
      };
      // Browser refusals return the message to the composer or Drafts. An
      // attachment refused because the task is still reaching the cloud then
      // deletes it, unless an agent was started in it meanwhile: the next Send
      // creates its own. Any other refusal keeps it: the task may have reached
      // the cloud, where an agent on another host can't be ruled out. So does
      // a message that didn't come back: its send still names the task.
      const giveBack = (): LandingGiveBack | null => {
        if (!sameAccount() || !handed.isCurrent()) return null;
        const returned = handed.giveBack();
        if (returned === null) return null;
        // The returned draft already holds the marker the send carried.
        const { draftId } = returned;
        if (returned.kind === "opened") {
          openLandingDraft(navigate, draftId);
          return returned;
        }
        // The composer holds the person's next message: saved, not opened.
        toastSavedInDrafts(draftId);
        return returned;
      };
      const forgetCreate = (): void => {
        unmarkEpicCreatedThisSession(epicId);
        if (dispatchUserId !== null) {
          useHostLocalTasksStore.getState().endTaskSync(dispatchUserId, epicId);
        }
      };
      const refused = (): void => {
        if (!sameAccount()) return;
        forgetCreate();
        giveBack();
      };
      const attachRefused = (error: unknown): void => {
        // The account moved on, or the person took the message back: nothing
        // here is theirs to hear about.
        if (!sameAccount() || !handed.isCurrent()) return;
        const returned = giveBack();
        const line = landingAttachRefusalLine(error, returned);
        if (line !== null) toastSendRefusal(error, line);
        if (returned === null || !isAttachPromotionPending(error)) return;
        void discardCreatedIfEmpty({ epicId, hostId }).then((discarded) => {
          if (discarded) forgetCreate();
        });
      };
      // Only discard the original, untouched task. A moved or edited
      // tab keeps its session and placement metadata.
      const discardUnusedTask = (draftId: string | null): boolean => {
        if (
          !ownsTaskSync() ||
          !discardUnissued?.(draftId) ||
          !originCurrent() ||
          !ownsTaskSync()
        )
          return false;
        forgetCreate();
        return true;
      };
      /** The unused tab goes, and the draft the person sees next takes its place. */
      const presentReturn = (draftId: string): void =>
        onceReturnedDraftHeld(draftId, tabId, (shown) => {
          if (!authorized()) return;
          const slot = epicStripIndex(tabId);
          let reopened = false;
          try {
            if (discardUnusedTask(draftId) && shown) {
              openLandingDraft(navigate, draftId);
              reopened = true;
              tabCommandCoordinator.placeSourceRefAtStripIndex({
                ref: { kind: "draft", id: draftId },
                targetIndex: slot,
              });
            }
          } finally {
            if (authorized()) toast(returnedSandboxMessageLine(!reopened));
          }
        });
      const showKeptDraft = (draftId: string, retired: boolean): void => {
        const chatId = pendingSandboxSendChatId(handed.sendId);
        afterOpeningComposed(chatId, () => {
          if (!authorized()) return;
          // Only the untouched opening belongs to this refusal. A moved
          // tile or text typed for the next message stays with its tab.
          const opening = readOpeningSend(chatId);
          if (
            opening?.typed === null &&
            opening.ended === null &&
            ownsTaskSync()
          ) {
            const tile = openingTilePlace(opening);
            if (tile?.tabId === tabId) retireOpeningTile(tile);
          }
          if (
            !retired &&
            useLandingDraftStore
              .getState()
              .drafts.some((row) => row.id === draftId)
          ) {
            presentReturn(draftId);
            return;
          }
          discardUnusedTask(null);
          if (authorized())
            toast.error(
              retired
                ? "This draft is no longer available."
                : "Your message wasn't sent. Reopen this window and check Drafts.",
            );
        });
      };
      /** The team sandbox to attach after create, unless the created task already has that team. */
      const attachTeamAfterCreate = (
        createdOwner: EpicCreateOwner | null,
      ): string | null =>
        args.sandboxTeamId !== null &&
        args.sandboxTeamId !==
          (createdOwner?.kind === "team" ? createdOwner.teamId : null)
          ? args.sandboxTeamId
          : null;
      // The sandbox's team refused the task, so the message must not wait for
      // that sandbox: main takes it back to Drafts before the landing ends.
      // The draft opens again unless the person has left the task's tab.
      const desktopAttachRefused = async (
        handoff: DesktopLandingHandoff,
        error: HostRpcError,
      ): Promise<void> => {
        if (!currentDesktopIssue()) return;
        const draftId = await handoff.recoverUnissued();
        if (!authorized()) return;
        // `null`: main could not take it back yet, and its driver will.
        if (draftId !== null)
          onceReturnedDraftHeld(draftId, tabId, (shown) => {
            if (shown) openLandingDraft(navigate, draftId);
            else if (sameAccount()) toastSavedInDrafts(draftId);
          });
        // While the message isn't back, no line may offer another Send of it.
        // The FORBIDDEN lines do; the one for an old host doesn't.
        toastSendRefusal(
          error,
          draftId === null && error.code === "FORBIDDEN"
            ? "Couldn't send your message."
            : stagedAttachRefusalLine(error),
        );
      };
      const landDesktopCreate = (): void => {
        if (!currentDesktopIssue()) return;
        args.onCreated?.(epicId);
      };
      const landBrowserCreate = (): void => {
        if (finishLaunch === null || !sameAccount() || !handed.isCurrent())
          return;
        handed.confirm();
        finishLaunch();
        args.onCreated?.(epicId);
      };
      // A create the host never took or refused left no task to hold the
      // message: it goes back to the composer or Drafts.
      const returnUnissued = async (): Promise<void> => {
        if (
          desktop === undefined ||
          args.stagedRecoveryCurrent?.() !== true ||
          !currentDesktopIssue()
        ) {
          skipSettle("return-unissued");
          return;
        }
        let draftId: string | null = null;
        try {
          draftId = await desktop.recoverUnissued();
        } finally {
          if (args.stagedRecoveryCurrent()) {
            if (draftId !== null) presentReturn(draftId);
            else reportHeld("recover-unissued-held");
          }
        }
      };
      const settleCreated = async (
        createdOwner: EpicCreateOwner | null,
      ): Promise<void> => {
        if (desktop !== undefined && !currentDesktopIssue()) {
          skipSettle("created");
          return;
        }
        markEpicCreatedThisSession(epicId, hostId);
        if (
          desktop === undefined ? !handed.isCurrent() : !currentDesktopIssue()
        ) {
          skipSettle("created-marked");
          return;
        }
        // The task stays on its placement, with its chosen owner. Its team
        // sandbox may serve it only after this personal-host attachment.
        const settledAttachTeamId = attachTeamAfterCreate(createdOwner);
        if (settledAttachTeamId !== null) {
          try {
            await attachEnvironmentAsync({
              epicId,
              teamId: settledAttachTeamId,
              operation,
            });
          } catch (error) {
            logLandingSendStop("attach-refused", {
              code: error instanceof HostRpcError ? error.code : null,
            });
            // Without a refusal, the unconfirmed desktop send's driver attaches
            // again, then confirms it or gives the message back with the reason.
            if (desktop === undefined) attachRefused(error);
            else if (stagedAttachRefused(error))
              await desktopAttachRefused(desktop, error);
            return;
          }
        }
        if (desktop !== undefined) {
          if (!currentDesktopIssue()) {
            skipSettle("confirm");
            return;
          }
          if (!(await desktop.confirmAccepted())) {
            reportHeld("confirm-refused");
            return;
          }
          markSandboxCreate(handed.sendId, "confirmed");
          // The confirmation itself can publish a new owner.
          landDesktopCreate();
        } else landBrowserCreate();
      };
      // A create that may have reached the host is decided by looking the
      // task up: found, it is placed; not found, the message goes back.
      const settleUnknownCreate = async (): Promise<void> => {
        if (dispatchUserId === null) return;
        const target = {
          accountId: dispatchUserId,
          hostId,
          epicId,
          lookupBudget: "landing" as const,
        };
        const deps = {
          clientFor: (lookupHostId: string) =>
            lookupHostId === hostId ? placement.client : null,
        };
        const readyBy = Date.now() + HELD_LANDING_SEND_DEADLINE_MS;
        // Only a proven absence returns the message: a lookup that cannot
        // tell keeps the pending record, which its driver looks up again.
        const attempt = async (): Promise<void> => {
          if (!currentDesktopIssue()) return;
          const outcome = await decideAtDeadline(target, deps, readyBy).catch(
            () => "deadline-given-up" as const,
          );
          logLandingSendStop("create-lookup", { outcome });
          if (!sameAccount()) return;
          if (outcome === "landed")
            await settleCreated(
              args.owner === null
                ? { kind: "person" }
                : { kind: "team", teamId: args.owner.teamId },
            );
          else if (outcome === "deadline-absent") await returnUnissued();
          else if (outcome === "awaiting-readiness") {
            await waitForDeadlineReadiness(
              target,
              deps,
              readyBy,
              new AbortController().signal,
            );
            await attempt();
          }
        };
        await attempt();
      };
      const launch = async (): Promise<void> => {
        if (desktop !== undefined) {
          let ready = false;
          let step = "before-flush";
          let kept: "kept" | "retired" | null = null;
          try {
            if (
              !originCurrent() ||
              !sourceStillGone() ||
              !desktop.postConsumeCurrent()
            )
              return;
            step = "flush";
            await flushLandingDraftProjection();
            markSandboxCreate(handed.sendId, "draftFlushed");
            step = "remove-source";
            // Grant-time hydration may replace equivalent stage objects while
            // we wait. removeSource validates them under the original reservation.
            if (!authorized() || !sourceStillGone()) return;
            const removal = await desktop.removeSource();
            if (removal !== "removed") {
              kept = removal === "held" ? null : removal;
              return;
            }
            markSandboxCreate(handed.sendId, "sourceRemoved");
            step = "issue";
            ready = currentDesktopIssue();
            if (!ready) return;
          } finally {
            // Only a proven saved source can replace the task tab. A lost
            // reply leaves the pending operation to the existing driver.
            if (!ready) {
              logLandingSendStop("launch-gate", launchChecks(step));
              if (kept) showKeptDraft(desktop.draftId, kept === "retired");
              else reportHeld("launch-not-ready");
            }
          }
        }
        desktop?.markCreateIssued();
        await createLandingEpic({
          epicId,
          hostId,
          title: epicTitle,
          issueCurrent: desktop === undefined ? undefined : currentDesktopIssue,
          initialUserPrompt: args.text,
          // The sandbox starts empty: the agent's first turn fetches the code.
          workspaceFolders: [],
          workspaceFolderInfoByPath: {},
          now: Date.now(),
          deadline: null,
          deadlineOwnsOutcome: false,
          repairSignal: null,
          // Discarded: this create seeded no folders, so there is nothing to
          // recover.
          captureSeedRecovery: () => undefined,
          chat: null,
          owner: args.owner,
        }).then(
          async (response) => {
            if (!sameAccount()) return;
            if (epicCreateResponseUncommitted(response)) {
              logLandingSendStop("create-refused", {
                desktop: desktop !== undefined,
              });
              if (desktop === undefined) refused();
              else await returnUnissued();
              return;
            }
            markSandboxCreate(handed.sendId, "taskCreated");
            await settleCreated(response.createdOwner);
          },
          async (error: unknown) => {
            if (desktop === undefined) {
              refused();
              return;
            }
            // This arm receives only create failures, never a later attachment,
            // confirmation or delivery failure.
            const outcome =
              error instanceof HostRpcError
                ? hostWriteFailureOutcome(error, hostId)
                : "unknown";
            logLandingSendStop("create-rejected", {
              code: error instanceof HostRpcError ? error.code : null,
              outcome,
            });
            if (outcome === "unknown") await settleUnknownCreate();
            else await returnUnissued();
          },
        );
      };
      // The source proof outlives placement but belongs to this create only.
      if (desktop !== undefined)
        return launch().finally(desktop.finishConfirmation);
      void launch().catch(() => undefined);
      return null;
    },
    [
      attachClient,
      attachEnvironmentAsync,
      createLandingEpic,
      discardCreatedIfEmpty,
      taskEnvironmentForCreate,
      navigate,
      resolveAdmittedPlacement,
      takeOperation,
    ],
  );

  const placementAdmitsTask = useCallback(
    (): boolean => resolveAdmittedPlacement().kind !== "refused",
    [resolveAdmittedPlacement],
  );

  const retryOpening = useCallback(
    async (row: InitialChatHandoff): Promise<void> => {
      const { opening, hostId, userId, clientActionId } = row;
      if (
        !opening ||
        opening.committed ||
        !hostId ||
        !userId ||
        !clientActionId ||
        submissionInFlightRef.current !== null
      )
        return;
      const press = takeWritePress();
      const lifetime = captureDraftOwnerLifetime();
      const held = (): InitialChatHandoff | null =>
        openingCanSettle(lifetime, userId) &&
        !writePressEnded(press) &&
        sendsAsQueueOwner(submitClient, userId) &&
        useAuthStore.getState().profile?.userId === userId
          ? currentRetryOpening(row, opening)
          : null;
      const current = (): boolean =>
        submitClient?.getActiveHostId() === hostId &&
        supportsOpeningIntent(hostId) &&
        held() !== null;
      if (!current()) {
        toast.error("Reconnect to the computer where you started the task.");
        return;
      }
      submissionInFlightRef.current = clientActionId;
      setPreparing({ retryActionId: clientActionId });
      const supply = async (
        content: JsonContent,
      ): Promise<SendableContent | null> => {
        const outcome = await supplyMessageFiles({
          content,
          target:
            submitClient === null
              ? null
              : {
                  hostId,
                  client: submitClient,
                  epicId: row.epicId,
                  chatId: row.chatId,
                },
          press,
          signal: null,
          readKept: null,
        });
        // Another window may have sent it since.
        if (!current()) return null;
        const files = suppliedOrTold(outcome, "message");
        return files === null ? null : sendableOrTold(content, files);
      };
      await openingReplay(row, opening, hostId, supply)
        .then(async (request) => {
          if (request === null || !current()) return;
          const response = await createEpicMutateAsync({
            ...request,
            openingIntent: true,
            openingRetry: true,
            issueCurrent: createIssueCheck(submitClient, hostId, current),
          });
          const live = held();
          if (live)
            await settleOpeningAnswer(
              live,
              response,
              () => held() !== null,
              navigate,
            );
        })
        .catch(() => {
          if (current())
            toast.error("Couldn’t confirm task creation. Retry to check.");
        })
        .finally(() => {
          if (submissionInFlightRef.current === clientActionId) {
            submissionInFlightRef.current = null;
            setPreparing(null);
          }
        });
    },
    [
      createEpicMutateAsync,
      navigate,
      submitClient,
      supplyMessageFiles,
      takeWritePress,
    ],
  );

  // The press, ahead of admission and of any upload: the task this Send
  // opens is fixed and its first message saved, so the draft's tab shows that
  // task from this frame. The Send that follows takes the same ids.
  const beginTask = useCallback(
    (input: LandingTaskBeginArgs): boolean => {
      const { runtime, hostId } = input;
      const openingRefusal = unresolvedOpeningRefusal(runtime.draftId);
      if (openingRefusal !== null) {
        toast.error(openingRefusal.message);
        return false;
      }
      const content = normalizeComposerContentWithSelection(
        input.content,
        null,
      ).content;
      const settings = buildChatRunSettings(input.toolbar);
      if (settings.model.length === 0) return false;
      const workspace = readLandingWorkspaceContext(
        runtime.draftId,
        queryClient,
        hostId,
      );
      if (workspace.worktreeIntentSuspended) return false;
      const launch: NewChatLaunch = {
        target: NEW_TASK_PRESTART_TARGET,
        settings,
        workspaceMode: workspace.workspaceMode,
        worktreeIntent: workspace.worktreeIntent,
        workspaceFolders: workspace.workspaceFolders,
      };
      const userId = useAuthStore.getState().profile?.userId ?? null;
      const account = useAccountContextStore.getState().accountContext;
      const handoffContent = buildSubmittedChatJSONContent(
        content,
        input.slashCatalog,
      );
      const workspaceBindings = buildOptimisticWorkspaceBindingRows(
        workspace.workspaceFolders,
        workspace.workspaceFolderInfoByPath,
        hostId,
      );
      const createdAt = Date.now();
      const begun = runtime.pendingTask.begin({
        content,
        hostId,
        account,
        userId,
        launch,
        takeLaunchIds: () =>
          takeNewChatLaunchIds(runtime.draftId, hostId, launch),
        saveHandoff: (ids) =>
          saveInitialChatHandoff({
            hostId,
            userId,
            epicId: ids.epicId,
            chatId: ids.chatId,
            content: handoffContent,
            accountContext: account,
            settings,
            worktreeIntent: workspace.worktreeIntent,
            workspaceBindings,
            placement: null,
            opensNewTask: true,
            messageId: ids.messageId,
            clientActionId: ids.clientActionId,
            createdAt,
            unsent: true,
          }),
        stores: pendingTaskStores,
      });
      if (!begun && runtime.pendingTask.view.getState()?.failed !== false)
        reportMessageNotSaved();
      return begun;
    },
    [queryClient],
  );

  return useMemo(
    () => ({
      resolveOwnerForCreate,
      admitIntroDraft,
      beginTask,
      retryOpening,
      submit,
      startTaskOnStagedSandbox,
      placementAdmitsTask,
      // The upload phase counts. It runs BEFORE `epic.create` is dispatched, so
      // without it the composer would report itself idle for the whole of a
      // multi-megabyte `drafts.putBlob` pass and keep Send live through it.
      isPending:
        createEpic.isPending ||
        attachEnvironment.isPending ||
        preparing !== null ||
        supplyingAttemptId !== null,
      retryingActionId: preparing?.retryActionId ?? null,
      ownerReadPending:
        localOwnership.isPending && localOwnership.fetchStatus === "fetching",
    }),
    [
      admitIntroDraft,
      beginTask,
      retryOpening,
      preparing,
      supplyingAttemptId,
      attachEnvironment.isPending,
      createEpic.isPending,
      localOwnership.fetchStatus,
      localOwnership.isPending,
      resolveOwnerForCreate,
      placementAdmitsTask,
      startTaskOnStagedSandbox,
      submit,
    ],
  );
}

/**
 * What the notice on an unsent task says when the host's disk is full, or
 * `null` for any other refusal. The toast that says it too is soon gone.
 */
function fullDiskLine(error: HostRpcError, hostId: string): string | null {
  if (error.code !== "E_HOST_STORAGE_FULL") return null;
  if (isSandboxHostId(hostId)) return SANDBOX_DISK_FULL_LINE;
  const refusal = classifySendRefusal(error);
  return refusal.kind === "actionable" ? refusal.message : null;
}

/**
 * What a landing Send refused at its attachment says, given where its message
 * went (`returned`), or `null` to say nothing. Saved in Drafts, `giveBack`'s
 * own line says so. With nothing returned, no line may claim the message is
 * back, or offer another Send of it.
 */
function landingAttachRefusalLine(
  error: unknown,
  returned: LandingGiveBack | null,
): string | null {
  const planLine = stagedTeamPlanRefusalLine(error);
  if (planLine !== null) {
    return returned === null ? "Couldn't send your message." : planLine;
  }
  const refusal = classifySendRefusal(error);
  switch (refusal.kind) {
    case "silent":
      return null;
    case "actionable":
      return refusal.message;
    case "setting-up":
      return returned === null
        ? "Couldn't send your message."
        : "This task was still being set up. Send again in a moment.";
    case "failed":
      if (returned === null) return "Couldn't send your message.";
      return returned.kind === "opened"
        ? "Couldn't send your message. It's back in the composer."
        : null;
  }
}

function epicTabFocused(tabId: string): boolean {
  const focused = selectHostFocusedRef(useTabsStore.getState());
  return focused?.kind === "epic" && focused.id === tabId;
}

/** Where the tab of a task is in the strip; -1 for one that has none. */
function epicStripIndex(tabId: string): number {
  return readTabStripLayout().items.findIndex((item) =>
    flattenStripItemRefs(item).some(
      (ref) => ref.kind === "epic" && ref.id === tabId,
    ),
  );
}

/**
 * Calls `then` once this window holds the row of a draft main gave back, with
 * `shown` while the task that lost its message is still the tab the person
 * looks at. Wait for the row even when another tab has focus.
 */
function onceReturnedDraftHeld(
  draftId: string,
  epicTabId: string,
  then: (shown: boolean) => void,
): void {
  let stop: () => void = () => undefined;
  const settle = (): void => {
    const shown = epicTabFocused(epicTabId);
    const { drafts } = useLandingDraftStore.getState();
    if (!drafts.some((draft) => draft.id === draftId)) return;
    stop();
    then(shown);
  };
  stop = useLandingDraftStore.subscribe(settle);
  settle();
}

/** Publish only into the slot whose exact draft the handoff consumed. */
function placeStagedDesktopTask(input: {
  readonly desktop: DesktopLandingHandoff;
  readonly navigate: UseNavigateResult<string>;
  readonly epicId: string;
  readonly tabId: string;
  readonly epicTitle: string;
  readonly accountId: string;
  readonly current: () => boolean;
  readonly originCurrent: () => boolean;
  readonly publish: () => void;
}): ((returnedDraftId: string | null) => boolean) | null {
  const { desktop, accountId, epicId, tabId, epicTitle, navigate } = input;
  const { draftId } = desktop;
  const current = (): boolean =>
    desktop.consumptionState() === "pre" &&
    input.current() &&
    desktop.current();
  if (!current()) return null;
  const history = captureGuardedRecoveryDraftPrune(
    accountId,
    landingImagePartition(),
    draftId,
  );
  if (history === null || !current()) return null;
  const owned = (): boolean =>
    desktop.consumptionState() === "consumed" &&
    input.originCurrent() &&
    desktop.postConsumeCurrent() &&
    !draftRuntimeRegistry.hasRuntime(draftId) &&
    !useLandingDraftStore
      .getState()
      .drafts.some((draft) => draft.id === draftId);
  const placed = tabCommandCoordinator.replaceDraftWithEpicGuarded({
    command: { draftId, epicId, epicTabId: tabId, epicName: epicTitle },
    // A staged sandbox's task opens at once; no Send reserved its tab.
    reservedTab: null,
    current,
    postConsumeCurrent: owned,
    consume: () => {
      const result = desktop.consume();
      if (result !== "consumed") return result;
      return owned() && pruneGuardedRecoveryDraft(history) && owned()
        ? "consumed"
        : "uncertain";
    },
    consumptionState: () => desktop.consumptionState(),
    publishTaskMetadata: input.publish,
  });
  if (placed.kind !== "replaced" || !owned()) return null;
  if (placed.activate)
    navigateToTabIntent(
      navigate,
      existingEpicTabIntent({ epicId, tabId, focus: undefined }),
      undefined,
    );
  if (!owned()) return null;
  return (draftId) => placed.discardUnissued(input.originCurrent, draftId);
}

/**
 * Opens a task's tab before its create returns: in place of the draft that
 * started it when that draft has a tab, else as a new tab.
 */
function openEpicBeforeCreate(
  navigate: UseNavigateResult<string>,
  input: {
    readonly epicId: string;
    readonly tabId: string;
    readonly epicTitle: string;
    readonly draftId: string | null;
  },
): () => void {
  const lifetime = captureAccountWriteLifetime();
  const draft = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === input.draftId);
  const ownerHostId =
    draft?.adoption.state === "adopted" ? draft.adoption.hostId : null;
  const recordRetirement = (retryMs: number): void => {
    if (draft === undefined) return;
    applyAccountWrite(lifetime, () => {
      if (
        desktopLandingSends() &&
        !recordDesktopLandingDraftRetirement(draft.id, ownerHostId, false)
      ) {
        setTimeout(
          () => recordRetirement(Math.min(retryMs * 2, 30_000)),
          retryMs,
        );
        return;
      }
      retireDesktopDraftRunSelection(draft);
    });
  };
  const finishLaunch = (): void => recordRetirement(1_000);
  const { epicId, tabId, epicTitle } = input;
  const replaced =
    input.draftId === null
      ? null
      : tabCommandCoordinator.replaceDraftWithEpic({
          draftId: input.draftId,
          pendingLaunch: true,
          epicId,
          epicTabId: tabId,
          epicName: epicTitle,
        });
  if (replaced === null) {
    // A draft with no tab to replace is still the message being sent: the
    // replace is what removes a draft's row, so it is removed here.
    if (input.draftId !== null) {
      useLandingDraftStore
        .getState()
        .deleteDraft({ pendingLaunchId: input.draftId });
    }
    activateTabIntent(
      navigate,
      openExactEpicTabIntent({
        epicId,
        tabId,
        name: epicTitle,
        focus: undefined,
      }),
      undefined,
    );
    return finishLaunch;
  }
  navigateToTabIntent(
    navigate,
    existingEpicTabIntent({ epicId, tabId, focus: undefined }),
    undefined,
  );
  return finishLaunch;
}

function ensureSubmissionDraft(
  draftId: string | null,
  content: JsonContent,
  hostId: string,
  accountChosen: boolean,
): string {
  if (draftId !== null) return draftId;
  const desktop = accountPreferencesServedByMainProcess();
  const createdDraftId = useLandingDraftStore
    .getState()
    .createDraft(
      desktop
        ? null
        : useComposerRunSettingsStore.getState().getGlobalRunSettings(hostId),
    );
  if (!desktop)
    useLandingDraftStore
      .getState()
      .setDraftAccountFollowsDefault(createdDraftId, !accountChosen);
  useLandingDraftStore
    .getState()
    .restoreDraftWorkspaceForHost(createdDraftId, hostId);
  useLandingDraftStore
    .getState()
    .setDraftContent(createdDraftId, content, null);
  return createdDraftId;
}

function captureSubmissionPlacement(draftId: string): DraftSubmissionPlacement {
  const tabs = useTabsStore.getState();
  const focused = selectHostFocusedRef(tabs);
  return {
    refKey: `draft:${draftId}`,
    activeItemId: tabs.activeItemId,
    focusedRefKey: focused === null ? null : `${focused.kind}:${focused.id}`,
    // There is no independent numeric layout revision in the renderer store.
    // Capture the exact structural projection at intent; success re-preflights
    // rather than relying on this potentially stale evidence.
    layoutRevision: JSON.stringify({
      items: tabs.items,
      active: tabs.activeItemId,
    }),
  };
}

function placeCreatedDraftEpic(input: {
  readonly draftId: string;
  readonly epicId: string;
  readonly tabId: string;
  readonly epicTitle: string;
  readonly editor: ComposerPromptEditorHandle;
  readonly placement: DraftSubmissionPlacement;
  readonly activate: () => void;
}): void {
  const ownsIntentFocus = placementOwnedFocusedRoute(input.placement);
  const stillFocusedOwner = draftOwnsFocusedRoute(input.draftId);
  // Marked before the tab exists: a hidden tab gets a session only for it.
  markUntitledEpicTitlePending(input.epicId, input.epicTitle);
  const replaced = tabCommandCoordinator.replaceDraftWithEpic({
    draftId: input.draftId,
    epicId: input.epicId,
    epicTabId: input.tabId,
    epicName: input.epicTitle,
  });
  scheduleLandingImageReconcile();

  if (replaced === null) {
    // No tab of the draft was there to replace, so nothing removed its row:
    // what it holds is the text just sent, and it must not stay a draft.
    useLandingDraftStore.getState().deleteDraft(input.draftId);
    input.editor.clear();
    useEpicCanvasStore
      .getState()
      .openEpicTabInBackground(input.epicId, input.epicTitle);
    toast.info("Task created in the background.");
    return;
  }

  input.editor.clear();
  if (!ownsIntentFocus || !stillFocusedOwner) return;
  input.activate();
}

function placeCreatedEpicInBackground(epicId: string, epicTitle: string): void {
  markUntitledEpicTitlePending(epicId, epicTitle);
  scheduleLandingImageReconcile();
  useEpicCanvasStore.getState().openEpicTabInBackground(epicId, epicTitle);
  toast.info("Task created in the background.");
}

/**
 * The team a task started on a staged sandbox joins as it starts
 * (`attachTeamAfterCreate`): the sandbox's, when the task is not created
 * under it; `null` for a personal sandbox or the owner's own team.
 */
function sandboxTeamToJoin(
  sandboxTeamId: string | null,
  owner: LandingOwnerTeam | null,
): string | null {
  return sandboxTeamId !== null && sandboxTeamId !== owner?.teamId
    ? sandboxTeamId
    : null;
}

/**
 * Where a new task lists until its first sync: under the team it joins as it
 * starts, so it does not show under Personal in between.
 */
function listedUnderJoinedTeam(
  created: TaskSyncTarget | undefined,
  joinedTeamId: string | null,
): TaskSyncTarget | undefined {
  return created === undefined || joinedTeamId === null
    ? created
    : { teamId: joinedTeamId, environmentId: null };
}

/** A title is generated only for a task created untitled, so only it waits for one. */
function markUntitledEpicTitlePending(epicId: string, epicTitle: string): void {
  if (epicTitle.length > 0) return;
  useEpicCanvasStore.getState().markEpicTitlePending(epicId, epicTitle);
}

/** As {@link markUntitledEpicTitlePending}, for the task's first chat. */
function markUntitledChatTitlePending(chatId: string, chatTitle: string): void {
  if (chatTitle.length > 0) return;
  useEpicCanvasStore.getState().markChatTitlePending(chatId, chatTitle);
}

function placementOwnedFocusedRoute(
  placement: DraftSubmissionPlacement,
): boolean {
  // `captureSubmissionPlacement` builds `refKey` as `draft:<draftId>`, so a
  // placement already names its own draft. Taking a separate `draftId` here
  // and re-checking the two agree expressed the invariant twice and only
  // created a way for a caller to pass a mismatched pair.
  return (
    placement.activeItemId !== null &&
    placement.focusedRefKey === placement.refKey
  );
}

function landingSendHasDeadline(hasFirstMessage: boolean): boolean {
  return desktopLandingSends() && hasFirstMessage;
}

function draftOwnsFocusedRoute(draftId: string): boolean {
  const tabs = useTabsStore.getState();
  if (tabs.activeItemId === null) return false;
  const activeItem = tabs.items.find((item) => item.id === tabs.activeItemId);
  const focused = selectHostFocusedRef(tabs);
  return (
    activeItem !== undefined &&
    focused?.kind === "draft" &&
    focused.id === draftId
  );
}

/** A message this device could not save is not sent. */
function reportMessageNotSaved(): void {
  reportableErrorToast(
    "Couldn't create task.",
    { description: "Your message couldn't be saved. Try again." },
    {
      title: "Could not create task",
      message: "The initial message could not be saved.",
      code: null,
      source: "Task creation",
    },
  );
}

function discardRetiredLandingEpic(input: {
  readonly epicId: string;
  readonly chatId: string;
}): void {
  // These id-scoped leftovers were installed before the one-shot host request
  // and must not be observed by the next identity after a late reply. The
  // handoff remains owned by the account that sent it.
  unmarkEpicCreatedThisSession(input.epicId);
  useComposerRunSettingsStore.getState().clearEpicRunSettings([input.epicId]);
  useEpicCanvasStore.getState().clearEpicTitlePending(input.epicId);
  useEpicCanvasStore.getState().clearChatTitlePending(input.chatId);
}

/**
 * The epic never landed on the host - a REJECTED or a REFUSED create - for an
 * attempt that is still current.
 *
 * Everything {@link discardRetiredLandingEpic} drops, plus the one settlement
 * the retired arm must not perform: the initial-chat handoff registered before
 * the request moves to `failed`. That entry is persisted and, while `pending`,
 * `selectHasActiveInitialChatHandoffForEpic` counts it as a reason to keep the
 * epic's tab from reconciliation - so left alone it outlives the epic it names.
 * The retired arm skips this because the handoff still belongs to the departed
 * identity and an ambiguous create has not been proven to have failed. A
 * definite refusal takes this exit instead.
 */
function settleUnlandedLandingEpic(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly userId: string | null;
}): void {
  discardRetiredLandingEpic(input);
  useInitialChatHandoffStore
    .getState()
    .markFailed(
      { hostId: input.hostId, userId: input.userId, epicId: input.epicId },
      "Couldn't create the task.",
    );
}

/**
 * Refuses, with a toast, a create whose workspace context names another
 * machine than the one the create goes to, and says whether it did. The workspace context and
 * the target host arrive as two SEPARATE fields, and on the session-cold image
 * path an IndexedDB await separates their capture from the create. Nothing
 * structural forces a future caller to derive both from one placement, so this
 * fails closed if they name different machines: creating on B with A's paths
 * binds the epic to a machine the user never composed against. The draft,
 * staged intent and placement survive, so a resubmit lands cleanly. A context
 * with no host of its own captured nothing host-specific.
 */
function refuseWorkspaceOfAnotherHost(
  workspaceContext: LandingWorkspaceContext,
  activeHostId: string,
): boolean {
  if (
    workspaceContext.hostId === null ||
    workspaceContext.hostId === activeHostId
  ) {
    return false;
  }
  reportableErrorToast(
    "Couldn't create task.",
    {
      description:
        "The active device changed while this was being prepared. Try again.",
    },
    {
      title: "Could not create task",
      message: "Active device changed mid-submission.",
      code: null,
      source: "Task creation",
    },
  );
  return true;
}

function rememberLandingWorktreeIntent(
  workspaceContext: LandingWorkspaceContext,
  epicId: string,
  now: number,
): void {
  // Restores the exact branches next time the epic opens. The per-folder default
  // memory is persisted eagerly on each selection, so send only writes the
  // per-epic tier. Keyed by the context's dispatch-time host - the intent names
  // paths and branches that only exist on that machine.
  const { worktreeIntent } = workspaceContext;
  if (worktreeIntent === null) return;
  applyAccountWrite(workspaceContext.lifetime, () => {
    useWorktreeIntentMemoryStore
      .getState()
      .setEpicIntent(epicId, workspaceContext.hostId, worktreeIntent, now);
  });
}

function updateLandingOpeningPick(
  { lifetime, stagedPick }: LandingWorkspaceContext,
  actionId: string,
  kind: "bind" | "release",
): boolean {
  if (
    stagedPick === null ||
    (lifetime.accountId !== null && accountPreferencesServedByMainProcess())
  )
    return true;
  return updateOpeningPick(
    lifetime,
    stagedPick.key,
    stagedPick.intent,
    kind === "bind"
      ? { kind, revision: stagedPick.revision, actionId }
      : { kind, actionId },
  );
}

function clearConsumedLandingWorktreeIntent(
  workspaceContext: LandingWorkspaceContext,
): void {
  // Main-backed drafts release their captured pick after landing is settled.
  if (
    workspaceContext.lifetime.accountId !== null &&
    accountPreferencesServedByMainProcess()
  )
    return;
  const stagingKey: WorktreeStagingKey = {
    surface: "landing",
    hostId: workspaceContext.hostId,
    draftId: workspaceContext.draftId,
  };
  applyWorktreeStagingWrite(workspaceContext.lifetime, (staging) => {
    staging.clearForAllHosts(stagingKey);
  });
}

/**
 * The landing composer's own byte-resolution policy, on top of the shared
 * primitives.
 *
 * The RESOLUTION (`resolveDraftImageBytes`) and the REWRITE
 * (`inlineHashOnlyImageBytes`) are upstream's and are not restated here. What
 * is local is the refusal: a hash with no bytes names nothing on a landing
 * submit, because no epic exists yet for the host to resolve it against, so
 * this surface reports a miss and refuses rather than sending a reference
 * nothing can answer. Every other surface leaves such a node hash-only on
 * purpose - see `draft-image-inlining.ts`.
 */
export async function resolveBase64ByHash(
  hashes: ReadonlyArray<string>,
  target: DraftImageByteTarget,
): Promise<Map<string, string>> {
  const base64ByHash = new Map<string, string>();
  // Already off the synchronous fast path (see `sessionBase64ByHash`), so the
  // encode goes to the browser's own encoder rather than costing the main
  // thread ~70 ms per image - and at most a few at a time: each FileReader
  // holds its multi-megabyte source and produces a larger string until it
  // resolves, so a thirty-image fallback started on one tick would hold
  // hundreds of megabytes live where the upload path holds three images'
  // worth. The synchronous encode this replaced was serialized by the main
  // thread itself; the bound keeps that property without the jank.
  const encoded = await mapWithConcurrency(
    hashes,
    DRAFT_BLOB_UPLOAD_CONCURRENCY,
    async (hash): Promise<readonly [string, string] | null> => {
      if (draftImageByteWaitEnded(target)) return null;
      const bytes = await resolveDraftImageBytes(hash, target);
      if (bytes === null || draftImageByteWaitEnded(target)) return null;
      const encoded = await bytesToBase64Async(bytes);
      return draftImageByteWaitEnded(target) ? null : [hash, encoded];
    },
  );
  for (const entry of encoded) {
    if (entry !== null) base64ByHash.set(entry[0], entry[1]);
  }
  return base64ByHash;
}

/**
 * The synchronous fast path: every hash straight from this session's cache, or
 * `null` the moment one is cold.
 *
 * Kept even though `resolveDraftImageBytes`' first leg already consults the
 * session cache, because the value here is not avoiding a round trip - it is
 * staying in ONE STACK FRAME. A landing submit that yields between reading the
 * document and clearing it opens a window for a re-entrant submit; the async
 * path below carries an explicit in-flight guard for exactly that reason, and
 * this path exists so the common case never needs it.
 */
function sessionBase64ByHash(
  hashes: ReadonlyArray<string>,
  runtime: DraftRuntime,
): Map<string, string> | null {
  // Keep multi-megabyte encodes off the first conversation paint.
  if (runtime.pendingTask.view.getState() !== null) return null;
  const base64ByHash = new Map<string, string>();
  for (const hash of hashes) {
    const bytes = sessionImageBytes(hash);
    if (bytes === null) return null;
    base64ByHash.set(hash, bytesToBase64(bytes));
  }
  return base64ByHash;
}

function saveInitialChatHandoff(
  input: RegisterInitialChatHandoffInput,
): boolean {
  try {
    return registerInitialChatHandoff(input);
  } catch {
    return false;
  }
}

function continueWithOwner({
  owner,
  runtime,
  attempt,
  abort,
  dispatch,
  stop,
}: {
  readonly owner: Promise<LandingOwnerTeam | null>;
  readonly runtime: DraftRuntime;
  readonly attempt: DraftSubmissionAttempt;
  readonly abort: () => void;
  readonly dispatch: (owner: LandingOwnerTeam | null) => void;
  readonly stop: () => void;
}): void {
  const signal = attempt.abortController.signal;
  const closeOnAbort = (): void => {
    signal.removeEventListener("abort", closeOnAbort);
    abort();
  };
  signal.addEventListener("abort", closeOnAbort, { once: true });
  if (signal.aborted) closeOnAbort();
  void owner.then(
    (resolved) => {
      signal.removeEventListener("abort", closeOnAbort);
      if (runtime.ownsAttempt(attempt)) dispatch(resolved);
    },
    () => {
      signal.removeEventListener("abort", closeOnAbort);
      if (runtime.ownsAttempt(attempt)) stop();
    },
  );
}

/**
 * Whether this attempt has been abandoned since it was last asked.
 *
 * A FUNCTION rather than a bare `attempt.abortController.signal.aborted` read,
 * and that is the entire point of it. TypeScript narrows a property access and
 * KEEPS that narrowing across an `await`, because nothing in the type system
 * models the abort controller flipping the flag from outside this function. So
 * the first guard in a callback narrows the property to `false`, and the second
 * one - on the far side of the suspension, which is the only place an abort can
 * have happened, and therefore the guard that actually matters - types as
 * always-falsy and lints as an unnecessary condition.
 *
 * Deleting that guard is what the lint literally suggests and it would be a
 * bug: a submit abandoned during the byte read would go on to finalize. A
 * call's result is a fresh `boolean` every time, so no narrowing carries and
 * each guard means what it says. Used at every abort check on this surface, not
 * just the one that happened to trip the rule, so inserting an `await` above
 * any of them cannot quietly re-create the situation.
 */
function attemptAborted(attempt: DraftSubmissionAttempt): boolean {
  return attempt.abortController.signal.aborted;
}

/** Check main's accepted Clear at dispatch, then recheck the captured owner. */
function stagedIssueCurrentAtDispatch(
  lifetime: AccountWriteLifetime,
  desktopClearRequired: boolean,
  current: () => boolean,
): boolean {
  const cheapCurrent = (): boolean =>
    current() && accountWriteLifetimeCurrent(lifetime);
  if (!cheapCurrent()) return false;
  if (
    desktopClearRequired ||
    desktopLandingSends() ||
    accountPreferencesServedByMainProcess()
  ) {
    let accepted: number | null;
    try {
      accepted = currentDesktopClearRevision();
    } catch {
      return false;
    }
    if (
      accepted === null ||
      !Number.isSafeInteger(accepted) ||
      accepted < 0 ||
      accepted !== lifetime.clearRevision
    )
      return false;
  }
  return cheapCurrent();
}

function buildEpicLight(input: {
  readonly id: string;
  readonly title: string;
  readonly initialUserPrompt: string;
  readonly now: number;
}) {
  const profile = useAuthStore.getState().profile;
  return {
    id: input.id,
    title: input.title,
    initialUserPrompt: input.initialUserPrompt,
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "todo",
    createdAt: input.now,
    updatedAt: input.now,
    createdBy: profile?.email ?? profile?.userName ?? "unknown",
    version: CURRENT_EPIC_VERSION,
  };
}

function buildWorkspaceAssociations(
  workspaceFolders: ReadonlyArray<string>,
  workspaceFolderInfoByPath: Readonly<
    Record<string, { readonly repoIdentifier: TaskRepoIdentifier | null }>
  >,
): CreateEpicWorkspaceIdentifier[] {
  return workspaceFolders.flatMap((workspacePath) =>
    Object.hasOwn(workspaceFolderInfoByPath, workspacePath)
      ? [{ workspacePath }]
      : [],
  );
}

function buildRepoIdentifiers(
  workspaceFolders: ReadonlyArray<string>,
  workspaceFolderInfoByPath: Readonly<
    Record<string, { readonly repoIdentifier: TaskRepoIdentifier | null }>
  >,
): TaskRepoIdentifier[] {
  return Array.from(
    new Map(
      workspaceFolders.flatMap((folderPath) => {
        if (!Object.hasOwn(workspaceFolderInfoByPath, folderPath)) return [];
        const repoIdentifier =
          workspaceFolderInfoByPath[folderPath].repoIdentifier;
        return repoIdentifier === null
          ? []
          : [
              [
                `${repoIdentifier.owner}/${repoIdentifier.repo}`,
                repoIdentifier,
              ] as const,
            ];
      }),
    ).values(),
  );
}

/**
 * The refusals of the computer a new task would be started on, before any
 * frame and with the draft left as it is: one that runs an older Traycer,
 * since nothing could be typed into its chat from here, then a team owner's.
 */
/** The draft row's ownership epoch at the press; undefined when it has no row. */
function draftOwnershipEpochAtPress(
  draftId: string,
): string | null | undefined {
  const original = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  return original === undefined ? undefined : (original.ownershipEpoch ?? null);
}

/** Hashes are sent in place of bytes only when that saves something and the host takes them. */
function byHashCreateWorthwhile(
  plan: AttachmentsByHashPlan,
  hostId: string,
): boolean {
  return (
    !plan.hasInlineHashedNode &&
    plan.eligible.length > 0 &&
    createAttachmentsByHashSupported(hostId, "epic.create")
  );
}

// A staged send can bypass beginTask, and a reloaded runtime has no
// issued request to reconcile. Only Retry may replay the saved opening.
function unresolvedOpeningRefusal(
  draftId: string | null,
): LandingPlacementRefusal | null {
  if (draftId === null) return null;
  const userId = useAuthStore.getState().profile?.userId ?? null;
  const opening = selectDraftOpening(
    useInitialChatHandoffStore.getState(),
    draftId,
    userId,
  );
  return opening === null
    ? null
    : { message: "Retry the previous task before sending another message." };
}

function refuseTaskStart(
  { draftId, owner }: Pick<LandingComposerSubmitArgs, "draftId" | "owner">,
  hostId: string,
): LandingPlacementRefusal | null {
  const openingRefusal = unresolvedOpeningRefusal(draftId);
  if (openingRefusal !== null) return openingRefusal;
  const olderMessage = olderComputerCreateRefusal(null, hostId);
  if (olderMessage !== null) return { message: olderMessage };
  return refuseTeamOwner(owner, hostId);
}

/**
 * The refusals for a team owner, before any frame and with the draft left as it
 * is: a host below `epic.create@1.3`, or no cloud authorization. Personal is
 * never refused here.
 */
function refuseTeamOwner(
  owner: LandingOwnerTeam | null,
  hostId: string,
): LandingPlacementRefusal | null {
  if (owner === null) return null;
  const message = landingOwnerRefusal({
    owner,
    hostEpicCreateVersion: readNegotiatedMethodVersion(hostId, "epic.create"),
    cloudAuthorized: authorizesCloudCapability(useAuthStore.getState().status),
  });
  return message === null ? null : { message };
}

const UNKNOWN_HOST_OWNER: IntroHostOwner = { kind: "unknown" };

/** A remote computer's owner, from the registry's row for it. */
function directoryHostOwner(hostId: string): IntroHostOwner {
  const entry = readHostDirectoryEntry(hostId);
  if (entry === null) return UNKNOWN_HOST_OWNER;
  if (entry.owner !== undefined && entry.owner !== null) return entry.owner;
  const sandboxTeamId = isRemoteHostDirectoryEntry(entry)
    ? (entry.sandbox?.ownerTeamId ?? null)
    : null;
  if (sandboxTeamId === null) return UNKNOWN_HOST_OWNER;
  const team = useAuthStore
    .getState()
    .shareableTeams.find((candidate) => candidate.teamId === sandboxTeamId);
  return { kind: "team", id: sandboxTeamId, name: team?.slug ?? "a team" };
}
