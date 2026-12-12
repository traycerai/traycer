/**
 * The task's chats-panel search on Traycer cloud with no computer serving: the
 * task is served by the pool, which holds no message index, so "In messages"
 * is one "Connect a computer" row. The real selection store decides it; only
 * the task's session host is named.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { EpicSidebarMessageHits } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits";
import { useEpicSidebarMessageHits } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: (): string | null => POOL_HOST_ID,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

// "Connect a computer" opens Settings over the route; no route is mounted here.
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";

function Section() {
  const state = useEpicSidebarMessageHits({ epicId: EPIC_ID, tabId: TAB_ID });
  return <EpicSidebarMessageHits state={state} />;
}

beforeEach(() => {
  vi.useFakeTimers();
  usePanelHeaderSearchStore.getState().openSearch(TAB_ID, "chats", "webview");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("task chats panel search on Traycer cloud with no computer", () => {
  it("shows one Connect a computer in the messages section and no spinner", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Section />
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(
      screen.getAllByTestId("epic-sidebar-message-hits-computer-needed"),
    ).toHaveLength(1);
    expect(screen.getAllByText("Connect a computer")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
