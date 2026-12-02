import { parseLandingDraft } from "../../ipc-contracts/window-state-parsers";
import {
  applyLandingDraftLineageEdits,
  landingDraftKeysToPrune,
  type LandingDraftLineage,
  type LandingDraftLineageEdit,
} from "@traycer-clients/shared/landing-draft-lineage";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { randomUUID } from "node:crypto";
import { movedTabLayout } from "./moved-tab-layout";
import { EventEmitter } from "node:events";
import type {
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStateCapabilities,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
} from "../../ipc-contracts/window-types";
import type { DesktopStateStore } from "./desktop-state-store";

export interface PerWindowStateChange {
  readonly windowId: string;
  readonly snapshot: PerWindowSnapshot;
  /**
   * Only renderer-authored updates can be echoes; `landing-restore` is main
   * letting back drafts it held while the import ledger could not be read.
   */
  readonly origin:
    | "update"
    | "clear"
    | "landing-transfer"
    | "landing-restore"
    | "landing-delivered";
}

/** The landing drafts a confirmed Send delivered, by content as sent. */
export interface DeliveredLandingDrafts {
  /** The deliveries are read: an empty answer below means none, not unknown. */
  deliveriesRead(): boolean;
  deliveredFingerprints(draftId: string): ReadonlySet<string>;
  /** Main decided to retire `draftId`: no copy of it is admitted. */
  retiringDraft(draftId: string): boolean;
  deliveryRevision(): number;
  /** The window file no longer holds a delivered copy up to `revision`. */
  removalsWritten(revision: number): void;
  /** The deliveries became readable: copies served meanwhile go now. */
  onDeliveriesLoaded(listener: () => void): () => void;
}

/** A delivered draft, and its content as sent. */
interface DeliveredCopy {
  readonly draftId: string;
  readonly fingerprint: string;
}

type PerWindowStateListener = (change: PerWindowStateChange) => void;

export function createEmptyPerWindowSnapshot(): PerWindowSnapshot {
  return {
    revision: 0,
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
  };
}

export const PER_WINDOW_STATE_CAPABILITIES: PerWindowStateCapabilities = {
  schemaVersion: 2,
  features: ["tab-strip-layout-v2", "active-route-v1"],
};

export interface LandingDraftTransfer {
  readonly sourceWindowId: string;
  readonly destinationWindowId: string;
  readonly draft: PerWindowLandingDraft;
  readonly wasActive: boolean;
  readonly durable: Promise<void>;
}

interface TransferredDraftOwner {
  readonly windowId: string;
  readonly epoch: string;
}

function withoutDraft(
  snapshot: PerWindowSnapshot,
  draftId: string,
): PerWindowSnapshot {
  return {
    ...snapshot,
    revision: (snapshot.revision ?? 0) + 1,
    landingDrafts: snapshot.landingDrafts.filter(
      (draft) => draft.id !== draftId,
    ),
    activeLandingDraftId:
      snapshot.activeLandingDraftId === draftId
        ? null
        : snapshot.activeLandingDraftId,
  };
}

/** What a pending stash stage could still put in a window. */
export type PendingStashDrafts =
  | { readonly kind: "none" }
  | { readonly kind: "rows"; readonly ids: ReadonlySet<string> }
  /** Its stage cannot be read: any draft may be one of its rows. */
  | { readonly kind: "unknown" };

const NO_PENDING_STASH: PendingStashDrafts = { kind: "none" };

function stashPresents(pending: PendingStashDrafts, draftId: string): boolean {
  return (
    pending.kind === "unknown" ||
    (pending.kind === "rows" && pending.ids.has(draftId))
  );
}

/**
 * Two rules keep a sent draft from coming back, each held in one place:
 *
 * 1. While main cannot read its deliveries, no row a pending stash stage
 *    could already have put in a window reaches a renderer
 *    (`heldFromRenderers`, applied by `landingProjection` and every
 *    restore). Once they read, a delivered copy goes before any held row is
 *    shown. Other rows are served as before and filtered once the
 *    deliveries read.
 * 2. While a pending stash stage could present a draft id, a window may
 *    still hold a copy of it (`holdsLandingDraft`), so its delivery and
 *    retirement are kept.
 */
export class PerWindowState {
  private readonly events = new EventEmitter();
  private readonly store: DesktopStateStore | null;
  private readonly snapshots = new Map<string, PerWindowSnapshot>();
  private landingDraftLineage: LandingDraftLineage;
  private readonly transferredDrafts = new Map<string, TransferredDraftOwner>();
  /** The stash import whose rows the window has been told of. */
  private announcedStash: number | null = null;
  /** The last clear of local app state applied to the landing drafts. */
  private landingClearRevision = 0;
  private delivered: DeliveredLandingDrafts | null = null;
  /** The deliveries are bound and not yet read. */
  private deliveriesHeld = false;
  private readPendingStash: () => PendingStashDrafts = () => NO_PENDING_STASH;
  /** The pending stash as last heard: what rows are held under. */
  private pendingStash: PendingStashDrafts = NO_PENDING_STASH;
  /**
   * Rows of the pending stash shown when the deliveries read: its apply
   * announces them no second time.
   */
  private readonly revealedStashRows = new Set<string>();
  /**
   * Each window's rows a delivery took, by draft id: the base its edits
   * already on their way apply to. An edit away from the content sent brings
   * the row back; one still as sent is filtered out with it.
   */
  private readonly deliveredRows = new Map<
    string,
    Map<string, PerWindowLandingDraft>
  >();

  constructor(store: DesktopStateStore | null) {
    this.store = store;
    this.landingDraftLineage = store?.getLandingDraftLineage() ?? {};
    if (store !== null) {
      for (const [windowId, snapshot] of Object.entries(
        store.getWindowSnapshots(),
      ))
        this.takeSnapshot(windowId, snapshot);
      store.onLandingRowsRestored((restored) => {
        for (const [windowId, draftIds] of restored) {
          const snapshot = store.getWindowSnapshots()[windowId];
          if (snapshot === undefined) continue;
          this.takeSnapshot(windowId, snapshot);
          this.emitRestored(windowId, draftIds);
        }
      });
    }
  }

  private takeSnapshot(windowId: string, loaded: PerWindowSnapshot): void {
    const snapshot = this.withoutDelivered(loaded);
    this.snapshots.set(windowId, snapshot);
    for (const draft of snapshot.landingDrafts) {
      if (draft.ownershipEpoch !== undefined)
        this.transferredDrafts.set(draft.id, {
          windowId,
          epoch: draft.ownershipEpoch,
        });
    }
  }

  get(windowId: string): PerWindowSnapshot {
    return (
      this.snapshots.get(windowId) ??
      this.store?.getWindowSnapshots()[windowId] ??
      createEmptyPerWindowSnapshot()
    );
  }

  /** Every window's snapshot as main holds it, written to disk or not. */
  allSnapshots(): readonly PerWindowSnapshot[] {
    return [...this.snapshots.values()];
  }

  /** What a renderer is given of `windowId`'s state: rows held from it left out. */
  landingProjection(windowId: string): PerWindowSnapshot {
    const snapshot = {
      ...this.presented(this.get(windowId)),
      ...(this.landingClearRevision === 0
        ? {}
        : { landingClearRevision: this.landingClearRevision }),
    };
    const lineage =
      this.store?.getLandingDraftLineage() ?? this.landingDraftLineage;
    return Object.keys(lineage).length === 0
      ? snapshot
      : {
          ...snapshot,
          landingDraftLineage: lineage,
        };
  }

  /**
   * A clear of local app state removed every unsent draft: every window's
   * landing drafts go, a move made before it can no longer be rolled back,
   * and an edit or a snapshot from before it brings none back.
   */
  clearLandingDrafts(clearRevision: number): Promise<void> {
    if (clearRevision <= this.landingClearRevision) return Promise.resolve();
    this.landingClearRevision = clearRevision;
    this.transferredDrafts.clear();
    const cleared: Record<string, PerWindowSnapshot> = {};
    for (const [windowId, snapshot] of this.snapshots) {
      if (
        snapshot.landingDrafts.length === 0 &&
        snapshot.activeLandingDraftId === null
      )
        continue;
      const next = {
        ...snapshot,
        revision: (snapshot.revision ?? 0) + 1,
        landingDrafts: [],
        activeLandingDraftId: null,
      };
      cleared[windowId] = next;
      this.snapshots.set(windowId, next);
    }
    if (this.store === null || Object.keys(cleared).length === 0)
      return Promise.resolve();
    return this.store.setWindowSnapshots(cleared, [], null);
  }

  onDurableLandingLineage(listener: () => void): () => void {
    if (this.store !== null)
      return this.store.onDurableLandingLineage(listener);
    this.events.on("landing-lineage", listener);
    return () => {
      this.events.off("landing-lineage", listener);
    };
  }

  retiredLandingPickKeys(): ReadonlySet<string> {
    return landingDraftKeysToPrune(
      this.store?.getDurableLandingDraftLineage() ?? this.landingDraftLineage,
    );
  }

  capabilities(): PerWindowStateCapabilities {
    return PER_WINDOW_STATE_CAPABILITIES;
  }

  update(
    windowId: string,
    patch: PerWindowStatePatch,
  ): Promise<PerWindowStateUpdateAcknowledgement> {
    const current = this.get(windowId);
    // A whole list names no clear, so once one is applied a list with drafts
    // in it may be from before it and changes nothing; an empty one still
    // empties the window.
    const staleList =
      patch.landingDraftEdits === undefined &&
      "landingDrafts" in patch &&
      this.landingClearRevision > 0 &&
      (patch.landingDrafts ?? []).length > 0;
    // A delivered draft's copy as sent never comes back, from a write the
    // window made before it heard of the delivery or from any other.
    let landingDrafts = this.withoutDeliveredDrafts(
      staleList
        ? uniqueLandingDrafts(current.landingDrafts)
        : patch.landingDraftEdits !== undefined
          ? this.applyLandingDraftEdits(
              windowId,
              current.landingDrafts,
              patch.landingDraftEdits,
            )
          : "landingDrafts" in patch
            ? this.acceptLandingDrafts(
                windowId,
                patch.landingDrafts ?? [],
                current,
              )
            : uniqueLandingDrafts(current.landingDrafts),
    );
    // A row held from renderers is not a window's to drop: none has seen it.
    const held = current.landingDrafts.filter(
      (draft) =>
        this.heldFromRenderers(draft.id) &&
        !landingDrafts.some(({ id }) => id === draft.id),
    );
    if (held.length > 0) landingDrafts = [...landingDrafts, ...held];
    const activeLandingDraftId =
      "activeLandingDraftId" in patch && !staleList
        ? (patch.activeLandingDraftId ?? null)
        : current.activeLandingDraftId;
    const lineageEdits = (patch.landingLineageEdits ?? []).filter((edit) =>
      this.acceptsLandingLineage(windowId, edit),
    );
    if (this.store === null && lineageEdits.length > 0) {
      this.landingDraftLineage = applyLandingDraftLineageEdits(
        this.landingDraftLineage,
        lineageEdits,
      );
      this.events.emit("landing-lineage");
    }
    const next: PerWindowSnapshot = {
      revision: (current.revision ?? 0) + 1,
      epicTabs:
        "epicTabs" in patch
          ? uniquePerWindowTabs(patch.epicTabs ?? [])
          : uniquePerWindowTabs(current.epicTabs),
      activeTabId:
        "activeTabId" in patch
          ? (patch.activeTabId ?? null)
          : current.activeTabId,
      canvasByTabId:
        "canvasByTabId" in patch
          ? mergeJsonRecord(current.canvasByTabId, patch.canvasByTabId ?? {})
          : current.canvasByTabId,
      landingDrafts,
      activeLandingDraftId: this.mayActivateDraft(
        windowId,
        activeLandingDraftId,
        landingDrafts,
      )
        ? activeLandingDraftId
        : null,
      tabStripLayout:
        "tabStripLayout" in patch
          ? (patch.tabStripLayout ?? null)
          : current.tabStripLayout,
      activeRoute:
        "activeRoute" in patch
          ? (patch.activeRoute ?? null)
          : current.activeRoute,
    };
    this.snapshots.set(windowId, next);
    const acknowledgement: PerWindowStateUpdateAcknowledgement = {
      capabilities: this.capabilities(),
      revision: next.revision ?? 0,
    };
    if (this.store === null) {
      this.events.emit("change", {
        windowId,
        snapshot: this.landingProjection(windowId),
        origin: "update",
      });
      return Promise.resolve(acknowledgement);
    }
    // `DesktopStateStore` serializes and recovers its own disk writes. Invoke
    // it in this turn so a concurrent `store.flush()` observes this revision;
    // delaying the call through a second microtask queue used to let `flush`
    // race ahead of an acknowledged renderer update.
    const durableWrite = this.store.setWindowSnapshots(
      { [windowId]: next },
      lineageEdits,
      null,
    );
    return durableWrite.then(() => {
      this.events.emit("change", {
        windowId,
        snapshot: this.landingProjection(windowId),
        origin: "update",
      });
      if (lineageEdits.length > 0) {
        for (const other of this.snapshots.keys()) {
          if (other === windowId) continue;
          this.events.emit("change", {
            windowId: other,
            snapshot: {
              ...this.landingProjection(other),
              landingDraftLineageOnly: true,
            },
            origin: "update",
          });
        }
      }
      return acknowledgement;
    });
  }

  /**
   * The legacy prompt stash's apply: each converted row is put into
   * `windowId`'s landing drafts where none has its id, with the window file's
   * receipt for `generation`, in one write. A file holding that receipt on
   * disk takes nothing; one this launch could not read is not known not to,
   * and takes nothing yet. Resolves once the write is on disk, and only then
   * does the window hear the rows, as restored ones; a failed write throws
   * and is asked again.
   */
  async takeLegacyStash(
    windowId: string,
    rows: readonly PerWindowLandingDraft[],
    generation: number,
  ): Promise<void> {
    const store = this.store;
    if (store !== null && !store.loadedAuthoritatively()) {
      throw new Error("the window file has not been read");
    }
    // A row main has a delivery of is never served, as with any other write.
    // Until the deliveries are read, a sent row cannot be told apart, so the
    // stage stays and is applied again.
    if (this.delivered !== null && !this.delivered.deliveriesRead()) {
      throw new Error("the landing deliveries are not read");
    }
    const restorable = this.withoutDeliveredDrafts(rows);
    if (store?.getDurableLegacyStash() === generation) {
      // Another write saved it after this apply's own write failed, before
      // the window heard the rows: they are announced now, once.
      this.announceRestored(windowId, restorable, generation);
      return;
    }
    const current = this.get(windowId);
    const present = new Set(current.landingDrafts.map(({ id }) => id));
    const added = restorable.filter(
      ({ id }) => !present.has(id) && !this.transferredDrafts.has(id),
    );
    const next: PerWindowSnapshot = {
      ...current,
      revision: (current.revision ?? 0) + 1,
      landingDrafts: [...current.landingDrafts, ...added],
    };
    this.snapshots.set(windowId, next);
    if (store !== null) {
      store.recordLegacyStash(generation);
      await store.setWindowSnapshots({ [windowId]: next }, [], null);
    }
    // Rows an attempt whose write failed put are announced by the one that
    // saves them.
    this.announceRestored(windowId, restorable, generation);
  }

  /**
   * Tell `windowId` of the stash rows its saved landing drafts hold, once
   * per import: a retry of its stage's removal announces nothing again, so
   * a row the window removed since is not put back.
   */
  private announceRestored(
    windowId: string,
    rows: readonly PerWindowLandingDraft[],
    generation: number,
  ): void {
    if (this.announcedStash === generation) return;
    this.announcedStash = generation;
    this.emitRestored(
      windowId,
      rows.map(({ id }) => id).filter((id) => !this.revealedStashRows.has(id)),
    );
    this.revealedStashRows.clear();
  }

  /** Tell `windowId` of the rows among `draftIds` it may be given; returns them. */
  private emitRestored(
    windowId: string,
    draftIds: readonly string[],
  ): readonly string[] {
    const projection = this.landingProjection(windowId);
    const shown = new Set(projection.landingDrafts.map(({ id }) => id));
    const restored = draftIds.filter((id) => shown.has(id));
    if (restored.length === 0) return restored;
    this.events.emit("change", {
      windowId,
      snapshot: { ...projection, landingDraftsRestored: restored },
      origin: "landing-restore",
    });
    return restored;
  }

  /** Follow the pending stash stage the service reports. */
  bindPendingStash(read: () => PendingStashDrafts): void {
    this.readPendingStash = read;
    this.pendingStash = read();
  }

  /** The stash stage changed or settled: rows it no longer holds are shown. */
  pendingStashChanged(): void {
    this.revealHeld(() => {
      this.pendingStash = this.readPendingStash();
    });
    // Which drafts a window may hold changed, though no row may have.
    this.events.emit("landing-copies");
  }

  /** Hear each change to {@link holdsLandingDraft}'s answers that no row change carries. */
  onLandingCopiesChanged(listener: () => void): () => void {
    this.events.on("landing-copies", listener);
    return () => {
      this.events.off("landing-copies", listener);
    };
  }

  private heldFromRenderers(draftId: string): boolean {
    if (!this.deliveriesHeld || !stashPresents(this.pendingStash, draftId))
      return false;
    // A stage that cannot be read names no rows; a window holds any of them
    // only once a stash receipt is saved with them.
    return (
      this.pendingStash.kind === "rows" ||
      (this.store?.getDurableLegacyStash() ?? null) !== null
    );
  }

  private presented(snapshot: PerWindowSnapshot): PerWindowSnapshot {
    if (!this.deliveriesHeld || this.pendingStash.kind === "none")
      return snapshot;
    const landingDrafts = snapshot.landingDrafts.filter(
      ({ id }) => !this.heldFromRenderers(id),
    );
    if (landingDrafts.length === snapshot.landingDrafts.length) return snapshot;
    return {
      ...snapshot,
      landingDrafts,
      activeLandingDraftId:
        snapshot.activeLandingDraftId !== null &&
        this.heldFromRenderers(snapshot.activeLandingDraftId)
          ? null
          : snapshot.activeLandingDraftId,
    };
  }

  /** Run `change`, then show each window the rows it stopped holding. */
  private revealHeld(change: () => void): void {
    const held = new Map<string, readonly string[]>();
    for (const [windowId, snapshot] of this.snapshots)
      held.set(
        windowId,
        snapshot.landingDrafts
          .filter(({ id }) => this.heldFromRenderers(id))
          .map(({ id }) => id),
      );
    change();
    for (const [windowId, ids] of held)
      for (const id of this.emitRestored(windowId, ids))
        if (stashPresents(this.pendingStash, id))
          this.revealedStashRows.add(id);
  }

  legacyLandingAccount(): string | null {
    return this.store?.getLegacyLandingAccount() ?? null;
  }

  claimLegacyLandingAccount(hash: string): Promise<void> {
    return this.store?.claimLegacyLandingAccount(hash) ?? Promise.resolve();
  }

  async prepareLegacyLandingSnapshots(): Promise<void> {
    if (this.store?.loadedAuthoritatively() === false)
      await this.store.setWindowSnapshots({}, [], null);
  }

  savedLandingSnapshots(): ReadonlyMap<string, PerWindowSnapshot> {
    return new Map([
      ...Object.entries(this.store?.getWindowSnapshots() ?? {}),
      ...this.snapshots,
    ]);
  }

  async clearLegacyLandingSources(
    sources: ReadonlyMap<string, readonly PerWindowLandingDraft[]>,
  ): Promise<void> {
    const changes: Record<string, PerWindowSnapshot> = {};
    for (const [windowId, rows] of sources) {
      const current = this.get(windowId);
      const selected = new Set(rows);
      const landingDrafts = current.landingDrafts.map((row) =>
        selected.has(row)
          ? { ...row, settings: null, accountFollowsDefault: false }
          : row,
      );
      if (
        landingDrafts.every(
          (row, index) => row === current.landingDrafts[index],
        )
      )
        continue;
      changes[windowId] = {
        ...current,
        revision: (current.revision ?? 0) + 1,
        landingDrafts,
      };
    }
    if (Object.keys(changes).length === 0) {
      await this.store?.flush();
      return;
    }
    await this.commitSnapshots(changes, null);
  }

  private applyLandingDraftEdits(
    windowId: string,
    current: readonly PerWindowLandingDraft[],
    edits: NonNullable<PerWindowStatePatch["landingDraftEdits"]>,
  ): readonly PerWindowLandingDraft[] {
    const rows = new Map(current.map((draft) => [draft.id, draft]));
    for (const edit of edits) {
      if (
        edit.kind !== "remove" &&
        edit.clearRevision < this.landingClearRevision
      )
        continue;
      if (edit.kind === "create") {
        const { id } = edit.draft;
        if (!rows.has(id) && !this.transferredDrafts.has(id))
          rows.set(id, { ...edit.draft, settings: null });
        continue;
      }
      const row =
        rows.get(edit.draftId) ??
        (edit.kind === "remove"
          ? undefined
          : this.deliveredRows.get(windowId)?.get(edit.draftId));
      if (
        row === undefined ||
        (row.ownershipEpoch ?? null) !== edit.ownershipEpoch ||
        !this.ownsLandingIncarnation(windowId, row.id, edit.ownershipEpoch)
      )
        continue;
      if (edit.kind === "remove") {
        rows.delete(edit.draftId);
        continue;
      }
      const updated = parseLandingDraft({
        ...row,
        ...edit.fields,
        id: row.id,
        ownershipEpoch: row.ownershipEpoch,
        settings: row.settings,
      });
      if (updated !== null) rows.set(row.id, updated);
    }
    return [...rows.values()];
  }

  private acceptsLandingLineage(
    windowId: string,
    edit: LandingDraftLineageEdit,
  ): boolean {
    const draftId = edit.kind === "link" ? edit.predecessor : edit.draftId;
    if (
      this.ownsLandingIncarnation(
        windowId,
        draftId,
        edit.ownershipEpoch ?? null,
      )
    )
      return true;
    if (
      edit.kind !== "link" ||
      edit.ownershipEpoch !== undefined ||
      edit.undoOfferId !== undefined
    )
      return false;
    // A host successor can arrive after the moved predecessor's accepted
    // tombstone. There is no mounted incarnation left to author that link.
    const lineage =
      this.store?.getLandingDraftLineage() ?? this.landingDraftLineage;
    const owner = this.transferredDrafts.get(draftId);
    return (
      lineage[draftId]?.status === "unresolved" &&
      owner !== undefined &&
      !this.get(owner.windowId).landingDrafts.some(
        (draft) => draft.id === draftId,
      )
    );
  }

  private ownsLandingIncarnation(
    windowId: string,
    draftId: string,
    epoch: string | null,
  ): boolean {
    const owner = this.transferredDrafts.get(draftId);
    return owner === undefined
      ? epoch === null
      : owner.windowId === windowId && owner.epoch === epoch;
  }

  private acceptLandingDrafts(
    windowId: string,
    drafts: readonly PerWindowLandingDraft[],
    current: PerWindowSnapshot,
  ): readonly PerWindowLandingDraft[] {
    const accepted = uniqueLandingDrafts(drafts).filter((draft) => {
      return this.ownsLandingIncarnation(
        windowId,
        draft.id,
        draft.ownershipEpoch ?? null,
      );
    });
    const rejected = new Set(
      drafts
        .filter((draft) => !accepted.some((entry) => entry.id === draft.id))
        .map((draft) => draft.id),
    );
    const sources = new Map(
      current.landingDrafts.map((draft) => [draft.id, draft]),
    );
    const protectedDrafts = accepted.map((draft) => {
      const previous = sources.get(draft.id);
      if (
        draft.settings !== null ||
        previous?.settings === null ||
        previous === undefined
      )
        return draft;
      return {
        ...draft,
        settings: previous.settings,
        ...(previous.accountFollowsDefault
          ? { accountFollowsDefault: true }
          : {}),
      };
    });
    return [
      ...protectedDrafts,
      ...current.landingDrafts.filter((draft) => rejected.has(draft.id)),
    ];
  }

  private mayActivateDraft(
    windowId: string,
    draftId: string | null,
    drafts: readonly PerWindowLandingDraft[],
  ): boolean {
    if (draftId === null) return true;
    const owner = this.transferredDrafts.get(draftId);
    return (
      owner === undefined ||
      (owner.windowId === windowId &&
        drafts.some((draft) => draft.id === draftId))
    );
  }

  /**
   * Bind the deliveries a confirmed Send recorded: from here on no copy of a
   * delivered draft as sent is kept, and the ones loaded already go.
   */
  bindDeliveredLandingDrafts(delivered: DeliveredLandingDrafts): void {
    this.delivered = delivered;
    this.deliveriesHeld = !delivered.deliveriesRead();
    const reconcile = (): void => {
      this.commitDelivered(null, null).catch(() => {
        // Not yet written: the deliveries are kept until it is.
      });
    };
    delivered.onDeliveriesLoaded(() => {
      // Delivered copies go first, synchronously; only then are held rows shown.
      reconcile();
      this.revealHeld(() => {
        this.deliveriesHeld = false;
      });
      this.events.emit("landing-copies");
    });
    // Windows a file unread at launch brings back are filtered as they come,
    // and their removals count once that file is written.
    this.store?.filterRecoveredWindows((snapshot) =>
      this.withoutDelivered(snapshot),
    );
    this.store?.onRecovered(reconcile);
    reconcile();
  }

  /**
   * A Send of `draftId` was confirmed delivered: every window's copy that
   * still holds the content as sent goes, held and closed windows' too. A
   * copy edited since stays, an ordinary draft. The delivery is on disk
   * already, so a copy this write fails to remove is still never served.
   */
  removeDeliveredLandingDraft(
    delivered: DeliveredCopy,
    writerWindowId: string | null,
  ): Promise<void> {
    return this.commitDelivered(delivered, writerWindowId);
  }

  /**
   * Whether any window may still hold a copy of `draftId`: a live window's,
   * or one the window file holds for a window not open, recovered ones
   * included. While that file is not read, any may.
   */
  holdsLandingDraft(draftId: string): boolean {
    if (this.store?.loadedAuthoritatively() === false) return true;
    // A pending stash stage may still put a copy in a window.
    if (stashPresents(this.pendingStash, draftId)) return true;
    const holds = (snapshot: PerWindowSnapshot): boolean =>
      snapshot.landingDrafts.some((draft) => draft.id === draftId);
    for (const snapshot of this.snapshots.values())
      if (holds(snapshot)) return true;
    for (const [windowId, snapshot] of Object.entries(
      this.store?.getWindowSnapshots() ?? {},
    ))
      if (!this.snapshots.has(windowId) && holds(snapshot)) return true;
    return false;
  }

  /**
   * Drop every window's delivered copies. Every window but the one that
   * settled the send is told before the write, its copy in main or not: one
   * whose own copy is still as sent drops it; an edited one keeps it. The
   * settling window drops its own once it placed the epic.
   */
  private async commitDelivered(
    delivered: DeliveredCopy | null,
    writerWindowId: string | null,
  ): Promise<void> {
    const source = this.delivered;
    const revision = source?.deliveryRevision() ?? 0;
    // A row whose delivery main no longer keeps has no edit left to take.
    for (const taken of this.deliveredRows.values())
      for (const draftId of taken.keys())
        if ((source?.deliveredFingerprints(draftId).size ?? 0) === 0)
          taken.delete(draftId);
    const changes: Record<string, PerWindowSnapshot> = {};
    const removed = new Map<string, DeliveredCopy>();
    if (delivered !== null)
      removed.set(`${delivered.draftId}\0${delivered.fingerprint}`, delivered);
    for (const [windowId, snapshot] of this.snapshots) {
      const kept = this.withoutDelivered(snapshot);
      if (kept === snapshot) continue;
      changes[windowId] = kept;
      this.snapshots.set(windowId, kept);
      const taken = this.deliveredRows.get(windowId) ?? new Map();
      this.deliveredRows.set(windowId, taken);
      for (const draft of snapshot.landingDrafts) {
        if (kept.landingDrafts.includes(draft)) continue;
        taken.set(draft.id, draft);
        const fingerprint = landingDraftContentFingerprint(draft.content);
        removed.set(`${draft.id}\0${fingerprint}`, {
          draftId: draft.id,
          fingerprint,
        });
      }
    }
    if (removed.size > 0)
      for (const windowId of this.snapshots.keys()) {
        if (windowId === writerWindowId) continue;
        this.events.emit("change", {
          windowId,
          snapshot: {
            ...this.landingProjection(windowId),
            landingDraftsRemoved: [...removed.values()],
          },
          origin: "landing-delivered",
        });
      }
    // Each write holds the whole file: once one that started after these
    // removals is on disk, every earlier removal is too, a failed one
    // included. A failure advances nothing; a later removal covers it. Nor
    // does a write while the file could not be read: the copies in it are
    // unknown until it is.
    if (Object.keys(changes).length > 0)
      await this.store?.setWindowSnapshots(changes, [], null);
    else await this.store?.flush();
    if (this.store?.loadedAuthoritatively() !== false)
      source?.removalsWritten(revision);
  }

  private withoutDelivered(snapshot: PerWindowSnapshot): PerWindowSnapshot {
    const landingDrafts = this.withoutDeliveredDrafts(snapshot.landingDrafts);
    if (landingDrafts.length === snapshot.landingDrafts.length) return snapshot;
    const kept = new Set(landingDrafts.map(({ id }) => id));
    return {
      ...snapshot,
      revision: (snapshot.revision ?? 0) + 1,
      landingDrafts,
      activeLandingDraftId:
        snapshot.activeLandingDraftId !== null &&
        kept.has(snapshot.activeLandingDraftId)
          ? snapshot.activeLandingDraftId
          : null,
    };
  }

  private withoutDeliveredDrafts(
    drafts: readonly PerWindowLandingDraft[],
  ): readonly PerWindowLandingDraft[] {
    const delivered = this.delivered;
    if (delivered === null) return drafts;
    const kept = drafts.filter((draft) => {
      if (delivered.retiringDraft(draft.id)) return false;
      const sent = delivered.deliveredFingerprints(draft.id);
      return (
        sent.size === 0 ||
        !sent.has(landingDraftContentFingerprint(draft.content))
      );
    });
    return kept.length === drafts.length ? drafts : kept;
  }

  moveLandingDraft(
    sourceWindowId: string,
    destinationWindowId: string,
    draftId: string,
  ): LandingDraftTransfer | null {
    const source = this.get(sourceWindowId);
    const original = source.landingDrafts.find((draft) => draft.id === draftId);
    if (original === undefined) return null;
    const draft = { ...original, ownershipEpoch: randomUUID() };
    const destination = this.get(destinationWindowId);
    const owner = {
      windowId: destinationWindowId,
      epoch: draft.ownershipEpoch,
    };
    this.transferredDrafts.set(draftId, owner);
    const durable = this.commitSnapshots(
      {
        [sourceWindowId]: withoutDraft(source, draftId),
        [destinationWindowId]: {
          ...destination,
          revision: (destination.revision ?? 0) + 1,
          landingDrafts: [...destination.landingDrafts, draft],
          activeLandingDraftId: draft.id,
          tabStripLayout: movedTabLayout(
            source.tabStripLayout,
            "draft",
            draft.id,
          ),
        },
      },
      { draftId, owner },
    );
    return {
      sourceWindowId,
      destinationWindowId,
      draft,
      wasActive: source.activeLandingDraftId === draft.id,
      durable,
    };
  }

  /** Null means the move can no longer be rolled back. */
  rollbackLandingDraftMove(
    transfer: LandingDraftTransfer,
  ): Promise<void> | null {
    const { sourceWindowId, destinationWindowId, draft } = transfer;
    const owner = this.transferredDrafts.get(draft.id);
    const destination = this.get(destinationWindowId);
    if (
      owner?.windowId !== destinationWindowId ||
      owner.epoch !== draft.ownershipEpoch ||
      destination.landingDrafts.find((row) => row.id === draft.id) !== draft
    )
      return null;

    const source = this.get(sourceWindowId);
    const restored = { ...draft, ownershipEpoch: randomUUID() };
    const restoredOwner = {
      windowId: sourceWindowId,
      epoch: restored.ownershipEpoch,
    };
    this.transferredDrafts.set(draft.id, restoredOwner);
    return this.commitSnapshots(
      {
        [sourceWindowId]: {
          ...source,
          revision: (source.revision ?? 0) + 1,
          landingDrafts: [...source.landingDrafts, restored],
          activeLandingDraftId:
            source.activeLandingDraftId ??
            (transfer.wasActive ? draft.id : null),
        },
        [destinationWindowId]: withoutDraft(destination, draft.id),
      },
      { draftId: draft.id, owner: restoredOwner },
    );
  }

  private async commitSnapshots(
    proposed: Readonly<Record<string, PerWindowSnapshot>>,
    transfer: {
      readonly draftId: string;
      readonly owner: TransferredDraftOwner;
    } | null,
  ): Promise<void> {
    const entries = Object.fromEntries(
      Object.entries(proposed).map(([windowId, snapshot]) => [
        windowId,
        this.withoutDelivered(snapshot),
      ]),
    );
    for (const [windowId, snapshot] of Object.entries(entries))
      this.snapshots.set(windowId, snapshot);
    const windowIds = Object.keys(entries);
    const publication =
      transfer === null
        ? null
        : {
            draftId: transfer.draftId,
            publish: () =>
              this.publishLandingTransfer(
                windowIds,
                transfer.draftId,
                transfer.owner,
              ),
          };
    // The IPC reply follows the first write attempt, while main still owes
    // the ownership notice until a successful write, including a retry.
    if (this.store === null) publication?.publish();
    else await this.store.setWindowSnapshots(entries, [], publication);
    if (publication !== null) return;
    for (const [windowId, snapshot] of Object.entries(entries)) {
      if (this.snapshots.get(windowId) === snapshot)
        this.events.emit("change", {
          windowId,
          snapshot: this.landingProjection(windowId),
          origin: "update",
        });
    }
  }

  private publishLandingTransfer(
    windows: readonly string[],
    draftId: string,
    owner: TransferredDraftOwner,
  ): void {
    if (
      this.transferredDrafts.get(draftId) !== owner ||
      !this.get(owner.windowId).landingDrafts.some(
        (draft) => draft.id === draftId && draft.ownershipEpoch === owner.epoch,
      )
    )
      return;
    for (const windowId of windows) {
      if (!this.snapshots.has(windowId)) continue;
      this.events.emit("change", {
        windowId,
        snapshot: {
          ...this.landingProjection(windowId),
          landingDraftOwnershipChange: draftId,
        },
        origin: "landing-transfer",
      });
    }
  }

  clear(windowId: string): void {
    this.snapshots.delete(windowId);
    this.store?.deleteWindowSnapshot(windowId);
    // Local listeners (e.g. the menu controller) still observe the wipe so they
    // rebuild; the IPC forwarder drops `origin: "clear"` before it can reach a
    // renderer, so a still-alive window is never handed an empty snapshot.
    this.events.emit("change", {
      windowId,
      snapshot: createEmptyPerWindowSnapshot(),
      origin: "clear",
    });
  }

  on(event: "change", listener: PerWindowStateListener): void {
    this.events.on(event, listener);
  }

  off(event: "change", listener: PerWindowStateListener): void {
    this.events.off(event, listener);
  }
}

function uniquePerWindowTabs(
  tabs: PerWindowSnapshot["epicTabs"],
): PerWindowSnapshot["epicTabs"] {
  const seen = new Set<string>();
  return tabs.flatMap((tab) => {
    if (seen.has(tab.id)) return [];
    seen.add(tab.id);
    return [tab];
  });
}

function uniqueLandingDrafts(
  drafts: readonly PerWindowLandingDraft[],
): readonly PerWindowLandingDraft[] {
  const seen = new Set<string>();
  return drafts.flatMap((draft) => {
    if (seen.has(draft.id)) return [];
    seen.add(draft.id);
    return [draft];
  });
}

function mergeJsonRecord(
  current: PerWindowSnapshot["canvasByTabId"],
  patch: PerWindowStatePatch["canvasByTabId"],
): PerWindowSnapshot["canvasByTabId"] {
  const next: Record<string, PerWindowSnapshot["canvasByTabId"][string]> = {
    ...current,
  };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) {
      delete next[key];
      continue;
    }
    next[key] = value;
  }
  return next;
}
