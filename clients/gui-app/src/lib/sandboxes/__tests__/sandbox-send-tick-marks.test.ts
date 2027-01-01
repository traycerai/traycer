import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { appLogger } from "@/lib/logger";
import {
  beginSandboxCreateTiming,
  finishSandboxCreateTiming,
  markSandboxCreate,
  setSandboxDeliveryClockForTests,
  takeSandboxCreateTiming,
  watchSandboxFlush,
  watchSandboxReceipt,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";

let now = 0;
let info: MockInstance<typeof appLogger.info>;

beforeEach(() => {
  vi.useFakeTimers();
  now = 0;
  setSandboxDeliveryClockForTests(() => now);
  vi.spyOn(performance, "now").mockImplementation(() => now);
  info = vi.spyOn(appLogger, "info");
});

afterEach(() => {
  setSandboxDeliveryClockForTests(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the Send's late ticks", () => {
  it("says nothing of a write it cannot tell is the flush's own", async () => {
    const written = Promise.withResolvers<{
      readonly revision: number;
      readonly writeMs: number;
    }>();
    const bridge = createDesktopPerWindowProjectionBridge({
      update: () => written.promise,
    });
    beginSandboxCreateTiming("send-ticks", 0);
    void bridge.update({ activeTabId: "tab-a" });
    watchSandboxFlush("send-ticks");
    const flush = bridge.flush();
    now += 200;
    await vi.advanceTimersByTimeAsync(0);
    written.resolve({ revision: 1, writeMs: 150 });
    await flush;
    const timing = takeSandboxCreateTiming("send-ticks");
    markSandboxCreate(timing, "issued");
    finishSandboxCreateTiming(timing);

    expect(info).toHaveBeenCalledWith("[sandbox-create]", {
      pendingId: "send-ticks",
      handedMs: 0,
      runMs: 200,
      issuedMs: 200,
      flushLateMs: 200,
    });
    bridge.dispose();
  });

  it("discards an abandoned press even if the draft flush never settles", () => {
    beginSandboxCreateTiming("send-stopped", 0);
    watchSandboxFlush("send-stopped");
    now = 15 * 60_000;
    vi.advanceTimersByTime(now);

    // A later recovery starts at the run, without the old press or flush.
    const timing = takeSandboxCreateTiming("send-stopped");
    markSandboxCreate(timing, "issued");
    finishSandboxCreateTiming(timing);
    expect(info).toHaveBeenCalledExactlyOnceWith("[sandbox-create]", {
      pendingId: "send-stopped",
      runMs: 0,
      issuedMs: 0,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times the receipt's two blocking calls in place and logs on a later task", async () => {
    const ticks = watchSandboxReceipt("send-ticks");
    const order: string[] = [];
    ticks.register(() => {
      now += 7;
      order.push("registered");
    });
    // Synchronous: the Send awaits nothing the marks added.
    const recorded = ticks.ipc(() => {
      now += 11;
      order.push("recorded");
      return "recorded" as const;
    });
    ticks.end();
    expect(recorded).toBe("recorded");
    expect(order).toEqual(["registered", "recorded"]);
    expect(info).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(0);

    expect(info).toHaveBeenCalledExactlyOnceWith("[sandbox-delivery] receipt", {
      pendingId: "send-ticks",
      receiptLateMs: 18,
      receiptRegisterMs: 7,
      receiptIpcMs: 11,
    });
  });
});
