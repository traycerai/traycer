import { afterEach, describe, expect, it, vi } from "vitest";
import {
  desktopAppResourceUsageFromMetrics,
  describeDesktopJsHeapIsolate,
  getDesktopDiagnosticsBridge,
  getDesktopJsHeapBridge,
  type DesktopJsHeapIsolate,
  type DesktopProcessMetricsSnapshot,
} from "@/lib/resources/desktop-app-resource-usage";

function snapshot(
  appMetrics: DesktopProcessMetricsSnapshot["appMetrics"],
): DesktopProcessMetricsSnapshot {
  return { appMetrics };
}

function setRunnerHost(value: object): void {
  Object.defineProperty(globalThis, "runnerHost", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "runnerHost");
});

describe("getDesktopDiagnosticsBridge", () => {
  it("returns the diagnostics bridge when getMetrics is present", () => {
    const getMetrics = vi.fn(() => Promise.resolve(snapshot([])));
    setRunnerHost({
      platform: {
        diagnostics: {
          getMetrics,
        },
      },
    });

    expect(getDesktopDiagnosticsBridge()).toEqual({ getMetrics });
  });

  it("reads the per-process figures alone when the shell offers them, and the full snapshot only when it does not", async () => {
    const getAppMetrics = vi.fn(() => Promise.resolve(snapshot([])));
    const getMetrics = vi.fn(() => Promise.resolve(snapshot([])));
    setRunnerHost({ platform: { diagnostics: { getAppMetrics, getMetrics } } });

    await getDesktopDiagnosticsBridge()?.getMetrics();

    expect(getAppMetrics).toHaveBeenCalledOnce();
    expect(getMetrics).not.toHaveBeenCalled();

    // A shell that predates the per-process channel.
    setRunnerHost({ platform: { diagnostics: { getMetrics } } });

    await getDesktopDiagnosticsBridge()?.getMetrics();

    expect(getMetrics).toHaveBeenCalledOnce();
  });

  it("returns null when runnerHost is missing", () => {
    expect(getDesktopDiagnosticsBridge()).toBeNull();
  });

  it("returns null for missing platform diagnostics", () => {
    setRunnerHost({ platform: {} });

    expect(getDesktopDiagnosticsBridge()).toBeNull();
  });

  it("returns null for malformed diagnostics", () => {
    setRunnerHost({
      platform: {
        diagnostics: {},
      },
    });

    expect(getDesktopDiagnosticsBridge()).toBeNull();
  });
});

describe("desktopAppResourceUsageFromMetrics", () => {
  it("groups Electron app metrics into main, renderer, and other usage", () => {
    const usage = desktopAppResourceUsageFromMetrics(
      snapshot([
        {
          pid: 10,
          type: "Browser",
          cpu: { cpuSharePercent: 0.5 },
          memory: { workingSetSize: 100 },
        },
        {
          pid: 11,
          type: "Tab",
          cpu: { cpuSharePercent: 0.25 },
          memory: { workingSetSize: 200 },
        },
        {
          pid: 12,
          type: "renderer",
          cpu: { cpuSharePercent: 0.75 },
          memory: { workingSetSize: 300 },
        },
        {
          pid: 13,
          type: "GPU",
          cpu: { cpuSharePercent: 1.5 },
          memory: { workingSetSize: 400 },
        },
      ]),
      123,
    );

    expect(usage.sampledAt).toBe(123);
    expect(usage.main).toEqual({
      cpuSharePercent: 0.5,
      rssBytes: 100 * 1024,
      processCount: 1,
    });
    expect(usage.renderer).toEqual({
      cpuSharePercent: 1,
      rssBytes: 500 * 1024,
      processCount: 2,
    });
    expect(usage.other).toEqual({
      cpuSharePercent: 1.5,
      rssBytes: 400 * 1024,
      processCount: 1,
    });
    expect(usage.cpuSharePercent).toBe(3);
    expect(usage.rssBytes).toBe(1000 * 1024);
    expect(usage.processCount).toBe(4);
  });

  it("clamps negative and non-finite metric values to zero", () => {
    const usage = desktopAppResourceUsageFromMetrics(
      snapshot([
        {
          pid: 10,
          type: "Browser",
          cpu: { cpuSharePercent: Number.NaN },
          memory: { workingSetSize: -10 },
        },
        {
          pid: 0,
          type: "Tab",
          cpu: { cpuSharePercent: -1 },
          memory: { workingSetSize: Number.POSITIVE_INFINITY },
        },
      ]),
      123,
    );

    expect(usage.cpuSharePercent).toBe(0);
    expect(usage.rssBytes).toBe(0);
    expect(usage.processCount).toBe(1);
  });
});

describe("getDesktopJsHeapBridge", () => {
  it("returns null when runnerHost is missing", () => {
    expect(getDesktopJsHeapBridge()).toBeNull();
  });

  it("returns null when measureJsHeaps is absent", () => {
    setRunnerHost({ platform: { diagnostics: {} } });

    expect(getDesktopJsHeapBridge()).toBeNull();
  });

  it("returns the bridge when measureJsHeaps is present", () => {
    const measureJsHeaps = vi.fn(() => Promise.resolve(null));
    setRunnerHost({
      platform: {
        diagnostics: {
          measureJsHeaps,
        },
      },
    });

    expect(getDesktopJsHeapBridge()).toEqual({ measureJsHeaps });
  });
});

describe("describeDesktopJsHeapIsolate", () => {
  function isolate(kind: "page" | "worker", url: string): DesktopJsHeapIsolate {
    return {
      kind,
      url,
      usedBytes: 0,
      totalBytes: 0,
      embedderBytes: null,
      backingStorageBytes: null,
    };
  }

  it("labels the page isolate as This window regardless of its URL", () => {
    expect(
      describeDesktopJsHeapIsolate(
        isolate("page", "app://renderer/index.html"),
      ),
    ).toBe("This window");
  });

  it("labels an epic-runtime-worker chunk as Task runtime worker", () => {
    expect(
      describeDesktopJsHeapIsolate(
        isolate(
          "worker",
          "app://renderer/assets/epic-runtime-worker-entry-BKyjY2bC.js",
        ),
      ),
    ).toBe("Task runtime worker");
  });

  it("labels a pdf.worker chunk as PDF worker", () => {
    expect(
      describeDesktopJsHeapIsolate(
        isolate("worker", "app://renderer/assets/pdf.worker.min-abc123.mjs"),
      ),
    ).toBe("PDF worker");
  });

  it("labels a bare worker- chunk as Diff highlighter worker", () => {
    expect(
      describeDesktopJsHeapIsolate(
        isolate("worker", "app://renderer/assets/worker-DMI2JaPh.js"),
      ),
    ).toBe("Diff highlighter worker");
  });

  it("falls back to a generic Worker (<file>) label for an unrecognized chunk", () => {
    expect(
      describeDesktopJsHeapIsolate(
        isolate("worker", "app://renderer/assets/mystery-chunk-xyz.js"),
      ),
    ).toBe("Worker (mystery-chunk-xyz.js)");
  });

  it("falls back to bare Worker when the URL has no file part", () => {
    expect(describeDesktopJsHeapIsolate(isolate("worker", ""))).toBe("Worker");
  });
});
