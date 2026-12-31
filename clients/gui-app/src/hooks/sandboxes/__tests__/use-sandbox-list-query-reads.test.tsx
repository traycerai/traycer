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
import { listActivity, withListTrigger } from "@/lib/list-reads";
import { readListedRow } from "@/lib/sandboxes/sandbox-wake";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  forgetListedSandboxStates,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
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
  sandboxListReadAfter,
  sandboxListReadBoundary,
  sandboxListReadSentAt,
  sandboxListReadSequence,
  useSandboxRow,
  useSandboxRows,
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
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry: false,
        staleTime: Infinity,
        gcTime: Infinity,
      },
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
    renderHook(
      (active: boolean) => ({
        row: useSandboxRow("hostId", "box", active),
        rows: useSandboxRows().data,
      }),
      {
        initialProps: true,
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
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

it("logs numeric refresh counts and a wake joining the pending list through the real logger", async () => {
  vi.useFakeTimers();
  const logs = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  onTestFinished(() => {
    logs.mockRestore();
    vi.useRealTimers();
  });
  const {
    client,
    binding: { auth },
  } = accountReader();
  signIn("user");
  auth.listSandboxes.mockResolvedValue(listIn("awake"));
  const options = sandboxListQueryOptions(auth, "user", true);
  const pending = withListTrigger(client, "account-refresh:timer", () =>
    client.fetchQuery(options),
  );
  const joined = readListedRow(auth, "box", {
    client,
    userId: "user",
    current: () => true,
  });
  await pending;
  expect(await joined).toMatchObject({ hostId: "box" });
  expect(auth.listSandboxes).toHaveBeenCalledTimes(1);
  listActivity.count("account-refresh:ring", "discard", 1);
  vi.advanceTimersByTime(60_000);
  const lines = logs.mock.calls.map(([line]) => String(line)).join("\n");
  for (const counter of [
    "account-refresh:timer:trigger",
    "sandbox-wake:mutation:join",
    "account-refresh:ring:discard",
  ]) {
    expect(lines).toContain(JSON.stringify({ counter, count: 1 }));
  }
  expect(lines).toContain(
    JSON.stringify({ counter: "account-refresh:timer:observers", count: 0 }),
  );
});

it("hashes a sandbox list read and its pending lookup independently of cache size", async () => {
  async function hashesForRead(unrelated: number) {
    const hash = vi.fn(hashAppQueryKey);
    const client = new QueryClient({
      defaultOptions: { queries: { queryKeyHashFn: hash } },
    });
    onTestFinished(() => client.clear());
    const auth = { listSandboxes: () => Promise.resolve(listIn("awake")) };
    for (let i = 0; i < unrelated; i++) {
      const other = sandboxListQueryOptions(auth, String(i), true);
      client.setQueryData(other.queryKey, null);
    }
    const options = sandboxListQueryOptions(auth, null, true);
    const boundary = sandboxListReadBoundary();
    hash.mockClear();
    const read = client.fetchQuery(options);
    const shared = sandboxListReadAfter(client, options.queryKey, boundary);
    expect(shared).not.toBeNull();
    expect(await shared).toBe(await read);
    return hash.mock.calls.length;
  }

  expect(await hashesForRead(300)).toBe(await hashesForRead(0));
});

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

it("keeps both selections blank through late A and uses the cold viewer's own equal answer", async () => {
  const { client, binding, mount } = accountReader();
  signIn("user-a");
  const initial = { sandboxes: [sandboxSummaryFixture({ hostId: "box" })] };
  const lateA = Promise.withResolvers<SandboxListFetchResult>();
  const pendingB = Promise.withResolvers<SandboxListFetchResult>();
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: initial })
    .mockReturnValueOnce(lateA.promise)
    .mockReturnValueOnce(pendingB.promise);
  const view = mount();
  await waitFor(() =>
    expect(view.result.current.row).toBe(initial.sandboxes[0]),
  );
  expect(view.result.current.rows).toBe(initial.sandboxes);

  const own = sandboxListQueryOptions(binding.auth, "user-a", true);
  const refresh = client.refetchQueries({
    queryKey: own.queryKey,
    exact: true,
  });
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  act(() => signIn("user-b"));
  expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
  expect(view.result.current).toEqual({ row: undefined, rows: undefined });

  await act(async () => {
    lateA.resolve(listIn("stopped"));
    await refresh;
  });
  const other = sandboxListQueryOptions(binding.auth, "user-b", true);
  expect(client.getQueryData(other.queryKey)).toBeUndefined();
  expect(view.result.current).toEqual({ row: undefined, rows: undefined });

  const responseB = structuredClone(initial);
  pendingB.resolve({ kind: "ok", response: responseB });
  await waitFor(() =>
    expect(view.result.current.rows).toEqual(responseB.sandboxes),
  );
  expect.soft(view.result.current.row).toBe(responseB.sandboxes[0]);
  expect(view.result.current.rows).toBe(responseB.sandboxes);
});

it.each(["warm viewer", "replacement service"])(
  "selects the %s's own row and ordered array on a cache hit",
  async (change) => {
    const { binding, client, mount } = accountReader();
    const initial = { sandboxes: [sandboxSummaryFixture({ hostId: "box" })] };
    const cached = structuredClone(initial);
    const userId = change === "warm viewer" ? "user-b" : "user-a";
    // Plain fixture services need a distinct key, unlike live class instances.
    const next = createFakeSandboxBinding();
    const source =
      change === "warm viewer"
        ? binding
        : {
            ...next,
            auth: { ...next.auth, service: "replacement" },
          };
    signIn(userId);
    source.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: cached,
    });
    const warm = sandboxListQueryOptions(source.auth, userId, true);
    await client.fetchQuery(warm);
    const sequence = sandboxListReadSequence(cached);
    expect(sequence).not.toBeNull();

    signIn("user-a");
    binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: initial,
    });
    const view = mount();
    await waitFor(() =>
      expect(view.result.current.row).toBe(initial.sandboxes[0]),
    );
    expect(view.result.current.rows).toBe(initial.sandboxes);
    expect(sandboxListReadSequence(initial)).toBeGreaterThan(sequence ?? 0);

    if (change === "warm viewer") act(() => signIn(userId));
    else {
      mountedBinding.current = source;
      view.rerender(true);
    }
    expect.soft(view.result.current.row).toBe(cached.sandboxes[0]);
    expect(view.result.current.rows).toBe(cached.sandboxes);
    expect(source.auth.listSandboxes).toHaveBeenCalledTimes(
      source === binding ? 2 : 1,
    );
    expect(client.getQueryData(warm.queryKey)).toBe(cached);
    expect(sandboxListReadSequence(cached)).toBe(sequence);
  },
);

it.each(["a batched A to B to A switch", "an activity change"])(
  "resets only affected selections after %s",
  async (change) => {
    const { binding, client, mount } = accountReader();
    signIn("user-a");
    const first = { sandboxes: [sandboxSummaryFixture({ hostId: "box" })] };
    const refreshed = structuredClone(first);
    binding.auth.listSandboxes
      .mockResolvedValueOnce({ kind: "ok", response: first })
      .mockResolvedValueOnce({ kind: "ok", response: refreshed });
    const view = mount();
    await waitFor(() =>
      expect(view.result.current.row).toBe(first.sandboxes[0]),
    );
    const own = sandboxListQueryOptions(binding.auth, "user-a", true);
    await act(async () => {
      await client.refetchQueries({ queryKey: own.queryKey, exact: true });
    });
    expect(client.getQueryData(own.queryKey)).toBe(refreshed);
    expect(view.result.current.row).toBe(first.sandboxes[0]);
    expect(view.result.current.rows).toBe(first.sandboxes);

    if (change === "an activity change") {
      view.rerender(false);
      expect(view.result.current.rows).toBe(first.sandboxes);
    } else {
      act(() => {
        signIn("user-b");
        signIn("user-a");
      });
      expect.soft(view.result.current.rows).toBe(refreshed.sandboxes);
    }
    expect(view.result.current.row).toBe(refreshed.sandboxes[0]);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  },
);

it("gives two readers one rows array per answer, keeping each row that did not change", async () => {
  const { client, binding, mount } = accountReader();
  signIn("user-a");
  const kept = sandboxSummaryFixture({ hostId: "box" });
  const moving = sandboxSummaryFixture({ id: "sbx_2", hostId: "other-box" });
  const moved = { ...moving, state: "stopped" as const };
  const first = { sandboxes: [kept, moving] };
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: first })
    .mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [structuredClone(kept), moved] },
    });
  const one = mount();
  const two = mount();
  await waitFor(() => {
    expect(one.result.current.rows).toBe(first.sandboxes);
    expect(two.result.current.rows).toBe(first.sandboxes);
  });

  const own = sandboxListQueryOptions(binding.auth, "user-a", true);
  await act(async () => {
    await client.refetchQueries({ queryKey: own.queryKey, exact: true });
  });
  await waitFor(() => {
    expect(one.result.current.rows?.[1]).toEqual(moved);
    expect(two.result.current.rows?.[1]).toEqual(moved);
  });
  expect(two.result.current.rows).toBe(one.result.current.rows);
  expect(one.result.current.rows?.[0]).toBe(kept);
});

it("starts two readers' rows fresh after a switch away and back and on another account", async () => {
  const { client, binding, mount } = accountReader();
  signIn("user-a");
  // All three answers are equal, so only object identity tells them apart.
  const first = { sandboxes: [sandboxSummaryFixture({ hostId: "box" })] };
  const refreshed = structuredClone(first);
  const other = structuredClone(first);
  binding.auth.listSandboxes
    .mockResolvedValueOnce({ kind: "ok", response: first })
    .mockResolvedValueOnce({ kind: "ok", response: refreshed })
    .mockResolvedValueOnce({ kind: "ok", response: other });
  const one = mount();
  const two = mount();
  await waitFor(() => {
    expect(one.result.current.rows).toBe(first.sandboxes);
    expect(two.result.current.rows).toBe(first.sandboxes);
  });
  const own = sandboxListQueryOptions(binding.auth, "user-a", true);
  await act(async () => {
    await client.refetchQueries({ queryKey: own.queryKey, exact: true });
  });
  expect(client.getQueryData(own.queryKey)).toBe(refreshed);

  act(() => {
    signIn("user-b");
    signIn("user-a");
  });
  expect(one.result.current.rows).toBe(refreshed.sandboxes);
  expect(two.result.current.rows).toBe(refreshed.sandboxes);

  act(() => signIn("user-b"));
  expect(one.result.current.rows).toBeUndefined();
  expect(two.result.current.rows).toBeUndefined();
  await waitFor(() => {
    expect(one.result.current.rows).toBe(other.sandboxes);
    expect(two.result.current.rows).toBe(other.sandboxes);
  });
});

/** A signed-in reader of the list; `answer` decides each read. */
function listReader(userId: string) {
  signIn(userId);
  const client = new QueryClient();
  onTestFinished(() => {
    client.clear();
    forgetListedSandboxStates();
    useAuthStore.getState().setSignedOut();
  });
  const listSandboxes = vi
    .fn<() => Promise<SandboxListFetchResult>>()
    .mockResolvedValue(listIn("awake"));
  const options = sandboxListQueryOptions({ listSandboxes }, userId, true);
  const read = () =>
    client.fetchQuery({ ...options, retry: false, staleTime: 0 });
  return { client, listSandboxes, options, read };
}

function listedStates() {
  return useListedSandboxStatesStore.getState().byHostId;
}

it("tells routing what the list said, and then what a row answer said", async () => {
  const { client, options, read } = listReader("user-a");

  await read();
  expect(listedStates()).toEqual({ box: "awake" });

  await recordSandboxRowAnswer(
    client,
    options.queryKey,
    sandboxSummaryFixture({
      hostId: "box",
      state: "suspending",
      lastTransitionAt: 1_791_000_020_000,
    }),
    () => true,
  );

  expect(listedStates()).toEqual({ box: "suspending" });
});

it.each(["network failure", "rejected value"] as const)(
  "tells routing nothing of a list that could not be read (%s)",
  async (failure) => {
    const { listSandboxes, read } = listReader("user-a");
    await read();
    if (failure === "network failure") {
      listSandboxes.mockResolvedValueOnce({
        kind: "network-error",
        detail: "offline",
      });
    } else {
      listSandboxes.mockRejectedValueOnce("offline");
    }

    await expect(read()).rejects.toThrow();

    expect(listedStates()).toBeNull();
  },
);

it("tells routing nothing of an answer for an account that is no longer signed in", async () => {
  const late = Promise.withResolvers<SandboxListFetchResult>();
  const { listSandboxes, read } = listReader("user-a");
  listSandboxes.mockReturnValueOnce(late.promise);
  const first = read();

  useAuthStore.getState().setSignedOut();
  late.resolve(listIn("awake"));

  expect(await first).toBeNull();
  expect(listedStates()).toBeNull();
});

it("leaves the next account's list told when an earlier account's read fails late", async () => {
  const late = Promise.withResolvers<SandboxListFetchResult>();
  const earlier = listReader("user-a");
  earlier.listSandboxes.mockReturnValueOnce(late.promise);
  const first = earlier.read();
  const next = listReader("user-b");
  next.listSandboxes.mockResolvedValue(listIn("stopped"));
  await next.read();

  late.reject("offline");
  await expect(first).rejects.toThrow();

  expect(listedStates()).toEqual({ box: "stopped" });
});
