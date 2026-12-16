import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryListener } from "@/lib/host/host-directory-service";
import type { SandboxWakeOutcome } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { WAKE_TIMEOUT_MS } from "@/lib/sandboxes/sandbox-wake";
import { finishPoolSandboxStart } from "@/lib/sandboxes/pool-sandbox-start";

const HOST_ID = "host-sbx-1";
const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";

const mocks = vi.hoisted(() => ({
  wake: vi.fn(),
  toastWakeFailed: vi.fn(),
  binding: null as FakeSandboxBinding | null,
}));

// The pool's handoff reads the sandbox list through the app-wide binding.
vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => mocks.binding,
}));

vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>();
  return {
    ...actual,
    wakeSandboxOnPickWithNotice: mocks.wake,
    toastWakeFailed: mocks.toastWakeFailed,
  };
});

/** A resting row the pool start can only reach once its wake finishes. */
function restingEntry(): RemoteHostDirectoryEntry {
  return {
    ...sandboxHostEntry(HOST_ID, null),
    websocketUrl: null,
    sandbox: {
      state: "stopped",
      frozen: false,
      profile: "agent",
      ownerTeamName: null,
      ownerTeamId: null,
    },
  };
}

function setup(wake: Promise<SandboxWakeOutcome | null>) {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  // Scoped to the accepted sandbox: A's own Awake once the wake lands.
  binding.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: {
      sandboxes: [
        sandboxSummaryFixture({
          hostId: HOST_ID,
          state: "awake",
          capacityWaitSupported: true,
          wakeOperationId: OPERATION_A,
          guestConfigured: true,
        }),
      ],
    },
  });
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "sandbox", teamOwned: false, route: "relay" },
    ],
  });
  let entry = restingEntry();
  const listeners = new Set<HostDirectoryListener>();
  mocks.wake.mockReturnValue(wake);
  const directory = {
    findById: () => entry,
    onChange: (listener: HostDirectoryListener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  const onReady = vi.fn();
  const openTransport = vi.fn();
  const finished = finishPoolSandboxStart({
    accepted: {
      sandboxId: "sbx_1",
      hostId: HOST_ID,
      sandbox: sandboxSummaryFixture({
        state: "stopped",
        capacityWaitSupported: true,
      }),
    },
    directory,
    current: () => true,
    openTransport,
    onReady,
  });
  return {
    finished,
    onReady,
    openTransport,
    /** The wake landed: the host is connected and its row is dialable. */
    becomeReady(): void {
      authority.connectComputer(HOST_ID);
      entry = sandboxHostEntry(HOST_ID, null);
      for (const listener of listeners) listener([entry], null);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.binding = null;
});

describe("finishPoolSandboxStart on a repeated create that returns a resting supported sandbox", () => {
  it("keeps waiting past the ordinary wake budget, then opens the pool when the wake lands", async () => {
    const wake = Promise.withResolvers<SandboxWakeOutcome | null>();
    const start = setup(wake.promise);

    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS + 10_000);
    expect(start.onReady).not.toHaveBeenCalled();
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();

    wake.resolve({ kind: "awake", wakeOperationId: OPERATION_A });
    start.becomeReady();
    await start.finished;

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
  });

  it("ends silently when the wait is cancelled, without opening the pool", async () => {
    const wake = Promise.withResolvers<SandboxWakeOutcome | null>();
    const start = setup(wake.promise);
    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS + 10_000);

    wake.resolve({ kind: "stopped", detail: "capacity-wait-cancelled" });
    await start.finished;
    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS);

    expect(start.onReady).not.toHaveBeenCalled();
    expect(start.openTransport).not.toHaveBeenCalled();
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
  });
});
