import { MAX_EARLIER_KEPT_EDITS } from "../../ipc-contracts/window-types";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  hasLandingEditorEdit,
  type LandingRecoveryUpgrade,
} from "@traycer-clients/shared/landing-draft-projection";
import { isDeepStrictEqual } from "node:util";
import { buildDraftInitialRoute } from "../ipc/ipc-parsers";
import { parseLandingDraft } from "../../ipc-contracts/window-state-parsers";
import type {
  SiblingCopies,
  LandingDraftRetiredState,
} from "../desktop-state/landing-draft-retirements";
import {
  applyLandingDraftLineageEdits,
  landingDraftKeysToPrune,
  type LandingDraftLineage,
  type LandingDraftLineageEdit,
} from "@traycer-clients/shared/landing-draft-lineage";
import {
  closingDraftCopyId,
  closingDraftContent,
  landingSiblingFingerprint,
  landingDraftContentFingerprint,
  type ConfirmedLandingDraftSource,
  type DisplacedDraftRecovery,
} from "@traycer-clients/shared/landing-send-operations";
import { createHash, randomUUID } from "node:crypto";
import type { PendingLandingSourceRef } from "@/lib/sandboxes/pending-landing-source-ref";
import type {
  LandingSendStore,
  StagedLandingRetirement,
} from "../desktop-state/landing-send-store";
import { reconcileTaskTabLayout } from "./task-tab-layout";
import { EventEmitter } from "node:events";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import {
  clearClosedLandingSelection,
  isLandingDraftOpenHere,
  isLandingDraftRoute,
  projectLandingLayout,
} from "./landing-layout";
import type {
  JsonValue,
  MarkedDraftMove,
  MarkedDraftMoveRequest,
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStateCapabilities,
  PerWindowStatePatch,
  PerWindowStateUpdateAcknowledgement,
} from "../../ipc-contracts/window-types";
import type {
  DesktopStateStore,
  LandingRecoveryReceiptCandidate,
  LandingReturnFile,
  PendingLandingReturnLookup,
  StagedLandingMirror,
} from "./desktop-state-store";

export interface PerWindowStateChange {
  readonly windowId: string;
  readonly snapshot: PerWindowSnapshot;
  /**
   * Only renderer-authored updates can be echoes. Main's `landing-restore`
   * also reaches the writer when a pending send returns as a draft.
   */
  readonly origin:
    | "update"
    | "clear"
    | "landing-transfer"
    | "landing-restore"
    | "landing-delivered";
}

/** Durable draft retirements and receipts for displaced chat recovery. */
export interface DeliveredLandingDrafts {
  bindLandingSiblings?: LandingSendStore["bindLandingSiblings"];
  siblingCopiesFor?: LandingSendStore["siblingCopiesFor"];
  retireStagedSource?: LandingSendStore["retireStagedSource"];
  stagedRetirementCommitted?: LandingSendStore["stagedRetirementCommitted"];
  committedStagedRetirements?: LandingSendStore["committedStagedRetirements"];
  retryStagedLineage?: LandingSendStore["retryStagedLineage"];
  retiredState(draftId: string): LandingDraftRetiredState;
  hasPendingRetirement?(draftId: string): boolean;
  retirementReady(): boolean;

  deliveryRevision(): number;
  /** The window file no longer holds a delivered copy up to `revision`. */
  removalsWritten(revision: number): void;
  onRetirementChange(listener: () => void): () => void;
  bindLandingRecoveryProof?(
    read: (
      token: string,
      waiting:
        | (Omit<LandingRecoveryReceiptCandidate, "token"> & {
            readonly accountId: string;
          })
        | null,
    ) => boolean | null | "awaiting-renderer",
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

function stagedScopeHash(
  accountId: string,
  pendingId: string,
  source: PendingLandingSourceRef,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "staged-landing-retirement-v1",
        accountId,
        pendingId,
        source.windowId,
        source.draftId,
        source.ownershipEpoch,
        source.clearRevision,
      ]),
    )
    .digest("hex");
}

// A host ACK clears the dirty bit but leaves the authorship marker.
// A clock difference alone says nothing about which window edited a row.
function passiveHostCopy(row: PerWindowLandingDraft): boolean {
  return (
    row.mirrorHostId !== undefined &&
    (row.closed === true || row.closedOnThisDevice === true) &&
    row.ownershipEpoch === undefined &&
    row.localContentEdit !== true &&
    row.localContentEditId === undefined &&
    row.retainedEdit !== true &&
    row.deviceOnly === undefined
  );
}

// The renderer cannot echo main's record of the superseded host row.
// All fields that the renderer does project must still match exactly.
function projectedSource({
  returnedMirror: _marker,
  ...source
}: PerWindowLandingDraft) {
  return source;
}

// Compare what the person would reopen, independent of window and mirror state.
function closingDraftFields({
  id: _id,
  ownershipEpoch: _epoch,
  mirrorHostId: _host,
  closedOnThisDevice: _here,
  closed: _closed,
  lastTouchedAt: _time,
  selection: _caret,
  localContentEditId: _editId,
  localContentEdit: _dirty,
  retainedEdit: _retained,
  authoredDigest: _digest,
  keptSource: _source,
  returnedMirror: _returnedMirror,
  keepSubmittedContent: _returned,
  sendDuringEdit: _send,
  ...fields
}: PerWindowLandingDraft) {
  // The destination belongs to the copy. The old create request does not.
  if (isFieldRecord(fields.returnedSandbox)) {
    const { createTaskId: _task, ...destination } = fields.returnedSandbox;
    fields.returnedSandbox = { ...destination, clientRequestId: null };
  }
  return fields;
}

// A replay may find a copy the recipient has since edited. Walk the
// same alternatives on each retry, keeping distinct contents separately.
function availableCopyId(
  id: string,
  row: PerWindowLandingDraft,
  drafts: readonly PerWindowLandingDraft[],
): string {
  let candidate = id;
  for (let attempt = 1; ; attempt++) {
    const occupied = drafts.find((d) => d.id === candidate);
    if (
      !occupied ||
      landingSiblingFingerprint(occupied) === landingSiblingFingerprint(row)
    )
      return candidate;
    candidate = closingDraftCopyId(
      "collision",
      id,
      String(attempt),
      closingDraftContent(row),
    );
  }
}

function closingDraftCopy(
  windowId: string,
  row: PerWindowLandingDraft,
  survivors: readonly PerWindowSnapshot[],
): PerWindowLandingDraft | null {
  if (
    !row.localContentEdit &&
    row.localContentEditId === undefined &&
    !row.retainedEdit &&
    row.deviceOnly === undefined
  )
    return null;
  const content = closingDraftContent(row);
  if (
    !survivors.some((snapshot) =>
      snapshot.landingDrafts.some(
        (other) =>
          other.id === row.id &&
          !isDeepStrictEqual(content, closingDraftContent(other)),
      ),
    )
  )
    return null;
  const id = closingDraftCopyId(
    windowId,
    row.id,
    row.localContentEditId,
    content,
  );
  return independentCopy(
    row,
    availableCopyId(
      id,
      row,
      survivors.flatMap((s) => s.landingDrafts),
    ),
    randomUUID(),
  );
}

type SiblingSave = NonNullable<
  PerWindowStateUpdateAcknowledgement["landingSiblingSaves"]
>[number];
type SiblingPlan = SiblingCopies["plans"][string];
interface SiblingSlot {
  readonly pickKey: string | undefined;
  windowId: string;
  plan: SiblingPlan;
  current: () => boolean;
  epoch: string | null;
  kept: boolean;
  savedEditId: string | null;
  savedFingerprint: string;
}
interface SiblingRemoval {
  writer: string;
  draftId: string;
  seed: string;
  fingerprint: string;
}

function siblingKey(windowId: string, draftId: string) {
  return createHash("sha256")
    .update(JSON.stringify([windowId, draftId]))
    .digest("hex");
}
function siblingId(key: string, draftId: string, seed: string) {
  return closingDraftCopyId(key, draftId, seed, "open");
}
function siblingVersion(row: PerWindowLandingDraft) {
  return siblingKey(
    row.localContentEditId ?? "",
    landingSiblingFingerprint(row),
  );
}
function keepSibling(row: PerWindowLandingDraft, plan: SiblingPlan) {
  return (
    !!(
      row.localContentEditId ||
      row.localContentEdit ||
      row.retainedEdit ||
      row.deviceOnly
    ) &&
    (!row.localContentEditId || siblingVersion(row) !== plan.witnessed)
  );
}
// Only edits redirected from the retired draft extend its history. Edits
// addressed directly to the successor leave this evidence unchanged.
function redirectedSource(
  source: PerWindowLandingDraft["keptSource"],
  next: PerWindowLandingDraft,
) {
  const digest = next.authoredDigest;
  if (!source || source.draftId !== next.id) return {};
  if (!digest || source.digest === digest || source.earlier?.[0] === digest)
    return { keptSource: source };
  const earlier = [...(source.earlier ?? []), source.digest].filter(
    (value) => value !== digest,
  );
  // The first copy may still be the published version after many local edits.
  if (earlier.length > MAX_EARLIER_KEPT_EDITS) earlier.splice(1, 1);
  return { keptSource: { draftId: next.id, digest, earlier } };
}

function independentCopy(
  row: PerWindowLandingDraft,
  id: string,
  editId: string,
): PerWindowLandingDraft {
  return {
    ...closingDraftFields(row),
    // Stamp the edit actually copied, including cold replay and a peer
    // first seen while the retirement ledger was waiting for a retry.
    ...(row.authoredDigest
      ? { keptSource: { draftId: row.id, digest: row.authoredDigest } }
      : {}),
    id,
    runSettingsKey: row.runSettingsKey ?? row.id,
    lastTouchedAt: row.lastTouchedAt,
    selection: row.selection,
    closed: false,
    closedOnThisDevice: true,
    localContentEdit: true,
    localContentEditId: editId,
  };
}

function stagedMirror(
  windowId: string,
  expected: PerWindowLandingDraft,
): StagedLandingMirror {
  return (id, row) =>
    id !== windowId &&
    row.mirrorHostId === expected.mirrorHostId &&
    passiveHostCopy(row);
}

export type PendingLandingReturnProof =
  | { readonly kind: "held" }
  | { readonly kind: "absent" }
  | {
      readonly kind: "match";
      readonly windowId: string;
      readonly ownershipEpoch: string | null;
    };

interface LandingRecoveryWrite {
  readonly token: string;
  readonly windowId: string;
  readonly draft: PerWindowLandingDraft;
  readonly upgrade: boolean;
}

type PerWindowStateListener = (change: PerWindowStateChange) => void;

interface LandingBinding {
  readonly accountId: string;
  readonly admissionId: number;
  readonly writeAdmissionId: number;
  readonly windowLifetime: symbol;
}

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

function neutralLandingSnapshot(
  snapshot: PerWindowSnapshot,
): PerWindowSnapshot {
  const {
    landingPlacements: _placements,
    landingDraftLineage: _lineage,
    landingDraftLineageOnly: _lineageOnly,
    landingRecoveryUpgrades: _upgrades,
    pendingLandingDraftId: _pending,
    landingDraftsRestored: _restored,
    landingDraftsRestoredIfMissing: _restoredIfMissing,
    landingDraftsRemoved: _removed,
    landingDraftOwnershipChange: _ownership,
    landingDraftMove: _move,
    landingAdmissionId: _admission,
    neutralActiveRoute: _neutralRoute,
    ...rest
  } = snapshot;
  return {
    ...rest,
    landingDrafts: [],
    activeLandingDraftId: null,
    activeRoute:
      snapshot.activeRoute?.startsWith("/draft/") === true
        ? snapshot.neutralActiveRoute?.startsWith("/draft/") === true
          ? null
          : (snapshot.neutralActiveRoute ?? null)
        : snapshot.activeRoute,
    tabStripLayout: projectLandingLayout(snapshot.tabStripLayout ?? null)
      .layout,
  };
}

export const PER_WINDOW_STATE_CAPABILITIES: PerWindowStateCapabilities = {
  schemaVersion: 2,
  features: ["tab-strip-layout-v2", "active-route-v1"],
};

export type MarkedMoveWitnessSource = "notice" | "reply" | "return";

interface LandingMoveRequest {
  readonly draftId: string;
  readonly current: () => boolean;
  readonly marked:
    | (MarkedDraftMoveRequest & {
        readonly witness: (source: MarkedMoveWitnessSource) => string | null;
      })
    | undefined;
}

type ReadSourceMove = (
  windowId: string,
  source: "notice" | "reply",
) => MarkedDraftMove | undefined;

export interface LandingDraftTransfer {
  readonly readSourceMove?: ReadSourceMove;
  readonly readAfterClose?: () => {
    readonly windowId: string;
    readonly ownershipEpoch: string;
    readonly landingDraftMove: MarkedDraftMove;
  } | null;
  readonly sourceWindowId: string;
  readonly destinationWindowId: string;
  readonly draft: PerWindowLandingDraft;
  readonly sourceDraft: PerWindowLandingDraft;
  readonly wasActive: boolean;
  /** Resolves after ownership is published, even if startup owes the write. */
  readonly accepted: Promise<void>;
  readonly binding?: LandingBinding;
  readonly placement?: JsonValue;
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
    ...(snapshot.landingPlacements === undefined
      ? {}
      : {
          landingPlacements: snapshot.landingPlacements.filter(
            (entry) => placementDraftId(entry) !== draftId,
          ),
        }),
    ...(isLandingDraftRoute(snapshot.activeRoute, draftId)
      ? { activeRoute: null }
      : {}),
    activeLandingDraftId:
      snapshot.activeLandingDraftId === draftId
        ? null
        : snapshot.activeLandingDraftId,
  };
}

function placementDraftId(entry: JsonValue): string | null {
  return jsonObject(entry) &&
    jsonObject(entry.ref) &&
    entry.ref.kind === "draft" &&
    typeof entry.ref.id === "string"
    ? entry.ref.id
    : null;
}

function jsonObject(
  value: JsonValue | undefined,
): value is { readonly [key: string]: JsonValue } {
  return (
    value !== null &&
    value !== undefined &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

type PendingSourceLookup = (
  windowId: string,
  accountId: string,
  clearRevision: number,
  draftId: string,
  hostId: string | undefined,
) => boolean;

export class PerWindowState {
  private readonly events = new EventEmitter();
  private readonly store: DesktopStateStore | null;
  private readonly snapshots = new Map<string, PerWindowSnapshot>();
  private accounts: DesktopStateAdmissions | null = null;
  private readonly witnesses = new Map<string, string>();
  private readonly sequences = new Map<string, Map<string, number>>();
  // Include windows binding between dispatch and the durable window write.
  private readonly removing = new Map<string, SiblingRemoval>();
  private readonly siblings = new Map<string, SiblingSlot>();
  private readonly landingBindings = new Map<string, LandingBinding>();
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
  private pendingSource: PendingSourceLookup | null = null;
  private owedDelivery: { revision: number; changeCount: number } | null = null;

  bindPendingLandingSource(held: PendingSourceLookup): void {
    this.pendingSource = held;
  }

  private sourceHeld(
    windowId: string,
    draftId: string,
    hostId: string | undefined,
  ): boolean {
    const binding = this.landingBindings.get(windowId);
    return (
      binding !== undefined &&
      this.pendingSource?.(
        windowId,
        binding.accountId,
        this.landingClearRevision,
        draftId,
        hostId,
      ) === true
    );
  }

  // The pending record goes away when main returns a refused create to
  // Drafts. Its replacement still covers the old passive host listing.
  private returnedMirrors() {
    const sources = new Map<string, PerWindowLandingDraft>();
    for (const snapshot of this.savedLandingSnapshots().values()) {
      for (const draft of snapshot.landingDrafts) {
        if (draft.returnedMirror)
          sources.set(draft.returnedMirror.draftId, draft);
      }
    }
    return (row: PerWindowLandingDraft) => {
      const returned = sources.get(row.id);
      const source = returned?.returnedMirror;
      if (!returned || !source || source.hostId !== row.mirrorHostId)
        return false;
      // Different computers' clocks cannot order two edits. Without a
      // revision, suppress only a copy of the content we still have.
      if (!row.mirrorBase) {
        return (
          isDeepStrictEqual(row.content, returned.content) &&
          isDeepStrictEqual(row.workspace, returned.workspace) &&
          isDeepStrictEqual(row.settings, returned.settings)
        );
      }
      return (
        row.mirrorBase.storeId === source.storeId &&
        row.mirrorBase.revision <= source.revision
      );
    };
  }

  private publishMirrorRemoval(
    windowId: string,
    draftIds: readonly string[],
  ): void {
    if (!this.isLandingBound(windowId)) return;
    this.events.emit("change", {
      windowId,
      snapshot: {
        ...this.landingProjection(windowId),
        landingDraftsRemoved: draftIds,
      },
      origin: "landing-delivered",
    });
  }

  constructor(store: DesktopStateStore | null) {
    this.store = store;
    this.landingDraftLineage = store?.getLandingDraftLineage() ?? {};
    if (store !== null) {
      store.onWindowFileSaved((changeCount, sweepReady) => {
        const owed = this.owedDelivery;
        if (owed === null || changeCount < owed.changeCount) return;
        if (
          !sweepReady ||
          !store.landingSweepReady() ||
          this.delivered?.retirementReady() === false
        ) {
          if (
            store.landingSweepReady() &&
            this.delivered?.retirementReady() !== false
          )
            void this.commitDelivered(null, null).catch(() => undefined);
          else if (!store.landingSweepReady()) store.waitForLandingSweep();
          return;
        }
        this.delivered?.removalsWritten(owed.revision);
        if (this.owedDelivery === owed) this.owedDelivery = null;
      });
      for (const [windowId, snapshot] of Object.entries(
        store.getWindowSnapshots(),
      ))
        this.takeSnapshot(windowId, snapshot);
      store.onLandingRowsRestored((restored, durable) => {
        if (!durable && this.delivered !== null)
          void this.commitDelivered(null, null).catch(() => undefined);
        if (this.accounts !== null) {
          if (durable) {
            for (const [windowId, draftIds] of restored) {
              if (!this.isLandingBound(windowId) || draftIds.length === 0)
                continue;
              const saved = store.getWindowSnapshots()[windowId];
              if (saved === undefined) continue;
              const previous = this.snapshots.get(windowId);
              this.takeSnapshot(windowId, {
                ...saved,
                revision: Math.max(
                  (previous?.revision ?? 0) + 1,
                  saved.revision ?? 0,
                ),
              });
              this.events.emit("change", {
                windowId,
                snapshot: {
                  ...this.landingProjection(windowId),
                  landingDraftsRestored: draftIds,
                },
                origin: "landing-restore",
              });
            }
          }
          this.refreshLandingAccounts();
          return;
        }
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

  /** Bind reads and writes to the account that the window has loaded. */
  followAccounts(accounts: DesktopStateAdmissions): () => void {
    this.accounts = accounts;
    this.store?.isolateLanding();
    const stopClaimOwner = this.store?.followLandingClaimOwner(() => {
      const accountId = accounts.current().accountId;
      return accountId !== null && accounts.isVerified(accountId)
        ? credentialAccountHash(accountId)
        : null;
    });
    this.resetLandingAccounts();
    let previous = accounts.current();
    const stopAdmission = accounts.onAdmission((current) => {
      const changed =
        current.accountId !== previous.accountId ||
        (current.writeAdmissionId ?? current.admissionId) !==
          (previous.writeAdmissionId ?? previous.admissionId);
      previous = current;
      if (changed) {
        this.resetLandingAccounts();
        this.claimAvailableLanding();
      }
    });
    const stopRecovery = this.store?.onRecovered(() =>
      this.refreshLandingAccounts(),
    );
    this.claimAvailableLanding();
    return () => {
      stopAdmission();
      stopRecovery?.();
      stopClaimOwner?.();
      this.accounts = null;
      this.landingBindings.clear();
      this.forgetSiblings(undefined);
    };
  }

  private forgetSiblings(windowId: string | undefined): void {
    this.witnesses.clear();
    if (windowId === undefined) {
      this.siblings.clear();
      this.removing.clear();
      this.sequences.clear();
    } else {
      this.sequences.delete(windowId);
      for (const [key, slot] of this.siblings)
        if (slot.windowId === windowId) this.siblings.delete(key);
    }
  }

  private resetLandingAccounts(): void {
    this.followClear();
    void this.store?.mountLandingAccount(
      null,
      () => false,
      () => true,
    );
    this.landingBindings.clear();
    this.forgetSiblings(undefined);
    this.pendingLandingMoves.clear();
    this.transferredDrafts.clear();
    const ids = new Set([
      ...this.snapshots.keys(),
      ...Object.keys(this.store?.getWindowSnapshots() ?? {}),
    ]);
    for (const windowId of ids) {
      const previous = this.snapshots.get(windowId);
      const current =
        this.store?.getWindowSnapshots()[windowId] ??
        previous ??
        createEmptyPerWindowSnapshot();
      const snapshot = {
        ...createEmptyPerWindowSnapshot(),
        revision: Math.max(
          (previous?.revision ?? 0) + 1,
          current.revision ?? 0,
        ),
      };
      this.snapshots.set(windowId, snapshot);
      this.events.emit("change", {
        windowId,
        snapshot: {
          ...snapshot,
          landingClearRevision: this.landingClearRevision,
          landingAccountChanged: true,
          landingRoutePending: true,
        },
        origin: "landing-restore",
      });
    }
  }

  isLandingBound(windowId: string): boolean {
    const accounts = this.accounts;
    if (accounts === null) return true;
    const binding = this.landingBindings.get(windowId);
    if (binding === undefined) return false;
    const current = accounts.current();
    return (
      current.accountId === binding.accountId &&
      (current.writeAdmissionId ?? current.admissionId) ===
        binding.writeAdmissionId &&
      accounts.windowLifetime(windowId) === binding.windowLifetime &&
      accounts.canWrite(windowId, binding.accountId, binding.admissionId)
    );
  }

  requiresLandingAdmission(): boolean {
    return this.accounts !== null;
  }

  /** Recheck the binding after the durable legacy claim, before publication. */
  async bindLandingAccount(
    windowId: string,
    accountId: string,
    admissionId: number,
  ): Promise<boolean> {
    const accounts = this.accounts;
    if (accounts === null) return true;
    const current = accounts.current();
    if (!accounts.canWrite(windowId, accountId, admissionId)) return false;
    const windowLifetime = accounts.windowLifetime(windowId);
    if (windowLifetime === undefined) return false;
    const stillAdmitted = (): boolean =>
      accounts.windowLifetime(windowId) === windowLifetime &&
      accounts.canWrite(windowId, accountId, admissionId);
    const mounted = await this.store?.mountLandingAccount(
      credentialAccountHash(accountId),
      () => accounts.isVerified(accountId),
      stillAdmitted,
    );
    if (mounted === false || !stillAdmitted()) return false;
    const prior = this.landingBindings.get(windowId);
    const writeAdmissionId = current.writeAdmissionId ?? current.admissionId;
    const same =
      prior?.accountId === accountId &&
      prior.writeAdmissionId === writeAdmissionId &&
      prior.windowLifetime === windowLifetime;
    const previous = this.snapshots.get(windowId);
    if (!same) this.forgetSiblings(windowId);
    this.landingBindings.set(windowId, {
      accountId,
      admissionId,
      writeAdmissionId,
      windowLifetime,
    });
    const saved =
      this.store?.getWindowSnapshots()[windowId] ??
      previous ??
      createEmptyPerWindowSnapshot();
    const snapshot = {
      ...saved,
      revision: Math.max((previous?.revision ?? 0) + 1, saved.revision ?? 0),
    };
    this.takeSnapshot(windowId, snapshot);
    if (!same) {
      for (const removal of this.removing.values()) {
        if (windowId === removal.writer) continue;
        const row = saved.landingDrafts.find((d) => d.id === removal.draftId);
        this.reserveSibling(removal, windowId, row, false, saved.landingDrafts);
      }
    }
    const before = new Set(previous?.landingDrafts.map(({ id }) => id) ?? []);
    const projection = this.landingProjection(windowId);
    this.events.emit("change", {
      windowId,
      snapshot: {
        ...projection,
        ...(same
          ? {
              landingDraftsRestoredIfMissing: true,
              landingDraftsRestored: projection.landingDrafts
                .filter(
                  ({ id, retainedEdit }) =>
                    !before.has(id) || retainedEdit === true,
                )
                .map(({ id }) => id),
            }
          : { landingAccountChanged: true }),
      },
      origin: "landing-restore",
    });
    this.completeStagedLineage(windowId, accountId);
    return true;
  }

  refreshLandingAccounts(): void {
    const accounts = this.accounts;
    if (accounts === null) return;
    this.claimAvailableLanding();
    for (const [windowId, binding] of this.landingBindings) {
      if (!this.isLandingBound(windowId)) continue;
      void this.bindLandingAccount(
        windowId,
        binding.accountId,
        binding.admissionId,
      ).catch(() => undefined);
    }
  }

  private claimAvailableLanding(): void {
    const accounts = this.accounts;
    const accountId = accounts?.current().accountId ?? null;
    if (
      accounts === null ||
      accountId === null ||
      !accounts.isVerified(accountId)
    )
      return;
    void this.store
      ?.claimUnclaimedLanding(credentialAccountHash(accountId))
      .catch(() => undefined);
  }

  accountRetirementEvidenceChanged(): void {
    this.refreshLandingAccounts();
  }

  async retireAccount(hash: string): Promise<void> {
    if (this.store === null) return;
    const saved = this.store.retireAccount(hash);
    const accountId = this.accounts?.current().accountId;
    if (
      accountId !== null &&
      accountId !== undefined &&
      credentialAccountHash(accountId) === hash
    )
      this.resetLandingAccounts();
    await saved;
  }

  private takeSnapshot(windowId: string, loaded: PerWindowSnapshot): void {
    loaded = clearClosedLandingSelection(loaded);
    const routed = loaded.landingDrafts.find(
      (draft) =>
        isLandingDraftOpenHere(draft) &&
        isLandingDraftRoute(loaded.activeRoute, draft.id),
    );
    const snapshot = this.reconcileLandingSnapshot(
      loaded.activeLandingDraftId !== null || routed === undefined
        ? loaded
        : { ...loaded, activeLandingDraftId: routed.id },
      "store",
      windowId,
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

  private storedSnapshot(windowId: string): PerWindowSnapshot {
    return (
      this.snapshots.get(windowId) ??
      this.store?.getWindowSnapshots()[windowId] ??
      createEmptyPerWindowSnapshot()
    );
  }

  private mountedSnapshot(windowId: string): PerWindowSnapshot {
    return (
      this.store?.getWindowSnapshots()[windowId] ??
      this.storedSnapshot(windowId)
    );
  }

  private servedLandingSnapshot(windowId: string): PerWindowSnapshot {
    return this.reconcileLandingSnapshot(
      this.storedSnapshot(windowId),
      "serve",
      windowId,
    );
  }

  get(windowId: string): PerWindowSnapshot {
    const snapshot = this.servedLandingSnapshot(windowId);
    return this.isLandingBound(windowId)
      ? snapshot
      : { ...createEmptyPerWindowSnapshot(), revision: snapshot.revision ?? 0 };
  }

  /** Whether main keeps no tab for the window, drafts withheld from it included. */
  holdsNoTabs(windowId: string): boolean {
    const { landingDrafts, epicTabs } = this.reconcileLandingSnapshot(
      this.storedSnapshot(windowId),
      "store",
      windowId,
    );
    return landingDrafts.length === 0 && epicTabs.length === 0;
  }

  /** Every window's snapshot as main holds it, written to disk or not. */
  allSnapshots(): readonly PerWindowSnapshot[] {
    return [...this.snapshots.values()];
  }

  landingProjection(windowId: string): PerWindowSnapshot {
    this.followClear();
    if (!this.isLandingBound(windowId)) {
      return {
        ...this.get(windowId),
        landingClearRevision: this.landingClearRevision,
        landingRoutePending: true,
      };
    }
    const stored = this.storedSnapshot(windowId);
    const heldRoute = stored.landingDrafts.find(
      (draft) =>
        isLandingDraftOpenHere(draft) &&
        draft.id === stored.activeLandingDraftId &&
        isLandingDraftRoute(stored.activeRoute, draft.id) &&
        this.delivered?.retiredState(draft.id) === "unknown",
    );
    const pending =
      this.pendingLandingMoves.get(windowId) ??
      heldRoute?.id ??
      this.store?.heldLandingRoute(windowId);
    const served = this.get(windowId);
    const binding = this.landingBindings.get(windowId);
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
    const { neutralActiveRoute: _neutralRoute, ...published } = served;
    const snapshot = {
      ...published,
      ...(this.accounts === null
        ? {}
        : {
            landingAdmissionId: binding?.writeAdmissionId,
          }),
      ...(served.activeLandingDraftId === null &&
      this.store?.hasPendingLandingRoute(
        windowId,
        binding === undefined ? null : credentialAccountHash(binding.accountId),
      ) === true
        ? { landingRoutePending: true }
        : {}),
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
   * The window that pressed an accepted Clear loses its tabs, strip, route
   * and canvases, written only while it is bound under that Clear's admission.
   */
  clearPressedWindow(
    windowId: string,
  ): Promise<PerWindowStateUpdateAcknowledgement> {
    return this.update(windowId, {
      landingAdmissionId: this.landingBindings.get(windowId)?.writeAdmissionId,
      epicTabs: [],
      activeTabId: null,
      tabStripLayout: null,
      activeRoute: null,
      canvasByTabId: Object.fromEntries(
        Object.keys(this.get(windowId).canvasByTabId).map((key) => [key, null]),
      ),
    });
  }

  /**
   * A clear of local app state removed every unsent draft: every window's
   * landing drafts go, a move made before it can no longer be rolled back,
   * and an edit or a snapshot from before it brings none back.
   */
  clearLandingDrafts(clearRevision: number): Promise<void> {
    if (clearRevision <= this.landingClearRevision) return Promise.resolve();
    this.forgetSiblings(undefined);
    this.landingClearRevision = clearRevision;
    this.transferredDrafts.clear();
    const cleared: Record<string, PerWindowSnapshot> = {};
    for (const [windowId, snapshot] of this.snapshots) {
      if (
        snapshot.landingDrafts.length === 0 &&
        snapshot.activeLandingDraftId === null &&
        (snapshot.landingPlacements?.length ?? 0) === 0 &&
        snapshot.activeRoute?.startsWith("/draft/") !== true
      )
        continue;
      const next = {
        ...neutralLandingSnapshot(snapshot),
        revision: (snapshot.revision ?? 0) + 1,
      };
      cleared[windowId] = next;
      this.snapshots.set(windowId, next);
    }
    if (this.store === null || Object.keys(cleared).length === 0)
      return Promise.resolve();
    return this.store.setWindowSnapshots(cleared, [], null);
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
    if (this.accounts !== null && store !== null) {
      if (store.getDurableLegacyStash() !== generation) {
        const staged = store.stageUnclaimedLanding(
          windowId,
          restorable,
          generation,
        );
        this.claimAvailableLanding();
        await staged;
      }
      this.refreshLandingAccounts();
      return;
    }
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

  onDurableLandingClaim(
    listener: (
      accountId: string,
      isEligible: (windowId: string) => boolean,
    ) => void,
  ): () => void {
    return (
      this.store?.onDurableLandingClaim((owner) => {
        for (const [windowId, binding] of this.landingBindings) {
          if (credentialAccountHash(binding.accountId) !== owner) continue;
          const isEligible = (candidate: string): boolean => {
            const current = this.landingBindings.get(candidate);
            return (
              current?.accountId === binding.accountId &&
              current.writeAdmissionId === binding.writeAdmissionId &&
              this.isLandingBound(candidate)
            );
          };
          if (!isEligible(windowId)) continue;
          listener(binding.accountId, isEligible);
          break;
        }
      }) ?? (() => undefined)
    );
  }

  // A mounted sibling may still be editing its copy when the writer
  // retires the original. Its next projection can name the same pick.
  private prunablePicks(lineage: LandingDraftLineage, owner: string | null) {
    const keys = new Set(landingDraftKeysToPrune(lineage));
    if (keys.size === 0) return keys;
    for (const slot of this.siblings.values()) {
      if (!slot.pickKey || !keys.has(slot.pickKey) || !slot.current()) continue;
      const account = this.landingBindings.get(slot.windowId)?.accountId;
      if (account && credentialAccountHash(account) === owner)
        keys.delete(slot.pickKey);
    }
    return keys;
  }

  retiredLandingPickKeys(accountId: string | null): ReadonlySet<string> {
    return this.prunablePicks(
      this.store?.getDurableLandingDraftLineage(accountId) ??
        (this.accounts === null ? this.landingDraftLineage : {}),
      accountId === null ? null : credentialAccountHash(accountId),
    );
  }

  retiredLandingPickKeysForOwner(owner: string): ReadonlySet<string> {
    return this.prunablePicks(
      this.store?.getDurableLandingDraftLineageForOwner(owner) ?? {},
      owner,
    );
  }

  requestWrite(stillWaiting: () => boolean): void {
    this.store?.requestWrite(stillWaiting);
  }

  capabilities(): PerWindowStateCapabilities {
    return PER_WINDOW_STATE_CAPABILITIES;
  }

  update(
    windowId: string,
    // Only main seeds a new window before its renderer has loaded.
    patch: PerWindowStatePatch & { readonly seedFrom?: string },
  ): Promise<PerWindowStateUpdateAcknowledgement> {
    const currentAdmission = this.landingMoveLifetime(
      patch.seedFrom ?? windowId,
      patch.landingAdmissionId,
    );
    const offeredLayout =
      this.accounts !== null && "tabStripLayout" in patch
        ? projectLandingLayout(patch.tabStripLayout ?? null)
        : null;
    const draftRoute = patch.activeRoute?.startsWith("/draft/") === true;
    // Empty probes still wait for durability. Every field a renderer can
    // change belongs to the admission under which it captured the patch.
    if (!currentAdmission() && Object.keys(patch).length > 0)
      return Promise.resolve({
        capabilities: this.capabilities(),
        revision: this.get(windowId).revision ?? 0,
        landingRejected: true,
      });
    let landingRejected = false;
    const authoritative = this.mountedSnapshot(windowId);
    const publishedRevision = this.snapshots.get(windowId)?.revision ?? 0;
    const stored =
      publishedRevision > (authoritative.revision ?? 0)
        ? { ...authoritative, revision: publishedRevision }
        : authoritative;
    const current = this.reconcileLandingSnapshot(stored, "commit", windowId);
    // A whole list names no clear, so once one is applied a list with drafts
    // in it may be from before it and changes nothing; an empty one still
    // empties the window.
    const staleList =
      patch.landingDraftEdits === undefined &&
      "landingDrafts" in patch &&
      this.landingClearRevision > 0 &&
      (patch.landingDrafts ?? []).length > 0;
    const saves = new Map<string, SiblingSave>();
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
            saves,
          )
        : "landingDrafts" in patch
          ? this.acceptLandingDrafts(
              windowId,
              patch.landingDrafts ?? [],
              current,
            )
          : uniqueLandingDrafts(current.landingDrafts);
    // A delayed host list may still offer the old ID after the window
    // file was written, even after reload. Consult the pending send only
    // for newly arriving copies, never for an existing row or local edit.
    let returned: ((row: PerWindowLandingDraft) => boolean) | undefined;
    const echoes: string[] = [];
    const incoming =
      patch.landingDrafts !== undefined ||
      patch.landingDraftEdits?.some((edit) => edit.kind === "create");
    const present = incoming
      ? new Set(current.landingDrafts.map((row) => row.id))
      : null;
    const landingDrafts = this.preserveHeldRows(
      current.landingDrafts,
      present === null
        ? accepted
        : accepted.filter((row) => {
            if (
              !passiveHostCopy(row) ||
              present.has(row.id) ||
              (!this.sourceHeld(windowId, row.id, row.mirrorHostId) &&
                !(returned ??= this.returnedMirrors())(row))
            )
              return true;
            echoes.push(row.id);
            return false;
          }),
    );
    if (
      this.accounts !== null &&
      patch.landingDraftEdits?.some(
        (edit) =>
          edit.kind === "create" &&
          edit.recovery !== undefined &&
          !recoveryWrites.has(edit.draft.id),
      )
    )
      landingRejected = true;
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
      tabStripLayout =
        this.accounts === null
          ? (patch.tabStripLayout ?? null)
          : (offeredLayout?.layout ?? null);
    }
    const { epicTabs, openTabIds } = acceptTaskTabs(current.epicTabs, patch);
    const proposed: PerWindowSnapshot = {
      ...(current.revision === undefined ? {} : { revision: current.revision }),
      epicTabs,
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
      ...(this.accounts !== null &&
      (offeredLayout !== null || current.landingPlacements !== undefined)
        ? {
            landingPlacements:
              offeredLayout !== null
                ? offeredLayout.placements
                : (current.landingPlacements ?? []),
          }
        : {}),
      ...(current.neutralActiveRoute !== undefined ||
      (this.accounts !== null && "activeRoute" in patch && !draftRoute)
        ? {
            neutralActiveRoute:
              "activeRoute" in patch && !draftRoute
                ? (patch.activeRoute ?? null)
                : (current.neutralActiveRoute ?? null),
          }
        : {}),
      activeRoute:
        "activeRoute" in patch
          ? (patch.activeRoute ?? null)
          : current.activeRoute,
    };
    const selected = clearClosedLandingSelection(
      this.reconcileLandingSnapshot(proposed, "commit", windowId),
    );
    const candidate =
      openTabIds === null
        ? selected
        : reconcileTaskTabLayout(selected, openTabIds);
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
    if (changed && (patch.landingDraftEdits || patch.landingDrafts))
      this.observeSiblings(windowId, current, next);
    this.snapshots.set(windowId, next);
    const acknowledgement: PerWindowStateUpdateAcknowledgement = {
      capabilities: this.capabilities(),
      revision: next.revision ?? 0,
      ...(landingRejected ? { landingRejected: true } : {}),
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
    if (echoes.length > 0) this.publishMirrorRemoval(windowId, echoes);
    return durableWrite.then(() => {
      // The destination receives its seed when it binds.
      if (!currentAdmission() || !this.isLandingBound(windowId))
        return acknowledgement;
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
      if (!saves.size) return acknowledgement;
      const saved = [...saves.values()].filter((save) => {
        const slot = this.siblings.get(siblingKey(windowId, save.draftId));
        const owner = this.transferredDrafts.get(save.successorId);
        const target = owner?.windowId ?? windowId;
        if (
          !slot?.current() ||
          slot.plan.successorId !== save.successorId ||
          !this.isLandingBound(target) ||
          this.sequences.get(windowId)?.get(save.draftId) !== save.sequence ||
          this.delivered?.retiredState(save.successorId) !== "live"
        )
          return false;
        return this.mountedSnapshot(target).landingDrafts.some(
          (row) =>
            row.id === save.successorId &&
            row.ownershipEpoch === owner?.epoch &&
            row.localContentEditId === save.editId &&
            landingSiblingFingerprint(row) === slot.savedFingerprint,
        );
      });
      return saved.length
        ? { ...acknowledgement, landingSiblingSaves: saved }
        : acknowledgement;
    });
  }

  private publishWindowUpdate(
    windowId: string,
    restoredDraftIds: readonly string[],
  ): void {
    if (restoredDraftIds.length > 0 && !this.isLandingBound(windowId)) return;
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
      const current = entries[windowId] ?? this.mountedSnapshot(windowId);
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
    return this.accounts === null
      ? (this.store?.getLegacyLandingAccount() ?? null)
      : null;
  }

  claimLegacyLandingAccount(hash: string): Promise<void> {
    return this.accounts === null
      ? (this.store?.claimLegacyLandingAccount(hash) ?? Promise.resolve())
      : (this.store?.flush() ?? Promise.resolve());
  }

  async prepareLegacyLandingSnapshots(): Promise<void> {
    if (this.store?.loadedAuthoritatively() === false)
      await this.store.setWindowSnapshots({}, [], null);
  }

  savedLandingSnapshots(): ReadonlyMap<string, PerWindowSnapshot> {
    return new Map([
      ...this.snapshots,
      ...Object.entries(this.store?.getWindowSnapshots() ?? {}),
    ]);
  }

  /**
   * A renderer drain only proves its own receipt. Join the store's pending
   * write once before a whole-file proof. The proof still decides if another
   * edit arrived or the write failed.
   */
  pendingLandingWrite(): Promise<void> | null {
    return this.store === null || this.store.isDrained()
      ? null
      : this.store.settleLandingWrite().catch(() => undefined);
  }

  private lookupPendingLandingReturn(
    windowId: string,
    accountId: string,
    clearRevision: number,
    draftId: string,
    removed: {
      readonly retirement: "live" | "pending" | "retired";
      readonly windowId: string;
      readonly ownershipEpoch: string | null;
      readonly file: LandingReturnFile;
    } | null,
    mirror: StagedLandingMirror | null,
  ): PendingLandingReturnLookup {
    if (removed === null) this.followClear();
    else if (this.readAcceptedClear() !== clearRevision)
      return { kind: "held" };
    if (
      this.accounts === null ||
      this.landingBindings.get(windowId)?.accountId !== accountId ||
      !this.isLandingBound(windowId) ||
      this.landingClearRevision !== clearRevision ||
      (this.accounts.current().clearRevision ?? 0) !== clearRevision ||
      this.delivered === null ||
      !this.delivered.retirementReady() ||
      (removed?.retirement === "pending"
        ? this.delivered.hasPendingRetirement?.(draftId) !== true
        : this.delivered.retiredState(draftId) !==
          (removed?.retirement ?? "live")) ||
      [...this.pendingLandingMoves.values()].includes(draftId) ||
      this.store === null
    )
      return { kind: "held" };

    const row =
      removed !== null && removed.retirement !== "live"
        ? this.store.lookupRetiredLandingSource(
            accountId,
            draftId,
            removed.file,
          )
        : this.store.lookupLandingSource(accountId, draftId, mirror);
    if (row.kind === "absent") {
      // Removal leaves a moved row's epoch in memory to fence stale writers.
      // After restart a missing epoch cannot prove a previously moved source.
      const owner = removed ?? { windowId, ownershipEpoch: null };
      if (
        !this.ownsLandingIncarnation(
          owner.windowId,
          draftId,
          owner.ownershipEpoch,
        )
      )
        return { kind: "held" };
      for (const snapshot of this.snapshots.values()) {
        if (snapshot.landingDrafts.some(({ id }) => id === draftId))
          return { kind: "held" };
      }
    }
    return row;
  }

  /**
   * A pending return may resume in a sibling. Check admission there and
   * the recorded incarnation at the source. Absence permits recovery only,
   * never dispatch or a claim that this operation performed the removal.
   */
  stagedLandingSourceAbsent(
    requesterWindowId: string,
    accountId: string,
    writeAdmissionId: number,
    source: PendingLandingSourceRef,
  ): boolean {
    return (
      this.landingBindings.get(requesterWindowId)?.writeAdmissionId ===
        writeAdmissionId &&
      this.lookupPendingLandingReturn(
        requesterWindowId,
        accountId,
        source.clearRevision,
        source.draftId,
        { ...source, retirement: "live", file: "settled-file" },
        null,
      ).kind === "absent"
    );
  }

  /** A retired source is never evidence that an unissued send may resume.
   * Only the operation named by the ledger and its saved lineage can finish.
   * `busy-file` lets an active retirement, confirmation or driver proof hold
   * while an unrelated window write runs; recovery keeps `settled-file`. */
  stagedLandingSourceRetired(
    requesterWindowId: string,
    accountId: string,
    writeAdmissionId: number,
    pendingId: string,
    source: PendingLandingSourceRef,
    file: LandingReturnFile,
  ): boolean {
    const { draftId, clearRevision } = source;
    return (
      this.landingBindings.get(requesterWindowId)?.writeAdmissionId ===
        writeAdmissionId &&
      this.delivered?.stagedRetirementCommitted?.(
        draftId,
        stagedScopeHash(accountId, pendingId, source),
      ) === true &&
      this.lookupPendingLandingReturn(
        requesterWindowId,
        accountId,
        clearRevision,
        draftId,
        { ...source, retirement: "retired", file },
        null,
      ).kind === "absent" &&
      this.store?.getLandingDraftLineage()[draftId]?.status === "retired" &&
      this.store.getDurableLandingDraftLineage(accountId)[draftId]?.status ===
        "retired"
    );
  }

  /** Advisory only. Removal still checks the exact saved and live rows. */
  stagedSourceConflict(
    windowId: string,
    accountId: string,
    writeAdmissionId: number,
    clearRevision: number,
    expected: PerWindowLandingDraft,
  ): "same-content" | "different-content" | "no-conflict" | "held" {
    const binding = this.landingBindings.get(windowId);
    if (
      !this.isLandingBound(windowId) ||
      binding?.accountId !== accountId ||
      binding.writeAdmissionId !== writeAdmissionId ||
      this.readAcceptedClear() !== clearRevision ||
      this.landingClearRevision !== clearRevision
    )
      return "held";
    const mirror = stagedMirror(windowId, expected);
    let conflict = false;
    for (const [id, snapshot] of [
      ...this.snapshots,
      ...Object.entries(this.store?.getWindowSnapshots() ?? {}),
    ]) {
      if (id === windowId) continue;
      const row = snapshot.landingDrafts.find(
        (draft) => draft.id === expected.id,
      );
      if (!row || mirror(id, row)) continue;
      if (!isDeepStrictEqual(row.content, expected.content))
        return "different-content";
      conflict = true;
    }
    return conflict ? "same-content" : "no-conflict";
  }

  /**
   * Whether a staged landing source can be removed and later retired here:
   * the window file, the followed accounts and the delivered ledger's
   * retirement are all bound.
   */
  stagedSourceRemovalInstalled(): boolean {
    return (
      this.store !== null &&
      this.accounts !== null &&
      this.delivered?.retireStagedSource !== undefined &&
      this.delivered.stagedRetirementCommitted !== undefined
    );
  }

  /** Called only with the original removal proof after create acceptance. */
  async retireStagedLandingSource(
    windowId: string,
    accountId: string,
    writeAdmissionId: number,
    pendingId: string,
    source: PendingLandingSourceRef,
    mirrorHostId: string | null,
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    const sends = this.delivered;
    if (
      sends?.retireStagedSource === undefined ||
      sends.stagedRetirementCommitted === undefined ||
      windowId !== source.windowId ||
      this.accounts === null ||
      pendingId.trim().length === 0
    )
      return false;
    const bound = this.landingMoveLifetime(windowId, writeAdmissionId);
    const staged = this.stagedRetirement(
      accountId,
      stagedScopeHash(accountId, pendingId, source),
      { ...source },
      bound,
    );
    const saved = await sends.retireStagedSource(
      windowId,
      accountId,
      source.clearRevision,
      source.draftId,
      mirrorHostId,
      staged,
      () =>
        stillCurrent() &&
        bound() &&
        this.stagedLandingSourceAbsent(
          windowId,
          accountId,
          writeAdmissionId,
          source,
        ),
    );
    return (
      saved &&
      stillCurrent() &&
      bound() &&
      this.stagedLandingSourceRetired(
        windowId,
        accountId,
        writeAdmissionId,
        pendingId,
        source,
        "busy-file",
      )
    );
  }

  // Once main accepts the retirement, its existing write retry owns only
  // the bound source metadata. It cannot complete the renderer's operation.
  private stagedRetirement(
    accountId: string,
    scopeHash: string,
    source: PendingLandingSourceRef,
    bound: () => boolean,
  ): StagedLandingRetirement {
    const { windowId, draftId, clearRevision, ownershipEpoch } = source;
    const clearRevisions = () => [
      this.readAcceptedClear(),
      this.landingClearRevision,
      this.accounts?.current().clearRevision ?? 0,
    ];
    const held = () =>
      clearRevisions().every((revision) => revision === clearRevision) &&
      this.ownsLandingIncarnation(windowId, draftId, ownershipEpoch) &&
      ![...this.pendingLandingMoves.values()].includes(draftId) &&
      ![...this.snapshots.values()].some((snapshot) =>
        snapshot.landingDrafts.some((draft) => draft.id === draftId),
      );
    // An unsaved retirement stays its admission's.
    const owned = () =>
      this.landingBindings.get(windowId)?.accountId === accountId && held();
    const current = () => bound() && owned();
    return {
      scopeHash,
      ...(source.sentLanding ? { sentLanding: source.sentLanding } : {}),
      retryState: () => {
        if (!current()) return "stale";
        const row = this.lookupPendingLandingReturn(
          windowId,
          accountId,
          clearRevision,
          draftId,
          { ...source, retirement: "pending", file: "settled-file" },
          null,
        );
        if (row.kind === "saved") return "stale";
        return row.kind === "absent" ? "ready" : "held";
      },
      onCommitted: async () => {
        if (
          !held() ||
          this.delivered?.stagedRetirementCommitted?.(draftId, scopeHash) !==
            true
        )
          return false;
        // A committed retirement owes its lineage to the account: its source
        // window writes it while bound, and another bound window after that.
        const writer = [windowId, ...this.landingBindings.keys()].find(
          (id) =>
            this.landingBindings.get(id)?.accountId === accountId &&
            this.isLandingBound(id),
        );
        return (
          writer !== undefined &&
          (await this.writeStagedLineage(
            writer,
            accountId,
            draftId,
            ownershipEpoch,
          ))
        );
      },
      // A Clear past its revision or another account signed in leaves
      // nothing to record; the ledger keeps it for the account's next bind.
      owesLineage: () =>
        this.accounts?.current().accountId === accountId &&
        clearRevisions().every((revision) => revision <= clearRevision) &&
        // A closed window's moved source stays unproven: no writer is left.
        (ownershipEpoch === null ||
          this.landingBindings.has(windowId) ||
          this.accounts.windowLifetime(windowId) !== undefined),
    };
  }

  /**
   * Record a committed staged retirement's lineage through `windowId`'s
   * current binding. Done only once the window store and its durable copy
   * both hold the draft retired; a refused or failed write is not done.
   */
  private async writeStagedLineage(
    windowId: string,
    accountId: string,
    draftId: string,
    ownershipEpoch: string | null,
  ): Promise<boolean> {
    const binding = this.landingBindings.get(windowId);
    if (
      binding === undefined ||
      binding.accountId !== accountId ||
      !this.isLandingBound(windowId)
    )
      return false;
    const [lineage, delivered] = await Promise.allSettled([
      this.update(windowId, {
        landingAdmissionId: binding.writeAdmissionId,
        landingLineageEdits: [{ kind: "retire", draftId, ownershipEpoch }],
      }),
      this.removeDeliveredLandingDraft(draftId, windowId),
    ]);
    return (
      lineage.status === "fulfilled" &&
      lineage.value.landingRejected !== true &&
      delivered.status === "fulfilled" &&
      this.stagedLineageRetired(accountId, draftId)
    );
  }

  private stagedLineageRetired(accountId: string, draftId: string): boolean {
    return (
      this.store?.getLandingDraftLineage()[draftId]?.status === "retired" &&
      this.store.getDurableLandingDraftLineage(accountId)[draftId]?.status ===
        "retired"
    );
  }

  /**
   * Once `windowId` is bound, record every staged retirement its account's
   * ledger committed without a lineage, and write the owed ones again. A
   * write skipped or lost before a restart must not leave its source
   * unretired for good.
   */
  private completeStagedLineage(windowId: string, accountId: string): void {
    const lineage = this.store?.getLandingDraftLineage() ?? {};
    for (const draftId of this.delivered?.committedStagedRetirements?.(
      accountId,
    ) ?? []) {
      if (lineage[draftId]?.status === "retired") continue;
      // A moved source is recorded by the window holding its incarnation.
      const owner = this.transferredDrafts.get(draftId);
      if (owner !== undefined && owner.windowId !== windowId) continue;
      void this.writeStagedLineage(
        windowId,
        accountId,
        draftId,
        owner?.epoch ?? null,
      );
    }
    this.delivered?.retryStagedLineage?.();
  }

  /**
   * The staged handoff owns this one remove instead of the renderer's
   * ordinary projection. A missing row or a generic patch receipt alone
   * cannot show that this send removed the draft it consumed.
   */
  async removeStagedLandingDraft(
    pendingId: string,
    windowId: string,
    accountId: string,
    writeAdmissionId: number,
    clearRevision: number,
    expected: PerWindowLandingDraft,
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    const bound = this.landingMoveLifetime(windowId, writeAdmissionId);
    const current = () =>
      stillCurrent() &&
      bound() &&
      this.landingBindings.get(windowId)?.writeAdmissionId ===
        writeAdmissionId &&
      this.readAcceptedClear() === clearRevision;
    if (this.store === null || !current()) return false;

    const pending = this.pendingLandingWrite();
    if (pending !== null) {
      await pending;
      if (!current()) return false;
    }
    if (expected.closedOnThisDevice) return false;
    const mirror: StagedLandingMirror = (id, row) =>
      id !== windowId &&
      row.mirrorHostId === expected.mirrorHostId &&
      (passiveHostCopy(row) ||
        (expected.ownershipEpoch === undefined &&
          row.ownershipEpoch === undefined));
    const projected = projectedSource(expected);
    const source = this.checkLandingSource(
      windowId,
      accountId,
      clearRevision,
      expected.id,
      (saved, live) =>
        isDeepStrictEqual(projectedSource(saved), projected) &&
        isDeepStrictEqual(projectedSource(live), projected),
      mirror,
    );
    if (source.kind !== "match" || source.windowId !== windowId) return false;

    const draftId = expected.id;
    const { ownershipEpoch } = source;
    const entries: Record<string, PerWindowSnapshot> = {};
    for (const [id, snapshot] of this.snapshots) {
      if (
        id !== windowId &&
        snapshot.landingDrafts.some(
          (row) => row.id === draftId && !mirror(id, row),
        )
      )
        return false;
    }
    for (const [id, snapshot] of this.savedLandingSnapshots()) {
      const row = snapshot.landingDrafts.find((d) => d.id === draftId);
      if (row === undefined) continue;
      if (id !== windowId && !mirror(id, row)) return false;
      const revision = Math.max(
        snapshot.revision ?? 0,
        this.snapshots.get(id)?.revision ?? 0,
      );
      entries[id] = withoutDraft({ ...snapshot, revision }, draftId);
    }
    const store = this.store;
    // One file write. No closing sibling can return a short copy to the
    // writer between removal and the answer to the create.
    const removed = await store.saveStagedLandingRemoval(draftId, async () => {
      const removal = this.beginSiblingRemoval(windowId, expected, pendingId);
      for (const [id, snapshot] of Object.entries(entries)) {
        if (id !== windowId) {
          const row = this.mountedSnapshot(id).landingDrafts.find(
            (d) => d.id === draftId,
          );
          const plan =
            removal &&
            row &&
            this.reserveSibling(removal, id, row, true, snapshot.landingDrafts);
          if (
            row &&
            plan &&
            keepSibling(row, plan) &&
            !snapshot.landingDrafts.some((d) => d.id === plan.successorId)
          )
            entries[id] = {
              ...snapshot,
              landingDrafts: [
                ...snapshot.landingDrafts,
                independentCopy(
                  row,
                  plan.successorId,
                  row.localContentEditId ?? randomUUID(),
                ),
              ],
            };
        }
        this.snapshots.set(id, entries[id] ?? snapshot);
      }
      for (const id of Object.keys(entries))
        if (id !== windowId) this.announceSibling(id, draftId);
      this.finishSiblingRemoval(draftId);
      const writing = store.setWindowSnapshots(entries, [], null);
      for (const id of new Set([
        ...Object.keys(entries),
        ...this.landingBindings.keys(),
      ])) {
        if (id !== windowId) this.publishMirrorRemoval(id, [draftId]);
      }
      await writing;
      if (current()) this.publishWindowUpdate(windowId, []);
      return {
        capabilities: this.capabilities(),
        revision: entries[windowId]?.revision ?? 0,
      };
    });
    return (
      removed &&
      current() &&
      this.stagedLandingSourceAbsent(windowId, accountId, writeAdmissionId, {
        windowId,
        draftId,
        ownershipEpoch,
        clearRevision,
      })
    );
  }

  /**
   * Main has validated the proposal against the pending message. Recheck
   * its document and exact pending version synchronously at insertion.
   * An occupied ID is never a replacement target, even for an exact match.
   */
  async insertPendingLandingReturn(
    windowId: string,
    accountId: string,
    clearRevision: number,
    draft: PerWindowLandingDraft,
    stillCurrent: () => boolean,
  ): Promise<boolean> {
    const store = this.store;
    const bound = this.landingMoveLifetime(
      windowId,
      this.landingBindings.get(windowId)?.writeAdmissionId,
    );
    if (
      store === null ||
      draft.closed !== true ||
      draft.settings !== null ||
      draft.ownershipEpoch !== undefined ||
      !stillCurrent() ||
      !bound() ||
      this.lookupPendingLandingReturn(
        windowId,
        accountId,
        clearRevision,
        draft.id,
        null,
        null,
      ).kind !== "absent"
    )
      return false;

    const current = this.mountedSnapshot(windowId);
    const next = clearClosedLandingSelection({
      ...current,
      revision:
        Math.max(
          current.revision ?? 0,
          this.snapshots.get(windowId)?.revision ?? 0,
        ) + 1,
      landingDrafts: [...current.landingDrafts, draft],
    });
    this.snapshots.set(windowId, next);
    await store.savePendingLandingReturn(windowId, next);

    // The saved draft belongs to the window even when the request that
    // inserted it expired during the write. Only that request may finish.
    if (
      !bound() ||
      !this.restorePendingLandingReturn(
        windowId,
        accountId,
        clearRevision,
        windowId,
        draft,
      )
    )
      return false;
    return stillCurrent() && bound();
  }

  /**
   * An earlier save may have been hidden by a concurrent window write.
   * Announce only the exact closed row the caller proved. An archived
   * owner will read its row on bind, never through the requesting window.
   */
  restorePendingLandingReturn(
    windowId: string,
    accountId: string,
    clearRevision: number,
    ownerWindowId: string,
    expected: PerWindowLandingDraft,
  ): boolean {
    if (expected.closed !== true) return false;
    const proof = this.checkPendingLandingReturn(
      windowId,
      accountId,
      clearRevision,
      expected.id,
      (saved, live) =>
        isDeepStrictEqual(saved, expected) && isDeepStrictEqual(live, expected),
    );
    if (proof.kind !== "match" || proof.windowId !== ownerWindowId)
      return false;
    if (!this.isLandingBound(ownerWindowId)) return true;
    this.events.emit("change", {
      windowId: ownerWindowId,
      snapshot: {
        ...this.landingProjection(ownerWindowId),
        landingDraftsRestored: [expected.id],
        landingDraftsRestoredIfMissing: true,
      },
      origin: "landing-restore",
    });
    return true;
  }

  /**
   * Recheck immediately before removing the pending send. The caller's pure
   * comparison must use the original message and its verified attachments.
   */
  checkPendingLandingReturn(
    windowId: string,
    accountId: string,
    clearRevision: number,
    draftId: string,
    matches: (
      saved: PerWindowLandingDraft,
      live: PerWindowLandingDraft,
    ) => boolean,
  ): PendingLandingReturnProof {
    return this.checkLandingSource(
      windowId,
      accountId,
      clearRevision,
      draftId,
      matches,
      null,
    );
  }

  private checkLandingSource(
    windowId: string,
    accountId: string,
    clearRevision: number,
    draftId: string,
    matches: (
      saved: PerWindowLandingDraft,
      live: PerWindowLandingDraft,
    ) => boolean,
    mirror: StagedLandingMirror | null,
  ): PendingLandingReturnProof {
    const row = this.lookupPendingLandingReturn(
      windowId,
      accountId,
      clearRevision,
      draftId,
      null,
      mirror,
    );
    if (row.kind !== "saved") return row;

    // Mounting an account restores the other windows' rows before their
    // renderers bind. A bound owner must also be serving the mounted copy.
    const epoch = row.saved.ownershipEpoch ?? null;
    if (
      (row.live.ownershipEpoch ?? null) !== epoch ||
      !this.ownsLandingIncarnation(row.windowId, draftId, epoch) ||
      (this.isLandingBound(row.windowId) &&
        !isDeepStrictEqual(
          this.storedSnapshot(row.windowId).landingDrafts.find(
            (draft) => draft.id === draftId,
          ),
          row.live,
        )) ||
      !matches(row.saved, row.live)
    )
      return { kind: "held" };
    return { kind: "match", windowId: row.windowId, ownershipEpoch: epoch };
  }

  /** The draft is saved under this account, whatever its content, or retired. */
  pendingLandingReturnDraftExists(
    windowId: string,
    accountId: string,
    clearRevision: number,
    draftId: string,
  ): boolean {
    if (
      this.lookupPendingLandingReturn(
        windowId,
        accountId,
        clearRevision,
        draftId,
        null,
        null,
      ).kind === "saved"
    )
      return true;
    return (
      this.delivered?.retiredState(draftId) === "retired" &&
      this.landingBindings.get(windowId)?.accountId === accountId &&
      this.isLandingBound(windowId) &&
      this.landingClearRevision === clearRevision &&
      this.accounts !== null &&
      (this.accounts.current().clearRevision ?? 0) === clearRevision
    );
  }

  hasDurableRecoveryDraft(
    windowId: string,
    draftId: string,
    fingerprint: string,
  ): boolean | null {
    this.followClear();
    if (!this.isLandingBound(windowId)) return null;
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
      const current = this.reconcileLandingSnapshot(
        this.mountedSnapshot(windowId),
        "store",
        windowId,
      );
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
    const held = before.filter((draft) => {
      if (present.has(draft.id)) return false;
      const state = ledger.retiredState(draft.id);
      return (
        state === "unknown" ||
        (state === "live" &&
          draft.retainedEdit === true &&
          this.store?.landingRowsJudged() === false)
      );
    });
    return [...accepted, ...held];
  }

  private applyLandingDraftEdits(
    windowId: string,
    current: readonly PerWindowLandingDraft[],
    edits: NonNullable<PerWindowStatePatch["landingDraftEdits"]>,
    restoredDraftIds: string[],
    recoveryWrites: Map<string, LandingRecoveryWrite>,
    saves: Map<string, SiblingSave>,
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
        // The first projection can arrive after removal. Never reinstall
        // the old ID or let a delayed create overwrite a newer full set.
        const slot = this.siblings.get(siblingKey(windowId, id));
        // A failed ledger write is undecided. Keep a replacement under its
        // own ID so a retry can see that it no longer owns the source.
        if (
          slot?.current() &&
          (this.delivered?.retiredState(id) === "retired" ||
            this.sourceHeld(windowId, id, undefined))
        ) {
          const draft = edit.draft;
          if (
            !slot.kept &&
            keepSibling(draft, slot.plan) &&
            edit.clearRevision === this.landingClearRevision &&
            this.readAcceptedClear() === edit.clearRevision &&
            (draft.ownershipEpoch ?? null) === slot.epoch &&
            this.ownsLandingIncarnation(windowId, id, slot.epoch) &&
            this.delivered?.retiredState(slot.plan.successorId) === "live" &&
            !this.transferredDrafts.has(slot.plan.successorId) &&
            !rows.has(slot.plan.successorId)
          ) {
            const copy = independentCopy(
              { ...draft, settings: null },
              slot.plan.successorId,
              draft.localContentEditId ?? randomUUID(),
            );
            rows.set(copy.id, copy);
            slot.kept = true;
            slot.savedEditId = copy.localContentEditId ?? null;
            slot.savedFingerprint = landingSiblingFingerprint(copy);
            this.announceSibling(windowId, id);
          }
          continue;
        }
        rows.set(id, { ...edit.draft, settings: null });
        continue;
      }
      if (edit.kind === "confirm-recovery") continue;
      const row = rows.get(edit.draftId);
      if (
        edit.kind === "set" &&
        edit.siblingSequence !== undefined &&
        edit.siblingDraft !== undefined
      ) {
        const sequences =
          this.sequences.get(windowId) ?? new Map<string, number>();
        const previous = sequences.get(edit.draftId) ?? 0;
        if (edit.siblingSequence < previous) continue;
        if (!row) {
          if (this.redirectSibling(windowId, edit, rows, saves, previous)) {
            sequences.set(edit.draftId, edit.siblingSequence);
            this.sequences.set(windowId, sequences);
          }
          continue;
        }
        if (edit.siblingSequence === previous) continue;
      }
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
      const parsed = parseLandingDraft({
        ...row,
        ...edit.fields,
        id: row.id,
        ownershipEpoch: row.ownershipEpoch,
        settings: row.settings,
      });
      if (parsed === null) continue;
      if (
        edit.siblingSequence !== undefined &&
        edit.siblingDraft !== undefined
      ) {
        const sequences =
          this.sequences.get(windowId) ?? new Map<string, number>();
        sequences.set(edit.draftId, edit.siblingSequence);
        this.sequences.set(windowId, sequences);
      }
      rows.set(row.id, parsed);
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
      hasLandingEditorEdit(previous?.localContentEditId)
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
        ? { ...offered, settings: null }
        : { ...previous, content: offered.content, localContentEdit: true };
    return { token, windowId, draft, upgrade: previousFingerprint !== null };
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
    if (
      !drafts.some((row) => row.id === draftId) &&
      this.sourceHeld(windowId, draftId, undefined)
    )
      return false;
    if (
      drafts.some(
        (draft) => draft.id === draftId && draft.closedOnThisDevice === true,
      )
    )
      return false;
    const owner = this.transferredDrafts.get(draftId);
    return (
      owner === undefined ||
      (owner.windowId === windowId &&
        drafts.some((draft) => draft.id === draftId))
    );
  }

  /** Observe in the writer's direction only. A sibling typing the same
   * thing later is a different edit, including A -> X -> A. Eviction
   * merely keeps an extra copy. Never infer history from a host ACK. */
  private observeSiblings(
    writer: string,
    before: PerWindowSnapshot,
    after: PerWindowSnapshot,
  ): void {
    if (!this.isLandingBound(writer)) return;
    const old = new Map(before.landingDrafts.map((row) => [row.id, row]));
    for (const row of after.landingDrafts) {
      const previous = old.get(row.id);
      if (!previous && this.delivered?.retiredState(row.id) === "live")
        this.siblings.delete(siblingKey(writer, row.id));
      if (
        row.ownershipEpoch !== undefined ||
        previous === row ||
        row.localContentEditId !== undefined ||
        row.localContentEdit ||
        row.retainedEdit
      )
        continue;
      let fingerprint: string | undefined;
      for (const [peer, snapshot] of this.snapshots) {
        if (peer === writer || !this.isLandingBound(peer)) continue;
        const other = snapshot.landingDrafts.find((d) => d.id === row.id);
        if (!other?.localContentEditId || other.ownershipEpoch !== undefined)
          continue;
        fingerprint ??= landingSiblingFingerprint(row);
        if (
          (previous && landingSiblingFingerprint(previous) === fingerprint) ||
          landingSiblingFingerprint(other) !== fingerprint
        )
          continue;
        const key = JSON.stringify([writer, peer, row.id]);
        this.witnesses.set(key, siblingVersion(other));
        if (this.witnesses.size > 128) {
          const oldest = this.witnesses.keys().next();
          if (!oldest.done) this.witnesses.delete(oldest.value);
        }
      }
    }
  }

  private beginSiblingRemoval(
    writer: string,
    row: PerWindowLandingDraft,
    operationId: string,
  ) {
    const owner = this.landingBindings.get(writer);
    if (!owner || !this.isLandingBound(writer)) return undefined;
    const removal = {
      writer,
      draftId: row.id,
      seed: closingDraftCopyId(writer, row.id, operationId, {
        openSibling: credentialAccountHash(owner.accountId),
        clear: this.landingClearRevision,
      }),
      fingerprint: landingSiblingFingerprint(row),
    };
    this.removing.set(row.id, removal);
    // A just-opened editor may not have projected even its first mirror.
    for (const peer of this.landingBindings.keys()) {
      if (peer === writer || !this.isLandingBound(peer)) continue;
      const drafts = this.mountedSnapshot(peer).landingDrafts;
      if (!drafts.some((d) => d.id === row.id))
        this.reserveSibling(removal, peer, undefined, false, drafts);
    }
    return removal;
  }

  private finishSiblingRemoval(draftId: string) {
    const removal = this.removing.get(draftId);
    if (!removal) return;
    this.afterWindowSave(() => {
      if (this.removing.get(draftId) === removal) this.removing.delete(draftId);
    });
  }

  private reserveSibling(
    removal: SiblingRemoval,
    peer: string,
    row: PerWindowLandingDraft | undefined,
    observed: boolean,
    drafts: readonly PerWindowLandingDraft[],
  ) {
    const { writer, draftId, seed } = removal;
    const binding = this.isLandingBound(peer)
      ? this.landingBindings.get(peer)
      : undefined;
    // An unbound restored window gets its saved copy but no live redirect.
    if (
      !binding &&
      (!row ||
        !this.store?.getWindowSnapshots()[peer]?.landingDrafts.includes(row))
    )
      return undefined;
    const key = siblingKey(peer, draftId);
    const witnessed =
      binding && observed
        ? this.witnesses.get(JSON.stringify([writer, peer, draftId]))
        : undefined;
    const id = siblingId(key, draftId, seed);
    const plan = {
      successorId: row ? availableCopyId(id, row, drafts) : id,
      ...(witnessed === undefined ? {} : { witnessed }),
    };
    if (!binding) return plan;
    this.siblings.set(key, {
      pickKey: row && (row.runSettingsKey ?? row.id),
      windowId: peer,
      plan,
      kept: row !== undefined && keepSibling(row, plan),
      epoch: row?.ownershipEpoch ?? null,
      savedEditId: row?.localContentEditId ?? null,
      savedFingerprint: row
        ? landingSiblingFingerprint(row)
        : removal.fingerprint,
      current: this.landingMoveLifetime(peer, binding.writeAdmissionId),
    });
    return plan;
  }

  private planSiblings(
    writer: string,
    draftId: string,
    source: ConfirmedLandingDraftSource,
  ) {
    // The ledger retains the derived IDs through retries and restart.
    const plans: SiblingCopies["plans"] = {};
    const writerRow = this.storedSnapshot(writer).landingDrafts.find(
      (row) => row.id === draftId,
    );
    if (!writerRow) return undefined;
    const removal = this.beginSiblingRemoval(writer, writerRow, randomUUID());
    if (!removal) return undefined;
    const observed =
      source.submittedFingerprint === undefined ||
      removal.fingerprint === source.submittedFingerprint;
    for (const [peer, snapshot] of this.savedLandingSnapshots()) {
      if (peer === writer) continue;
      const row = snapshot.landingDrafts.find((d) => d.id === draftId);
      if (!row) continue;
      const plan = this.reserveSibling(
        removal,
        peer,
        row,
        observed,
        snapshot.landingDrafts,
      );
      if (plan) plans[siblingKey(peer, draftId)] = plan;
    }
    return {
      plans,
      removal: { writer: siblingKey(writer, draftId), seed: removal.seed },
    };
  }

  private siblingDestination(
    slot: SiblingSlot,
    current: PerWindowLandingDraft | undefined,
  ) {
    const { successorId } = slot.plan;
    const state = this.delivered?.retiredState(successorId);
    if (!state || state === "unknown") return "unknown";
    if (state !== "live" || this.transferredDrafts.has(successorId))
      return "displaced";
    if (!slot.kept) return current ? "displaced" : "current";
    if (
      !current ||
      (slot.savedEditId !== null &&
        current.localContentEditId !== slot.savedEditId) ||
      landingSiblingFingerprint(current) !== slot.savedFingerprint
    )
      return "displaced";
    return "current";
  }

  private siblingRecovery(windowId: string, draftId: string) {
    if (
      !this.isLandingBound(windowId) ||
      this.readAcceptedClear() !== this.landingClearRevision
    )
      return undefined;
    const slot = this.siblings.get(siblingKey(windowId, draftId));
    if (!slot) return null;
    if (!slot.current()) return undefined;
    const rows = this.mountedSnapshot(windowId).landingDrafts;
    const copy = rows.find((row) => row.id === slot.plan.successorId);
    const destination = this.siblingDestination(slot, copy);
    if (destination === "unknown") return undefined;
    return {
      ...(slot.kept &&
      destination === "displaced" &&
      !rows.some((row) => row.id === draftId)
        ? { displaced: true as const }
        : {}),
      successorId: slot.plan.successorId,
      savedEditId: slot.savedEditId,
      savedFingerprint: slot.savedFingerprint,
      kept: slot.kept,
    };
  }

  /** Both notices may still be in transit. Only this window can advance
   * its copy. A lost delta is covered by the next complete projection. */
  private redirectSibling(
    windowId: string,
    edit: Extract<
      NonNullable<PerWindowStatePatch["landingDraftEdits"]>[number],
      { kind: "set" }
    >,
    rows: Map<string, PerWindowLandingDraft>,
    saves: Map<string, SiblingSave>,
    previous: number,
  ): boolean {
    const { draftId, siblingDraft: next, siblingSequence: sequence } = edit;
    const slot = this.siblings.get(siblingKey(windowId, draftId));
    const editId = next?.localContentEditId;
    if (
      !slot ||
      !slot.current() ||
      !next ||
      next.id !== draftId ||
      !editId ||
      sequence === undefined ||
      !Number.isSafeInteger(sequence) ||
      sequence <= 0 ||
      this.readAcceptedClear() !== edit.clearRevision ||
      this.landingClearRevision !== edit.clearRevision ||
      slot.epoch !== edit.ownershipEpoch ||
      (next.ownershipEpoch ?? null) !== slot.epoch ||
      !this.ownsLandingIncarnation(windowId, draftId, slot.epoch)
    )
      return false;
    const fingerprint = landingSiblingFingerprint(next);
    const repeat = sequence === previous;
    if (
      repeat &&
      (!slot.kept ||
        editId !== slot.savedEditId ||
        fingerprint !== slot.savedFingerprint)
    )
      return false;
    if (
      !slot.kept &&
      editId === slot.savedEditId &&
      fingerprint === slot.savedFingerprint
    )
      return false;
    let { successorId } = slot.plan;
    let current = rows.get(successorId);
    const destination = this.siblingDestination(slot, current);
    if (destination === "unknown") return false;
    const diverged = destination === "displaced";
    // A move changes ownership, not the receipt. Recheck the destination's
    // actual row after durability. The source still sees a displaced copy.
    if (repeat && this.transferredDrafts.has(successorId)) {
      saves.set(draftId, { draftId, successorId, editId, sequence });
      return true;
    }
    if (diverged) {
      // Replaying an old save must not recreate a sent, removed or moved draft.
      if (slot.kept && fingerprint === slot.savedFingerprint) return false;
      // Keep the independent edit intact. Save the full late edit now,
      // even if this writer closes before it learns the replacement ID.
      successorId = randomUUID();
      if (
        rows.has(successorId) ||
        this.delivered?.retiredState(successorId) !== "live"
      )
        return false;
      slot.plan = { successorId };
      current = undefined;
    }
    if (!repeat || diverged) {
      rows.set(successorId, {
        ...independentCopy(
          { ...next, settings: current?.settings ?? null },
          successorId,
          editId,
        ),
        ...redirectedSource(current?.keptSource, next),
      });
      slot.savedEditId = editId;
      slot.savedFingerprint = fingerprint;
      if (!slot.kept || diverged) {
        slot.kept = true;
        this.announceSibling(windowId, draftId);
      }
    }
    saves.set(draftId, { draftId, successorId, editId, sequence });
    return true;
  }

  /** Reconcile stored copies and recover any outstanding chat draft receipts. */
  bindDeliveredLandingDrafts(delivered: DeliveredLandingDrafts): void {
    this.delivered = delivered;
    delivered.bindLandingSiblings?.({
      kept: () =>
        new Map(
          [...this.savedLandingSnapshots().values()].flatMap((snapshot) =>
            snapshot.landingDrafts.flatMap((row) =>
              row.keptSource ? [[row.id, row.keptSource] as const] : [],
            ),
          ),
        ),
      plan: (writer, id, source) => this.planSiblings(writer, id, source),
      read: (windowId, id) => this.siblingRecovery(windowId, id),
    });
    delivered.bindLandingRecoveryProof?.((token, waiting) => {
      const written = this.store?.hasDurableLandingRecoveryWrite(token) ?? null;
      if (written !== false || waiting === null) return written;
      const offer = this.store?.hasDurableLandingRecoveryOffer(
        waiting.accountId,
        waiting,
      );
      return offer === true ? "awaiting-renderer" : (offer ?? null);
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
            landingDraftsRestoredIfMissing: true,
          },
          origin: "landing-restore",
        });
      }
    });
    // Windows a file unread at launch brings back are filtered as they come,
    // and their removals count once that file is written.
    this.store?.filterRecoveredWindows((windowId, snapshot) =>
      this.reconcileLandingSnapshot(snapshot, "store", windowId),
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
    const readyBeforeWrite =
      this.store?.landingSweepReady() !== false &&
      source?.retirementReady() !== false;
    const changes: Record<string, PerWindowSnapshot> = {};
    const removals = new Map<string, string[]>();
    const removed = new Set<string>();
    if (draftId !== null && this.accounts === null) removed.add(draftId);
    for (const [windowId, snapshot] of this.savedLandingSnapshots()) {
      const floor = this.snapshots.get(windowId)?.revision ?? 0;
      const current =
        floor > (snapshot.revision ?? 0)
          ? { ...snapshot, revision: floor }
          : snapshot;
      const kept = this.reconcileLandingSnapshot(current, "commit", windowId);
      if (kept === current) continue;
      changes[windowId] = kept;
      this.snapshots.set(windowId, kept);
      const removedHere: string[] = [];
      for (const draft of snapshot.landingDrafts) {
        if (source?.retiredState(draft.id) !== "retired") continue;
        removed.add(draft.id);
        removedHere.push(draft.id);
      }
      removals.set(windowId, removedHere);
    }
    if (readyBeforeWrite)
      this.store?.reconcileLandingCopies((windowId, snapshot) =>
        this.reconcileLandingSnapshot(snapshot, "store", windowId),
      );
    if (readyBeforeWrite)
      for (const windowId of Object.keys(changes)) {
        const mounted = this.store?.getWindowSnapshots()[windowId];
        if (mounted === undefined) continue;
        const floor = this.snapshots.get(windowId)?.revision ?? 0;
        const current =
          floor > (mounted.revision ?? 0)
            ? { ...mounted, revision: floor }
            : mounted;
        changes[windowId] = current;
        this.snapshots.set(windowId, current);
      }
    if (removed.size > 0)
      for (const windowId of this.snapshots.keys()) {
        if (windowId === writerWindowId || !this.isLandingBound(windowId))
          continue;
        const removedHere =
          this.accounts === null
            ? [...removed]
            : [...removed].filter(
                (id) =>
                  removals.get(windowId)?.includes(id) ||
                  this.siblings.get(siblingKey(windowId, id))?.current(),
              );
        if (removedHere.length === 0) continue;
        for (const id of removedHere) this.announceSibling(windowId, id);
        this.events.emit("change", {
          windowId,
          snapshot: {
            ...this.landingProjection(windowId),
            landingDraftsRemoved: removedHere,
          },
          origin: "landing-delivered",
        });
      }
    // Each write holds the whole file: once one that started after these
    // removals is on disk, every earlier removal is too, a failed one
    // included. A failure advances nothing; a later removal covers it. Nor
    // does a write while the file could not be read: the copies in it are
    // unknown until it is.
    if (this.store === null) {
      source?.removalsWritten(revision);
      return;
    }
    if (!this.store.landingSweepReady()) this.store.waitForLandingSweep();
    for (const id of removed) this.finishSiblingRemoval(id);
    const written = this.store.setWindowSnapshots(changes, [], null);
    if (readyBeforeWrite) {
      this.owedDelivery = {
        revision: Math.max(revision, this.owedDelivery?.revision ?? 0),
        changeCount: this.store.changeCount(),
      };
    }
    await written;
  }

  /**
   * Apply main's admission rule to a window row. An unknown row stays in the
   * stored snapshot for recovery and is withheld from every renderer-facing read.
   */
  private reconcileLandingSnapshot(
    snapshot: PerWindowSnapshot,
    purpose: "store" | "serve" | "commit",
    windowId: string | undefined,
  ): PerWindowSnapshot {
    const source = this.delivered;
    if (source === null) return snapshot;
    let { activeLandingDraftId } = snapshot;
    let changed = false;
    const kept = new Map<string, PerWindowLandingDraft>();
    for (const draft of snapshot.landingDrafts) {
      if (
        purpose === "serve" &&
        draft.retainedEdit === true &&
        this.store?.landingRowsJudged() === false
      ) {
        changed = true;
        if (activeLandingDraftId === draft.id) activeLandingDraftId = null;
        continue;
      }
      const state = source.retiredState(draft.id);
      if (state === "live" || (state === "unknown" && purpose !== "serve")) {
        kept.set(draft.id, draft);
        continue;
      }
      if (
        state === "retired" &&
        purpose !== "serve" &&
        windowId !== undefined
      ) {
        // Inspect the row being removed, even if this window first bound or
        // projected while the ledger write was waiting for a retry.
        const key = siblingKey(windowId, draft.id);
        const copies = source.siblingCopiesFor?.(draft.id);
        const removal = copies?.removal;
        const plan =
          copies?.plans[key] ??
          (removal && removal.writer !== key
            ? { successorId: siblingId(key, draft.id, removal.seed) }
            : undefined);
        if (plan) {
          const successorId = availableCopyId(
            plan.successorId,
            draft,
            snapshot.landingDrafts,
          );
          let copy: PerWindowLandingDraft | undefined;
          if (
            keepSibling(draft, plan) &&
            source.retiredState(successorId) === "live"
          ) {
            copy = snapshot.landingDrafts.find((row) => row.id === successorId);
            if (!copy) {
              copy = independentCopy(
                draft,
                successorId,
                draft.localContentEditId ?? randomUUID(),
              );
              kept.set(successorId, copy);
            }
          }
          // Only the mounted window write advances the live receipt. Scans
          // of private or older snapshots must not change the writer's slot.
          const slot =
            purpose === "commit" ? this.siblings.get(key) : undefined;
          if (slot?.current()) {
            slot.plan = { ...plan, successorId };
            slot.kept = copy !== undefined;
            slot.savedEditId = (copy ?? draft).localContentEditId ?? null;
            slot.savedFingerprint = landingSiblingFingerprint(copy ?? draft);
          }
        }
      }
      changed = true;
      if (activeLandingDraftId === draft.id) activeLandingDraftId = null;
    }
    if (!changed) return snapshot;
    return {
      ...snapshot,
      revision:
        purpose !== "serve" ? (snapshot.revision ?? 0) + 1 : snapshot.revision,
      landingDrafts: [...kept.values()],
      activeLandingDraftId,
    };
  }

  /** Read only. The caller reserves retirement before any further publication. */
  canRetireConfirmedLandingDraft(
    windowId: string,
    draftId: string,
    accountId: string,
    source: ConfirmedLandingDraftSource,
  ): boolean {
    const current = this.accounts?.current();
    if (
      current?.accountId !== accountId ||
      this.readAcceptedClear() !== this.landingClearRevision ||
      (current.clearRevision ?? 0) !== this.landingClearRevision
    )
      return false;

    if (source.kind === "after-clear") {
      // Clear ends the original write admission and removes the row. Only
      // the host receipt can remain, never authority over a replacement.
      if (
        this.landingClearRevision <= source.clearRevision ||
        this.transferredDrafts.has(draftId)
      )
        return false;
      for (const snapshot of this.savedLandingSnapshots().values()) {
        if (snapshot.landingDrafts.some((row) => row.id === draftId))
          return false;
      }
      return true;
    }

    const binding = this.landingBindings.get(windowId);
    if (
      source.clearRevision !== this.landingClearRevision ||
      binding?.accountId !== accountId ||
      binding.writeAdmissionId !== source.writeAdmissionId ||
      !this.isLandingBound(windowId) ||
      !this.ownsLandingIncarnation(windowId, draftId, source.ownershipEpoch)
    )
      return false;
    return this.storedSnapshot(windowId).landingDrafts.some(
      (row) =>
        row.id === draftId &&
        (row.ownershipEpoch ?? null) === source.ownershipEpoch,
    );
  }

  landingDraftMoveAdmission(
    sourceWindowId: string,
    draftId: string,
  ): LandingDraftRetiredState {
    if (!this.isLandingBound(sourceWindowId)) return "retired";
    return this.storedSnapshot(sourceWindowId).landingDrafts.some(
      (draft) => draft.id === draftId,
    )
      ? (this.delivered?.retiredState(draftId) ?? "live")
      : "retired";
  }

  landingMoveLifetime(
    windowId: string,
    admissionId: number | undefined,
  ): () => boolean {
    if (this.accounts === null) return () => true;
    const original = this.landingBindings.get(windowId);
    return () => {
      const current = this.landingBindings.get(windowId);
      return (
        original !== undefined &&
        admissionId !== undefined &&
        current?.accountId === original.accountId &&
        current.writeAdmissionId === original.writeAdmissionId &&
        current.windowLifetime === original.windowLifetime &&
        this.isLandingBound(windowId) &&
        this.accounts?.canWrite(windowId, original.accountId, admissionId) ===
          true
      );
    };
  }

  waitForLandingDraftMove(
    sourceWindowId: string,
    destinationWindowId: string,
    request: LandingMoveRequest,
    signal: AbortSignal,
  ): Promise<LandingDraftTransfer | null> {
    const { draftId, current } = request;
    if ([...this.pendingLandingMoves.values()].includes(draftId))
      return Promise.resolve(null);
    this.pendingLandingMoves.set(destinationWindowId, draftId);
    return new Promise((resolve) => {
      const complete = (admitted: boolean): void => {
        this.pendingLandingMoves.delete(destinationWindowId);
        const transfer = admitted
          ? this.moveLandingDraft(sourceWindowId, destinationWindowId, request)
          : null;
        if (transfer === null) {
          this.events.emit("change", {
            windowId: destinationWindowId,
            snapshot: {
              ...this.landingProjection(destinationWindowId),
              landingDraftsRestored: [],
            },
            origin: "landing-restore",
          });
        }
        resolve(transfer);
      };
      const finish = (admitted: boolean): void => {
        stop?.();
        this.off("change", sourceChanged);
        signal.removeEventListener("abort", cancel);
        const pending =
          admitted && request.marked !== undefined
            ? this.pendingLandingWrite()
            : null;
        if (pending === null) complete(admitted);
        else void pending.then(() => complete(!signal.aborted && current()));
      };
      const cancel = (): void => finish(false);
      const check = (): void => {
        if (!current()) {
          finish(false);
          return;
        }
        const verdict = this.landingDraftMoveAdmission(sourceWindowId, draftId);
        if (verdict === "unknown") return;
        finish(verdict === "live");
      };
      const sourceChanged: PerWindowStateListener = ({ windowId }) => {
        if (
          windowId === sourceWindowId &&
          (!current() ||
            this.landingDraftMoveAdmission(sourceWindowId, draftId) ===
              "retired")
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

  async moveLandingDraftWhenReady(
    sourceWindowId: string,
    destinationWindowId: string,
    request: LandingMoveRequest,
  ): Promise<LandingDraftTransfer | null> {
    if (request.marked !== undefined) {
      const pending = this.pendingLandingWrite();
      if (pending !== null) await pending;
    }
    return this.moveLandingDraft(sourceWindowId, destinationWindowId, request);
  }

  moveLandingDraft(
    sourceWindowId: string,
    destinationWindowId: string,
    request: string | LandingMoveRequest,
  ): LandingDraftTransfer | null {
    const draftId = typeof request === "string" ? request : request.draftId;
    if (typeof request !== "string" && request.marked !== undefined)
      this.followClear();
    if (this.landingDraftMoveAdmission(sourceWindowId, draftId) !== "live")
      return null;
    const source = clearClosedLandingSelection(
      this.storedSnapshot(sourceWindowId),
    );
    const binding = this.landingBindings.get(sourceWindowId);
    const original = source.landingDrafts.find((draft) => draft.id === draftId);
    if (original === undefined) return null;
    const { closedOnThisDevice: _closedHere, ...destinationDraft } = original;
    const draft = {
      ...destinationDraft,
      ...(original.closed === true ? { closed: false } : {}),
      ownershipEpoch: randomUUID(),
    };
    const destination = this.storedSnapshot(destinationWindowId);
    const placement = source.landingPlacements?.find(
      (entry) => placementDraftId(entry) === draftId,
    );
    const movedPlacement =
      jsonObject(placement) && jsonObject(placement.placement)
        ? (() => {
            const { split: _split, ...appearance } = placement.placement;
            return { ...placement, index: 0, placement: appearance };
          })()
        : placement;
    const owner = {
      windowId: destinationWindowId,
      epoch: draft.ownershipEpoch,
    };
    let readSourceMove: ReadSourceMove | undefined;
    let readAfterClose: LandingDraftTransfer["readAfterClose"];
    if (typeof request !== "string" && request.marked !== undefined) {
      const {
        attemptId,
        recoveryDraftId,
        ownershipEpoch,
        clearRevision,
        witness,
      } = request.marked;
      const { deviceOnly } = original;
      const clearCurrent = (): boolean =>
        this.landingClearRevision === clearRevision &&
        this.readAcceptedClear() === clearRevision &&
        (this.accounts?.current().clearRevision ?? 0) === clearRevision;
      const stillBound = (): boolean => request.current() && clearCurrent();
      if (
        this.accounts === null ||
        binding === undefined ||
        !stillBound() ||
        (original.ownershipEpoch ?? null) !== ownershipEpoch ||
        !this.ownsLandingIncarnation(sourceWindowId, draftId, ownershipEpoch) ||
        recoveryDraftId === draftId ||
        recoveryDraftId === original.runSettingsKey ||
        original.content !== null ||
        !jsonObject(deviceOnly) ||
        !jsonObject(deviceOnly.intro) ||
        (deviceOnly.intro.accountId !== undefined &&
          deviceOnly.intro.accountId !== null &&
          deviceOnly.intro.accountId !== binding.accountId) ||
        !("content" in deviceOnly)
      )
        return null;
      // The preallocated ID must still be free at this transfer. A later
      // completion can attest only this ID in the original source window.
      if (
        this.lookupPendingLandingReturn(
          sourceWindowId,
          binding.accountId,
          clearRevision,
          recoveryDraftId,
          null,
          null,
        ).kind !== "absent" ||
        !stillBound()
      )
        return null;
      const receipt = (
        source: MarkedMoveWitnessSource,
      ): MarkedDraftMove | undefined => {
        const witnessId = witness(source);
        if (witnessId === null) return undefined;
        return {
          attemptId,
          witnessId,
          deviceOnly,
          selection: original.selection,
          runSettingsKey: original.runSettingsKey ?? draftId,
        };
      };
      readSourceMove = (windowId, source) =>
        windowId === sourceWindowId &&
        this.ownsLandingIncarnation(
          destinationWindowId,
          draftId,
          owner.epoch,
        ) &&
        stillBound()
          ? receipt(source)
          : undefined;
      // A close ends the destination lifetime. The source document can still
      // prove the move if a survivor holds that exact epoch on the same account.
      readAfterClose = () => {
        const live = this.transferredDrafts.get(draftId);
        if (
          live?.epoch !== owner.epoch ||
          live.windowId === destinationWindowId ||
          this.landingBindings.get(live.windowId)?.accountId !==
            binding.accountId ||
          !clearCurrent() ||
          !this.handsOff(live.windowId, draftId) ||
          !this.storedSnapshot(live.windowId).landingDrafts.some(
            (row) => row.id === draftId && row.ownershipEpoch === live.epoch,
          )
        )
          return null;
        const landingDraftMove = receipt("return");
        return landingDraftMove === undefined
          ? null
          : {
              windowId: live.windowId,
              ownershipEpoch: live.epoch,
              landingDraftMove,
            };
      };
    }
    this.transferredDrafts.set(draftId, owner);
    const accepted = this.commitSnapshots(
      {
        [sourceWindowId]: withoutDraft(source, draftId),
        [destinationWindowId]: {
          ...destination,
          revision: (destination.revision ?? 0) + 1,
          landingDrafts: [...destination.landingDrafts, draft],
          activeLandingDraftId: draft.id,
          neutralActiveRoute:
            destination.neutralActiveRoute ??
            (destination.activeRoute?.startsWith("/draft/") === true
              ? null
              : (destination.activeRoute ?? null)),
          activeRoute: buildDraftInitialRoute(draft.id),
          tabStripLayout:
            this.accounts === null ? null : destination.tabStripLayout,
          ...(this.accounts === null
            ? {}
            : {
                landingPlacements:
                  movedPlacement === undefined ? [] : [movedPlacement],
              }),
        },
      },
      { draftId, owner, readSourceMove },
    );
    return {
      ...(readSourceMove === undefined ? {} : { readSourceMove }),
      ...(readAfterClose === undefined ? {} : { readAfterClose }),
      sourceWindowId,
      destinationWindowId,
      draft,
      sourceDraft: original,
      wasActive: source.activeLandingDraftId === draft.id,
      accepted,
      ...(binding === undefined ? {} : { binding }),
      ...(placement === undefined ? {} : { placement }),
    };
  }

  /** Null means the move can no longer be rolled back. */
  rollbackLandingDraftMove(
    transfer: LandingDraftTransfer,
  ): Promise<void> | null {
    return this.beginLandingDraftRollback(transfer)?.accepted ?? null;
  }

  /** Keep the restored incarnation local to the call, across destination close. */
  beginLandingDraftRollback(transfer: LandingDraftTransfer): {
    readonly accepted: Promise<void>;
    readonly currentEpoch: (clearRevision: number) => string | null;
  } | null {
    const { sourceWindowId, destinationWindowId, draft } = transfer;
    if (this.accounts !== null) {
      const current = this.accounts.current();
      const source = this.landingBindings.get(sourceWindowId);
      if (
        transfer.binding === undefined ||
        current.accountId !== transfer.binding.accountId ||
        (current.writeAdmissionId ?? current.admissionId) !==
          transfer.binding.writeAdmissionId ||
        (source !== undefined &&
          source.windowLifetime !== transfer.binding.windowLifetime)
      )
        return null;
    }
    const owner = this.transferredDrafts.get(draft.id);
    const destination = this.storedSnapshot(destinationWindowId);
    if (
      this.delivered?.retiredState(draft.id) === "retired" ||
      this.delivered?.hasPendingRetirement?.(draft.id) === true ||
      owner?.windowId !== destinationWindowId ||
      owner.epoch !== draft.ownershipEpoch ||
      destination.landingDrafts.find((row) => row.id === draft.id) !== draft
    )
      return null;

    const source = this.storedSnapshot(sourceWindowId);
    const restored = { ...transfer.sourceDraft, ownershipEpoch: randomUUID() };
    const restoredOwner = {
      windowId: sourceWindowId,
      epoch: restored.ownershipEpoch,
    };
    this.transferredDrafts.set(draft.id, restoredOwner);
    const accepted = this.commitSnapshots(
      {
        [destinationWindowId]: withoutDraft(destination, draft.id),
        [sourceWindowId]: {
          ...source,
          revision: (source.revision ?? 0) + 1,
          landingDrafts: [...source.landingDrafts, restored],
          ...(transfer.placement === undefined
            ? {}
            : {
                landingPlacements: [
                  ...(source.landingPlacements ?? []),
                  transfer.placement,
                ],
              }),
          ...(transfer.wasActive && source.activeLandingDraftId === null
            ? {
                neutralActiveRoute:
                  source.neutralActiveRoute ??
                  (source.activeRoute?.startsWith("/draft/") === true
                    ? null
                    : (source.activeRoute ?? null)),
                activeRoute: buildDraftInitialRoute(draft.id),
              }
            : {}),
          activeLandingDraftId:
            source.activeLandingDraftId ??
            (transfer.wasActive ? draft.id : null),
        },
      },
      { draftId: draft.id, owner: restoredOwner },
    );
    return {
      accepted,
      // A later edit replaces the row object, and a taken snapshot the owner
      // record: the restored incarnation is its owning window and epoch.
      currentEpoch: (clearRevision) => {
        const owner = this.transferredDrafts.get(draft.id);
        const row = this.storedSnapshot(sourceWindowId).landingDrafts.find(
          (candidate) => candidate.id === draft.id,
        );
        if (
          this.landingClearRevision !== clearRevision ||
          this.readAcceptedClear() !== clearRevision ||
          (this.accounts?.current().clearRevision ?? 0) !== clearRevision ||
          this.landingDraftMoveAdmission(sourceWindowId, draft.id) !== "live" ||
          owner?.windowId !== sourceWindowId ||
          owner.epoch !== restored.ownershipEpoch ||
          row?.ownershipEpoch !== restored.ownershipEpoch
        )
          return null;
        return restored.ownershipEpoch;
      },
    };
  }

  private async commitSnapshots(
    proposed: Readonly<Record<string, PerWindowSnapshot>>,
    transfer:
      | {
          readonly draftId: string;
          readonly owner: TransferredDraftOwner;
          readonly readSourceMove?: ReadSourceMove | undefined;
        }
      | {
          readonly restored: ReadonlyMap<string, string | null>;
          readonly bound: () => boolean;
        }
      | null,
  ): Promise<void> {
    const entries = Object.fromEntries(
      Object.entries(proposed).map(
        ([windowId, { landingDraftMove: _move, ...snapshot }]) => [
          windowId,
          this.reconcileLandingSnapshot(snapshot, "commit", windowId),
        ],
      ),
    );
    for (const [windowId, snapshot] of Object.entries(entries))
      this.snapshots.set(windowId, snapshot);
    const windowIds = Object.keys(entries);
    const publication =
      transfer === null || "restored" in transfer
        ? null
        : {
            draftId: transfer.draftId,
            publish: () =>
              this.publishLandingTransfer(
                windowIds,
                transfer.draftId,
                transfer.owner,
                transfer.readSourceMove,
              ),
          };
    // The store publishes on acceptance under the startup hold. Otherwise
    // the first write attempt answers IPC and a successful write publishes.
    if (transfer && "restored" in transfer)
      this.afterWindowSave(() => {
        if (transfer.bound())
          for (const id of windowIds)
            this.publishHandedDrafts(id, transfer.restored, undefined);
      });
    if (this.store === null) publication?.publish();
    else await this.store.setWindowSnapshots(entries, [], publication);
    if (transfer !== null) return;
    for (const [windowId, snapshot] of Object.entries(entries)) {
      if (this.snapshots.get(windowId) === snapshot)
        this.publishWindowUpdate(windowId, []);
    }
  }

  private announceSibling(windowId: string, draftId: string): void {
    const slot = this.siblings.get(siblingKey(windowId, draftId));
    if (!slot?.kept) return;
    this.afterWindowSave(() => {
      if (
        slot.current() &&
        this.siblings.get(siblingKey(windowId, draftId)) === slot
      )
        this.publishHandedDrafts(
          windowId,
          new Map([[slot.plan.successorId, null]]),
          draftId,
        );
    });
  }

  // A failed first attempt rejects its caller, but the store keeps retrying.
  // Only a saved batch covering this change can publish the handoff.
  private afterWindowSave(publish: () => void): void {
    if (!this.store) return publish();
    const before = this.store.changeCount();
    const stop = this.store.onWindowFileSaved((count) => {
      if (count <= before) return;
      stop();
      publish();
    });
  }

  // A late edit can replace the snapshot while the close write is pending.
  // Its echo is suppressed, so report the handed rows the survivor still owns.
  private publishHandedDrafts(
    windowId: string,
    epochs: ReadonlyMap<string, string | null>,
    landingSiblingSourceId: string | undefined,
  ): void {
    if (!this.snapshots.has(windowId)) return;
    const projection = this.landingProjection(windowId);
    const restored = projection.landingDrafts.flatMap(
      ({ id, ownershipEpoch }) => {
        const epoch = ownershipEpoch ?? null;
        return epochs.get(id) === epoch &&
          this.ownsLandingIncarnation(windowId, id, epoch) &&
          this.delivered?.hasPendingRetirement?.(id) !== true
          ? [id]
          : [];
      },
    );
    if (restored.length === 0) return;
    this.events.emit("change", {
      windowId,
      snapshot: {
        ...projection,
        landingDraftsRestored: restored,
        ...(landingSiblingSourceId === undefined
          ? {}
          : { landingSiblingSourceId }),
      },
      origin: "landing-restore",
    });
  }

  private publishLandingTransfer(
    windows: readonly string[],
    draftId: string,
    owner: TransferredDraftOwner,
    readSourceMove: ReadSourceMove | undefined,
  ): void {
    if (
      this.transferredDrafts.get(draftId) !== owner ||
      !this.reconcileLandingSnapshot(
        this.storedSnapshot(owner.windowId),
        "serve",
        owner.windowId,
      ).landingDrafts.some(
        (draft) => draft.id === draftId && draft.ownershipEpoch === owner.epoch,
      )
    )
      return;
    for (const windowId of windows) {
      if (!this.snapshots.has(windowId) || !this.isLandingBound(windowId))
        continue;
      // Attach only to the live source event, after computing its projection.
      // The saved entries, destination and rollback carry no move evidence.
      const snapshot = this.landingProjection(windowId);
      const landingDraftMove = readSourceMove?.(windowId, "notice");
      this.events.emit("change", {
        windowId,
        snapshot: {
          ...snapshot,
          landingDraftOwnershipChange: draftId,
          ...(landingDraftMove === undefined ? {} : { landingDraftMove }),
        },
        origin: "landing-transfer",
      });
    }
  }

  /**
   * A window closed while others stay open. Its drafts are often the only
   * copy (a moved or device-only draft has no other), so they go, closed, to
   * the first surviving window of the same account, where Drafts lists them.
   * The account keeps them under this window if there is no such survivor
   * or a move is still waiting for admission. Send handles its own retirements.
   */
  closeWindow(windowId: string, survivors: readonly string[]): void {
    const remaining = survivors.filter(
      (id) => id !== windowId && this.isLandingBound(id),
    );
    const [heir] = remaining;
    if (heir !== undefined) this.store?.handOverHeldDrafts(windowId, heir);
    if (this.handOffClosingDrafts(windowId, remaining)) this.clear(windowId);
    else this.clearWindow(windowId, true);
  }

  /** Answers whether the closing window's drafts are all accounted for. */
  private handOffClosingDrafts(
    windowId: string,
    survivors: readonly string[],
  ): boolean {
    const [target] = survivors;
    if (!this.isLandingBound(windowId)) return false;
    const waiting = new Set(this.pendingLandingMoves.values());
    const owned = this.reconcileLandingSnapshot(
      this.storedSnapshot(windowId),
      "store",
      windowId,
    ).landingDrafts.filter(({ id }) => {
      const owner = this.transferredDrafts.get(id);
      return owner === undefined || owner.windowId === windowId;
    });
    // A waiting destination has only the ID. Closing the source cancels the
    // move, so keep its row here as we do for an unreadable delivery ledger.
    if (
      owned.some(
        ({ id }) =>
          (waiting.has(id) ||
            this.landingDraftMoveAdmission(windowId, id) === "unknown") &&
          this.delivered?.hasPendingRetirement?.(id) !== true,
      )
    )
      return false;
    const drafts = owned.filter(({ id }) => this.handsOff(windowId, id));
    if (drafts.length === 0) return true;
    if (target === undefined) return false;
    const destination = this.storedSnapshot(target);
    const present = new Set(destination.landingDrafts.map(({ id }) => id));
    // Any survivor can send the original ID, even if the heir has no copy.
    const snapshots = survivors.map((id) => this.storedSnapshot(id));
    const handed: PerWindowLandingDraft[] = [];
    let recovered = false;
    for (const draft of drafts) {
      const copy = closingDraftCopy(windowId, draft, snapshots);
      if (copy !== null) {
        if (
          !snapshots.some((snapshot) =>
            snapshot.landingDrafts.some((row) => row.id === copy.id),
          )
        ) {
          handed.push(copy);
          recovered = true;
        }
      } else if (!present.has(draft.id))
        handed.push({ ...draft, closedOnThisDevice: true });
    }
    // A row keeps its incarnation; only its holder changes.
    for (const { id, ownershipEpoch } of handed)
      if (ownershipEpoch !== undefined)
        this.transferredDrafts.set(id, {
          windowId: target,
          epoch: ownershipEpoch,
        });
    // A marked source can still be settling its last edits. Send the rows
    // that returned without hydrating over that writer or its recovery copy.
    const returnsMarkedDraft = handed.some(
      (row) => row.ownershipEpoch !== undefined && row.deviceOnly !== undefined,
    );
    void this.commitSnapshots(
      {
        [target]: {
          ...destination,
          revision: (destination.revision ?? 0) + 1,
          landingDrafts: [...destination.landingDrafts, ...handed],
        },
      },
      recovered || returnsMarkedDraft
        ? {
            restored: new Map(
              handed.map(({ id, ownershipEpoch }) => [
                id,
                ownershipEpoch ?? null,
              ]),
            ),
            bound: this.landingMoveLifetime(
              target,
              this.landingBindings.get(target)?.writeAdmissionId,
            ),
          }
        : null,
    ).catch(() => undefined);
    return true;
  }

  /** A draft no Send or retirement holds; its own path decides the rest. */
  private handsOff(windowId: string, draftId: string): boolean {
    return (
      this.landingDraftMoveAdmission(windowId, draftId) === "live" &&
      this.delivered?.hasPendingRetirement?.(draftId) !== true
    );
  }

  clear(windowId: string): void {
    this.clearWindow(windowId, false);
  }

  private clearWindow(windowId: string, keepLanding: boolean): void {
    this.snapshots.delete(windowId);
    this.forgetSiblings(windowId);
    this.landingBindings.delete(windowId);
    this.store?.deleteWindowSnapshot(windowId, keepLanding);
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

function acceptTaskTabs(
  current: PerWindowSnapshot["epicTabs"],
  patch: PerWindowStatePatch,
): {
  readonly epicTabs: PerWindowSnapshot["epicTabs"];
  readonly openTabIds: ReadonlySet<string> | null;
} {
  const tabs = "epicTabs" in patch ? (patch.epicTabs ?? []) : current;
  // Canvas changes also project the full tab list. Matching the already
  // unique ids proves uniqueness without rebuilding the set or the strip.
  if (
    !("tabStripLayout" in patch) &&
    (tabs === current ||
      (tabs.length === current.length &&
        tabs.every((tab, i) => tab.id === current[i].id)))
  )
    return { epicTabs: tabs, openTabIds: null };

  const openTabIds = new Set<string>();
  const epicTabs = tabs.filter(({ id }) => {
    if (openTabIds.has(id)) return false;
    openTabIds.add(id);
    return true;
  });
  const changed =
    epicTabs.length !== current.length ||
    current.some(({ id }) => !openTabIds.has(id));
  return {
    epicTabs,
    openTabIds: "tabStripLayout" in patch || changed ? openTabIds : null,
  };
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
