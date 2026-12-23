import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";

/**
 * Test gap: the `structuralSharing` merge
 * (`keepAnsweredOverTransientUnknown`) is unit-tested against plain objects
 * elsewhere, but nothing drove it through TanStack's REAL `useQueries` +
 * `combine` pipeline, where it actually has to run as the option TanStack
 * calls on every settled fetch. This is that drive: a real host client fake
 * (same shape as `use-epic-task-pinned-states-unverified-probe.test.tsx`'s
 * `makeClient`), a REAL `useHostQueries` (not mocked away, unlike that
 * probe's harness), and the real `useEpicTaskPinnedStates` +
 * `useRetryUnansweredTaskPinReading` pair.
 *
 * No local-homed epics are registered, so `useLocalHomedOpenTaskRows` and
 * `overlayLocalHomedPinnedStates` both run over an empty population and are
 * inert - this drives the CLOUD arm alone, which is what the fix touches.
 */

const HOST_ID = "host-1";
const USER_ID = "user-1";

interface GetTaskContextsParams {
  readonly taskIds: ReadonlyArray<string>;
}

const transport = vi.hoisted(() => {
  const state: {
    dispatched: Array<{ taskIds: ReadonlyArray<string> }>;
  } = { dispatched: [] };
  return state;
});

let respondFirst: ((value: GetTaskContextsResponse) => void) | null = null;

function listTaskLight(epicId: string, pinned: boolean): ListTaskLight {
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
        status: "draft",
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
    pinned,
  };
}

function response(
  entries: Readonly<Record<string, { pinned: boolean } | "unknown">>,
): GetTaskContextsResponse {
  const tasks: GetTaskContextsResponse["tasks"] = {};
  for (const [epicId, value] of Object.entries(entries)) {
    tasks[epicId] =
      value === "unknown"
        ? { status: "unknown", reason: "transport" }
        : { status: "found", task: listTaskLight(epicId, value.pinned) };
  }
  return { tasks, localHomedTaskIds: undefined };
}

const mockClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContextUserId: (): string | null => USER_ID,
  requestWithSignal: (
    _method: string,
    params: unknown,
  ): Promise<GetTaskContextsResponse> => {
    const { taskIds } = params as GetTaskContextsParams;
    transport.dispatched.push({ taskIds });
    if (transport.dispatched.length === 1) {
      // The strip's first read: epic-a resolves, epic-b does not. Held open
      // so the ABSENT-while-in-flight assertion below has a real window to
      // land in, rather than racing the same microtask that started it.
      return new Promise<GetTaskContextsResponse>((resolve) => {
        respondFirst = resolve;
      });
    }
    // The retry's re-ask: epic-b now resolves, and epic-a - already
    // answered - comes back transiently `unknown`. This is exactly the
    // structural-sharing case: epic-a's earlier `found` must survive it.
    return Promise.resolve(
      response({ "epic-a": "unknown", "epic-b": { pinned: true } }),
    );
  },
};

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useHostClient: () => mockClient,
    useHostBinding: () => ({
      hostId: HOST_ID,
      hostClient: {
        ...mockClient,
        createRequesterForHostId: () => null,
      },
    }),
  };
});

import {
  useEpicTaskPinnedStates,
  useRetryUnansweredTaskPinReading,
} from "@/hooks/epic/use-epic-task-pinned-states-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const PROFILE = { userId: USER_ID, userName: "U", email: "u@example.com" };
const CONTEXT = { userId: USER_ID, username: "U" };

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("useEpicTaskPinnedStates + useRetryUnansweredTaskPinReading - real useQueries, structural-sharing integration", () => {
  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    transport.dispatched.length = 0;
    respondFirst = null;
  });

  it("keeps epic-a's earlier `found` reading across a retry that answers epic-b but re-asks epic-a as `unknown`", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const epicIds = ["epic-a", "epic-b"];

    const { result } = renderHook(
      () => ({
        pinnedStates: useEpicTaskPinnedStates(epicIds),
        retry: useRetryUnansweredTaskPinReading(epicIds),
      }),
      { wrapper: makeWrapper(queryClient) },
    );

    // In flight: the batch has not settled, so both ids are absent - not a
    // `pinnedKnown: false` filler, which is reserved for a SETTLED miss.
    expect(result.current.pinnedStates.get("epic-a")).toBeUndefined();
    expect(result.current.pinnedStates.get("epic-b")).toBeUndefined();
    expect(transport.dispatched).toHaveLength(1);

    respondFirst?.(
      response({ "epic-a": { pinned: true }, "epic-b": "unknown" }),
    );

    await waitFor(() => {
      expect(result.current.pinnedStates.get("epic-a")?.pinnedKnown).toBe(true);
    });
    expect(result.current.pinnedStates.get("epic-a")).toEqual({
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
    // Settled without an answer for epic-b: the unanswered filler, not
    // absence.
    expect(result.current.pinnedStates.get("epic-b")).toEqual({
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: false,
    });

    // The menu-open retry for epic-b, whose re-ask answers epic-b but comes
    // back `unknown` for the already-answered epic-a.
    result.current.retry("epic-b");

    await waitFor(() => {
      expect(result.current.pinnedStates.get("epic-b")?.pinnedKnown).toBe(true);
    });
    expect(result.current.pinnedStates.get("epic-b")).toEqual({
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
    // The structural-sharing merge: epic-a's reading survives the transient
    // `unknown` the retry's OWN response carried for it.
    expect(result.current.pinnedStates.get("epic-a")).toEqual({
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
    expect(transport.dispatched).toHaveLength(2);
  });
});

describe("useEpicTaskPinnedStates while a changed task list is being asked", () => {
  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    vi.restoreAllMocks();
  });

  /** Holds every `epic.getTaskContexts` request until the case answers it. */
  function holdRequests(): Array<(value: GetTaskContextsResponse) => void> {
    const held: Array<(value: GetTaskContextsResponse) => void> = [];
    vi.spyOn(mockClient, "requestWithSignal").mockImplementation(
      () =>
        new Promise<GetTaskContextsResponse>((resolve) => {
          held.push(resolve);
        }),
    );
    return held;
  }

  async function renderAnswered() {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const held = holdRequests();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = renderHook(
      (epicIds: ReadonlyArray<string>) => useEpicTaskPinnedStates(epicIds),
      {
        initialProps: ["epic-a", "epic-b"],
        wrapper: makeWrapper(queryClient),
      },
    );
    act(() => {
      held[0]?.(
        response({
          "epic-a": { pinned: true },
          "epic-b": { pinned: false },
        }),
      );
    });
    await waitFor(() => {
      expect(view.result.current.get("epic-b")?.pinnedKnown).toBe(true);
    });
    return { ...view, held };
  }

  it("keeps the open tasks' readings until the new batch answers", async () => {
    const { result, rerender, held } = await renderAnswered();

    rerender(["epic-a", "epic-b", "epic-c"]);

    expect(held).toHaveLength(2);
    expect(result.current.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    expect(result.current.get("epic-c")).toBeUndefined();

    act(() => {
      held[1]?.(
        response({
          "epic-a": { pinned: false },
          "epic-b": { pinned: false },
          "epic-c": { pinned: true },
        }),
      );
    });
    await waitFor(() => {
      expect(result.current.get("epic-c")?.pinned).toBe(true);
    });
    expect(result.current.get("epic-a")?.pinned).toBe(false);
  });

  it("leaves a newly opened task absent while the host cannot run the batch", async () => {
    const { result, rerender, held } = await renderAnswered();
    // No request context, as mid-reconnect: the re-chunked query is disabled.
    vi.spyOn(mockClient, "getRequestContextUserId").mockReturnValue(null);

    rerender(["epic-a", "epic-b", "epic-c"]);

    expect(held).toHaveLength(1);
    expect(result.current.get("epic-a")).toMatchObject({
      pinned: true,
      pinnedKnown: true,
    });
    expect(result.current.get("epic-b")).toMatchObject({
      pinned: false,
      pinnedKnown: true,
    });
    // Nobody was asked, so the menu keeps loading rather than "unknown".
    expect(result.current.get("epic-c")).toBeUndefined();
  });

  it("never stands in an answer the account got through another host", () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const held = holdRequests();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(
      hostQueryKeys.epicTaskContexts("host-2", USER_ID, ["epic-a"]),
      response({ "epic-a": { pinned: true } }),
    );

    const { result } = renderHook(() => useEpicTaskPinnedStates(["epic-a"]), {
      wrapper: makeWrapper(queryClient),
    });

    expect(held).toHaveLength(1);
    expect(result.current.size).toBe(0);
  });

  it("never stands one account's readings in for another's", async () => {
    const { result, held } = await renderAnswered();

    act(() => {
      useAuthStore
        .getState()
        .setSignedIn(
          { ...PROFILE, userId: "user-2" },
          { ...CONTEXT, userId: "user-2" },
          [],
        );
    });

    expect(held).toHaveLength(2);
    expect(result.current.size).toBe(0);
  });
});
