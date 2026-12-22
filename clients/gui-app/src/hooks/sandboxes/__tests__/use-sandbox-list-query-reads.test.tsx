import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { useAuthStore } from "@/stores/auth/auth-store";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  answeredDestroyState,
  recordAnsweredDestroyState,
} from "../record-answered-destroy-state";
import { sandboxSummaryFixture } from "./sandbox-fixtures";
import {
  recordSandboxRowAnswer,
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxListReadSentAt,
  sandboxListReadSequence,
  useSandboxRow,
} from "../use-sandbox-list-query";
import { setupFor, useSetupAfter } from "../use-sandbox-setup-held";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";

const mountedBinding = vi.hoisted(() => ({
  current: null as FakeSandboxBinding | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mountedBinding.current,
}));

function accountReader() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
    },
  });
  const binding = createFakeSandboxBinding();
  mountedBinding.current = binding;
  onTestFinished(() => {
    cleanup();
    client.clear();
    mountedBinding.current = null;
    useAuthStore.getState().setSignedOut();
  });
  const mount = () =>
    renderHook(() => useSandboxRow("hostId", "box", true), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
  return { client, binding, mount };
}

function listIn(state: "awake" | "stopped"): SandboxListFetchResult {
  return {
    kind: "ok",
    response: { sandboxes: [sandboxSummaryFixture({ hostId: "box", state })] },
  };
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: userId + "@example.test" },
      { userId, username: userId },
      [],
    );
}

it.each(["network failure", "rejected value"] as const)(
  "orders a shared list retry after a Destroy answer and setup return in the same millisecond (%s)",
  async (failure) => {
    const client = new QueryClient();
    // A Destroy cancels its own client's list. Keep the shared read in flight.
    const writer = new QueryClient();
    const clock = vi.spyOn(Date, "now").mockReturnValue(123_456);
    onTestFinished(() => {
      clock.mockRestore();
      client.clear();
      writer.clear();
      useAuthStore.getState().setSignedOut();
    });
    signIn("user-a");
    const row = sandboxSummaryFixture({
      hostId: "retry-box",
      guestConfigured: true,
      phase: "ready",
    });
    const first = Promise.withResolvers<SandboxListFetchResult>();
    const second = Promise.withResolvers<SandboxListFetchResult>();
    const retried = Promise.withResolvers<void>();
    const listSandboxes = vi
      .fn<() => Promise<SandboxListFetchResult>>()
      .mockReturnValueOnce(first.promise)
      .mockImplementationOnce(() => {
        retried.resolve();
        return second.promise;
      });
    const before = sandboxListReadBoundary();
    const options = {
      ...sandboxListQueryOptions({ listSandboxes }, "user-a", true),
      retry: 1,
      retryDelay: 0,
    };
    const read = client.fetchQuery(options);
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => undefined);
    onTestFinished(unsubscribe);
    expect(listSandboxes).toHaveBeenCalledTimes(1);
    expect(sandboxListReadBoundary()).toBe(before + 1);

    recordAnsweredDestroyState(
      writer,
      null,
      { ...row, state: "destroying" },
      () => true,
    );
    observeSandboxSetup([offlineSandboxHost(row.hostId)], new Set());
    observeSandboxSetup([sandboxHostEntry(row.hostId, null)], new Set());
    expect(setupFor(row.hostId)?.since).toBe(before + 1);
    if (failure === "network failure")
      first.resolve({ kind: "network-error", detail: "offline" });
    else first.reject("offline");
    await retried.promise;
    expect(sandboxListReadBoundary()).toBe(before + 2);
    expect(answeredDestroyState(row.hostId)).toBe("destroying");
    expect(setupFor(row.hostId)?.stamp).toBeUndefined();

    const response = { sandboxes: [row] };
    second.resolve({ kind: "ok", response });
    expect(await read).toBe(response);
    expect(observer.getCurrentResult().data).toBe(response);
    expect(sandboxListReadSentAt(response)).toBe(123_456);
    expect(sandboxListReadSequence(response)).toBe(before + 2);
    expect(setupFor(row.hostId)?.stamp).toBe(before + 2);
    expect(answeredDestroyState(row.hostId)).toBeNull();
  },
);

it.each([
  ["switch", "network failure"],
  ["round trip", "network failure"],
  ["switch", "rejected value"],
  ["round trip", "rejected value"],
  ["switch", "rejected error"],
  ["round trip", "rejected error"],
] as const)(
  "retires a sandbox list retry across an account %s during backoff (%s)",
  async (change, failure) => {
    signIn("user-a");
    const client = new QueryClient();
    onTestFinished(() => {
      client.clear();
      useAuthStore.getState().setSignedOut();
    });
    const listSandboxes = vi
      .fn<() => Promise<SandboxListFetchResult>>()
      .mockResolvedValue(listIn("awake"));
    if (failure === "network failure") {
      listSandboxes.mockResolvedValueOnce({
        kind: "network-error",
        detail: "offline",
      });
    } else {
      listSandboxes.mockRejectedValueOnce(
        failure === "rejected error" ? new Error("offline") : "offline",
      );
    }
    const options = sandboxListQueryOptions({ listSandboxes }, "user-a", true);
    const before = sandboxListReadBoundary();
    const result = await client.fetchQuery({
      ...options,
      retry: 1,
      retryDelay: () => {
        signIn("user-b");
        if (change === "round trip") signIn("user-a");
        return 0;
      },
    });

    expect(listSandboxes).toHaveBeenCalledTimes(1);
    expect(result).toBeNull();
    expect(sandboxListReadBoundary()).toBe(before + 1);
    expect(setupFor("box")).toBeUndefined();
    if (change === "switch") signIn("user-a");
    const fresh = await client.fetchQuery({ ...options, staleTime: 0 });
    expect(fresh?.sandboxes[0]?.state).toBe("awake");
  },
);

it("keeps an account's list read when another account's read starts and answers first", async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<SandboxListFetchResult>();
  let answer = (): Promise<SandboxListFetchResult> =>
    Promise.resolve(listIn("awake"));
  const auth = { listSandboxes: () => answer() };
  const own = sandboxListQueryOptions(auth, "user-a", true);
  await client.fetchQuery(own);
  answer = () => held.promise;
  const read = client.fetchQuery({ ...own, staleTime: 0 });
  answer = () => Promise.resolve(listIn("stopped"));
  await client.fetchQuery(sandboxListQueryOptions(auth, "user-b", true));
  held.resolve(listIn("awake"));

  expect((await read)?.sandboxes[0]?.state).toBe("awake");
  expect(client.getQueryData(own.queryKey)?.sandboxes[0]?.state).toBe("awake");
});

it.each(["another account", "sign-out"])(
  "discards an A read after a round trip through %s without a newer A read",
  async (change) => {
    const client = new QueryClient();
    onTestFinished(() => {
      client.clear();
      useSetupAfter.setState(new Map(), true);
      useAuthStore.getState().setSignedOut();
    });
    signIn("user-a");
    const held = Promise.withResolvers<SandboxListFetchResult>();
    const started = Promise.withResolvers<void>();
    const row = sandboxSummaryFixture({
      id: "round-trip",
      hostId: "round-trip-box",
      state: "awake",
      guestConfigured: true,
      phase: "ready",
    });
    const response = { sandboxes: [row] };
    let calls = 0;
    const auth = {
      listSandboxes(): Promise<SandboxListFetchResult> {
        calls++;
        started.resolve();
        return calls === 1
          ? held.promise
          : Promise.resolve({ kind: "ok", response: { sandboxes: [row] } });
      },
    };
    const options = sandboxListQueryOptions(auth, "user-a", true);
    const pending = client.fetchQuery(options);
    await started.promise;
    if (change === "another account") signIn("user-b");
    else useAuthStore.getState().setSignedOut();
    signIn("user-a");
    held.resolve({ kind: "ok", response });
    const result = await pending;
    expect(calls).toBe(1);
    expect(setupFor(row.hostId)).toBeUndefined();
    expect(result).toBeNull();
    expect(sandboxListReadSequence(response)).toBeNull();

    const fresh = await client.fetchQuery({ ...options, staleTime: 0 });
    expect(fresh?.sandboxes).toEqual([row]);
    expect(setupFor(row.hostId)?.stamp).toBe(sandboxListReadBoundary());
  },
);

it("lets a list read finish when its last observer unmounts, rather than answering the list before it", async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<SandboxListFetchResult>();
  let answer = (): Promise<SandboxListFetchResult> =>
    Promise.resolve(listIn("stopped"));
  const options = sandboxListQueryOptions(
    { listSandboxes: () => answer() },
    null,
    true,
  );
  await client.fetchQuery(options);
  const unmount = new QueryObserver(client, {
    ...options,
    staleTime: Infinity,
  }).subscribe(() => undefined);
  answer = () => held.promise;
  const read = client.fetchQuery({ ...options, staleTime: 0 });
  unmount();
  held.resolve(listIn("awake"));

  expect((await read)?.sandboxes[0]?.state).toBe("awake");
});

it("preserves the list read's sentAt and unified setup sequence across recordSandboxRowAnswer", async () => {
  onTestFinished(() => {
    useSetupAfter.setState(new Map(), true);
    useAuthStore.getState().setSignedOut();
  });
  useSetupAfter.setState(new Map(), true);
  const client = new QueryClient();
  const initialRow = sandboxSummaryFixture({
    id: "sbx-provenance",
    hostId: "provenance-box",
    state: "stopped",
    lastTransitionAt: 100,
  });
  const auth = {
    listSandboxes: (): Promise<SandboxListFetchResult> =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [initialRow] } }),
  };
  const own = sandboxListQueryOptions(auth, "user-a", true);
  await client.fetchQuery(own);
  const before = client.getQueryData(own.queryKey);
  if (before === null || before === undefined)
    throw new Error("expected cached list response before row answer");
  const sentAt = sandboxListReadSentAt(before);
  const sequence = sandboxListReadSequence(before);
  expect(sentAt).toEqual(expect.any(Number));
  expect(sequence).toBe(sandboxListReadBoundary());

  const verbRow = {
    ...initialRow,
    state: "awake" as const,
    guestConfigured: true,
    phase: "ready" as const,
    lastTransitionAt: 101,
  };
  await recordSandboxRowAnswer(client, own.queryKey, verbRow, () => true);

  const after = client.getQueryData(own.queryKey);
  if (after === null || after === undefined)
    throw new Error("expected cached list response after row answer");
  expect(after).not.toBe(before);
  expect(after.sandboxes).toEqual([verbRow]);
  expect(sandboxListReadSentAt(after)).toBe(sentAt);
  expect(sandboxListReadSequence(after)).toBe(sequence);
  // A verb's row answer carries the prior read's provenance without admitting setup.
  expect(setupFor("provenance-box")).toBeUndefined();
});

it("cancelling an in-flight list read via recordSandboxRowAnswer stops its late answer from recording setup evidence", async () => {
  onTestFinished(() => {
    useSetupAfter.setState(new Map(), true);
    useAuthStore.getState().setSignedOut();
  });
  useSetupAfter.setState(new Map(), true);
  const {
    id: userId,
    name,
    email,
  } = createAuthenticatedUserFixture(undefined).user;
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: name ?? userId, email: email ?? "" },
      { userId, username: name ?? userId },
      [],
    );
  const client = new QueryClient();
  const initialRow = sandboxSummaryFixture({
    id: "sbx-cancel",
    hostId: "cancel-box",
    state: "stopped",
    lastTransitionAt: 10,
  });
  const held = Promise.withResolvers<SandboxListFetchResult>();
  let answer = (): Promise<SandboxListFetchResult> =>
    Promise.resolve({ kind: "ok", response: { sandboxes: [initialRow] } });
  const auth = { listSandboxes: () => answer() };
  const own = sandboxListQueryOptions(auth, userId, true);
  await client.fetchQuery(own);
  useSetupAfter.setState(new Map(), true);

  answer = () => held.promise;
  const inFlight = client
    .fetchQuery({ ...own, staleTime: 0 })
    .catch(() => undefined);

  const verbRow = {
    ...initialRow,
    state: "suspending" as const,
    lastTransitionAt: 20,
  };
  await recordSandboxRowAnswer(client, own.queryKey, verbRow, () => true);

  held.resolve({
    kind: "ok",
    response: {
      sandboxes: [
        {
          ...initialRow,
          state: "awake",
          guestConfigured: true,
          phase: "ready",
          lastTransitionAt: 15,
        },
      ],
    },
  });
  await inFlight;
  await Promise.resolve();
  await Promise.resolve();

  expect(client.getQueryData(own.queryKey)?.sandboxes).toEqual([verbRow]);
  expect(setupFor("cancel-box")).toBeUndefined();
});

it("drops the mounted A row while B is pending, even when A's refetch answers late", async () => {
  const { client, binding, mount } = accountReader();
  signIn("user-a");
  const initial = sandboxSummaryFixture({ id: "a", hostId: "box" });
  const lateA = Promise.withResolvers<SandboxListFetchResult>();
  const pendingB = Promise.withResolvers<SandboxListFetchResult>();
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [initial] } })
    .mockReturnValueOnce(lateA.promise)
    .mockReturnValueOnce(pendingB.promise);
  const view = mount();
  await waitFor(() => expect(view.result.current).toBe(initial));

  const own = sandboxListQueryOptions(binding.auth, "user-a", true);
  const refresh = client.refetchQueries({
    queryKey: own.queryKey,
    exact: true,
  });
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  act(() => signIn("user-b"));
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
  expect(view.result.current).toBeUndefined();

  await act(async () => {
    lateA.resolve(listIn("stopped"));
    await refresh;
  });
  const other = sandboxListQueryOptions(binding.auth, "user-b", true);
  expect(client.getQueryData(other.queryKey)).toBeUndefined();
  expect(view.result.current).toBeUndefined();

  const rowB = sandboxSummaryFixture({ id: "b", hostId: "box" });
  pendingB.resolve({ kind: "ok", response: { sandboxes: [rowB] } });
  await waitFor(() => expect(view.result.current).toBe(rowB));
});

it("selects a warm viewer's own row and resets for an equal reply from a replacement service", async () => {
  const { binding, client, mount } = accountReader();
  const rowA = sandboxSummaryFixture({ hostId: "box" });
  const rowB = structuredClone(rowA);
  const responseB = { sandboxes: [rowB] };
  signIn("user-b");
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: responseB })
    .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [rowA] } });
  const warmB = sandboxListQueryOptions(binding.auth, "user-b", true);
  await client.fetchQuery(warmB);
  const sequence = sandboxListReadSequence(responseB);
  expect(sequence).not.toBeNull();

  signIn("user-a");
  const view = mount();
  await waitFor(() => expect(view.result.current).toBe(rowA));
  act(() => signIn("user-b"));
  expect(view.result.current).toBe(rowB);
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(warmB.queryKey)).toBe(responseB);

  // Give the fake service a distinct query key just as two live services have.
  const next = createFakeSandboxBinding();
  const replacement = {
    ...next,
    auth: { ...next.auth, service: "replacement" },
  };
  const response = structuredClone(responseB);
  replacement.auth.listSandboxes.mockResolvedValueOnce({
    kind: "ok",
    response,
  });
  await client.fetchQuery(
    sandboxListQueryOptions(replacement.auth, "user-b", true),
  );
  mountedBinding.current = replacement;
  view.rerender();
  expect(view.result.current).toBe(response.sandboxes[0]);
  expect(sandboxListReadSequence(response)).toBeGreaterThan(sequence ?? 0);
});

it("resets an equal selection on a batched A to B to A switch", async () => {
  const { binding, client, mount } = accountReader();
  signIn("user-a");
  const first = sandboxSummaryFixture({ hostId: "box" });
  const refreshed = structuredClone(first);
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [first] } })
    .mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [refreshed] },
    });
  const view = mount();
  await waitFor(() => expect(view.result.current).toBe(first));
  const own = sandboxListQueryOptions(binding.auth, "user-a", true);
  await act(async () => {
    await client.refetchQueries({ queryKey: own.queryKey, exact: true });
  });
  expect(client.getQueryData(own.queryKey)?.sandboxes[0]).toBe(refreshed);
  expect(view.result.current).toBe(first);

  act(() => {
    signIn("user-b");
    signIn("user-a");
  });
  expect(view.result.current).toBe(refreshed);
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
});
