/**
 * Cancel on a wait whose row this account's cached list does not show yet:
 * Details draws a new sandbox's create answer until the list reads past the
 * creation. The press reads the list afresh and cancels the wait it then
 * finds, or fails on the button; it never passes as a cancel that sent
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const USER_ID = "user-a";
const OPERATION_ID = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));

import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";

const created: SandboxSummary = sandboxSummaryFixture({
  state: "starting",
  capacityWaitSupported: true,
  wakeOperationId: OPERATION_ID,
  capacityWait: { operationId: OPERATION_ID, since: 1_791_000_020_000 },
});

/** Draws the create answer's wait over a list read before the creation, then presses Cancel. */
function pressCancel(freshRead: readonly SandboxSummary[]): {
  readonly binding: FakeSandboxBinding;
  readonly client: QueryClient;
} {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  binding.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [...freshRead] },
  });
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: USER_ID, username: USER_ID },
    });
  });
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  client.setQueryData(sandboxQueryKeys.list(binding.auth, USER_ID), {
    sandboxes: [],
  });
  render(
    <QueryClientProvider client={client}>
      <SandboxCapacityWait summary={created} actionOnly />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  return { binding, client };
}

beforeEach(() => {
  mocks.binding = null;
});
afterEach(() => {
  cleanup();
  act(() => {
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });
});

describe("Cancel before the list reads past a new sandbox", () => {
  it("reads the list afresh and cancels the wait it then shows", async () => {
    const { binding, client } = pressCancel([created]);

    await waitFor(() =>
      expect(binding.auth.cancelSandboxWake).toHaveBeenCalledExactlyOnceWith(
        created.id,
        OPERATION_ID,
      ),
    );
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fails on the button when the fresh list still does not show the wait", async () => {
    const { binding } = pressCancel([]);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't cancel the wait. Try again.",
    );
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    expect(binding.auth.cancelSandboxWake).not.toHaveBeenCalled();
  });
});
