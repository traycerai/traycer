import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryListener } from "@/lib/host/host-directory-service";
import type { SandboxWakeOutcome } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { WAKE_TIMEOUT_MS } from "@/lib/sandboxes/sandbox-wake";
import { finishPoolSandboxStart } from "@/lib/sandboxes/pool-sandbox-start";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_ID = "host-sbx-1";

const mocks = vi.hoisted(() => ({
  wake: vi.fn(),
  toastWakeFailed: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: { error: mocks.toastError },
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

/** A row with no address yet: the pool start can only reach it later. */
function restingEntry(state: "stopped" | "resuming"): RemoteHostDirectoryEntry {
  return {
    ...sandboxHostEntry(HOST_ID, null),
    websocketUrl: null,
    sandbox: {
      state,
      frozen: false,
      profile: "agent",
      ownerTeamName: null,
      ownerTeamId: null,
    },
  };
}

interface SetupInput {
  readonly wake: Promise<SandboxWakeOutcome | null> | null;
  readonly sandbox: SandboxSummary;
  readonly readRow: () => Promise<SandboxSummary | null | undefined>;
}

function setup(input: SetupInput) {
  const authority = mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_ID, kind: "sandbox", teamOwned: false, route: "relay" },
    ],
  });
  let entry = restingEntry("stopped");
  const listeners = new Set<HostDirectoryListener>();
  mocks.wake.mockReturnValue(input.wake);
  const directory = {
    findById: () => entry,
    onChange: (listener: HostDirectoryListener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  const onReady = vi.fn();
  const openTransport = vi.fn();
  const onCreated = vi.fn();
  let signedIn = true;
  const finished = finishPoolSandboxStart({
    accepted: {
      sandboxId: "sbx_1",
      hostId: HOST_ID,
      sandbox: input.sandbox,
    },
    readRow: input.readRow,
    onCreated,
    directory,
    current: () => signedIn,
    openTransport,
    onReady,
  });
  let ended = false;
  void finished.then(() => {
    ended = true;
  });
  return {
    finished,
    ended: () => ended,
    /** The sign-in that asked for the sandbox is over. */
    endSignIn(): void {
      signedIn = false;
      useAuthStore.setState({ contextMetadata: null });
    },
    onReady,
    onCreated,
    openTransport,
    /** The directory lists the sandbox as resuming, with no address yet. */
    listResuming(): void {
      entry = restingEntry("resuming");
      for (const listener of listeners) listener([entry], null);
    },
    /** The wake landed: the host is connected and its row is dialable. */
    becomeReady(): void {
      authority.connectComputer(HOST_ID);
      entry = sandboxHostEntry(HOST_ID, null);
      for (const listener of listeners) listener([entry], null);
    },
  };
}

/** A repeated create's answer: a sandbox resting where it can be woken. */
function setupResting(wake: Promise<SandboxWakeOutcome | null>) {
  return setup({
    wake,
    sandbox: sandboxSummaryFixture({
      state: "stopped",
      capacityWaitSupported: true,
    }),
    readRow: () => Promise.resolve(undefined),
  });
}

function createdRow(state: SandboxSummary["state"]): SandboxSummary {
  return sandboxSummaryFixture({ state });
}

const FAILED_ROW = sandboxSummaryFixture({
  state: "failed",
  failureCode: "boot-timeout",
  lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
});

/** A create answered before the sandbox exists: nothing can wake it yet. */
function setupCreating(
  readRow: () => Promise<SandboxSummary | null | undefined>,
) {
  return setup({ wake: null, sandbox: createdRow("creating"), readRow });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("finishPoolSandboxStart on a repeated create that returns a resting supported sandbox", () => {
  it("keeps waiting past the ordinary wake budget, then opens the pool when the wake lands", async () => {
    const wake = Promise.withResolvers<SandboxWakeOutcome | null>();
    const start = setupResting(wake.promise);

    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS + 10_000);
    expect(start.onReady).not.toHaveBeenCalled();
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();

    wake.resolve({ kind: "awake" });
    start.becomeReady();
    await start.finished;

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
  });

  it("waits after an awake outcome while the directory still says resuming, then opens the pool", async () => {
    const wake = Promise.withResolvers<SandboxWakeOutcome | null>();
    const start = setupResting(wake.promise);

    wake.resolve({ kind: "awake" });
    await vi.advanceTimersByTimeAsync(0);
    start.listResuming();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(start.onReady).not.toHaveBeenCalled();
    expect(start.openTransport).not.toHaveBeenCalled();
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();

    start.becomeReady();
    await start.finished;

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
  });

  it("ends silently when the wait is cancelled, without opening the pool", async () => {
    const wake = Promise.withResolvers<SandboxWakeOutcome | null>();
    const start = setupResting(wake.promise);
    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS + 10_000);

    wake.resolve({ kind: "stopped", detail: "capacity-wait-cancelled" });
    await start.finished;
    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS);

    expect(start.onReady).not.toHaveBeenCalled();
    expect(start.openTransport).not.toHaveBeenCalled();
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
  });
});

describe("finishPoolSandboxStart on a create answered before the sandbox exists", () => {
  it("ends the wait with why the create failed, within a poll of the row saying so", async () => {
    const readRow = vi.fn(() =>
      Promise.resolve<SandboxSummary | undefined>(createdRow("creating")),
    );
    const start = setupCreating(readRow);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start.ended()).toBe(false);

    readRow.mockResolvedValue(FAILED_ROW);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(start.ended()).toBe(true);
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't start build-box at 11:01 · The sandbox took too long to start. · SBX-0414",
    );
    expect(start.onReady).not.toHaveBeenCalled();
    expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
    const reads = readRow.mock.calls.length;
    await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS);
    expect(readRow).toHaveBeenCalledTimes(reads);
  });

  it("keeps waiting through reads without the row, and stops reading once the sandbox opens", async () => {
    const readRow = vi.fn(() =>
      Promise.resolve<SandboxSummary | null | undefined>(
        createdRow("creating"),
      ),
    );
    // Not listed yet, then a failed read.
    readRow.mockResolvedValueOnce(null).mockResolvedValueOnce(undefined);
    const start = setupCreating(readRow);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(readRow).toHaveBeenCalledTimes(3);
    expect(start.ended()).toBe(false);

    start.becomeReady();
    await start.finished;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(start.onReady).toHaveBeenCalledTimes(1);
    expect(readRow).toHaveBeenCalledTimes(3);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("stops reading the row once it has left creating, while the wait goes on", async () => {
    const readRow = vi.fn(() =>
      Promise.resolve<SandboxSummary | undefined>(createdRow("awake")),
    );
    const start = setupCreating(readRow);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(readRow).toHaveBeenCalledTimes(1);
    expect(start.onCreated).toHaveBeenCalledExactlyOnceWith(
      createdRow("awake"),
    );
    expect(start.ended()).toBe(false);

    start.becomeReady();
    await start.finished;
    expect(start.onReady).toHaveBeenCalledTimes(1);
  });

  it.each([
    { end: "destroying", later: createdRow("destroying"), reads: 1 },
    { end: "destroyed", later: createdRow("destroyed"), reads: 1 },
    { end: "gone from the list", later: null, reads: 2 },
  ])(
    "ends the wait without a word once the sandbox is $end",
    async ({ later, reads }) => {
      const readRow = vi.fn(() =>
        Promise.resolve<SandboxSummary | null | undefined>(later),
      );
      // A row has to have been listed before its absence says anything.
      if (later === null) readRow.mockResolvedValueOnce(createdRow("creating"));
      const start = setupCreating(readRow);
      await vi.advanceTimersByTimeAsync(4_000);

      expect(start.ended()).toBe(true);
      expect(mocks.toastError).not.toHaveBeenCalled();
      expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
      expect(start.onReady).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(WAKE_TIMEOUT_MS);
      expect(readRow).toHaveBeenCalledTimes(reads);
    },
  );

  it.each(["creating", "awake"] as const)(
    "reads and reports nothing more when a read out across a sign-in change answers %s",
    async (state) => {
      const read = Promise.withResolvers<SandboxSummary | undefined>();
      const readRow = vi.fn(() => read.promise);
      const start = setupCreating(readRow);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(readRow).toHaveBeenCalledTimes(1);

      start.endSignIn();
      await start.finished;
      read.resolve(createdRow(state));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(readRow).toHaveBeenCalledTimes(1);
      expect(start.onCreated).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
      expect(mocks.toastWakeFailed).not.toHaveBeenCalled();
      expect(start.onReady).not.toHaveBeenCalled();
    },
  );
});
