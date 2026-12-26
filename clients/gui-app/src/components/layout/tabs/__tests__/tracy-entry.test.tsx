import "../../../../../__tests__/test-browser-apis";

import type { ReactNode } from "react";
import {
  act,
  cleanup,
  renderHook,
  screen,
  render,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { OpenAssistantResponse } from "@traycer/protocol/host/epic/open-assistant";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { lookupAnswer } from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  useTabStripController,
  type TabStripController,
} from "@/components/layout/tabs/tab-strip-controller";
import { stripRowsOf } from "@/components/layout/tabs/tab-strip-rows";
import {
  useOpenTracy,
  useTracyStrip,
} from "@/components/layout/tabs/use-tracy-entry";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { inVisualOrder } from "@/stores/tabs/tab-visual-order-store";
import type { TabRef } from "@/stores/tabs/types";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

const host = vi.hoisted((): { client: HostClient<HostRpcRegistry> | null } => ({
  client: null,
}));

const connectComputer = vi.hoisted(() => vi.fn<() => void>());
const toastError = vi.hoisted(() =>
  vi.fn<(message: string, options: object) => void>(),
);

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: { ...actual.toast, error: toastError } };
});
vi.mock("@/hooks/host/use-open-connect-computer", () => ({
  useOpenConnectComputer: () => connectComputer,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => host.client,
  useHostBinding: () => null,
}));
vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: () => ({
    data: { epics: {}, chats: {} },
    hostId: null,
  }),
}));
installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const USER = "user-test";
const TRACY = assistantTaskIdFor(USER);

let queryClient: QueryClient;
const openAssistant = vi.fn<() => OpenAssistantResponse>();
const getTaskContexts = vi.fn<(params: unknown) => GetTaskContextsResponse>();
let spine: HostClient<HostRpcRegistry>;

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

/** Opens one tab per task, in order, with the first in front. */
function openTabs(epicIds: ReadonlyArray<string>): void {
  const refs = epicIds.map((id): TabRef => ({ kind: "epic", id: `tab-${id}` }));
  for (const id of epicIds) {
    useEpicCanvasStore
      .getState()
      .seedEpic(id, { tabId: `tab-${id}`, name: id }, []);
  }
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: refs.length === 0 ? null : tabItemId(refs[0]),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

function itemOf(epicId: string): string {
  return tabItemId({ kind: "epic", id: `tab-${epicId}` });
}

function openEpicIds(): ReadonlyArray<string> {
  return getHeaderTabs().flatMap((tab) =>
    tab.kind === "epic" ? [tab.epicId] : [],
  );
}

/** Rejects with the next failed mutation's error. */
function mutationFailure(): Promise<never> {
  return new Promise((_resolve, reject) => {
    queryClient.getMutationCache().subscribe((event) => {
      const error: unknown = event.mutation?.state.error;
      if (error instanceof Error) reject(error);
    });
  });
}

/** This computer serves the app, a team's or the person's own. */
function serve(teamOwned: boolean): void {
  const { hostId } = mockLocalHostEntry;
  queryClient.setQueryData(authQueryKeys.hostOwnership(null, USER, hostId), {
    owner: { kind: teamOwned ? "team" : "user", id: "owner" },
  });
  mountTestSelectionAuthority({
    localHostId: hostId,
    hosts: [{ hostId, kind: "local", teamOwned, route: "relay" }],
    readyComputers: [hostId],
  });
}

/** No computer serves, so the app's client names no host. */
function serveFromCloud(): void {
  mountTestSelectionAuthority({ hosts: [] });
  host.client = spine.createRequesterForHostId(null);
}

/** Presses the entry and resolves once the press says it has its answer. */
function press(open: (onSettled: () => void) => void): Promise<void> {
  return act(() => new Promise<void>((resolve) => open(resolve)));
}

/** The strip's controller as it first draws from the tabs now open. */
async function renderController(): Promise<TabStripController> {
  const seen: TabStripController[] = [];
  function Probe(): ReactNode {
    seen.push(useTabStripController());
    return <div data-testid="probe" />;
  }
  render(
    <Wrapper>
      <TestRouterProvider>
        <Probe />
      </TestRouterProvider>
    </Wrapper>,
  );
  await screen.findByTestId("probe");
  return seen[seen.length - 1];
}

function setTracyShown(shown: "shown" | "hidden"): void {
  useLayoutStore.getState().setRegionValues("tracyTab", { shown });
}

beforeEach(() => {
  queryClient = new QueryClient();
  __resetTabNavigationControllerForTesting();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsStore.setState({ tracyEnabled: true });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: "Viewer", email: "viewer@example.invalid" },
      { userId: USER, username: "Viewer" },
      [],
    );
  openAssistant.mockReset();
  openAssistant.mockReturnValue({ epicId: TRACY, botChatId: "bot" });
  getTaskContexts.mockReset();
  getTaskContexts.mockImplementation((params) =>
    lookupAnswer({ [TRACY]: "Tracy" }, params),
  );
  toastError.mockReset();
  spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === POOL_HOST_ID ? poolEntry : mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "tracy-request",
      handlers: {
        "epic.openAssistant": openAssistant,
        "epic.getTaskContexts": getTaskContexts,
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  host.client = spine.createRequester(mockLocalHostEntry);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  resetHostConnectionRegistryForTest();
});

describe("Tracy's fixed entry", () => {
  it("leaves Tracy out of the strip's tabs and rows, the tasks keeping their strip index", async () => {
    openTabs(["task-one", TRACY, "task-two"]);
    useTabsStore.setState({ activeItemId: itemOf(TRACY) });
    const controller = await renderController();

    expect(controller.tabs.map((tab) => tab.id)).toEqual([
      "tab-task-one",
      "tab-task-two",
    ]);
    expect(
      stripRowsOf(
        controller.headerItemIds,
        controller.layoutItems,
        controller.tracyItemIds,
      ).map((row) => [row.itemId, row.stripIndex]),
    ).toEqual([
      [itemOf("task-one"), 0],
      [itemOf("task-two"), 2],
    ]);
    expect(controller.tracy?.isActive).toBe(true);
  });

  it("gives a split of Tracy and Settings its own row among the tabs, not the fixed row", async () => {
    openTabs([TRACY, "task-one"]);
    useTabsStore
      .getState()
      .openSystemTab({ kind: "settings", name: "Settings", lastPath: null });
    useTabsStore.getState().pair({
      left: { kind: "epic", id: `tab-${TRACY}` },
      right: { kind: "settings", id: "settings" },
      splitId: "tracy-settings",
      leftRatio: 0.5,
    });

    const controller = await renderController();

    expect(controller.tabs.map((tab) => tab.id)).toEqual([
      `tab-${TRACY}`,
      "settings",
      "tab-task-one",
    ]);
    expect(
      stripRowsOf(
        controller.headerItemIds,
        controller.layoutItems,
        controller.tracyItemIds,
      ).map((row) => [row.itemId, row.stripIndex]),
    ).toEqual([
      ["tracy-settings", 0],
      [itemOf("task-one"), 1],
    ]);
    expect(controller.tracy?.isActive).toBe(false);
  });

  /** The reading that says whether a computer is a team's. */
  function installDirectory(): void {
    installHostConnectionRegistrySource({
      directory: {
        findById: () => mockLocalHostEntry,
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
  }

  it.each([
    {
      when: "signed out",
      change: () => useAuthStore.getState().setSignedOut(),
    },
    {
      when: "on a team's computer",
      change: () => serve(true),
    },
    { when: "with its region hidden", change: () => setTracyShown("hidden") },
  ])("has no row $when with no Tracy tab open", ({ change }) => {
    installDirectory();
    const { result } = renderHook(() => useTracyStrip(), { wrapper: Wrapper });
    expect(result.current.entry).not.toBeNull();

    act(change);

    expect(result.current.entry).toBeNull();
  });

  it.each([
    { when: "with its region hidden", change: () => setTracyShown("hidden") },
    { when: "on a team's computer", change: () => serve(true) },
  ])("keeps the row $when while Tracy's tab is open", ({ change }) => {
    installDirectory();
    openTabs([TRACY]);
    const { result } = renderHook(() => useTracyStrip(), { wrapper: Wrapper });

    act(change);

    expect(result.current.entry).not.toBeNull();
  });

  it("orders Tracy's tab after the tasks, so no digit opens it first", () => {
    openTabs([TRACY, "task-one", "task-two"]);

    expect(inVisualOrder(getHeaderTabs()).map((tab) => tab.id)).toEqual([
      "tab-task-one",
      "tab-task-two",
      `tab-${TRACY}`,
    ]);
  });

  it("asks the host once, opens the task it answers with, and then only selects its tab", async () => {
    serve(false);
    openTabs(["task-one"]);
    const { result } = renderHook(() => useOpenTracy(), { wrapper: Wrapper });

    await act(() =>
      Promise.race([
        new Promise<void>((resolve) => result.current.open(resolve)),
        mutationFailure(),
      ]),
    );
    expect(openAssistant).toHaveBeenCalledTimes(1);
    expect(openEpicIds()).toEqual(["task-one", TRACY]);
    const tracyItem = useTabsStore.getState().activeItemId;
    expect(tracyItem).not.toBe(itemOf("task-one"));
    act(() => {
      useTabsStore.setState({ activeItemId: itemOf("task-one") });
    });

    act(() => result.current.open(() => undefined));

    expect(useTabsStore.getState().activeItemId).toBe(tracyItem);
    expect(openEpicIds()).toEqual(["task-one", TRACY]);
    expect(openAssistant).toHaveBeenCalledTimes(1);
  });

  it("opens the task Traycer cloud finds while no computer serves", async () => {
    serveFromCloud();
    const { result } = renderHook(() => useOpenTracy(), { wrapper: Wrapper });

    await press(result.current.open);

    expect(getTaskContexts.mock.calls.map(([params]) => params)).toEqual([
      { taskIds: [TRACY] },
    ]);
    expect(openAssistant).not.toHaveBeenCalled();
    expect(openEpicIds()).toEqual([TRACY]);
  });

  it.each([
    {
      when: "does not have the task",
      answer: (): GetTaskContextsResponse => ({
        tasks: {
          [TRACY]: {
            status: "unknown",
            reason: "not-found-or-not-permitted",
          },
        },
      }),
    },
    {
      when: "cannot be asked",
      answer: (): GetTaskContextsResponse => {
        throw new Error("unreachable");
      },
    },
  ])("offers a computer when Traycer cloud $when", async ({ answer }) => {
    serveFromCloud();
    getTaskContexts.mockImplementation(answer);
    const { result } = renderHook(() => useOpenTracy(), { wrapper: Wrapper });

    await press(result.current.open);

    expect(openEpicIds()).toEqual([]);
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Connect a computer to open Tracy.",
      {
        action: { label: "Connect a computer", onClick: connectComputer },
      },
    );
  });

  it("opens nothing when the host refuses", async () => {
    serve(false);
    openAssistant.mockImplementation(() => {
      throw new Error("refused");
    });
    const { result } = renderHook(() => useOpenTracy(), { wrapper: Wrapper });

    await press(result.current.open);

    expect(openAssistant).toHaveBeenCalledTimes(1);
    expect(openEpicIds()).toEqual([]);
  });
});
