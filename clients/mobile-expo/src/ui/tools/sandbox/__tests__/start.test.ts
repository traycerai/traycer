import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../../client";
import { fakeRemote } from "../../../create/__tests__/fake-remote";
import { createSandbox, SandboxStartError, wakeSandbox } from "../start";

const world = vi.hoisted(() => ({
  list: vi.fn(),
  wake: vi.fn(),
  create: vi.fn(),
  client: null as ComputerClient | null,
  release: vi.fn(),
}));

vi.mock("../calls", () => ({
  sandboxCalls: () => ({
    list: world.list,
    wake: world.wake,
    create: world.create,
    cancelWake: async () => undefined,
    catalogue: async () => ({ kind: "unavailable" }),
    teamEnvironment: async () => ({ kind: "unauthorized" }),
  }),
}));
vi.mock("../../connection", () => ({
  holdOwner: async () => ({
    computer: world.client,
    remote: world.client?.remote,
    release: world.release,
  }),
}));
vi.mock("../../../../live/directory/hosts", () => ({
  hostDirectory: () => ({
    refresh: async () => undefined,
    getSnapshot: () => ({ hosts: [] }),
  }),
}));

function row(patch: Partial<SandboxSummary>): SandboxSummary {
  return {
    id: "sandbox-1",
    hostId: "host-1",
    kind: "agent",
    provider: "example",
    region: "region-1",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    displayName: "box",
    state: "awake",
    updating: false,
    frozen: false,
    failureCode: null,
    idleMinutes: 10,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 0,
    lastTransitionAt: 0,
    lastActivityAt: null,
    destroyedAt: null,
    frozenAt: null,
    guestConfigured: true,
    guestConfigFailureReason: null,
    phase: null,
    routes: null,
    priceMcPerHour: null,
    environmentId: null,
    createdBy: null,
    wakePayer: null,
    keptBy: null,
    restingSince: null,
    destroyAfterRestingMinutes: null,
    destroyAt: null,
    createdByTaskId: null,
    createdByAgentName: null,
    createdByTaskTitle: null,
    keptAt: null,
    withdrawalEndsAt: null,
    regionLabel: null,
    operation: null,
    ...patch,
  };
}

function computer(): ComputerClient {
  const { remote, sendUnary } = fakeRemote(1);
  sendUnary.mockResolvedValue({ planes: { records: "stopped" } });
  return {
    account: null,
    pool: () => null,
    name: "Studio",
    remote,
    tasks: async () => [],
    chats: async () => [],
    copies: () => null,
    open: () => {
      throw new Error("No thread.");
    },
    dispose: () => undefined,
  };
}

function options() {
  const cancel = new AbortController();
  const steps: string[] = [];
  return {
    cancel,
    steps,
    given: {
      signal: cancel.signal,
      onProgress: (progress: { step: string }) => steps.push(progress.step),
    },
  };
}

function create(from: ComputerClient, given: ReturnType<typeof options>) {
  return createSandbox(
    from,
    {
      kind: "new",
      configuration: { kind: "personal" },
      name: "box",
      wakeString: null,
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "region-1",
        idleMinutes: 10,
        destroyAfterRestingMinutes: null,
      },
    },
    "request-1",
    { ...given.given, taskId: null, onCreated: () => undefined },
  );
}

describe("starting a sandbox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    world.list.mockReset();
    world.wake.mockReset();
    world.create.mockReset().mockResolvedValue({
      kind: "ok",
      accepted: { sandboxId: "sandbox-1", hostId: "host-1" },
    });
    world.client = computer();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("wakes a suspended sandbox and returns its connection", async () => {
    world.list.mockResolvedValueOnce([row({ state: "suspended" })]);
    world.list.mockResolvedValue([row({ lastTransitionAt: 1 })]);
    world.wake.mockResolvedValue({
      kind: "ok",
      settled: false,
    });
    const given = options();
    const woken = wakeSandbox(computer(), "host-1", given.given);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(woken).resolves.toBe(world.client);
    expect(given.steps).toEqual(["booting", "applying"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("creates a sandbox and waits until it is awake", async () => {
    world.list.mockResolvedValueOnce([row({ state: "creating" })]);
    world.list.mockResolvedValue([row({})]);
    const given = options();
    const created = create(computer(), given);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(created).resolves.toBe(world.client);
    expect(given.steps).toEqual(["creating", "booting", "applying"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with what to say when the sandbox fails", async () => {
    world.list.mockResolvedValue([row({ state: "failed" })]);
    const failed = expect(create(computer(), options())).rejects;
    await failed.toBeInstanceOf(SandboxStartError);
    await expect(create(computer(), options())).rejects.toMatchObject({
      message: expect.stringContaining("box"),
      needsFreshRequest: true,
    });
  });

  it("stops waiting and leaves no timer when cancelled", async () => {
    world.list.mockResolvedValue([row({ state: "creating" })]);
    const given = options();
    const cancelled = expect(create(computer(), given)).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(4_000);
    given.cancel.abort();
    await cancelled;
    const reads = world.list.mock.calls.length;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(world.list).toHaveBeenCalledTimes(reads);
  });
});
