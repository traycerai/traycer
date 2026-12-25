import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useTrayProjectionStore } from "@/stores/tray/tray-projection-store";

const mocks = vi.hoisted(() => ({
  useHistoryQuery: vi.fn(),
}));

vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: mocks.useHistoryQuery,
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContexts: () => ({
    tasksById: new Map(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  }),
}));

import { observeOwnHistoryRecordChange } from "@/hooks/home/use-optimistic-activity-history-items";
import { useTrayEpicsSource } from "@/hooks/tray/use-tray-epics-source";

function historyItem(overrides: Partial<HistoryItem>): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: "history-epic-a",
    epicId: "epic-a",
    taskType: "epic",
    title: "Epic A",
    initialUserPrompt: "",
    createdAtMs: 100,
    updatedAtMs: 100,
    updatedLabel: "old",
    updatedBucket: "earlier",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
    ...overrides,
  };
}

function Source(): null {
  useTrayEpicsSource();
  return null;
}

describe("useTrayEpicsSource", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    mocks.useHistoryQuery.mockReset();
    useTrayProjectionStore.getState().reset();
  });

  it("lifts a row for own activity for ten minutes, without reading the list", async () => {
    vi.useFakeTimers();
    const refetchTasks = vi.fn(() => Promise.resolve(undefined));
    const items = [
      historyItem({ epicId: "epic-b", title: "Epic B", recentAtMs: 200 }),
      historyItem({ epicId: "epic-a", title: "Epic A", recentAtMs: 100 }),
    ];
    mocks.useHistoryQuery.mockReturnValue({
      data: { items },
      currentUserId: "user-tray",
      hostId: "host-1",
      activityRefreshScope: "tray-recent",
      refetchTasks,
    });
    const trayOrder = () =>
      useTrayProjectionStore.getState().epics.map((epic) => epic.epicId);
    render(<Source />);
    expect(trayOrder()).toEqual(["epic-b", "epic-a"]);

    act(() => {
      observeOwnHistoryRecordChange("user-tray", "epic-a", Date.now());
    });
    expect(trayOrder()).toEqual(["epic-a", "epic-b"]);

    // Past the activity layer's debounce and every retry it has, and short of
    // the ten minutes a stamp lasts.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9 * 60_000);
    });
    expect(trayOrder()).toEqual(["epic-a", "epic-b"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(trayOrder()).toEqual(["epic-b", "epic-a"]);
    expect(refetchTasks).not.toHaveBeenCalled();
  });
});
