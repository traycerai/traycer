import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import type { LandingDraftTab } from "@/stores/home/landing-draft-store";
import type { SentLanding } from "@traycer-clients/shared/landing-send-operations";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  installedLandingBase,
  supersededLandingView,
  forgetLandingSave,
  rejectLandingSave,
  restoredLandingSave,
  landingSaveFor,
  rememberLandingSave,
} from "./landing-save-evidence";
import {
  decideLandingWrite,
  type LandingWriteFacts,
} from "./landing-write-decision";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import {
  composerDraftIsDirty,
  findComposerDraftAddressByDraftId,
  type PendingSubmittedDraftDelete,
} from "@/stores/composer/composer-draft-store";
import type { DraftsListResponseV22 } from "@traycer/protocol/host/drafts/schemas";
import type { DraftTarget } from "@traycer/protocol/persistence/draft/schemas";
import {
  canCheckDraftDelete,
  type DraftDeleteWitness,
  type DraftDeleteSelection,
  type CheckedDraftCommand,
  type CheckedDeleteResult,
} from "./checked-draft-delete";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
  currentDraftOwner,
  subscribeDraftOwnerLifetime,
} from "@/lib/persist/draft-owner";
import { storageIsFull } from "@/lib/persist/setting-storage";
import {
  afterPhoneDraftSave,
  observePhoneDraftCommits,
  pendingPhoneDraftWrite,
} from "@/lib/persist/phone-draft-commits";
import {
  sendOnPress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { subscribeDraftsClear } from "@/lib/persist/preference-storage";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteIsOpen,
  draftMirrorWriteSignal,
} from "./draft-mirror-write-lifetime";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { TimerHandle } from "@traycer-clients/shared/host-transport/timer-handle";
import {
  DRAFTS_LIST_NAMED_IDS_MAX,
  draftsSubscribeServerFrameSchemaV11,
  type DraftsListForHostResponse,
  type DraftDocument,
  type DraftHeldRevisionState,
  type DraftListTombstone,
  type DraftWrite,
  type DraftsDeleteResponse,
  type DraftsRetractResponse,
  type DraftsSubscribeServerFrameV11,
  type DraftsUpsertResponse,
} from "@traycer/protocol/host";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import {
  isDraftDeleteAbsent,
  isDraftsCapabilityMissing,
} from "./draft-capability";
import {
  currentDraftBlobOwnerId,
  forgetBlobUnsupportedHost,
  forgetConfirmedDraftBlobs,
} from "./draft-blob-transport";
import { forgetCloudDraftPayloadUnsupportedHost } from "./cloud-draft-image-recovery";
import { clientDraftSubscribeFrameApplies } from "./draft-subscribe-apply";
import {
  sameDraftNumbering,
  type DraftNumbering,
  type DraftRenumbering,
} from "./draft-numbering";
import {
  CLOUD_DRAFT_STORE_ID,
  draftSaveRefusal,
  supportsCheckedDraftSave,
  type DraftSaveRefusal,
  type HeldCloudDrafts,
} from "./draft-place";
import {
  DEFAULT_DRAFT_MIRROR_TIMING,
  GONE_AUTHOR_WAIT_MS,
  type DraftMirrorTiming,
} from "./draft-mirror-timing";
import {
  authorIsGone,
  inSendTurn,
  seenAsAuthor,
  stillSeenAsAuthor,
} from "@/lib/persist/draft-author";
import { joinedDraftTexts } from "./joined-draft-texts";
import { blobHashesFromContent } from "./draft-write-codec";

/** A write as it is about to be sent. */
interface OutgoingDraft {
  readonly prepared: DraftWrite;
  /** What a gone page's text became beside the computer's newer one. */
  readonly joined: { held: DraftDocument; content: JsonContent } | null;
  /** The version a gone page's text goes on top of: sent only while newest. */
  readonly onTopOf: number | null;
  readonly checkedStoreId: string | null;
}

type ComposerWrite = Extract<DraftWrite, { kind: "chat-composer" }>;

/** `prepared` as it is sent: with the computer's text, on the computer's version. */
function joinedWrite(
  prepared: ComposerWrite,
  { held, content }: NonNullable<OutgoingDraft["joined"]>,
): ComposerWrite {
  return {
    ...prepared,
    revision: held.revision,
    portable: {
      ...prepared.portable,
      content,
      selection: null,
      blobHashes: [...blobHashesFromContent(content)],
    },
  };
}

/** The transport says that the request which ended in `error` did not leave. */
function wasNeverSent(error: unknown): boolean {
  if (error instanceof HostRequestAbortedError) return !error.mayHaveDispatched;
  return error instanceof HostRpcError && wasRequestNotSent(error);
}

export interface DraftDirtyWrite {
  readonly write: DraftWrite;
  readonly generation: number;
  /** The cloud's revision of `write.supersedes` that was copied, if known. */
  readonly supersedesRevision?: number | undefined;
  /** The draft's chat or dialog is not open on this device. */
  readonly notOpenHere?: boolean;
  readonly landingRow?: LandingDraftTab;
  readonly readLanding?: () => LandingDraftTab | undefined;
  /** Re-key this open landing editor only while it still belongs to this mirror. */
  readonly separateLandingEdit?: (
    deleted: { storeId: string; revision: number } | null,
  ) => string | { dropMissingMirror: () => void } | null;
  /** Send already chose the last version it can retire. Resume only on refusal. */
  readonly landingSubmitting?: () => boolean;
  readonly composerGeneration?: () => number | null;
  readonly composerEditId?: string | undefined;
  readonly claimComposerSave?: (
    revision: number,
    cloud: boolean,
  ) =>
    | "busy"
    | "stale"
    | ((acceptedRevision: number | null) => void)
    | undefined;
}

/** A draft held here for one computer, as a change of its place sees it. */
export interface HeldMirroredDraft extends DraftNumbering {
  readonly draftId: string;
  readonly hostRevision: number;
  readonly installedHostRevision?: number | undefined;
  readonly lastTouchedAt: number;
  /** A read-only copy from the cloud directory: it is never saved. */
  readonly replica: boolean;
}

/**
 * A request the sink still owes a host for a retired id: a `drafts.delete`
 * of a row that host owns, or (`retract`) a `drafts.retract` of a cloud row
 * it does not, retried on the same schedule until the host answers.
 */
export interface PendingHostDelete {
  readonly sentLanding?: SentLanding;
  readonly draftId: string;
  readonly retract: boolean;
}

/** A row handed to the sink, and the moment its install lands. */
export interface QueuedDraftUpsert {
  /** A refused install resolves false and earns no sync acknowledgement. */
  readonly installed: Promise<boolean | void>;
}

/** One acknowledgement, as `DraftMirrorSink.rememberSynced` takes it. */
export interface DraftSync extends DraftNumbering {
  readonly savedEditId?: string | undefined;
  readonly savedContent?: JsonContent;
  readonly draftId: string;
  readonly hostRevision: number;
  readonly collectedGeneration: number;
  readonly ownerHostId: string | null;
}

/**
 * One drafts listing's rows on their way into the stores. A row each store
 * writes as a whole lands with the listing's others in one write: every
 * write saves the whole store, so a listing of N rows would save it N times.
 * Queued rows install before the listing waits across a task, and when it
 * ends, so each store takes its rows in the order they were listed and
 * before anything else can act on them.
 */
export interface DraftListing {
  /**
   * `applyUpsert` for a caller applying rows one after another: resolves once
   * the row has been read and is waiting to be installed with the rows around
   * it, so the next row need not wait for this one's install. It never
   * rejects: a failure arrives through `installed`. `stillHeld` is asked for
   * each row, so it does not ask the main process: the listing's own
   * `stillCurrent` does, once for the rows it installs together.
   */
  queueUpsert(
    document: DraftDocument,
    stillHeld: () => boolean,
    sessionOwner: string | null,
  ): Promise<QueuedDraftUpsert>;
  /** Install the rows queued so far, in the order they were queued. */
  install(): void;
  /**
   * Whether each of these can be acknowledged, asked together after all
   * installs settled. One that is missing has to be asked for on its own.
   */
  allowedSyncs?(ids: string[]): ReadonlyMap<string, boolean>;
  /** `DraftMirrorSink.rememberSynced` for each of `syncs`, in order. */
  rememberSynced(syncs: ReadonlyArray<DraftSync>): void;
}

export interface DraftDeleteDelivery {
  send: () => Promise<DraftDeleteOutcome>;
  sendChecked: (command: CheckedDraftCommand) => Promise<CheckedDeleteResult>;
}

/** Whether a listing may still apply what it read. */
interface ListingGuards {
  /** What this window knows by itself. */
  readonly stillHeld: () => boolean;
  /** `stillHeld`, and what the main process answers. */
  readonly stillCurrent: () => boolean;
}

export interface DraftMirrorSink {
  rememberOwnComposer?(sync: DraftSync): void;
  /** The unsaved edit of `draftId` was made on `content`. */
  composerEditGoesOnFrom?(draftId: string, content: JsonContent): void;
  /** `ownerHostId` took a save of this start-page draft and answered as its owner. */
  rememberOwnLanding?(draftId: string, ownerHostId: string): void;
  reconcileComposer?(
    draftId: string,
    document: DraftDocument | null,
    hostId: string,
    install: {
      readonly deletedRevision?: number;
      readonly stillCurrent: () => boolean;
      readonly settled: () => void;
    },
  ): Promise<void | "rejected">;
  heldDraftIds(): ReadonlySet<string>;
  /** The drafts held for `hostId`. */
  heldDraftsForHost(hostId: string): readonly HeldMirroredDraft[];
  /** Counts a held draft from the revision of another place. */
  renumber(draftId: string, renumbering: DraftRenumbering): void;
  /**
   * Gives a held draft whose id can take no save any more a new one that
   * supersedes it, and answers that id. `null` when it is not held.
   */
  copySpentDraft(draftId: string): string | null;
  isDirty(draftId: string): boolean;
  /** Reads a saved row that has newer text than this window, and says so. */
  catchUpWithStored?(draftId: string): boolean;
  /** The other page that typed the draft's text, `null` when none did. */
  authorElsewhere?(
    draftId: string,
  ): { readonly author: string | undefined } | null;
  shareComposerEdits?(draftId: string): boolean;
  isDeletePending(draftId: string): boolean;
  pendingDeletesForHost(hostId: string): readonly PendingHostDelete[];
  retryLandingSend?(draftId: string): Promise<void>;
  composerReceipt?(draftId: string): PendingSubmittedDraftDelete | null;
  dispatchPendingDelete?(
    draftId: string,
    hostId: string,
    current: () => boolean,
    delivery: DraftDeleteDelivery,
  ): Promise<DraftDeleteOutcome | "conflict">;
  /**
   * A pending delete retried by this session got an answer from `hostId`
   * (never `failed`). The sink decides what the answer means per store: a
   * landing retirement treats `absent` as "route elsewhere", not "done".
   */
  settleDelete(
    hostId: string,
    draftId: string,
    outcome: Exclude<DraftDeleteOutcome, "failed">,
  ): void;
  applyUpsert(
    document: DraftDocument,
    stillCurrent: () => boolean,
    sessionOwner: string | null,
    storeId: string | null,
  ): Promise<boolean | void>;
  applyLandingViewConflict?(
    document: Extract<DraftDocument, { kind: "landing" }>,
    context: {
      readonly stillCurrent: () => boolean;
      readonly sessionOwner: string | null;
      readonly storeId: string;
      readonly keepLandingView: (install: () => boolean) => Promise<boolean>;
    },
  ): Promise<boolean>;
  openListing(input: {
    readonly storeId: string | null;
    readonly draftIds: ReadonlyArray<string>;
    readonly stillCurrent: () => boolean;
  }): DraftListing;
  /** Write what the draft's editor still holds, so that `isDirty` counts it. */
  flushEdit(draftId: string): void;
  protectLandingDelete?(draftId: string, current: () => boolean): boolean;
  /** `hostId` is the host whose stream or listing delivered the tombstone. */
  applyDelete(draftId: string, revision: number, hostId: string): void;
  collectDirtyWrites(hostId: string): Promise<readonly DraftDirtyWrite[]>;
  /**
   * `ownerHostId` is the host that OWNS this row, which is what makes the
   * revision meaningful: a revision numbers a row on ONE host, so a store
   * comparing revisions has to know whose. Without it a locally-created
   * draft that has only ever been ACKed carries `hostRevision > 0` with no
   * owner recorded, and every owner-keyed frontier check silently opts out.
   *
   * It is the DOCUMENT's owner, never blindly this session's host: a
   * `replica` row is mirrored here from another host and keeps that host's
   * numbering, so attributing its revision to the session that delivered it
   * would file one host's count under another's.
   *
   * `null` where the caller genuinely cannot know - a tombstone carries no
   * document. The stores treat it as "leave the owner alone", and keep
   * clamping rather than assume a new line.
   */
  rememberSynced(
    draftId: string,
    hostRevision: number,
    collectedGeneration: number,
    ownerHostId: string | null,
  ): void;
  prepareWrite(
    hostId: string,
    write: DraftWrite,
    signal: AbortSignal,
  ): Promise<DraftWrite>;
  dropAbsentFromList(hostId: string, listedIds: ReadonlySet<string>): void;
  /**
   * Adopt dirty unadopted landing drafts onto this host before collecting
   * writes. `wanted` is the upsert filter (`null` = every dirty id).
   * Uploads landing image bytes after flipping adoption.
   */
  adoptUnadoptedLandingDrafts(
    hostId: string,
    wanted: ReadonlySet<string> | null,
  ): Promise<void>;
  /**
   * Advisory personal-scope id from a `kind: "scope"` subscribe frame.
   * Not a store mutation — do not merge against snapshotSeq.
   */
  applyCloudScope(hostId: string, scopeId: string): void;
}

export interface DraftsHostRpc {
  list(draftIds: ReadonlySet<string> | null): Promise<DraftsListResponseV22>;
  /**
   * The person's cloud drafts for this computer, wherever its drafts are kept.
   * `null` without a pool.
   */
  listCloud(held: HeldCloudDrafts): Promise<DraftsListForHostResponse> | null;
  upsert(
    write: DraftWrite,
    signal: AbortSignal,
    supersedesRevision: number | null,
    checkedStoreId: string | null,
  ): Promise<DraftsUpsertResponse>;
  deleteChecked?: (
    command: CheckedDraftCommand,
    signal: AbortSignal,
  ) => Promise<CheckedDeleteResult>;
  delete(draftId: string, signal: AbortSignal): Promise<DraftsDeleteResponse>;
  retract(draftId: string, signal: AbortSignal): Promise<DraftsRetractResponse>;
}

export interface DraftsStreamSubscribe {
  subscribeAtVersion?(
    method: "drafts.subscribe",
    version: { readonly major: 1; readonly minor: 0 },
    params: Record<string, never>,
  ): IStreamSession;
}

/** One failed save can be a passing fault, and is tried again a second later. */
const FAILING_AFTER_SAVES = 2;

/** `numberedBy` names the cloud when the drafts for `hostId` are kept there. */
export interface DraftMirrorSessionOptions extends DraftNumbering {
  readonly hostId: string;
  readonly rpc: DraftsHostRpc;
  readonly streamClient: DraftsStreamSubscribe;
  readonly sink: DraftMirrorSink;
  readonly timing: Partial<DraftMirrorTiming> | undefined;
  readonly now: (() => number) | undefined;
  readonly onListed?: () => void;
  readonly onStopped?: () => void;
  /** {@link DraftMirrorSession.failsToSave} is true of another draft. */
  readonly onSaveFailing?: () => void;
  /** The authenticated account this session was opened for, when known. */
  readonly sessionOwner?: string | null;
}

// The highest observed revision orders frames even when its install fails.
// A pending install belongs to the write lifetime that admitted it.
type HeldDraft = DraftHeldRevisionState & {
  competingLanding?: Extract<DraftDocument, { kind: "landing" }>;
  deleteWitness?: DraftDeleteWitness;
  unlistedStoreId?: string;
  readonly storeSeq?: number;
  uninstalled?: AbortSignal | "refused";
};

type PendingFlush = {
  readonly draftId: string;
  timer: TimerHandle | null;
  firstScheduledAt: number;
  retryCount: number;
};

/** One active write and at most one latest, not-yet-started snapshot. */
type CollectedWrite = DraftDirtyWrite & { readonly changed: Set<string> };
type PendingSend = {
  readonly landing: {
    readonly controller: AbortController;
    readonly deferred: PromiseWithResolvers<void>;
    sweep?: Promise<void>;
  } | null;
  promise: Promise<void>;
  highestGeneration: number;
  signal: AbortSignal;
  next: {
    readonly entry: CollectedWrite;
    readonly signal: AbortSignal;
  } | null;
};

/**
 * How a `drafts.delete` ended: `deleted` (the host removed its row),
 * `absent` (the host does not hold the row), `unsupported` (the host has no
 * drafts capability; nothing to delete), `failed` (closed or transport
 * error; retry later).
 */
export type DraftDeleteOutcome =
  | "deleted"
  | "absent"
  | "unsupported"
  | "failed";

/**
 * One host's live draft mirror: `drafts.list` snapshot + `drafts.subscribe`
 * frames, debounced upsert, delete. Unreachable / `E_HOST_UNSUPPORTED` leaves
 * the sink's local persist as the source of truth.
 */
function deletePressEnded(press: WritePress | null): boolean {
  return press !== null && writePressEnded(press);
}

export class DraftMirrorSession {
  readonly hostId: string;
  private readonly numbering: DraftNumbering;
  private readonly rpc: DraftsHostRpc;
  private readonly streamClient: DraftsStreamSubscribe;
  private readonly sink: DraftMirrorSink;
  private readonly timing: DraftMirrorTiming;
  private readonly now: () => number;

  /**
   * Per-draft send worker. Two `upsertDirty` runs can overlap (a debounce
   * timer firing while a `flush` is awaiting `collectDirtyWrites`), and the
   * request coordinator keys its FIFO queue by the FULL params - so two
   * writes for the same draft carry different params and land in different
   * queues. The host applies an upsert as a whole-document LWW, so an older
   * body reaching it last wins. Ordering therefore has to be owned here.
   *
   * Waiting snapshots are replaced, not appended: slow image uploads must
   * not turn every keystroke into a queued whole-document write.
   * The entry lives only while a send for that draft is outstanding, so no
   * generation bookkeeping survives a drained chain - a store that later
   * restarts its own generation counter (a re-created row) is unaffected.
   */
  private readonly sendChain = new Map<string, PendingSend>();
  private readonly deleteChain = new Map<
    string,
    {
      readonly operation: "delete" | "retract";
      readonly selection: PendingSubmittedDraftDelete | null;
      readonly promise: Promise<DraftDeleteOutcome>;
    }
  >();
  private readonly retiredDraftIds = new Set<string>();
  /**
   * Retired by `discardOnHostOutcome`: sent again only at the revision this
   * device last held (0 until known from an installed or confirmed save).
   */
  private readonly discardedDraftRevisions = new Map<string, number>();

  private snapshotSeq = 0;
  private listedStoreId: string | null = null;

  private listedOwnComposer(listed: DraftsListResponseV22, draftId: string) {
    const rows = listed.drafts.filter((row) => row.draftId === draftId);
    const row = rows[0];
    if (
      rows.length !== 1 ||
      row.kind !== "chat-composer" ||
      row.origin !== "own" ||
      row.ownerHostId !== this.hostId ||
      row.revision <= 0 ||
      listed.tombstones.some(
        (t) => t.draftId === draftId && t.revision >= row.revision,
      )
    )
      return null;
    return row;
  }

  listedDeleteWitness(
    draftId: string,
    revision: number,
  ): DraftDeleteSelection | null {
    const held = this.held.get(draftId);
    const storeId = this.listedStoreId;
    if (
      !storeId ||
      revision <= 0 ||
      held?.kind !== "row" ||
      held.revision !== revision ||
      held.uninstalled !== undefined ||
      !this.applyIsCurrent() ||
      !canCheckDraftDelete(this.hostId, draftId)
    )
      return null;
    const current = () =>
      this.applyIsCurrent() &&
      this.held.get(draftId) === held &&
      this.listedStoreId === storeId &&
      !this.writeIsRetired(draftId);
    const proof = held.deleteWitness;
    if (proof)
      return proof.expectedRevision === revision &&
        proof.storeId === storeId &&
        draftOwnerLifetimeCurrent(proof.lifetime)
        ? { ...proof, current }
        : null;
    if (held.unlistedStoreId !== storeId) return null;
    const lifetime = captureDraftOwnerLifetime();
    if (!lifetime || lifetime.owner !== this.sessionOwner) return null;
    // An ACK or a frame proves a revision but carries no store identity.
    // Read once on the press. Never refresh the editor into a different selection.
    return {
      verify: async () => {
        const valid = () =>
          current() &&
          draftOwnerLifetimeCurrent(lifetime) &&
          !this.sink.isDirty(draftId) &&
          canCheckDraftDelete(this.hostId, draftId);
        if (!valid()) return null;
        try {
          const listed = await this.rpc.list(new Set([draftId]));
          if (
            !valid() ||
            listed.storeId !== storeId ||
            (held.storeSeq !== undefined &&
              listed.snapshotSeq < held.storeSeq) ||
            this.listedOwnComposer(listed, draftId)?.revision !== revision
          )
            return null;
          const witness = {
            lifetime,
            storeId,
            draftId,
            hostId: this.hostId,
            expectedRevision: revision,
          };
          held.deleteWitness = witness;
          this.onListed?.();
          return valid() ? { ...witness, current } : null;
        } catch {
          return null;
        }
      },
    };
  }
  private listedScopeId: string | null = null;
  private readonly held = new Map<string, HeldDraft>();
  /** The revision each draft's last save from here got. */
  private readonly savedHere = new Map<string, number>();
  /** The revision the stream last named for a draft while it had unsaved edits. */
  private readonly seenWhileUnsaved = new Map<string, number>();
  /** Since when a gone page's text has been the same here. */
  private readonly standsStill = new Map<
    string,
    { readonly generation: number; readonly since: number }
  >();
  // A revision alone never authorizes writing over a document we haven't shown.
  private readonly waitingComposers = new Map<
    string,
    DraftDocument | DraftListTombstone
  >();
  private readonly checkedComposers = new Set<string>();
  private savesDuringComputerList: Set<string> | null = null;
  private readonly unavailableComposers = new Set<string>();
  /** An unanswered save may be the next row we read back from this store. */
  private readonly unansweredComposers = new Map<
    string,
    {
      readonly generation: number;
      /** As it was sent: a join has the computer's text in it. */
      readonly write: ComposerWrite;
      /** The box's own text in that join. */
      readonly joinedFrom: JsonContent | null;
    }
  >();

  private readonly composerSaves = new Map<
    string,
    (acceptedRevision: number | null) => void
  >();

  composerClosed(draftId: string): void {
    this.composerSaves.get(draftId)?.(null);
    this.composerSaves.delete(draftId);
  }

  composerOpened(draftId: string): void {
    this.checkedComposers.delete(draftId);
    if (
      (this.waitingComposers.has(draftId) ||
        this.sink.shareComposerEdits?.(draftId)) &&
      this.sink.isDirty(draftId)
    )
      this.noteDirty(draftId);
  }

  private keepComposer(row: DraftDocument | DraftListTombstone): void {
    if ("kind" in row && row.kind !== "chat-composer") return;
    if (row.revision > (this.waitingComposers.get(row.draftId)?.revision ?? 0))
      this.waitingComposers.set(row.draftId, row);
  }

  /** Highest revision installed or saved here, never an unseen listed row. */
  private readonly installedRevisions = new Map<string, number>();
  /** Drafts whose `hostRevision` was bumped on a conflict without installing. */
  private readonly rebasedDraftIds = new Set<string>();
  private readonly pending = new Map<string, PendingFlush>();
  private streamSession: IStreamSession | null = null;
  private readonly landingInstalls = new AbortController();
  private closed = false;
  /** See `start()`: the account this session was established for. */
  private sessionOwner: string | null = null;
  private readonly explicitSessionOwner: string | null | undefined;
  private capabilityMissing = false;
  /** See {@link hasStopped}. */
  private stopped = false;
  private readonly onListed: (() => void) | undefined;
  private readonly onStopped: (() => void) | undefined;
  private readonly onSaveFailing: (() => void) | undefined;
  /** By draft, its saves that failed since the last one that did not. */
  private readonly failedSaves = new Map<string, number>();
  /** Ids saved or deleted since the running cloud listing began. */
  private touchedSinceListing: Set<string> | null = null;
  /** Targets reported gone since the running cloud listing began. */
  private goneTargetsSinceListing: Array<
    (target: DraftTarget) => boolean
  > | null = null;
  /** The last listing held a draft whose place another one takes here. */
  private refusedListedDraft = false;
  /** What the last cloud listing sent, also where this device holds another. */
  private listedTargets: ReadonlyMap<string, DraftTarget> = new Map();
  /** The content of a draft that the cloud refuses, by its generation. */
  private readonly invalidGenerations = new Map<string, number>();
  private listingRetry: TimerHandle | null = null;
  private listingFailures = 0;
  private bootGeneration = 0;
  private bootPromise: Promise<void> | null = null;
  private sawSubscribeOpen = false;
  private resumeOnClear: (() => void) | null = null;

  private readonly unsubscribeClear = subscribeDraftsClear(() => {
    this.clearAllTimers();
    this.waitingComposers.clear();
    this.checkedComposers.clear();
    this.unansweredComposers.clear();
    this.unavailableComposers.clear();
    for (const pending of this.sendChain.values()) pending.next = null;
    if (this.streamSession !== null) {
      this.sawSubscribeOpen = false;
      this.openSubscribe();
    }
  });

  constructor(options: DraftMirrorSessionOptions) {
    this.hostId = options.hostId;
    this.numbering = { numberedBy: options.numberedBy };
    if (this.keptInCloud()) this.listedStoreId = CLOUD_DRAFT_STORE_ID;
    this.rpc = options.rpc;
    this.streamClient = options.streamClient;
    this.sink = options.sink;
    this.timing = {
      ...DEFAULT_DRAFT_MIRROR_TIMING,
      ...(options.timing ?? {}),
    };
    this.now = options.now ?? Date.now;
    this.onListed = options.onListed;
    this.onStopped = options.onStopped;
    this.onSaveFailing = options.onSaveFailing;
    this.explicitSessionOwner = options.sessionOwner;
    this.sessionOwner =
      this.explicitSessionOwner !== undefined
        ? this.explicitSessionOwner
        : currentDraftBlobOwnerId();
  }

  start(): void {
    // The ACCOUNT this session belongs to, for its whole life.
    //
    // A stream established under A keeps delivering after a switch or a
    // sign-out, because closing it is passive cleanup and cleanup is
    // asynchronous. Every frame handler that asks "who holds the window now?"
    // gets the answer B, and installs A's private text under B with each check
    // agreeing. A session cannot be told whose it is by its own frames; it
    // knows because it was started by someone.
    this.sessionOwner =
      this.explicitSessionOwner !== undefined
        ? this.explicitSessionOwner
        : currentDraftBlobOwnerId();
    if (this.sessionOwnerChanged()) {
      this.close();
      return;
    }
    void this.bootstrap("normal");
  }

  /** A read gate reopened while the session could have consumed a listing. */
  async refresh(): Promise<void> {
    const boot = this.bootPromise;
    if (boot !== null) await boot;
    if (this.isAbandoned() || this.sessionOwnerChanged()) return;
    await this.bootstrap("normal");
  }

  /**
   * Has the account this session was started for gone away? Frames delivered
   * after that are A's, whoever holds the window now.
   */
  private sessionOwnerChanged(): boolean {
    return currentDraftBlobOwnerId() !== this.sessionOwner;
  }

  private readonly applyIsCurrent = (): boolean =>
    !this.isAbandoned() && !this.sessionOwnerChanged();

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.landingInstalls.abort();
    for (const id of this.composerSaves.keys()) this.composerClosed(id);
    this.unsubscribeClear();
    this.resumeOnClear?.();
    // Fence the blob memo too, not just the bootstrap generation. An upload
    // already on the wire when this mirror closes can be acknowledged
    // afterwards, and without this that late ACK re-confirmed a digest for a
    // connection that no longer exists - leaving the send gate confident about
    // bytes on a host this client has stopped talking to. Losing host
    // readiness closes the mirror without any later acquisition, so relying on
    // the next acquire to clear it left that whole lifetime unfenced.
    // The cloud goes on holding what it confirmed, for other sessions too.
    if (!this.keptInCloud()) forgetConfirmedDraftBlobs(this.hostId);
    this.bootGeneration += 1;
    this.clearAllTimers();
    this.clearListingRetry();
    this.sendChain.clear();
    this.closeSubscribe();
  }

  /**
   * Nothing here converges with the host without a new session: the host lacks
   * the methods, ended the stream, or failed the listing before it.
   */
  hasStopped(): boolean {
    return this.stopped;
  }

  /** The host is reached, and still does not take what is typed in `draftId`. */
  failsToSave(draftId: string): boolean {
    return (
      this.stopped ||
      (this.failedSaves.get(draftId) ?? 0) >= FAILING_AFTER_SAVES
    );
  }

  private noteFailedSave(draftId: string): void {
    const failures = (this.failedSaves.get(draftId) ?? 0) + 1;
    this.failedSaves.set(draftId, failures);
    if (failures === FAILING_AFTER_SAVES) this.onSaveFailing?.();
  }

  private markStopped(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.onStopped?.();
  }

  /**
   * Runs at each edit, so it reads only what this window holds: on the desktop
   * `writeIsRetired` blocks on the main process. The save asks that itself.
   * A held delete receipt counts here: it can settle before the save, which
   * would then put the deleted draft back.
   */
  noteDirty(draftId: string): void {
    if (
      this.isAbandoned() ||
      this.retiredDraftIds.has(draftId) ||
      this.sink.composerReceipt?.(draftId)
    )
      return;
    this.schedule(draftId);
  }

  private keptInCloud(): boolean {
    return this.numbering.numberedBy === "cloud";
  }

  /** Cloud drafts listed with their content, held here or not. */
  listedDraftsFor(
    includes: (target: DraftTarget) => boolean,
  ): readonly string[] {
    return [...this.listedTargets].flatMap(([draftId, target]) =>
      includes(target) ? [draftId] : [],
    );
  }

  /**
   * Records targets that became gone while a cloud listing is in flight, so
   * matching rows that arrive with that listing are deleted instead of
   * installed.
   */
  noteTargetsGone(includes: (target: DraftTarget) => boolean): void {
    this.goneTargetsSinceListing?.push(includes);
  }

  /** Capture writes a host may still apply before close clears the chain. */
  pendingWrites(): readonly (readonly [string, Promise<void>])[] {
    return [...this.sendChain].map(([id, pending]) => [id, pending.promise]);
  }

  /** A delivered id cannot queue new writes. Let a dispatched upsert finish. */
  async drainWrites(draftIds: readonly string[]): Promise<void> {
    const writes = draftIds.flatMap((id) => {
      const pending = this.sendChain.get(id);
      // A delivered Send can itself be waiting for this drain. Cancel
      // editor waits only, leaving any dispatched write in the chain.
      if (pending?.landing && this.writeIsRetired(id))
        pending.landing.controller.abort();
      return pending === undefined ? [] : [pending.promise];
    });
    await Promise.all(writes);
  }

  async flush(draftIds: ReadonlyArray<string> | null): Promise<void> {
    if (this.closed || this.capabilityMissing) return;
    const signal = draftMirrorWriteSignal();
    const ids = draftIds === null ? [...this.pending.keys()] : [...draftIds];
    for (const draftId of ids) {
      this.clearTimer(draftId);
    }
    await this.upsertDirty(ids, signal);
    // Host treats `draftIds: []` as "publish every dirty draft". Never send
    // that sentinel from a client with nothing pending (the host half is being
    // made a no-op too; both sides stay defensive).
    if (!draftMirrorWriteIsCurrent(signal) || ids.length === 0) return;
    // Asked after the save: a draft can be sent while its images upload.
    const saved = ids.filter(
      (id) => pendingPhoneDraftWrite(id) === null && !this.writeIsRetired(id),
    );
    if (saved.length) this.sendFlushFrame(saved, signal);
  }

  /**
   * Personal drafts-scope id from the last `drafts.list` or a later
   * advisory `kind: "scope"` frame. `null` when the host omitted it
   * (old host / free-tier / publication not ready / never resolved).
   */
  cloudScopeId(): string | null {
    return this.listedScopeId;
  }

  /**
   * Stash entries are immutable: upsert once, never edit.
   * A second call for an id already held as a live row is a no-op.
   */
  async publishImmutable(write: DraftWrite): Promise<void> {
    if (this.isAbandoned()) return;
    const held = this.held.get(write.draftId);
    if (held !== undefined && held.kind === "row") return;
    const signal = draftMirrorWriteSignal();
    try {
      const prepared = await this.sink.prepareWrite(this.hostId, write, signal);
      if (!draftMirrorWriteIsCurrent(signal)) return;
      const response = await this.rpc.upsert(prepared, signal, null, null);
      signal.throwIfAborted();
      this.held.set(response.draft.draftId, {
        kind: "row",
        revision: response.draft.revision,
      });
      if (!this.applyIsCurrent()) return;
      await this.sink.applyUpsert(
        response.draft,
        this.applyIsCurrent,
        this.sessionOwner,
        null,
      );
      if (!this.applyIsCurrent()) return;
      this.sink.rememberSynced(
        response.draft.draftId,
        response.draft.revision,
        Number.POSITIVE_INFINITY,
        response.draft.ownerHostId,
      );
    } catch (error: unknown) {
      if (!draftMirrorWriteIsCurrent(signal)) return;
      if (isDraftsCapabilityMissing(error)) {
        this.markUnsupported();
        return;
      }
      appLogger.warn("[draft-mirror] immutable drafts.upsert failed", {
        error: describeLogError(error),
      });
    }
  }

  /**
   * @returns `true` when the host answered (including `deleted: false`)
   * or the method is unsupported — the caller may drop its binding.
   * `false` on closed/transport failure: keep the binding so a retry
   * can still find the row.
   */
  async deleteOnHost(draftId: string): Promise<boolean> {
    return (await this.deleteOnHostOutcome(draftId, null)) !== "failed";
  }

  /**
   * `deleteOnHost` with the host's answer kept apart: `absent` (the host
   * does not hold the row) is "done" for the send; the sink decides what
   * it means for the receipt.
   */
  async deleteOnHostOutcome(
    draftId: string,
    press: WritePress | null,
  ): Promise<DraftDeleteOutcome> {
    this.discardedDraftRevisions.delete(draftId);
    const selection =
      press === null ? (this.sink.composerReceipt?.(draftId) ?? null) : null;
    return this.removeOnHost(draftId, "delete", selection, () =>
      this.runDeleteOnHost(draftId, null, press, selection),
    );
  }

  /**
   * For answers the person cleared: deleted only at the revision this device
   * last held, so that answers another device saved since are kept.
   */
  discardOnHostOutcome(
    draftId: string,
    stored:
      | (DraftNumbering & {
          readonly hostRevision: number;
          readonly installedHostRevision?: number | undefined;
        })
      | null,
  ): Promise<DraftDeleteOutcome> {
    if (this.keptInCloud()) {
      const storedRevision =
        stored !== null &&
        sameDraftNumbering(stored, this.numbering) &&
        !this.rebasedDraftIds.has(draftId)
          ? (stored.installedHostRevision ?? stored.hostRevision)
          : 0;
      const knownRevision = Math.max(
        this.discardedDraftRevisions.get(draftId) ?? 0,
        this.installedRevisions.get(draftId) ?? 0,
        storedRevision,
      );
      this.discardedDraftRevisions.set(draftId, knownRevision);
    }
    return this.removeOnHost(draftId, "delete", null, () =>
      this.runDiscardOnHost(draftId),
    );
  }

  private async runDiscardOnHost(draftId: string): Promise<DraftDeleteOutcome> {
    const signal = draftMirrorWriteSignal();
    await this.sendChain.get(draftId)?.promise;
    if (!draftMirrorWriteIsCurrent(signal) || this.closed) return "failed";
    if (this.capabilityMissing) return "unsupported";
    const storeId = this.listedStoreId;
    if (
      !this.keptInCloud() ||
      storeId === null ||
      !this.rpc.deleteChecked ||
      !canCheckDraftDelete(this.hostId, draftId)
    )
      return this.sendHostDelete(draftId, signal, null);
    const expectedRevision = this.expectedDiscardRevision(draftId);
    if (expectedRevision === 0) {
      // Never installed or confirmed here: do not delete an unseen revision.
      // Un-retire so a later listing installs it if it did land in the cloud,
      // letting a later Clear delete it at that installed revision.
      this.retiredDraftIds.delete(draftId);
      this.discardedDraftRevisions.delete(draftId);
      return "absent";
    }
    this.discardedDraftRevisions.set(draftId, expectedRevision);
    const result = await this.rpc.deleteChecked(
      {
        storeId,
        hostId: this.hostId,
        draftId,
        expectedRevision,
        operationId: crypto.randomUUID(),
      },
      signal,
    );
    if (!draftMirrorWriteIsCurrent(signal)) return "failed";
    if (result === "conflict") {
      // Saved elsewhere since: it stays, and comes back here with a listing.
      this.retiredDraftIds.delete(draftId);
      this.discardedDraftRevisions.delete(draftId);
      return "failed";
    }
    if (result !== "deleted") return "failed";
    this.discardedDraftRevisions.delete(draftId);
    this.forgetDraftRevisionState(draftId);
    this.held.set(draftId, {
      kind: "tombstone",
      revision: expectedRevision + 1,
      storeSeq: this.snapshotSeq,
    });
    this.sink.rememberSynced(draftId, 0, Number.POSITIVE_INFINITY, null);
    return "deleted";
  }

  /** A desktop delivery belongs to the account that sent it. */
  deleteDeliveredOnHost(
    draftId: string,
    accountId: string,
    retract: boolean,
  ): Promise<DraftDeleteOutcome> {
    if (this.sessionOwner !== accountId || this.sessionOwnerChanged())
      return Promise.resolve("failed");
    return this.removeOnHost(
      draftId,
      retract ? "retract" : "delete",
      null,
      () =>
        retract
          ? this.runRetractOnHost(draftId, accountId, null)
          : this.runDeleteOnHost(draftId, accountId, null, null),
    );
  }

  /**
   * `drafts.retract` of a cloud row this host does not own, on the user's
   * authority, with the same chaining as a delete (the id is retired for
   * this session, and the request queues behind an in-flight upsert of the
   * same id). `retracted: false` is `absent` - the row was already gone.
   * A host without the method answers `unsupported` for THIS request only:
   * the drafts capability itself is intact, so the session stays up.
   */
  async retractOnHostOutcome(draftId: string): Promise<DraftDeleteOutcome> {
    const selection = this.sink.composerReceipt?.(draftId) ?? null;
    return this.removeOnHost(draftId, "retract", selection, () =>
      this.runRetractOnHost(draftId, null, selection),
    );
  }

  private removeOnHost(
    draftId: string,
    operation: "delete" | "retract",
    selection: PendingSubmittedDraftDelete | null,
    run: () => Promise<DraftDeleteOutcome>,
  ): Promise<DraftDeleteOutcome> {
    if (
      selection &&
      (selection.hostId !== this.hostId ||
        selection.retract !== (operation === "retract"))
    )
      return Promise.resolve("failed");
    const outstanding = this.deleteChain.get(draftId);
    // Landing deletes and cloud retractions have independent obligations.
    // Only composer receipts serialize a replacement across both kinds.
    if (
      outstanding &&
      (outstanding.operation === operation ||
        selection ||
        outstanding.selection)
    ) {
      if (
        outstanding.operation === operation &&
        outstanding.selection === selection
      )
        return outstanding.promise;
      if (selection === null || selection === outstanding.selection)
        return Promise.resolve("failed");
      // A replacement owns a distinct receipt. Join any intervening drive
      // of that same selection, but never dispatch for a stale caller.
      const signal = draftMirrorWriteSignal();
      const resume = (): Promise<DraftDeleteOutcome> => {
        if (
          !this.isCurrentWrite(signal) ||
          this.sink.composerReceipt?.(draftId) !== selection
        )
          return Promise.resolve("failed");
        return this.removeOnHost(draftId, operation, selection, run);
      };
      return outstanding.promise.then(resume, resume);
    }
    // Another tab may release a conflicting checked selection. Its durable
    // receipt and retirement, read through isDeletePending, control this
    // line. Only unconditional deletes retire it for the session.
    if (!selection?.checked) this.retiredDraftIds.add(draftId);
    this.touchedSinceListing?.add(draftId);
    this.cancelPendingWrite(draftId);
    const removing = run();
    const entry = { operation, selection, promise: removing };
    const release = (): void => {
      if (this.deleteChain.get(draftId) === entry) {
        this.deleteChain.delete(draftId);
      }
    };
    this.deleteChain.set(draftId, entry);
    void removing.then((outcome) => {
      if (outcome === "failed") {
        release();
      } else {
        queueMicrotask(release);
        // Another listed draft may have waited for this one's place.
        if (this.refusedListedDraft) void this.refresh();
      }
    }, release);
    return removing;
  }

  private async runRetractOnHost(
    draftId: string,
    deliveryAccountId: string | null,
    selection: PendingSubmittedDraftDelete | null,
  ): Promise<DraftDeleteOutcome> {
    const signal = draftMirrorWriteSignal();
    this.clearTimer(draftId);
    await this.sendChain.get(draftId)?.promise;
    if (
      !draftMirrorWriteIsCurrent(signal) ||
      this.closed ||
      (deliveryAccountId !== null && this.sessionOwnerChanged()) ||
      (deliveryAccountId === null &&
        (this.sink.composerReceipt?.(draftId) ?? null) !== selection)
    )
      return "failed";
    if (this.capabilityMissing) return "unsupported";
    try {
      const response = await this.rpc.retract(draftId, signal);
      if (!draftMirrorWriteIsCurrent(signal)) return "failed";
      return response.retracted ? "deleted" : "absent";
    } catch (error: unknown) {
      if (!draftMirrorWriteIsCurrent(signal)) return "failed";
      if (isDraftsCapabilityMissing(error)) return "unsupported";
      appLogger.warn("[draft-mirror] drafts.retract failed", {
        error: describeLogError(error),
      });
      return "failed";
    }
  }

  private async runDeleteOnHost(
    draftId: string,
    deliveryAccountId: string | null,
    press: WritePress | null,
    selection: PendingSubmittedDraftDelete | null,
  ): Promise<DraftDeleteOutcome> {
    const signal = draftMirrorWriteSignal();
    this.clearTimer(draftId);
    const pendingDelete = deliveryAccountId === null && press === null;
    const stillSelected = () =>
      (this.sink.composerReceipt?.(draftId) ?? null) === selection;
    // An upsert may already have passed its send-time fence. Serialize the
    // tombstone behind it so the host can never observe create-after-delete.
    await this.sendChain.get(draftId)?.promise;
    if (
      !draftMirrorWriteIsCurrent(signal) ||
      this.closed ||
      deletePressEnded(press) ||
      (pendingDelete && !stillSelected()) ||
      (deliveryAccountId !== null && this.sessionOwnerChanged())
    )
      return "failed";
    if (this.capabilityMissing) return "unsupported";
    if (pendingDelete && this.sink.dispatchPendingDelete) {
      const outcome = await this.sink.dispatchPendingDelete(
        draftId,
        this.hostId,
        () => this.isCurrentWrite(signal) && stillSelected(),
        {
          send: () => this.sendHostDelete(draftId, signal, null),
          sendChecked: (command) => this.sendSelectedDelete(command, signal),
        },
      );
      if (outcome !== "conflict") return outcome;
      if (selection?.checked)
        await this.reconcileConflict(
          selection.checked,
          this.listedStoreId,
          signal,
        );
      return "failed";
    }
    return this.sendHostDelete(draftId, signal, press);
  }

  private async sendSelectedDelete(
    command: CheckedDraftCommand,
    signal: AbortSignal,
  ): Promise<CheckedDeleteResult> {
    const storeId = this.listedStoreId;
    if (!storeId || this.hostId !== command.hostId || !this.rpc.deleteChecked)
      return "failed";
    if (storeId === command.storeId)
      return this.rpc.deleteChecked(command, signal);

    // The operation belongs to the previous store. Confirm the replacement
    // before releasing the selection, without sending it to the new store.
    const scope = this.listedScopeId;
    if (!canCheckDraftDelete(this.hostId, command.draftId)) return "failed";
    try {
      const listed = await this.rpc.list(new Set([command.draftId]));
      return this.isCurrentWrite(signal) &&
        this.listedStoreId === storeId &&
        listed.storeId === storeId &&
        this.listedScopeId === scope &&
        (listed.scopeId ?? null) === scope &&
        listed.snapshotSeq >= this.snapshotSeq
        ? { replacementStoreId: storeId }
        : "failed";
    } catch {
      return "failed";
    }
  }

  // The newer host frame may already have arrived while the receipt
  // fenced its install. A conflict does not cause another stream event.
  private async reconcileConflict(
    command: CheckedDraftCommand,
    storeId: string | null,
    signal: AbortSignal,
  ): Promise<void> {
    const { draftId, expectedRevision } = command;
    if ((await pendingPhoneDraftWrite(draftId)) === false) return;
    const prior = this.held.get(draftId);
    const current = () =>
      storeId !== null &&
      this.isCurrentWrite(signal) &&
      this.listedStoreId === storeId &&
      this.held.get(draftId) === prior &&
      !this.writeIsRetired(draftId) &&
      !this.sink.isDirty(draftId);
    if (!current()) return;
    try {
      const listed = await this.rpc.list(new Set([draftId]));
      if (
        !current() ||
        listed.storeId !== storeId ||
        listed.snapshotSeq < (prior?.storeSeq ?? this.snapshotSeq)
      )
        return;
      const replaced = storeId !== command.storeId;
      const floor = Math.max(
        replaced ? 1 : expectedRevision + 1,
        this.revisionOfHeld(draftId),
      );
      const row = this.listedOwnComposer(listed, draftId);
      if (row) {
        if (row.revision >= floor)
          await this.applyStreamUpsert(row, listed.snapshotSeq, signal);
        return;
      }
      // A prior delete frame advanced the session frontier while the
      // selected composer was hidden. Its equal tombstone can now clear
      // the restored row, without crediting our rejected command.
      const deleted = listed.tombstones.find((t) => t.draftId === draftId);
      if (
        deleted &&
        deleted.revision >= floor &&
        !listed.drafts.some((d) => d.draftId === draftId)
      )
        this.applyTombstone(deleted, listed.snapshotSeq);
    } catch (error: unknown) {
      appLogger.warn("[draft-mirror] conflict refresh failed", {
        error: describeLogError(error),
      });
    }
  }

  private async sendHostDelete(
    draftId: string,
    signal: AbortSignal,
    press: WritePress | null,
  ): Promise<DraftDeleteOutcome> {
    try {
      const response = await (press === null
        ? this.rpc.delete(draftId, signal)
        : sendOnPress(press, "drafts.delete", null, () =>
            this.rpc.delete(draftId, signal),
          ));
      if (!draftMirrorWriteIsCurrent(signal) || deletePressEnded(press))
        return "failed";
      if (!response.deleted) return "absent";
      this.discardedDraftRevisions.delete(draftId);
      this.forgetDraftRevisionState(draftId);
      this.held.set(draftId, {
        kind: "tombstone",
        revision: this.revisionOfHeld(draftId) + 1,
        storeSeq: this.snapshotSeq,
      });
      this.sink.rememberSynced(draftId, 0, Number.POSITIVE_INFINITY, null);
      return "deleted";
    } catch (error: unknown) {
      if (!draftMirrorWriteIsCurrent(signal)) return "failed";
      if (isDraftDeleteAbsent(error)) return "absent";
      if (isDraftsCapabilityMissing(error)) {
        this.markUnsupported();
        return "unsupported";
      }
      appLogger.warn("[draft-mirror] drafts.delete failed", {
        error: describeLogError(error),
      });
      return "failed";
    }
  }

  private snapshotInvalidated = false;

  private async bootstrap(reason: "normal" | "store-change"): Promise<void> {
    if (this.bootPromise !== null) return this.bootPromise;
    this.resumeOnClear?.();
    this.resumeOnClear = null;
    // A genuinely new bootstrap - not one joining the in-flight promise above -
    // starts a new conversation with this host, so every verdict the previous
    // one collected about it is now unproven. Placed after the dedupe so a
    // joined caller does not invalidate the confirmations the bootstrap it
    // joined is still gathering.
    // `forgetBlobUnsupportedHost` is the whole blob-side reset (confirmations,
    // the withholds-the-methods flag, and the per-hash unbridgeable formats),
    // and the cloud-payload memo is its sibling for the read this host pipes.
    // Acquisition already calls both on exactly this reasoning - "a new session
    // is a new host connection, and a host that upgraded mid-lifetime must not
    // stay short-circuited" - and this is the path acquisition does not cover:
    // the reconnect handler re-lists without re-acquiring, which is both when a
    // restarted host has silently LOST its blob store and when it has come back
    // on a build that GAINED the methods. Being wrong here costs one refused
    // RPC per reconnect; not clearing costs a draft whose images can never be
    // fetched until the tile hierarchy unmounts.
    if (!this.keptInCloud()) {
      forgetBlobUnsupportedHost(this.hostId);
      forgetCloudDraftPayloadUnsupportedHost(this.hostId);
    }
    this.clearListingRetry();
    const generation = this.bootGeneration;
    const signal = draftMirrorWriteSignal();
    this.snapshotInvalidated = false;
    this.bootPromise = this.runBootstrap(generation, signal)
      .finally(() => {
        if (this.bootGeneration !== generation) return;
        this.bootPromise = null;
        if (!this.stopped && !draftMirrorWriteIsCurrent(signal))
          this.resumeInterruptedBootstrap();
      })
      .then(async () => {
        // A reconnect can join a listing from the previous store. Recover
        // once after releasing its promise, even if no further open arrives.
        if (
          this.bootGeneration === generation &&
          reason === "normal" &&
          this.snapshotInvalidated &&
          !this.stopped &&
          this.isCurrentWrite(signal)
        )
          await this.bootstrap("store-change");
      });
    return this.bootPromise;
  }

  // Clear can interrupt either the initial list or a reconnect listing.
  // During the storage sweep, wait for the owner view instead of polling.
  private resumeInterruptedBootstrap(): void {
    if (this.isAbandoned() || this.sessionOwnerChanged()) return;
    if (!draftMirrorWriteIsCurrent(draftMirrorWriteSignal())) {
      this.resumeOnClear ??= subscribeDraftOwnerLifetime(() =>
        this.resumeInterruptedBootstrap(),
      );
      return;
    }
    if (currentDraftOwner() === this.sessionOwner)
      void this.bootstrap("normal");
  }

  private beginSnapshot(listed: DraftsListResponseV22): void {
    this.snapshotSeq = listed.snapshotSeq;
    const storeId = listed.storeId ?? null;
    // Sequence numbers only order events within one physical store.
    if (storeId !== this.listedStoreId) this.forgetStore();
    this.listedStoreId = storeId;
    this.listedScopeId = listed.scopeId ?? null;
    // A reconnect keeps the stream live while the snapshot travels.
    for (const [id, held] of this.held) {
      if (held.storeSeq === undefined || held.storeSeq <= listed.snapshotSeq)
        this.held.delete(id);
    }
  }

  /** Another physical store numbers its rows anew. */
  private forgetStore(): void {
    // The replacement store may have reused the same revision number.
    // Only a fresh listing or a create check can give this edit a new base.
    if (this.listedStoreId !== null && !this.keptInCloud()) {
      for (const { draftId, replica } of this.sink.heldDraftsForHost(
        this.hostId,
      )) {
        if (!replica && composerDraftIsDirty(draftId))
          this.unavailableComposers.add(draftId);
      }
    }
    this.unansweredComposers.clear();
    for (const draftId of this.unavailableComposers) {
      if (this.sink.isDirty(draftId) && !this.writeIsRetired(draftId))
        this.countFrom(draftId, 0);
    }
    this.unavailableComposers.clear();
    this.held.clear();
    this.savedHere.clear();
    this.standsStill.clear();
    this.savesDuringComputerList?.clear();
    this.seenWhileUnsaved.clear();
    this.waitingComposers.clear();
    this.checkedComposers.clear();
    this.installedRevisions.clear();
    this.rebasedDraftIds.clear();
  }

  private expectedDiscardRevision(draftId: string): number {
    return Math.max(
      this.discardedDraftRevisions.get(draftId) ?? 0,
      this.installedRevisions.get(draftId) ?? 0,
    );
  }

  private rememberInstalledRevision(draftId: string, revision: number): void {
    if (revision <= 0) return;
    this.rebasedDraftIds.delete(draftId);
    if (revision > (this.installedRevisions.get(draftId) ?? 0)) {
      this.installedRevisions.set(draftId, revision);
    }
  }

  private forgetDraftRevisionState(draftId: string): void {
    forgetLandingSave(draftId, this.hostId);
    this.installedRevisions.delete(draftId);
    this.rebasedDraftIds.delete(draftId);
  }

  private sameSnapshotStore(listed: DraftsListResponseV22): boolean {
    if ((listed.storeId ?? null) === this.listedStoreId) return true;
    this.forgetStore();
    this.snapshotSeq = 0;
    this.listedStoreId = listed.storeId ?? null;
    this.listedScopeId = null;
    this.snapshotInvalidated = true;
    return false;
  }

  private async openSnapshot(stillCurrent: () => boolean) {
    const heldAtStart = this.sink.heldDraftIds();
    const named =
      heldAtStart.size > DRAFTS_LIST_NAMED_IDS_MAX ? null : heldAtStart;

    let listed = await this.rpc.list(named);
    if (!stillCurrent()) return null;
    if (
      this.streamSession !== null &&
      (listed.storeId ?? null) !== this.listedStoreId
    ) {
      // Frames crossing a store change carry no store identity. Establish
      // the new sequence space, then list once more so a change already
      // delivered on the replacement stream cannot be lost in the reset.
      this.beginSnapshot(listed);
      listed = await this.rpc.list(named);
      if (!stillCurrent() || !this.sameSnapshotStore(listed)) return null;
    }
    this.beginSnapshot(listed);
    return { named, listed };
  }

  private async runBootstrap(
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    // The ACCOUNT this bootstrap belongs to, captured before the first await.
    //
    // Closing is how a sign-out or a user switch is SUPPOSED to reach this
    // session, and it does - eventually. The teardown is asynchronous, so
    // between the switch and the close this session is still open, still on its
    // original generation, and still applying rows: account A's drafts land in
    // account B's window with every existing guard answering "yes, carry on".
    // Neither `closed` nor the generation can see that, because the thing that
    // moved is neither.
    const bootOwner = this.sessionOwner;
    // A sibling can Clear without changing the signed-in account. Keep the
    // original grant through list, blob reads, installation and acknowledgement.
    const stillHeld = () =>
      generation === this.bootGeneration &&
      this.sessionOwner === bootOwner &&
      this.isOpenWrite(signal);
    const stillCurrent = () => stillHeld() && draftMirrorWriteIsCurrent(signal);
    const guards: ListingGuards = { stillHeld, stillCurrent };
    if (!stillCurrent()) return;
    try {
      if (this.keptInCloud())
        await this.runCloudListing(guards, bootOwner, signal);
      else {
        this.checkedComposers.clear();
        this.savesDuringComputerList = new Set();
        try {
          await this.runComputerListing(guards, bootOwner, signal);
        } finally {
          this.savesDuringComputerList = null;
        }
      }
    } catch (error: unknown) {
      if (!stillCurrent()) return;
      if (isDraftsCapabilityMissing(error)) {
        this.markUnsupported();
        return;
      }
      if (this.streamSession === null && !this.keptInCloud())
        this.markStopped();
      this.listingEnded(false);
      appLogger.warn("[draft-mirror] drafts.list failed; staying local", {
        error: describeLogError(error),
      });
    }
  }

  /** The computer's own drafts, and then the stream that keeps them current. */
  private async runComputerListing(
    guards: ListingGuards,
    bootOwner: string | null,
    signal: AbortSignal,
  ): Promise<void> {
    const { stillCurrent } = guards;
    const snapshot = await this.openSnapshot(stillCurrent);
    if (!snapshot || !stillCurrent()) return;
    const { listed, named } = snapshot;
    const listedIds = new Set<string>();
    this.countListedFrom(listed.drafts);
    if (
      !(await this.applyListedRows(listed.drafts, guards, bootOwner, listedIds))
    ) {
      return;
    }
    // AWAITING the loop is itself a suspension point, whatever the loop did.
    // Its own guard fires after each row's apply, so it cannot answer for the
    // hop this `await` opens on the way out - and that hop is the whole story
    // when the loop had nothing to await: an empty listing, or one whose rows
    // are all dirty, still yields here, and a close landing in that window
    // reached the tombstones and the absence sweep below.
    if (!stillCurrent()) return;
    const holding = this.sink.heldDraftIds();
    this.applyListedTombstones(
      listed.tombstones,
      listed.snapshotSeq,
      listedIds,
      holding,
    );
    if (
      !(await this.applyGainedTombstones({
        named,
        listedTombstones: listed.tombstones,
        holding,
        listedIds,
        stillCurrent,
      }))
    ) {
      return;
    }
    if (!(await this.applyRowsWithoutPlace(listed.drafts, guards, bootOwner))) {
      return;
    }
    // Even the no-gains path yields before the absence sweep.
    if (!stillCurrent()) return;
    const settled = await this.settleCloudDraftsHereLacks(
      listedIds,
      stillCurrent,
    );
    if (!stillCurrent()) return;
    // Absence from live rows is a mirror drop, not a content delete.
    // Tombstone ids and live subscribe frames received during bootstrap are
    // in `listedIds` so they are not also dropped.
    this.held.forEach((_, draftId) => listedIds.add(draftId));
    // A conflict copy can be saved while this snapshot is in flight.
    // Its acknowledgement has no stream sequence, so beginSnapshot can
    // discard its held entry. Absence here says nothing about that save.
    this.savesDuringComputerList?.forEach((id) => listedIds.add(id));
    this.sink.dropAbsentFromList(this.hostId, listedIds);
    // An identical local row can acquire or lose a deletion witness without a store edit.
    this.onListed?.();
    if (!stillCurrent()) return;
    this.savesDuringComputerList = null;
    this.listingEnded(settled);
    if (this.streamSession === null) {
      this.stopped = false;
      this.openSubscribe();
    }
    await this.retryPendingDeletes(signal);
    if (!stillCurrent()) return;
    await this.upsertDirty(null, signal);
  }

  /**
   * The person's cloud drafts for this computer. There is no stream, so each
   * listing stands alone, and what it leaves out is kept: the draft may have
   * been saved meanwhile, or could not be read. Only a tombstone removes one.
   */
  private async runCloudListing(
    guards: ListingGuards,
    bootOwner: string | null,
    signal: AbortSignal,
  ): Promise<void> {
    const { stillCurrent } = guards;
    const touched = new Set([
      ...this.sendChain.keys(),
      ...this.deleteChain.keys(),
    ]);
    this.touchedSinceListing = touched;
    const goneTargets: Array<(target: DraftTarget) => boolean> = [];
    this.goneTargetsSinceListing = goneTargets;
    try {
      const held = this.sink
        .heldDraftsForHost(this.hostId)
        .slice(0, DRAFTS_LIST_NAMED_IDS_MAX)
        .map((draft) => {
          let revision = 0;
          if (sameDraftNumbering(draft, this.numbering)) {
            revision = this.rebasedDraftIds.has(draft.draftId)
              ? (this.installedRevisions.get(draft.draftId) ?? 0)
              : (draft.installedHostRevision ?? draft.hostRevision);
          }
          return { draftId: draft.draftId, revision };
        });
      const listed = await this.rpc.listCloud(held);
      if (!stillCurrent()) return;
      if (listed === null) throw new Error("No pool to list cloud drafts from");
      const goneDraftIds = this.dropGoneListedDrafts(
        listed.drafts,
        goneTargets,
        touched,
      );
      this.listedScopeId = listed.scopeId;
      this.listedTargets = new Map(
        listed.drafts
          .filter(({ draftId }) => !goneDraftIds.has(draftId))
          .map(({ draftId, target }) => [draftId, target]),
      );
      const unchanged = new Set(listed.unchanged);
      for (const { draftId, revision } of held) {
        if (unchanged.has(draftId) && !touched.has(draftId))
          this.holdUnchangedRow(draftId, revision);
      }
      this.deleteAgain(
        [
          ...listed.unchanged,
          ...listed.drafts.map(({ draftId }) => draftId),
        ].filter((draftId) => !touched.has(draftId)),
      );
      const drafts = newestFirst(
        listed.drafts.filter(
          ({ draftId }) =>
            !touched.has(draftId) && !this.retiredDraftIds.has(draftId),
        ),
      );
      this.countListedFrom(drafts);
      const taken = new Set<string>();
      if (!(await this.applyListedRows(drafts, guards, bootOwner, taken)))
        return;
      if (!stillCurrent()) return;
      const tombstones = listed.tombstones.filter(
        ({ draftId }) => !touched.has(draftId),
      );
      this.applyListedTombstones(
        tombstones,
        this.snapshotSeq,
        taken,
        this.sink.heldDraftIds(),
      );
      if (
        !(await this.applyRowsWithoutPlace(drafts, guards, bootOwner)) ||
        !stillCurrent()
      )
        return;
      if (listed.complete)
        this.saveDraftsNumberedElsewhere(
          new Set([
            ...touched,
            ...unchanged,
            ...taken,
            ...tombstones.map(({ draftId }) => draftId),
          ]),
        );
      this.onListed?.();
      if (!stillCurrent()) return;
      this.listingEnded(listed.complete);
    } finally {
      if (this.touchedSinceListing === touched) this.touchedSinceListing = null;
      if (this.goneTargetsSinceListing === goneTargets) {
        this.goneTargetsSinceListing = null;
      }
    }
    await this.retryPendingDeletes(signal);
    if (!stillCurrent()) return;
    await this.upsertDirty(null, signal);
  }

  private dropGoneListedDrafts(
    drafts: readonly DraftDocument[],
    goneTargets: readonly ((target: DraftTarget) => boolean)[],
    touched: ReadonlySet<string>,
  ): ReadonlySet<string> {
    const goneDraftIds = new Set<string>();
    if (goneTargets.length === 0) return goneDraftIds;
    for (const { draftId, target } of drafts) {
      if (!goneTargets.some((includes) => includes(target))) continue;
      goneDraftIds.add(draftId);
      if (!touched.has(draftId)) void this.deleteOnHostOutcome(draftId, null);
    }
    return goneDraftIds;
  }

  /** A draft the cloud holds as this device does, listed without its content. */
  private holdUnchangedRow(draftId: string, revision: number): void {
    if (!this.rebasedDraftIds.has(draftId)) {
      this.rememberInstalledRevision(draftId, revision);
    }
    if (this.revisionOfHeld(draftId) > revision) return;
    const held = this.held.get(draftId);
    if (held?.kind === "row" && held.revision === revision) return;
    this.held.set(draftId, {
      kind: "row",
      revision,
      storeSeq: this.snapshotSeq,
      unlistedStoreId: CLOUD_DRAFT_STORE_ID,
    });
  }

  /** A save that was lost can land after the delete that followed it. */
  private deleteAgain(liveDraftIds: readonly string[]): void {
    for (const draftId of liveDraftIds) {
      if (!this.retiredDraftIds.has(draftId)) continue;
      void (this.discardedDraftRevisions.has(draftId)
        ? this.discardOnHostOutcome(draftId, null)
        : this.deleteOnHostOutcome(draftId, null));
    }
  }

  /**
   * A new draft can come in the same listing as the delete of the last one for
   * its chat, question or dialog, which holds the place until the tombstones.
   */
  private async applyRowsWithoutPlace(
    drafts: readonly DraftDocument[],
    guards: ListingGuards,
    bootOwner: string | null,
  ): Promise<boolean> {
    const withoutPlace = (): DraftDocument[] => {
      const held = this.sink.heldDraftIds();
      return drafts.filter(
        ({ draftId, kind }) => kind !== "landing" && !held.has(draftId),
      );
    };
    const refused = withoutPlace();
    const applied =
      refused.length === 0 ||
      (await this.applyListedRows(refused, guards, bootOwner, new Set()));
    this.refusedListedDraft = withoutPlace().length > 0;
    return applied;
  }

  /**
   * Drafts saved here and numbered by the other place, before the rows this one
   * lists are installed. The later last edit stays. Unsaved edits always do:
   * their next save names no revision this place gave out.
   */
  private countListedFrom(drafts: readonly DraftDocument[]): void {
    const listed = new Map(drafts.map((draft) => [draft.draftId, draft]));
    for (const draft of this.draftsNumberedElsewhere()) {
      const row = listed.get(draft.draftId);
      if (row !== undefined && draft.lastTouchedAt > row.lastTouchedAt)
        this.countFrom(draft.draftId, row.revision);
    }
  }

  /** Saves what the other place numbered and this one does not have. */
  private saveDraftsNumberedElsewhere(known: ReadonlySet<string>): void {
    for (const { draftId } of this.draftsNumberedElsewhere()) {
      if (!known.has(draftId)) this.countFrom(draftId, 0);
    }
  }

  /**
   * A draft the cloud numbered, which this computer neither lists nor calls
   * deleted: the cloud knows whether it was deleted there. False when it could
   * not say, and then the draft is kept.
   */
  private async settleCloudDraftsHereLacks(
    listedIds: Set<string>,
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    const lacking = this.draftsNumberedElsewhere().filter(
      ({ draftId }) => !listedIds.has(draftId),
    );
    if (lacking.length === 0) return true;
    for (const { draftId } of lacking) listedIds.add(draftId);
    let listed: DraftsListForHostResponse | null;
    try {
      listed = await this.rpc.listCloud(
        lacking.map(({ draftId, hostRevision }) => ({
          draftId,
          revision: hostRevision,
        })),
      );
    } catch (error: unknown) {
      appLogger.warn("[draft-mirror] cloud drafts could not be asked", {
        error: describeLogError(error),
      });
      return false;
    }
    if (!stillCurrent()) return false;
    const deleted = new Map(
      listed?.tombstones.map((entry) => [entry.draftId, entry]),
    );
    const live = new Set([
      ...(listed?.unchanged ?? []),
      ...(listed?.drafts.map(({ draftId }) => draftId) ?? []),
    ]);
    const complete = listed === null || listed.complete;
    for (const { draftId } of lacking) {
      const tombstone = deleted.get(draftId);
      if (tombstone !== undefined)
        this.applyTombstone(tombstone, this.snapshotSeq);
      else if (complete || live.has(draftId)) this.countFrom(draftId, 0);
    }
    return complete;
  }

  private draftsNumberedElsewhere(): readonly HeldMirroredDraft[] {
    return this.sink
      .heldDraftsForHost(this.hostId)
      .filter(
        (draft) =>
          !draft.replica &&
          draft.hostRevision > 0 &&
          !sameDraftNumbering(draft, this.numbering) &&
          !this.writeIsRetired(draft.draftId) &&
          !this.sink.isDirty(draft.draftId),
      );
  }

  /** The draft's next save is made on `hostRevision` of this place. */
  private countFrom(draftId: string, hostRevision: number): void {
    if (hostRevision > 0) this.rebasedDraftIds.add(draftId);
    this.sink.renumber(draftId, {
      ...this.numbering,
      hostRevision,
      unsaved: true,
    });
  }

  private listingEnded(complete: boolean): void {
    if (!complete) this.retryListing();
    else if (this.listingRetry === null) this.listingFailures = 0;
  }

  /** A host list may finish while main still owes a local retirement read. */
  retryListing(): void {
    if (this.isAbandoned() || this.listingRetry !== null) return;
    const wait = this.retryWait(this.listingFailures);
    this.listingFailures += 1;
    this.listingRetry = setTimeout(() => {
      this.listingRetry = null;
      // The listing that asked for this one can still be sending saves.
      void this.refresh();
    }, wait);
  }

  private clearListingRetry(): void {
    if (this.listingRetry !== null) clearTimeout(this.listingRetry);
    this.listingRetry = null;
  }

  private closeSubscribe(): void {
    // Some transports report "closed" synchronously from close().
    const previous = this.streamSession;
    this.streamSession = null;
    previous?.close();
  }

  private openSubscribe(): void {
    if (this.closed || this.capabilityMissing) return;
    this.closeSubscribe();
    // Major 1 keeps the released decoder. The transport can negotiate either
    // its 1.1 scope frame or the 1.0 floor with the serving peer.
    const session = this.streamClient.subscribeAtVersion?.(
      "drafts.subscribe",
      { major: 1, minor: 0 },
      {},
    );
    if (session === undefined) return;
    this.streamSession = session;
    session.onServerFrame((envelope) => {
      if (this.streamSession === session) void this.handleServerFrame(envelope);
    });
    session.onStatusChange((status) => {
      if (this.closed || this.streamSession !== session) return;
      if (status === "closed") this.markStopped();
      if (status !== "open") return;
      // The session re-declares on reconnect; we only re-list, never
      // re-subscribe. Skip the first open — start() already listed.
      if (!this.sawSubscribeOpen) {
        this.sawSubscribeOpen = true;
        return;
      }
      void this.bootstrap("normal");
    });
  }

  private async handleServerFrame(envelope: {
    readonly kind: string;
    readonly hasBinaryPayload: boolean;
    readonly [key: string]: unknown;
  }): Promise<void> {
    if (this.closed || this.capabilityMissing) return;
    const parsed = draftsSubscribeServerFrameSchemaV11.safeParse(envelope);
    if (!parsed.success) {
      // A shape this client version does not accept stops convergence with
      // no other signal at all - the drafts simply stop moving. Name it in
      // dev rather than leaving the next reader to infer it.
      if (import.meta.env.DEV) {
        appLogger.warn("[draft-mirror] dropped unparsable subscribe frame", {
          kind: envelope.kind,
          issues: parsed.error.issues.map((issue) => issue.message),
        });
      }
      return;
    }
    const frame = parsed.data;
    if (frame.kind === "pong") return;
    if (frame.kind === "scope") {
      if (this.sessionOwnerChanged()) return;
      this.listedScopeId = frame.scopeId;
      this.sink.applyCloudScope(this.hostId, frame.scopeId);
      return;
    }
    await this.applySubscribeFrame(frame);
  }

  private holdRow(document: DraftDocument, storeSeq: number): HeldDraft {
    const row: HeldDraft = {
      kind: "row",
      revision: document.revision,
      storeSeq,
    };
    this.held.set(document.draftId, row);
    return row;
  }

  private async applyStreamUpsert(
    document: DraftDocument,
    storeSeq: number,
    signal: AbortSignal,
  ): Promise<void> {
    const row = this.holdRow(document, storeSeq);
    const storeId = this.listedStoreId;
    row.uninstalled = signal;
    const stillCurrent = () =>
      this.isCurrentWrite(signal) &&
      this.listedStoreId === storeId &&
      this.held.get(document.draftId) === row;
    let installed: boolean | void;
    try {
      installed = await this.sink.applyUpsert(
        document,
        stillCurrent,
        this.sessionOwner,
        storeId,
      );
    } catch (error: unknown) {
      appLogger.warn("[draft-mirror] subscribe install failed", {
        error: describeLogError(error),
      });
      installed = false;
    }
    // A later frame owns its own row. Never restore an earlier frontier.
    if (!stillCurrent()) return;
    if (installed === false) {
      row.uninstalled = "refused";
      return;
    }
    delete row.uninstalled;
    this.rememberInstalledRevision(document.draftId, document.revision);
    if (
      storeId &&
      storeId === this.listedStoreId &&
      document.kind === "chat-composer" &&
      document.origin === "own" &&
      document.ownerHostId === this.hostId
    )
      row.unlistedStoreId = storeId;
    this.rememberIncomingSynced(document);
    if (row.unlistedStoreId) this.onListed?.();
  }

  private async applySubscribeFrame(
    frame: DraftsSubscribeServerFrameV11,
  ): Promise<void> {
    if (frame.kind !== "upsert" && frame.kind !== "delete") return;
    // Before anything is read OR written: this frame belongs to whoever this
    // stream was opened for, and if that account is gone the frame is not this
    // window's to apply. `closed` cannot answer it - the close is on its way.
    const signal = draftMirrorWriteSignal();
    if (!this.isCurrentWrite(signal)) return;
    if (frame.kind === "delete") this.flushEditBeforeDelete(frame.draftId);
    const localDirty = this.sink.isDirty(frame.draftId);
    const held = this.held.get(frame.draftId) ?? { kind: "absent" };
    const applies = clientDraftSubscribeFrameApplies({
      held,
      frame: { revision: frame.revision, storeSeq: frame.storeSeq },
      snapshotSeq: this.snapshotSeq,
      localDirty: false,
    });
    if (localDirty) {
      if (!applies) return;
      await this.receiveWhileDirty(
        frame.kind === "upsert"
          ? frame.draft
          : { draftId: frame.draftId, revision: frame.revision },
        frame.storeSeq,
        signal,
      );
      return;
    }
    const replay =
      frame.kind === "upsert" &&
      held.kind === "row" &&
      held.revision === frame.revision &&
      held.uninstalled !== undefined &&
      held.uninstalled !== signal;
    if (!applies && !replay) return;
    if (frame.kind === "upsert") {
      await this.applyStreamUpsert(frame.draft, frame.storeSeq, signal);
      return;
    }
    this.applyTombstone(frame, frame.storeSeq);
  }

  private async receiveWhileDirty(
    draft: DraftDocument | DraftListTombstone,
    storeSeq: number,
    signal: AbortSignal,
  ): Promise<void> {
    const { draftId, revision } = draft;
    if ("kind" in draft) this.seenWhileUnsaved.set(draftId, revision);
    else if (this.sendChain.get(draftId)?.landing) {
      // The write may already have committed. Preserve the delete's order
      // while its answer or a conflict's image read is still outstanding.
      this.held.set(draftId, { kind: "tombstone", revision, storeSeq });
      return;
    }
    this.keepComposer(draft);
    // Show a change or deletion before a sibling can send the old text.
    // An in-flight save handles its own echo on acknowledgement.
    if (
      ("kind" in draft && draft.kind !== "chat-composer") ||
      this.sendChain.has(draftId) ||
      !this.sink.shareComposerEdits?.(draftId)
    )
      return;
    try {
      await this.reconcileWaiting(draftId, signal);
    } catch (error) {
      appLogger.warn(
        "[draft-mirror] could not install shared composer update",
        {
          error: describeLogError(error),
        },
      );
      if (this.isCurrentWrite(signal) && this.sink.isDirty(draftId))
        this.scheduleRetry(draftId);
    }
  }

  private applyTombstone(
    { draftId, revision }: DraftListTombstone,
    storeSeq: number,
  ): void {
    this.flushEditBeforeDelete(draftId);
    this.forgetDraftRevisionState(draftId);
    // Only a chat composer can still be choosing a word. A closed dialog
    // still needs the tombstone to keep its older edit from being sent.
    const dirty = this.sink.isDirty(draftId);
    if (dirty && findComposerDraftAddressByDraftId(draftId) !== null) {
      this.checkedComposers.add(draftId);
      this.keepComposer({ draftId, revision });
      return;
    }
    const deleted: HeldDraft = { kind: "tombstone", revision, storeSeq };
    this.held.set(draftId, deleted);
    if (
      this.sink.protectLandingDelete?.(
        draftId,
        () => !this.isAbandoned() && this.held.get(draftId) === deleted,
      )
    )
      return;
    if (dirty) return;
    this.sink.applyDelete(draftId, revision, this.hostId);
    this.sink.rememberSynced(draftId, revision, Number.POSITIVE_INFINITY, null);
  }

  /** A full storage fails the flush. The delete still runs its dirty check. */
  private flushEditBeforeDelete(draftId: string): void {
    try {
      this.sink.flushEdit(draftId);
    } catch (error) {
      appLogger.warn("[draft-mirror] flush before delete failed", {
        draftId,
        error: describeLogError(error),
      });
    }
  }

  private schedule(draftId: string): void {
    const existing = this.pending.get(draftId);
    const now = this.now();
    if (existing === undefined) {
      const entry: PendingFlush = {
        draftId,
        timer: null,
        firstScheduledAt: now,
        retryCount: 0,
      };
      this.pending.set(draftId, entry);
      this.armTimer(entry);
      return;
    }
    existing.retryCount = 0;
    this.armTimer(existing);
  }

  private rememberIncomingSynced(document: DraftDocument): void {
    const sync = this.incomingSync(document, null);
    if (sync === null) return;
    this.sink.rememberSynced(
      sync.draftId,
      sync.hostRevision,
      sync.collectedGeneration,
      sync.ownerHostId,
    );
  }

  /** The acknowledgement an applied host document earns, if any. */
  private incomingSync(
    document: DraftDocument,
    allowed: ReadonlyMap<string, boolean> | null,
  ): DraftSync | null {
    const held = this.held.get(document.draftId);
    const admitted = allowed?.get(document.draftId);
    // Awaiting images can admit a newer frame or local edit. An old apply
    // must neither lower the frontier nor acknowledge those unsent edits.
    if (
      this.isAbandoned() ||
      (admitted === undefined
        ? this.writeIsRetired(document.draftId)
        : this.retiredDraftIds.has(document.draftId) || !admitted) ||
      held?.kind !== "row" ||
      held.revision !== document.revision ||
      this.sink.isDirty(document.draftId)
    )
      return null;
    this.rememberLanding(document);
    return {
      draftId: document.draftId,
      hostRevision: document.revision,
      collectedGeneration: Number.POSITIVE_INFINITY,
      ownerHostId: document.ownerHostId,
    };
  }

  private armTimer(entry: PendingFlush): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    const elapsed = this.now() - entry.firstScheduledAt;
    const wait = Math.max(
      0,
      Math.min(this.timing.debounceMs, this.timing.maxWaitMs - elapsed),
    );
    const signal = draftMirrorWriteSignal();
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.firstScheduledAt = this.now();
      void this.upsertDirty([entry.draftId], signal);
    }, wait);
  }

  private async upsertDirty(
    draftIds: ReadonlyArray<string> | null,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.isCurrentWrite(signal)) return;
    const wanted = draftIds === null ? null : new Set(draftIds);
    // Adopt lazily on the first debounced sync, not on mount.
    await this.sink.adoptUnadoptedLandingDrafts(this.hostId, wanted);
    if (!this.isCurrentWrite(signal)) return;
    const view = observePhoneDraftCommits();
    try {
      const writes = await this.sink.collectDirtyWrites(this.hostId);
      for (const entry of writes) {
        if (wanted !== null && !wanted.has(entry.write.draftId)) continue;
        if (
          this.invalidGenerations.get(entry.write.draftId) === entry.generation
        )
          continue;
        if (
          this.waitsForOpening(entry, this.revisionOfHeld(entry.write.draftId))
        )
          continue;
        if (!this.isCurrentWrite(signal)) return;
        const saving = this.sendUpsert(
          { ...entry, changed: view.changed },
          signal,
        );
        await (wanted === null
          ? this.sweepProgress(entry.write.draftId, saving)
          : saving);
      }
    } finally {
      view.close();
    }
  }

  // A reconnect can move on to the next ID once this editor defers.
  // Explicit flushes and drains still wait for the same per-ID worker.
  private sweepProgress(id: string, saving: Promise<void>): Promise<void> {
    const pending = this.sendChain.get(id);
    if (!pending?.landing || pending.promise !== saving) return saving;
    const { landing } = pending;
    landing.sweep ??= Promise.race([saving, landing.deferred.promise]);
    return landing.sweep;
  }

  /**
   * An edit older than what another device saved. It replaces that text only
   * once its chat or dialog is open here, and stays unsaved until then. What
   * this session saved itself is older than the edit.
   */
  private waitsForOpening(
    { write, notOpenHere }: DraftDirtyWrite,
    savedRevision: number,
  ): boolean {
    const madeOn = Math.max(
      write.revision,
      this.savedHere.get(write.draftId) ?? 0,
    );
    const newest = Math.max(
      savedRevision,
      this.seenWhileUnsaved.get(write.draftId) ?? 0,
    );
    return notOpenHere === true && newest > madeOn;
  }

  /**
   * One draft's latest upsert, replacing any snapshot still waiting to send.
   * Collection order and send order are not the same order, so a body an
   * equal-or-newer generation already covers is dropped rather than queued
   * behind it - re-sending it would hand the host the older document last.
   */
  private sendUpsert(
    entry: CollectedWrite,
    signal: AbortSignal,
  ): Promise<void> {
    const draftId = entry.write.draftId;
    if (this.writeIsRetired(draftId)) return Promise.resolve();
    if (entry.landingSubmitting?.()) {
      this.scheduleRetry(draftId);
      return Promise.resolve();
    }
    if (
      (entry.composerGeneration || entry.write.kind === "landing") &&
      entry.write.revision > 0 &&
      (this.savesDuringComputerList !== null ||
        this.touchedSinceListing !== null)
    ) {
      // The listing drains dirty drafts after installing its rows.
      this.scheduleRetry(draftId);
      return Promise.resolve();
    }
    this.touchedSinceListing?.add(draftId);
    const outstanding = this.sendChain.get(draftId);
    if (
      outstanding !== undefined &&
      outstanding.signal === signal &&
      outstanding.highestGeneration >= entry.generation
    ) {
      return outstanding.promise;
    }
    if (outstanding !== undefined) {
      outstanding.highestGeneration = entry.generation;
      outstanding.signal = signal;
      outstanding.next = { entry, signal };
      return outstanding.promise;
    }
    const pending: PendingSend = {
      landing:
        entry.write.kind === "landing"
          ? {
              controller: new AbortController(),
              deferred: Promise.withResolvers<void>(),
            }
          : null,
      promise: Promise.resolve(),
      highestGeneration: entry.generation,
      signal,
      next: { entry, signal },
    };
    pending.promise = Promise.resolve()
      .then(async () => {
        while (pending.next !== null) {
          const next = pending.next;
          pending.next = null;
          await this.runUpsert(next.entry, next.signal);
        }
        // Retire the worker before its promise settles: a collector resumed
        // in the following microtask must start a new worker, not append to
        // one whose loop has already finished.
        if (this.sendChain.get(draftId) === pending) {
          this.sendChain.delete(draftId);
        }
      })
      .finally(() => {
        if (this.sendChain.get(draftId) === pending) {
          this.sendChain.delete(draftId);
        }
      });
    this.sendChain.set(draftId, pending);
    return pending.promise;
  }

  /** What another browser tab's sending or typing means for this send. */
  private async overtakenByAnotherTab(
    entry: CollectedWrite,
  ): Promise<"send" | "refresh" | null> {
    const { draftId, kind } = entry.write;
    if (this.anotherTabMovedOn(draftId)) return null;
    // Or it heard of it meanwhile, which saves nothing here.
    if (!isWebApp() || kind !== "chat-composer") return "send";
    const now = await this.collectedNow(draftId);
    if (now?.generation === entry.generation) return "send";
    entry.changed.add(draftId);
    return "refresh";
  }

  /** True when this send is not this browser tab's to make now. */
  private anotherTabMovedOn(draftId: string): boolean {
    // Another browser tab can have sent a newer version while this one waited.
    if (isWebApp() && !this.sink.isDirty(draftId)) return true;
    // Or this one has not heard of it yet. Nobody else may be left to send it.
    if (this.sink.catchUpWithStored?.(draftId) !== true) return false;
    this.noteDirty(draftId);
    return true;
  }

  /**
   * Whether `entry` stays here for now, because another page typed it. While
   * that page is there it sends its text itself: this tab can hold an old copy
   * of it, and a computer keeps the last save it gets.
   */
  private async leftToItsAuthor({
    write,
    generation,
  }: CollectedWrite): Promise<boolean> {
    if (!isWebApp() || write.kind !== "chat-composer") return false;
    const { draftId } = write;
    const elsewhere = this.sink.authorElsewhere?.(draftId) ?? null;
    const noteDirty = (): void => {
      this.noteDirty(draftId);
    };
    if (elsewhere === null) {
      if (await seenAsAuthor()) return false;
      noteDirty();
      return true;
    }
    if (!(await authorIsGone(elsewhere.author, draftId, noteDirty)))
      return true;
    const seen = this.standsStill.get(draftId);
    const now = this.now();
    const since = seen?.generation === generation ? seen.since : now;
    this.standsStill.set(draftId, { generation, since });
    const wait = since + GONE_AUTHOR_WAIT_MS - now;
    if (wait <= 0) return false;
    this.sendAfter(draftId, Math.min(wait, GONE_AUTHOR_WAIT_MS));
    return true;
  }

  /**
   * What the computer holds, and the text it is to have, when a gone page typed
   * `write`. No join when it still has what that was typed on top of, or nothing:
   * the text can go as it is. Asked in this tab's turn to send, and by revision
   * alone, as two devices do not share a clock.
   */
  private async joinedWithComputers(
    write: DraftWrite,
  ): Promise<Pick<OutgoingDraft, "joined" | "onTopOf">> {
    const { draftId } = write;
    const asItIs = { joined: null, onTopOf: null };
    if (
      !isWebApp() ||
      write.kind !== "chat-composer" ||
      (this.sink.authorElsewhere?.(draftId) ?? null) === null
    )
      return asItIs;
    const { drafts } = await this.rpc.list(new Set([draftId]));
    const held = drafts.find((draft) => draft.draftId === draftId);
    if (held?.kind !== "chat-composer") return asItIs;
    const theirs = held.portable.content;
    const mine = write.portable.content;
    if (sameDraftHostContent(theirs, mine))
      return { joined: { held, content: theirs }, onTopOf: null };
    if (held.revision === write.revision)
      return { joined: null, onTopOf: held.revision };
    this.seenWhileUnsaved.set(draftId, held.revision);
    return {
      joined: { held, content: joinedDraftTexts(theirs, mine) },
      onTopOf: null,
    };
  }

  /** The first edit of an open chat may predate the stream catching up. */
  private async checkComposer(
    draftId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const listed = await this.rpc.list(new Set([draftId]));
    if (!this.isCurrentWrite(signal)) return;
    if ((listed.storeId ?? null) !== this.listedStoreId) {
      void this.refresh();
      return;
    }
    const row =
      this.listedOwnComposer(listed, draftId) ??
      listed.tombstones.find((draft) => draft.draftId === draftId);
    if (row) this.keepComposer(row);
    else if (listed.drafts.some((draft) => draft.draftId === draftId)) return;
    this.unavailableComposers.delete(draftId);
    this.checkedComposers.add(draftId);
  }

  // Convergence and a recovered reply both install a version without a new
  // upsert. Send and Clear need the same revision proof as after a normal ACK.
  private rememberComposerRow(document: DraftDocument): void {
    const { draftId, revision } = document;
    this.rememberInstalledRevision(draftId, revision);
    if (this.revisionOfHeld(draftId) > revision) return;
    const held = this.holdRow(document, this.snapshotSeq);
    if (this.listedStoreId) held.unlistedStoreId = this.listedStoreId;
    this.onListed?.();
  }

  private acknowledgeUnansweredSave(
    draftId: string,
    waiting: DraftDocument | DraftListTombstone,
    current: () => boolean,
  ): boolean {
    const attempt = this.unansweredComposers.get(draftId);
    if (attempt && waiting.revision > attempt.write.revision) {
      this.unansweredComposers.delete(draftId);
      // The person may have removed text since this save. Acknowledge only
      // its generation so the retry sends the later edit without rejoining it.
      if (
        "kind" in waiting &&
        waiting.kind === "chat-composer" &&
        waiting.origin === "own" &&
        waiting.ownerHostId === this.hostId &&
        waiting.revision === attempt.write.revision + 1 &&
        waiting.target.epicId === attempt.write.target.epicId &&
        waiting.target.chatId === attempt.write.target.chatId &&
        sameDraftHostContent(
          waiting.portable.content,
          attempt.write.portable.content,
        ) &&
        this.sink.rememberOwnComposer &&
        current()
      ) {
        if (attempt.joinedFrom !== null) {
          // What was typed since goes on from the box's part of the join.
          this.sink.composerEditGoesOnFrom?.(draftId, attempt.joinedFrom);
          return false;
        }
        this.sink.rememberOwnComposer({
          draftId,
          savedContent: waiting.portable.content,
          hostRevision: waiting.revision,
          ownerHostId: waiting.ownerHostId,
          collectedGeneration: attempt.generation,
        });
        this.savedHere.set(draftId, waiting.revision);
        this.waitingComposers.delete(draftId);
        this.rememberComposerRow(waiting);
        if (this.sink.isDirty(draftId)) this.scheduleRetry(draftId);
        else this.checkedComposers.delete(draftId);
        return true;
      }
    }
    return false;
  }

  private async reconcileWaiting(
    draftId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const waiting = this.waitingComposers.get(draftId);
    if (!waiting) return;
    const current = () =>
      this.isCurrentWrite(signal) && !this.writeIsRetired(draftId);
    if (this.acknowledgeUnansweredSave(draftId, waiting, current)) return;
    const result = await this.sink.reconcileComposer?.(
      draftId,
      "kind" in waiting ? waiting : null,
      this.hostId,
      {
        ...(!("kind" in waiting) && { deletedRevision: waiting.revision }),
        stillCurrent: () =>
          current() && this.waitingComposers.get(draftId) === waiting,
        settled: () => {
          if (!current()) return;
          if (this.waitingComposers.get(draftId) !== waiting) {
            if (this.sink.isDirty(draftId)) this.noteDirty(draftId);
            return;
          }
          if (this.sink.isDirty(draftId)) return;
          // Identical edits converge without an upsert acknowledgement.
          // The next edit needs a fresh read just as it would after a save.
          this.checkedComposers.delete(draftId);
          this.waitingComposers.delete(draftId);
          if ("kind" in waiting) this.rememberComposerRow(waiting);
        },
      },
    );
    if (
      result === "rejected" &&
      current() &&
      this.waitingComposers.get(draftId) === waiting
    ) {
      // Never count the rejected version as seen. A corrected listing may
      // have exactly the same revision, so discard the candidate itself.
      this.waitingComposers.delete(draftId);
      this.retryComposerRead(draftId);
    }
  }

  private retryComposerRead(draftId: string): void {
    this.checkedComposers.delete(draftId);
    this.unavailableComposers.add(draftId);
    this.scheduleRetry(draftId);
  }

  private rememberLanding(document: DraftDocument): void {
    // A listing without a store ID still establishes which content was
    // installed. Its empty ID never authorizes a save or a Send deletion.
    if (document.kind === "landing")
      rememberLandingSave(document, {
        hostId: this.hostId,
        storeId: this.listedStoreId ?? "",
        owner: this.sessionOwner,
        generation: null,
      });
  }

  private editorSignal(id: string, signal: AbortSignal) {
    const editor = this.sendChain.get(id)?.landing;
    return AbortSignal.any([
      signal,
      this.landingInstalls.signal,
      ...(editor ? [editor.controller.signal] : []),
    ]);
  }

  private async afterLandingEditor<T>(
    id: string,
    lifetime: AbortSignal,
    checked: boolean,
    run: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (!checked) return run();
    if (draftRuntimeRegistry.workInFlight(id))
      this.sendChain.get(id)?.landing?.deferred.resolve();
    return draftRuntimeRegistry.afterEditorWork(id, lifetime, run);
  }

  private separateLandingEdit(
    entry: CollectedWrite,
    refusal: DraftSaveRefusal | undefined,
  ): void {
    const { draftId } = entry.write;
    if (entry.landingSubmitting?.()) {
      this.scheduleRetry(draftId);
      return;
    }
    const deleted = this.held.get(draftId);
    const copy = entry.separateLandingEdit?.(
      deleted?.kind === "tombstone" && this.listedStoreId
        ? { storeId: this.listedStoreId, revision: deleted.revision }
        : null,
    );
    if (!copy) {
      if (this.sink.isDirty(draftId)) this.scheduleRetry(draftId);
      return;
    }
    if (typeof copy !== "string") {
      this.settleLandingView(draftId, copy.dropMissingMirror, refusal);
      return;
    }
    this.stopLandingWrite(draftId);
    this.noteDirty(copy);
    // The listing skipped this ID while its editor was dirty. The cloud
    // stream ignores our own writes, so list again once the ID is free.
    void this.refresh();
  }

  private cancelPendingWrite(draftId: string) {
    this.clearTimer(draftId);
    const pending = this.sendChain.get(draftId);
    if (!pending) return;
    pending.next = null;
    pending.landing?.controller.abort();
  }

  private stopLandingWrite(draftId: string) {
    this.cancelPendingWrite(draftId);
    forgetLandingSave(draftId, this.hostId);
  }

  private settleLandingView(
    draftId: string,
    dropMissingMirror: () => void,
    refusal: DraftSaveRefusal | undefined,
  ) {
    const held = this.held.get(draftId);
    if (held?.kind === "tombstone") {
      this.stopLandingWrite(draftId);
      this.sink.applyDelete(draftId, held.revision, this.hostId);
      return;
    }
    if (refusal?.kind !== "spent" && refusal?.kind !== "missing") {
      if (this.listedStoreId) this.scheduleRetry(draftId);
      return;
    }
    // A checked refusal can precede the stream. Only a witnessed deletion
    // retires the ID. Mere absence drops this mirror and permits a later row.
    this.stopLandingWrite(draftId);
    if (refusal.kind === "spent" && refusal.revision)
      this.sink.applyDelete(draftId, refusal.revision, this.hostId);
    else dropMissingMirror();
    void this.refresh();
  }

  private landingWriteFacts(
    entry: CollectedWrite,
    refusal: DraftSaveRefusal | undefined,
  ) {
    const { write } = entry;
    const { draftId } = write;
    if (entry.landingSubmitting?.()) {
      this.scheduleRetry(draftId);
      return null;
    }
    const local = entry.readLanding?.();
    if (!local) return null;
    const held: HeldDraft = this.held.get(draftId) ?? { kind: "absent" };
    const saved =
      landingSaveFor(draftId, this.hostId) ??
      restoredLandingSave(local, this.hostId);
    const conflict = refusal?.kind === "conflict" ? refusal.stored : undefined;
    const facts: LandingWriteFacts = {
      phase: refusal ? "refused" : "prepare",
      local,
      write,
      hostId: this.hostId,
      storeId: this.listedStoreId,
      checked: this.keptInCloud() || !!this.checkedStoreFor(entry),
      held: held.kind,
      proof: saved?.proof,
      incoming: refusal ? conflict : held.competingLanding,
    };
    return { facts, attempted: saved?.generation ?? 0 };
  }

  private async readLandingReply(
    entry: CollectedWrite,
    signal: AbortSignal,
    facts: LandingWriteFacts,
  ): Promise<LandingWriteFacts | null> {
    const {
      storeId,
      write: { draftId },
    } = facts;
    const listed = await this.rpc.list(new Set([draftId]));
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId))
      return null;
    if (storeId !== this.listedStoreId || listed.storeId !== storeId) {
      this.scheduleRetry(draftId);
      void this.refresh();
      return null;
    }
    const incoming = listed.drafts.find((row) => row.draftId === draftId);
    const deleted = listed.tombstones.find((row) => row.draftId === draftId);
    // A targeted read after a lost reply bypasses the normal listing sweep.
    // Absence alone says nothing about a possible deletion.
    if (!incoming && deleted && deleted.revision > this.revisionOfHeld(draftId))
      this.held.set(draftId, {
        kind: "tombstone",
        revision: deleted.revision,
        storeSeq: listed.snapshotSeq,
      });
    const local = entry.readLanding?.();
    if (!local) return null;
    return {
      ...facts,
      phase: "reply",
      installedBase: installedLandingBase(local, this.hostId),
      supersededView:
        !!incoming &&
        supersededLandingView(local, this.hostId, storeId, incoming.revision),
      local,
      incoming,
    };
  }

  private async resolveLandingWrite(
    entry: CollectedWrite,
    signal: AbortSignal,
    refusal: DraftSaveRefusal | undefined,
  ): Promise<CollectedWrite | null> {
    const collected = this.landingWriteFacts(entry, refusal);
    if (!collected) return null;
    let { facts } = collected;
    let decision = decideLandingWrite(facts);
    if (decision.kind === "read") {
      const current = await this.readLandingReply(entry, signal, facts);
      if (!current) return null;
      facts = current;
      decision = decideLandingWrite(facts);
    }
    switch (decision.kind) {
      case "save":
        return this.readyLandingWrite(entry, signal, facts, decision.revision);
      case "rebase":
        // The host still has the installed content. Advance its number
        // without acknowledging any local generation or applying its view.
        this.advanceLandingBase(decision.row, 0, signal);
        return null;
      case "confirmed":
        await this.acceptUpsert(
          {
            ...entry,
            generation:
              facts.phase === "reply" ? collected.attempted : entry.generation,
          },
          { draft: decision.row },
          signal,
          facts.storeId,
        );
        return null;
      case "take":
      case "separate":
        await this.finishLandingConflict(entry, facts, signal, refusal);
        return null;
      default:
        return null;
    }
  }

  private async finishLandingConflict(
    entry: CollectedWrite,
    facts: LandingWriteFacts,
    signal: AbortSignal,
    refusal: DraftSaveRefusal | undefined,
  ): Promise<void> {
    const { draftId } = entry.write;
    const lifetime = this.editorSignal(draftId, signal);
    const current = () =>
      !lifetime.aborted &&
      this.isCurrentWrite(signal) &&
      !this.writeIsRetired(draftId);
    await this.afterLandingEditor(
      draftId,
      lifetime,
      facts.checked,
      async () => {
        if (!current()) return;
        const local = entry.readLanding?.();
        if (!local) return;
        if (facts.storeId !== this.listedStoreId) {
          this.recollectLandingWrite(draftId, signal);
          return;
        }
        const decision = decideLandingWrite({
          ...facts,
          local,
          supersededView:
            facts.phase === "reply" &&
            !!facts.incoming &&
            supersededLandingView(
              local,
              this.hostId,
              facts.storeId,
              facts.incoming.revision,
            ),
        });
        if (decision.kind === "take") {
          if (await this.retryLandingView(entry, facts, signal)) return;
          if (!facts.checked && this.held.get(draftId)?.kind !== "tombstone")
            return;
        } else if (decision.kind !== "separate") {
          this.recollectLandingWrite(draftId, signal);
          return;
        }
        if (!current()) return;
        if (facts.checked && draftRuntimeRegistry.workInFlight(draftId))
          return this.finishLandingConflict(entry, facts, signal, refusal);
        this.separateLandingEdit(entry, refusal);
      },
    );
  }

  private readyLandingWrite(
    entry: CollectedWrite,
    signal: AbortSignal,
    facts: LandingWriteFacts,
    revision: number,
  ) {
    const { write } = entry;
    if (
      facts.local.generation !== entry.generation ||
      entry.landingSubmitting?.()
    ) {
      this.recollectLandingWrite(write.draftId, signal);
      return null;
    }
    return revision === write.revision
      ? entry
      : { ...entry, write: { ...write, revision } };
  }

  private checkedStoreFor(entry: CollectedWrite) {
    return (entry.composerGeneration || entry.write.kind === "landing") &&
      !this.keptInCloud() &&
      supportsCheckedDraftSave(this.hostId)
      ? this.listedStoreId
      : null;
  }

  private async prepareAndSend(entry: CollectedWrite, signal: AbortSignal) {
    const checkedStoreId = this.checkedStoreFor(entry);
    const draftId = entry.write.draftId;
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId))
      return null;
    if (entry.changed.has(draftId)) return "refresh";
    if (entry.separateLandingEdit) {
      const ready = await this.resolveLandingWrite(entry, signal, undefined);
      return ready ? this.dispatchWrite(ready, signal, checkedStoreId) : null;
    }
    if (
      entry.composerGeneration &&
      (this.unavailableComposers.has(draftId) ||
        (!this.keptInCloud() &&
          entry.write.revision > 0 &&
          checkedStoreId === null &&
          !this.checkedComposers.has(draftId)))
    ) {
      await this.checkComposer(draftId, signal);
      if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId))
        return null;
      if (!this.checkedComposers.has(draftId)) {
        this.scheduleRetry(draftId);
        return null;
      }
    }
    return this.dispatchWrite(entry, signal, checkedStoreId);
  }

  private async dispatchWrite(
    entry: CollectedWrite,
    signal: AbortSignal,
    checkedStoreId: string | null,
  ) {
    const draftId = entry.write.draftId;
    const prepared = await this.sink.prepareWrite(
      this.hostId,
      entry.write,
      signal,
    );
    const send = () =>
      this.dispatchUpsert(entry, prepared, signal, checkedStoreId);
    if (!isWebApp() || entry.write.kind !== "chat-composer") return send();
    const sent = await inSendTurn(draftId, send);
    if (sent !== "no turn") return sent;
    if (this.typedHere(entry.write)) return send();
    this.scheduleRetry(draftId);
    return null;
  }

  /** Whether this page typed the text of a chat's box. */
  private typedHere({ draftId, kind }: DraftWrite): boolean {
    return (
      isWebApp() &&
      kind === "chat-composer" &&
      (this.sink.authorElsewhere?.(draftId) ?? null) === null
    );
  }

  private canDispatchUpsert(
    entry: CollectedWrite,
    signal: AbortSignal,
  ): boolean {
    const { draftId } = entry.write;
    // Blob preparation is asynchronous. Submission can fence the row while
    // this write is waiting there, so gate again at actual RPC dispatch.
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId))
      return false;
    if (
      entry.landingSubmitting?.() ||
      pendingPhoneDraftWrite(draftId) !== null
    ) {
      this.scheduleRetry(draftId);
      return false;
    }

    return true;
  }

  /** A tab that waited for its turn sends the text it has by then. */
  private async dispatchUpsert(
    entry: CollectedWrite,
    prepared: DraftWrite,
    signal: AbortSignal,
    checkedStoreId: string | null,
  ) {
    const draftId = entry.write.draftId;
    if (!this.isCurrentWrite(signal)) return null;
    // The browser can have put this page to sleep since it was collected. By
    // now another page may have sent this text, and gone on from it.
    if (this.typedHere(entry.write) && !(await stillSeenAsAuthor())) {
      this.noteDirty(draftId);
      return null;
    }
    const asked = await this.joinedWithComputers(entry.write);
    const { joined } = asked;
    if (!this.canDispatchUpsert(entry, signal)) return null;
    if (entry.changed.has(draftId)) return "refresh";
    const overtaken = await this.overtakenByAnotherTab(entry);
    if (overtaken !== "send") return overtaken;
    // A computer keeps the last save it gets, and another device may have saved
    // since this one was collected. The chat may also have opened since, so the
    // draft is collected again.
    if (this.waitsForOpening(entry, this.revisionOfHeld(draftId))) {
      this.noteDirty(draftId);
      return null;
    }
    if (entry.composerGeneration) {
      if (entry.composerGeneration() !== entry.generation) {
        entry.changed.add(draftId);
        return "refresh";
      }
      const waiting =
        joined === null
          ? this.composerSaveBlocked(entry, signal)
          : this.joinIsBehind(joined.held);
      if (waiting) return waiting.then(() => null);
    }
    if (checkedStoreId && checkedStoreId !== this.listedStoreId) {
      this.noteDirty(draftId);
      return null;
    }
    return this.saveOnce(entry, { prepared, ...asked, checkedStoreId }, signal);
  }

  private async saveOnce(
    entry: CollectedWrite,
    outgoing: OutgoingDraft,
    signal: AbortSignal,
  ) {
    const { draftId } = outgoing.prepared;
    const claim = entry.claimComposerSave?.(
      outgoing.prepared.revision,
      this.keptInCloud(),
    );
    if (claim === "stale") return null;
    if (claim === "busy") {
      this.scheduleRetry(draftId);
      return null;
    }
    if (claim) this.composerSaves.set(draftId, claim);
    const store = this.listedStoreId;
    let accepted: number | null = null;
    try {
      const response = await this.savePrepared(entry, outgoing, signal);
      const saved = response.draft;
      if (
        claim &&
        this.isCurrentWrite(signal) &&
        store === this.listedStoreId &&
        saved.kind === "chat-composer" &&
        saved.draftId === draftId &&
        saved.ownerHostId === this.hostId &&
        saved.origin === "own"
      )
        accepted = saved.revision;
      return response;
    } finally {
      if (claim && this.composerSaves.get(draftId) === claim) {
        this.composerSaves.delete(draftId);
        claim(accepted);
      }
    }
  }

  private async savePrepared(
    entry: CollectedWrite,
    outgoing: OutgoingDraft,
    signal: AbortSignal,
  ): Promise<DraftsUpsertResponse & { readonly joined: boolean }> {
    const { prepared } = outgoing;
    const { draftId } = prepared;
    const storeId = this.listedStoreId;
    const attempt =
      prepared.kind === "landing" && storeId
        ? rememberLandingSave(prepared, {
            hostId: this.hostId,
            storeId,
            owner: this.sessionOwner,
            local: entry.landingRow,
            generation: entry.generation,
          })
        : undefined;
    try {
      const response = await this.sendJoined(
        outgoing,
        signal,
        entry.supersedesRevision ?? null,
      );
      if (storeId === this.listedStoreId)
        this.unansweredComposers.delete(draftId);
      return response;
    } catch (error: unknown) {
      const refusal = draftSaveRefusal(error, this.keptInCloud());
      if (attempt && refusal && refusal.kind !== "unavailable")
        rejectLandingSave(draftId, this.hostId, attempt);
      if (refusal === null && !wasNeverSent(error))
        this.rememberUnansweredComposer(
          outgoing,
          storeId,
          signal,
          entry.generation,
        );
      throw error;
    }
  }

  private rememberUnansweredComposer(
    { prepared, checkedStoreId, joined }: OutgoingDraft,
    storeId: string | null,
    signal: AbortSignal,
    generation: number,
  ): void {
    const { draftId } = prepared;
    if (
      prepared.kind === "chat-composer" &&
      (joined !== null || checkedStoreId !== null || this.keptInCloud()) &&
      storeId === this.listedStoreId &&
      this.isCurrentWrite(signal) &&
      !this.writeIsRetired(draftId)
    ) {
      this.unansweredComposers.set(draftId, {
        write: joined === null ? prepared : joinedWrite(prepared, joined),
        joinedFrom: joined === null ? null : prepared.portable.content,
        generation,
      });
    }
  }

  /** No suspension between this check and dispatch of an allowed save. */
  private composerSaveBlocked(
    entry: CollectedWrite,
    signal: AbortSignal,
  ): Promise<void> | null {
    const { draftId, revision } = entry.write;
    const basedOn = Math.max(revision, this.savedHere.get(draftId) ?? 0);
    const waiting = this.waitingComposers.get(draftId);
    if (waiting && waiting.revision > basedOn) {
      return entry.notOpenHere
        ? Promise.resolve()
        : this.reconcileWaiting(draftId, signal);
    }
    if (
      this.savesDuringComputerList !== null ||
      (this.held.get(draftId)?.kind === "row" &&
        this.revisionOfHeld(draftId) > basedOn) ||
      (this.seenWhileUnsaved.get(draftId) ?? 0) > basedOn
    ) {
      // Asks the computer for that version: its news may never come.
      this.retryComposerRead(draftId);
      return Promise.resolve();
    }
    return null;
  }

  /**
   * Another device saved after the computer was asked what to join with. The
   * next try asks again: it waits longer each time, and goes through as soon as
   * nobody saves during the one question.
   */
  private joinIsBehind({
    draftId,
    revision,
  }: DraftDocument): Promise<void> | null {
    if (this.newestHeard(draftId) <= revision) return null;
    this.scheduleRetry(draftId);
    return Promise.resolve();
  }

  private newestHeard(draftId: string): number {
    return Math.max(
      this.revisionOfHeld(draftId),
      this.waitingComposers.get(draftId)?.revision ?? 0,
      this.seenWhileUnsaved.get(draftId) ?? 0,
    );
  }

  /**
   * `signal`, for a save made on `revision`. It can wait behind others on the
   * connection, so it is asked again as it leaves; one that is refused was not
   * sent, and is tried again.
   */
  private whileNewest(
    draftId: string,
    revision: number,
    signal: AbortSignal,
  ): AbortSignal {
    return guardHostDispatch(
      AbortSignal.any([signal]),
      () =>
        hostDispatchIsCurrent(signal) && this.newestHeard(draftId) <= revision,
    );
  }

  private async sendJoined(
    { prepared, joined, onTopOf, checkedStoreId }: OutgoingDraft,
    signal: AbortSignal,
    supersedes: number | null,
  ) {
    if (joined === null || prepared.kind !== "chat-composer") {
      const saved = await this.rpc.upsert(
        prepared,
        onTopOf === null
          ? signal
          : this.whileNewest(prepared.draftId, onTopOf, signal),
        supersedes,
        checkedStoreId,
      );
      return { ...saved, joined: false };
    }
    const { held, content } = joined;
    if (
      held.kind === "chat-composer" &&
      sameDraftHostContent(held.portable.content, content)
    )
      return { draft: held, joined: true };
    const write = joinedWrite(prepared, joined);
    const saved = await this.rpc.upsert(
      write,
      this.whileNewest(write.draftId, held.revision, signal),
      supersedes,
      checkedStoreId,
    );
    return { ...saved, joined: true };
  }

  private async collectedNow(
    draftId: string,
  ): Promise<DraftDirtyWrite | undefined> {
    const writes = await this.sink.collectDirtyWrites(this.hostId);
    return writes.find(({ write }) => write.draftId === draftId);
  }

  private async latestWrite(
    entry: CollectedWrite,
    signal: AbortSignal,
  ): Promise<CollectedWrite | null> {
    const { changed } = entry;
    const draftId = entry.write.draftId;
    const saving = pendingPhoneDraftWrite(draftId);
    if (saving === null && !changed.has(draftId)) return entry;
    if (saving !== null && !(await saving)) {
      afterPhoneDraftSave(draftId, () => {
        if (this.isCurrentWrite(signal)) this.noteDirty(draftId);
      });
      return null;
    }
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId))
      return null;
    changed.delete(draftId);
    const latest = await this.collectedNow(draftId);
    return latest === undefined ? null : { ...latest, changed };
  }

  private async sendCurrent(
    entry: CollectedWrite,
    signal: AbortSignal,
    sending: (ready: CollectedWrite) => void,
  ) {
    // Bound immediate recollection. Continued typing uses the normal debounce.
    for (let attempt = 0; attempt < 2; attempt++) {
      const ready = await this.latestWrite(entry, signal);
      if (ready === null || (await this.leftToItsAuthor(ready))) return null;
      sending(ready);
      const response = await this.prepareAndSend(ready, signal);
      if (response === "refresh") continue;
      return response === null ? null : { response, ready };
    }
    if (this.isCurrentWrite(signal)) this.noteDirty(entry.write.draftId);
    return null;
  }

  private async sameCommittedEdit(ready: CollectedWrite): Promise<boolean> {
    const { draftId } = ready.write;
    ready.changed.delete(draftId);
    const live = await this.collectedNow(draftId);
    if (
      !live ||
      ready.changed.has(draftId) ||
      pendingPhoneDraftWrite(draftId) !== null
    )
      return false;
    // Moving the caret changes the timestamp but does not publish a revision.
    const comparable = (write: DraftWrite) =>
      JSON.stringify({
        ...write,
        lastTouchedAt: 0,
        portable: { ...write.portable, selection: null },
      });
    return (
      live.generation === ready.generation &&
      comparable(live.write) === comparable(ready.write)
    );
  }

  private async runUpsert(
    entry: CollectedWrite,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.isCurrentWrite(signal)) return;
    const draftId = entry.write.draftId;
    if (this.writeIsRetired(draftId)) return;
    let latest = entry;
    const storeId = this.listedStoreId;
    try {
      const sent = await this.sendCurrent(entry, signal, (ready) => {
        latest = ready;
      });
      if (sent === null || !this.isCurrentWrite(signal)) return;
      this.failedSaves.delete(draftId);
      if (sent.response.joined)
        await this.takeJoined(sent.ready, sent.response.draft, signal, storeId);
      else await this.acceptUpsert(sent.ready, sent.response, signal, storeId);
    } catch (error: unknown) {
      if (!draftMirrorWriteIsCurrent(signal)) return;
      if (isDraftsCapabilityMissing(error)) {
        this.markUnsupported();
        return;
      }
      this.noteFailedSave(draftId);
      const refusal = draftSaveRefusal(error, this.keptInCloud());
      if (refusal !== null) {
        if (storeId !== this.listedStoreId) {
          if (this.isCurrentWrite(signal)) this.noteDirty(draftId);
          return;
        }
        if (this.isCurrentWrite(signal))
          await this.acceptSaveRefusal(latest, refusal, signal).catch(
            (failure: unknown) => {
              if (!this.isCurrentWrite(signal)) return;
              appLogger.warn(
                "[draft-mirror] could not reconcile refused save",
                {
                  error: describeLogError(failure),
                },
              );
              if (!this.writeIsRetired(draftId) && this.sink.isDirty(draftId))
                this.scheduleRetry(draftId);
            },
          );
        return;
      }
      appLogger.warn("[draft-mirror] drafts.upsert failed; staying local", {
        error: describeLogError(error),
      });
      if (latest.composerGeneration) this.checkedComposers.delete(draftId);
      // Dirty gate is correct (keep suppressing host frames) but it must
      // have a live retry behind it — re-arm with bounded backoff.
      if (!this.writeIsRetired(draftId) && this.sink.isDirty(draftId)) {
        this.scheduleRetry(draftId);
      }
    }
  }

  private async acceptConflict(
    draftId: string,
    stored: DraftDocument,
    signal: AbortSignal,
  ): Promise<void> {
    if (stored.draftId !== draftId) return;
    // Read again: the chat or dialog may have closed since it was sent.
    const writes = await this.sink.collectDirtyWrites(this.hostId);
    const live = writes.find((item) => item.write.draftId === draftId);
    if (
      !this.isCurrentWrite(signal) ||
      this.writeIsRetired(draftId) ||
      live === undefined ||
      !this.sink.isDirty(draftId)
    )
      return;
    if (live.composerGeneration) this.keepComposer(stored);
    if (this.waitsForOpening(live, stored.revision)) {
      this.clearTimer(draftId);
      return;
    }
    // A gone page's text is put beside the newer one, not on top of it, so
    // what it was typed on stays as it is.
    if ((this.sink.authorElsewhere?.(draftId) ?? null) !== null) {
      this.scheduleRetry(draftId);
      return;
    }
    if (
      live.composerGeneration &&
      this.savedHere.get(draftId) !== stored.revision
    ) {
      if (this.waitingComposers.has(draftId))
        await this.reconcileWaiting(draftId, signal);
      else this.retryComposerRead(draftId);
      return;
    }
    this.countFrom(draftId, stored.revision);
    this.scheduleRetry(draftId);
  }

  private async acceptSpentSave(
    entry: CollectedWrite,
    signal: AbortSignal,
  ): Promise<void> {
    const { draftId } = entry.write;
    this.clearTimer(draftId);
    if (entry.composerGeneration) {
      await this.sink.reconcileComposer?.(draftId, null, this.hostId, {
        stillCurrent: () =>
          this.isCurrentWrite(signal) && !this.writeIsRetired(draftId),
        settled: () => this.checkedComposers.delete(draftId),
      });
      return;
    }
    await this.afterLandingEditor(
      draftId,
      this.editorSignal(draftId, signal),
      entry.write.kind === "landing",
      () => {
        if (
          !this.isCurrentWrite(signal) ||
          this.writeIsRetired(draftId) ||
          !this.sink.isDirty(draftId)
        )
          return;
        const copy = this.sink.copySpentDraft(draftId);
        if (copy !== null) this.noteDirty(copy);
      },
    );
  }

  private async retryLandingView(
    entry: CollectedWrite,
    facts: LandingWriteFacts,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { incoming: stored } = facts;
    const { draftId } = entry.write;
    const storeId = this.listedStoreId;
    if (
      !storeId ||
      stored?.kind !== "landing" ||
      stored.origin !== "own" ||
      stored.ownerHostId !== this.hostId ||
      stored.draftId !== draftId ||
      (entry.landingRow?.mirrorBase?.storeId === storeId &&
        stored.revision <= entry.write.revision)
    )
      return false;
    const current = () =>
      this.isCurrentWrite(signal) &&
      this.listedStoreId === storeId &&
      !this.writeIsRetired(draftId) &&
      this.revisionOfHeld(draftId) <= stored.revision;
    const installed = await this.sink.applyLandingViewConflict?.(stored, {
      stillCurrent: current,
      sessionOwner: this.sessionOwner,
      storeId,
      keepLandingView: async (install) =>
        (await this.afterLandingEditor(
          draftId,
          this.editorSignal(draftId, signal),
          facts.checked,
          install,
        )) ?? false,
    });
    if (!current()) {
      this.recollectLandingWrite(draftId, signal);
      return true;
    }
    if (!installed) {
      if (this.landingEditDiverged(entry, stored, storeId)) return false;
      this.recollectLandingWrite(draftId, signal);
      return true;
    }
    this.advanceLandingBase(stored, entry.generation, signal);
    return true;
  }

  // A declined install by itself says nothing about a competing edit.
  // Only a fresh decision against this same row can authorize a copy.
  private landingEditDiverged(
    entry: CollectedWrite,
    incoming: Extract<DraftDocument, { kind: "landing" }>,
    storeId: string,
  ) {
    const local = entry.readLanding?.();
    if (!local) return false;
    return (
      decideLandingWrite({
        phase: "install",
        local,
        incoming,
        supersededView: supersededLandingView(
          local,
          this.hostId,
          storeId,
          incoming.revision,
        ),
      }).kind === "separate"
    );
  }

  private advanceLandingBase(
    stored: DraftDocument,
    generation: number,
    signal: AbortSignal,
  ) {
    const { draftId } = stored;
    this.rememberLanding(stored);
    this.rememberInstalledRevision(draftId, stored.revision);
    this.holdRow(stored, this.snapshotSeq);
    this.sink.rememberSynced(draftId, stored.revision, generation, this.hostId);
    this.recollectLandingWrite(draftId, signal);
  }

  private recollectLandingWrite(draftId: string, signal: AbortSignal) {
    // A queued gesture was collected before the install. Never replay its
    // old body or revision, even if another listing overtook the install.
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId)) return;
    const pending = this.sendChain.get(draftId);
    if (pending?.next?.signal === signal) pending.next = null;
    if (this.sink.isDirty(draftId)) this.noteDirty(draftId);
  }

  private async acceptSaveRefusal(
    entry: CollectedWrite,
    refusal: DraftSaveRefusal,
    signal: AbortSignal,
  ): Promise<void> {
    const { draftId } = entry.write;
    if (this.writeIsRetired(draftId) || !this.sink.isDirty(draftId)) return;
    if (
      entry.separateLandingEdit &&
      (!this.keptInCloud() || refusal.kind === "conflict")
    ) {
      if (refusal.kind === "unavailable") this.scheduleRetry(draftId);
      else await this.resolveLandingWrite(entry, signal, refusal);
      return;
    }
    switch (refusal.kind) {
      case "conflict": {
        await this.acceptConflict(draftId, refusal.stored, signal);
        return;
      }
      case "missing":
        // A missing positive revision proves deletion only on the store
        // that supplied it. A restored store may never have held this id.
        if (this.installedRevisions.get(draftId) !== entry.write.revision) {
          this.countFrom(draftId, 0);
          this.scheduleRetry(draftId);
          return;
        }
        return this.acceptSpentSave(entry, signal);
      case "spent":
        return this.acceptSpentSave(entry, signal);
      case "unavailable":
        this.retryComposerRead(draftId);
        return;
      case "invalid":
        this.clearTimer(draftId);
        this.invalidGenerations.set(draftId, entry.generation);
        return;
      case "image-missing":
        // It was there once. The next save uploads it again.
        forgetConfirmedDraftBlobs(POOL_HOST_ID);
        break;
    }
    this.scheduleRetry(draftId);
  }

  /**
   * The computer has all of what a gone page typed, in `document`. The box owes
   * nothing any more, and takes that text as it takes any later one.
   */
  private async takeJoined(
    ready: CollectedWrite,
    document: DraftDocument,
    signal: AbortSignal,
    storeId: string | null,
  ): Promise<void> {
    const { draftId, revision } = ready.write;
    if (
      storeId !== this.listedStoreId ||
      (ready.changed.has(draftId) && !(await this.sameCommittedEdit(ready)))
    ) {
      this.noteDirty(draftId);
      return;
    }
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId)) return;
    this.rememberAcceptedSave(document);
    this.sink.rememberSynced(
      draftId,
      revision,
      ready.generation,
      document.ownerHostId,
    );
    this.clearTimer(draftId);
    if (this.sink.isDirty(draftId)) this.schedule(draftId);
    else await this.applyStreamUpsert(document, this.snapshotSeq, signal);
  }

  private rememberAcceptedSave(document: DraftDocument): void {
    this.rememberLanding(document);
    this.savedHere.set(document.draftId, document.revision);
    if (document.kind === "landing")
      this.savesDuringComputerList?.add(document.draftId);
  }

  private async acceptUpsert(
    ready: CollectedWrite,
    response: DraftsUpsertResponse,
    signal: AbortSignal,
    storeId: string | null,
  ): Promise<void> {
    const draftId = ready.write.draftId;
    if (storeId !== this.listedStoreId) {
      if (this.sink.isDirty(draftId)) this.noteDirty(draftId);
      return;
    }
    // The next clean-to-dirty transition starts another edit. An open
    // stream alone cannot tell us that another device hasn't just saved.
    if (ready.composerGeneration?.() === ready.generation)
      this.checkedComposers.delete(draftId);
    this.rememberAcceptedSave(response.draft);
    if (
      (this.waitingComposers.get(draftId)?.revision ?? 0) <=
      response.draft.revision
    )
      this.waitingComposers.delete(draftId);
    this.rememberInstalledRevision(draftId, response.draft.revision);
    // A committed write still advances the host frontier after retirement.
    // Deletion derives its tombstone from this frontier, and another stream
    // may already have delivered a newer row or tombstone while RPC awaited.
    if (response.draft.revision > this.revisionOfHeld(draftId)) {
      this.held.set(draftId, {
        kind: "row",
        revision: response.draft.revision,
      });
    }
    if (this.writeIsRetired(draftId)) return;
    if (
      this.keptInCloud() ||
      ((ready.composerGeneration || ready.write.kind === "landing") &&
        storeId &&
        supportsCheckedDraftSave(this.hostId))
    )
      this.countWaitingSaveFrom(draftId, response.draft.revision);
    if (ready.changed.has(draftId)) {
      await this.acknowledgeChanged(ready, response, signal, storeId);
      return;
    }
    this.finishSave(ready, response.draft, storeId);
  }

  private async acknowledgeChanged(
    ready: CollectedWrite,
    response: DraftsUpsertResponse,
    signal: AbortSignal,
    storeId: string | null,
  ) {
    const draftId = ready.write.draftId;
    const same = await this.sameCommittedEdit(ready);
    if (!this.isCurrentWrite(signal) || this.writeIsRetired(draftId)) return;
    if (storeId !== this.listedStoreId || !same || ready.changed.has(draftId)) {
      // The saved document is now the base of any typing that followed
      // it. Acknowledging its generation leaves that later edit dirty.
      if (
        storeId === this.listedStoreId &&
        (ready.separateLandingEdit ||
          (ready.composerGeneration?.() ?? 0) > ready.generation)
      )
        this.rememberUpsert(ready, response.draft, storeId);
      this.countOwnTextFrom(ready.write, response.draft);
      this.noteDirty(draftId);
      return;
    }
    this.finishSave(ready, response.draft, storeId);
  }

  private finishSave(
    ready: CollectedWrite,
    document: DraftDocument,
    storeId: string | null,
  ): void {
    const draftId = ready.write.draftId;
    this.rememberUpsert(ready, document, storeId);
    // `clearTimer`, not `pending.delete`: `schedule()` can have re-armed
    // this draft while the upsert was in flight, and a bare map delete
    // leaves that handle out of `clearAllTimers()`'s reach - it would then
    // fire after `close()`.
    this.clearTimer(draftId);
    if (this.sink.isDirty(draftId)) {
      this.schedule(draftId);
      return;
    }
    const held = this.held.get(draftId);
    if (
      document.kind === "landing" &&
      held?.kind === "tombstone" &&
      held.revision > document.revision
    ) {
      this.applyTombstone({ draftId, revision: held.revision }, held.storeSeq);
    }
  }

  /**
   * The person typed on during the save. What they have now is on top of the
   * revision that save got, and says so if this page ends before the next one.
   */
  private countOwnTextFrom(write: DraftWrite, saved: DraftDocument): void {
    if (this.typedHere(write))
      this.sink.rememberSynced(
        write.draftId,
        saved.revision,
        -1,
        saved.ownerHostId,
      );
  }

  /** The save that waited was collected before `revision` was acknowledged. */
  private countWaitingSaveFrom(draftId: string, revision: number): void {
    const pending = this.sendChain.get(draftId);
    if (pending === undefined || pending.next === null) return;
    const { entry, signal } = pending.next;
    pending.next = {
      entry: { ...entry, write: { ...entry.write, revision } },
      signal,
    };
  }

  private answersAsOwner(document: DraftDocument, draftId: string): boolean {
    return (
      document.origin === "own" &&
      document.ownerHostId === this.hostId &&
      document.draftId === draftId
    );
  }

  private rememberUpsert(
    ready: CollectedWrite,
    document: DraftDocument,
    storeId: string | null,
  ): void {
    const draftId = ready.write.draftId;
    const held = this.held.get(draftId);
    const savedAsOwn = this.answersAsOwner(document, draftId);

    if (
      document.kind === "chat-composer" &&
      savedAsOwn &&
      document.revision > 0 &&
      this.sink.rememberOwnComposer
    ) {
      const matches =
        held?.kind === "row" && held.revision === document.revision;
      if (matches && storeId && storeId === this.listedStoreId)
        held.unlistedStoreId = storeId;
      this.sink.rememberOwnComposer({
        draftId,
        savedContent: document.portable.content,
        savedEditId: ready.composerEditId,
        hostRevision: document.revision,
        ownerHostId: document.ownerHostId,
        collectedGeneration: ready.generation,
      });
      if (matches && held.unlistedStoreId) this.onListed?.();
    } else {
      this.sink.rememberSynced(
        document.draftId,
        document.revision,
        ready.generation,
        document.ownerHostId,
      );
      if (document.kind === "landing" && savedAsOwn)
        this.sink.rememberOwnLanding?.(draftId, this.hostId);
    }
  }
  private isCurrentWrite(signal: AbortSignal): boolean {
    return this.isOpenWrite(signal) && draftMirrorWriteIsCurrent(signal);
  }

  /** `isCurrentWrite` without asking the main process. */
  private isOpenWrite(signal: AbortSignal): boolean {
    return (
      draftMirrorWriteIsOpen(signal) &&
      !this.isAbandoned() &&
      !this.sessionOwnerChanged()
    );
  }

  private writeIsRetired(draftId: string): boolean {
    return (
      this.retiredDraftIds.has(draftId) || this.sink.isDeletePending(draftId)
    );
  }

  private async retryPendingDeletes(signal: AbortSignal): Promise<void> {
    // Snapshot the whole batch before the first wait. Replacing an intent
    // with the same draft ID does not transfer authority to this bootstrap.
    const batch = this.sink
      .pendingDeletesForHost(this.hostId)
      .map((pending) => ({
        pending,
        selection: this.sink.composerReceipt?.(pending.draftId) ?? null,
      }));
    for (const { pending, selection } of batch) {
      if (!this.isCurrentWrite(signal)) return;
      const current = () =>
        this.isCurrentWrite(signal) &&
        (this.sink.composerReceipt?.(pending.draftId) ?? null) === selection &&
        (selection !== null ||
          this.sink
            .pendingDeletesForHost(this.hostId)
            .some(
              (item) =>
                item.draftId === pending.draftId &&
                item.retract === pending.retract,
            ));
      const retry = async () => {
        if (!current()) return;
        if (pending.sentLanding) {
          await this.sink.retryLandingSend?.(pending.draftId);
          return;
        }
        const outcome = pending.retract
          ? await this.retractOnHostOutcome(pending.draftId)
          : await this.deleteOnHostOutcome(pending.draftId, null);
        if (outcome !== "failed" && current())
          this.sink.settleDelete(this.hostId, pending.draftId, outcome);
      };
      const saving = pendingPhoneDraftWrite(pending.draftId);
      if (saving !== null && !(await saving)) {
        afterPhoneDraftSave(pending.draftId, () => {
          void retry();
        });
        continue;
      }
      await retry();
    }
  }

  private scheduleRetry(draftId: string): void {
    const retries = this.pending.get(draftId)?.retryCount ?? 0;
    const entry = this.sendAfter(draftId, this.retryWait(retries));
    if (entry !== null) entry.retryCount += 1;
  }

  private sendAfter(draftId: string, wait: number): PendingFlush | null {
    if (this.closed || this.capabilityMissing) return null;
    const now = this.now();
    const existing = this.pending.get(draftId);
    const entry: PendingFlush = existing ?? {
      draftId,
      timer: null,
      firstScheduledAt: now,
      retryCount: 0,
    };
    if (existing === undefined) this.pending.set(draftId, entry);
    if (entry.timer !== null) clearTimeout(entry.timer);
    const signal = draftMirrorWriteSignal();
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.upsertDirty([draftId], signal);
    }, wait);
    return entry;
  }

  private retryWait(earlierRetries: number): number {
    return Math.min(
      this.timing.retryBackoffMs * 2 ** Math.min(earlierRetries, 8),
      this.timing.maxRetryBackoffMs,
    );
  }

  private sendFlushFrame(
    draftIds: ReadonlyArray<string>,
    signal: AbortSignal,
  ): void {
    const session = this.streamSession;
    if (session === null) return;
    session.sendClientFrame(
      guardHostDispatch(
        {
          kind: "flush",
          hasBinaryPayload: false,
          draftIds: [...draftIds],
        },
        () => draftMirrorWriteIsCurrent(signal),
      ),
      null,
    );
  }

  private markUnsupported(): void {
    this.capabilityMissing = true;
    this.markStopped();
    this.clearAllTimers();
    this.closeSubscribe();
    for (const pending of this.sink.pendingDeletesForHost(this.hostId)) {
      this.sink.settleDelete(this.hostId, pending.draftId, "unsupported");
    }
  }

  /**
   * Apply the listing's live rows. `false` means this bootstrap was superseded
   * part way through and its caller must stop - NOT that the listing was empty.
   *
   * Each apply awaits its own blob read, and this session can be closed - by a
   * sign-out, a user switch, or an ordinary release - inside any one of them.
   * The loop used to simply carry on: the interrupted row was dropped by the
   * apply's own guard and the NEXT row then captured whatever identity now held
   * the window, installing one account's private draft under another. A guard
   * inside the apply cannot see that, because by then it is a fresh call with a
   * fresh capture.
   *
   * ONE check, immediately after the await, covers both halves - and it is
   * placed there rather than at the top of the iteration on purpose. That
   * await is the only one in this loop that resumes (a recorded failure only
   * stops it), so between the end of one iteration and
   * the start of the next nothing else can run; a check at the top of the body
   * could never observe anything this one had not already observed, which makes
   * it an inert guard that reads as load-bearing. Stopping here also stops the
   * caller, which is the half that was missing: closing during the LAST row
   * reached `rememberIncomingSynced`, the tombstones and the absence sweep,
   * with the apply itself correctly abandoned.
   *
   * The loop waits for each row's reads, not its install, so the rows land
   * together rather than one install after another: the listing installs the
   * rows queued so far before a row's apply waits across a task, and when the
   * loop ends, however it ends, and acknowledges them together once every
   * install has landed. A row is acknowledged only
   * once its install has landed - the install tells a newer revision from an
   * echo of the one it holds, and an acknowledgement ahead of it would erase
   * the difference - and only while this bootstrap still holds the window.
   *
   * Each question to the main process stops the window until it is answered,
   * so none is asked per row: `stillHeld` is what the window knows by itself,
   * and the listing asks for the rows it installs together.
   */
  private async applyListedRows(
    drafts: ReadonlyArray<DraftDocument>,
    { stillHeld, stillCurrent }: ListingGuards,
    bootOwner: string | null,
    listedIds: Set<string>,
  ): Promise<boolean> {
    const listing = this.sink.openListing({
      storeId: this.listedStoreId,
      draftIds: drafts.map((document) => document.draftId),
      stillCurrent,
    });
    const queued: Array<{
      readonly document: DraftDocument;
      readonly landed: Promise<boolean>;
    }> = [];
    // The first row whose install failed after the loop moved past it. The
    // loop stops at the next row (a row the listing installs with others is
    // seen at the row after that install); the rows that landed are still
    // acknowledged, and then the listing fails.
    const failure: { first: QueuedDraftUpsert["installed"] | null } = {
      first: null,
    };
    try {
      for (const document of drafts) {
        listedIds.add(document.draftId);
        // A live frame may also have arrived during an earlier row's reads.
        if (
          this.retiredDraftIds.has(document.draftId) ||
          this.revisionOfHeld(document.draftId) > document.revision
        )
          continue;
        const row = this.holdRow(document, this.snapshotSeq);
        // An imported draft can first become dirty during this install.
        if (document.kind === "landing") row.competingLanding = document;
        if (this.sink.isDirty(document.draftId)) {
          this.keepComposer(document);
          if (document.kind === "chat-composer")
            this.checkedComposers.add(document.draftId);
          continue;
        }
        if (failure.first !== null) break;
        const { installed } = await listing.queueUpsert(
          document,
          () =>
            stillHeld() &&
            this.held.get(document.draftId) === row &&
            !this.retiredDraftIds.has(document.draftId),
          bootOwner,
        );
        queued.push({
          document,
          landed: installed.then(
            (taken) => {
              if (taken === false) row.uninstalled = "refused";
              return taken !== false;
            },
            (error: unknown) => {
              row.uninstalled = "refused";
              // This browser has no room to keep the draft. The computer has
              // it, and listing it again would find no more room.
              if (!storageIsFull(error)) failure.first ??= installed;
              return false;
            },
          ),
        });
        if (!stillHeld()) return false;
      }
    } finally {
      listing.install();
    }
    if (queued.length === 0) return true;
    const landed = await Promise.all(queued.map((row) => row.landed));
    if (stillCurrent()) {
      const allowed =
        listing.allowedSyncs?.(
          queued.flatMap(({ document }, i) =>
            landed[i] ? [document.draftId] : [],
          ),
        ) ?? null;
      listing.rememberSynced(
        queued.flatMap(({ document }, index) => {
          const sync = landed[index]
            ? this.incomingSync(document, allowed)
            : null;
          if (sync === null) return [];
          this.rememberInstalledRevision(document.draftId, document.revision);
          if (
            this.listedStoreId &&
            document.kind === "chat-composer" &&
            document.origin === "own" &&
            document.ownerHostId === this.hostId &&
            document.revision > 0 &&
            canCheckDraftDelete(this.hostId, document.draftId)
          ) {
            const held = this.held.get(document.draftId);
            const lifetime = captureDraftOwnerLifetime();
            if (
              held?.kind === "row" &&
              held.revision === document.revision &&
              held.storeSeq === this.snapshotSeq &&
              lifetime &&
              lifetime.owner === bootOwner
            ) {
              held.deleteWitness = {
                lifetime,
                hostId: this.hostId,
                draftId: document.draftId,
                storeId: this.listedStoreId,
                expectedRevision: document.revision,
              };
            }
          }
          return [sync];
        }),
      );
    }
    if (failure.first !== null) await failure.first;
    return true;
  }

  /**
   * List tombstones once for clean ids `holding` gained while `drafts.list` or
   * `applyListedRows` was in flight (`false` when this bootstrap was superseded).
   * Skipped when the first listing already returned unfiltered tombstones.
   */
  private async applyGainedTombstones(input: {
    readonly named: ReadonlySet<string> | null;
    readonly listedTombstones: ReadonlyArray<DraftListTombstone>;
    readonly holding: ReadonlySet<string>;
    readonly listedIds: Set<string>;
    readonly stillCurrent: () => boolean;
  }): Promise<boolean> {
    const { named, listedTombstones, holding, listedIds } = input;
    if (
      named === null ||
      !listedTombstones.every((tombstone) => named.has(tombstone.draftId))
    ) {
      return true;
    }
    const gained = this.collectGainedCleanIds(holding, named, listedIds);
    if (gained.size === 0) return true;
    const extra = await this.rpc.list(
      gained.size > DRAFTS_LIST_NAMED_IDS_MAX ? null : gained,
    );
    if (!input.stillCurrent() || !this.sameSnapshotStore(extra)) return false;
    for (const draft of extra.drafts) {
      listedIds.add(draft.draftId);
    }
    this.applyListedTombstones(
      extra.tombstones,
      extra.snapshotSeq,
      listedIds,
      this.sink.heldDraftIds(),
    );
    return true;
  }

  private collectGainedCleanIds(
    holding: ReadonlySet<string>,
    named: ReadonlySet<string>,
    listedIds: ReadonlySet<string>,
  ): Set<string> {
    const gained = new Set<string>();
    for (const draftId of holding) {
      if (
        named.has(draftId) ||
        listedIds.has(draftId) ||
        this.sink.isDirty(draftId) ||
        this.retiredDraftIds.has(draftId)
      ) {
        continue;
      }
      gained.add(draftId);
    }
    return gained;
  }

  /**
   * Apply the listing's tombstones for ids `holding` holds as held deletes.
   * Synchronous throughout, so the caller's guard before it still holds at the
   * end of it. A frame applied while live rows were installing can already hold
   * a newer revision in `this.held`; an older tombstone does not overwrite it.
   */
  private applyListedTombstones(
    tombstones: ReadonlyArray<DraftListTombstone>,
    snapshotSeq: number,
    listedIds: Set<string>,
    holding: ReadonlySet<string>,
  ): void {
    for (const tombstone of tombstones) {
      if (!holding.has(tombstone.draftId)) continue;
      listedIds.add(tombstone.draftId);
      const current = this.held.get(tombstone.draftId);
      if (
        current !== undefined &&
        current.kind !== "absent" &&
        tombstone.revision <= current.revision
      ) {
        continue;
      }
      this.applyTombstone(tombstone, snapshotSeq);
    }
  }

  private isAbandoned(): boolean {
    return this.closed || this.capabilityMissing;
  }

  private revisionOfHeld(draftId: string): number {
    const held = this.held.get(draftId);
    if (held === undefined || held.kind === "absent") return 0;
    return held.revision;
  }

  private clearTimer(draftId: string): void {
    const entry = this.pending.get(draftId);
    if (entry === undefined) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.pending.delete(draftId);
  }

  private clearAllTimers(): void {
    for (const entry of this.pending.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    this.pending.clear();
  }
}

/** With several drafts for one chat, question or dialog, the latest is taken. */
function newestFirst(drafts: readonly DraftDocument[]): DraftDocument[] {
  return [
    ...drafts.filter(({ kind }) => kind === "landing"),
    ...drafts
      .filter(({ kind }) => kind !== "landing")
      .sort((left, right) => right.lastTouchedAt - left.lastTouchedAt),
  ];
}
