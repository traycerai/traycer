import type { LandingRecoveryUpgrade } from "@traycer-clients/shared/landing-draft-projection";
import { isDeepStrictEqual } from "node:util";
import { buildDraftInitialRoute } from "../ipc/ipc-parsers";
import { parseLandingDraft } from "../../ipc-contracts/window-state-parsers";
import type { LandingDraftRetiredState } from "../desktop-state/landing-draft-retirements";
import {
  applyLandingDraftLineageEdits,
  landingDraftKeysToPrune,
  type LandingDraftLineage,
  type LandingDraftLineageEdit,
} from "@traycer-clients/shared/landing-draft-lineage";
import {
  landingDraftContentFingerprint,
  type DisplacedDraftRecovery,
} from "@traycer-clients/shared/landing-send-operations";
import { createHash, randomUUID } from "node:crypto";
import { movedTabLayout } from "./moved-tab-layout";
import { EventEmitter } from "node:events";
import type {
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStateCapabilities,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
} from "../../ipc-contracts/window-types";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  parkedWindowTabs,
  type DesktopStateStore,
  type LandingRecoveryReceiptCandidate,
  type ParkedWindowTabs,
} from "./desktop-state-store";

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
    | "landing-delivered"
    | "account-layout"
    | "account-switch";
}

/** Durable landing draft admission and the content evidence retained for Send. */
export interface DeliveredLandingDrafts {
  retiredState(draftId: string): LandingDraftRetiredState;
  sentFingerprints(draftId: string): ReadonlySet<string>;
  latestSendSequence(draftId: string): number | null;
  retirementReady(): boolean;

  deliveryRevision(): number;
  /** The window file no longer holds a delivered copy up to `revision`. */
  removalsWritten(revision: number): void;
  onRetirementChange(listener: () => void): () => void;
  bindLandingRecoveryProof?(
    read: (
      token: string,
      waiting: Omit<LandingRecoveryReceiptCandidate, "token"> | null,
    ) => boolean | null,
  ): void;
  landingRecoveryUpgrades?(
    windowId: string,
  ): Readonly<Record<string, LandingRecoveryUpgrade>> | null;
  issuedLandingRecoveryUpgrades?(
    windowId: string,
  ): Readonly<Record<string, LandingRecoveryUpgrade>>;
  checkLandingRecoveryWrites?(): void;
  activeLandingRecoveryClaims?(): ReadonlySet<string> | null;
  claimLandingRecoveryWrite?(
    recovery: DisplacedDraftRecovery,
    draftId: string,
    clearRevision: number,
    fingerprint: string,
    previousFingerprint: string | null,
    ownerWindowId: string,
  ): string | null;
}

interface LandingRecoveryWrite {
  readonly token: string;
  readonly windowId: string;
  readonly draft: PerWindowLandingDraft;
  readonly upgrade: boolean;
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
  /** Resolves after ownership is published, even if startup owes the write. */
  readonly accepted: Promise<void>;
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
    ...(snapshot.activeRoute === buildDraftInitialRoute(draftId)
      ? { activeRoute: null }
      : {}),
    activeLandingDraftId:
      snapshot.activeLandingDraftId === draftId
        ? null
        : snapshot.activeLandingDraftId,
  };
}

export class PerWindowState {
  private readonly events = new EventEmitter();
  private readonly store: DesktopStateStore | null;
  private readonly snapshots = new Map<string, PerWindowSnapshot>();
  private readonly projectedOrganizationWindows = new Set<string>();
  private landingDraftLineage: LandingDraftLineage;
  private readonly pendingLandingMoves = new Map<string, string>();
  private readonly transferredDrafts = new Map<string, TransferredDraftOwner>();
  /** The last clear of local app state applied to the landing drafts. */
  private landingClearRevision = 0;
  /** The Clear main accepted last; `0` until bound. */
  private readAcceptedClear: () => number = () => 0;
  /** The stash import whose rows this launch put and has not announced. */
  private unannouncedStash: number | null = null;
  private delivered: DeliveredLandingDrafts | null = null;

  /**
   * Counts the switches of whose tabs main serves this launch. A renderer
   * quotes the one it applied; tabs quoted under an older one are the
   * previous person's and are not taken.
   */
  private accountEpoch = 0;
  /** The account hash each epoch served, for stamping drafts written under it. */
  private readonly epochAccounts = new Map<number, string | null>([[0, null]]);
  /**
   * Until the session says who is signed in, no window is served the file's
   * tabs nor writes them: they may be another person's than the one whose
   * session is about to be restored.
   */
  private holdingTabs = false;
  /** Whose tabs the windows hold, when there is no store to say. */
  private memoryWindowsAccount: string | null | undefined = undefined;
  /** A switch asked for while the window file could not be read. */
  private owedAccount: { readonly accountId: string | null } | null = null;
  /** Other people's tabs, when there is no store to keep them. */
  private memoryParked: Readonly<
    Record<string, Readonly<Record<string, ParkedWindowTabs>>>
  > = {};

  /** A base for edits already in transit when the delivery removed an ID. */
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
        const owed = this.owedAccount;
        if (owed !== null) this.switchAccount(owed.accountId);
        for (const [windowId, draftIds] of restored) {
          const snapshot = store.getWindowSnapshots()[windowId];
          if (snapshot === undefined) continue;
          this.takeSnapshot(windowId, snapshot);
          this.events.emit("change", {
            windowId,
            snapshot: {
              ...this.landingProjection(windowId),
              landingDraftsRestored: draftIds,
            },
            origin: "landing-restore",
          });
        }
      });
    }
  }

  accountRetirementEvidenceChanged(): void {
    if (this.store?.accountRetirementEvidenceChanged())
      this.publishOrganizationLayout();
  }

  private publishOrganizationLayout(): void {
    if (this.store === null) return;
    for (const windowId of this.projectedOrganizationWindows) {
      const { organizationLayoutRevision, tabStripLayout } =
        this.store.projectOrganizationLayout(this.storedSnapshot(windowId));
      this.events.emit("change", {
        windowId,
        snapshot: {
          ...createEmptyPerWindowSnapshot(),
          organizationLayoutRevision,
          tabStripLayout,
          organizationLayoutOnly: true,
        },
        origin: "account-layout",
      });
    }
  }

  async retireAccount(hash: string): Promise<void> {
    if (this.store === null) return;
    const saved = this.store.retireAccount(hash);
    for (const [windowId, snapshot] of this.snapshots) {
      const next = this.store.withoutRetiredOrganizations(snapshot);
      if (next === snapshot) continue;
      this.snapshots.set(windowId, next);
    }
    await saved;
    this.publishOrganizationLayout();
  }

  private takeSnapshot(windowId: string, loaded: PerWindowSnapshot): void {
    const routed = loaded.landingDrafts.find(
      ({ id, closed }) =>
        closed !== true && buildDraftInitialRoute(id) === loaded.activeRoute,
    );
    const snapshot = this.reconcileLandingSnapshot(
      windowId,
      loaded.activeLandingDraftId !== null || routed === undefined
        ? loaded
        : { ...loaded, activeLandingDraftId: routed.id },
      "store",
    );
    this.snapshots.set(windowId, snapshot);
    for (const draft of snapshot.landingDrafts) {
      if (draft.ownershipEpoch !== undefined)
        this.transferredDrafts.set(draft.id, {
          windowId,
          epoch: draft.ownershipEpoch,
        });
    }
  }

  /**
   * Serves every window the tabs of `accountId`, the person now signed in, or
   * none while nobody is (`null`). The outgoing person's tabs are parked under
   * their account hash and come back when they sign in again; tabs from before
   * tabs had an owner stay with the first person to sign in. Landing drafts
   * stay where they are, each stamped with its person, and the renderer hides
   * another person's.
   */
  switchAccount(accountId: string | null): void {
    if (this.store !== null && !this.store.loadedAuthoritatively()) {
      this.owedAccount = { accountId };
      return;
    }
    this.owedAccount = null;
    const hash = accountId === null ? null : credentialAccountHash(accountId);
    const owner =
      this.store === null
        ? this.memoryWindowsAccount
        : this.store.getWindowsAccount();
    const released = this.holdingTabs;
    this.holdingTabs = false;
    if (owner === hash || (owner === undefined && hash === null)) {
      this.epochAccounts.set(this.accountEpoch, hash);
      // A window served held tabs takes the file's tabs whole, as a switch.
      if (released) this.publishAccountEpoch(hash);
      return;
    }
    this.accountEpoch += 1;
    this.epochAccounts.set(this.accountEpoch, hash);
    const outgoing: Record<string, ParkedWindowTabs> = {};
    const incoming = hash === null ? undefined : this.parkedFor(hash);
    const entries: Record<string, PerWindowSnapshot> = {};
    for (const [windowId, snapshot] of this.snapshots) {
      const landingDrafts = stampDraftOwners(snapshot.landingDrafts, hash);
      const active = landingDrafts.find(
        ({ id }) => id === snapshot.activeLandingDraftId,
      );
      const stamped = {
        ...snapshot,
        landingDrafts,
        // The previous person's open draft is not the next person's.
        activeLandingDraftId:
          active === undefined ||
          (active.ownerAccountHash !== undefined &&
            active.ownerAccountHash !== hash)
            ? null
            : snapshot.activeLandingDraftId,
      };
      if (owner === undefined) {
        entries[windowId] = {
          ...stamped,
          revision: (snapshot.revision ?? 0) + 1,
        };
        continue;
      }
      if (owner !== null) outgoing[windowId] = parkedWindowTabs(snapshot);
      const restored = incoming?.[windowId] ?? emptyWindowTabs();
      entries[windowId] = {
        ...stamped,
        ...restored,
        revision: (snapshot.revision ?? 0) + 1,
      };
    }
    for (const [windowId, next] of Object.entries(entries))
      this.snapshots.set(windowId, next);
    const parked =
      owner === undefined || owner === null
        ? null
        : { hash: owner, windows: outgoing };
    if (this.store === null) {
      this.memoryWindowsAccount = hash;
      this.memoryParked = parkedAfterSwitch(this.memoryParked, hash, parked);
    } else {
      void this.store
        .switchWindowsAccount(hash, entries, parked)
        .catch(() => undefined);
    }
    for (const windowId of Object.keys(entries))
      this.events.emit("change", {
        windowId,
        snapshot: this.landingProjection(windowId),
        origin: "account-switch",
      });
  }

  /** Serves every window its tabs again under a new epoch, after a hold. */
  private publishAccountEpoch(hash: string | null): void {
    this.accountEpoch += 1;
    this.epochAccounts.set(this.accountEpoch, hash);
    for (const windowId of this.snapshots.keys())
      this.events.emit("change", {
        windowId,
        snapshot: this.landingProjection(windowId),
        origin: "account-switch",
      });
  }

  /**
   * Serves no window the file's tabs, and takes none from a window, until
   * the first `switchAccount`: at launch the session is restored after the
   * windows load, and the file's tabs may be another person's.
   */
  holdTabsUntilAccount(): void {
    this.holdingTabs = true;
  }

  private parkedFor(
    hash: string,
  ): Readonly<Record<string, ParkedWindowTabs>> | undefined {
    return this.store === null
      ? this.memoryParked[hash]
      : this.store.getParkedWindows(hash);
  }

  private storedSnapshot(windowId: string): PerWindowSnapshot {
    return (
      this.snapshots.get(windowId) ??
      this.store?.getWindowSnapshots()[windowId] ??
      createEmptyPerWindowSnapshot()
    );
  }

  private servedLandingSnapshot(windowId: string): PerWindowSnapshot {
    return this.reconcileLandingSnapshot(
      windowId,
      this.storedSnapshot(windowId),
      "serve",
    );
  }

  get(windowId: string): PerWindowSnapshot {
    const served = this.servedLandingSnapshot(windowId);
    // Absent until the first switch: a renderer reads no epoch as 0.
    const held = this.holdingTabs
      ? { ...served, ...emptyWindowTabs(), activeLandingDraftId: null }
      : served;
    const snapshot =
      this.accountEpoch === 0
        ? held
        : { ...held, accountEpoch: this.accountEpoch };
    if (this.store === null) return snapshot;
    this.projectedOrganizationWindows.add(windowId);
    return this.store.projectOrganizationLayout(snapshot);
  }

  /** Whether main keeps no tab for the window, drafts withheld from it included. */
  holdsNoTabs(windowId: string): boolean {
    const { landingDrafts, epicTabs } = this.reconcileLandingSnapshot(
      windowId,
      this.storedSnapshot(windowId),
      "store",
    );
    return landingDrafts.length === 0 && epicTabs.length === 0;
  }

  /** Every window's snapshot as main holds it, written to disk or not. */
  allSnapshots(): readonly PerWindowSnapshot[] {
    return [...this.snapshots.values()];
  }

  landingProjection(windowId: string): PerWindowSnapshot {
    this.followClear();
    const stored = this.storedSnapshot(windowId);
    const heldRoute = stored.landingDrafts.find(
      (draft) =>
        draft.closed !== true &&
        draft.id === stored.activeLandingDraftId &&
        buildDraftInitialRoute(draft.id) === stored.activeRoute &&
        this.delivered?.retiredState(draft.id) === "unknown",
    );
    const pending =
      this.pendingLandingMoves.get(windowId) ??
      heldRoute?.id ??
      this.store?.heldLandingRoute(windowId);
    const served = this.get(windowId);
    const upgradeClaims = this.delivered?.landingRecoveryUpgrades?.(windowId);
    const landingRecoveryUpgrades = Object.fromEntries(
      served.landingDrafts.flatMap((draft) => {
        const upgrade = upgradeClaims?.[draft.id];
        return upgrade !== undefined &&
          landingDraftContentFingerprint(draft.content) === upgrade.fingerprint
          ? [[draft.id, upgrade]]
          : [];
      }),
    );
    const snapshot = {
      ...served,
      ...(Object.keys(landingRecoveryUpgrades).length === 0
        ? {}
        : { landingRecoveryUpgrades }),
      ...(pending === undefined ? {} : { pendingLandingDraftId: pending }),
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
    this.memoryParked = {};
    const parkedCleared = this.store?.clearParkedWindows() ?? Promise.resolve();
    this.transferredDrafts.clear();
    this.deliveredRows.clear();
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
      return parkedCleared;
    return Promise.all([
      parkedCleared,
      this.store.setWindowSnapshots(cleared, [], null),
    ]).then(() => undefined);
  }

  /**
   * The legacy prompt stash's apply: each converted row is put into
   * `windowId`'s landing drafts where none has its id, with the window file's
   * receipt for `generation`, in one write. A row whose id main retired is
   * never put; while main cannot say which are retired, nothing is, and the
   * stage stays to be applied again. A file holding the receipt on disk takes
   * nothing; one this launch could not read is not known not to, and takes
   * nothing yet. Resolves once the write is on disk, and only then does the
   * window hear the rows, as restored ones; a failed write throws and is
   * asked again.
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
    const ledger = this.delivered;
    if (
      ledger !== null &&
      (!ledger.retirementReady() ||
        rows.some(({ id }) => ledger.retiredState(id) === "unknown"))
    ) {
      throw new Error("the retired landing drafts are not read");
    }
    const restorable =
      ledger === null
        ? rows
        : rows.filter(({ id }) => ledger.retiredState(id) === "live");
    if (store?.getDurableLegacyStash() === generation) {
      // Rows an earlier attempt of this launch put, whose own write failed
      // and another write saved, are heard now. A receipt an earlier launch
      // saved served its rows with the window file.
      if (this.unannouncedStash === generation)
        this.announceStash(windowId, restorable);
      return;
    }
    const current = this.storedSnapshot(windowId);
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
    this.unannouncedStash = generation;
    if (store !== null) {
      store.recordLegacyStash(generation);
      await store.setWindowSnapshots({ [windowId]: next }, [], null);
    }
    this.announceStash(windowId, restorable);
  }

  /**
   * Tell `windowId` of the stash rows it may be given, once per import: a
   * retry of its stage's removal announces nothing again, so a row the
   * window removed since is not put back.
   */
  private announceStash(
    windowId: string,
    rows: readonly PerWindowLandingDraft[],
  ): void {
    this.unannouncedStash = null;
    const projection = this.landingProjection(windowId);
    const shown = new Set(projection.landingDrafts.map(({ id }) => id));
    const restored = rows.map(({ id }) => id).filter((id) => shown.has(id));
    if (restored.length === 0) return;
    this.events.emit("change", {
      windowId,
      snapshot: { ...projection, landingDraftsRestored: restored },
      origin: "landing-restore",
    });
  }

  /**
   * Follow the Clears main accepts. One is applied here before anything is
   * shown, whichever of the Clear's listeners runs first: a listener that
   * runs before the windows hear the Clear shows none of the drafts it took.
   */
  followAcceptedClear(read: () => number): void {
    this.readAcceptedClear = read;
  }

  private followClear(): void {
    const accepted = this.readAcceptedClear();
    if (accepted <= this.landingClearRevision) return;
    this.clearLandingDrafts(accepted).catch(() => {
      // The window file retries its own write; the drafts are gone here.
    });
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
    offered: PerWindowStatePatch,
  ): Promise<PerWindowStateUpdateAcknowledgement> {
    // A window that has not applied the current person's tabs yet is still
    // writing the previous person's: its drafts keep that person, and its tabs
    // are not taken. A patch quoting no epoch (main's own moves and clears)
    // is the current person's.
    const epoch = offered.accountEpoch ?? this.accountEpoch;
    const patch =
      epoch === this.accountEpoch && !this.holdingTabs
        ? offered
        : withoutTabFields(offered);
    const draftAccount =
      this.epochAccounts.get(epoch) ??
      this.epochAccounts.get(this.accountEpoch) ??
      null;
    const stored = this.storedSnapshot(windowId);
    const current = this.reconcileLandingSnapshot(windowId, stored, "store");
    // A whole list names no clear, so once one is applied a list with drafts
    // in it may be from before it and changes nothing; an empty one still
    // empties the window.
    const staleList =
      patch.landingDraftEdits === undefined &&
      "landingDrafts" in patch &&
      this.landingClearRevision > 0 &&
      (patch.landingDrafts ?? []).length > 0;
    const restoredDraftIds: string[] = [];
    const recoveryWrites = new Map<string, LandingRecoveryWrite>();
    const accepted = staleList
      ? uniqueLandingDrafts(current.landingDrafts)
      : patch.landingDraftEdits !== undefined
        ? this.applyLandingDraftEdits(
            windowId,
            current.landingDrafts,
            patch.landingDraftEdits,
            restoredDraftIds,
            recoveryWrites,
          )
        : "landingDrafts" in patch
          ? this.acceptLandingDrafts(
              windowId,
              patch.landingDrafts ?? [],
              current,
            )
          : uniqueLandingDrafts(current.landingDrafts);
    const landingDrafts = stampDraftOwners(
      this.preserveHeldRows(current.landingDrafts, accepted),
      draftAccount,
    );
    const activeLandingDraftId =
      "activeLandingDraftId" in patch && !staleList
        ? (patch.activeLandingDraftId ?? null)
        : current.activeLandingDraftId;
    const lineageEdits = (patch.landingLineageEdits ?? []).filter((edit) =>
      this.acceptsLandingLineage(windowId, edit),
    );
    const lineage =
      this.store?.getLandingDraftLineage() ?? this.landingDraftLineage;
    const nextLineage = applyLandingDraftLineageEdits(lineage, lineageEdits);
    const lineageChanged = nextLineage !== lineage;
    if (this.store === null && lineageChanged) {
      this.landingDraftLineage = nextLineage;
      this.events.emit("landing-lineage");
    }
    let tabStripLayout = current.tabStripLayout;
    if ("tabStripLayout" in patch) {
      const offered = patch.tabStripLayout ?? null;
      tabStripLayout =
        this.store === null
          ? offered
          : this.store.admitOrganizationLayout(
              offered,
              current,
              patch.organizationLayoutRevision ?? 0,
            );
    }
    const proposed: PerWindowSnapshot = {
      ...(current.revision === undefined ? {} : { revision: current.revision }),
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
      tabStripLayout,
      activeRoute:
        "activeRoute" in patch
          ? (patch.activeRoute ?? null)
          : current.activeRoute,
    };
    const admitted =
      this.store?.withoutRetiredOrganizations(proposed) ?? proposed;
    const candidate = this.reconcileLandingSnapshot(
      windowId,
      admitted,
      "store",
    );
    const changed = lineageChanged || !isDeepStrictEqual(candidate, stored);
    const next = changed
      ? {
          ...candidate,
          revision: Math.max(
            (stored.revision ?? 0) + 1,
            candidate.revision ?? 0,
          ),
        }
      : stored;
    this.snapshots.set(windowId, next);
    const acknowledgement: PerWindowStateUpdateAcknowledgement = {
      capabilities: this.capabilities(),
      revision: next.revision ?? 0,
    };
    const entries: Record<string, PerWindowSnapshot> = { [windowId]: next };
    const upgrades = this.applyLandingRecoveryUpgrades(
      windowId,
      entries,
      recoveryWrites,
    );
    if (this.store === null) {
      this.publishWindowUpdate(windowId, restoredDraftIds);
      return Promise.resolve(acknowledgement);
    }
    this.store.recordLandingRecoveryWrites(
      [...recoveryWrites.values()].map(
        ({ token, windowId: owner, draft, upgrade }) => ({
          token,
          windowId: owner,
          draftId: draft.id,
          fingerprint: landingDraftContentFingerprint(draft.content),
          ...(upgrade ? { upgrade: true } : {}),
        }),
      ),
    );
    const confirmed = this.recordConfirmedLandingRecoveries(windowId, patch);
    // Equal updates still inherit the record's pending durability.
    const durableWrite = this.store.setWindowSnapshots(
      entries,
      lineageEdits,
      null,
    );
    return durableWrite.then(() => {
      this.publishWindowUpdate(windowId, restoredDraftIds);
      for (const [owner, draftIds] of upgrades)
        if (owner !== windowId) this.publishWindowUpdate(owner, draftIds);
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
      if (!confirmed)
        throw new Error("landing recovery confirmation is pending");
      return acknowledgement;
    });
  }

  private publishWindowUpdate(
    windowId: string,
    restoredDraftIds: readonly string[],
  ): void {
    const snapshot = this.landingProjection(windowId);
    this.events.emit("change", {
      windowId,
      snapshot:
        restoredDraftIds.length === 0
          ? snapshot
          : {
              ...snapshot,
              landingDraftsRestored: restoredDraftIds,
            },
      origin: restoredDraftIds.length === 0 ? "update" : "landing-restore",
    });
  }

  private recordConfirmedLandingRecoveries(
    windowId: string,
    patch: PerWindowStatePatch,
  ): boolean {
    const confirmations = (patch.landingDraftEdits ?? [])
      .filter((edit) => edit.kind === "confirm-recovery")
      .filter(
        ({ clearRevision }) => clearRevision === this.landingClearRevision,
      );
    if (confirmations.length === 0) return true;
    const readable = this.delivered?.landingRecoveryUpgrades?.(windowId);
    const issued =
      readable ?? this.delivered?.issuedLandingRecoveryUpgrades?.(windowId);
    // Record proof alongside an edit or removal, even if the ledger cannot
    // yet consume it. This still requires an earlier durable offer.
    const accepted = this.store?.acknowledgeLandingRecoveryWrites(
      confirmations.flatMap(({ draftId, token }) => {
        const claim = issued?.[draftId];
        return claim?.token === token
          ? [{ windowId, draftId, token, fingerprint: claim.fingerprint }]
          : [];
      }),
    );
    return readable !== null && accepted === true;
  }

  private applyLandingRecoveryUpgrades(
    writer: string,
    entries: Record<string, PerWindowSnapshot>,
    writes: ReadonlyMap<string, LandingRecoveryWrite>,
  ): ReadonlyMap<string, readonly string[]> {
    const upgrades = new Map<string, string[]>();
    for (const { windowId, draft, upgrade } of writes.values()) {
      if (!upgrade) continue;
      const restored = upgrades.get(windowId) ?? [];
      restored.push(draft.id);
      upgrades.set(windowId, restored);
      if (windowId === writer) continue;
      const current = entries[windowId] ?? this.storedSnapshot(windowId);
      const upgraded = {
        ...current,
        revision: (current.revision ?? 0) + 1,
        landingDrafts: current.landingDrafts.map((row) =>
          row.id === draft.id ? draft : row,
        ),
      };
      entries[windowId] = upgraded;
      this.snapshots.set(windowId, upgraded);
    }
    return upgrades;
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

  hasDurableRecoveryDraft(
    draftId: string,
    fingerprint: string,
  ): boolean | null {
    this.followClear();
    const snapshots = this.store?.durableWindowSnapshots();
    if (snapshots === null || snapshots === undefined) return null;
    let held = false;
    for (const { landingDrafts } of Object.values(snapshots)) {
      for (const draft of landingDrafts) {
        if (
          draft.id !== draftId &&
          landingDraftContentFingerprint(draft.content) !== fingerprint
        )
          continue;
        const state = this.delivered?.retiredState(draft.id) ?? "unknown";
        if (state === "live") return true;
        if (state === "unknown") held = true;
      }
    }
    return held ? null : false;
  }

  async clearLegacyLandingSources(
    sources: ReadonlyMap<string, readonly PerWindowLandingDraft[]>,
  ): Promise<void> {
    const changes: Record<string, PerWindowSnapshot> = {};
    for (const [windowId, rows] of sources) {
      const current = this.servedLandingSnapshot(windowId);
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

  private preserveHeldRows(
    before: readonly PerWindowLandingDraft[],
    accepted: readonly PerWindowLandingDraft[],
  ): readonly PerWindowLandingDraft[] {
    const ledger = this.delivered;
    if (ledger === null) return accepted;
    // A projection cannot remove rows quarantined from the renderer's view.
    const present = new Set(accepted.map(({ id }) => id));
    const held = before.filter(
      ({ id }) => !present.has(id) && ledger.retiredState(id) === "unknown",
    );
    return [...accepted, ...held];
  }

  private applyLandingDraftEdits(
    windowId: string,
    current: readonly PerWindowLandingDraft[],
    edits: NonNullable<PerWindowStatePatch["landingDraftEdits"]>,
    restoredDraftIds: string[],
    recoveryWrites: Map<string, LandingRecoveryWrite>,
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
        if (edit.recovery !== undefined) {
          if (recoveryWrites.has(id)) continue;
          const accepted = this.claimLandingRecovery(
            windowId,
            rows.get(id),
            edit.draft,
            edit.recovery,
            edit.clearRevision,
          );
          if (accepted === null) continue;
          recoveryWrites.set(id, accepted);
          if (accepted.windowId === windowId) {
            restoredDraftIds.push(id);
            rows.set(id, accepted.draft);
          }
          continue;
        }
        if (rows.has(id) || this.transferredDrafts.has(id)) continue;
        rows.set(
          id,
          this.orderLocalContentEdit(
            { ...edit.draft, settings: null },
            undefined,
          ),
        );
        continue;
      }
      if (edit.kind === "confirm-recovery") continue;
      const original = rows.get(edit.draftId);
      const row =
        original ?? this.deliveredRows.get(windowId)?.get(edit.draftId);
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
      const successorId =
        original === undefined
          ? editedLandingDraftId(windowId, row.id)
          : row.id;
      const successor = rows.get(successorId);
      const previous = successor ?? row;
      const parsed = parseLandingDraft({
        ...previous,
        ...edit.fields,
        id: row.id,
        ownershipEpoch: row.ownershipEpoch,
        settings: row.settings,
      });
      if (parsed === null) continue;
      const updated = this.orderLocalContentEdit(parsed, previous);
      if (original !== undefined) {
        rows.set(row.id, updated);
      } else {
        const retained = this.retainEditedLandingDraft(windowId, updated);
        if (
          retained === null ||
          (successor !== undefined &&
            successor.sendDuringEdit !== retained.sendDuringEdit)
        )
          continue;
        rows.set(retained.id, retained);
        restoredDraftIds.push(retained.id);
      }
    }
    return [...rows.values()];
  }

  private claimLandingRecovery(
    writer: string,
    local: PerWindowLandingDraft | undefined,
    offered: PerWindowLandingDraft,
    recovery: DisplacedDraftRecovery,
    clearRevision: number,
  ): LandingRecoveryWrite | null {
    let windowId = writer;
    let previous = local;
    for (const [owner, snapshot] of this.savedLandingSnapshots()) {
      if (owner === writer) continue;
      const candidate = snapshot.landingDrafts.find(
        ({ id }) => id === offered.id,
      );
      if (candidate === undefined) continue;
      if (previous !== undefined) return null;
      windowId = owner;
      previous = candidate;
    }
    if (
      this.delivered?.retiredState(offered.id) !== "live" ||
      (previous === undefined && this.transferredDrafts.has(offered.id)) ||
      previous?.localContentEditId !== undefined
    )
      return null;
    const previousFingerprint =
      previous === undefined
        ? null
        : landingDraftContentFingerprint(previous.content);
    const token = this.delivered.claimLandingRecoveryWrite?.(
      recovery,
      offered.id,
      clearRevision,
      landingDraftContentFingerprint(offered.content),
      previousFingerprint,
      windowId,
    );
    if (token === undefined || token === null) return null;
    const draft: PerWindowLandingDraft =
      previous === undefined
        ? this.orderLocalContentEdit({ ...offered, settings: null }, undefined)
        : { ...previous, content: offered.content, localContentEdit: true };
    return { token, windowId, draft, upgrade: previousFingerprint !== null };
  }

  private orderLocalContentEdit(
    draft: PerWindowLandingDraft,
    previous: PerWindowLandingDraft | undefined,
  ): PerWindowLandingDraft {
    const editId = draft.localContentEditId;
    const sendDuringEdit =
      editId === previous?.localContentEditId
        ? previous?.sendDuringEdit
        : this.delivered?.latestSendSequence(draft.id);
    return {
      ...draft,
      sendDuringEdit:
        editId === undefined ? undefined : (sendDuringEdit ?? undefined),
    };
  }

  private acceptsLandingLineage(
    windowId: string,
    edit: LandingDraftLineageEdit,
  ): boolean {
    if (
      edit.kind === "link" &&
      this.delivered !== null &&
      this.delivered.retiredState(edit.draftId) !== "live"
    )
      return false;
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
        return this.orderLocalContentEdit(draft, previous);
      return this.orderLocalContentEdit(
        {
          ...draft,
          settings: previous.settings,
          ...(previous.accountFollowsDefault
            ? { accountFollowsDefault: true }
            : {}),
        },
        previous,
      );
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
   * delivered draft is kept, and the ones loaded already go.
   */
  bindDeliveredLandingDrafts(delivered: DeliveredLandingDrafts): void {
    this.delivered = delivered;
    delivered.bindLandingRecoveryProof?.((token, waiting) => {
      const written = this.store?.hasDurableLandingRecoveryWrite(token) ?? null;
      if (written !== false || waiting === null) return written;
      const row = this.store
        ?.durableWindowSnapshots()
        ?.[waiting.windowId]?.landingDrafts.find(
          ({ id }) => id === waiting.draftId,
        );
      return row !== undefined &&
        landingDraftContentFingerprint(row.content) === waiting.fingerprint
        ? null
        : false;
    });
    this.store?.bindLandingRecoveryWrites(
      () => delivered.activeLandingRecoveryClaims?.() ?? null,
      () => delivered.checkLandingRecoveryWrites?.(),
    );
    const reconcile = (): void => {
      this.commitDelivered(null, null).catch(() => {
        // Not yet written: the deliveries are kept until it is.
      });
    };
    let held = !delivered.retirementReady();
    delivered.onRetirementChange(() => {
      if (!delivered.retirementReady()) {
        held = true;
        return;
      }
      if (!held) return;
      held = false;
      this.followClear();
      reconcile();
      for (const windowId of this.snapshots.keys()) {
        const snapshot = this.landingProjection(windowId);
        if (snapshot.landingDrafts.length === 0) continue;
        this.events.emit("change", {
          windowId,
          snapshot: {
            ...snapshot,
            landingDraftsRestored: snapshot.landingDrafts.map(({ id }) => id),
          },
          origin: "landing-restore",
        });
      }
    });
    // Windows a file unread at launch brings back are filtered as they come,
    // and their removals count once that file is written.
    this.store?.filterRecoveredWindows((windowId, snapshot) =>
      this.reconcileLandingSnapshot(windowId, snapshot, "store"),
    );
    this.store?.onRecovered(reconcile);
    reconcile();
  }

  removeDeliveredLandingDraft(
    draftId: string,
    writerWindowId: string | null,
  ): Promise<void> {
    return this.commitDelivered(draftId, writerWindowId);
  }

  /** The sending window places the epic before it drops its own draft. */
  private async commitDelivered(
    draftId: string | null,
    writerWindowId: string | null,
  ): Promise<void> {
    this.followClear();
    const source = this.delivered;
    const revision = source?.deliveryRevision() ?? 0;
    for (const rows of this.deliveredRows.values())
      for (const id of rows.keys())
        if ((source?.sentFingerprints(id).size ?? 0) === 0) rows.delete(id);
    const changes: Record<string, PerWindowSnapshot> = {};
    const replacements = new Map<string, string[]>();
    const removed = new Set<string>();
    if (draftId !== null) removed.add(draftId);
    for (const [windowId, snapshot] of this.snapshots) {
      const kept = this.reconcileLandingSnapshot(windowId, snapshot, "store");
      if (kept === snapshot) continue;
      changes[windowId] = kept;
      this.snapshots.set(windowId, kept);
      const bases =
        this.deliveredRows.get(windowId) ??
        new Map<string, PerWindowLandingDraft>();
      this.deliveredRows.set(windowId, bases);
      for (const draft of snapshot.landingDrafts) {
        if (source?.retiredState(draft.id) !== "retired") continue;
        bases.set(draft.id, draft);
        removed.add(draft.id);
      }
      replacements.set(
        windowId,
        kept.landingDrafts
          .filter((draft) => !snapshot.landingDrafts.includes(draft))
          .map(({ id }) => id),
      );
    }
    if (removed.size > 0)
      for (const windowId of this.snapshots.keys()) {
        const restored = replacements.get(windowId) ?? [];
        if (windowId === writerWindowId && restored.length === 0) continue;
        this.events.emit("change", {
          windowId,
          snapshot: {
            ...this.landingProjection(windowId),
            ...(windowId === writerWindowId
              ? {}
              : { landingDraftsRemoved: [...removed] }),
            ...(restored.length === 0
              ? {}
              : { landingDraftsRestored: restored }),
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

  /**
   * Apply main's admission rule to a window row. An unknown row stays in the
   * stored snapshot for recovery and is withheld from every renderer-facing read.
   */
  private reconcileLandingSnapshot(
    windowId: string,
    snapshot: PerWindowSnapshot,
    purpose: "store" | "serve",
  ): PerWindowSnapshot {
    const source = this.delivered;
    if (source === null) return snapshot;
    let { activeLandingDraftId } = snapshot;
    let changed = false;
    const kept = new Map<string, PerWindowLandingDraft>();
    for (const draft of snapshot.landingDrafts) {
      const state = source.retiredState(draft.id);
      if (state === "live" || (state === "unknown" && purpose === "store")) {
        kept.set(draft.id, draft);
        continue;
      }
      changed = true;
      const retained =
        state === "retired"
          ? this.retainEditedLandingDraft(windowId, draft)
          : null;
      if (
        retained !== null &&
        !kept.has(retained.id) &&
        source.retiredState(retained.id) === "live"
      )
        kept.set(retained.id, retained);
      if (activeLandingDraftId === draft.id)
        activeLandingDraftId =
          retained !== null && kept.has(retained.id) ? retained.id : null;
    }
    if (!changed) return snapshot;
    return {
      ...snapshot,
      revision:
        purpose === "store" ? (snapshot.revision ?? 0) + 1 : snapshot.revision,
      landingDrafts: [...kept.values()],
      activeLandingDraftId,
    };
  }

  private retainEditedLandingDraft(
    windowId: string,
    draft: PerWindowLandingDraft,
  ): PerWindowLandingDraft | null {
    const sendSequence = this.delivered?.latestSendSequence(draft.id);
    if (
      sendSequence == null ||
      (draft.localContentEdit !== true && draft.sendDuringEdit !== sendSequence)
    )
      return null;
    const sent = this.delivered?.sentFingerprints(draft.id);
    if (
      sent === undefined ||
      sent.size === 0 ||
      sent.has(landingDraftContentFingerprint(draft.content))
    )
      return null;
    const {
      ownershipEpoch: _ownership,
      mirrorHostId: _host,
      ...retained
    } = draft;
    return {
      ...retained,
      id: editedLandingDraftId(windowId, draft.id),
      retainedEdit: true,
      sendDuringEdit: sendSequence ?? undefined,
      runSettingsKey: draft.runSettingsKey ?? draft.id,
    };
  }

  landingDraftMoveAdmission(
    sourceWindowId: string,
    draftId: string,
  ): LandingDraftRetiredState {
    return this.storedSnapshot(sourceWindowId).landingDrafts.some(
      (draft) => draft.id === draftId,
    )
      ? (this.delivered?.retiredState(draftId) ?? "live")
      : "retired";
  }

  waitForLandingDraftMove(
    sourceWindowId: string,
    destinationWindowId: string,
    draftId: string,
    signal: AbortSignal,
  ): Promise<LandingDraftTransfer | null> {
    if ([...this.pendingLandingMoves.values()].includes(draftId))
      return Promise.resolve(null);
    this.pendingLandingMoves.set(destinationWindowId, draftId);
    return new Promise((resolve) => {
      const finish = (admitted: boolean): void => {
        stop?.();
        this.off("change", sourceChanged);
        signal.removeEventListener("abort", cancel);
        this.pendingLandingMoves.delete(destinationWindowId);
        if (!admitted) {
          this.events.emit("change", {
            windowId: destinationWindowId,
            snapshot: {
              ...this.landingProjection(destinationWindowId),
              landingDraftsRestored: [],
            },
            origin: "landing-restore",
          });
        }
        resolve(
          admitted
            ? this.moveLandingDraft(
                sourceWindowId,
                destinationWindowId,
                draftId,
              )
            : null,
        );
      };
      const cancel = (): void => finish(false);
      const check = (): void => {
        const verdict = this.landingDraftMoveAdmission(sourceWindowId, draftId);
        if (verdict === "unknown") return;
        finish(verdict === "live");
      };
      const sourceChanged: PerWindowStateListener = ({ windowId }) => {
        if (
          windowId === sourceWindowId &&
          this.landingDraftMoveAdmission(sourceWindowId, draftId) === "retired"
        )
          finish(false);
      };
      const stop = this.delivered?.onRetirementChange(check);
      this.on("change", sourceChanged);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      else check();
    });
  }

  moveLandingDraft(
    sourceWindowId: string,
    destinationWindowId: string,
    draftId: string,
  ): LandingDraftTransfer | null {
    if (this.landingDraftMoveAdmission(sourceWindowId, draftId) !== "live")
      return null;
    const source = this.storedSnapshot(sourceWindowId);
    const original = source.landingDrafts.find((draft) => draft.id === draftId);
    if (original === undefined) return null;
    const draft = {
      ...original,
      ...(original.closed === true ? { closed: false } : {}),
      ownershipEpoch: randomUUID(),
    };
    const destination = this.storedSnapshot(destinationWindowId);
    const owner = {
      windowId: destinationWindowId,
      epoch: draft.ownershipEpoch,
    };
    this.transferredDrafts.set(draftId, owner);
    const accepted = this.commitSnapshots(
      {
        [sourceWindowId]: withoutDraft(
          this.storedSnapshot(sourceWindowId),
          draftId,
        ),
        [destinationWindowId]: {
          ...destination,
          revision: (destination.revision ?? 0) + 1,
          landingDrafts: [...destination.landingDrafts, draft],
          activeLandingDraftId: draft.id,
          activeRoute: buildDraftInitialRoute(draft.id),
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
      accepted,
    };
  }

  /** Null means the move can no longer be rolled back. */
  rollbackLandingDraftMove(
    transfer: LandingDraftTransfer,
  ): Promise<void> | null {
    const { sourceWindowId, destinationWindowId, draft } = transfer;
    const owner = this.transferredDrafts.get(draft.id);
    const destination = this.storedSnapshot(destinationWindowId);
    if (
      this.delivered?.retiredState(draft.id) === "retired" ||
      owner?.windowId !== destinationWindowId ||
      owner.epoch !== draft.ownershipEpoch ||
      destination.landingDrafts.find((row) => row.id === draft.id) !== draft
    )
      return null;

    const source = this.storedSnapshot(sourceWindowId);
    const restored = { ...draft, ownershipEpoch: randomUUID() };
    const restoredOwner = {
      windowId: sourceWindowId,
      epoch: restored.ownershipEpoch,
    };
    this.transferredDrafts.set(draft.id, restoredOwner);
    return this.commitSnapshots(
      {
        [destinationWindowId]: withoutDraft(destination, draft.id),
        [sourceWindowId]: {
          ...source,
          revision: (source.revision ?? 0) + 1,
          landingDrafts: [...source.landingDrafts, restored],
          ...(transfer.wasActive && source.activeLandingDraftId === null
            ? { activeRoute: buildDraftInitialRoute(draft.id) }
            : {}),
          activeLandingDraftId:
            source.activeLandingDraftId ??
            (transfer.wasActive ? draft.id : null),
        },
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
        this.reconcileLandingSnapshot(windowId, snapshot, "store"),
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
    // The store publishes on acceptance under the startup hold. Otherwise
    // the first write attempt answers IPC and a successful write publishes.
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
    this.projectedOrganizationWindows.delete(windowId);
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

/** A patch without the fields that belong to whoever is signed in. */
function withoutTabFields({
  epicTabs: _epicTabs,
  activeTabId: _activeTabId,
  canvasByTabId: _canvasByTabId,
  activeLandingDraftId: _activeLandingDraftId,
  tabStripLayout: _tabStripLayout,
  organizationLayoutRevision: _organizationLayoutRevision,
  activeRoute: _activeRoute,
  ...rest
}: PerWindowStatePatch): PerWindowStatePatch {
  return rest;
}

function emptyWindowTabs(): ParkedWindowTabs {
  const { epicTabs, activeTabId, canvasByTabId } =
    createEmptyPerWindowSnapshot();
  return {
    epicTabs,
    activeTabId,
    canvasByTabId,
    tabStripLayout: null,
    activeRoute: null,
  };
}

/** Each draft without a person gets `hash`'s; none while signed out. */
function stampDraftOwners(
  drafts: readonly PerWindowLandingDraft[],
  hash: string | null,
): readonly PerWindowLandingDraft[] {
  if (hash === null || drafts.every((d) => d.ownerAccountHash !== undefined))
    return drafts;
  return drafts.map((draft) =>
    draft.ownerAccountHash === undefined
      ? { ...draft, ownerAccountHash: hash }
      : draft,
  );
}

function parkedAfterSwitch(
  parked: Readonly<Record<string, Readonly<Record<string, ParkedWindowTabs>>>>,
  incoming: string | null,
  outgoing: {
    readonly hash: string;
    readonly windows: Readonly<Record<string, ParkedWindowTabs>>;
  } | null,
): Readonly<Record<string, Readonly<Record<string, ParkedWindowTabs>>>> {
  const next = { ...parked };
  if (incoming !== null) delete next[incoming];
  if (outgoing !== null) next[outgoing.hash] = outgoing.windows;
  return next;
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

/** Use the same successor if a crash left the older window snapshot on disk. */
function editedLandingDraftId(windowId: string, draftId: string): string {
  return createHash("sha256")
    .update(windowId)
    .update("\0")
    .update(draftId)
    .digest("hex");
}
