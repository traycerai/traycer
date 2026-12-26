import "../../../../../__tests__/test-browser-apis";

import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { OpenAssistantResponse } from "@traycer/protocol/host/epic/open-assistant";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { MobileNavTracyRow } from "@/components/layout/shell/mobile-nav-tracy-row";
import { SideTracyRow } from "@/components/layout/tabs/side-strip/side-tracy-row";
import { TracyStripSlot } from "@/components/layout/tabs/tab-strip-tracy-item";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { HighlightUnread } from "@/lib/layout/layout-arrangement";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

const host = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    unreadEpicId: string | null;
    unreadWorthReading: boolean;
  } => ({ client: null, unreadEpicId: null, unreadWorthReading: true }),
);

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
    data: {
      epics:
        host.unreadEpicId === null
          ? {}
          : {
              [host.unreadEpicId]: {
                unreadFailure: false,
                pendingApproval: false,
                pendingInterview: false,
                pendingFork: false,
                unreadDone: true,
                unreadCount: null,
                unreadWorthReading: host.unreadWorthReading,
              },
            },
      chats: {},
    },
    hostId: null,
  }),
}));

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const USER = "user-test";
const TRACY = assistantTaskIdFor(USER);

let queryClient: QueryClient;
/** Answers the held `epic.openAssistant`. */
let answer: () => void;
let spine: HostClient<HostRpcRegistry>;

async function mount(children: ReactNode): Promise<void> {
  render(
    <QueryClientProvider client={queryClient}>
      <NotificationFeedModeContext.Provider value="local">
        <TooltipProvider>
          <TestRouterProvider>{children}</TestRouterProvider>
        </TooltipProvider>
      </NotificationFeedModeContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByText("Tracy");
}

const SIDE_ROW = (
  <SideTracyRow
    variant="expanded"
    align="task-rows"
    entry={{ epicId: TRACY, tab: null, isActive: false }}
  />
);

beforeEach(() => {
  queryClient = new QueryClient();
  __resetTabNavigationControllerForTesting();
  __resetAgentActivityStoreForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsStore.setState({ tracyEnabled: true });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: "Viewer", email: "viewer@example.invalid" },
      { userId: USER, username: "Viewer" },
      [],
    );
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: mockLocalHostEntry.hostId,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
    ],
    readyComputers: [mockLocalHostEntry.hostId],
  });
  const held = new Promise<OpenAssistantResponse>((resolve) => {
    answer = () => resolve({ epicId: TRACY, botChatId: "bot" });
  });
  spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === POOL_HOST_ID ? poolEntry : mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "tracy-request",
      handlers: {
        "epic.openAssistant": () => held,
        "epic.getTaskContexts": () => new Promise<never>(() => undefined),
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
  host.unreadEpicId = null;
  host.unreadWorthReading = true;
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
});

describe("Tracy's rows", () => {
  it("says the assistant task is unread and marks its running agent", async () => {
    host.unreadEpicId = TRACY;
    __setAgentActivityStateForTests(
      { [TRACY]: { working: ["agent"], turn: ["agent"] } },
      "local",
      "connected",
    );

    await mount(SIDE_ROW);

    expect(screen.getByRole("tab", { name: /Tracy, unread/ })).toBeTruthy();
    expect(
      screen.getByRole("status", { name: "Task activity in progress" }),
    ).toBeTruthy();
  });

  it("says a skippable message is unread only while All updates is chosen", async () => {
    host.unreadEpicId = TRACY;
    host.unreadWorthReading = false;
    await mount(SIDE_ROW);
    const highlight = (highlightUnread: HighlightUnread) => {
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });
    };
    const saysUnread = () =>
      screen.queryByRole("tab", { name: /Tracy, unread/ }) !== null;

    expect(saysUnread()).toBe(true);
    highlight("worth-reading");
    expect(saysUnread()).toBe(false);
    highlight("all");
    expect(saysUnread()).toBe(true);
  });

  it.each([
    { asked: "a computer", arrange: () => undefined },
    {
      asked: "Traycer cloud",
      arrange: () => {
        mountTestSelectionAuthority({ hosts: [] });
        host.client = spine.createRequesterForHostId(null);
      },
    },
  ])(
    "keeps its name and shows it is opening while $asked is asked",
    async ({ arrange }) => {
      arrange();
      await mount(SIDE_ROW);

      fireEvent.click(screen.getByRole("tab"));

      expect(await screen.findByTestId("tracy-opening")).toBeTruthy();
      expect(screen.getByRole("tab", { name: /Tracy/ })).toBeTruthy();
    },
  );

  it.each([
    { row: "side row", element: SIDE_ROW },
    {
      row: "top strip's tab",
      element: (
        <TracyStripSlot entry={{ epicId: TRACY, tab: null, isActive: false }} />
      ),
    },
  ])(
    "says the $row is disabled only while the task is asked for",
    async ({ element }) => {
      await mount(element);
      const tab = screen.getByRole("tab", { name: /Tracy/ });

      fireEvent.click(tab);

      await screen.findByTestId("tracy-opening");
      expect(tab.getAttribute("aria-disabled")).toBe("true");

      act(answer);
      await waitFor(() => expect(tab.getAttribute("aria-disabled")).toBeNull());
    },
  );

  it("closes the phone menu only once the press has its answer", async () => {
    let opened = false;
    let markOpened: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      markOpened = () => {
        opened = true;
        resolve();
      };
    });
    await mount(<MobileNavTracyRow className="" onSettled={markOpened} />);

    fireEvent.click(screen.getByTestId("mobile-nav-tracy"));
    await screen.findByTestId("tracy-opening");
    expect(opened).toBe(false);
    const row = screen.getByTestId("mobile-nav-tracy");
    expect(row).toHaveProperty("disabled", true);

    await act(async () => {
      answer();
      await done;
    });
    await waitFor(() => expect(row).toHaveProperty("disabled", false));

    expect(
      getHeaderTabs().flatMap((tab) =>
        tab.kind === "epic" ? [tab.epicId] : [],
      ),
    ).toEqual([TRACY]);
  });
});
