/**
 * A Send that joins a Pool Create's sandbox wake, in a desktop window that
 * hears another window's Clear local app state while the wake waits for
 * capacity. The clear ends the Pool press's account write lifetime, not the
 * sign-in, so the Send's own wake is still wanted.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxLifecycleVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import type { FakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";

const HOST_ID = "host-sbx-1";
const OPERATION_ID = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { warning: mocks.toastWarning, error: mocks.toastError },
}));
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

let main: DesktopStateTestMain | null = null;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  await main?.close();
  main = null;
});

it("keeps a Send that joined a Pool Create's wake when another window clears local app state", async () => {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  await launchDesktopDraftWindow(clearing, "w2", null);
  const { createFakeSandboxBinding } =
    await import("@/hooks/sandboxes/__tests__/sandbox-binding-fixture");
  const { sandboxSummaryFixture } =
    await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
  const { sandboxHostEntry } =
    await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
  const { accountWriteLifetimeCurrent, captureAccountWriteLifetime } =
    await import("@/lib/persist/preference-storage");
  const { startSandboxWake, wakeSandboxOnPickWithNotice } =
    await import("@/lib/sandboxes/sandbox-wake");
  const { getHostBindingSnapshot } = await import("@/lib/host/runtime");
  const { queryClient } = await import("@/lib/query-client");

  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  binding.auth.runSandboxVerb.mockReturnValue(
    new Promise<SandboxLifecycleVerbFetchResult>(() => undefined),
  );
  const resting = sandboxSummaryFixture({
    id: "sbx_1",
    hostId: HOST_ID,
    state: "stopped",
    capacityWaitSupported: true,
  });
  const queued: SandboxSummary = {
    ...resting,
    state: "starting",
    lastTransitionAt: resting.lastTransitionAt + 1,
    wakeOperationId: OPERATION_ID,
    capacityWait: { operationId: OPERATION_ID, since: 1_791_000_020_000 },
  };
  const awake: SandboxSummary = {
    ...queued,
    state: "awake",
    lastTransitionAt: resting.lastTransitionAt + 2,
    capacityWait: undefined,
  };
  let machineFound = false;
  let read = 0;
  binding.auth.listSandboxes.mockImplementation(() => {
    read += 1;
    let row = machineFound ? awake : queued;
    if (read === 1) row = resting;
    return Promise.resolve({ kind: "ok", response: { sandboxes: [row] } });
  });
  const entry = sandboxHostEntry(HOST_ID, null);
  if (entry.sandbox === null)
    throw new Error("Expected a sandbox directory row");
  const stoppedEntry = {
    ...entry,
    sandbox: { ...entry.sandbox, state: "stopped" as const },
  };

  // The Pool Create press: its wake runs for the press's account write lifetime.
  const lifetime = captureAccountWriteLifetime();
  const pool = wakeSandboxOnPickWithNotice(
    stoppedEntry,
    resting,
    (show) => show(),
    () => accountWriteLifetimeCurrent(lifetime),
  );
  expect(pool).not.toBeNull();
  await vi.advanceTimersByTimeAsync(0);
  // The Pool's wake is observing: it read the list and sent its request.
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
  expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  // A Send on the same sandbox joins that wake: no read or request of its own.
  const live = getHostBindingSnapshot();
  if (live === null) throw new Error("Expected a host binding");
  const send = startSandboxWake(queryClient, live, HOST_ID, "send");
  await vi.advanceTimersByTimeAsync(0);
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
  expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);

  await clearing.service.clear({ requestId: "clear" });
  expect(accountWriteLifetimeCurrent(lifetime)).toBe(false);
  expect(binding.auth.signInCurrent(binding.auth.chosenSignIn())).toBe(true);

  await vi.advanceTimersByTimeAsync(2_000);
  machineFound = true;
  await vi.advanceTimersByTimeAsync(4_000);

  expect({
    outcome: await send,
    errorToasts: mocks.toastError.mock.calls,
  }).toEqual({ outcome: { kind: "awake" }, errorToasts: [] });
  await pool;
});
