import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import {
  appendPromptQualification,
  buildUnrecordedPromptHandoff,
} from "@/lib/drafts/unrecorded-prompt-handoff";
import { keepHeldBackMessage } from "@/lib/chats/held-back-message";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { stagedSandboxOwnerChanged } from "@/lib/sandboxes/sandbox-owner-change";
import { readMessageAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { dropUnsentMessages } from "@/stores/chats/unsent-message-store";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import { pendingLandingDisplayMatches } from "@/lib/composer/composer-display-plain-text";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import { ownValue } from "@/lib/own-value";
import { newChatDraftSlotId } from "@/lib/persist/draft-take-source";
import { appLogger } from "@/lib/logger";
import type { PendingLandingConfirmExistingRequest } from "@traycer-clients/shared/pending-landing-return-operations";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import {
  moveCloudDraftCopies,
  type CloudDraftCopy,
} from "@/lib/drafts/cloud-draft-copies";
import { isWebApp } from "@/lib/mobile-app";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { newChatBoundHostId } from "@/lib/drafts/draft-mirror-coordinator";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import {
  deadSendAccountClauses,
  worktreeSweepFor,
} from "@/stores/chats/chat-queue-reconciler";
import {
  partitionSweptIntent,
  queueEditOpenForChat,
  stagedWorktreeIntentDiffersFrom,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { recordCancelledSandboxSend } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import {
  composerDraftTakeSource,
  giveBackToComposer,
  restorePhoneComposerDraft,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  readWindowCanvasAnnotations,
  saveBoundCanvasAnnotations,
} from "@/stores/composer/composer-canvas-persistence";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { v4 as uuidv4 } from "uuid";
import {
  pendingSandboxSendChatId,
  pendingSandboxSendMessageId,
} from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
export { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
export { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  GuiHarnessId,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  newChatOpencodeLineFromProviders,
  providerPackPreparingForSandboxAgent,
  providerPackPreparingLabel,
} from "@/components/providers/provider-pack-readiness";
import {
  guiHarnessIdToProviderId,
  providerDisplayName,
} from "@/lib/provider-ordering";
import {
  handOverStagedSandbox,
  readStagedSandbox,
  stagedCreateKeySaved,
  stagedCreateNeedsFreshKey,
  stagedSandboxMoveInFlight,
  stagedSandboxRecordMatches,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  noteOpeningLeavesTask,
  readOpeningSend,
  redrawNewBotBoxes,
  returnsToOpeningTask,
} from "@/stores/sandboxes/opening-send-store";
import {
  markedPendingSendFacts,
  readPendingSandboxSend,
  pendingSendSurfaceKey,
  pendingSandboxSendFacts,
  pendingSandboxSendRecordMatches,
  pendingSandboxSendRecordText,
  pendingSandboxSendStorageRecord,
  pendingSandboxSendWithdrawalState,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendRequest,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  desktopLandingSends,
  finishDesktopSandboxDraftReturn,
  prepareDesktopSandboxDraftReturn,
  type PreparedSandboxDraftReturn,
  reserveDesktopSandboxDraft,
} from "@/lib/persist/landing-sends-port";
import { noteSentCanvas } from "@/lib/persist/sent-canvas";
import {
  desktopUndeliveredSends,
  desktopPendingLandingReturn,
  captureDesktopStagedLandingRemovalCapability,
  readUndeliveredSendAt,
  requestUndeliveredSendsReload,
  writeUndeliveredSends,
} from "@/lib/persist/undelivered-sends-port";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { pendingLandingIntroAdmitted } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import {
  parsePendingLandingSourceRef,
  type PendingLandingSourceRef,
} from "@/lib/sandboxes/pending-landing-source-ref";
import {
  captureRecordedReturnAuthority,
  finishRecordedPendingLandingReturn,
} from "@/lib/sandboxes/pending-landing-return-client";
import { pendingLandingIssueRecord } from "@/lib/sandboxes/pending-landing-issue-record";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
  readDraftOwnerLifetimeSnapshot,
  type DraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import {
  afterPhoneDraftSave,
  pendingPhoneDraftWrite,
} from "@/lib/persist/phone-draft-commits";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import {
  installPhoneDraftReturn,
  phoneDraftReturnStatus,
} from "@/lib/persist/phone-draft-journal";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { closeEmptyNewBotBox } from "@/stores/epics/new-conversation-modal-open-store";
import {
  isNewConversationDraftOccupied,
  type NewConversationModalDraftPatch,
  newChatDraftTakeSource,
  readNewConversationAnnotations,
  giveBackToNewChat,
  restorePhoneNewChat,
  recordNewChatAuthoredEdit,
  recordNewChatEditsSinceSend,
  setNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  flushLandingDraftProjection,
  landingDraftIsSaved,
  type LandingDraftWorkspaceSnapshot,
  landingDraftsUseDesktopProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { landingImagePartition } from "@/lib/composer/landing-image-store";
import { parseLandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import type { DraftTakeSource } from "@traycer-clients/shared/draft-take-operations";
import {
  currentDesktopClearRevision,
  desktopWriteAdmission,
} from "@/lib/persist/preference-storage";
import { saveRestoredDraft } from "@/lib/persist/restored-draft-save";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { landingDraftAdmission } from "@/lib/drafts/landing-draft-retirement";
import {
  placementPickedSince,
  type ReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import { stagedCreateOrigin } from "@/lib/sandboxes/returned-sandbox-target";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { isOpencodeFamilyHarness } from "@/lib/chat/opencode-line";
import type { ComposerToolbarState } from "@/stores/composer/composer-toolbar-store";
import {
  reservePendingSandboxSendOwnership,
  capturePendingSandboxSendReservation,
  ownsPendingSandboxSend,
  holdPendingSandboxSendOwnership,
  waitPendingSandboxSendReservation,
  markPendingSandboxSendHanded,
  forgetPendingSandboxSendHanded,
  pendingSandboxLandingInFlight,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
export { pendingSandboxSendHandedHere } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingSendFacts,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import {
  captureMarkedRecordProof,
  type MarkedReturnReason,
} from "@/lib/sandboxes/marked-pending-driver-proof";
import { pendingDispatchInFlight } from "@/lib/sandboxes/pending-sandbox-dispatch";

/** Whether the agent the person asked for can take the message on the sandbox. */
export type RequestedAgentReadiness =
  /** Its availability is still being probed, or its install is in flight. */
  | { readonly kind: "waiting" }
  | { readonly kind: "ready"; readonly opencodeLine: OpencodeLine | null }
  /** The selected Traycer provider is switched off on this host. */
  | { readonly kind: "traycer-off" }
  /** Offered, but the sandbox cannot run it. */
  | { readonly kind: "unusable" }
  /** Its install there failed; `detail` is the host's sentence for it. */
  | { readonly kind: "setup-failed"; readonly detail: string };

type HarnessRow = Pick<
  GuiHarnessOption,
  "id" | "enabled" | "available" | "availabilityPending"
>;

/** A settled catalog refusal stays actionable when no install is in flight. */
function catalogRefusesWithoutSetup(
  harness: HarnessRow,
  provider: ProviderCliState | undefined,
  opencodeFamily: boolean,
): boolean {
  if (harness.available || harness.availabilityPending) return false;
  if (provider === undefined) return true;
  return (
    !opencodeFamily &&
    !provider.availabilityPending &&
    (provider.managedInstallState === null ||
      provider.managedInstallState === undefined)
  );
}

/**
 * Whether a host's own providers list has Traycer Inference switched off.
 * `false` while the list is unread.
 */
export function traycerInferenceOff(
  providers: ReadonlyArray<ProviderCliState> | undefined,
): boolean {
  return (
    providers?.find((row) => row.providerId === "traycer")?.enabled === false
  );
}

/**
 * The requested agent's readiness on the sandbox, from the sandbox host's own
 * harness catalog and provider list (the message
 * is delivered when the setup the requested agent needs is ready, not merely
 * when the control plane says awake). A install in flight or an availability
 * still being probed is a wait; Traycer Inference switched off there, a failed
 * install and an agent that cannot run there are refusals, the switch first.
 * Never another agent: the model the person picked is the one the message
 * runs on. Bound chats pass their recorded line; a new chat gets the
 * destination's resolved line back with its ready result and carries that
 * same line in the create.
 */
export function requestedAgentReadiness(
  harnessId: GuiHarnessId,
  harnesses: ReadonlyArray<HarnessRow> | undefined,
  providers: ReadonlyArray<ProviderCliState> | undefined,
  boundOpencodeLine: OpencodeLine | null,
): RequestedAgentReadiness {
  if (harnesses === undefined || providers === undefined) {
    return { kind: "waiting" };
  }
  if (harnessId === "traycer" && traycerInferenceOff(providers))
    return { kind: "traycer-off" };
  const harness = harnesses.find((row) => row.id === harnessId);
  if (harness === undefined || !harness.enabled) return { kind: "unusable" };
  const family = isOpencodeFamilyHarness(harnessId);
  const opencodeLine = family
    ? (boundOpencodeLine ?? newChatOpencodeLineFromProviders(providers))
    : null;
  const providerId = family ? "opencode" : guiHarnessIdToProviderId(harnessId);
  const provider = providers.find((row) => row.providerId === providerId);
  if (catalogRefusesWithoutSetup(harness, provider, family))
    return { kind: "unusable" };
  const preparing = providerPackPreparingForSandboxAgent(
    harnessId,
    providers,
    opencodeLine,
  );
  if (preparing !== null) {
    if (preparing.kind === "downloading") return { kind: "waiting" };
    const labelProviderId = guiHarnessIdToProviderId(harnessId);
    return {
      kind: "setup-failed",
      detail: providerPackPreparingLabel(
        preparing,
        labelProviderId === null
          ? harnessId
          : providerDisplayName(labelProviderId),
      ),
    };
  }
  if (harness.availabilityPending) return { kind: "waiting" };
  if (harness.available) return { kind: "ready", opencodeLine };
  return { kind: "unusable" };
}

/**
 * A staged chat carries its selected account into routing. Its executable and
 * OpenCode line still have to be ready on the sandbox.
 */
export function stagedChatAgentReadiness(
  harnessId: GuiHarnessId,
  harnesses: ReadonlyArray<GuiHarnessOption> | undefined,
  providers: ReadonlyArray<ProviderCliState> | undefined,
  opencodeLine: OpencodeLine | null,
): RequestedAgentReadiness {
  if (harnesses === undefined) return { kind: "waiting" };
  const traycerEnabled =
    providers?.find((row) => row.providerId === "traycer")?.enabled ??
    harnesses.find((row) => row.id === "traycer")?.enabled;
  if (harnessId === "traycer" && traycerEnabled === false)
    return { kind: "traycer-off" };
  const harness = harnesses.find((row) => row.id === harnessId);
  const credentialOnly = harness?.unavailableReason === "missing-credential";
  const executable = credentialOnly
    ? [{ ...harness, available: true, availabilityPending: false }]
    : harnesses;
  // The catalog carries the sandbox's Traycer Inference switch. With that
  // switch on and the executable ready, ordinary harnesses can launch while
  // providers.list is still loading.
  const launchProviders =
    traycerEnabled === true &&
    !isOpencodeFamilyHarness(harnessId) &&
    (harness?.available || credentialOnly)
      ? (providers ?? [])
      : providers;
  return requestedAgentReadiness(
    harnessId,
    executable,
    launchProviders,
    opencodeLine,
  );
}

/** What a surface's send hands to its task. */
export interface PendingSandboxSendInput {
  /** The surface whose stage the send takes. */
  readonly fromSurfaceKey: string;
  /** An admitted landing send can transfer only the stage it checked. */
  readonly expectedStage?: StagedSandbox;
  /** `pressedCreateAccount`, where the press waited before this. */
  readonly pressedAccount?: AccountContext;
  readonly stageCurrent?: () => boolean;
  readonly unwindCurrent?: () => boolean;
  readonly recoveryCurrent?: () => boolean;
  /** Whether the sending composer itself says when main may still hold the message. */
  readonly reportsRecovery?: () => boolean;
  /** A synchronous, callback-free check of the captured source and write lifetime. */
  readonly landingSourceCurrent?: () => boolean;
  readonly capturePreConsumeUnwind?: (
    unwind: () => boolean,
    storedText: string,
    clearRevision: number,
  ) => void;
  readonly captureIssueOwnership?: (current: () => boolean) => void;
  readonly epicId: string;
  readonly request: PendingSandboxSendRequest;
  readonly content: JsonContent;
  /** As {@link PendingSandboxSend.restoreContent}. */
  readonly restoreContent?: JsonContent;
  /** The draft the message was written in. The send takes over its cloud copy. */
  readonly draft?: Pick<CloudDraftCopy, "draftId" | "taskId">;
  readonly landingSource?: PendingLandingSourceRef;
  readonly taskHostId?: PendingSandboxSend["taskHostId"];
  readonly sourceMirrorHostId?: PendingSandboxSend["sourceMirrorHostId"];
  readonly landingMode?: "desktop" | "browser";
  readonly draftDeliveries?: PendingSandboxSend["draftDeliveries"];
  readonly sandboxSetupFixFile?: PendingSandboxSend["sandboxSetupFixFile"];
  /** As {@link PendingSandboxSend.intro}. */
  readonly intro?: PendingSandboxSend["intro"];
  readonly sandboxSetupOrigin?: PendingSandboxSend["sandboxSetupOrigin"];
  readonly sandboxSetupStage?: PendingSandboxSend["sandboxSetupStage"];
  readonly text: string;
  /**
   * What the box showed, captured as it stands. Only the account is chosen
   * again on the sandbox, and only with `accountFollowsDefault`.
   */
  readonly settings: ChatRunSettings;
  /** As {@link PendingSandboxSend.accountFollowsDefault}. */
  readonly accountFollowsDefault?: PendingSandboxSend["accountFollowsDefault"];
  /** Whether the task already exists (`PendingSandboxSend.epicConfirmed`). */
  readonly epicConfirmed: boolean;
  readonly now: number;
}

/** Whether serializing a pending send would omit an inline image. */
export function pendingSendLosesInlineImage(content: JsonContent): boolean {
  return (
    (content.type === "imageAttachment" &&
      typeof content.attrs?.b64content === "string") ||
    (content.content?.some(pendingSendLosesInlineImage) ?? false)
  );
}

/** Refuse a handoff if its stored document would change the message's displayed text. */
export function pendingSendLosesDisplayText(
  content: JsonContent,
  text: string,
  marked: boolean,
): boolean {
  try {
    const encoded = JSON.stringify(stripBase64ImageNodes(content)) as
      | string
      | undefined;
    if (encoded === undefined) return true;
    const persisted: unknown = JSON.parse(encoded);
    return !pendingLandingDisplayMatches(persisted, text, marked);
  } catch {
    return true;
  }
}

type SandboxDraftSource = Pick<
  PendingSandboxSend,
  | "draftDeliveries"
  | "landingSource"
  | "taskHostId"
  | "sourceMirrorHostId"
  | "sandboxSetupFixFile"
  | "intro"
  | "sandboxSetupOrigin"
  | "sandboxSetupStage"
>;

function sandboxDraftSource(
  input: PendingSandboxSendInput,
  id: string,
  landingSource: PendingLandingSourceRef | undefined,
): SandboxDraftSource {
  const {
    draftDeliveries,
    sandboxSetupFixFile,
    intro,
    sandboxSetupOrigin,
    sandboxSetupStage,
    taskHostId,
    sourceMirrorHostId,
  } = input;
  return {
    ...(landingSource === undefined ? {} : { landingSource }),
    ...(landingSource === undefined || taskHostId === undefined
      ? {}
      : { taskHostId }),
    ...(landingSource === undefined || sourceMirrorHostId === undefined
      ? {}
      : { sourceMirrorHostId }),
    ...(draftDeliveries === undefined
      ? {}
      : {
          draftDeliveries: draftDeliveries.map((delivery) =>
            delivery.source === undefined
              ? delivery
              : { ...delivery, sandboxSendId: id },
          ),
        }),
    ...(sandboxSetupFixFile === undefined ? {} : { sandboxSetupFixFile }),
    ...(intro === undefined ? {} : { intro }),
    ...(sandboxSetupOrigin === undefined ? {} : { sandboxSetupOrigin }),
    ...(sandboxSetupStage === undefined ? {} : { sandboxSetupStage }),
  };
}

/** The checks a landing handoff passed, and how it rechecks its source. */
interface HandLanding {
  readonly guarded: boolean;
  readonly landingSource: PendingLandingSourceRef | undefined;
  readonly sourceCapability: (() => boolean) | null;
  readonly sourceAccount: string | null;
  readonly sourceStillCurrent: () => boolean;
}

/** The stage a handoff moves, as {@link handOverStagedSandbox} claims it. */
interface StageTransferClaim {
  readonly restore: () => boolean;
  readonly isCurrent: () => boolean;
  readonly canRestore: () => boolean;
  readonly uncertain: boolean;
}

/** One handoff in progress: what it checked, and what it has claimed so far. */
interface HandContext extends HandLanding {
  readonly input: PendingSandboxSendInput;
  readonly stage: StagedSandbox;
  readonly id: string;
  readonly surfaceKey: string;
  readonly ownership: {
    readonly isCurrent: () => boolean;
    readonly release: () => void;
  };
  readonly clientRequestId: string;
  readonly userId: string | null;
  readonly draftSource: SandboxDraftSource;
  readonly claim: {
    restoreStage: (() => boolean) | null;
    transfer: StageTransferClaim | null;
    record: PendingSandboxSend | null;
  };
}

/** A handoff whose record is published beside its moved stage. */
interface HandPublication {
  readonly transfer: StageTransferClaim;
  readonly record: PendingSandboxSend;
}

/** A desktop landing send that main cannot hold or the source cannot vouch for. */
function guardedLandingRefused(
  input: PendingSandboxSendInput,
  landingSource: PendingLandingSourceRef | undefined,
  sourceCapability: (() => boolean) | null,
): boolean {
  return (
    !desktopUndeliveredSends() ||
    landingSource === undefined ||
    input.unwindCurrent === undefined ||
    input.capturePreConsumeUnwind === undefined ||
    input.landingSourceCurrent?.() !== true ||
    sourceCapability === null ||
    !sourceCapability()
  );
}

/** A pre-consume unwind needs a landing mode, and only a desktop landing carries a source. */
function handLandingModeRefused(
  input: PendingSandboxSendInput,
  landingSource: PendingLandingSourceRef | undefined,
): boolean {
  if (
    input.capturePreConsumeUnwind !== undefined &&
    input.landingMode === undefined
  )
    return true;
  return (
    input.landingMode !== "desktop" &&
    (landingSource !== undefined ||
      (input.landingMode === "browser" && desktopUndeliveredSends()))
  );
}

function admitHandLanding(input: PendingSandboxSendInput): HandLanding | null {
  const guarded = input.landingMode === "desktop";
  const landingSource =
    input.landingSource === undefined
      ? undefined
      : parsePendingLandingSourceRef(input.landingSource);
  if (landingSource === null || handLandingModeRefused(input, landingSource))
    return null;
  const sourceCapability = guarded
    ? captureDesktopStagedLandingRemovalCapability()
    : null;
  if (guarded && guardedLandingRefused(input, landingSource, sourceCapability))
    return null;
  const sourceAccount = guarded
    ? (useAuthStore.getState().profile?.userId ?? null)
    : null;
  if (guarded && sourceAccount === null) return null;
  const sourceStillCurrent = (): boolean =>
    !guarded ||
    (sourceCapability?.() === true &&
      input.landingSourceCurrent?.() === true &&
      (useAuthStore.getState().profile?.userId ?? null) === sourceAccount);
  return {
    guarded,
    landingSource,
    sourceCapability,
    sourceAccount,
    sourceStillCurrent,
  };
}

function admitHandStage(input: PendingSandboxSendInput): StagedSandbox | null {
  // This landing transfer can consume its source only when the durable
  // pending record can carry the entire message it is replacing.
  if (
    desktopUndeliveredSends() &&
    input.capturePreConsumeUnwind !== undefined &&
    (pendingSendLosesInlineImage(input.content) ||
      pendingSendLosesDisplayText(
        input.content,
        input.text,
        input.intro !== undefined,
      ))
  )
    return null;
  const stage = readStagedSandbox(input.fromSurfaceKey);
  if (
    stage === null ||
    stage.phase === "handoff" ||
    (input.expectedStage !== undefined && stage !== input.expectedStage) ||
    input.stageCurrent?.() === false ||
    stagedSandboxMoveInFlight(input.fromSurfaceKey)
  )
    return null;
  return stage;
}

function openHand(
  input: PendingSandboxSendInput,
  landing: HandLanding,
  stage: StagedSandbox,
): HandContext {
  const id = uuidv4();
  const surfaceKey = pendingSendSurfaceKey(id);
  const ownership = reservePendingSandboxSendOwnership(id);
  input.captureIssueOwnership?.(ownership.isCurrent);
  markPendingSandboxSendHanded(id);
  const clientRequestId = stage.clientRequestId ?? id;
  const userId = useAuthStore.getState().profile?.userId ?? null;
  const draftSource = sandboxDraftSource(input, id, landing.landingSource);
  return {
    ...landing,
    input,
    stage,
    id,
    surfaceKey,
    ownership,
    clientRequestId,
    userId,
    draftSource,
    claim: { restoreStage: null, transfer: null, record: null },
  };
}

/** Put a desktop landing's stage back while its source still holds; `false` leaves custody as it is. */
function restoreGuardedStage(
  context: HandContext,
  transfer: StageTransferClaim,
): boolean {
  const { input, landingSource, ownership } = context;
  if (
    landingSource === undefined ||
    input.unwindCurrent?.() !== true ||
    !context.sourceStillCurrent() ||
    !ownership.isCurrent() ||
    currentDesktopClearRevision() !== landingSource.clearRevision ||
    !input.unwindCurrent() ||
    !context.sourceStillCurrent() ||
    !ownership.isCurrent() ||
    !transfer.canRestore() ||
    !transfer.restore()
  )
    return false;
  return (
    currentDesktopClearRevision() === landingSource.clearRevision &&
    input.unwindCurrent() &&
    context.sourceStillCurrent() &&
    ownership.isCurrent()
  );
}

function releaseGuardedHand(context: HandContext, notify: boolean): boolean {
  const { record, transfer } = context.claim;
  // A publication may have progressed or persisted even when its write
  // threw. It is withdrawn only while main holds exactly this record, under
  // the checks the caller's unwind uses; any other copy is main's to settle.
  if (record !== null) {
    const withdrawn =
      transfer !== null &&
      withdrawGuardedPublication(context, { transfer, record });
    if (!withdrawn) {
      forgetPendingSandboxSendHanded(context.id);
      context.ownership.release();
      // A composer whose stage did not come back cannot say so.
      if (
        notify &&
        // A composer that reports this itself shows that main may still hold
        // the message. The toast's retry would contradict it.
        context.input.reportsRecovery?.() !== true &&
        readStagedSandbox(context.input.fromSurfaceKey) !== context.stage
      )
        notifyHandFailure(context.input.request.kind);
    }
    return false;
  }
  try {
    return transfer === null || restoreGuardedStage(context, transfer);
  } catch {
    return false;
  }
}

function withdrawUnguardedHand(context: HandContext): void {
  // The caller keeps the draft, so the published record must go with the
  // stage's return: a record left behind would still be driven and sent.
  try {
    usePendingSandboxSendStore.setState((state) => {
      if (!Object.hasOwn(state.sends, context.id)) return state;
      const sends = { ...state.sends };
      delete sends[context.id];
      return { sends };
    });
    context.claim.restoreStage?.();
  } catch {
    // Memory reloads from main after a failed write.
  }
}

function notifyHandFailure(kind: PendingSandboxSendRequest["kind"]): void {
  switch (kind) {
    case "terminal":
      toast.error("Couldn't create the terminal.");
      break;
    case "fork":
      toast.error("Couldn't fork the agent.");
      break;
    default:
      toast.error("Your message couldn't be saved. Try again.");
  }
}

// On the desktop and the website a send that was not saved stays the
// surface's: its stage goes back, nothing is created, and the caller keeps the draft. A desktop
// landing's composer says the message was not sent once its stage is back.
function abandonHand(context: HandContext, notify: boolean): null {
  if (context.guarded) {
    if (!releaseGuardedHand(context, notify)) return null;
  } else {
    withdrawUnguardedHand(context);
  }
  forgetPendingSandboxSendHanded(context.id);
  context.ownership.release();
  if (notify && !context.guarded && context.input.reportsRecovery?.() !== true)
    notifyHandFailure(context.input.request.kind);
  return null;
}

function guardedTransferRefused(
  context: HandContext,
  transfer: StageTransferClaim,
): boolean {
  const { input, landingSource, ownership, sourceAccount } = context;
  return (
    landingSource === undefined ||
    context.userId !== sourceAccount ||
    input.landingSourceCurrent?.() !== true ||
    !ownership.isCurrent() ||
    !transfer.isCurrent() ||
    context.sourceCapability?.() !== true ||
    currentDesktopClearRevision() !== landingSource.clearRevision ||
    !input.landingSourceCurrent() ||
    (useAuthStore.getState().profile?.userId ?? null) !== sourceAccount ||
    !ownership.isCurrent() ||
    !transfer.isCurrent()
  );
}

function handedSendRecord(context: HandContext): PendingSandboxSend {
  const { input } = context;
  return {
    id: context.id,
    userId: context.userId,
    epicId: input.epicId,
    request: input.request,
    content: input.content,
    ...(input.restoreContent === undefined
      ? {}
      : { restoreContent: input.restoreContent }),
    ...context.draftSource,
    text: input.text,
    settings: input.settings,
    ...(input.accountFollowsDefault === true
      ? { accountFollowsDefault: true as const }
      : {}),
    createdAt: input.now,
    epicConfirmed: input.epicConfirmed,
    delivery: null,
    dispatch: null,
  };
}

function publishHandedSendUnchecked(
  context: HandContext,
): HandPublication | null {
  const { input, id, ownership } = context;
  const transfer = handOverStagedSandbox({
    fromSurfaceKey: input.fromSurfaceKey,
    toSurfaceKey: context.surfaceKey,
    userId: context.userId,
    stage: context.stage,
    current: () =>
      context.sourceStillCurrent() &&
      ownership.isCurrent() &&
      input.stageCurrent?.() !== false &&
      context.sourceStillCurrent() &&
      ownership.isCurrent() &&
      !Object.hasOwn(usePendingSandboxSendStore.getState().sends, id),
    patch: {
      clientRequestId: context.clientRequestId,
      ownerId: null,
      sendTaken: true,
      openTerminal: input.request.kind === "terminal",
    },
    pressedAccount: input.pressedAccount,
    restoreCurrent: context.guarded
      ? () =>
          input.unwindCurrent?.() === true &&
          context.sourceStillCurrent() &&
          ownership.isCurrent()
      : null,
  });
  if (transfer === null) {
    forgetPendingSandboxSendHanded(id);
    ownership.release();
    return null;
  }
  context.claim.restoreStage = transfer.restore;
  context.claim.transfer = transfer;
  if (transfer.uncertain) return null;
  if (context.guarded && guardedTransferRefused(context, transfer))
    return abandonHand(context, false);
  // Publish the stage first: a different window must never see a send with
  // its stage missing, nor mint a different sandbox create key for it.
  const send = handedSendRecord(context);
  usePendingSandboxSendStore.setState((state) => {
    if (
      !ownership.isCurrent() ||
      !transfer.isCurrent() ||
      Object.hasOwn(state.sends, id) ||
      (context.guarded &&
        (context.sourceCapability?.() !== true ||
          input.landingSourceCurrent?.() !== true ||
          (useAuthStore.getState().profile?.userId ?? null) !==
            context.sourceAccount))
    )
      return state;
    context.claim.record = send;
    return { sends: { ...state.sends, [id]: send } };
  });
  if (
    context.claim.record !== send ||
    usePendingSandboxSendStore.getState().sends[id] !== send ||
    !ownership.isCurrent() ||
    !transfer.isCurrent()
  )
    return abandonHand(context, false);
  return { transfer, record: send };
}

function publishHandedSend(context: HandContext): HandPublication | null {
  try {
    return publishHandedSendUnchecked(context);
  } catch (error) {
    if (!context.guarded && !desktopUndeliveredSends() && !isWebApp())
      throw error;
    return abandonHand(context, true);
  }
}

/** The durable copy a pre-consume unwind withdraws, as read at publication. */
interface CapturedPublication {
  readonly context: HandContext;
  readonly published: HandPublication;
  readonly key: string;
  readonly expected: string;
  readonly captured: {
    readonly value: string | null;
    readonly revision: number;
  };
}

function tombstoneCapturedPublication(
  unwind: CapturedPublication,
  exact: () => boolean,
): boolean {
  const { key, expected, captured } = unwind;
  const before = readUndeliveredSendAt(key);
  if (
    before.revision !== captured.revision ||
    before.value !== expected ||
    !exact() ||
    currentDesktopClearRevision() !== captured.revision ||
    !exact()
  )
    return false;
  const result = writeUndeliveredSends(
    [{ kind: "put", key, expected, value: UNDELIVERED_SEND_TOMBSTONE }],
    captured.revision,
  );
  if (
    result.kind !== "written" ||
    result.revision !== captured.revision ||
    result.outcomes[0] !== "written"
  )
    return false;
  return restoreTombstonedStage(unwind, exact);
}

/** A failed read is inconclusive. A changed record or Clear ends this unwind. */
function restoreTombstonedStage(
  unwind: CapturedPublication,
  exact: () => boolean,
): boolean {
  const { context, published, key, expected, captured } = unwind;
  const current = (): boolean =>
    currentDesktopClearRevision() === captured.revision && exact();
  const withdrawn = (): boolean => {
    const after = readUndeliveredSendAt(key);
    return (
      after.revision === captured.revision &&
      after.value === UNDELIVERED_SEND_TOMBSTONE &&
      current()
    );
  };
  try {
    if (!withdrawn()) return false;
  } catch {
    // Re-read once under the original claim. Never repeat the write.
    if (!current() || !withdrawn()) return false;
  }
  try {
    if (published.transfer.restore()) return true;
  } catch {
    // Persistence can throw after the composer has already regained its pick.
    // The caller rechecks both surfaces and the send before retiring it locally.
    if (readStagedSandbox(context.input.fromSurfaceKey) === context.stage)
      return true;
  }

  // Compensate only while the pending send still owns this exact saved stage.
  if (!current()) return false;
  const stage = readStagedSandbox(context.surfaceKey);
  const saved = readUndeliveredSendAt(
    recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      context.surfaceKey,
    ),
  );
  if (
    stage === null ||
    saved.revision !== captured.revision ||
    !stagedSandboxRecordMatches(saved.value, stage) ||
    !withdrawn()
  )
    return false;
  writeUndeliveredSends(
    [
      {
        kind: "put",
        key,
        expected: UNDELIVERED_SEND_TOMBSTONE,
        value: expected,
      },
    ],
    captured.revision,
  );
  return false;
}

function withdrawRestoredPublication(unwind: CapturedPublication): boolean {
  const { context, published, captured } = unwind;
  const { input, id, ownership, stage, surfaceKey } = context;
  const restored = (): boolean =>
    context.sourceStillCurrent() &&
    input.unwindCurrent?.() === true &&
    ownership.isCurrent() &&
    usePendingSandboxSendStore.getState().sends[id] === published.record &&
    readStagedSandbox(input.fromSurfaceKey) === stage &&
    readStagedSandbox(surfaceKey) === null;
  if (
    !restored() ||
    currentDesktopClearRevision() !== captured.revision ||
    !restored()
  )
    return false;
  usePendingSandboxSendStore.setState((state) => {
    if (state.sends[id] !== published.record || !restored()) return state;
    const sends = { ...state.sends };
    delete sends[id];
    return { sends };
  });
  if (
    Object.hasOwn(usePendingSandboxSendStore.getState().sends, id) ||
    !context.sourceStillCurrent() ||
    input.unwindCurrent?.() !== true ||
    readStagedSandbox(input.fromSurfaceKey) !== stage ||
    readStagedSandbox(surfaceKey) !== null
  )
    return false;
  forgetPendingSandboxSendHanded(id);
  ownership.release();
  return true;
}

function unwindCapturedPublication(unwind: CapturedPublication): boolean {
  const { context, published } = unwind;
  const exact = (): boolean =>
    context.sourceStillCurrent() &&
    context.input.unwindCurrent?.() === true &&
    context.ownership.isCurrent() &&
    published.transfer.canRestore() &&
    usePendingSandboxSendStore.getState().sends[context.id] ===
      published.record;
  if (!exact()) return false;
  try {
    return (
      tombstoneCapturedPublication(unwind, exact) &&
      withdrawRestoredPublication(unwind)
    );
  } catch {
    return false;
  }
}

/** Main's copy of this publication, read for its unwind; `null` when main holds anything else. */
function readCapturedPublication(
  context: HandContext,
  published: HandPublication,
): CapturedPublication | null {
  const { landingSource } = context;
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    context.id,
  );
  const captured = readUndeliveredSendAt(key);
  // Main's put compares text: an unwind expects the text main serves.
  const expected = captured.value;
  if (
    expected === null ||
    !pendingSandboxSendRecordMatches(expected, published.record) ||
    (context.guarded &&
      (landingSource === undefined ||
        captured.revision !== landingSource.clearRevision))
  )
    return null;
  return { context, published, key, expected, captured };
}

/** Withdraw a refused desktop landing's own publication and give its stage back; `false` leaves both. */
function withdrawGuardedPublication(
  context: HandContext,
  published: HandPublication,
): boolean {
  try {
    const unwind = readCapturedPublication(context, published);
    return unwind !== null && unwindCapturedPublication(unwind);
  } catch {
    // A failed read cannot prove that the pending copy is safe to withdraw.
    return false;
  }
}

/** The source of this window's own unconfirmed marked send that nothing runs or returns; `null` otherwise. */
function idleMarkedSendSource(
  send: PendingSandboxSend,
): PendingLandingSourceRef | null {
  const { id, landingSource } = send;
  if (
    landingSource === undefined ||
    send.epicConfirmed ||
    (send.dispatch ?? null) !== null ||
    send.returnRequested !== undefined ||
    pendingDispatchInFlight(id) ||
    readPendingSandboxSend(id) !== send ||
    landingSource.windowId !== landingImagePartition()
  )
    return null;
  return landingSource;
}

/** Whether this window writes for the send's account, on the drafts main projects to it. */
function markedSendAccountCurrent(userId: string | null): boolean {
  return (
    userId !== null &&
    desktopUndeliveredSends() &&
    landingDraftsUseDesktopProjection() &&
    desktopWriteAdmission()?.accountId === userId &&
    (useAuthStore.getState().profile?.userId ?? null) === userId
  );
}

/**
 * Whether an unconfirmed marked send is a second copy of a draft this window
 * still holds: main serves exactly this record, and its landing source is
 * this window's draft, of the same incarnation. A source in another window,
 * or one the projection has not loaded, is not proven present.
 */
export function markedSourceStillPresent(send: PendingSandboxSend): boolean {
  try {
    const source = idleMarkedSendSource(send);
    if (
      source === null ||
      !markedSendAccountCurrent(send.userId) ||
      source.clearRevision !== currentDesktopClearRevision()
    )
      return false;
    const served = readUndeliveredSendAt(
      recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), send.id),
    );
    if (
      !pendingSandboxSendRecordMatches(served.value, send) ||
      served.revision !== source.clearRevision
    )
      return false;
    const rows = useLandingDraftStore
      .getState()
      .drafts.filter((draft) => draft.id === source.draftId);
    return (
      rows.length === 1 &&
      (rows[0].ownershipEpoch ?? null) === source.ownershipEpoch
    );
  } catch {
    return false;
  }
}

/**
 * Drop an unconfirmed marked send whose source draft is still here, so the
 * draft is the message's only copy: main's record is tombstoned only while it
 * is exactly the one served, and the draft keeps the send's sandbox, which its
 * composer stages when it shows the draft on an empty surface. `true` once
 * the send is gone; `false` leaves it as it was, or gone from main only.
 */
export async function dropSourcePresentMarkedSend(
  id: string,
  current: () => boolean,
): Promise<boolean> {
  const reservationCurrent = await waitPendingSandboxSendReservation(id);
  return (
    reservationCurrent !== null &&
    dropReservedSourcePresentSend(id, reservationCurrent, current, true)
  );
}

function dropReservedSourcePresentSend(
  id: string,
  reservationCurrent: () => boolean,
  current: () => boolean,
  keepSandbox: boolean,
): boolean {
  const send = readPendingSandboxSend(id);
  try {
    return (
      send !== null &&
      current() &&
      reservationCurrent() &&
      !pendingSandboxLandingInFlight(id) &&
      markedSourceStillPresent(send) &&
      tombstoneMarkedSend(send, keepSandbox)
    );
  } catch {
    return false;
  }
}

/** This window's unconfirmed, undispatched marked sends of `draftId` that no landing or return holds. */
function leftMarkedSendsForDraft(draftId: string): PendingSandboxSend[] {
  return Object.values(usePendingSandboxSendStore.getState().sends).filter(
    (send) =>
      send.landingSource?.draftId === draftId &&
      !send.epicConfirmed &&
      (send.dispatch ?? null) === null &&
      send.returnRequested === undefined &&
      !pendingSandboxLandingInFlight(send.id),
  );
}

/**
 * Drop every left marked send of a draft that is still here, under the
 * reservation this window holds for it, so a new Send or a delete of the
 * draft never leaves a second record of it. The draft itself is left as it
 * is. `true` once none is left.
 */
export function dropLeftMarkedSendsForDraft(draftId: string): boolean {
  for (const send of leftMarkedSendsForDraft(draftId)) {
    const reservation = capturePendingSandboxSendReservation(send.id);
    if (reservation !== null)
      dropReservedSourcePresentSend(
        send.id,
        reservation,
        () => markedSendAccountCurrent(send.userId),
        false,
      );
  }
  return leftMarkedSendsForDraft(draftId).length === 0;
}

/**
 * Whether main proves another of this window's sends took the draft `send`
 * came from: its source retirement, committed for that send's record and
 * stage as main serves them. A send main no longer serves proves nothing.
 */
function markedSourceTakenByAnotherSend(send: PendingSandboxSend): boolean {
  try {
    const port = desktopPendingLandingReturn();
    const admission = desktopWriteAdmission();
    const writeAdmissionId =
      admission?.writeAdmissionId ?? admission?.admissionId;
    const draftId = send.landingSource?.draftId;
    const accountId = send.userId;
    if (
      port === null ||
      accountId === null ||
      draftId === undefined ||
      writeAdmissionId === undefined ||
      admission?.accountId !== accountId
    )
      return false;
    return Object.values(usePendingSandboxSendStore.getState().sends).some(
      (other) => {
        if (
          other.id === send.id ||
          other.userId !== accountId ||
          other.landingSource?.draftId !== draftId
        )
          return false;
        const record = readUndeliveredSendAt(
          recordMapStorageKey(
            persistKey(STORE_KEYS.pendingSandboxSend),
            other.id,
          ),
        );
        const stage = readUndeliveredSendAt(
          recordMapStorageKey(
            persistKey(STORE_KEYS.stagedSandboxSend),
            pendingSendSurfaceKey(other.id),
          ),
        );
        return (
          record.value !== null &&
          stage.value !== null &&
          port.sourceRetired({
            kind: "source-retired",
            pendingId: other.id,
            accountId,
            clearRevision: other.landingSource.clearRevision,
            expectedRaw: record.value,
            expectedStageRaw: stage.value,
            writeAdmissionId,
          })
        );
      },
    );
  } catch {
    return false;
  }
}

/**
 * Drop an unconfirmed marked send whose draft main proves another send took,
 * instead of giving its message back as a second copy. `true` once it is gone.
 */
export async function dropTakenSourceMarkedSend(
  id: string,
  current: () => boolean,
): Promise<boolean> {
  const reservationCurrent = await waitPendingSandboxSendReservation(id);
  const send = readPendingSandboxSend(id);
  try {
    return (
      reservationCurrent !== null &&
      send !== null &&
      current() &&
      reservationCurrent() &&
      !pendingSandboxLandingInFlight(id) &&
      !send.epicConfirmed &&
      (send.dispatch ?? null) === null &&
      markedSourceTakenByAnotherSend(send) &&
      tombstoneMarkedSend(send, false)
    );
  } catch {
    return false;
  }
}

/** Tombstone main's record while it is exactly this send's, then drop it here; `keepSandbox` hands its draft the sandbox. */
function tombstoneMarkedSend(
  send: PendingSandboxSend,
  keepSandbox: boolean,
): boolean {
  const { id, landingSource: source } = send;
  if (source === undefined) return false;
  const { draftId, clearRevision } = source;
  try {
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      id,
    );
    // Main's put compares text: expect the text it serves, which `markedSourceStillPresent` matched.
    const written = writeUndeliveredSends(
      [
        {
          kind: "put",
          key,
          expected: readUndeliveredSendAt(key).value,
          value: UNDELIVERED_SEND_TOMBSTONE,
        },
      ],
      clearRevision,
    );
    if (
      written.kind !== "written" ||
      written.revision !== clearRevision ||
      written.outcomes[0] !== "written" ||
      readUndeliveredSendAt(key).value !== UNDELIVERED_SEND_TOMBSTONE
    )
      return false;
    const stage = readStagedSandbox(pendingSendSurfaceKey(id));
    if (keepSandbox && stage !== null)
      useLandingDraftStore
        .getState()
        .setDraftReturnedSandbox(draftId, stagedSandboxDestination(stage));
    noteOpeningLeavesTask(id, "text-elsewhere");
    usePendingSandboxSendStore.setState((state) => {
      if (state.sends[id] !== send) return state;
      const sends = { ...state.sends };
      delete sends[id];
      return { sends };
    });
    clearEndedPendingStage(id);
    return !Object.hasOwn(usePendingSandboxSendStore.getState().sends, id);
  } catch {
    return false;
  }
}

/** Hand the caller an unwind of the durable copy; `true` once it is captured and still current. */
function captureHandUnwind(
  context: HandContext,
  published: HandPublication,
): boolean {
  const { input, id } = context;
  if (input.capturePreConsumeUnwind === undefined || !desktopUndeliveredSends())
    return false;
  try {
    const unwind = readCapturedPublication(context, published);
    if (unwind === null) return false;
    const { revision } = unwind.captured;
    input.capturePreConsumeUnwind(
      () => unwindCapturedPublication(unwind),
      unwind.expected,
      revision,
    );
    return (
      !context.guarded ||
      (context.sourceStillCurrent() &&
        currentDesktopClearRevision() === revision &&
        context.sourceStillCurrent() &&
        context.ownership.isCurrent() &&
        published.transfer.isCurrent() &&
        usePendingSandboxSendStore.getState().sends[id] === published.record)
    );
  } catch {
    // A failed read cannot prove that the pending copy is safe to withdraw.
    return false;
  }
}

function handPublicationLost(
  context: HandContext,
  published: HandPublication,
  captured: boolean,
): boolean {
  const { input, ownership } = context;
  return (
    input.capturePreConsumeUnwind !== undefined &&
    (context.guarded || desktopUndeliveredSends()) &&
    (!captured ||
      !context.sourceStillCurrent() ||
      !ownership.isCurrent() ||
      !published.transfer.isCurrent() ||
      usePendingSandboxSendStore.getState().sends[context.id] !==
        published.record)
  );
}

/** Whether main refuses what was just published: its stage key, its record or its draft take. */
function handPublicationRefused(context: HandContext): boolean {
  const { input, id } = context;
  try {
    return (
      !stagedCreateKeySaved(context.surfaceKey, context.clientRequestId) ||
      pendingSandboxSendWithdrawalState(id) === "gone" ||
      !reserveDesktopSandboxDraft(
        id,
        input.epicId,
        context.userId,
        context.draftSource.draftDeliveries,
      )
    );
  } catch (error) {
    if (!context.guarded) throw error;
    return true;
  }
}

/**
 * Hands a surface's staged send to its task: the stage moves, its create key
 * with it, under a pending send's key, and the message and its settings are
 * recorded beside it. The surface stages nothing after; the pending send's
 * driver runs the create, joining one already on its way under that key.
 * Returns the send's id, or `null` when the surface has no stage or its stage
 * is already in its handoff.
 */
export function handPendingSandboxSend(
  input: PendingSandboxSendInput,
): string | null {
  const landing = admitHandLanding(input);
  if (landing === null) return null;
  const stage = admitHandStage(input);
  if (stage === null) return null;
  const context = openHand(input, landing, stage);
  const published = publishHandedSend(context);
  if (published === null) return null;
  if (handPublicationRefused(context)) return abandonHand(context, true);
  const { request } = input;
  if (desktopLandingSends() && request.kind === "message")
    noteSentCanvas(
      pendingSandboxSendMessageId(context.id),
      request.browserAnnotations ?? [],
    );
  const captured = captureHandUnwind(context, published);
  if (handPublicationLost(context, published, captured))
    return abandonHand(context, false);
  // Before the caller clears the draft, which would end its copy: the send has
  // the only text until the message arrives.
  if (input.draft !== undefined && context.userId !== null && isWebApp())
    moveCloudDraftCopies(context.userId, input.draft.draftId, {
      draftId: context.id,
      taskId: input.draft.taskId,
    });
  return context.id;
}

/** The durable pending record retains a rejected bound send until its line returns it. */
export function pendingSandboxMessageOwnsAction(
  clientActionId: string,
): boolean {
  return Object.values(usePendingSandboxSendStore.getState().sends).some(
    (send) =>
      send.request.kind === "message" &&
      send.delivery === null &&
      send.dispatch?.input.initialMessage?.clientActionId === clientActionId,
  );
}

/** Confirms the task only while owning its send, so withdrawal cannot race it. */
export function confirmPendingSandboxSendEpic(id: string): void {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return;
  const ownership = holdPendingSandboxSendOwnership(id);
  void ownership.ready
    .then((granted) => {
      if (granted) {
        usePendingSandboxSendStore.getState().confirmEpic(id);
      }
    })
    .finally(() => ownership.release());
}

/** Authoritative task loss releases the pending copy even if its host might still run it. */
export function recoverPendingSandboxSendsAfterTaskLoss(
  epicIds: readonly string[],
  userId: string | null,
): void {
  if (
    userId === null ||
    (useAuthStore.getState().profile?.userId ?? null) !== userId
  )
    return;
  const lost = new Set(epicIds);
  const affected = Object.values(
    usePendingSandboxSendStore.getState().sends,
  ).filter(
    (send) =>
      send.userId === userId && lost.has(send.epicId) && send.delivery === null,
  );
  for (const send of affected) {
    noteOpeningLeavesTask(send.id, "task-deleted");
    const ownership = holdPendingSandboxSendOwnership(send.id);
    void ownership.ready
      .then((granted) => {
        if (!granted) return;
        return recoverTaskLostSend(send.id);
      })
      .catch(() => {
        // A failed replacement-draft write retains the durable pending copy for recovery.
      })
      .finally(() => ownership.release());
  }
}

/** Re-read a newer durable claim before recovering; never overwrite a changing record. */
async function recoverTaskLostSend(id: string): Promise<void> {
  const marked = readPendingSandboxSend(id);
  if (marked !== null && Object.hasOwn(marked, "landingSource")) {
    // Its task is gone: main ends any claim with the return, on its sandbox.
    const stage = readStagedSandbox(pendingSendSurfaceKey(id));
    const accountId = marked.userId;
    await returnMarkedPendingSandboxSend(
      id,
      {
        ended: null,
        reason: "task-deleted",
        destination: stage === null ? null : stagedSandboxDestination(stage),
      },
      () => (useAuthStore.getState().profile?.userId ?? null) === accountId,
    );
    return;
  }
  let recovery = taskLossRecovery(id);
  if (recovery?.plan.effects.includes("rehydrate")) {
    await usePendingSandboxSendStore.persist.rehydrate();
    recovery = taskLossRecovery(id);
  }
  if (recovery === null) return;
  const { send, plan } = recovery;
  if (
    plan.effects.includes("end-host") &&
    !usePendingSandboxSendStore
      .getState()
      .endDispatch(
        id,
        send.dispatch ?? null,
        "task-deleted",
        UNKNOWN_PENDING_SEND_FACTS,
      )
  )
    return;
  if (plan.effects.includes("end-host") || plan.effects.includes("remove"))
    returnPendingSandboxSendOnItsSandbox(id);
}

/** Captures a record with its authority before executing any recovery effects. */
function taskLossRecovery(id: string): {
  readonly send: PendingSandboxSend;
  readonly plan: PendingSendTransition;
} | null {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return null;
  const send = sends[id];
  const plan = transitionPendingSend(
    pendingSendState(send, "none"),
    "task-deleted",
    pendingSandboxSendFacts(id, UNKNOWN_PENDING_SEND_FACTS),
  );
  return { send, plan };
}

/**
 * Withdrawal is safe only before dispatch. Once its task exists, this window
 * must hold the exclusive lock; a no-lock fallback can deliver using stable
 * IDs, but cannot serialize cancellation against another window's dispatch.
 */
export function canWithdrawPendingSandboxSend(id: string): boolean {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return false;
  return transitionPendingSend(
    pendingSendState(sends[id], "none"),
    "return",
    pendingSandboxSendFacts(id, UNKNOWN_PENDING_SEND_FACTS),
  ).effects.includes("remove");
}

/**
 * An unclaimed marked send this window may give back, judged on the record
 * main serves: the same withdrawal legacy allows (origin or exclusive owner
 * before confirmation, exclusive owner after, never a claim). The return
 * proves the record again when it is recorded.
 */
export function canCancelMarkedPendingSandboxSend(id: string): boolean {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return false;
  const send = sends[id];
  if (
    !Object.hasOwn(send, "landingSource") ||
    (send.dispatch ?? null) !== null ||
    send.returnRequested !== undefined ||
    pendingDispatchInFlight(id)
  )
    return false;
  // Before confirmation the landing still owns its source: only once main
  // proves that source gone may a Cancel take the message back.
  if (!send.epicConfirmed && !markedUnconfirmedSourceAbsent(send)) return false;
  return transitionPendingSend(
    pendingSendState(send, "none"),
    "return",
    markedPendingSendFacts(id, UNKNOWN_PENDING_SEND_FACTS, "served"),
  ).effects.includes("remove");
}

/**
 * Ask main to confirm an unconfirmed marked send whose task its own host
 * proved to exist, so its driver runs it. Whatever main may have written,
 * this window then takes what main serves.
 */
export async function confirmExistingMarkedSend(
  id: string,
  current: () => boolean,
): Promise<boolean> {
  const port = desktopPendingLandingReturn();
  if (port === null) return false;
  const reservationCurrent = await waitPendingSandboxSendReservation(id);
  if (reservationCurrent === null || !current()) return false;
  const request = confirmExistingRequest(id);
  if (request === null || !reservationCurrent() || !current()) return false;
  const answer = await port.confirmExisting(request);
  if (answer.kind === "held") return false;
  requestUndeliveredSendsReload(persistKey(STORE_KEYS.pendingSandboxSend));
  return answer.kind === "confirmed";
}

/** The confirmation of the record and stage main serves, while this window's copy is that record. */
function confirmExistingRequest(
  id: string,
): PendingLandingConfirmExistingRequest | null {
  const admission = desktopWriteAdmission();
  const writeAdmissionId =
    admission?.writeAdmissionId ?? admission?.admissionId;
  const send = readPendingSandboxSend(id);
  if (
    send === null ||
    send.userId === null ||
    send.landingSource === undefined ||
    writeAdmissionId === undefined ||
    admission?.accountId !== send.userId
  )
    return null;
  const record = readUndeliveredSendAt(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id),
  );
  const stage = readUndeliveredSendAt(
    recordMapStorageKey(
      persistKey(STORE_KEYS.stagedSandboxSend),
      pendingSendSurfaceKey(id),
    ),
  );
  if (
    record.value === null ||
    !pendingSandboxSendRecordMatches(record.value, send) ||
    stage.value === null
  )
    return null;
  return {
    kind: "confirm-existing",
    pendingId: id,
    accountId: send.userId,
    clearRevision: send.landingSource.clearRevision,
    expectedRaw: record.value,
    expectedStageRaw: stage.value,
    writeAdmissionId,
  };
}

/** Main's proof that an unconfirmed marked send's landing source is gone, for its served record. */
function markedUnconfirmedSourceAbsent(send: PendingSandboxSend): boolean {
  try {
    const port = desktopPendingLandingReturn();
    const admission = desktopWriteAdmission();
    const writeAdmissionId =
      admission?.writeAdmissionId ?? admission?.admissionId;
    if (
      port === null ||
      send.userId === null ||
      send.landingSource === undefined ||
      writeAdmissionId === undefined ||
      admission?.accountId !== send.userId
    )
      return false;
    const read = readUndeliveredSendAt(
      recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), send.id),
    );
    if (
      read.value === null ||
      !pendingSandboxSendRecordMatches(read.value, send)
    )
      return false;
    return port.unclaimedSourceAbsent({
      kind: "unclaimed-source-absence",
      pendingId: send.id,
      accountId: send.userId,
      clearRevision: send.landingSource.clearRevision,
      expectedRaw: read.value,
      writeAdmissionId,
    });
  } catch {
    return false;
  }
}

/** Ends an undispatched send; a host request already sent remains accountable. */
export function endPendingSandboxSend(id: string): void {
  const send = ownValue(usePendingSandboxSendStore.getState().sends, id);
  if (send !== undefined && Object.hasOwn(send, "landingSource")) return;
  if (!canWithdrawPendingSandboxSend(id)) return;
  removePendingSandboxSend(id);
}

/** Ends a send whose message `to` holds again, which gets its cloud copy back. */
function endReturnedSend(
  { id, userId }: PendingSandboxSend,
  to: Pick<CloudDraftCopy, "draftId" | "taskId"> | null,
): void {
  if (to !== null && userId !== null && isWebApp())
    moveCloudDraftCopies(userId, id, to);
  endPendingSandboxSend(id);
}

/** The draft that holds a message given back, `null` when none does. */
function draftOfReturn(
  returned: ReturnedPendingSandboxSend,
): Pick<CloudDraftCopy, "draftId" | "taskId"> | null {
  if (returned.kind === "landing-draft")
    return { draftId: returned.draftId, taskId: null };
  return returned.kind === "task" && typeof returned.draftId === "string"
    ? { draftId: returned.draftId, taskId: returned.epicId }
    : null;
}

/** A terminal opened with its stable identity completes even without Web Locks. */
export function completePendingSandboxTerminal(id: string): void {
  usePendingSandboxSendStore.getState().completeTerminal(id);
  clearEndedPendingStage(id);
}

function removePendingSandboxSend(id: string): void {
  usePendingSandboxSendStore.getState().remove(id);
  clearEndedPendingStage(id);
}

function clearEndedPendingStage(id: string): void {
  if (Object.hasOwn(usePendingSandboxSendStore.getState().sends, id)) return;
  useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(id));
  forgetPendingSandboxSendHanded(id);
}

/** Where an undelivered send's message went back to. */
export type ReturnedPendingSandboxSend =
  /** A request may already be running; its only copy stays with that request. */
  | { readonly kind: "dispatching" }
  /** Nothing to give back: a terminal ask, a fork (its chat is still there), or a send already gone. */
  | { readonly kind: "none" }
  /** A put-away start-task draft holds it, preserving any occupied task draft. */
  | { readonly kind: "landing-draft"; readonly draftId: string }
  /** The bound chat's composer holds it; the revision fences its receipt. */
  | {
      readonly kind: "chat";
      readonly chatId: string;
      readonly revision: number;
    }
  /** Its task's new-agent composer holds it now, for the pane it named. */
  | {
      readonly kind: "task";
      /**
       * Present on a confirmed phone return, including one saved on Retry, and
       * on one the desktop's main process put back.
       */
      readonly draftId?: string | null;
      readonly epicId: string;
      readonly parentId: string | null;
      readonly placement: ExplicitTilePlacement | null;
    };

/** Whether a message really is back in a box or in Drafts. */
export function cameBack(returned: ReturnedPendingSandboxSend): boolean {
  switch (returned.kind) {
    case "landing-draft":
    case "chat":
    case "task":
      return true;
    case "dispatching":
    case "none":
      return false;
  }
}

/**
 * Ends an undispatched send and gives its whole message back, as
 * the person wrote it: once handed, the send is the message's only copy, so
 * no exit drops it. Its text, mentions and images, and the agent, model and
 * mode it was sent with, go back to the task's empty new-agent composer when
 * available, and to a fresh start-task draft otherwise: put away,
 * at the top of the Drafts list, so a give-back on a reload or a sign-in
 * never takes over the composer; a caller with the person's attention opens
 * it. A dispatched or uncertain request stays with its original identity and
 * cannot be returned as a second copy.
 */
export function returnPendingSandboxSend(
  id: string,
): ReturnedPendingSandboxSend {
  return returnPendingMessage(id, false, null);
}

/** How a confirmed marked send goes back to its Start-page draft. */
export interface MarkedPendingReturn {
  /** The authoritative row facts that its sandbox ended; `null` for a Cancel or a rest. */
  readonly ended: PendingSendFacts | null;
  /** Its task was deleted: legacy's end-host gives back a claimed send too. */
  readonly reason?: "task-deleted";
  /**
   * The sandbox its draft keeps; `null` for none (another host, or no stage
   * left). By default the stage's own, or for an ended one its ask without a key.
   */
  readonly destination?: ReturnedSandbox | null;
}

/** Return a create proven unissued without replacing a newer composer choice. */
export function returnUnissuedLandingSandboxSend(
  request: UnissuedLandingReturn,
): Promise<boolean> {
  return returnLandingSandboxSend({ ...request, marked: null }).then(
    (end) => end === "returned",
  );
}

/**
 * A message the landing give-back takes to a Start-page draft: a top-level,
 * unsent and unclaimed chat whose return saves to drafts, either unconfirmed
 * with a sandbox to keep or marked, which main records for any destination.
 */
export function landingGiveBackShape(send: PendingSandboxSend): boolean {
  const { request, returnRequested } = send;
  const marked = Object.hasOwn(send, "landingSource");
  return (
    request.kind === "chat" &&
    request.parentId === null &&
    request.placement === null &&
    (request.browserAnnotations?.length ?? 0) === 0 &&
    returnRequested?.saveInDrafts === true &&
    (marked ||
      (returnRequested.destination !== undefined &&
        returnRequested.destination !== null)) &&
    (!send.epicConfirmed || marked) &&
    send.delivery === null &&
    send.dispatch === null
  );
}

/**
 * One landing give-back: the send, the record its caller saw, and, for a
 * marked send, how it goes back. A confirmed marked send takes the same
 * route, recorded by main.
 */
interface LandingReturnRequest {
  readonly id: string;
  readonly epicId: string;
  readonly accountId: string | null;
  readonly originalText: string;
  readonly originalRevision: number;
  readonly current: () => boolean;
  readonly marked: MarkedPendingReturn | null;
}

/** An unissued create's give-back: never marked. */
export type UnissuedLandingReturn = Omit<LandingReturnRequest, "marked">;

/**
 * How a give-back ended: the draft holds the message; main recorded the
 * return and the return driver finishes it; or nothing was recorded.
 */
export type LandingReturnEnd = "returned" | "recorded" | "held";

function returnLandingSandboxSend(
  request: LandingReturnRequest,
): Promise<LandingReturnEnd> {
  const { id } = request;
  if (messageReturnsInFlight.has(id)) return Promise.resolve("held");
  // Install the same claim the reload driver uses before publishing its
  // return intent: that publication can wake the driver synchronously.
  const settlement = { reload: false };
  const returning: Promise<PendingReturnOutcome> = Promise.resolve()
    .then(() => finishUnissuedLandingSandboxSend(request, settlement))
    .then((outcome): PendingReturnOutcome => ({
      result:
        outcome === "committed"
          ? {
              kind: "landing-draft",
              draftId: pendingSandboxRecoveryDraftId(id),
            }
          : { kind: "none" },
      handoff: typeof outcome === "object" ? outcome : null,
    }));
  messageReturnsInFlight.set(id, returning);
  void returning
    .finally(() => {
      if (messageReturnsInFlight.get(id) !== returning) return;
      messageReturnsInFlight.delete(id);
      if (settlement.reload)
        requestUndeliveredSendsReload(
          persistKey(STORE_KEYS.pendingSandboxSend),
        );
    })
    .catch(() => undefined);
  return returning.then(({ result }) => {
    if (result.kind === "landing-draft") return "returned";
    return landingReturnRecorded(request) ? "recorded" : "held";
  });
}

/** Whether main's record of the send asks for its return, whatever this window shows yet. */
function landingReturnRecorded(request: LandingReturnRequest): boolean {
  const { id, accountId } = request;
  if (accountId === null || !desktopUndeliveredSends()) return false;
  try {
    const { value } = readUndeliveredSendAt(
      recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id),
    );
    return (
      value !== null &&
      pendingLandingReturnRecord(value, id, accountId) !== null
    );
  } catch {
    return false;
  }
}

async function finishUnissuedLandingSandboxSend(
  request: LandingReturnRequest,
  settlement: { reload: boolean },
): Promise<"committed" | "held" | PendingReturnHandoff> {
  const { id, accountId, current } = request;
  if (!desktopUndeliveredSends() || accountId === null || !current())
    return heldUnissued("finish-unissued-held", id, 1);
  try {
    const reservationCurrent = await waitPendingSandboxSendReservation(id);
    if (reservationCurrent === null || !current())
      return heldUnissued("finish-unissued-held", id, 2);
    const send = readPendingSandboxSend(id);
    const stage = readStagedSandbox(pendingSendSurfaceKey(id));
    if (
      send === null ||
      !landingReturnAdmitted(send, stage, request) ||
      !pendingLandingIntroAdmitted(send.intro, accountId)
    )
      return heldUnissued("finish-unissued-held", id, 3);
    if (send.epicConfirmed)
      return await finishConfirmedMarkedReturn({
        send,
        stage,
        accountId,
        request,
        reservationCurrent,
        settlement,
      });
    return await recordUnissuedReturn(
      request,
      { send, stage, accountId, reservationCurrent },
      settlement,
    );
  } catch {
    return heldUnissued("finish-unissued-held", id, 4);
  }
}

/** Log a give-back held at `check`, and hold it. */
function heldUnissued(
  stop: "finish-unissued-held" | "record-unissued-held",
  pendingId: string,
  check: number,
): "held" {
  logLandingSendStop(stop, { pendingId, check });
  return "held";
}

/** Log a give-back whose intent could not be prepared at `check`. */
function unprepared(pendingId: string, check: number): null {
  logLandingSendStop("prepare-unissued-held", { pendingId, check });
  return null;
}

/** An unconfirmed send a give-back holds, with its stage and reservation. */
interface UnissuedReturnScope {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox | null;
  readonly accountId: string;
  readonly reservationCurrent: () => boolean;
}

/** The intent an unconfirmed send's give-back writes over the record it read. */
interface PreparedUnissuedReturn {
  readonly key: string;
  readonly revision: number;
  readonly expected: string;
  readonly next: PendingSandboxSend;
  readonly nextRaw: string;
  readonly unchanged: () => boolean;
}

/** Check the record main serves is the one read, and build the return intent main admits. */
function prepareUnissuedReturn(
  request: LandingReturnRequest,
  scope: UnissuedReturnScope,
): PreparedUnissuedReturn | null {
  const { id, current, originalRevision } = request;
  const { send, stage, accountId, reservationCurrent } = scope;
  const guarded = Object.hasOwn(send, "landingSource");
  // A marked send's stage may be gone: its message goes back with no sandbox.
  if (stage === null && !guarded) return unprepared(id, 1);
  const unchanged = (): boolean =>
    current() &&
    reservationCurrent() &&
    usePendingSandboxSendStore.getState().sends[id] === send &&
    readStagedSandbox(pendingSendSurfaceKey(id)) === stage;
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    id,
  );
  const before = readUndeliveredSendAt(key);
  // Main's put compares text: expect the text it serves for this record.
  const expected = before.value;
  if (
    expected === null ||
    before.revision !== originalRevision ||
    !pendingSandboxSendRecordMatches(expected, send) ||
    expected !== request.originalText ||
    !unchanged()
  )
    return unprepared(id, 2);
  if (
    guarded &&
    pendingLandingIssueRecord(expected, id, accountId, originalRevision) ===
      null
  ) {
    appLogger.errorWithFields(
      "[pending-send] unconfirmed marked record is not an issue record",
      { pendingId: id },
    );
    return unprepared(id, 3);
  }
  // The marked record is withheld from generic transitions. Only this
  // original, proven-unissued operation may record its return intent.
  const facts = pendingSandboxSendFacts(id, UNKNOWN_PENDING_SEND_FACTS);
  if (
    !transitionPendingSend(
      pendingSendState(send, "none"),
      "return",
      guarded ? { ...facts, current: true } : facts,
    ).effects.includes("remove") ||
    !unchanged()
  )
    return unprepared(id, 4);
  const intent = unissuedReturnIntent(send, stage, request.marked, accountId);
  return intent === null
    ? unprepared(id, 5)
    : {
        key,
        revision: before.revision,
        expected,
        next: intent.next,
        nextRaw: intent.raw,
        unchanged,
      };
}

/** Show the written intent in this window, while the give-back still holds the send. */
function publishUnissuedIntent(
  request: LandingReturnRequest,
  scope: UnissuedReturnScope,
  next: PendingSandboxSend,
): boolean {
  const { id, current } = request;
  const { send, stage, reservationCurrent } = scope;
  usePendingSandboxSendStore.setState((state) =>
    state.sends[id] === send
      ? { sends: { ...state.sends, [id]: next } }
      : state,
  );
  const returnFacts = pendingSandboxSendFacts(id, UNKNOWN_PENDING_SEND_FACTS);
  return (
    usePendingSandboxSendStore.getState().sends[id] === next &&
    reservationCurrent() &&
    current() &&
    (Object.hasOwn(send, "landingSource")
      ? returnFacts.accountActive && returnFacts.owns
      : boundReturnCurrent(next)) &&
    readStagedSandbox(pendingSendSurfaceKey(id)) === stage
  );
}

/** Record an unconfirmed send's return intent in main, then finish it there. */
async function recordUnissuedReturn(
  request: LandingReturnRequest,
  scope: UnissuedReturnScope,
  settlement: { reload: boolean },
): Promise<"committed" | "held" | PendingReturnHandoff> {
  const prepared = prepareUnissuedReturn(request, scope);
  if (prepared === null) return "held";
  const { id, current } = request;
  const { accountId, reservationCurrent } = scope;
  const { key, revision, expected, next, nextRaw, unchanged } = prepared;
  let intentWritten = false;
  let locallyPublished = false;
  try {
    const written = writeUndeliveredSends(
      [{ kind: "put", key, expected, value: nextRaw }],
      revision,
    );
    if (
      written.kind !== "written" ||
      written.revision !== revision ||
      written.outcomes[0] !== "written"
    )
      return heldUnissued("record-unissued-held", id, 1);
    intentWritten = true;
    const after = readUndeliveredSendAt(key);
    if (after.revision !== revision || after.value !== nextRaw || !unchanged())
      return heldUnissued("record-unissued-held", id, 2);
    if (!publishUnissuedIntent(request, scope, next))
      return heldUnissued("record-unissued-held", id, 3);
    locallyPublished = true;
    const result = await finishRecordedPendingLandingReturn({
      id,
      reservationCurrent,
      priorCurrent: current,
      expectedRaw: nextRaw,
      expectedRevision: revision,
      expectedSend: next,
    });
    return result === "initiator-ended"
      ? { raw: nextRaw, revision, accountId, claimed: false }
      : result;
  } finally {
    if (intentWritten && !locallyPublished) settlement.reload = true;
  }
}

/**
 * The return intent main admits: the destination the action names, else the
 * stage's. A marked send whose destination main refuses goes back with none.
 */
function unissuedReturnIntent(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  marked: MarkedPendingReturn | null,
  accountId: string,
): { readonly next: PendingSandboxSend; readonly raw: string } | null {
  // The landing unwind keeps the stage's own destination; a marked action
  // before confirmation (Change shape, Choose another host, a Stop) names its own.
  let named: ReturnedSandbox | null =
    stage === null ? null : stagedSandboxDestination(stage);
  if (marked !== null && marked.destination !== undefined)
    named = marked.destination;
  const destinations =
    Object.hasOwn(send, "landingSource") && named !== null
      ? [named, null]
      : [named];
  for (const destination of destinations) {
    const next: PendingSandboxSend = {
      ...send,
      returnRequested: { saveInDrafts: true, destination },
    };
    const raw = JSON.stringify(pendingSandboxSendStorageRecord(next));
    if (pendingLandingReturnRecord(raw, send.id, accountId) !== null)
      return { next, raw };
  }
  appLogger.errorWithFields(
    "[pending-send] unconfirmed send has no admissible return",
    { pendingId: send.id },
  );
  return null;
}

/**
 * Whether a give-back may take this send: the landing's own unissued chat,
 * or a confirmed marked one, whose claim only an ended sandbox or a deleted
 * task ends, and whose stage only a give-back with no sandbox may lack.
 */
function landingReturnAdmitted(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  request: LandingReturnRequest,
): boolean {
  return (
    send.id === request.id &&
    send.epicId === request.epicId &&
    send.userId === request.accountId &&
    send.request.kind === "chat" &&
    send.delivery === null &&
    send.returnRequested === undefined &&
    landingReturnClaimAdmitted(send, stage, request.marked)
  );
}

function landingReturnClaimAdmitted(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  marked: MarkedPendingReturn | null,
): boolean {
  if (!send.epicConfirmed)
    return (
      (stage !== null || Object.hasOwn(send, "landingSource")) &&
      send.dispatch === null
    );
  if (
    !Object.hasOwn(send, "landingSource") ||
    (stage === null && marked?.destination !== null)
  )
    return false;
  return (
    send.dispatch === null ||
    (marked !== null &&
      (marked.ended !== null || marked.reason === "task-deleted"))
  );
}

interface ConfirmedMarkedReturn {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox | null;
  readonly accountId: string;
  readonly request: LandingReturnRequest;
  readonly reservationCurrent: () => boolean;
  readonly settlement: { reload: boolean };
}

/** What a confirmed marked return asks of main, and the kernel decision it needs. */
interface MarkedReturnPlan {
  readonly claimed: boolean;
  readonly ended: PendingSendFacts | null;
  readonly destination: ReturnedSandbox | null;
  readonly event: "task-deleted" | "terminal-row" | "stage-lost" | "return";
  readonly reason: MarkedReturnReason;
}

/**
 * A create this window may still have in flight keeps its claim, so a claim
 * goes back only once its sandbox ended or its task was deleted; a lost
 * stage leaves only an unclaimed record, and it goes back with no sandbox.
 */
function markedReturnPlan(
  send: PendingSandboxSend,
  stage: StagedSandbox | null,
  marked: MarkedPendingReturn | null,
): MarkedReturnPlan | null {
  const ended = marked?.ended ?? null;
  const taskDeleted = marked?.reason === "task-deleted";
  const claimed = (send.dispatch ?? null) !== null;
  if (
    (claimed && ended === null && !taskDeleted) ||
    pendingDispatchInFlight(send.id)
  )
    return null;
  if (stage === null && (claimed || marked?.destination !== null)) return null;
  const destination = markedReturnDestination(stage, marked, ended);
  if (taskDeleted)
    return {
      claimed,
      ended,
      destination,
      event: "task-deleted",
      reason: "task-deleted",
    };
  if (claimed)
    return {
      claimed,
      ended,
      destination,
      event: "terminal-row",
      reason: "sandbox-ended",
    };
  return {
    claimed,
    ended,
    destination,
    event: stage === null ? "stage-lost" : "return",
    reason: "cancel",
  };
}

function markedReturnDestination(
  stage: StagedSandbox | null,
  marked: MarkedPendingReturn | null,
  ended: PendingSendFacts | null,
): ReturnedSandbox | null {
  if (marked !== null && marked.destination !== undefined)
    return marked.destination;
  if (stage === null) return null;
  return ended === null
    ? stagedSandboxDestination(stage)
    : endedSandboxDestination(stage);
}

/**
 * A confirmed marked send's return. Main records the intent under a fresh
 * proof; the landing return then gives the message back to its Start-page
 * draft exactly as for an unconfirmed send.
 */
async function finishConfirmedMarkedReturn(
  input: ConfirmedMarkedReturn,
): Promise<"committed" | "held" | PendingReturnHandoff> {
  const { send, stage, accountId, request, reservationCurrent, settlement } =
    input;
  const plan = markedReturnPlan(send, stage, request.marked);
  if (plan === null) return "held";
  const stillSelected = (): boolean =>
    request.current() &&
    reservationCurrent() &&
    usePendingSandboxSendStore.getState().sends[send.id] === send &&
    readStagedSandbox(pendingSendSurfaceKey(send.id)) === stage;
  const before = readUndeliveredSendAt(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), send.id),
  );
  if (
    before.revision !== request.originalRevision ||
    before.value !== request.originalText ||
    !pendingSandboxSendRecordMatches(before.value, send) ||
    !stillSelected()
  )
    return "held";
  // The Retry mailbox is not the record: the returned record carries none.
  const { retryRequest: _retryRequest, ...record } = send;
  const next: PendingSandboxSend = {
    ...record,
    dispatch: null,
    returnRequested: { saveInDrafts: true, destination: plan.destination },
  };
  const nextRaw = pendingSandboxSendRecordText(next);
  if (pendingLandingReturnRecord(nextRaw, send.id, accountId) === null)
    return "held";
  const written = recordMarkedReturnIntent(input, plan, nextRaw, stillSelected);
  if (written === "held") return "held";
  // Recorded or uncertain: unless this window publishes the intent itself, a
  // reload shows what main kept, and the return driver finishes a recorded one.
  let published = false;
  try {
    published =
      written === "recorded" &&
      publishMarkedReturn(
        input,
        { next, raw: nextRaw, revision: before.revision },
        stillSelected,
      );
  } finally {
    if (!published) settlement.reload = true;
  }
  if (!published) return "held";
  const result = await finishRecordedPendingLandingReturn({
    id: send.id,
    reservationCurrent,
    priorCurrent: request.current,
    expectedRaw: nextRaw,
    expectedRevision: before.revision,
    expectedSend: next,
  });
  return result === "initiator-ended"
    ? { raw: nextRaw, revision: before.revision, accountId, claimed: false }
    : result;
}

/** Main records the intent under a fresh proof, by the kernel's own decision for it. */
function recordMarkedReturnIntent(
  input: ConfirmedMarkedReturn,
  plan: MarkedReturnPlan,
  nextRaw: string,
  stillSelected: () => boolean,
): "recorded" | "held" | "uncertain" {
  const { send, request, reservationCurrent } = input;
  const proof = captureMarkedRecordProof(
    send,
    () => request.current() && reservationCurrent(),
    !plan.claimed,
  );
  if (proof === null) return "held";
  try {
    const decision = transitionPendingSend(
      pendingSendState(send, "none"),
      plan.event,
      // The row facts decode their own host; an observation that cannot
      // prove the end proves nothing here.
      markedPendingSendFacts(
        send.id,
        plan.ended ?? UNKNOWN_PENDING_SEND_FACTS,
        { state: proof.state, current: proof.proved },
      ),
    );
    if (
      !decision.effects.includes(
        plan.reason === "cancel" ? "remove" : "end-host",
      ) ||
      !stillSelected()
    )
      return "held";
    return proof.returnIntent(plan.reason, nextRaw);
  } finally {
    proof.release();
  }
}

/** Publish main's recorded intent in this window, which main does not tell of its own write. */
function publishMarkedReturn(
  input: ConfirmedMarkedReturn,
  intent: {
    readonly next: PendingSandboxSend;
    readonly raw: string;
    readonly revision: number;
  },
  stillSelected: () => boolean,
): boolean {
  const { send, stage, request, reservationCurrent } = input;
  const { next } = intent;
  const after = readUndeliveredSendAt(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), send.id),
  );
  if (
    after.revision !== intent.revision ||
    after.value !== intent.raw ||
    !stillSelected()
  )
    return false;
  usePendingSandboxSendStore.setState((state) =>
    state.sends[send.id] === send
      ? { sends: { ...state.sends, [send.id]: next } }
      : state,
  );
  const facts = pendingSandboxSendFacts(send.id, UNKNOWN_PENDING_SEND_FACTS);
  return (
    usePendingSandboxSendStore.getState().sends[send.id] === next &&
    reservationCurrent() &&
    request.current() &&
    facts.accountActive &&
    facts.owns &&
    readStagedSandbox(pendingSendSurfaceKey(send.id)) === stage
  );
}

/**
 * Where a message whose sandbox ended goes back to: the sandbox it asked
 * for, without the ended create's key, so its next Send asks afresh.
 */
function endedSandboxDestination(stage: StagedSandbox): ReturnedSandbox {
  return { target: stage.target, clientRequestId: null };
}

/**
 * The person's Stop of an unclaimed marked send's sandbox: main records its
 * durable intent under a fresh unissued proof, as the legacy `holdStop`
 * writes it. Resolves whether main recorded it; this window reloads it.
 */
export function holdMarkedPendingStop(id: string): boolean {
  try {
    const send = readPendingSandboxSend(id);
    const reservation = capturePendingSandboxSendReservation(id);
    if (
      send === null ||
      !Object.hasOwn(send, "landingSource") ||
      (send.dispatch ?? null) !== null ||
      reservation === null ||
      pendingDispatchInFlight(id)
    )
      return false;
    const proof = captureMarkedRecordProof(send, reservation, true);
    if (proof === null) return false;
    let written: "recorded" | "held" | "uncertain";
    try {
      written = proof.stop();
    } finally {
      proof.release();
    }
    if (written === "held") return false;
    // An uncertain answer stands if main kept the intent: the reload shows it.
    void usePendingSandboxSendStore.persist.rehydrate();
    return (
      written === "recorded" ||
      readPendingSandboxSend(id)?.stopRequested === true
    );
  } catch {
    return false;
  }
}

/**
 * Give a marked send back to its Start-page draft: the person's Cancel or an
 * automatic return of an unclaimed one, or a claimed one whose sandbox ended.
 * Resolves whether the draft holds it now.
 */
export function returnMarkedPendingSandboxSend(
  id: string,
  marked: MarkedPendingReturn,
  current: () => boolean,
): Promise<boolean> {
  return endMarkedPendingSandboxSend(id, marked, current).then(
    (end) => end === "returned",
  );
}

/** {@link returnMarkedPendingSandboxSend}, telling a return main recorded from one that did not happen. */
export function endMarkedPendingSandboxSend(
  id: string,
  marked: MarkedPendingReturn,
  current: () => boolean,
): Promise<LandingReturnEnd> {
  try {
    const send = readPendingSandboxSend(id);
    if (
      send === null ||
      send.userId === null ||
      !Object.hasOwn(send, "landingSource")
    )
      return Promise.resolve("held");
    const before = readUndeliveredSendAt(
      recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id),
    );
    if (before.value === null) return Promise.resolve("held");
    // Before its task is confirmed, a marked send goes back by the landing's
    // own unissued return, to the destination its action names.
    const unconfirmed: MarkedPendingReturn =
      marked.destination === undefined
        ? { ended: null }
        : { ended: null, destination: marked.destination };
    return returnLandingSandboxSend({
      id,
      epicId: send.epicId,
      accountId: send.userId,
      originalText: before.value,
      originalRevision: before.revision,
      current,
      marked: send.epicConfirmed ? marked : unconfirmed,
    });
  } catch {
    return Promise.resolve("held");
  }
}

/**
 * The sandbox a new agent's message stays on once it is back in its task's
 * composer, as that composer's own pick would have it.
 */
export type ReturnedSandboxPick =
  /**
   * Resting, or not created yet: recorded to stage, so the composer's Send
   * wakes or creates it. `clientRequestId` is a create the server may have accepted,
   * kept so that Send names it again rather than billing a second sandbox.
   */
  | ({ readonly kind: "stage" } & ReturnedSandbox)
  /**
   * Awake: recorded, and the task composer's host. `target` names the
   * sandbox; the composer showing the draft decides whether to stage it.
   */
  | {
      readonly kind: "host";
      readonly target: Extract<StagedSandboxTarget, { kind: "existing" }>;
    };

/** Only an unanswered create carries what it was sent with back to Drafts. */
export function returnedDestination(
  pick: ReturnedSandboxPick,
): ReturnedSandbox {
  return {
    target: pick.target,
    clientRequestId: pick.kind === "stage" ? pick.clientRequestId : null,
    ...(pick.kind === "stage" ? stagedCreateOrigin(pick) : {}),
  };
}

/**
 * `returnPendingSandboxSend`, keeping the message on the sandbox it was sent
 * to: the draft that takes it, its task's or its own, records the sandbox
 * (`pick`) and its create key, and the composer showing that draft stages
 * it, so its Send goes there again, never to the composer's default host.
 * A composer that already holds another sandbox the person staged, or
 * another message, keeps it: the message is put in its own draft instead.
 */
export function returnPendingSandboxSendToSandbox(
  id: string,
  pick: ReturnedSandboxPick,
): ReturnedPendingSandboxSend {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  const returned = returnPendingMessage(
    id,
    anotherSandboxStaged(sends[id].epicId, pick),
    returnedDestination(pick),
  );
  // The task draft holds the destination; its composer stages it when shown
  // (`useReturnedSandboxStage`). An awake sandbox is also the host chosen for
  // the task's next bot.
  if (returned.kind === "task" && pick.kind === "host")
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(newBotSurfaceKey(returned.epicId), pick.target.hostId);
  return returned;
}

/**
 * Whether the task's new-agent composer holds a stage the person picked
 * there that is not this send's own sandbox. Only a stage counts: a computer
 * chosen there is beside the message's own sandbox, not in its place. A
 * sandbox not yet created is this send's own only by its create key: the
 * person can pick one with the same name and shape, and that is a new one.
 */
function anotherSandboxStaged(
  epicId: string,
  pick: ReturnedSandboxPick,
): boolean {
  const stage = readStagedSandbox(newConversationSurfaceKey(epicId));
  if (stage === null) return false;
  const { target } = stage;
  if (pick.kind === "host")
    return target.kind !== "existing" || target.hostId !== pick.target.hostId;
  if (pick.target.kind === "existing")
    return (
      target.kind !== "existing" || target.sandboxId !== pick.target.sandboxId
    );
  return (
    pick.clientRequestId === null ||
    stage.clientRequestId !== pick.clientRequestId
  );
}

/** A background Stop leaves an explicit saved draft for its receipt to open. */
export function returnPendingSandboxSendToDraft(
  id: string,
): ReturnedPendingSandboxSend {
  return returnPendingMessage(id, true, null);
}

/**
 * A send withdrawn on its own (its window gone before its task was
 * confirmed, or its task deleted) keeps the sandbox its stage names, and
 * the create's key while that create may have been accepted. With no stage
 * there is nothing to keep.
 */
export function returnPendingSandboxSendOnItsSandbox(
  id: string,
): ReturnedPendingSandboxSend {
  if (!Object.hasOwn(usePendingSandboxSendStore.getState().sends, id))
    return { kind: "none" };
  const stage = readStagedSandbox(pendingSendSurfaceKey(id));
  if (stage === null) return returnPendingSandboxSend(id);
  return returnPendingSandboxSendToSandbox(id, {
    kind: "stage",
    ...stagedSandboxDestination(stage),
  });
}

/**
 * The sandbox a send's stage names, as a draft keeps it: not created yet,
 * the stage itself with the create's key whenever Cancel would keep it (an
 * existing sandbox needs no key); created, that sandbox, to wake (the wake
 * reads the sandbox's own state). A created stage is always named: its
 * create names a blank one first.
 */
export function stagedSandboxDestination(
  stage: StagedSandbox,
): ReturnedSandbox {
  const { createdSandboxId, createdHostId, target } = stage;
  if (createdSandboxId === null || createdHostId === null) {
    const clientRequestId =
      target.kind === "existing" || stagedCreateNeedsFreshKey(stage)
        ? null
        : stage.clientRequestId;
    return {
      target,
      clientRequestId,
      ...(clientRequestId === null ? {} : stagedCreateOrigin(stage)),
    };
  }
  return {
    target: {
      kind: "existing",
      hostId: createdHostId,
      sandboxId: createdSandboxId,
      name: target.name,
      configuration: target.configuration,
      verb: "resume",
    },
    clientRequestId: null,
  };
}

/** `destination`: the sandbox any draft this message lands in keeps. */
function returnPendingMessage(
  id: string,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  const send = sends[id];
  // A guarded source is held until main proves its authoritative absence.
  if (Object.hasOwn(send, "landingSource")) return { kind: "none" };
  // Another observer can see the same rest before the first return saves.
  // Only the recorded intent may finish it, even if its own draft now occupies the slot.
  if (
    !desktopLandingSends() &&
    send.request.kind === "chat" &&
    send.returnRequested !== undefined
  )
    return { kind: "dispatching" };
  const plan = transitionPendingSend(
    pendingSendState(send, "none"),
    "return",
    pendingSandboxSendFacts(id, UNKNOWN_PENDING_SEND_FACTS),
  );
  if (plan.effects.includes("rehydrate"))
    void usePendingSandboxSendStore.persist.rehydrate();
  if (plan.outcome === "denied-claim") return { kind: "dispatching" };
  if (!plan.effects.includes("remove")) return { kind: "none" };
  const { request } = send;
  if (request.kind === "chat")
    return returnPendingChat(send, request, saveInDrafts, destination);
  if (request.kind === "message") {
    void returnBoundMessageOnce(
      id,
      saveInDrafts,
      destination ?? liveSendDestination(send),
    ).catch(() => undefined);
    return { kind: "dispatching" };
  }
  endPendingSandboxSend(id);
  return { kind: "none" };
}

function returnPendingChat(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend {
  const desktopCapture =
    (request.browserAnnotations?.length ?? 0) > 0 && desktopLandingSends();
  // Main can restore its taken draft slot before the renderer fills in the crop.
  // Put the send out of dispatch in durable storage before asking it to do that.
  if (
    desktopCapture &&
    !usePendingSandboxSendStore
      .getState()
      .beginReturn(send.id, saveInDrafts, destination, false)
  )
    return { kind: "none" };
  const returned = restorePendingMessage(
    send,
    request,
    saveInDrafts,
    destination,
  );
  if (returned === null) return { kind: "none" };
  if (returned.kind === "task" && !desktopLandingSends()) return returned;
  if (returned.kind === "task" && desktopCapture) {
    queueCaptureReturn(send, false, destination);
    return returned;
  }
  if (
    returned.kind === "landing-draft" &&
    send.draftDeliveries?.some(({ source }) => source !== undefined)
  ) {
    void flushLandingDraftProjection()
      .then(() => {
        if (!finishDesktopSandboxDraftReturn(send.id, send.userId)) return;
        const record = deferredReturnRecorder(send);
        endPendingSandboxSend(send.id);
        record?.(returned);
      })
      .catch(() => undefined);
    return returned;
  }
  endReturnedSend(send, draftOfReturn(returned));
  return returned;
}

function queueCaptureReturn(
  send: PendingSandboxSend,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): void {
  if (
    usePendingSandboxSendStore
      .getState()
      .beginReturn(send.id, saveInDrafts, destination, false) &&
    send.returnRequested === undefined
  )
    void resumePendingSandboxMessageReturn(send.id).catch(() => undefined);
}

interface PendingReturnHandoff {
  readonly raw: string;
  readonly revision: number;
  readonly accountId: string;
  claimed: boolean;
}

interface PendingReturnOutcome {
  readonly result: ReturnedPendingSandboxSend;
  readonly handoff: PendingReturnHandoff | null;
}

const messageReturnsInFlight = new Map<string, Promise<PendingReturnOutcome>>();

/**
 * Gives a message to an existing chat back. `keepsSandbox`: a draft it
 * lands in, when the chat's composer can't take it, keeps the sandbox the
 * send was on; never after a Stop, nor once the sandbox is gone.
 */
export function returnPendingSandboxMessage(
  id: string,
  saveInDrafts: boolean,
  keepsSandbox: boolean,
): Promise<ReturnedPendingSandboxSend> {
  const { sends } = usePendingSandboxSendStore.getState();
  const destination =
    keepsSandbox && Object.hasOwn(sends, id)
      ? liveSendDestination(sends[id])
      : null;
  return returnBoundMessageOnce(id, saveInDrafts, destination);
}

/**
 * The sandbox a live send is on, as a draft keeps it. None after a Stop, or
 * once the send ended: its sandbox gone, or its task.
 */
function liveSendDestination(send: PendingSandboxSend): ReturnedSandbox | null {
  if (send.stopRequested === true || send.ended === true) return null;
  const stage = readStagedSandbox(pendingSendSurfaceKey(send.id));
  return stage === null ? null : stagedSandboxDestination(stage);
}

/**
 * Finishes a withdrawal recorded earlier (a reload, or a failed draft write)
 * as it was decided: to Drafts or not, and with the sandbox it recorded.
 */
export function resumePendingSandboxMessageReturn(
  id: string,
): Promise<ReturnedPendingSandboxSend> {
  const { sends } = usePendingSandboxSendStore.getState();
  const requested = Object.hasOwn(sends, id)
    ? sends[id].returnRequested
    : undefined;
  if (requested === undefined) return Promise.resolve({ kind: "none" });
  return returnBoundMessageOnce(
    id,
    requested.saveInDrafts,
    requested.destination ?? null,
  );
}

export interface PendingLandingReturnWake {
  readonly raw: string;
  readonly revision: number;
  readonly accountId: string;
  readonly authorityCurrent: () => boolean;
  readonly sourceCurrent: () => boolean;
}

/** Bind an account wake to this exact record, Clear and exclusive reservation. */
export function capturePendingLandingReturnWake(
  id: string,
  accountId: string,
): PendingLandingReturnWake | null {
  try {
    const reservation = capturePendingSandboxSendReservation(id);
    const send = ownValue(usePendingSandboxSendStore.getState().sends, id);
    if (reservation === null || send === undefined || send.userId !== accountId)
      return null;
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      id,
    );
    const initial = readUndeliveredSendAt(key);
    if (
      initial.value === null ||
      pendingLandingReturnRecord(initial.value, id, accountId) === null ||
      !pendingSandboxSendRecordMatches(initial.value, send)
    )
      return null;
    const raw = initial.value;
    const authority = captureRecordedReturnAuthority(
      accountId,
      initial.revision,
    );
    if (authority === null || !authority() || !reservation()) return null;
    const authorityCurrent = (): boolean => authority() && reservation();
    const sourceCurrent = (): boolean => {
      try {
        const live = ownValue(usePendingSandboxSendStore.getState().sends, id);
        if (
          live === undefined ||
          live.userId !== accountId ||
          !authorityCurrent()
        )
          return false;
        const stored = readUndeliveredSendAt(key);
        return (
          stored.revision === initial.revision &&
          stored.value === raw &&
          pendingSandboxSendRecordMatches(raw, live) &&
          usePendingSandboxSendStore.getState().sends[id] === live &&
          authorityCurrent()
        );
      } catch {
        return false;
      }
    };
    return {
      raw,
      revision: initial.revision,
      accountId,
      authorityCurrent,
      sourceCurrent,
    };
  } catch {
    return null;
  }
}

/** A real account-install wake can recheck once after an older return. */
export function resumePendingSandboxMessageReturnAfterCurrent(
  id: string,
  witness: PendingLandingReturnWake,
  stillOwned: () => boolean,
): Promise<ReturnedPendingSandboxSend> {
  if (!stillOwned() || !witness.sourceCurrent())
    return Promise.resolve({ kind: "none" });
  const previous = messageReturnsInFlight.get(id);
  if (previous === undefined)
    return resumeWitnessedPendingLandingReturn(id, witness, stillOwned);
  return previous
    .catch(() => null)
    .then(
      (): Promise<ReturnedPendingSandboxSend> | ReturnedPendingSandboxSend =>
        stillOwned() && witness.sourceCurrent()
          ? resumeWitnessedPendingLandingReturn(id, witness, stillOwned)
          : { kind: "none" },
    );
}

/** Mount can take over only an exact intent whose initiator ended before prepare. */
export function resumePendingSandboxMessageReturnOnMount(
  id: string,
  stillOwned: () => boolean,
): Promise<ReturnedPendingSandboxSend> {
  if (!stillOwned()) return Promise.resolve({ kind: "none" });
  const previous = messageReturnsInFlight.get(id);
  if (previous === undefined) return resumePendingSandboxMessageReturn(id);
  return previous
    .catch(() => null)
    .then(
      (
        outcome,
      ): Promise<ReturnedPendingSandboxSend> | ReturnedPendingSandboxSend => {
        const handoff = outcome?.handoff ?? null;
        if (handoff === null || handoff.claimed || !stillOwned())
          return { kind: "none" };
        const witness = capturePendingLandingReturnWake(id, handoff.accountId);
        if (
          witness === null ||
          witness.raw !== handoff.raw ||
          witness.revision !== handoff.revision ||
          !witness.sourceCurrent() ||
          !stillOwned() ||
          messageReturnsInFlight.has(id)
        )
          return { kind: "none" };
        handoff.claimed = true;
        return resumeWitnessedPendingLandingReturn(id, witness, stillOwned);
      },
    );
}

/** A continuation keeps its own source, lifetime and reservation across the wait. */
function resumeWitnessedPendingLandingReturn(
  id: string,
  witness: PendingLandingReturnWake,
  stillOwned: () => boolean,
): Promise<ReturnedPendingSandboxSend> {
  if (
    messageReturnsInFlight.has(id) ||
    !witness.sourceCurrent() ||
    !stillOwned()
  )
    return Promise.resolve({ kind: "none" });
  const held = holdPendingSandboxSendOwnership(id);
  const waiting = waitPendingSandboxSendReservation(id);
  const operation = waiting.then(
    async (reservation): Promise<ReturnedPendingSandboxSend> => {
      if (
        reservation === null ||
        !reservation() ||
        !witness.sourceCurrent() ||
        !stillOwned()
      )
        return { kind: "none" };
      try {
        const send = ownValue(usePendingSandboxSendStore.getState().sends, id);
        if (
          send === undefined ||
          send.userId !== witness.accountId ||
          !pendingSandboxSendRecordMatches(witness.raw, send) ||
          !reservation() ||
          !witness.sourceCurrent() ||
          !stillOwned()
        )
          return { kind: "none" };
        const result = await finishRecordedPendingLandingReturn({
          id,
          reservationCurrent: () =>
            reservation() && witness.authorityCurrent() && stillOwned(),
          priorCurrent: witness.authorityCurrent,
          expectedRaw: witness.raw,
          expectedRevision: witness.revision,
          expectedSend: send,
        });
        return result === "committed"
          ? {
              kind: "landing-draft",
              draftId: pendingSandboxRecoveryDraftId(id),
            }
          : { kind: "none" };
      } catch {
        return { kind: "none" };
      }
    },
  );
  const returning = operation.then((result): PendingReturnOutcome => ({
    result,
    handoff: null,
  }));
  messageReturnsInFlight.set(id, returning);
  void returning
    .finally(() => {
      if (messageReturnsInFlight.get(id) === returning)
        messageReturnsInFlight.delete(id);
      held.release();
    })
    .catch(() => undefined);
  return returning.then(({ result }) => result);
}

function recordedReturnDestination(id: string): ReturnedSandbox | null {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return null;
  return sends[id].returnRequested?.destination ?? null;
}

/** One async hand-back owns the source until the replacement and its reads settle. */
function returnBoundMessageOnce(
  id: string,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const existing = messageReturnsInFlight.get(id);
  if (existing !== undefined) return existing.then(({ result }) => result);
  const ownership = holdPendingSandboxSendOwnership(id);
  const giveBack = () => {
    const send = readPendingSandboxSend(id);
    const marked = send !== null && Object.hasOwn(send, "landingSource");
    // A marked record goes back only through main; it is never captured here.
    const none = Promise.resolve({ kind: "none" } as const);
    if (send?.request.kind !== "chat")
      return marked ? none : returnBoundMessage(id, saveInDrafts, destination);
    if (!desktopUndeliveredSends() || !landingGiveBackShape(send))
      return marked ? none : returnCapturedChat(id);
    return waitPendingSandboxSendReservation(id).then(async (current) => {
      if (current === null) return { kind: "none" } as const;
      let storedMarked = false;
      try {
        const selected = ownValue(
          usePendingSandboxSendStore.getState().sends,
          id,
        );
        if (selected === undefined || selected.userId === null)
          return { kind: "none" } as const;
        const key = recordMapStorageKey(
          persistKey(STORE_KEYS.pendingSandboxSend),
          id,
        );
        const stored = readUndeliveredSendAt(key);
        const raw = stored.value;
        if (raw !== null) {
          const parsed: unknown = JSON.parse(raw);
          if (!isFieldRecord(parsed)) return { kind: "none" } as const;
          storedMarked = Object.hasOwn(parsed, "landingSource");
        }
        if (
          raw !== null &&
          pendingLandingReturnRecord(raw, id, selected.userId) !== null
        ) {
          return (await finishRecordedPendingLandingReturn({
            id,
            reservationCurrent: current,
            priorCurrent: () => true,
            expectedRaw: raw,
            expectedRevision: stored.revision,
            expectedSend: selected,
          })) === "committed"
            ? ({
                kind: "landing-draft",
                draftId: pendingSandboxRecoveryDraftId(id),
              } as const)
            : ({ kind: "none" } as const);
        }
      } catch {
        return { kind: "none" } as const;
      }
      return marked || storedMarked
        ? ({ kind: "none" } as const)
        : returnCapturedChat(id);
    });
  };
  const operation = ownsPendingSandboxSend(id)
    ? giveBack()
    : ownership.ready.then(
        (
          granted,
        ): Promise<ReturnedPendingSandboxSend> | ReturnedPendingSandboxSend =>
          granted ? giveBack() : { kind: "dispatching" },
      );
  const returning = operation.then((result): PendingReturnOutcome => ({
    result,
    handoff: null,
  }));
  messageReturnsInFlight.set(id, returning);
  void returning
    .finally(() => {
      if (messageReturnsInFlight.get(id) === returning)
        messageReturnsInFlight.delete(id);
      ownership.release();
    })
    .catch(() => undefined);
  return returning.then(({ result }) => result);
}

function boundMessageHostId(send: PendingSandboxSend): string | null {
  if (send.request.kind !== "message") return null;
  const stage =
    readStagedSandbox(pendingSendSurfaceKey(send.id)) ?? send.stopStage;
  return (
    send.request.hostId ??
    send.dispatch?.input.hostId ??
    stage?.createdHostId ??
    (stage?.target.kind === "existing" ? stage.target.hostId : null)
  );
}

function boundReturnCurrent(send: PendingSandboxSend): boolean {
  const facts = pendingSandboxSendFacts(send.id, UNKNOWN_PENDING_SEND_FACTS);
  return facts.current && facts.accountActive && facts.owns;
}

function boundMessageReturnReason(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { readonly kind: "message" }>,
): string {
  const intent = request.worktreeIntent ?? null;
  const key: WorktreeStagingKey = {
    surface: "owner",
    hostId: boundMessageHostId(send),
    epicId: send.epicId,
    ownerKind: "chat",
    ownerId: request.chatId,
  };
  const worktree =
    send.ended === true
      ? { survivors: null, swept: intent, superseded: false }
      : worktreeSweepFor(
          intent,
          (value) => partitionSweptIntent(key, value),
          intent !== null && stagedWorktreeIntentDiffersFrom(key, intent),
        );
  return (
    "Your message wasn't sent." +
    deadSendAccountClauses(
      {
        worktree: { ...worktree, nameWorkspaces: true },
        sentSettings: send.settings,
        currentSettings: null,
        sentAccountContext: null,
        currentAccountContext: null,
        sentDeliveryPolicy: request.deliveryPolicy ?? null,
      },
      false,
    )
  );
}

/** A saved draft remains accessible when the chat or its composer cannot take it. */
function boundMessageNeedsSavedDraft(
  send: PendingSandboxSend,
  saveInDrafts: boolean,
  occupied: boolean,
): boolean {
  return (
    send.ended === true ||
    send.returnRequested?.saveInDrafts === true ||
    saveInDrafts ||
    occupied ||
    useLandingDraftStore
      .getState()
      .drafts.some(
        (draft) => draft.id === pendingSandboxRecoveryDraftId(send.id),
      )
  );
}

interface BoundComposerReturn {
  readonly address: ChatDraftAddress;
  readonly annotations: readonly BrowserAnnotationRecord[];
  readonly qualified: JsonContent;
  readonly alreadyRestored: boolean;
  readonly occupied: boolean;
}

function planBoundComposerReturn(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "message" }>,
  reason: string,
): BoundComposerReturn {
  const drafts = useComposerDraftStore.getState();
  const address = { epicId: send.epicId, chatId: request.chatId };
  const content = send.restoreContent ?? send.content;
  const qualified =
    reason === "Your message wasn't sent."
      ? content
      : appendPromptQualification(content, `Unsent — ${reason}`);
  const annotations = request.browserAnnotations ?? [];
  const current = selectComposerDraft(drafts.drafts, address);
  // Phone returns use a durable identity, not equality with independently typed text.
  const alreadyRestored =
    desktopLandingSends() &&
    send.returnRequested?.saveInDrafts === false &&
    current !== undefined &&
    landingDraftContentFingerprint([
      current.content,
      current.browserAnnotations,
    ]) === landingDraftContentFingerprint([qualified, annotations]);
  const occupied =
    current !== undefined &&
    !alreadyRestored &&
    (contentIsSubmittable(current.content) ||
      current.browserAnnotations.length > 0);
  return { address, qualified, annotations, alreadyRestored, occupied };
}

function phoneComposerReturnPending(
  send: PendingSandboxSend,
  address: ChatDraftAddress,
  draftId: string,
): boolean {
  if (send.returnRequested?.saveInDrafts !== false || send.userId === null)
    return false;
  const visible = selectComposerDraft(
    useComposerDraftStore.getState().drafts,
    address,
  );
  return (
    visible?.draftId === draftId ||
    phoneDraftReturnStatus(send.userId, address, draftId) !== "absent"
  );
}

async function resumePhoneComposerReturn(
  send: PendingSandboxSend,
  draftId: string,
  { address, qualified, annotations, occupied }: BoundComposerReturn,
): Promise<ReturnedPendingSandboxSend> {
  const { userId, id } = send;
  const lifetime = captureDraftOwnerLifetime();
  if (userId === null || lifetime?.owner !== userId) return { kind: "none" };
  const source = pendingSandboxSendRecordText(send);
  const active = () =>
    draftOwnerLifetimeCurrent(lifetime) && phoneReturnCurrent(id, source);
  if (!active()) return { kind: "none" };
  const receipt = () => phoneDraftReturnStatus(userId, address, draftId);
  const visible = () =>
    selectComposerDraft(useComposerDraftStore.getState().drafts, address);
  if (visible()?.draftId !== draftId) {
    const location = receipt();
    if (location === "consumed") {
      // A consumed text receipt cannot prove that a private card landed.
      // Never attach the missing card to a replacement draft.
      if (
        active() &&
        !annotations.some((card) => card.source.kind === "canvas")
      )
        endPendingSandboxSend(id);
      return { kind: "none" };
    }
    if (
      occupied ||
      location === "visible" ||
      location === "conflict" ||
      location === "pending"
    ) {
      await useComposerDraftStore.persist.rehydrate();
    } else {
      installPhoneDraftReturn(draftId, () =>
        restorePhoneComposerDraft(address, draftId, qualified, annotations),
      );
    }
  }
  const completeCanvas = (location: "visible" | "conflict"): boolean => {
    const canvas = annotations.filter(
      (record) => record.source.kind === "canvas",
    );
    if (canvas.length === 0) return true;
    if (
      !saveBoundCanvasAnnotations(lifetime, address, draftId, canvas) ||
      !active()
    )
      return false;
    if (location === "visible") {
      const stored = readWindowCanvasAnnotations()[chatDraftKey(address)] ?? [];
      if (
        !canvas.every((card) =>
          stored.some((saved) => saved.annotationId === card.annotationId),
        )
      )
        return false;
    }
    // A paste still waiting for its hash keeps this draft in the editor
    // even if a sibling occupied the saved slot before the grant.
    if (visible()?.draftId === draftId)
      useComposerDraftStore
        .getState()
        .restoreBrowserAnnotations(address, canvas);
    return active() && receipt() === location;
  };
  const finish = (): ReturnedPendingSandboxSend => {
    if (!active()) return { kind: "none" };
    const location = receipt();
    if (
      (location !== "visible" && location !== "conflict") ||
      !completeCanvas(location)
    )
      return { kind: "none" };
    const restored = visible();
    endPendingSandboxSend(id);
    if (
      readPendingSandboxSend(id) !== null ||
      !draftOwnerLifetimeCurrent(lifetime) ||
      location !== "visible" ||
      restored?.draftId !== draftId ||
      visible() !== restored
    )
      return { kind: "none" };
    const returned = {
      kind: "chat",
      chatId: address.chatId,
      revision: restored.revision,
    } as const;
    recordCancelledSandboxSend(send, returned);
    deferredReturnRecorder(send)?.(returned);
    return returned;
  };
  const saving = pendingPhoneDraftWrite(draftId);
  if (saving === null || (await saving)) return finish();
  finishAfterPhoneSave(draftId, id, lifetime, finish);
  return { kind: "none" };
}

// A refused write releases the original attempt. Retry may finish with
// no mounted driver, so reacquire ownership before rechecking the source.
function finishAfterPhoneSave(
  draftId: string,
  id: string,
  lifetime: DraftOwnerLifetime,
  finish: () => ReturnedPendingSandboxSend,
): void {
  if (!draftOwnerLifetimeCurrent(lifetime)) return;
  afterPhoneDraftSave(draftId, () => {
    if (!draftOwnerLifetimeCurrent(lifetime) || !readPendingSandboxSend(id))
      return;
    const held = holdPendingSandboxSendOwnership(id);
    void held.ready
      .then((granted) => {
        if (granted) finish();
      })
      .finally(held.release)
      .catch(() => undefined);
  });
}

async function returnBoundMessage(
  id: string,
  saveInDrafts: boolean,
  requested: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  const send = sends[id];
  const request = send.request;
  if (request.kind !== "message") return { kind: "none" };
  const reason = boundMessageReturnReason(send, request);
  const plan = planBoundComposerReturn(send, request, reason);
  const phoneId = desktopLandingSends()
    ? null
    : pendingSandboxRecoveryDraftId(`message:${id}`);
  const recovering =
    phoneId !== null && phoneComposerReturnPending(send, plan.address, phoneId);
  const inChat = heldBackInChat(send);
  const toDraft =
    !recovering &&
    (boundMessageNeedsSavedDraft(send, saveInDrafts, plan.occupied) ||
      (inChat &&
        queueEditOpenForChat(
          boundMessageHostId(send),
          send.epicId,
          request.chatId,
        )));
  if (
    !usePendingSandboxSendStore
      .getState()
      .beginReturn(id, toDraft, requested, inChat)
  )
    return { kind: "dispatching" };
  // The decision recorded when the withdrawal began, this one's or an
  // earlier one's: a replay never decides again.
  const destination = recordedReturnDestination(id);
  if (!toDraft && phoneId !== null) {
    const recorded = readPendingSandboxSend(id);
    if (recorded?.returnRequested?.saveInDrafts !== false)
      return { kind: "none" };
    return resumePhoneComposerReturn(recorded, phoneId, plan);
  }
  return completeBoundMessage(send, request, plan, {
    toDraft,
    inChat,
    destination,
    reason,
  });
}

async function completeBoundMessage(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "message" }>,
  plan: BoundComposerReturn,
  {
    toDraft,
    inChat,
    destination,
    reason,
  }: {
    toDraft: boolean;
    inChat: boolean;
    destination: ReturnedSandbox | null;
    reason: string;
  },
): Promise<ReturnedPendingSandboxSend> {
  const { id } = send;
  const { outcome: prepared } = prepareDesktopSandboxDraftReturn(
    id,
    send.userId,
    null,
  );
  if (prepared === "held") return { kind: "none" };
  if (prepared === "cleared") {
    endPendingSandboxSend(id);
    return { kind: "none" };
  }
  let returned: ReturnedPendingSandboxSend;
  if (toDraft && inChat) {
    keepBoundMessageInChat(send, request, prepared === "slot");
    return { kind: "none" };
  }
  if (toDraft) {
    const draftId = await stashPendingMessage(send, destination, {
      content: send.content,
      browserAnnotations: request.browserAnnotations ?? [],
      reason,
    });
    if (draftId === null) return { kind: "none" };
    returned = { kind: "landing-draft", draftId };
  } else {
    const { address, qualified, annotations, alreadyRestored } = plan;
    // For "slot" the desktop's main process has put it back itself.
    if (
      !alreadyRestored &&
      prepared !== "slot" &&
      !giveBackToComposer(address, qualified, annotations)
    )
      return returnBoundMessage(id, true, null);
    const restored = selectComposerDraft(
      useComposerDraftStore.getState().drafts,
      address,
    );
    if (restored === undefined) return { kind: "none" };
    if (
      prepared === "displaced" &&
      !(await saveRestoredComposerDraft(send, composerDraftTakeSource(address)))
    )
      return { kind: "none" };
    returned = {
      kind: "chat",
      chatId: request.chatId,
      revision: restored.revision,
    };
  }
  endPendingSandboxSend(id);
  if (Object.hasOwn(usePendingSandboxSendStore.getState().sends, id))
    return { kind: "none" };
  recordCancelledSandboxSend(send, returned);
  deferredReturnRecorder(send)?.(returned);
  return returned;
}

/**
 * Whether `send` came back for its sandbox's new owner, to a chat still there.
 * A return recorded for Drafts or for the chat is never decided again.
 */
function heldBackInChat(send: PendingSandboxSend): boolean {
  const { returnRequested } = send;
  return (
    send.ended !== true &&
    send.userId !== null &&
    boundMessageHostId(send) !== null &&
    (returnRequested?.inChat === true ||
      (returnRequested?.saveInDrafts !== true &&
        stagedSandboxOwnerChanged(
          readStagedSandbox(pendingSendSurfaceKey(send.id)) ??
            send.stopStage ??
            null,
        )))
  );
}

/**
 * Leaves a message its chat's box can't take in that chat as "Not sent", and
 * ends its send. `alreadyBack`: the desktop's main process has put it back.
 */
function keepBoundMessageInChat(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "message" }>,
  alreadyBack: boolean,
): void {
  const { settings, userId } = send;
  const hostId = boundMessageHostId(send);
  if (alreadyBack) endPendingSandboxSend(send.id);
  if (
    alreadyBack ||
    userId === null ||
    hostId === null ||
    !boundReturnCurrent(send)
  )
    return;
  const messageId = pendingSandboxSendMessageId(send.id);
  const kept = keepHeldBackMessage({
    messageId,
    userId,
    hostId,
    epicId: send.epicId,
    chatId: request.chatId,
    content: send.content,
    restoreContent: send.restoreContent ?? send.content,
    browserAnnotations: request.browserAnnotations ?? [],
    sender: { type: "user", userId },
    settings,
    accountContext: readMessageAccount(settings, hostId),
    sentFromHostId: readLocalHostIdSnapshot(),
    deliveryPolicy: request.deliveryPolicy ?? "auto",
    worktreeIntent: request.worktreeIntent ?? null,
    sentAt: send.createdAt,
  });
  if (!kept) return;
  if (finishDesktopSandboxDraftReturn(send.id, userId))
    endPendingSandboxSend(send.id);
  else dropUnsentMessages([messageId]);
}

async function stashPendingMessage(
  send: PendingSandboxSend,
  destination: ReturnedSandbox | null,
  prompt: {
    readonly content: JsonContent;
    readonly browserAnnotations: readonly BrowserAnnotationRecord[];
    readonly reason: string;
  },
): Promise<string | null> {
  const recoveryId = pendingSandboxRecoveryDraftId(send.id);
  const requireComplete = send.request.kind === "chat";
  const target = draftImageByteTargetForHost(
    send.request.kind === "chat"
      ? newChatBoundHostId(send.epicId)
      : boundMessageHostId(send),
  );
  const outcome = await buildUnrecordedPromptHandoff({
    recovery: {
      draftId: recoveryId,
      settings: send.settings,
      accountFollowsDefault: send.accountFollowsDefault,
      workspace: null,
    },
    ...prompt,
    // `boundMessageReturnReason` is the app's own sentence.
    reasonIsRemovedProfile: false,
    readHashImage: (hash) => resolveDraftImageBytes(hash, target),
    stillCurrent: () => boundReturnCurrent(send),
    returnedSandbox: destination,
    // The pending copy stays until the draft is saved.
    durability: "saved",
    requireComplete,
  });
  // The importer releases a timed-out read's reservation when it settles.
  // Let the pending return retry even if that read never answers.
  if (requireComplete && !outcome.complete) return null;
  // The pending copy and its image roots stay until the reads settle.
  await outcome.readsSettled;
  if (outcome.draftId === null || !boundReturnCurrent(send)) return null;
  await flushLandingDraftProjection();
  if (
    !boundReturnCurrent(send) ||
    !finishDesktopSandboxDraftReturn(send.id, send.userId)
  )
    return null;
  return outcome.draftId;
}

async function saveRestoredComposerDraft(
  send: PendingSandboxSend,
  source: DraftTakeSource | undefined,
): Promise<boolean> {
  return (
    source !== undefined &&
    (await saveRestoredDraft(source)) &&
    boundReturnCurrent(send) &&
    finishDesktopSandboxDraftReturn(send.id, send.userId)
  );
}

async function returnCapturedChat(
  id: string,
): Promise<ReturnedPendingSandboxSend> {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  const send = sends[id];
  if (send.request.kind !== "chat" || !boundReturnCurrent(send))
    return { kind: "none" };
  const { request } = send;
  const records = request.browserAnnotations ?? [];
  const recovery = send.returnRequested;
  if (recovery === undefined) return { kind: "none" };
  const destination = recordedReturnDestination(id);
  if (!desktopLandingSends() && !recovery.saveInDrafts)
    return resumePhoneTaskReturn(send, request, destination);
  if (records.length === 0) return { kind: "none" };
  if (recovery.saveInDrafts)
    return saveCapturedLandingDraft(send, records, destination);

  return resumeDesktopCapture(send, request, records, destination);
}

function resumeDesktopCapture(
  send: PendingSandboxSend,
  request: ChatReturnRequest,
  records: readonly BrowserAnnotationRecord[],
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> | ReturnedPendingSandboxSend {
  const { id } = send;
  const current = readNewConversationAnnotations(send.epicId);
  const alreadyRestored = records.every((record) =>
    current.some((held) => held.annotationId === record.annotationId),
  );
  if (alreadyRestored) return saveCapturedTaskDraft(send, request);
  const restored = restorePendingMessage(send, request, false, destination);
  if (restored?.kind === "task") return saveCapturedTaskDraft(send, request);
  if (restored?.kind === "none") endPendingSandboxSend(id);
  if (
    usePendingSandboxSendStore.getState().sends[id]?.returnRequested
      ?.saveInDrafts === true
  )
    return saveCapturedLandingDraft(send, records, destination);
  return { kind: "none" };
}

type ChatReturnRequest = Extract<PendingSandboxSendRequest, { kind: "chat" }>;

type RecordReturn = (result: ReturnedPendingSandboxSend) => void;

interface DeferredReturnReceipt {
  readonly source: string;
  readonly record: RecordReturn;
}

// A refused save releases the attempt. A fresh decode of this withdrawal
// in the same sign-in must still complete the original UI action.
const deferredReturnReceipts = new WeakMap<
  DraftOwnerLifetime,
  Map<string, DeferredReturnReceipt>
>();

export function afterSandboxReturn(
  id: string,
  returned: ReturnedPendingSandboxSend,
  record: RecordReturn,
): void {
  const source = readPendingSandboxSend(id);
  if (source === null) {
    if (returned.kind !== "none") recordOnceShown(returned, record);
    return;
  }
  // Main can hold either destination until it learns the draft account.
  // A recorded capture withdrawal must keep its action across that wait, and
  // a message to a chat across a draft write that is tried again.
  const queued =
    returned.kind === "none" &&
    source.returnRequested !== undefined &&
    (source.request.kind === "message" ||
      (source.request.kind === "chat" &&
        (source.request.browserAnnotations?.length ?? 0) > 0));
  // A message put away in Drafts leaves its send once that draft is saved.
  if (returned.kind !== "task" && returned.kind !== "landing-draft" && !queued)
    return;
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (lifetime === null || lifetime.owner !== source.userId) return;
  let receipts = deferredReturnReceipts.get(lifetime);
  if (!receipts) {
    receipts = new Map();
    deferredReturnReceipts.set(lifetime, receipts);
  }
  receipts.set(id, { source: pendingSandboxSendRecordText(source), record });
}

/**
 * Main tells the windows of a draft it put back after it has answered. A
 * receipt written before that would name the draft that one replaces here, and
 * dismiss itself as if the message had left.
 */
function recordOnceShown(
  returned: ReturnedPendingSandboxSend,
  record: RecordReturn,
): void {
  if (returned.kind === "task" && typeof returned.draftId === "string")
    onceMainPutBack(returned.epicId, returned.draftId, undefined, () =>
      record(returned),
    );
  else record(returned);
}

/**
 * Runs `then` once the task's New bot draft here is main's `draftId`, with the
 * draft that main's copy replaced. `own` is what this window held before: main
 * can go on in that draft's row, and its copy then has another edit's id.
 */
function onceMainPutBack(
  epicId: string,
  draftId: string,
  own: NewConversationModalDraftPatch | undefined,
  then: (replaced: NewConversationModalDraftPatch | undefined) => void,
): void {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  const owner = lifetime?.owner ?? null;
  // Main can have taken this window's edit into its own row already.
  const ownSlotId = newChatDraftSlotId(owner, epicId, own);
  const draftNow = (): NewConversationModalDraftPatch | undefined =>
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  const shown = (): boolean => {
    const draft = draftNow();
    return (
      draftId === newChatDraftSlotId(owner, epicId, draft) &&
      (ownSlotId !== draftId || own?.draftEditId !== draft?.draftEditId)
    );
  };
  if (shown()) {
    then(draftNow());
    return;
  }
  const stop = useNewConversationModalStore.subscribe((_, before) => {
    const current = draftOwnerLifetimeCurrent(lifetime);
    if (current && !shown()) return;
    stop();
    if (current) then(before.draftPatchesByEpicId[epicId]);
  });
}

function deferredReturnRecorder(send: PendingSandboxSend): RecordReturn | null {
  const lifetime = readDraftOwnerLifetimeSnapshot();
  if (lifetime === null) return null;
  const receipts = deferredReturnReceipts.get(lifetime);
  const receipt = receipts?.get(send.id);
  if (
    !receipts ||
    !receipt ||
    !pendingSandboxSendRecordMatches(receipt.source, send)
  )
    return null;
  return (result) => {
    if (
      receipts.get(send.id) !== receipt ||
      readPendingSandboxSend(send.id) !== null
    )
      return;
    receipts.delete(send.id);
    if (result.kind !== "none" && draftOwnerLifetimeCurrent(lifetime))
      receipt.record(result);
  };
}

function phoneReturnCurrent(id: string, source: string): boolean {
  const live = readPendingSandboxSend(id);
  if (
    !live ||
    !boundReturnCurrent(live) ||
    !pendingSandboxSendRecordMatches(source, live)
  )
    return false;
  try {
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      id,
    );
    return pendingSandboxSendRecordMatches(localStorage.getItem(key), live);
  } catch {
    return false;
  }
}

/** The New bot draft that a browser gives this send's message back in. */
export function returnedNewChatDraftId(sendId: string): string {
  return pendingSandboxRecoveryDraftId(`new-chat:${sendId}`);
}

/** A stable ID on the task row is the receipt for this send, including
 * after a crash or an edit made while waiting for the account grant.
 * Its closed landing fallback has a distinct identity. */
async function resumePhoneTaskReturn(
  send: PendingSandboxSend,
  request: ChatReturnRequest,
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const { id, userId, epicId } = send;
  const lifetime = captureDraftOwnerLifetime();
  if (userId === null || lifetime?.owner !== userId) return { kind: "none" };
  const draftId = returnedNewChatDraftId(id);
  const receipt = () => phoneDraftReturnStatus(userId, epicId, draftId);
  const source = pendingSandboxSendRecordText(send);
  const occupied = await installPhoneReturn(send, request, {
    userId,
    draftId,
    destination,
  });
  const active = () =>
    draftOwnerLifetimeCurrent(lifetime) && phoneReturnCurrent(id, source);
  const finish = (): ReturnedPendingSandboxSend => {
    if (!active()) return { kind: "none" };
    const location = receipt();
    if (location !== "visible" && location !== "conflict")
      return { kind: "none" };
    const record = deferredReturnRecorder(send);
    endReturnedSend(send, { draftId, taskId: epicId });
    if (readPendingSandboxSend(id) !== null) return { kind: "none" };
    // A conflict is safe to retire but does not own the visible editor.
    const visible =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    const result: ReturnedPendingSandboxSend =
      location === "visible" &&
      draftOwnerLifetimeCurrent(lifetime) &&
      visible?.draftId === draftId
        ? {
            kind: "task",
            draftId,
            epicId,
            parentId: request.parentId,
            placement: request.placement,
          }
        : { kind: "none" };
    record?.(result);
    return result;
  };
  const saving = pendingPhoneDraftWrite(draftId);
  if (saving !== null && !(await saving)) {
    finishAfterPhoneSave(draftId, id, lifetime, finish);
    return { kind: "none" };
  }
  // Recovery of an earlier grant can itself install the conflict. Do
  // not start a separate landing return until that receipt is ruled out.
  if (
    occupied &&
    (await requireAccountStorageLock(receipt)) === "absent" &&
    active()
  )
    return preserveOccupiedTask(send, request, destination);
  return finish();
}

async function installPhoneReturn(
  send: PendingSandboxSend,
  request: ChatReturnRequest,
  {
    userId,
    draftId,
    destination,
  }: { userId: string; draftId: string; destination: ReturnedSandbox | null },
): Promise<boolean> {
  const { epicId } = send;
  const current =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];

  const occupied =
    current?.draftId !== draftId &&
    isNewConversationDraftOccupied(current, userId);
  if (current?.draftId === draftId) return false;
  const location = phoneDraftReturnStatus(userId, epicId, draftId);
  if (occupied || location === "visible" || location === "conflict") {
    await useNewConversationModalStore.persist.rehydrate();
  } else {
    const records = request.browserAnnotations ?? [];
    installPhoneDraftReturn(draftId, () =>
      restorePhoneNewChat(epicId, {
        draftId,
        content: send.restoreContent ?? send.content,
        settings: send.settings,
        ...(send.accountFollowsDefault === true
          ? { accountFollowsDefault: true as const }
          : {}),
        picked: current,
        destination: placePickedSince(send, current) ? null : destination,
        captures: records.length ? { userId, records } : undefined,
      }),
    );
  }
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  if (draftPatchesByEpicId[epicId]?.draftId === draftId)
    redrawNewBotBoxes(epicId);
  return occupied;
}

async function preserveOccupiedTask(
  send: PendingSandboxSend,
  request: ChatReturnRequest,
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const records = request.browserAnnotations ?? [];
  if (records.length) {
    if (
      !usePendingSandboxSendStore
        .getState()
        .beginReturn(send.id, true, destination, false)
    )
      return { kind: "none" };
    return saveCapturedLandingDraft(send, records, destination);
  }
  const returned = restoreSavedPendingMessage(send, destination);
  if (returned === null) return { kind: "none" };
  const record = deferredReturnRecorder(send);
  endReturnedSend(send, draftOfReturn(returned));
  record?.(returned);
  return returned;
}

async function saveCapturedTaskDraft(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
): Promise<ReturnedPendingSandboxSend> {
  if (!boundReturnCurrent(send)) return { kind: "none" };
  recordNewChatAuthoredEdit(send.epicId);
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId];
  if (patch === undefined) return { kind: "none" };
  const source = newChatDraftTakeSource(send.epicId, patch);
  const lifetime = captureDraftOwnerLifetime();
  if (
    source === undefined ||
    lifetime === null ||
    lifetime.owner !== send.userId ||
    !(await saveRestoredComposerDraft(send, source)) ||
    !draftOwnerLifetimeCurrent(lifetime)
  )
    return { kind: "none" };
  return finishCapturedReturn(send, {
    kind: "task",
    draftId: source.draftId,
    epicId: send.epicId,
    parentId: request.parentId,
    placement: request.placement,
  });
}

/** beginReturn may redirect this task to a closed draft when its slot
 * became occupied. Carry the original action across later import retries
 * only if the stored intent made exactly that transition. */
function redirectedCapture(
  send: PendingSandboxSend,
): PendingSandboxSend | null {
  if (send.returnRequested?.saveInDrafts) return send;
  const expected = {
    ...send,
    returnRequested: {
      saveInDrafts: true,
      destination: send.returnRequested?.destination ?? null,
    },
  };
  const live = readPendingSandboxSend(send.id);
  if (
    !live ||
    !pendingSandboxSendRecordMatches(
      pendingSandboxSendRecordText(expected),
      live,
    )
  )
    return null;
  const lifetime = readDraftOwnerLifetimeSnapshot();
  const receipts = lifetime && deferredReturnReceipts.get(lifetime);
  const receipt = receipts?.get(send.id);
  if (
    receipts &&
    receipt &&
    pendingSandboxSendRecordMatches(receipt.source, send)
  ) {
    receipts.set(send.id, {
      source: pendingSandboxSendRecordText(live),
      record: receipt.record,
    });
  }
  return live;
}

function capturedDraftPrompt(
  send: PendingSandboxSend,
  records: readonly BrowserAnnotationRecord[],
) {
  let content = send.content;
  let hasCrop = false;
  for (const {
    comment,
    source,
    annotationId,
    imageHash,
    imageFileName,
  } of records) {
    const [title, location] =
      source.kind === "canvas"
        ? [source.artifactTitle, source.boardPath]
        : [source.pageTitle, source.pageUrl];
    const caption = [comment, title === location ? null : title, location]
      .filter(Boolean)
      .join(" — ");
    if (caption !== "") content = appendPromptQualification(content, caption);
    if (imageHash !== null && imageFileName !== null) {
      hasCrop = true;
      content = appendImageAttachmentAtoms(content, [
        {
          id: annotationId,
          hash: imageHash,
          fileName: imageFileName,
          mimeType: captureCropMimeType(imageFileName),
          size: null,
          b64content: null,
        },
      ]);
    }
  }
  return {
    content,
    browserAnnotations: [],
    reason: hasCrop
      ? "Your message wasn't sent. The capture is kept as an image."
      : "Your message wasn't sent.",
  };
}

async function saveCapturedLandingDraft(
  original: PendingSandboxSend,
  records: readonly BrowserAnnotationRecord[],
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const send = redirectedCapture(original);
  if (send === null) return { kind: "none" };
  const { id } = send;
  const { outcome: prepared } = prepareDesktopSandboxDraftReturn(
    id,
    send.userId,
    null,
  );
  if (prepared === "cleared") endPendingSandboxSend(id);
  if (prepared === "held" || prepared === "cleared") return { kind: "none" };
  const admission = landingDraftAdmission(pendingSandboxRecoveryDraftId(id));
  if (admission === "unavailable") return { kind: "none" };
  if (admission === "retired") {
    if (finishDesktopSandboxDraftReturn(id, send.userId))
      endPendingSandboxSend(id);
    return { kind: "none" };
  }
  const lifetime = captureDraftOwnerLifetime();
  const draftId = await stashPendingMessage(
    send,
    destination,
    capturedDraftPrompt(send, records),
  );
  if (draftId === null || !draftOwnerLifetimeCurrent(lifetime))
    return { kind: "none" };
  return finishCapturedReturn(send, { kind: "landing-draft", draftId });
}

function finishCapturedReturn(
  send: PendingSandboxSend,
  returned: Extract<
    ReturnedPendingSandboxSend,
    { kind: "task" | "landing-draft" }
  >,
): ReturnedPendingSandboxSend {
  const live = readPendingSandboxSend(send.id);
  if (
    !live ||
    !pendingSandboxSendRecordMatches(pendingSandboxSendRecordText(send), live)
  )
    return { kind: "none" };
  const record = deferredReturnRecorder(send);
  endReturnedSend(send, draftOfReturn(returned));
  if (readPendingSandboxSend(send.id) !== null) return { kind: "none" };
  if (record) record(returned);
  else if (returned.kind === "landing-draft")
    recordCancelledSandboxSend(send, returned);
  return returned;
}

function captureCropMimeType(fileName: string): string {
  // Canvas capture starts as PNG. Image preparation updates the suffix
  // whenever it re-encodes, and the handoff verifies it against the bytes.
  if (fileName.endsWith(".webp")) return "image/webp";
  if (fileName.endsWith(".jpg")) return "image/jpeg";
  if (fileName.endsWith(".gif")) return "image/gif";
  return "image/png";
}

/** A stable closed draft makes background give-back repeatable across fallback windows. */
function restoreSavedPendingMessage(
  send: PendingSandboxSend,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend | null {
  const draftId = pendingSandboxRecoveryDraftId(send.id);
  const admission = landingDraftAdmission(draftId);
  if (admission === "unavailable") return null;
  if (admission === "retired") return { kind: "none" };
  return installReturnedLandingDraft(draftId, send, destination, send.content);
}

/**
 * A closed start-task draft holding the message, on its sandbox when it has
 * one, and the New task or New factory it was when it came from one.
 */
function installReturnedLandingDraft(
  draftId: string,
  send: PendingSandboxSend,
  destination: ReturnedSandbox | null,
  content: JsonContent,
): ReturnedPendingSandboxSend | null {
  const intro = parseLandingDraftIntro(send.intro);
  useLandingDraftStore.getState().installLandingDraft({
    id: draftId,
    content,
    selection: null,
    lastTouchedAt: Date.now(),
    settings: send.settings,
    ...(send.accountFollowsDefault === true
      ? { accountFollowsDefault: true as const }
      : {}),
    // The task's sandbox started empty: the message named no folder here.
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: destination,
    namedHostId: null,
    ...(send.sandboxSetupFixFile === undefined
      ? {}
      : { sandboxSetupFixFile: send.sandboxSetupFixFile }),
    ...(intro === null ? {} : { intro }),
    ...(send.sandboxSetupOrigin === undefined
      ? {}
      : { sandboxSetupOrigin: send.sandboxSetupOrigin }),
    ...(send.sandboxSetupStage === undefined
      ? {}
      : { sandboxSetupStage: send.sandboxSetupStage }),
    durability: "saved",
  });
  // The message stays with its send until the draft is saved.
  return landingDraftIsSaved(draftId)
    ? { kind: "landing-draft", draftId }
    : null;
}

/** Preserves an occupied task draft by putting this message in its own closed draft. */
function restorePendingMessage(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend | null {
  const toOpening = returnsToOpeningTask(send);
  const saveRecoveryDraft = !toOpening && keptInDrafts(send, saveInDrafts);
  const putAway = saveRecoveryDraft || !canRestoreToNewChat(send);
  const back = prepareReturn(send, putAway);
  if (back.outcome === "held") return null;
  if (back.outcome === "cleared") return { kind: "none" };
  if (toOpening) closeEmptyNewBotBox(send.epicId, send.userId);
  const displaced = displacedFromTaskDraft(
    send,
    request,
    back.outcome,
    putAway,
  );
  if ((putAway || displaced) && request.browserAnnotations?.length) {
    queueCaptureReturn(send, true, destination);
    return null;
  }
  if (putAway || displaced)
    return putMessageAway(send, destination, saveRecoveryDraft || displaced);
  if (!desktopLandingSends()) {
    if (
      !usePendingSandboxSendStore
        .getState()
        .beginReturn(send.id, false, destination, false)
    )
      return null;
    void resumePendingSandboxMessageReturn(send.id).catch(() => undefined);
  } else {
    restorePendingModal(send, request, destination, back);
    redrawNewBotBoxes(send.epicId);
  }
  return {
    kind: "task",
    draftId: back.draftId,
    epicId: send.epicId,
    parentId: request.parentId,
    placement: request.placement,
  };
}

/** Asks main to put the message back into the New bot box, unless it is `putAway`. */
function prepareReturn(
  send: PendingSandboxSend,
  putAway: boolean,
): PreparedSandboxDraftReturn {
  const { id, epicId, userId, draftDeliveries } = send;
  if (putAway) return prepareDesktopSandboxDraftReturn(id, userId, null);
  const sentDraftId = draftDeliveries?.[0]?.draftId ?? null;
  recordNewChatEditsSinceSend(epicId, userId, sentDraftId);
  return prepareDesktopSandboxDraftReturn(id, userId, {
    kind: "new-chat",
    key: epicId,
  });
}

/** `recovery` or an opening finds the message again by the id that comes from its send. */
function putMessageAway(
  send: PendingSandboxSend,
  destination: ReturnedSandbox | null,
  recovery: boolean,
): ReturnedPendingSandboxSend | null {
  if (recovery || readOpeningSend(pendingSandboxSendChatId(send.id)) !== null)
    return restoreSavedPendingMessage(send, destination);
  const draftId = allocateLandingDraftId();
  return installReturnedLandingDraft(draftId, send, destination, send.content);
}

/** With no opening to return to, some messages go to Drafts from any task. */
function keptInDrafts(
  send: PendingSandboxSend,
  saveInDrafts: boolean,
): boolean {
  return (
    send.ended === true ||
    saveInDrafts ||
    send.sandboxSetupFixFile !== undefined
  );
}

function canRestoreToNewChat(send: PendingSandboxSend): boolean {
  const draft =
    useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId];
  return (
    send.epicConfirmed && !isNewConversationDraftOccupied(draft, send.userId)
  );
}

/**
 * Whether newer text holds the task's draft on the desktop. Main answers that
 * for a message it took ("slot" once it has put it back), and any other one is
 * given back here.
 */
function displacedFromTaskDraft(
  send: PendingSandboxSend,
  request: ChatReturnRequest,
  prepared: "ordinary" | "slot" | "displaced",
  putAway: boolean,
): boolean {
  if (prepared !== "ordinary") return prepared === "displaced";
  if (putAway || !desktopLandingSends()) return false;
  const records = request.browserAnnotations ?? [];
  return !giveBackToNewChat(
    send.epicId,
    send.restoreContent ?? send.content,
    send.userId === null || records.length === 0
      ? undefined
      : { userId: send.userId, records },
  );
}

function restorePendingModal(
  send: PendingSandboxSend,
  request: ChatReturnRequest,
  destination: ReturnedSandbox | null,
  back: PreparedSandboxDraftReturn,
): void {
  const message = {
    ...send,
    content: send.restoreContent ?? send.content,
    browserAnnotations: request.browserAnnotations ?? [],
    workspace: null,
  };
  if (back.outcome === "slot") {
    showReturnedNewBotMessage(message, destination, back.draftId);
    return;
  }
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  const own = draftPatchesByEpicId[send.epicId];
  addReturnedChoices(message, destination, own);
}

/** A message that goes back into its task's New bot box, as it was sent. */
export type ReturnedNewBotMessage = Pick<
  PendingSandboxSend,
  | "epicId"
  | "userId"
  | "createdAt"
  | "settings"
  | "accountFollowsDefault"
  | "content"
  | "draftDeliveries"
> & {
  readonly browserAnnotations: readonly BrowserAnnotationRecord[];
  /** The box's own folders at Send, `null` where it showed its host's. */
  readonly workspace: LandingDraftWorkspaceSnapshot | null;
};

/**
 * The desktop's main process put the draft back as it was at Send. That draft
 * has neither the cards, nor settings the person left as they were, nor the
 * sandbox, and it replaces what this window holds once the window hears of it.
 * The message goes in here at once all the same: the first key in a box without
 * it would take its place.
 */
export function showReturnedNewBotMessage(
  message: ReturnedNewBotMessage,
  destination: ReturnedSandbox | null,
  draftId: string | undefined,
): void {
  const { epicId, userId, content, browserAnnotations } = message;
  const modal = useNewConversationModalStore.getState();
  const own = modal.draftPatchesByEpicId[epicId];
  modal.setContent(epicId, content);
  if (userId !== null && browserAnnotations.length > 0)
    setNewConversationAnnotations(epicId, userId, browserAnnotations);
  addReturnedChoices(message, destination, own);
  if (draftId === undefined) return;
  onceMainPutBack(epicId, draftId, own, (replaced) => {
    // What was typed here since is on its way back from main, with the choices.
    // An edit of this copy, which does not have it yet, would take its place.
    if (!jsonValuesEqual(replaced?.content, content)) return;
    addReturnedChoices(message, destination, own);
    recordNewChatAuthoredEdit(epicId);
  });
}

/** Drafts lists the draft by the computer that keeps it, also while the box is closed. */
function addReturnedChoices(
  message: ReturnedNewBotMessage,
  destination: ReturnedSandbox | null,
  own: NewConversationModalDraftPatch | undefined,
): void {
  addMessageChoices(message, destination, own);
  const { epicId, draftDeliveries, workspace } = message;
  const keeper = draftDeliveries?.[0]?.target.hostId ?? null;
  const { draftPatchesByEpicId, setNewChatOwnerHostId, setWorkspace } =
    useNewConversationModalStore.getState();
  const draft = draftPatchesByEpicId[epicId];
  if (
    workspace !== null &&
    (draft?.workspace ?? null) === null &&
    draft?.keptWorkspace === undefined
  )
    setWorkspace(epicId, workspace);
  if (
    (draftPatchesByEpicId[epicId]?.ownerHostId ?? null) === null &&
    keeper !== null
  )
    setNewChatOwnerHostId(epicId, keeper);
}

/**
 * Gives the New bot draft a returned message's settings and sandbox, each only
 * where the person has not picked another in that box since the Send. `own` is
 * what the box held before the message.
 */
export function addMessageChoices(
  message: Pick<
    PendingSandboxSend,
    "epicId" | "createdAt" | "settings" | "accountFollowsDefault"
  >,
  destination: ReturnedSandbox | null,
  own: NewConversationModalDraftPatch | undefined,
): void {
  const { epicId, settings } = message;
  const modal = useNewConversationModalStore.getState();
  if ((modal.draftPatchesByEpicId[epicId]?.settings ?? null) === null) {
    modal.setSettings(epicId, settings);
    if (message.accountFollowsDefault === true)
      modal.setAccountFollowsDefault(epicId, true);
  }
  modal.clearSelection(epicId);
  if (!placePickedSince(message, own))
    modal.setReturnedSandbox(epicId, destination);
}

/**
 * Whether the person chose where the task's next bot goes since the message
 * was sent. Only the box's own draft tells of a pick made in another window or
 * before a reload.
 */
function placePickedSince(
  message: Pick<PendingSandboxSend, "epicId" | "createdAt">,
  own: NewConversationModalDraftPatch | undefined,
): boolean {
  return (
    own?.placedHost?.chosenBy === "person" ||
    placementPickedSince(
      newConversationSurfaceKey(message.epicId),
      message.createdAt,
    )
  );
}

/**
 * The run settings of the agent the person picked, as the toolbar holds them.
 * The toolbar shows the first runnable agent in place of one this host cannot
 * run (`presentedHarnessSelection`), but a send to a sandbox runs there, not
 * here: it carries the person's own pick, and the sandbox says whether that
 * agent can run.
 */
export function pickedRunSettings(
  toolbar: Pick<
    ComposerToolbarState,
    | "values"
    | "selection"
    | "permission"
    | "reasoning"
    | "serviceTier"
    | "ultracode"
  >,
): ChatRunSettings {
  const picked = toolbar.values.selection;
  const shown = toolbar.selection.harnessId === picked.harnessId;
  return buildChatRunSettings({
    // A pick with no model yet takes the model shown for the same agent.
    selection:
      shown && picked.modelSlug.length === 0 ? toolbar.selection : picked,
    permission: shown ? toolbar.permission : toolbar.values.permission,
    reasoning: shown ? toolbar.reasoning : toolbar.values.reasoning,
    serviceTier: shown ? toolbar.serviceTier : toolbar.values.serviceTier,
    ultracode: shown ? toolbar.ultracode : toolbar.values.ultracode,
  });
}
