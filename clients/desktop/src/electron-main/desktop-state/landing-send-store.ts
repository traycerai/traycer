import { z } from "zod";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  chatDraftSendSchema,
  desktopDraftDeliverySchema,
  draftVersionAfter,
  isSentOrEarlierDraftWrite,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  ChatDraftSend,
  ChatDraftSendScope,
  DesktopDraftDelivery,
  MirroredDraftRetirement,
  QueueEditDraftProof,
  LandingDraftDeleteTarget,
  LandingDraftRetirementSnapshot,
  LandingSendStamp,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { isRecord } from "../browser-view/guards";
import type {
  DesktopStateClock,
  DesktopStateLogger,
  DesktopStateTimer,
  MirroredDraftReplay,
} from "./desktop-state-service";
import {
  DESKTOP_STATE_FAULT_LOG_EVERY,
  loggableError,
} from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  confirmLandingDraftHostDelete,
  EMPTY_LANDING_DRAFT_RETIREMENTS,
  migrateLandingDraftRetirements,
  readLandingDraftRetirements,
  retireLandingDraftId,
  trimLandingDraftRetirements,
  type LandingDraftRetiredState,
  type LandingDraftRetirements,
} from "./landing-draft-retirements";
import type {
  UndeliveredSendsClearFence,
  UndeliveredSendsFs,
} from "./undelivered-sends-store";

export const LANDING_SENDS_FILE_NAME = "landing-sends.json";
const TMP_FILE_NAME = `${LANDING_SENDS_FILE_NAME}.tmp`;
/**
 * Files a Clear leaves to this store so delivery evidence survives it.
 */
export const LANDING_SENDS_CLEARED_BY_STORE: ReadonlySet<string> = new Set([
  LANDING_SENDS_FILE_NAME,
  TMP_FILE_NAME,
]);
const CHAT_SEND_RECOVERY_FILE = /^chat-draft-send-[\da-f-]{36}\.json$/u;

/** A Clear takes the draft, while an in-flight message can still be delivered. */
export function isChatSendRecoveryFile(name: string): boolean {
  return CHAT_SEND_RECOVERY_FILE.test(name);
}
/** The record envelope `DesktopStateService` writes. */
const FORMAT_VERSION = 2;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

type LandingSendWrite =
  | "track-chat-send"
  | "save-successor-draft-owner"
  | "retire-account"
  | "stamp"
  | "settle"
  | "retire-draft"
  | "resolve-delete-target"
  | "confirm-delete"
  | "prune"
  | "clear";

interface StoredStamp extends LandingSendStamp {
  readonly sendSequence: number;
}

/** A confirmed landing and the host row it consumed. */
interface StoredDelivery {
  readonly draftId: string;
  /** The Send it delivered: a settlement of it repeated is answered again. */
  readonly epicId: string | null;
  readonly sendSequence: number | null;
  readonly deleteTarget: LandingDraftDeleteTarget | null;
  readonly fingerprint: string | null;
  /** A Clear took the draft before the create settled. */
  readonly cleared: boolean;
  /** The delivery revision it raised the store to. */
  readonly revision: number;
}

interface PendingRetirement {
  readonly delivery: Omit<StoredDelivery, "revision"> | null;
  readonly confirmedAt: number | null;
  readonly windowId: string | null;
  readonly fingerprint?: string | undefined;
  readonly sentRevision?: number | undefined;
  readonly sentClearGeneration?: number | undefined;
  readonly sentAuthorship?: string | undefined;
}

type SettleRequest = Extract<LandingSendsRequest, { kind: "settle" }>;
type RetireDraftRequest = Extract<
  LandingSendsRequest,
  { kind: "retire-draft" }
>;

// The original ID identifies the submitted source. Main owns its redirection.
const trackedDraftSchema = desktopDraftDeliverySchema.extend({
  settlementDraftId: z.string().min(1).max(256).optional(),
  settlementHostId: z.string().min(1).max(256).optional(),
  headRevisionAtDispatch: z.number().int().nonnegative().optional(),
});
const trackedChatSendSchema = chatDraftSendSchema.extend({
  drafts: z.array(trackedDraftSchema).min(1),
});
type TrackedDraft = z.infer<typeof trackedDraftSchema>;
type TrackedChatSend = z.infer<typeof trackedChatSendSchema>;

const heldChatSendSchema = z.strictObject({
  version: z.literal(1),
  send: trackedChatSendSchema,
  outcome: z.enum(["pending", "confirmed", "refused"]),
});
type HeldChatSend = z.infer<typeof heldChatSendSchema>;

interface LandingSendsState {
  readonly stamps: ReadonlyMap<string, StoredStamp>;
  readonly chatSends: readonly TrackedChatSend[];
  readonly sendSequence: number;
  readonly deliveries: readonly StoredDelivery[];
  readonly deliveryRevision: number;
  readonly clearedStampIds: ReadonlySet<string>;
  readonly retirements: LandingDraftRetirements;
}

type StoreStatus =
  /** The ledger is unread: a file cannot be told apart from a cleared one. */
  | { readonly kind: "unread" }
  | { readonly kind: "held"; readonly reason: string }
  | { readonly kind: "ready"; readonly state: LandingSendsState };

/** What the store needs from `DesktopStateService`. */
export interface LandingSendsLedger {
  unreadIndexRevision?(): number | null;
  unreadIndexAllowsSends?(): boolean;
  mirroredDraftRevision?(
    draftId: string,
    fingerprint: string,
  ): {
    readonly revision: number | null;
    readonly clearGeneration: number;
    readonly currentRevision?: number;
  };
  mirroredDraftOwner?(draftId: string): string | null;
  clearedMirroredDraftOwner?(draftId: string): string | null;
  clearFence(): {
    readonly revision: number;
    readonly generation: number;
    readonly cutoff: number;
  } | null;
  onChange(listener: (change: { readonly kind: string }) => void): () => void;
}

/** What a call needs to know of main's copies of the landing drafts. */
export interface LandingDraftCopies {
  /** The content fingerprint of `windowId`'s copy; `null` without one. */
  fingerprint(windowId: string, draftId: string): string | null;
  recovered?(draftId: string, fingerprint: string): boolean | null;
}

export interface LandingSendsAnswer {
  readonly response: LandingSendsResponse;
  /** The view changed: every window is told. */
  readonly changed: boolean;
  /** The draft id consumed by the landing this call confirmed. */
  readonly delivered: string | null;
}

const EMPTY_STATE: LandingSendsState = {
  chatSends: [],
  stamps: new Map(),
  sendSequence: 0,
  deliveries: [],
  deliveryRevision: 0,
  clearedStampIds: new Set(),
  retirements: EMPTY_LANDING_DRAFT_RETIREMENTS,
};

/**
 * The landing drafts with a Send in flight, and the drafts a Send delivered.
 *
 * Every call runs whole inside one synchronous IPC turn of the main process,
 * so two windows are serialized and each compare-and-set judges the live
 * stamps. A change is answered only once its file is renamed into place and
 * the folder is synced. Drafts are removed only after that proof. A known
 * retirement waiting for a write withholds its ID until the write is proven.
 *
 * A delivery can be pruned after the owner confirms deletion and the window
 * file holds the removals. A compact tombstone then fences stale directory
 * heads and delayed local writes across restarts.
 */
export class LandingSendStore {
  private readonly path: string;
  private readonly tmpPath: string;
  private status: StoreStatus = { kind: "unread" };
  private readonly changeListeners = new Set<() => void>();
  private readonly retiredAccounts = new Set<string>();
  private accountEvidenceReady = (): boolean => true;
  private readonly freshDraftIds = new Set<string>();
  private retirementView: LandingDraftRetirementSnapshot = {
    revision: 0,
    retiredIds: null,
    heldSinceRevision: 0,
  };
  private readonly retirementListeners = new Set<() => void>();
  private readonly stopLedger: () => void;
  private retry: DesktopStateTimer | null = null;
  private retryAttempt = 0;
  private pendingDirectorySync = false;
  private indexHeld = false;
  private fileGeneration = 0;
  private readonly pendingRetirements = new Map<string, PendingRetirement>();
  private readonly heldChatSends = new Map<
    string,
    { readonly row: HeldChatSend; readonly written: boolean }
  >();
  private chatSendRecoveryReadOwed = true;
  private readonly unverifiedChatDeliveries = new Map<
    string,
    {
      readonly scope: ChatDraftSendScope;
      readonly messageIds: Set<string>;
      readonly queueEdit: true | undefined;
    }
  >();
  private readonly unverifiedQueueEdits = new Map<
    string,
    {
      readonly scope: ChatDraftSendScope;
      readonly proofs: Map<string, QueueEditDraftProof>;
    }
  >();
  private readonly unverifiedLandings = new Map<
    string,
    Map<string, string | null>
  >();
  private retirementRetry: DesktopStateTimer | null = null;
  private retirementRetryAttempt = 0;
  private retryCommitted:
    | ((id: string, windowId: string | null) => void)
    | null = null;
  private readonly writeFailures = new Map<LandingSendWrite, number>();
  /**
   * Each renderer's acknowledged delivery revision, by its window: main
   * holds every write it made before it heard of them.
   */
  private readonly acks = new Map<string, number>();
  /** Every delivery up to this revision is gone from the window file. */
  private removalsWrittenUpTo = 0;
  private liveWindows: (() => readonly string[]) | null = null;

  constructor(
    private readonly options: {
      readonly directory: string;
      readonly fs: UndeliveredSendsFs;
      readonly clock: DesktopStateClock;
      readonly logger: DesktopStateLogger;
      readonly ledger: LandingSendsLedger;
    },
  ) {
    this.path = join(options.directory, LANDING_SENDS_FILE_NAME);
    this.tmpPath = join(options.directory, TMP_FILE_NAME);
    this.stopLedger = options.ledger.onChange((change) => {
      if (change.kind === "cleared") this.acceptClear();
      else if (
        change.kind === "ledger-ready" &&
        (this.indexHeld || this.status.kind !== "ready")
      )
        this.load();
    });
  }

  accountOwnerHashes(cutoff: number): ReadonlySet<string> | null {
    this.readChatSendRecovery();
    if (this.chatSendRecoveryReadOwed) return null;
    let text: string | null;
    try {
      text = this.options.fs.readFile(this.path);
    } catch (error) {
      if (!isMissing(error)) return null;
      text = null;
    }
    const parsed = parseFile(text, cutoff, this.options.clock.now());
    if (parsed.kind !== "ok") return null;
    // A delivery's account route outlives sign-out, including an evicted receipt.
    return new Set(
      [
        ...parsed.state.stamps.values(),
        ...parsed.state.chatSends,
        ...[...this.heldChatSends.values()].map(({ row }) => row.send),
      ].map(({ accountId }) => credentialAccountHash(accountId)),
    );
  }

  /** Read the file. Called once the service has loaded, and again until it reads. */
  load(): void {
    this.readChatSendRecovery();
    const fence = this.options.ledger.clearFence();
    if (fence !== null || this.options.ledger.unreadIndexRevision?.() != null)
      this.loadWithFence(fence, true);
  }

  private loadWithFence(
    fence: UndeliveredSendsClearFence | null,
    publish: boolean,
  ): void {
    if (this.pendingDirectorySync && !this.syncDirectory()) return;
    let text: string | null;
    try {
      text = this.options.fs.readFile(this.path);
    } catch (error) {
      if (!isMissing(error)) {
        this.hold("could not read the file", error);
        return;
      }
      text = null;
    }
    const parsed = parseFile(
      text,
      fence?.cutoff ?? 0,
      this.options.clock.now(),
    );
    if (parsed.kind === "newer") {
      this.hold("a newer build wrote this file", null);
      return;
    }
    if (parsed.kind === "unreadable") {
      this.hold(`unreadable (${parsed.reason})`, null);
      return;
    }
    this.retry?.cancel();
    this.retry = null;
    if (this.status.kind === "held")
      this.options.logger.info("[landing-sends] served again", {
        retries: this.retryAttempt,
      });
    this.retryAttempt = 0;
    const wasIndexHeld = this.indexHeld;
    this.fileGeneration = parsed.generation;
    const clearedStampIds = new Set(parsed.state.clearedStampIds);
    for (const id of this.freshDraftIds) clearedStampIds.delete(id);
    const state = { ...parsed.state, clearedStampIds };
    this.status = { kind: "ready", state };
    this.recoverUnverifiedLandings(state);
    if (fence !== null && wasIndexHeld) {
      if (!this.commitAtGeneration(state, "clear", fence.generation)) {
        this.hold(
          "could not rebase sends after the import index recovered",
          null,
        );
        return;
      }
    }
    this.indexHeld = fence === null;
    if (fence !== null) {
      if (!this.removeRetiredSends(fence)) return;
      this.freshDraftIds.clear();
    }
    this.replayHeldChatSends();
    this.replayChatDeliveries();
    if (publish) {
      this.prune();
      this.emitRetirementChange();
      this.emit();
    }
  }

  /** Remove the account's active stamps. The host still owes deletion of delivered drafts. */
  retireAccount(hash: string, fence: UndeliveredSendsClearFence): void {
    this.retiredAccounts.add(hash);
    this.readChatSendRecovery();
    if (this.chatSendRecoveryReadOwed)
      throw new Error("chat send recovery is unread");
    if (this.status.kind !== "ready") this.loadWithFence(fence, false);
    if (!this.removeRetiredSends(fence))
      throw new Error("landing send retirement is held");
    for (const [name, { row }] of this.heldChatSends) {
      if (
        row.outcome !== "confirmed" &&
        credentialAccountHash(row.send.accountId) === hash
      ) {
        this.forgetChatSendRecovery(name);
        if (this.heldChatSends.has(name))
          throw new Error("chat send recovery retirement is not durable");
      }
    }
    // A failed write before rename can leave an older copy in the temp file.
    try {
      this.options.fs.unlink(this.tmpPath);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (!this.syncDirectory())
      throw new Error("landing send retirement is not durable");
    this.emitRetirementChange();
    this.emit();
  }

  resumeAccount(hash: string): void {
    if (this.retiredAccounts.delete(hash) && this.heldChatSends.size > 0)
      this.scheduleRetirementRetry();
  }

  private removeRetiredSends(fence: UndeliveredSendsClearFence): boolean {
    if (this.status.kind !== "ready") return false;
    if (this.retiredAccounts.size === 0) return true;
    const { state } = this.status;
    const stamps = new Map(state.stamps);
    const clearedStampIds = new Set(state.clearedStampIds);
    for (const [id, stamp] of state.stamps) {
      if (!this.isRetiredAccount(stamp.accountId)) continue;
      stamps.delete(id);
      clearedStampIds.delete(id);
    }
    const deliveries = withoutConfirmedDeleteTargets(state);
    const chatSends = state.chatSends.filter(
      ({ accountId }) => !this.isRetiredAccount(accountId),
    );
    if (
      stamps.size === state.stamps.size &&
      deliveries === state.deliveries &&
      chatSends.length === state.chatSends.length
    )
      return true;
    if (
      this.commitAtGeneration(
        { ...state, stamps, clearedStampIds, deliveries, chatSends },
        "retire-account",
        fence.generation,
      )
    )
      return true;
    this.hold("account retirement could not be saved", null);
    return false;
  }

  private isRetiredAccount(accountId: string): boolean {
    return (
      this.retiredAccounts.size > 0 &&
      this.retiredAccounts.has(credentialAccountHash(accountId))
    );
  }

  dispose(): void {
    this.stopLedger();
    this.retry?.cancel();
    this.retry = null;
    this.retirementRetry?.cancel();
    this.retirementRetry = null;
    this.changeListeners.clear();
    this.retirementListeners.clear();
  }

  /** Give associations held in memory a last write when the app quits. */
  flushChatSendRecovery(): void {
    for (const [name, held] of this.heldChatSends) {
      if (!held.written && this.writeChatSendRecovery(name, held.row))
        this.heldChatSends.set(name, { ...held, written: true });
    }
  }

  /** Last chance at quit. A dispatched version can leave its own record. */
  async flushChatDraftsAtQuit(
    removeSubmitted: (drafts: readonly DesktopDraftDelivery[]) => Promise<void>,
  ): Promise<void> {
    if (this.heldChatSends.size === 0) return;
    if (!this.retirementReady()) this.load();
    this.replayHeldChatSends();
    const { retirements } = this.readyState();
    const drafts = [...this.heldChatSends.values()].flatMap(
      ({ row, written }) => {
        if (written || row.outcome === "refused") return [];
        const send = recoveredChatDraftSend(row.send, retirements);
        return send === null
          ? []
          : send.drafts.map((draft) => ({
              ...draft,
              draftId: draft.settlementDraftId ?? draft.draftId,
            }));
      },
    );
    if (drafts.length > 0) await removeSubmitted(drafts);
  }

  /** A change not made by a window's call: a load or a clear. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  attachWindows(live: () => readonly string[]): void {
    this.liveWindows = live;
  }

  windowsChanged(): void {
    const live = new Set(this.liveWindows?.() ?? []);
    for (const windowId of this.acks.keys())
      if (!live.has(windowId)) this.acks.delete(windowId);
    this.prune();
  }

  documentEnded(windowId: string): void {
    this.acks.delete(windowId);
  }

  onRetirementRetryCommitted(
    listener: (id: string, windowId: string | null) => void,
  ): void {
    this.retryCommitted = listener;
  }

  retirementReady(): boolean {
    return (
      this.status.kind === "ready" &&
      !this.indexHeld &&
      !this.chatSendRecoveryReadOwed
    );
  }

  mirroredRetirement(draftId: string): MirroredDraftRetirement | undefined {
    return this.readyState().retirements.entries.get(draftId)?.mirrored;
  }

  /** The admission authority for persisted, mirrored and imported IDs. */
  retiredState(draftId: string): LandingDraftRetiredState {
    if (
      this.status.kind === "ready" &&
      this.status.state.retirements.entries.has(draftId)
    )
      return "retired";
    if (
      this.pendingRetirements.has(draftId) ||
      this.unverifiedLandings.has(draftId) ||
      this.heldConfirmedChatDraftIds().has(draftId)
    )
      return "unknown";
    if (!this.retirementReady())
      return this.freshDraftIds.has(draftId) ? "live" : "unknown";
    return "live";
  }

  retirementSnapshot(): LandingDraftRetirementSnapshot {
    return this.retirementView;
  }

  onRetirementChange(listener: () => void): () => void {
    this.retirementListeners.add(listener);
    return () => {
      this.retirementListeners.delete(listener);
    };
  }

  sentFingerprints(draftId: string): ReadonlySet<string> {
    if (this.status.kind !== "ready") return NO_FINGERPRINTS;
    return new Set(
      this.status.state.deliveries.flatMap((delivery) =>
        delivery.draftId === draftId && delivery.fingerprint !== null
          ? [delivery.fingerprint]
          : [],
      ),
    );
  }

  latestSendSequence(draftId: string): number | null {
    if (this.status.kind !== "ready") return null;
    const { stamps, deliveries } = this.status.state;
    return (
      stamps.get(draftId)?.sendSequence ??
      deliveries.findLast(
        (delivery) =>
          delivery.draftId === draftId && delivery.sendSequence !== null,
      )?.sendSequence ??
      null
    );
  }

  deliveryRevision(): number {
    return this.status.kind === "ready"
      ? this.status.state.deliveryRevision
      : 0;
  }

  /** The window file no longer holds a delivered copy up to `revision`. */
  removalsWritten(revision: number): void {
    if (revision <= this.removalsWrittenUpTo) return;
    this.removalsWrittenUpTo = revision;
    this.prune();
  }

  setAccountRetirementEvidence(ready: () => boolean): void {
    this.accountEvidenceReady = ready;
  }

  accountRetirementEvidenceChanged(): void {
    this.replayHeldChatSends();
    this.emit();
  }

  /** What every window hears: the stamps, and the deliveries still kept. */
  view(): LandingSendsView | null {
    if (
      this.status.kind !== "ready" ||
      !(this.indexHeld
        ? this.options.ledger.unreadIndexAllowsSends?.() === true
        : this.accountEvidenceReady())
    )
      return null;
    return this.viewOf(this.status.state);
  }

  call(
    request: LandingSendsRequest,
    windowId: string | null,
    copies: LandingDraftCopies,
  ): LandingSendsAnswer {
    if (request.kind === "mirrored-draft-revision")
      return unchanged({
        kind: "mirrored-draft-revision",
        ...this.mirroredVersion(request.draftId, request.fingerprint),
      });
    if (request.kind === "retirement-view")
      return unchanged({
        kind: "retirement-view",
        snapshot: this.retirementView,
      });
    if (request.kind === "allocate-draft") {
      const draftId = randomUUID();
      if (!this.retirementReady()) {
        this.freshDraftIds.add(draftId);
        this.emitRetirementChange();
      }
      const heldRevision = this.retirementReady()
        ? null
        : this.retirementView.revision;
      return unchanged({ kind: "draft-allocated", draftId, heldRevision });
    }
    if (request.kind === "check-draft") {
      const state = this.retiredState(request.draftId);
      return state === "unknown"
        ? unchanged({ kind: "unavailable", reason: "the ledger is unread" })
        : unchanged({ kind: "draft-checked", delivered: state === "retired" });
    }
    if (request.kind === "check-recovery-draft") {
      const saved =
        this.retirementReady() && this.accountEvidenceReady()
          ? (copies.recovered?.(request.draftId, request.fingerprint) ?? null)
          : null;
      return unchanged(
        saved === null
          ? { kind: "unavailable", reason: "saved drafts are not ready" }
          : { kind: "recovery-draft-checked", saved },
      );
    }
    if (request.kind === "confirm-chat-draft-sends")
      return this.confirmChatDraftSends(
        request.scope,
        new Set(request.messageIds),
        windowId,
        request.queueEdit,
      );
    if (request.kind === "track-chat-draft-send")
      return this.trackChatDraftSend(request.send);
    if (request.kind === "refuse-chat-draft-send")
      return this.refuseChatDraftSend(request);
    if (request.kind === "queue-edit-proof-targets")
      return this.queueEditProofTargets(request.scope);
    if (request.kind === "observe-queue-edit-drafts")
      return this.observeQueueEditDrafts(
        request.scope,
        request.proofs,
        windowId,
      );
    if (request.kind === "save-successor-draft-owner")
      return this.saveSuccessorDraftOwner(request);
    if (request.kind === "retire-draft")
      return this.retireDraft(request, windowId, request.draftId);
    if (
      request.kind === "settle" &&
      request.outcome === "landed" &&
      this.status.kind !== "ready"
    )
      this.holdUnverifiedLanding(request, windowId);
    if (
      (this.indexHeld || !this.accountEvidenceReady()) &&
      !this.canUseFreshIndexSend(request)
    ) {
      if (
        request.kind === "settle" &&
        request.outcome === "landed" &&
        this.status.kind === "ready"
      ) {
        const { state } = this.status;
        const stamp = state.stamps.get(request.draftId);
        if (stamp?.epicId === request.epicId && stamp.sentAt === request.sentAt)
          return this.settle(request, state, windowId);
      }
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    }
    // A file that could not be read is tried again on every call.
    if (this.status.kind === "held") this.load();
    const status = this.status;
    if (status.kind !== "ready")
      return unchanged({
        kind: "unavailable",
        reason:
          status.kind === "unread" ? "the ledger is unread" : status.reason,
      });
    const { state } = status;
    switch (request.kind) {
      case "list":
        return unchanged({ kind: "listed", view: this.viewOf(state) });
      case "ack":
        if (windowId !== null)
          this.acks.set(
            windowId,
            Math.max(
              this.acks.get(windowId) ?? 0,
              Math.min(request.revision, state.deliveryRevision),
            ),
          );
        this.prune();
        return {
          response: {
            kind: "acknowledged",
            view: this.viewOf(this.readyState()),
          },
          changed: true,
          delivered: null,
        };
      case "resolve-delete-target":
        return this.resolveDeleteTarget(request, state);
      case "confirm-delete":
        return this.confirmDelete(request, state);
      case "stamp":
        return this.stamp(request, windowId, copies, state);
      case "settle":
        return this.settle(request, state, windowId);
    }
  }

  private mirroredVersion(draftId: string, fingerprint: string) {
    return (
      this.options.ledger.mirroredDraftRevision?.(draftId, fingerprint) ?? {
        revision: null,
        currentRevision: 0,
        clearGeneration: this.options.ledger.clearFence()?.generation ?? 0,
      }
    );
  }

  /** An in-flight copy cannot overwrite an edit main admitted after Send. */
  blocksMirroredDraftReplay(write: MirroredDraftReplay): boolean {
    const blocks = (send: TrackedChatSend) =>
      send.drafts.some(
        (draft) =>
          (draft.settlementDraftId ?? draft.draftId) === write.draftId &&
          draft.headRevisionAtDispatch !== undefined &&
          draftVersionAfter(
            {
              revision: write.savedRevision,
              clearGeneration: write.savedClearGeneration,
            },
            {
              sentRevision: Math.max(
                draft.headRevisionAtDispatch,
                draft.sentRevision ?? 0,
              ),
              sentClearGeneration: draft.sentClearGeneration ?? 0,
            },
          ) &&
          (write.mirrored ||
            isSentOrEarlierDraftWrite(
              write.fingerprint,
              write.authoredVersion,
              draft,
            )),
      );
    return (
      this.readyState().chatSends.some(blocks) ||
      [...this.heldChatSends.values()].some(
        ({ row }) => row.outcome !== "refused" && blocks(row.send),
      )
    );
  }

  private trackChatDraftSend(send: ChatDraftSend): LandingSendsAnswer {
    if (
      this.isRetiredAccount(send.accountId) ||
      send.drafts.some(({ target }) => target.accountId !== send.accountId)
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    const state = this.readyState();
    const held = [...this.heldChatSends].find(([, { row }]) =>
      sameChatSendAction(row.send, send),
    );
    const current =
      held?.[1].row.outcome === "refused"
        ? undefined
        : (held?.[1].row.send ??
          state.chatSends.find((row) => sameChatSendAction(row, send)));
    if (current !== undefined) {
      return unchanged(
        JSON.stringify(current.queueEditProof) ===
          JSON.stringify(send.queueEditProof) &&
          JSON.stringify(
            current.drafts.map(
              ({
                sentRevision: _sent,
                sentClearGeneration: _generation,
                sentAuthorship: _authorship,
                settlementDraftId: _settlement,
                settlementHostId: _owner,
                headRevisionAtDispatch: _head,
                ...draft
              }) => draft,
            ),
          ) ===
            JSON.stringify(
              send.drafts.map(
                ({
                  sentRevision: _sent,
                  sentClearGeneration: _generation,
                  sentAuthorship: _authorship,
                  ...draft
                }) => draft,
              ),
            )
          ? { kind: "chat-draft-send-tracked" }
          : { kind: "unavailable", reason: "message already tracked" },
      );
    }
    const captured = {
      ...send,
      drafts: send.drafts.map((draft) => {
        if (draft.fingerprint === undefined) return draft;
        const version = this.mirroredVersion(draft.draftId, draft.fingerprint);
        return {
          ...draft,
          headRevisionAtDispatch: version.currentRevision,
          sentRevision: draft.sentRevision ?? version.revision ?? 0,
          sentClearGeneration:
            draft.sentClearGeneration ?? version.clearGeneration,
        };
      }),
    };
    if (
      !this.retirementReady() ||
      !this.accountEvidenceReady() ||
      held !== undefined ||
      !this.commit(
        { ...state, chatSends: [...state.chatSends, captured] },
        "track-chat-send",
      )
    ) {
      this.holdChatSend(held?.[0], captured, "pending");
    }
    return unchanged({ kind: "chat-draft-send-tracked" });
  }

  private refuseChatDraftSend(
    request: Extract<LandingSendsRequest, { kind: "refuse-chat-draft-send" }>,
  ): LandingSendsAnswer {
    const state = this.readyState();
    const send = {
      ...request.scope,
      messageId: request.messageId,
      queueEdit: request.queueEdit,
    };
    const held = this.decideHeldChatSends(
      request.scope,
      new Set([request.messageId]),
      request.queueEdit,
      "refused",
    );
    if (held) return unchanged({ kind: "chat-draft-send-settled" });
    const chatSends = state.chatSends.filter(
      (row) => !sameChatSendAction(row, send),
    );
    if (
      chatSends.length !== state.chatSends.length &&
      (!this.retirementReady() ||
        !this.commit({ ...state, chatSends }, "track-chat-send"))
    ) {
      const tracked = state.chatSends.find((row) =>
        sameChatSendAction(row, send),
      );
      if (tracked !== undefined)
        this.holdChatSend(undefined, tracked, "refused");
    }
    return unchanged({ kind: "chat-draft-send-settled" });
  }

  private holdChatSend(
    name: string | undefined,
    send: TrackedChatSend,
    outcome: HeldChatSend["outcome"],
  ): void {
    const file = name ?? `chat-draft-send-${randomUUID()}.json`;
    const row: HeldChatSend = { version: 1, send, outcome };
    this.heldChatSends.set(file, {
      row,
      written: this.writeChatSendRecovery(file, row),
    });
    if (outcome === "confirmed") this.emitRetirementChange();
    this.scheduleRetirementRetry();
  }

  private writeChatSendRecovery(name: string, row: HeldChatSend): boolean {
    const path = join(this.options.directory, name);
    try {
      this.options.fs.writeFile(`${path}.tmp`, JSON.stringify(row));
      this.options.fs.rename(`${path}.tmp`, path);
      this.options.fs.syncDirectory(this.options.directory);
      return true;
    } catch {
      // Main still owns the association when both writes fail.
      return false;
    }
  }

  private readChatSendRecovery(): void {
    if (!this.chatSendRecoveryReadOwed) return;
    try {
      const names = this.options.fs.readdir(this.options.directory);
      let unread = false;
      for (const name of names.filter(isChatSendRecoveryFile)) {
        if (this.heldChatSends.has(name)) continue;
        try {
          const text = this.options.fs.readFile(
            join(this.options.directory, name),
          );
          const parsed = heldChatSendSchema.safeParse(JSON.parse(text));
          if (parsed.success)
            this.heldChatSends.set(name, { row: parsed.data, written: true });
          else unread = true;
        } catch (error) {
          if (!isMissing(error)) unread = true;
        }
      }
      this.chatSendRecoveryReadOwed = unread;
    } catch (error) {
      if (isMissing(error)) this.chatSendRecoveryReadOwed = false;
    }
    if (this.chatSendRecoveryReadOwed || this.heldChatSends.size > 0)
      this.scheduleRetirementRetry();
  }

  private decideHeldChatSends(
    scope: ChatDraftSendScope,
    ids: ReadonlySet<string>,
    queueEdit: true | undefined,
    outcome: "confirmed" | "refused",
  ): boolean {
    let found = false;
    for (const [name, { row }] of this.heldChatSends) {
      const { send } = row;
      if (
        send.queueEdit !== queueEdit ||
        !ids.has(send.messageId) ||
        !sameChatDraftScope(send, scope)
      )
        continue;
      found = true;
      if (row.outcome === "pending") this.holdChatSend(name, send, outcome);
    }
    return found;
  }

  private forgetChatSendRecovery(name: string): void {
    try {
      this.options.fs.unlink(join(this.options.directory, name));
      this.options.fs.syncDirectory(this.options.directory);
    } catch (error) {
      if (!isMissing(error)) return;
    }
    this.heldChatSends.delete(name);
  }

  private heldConfirmedChatDraftIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const { row } of this.heldChatSends.values()) {
      if (row.outcome !== "confirmed") continue;
      for (const draft of row.send.drafts)
        ids.add(draft.settlementDraftId ?? draft.draftId);
    }
    return ids;
  }

  private replayHeldChatSends(): boolean {
    if (this.heldChatSends.size === 0) return false;
    this.flushChatSendRecovery();
    if (!this.retirementReady() || !this.accountEvidenceReady()) return false;
    const state = this.readyState();
    let chatSends = state.chatSends;
    for (const { row } of this.heldChatSends.values()) {
      const { send, outcome } = row;
      if (this.isRetiredAccount(send.accountId)) continue;
      const matches = (other: TrackedChatSend): boolean =>
        sameChatSendAction(other, send);
      const current = chatSends.find(matches);
      if (outcome === "refused") {
        if (current !== undefined)
          chatSends = chatSends.filter((other) => !matches(other));
      } else if (current === undefined) {
        const recovered = recoveredChatDraftSend(send, state.retirements);
        if (recovered !== null) chatSends = [...chatSends, recovered];
      }
    }
    if (
      chatSends !== state.chatSends &&
      !this.commit({ ...state, chatSends }, "track-chat-send")
    )
      return false;

    let changed = false;
    for (const [name, { row }] of this.heldChatSends) {
      const { send, outcome } = row;
      if (this.isRetiredAccount(send.accountId)) continue;
      if (outcome === "confirmed") {
        changed =
          this.confirmTrackedChatSends(
            send,
            new Set([send.messageId]),
            null,
            send.queueEdit,
          ).changed || changed;
        if (
          !this.retirementReady() ||
          this.readyState().chatSends.some((other) =>
            sameChatSendAction(other, send),
          )
        )
          continue;
      }
      this.forgetChatSendRecovery(name);
    }
    return changed;
  }

  private holdChatDelivery(
    scope: ChatDraftSendScope,
    messageIds: Iterable<string>,
    queueEdit: true | undefined,
  ): void {
    const key = JSON.stringify([
      scope.accountId,
      scope.hostId,
      scope.epicId,
      scope.chatId,
      queueEdit,
    ]);
    const pending = this.unverifiedChatDeliveries.get(key) ?? {
      scope,
      messageIds: new Set<string>(),
      queueEdit,
    };
    for (const id of messageIds) pending.messageIds.add(id);
    this.unverifiedChatDeliveries.set(key, pending);
  }

  private queueEditProofTargets(scope: ChatDraftSendScope): LandingSendsAnswer {
    if (!this.retirementReady())
      return unchanged({ kind: "unavailable", reason: "the ledger is unread" });
    return unchanged({
      kind: "queue-edit-proof-targets",
      messageIds: [
        ...this.readyState().chatSends,
        ...[...this.heldChatSends.values()].map(({ row }) => row.send),
      ].flatMap((send) =>
        send.queueEdit === true &&
        sameChatDraftScope(send, scope) &&
        send.queueEditProof !== undefined
          ? [send.queueEditProof.messageId]
          : [],
      ),
    });
  }

  private observeQueueEditDrafts(
    scope: ChatDraftSendScope,
    proofs: Iterable<QueueEditDraftProof>,
    windowId: string | null,
  ): LandingSendsAnswer {
    const key = JSON.stringify([
      scope.accountId,
      scope.hostId,
      scope.epicId,
      scope.chatId,
    ]);
    const known = this.retirementReady();
    const observed = known
      ? new Map<string, QueueEditDraftProof>()
      : (this.unverifiedQueueEdits.get(key)?.proofs ??
        new Map<string, QueueEditDraftProof>());
    for (const proof of proofs) observed.set(queueEditProofKey(proof), proof);
    for (const [name, { row }] of this.heldChatSends) {
      const { send } = row;
      if (
        row.outcome === "pending" &&
        send.queueEdit === true &&
        sameChatDraftScope(send, scope) &&
        send.queueEditProof !== undefined &&
        observed.has(queueEditProofKey(send.queueEditProof))
      ) {
        this.holdChatSend(name, send, "confirmed");
      }
    }
    if (!known) {
      this.unverifiedQueueEdits.set(key, { scope, proofs: observed });
      return unchanged({ kind: "unavailable", reason: "the ledger is unread" });
    }
    const actions = this.readyState().chatSends.flatMap((send) =>
      send.queueEdit === true &&
      sameChatDraftScope(send, scope) &&
      send.queueEditProof !== undefined &&
      observed.has(queueEditProofKey(send.queueEditProof))
        ? [send.messageId]
        : [],
    );
    return this.confirmChatDraftSends(scope, new Set(actions), windowId, true);
  }

  private replayChatDeliveries(): boolean {
    if (!this.retirementReady()) return false;
    let changed = false;
    for (const [key, evidence] of [...this.unverifiedQueueEdits]) {
      this.unverifiedQueueEdits.delete(key);
      changed =
        this.observeQueueEditDrafts(
          evidence.scope,
          evidence.proofs.values(),
          null,
        ).changed || changed;
    }
    for (const [key, evidence] of [...this.unverifiedChatDeliveries]) {
      this.unverifiedChatDeliveries.delete(key);
      changed =
        this.confirmChatDraftSends(
          evidence.scope,
          evidence.messageIds,
          null,
          evidence.queueEdit,
        ).changed || changed;
    }
    return changed;
  }

  private confirmChatDraftSends(
    scope: ChatDraftSendScope,
    messageIds: ReadonlySet<string>,
    windowId: string | null,
    queueEdit: true | undefined,
  ): LandingSendsAnswer {
    const held = this.decideHeldChatSends(
      scope,
      messageIds,
      queueEdit,
      "confirmed",
    );
    const replayed =
      (held ||
        (this.heldChatSends.size > 0 &&
          this.readyState().chatSends.some(
            (send) =>
              send.queueEdit === queueEdit &&
              messageIds.has(send.messageId) &&
              sameChatDraftScope(send, scope),
          ))) &&
      this.replayHeldChatSends();
    const answer = this.confirmTrackedChatSends(
      scope,
      messageIds,
      windowId,
      queueEdit,
    );
    return replayed ? { ...answer, changed: true } : answer;
  }

  private confirmTrackedChatSends(
    scope: ChatDraftSendScope,
    messageIds: ReadonlySet<string>,
    windowId: string | null,
    queueEdit: true | undefined,
  ): LandingSendsAnswer {
    if (!this.retirementReady()) {
      this.holdChatDelivery(scope, messageIds, queueEdit);
      return unchanged({ kind: "unavailable", reason: "the ledger is unread" });
    }
    let changed = false;
    const candidates = this.readyState()
      .chatSends.filter(
        (send) =>
          messageIds.has(send.messageId) &&
          send.queueEdit === queueEdit &&
          sameChatDraftScope(send, scope),
      )
      .map((send) => send.messageId);
    for (const messageId of candidates) {
      if (this.status.kind !== "ready") {
        this.holdChatDelivery(scope, [messageId], queueEdit);
        continue;
      }
      // A preceding confirmation can redirect another send in this batch.
      const send = this.status.state.chatSends.find(
        (row) =>
          row.messageId === messageId &&
          row.queueEdit === queueEdit &&
          sameChatDraftScope(row, scope),
      );
      if (send === undefined) continue;
      for (const {
        draftId: sourceId,
        settlementDraftId,
        settlementHostId,
        target,
        fingerprint,
        sentRevision,
        sentClearGeneration,
        sentAuthorship,
      } of send.drafts) {
        const draftId = settlementDraftId ?? sourceId;
        if (this.readyState().retirements.entries.has(draftId)) continue;
        if (this.pendingRetirements.has(draftId)) {
          this.holdChatDelivery(scope, [send.messageId], queueEdit);
          continue;
        }
        const answer = this.retireDraft(
          {
            kind: "retire-draft",
            draftId,
            deleteTarget: {
              ...target,
              hostId: settlementHostId ?? target.hostId,
            },
            hostDeleted: false,
            hostDelivered: true,
            clearRevision: 0,
            fingerprint,
            sentRevision,
            sentClearGeneration,
            sentAuthorship,
          },
          windowId,
          sourceId,
        );
        if (
          answer.response.kind === "unavailable" &&
          ![...this.heldChatSends.values()].some(({ row }) =>
            sameChatSendAction(row.send, send),
          )
        ) {
          this.holdChatSend(undefined, send, "confirmed");
        }
        changed ||= answer.changed;
      }
    }
    return {
      response: { kind: "chat-draft-send-settled" },
      changed,
      delivered: null,
    };
  }

  private saveSuccessorDraftOwner(
    request: Extract<
      LandingSendsRequest,
      { kind: "save-successor-draft-owner" }
    >,
  ): LandingSendsAnswer {
    const { draftId, hostId, accountId, clearRevision } = request;
    const saved = unchanged({ kind: "successor-draft-owner-saved" });
    const unavailable = unchanged({
      kind: "unavailable",
      reason: "successor owner not saved",
    });
    if (this.retiredState(draftId) !== "live") return unavailable;
    const state = this.readyState();
    const tracked = state.chatSends
      .filter((send) => send.accountId === accountId)
      .flatMap((send) => send.drafts)
      .filter((draft) => draft.settlementDraftId === draftId);
    if (tracked.length === 0) return saved;
    if (
      this.options.ledger.clearFence()?.revision !== clearRevision ||
      this.isRetiredAccount(accountId) ||
      !this.accountEvidenceReady()
    )
      return unavailable;
    if (
      tracked.some(
        (draft) =>
          draft.settlementHostId !== undefined &&
          draft.settlementHostId !== hostId,
      )
    )
      return unavailable;
    const chatSends = withSuccessorOwners(state.chatSends, (id, account) =>
      id === draftId && account === accountId ? hostId : null,
    );
    return chatSends === state.chatSends ||
      this.commit({ ...state, chatSends }, "save-successor-draft-owner")
      ? saved
      : unavailable;
  }

  /** Capture owners already recorded in preferences before their rows are cleared. */
  preserveMirroredDraftOwnersForClear(
    ownerSourcesReadable: boolean,
  ): "saved" | "stage" | "owner-unread" {
    if (!this.retirementReady())
      return ownerSourcesReadable ? "stage" : "owner-unread";
    const state = this.readyState();
    const chatSends = withSuccessorOwners(state.chatSends, (draftId) =>
      this.knownMirroredDraftOwner(draftId),
    );
    if (
      !ownerSourcesReadable &&
      chatSends.some((send) =>
        send.drafts.some(
          (draft) =>
            draft.settlementDraftId !== undefined &&
            draft.settlementHostId === undefined,
        ),
      )
    )
      return "owner-unread";
    return chatSends === state.chatSends ||
      this.commit({ ...state, chatSends }, "save-successor-draft-owner")
      ? "saved"
      : "stage";
  }

  private successorDeleteTarget(
    draftId: string,
    sourceId: string,
    target: LandingDraftDeleteTarget,
  ): LandingDraftDeleteTarget {
    if (draftId === sourceId) return target;
    const owner = this.knownMirroredDraftOwner(draftId);
    return owner === null ? target : { ...target, hostId: owner };
  }

  private knownMirroredDraftOwner(draftId: string): string | null {
    return (
      this.options.ledger.mirroredDraftOwner?.(draftId) ??
      this.options.ledger.clearedMirroredDraftOwner?.(draftId) ??
      null
    );
  }

  private canUseFreshIndexSend(request: LandingSendsRequest): boolean {
    if (
      !this.indexHeld ||
      this.options.ledger.unreadIndexAllowsSends?.() !== true
    )
      return false;
    switch (request.kind) {
      case "list":
        return true;
      case "stamp":
      case "settle":
        return this.freshDraftIds.has(request.draftId);
      default:
        return false;
    }
  }

  private deliveryDraftId(request: RetireDraftRequest): string {
    let id = request.draftId;
    const { sentRevision, sentClearGeneration, fingerprint } = request;
    if (sentRevision === undefined || fingerprint === undefined) return id;
    const version = {
      revision: sentRevision,
      clearGeneration: sentClearGeneration ?? 0,
    };
    const { entries } = this.readyState().retirements;
    const visited = new Set([id]);
    let earlier = entries.get(id)?.mirrored;
    while (earlier !== undefined && draftVersionAfter(version, earlier)) {
      if (visited.has(earlier.successorId)) break;
      id = earlier.successorId;
      visited.add(id);
      earlier = entries.get(id)?.mirrored;
    }
    return id;
  }

  private retireDraft(
    request: RetireDraftRequest,
    windowId: string | null,
    sourceId: string,
  ): LandingSendsAnswer {
    const { hostDeleted, clearRevision, legacy } = request;
    const confirmedDelivery =
      request.hostDelivered === true && request.deleteTarget !== null;
    const draftId = confirmedDelivery
      ? this.deliveryDraftId(request)
      : request.draftId;
    const deleteTarget =
      request.deleteTarget === null
        ? null
        : this.successorDeleteTarget(draftId, sourceId, request.deleteTarget);
    if (
      !confirmedDelivery &&
      legacy === undefined &&
      !this.accountEvidenceReady()
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    const fence = this.options.ledger.clearFence();
    const retiredAccount =
      deleteTarget !== null && this.isRetiredAccount(deleteTarget.accountId);
    if (
      legacy === undefined &&
      (retiredAccount ||
        (!confirmedDelivery && fence?.revision !== clearRevision))
    ) {
      return unchanged(
        fence === null
          ? { kind: "unavailable", reason: "the ledger is unread" }
          : { kind: "stale", view: this.viewOf(this.readyState()) },
      );
    }
    const target = retiredAccount ? null : deleteTarget;
    const pending = this.pendingRetirements.get(draftId);
    const confirmedAt = hostDeleted
      ? (legacy?.confirmedAt ??
        pending?.confirmedAt ??
        this.options.clock.now())
      : null;
    if (
      legacy !== undefined &&
      pending !== undefined &&
      (confirmedAt === null || pending.confirmedAt !== null) &&
      (target === null || pending.delivery?.deleteTarget != null)
    )
      return unchanged({ kind: "unavailable", reason: "retirement not saved" });
    // An ordinary discard cannot confirm someone else's outstanding delete.
    const confirmation =
      legacy === undefined &&
      this.readyState().deliveries.some((row) => row.draftId === draftId)
        ? null
        : confirmedAt;
    return this.saveRetirement(
      draftId,
      {
        confirmedAt: confirmation,
        windowId,
        fingerprint: request.fingerprint,
        sentRevision: request.sentRevision,
        sentClearGeneration: request.sentClearGeneration,
        sentAuthorship: request.sentAuthorship,
        delivery: hostDeleted
          ? null
          : {
              draftId,
              epicId: null,
              sendSequence: null,
              deleteTarget: target,
              fingerprint: null,
              cleared: false,
            },
      },
      "retire-draft",
    );
  }

  private saveRetirement(
    draftId: string,
    intent: PendingRetirement,
    what: "retire-draft" | "settle",
  ): LandingSendsAnswer {
    const pending = this.pendingRetirements.get(draftId);
    const nextIntent =
      pending === undefined
        ? intent
        : {
            ...pending,
            delivery:
              pending.delivery?.epicId != null
                ? pending.delivery
                : (intent.delivery ?? pending.delivery),
            confirmedAt: pending.confirmedAt ?? intent.confirmedAt,
            fingerprint: pending.fingerprint ?? intent.fingerprint,
            sentRevision: pending.sentRevision ?? intent.sentRevision,
            sentClearGeneration:
              pending.sentClearGeneration ?? intent.sentClearGeneration,
            sentAuthorship: pending.sentAuthorship ?? intent.sentAuthorship,
          };
    const before = this.readyState();
    const wasRetired = before.retirements.entries.has(draftId);
    const cleared =
      before.clearedStampIds.has(draftId) ||
      nextIntent.delivery?.cleared === true;
    this.pendingRetirements.set(draftId, nextIntent);
    if (this.persistRetirement(draftId, nextIntent, what)) {
      if (what === "retire-draft") this.prune();
      return {
        response: {
          kind:
            what === "retire-draft"
              ? "draft-retired"
              : cleared
                ? "stale"
                : "settled",
          view: this.viewOf(this.readyState()),
        },
        changed: this.readyState() !== before,
        delivered: wasRetired ? null : draftId,
      };
    }
    if (!this.retirementView.pendingIds?.includes(draftId))
      this.emitRetirementChange();
    this.scheduleRetirementRetry();
    return unchanged({ kind: "unavailable", reason: "retirement not saved" });
  }

  private persistRetirement(
    draftId: string,
    intent: PendingRetirement,
    what: "retire-draft" | "settle",
  ): boolean {
    const mayWriteUnderUnreadIndex =
      this.indexHeld &&
      this.options.ledger.unreadIndexAllowsSends?.() === true &&
      intent.delivery?.epicId != null &&
      this.freshDraftIds.has(draftId);
    if (
      this.status.kind !== "ready" ||
      ((this.indexHeld || !this.accountEvidenceReady()) &&
        !mayWriteUnderUnreadIndex)
    )
      return false;
    const { state } = this.status;
    const { delivery, confirmedAt } = intent;
    const retired = state.retirements.entries.has(draftId);
    let retirements = retireLandingDraftId(
      state.retirements,
      draftId,
      intent.fingerprint === undefined || intent.sentRevision === undefined
        ? undefined
        : {
            fingerprint: intent.fingerprint,
            sentRevision: intent.sentRevision,
            sentClearGeneration: intent.sentClearGeneration ?? 0,
            ...(intent.sentAuthorship === undefined
              ? {}
              : { sentAuthorship: intent.sentAuthorship }),
            successorId: randomUUID(),
          },
    );
    if (confirmedAt !== null)
      retirements = confirmLandingDraftHostDelete(
        retirements,
        draftId,
        confirmedAt,
      );
    const stamp = state.stamps.get(draftId);
    const settles =
      delivery?.epicId != null && stamp?.epicId === delivery.epicId;
    const target = delivery?.deleteTarget ?? null;
    const resolveTarget =
      target !== null &&
      !this.isRetiredAccount(target.accountId) &&
      confirmedAt === null &&
      !hostDeleteConfirmed(state, draftId) &&
      state.deliveries.some(
        (row) => row.draftId === draftId && row.deleteTarget === null,
      );
    const chatSends = redirectChatSends(state.chatSends, retirements, draftId);
    if (
      retirements !== state.retirements ||
      settles ||
      resolveTarget ||
      chatSends !== state.chatSends
    ) {
      const stamps = new Map(state.stamps);
      const clearedStampIds = new Set(state.clearedStampIds);
      const cleared = settles && clearedStampIds.delete(draftId);
      if (settles) stamps.delete(draftId);
      const revision = state.deliveryRevision + (retired ? 0 : 1);
      const next: LandingSendsState = {
        ...state,
        stamps,
        clearedStampIds,
        retirements,
        chatSends,
        deliveryRevision: revision,
        deliveries: resolveTarget
          ? state.deliveries.map((row) =>
              row.draftId === draftId && row.deleteTarget === null
                ? { ...row, deleteTarget: target }
                : row,
            )
          : retired || delivery === null || confirmedAt !== null
            ? state.deliveries
            : [
                ...state.deliveries,
                { ...delivery, cleared: cleared || delivery.cleared, revision },
              ],
      };
      if (!this.commit(next, what)) return false;
    }
    this.pendingRetirements.delete(draftId);
    if (this.retirementView.pendingIds?.includes(draftId))
      this.emitRetirementChange();
    return true;
  }

  private scheduleRetirementRetry(): void {
    if (this.retirementRetry !== null) return;
    const delay = Math.min(
      RETRY_BASE_MS * 2 ** this.retirementRetryAttempt,
      RETRY_MAX_MS,
    );
    this.retirementRetryAttempt += 1;
    this.retirementRetry = this.options.clock.schedule(delay, () => {
      this.retirementRetry = null;
      if (this.status.kind !== "ready" && this.retry === null) this.load();
      const chatSendRecoveryWasUnread = this.chatSendRecoveryReadOwed;
      this.readChatSendRecovery();
      if (this.replayHeldChatSends()) this.emit();
      if (chatSendRecoveryWasUnread && !this.chatSendRecoveryReadOwed)
        this.emitRetirementChange();
      for (const [id, intent] of this.pendingRetirements) {
        const what =
          intent.delivery?.epicId != null ? "settle" : "retire-draft";
        const before = this.readyState();
        if (!this.persistRetirement(id, intent, what)) continue;
        if (!before.retirements.entries.has(id))
          this.retryCommitted?.(id, intent.windowId);
        if (this.readyState() !== before) this.emit();
      }
      if (this.replayChatDeliveries()) this.emit();
      if (
        this.pendingRetirements.size > 0 ||
        [...this.heldChatSends.values()].some(
          ({ row, written }) =>
            !written || !this.isRetiredAccount(row.send.accountId),
        ) ||
        this.chatSendRecoveryReadOwed
      )
        this.scheduleRetirementRetry();
      else this.retirementRetryAttempt = 0;
    });
  }

  private stamp(
    request: Extract<LandingSendsRequest, { readonly kind: "stamp" }>,
    windowId: string | null,
    copies: LandingDraftCopies,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    if (state.stamps.has(request.draftId))
      return unchanged({ kind: "sending", view: this.viewOf(state) });
    if (
      windowId === null ||
      this.isRetiredAccount(request.stamp.accountId) ||
      this.retiredState(request.draftId) !== "live" ||
      copies.fingerprint(windowId, request.draftId) !==
        request.stamp.fingerprint
    )
      return unchanged({ kind: "changed", view: this.viewOf(state) });
    const sendSequence = state.sendSequence + 1;
    const stamp: StoredStamp = { ...request.stamp, sendSequence };
    const stamps = new Map(state.stamps);
    stamps.set(request.draftId, stamp);
    const next: LandingSendsState = { ...state, stamps, sendSequence };
    if (!this.commit(next, "stamp"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: { kind: "stamped", view: this.viewOf(this.readyState()) },
      changed: true,
      delivered: null,
    };
  }

  private settle(
    request: Extract<LandingSendsRequest, { readonly kind: "settle" }>,
    state: LandingSendsState,
    windowId: string | null,
  ): LandingSendsAnswer {
    const stamp = state.stamps.get(request.draftId);
    if (
      stamp === undefined ||
      stamp.epicId !== request.epicId ||
      stamp.sentAt !== request.sentAt
    ) {
      // A landing main saved, whose answer was lost, is answered again.
      const repeated =
        request.outcome === "landed" &&
        state.deliveries.some(
          (delivery) =>
            delivery.draftId === request.draftId &&
            delivery.epicId === request.epicId &&
            !delivery.cleared,
        );
      return unchanged({
        kind: repeated ? "settled" : "stale",
        view: this.viewOf(state),
      });
    }
    if (request.outcome === "landed")
      return this.saveRetirement(
        request.draftId,
        this.landedIntent(request.draftId, stamp, state, windowId),
        "settle",
      );
    if (this.pendingRetirements.has(request.draftId))
      return unchanged({ kind: "unavailable", reason: "retirement not saved" });
    const stamps = new Map(state.stamps);
    stamps.delete(request.draftId);
    const clearedStampIds = new Set(state.clearedStampIds);
    const cleared = clearedStampIds.delete(request.draftId);
    if (!this.commit({ ...state, stamps, clearedStampIds }, "settle"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: {
        kind: cleared ? "stale" : "settled",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
      delivered: null,
    };
  }

  private holdUnverifiedLanding(
    request: SettleRequest,
    windowId: string | null,
  ): void {
    const { draftId, epicId, sentAt } = request;
    const byStamp =
      this.unverifiedLandings.get(draftId) ?? new Map<string, string | null>();
    const wasHeld = byStamp.size > 0;
    byStamp.set(JSON.stringify([epicId, sentAt]), windowId);
    this.unverifiedLandings.set(draftId, byStamp);
    if (!wasHeld) this.emitRetirementChange();
  }

  private recoverUnverifiedLandings(state: LandingSendsState): void {
    for (const [draftId, results] of this.unverifiedLandings) {
      const stamp = state.stamps.get(draftId);
      if (stamp === undefined) continue;
      const windowId = results.get(
        JSON.stringify([stamp.epicId, stamp.sentAt]),
      );
      if (windowId === undefined) continue;
      const intent = this.landedIntent(draftId, stamp, state, windowId);
      const pending = this.pendingRetirements.get(draftId);
      this.pendingRetirements.set(draftId, {
        ...intent,
        confirmedAt: pending?.confirmedAt ?? null,
      });
    }
    this.unverifiedLandings.clear();
    if (this.pendingRetirements.size > 0) this.scheduleRetirementRetry();
  }

  private landedIntent(
    draftId: string,
    stamp: StoredStamp,
    state: LandingSendsState,
    windowId: string | null,
  ): PendingRetirement {
    return {
      confirmedAt: null,
      windowId,
      delivery: {
        draftId,
        epicId: stamp.epicId,
        sendSequence: stamp.sendSequence,
        fingerprint: stamp.fingerprint,
        deleteTarget: {
          hostId: stamp.draftHostId ?? stamp.hostId,
          accountId: stamp.accountId,
        },
        cleared: state.clearedStampIds.has(draftId),
      },
    };
  }

  private resolveDeleteTarget(
    {
      draftId,
      hostId,
      accountId,
    }: Extract<LandingSendsRequest, { readonly kind: "resolve-delete-target" }>,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    if (
      this.isRetiredAccount(accountId) ||
      hostDeleteConfirmed(state, draftId) ||
      !state.deliveries.some(
        (delivery) =>
          delivery.draftId === draftId && delivery.deleteTarget === null,
      )
    )
      return unchanged({ kind: "stale", view: this.viewOf(state) });
    const next = {
      ...state,
      deliveries: state.deliveries.map((delivery) =>
        delivery.draftId === draftId && delivery.deleteTarget === null
          ? { ...delivery, deleteTarget: { hostId, accountId } }
          : delivery,
      ),
    };
    if (!this.commit(next, "resolve-delete-target"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    return {
      response: {
        kind: "delete-target-resolved",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
      delivered: null,
    };
  }

  private confirmDelete(
    request: Extract<LandingSendsRequest, { readonly kind: "confirm-delete" }>,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    const delivery = state.deliveries.find(
      ({ draftId, revision }) =>
        draftId === request.draftId && revision === request.revision,
    );
    if (
      delivery?.deleteTarget?.hostId !== request.hostId ||
      delivery.deleteTarget.accountId !== request.accountId ||
      delivery.deleteTarget.retract !== request.retract ||
      !this.final(delivery.revision)
    )
      return unchanged({ kind: "stale", view: this.viewOf(state) });
    const retirements = confirmLandingDraftHostDelete(
      state.retirements,
      request.draftId,
      this.options.clock.now(),
    );
    if (retirements === state.retirements)
      return unchanged({ kind: "delete-confirmed", view: this.viewOf(state) });
    if (!this.commit({ ...state, retirements }, "confirm-delete"))
      return unchanged({ kind: "unavailable", reason: "not saved" });
    this.prune();
    return {
      response: {
        kind: "delete-confirmed",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
      delivered: null,
    };
  }

  private final(revision: number): boolean {
    const live = this.liveWindows?.() ?? [];
    return (
      live.length > 0 &&
      live.every((windowId) => (this.acks.get(windowId) ?? 0) >= revision)
    );
  }

  private prune(): void {
    if (this.status.kind !== "ready") return;
    const { state } = this.status;
    const scrubbed = withoutConfirmedDeleteTargets(state);
    const deliveries = scrubbed.filter(
      ({ draftId, revision }) =>
        revision > this.removalsWrittenUpTo ||
        !hostDeleteConfirmed(state, draftId),
    );
    const next = boundRetirements(
      { ...state, deliveries },
      this.options.clock.now(),
    );
    if (
      scrubbed !== state.deliveries ||
      deliveries.length !== state.deliveries.length ||
      next.retirements !== state.retirements
    )
      this.commit(next, "prune");
  }

  private viewOf(state: LandingSendsState): LandingSendsView {
    const stamps = [...state.stamps]
      .filter(([id]) => !this.indexHeld || this.freshDraftIds.has(id))
      .map(
        ([id, { sendSequence: _sequence, ...stamp }]) => [id, stamp] as const,
      );
    return {
      coverage: this.indexHeld ? "fresh-only" : "complete",
      stamps: Object.fromEntries(
        stamps.filter(([id]) => !state.clearedStampIds.has(id)),
      ),
      clearedStamps: Object.fromEntries(
        stamps.filter(([id]) => state.clearedStampIds.has(id)),
      ),
      retiredDraftIds: [...state.retirements.entries.keys()],
      deliveryRevision: state.deliveryRevision,
      deliveries: state.deliveries
        .filter(
          ({ draftId }) => !this.indexHeld || this.freshDraftIds.has(draftId),
        )
        .map(({ draftId, revision, deleteTarget }) => ({
          draftId,
          revision,
          deleteTarget: hostDeleteConfirmed(state, draftId)
            ? null
            : deleteTarget,
          final: this.final(revision),
        })),
    };
  }

  private readyState(): LandingSendsState {
    return this.status.kind === "ready" ? this.status.state : EMPTY_STATE;
  }

  /** Clear removes local drafts while their creates can still land. */
  private acceptClear(): void {
    // A read retry can publish window rows synchronously. Let the Clear
    // listeners discard their old snapshots before normal read recovery.
    const wasIndexHeld = this.indexHeld;
    this.indexHeld = false;
    this.freshDraftIds.clear();
    if (this.status.kind !== "ready") {
      this.emitRetirementChange();
      return;
    }
    const { state } = this.status;
    const cleared = {
      ...state,
      clearedStampIds: new Set(state.stamps.keys()),
    };
    // The ledger cutoff also marks these stamps on reload if this write fails.
    if (!this.commit(cleared, "clear") && this.retirementReady())
      this.status = { kind: "ready", state: cleared };
    if (wasIndexHeld) this.emitRetirementChange();
    this.emit();
  }

  /** Publish the new ledger only after rename and directory sync. */
  private commit(proposed: LandingSendsState, what: LandingSendWrite): boolean {
    const fence = this.options.ledger.clearFence();
    const generation =
      fence?.generation ??
      (this.indexHeld && this.options.ledger.unreadIndexAllowsSends?.() === true
        ? this.fileGeneration
        : null);
    return (
      generation !== null && this.commitAtGeneration(proposed, what, generation)
    );
  }

  private commitAtGeneration(
    proposed: LandingSendsState,
    what: LandingSendWrite,
    generation: number,
  ): boolean {
    const deliveries = withoutConfirmedDeleteTargets(proposed);
    const scrubbed =
      deliveries === proposed.deliveries
        ? proposed
        : { ...proposed, deliveries };
    const next =
      what === "prune"
        ? scrubbed
        : boundRetirements(scrubbed, this.options.clock.now());
    try {
      this.options.fs.writeFile(this.tmpPath, fileText(next, generation));
      this.options.fs.rename(this.tmpPath, this.path);
    } catch (error) {
      const retries = this.writeFailures.get(what);
      if (retries === undefined) {
        this.options.logger.warn("[landing-sends] could not save", {
          what,
          error: loggableError(error),
        });
      } else if (retries % DESKTOP_STATE_FAULT_LOG_EVERY === 0) {
        this.options.logger.warn("[landing-sends] still could not save", {
          what,
          retries,
          error: loggableError(error),
        });
      }
      this.writeFailures.set(what, (retries ?? 0) + 1);
      return false;
    }
    if (!this.syncDirectory()) return false;
    if (this.writeFailures.delete(what))
      this.options.logger.info("[landing-sends] saved again", { what });
    const previous = this.status.kind === "ready" ? this.status.state : null;
    this.status = { kind: "ready", state: next };
    this.fileGeneration = generation;
    if (
      next.retirements.hardCapActive &&
      previous?.retirements.hardCapActive !== true
    )
      this.options.logger.warn(
        "[landing-sends] retirement ledger hard cap reached",
        {
          code: "RETIREMENT_LEDGER_HARD_CAP",
        },
      );
    if (previous !== null && next.retirements !== previous.retirements)
      this.emitRetirementChange();
    return true;
  }

  private syncDirectory(): boolean {
    try {
      this.options.fs.syncDirectory(dirname(this.path));
      this.pendingDirectorySync = false;
      return true;
    } catch (error) {
      this.pendingDirectorySync = true;
      this.hold("could not sync the containing directory", error);
      return false;
    }
  }

  /**
   * Serve nothing until the file reads. A window's call reads it again, so
   * only entering the hold is logged, and every so many retries after.
   */
  private hold(reason: string, error: unknown): void {
    const wasReady = this.status.kind === "ready";
    if (this.status.kind !== "held")
      this.options.logger.warn("[landing-sends] not served", {
        reason,
        error: loggableError(error),
      });
    this.status = { kind: "held", reason };
    if (wasReady) {
      this.emitRetirementChange();
      this.emit();
    }
    if (this.retry !== null) return;
    if (
      this.retryAttempt > 0 &&
      this.retryAttempt % DESKTOP_STATE_FAULT_LOG_EVERY === 0
    )
      this.options.logger.warn("[landing-sends] still not served", {
        reason,
        retries: this.retryAttempt,
      });
    const delay = Math.min(
      RETRY_BASE_MS * 2 ** this.retryAttempt,
      RETRY_MAX_MS,
    );
    this.retryAttempt += 1;
    this.retry = this.options.clock.schedule(delay, () => {
      this.retry = null;
      if (this.status.kind === "held") this.load();
    });
  }

  private emitRetirementChange(): void {
    const previous = this.retirementView;
    const entries =
      this.status.kind === "ready"
        ? this.status.state.retirements.entries
        : null;
    const heldIds = this.indexHeld
      ? [...this.freshDraftIds].filter((id) => entries?.has(id))
      : [];
    const pendingIds = [
      ...new Set([
        ...this.pendingRetirements.keys(),
        ...this.unverifiedLandings.keys(),
        ...this.heldConfirmedChatDraftIds(),
      ]),
    ].filter((id) => !entries?.has(id));
    pendingIds.push(...heldIds);
    const retiredEntries = this.retirementReady() ? entries : null;
    const freshIds = retiredEntries === null ? [...this.freshDraftIds] : [];
    const previousFresh = previous.freshIds ?? [];
    const previousPending = previous.pendingIds ?? [];
    const membershipChanged =
      retiredEntries === null
        ? previous.retiredIds !== null
        : previous.retiredIds === null ||
          previous.retiredIds.length !== retiredEntries.size ||
          previous.retiredIds.some((id) => !retiredEntries.has(id));
    if (
      membershipChanged ||
      pendingIds.length !== previousPending.length ||
      pendingIds.some((id, index) => id !== previousPending[index]) ||
      freshIds.length !== previousFresh.length ||
      freshIds.some((id, index) => id !== previousFresh[index])
    ) {
      this.retirementView = {
        revision: previous.revision + 1,
        retiredIds: retiredEntries === null ? null : [...retiredEntries.keys()],
        ...(retiredEntries === null
          ? {
              heldSinceRevision:
                previous.retiredIds === null
                  ? (previous.heldSinceRevision ?? previous.revision)
                  : previous.revision + 1,
            }
          : {}),
        ...(pendingIds.length > 0 ? { pendingIds } : {}),
        ...(freshIds.length > 0 ? { freshIds } : {}),
      };
    }
    for (const listener of [...this.retirementListeners]) listener();
  }

  private emit(): void {
    for (const listener of [...this.changeListeners]) listener();
  }
}

const NO_FINGERPRINTS: ReadonlySet<string> = new Set();

const ACCOUNT_EVIDENCE_UNAVAILABLE: LandingSendsResponse = {
  kind: "unavailable",
  reason: "account retirements are unread",
};

function unchanged(response: LandingSendsResponse): LandingSendsAnswer {
  return { response, changed: false, delivered: null };
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function boundRetirements(
  state: LandingSendsState,
  now: number,
): LandingSendsState {
  const retirements = trimLandingDraftRetirements(state.retirements, now);
  if (retirements === state.retirements) return state;
  return {
    ...state,
    retirements,
    deliveries: state.deliveries.filter(({ draftId }) =>
      retirements.entries.has(draftId),
    ),
  };
}

function hostDeleteConfirmed(
  state: LandingSendsState,
  draftId: string,
): boolean {
  return state.retirements.entries.get(draftId)?.hostDeleteConfirmedAt != null;
}

function withoutConfirmedDeleteTargets(
  state: LandingSendsState,
): readonly StoredDelivery[] {
  const deliveries = state.deliveries.map((delivery) =>
    delivery.deleteTarget !== null &&
    hostDeleteConfirmed(state, delivery.draftId)
      ? { ...delivery, deleteTarget: null }
      : delivery,
  );
  return deliveries.some(
    (delivery, index) => delivery !== state.deliveries[index],
  )
    ? deliveries
    : state.deliveries;
}

function fileText(state: LandingSendsState, generation: number): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    body: {
      stamps: Object.fromEntries(state.stamps),
      chatSends: state.chatSends,
      sendSequence: state.sendSequence,
      deliveries: state.deliveries,
      deliveryRevision: state.deliveryRevision,
      clearedStampIds: [...state.clearedStampIds],
      retirements: {
        sequence: state.retirements.sequence,
        hardCapActive: state.retirements.hardCapActive,
        entries: Object.fromEntries(state.retirements.entries),
      },
    },
  })}\n`;
}

type ParsedFile =
  | {
      readonly kind: "ok";
      readonly state: LandingSendsState;
      readonly generation: number;
    }
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable"; readonly reason: string };

function parseFile(
  text: string | null,
  cutoff: number,
  now: number,
): ParsedFile {
  if (text === null) return { kind: "ok", state: EMPTY_STATE, generation: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "unreadable", reason: "not JSON" };
  }
  if (!isRecord(parsed) || typeof parsed.formatVersion !== "number")
    return { kind: "unreadable", reason: "no format version" };
  if (parsed.formatVersion > FORMAT_VERSION) return { kind: "newer" };
  const body = parsed.body;
  if (
    (parsed.formatVersion !== 1 && parsed.formatVersion !== FORMAT_VERSION) ||
    !isRecord(body) ||
    !isRecord(body.stamps) ||
    !Array.isArray(body.deliveries)
  )
    return { kind: "unreadable", reason: "bad envelope" };
  const generation =
    typeof parsed.generation === "number" &&
    Number.isSafeInteger(parsed.generation)
      ? parsed.generation
      : 0;
  const deliveryRevision =
    typeof body.deliveryRevision === "number" &&
    Number.isSafeInteger(body.deliveryRevision)
      ? body.deliveryRevision
      : 0;
  const { stamps, deliveries, sendSequence } = readSentDrafts(
    body.stamps,
    body.deliveries,
    body.sendSequence,
  );
  const clearedStampIds =
    generation < cutoff
      ? new Set(stamps.keys())
      : parseIds(body.clearedStampIds);
  const retirements =
    parsed.formatVersion === 1 && body.retirements === undefined
      ? migrateLandingDraftRetirements(
          deliveries.map(({ draftId }) => draftId),
          parseIds(body.retiredDraftIds),
          now,
        )
      : readLandingDraftRetirements(body.retirements, now);
  if (
    retirements === null ||
    deliveries.some(({ draftId }) => !retirements.entries.has(draftId))
  )
    return { kind: "unreadable", reason: "bad draft retirements" };
  return {
    kind: "ok",
    generation,
    state: {
      stamps,
      chatSends: readChatDraftSends(body.chatSends),
      sendSequence,
      deliveries,
      deliveryRevision,
      clearedStampIds,
      retirements,
    },
  };
}

function redirectChatSends(
  sends: readonly TrackedChatSend[],
  retirements: LandingDraftRetirements,
  retiredId: string,
): readonly TrackedChatSend[] {
  const retirement = retirements.entries.get(retiredId)?.mirrored;
  const remaining = sends.flatMap((send) => {
    const drafts = send.drafts.map((draft) =>
      redirectSentVersion(draft, retiredId, retirement),
    );
    if (
      drafts.every((draft) =>
        retirements.entries.has(draft.settlementDraftId ?? draft.draftId),
      )
    )
      return [];
    return [
      drafts.every((draft, index) => draft === send.drafts[index])
        ? send
        : { ...send, drafts },
    ];
  });
  return remaining.length === sends.length &&
    remaining.every((send, index) => send === sends[index])
    ? sends
    : remaining;
}

function redirectSentVersion(
  draft: TrackedDraft,
  retiredId: string,
  retirement: MirroredDraftRetirement | undefined,
): TrackedDraft {
  if (
    retirement === undefined ||
    (draft.settlementDraftId ?? draft.draftId) !== retiredId ||
    draft.fingerprint === undefined ||
    draft.sentRevision === undefined ||
    !draftVersionAfter(
      {
        revision: draft.sentRevision,
        clearGeneration: draft.sentClearGeneration ?? 0,
      },
      retirement,
    )
  )
    return draft;
  const { settlementHostId: _owner, ...source } = draft;
  return { ...source, settlementDraftId: retirement.successorId };
}

function withSuccessorOwners(
  sends: readonly TrackedChatSend[],
  ownerOf: (draftId: string, accountId: string) => string | null,
): readonly TrackedChatSend[] {
  let changed = false;
  const updated = sends.map((send) => {
    const drafts = send.drafts.map((draft) => {
      if (draft.settlementDraftId === undefined) return draft;
      const hostId = ownerOf(draft.settlementDraftId, send.accountId);
      if (hostId === null || hostId === draft.settlementHostId) return draft;
      return { ...draft, settlementHostId: hostId };
    });
    if (drafts.every((draft, index) => draft === send.drafts[index]))
      return send;
    changed = true;
    return { ...send, drafts };
  });
  return changed ? updated : sends;
}

function queueEditProofKey(proof: QueueEditDraftProof): string {
  return JSON.stringify([proof.messageId, proof.fingerprint]);
}

function sameChatDraftScope(
  left: ChatDraftSendScope,
  right: ChatDraftSendScope,
): boolean {
  return (
    left.accountId === right.accountId &&
    left.hostId === right.hostId &&
    left.epicId === right.epicId &&
    left.chatId === right.chatId
  );
}

type ChatSendAction = Pick<
  ChatDraftSend,
  "accountId" | "hostId" | "epicId" | "chatId" | "messageId" | "queueEdit"
>;

function sameChatSendAction(
  left: ChatSendAction,
  right: ChatSendAction,
): boolean {
  return (
    left.messageId === right.messageId &&
    left.queueEdit === right.queueEdit &&
    sameChatDraftScope(left, right)
  );
}

/** Follow retirements that reached the main file before a held send joined it. */
function recoveredChatDraftSend(
  send: TrackedChatSend,
  retirements: LandingDraftRetirements,
): TrackedChatSend | null {
  const drafts = send.drafts.map((draft) => {
    const seen = new Set<string>();
    let current = draft;
    let id = current.settlementDraftId ?? current.draftId;
    while (!seen.has(id)) {
      seen.add(id);
      const next = redirectSentVersion(
        current,
        id,
        retirements.entries.get(id)?.mirrored,
      );
      if (next === current) break;
      current = next;
      id = current.settlementDraftId ?? current.draftId;
    }
    return current;
  });
  return drafts.every((draft) =>
    retirements.entries.has(draft.settlementDraftId ?? draft.draftId),
  )
    ? null
    : { ...send, drafts };
}

function readChatDraftSends(value: unknown): readonly TrackedChatSend[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const parsed = trackedChatSendSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

function readSentDrafts(
  savedStamps: Record<string, unknown>,
  savedDeliveries: readonly unknown[],
  savedSequence: unknown,
): Pick<LandingSendsState, "stamps" | "deliveries" | "sendSequence"> {
  let sendSequence = readSendSequence(savedSequence) ?? 0;
  const deliveries: StoredDelivery[] = [];
  for (const value of savedDeliveries) {
    const delivery = parseDelivery(value);
    if (delivery === null) continue;
    deliveries.push(delivery);
    sendSequence = Math.max(sendSequence, delivery.sendSequence ?? 0);
  }
  const stamps = new Map<string, StoredStamp>();
  for (const [draftId, value] of Object.entries(savedStamps)) {
    const stamp = parseStamp(value);
    if (stamp === null) continue;
    sendSequence = Math.max(
      sendSequence,
      stamp.sendSequence ?? sendSequence + 1,
    );
    stamps.set(draftId, {
      ...stamp,
      sendSequence: stamp.sendSequence ?? sendSequence,
    });
  }
  return { stamps, deliveries, sendSequence };
}

function readSendSequence(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function parseIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value)
      ? value.filter((id: unknown): id is string => typeof id === "string")
      : [],
  );
}

interface ParsedStamp extends LandingSendStamp {
  readonly sendSequence: number | null;
}

function parseStamp(value: unknown): ParsedStamp | null {
  if (
    !isRecord(value) ||
    typeof value.epicId !== "string" ||
    typeof value.hostId !== "string" ||
    typeof value.accountId !== "string" ||
    typeof value.sentAt !== "number" ||
    typeof value.fingerprint !== "string"
  )
    return null;
  return {
    epicId: value.epicId,
    hostId: value.hostId,
    accountId: value.accountId,
    sentAt: value.sentAt,
    sendSequence: readSendSequence(value.sendSequence),
    fingerprint: value.fingerprint,
    draftHostId:
      typeof value.draftHostId === "string" ? value.draftHostId : undefined,
  };
}

function parseDelivery(value: unknown): StoredDelivery | null {
  if (
    !isRecord(value) ||
    typeof value.draftId !== "string" ||
    (value.epicId !== null && typeof value.epicId !== "string") ||
    typeof value.revision !== "number"
  )
    return null;
  return {
    draftId: value.draftId,
    epicId: value.epicId,
    sendSequence: readSendSequence(value.sendSequence),
    revision: value.revision,
    fingerprint:
      typeof value.fingerprint === "string" ? value.fingerprint : null,
    cleared: value.cleared === true,
    deleteTarget: parseDeleteTarget(value.deleteTarget),
  };
}

function parseDeleteTarget(value: unknown): LandingDraftDeleteTarget | null {
  return isRecord(value) &&
    typeof value.hostId === "string" &&
    typeof value.accountId === "string"
    ? {
        hostId: value.hostId,
        accountId: value.accountId,
        ...(value.retract === true ? { retract: true } : {}),
      }
    : null;
}
