/**
 * A Tracy tab on a computer the account lists offline says the computer is
 * unreachable, in place of a red load error and of the connecting dots, and
 * draws no Retry that would redial it. When the computer returns, the channel
 * loads by itself. Reachability is the real hook, read from the mocked
 * directory list in `bot-tab-surface-mocks.tsx`.
 */
import {
  botListChangedMock,
  botListQueryMock,
  botMemoryMock,
  botMutationsMock,
  botSubscriptionMock,
  botThreadListQueryMock,
  connectableHostIdsMock,
  environmentListMock,
  environmentMembersMock,
  hostDirectoryListMock,
  hostEnvironmentBindingsMock,
  cloudEpicTasksMock,
  epicTaskContextsMock,
  hostClientForHostIdMock,
  hostQueriesMock,
  type HostClientChange,
  hostSupportsMethodMock,
  mocks,
  notificationHostMock,
  tabHostClientMock,
  tabHostProviderMock,
  tabNavigationMock,
} from "./bot-tab-surface-mocks";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { answer, snapshot, TAB_HOST } from "./bot-tab-surface-harness";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) =>
  tabNavigationMock(
    await importOriginal<typeof import("@/lib/tab-navigation")>(),
  ),
);
// The tasks a bot's channel can name come from two host reads, scripted here:
// the titles of the stream's tasks, and Home's task list.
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
// The Activity count reads the notification indicators through the notification
// host; the query transport below answers them.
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
  useHostBinding: () => mocks.binding,
  useHostClient: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useSandboxDefaults: (environmentIds: readonly string[]) =>
    new Map(environmentIds.map((id) => [id, mocks.sandboxDefaults])),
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
// The card's memory row is driven in `bot-memory-pane.test.tsx`.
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
vi.mock("@/hooks/bots/use-environment-list-query", () => environmentListMock);
vi.mock("@/hooks/bots/use-bot-mutations", () => botMutationsMock);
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
vi.mock("@/hooks/bots/use-bot-thread-list-query", () => botThreadListQueryMock);
vi.mock(
  "@/components/bots/bot-settings-panel",
  () => import("./bot-tab-surface-view-stubs"),
);

import {
  installBotTabSurfaceCaseLifecycle,
  surface,
} from "./bot-tab-surface-render";

installBotTabSurfaceCaseLifecycle();

const OFFLINE_LINE =
  'Host "Laptop" is unreachable, so this channel can\'t be loaded until that host is back.';

function emitHostChange(event: HostClientChange): void {
  act(() => {
    for (const listener of mocks.changeListeners) listener(event);
  });
}

describe("<BotTabSurface /> on a computer the account lists offline", () => {
  it("says the channel can't be loaded until the host is back, with no red error and no Retry, when bot.open fails", () => {
    mocks.state.offlineHostIds = [TAB_HOST];
    mocks.state.openResult = { kind: "error", message: "network down" };
    render(surface());

    const line = screen.getByTestId("bot-tab-host-offline");
    expect(line.textContent).toBe(OFFLINE_LINE);
    expect(line.className).not.toContain("text-destructive");
    expect(screen.queryByTestId("bot-tab-error")).toBeNull();
    expect(screen.queryByText(/Couldn't open this bot/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("says it in place of the connecting dots while bot.open has not answered", () => {
    mocks.state.offlineHostIds = [TAB_HOST];
    mocks.state.openResult = null;
    render(surface());

    expect(screen.getByTestId("bot-tab-host-offline").textContent).toBe(
      OFFLINE_LINE,
    );
    expect(screen.queryByTestId("bot-tab-connecting")).toBeNull();
  });

  it("opens the channel by itself, with no press, when the computer returns", () => {
    mocks.state.offlineHostIds = [TAB_HOST];
    mocks.state.openResult = { kind: "error", message: "network down" };
    const view = render(surface());
    expect(screen.getByTestId("bot-tab-host-offline")).toBeTruthy();
    const callsBefore = mocks.open.mock.calls.length;

    mocks.state.offlineHostIds = [];
    mocks.state.openResult = answer({ kind: "serve-here", claimed: null });
    view.rerender(surface());
    emitHostChange({
      reason: "availability-recovered",
      currentHostId: TAB_HOST,
    });

    expect(mocks.open.mock.calls.length).toBe(callsBefore + 1);
    expect(screen.queryByTestId("bot-tab-host-offline")).toBeNull();
    expect(screen.queryByTestId("bot-tab-error")).toBeNull();
    expect(screen.getByTestId("stub-channel")).toBeTruthy();
  });
});

describe("<BotTabSurface /> on a listed computer whose lease reads it dead offline before its row does", () => {
  function mountDeadLease() {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: TAB_HOST, kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: [TAB_HOST],
    });
    act(() => {
      authority.goCold(TAB_HOST);
    });
    return authority;
  }

  it("says it in place of the connecting dots, with no red error and no Retry, while bot.open has not answered", () => {
    mountDeadLease();
    mocks.state.openResult = null;
    render(surface());

    expect(screen.getByTestId("bot-tab-host-offline").textContent).toBe(
      OFFLINE_LINE,
    );
    expect(screen.queryByTestId("bot-tab-connecting")).toBeNull();
    expect(screen.queryByTestId("bot-tab-error")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("puts the line above an open channel, with no press, when its computer goes off and takes it away when it returns", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: TAB_HOST, kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: [TAB_HOST],
    });
    mocks.state.openResult = answer({ kind: "serve-here", claimed: null });
    mocks.state.snapshot = snapshot();
    render(surface());
    expect(screen.getByTestId("stub-channel")).toBeTruthy();
    expect(screen.queryByTestId("bot-tab-host-offline")).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Channel box"), "a draft in flight");

    act(() => {
      authority.goCold(TAB_HOST);
    });

    expect(screen.getByTestId("bot-tab-host-offline").textContent).toBe(
      OFFLINE_LINE,
    );
    expect(screen.getByTestId("stub-channel")).toBeTruthy();
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("Channel box").value,
    ).toBe("a draft in flight");
    expect(screen.queryByTestId("bot-tab-error")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByLabelText("Channel box")).toBeTruthy();

    act(() => {
      authority.connectComputer(TAB_HOST);
    });

    expect(screen.queryByTestId("bot-tab-host-offline")).toBeNull();
    expect(screen.getByTestId("stub-channel")).toBeTruthy();
  });

  it("opens the channel by itself, with no press, when the lease is alive again", () => {
    const authority = mountDeadLease();
    mocks.state.openResult = { kind: "error", message: "network down" };
    const view = render(surface());
    expect(screen.getByTestId("bot-tab-host-offline")).toBeTruthy();
    const callsBefore = mocks.open.mock.calls.length;

    act(() => {
      authority.connectComputer(TAB_HOST);
    });
    mocks.state.openResult = answer({ kind: "serve-here", claimed: null });
    view.rerender(surface());
    emitHostChange({
      reason: "availability-recovered",
      currentHostId: TAB_HOST,
    });

    expect(mocks.open.mock.calls.length).toBe(callsBefore + 1);
    expect(screen.queryByTestId("bot-tab-host-offline")).toBeNull();
    expect(screen.getByTestId("stub-channel")).toBeTruthy();
  });
});

describe("<BotTabSurface /> on a computer that is online", () => {
  it("keeps the red error and its Retry when bot.open fails", () => {
    mocks.state.openResult = { kind: "error", message: "network down" };
    render(surface());

    expect(screen.getByTestId("bot-tab-error").textContent).toContain(
      "Couldn't open this bot: network down",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId("bot-tab-host-offline")).toBeNull();
  });

  it("keeps the connecting dots until bot.open answers", () => {
    mocks.state.openResult = null;
    render(surface());

    expect(screen.getByTestId("bot-tab-connecting")).toBeTruthy();
    expect(screen.queryByTestId("bot-tab-host-offline")).toBeNull();
  });
});
