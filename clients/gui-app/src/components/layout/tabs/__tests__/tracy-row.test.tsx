import "../../../../../__tests__/test-browser-apis";

import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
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
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

const host = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    unreadEpicId: string | null;
  } => ({ client: null, unreadEpicId: null }),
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
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "tracy-request",
      handlers: { "epic.openAssistant": () => held },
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

  it("keeps its name and shows it is opening while the host is asked", async () => {
    await mount(SIDE_ROW);

    fireEvent.click(screen.getByRole("tab"));

    expect(await screen.findByTestId("tracy-opening")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Tracy/ })).toBeTruthy();
  });

  it("closes the phone menu only once the task has opened", async () => {
    let opened = false;
    let markOpened: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      markOpened = () => {
        opened = true;
        resolve();
      };
    });
    await mount(<MobileNavTracyRow className="" onOpened={markOpened} />);

    fireEvent.click(screen.getByTestId("mobile-nav-tracy"));
    await screen.findByTestId("tracy-opening");
    expect(opened).toBe(false);

    await act(async () => {
      answer();
      await done;
    });

    expect(
      getHeaderTabs().flatMap((tab) =>
        tab.kind === "epic" ? [tab.epicId] : [],
      ),
    ).toEqual([TRACY]);
  });
});
