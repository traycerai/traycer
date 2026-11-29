import {
  acceptedWholeDraftScope,
  wholeDraftWasDeleted,
} from "@/lib/drafts/landing-draft-retirement";
import { notifyDraftLocalEdit } from "@/lib/drafts/draft-local-edits";
import type { DraftComposerHeadV11 } from "@traycer/protocol/persistence/draft/schemas";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import {
  appendPromptQualification,
  buildUnrecordedPromptHandoff,
} from "@/lib/drafts/unrecorded-prompt-handoff";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import {
  capturePoolDraftViewer,
  readPoolDraftScope,
} from "@/lib/drafts/pool-draft-client";
import {
  installAcknowledgedWholeDraft,
  prepareUnsentWholeDraft,
  restoreWholeDraftRunSettings,
  saveUnsentWholeDraft,
  wholeDraftSaveClient,
  type WholeDraftSaveResult,
  contentHasLocalDraftReference,
} from "@/lib/drafts/save-unsent-whole-draft";
import { getDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { isMobileApp } from "@/lib/mobile-app";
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
import { recordReturnedSandboxSend } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { installReturnedComposerDraft } from "@/stores/composer/composer-draft-store";
import { collectAnnotationImageHashes } from "@/lib/browser-view/annotation/browser-annotation-record";
import { putImageBytesAtHash } from "@/lib/composer/landing-image-store";
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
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
  readStagedSandbox,
  stagedCreateNeedsFreshKey,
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
  pendingSandboxSendStillStored,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxReturnIntent,
  type PendingReturnBoxWrite,
  type PendingSandboxReturnReceipt,
  type PendingSandboxSendRequest,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installReturnedTaskBox } from "@/stores/epics/new-conversation-modal-store";
import { persistLandingDraftDesktopProjection } from "@/stores/home/landing-draft-store";
import {
  storeReturnedSandbox,
  type ReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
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
  /** Sandbox hosts do not offer this agent. */
  | { readonly kind: "not-offered" }
  /** The sandbox's own Traycer Inference switch is off, so no agent runs there. */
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
 * The switch is that computer's own: a sandbox seeds it on, and turning it
 * off there leaves nothing a sandbox runs. `false` while the list is unread.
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
  if (traycerInferenceOff(providers)) return { kind: "traycer-off" };
  const harness = harnesses.find((row) => row.id === harnessId);
  if (harness === undefined) return { kind: "not-offered" };
  if (!harness.enabled) return { kind: "unusable" };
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

/** What a surface's send hands to its task. */
export interface PendingSandboxSendInput {
  /** The surface whose stage the send takes. */
  readonly fromSurfaceKey: string;
  readonly epicId: string;
  readonly request: PendingSandboxSendRequest;
  readonly content: JsonContent;
  readonly text: string;
  /** The person's pick, captured as it stands: never re-resolved on the sandbox. */
  readonly settings: ChatRunSettings;
  /** Whether the task already exists (`PendingSandboxSend.epicConfirmed`). */
  readonly epicConfirmed: boolean;
  readonly now: number;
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
  const stage = readStagedSandbox(input.fromSurfaceKey);
  if (stage === null || stage.phase === "handoff") return null;
  const id = uuidv4();
  const surfaceKey = pendingSendSurfaceKey(id);
  reservePendingSandboxSendOwnership(id);
  markPendingSandboxSendHanded(id);
  const store = useStagedSandboxStore.getState();
  store.adopt(input.fromSurfaceKey, surfaceKey);
  // Publish the stage first: a different window must never see a send with
  // its stage missing, nor mint a different sandbox create key for it.
  store.report(surfaceKey, {
    clientRequestId: stage.clientRequestId ?? id,
    ownerId: null,
    sendTaken: true,
    terminalLaunch: null,
    openTerminal: input.request.kind === "terminal",
  });
  usePendingSandboxSendStore.getState().add({
    id,
    userId: useAuthStore.getState().profile?.userId ?? null,
    epicId: input.epicId,
    request: input.request,
    content: input.content,
    text: input.text,
    settings: input.settings,
    createdAt: input.now,
    epicConfirmed: input.epicConfirmed,
    delivery: null,
    dispatch: null,
  });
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
    returnPendingSandboxSendOnItsSandbox(id, undefined);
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
  if (
    Object.hasOwn(usePendingSandboxSendStore.getState().sends, id) ||
    pendingSandboxSendStillStored(id)
  )
    return;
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
  receipt: PendingSandboxReturnReceipt | null | undefined,
): ReturnedPendingSandboxSend {
  return returnPendingMessage(id, false, null, { receipt });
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
  (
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
      }
  ) & { readonly stopPlacement?: true };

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
  receipt: PendingSandboxReturnReceipt | null | undefined,
): ReturnedPendingSandboxSend {
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  return returnPendingMessage(
    id,
    anotherSandboxStaged(sends[id].epicId, pick),
    {
      target: pick.target,
      clientRequestId: pick.kind === "stage" ? pick.clientRequestId : null,
    },
    {
      receipt,
      taskHostId: pick.kind === "host" ? pick.target.hostId : undefined,
      stopPlacement: pick.stopPlacement,
    },
  );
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
  receipt: PendingSandboxReturnReceipt | null | undefined,
): ReturnedPendingSandboxSend {
  return returnPendingMessage(id, true, null, { receipt, stopPlacement: true });
}

/**
 * A send withdrawn on its own (its window gone before its task was
 * confirmed, or its task deleted) keeps the sandbox its stage names, and
 * the create's key while that create may have been accepted. With no stage
 * there is nothing to keep.
 */
export function returnPendingSandboxSendOnItsSandbox(
  id: string,
  receipt: PendingSandboxReturnReceipt | null | undefined,
): ReturnedPendingSandboxSend {
  if (!Object.hasOwn(usePendingSandboxSendStore.getState().sends, id))
    return { kind: "none" };
  const stage = readStagedSandbox(pendingSendSurfaceKey(id));
  if (stage === null) return returnPendingSandboxSend(id, receipt);
  return returnPendingSandboxSendToSandbox(
    id,
    {
      kind: "stage",
      ...stagedSandboxDestination(stage),
    },
    receipt,
  );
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

interface PendingReturnOptions {
  readonly receipt: PendingSandboxReturnReceipt | null | undefined;
  readonly taskHostId?: string;
  readonly stopPlacement?: true;
}

/** `destination`: the sandbox any draft this message lands in keeps. */
function returnPendingMessage(
  id: string,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
  options: PendingReturnOptions,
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
  if (send.request.kind === "chat" || send.request.kind === "message") {
    const returned = startPendingMessageReturn(
      id,
      saveInDrafts,
      destination,
      options,
    );
    if (!(returned instanceof Promise)) return returned;
    void returned.catch(() => undefined);
    return { kind: "dispatching" };
  }
  endPendingSandboxSend(id);
  return { kind: "none" };
}

function browserReturnGoesToDrafts(): boolean {
  return !isMobileApp() && getDesktopEpicOwnershipBridge() === null;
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
  receipt: PendingSandboxReturnReceipt | null | undefined,
): Promise<ReturnedPendingSandboxSend> {
  const { sends } = usePendingSandboxSendStore.getState();
  const destination =
    keepsSandbox && Object.hasOwn(sends, id)
      ? liveSendDestination(sends[id])
      : null;
  return Promise.resolve(
    startPendingMessageReturn(id, saveInDrafts, destination, { receipt }),
  );
}

export function returnStoppedSandboxMessage(
  id: string,
  saveInDrafts: boolean,
  receipt: PendingSandboxReturnReceipt | null,
): Promise<ReturnedPendingSandboxSend> {
  return Promise.resolve(
    startPendingMessageReturn(id, saveInDrafts, null, {
      receipt,
      stopPlacement: true,
    }),
  );
}

/** Setup may own a withdrawal, but may not join somebody else's. */
export function beginSetupSandboxMessageReturn(
  id: string,
): Promise<ReturnedPendingSandboxSend> {
  if (messageReturnsInFlight.has(id)) return Promise.resolve({ kind: "none" });
  return returnPendingSandboxMessage(id, true, true, null);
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
 * Keeps the recorded sandbox and any started save. A return that has not
 * started a saved write can still check the live composer.
 */
export function resumePendingSandboxMessageReturn(
  id: string,
): Promise<ReturnedPendingSandboxSend> {
  const active = messageReturnsInFlight.get(id);
  if (active !== undefined) return active;
  const { sends } = usePendingSandboxSendStore.getState();
  const requested = Object.hasOwn(sends, id)
    ? sends[id].returnRequested
    : undefined;
  if (requested === undefined) return Promise.resolve({ kind: "none" });
  return Promise.resolve(
    startPendingMessageReturn(
      id,
      requested.saveInDrafts,
      requested.destination ?? null,
      { receipt: requested.receipt },
    ),
  );
}

/** Keeps the Send lock until the replacement and its image reads settle. */
function startPendingMessageReturn(
  id: string,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
  options: PendingReturnOptions,
): ReturnedPendingSandboxSend | Promise<ReturnedPendingSandboxSend> {
  const existing = messageReturnsInFlight.get(id);
  if (existing !== undefined) return existing;
  const { sends } = usePendingSandboxSendStore.getState();
  if (!Object.hasOwn(sends, id)) return { kind: "none" };
  const send = sends[id];
  if (send.request.kind !== "message" && send.request.kind !== "chat")
    return { kind: "none" };
  const intent =
    send.returnRequested ??
    newReturnIntent(send, saveInDrafts, destination, options);
  const ownership = holdPendingSandboxSendOwnership(id);
  let returning:
    | ReturnedPendingSandboxSend
    | Promise<ReturnedPendingSandboxSend>;
  try {
    returning = ownsPendingSandboxSend(id)
      ? returnBoundMessage(send, intent, options.taskHostId)
      : ownership.ready.then((granted) =>
          granted
            ? returnBoundMessage(send, intent, options.taskHostId)
            : { kind: "dispatching" },
        );
  } catch (error) {
    ownership.release();
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  if (!(returning instanceof Promise)) {
    ownership.release();
    return returning;
  }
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
  if (send.request.kind !== "message" && send.request.kind !== "chat")
    return null;
  const stage =
    readStagedSandbox(pendingSendSurfaceKey(send.id)) ?? send.stopStage;
  return (
    (send.request.kind === "message" ? send.request.hostId : undefined) ??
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

type ReturnableRequest = Extract<
  PendingSandboxSendRequest,
  { kind: "message" | "chat" }
>;

function defaultReturnReceipt(
  send: PendingSandboxSend,
): PendingSandboxReturnReceipt | null {
  return send.request.kind === "message" ? { kind: "cancelled" } : null;
}

function newReturnIntent(
  send: PendingSandboxSend,
  saveInDrafts: boolean,
  destination: ReturnedSandbox | null,
  options: PendingReturnOptions,
): PendingSandboxReturnIntent {
  const wholeSource =
    send.request.kind === "chat" &&
    send.request.sourceWholeDraftId !== undefined;
  const browser = browserReturnGoesToDrafts();
  const keepsLiveSandbox =
    !browser &&
    destination?.target.kind === "existing" &&
    (options.receipt === undefined || options.receipt?.kind === "cancelled");
  const wholeDraft =
    !keepsLiveSandbox &&
    (wholeSource ||
      (options.stopPlacement !== true &&
        (browser || !contentHasLocalDraftReference(send.content))));
  return {
    saveInDrafts,
    receipt:
      options.receipt === undefined
        ? defaultReturnReceipt(send)
        : options.receipt,
    wholeDraft,
    destination,
    requestedAt: Date.now(),
  };
}

function returnBoundMessage(
  send: PendingSandboxSend,
  requested: PendingSandboxReturnIntent,
  taskHostId: string | undefined,
): ReturnedPendingSandboxSend | Promise<ReturnedPendingSandboxSend> {
  const { id, request } = send;
  if (request.kind !== "message" && request.kind !== "chat")
    return { kind: "none" };
  const store = usePendingSandboxSendStore.getState();
  const intent = store.sends[id]?.returnRequested ?? requested;
  if (!boundReturnCurrent(send) || !store.beginReturn(id, intent, undefined))
    return { kind: "dispatching" };
  const receipt =
    intent.receipt === undefined ? defaultReturnReceipt(send) : intent.receipt;
  const cropHashes = collectAnnotationImageHashes(
    request.browserAnnotations ?? [],
  );
  const returned =
    cropHashes.length === 0
      ? applyPendingReturn(send, request, intent)
      : restorePendingReturnCrops(send, cropHashes).then((ready) =>
          ready
            ? applyPendingReturn(send, request, intent)
            : ({ kind: "none" } as const),
        );
  const finish = (result: ReturnedPendingSandboxSend) => {
    if (result.kind === "task" && taskHostId !== undefined)
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newConversationSurfaceKey(result.epicId), taskHostId);
    return completePendingReturn(send, result, receipt);
  };
  return returned instanceof Promise || request.kind === "message"
    ? Promise.resolve(returned).then(finish)
    : finish(returned);
}

function completePendingReturn(
  send: PendingSandboxSend,
  returned: ReturnedPendingSandboxSend,
  receipt: PendingSandboxReturnReceipt | null,
): ReturnedPendingSandboxSend {
  const { id } = send;
  if (returned.kind === "none") return returned;
  try {
    endPendingSandboxSend(id);
  } catch {
    // The record tombstone can commit before the storage header.
  }
  if (pendingSandboxSendStillStored(id)) {
    void usePendingSandboxSendStore.persist.rehydrate();
    return { kind: "none" };
  }
  if (returned.kind === "task") notifyDraftLocalEdit(id);
  if (receipt !== null) recordReturnedSandboxSend(send, returned, receipt);
  return returned;
}

function applyPendingReturn(
  send: PendingSandboxSend,
  request: ReturnableRequest,
  intent: PendingSandboxReturnIntent,
): ReturnedPendingSandboxSend | Promise<ReturnedPendingSandboxSend> {
  if (intent.save === undefined && !intent.savedLocally) {
    const admitsBox = mayUseReturnBox(send, intent);
    const store = usePendingSandboxSendStore.getState();
    const write: PendingReturnBoxWrite = {
      replayOnly: intent.boxWriteStarted === true,
      begin: () =>
        store.beginReturn(send.id, intent, { kind: "box", started: true }),
      refused: () => {
        store.beginReturn(send.id, intent, { kind: "box", started: false });
      },
    };
    const restored =
      request.kind === "message"
        ? restoreBoundSandboxComposer(send, request, admitsBox, write)
        : restoreTaskBox(send, request, intent, {
            admitsBox:
              admitsBox &&
              send.epicConfirmed &&
              request.sourceWholeDraftId === undefined,
            write,
          });
    if (restored.kind === "storage-failed") return { kind: "none" };
    if (restored.kind !== "occupied") return restored;
  }
  if (intent.save !== undefined || intent.wholeDraft === true) {
    return wholeDraftSaveClient() === null
      ? { kind: "none" }
      : restoreWholeSandboxMessage(send, intent);
  }
  if (
    !usePendingSandboxSendStore
      .getState()
      .beginReturn(send.id, { ...intent, savedLocally: true }, undefined)
  )
    return { kind: "none" };
  return saveBoundSandboxMessageLocally(
    send,
    request,
    intent.destination ?? null,
  );
}

function mayUseReturnBox(
  send: PendingSandboxSend,
  intent: PendingSandboxReturnIntent,
): boolean {
  return (
    send.ended !== true &&
    (intent.wholeDraft === false || !browserReturnGoesToDrafts()) &&
    !intent.saveInDrafts
  );
}

function restoreTaskBox(
  send: PendingSandboxSend,
  request: Extract<ReturnableRequest, { kind: "chat" }>,
  intent: PendingSandboxReturnIntent,
  box: {
    readonly admitsBox: boolean;
    readonly write: PendingReturnBoxWrite;
  },
): ReturnedPendingSandboxSend | { readonly kind: "occupied" } {
  const destination = intent.destination ?? null;
  const installed = installReturnedTaskBox(
    send.epicId,
    {
      draftId: send.id,
      content: send.content,
      settings: send.settings,
      browserAnnotations: request.browserAnnotations,
      returnedSandbox:
        destination === null ? undefined : storeReturnedSandbox(destination),
    },
    { ...box, returnStillPending: pendingSandboxSendStillStored },
  );
  if (installed !== "applied")
    return { kind: installed === "occupied" ? "occupied" : "none" };
  return {
    kind: "task",
    epicId: send.epicId,
    parentId: request.parentId,
    placement: request.placement,
  };
}

async function sealWholeSandboxMessage(
  send: PendingSandboxSend,
  intent: PendingSandboxReturnIntent,
  recoveryId: string,
  stillCurrent: () => boolean,
): Promise<NonNullable<PendingSandboxReturnIntent["save"]> | null> {
  const requestedSource =
    send.request.kind === "chat" ? send.request.sourceWholeDraftId : undefined;
  const sourceWitness =
    send.request.kind === "chat"
      ? send.request.sourceWholeDraftWitness
      : undefined;
  const draftId =
    requestedSource !== undefined &&
    send.userId !== null &&
    !wholeDraftWasDeleted(
      requestedSource,
      send.userId,
      sourceWitness === undefined
        ? undefined
        : acceptedWholeDraftScope(sourceWitness),
    )
      ? requestedSource
      : recoveryId;
  const head = await prepareUnsentWholeDraft(
    send,
    draftImageByteTargetForHost(boundMessageHostId(send)),
    intent.requestedAt ?? send.createdAt,
    {
      stillCurrent,
      rootInlineImages: (hashes) =>
        usePendingSandboxSendStore
          .getState()
          .beginReturn(send.id, intent, { kind: "stage-images", hashes }),
    },
  );
  if (head === null || !stillCurrent()) return null;
  const save = { draftId, head };
  return usePendingSandboxSendStore
    .getState()
    .beginReturn(send.id, { ...intent, save }, undefined)
    ? save
    : null;
}

/**
 * A Return saves without an edit precondition. Bind its local editable copy
 * only if the same account scope is observed on both sides of the save.
 */
async function saveReturnedWholeDraft(
  save: NonNullable<PendingSandboxReturnIntent["save"]>,
  userId: string | null,
  stillCurrent: () => boolean,
): Promise<
  (WholeDraftSaveResult & { readonly scopeId: string | null }) | null
> {
  const viewer = userId === null ? null : capturePoolDraftViewer(userId);
  if (viewer === null) return null;
  const current = () => viewer.current() && stillCurrent();
  const readScope = () =>
    readPoolDraftScope(viewer, undefined).catch(() => null);
  const before = await readScope();
  if (!current()) return null;
  const saved = await saveUnsentWholeDraft(save, userId, current);
  if (saved === null || !current()) return null;
  const scopeId =
    before !== null && (await readScope()) === before ? before : null;
  return current() ? { ...saved, scopeId } : null;
}

async function restoreWholeSandboxMessage(
  send: PendingSandboxSend,
  intent: PendingSandboxReturnIntent,
): Promise<ReturnedPendingSandboxSend> {
  const stillCurrent = () => boundReturnCurrent(send);
  const recoveryId = pendingSandboxRecoveryDraftId(send.id);
  let save =
    intent.save ??
    (await sealWholeSandboxMessage(send, intent, recoveryId, stillCurrent));
  if (save === null) return { kind: "none" };
  let result = await saveReturnedWholeDraft(save, send.userId, stillCurrent);
  if (result === null || !stillCurrent()) return { kind: "none" };
  if (wholeSaveKeptAnotherHead(result, save.head)) {
    // A retry may be seeing an edit of an earlier save whose reply was lost.
    if (intent.save !== undefined || save.draftId === recoveryId)
      return { kind: "none" };
    const conflictSourceId = save.draftId;
    save = { ...save, draftId: recoveryId };
    if (
      !usePendingSandboxSendStore
        .getState()
        .beginReturn(
          send.id,
          { ...intent, save },
          { kind: "rekey", sourceDraftId: conflictSourceId },
        )
    )
      return { kind: "none" };
    result = await saveReturnedWholeDraft(save, send.userId, stillCurrent);
    if (
      result === null ||
      !stillCurrent() ||
      wholeSaveKeptAnotherHead(result, save.head)
    )
      return { kind: "none" };
  }
  const { head } = result;
  if (!isJsonValue(head)) return { kind: "none" };
  const sha256 = await webCryptoSha256Hex(
    utf8Bytes(canonicalJsonStringify(head)),
  );
  const settings = await restoreWholeDraftRunSettings(
    head.portable.runSettings,
    send.userId,
  );
  if (!stillCurrent()) return { kind: "none" };
  if (
    !installAcknowledgedWholeDraft(save.draftId, head, {
      sha256,
      settings,
      scopeId: result.scopeId,
    })
  )
    return { kind: "none" };
  return stillCurrent()
    ? { kind: "landing-draft", draftId: save.draftId }
    : { kind: "none" };
}

function wholeSaveKeptAnotherHead(
  result: WholeDraftSaveResult,
  submitted: DraftComposerHeadV11,
): boolean {
  return (
    result.outcome === "kept" &&
    (!isJsonValue(result.head) ||
      !isJsonValue(submitted) ||
      canonicalJsonStringify(result.head) !== canonicalJsonStringify(submitted))
  );
}

async function restorePendingReturnCrops(
  send: PendingSandboxSend,
  hashes: readonly string[],
): Promise<boolean> {
  const target = draftImageByteTargetForHost(boundMessageHostId(send));
  try {
    for (const hash of hashes) {
      const bytes = await resolveDraftImageBytes(hash, target);
      if (
        bytes === null ||
        !boundReturnCurrent(send) ||
        !(await putImageBytesAtHash(hash, bytes))
      )
        return false;
    }
    return boundReturnCurrent(send);
  } catch {
    return false;
  }
}

async function saveBoundSandboxMessageLocally(
  send: PendingSandboxSend,
  request: ReturnableRequest,
  destination: ReturnedSandbox | null,
): Promise<ReturnedPendingSandboxSend> {
  const reason =
    request.kind === "message" ? boundMessageReturnReason(send, request) : "";
  const recoveryId = pendingSandboxRecoveryDraftId(send.id);
  const target = draftImageByteTargetForHost(boundMessageHostId(send));
  const records = request.browserAnnotations ?? [];
  // The draft is created on the sandbox: it is listed in Drafts before its
  // image reads settle.
  const outcome = await buildUnrecordedPromptHandoff({
    recovery: { draftId: recoveryId, settings: send.settings },
    content: send.content,
    browserAnnotations: records,
    keepBrowserAnnotations: records.length > 0,
    reason,
    // `boundMessageReturnReason` is the app's own sentence.
    reasonIsRemovedProfile: false,
    readHashImage: (hash) => resolveDraftImageBytes(hash, target),
    stillCurrent: () => boundReturnCurrent(send),
    returnedSandbox: destination,
    durability: "saved",
  });
  // The pending copy and its image roots stay until the reads settle.
  await outcome.readsSettled;
  if (outcome.draftId !== null) await persistLandingDraftDesktopProjection();
  if (outcome.draftId === null || !boundReturnCurrent(send))
    return { kind: "none" };
  return { kind: "landing-draft", draftId: outcome.draftId };
}

function restoreBoundSandboxComposer(
  send: PendingSandboxSend,
  request: Extract<PendingSandboxSendRequest, { kind: "message" }>,
  admitsBox: boolean,
  write: PendingReturnBoxWrite,
):
  | Extract<ReturnedPendingSandboxSend, { kind: "chat" }>
  | { kind: "occupied" }
  | { kind: "storage-failed" } {
  const reason = boundMessageReturnReason(send, request);
  const qualified =
    reason === "Your message wasn't sent."
      ? send.content
      : appendPromptQualification(send.content, `Unsent — ${reason}`);
  const result = installReturnedComposerDraft(
    request.chatId,
    qualified,
    {
      id: send.id,
      records: request.browserAnnotations ?? [],
      admitsBox,
      write,
    },
    pendingSandboxSendStillStored,
  );
  return result.kind === "applied"
    ? { kind: "chat", chatId: request.chatId, revision: result.revision }
    : result;
}

/** The saved recovery draft remains addressable after its pending record is removed. */
export function pendingSandboxRecoveryDraftId(id: string): string {
  return uuidv5(`pending-sandbox-send:${id}:recovered`, uuidv5.URL);
}

export function pendingSandboxSendActionId(id: string): string {
  return uuidv5(`pending-sandbox-send:${id}:action`, uuidv5.URL);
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
