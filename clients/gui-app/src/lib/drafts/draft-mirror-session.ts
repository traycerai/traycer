import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { TimerHandle } from "@traycer-clients/shared/host-transport/timer-handle";
import {
  draftsSubscribeServerFrameSchemaV11,
  type DraftDocument,
  type DraftHeldRevisionState,
  type DraftListTombstone,
  type DraftWrite,
  type DraftsDeleteResponse,
  type DraftsRetractResponse,
  type DraftsListResponse,
  type DraftsSubscribeServerFrameV11,
  type DraftsUpsertResponse,
} from "@traycer/protocol/host";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  isDraftsCapabilityMissing,
  isDraftUpdateRequired,
} from "./draft-capability";
import {
  currentDraftBlobOwnerId,
  forgetBlobUnsupportedHost,
  forgetConfirmedDraftBlobs,
} from "./draft-blob-transport";
import { DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS } from "./draft-blob-transport-budget";
import { forgetCloudDraftPayloadUnsupportedHost } from "./cloud-draft-image-recovery";
import { clientDraftSubscribeFrameApplies } from "./draft-subscribe-apply";
import {
  DEFAULT_DRAFT_MIRROR_TIMING,
  type DraftMirrorTiming,
} from "./draft-mirror-timing";

export interface DraftDirtyWrite {
  readonly write: DraftWrite;
  readonly generation: number;
}

/**
 * A request the sink still owes a host for a retired id: a `drafts.delete`
 * of a row that host owns, or (`retract`) a `drafts.retract` of a cloud row
 * it does not, retried on the same schedule until the host answers.
 */
export interface PendingHostDelete {
  readonly draftId: string;
  readonly retract: boolean;
}

export interface DraftMirrorSink {
  isDirty(draftId: string): boolean;
  isDeletePending(draftId: string): boolean;
  pendingDeletesForHost(hostId: string): readonly PendingHostDelete[];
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
  applyUpsert(document: DraftDocument, servingHostId: string): Promise<void>;
  applyDelete(
    draftId: string,
    servingHostId: string,
    ownerUserId: string | null,
    scopeId: string | null,
  ): void;
  readonly retainComposerEditAfterDelete?: (draftId: string) => boolean;
  collectDirtyWrites(hostId: string): Promise<readonly DraftDirtyWrite[]>;
  readonly resolveComposerSave?: (
    draftId: string,
  ) => RoutedComposerSave | null | undefined;
  readonly dialogWriteActive?: (draftId: string) => boolean;
  readonly waitForReleasedDraftOperations?: (
    draftId: string,
  ) => Promise<void> | undefined;
  readonly trackReleasedDraftOperation?: (
    account: string | null,
    draftId: string,
    operation: Promise<unknown>,
    cancelPreparation: () => void,
  ) => void;
  readonly dialogDraftDrained?: (draftId: string) => void;
  readonly retryRoutedDraft?: (draftId: string) => void;
  readonly acknowledgeComposerSave?: (
    document: DraftDocument,
    servingHostId: string,
  ) => void;
  readonly flushWholeDrafts?: (
    wanted: ReadonlySet<string> | null,
  ) => Promise<readonly string[]>;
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
    route: {
      readonly ownerHostId: string | null;
      readonly servingHostId: string;
    },
  ): void;
  prepareWrite(
    hostId: string,
    write: DraftWrite,
    signal: AbortSignal | undefined,
  ): Promise<DraftWrite | null>;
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
  readonly applyListedScope?: (hostId: string, scopeId: string | null) => void;
}

export interface DraftsHostRpc {
  list(): Promise<DraftsListResponse>;
  upsert(write: DraftWrite): Promise<DraftsUpsertResponse>;
  delete(draftId: string): Promise<DraftsDeleteResponse>;
  retract(draftId: string): Promise<DraftsRetractResponse>;
}

export interface DraftsStreamSubscribe {
  subscribe(
    method: "drafts.subscribe",
    params: Record<string, never>,
  ): IStreamSession;
}

export interface DraftMirrorSessionOptions {
  readonly hostId: string;
  readonly rpc: DraftsHostRpc;
  readonly streamClient: DraftsStreamSubscribe;
  readonly sink: DraftMirrorSink;
  readonly timing: Partial<DraftMirrorTiming> | undefined;
  readonly now: (() => number) | undefined;
  readonly composerSends?: DraftSendChain;
}

type PendingFlush = {
  readonly draftId: string;
  timer: TimerHandle | null;
  firstScheduledAt: number;
  retryCount: number;
};

/** One active write and at most one latest, not-yet-started snapshot. */
type PendingSend = {
  promise: Promise<void>;
  highestGeneration: number;
  next: ((pending: PendingSend) => Promise<void>) | null;
  preparation: AbortController | null;
};

export type DraftSendChain = Map<string, PendingSend>;

export interface RoutedComposerSave {
  readonly session: DraftMirrorSession;
  readonly entry: DraftDirtyWrite;
  readonly isCurrent: () => boolean;
  readonly canAcknowledge: () => boolean;
  readonly stampRefusal: () => () => boolean;
}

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
export class DraftMirrorSession {
  readonly hostId: string;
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
  private readonly sendChain: DraftSendChain = new Map();
  private readonly composerSends: DraftSendChain | undefined;
  private readonly dialogPreparations = new Set<AbortController>();
  private readonly listedOwnDrafts = new Set<string>();
  private readonly deleteChain = new Map<string, Promise<DraftDeleteOutcome>>();
  private readonly retiredDraftIds = new Set<string>();

  private snapshotSeq = 0;
  private listedScopeId: string | null = null;
  private scopeFrameEpoch = 0;
  private readonly held = new Map<string, DraftHeldRevisionState>();
  private readonly pending = new Map<string, PendingFlush>();
  private streamSession: IStreamSession | null = null;
  private closed = false;
  /** See `start()`: the account this session was established for. */
  private sessionOwner: string | null = null;
  private capabilityMissing = false;
  private bootGeneration = 0;
  private bootPromise: Promise<void> | null = null;
  private sawSubscribeOpen = false;

  constructor(options: DraftMirrorSessionOptions) {
    this.hostId = options.hostId;
    this.composerSends = options.composerSends;
    this.rpc = options.rpc;
    this.streamClient = options.streamClient;
    this.sink = options.sink;
    this.timing = {
      ...DEFAULT_DRAFT_MIRROR_TIMING,
      ...(options.timing ?? {}),
    };
    this.now = options.now ?? Date.now;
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
    this.sessionOwner = currentDraftBlobOwnerId();
    void this.bootstrap();
  }

  /**
   * Has the account this session was started for gone away? Frames delivered
   * after that are A's, whoever holds the window now.
   */
  private sessionOwnerChanged(): boolean {
    return currentDraftBlobOwnerId() !== this.sessionOwner;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.dialogPreparations) pending.abort();
    // Fence the blob memo too, not just the bootstrap generation. An upload
    // already on the wire when this mirror closes can be acknowledged
    // afterwards, and without this that late ACK re-confirmed a digest for a
    // connection that no longer exists - leaving the send gate confident about
    // bytes on a host this client has stopped talking to. Losing host
    // readiness closes the mirror without any later acquisition, so relying on
    // the next acquire to clear it left that whole lifetime unfenced.
    forgetConfirmedDraftBlobs(this.hostId);
    this.bootGeneration += 1;
    this.clearAllTimers();
    this.sendChain.clear();
    this.streamSession?.close();
    this.streamSession = null;
  }

  noteDirty(draftId: string): void {
    if (this.isAbandoned() || this.writeIsRetired(draftId)) return;
    this.schedule(draftId);
  }

  async flush(draftIds: ReadonlyArray<string> | null): Promise<void> {
    if (this.closed || this.capabilityMissing) return;
    const ids = draftIds === null ? [...this.pending.keys()] : [...draftIds];
    for (const draftId of ids) {
      this.clearTimer(draftId);
    }
    await this.upsertDirty(ids);
    // Host treats `draftIds: []` as "publish every dirty draft". Never send
    // that sentinel from a client with nothing pending (the host half is being
    // made a no-op too; both sides stay defensive).
    if (ids.length === 0 || this.hostId === POOL_HOST_ID) return;
    this.sendFlushFrame(ids);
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
    try {
      const prepared = await this.sink.prepareWrite(
        this.hostId,
        write,
        undefined,
      );
      if (prepared === null) return;
      const response = await this.rpc.upsert(prepared);
      this.held.set(response.draft.draftId, {
        kind: "row",
        revision: response.draft.revision,
      });
      await this.sink.applyUpsert(response.draft, this.hostId);
      this.sink.rememberSynced(
        response.draft.draftId,
        response.draft.revision,
        Number.POSITIVE_INFINITY,
        { ownerHostId: response.draft.ownerHostId, servingHostId: this.hostId },
      );
    } catch (error: unknown) {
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
    return (await this.deleteOnHostOutcome(draftId)) !== "failed";
  }

  /**
   * `deleteOnHost` with the host's answer kept apart: `absent` (the host
   * does not hold the row) is "done" for the send; the sink decides what
   * it means for the receipt.
   */
  async deleteOnHostOutcome(draftId: string): Promise<DraftDeleteOutcome> {
    return this.removeOnHost(draftId, () => this.runDeleteOnHost(draftId));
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
    return this.removeOnHost(draftId, () => this.runRetractOnHost(draftId));
  }

  private removeOnHost(
    draftId: string,
    run: () => Promise<DraftDeleteOutcome>,
  ): Promise<DraftDeleteOutcome> {
    this.retiredDraftIds.add(draftId);
    this.clearTimer(draftId);
    const shared = this.composerSends?.get(this.composerSendKey(draftId));
    if (shared !== undefined) shared.preparation?.abort();
    const pending = shared ?? this.sendChain.get(draftId);
    if (pending !== undefined) pending.next = null;
    const outstanding = this.deleteChain.get(draftId);
    if (outstanding !== undefined) return outstanding;
    const removing = run().finally(() => {
      if (this.deleteChain.get(draftId) === removing) {
        this.deleteChain.delete(draftId);
      }
    });
    this.deleteChain.set(draftId, removing);
    this.sink.trackReleasedDraftOperation?.(
      this.sessionOwner,
      draftId,
      removing,
      () => undefined,
    );
    return removing;
  }

  private async runRetractOnHost(draftId: string): Promise<DraftDeleteOutcome> {
    this.clearTimer(draftId);
    const handover = this.sink.waitForReleasedDraftOperations?.(draftId);
    if (handover !== undefined) await handover;
    await this.pendingSend(draftId)?.promise;
    if (this.closed) return "failed";
    if (this.capabilityMissing) return "unsupported";
    try {
      const response = await this.rpc.retract(draftId);
      return response.retracted ? "deleted" : "absent";
    } catch (error: unknown) {
      if (isDraftsCapabilityMissing(error)) return "unsupported";
      appLogger.warn("[draft-mirror] drafts.retract failed", {
        error: describeLogError(error),
      });
      return "failed";
    }
  }

  private async runDeleteOnHost(draftId: string): Promise<DraftDeleteOutcome> {
    this.clearTimer(draftId);
    // An upsert may already have passed its send-time fence. Serialize the
    // tombstone behind it so the host can never observe create-after-delete.
    const handover = this.sink.waitForReleasedDraftOperations?.(draftId);
    if (handover !== undefined) await handover;
    await this.pendingSend(draftId)?.promise;
    if (this.closed) return "failed";
    if (this.capabilityMissing) return "unsupported";
    try {
      const response = await this.rpc.delete(draftId);
      if (!response.deleted) return "absent";
      this.held.set(draftId, {
        kind: "tombstone",
        revision: this.revisionOfHeld(draftId) + 1,
        storeSeq: this.snapshotSeq,
      });
      this.sink.rememberSynced(draftId, 0, Number.POSITIVE_INFINITY, {
        ownerHostId: null,
        servingHostId: this.hostId,
      });
      return "deleted";
    } catch (error: unknown) {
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

  private async bootstrap(): Promise<void> {
    if (this.bootPromise !== null) return this.bootPromise;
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
    forgetBlobUnsupportedHost(this.hostId);
    forgetCloudDraftPayloadUnsupportedHost(this.hostId);
    const generation = this.bootGeneration;
    this.bootPromise = this.runBootstrap(generation).finally(() => {
      if (this.bootGeneration === generation) this.bootPromise = null;
    });
    return this.bootPromise;
  }

  private async runBootstrap(generation: number): Promise<void> {
    if (this.closed || generation !== this.bootGeneration) return;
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
    const scopeFrameEpoch = this.scopeFrameEpoch;
    try {
      const listed = await this.rpc.list();
      if (
        this.isSupersededBoot(generation, bootOwner) ||
        (this.hostId === POOL_HOST_ID &&
          this.scopeFrameEpoch !== scopeFrameEpoch)
      )
        return;
      this.snapshotSeq = listed.snapshotSeq;
      this.listedScopeId = listed.scopeId ?? null;
      this.sink.applyListedScope?.(this.hostId, this.listedScopeId);
      this.listedOwnDrafts.clear();
      this.held.clear();
      const listedIds = new Set<string>();
      if (
        !(await this.applyListedRows(
          listed.drafts,
          generation,
          bootOwner,
          listedIds,
        ))
      ) {
        return;
      }
      // AWAITING the loop is itself a suspension point, whatever the loop did.
      // Its own guard fires after each row's apply, so it cannot answer for the
      // hop this `await` opens on the way out - and that hop is the whole story
      // when the loop had nothing to await: an empty listing, or one whose rows
      // are all dirty, still yields here, and a close landing in that window
      // reached the tombstones and the absence sweep below.
      if (this.isSupersededBoot(generation, bootOwner)) return;
      this.applyListedTombstones(
        listed.tombstones,
        listed.snapshotSeq,
        listedIds,
      );
      // Absence from live rows is a mirror drop, not a content delete.
      // Tombstone ids are in `listedIds` so they are not also dropped.
      this.sink.dropAbsentFromList(this.hostId, listedIds);
      if (this.streamSession === null) this.openSubscribe();
      await this.retryPendingDeletes();
      await this.upsertDirty(null);
    } catch (error: unknown) {
      if (isDraftsCapabilityMissing(error)) {
        this.markUnsupported();
        return;
      }
      appLogger.warn("[draft-mirror] drafts.list failed; staying local", {
        error: describeLogError(error),
      });
    }
  }

  private openSubscribe(): void {
    if (this.closed || this.capabilityMissing) return;
    this.streamSession?.close();
    const session = this.streamClient.subscribe("drafts.subscribe", {});
    this.streamSession = session;
    session.onServerFrame((envelope) => {
      void this.handleServerFrame(envelope);
    });
    session.onStatusChange((status) => {
      if (this.closed) return;
      if (status !== "open") return;
      // The session re-declares on reconnect; we only re-list, never
      // re-subscribe. Skip the first open — start() already listed.
      if (!this.sawSubscribeOpen) {
        this.sawSubscribeOpen = true;
        return;
      }
      void this.bootstrap();
    });
  }

  private async handleServerFrame(envelope: {
    readonly kind: string;
    readonly hasBinaryPayload: boolean;
    readonly [key: string]: unknown;
  }): Promise<void> {
    if (this.isAbandoned() || this.sessionOwnerChanged()) return;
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
      if (
        this.hostId === POOL_HOST_ID &&
        this.listedScopeId !== frame.scopeId
      ) {
        this.scopeFrameEpoch += 1;
        this.held.clear();
        this.listedOwnDrafts.clear();
        this.snapshotSeq = 0;
      }
      this.listedScopeId = frame.scopeId;
      this.sink.applyCloudScope(this.hostId, frame.scopeId);
      return;
    }
    await this.applySubscribeFrame(frame);
  }

  private async applySubscribeFrame(
    frame: DraftsSubscribeServerFrameV11,
  ): Promise<void> {
    if (frame.kind !== "upsert" && frame.kind !== "delete") return;
    // Before anything is read OR written: this frame belongs to whoever this
    // stream was opened for, and if that account is gone the frame is not this
    // window's to apply. `closed` cannot answer it - the close is on its way.
    if (this.sessionOwnerChanged()) return;
    const localDirty =
      this.sink.isDirty(frame.draftId) &&
      !(
        frame.kind === "delete" &&
        (this.hostId === POOL_HOST_ID ||
          this.sink.retainComposerEditAfterDelete?.(frame.draftId))
      );
    const held = this.held.get(frame.draftId) ?? { kind: "absent" };
    const applies = clientDraftSubscribeFrameApplies({
      held,
      frame: { revision: frame.revision, storeSeq: frame.storeSeq },
      snapshotSeq: this.snapshotSeq,
      localDirty,
    });
    if (!applies) return;
    if (frame.kind === "upsert") {
      this.held.set(frame.draftId, {
        kind: "row",
        revision: frame.revision,
      });
      await this.sink.applyUpsert(frame.draft, this.hostId);
      // Re-checked on the far side of the apply's own awaits, like the
      // bootstrap's row loop: the switch can land inside the blob read.
      if (this.sessionOwnerChanged()) return;
      this.rememberIncomingSynced(frame.draft);
      return;
    }
    this.held.set(frame.draftId, {
      kind: "tombstone",
      revision: frame.revision,
      storeSeq: frame.storeSeq,
    });
    this.listedOwnDrafts.delete(frame.draftId);
    this.applyTombstone(frame.draftId);
    this.sink.rememberSynced(
      frame.draftId,
      frame.revision,
      Number.POSITIVE_INFINITY,
      { ownerHostId: null, servingHostId: this.hostId },
    );
  }

  private applyTombstone(draftId: string): void {
    this.sink.applyDelete(
      draftId,
      this.hostId,
      this.sessionOwner,
      this.listedScopeId,
    );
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
    const held = this.held.get(document.draftId);
    // Awaiting images can admit a newer frame or local edit. An old apply
    // must neither lower the frontier nor acknowledge those unsent edits.
    if (
      this.isAbandoned() ||
      this.writeIsRetired(document.draftId) ||
      held?.kind !== "row" ||
      held.revision !== document.revision ||
      this.sink.isDirty(document.draftId)
    )
      return;
    this.sink.rememberSynced(
      document.draftId,
      document.revision,
      Number.POSITIVE_INFINITY,
      { ownerHostId: document.ownerHostId, servingHostId: this.hostId },
    );
  }

  private armTimer(entry: PendingFlush): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    const elapsed = this.now() - entry.firstScheduledAt;
    const wait = Math.max(
      0,
      Math.min(this.timing.debounceMs, this.timing.maxWaitMs - elapsed),
    );
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.firstScheduledAt = this.now();
      void this.upsertDirty([entry.draftId]);
    }, wait);
  }

  private async upsertDirty(
    draftIds: ReadonlyArray<string> | null,
  ): Promise<void> {
    if (this.isAbandoned()) return;
    const wanted = draftIds === null ? null : new Set(draftIds);
    // Adopt lazily on the first debounced sync, not on mount.
    if (
      this.hostId === POOL_HOST_ID &&
      this.sink.flushWholeDrafts !== undefined
    ) {
      const retryIds = await this.sink.flushWholeDrafts(wanted);
      if (this.isAbandoned()) return;
      for (const draftId of retryIds) this.scheduleRetry(draftId);
    }
    await this.sink.adoptUnadoptedLandingDrafts(this.hostId, wanted);
    const writes = await this.sink.collectDirtyWrites(this.hostId);
    for (const entry of writes) {
      if (wanted !== null && !wanted.has(entry.write.draftId)) continue;
      if (this.isAbandoned()) return;
      await this.sendUpsert(entry);
    }
  }

  recheckCloudScope(): void {
    if (!this.isAbandoned() && !this.sessionOwnerChanged())
      void this.bootstrap();
  }

  retryRoutedDraft(draftId: string): void {
    if (this.acceptsDraftWrites()) this.scheduleRetry(draftId);
  }

  acceptsDraftWrites(): boolean {
    return !this.isAbandoned() && !this.sessionOwnerChanged();
  }

  hasListedOwnDraft(draftId: string): boolean {
    return this.acceptsDraftWrites() && this.listedOwnDrafts.has(draftId);
  }

  private composerSendKey(draftId: string): string {
    return JSON.stringify([this.sessionOwner, draftId]);
  }

  private pendingSend(draftId: string): PendingSend | undefined {
    return (
      this.composerSends?.get(this.composerSendKey(draftId)) ??
      this.sendChain.get(draftId)
    );
  }

  /**
   * One draft's latest upsert, replacing any snapshot still waiting to send.
   * Collection order and send order are not the same order, so a body an
   * equal-or-newer generation already covers is dropped rather than queued
   * behind it - re-sending it would hand the host the older document last.
   */
  private sendUpsert(entry: DraftDirtyWrite): Promise<void> {
    const draftId = entry.write.draftId;
    if (this.writeIsRetired(draftId)) return Promise.resolve();
    const shared =
      entry.write.kind === "chat-composer" &&
      this.sink.dialogWriteActive?.(draftId) === true
        ? this.composerSends
        : undefined;
    const queue = shared ?? this.sendChain;
    const key = shared === undefined ? draftId : this.composerSendKey(draftId);
    const run = async (pending: PendingSend) => {
      if (shared === undefined) {
        await this.runUpsert(entry, undefined, pending);
        return;
      }
      await this.runQueuedDialogUpsert(draftId, pending);
    };
    const outstanding = queue.get(key);
    if (outstanding !== undefined) {
      if (
        outstanding.highestGeneration < entry.generation ||
        (shared !== undefined &&
          outstanding.highestGeneration === entry.generation)
      ) {
        outstanding.highestGeneration = entry.generation;
        outstanding.next = run;
      }
      return outstanding.promise;
    }
    const pending: PendingSend = {
      promise: Promise.resolve(),
      highestGeneration: entry.generation,
      next: run,
      preparation: null,
    };
    const release = () => {
      if (queue.get(key) !== pending) return;
      queue.delete(key);
      if (shared !== undefined && !this.sessionOwnerChanged())
        this.sink.dialogDraftDrained?.(draftId);
    };
    pending.promise = Promise.resolve()
      .then(async () => {
        while (pending.next !== null) {
          const next = pending.next;
          pending.next = null;
          await next(pending);
        }
        release();
      })
      .finally(release);
    queue.set(key, pending);
    if (shared === undefined && entry.write.kind === "chat-composer")
      this.sink.trackReleasedDraftOperation?.(
        this.sessionOwner,
        draftId,
        pending.promise,
        () => pending.preparation?.abort(),
      );
    return pending.promise;
  }

  private async runQueuedDialogUpsert(
    draftId: string,
    pending: PendingSend,
  ): Promise<void> {
    await this.sink.waitForReleasedDraftOperations?.(draftId);
    while (!this.sessionOwnerChanged() && !this.writeIsRetired(draftId)) {
      const route = this.sink.resolveComposerSave?.(draftId);
      if (route === undefined || route === null) {
        if (route === null && !this.isAbandoned() && this.sink.isDirty(draftId))
          this.scheduleRetry(draftId);
        return;
      }
      if (await route.session.runUpsert(route.entry, route, pending)) return;
    }
  }

  private async prepareUpsert(
    entry: DraftDirtyWrite,
    pending: PendingSend,
    routed: boolean,
  ): Promise<DraftWrite | null> {
    const controller = new AbortController();
    pending.preparation = controller;
    if (routed) this.dialogPreparations.add(controller);
    const deadline = routed
      ? composeRequestAbort(
          controller.signal,
          DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS + 15_000,
        )
      : undefined;
    const signal = deadline?.signal ?? controller.signal;
    try {
      return await untilAborted(
        this.sink.prepareWrite(this.hostId, entry.write, signal),
        signal,
      );
    } catch (error: unknown) {
      if (signal.aborted) return null;
      throw error;
    } finally {
      deadline?.clear();
      pending.preparation = null;
      this.dialogPreparations.delete(controller);
    }
  }

  private upsertDisposition(
    write: DraftWrite,
    route: RoutedComposerSave | undefined,
  ): boolean | undefined {
    if (this.writeIsRetired(write.draftId)) return true;
    if (route !== undefined) {
      if (!route.isCurrent() || this.isAbandoned()) return false;
      return undefined;
    }
    if (this.isAbandoned()) return true;
    return write.kind === "chat-composer" &&
      this.sink.dialogWriteActive?.(write.draftId) === true
      ? true
      : undefined;
  }

  private async runUpsert(
    entry: DraftDirtyWrite,
    route: RoutedComposerSave | undefined,
    pending: PendingSend,
  ): Promise<boolean> {
    const draftId = entry.write.draftId;
    const before = this.upsertDisposition(entry.write, route);
    if (before !== undefined) return before;
    let refuse: (() => boolean) | undefined;
    let dispatched = false;
    try {
      const prepared = await this.prepareUpsert(
        entry,
        pending,
        route !== undefined,
      );
      const after = this.upsertDisposition(entry.write, route);
      if (after !== undefined) return after;
      if (prepared === null) {
        if (route !== undefined && this.sink.isDirty(draftId))
          this.scheduleRetry(draftId);
        return true;
      }
      refuse = route?.stampRefusal();
      dispatched = true;
      const response = await this.rpc.upsert(prepared);
      if (route?.canAcknowledge() !== false) {
        await this.acknowledgeUpsert(entry, prepared, response.draft, route);
      } else if (this.sink.isDirty(draftId)) {
        this.sink.retryRoutedDraft?.(draftId);
      }
    } catch (error: unknown) {
      this.handleUpsertFailure(draftId, error, route, refuse);
    } finally {
      if (
        dispatched &&
        route !== undefined &&
        pending.highestGeneration <= entry.generation
      )
        pending.next = null;
    }
    return true;
  }

  private handleUpsertFailure(
    draftId: string,
    error: unknown,
    route: RoutedComposerSave | undefined,
    refuse: (() => boolean) | undefined,
  ): void {
    if (isDraftsCapabilityMissing(error)) {
      this.markUnsupported();
      return;
    }
    if (isDraftUpdateRequired(error) && refuse?.()) {
      this.clearTimer(draftId);
      return;
    }
    appLogger.warn("[draft-mirror] drafts.upsert failed; staying local", {
      error: describeLogError(error),
    });
    if (!this.writeIsRetired(draftId) && this.sink.isDirty(draftId)) {
      if (route === undefined) this.scheduleRetry(draftId);
      else this.sink.retryRoutedDraft?.(draftId);
    }
  }

  private async acknowledgeUpsert(
    entry: DraftDirtyWrite,
    prepared: DraftWrite,
    document: DraftDocument,
    route: RoutedComposerSave | undefined,
  ): Promise<void> {
    const draftId = entry.write.draftId;
    if (route === undefined && this.isAbandoned()) return;
    // A committed write still advances the host frontier after retirement.
    // Deletion derives its tombstone from this frontier, and another stream
    // may already have delivered a newer row or tombstone while RPC awaited.
    if (document.revision > this.revisionOfHeld(draftId)) {
      this.held.set(draftId, {
        kind: "row",
        revision: document.revision,
      });
    }
    if (this.writeIsRetired(draftId)) return;
    this.sink.acknowledgeComposerSave?.(document, this.hostId);
    this.sink.rememberSynced(
      document.draftId,
      document.revision,
      entry.generation,
      { ownerHostId: document.ownerHostId, servingHostId: this.hostId },
    );
    if (
      this.hostId === POOL_HOST_ID &&
      document.kind === "chat-composer" &&
      prepared.kind === "chat-composer" &&
      (prepared.lastTouchedAt !== document.lastTouchedAt ||
        JSON.stringify(prepared.portable.content) !==
          JSON.stringify(document.portable.content))
    ) {
      await this.sink.applyUpsert(document, this.hostId);
    }
    // `clearTimer`, not `pending.delete`: `schedule()` can have re-armed
    // this draft while the upsert was in flight, and a bare map delete
    // leaves that handle out of `clearAllTimers()`'s reach - it would then
    // fire after `close()`.
    this.clearTimer(draftId);
    if (this.sink.isDirty(document.draftId)) {
      if (route === undefined) this.schedule(document.draftId);
      else this.sink.retryRoutedDraft?.(document.draftId);
    }
  }

  private writeIsRetired(draftId: string): boolean {
    return (
      this.retiredDraftIds.has(draftId) || this.sink.isDeletePending(draftId)
    );
  }

  private async retryPendingDeletes(): Promise<void> {
    for (const pending of this.sink.pendingDeletesForHost(this.hostId)) {
      const outcome = pending.retract
        ? await this.retractOnHostOutcome(pending.draftId)
        : await this.deleteOnHostOutcome(pending.draftId);
      if (outcome !== "failed") {
        this.sink.settleDelete(this.hostId, pending.draftId, outcome);
      }
    }
  }

  private scheduleRetry(draftId: string): void {
    if (this.closed || this.capabilityMissing) return;
    const now = this.now();
    const existing = this.pending.get(draftId);
    const entry: PendingFlush = existing ?? {
      draftId,
      timer: null,
      firstScheduledAt: now,
      retryCount: 0,
    };
    if (existing === undefined) this.pending.set(draftId, entry);
    entry.retryCount += 1;
    if (entry.timer !== null) clearTimeout(entry.timer);
    const shift = Math.min(entry.retryCount - 1, 8);
    const wait = Math.min(
      this.timing.retryBackoffMs * 2 ** shift,
      this.timing.maxRetryBackoffMs,
    );
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.upsertDirty([draftId]);
    }, wait);
  }

  private sendFlushFrame(draftIds: ReadonlyArray<string>): void {
    const session = this.streamSession;
    if (session === null) return;
    session.sendClientFrame(
      {
        kind: "flush",
        hasBinaryPayload: false,
        draftIds: [...draftIds],
      },
      null,
    );
  }

  private markUnsupported(): void {
    this.capabilityMissing = true;
    this.clearAllTimers();
    this.streamSession?.close();
    this.streamSession = null;
    for (const pending of this.sink.pendingDeletesForHost(this.hostId)) {
      this.sink.settleDelete(this.hostId, pending.draftId, "unsupported");
    }
  }

  /**
   * Has this bootstrap lost the right to mutate anything? Either the session
   * closed under it, or a newer bootstrap superseded it. Both answers mean the
   * same thing to every caller, and every caller is on the far side of an
   * await.
   */
  private isSupersededBoot(
    generation: number,
    bootOwner: string | null,
  ): boolean {
    if (this.isClosed() || generation !== this.bootGeneration) return true;
    return currentDraftBlobOwnerId() !== bootOwner;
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
   * placed there rather than at the top of the iteration on purpose. That apply
   * is the only await in this loop, so between the end of one iteration and the
   * start of the next nothing else can run; a check at the top of the body
   * could never observe anything this one had not already observed, which makes
   * it an inert guard that reads as load-bearing. Stopping here also stops the
   * caller, which is the half that was missing: closing during the LAST row
   * reached `rememberIncomingSynced`, the tombstones and the absence sweep,
   * with the apply itself correctly abandoned.
   */
  private async applyListedRows(
    drafts: ReadonlyArray<DraftDocument>,
    generation: number,
    bootOwner: string | null,
    listedIds: Set<string>,
  ): Promise<boolean> {
    for (const document of drafts) {
      listedIds.add(document.draftId);
      if (document.ownerHostId === this.hostId)
        this.listedOwnDrafts.add(document.draftId);
      this.held.set(document.draftId, {
        kind: "row",
        revision: document.revision,
      });
      if (this.sink.isDirty(document.draftId)) continue;
      await this.sink.applyUpsert(document, this.hostId);
      if (this.isSupersededBoot(generation, bootOwner)) return false;
      this.rememberIncomingSynced(document);
    }
    return true;
  }

  /**
   * Apply the listing's tombstones as held deletes. Synchronous throughout, so
   * the caller's guard before it still holds at the end of it.
   */
  private applyListedTombstones(
    tombstones: ReadonlyArray<DraftListTombstone>,
    snapshotSeq: number,
    listedIds: Set<string>,
  ): void {
    for (const tombstone of tombstones) {
      listedIds.add(tombstone.draftId);
      this.held.set(tombstone.draftId, {
        kind: "tombstone",
        revision: tombstone.revision,
        storeSeq: snapshotSeq,
      });
      if (
        this.sink.isDirty(tombstone.draftId) &&
        this.hostId !== POOL_HOST_ID &&
        !this.sink.retainComposerEditAfterDelete?.(tombstone.draftId)
      )
        continue;
      this.applyTombstone(tombstone.draftId);
      this.sink.rememberSynced(
        tombstone.draftId,
        tombstone.revision,
        Number.POSITIVE_INFINITY,
        { ownerHostId: null, servingHostId: this.hostId },
      );
    }
  }

  /**
   * Read through a method so post-await checks are not CFA-narrowed to
   * the pre-await `false`. `close()` / `markUnsupported()` can run
   * while `list`/`upsert` are in flight.
   */
  private isClosed(): boolean {
    return this.closed;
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
