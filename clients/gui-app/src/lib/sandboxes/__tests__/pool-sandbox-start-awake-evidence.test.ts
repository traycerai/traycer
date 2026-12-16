import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type {
  SandboxLifecycleVerbFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryListener } from "@/lib/host/host-directory-service";
import type {
  SandboxCreateAccepted,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { finishPoolSandboxStart } from "@/lib/sandboxes/pool-sandbox-start";

const HOST_ID = "host-sbx-1";
const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
const BASE = 1_791_000_010_000;

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
}));

vi.mock("sonner", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => mocks.binding,
}));
vi.mock("@/lib/query-client", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return {
    queryClient: new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    }),
  };
});

function row(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id: "sbx_1",
    hostId: HOST_ID,
    capacityWaitSupported: true,
    state: "awake",
    lastTransitionAt: BASE + 1,
    wakeOperationId: OPERATION_A,
    guestConfigured: true,
    ...overrides,
  });
}

function queuedA(): SandboxSummary {
  return row({
    state: "starting",
    lastTransitionAt: BASE + 1,
    guestConfigured: null,
    capacityWait: { operationId: OPERATION_A, since: BASE },
  });
}

interface Start {
  readonly binding: FakeSandboxBinding;
  readonly onReady: Mock<() => void>;
  /** The lease connects: the pool's connection wait ends. */
  connect(): void;
  /** Answers the next read of the sandbox list. */
  hold(): PromiseWithResolvers<SandboxListFetchResult>;
  reads(): number;
  cancel(): void;
  leaveFleet(): void;
  loseSession(): void;
}

/**
 * The create answered with Awake A, but the host has no ready lease yet, so
 * the pool waits on the connection. `listed` is what the sandbox list says
 * when the lease connects.
 */
function startOnAwake(
  accepted: SandboxSummary,
  listed: () => SandboxListFetchResult,
): Start {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  binding.auth.listSandboxes.mockImplementation(() =>
    Promise.resolve(listed()),
  );
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "sandbox", teamOwned: false, route: "relay" },
    ],
  });
  const entry = sandboxHostEntry(HOST_ID, null);
  const listeners = new Set<HostDirectoryListener>();
  binding.directory.findById.mockImplementation(() => entry);
  let live = true;
  const onReady = vi.fn<() => void>();
  const acceptedCreate: SandboxCreateAccepted = {
    sandboxId: accepted.id,
    hostId: HOST_ID,
    sandbox: accepted,
  };
  void finishPoolSandboxStart({
    accepted: acceptedCreate,
    directory: {
      findById: () => entry,
      onChange: (listener: HostDirectoryListener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    current: () => live,
    openTransport: vi.fn(),
    onReady,
  });
  return {
    binding,
    onReady,
    connect: () => void authority.connectComputer(HOST_ID),
    hold() {
      const held = Promise.withResolvers<SandboxListFetchResult>();
      binding.auth.listSandboxes.mockReturnValueOnce(held.promise);
      return held;
    },
    reads: () => binding.auth.listSandboxes.mock.calls.length,
    cancel: () => {
      live = false;
    },
    leaveFleet: () => void authority.publishFleet([], null),
    loseSession: () => void authority.loseSession(HOST_ID),
  };
}

function listOf(...sandboxes: SandboxSummary[]): () => SandboxListFetchResult {
  return () => ({ kind: "ok", response: { sandboxes } });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("finishPoolSandboxStart on a create that returned Awake A, after its connection wait", () => {
  it("reads the sandbox list after the lease connects and opens once for the same A, with no verb", async () => {
    const start = startOnAwake(row({}), listOf(row({})));
    await vi.advanceTimersByTimeAsync(1_000);
    const before = start.reads();

    start.connect();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(start.reads()).toBeGreaterThan(before);
    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it.each([
    { name: "no row for the sandbox", read: listOf() },
    {
      name: "no wake id on the row",
      read: listOf(row({ wakeOperationId: undefined })),
    },
    {
      name: "a replacement wake's Awake B",
      read: listOf(row({ wakeOperationId: OPERATION_B })),
    },
    {
      name: "a replacement wake queued as B",
      read: listOf(
        row({
          state: "starting",
          wakeOperationId: OPERATION_B,
          capacityWait: { operationId: OPERATION_B, since: BASE },
        }),
      ),
    },
    {
      name: "the same A cancelled back to rest",
      read: listOf(row({ state: "stopped" })),
    },
    {
      name: "a sandbox no longer awake",
      read: listOf(row({ state: "suspended" })),
    },
    {
      name: "a sandbox whose settings did not apply",
      read: listOf(row({ guestConfigured: false })),
    },
    {
      name: "a list that cannot be read",
      read: (): SandboxListFetchResult => ({
        kind: "network-error",
        detail: "offline",
      }),
    },
  ])(
    "never opens the pool when the fresh read shows $name",
    async ({ read }) => {
      const start = startOnAwake(row({}), read);
      await vi.advanceTimersByTimeAsync(1_000);

      start.connect();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(start.onReady).not.toHaveBeenCalled();
      expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    },
  );

  it("opens when settings delivery is not yet reported, since null is ready", async () => {
    const start = startOnAwake(row({}), listOf(row({ guestConfigured: null })));
    await vi.advanceTimersByTimeAsync(1_000);

    start.connect();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(start.onReady).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "the request is cancelled",
      lose: (start: Start) => start.cancel(),
    },
    {
      name: "the session is lost",
      lose: (start: Start) => start.loseSession(),
    },
    {
      name: "the host leaves the fleet",
      lose: (start: Start) => start.leaveFleet(),
    },
  ])(
    "never opens the pool when $name while the fresh read is in flight",
    async ({ lose }) => {
      const start = startOnAwake(row({}), listOf(row({})));
      await vi.advanceTimersByTimeAsync(1_000);
      const held = start.hold();
      const before = start.reads();

      start.connect();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(start.reads()).toBe(before + 1);
      lose(start);
      held.resolve({ kind: "ok", response: { sandboxes: [row({})] } });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(start.onReady).not.toHaveBeenCalled();
      expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "the same Awake A", later: row({}), opens: 1 },
    {
      name: "an Awake B that replaced it",
      later: row({
        wakeOperationId: OPERATION_B,
        lastTransitionAt: BASE + 3,
      }),
      opens: 0,
    },
  ])(
    "after queued A's real observer reaches Awake A and the pool waits on the lease, opens $opens time(s) when the list now shows $name",
    async ({ later, opens }) => {
      let listed = queuedA();
      const start = startOnAwake(queuedA(), () => ({
        kind: "ok",
        response: { sandboxes: [listed] },
      }));
      await vi.advanceTimersByTimeAsync(5_000);

      listed = row({ lastTransitionAt: BASE + 2 });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(start.onReady).not.toHaveBeenCalled();

      listed = later;
      start.connect();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(start.onReady).toHaveBeenCalledTimes(opens);
      expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
    },
  );

  it("keeps a legacy create, with no wake id and no capacity wait, opening on the connection alone", async () => {
    const legacy = row({
      capacityWaitSupported: undefined,
      wakeOperationId: undefined,
    });
    const start = startOnAwake(legacy, listOf(legacy));
    await vi.advanceTimersByTimeAsync(1_000);

    start.connect();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(start.binding.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("keeps a fresh Create, accepted still creating, opening once its row reads awake", async () => {
    const creating = row({ state: "creating", wakeOperationId: undefined });
    const start = startOnAwake(
      creating,
      listOf(row({ wakeOperationId: undefined })),
    );
    await vi.advanceTimersByTimeAsync(1_000);

    start.connect();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(start.onReady).toHaveBeenCalledTimes(1);
  });
});

describe("finishPoolSandboxStart on a repeated Create that returns a supported resting sandbox", () => {
  /**
   * The create answered a resting, wake-supported sandbox while the window
   * still holds a ready lease and a dialable awake directory row from before:
   * the host alone says nothing about this sandbox. The first list read is
   * held, and the wake is the real one.
   */
  function startOnResting(
    verb: SandboxLifecycleVerbFetchResult,
    afterWake: () => SandboxListFetchResult,
  ) {
    const resting = row({ state: "stopped", wakeOperationId: undefined });
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    binding.auth.supportsCapacityWait.mockReturnValue(true);
    const firstRead = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes
      .mockReturnValueOnce(firstRead.promise)
      .mockImplementation(() => Promise.resolve(afterWake()));
    binding.auth.runSandboxVerb.mockResolvedValue(verb);
    mountTestSelectionAuthority({
      hosts: [
        { hostId: HOST_ID, kind: "sandbox", teamOwned: false, route: "relay" },
      ],
      readyComputers: [HOST_ID],
    });
    const entry = sandboxHostEntry(HOST_ID, null);
    binding.directory.findById.mockImplementation(() => entry);
    const onReady = vi.fn<() => void>();
    void finishPoolSandboxStart({
      accepted: { sandboxId: resting.id, hostId: HOST_ID, sandbox: resting },
      directory: {
        findById: () => entry,
        onChange: () => ({ dispose: () => undefined }),
      },
      current: () => true,
      openTransport: vi.fn(),
      onReady,
    });
    return {
      binding,
      onReady,
      release: () =>
        firstRead.resolve({
          kind: "ok",
          response: { sandboxes: [resting] },
        }),
    };
  }

  it.each([
    {
      name: "A's own Awake",
      verb: {
        kind: "ok" as const,
        settled: false,
        state: null,
        wakeOperationId: OPERATION_A,
      },
      after: listOf(row({ lastTransitionAt: BASE + 2 })),
      opens: 1,
    },
    {
      name: "an unrelated Awake B",
      verb: {
        kind: "ok" as const,
        settled: false,
        state: null,
        wakeOperationId: OPERATION_A,
      },
      after: listOf(
        row({ wakeOperationId: OPERATION_B, lastTransitionAt: BASE + 2 }),
      ),
      opens: 0,
    },
    {
      name: "a refused wake that leaves it resting",
      verb: refusal(502, "provider_failed"),
      after: listOf(row({ state: "stopped", wakeOperationId: undefined })),
      opens: 0,
    },
  ])(
    "does not open on the stale lease and awake directory row alone, then ends with $name",
    async ({ verb, after, opens }) => {
      const start = startOnResting(verb, after);
      await vi.advanceTimersByTimeAsync(10_000);
      const openedWhileHeld = start.onReady.mock.calls.length;

      start.release();
      await vi.advanceTimersByTimeAsync(30_000);

      expect(openedWhileHeld).toBe(0);
      expect(start.binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      expect(start.onReady).toHaveBeenCalledTimes(opens);
    },
  );
});
