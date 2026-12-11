import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { DesktopProcessMetricsSnapshot } from "@/lib/resources/desktop-app-resource-usage";
import { useDesktopAppResourceUsage } from "@/hooks/resources/use-desktop-app-resource-usage";

// The poller against the shell's real bridge shape, with the real resolver:
// the other suite for this hook replaces the resolver. The shell's per-process
// channel spares main a memory dump on every poll, so a shell that offers it
// must be polled through it and never through the full snapshot.
const getAppMetrics = vi.fn((): Promise<DesktopProcessMetricsSnapshot> =>
  Promise.resolve({ appMetrics: [] }),
);
const getMetrics = vi.fn((): Promise<DesktopProcessMetricsSnapshot> =>
  Promise.resolve({ appMetrics: [] }),
);

function setRunnerHost(diagnostics: object): void {
  Object.defineProperty(globalThis, "runnerHost", {
    configurable: true,
    value: { platform: { diagnostics } },
  });
}

describe("useDesktopAppResourceUsage against the shell's bridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getAppMetrics.mockClear();
    getMetrics.mockClear();
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(globalThis, "runnerHost");
    vi.useRealTimers();
  });

  it("polls once a second through the per-process channel when the shell offers it, never the full snapshot", async () => {
    setRunnerHost({ getAppMetrics, getMetrics });
    const { unmount } = renderHook(() => useDesktopAppResourceUsage(true));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(getAppMetrics).toHaveBeenCalledTimes(3);
    expect(getMetrics).not.toHaveBeenCalled();
    unmount();
  });

  it("polls through the full snapshot for a shell that has no per-process channel", async () => {
    setRunnerHost({ getMetrics });
    const { unmount } = renderHook(() => useDesktopAppResourceUsage(true));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(getMetrics).toHaveBeenCalledTimes(3);
    unmount();
  });
});
