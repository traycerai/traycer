import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useListedTask } from "../listed-task";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeLightTask(input: {
  readonly id: string;
  readonly role: "owner" | "editor" | "viewer" | null;
  readonly home: "cloud" | "local";
}): ListTaskLight {
  return {
    epic: {
      light: {
        id: input.id,
        title: `Task ${input.id}`,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "viewer-1",
        version: "1.0.0",
      },
      permission:
        input.role === null
          ? null
          : {
              role: input.role,
              accessType: "direct",
              userId: "viewer-1",
              grantedBy: "viewer-1",
              grantedAt: 0,
            },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: input.home,
    kind: "task",
  };
}

const state = vi.hoisted(() => ({
  hostId: "host-a" as string | null,
  listedViewerId: "viewer-1" as string | null,
  tasksById: new Map<string, ListTaskLight>(),
  resolutionsById: new Map<string, unknown>(),
  pendingTaskIds: new Set<string>(),
  homeAnsweredTaskIds: new Set<string>(),
  localHomedTaskIds: new Set<string>(),
  isFetching: false,
  latestSuccessAt: 1000,
  error: null as Error | null,
  refetchSettledCalls: [] as Deferred<boolean>[],
}));

vi.mock("@/lib/host", () => ({
  useOptionalHostClient: () => ({ id: "following-client" }),
  useHostBinding: () => ({}),
}));

vi.mock("@/lib/host/binding-host-client", () => ({
  resolveNamedHostClient: () => ({ id: "named-client" }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: state.hostId,
    requestContextUserId: state.listedViewerId,
    isReady: state.hostId !== null && state.listedViewerId !== null,
    hasRpcEndpoint: state.hostId !== null,
    canExecute: state.hostId !== null && state.listedViewerId !== null,
  }),
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: () => ({
    tasksById: state.tasksById,
    resolutionsById: state.resolutionsById,
    pendingTaskIds: state.pendingTaskIds,
    homeAnsweredTaskIds: state.homeAnsweredTaskIds,
    localHomedTaskIds: state.localHomedTaskIds,
    isFetching: state.isFetching,
    latestSuccessAt: state.latestSuccessAt,
    error: state.error,
    refetch: () => Promise.resolve(),
    refetchSettled: () => {
      const next = deferred<boolean>();
      state.refetchSettledCalls.push(next);
      return next.promise;
    },
    refetchBatches: [],
  }),
}));

function Probe(props: { readonly taskId: string }): ReactNode {
  const listed = useListedTask(props.taskId);
  return (
    <div
      data-testid="probe"
      data-reading={String(listed.reading)}
      data-failed={String(listed.failed)}
      data-can-edit={String(listed.canEditKind)}
      data-rights-unknown={String(listed.rightsUnknown)}
      data-host={listed.hostId ?? ""}
    />
  );
}

function seedCachedTask(input: {
  readonly id: string;
  readonly role: "owner" | "editor" | "viewer" | null;
  readonly home: "cloud" | "local";
}): void {
  const task = makeLightTask(input);
  state.tasksById = new Map([[input.id, task]]);
  state.resolutionsById = new Map([[input.id, { kind: "found" }]]);
  state.homeAnsweredTaskIds = new Set([input.id]);
  state.localHomedTaskIds =
    input.home === "local" ? new Set([input.id]) : new Set();
}

beforeEach(() => {
  state.hostId = "host-a";
  state.listedViewerId = "viewer-1";
  state.tasksById = new Map();
  state.resolutionsById = new Map();
  state.pendingTaskIds = new Set();
  state.homeAnsweredTaskIds = new Set();
  state.localHomedTaskIds = new Set();
  state.isFetching = false;
  state.latestSuccessAt = 1000;
  state.error = null;
  state.refetchSettledCalls = [];
  useAuthStore.getState().setSignedIn(
    {
      userId: "viewer-1",
      userName: "Ada",
      email: "ada@example.com",
      avatarUrl: null,
    },
    { userId: "viewer-1", username: "ada" },
    [],
  );
});

afterEach(() => {
  cleanup();
});

describe("useListedTask", () => {
  it("stays in reading state on warm-cache first paint until refetchSettled succeeds", async () => {
    seedCachedTask({ id: "task-1", role: "owner", home: "cloud" });
    render(<Probe taskId="task-1" />);

    expect(screen.getByTestId("probe").dataset.reading).toBe("true");
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    expect(state.refetchSettledCalls).toHaveLength(1);

    await act(async () => {
      state.refetchSettledCalls[0].resolve(true);
      await state.refetchSettledCalls[0].promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.failed).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
    });
  });

  it("clears reading to a terminal failed disabled state when warm-cache refresh fails", async () => {
    seedCachedTask({ id: "task-1", role: "owner", home: "cloud" });
    render(<Probe taskId="task-1" />);

    expect(screen.getByTestId("probe").dataset.reading).toBe("true");
    expect(state.refetchSettledCalls).toHaveLength(1);

    await act(async () => {
      state.refetchSettledCalls[0].resolve(false);
      await state.refetchSettledCalls[0].promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.failed).toBe("true");
      expect(screen.getByTestId("probe").dataset.rightsUnknown).toBe("true");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    });
  });

  it("ignores stale refetch completion after an in-flight peer change", async () => {
    seedCachedTask({ id: "task-1", role: "owner", home: "cloud" });
    const view = render(<Probe taskId="task-1" />);
    expect(state.refetchSettledCalls).toHaveLength(1);

    state.hostId = "host-b";
    view.rerender(<Probe taskId="task-1" />);
    expect(state.refetchSettledCalls).toHaveLength(2);

    // Resolving the stale host-a refresh must not unlock host-b.
    await act(async () => {
      state.refetchSettledCalls[0].resolve(true);
      await state.refetchSettledCalls[0].promise;
    });
    expect(screen.getByTestId("probe").dataset.reading).toBe("true");
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");

    await act(async () => {
      state.refetchSettledCalls[1].resolve(true);
      await state.refetchSettledCalls[1].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
      expect(screen.getByTestId("probe").dataset.host).toBe("host-b");
    });
  });

  it("handles viewer hydration without altering hook order and refreshes once hydrated", async () => {
    state.listedViewerId = null;
    useAuthStore.setState({
      status: "signed-in",
      profile: null,
    });
    seedCachedTask({ id: "task-1", role: "owner", home: "cloud" });

    const view = render(<Probe taskId="task-1" />);
    expect(state.refetchSettledCalls).toHaveLength(0);

    act(() => {
      useAuthStore.getState().setSignedIn(
        {
          userId: "viewer-1",
          userName: "Ada",
          email: "ada@example.com",
          avatarUrl: null,
        },
        { userId: "viewer-1", username: "ada" },
        [],
      );
    });
    view.rerender(<Probe taskId="task-1" />);

    expect(state.refetchSettledCalls).toHaveLength(1);
    await act(async () => {
      state.refetchSettledCalls[0].resolve(true);
      await state.refetchSettledCalls[0].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
    });
  });

  it("disables canEditKind when permission is revoked or home is local, while legacy viewer maps to editable", async () => {
    // Revoked / missing permission disables edit rights even after refresh succeeds.
    seedCachedTask({ id: "task-1", role: null, home: "cloud" });
    const view = render(<Probe taskId="task-1" />);
    await act(async () => {
      state.refetchSettledCalls[0].resolve(true);
      await state.refetchSettledCalls[0].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    });

    // Legacy `viewer` maps to `editor` via `grantedRole`.
    seedCachedTask({ id: "task-viewer", role: "viewer", home: "cloud" });
    view.rerender(<Probe taskId="task-viewer" />);
    await act(async () => {
      state.refetchSettledCalls[1].resolve(true);
      await state.refetchSettledCalls[1].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
    });

    // Local-home rows cannot mutate cloud kind.
    seedCachedTask({ id: "task-2", role: "owner", home: "local" });
    view.rerender(<Probe taskId="task-2" />);
    await act(async () => {
      state.refetchSettledCalls[2].resolve(true);
      await state.refetchSettledCalls[2].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    });
  });

  it("does not reuse an earlier A settlement on first paint after A -> pending B -> A, nor across auth loss and restoration", async () => {
    seedCachedTask({ id: "task-a", role: "owner", home: "cloud" });
    const view = render(<Probe taskId="task-a" />);
    expect(state.refetchSettledCalls).toHaveLength(1);
    await act(async () => {
      state.refetchSettledCalls[0].resolve(true);
      await state.refetchSettledCalls[0].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
    });

    // Switch to B while B's refresh stays pending, then return to warm A.
    seedCachedTask({ id: "task-b", role: "owner", home: "cloud" });
    view.rerender(<Probe taskId="task-b" />);
    expect(state.refetchSettledCalls).toHaveLength(2);
    expect(screen.getByTestId("probe").dataset.reading).toBe("true");

    seedCachedTask({ id: "task-a", role: "owner", home: "cloud" });
    view.rerender(<Probe taskId="task-a" />);
    // Must start disabled/reading on first paint back on warm A until the new refresh settles.
    expect(screen.getByTestId("probe").dataset.reading).toBe("true");
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    expect(state.refetchSettledCalls).toHaveLength(3);

    await act(async () => {
      state.refetchSettledCalls[2].resolve(true);
      await state.refetchSettledCalls[2].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
    });

    // Losing and restoring cloud authorization must require a new refresh too.
    act(() => {
      useAuthStore.setState({ status: "signed-out" });
    });
    view.rerender(<Probe taskId="task-a" />);
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");

    act(() => {
      useAuthStore.getState().setSignedIn(
        {
          userId: "viewer-1",
          userName: "Ada",
          email: "ada@example.com",
          avatarUrl: null,
        },
        { userId: "viewer-1", username: "ada" },
        [],
      );
    });
    view.rerender(<Probe taskId="task-a" />);
    expect(screen.getByTestId("probe").dataset.reading).toBe("true");
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    expect(state.refetchSettledCalls).toHaveLength(4);

    await act(async () => {
      state.refetchSettledCalls[3].resolve(true);
      await state.refetchSettledCalls[3].promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.reading).toBe("false");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
    });
  });

  it("clears refreshFailed once a later successful read advances latestSuccessAt, while keeping warm-cache failure locked until then", async () => {
    seedCachedTask({ id: "task-1", role: "owner", home: "cloud" });
    state.latestSuccessAt = 1000;
    const view = render(<Probe taskId="task-1" />);

    await act(async () => {
      state.refetchSettledCalls[0].resolve(false);
      await state.refetchSettledCalls[0].promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("probe").dataset.failed).toBe("true");
      expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");
    });

    // Without a newer successful fetch, warm cached data remains locked in failed state.
    view.rerender(<Probe taskId="task-1" />);
    expect(screen.getByTestId("probe").dataset.failed).toBe("true");
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("false");

    // Once a subsequent context fetch succeeds cleanly, refreshFailed clears.
    state.latestSuccessAt = 2000;
    state.error = null;
    view.rerender(<Probe taskId="task-1" />);
    expect(screen.getByTestId("probe").dataset.failed).toBe("false");
    expect(screen.getByTestId("probe").dataset.rightsUnknown).toBe("false");
    expect(screen.getByTestId("probe").dataset.canEdit).toBe("true");
  });
});
