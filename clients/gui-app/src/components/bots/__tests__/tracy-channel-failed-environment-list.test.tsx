/**
 * A Tracy channel whose bot is listed while `environment.list` keeps failing.
 * The real `useEnvironmentListQuery` runs over the app's own QueryClient
 * defaults; only what it reads (the sign-in, the viewer, `auth.listEnvironments`)
 * is scripted, so the route and the channel body's own observer of the same
 * query are what is under test.
 */
import {
  botListChangedMock,
  botListQueryMock,
  botMemoryMock,
  botMutationsMock,
  botSubscriptionMock,
  botThreadListQueryMock,
  connectableHostIdsMock,
  environmentMembersMock,
  hostDirectoryListMock,
  hostEnvironmentBindingsMock,
  cloudEpicTasksMock,
  epicTaskContextsMock,
  hostClientForHostIdMock,
  hostQueriesMock,
  hostSupportsMethodMock,
  mocks,
  notificationHostMock,
  tabHostClientMock,
  tabHostProviderMock,
  tabNavigationMock,
} from "./bot-tab-surface-mocks";
import { StrictMode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthService } from "@/lib/auth/auth-service";
import { createFakeEnvironmentCloudAuth } from "../../../../__tests__/create-fake-runner-host";
import {
  admitBotDrafts,
  BOT_ID,
  endBotTabSurfaceCase,
  resetBotTabSurfaceMocks,
  TAB_HOST,
} from "./bot-tab-surface-harness";

const binding = vi.hoisted((): { auth: AuthService | null } => ({
  auth: null,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));
vi.mock("@/components/layout/header/rate-limit-icon", () => ({
  RateLimitIconButton: () => null,
}));
vi.mock("@/components/resources/resource-monitor-popover", () => ({
  ResourceMonitorPopover: () => null,
}));
vi.mock("@/components/notifications/mobile-notifications-button", () => ({
  MobileNotificationsButton: () => null,
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) =>
  tabNavigationMock(
    await importOriginal<typeof import("@/lib/tab-navigation")>(),
  ),
);
vi.mock(
  "@/hooks/epic/use-epic-get-task-contexts-query",
  () => epicTaskContextsMock,
);
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", async (importOriginal) =>
  cloudEpicTasksMock(
    await importOriginal<
      typeof import("@/hooks/epics/use-cloud-epic-tasks-query")
    >(),
  ),
);
vi.mock("@/hooks/host/use-host-supports-method", () => hostSupportsMethodMock);
vi.mock(
  "@/hooks/notifications/use-notification-host",
  () => notificationHostMock,
);
vi.mock(
  "@/hooks/host/use-host-client-for-host-id",
  () => hostClientForHostIdMock,
);
vi.mock("@/hooks/host/use-host-queries", () => hostQueriesMock);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    binding.auth === null
      ? null
      : {
          auth: binding.auth,
          hostClient: { createRequesterForHostId: () => mocks.hostClient },
        },
  useHostClient: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-viewer",
}));
vi.mock("@/lib/host/cloud-verdict-preflight", () => ({
  cloudVerdictPreflight: () => () => undefined,
}));
vi.mock(
  "@/hooks/bots/use-host-environment-bindings-query",
  () => hostEnvironmentBindingsMock,
);
vi.mock(
  "@/hooks/bots/use-environment-members-query",
  () => environmentMembersMock,
);
vi.mock(
  "@/components/epic-canvas/tab-host-provider",
  () => tabHostProviderMock,
);
vi.mock("@/hooks/host/use-tab-host-client", () => tabHostClientMock);
vi.mock(
  "@/components/epic-tabs/pane-visibility-context",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-tabs/pane-visibility-context")
    >()),
    usePaneVisible: () => mocks.state.paneVisible,
  }),
);
vi.mock("@/hooks/bots/use-bot-memory", () => botMemoryMock);
vi.mock("@/hooks/bots/use-bot-subscription", () => botSubscriptionMock);
vi.mock("@/hooks/host/use-connectable-host-ids", () => connectableHostIdsMock);
vi.mock(
  "@/hooks/host/use-host-directory-list-query",
  () => hostDirectoryListMock,
);
vi.mock("@/hooks/bots/use-bot-list-query", () => botListQueryMock);
vi.mock(
  "@/hooks/bots/use-bot-list-changed-subscription",
  () => botListChangedMock,
);
vi.mock("@/hooks/bots/use-bot-mutations", () => botMutationsMock);
vi.mock("@/hooks/bots/use-bot-thread-list-query", () => botThreadListQueryMock);
vi.mock(
  "@/components/bots/bot-channel-sidebar",
  () => import("./bot-tab-surface-view-stubs"),
);
vi.mock(
  "@/components/bots/bot-channel-view",
  () => import("./bot-tab-surface-view-stubs"),
);
vi.mock(
  "@/components/bots/bot-session-view",
  () => import("./bot-tab-surface-view-stubs"),
);
vi.mock(
  "@/components/bots/bot-activity-page",
  () => import("./bot-tab-surface-view-stubs"),
);
vi.mock(
  "@/components/bots/bot-threads-view",
  () => import("./bot-tab-surface-view-stubs"),
);
vi.mock(
  "@/components/bots/bot-settings-panel",
  () => import("./bot-tab-surface-view-stubs"),
);

import { BotTabSurface } from "@/components/bots/bot-tab-surface";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = createAppQueryClient();
  resetBotTabSurfaceMocks();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  binding.auth = null;
  endBotTabSurfaceCase(queryClient);
});

describe("<BotTabSurface /> on a listed channel", () => {
  it("a listed channel whose environment list keeps failing reads it a bounded number of times", async () => {
    // Answers on a later task, as a network read does, so a loop of reads
    // cannot starve the fake clock the case advances.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const listEnvironments = vi.fn(
      () =>
        new Promise<{ readonly kind: "unauthorized" }>((resolve) => {
          setTimeout(() => resolve({ kind: "unauthorized" }), 0);
        }),
    );
    binding.auth = createFakeEnvironmentCloudAuth({
      listEnvironments,
      transport: () => Promise.resolve({ status: 404, text: "{}" }),
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-viewer", username: "olive" },
    });

    await admitBotDrafts();
    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <BotTabSurface botId={BOT_ID} hostId={TAB_HOST} />
        </QueryClientProvider>
      </StrictMode>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });

    // The route's observer reads once, and the channel body's observer, which
    // mounts on the failed query, may read once more; StrictMode's second
    // mount may add one.
    expect(listEnvironments.mock.calls.length).toBeLessThanOrEqual(3);
    expect(screen.getByTestId("stub-channel")).toBeTruthy();
    expect(screen.queryByTestId("bot-tab-connecting")).toBeNull();
  });
});
