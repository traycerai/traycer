import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "./sandbox-fixtures";

const state = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));

import {
  sandboxEndOf,
  useSandboxEnd,
} from "@/hooks/sandboxes/use-sandbox-end-query";
import { useAuthStore } from "@/stores/auth/auth-store";

function renderEnd() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useSandboxEnd("sbx-gone", true), { wrapper });
}

describe("the direct read of a sandbox the list omits", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-me", username: "me" },
      });
    });
  });
  afterEach(() => {
    cleanup();
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
  });

  it("tells a failed read from a row the viewer cannot read", async () => {
    state.binding?.auth.getSandbox.mockResolvedValueOnce(
      refusal(503, "provider_failed"),
    );
    const failed = renderEnd();
    await waitFor(() => expect(failed.result.current.isError).toBe(true));
    expect(failed.result.current.data).toBeUndefined();

    state.binding?.auth.getSandbox.mockResolvedValueOnce(
      refusal(404, "not_found"),
    );
    const absent = renderEnd();
    await waitFor(() => expect(absent.result.current.isSuccess).toBe(true));
    expect(absent.result.current.data).toBeNull();
  });

  it("says what ended a destroyed row, and nothing for a row still listed as live", async () => {
    const destroyed = sandboxSummaryFixture({
      id: "sbx-gone",
      state: "destroyed",
      operation: sandboxOperationFixture({ at: 2, state: "destroyed" }),
    });
    state.binding?.auth.getSandbox.mockResolvedValueOnce({
      kind: "ok",
      sandbox: destroyed,
    });
    const { result } = renderEnd();
    await waitFor(() => expect(result.current.data).toEqual(destroyed));
    expect(sandboxEndOf(result.current.data)).toEqual({
      cause: destroyed.operation?.cause,
      actor: destroyed.operation?.actor,
      idleMinutes: destroyed.idleMinutes,
    });
    expect(sandboxEndOf({ ...destroyed, state: "awake" })).toBeNull();
  });
});
