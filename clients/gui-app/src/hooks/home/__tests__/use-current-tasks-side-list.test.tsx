/**
 * What Home still lists beside the side task list: `useCurrentTasks` says which
 * tasks that list has a row for, and `withoutListedTasks` takes them out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { publishAgentActivity } from "@/__tests__/agent-activity-harness";
import { useCurrentTasks } from "@/hooks/home/use-current-tasks";
import { withoutListedTasks } from "@/lib/home/current-tasks";

const state = vi.hoisted(() => {
  const value: {
    firstPage: ListTaskLight[];
    pinned: ListTaskLight[];
    pinnedError: Error | null;
    openEpicIds: string[];
  } = { firstPage: [], pinned: [], pinnedError: null, openEpicIds: [] };
  return value;
});

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => {
  const answers = new Map<ListTaskLight[], object>();
  return {
    useCloudEpicTasksQuery: () => {
      let query = answers.get(state.firstPage);
      if (query === undefined) {
        query = {
          data: { tasks: state.firstPage, hasMore: false },
          isPending: false,
          isPlaceholderData: false,
        };
        answers.set(state.firstPage, query);
      }
      return {
        query,
        hostId: "host-1",
        currentUserId: "user-1",
        isCloudPagePending: false,
        initialLegRefused: false,
      };
    },
  };
});

vi.mock("@/hooks/epic/use-epic-list-pinned-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-list-pinned-query")
    >();
  return {
    ...actual,
    useEpicListPinned: () => ({
      data:
        state.pinnedError === null
          ? { version: "1", tasks: state.pinned }
          : undefined,
      error: state.pinnedError,
      isError: state.pinnedError !== null,
      isSuccess: state.pinnedError === null,
      isPending: false,
      isPlaceholderData: false,
    }),
    useEpicListPinnedPeerId: () => "host-1",
  };
});

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-1",
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => {
  const none = {
    tasksById: new Map<string, never>(),
    localHomedTaskIds: new Set<string>(),
    isFetching: false,
  };
  return { useEpicGetTaskContexts: () => none };
});

vi.mock("@/hooks/epic/use-epic-task-pinned-states-query", () => {
  const none = {
    tasks: [],
    pinnedStates: new Map<string, boolean>(),
    hostIds: new Map<string, string>(),
    isFetching: false,
    hasError: false,
    refetchFailed: () => undefined,
  };
  return { useLocalHomedOpenTaskRows: () => none };
});

vi.mock("@/hooks/home/use-open-tab-epic-ids", () => ({
  useOpenTabEpicIds: () => state.openEpicIds,
}));

function task(epicId: string, pinned: boolean): ListTaskLight {
  return {
    epic: {
      light: {
        id: epicId,
        title: epicId,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "in_progress",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "user-1",
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    phase: null,
    pinned,
  };
}

function unlisted() {
  const { result } = renderHook(() => useCurrentTasks());
  const { groups, sideListEpicIds } = result.current;
  const left = withoutListedTasks(groups, sideListEpicIds);
  return {
    inProgress: left.inProgress.map((item) => item.epicId),
    pinned: left.pinned.map((item) => item.epicId),
    open: left.open.map((item) => item.epicId),
  };
}

function setRunning(epicIds: readonly string[]): void {
  publishAgentActivity([
    {
      hostId: null,
      byEpic: Object.fromEntries(
        epicIds.map((epicId) => [
          epicId,
          { working: ["agent-1"], turn: ["agent-1"] },
        ]),
      ),
    },
  ]);
}

beforeEach(() => {
  state.firstPage = [];
  state.pinned = [];
  state.pinnedError = null;
  state.openEpicIds = [];
});

afterEach(cleanup);

describe("tasks the side task list already shows", () => {
  it("leaves out open and pinned tasks, running or not, and keeps a running task with no tab", () => {
    state.firstPage = [
      task("open-idle", false),
      task("open-running", false),
      task("pinned-running", true),
      task("running-no-tab", false),
    ];
    state.pinned = [task("pinned-idle", true), task("pinned-running", true)];
    state.openEpicIds = ["open-idle", "open-running"];
    setRunning(["open-running", "pinned-running", "running-no-tab"]);

    expect(unlisted()).toEqual({
      inProgress: ["running-no-tab"],
      pinned: [],
      open: [],
    });
  });

  it("keeps an old host's pins, which the side list has no rows for", () => {
    state.firstPage = [task("old-pin", true), task("open-pin", true)];
    state.pinnedError = new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "epic.listPinned is not supported",
      requestId: "request-1",
      method: "epic.listPinned",
      fatalDetails: null,
    });
    state.openEpicIds = ["open-pin"];

    expect(unlisted()).toEqual({
      inProgress: [],
      pinned: ["old-pin"],
      open: [],
    });
  });
});
