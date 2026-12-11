import {
  landingClaimHandoffSchema,
  type LandingSendClaim,
  type LandingSendClaimResponse,
} from "@traycer-clients/shared/landing-send-operations";
import {
  undeliveredSendRecordKey,
  UNDELIVERED_SEND_STORE_NAMES,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { chatDraftKey } from "@traycer-clients/shared/chat-draft-address";
import type { LandingRecoveryUpgrade } from "@traycer-clients/shared/landing-draft-projection";
import { z } from "zod";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { hexHashesIn } from "../draft-images/draft-image-store";
import {
  chatDraftSendSchema,
  chatRecoveryDraftId,
  desktopDraftDeliverySchema,
  HELD_LANDING_SEND_DEADLINE_MS,
  parseMirroredDraftRow,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  ChatDraftSend,
  ChatDraftSendScope,
  ChatDraftTakeProjection,
  DisplacedDraftRecovery,
  QueueEditDraftProof,
  LandingDelivery,
  LandingDraftDeleteTarget,
  LandingDraftRetirementSnapshot,
  LandingSendStamp,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { isRecord } from "../browser-view/guards";
import {
  desktopLocalAccountId,
  type DesktopStateAdmissionSession,
} from "./desktop-state-admissions";
import type {
  DesktopStateClock,
  DesktopStateLogger,
  DesktopStateTimer,
} from "./desktop-state-service";
import {
  draftTakeSchema,
  sameDraftTakeAddress,
  type AuthoredDraftEdit,
  type DraftTakeAddress,
  type DraftTake,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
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
  updateTakenDraftHostFence,
  type TakenDraftHostFence,
  type LandingDraftRetiredState,
  type LandingDraftRetirements,
} from "./landing-draft-retirements";
import type {
  LandingHandoffClaim,
  UndeliveredSendsClearFence,
  UndeliveredSendsFs,
  UndeliveredSendsStore,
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
/** The record envelope `DesktopStateService` writes. */
const FORMAT_VERSION = 2;
const RETRY_BASE_MS = 1_000;
const QUIT_LANDING_DELETE_WAIT_MS = 1_000;
const UNPUBLISHED_DRAFT_ID_CAP = 10_000;
const RETRY_MAX_MS = 30_000;

type LandingSendWrite =
  | "track-chat-send"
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

interface TakenDraftReceipt {
  readonly fence: TakenDraftHostFence;
  readonly delivery: StoredDelivery & {
    readonly deleteTarget: LandingDraftDeleteTarget;
  };
  readonly confirmedAt: number | null;
}

interface PendingRetirement {
  readonly delivery: Omit<StoredDelivery, "revision"> | null;
  readonly confirmedAt: number | null;
  readonly windowId: string | null;
}

type SettleRequest = Extract<LandingSendsRequest, { kind: "settle" }>;
type TakenDraftOffer = Extract<
  LandingSendsRequest,
  { kind: "observe-taken-draft" }
>;
type RefusedChatSend = Extract<
  LandingSendsRequest,
  { kind: "refuse-chat-draft-send" }
>;
type DisplacedDraftReturn = Extract<
  LandingSendsRequest,
  { kind: "finish-displaced-draft-return" }
>;
type RetireDraftRequest = Extract<
  LandingSendsRequest,
  { kind: "retire-draft" }
>;

// The taken ID and its host route stay fixed through settlement.
const trackedDraftSchema = desktopDraftDeliverySchema.extend({
  take: draftTakeSchema.optional(),
  // Older ledgers recorded this separately from the delete target.
  hadHostCopy: z.literal(true).optional(),
});
const trackedChatSendSchema = chatDraftSendSchema.extend({
  drafts: z.array(trackedDraftSchema).min(1),
  returned: z
    .enum([
      "retry-preparing",
      "awaiting-account",
      "slot",
      "displaced",
      "chat-slot",
      "chat-displaced",
      "saved",
    ])
    .optional(),
  recoveryWrite: z
    .strictObject({
      token: z.uuid(),
      complete: z.boolean(),
      fingerprint: z.string(),
      ownerWindowId: z.string().optional(),
    })
    .optional(),
  partialRecoveryFingerprint: z.string().optional(),
});
type TrackedDraft = z.infer<typeof trackedDraftSchema>;
type TrackedChatSend = z.infer<typeof trackedChatSendSchema>;

interface HeldChatSend {
  readonly send: TrackedChatSend;
  readonly outcome: "pending" | "confirmed" | "refused";
}

type ClaimedHandoff = LandingHandoffClaim & {
  readonly accountId: string;
};

interface LandingSendsState {
  readonly stamps: ReadonlyMap<string, StoredStamp>;
  readonly claimedHandoffs: ReadonlyMap<string, ClaimedHandoff>;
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
  admitDraftAuthorEdit?(
    edit: AuthoredDraftEdit,
  ): { readonly draftId: string } | null;
  occupyDraftSlot?(address: DraftTakeAddress, clearRevision: number): void;
  releaseDraftSlot?(
    address: DraftTakeAddress,
    draftId: string,
    clearRevision: number,
  ): void;
  prepareChatDraftTake?(source: DraftTakeSource): DraftTake | null;
  applyChatDraftTake?(take: DraftTake): void;
  canRestoreChatDraftTake?(take: DraftTake, newAddress: boolean): boolean;
  restoreChatDraftTake?(take: DraftTake, newAddress: boolean): boolean;
  unreadIndexRevision?(): number | null;
  unreadIndexAllowsSends?(): boolean;
  mirroredDraftOwner?(draftId: string): string | null;
  keptChatDraftIsSafe?(take: DraftTake): boolean;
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
  claimedHandoffs: new Map(),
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
  private isCurrentDraftAccount = (_accountId: string): boolean => true;
  private readonly freshDraftIds = new Set<string>();
  private readonly unpublishedDraftIds = new Set<string>();
  private readonly supersededDraftIds = new Set<string>();
  private readonly supersededByDraftId = new Map<string, Set<string>>();
  private retirementView: LandingDraftRetirementSnapshot = {
    revision: 0,
    retiredIds: null,
    heldSinceRevision: 0,
  };
  private readonly retirementListeners = new Set<() => void>();
  private readonly stopLedger: () => void;
  private stopDraftAccountSession: (() => void) | null = null;
  private retry: DesktopStateTimer | null = null;
  private retryAttempt = 0;
  private pendingDirectorySync = false;
  private indexHeld = false;
  private fileGeneration = 0;
  private readonly takenDraftReceipts = new Map<string, TakenDraftReceipt>();
  private readonly pendingTakenOffers = new Map<string, TakenDraftOffer>();
  private readonly unreadRefusals = new Map<string, RefusedChatSend>();
  private readonly unreadDisplacedReturns = new Map<
    string,
    DisplacedDraftReturn
  >();
  private inMemoryDeliveryRevision = 0;
  /** Prevent the launch driver from judging a request this main is still dispatching. */
  private readonly originatedChatTakes = new Set<string>();
  private readonly resumedRecoveryReadyAt: number;
  private knownChatSends: readonly TrackedChatSend[] = [];
  private readonly pendingRetirements = new Map<string, PendingRetirement>();
  /** Scoped delete revisions stay valid when the ledger saves the retirement. */
  private readonly landingDeleteRevisions = new Map<
    string,
    { readonly revision: number; readonly accountId: string }
  >();
  private readonly heldChatSends = new Map<string, HeldChatSend>();
  private openTakenIds: {
    readonly sends: readonly TrackedChatSend[];
    readonly ids: ReadonlySet<string>;
  } | null = null;
  private readonly preparingImageRetries = new Map<string, string>();
  private displacedDraftRevision = 0;
  private readRecoveryWrite:
    | ((
        token: string,
        waiting: {
          readonly windowId: string;
          readonly draftId: string;
          readonly fingerprint: string;
        } | null,
      ) => boolean | null)
    | null = null;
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
  private readonly takeAcks = new Map<string, Map<string, number>>();
  private readonly publishingDrafts = new Map<
    string,
    LandingDraftDeleteTarget
  >();
  private readonly admittedComposerIds = new Set<string>();
  private readonly servedComposerIds = new Set<string>();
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
    this.resumedRecoveryReadyAt =
      options.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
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

  /** Read the file. Called once the service has loaded, and again until it reads. */
  load(): void {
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
    this.knownChatSends = this.readyState().chatSends;
    this.indexHeld = fence === null;
    this.flushTakenDraftReceipts();
    if (fence !== null) {
      if (!this.removeRetiredSends(fence)) return;
      this.freshDraftIds.clear();
    }
    for (const { drafts } of this.readyState().chatSends)
      for (const { take } of drafts)
        if (take !== undefined) this.options.ledger.applyChatDraftTake?.(take);
    this.replayHeldChatSends();
    if (this.retirementReady()) {
      const offers = [...this.pendingTakenOffers.values()];
      this.pendingTakenOffers.clear();
      for (const offer of offers) this.observeTakenDraft(offer);
      const refused = [...this.unreadRefusals.values()];
      this.unreadRefusals.clear();
      for (const refusal of refused)
        this.refuseChatDraftSend(refusal, undefined);
      const returned = [...this.unreadDisplacedReturns.values()];
      this.unreadDisplacedReturns.clear();
      for (const handBack of returned)
        this.finishDisplacedDraftReturn(handBack);
    }
    this.replayChatDeliveries();
    this.settleLandingRecoveryWrites();
    this.settleReturnedChatDrafts();
    this.displacedDraftRevision++;
    if (publish) {
      this.prune();
      this.emitRetirementChange();
      this.emit();
    }
  }

  /** Remove the account's active stamps. The host still owes deletion of delivered drafts. */
  retireAccount(hash: string, fence: UndeliveredSendsClearFence): void {
    this.retiredAccounts.add(hash);
    if (this.status.kind !== "ready") this.loadWithFence(fence, false);
    if (!this.removeRetiredSends(fence))
      throw new Error("landing send retirement is held");
    for (const [name, row] of this.heldChatSends) {
      if (
        row.outcome !== "confirmed" &&
        row.send.sandboxReservation === undefined &&
        credentialAccountHash(row.send.accountId) === hash
      ) {
        this.heldChatSends.delete(name);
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

  /** Pending handoffs the ordinary undelivered ledger has not taken up yet. */
  claimedHandoffs(): ReadonlyMap<string, ClaimedHandoff> {
    if (
      this.options.ledger.clearFence() === null ||
      !this.accountEvidenceReady()
    ) {
      return EMPTY_STATE.claimedHandoffs;
    }
    return this.readyState().claimedHandoffs;
  }

  claimedHandoffsForRead(): ReadonlyMap<string, ClaimedHandoff> | null {
    return this.retirementReady() &&
      this.options.ledger.clearFence() !== null &&
      this.accountEvidenceReady()
      ? this.readyState().claimedHandoffs
      : null;
  }

  /**
   * The subsequent handoff write has its own durable answer. Its normal
   * ledger now wins the key and this copy can leave with our next write.
   */
  private undeliveredSends: Pick<
    UndeliveredSendsStore,
    | "hasPromotedLandingClaim"
    | "prepareLandingDeadlineFailure"
    | "landingClaimSourceChanged"
  > | null = null;
  private claimSourceReady = false;

  bindUndeliveredSends(store: UndeliveredSendsStore): void {
    this.undeliveredSends = store;
    this.claimSourceReady = this.claimedHandoffsForRead() !== null;
    store.landingClaimSourceChanged();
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
    const claimedHandoffs = new Map(
      [...state.claimedHandoffs].filter(
        ([, claim]) => !this.isRetiredAccount(claim.accountId),
      ),
    );
    const deliveries = withoutConfirmedDeleteTargets(state);
    // A queued sandbox send needs its reservation when its owner signs in again.
    const chatSends = state.chatSends.filter(
      ({ accountId, sandboxReservation }) =>
        sandboxReservation !== undefined || !this.isRetiredAccount(accountId),
    );
    if (
      stamps.size === state.stamps.size &&
      claimedHandoffs.size === state.claimedHandoffs.size &&
      deliveries === state.deliveries &&
      chatSends.length === state.chatSends.length
    )
      return true;
    if (
      this.commitAtGeneration(
        {
          ...state,
          stamps,
          clearedStampIds,
          deliveries,
          chatSends,
          claimedHandoffs,
        },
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
    this.stopDraftAccountSession?.();
    this.stopDraftAccountSession = null;
    this.retry?.cancel();
    this.retry = null;
    this.retirementRetry?.cancel();
    this.retirementRetry = null;
    this.changeListeners.clear();
    this.retirementListeners.clear();
  }

  flushHeldChatSends(): void {
    if (this.replayHeldChatSends()) this.emit();
  }

  chatDraftRootHashes(): ReadonlySet<string> {
    if (!this.retirementReady() || !this.accountEvidenceReady())
      throw new Error("chat sends are not readable");
    const hashes = new Set<string>();
    for (const { drafts } of [
      ...this.knownChatSends,
      ...[...this.heldChatSends.values()].map(({ send }) => send),
    ]) {
      for (const { take } of drafts) {
        if (take === undefined) continue;
        hexHashesIn(take.submitted, hashes);
        hexHashesIn(take.kept, hashes);
      }
    }
    return hashes;
  }

  /** Last chance at quit. A dispatched version can leave its own record. */
  async flushChatDraftsAtQuit(
    removeSubmitted: (drafts: readonly TrackedDraft[]) => Promise<void>,
  ): Promise<void> {
    if (this.heldChatSends.size === 0 && this.takenDraftReceipts.size === 0)
      return;
    if (!this.retirementReady()) this.load();
    this.replayHeldChatSends();
    this.flushTakenDraftReceipts();
    const drafts = [...this.heldChatSends.values()].flatMap(
      ({ send }) => send.drafts,
    );
    if (drafts.length > 0) await removeSubmitted(drafts);
  }

  /** Keep the renderers alive for a confirmed landing's outstanding delete. */
  async flushLandingRetirementsAtQuit(): Promise<void> {
    this.flushPendingRetirements();
    const owesDelete = (): boolean =>
      (this.liveWindows?.().length ?? 0) > 0 &&
      [...this.landingDeleteRevisions].some(
        ([id, { accountId }]) =>
          this.pendingRetirements.get(id)?.confirmedAt == null &&
          this.isCurrentDraftAccount(accountId),
      );
    if (!owesDelete()) return;
    await new Promise<void>((resolve) => {
      const finish = (): void => {
        stop();
        timer.cancel();
        resolve();
      };
      const stop = this.onChange(() => {
        if (!owesDelete()) finish();
      });
      const timer = this.options.clock.schedule(
        QUIT_LANDING_DELETE_WAIT_MS,
        finish,
      );
    });
    this.flushPendingRetirements();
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
    for (const windowId of this.takeAcks.keys())
      if (!live.has(windowId)) this.takeAcks.delete(windowId);
    this.prune();
  }

  documentEnded(windowId: string): void {
    this.acks.delete(windowId);
    this.takeAcks.delete(windowId);
    let released = false;
    for (const [actionId, owner] of this.preparingImageRetries) {
      if (owner !== windowId) continue;
      this.preparingImageRetries.delete(actionId);
      released = true;
    }
    if (released && this.settleReturnedChatDrafts()) this.emit();
  }

  onRetirementRetryCommitted(
    listener: (id: string, windowId: string | null) => void,
  ): void {
    this.retryCommitted = listener;
  }

  bindDraftAccountSession(session: DesktopStateAdmissionSession): void {
    this.stopDraftAccountSession?.();
    this.isCurrentDraftAccount = (accountId) =>
      desktopLocalAccountId(session.get()) === accountId;
    let accountId = desktopLocalAccountId(session.get());
    const resume = (): void => {
      const next = desktopLocalAccountId(session.get());
      if (next === accountId) return;
      accountId = next;
      this.settleReturnedChatDrafts();
      this.displacedDraftRevision++;
      this.emit();
    };
    session.on("change", resume);
    this.stopDraftAccountSession = () => session.off("change", resume);
  }

  bindLandingRecoveryProof(
    read: (
      token: string,
      waiting: {
        readonly windowId: string;
        readonly draftId: string;
        readonly fingerprint: string;
      } | null,
    ) => boolean | null,
  ): void {
    this.readRecoveryWrite = read;
    this.checkLandingRecoveryWrites();
  }

  checkLandingRecoveryWrites(): void {
    if (this.settleLandingRecoveryWrites()) this.emit();
  }

  activeLandingRecoveryClaims(): ReadonlySet<string> | null {
    if (!this.retirementReady()) return null;
    return new Set(
      this.knownChatSends.flatMap(({ recoveryWrite }) =>
        recoveryWrite === undefined ? [] : [recoveryWrite.token],
      ),
    );
  }

  landingRecoveryUpgrades(
    windowId: string,
  ): Readonly<Record<string, LandingRecoveryUpgrade>> | null {
    if (!this.retirementReady() || !this.accountEvidenceReady()) return null;
    return this.issuedLandingRecoveryUpgrades(windowId);
  }

  /** An issued offer can be recorded in the window file during a ledger hold. */
  issuedLandingRecoveryUpgrades(
    windowId: string,
  ): Readonly<Record<string, LandingRecoveryUpgrade>> {
    return Object.fromEntries(
      this.knownChatSends.flatMap((send) => {
        const write = send.recoveryWrite;
        const previousFingerprint = send.partialRecoveryFingerprint;
        if (
          write?.ownerWindowId !== windowId ||
          previousFingerprint === undefined ||
          !this.isCurrentDraftAccount(send.accountId) ||
          this.isRetiredAccount(send.accountId) ||
          !send.drafts.some(
            ({ take }) =>
              take !== undefined && !this.chatDraftTakeWasCleared(take),
          )
        )
          return [];
        return [
          [
            chatRecoveryDraftId(send.clientActionId ?? send.messageId),
            {
              token: write.token,
              fingerprint: write.fingerprint,
              previousFingerprint,
            },
          ],
        ];
      }),
    );
  }

  claimLandingRecoveryWrite(
    recovery: DisplacedDraftRecovery,
    draftId: string,
    clearRevision: number,
    fingerprint: string,
    previousFingerprint: string | null,
    ownerWindowId: string,
  ): string | null {
    if (
      this.readRecoveryWrite === null ||
      !this.retirementReady() ||
      !this.accountEvidenceReady() ||
      !this.isCurrentDraftAccount(recovery.scope.accountId) ||
      this.isRetiredAccount(recovery.scope.accountId) ||
      this.options.ledger.clearFence()?.revision !== clearRevision ||
      chatRecoveryDraftId(recovery.actionId) !== draftId
    )
      return null;
    const state = this.readyState();
    const send = this.chatSendsWithHeldChanges().find(
      (row) =>
        hasDisplacedReturn(row) &&
        (row.clientActionId ?? row.messageId) === recovery.actionId &&
        sameChatDraftScope(row, recovery.scope),
    );
    if (
      send === undefined ||
      send.recoveryWrite !== undefined ||
      (send.partialRecoveryFingerprint ?? null) !== previousFingerprint ||
      (previousFingerprint !== null && !recovery.complete) ||
      !state.chatSends.includes(send) ||
      !send.drafts.some(
        ({ take }) => take !== undefined && !this.chatDraftTakeWasCleared(take),
      )
    )
      return null;
    const token = randomUUID();
    const next = {
      ...send,
      recoveryWrite: {
        token,
        complete: recovery.complete,
        fingerprint,
        ...(previousFingerprint === null ? {} : { ownerWindowId }),
      },
    };
    if (
      !this.commit(
        {
          ...state,
          chatSends: state.chatSends.map((row) => (row === send ? next : row)),
        },
        "track-chat-send",
      )
    )
      return null;
    this.scheduleRetirementRetry();
    return token;
  }

  private settleLandingRecoveryWrites(): boolean {
    const read = this.readRecoveryWrite;
    if (
      read === null ||
      !this.retirementReady() ||
      !this.accountEvidenceReady()
    )
      return false;
    const state = this.readyState();
    let changed = false;
    let retry = false;
    const chatSends = state.chatSends.map((send): TrackedChatSend => {
      if (send.recoveryWrite === undefined) return send;
      const { token, complete, fingerprint, ownerWindowId } =
        send.recoveryWrite;
      const saved = read(
        token,
        ownerWindowId === undefined
          ? null
          : {
              windowId: ownerWindowId,
              draftId: chatRecoveryDraftId(
                send.clientActionId ?? send.messageId,
              ),
              fingerprint,
            },
      );
      if (saved === null) {
        retry = true;
        return send;
      }
      changed = true;
      return {
        ...send,
        recoveryWrite: undefined,
        returned: saved && complete ? "saved" : send.returned,
        ...(saved && !complete
          ? { partialRecoveryFingerprint: fingerprint }
          : {}),
      };
    });
    if (changed && !this.commit({ ...state, chatSends }, "track-chat-send")) {
      this.scheduleRetirementRetry();
      return false;
    }
    if (retry) this.scheduleRetirementRetry();
    if (changed) this.settleReturnedChatDrafts();
    return changed;
  }

  noteServedMirroredDraft(draftId: string): void {
    if (this.retirementReady()) this.servedComposerIds.add(draftId);
  }

  private canUseComposerDraft(draftId: string): boolean {
    const admission = this.retiredState(draftId);
    return (
      admission === "live" ||
      (admission === "unknown" &&
        !this.retirementReady() &&
        this.servedComposerIds.has(draftId) &&
        !this.pendingRetirements.has(draftId) &&
        !this.heldConfirmedChatDraftIds().has(draftId))
    );
  }

  retirementReady(): boolean {
    return this.status.kind === "ready" && !this.indexHeld;
  }

  /** The admission authority for persisted, mirrored and imported IDs. */
  retiredState(draftId: string): LandingDraftRetiredState {
    if (
      this.takenDraftReceipts.has(draftId) ||
      this.openTakenDraftIds().has(draftId)
    )
      return "retired";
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
      return this.freshDraftIds.has(draftId) ||
        this.admittedComposerIds.has(draftId)
        ? "live"
        : "unknown";
    return "live";
  }

  /**
   * Asked once per stored draft row by every admission pass, so the set is
   * kept while the committed sends are the same array and none is held.
   */
  private openTakenDraftIds(): ReadonlySet<string> {
    const sends = this.knownChatSends;
    if (this.heldChatSends.size === 0 && this.openTakenIds?.sends === sends)
      return this.openTakenIds.ids;
    const ids = new Set(
      [
        ...sends,
        ...[...this.heldChatSends.values()].map(({ send }) => send),
      ].flatMap(({ drafts }) =>
        drafts.flatMap(({ take }) =>
          take === undefined ? [] : [take.draftId],
        ),
      ),
    );
    this.openTakenIds = this.heldChatSends.size === 0 ? { sends, ids } : null;
    return ids;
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
      return this.hasInMemoryDeletes() ? this.viewOf(EMPTY_STATE) : null;
    return this.viewOf(this.status.state);
  }

  call(
    request: LandingSendsRequest,
    windowId: string | null,
    copies: LandingDraftCopies,
  ): LandingSendsAnswer {
    if (request.kind === "author-draft") {
      const { edit, accountId } = request;
      const authored =
        !this.isCurrentDraftAccount(accountId) ||
        this.isRetiredAccount(accountId) ||
        (this.retiredState(edit.draftId) !== "retired" &&
          !this.canUseComposerDraft(edit.draftId))
          ? null
          : this.options.ledger.admitDraftAuthorEdit?.(edit);
      let changed = false;
      if (authored != null) {
        this.admittedComposerIds.add(authored.draftId);
        // The owner lookup reads every mirrored draft, so only a remap pays
        // it, never a keystroke. Admission writes the slot's row in a later
        // turn: the rows still name the superseded id's owner here.
        if (authored.draftId !== edit.draftId) {
          changed = this.handleSupersededDraft(
            edit.draftId,
            authored.draftId,
            accountId,
            this.knownDraftOwner(edit.draftId, accountId) ??
              this.draftRowOwner(edit.row),
            null,
          );
        }
      }
      return {
        response:
          authored == null
            ? { kind: "unavailable", reason: "draft edit refused" }
            : { kind: "draft-authored", draftId: authored.draftId },
        changed,
        delivered: null,
      };
    }
    if (request.kind === "occupy-draft-slot") {
      if (
        this.isCurrentDraftAccount(request.accountId) &&
        !this.isRetiredAccount(request.accountId)
      )
        this.options.ledger.occupyDraftSlot?.(
          request.address,
          request.clearRevision,
        );
      return unchanged({ kind: "chat-draft-send-settled" });
    }
    if (request.kind === "release-draft-slot") {
      if (
        this.isCurrentDraftAccount(request.accountId) &&
        !this.isRetiredAccount(request.accountId)
      )
        this.options.ledger.releaseDraftSlot?.(
          request.address,
          request.draftId,
          request.clearRevision,
        );
      return unchanged({ kind: "chat-draft-send-settled" });
    }
    if (request.kind === "observe-taken-draft")
      return this.observeTakenDraft(request);
    if (request.kind === "ack" && request.takenDraftIds !== undefined)
      return this.acknowledgeDeliveries(windowId, request);
    if (request.kind === "confirm-delete") {
      const pending = this.pendingRetirements.get(request.draftId);
      if (
        pending !== undefined &&
        this.landingDeleteRevisions.has(request.draftId)
      )
        return this.confirmPendingLandingDelete(request, pending);
    }
    if (this.hasInMemoryDeletes()) {
      if (request.kind === "list")
        return unchanged({
          kind: "listed",
          view: this.view() ?? this.viewOf(EMPTY_STATE),
        });
      if (request.kind === "ack")
        return this.acknowledgeDeliveries(windowId, request);
      if (
        request.kind === "confirm-delete" &&
        this.takenDraftReceipts.has(request.draftId)
      )
        return this.confirmTakenDraftDelete(request);
    }
    if (request.kind === "retirement-view")
      return unchanged({
        kind: "retirement-view",
        snapshot: this.retirementView,
      });
    if (request.kind === "allocate-draft") {
      const draftId = randomUUID();
      this.unpublishedDraftIds.add(draftId);
      if (this.unpublishedDraftIds.size > UNPUBLISHED_DRAFT_ID_CAP) {
        const oldest = this.unpublishedDraftIds.values().next();
        if (!oldest.done) this.unpublishedDraftIds.delete(oldest.value);
      }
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
      if (state === "live" && this.supersededDraftIds.has(request.draftId))
        return unchanged({
          kind: "unavailable",
          reason: "draft id superseded",
        });
      if (request.writingTo !== undefined && state === "live") {
        if (this.isRetiredAccount(request.writingTo.accountId))
          return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
        this.unpublishedDraftIds.delete(request.draftId);
        this.publishingDrafts.set(request.draftId, request.writingTo);
      }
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
      return this.refuseChatDraftSend(request, undefined);
    if (request.kind === "prepare-chat-image-retry")
      return this.prepareChatImageRetry(request, windowId);
    if (request.kind === "read-chat-draft-takes")
      return this.readChatDraftTakes(request.accountId);
    if (request.kind === "read-displaced-chat-drafts")
      return this.readDisplacedChatDrafts(request.scope);
    if (request.kind === "finish-displaced-draft-return")
      return this.finishDisplacedDraftReturn(request);
    if (
      request.kind === "prepare-sandbox-draft-return" ||
      request.kind === "finish-sandbox-draft-return"
    )
      return this.returnSandboxDraft(request);
    if (request.kind === "queue-edit-proof-targets")
      return this.queueEditProofTargets(request.scope);
    if (request.kind === "observe-queue-edit-drafts")
      return this.observeQueueEditDrafts(
        request.scope,
        request.proofs,
        windowId,
      );
    if (request.kind === "retire-draft")
      return this.retireDraft(request, windowId);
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
        return this.acknowledgeDeliveries(windowId, request);
      case "resolve-delete-target":
        return this.resolveDeleteTarget(request, state);
      case "confirm-delete":
        return this.confirmDelete(request, state);
      case "stamp":
        return this.stamp(request, windowId, copies, state);
      case "check-claim": {
        const { stamp, draftId } = request;
        const held = state.stamps.get(draftId);
        const authorized =
          this.options.ledger.clearFence() !== null &&
          this.isCurrentDraftAccount(stamp.accountId) &&
          !this.isRetiredAccount(stamp.accountId) &&
          !state.clearedStampIds.has(draftId) &&
          held?.epicId === stamp.epicId &&
          held.sentAt === stamp.sentAt &&
          held.accountId === stamp.accountId &&
          held.hostId === stamp.hostId &&
          held.fingerprint === stamp.fingerprint &&
          state.claimedHandoffs.has(landingHandoffKey(stamp));
        return unchanged({
          kind: "claim-checked",
          dispatchable: authorized,
        });
      }
      case "settle":
        return this.settle(request, state, windowId);
    }
  }

  private trackChatDraftSend(send: ChatDraftSend): LandingSendsAnswer {
    const sandboxSendId = send.drafts.find(
      ({ sandboxSendId }) => sandboxSendId !== undefined,
    )?.sandboxSendId;
    const bindSandbox =
      send.sandboxReservation === undefined && sandboxSendId !== undefined;
    const related = (other: TrackedChatSend): boolean =>
      bindSandbox &&
      other.sandboxReservation === sandboxSendId &&
      other.accountId === send.accountId &&
      other.epicId === send.epicId;
    const state = this.readyState();
    const held = [...this.heldChatSends].find(
      ([, row]) => sameChatSendAction(row.send, send) || related(row.send),
    );
    const current =
      held?.[1].outcome === "refused"
        ? undefined
        : (held?.[1].send ??
          this.knownChatSends.find(
            (row) => sameChatSendAction(row, send) || related(row),
          ));
    if (current === undefined && send.drafts.length === 0)
      return unchanged({ kind: "chat-draft-send-tracked" });
    if (
      !this.isCurrentDraftAccount(send.accountId) ||
      this.isRetiredAccount(send.accountId) ||
      send.drafts.some(({ target }) => target.accountId !== send.accountId)
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    if (current !== undefined && sameChatSendAction(current, send))
      return this.retryChatDraftSend(state, current, send, held);
    if (send.retriesActionId !== undefined)
      return unchanged({
        kind: "unavailable",
        reason: "draft send cannot be retried",
      });
    if (bindSandbox) {
      if (current === undefined || current.messageId !== sandboxSendId)
        return unchanged({
          kind: "unavailable",
          reason: "sandbox draft not held",
        });
      const captured = {
        ...send,
        drafts: current.drafts,
        sandboxReservation: sandboxSendId,
      };
      if (
        !this.retirementReady() ||
        held !== undefined ||
        !this.commit(
          {
            ...state,
            chatSends: [
              ...state.chatSends.filter((other) => !related(other)),
              captured,
            ],
          },
          "track-chat-send",
        )
      )
        this.holdChatSend(held?.[0], captured, "pending");
      return unchanged({ kind: "chat-draft-send-tracked" });
    }
    const drafts: TrackedDraft[] = [];
    const pendingSuperseded: Array<{
      readonly supersededId: string;
      readonly replacementId: string;
      readonly knownOwner: string | null;
      readonly fallbackTarget: LandingDraftDeleteTarget;
    }> = [];
    for (const draft of send.drafts) {
      const { source, ...delivery } = draft;
      if (source !== undefined) {
        const preTakeOwner = this.knownDraftOwner(
          delivery.draftId,
          send.accountId,
        );
        const take = this.options.ledger.prepareChatDraftTake?.(source);
        if (take == null || !this.canUseComposerDraft(take.draftId))
          return unchanged({
            kind: "unavailable",
            reason: "draft take refused",
          });
        if (delivery.draftId !== take.draftId) {
          pendingSuperseded.push({
            supersededId: delivery.draftId,
            replacementId: take.draftId,
            knownOwner: preTakeOwner ?? this.draftRowOwner(source.row),
            fallbackTarget: delivery.target,
          });
        }
        const remappedIds = this.supersededByDraftId.get(take.draftId);
        if (remappedIds !== undefined) {
          for (const supersededId of remappedIds) {
            if (supersededId === delivery.draftId) continue;
            pendingSuperseded.push({
              supersededId,
              replacementId: take.draftId,
              knownOwner: this.knownDraftOwner(supersededId, send.accountId),
              fallbackTarget: delivery.target,
            });
          }
        }
        const publishingTo = this.publishingDrafts.get(take.draftId);
        const owner =
          publishingTo?.accountId === send.accountId
            ? publishingTo.hostId
            : this.options.ledger.mirroredDraftOwner?.(take.draftId);
        drafts.push({
          ...delivery,
          draftId: take.draftId,
          target:
            owner == null ? draft.target : { ...draft.target, hostId: owner },
          take,
        });
      } else {
        drafts.push(draft);
      }
    }
    const captured = { ...send, drafts };
    const saved =
      this.retirementReady() &&
      this.accountEvidenceReady() &&
      held === undefined &&
      this.commit(
        { ...state, chatSends: [...state.chatSends, captured] },
        "track-chat-send",
      );
    if (!saved) {
      this.holdChatSend(held?.[0], captured, "pending");
    }
    for (const { take } of drafts) {
      if (take === undefined) continue;
      this.originatedChatTakes.add(take.draftId);
      this.publishingDrafts.delete(take.draftId);
      this.admittedComposerIds.delete(take.draftId);
      this.servedComposerIds.delete(take.draftId);
      this.supersededByDraftId.delete(take.draftId);
      if (!this.retirementReady()) this.freshDraftIds.add(take.freshId);
      this.options.ledger.applyChatDraftTake?.(take);
    }
    let retiredRemapped = false;
    for (const {
      supersededId,
      replacementId,
      knownOwner,
      fallbackTarget,
    } of pendingSuperseded) {
      if (
        this.handleSupersededDraft(
          supersededId,
          replacementId,
          send.accountId,
          knownOwner,
          fallbackTarget,
        )
      )
        retiredRemapped = true;
    }
    if (drafts.some(({ take }) => take !== undefined))
      this.emitRetirementChange();
    return {
      response: { kind: "chat-draft-send-tracked" },
      changed: saved || retiredRemapped,
      delivered: null,
    };
  }

  private knownDraftOwner(draftId: string, accountId: string): string | null {
    const publishingTo = this.publishingDrafts.get(draftId);
    if (publishingTo?.accountId === accountId) return publishingTo.hostId;
    return this.options.ledger.mirroredDraftOwner?.(draftId) ?? null;
  }

  private draftRowOwner(rawRow: string): string | null {
    const parsed = parseMirroredDraftRow(rawRow);
    return typeof parsed?.ownerHostId === "string" &&
      parsed.ownerHostId.length > 0
      ? parsed.ownerHostId
      : null;
  }

  private handleSupersededDraft(
    supersededId: string,
    replacementId: string,
    accountId: string,
    knownOwner: string | null,
    fallbackTarget: LandingDraftDeleteTarget | null,
  ): boolean {
    if (
      this.originatedChatTakes.has(supersededId) ||
      this.openTakenDraftIds().has(supersededId) ||
      this.readyState().retirements.entries.has(supersededId) ||
      this.takenDraftReceipts.has(supersededId)
    )
      return false;
    this.supersededDraftIds.add(supersededId);
    if (this.supersededDraftIds.size > UNPUBLISHED_DRAFT_ID_CAP) {
      const oldest = this.supersededDraftIds.values().next();
      if (!oldest.done) this.supersededDraftIds.delete(oldest.value);
    }
    const target =
      knownOwner !== null
        ? fallbackTarget === null
          ? { hostId: knownOwner, accountId }
          : { ...fallbackTarget, hostId: knownOwner }
        : !this.unpublishedDraftIds.has(supersededId)
          ? fallbackTarget
          : null;
    if (target === null) {
      if (!this.unpublishedDraftIds.has(supersededId)) {
        let pending = this.supersededByDraftId.get(replacementId);
        if (pending === undefined) {
          pending = new Set<string>();
          this.supersededByDraftId.set(replacementId, pending);
          if (this.supersededByDraftId.size > UNPUBLISHED_DRAFT_ID_CAP) {
            const oldest = this.supersededByDraftId.keys().next();
            if (!oldest.done) this.supersededByDraftId.delete(oldest.value);
          }
        }
        pending.add(supersededId);
      }
      return false;
    }
    this.publishingDrafts.delete(supersededId);
    this.supersededDraftIds.delete(supersededId);
    this.admittedComposerIds.delete(supersededId);
    this.servedComposerIds.delete(supersededId);
    this.oweTakenDraftDelete(supersededId, target, 0);
    return true;
  }

  private retryChatDraftSend(
    state: LandingSendsState,
    current: TrackedChatSend,
    requested: ChatDraftSend,
    held: [string, HeldChatSend] | undefined,
  ): LandingSendsAnswer {
    const refused = {
      kind: "unavailable",
      reason: "draft send cannot be retried",
    } as const;
    if (
      current.drafts.some(
        ({ take }) => take !== undefined && this.chatDraftTakeWasCleared(take),
      ) ||
      !sameChatDraftSubmission(current, requested)
    )
      return unchanged(refused);
    if (current.clientActionId === requested.clientActionId)
      return unchanged(
        current.returned === undefined
          ? { kind: "chat-draft-send-tracked" }
          : refused,
      );
    if (
      current.returned !== "retry-preparing" ||
      current.queueEdit === true ||
      current.submissionFingerprint === undefined ||
      current.retriesActionId !== undefined ||
      current.drafts.length !== requested.drafts.length ||
      requested.clientActionId === undefined ||
      requested.retriesActionId === undefined ||
      requested.retriesActionId !== current.clientActionId ||
      held?.[1].outcome === "confirmed"
    )
      return unchanged(refused);
    const retried = {
      ...current,
      returned: undefined,
      clientActionId: requested.clientActionId,
      retriesActionId: requested.retriesActionId,
    };
    // A restart hands back a refusal still marked retry-preparing. Save the
    // attempt before allowing a second frame, or that hand-back could duplicate it.
    if (
      held !== undefined ||
      !this.retirementReady() ||
      !this.accountEvidenceReady() ||
      !this.commit(
        {
          ...state,
          chatSends: state.chatSends.map((row) =>
            sameChatSendAction(row, current) ? retried : row,
          ),
        },
        "track-chat-send",
      )
    )
      return unchanged(refused);
    this.preparingImageRetries.delete(requested.retriesActionId);
    return unchanged({ kind: "chat-draft-send-tracked" });
  }

  private prepareChatImageRetry(
    request: Extract<LandingSendsRequest, { kind: "prepare-chat-image-retry" }>,
    windowId: string | null,
  ): LandingSendsAnswer {
    const send = this.chatSendsWithHeldChanges().find(
      (row) =>
        row.messageId === request.messageId &&
        row.queueEdit === undefined &&
        sameChatDraftScope(row, request.scope),
    );
    if (send === undefined)
      return unchanged({ kind: "chat-draft-send-tracked" });
    if (
      windowId === null ||
      !this.isCurrentDraftAccount(send.accountId) ||
      this.isRetiredAccount(send.accountId) ||
      send.clientActionId !== request.clientActionId ||
      send.returned !== undefined ||
      send.drafts.some(
        ({ take }) => take !== undefined && this.chatDraftTakeWasCleared(take),
      )
    )
      return unchanged({
        kind: "unavailable",
        reason: "draft send cannot be retried",
      });
    if (!this.recordChatDraftReturn(send, "retry-preparing"))
      return unchanged({
        kind: "unavailable",
        reason: "draft refusal could not be saved",
      });
    this.preparingImageRetries.set(request.clientActionId, windowId);
    return unchanged({ kind: "chat-draft-send-tracked" });
  }

  private readChatDraftTakes(accountId: string): LandingSendsAnswer {
    if (!this.retirementReady() || !this.accountEvidenceReady())
      return unchanged({
        kind: "unavailable",
        reason: "draft takes are not ready",
      });
    if (
      !this.isCurrentDraftAccount(accountId) ||
      this.isRetiredAccount(accountId)
    )
      return unchanged({ kind: "chat-draft-takes", takes: [] });
    const state = this.readyState();
    const takes = state.chatSends.flatMap((send): ChatDraftTakeProjection[] => {
      if (
        send.accountId !== accountId ||
        send.messageId === send.sandboxReservation ||
        (send.returned !== undefined && !hasDisplacedReturn(send)) ||
        send.recoveryWrite !== undefined
      )
        return [];
      return send.drafts.flatMap(({ take, sourceChatId }) =>
        take === undefined ||
        this.chatDraftTakeWasCleared(take) ||
        state.retirements.entries.has(take.draftId) ||
        this.takenDraftReceipts.has(take.draftId)
          ? []
          : [
              {
                scope: {
                  accountId,
                  hostId: send.hostId,
                  epicId: send.epicId,
                  chatId: send.chatId,
                },
                actionId: send.clientActionId ?? send.messageId,
                messageId: send.messageId,
                submitted: take.submitted,
                returned: hasDisplacedReturn(send),
                resumed: !this.originatedChatTakes.has(take.draftId),
                initialCreate:
                  send.sandboxReservation === undefined &&
                  (take.address.kind === "new-chat" ||
                    (sourceChatId !== undefined &&
                      sourceChatId !== send.chatId)),
                queueEdit: send.queueEdit === true,
                queueEditProof: send.queueEditProof,
                resumedRecoveryReadyAt: this.resumedRecoveryReadyAt,
                clearRevision:
                  this.options.ledger.clearFence()?.revision ??
                  take.clearRevision,
              },
            ],
      );
    });
    return unchanged({ kind: "chat-draft-takes", takes });
  }

  private readDisplacedChatDrafts(
    scope: ChatDraftSendScope,
  ): LandingSendsAnswer {
    if (!this.retirementReady() || !this.accountEvidenceReady())
      return unchanged({
        kind: "unavailable",
        reason: "draft returns are not ready",
      });
    const drafts =
      this.isCurrentDraftAccount(scope.accountId) &&
      !this.isRetiredAccount(scope.accountId)
        ? this.readyState().chatSends.flatMap((send) => {
            if (
              !hasDisplacedReturn(send) ||
              send.recoveryWrite !== undefined ||
              !sameChatDraftScope(send, scope)
            )
              return [];
            return send.drafts.flatMap(({ take }) =>
              take === undefined || this.chatDraftTakeWasCleared(take)
                ? []
                : [
                    {
                      actionId: send.clientActionId ?? send.messageId,
                      submitted: take.submitted,
                    },
                  ],
            );
          })
        : [];
    return unchanged({ kind: "displaced-chat-drafts", drafts });
  }

  private finishDisplacedDraftReturn(
    request: DisplacedDraftReturn,
  ): LandingSendsAnswer {
    if (!this.isCurrentDraftAccount(request.scope.accountId))
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    const send = this.chatSendsWithHeldChanges().find(
      (row) =>
        hasDisplacedReturn(row) &&
        row.recoveryWrite === undefined &&
        (row.clientActionId ?? row.messageId) === request.actionId &&
        sameChatDraftScope(row, request.scope) &&
        !this.isRetiredAccount(row.accountId),
    );
    if (send !== undefined)
      return this.refuseChatDraftSend(
        {
          kind: "refuse-chat-draft-send",
          scope: request.scope,
          messageId: send.messageId,
          ...(send.queueEdit === true ? { queueEdit: true } : {}),
          savedHandBack: true,
        },
        undefined,
      );
    if (!this.retirementReady()) {
      const { accountId, hostId, epicId, chatId } = request.scope;
      const key = JSON.stringify([
        accountId,
        hostId,
        epicId,
        chatId,
        request.actionId,
      ]);
      this.unreadDisplacedReturns.set(key, request);
    }
    return unchanged({ kind: "chat-draft-send-settled" });
  }

  private returnSandboxDraft(
    request: Extract<
      LandingSendsRequest,
      { kind: "prepare-sandbox-draft-return" | "finish-sandbox-draft-return" }
    >,
  ): LandingSendsAnswer {
    if (
      !this.retirementReady() ||
      !this.isCurrentDraftAccount(request.accountId)
    )
      return unchanged({ kind: "chat-draft-send-settled", returned: "held" });
    const send = this.chatSendsWithHeldChanges().find(
      (row) =>
        row.sandboxReservation === request.sandboxSendId &&
        row.accountId === request.accountId &&
        !this.isRetiredAccount(row.accountId),
    );
    const take = send?.drafts.find((draft) => draft.take !== undefined)?.take;
    if (send === undefined || take === undefined)
      return unchanged({ kind: "chat-draft-send-settled" });
    if (request.kind === "finish-sandbox-draft-return")
      return this.refuseChatDraftSend(
        {
          kind: "refuse-chat-draft-send",
          messageId: send.messageId,
          scope: send,
          savedHandBack: true,
        },
        undefined,
      );
    const canUseSlot =
      request.address !== null &&
      sameDraftTakeAddress(take.address, request.address) &&
      this.options.ledger.canRestoreChatDraftTake?.(take, false) === true;
    return this.refuseChatDraftSend(
      {
        kind: "refuse-chat-draft-send",
        messageId: send.messageId,
        scope: send,
      },
      canUseSlot ? "slot" : "displaced",
    );
  }

  private refuseChatDraftSend(
    request: RefusedChatSend,
    sandboxReturn: "slot" | "displaced" | undefined,
  ): LandingSendsAnswer {
    const state = this.readyState();
    const send = {
      ...request.scope,
      messageId: request.messageId,
      queueEdit: request.queueEdit,
    };
    const matches = (row: TrackedChatSend): boolean =>
      sameChatSendAction(row, send) &&
      (request.clientActionId === undefined ||
        (row.clientActionId ?? row.messageId) === request.clientActionId);
    const draftSend =
      [...this.heldChatSends.values()].find(
        ({ send: held, outcome }) => outcome !== "refused" && matches(held),
      )?.send ?? this.knownChatSends.find(matches);
    if (draftSend === undefined && !this.retirementReady()) {
      const { accountId, hostId, epicId, chatId } = request.scope;
      this.unreadRefusals.set(
        JSON.stringify([
          accountId,
          hostId,
          epicId,
          chatId,
          request.messageId,
          request.queueEdit,
        ]),
        request,
      );
    }
    const take = draftSend?.drafts.find(
      (draft) => draft.take !== undefined,
    )?.take;
    if (draftSend?.clientActionId !== undefined)
      this.preparingImageRetries.delete(draftSend.clientActionId);
    if (draftSend !== undefined && take !== undefined) {
      if (
        state.retirements.entries.has(take.draftId) ||
        this.takenDraftReceipts.has(take.draftId)
      )
        return unchanged({ kind: "chat-draft-send-settled" });
      const cleared = this.chatDraftTakeWasCleared(take);
      const canRestore = this.isCurrentDraftAccount(send.accountId);
      const boundChat =
        draftSend.sandboxReservation !== undefined &&
        draftSend.sandboxReservation !== draftSend.messageId &&
        request.fromChat === true;
      if (
        draftSend.sandboxReservation !== undefined &&
        !boundChat &&
        !request.savedHandBack &&
        sandboxReturn === undefined &&
        !cleared
      )
        return unchanged({ kind: "chat-draft-send-settled" });
      const returned =
        request.savedHandBack && draftSend.returned !== "slot"
          ? "saved"
          : draftSend.returned === undefined ||
              draftSend.returned === "retry-preparing"
            ? (sandboxReturn ??
              (boundChat && !cleared
                ? this.boundChatReturnDestination(draftSend, take)
                : this.chatDraftReturnDestination(take, cleared, canRestore)))
            : draftSend.returned;
      const saved = this.recordChatDraftReturn(draftSend, returned);
      this.settleReturnedChatDrafts();
      this.scheduleRetirementRetry();
      return {
        response: {
          kind: "chat-draft-send-settled",
          returned: cleared
            ? "cleared"
            : !saved ||
                returned === "awaiting-account" ||
                (!canRestore && !request.savedHandBack)
              ? "held"
              : returned === "chat-slot"
                ? "slot"
                : returned === "chat-displaced"
                  ? "displaced"
                  : returned,
        },
        changed: true,
        delivered: null,
      };
    }
    if (request.clientActionId !== undefined && draftSend === undefined)
      return unchanged({ kind: "chat-draft-send-settled" });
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

  private chatDraftReturnDestination(
    take: DraftTake,
    cleared: boolean,
    accountAvailable: boolean,
  ): "awaiting-account" | "slot" | "displaced" {
    if (cleared) return "displaced";
    if (!accountAvailable) return "awaiting-account";
    // Submitting an opening closes the modal and removes its mirror route.
    // The saved-draft path can finish the hand-back without that editor.
    if (take.address.kind === "new-chat") return "displaced";
    return this.options.ledger.canRestoreChatDraftTake?.(take, false) === true
      ? "slot"
      : "displaced";
  }

  private boundChatReturnDestination(
    send: TrackedChatSend,
    take: DraftTake,
  ):
    | "awaiting-account"
    | "slot"
    | "displaced"
    | "chat-slot"
    | "chat-displaced" {
    const handBack = boundChatHandBack(send, take);
    if (sameDraftTakeAddress(take.address, handBack.address)) {
      const returned = this.chatDraftReturnDestination(
        take,
        false,
        this.isCurrentDraftAccount(send.accountId),
      );
      return returned === "displaced" ? "chat-displaced" : returned;
    }
    return this.options.ledger.canRestoreChatDraftTake?.(handBack, true) ===
      true
      ? "chat-slot"
      : "chat-displaced";
  }

  private recordChatDraftReturn(
    send: TrackedChatSend,
    returned: NonNullable<TrackedChatSend["returned"]>,
  ): boolean {
    const state = this.readyState();
    const next = { ...send, returned };
    const held = [...this.heldChatSends].find(([, { send: row }]) =>
      sameChatSendAction(row, send),
    );
    if (
      held === undefined &&
      this.retirementReady() &&
      state.chatSends.some(
        (row) => sameChatSendAction(row, send) && row.returned === returned,
      )
    )
      return true;
    const chatSends = state.chatSends.map((row) =>
      sameChatSendAction(row, send) ? next : row,
    );
    const saved =
      held === undefined &&
      this.retirementReady() &&
      this.commit({ ...state, chatSends }, "track-chat-send");
    if (!saved && returned === "retry-preparing") return false;
    if (!saved) this.holdChatSend(held?.[0], next, "pending");

    if (saved && this.isCurrentDraftAccount(send.accountId)) {
      const take = send.drafts.find((draft) => draft.take !== undefined)?.take;
      if (take !== undefined && returned === "slot")
        this.options.ledger.restoreChatDraftTake?.(take, false);
      if (take !== undefined && returned === "chat-slot")
        this.options.ledger.restoreChatDraftTake?.(
          boundChatHandBack(send, take),
          true,
        );
    }
    return saved;
  }

  private chatSendsWithHeldChanges(): readonly TrackedChatSend[] {
    const held = [...this.heldChatSends.values()];
    return [
      ...this.knownChatSends.filter(
        (send) => !held.some((row) => sameChatSendAction(row.send, send)),
      ),
      ...held
        .filter(({ outcome }) => outcome !== "refused")
        .map(({ send }) => send),
    ];
  }

  private holdChatSend(
    name: string | undefined,
    send: TrackedChatSend,
    outcome: HeldChatSend["outcome"],
  ): void {
    this.heldChatSends.set(name ?? randomUUID(), { send, outcome });
    if (outcome === "confirmed") this.emitRetirementChange();
    this.scheduleRetirementRetry();
  }

  private decideHeldChatSends(
    scope: ChatDraftSendScope,
    ids: ReadonlySet<string>,
    queueEdit: true | undefined,
    outcome: "confirmed" | "refused",
  ): boolean {
    let found = false;
    for (const [name, row] of this.heldChatSends) {
      const { send } = row;
      if (
        send.queueEdit !== queueEdit ||
        !ids.has(send.messageId) ||
        !sameChatDraftScope(send, scope)
      )
        continue;
      found = true;
      if (row.outcome === "pending" && send.returned === undefined)
        this.holdChatSend(name, send, outcome);
    }
    return found;
  }

  private heldConfirmedChatDraftIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const row of this.heldChatSends.values()) {
      if (row.outcome !== "confirmed") continue;
      for (const draft of row.send.drafts) ids.add(draft.draftId);
    }
    return ids;
  }

  private replayHeldChatSends(): boolean {
    if (this.heldChatSends.size === 0) return false;
    if (!this.retirementReady() || !this.accountEvidenceReady()) return false;
    const state = this.readyState();
    let chatSends = state.chatSends;
    for (const row of this.heldChatSends.values()) {
      const { send: held, outcome } = row;
      if (this.isRetiredAccount(held.accountId)) continue;
      const send =
        outcome === "pending" ? this.revalidateHeldChatReturn(held) : held;
      const matches = (other: TrackedChatSend): boolean =>
        sameChatSendAction(other, send) ||
        (send.sandboxReservation !== undefined &&
          other.sandboxReservation === send.sandboxReservation &&
          other.epicId === send.epicId &&
          other.accountId === send.accountId);
      const current = chatSends.find(matches);
      if (outcome === "refused") {
        if (current !== undefined)
          chatSends = chatSends.filter((other) => !matches(other));
      } else if (
        current === undefined ||
        !sameChatSendAction(current, send) ||
        current.clientActionId !== send.clientActionId ||
        current.returned !== send.returned
      ) {
        if (
          send.drafts.some(
            ({ draftId }) => !state.retirements.entries.has(draftId),
          )
        )
          chatSends = [...chatSends.filter((other) => !matches(other)), send];
      }
    }
    if (
      chatSends !== state.chatSends &&
      !this.commit({ ...state, chatSends }, "track-chat-send")
    )
      return false;

    let changed = chatSends !== state.chatSends;
    for (const [name, row] of this.heldChatSends) {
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
      this.heldChatSends.delete(name);
    }
    return changed;
  }

  private revalidateHeldChatReturn(send: TrackedChatSend): TrackedChatSend {
    const newAddress = send.returned === "chat-slot";
    if (!newAddress && send.returned !== "slot") return send;
    const take = send.drafts.find((draft) => draft.take !== undefined)?.take;
    if (take === undefined || this.chatDraftTakeWasCleared(take)) return send;
    const destination = newAddress ? boundChatHandBack(send, take) : take;
    if (this.options.ledger.canRestoreChatDraftTake?.(destination, newAddress))
      return send;
    // A newer edit in the slot is safe to keep, but it does not hold the
    // refused prompt. Save that prompt separately before retiring the take.
    const boundSandbox =
      send.sandboxReservation !== undefined &&
      send.sandboxReservation !== send.messageId;
    return {
      ...send,
      returned: newAddress || boundSandbox ? "chat-displaced" : "displaced",
    };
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
        ...[...this.heldChatSends.values()].map(({ send }) => send),
      ].flatMap((send) =>
        send.queueEdit === true &&
        sameChatDraftScope(send, scope) &&
        send.queueEditProof?.fingerprint !== undefined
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
    for (const proof of proofs)
      observed.set(
        queueEditProofKey(proof.messageId, proof.fingerprint),
        proof,
      );
    if (!known) this.unverifiedQueueEdits.set(key, { scope, proofs: observed });
    const actions = [
      ...this.knownChatSends,
      ...[...this.heldChatSends.values()]
        .filter(({ outcome }) => outcome !== "refused")
        .map(({ send }) => send),
    ].flatMap((send) =>
      send.queueEdit === true &&
      sameChatDraftScope(send, scope) &&
      send.queueEditProof?.fingerprint !== undefined &&
      observed.has(
        queueEditProofKey(
          send.queueEditProof.messageId,
          send.queueEditProof.fingerprint,
        ),
      )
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
    if (!this.retirementReady())
      this.holdChatDelivery(scope, messageIds, queueEdit);
    let changed = false;
    const sends = this.chatSendsWithHeldChanges();
    const takenById = new Map(
      sends
        .filter(({ accountId }) => accountId === scope.accountId)
        .flatMap(({ drafts }) =>
          drafts.flatMap((draft) =>
            draft.take === undefined ? [] : [[draft.draftId, draft] as const],
          ),
        ),
    );
    for (const send of sends) {
      if (
        send.returned !== undefined ||
        !messageIds.has(send.messageId) ||
        send.queueEdit !== queueEdit ||
        !sameChatDraftScope(send, scope)
      )
        continue;
      for (const { draftId, target, take } of send.drafts) {
        if (
          this.readyState().retirements.entries.has(draftId) ||
          this.takenDraftReceipts.has(draftId)
        )
          continue;
        if (take !== undefined) {
          if (
            take.kept !== null &&
            this.options.ledger.keptChatDraftIsSafe?.(take) === false
          ) {
            this.holdChatDelivery(scope, [send.messageId], queueEdit);
            this.scheduleRetirementRetry();
            continue;
          }
          this.oweTakenDraftDelete(draftId, target, 0);
          changed = true;
          continue;
        }
        const original = takenById.get(draftId);
        if (original?.take !== undefined) {
          this.oweTakenDraftDelete(draftId, original.target, 0);
          changed = true;
          continue;
        }
        if (!this.retirementReady()) continue;
        const answer = this.saveRetirement(
          draftId,
          {
            confirmedAt: null,
            windowId,
            delivery: takenDelivery(draftId, target),
          },
          "retire-draft",
        );
        changed ||= answer.changed;
      }
    }
    return {
      response: { kind: "chat-draft-send-settled" },
      changed,
      delivered: null,
    };
  }

  private chatDraftTakeWasCleared(take: DraftTake): boolean {
    const fence = this.options.ledger.clearFence();
    return fence !== null && fence.cutoff > take.clearGeneration;
  }

  private settleReturnedChatDrafts(): boolean {
    let changed = false;
    let retry = false;
    for (const send of this.chatSendsWithHeldChanges()) {
      if (
        send.returned === undefined ||
        this.isRetiredAccount(send.accountId) ||
        !this.readyState().chatSends.includes(send)
      )
        continue;
      for (const { take, draftId, target } of send.drafts) {
        if (
          take === undefined ||
          this.readyState().retirements.entries.has(draftId) ||
          this.takenDraftReceipts.has(draftId)
        )
          continue;
        if (!this.chatDraftTakeWasCleared(take)) {
          if (
            send.returned === "awaiting-account" ||
            send.returned === "retry-preparing"
          ) {
            if (
              send.clientActionId !== undefined &&
              this.preparingImageRetries.has(send.clientActionId)
            )
              continue;
            if (this.isCurrentDraftAccount(send.accountId)) {
              const returned = this.chatDraftReturnDestination(
                take,
                false,
                true,
              );
              this.recordChatDraftReturn(send, returned);
              changed = true;
              retry ||= returned === "slot";
            }
            continue;
          }
          if (
            send.returned === "displaced" ||
            send.returned === "chat-displaced"
          )
            continue;
          if (
            send.returned === "chat-slot" &&
            !this.boundChatHandBackSaved(send, take)
          ) {
            retry ||= this.isCurrentDraftAccount(send.accountId);
            continue;
          }
          const mayRestore =
            send.returned === "slot" &&
            this.isCurrentDraftAccount(send.accountId);
          if (
            mayRestore &&
            this.options.ledger.restoreChatDraftTake?.(take, false) === true
          ) {
            retry = true;
            continue;
          }
          if (
            (send.returned === "slot" || take.kept !== null) &&
            this.options.ledger.keptChatDraftIsSafe?.(take) === false
          ) {
            retry ||= mayRestore || send.returned === "saved";
            continue;
          }
        }
        if (send.clientActionId !== undefined)
          this.preparingImageRetries.delete(send.clientActionId);
        this.oweTakenDraftDelete(draftId, target, 0);
        changed = true;
      }
      // Once the submitted payload has a safe home, the older rows captured
      // in the same take can be removed with it.
      if (
        send.drafts.every(
          ({ draftId, take }) =>
            take === undefined ||
            this.readyState().retirements.entries.has(draftId) ||
            this.takenDraftReceipts.has(draftId),
        )
      ) {
        for (const { draftId, target, take } of send.drafts) {
          if (
            take !== undefined ||
            this.readyState().retirements.entries.has(draftId) ||
            this.takenDraftReceipts.has(draftId)
          )
            continue;
          this.oweTakenDraftDelete(draftId, target, 0);
          changed = true;
        }
      }
    }
    if (retry) this.scheduleRetirementRetry();
    return changed;
  }

  private boundChatHandBackSaved(
    send: TrackedChatSend,
    take: DraftTake,
  ): boolean {
    if (!this.isCurrentDraftAccount(send.accountId)) return false;
    const handBack = boundChatHandBack(send, take);
    return (
      this.options.ledger.restoreChatDraftTake?.(handBack, true) !== true &&
      this.options.ledger.keptChatDraftIsSafe?.(handBack) !== false
    );
  }

  private acknowledgeDeliveries(
    windowId: string | null,
    request: Extract<LandingSendsRequest, { kind: "ack" }>,
  ): LandingSendsAnswer {
    const { revision, takenDraftIds } = request;
    const view = this.viewOf(this.readyState());
    if (windowId !== null && takenDraftIds !== undefined) {
      const acknowledged =
        this.takeAcks.get(windowId) ?? new Map<string, number>();
      const requested = new Set(takenDraftIds);
      for (const delivery of view.deliveries) {
        if (
          (delivery.taken || delivery.writePending) &&
          requested.has(delivery.draftId) &&
          delivery.revision <= revision &&
          (acknowledged.get(delivery.draftId) ?? 0) < delivery.revision
        ) {
          acknowledged.set(delivery.draftId, delivery.revision);
        }
      }
      this.takeAcks.set(windowId, acknowledged);
    } else if (windowId !== null) {
      this.acks.set(
        windowId,
        Math.max(
          this.acks.get(windowId) ?? 0,
          Math.min(revision, view.deliveryRevision),
        ),
      );
    }
    this.prune();
    return {
      response: { kind: "acknowledged", view: this.viewOf(this.readyState()) },
      changed: true,
      delivered: null,
    };
  }

  private oweTakenDraftDelete(
    draftId: string,
    target: LandingDraftDeleteTarget,
    observedRevision: number,
  ): void {
    const revision =
      Math.max(
        this.inMemoryDeliveryRevision,
        this.readyState().deliveryRevision,
      ) + 1;
    this.inMemoryDeliveryRevision = revision;
    this.takenDraftReceipts.set(draftId, {
      fence: {
        scopeHash: takenDraftScopeHash(draftId, target),
        observedRevision,
        ...(target.retract === true ? { retract: true } : {}),
      },
      delivery: {
        ...takenDelivery(draftId, target),
        deleteTarget: target,
        revision,
      },
      confirmedAt: null,
    });
    this.flushTakenDraftReceipts();
    this.emitRetirementChange();
    this.scheduleRetirementRetry();
  }

  private observeTakenDraft(request: TakenDraftOffer): LandingSendsAnswer {
    const { draftId, hostId, accountId, hostRevision } = request;
    const fence =
      this.takenDraftReceipts.get(draftId)?.fence ??
      this.readyState().retirements.entries.get(draftId)?.taken;
    if (fence === undefined && !this.retirementReady()) {
      const key = JSON.stringify([draftId, hostId, accountId]);
      const previous = this.pendingTakenOffers.get(key);
      if (previous === undefined || previous.hostRevision < hostRevision)
        this.pendingTakenOffers.set(key, request);
    }
    if (
      fence === undefined ||
      fence.scopeHash !== takenDraftScopeHash(draftId, { hostId, accountId }) ||
      this.isRetiredAccount(accountId) ||
      hostRevision <= fence.observedRevision
    )
      return unchanged({ kind: "stale", view: this.viewOf(this.readyState()) });
    this.oweTakenDraftDelete(
      draftId,
      {
        hostId,
        accountId,
        ...(fence.retract === true ? { retract: true } : {}),
      },
      hostRevision,
    );
    return {
      response: {
        kind: "delete-target-resolved",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
      delivered: null,
    };
  }

  private confirmTakenDraftDelete(
    request: Extract<LandingSendsRequest, { kind: "confirm-delete" }>,
  ): LandingSendsAnswer {
    const receipt = this.takenDraftReceipts.get(request.draftId);
    if (
      receipt === undefined ||
      receipt.delivery.revision !== request.revision ||
      receipt.delivery.deleteTarget.hostId !== request.hostId ||
      receipt.delivery.deleteTarget.accountId !== request.accountId ||
      receipt.delivery.deleteTarget.retract !== request.retract ||
      !this.final(request.revision, request.draftId)
    )
      return unchanged({ kind: "stale", view: this.viewOf(this.readyState()) });
    this.takenDraftReceipts.set(request.draftId, {
      ...receipt,
      confirmedAt: this.options.clock.now(),
    });
    for (const observed of this.takeAcks.values())
      observed.delete(request.draftId);
    this.flushTakenDraftReceipts();
    return {
      response: {
        kind: "delete-confirmed",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
      delivered: null,
    };
  }

  private flushTakenDraftReceipts(): void {
    if (!this.retirementReady() || this.takenDraftReceipts.size === 0) return;
    const state = this.readyState();
    let retirements = state.retirements;
    const deliveries = state.deliveries.filter(
      ({ draftId }) => !this.takenDraftReceipts.has(draftId),
    );
    for (const [draftId, { fence, delivery, confirmedAt }] of this
      .takenDraftReceipts) {
      retirements = updateTakenDraftHostFence(retirements, draftId, fence);
      if (confirmedAt === null) deliveries.push(delivery);
      else
        retirements = confirmLandingDraftHostDelete(
          retirements,
          draftId,
          confirmedAt,
        );
    }
    const chatSends = state.chatSends.filter(({ drafts }) =>
      drafts.some(({ draftId }) => !retirements.entries.has(draftId)),
    );
    if (
      this.commit(
        {
          ...state,
          chatSends,
          retirements,
          deliveries,
          deliveryRevision: Math.max(
            state.deliveryRevision,
            this.inMemoryDeliveryRevision,
          ),
        },
        "retire-draft",
      )
    )
      this.takenDraftReceipts.clear();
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

  private retireDraft(
    request: RetireDraftRequest,
    windowId: string | null,
  ): LandingSendsAnswer {
    const { hostDeleted, clearRevision, legacy } = request;
    const confirmedDelivery =
      request.hostDelivered === true && request.deleteTarget !== null;
    const { draftId, deleteTarget } = request;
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
    return {
      response: { kind: "unavailable", reason: "retirement not saved" },
      changed: this.publishPendingLandingDelete(draftId, nextIntent),
      delivered: null,
    };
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
      undefined,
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
    const chatSends = state.chatSends.filter((send) =>
      send.drafts.some(({ draftId: id }) => !retirements.entries.has(id)),
    );
    if (
      retirements !== state.retirements ||
      settles ||
      resolveTarget ||
      chatSends.length !== state.chatSends.length
    ) {
      const stamps = new Map(state.stamps);
      const clearedStampIds = new Set(state.clearedStampIds);
      const cleared = settles && clearedStampIds.delete(draftId);
      if (settles) stamps.delete(draftId);
      const revision =
        Math.max(state.deliveryRevision, this.inMemoryDeliveryRevision) +
        (retired ? 0 : 1);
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
          : retired ||
              delivery === null ||
              (confirmedAt !== null && delivery.epicId === null)
            ? state.deliveries
            : [
                ...state.deliveries,
                { ...delivery, cleared: cleared || delivery.cleared, revision },
              ],
      };
      if (!this.commit(next, what)) return false;
    }
    this.pendingRetirements.delete(draftId);
    this.unpublishedDraftIds.delete(draftId);
    this.supersededDraftIds.delete(draftId);
    if (delivery?.epicId != null) this.publishingDrafts.delete(draftId);
    if (confirmedAt !== null) this.forgetLandingDeleteRevision(draftId);
    if (this.retirementView.pendingIds?.includes(draftId))
      this.emitRetirementChange();
    return true;
  }

  private publishPendingLandingDelete(
    id: string,
    intent: PendingRetirement,
  ): boolean {
    if (
      intent.delivery?.epicId == null ||
      intent.delivery.deleteTarget === null ||
      intent.confirmedAt !== null ||
      this.landingDeleteRevisions.has(id)
    )
      return false;
    const deleteRevision =
      Math.max(
        this.inMemoryDeliveryRevision,
        this.readyState().deliveryRevision,
      ) + 1;
    this.inMemoryDeliveryRevision = deleteRevision;
    this.landingDeleteRevisions.set(id, {
      revision: deleteRevision,
      accountId: intent.delivery.deleteTarget.accountId,
    });
    return true;
  }

  private flushPendingRetirements(): void {
    for (const [id, intent] of this.pendingRetirements) {
      const what = intent.delivery?.epicId != null ? "settle" : "retire-draft";
      const before = this.readyState();
      if (!this.persistRetirement(id, intent, what)) {
        if (this.publishPendingLandingDelete(id, intent)) this.emit();
        continue;
      }
      if (!before.retirements.entries.has(id))
        this.retryCommitted?.(id, intent.windowId);
      if (this.readyState() !== before) this.emit();
    }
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
      this.flushTakenDraftReceipts();
      if (this.replayHeldChatSends()) this.emit();
      this.flushPendingRetirements();
      if (this.replayChatDeliveries()) this.emit();
      if (this.settleLandingRecoveryWrites()) this.emit();
      if (this.settleReturnedChatDrafts()) this.emit();
      if (
        this.pendingRetirements.size > 0 ||
        this.takenDraftReceipts.size > 0 ||
        [...this.heldChatSends.values()].some(
          ({ send }) => !this.isRetiredAccount(send.accountId),
        )
      )
        this.scheduleRetirementRetry();
      else if (this.retirementRetry === null) this.retirementRetryAttempt = 0;
    });
  }

  claim(
    request: LandingSendClaim,
    windowId: string,
    copies: LandingDraftCopies,
    handoffAdmission: (
      key: string,
      value: string,
      revision: number,
    ) => "allowed" | "legacy" | "changed",
  ): LandingSendClaimResponse {
    if (
      this.indexHeld ||
      this.status.kind !== "ready" ||
      !this.accountEvidenceReady()
    )
      return { kind: "legacy" };
    const fence = this.options.ledger.clearFence();
    if (fence === null || fence.revision !== request.clearRevision)
      return { kind: "stale" };
    if (!this.isCurrentDraftAccount(request.stamp.accountId))
      return { kind: "changed" };
    const { handoff, stamp } = request;
    if (!claimMatchesStamp(request)) return { kind: "changed" };
    const { state } = this.status;
    if (state.claimedHandoffs.has(handoff.key)) return { kind: "sending" };
    const admission = handoffAdmission(
      handoff.key,
      handoff.value,
      fence.revision,
    );
    if (admission !== "allowed") return { kind: admission };
    const claimedHandoffs = new Map(state.claimedHandoffs);
    claimedHandoffs.set(handoff.key, {
      accountId: stamp.accountId,
      value: handoff.value,
    });
    const answer = this.stamp(
      { kind: "stamp", draftId: request.draftId, stamp },
      windowId,
      copies,
      { ...state, claimedHandoffs },
    );
    switch (answer.response.kind) {
      case "stamped":
        return {
          kind: "claimed",
          view: answer.response.view,
          clearRevision: fence.revision,
        };
      case "changed":
      case "sending":
        return { kind: answer.response.kind };
      default:
        return { kind: "unavailable" };
    }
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
    const publishedTo = this.publishingDrafts.get(request.draftId);
    const draftHostId =
      request.stamp.draftHostId === null &&
      publishedTo?.accountId === request.stamp.accountId
        ? publishedTo.hostId
        : request.stamp.draftHostId;
    const stamp: StoredStamp = { ...request.stamp, draftHostId, sendSequence };
    const stamps = new Map(state.stamps);
    stamps.set(request.draftId, stamp);
    const next: LandingSendsState = {
      ...state,
      stamps,
      sendSequence,
    };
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
    const handoffKey = landingHandoffKey(stamp);
    const failure =
      request.outcome !== "given-up" &&
      !state.clearedStampIds.has(request.draftId)
        ? this.undeliveredSends?.prepareLandingDeadlineFailure(
            handoffKey,
            stamp,
          )
        : undefined;
    if (failure === null)
      return unchanged({ kind: "unavailable", reason: "handoff is unread" });
    const stamps = new Map(state.stamps);
    stamps.delete(request.draftId);
    const clearedStampIds = new Set(state.clearedStampIds);
    const cleared = clearedStampIds.delete(request.draftId);
    const claimedHandoffs = new Map(state.claimedHandoffs);
    if (request.outcome === "given-up") claimedHandoffs.delete(handoffKey);
    if (failure?.value != null) {
      claimedHandoffs.set(handoffKey, {
        accountId: stamp.accountId,
        value: failure.value,
        deadlineFailed: true,
      });
    }
    if (
      !this.commit(
        { ...state, stamps, clearedStampIds, claimedHandoffs },
        "settle",
      )
    )
      return unchanged({ kind: "unavailable", reason: "not saved" });
    if (failure?.value != null)
      this.undeliveredSends?.landingClaimSourceChanged();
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
    const publishedTo = this.publishingDrafts.get(draftId);
    // The create can target a different host from the draft's mirror. A
    // renderer without a mirror owner lets the first owner document resolve
    // the route. Older stamps omitted draftHostId and used the create host.
    const hostId =
      stamp.draftHostId === null
        ? publishedTo?.accountId === stamp.accountId
          ? publishedTo.hostId
          : null
        : (stamp.draftHostId ?? stamp.hostId);
    return {
      // A current-process ID main minted and never admitted for publication
      // cannot have a host row. An older unknown route still needs an owner offer.
      confirmedAt:
        hostId === null && this.unpublishedDraftIds.has(draftId)
          ? this.options.clock.now()
          : null,
      windowId,
      delivery: {
        draftId,
        epicId: stamp.epicId,
        sendSequence: stamp.sendSequence,
        fingerprint: stamp.fingerprint,
        deleteTarget:
          hostId === null ? null : { hostId, accountId: stamp.accountId },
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

  private confirmPendingLandingDelete(
    request: Extract<LandingSendsRequest, { kind: "confirm-delete" }>,
    intent: PendingRetirement,
  ): LandingSendsAnswer {
    const { delivery } = intent;
    if (
      this.landingDeleteRevisions.get(request.draftId)?.revision !==
        request.revision ||
      delivery?.deleteTarget?.hostId !== request.hostId ||
      delivery.deleteTarget.accountId !== request.accountId ||
      delivery.deleteTarget.retract !== request.retract ||
      !this.final(request.revision, request.draftId)
    )
      return unchanged({ kind: "stale", view: this.viewOf(this.readyState()) });
    if (intent.confirmedAt !== null)
      return unchanged({
        kind: "delete-confirmed",
        view: this.viewOf(this.readyState()),
      });
    this.pendingRetirements.set(request.draftId, {
      ...intent,
      confirmedAt: this.options.clock.now(),
    });
    this.flushPendingRetirements();
    this.emit();
    return unchanged({
      kind: "delete-confirmed",
      view: this.viewOf(this.readyState()),
    });
  }

  private forgetLandingDeleteRevision(id: string): boolean {
    if (!this.landingDeleteRevisions.delete(id)) return false;
    for (const observed of this.takeAcks.values()) observed.delete(id);
    return true;
  }

  private confirmDelete(
    request: Extract<LandingSendsRequest, { readonly kind: "confirm-delete" }>,
    state: LandingSendsState,
  ): LandingSendsAnswer {
    const { draftId, revision } = request;
    const fromPending =
      this.landingDeleteRevisions.get(draftId)?.revision === revision;
    const delivery = state.deliveries.find(
      (row) =>
        row.draftId === draftId && (row.revision === revision || fromPending),
    );
    const scoped =
      fromPending ||
      state.retirements.entries.get(draftId)?.taken !== undefined;
    if (
      delivery?.deleteTarget?.hostId !== request.hostId ||
      delivery.deleteTarget.accountId !== request.accountId ||
      delivery.deleteTarget.retract !== request.retract ||
      !this.final(revision, scoped ? draftId : undefined)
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
    const tracked = this.forgetLandingDeleteRevision(draftId);
    if (tracked) this.emit();
    return {
      response: {
        kind: "delete-confirmed",
        view: this.viewOf(this.readyState()),
      },
      changed: !tracked,
      delivered: null,
    };
  }

  private final(revision: number, takenId: string | undefined): boolean {
    const live = this.liveWindows?.() ?? [];
    return (
      live.length > 0 &&
      live.every(
        (windowId) =>
          (this.acks.get(windowId) ?? 0) >= revision ||
          (takenId !== undefined &&
            (this.takeAcks.get(windowId)?.get(takenId) ?? 0) >= revision),
      )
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

  private hasInMemoryDeletes(): boolean {
    return (
      this.takenDraftReceipts.size > 0 ||
      [...this.pendingRetirements].some(
        ([id, { confirmedAt }]) =>
          this.landingDeleteRevisions.has(id) && confirmedAt === null,
      )
    );
  }

  private viewOf(state: LandingSendsState): LandingSendsView {
    const stamps = [...state.stamps]
      .filter(([id]) => !this.indexHeld || this.freshDraftIds.has(id))
      .map(
        ([id, { sendSequence: _sequence, ...stamp }]) => [id, stamp] as const,
      );
    const durableDeliveries = [
      ...state.deliveries.filter(
        ({ draftId }) => !this.takenDraftReceipts.has(draftId),
      ),
      ...[...this.takenDraftReceipts.values()].flatMap(
        ({ delivery, confirmedAt }) => (confirmedAt === null ? [delivery] : []),
      ),
    ];
    const deliveries: LandingDelivery[] = [];
    for (const { draftId, revision, deleteTarget } of durableDeliveries) {
      const taking = this.takenDraftReceipts.has(draftId);
      if (
        (this.pendingRetirements.has(draftId) &&
          this.landingDeleteRevisions.has(draftId)) ||
        (this.indexHeld && !this.freshDraftIds.has(draftId) && !taking)
      )
        continue;
      const taken =
        taking || state.retirements.entries.get(draftId)?.taken !== undefined;
      deliveries.push({
        draftId,
        revision,
        deleteTarget:
          hostDeleteConfirmed(state, draftId) && !taking ? null : deleteTarget,
        final: this.final(revision, taken ? draftId : undefined),
        ...(taken ? { taken: true as const } : {}),
      });
    }
    for (const [id, { delivery, confirmedAt }] of this.pendingRetirements) {
      const deleteRevision = this.landingDeleteRevisions.get(id)?.revision;
      if (
        delivery?.deleteTarget == null ||
        confirmedAt !== null ||
        deleteRevision === undefined
      )
        continue;
      deliveries.push({
        draftId: delivery.draftId,
        revision: deleteRevision,
        deleteTarget: delivery.deleteTarget,
        final: this.final(deleteRevision, delivery.draftId),
        writePending: true,
      });
    }
    return {
      coverage:
        this.retirementReady() && this.accountEvidenceReady()
          ? "complete"
          : "fresh-only",
      displacedDraftRevision: this.displacedDraftRevision,
      stamps: Object.fromEntries(
        stamps.filter(([id]) => !state.clearedStampIds.has(id)),
      ),
      clearedStamps: Object.fromEntries(
        stamps.filter(([id]) => state.clearedStampIds.has(id)),
      ),
      retiredDraftIds: [...state.retirements.entries.keys()],
      deliveryRevision: Math.max(
        state.deliveryRevision,
        this.inMemoryDeliveryRevision,
      ),
      deliveries,
    };
  }

  private readyState(): LandingSendsState {
    return this.status.kind === "ready" ? this.status.state : EMPTY_STATE;
  }

  /** Clear removes local drafts while their creates can still land. */
  private acceptClear(): void {
    this.displacedDraftRevision++;
    // A read retry can publish window rows synchronously. Let the Clear
    // listeners discard their old snapshots before normal read recovery.
    const wasIndexHeld = this.indexHeld;
    this.indexHeld = false;
    this.freshDraftIds.clear();
    this.supersededDraftIds.clear();
    this.supersededByDraftId.clear();
    this.admittedComposerIds.clear();
    this.servedComposerIds.clear();
    if (this.status.kind !== "ready") {
      this.emitRetirementChange();
      return;
    }
    const { state } = this.status;
    const cleared = {
      ...state,
      clearedStampIds: new Set(state.stamps.keys()),
      claimedHandoffs: EMPTY_STATE.claimedHandoffs,
    };
    // The ledger cutoff also marks these stamps on reload if this write fails.
    if (!this.commit(cleared, "clear") && this.retirementReady())
      this.status = { kind: "ready", state: cleared };
    if (wasIndexHeld) this.emitRetirementChange();
    this.settleReturnedChatDrafts();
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
    const claimedHandoffs = new Map(
      [...proposed.claimedHandoffs].filter(
        ([key, claim]) =>
          this.undeliveredSends?.hasPromotedLandingClaim(key, claim) !== true,
      ),
    );
    if (claimedHandoffs.size !== proposed.claimedHandoffs.size)
      proposed = { ...proposed, claimedHandoffs };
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
    if (next.chatSends !== this.knownChatSends) this.displacedDraftRevision++;
    if (
      next.chatSends !== this.knownChatSends &&
      this.originatedChatTakes.size > 0
    ) {
      const retainedIds = new Set(
        next.chatSends.flatMap(({ drafts }) =>
          drafts.map(({ draftId }) => draftId),
        ),
      );
      for (const id of this.originatedChatTakes)
        if (!retainedIds.has(id)) this.originatedChatTakes.delete(id);
    }
    this.knownChatSends = next.chatSends;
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
    if (entries !== null) {
      for (const id of entries.keys()) {
        this.admittedComposerIds.delete(id);
        this.servedComposerIds.delete(id);
      }
    }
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
    const taken = new Set([
      ...this.openTakenDraftIds(),
      ...this.takenDraftReceipts.keys(),
    ]);
    if (!this.retirementReady()) pendingIds.push(...taken);
    const retiredEntries = this.retirementReady()
      ? new Set([...(entries?.keys() ?? []), ...taken])
      : null;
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
    const claimSourceReady = this.claimedHandoffsForRead() !== null;
    if (claimSourceReady !== this.claimSourceReady) {
      this.claimSourceReady = claimSourceReady;
      this.undeliveredSends?.landingClaimSourceChanged();
    }
    for (const listener of [...this.changeListeners]) listener();
  }
}

function hasDisplacedReturn(send: TrackedChatSend): boolean {
  return (
    send.returned === "chat-displaced" ||
    (send.returned === "displaced" && send.sandboxReservation === undefined)
  );
}

function boundChatHandBack(send: TrackedChatSend, take: DraftTake): DraftTake {
  return {
    ...take,
    address: { kind: "chat-composer", key: chatDraftKey(send) },
    freshId: chatRecoveryDraftId(send.clientActionId ?? send.messageId),
    kept: null,
  };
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

// An offer can prove its scope again after the confirmed delete route is erased.
function takenDraftScopeHash(
  draftId: string,
  target: LandingDraftDeleteTarget,
): string {
  return createHash("sha256")
    .update(JSON.stringify([draftId, target.hostId, target.accountId]))
    .digest("hex");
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

function landingHandoffKey(stamp: LandingSendStamp): string {
  return undeliveredSendRecordKey(
    UNDELIVERED_SEND_STORE_NAMES[0],
    [stamp.accountId, stamp.epicId].join("\x1f"),
  );
}

function claimMatchesStamp({ stamp, handoff }: LandingSendClaim): boolean {
  const key = [stamp.accountId, stamp.epicId].join("\x1f");
  if (handoff.key !== landingHandoffKey(stamp)) return false;
  let value: unknown;
  try {
    value = JSON.parse(handoff.value);
  } catch {
    return false;
  }
  return (
    isRecord(value) &&
    value.key === key &&
    value.hostId === stamp.hostId &&
    value.epicId === stamp.epicId &&
    value.userId === stamp.accountId &&
    value.status === "pending" &&
    value.opensNewTask === true &&
    typeof value.chatId === "string" &&
    typeof value.messageId === "string" &&
    typeof value.clientActionId === "string" &&
    value.createdAt === stamp.sentAt
  );
}

function fileText(state: LandingSendsState, generation: number): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    body: {
      stamps: Object.fromEntries(state.stamps),
      claimedHandoffs: Object.fromEntries(state.claimedHandoffs),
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
  const claimedHandoffs = new Map<string, ClaimedHandoff>();
  if (generation >= cutoff && isRecord(body.claimedHandoffs)) {
    for (const [key, entry] of Object.entries(body.claimedHandoffs)) {
      if (!isRecord(entry) || typeof entry.accountId !== "string") continue;
      const handoff = landingClaimHandoffSchema.safeParse({
        key,
        value: entry.value,
      });
      if (handoff.success)
        claimedHandoffs.set(key, {
          accountId: entry.accountId,
          value: handoff.data.value,
          ...(entry.deadlineFailed === true
            ? { deadlineFailed: true as const }
            : {}),
        });
    }
  }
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
      claimedHandoffs,
      chatSends: readChatDraftSends(body.chatSends),
      sendSequence,
      deliveries,
      deliveryRevision,
      clearedStampIds,
      retirements,
    },
  };
}

function takenDelivery(
  draftId: string,
  deleteTarget: LandingDraftDeleteTarget,
): Omit<StoredDelivery, "revision"> {
  return {
    draftId,
    epicId: null,
    sendSequence: null,
    deleteTarget,
    fingerprint: null,
    cleared: false,
  };
}

function queueEditProofKey(messageId: string, fingerprint: string): string {
  return JSON.stringify([messageId, fingerprint]);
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

function sameChatDraftSubmission(
  current: TrackedChatSend,
  requested: ChatDraftSend,
): boolean {
  if (
    current.submissionFingerprint !== requested.submissionFingerprint ||
    current.queueEditProof?.messageId !== requested.queueEditProof?.messageId ||
    current.queueEditProof?.fingerprint !==
      requested.queueEditProof?.fingerprint
  )
    return false;
  const hasWireProof =
    current.submissionFingerprint !== undefined ||
    current.queueEditProof?.fingerprint !== undefined;
  if (!hasWireProof && current.drafts.length !== requested.drafts.length)
    return false;
  return requested.drafts.every((draft) =>
    current.drafts.some(
      (original) =>
        original.draftId === draft.draftId &&
        (hasWireProof ||
          draft.source === undefined ||
          original.take?.submitted === draft.source.row),
    ),
  );
}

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
      typeof value.draftHostId === "string" || value.draftHostId === null
        ? value.draftHostId
        : undefined,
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
