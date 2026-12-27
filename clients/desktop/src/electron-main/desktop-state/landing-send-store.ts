import { chatDraftKey } from "@traycer-clients/shared/chat-draft-address";
import {
  isStampedDraftKey,
  parseStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import type { LandingRecoveryUpgrade } from "@traycer-clients/shared/landing-draft-projection";
import { z } from "zod";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { hexHashesIn } from "../draft-images/draft-image-store";
import {
  UNSENT_EDIT_PREFIX,
  chatDraftRestoreClaimSchema,
  chatDraftSendSchema,
  chatRecoveryDraftId,
  sameChatDraftRestoreClaim,
  desktopDraftDeliverySchema,
  HELD_LANDING_SEND_DEADLINE_MS,
  parseMirroredDraftRow,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  ChatDraftRestoreClaim,
  ChatDraftReturnDestination,
  DraftRestoreExpectation,
  ChatDraftSend,
  ChatDraftSendScope,
  ChatDraftTakeProjection,
  ConfirmedLandingDraftSource,
  DisplacedDraftRecovery,
  QueueEditDraftProof,
  LandingDelivery,
  LandingDraftDeleteTarget,
  LandingDraftRetirementSnapshot,
  PendingComposerSave,
  LandingSendsRequest,
  LiveChatSend,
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
import type { DraftRestoreConflict, DraftTakeSlot } from "./draft-takes";
import {
  authoredDraftEditId,
  draftTakeAddressSchema,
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
import {
  ChangeLines,
  readLines,
  withLines,
  type ChangeLine,
  type ReadLines,
} from "./change-lines";
import type {
  UndeliveredSendsClearFence,
  UndeliveredSendsFs,
} from "./undelivered-sends-store";

export const LANDING_SENDS_FILE_NAME = "landing-sends.json";
const TMP_FILE_NAME = `${LANDING_SENDS_FILE_NAME}.tmp`;
/** Every change since the list was last written whole. */
export const LANDING_SENDS_CHANGES_FILE_NAME = "landing-sends-changes.jsonl";
/**
 * Files a Clear leaves to this store so delivery evidence survives it.
 */
export const LANDING_SENDS_CLEARED_BY_STORE: ReadonlySet<string> = new Set([
  LANDING_SENDS_FILE_NAME,
  TMP_FILE_NAME,
  LANDING_SENDS_CHANGES_FILE_NAME,
]);
/** The record envelope `DesktopStateService` writes. */
const FORMAT_VERSION = 2;
const RETRY_BASE_MS = 1_000;
const UNPUBLISHED_DRAFT_ID_CAP = 10_000;
const RETRY_MAX_MS = 30_000;

/** Saves that are made to write the list, whatever they changed. */
const WHOLE_LIST_WRITES: ReadonlySet<LandingSendWrite> = new Set([
  "retire-account",
  "clear",
  "whole-list",
]);
/**
 * What a power failure takes back here is asked for again at the next start.
 * Its force is started all the same: until it ends, the second deletion of a
 * confirmed one can take words written under that id on another device.
 */
const UNAWAITED_WRITES: ReadonlySet<LandingSendWrite> = new Set([
  "confirm-delete",
  "prune",
]);

type LandingSendWrite =
  | "restore-draft"
  | "track-chat-send"
  | "retire-account"
  | "retire-draft"
  | "resolve-delete-target"
  | "confirm-delete"
  | "prune"
  | "clear"
  | "whole-list"
  | "change-line";

/** A retired draft and its outstanding host delete. */
interface StoredDelivery {
  readonly draftId: string;
  readonly epicId: null;
  readonly deleteTarget: LandingDraftDeleteTarget | null;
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

/** Only the accepted operation can reserve a staged retirement. A failed
 * write keeps its original ownership check, never a renderer callback. */
export interface StagedLandingRetirement {
  readonly scopeHash: string;
  readonly retryState: () => "ready" | "held" | "stale";
  /** Write the committed retirement's lineage; whether it is recorded now. */
  readonly onCommitted: () => Promise<boolean>;
  /** Whether this process can still record that lineage. */
  readonly owesLineage: () => boolean;
}

interface PendingRetirement {
  readonly staged?: StagedLandingRetirement;
  readonly delivery: Omit<StoredDelivery, "revision"> | null;
  readonly confirmedAt: number | null;
  readonly windowId: string | null;
  readonly confirmedAccountId?: string;
}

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
  drafts: z.array(trackedDraftSchema),
  admission: z
    .strictObject({
      originalActionId: z.string().min(1),
      owner: z.uuid(),
      version: z.number().int().nonnegative(),
      retryConsumed: z.boolean(),
      failed: z.boolean(),
      memoryHeld: z.boolean(),
      keys: z.array(z.string()),
      clearGeneration: z.number().int().nonnegative(),
    })
    .optional(),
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
/**
 * A restore saved here before its row reached the preference file: the row
 * main installed, and whether what the restore owes was settled (the host
 * told it landed, or its handoff released what it wrote). Put back on the
 * next launch if that write was lost, and answers the same claim from any
 * window as already restored.
 */
const restoreReceiptSchema = z.strictObject({
  claim: chatDraftRestoreClaimSchema,
  address: draftTakeAddressSchema,
  draftId: z.string().min(1),
  editId: z.string().min(1),
  row: z.string(),
  /** The clear generation it was saved under: a later clear discards it. */
  clearGeneration: z.number().int().nonnegative(),
  acknowledged: z.boolean(),
});
type RestoreReceipt = z.infer<typeof restoreReceiptSchema>;
const RESTORE_RECEIPT_CAP = 256;
type TrackedDraft = z.infer<typeof trackedDraftSchema>;
type TrackedChatSend = z.infer<typeof trackedChatSendSchema>;

interface HeldChatSend {
  readonly send: TrackedChatSend;
  readonly outcome: "pending" | "confirmed" | "refused";
}

interface LandingSendsState {
  /** Payload-free keys survive retirement of the last copy of a send. */
  readonly liveReceipts: ReadonlySet<string>;
  readonly chatSends: readonly TrackedChatSend[];
  readonly restoreReceipts: readonly RestoreReceipt[];
  readonly deliveries: readonly StoredDelivery[];
  readonly deliveryRevision: number;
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
  ): { readonly draftId: string; readonly joined?: string | undefined } | null;
  prepareDraftRestore?(
    edit: AuthoredDraftEdit,
    expected: DraftRestoreExpectation,
  ):
    | { readonly kind: "admit"; readonly slot: DraftTakeSlot }
    | DraftRestoreConflict
    | null;
  installDraftRestore?(edit: AuthoredDraftEdit, slot: DraftTakeSlot): void;
  currentDraftSlotId?(address: DraftTakeAddress): string | null;
  composerSlotRow?(address: DraftTakeAddress, draftId: string): string | null;
  acceptComposerSave?(
    address: DraftTakeAddress,
    draftId: string,
    editId: string | null,
    save: PendingComposerSave,
    revision: number,
  ): void;
  matchingComposerEdit?(
    address: DraftTakeAddress,
    draftId: string,
    editId: string | null,
    acknowledgedRevision: number | undefined,
  ): Readonly<Record<string, unknown>> | null;
  sealRetiredDraftSlot?(address: DraftTakeAddress, draftId: string): void;
  reinstallDraftRestore?(
    restored: {
      readonly address: DraftTakeAddress;
      readonly draftId: string;
      readonly editId: string;
      readonly row: string;
    },
    earlierEditIds: ReadonlySet<string>,
    hasReceipt: (draftId: string) => boolean,
  ): "present" | "reinstalled" | "superseded";
  releaseDraftSlot?(
    address: DraftTakeAddress,
    draftId: string,
    clearRevision: number,
    clearSharedEdit: boolean,
  ): void;
  readHeldLiveSends?(): string | null;
  saveHeldLiveSends?(serialized: string | null): void;
  prepareLiveDraftTake?(source: DraftTakeSource): DraftTake | null;
  prepareChatDraftTake?(source: DraftTakeSource): DraftTake | null;
  applyChatDraftTake?(take: DraftTake): void;
  canRestoreChatDraftTake?(take: DraftTake, newAddress: boolean): boolean;
  restoreChatDraftTake?(take: DraftTake, newAddress: boolean): boolean;
  chatDraftReturnId?(take: DraftTake): string;
  clearAwaitingProof?(): boolean;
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
  canRetireConfirmed?(
    draftId: string,
    accountId: string,
    source: ConfirmedLandingDraftSource,
  ): boolean;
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
  liveReceipts: new Set(),
  chatSends: [],
  restoreReceipts: [],
  deliveries: [],
  deliveryRevision: 0,
  retirements: EMPTY_LANDING_DRAFT_RETIREMENTS,
};

/** Durable chat takes, draft retirements, and outstanding host deletes. */
export class LandingSendStore {
  private readonly path: string;
  private readonly tmpPath: string;
  private readonly changesPath: string;
  private readonly changes: ChangeLines;
  /** The generation in the list itself; a line can carry a later one. */
  private listGeneration = 0;
  /** The texts in the list itself. */
  private listTexts: ReadonlySet<string> = new Set();
  /** What the start read is not what the next start would read from the list alone. */
  private wholeListOwed = false;
  private wholeListQueued = false;
  private disposed = false;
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
  /** The window whose document dispatched each originated take. */
  private readonly chatTakeOwners = new Map<string, string>();
  private readonly liveDocuments = new Map<string, string>();
  private liveDeadline: DesktopStateTimer | null = null;
  private loadedLiveBackup = false;
  private knownLiveReceipts = EMPTY_STATE.liveReceipts;
  private readonly retryingLiveSends = new Map<
    string,
    {
      readonly owner: string;
      readonly send: ChatDraftSend;
      readonly until: number;
      readonly deadlineAt: number;
    }
  >();
  /**
   * Originated takes whose window's document ended before the take was
   * settled (a reload, a crash, a closed window), each with the time its
   * recovery is ready: the replacement session recovers them as it does a
   * take from an earlier process.
   */
  private readonly abandonedChatTakes = new Map<string, number>();
  private readonly resumedRecoveryReadyAt: number;
  private knownChatSends: readonly TrackedChatSend[] = [];
  private readonly pendingRetirements = new Map<string, PendingRetirement>();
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
          readonly accountId: string;
          readonly windowId: string;
          readonly draftId: string;
          readonly fingerprint: string;
        } | null,
      ) => boolean | null | "awaiting-renderer")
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
  private readonly stagedWrites = new Set<Promise<void>>();
  /**
   * Committed staged retirements whose lineage is not recorded yet. Each
   * stays owed until its write lands: the driver proves a retired source
   * only by that lineage, and nothing else can retire it again. One this
   * process can no longer record is dropped at the next retry.
   */
  private readonly owedStagedLineage = new Map<
    string,
    StagedLandingRetirement
  >();
  private readonly stagedLineageInFlight = new Set<string>();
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
  private readonly composerWriters = new Map<
    string,
    {
      key: string;
      draftId: string;
      editId: string | null;
      windowId: string;
      expiresAt: number;
      save: PendingComposerSave;
    }
  >();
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
    this.changesPath = join(options.directory, LANDING_SENDS_CHANGES_FILE_NAME);
    this.changes = new ChangeLines(this.changesPath, options.fs);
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
    // Even an unreadable ledger must not hide a backup in the draft store.
    this.restoreLiveBackup();
  }

  private loadWithFence(
    fence: UndeliveredSendsClearFence | null,
    publish: boolean,
  ): void {
    if (this.pendingDirectorySync && !this.syncDirectory()) return;
    this.deleteLeftOver();
    const parsed = this.readList();
    if (parsed.kind === "error") {
      this.hold("could not read the file", parsed.error);
      return;
    }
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
    const state = fence
      ? this.withoutClearedLiveSends(parsed.state, fence.cutoff)
      : parsed.state;
    if (state !== parsed.state) this.wholeListOwed = true;
    this.status = { kind: "ready", state };
    this.resumeLines(parsed);
    if (!this.changes.empty && this.clearedSinceList(fence))
      this.wholeListOwed = true;
    if (fence !== null && wasIndexHeld) {
      if (!this.commitAtGeneration(state, "clear", fence.generation)) {
        this.hold(
          "could not rebase sends after the import index recovered",
          null,
        );
        return;
      }
    }
    this.knownLiveReceipts = this.readyState().liveReceipts;
    this.knownChatSends = this.readyState().chatSends;
    this.restoreLiveBackup();
    this.scheduleLiveDeadline();
    this.indexHeld = fence === null;
    this.flushTakenDraftReceipts();
    if (fence !== null) {
      if (!this.removeRetiredSends(fence)) return;
      this.freshDraftIds.clear();
    }
    for (const { accountId, drafts } of this.readyState().chatSends)
      for (const { take } of drafts)
        if (take !== undefined)
          this.options.ledger.applyChatDraftTake?.(
            stampedDraftTake(accountId, take),
          );
    this.reinstallSavedRestores();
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
    this.writeOwedList();
    this.queueWholeList();
    if (publish) {
      this.prune();
      this.emitRetirementChange();
      this.emit();
    }
  }

  /** The list with the lines behind it. A list that is not there starts empty. */
  private readList(): ListRead {
    const changes = this.readText(this.changesPath);
    if (changes.kind === "error") return changes;
    const list = this.readText(this.path);
    if (list.kind === "error") return list;
    return parseFile(list.text, changes.text, this.options.clock.now());
  }

  private readText(path: string): TextRead {
    try {
      return { kind: "ok", text: this.options.fs.readFile(path) };
    } catch (error) {
      return isMissing(error)
        ? { kind: "ok", text: null }
        : { kind: "error", error };
    }
  }

  private resumeLines({ list }: ReadListOk): void {
    const { lines } = list;
    this.changes.resume(lines, list.text);
    this.listGeneration = list.generation;
    this.listTexts = list.texts;
    if (lines.kind !== "none" && !this.changes.open) this.wholeListOwed = true;
    if (lines.kind !== "continued" || lines.damaged === 0) return;
    this.options.logger.warn("[landing-sends] skipped damaged changes", {
      damaged: lines.damaged,
      used: lines.lines.length,
    });
  }

  /**
   * Writes the list whole when what the start read must not be left as it is.
   * `false` while that is still owed.
   */
  private writeOwedList(): boolean {
    if (!this.wholeListOwed) return true;
    return (
      this.status.kind === "ready" &&
      this.commitAtGeneration(
        this.status.state,
        "whole-list",
        this.options.ledger.clearFence()?.generation ?? this.fileGeneration,
      )
    );
  }

  /** The list was written before the last Clear, which may have died before it was written again. */
  private clearedSinceList(fence: UndeliveredSendsClearFence | null): boolean {
    return fence !== null && this.listGeneration < fence.cutoff;
  }

  /** A save the app died in leaves its text here, and the next whole list can be hours away. */
  private deleteLeftOver(): void {
    try {
      this.unlinkIfPresent(this.tmpPath);
    } catch (error) {
      this.options.logger.warn("[landing-sends] could not delete a left-over", {
        error: loggableError(error),
      });
    }
  }

  private unlinkIfPresent(path: string): void {
    try {
      this.options.fs.unlink(path);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  /** Remove the account's sends while retaining outstanding delete receipts. */
  retireAccount(hash: string, fence: UndeliveredSendsClearFence): void {
    this.retiredAccounts.add(hash);
    if (this.status.kind !== "ready") this.loadWithFence(fence, false);
    if (
      !this.removeRetiredSends(fence) ||
      !this.writeOwedList() ||
      !this.changes.empty
    )
      throw new Error("landing send retirement is held");
    for (const [name, row] of this.heldChatSends) {
      if (
        (row.send.admission || row.outcome !== "confirmed") &&
        row.send.sandboxReservation === undefined &&
        credentialAccountHash(row.send.accountId) === hash
      ) {
        this.heldChatSends.delete(name);
      }
    }
    this.saveLiveBackup();
    for (const [id, { send }] of this.retryingLiveSends) {
      if (credentialAccountHash(send.accountId) === hash)
        this.retryingLiveSends.delete(id);
    }
    // A failed write before rename can leave an older copy in the temp file.
    this.unlinkIfPresent(this.tmpPath);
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
    const deliveries = withoutConfirmedDeleteTargets(state);
    // A queued sandbox send needs its reservation when its owner signs in
    // again. Saved restores stay too: they answer the account's own claims
    // when it returns.
    const chatSends = state.chatSends.filter(
      ({ accountId, sandboxReservation }) =>
        sandboxReservation !== undefined || !this.isRetiredAccount(accountId),
    );
    if (
      deliveries === state.deliveries &&
      chatSends.length === state.chatSends.length &&
      this.changes.empty
    )
      return true;
    if (
      this.commitAtGeneration(
        { ...state, deliveries, chatSends },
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
    // An older version reads the list alone.
    if (this.status.kind === "ready" && !this.changes.empty)
      this.commit(this.status.state, "whole-list");
    this.disposed = true;
    this.liveDeadline?.cancel();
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
    for (const { drafts, live } of [
      ...this.knownChatSends,
      ...[...this.heldChatSends.values()].map(({ send }) => send),
    ]) {
      if (live) hexHashesIn(live.payload, hashes);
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
    // A memory-only send shares the preference write that took the draft.
    // Never retire that last recovery copy just because main is exiting.
    this.saveLiveBackup();
    const drafts = [...this.heldChatSends.values()].flatMap(({ send }) =>
      send.admission ? [] : send.drafts,
    );
    if (drafts.length > 0) await removeSubmitted(drafts);
  }

  async flushLandingRetirementsAtQuit(): Promise<void> {
    this.flushPendingRetirements();
    // A timer may already have removed the intent from the retry map.
    // The quit drain checks the window file itself for unsaved changes.
    while (this.stagedWrites.size > 0) await Promise.all(this.stagedWrites);
  }

  private async saveStagedLineage(
    draftId: string,
    staged: StagedLandingRetirement,
  ): Promise<void> {
    this.owedStagedLineage.set(draftId, staged);
    if (this.stagedLineageInFlight.has(draftId)) return;
    this.stagedLineageInFlight.add(draftId);
    const done = Promise.withResolvers<void>();
    this.stagedWrites.add(done.promise);
    let recorded = false;
    try {
      recorded = await staged.onCommitted();
    } catch {
      // An unproved lineage write stays owed.
    } finally {
      this.stagedLineageInFlight.delete(draftId);
      this.stagedWrites.delete(done.promise);
      done.resolve();
    }
    if (recorded && this.owedStagedLineage.get(draftId) === staged)
      this.owedStagedLineage.delete(draftId);
    else if (this.owedStagedLineage.has(draftId))
      this.scheduleRetirementRetry();
  }

  /** Write again every staged lineage still owed, under the current bindings. */
  retryStagedLineage(): void {
    for (const [draftId, staged] of this.owedStagedLineage) {
      if (staged.owesLineage()) void this.saveStagedLineage(draftId, staged);
      else this.owedStagedLineage.delete(draftId);
    }
  }

  /**
   * The drafts whose staged retirement `accountId`'s ledger committed and
   * whose lineage this process does not already owe.
   */
  committedStagedRetirements(accountId: string): readonly string[] {
    if (
      !this.retirementReady() ||
      !this.accountEvidenceReady() ||
      !this.isCurrentDraftAccount(accountId)
    )
      return [];
    const ids: string[] = [];
    for (const [draftId, entry] of this.readyState().retirements.entries) {
      if (
        entry.stagedScopeHash !== undefined &&
        entry.taken === undefined &&
        !this.pendingRetirements.has(draftId) &&
        !this.owedStagedLineage.has(draftId)
      )
        ids.push(draftId);
    }
    return ids;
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
    // The fanned-out view carries the custody change to the windows left.
    this.releaseComposerWriters((owner) => !live.has(owner));
    this.abandonChatTakes((owner) => !live.has(owner));
    for (const id of this.liveDocuments.keys())
      if (!live.has(id)) this.forgetDocument(id);
    this.prune();
  }

  documentEnded(windowId: string): void {
    this.acks.delete(windowId);
    this.takeAcks.delete(windowId);
    const ended = this.forgetDocument(windowId);
    const abandoned =
      this.abandonChatTakes((owner) => owner === windowId) || ended;
    this.releaseComposerWriters((owner) => owner === windowId);
    let released = false;
    for (const [actionId, owner] of this.preparingImageRetries) {
      if (owner !== windowId) continue;
      this.preparingImageRetries.delete(actionId);
      released = true;
    }
    if ((released && this.settleReturnedChatDrafts()) || abandoned) this.emit();
  }

  /**
   * The takes whose dispatching document is gone: nothing in that document
   * can settle them any more, so they are recovered like a take from an
   * earlier process, after the same grace for the host to answer the send.
   */
  private abandonChatTakes(ended: (owner: string) => boolean): boolean {
    const readyAt = Math.max(
      this.resumedRecoveryReadyAt,
      this.options.clock.now() + HELD_LANDING_SEND_DEADLINE_MS,
    );
    let abandoned = false;
    for (const [draftId, owner] of this.chatTakeOwners) {
      if (!ended(owner)) continue;
      this.chatTakeOwners.delete(draftId);
      this.abandonedChatTakes.set(draftId, readyAt);
      abandoned = true;
    }
    // A window still open recovers them from its idle snapshot: the custody
    // revision it watches moves with them.
    if (abandoned) this.displacedDraftRevision++;
    return abandoned;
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
      this.liveDocuments.clear();
      this.retryingLiveSends.clear();
      this.settleLandingRecoveryWrites();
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
        readonly accountId: string;
        readonly windowId: string;
        readonly draftId: string;
        readonly fingerprint: string;
      } | null,
    ) => boolean | null | "awaiting-renderer",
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
              accountId: send.accountId,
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
      if (saved === "awaiting-renderer") {
        retry ||= this.isCurrentDraftAccount(send.accountId);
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

  /** An accepted retirement can still commit by ID after a failed write. */
  hasPendingRetirement(draftId: string): boolean {
    return this.pendingRetirements.has(draftId);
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
    this.settleLandingRecoveryWrites();
    this.emit();
  }

  /** What every window hears about outstanding receipts. */
  view(): LandingSendsView | null {
    if (
      this.status.kind !== "ready" ||
      !(this.indexHeld
        ? this.options.ledger.unreadIndexAllowsSends?.() === true
        : this.accountEvidenceReady())
    )
      return this.hasInMemoryDeletes() ||
        this.chatSendsWithHeldChanges().some((row) => row.admission)
        ? this.viewOf(EMPTY_STATE)
        : null;
    return this.viewOf(this.status.state);
  }

  private releaseDraftSlot(
    request: Extract<LandingSendsRequest, { kind: "release-draft-slot" }>,
  ): LandingSendsAnswer {
    const address = requestDraftAddress(request.accountId, request.address);
    if (
      !address ||
      !this.isCurrentDraftAccount(request.accountId) ||
      this.isRetiredAccount(request.accountId) ||
      (request.expectedEditId &&
        !this.options.ledger.matchingComposerEdit?.(
          address,
          request.draftId,
          request.expectedEditId,
          request.expectedHostRevision,
        ))
    )
      return unchanged({ kind: "unavailable", reason: "draft slot changed" });
    this.options.ledger.releaseDraftSlot?.(
      address,
      request.draftId,
      request.clearRevision,
      request.expectedEditId !== undefined,
    );
    return unchanged({ kind: "chat-draft-send-settled" });
  }

  private releaseComposerWriters(ended: (windowId: string) => boolean): void {
    for (const [key, writer] of this.composerWriters)
      if (ended(writer.windowId)) this.composerWriters.delete(key);
  }

  // Only the RPC in flight has a writer. Typing in a window never
  // reserves the edit for it: another window can be the only one online.
  private claimComposerSave(
    request: Extract<LandingSendsRequest, { kind: "claim-composer-save" }>,
    windowId: string | null,
  ): "claimed" | "busy" | "stale" {
    const { accountId, draftId, editId, attempt } = request;
    const address = requestDraftAddress(accountId, request.address);
    if (!windowId || address?.kind !== "chat-composer") return "stale";
    if (request.release) {
      const owner = this.composerWriters.get(attempt);
      if (
        owner?.windowId === windowId &&
        owner.key === address.key &&
        owner.draftId === draftId
      ) {
        this.composerWriters.delete(attempt);
        if (
          request.acceptedRevision !== null &&
          this.isCurrentDraftAccount(accountId)
        )
          this.options.ledger.acceptComposerSave?.(
            address,
            draftId,
            owner.editId,
            owner.save,
            request.acceptedRevision,
          );
      }
      return "stale";
    }
    if (!this.isCurrentDraftAccount(accountId)) return "stale";
    const row = this.options.ledger.matchingComposerEdit?.(
      address,
      draftId,
      editId,
      undefined,
    );
    if (!row) return "stale";
    if (
      this.pendingSaves(address, draftId).some(
        (owner) => owner.editId === editId,
      )
    )
      return "busy";
    const { revision, hostId, cloud } = request;
    this.composerWriters.set(attempt, {
      key: address.key,
      draftId,
      editId,
      windowId,
      save: { revision, hostId, cloud, content: row.content },
      expiresAt: this.options.clock.now() + UNARY_RESPONSE_TIMEOUT_MS,
    });
    return "claimed";
  }

  private pendingSaves(address: DraftTakeAddress, draftId: string) {
    const now = this.options.clock.now();
    const pending = [];
    for (const [attempt, writer] of this.composerWriters) {
      if (writer.expiresAt <= now) this.composerWriters.delete(attempt);
      else if (writer.key === address.key && writer.draftId === draftId)
        pending.push(writer);
    }
    return pending;
  }

  // The writer may be a background window. Keep the next possible echo
  // with the edited row so it remains recognizable after a restart.
  private continuingSave(
    address: DraftTakeAddress | null,
    edit: AuthoredDraftEdit,
  ) {
    if (address?.kind !== "chat-composer" || !this.composerWriters.size) return;
    const row = parseMirroredDraftRow(edit.row);
    if (!row) return;
    const writer = this.pendingSaves(address, edit.draftId).findLast(
      ({ save }) =>
        save.revision === row.hostRevision &&
        save.cloud === (row.numberedBy === "cloud") &&
        (!row.ownerHostId || save.hostId === row.ownerHostId),
    );
    if (!writer) return;
    const { content } = writer.save;
    return {
      content,
      row: JSON.stringify({ ...row, desktopEditStart: content }),
    };
  }

  call(
    request: LandingSendsRequest,
    windowId: string | null,
    copies: LandingDraftCopies,
  ): LandingSendsAnswer {
    if (request.kind === "pending-composer-saves") {
      const address = requestDraftAddress(request.accountId, request.address);
      if (
        address?.kind !== "chat-composer" ||
        !this.isCurrentDraftAccount(request.accountId)
      )
        return unchanged({
          kind: "unavailable",
          reason: "draft owner changed",
        });
      const saves = this.pendingSaves(address, request.draftId).map(
        (writer) => writer.save,
      );
      const row =
        this.options.ledger.composerSlotRow?.(address, request.draftId) ?? null;
      return unchanged({ kind: "pending-composer-saves", saves, row });
    }
    if (request.kind === "claim-composer-save")
      return unchanged({
        kind: "composer-save",
        result: this.claimComposerSave(request, windowId),
      });
    if (request.kind === "author-draft") {
      const { edit, accountId } = request;
      const address = requestDraftAddress(accountId, edit.address);
      const saving = this.continuingSave(address, edit);
      const normalizedEdit =
        address === null
          ? null
          : { ...edit, address, row: saving?.row ?? edit.row };
      const authored =
        normalizedEdit === null ||
        this.hasLiveReceipt(
          editReceipt(
            normalizedEdit.address,
            authoredDraftEditId(normalizedEdit),
          ),
        ) ||
        !this.isCurrentDraftAccount(accountId) ||
        this.isRetiredAccount(accountId) ||
        (this.retiredState(normalizedEdit.draftId) !== "retired" &&
          !this.canUseComposerDraft(normalizedEdit.draftId))
          ? null
          : this.options.ledger.admitDraftAuthorEdit?.(normalizedEdit);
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
            : {
                kind: "draft-authored",
                draftId: authored.draftId,
                joined: authored.joined,
                ...(saving && { saving: saving.content }),
              },
        changed,
        delivered: null,
      };
    }
    if (request.kind === "restore-draft") return this.restoreDraft(request);
    if (request.kind === "acknowledge-draft-restore")
      return this.acknowledgeDraftRestore(request.claim);
    if (request.kind === "read-chat-draft-return")
      return this.readChatDraftReturn(request);
    if (request.kind === "release-draft-slot")
      return this.releaseDraftSlot(request);
    if (request.kind === "observe-taken-draft")
      return this.observeTakenDraft(request);
    if (request.kind === "ack" && request.takenDraftIds !== undefined)
      return this.acknowledgeDeliveries(windowId, request);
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
    if (request.kind === "retirement-view") {
      // List can recover a held ledger. Take the retirement snapshot after
      // that read so both halves of the startup reply describe the same turn.
      const list = this.call({ kind: "list" }, windowId, copies).response;
      return unchanged({
        kind: "retirement-view",
        snapshot: this.retirementView,
        deliveries: list.kind === "listed" ? list.view : null,
      });
    }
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
    if (request.kind === "check-drafts")
      return unchanged({
        kind: "drafts-checked",
        allowedIds: request.draftIds.filter(
          (id) =>
            this.retiredState(id) === "live" &&
            !this.supersededDraftIds.has(id),
        ),
      });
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
    if (request.kind === "read-live-chat-sends")
      return this.readLiveChatSends(request.scope);
    if (request.kind === "claim-chat-send")
      return this.claimChatSend(request, windowId);
    if (request.kind === "track-chat-draft-send")
      return this.trackChatDraftSend(request.send, windowId);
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
      return this.retireDraft(request, windowId, copies);
    if (
      (this.indexHeld || !this.accountEvidenceReady()) &&
      !this.canUseFreshIndexSend(request)
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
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
    }
  }

  // A renderer can disappear after restore-draft, before it confirms the take.
  // Retire the source with the receipt or leave both untouched on refusal.
  private retireEditedTake(
    state: LandingSendsState,
    claim: ChatDraftRestoreClaim | undefined,
  ): LandingSendsState | null {
    if (
      claim?.kind !== "refused-send" ||
      !claim.id.startsWith(UNSENT_EDIT_PREFIX)
    )
      return state;
    const messageId = claim.id.slice(UNSENT_EDIT_PREFIX.length);
    const live = this.chatSendsWithHeldChanges().find(
      (send) =>
        send.admission &&
        send.messageId === messageId &&
        sameChatDraftScope(send, claim),
    );
    if (live?.admission) {
      if (
        claim.liveVersion !== live.admission.version ||
        !this.liveAccount(claim.accountId)
      )
        return null;
      return this.consumeLiveSend(state, live);
    }
    if (
      claim.liveVersion !== undefined ||
      this.hasLiveReceipt(messageReceipt({ ...claim, messageId }))
    )
      return null;
    const receipts = new Map<string, TakenDraftReceipt>();
    let revision = Math.max(
      state.deliveryRevision,
      this.inMemoryDeliveryRevision,
    );
    // A failed tracking write still owns the draft. Its later replay skips
    // takes retired by this same receipt, even after the renderer exits.
    for (const send of this.chatSendsWithHeldChanges()) {
      if (
        send.queueEdit ||
        send.messageId !== messageId ||
        !sameChatDraftScope(send, claim)
      )
        continue;
      for (const { take, draftId, target } of send.drafts) {
        if (
          !take ||
          state.retirements.entries.has(draftId) ||
          receipts.has(draftId)
        )
          continue;
        if (
          take.kept !== null &&
          this.options.ledger.keptChatDraftIsSafe?.(
            stampedDraftTake(send.accountId, take),
          ) === false
        )
          return null;
        receipts.set(
          draftId,
          takenDraftReceipt(draftId, target, 0, ++revision),
        );
      }
    }
    return receipts.size === 0
      ? state
      : withTakenDraftReceipts(state, receipts, revision);
  }

  /**
   * A prompt put back into a draft slot from outside its editor: admitted by
   * the ledger only over the slot the restore observed. A claimed restore is
   * saved here, row and claim together, before the slot is installed or the
   * window is answered, so neither a lost preference write nor a second
   * window can lose it or restore it twice.
   */
  private restoreDraft(
    request: Extract<LandingSendsRequest, { kind: "restore-draft" }>,
  ): LandingSendsAnswer {
    const { accountId, expected, claim } = request;
    const refused = unchanged({
      kind: "unavailable",
      reason: "draft restore refused",
    });
    const address = requestDraftAddress(accountId, request.edit.address);
    if (address === null) return refused;
    const edit = { ...request.edit, address };
    if (
      !this.isCurrentDraftAccount(accountId) ||
      this.isRetiredAccount(accountId) ||
      (claim !== undefined && claim.accountId !== accountId) ||
      (this.retiredState(edit.draftId) !== "retired" &&
        !this.canUseComposerDraft(edit.draftId))
    )
      return refused;
    if (claim !== undefined && !this.retirementReady()) return refused;
    const state = this.readyState();
    const saved =
      claim === undefined
        ? undefined
        : state.restoreReceipts.find((receipt) =>
            sameChatDraftRestoreClaim(receipt.claim, claim),
          );
    if (saved !== undefined)
      return unchanged({
        kind: "draft-restore-claimed",
        acknowledged: saved.acknowledged,
      });
    const prepared = this.options.ledger.prepareDraftRestore?.(edit, expected);
    if (prepared == null) return refused;
    if (prepared.kind === "conflict")
      return unchanged({
        kind: "draft-restore-conflict",
        draftId: prepared.draftId,
        editId: prepared.editId,
        row: prepared.row,
      });
    const next = this.retireEditedTake(state, claim);
    if (next === null) return refused;
    const { slot } = prepared;
    const editId = authoredDraftEditId(edit);
    const clearGeneration = this.options.ledger.clearFence()?.generation;
    if (
      claim !== undefined &&
      (slot.row === null ||
        clearGeneration === undefined ||
        !this.commit(
          {
            ...next,
            restoreReceipts: boundRestoreReceipts([
              ...state.restoreReceipts,
              {
                claim,
                address: edit.address,
                draftId: slot.draftId,
                editId,
                row: slot.row,
                clearGeneration,
                acknowledged: claim.kind === "setup-interruption",
              },
            ]),
          },
          "restore-draft",
        ))
    )
      return refused;
    if (claim?.liveVersion !== undefined && next !== state) {
      this.heldChatSends.delete(
        messageReceipt({
          ...claim,
          messageId: claim.id.slice(UNSENT_EDIT_PREFIX.length),
        }),
      );
      this.saveLiveBackup();
      this.emit();
    }
    this.options.ledger.installDraftRestore?.(edit, slot);
    this.admittedComposerIds.add(slot.draftId);
    if (next !== state) this.scheduleRetirementRetry();
    return unchanged({
      kind: "draft-restored",
      draftId: slot.draftId,
      editId,
    });
  }

  /** What a claimed restore owed is settled: nothing more is owed. */
  private acknowledgeDraftRestore(
    claim: ChatDraftRestoreClaim,
  ): LandingSendsAnswer {
    if (!this.retirementReady())
      return unchanged({
        kind: "unavailable",
        reason: "draft restores are not ready",
      });
    const state = this.readyState();
    const restoreReceipts = state.restoreReceipts.map((receipt) =>
      sameChatDraftRestoreClaim(receipt.claim, claim) && !receipt.acknowledged
        ? { ...receipt, acknowledged: true }
        : receipt,
    );
    if (
      restoreReceipts.some(
        (receipt, index) => receipt !== state.restoreReceipts[index],
      ) &&
      !this.commit({ ...state, restoreReceipts }, "restore-draft")
    )
      return unchanged({
        kind: "unavailable",
        reason: "draft restore acknowledgement not saved",
      });
    return unchanged({ kind: "chat-draft-send-settled" });
  }

  /**
   * Puts back each saved restore whose row a lost preference write left out,
   * and forgets acknowledged ones the preference file already holds or a
   * later write replaced. Restores of one row are saved in order, each merged
   * over the one before, so only the latest is put back, over nothing or over
   * an earlier one of them; every claim stays saved. A row whose latest
   * restore is put back keeps all its receipts until a later start finds that
   * restore in the preference file: the put-back is queued there, and the
   * earlier ones name what it may be put back over again if it does not land.
   * A retired account's restores are kept as they are and not put back while
   * it is retired in this run.
   */
  private reinstallSavedRestores(): void {
    const state = this.readyState();
    const { ledger } = this.options;
    if (state.restoreReceipts.length === 0) return;
    const cutoff = ledger.clearFence()?.cutoff ?? 0;
    const live = state.restoreReceipts.filter(
      (receipt) => receipt.clearGeneration >= cutoff,
    );
    const byRow = new Map<string, RestoreReceipt[]>();
    for (const rawReceipt of live) {
      const receipt = stampedRestoreReceipt(rawReceipt);
      if (this.isRetiredAccount(receipt.claim.accountId)) {
        // The receipt still identifies the owner of a pre-update draft even
        // while sign-out prevents replay of the receipt's saved content.
        ledger.sealRetiredDraftSlot?.(receipt.address, receipt.draftId);
        continue;
      }
      const row = restoreReceiptRow(receipt);
      byRow.set(row, [...(byRow.get(row) ?? []), receipt]);
    }
    const unsaved = new Set<string>();
    for (const [row, saved] of byRow) {
      const latest = saved[saved.length - 1];
      const earlier = new Set(saved.slice(0, -1).map(({ editId }) => editId));
      if (
        latest !== undefined &&
        ledger.reinstallDraftRestore?.(latest, earlier, (draftId) =>
          byRow.has(restoreReceiptRow({ ...latest, draftId })),
        ) === "reinstalled"
      )
        unsaved.add(row);
    }
    const kept = live.filter(
      (receipt) =>
        this.isRetiredAccount(receipt.claim.accountId) ||
        unsaved.has(restoreReceiptRow(stampedRestoreReceipt(receipt))) ||
        !receipt.acknowledged,
    );
    if (kept.length !== state.restoreReceipts.length && this.retirementReady())
      this.commit({ ...state, restoreReceipts: kept }, "prune");
  }

  /**
   * A refused send's draft as main holds it now. Read by the window that was
   * told `held`, which has no other way to learn that a retry or the
   * account's return settled it since.
   */
  private readChatDraftReturn(
    request: Extract<LandingSendsRequest, { kind: "read-chat-draft-return" }>,
  ): LandingSendsAnswer {
    const send = {
      ...request.scope,
      messageId: request.messageId,
      queueEdit: request.queueEdit,
    };
    const matches = (row: TrackedChatSend): boolean =>
      sameChatSendAction(row, send) &&
      (request.clientActionId === undefined ||
        (row.clientActionId ?? row.messageId) === request.clientActionId);
    const held = [...this.heldChatSends.values()].find(
      ({ send: row, outcome }) => outcome !== "refused" && matches(row),
    );
    const tracked = held?.send ?? this.knownChatSends.find(matches);
    const take = tracked?.drafts.find(
      (draft) => draft.take !== undefined,
    )?.take;
    if (tracked === undefined || take === undefined) {
      const knownAddress =
        request.returnedTo === undefined
          ? null
          : requestDraftAddress(
              request.scope.accountId,
              request.returnedTo.address,
            );
      const known =
        request.returnedTo === undefined || knownAddress === null
          ? undefined
          : { ...request.returnedTo, address: knownAddress };
      return unchanged({
        kind: "chat-draft-return",
        returned: "gone",
        returnedTo: known ?? null,
        holdsReturn:
          known !== undefined &&
          this.options.ledger.currentDraftSlotId?.(known.address) ===
            known.draftId,
      });
    }
    const normalizedTake = stampedDraftTake(tracked.accountId, take);
    const returned = tracked.returned;
    const returnedTo =
      returned === undefined
        ? null
        : this.chatDraftReturnedTo(tracked, normalizedTake, returned);
    const settled =
      held === undefined && this.isCurrentDraftAccount(tracked.accountId);
    return unchanged({
      kind: "chat-draft-return",
      returned: this.chatDraftTakeWasCleared(take)
        ? "cleared"
        : settledChatDraftReturn(settled ? returned : undefined),
      returnedTo,
      holdsReturn:
        returnedTo !== null &&
        this.options.ledger.currentDraftSlotId?.(returnedTo.address) ===
          returnedTo.draftId,
    });
  }

  private hasLiveReceipt(key: string): boolean {
    if (this.knownLiveReceipts.has(key)) return true;
    // Until settlement the record itself fences the press. Copying the
    // historical set belongs off the synchronous Enter path.
    for (const send of this.knownChatSends) {
      if (send.admission?.keys.includes(key)) return true;
    }
    for (const { send } of this.heldChatSends.values()) {
      if (send.admission?.keys.includes(key)) return true;
    }
    return false;
  }

  /** The disposition, host deletes and the release of ordering are one write,
   * including when no mirrored draft was involved. */
  private consumeLiveSend(
    state: LandingSendsState,
    send: TrackedChatSend,
  ): LandingSendsState | null {
    const receipts = new Map<string, TakenDraftReceipt>();
    let revision = Math.max(
      state.deliveryRevision,
      this.inMemoryDeliveryRevision,
    );
    for (const { draftId, take, target } of send.drafts) {
      if (state.retirements.entries.has(draftId) || receipts.has(draftId))
        continue;
      if (
        take &&
        take.kept !== null &&
        this.options.ledger.keptChatDraftIsSafe?.(take) === false
      )
        return null;
      receipts.set(draftId, takenDraftReceipt(draftId, target, 0, ++revision));
    }
    const next =
      receipts.size === 0
        ? state
        : withTakenDraftReceipts(state, receipts, revision);
    return {
      ...next,
      chatSends: next.chatSends.filter((row) => !sameChatSendAction(row, send)),
      liveReceipts: next.liveReceipts.has(messageReceipt(send))
        ? next.liveReceipts
        : new Set([...next.liveReceipts, ...(send.admission?.keys ?? [])]),
    };
  }

  private saveLiveBackup(): void {
    const rows = [...this.heldChatSends.values()].filter(
      (row) => row.send.admission,
    );
    this.options.ledger.saveHeldLiveSends?.(
      rows.length ? JSON.stringify(rows) : null,
    );
  }

  private restoreLiveBackup(): void {
    if (this.loadedLiveBackup) return;
    this.loadedLiveBackup = true;
    const raw = this.options.ledger.readHeldLiveSends?.();
    if (!raw) return;
    let entries: unknown;
    try {
      entries = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      const parsed = trackedChatSendSchema.safeParse(entry.send);
      if (!parsed.success) continue;
      const send = parsed.data;
      if (
        !send.admission ||
        !send.live ||
        this.isRetiredAccount(send.accountId) ||
        send.admission.clearGeneration <
          (this.options.ledger.clearFence()?.cutoff ?? 0)
      )
        continue;
      const outcome = entry.outcome === "confirmed" ? "confirmed" : "pending";
      const saved = this.knownChatSends.find((row) =>
        sameChatSendAction(row, send),
      );
      if (!saved && this.knownLiveReceipts.has(messageReceipt(send))) continue;
      if (
        saved?.admission &&
        outcome === "pending" &&
        saved.admission.version >= send.admission.version
      )
        continue;
      send.admission.memoryHeld = true;
      this.heldChatSends.set(messageReceipt(send), { send, outcome });
      for (const draft of send.drafts)
        if (draft.take) this.options.ledger.applyChatDraftTake?.(draft.take);
    }
    this.saveLiveBackup();
    if (this.heldChatSends.size) this.scheduleRetirementRetry();
  }

  private promoteLiveSends(): boolean {
    let next = this.readyState();
    const promoted: string[] = [];
    for (const [id, { send, outcome }] of this.heldChatSends) {
      if (!send.admission || this.isRetiredAccount(send.accountId)) continue;
      const current = next.chatSends.find((row) =>
        sameChatSendAction(send, row),
      );
      if (
        send.admission.clearGeneration <
          (this.options.ledger.clearFence()?.cutoff ?? 0) ||
        (current?.admission &&
          current.admission.version > send.admission.version)
      ) {
        promoted.push(id);
        continue;
      }
      if (outcome === "confirmed") {
        const consumed = this.consumeLiveSend(next, send);
        if (!consumed) continue;
        next = consumed;
      } else if (current || !next.liveReceipts.has(messageReceipt(send))) {
        next = {
          ...next,
          chatSends: current
            ? next.chatSends.map((row) => (row === current ? send : row))
            : [...next.chatSends, send],
        };
      }
      promoted.push(id);
    }
    if (!promoted.length || !this.commit(next, "track-chat-send")) return false;
    for (const id of promoted) this.heldChatSends.delete(id);
    this.saveLiveBackup();
    return true;
  }

  private documentOwner(windowId: string): string {
    let owner = this.liveDocuments.get(windowId);
    if (!owner) {
      owner = randomUUID();
      this.liveDocuments.set(windowId, owner);
    }
    return owner;
  }

  private forgetDocument(windowId: string): boolean {
    const owner = this.liveDocuments.get(windowId);
    if (!owner) return false;
    this.liveDocuments.delete(windowId);
    // Keep precommit reservations through their original deadline. Even
    // the same window id now belongs to a different document.
    const abandoned = this.chatSendsWithHeldChanges().some(
      (row) => row.admission?.owner === owner,
    );
    if (abandoned) this.displacedDraftRevision++;
    return abandoned;
  }

  private liveAccount(accountId: string): boolean {
    return (
      this.options.ledger.clearAwaitingProof?.() !== true &&
      this.isCurrentDraftAccount(accountId) &&
      !this.isRetiredAccount(accountId) &&
      this.accountEvidenceReady()
    );
  }

  private requiresRecovery(send: TrackedChatSend): boolean {
    const { admission, live } = send;
    return (
      !!live &&
      !!admission &&
      (admission.failed ||
        this.options.clock.now() >= live.deadlineAt ||
        ![...this.liveDocuments.values()].includes(admission.owner))
    );
  }

  private scheduleLiveDeadline(): void {
    this.liveDeadline?.cancel();
    this.liveDeadline = null;
    const now = this.options.clock.now();
    let deadline = Infinity;
    for (const [id, press] of this.retryingLiveSends) {
      if (press.deadlineAt <= now) this.retryingLiveSends.delete(id);
      else deadline = Math.min(deadline, press.deadlineAt);
    }
    for (const send of this.chatSendsWithHeldChanges()) {
      if (send.live && !send.admission?.failed && send.live.deadlineAt > now)
        deadline = Math.min(deadline, send.live.deadlineAt);
    }
    if (deadline === Infinity || this.disposed) return;
    this.liveDeadline = this.options.clock.schedule(
      Math.min(deadline - now, 2_147_483_647),
      () => {
        this.displacedDraftRevision++;
        this.emit();
        this.scheduleLiveDeadline();
      },
    );
  }

  private readLiveChatSends(scope: ChatDraftSendScope): LandingSendsAnswer {
    if (!this.liveAccount(scope.accountId))
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    const sends: LiveChatSend[] = [];
    for (const row of this.chatSendsWithHeldChanges()) {
      const {
        admission,
        live,
        messageId,
        clientActionId,
        submissionFingerprint,
      } = row;
      if (
        !admission ||
        !live ||
        !clientActionId ||
        !submissionFingerprint ||
        !sameChatDraftScope(scope, row) ||
        !this.requiresRecovery(row)
      )
        continue;
      sends.push({
        messageId,
        clientActionId,
        submissionFingerprint,
        payload: live.payload,
        journal: live.journal,
        deadlineAt: live.deadlineAt,
        version: admission.version,
        retryConsumed: admission.retryConsumed,
        memoryHeld: admission.memoryHeld,
      });
    }
    return unchanged({ kind: "live-chat-sends", sends });
  }

  private claimChatSend(
    request: Extract<LandingSendsRequest, { kind: "claim-chat-send" }>,
    windowId: string | null,
  ): LandingSendsAnswer {
    const denied = unchanged({
      kind: "unavailable",
      reason: "send claim expired",
    });
    const { scope, messageId, action, version } = request;
    if (!windowId || !this.liveAccount(scope.accountId)) return denied;
    const sends = this.chatSendsWithHeldChanges();
    const current = sends.find(
      (row) =>
        !row.queueEdit &&
        row.messageId === messageId &&
        sameChatDraftScope(row, scope),
    );
    if (
      !current?.admission ||
      !current.live ||
      current.clientActionId !== request.clientActionId ||
      current.admission.version !== version ||
      current.submissionFingerprint !== request.submissionFingerprint ||
      !sameJournal(current.live.journal, request.journal)
    )
      return denied;
    const { admission } = current;
    const automatic = action === "automatic";
    const write = automatic || action === "manual";
    const owner = this.documentOwner(windowId);
    if (
      automatic &&
      (!request.journal ||
        request.payload !== current.live.payload ||
        admission.retryConsumed ||
        admission.memoryHeld)
    )
      return denied;
    if (
      write &&
      ((current.returned === "retry-preparing" &&
        this.preparingImageRetries.has(request.clientActionId)) ||
        sends.find((row) => row.admission && sameChatDraftScope(row, scope)) !==
          current)
    )
      return denied;
    if (action === "failed" && (admission.owner !== owner || admission.failed))
      return denied;
    const state = this.readyState();
    const updated = {
      ...current,
      returned: undefined,
      admission: {
        ...admission,
        owner,
        version: version + 1,
        failed: action === "failed",
        retryConsumed: write || admission.retryConsumed,
      },
    };
    const held = [...this.heldChatSends].find(
      ([, row]) => row.send === current,
    );
    const next =
      action === "remove"
        ? this.consumeLiveSend(state, current)
        : {
            ...state,
            chatSends: state.chatSends.map((row) =>
              row === current ? updated : row,
            ),
          };
    if (!next) return denied;
    if (
      held ||
      !this.retirementReady() ||
      !this.commit(next, "track-chat-send")
    ) {
      if (automatic || (action !== "failed" && !admission.memoryHeld))
        return denied;
      updated.admission.memoryHeld = true;
      this.holdChatSend(
        held?.[0],
        updated,
        action === "remove" ? "confirmed" : "pending",
      );
    }
    this.preparingImageRetries.delete(request.clientActionId);
    return {
      response: { kind: "chat-send-claimed", version: version + 1 },
      changed: true,
      delivered: null,
    };
  }

  private trackChatDraftSend(
    send: ChatDraftSend,
    windowId: string | null,
  ): LandingSendsAnswer {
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
    const { live, waitingRelease } = send;
    if (
      (live || waitingRelease
        ? !this.liveAccount(send.accountId)
        : !this.isCurrentDraftAccount(send.accountId) ||
          this.isRetiredAccount(send.accountId)) ||
      send.drafts.some(({ target }) => target.accountId !== send.accountId)
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    // Keep an older memory-held A before B when the disk starts accepting
    // writes again between retries.
    const heldPredecessor = () =>
      [...this.heldChatSends.values()].some(
        (row) =>
          row.send.admission &&
          row.outcome === "pending" &&
          sameChatDraftScope(row.send, send),
      );
    if (
      live &&
      this.heldChatSends.size &&
      this.retirementReady() &&
      heldPredecessor()
    )
      this.promoteLiveSends();
    const state = this.readyState();
    const unavailable = unchanged({
      kind: "unavailable",
      reason: "live send not admitted",
    });
    const taken = unchanged({ kind: "chat-send-taken" });
    const blocked = unchanged({ kind: "chat-send-blocked" });
    const now = this.options.clock.now();
    const owner = windowId === null ? null : this.documentOwner(windowId);
    const key = messageReceipt(send);
    const currentLive = this.chatSendsWithHeldChanges().filter(
      (row) => row.admission && sameChatDraftScope(row, send),
    );
    const prior = currentLive.find((row) => row.messageId === send.messageId);
    if (prior) {
      if (!live || !owner || prior.admission?.owner !== owner) return taken;
      if (prior.clientActionId === send.clientActionId) return taken;
      return this.retryChatDraftSend(
        state,
        prior,
        send,
        [...this.heldChatSends].find(([, row]) => row.send === prior),
      );
    }
    if (this.hasLiveReceipt(key)) return taken;
    if (live || waitingRelease) {
      if (
        !owner ||
        !send.clientActionId ||
        !send.submissionFingerprint ||
        send.queueEdit ||
        send.sandboxReservation ||
        send.retriesActionId ||
        send.drafts.some((d) => d.sandboxSendId)
      )
        return unavailable;
      for (const [id, other] of this.retryingLiveSends) {
        if (now >= other.deadlineAt) {
          this.retryingLiveSends.delete(id);
          continue;
        }
        if (
          other.send.accountId !== send.accountId ||
          other.send.epicId !== send.epicId ||
          other.send.chatId !== send.chatId
        )
          continue;
        if (id !== key) return blocked;
        // This comparison is confined to a failed disk retry. Even the
        // authored revision and the original deadline must stay frozen.
        if (
          other.owner !== owner ||
          JSON.stringify(other.send) !== JSON.stringify(send)
        )
          return unavailable;
      }
      if (waitingRelease && currentLive.length > 0) return blocked;
      if (waitingRelease)
        return !live && !send.drafts.length
          ? unchanged({ kind: "chat-draft-send-tracked" })
          : unavailable;
    }
    const keys = [key];
    let deliveries = send.drafts;
    if (live) {
      if (send.clientActionId)
        keys.push(actionReceipt(send, send.clientActionId));
      if (live.source) {
        const source = live.source;
        const draft = deliveries.find((d) => d.draftId === source.draftId);
        const existing =
          draft?.source ?? deliveries.find((d) => d.source)?.source;
        if (existing) {
          const revision = sourceEditId(source);
          if (
            revision !== sourceEditId(existing) ||
            (revision === null && existing.draftId !== source.draftId) ||
            source.clearRevision !== existing.clearRevision ||
            source.address.kind !== existing.address.kind ||
            (source.address.key !== existing.address.key &&
              requestDraftAddress(send.accountId, source.address)?.key !==
                requestDraftAddress(send.accountId, existing.address)?.key)
          )
            return unavailable;
        }
        if (draft && !draft.source)
          deliveries = deliveries.map((d) =>
            d === draft ? { ...draft, source } : d,
          );
        else if (!draft && !deliveries.some((d) => d.source))
          deliveries = [
            ...deliveries,
            {
              draftId: source.draftId,
              target: { accountId: send.accountId, hostId: send.hostId },
              source,
            },
          ];
      }
      if (deliveries.length && !deliveries.some((d) => d.source))
        return unavailable;
      for (const { source } of deliveries) {
        if (!source) continue;
        const address = requestDraftAddress(send.accountId, source.address);
        if (
          !address ||
          address.kind !== "chat-composer" ||
          address.key !== stampDraftKey(send.accountId, chatDraftKey(send))
        )
          return unavailable;
        const editId = sourceEditId(source);
        if (editId !== null) keys.push(editReceipt(address, editId));
        if (!source.pendingEdit)
          keys.push(draftReceipt(address, source.draftId));
      }
      if (keys.some((id) => this.hasLiveReceipt(id))) return taken;
      if (currentLive.some((row) => this.requiresRecovery(row))) return blocked;
      if (now >= live.deadlineAt) return unavailable;
    }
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
    if (!live && current === undefined && !send.drafts.length)
      return send.queueEdit
        ? unchanged({ kind: "chat-draft-send-tracked" })
        : unavailable;
    if (live && current) return taken;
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
    for (const draft of deliveries) {
      const { source, ...delivery } = draft;
      if (source !== undefined) {
        // Legacy preparation can install an edit. Live preparation is pure,
        // so only a remap needs a second scan of the mirrored drafts.
        const preTakeOwner = live
          ? null
          : this.knownDraftOwner(delivery.draftId, send.accountId);
        const normalizedSource = requestDraftSource(send.accountId, source);
        const take =
          normalizedSource === null
            ? null
            : live
              ? this.options.ledger.prepareLiveDraftTake?.(normalizedSource)
              : this.options.ledger.prepareChatDraftTake?.(normalizedSource);
        if (take == null || !this.canUseComposerDraft(take.draftId))
          return unchanged({
            kind: "unavailable",
            reason: "draft take refused",
          });
        if (live && (source.pendingEdit || source.draftId !== take.draftId)) {
          const canonical = draftReceipt(take.address, take.draftId);
          if (this.hasLiveReceipt(canonical)) return taken;
          keys.push(canonical);
        }
        if (delivery.draftId !== take.draftId) {
          if (live) keys.push(draftReceipt(take.address, delivery.draftId));
          const previousOwner = live
            ? this.knownDraftOwner(delivery.draftId, send.accountId)
            : preTakeOwner;
          pendingSuperseded.push({
            supersededId: delivery.draftId,
            replacementId: take.draftId,
            knownOwner: previousOwner ?? this.draftRowOwner(source.row),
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
        const owner = this.knownDraftOwner(take.draftId, send.accountId);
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
    const admission =
      live && owner && send.clientActionId
        ? {
            owner,
            originalActionId: send.clientActionId,
            version: 0,
            retryConsumed: false,
            failed: false,
            memoryHeld: false,
            keys: [...new Set(keys)],
            clearGeneration:
              this.options.ledger.clearFence()?.generation ??
              this.fileGeneration,
          }
        : undefined;
    const captured: TrackedChatSend = {
      ...send,
      drafts,
      ...(live && {
        live: {
          payload: live.payload,
          deadlineAt: live.deadlineAt,
          journal: live.journal,
        },
        admission,
      }),
    };
    const canCommit =
      this.retirementReady() &&
      this.accountEvidenceReady() &&
      held === undefined &&
      (!live || !this.heldChatSends.size || !heldPredecessor());
    const saved =
      canCommit &&
      this.commit(
        {
          ...state,
          chatSends: [...state.chatSends, captured],
        },
        "track-chat-send",
      );
    // A failed force after rename or a line we couldn't truncate can
    // already own the draft. Keep it recoverable without a dispatch grant.
    const ambiguous = canCommit && !saved && this.status.kind === "held";
    if (admission && live) {
      if (!saved) {
        admission.failed = ambiguous;
        const first = this.retryingLiveSends.get(key);
        const until = first?.until ?? now + RETRY_BASE_MS;
        if (!ambiguous && live.source && now < until) {
          this.retryingLiveSends.set(key, {
            owner: admission.owner,
            send,
            until,
            deadlineAt: live.deadlineAt,
          });
          if (!first) this.scheduleLiveDeadline();
          return unchanged({
            kind: "chat-send-retrying",
            retryAfterMs: Math.min(250, until - now),
          });
        }
        admission.memoryHeld = true;
        this.holdChatSend(undefined, captured, "pending");
      }
      this.retryingLiveSends.delete(key);
    } else if (!saved) {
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
      this.options.ledger.applyChatDraftTake?.(
        stampedDraftTake(send.accountId, take),
      );
      if (windowId === null) this.chatTakeOwners.delete(take.draftId);
      else this.chatTakeOwners.set(take.draftId, windowId);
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
      response:
        admission && ambiguous
          ? { kind: "chat-send-taken" }
          : {
              kind: "chat-draft-send-tracked",
              ...(admission && {
                version: admission.version,
                memoryHeld: admission.memoryHeld,
              }),
            },
      // A healthy live send has no recovery row to read yet. Draft
      // retirement was published above. Wake recovery readers on a lost
      // document, failure, deadline or disposition.
      changed:
        retiredRemapped ||
        (admission ? !saved || this.requiresRecovery(captured) : saved),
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
        !current.admission && current.returned === undefined
          ? { kind: "chat-draft-send-tracked" }
          : refused,
      );
    if (
      current.returned !== "retry-preparing" ||
      current.queueEdit === true ||
      current.submissionFingerprint === undefined ||
      current.retriesActionId !== undefined ||
      (!current.admission &&
        current.drafts.length !== requested.drafts.length) ||
      requested.clientActionId === undefined ||
      requested.retriesActionId === undefined ||
      requested.retriesActionId !== current.clientActionId ||
      held?.[1].outcome === "confirmed"
    )
      return unchanged(refused);
    if (
      current.admission &&
      (!current.live ||
        !requested.live ||
        requested.submissionFingerprint !== current.submissionFingerprint ||
        !sameJournal(current.live.journal, requested.live.journal) ||
        this.hasLiveReceipt(
          actionReceipt(requested, requested.clientActionId),
        ) ||
        !this.preparingImageRetries.has(requested.retriesActionId))
    )
      return unchanged(refused);
    const retried = {
      ...current,
      ...(current.admission && {
        admission: {
          ...current.admission,
          keys: [
            ...current.admission.keys,
            actionReceipt(requested, requested.clientActionId),
          ],
          version: current.admission.version + 1,
        },
      }),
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
    ) {
      if (!retried.admission || this.pendingDirectorySync)
        return unchanged(refused);
      retried.admission.memoryHeld = true;
      this.holdChatSend(held?.[0], retried, "pending");
    }
    this.preparingImageRetries.delete(requested.retriesActionId);
    return retried.admission
      ? {
          response: {
            kind: "chat-draft-send-tracked",
            version: retried.admission.version,
            memoryHeld: retried.admission.memoryHeld,
          },
          changed: true,
          delivered: null,
        }
      : unchanged({ kind: "chat-draft-send-tracked" });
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
      return this.hasLiveReceipt(
        messageReceipt({ ...request.scope, messageId: request.messageId }),
      )
        ? unchanged({ kind: "chat-send-taken" })
        : unchanged({ kind: "chat-draft-send-tracked" });
    if (
      windowId === null ||
      (send.admission &&
        this.documentOwner(windowId) !== send.admission.owner) ||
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
    if (this.liveWindows !== null) {
      const live = new Set(this.liveWindows());
      if (this.abandonChatTakes((owner) => !live.has(owner))) this.emit();
    }
    const state = this.readyState();
    const takes = state.chatSends.flatMap((send): ChatDraftTakeProjection[] => {
      if (
        send.accountId !== accountId ||
        send.admission !== undefined ||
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
                resumed:
                  !this.originatedChatTakes.has(take.draftId) ||
                  this.abandonedChatTakes.has(take.draftId),
                initialCreate:
                  send.sandboxReservation === undefined &&
                  (take.address.kind === "new-chat" ||
                    (sourceChatId !== undefined &&
                      sourceChatId !== send.chatId)),
                queueEdit: send.queueEdit === true,
                queueEditProof: send.queueEditProof,
                resumedRecoveryReadyAt:
                  this.abandonedChatTakes.get(take.draftId) ??
                  this.resumedRecoveryReadyAt,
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
    const normalizedTake = stampedDraftTake(send.accountId, take);
    const normalizedAddress =
      request.address === null
        ? null
        : stampedDraftAddress(send.accountId, request.address);
    const canUseSlot =
      normalizedAddress !== null &&
      sameDraftTakeAddress(normalizedTake.address, normalizedAddress) &&
      this.options.ledger.canRestoreChatDraftTake?.(normalizedTake, false) ===
        true;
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
    if (draftSend?.admission)
      return unchanged({
        kind: "unavailable",
        reason: "live send requires its version",
      });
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
      const normalizedTake = stampedDraftTake(draftSend.accountId, take);
      const returned =
        request.savedHandBack && draftSend.returned !== "slot"
          ? "saved"
          : draftSend.returned === undefined ||
              draftSend.returned === "retry-preparing"
            ? (sandboxReturn ??
              (boundChat && !cleared
                ? this.boundChatReturnDestination(draftSend, normalizedTake)
                : this.chatDraftReturnDestination(
                    normalizedTake,
                    cleared,
                    canRestore,
                    request.clientActionId !== undefined &&
                      request.fromChat !== true,
                  )))
            : draftSend.returned;
      const saved = this.recordChatDraftReturn(draftSend, returned);
      this.settleReturnedChatDrafts();
      this.scheduleRetirementRetry();
      const outcome = cleared
        ? "cleared"
        : !saved ||
            returned === "awaiting-account" ||
            (!canRestore && !request.savedHandBack)
          ? "held"
          : returned === "chat-slot"
            ? "slot"
            : returned === "chat-displaced"
              ? "displaced"
              : returned;
      const returnedTo = this.chatDraftReturnedTo(
        draftSend,
        normalizedTake,
        returned,
      );
      return {
        response:
          outcome === "slot" && returnedTo !== null
            ? { kind: "chat-draft-send-settled", returned: outcome, returnedTo }
            : { kind: "chat-draft-send-settled", returned: outcome },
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

  /**
   * `createEnded`: the sender of the create says that it made no chat. Any
   * other return of a new chat's first message leaves the New bot box alone:
   * the chat can be there, and takes the message back itself.
   */
  private chatDraftReturnDestination(
    take: DraftTake,
    cleared: boolean,
    accountAvailable: boolean,
    createEnded: boolean,
  ): "awaiting-account" | "slot" | "displaced" {
    if (cleared) return "displaced";
    if (!accountAvailable) return "awaiting-account";
    if (take.address.kind === "new-chat" && !createEnded) return "displaced";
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
    const normalizedTake = stampedDraftTake(send.accountId, take);
    const handBack = boundChatHandBack(send, normalizedTake);
    if (sameDraftTakeAddress(normalizedTake.address, handBack.address)) {
      const returned = this.chatDraftReturnDestination(
        normalizedTake,
        false,
        this.isCurrentDraftAccount(send.accountId),
        false,
      );
      return returned === "displaced" ? "chat-displaced" : returned;
    }
    return this.options.ledger.canRestoreChatDraftTake?.(handBack, true) ===
      true
      ? "chat-slot"
      : "chat-displaced";
  }

  /** The slot and id a refused send's draft went back to, when main put it in one. */
  private chatDraftReturnedTo(
    send: TrackedChatSend,
    take: DraftTake,
    returned: NonNullable<TrackedChatSend["returned"]>,
  ): ChatDraftReturnDestination | null {
    const handBack =
      returned === "slot"
        ? stampedDraftTake(send.accountId, take)
        : returned === "chat-slot"
          ? boundChatHandBack(send, take)
          : null;
    return handBack === null
      ? null
      : {
          address: handBack.address,
          draftId:
            this.options.ledger.chatDraftReturnId?.(handBack) ??
            handBack.freshId,
        };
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
    if (
      !saved &&
      returned === "retry-preparing" &&
      (!send.admission || this.pendingDirectorySync)
    )
      return false;
    if (!saved) this.holdChatSend(held?.[0], next, "pending");

    if (saved && this.isCurrentDraftAccount(send.accountId)) {
      const rawTake = send.drafts.find(
        (draft) => draft.take !== undefined,
      )?.take;
      const take =
        rawTake === undefined
          ? undefined
          : stampedDraftTake(send.accountId, rawTake);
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
    if (this.heldChatSends.size === 0) return this.knownChatSends;
    const held = [...this.heldChatSends.values()];
    return [
      ...this.knownChatSends.flatMap((send) => {
        const replacement = held.find((row) =>
          sameChatSendAction(row.send, send),
        );
        if (!replacement) return [send];
        return visibleHeldSend(replacement) ? [replacement.send] : [];
      }),
      ...held
        .filter(
          (row) =>
            visibleHeldSend(row) &&
            !this.knownChatSends.some((send) =>
              sameChatSendAction(send, row.send),
            ),
        )
        .map((row) => row.send),
    ];
  }

  private holdChatSend(
    name: string | undefined,
    send: TrackedChatSend,
    outcome: HeldChatSend["outcome"],
  ): void {
    this.heldChatSends.set(
      name ?? (send.admission ? messageReceipt(send) : randomUUID()),
      { send, outcome },
    );
    if (send.admission) {
      this.saveLiveBackup();
      this.displacedDraftRevision++;
      this.scheduleLiveDeadline();
    }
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
        send.admission ||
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
    const promoted = this.promoteLiveSends();
    const state = this.readyState();
    let chatSends = state.chatSends;
    for (const row of this.heldChatSends.values()) {
      const { send: held, outcome } = row;
      if (held.admission || this.isRetiredAccount(held.accountId)) continue;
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

    let changed = promoted || chatSends !== state.chatSends;
    for (const [name, row] of this.heldChatSends) {
      const { send, outcome } = row;
      if (send.admission || this.isRetiredAccount(send.accountId)) continue;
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
    const rawTake = send.drafts.find((draft) => draft.take !== undefined)?.take;
    if (rawTake === undefined || this.chatDraftTakeWasCleared(rawTake))
      return send;
    const take = stampedDraftTake(send.accountId, rawTake);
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
        .filter(
          ({ outcome, send }) =>
            outcome !== "refused" &&
            !(send.admission && outcome === "confirmed"),
        )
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
    if (
      !this.liveAccount(scope.accountId) &&
      this.chatSendsWithHeldChanges().some(
        (row) =>
          row.admission &&
          messageIds.has(row.messageId) &&
          sameChatDraftScope(row, scope),
      )
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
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
        send.admission &&
        messageIds.has(send.messageId) &&
        !queueEdit &&
        sameChatDraftScope(send, scope)
      ) {
        const next = this.consumeLiveSend(this.readyState(), send);
        if (
          !next ||
          !this.retirementReady() ||
          !this.commit(next, "retire-draft")
        ) {
          this.holdChatSend(undefined, send, "confirmed");
          // The host already has the message. Keep its mirrored draft
          // deletion visible even while both local files refuse writes.
          if (next) {
            for (const { draftId, target } of send.drafts) {
              if (
                !this.takenDraftReceipts.has(draftId) &&
                !this.readyState().retirements.entries.has(draftId)
              )
                this.oweTakenDraftDelete(draftId, target, 0);
            }
          }
        } else {
          if (this.heldChatSends.delete(messageReceipt(send)))
            this.saveLiveBackup();
          this.scheduleRetirementRetry();
        }
        changed = true;
        continue;
      }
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
          const normalizedTake = stampedDraftTake(send.accountId, take);
          if (
            normalizedTake.kept !== null &&
            this.options.ledger.keptChatDraftIsSafe?.(normalizedTake) === false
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
        const answer = this.saveRetirement(draftId, {
          confirmedAt: null,
          windowId,
          delivery: takenDelivery(draftId, target),
        });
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
        send.admission ||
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
        const normalizedTake = stampedDraftTake(send.accountId, take);
        if (!this.chatDraftTakeWasCleared(normalizedTake)) {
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
                normalizedTake,
                false,
                true,
                false,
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
            !this.boundChatHandBackSaved(send, normalizedTake)
          ) {
            retry ||= this.isCurrentDraftAccount(send.accountId);
            continue;
          }
          const mayRestore =
            send.returned === "slot" &&
            this.isCurrentDraftAccount(send.accountId);
          if (
            mayRestore &&
            this.options.ledger.restoreChatDraftTake?.(
              normalizedTake,
              false,
            ) === true
          ) {
            retry = true;
            continue;
          }
          if (
            (send.returned === "slot" || normalizedTake.kept !== null) &&
            this.options.ledger.keptChatDraftIsSafe?.(normalizedTake) === false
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
          delivery.taken &&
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
    this.takenDraftReceipts.set(
      draftId,
      takenDraftReceipt(draftId, target, observedRevision, revision),
    );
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
    if (
      this.commit(
        withTakenDraftReceipts(
          this.readyState(),
          this.takenDraftReceipts,
          this.inMemoryDeliveryRevision,
        ),
        "retire-draft",
      )
    )
      this.takenDraftReceipts.clear();
  }

  private canUseFreshIndexSend(request: LandingSendsRequest): boolean {
    return (
      request.kind === "list" &&
      this.indexHeld &&
      this.options.ledger.unreadIndexAllowsSends?.() === true
    );
  }

  private retireDraft(
    request: RetireDraftRequest,
    windowId: string | null,
    copies: LandingDraftCopies,
  ): LandingSendsAnswer {
    const { hostDeleted, clearRevision, legacy } = request;
    const { confirmedAccountId, confirmedSource } = request;
    if (confirmedAccountId === undefined && confirmedSource !== undefined)
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    if (
      confirmedAccountId !== undefined &&
      (request.hostDelivered !== true ||
        hostDeleted ||
        legacy !== undefined ||
        this.stopDraftAccountSession === null ||
        !this.isCurrentDraftAccount(confirmedAccountId) ||
        this.isRetiredAccount(confirmedAccountId) ||
        (request.deleteTarget !== null &&
          request.deleteTarget.accountId !== confirmedAccountId))
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    const confirmedDelivery =
      request.hostDelivered === true &&
      (request.deleteTarget !== null || confirmedAccountId !== undefined);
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
    const published = this.publishingDrafts.get(draftId);
    const target = retiredAccount
      ? null
      : (deleteTarget ??
        (confirmedAccountId !== undefined &&
        published?.accountId === confirmedAccountId
          ? published
          : null));
    const pending = this.pendingRetirements.get(draftId);
    const confirmedAt =
      hostDeleted ||
      (confirmedAccountId !== undefined &&
        target === null &&
        this.unpublishedDraftIds.has(draftId))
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
      (this.readyState().deliveries.some((row) => row.draftId === draftId) ||
        (pending?.confirmedAccountId !== undefined &&
          pending.delivery?.deleteTarget != null))
        ? null
        : confirmedAt;
    // Reserve the ID in the same turn as the owner check. A renderer may
    // still hold the old row until the transfer's window write publishes.
    if (
      confirmedAccountId !== undefined &&
      (windowId === null ||
        confirmedSource === undefined ||
        fence === null ||
        copies.canRetireConfirmed?.(
          draftId,
          confirmedAccountId,
          confirmedSource,
        ) !== true)
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    return this.saveRetirement(draftId, {
      confirmedAt: confirmation,
      windowId,
      ...(confirmedAccountId === undefined ? {} : { confirmedAccountId }),
      delivery: hostDeleted
        ? null
        : {
            draftId,
            epicId: null,
            deleteTarget: target,
          },
    });
  }

  stagedRetirementCommitted(draftId: string, scopeHash: string): boolean {
    if (
      this.status.kind !== "ready" ||
      this.indexHeld ||
      !this.accountEvidenceReady() ||
      this.hasPendingRetirement(draftId) ||
      this.takenDraftReceipts.has(draftId) ||
      this.openTakenDraftIds().has(draftId)
    )
      return false;
    const entry = this.status.state.retirements.entries.get(draftId);
    return entry?.stagedScopeHash === scopeHash && entry.taken === undefined;
  }

  /** Main already removed this exact source before issuing the create.
   * Ordinary confirmed receipts still need their own mounted-row check. */
  async retireStagedSource(
    windowId: string,
    accountId: string,
    clearRevision: number,
    draftId: string,
    mirrorHostId: string | null,
    staged: StagedLandingRetirement,
    admit: () => boolean,
  ): Promise<boolean> {
    const published = this.publishingDrafts.get(draftId);
    if (
      !this.retirementReady() ||
      this.stopDraftAccountSession === null ||
      !this.isCurrentDraftAccount(accountId) ||
      this.isRetiredAccount(accountId) ||
      !this.accountEvidenceReady() ||
      this.hasInMemoryDeletes() ||
      this.supersededDraftIds.has(draftId) ||
      this.options.ledger.clearFence()?.revision !== clearRevision ||
      this.retiredState(draftId) !== "live" ||
      (published !== undefined &&
        (published.accountId !== accountId ||
          (mirrorHostId !== null && published.hostId !== mirrorHostId)))
    )
      return false;
    const deleteTarget =
      published ??
      (mirrorHostId === null ? null : { accountId, hostId: mirrorHostId });
    const confirmedAt =
      deleteTarget === null && this.unpublishedDraftIds.has(draftId)
        ? this.options.clock.now()
        : null;
    if (!admit()) return false;
    const answer = this.saveRetirement(draftId, {
      windowId,
      confirmedAccountId: accountId,
      delivery: { draftId, epicId: null, deleteTarget },
      confirmedAt,
      staged,
    });
    if (answer.response.kind !== "draft-retired") return false;
    try {
      await this.saveStagedLineage(draftId, staged);
    } finally {
      if (answer.changed) this.emit();
    }
    return true;
  }

  private saveRetirement(
    draftId: string,
    intent: PendingRetirement,
  ): LandingSendsAnswer {
    const pending = this.pendingRetirements.get(draftId);
    if (
      pending !== undefined &&
      (pending.staged !== undefined ||
        intent.staged !== undefined ||
        (pending.confirmedAccountId === undefined) !==
          (intent.confirmedAccountId === undefined))
    )
      return unchanged({ kind: "unavailable", reason: "retirement not saved" });
    const confirmedAccountId =
      pending?.confirmedAccountId ?? intent.confirmedAccountId;
    const pendingTarget = pending?.delivery?.deleteTarget;
    const requestedTarget = intent.delivery?.deleteTarget;
    if (
      confirmedAccountId !== undefined &&
      ((intent.confirmedAccountId !== undefined &&
        intent.confirmedAccountId !== confirmedAccountId) ||
        (pendingTarget != null &&
          pendingTarget.accountId !== confirmedAccountId) ||
        (requestedTarget != null &&
          requestedTarget.accountId !== confirmedAccountId))
    )
      return unchanged(ACCOUNT_EVIDENCE_UNAVAILABLE);
    const nextIntent =
      pending === undefined
        ? intent
        : {
            ...pending,
            delivery:
              confirmedAccountId !== undefined && pendingTarget != null
                ? pending.delivery
                : (intent.delivery ?? pending.delivery),
            confirmedAt: pending.confirmedAt ?? intent.confirmedAt,
            ...(confirmedAccountId === undefined ? {} : { confirmedAccountId }),
          };
    const before = this.readyState();
    const wasRetired = before.retirements.entries.has(draftId);
    this.pendingRetirements.set(draftId, nextIntent);
    if (this.persistRetirement(draftId, nextIntent)) {
      this.prune();
      return {
        response: {
          kind: "draft-retired",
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
      changed: false,
      delivered: null,
    };
  }

  private persistRetirement(
    draftId: string,
    intent: PendingRetirement,
  ): boolean {
    if (
      this.status.kind !== "ready" ||
      this.indexHeld ||
      !this.accountEvidenceReady()
    )
      return false;
    const { state } = this.status;
    const { delivery, confirmedAt } = intent;
    const retired = state.retirements.entries.has(draftId);
    let retirements = retireLandingDraftId(
      state.retirements,
      draftId,
      intent.staged === undefined
        ? undefined
        : { stagedScopeHash: intent.staged.scopeHash },
    );
    if (confirmedAt !== null)
      retirements = confirmLandingDraftHostDelete(
        retirements,
        draftId,
        confirmedAt,
      );
    const target = delivery?.deleteTarget ?? null;
    const resolveTarget =
      target !== null &&
      !this.isRetiredAccount(target.accountId) &&
      confirmedAt === null &&
      !hostDeleteConfirmed(state, draftId) &&
      (intent.confirmedAccountId === undefined ||
        !state.deliveries.some(
          (row) => row.draftId === draftId && row.deleteTarget !== null,
        )) &&
      state.deliveries.some(
        (row) => row.draftId === draftId && row.deleteTarget === null,
      );
    const chatSends = state.chatSends.filter(
      (send) =>
        send.admission ||
        send.drafts.some(({ draftId: id }) => !retirements.entries.has(id)),
    );
    if (
      retirements !== state.retirements ||
      resolveTarget ||
      chatSends.length !== state.chatSends.length
    ) {
      const revision =
        Math.max(state.deliveryRevision, this.inMemoryDeliveryRevision) +
        (retired ? 0 : 1);
      const next: LandingSendsState = {
        ...state,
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
            : [...state.deliveries, { ...delivery, revision }],
      };
      if (!this.commit(next, "retire-draft")) return false;
    }
    this.pendingRetirements.delete(draftId);
    this.unpublishedDraftIds.delete(draftId);
    this.supersededDraftIds.delete(draftId);
    if (intent.confirmedAccountId !== undefined) {
      const committed = this.readyState();
      const routeSaved =
        hostDeleteConfirmed(committed, draftId) ||
        committed.deliveries.some(
          (row) => row.draftId === draftId && row.deleteTarget !== null,
        );
      if (
        routeSaved &&
        this.publishingDrafts.get(draftId)?.accountId ===
          intent.confirmedAccountId
      )
        this.publishingDrafts.delete(draftId);
    }
    if (this.retirementView.pendingIds?.includes(draftId))
      this.emitRetirementChange();
    return true;
  }

  private flushPendingRetirements(): void {
    for (const [id, intent] of this.pendingRetirements) {
      if (
        intent.confirmedAccountId !== undefined &&
        (this.stopDraftAccountSession === null ||
          !this.isCurrentDraftAccount(intent.confirmedAccountId) ||
          this.isRetiredAccount(intent.confirmedAccountId))
      ) {
        this.pendingRetirements.delete(id);
        this.emitRetirementChange();
        continue;
      }
      if (
        intent.staged !== undefined &&
        (!this.retirementReady() || !this.accountEvidenceReady())
      )
        continue;
      const before = this.readyState();
      if (intent.staged !== undefined) {
        const entry = before.retirements.entries.get(id);
        const state = intent.staged.retryState();
        // A rename followed by a failed directory sync may already have
        // installed this receipt. Never claim a different retirement.
        if (
          state === "stale" ||
          (entry !== undefined &&
            (entry.stagedScopeHash !== intent.staged.scopeHash ||
              entry.taken !== undefined)) ||
          this.takenDraftReceipts.has(id) ||
          this.openTakenDraftIds().has(id) ||
          this.supersededDraftIds.has(id)
        ) {
          this.pendingRetirements.delete(id);
          this.emitRetirementChange();
          continue;
        }
        if (state === "held") continue;
      }
      if (!this.persistRetirement(id, intent)) continue;
      if (intent.staged !== undefined) {
        void this.saveStagedLineage(id, intent.staged);
      } else if (!before.retirements.entries.has(id))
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
      this.retryStagedLineage();
      if (this.replayChatDeliveries()) this.emit();
      if (this.settleLandingRecoveryWrites()) this.emit();
      if (this.settleReturnedChatDrafts()) this.emit();
      if (
        this.pendingRetirements.size > 0 ||
        this.owedStagedLineage.size > 0 ||
        this.takenDraftReceipts.size > 0 ||
        [...this.heldChatSends.values()].some(
          ({ send }) => !this.isRetiredAccount(send.accountId),
        )
      )
        this.scheduleRetirementRetry();
      else if (this.retirementRetry === null) this.retirementRetryAttempt = 0;
    });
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
    const { draftId, revision } = request;
    const delivery = state.deliveries.find(
      (row) => row.draftId === draftId && row.revision === revision,
    );
    const scoped = state.retirements.entries.get(draftId)?.taken !== undefined;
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
    return {
      response: {
        kind: "delete-confirmed",
        view: this.viewOf(this.readyState()),
      },
      changed: true,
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
    return this.takenDraftReceipts.size > 0;
  }

  private viewOf(state: LandingSendsState): LandingSendsView {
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
      if (this.indexHeld && !this.freshDraftIds.has(draftId) && !taking)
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
    return {
      coverage:
        this.retirementReady() && this.accountEvidenceReady()
          ? "complete"
          : "fresh-only",
      displacedDraftRevision: this.displacedDraftRevision,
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

  private withoutClearedLiveSends(
    state: LandingSendsState,
    cutoff: number,
  ): LandingSendsState {
    const chatSends = state.chatSends.filter(
      (send) => !send.admission || send.admission.clearGeneration >= cutoff,
    );
    return chatSends.length === state.chatSends.length
      ? state
      : { ...state, chatSends };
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
    this.composerWriters.clear();
    this.servedComposerIds.clear();
    this.retryingLiveSends.clear();
    for (const [key, { send }] of this.heldChatSends)
      if (send.admission) this.heldChatSends.delete(key);
    this.knownChatSends = this.knownChatSends.filter((send) => !send.admission);
    if (this.status.kind !== "ready") {
      this.emitRetirementChange();
      return;
    }
    if (wasIndexHeld) this.emitRetirementChange();
    // The lines hold the words of hours ago.
    const next = this.withoutClearedLiveSends(
      this.status.state,
      this.options.ledger.clearFence()?.cutoff ?? 0,
    );
    if (
      (!this.changes.empty || next !== this.status.state) &&
      !this.commit(next, "clear")
    )
      this.hold("could not clear send recovery", null);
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
    const deliveries = withoutConfirmedDeleteTargets(proposed);
    const scrubbed =
      deliveries === proposed.deliveries
        ? proposed
        : { ...proposed, deliveries };
    const next =
      what === "prune"
        ? scrubbed
        : boundRetirements(scrubbed, this.options.clock.now());
    if (
      !this.saveLine(next, what, generation) &&
      !this.saveWholeList(next, what, generation)
    )
      return false;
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
        [
          ...next.chatSends,
          ...[...this.heldChatSends.values()].map(({ send }) => send),
        ].flatMap(({ drafts }) => drafts.map(({ draftId }) => draftId)),
      );
      for (const id of this.originatedChatTakes)
        if (!retainedIds.has(id)) {
          this.originatedChatTakes.delete(id);
          this.chatTakeOwners.delete(id);
          this.abandonedChatTakes.delete(id);
        }
    }
    this.knownLiveReceipts = next.liveReceipts;
    const changedSends = this.knownChatSends !== next.chatSends;
    this.knownChatSends = next.chatSends;
    if (changedSends) this.scheduleLiveDeadline();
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
    this.queueWholeList();
    if (previous !== null && next.retirements !== previous.retirements)
      this.emitRetirementChange();
    return true;
  }

  /** One line behind the list. `false` when the list has to be written whole. */
  private saveLine(
    next: LandingSendsState,
    what: LandingSendWrite,
    generation: number,
  ): boolean {
    if (
      this.status.kind !== "ready" ||
      !this.changes.open ||
      WHOLE_LIST_WRITES.has(what) ||
      this.clearedSinceList(this.options.ledger.clearFence())
    )
      return false;
    const line = changeBetween(this.status.state, next, generation);
    try {
      this.changes.add(
        line,
        line.texts === null && UNAWAITED_WRITES.has(what)
          ? (error) => this.makeUpForLostLine(error)
          : null,
      );
    } catch (error) {
      this.noteWriteFailure("change-line", error);
      return false;
    }
    if (this.writeFailures.delete("change-line"))
      this.options.logger.info("[landing-sends] saved again", {
        what: "change-line",
      });
    return true;
  }

  /**
   * The drive has refused a line whose save was answered already. The list
   * takes its place: now, or when a held one is next read. Quitting has
   * written it.
   */
  private makeUpForLostLine(error: Error): void {
    this.noteWriteFailure("change-line", error);
    this.wholeListOwed = true;
    if (!this.disposed) this.writeOwedList();
  }

  /**
   * The order is what a power failure between any two steps needs: until the
   * folder is forced it can bring the old list back, and that one needs its
   * lines. So they are emptied last.
   */
  private saveWholeList(
    next: LandingSendsState,
    what: LandingSendWrite,
    generation: number,
  ): boolean {
    const text = fileText(next, generation);
    const wordsGo =
      what === "clear" ||
      what === "retire-account" ||
      this.clearedSinceList(this.options.ledger.clearFence());
    try {
      this.options.fs.writeFile(this.tmpPath, text);
      this.options.fs.rename(this.tmpPath, this.path);
    } catch (error) {
      this.noteWriteFailure(what, error);
      if (!this.changes.takeBack()) {
        this.wholeListOwed = true;
        this.hold("could not take back a change that was not saved", error);
      }
      return false;
    }
    const made = this.changes.make();
    if (!this.syncDirectory()) {
      this.changes.close();
      return false;
    }
    if (made) this.changes.restart(text, wordsGo);
    else this.changes.close();
    this.listGeneration = generation;
    this.listTexts = textIds(next);
    this.wholeListOwed = false;
    return true;
  }

  private noteWriteFailure(what: LandingSendWrite, error: unknown): void {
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
  }

  /**
   * Writes the list whole once this turn has given its answer, so that no
   * window waits for it: when the lines outweigh it, or when it still holds
   * words that are no longer on their way.
   */
  private queueWholeList(): void {
    if (this.wholeListQueued || !this.wantsWholeList()) return;
    this.wholeListQueued = true;
    queueMicrotask(() => {
      this.wholeListQueued = false;
      if (!this.disposed && this.wantsWholeList())
        this.commit(this.readyState(), "whole-list");
    });
  }

  private wantsWholeList(): boolean {
    if (this.status.kind !== "ready") return false;
    if (this.changes.outweighList) return true;
    if (this.listTexts.size === 0) return false;
    const current = textIds(this.status.state);
    return [...this.listTexts].some((id) => !current.has(id));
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
    for (const listener of [...this.changeListeners]) listener();
  }
}

function hasDisplacedReturn(send: TrackedChatSend): boolean {
  return (
    send.returned === "chat-displaced" ||
    (send.returned === "displaced" && send.sandboxReservation === undefined)
  );
}

/** What a saved, current-account return tells the window; `held` until then. */
function settledChatDraftReturn(
  returned: TrackedChatSend["returned"],
): "slot" | "displaced" | "saved" | "held" {
  switch (returned) {
    case "slot":
    case "chat-slot":
      return "slot";
    case "displaced":
    case "chat-displaced":
      return "displaced";
    case "saved":
      return "saved";
    case undefined:
    case "awaiting-account":
    case "retry-preparing":
      return "held";
  }
}

function stampedDraftAddress(
  accountId: string,
  address: DraftTakeAddress,
): DraftTakeAddress {
  return isStampedDraftKey(address.key)
    ? address
    : { kind: address.kind, key: stampDraftKey(accountId, address.key) };
}

/**
 * The address a request names, stamped for the request's account, or `null`
 * when its stamp names another account: a request reaches only its own
 * account's slots.
 */
function requestDraftAddress(
  accountId: string,
  address: DraftTakeAddress,
): DraftTakeAddress | null {
  const stamp = parseStampedDraftKey(address.key);
  if (stamp !== null && stamp.owner !== accountId) return null;
  return stampedDraftAddress(accountId, address);
}

/**
 * A send's draft source with its addresses stamped for the send's account, or
 * `null` when one of them is stamped for another account.
 */
function requestDraftSource(
  accountId: string,
  source: DraftTakeSource,
): DraftTakeSource | null {
  const address = requestDraftAddress(accountId, source.address);
  if (address === null) return null;
  if (source.pendingEdit === undefined) return { ...source, address };
  const pendingAddress = requestDraftAddress(
    accountId,
    source.pendingEdit.address,
  );
  if (pendingAddress === null) return null;
  return {
    ...source,
    address,
    pendingEdit: { ...source.pendingEdit, address: pendingAddress },
  };
}

function stampedDraftTake(accountId: string, take: DraftTake): DraftTake {
  const address = stampedDraftAddress(accountId, take.address);
  return address === take.address ? take : { ...take, address };
}

function stampedRestoreReceipt(receipt: RestoreReceipt): RestoreReceipt {
  const address = stampedDraftAddress(receipt.claim.accountId, receipt.address);
  return address === receipt.address ? receipt : { ...receipt, address };
}

function boundChatHandBack(send: TrackedChatSend, take: DraftTake): DraftTake {
  return {
    ...take,
    address: {
      kind: "chat-composer",
      key: stampDraftKey(send.accountId, chatDraftKey(send)),
    },
    freshId: chatRecoveryDraftId(send.clientActionId ?? send.messageId),
    kept: null,
  };
}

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

/**
 * No two writings are alike, though the list may be the same: lines behind an
 * earlier one must not fit a later one.
 */
function fileText(state: LandingSendsState, generation: number): string {
  return `${JSON.stringify({
    formatVersion: FORMAT_VERSION,
    generation,
    written: randomUUID(),
    body: {
      liveReceipts: [...state.liveReceipts],
      chatSends: state.chatSends,
      restoreReceipts: state.restoreReceipts,
      deliveries: state.deliveries,
      deliveryRevision: state.deliveryRevision,
      retirements: {
        sequence: state.retirements.sequence,
        hardCapActive: state.retirements.hardCapActive,
        entries: Object.fromEntries(state.retirements.entries),
      },
    },
  })}\n`;
}

/**
 * What one save changed, by identity. A number that was trimmed is not
 * named: the next start trims the list by the same rule.
 */
function changeBetween(
  previous: LandingSendsState,
  next: LandingSendsState,
  generation: number,
): ChangeLine {
  const before = previous.retirements.entries;
  return {
    change: {
      generation,
      deliveryRevision: next.deliveryRevision,
      ...(previous.liveReceipts === next.liveReceipts
        ? {}
        : {
            liveReceipts: [...next.liveReceipts].filter(
              (key) => !previous.liveReceipts.has(key),
            ),
          }),
      sequence: next.retirements.sequence,
      hardCapActive: next.retirements.hardCapActive,
      entries: Object.fromEntries(
        [...next.retirements.entries].filter(
          ([id, row]) => before.get(id) !== row,
        ),
      ),
      ...(next.deliveries === previous.deliveries
        ? {}
        : { deliveries: [...next.deliveries] }),
    },
    texts:
      next.chatSends === previous.chatSends &&
      next.restoreReceipts === previous.restoreReceipts
        ? null
        : {
            chatSends: [...next.chatSends],
            restoreReceipts: [...next.restoreReceipts],
          },
  };
}

/** Which texts a state holds, not the texts themselves. */
function textIds({
  chatSends,
  restoreReceipts,
}: Pick<
  LandingSendsState,
  "chatSends" | "restoreReceipts"
>): ReadonlySet<string> {
  return new Set([
    ...chatSends.flatMap(({ messageId, drafts, admission }) =>
      admission
        ? [admission.originalActionId]
        : drafts.flatMap(({ draftId, take }) =>
            take === undefined ? [] : [JSON.stringify([messageId, draftId])],
          ),
    ),
    ...restoreReceipts.map(({ editId }) => editId),
  ]);
}

/** The list as it stands in its own file. */
interface ListAlone {
  readonly text: string;
  readonly generation: number;
  readonly texts: ReadonlySet<string>;
  readonly lines: ReadLines;
}

/** The list together with the lines behind it. */
interface ReadListOk {
  readonly kind: "ok";
  readonly state: LandingSendsState;
  readonly generation: number;
  readonly list: ListAlone;
}

type ParsedList =
  | Omit<ReadListOk, "list">
  | { readonly kind: "newer" }
  | { readonly kind: "unreadable"; readonly reason: string };

type FailedRead = { readonly kind: "error"; readonly error: unknown };

/** `null` when there is no file. */
type TextRead =
  | { readonly kind: "ok"; readonly text: string | null }
  | FailedRead;

type ParsedFile = ReadListOk | Exclude<ParsedList, { readonly kind: "ok" }>;

type ListRead = ParsedFile | FailedRead;

function parseFile(
  text: string | null,
  changesText: string | null,
  now: number,
): ParsedFile {
  if (text === null)
    return {
      kind: "ok",
      state: EMPTY_STATE,
      generation: 0,
      list: {
        text: "",
        generation: 0,
        texts: new Set(),
        lines: readLines(changesText, ""),
      },
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "unreadable", reason: "not JSON" };
  }
  const alone = parseList(parsed, now);
  if (alone.kind !== "ok") return alone;
  const lines = readLines(changesText, text);
  const list = {
    text,
    generation: alone.generation,
    texts: textIds(alone.state),
  };
  if (lines.kind !== "continued" || lines.lines.length === 0)
    return { ...alone, list: { ...list, lines } };
  const continued = parseList(withLines(parsed, lines.lines), now);
  return continued.kind === "ok"
    ? { ...continued, list: { ...list, lines } }
    : continued;
}

function parseList(parsed: unknown, now: number): ParsedList {
  if (!isRecord(parsed) || typeof parsed.formatVersion !== "number")
    return { kind: "unreadable", reason: "no format version" };
  if (parsed.formatVersion > FORMAT_VERSION) return { kind: "newer" };
  const body = parsed.body;
  if (
    (parsed.formatVersion !== 1 && parsed.formatVersion !== FORMAT_VERSION) ||
    !isRecord(body) ||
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
  const parsedDeliveries = body.deliveries.flatMap((value: unknown) => {
    const delivery = parseDelivery(value);
    return delivery === null ? [] : [delivery];
  });
  const retirements =
    parsed.formatVersion === 1 && body.retirements === undefined
      ? migrateLandingDraftRetirements(
          parsedDeliveries.flatMap(({ delivery, epic }) =>
            epic ? [] : [delivery.draftId],
          ),
          parseIds(body.retiredDraftIds),
          now,
        )
      : readLandingDraftRetirements(body.retirements, now);
  // An epic delivery saved before its publish settled left its draft live;
  // a settled one retired the draft and still owes the host delete.
  const deliveries = parsedDeliveries.flatMap(({ delivery, epic }) =>
    epic && retirements?.entries.has(delivery.draftId) !== true
      ? []
      : [delivery],
  );
  if (
    retirements === null ||
    deliveries.some(({ draftId }) => !retirements.entries.has(draftId))
  )
    return { kind: "unreadable", reason: "bad draft retirements" };
  return {
    kind: "ok",
    generation,
    state: {
      liveReceipts: parseIds(body.liveReceipts),
      chatSends: readChatDraftSends(body.chatSends),
      restoreReceipts: readRestoreReceipts(body.restoreReceipts),
      deliveries,
      deliveryRevision,
      retirements,
    },
  };
}

function takenDraftReceipt(
  draftId: string,
  target: LandingDraftDeleteTarget,
  observedRevision: number,
  revision: number,
): TakenDraftReceipt {
  return {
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
  };
}

function withTakenDraftReceipts(
  state: LandingSendsState,
  receipts: ReadonlyMap<string, TakenDraftReceipt>,
  revision: number,
): LandingSendsState {
  let retirements = state.retirements;
  const deliveries = state.deliveries.filter(
    ({ draftId }) => !receipts.has(draftId),
  );
  for (const [draftId, { fence, delivery, confirmedAt }] of receipts) {
    retirements = updateTakenDraftHostFence(retirements, draftId, fence);
    if (confirmedAt === null) deliveries.push(delivery);
    else
      retirements = confirmLandingDraftHostDelete(
        retirements,
        draftId,
        confirmedAt,
      );
  }
  const chatSends = state.chatSends.filter(
    ({ drafts, admission }) =>
      admission ||
      drafts.some(({ draftId }) => !retirements.entries.has(draftId)),
  );
  return {
    ...state,
    chatSends,
    retirements,
    deliveries,
    deliveryRevision: Math.max(state.deliveryRevision, revision),
  };
}

function takenDelivery(
  draftId: string,
  deleteTarget: LandingDraftDeleteTarget,
): Omit<StoredDelivery, "revision"> {
  return {
    draftId,
    epicId: null,
    deleteTarget,
  };
}

function queueEditProofKey(messageId: string, fingerprint: string): string {
  return JSON.stringify([messageId, fingerprint]);
}

function visibleHeldSend(row: HeldChatSend): boolean {
  return (
    row.outcome !== "refused" &&
    !(row.send.admission && row.outcome === "confirmed")
  );
}

function receipt(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

function messageReceipt(
  send: ChatDraftSendScope & { messageId: string },
): string {
  return receipt([
    "message",
    send.accountId,
    send.hostId,
    send.epicId,
    send.chatId,
    send.messageId,
  ]);
}

function actionReceipt(send: ChatDraftSendScope, actionId: string): string {
  return receipt([
    "action",
    send.accountId,
    send.hostId,
    send.epicId,
    send.chatId,
    actionId,
  ]);
}

function draftReceipt(address: DraftTakeAddress, draftId: string): string {
  return receipt(["draft", address.kind, address.key, draftId]);
}

function sourceEditId(source: DraftTakeSource): string | null {
  return source.pendingEdit
    ? authoredDraftEditId(source.pendingEdit)
    : source.observedEditId;
}

function editReceipt(address: DraftTakeAddress, editId: string): string {
  return receipt(["edit", address.kind, address.key, editId]);
}

function sameJournal(
  left: LiveChatSend["journal"],
  right: LiveChatSend["journal"],
): boolean {
  return left?.seq === right?.seq && left?.token === right?.token;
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
  const submissionMatches =
    current.submissionFingerprint === requested.submissionFingerprint ||
    (current.submissionFingerprint !== undefined &&
      current.fallbackSubmissionFingerprint !== undefined &&
      current.fallbackSubmissionFingerprint ===
        requested.submissionFingerprint);
  if (
    !submissionMatches ||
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

function readRestoreReceipts(value: unknown): readonly RestoreReceipt[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const parsed = restoreReceiptSchema.safeParse(entry);
    return parsed.success ? [stampedRestoreReceipt(parsed.data)] : [];
  });
}

/** The row a restore was written to: its slot and the draft it holds. */
function restoreReceiptRow(receipt: RestoreReceipt): string {
  return JSON.stringify([
    receipt.address.kind,
    receipt.address.key,
    receipt.draftId,
  ]);
}

/** Keeps the newest receipts, dropping acknowledged ones before owed ones. */
function boundRestoreReceipts(
  receipts: readonly RestoreReceipt[],
): readonly RestoreReceipt[] {
  if (receipts.length <= RESTORE_RECEIPT_CAP) return receipts;
  const oldest = receipts.findIndex(({ acknowledged }) => acknowledged);
  const drop = oldest === -1 ? 0 : oldest;
  return boundRestoreReceipts(receipts.filter((_, index) => index !== drop));
}

function readChatDraftSends(value: unknown): readonly TrackedChatSend[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const parsed = trackedChatSendSchema.safeParse(entry);
    if (!parsed.success) return [];
    const send = parsed.data;
    if (!send.admission && !send.drafts.length) return [];
    return [
      {
        ...send,
        drafts: send.drafts.map((draft) =>
          draft.take === undefined
            ? draft
            : { ...draft, take: stampedDraftTake(send.accountId, draft.take) },
        ),
      },
    ];
  });
}

function parseIds(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value)
      ? value.filter((id: unknown): id is string => typeof id === "string")
      : [],
  );
}

/** `epic` marks a delivery an older build saved for an epic publish. */
function parseDelivery(
  value: unknown,
): { readonly delivery: StoredDelivery; readonly epic: boolean } | null {
  if (
    !isRecord(value) ||
    typeof value.draftId !== "string" ||
    (value.epicId !== null && typeof value.epicId !== "string") ||
    typeof value.revision !== "number"
  )
    return null;
  return {
    delivery: {
      draftId: value.draftId,
      epicId: null,
      revision: value.revision,
      deleteTarget: parseDeleteTarget(value.deleteTarget),
    },
    epic: value.epicId !== null,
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
