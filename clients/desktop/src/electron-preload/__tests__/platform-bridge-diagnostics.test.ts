import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";

const invoked = vi.hoisted(() => ({ channels: [] as string[] }));

vi.mock("electron", () => ({
  ipcRenderer: {
    invoke: (channel: string): Promise<unknown> => {
      invoked.channels.push(channel);
      return Promise.resolve({ appMetrics: [] });
    },
    on: (): void => undefined,
    removeListener: (): void => undefined,
  },
}));

import { buildPlatformBridge } from "../platform-bridge";

describe("the preload platform bridge's diagnostics", () => {
  beforeEach(() => {
    invoked.channels.length = 0;
  });

  it("asks main for the per-process figures over their own channel", async () => {
    await buildPlatformBridge().diagnostics.getAppMetrics();

    expect(invoked.channels).toEqual([
      RunnerHostInvoke.diagnosticsGetAppMetrics,
    ]);
  });

  it("asks main for the full snapshot over the channel it always used", async () => {
    await buildPlatformBridge().diagnostics.getMetrics();

    expect(invoked.channels).toEqual([RunnerHostInvoke.diagnosticsGetMetrics]);
  });
});
