import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  desktopSavedTabsPending,
  subscribeDesktopLandingAdmission,
} from "@/stores/tabs/desktop-landing-admission";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  bindStartupKeysToChat,
  rejectLocalStartupTarget,
  type StartupChatTile,
} from "@/lib/composer/startup-keys";
import { restoredChatTile } from "@/lib/composer/focused-chat-tile";
import { loggableDesktopStateIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  browserCanvasHydration,
  isBrowserCanvasHydrated,
  subscribeBrowserCanvasHydration,
} from "@/lib/tab-sync/browser-canvas-hydration";
import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import type {
  RestoredWindowChat,
  WindowsBridgeContextValue,
} from "@/providers/windows-bridge-context";
import { appLogger } from "@/lib/logger";
import {
  applyEpicCanvasDesktopProjection,
  reconcileLocalChatDrafts,
  setEpicCanvasDesktopProjectionBridge,
} from "@/stores/epics/canvas/store";
import {
  applyLandingDraftDesktopProjection,
  setLandingDraftDesktopProjectionBridge,
} from "@/stores/home/landing-draft-store";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  setDesktopEpicOwnershipBridge,
  setOwnershipAdmission,
} from "@/lib/windows/desktop-epic-ownership";
import { installCrossWindowEpicVisibility } from "@/lib/epics/cross-window-epic-visibility";
import { installDesktopWindowVisibility } from "@/lib/epics/desktop-window-visibility";
import { installDesktopBackgroundRendering } from "@/lib/browser-view/tiles/desktop-background-rendering";
import { resolveDesktopWindowsBridge } from "@/lib/windows/desktop-capabilities";
import {
  createDesktopPerWindowProjectionBridge,
  setActiveDesktopPerWindowProjectionBridge,
} from "@/lib/windows/per-window-projection-debounce";
import {
  clearDesktopTabsPersistence,
  captureDesktopPendingBind,
  commitAppliedDesktopTabsSnapshot,
  desktopRestoredRouteWaiting,
  desktopPendingBindHasLiveProof,
  desktopPendingBindStillCurrent,
  configureBrowserTabsPersistence,
  configureDesktopTabsAuthority,
  drainDesktopTabsPersistence,
  forgetDesktopPendingNeutralNavigation,
  forgetDesktopPendingNeutralNavigationOnAccountLoss,
  hydrateDesktopTabs,
  hydrateDesktopTabsDuringPendingBind,
  agreedDesktopLandingAdmission,
  installDesktopTabsPersistence,
  isDesktopTabsCapabilitySupported,
  observeDesktopLandingRoute,
  shouldApplyDesktopTabsSnapshot,
  type DesktopPendingBind,
  type DesktopTabsHydration,
} from "@/stores/tabs/desktop-tabs-persistence";
import { readPersistedCurrentRoute } from "@/lib/persistent-history";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import type {
  DesktopPerWindowSnapshot,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import {
  retryDesktopAccountLoad,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import type { TimerHandle } from "@traycer-clients/shared/host-transport/timer-handle";

/** Reads of an admitted account's snapshot, the first included, each wait doubling. */
const ADMISSION_REFRESH_ATTEMPTS = 4;
const ADMISSION_REFRESH_RETRY_MS = 250;

// One `app_opened` per renderer process, emitted when hydration settles (the
// earliest point this window knows whether it restored content). Secondary
// windows are separate renderer processes and count too; the `restored_tabs`
// flag plus PostHog sessions keep launch analyses honest enough without any
// cross-window coordination.
let appOpenedTracked = false;

function trackAppOpenedOnce(restoredTabs: boolean): void {
  if (appOpenedTracked) return;
  appOpenedTracked = true;
  Analytics.getInstance().track(AnalyticsEvent.AppOpened, {
    source: restoredTabs ? "restored_session" : "direct_ui",
    launch_reason: "normal",
    restored_tabs: restoredTabs,
  });
}

interface WindowsBridgeProviderProps {
  readonly children: ReactNode;
}

interface WindowsBridgeHydrationRequest {
  readonly bridge: DesktopWindowsBridge;
}

interface DesktopTabsVerification {
  readonly supported: boolean;
  readonly acknowledgedRevision: number | null;
}

interface DesktopSnapshotObservation {
  latest: DesktopPerWindowSnapshot | null;
  pendingBind: DesktopPendingBind | null;
}

// Module-level hydration gate. The tab-sync coordinator subscribes
// against the canvas / landing-draft stores at install time; without a
// gate, the per-window snapshot's async arrival would scramble the
// persisted strip order via filter-then-append. We hand the coordinator
// a one-shot promise here BEFORE it installs subscriptions so handlers
// stay suppressed until the first snapshot has been applied (or until
// the renderer confirms there is no desktop bridge to wait on).
let resolveHydrationPromise: (() => void) | null = null;
const hydrationPromise = new Promise<void>((resolve) => {
  resolveHydrationPromise = resolve;
});
installTabSyncCoordinator({ readyPromise: hydrationPromise });

let completedHydrationRequest: WindowsBridgeHydrationRequest | null = null;
const hydrationSubscribers = new Set<() => void>();

function subscribeWindowsBridgeHydration(listener: () => void): () => void {
  hydrationSubscribers.add(listener);
  return () => {
    hydrationSubscribers.delete(listener);
  };
}

function getCompletedHydrationRequest(): WindowsBridgeHydrationRequest | null {
  return completedHydrationRequest;
}

function completeWindowsBridgeHydration(
  request: WindowsBridgeHydrationRequest,
): void {
  if (completedHydrationRequest === request) return;
  completedHydrationRequest = request;
  for (const subscriber of hydrationSubscribers) {
    subscriber();
  }
}

function markHydrated(): void {
  if (resolveHydrationPromise === null) return;
  const resolve = resolveHydrationPromise;
  resolveHydrationPromise = null;
  resolve();
}

/**
 * Resolves the desktop windows bridge from the runner host and wires the
 * per-window projection (open epic tabs, landing drafts, ownership) to it.
 *
 * Auth-session cross-window projection used to live here too, but it has
 * moved into `WindowsBridgeAuthSessionBridge` - that component lives inside
 * `HostRuntimeProvider` where it can talk to `AuthService` directly
 * (`onSessionSnapshotChange` / `ingestProjectedSessionSnapshot`) instead of
 * reading and writing a raw bearer through `useAuthStore`. Host / runtime
 * consumers must NOT read the bearer here; the live runtime auth authority
 * is the `RequestContext` produced by `AuthService.getRequestContextProvider()`.
 */
export function WindowsBridgeProvider(
  props: WindowsBridgeProviderProps,
): ReactNode {
  const runnerHost = useRunnerHost();
  const bridge = useMemo(
    () => resolveDesktopWindowsBridge(runnerHost),
    [runnerHost],
  );
  const hydrationRequest = useMemo<WindowsBridgeHydrationRequest | null>(
    () => (bridge === null ? null : { bridge }),
    [bridge],
  );
  const completedRequest = useSyncExternalStore(
    subscribeWindowsBridgeHydration,
    getCompletedHydrationRequest,
    getCompletedHydrationRequest,
  );
  const browserHydrated = useSyncExternalStore(
    subscribeBrowserCanvasHydration,
    isBrowserCanvasHydrated,
    isBrowserCanvasHydrated,
  );
  const hasHydrated =
    hydrationRequest === null
      ? browserHydrated
      : completedRequest === hydrationRequest;
  // Two facts that arrive in either order: the chat in front comes with the
  // saved tasks, this computer's id from its own read.
  const [restoredTile, setRestoredTile] = useState<{
    readonly request: WindowsBridgeHydrationRequest;
    readonly tile: StartupChatTile;
  } | null>(null);
  const [knownLocalHost, setKnownLocalHost] = useState<{
    readonly request: WindowsBridgeHydrationRequest;
    readonly hostId: string | null;
  } | null>(null);

  useLayoutEffect(() => {
    if (bridge === null) return installMissingDesktopWindowsBridge();
    if (hydrationRequest === null) return;
    const uninstall = installDesktopWindowsBridge(
      bridge,
      hydrationRequest,
      (tile) => {
        setRestoredTile({ request: hydrationRequest, tile });
      },
    );
    let cancelled = false;
    // Ask while restoring tabs so a stopped host can still be identified.
    if (runnerHost.hasLocalHost)
      void runnerHost
        .getLastKnownLocalHostId()
        .then((hostId) => {
          if (cancelled) return;
          setKnownLocalHost({ request: hydrationRequest, hostId });
        })
        .catch(() => {
          if (!cancelled)
            setKnownLocalHost({ request: hydrationRequest, hostId: null });
        });
    return () => {
      cancelled = true;
      uninstall();
    };
  }, [bridge, hydrationRequest, runnerHost]);

  useLayoutEffect(() => {
    if (
      !hasHydrated ||
      !restoredTile ||
      restoredTile.request !== hydrationRequest
    )
      return;
    if (!runnerHost.hasLocalHost)
      rejectLocalStartupTarget(restoredTile.tile, null);
    else if (knownLocalHost?.request === hydrationRequest)
      rejectLocalStartupTarget(restoredTile.tile, knownLocalHost.hostId);
  }, [hasHydrated, restoredTile, hydrationRequest, knownLocalHost, runnerHost]);
  const restoredChat = useMemo<RestoredWindowChat | null>(
    () =>
      hasHydrated &&
      restoredTile?.request === hydrationRequest &&
      knownLocalHost?.request === hydrationRequest &&
      knownLocalHost.hostId !== null
        ? { tile: restoredTile.tile, localHostId: knownLocalHost.hostId }
        : null,
    [hasHydrated, hydrationRequest, knownLocalHost, restoredTile],
  );
  const value = useMemo<WindowsBridgeContextValue>(
    () => ({ bridge, hasHydrated, restoredChat }),
    [bridge, hasHydrated, restoredChat],
  );
  return (
    <WindowsBridgeContext.Provider value={value}>
      {props.children}
    </WindowsBridgeContext.Provider>
  );
}

function installMissingDesktopWindowsBridge(): () => void {
  clearDesktopWindowsBridge();
  configureBrowserTabsPersistence();
  // No desktop bridge here (web/browser path), so `installDesktopWindowsBridge`
  // below never runs and its `pagehide`/`beforeunload` flush never installs
  // either. File-edit drafts still need that flush independent of the bridge:
  // without it, a reload within the 100ms recovery debounce after typing loses
  // the draft (only in renderer memory, never reaching the IndexedDB journal).
  const flushFileEditRecovery = (): void => {
    void fileEditRuntimeRegistry.flushRecovery().catch(() => undefined);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushFileEditRecovery);
    window.addEventListener("beforeunload", flushFileEditRecovery);
  }
  // A browser still has an asynchronous auth-to-account-canvas handoff.
  // Opening reconciliation before that handoff prunes/reorders persisted tabs.
  void browserCanvasHydration.then(() => {
    trackAppOpenedOnce(false);
    markHydrated();
  });
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", flushFileEditRecovery);
      window.removeEventListener("beforeunload", flushFileEditRecovery);
    }
    clearDesktopWindowsBridge();
  };
}

/** The window can open before its account loads, including on /draft/new. */
function watchSavedTabs(retry: () => void): () => void {
  let timer: number | null = null;
  let notice: string | number | null = null;
  const clear = () => {
    if (timer !== null) window.clearTimeout(timer);
    if (notice !== null) toast.dismiss(notice);
    timer = null;
    notice = null;
  };
  const update = () => {
    if (
      !desktopSavedTabsPending() ||
      !admitsLocalPlane(useAuthStore.getState().status)
    ) {
      clear();
      return;
    }
    if (timer !== null || notice !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      notice = toast.warning("Still waiting for your saved tabs.", {
        description: "New tasks will open when your tabs are ready.",
        duration: Infinity,
        dismissible: false,
        action: (
          <Button
            size="sm"
            onClick={() => {
              if (notice === null) return;
              clear();
              retry();
              update();
            }}
          >
            Try again
          </Button>
        ),
      });
    }, 3_000);
  };
  const stopTabs = subscribeDesktopLandingAdmission(update);
  const stopAuth = useAuthStore.subscribe(update);
  return () => {
    stopTabs();
    stopAuth();
    clear();
  };
}

function installDesktopWindowsBridge(
  bridge: DesktopWindowsBridge,
  hydrationRequest: WindowsBridgeHydrationRequest,
  onRestoredChat: (tile: StartupChatTile) => void,
): () => void {
  const lifecycle = { cancelled: false };
  let tabsCompatible = false;
  const projectionBridge = createDesktopPerWindowProjectionBridge(
    bridge.perWindowState,
  );
  // On document teardown (reload / navigation / a window close that does NOT
  // route through the quit intercept). Every projected change already left
  // the renderer at the end of the task that made it; an unload handler
  // cannot await, so this only sends this task's patch and resends what main
  // has not acknowledged. The quit path awaits the same flush.
  const flushProjection = (): void => {
    void projectionBridge.flush().catch(() => undefined);
    void drainDesktopTabsPersistence().catch(() => undefined);
    void fileEditRuntimeRegistry.flushRecovery().catch(() => undefined);
  };
  // Renderer parking's cross-window arm (plan C, C6). Installed beside the
  // ownership bridge because it has the same lifetime and the same degradation
  // story, and torn down in this effect's cleanup rather than in
  // `clearDesktopWindowsBridge` - that helper also runs on the NO-bridge path,
  // where nothing was installed to undo.
  //
  // The window-level input FIRST: the cross-window install reports this
  // window's claim synchronously, and that report reads the document gate.
  const uninstallDesktopWindowVisibility =
    installDesktopWindowVisibility(bridge);
  const uninstallDesktopBackgroundRendering =
    installDesktopBackgroundRendering(bridge);
  const uninstallCrossWindowVisibility =
    installCrossWindowEpicVisibility(bridge);
  setActiveDesktopPerWindowProjectionBridge(projectionBridge);
  setEpicCanvasDesktopProjectionBridge(projectionBridge);
  setLandingDraftDesktopProjectionBridge(projectionBridge);
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushProjection);
    window.addEventListener("beforeunload", flushProjection);
  }

  const snapshotObservation: DesktopSnapshotObservation = {
    latest: null,
    pendingBind: null,
  };
  let accountScopedLanding = false;
  let appliedLandingAdmission: number | null = null;
  // The account whose saved tabs the last load of tabs showed, if it did.
  let savedTabsShownFor: string | null = null;
  let closedDraftsCleanedUp = false;
  let refreshGeneration = 0;
  let applyingSnapshot = false;
  let admissionBeingApplied: number | null = null;
  let pendingBindBeingHydrated: DesktopPendingBind | null = null;
  let deferredAdmissionReset = false;

  const agreedAdmission = (): number | null =>
    agreedDesktopLandingAdmission(appliedLandingAdmission);
  /**
   * Whether the canvas still holds `accountId`'s saved tabs. An account-scoped
   * window shows an empty layout until its admission is agreed and its
   * snapshot is applied, and again once it is lost.
   */
  const showsSavedTabsFor = (accountId: string): boolean =>
    !lifecycle.cancelled &&
    tabsCompatible &&
    savedTabsShownFor === accountId &&
    (!accountScopedLanding ||
      (appliedLandingAdmission !== null &&
        appliedLandingAdmission === agreedAdmission()));
  const recordSavedTabsShown = (tabsShown: boolean | null): void => {
    if (tabsShown === null) return;
    savedTabsShownFor = tabsShown
      ? (useAuthStore.getState().contextMetadata?.userId ?? null)
      : null;
  };
  setDesktopEpicOwnershipBridge(bridge);
  setOwnershipAdmission(() => {
    const id = admissionBeingApplied ?? appliedLandingAdmission;
    return id !== null && id === agreedAdmission() ? id : undefined;
  });

  function withSnapshotBoundary<T>(apply: () => T): T {
    const wasApplying = applyingSnapshot;
    const previousInProgress = admissionBeingApplied;
    const previousPendingBind = pendingBindBeingHydrated;
    applyingSnapshot = true;
    try {
      return apply();
    } finally {
      applyingSnapshot = wasApplying;
      admissionBeingApplied = previousInProgress;
      pendingBindBeingHydrated = previousPendingBind;
      if (!wasApplying && deferredAdmissionReset && !lifecycle.cancelled) {
        deferredAdmissionReset = false;
        const latest = snapshotObservation.latest;
        if (latest !== null)
          applyNewestSnapshot(
            {
              ...latest,
              landingRoutePending: true,
              landingAdmissionId: undefined,
            },
            "local",
          );
        refreshAccountProjection();
      }
    }
  }

  type SnapshotSource = "change" | "read" | "local";

  function applyNewestSnapshot(
    snapshot: DesktopPerWindowSnapshot,
    source: SnapshotSource,
  ): void {
    withSnapshotBoundary(() => applyNewestSnapshotNow(snapshot, source));
  }

  const olderThanLatest = (snapshot: DesktopPerWindowSnapshot): boolean =>
    snapshotObservation.latest !== null &&
    (snapshot.revision ?? 0) < (snapshotObservation.latest.revision ?? 0);

  const noteAccountScope = (
    snapshot: DesktopPerWindowSnapshot,
    source: SnapshotSource,
  ): void => {
    if (
      snapshot.landingRoutePending === true ||
      snapshot.landingAdmissionId !== undefined ||
      snapshot.landingAccountChanged === true
    )
      accountScopedLanding = true;
    if (
      source !== "local" &&
      snapshot.landingAccountChanged === true &&
      snapshot.landingAdmissionId === undefined
    )
      forgetDesktopPendingNeutralNavigation();
  };

  /**
   * Admit an account-scoped snapshot under the agreed admission, or show it
   * as a neutral landing until one is agreed. "stale" names an older one.
   */
  const admitAccountSnapshot = (
    snapshot: DesktopPerWindowSnapshot,
    keepPreviousBind: boolean,
  ): SnapshotAdmission => {
    if (!accountScopedLanding)
      return {
        kind: "admitted",
        snapshot,
        pendingBind: null,
        nextAdmission: null,
      };
    const agreed = agreedAdmission();
    if (
      agreed !== null &&
      appliedLandingAdmission === agreed &&
      snapshot.landingAdmissionId !== undefined &&
      snapshot.landingAdmissionId < agreed
    )
      return { kind: "stale" };
    if (agreed !== null && snapshot.landingAdmissionId === agreed) {
      admissionBeingApplied = agreed;
      if (appliedLandingAdmission === agreed)
        return {
          kind: "admitted",
          snapshot,
          pendingBind: null,
          nextAdmission: agreed,
        };
      projectionBridge.setLandingAdmission(null);
      return {
        kind: "admitted",
        snapshot: { ...snapshot, landingAccountChanged: true },
        pendingBind: null,
        nextAdmission: agreed,
      };
    }
    const pendingBind =
      snapshot.landingAdmissionId !== undefined &&
      agreed === null &&
      !keepPreviousBind
        ? captureDesktopPendingBind(snapshot)
        : null;
    projectionBridge.setLandingAdmission(null);
    return {
      kind: "admitted",
      snapshot: neutralLandingSnapshot(snapshot),
      pendingBind,
      nextAdmission: null,
    };
  };

  const takesTabsSnapshot = (snapshot: DesktopPerWindowSnapshot): boolean =>
    tabsCompatible &&
    (snapshot.landingAccountChanged === true ||
      (snapshot.landingDraftOwnershipChange === undefined &&
        (snapshot.landingDraftsRestored === undefined ||
          desktopRestoredRouteWaiting()) &&
        snapshot.landingDraftsRemoved === undefined &&
        shouldApplyDesktopTabsSnapshot(snapshot)));

  let restoredChatNamed = false;
  /**
   * Name the chat the window restored in front, once. Keep startup typing bound
   * to the original host even if a tab moves while the host is starting. A
   * load that still waits for its account shows no task and names nothing.
   */
  const nameRestoredChat = (route: string, compatible: boolean): void => {
    if (restoredChatNamed) return;
    // Without tab support the first load is the only one.
    if (compatible && accountScopedLanding && appliedLandingAdmission === null)
      return;
    restoredChatNamed = true;
    const tile = restoredChatTile(route);
    const source =
      tile === null
        ? undefined
        : useEpicCanvasStore.getState().canvasByTabId[tile.viewTabId]
            ?.tilesByInstanceId[tile.tileInstanceId];
    bindStartupKeysToChat(
      tile && source?.type === "chat"
        ? {
            ...tile,
            hostId: source.hostId,
            localDraftOwnerUserId: source.localDraftOwnerUserId,
          }
        : tile,
    );
    if (tile !== null && compatible) onRestoredChat(tile);
  };

  /**
   * Load the saved tabs into the strip; null when the snapshot lost its
   * admission meanwhile. Every load goes through here, because the first one
   * and a later one can each be the one that brings the tasks.
   */
  const loadSavedTabs = (input: {
    readonly snapshot: DesktopPerWindowSnapshot;
    readonly compatible: boolean;
    readonly historyRoute: string | null;
    readonly stillAdmitted: () => boolean;
  }): DesktopTabsHydration | null => {
    const { snapshot, compatible, historyRoute, stillAdmitted } = input;
    const pending = snapshotObservation.pendingBind;
    if (pending !== null && desktopPendingBindHasLiveProof(pending))
      pendingBindBeingHydrated = pending;
    const hydration =
      pending === null
        ? hydrateDesktopTabs(snapshot, compatible, historyRoute)
        : hydrateDesktopTabsDuringPendingBind(
            snapshot,
            pending,
            compatible,
            historyRoute,
          );
    if (!stillAdmitted()) return null;
    nameRestoredChat(hydration.route, compatible);
    return hydration;
  };

  /** Hydrate the strip; false when the snapshot lost its admission meanwhile. */
  const hydrateTabsFromSnapshot = (
    snapshot: DesktopPerWindowSnapshot,
    stillAdmitted: () => boolean,
  ): boolean => {
    const hydration = loadSavedTabs({
      snapshot,
      compatible: true,
      historyRoute: null,
      stillAdmitted,
    });
    if (hydration === null) return false;
    snapshotObservation.pendingBind = null;
    commitAppliedDesktopTabsSnapshot(snapshot);
    return true;
  };

  /**
   * Once per window, after the first load that shows the account's saved tabs:
   * an empty strip before that says nothing about which drafts are closed.
   */
  const cleanUpClosedDrafts = (): void => {
    if (closedDraftsCleanedUp || !tabsCompatible || savedTabsShownFor === null)
      return;
    const accountId = savedTabsShownFor;
    closedDraftsCleanedUp = reconcileLocalChatDrafts(accountId, () =>
      showsSavedTabsFor(accountId),
    );
  };

  const applyNewestSnapshotNow = (
    incoming: DesktopPerWindowSnapshot,
    source: SnapshotSource,
  ): void => {
    // Only the live ownership event can carry the source's move evidence.
    // Bootstrap and account refreshes reuse the cached snapshot.
    const { snapshot: received, move } = withoutLandingDraftMove(
      incoming,
      source === "change",
    );
    if (olderThanLatest(received)) return;
    const previousBind = snapshotObservation.pendingBind;
    const keepPreviousBind =
      previousBind !== null &&
      desktopPendingBindStillCurrent(previousBind, received);
    noteAccountScope(received, source);
    const admission = admitAccountSnapshot(received, keepPreviousBind);
    if (admission.kind === "stale") return;
    const { snapshot, pendingBind, nextAdmission } = admission;
    const first = snapshotObservation.latest === null;
    snapshotObservation.latest = snapshot;
    snapshotObservation.pendingBind = keepPreviousBind
      ? previousBind
      : pendingBind;
    const previousAdmission = appliedLandingAdmission;
    if (accountScopedLanding && nextAdmission === null)
      appliedLandingAdmission = null;
    admissionBeingApplied = nextAdmission;
    const stillAdmitted = (): boolean => {
      if (lifecycle.cancelled || deferredAdmissionReset) return false;
      if (
        (accountScopedLanding &&
          nextAdmission !== null &&
          agreedDesktopLandingAdmission(previousAdmission) !== nextAdmission) ||
        (pendingBindBeingHydrated !== null &&
          !desktopPendingBindHasLiveProof(pendingBindBeingHydrated))
      ) {
        deferredAdmissionReset = true;
        return false;
      }
      return true;
    };
    const tabsShown = applyPerWindowSnapshot(
      first
        ? firstPerWindowSnapshot(snapshot)
        : withOwnershipMove(
            snapshot,
            move,
            nextAdmission !== null && previousAdmission === nextAdmission,
          ),
    );
    if (!stillAdmitted()) return;
    recordSavedTabsShown(tabsShown);
    if (accountScopedLanding) {
      appliedLandingAdmission = nextAdmission;
      projectionBridge.setLandingAdmission(nextAdmission);
    }
    if (
      takesTabsSnapshot(snapshot) &&
      !hydrateTabsFromSnapshot(snapshot, stillAdmitted)
    )
      return;
    observeDesktopLandingRoute(snapshot);
    if (!stillAdmitted()) return;
    cleanUpClosedDrafts();
  };

  const perWindowSubscription = bridge.perWindowState.onChange((snapshot) =>
    applyNewestSnapshot(snapshot, "change"),
  );

  let admissionRefreshRetry: TimerHandle | null = null;
  const refreshAccountProjection = (): void => {
    if (!accountScopedLanding || lifecycle.cancelled) return;
    forgetDesktopPendingNeutralNavigationOnAccountLoss();
    const admission = agreedAdmission();
    if (
      applyingSnapshot &&
      pendingBindBeingHydrated !== null &&
      !desktopPendingBindHasLiveProof(pendingBindBeingHydrated)
    ) {
      ++refreshGeneration;
      deferredAdmissionReset = true;
      return;
    }
    const activeAdmission = admissionBeingApplied ?? appliedLandingAdmission;
    if (
      applyingSnapshot &&
      activeAdmission !== null &&
      admission !== activeAdmission
    ) {
      ++refreshGeneration;
      forgetDesktopPendingNeutralNavigation();
      deferredAdmissionReset = true;
      return;
    }
    if (admission === appliedLandingAdmission) return;
    const generation = ++refreshGeneration;
    if (admission === null || appliedLandingAdmission !== null) {
      forgetDesktopPendingNeutralNavigation();
      const latest = snapshotObservation.latest;
      if (latest !== null)
        applyNewestSnapshot(
          {
            ...latest,
            landingRoutePending: true,
            landingAdmissionId: undefined,
          },
          "local",
        );
      if (admission === null) return;
    }
    const current = (): boolean =>
      !lifecycle.cancelled &&
      generation === refreshGeneration &&
      agreedAdmission() === admission;
    const read = (attempt: number): void => {
      void bridge.perWindowState
        .get()
        .then((snapshot) => {
          if (current()) applyNewestSnapshot(snapshot, "read");
        })
        .catch(() => {
          if (!current()) return;
          if (attempt >= ADMISSION_REFRESH_ATTEMPTS) {
            // The tasks are not coming, so no chat will take the kept text.
            bindStartupKeysToChat(null);
            return;
          }
          admissionRefreshRetry = setTimeout(
            () => {
              admissionRefreshRetry = null;
              if (current()) read(attempt + 1);
            },
            ADMISSION_REFRESH_RETRY_MS * 2 ** (attempt - 1),
          );
        });
    };
    if (admissionRefreshRetry !== null) clearTimeout(admissionRefreshRetry);
    admissionRefreshRetry = null;
    read(1);
  };
  const stopNotice = watchSavedTabs(() => {
    if (agreedAdmission() === null) retryDesktopAccountLoad();
    else refreshAccountProjection();
  });
  const stopAccountProjection = subscribeAccountPreferences(
    refreshAccountProjection,
  );
  const stopAuthProjection = useAuthStore.subscribe(refreshAccountProjection);

  const isCancelled = (): boolean => lifecycle.cancelled;

  void (async () => {
    if (isCancelled()) return;
    try {
      // The capability read does not depend on the snapshot. Observe both
      // while the initial subscriptions are installed, then validate the
      // write acknowledgement against the freshest revision as before.
      const capabilities = readDesktopTabsCapability(bridge);
      const snapshot = await bridge.perWindowState.get();
      if (isCancelled()) return;
      applyNewestSnapshot(snapshot, "read");
      const verification = await verifyDesktopTabsCompatibility(
        bridge,
        capabilities,
        () => snapshotObservation.latest?.revision ?? 0,
      );
      if (isCancelled()) return;
      const bootstrapCompatible = verification.supported;
      configureDesktopTabsAuthority(bootstrapCompatible);
      let hydrationSnapshot = snapshotObservation.latest ?? snapshot;
      const hydrateCurrent = () => {
        const historyRoute = accountScopedLanding
          ? null
          : readPersistedCurrentRoute(bridge.windowId);
        const previousAdmission = appliedLandingAdmission;
        return withSnapshotBoundary(() => {
          admissionBeingApplied = previousAdmission;
          return loadSavedTabs({
            snapshot: hydrationSnapshot,
            compatible: bootstrapCompatible,
            historyRoute,
            stillAdmitted: () => {
              if (
                (accountScopedLanding &&
                  previousAdmission !== null &&
                  agreedDesktopLandingAdmission(previousAdmission) !==
                    previousAdmission) ||
                (pendingBindBeingHydrated !== null &&
                  !desktopPendingBindHasLiveProof(pendingBindBeingHydrated))
              )
                deferredAdmissionReset = true;
              return !deferredAdmissionReset;
            },
          });
        });
      };
      let hydratedTabs = hydrateCurrent();
      while (hydratedTabs === null && !isCancelled()) {
        hydrationSnapshot = snapshotObservation.latest ?? snapshot;
        hydratedTabs = hydrateCurrent();
      }
      if (hydratedTabs === null || isCancelled()) return;
      tabsCompatible = bootstrapCompatible;
      snapshotObservation.pendingBind = null;
      if (tabsCompatible && verification.acknowledgedRevision !== null) {
        installDesktopTabsPersistence(
          bridge,
          Math.max(hydratedTabs.revision, verification.acknowledgedRevision),
        );
      }
      trackAppOpenedOnce(
        hydrationSnapshot.epicTabs.length > 0 ||
          hydrationSnapshot.landingDrafts.length > 0,
      );
      cleanUpClosedDrafts();
    } catch (error) {
      if (isCancelled()) return;
      // Fall back to not applying a snapshot (empty/absent snapshot
      // semantics) rather than leaving hydration permanently pending - a
      // route gated on `useWindowsBridgeHydrated()` (e.g. `/draft/new`) would
      // otherwise spin forever.
      appLogger.errorWithFields(
        "[windows-bridge] per-window snapshot hydration failed",
        {
          error: loggableDesktopStateIpcError(error),
        },
      );
      tabsCompatible = false;
      configureDesktopTabsAuthority(false);
      bindStartupKeysToChat(null);
    }
    queueMicrotask(() => {
      if (!lifecycle.cancelled) {
        completeWindowsBridgeHydration(hydrationRequest);
        markHydrated();
      }
    });
  })();

  return () => {
    lifecycle.cancelled = true;
    if (admissionRefreshRetry !== null) clearTimeout(admissionRefreshRetry);
    uninstallCrossWindowVisibility();
    uninstallDesktopBackgroundRendering();
    uninstallDesktopWindowVisibility();
    perWindowSubscription.dispose();
    stopNotice();
    stopAccountProjection();
    stopAuthProjection();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", flushProjection);
      window.removeEventListener("beforeunload", flushProjection);
    }
    flushProjection();
    projectionBridge.dispose();
    clearDesktopTabsPersistence();
    clearDesktopWindowsBridge();
  };
}

async function readDesktopTabsCapability(
  bridge: DesktopWindowsBridge,
): Promise<boolean> {
  if (typeof bridge.perWindowState.capabilities !== "function") {
    return false;
  }
  try {
    return isDesktopTabsCapabilitySupported(
      await bridge.perWindowState.capabilities(),
    );
  } catch (error) {
    appLogger.warn("[windows-bridge] desktop tab persistence unavailable", {
      error: loggableDesktopStateIpcError(error),
    });
    return false;
  }
}

async function verifyDesktopTabsCompatibility(
  bridge: DesktopWindowsBridge,
  capabilities: Promise<boolean>,
  minimumRevision: () => number,
): Promise<DesktopTabsVerification> {
  if (!(await capabilities)) {
    return { supported: false, acknowledgedRevision: null };
  }
  try {
    // Capture the floor before awaiting the probe: main records the ack
    // revision before waiting on its write batch, so a concurrent
    // landing-restore snapshot can arrive with a higher revision while the
    // probe is still in flight.
    const floor = minimumRevision();
    const acknowledgement = await bridge.perWindowState.update({});
    const supported =
      acknowledgement !== undefined &&
      Number.isSafeInteger(acknowledgement.revision) &&
      acknowledgement.revision >= floor &&
      isDesktopTabsCapabilitySupported(acknowledgement.capabilities);
    return {
      supported,
      acknowledgedRevision: supported ? acknowledgement.revision : null,
    };
  } catch (error) {
    appLogger.warn("[windows-bridge] desktop tab persistence unavailable", {
      error: loggableDesktopStateIpcError(error),
    });
    return { supported: false, acknowledgedRevision: null };
  }
}

function clearDesktopWindowsBridge(): void {
  setEpicCanvasDesktopProjectionBridge(null);
  setLandingDraftDesktopProjectionBridge(null);
  setDesktopEpicOwnershipBridge(null);
  setActiveDesktopPerWindowProjectionBridge(null);
}

type SnapshotAdmission =
  | { readonly kind: "stale" }
  | {
      readonly kind: "admitted";
      readonly snapshot: DesktopPerWindowSnapshot;
      readonly pendingBind: DesktopPendingBind | null;
      readonly nextAdmission: number | null;
    };

/** Split off a snapshot's move evidence, kept only from the live change event. */
function withoutLandingDraftMove(
  snapshot: DesktopPerWindowSnapshot,
  fromChange: boolean,
): {
  readonly snapshot: DesktopPerWindowSnapshot;
  readonly move: DesktopPerWindowSnapshot["landingDraftMove"];
} {
  if (snapshot.landingDraftMove === undefined)
    return { snapshot, move: undefined };
  const { landingDraftMove, ...rest } = snapshot;
  return { snapshot: rest, move: fromChange ? landingDraftMove : undefined };
}

/** Until admission, only window metadata can be shown. */
function neutralLandingSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): DesktopPerWindowSnapshot {
  return {
    revision: snapshot.revision,
    landingClearRevision: snapshot.landingClearRevision,
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    tabStripLayout: null,
    landingDrafts: [],
    activeLandingDraftId: null,
    activeRoute: null,
    landingAccountChanged: true,
    landingRoutePending: true,
  };
}

/** The first snapshot applies whole: none of its change notices apply. */
function firstPerWindowSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): DesktopPerWindowSnapshot {
  const {
    landingDraftOwnershipChange: _ownerChange,
    landingDraftLineageOnly: _lineageOnly,
    landingDraftsRestored: _restored,
    landingSiblingSourceId: _siblingSource,
    landingDraftsRestoredIfMissing: _restoredIfMissing,
    landingDraftsRemoved: _removed,
    ...complete
  } = snapshot;
  return complete;
}

/** Carry the move evidence on an ownership change under the same admission. */
function withOwnershipMove(
  snapshot: DesktopPerWindowSnapshot,
  move: DesktopPerWindowSnapshot["landingDraftMove"],
  sameAdmission: boolean,
): DesktopPerWindowSnapshot {
  return move !== undefined &&
    sameAdmission &&
    snapshot.landingDraftOwnershipChange !== undefined
    ? { ...snapshot, landingDraftMove: move }
    : snapshot;
}

/** Whether the snapshot's tabs were taken; null when it leaves them alone. */
function applyPerWindowSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): boolean | null {
  const normalized = normalizePerWindowSnapshot(snapshot);
  const tabsShown =
    normalized.landingAccountChanged === true ||
    (normalized.landingDraftLineageOnly !== true &&
      normalized.landingDraftOwnershipChange === undefined &&
      normalized.landingDraftsRestored === undefined &&
      normalized.landingDraftsRemoved === undefined)
      ? applyEpicCanvasDesktopProjection(normalized)
      : null;
  applyLandingDraftDesktopProjection(normalized);
  return tabsShown;
}

function normalizePerWindowSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): DesktopPerWindowSnapshot {
  const epicTabs = uniquePerWindowTabs(snapshot.epicTabs);
  const landingDrafts = uniqueLandingDrafts(snapshot.landingDrafts);
  if (
    epicTabs.length === snapshot.epicTabs.length &&
    landingDrafts.length === snapshot.landingDrafts.length
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    epicTabs,
    landingDrafts,
  };
}

function uniquePerWindowTabs(
  tabs: DesktopPerWindowSnapshot["epicTabs"],
): DesktopPerWindowSnapshot["epicTabs"] {
  const seen = new Set<string>();
  return tabs.flatMap((tab) => {
    if (seen.has(tab.id)) return [];
    seen.add(tab.id);
    return [tab];
  });
}

function uniqueLandingDrafts(
  drafts: DesktopPerWindowSnapshot["landingDrafts"],
): DesktopPerWindowSnapshot["landingDrafts"] {
  const seen = new Set<string>();
  return drafts.flatMap((draft) => {
    if (seen.has(draft.id)) return [];
    seen.add(draft.id);
    return [draft];
  });
}
