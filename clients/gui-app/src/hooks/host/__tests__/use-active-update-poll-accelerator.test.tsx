import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  activeUpdateAcceleratorCountForTest,
  useActiveUpdatePollAccelerator,
} from "../use-active-update-poll-accelerator";
import { FLEET_ACTIVE_POLL_MS } from "@/lib/host/fleet-update/fleet-poll-policy";
import type { FleetUpdateView } from "@/lib/host/fleet-update/fleet-update-view";

// Share one timer per host so adding observers cannot multiply status RPCs.
// This suite has no automatic RTL cleanup. Unmount to release subscriptions
// and their reference counts before the next test.

const ACTIVE_VIEW: FleetUpdateView = {
  kind: "downloading",
  attemptId: "attempt-1",
  attemptPosition: { generation: 1, sequence: 1 },
  targetVersion: "1.3.0",
  progress: { kind: "none" },
  qualified: false,
  lastKnownKind: null,
  lastObservedAtMs: 0,
  blockingSessionCount: null,
  blockingBreakdown: null,
  errorMessage: null,
  errorCode: null,
  trigger: null,
};

const IDLE_VIEW: FleetUpdateView = {
  kind: "idle",
  attemptId: null,
  attemptPosition: null,
  targetVersion: null,
  progress: { kind: "none" },
  qualified: false,
  lastKnownKind: null,
  lastObservedAtMs: 0,
  blockingSessionCount: null,
  blockingBreakdown: null,
  errorMessage: null,
  errorCode: null,
  trigger: null,
};

function harness(): {
  client: QueryClient;
  wrapper: (props: { children: ReactNode }) => ReactNode;
} {
  const client = new QueryClient();
  return {
    client,
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useActiveUpdatePollAccelerator - one timer per host, not per consumer", () => {
  it("two consumers on the SAME host invalidate once per cadence, not twice", () => {
    vi.useFakeTimers();
    const { client, wrapper } = harness();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const first = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: ACTIVE_VIEW }),
      { wrapper },
    );
    const second = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: ACTIVE_VIEW }),
      { wrapper },
    );

    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS);
    });

    // Check cadence before the registry count so failures identify the symptom.
    expect(invalidate).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS * 3);
    });
    expect(invalidate).toHaveBeenCalledTimes(4);

    expect(activeUpdateAcceleratorCountForTest(client, "host-a")).toBe(2);

    first.unmount();
    second.unmount();
  });

  it("keeps polling while ANY consumer remains, and stops only when the last leaves", () => {
    vi.useFakeTimers();
    const { client, wrapper } = harness();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const first = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: ACTIVE_VIEW }),
      { wrapper },
    );
    const second = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: ACTIVE_VIEW }),
      { wrapper },
    );

    first.unmount();
    expect(activeUpdateAcceleratorCountForTest(client, "host-a")).toBe(1);

    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS);
    });
    expect(invalidate).toHaveBeenCalledTimes(1);

    second.unmount();
    expect(activeUpdateAcceleratorCountForTest(client, "host-a")).toBe(0);

    invalidate.mockClear();
    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS * 3);
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("separate hosts keep separate timers", () => {
    // A single global timer could starve another host's banner.
    vi.useFakeTimers();
    const { client, wrapper } = harness();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const a = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: ACTIVE_VIEW }),
      { wrapper },
    );
    const b = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-b", view: ACTIVE_VIEW }),
      { wrapper },
    );

    expect(activeUpdateAcceleratorCountForTest(client, "host-a")).toBe(1);
    expect(activeUpdateAcceleratorCountForTest(client, "host-b")).toBe(1);

    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS);
    });
    expect(invalidate).toHaveBeenCalledTimes(2);

    a.unmount();
    b.unmount();
  });

  it("every interval-driven invalidateQueries call passes { cancelRefetch: false }", () => {
    // Default cancellation can abort every read when latency exceeds the
    // polling interval.
    vi.useFakeTimers();
    const { client, wrapper } = harness();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const hook = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: ACTIVE_VIEW }),
      { wrapper },
    );

    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS * 3);
    });

    expect(invalidate).toHaveBeenCalledTimes(3);
    for (const call of invalidate.mock.calls) {
      expect(call[1]).toEqual({ cancelRefetch: false });
    }

    hook.unmount();
  });

  it("a view that does not warrant fast polling registers nothing", () => {
    // Rule out a timer that runs even when no operation needs it.
    vi.useFakeTimers();
    const { client, wrapper } = harness();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const idle = renderHook(
      () =>
        useActiveUpdatePollAccelerator({ hostId: "host-a", view: IDLE_VIEW }),
      { wrapper },
    );

    expect(activeUpdateAcceleratorCountForTest(client, "host-a")).toBe(0);
    act(() => {
      vi.advanceTimersByTime(FLEET_ACTIVE_POLL_MS * 3);
    });
    expect(invalidate).not.toHaveBeenCalled();

    idle.unmount();
  });
});
