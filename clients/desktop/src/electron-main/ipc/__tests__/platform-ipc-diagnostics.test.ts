import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import { registerPlatformIpc } from "../platform-ipc";

const diagnostics = vi.hoisted(() => ({
  handleGetMetrics: vi.fn(),
  handleGetAppMetrics: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string): string => `/tmp/traycer-test-${name}`,
  },
}));
vi.mock("../../app/diagnostics", () => ({
  handleGetMetrics: diagnostics.handleGetMetrics,
  handleGetAppMetrics: diagnostics.handleGetAppMetrics,
  handleTakeHeapSnapshot: vi.fn(),
  handleMeasureJsHeaps: vi.fn(),
  handleTraceStart: vi.fn(),
  handleTraceStop: vi.fn(),
}));

type InvokeHandler = (event: IpcMainInvokeEvent) => unknown;

const handlers = new Map<string, InvokeHandler>();
registerPlatformIpc({
  authSession: new DesktopAuthSession(),
  handleInvoke: (channel, handler) => {
    handlers.set(channel, handler);
  },
  resolveSenderWindowId: () => null,
});

function invoke(channel: string): unknown {
  const handler = handlers.get(channel);
  if (handler === undefined) throw new Error(`${channel} is not registered`);
  return handler({} as IpcMainInvokeEvent);
}

describe("platform IPC diagnostics channels", () => {
  beforeEach(() => {
    diagnostics.handleGetMetrics.mockReset();
    diagnostics.handleGetAppMetrics.mockReset();
  });

  it("answers the per-process channel from handleGetAppMetrics alone", () => {
    const appMetrics = { appMetrics: [] };
    diagnostics.handleGetAppMetrics.mockReturnValue(appMetrics);

    expect(invoke(RunnerHostInvoke.diagnosticsGetAppMetrics)).toBe(appMetrics);

    expect(diagnostics.handleGetAppMetrics).toHaveBeenCalledOnce();
    expect(diagnostics.handleGetMetrics).not.toHaveBeenCalled();
  });

  it("still answers the full channel from handleGetMetrics alone", () => {
    const metrics = Promise.resolve({ appMetrics: [] });
    diagnostics.handleGetMetrics.mockReturnValue(metrics);

    expect(invoke(RunnerHostInvoke.diagnosticsGetMetrics)).toBe(metrics);

    expect(diagnostics.handleGetMetrics).toHaveBeenCalledOnce();
    expect(diagnostics.handleGetAppMetrics).not.toHaveBeenCalled();
  });
});
