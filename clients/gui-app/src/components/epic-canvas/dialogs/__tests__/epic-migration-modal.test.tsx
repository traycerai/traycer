import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/store";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";

interface EpicSelectorsMockState {
  migration: EpicMigrationSlice;
  retryMigration: () => void;
}

const epicSelectorsMockState = vi.hoisted((): EpicSelectorsMockState => ({
  migration: {
    status: "idle",
    phase: null,
    chunksDone: 0,
    chunksTotal: 0,
  },
  retryMigration: vi.fn(),
}));

// The migration's Close action uses the same live strip as the tab header.
installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouter: () => ({
    state: {
      location: {
        pathname: `/epics/epic-a/${useEpicCanvasStore.getState().activeTabId}`,
      },
    },
  }),
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicMigrationState: () => epicSelectorsMockState.migration,
  useEpicRetryMigration: () => epicSelectorsMockState.retryMigration,
}));

vi.mock("@/components/migration-lesson/use-migration-lesson-window", () => ({
  useMigrationLessonWindow: () => null,
}));

const UNDER_A_MINUTE =
  "This usually takes under a minute. Your chats still run on the same computers.";

describe("<EpicMigrationModal />", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    epicSelectorsMockState.migration = {
      status: "idle",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };
    epicSelectorsMockState.retryMigration = vi.fn();
    navigateMock.mockReset();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
  });

  it("renders the epic-open migration blocker in-place under the epic pane", () => {
    epicSelectorsMockState.migration = {
      status: "running",
      phase: "upload",
      chunksDone: 1,
      chunksTotal: 2,
    };

    const { container } = render(
      <>
        <button type="button" data-testid="tab-strip-button">
          Tab A
        </button>
        <div data-testid="epic-pane" className="relative">
          <div data-testid="epic-shell" data-epic-shell-root="true">
            <button type="button">Blocked shell action</button>
          </div>
          <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />
        </div>
      </>,
    );

    const layer = screen.getByTestId("epic-migration-layer");
    const overlay = screen.getByTestId("epic-migration-overlay");
    const modal = screen.getByRole("dialog", {
      name: "Migrating your task",
    });
    const shell = screen.getByTestId("epic-shell");
    const tabButton = screen.getByRole("button", { name: "Tab A" });

    expect(container.contains(layer)).toBe(true);
    expect(container.contains(overlay)).toBe(true);
    expect(container.contains(modal)).toBe(true);
    expect(layer.className).toContain("absolute");
    expect(overlay.className).toContain("absolute");
    expect(overlay.className).not.toContain("fixed");
    expect(modal.className).toContain("absolute");
    expect(modal.className).not.toContain("fixed");
    expect(shell.getAttribute("inert")).toBe("");
    expect(shell.getAttribute("aria-hidden")).toBe("true");
    expect(tabButton.getAttribute("inert")).toBeNull();
  });

  it("shows Prepare while waiting for a connection without showing the time estimate", () => {
    epicSelectorsMockState.migration = {
      status: "running",
      phase: "prepare",
      chunksDone: 0,
      chunksTotal: 1,
      waitingForConnection: true,
    };

    render(
      <div data-testid="epic-pane" className="relative">
        <div data-testid="epic-shell" data-epic-shell-root="true" />
        <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />
      </div>,
    );

    expect(screen.getByText("Waiting for a connection")).toBeTruthy();
    expect(screen.getByText("Prepare")).toBeTruthy();
    expect(screen.queryByText(UNDER_A_MINUTE)).toBeNull();
    expect(screen.getByTestId("epic-shell").getAttribute("inert")).toBe("");
  });

  it("gives work a fresh minute after removal and puts a lost connection first", () => {
    vi.useFakeTimers();
    const running = {
      status: "running",
      phase: "prepare",
      chunksDone: 0,
      chunksTotal: 1,
    } as const;
    const removal = { ...running, waitingFor: "removal" } as const;
    const line = "Waiting for old data to be removed.";
    epicSelectorsMockState.migration = running;
    const { rerender } = render(
      <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />,
    );
    const show = (migration: EpicMigrationSlice) => {
      epicSelectorsMockState.migration = migration;
      rerender(
        <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />,
      );
    };
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText(/taking longer than usual/)).toBeTruthy();
    show(removal);
    act(() => {
      vi.advanceTimersByTime(90_000);
    });
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByText("Prepare")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    show({ ...removal, waitingForConnection: true });
    expect(screen.getByText("Waiting for a connection")).toBeTruthy();
    expect(screen.queryByText(line)).toBeNull();
    show(removal);
    expect(screen.getByText(line)).toBeTruthy();
    show(running);
    act(() => {
      vi.advanceTimersByTime(59_999);
    });
    expect(screen.getByText(UNDER_A_MINUTE)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(/taking longer than usual/)).toBeTruthy();
  });

  it("says after a minute that it takes longer than usual, across its steps", () => {
    vi.useFakeTimers();
    const running = {
      status: "running",
      phase: "prepare",
      chunksDone: 0,
      chunksTotal: 1,
    } as const;
    const longer =
      "This is taking longer than usual. You can work in other tasks meanwhile.";
    epicSelectorsMockState.migration = running;
    const { rerender } = render(
      <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />,
    );

    act(() => {
      vi.advanceTimersByTime(59_999);
    });
    expect(screen.getByText(UNDER_A_MINUTE)).toBeTruthy();
    epicSelectorsMockState.migration = { ...running, phase: "upload" };
    rerender(
      <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />,
    );
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(longer)).toBeTruthy();
    expect(screen.queryByText(UNDER_A_MINUTE)).toBeNull();

    epicSelectorsMockState.migration = {
      ...running,
      waitingForConnection: true,
    };
    rerender(
      <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />,
    );
    expect(screen.getByText("Waiting for a connection")).toBeTruthy();
    expect(screen.queryByText(longer)).toBeNull();
  });

  it.each([
    ["OBJECT", "One of this task's files couldn't be loaded.", true],
    ["SOURCE", "This task couldn't be read.", true],
    [
      "provider detail containing private task data",
      "Something interrupted the migration. Your data is safe.",
      true,
    ],
    [
      "TOO_LARGE",
      "This task is too large to update right now. Nothing is lost, and it still opens in older versions.",
      false,
    ],
  ])("uses only app copy for failure %s", (failureCode, message, canRetry) => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    epicSelectorsMockState.migration = {
      status: "error",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
      failureCode,
    };

    render(
      <div data-testid="epic-pane" className="relative">
        <div data-testid="epic-shell" data-epic-shell-root="true" />
        <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />
      </div>,
    );

    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText(failureCode)).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" }) !== null).toBe(
      canRetry,
    );
  });

  it.each([
    [
      "CONTENT_IN_NEW_TASK",
      "This task can't be opened. Its content is in a new task with the same name.",
    ],
    [
      "CONTENT_ON_OTHER_COMPUTER",
      "This task can't be opened here. Open it on the computer where it was created.",
    ],
  ])("offers no Retry where it can't help (%s)", (failureCode, message) => {
    epicSelectorsMockState.migration = {
      status: "error",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
      failureCode,
    };

    render(
      <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />,
    );

    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByTestId("epic-migration-retry-button")).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("offers no Retry for a task that is too large, and goes away once it is converted", async () => {
    epicSelectorsMockState.migration = {
      status: "error",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
      failureCode: "TOO_LARGE",
    };
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Task");
    const tree = () => (
      <div data-testid="epic-pane" className="relative">
        <div data-testid="epic-shell" data-epic-shell-root="true" />
        <EpicMigrationModal tabId={tabId} cloudChats={PENDING_CLOUD_CHATS} />
      </div>
    );
    const view = render(tree());

    expect(
      screen.getByText(
        "This task is too large to update right now. Nothing is lost, and it still opens in older versions.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    act(() => {
      screen.getByRole("button", { name: "Close" }).click();
    });
    expect(navigateMock).toHaveBeenCalledTimes(1);

    epicSelectorsMockState.migration = {
      status: "idle",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };
    view.rerender(tree());

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByTestId("epic-shell").getAttribute("inert")).toBeNull();
  });

  it("renders the viewer 'not allowed' state with a Close-tab button and no Retry", () => {
    epicSelectorsMockState.migration = {
      status: "not-allowed",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };

    render(
      <div data-testid="epic-pane" className="relative">
        <div data-testid="epic-shell" data-epic-shell-root="true" />
        <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />
      </div>,
    );

    expect(
      screen.getByRole("dialog", { name: "This task needs an update" }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("epic-migration-not-allowed-close-button"),
    ).toBeTruthy();
    // No retry affordance: this caller can never perform the migration.
    expect(screen.queryByTestId("epic-migration-retry-button")).toBeNull();
    // Shell stays blocked - the un-migrated epic must not be interacted with.
    expect(screen.getByTestId("epic-shell").getAttribute("inert")).toBe("");
  });

  it("gives focus back to a field inside the inerted epic shell when the migration ends", async () => {
    const tree = () => (
      <div data-testid="epic-pane" className="relative">
        <div data-testid="epic-shell" data-epic-shell-root="true">
          <input aria-label="Composer" />
        </div>
        <EpicMigrationModal tabId="tab-a" cloudChats={PENDING_CLOUD_CHATS} />
      </div>
    );
    const view = render(tree());
    const field = screen.getByRole("textbox", { name: "Composer" });
    field.focus();

    epicSelectorsMockState.migration = {
      status: "running",
      phase: "upload",
      chunksDone: 1,
      chunksTotal: 2,
    };
    view.rerender(tree());
    const modal = await screen.findByRole("dialog", {
      name: "Migrating your task",
    });
    const shell = screen.getByTestId("epic-shell");
    expect(shell.getAttribute("inert")).toBe("");
    expect(modal.contains(document.activeElement)).toBe(true);

    vi.useFakeTimers();
    epicSelectorsMockState.migration = {
      status: "idle",
      phase: null,
      chunksDone: 0,
      chunksTotal: 0,
    };
    view.rerender(tree());
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(shell.getAttribute("inert")).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});
