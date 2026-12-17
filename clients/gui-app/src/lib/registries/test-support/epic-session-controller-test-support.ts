/**
 * Test scaffolding for the tab-owned epic session controller.
 *
 * A session belongs to an OPEN TAB now, not to a mounted `EpicSessionProvider`,
 * so a suite that used to get a session by rendering the provider has to supply
 * the two facts the app supplies in production:
 *
 *  - the tab is open in the canvas store ({@link openTestEpicTab}, or
 *    `TestEpicSessionTab` in `test-epic-session-tab.tsx`, which does it for
 *    the tab it renders);
 *  - the controller has an environment ({@link installTestEpicSessionEnvironment},
 *    or the real `EpicSessionControllerBridge` when the suite already provides
 *    the host binding and auth service the bridge reads).
 *
 * Importing this module registers an `afterEach` that resets the controller,
 * so membership, surfaces and timers from one test cannot acquire a session in
 * the next. It registers at import, which is BEFORE a suite's own hooks, so it
 * runs after them - a suite's `disposeAll` lands on a controller that still
 * knows its entries, exactly as sign-out does in production.
 */
import { afterEach } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/runtime/legacy-epic-stream-adapter";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  __resetEpicSessionControllerForTests,
  installEpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

afterEach(() => {
  __resetEpicSessionControllerForTests();
});

/** The name test tabs are opened with: a REAL name, so a hidden one holds nothing. */
export const TEST_EPIC_TAB_NAME = "Test epic";

export interface TestEpicSessionEnvironment {
  readonly openTransport: (
    hostId: string,
  ) => AttributableDurableStreamTransport;
  readonly resolveHostClient: (
    hostId: string,
  ) => HostClient<HostRpcRegistry> | null;
  readonly revalidateAuth: () => void;
  readonly queryClient: QueryClient | null;
  readonly attemptSharedSession:
    | ((
        hostId: string,
        signal: AbortSignal,
      ) => Promise<"settled" | "not-shared">)
    | null;
}

export interface ControlledTestEpicStream {
  readonly callbacks: EpicStreamCallbacks;
  closeCount: number;
}

/** Install a real in-process document runtime with a controlled stream edge. */
export function installTestLegacyEpicStreamFactory(
  streams: ControlledTestEpicStream[],
): void {
  const factory: EpicStreamClientFactory = (_epicId, callbacks) => {
    const stream: ControlledTestEpicStream = { callbacks, closeCount: 0 };
    streams.push(stream);
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => {
        stream.closeCount += 1;
      },
    };
  };
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker({
      streamClientFactory: factory,
      laneSelection: null,
    }).createWorker(),
  );
}

/**
 * Install a real in-process document runtime whose sessions open on lanes the
 * suite drives. A session joins `sessions` once its lanes have opened.
 */
export function installTestLaneEpicSessions(
  sessions: LaneSessionDriver[],
): void {
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const lanes: LaneSessionDriver = createLaneSessionDriver({
      onLanesOpened: () => {
        if (!sessions.includes(lanes)) sessions.push(lanes);
      },
      // An editor's context naming no task summary, as a fresh task's has none.
      unaries: answeringWorkspaceContext({
        ...emptyWorkspaceContext({
          epicId: "",
          title: "",
          permissionRole: "editor",
        }),
        epicLight: null,
      }),
    });
    return createInProcessEpicRuntimeWorker(lanes.factories).createWorker();
  });
}

/** Serve an editor's untitled, empty task on a session's lanes. */
export function serveTestLaneEpicTask(lanes: LaneSessionDriver): void {
  lanes.serve(laneTask({ title: "", permissionRole: "editor" }));
}

/** Publish the first open and snapshot from a controlled legacy stream. */
export function deliverTestLegacyEpicSnapshot(
  stream: ControlledTestEpicStream,
  roomId: string,
): void {
  const snapshot: SnapshotMetaEpic = {
    schemaVersion: "2.0.0",
    roomId,
    epicLight: null,
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
  stream.callbacks.onConnectionStatus("open", null, false, null);
  stream.callbacks.onSnapshot(snapshot, new Uint8Array([0, 0]));
}

/**
 * The environment a suite gets when it names nothing: the shared fake
 * transports (read per call, so a suite that churns `opener` is seen), no
 * host client, and an inert auth revalidation.
 */
export function defaultTestEpicSessionEnvironment(): TestEpicSessionEnvironment {
  return {
    openTransport: (hostId) => fakeDurableStreamTransports().opener(hostId),
    resolveHostClient: () => null,
    revalidateAuth: () => undefined,
    queryClient: null,
    attemptSharedSession: null,
  };
}

export function installTestEpicSessionEnvironment(
  environment: TestEpicSessionEnvironment,
): void {
  installEpicSessionControllerEnvironment(environment);
}

/**
 * What the selection authority answers. `attached` is a separate axis from
 * the id: `(false, null)` is bootstrap, `(true, null)` is a real "no host".
 */
export function setTestEffectiveHost(
  effectiveHostId: string | null,
  attached: boolean,
): void {
  let servingPeer:
    | { readonly kind: "pool" }
    | { readonly kind: "computer"; readonly hostId: string }
    | null = null;
  if (effectiveHostId === POOL_HOST_ID) {
    servingPeer = { kind: "pool" };
  } else if (effectiveHostId !== null) {
    servingPeer = { kind: "computer", hostId: effectiveHostId };
  }
  useSelectionAuthorityStore.setState({
    attached,
    effectiveHostId: effectiveHostId === POOL_HOST_ID ? null : effectiveHostId,
    servingPeer,
  });
}

/** Re-notify controller subscribers with the same selection projection. */
export function notifyTestSelectionSubscribers(): void {
  useSelectionAuthorityStore.setState((state) => ({ ...state }));
}

/** Tabs THIS module opened, so the reset removes those and no others. */
const openedTestTabIds = new Set<string>();

afterEach(() => {
  if (openedTestTabIds.size === 0) return;
  const state = useEpicCanvasStore.getState();
  const tabsById = { ...state.tabsById };
  for (const tabId of openedTestTabIds) delete tabsById[tabId];
  useEpicCanvasStore.setState({
    tabsById,
    openTabOrder: state.openTabOrder.filter(
      (tabId) => !openedTestTabIds.has(tabId),
    ),
  });
  openedTestTabIds.clear();
});

/** Open `tabId` for `epicId` if it is not already open, without activating it. */
export function openTestEpicTab(
  tabId: string,
  epicId: string,
  name: string,
): void {
  const state = useEpicCanvasStore.getState();
  if (!state.openTabOrder.includes(tabId)) {
    if (state.tabsById[tabId] === undefined) openedTestTabIds.add(tabId);
    useEpicCanvasStore.setState({
      // A closed tab keeps its record, and reopening it keeps that record.
      tabsById: {
        ...state.tabsById,
        [tabId]: state.tabsById[tabId] ?? { tabId, epicId, name },
      },
      openTabOrder: [...state.openTabOrder, tabId],
    });
  }
  // Unconditional: a suite that opened the tab itself, before this module's
  // reset emptied the controller, still has to be heard.
  __syncEpicParkingOpenTabsForTests();
}

/** Close `tabId` the way the strip does: out of the order, record retained. */
export function closeTestEpicTab(tabId: string): void {
  const state = useEpicCanvasStore.getState();
  useEpicCanvasStore.setState({
    openTabOrder: state.openTabOrder.filter((openId) => openId !== tabId),
  });
  __syncEpicParkingOpenTabsForTests();
}

/**
 * A suite-supplied answer to "which client addresses this host", for suites
 * that provide their own named clients without a runtime binding. The default
 * bridge resolves named requesters from the binding, when present.
 */
let hostClientResolverOverride:
  | ((hostId: string) => HostClient<HostRpcRegistry> | null)
  | null = null;

export function setTestEpicSessionHostClientResolver(
  resolver: ((hostId: string) => HostClient<HostRpcRegistry> | null) | null,
): void {
  hostClientResolverOverride = resolver;
}

/** The installed override, read at call time by the hook environment. */
export function readTestEpicSessionHostClientResolver():
  | ((hostId: string) => HostClient<HostRpcRegistry> | null)
  | null {
  return hostClientResolverOverride;
}

afterEach(() => {
  hostClientResolverOverride = null;
});
