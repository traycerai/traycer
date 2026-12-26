import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { closeNewConversationSandboxStage } from "@/lib/sandboxes/staged-sandbox-close";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { tabSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { recoverPendingSandboxSendsAfterTaskLoss } from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  captureHeaderLocation,
  restoreHeaderLayout,
} from "@/lib/tab-recovery/header-layout";
import { EMPTY_CANVAS } from "@/stores/epics/canvas/canvas-state";
import {
  closedHeaderRef,
  recordClosedHeaderTab,
  pruneRecoveryEpics,
  withoutTabRecovery,
  type ClosedHeaderTab,
} from "@/lib/tab-recovery/history";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { v4 as uuidv4 } from "uuid";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { releaseOpenEpicSessionIfUnused } from "@/lib/registries/epic-session-registry";
import { evictChatTabPersistenceForEpics } from "@/stores/chats/chat-tab-persistence-eviction";
import {
  resolveTabEpicIdentity,
  resolveTabIdForEpic,
  resolveTabIdForPhaseMigration,
  useEpicCanvasStore,
  prepareGuardedEpicTab,
  type GuardedEpicTabClaim,
} from "@/stores/epics/canvas/store";
import type { EpicCanvasState, EpicViewTab } from "@/stores/epics/canvas/types";
import {
  isOpenLandingDraft,
  landingDraftLeftToMirror,
  resumableLandingDraftId,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { isMobileApp } from "@/lib/mobile-app";
import { landingDraftMayRestore } from "@/lib/drafts/landing-draft-retirement";
import { tabSurfaceDescriptor } from "@/stores/tabs/registry";
import { isRegisteredTabKind } from "@/stores/tabs/tab-kind-policy";
import {
  consumeLegacyTabsSourceActiveSelection,
  layoutHomeIsActive,
  useTabsStore,
} from "@/stores/tabs/store";
import { isHomeTabEnabled } from "@/stores/layout/layout-store";
import { HOME_TAB_REF } from "@/stores/tabs/kinds/home";
import {
  createEmptySplit,
  createLayoutItem,
  findStripItemForRef,
  flattenLayoutRefs,
  flattenStripItemRefs,
  focusLayoutRef,
  focusSplitSide,
  pairLayoutRefs,
  reorderStripItem,
  removeLayoutRef,
  repairLayout,
  replaceFillableSide,
  replaceLayoutRef,
  resizeSplit,
  separateSplit,
  swapSplitSides,
  tabRefKey,
  type PersistedTabStripLayout,
  type CreateEmptySplitArgs,
  type PairLayoutArgs,
  type ReorderItemArgs,
  type ResizeSplitArgs,
  type SplitSide,
  type SplitSideName,
  type StripItem,
} from "@/stores/tabs/layout";
import {
  isSourceBackedTabKind,
  tabSourceRefs,
} from "@/stores/tabs/source-refs";
import {
  markClosingTabs,
  markOpenedTabs,
  markReopenedTabs,
} from "@/stores/tabs/strip-motion";
import type { TabRef } from "@/stores/tabs/types";
import { canMutateTabSplits } from "@/stores/tabs/tab-split-compatibility";
import {
  isTabCloseLocked,
  isTabStructurallyLocked,
} from "@/stores/tabs/tab-structural-lock";

interface GuardedNormalization {
  readonly owns: (layout: PersistedTabStripLayout) => boolean;
  readonly captured: (layout: PersistedTabStripLayout | null) => void;
}

/**
 * The observable transaction ledger. A source-owned ref may be absent from
 * the layout only while it is recorded in one of these key-addressed maps.
 */
export interface TabCommandLedger {
  readonly reservedAdditions: ReadonlyMap<string, TabRef>;
  readonly pendingRemovals: ReadonlyMap<string, TabRef>;
  readonly suppressionDepth: number;
  readonly reconciliationDirty: boolean;
}

export interface TabCommandCoordinatorDiagnostics {
  readonly normalizationCount: number;
  readonly compatibilityProjectionCount: number;
  readonly deferredReconciliationCount: number;
}

export interface FillSplitSideCommand {
  readonly splitId: string;
  readonly side: SplitSideName;
  readonly ref: TabRef;
}

export interface PlaceSourceRefAtStripIndexCommand {
  readonly ref: TabRef;
  readonly targetIndex: number;
}

export interface CreateDraftForSplitCommand {
  readonly splitId: string;
  readonly side: SplitSideName;
}

export interface CreateEpicForSplitCommand extends CreateDraftForSplitCommand {
  readonly epicId: string;
  readonly name: string | undefined;
}

export interface CreatePhaseMigrationForSplitCommand extends CreateDraftForSplitCommand {
  readonly phaseId: string;
  readonly name: string | undefined;
}

/**
 * Pairing keeps its requested visual order while the caller explicitly names
 * the member that should own focus after the one layout transaction commits.
 */
export interface PairTabsCommand extends PairLayoutArgs {
  readonly focusedRef: TabRef;
}

export interface ReplaceDraftWithEpicCommand {
  readonly draftId: string;
  readonly pendingLaunch?: true;
  readonly epicId: string;
  readonly epicTabId: string;
  readonly epicName: string | undefined;
}

export type GuardedDraftEpicResult =
  | { readonly kind: "missing" }
  | { readonly kind: "veto" }
  | { readonly kind: "uncertain" }
  | {
      readonly kind: "replaced";
      readonly ref: TabRef;
      readonly activate: boolean;
      readonly discardUnissued: (current: () => boolean) => boolean;
    };

export interface ReplaceDraftWithDraftCommand {
  readonly previousDraftId: string;
  readonly nextDraftId: string;
}

export interface ReplaceDraftWithDocumentCommand {
  readonly previousDraftId: string;
  readonly nextDraftId: string;
  /**
   * Puts the successor row in the landing store. Returns whether it did: a
   * `false` aborts the transaction before the layout moves, so the strip
   * item is never re-keyed onto a row that does not exist.
   */
  readonly installNext: () => boolean;
}

export interface CompletePhaseMigrationCommand {
  readonly tabId: string;
  readonly phaseId: string;
  readonly epicId: string;
}

export type CoordinatedTabActivationTarget =
  | { readonly kind: "ref"; readonly ref: TabRef }
  | {
      readonly kind: "draft";
      readonly draftId: string | null;
      readonly settings: ChatRunSettings | null;
      readonly create: boolean;
      /**
       * The draft this opens is about to be marked a New task or New factory
       * (`intro`), which keeps it on this device: an id-less create never
       * lands it on a draft the mirror holds (`landingDraftMayTakeMarker`).
       */
      readonly forMarker?: true;
    }
  | {
      readonly kind: "epic";
      readonly epicId: string;
      readonly tabId: string | null;
      readonly name: string | undefined;
    }
  | {
      readonly kind: "phase-migration";
      readonly phaseId: string;
      readonly name: string | undefined;
    }
  | {
      readonly kind: "migrated-epic";
      readonly sourceEpicId: string;
      readonly epicId: string;
      readonly tabId: string;
    }
  | {
      readonly kind: "system";
      readonly systemKind: "history" | "settings";
      readonly name: string;
      readonly lastPath: string;
      /** The person moved the modal into this tab ("Open as a tab"). */
      readonly openedAsTab?: true;
    }
  /**
   * The fixed Home tab. It owns no strip item, so activating it is purely a
   * selection move: `activeItemId` goes to null and every source-backed active
   * id is cleared by the transaction's own compatibility projection.
   */
  | { readonly kind: "home" };

export interface CoordinatedTabSelection {
  readonly items: ReadonlyArray<StripItem>;
  readonly activeItemId: string | null;
  readonly focusedSide: SplitSideName | null;
  readonly focusedRef: TabRef | null;
}

export interface CoordinatedTabActivation {
  readonly ref: TabRef;
  readonly priorSelection: CoordinatedTabSelection;
  readonly ownedSelection: CoordinatedTabSelection;
}

export interface SeparateBeforeMoveResult {
  readonly separated: boolean;
  readonly splitId: string | null;
}

type CoordinatorListener = () => void;

const EMPTY_LEDGER: TabCommandLedger = {
  reservedAdditions: new Map(),
  pendingRemovals: new Map(),
  suppressionDepth: 0,
  reconciliationDirty: false,
};

const EMPTY_DIAGNOSTICS: TabCommandCoordinatorDiagnostics = {
  normalizationCount: 0,
  compatibilityProjectionCount: 0,
  deferredReconciliationCount: 0,
};

const MAX_FINALIZATION_ITERATIONS = 8;

let transactionDepth = 0;

function authoritativeLayout(): PersistedTabStripLayout {
  const state = useTabsStore.getState();
  return {
    version: 2,
    items: state.items,
    activeItemId: state.activeItemId,
    systemTabs: state.systemTabs,
    activationHistory: state.activationHistory,
  };
}

function currentLayout(): PersistedTabStripLayout {
  const state = useTabsStore.getState();
  const layout = authoritativeLayout();
  const projected = flattenLayoutRefs(layout);
  const matchesProjection =
    projected.length === state.stripOrder.length &&
    projected.every(
      (ref, index) => tabRefKey(ref) === tabRefKey(state.stripOrder[index]),
    );
  if (transactionDepth > 0 || matchesProjection) return layout;
  // Existing tests and unconverted flat callers can still seed `stripOrder`
  // directly. Outside a coordinator transaction, treat that as the
  // compatibility write it is and rebuild the authoritative flat layout.
  return state.stripOrder.reduce(createLayoutItem, {
    version: 2,
    items: [],
    activeItemId: null,
    systemTabs: state.systemTabs,
    activationHistory: [],
  });
}

function currentLayoutForFillableSplit(command: {
  readonly splitId: string;
  readonly side: SplitSideName;
}): PersistedTabStripLayout {
  const layout = authoritativeLayout();
  const split = layout.items.find(
    (item): item is Extract<StripItem, { readonly kind: "split" }> =>
      item.kind === "split" && item.id === command.splitId,
  );
  if (split !== undefined && split[command.side].kind !== "tab") return layout;
  return currentLayout();
}

function refsToLedger(
  refs: ReadonlyArray<TabRef>,
): ReadonlyMap<string, TabRef> {
  return new Map(refs.map((ref) => [tabRefKey(ref), ref]));
}

function appendLedgerRefs(
  ledger: ReadonlyMap<string, TabRef>,
  refs: ReadonlyArray<TabRef>,
): ReadonlyMap<string, TabRef> {
  if (refs.every((ref) => ledger.has(tabRefKey(ref)))) return ledger;
  const next = new Map(ledger);
  refs.forEach((ref) => next.set(tabRefKey(ref), ref));
  return next;
}

function transactionError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error("Tab command transaction failed", { cause: error });
}

function recordFailure(failures: Error[], failure: Error | null): void {
  if (failure !== null) failures.push(failure);
}

/** Run one cleanup step, recording what it throws instead of stopping. */
function recordAttempt(failures: Error[], operation: () => void): void {
  try {
    operation();
  } catch (error) {
    recordFailure(failures, transactionError(error));
  }
}

function attachSecondaryFailure(
  primary: Error,
  secondary: Error | null,
): Error {
  if (secondary === null) return primary;
  const existingCause = primary.cause;
  const causes =
    existingCause === undefined ? [secondary] : [existingCause, secondary];
  Object.defineProperty(primary, "cause", {
    configurable: true,
    value:
      causes.length === 1
        ? causes[0]
        : new AggregateError(causes, "Tab command recovery failures"),
  });
  return primary;
}

function primaryFailure(failures: ReadonlyArray<Error>): Error | null {
  const primary = failures.at(0);
  if (primary === undefined) return null;
  const secondary = failures.slice(1);
  if (secondary.length === 0) return primary;
  const existingCause = primary.cause;
  const causes =
    existingCause === undefined ? secondary : [existingCause, ...secondary];
  Object.defineProperty(primary, "cause", {
    configurable: true,
    value:
      causes.length === 1
        ? causes[0]
        : new AggregateError(causes, "Tab command cleanup failures"),
  });
  return primary;
}

/**
 * The record a guarded replacement opens: the draft's reservation as it is,
 * or a fresh tab and canvas prepared for this call (`prepared`).
 */
function guardedEpicSource(
  command: ReplaceDraftWithEpicCommand,
  reservedTab: EpicViewTab | null,
): {
  readonly tab: EpicViewTab;
  readonly prepared: GuardedEpicTabClaim | null;
} {
  if (reservedTab !== null) return { tab: reservedTab, prepared: null };
  const prepared = prepareGuardedEpicTab(
    command.epicTabId,
    command.epicId,
    command.epicName,
  );
  return { tab: prepared.tab, prepared };
}

function sourceHasRef(ref: TabRef): boolean {
  if (ref.kind === "epic") {
    const canvas = useEpicCanvasStore.getState();
    return (
      canvas.tabsById[ref.id] !== undefined &&
      canvas.openTabOrder.includes(ref.id)
    );
  }
  if (ref.kind === "draft") {
    return useLandingDraftStore
      .getState()
      .drafts.some((draft) => draft.id === ref.id && isOpenLandingDraft(draft));
  }
  // Home owns no source record and no strip item, so it is never a placement
  // this reconciles - `resolveHomeActivation` is its only entry point.
  if (ref.kind === "home") return false;
  if (ref.kind === "sample-workspace")
    return findStripItemForRef(currentLayout(), ref) !== null;
  return currentLayout().systemTabs[ref.kind] !== null;
}

function canSplitRef(ref: TabRef): boolean {
  return (
    canMutateTabSplits() &&
    !isTabStructurallyLocked(ref) &&
    tabSurfaceDescriptor(ref.kind).splitEligibility === "eligible"
  );
}

function canFillSplitRef(ref: TabRef): boolean {
  return (
    !isTabStructurallyLocked(ref) &&
    tabSurfaceDescriptor(ref.kind).splitEligibility === "eligible"
  );
}

/**
 * `repairLayout`, with a deliberate Home selection carried through it.
 *
 * The reducer is pure and reads a null active id as "unset", falling back to
 * the first item; only the layout being repaired can say whether that null was
 * an absent selection or Home holding one. Same distinction `committedLayout`
 * draws at the store's commit boundary, applied to the two places this module
 * repairs a layout without going through it.
 */
function repairedLayoutPreservingHome(
  layout: PersistedTabStripLayout,
): PersistedTabStripLayout {
  const repaired = repairLayout(layout, isRegisteredTabKind);
  return layoutHomeIsActive(layout)
    ? { ...repaired, activeItemId: null }
    : repaired;
}

/**
 * Marks what a reopen should animate, decided from the layout the restore
 * produced rather than from its entries: only a strip item none of whose tabs
 * were already in the strip opens a slot. A tab that rejoined a split in place
 * of its open partner, or came back standalone because the split could not be
 * rebuilt, follows the layout it actually got.
 */
function markRestoredStripItems(input: {
  readonly previous: PersistedTabStripLayout;
  readonly restored: PersistedTabStripLayout;
  readonly refs: ReadonlyArray<TabRef>;
  readonly glowRef: TabRef | null;
}): void {
  const { previous, restored } = input;
  const refKeys = new Set(input.refs.map(tabRefKey));
  markReopenedTabs({
    refs: restored.items.flatMap((item) => {
      const itemRefs = flattenStripItemRefs(item);
      const reopened = itemRefs.find((ref) => refKeys.has(tabRefKey(ref)));
      const fresh = itemRefs.every(
        (ref) => findStripItemForRef(previous, ref) === null,
      );
      return reopened !== undefined && fresh ? [reopened] : [];
    }),
    glowRef: input.glowRef,
  });
}

function focusedRef(layout: PersistedTabStripLayout): TabRef | null {
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  if (active === undefined) return null;
  if (active.kind === "tab") return active.ref;
  const side = active.focusedSide === "left" ? active.left : active.right;
  return side.kind === "tab" ? side.ref : null;
}

/**
 * Whether `ref` is one tab of its own, in no split, and each item that was in
 * the strip when it was put at `index` is still on the same side of it. Every
 * transaction makes the strip's items anew, so none is known by its object.
 */
function tabLeftInPlace(
  ref: TabRef,
  placedAmong: ReadonlyArray<StripItem>,
  index: number,
): boolean {
  const { items } = currentLayout();
  const own = items.filter((item) =>
    flattenStripItemRefs(item).some(
      (held) => tabRefKey(held) === tabRefKey(ref),
    ),
  );
  if (own.length !== 1 || own[0].kind !== "tab") return false;
  const at = items.indexOf(own[0]);
  return placedAmong.every(({ id }, before) => {
    const now = items.findIndex((item) => item.id === id);
    return before === index || now === -1 || now < at === before < index;
  });
}

function coordinatedSelection(
  layout: PersistedTabStripLayout,
): CoordinatedTabSelection {
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  return {
    items: layout.items,
    activeItemId: layout.activeItemId,
    focusedSide: active?.kind === "split" ? active.focusedSide : null,
    focusedRef: focusedRef(layout),
  };
}

function selectionsEqual(
  left: CoordinatedTabSelection,
  right: CoordinatedTabSelection,
): boolean {
  const refsMatch =
    left.focusedRef === null
      ? right.focusedRef === null
      : right.focusedRef !== null &&
        tabRefKey(left.focusedRef) === tabRefKey(right.focusedRef);
  return (
    left.items === right.items &&
    left.activeItemId === right.activeItemId &&
    left.focusedSide === right.focusedSide &&
    refsMatch
  );
}

function restoreCoordinatedSelection(
  layout: PersistedTabStripLayout,
  selection: CoordinatedTabSelection,
): PersistedTabStripLayout | null {
  // A rejected navigation that STARTED on Home has to land back on Home. Its
  // prior selection names no item, so the item lookup below can never recover
  // it; the selection itself is the whole state to restore.
  if (selection.activeItemId === null) {
    return isHomeTabEnabled() ? { ...layout, activeItemId: null } : null;
  }
  const priorItem = layout.items.find(
    (item) => item.id === selection.activeItemId,
  );
  if (priorItem === undefined) return null;
  if (selection.focusedSide !== null) {
    if (priorItem.kind !== "split") return null;
    return focusSplitSide(layout, {
      splitId: priorItem.id,
      side: selection.focusedSide,
    });
  }
  if (selection.focusedRef === null) return null;
  return focusLayoutRef(layout, selection.focusedRef);
}

interface ResolvedCoordinatedActivation {
  readonly ref: TabRef;
  readonly layout: PersistedTabStripLayout;
  readonly reservedAdditions: ReadonlyArray<TabRef>;
  readonly applySources: () => void;
}

function layoutWithRemovedRef(
  layout: PersistedTabStripLayout,
  ref: TabRef,
): PersistedTabStripLayout {
  const next = removeLayoutRef(layout, ref, isHomeTabEnabled());
  if (ref.kind !== "history" && ref.kind !== "settings") return next;
  return {
    ...next,
    systemTabs: { ...next.systemTabs, [ref.kind]: null },
  };
}

function unavailableSide(ref: TabRef, label: string): SplitSide {
  return { kind: "unavailable", previousRef: ref, label };
}

function replaceLostSide(
  side: SplitSide,
  refs: ReadonlyMap<string, TabRef>,
  labelForRef: (ref: TabRef) => string,
): SplitSide {
  if (side.kind !== "tab" || !refs.has(tabRefKey(side.ref))) return side;
  return unavailableSide(side.ref, labelForRef(side.ref));
}

function routeBackingAfterLoss(
  routeBackingSide: SplitSideName,
  leftLost: boolean,
  rightLost: boolean,
): SplitSideName {
  if (leftLost && routeBackingSide === "left") return "right";
  if (rightLost && routeBackingSide === "right") return "left";
  return routeBackingSide;
}

function replaceLostEpicRefs(
  layout: PersistedTabStripLayout,
  refs: ReadonlyMap<string, TabRef>,
): PersistedTabStripLayout {
  const labelForRef = (ref: TabRef): string => {
    const tab = useEpicCanvasStore.getState().tabsById[ref.id];
    return tab === undefined ? "Task unavailable" : `${tab.name} unavailable`;
  };
  const activeIndex = layout.items.findIndex(
    (item) => item.id === layout.activeItemId,
  );
  const items = layout.items.flatMap<StripItem>((item) => {
    if (item.kind === "tab") {
      return refs.has(tabRefKey(item.ref)) ? [] : [item];
    }
    const left = replaceLostSide(item.left, refs, labelForRef);
    const right = replaceLostSide(item.right, refs, labelForRef);
    const leftLost = left !== item.left;
    const rightLost = right !== item.right;
    if (leftLost && rightLost) return [];
    if (!leftLost && !rightLost) return [item];
    return [
      {
        ...item,
        left,
        right,
        routeBackingSide: routeBackingAfterLoss(
          item.routeBackingSide,
          leftLost,
          rightLost,
        ),
      },
    ];
  });
  const activeItemId = items.some((item) => item.id === layout.activeItemId)
    ? layout.activeItemId
    : (items[Math.min(Math.max(activeIndex, 0), items.length - 1)]?.id ?? null);
  return { ...layout, items, activeItemId };
}

/**
 * Owns every synchronous layout/source transaction. Async callers prepare
 * their work outside this boundary and invoke one of these commands only when
 * they have an exact, current source mutation to apply.
 */
export class TabCommandCoordinator {
  private installed = false;
  private ready = true;
  private ledger = EMPTY_LEDGER;
  private diagnostics = EMPTY_DIAGNOSTICS;
  private readonly listeners = new Set<CoordinatorListener>();

  getLedger(): TabCommandLedger {
    return this.ledger;
  }

  getDiagnostics(): TabCommandCoordinatorDiagnostics {
    return this.diagnostics;
  }

  subscribe(listener: CoordinatorListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setReconciliationReadyPromise(readyPromise: Promise<void>): void {
    this.ready = false;
    void readyPromise.then(() => {
      this.ready = true;
      if (this.installed) {
        this.reconcileFromSourceStores();
        this.restoreLegacySourceActiveSelection();
      }
    });
  }

  resetReconciliationForTesting(): void {
    this.ready = true;
    this.ledger = EMPTY_LEDGER;
    this.diagnostics = EMPTY_DIAGNOSTICS;
    this.notify();
  }

  installSourceReconciliation(): void {
    if (this.installed) return;
    this.installed = true;
    if (this.ready) {
      this.reconcileFromSourceStores();
      this.restoreLegacySourceActiveSelection();
    }
    useEpicCanvasStore.subscribe((next, previous) => {
      if (
        next.openTabOrder === previous.openTabOrder &&
        next.tabsById === previous.tabsById
      ) {
        return;
      }
      this.onSourceStoreChange();
    });
    useLandingDraftStore.subscribe((next, previous) => {
      if (
        next.drafts === previous.drafts &&
        next.omittedDrafts === previous.omittedDrafts
      )
        return;
      this.onSourceStoreChange();
    });
  }

  fillSplitSide(command: FillSplitSideCommand): boolean {
    const layout = currentLayoutForFillableSplit(command);
    if (!sourceHasRef(command.ref)) return false;
    const existing = findStripItemForRef(layout, command.ref);
    // A chooser may reuse an already-open, unpaired source. Remove its one
    // ordinary frame first, then fill the requested side inside the SAME
    // transaction so source ownership never changes and the view stays keyed.
    const withoutUngroupedSource =
      existing?.kind === "tab"
        ? removeLayoutRef(layout, command.ref, isHomeTabEnabled())
        : layout;
    const next = replaceFillableSide(
      withoutUngroupedSource,
      command,
      canFillSplitRef,
    );
    if (next === withoutUngroupedSource) return false;
    this.execute({
      layout: next,
      reservedAdditions: existing === null ? [command.ref] : [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  createEmptySplit(args: CreateEmptySplitArgs): boolean {
    const layout = currentLayout();
    if (!sourceHasRef(args.ref)) return false;
    const next = createEmptySplit(layout, args, canSplitRef);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  pairTabs(command: PairTabsCommand): boolean {
    const layout = currentLayout();
    if (!sourceHasRef(command.left) || !sourceHasRef(command.right)) {
      return false;
    }
    const paired = pairLayoutRefs(layout, command, canSplitRef);
    const next = focusLayoutRef(paired, command.focusedRef);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  /** A strip drop: the item moves to where it was dropped. */
  moveStripItem(command: ReorderItemArgs): boolean {
    const layout = currentLayout();
    const item = layout.items.find(
      (candidate) => candidate.id === command.itemId,
    );
    if (item === undefined) return false;
    if (
      flattenLayoutRefs({ ...layout, items: [item] }).some(
        isTabStructurallyLocked,
      )
    ) {
      return false;
    }
    const next = reorderStripItem(layout, command);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  /**
   * Places a source-owned ref at a top-level strip-item index. Canvas tear-off
   * creates the source tab first; this command then makes its placement
   * explicit in the authoritative split layout instead of relying on legacy
   * flat-order reconciliation, which can only append a newly discovered ref.
   */
  placeSourceRefAtStripIndex(
    command: PlaceSourceRefAtStripIndexCommand,
  ): boolean {
    if (!Number.isInteger(command.targetIndex) || command.targetIndex < 0) {
      return false;
    }
    if (!sourceHasRef(command.ref)) return false;
    if (isTabStructurallyLocked(command.ref)) return false;
    const layout = currentLayout();
    const existing = findStripItemForRef(layout, command.ref);
    if (existing?.kind === "split") return false;
    const withRef = createLayoutItem(layout, command.ref);
    const item = findStripItemForRef(withRef, command.ref);
    if (item?.kind !== "tab") return false;
    const next = reorderStripItem(withRef, {
      itemId: item.id,
      targetIndex: command.targetIndex,
    });
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: existing === null ? [command.ref] : [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  /**
   * Keeps a fixed entry's tab first in the strip, alone,
   * where its owner draws it beside Home. The one move a structurally locked
   * ref takes: the lock keeps every gesture from moving it, and this puts it
   * back after a restore or a reconciliation appended it. A ref that was
   * paired before it became the entry (a split made while the entry was off,
   * or restored from before it) leaves the pair first, its partner staying as
   * a tab of its own where the pair was, and the selection with whichever of
   * the two was focused.
   */
  keepSourceRefFirst(ref: TabRef): boolean {
    const layout = currentLayout();
    const found = findStripItemForRef(layout, ref);
    if (found === null) return false;
    const alone =
      found.kind === "split" ? separateSplit(layout, found.id) : layout;
    const item = findStripItemForRef(alone, ref);
    if (item?.kind !== "tab") return false;
    if (alone === layout && layout.items[0]?.id === item.id) return false;
    const next = reorderStripItem(alone, { itemId: item.id, targetIndex: 0 });
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  /**
   * Creates a source-owned ref and places it in one suppressed transaction.
   * The source callback runs only after reconciliation is suppressed; its
   * freshly minted ref is then inserted into the authoritative layout before
   * the transaction is finalized. This is the canvas tear-off path, where the
   * source store owns id creation and cannot reserve the ref ahead of time.
   */
  createSourceRefAtStripIndex(
    targetIndex: number,
    createSource: () => TabRef | null,
  ): TabRef | null {
    if (!Number.isInteger(targetIndex) || targetIndex < 0) return null;
    const knownBeforeCreate = new Set(tabSourceRefs().map(tabRefKey));
    let createdRef: TabRef | null = null;
    this.execute({
      layout: () => {
        if (createdRef === null) return currentLayout();
        const layout = currentLayout();
        const withRef = createLayoutItem(layout, createdRef);
        const item = findStripItemForRef(withRef, createdRef);
        if (item?.kind !== "tab") {
          // Placement failed - the created ref is not part of the
          // authoritative layout, so it must not be reported as placed.
          // createSource() already minted it in the source store, so undo
          // that here (before finalize's reconciliation runs) or it gets
          // re-adopted as an orphaned, active tab on the next pass. Only
          // roll back refs this call actually minted - a ref that already
          // existed before createSource() ran must not be closed here.
          if (!knownBeforeCreate.has(tabRefKey(createdRef))) {
            this.removeSourceRef(createdRef, "detach");
          }
          createdRef = null;
          return layout;
        }
        return reorderStripItem(withRef, {
          itemId: item.id,
          targetIndex,
        });
      },
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => {
        createdRef = createSource();
      },
      applyRemovals: () => undefined,
    });
    return createdRef;
  }

  resizeSplit(command: ResizeSplitArgs): boolean {
    const layout = currentLayout();
    const next = resizeSplit(layout, command);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  focusSplitSide(command: {
    readonly splitId: string;
    readonly side: SplitSideName;
  }): boolean {
    const layout = currentLayout();
    const next = focusSplitSide(layout, command);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  swapSplitSides(splitId: string): boolean {
    const layout = currentLayout();
    const item = layout.items.find(
      (candidate): candidate is Extract<StripItem, { kind: "split" }> =>
        candidate.kind === "split" && candidate.id === splitId,
    );
    if (item === undefined) return false;
    if (
      flattenLayoutRefs({ ...layout, items: [item] }).some(
        isTabStructurallyLocked,
      )
    ) {
      return false;
    }
    const next = swapSplitSides(layout, splitId);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  separateSplit(splitId: string): boolean {
    const layout = currentLayout();
    const item = layout.items.find(
      (candidate): candidate is Extract<StripItem, { kind: "split" }> =>
        candidate.kind === "split" && candidate.id === splitId,
    );
    if (item === undefined) return false;
    if (
      flattenLayoutRefs({ ...layout, items: [item] }).some(
        isTabStructurallyLocked,
      )
    ) {
      return false;
    }
    const next = separateSplit(layout, splitId);
    if (next === layout) return false;
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  createDraftForSplit(command: CreateDraftForSplitCommand): TabRef | null {
    const ref: TabRef = { kind: "draft", id: allocateLandingDraftId() };
    const layout = currentLayoutForFillableSplit(command);
    const next = replaceFillableSide(
      layout,
      { ...command, ref },
      canFillSplitRef,
    );
    if (next === layout) return null;
    this.execute({
      layout: next,
      reservedAdditions: [ref],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(() => {
          useLandingDraftStore.getState().createDraftWithId(ref.id, null);
        });
      },
      applyRemovals: () => undefined,
    });
    return ref;
  }

  createEpicForSplit(command: CreateEpicForSplitCommand): TabRef | null {
    const ref: TabRef = { kind: "epic", id: uuidv4() };
    const layout = currentLayoutForFillableSplit(command);
    const next = replaceFillableSide(
      layout,
      { ...command, ref },
      canFillSplitRef,
    );
    if (next === layout) return null;
    this.execute({
      layout: next,
      reservedAdditions: [ref],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(() => {
          useEpicCanvasStore
            .getState()
            .openEpicTabWithId(ref.id, command.epicId, command.name);
        });
      },
      applyRemovals: () => undefined,
    });
    return ref;
  }

  createPhaseMigrationForSplit(
    command: CreatePhaseMigrationForSplitCommand,
  ): TabRef | null {
    const ref: TabRef = { kind: "epic", id: uuidv4() };
    const layout = currentLayoutForFillableSplit(command);
    const next = replaceFillableSide(
      layout,
      { ...command, ref },
      canFillSplitRef,
    );
    if (next === layout) return null;
    this.execute({
      layout: next,
      reservedAdditions: [ref],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(() => {
          useEpicCanvasStore
            .getState()
            .openPhaseMigrationTabWithId(ref.id, command.phaseId, command.name);
        });
      },
      applyRemovals: () => undefined,
    });
    return ref;
  }

  /**
   * Reservation-first activation boundary for ordinary top-level navigation.
   * Resolution is read-only until `execute` installs the ledger; a ref absent
   * from the prior layout is always present in `reservedAdditions` before its
   * source is created/reopened and before the layout can expose it.
   */
  activateTab(
    target: CoordinatedTabActivationTarget,
  ): CoordinatedTabActivation | null {
    const priorLayout = currentLayout();
    const priorSelection = coordinatedSelection(priorLayout);
    const resolved = this.resolveCoordinatedActivation(target, priorLayout);
    if (resolved === null) return null;
    // Marked before the layout lands, so the strip finds the mark when the
    // new tab mounts. Selecting a tab that is already open adds nothing.
    markOpenedTabs(resolved.reservedAdditions);
    this.execute({
      layout: resolved.layout,
      reservedAdditions: resolved.reservedAdditions,
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(resolved.applySources);
      },
      applyRemovals: () => undefined,
    });
    return {
      ref: resolved.ref,
      priorSelection,
      ownedSelection: coordinatedSelection(currentLayout()),
    };
  }

  /**
   * Restores selection only while the caller still owns the exact structural
   * result of `activateTab`. Newly-created membership intentionally remains.
   */
  restoreTabActivation(activation: CoordinatedTabActivation): boolean {
    const layout = currentLayout();
    if (
      !selectionsEqual(coordinatedSelection(layout), activation.ownedSelection)
    ) {
      return false;
    }
    const restored = restoreCoordinatedSelection(
      layout,
      activation.priorSelection,
    );
    if (restored === null) return false;
    this.execute({
      layout: restored,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return true;
  }

  private resolveCoordinatedActivation(
    target: CoordinatedTabActivationTarget,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    switch (target.kind) {
      case "system":
        return this.resolveSystemActivation(target, layout);
      case "draft":
        return this.resolveDraftActivation(target, layout);
      case "epic":
        return this.resolveEpicActivation(target, layout);
      case "phase-migration":
        return this.resolvePhaseMigrationActivation(target, layout);
      case "migrated-epic":
        return this.resolveMigratedEpicActivation(target, layout);
      case "ref":
        return this.resolveRefActivation(target.ref, layout);
      case "home":
        return this.resolveHomeActivation(layout);
    }
  }

  /**
   * Home is a selection, not a placement: nothing is created, nothing is
   * reserved, and the layout keeps every item it had. Refused outright while
   * the Home tab is off, so a stale intent cannot strand the window on a
   * selection with no surface behind it.
   */
  private resolveHomeActivation(
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    if (!isHomeTabEnabled()) return null;
    return {
      ref: HOME_TAB_REF,
      layout: { ...layout, activeItemId: null },
      reservedAdditions: [],
      applySources: () => undefined,
    };
  }

  private resolveSystemActivation(
    target: Extract<CoordinatedTabActivationTarget, { kind: "system" }>,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation {
    const ref: TabRef = {
      kind: target.systemKind,
      id: target.systemKind,
    };
    // A tab the person opened from its modal stays one: activating it again
    // must not turn it back into the phone's page.
    const openedAsTab =
      target.openedAsTab === true ||
      layout.systemTabs[target.systemKind]?.openedAsTab === true;
    const withSystem = {
      ...layout,
      systemTabs: {
        ...layout.systemTabs,
        [target.systemKind]: {
          id: target.systemKind,
          kind: target.systemKind,
          name: target.name,
          lastPath: target.lastPath,
          ...(openedAsTab ? { openedAsTab: true as const } : {}),
        },
      },
    };
    const wasPresent = findStripItemForRef(layout, ref) !== null;
    const next = focusLayoutRef(createLayoutItem(withSystem, ref), ref);
    return {
      ref,
      layout: next,
      reservedAdditions: wasPresent ? [] : [ref],
      applySources: () => undefined,
    };
  }

  private resolveDraftActivation(
    target: Extract<CoordinatedTabActivationTarget, { kind: "draft" }>,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    // The installed mobile app has ONE stable composer (no tab strip to close
    // a second draft tab), so an id-less create lands on this device's own
    // draft instead of minting. Not for a draft about to be marked when that
    // one is empty and mirrored: the marked draft is minted, and the
    // one-draft-tab rule closes the mirrored one here.
    const mobileNewTask =
      target.draftId === null && target.create && isMobileApp();
    const mobileStableDraftId = mobileNewTask
      ? reusableMobileDraftId(target.forMarker === true)
      : null;
    const draftId =
      target.draftId ??
      mobileStableDraftId ??
      (target.create ? allocateLandingDraftId() : null);
    if (draftId === null) return null;
    if (
      (target.draftId !== null || mobileStableDraftId !== null) &&
      !landingDraftMayRestore(draftId)
    )
      return null;
    const { drafts, omittedDrafts } = useLandingDraftStore.getState();
    const present = drafts.some((draft) => draft.id === draftId);
    // The layout can hold this ID while its body is still on the host.
    if (!present && omittedDrafts.has(draftId)) return null;
    const open = drafts.some(
      (draft) => draft.id === draftId && isOpenLandingDraft(draft),
    );
    if (!target.create && !open) return null;
    const ref: TabRef = { kind: "draft", id: draftId };
    return this.activationForRef(layout, ref, () => {
      if (!present) {
        useLandingDraftStore
          .getState()
          .createDraftWithId(draftId, target.settings);
        // The draft just minted is the one the next "New task" comes back to.
        if (mobileNewTask) {
          useLandingDraftStore.getState().setResumeDraft(draftId);
        }
        return;
      }
      if (!open) {
        // Retained-but-closed. `createDraftWithId` would no-op on the
        // existing row and leave `closed` set, so the ref we are installing
        // would name a draft `tabSourceRefs()` excludes - a tab pointing at
        // nothing reachable. Reopening is the create this target asked for.
        useLandingDraftStore.getState().openDraft(draftId);
        return;
      }
      useLandingDraftStore.getState().setActiveDraft(draftId);
    });
  }

  private resolveEpicActivation(
    target: Extract<CoordinatedTabActivationTarget, { kind: "epic" }>,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    const canvas = useEpicCanvasStore.getState();
    const resolvedId =
      target.tabId ?? resolveTabIdForEpic(canvas, target.epicId) ?? uuidv4();
    const existing = canvas.tabsById[resolvedId];
    if (existing !== undefined && existing.epicId !== target.epicId)
      return null;
    const ref: TabRef = { kind: "epic", id: resolvedId };
    return this.activationForRef(layout, ref, () => {
      if (existing === undefined) {
        useEpicCanvasStore
          .getState()
          .openEpicTabWithId(
            resolvedId,
            target.epicId,
            target.name ?? "Untitled task",
          );
        return;
      }
      useEpicCanvasStore.getState().setActiveTab(resolvedId);
    });
  }

  private resolveMigratedEpicActivation(
    target: Extract<CoordinatedTabActivationTarget, { kind: "migrated-epic" }>,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    const existing = useEpicCanvasStore.getState().tabsById[target.tabId];
    if (
      existing === undefined ||
      (existing.epicId !== target.sourceEpicId &&
        existing.epicId !== target.epicId)
    ) {
      return null;
    }
    const ref: TabRef = { kind: "epic", id: target.tabId };
    return this.activationForRef(layout, ref, () => {
      resolveTabEpicIdentity(target.tabId, target.sourceEpicId, target.epicId);
      // The gate below keeps a failed resolution write-free (no
      // openTabOrder/activeTabId change), and the read-back after it catches
      // a listener that raced this same resolution to a different epicId
      // during `execute`'s synchronous `notify()` (which runs before
      // `applySources` - see `execute` below): this closure can't return a
      // value (`resolveMigratedEpicActivation` already returned the
      // `ResolvedCoordinatedActivation` object bundling it), so a mismatch
      // throws instead, riding `execute`'s existing catch/record/rethrow
      // path (the same one a `replaceLayoutForTransaction` failure takes) to
      // carry the failure out through `activateTab` - before
      // `replaceLayoutForTransaction` ever runs, so layout/focus stay
      // untouched.
      useEpicCanvasStore.setState((state) => {
        const current = state.tabsById[target.tabId];
        if (current === undefined || current.epicId !== target.epicId) {
          return state;
        }
        return {
          openTabOrder: state.openTabOrder.includes(target.tabId)
            ? state.openTabOrder
            : [...state.openTabOrder, target.tabId],
          activeTabId: target.tabId,
        };
      });
      const final = useEpicCanvasStore.getState().tabsById[target.tabId];
      if (final === undefined || final.epicId !== target.epicId) {
        throw new Error("The migrated task could not be opened in this tab.");
      }
    });
  }

  private resolvePhaseMigrationActivation(
    target: Extract<
      CoordinatedTabActivationTarget,
      { kind: "phase-migration" }
    >,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    const canvas = useEpicCanvasStore.getState();
    const resolvedId =
      resolveTabIdForPhaseMigration(canvas, target.phaseId) ?? uuidv4();
    const existing = canvas.tabsById[resolvedId];
    if (
      existing !== undefined &&
      (existing.surfaceMode?.kind !== "phase-migration" ||
        existing.surfaceMode.phaseId !== target.phaseId)
    ) {
      return null;
    }
    const ref: TabRef = { kind: "epic", id: resolvedId };
    return this.activationForRef(layout, ref, () => {
      if (existing === undefined) {
        useEpicCanvasStore
          .getState()
          .openPhaseMigrationTabWithId(resolvedId, target.phaseId, target.name);
        return;
      }
      useEpicCanvasStore.getState().setActiveTab(resolvedId);
    });
  }

  private resolveRefActivation(
    ref: TabRef,
    layout: PersistedTabStripLayout,
  ): ResolvedCoordinatedActivation | null {
    if (ref.kind === "epic") {
      const tab = useEpicCanvasStore.getState().tabsById[ref.id];
      if (tab === undefined) return null;
      return this.activationForRef(layout, ref, () => {
        useEpicCanvasStore.getState().setActiveTab(ref.id);
      });
    }
    if (ref.kind === "draft") {
      const exists = useLandingDraftStore
        .getState()
        .drafts.some(
          (draft) => draft.id === ref.id && isOpenLandingDraft(draft),
        );
      if (!exists) return null;
      return this.activationForRef(layout, ref, () => {
        useLandingDraftStore.getState().setActiveDraft(ref.id);
      });
    }
    if (ref.kind === "sample-workspace")
      return this.activationForRef(layout, ref, () => undefined);
    if (ref.kind === "home") return this.resolveHomeActivation(layout);
    if (layout.systemTabs[ref.kind] === null) return null;
    return this.activationForRef(layout, ref, () => undefined);
  }

  private activationForRef(
    layout: PersistedTabStripLayout,
    ref: TabRef,
    applySources: () => void,
  ): ResolvedCoordinatedActivation {
    const wasPresent = findStripItemForRef(layout, ref) !== null;
    const next = focusLayoutRef(createLayoutItem(layout, ref), ref);
    return {
      ref,
      layout: next,
      reservedAdditions: wasPresent ? [] : [ref],
      applySources,
    };
  }

  replaceDraftWithEpic(command: ReplaceDraftWithEpicCommand): TabRef | null {
    const previous: TabRef = { kind: "draft", id: command.draftId };
    const nextRef: TabRef = { kind: "epic", id: command.epicTabId };
    const layout = currentLayout();
    if (findStripItemForRef(layout, previous) === null) return null;
    const next = replaceLayoutRef(layout, { previous, next: nextRef });
    if (next === layout) return null;
    const epicExists = sourceHasRef(nextRef);
    this.execute({
      layout: next,
      reservedAdditions: [nextRef],
      pendingRemovals: [previous],
      projectSourceCompatibility: true,
      applySources: () => {
        if (epicExists) return;
        this.applyExpectedSourceMutation(() => {
          useEpicCanvasStore
            .getState()
            .openEpicTabWithId(
              command.epicTabId,
              command.epicId,
              command.epicName,
            );
        });
      },
      applyRemovals: () => {
        this.applyExpectedSourceMutation(() => {
          useLandingDraftStore
            .getState()
            .deleteDraft(
              command.pendingLaunch === true
                ? { pendingLaunchId: command.draftId }
                : command.draftId,
            );
        });
      },
    });
    return nextRef;
  }

  /** Transfer the source before publishing its replacement in the strip. */
  replaceDraftWithEpicGuarded(input: {
    readonly command: ReplaceDraftWithEpicCommand;
    /**
     * The record the draft's task surface has drawn from since its Send
     * (`reserveEpicTab`), opened as it is rather than replaced, or `null`.
     */
    readonly reservedTab: EpicViewTab | null;
    readonly current: () => boolean;
    readonly postConsumeCurrent: () => boolean;
    readonly consume: () => "consumed" | "veto" | "uncertain";
    readonly consumptionState: () => "pre" | "consumed" | "uncertain";
    readonly publishTaskMetadata: () => void;
  }): GuardedDraftEpicResult {
    const {
      command,
      reservedTab,
      current,
      postConsumeCurrent,
      consume,
      consumptionState,
      publishTaskMetadata,
    } = input;
    const previous: TabRef = { kind: "draft", id: command.draftId };
    const nextRef: TabRef = { kind: "epic", id: command.epicTabId };
    const original = currentLayout();
    const originalSlot = findStripItemForRef(original, previous);
    if (originalSlot === null) return { kind: "missing" };
    const originalIndex = original.items.indexOf(originalSlot);
    const originalSelected = focusedRef(original);
    const activateOriginal =
      originalSelected !== null &&
      tabRefKey(originalSelected) === tabRefKey(previous);
    /** No record under the tab id but the exact, unopened reservation. */
    const sourceUnclaimed = (): boolean => {
      const canvas = useEpicCanvasStore.getState();
      const record = canvas.tabsById[command.epicTabId];
      if (reservedTab === null) return record === undefined;
      return (
        record === reservedTab &&
        !canvas.openTabOrder.includes(command.epicTabId)
      );
    };
    if (findStripItemForRef(original, nextRef) !== null || !sourceUnclaimed())
      return { kind: "veto" };
    const { tab: sourceTab, prepared } = guardedEpicSource(
      command,
      reservedTab,
    );
    const openSource = (): boolean =>
      prepared === null
        ? useEpicCanvasStore.getState().adoptReservedEpicTab(sourceTab)
        : useEpicCanvasStore.getState().openGuardedEpicTab(prepared);
    /** A reservation's canvas is the one drawn into it since the Send. */
    const discardSource = (): boolean => {
      const canvas =
        prepared?.canvas ??
        useEpicCanvasStore.getState().canvasByTabId[command.epicTabId];
      return (
        canvas !== undefined &&
        useEpicCanvasStore
          .getState()
          .discardGuardedEpicTab({ tab: sourceTab, canvas })
      );
    };
    const result: {
      veto: boolean;
      uncertain: boolean;
      placed: StripItem | null;
      normalized: StripItem | null;
      selectedItemId: string | null;
      selectedSide: SplitSideName | null;
    } = {
      veto: false,
      uncertain: false,
      placed: null,
      normalized: null,
      selectedItemId: null,
      selectedSide: null,
    };
    const sourceOpen = (): boolean => {
      const canvas = useEpicCanvasStore.getState();
      return (
        canvas.tabsById[command.epicTabId] === sourceTab &&
        canvas.openTabOrder.includes(command.epicTabId)
      );
    };
    const exactSource = (): boolean =>
      sourceOpen() &&
      (prepared === null ||
        useEpicCanvasStore.getState().canvasByTabId[command.epicTabId] ===
          prepared.canvas);
    const noReplacementRow = (): boolean =>
      !useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === command.draftId);
    const originalPlacement = (): boolean => {
      const live = currentLayout();
      return (
        findStripItemForRef(live, previous) === originalSlot &&
        live.items.indexOf(originalSlot) === originalIndex &&
        findStripItemForRef(live, nextRef) === null
      );
    };
    const releaseRemovalReservation = (): void => {
      const pending = new Map(this.ledger.pendingRemovals);
      pending.delete(tabRefKey(previous));
      this.ledger = {
        ...this.ledger,
        pendingRemovals: pending,
        reconciliationDirty: true,
      };
    };
    const discardUnplaced = (): void => {
      if (
        findStripItemForRef(currentLayout(), nextRef) === null &&
        exactSource() &&
        useEpicCanvasStore.getState().activeTabId !== command.epicTabId
      )
        discardSource();
      // The compatibility projection includes outstanding additions. A
      // vetoed reservation has a canvas record but no place in the strip.
      const additions = new Map(this.ledger.reservedAdditions);
      additions.delete(tabRefKey(nextRef));
      this.ledger = {
        ...this.ledger,
        reservedAdditions: additions,
        reconciliationDirty: true,
      };
    };
    const transferred = (): boolean =>
      postConsumeCurrent() && noReplacementRow();
    const placementHolds = (): boolean => {
      const live = currentLayout();
      return (
        transferred() &&
        exactSource() &&
        result.normalized !== null &&
        findStripItemForRef(live, nextRef) === result.normalized
      );
    };
    this.execute({
      consumeBeforeLayout: true,
      layout: () => {
        if (result.veto || result.uncertain) return currentLayout();
        if (!transferred() || !originalPlacement()) {
          result.uncertain = true;
          discardUnplaced();
          return currentLayout();
        }
        publishTaskMetadata();
        if (!transferred() || !originalPlacement()) {
          result.uncertain = true;
          discardUnplaced();
          return currentLayout();
        }
        if (
          !openSource() ||
          !transferred() ||
          !exactSource() ||
          !originalPlacement()
        ) {
          result.uncertain = true;
          discardUnplaced();
          return currentLayout();
        }
        const live = currentLayout();
        const next = replaceLayoutRef(live, { previous, next: nextRef });
        const slot = findStripItemForRef(next, nextRef);
        if (next === live || slot === null) {
          result.uncertain = true;
          discardUnplaced();
          return currentLayout();
        }
        result.placed = slot;
        result.selectedItemId = next.activeItemId;
        const selected = next.items.find(
          (item) => item.id === next.activeItemId,
        );
        result.selectedSide =
          selected?.kind === "split" ? selected.focusedSide : null;
        return next;
      },
      applyLayout: (layout) => {
        if (result.veto || result.uncertain) return null;
        try {
          useTabsStore.getState().replaceLayoutForTransaction(layout);
          return null;
        } catch (error) {
          return transactionError(error);
        }
      },
      reservedAdditions: [nextRef],
      pendingRemovals: [previous],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => {
        if (!current() || !originalPlacement() || !sourceUnclaimed()) {
          result.veto = true;
          discardUnplaced();
          return;
        }
        const outcome = consume();
        if (outcome === "consumed") {
          releaseRemovalReservation();
          return;
        }
        result.veto = true;
        result.uncertain = outcome === "uncertain";
        if (result.uncertain) releaseRemovalReservation();
        discardUnplaced();
      },
      onFailure: () => {
        const state = consumptionState();
        result.veto = true;
        result.uncertain = state !== "pre";
        if (state !== "pre") releaseRemovalReservation();
        discardUnplaced();
      },
      captureNormalized: {
        owns: (layout) =>
          !result.veto &&
          !result.uncertain &&
          transferred() &&
          exactSource() &&
          findStripItemForRef(layout, nextRef) ===
            (result.normalized ?? result.placed),
        captured: (layout) => {
          result.normalized =
            layout === null ? null : findStripItemForRef(layout, nextRef);
          if (!result.veto && (layout === null || result.normalized === null))
            result.uncertain = true;
        },
      },
      onFinalized: () => {
        const live = currentLayout();
        if (result.veto || result.uncertain) return;
        if (
          consumptionState() !== "consumed" ||
          !transferred() ||
          !exactSource() ||
          result.normalized === null ||
          findStripItemForRef(live, nextRef) !== result.normalized
        )
          result.uncertain = true;
      },
    });
    if (!result.veto && !result.uncertain && !placementHolds())
      result.uncertain = true;
    if (result.uncertain) return { kind: "uncertain" };
    if (result.veto) return { kind: "veto" };
    const live = currentLayout();
    const selected = live.items.find((item) => item.id === live.activeItemId);
    const selectedSide =
      selected?.kind === "split" ? selected.focusedSide : null;
    const activeRef = focusedRef(live);
    return {
      kind: "replaced",
      ref: nextRef,
      // Never replay an old layout. Remove only an unmoved source with no
      // tile in it, then let the current strip reconcile around any
      // intervening edits. A tile that came and went leaves another canvas
      // object, so the canvas is judged by what it holds.
      discardUnissued: (authorized) => {
        const unusedCanvas = (): EpicCanvasState | null => {
          const canvas =
            useEpicCanvasStore.getState().canvasByTabId[command.epicTabId];
          return canvas !== undefined &&
            Object.keys(canvas.tilesByInstanceId).length === 0 &&
            tabLeftInPlace(nextRef, original.items, originalIndex) &&
            sourceOpen() &&
            authorized()
            ? canvas
            : null;
        };
        if (
          !this.ready ||
          this.ledger.suppressionDepth !== 0 ||
          unusedCanvas() === null
        )
          return false;
        const removed = { exact: false };
        this.execute({
          layout: currentLayout,
          applyLayout: () => null,
          reservedAdditions: [],
          pendingRemovals: [nextRef],
          projectSourceCompatibility: true,
          applySources: () => undefined,
          applyRemovals: () => {
            const canvas = isTabCloseLocked(nextRef) ? null : unusedCanvas();
            if (canvas === null) return;
            removed.exact = useEpicCanvasStore
              .getState()
              .discardGuardedEpicTab({ tab: sourceTab, canvas });
            if (removed.exact)
              this.ledger = { ...this.ledger, reconciliationDirty: true };
          },
        });
        const canvas = useEpicCanvasStore.getState();
        return (
          removed.exact &&
          authorized() &&
          findStripItemForRef(currentLayout(), nextRef) === null &&
          canvas.tabsById[command.epicTabId] === undefined &&
          canvas.canvasByTabId[command.epicTabId] === undefined &&
          !canvas.openTabOrder.some(
            (id) =>
              id === command.epicTabId ||
              canvas.tabsById[id]?.epicId === command.epicId,
          )
        );
      },
      activate:
        activateOriginal &&
        live.activeItemId === result.selectedItemId &&
        selectedSide === result.selectedSide &&
        activeRef !== null &&
        tabRefKey(activeRef) === tabRefKey(nextRef),
    };
  }

  /**
   * Re-key the strip item of `previousDraftId` onto a successor row that a
   * HOST document supplies (a re-mint, or a fork made on another device,
   * whose `supersedes` names the row open here), keeping the item's strip
   * position. Order inside the transaction: `installNext` runs
   * FIRST, putting the successor in the store (a `false` aborts before
   * anything moves); the strip item is then re-keyed onto it; the previous
   * row is retired locally last, so the host's following `delete` frame
   * finds nothing to remove from the layout. Null when the previous draft
   * has no strip item, its row is gone, or the successor already exists or
   * is retired; throws when the successor could not be installed.
   */
  replaceDraftWithDocument(
    command: ReplaceDraftWithDocumentCommand,
  ): TabRef | null {
    const previous: TabRef = { kind: "draft", id: command.previousDraftId };
    const nextRef: TabRef = { kind: "draft", id: command.nextDraftId };
    const layout = currentLayout();
    if (findStripItemForRef(layout, previous) === null) return null;
    const { drafts, omittedDrafts } = useLandingDraftStore.getState();
    if (
      (!drafts.some((draft) => draft.id === command.previousDraftId) &&
        omittedDrafts.get(command.previousDraftId)?.closed !== false) ||
      drafts.some((draft) => draft.id === command.nextDraftId) ||
      !landingDraftMayRestore(command.nextDraftId)
    ) {
      return null;
    }
    const next = replaceLayoutRef(layout, { previous, next: nextRef });
    if (next === layout) return null;
    this.execute({
      layout: next,
      reservedAdditions: [nextRef],
      pendingRemovals: [previous],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(() => {
          // A successor that did not materialise must not have the strip
          // item re-keyed onto it: throwing here rides `execute`'s
          // catch/record/rethrow path before `replaceLayoutForTransaction`
          // runs, so the layout and the previous draft stay untouched.
          if (!command.installNext()) {
            throw new Error(
              "Tab command draft re-key could not install the successor",
            );
          }
        });
      },
      applyRemovals: () => {
        this.applyExpectedSourceMutation(() => {
          useLandingDraftStore
            .getState()
            .applyHostDelete(command.previousDraftId);
        });
      },
    });
    return nextRef;
  }

  /**
   * Re-key a draft tab in place onto a fresh copy of its draft: the copy is
   * forked in the store first, the strip item then keeps its position,
   * split side and focus while the copy becomes the source it renders, and
   * the previous draft is retired locally last without a host delete (its
   * owner is another host, or a row this host could not reclaim). `null`
   * when the previous draft has no strip item, its row is gone, or the
   * successor id is taken; throws when the store refuses the fork
   * mid-transaction.
   */
  replaceDraftWithDraft(command: ReplaceDraftWithDraftCommand): TabRef | null {
    const previous: TabRef = { kind: "draft", id: command.previousDraftId };
    const nextRef: TabRef = { kind: "draft", id: command.nextDraftId };
    const layout = currentLayout();
    if (findStripItemForRef(layout, previous) === null) return null;
    // The fork must be able to succeed before the layout moves off the
    // source: a re-keyed item whose source never materialises is reconciled
    // away, and the source would already be retired underneath it.
    const drafts = useLandingDraftStore.getState().drafts;
    if (
      !drafts.some((draft) => draft.id === command.previousDraftId) ||
      drafts.some((draft) => draft.id === command.nextDraftId) ||
      !landingDraftMayRestore(command.nextDraftId)
    ) {
      return null;
    }
    const next = replaceLayoutRef(layout, { previous, next: nextRef });
    if (next === layout) return null;
    this.execute({
      layout: next,
      reservedAdditions: [nextRef],
      pendingRemovals: [previous],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(() => {
          // The pre-checks above ran before `execute`'s first `notify()`; a
          // synchronous listener re-entering during it can still make the
          // fork refuse (source removed, successor id taken). A silent
          // `false` here would re-key the layout onto a row that does not
          // exist and retire the source underneath it, so the refusal
          // throws, riding `execute`'s catch/record/rethrow path before
          // `replaceLayoutForTransaction` runs: layout and source untouched.
          const forked = useLandingDraftStore
            .getState()
            .forkDraft(command.previousDraftId, command.nextDraftId);
          if (!forked) {
            throw new Error(
              "Tab command draft fork was refused by the landing store",
            );
          }
        });
      },
      applyRemovals: () => {
        this.applyExpectedSourceMutation(() => {
          useLandingDraftStore
            .getState()
            .applyHostDelete(command.previousDraftId);
        });
      },
    });
    return nextRef;
  }

  /**
   * Converts the exact persisted migration ref without touching its layout
   * item, split side, ratio, or focused partner. Route ownership is decided by
   * the slot-local migration bridge after this source transaction commits.
   */
  completePhaseMigration(command: CompletePhaseMigrationCommand): boolean {
    const ref: TabRef = { kind: "epic", id: command.tabId };
    const layout = currentLayout();
    const existing = useEpicCanvasStore.getState().tabsById[command.tabId];
    if (
      findStripItemForRef(layout, ref) === null ||
      existing?.surfaceMode?.kind !== "phase-migration" ||
      existing.surfaceMode.phaseId !== command.phaseId
    ) {
      return false;
    }
    this.execute({
      layout,
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => {
        this.applyExpectedSourceMutation(() => {
          resolveTabEpicIdentity(
            command.tabId,
            command.phaseId,
            command.epicId,
          );
          useEpicCanvasStore.setState((state) => {
            const current = state.tabsById[command.tabId];
            // Gated on the epicId resolution having ACTUALLY landed (whether
            // from the call above or a prior one) rather than only on
            // surfaceMode - keeps the two updates sequenced instead of
            // trusting they always land together.
            if (
              current === undefined ||
              current.epicId !== command.epicId ||
              current.surfaceMode?.kind !== "phase-migration" ||
              current.surfaceMode.phaseId !== command.phaseId
            ) {
              return state;
            }
            return {
              tabsById: {
                ...state.tabsById,
                [command.tabId]: {
                  ...current,
                  surfaceMode: { kind: "epic" },
                },
              },
            };
          });
        });
      },
      applyRemovals: () => undefined,
    });
    // Derived from OBSERVED final state, not a claim recorded mid-commit: a
    // synchronous subscriber re-entering `resolveTabEpicIdentity` during
    // `execute`'s `notify()` can move this same tab's epicId again before
    // this frame regains control, which makes any flag captured at write
    // time stale. A `false` return routes into
    // `PhaseMigrationController.succeed()`'s existing rejection branch
    // (status -> "error"), which its `retry()` path already knows how to
    // resume from.
    const final = useEpicCanvasStore.getState().tabsById[command.tabId];
    return (
      final !== undefined &&
      final.epicId === command.epicId &&
      final.surfaceMode?.kind !== "phase-migration"
    );
  }

  restoreClosedHeaderTabs(
    requestedItems: readonly ClosedHeaderTab[],
    replaceEmptyDraftId: string | null,
  ): void {
    // Another window can retire a retained row before its storage event
    // removes the local recovery entry. Do not reserve or place that ID.
    const items = requestedItems.filter(
      (item) => item.kind !== "draft" || landingDraftMayRestore(item.draftId),
    );
    if (items.length === 0) return;
    const previousLayout = currentLayout();
    const previousActiveDraftId = useLandingDraftStore.getState().activeDraftId;
    let replacement: TabRef | null = null;
    if (replaceEmptyDraftId !== null) {
      const ref: TabRef = { kind: "draft", id: replaceEmptyDraftId };
      const item = findStripItemForRef(previousLayout, ref);
      const isSplitPartner = items.some(
        (closed) =>
          closed.placement?.split !== undefined &&
          flattenStripItemRefs(closed.placement.split).some(
            (partner) => tabRefKey(partner) === tabRefKey(ref),
          ),
      );
      draftRuntimeRegistry.flush(replaceEmptyDraftId);
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((candidate) => candidate.id === replaceEmptyDraftId);
      // A standalone blank landing page is the fallback after the last tab
      // closes. Keep deliberate split slots and drafts containing user work.
      if (
        item?.kind === "tab" &&
        !isSplitPartner &&
        previousLayout.activeItemId === item.id &&
        !isTabCloseLocked(ref) &&
        draft !== undefined &&
        isEmptyLandingDraftContent(draft.content)
      )
        replacement = ref;
    }
    const replacedItem =
      replacement === null
        ? null
        : findStripItemForRef(previousLayout, replacement);
    const survivingActiveItemId =
      previousLayout.activeItemId === replacedItem?.id
        ? null
        : previousLayout.activeItemId;
    const refs: TabRef[] = items.map(closedHeaderRef);
    if (replacement !== null) markClosingTabs([replacement]);
    this.execute({
      layout: () => {
        const base =
          replacement === null
            ? currentLayout()
            : layoutWithRemovedRef(currentLayout(), replacement);
        const layout = restoreHeaderLayout(
          base,
          items.map((item) => ({ ...item, ref: closedHeaderRef(item) })),
          canSplitRef,
        );
        if (survivingActiveItemId === null) return layout;
        if (layout.items.some((item) => item.id === survivingActiveItemId))
          return { ...layout, activeItemId: survivingActiveItemId };
        // Reconstructing a split changes its item's id. Keep the same surviving
        // view selected; single recovery's navigation selects the reopened side.
        const survivor = focusedRef(previousLayout);
        if (survivor === null) return layout;
        return {
          ...focusLayoutRef(layout, survivor),
          activationHistory: layout.activationHistory,
        };
      },
      reservedAdditions: refs,
      pendingRemovals: replacement === null ? [] : [replacement],
      projectSourceCompatibility: true,
      applySources: () => {
        for (const item of items) {
          if (item.kind === "epic")
            useEpicCanvasStore
              .getState()
              .restoreTabForRecovery(item.tab, item.canvas);
          else useLandingDraftStore.getState().openDraft(item.draftId);
        }
        if (
          previousActiveDraftId !== null &&
          previousActiveDraftId !== replaceEmptyDraftId
        )
          useLandingDraftStore.getState().setActiveDraft(previousActiveDraftId);
        else useLandingDraftStore.getState().clearActiveDraft();
      },
      applyRemovals: () => {
        if (replacement !== null)
          withoutTabRecovery(() => this.removeSourceRef(replacement, "detach"));
      },
    });
    // React renders the restored layout after this returns.
    markRestoredStripItems({
      previous: previousLayout,
      restored: currentLayout(),
      refs,
      glowRef: items.length === 1 ? closedHeaderRef(items[0]) : null,
    });
  }

  closeRef(ref: TabRef): boolean {
    return this.closeRefAfterConfirmed(ref);
  }

  closeRefAfterConfirmed(ref: TabRef): boolean {
    return this.removeRefAfterConfirmed(ref, "close");
  }

  removeMovedDraftAfterConfirmed(draftId: string): boolean {
    return this.removeRefAfterConfirmed(
      { kind: "draft", id: draftId },
      "detach",
    );
  }

  private removeRefAfterConfirmed(
    ref: TabRef,
    reason: "close" | "detach",
  ): boolean {
    if (isTabCloseLocked(ref)) return false;
    const layout = currentLayout();
    if (findStripItemForRef(layout, ref) === null) return false;
    const next = layoutWithRemovedRef(layout, ref);
    const location = captureHeaderLocation(layout, ref, 0);
    let recovery: ClosedHeaderTab | null = null;
    if (ref.kind === "draft") {
      draftRuntimeRegistry.flush(ref.id);
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((candidate) => candidate.id === ref.id);
      if (draft !== undefined && !isEmptyLandingDraftContent(draft.content))
        recovery = {
          kind: "draft",
          draftId: draft.id,
          hostId:
            draft.adoption.state === "adopted" ? draft.adoption.hostId : null,
          ...location,
        };
    } else if (ref.kind === "epic") {
      const state = useEpicCanvasStore.getState();
      const tab = state.tabsById[ref.id];
      if (tab !== undefined)
        recovery = { kind: "epic", tab, canvas: EMPTY_CANVAS, ...location };
    }
    markClosingTabs([ref]);
    this.execute({
      layout: next,
      reservedAdditions: [],
      pendingRemovals:
        ref.kind === "history" || ref.kind === "settings" ? [] : [ref],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () =>
        withoutTabRecovery(() => this.removeSourceRef(ref, reason)),
    });
    if (recovery?.kind === "epic") {
      // The close can retire unchecked chats before the header leaves the strip.
      recovery = {
        ...recovery,
        canvas:
          useEpicCanvasStore.getState().canvasByTabId[recovery.tab.tabId] ??
          EMPTY_CANVAS,
      };
      closeNewConversationSandboxStage(recovery.tab.epicId, recovery.tab.tabId);
      useStagedSandboxStore
        .getState()
        .close(tabSurfaceKey("new-terminal", recovery.tab.tabId), null);
    }
    if (recovery !== null) recordClosedHeaderTab(recovery);
    return true;
  }

  handleEpicAccessLoss(
    epicIds: ReadonlyArray<string>,
    userId: string | null,
  ): void {
    this.closeLostEpics(epicIds, userId, "discard");
  }

  /**
   * Close tabs for computer-side access loss while keeping retained buffers
   * intact until a person-scoped cloud denial confirms removal.
   */
  handleEpicAccessLossKeepingDrafts(
    epicIds: ReadonlyArray<string>,
    userId: string | null,
  ): void {
    this.closeLostEpics(epicIds, userId, "keep");
  }

  private closeLostEpics(
    epicIds: ReadonlyArray<string>,
    userId: string | null,
    retainedBuffers: "discard" | "keep",
  ): void {
    if (
      userId !== null &&
      (useAuthStore.getState().profile?.userId ?? null) !== userId
    )
      return;
    logLandingSendStop("epic-access-lost", { tasks: epicIds.length });
    recoverPendingSandboxSendsAfterTaskLoss(epicIds, userId);
    pruneRecoveryEpics(epicIds);
    const ids = new Set(epicIds);
    if (ids.size === 0) return;
    // Drop every durable chat-key entry under
    // these epics across all seven per-tab registries - independent of
    // whether any tab for them is currently open (a chat can leave a
    // durable entry behind long after its own tab closed).
    //
    // (item 2): ONE batched call, not a `forEach`
    // of the singular per-epic evict - the canvas close sweep below writes
    // durable state back for whichever of these epics still had open tiles,
    // so every epic in this access-loss batch must still be fenced by the
    // time that sweep runs. A `forEach` of independent per-epic tombstones
    // could FIFO-evict epic 0's fresh fence to make room for epic 500's,
    // inside this same batch, before the sweep ever reaches epic 0.
    evictChatTabPersistenceForEpics(epicIds);
    const canvas = useEpicCanvasStore.getState();
    const affected = flattenLayoutRefs(currentLayout()).flatMap<TabRef>(
      (ref) => {
        if (ref.kind !== "epic") return [];
        const tab = canvas.tabsById[ref.id];
        return tab !== undefined && ids.has(tab.epicId) ? [ref] : [];
      },
    );
    if (affected.length === 0) return;
    const refs = refsToLedger(affected);
    this.execute({
      layout: replaceLostEpicRefs(currentLayout(), refs),
      reservedAdditions: [],
      pendingRemovals: affected,
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => {
        this.applyExpectedSourceMutation(() => {
          useEpicCanvasStore.getState().closeTabsForEpics(epicIds);
        });
        // Not point-free: `forEach` would hand the ARRAY INDEX to the
        // retention argument. Callers default to `"discard"` for confirmed
        // deletion/pool loss, and pass `"keep"` when computer-side access loss
        // still awaits person-scoped denial.
        epicIds.forEach((epicId) =>
          releaseOpenEpicSessionIfUnused(epicId, retainedBuffers, null),
        );
      },
    });
  }

  separateBeforeMove(ref: TabRef): SeparateBeforeMoveResult {
    const layout = currentLayout();
    const item = findStripItemForRef(layout, ref);
    if (item === null || item.kind === "tab") {
      return { separated: false, splitId: null };
    }
    if (
      flattenLayoutRefs({ ...layout, items: [item] }).some(
        isTabStructurallyLocked,
      )
    ) {
      return { separated: false, splitId: null };
    }
    this.execute({
      layout: separateSplit(layout, item.id),
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
    return { separated: true, splitId: item.id };
  }

  removeMovedRef(ref: TabRef): boolean {
    if (ref.kind !== "epic") return false;
    if (isTabStructurallyLocked(ref)) return false;
    const layout = currentLayout();
    if (findStripItemForRef(layout, ref) === null) return false;
    this.execute({
      layout: layoutWithRemovedRef(layout, ref),
      reservedAdditions: [],
      pendingRemovals: [ref],
      projectSourceCompatibility: true,
      applySources: () => undefined,
      applyRemovals: () => {
        this.applyExpectedSourceMutation(() => {
          useEpicCanvasStore.getState().discardTabState(ref.id);
        });
      },
    });
    return true;
  }

  reconcileFromSourceStores(): void {
    if (!this.ready || this.ledger.suppressionDepth > 0) return;
    const layout = currentLayout();
    const { next, additions, removals } = this.sourceReconciliationPlan(layout);
    if (next === layout) return;
    this.execute({
      layout: next,
      reservedAdditions: additions,
      pendingRemovals: removals,
      // Direct legacy source writers still own their active-id compatibility
      // fields until every activation entry point uses the coordinator.
      // Hydration and external source reconciliation therefore repair layout only; they
      // must not echo a source snapshot back through desktop persistence.
      projectSourceCompatibility: false,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
  }

  /**
   * Hydration-only layout installation. Source snapshots have already landed;
   * this command reserves every ref newly placed into the authoritative layout
   * before the normal transaction finalizer projects compatibility state.
   */
  restoreHydratedLayout(layout: PersistedTabStripLayout): void {
    const sourceKeys = new Set(tabSourceRefs().map(tabRefKey));
    const current = currentLayout();
    const missing = flattenLayoutRefs(layout).filter(
      (ref) =>
        ref.kind !== "history" &&
        ref.kind !== "settings" &&
        !sourceKeys.has(tabRefKey(ref)),
    );
    const repaired = repairedLayoutPreservingHome(
      missing.reduce(
        (current, ref) => removeLayoutRef(current, ref, isHomeTabEnabled()),
        layout,
      ),
    );
    const currentKeys = new Set(flattenLayoutRefs(current).map(tabRefKey));
    const reservedAdditions = flattenLayoutRefs(repaired).filter(
      (ref) =>
        !currentKeys.has(tabRefKey(ref)) &&
        ref.kind !== "history" &&
        ref.kind !== "settings",
    );
    this.execute({
      layout: repaired,
      reservedAdditions,
      pendingRemovals: [],
      projectSourceCompatibility: false,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
  }

  private restoreLegacySourceActiveSelection(): void {
    if (!consumeLegacyTabsSourceActiveSelection()) return;
    const layout = currentLayout();
    const canvasActiveId = useEpicCanvasStore.getState().activeTabId;
    const draftActiveId = useLandingDraftStore.getState().activeDraftId;
    const sourceActive = flattenLayoutRefs(layout)
      .filter(
        (ref) =>
          (ref.kind === "epic" && ref.id === canvasActiveId) ||
          (ref.kind === "draft" && ref.id === draftActiveId),
      )
      .at(-1);
    if (sourceActive === undefined) return;
    this.execute({
      layout: focusLayoutRef(layout, sourceActive),
      reservedAdditions: [],
      pendingRemovals: [],
      projectSourceCompatibility: false,
      applySources: () => undefined,
      applyRemovals: () => undefined,
    });
  }

  private onSourceStoreChange(): void {
    if (!this.ready) return;
    if (this.ledger.suppressionDepth === 0) {
      this.reconcileFromSourceStores();
      return;
    }
    const layoutRefs = flattenLayoutRefs(currentLayout());
    const placed = new Set(layoutRefs.map(tabRefKey));
    const currentSources = tabSourceRefs();
    const sourceKeys = new Set(currentSources.map(tabRefKey));
    const newlyReserved = currentSources.filter(
      (ref) =>
        !placed.has(tabRefKey(ref)) &&
        !this.ledger.pendingRemovals.has(tabRefKey(ref)),
    );
    const unexpectedAdditions = newlyReserved.some(
      (ref) => !this.ledger.reservedAdditions.has(tabRefKey(ref)),
    );
    const unexpectedRemovals = layoutRefs.some(
      (ref) =>
        isSourceBackedTabKind(ref.kind) &&
        !sourceKeys.has(tabRefKey(ref)) &&
        !this.ledger.pendingRemovals.has(tabRefKey(ref)),
    );
    const reconciliationDirty =
      this.ledger.reconciliationDirty ||
      unexpectedAdditions ||
      unexpectedRemovals;
    this.ledger = {
      ...this.ledger,
      reservedAdditions: appendLedgerRefs(
        this.ledger.reservedAdditions,
        newlyReserved,
      ),
      reconciliationDirty,
    };
    this.notify();
  }

  private execute(input: {
    readonly layout: PersistedTabStripLayout | (() => PersistedTabStripLayout);
    readonly reservedAdditions: ReadonlyArray<TabRef>;
    readonly pendingRemovals: ReadonlyArray<TabRef>;
    readonly projectSourceCompatibility: boolean;
    readonly applySources: () => void;
    readonly applyRemovals: () => void;
    readonly applyLayout?: (layout: PersistedTabStripLayout) => Error | null;
    readonly consumeBeforeLayout?: boolean;
    readonly onFailure?: () => void;
    readonly onFinalized?: () => void;
    readonly captureNormalized?: GuardedNormalization;
  }): void {
    if (this.ledger.suppressionDepth > 0) {
      throw new Error("Tab commands cannot be re-entered during a transaction");
    }
    const failures: Error[] = [];
    transactionDepth += 1;
    try {
      this.ledger = {
        reservedAdditions: refsToLedger(input.reservedAdditions),
        pendingRemovals: refsToLedger(input.pendingRemovals),
        suppressionDepth: 1,
        reconciliationDirty: false,
      };
      this.notify();
      input.applySources();
      if (input.consumeBeforeLayout === true) input.applyRemovals();
      const layout =
        typeof input.layout === "function" ? input.layout() : input.layout;
      const layoutFailure =
        input.applyLayout === undefined
          ? this.replaceLayoutForTransaction(layout)
          : input.applyLayout(layout);
      if (layoutFailure !== null) throw layoutFailure;
      this.consumePlacedReservations(layout);
      this.notify();
      if (input.consumeBeforeLayout !== true) input.applyRemovals();
    } catch (error) {
      recordFailure(failures, transactionError(error));
      this.ledger = { ...this.ledger, reconciliationDirty: true };
      try {
        input.onFailure?.();
      } catch (cleanupError) {
        recordFailure(failures, transactionError(cleanupError));
      }
    } finally {
      let converged = false;
      try {
        const finalization = this.finalize(
          input.projectSourceCompatibility,
          input.applyLayout !== undefined,
          input.captureNormalized ?? null,
        );
        failures.push(...finalization.failures);
        converged = finalization.converged;
      } catch (error) {
        recordFailure(failures, transactionError(error));
      } finally {
        transactionDepth -= 1;
        this.releaseLedger(
          converged,
          input.onFinalized,
          input.applyLayout !== undefined,
          failures,
        );
      }
    }
    const failure = primaryFailure(failures);
    if (failure !== null) throw failure;
  }

  /**
   * Release the ledger once finalization ends. A guarded command that did not
   * converge recovers its layout first; an unguarded one keeps the ledger.
   */
  private releaseLedger(
    converged: boolean,
    onFinalized: (() => void) | undefined,
    guarded: boolean,
    failures: Error[],
  ): void {
    if (converged) {
      recordAttempt(failures, () => onFinalized?.());
      this.ledger = EMPTY_LEDGER;
      recordAttempt(failures, () => this.notify());
    } else if (guarded) {
      failures.push(new Error("Guarded tab command did not converge"));
      this.ledger = EMPTY_LEDGER;
      recordAttempt(failures, () =>
        useTabsStore
          .getState()
          .recoverGuardedTransactionLayout(
            (live) => this.sourceReconciliationPlan(live).next,
          ),
      );
      recordAttempt(failures, () => this.notify());
    } else {
      failures.push(
        new Error(
          "Tab command finalization did not converge before ledger release",
        ),
      );
    }
  }

  private applyExpectedSourceMutation(mutate: () => void): void {
    mutate();
  }

  private removeSourceRef(ref: TabRef, reason: "close" | "detach"): void {
    if (ref.kind === "epic") {
      this.applyExpectedSourceMutation(() => {
        // Notification presence sees each canvas write synchronously. Publish
        // the strip's choice with the close so a neighbour isn't marked read.
        const selected = focusedRef(currentLayout());
        useEpicCanvasStore.getState().closeTab({
          tabId: ref.id,
          nextActiveTabId: selected?.kind === "epic" ? selected.id : null,
        });
      });
      // The session controller drains pending edits when the last tab leaves.
      if (reason === "detach") {
        const tab = useEpicCanvasStore.getState().tabsById[ref.id];
        if (tab !== undefined)
          releaseOpenEpicSessionIfUnused(tab.epicId, "discard", null);
      }
      return;
    }
    if (ref.kind === "draft") {
      this.applyExpectedSourceMutation(() => {
        useLandingDraftStore
          .getState()
          .closeDraft(
            reason === "close" ? ref.id : { detachedDraftId: ref.id },
          );
      });
    }
  }

  private finalize(
    projectSourceCompatibility: boolean,
    guardedLayoutWrites: boolean,
    captureNormalized: GuardedNormalization | null,
  ): {
    readonly failures: ReadonlyArray<Error>;
    readonly converged: boolean;
  } {
    const failures: Error[] = [];
    let requiresCompatibilityProjection = projectSourceCompatibility;
    for (
      let iteration = 0;
      iteration < MAX_FINALIZATION_ITERATIONS;
      iteration += 1
    ) {
      this.runFinalizationStep(
        () => this.reconcileSuppressedLayoutIfDirty(guardedLayoutWrites),
        failures,
      );
      if (guardedLayoutWrites && failures.length > 0)
        return { failures, converged: false };
      this.runFinalizationStep(
        () =>
          this.normalizeTransactionLayout(
            guardedLayoutWrites,
            captureNormalized,
          ),
        failures,
      );
      if (guardedLayoutWrites && failures.length > 0)
        return { failures, converged: false };
      if (this.ledger.reconciliationDirty) continue;
      if (requiresCompatibilityProjection) {
        try {
          this.projectCompatibilityState();
          this.diagnostics = {
            ...this.diagnostics,
            compatibilityProjectionCount:
              this.diagnostics.compatibilityProjectionCount + 1,
          };
        } catch (error) {
          recordFailure(failures, transactionError(error));
          this.ledger = { ...this.ledger, reconciliationDirty: true };
        }
        if (guardedLayoutWrites && failures.length > 0)
          return { failures, converged: false };
        requiresCompatibilityProjection = this.ledger.reconciliationDirty;
      }
      if (!this.ledger.reconciliationDirty) {
        return { failures, converged: true };
      }
    }
    return { failures, converged: false };
  }

  private runFinalizationStep(
    operation: () => Error | null,
    failures: Error[],
  ): void {
    try {
      recordFailure(failures, operation());
    } catch (error) {
      recordFailure(failures, transactionError(error));
      this.ledger = { ...this.ledger, reconciliationDirty: true };
    }
  }

  private reconcileSuppressedLayoutIfDirty(
    guardedLayoutWrites: boolean,
  ): Error | null {
    if (!this.ledger.reconciliationDirty) return null;
    this.ledger = { ...this.ledger, reconciliationDirty: false };
    this.diagnostics = {
      ...this.diagnostics,
      deferredReconciliationCount:
        this.diagnostics.deferredReconciliationCount + 1,
    };
    const layout = currentLayout();
    const { next } = this.sourceReconciliationPlan(layout);
    if (next === layout) return null;
    const layoutFailure = guardedLayoutWrites
      ? this.replaceLayoutOnce(next)
      : this.replaceLayoutForTransaction(next);
    this.consumePlacedReservations(next);
    return layoutFailure;
  }

  private replaceLayoutOnce(layout: PersistedTabStripLayout): Error | null {
    try {
      useTabsStore.getState().replaceLayoutForTransaction(layout);
      return null;
    } catch (error) {
      return transactionError(error);
    }
  }

  private replaceLayoutForTransaction(
    layout: PersistedTabStripLayout,
  ): Error | null {
    try {
      useTabsStore.getState().replaceLayoutForTransaction(layout);
      return null;
    } catch (error) {
      const primary = transactionError(error);
      const fallbackFailure = this.replaceLayoutWithoutPersistence(layout);
      return attachSecondaryFailure(primary, fallbackFailure);
    }
  }

  private normalizeTransactionLayout(
    guardedLayoutWrites: boolean,
    captureNormalized: GuardedNormalization | null,
  ): Error | null {
    try {
      if (captureNormalized === null) {
        useTabsStore.getState().finalizeTransactionLayout();
      } else {
        const witness: { layout: PersistedTabStripLayout | null } = {
          layout: null,
        };
        useTabsStore
          .getState()
          .finalizeGuardedTransactionLayout(captureNormalized.owns, witness);
        captureNormalized.captured(witness.layout);
      }
      this.diagnostics = {
        ...this.diagnostics,
        normalizationCount: this.diagnostics.normalizationCount + 1,
      };
      return null;
    } catch (error) {
      const primary = transactionError(error);
      if (guardedLayoutWrites) return primary;
      const repaired = repairedLayoutPreservingHome(currentLayout());
      const fallbackFailure = this.replaceLayoutWithoutPersistence(repaired);
      this.diagnostics = {
        ...this.diagnostics,
        normalizationCount: this.diagnostics.normalizationCount + 1,
      };
      return attachSecondaryFailure(primary, fallbackFailure);
    }
  }

  private replaceLayoutWithoutPersistence(
    layout: PersistedTabStripLayout,
  ): Error | null {
    try {
      useTabsStore.setState({
        version: layout.version,
        items: layout.items,
        activeItemId: layout.activeItemId,
        systemTabs: layout.systemTabs,
        activationHistory: layout.activationHistory,
        stripOrder: flattenLayoutRefs(layout),
      });
      return null;
    } catch (error) {
      return transactionError(error);
    }
  }

  private sourceReconciliationPlan(layout: PersistedTabStripLayout): {
    readonly next: PersistedTabStripLayout;
    readonly additions: ReadonlyArray<TabRef>;
    readonly removals: ReadonlyArray<TabRef>;
  } {
    const knownSources = tabSourceRefs();
    const knownKeys = new Set(knownSources.map(tabRefKey));
    const { omittedDrafts } = useLandingDraftStore.getState();
    // The browser keeps the layout while a cold draft waits for its body.
    // A pending view can keep a saved ref, but only a live row can add one.
    const removals = flattenLayoutRefs(layout).filter(
      (ref) =>
        isSourceBackedTabKind(ref.kind) &&
        !knownKeys.has(tabRefKey(ref)) &&
        (ref.kind !== "draft" || omittedDrafts.get(ref.id)?.closed !== false),
    );
    const withoutMissing = removals.reduce(layoutWithRemovedRef, layout);
    const placedKeys = new Set(
      withoutMissing.items.flatMap(flattenStripItemRefs).map(tabRefKey),
    );
    const additions = knownSources.filter(
      (ref) => !placedKeys.has(tabRefKey(ref)),
    );
    const withAdditions = additions.reduce(createLayoutItem, withoutMissing);
    const keepSelection =
      withoutMissing.activeItemId !== null ||
      layoutHomeIsActive(withoutMissing);
    return {
      // Background source updates must not select a newly mirrored draft.
      // Explicit tab commands focus their target separately.
      next:
        additions.length === 0 || !keepSelection
          ? withAdditions
          : {
              ...withAdditions,
              activeItemId: withoutMissing.activeItemId,
              activationHistory: withoutMissing.activationHistory,
            },
      additions,
      removals,
    };
  }

  private consumePlacedReservations(layout: PersistedTabStripLayout): void {
    const committedKeys = new Set(flattenLayoutRefs(layout).map(tabRefKey));
    this.ledger = {
      ...this.ledger,
      reservedAdditions: new Map(
        [...this.ledger.reservedAdditions].filter(
          ([key]) => !committedKeys.has(key),
        ),
      ),
    };
  }

  private projectCompatibilityState(): void {
    const layout = currentLayout();
    const currentCanvas = useEpicCanvasStore.getState();
    const layoutEpicIds = flattenLayoutRefs(layout).flatMap((ref) =>
      ref.kind === "epic" && currentCanvas.tabsById[ref.id] !== undefined
        ? [ref.id]
        : [],
    );
    const reservedEpicIds = [...this.ledger.reservedAdditions.values()].flatMap(
      (ref) =>
        ref.kind === "epic" && currentCanvas.tabsById[ref.id] !== undefined
          ? [ref.id]
          : [],
    );
    const openTabOrder = [...new Set([...layoutEpicIds, ...reservedEpicIds])];
    const selected = focusedRef(layout);
    const activeTabId =
      selected?.kind === "epic" && openTabOrder.includes(selected.id)
        ? selected.id
        : null;
    const orderChanged =
      openTabOrder.length !== currentCanvas.openTabOrder.length ||
      openTabOrder.some(
        (tabId, index) => tabId !== currentCanvas.openTabOrder[index],
      );
    if (orderChanged || activeTabId !== currentCanvas.activeTabId) {
      this.applyExpectedSourceMutation(() => {
        useEpicCanvasStore.setState({ openTabOrder, activeTabId });
      });
    }

    const currentDrafts = useLandingDraftStore.getState().drafts;
    const activeDraftId =
      selected?.kind === "draft" &&
      currentDrafts.some(
        (draft) => draft.id === selected.id && isOpenLandingDraft(draft),
      )
        ? selected.id
        : null;
    if (activeDraftId !== useLandingDraftStore.getState().activeDraftId) {
      this.applyExpectedSourceMutation(() => {
        if (activeDraftId === null) {
          useLandingDraftStore.getState().clearActiveDraft();
        } else {
          useLandingDraftStore.getState().setActiveDraft(activeDraftId);
        }
      });
    }
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

export const tabCommandCoordinator = new TabCommandCoordinator();

export function getTabCommandLedger(): TabCommandLedger {
  return tabCommandCoordinator.getLedger();
}

export function getTabCommandCoordinatorDiagnostics(): TabCommandCoordinatorDiagnostics {
  return tabCommandCoordinator.getDiagnostics();
}

export function subscribeToTabCommandLedger(
  listener: CoordinatorListener,
): () => void {
  return tabCommandCoordinator.subscribe(listener);
}

/**
 * The installed mobile app's own draft (`resumableLandingDraftId`) that an
 * id-less create lands on, `null` to mint. A draft about to carry a marker
 * (`forMarker`) is minted rather than written over a draft the mirror holds
 * with nothing of the person's in it (`landingDraftLeftToMirror`). A draft with
 * text or work on its way is still resumed: nothing marks it.
 */
function reusableMobileDraftId(forMarker: boolean): string | null {
  const id = resumableLandingDraftId();
  if (id === null || !forMarker) return id;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === id);
  return draft !== undefined && landingDraftLeftToMirror(draft) ? null : id;
}
