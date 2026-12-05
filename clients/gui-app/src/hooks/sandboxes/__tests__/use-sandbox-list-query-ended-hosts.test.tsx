import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  createFakeSandboxBinding,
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
vi.mock("@/hooks/sandboxes/use-sandbox-control-unavailable-reason", () => ({
  useSandboxControlUnavailableReason: () => null,
}));

import {
  sandboxListReadSentAt,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  useSandboxControlOperation,
  useSandboxOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  endedSandboxHost,
  useEndedSandboxHostsStore,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";

describe("the sandbox list query", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    useEndedSandboxHostsStore.setState({ byHostId: {} });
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

  it("records a row a member is destroying as an ended host, before its session ends", async () => {
    state.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx-gone",
            hostId: "host-gone",
            displayName: "e2e-sbx-win2",
            operation: sandboxOperationFixture({
              state: "destroying",
              at: 7_000,
            }),
          }),
          sandboxSummaryFixture({
            id: "sbx-fine",
            hostId: "host-fine",
            operation: null,
          }),
        ],
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    renderHook(() => useSandboxList(), { wrapper });

    await waitFor(() => {
      expect(endedSandboxHost("host-gone")).toEqual({
        name: "e2e-sbx-win2",
        at: 7_000,
        actor: { userId: "u-me", displayName: "Me" },
      });
    });
    expect(endedSandboxHost("host-fine")).toBeNull();
  });

  it("stamps each answer with the time its own request was sent, not when it arrived, even for an identical list", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const list = { sandboxes: [sandboxSummaryFixture({ id: "sbx-1" })] };
    let answer: (value: { kind: "ok"; response: typeof list }) => void = () =>
      undefined;
    state.binding?.auth.listSandboxes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useSandboxList(), { wrapper });
    await waitFor(() => {
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1);
    });

    // The request is on its way; the answer arrives later.
    clock.mockReturnValue(5_000);
    act(() => {
      answer({ kind: "ok", response: list });
    });
    await waitFor(() => {
      expect(result.current.data).toBeDefined();
    });
    expect(sandboxListReadSentAt(result.current.data)).toBe(1_000);

    // An identical answer keeps its own send time.
    clock.mockReturnValue(9_000);
    state.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: list.sandboxes },
    });
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => {
      expect(sandboxListReadSentAt(result.current.data)).toBe(9_000);
    });
    clock.mockRestore();
  });

  it("clears only visible Resume on a fresh awake list and keeps a later failure visible", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const row = sandboxSummaryFixture({
      id: "sbx-resume-visible",
      state: "awake",
    });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [row] },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        control: useSandboxControlOperation(row.id),
        raw: useSandboxOperation(row.id),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.control).toBeNull());

    const response = Promise.withResolvers<void>();
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: sandboxMutationKeys.verb(row.id),
      mutationFn: () => response.promise,
      onMutate: () => ({ userId: "u-me" }),
    });
    clock.mockReturnValue(2_000);
    let completion = Promise.resolve();
    act(() => {
      completion = mutation.execute("resume");
    });
    await waitFor(() => expect(result.current.control?.kind).toBe("pending"));
    expect(result.current.raw?.kind).toBe("pending");

    const freshAwake = Promise.withResolvers<{
      kind: "ok";
      response: { sandboxes: (typeof row)[] };
    }>();
    state.binding?.auth.listSandboxes.mockImplementationOnce(
      () => freshAwake.promise,
    );
    clock.mockReturnValue(3_000);
    const refreshed = result.current.control;
    expect(refreshed?.kind).toBe("pending");
    let refresh = Promise.resolve();
    act(() => {
      refresh = queryClient.invalidateQueries();
    });
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    act(() => {
      freshAwake.resolve({ kind: "ok", response: { sandboxes: [row] } });
    });
    await refresh;
    await waitFor(() => expect(result.current.control).toBeNull());
    expect(result.current.raw?.kind).toBe("pending");

    await act(async () => {
      response.reject(new Error("resume response failed late"));
      await completion.catch(() => undefined);
    });
    await waitFor(() =>
      expect(result.current.control).toMatchObject({
        kind: "failed",
        verb: "resume",
      }),
    );
    clock.mockRestore();
  });

  it("keeps another pending operation visible on awake and drops it when the account changes", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const row = sandboxSummaryFixture({
      id: "sbx-start-visible",
      state: "awake",
    });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [row] },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useSandboxControlOperation(row.id), {
      wrapper,
    });
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );

    const response = Promise.withResolvers<void>();
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationKey: sandboxMutationKeys.verb(row.id),
      mutationFn: () => response.promise,
      onMutate: () => ({ userId: "u-me" }),
    });
    clock.mockReturnValue(2_000);
    let completion = Promise.resolve();
    act(() => {
      completion = mutation.execute("start");
    });
    await waitFor(() => expect(result.current?.kind).toBe("pending"));

    const freshAwake = Promise.withResolvers<{
      kind: "ok";
      response: { sandboxes: readonly (typeof row)[] };
    }>();
    state.binding?.auth.listSandboxes.mockImplementationOnce(
      () => freshAwake.promise,
    );
    clock.mockReturnValue(3_000);
    let refresh = Promise.resolve();
    act(() => {
      refresh = queryClient.invalidateQueries();
    });
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    act(() => {
      freshAwake.resolve({ kind: "ok", response: { sandboxes: [row] } });
    });
    await refresh;
    expect(result.current).toMatchObject({ kind: "pending", verb: "start" });

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-other", username: "other" },
      });
    });
    await waitFor(() => expect(result.current).toBeNull());
    await act(async () => {
      response.resolve();
      await completion;
    });
    clock.mockRestore();
  });
});
