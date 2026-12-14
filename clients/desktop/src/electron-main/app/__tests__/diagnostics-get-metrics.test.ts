import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  app: {
    getAppMetrics: vi.fn((): ReadonlyArray<Electron.ProcessMetric> => []),
  },
  contentTracing: {
    startRecording: vi.fn(() => Promise.resolve()),
    stopRecording: vi.fn(() => Promise.resolve("")),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("@sentry/electron/main", () => ({
  isInitialized: vi.fn((): boolean => true),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

import { app } from "electron";
import { handleGetAppMetrics, handleGetMetrics } from "../diagnostics";

const PROCESS_MEMORY: Electron.ProcessMemoryInfo = {
  private: 102_400,
  residentSet: 204_800,
  shared: 51_200,
};

function nativeMetric(
  pid: number,
  type: Electron.ProcessMetric["type"],
  percentCPUUsage: number,
): Electron.ProcessMetric {
  return {
    pid,
    type,
    creationTime: 0,
    cpu: { percentCPUUsage, idleWakeupsPerSecond: 3 },
    memory: { workingSetSize: 51_200, peakWorkingSetSize: 61_440 },
  };
}

// Electron already reports machine share. The boundary changes the field name
// to keep that unit distinct from host per-core CPU values.
const NATIVE_METRICS = [
  nativeMetric(100, "Browser", 6.25),
  nativeMetric(200, "Tab", 0.5),
];
const BOUNDARY_METRICS = [
  {
    pid: 100,
    type: "Browser",
    creationTime: 0,
    cpu: { cpuSharePercent: 6.25, idleWakeupsPerSecond: 3 },
    memory: { workingSetSize: 51_200, peakWorkingSetSize: 61_440 },
  },
  {
    pid: 200,
    type: "Tab",
    creationTime: 0,
    cpu: { cpuSharePercent: 0.5, idleWakeupsPerSecond: 3 },
    memory: { workingSetSize: 51_200, peakWorkingSetSize: 61_440 },
  },
];

describe("the diagnostics metrics handlers", () => {
  // `getProcessMemoryInfo` exists only inside Electron's process object. It
  // requests a memory dump on Chromium's MemoryInfra thread on every call.
  const getProcessMemoryInfo = vi.fn(() => Promise.resolve(PROCESS_MEMORY));

  beforeEach(() => {
    getProcessMemoryInfo.mockClear();
    Object.defineProperty(process, "getProcessMemoryInfo", {
      configurable: true,
      value: getProcessMemoryInfo,
    });
    vi.mocked(app.getAppMetrics).mockReturnValue(NATIVE_METRICS);
  });

  afterEach(() => {
    Reflect.deleteProperty(process, "getProcessMemoryInfo");
    vi.mocked(app.getAppMetrics).mockReset();
  });

  it("handleGetMetrics keeps the main process's memory reading and CPU time beside the renamed per-process figures", async () => {
    const metrics = await handleGetMetrics();

    expect(metrics).toEqual({
      main: PROCESS_MEMORY,
      appMetrics: BOUNDARY_METRICS,
      cpuUsage: { user: expect.any(Number), system: expect.any(Number) },
    });
    expect(getProcessMemoryInfo).toHaveBeenCalledOnce();
  });

  it("handleGetAppMetrics answers the renamed per-process figures alone, without asking for a memory reading", () => {
    const metrics = handleGetAppMetrics();

    expect(metrics).toStrictEqual({ appMetrics: BOUNDARY_METRICS });
    expect(getProcessMemoryInfo).not.toHaveBeenCalled();
  });
});
