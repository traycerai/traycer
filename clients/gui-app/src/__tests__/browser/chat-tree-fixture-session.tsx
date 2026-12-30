import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import type { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type {
  EpicTreeNodeType,
  TreeSlice,
} from "@/stores/epics/open-epic/types";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/**
 * What the chat tree's browser fixture pages (`chat-tree-motion.tsx`,
 * `chat-tree-drag.tsx`) build the same way: an epic session over a seeded
 * store, the host runtime and session host client that answer a mounted row's
 * queries, the error capture and the page mount. The providers around the tree
 * are in `chat-tree-fixture-providers.tsx`. Each page keeps its own seed,
 * probe, handlers for what it drives, and the tree it renders.
 */

/**
 * Opens the epic's session, served on its lanes as an untitled task with no
 * records whose workspace context is `context`, and registers it.
 */
export function openFixtureSession(input: {
  readonly epicId: string;
  readonly userId: string | null;
  readonly context: EarlyMetaEpic;
}): OpenedStoreForTest {
  return openFixtureSessionAtHost(input, "test-host");
}

/** The same fixture session, pinned to a concrete serving-host identity. */
export function openFixtureSessionAtHost(
  input: {
    readonly epicId: string;
    readonly userId: string | null;
    readonly context: EarlyMetaEpic;
  },
  hostId: string,
): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(input.context),
  });
  const handle = openStoreForTestAtHost(
    {
      epicId: input.epicId,
      userId: input.userId,
      factories: lanes.factories,
      writeCommand: null,
    },
    hostId,
  );
  lanes.serve(
    laneTask({ title: "", permissionRole: input.context.permissionRole }),
  );
  getOpenEpicRegistry().acquire(input.epicId, () => handle);
  return handle;
}

/**
 * Answered as a host would. The tree's panel observes these two reads and its
 * rows read the panel's result (`task-shared-reads-context.ts`); left
 * unanswered, the panel would hold a refusal for every row.
 */
export const ROW_QUERY_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "epic.listTaskHosts": () => ({ hosts: [] }),
  "epic.listCollaborators": () => ({
    collaborators: [],
    collaboratorsAvailable: true,
  }),
};

export function createFixtureRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "http://127.0.0.1:9/sign-in",
    authnBaseUrl: "http://127.0.0.1:9",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

/** The host runtime's messenger: the answers every tree page needs, plus `extra`. */
export function createFixtureMessengerFactory(input: {
  readonly requestIdPrefix: string;
  readonly extra: MockHandlerMap<HostRpcRegistry>;
}): MessengerFactory<HostRpcRegistry> {
  let requestCounter = 0;
  return ({ registry }) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry,
      requestId: () => `${input.requestIdPrefix}-${String(++requestCounter)}`,
      handlers: {
        "host.notifications.indicatorState": () => ({
          epics: {},
          chats: {},
          complete: true,
          copyDelta: null,
        }),
        "epic.getTaskContexts": () => ({ tasks: {} }),
        ...ROW_QUERY_HANDLERS,
        ...input.extra,
      },
    });
}

/** The session's own host client, the one the epic's commits send through. */
export function createFixtureSessionHostClient(input: {
  readonly queryClient: QueryClient;
  readonly requestId: () => string;
  readonly bearerToken: string;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
}): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(input.queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: input.requestId,
      handlers: input.handlers,
    }),
  });
  spine.setRequestContext(
    createRendererContextFixture({ bearerToken: input.bearerToken }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

/** Renders `page` at `/` under a memory router into the page's `#root`. */
export function mountFixturePage(page: () => ReactNode): void {
  setMessageButtonPositionFromLocation();
  const rootRoute = createRootRoute({ component: page });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const container = document.getElementById("root");
  if (container === null) throw new Error("no #root");
  createRoot(container).render(<RouterProvider router={router} />);
}

/** Applies and exposes the requested choice before a fixture's first draw. */
export function setMessageButtonPositionFromLocation(): void {
  const messageButtons = new URLSearchParams(window.location.search).get(
    "messageButtons",
  );
  if (
    messageButtons === "above" ||
    messageButtons === "beside" ||
    messageButtons === "below"
  ) {
    useLayoutStore
      .getState()
      .setRegionValues("messageButtons", { position: messageButtons });
    const state = useLayoutStore.getState();
    document.documentElement.dataset.messageButtonsPosition =
      effectiveLayoutValues(
        state.basePreset,
        state.overrides,
      ).messageButtons.position;
  }
}

/** One node of a fixture task's tree: an artifact or a chat under its parent. */
export interface FixtureTreeEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly type: EpicTreeNodeType;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * The tree index the Agents and Artifacts panels read, which the projector
 * derives from the task's documents: every entry under its parent.
 */
export function fixtureTreeSlice(
  entries: ReadonlyArray<FixtureTreeEntry>,
): TreeSlice {
  const childIdsOf = (parentId: string | null): ReadonlyArray<string> =>
    entries
      .filter((entry) => entry.parentId === parentId)
      .map((entry) => entry.id);
  return {
    rootIds: childIdsOf(null),
    childrenByParent: Object.fromEntries(
      entries
        .filter((entry) => childIdsOf(entry.id).length > 0)
        .map((entry) => [entry.id, childIdsOf(entry.id)]),
    ),
    nodeById: Object.fromEntries(
      entries.map((entry) => [entry.id, { ...entry, status: null }]),
    ),
  };
}
