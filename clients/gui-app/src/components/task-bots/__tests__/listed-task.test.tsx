import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import {
  groupInputFromTask,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { mineFactory } from "@/components/layout/tabs/side-strip/__tests__/task-list-sections-world";
import { useListedTask } from "../listed-task";

const state = vi.hoisted(() => ({
  sessionHostId: null as string | null,
  answersByHost: new Map<string, ListTaskLight>(),
  localHomed: new Set<string>(),
  listed: new Map<string, TaskListGroupInput>(),
  isFetching: false,
  error: null as Error | null,
}));

vi.mock("@/lib/registries/epic-session-registry", async () => ({
  ...(
    await import("@/lib/registries/test-support/session-controller-load-stubs")
  ).EPIC_SESSION_REGISTRY_LOAD_STUBS,
  getEpicSessionHostId: () => state.sessionHostId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => hostId ?? "app-host",
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: string) => ({ hostId: client }),
}));
vi.mock("@/components/layout/tabs/side-strip/task-list-tab-rows", () => ({
  useTaskListing: () => ({ listed: state.listed, viewerId: "user-1" }),
}));
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: (
    client: string,
    taskIds: readonly string[],
  ) => {
    const answer = state.answersByHost.get(client);
    const found = answer === undefined ? [] : [[taskIds[0], answer] as const];
    return {
      tasksById: new Map(found),
      resolutionsById: new Map(found),
      pendingTaskIds: new Set(),
      homeAnsweredTaskIds: new Set(found.map(([id]) => id)),
      localHomedTaskIds: state.localHomed,
      isFetching: state.isFetching,
      error: state.error,
    };
  },
}));

beforeEach(() => {
  state.sessionHostId = null;
  state.answersByHost = new Map([["app-host", mineFactory("t1")]]);
  state.localHomed = new Set();
  state.listed = new Map();
  state.isFetching = false;
  state.error = null;
});
afterEach(cleanup);

describe("useListedTask", () => {
  it("reads the task on the computer serving its session, never on the app's", () => {
    state.sessionHostId = "host-b";
    const { result } = renderHook(() => useListedTask("t1"));
    expect(result.current.hostId).toBe("host-b");
    expect(result.current.row).toBeNull();
  });

  it("is reading while a cached answer refreshes, and failed when the refresh fails", () => {
    state.isFetching = true;
    const { result, rerender } = renderHook(() => useListedTask("t1"));
    expect(result.current.row?.kind).toBe("factory");
    expect(result.current.reading).toBe(true);

    state.isFetching = false;
    state.error = new Error("offline");
    rerender();
    expect(result.current.reading).toBe(false);
    expect(result.current.failed).toBe(true);
  });

  it("marks a task its computer keeps only on itself", () => {
    state.localHomed = new Set(["t1"]);
    const { result } = renderHook(() => useListedTask("t1"));
    expect(result.current.row?.homeLocal).toBe(true);
    expect(result.current.keptLocally).toBe(true);
  });

  it("goes by the task list for where a task is kept until its computer answers", () => {
    const row = groupInputFromTask(mineFactory("t1"));
    if (row === null) throw new Error("Missing task row");
    state.listed = new Map([["t1", { ...row, homeLocal: true }]]);
    const answers = state.answersByHost;
    state.answersByHost = new Map();
    const { result, rerender } = renderHook(() => useListedTask("t1"));
    expect(result.current.row).toBeNull();
    expect(result.current.keptLocally).toBe(true);

    state.answersByHost = answers;
    rerender();
    expect(result.current.keptLocally).toBe(false);
  });
});
