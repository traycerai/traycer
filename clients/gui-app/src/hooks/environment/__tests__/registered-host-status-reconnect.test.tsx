import {
  focusManager,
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
import { queryKeys } from "@/lib/query-keys";

const binding = vi.hoisted(
  (): { hostClient: HostClient<HostRpcRegistry> | null } => ({
    hostClient: null,
  }),
);
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () => (binding.hostClient === null ? null : binding),
}));
afterEach(() => {
  cleanup();
  binding.hostClient = null;
  resetNegotiatedManifests();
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

it("keeps the answers reader still while a failed computer is asked again", async () => {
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
    expect(statuses.result.current.failedHostIds.has(hostId)).toBe(false),
  );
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

  function mountStatuses(
    hostIds: readonly string[],
    answerForRead: (read: number) => EnvironmentStatusResponseV14,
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
    const hook = renderHook(
      () => useRegisteredHostEnvironmentStatuses(hosts).statuses,
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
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
