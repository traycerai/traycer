import {
  focusManager,
  QueriesObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  resetNegotiatedManifests,
  recordNegotiatedHostManifest,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentStatusResponseV12,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import {
  useRegisteredHostEnvironmentAnswers,
  useRegisteredHostEnvironmentStatuses,
} from "@/hooks/environment/use-registered-host-environment-statuses";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostListKeyIdentity } from "@/hooks/environment/environment-host-list-key";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { queryKeys } from "@/lib/query-keys";

const binding = vi.hoisted(
  (): {
    hostClient: HostClient<HostRpcRegistry> | null;
    replacement?: { hostClient: HostClient<HostRpcRegistry> };
  } => ({
    hostClient: null,
  }),
);
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    binding.replacement ?? (binding.hostClient === null ? null : binding),
}));
afterEach(() => {
  cleanup();
  binding.hostClient = null;
  delete binding.replacement;
  resetNegotiatedManifests();
});

it("keeps the answers observer on equal computer inputs and uses a new route immediately", async () => {
  const hostId = "moving-computer";
  const read = vi.fn(() => environmentStatusFixture({}));
  const replacement = vi.fn(() => environmentStatusFixture({}));
  const clientFor = (handler: typeof read) =>
    buildEnvironmentClient({
      hostId,
      handlers: { "environment.status": handler },
    }).client;
  binding.hostClient = clientFor(read);
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 2 },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const key = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
  const setQueries = vi.spyOn(QueriesObserver.prototype, "setQueries");
  try {
    const first = [{ hostId, connectable: true, label: "first" }];
    const hook = renderHook(
      (rows: typeof first) => useRegisteredHostEnvironmentAnswers(rows),
      {
        initialProps: first,
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() =>
      expect(hook.result.current.get(hostId)).toEqual(
        environmentStatusFixture({}),
      ),
    );
    const held = hook.result.current;
    setQueries.mockClear();
    hook.rerender(first);
    hook.rerender([{ hostId, connectable: true, label: "renamed" }]);
    expect(hook.result.current).toBe(held);
    expect(setQueries).not.toHaveBeenCalled();

    hook.rerender([{ hostId, connectable: false, label: "renamed" }]);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: key });
    });
    expect(read).toHaveBeenCalledTimes(1);
    hook.rerender(first);
    binding.replacement = { hostClient: clientFor(replacement) };
    hook.rerender(first);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: key });
    });
    expect(replacement).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    const prior = useAuthStore.getState();
    try {
      setQueries.mockClear();
      act(() =>
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: "other", username: "Ada" },
        }),
      );
      await waitFor(() => expect(setQueries).toHaveBeenCalled());
      expect(replacement).toHaveBeenCalledTimes(1);
    } finally {
      act(() => useAuthStore.setState(prior, true));
    }
    hook.rerender([]);
    expect(hook.result.current.size).toBe(0);
  } finally {
    setQueries.mockRestore();
  }
});

it("follows new directory and placement evidence with the same answers inputs", async () => {
  const hostId = "same-computer";
  const viewer = "viewer";
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const environmentId = "first";
  const placement = environmentCloudQuery(
    "environment.host.list",
    { environmentId },
    viewer,
    hostListKeyIdentity("listed"),
  ).queryKey;
  queryClient.setQueryData(
    environmentCloudQuery("environment.list", {}, viewer, []).queryKey,
    { environments: [{ environmentId }] },
  );
  queryClient.setQueryData(placement, {
    hosts: [{ hostId, kind: "personal" }],
  });
  let reads = 0;
  const fixture = buildEnvironmentClient({
    hostId,
    handlers: {
      "environment.status": () => {
        reads += 1;
        if (reads === 1) throw new Error("unavailable");
        return environmentStatusFixture({ bindingGeneration: reads });
      },
    },
  });
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 2 },
  });
  let publish: () => void = () => undefined;
  let entry = hostEntryFixture(hostId);
  const route = {
    hostClient: fixture.client,
    directory: {
      findById: () => entry,
      onChange: (listener: () => void) => {
        publish = listener;
        return {
          dispose: () => {
            publish = () => undefined;
          },
        };
      },
    },
  };
  binding.replacement = route;
  const prior = useAuthStore.getState();
  try {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: viewer, username: "Ada" },
    });
    const hosts = [{ hostId, connectable: true }];
    const hook = renderHook(() => useRegisteredHostEnvironmentAnswers(hosts), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    const key = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
      hostId,
      "environment.status",
      {},
    );
    await waitFor(() =>
      expect(queryClient.getQueryState(key)?.status).toBe("error"),
    );
    entry = { ...entry, websocketUrl: "ws://127.0.0.1:1" };
    act(() => publish());
    const expectAnswer = (generation: number) =>
      waitFor(() =>
        expect(hook.result.current.get(hostId)?.bindingGeneration).toBe(
          generation,
        ),
      );
    await expectAnswer(2);
    entry = { ...entry, owner: { kind: "user", id: viewer } };
    act(() => publish());
    await expectAnswer(3);
    act(() => {
      queryClient.setQueryData(placement, { hosts: [] });
    });
    await expectAnswer(4);
    hook.unmount();
  } finally {
    act(() => useAuthStore.setState(prior, true));
  }
});

it("re-enables a failed status observer when the route returns", async () => {
  const hostId = "reconnected-host";
  let reads = 0;
  const answer = environmentStatusFixture({});
  binding.hostClient = buildEnvironmentClient({
    hostId,
    handlers: {
      "environment.status": () => {
        reads += 1;
        if (reads === 1) throw new Error("status unavailable");
        return answer;
      },
    },
  }).client;
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 2 },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const queryKey = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
  const hook = renderHook(
    ({ connectable }: { readonly connectable: boolean }) =>
      useRegisteredHostEnvironmentStatuses([{ hostId, connectable }]),
    {
      initialProps: { connectable: true },
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() =>
    expect(hook.result.current.failedHostIds.has(hostId)).toBe(true),
  );
  hook.rerender({ connectable: false });
  await act(async () => {
    await queryClient.refetchQueries({ queryKey });
  });
  expect(reads).toBe(1);
  hook.rerender({ connectable: true });
  await waitFor(() =>
    expect(hook.result.current.statuses.get(hostId)).toEqual(answer),
  );
  expect(hook.result.current.failedHostIds.size).toBe(0);
  expect(reads).toBe(2);
});

it("keeps a failed computer failed, and the answers reader still, while it is asked again", async () => {
  const hostId = "failing-host";
  let reads = 0;
  let failSecondRead: () => void = () => undefined;
  const answer = environmentStatusFixture({});
  binding.hostClient = buildEnvironmentClient({
    hostId,
    handlers: {
      "environment.status": () => {
        reads += 1;
        if (reads === 1) throw new Error("status unavailable");
        if (reads === 2) {
          return new Promise<EnvironmentStatusResponseV14>(
            (_resolve, reject) => {
              failSecondRead = () => reject(new Error("status unavailable"));
            },
          );
        }
        return answer;
      },
    },
  }).client;
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 2 },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const queryKey = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hosts = [{ hostId, connectable: true }];
  let answerRenders = 0;
  const answers = renderHook(
    () => {
      answerRenders += 1;
      return useRegisteredHostEnvironmentAnswers(hosts);
    },
    { wrapper },
  );
  const statuses = renderHook(
    () => useRegisteredHostEnvironmentStatuses(hosts),
    { wrapper },
  );
  await waitFor(() =>
    expect(statuses.result.current.failedHostIds.has(hostId)).toBe(true),
  );
  const held = answers.result.current;
  const rendersBefore = answerRenders;

  let asked: Promise<void> = Promise.resolve();
  act(() => {
    asked = queryClient.refetchQueries({ queryKey });
  });
  await waitFor(() =>
    expect(queryClient.getQueryState(queryKey)?.status).toBe("pending"),
  );
  expect(statuses.result.current.failedHostIds.has(hostId)).toBe(true);
  await act(async () => {
    failSecondRead();
    await asked;
  });
  await waitFor(() =>
    expect(statuses.result.current.failedHostIds.has(hostId)).toBe(true),
  );
  expect(answerRenders).toBe(rendersBefore);
  expect(answers.result.current).toBe(held);

  await act(() => queryClient.refetchQueries({ queryKey }));
  await waitFor(() =>
    expect(answers.result.current.get(hostId)).toEqual(answer),
  );
  expect(answers.result.current).not.toBe(held);
});

describe("status polling while a computer's move runs", () => {
  const MOVED_HOST = "moved-host";
  const RESTING_HOST = "resting-host";

  beforeEach(() => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
  });
  afterEach(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  function answer(
    planes: "local" | "moved",
    move: "running" | "done" | null,
  ): EnvironmentStatusResponseV14 {
    return environmentStatusFixture({
      planes: { records: planes, broker: planes, room: planes },
      move:
        move === null
          ? null
          : {
              attemptId: "attempt-1",
              acceptanceId: "acceptance-1",
              state: move,
              target: { kind: "personal" },
            },
    });
  }

  function useSettingsStatuses(
    hosts: { hostId: string; connectable: boolean }[],
  ) {
    return useRegisteredHostEnvironmentStatuses(hosts).statuses;
  }

  function mountStatuses(
    hostIds: readonly string[],
    answerForRead: (read: number) => EnvironmentStatusResponseV14,
  ) {
    return mountRows(hostIds, answerForRead, useSettingsStatuses);
  }

  function mountRows(
    hostIds: readonly string[],
    answerForRead: (read: number) => EnvironmentStatusResponseV14,
    useRows: typeof useSettingsStatuses,
  ) {
    let reads = 0;
    const fixture = buildEnvironmentClient({
      hostId: hostIds[0] ?? "",
      handlers: {
        "environment.status": () => {
          reads += 1;
          return answerForRead(reads);
        },
      },
    });
    for (const hostId of hostIds.slice(1)) {
      fixture.hosts.set(hostId, hostEntryFixture(hostId));
    }
    for (const hostId of hostIds) {
      recordNegotiatedHostManifest(hostId, {
        "environment.status": { major: 1, minor: 3 },
      });
    }
    binding.hostClient = fixture.client;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const hosts = hostIds.map((hostId) => ({ hostId, connectable: true }));
    const hook = renderHook((rows: typeof hosts) => useRows(rows), {
      initialProps: hosts,
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    const keyOf = (hostId: string) =>
      queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
        hostId,
        "environment.status",
        {},
      );
    return {
      hook,
      queryClient,
      keyOf,
      reads: () => reads,
      readsOf: (hostId: string) =>
        queryClient.getQueryState(keyOf(hostId))?.dataUpdateCount ?? 0,
    };
  }

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  // A settled read reaches the render through the query notifier's zero-delay timer, which a fake clock runs one millisecond later.
  async function deliverSettledRead(): Promise<void> {
    await advance(1);
  }

  function rowOf(
    statuses: ReadonlyMap<string, EnvironmentStatusResponseV12 | null>,
    hostId: string,
  ): "local" | "none" | "unread" {
    const status = statuses.get(hostId) ?? null;
    return status === null ? "unread" : localRowCohort(status).kind;
  }

  it("keeps answers and the move poll with the right computer on reorder", async () => {
    const rig = mountRows(
      [MOVED_HOST, RESTING_HOST],
      (read) => {
        if (read === 1) return answer("local", "running");
        if (read === 2) return answer("moved", null);
        return read === 3 ? answer("local", "done") : answer("moved", "done");
      },
      useRegisteredHostEnvironmentAnswers,
    );
    await advance(0);
    await deliverSettledRead();
    rig.hook.rerender(
      [RESTING_HOST, MOVED_HOST].map((hostId) => ({
        hostId,
        connectable: true,
      })),
    );
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");
    expect(rowOf(rig.hook.result.current, RESTING_HOST)).toBe("none");
    await advance(2_000);
    await deliverSettledRead();
    expect(rig.hook.result.current.get(MOVED_HOST)).toMatchObject({
      move: { state: "done" },
    });
    expect(rig.readsOf(MOVED_HOST)).toBe(2);
    await advance(5_000);
    await deliverSettledRead();
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("none");
    await advance(10_000);
    expect(rig.readsOf(MOVED_HOST)).toBe(3);
    expect(rig.readsOf(RESTING_HOST)).toBe(1);
  });

  it("normal path: the planes flip before done, so the row clears while the move runs and the poll ends at done", async () => {
    // The settle re-read answers running with the planes local, the next poll running
    // with them moved, the one after done.
    const rig = mountStatuses([MOVED_HOST], (read) => {
      if (read === 1) return answer("local", null);
      if (read === 2) return answer("local", "running");
      if (read === 3) return answer("moved", "running");
      return answer("moved", "done");
    });
    await advance(0);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");
    expect(rig.reads()).toBe(1);

    await act(async () => {
      await rig.queryClient.invalidateQueries({
        queryKey: rig.keyOf(MOVED_HOST),
      });
    });
    expect(rig.reads()).toBe(2);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");

    // The running lane's first delay is 500 ms.
    await advance(500);
    await deliverSettledRead();
    expect(rig.reads()).toBe(3);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("none");

    // Its longest delay is 2 s, so `done` lands inside this window.
    await advance(2_000);
    await deliverSettledRead();
    expect(rig.reads()).toBe(4);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("none");

    // `done` with the planes moved asks for no poll: nothing reads after it.
    await advance(5_000);
    await advance(10 * 60_000);
    expect(rig.reads()).toBe(4);
  });

  it("abnormal path: a done answer that still has local planes keeps the poll until the row turns over, then it stops", async () => {
    const rig = mountStatuses([MOVED_HOST], (read) => {
      if (read === 1) return answer("local", null);
      if (read === 2) return answer("local", "running");
      if (read === 3) return answer("local", "done");
      return answer("moved", "done");
    });
    await advance(0);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");
    expect(rig.reads()).toBe(1);

    await act(async () => {
      await rig.queryClient.invalidateQueries({
        queryKey: rig.keyOf(MOVED_HOST),
      });
    });
    expect(rig.reads()).toBe(2);

    // The running lane starts at 500 ms and ends at 2 s.
    await advance(2_000);
    await deliverSettledRead();
    expect(rig.reads()).toBe(3);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");

    // `done` is on the steady 5 s lane, and its Local row still stands.
    await advance(5_000);
    await deliverSettledRead();
    expect(rig.reads()).toBe(4);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("none");

    await advance(5_000);
    await advance(10 * 60_000);
    expect(rig.reads()).toBe(4);
  });

  it("abnormal path: keeps polling a done move whose planes still read local, and stops once they are moved", async () => {
    const rig = mountStatuses([MOVED_HOST], (read) =>
      read <= 2 ? answer("local", "done") : answer("moved", "done"),
    );
    await advance(0);
    expect(rig.reads()).toBe(1);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");

    await advance(5_000);
    await deliverSettledRead();
    expect(rig.reads()).toBe(2);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");

    await advance(5_000);
    await deliverSettledRead();
    expect(rig.reads()).toBe(3);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("none");

    await advance(5_000);
    await advance(10 * 60_000);
    expect(rig.reads()).toBe(3);
  });

  it("abnormal path, a given computer with no principal yet: a done move with local planes is read once and never polled", async () => {
    // A computer given to a team answers `done` with local planes as its ordinary state,
    // and before its first binding read it reports no principal.
    const rig = mountStatuses([MOVED_HOST], () => ({
      ...answer("local", "done"),
      principal: null,
    }));
    await advance(0);
    expect(rig.reads()).toBe(1);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");

    await advance(5_000);
    await deliverSettledRead();
    expect(rig.reads()).toBe(1);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");
  });

  it("no move: reads computers at rest once each and never polls them", async () => {
    // The row assertions fail loudly if the order hosts are asked in ever differs.
    const rig = mountStatuses([MOVED_HOST, RESTING_HOST], (read) =>
      read === 1 ? answer("local", null) : answer("moved", null),
    );
    await advance(0);
    expect(rowOf(rig.hook.result.current, MOVED_HOST)).toBe("local");
    expect(rowOf(rig.hook.result.current, RESTING_HOST)).toBe("none");
    expect(rig.readsOf(MOVED_HOST)).toBe(1);
    expect(rig.readsOf(RESTING_HOST)).toBe(1);

    await advance(5_001);
    expect(rig.readsOf(MOVED_HOST)).toBe(1);
    expect(rig.readsOf(RESTING_HOST)).toBe(1);

    await advance(5 * 60_000 + 1);
    expect(rig.readsOf(MOVED_HOST)).toBe(1);
    expect(rig.readsOf(RESTING_HOST)).toBe(1);
    expect(rig.reads()).toBe(2);
  });
});
