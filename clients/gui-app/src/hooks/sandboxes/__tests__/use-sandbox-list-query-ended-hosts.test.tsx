import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { SandboxLifecycleVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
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
  toastError: vi.fn(),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-control-unavailable-reason", () => ({
  useSandboxControlUnavailableReason: () => null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: state.toastError } }));

import {
  sandboxListQueryOptions,
  sandboxListReadSentAt,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  usePendingSandboxResume,
  useSandboxControlOperation,
  useSandboxOperation,
  resumeActionBlocked,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  endedSandboxHost,
  useEndedSandboxHostsStore,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";

describe("the sandbox list query", () => {
  beforeEach(() => {
    state.binding = createFakeSandboxBinding();
    state.toastError.mockClear();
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

  it("rejects an A list attempt and its retry after switching to B, then accepts a fresh A retry", async () => {
    const firstAttempt = Promise.withResolvers<{
      kind: "ok";
      response: { sandboxes: SandboxSummary[] };
    }>();
    state.binding?.auth.listSandboxes.mockImplementationOnce(
      () => firstAttempt.promise,
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: 2, retryDelay: 0 },
      },
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-a", username: "a" },
      });
    });
    const options = sandboxListQueryOptions(
      state.binding?.auth ?? null,
      "u-a",
      true,
    );
    const attempt = queryClient.fetchQuery(options);
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-b", username: "b" },
      });
    });
    firstAttempt.reject(new Error("account A request failed"));
    await expect(attempt).rejects.toThrow("Sandbox account changed");
    expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1);

    const aRow = sandboxSummaryFixture({ id: "sbx-a" });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [aRow] },
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-a", username: "a" },
      });
    });
    await expect(queryClient.fetchQuery(options)).resolves.toEqual({
      sandboxes: [aRow],
    });
    expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(2);
    queryClient.clear();
  });

  it("does not rearm one Resume after awake when a later list shows resting", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const resting = sandboxSummaryFixture({
      id: "sbx-rearm",
      state: "suspended",
    });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [resting] },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => useSandboxControlOperation(resting.id),
      {
        wrapper,
      },
    );
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );

    const response = Promise.withResolvers<void>();
    const resume = queryClient.getMutationCache().build(queryClient, {
      mutationKey: sandboxMutationKeys.verb(resting.id),
      mutationFn: () => response.promise,
      onMutate: () => ({ userId: "u-me" }),
    });
    clock.mockReturnValue(2_000);
    let completion = Promise.resolve();
    act(() => {
      completion = resume.execute("resume");
    });
    await waitFor(() => expect(result.current?.kind).toBe("pending"));

    const awake = sandboxSummaryFixture({ id: resting.id, state: "awake" });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [awake] },
    });
    clock.mockReturnValue(3_000);
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(result.current).toBeNull());

    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [resting] },
    });
    clock.mockReturnValue(4_000);
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(result.current).toBeNull());

    await act(async () => {
      response.resolve();
      await completion;
    });
    clock.mockRestore();
  });

  it("does not let a cancelled awake response complete Resume after a suspended answer was accepted", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const row = sandboxSummaryFixture({
      id: "sbx-cancelled-awake",
      state: "suspended",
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
      completion = mutation.execute("resume");
    });
    await waitFor(() => expect(result.current?.kind).toBe("pending"));

    const cancelledResponse = Promise.withResolvers<{
      kind: "ok";
      response: { sandboxes: (typeof row)[] };
    }>();
    state.binding?.auth.listSandboxes.mockImplementationOnce(
      () => cancelledResponse.promise,
    );
    const options = sandboxListQueryOptions(
      state.binding?.auth ?? null,
      "u-me",
      true,
    );
    const read = options.queryFn;
    if (read === undefined) throw new Error("sandbox list query has no reader");
    const controller = new AbortController();
    clock.mockReturnValue(3_000);
    const oldRead = read({
      client: queryClient,
      queryKey: options.queryKey,
      signal: controller.signal,
      meta: options.meta,
    });
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );

    controller.abort();
    cancelledResponse.resolve({
      kind: "ok",
      response: {
        sandboxes: [sandboxSummaryFixture({ id: row.id, state: "awake" })],
      },
    });
    await expect(oldRead).rejects.toThrow("Sandbox list cancelled");
    expect(result.current).toMatchObject({ kind: "pending", verb: "resume" });
    expect(queryClient.getQueryData(options.queryKey)).toEqual({
      sandboxes: [row],
    });

    await act(async () => {
      response.resolve();
      await completion;
    });
    clock.mockRestore();
  });

  it("retains an observed Resume failure after a newer operation succeeds", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const row = sandboxSummaryFixture({
      id: "sbx-overlap",
      state: "suspended",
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
        operation: useSandboxControlOperation(row.id),
        verb: useSandboxVerb(row.id),
      }),
      { wrapper },
    );
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );

    const resumeResponse =
      Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    const suspendResponse =
      Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    state.binding?.auth.runSandboxVerb.mockImplementation((_id, verb) =>
      verb === "resume" ? resumeResponse.promise : suspendResponse.promise,
    );
    clock.mockReturnValue(2_000);
    let resumeCompletion: Promise<void> = Promise.resolve();
    act(() => {
      resumeCompletion = result.current.verb.mutateAsync("resume").then(
        () => undefined,
        () => undefined,
      );
    });
    await waitFor(() => expect(result.current.operation?.kind).toBe("pending"));

    const awake = sandboxSummaryFixture({ id: row.id, state: "awake" });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [awake] },
    });
    clock.mockReturnValue(3_000);
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(result.current.operation).toBeNull());

    let suspendCompletion: Promise<unknown> = Promise.resolve();
    act(() => {
      suspendCompletion = result.current.verb.mutateAsync("suspend");
    });
    await waitFor(() =>
      expect(result.current.operation).toMatchObject({
        kind: "pending",
        verb: "suspend",
      }),
    );
    await act(async () => {
      resumeResponse.resolve({
        kind: "network-error",
        detail: "resume failed after suspend",
      });
      await resumeCompletion;
    });
    expect(state.toastError).toHaveBeenCalledTimes(1);
    expect(result.current.operation).toMatchObject({
      kind: "pending",
      verb: "suspend",
    });
    await act(async () => {
      suspendResponse.resolve({
        kind: "ok",
        settled: true,
        state: "suspended",
      });
      await suspendCompletion;
    });
    await waitFor(() =>
      expect(result.current.operation).toMatchObject({
        kind: "failed",
        verb: "resume",
      }),
    );
    clock.mockRestore();
  });

  it("keeps a late Resume failure after Stop but marks it ineligible for Retry", async () => {
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(1_000);
    const row = sandboxSummaryFixture({
      id: "sbx-resume-then-stop",
      state: "suspended",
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
        operation: useSandboxControlOperation(row.id),
        verb: useSandboxVerb(row.id),
      }),
      { wrapper },
    );
    await waitFor(() =>
      expect(state.binding?.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );

    const resumeResponse =
      Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    state.binding?.auth.runSandboxVerb.mockImplementation((_id, verb) =>
      verb === "resume"
        ? resumeResponse.promise
        : Promise.resolve({ kind: "ok", settled: true, state: "stopped" }),
    );
    clock.mockReturnValue(2_000);
    let resumeCompletion: Promise<unknown> = Promise.resolve();
    act(() => {
      resumeCompletion = result.current.verb.mutateAsync("resume");
    });
    await waitFor(() => expect(result.current.operation?.kind).toBe("pending"));

    const awake = sandboxSummaryFixture({ id: row.id, state: "awake" });
    state.binding?.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [awake] },
    });
    clock.mockReturnValue(3_000);
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(result.current.operation).toBeNull());

    await act(async () => {
      await result.current.verb.mutateAsync("stop");
    });
    expect(result.current.operation).toBeNull();

    await act(async () => {
      resumeResponse.resolve({
        kind: "network-error",
        detail: "resume failed after stop",
      });
      await resumeCompletion.catch(() => undefined);
    });
    await waitFor(() =>
      expect(result.current.operation).toMatchObject({
        kind: "failed",
        verb: "resume",
        superseded: true,
      }),
    );
    expect(state.toastError).toHaveBeenCalledTimes(1);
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

  it("keeps an older pending Resume guarded while a newer operation is pending", async () => {
    const row = sandboxSummaryFixture({
      id: "sbx-older-resume",
      state: "awake",
    });
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({
        pendingResume: usePendingSandboxResume(row.id),
        operation: useSandboxOperation(row.id),
        verb: useSandboxVerb(row.id),
      }),
      { wrapper },
    );
    const resumeResponse =
      Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    const stopResponse =
      Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
    state.binding?.auth.runSandboxVerb.mockImplementation((_id, verb) =>
      verb === "resume" ? resumeResponse.promise : stopResponse.promise,
    );

    let resumeCompletion: Promise<unknown> = Promise.resolve();
    act(() => {
      resumeCompletion = result.current.verb.mutateAsync("resume");
    });
    await waitFor(() => expect(result.current.pendingResume).toBe(true));
    let stopCompletion: Promise<unknown> = Promise.resolve();
    act(() => {
      stopCompletion = result.current.verb.mutateAsync("stop");
    });
    await waitFor(() =>
      expect(result.current.operation).toMatchObject({
        kind: "pending",
        verb: "stop",
      }),
    );

    expect(result.current.pendingResume).toBe(true);
    expect(resumeActionBlocked("resume", result.current.pendingResume)).toBe(
      true,
    );

    await act(async () => {
      stopResponse.resolve({ kind: "ok", settled: true, state: "stopped" });
      resumeResponse.resolve({ kind: "ok", settled: true, state: "awake" });
      await Promise.all([stopCompletion, resumeCompletion]);
    });
  });
});
