import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { allowsBrowserLoginSync } from "@traycer-clients/shared/host-client/browser-login-ownership";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { isPersonalRemoteHost } from "@traycer-clients/shared/host-client/personal-remote-host";
import type { BrowserViewBridge } from "@traycer-clients/shared/platform/browser-view";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import {
  usePaneFocused,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { hostStreamTransportKeyFor } from "@/hooks/host/use-host-stream-client-for";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import {
  acquireBrowserSessionsCoordinator,
  browserSessionsCoordinatorKey,
  browserSessionsCoordinatorState,
  hasBrowserSessionsCoordinator,
  subscribeToBrowserSessionsCoordinator,
  upsertBrowserSessionsCoordinatorConsumer,
  type BrowserSessionsOwner,
  type BrowserSessionsState,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import { useRunnerHost } from "@/providers/use-runner-host";

/**
 * The browser inventory for an explicit host, sharing the same coordinator as
 * the sidebar, tiles, and PiP when they point at that host.
 */
export function useBrowserSessionsForHost(args: {
  readonly hostId: string | null;
  readonly scope: HostResourceScope;
}): BrowserSessionsState {
  return useBrowserSessionInventoryForHost(args).state;
}

export function useBrowserSessionInventoryForHost(args: {
  readonly hostId: string | null;
  readonly scope: HostResourceScope;
}): BrowserSessionsHookResult {
  const runnerHost = useRunnerHost();
  const hostClient = useHostClientForHostId(args.hostId);
  const localHostId = useReactiveLocalHostId();
  return useBrowserSessions({
    hostId: args.hostId,
    hostClient,
    scope: args.scope,
    browserView: runnerHost.browserView,
    localHostId,
  });
}

interface UseBrowserSessionsArgs {
  readonly hostId: string | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  /**
   * Which inventory to read: one epic's, or the device's `independent` one.
   * Passed by value and never used as an effect dependency - the coordinator
   * KEY is the identity everything below keys on, so a caller may build this
   * inline without re-acquiring on every render.
   */
  readonly scope: HostResourceScope;
  readonly browserView: BrowserViewBridge | null;
  /** This machine's host id, declared as the Electron locality signal. */
  readonly localHostId: string | null;
}

interface BrowserSessionsHookResult {
  readonly state: BrowserSessionsState;
  readonly coordinatorKey: string | null;
  readonly readState: () => BrowserSessionsState | null;
}

export function useBrowserSessions(
  args: UseBrowserSessionsArgs,
): BrowserSessionsHookResult {
  const { hostId, scope, localHostId } = args;
  const navigateNested = useEpicNestedFocusNavigation();
  const viewTabId = useEpicViewTabId();
  const surfaceVisible = usePaneVisible();
  const surfaceFocused = usePaneFocused();
  const presentation = useMemo(
    () =>
      viewTabId === null
        ? null
        : {
            viewTabId,
            visible: surfaceVisible,
            focused: surfaceFocused,
          },
    [surfaceFocused, surfaceVisible, viewTabId],
  );
  const hostEntry = useHostDirectoryEntry(hostId ?? UNKNOWN_HOST_PLACEHOLDER);
  const browserView =
    jarBridgeForHost(args.browserView, hostEntry) ??
    jarFreeBridgeForHost(args.browserView, hostEntry);
  // Not sent to main, which reads the signed-in user from the desktop auth
  // session it owns; it only decides whether asking is worth an IPC.
  const userId = useRequestContextUserId(args.hostClient);
  const transportReady = hostStreamTransportKeyFor(hostEntry, userId) !== null;
  const ownerIdentityKey = remoteAwareOwnerIdentityKey(hostEntry, userId);
  const openTransport = useDurableStreamTransportFactory();
  const owner = useMemo<BrowserSessionsOwner | null>(
    () =>
      hostId === null || ownerIdentityKey === null
        ? null
        : { hostId, identityKey: ownerIdentityKey },
    [hostId, ownerIdentityKey],
  );
  const ownerCoordinatorKey =
    owner === null ? null : browserSessionsCoordinatorKey(scope, owner);
  // Not across a row below the version floor: an older host cannot own the stream.
  const coordinatorKey =
    ownerCoordinatorKey !== null &&
    (hostEntry === null ||
      !hostDirectoryEntryNeedsUpdate(hostEntry, MINIMUM_HOST_VERSION)) &&
    (transportReady || hasBrowserSessionsCoordinator(ownerCoordinatorKey))
      ? ownerCoordinatorKey
      : null;
  const [consumerId] = useState(() => Symbol("browser-sessions-consumer"));
  const acquireCoordinator = useEffectEvent(
    (key: string, selectedOwner: BrowserSessionsOwner): (() => void) =>
      acquireBrowserSessionsCoordinator({
        key,
        consumerId,
        scope,
        owner: selectedOwner,
        runtime: {
          browserView,
          userId,
          localHostId,
          presentation,
          navigateNested,
          openTransport,
        },
        createIfMissing: transportReady,
      }),
  );

  useEffect(() => {
    if (coordinatorKey === null || owner === null) return;
    return acquireCoordinator(coordinatorKey, owner);
    // The scope is NOT a dependency: it is an object, so an inline
    // `{ kind: "epic", epicId }` would be a new identity every render and this
    // effect would release and re-acquire the coordinator each time. Its
    // serialized form IS `coordinatorKey`, which changes exactly when the
    // scope does.
  }, [consumerId, coordinatorKey, owner]);

  useEffect(() => {
    if (coordinatorKey === null) return;
    upsertBrowserSessionsCoordinatorConsumer(coordinatorKey, consumerId, {
      browserView,
      userId,
      localHostId,
      presentation,
      navigateNested,
      openTransport,
    });
  }, [
    browserView,
    consumerId,
    coordinatorKey,
    localHostId,
    navigateNested,
    openTransport,
    userId,
    presentation,
  ]);

  const subscribe = useCallback(
    (listener: () => void) =>
      subscribeToBrowserSessionsCoordinator(coordinatorKey, listener),
    [coordinatorKey],
  );
  const getSnapshot = useCallback(
    () => browserSessionsCoordinatorState(coordinatorKey),
    [coordinatorKey],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, () => null);
  const unavailableState = useMemo(
    () => unavailableBrowserSessionsState(hostId),
    [hostId],
  );
  return {
    state: state ?? unavailableState,
    coordinatorKey,
    readState: getSnapshot,
  };
}

/**
 * The desktop bridge this host's `browser.sessions` stream may go through, or
 * `null` for the jar-free stream the renderer opens itself.
 *
 * The bridge routes the stream through main, which carries the desktop's whole
 * cookie jar on it (snapshots, deltas, host-requested captures). Sandboxes and
 * team-owned computers take the jar-free path; main independently refuses
 * their jar transport.
 */
export function jarBridgeForHost(
  browserView: BrowserViewBridge | null,
  hostEntry: HostDirectoryEntry | null,
): BrowserViewBridge | null {
  if (!allowsBrowserLoginSync(hostEntry)) return null;
  if (
    hostEntry !== null &&
    isRemoteHostDirectoryEntry(hostEntry) &&
    !isPersonalRemoteHost(hostEntry)
  ) {
    return null;
  }
  return browserView;
}

/**
 * The desktop bridge for a remote sandbox or team home, whose `browser.sessions`
 * connection stays jar-free in main (`openJarFreeBrowserSessionsTransport`) and
 * never carries the desktop's saved sign-ins.
 */
export function jarFreeBridgeForHost(
  browserView: BrowserViewBridge | null,
  hostEntry: HostDirectoryEntry | null,
): BrowserViewBridge | null {
  if (browserView === null || hostEntry === null) return null;
  if (
    !isRemoteHostDirectoryEntry(hostEntry) ||
    isPersonalRemoteHost(hostEntry)
  ) {
    return null;
  }
  return browserView;
}

function unavailableBrowserSessionsState(
  hostId: string | null,
): BrowserSessionsState {
  const unavailable = (): Promise<never> =>
    Promise.reject(new Error("Browser sessions stream is not ready."));
  return {
    hostId,
    lifecycle: "connecting",
    inventoryReady: false,
    // No coordinator, so nothing has established this client can place a
    // native tab on that host. Surfaces gate a native branch on it, and the
    // safe answer is the viewer one.
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    // No connection has been established, so nothing has answered anything on
    // one. A reader comparing a latched per-connection answer against this
    // sees a generation that can only go up.
    connectionGeneration: 0,
    items: [],
    viewports: {},
    setViewport: unavailable,
    reportViewport: () => undefined,
    errorMessage: null,
    retry: () => undefined,
    openTab: unavailable,
    openTabOnWindow: unavailable,
    prepareOpenTab: () => {
      throw new Error("Browser sessions stream is not ready.");
    },
    prepareOpenTabOnWindow: () => {
      throw new Error("Browser sessions stream is not ready.");
    },
    closeTab: unavailable,
    attachTab: unavailable,
    moveTab: unavailable,
  };
}
