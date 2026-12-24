import { isHomeTabEnabled } from "@/stores/layout/layout-store";
import {
  appliedClearCount,
  boundAccountPreferences,
  currentDesktopClearRevision,
  desktopWriteAdmission,
  installedAccountPreferences,
  subscribeAccountPreferences,
  type PreferenceAdmission,
} from "@/lib/persist/preference-storage";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import { withoutSampleWorkspace } from "./layout";
import type {
  DesktopJsonValue,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStateCapabilities,
  DesktopPerWindowStateUpdateAcknowledgement,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  createLayoutItem,
  emptySystemTabs,
  emptyTabStripLayout,
  findStripItemForRef,
  flattenLayoutRefs,
  flattenStripItemRefs,
  focusLayoutRef,
  repairLayout,
  removeLayoutRef,
  tabItemId,
  type PersistedTabStripLayout,
  type SplitSide,
  type SplitSideName,
  type StripItem,
} from "@/stores/tabs/layout";
import {
  discardLegacyTabsSourceActiveSelection,
  layoutHomeIsActive,
  migrateTabsPersistedState,
  setTabsLocalPersistenceEnabled,
  useTabsStore,
} from "@/stores/tabs/store";
import {
  isRegisteredTabKind,
  TAB_KIND_SPLIT_ELIGIBILITY,
} from "@/stores/tabs/tab-kind-policy";
import { homeRoutePath, isHomePath } from "@/stores/tabs/kinds/home";
import { SETTINGS_PATHS } from "@/stores/tabs/settings-paths";
import {
  canMutateTabSplits,
  setTabSplitCompatibility,
} from "@/stores/tabs/tab-split-compatibility";
import { isTabStructurallyLocked } from "@/stores/tabs/tab-structural-lock";
import {
  closedHeaderPlacementSchema,
  restoreHeaderLayout,
  type HeaderLayoutRecovery,
} from "@/lib/tab-recovery/header-layout";
import { dropStartupKeys } from "@/lib/composer/startup-keys";
import { isStartupNavigationIntent } from "@/lib/host/startup-navigation-intent";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  isSourceBackedTabKind,
  tabSourceRefs,
} from "@/stores/tabs/source-refs";
import type { SystemTab, TabRef } from "@/stores/tabs/types";
import { readDraftIdFromPath } from "@/lib/routes";
import {
  desktopLandingDraftPresentation,
  desktopLandingSends,
} from "@/lib/persist/landing-sends-port";

const DEBOUNCE_MS = 100;

interface DesktopTabsPersistenceController {
  setActiveRoute(route: string): void;
  flush(): Promise<DesktopPerWindowStateUpdateAcknowledgement>;
  canApplySnapshot(snapshot: DesktopPerWindowSnapshot): boolean;
  commitAppliedSnapshot(snapshot: DesktopPerWindowSnapshot): void;
  hasPending(): boolean;
  offerDeclinedWrite(): void;
  dispose(): void;
}

type DesktopTabsPersistenceBridge = Pick<
  DesktopWindowsBridge,
  "perWindowState"
>;

export interface DesktopTabsHydration {
  readonly route: string;
  readonly revision: number;
}

export interface DesktopPendingBind {
  readonly landingAdmissionId: number | undefined;
  readonly landingClearRevision: number | undefined;
  readonly navigationId: number | null;
  readonly neutralLayout: PersistedTabStripLayout | null;
}

let activeController: DesktopTabsPersistenceController | null = null;
let pendingRestoredRoute: string | null = null;
let pendingNeutralRestoredRoute: string | null = null;
let pendingRestoredDraftProof: {
  readonly admission: number;
  readonly clearRevision: number;
} | null = null;
let landingRouteState: "unobserved" | "waiting" | "ready" | "done" =
  "unobserved";
let admittedLandingRoute: string | null = null;
let admittedLandingAdmission: number | null = null;
let admittedLandingClearRevision = 0;
let appliedLandingAdmission: number | null = null;
let accountScopedLanding = false;
interface AppliedPendingLandingDraft {
  readonly id: string;
  readonly admission: number;
  readonly clearRevision: number;
}
let appliedPendingLandingDraft: AppliedPendingLandingDraft | null = null;
let restoredRouteRevision = 0;
let startupNavigation = false;
let startupNavigationId = 0;
interface StartupNeutralNavigation {
  readonly accountId: string;
  readonly clearCount: number;
  readonly clearRevision: number;
  readonly navigationId: number;
  readonly writeAdmissionId: number | null;
}
let startupNeutralNavigation: StartupNeutralNavigation | null = null;
const restoredRouteListeners = new Set<() => void>();

export function agreedDesktopLandingAdmission(
  appliedAdmission: number | null,
): number | null {
  const auth = useAuthStore.getState();
  const accountId = auth.contextMetadata?.userId ?? null;
  const admission = desktopWriteAdmission();
  const writeAdmission =
    admission === null
      ? null
      : (admission.writeAdmissionId ?? admission.admissionId);
  const installed = installedAccountPreferences();
  return admitsLocalPlane(auth.status) &&
    accountId !== null &&
    admission?.accountId === accountId &&
    boundAccountPreferences()?.accountId === accountId &&
    (installed === accountId ||
      (installed === null &&
        appliedAdmission !== null &&
        appliedAdmission === writeAdmission))
    ? writeAdmission
    : null;
}

/** `route` shows draft `id`, or shows no draft at all. */
function routeShowsDraft(route: string | null, id: string): boolean {
  return route === null || route === "/" || readDraftIdFromPath(route) === id;
}

function holdsOpenLandingDraft(
  snapshot: DesktopPerWindowSnapshot,
  id: string,
): boolean {
  return snapshot.landingDrafts.some(
    (draft) =>
      draft.id === id &&
      draft.closed !== true &&
      draft.closedOnThisDevice !== true,
  );
}

function pendingLandingDraftOf(
  snapshot: DesktopPerWindowSnapshot,
): AppliedPendingLandingDraft | null {
  return snapshot.landingAdmissionId !== undefined &&
    snapshot.pendingLandingDraftId !== undefined
    ? {
        id: snapshot.pendingLandingDraftId,
        admission: snapshot.landingAdmissionId,
        clearRevision: snapshot.landingClearRevision ?? 0,
      }
    : null;
}

/** The admitted landing route still names the open draft this snapshot shows. */
function admittedLandingRouteHolds(
  snapshot: DesktopPerWindowSnapshot,
  admittedRoute: string,
): boolean {
  const id = readDraftIdFromPath(admittedRoute);
  if (id === null) return false;
  return (
    snapshot.landingRoutePending !== true &&
    snapshot.landingAdmissionId === admittedLandingAdmission &&
    snapshot.activeLandingDraftId === id &&
    routeShowsDraft(routePath(snapshot.activeRoute ?? null), id) &&
    holdsOpenLandingDraft(snapshot, id)
  );
}

function firstLandingRouteState(
  snapshot: DesktopPerWindowSnapshot,
): "waiting" | "done" {
  return snapshot.landingRoutePending === true ||
    (snapshot.landingAdmissionId !== undefined &&
      snapshot.activeLandingDraftId !== null)
    ? "waiting"
    : "done";
}

/** The saved draft route this snapshot admits, or null when it admits none. */
function admittedLandingRouteOf(
  snapshot: DesktopPerWindowSnapshot,
): string | null {
  const id = snapshot.activeLandingDraftId;
  if (id === null) return null;
  return routeShowsDraft(routePath(snapshot.activeRoute ?? null), id) &&
    holdsOpenLandingDraft(snapshot, id)
    ? `/draft/${encodeURIComponent(id)}`
    : null;
}

export function observeDesktopLandingRoute(
  snapshot: DesktopPerWindowSnapshot,
): void {
  const applied = snapshot.landingAdmissionId ?? null;
  if (snapshot.landingRoutePending === true || applied !== null)
    accountScopedLanding = true;
  let changed = appliedLandingAdmission !== applied;
  appliedLandingAdmission = applied;
  if (changed) activeController?.offerDeclinedWrite();
  appliedPendingLandingDraft = pendingLandingDraftOf(snapshot);
  if (landingRouteState === "ready" && admittedLandingRoute !== null) {
    if (!admittedLandingRouteHolds(snapshot, admittedLandingRoute)) {
      admittedLandingRoute = null;
      changed = true;
    }
    if (changed) publishRestoredRoute();
    return;
  }
  if (landingRouteState === "unobserved") {
    landingRouteState = firstLandingRouteState(snapshot);
    changed = true;
  }
  if (
    landingRouteState !== "waiting" ||
    snapshot.landingRoutePending === true ||
    snapshot.landingAdmissionId === undefined
  ) {
    if (changed) publishRestoredRoute();
    return;
  }
  admittedLandingRoute = admittedLandingRouteOf(snapshot);
  admittedLandingAdmission = snapshot.landingAdmissionId;
  admittedLandingClearRevision = snapshot.landingClearRevision ?? 0;
  landingRouteState = "ready";
  publishRestoredRoute();
}

function publishRestoredRoute(): void {
  restoredRouteRevision += 1;
  for (const listener of restoredRouteListeners) listener();
}

export function subscribeDesktopRestoredRoute(
  listener: () => void,
): () => void {
  restoredRouteListeners.add(listener);
  return () => {
    restoredRouteListeners.delete(listener);
  };
}

export function desktopRestoredRouteRevision(): number {
  return restoredRouteRevision;
}
export function desktopRestoredRouteWaiting(): boolean {
  return landingRouteState !== "done";
}
export function desktopLandingRoutePending(): boolean {
  return landingRouteState === "waiting";
}
export function desktopPendingLandingStartAdmission(): number | null {
  const admission = desktopWriteAdmission();
  if (
    !desktopLandingRoutePending() ||
    appliedLandingAdmission === null ||
    admission === null ||
    appliedLandingAdmission !==
      agreedDesktopLandingAdmission(appliedLandingAdmission)
  )
    return null;
  const clearRevision = currentDesktopClearRevision();
  return clearRevision !== null &&
    clearRevision >= 0 &&
    clearRevision === (admission.clearRevision ?? 0)
    ? appliedLandingAdmission
    : null;
}
export function noteDesktopStartupNavigation(): void {
  dropStartupKeys();
  startupNavigation = true;
  startupNavigationId += 1;
  const auth = useAuthStore.getState();
  const accountId = auth.contextMetadata?.userId ?? null;
  const clearRevision = currentDesktopClearRevision();
  const admission = desktopWriteAdmission();
  startupNeutralNavigation =
    admitsLocalPlane(auth.status) &&
    accountId !== null &&
    boundAccountPreferences()?.accountId === accountId &&
    clearRevision !== null &&
    clearRevision >= 0
      ? {
          accountId,
          clearCount: appliedClearCount(),
          clearRevision,
          navigationId: startupNavigationId,
          writeAdmissionId:
            admission?.accountId === accountId
              ? (admission.writeAdmissionId ?? admission.admissionId)
              : null,
        }
      : null;
}
export function desktopStartupNavigationObserved(): boolean {
  return startupNavigation;
}

export function forgetDesktopPendingNeutralNavigation(): void {
  startupNeutralNavigation = null;
}

export function forgetDesktopPendingNeutralNavigationOnAccountLoss(): void {
  const saved = startupNeutralNavigation;
  if (saved === null) return;
  const auth = useAuthStore.getState();
  const admission = desktopWriteAdmission();
  if (
    !admitsLocalPlane(auth.status) ||
    auth.contextMetadata?.userId !== saved.accountId ||
    boundAccountPreferences()?.accountId !== saved.accountId ||
    (saved.writeAdmissionId !== null &&
      (admission === null ||
        admission.accountId !== saved.accountId ||
        (admission.writeAdmissionId ?? admission.admissionId) !==
          saved.writeAdmissionId))
  )
    startupNeutralNavigation = null;
}

/** The signed-in, bound and admitted account is the one the navigation saved. */
function savedNavigationAccountCurrent(
  saved: StartupNeutralNavigation,
  admission: PreferenceAdmission,
): boolean {
  const auth = useAuthStore.getState();
  return (
    admitsLocalPlane(auth.status) &&
    auth.contextMetadata?.userId === saved.accountId &&
    boundAccountPreferences()?.accountId === saved.accountId &&
    admission.accountId === saved.accountId
  );
}

function matchesPendingNeutralNavigation(snapshot: {
  readonly landingAdmissionId: number | undefined;
  readonly landingClearRevision: number | undefined;
}): boolean {
  const saved = startupNeutralNavigation;
  const admission = desktopWriteAdmission();
  if (saved === null || admission === null) return false;
  const writeAdmissionId = admission.writeAdmissionId ?? admission.admissionId;
  return (
    desktopRestoredRouteWaiting() &&
    savedNavigationAccountCurrent(saved, admission) &&
    snapshot.landingAdmissionId === writeAdmissionId &&
    (saved.writeAdmissionId === null ||
      saved.writeAdmissionId === writeAdmissionId) &&
    (snapshot.landingClearRevision ?? 0) === saved.clearRevision &&
    (admission.clearRevision ?? 0) === saved.clearRevision &&
    currentDesktopClearRevision() === saved.clearRevision &&
    appliedClearCount() === saved.clearCount
  );
}

export function captureDesktopPendingBind(
  snapshot: DesktopPerWindowSnapshot,
): DesktopPendingBind {
  const proof = {
    landingAdmissionId: snapshot.landingAdmissionId,
    landingClearRevision: snapshot.landingClearRevision,
  };
  const matches = matchesPendingNeutralNavigation(proof);
  return {
    ...proof,
    navigationId: matches
      ? (startupNeutralNavigation?.navigationId ?? null)
      : null,
    neutralLayout: matches ? neutralDesktopLayout(currentLayout()) : null,
  };
}

export function desktopPendingBindStillCurrent(
  pendingBind: DesktopPendingBind,
  snapshot: DesktopPerWindowSnapshot,
): boolean {
  return (
    pendingBind.neutralLayout !== null &&
    pendingBind.navigationId === startupNeutralNavigation?.navigationId &&
    pendingBind.landingAdmissionId === snapshot.landingAdmissionId &&
    (pendingBind.landingClearRevision ?? 0) ===
      (snapshot.landingClearRevision ?? 0) &&
    matchesPendingNeutralNavigation(pendingBind)
  );
}

/** Whether the pending bind can still lend its navigation's selection. */
export function desktopPendingBindHasLiveProof(
  pendingBind: DesktopPendingBind,
): boolean {
  return matchesPendingNeutralNavigation(pendingBind);
}

export function isDesktopTabsCapabilitySupported(
  capabilities: DesktopPerWindowStateCapabilities,
): boolean {
  return (
    capabilities.schemaVersion >= 2 &&
    capabilities.features.includes("tab-strip-layout-v2") &&
    capabilities.features.includes("active-route-v1")
  );
}

/** Browser mode permits splits and retains its own versioned local writer. */
export function configureBrowserTabsPersistence(): void {
  setTabSplitCompatibility(true);
  setTabsLocalPersistenceEnabled(true);
}

/** Only a successfully negotiated desktop authority disables the local writer. */
export function configureDesktopTabsAuthority(supported: boolean): void {
  setTabSplitCompatibility(supported);
  setTabsLocalPersistenceEnabled(!supported);
}

export function hydrateDesktopTabs(
  snapshot: DesktopPerWindowSnapshot,
  compatible: boolean,
  legacyHistoryRoute: string | null,
): DesktopTabsHydration {
  return hydrateDesktopTabsWithSelection(
    snapshot,
    compatible,
    legacyHistoryRoute,
    null,
  );
}

/** A matching bind can arrive before its account preferences are installed. */
export function hydrateDesktopTabsDuringPendingBind(
  snapshot: DesktopPerWindowSnapshot,
  pendingBind: DesktopPendingBind,
  compatible: boolean,
  legacyHistoryRoute: string | null,
): DesktopTabsHydration {
  return hydrateDesktopTabsWithSelection(
    snapshot,
    compatible,
    legacyHistoryRoute,
    matchesPendingNeutralNavigation(pendingBind)
      ? pendingBindNeutralLayout(pendingBind)
      : null,
  );
}

/** The bind's own neutral layout while its navigation is still the latest. */
function pendingBindNeutralLayout(
  pendingBind: DesktopPendingBind,
): PersistedTabStripLayout {
  if (pendingBind.navigationId !== startupNeutralNavigation?.navigationId)
    return neutralDesktopLayout(currentLayout());
  return pendingBind.neutralLayout ?? neutralDesktopLayout(currentLayout());
}

function hasStartupNavigationIntent(): boolean {
  return (
    startupNavigation ||
    (typeof window !== "undefined" &&
      isStartupNavigationIntent(window.history.state))
  );
}

function savedDraftSelection(
  snapshot: DesktopPerWindowSnapshot,
): TabRef | null {
  const ref = routeRef(routePath(snapshot.activeRoute ?? null));
  return ref?.kind === "draft" && ref.id === snapshot.activeLandingDraftId
    ? ref
    : null;
}

/** The one-open rule runs before tab hydration can focus a late startup row. */
export function desktopStartupDraftToKeepOpen(
  snapshot: DesktopPerWindowSnapshot,
): string | null {
  if (
    landingRouteState !== "waiting" ||
    snapshot.landingRoutePending === true ||
    snapshot.landingAdmissionId === undefined ||
    snapshot.landingAdmissionId !== appliedLandingAdmission ||
    hasStartupNavigationIntent()
  )
    return null;
  return savedDraftSelection(snapshot)?.id ?? null;
}

function hydrateDesktopTabsWithSelection(
  snapshot: DesktopPerWindowSnapshot,
  compatible: boolean,
  legacyHistoryRoute: string | null,
  pendingNeutralLayout: PersistedTabStripLayout | null,
): DesktopTabsHydration {
  // Desktop always chooses a per-window snapshot layout or per-window legacy
  // reconstruction. A browser-local v1 marker is never allowed to select
  // focus after either desktop authority path wins.
  discardLegacyTabsSourceActiveSelection();
  let layout =
    compatible && hasPersistedV2Layout(snapshot.tabStripLayout)
      ? sanitizeDesktopLayout(
          migrateTabsPersistedState(snapshot.tabStripLayout),
        )
      : legacyDesktopLayout(snapshot, legacyHistoryRoute);
  const preserveNavigation =
    desktopRestoredRouteWaiting() &&
    (snapshot.landingAdmissionId !== undefined ||
      pendingNeutralLayout !== null) &&
    hasStartupNavigationIntent();
  const navigationLayout = preserveNavigation
    ? (pendingNeutralLayout ?? currentLayout())
    : null;
  if (navigationLayout !== null)
    layout = withStartupNavigationSelection(layout, navigationLayout);
  const placements = landingPlacementsOf(snapshot);
  if (placements.length > 0)
    layout = placeLandingDrafts(layout, placements, navigationLayout);
  const savedRef = savedDraftSelection(snapshot);
  if (
    !preserveNavigation &&
    savedRef !== null &&
    tabSourceRefs().some(
      (ref) => ref.kind === "draft" && ref.id === savedRef.id,
    )
  )
    layout = focusSavedDraft(layout, savedRef);
  tabCommandCoordinator.restoreHydratedLayout(layout);
  const heldDraftId = heldDesktopDraftId(snapshot, savedRef);
  const restoredRoute =
    heldDraftId === undefined
      ? restoreRoute(layout, snapshot.activeRoute ?? null)
      : `/draft/${encodeURIComponent(heldDraftId)}`;
  rememberRestoredRoute(snapshot, layout, restoredRoute);
  return { route: restoredRoute, revision: snapshot.revision ?? 0 };
}

/**
 * The account's own strip with a startup navigation's selected item. Before
 * the account is admitted, the window's strip holds only what that navigation
 * opened. Selecting a single tab focuses it in its saved split, even if
 * the other pane is empty. An incoming split can replace saved items that
 * show only its tabs, but must leave unrelated tabs in their original split.
 */
function withStartupNavigationSelection(
  saved: PersistedTabStripLayout,
  navigation: PersistedTabStripLayout,
): PersistedTabStripLayout {
  function systemTab(kind: SystemTab["kind"]): SystemTab | null {
    const existing = saved.systemTabs[kind];
    const incoming = navigation.systemTabs[kind];
    if (existing === null) return incoming;
    return incoming?.openedAsTab === true
      ? { ...existing, openedAsTab: true }
      : existing;
  }
  const systemTabs = {
    history: systemTab("history"),
    settings: systemTab("settings"),
  };
  const selected = navigation.items.find(
    (item) => item.id === navigation.activeItemId,
  );
  if (selected === undefined) return { ...saved, systemTabs };
  const shown = new Set(flattenStripItemRefs(selected).map(refKey));
  const overlaps = (item: StripItem): boolean =>
    flattenStripItemRefs(item).some((ref) => shown.has(refKey(ref)));
  const keepSavedSplit = (item: StripItem): boolean =>
    item.kind === "split" &&
    overlaps(item) &&
    (selected.kind === "tab" ||
      flattenStripItemRefs(item).some((ref) => !shown.has(refKey(ref))));
  if (saved.items.some(keepSavedSplit)) {
    const ref = routeBackingRef(selected);
    const layout = { ...saved, systemTabs };
    return ref === null
      ? layout
      : focusLayoutRef(createLayoutItem(layout, ref), ref);
  }
  const first = saved.items.findIndex(overlaps);
  const kept = saved.items.filter((item) => !overlaps(item));
  const at = first === -1 ? kept.length : first;
  const activated = navigation.activationHistory ?? [];
  const activatedKeys = new Set(activated.map(refKey));
  return {
    ...saved,
    systemTabs,
    items: [...kept.slice(0, at), selected, ...kept.slice(at)],
    activeItemId: selected.id,
    activationHistory: [
      ...activated,
      ...(saved.activationHistory ?? []).filter(
        (ref) => !activatedKeys.has(refKey(ref)),
      ),
    ],
  };
}

/** A saved landing draft's header position, with its place in focus history. */
interface LandingPlacement extends HeaderLayoutRecovery {
  readonly historyIndex?: number;
}

function landingPlacementsOf(
  snapshot: DesktopPerWindowSnapshot,
): readonly LandingPlacement[] {
  const sourceKeys = new Set(tabSourceRefs().map(refKey));
  return (snapshot.landingPlacements ?? []).flatMap(
    (entry): LandingPlacement[] => {
      if (
        !isRecord(entry) ||
        !isRecord(entry.ref) ||
        entry.ref.kind !== "draft" ||
        typeof entry.ref.id !== "string" ||
        typeof entry.index !== "number" ||
        !Number.isSafeInteger(entry.index) ||
        entry.index < 0 ||
        !sourceKeys.has(`draft:${entry.ref.id}`)
      )
        return [];
      const parsed = closedHeaderPlacementSchema.safeParse(
        entry.placement ?? {},
      );
      return [
        {
          ref: { kind: "draft" as const, id: entry.ref.id },
          index: entry.index,
          ...(typeof entry.historyIndex === "number" &&
          Number.isSafeInteger(entry.historyIndex) &&
          entry.historyIndex >= 0
            ? { historyIndex: entry.historyIndex }
            : {}),
          ...(parsed.success ? { placement: parsed.data } : {}),
        },
      ];
    },
  );
}

function placeLandingDrafts(
  layout: PersistedTabStripLayout,
  placements: readonly LandingPlacement[],
  navigationLayout: PersistedTabStripLayout | null,
): PersistedTabStripLayout {
  const selectionBeforePlacements = layout;
  let placed = sanitizeDesktopLayout(
    restoreHeaderLayout(
      layout,
      placements,
      (ref) =>
        canMutateTabSplits() &&
        !isTabStructurallyLocked(ref) &&
        TAB_KIND_SPLIT_ELIGIBILITY[ref.kind] === "eligible",
    ),
  );
  if (navigationLayout === null)
    placed = withPlacementHistory(placed, placements);
  if (
    selectionBeforePlacements.activeItemId !== null ||
    navigationLayout !== null ||
    layoutHomeIsActive(selectionBeforePlacements)
  )
    placed = keepSelectionAfterPlacements(placed, selectionBeforePlacements);
  return placed;
}

function withPlacementHistory(
  layout: PersistedTabStripLayout,
  placements: readonly LandingPlacement[],
): PersistedTabStripLayout {
  const history = [...(layout.activationHistory ?? [])];
  for (const entry of [...placements].sort(
    (a, b) => (a.historyIndex ?? Infinity) - (b.historyIndex ?? Infinity),
  )) {
    if (entry.historyIndex === undefined) continue;
    const existing = history.findIndex(
      (ref) => refKey(ref) === refKey(entry.ref),
    );
    if (existing >= 0) history.splice(existing, 1);
    history.splice(entry.historyIndex, 0, entry.ref);
  }
  return { ...layout, activationHistory: history };
}

/** Keep the selection placing drafts found, or focus what backed its route. */
function keepSelectionAfterPlacements(
  layout: PersistedTabStripLayout,
  before: PersistedTabStripLayout,
): PersistedTabStripLayout {
  if (
    before.activeItemId === null ||
    layout.items.some((item) => item.id === before.activeItemId)
  )
    return { ...layout, activeItemId: before.activeItemId };
  const previous = before.items.find((item) => item.id === before.activeItemId);
  const ref = previous === undefined ? null : routeBackingRef(previous);
  return ref !== null && refIsInLayout(layout, ref)
    ? focusLayoutRef(layout, ref)
    : layout;
}

function focusSavedDraft(
  layout: PersistedTabStripLayout,
  savedRef: TabRef,
): PersistedTabStripLayout {
  const item = findStripItemForRef(layout, savedRef);
  const backing = item === null ? null : routeBackingRef(item);
  return item !== null &&
    backing !== null &&
    refKey(backing) === refKey(savedRef)
    ? { ...layout, activeItemId: item.id }
    : focusLayoutRef(createLayoutItem(layout, savedRef), savedRef);
}

/** Hold the restored route, its draft proof and a neutral route to fall back to. */
function rememberRestoredRoute(
  snapshot: DesktopPerWindowSnapshot,
  layout: PersistedTabStripLayout,
  restoredRoute: string,
): void {
  pendingRestoredRoute = restoredRoute;
  const restoresDraft = routeRef(routePath(restoredRoute))?.kind === "draft";
  pendingRestoredDraftProof =
    snapshot.landingAdmissionId !== undefined && restoresDraft
      ? {
          admission: snapshot.landingAdmissionId,
          clearRevision: snapshot.landingClearRevision ?? 0,
        }
      : null;
  if (!restoresDraft) pendingNeutralRestoredRoute = restoredRoute;
  else if (!isValidNeutralRoute(pendingNeutralRestoredRoute, layout)) {
    const neutralLayout = flattenLayoutRefs(layout)
      .filter((ref) => ref.kind === "draft")
      .reduce(
        (current, ref) => removeLayoutRef(current, ref, isHomeTabEnabled()),
        layout,
      );
    pendingNeutralRestoredRoute = restoreRoute(neutralLayout, null);
  }
}

function heldDesktopDraftId(
  snapshot: DesktopPerWindowSnapshot,
  savedRef: TabRef | null,
): string | undefined {
  if (snapshot.pendingLandingDraftId !== undefined)
    return snapshot.pendingLandingDraftId;
  if (
    savedRef !== null &&
    desktopLandingSends() &&
    desktopLandingDraftPresentation(savedRef.id, undefined) === "unavailable"
  )
    return savedRef.id;
  return undefined;
}

export function consumeDesktopRestoredRoute(): string | null {
  if (landingRouteState === "waiting") return null;
  if (startupNavigation) {
    landingRouteState = "done";
    pendingRestoredRoute = null;
    pendingNeutralRestoredRoute = null;
    pendingRestoredDraftProof = null;
    return null;
  }
  if (landingRouteState === "ready") {
    landingRouteState = "done";
    const route = landingRouteProofCurrent(
      admittedLandingRoute,
      admittedLandingAdmission,
      admittedLandingClearRevision,
      false,
    )
      ? admittedLandingRoute
      : safeNeutralRestoredRoute();
    pendingRestoredRoute = null;
    pendingNeutralRestoredRoute = null;
    pendingRestoredDraftProof = null;
    return route;
  }
  const proof = pendingRestoredDraftProof;
  const route =
    proof === null ||
    landingRouteProofCurrent(
      pendingRestoredRoute,
      proof.admission,
      proof.clearRevision,
      true,
    )
      ? pendingRestoredRoute
      : safeNeutralRestoredRoute();
  pendingRestoredRoute = null;
  pendingNeutralRestoredRoute = null;
  pendingRestoredDraftProof = null;
  return route;
}

function landingRouteProofCurrent(
  route: string | null,
  admission: number | null,
  clearRevision: number,
  allowPending: boolean,
): boolean {
  const ref = routeRef(routePath(route));
  return (
    ref?.kind === "draft" &&
    admission !== null &&
    agreedDesktopLandingAdmission(appliedLandingAdmission) === admission &&
    currentDesktopClearRevision() === clearRevision &&
    (tabSourceRefs().some(
      (source) => source.kind === "draft" && source.id === ref.id,
    ) ||
      (allowPending &&
        appliedPendingLandingDraft?.id === ref.id &&
        appliedPendingLandingDraft.admission === admission &&
        appliedPendingLandingDraft.clearRevision === clearRevision))
  );
}

function safeNeutralRestoredRoute(): string | null {
  const fallback = pendingNeutralRestoredRoute;
  return isValidNeutralRoute(fallback, currentLayout()) ? fallback : null;
}

function isValidNeutralRoute(
  route: string | null,
  layout: PersistedTabStripLayout,
): boolean {
  if (route === null) return false;
  const ref = routeRef(routePath(route));
  return (
    ref?.kind !== "draft" &&
    (ref === null ||
      (refIsInLayout(layout, ref) && routeMatchesHydratedRef(route, ref)))
  );
}

export function installDesktopTabsPersistence(
  bridge: DesktopTabsPersistenceBridge,
  initialRevision: number,
): void {
  activeController?.dispose();
  activeController = createDesktopTabsPersistenceController(
    bridge,
    initialRevision,
  );
}

export function clearDesktopTabsPersistence(): void {
  activeController?.dispose();
  activeController = null;
  pendingRestoredRoute = null;
  pendingNeutralRestoredRoute = null;
  pendingRestoredDraftProof = null;
  landingRouteState = "unobserved";
  admittedLandingRoute = null;
  admittedLandingAdmission = null;
  admittedLandingClearRevision = 0;
  appliedLandingAdmission = null;
  accountScopedLanding = false;
  appliedPendingLandingDraft = null;
  startupNavigation = false;
  startupNavigationId = 0;
  startupNeutralNavigation = null;
}

export function updateDesktopTabsActiveRoute(route: string): void {
  activeController?.setActiveRoute(route);
}

export function flushDesktopTabsPersistence(): Promise<DesktopPerWindowStateUpdateAcknowledgement> {
  if (activeController === null) {
    return Promise.reject(
      new Error("Desktop tab persistence is unavailable for this window"),
    );
  }
  return activeController.flush();
}

/**
 * True only when a controller is installed AND currently holds an
 * unflushed, debounced write - i.e. exactly the condition under which a
 * `flushDesktopTabsPersistence()` rejection reflects a genuine write
 * failure (the update IPC rejecting, an unrecognizable acknowledgement, or
 * a stale revision) rather than "there was nothing to wait on." Callers
 * that only care about racing a specific mutation through to durability
 * (e.g. the move barrier) should skip the flush/abort dance entirely
 * when this is false: an absent controller, or one with nothing pending,
 * has nothing that could echo a stale snapshot back over that mutation.
 */
export function hasPendingDesktopTabsWrite(): boolean {
  return activeController?.hasPending() ?? false;
}

/**
 * Best-effort lifecycle drain. Unlike the move barrier above, an absent
 * controller means this renderer never negotiated tabs authority, so teardown
 * has nothing to wait for. A live controller still exposes its real failure to
 * the caller after it has drained its pending debounce.
 */
export function drainDesktopTabsPersistence(): Promise<void> {
  if (activeController === null) return Promise.resolve();
  return activeController.flush().then(() => undefined);
}

export function shouldApplyDesktopTabsSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): boolean {
  return activeController?.canApplySnapshot(snapshot) ?? false;
}

/** Records a main snapshot only after the renderer has actually applied it. */
export function commitAppliedDesktopTabsSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): void {
  activeController?.commitAppliedSnapshot(snapshot);
}

function createDesktopTabsPersistenceController(
  bridge: DesktopTabsPersistenceBridge,
  initialRevision: number,
): DesktopTabsPersistenceController {
  let activeRoute: string | null = null;
  let latestSequence = 0;
  let acknowledgedSequence = 0;
  // One floor spans negotiated handshake revisions, durable local write acks,
  // and main snapshots actually applied to the local layout. The public move
  // barrier only accepts an acknowledgement strictly above this floor.
  let revisionFloor = initialRevision;
  let pending: {
    readonly sequence: number;
    readonly projection: DesktopJsonValue;
    readonly route: string | null;
    readonly landingAdmission: number | null;
  } | null = null;
  // The layout moved past the queued offer and the route has not caught up.
  let superseded = false;
  let timer: Parameters<typeof clearTimeout>[0] | null = null;
  let disposed = false;
  let failed = false;
  let writeChain: Promise<DesktopPerWindowStateUpdateAcknowledgement | null> =
    Promise.resolve(null);

  const clearTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const supersede = (): void => {
    if (pending === null) return;
    pending = null;
    superseded = true;
    clearTimer();
  };

  let declined = false;
  const schedule = (): void => {
    if (disposed || failed) return;
    const landingAdmission = agreedDesktopLandingAdmission(
      appliedLandingAdmission,
    );
    // A new account can already be installed while the strip still shows the old one.
    if (
      (accountScopedLanding || desktopWriteAdmission() !== null) &&
      (landingAdmission === null ||
        landingAdmission !== appliedLandingAdmission)
    ) {
      declined = true;
      return;
    }
    declined = false;
    if (!isProjectionCoherent(activeRoute, currentLayout())) {
      supersede();
      return;
    }
    const layout = withoutSampleWorkspace(currentLayout(), isHomeTabEnabled());
    const activeItem = layout.items.find(
      (item) => item.id === layout.activeItemId,
    );
    const backing =
      activeItem === undefined ? null : routeBackingRef(activeItem);
    let route = activeRoute;
    if (routePath(activeRoute) === "/sample-workspace") {
      route = backing === null ? "/" : routeForRef(layout, backing);
      if (layoutHomeIsActive(layout)) route = "/home";
    }
    if (!isProjectionCoherent(route, layout)) {
      supersede();
      return;
    }
    superseded = false;
    latestSequence += 1;
    pending = {
      sequence: latestSequence,
      projection: desktopLayoutJson(layout),
      route,
      landingAdmission,
    };
    clearTimer();
    timer = setTimeout(() => {
      void flush().catch(() => undefined);
    }, DEBOUNCE_MS);
  };

  const flush = (): Promise<DesktopPerWindowStateUpdateAcknowledgement> => {
    clearTimer();
    if (disposed) {
      return Promise.reject(
        new Error("Desktop tab persistence controller was disposed"),
      );
    }
    if (failed) {
      return Promise.reject(
        new Error("Desktop tab persistence is disabled after a failed write"),
      );
    }
    const offer = pending;
    if (offer === null && superseded) {
      return Promise.reject(
        new Error("The desktop tab layout and route do not agree yet"),
      );
    }
    if (offer === null) {
      return writeChain.then((acknowledgement) => {
        if (acknowledgement === null) {
          throw new Error("No durable desktop tab projection is available");
        }
        return acknowledgement;
      });
    }
    pending = null;
    const { sequence, projection, route, landingAdmission } = offer;
    let rejectedByAdmission = false;
    const write = writeChain
      .catch(() => null)
      .then(async () => {
        // Capture the floor before awaiting the write so a newer snapshot
        // applied while main waits on its write batch does not look stale.
        const floor = revisionFloor;
        const acknowledgement = await bridge.perWindowState.update({
          tabStripLayout: projection,
          activeRoute: route,
          ...(landingAdmission === null
            ? {}
            : { landingAdmissionId: landingAdmission }),
        });
        if (acknowledgement?.landingRejected === true) {
          rejectedByAdmission = true;
        }
        if (!isAcknowledgement(acknowledgement)) {
          throw new Error(
            "Desktop did not acknowledge a durable tab projection",
          );
        }
        // Main can durably acknowledge an unchanged projection at the same revision.
        if (acknowledgement.revision < floor) {
          throw new Error(
            "Desktop acknowledged a stale tab projection revision",
          );
        }
        revisionFloor = Math.max(revisionFloor, acknowledgement.revision);
        acknowledgedSequence = Math.max(acknowledgedSequence, sequence);
        return acknowledgement;
      });
    writeChain = write;
    return write.catch((error: unknown) => {
      const admissionStillActive =
        landingAdmission ===
          agreedDesktopLandingAdmission(appliedLandingAdmission) &&
        (landingAdmission === null ||
          landingAdmission === appliedLandingAdmission);
      if (!rejectedByAdmission && admissionStillActive) {
        failed = true;
        clearTimer();
        configureDesktopTabsAuthority(false);
      } else {
        acknowledgedSequence = Math.max(acknowledgedSequence, sequence);
        if (pending === null) {
          if (rejectedByAdmission && admissionStillActive) declined = true;
          else schedule();
        }
      }
      throw error;
    });
  };

  const offerDeclinedWrite = (): void => {
    if (declined) schedule();
  };
  const unsubscribeInstall = subscribeAccountPreferences(offerDeclinedWrite);
  const unsubscribe = useTabsStore.subscribe((state, previous) => {
    if (
      state.items !== previous.items ||
      state.activeItemId !== previous.activeItemId ||
      state.activationHistory !== previous.activationHistory ||
      state.systemTabs !== previous.systemTabs
    ) {
      schedule();
    }
  });

  return {
    setActiveRoute: (route) => {
      if (!isAppRelativeRoute(route)) return;
      activeRoute = route;
      schedule();
    },
    flush,
    canApplySnapshot: (snapshot) =>
      (snapshot.revision ?? 0) > revisionFloor &&
      latestSequence === acknowledgedSequence,
    commitAppliedSnapshot: (snapshot) => {
      const revision = snapshot.revision ?? 0;
      if (revision <= revisionFloor) return;
      revisionFloor = revision;
    },
    hasPending: () => pending !== null || superseded,
    offerDeclinedWrite,
    dispose: () => {
      disposed = true;
      clearTimer();
      unsubscribe();
      unsubscribeInstall();
    },
  };
}

function hasPersistedV2Layout(
  value: DesktopJsonValue | null | undefined,
): boolean {
  return (
    isRecord(value) &&
    ((Array.isArray(value.items) && isRecord(value.systemTabs)) ||
      Array.isArray(value.stripOrder))
  );
}

function isProjectionCoherent(
  route: string | null,
  layout: PersistedTabStripLayout,
): boolean {
  if (route === null) return false;
  // Home holds the selection with no item and no ref, so every ref-backed
  // check below would call it incoherent - and an incoherent projection is
  // never scheduled, which would silently stop persisting layout changes for
  // as long as Home is the surface on screen.
  if (layoutHomeIsActive(layout)) return isHomePath(routePath(route) ?? "");
  const ref = routeRef(routePath(route));
  if (ref === null)
    return layout.items.length === 0 && routePath(route) === "/";
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  const backing = active === undefined ? null : routeBackingRef(active);
  return (
    backing !== null &&
    refKey(backing) === refKey(ref) &&
    refIsInLayout(layout, ref) &&
    routeMatchesHydratedRef(route, ref)
  );
}

function isAcknowledgement(
  value: DesktopPerWindowStateUpdateAcknowledgement | void,
): value is DesktopPerWindowStateUpdateAcknowledgement {
  return (
    value !== undefined &&
    value.landingRejected !== true &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    isDesktopTabsCapabilitySupported(value.capabilities)
  );
}

function currentLayout(): PersistedTabStripLayout {
  const state = useTabsStore.getState();
  return {
    version: 2,
    items: state.items,
    activeItemId: state.activeItemId,
    systemTabs: state.systemTabs,
    activationHistory: state.activationHistory,
  };
}

/** The side that backs the route once drafts leave a split: a side still showing a tab. */
function neutralRouteBackingSide(
  current: SplitSideName,
  left: SplitSide,
  right: SplitSide,
): SplitSideName {
  const backing = current === "left" ? left : right;
  if (backing.kind === "tab") return current;
  if (left.kind === "tab") return "left";
  if (right.kind === "tab") return "right";
  return current;
}

function neutralDesktopLayout(
  layout: PersistedTabStripLayout,
): PersistedTabStripLayout {
  const neutralSide = (side: SplitSide): SplitSide =>
    (side.kind === "tab" && side.ref.kind === "draft") ||
    (side.kind === "unavailable" && side.previousRef.kind === "draft")
      ? { kind: "empty" }
      : side;
  const items: StripItem[] = layout.items.flatMap((item): StripItem[] => {
    if (item.kind === "tab") {
      if (item.ref.kind === "draft") return [];
      if (item.sampleReturnItemId?.startsWith("tab:draft:") === true) {
        const { sampleReturnItemId: _returnId, ...neutral } = item;
        return [neutral];
      }
      return [item];
    }
    const left = neutralSide(item.left);
    const right = neutralSide(item.right);
    if (left.kind === "empty" && right.kind === "empty") return [];
    return [
      {
        ...item,
        left,
        right,
        routeBackingSide: neutralRouteBackingSide(
          item.routeBackingSide,
          left,
          right,
        ),
      },
    ];
  });
  return sanitizeDesktopLayout({
    ...layout,
    items,
    ...(layout.activationHistory === undefined
      ? {}
      : {
          activationHistory: layout.activationHistory.filter(
            (ref) => ref.kind !== "draft",
          ),
        }),
  });
}

function sanitizeDesktopLayout(
  persisted: PersistedTabStripLayout,
): PersistedTabStripLayout {
  const sourceKeys = new Set(tabSourceRefs().map(refKey));
  const missing = flattenLayoutRefs(persisted).filter(
    (ref) => isSourceBackedTabKind(ref.kind) && !sourceKeys.has(refKey(ref)),
  );
  const withoutMissing = missing.reduce(removeMissingRef, persisted);
  const repaired = repairLayout(withoutMissing, isRegisteredTabKind);
  // Same distinction `committedLayout` draws: a null active id is a snapshot
  // that never carried one for `repairLayout`, and a snapshot that was sitting
  // on Home for us.
  return layoutHomeIsActive(withoutMissing)
    ? { ...repaired, activeItemId: null }
    : repaired;
}

function removeMissingRef(
  layout: PersistedTabStripLayout,
  ref: TabRef,
): PersistedTabStripLayout {
  const item = findStripItemForRef(layout, ref);
  if (item === null) return layout;
  const items = layout.items.flatMap<StripItem>((candidate) => {
    if (candidate.id !== item.id) return [candidate];
    if (candidate.kind === "tab") return [];
    const survivor =
      [candidate.left, candidate.right]
        .filter(
          (side): side is Extract<SplitSide, { readonly kind: "tab" }> =>
            side.kind === "tab",
        )
        .map((side) => side.ref)
        .find((candidateRef) => refKey(candidateRef) !== refKey(ref)) ?? null;
    return survivor === null
      ? []
      : [{ kind: "tab", id: tabItemId(survivor), ref: survivor }];
  });
  return {
    ...layout,
    items,
    activeItemId: survivingActiveItemId(layout, items),
  };
}

/**
 * The active item after a removal. Home keeps its null selection - it names no
 * item, so the membership test below would read it as a stale id and hand the
 * selection to whichever task tab happens to sit first.
 */
function survivingActiveItemId(
  layout: PersistedTabStripLayout,
  items: ReadonlyArray<StripItem>,
): string | null {
  if (layoutHomeIsActive(layout)) return null;
  if (items.some((candidate) => candidate.id === layout.activeItemId)) {
    return layout.activeItemId;
  }
  return items.at(0)?.id ?? null;
}

function legacyDesktopLayout(
  snapshot: DesktopPerWindowSnapshot,
  historyRoute: string | null,
): PersistedTabStripLayout {
  const systemTabs = legacySystemTabs(historyRoute);
  const layout = tabSourceRefs().reduce(createLayoutItem, {
    ...emptyTabStripLayout(),
    systemTabs,
  });
  const activeRef = legacyActiveRef(snapshot, historyRoute, systemTabs);
  return activeRef === null ? layout : focusLayoutRef(layout, activeRef);
}

function legacySystemTabs(
  route: string | null,
): PersistedTabStripLayout["systemTabs"] {
  if (routePath(route) === "/epics" || routePath(route) === "/epics/") {
    return {
      ...emptySystemTabs(),
      history: systemTab("history", "History", "/epics"),
    };
  }
  if (isSettingsRoutePath(routePath(route))) {
    return {
      ...emptySystemTabs(),
      settings: systemTab(
        "settings",
        "Settings",
        routePath(route) ?? "/settings",
      ),
    };
  }
  return emptySystemTabs();
}

function systemTab(
  kind: "history" | "settings",
  name: string,
  lastPath: string,
): SystemTab {
  return { id: kind, kind, name, lastPath };
}

function legacyActiveRef(
  snapshot: DesktopPerWindowSnapshot,
  historyRoute: string | null,
  systemTabs: PersistedTabStripLayout["systemTabs"],
): TabRef | null {
  const restoredRef = routeRef(routePath(historyRoute));
  if (restoredRef !== null && refIsRestorable(restoredRef, systemTabs)) {
    return restoredRef;
  }
  if (
    snapshot.activeTabId !== null &&
    tabSourceRefs().some(
      (ref) => ref.kind === "epic" && ref.id === snapshot.activeTabId,
    )
  ) {
    return { kind: "epic", id: snapshot.activeTabId };
  }
  if (
    snapshot.activeLandingDraftId !== null &&
    tabSourceRefs().some(
      (ref) => ref.kind === "draft" && ref.id === snapshot.activeLandingDraftId,
    )
  ) {
    return { kind: "draft", id: snapshot.activeLandingDraftId };
  }
  return null;
}

function restoreRoute(
  layout: PersistedTabStripLayout,
  activeRoute: string | null,
): string {
  // Ahead of the persisted route: Home names no item and no ref, so none of the
  // lookups below can recover it, and a snapshot left on Home would restore
  // onto whichever task tab happens to sit first in the strip.
  if (layoutHomeIsActive(layout)) return homeRoutePath();
  const active = activeRoute === null ? null : routeRef(routePath(activeRoute));
  if (
    active !== null &&
    activeRoute !== null &&
    refIsInLayout(layout, active) &&
    routeMatchesHydratedRef(activeRoute, active)
  ) {
    return activeRoute;
  }
  const activeItem = layout.items.find(
    (item) => item.id === layout.activeItemId,
  );
  const backing = activeItem === undefined ? null : routeBackingRef(activeItem);
  if (backing !== null && refIsInLayout(layout, backing))
    return routeForRef(layout, backing);
  if (activeItem?.kind === "tab" && refIsInLayout(layout, activeItem.ref)) {
    return routeForRef(layout, activeItem.ref);
  }
  const nearest = layout.items
    .flatMap((item) =>
      item.kind === "tab" ? [item.ref] : [routeBackingRef(item)],
    )
    .find((ref): ref is TabRef => ref !== null && refIsInLayout(layout, ref));
  return nearest === undefined ? "/" : routeForRef(layout, nearest);
}

function refIsInLayout(layout: PersistedTabStripLayout, ref: TabRef): boolean {
  return findStripItemForRef(layout, ref) !== null;
}

function refIsRestorable(
  ref: TabRef,
  systemTabs: PersistedTabStripLayout["systemTabs"],
): boolean {
  if (ref.kind === "sample-workspace") return false;
  if (ref.kind === "history" || ref.kind === "settings") {
    return systemTabs[ref.kind] !== null;
  }
  return tabSourceRefs().some((source) => refKey(source) === refKey(ref));
}

function routeBackingRef(item: StripItem): TabRef | null {
  if (item.kind === "tab") return item.ref;
  const side: SplitSide =
    item.routeBackingSide === "left" ? item.left : item.right;
  return side.kind === "tab" ? side.ref : null;
}

function routeForRef(layout: PersistedTabStripLayout, ref: TabRef): string {
  if (ref.kind === "sample-workspace") return "/";
  if (ref.kind === "epic") {
    const tab = useEpicCanvasStore.getState().tabsById[ref.id];
    return tab === undefined
      ? "/"
      : `/epics/${encodeURIComponent(tab.epicId)}/${encodeURIComponent(tab.tabId)}`;
  }
  if (ref.kind === "draft") return `/draft/${encodeURIComponent(ref.id)}`;
  // A `home` ref never reaches here: it is not a layout ref (`validRef` refuses
  // one) and not a source ref, so nothing this module walks can produce it.
  if (ref.kind === "home") return "/";
  const lastPath = layout.systemTabs[ref.kind]?.lastPath ?? null;
  if (
    lastPath !== null &&
    (ref.kind === "history"
      ? isHistoryRoutePath(routePath(lastPath))
      : isSettingsRoutePath(routePath(lastPath)))
  ) {
    return lastPath;
  }
  return ref.kind === "history" ? "/epics" : "/settings";
}

function routeRef(route: string | null): TabRef | null {
  if (route === null) return null;
  const pathname = routePath(route);
  if (pathname === "/sample-workspace")
    return { kind: "sample-workspace", id: "sample-workspace" };
  if (pathname === "/epics" || pathname === "/epics/") {
    return { kind: "history", id: "history" };
  }
  if (isSettingsRoutePath(pathname)) {
    return { kind: "settings", id: "settings" };
  }
  const epicMatch = pathname?.match(/^\/epics\/([^/]+)\/([^/]+)\/?$/);
  if (epicMatch !== null && epicMatch !== undefined) {
    const tabId = decodeRouteSegment(epicMatch[2]);
    return tabId === null ? null : { kind: "epic", id: tabId };
  }
  const draftId = pathname === null ? null : readDraftIdFromPath(pathname);
  return draftId === null ? null : { kind: "draft", id: draftId };
}

function routeMatchesHydratedRef(route: string, ref: TabRef): boolean {
  const pathname = routePath(route);
  if (pathname === null) return false;
  if (ref.kind === "epic") {
    const match = pathname.match(/^\/epics\/([^/]+)\/([^/]+)\/?$/);
    if (match === null) return false;
    const epicId = decodeRouteSegment(match[1]);
    const tabId = decodeRouteSegment(match[2]);
    const tab = useEpicCanvasStore.getState().tabsById[ref.id];
    return tab !== undefined && tabId === ref.id && epicId === tab.epicId;
  }
  if (ref.kind === "sample-workspace") return pathname === "/sample-workspace";
  if (ref.kind === "draft")
    return pathname === `/draft/${encodeURIComponent(ref.id)}`;
  if (ref.kind === "history")
    return pathname === "/epics" || pathname === "/epics/";
  return isSettingsRoutePath(pathname);
}

function decodeRouteSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function routePath(route: string | null): string | null {
  if (route === null || !isAppRelativeRoute(route)) return null;
  const query = route.search(/[?#]/);
  return query === -1 ? route : route.slice(0, query);
}

function isHistoryRoutePath(pathname: string | null): boolean {
  return pathname === "/epics" || pathname === "/epics/";
}

function isSettingsRoutePath(pathname: string | null): boolean {
  if (pathname === "/settings" || pathname === "/settings/") return true;
  if (pathname === null || !pathname.startsWith("/settings/")) return false;
  return SETTINGS_PATHS.has(pathname.slice("/settings/".length));
}

function isAppRelativeRoute(route: string): boolean {
  return route.startsWith("/") && !route.startsWith("//");
}

function isRecord(value: DesktopJsonValue | null | undefined): value is {
  readonly [key: string]: DesktopJsonValue;
} {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function refKey(ref: TabRef): string {
  return `${ref.kind}:${ref.id}`;
}

function desktopLayoutJson(layout: PersistedTabStripLayout): DesktopJsonValue {
  return {
    version: 2,
    items: layout.items.map(desktopStripItemJson),
    activeItemId: layout.activeItemId,
    activationHistory: (layout.activationHistory ?? []).map(desktopRefJson),
    systemTabs: {
      history: desktopSystemTabJson(layout.systemTabs.history),
      settings: desktopSystemTabJson(layout.systemTabs.settings),
    },
  };
}

function desktopStripItemJson(item: StripItem): DesktopJsonValue {
  if (item.kind === "tab") {
    return { kind: "tab", id: item.id, ref: desktopRefJson(item.ref) };
  }
  return {
    kind: "split",
    id: item.id,
    left: desktopSideJson(item.left),
    right: desktopSideJson(item.right),
    focusedSide: item.focusedSide,
    routeBackingSide: item.routeBackingSide,
    leftRatio: item.leftRatio,
  };
}

function desktopSideJson(side: SplitSide): DesktopJsonValue {
  if (side.kind === "empty") return { kind: "empty" };
  if (side.kind === "tab")
    return { kind: "tab", ref: desktopRefJson(side.ref) };
  return {
    kind: "unavailable",
    previousRef: desktopRefJson(side.previousRef),
    label: side.label,
  };
}

function desktopRefJson(ref: TabRef): DesktopJsonValue {
  return { kind: ref.kind, id: ref.id };
}

function desktopSystemTabJson(tab: SystemTab | null): DesktopJsonValue {
  if (tab === null) return null;
  const json = {
    id: tab.id,
    kind: tab.kind,
    name: tab.name,
    lastPath: tab.lastPath,
  };
  return tab.openedAsTab === true ? { ...json, openedAsTab: true } : json;
}
