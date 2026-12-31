import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { selectOpen } from "@/lib/perf/open-timing";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  DESKTOP_RETENTION_PROFILE,
  MOBILE_RETENTION_PROFILE,
  setRetentionProfile,
} from "@/stores/replica-memory/retention-profile";
import {
  __setEpicRuntimeWorkerFactoryForTests as override,
  getEpicRuntimeWorkerFactoryOverride,
} from "../epic-runtime-worker-factory-slot";
import { getEpicRuntimeWorkerFactory } from "../epic-session-registry";
import {
  disposeSpareOnBundleChange,
  installSpareEpicWorker,
} from "../spare-epic-worker";

const memory = vi.hoisted(() => ({
  high: false,
  charge: () => {},
  settle: () => {},
}));
vi.mock(
  "@/stores/replica-memory/process-memory-accountant",
  async (original) => ({
    ...(await original<
      typeof import("@/stores/replica-memory/process-memory-accountant")
    >()),
    readProcessMemoryRuntime: () => ({
      accountant: {
        snapshot: () => ({
          totalChargedBytes: memory.high ? 200 * 1024 * 1024 : 0,
        }),
      },
    }),
    subscribeProcessMemorySettlements: (fn: () => void) => {
      memory.settle = fn;
      return () => {};
    },
    subscribeProcessMemoryProvisionalCharges: (fn: () => void) => {
      memory.charge = fn;
      return () => {};
    },
  }),
);

const enroll = vi.hoisted(() =>
  vi.fn((worker: Worker) => worker.postMessage("opt-in")),
);
vi.mock("@/stores/epics/open-epic/runtime/worker/worker-error-reports", () => ({
  enrollWorkerForErrorReports: enroll,
}));

const workers: Raw[] = [];
let throws = false;
class Raw extends EventTarget {
  posts: unknown[] = [];
  terminate = vi.fn();
  constructor() {
    super();
    if (throws) throw new Error("constructor");
    workers.push(this);
  }
  postMessage(value: unknown) {
    this.posts.push(value);
  }
}
const idle: IdleRequestCallback[] = [];
const originalFactory = getEpicRuntimeWorkerFactoryOverride();
let stop: (() => void) | undefined;
const present = () =>
  selectOpen(
    { epicId: "a", tabId: "b", kind: "chat", chatId: "c", instanceId: "d" },
    performance.now(),
    null,
  )?.finish("painted");
function runIdle() {
  const next = idle.shift();
  if (!next) throw new Error("no idle opportunity");
  next({ didTimeout: false, timeRemaining: () => 10 });
}
function fill() {
  present();
  runIdle();
}
const demand = () => getEpicRuntimeWorkerFactory()();

beforeEach(() => {
  override(null);
  vi.stubGlobal("Worker", Raw);
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) =>
    idle.push(callback),
  );
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  stop = installSpareEpicWorker(true);
});
afterEach(() => {
  stop?.();
  selectOpen(null, performance.now(), null);
  override(originalFactory);
  setRetentionProfile(DESKTOP_RETENTION_PROFILE);
  setDesktopWindowOnScreen(true);
  useAuthStore.getState().setSignedOut();
  idle.length = workers.length = 0;
  throws = memory.high = false;
  enroll.mockClear();
  vi.unstubAllGlobals();
});

it("claims an unbootstrapped module while loading, enrolling only on demand before bridge traffic", () => {
  fill();
  expect(workers).toHaveLength(1);
  expect(workers[0].posts).toEqual([]);
  expect(enroll).not.toHaveBeenCalled();
  demand().postMessage("bootstrap", []);
  expect(enroll).toHaveBeenCalledTimes(1);
  expect(workers[0].posts).toEqual(["opt-in", "bootstrap"]);
  demand().postMessage("second", []);
  expect(workers[1].posts).toEqual(["opt-in", "second"]);
  stop?.();
  expect(workers[0].terminate).not.toHaveBeenCalled();
});

it("cancels queued speculation on a miss and skips an idle callback during another switch", () => {
  present();
  demand();
  runIdle();
  expect(workers).toHaveLength(1);
  present();
  selectOpen(
    { epicId: "e", tabId: "f", kind: "chat", chatId: "c", instanceId: "d" },
    performance.now(),
    null,
  );
  runIdle();
  expect(workers).toHaveLength(1);
});

it("keeps constructor failures on demand and never retries at idle", () => {
  throws = true;
  fill();
  expect(idle).toHaveLength(0);
  expect(demand).toThrow("constructor");
  throws = false;
  demand();
  expect(workers).toHaveLength(1);
});

it.each(["error", "messageerror"])(
  "isolates stale %s faults and transfers fatal handling on claim",
  (type) => {
    fill();
    const fail = (index: number) =>
      workers[index].dispatchEvent(new ErrorEvent(type, { message: "bad" }));
    fail(0);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(idle).toHaveLength(0);
    fill();
    fail(0);
    const fault = vi.fn();
    demand().onWorkerFault(fault);
    fill();
    fail(1);
    expect(fault).toHaveBeenCalledOnce();
    demand().postMessage("claimed", []);
    expect(workers).toHaveLength(3);
    expect(workers[2].posts).toEqual(["opt-in", "claimed"]);
  },
);

function enter() {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "u", userName: "n", email: "x@example.test" },
      { userId: "u", username: "n" },
      [],
    );
}
const changes = {
  hide: () => {
    setDesktopWindowOnScreen(false);
    setDesktopWindowOnScreen(true);
  },
  teardown: () => stop?.(),
  pagehide: () => window.dispatchEvent(new Event("pagehide")),
  bundle: disposeSpareOnBundleChange,
  viewer: () => {
    useAuthStore.getState().setSignedOut();
    enter();
  },
  override: () => {
    override(demand);
    expect(getEpicRuntimeWorkerFactory()).toBe(demand);
    override(null);
  },
  settlement: () => {
    memory.high = true;
    memory.settle();
  },
  provisional: () => {
    memory.high = true;
    memory.charge();
  },
};
for (const [reason, change] of Object.entries(changes)) {
  it.each([false, true])(
    `${reason} invalidates filled=%s even if a cancelled callback runs`,
    async (filled) => {
      enter();
      present();
      if (filled) runIdle();
      change();
      await Promise.resolve();
      if (!filled) runIdle();
      if (filled) expect(workers[0].terminate).toHaveBeenCalledOnce();
      demand();
      expect(workers).toHaveLength(filled ? 2 : 1);
    },
  );
}

it("checks current pressure at fill and take before settlement", () => {
  present();
  memory.high = true;
  runIdle();
  expect(workers).toHaveLength(0);
  memory.high = false;
  fill();
  memory.high = true;
  demand();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  present();
  expect(idle).toHaveLength(0);
});

it.each(["web", "mobile"])("never fills on %s", (profile) => {
  if (profile === "mobile") setRetentionProfile(MOBILE_RETENTION_PROFILE);
  stop = installSpareEpicWorker(profile === "mobile");
  present();
  expect(idle).toHaveLength(0);
  demand();
  expect(workers).toHaveLength(1);
});
