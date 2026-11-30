import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import {
  groupTaskList,
  taskListEnvironments,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useOpenTaskFacts } from "@/components/layout/tabs/side-strip/task-list-tab-rows";
import { useAuthStore } from "@/stores/auth/auth-store";
import { FactoryMenuItem } from "../factory-offer-dialog";
import { useListedTask } from "../listed-task";

/**
 * A task opened by a link that no loaded page of the task list names is read
 * by id. A factory read that way is still a factory.
 */

const HOST_ID = "host-test";
const USER_ID = "user-test";
const FACTORY_ID = "epic-factory";
const PLAIN_ID = "epic-plain";

const request = vi.fn();
const mockHostClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: () => USER_ID,
  onChange: () => () => undefined,
  request,
  requestWithSignal: request,
};

const openTask = vi.hoisted(() => ({ epicId: "" }));

vi.mock("@/lib/host", () => ({
  useHostClient: () => mockHostClient,
  useHostRuntimeClient: () => mockHostClient,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: HOST_ID,
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: USER_ID,
  }),
}));
// No loaded page of the list names either task.
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: [],
    currentUserId: USER_ID,
    hostId: HOST_ID,
  }),
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ epicId: openTask.epicId, hostId: HOST_ID }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));

function listTaskLight(id: string): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: id,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  };
}

/** The host's answer: the factory's kind rides beside its row; the plain task's row has none, as an older host answers. */
function answer(taskIds: readonly string[]): GetTaskContextsResponse {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  for (const id of taskIds) {
    tasks[id] = { status: "found", task: listTaskLight(id) };
  }
  return {
    tasks,
    taskKindByTaskId: taskIds.includes(FACTORY_ID)
      ? {
          [FACTORY_ID]: {
            kind: "factory",
            appearance: { color: "green", mascot: null },
          },
        }
      : undefined,
  };
}

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

/** What the task's own read says it is, drawn beside the panel's menu. */
function ReadKind(props: { readonly taskId: string }): ReactNode {
  return (
    <span data-testid="read-kind">
      {useListedTask(props.taskId)?.kind ?? "unread"}
    </span>
  );
}

function renderPanelMenu(taskId: string): void {
  openTask.epicId = taskId;
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <ReadKind taskId={taskId} />
        <FactoryMenuItem />
      </DropdownMenuContent>
    </DropdownMenu>,
    { wrapper },
  );
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
  request.mockImplementation((method: string, params: unknown) => {
    if (method !== "epic.getTaskContexts") {
      return Promise.reject(new Error(`unexpected method: ${method}`));
    }
    return Promise.resolve(answer((params as { taskIds: string[] }).taskIds));
  });
});

afterEach(() => {
  cleanup();
  request.mockReset();
  useAuthStore.getState().setSignedOut();
});

describe("a factory opened by a link", () => {
  it("sits under Factories in the task list", async () => {
    const { result } = renderHook(() => useOpenTaskFacts([FACTORY_ID]), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.byId.get(FACTORY_ID)).toBeDefined();
    });
    const model = groupTaskList({
      rows: [...result.current.byId.values()],
      environments: taskListEnvironments([], "Ada's Mac"),
      viewerId: USER_ID,
      tickedIds: new Set(),
      openTaskId: FACTORY_ID,
    });
    expect(
      model.categories.map((category) => [
        category.kind,
        category.sections.flatMap((section) =>
          section.rows.map((row) => row.id),
        ),
      ]),
    ).toEqual([
      ["factory", [FACTORY_ID]],
      ["task", []],
    ]);
    expect(result.current.byId.get(FACTORY_ID)?.badgeColor).toBe("green");
  });

  it("is not offered to be made a factory", async () => {
    renderPanelMenu(FACTORY_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("factory");
    });
    expect(
      screen.queryByRole("menuitem", { name: "Make this task a factory" }),
    ).toBeNull();
  });

  it("leaves a task whose read names no kind a task, which is offered", async () => {
    renderPanelMenu(PLAIN_ID);
    await waitFor(() => {
      expect(screen.getByTestId("read-kind").textContent).toBe("task");
    });
    expect(
      screen.getByRole("menuitem", { name: "Make this task a factory" }),
    ).toBeTruthy();
  });
});
