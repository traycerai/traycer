import { Profiler, StrictMode, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type {
  ResourcesProjectionPayload,
  ResourcesStreamCallbacks,
} from "@traycer-clients/shared/host-transport/resources-stream-client";
import { useDesktopAppResourceUsage } from "@/hooks/resources/use-desktop-app-resource-usage";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import { SampleSceneContext } from "@/components/sample-workspace/sample-scene-context";
import { GlobalResourcesStreamMount } from "@/providers/resources-stream-mount";
import { RUNNING_LOW_TEXT_CLASS_NAME } from "@/lib/rate-limits/window-severity";
import { StatusBarResourceSegment } from "@/components/layout/status-bar/status-bar-resource-segment";
import { ResourceMonitorPopover } from "@/components/resources/resource-monitor-popover";
import { hostScopeFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import type { DesktopProcessMetricsSnapshot } from "@/lib/resources/desktop-app-resource-usage";
import { __setResourcesStreamClientFactoryForTests } from "@/providers/resources-stream-factory-override";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import { createResourcesStore } from "@/stores/resources/resources-store";
import { RESOURCES_SUSPEND_GRACE_MS } from "@/stores/resources/resources-window-suspension";

const transport = vi.hoisted(() => ({ hostId: "host-a" }));
vi.mock("@/lib/host/stream-runtime-context", async (original) => ({
  ...(await original<typeof import("@/lib/host/stream-runtime-context")>()),
  useStreamHostId: () => transport.hostId,
}));
vi.mock("@/hooks/host-scope/use-watch-host-scope", () => ({
  useWatchHostScope: () => ({
    scope: hostScopeFixture({ hostId: transport.hostId }),
    hasExplicitPick: false,
  }),
}));
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Count attempted renders, including bailouts that a Profiler commit would
// miss. Preserve the same component identity across every JSX call.
const renders = vi.hoisted(() => {
  const calls: string[] = [];
  const wrapped = new WeakMap<object, object>();
  function trace<T>(type: T): T {
    if (
      typeof type !== "function" ||
      !/^(StatusBarResourceSegment|ResourceButton|StatusBarMetric|MetricFrame|MetricValue|LiveStatusBarMetric|TooltipWrapper|TooltipWithAnchorHold|Tooltip|TooltipContent|TooltipTrigger|CompactResourceIcon|MetricTooltip|StripCpuIcon|ResourceHeaderTooltip|CompactTooltip|CpuReading|CpuReadingText|ResourceMonitorHeaderButton|ResourceReadout|ReadingsLine)$/.test(
        type.name,
      )
    )
      return type;
    let component = wrapped.get(type);
    if (component === undefined) {
      component = new Proxy(type, {
        apply(target, receiver, args): unknown {
          calls.push(target.name);
          return Reflect.apply(target, receiver, args);
        },
      });
      wrapped.set(type, component);
    }
    return component as T;
  }
  return { calls, trace };
});
vi.mock("react/jsx-dev-runtime", async (original) => {
  const runtime = await original<typeof import("react/jsx-dev-runtime")>();
  return {
    ...runtime,
    jsxDEV: (...[type, ...args]: Parameters<typeof runtime.jsxDEV>) =>
      runtime.jsxDEV(renders.trace(type), ...args),
  };
});

vi.mock("react/jsx-runtime", async (original) => {
  const runtime = await original<typeof import("react/jsx-runtime")>();
  return {
    ...runtime,
    jsx: (...[type, ...args]: Parameters<typeof runtime.jsx>) =>
      runtime.jsx(renders.trace(type), ...args),
    jsxs: (...[type, ...args]: Parameters<typeof runtime.jsxs>) =>
      runtime.jsxs(renders.trace(type), ...args),
  };
});

const streams: ResourcesStreamCallbacks[] = [];
const commits = vi.fn();
const ipc = vi.fn<() => Promise<DesktopProcessMetricsSnapshot>>();
function desktop(cpuSharePercent: number): DesktopProcessMetricsSnapshot {
  return {
    appMetrics: [
      {
        pid: 7,
        type: "Browser",
        cpu: { cpuSharePercent },
        memory: { workingSetSize: 10 },
      },
    ],
  };
}

function frame(share: number, sampledAt: number) {
  const tree = {
    sampledAt,
    processCount: 3,
    cpuPercent: share * 16,
    rssBytes: 512,
    pssBytes: null,
    privateBytes: null,
  };
  return {
    epicId: "__global__",
    sampledAt,
    app: {
      ...tree,
      cpuPercent: 1,
      hostCpuCount: 16,
      hostTotalMemoryBytes: 1024,
      process: null,
    },
    hostTree: tree,
    epic: null,
    epics: [],
    owners: [],
    other: null,
    restricted: null,
  };
}

function stream() {
  const last = streams.at(-1);
  if (!last) throw new Error("No resource stream");
  return last;
}

function footer(hostId: string, local: boolean, name: string | null) {
  return (
    <StatusBarResourceSegment
      hostId={hostId}
      hostLabel={hostId}
      hasExplicitPick
      watchesThisMachine={local}
      interactive
      {...(name === null ? {} : { "aria-label": name })}
    />
  );
}

function monitor(triggerNode: ReactElement) {
  return (
    <TooltipProvider delayDuration={0}>
      <Profiler id="reading" onRender={commits}>
        <ResourceMonitorPopover
          trigger="custom"
          contentSide="top"
          claimsOpenAction={false}
          triggerNode={triggerNode}
        />
      </Profiler>
    </TooltipProvider>
  );
}

function button() {
  return screen.getByTestId("status-bar-resource-segment");
}

function value() {
  return screen.getByTestId("status-bar-resource-metric-cpu").lastElementChild;
}

function resetCounts() {
  commits.mockClear();
  renders.calls.length = 0;
}

function publish(payload: ResourcesProjectionPayload) {
  const handle = resourcesRegistry.getGlobal();
  if (!handle) throw new Error("No global store");
  const delivered = vi.fn();
  const stop = handle.store.subscribe(delivered);
  act(() => stream().onUpdate(payload));
  stop();
  expect(delivered).toHaveBeenCalledOnce();
}

async function tick(share: number) {
  ipc.mockResolvedValue(desktop(share));
  const before = ipc.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(ipc.mock.calls.length).toBe(before + 1);
}

beforeEach(() => {
  resetCounts();
  transport.hostId = "host-a";
  vi.useFakeTimers();
  ipc.mockReset().mockResolvedValue(desktop(0));
  vi.stubGlobal("runnerHost", {
    platform: { diagnostics: { getAppMetrics: ipc } },
  });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  __setResourcesStreamClientFactoryForTests((_scope, callbacks) => {
    streams.push(callbacks);
    return { close: () => {}, setDemand: () => {} };
  });
});
afterEach(async () => {
  cleanup();
  setDesktopWindowOnScreen(true);
  resourcesRegistry.disposeAll();
  __setResourcesStreamClientFactoryForTests(null);
  streams.length = 0;
  DeliverableResizeObserver.instances.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(0));
}

async function start(share: number) {
  const root = render(monitor(footer("host-a", true, null)));
  await settle();
  act(() => stream().onSnapshot(frame(share, 1)));
  return root;
}

function expectRenders(...names: string[]) {
  expect([...renders.calls].sort()).toEqual(names.sort());
  expect(commits).toHaveBeenCalledTimes(names.length ? 1 : 0);
}

function quietHost(payload: ResourcesProjectionPayload) {
  resetCounts();
  publish(payload);
  expectRenders();
}

it("skips equivalent raw deliveries and changes only the CPU text and name on either feed", async () => {
  await start(0.75);
  const raw = renderHook(() => useDesktopAppResourceUsage(true));
  const node = value();
  expect(node?.textContent).toBe("0.75%");
  expect(renders.calls).toContain("StatusBarResourceSegment");
  const full = vi.spyOn(resourcesRegistry, "getGlobalProjection");
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(button(), {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  try {
    for (const [delivery, text, changed] of [
      [() => publish(frame(0.75, 1)), "0.75%", false],
      [() => publish(frame(0.751, 2)), "0.75%", false],
      [() => tick(0), "0.75%", false],
      [() => tick(0.001), "0.75%", false],
      [() => tick(0.25), "1.0%", true],
      [() => publish(frame(0.85, 3)), "1.1%", true],
    ] as const) {
      resetCounts();
      changes.length = 0;
      const prior = raw.result.current;
      const operation = delivery();
      if (operation) {
        await operation;
        expect(raw.result.current).not.toBe(prior);
      }
      changes.push(...observer.takeRecords());
      expect(value()).toBe(node);
      expect(node?.textContent).toBe(text);
      expect(changes.map((m) => m.attributeName ?? m.type).sort()).toEqual(
        changed ? ["aria-label", "characterData"] : [],
      );
      expect
        .soft(
          {
            calls: [...renders.calls].sort(),
            commits: commits.mock.calls.length,
          },
          text,
        )
        .toEqual({
          calls: changed ? ["MetricValue", "ResourceButton"] : [],
          commits: changed ? 1 : 0,
        });
    }
    expect(full).not.toHaveBeenCalled();
  } finally {
    observer.disconnect();
  }
});

it("uses unrounded inputs across a boundary in both arrival orders", async () => {
  await start(0.744);
  expect(value()?.textContent).toBe("0.74%");
  quietHost(frame(0.7448, 2));
  await tick(0.0004);
  expect(value()?.textContent).toBe("0.75%");
  publish(frame(0.7441, 3));
  expect(value()?.textContent).toBe("0.74%");
  resetCounts();
  await tick(0.0007);
  expectRenders();
  publish(frame(0.7444, 4));
  expect(value()?.textContent).toBe("0.75%");
});

it("selects raw heat, cores-only speech and process text independently", async () => {
  await start(84.9);
  const cpu = value();
  expect(cpu?.textContent).toBe("85%");
  expect(cpu?.className).not.toContain(RUNNING_LOW_TEXT_CLASS_NAME);
  resetCounts();
  publish(frame(85, 2));
  expect(cpu?.className).toContain(RUNNING_LOW_TEXT_CLASS_NAME);
  expect(cpu?.textContent).toBe("85%");
  expectRenders("MetricValue");
  publish(frame(10.2, 3));
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu 10% (1.6 of 16 cores), procs 4",
  );
  resetCounts();
  publish(frame(10.4, 4));
  expect(cpu?.textContent).toBe("10%");
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu 10% (1.7 of 16 cores), procs 4",
  );
  expectRenders("ResourceButton");
  resetCounts();
  const sibling = frame(10.4, 5);
  publish({ ...sibling, hostTree: { ...sibling.hostTree, processCount: 7 } });
  expect(
    screen.getByTestId("status-bar-resource-metric-processes").textContent,
  ).toBe("procs8");
  expect(value()).toBe(cpu);
  expectRenders("ResourceButton", "MetricValue");
});

it("leaves an overridden name and a suppressed tooltip alone", async () => {
  render(
    <TooltipsSuppressedProvider value>
      {monitor(footer("host-a", true, "Inspect"))}
    </TooltipsSuppressedProvider>,
  );
  await settle();
  publish(frame(10.2, 1));
  fireEvent.focus(screen.getByTestId("status-bar-resource-metric-cpu"));
  resetCounts();
  publish(frame(10.4, 2));
  expect(button().getAttribute("aria-label")).toBe("Inspect");
  expect(screen.queryByRole("tooltip")).toBeNull();
  expectRenders();
});

it("selects cores for the focused tooltip and stops after close with an overridden name", async () => {
  render(monitor(footer("host-a", true, "Inspect")));
  await settle();
  publish(frame(10.2, 1));
  publish(frame(10.4, 2));
  const anchor = screen.getByTestId("status-bar-resource-metric-cpu");
  fireEvent.focus(anchor);
  await settle();
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip.textContent).toBe("1.7 of 16 cores");
  publish(frame(11, 3));
  expect(tooltip.textContent).toBe("1.8 of 16 cores");
  expect(anchor.getAttribute("aria-describedby")).toBe(tooltip.id);
  fireEvent.blur(anchor);
  await settle();
  expect(screen.queryByRole("tooltip")).toBeNull();
  resetCounts();
  // 11% still prints while the detail falls back to 1.7 cores.
  publish(frame(10.51, 4));
  expectRenders();
  fireEvent.focus(anchor);
  await settle();
  expect(screen.getByRole("tooltip").textContent).toBe("1.7 of 16 cores");
});

it("changes only the mounted reason when support changes behind the same dash", async () => {
  render(monitor(footer("host-a", true, null)));
  await settle();
  const anchor = screen.getByTestId("status-bar-resource-metric-cpu");
  fireEvent.focus(anchor);
  await settle();
  expect(screen.getByRole("tooltip").textContent).toBe(
    "Waiting for resource data.",
  );
  resetCounts();
  act(() => stream().onScopeSupport("unsupported"));
  expect(screen.getByRole("tooltip").textContent).toContain(
    "host-a is running an older Traycer host",
  );
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu unavailable, procs unavailable",
  );
  expectRenders("MetricTooltip");
});

it("polls an empty compact footer without a lease and follows another holder", async () => {
  useLayoutStore.getState().setRegionValues("resourceMonitor", {
    density: "compact",
    cpu: false,
    processes: false,
  });
  render(monitor(footer("host-a", true, null)));
  await settle();
  expect(resourcesRegistry.getGlobal()).toBeNull();
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu unavailable",
  );
  await tick(1);
  const holder = render(<GlobalResourcesStreamMount interactive={false} />);
  publish(frame(9, 1));
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu 10% (1.6 of 16 cores)",
  );
  expect(button().textContent).toBe("");
  resetCounts();
  await tick(2);
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu 11% (1.8 of 16 cores)",
  );
  expectRenders("ResourceButton");
  publish(frame(82.9, 2));
  const icon = screen.getByTestId("status-bar-resource-cpu-icon");
  resetCounts();
  publish(frame(83, 3));
  expect(icon.className).toContain(RUNNING_LOW_TEXT_CLASS_NAME);
  expectRenders("CompactResourceIcon");
  holder.unmount();
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu unavailable",
  );
  resetCounts();
  await tick(3);
  expectRenders();
});

it("mounts mid-stream under Strict Mode and keeps the shared sampler until last release", async () => {
  const first = await start(10);
  await tick(2);
  const second = render(
    <StrictMode>
      <TooltipProvider>{footer("host-a", true, null)}</TooltipProvider>
    </StrictMode>,
  );
  expect(
    screen.getAllByRole("button").map((b) => b.getAttribute("aria-label")),
  ).toEqual(Array(2).fill("Resources: cpu 12% (1.9 of 16 cores), procs 4"));
  expect(ipc).toHaveBeenCalledTimes(2);
  await tick(3);
  expect(screen.getAllByText("13%")).toHaveLength(2);
  second.unmount();
  await tick(4);
  expect(value()?.textContent).toBe("14%");
  first.unmount();
  const calls = ipc.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(ipc).toHaveBeenCalledTimes(calls);
});

it("drops the retired host and desktop when the pick moves to a remote host", async () => {
  const root = await start(10);
  await tick(2);
  const stale = stream();
  const trigger = button();
  const anchor = screen.getByTestId("status-bar-resource-metric-cpu");
  act(() => trigger.focus());
  fireEvent.focus(anchor);
  await settle();
  const tooltip = screen.getByRole("tooltip");
  transport.hostId = "host-b";
  root.rerender(monitor(footer("host-b", false, null)));
  expect(stream()).not.toBe(stale);
  act(() => stale.onUpdate(frame(99, 1)));
  expect(button().getAttribute("aria-label")).toContain("cpu unavailable");
  expect(tooltip.textContent).toBe("Waiting for resource data.");
  publish(frame(4, 1));
  expect(document.activeElement).toBe(trigger);
  expect(screen.getByTestId("status-bar-resource-metric-cpu")).toBe(anchor);
  expect(screen.getByRole("tooltip")).toBe(tooltip);
  expect(tooltip.textContent).toBe("0.6 of 16 cores");
  expect(value()?.textContent).toBe("4.0%");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(ipc).toHaveBeenCalledTimes(2);
});

it("catches up on show, keeps the base across silence and reconnect, and rejects the old stream", async () => {
  await start(10);
  const old = stream();
  act(() => setDesktopWindowOnScreen(false));
  await act(() => vi.advanceTimersByTimeAsync(RESOURCES_SUSPEND_GRACE_MS));
  expect(ipc).toHaveBeenCalledOnce();
  ipc.mockResolvedValue(desktop(3));
  act(() => setDesktopWindowOnScreen(true));
  await settle();
  expect(ipc).toHaveBeenCalledTimes(2);
  expect(stream()).not.toBe(old);
  act(() => old.onUpdate(frame(70, 1)));
  expect(value()?.textContent).toBe("13%");
  resetCounts();
  act(() => stream().onConnectionStatus("reconnecting", null));
  expectRenders();
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(ipc).toHaveBeenCalledTimes(8);
  expectRenders();
  await tick(4);
  expect(value()?.textContent).toBe("14%");
  resetCounts();
  act(() => stream().onConnectionStatus("open", null));
  expectRenders();
  publish(frame(20, 2));
  expect(value()?.textContent).toBe("24%");
});

it("ignores a late IPC after teardown, resamples once and clears the contribution on failure", async () => {
  const pending = Promise.withResolvers<DesktopProcessMetricsSnapshot>();
  ipc.mockReturnValueOnce(pending.promise);
  const first = await start(10);
  first.unmount();
  ipc.mockResolvedValue(desktop(2));
  await start(20);
  act(() => setDesktopWindowOnScreen(false));
  act(() => setDesktopWindowOnScreen(true));
  expect(ipc).toHaveBeenCalledOnce();
  expect(value()?.textContent).toBe("20%");
  resetCounts();
  pending.resolve(desktop(55));
  await settle();
  expect(ipc).toHaveBeenCalledTimes(2);
  expect(value()?.textContent).toBe("22%");
  expect(commits).toHaveBeenCalledOnce();
  ipc.mockRejectedValueOnce(new Error("offline"));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(value()?.textContent).toBe("20%");
});

function epic(
  epicId: string,
  hostId: string,
  sample: ResourcesProjectionPayload,
) {
  resourcesRegistry.acquire(epicId, {}, hostId, () =>
    createResourcesStore({
      scope: { kind: "epic", epicId },
      streamClientFactory: (_scope, callbacks) => {
        callbacks.onSnapshot({ ...sample, epicId });
        return { close: () => {}, setDemand: () => {} };
      },
    }),
  );
}

it("matches the full fallback on ties, independent sample times and mixed hosts without reading owners", () => {
  const a = frame(10, 3);
  const b = frame(20, 3);
  epic("one", "host-a", a);
  epic("two", "host-a", { ...b, app: { ...b.app, hostCpuCount: 8 } });
  const full = vi.spyOn(resourcesRegistry, "getGlobalProjection");
  render(<TooltipProvider>{footer("host-a", false, null)}</TooltipProvider>);
  function check(
    text: string,
    appTime: number,
    treeTime: number,
    sampleTime: number,
  ) {
    expect(value()?.textContent).toBe(text);
    expect(full).not.toHaveBeenCalled();
    const projection = resourcesRegistry.getGlobalProjection();
    expect(projection.hostId).toBe("host-a");
    expect(projection.sampledAt).toBe(sampleTime);
    expect(projection.app?.sampledAt ?? null).toBe(appTime);
    expect(projection.hostTree?.sampledAt ?? null).toBe(treeTime);
    full.mockClear();
  }
  check("10%", 3, 3, 3);
  act(() =>
    epic("three", "host-a", {
      ...frame(30, 4),
      hostTree: { ...b.hostTree, sampledAt: 1 },
      app: null,
    }),
  );
  check("20%", 3, 1, 4);
  act(() =>
    epic("four", "host-a", {
      ...frame(1, 5),
      hostTree: null,
      app: { ...b.app, sampledAt: 6, hostCpuCount: 8 },
    }),
  );
  check("40%", 6, 1, 6);
  act(() => epic("five", "host-b", a));
  expect(button().getAttribute("aria-label")).toContain("cpu unavailable");
  expect(resourcesRegistry.getGlobalProjection().sampledAt).toBeNull();
});

it("switches between samples, compact and detailed readings from the current inputs", async () => {
  const scene = (sample: boolean) => (
    <SampleSceneContext value={sample}>
      {monitor(footer("host-a", true, null))}
    </SampleSceneContext>
  );
  const root = render(scene(true));
  publish(frame(88, 1));
  expect(value()?.textContent).toBe("12%");
  expect(ipc).not.toHaveBeenCalled();
  quietHost(frame(90, 2));
  root.rerender(scene(false));
  await settle();
  expect(value()?.textContent).toBe("90%");
  expect(value()?.className).toContain(RUNNING_LOW_TEXT_CLASS_NAME);
  await tick(2);
  act(() =>
    useLayoutStore
      .getState()
      .setRegionValues("resourceMonitor", { density: "compact" }),
  );
  expect(button().getAttribute("aria-label")).toBe(
    "Resources: cpu 92% (14.7 of 16 cores)",
  );
  act(() =>
    useLayoutStore
      .getState()
      .setRegionValues("resourceMonitor", { density: "detailed", cpu: false }),
  );
  expect(button().getAttribute("aria-label")).toBe("Resources: procs 4");
  expect(
    screen
      .getByTestId("status-bar-resource-metric-processes")
      .hasAttribute("data-slot"),
  ).toBe(false);
  expect(ipc).toHaveBeenCalledTimes(2);
  quietHost(frame(60, 3));
});

it("continues on the remaining global lease after one of two triggers leaves", async () => {
  const first = await start(10);
  const second = render(monitor(footer("host-a", true, null)));
  publish(frame(9, 2));
  await tick(2);
  expect(screen.getAllByText("11%")).toHaveLength(2);
  first.unmount();
  resetCounts();
  publish(frame(10, 3));
  expect(value()?.textContent).toBe("12%");
  expectRenders("ResourceButton", "MetricValue");
  second.unmount();
  expect(resourcesRegistry.getGlobal()).toBeNull();
});

function header(
  form: "inline" | "rows" | "readout" | "strip" | "glyph" | "tile",
) {
  return (
    <TooltipProvider>
      <Profiler id="header" onRender={commits}>
        <ResourceMonitorPopover
          trigger="header-button"
          form={form}
          claimsOpenAction={false}
        />
      </Profiler>
    </TooltipProvider>
  );
}

it("refits inline in both directions during the text commit", async () => {
  useLayoutStore
    .getState()
    .setRegionValues("resourceMonitor", { processes: false });
  // JSDOM has no layout. Model the threshold without firing ResizeObserver.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const metric = this.dataset.testid === "status-bar-resource-metric-cpu";
      return metric
        ? new DOMRect(20, 0, this.textContent === "cpu0.99%" ? 85 : 75, 16)
        : new DOMRect(0, 0, 100, 16);
    },
  );
  render(header("inline"));
  await settle();
  const button = screen.getByTestId("resource-monitor-header-button");
  const fallback = () => button.querySelector("[data-readings-fallback]");
  publish(frame(0, 1));
  expect(value()?.textContent).toBe("0%");
  expect(fallback()).toBeNull();
  publish(frame(0.99, 2));
  expect(fallback()).not.toBeNull();
  expect(button.getAttribute("aria-label")).toBe(
    "Resources: cpu 0.99% (0.2 of 16 cores)",
  );
  publish(frame(0, 3));
  expect(fallback()).toBeNull();
});

it("measures rows once per changed display and skips equal output", async () => {
  useLayoutStore
    .getState()
    .setRegionValues("resourceMonitor", { memory: true, ramShare: true });
  ipc.mockResolvedValue({ appMetrics: [] });
  render(header("rows"));
  await settle();
  publish(frame(10, 1));
  const trigger = screen.getByTestId("resource-monitor-header-button");
  const cpu = screen.getByTestId("status-bar-resource-metric-cpu");
  const line = cpu.parentElement;
  if (!line) throw new Error("Missing readings line");
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  const measured = vi
    .spyOn(line, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 100, 16));
  for (const child of line.children) {
    vi.spyOn(child, "getBoundingClientRect").mockImplementation(() => {
      if (child !== cpu) return new DOMRect(0, 16, 80, 16);
      return new DOMRect(20, 0, cpu.textContent === "cpu12%" ? 90 : 70, 16);
    });
  }
  const check = (
    sample: ResourcesProjectionPayload,
    changes: number,
    hidden: boolean,
  ) => {
    const fields = Array.from(
      trigger.querySelectorAll('[data-testid^="status-bar-resource-metric-"]'),
    );
    expect(fields).toHaveLength(4);
    const before = fields.map((field) => field.textContent);
    measured.mockClear();
    observe.mockClear();
    publish(sample);
    expect(
      fields.filter((field, index) => field.textContent !== before[index]),
    ).toHaveLength(changes);
    expect(trigger.querySelector("[data-readings-fallback]") !== null).toBe(
      hidden,
    );
    expect
      .soft(measured, changes + " printed changes")
      .toHaveBeenCalledTimes(changes === 0 ? 0 : 1);
    expect.soft(observe).not.toHaveBeenCalledWith(line);
  };
  check(frame(11, 2), 1, false);
  const two = frame(12, 3);
  check({ ...two, hostTree: { ...two.hostTree, processCount: 7 } }, 2, true);
  const four = frame(13, 4);
  check(
    {
      ...four,
      hostTree: { ...four.hostTree, rssBytes: 1024, processCount: 12 },
    },
    4,
    false,
  );
  check(
    {
      ...four,
      sampledAt: 5,
      hostTree: { ...four.hostTree, rssBytes: 1024, processCount: 12 },
    },
    0,
    false,
  );
});

it("keeps a static strip name and reselects the current sample across header forms", async () => {
  useLayoutStore
    .getState()
    .setRegionValues("resourceMonitor", { cpu: false, processes: false });
  const root = render(header("strip"));
  await settle();
  publish(frame(10, 1));
  const trigger = screen.getByTestId("resource-monitor-header-button");
  resetCounts();
  publish(frame(12, 2));
  expect(trigger.getAttribute("aria-label")).toBe("Resources");
  expectRenders();
  fireEvent.focus(trigger);
  await settle();
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip.textContent).toContain(
    "Resources · CPU 12% (1.9 of 16 cores)",
  );
  publish(frame(85, 3));
  expect(tooltip.textContent).toContain(
    "Resources · CPU 85% (13.6 of 16 cores)",
  );
  expect(trigger.querySelector("svg")?.getAttribute("class")).toContain(
    RUNNING_LOW_TEXT_CLASS_NAME,
  );
  fireEvent.blur(trigger);
  root.rerender(header("readout"));
  expect(screen.getByTestId("resource-cpu-reading").textContent).toBe(
    "cpu 85%",
  );
  resetCounts();
  publish(frame(86, 4));
  expect(
    screen
      .getByTestId("resource-monitor-header-button")
      .getAttribute("aria-label"),
  ).toBe("Resources: cpu 86% (13.8 of 16 cores)");
  expectRenders("ResourceButton", "CpuReadingText");
  for (const form of ["glyph", "tile"] as const) {
    root.rerender(header(form));
    expect(resourcesRegistry.getGlobal()).toBeNull();
    expect(screen.getByRole("button", { name: "Resources" }).textContent).toBe(
      "",
    );
  }
});

it("stops reading before the stream sibling releases the last lease", async () => {
  const root = await start(12);
  const read = vi.spyOn(resourcesRegistry, "getGlobalScopeSupport");
  publish(frame(13, 2));
  expect(read).toHaveBeenCalled();
  read.mockClear();
  root.unmount();
  expect(resourcesRegistry.getGlobal()).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it("follows the current process span through availability and subsequent child-only resizes", async () => {
  useLayoutStore.getState().setRegionValues("resourceMonitor", {
    cpu: false,
    processes: true,
  });
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  const testId = "status-bar-resource-metric-processes";
  let width = 70;
  const measured = new Set<HTMLElement>();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      measured.add(this);
      return this.isConnected && this.dataset.testid === testId
        ? new DOMRect(20, 0, width, 16)
        : new DOMRect(0, 0, 100, 16);
    },
  );
  render(header("rows"));
  await settle();
  const trigger = screen.getByTestId("resource-monitor-header-button");
  const fallback = () => trigger.querySelector("[data-readings-fallback]");
  const resize = (next: number) => {
    width = next;
    measured.clear();
    act(() => DeliverableResizeObserver.deliver());
  };
  const initial = screen.getByTestId(testId);
  resize(70);
  publish(frame(10, 1));
  const available = screen.getByTestId(testId);
  expect(available.textContent).toBe("procs4");
  expect(available.hasAttribute("data-slot")).toBe(false);
  // Drain initial observations before changing only the current child.
  resize(70);
  expect(fallback()).toBeNull();
  resize(90);
  expect(fallback()).not.toBeNull();
  if (!initial.isConnected) expect(measured.has(initial)).toBe(false);
  publish({ ...frame(10, 2), app: null, hostTree: null });
  expect(screen.getByTestId(testId).textContent).toContain("unavailable");
  resize(90);
  expect(fallback()).not.toBeNull();
  resize(70);
  expect(fallback()).toBeNull();
  if (!available.isConnected) expect(measured.has(available)).toBe(false);
});

it("keeps CPU and processes when the host omits RSS with a valid tree", async () => {
  useLayoutStore
    .getState()
    .setRegionValues("resourceMonitor", { memory: true, ramShare: true });
  ipc.mockResolvedValue({ appMetrics: [] });
  render(header("rows"));
  await settle();
  const base = frame(10, 1);
  publish(base);
  const cpu = value();
  const procs = screen.getByTestId("status-bar-resource-metric-processes");
  publish({ ...frame(10, 2), hostTree: { ...base.hostTree, rssBytes: null } });
  expect(value()).toBe(cpu);
  expect(cpu?.textContent).toBe("10%");
  expect(screen.getByTestId("status-bar-resource-metric-processes")).toBe(
    procs,
  );
  expect(procs.textContent).toBe("procs3");
  expect(
    screen.getByTestId("status-bar-resource-metric-memory").textContent,
  ).toContain("mem: unavailable");
  expect(
    screen.getByTestId("status-bar-resource-metric-ramShare").textContent,
  ).toContain("ram: unavailable");
  publish(frame(10, 3));
  expect(
    screen.getByTestId("status-bar-resource-metric-memory").textContent,
  ).toBe("mem512 B");
  expect(
    screen.getByTestId("status-bar-resource-metric-ramShare").textContent,
  ).toBe("ram50%");
});

it("keeps the memory numerator when RAM loses its total", async () => {
  useLayoutStore.getState().setRegionValues("resourceMonitor", {
    cpu: false,
    processes: false,
    memory: true,
    ramShare: true,
  });
  ipc.mockResolvedValue({ appMetrics: [] });
  render(header("inline"));
  await settle();
  const base = frame(10, 1);
  publish(base);
  const memory = screen.getByTestId("status-bar-resource-metric-memory");
  publish({ ...frame(10, 2), app: { ...base.app, hostTotalMemoryBytes: 0 } });
  expect(screen.getByTestId("status-bar-resource-metric-memory")).toBe(memory);
  expect(memory.textContent).toBe("mem512 B");
  const ram = screen.getByTestId("status-bar-resource-metric-ramShare");
  expect(ram.textContent).toContain("ram: unavailable");
  fireEvent.focus(ram);
  await settle();
  const explanation = screen.getByRole("tooltip", {
    name: /doesn't report how much memory it has/,
  });
  expect(ram.getAttribute("aria-describedby")).toBe(explanation.id);
  publish(frame(10, 3));
  expect(
    screen.getByTestId("status-bar-resource-metric-ramShare").textContent,
  ).toBe("ram50%");
  expect(explanation.isConnected).toBe(false);
});

it("keeps keyboard focus and the open tooltip on one header button through density and heat changes", async () => {
  const root = render(header("strip"));
  await settle();
  publish(frame(12, 1));
  const trigger = screen.getByTestId("resource-monitor-header-button");
  act(() => trigger.focus());
  await settle();
  const tooltip = screen.getByRole("tooltip");
  const checkAnchor = () => {
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("tooltip")).toBe(tooltip);
    expect(trigger.getAttribute("aria-describedby")).toBe(tooltip.id);
  };
  root.rerender(header("inline"));
  checkAnchor();
  expect(trigger.getAttribute("aria-label")).toContain("cpu 12%");
  expect(tooltip.textContent).not.toContain("CPU 12%");
  root.rerender(header("strip"));
  checkAnchor();
  expect(tooltip.textContent).toContain("CPU 12%");
  const icon = trigger.querySelector("svg");
  publish(frame(85, 2));
  checkAnchor();
  expect(icon?.getAttribute("class")).toContain(RUNNING_LOW_TEXT_CLASS_NAME);
  publish(frame(10, 3));
  checkAnchor();
  expect(icon?.getAttribute("class")).not.toContain(
    RUNNING_LOW_TEXT_CLASS_NAME,
  );
  for (const form of ["tile", "glyph", "strip"] as const) {
    root.rerender(header(form));
    checkAnchor();
    expect(trigger.querySelector("svg")).toBe(icon);
  }
});

it("keeps the footer tooltip anchored when compact switches to empty detailed and back", async () => {
  const layout = useLayoutStore.getState();
  layout.setRegionValues("resourceMonitor", {
    cpu: false,
    processes: false,
    density: "compact",
  });
  render(monitor(footer("host-a", true, null)));
  await settle();
  const icon = screen.getByTestId("status-bar-resource-cpu-icon");
  fireEvent.focus(icon);
  await settle();
  const tooltip = screen.getByRole("tooltip");
  const text = tooltip.firstChild;
  expect(text).toBeInstanceOf(Text);
  const observer = new MutationObserver(() => {});
  observer.observe(tooltip, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  const checkText = () => {
    expect.soft(tooltip.firstChild === text).toBe(true);
    expect
      .soft(observer.takeRecords().map((record) => record.type))
      .toEqual(["characterData"]);
  };
  try {
    act(() =>
      layout.setRegionValues("resourceMonitor", { density: "detailed" }),
    );
    expect(screen.getByTestId("status-bar-resource-no-metrics")).toBe(icon);
    expect(tooltip.textContent).toBe("No metrics selected");
    checkText();
    act(() =>
      layout.setRegionValues("resourceMonitor", { density: "compact" }),
    );
    expect(screen.getByTestId("status-bar-resource-cpu-icon")).toBe(icon);
    expect(tooltip.textContent).toBe("Waiting for resource data.");
    checkText();
  } finally {
    observer.disconnect();
  }
});
