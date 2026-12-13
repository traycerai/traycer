import {
  bindStartupKeysToChat,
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
  resetEpicCanvasForAccountSwitch,
  setEpicCanvasDesktopProjectionBridge,
} from "@/stores/epics/canvas/store";
import {
  applyLandingDraftDesktopProjection,
  setLandingDraftDesktopProjectionBridge,
} from "@/stores/home/landing-draft-store";
import { useRunnerHost } from "@/providers/use-runner-host";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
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
  commitAppliedDesktopTabsSnapshot,
  configureBrowserTabsPersistence,
  configureDesktopTabsAuthority,
  drainDesktopTabsPersistence,
  hydrateDesktopTabs,
  applyDesktopOrganizationLayout,
  hasDesktopTabsPersistence,
  installDesktopTabsPersistence,
  isDesktopTabsCapabilitySupported,
  shouldApplyDesktopTabsSnapshot,
} from "@/stores/tabs/desktop-tabs-persistence";
import { readPersistedCurrentRoute } from "@/lib/persistent-history";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import type {
  DesktopPerWindowSnapshot,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";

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
  organizationNotice: DesktopPerWindowSnapshot | null;
  latest: DesktopPerWindowSnapshot | null;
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
  const [restoredChat, setRestoredChat] = useState<{
    readonly request: WindowsBridgeHydrationRequest;
    readonly chat: RestoredWindowChat;
  } | null>(null);

  useLayoutEffect(() => {
    if (bridge === null) return installMissingDesktopWindowsBridge();
    if (hydrationRequest === null) return;
    return installDesktopWindowsBridge(
      bridge,
      hydrationRequest,
      (tile, isCancelled) => {
        if (!runnerHost.hasLocalHost) return;
        return runnerHost
          .getLastKnownLocalHostId()
          .then((localHostId) => {
            if (localHostId === null || isCancelled()) return;
            setRestoredChat({
              request: hydrationRequest,
              chat: { tile, localHostId },
            });
          })
          .catch(() => undefined);
      },
    );
  }, [bridge, hydrationRequest, runnerHost]);

  const value = useMemo<WindowsBridgeContextValue>(
    () => ({
      bridge,
      hasHydrated,
      restoredChat:
        hasHydrated && restoredChat?.request === hydrationRequest
          ? restoredChat.chat
          : null,
    }),
    [bridge, hasHydrated, hydrationRequest, restoredChat],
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

function installDesktopWindowsBridge(
  bridge: DesktopWindowsBridge,
  hydrationRequest: WindowsBridgeHydrationRequest,
  onRestoredChat: (
    tile: StartupChatTile,
    isCancelled: () => boolean,
  ) => void | Promise<void>,
): () => void {
  const lifecycle = { cancelled: false };
  let tabsCompatible = false;
  // The person whose tabs this window holds, as main numbers its switches.
  // Every write quotes it, so tabs written before a switch reach main as the
  // previous person's and are not taken as the next person's.
  let accountEpoch: number | null = null;
  const epochBridge: DesktopWindowsBridge = {
    ...bridge,
    perWindowState: {
      ...bridge.perWindowState,
      update: (patch) =>
        bridge.perWindowState.update(
          accountEpoch === null ? patch : { ...patch, accountEpoch },
        ),
    },
  };
  const projectionBridge = createDesktopPerWindowProjectionBridge(
    epochBridge.perWindowState,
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
  setDesktopEpicOwnershipBridge(bridge);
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
    organizationNotice: null,
  };

  const applyNewestSnapshot = (snapshot: DesktopPerWindowSnapshot): void => {
    if (snapshot.organizationLayoutOnly) {
      if (
        (snapshot.organizationLayoutRevision ?? 0) >
        (snapshotObservation.organizationNotice?.organizationLayoutRevision ??
          0)
      ) {
        snapshotObservation.organizationNotice = snapshot;
        applyDesktopOrganizationLayout(snapshot);
      }
      return;
    }
    if (
      snapshotObservation.latest !== null &&
      (snapshot.revision ?? 0) < (snapshotObservation.latest.revision ?? 0)
    ) {
      return;
    }
    if (switchesAccount(snapshot)) {
      applyAccountSwitch(snapshot);
      return;
    }
    const first = snapshotObservation.latest === null;
    snapshotObservation.latest = snapshot;
    applyPerWindowSnapshot(first ? completeSnapshot(snapshot) : snapshot);
    if (tabsCompatible && carriesTabs(snapshot)) {
      hydrateDesktopTabs(snapshot, true, null);
      commitAppliedDesktopTabsSnapshot(snapshot);
    }
  };

  // Main serves this window another person's tabs. What this window holds or
  // still owes main is the previous person's: drop it unsent, empty the canvas
  // without writing it, and take the snapshot whole, as a window opening would.
  // Main omits the epoch until its first switch, and a main from before
  // switches never sends one: both read as 0.
  const switchesAccount = (snapshot: DesktopPerWindowSnapshot): boolean => {
    const epoch = snapshot.accountEpoch ?? 0;
    if (accountEpoch !== null && epoch !== accountEpoch) return true;
    accountEpoch = epoch;
    return false;
  };
  const applyAccountSwitch = (snapshot: DesktopPerWindowSnapshot): void => {
    projectionBridge.discard();
    const persisting = hasDesktopTabsPersistence();
    clearDesktopTabsPersistence();
    accountEpoch = snapshot.accountEpoch ?? 0;
    snapshotObservation.latest = snapshot;
    resetEpicCanvasForAccountSwitch();
    const complete = completeSnapshot(snapshot);
    applyPerWindowSnapshot(complete);
    if (!tabsCompatible) return;
    const hydrated = hydrateDesktopTabs(complete, true, null);
    if (persisting)
      installDesktopTabsPersistence(epochBridge, hydrated.revision);
  };

  const perWindowSubscription =
    bridge.perWindowState.onChange(applyNewestSnapshot);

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
      applyNewestSnapshot(snapshot);
      const verification = await verifyDesktopTabsCompatibility(
        bridge,
        capabilities,
        () => snapshotObservation.latest?.revision ?? 0,
      );
      if (isCancelled()) return;
      tabsCompatible = verification.supported;
      configureDesktopTabsAuthority(tabsCompatible);
      const hydrationSnapshot = snapshotObservation.latest ?? snapshot;
      const hydratedTabs = hydrateDesktopTabs(
        hydrationSnapshot,
        tabsCompatible,
        readPersistedCurrentRoute(bridge.windowId),
      );
      if (tabsCompatible && verification.acknowledgedRevision !== null) {
        installDesktopTabsPersistence(
          epochBridge,
          Math.max(hydratedTabs.revision, verification.acknowledgedRevision),
        );
        applyDesktopOrganizationLayout(hydrationSnapshot);
        if (snapshotObservation.organizationNotice !== null)
          applyDesktopOrganizationLayout(
            snapshotObservation.organizationNotice,
          );
      }
      trackAppOpenedOnce(
        hydrationSnapshot.epicTabs.length > 0 ||
          hydrationSnapshot.landingDrafts.length > 0,
      );
      // The chat tile the restored layout focuses is the one text typed while
      // the window starts is kept for.
      const tile = restoredChatTile(hydratedTabs.route);
      bindStartupKeysToChat(tile);
      if (tile !== null && tabsCompatible)
        void onRestoredChat(tile, isCancelled);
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
    uninstallCrossWindowVisibility();
    uninstallDesktopBackgroundRendering();
    uninstallDesktopWindowVisibility();
    perWindowSubscription.dispose();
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
    const acknowledgement = await bridge.perWindowState.update({});
    const supported =
      acknowledgement !== undefined &&
      Number.isSafeInteger(acknowledgement.revision) &&
      acknowledgement.revision >= minimumRevision() &&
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

/** A snapshot read whole, as a window opening reads it: no notice fields. */
function completeSnapshot(
  snapshot: DesktopPerWindowSnapshot,
): DesktopPerWindowSnapshot {
  const {
    landingDraftOwnershipChange: _ownerChange,
    landingDraftLineageOnly: _lineageOnly,
    landingDraftsRestored: _restored,
    landingDraftsRemoved: _removed,
    ...complete
  } = snapshot;
  return complete;
}

/** A pushed snapshot whose layout this window takes: not a draft notice. */
function carriesTabs(snapshot: DesktopPerWindowSnapshot): boolean {
  return (
    snapshot.landingDraftOwnershipChange === undefined &&
    snapshot.landingDraftsRestored === undefined &&
    snapshot.landingDraftsRemoved === undefined &&
    shouldApplyDesktopTabsSnapshot(snapshot)
  );
}

function applyPerWindowSnapshot(snapshot: DesktopPerWindowSnapshot): void {
  const normalized = normalizePerWindowSnapshot(snapshot);
  if (
    normalized.landingDraftLineageOnly !== true &&
    normalized.landingDraftOwnershipChange === undefined &&
    normalized.landingDraftsRestored === undefined &&
    normalized.landingDraftsRemoved === undefined
  )
    applyEpicCanvasDesktopProjection(normalized);
  applyLandingDraftDesktopProjection(normalized);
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
