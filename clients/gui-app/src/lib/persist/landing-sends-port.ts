import type { JsonContent } from "@traycer/protocol/common/registry";
import { v4 as uuidv4 } from "uuid";
import { create } from "zustand";
import {
  chatDraftSubmissionFingerprint,
  desktopDraftDeliverySchema,
  landingDraftContentFingerprint,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  ChatDraftRestoreClaim,
  ChatDraftReturnDestination,
  DraftRestoreExpectation,
  ChatDraftSendScope,
  ChatDraftTakeProjection,
  DesktopDraftDelivery,
  ConfirmedLandingDraftSource,
  LandingDraftDeleteTarget,
  LandingDraftRetirementSnapshot,
  LandingReturn,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
  QueueEditDraftEvidence,
  QueueEditDraftProof,
} from "@traycer-clients/shared/landing-send-operations";
import {
  isStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import type {
  AuthoredDraftEdit,
  DraftTakeAddress,
} from "@traycer-clients/shared/draft-take-operations";
import { pendingSandboxSendMessageId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";

import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { endSentCanvas, noteSentCanvas } from "./sent-canvas";
import {
  forgetStoredLandingDraftRetirement,
  readStoredLandingDraftRetirement,
  storedLandingDraftRetirementIds,
  type LegacyLandingDraftRetirement,
} from "./legacy-landing-draft-retirements";

/**
 * The desktop main process's landing sends
 * (`window.runnerHost.landingSends`): the deliveries main still keeps.
 * Every call is synchronous, and a change
 * is answered once it is on disk.
 */
export interface LandingSendsBridge {
  call(request: LandingSendsRequest): LandingSendsResponse;
  onRetirementsChange(
    handler: (snapshot: LandingDraftRetirementSnapshot) => void,
  ): { dispose(): void };
  onChange(handler: (view: LandingSendsView | null) => void): {
    dispose(): void;
  };
}

interface LandingSendsMirror {
  readonly view: LandingSendsView | null;
  readonly ledgerRead: "reading" | "readable" | "held";
}

/** This window's mirror of main's delivery view. */
export const useLandingSendStamps = create<LandingSendsMirror>()(() => ({
  view: null,
  ledgerRead: "reading",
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
let supportsReturns = false;
let appliedDraftClear = 0;

/** What main did with a refused send's draft, kept until a restorer settles it. */
export interface MainDraftHandBack {
  readonly outcome: "slot" | "cleared" | "held";
  /** The slot and id main put the draft back at, for `slot`. */
  readonly returnedTo: ChatDraftReturnDestination | null;
  /** Whether that slot still holds the draft main put back. */
  readonly holdsReturn: boolean;
}

/** A hand-back and the send it answers, which main is asked about again. */
interface KeptHandBack {
  readonly handBack: MainDraftHandBack;
  readonly scope: ChatDraftSendScope;
  readonly messageId: string;
  readonly queueEdit: true | undefined;
  readonly clientActionId: string | undefined;
}

const mainDraftHandBacks = new Map<string, KeptHandBack>();

/**
 * Serve the landing sends from main in this window. The desktop entry calls
 * it before the app loads.
 */
export function installDesktopLandingSends(next: LandingSendsBridge): void {
  bridge = next;
  supportsReturns = false;
  appliedDraftClear = 0;
  mainDraftHandBacks.clear();
  useLandingSendStamps.setState({
    view: null,
    ledgerRead: "reading",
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
  next.onChange((view) => {
    if (bridge === next) hearView(view, false);
  });
  const initial = callLandingRetirement({ kind: "retirement-view" });
  if (initial.kind === "retirement-view") {
    supportsReturns = initial.landingReturns === "landing-return-v1";
    hearRetirements(initial.snapshot);
    if (initial.deliveries !== undefined) {
      hearView(initial.deliveries, true);
      return;
    }
  }
  // Losing the retirement reply must not prevent independent delivery
  // reconciliation. A received null delivery view above is authoritative.
  const list = callLandingRetirement({ kind: "list" });
  hearView(list.kind === "listed" ? list.view : null, true);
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
      ...(fromList ? {} : { view }),
      ledgerRead: "held",
    });
    return;
  }
  const current = useLandingSendStamps.getState();
  const previous = current.view;
  // A queued startup notice can arrive after a synchronous complete read.
  if (
    !fromList &&
    view.coverage === "fresh-only" &&
    current.ledgerRead === "readable" &&
    (previous === null ||
      view.deliveryRevision < previous.deliveryRevision ||
      (previous.coverage === "complete" &&
        !view.deliveries.some(({ taken }) => taken)))
  )
    return;
  if (previous !== null && view.deliveryRevision < previous.deliveryRevision)
    return;
  useLandingSendStamps.setState({
    view,
    ledgerRead: view.coverage === "complete" ? "readable" : "held",
  });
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

/** A missing reply cannot authorize dropping a live editor. */
export function desktopLandingSibling(draftId: string) {
  const reply = callLandingRetirement({ kind: "landing-sibling", draftId });
  return reply.kind === "landing-sibling" ? reply.recovery : undefined;
}

export function desktopLandingDraftIsDelivered(draftId: string): boolean {
  return desktopLandingDraftAdmission(draftId) === "retired";
}

export function pendingDesktopComposerSaves(
  accountId: string,
  key: string,
  draftId: string,
) {
  const answer = callLandingRetirement({
    kind: "pending-composer-saves",
    accountId,
    address: { kind: "chat-composer", key },
    draftId,
  });
  return answer.kind === "pending-composer-saves" ? answer : null;
}

export function claimDesktopComposerSave(
  accountId: string,
  key: string,
  { draftId, editId }: { draftId: string; editId: string | null },
  line: { hostId: string; revision: number; cloud: boolean },
): "stale" | "busy" | ((acceptedRevision: number | null) => void) {
  const request = {
    kind: "claim-composer-save" as const,
    ...line,
    accountId,
    address: { kind: "chat-composer" as const, key },
    draftId,
    editId,
    attempt: uuidv4(),
  };
  const answer = callLandingRetirement({
    ...request,
    release: false,
    acceptedRevision: null,
  });
  if (answer.kind !== "composer-save")
    throw new Error("Desktop did not answer the composer save request");
  if (answer.result !== "claimed") return answer.result;
  return (acceptedRevision) => {
    callLandingRetirement({ ...request, release: true, acceptedRevision });
  };
}

export function authorDesktopDraft(edit: AuthoredDraftEdit, accountId: string) {
  const result = callLandingRetirement({
    kind: "author-draft",
    edit,
    accountId,
  });
  return result.kind === "draft-authored" ? result : null;
}

// Keep the exact receipt with this window's claim until its waiting row
// is gone. A late projection can settle it even when IPC cannot be read.
const restoreStamps = new WeakMap<
  ChatDraftRestoreClaim,
  { readonly draftId: string; readonly editId: string }
>();

export function claimedDesktopDraftSettled(
  claim: ChatDraftRestoreClaim,
  current: {
    readonly draftId: string | null;
    readonly draftEditId?: string | undefined;
  },
): boolean {
  const stamp = restoreStamps.get(claim);
  if (!stamp) return false;
  return (
    (stamp.draftId === current.draftId &&
      stamp.editId === current.draftEditId) ||
    desktopLandingDraftAdmission(stamp.draftId) === "retired"
  );
}

export function readClaimedDesktopDraft(claim: ChatDraftRestoreClaim) {
  const answer = callLandingRetirement({ kind: "read-claimed-draft", claim });
  if (answer.kind === "claimed-draft") {
    restoreStamps.set(claim, {
      draftId: answer.draftId,
      editId: answer.restoredEditId,
    });
    return answer;
  }
  if (
    answer.kind === "claimed-draft-taken" ||
    answer.kind === "draft-take-waiting"
  )
    return answer;
  return null;
}

export type DesktopDraftRestore =
  | {
      readonly kind: "restored";
      readonly draftId: string;
      readonly editId: string;
    }
  | {
      readonly kind: "conflict";
      readonly draftId: string;
      readonly editId: string | null;
      readonly row: string;
    }
  | { readonly kind: "claimed"; readonly acknowledged: boolean }
  | { readonly kind: "refused" };

/**
 * Ask main to admit a restored prompt over the slot as the restore observed it
 * (`expected`), saving `claim` with the row before it answers.
 */
export function restoreDesktopDraft(
  edit: AuthoredDraftEdit,
  accountId: string,
  expected: DraftRestoreExpectation,
  claim: ChatDraftRestoreClaim | null,
): DesktopDraftRestore {
  const answer = callLandingRetirement({
    kind: "restore-draft",
    edit,
    accountId,
    expected,
    ...(claim === null ? {} : { claim }),
  });
  if (answer.kind === "draft-restored")
    return {
      kind: "restored",
      draftId: answer.draftId,
      editId: answer.editId,
    };
  if (answer.kind === "draft-restore-conflict")
    return {
      kind: "conflict",
      draftId: answer.draftId,
      editId: answer.editId,
      row: answer.row,
    };
  if (answer.kind !== "draft-restore-claimed") return { kind: "refused" };
  if (claim && answer.restored) restoreStamps.set(claim, answer.restored);
  return { kind: "claimed", acknowledged: answer.acknowledged };
}

/**
 * What a claimed restore owed is settled (the host was told it landed, or its
 * handoff released what it wrote): main owes it nothing more.
 */
export function acknowledgeDesktopDraftRestore(
  claim: ChatDraftRestoreClaim,
): void {
  if (bridge !== null)
    callLandingRetirement({ kind: "acknowledge-draft-restore", claim });
}

/** A host delete took `draftId` off the address's row. */
export function releaseDesktopDraftSlot(
  request: Omit<
    Extract<LandingSendsRequest, { kind: "release-draft-slot" }>,
    "kind"
  >,
): boolean {
  return (
    bridge !== null &&
    callLandingRetirement({
      kind: "release-draft-slot",
      ...request,
    }).kind === "chat-draft-send-settled"
  );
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
export function desktopLandingDraftAdmission(draftId: string) {
  return readDesktopLandingAdmission(draftId, null);
}
export function readDesktopLandingAdmission(
  draftId: string,
  returns: LandingReturn[] | null,
): LandingDraftAdmission {
  if (bridge === null) return "allowed";
  const answer = callLandingRetirement({
    kind: "check-draft",
    draftId,
    ...(returns && supportsReturns
      ? { includeReturns: "landing-return-v1" }
      : {}),
  });
  if (answer.kind !== "draft-checked") return "unavailable";
  if (returns && answer.returns) returns.push(...answer.returns);
  return answer.delivered ? "retired" : "allowed";
}

/** One main turn for a synchronous group of reads. Never carry this
 * answer across a wait, a store write, or into publication. A null batch
 * leaves the caller on its single-row path. */
export function desktopAllowedDraftIds(ids: string[]) {
  return readDesktopAllowedDraftIds(ids, null);
}
export function readDesktopAllowedDraftIds(
  ids: string[],
  returns: LandingReturn[] | null,
): ReadonlySet<string> | null {
  if (bridge === null || ids.length < 2) return null;
  const reply = callLandingRetirement({
    kind: "check-drafts",
    draftIds: ids,
    ...(returns && supportsReturns
      ? { includeReturns: "landing-return-v1" }
      : {}),
  });
  if (returns && reply.kind === "drafts-checked" && reply.returns)
    returns.push(...reply.returns);
  // A missing batch falls back to independent checks. A successful empty
  // set rejects every row, even if a later read would give another answer.
  return reply.kind === "drafts-checked" ? new Set(reply.allowedIds) : null;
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

function importedProof(receipt: LegacyLandingDraftRetirement) {
  return receipt.sentLanding ? { landing: receipt.sentLanding.landing } : {};
}

export function importDesktopLandingDraftRetirement(
  draftId: string,
  receipt: LegacyLandingDraftRetirement,
  accountId: string | null,
): boolean {
  const hostDeleted = receipt.ownerResolved && !receipt.pendingDelete;
  const landing = importedProof(receipt);
  const deleteTarget =
    !hostDeleted &&
    !receipt.retract &&
    receipt.hostId !== null &&
    accountId !== null
      ? { hostId: receipt.hostId, accountId, ...landing }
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

/** Renderer-only identity for retrying a draft take before any frame exists. */
export interface DesktopDraftAttempt {
  readonly messageId: string;
  readonly clientActionId: string;
  readonly onRefused: () => void;
}

export function trackDesktopChatDraftSend(
  scope: ChatDraftSendScope | null,
  messageId: string,
  drafts: readonly DesktopDraftDelivery[] | undefined,
  submission: {
    readonly clientActionId: string;
    readonly content: JsonContent;
    readonly browserAnnotations?:
      | readonly BrowserAnnotationRecord[]
      | undefined;
    readonly settings: unknown;
    readonly worktreeIntent: unknown;
    readonly deliveryPolicy?: string | undefined;
    readonly fallbackDeliveryPolicy?: string | undefined;
    readonly accountContext: unknown;
    readonly retriesActionId?: string | undefined;
  },
): boolean {
  if (bridge === null) return true;
  const fingerprintInput = {
    content: submission.content,
    browserAnnotations: submission.browserAnnotations ?? [],
    settings: submission.settings,
    worktreeIntent: submission.worktreeIntent ?? null,
    accountContext: submission.accountContext,
  };
  const tracked = trackChatDraft(scope, messageId, drafts, {
    clientActionId: submission.clientActionId,
    ...(submission.retriesActionId === undefined
      ? {}
      : { retriesActionId: submission.retriesActionId }),
    submissionFingerprint: chatDraftSubmissionFingerprint({
      ...fingerprintInput,
      deliveryPolicy: submission.deliveryPolicy ?? "auto",
    }),
    ...(submission.fallbackDeliveryPolicy === undefined
      ? {}
      : {
          fallbackSubmissionFingerprint: chatDraftSubmissionFingerprint({
            ...fingerprintInput,
            deliveryPolicy: submission.fallbackDeliveryPolicy,
          }),
        }),
  });
  if (tracked && scope !== null)
    noteSentCanvas(messageId, fingerprintInput.browserAnnotations);
  return tracked;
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

export interface PreparedSandboxDraftReturn {
  readonly outcome: "ordinary" | "slot" | "displaced" | "held" | "cleared";
  /** The draft main put the message in; this window's copy can come later. */
  readonly draftId: string | undefined;
}

export function prepareDesktopSandboxDraftReturn(
  sandboxSendId: string,
  accountId: string | null,
  address: DraftTakeAddress | null,
): PreparedSandboxDraftReturn {
  if (bridge === null || accountId === null)
    return { outcome: "ordinary", draftId: undefined };
  const stampedAddress =
    address === null
      ? null
      : {
          kind: address.kind,
          key: isStampedDraftKey(address.key)
            ? address.key
            : stampDraftKey(accountId, address.key),
        };
  const answer = callLandingRetirement({
    kind: "prepare-sandbox-draft-return",
    sandboxSendId,
    accountId,
    address: stampedAddress,
  });
  endSentCanvas([pendingSandboxSendMessageId(sandboxSendId)], false);
  heard(answer);
  if (answer.kind !== "chat-draft-send-settled")
    return { outcome: "held", draftId: undefined };
  return {
    outcome:
      answer.returned === undefined || answer.returned === "saved"
        ? "ordinary"
        : answer.returned,
    draftId: answer.returnedTo?.draftId,
  };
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
    readonly fallbackSubmissionFingerprint?: string;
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
  evidence: {
    queueEdit?: true;
    clientActionId?: string;
    fromChat?: true;
    savedHandBack?: true;
  },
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
    mainDraftHandBacks.set(messageId, {
      handBack: {
        outcome: answer.returned,
        returnedTo: answer.returnedTo ?? null,
        holdsReturn: answer.returnedTo !== undefined,
      },
      scope,
      messageId,
      queueEdit: evidence.queueEdit,
      clientActionId: evidence.clientActionId,
    });
  const returned =
    answer.kind === "chat-draft-send-settled"
      ? (answer.returned ?? "unknown")
      : "unknown";
  // "saved": its text went on without the draft, and its comments with it.
  endSentCanvas([messageId], returned === "saved");
  heard(answer);
  return returned;
}

/** Where main has a refused send's draft now; `null` while it cannot say. */
export function readDesktopDraftReturn(
  scope: ChatDraftSendScope,
  messageId: string,
  clientActionId: string,
) {
  const answer = callLandingRetirement({
    kind: "read-chat-draft-return",
    scope,
    messageId,
    clientActionId,
  });
  return answer.kind === "chat-draft-return" ? answer.returned : null;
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

/**
 * Main's hand-back of a refused send's draft, left in place and read again
 * from main: a draft it held can have been settled since by a retry or the
 * account's return, and one it put back can have left its slot. A draft main
 * has since displaced or saved elsewhere is no longer a hand-back (`null`).
 */
export function peekMainDraftHandBack(
  messageId: string | null,
  actionId: string,
): MainDraftHandBack | null {
  const key = mainDraftHandBacks.has(messageId ?? actionId)
    ? (messageId ?? actionId)
    : actionId;
  const kept = mainDraftHandBacks.get(key);
  if (kept === undefined) return null;
  const { handBack } = kept;
  if (handBack.outcome === "cleared" || bridge === null) return handBack;
  const answer = callLandingRetirement({
    kind: "read-chat-draft-return",
    scope: kept.scope,
    messageId: kept.messageId,
    ...(kept.queueEdit === undefined ? {} : { queueEdit: kept.queueEdit }),
    ...(kept.clientActionId === undefined
      ? {}
      : { clientActionId: kept.clientActionId }),
    ...(handBack.returnedTo === null
      ? {}
      : { returnedTo: handBack.returnedTo }),
  });
  if (answer.kind !== "chat-draft-return") return handBack;
  const next = refreshedHandBack(handBack, answer);
  if (next === null) mainDraftHandBacks.delete(key);
  else mainDraftHandBacks.set(key, { ...kept, handBack: next });
  return next;
}

function refreshedHandBack(
  previous: MainDraftHandBack,
  answer: Extract<LandingSendsResponse, { kind: "chat-draft-return" }>,
): MainDraftHandBack | null {
  switch (answer.returned) {
    case "held":
    case "cleared":
      return { outcome: answer.returned, returnedTo: null, holdsReturn: false };
    case "slot":
      return {
        outcome: "slot",
        returnedTo: answer.returnedTo,
        holdsReturn: answer.holdsReturn,
      };
    // Main no longer tracks the send: what it put back stands where it was,
    // and a draft it still held is left to the copy it can be recovered from.
    case "gone":
      return {
        outcome: "slot",
        returnedTo: previous.outcome === "slot" ? previous.returnedTo : null,
        holdsReturn: previous.outcome === "slot" && answer.holdsReturn,
      };
    case "displaced":
    case "saved":
      return null;
  }
}

/** {@link peekMainDraftHandBack}, settled: the restorer has acted on it. */
export function consumeMainDraftHandBack(
  messageId: string | null,
  actionId: string,
): MainDraftHandBack | null {
  const handBack = peekMainDraftHandBack(messageId, actionId);
  mainDraftHandBacks.delete(messageId ?? actionId);
  mainDraftHandBacks.delete(actionId);
  return handBack;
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
  endSentCanvas(messageIds, true);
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
function recordConfirmedDraftDelivery(
  draftId: string,
  target: LandingDraftDeleteTarget | null,
  confirmedAccountId: string | undefined,
  confirmedSource: ConfirmedLandingDraftSource | undefined,
): boolean {
  if (bridge === null) return false;
  const answer = callLandingRetirement({
    kind: "retire-draft",
    draftId,
    clearRevision: appliedDraftClear,
    deleteTarget: target,
    hostDeleted: false,
    hostDelivered: true,
    ...(confirmedAccountId === undefined ? {} : { confirmedAccountId }),
    ...(confirmedSource === undefined ? {} : { confirmedSource }),
  });
  heard(answer);
  return answer.kind === "draft-retired";
}

export function recordDesktopDraftDelivery({
  draftId,
  target,
}: DesktopDraftDelivery): boolean {
  return recordConfirmedDraftDelivery(draftId, target, undefined, undefined);
}

/** A Start Send's account and unchanged submitted content were checked by its window. */
export function recordConfirmedLandingDraftDelivery(
  draftId: string,
  target: LandingDraftDeleteTarget | null,
  accountId: string,
  source: ConfirmedLandingDraftSource,
): boolean {
  return recordConfirmedDraftDelivery(
    draftId,
    source.sentLanding ?? target,
    accountId,
    source,
  );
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

/** A stale window must not use the old host path after another has upgraded. */
export function currentDesktopLandingDelivery(draftId: string) {
  const reply = callLandingRetirement({ kind: "list" });
  return reply.kind === "listed" && reply.view.coverage === "complete"
    ? reply.view.deliveries.find((row) => row.draftId === draftId)
    : null;
}

export function currentDesktopLandingDelete(draftId: string) {
  return currentDesktopLandingDelivery(draftId)?.deleteTarget?.landing;
}

export function bindDesktopLandingDelete(
  draftId: string,
  target: LandingDraftDeleteTarget,
  revision: number,
): boolean {
  const { hostId, accountId, landing } = target;
  if (!landing) return false;
  const reply = requireBridge().call({
    kind: "resolve-delete-target",
    draftId,
    hostId,
    accountId,
    bind: { operationId: landing.operationId, revision },
  });
  heard(reply);
  return reply.kind === "delete-target-resolved";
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
