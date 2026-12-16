import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryListener } from "@/lib/host/host-directory-service";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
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
const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { warning: vi.fn(), error: mocks.toastError },
}));
vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => mocks.binding,
}));
// The app-wide client the wake reads, free of the app's persistence wiring.
vi.mock("@/lib/query-client", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    }),
  };
});

const BASE = 1_791_000_010_000;

function row(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id: "sbx_1",
    hostId: HOST_ID,
    capacityWaitSupported: true,
    ...overrides,
  });
}

function queued(operationId: string, at: number): SandboxSummary {
  return row({
    state: "starting",
    lastTransitionAt: at,
    wakeOperationId: operationId,
    capacityWait: { operationId, since: BASE },
  });
}

function awake(operationId: string, at: number): SandboxSummary {
  return row({
    state: "awake",
    lastTransitionAt: at,
    wakeOperationId: operationId,
  });
}

/**
 * The create answered with sandbox A already queued for capacity. The host
 * row still reads dialable and a ready lease is left over from before, so
 * only the sandbox's own list decides when the pool may open.
 */
function startOnQueuedA(withEntry: boolean) {
  mocks.binding = createFakeSandboxBinding();
  const binding = mocks.binding;
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  let listed: SandboxSummary = queued(OPERATION_A, BASE + 1);
  binding.auth.listSandboxes.mockImplementation(() =>
    Promise.resolve({
      kind: "ok" as const,
      response: { sandboxes: [listed] },
    }),
  );
  const hostRow = {
    ...sandboxHostEntry(HOST_ID, null),
    sandbox: {
      state: "starting" as const,
      frozen: false,
      profile: "agent" as const,
      ownerTeamName: null,
      ownerTeamId: null,
    },
  };
  // With no entry, the directory has not listed the sandbox's host yet.
  let entry: typeof hostRow | null = withEntry ? hostRow : null;
  const listeners = new Set<HostDirectoryListener>();
  binding.directory.findById.mockImplementation(() => entry);
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "sandbox", teamOwned: false, route: "relay" },
    ],
    readyComputers: [HOST_ID],
  });
  const onReady = vi.fn();
  void finishPoolSandboxStart({
    accepted: { sandboxId: "sbx_1", hostId: HOST_ID, sandbox: listed },
    directory: {
      findById: () => entry,
      onChange: (listener: HostDirectoryListener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    current: () => true,
    openTransport: vi.fn(),
    onReady,
  });
  return {
    binding,
    onReady,
    list(next: SandboxSummary): void {
      listed = next;
    },
    /** The directory lists the sandbox's host. */
    listHost(): void {
      entry = hostRow;
      for (const listener of listeners) listener([hostRow], null);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("finishPoolSandboxStart on a create that returned a queued wake", () => {
  it("joins the queue with no verb and opens the pool only after the same wake's Awake", async () => {
    const start = startOnQueuedA(true);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(start.onReady).not.toHaveBeenCalled();

    start.list(awake(OPERATION_A, BASE + 2));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("observes an accepted queue at once with no directory entry, outlives the ordinary budget, and opens only on A's Awake", async () => {
    const start = startOnQueuedA(false);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(start.binding.auth.listSandboxes).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS * 5);
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(start.onReady).not.toHaveBeenCalled();

    start.list(awake(OPERATION_A, BASE + 2));
    start.listHost();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it.each([
    { name: "Awake B", rows: [awake(OPERATION_B, BASE + 2)] },
    {
      name: "queued B, then Awake B",
      rows: [queued(OPERATION_B, BASE + 2), awake(OPERATION_B, BASE + 3)],
    },
  ])(
    "never opens the pool for a replacement wake ($name)",
    async ({ rows }) => {
      const start = startOnQueuedA(true);
      await vi.advanceTimersByTimeAsync(10_000);

      for (const next of rows) {
        start.list(next);
        await vi.advanceTimersByTimeAsync(10_000);
      }
      await vi.advanceTimersByTimeAsync(120_000);

      expect(start.onReady).not.toHaveBeenCalled();
      expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    },
  );
});
