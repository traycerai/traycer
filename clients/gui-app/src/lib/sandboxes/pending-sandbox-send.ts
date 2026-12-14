import {
  appendPromptQualification,
  buildUnrecordedPromptHandoff,
} from "@/lib/drafts/unrecorded-prompt-handoff";
import { getDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { isMobileApp } from "@/lib/mobile-app";
import {
  nativeWindowId,
  persistWindowCanvasAnnotations,
} from "@/stores/composer/composer-canvas-persistence";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { newChatBoundHostId } from "@/lib/drafts/draft-mirror-coordinator";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import {
  deadSendAccountClauses,
  worktreeSweepFor,
} from "@/stores/chats/chat-queue-reconciler";
import {
  partitionSweptIntent,
  stagedWorktreeIntentDiffersFrom,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import { recordCancelledSandboxSend } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import {
  composerDraftTakeSource,
  installReturnedComposerDraft,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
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
  stagedHandoffKey,
  stagedCreateNeedsFreshKey,
  stagedSandboxMoveInFlight,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  pendingSendSurfaceKey,
  pendingSandboxSendFacts,
  pendingSandboxSendPublished,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendRequest,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  desktopLandingSends,
  finishDesktopSandboxDraftReturn,
  prepareDesktopSandboxDraftReturn,
  reserveDesktopSandboxDraft,
} from "@/lib/persist/landing-sends-port";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { reserveRecordMapEntry } from "@/lib/persist/record-map-storage";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  notifySandboxDraftSaveFailed,
  sandboxStorageReady,
  saveSandboxDraft,
} from "@/lib/sandboxes/pending-stage-storage";
import {
  isNewConversationDraftOccupied,
  newChatDraftTakeSource,
  readNewConversationAnnotations,
  recordNewChatAuthoredEdit,
  setNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  flushLandingDraftProjection,
  useLandingDraftStore,
  withLandingDraftWrite,
} from "@/stores/home/landing-draft-store";
import { parseLandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import {
  draftTakeRecordKey,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { saveDurableDeviceEdit } from "@/lib/persist/preference-storage";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  landingDraftContentFingerprint,
  parseMirroredDraftRow,
  serializeUnstampedMirroredDraft,
} from "@traycer-clients/shared/landing-send-operations";
import { landingDraftAdmission } from "@/lib/drafts/landing-draft-retirement";
import type { ReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { isOpencodeFamilyHarness } from "@/lib/chat/opencode-line";
import type { ComposerToolbarState } from "@/stores/composer/composer-toolbar-store";
import {
  reservePendingSandboxSendOwnership,
  ownsPendingSandboxSend,
  holdPendingSandboxSendOwnership,
  markPendingSandboxSendHanded,
  forgetPendingSandboxSendHanded,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
export { pendingSandboxSendHandedHere } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";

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
/** The id of the agent a send creates, the same on every retry and reload. */
export function pendingSandboxSendChatId(sendId: string): string {
  return uuidv5(`pending-sandbox-send:${sendId}:chat`, uuidv5.URL);
}

export interface PendingSandboxSendInput {
  /** The surface whose stage the send takes. */
  readonly fromSurfaceKey: string;
  readonly epicId: string;
  readonly request: PendingSandboxSendRequest;
  readonly content: JsonContent;
  readonly draftDeliveries?: PendingSandboxSend["draftDeliveries"];
  readonly sandboxSetupFixFile?: PendingSandboxSend["sandboxSetupFixFile"];
  /** As {@link PendingSandboxSend.intro}. */
  readonly intro?: PendingSandboxSend["intro"];
  readonly sandboxSetupOrigin?: PendingSandboxSend["sandboxSetupOrigin"];
  readonly sandboxSetupStage?: PendingSandboxSend["sandboxSetupStage"];
  readonly text: string;
  /** The person's pick, captured as it stands: never re-resolved on the sandbox. */
  readonly settings: ChatRunSettings;
  /** Whether the task already exists (`PendingSandboxSend.epicConfirmed`). */
  readonly epicConfirmed: boolean;
  readonly now: number;
}

function sandboxDraftSource(
  input: PendingSandboxSendInput,
  id: string,
): Pick<
  PendingSandboxSend,
  | "draftDeliveries"
  | "sandboxSetupFixFile"
  | "intro"
  | "sandboxSetupOrigin"
  | "sandboxSetupStage"
> {
  const {
    draftDeliveries,
    sandboxSetupFixFile,
    intro,
    sandboxSetupOrigin,
    sandboxSetupStage,
  } = input;
  return {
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

function pendingPayload(input: PendingSandboxSendInput): PendingSandboxSend {
  const id = uuidv4();
  return {
    id,
    userId: useAuthStore.getState().profile?.userId ?? null,
    epicId: input.epicId,
    request: input.request,
    content: input.content,
    ...sandboxDraftSource(input, id),
    text: input.text,
    settings: input.settings,
    createdAt: input.now,
    epicConfirmed: input.epicConfirmed,
    delivery: null,
    dispatch: null,
  };
}

function handoffPatch(send: PendingSandboxSend, clientRequestId: string) {
  return {
    clientRequestId,
    ownerId: null,
    sendTaken: true,
    openTerminal: send.request.kind === "terminal",
  };
}

/** A send that could not be saved stays with its composer. */
function notifySendNotSaved(kind: PendingSandboxSendRequest["kind"]): void {
  if (!desktopUndeliveredSends()) {
    notifySandboxDraftSaveFailed();
    return;
  }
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

function handoffStoresReady(kind: PendingSandboxSendRequest["kind"]): boolean {
  if (
    sandboxStorageReady(useStagedSandboxStore.persist) &&
    sandboxStorageReady(usePendingSandboxSendStore.persist)
  )
    return true;
  notifySendNotSaved(kind);
  return false;
}

/** Task attachment changes the cloud even if the handoff fails. Both
 * records must fit before attachment without starting a driver. */
export function reserveSandboxAttachment(input: PendingSandboxSendInput): {
  readonly hand: () => string | null;
  readonly release: () => void;
} | null {
  if (!handoffStoresReady(input.request.kind)) return null;
  const stage = readStagedSandbox(input.fromSurfaceKey);
  if (
    stage === null ||
    stage.phase === "handoff" ||
    stagedSandboxMoveInFlight(input.fromSurfaceKey)
  )
    return null;
  const send = pendingPayload(input);
  const held: Array<() => void> = [];
  const release = (): void => {
    for (const remove of held) {
      try {
        remove();
      } catch {
        // A reservation that cannot be removed remains inert.
      }
    }
  };
  if (!desktopUndeliveredSends()) {
    try {
      const id = stagedHandoffKey(stage, send.id);
      held.push(
        reserveRecordMapEntry(
          persistKey(STORE_KEYS.stagedSandboxSend),
          "bySurface",
          pendingSendSurfaceKey(send.id),
          {
            ...stage,
            userId: send.userId,
            ...handoffPatch(send, id),
          },
        ),
      );
      held.push(
        reserveRecordMapEntry(
          persistKey(STORE_KEYS.pendingSandboxSend),
          "sends",
          send.id,
          {
            ...send,
            content: stripBase64ImageNodes(send.content),
          },
        ),
      );
    } catch {
      release();
      notifySandboxDraftSaveFailed();
      return null;
    }
  }
  return {
    hand: () => publishPendingSend(input.fromSurfaceKey, send),
    release,
  };
}

/** Publish the stage before the task takes the send and its create key. */
export function handPendingSandboxSend(
  input: PendingSandboxSendInput,
): string | null {
  return publishPendingSend(input.fromSurfaceKey, pendingPayload(input));
}

function publishPendingSend(
  fromSurfaceKey: string,
  send: PendingSandboxSend,
): string | null {
  if (!handoffStoresReady(send.request.kind)) return null;
  const stage = readStagedSandbox(fromSurfaceKey);
  if (
    stage === null ||
    stage.phase === "handoff" ||
    stagedSandboxMoveInFlight(fromSurfaceKey)
  )
    return null;
  const { id, userId } = send;
  const surfaceKey = pendingSendSurfaceKey(id);
  const ownership = reservePendingSandboxSendOwnership(id);
  markPendingSandboxSendHanded(id);
  const store = useStagedSandboxStore.getState();
  const clientRequestId = stagedHandoffKey(stage, id);
  let transfer: {
    readonly restore: () => void;
    readonly complete: () => void;
  } | null = null;
  // A send that wasn't saved stays with its composer. Either store can
  // refuse the rollback after it has already restored its in-memory copy.
  const abandon = (): null => {
    try {
      usePendingSandboxSendStore.setState((state) => {
        if (!Object.hasOwn(state.sends, id)) return state;
        const sends = { ...state.sends };
        delete sends[id];
        return { sends };
      });
    } catch {
      // The send is gone from memory.
    }
    transfer?.restore();
    forgetPendingSandboxSendHanded(id);
    ownership.release();
    notifySendNotSaved(send.request.kind);
    return null;
  };
  try {
    transfer = handOverStagedSandbox(fromSurfaceKey, surfaceKey, userId);
    // Publish the stage first: a different window must never see a send with
    // its stage missing, nor mint a different sandbox create key for it.
    store.report(surfaceKey, handoffPatch(send, clientRequestId));
    if (!stagedCreateKeySaved(surfaceKey, clientRequestId)) return abandon();
    usePendingSandboxSendStore.getState().add(send);
    if (!pendingSandboxSendPublished(send)) return abandon();
  } catch {
    return abandon();
  }
  // A mirrored draft stays in its slot until the queue owns the message.
  if (
    !reserveDesktopSandboxDraft(id, send.epicId, userId, send.draftDeliveries)
  )
    return abandon();
  try {
    transfer.complete();
  } catch {
    // The pending send already owns the saved key and the message.
  }
  return id;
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

/** Ends an undispatched send; a host request already sent remains accountable. */
export function endPendingSandboxSend(id: string): void {
  if (!canWithdrawPendingSandboxSend(id)) return;
  removePendingSandboxSend(id);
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
  /** Storage refused the withdrawal. The queue still owns the message. */
  | { readonly kind: "return-refused" }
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
      readonly epicId: string;
      readonly parentId: string | null;
      readonly placement: ExplicitTilePlacement | null;
    };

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
  return returnPendingSandboxSendWithDestination(id, false, null);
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
  | {
      readonly kind: "stage";
      readonly target: StagedSandboxTarget;
      readonly clientRequestId: string | null;
    }
  /**
   * Awake: recorded, and the task composer's host. `target` names the
   * sandbox; the composer showing the draft decides whether to stage it.
   */
  | {
      readonly kind: "host";
      readonly target: Extract<StagedSandboxTarget, { kind: "existing" }>;
    };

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
  const returned = returnPendingSandboxSendWithDestination(
    id,
    anotherSandboxStaged(sends[id].epicId, pick),
    {
      target: pick.target,
      clientRequestId: pick.kind === "stage" ? pick.clientRequestId : null,
    },
  );
  // The task draft holds the destination; its composer stages it when shown
  // (`useReturnedSandboxStage`). An awake sandbox is also the composer's
  // host, as every create there records.
  if (returned.kind === "task" && pick.kind === "host")
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(
        newConversationSurfaceKey(returned.epicId),
        pick.target.hostId,
      );
  return returned;
}

/**
 * Whether the task's new-agent composer holds a stage the person picked
 * there that is not this send's own sandbox. Only a stage counts: the
 * composer's host pin is also recorded by every ordinary create, so it says
 * where the last agent went, not what the person chose for the next one. A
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
  return returnPendingSandboxSendWithDestination(id, true, null);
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
  if (createdSandboxId === null || createdHostId === null)
    return {
      target,
      clientRequestId:
        target.kind === "existing" || stagedCreateNeedsFreshKey(stage)
          ? null
          : stage.clientRequestId,
    };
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
export function returnPendingSandboxSendWithDestination(
  id: string,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  const send = sends[id];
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

// A browser can duplicate a tab's session storage, so it cannot prove which
// composer owns a returned canvas. Only the installed shells can restore it.
function browserReturnGoesToDrafts(
  request: PendingSandboxSendRequest,
): boolean {
  return (
    (request.kind === "message" || request.kind === "chat") &&
    request.browserAnnotations?.some(
      (record) => record.source.kind === "canvas",
    ) === true &&
    !isMobileApp() &&
    getDesktopEpicOwnershipBridge() === null &&
    nativeWindowId() === null
  );
}

function returnPendingChat(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend {
  if (browserReturnGoesToDrafts(request))
    return queueCaptureReturn(send, true, destination);
  const desktopCapture =
    (request.browserAnnotations?.length ?? 0) > 0 && desktopLandingSends();
  // Main can restore its taken draft slot before the renderer fills in the crop.
  // Put the send out of dispatch in durable storage before asking it to do that.
  if (
    desktopCapture &&
    !usePendingSandboxSendStore
      .getState()
      .beginReturn(send.id, saveInDrafts, destination)
  )
    return failedWithdrawal(send.id);
  const returned = restoreChatDraft(send, request, saveInDrafts, destination);
  if (returned === null) return { kind: "none" };
  if (returned.kind === "return-refused" || returned.kind === "dispatching")
    return returned;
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
        if (finishDesktopSandboxDraftReturn(send.id, send.userId))
          endPendingSandboxSend(send.id);
      })
      .catch(() => undefined);
    return returned;
  }
  endPendingSandboxSend(send.id);
  return returned;
}

function restoreChatDraft(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend | null {
  const modal = useNewConversationModalStore.getState();
  const landing = useLandingDraftStore.getState();
  let returned: ReturnedPendingSandboxSend | null;
  try {
    returned = restorePendingMessage(send, request, saveInDrafts, destination);
    if (
      returned?.kind === "task" &&
      !saveSandboxDraft(
        useNewConversationModalStore.getState(),
        useNewConversationModalStore.persist,
        { epicId: send.epicId },
        "return",
      )
    )
      returned = { kind: "return-refused" };
    if (
      returned?.kind === "landing-draft" &&
      !returnedLandingDraftSaved(returned.draftId)
    )
      returned = { kind: "return-refused" };
  } catch (error) {
    if (desktopUndeliveredSends()) throw error;
    returned = { kind: "return-refused" };
  }
  if (returned?.kind === "return-refused") {
    // Both stores publish in memory before their synchronous write. Keep
    // an unsaved copy from occupying the destination of the next attempt.
    try {
      if (modal !== useNewConversationModalStore.getState())
        useNewConversationModalStore.setState(modal);
      if (landing !== useLandingDraftStore.getState())
        useLandingDraftStore.setState(landing);
    } catch {
      // The queue still owns the message.
    }
  }
  return returned;
}

function failedWithdrawal(id: string): ReturnedPendingSandboxSend {
  return canWithdrawPendingSandboxSend(id)
    ? { kind: "return-refused" }
    : { kind: "dispatching" };
}

function queueCaptureReturn(
  send: PendingSandboxSend,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend {
  if (
    !usePendingSandboxSendStore
      .getState()
      .beginReturn(send.id, saveInDrafts, destination)
  )
    return failedWithdrawal(send.id);
  if (send.returnRequested === undefined)
    void resumePendingSandboxMessageReturn(send.id).catch(() => undefined);
  return { kind: "dispatching" };
}

const messageReturnsInFlight = new Map<
  string,
  Promise<ReturnedPendingSandboxSend>
>();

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
  if (existing !== undefined) return existing;
  const ownership = holdPendingSandboxSendOwnership(id);
  const giveBack = () =>
    usePendingSandboxSendStore.getState().sends[id]?.request.kind === "chat"
      ? returnCapturedChat(id)
      : returnBoundMessage(id, saveInDrafts, destination);
  const returning = ownsPendingSandboxSend(id)
    ? giveBack()
    : ownership.ready.then(
        (
          granted,
        ): Promise<ReturnedPendingSandboxSend> | ReturnedPendingSandboxSend =>
          granted ? giveBack() : { kind: "dispatching" },
      );
  messageReturnsInFlight.set(id, returning);
  void returning
    .finally(() => {
      if (messageReturnsInFlight.get(id) === returning)
        messageReturnsInFlight.delete(id);
      ownership.release();
    })
    .catch(() => undefined);
  return returning;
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
    browserReturnGoesToDrafts(send.request) ||
    saveInDrafts ||
    occupied ||
    useLandingDraftStore
      .getState()
      .drafts.some(
        (draft) => draft.id === pendingSandboxRecoveryDraftId(send.id),
      )
  );
}

function planBoundComposerReturn(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "message" }>,
  reason: string,
) {
  const drafts = useComposerDraftStore.getState();
  const address = { epicId: send.epicId, chatId: request.chatId };
  const content = request.restoreContent ?? send.content;
  const qualified =
    reason === "Your message wasn't sent."
      ? content
      : appendPromptQualification(content, `Unsent — ${reason}`);
  const annotations = request.browserAnnotations ?? [];
  const current = selectComposerDraft(drafts.drafts, address);
  // The composer may have reached disk before the take could retire.
  const alreadyRestored =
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
  // The phone keeps canvas cards in a record of their own, which must be
  // saved with the composer for the return to count as saved.
  const canvasSaved = (): boolean =>
    !isMobileApp() ||
    !annotations.some((record) => record.source.kind === "canvas") ||
    persistWindowCanvasAnnotations(useComposerDraftStore.getState().drafts);
  const restore = (): boolean => {
    try {
      if (
        !alreadyRestored &&
        !installReturnedComposerDraft(address, qualified, annotations)
      )
        return false;
      if (
        saveSandboxDraft(
          useComposerDraftStore.getState(),
          useComposerDraftStore.persist,
          { chatKey: chatDraftKey(address) },
          "return",
        ) &&
        canvasSaved()
      )
        return true;
    } catch {
      // A thrown write and a failed read-back leave the send in the queue.
    }
    if (!alreadyRestored) {
      try {
        useComposerDraftStore.setState({ drafts: drafts.drafts });
      } catch {
        // Zustand restores the visible composer before writing storage.
      }
    }
    return false;
  };
  return { address, occupied, restore };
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
  const toDraft = boundMessageNeedsSavedDraft(
    send,
    saveInDrafts,
    plan.occupied,
  );
  if (
    !usePendingSandboxSendStore.getState().beginReturn(id, toDraft, requested)
  )
    return failedWithdrawal(id);
  // The decision recorded when the withdrawal began, this one's or an
  // earlier one's: a replay never decides again.
  const destination = recordedReturnDestination(id);
  const prepared = prepareDesktopSandboxDraftReturn(id, send.userId, null);
  if (prepared === "held") return { kind: "none" };
  if (prepared === "cleared") {
    endPendingSandboxSend(id);
    return { kind: "none" };
  }
  let returned: ReturnedPendingSandboxSend;
  if (toDraft) {
    const draftId = await stashPendingMessage(send, destination, {
      content: request.restoreContent ?? send.content,
      browserAnnotations: request.browserAnnotations ?? [],
      reason,
    });
    if (draftId === null) return { kind: "none" };
    returned = { kind: "landing-draft", draftId };
  } else {
    const { address } = plan;
    if (!plan.restore()) return { kind: "return-refused" };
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
  return returned;
}

function returnedLandingDraftSaved(draftId: string): boolean {
  return withLandingDraftWrite(draftId, () =>
    saveSandboxDraft(
      useLandingDraftStore.getState(),
      useLandingDraftStore.persist,
      { landingDraftId: draftId },
      "return",
    ),
  );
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
  const admission = landingDraftAdmission(recoveryId);
  if (admission === "unavailable") return null;
  if (admission === "retired") {
    if (finishDesktopSandboxDraftReturn(send.id, send.userId))
      endPendingSandboxSend(send.id);
    return null;
  }
  const whole = prompt.browserAnnotations.length > 0;
  const requireComplete = whole || send.request.kind === "chat";
  const target = draftImageByteTargetForHost(
    send.request.kind === "chat"
      ? newChatBoundHostId(send.epicId)
      : boundMessageHostId(send),
  );
  const outcome = await buildUnrecordedPromptHandoff({
    recovery: {
      draftId: recoveryId,
      settings: send.settings,
    },
    ...(whole ? { wholeDraftOwnerId: send.userId } : {}),
    ...prompt,
    // `boundMessageReturnReason` is the app's own sentence.
    reasonIsRemovedProfile: false,
    readHashImage: async (hash) => {
      const bytes = await resolveDraftImageBytes(hash, target);
      if (!whole) return bytes;
      if (bytes !== null)
        return (await sha256Hex(bytes)) === hash ? bytes : null;
      const images =
        send.request.kind === "message"
          ? collectImageAtoms(send.content).map((atom) => atom.b64content)
          : (send.returnImageBytes ?? []);
      for (const image of images) {
        if (image === null) continue;
        const inline = base64ToBytes(image);
        if (inline !== null && (await sha256Hex(inline)) === hash)
          return inline;
      }
      return null;
    },
    stillCurrent: () => boundReturnCurrent(send),
    returnedSandbox: destination,
    // The pending copy stays until the draft is saved.
    durability: "saved",
    requireComplete,
  });
  // The importer releases a timed-out read's reservation when it settles.
  // Let the pending return retry even if that read never answers.
  if (requireComplete && !outcome.complete) {
    // Only once the late reads brought every image; a miss ends the retries
    // for this return until the person acts again.
    void outcome.lateImport
      ?.then(async (brought) => {
        if (!brought) return;
        await messageReturnsInFlight.get(send.id);
        await resumePendingSandboxMessageReturn(send.id);
      })
      .catch(() => undefined);
    return null;
  }
  // The pending copy and its image roots stay until the reads settle.
  await outcome.readsSettled;
  if (
    outcome.draftId === null ||
    !boundReturnCurrent(send) ||
    !returnedLandingDraftSaved(outcome.draftId)
  )
    return null;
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
  if (source === undefined) return false;
  const field =
    source.address.kind === "new-chat" ? "draftPatchesByEpicId" : "drafts";
  const canvas = returnedCanvasWrite(send, source);
  const saved = await saveDurableDeviceEdit(
    draftTakeRecordKey(source.address),
    {
      version: CURRENT_PERSIST_VERSION,
      fields: [
        {
          kind: "set",
          path: [field, source.address.key],
          value: source.row,
        },
        ...(canvas === null ? [] : [canvas]),
      ],
    },
    source.clearRevision,
  );
  const value = saved?.value;
  const state = isFieldRecord(value) ? value.state : null;
  const drafts = isFieldRecord(state) ? state[field] : null;
  if (!isFieldRecord(drafts)) return false;
  if (
    canvas !== null &&
    (!isFieldRecord(state) || !canvasWriteStored(state.canvasByWindow, canvas))
  )
    return false;
  const stored = drafts[source.address.key];
  return (
    restoredDraftWasSaved(source, stored) &&
    boundReturnCurrent(send) &&
    finishDesktopSandboxDraftReturn(send.id, send.userId)
  );
}

// Desktop saves a chat row without canvas records. Include this window's
// entry in the same durable edit before retiring the pending message.
function returnedCanvasWrite(
  send: PendingSandboxSend,
  source: DraftTakeSource,
) {
  const windowId = nativeWindowId();
  if (
    source.address.kind !== "chat-composer" ||
    windowId === null ||
    send.request.kind !== "message"
  )
    return null;
  const canvas = send.request.browserAnnotations?.filter(
    (record) => record.source.kind === "canvas",
  );
  if (!canvas?.length) return null;
  return {
    kind: "set",
    path: ["canvasByWindow", windowId, source.address.key],
    value: JSON.stringify(canvas),
  } as const;
}

function canvasWriteStored(
  windows: unknown,
  write: { readonly path: readonly string[]; readonly value: string },
): boolean {
  const entries = isFieldRecord(windows) ? windows[write.path[1]] : null;
  return isFieldRecord(entries) && entries[write.path[2]] === write.value;
}

function restoredDraftWasSaved(
  source: DraftTakeSource,
  stored: unknown,
): boolean {
  if (source.address.kind === "new-chat") {
    // Main can move an authored edit onto the restored slot's new draft ID.
    const row = parseMirroredDraftRow(stored);
    return (
      source.observedEditId !== null &&
      row?.draftId === source.draftId &&
      row.draftEditId === source.observedEditId
    );
  }
  const expected = serializeUnstampedMirroredDraft(source.row);
  return (
    expected !== null && serializeUnstampedMirroredDraft(stored) === expected
  );
}

/** The saved recovery draft remains addressable after its pending record is removed. */
export function pendingSandboxRecoveryDraftId(id: string): string {
  return uuidv5(`pending-sandbox-send:${id}:recovered`, uuidv5.URL);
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
  const records = request.browserAnnotations;
  const recovery = send.returnRequested;
  if (!records?.length || recovery === undefined) return { kind: "none" };
  const destination = recordedReturnDestination(id);
  if (capturedDraftRequired(send))
    return saveCapturedLandingDraft(send, records, destination);

  if (capturedTaskRestored(send.epicId, records))
    return saveCapturedTaskDraft(send, request);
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

function capturedDraftRequired(send: PendingSandboxSend): boolean {
  return (
    send.returnRequested?.saveInDrafts === true ||
    browserReturnGoesToDrafts(send.request)
  );
}

function capturedTaskRestored(
  epicId: string,
  records: readonly BrowserAnnotationRecord[],
): boolean {
  const current = readNewConversationAnnotations(epicId);
  return records.every((record) =>
    current.some((held) => held.annotationId === record.annotationId),
  );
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
  if (
    !(await saveRestoredComposerDraft(
      send,
      newChatDraftTakeSource(send.epicId, patch),
    ))
  )
    return { kind: "none" };
  endPendingSandboxSend(send.id);
  return {
    kind: "task",
    epicId: send.epicId,
    parentId: request.parentId,
    placement: request.placement,
  };
}

async function saveCapturedLandingDraft(
  send: PendingSandboxSend,
  records: readonly BrowserAnnotationRecord[],
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const { id } = send;
  const prepared = prepareDesktopSandboxDraftReturn(id, send.userId, null);
  if (prepared === "cleared") endPendingSandboxSend(id);
  if (prepared === "held" || prepared === "cleared") return { kind: "none" };
  const draftId = await stashPendingMessage(send, destination, {
    content: send.content,
    browserAnnotations: records,
    reason: "Your message wasn't sent.",
  });
  if (draftId === null) return { kind: "none" };
  endPendingSandboxSend(id);
  const returned = { kind: "landing-draft", draftId } as const;
  recordCancelledSandboxSend(send, returned);
  return returned;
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
  installReturnedLandingDraft(draftId, send, destination);
  return { kind: "landing-draft", draftId };
}

/**
 * A closed start-task draft holding the message, on its sandbox when it has
 * one, and the New task or New factory it was when it came from one.
 */
function installReturnedLandingDraft(
  draftId: string,
  send: PendingSandboxSend,
  destination: ReturnedSandbox | null,
): void {
  const intro = parseLandingDraftIntro(send.intro);
  withLandingDraftWrite(draftId, () =>
    useLandingDraftStore.getState().installLandingDraft({
      id: draftId,
      content: send.content,
      selection: null,
      lastTouchedAt: Date.now(),
      settings: send.settings,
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
    }),
  );
}

/** Preserves an occupied task draft by putting this message in its own closed draft. */
function restorePendingMessage(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
): ReturnedPendingSandboxSend | null {
  const saveRecoveryDraft =
    send.ended === true ||
    saveInDrafts ||
    send.sandboxSetupFixFile !== undefined;
  const putAway = saveRecoveryDraft || !canRestoreToNewChat(send);
  const prepared = prepareDesktopSandboxDraftReturn(
    send.id,
    send.userId,
    putAway ? null : { kind: "new-chat", key: send.epicId },
  );
  if (prepared === "held") return null;
  if (prepared === "cleared") return { kind: "none" };
  if (
    (putAway || prepared === "displaced") &&
    request.browserAnnotations?.length
  )
    return queueCaptureReturn(send, true, destination);
  if (saveRecoveryDraft || prepared === "displaced")
    return restoreSavedPendingMessage(send, destination);
  if (putAway) {
    const draftId = allocateLandingDraftId();
    installReturnedLandingDraft(draftId, send, destination);
    return { kind: "landing-draft", draftId };
  }
  // Main already restored its taken slot. Browser-only sends still own
  // their prompt through the pending sandbox record.
  restorePendingModal(send, request, destination, prepared === "ordinary");
  return {
    kind: "task",
    epicId: send.epicId,
    parentId: request.parentId,
    placement: request.placement,
  };
}

function canRestoreToNewChat(send: PendingSandboxSend): boolean {
  const draft =
    useNewConversationModalStore.getState().draftPatchesByEpicId[send.epicId];
  return (
    send.epicConfirmed &&
    !isNewConversationDraftOccupied(draft, send.userId) &&
    (!desktopLandingSends() || newChatBoundHostId(send.epicId) !== null)
  );
}

function restorePendingModal(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "chat" }>,
  destination: ReturnedSandbox | null,
  restoreContent: boolean,
): void {
  const modal = useNewConversationModalStore.getState();
  if (restoreContent || request.browserAnnotations?.length)
    modal.setContent(send.epicId, send.content);
  if (send.userId !== null && request.browserAnnotations?.length)
    setNewConversationAnnotations(
      send.epicId,
      send.userId,
      request.browserAnnotations,
    );
  modal.setSettings(send.epicId, send.settings);
  modal.clearSelection(send.epicId);
  modal.setReturnedSandbox(send.epicId, destination);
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
