import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";

import { tileHostLoadMessage } from "@/components/epic-canvas/renderers/tile-host-load-copy";
import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useBoundedHostLoad } from "../use-bounded-host-load";

const directory = vi.hoisted(() => ({
  findById: vi.fn(),
  onChange: () => ({ dispose: () => undefined }),
}));
vi.mock("@/lib/host", () => ({ useHostBinding: () => ({ directory }) }));

const BUDGET_MS = 15_000;

function seedLease(
  status: "connecting" | "ready" | "degraded" | "restarting-expected",
): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: "host-1",
    effectiveHostId: "host-1",
    servingPeer: { kind: "computer", hostId: "host-1" },
    noPeerPresentation: null,
    leases: [{ hostId: "host-1", status, dead: null }],
    selectionRevision: 1,
  });
}

function seedDeadLease(): void {
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: "host-1",
    effectiveHostId: "host-1",
    servingPeer: { kind: "computer", hostId: "host-1" },
    noPeerPresentation: null,
    leases: [{ hostId: "host-1", status: "dead", dead: { reason: "offline" } }],
    selectionRevision: 1,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
  vi.useRealTimers();
});

// Key the deadline by host so intermediate lease changes cannot extend
// the wait. A dead verdict bypasses the deadline.
describe("useBoundedHostLoad", () => {
  it("explains an immediate dead load from the same computer's listing", () => {
    seedDeadLease();
    const entry = directory.findById;
    try {
      for (const status of ["offline", "connectable"] as const) {
        entry.mockReturnValue(listedComputerEntry("host-1", "Mac", status));
        const { result, rerender } = renderHook(() =>
          useBoundedHostLoad({
            hostId: "host-1",
            hostLabel: "Mac",
            pending: true,
          }),
        );
        const load = result.current;
        entry.mockReturnValue({
          ...listedComputerEntry("host-1", "Mac", status),
          version: "3.0.0",
        });
        rerender();
        expect(result.current).toBe(load);
        if (load.kind !== "dead")
          throw new Error("expected immediate dead load");
        expect(tileHostLoadMessage(load, "diff")).toContain(
          status === "offline"
            ? 'Host "Mac" is offline'
            : `Can't reach "Mac". It may be asleep`,
        );
      }
    } finally {
      entry.mockReset();
    }
  });

  it("answers ready when nothing is pending", () => {
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: false,
      }),
    );
    expect(result.current).toEqual({ kind: "ready" });
  });

  it("answers dead IMMEDIATELY off a dead lease, without advancing the clock - F13's core", () => {
    seedDeadLease();
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );

    // Surface a known dead host immediately, without waiting out the 15 s
    // budget or advancing the clock.
    expect(result.current).toEqual({
      kind: "dead",
      dead: { reason: "offline" },
      hostLabel: "Work laptop",
    });
  });

  it("answers loading when the lease is ready - host itself is up, content still pending", () => {
    seedLease("ready");
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    expect(result.current).toEqual({
      kind: "loading",
      hostLabel: "Work laptop",
    });
  });

  it("answers loading when the lease is degraded too", () => {
    seedLease("degraded");
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    expect(result.current).toEqual({
      kind: "loading",
      hostLabel: "Work laptop",
    });
  });

  it("answers connecting when the lease is null - authority hasn't spoken yet", () => {
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    expect(result.current).toEqual({
      kind: "connecting",
      hostLabel: "Work laptop",
    });
  });

  it("answers connecting when the lease is literally connecting", () => {
    seedLease("connecting");
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    expect(result.current).toEqual({
      kind: "connecting",
      hostLabel: "Work laptop",
    });
  });

  // `restarting-expected` is the one non-dead status that carries a product
  // meaning of its own ("a restart is expected, do not panic" - P1.4). It
  // falls through to `connecting` by construction (the hook's `if` only
  // special-cases `ready`/`degraded`), which is correct, but nothing else
  // pins that fall-through - a future refactor routing it to `loading` or
  // `timed-out` instead would be a real regression this catches.
  it("answers connecting when the lease is restarting-expected too", () => {
    seedLease("restarting-expected");
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    expect(result.current).toEqual({
      kind: "connecting",
      hostLabel: "Work laptop",
    });
  });

  it("times out a connecting host once the budget elapses", () => {
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    expect(result.current.kind).toBe("connecting");

    act(() => {
      vi.advanceTimersByTime(BUDGET_MS);
    });
    expect(result.current).toEqual({
      kind: "timed-out",
      hostLabel: "Work laptop",
    });
  });

  // With just the requested host, taking row one would also pass.
  it("reads THIS host's lease, not merely the first one published", () => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: "host-other",
      effectiveHostId: "host-other",
      servingPeer: { kind: "computer", hostId: "host-other" },
      noPeerPresentation: null,
      leases: [
        { hostId: "host-other", status: "ready", dead: null },
        {
          hostId: "host-1",
          status: "dead",
          dead: { reason: "offline" },
        },
      ],
      selectionRevision: 1,
    });
    const { result } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );
    // `leases[0]` would answer `loading` off the OTHER host's ready lease.
    expect(result.current).toEqual({
      kind: "dead",
      dead: { reason: "offline" },
      hostLabel: "Work laptop",
    });
  });

  it("a lease flapping connecting -> degraded -> connecting still reaches timed-out - the deadline is keyed on the host alone, not on status", () => {
    seedLease("connecting");
    const { result, rerender } = renderHook(() =>
      useBoundedHostLoad({
        hostId: "host-1",
        hostLabel: "Work laptop",
        pending: true,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(BUDGET_MS / 2);
    });
    expect(result.current.kind).toBe("connecting");

    // Keep the elapsed half of the budget. Flush the store write in act
    // so the test is independent of rerender timing.
    act(() => {
      seedLease("degraded");
    });
    rerender();
    act(() => {
      seedLease("connecting");
    });
    rerender();

    act(() => {
      vi.advanceTimersByTime(BUDGET_MS / 2);
    });
    expect(result.current).toEqual({
      kind: "timed-out",
      hostLabel: "Work laptop",
    });
  });
});
