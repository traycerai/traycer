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
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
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
import type { ArtifactIndexLaneSource } from "@/lib/registries/artifact-index-seam";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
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
  readonly hostListed: (hostId: string) => boolean;
  readonly revalidateAuth: () => void;
  readonly queryClient: QueryClient | null;
  readonly attemptSharedSession:
    | ((
        hostId: string,
        signal: AbortSignal,
      ) => Promise<"settled" | "not-shared">)
    | null;
  readonly artifactIndexLane: ArtifactIndexLaneSource | null;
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

/**
 * The environment a suite gets when it names nothing: the shared fake
 * transports (read per call, so a suite that churns `opener` is seen), no
 * host client, and an inert auth revalidation.
 */
export function defaultTestEpicSessionEnvironment(): TestEpicSessionEnvironment {
  return {
    openTransport: (hostId) => fakeDurableStreamTransports().opener(hostId),
    resolveHostClient: () => null,
    hostListed: () => true,
    revalidateAuth: () => undefined,
    queryClient: null,
    attemptSharedSession: null,
    artifactIndexLane: TEST_ARTIFACT_INDEX_LANE,
  };
}

/** A suite that names no directory gets one that lists every host. */
export function installTestEpicSessionEnvironment(
  environment: Omit<TestEpicSessionEnvironment, "hostListed"> &
    Partial<Pick<TestEpicSessionEnvironment, "hostListed">>,
): void {
  installEpicSessionControllerEnvironment({
    hostListed: () => true,
    ...environment,
  });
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
      // An empty name stands for a task this window just created.
      ...(name === ""
        ? {
            pendingEpicTitles: {
              ...state.pendingEpicTitles,
              [epicId]: { expectedTitle: "", startedAt: Date.now() },
            },
          }
        : {}),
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

let artifactIndexLaneOverride: ArtifactIndexLaneSource | null = null;

/**
 * Turn the artifact index lane on for every session a suite opens from here
 * on, from `source` (see `permissiveArtifactIndexLaneSource`); `null` turns it off,
 * as it is for every suite that names none. Reset after each test.
 */
export function setTestArtifactIndexLane(
  source: ArtifactIndexLaneSource | null,
): void {
  artifactIndexLaneOverride = source;
}

/**
 * The test environments' index lane: the suite's source, read when a session
 * is decided, or no lane for any session when the suite set none.
 */
export const TEST_ARTIFACT_INDEX_LANE: ArtifactIndexLaneSource = {
  serves: (client, state) =>
    artifactIndexLaneOverride === null
      ? false
      : artifactIndexLaneOverride.serves(client, state),
  streamClientFor: (client) => {
    if (artifactIndexLaneOverride === null) {
      throw new Error("No artifact index lane is set for this test.");
    }
    return artifactIndexLaneOverride.streamClientFor(client);
  },
};

/**
 * Every session reads its artifacts through `lane`, whatever its task states:
 * with no selected record mode the controller checks neither the epoch nor the
 * confirmation, so this publishes an index the app would withhold. Only for a
 * suite whose claim is what it does with an injected session; one that asks
 * when a session is published uses `installPagedIndexLane`.
 */
export function permissiveArtifactIndexLaneSource(
  lane: FakeEpicIndexLane,
): ArtifactIndexLaneSource {
  return { serves: () => true, streamClientFor: () => lane };
}

afterEach(() => {
  artifactIndexLaneOverride = null;
});
