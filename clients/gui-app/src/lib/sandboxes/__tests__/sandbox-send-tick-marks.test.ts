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
  it("puts the flush's lateness and main's write time on the create line", async () => {
    const written = Promise.withResolvers<{
      readonly revision: number;
      readonly writeMs: number;
    }>();
    const bridge = createDesktopPerWindowProjectionBridge({
      update: () => {
        now += 3;
        return written.promise;
      },
    });
    beginSandboxCreateTiming("send-ticks", 0);
    void bridge.update({ activeTabId: "tab-a" });
    const flushed = watchSandboxFlush("send-ticks");
    const flush = bridge.flush().finally(flushed);
    now += 200;
    await vi.advanceTimersByTimeAsync(0);
    written.resolve({ revision: 1, writeMs: 150 });
    await flush;
    markSandboxCreate("send-ticks", "issued");
    finishSandboxCreateTiming("send-ticks");

    expect(info).toHaveBeenCalledWith(
      "[sandbox-create]",
      expect.objectContaining({
        flushLateMs: 203,
        flushEnqueueMs: 3,
        flushIpcMs: 200,
        flushWriteMs: 150,
      }),
    );
    bridge.dispose();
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
