import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { appLogger } from "@/lib/logger";
import {
  beginSandboxCreateTiming,
  dropSandboxCreateTiming,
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
    const flushed = watchSandboxFlush("send-ticks");
    const flush = bridge.flush().finally(flushed);
    now += 200;
    await vi.advanceTimersByTimeAsync(0);
    written.resolve({ revision: 1, writeMs: 150 });
    await flush;
    markSandboxCreate("send-ticks", "issued");
    finishSandboxCreateTiming("send-ticks");

    expect(info).toHaveBeenCalledWith("[sandbox-create]", {
      pendingId: "send-ticks",
      handedMs: 0,
      issuedMs: 200,
      flushLateMs: 200,
    });
    bridge.dispose();
  });

  it("stops watching long tasks when a flush ends with no create to follow", async () => {
    const watching = new Set<object>();
    class Observer {
      static readonly supportedEntryTypes = ["longtask"];
      observe(): void {
        watching.add(this);
      }
      disconnect(): void {
        watching.delete(this);
      }
      takeRecords(): PerformanceEntry[] {
        return [];
      }
    }
    vi.stubGlobal("PerformanceObserver", Observer);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    beginSandboxCreateTiming("send-stopped", 0);
    const flushed = watchSandboxFlush("send-stopped");
    expect(watching.size).toBe(1);
    flushed();
    await vi.advanceTimersByTimeAsync(0);

    expect(watching.size).toBe(0);
    dropSandboxCreateTiming("send-stopped");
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
