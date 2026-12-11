import type { JsonContent } from "@traycer/protocol/common/registry";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { v4 as uuidv4 } from "uuid";
import { create } from "zustand";
import {
  chatDraftSubmissionFingerprint,
  desktopDraftDeliverySchema,
  landingDraftContentFingerprint,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  ChatDraftSendScope,
  ChatDraftTakeProjection,
  DesktopDraftDelivery,
  LandingDraftDeleteTarget,
  LandingDraftRetirementSnapshot,
  LandingClaimHandoff,
  LandingSendClaim,
  LandingSendClaimResponse,
  LandingSendSettlement,
  LandingSendStamp,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
  QueueEditDraftEvidence,
  QueueEditDraftProof,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  AuthoredDraftEdit,
  DraftTakeAddress,
} from "@traycer-clients/shared/draft-take-operations";

import {
  forgetStoredLandingDraftRetirement,
  readStoredLandingDraftRetirement,
  storedLandingDraftRetirementIds,
  type LegacyLandingDraftRetirement,
} from "./legacy-landing-draft-retirements";

/**
 * The desktop main process's landing sends
 * (`window.runnerHost.landingSends`): the drafts with a Send in flight, and
 * the deliveries main still keeps. Every call is synchronous, and a change
 * is answered once it is on disk.
 */
export interface LandingSendsBridge {
  call(request: LandingSendsRequest): LandingSendsResponse;
  claim?(request: LandingSendClaim): Promise<LandingSendClaimResponse>;
  onRetirementsChange(
    handler: (snapshot: LandingDraftRetirementSnapshot) => void,
  ): { dispose(): void };
  onChange(handler: (view: LandingSendsView | null) => void): {
    dispose(): void;
  };
}

type LandingSendsRead =
  | { readonly kind: "reading" | "readable" }
  | { readonly kind: "held"; readonly visibleDraftIds: ReadonlySet<string> }
  | {
      readonly kind: "recovered";
      readonly recoveredStamps: ReadonlyMap<string, LandingSendStamp>;
    };

interface LandingSendsMirror {
  /** Main's view as this window last heard it; `null` until read. */
  readonly view: LandingSendsView | null;
  /** Holds can start at launch or while the driver is already running. */
  readonly ledgerRead: LandingSendsRead;
}

/** This window's mirror of main's view. Only main writes a stamp. */
export const useLandingSendStamps = create<LandingSendsMirror>()(() => ({
  view: null,
  ledgerRead: { kind: "reading" },
}));

export interface LandingDraftRetirementMirror {
  readonly revision: number;
  readonly retiredIds: ReadonlySet<string> | null;
  readonly pendingIds: ReadonlySet<string>;
  readonly unsubmittedLegacyIds: ReadonlySet<string>;
  readonly freshIds: ReadonlyMap<string, number>;
}

const UNREAD_RETIREMENTS: LandingDraftRetirementMirror = {
  revision: -1,
  retiredIds: null,
  pendingIds: new Set(),
  unsubmittedLegacyIds: new Set(),
  freshIds: new Map(),
};

export const useLandingDraftRetirements =
  create<LandingDraftRetirementMirror>()(() => UNREAD_RETIREMENTS);

function hearRetirements(snapshot: LandingDraftRetirementSnapshot): void {
  const current = useLandingDraftRetirements.getState();
  if (snapshot.revision <= current.revision) return;
  const retiredIds =
    snapshot.retiredIds === null ? null : new Set(snapshot.retiredIds);
  const pendingIds = new Set(snapshot.pendingIds);
  useLandingDraftRetirements.setState({
    revision: snapshot.revision,
    retiredIds,
    pendingIds,
    unsubmittedLegacyIds: new Set(
      [...current.unsubmittedLegacyIds].filter(
        (id) => !retiredIds?.has(id) && !pendingIds.has(id),
      ),
    ),
    freshIds: new Map([
      ...[...current.freshIds].filter(([, heldRevision]) =>
        snapshot.retiredIds === null
          ? heldRevision >= (snapshot.heldSinceRevision ?? snapshot.revision)
          : heldRevision > snapshot.revision,
      ),
      ...(snapshot.freshIds ?? []).map(
        (id) => [id, snapshot.revision] as const,
      ),
    ]),
  });
}

export function desktopLandingDraftPresentation(
  draftId: string,
  view: LandingDraftRetirementMirror | undefined,
): LandingDraftAdmission {
  const { retiredIds, pendingIds, unsubmittedLegacyIds, freshIds } =
    view ?? useLandingDraftRetirements.getState();
  if (pendingIds.has(draftId) || unsubmittedLegacyIds.has(draftId))
    return "unavailable";
  if (retiredIds === null)
    return freshIds.has(draftId) ? "allowed" : "unavailable";
  return retiredIds.has(draftId) ? "retired" : "allowed";
}

let bridge: LandingSendsBridge | null = null;
let appliedDraftClear = 0;
const mainDraftHandBacks = new Set<string>();

/**
 * Serve the landing sends from main in this window. The desktop entry calls
 * it before the app loads.
 */
export function installDesktopLandingSends(next: LandingSendsBridge): void {
  bridge = next;
  appliedDraftClear = 0;
  mainDraftHandBacks.clear();
  useLandingSendStamps.setState({
    view: null,
    ledgerRead: { kind: "reading" },
  });
  useLandingDraftRetirements.setState(UNREAD_RETIREMENTS);
  next.onRetirementsChange((snapshot) => {
    if (bridge === next) hearRetirements(snapshot);
  });
  for (const id of storedLandingDraftRetirementIds()) {
    const receipt = readStoredLandingDraftRetirement(id);
    if (receipt !== undefined)
      importDesktopLandingDraftRetirement(id, receipt, null);
  }
  const retirement = callLandingRetirement({ kind: "retirement-view" });
  if (retirement.kind === "retirement-view")
    hearRetirements(retirement.snapshot);
  next.onChange((view) => {
    if (bridge === next) hearView(view, false);
  });
  readLandingSendStamps();
}

/** Whether this window keeps its landing Sends in main (the desktop). */
export function desktopLandingSends(): boolean {
  return bridge !== null;
}

function requireBridge(): LandingSendsBridge {
  if (bridge === null) throw new Error("landing sends are not kept here");
  return bridge;
}

function hearView(view: LandingSendsView | null, fromList: boolean): void {
  if (view === null) {
    useLandingSendStamps.setState({
      // A failed direct read must be retried even if main sends no notice.
      ...(fromList ? {} : { view }),
      ledgerRead: { kind: "held", visibleDraftIds: new Set() },
    });
    return;
  }
  const current = useLandingSendStamps.getState();
  // A queued startup notice can arrive after a synchronous complete read.
  if (
    !fromList &&
    view.coverage === "fresh-only" &&
    (current.ledgerRead.kind === "readable" ||
      current.ledgerRead.kind === "recovered")
  ) {
    const previous = current.view;
    if (
      previous === null ||
      view.deliveryRevision < previous.deliveryRevision ||
      (previous.coverage === "complete" &&
        !view.deliveries.some(
          ({ taken, writePending }) => taken || writePending,
        ))
    )
      return;
    useLandingSendStamps.setState({
      view: {
        ...view,
        stamps: previous.stamps,
        clearedStamps: previous.clearedStamps,
      },
    });
    return;
  }
  if (
    current.view !== null &&
    view.deliveryRevision < current.view.deliveryRevision
  )
    return;
  useLandingSendStamps.setState({
    view,
    ledgerRead: ledgerReadOf(current.ledgerRead, view),
  });
}

function ledgerReadOf(
  previous: LandingSendsRead,
  view: LandingSendsView,
): LandingSendsRead {
  if (view.coverage === "fresh-only") {
    return {
      kind: "held",
      visibleDraftIds: new Set([
        ...Object.keys(view.clearedStamps),
        ...Object.keys(view.stamps),
      ]),
    };
  }
  if (previous.kind === "held") {
    const stamps = { ...view.clearedStamps, ...view.stamps };
    return {
      kind: "recovered",
      recoveredStamps: new Map(
        Object.entries(stamps).filter(
          ([id]) => !previous.visibleDraftIds.has(id),
        ),
      ),
    };
  }
  return previous.kind === "recovered" ? previous : { kind: "readable" };
}

function callLandingRetirement(
  request: LandingSendsRequest,
): LandingSendsResponse {
  try {
    return requireBridge().call(request);
  } catch {
    return { kind: "unavailable", reason: "main did not answer" };
  }
}

export function desktopLandingDraftIsDelivered(draftId: string): boolean {
  return desktopLandingDraftAdmission(draftId) === "retired";
}

export function authorDesktopDraft(
  edit: AuthoredDraftEdit,
  accountId: string,
): string | null {
  const result = callLandingRetirement({
    kind: "author-draft",
    edit,
    accountId,
  });
  return result.kind === "draft-authored" ? result.draftId : null;
}

export function occupyDesktopDraftSlot(
  address: DraftTakeAddress,
  clearRevision: number,
  accountId: string,
): void {
  if (bridge !== null)
    callLandingRetirement({
      kind: "occupy-draft-slot",
      address,
      clearRevision,
      accountId,
    });
}

/** A host delete took `draftId` off the address's row. */
export function releaseDesktopDraftSlot(
  address: DraftTakeAddress,
  draftId: string,
  clearRevision: number,
  accountId: string,
): void {
  if (bridge !== null)
    callLandingRetirement({
      kind: "release-draft-slot",
      address,
      draftId,
      clearRevision,
      accountId,
    });
}

export function hasSavedLandingRecovery(
  draftId: string,
  content: unknown,
): boolean | null {
  const answer = callLandingRetirement({
    kind: "check-recovery-draft",
    draftId,
    fingerprint: landingDraftContentFingerprint(content),
  });
  return answer.kind === "recovery-draft-checked" ? answer.saved : null;
}

export type LandingDraftAdmission = "allowed" | "retired" | "unavailable";

/** A snapshot or host row can arrive before the delivery's broadcast. */
export function desktopLandingDraftAdmission(
  draftId: string,
): LandingDraftAdmission {
  if (bridge === null) return "allowed";
  const answer = callLandingRetirement({ kind: "check-draft", draftId });
  if (answer.kind !== "draft-checked") return "unavailable";
  return answer.delivered ? "retired" : "allowed";
}

export function admitDesktopDraftPublication(
  draftId: string,
  writingTo: LandingDraftDeleteTarget,
): boolean {
  if (bridge === null) return true;
  const answer = callLandingRetirement({
    kind: "check-draft",
    draftId,
    writingTo,
  });
  return answer.kind === "draft-checked" && !answer.delivered;
}

/** Only a newly minted ID can pass admission while the ledger is unreadable. */
export function allocateLandingDraftId(): string {
  if (bridge === null) return uuidv4();
  const answer = bridge.call({ kind: "allocate-draft" });
  if (answer.kind !== "draft-allocated")
    throw new Error("main could not allocate a landing draft ID");
  const state = useLandingDraftRetirements.getState();
  if (answer.heldRevision !== null && answer.heldRevision >= state.revision)
    useLandingDraftRetirements.setState({
      freshIds: new Map(state.freshIds).set(
        answer.draftId,
        answer.heldRevision,
      ),
    });
  return answer.draftId;
}

export function landingDraftClearApplied(revision: number): void {
  appliedDraftClear = Math.max(appliedDraftClear, revision);
  mainDraftHandBacks.clear();
}

export function retireDesktopLandingDraft(
  draftId: string,
  deleteTarget: LandingDraftDeleteTarget | null,
  hostDeleted: boolean,
): boolean {
  if (bridge === null) return true;
  const answer = callLandingRetirement({
    kind: "retire-draft",
    draftId,
    clearRevision: appliedDraftClear,
    deleteTarget,
    hostDeleted,
  });
  heard(answer);
  return answer.kind === "draft-retired";
}

export function importDesktopLandingDraftRetirement(
  draftId: string,
  receipt: LegacyLandingDraftRetirement,
  accountId: string | null,
): boolean {
  const hostDeleted = receipt.ownerResolved && !receipt.pendingDelete;
  const deleteTarget =
    !hostDeleted &&
    !receipt.retract &&
    receipt.hostId !== null &&
    accountId !== null
      ? { hostId: receipt.hostId, accountId }
      : null;
  const answer = callLandingRetirement({
    kind: "retire-draft",
    draftId,
    clearRevision: appliedDraftClear,
    hostDeleted,
    deleteTarget,
    legacy: { confirmedAt: receipt.confirmedAt ?? null },
  });
  heard(answer);
  const { retiredIds, pendingIds, unsubmittedLegacyIds } =
    useLandingDraftRetirements.getState();
  if (answer.kind !== "draft-retired") {
    if (
      !retiredIds?.has(draftId) &&
      !pendingIds.has(draftId) &&
      !unsubmittedLegacyIds.has(draftId)
    )
      useLandingDraftRetirements.setState({
        unsubmittedLegacyIds: new Set([...unsubmittedLegacyIds, draftId]),
      });
    return false;
  }
  if (unsubmittedLegacyIds.has(draftId)) {
    const next = new Set(unsubmittedLegacyIds);
    next.delete(draftId);
    useLandingDraftRetirements.setState({ unsubmittedLegacyIds: next });
  }
  const ownsDelete =
    deleteTarget !== null &&
    answer.view.deliveries.some(
      (delivery) =>
        delivery.draftId === draftId &&
        delivery.deleteTarget?.hostId === deleteTarget.hostId &&
        delivery.deleteTarget.accountId === deleteTarget.accountId,
    );
  if (hostDeleted || ownsDelete) forgetStoredLandingDraftRetirement(draftId);
  return true;
}

export type { DesktopDraftDelivery } from "@traycer-clients/shared/landing-send-operations";

export function trackDesktopChatDraftSend(
  scope: ChatDraftSendScope | null,
  messageId: string,
  drafts: readonly DesktopDraftDelivery[] | undefined,
  submission: {
    readonly clientActionId: string;
    readonly content: JsonContent;
    readonly browserAnnotations?: readonly unknown[] | undefined;
    readonly settings: unknown;
    readonly worktreeIntent: unknown;
    readonly deliveryPolicy?: string | undefined;
    readonly accountContext?: unknown;
    readonly retriesActionId?: string | undefined;
  },
): boolean {
  if (bridge === null) return true;
  return trackChatDraft(scope, messageId, drafts, {
    clientActionId: submission.clientActionId,
    ...(submission.retriesActionId === undefined
      ? {}
      : { retriesActionId: submission.retriesActionId }),
    submissionFingerprint: chatDraftSubmissionFingerprint({
      content: submission.content,
      browserAnnotations: submission.browserAnnotations ?? [],
      settings: submission.settings,
      worktreeIntent: submission.worktreeIntent ?? null,
      deliveryPolicy: submission.deliveryPolicy ?? "auto",
      accountContext:
        submission.accountContext ??
        useAccountContextStore.getState().accountContext,
    }),
  });
}

export function reserveDesktopSandboxDraft(
  sandboxSendId: string,
  epicId: string,
  userId: string | null,
  drafts: readonly DesktopDraftDelivery[] | undefined,
): boolean {
  if (bridge === null || drafts === undefined) return true;
  const source = drafts.find((draft) => draft.source !== undefined);
  if (source === undefined) return true;
  if (userId === null) return false;
  const answer = callLandingRetirement({
    kind: "track-chat-draft-send",
    send: {
      accountId: userId,
      epicId,
      hostId: source.target.hostId,
      chatId: sandboxSendId,
      messageId: sandboxSendId,
      sandboxReservation: sandboxSendId,
      drafts: [...drafts],
    },
  });
  return answer.kind === "chat-draft-send-tracked";
}

export function prepareDesktopSandboxDraftReturn(
  sandboxSendId: string,
  accountId: string | null,
  address: DraftTakeAddress | null,
): "ordinary" | "slot" | "displaced" | "held" | "cleared" {
  if (bridge === null || accountId === null) return "ordinary";
  const answer = callLandingRetirement({
    kind: "prepare-sandbox-draft-return",
    sandboxSendId,
    accountId,
    address,
  });
  heard(answer);
  if (answer.kind !== "chat-draft-send-settled") return "held";
  return answer.returned === undefined || answer.returned === "saved"
    ? "ordinary"
    : answer.returned;
}

export function finishDesktopSandboxDraftReturn(
  sandboxSendId: string,
  accountId: string | null,
): boolean {
  if (bridge === null || accountId === null) return true;
  const answer = callLandingRetirement({
    kind: "finish-sandbox-draft-return",
    sandboxSendId,
    accountId,
  });
  heard(answer);
  return (
    answer.kind === "chat-draft-send-settled" && answer.returned !== "held"
  );
}

export function trackDesktopQueueEditDraft(
  scope: ChatDraftSendScope | null,
  actionId: string,
  drafts: readonly DesktopDraftDelivery[] | undefined,
  queueEditProof: QueueEditDraftEvidence | undefined,
): boolean {
  return trackChatDraft(scope, actionId, drafts, {
    queueEdit: true,
    queueEditProof,
  });
}

function trackChatDraft(
  scope: ChatDraftSendScope | null,
  messageId: string,
  drafts: readonly DesktopDraftDelivery[] | undefined,
  evidence: {
    readonly queueEdit?: true;
    readonly clientActionId?: string;
    readonly retriesActionId?: string;
    readonly submissionFingerprint?: string;
    readonly queueEditProof?: QueueEditDraftEvidence | undefined;
  },
): boolean {
  if (bridge === null) return true;
  if (scope === null) return drafts === undefined || drafts.length === 0;
  const answer = callLandingRetirement({
    kind: "track-chat-draft-send",
    send: { ...scope, messageId, ...evidence, drafts: [...(drafts ?? [])] },
  });
  return answer.kind === "chat-draft-send-tracked";
}

export function settleDesktopChatDraftSend(
  scope: ChatDraftSendScope | null,
  messageId: string,
  delivered: boolean,
): boolean {
  if (bridge === null || scope === null) return false;
  if (delivered) {
    observeDesktopChatDraftSends(scope, [messageId]);
    return false;
  }
  return returnDesktopDraftTake(scope, messageId, {}) === "displaced";
}

export function returnDesktopDraftTake(
  scope: ChatDraftSendScope,
  messageId: string,
  evidence: { queueEdit?: true; clientActionId?: string; fromChat?: true },
): "slot" | "displaced" | "saved" | "cleared" | "held" | "unknown" {
  const answer = callLandingRetirement({
    kind: "refuse-chat-draft-send",
    scope,
    messageId,
    ...evidence,
  });
  if (
    answer.kind === "chat-draft-send-settled" &&
    (answer.returned === "slot" ||
      answer.returned === "cleared" ||
      answer.returned === "held")
  )
    mainDraftHandBacks.add(messageId);
  heard(answer);
  return answer.kind === "chat-draft-send-settled"
    ? (answer.returned ?? "unknown")
    : "unknown";
}

export function prepareDesktopChatImageRetry(
  scope: ChatDraftSendScope | null,
  messageId: string,
  clientActionId: string,
): boolean {
  if (bridge === null || scope === null) return true;
  return (
    callLandingRetirement({
      kind: "prepare-chat-image-retry",
      scope,
      messageId,
      clientActionId,
    }).kind === "chat-draft-send-tracked"
  );
}

export function readDesktopChatDraftTakes(
  accountId: string,
): readonly ChatDraftTakeProjection[] | null {
  if (bridge === null) return [];
  const answer = callLandingRetirement({
    kind: "read-chat-draft-takes",
    accountId,
  });
  return answer.kind === "chat-draft-takes" ? answer.takes : null;
}

export function readDesktopDisplacedChatDrafts(
  scope: ChatDraftSendScope | null,
) {
  if (bridge === null || scope === null) return [];
  const answer = callLandingRetirement({
    kind: "read-displaced-chat-drafts",
    scope,
  });
  return answer.kind === "displaced-chat-drafts" ? answer.drafts : null;
}

export function finishDesktopDisplacedDraftReturn(
  scope: ChatDraftSendScope | null,
  actionId: string,
): void {
  if (bridge === null || scope === null) return;
  heard(
    callLandingRetirement({
      kind: "finish-displaced-draft-return",
      scope,
      actionId,
    }),
  );
}

export function consumeMainDraftHandBack(
  messageId: string | null,
  actionId: string,
): boolean {
  return (
    mainDraftHandBacks.delete(messageId ?? actionId) ||
    mainDraftHandBacks.delete(actionId)
  );
}

export function settleDesktopQueueEditDraft(
  scope: ChatDraftSendScope | null,
  actionId: string,
  accepted: boolean,
): boolean {
  if (bridge === null || scope === null) return false;
  if (!accepted)
    return (
      returnDesktopDraftTake(scope, actionId, { queueEdit: true }) ===
      "displaced"
    );
  heard(
    callLandingRetirement({
      kind: "confirm-chat-draft-sends",
      scope,
      messageIds: [actionId],
      queueEdit: true,
    }),
  );
  return false;
}

/** A null answer holds proof until main can read its pending edits. */
export function desktopQueueEditProofTargets(
  scope: ChatDraftSendScope,
): ReadonlySet<string> | null {
  const answer = callLandingRetirement({
    kind: "queue-edit-proof-targets",
    scope,
  });
  return answer.kind === "queue-edit-proof-targets"
    ? new Set(answer.messageIds)
    : null;
}

export function observeDesktopQueueEditDrafts(
  scope: ChatDraftSendScope,
  proofs: QueueEditDraftProof[],
): void {
  if (proofs.length === 0) return;
  heard(
    callLandingRetirement({ kind: "observe-queue-edit-drafts", scope, proofs }),
  );
}

export function observeDesktopChatDraftSends(
  scope: ChatDraftSendScope | null,
  messageIds: string[],
): void {
  if (bridge === null || scope === null || messageIds.length === 0) return;
  heard(
    callLandingRetirement({
      kind: "confirm-chat-draft-sends",
      scope,
      messageIds,
    }),
  );
}

export function observeDesktopTakenDraftOnHost(
  draftId: string,
  hostId: string,
  accountId: string,
  hostRevision: number,
): void {
  if (bridge === null) return;
  heard(
    callLandingRetirement({
      kind: "observe-taken-draft",
      draftId,
      hostId,
      accountId,
      hostRevision,
    }),
  );
}

/** Main retains and retries a confirmed delivery even while its ledger is held. */
export function recordDesktopDraftDelivery({
  draftId,
  target,
}: DesktopDraftDelivery): boolean {
  if (bridge === null) return false;
  const answer = callLandingRetirement({
    kind: "retire-draft",
    draftId,
    clearRevision: appliedDraftClear,
    deleteTarget: target,
    hostDeleted: false,
    hostDelivered: true,
  });
  heard(answer);
  return answer.kind === "draft-retired";
}

export function recordDesktopDraftDeliveries(
  deliveries: readonly DesktopDraftDelivery[] | undefined,
): void {
  if (deliveries === undefined || !Array.isArray(deliveries)) return;
  for (const delivery of deliveries) {
    const parsed = desktopDraftDeliverySchema.safeParse(delivery);
    if (parsed.success) recordDesktopDraftDelivery(parsed.data);
  }
}

function heard(response: LandingSendsResponse): void {
  if ("view" in response) hearView(response.view, false);
}

/** Main's current coverage and stamps, or null while it cannot read them. */
export function readLandingSendStamps(): LandingSendsView | null {
  const answer = callLandingRetirement({ kind: "list" });
  const view = answer.kind === "listed" ? answer.view : null;
  hearView(view, true);
  return view;
}

/** The Send in flight of `draftId`, as this window last heard. */
export function selectLandingSendStamp(
  state: Pick<LandingSendsMirror, "view">,
  draftId: string,
): LandingSendStamp | null {
  const stamps = state.view?.stamps;
  return stamps !== undefined && Object.hasOwn(stamps, draftId)
    ? (stamps[draftId] ?? null)
    : null;
}

export type LandingSendStampResult =
  | "stamped"
  | "sending"
  | "changed"
  | "unavailable";

/** Stamp `draftId` as sending; only a stamped Send may go. */
export function stampLandingSend(
  draftId: string,
  stamp: LandingSendStamp,
): LandingSendStampResult {
  const answer = requireBridge().call({ kind: "stamp", draftId, stamp });
  heard(answer);
  return answer.kind === "stamped" ||
    answer.kind === "sending" ||
    answer.kind === "changed"
    ? answer.kind
    : "unavailable";
}

/** Begin the asynchronous desktop claim without a second main-process read. */
export function claimLandingSend(
  draftId: string,
  stamp: LandingSendStamp,
  handoff: LandingClaimHandoff,
): Promise<LandingSendClaimResponse> | null {
  const main = bridge;
  if (main?.claim === undefined) return null;
  const clearRevision = appliedDraftClear;
  const previousView = useLandingSendStamps.getState().view;
  return main.claim({ draftId, stamp, handoff, clearRevision }).then(
    (answer) => {
      if (bridge !== main || clearRevision !== appliedDraftClear)
        return { kind: "stale" };
      if (answer.kind === "claimed") {
        if (answer.clearRevision !== clearRevision) return { kind: "stale" };
        // A broadcast received while this invoke was in flight may be newer.
        if (useLandingSendStamps.getState().view === previousView)
          hearView(answer.view, false);
        const current = selectLandingSendStamp(
          useLandingSendStamps.getState(),
          draftId,
        );
        if (current?.epicId !== stamp.epicId || current.sentAt !== stamp.sentAt)
          return { kind: "stale" };
      }
      return answer;
    },
    (): LandingSendClaimResponse => ({ kind: "unavailable" }),
  );
}

/** The claim reply may arrive after main accepts a Clear. */
export function landingClaimStillDispatchable(
  draftId: string,
  stamp: LandingSendStamp,
): boolean {
  const answer = requireBridge().call({ kind: "check-claim", draftId, stamp });
  return answer.kind === "claim-checked" && answer.dispatchable;
}

export type LandingSendSettleResult = "settled" | "stale" | "unavailable";

/**
 * The outcome of the Send `stamp` names. `stale` when the draft's stamp is
 * no longer that one: a Clear or another settlement took it.
 */
export function settleLandingSend(input: {
  readonly draftId: string;
  readonly stamp: LandingSendStamp;
  readonly outcome: LandingSendSettlement;
}): LandingSendSettleResult {
  const answer = callLandingRetirement({
    kind: "settle",
    draftId: input.draftId,
    epicId: input.stamp.epicId,
    sentAt: input.stamp.sentAt,
    outcome: input.outcome,
  });
  heard(answer);
  return answer.kind === "settled" || answer.kind === "stale"
    ? answer.kind
    : "unavailable";
}

/**
 * This window heard every delivery up to `revision` and main holds every
 * write it made before: main may forget what it no longer needs.
 */
export function acknowledgeLandingDeliveries(
  revision: number,
  takenDraftIds: string[] | undefined,
): void {
  heard(requireBridge().call({ kind: "ack", revision, takenDraftIds }));
}

/** Record the owning host's delete answer against the exact intent. */
export function confirmDeliveredLandingDraftDelete(
  draftId: string,
  revision: number,
  target: LandingDraftDeleteTarget,
): void {
  heard(
    requireBridge().call({
      kind: "confirm-delete",
      draftId,
      revision,
      ...target,
    }),
  );
}

/** A host document can supply the missing route of a pre-upgrade delivery. */
export function resolveDeliveredLandingDraftDelete(
  draftId: string,
  target: LandingDraftDeleteTarget,
): void {
  const view = useLandingSendStamps.getState().view;
  if (
    view === null ||
    !view.deliveries.some(
      (delivery) =>
        delivery.draftId === draftId && delivery.deleteTarget === null,
    )
  )
    return;
  heard(
    requireBridge().call({ kind: "resolve-delete-target", draftId, ...target }),
  );
}
