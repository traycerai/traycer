/**
 * What a Cancel press does when the control plane answers 409 or 200, with a
 * real query client, press and account guards: it reads the list afresh and
 * says which operation won. Wording is left to the toasts' owners; these cases
 * pin which kind of notice is heard and that a cancel never reads as a
 * success unless the exact queued wait was cancelled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxCancelWakeFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const USER_ID = "user-a";
const SANDBOX_ID = "sbx_1";
const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
const SINCE = 1_791_000_010_000;

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: mocks.success,
    info: mocks.info,
    warning: mocks.warning,
    error: mocks.error,
  },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));

import { useSandboxCancelWake } from "@/hooks/sandboxes/use-sandbox-cancel-wake-mutation";

function row(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id: SANDBOX_ID,
    capacityWaitSupported: true,
    ...overrides,
  });
}

const queued = (operationId: string) =>
  row({
    state: "starting",
    wakeOperationId: operationId,
    lastTransitionAt: SINCE + 1,
    capacityWait: { operationId, since: SINCE },
  });

const cancelledAtRest = (operationId: string) =>
  row({
    state: "stopped",
    wakeOperationId: operationId,
    lastTransitionAt: SINCE + 2,
    failureCode: SANDBOX_CAPACITY_WAIT_CANCELLED,
  });

function listOf(...sandboxes: SandboxSummary[]): SandboxListFetchResult {
  return { kind: "ok", response: { sandboxes } };
}

const conflict = refusal(409, SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT);

function signInAs(userId: string): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  });
}

/** Presses Cancel for A over a cache that shows A queued; the control plane answers `answer`. */
async function pressCancel(input: {
  answer: SandboxCancelWakeFetchResult;
  read: () => SandboxListFetchResult;
}) {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  binding.auth.cancelSandboxWake.mockResolvedValue(input.answer);
  binding.auth.listSandboxes.mockImplementation(() =>
    Promise.resolve(input.read()),
  );
  signInAs(USER_ID);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  client.setQueryData(sandboxQueryKeys.list(binding.auth, USER_ID), {
    sandboxes: [queued(OPERATION_A)],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useSandboxCancelWake(SANDBOX_ID, OPERATION_A, USER_ID),
    { wrapper },
  );
  let error: unknown = null;
  await act(async () => {
    try {
      await result.current.mutateAsync();
    } catch (caught) {
      error = caught;
    }
  });
  return {
    binding,
    error,
    notices: () =>
      mocks.info.mock.calls.length + mocks.warning.mock.calls.length,
  };
}

beforeEach(() => {
  mocks.success.mockClear();
  mocks.info.mockClear();
  mocks.warning.mockClear();
  mocks.error.mockClear();
});
afterEach(() => {
  cleanup();
  act(() => {
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });
});

describe("Cancel answered with a 409 conflict", () => {
  it("reads the list afresh, sends one POST, and calls an exact cancellation replay a success", async () => {
    const press = await pressCancel({
      answer: conflict,
      read: () => listOf(cancelledAtRest(OPERATION_A)),
    });

    expect(press.error).toBeNull();
    expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
    expect(press.binding.auth.listSandboxes).toHaveBeenCalled();
    expect(mocks.success).toHaveBeenCalledTimes(1);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "A claimed capacity and is launching",
      read: () =>
        listOf(row({ state: "starting", wakeOperationId: OPERATION_A })),
    },
    {
      name: "A claimed capacity and is already awake",
      read: () => listOf(row({ state: "awake", wakeOperationId: OPERATION_A })),
    },
    {
      name: "a replacement wait B is queued",
      read: () => listOf(queued(OPERATION_B)),
    },
  ])(
    "tells the person $name, with one POST and no success",
    async ({ read }) => {
      const press = await pressCancel({ answer: conflict, read });

      expect(press.error).toBeNull();
      expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(press.notices()).toBe(1);
      expect(mocks.success).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "A is still queued", read: () => listOf(queued(OPERATION_A)) },
    {
      name: "the fresh read fails",
      read: (): SandboxListFetchResult => ({
        kind: "network-error",
        detail: "offline",
      }),
    },
  ])(
    "reports a failed cancel, never a success, when $name",
    async ({ read }) => {
      const press = await pressCancel({ answer: conflict, read });

      expect(press.error).toBeInstanceOf(Error);
      expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(mocks.success).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: "A at rest with a different failure code",
      read: () =>
        listOf(
          row({
            state: "stopped",
            wakeOperationId: OPERATION_A,
            failureCode: "provider_failed",
          }),
        ),
    },
    {
      name: "a different operation B at rest, cancelled",
      read: () => listOf(cancelledAtRest(OPERATION_B)),
    },
    { name: "no row for the sandbox", read: () => listOf() },
  ])(
    "never calls it a success when the fresh read is ambiguous ($name)",
    async ({ read }) => {
      const press = await pressCancel({ answer: conflict, read });

      expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(mocks.success).not.toHaveBeenCalled();
      expect(press.error !== null || press.notices() > 0).toBe(true);
    },
  );

  it("says nothing, and never a success, when the account changes during the fresh read", async () => {
    const press = await pressCancel({
      answer: conflict,
      read: () => {
        signInAs("user-b");
        return listOf(cancelledAtRest(OPERATION_A));
      },
    });

    expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.warning).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
  });
});

describe("Cancel answered with a 200", () => {
  it("calls an exact replay of the cancellation a success once the refresh shows it", async () => {
    const press = await pressCancel({
      answer: { kind: "ok" },
      read: () => listOf(cancelledAtRest(OPERATION_A)),
    });

    expect(press.error).toBeNull();
    expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
    expect(mocks.success).toHaveBeenCalledTimes(1);
  });

  it("does not let a failed refresh look like a success", async () => {
    const press = await pressCancel({
      answer: { kind: "ok" },
      read: (): SandboxListFetchResult => ({
        kind: "network-error",
        detail: "offline",
      }),
    });

    expect(press.binding.auth.cancelSandboxWake).toHaveBeenCalledTimes(1);
    expect(mocks.success).not.toHaveBeenCalled();
  });
});
