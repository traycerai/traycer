import { isHomeTabEnabled } from "@/stores/layout/layout-store";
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
  focusLayoutRef,
  repairLayout,
  tabItemId,
  type PersistedTabStripLayout,
  type SplitSide,
  type StripItem,
} from "@/stores/tabs/layout";
import {
  discardLegacyTabsSourceActiveSelection,
  layoutHomeIsActive,
  migrateTabsPersistedState,
  setTabsLocalPersistenceEnabled,
  useTabsStore,
} from "@/stores/tabs/store";
import { isRegisteredTabKind } from "@/stores/tabs/tab-kind-policy";
import { homeRoutePath, isHomePath } from "@/stores/tabs/kinds/home";
import { SETTINGS_PATHS } from "@/stores/tabs/settings-paths";
import { setTabSplitCompatibility } from "@/stores/tabs/tab-split-compatibility";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  isSourceBackedTabKind,
  tabSourceRefs,
} from "@/stores/tabs/source-refs";
import type { SystemTab, TabRef } from "@/stores/tabs/types";
import { isTracyPath, readDraftIdFromPath, tracyPathname } from "@/lib/routes";
import {
  desktopLandingDraftPresentation,
  desktopLandingSends,
} from "@/lib/persist/landing-sends-port";
import { useTracySurfaceStore } from "@/stores/bots/tracy-surface-store";
import {
  parseTabCustomizations,
  parseTabGroups,
} from "@/stores/tabs/tab-groups";
import { TRACY_TAB_REF } from "@/stores/tabs/kinds/tracy";

const DEBOUNCE_MS = 100;

interface DesktopTabsPersistenceController {
  setActiveRoute(route: string): void;
  flush(): Promise<DesktopPerWindowStateUpdateAcknowledgement>;
  canApplySnapshot(snapshot: DesktopPerWindowSnapshot): boolean;
  commitAppliedSnapshot(snapshot: DesktopPerWindowSnapshot): void;
  applyOrganizationLayout(snapshot: DesktopPerWindowSnapshot): void;
  hasPending(): boolean;
  dispose(): void;
}

type DesktopTabsPersistenceBridge = Pick<
  DesktopWindowsBridge,
  "perWindowState"
>;

interface DesktopTabsHydration {
  readonly route: string;
  readonly revision: number;
}

let activeController: DesktopTabsPersistenceController | null = null;
let pendingRestoredRoute: string | null = null;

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
  const savedRef = routeRef(routePath(snapshot.activeRoute ?? null));
  if (
    savedRef?.kind === "draft" &&
    savedRef.id === snapshot.activeLandingDraftId &&
    (layoutHomeIsActive(layout) || !refIsInLayout(layout, savedRef)) &&
    tabSourceRefs().some(
      (ref) => ref.kind === "draft" && ref.id === savedRef.id,
    )
  ) {
    layout = focusLayoutRef(createLayoutItem(layout, savedRef), savedRef);
  }
  tabCommandCoordinator.restoreHydratedLayout(layout);
  const heldDraftId = heldDesktopDraftId(snapshot, savedRef);
  const restoredRoute =
    heldDraftId === undefined
      ? restoreRoute(layout, snapshot.activeRoute ?? null)
      : `/draft/${encodeURIComponent(heldDraftId)}`;
  pendingRestoredRoute = restoredRoute;
  return { route: restoredRoute, revision: snapshot.revision ?? 0 };
}

function heldDesktopDraftId(
  snapshot: DesktopPerWindowSnapshot,
  savedRef: TabRef | null,
): string | undefined {
  if (snapshot.pendingLandingDraftId !== undefined)
    return snapshot.pendingLandingDraftId;
  if (
    savedRef?.kind === "draft" &&
    savedRef.id === snapshot.activeLandingDraftId &&
    desktopLandingSends() &&
    desktopLandingDraftPresentation(savedRef.id, undefined) === "unavailable"
  )
    return savedRef.id;
  return undefined;
}

export function consumeDesktopRestoredRoute(): string | null {
  const route = pendingRestoredRoute;
  pendingRestoredRoute = null;
  return route;
}

export function applyDesktopOrganizationLayout(
  snapshot: DesktopPerWindowSnapshot,
): void {
  activeController?.applyOrganizationLayout(snapshot);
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
  let organizationLayoutRevision = 0;
  let latestSequence = 0;
  let acknowledgedSequence = 0;
  // One floor spans negotiated handshake revisions, durable local write acks,
  // and main snapshots actually applied to the local layout. The public move
  // barrier only accepts an acknowledgement strictly above this floor.
  let revisionFloor = initialRevision;
  let pending = false;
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

  const schedule = (): void => {
    if (
      disposed ||
      failed ||
      !isProjectionCoherent(activeRoute, currentLayout())
    ) {
      return;
    }
    pending = true;
    latestSequence += 1;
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
    if (!pending) {
      return writeChain.then((acknowledgement) => {
        if (acknowledgement === null) {
          throw new Error("No durable desktop tab projection is available");
        }
        return acknowledgement;
      });
    }
    pending = false;
    const sequence = latestSequence;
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
      return Promise.reject(
        new Error("Desktop tab projection lost route/layout coherence"),
      );
    }
    const projection = desktopLayoutJson(layout);
    const organizationRevision = organizationLayoutRevision;
    const write = writeChain
      .catch(() => null)
      .then(async () => {
        const acknowledgement = await bridge.perWindowState.update({
          tabStripLayout: projection,
          activeRoute: route,
          ...(organizationRevision === 0
            ? {}
            : { organizationLayoutRevision: organizationRevision }),
        });
        if (!isAcknowledgement(acknowledgement)) {
          throw new Error(
            "Desktop did not acknowledge a durable tab projection",
          );
        }
        // Main can durably acknowledge an unchanged projection at the same revision.
        if (acknowledgement.revision < revisionFloor) {
          throw new Error(
            "Desktop acknowledged a stale tab projection revision",
          );
        }
        revisionFloor = acknowledgement.revision;
        acknowledgedSequence = Math.max(acknowledgedSequence, sequence);
        return acknowledgement;
      });
    writeChain = write;
    return write.catch((error: unknown) => {
      failed = true;
      clearTimer();
      configureDesktopTabsAuthority(false);
      throw error;
    });
  };

  const unsubscribe = useTabsStore.subscribe((state, previous) => {
    if (
      state.items !== previous.items ||
      state.activeItemId !== previous.activeItemId ||
      state.activationHistory !== previous.activationHistory ||
      state.customizations !== previous.customizations ||
      state.groups !== previous.groups ||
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
      (snapshot.organizationLayoutRevision ?? 0) >=
        organizationLayoutRevision &&
      latestSequence === acknowledgedSequence,
    applyOrganizationLayout: (snapshot) => {
      const revision = snapshot.organizationLayoutRevision ?? 0;
      if (revision <= organizationLayoutRevision) return;
      organizationLayoutRevision = revision;
      const layout = snapshot.tabStripLayout;
      const organizations = isRecord(layout) ? layout : {};
      useTabsStore.setState((state) => ({
        groups: reconcileOrganizationRows(
          state.groups,
          parseTabGroups(organizations.groups),
        ),
        customizations: reconcileOrganizationRows(
          state.customizations,
          parseTabCustomizations(organizations.customizations),
        ),
      }));
    },
    commitAppliedSnapshot: (snapshot) => {
      const revision = snapshot.revision ?? 0;
      if (revision <= revisionFloor) return;
      revisionFloor = revision;
      organizationLayoutRevision = Math.max(
        organizationLayoutRevision,
        snapshot.organizationLayoutRevision ?? 0,
      );
    },
    hasPending: () => pending,
    dispose: () => {
      disposed = true;
      clearTimer();
      unsubscribe();
    },
  };
}

function reconcileOrganizationRows<
  T extends { readonly organizationOwnerId?: string | null },
>(
  current: Readonly<Record<string, T>> | undefined,
  saved: Readonly<Record<string, T>>,
): Readonly<Record<string, T>> {
  return Object.fromEntries([
    ...Object.entries(current ?? {}).filter(
      ([, row]) => typeof row.organizationOwnerId !== "string",
    ),
    ...Object.entries(saved).filter(
      ([, row]) => typeof row.organizationOwnerId === "string",
    ),
  ]);
}

function hasPersistedV2Layout(
  value: DesktopJsonValue | null | undefined,
): boolean {
  return (
    isRecord(value) &&
    value.version === 2 &&
    Array.isArray(value.items) &&
    isRecord(value.systemTabs)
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
    customizations: state.customizations,
    groups: state.groups,
  };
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
  if (ref.kind === "tracy") {
    return tracyPathname(useTracySurfaceStore.getState().botId);
  }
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
  if (pathname !== null && isTracyPath(pathname)) return TRACY_TAB_REF;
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
  if (ref.kind === "tracy") return isTracyPath(pathname);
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
    customizations: Object.fromEntries(
      Object.entries(layout.customizations ?? {}).map(([key, value]) => [
        key,
        { ...value },
      ]),
    ),
    groups: Object.fromEntries(
      Object.entries(layout.groups ?? {}).map(([key, value]) => [
        key,
        { ...value },
      ]),
    ),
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
  return tab === null
    ? null
    : { id: tab.id, kind: tab.kind, name: tab.name, lastPath: tab.lastPath };
}
