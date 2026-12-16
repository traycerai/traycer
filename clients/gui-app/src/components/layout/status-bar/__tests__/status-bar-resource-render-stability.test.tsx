import { Profiler, type ProfilerOnRenderCallback } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as portal from "@/components/ui/portal-concealment-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { StatusBarResourceSegment } from "@/components/layout/status-bar/status-bar-resource-segment";
import { RUNNING_LOW_TEXT_CLASS_NAME } from "@/lib/rate-limits/window-severity";
import type { DesktopProcessMetricsSnapshot } from "@/lib/resources/desktop-app-resource-usage";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import { createResourcesStore } from "@/stores/resources/resources-store";
import type {
  ResourcesProjectionPayload,
  ResourcesStreamCallbacks,
} from "@traycer-clients/shared/host-transport/resources-stream-client";

let holdsGlobalResourceLease = false;

function processMetrics(
  cpuSharePercent: number,
): DesktopProcessMetricsSnapshot {
  return {
    appMetrics: [
      {
        pid: 1,
        type: "Browser",
        cpu: { cpuSharePercent },
        memory: { workingSetSize: 128 * 1024 },
      },
    ],
  };
}

const HOST_PROJECTION: ResourcesProjectionPayload = {
  epicId: "status-bar-render-stability",
  sampledAt: 1,
  app: {
    sampledAt: 1,
    hostTotalMemoryBytes: 1024 * 1024 * 1024,
    hostCpuCount: 1,
    process: null,
    processCount: 0,
    cpuPercent: 0,
    rssBytes: 0,
    pssBytes: null,
    privateBytes: null,
  },
  owners: [],
  epic: null,
  epics: [],
  hostTree: {
    sampledAt: 1,
    processCount: 1,
    cpuPercent: 0,
    rssBytes: 64 * 1024 * 1024,
    pssBytes: null,
    privateBytes: null,
  },
  other: null,
  restricted: null,
};

function publishHostProjection(
  projection: ResourcesProjectionPayload,
): ResourcesStreamCallbacks {
  const streamCallbacks: { current: ResourcesStreamCallbacks | null } = {
    current: null,
  };
  resourcesRegistry.acquireGlobal("status-bar-render-stability", "local", () =>
    createResourcesStore({
      scope: { kind: "global" },
      streamClientFactory: (_scope, callbacks) => {
        streamCallbacks.current = callbacks;
        return { close: () => undefined, setDemand: () => undefined };
      },
    }),
  );
  holdsGlobalResourceLease = true;
  if (streamCallbacks.current === null) {
    throw new Error("global resource stream did not open");
  }
  const callbacks = streamCallbacks.current;
  act(() => callbacks.onSnapshot(projection));
  return callbacks;
}

function renderSegment(commits: ProfilerOnRenderCallback): void {
  render(
    <TooltipProvider delayDuration={0}>
      <Profiler id="status-bar-resource" onRender={commits}>
        <StatusBarResourceSegment
          hostId="local"
          hostLabel="This computer"
          hasExplicitPick
          watchesThisMachine
          interactive={false}
        />
      </Profiler>
    </TooltipProvider>,
  );
}

function hostProjectionWithCpuPercent(
  cpuPercent: number,
  sampledAt: number,
): ResourcesProjectionPayload {
  const hostTree = HOST_PROJECTION.hostTree;
  if (hostTree === null || hostTree === undefined) {
    throw new Error("host projection needs a host-tree reading");
  }
  return {
    ...HOST_PROJECTION,
    sampledAt,
    hostTree: { ...hostTree, sampledAt, cpuPercent },
  };
}

describe("StatusBarResourceSegment render stability", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useLayoutStore.getState().setRegionValues("resourceMonitor", {
      cpu: true,
      memory: false,
      processes: false,
      ramShare: false,
    });
  });

  afterEach(() => {
    cleanup();
    if (holdsGlobalResourceLease) {
      resourcesRegistry.releaseGlobal();
      holdsGlobalResourceLease = false;
    }
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("skips same-display sampler ticks and commits a changed reading on its tick", async () => {
    const getMetrics = vi
      .fn<() => Promise<DesktopProcessMetricsSnapshot>>()
      .mockResolvedValueOnce(processMetrics(3.41))
      .mockResolvedValueOnce(processMetrics(3.42))
      .mockResolvedValueOnce(processMetrics(3.51));
    vi.stubGlobal("runnerHost", {
      platform: { diagnostics: { getMetrics } },
    });

    const commits = vi.fn<ProfilerOnRenderCallback>();
    publishHostProjection(HOST_PROJECTION);
    renderSegment(commits);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getMetrics).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("status-bar-resource-metric-cpu").textContent,
    ).toContain("3.4%");
    commits.mockClear();

    const firstTimestamp = Date.now();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(Date.now()).toBeGreaterThan(firstTimestamp);
    expect(getMetrics).toHaveBeenCalledTimes(2);
    expect(
      screen.getByTestId("status-bar-resource-metric-cpu").textContent,
    ).toContain("3.4%");
    expect(commits).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(getMetrics).toHaveBeenCalledTimes(3);
    expect(
      screen.getByTestId("status-bar-resource-metric-cpu").textContent,
    ).toContain("3.5%");
    expect(commits).toHaveBeenCalledTimes(1);
  });

  it("updates the live number without rendering an unchanged tooltip, then refreshes the open detail", async () => {
    // TooltipContent reads this context on every render, even when the
    // Radix portal is closed. Observe the real hook without replacing it.
    const reads = vi.spyOn(portal, "usePortalConcealed");
    const getMetrics = vi
      .fn<() => Promise<DesktopProcessMetricsSnapshot>>()
      .mockResolvedValueOnce(processMetrics(11))
      .mockResolvedValueOnce(processMetrics(12))
      .mockResolvedValueOnce(processMetrics(23));
    vi.stubGlobal("runnerHost", { platform: { diagnostics: { getMetrics } } });
    publishHostProjection(HOST_PROJECTION);
    renderSegment(vi.fn());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const metric = screen.getByTestId("status-bar-resource-metric-cpu");
    expect(metric.textContent).toContain("11%");
    expect(reads).toHaveBeenCalled();
    reads.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(metric.textContent).toContain("12%");
    expect(reads).not.toHaveBeenCalled();

    fireEvent.focus(metric);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toContain("0.1 of 1 cores");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(metric.textContent).toContain("23%");
    expect(screen.getByRole("tooltip")).toBe(tooltip);
    expect(tooltip.textContent).toContain("0.2 of 1 cores");
    expect(
      screen
        .getByTestId("status-bar-resource-segment")
        .getAttribute("aria-label"),
    ).toContain("cpu 23% (0.2 of 1 cores)");
    expect(getMetrics).toHaveBeenCalledTimes(3);
  });

  it("updates CPU warning color at 85% even when the displayed percentage is unchanged", async () => {
    const getMetrics = vi
      .fn<() => Promise<DesktopProcessMetricsSnapshot>>()
      .mockResolvedValueOnce(processMetrics(84.99))
      .mockResolvedValueOnce(processMetrics(85.01));
    vi.stubGlobal("runnerHost", {
      platform: { diagnostics: { getMetrics } },
    });
    publishHostProjection(HOST_PROJECTION);

    const commits = vi.fn<ProfilerOnRenderCallback>();
    renderSegment(commits);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const metric = screen.getByTestId("status-bar-resource-metric-cpu");
    expect(metric.textContent).toContain("85%");
    expect(metric.lastElementChild?.className).not.toContain(
      RUNNING_LOW_TEXT_CLASS_NAME,
    );
    commits.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(getMetrics).toHaveBeenCalledTimes(2);
    expect(metric.textContent).toContain("85%");
    expect(metric.lastElementChild?.className).toContain(
      RUNNING_LOW_TEXT_CLASS_NAME,
    );
    expect(commits).toHaveBeenCalledTimes(1);
  });

  it("uses the latest raw desktop sample when a host update makes that sample visible", async () => {
    const getMetrics = vi
      .fn<() => Promise<DesktopProcessMetricsSnapshot>>()
      .mockResolvedValueOnce(processMetrics(3.401))
      .mockResolvedValueOnce(processMetrics(3.449));
    vi.stubGlobal("runnerHost", {
      platform: { diagnostics: { getMetrics } },
    });
    const callbacks = publishHostProjection(HOST_PROJECTION);

    const commits = vi.fn<ProfilerOnRenderCallback>();
    renderSegment(commits);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const metric = screen.getByTestId("status-bar-resource-metric-cpu");
    expect(metric.textContent).toContain("3.4%");
    commits.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(getMetrics).toHaveBeenCalledTimes(2);
    expect(metric.textContent).toContain("3.4%");
    expect(commits).not.toHaveBeenCalled();

    act(() => callbacks.onUpdate(hostProjectionWithCpuPercent(0.03, 2)));

    expect(metric.textContent).toContain("3.5%");
    expect(commits).toHaveBeenCalledTimes(1);
  });

  it("skips host-only changes outside the visible CPU reading and combines the latest host sample", async () => {
    const getMetrics = vi
      .fn<() => Promise<DesktopProcessMetricsSnapshot>>()
      .mockResolvedValueOnce(processMetrics(3.401))
      .mockResolvedValueOnce(processMetrics(3.449));
    vi.stubGlobal("runnerHost", {
      platform: { diagnostics: { getMetrics } },
    });
    const callbacks = publishHostProjection(HOST_PROJECTION);

    const commits = vi.fn<ProfilerOnRenderCallback>();
    renderSegment(commits);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const metric = screen.getByTestId("status-bar-resource-metric-cpu");
    expect(metric.textContent).toContain("3.4%");
    commits.mockClear();

    const hostTree = HOST_PROJECTION.hostTree;
    const app = HOST_PROJECTION.app;
    if (hostTree === null || hostTree === undefined || app === null) {
      throw new Error("fixture needs host and app readings");
    }
    act(() =>
      callbacks.onUpdate({
        ...HOST_PROJECTION,
        sampledAt: 2,
        app: { ...app, sampledAt: 2 },
        hostTree: { ...hostTree, sampledAt: 2 },
      }),
    );
    expect(metric.textContent).toContain("3.4%");
    expect(commits).not.toHaveBeenCalled();

    act(() =>
      callbacks.onUpdate({
        ...HOST_PROJECTION,
        sampledAt: 3,
        app: { ...app, sampledAt: 3 },
        hostTree: {
          ...hostTree,
          sampledAt: 3,
          rssBytes: (hostTree.rssBytes ?? 0) + 1024,
        },
      }),
    );
    expect(metric.textContent).toContain("3.4%");
    expect(commits).not.toHaveBeenCalled();

    act(() => callbacks.onUpdate(hostProjectionWithCpuPercent(0.01, 4)));
    expect(metric.textContent).toContain("3.4%");
    expect(commits).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(getMetrics).toHaveBeenCalledTimes(2);
    expect(metric.textContent).toContain("3.5%");
    expect(commits).toHaveBeenCalledTimes(1);
  });
});
