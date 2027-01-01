import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  SandboxCostFetchResult,
  SandboxCostsFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { readSandboxCostsForAccount } from "@traycer-clients/shared/host-client/sandbox-cost-list";
import type { SandboxCost } from "@traycer/protocol/host/sandbox-control";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The cost query's own poll: a failed read is retried every minute instead of
 * leaving the "Couldn't load the cost" card up until a focus event, and a
 * healthy answer that accrues nothing still does not poll.
 */

const mocks = vi.hoisted(() => ({
  getSandboxCosts: null as Mock<
    (timezone: string | null) => Promise<SandboxCostsFetchResult>
  > | null,
  auth: {
    getSandboxCosts: (_timezone: string | null) => Promise.resolve(FAILED),
    getSandboxCost:
      vi.fn<
        (sandboxId: string, timezone: string) => Promise<SandboxCostFetchResult>
      >(),
  },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    mocks.getSandboxCosts === null ? null : { auth: mocks.auth },
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/lib/usage-analytics/viewer-timezone", () => ({
  getViewerTimeZone: () => "Asia/Kolkata",
}));

import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import { useSandboxCost } from "@/hooks/sandboxes/use-sandbox-cost-query";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const FAILED: SandboxCostsFetchResult = {
  kind: "network-error",
  detail: "the request never completed (TypeError)",
};
const IDLE_COSTS = {
  sandboxes: [],
  awakeBurnMillicreditsPerHour: 0,
  todayYoursMillicredits: 0,
  todayByEnvironment: [],
};
const IDLE: SandboxCostsFetchResult = { kind: "ok", costs: IDLE_COSTS };

function wrapper(client: QueryClient | null) {
  const queryClient =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function responseWithCosts(costs: typeof IDLE_COSTS): Response {
  return new Response(JSON.stringify(costs), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function connectHttpCostFetch(serverBaseUrl: string) {
  mocks.getSandboxCosts = vi.fn((timezone: string | null) => {
    const userId =
      useAuthStore.getState().contextMetadata?.userId ?? "test-account";
    const bearerToken = `${userId}-bearer`;
    return readSandboxCostsForAccount(
      serverBaseUrl,
      null,
      {
        userId,
        bearerToken,
        isCurrent: () => {
          const session = useAuthStore.getState();
          return (
            session.status === "signed-in" &&
            (session.contextMetadata?.userId ?? null) === userId
          );
        },
      },
      timezone,
    );
  });
}

/**
 * Noon in the mocked viewer timezone. Every test starts here, so minutes of
 * advanced time cross the viewer's midnight only in a test that moves the
 * clock there itself.
 */
const LOCAL_NOON = Date.UTC(2026, 11, 27, 6, 30, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(LOCAL_NOON);
  mocks.getSandboxCosts =
    vi.fn<(timezone: string | null) => Promise<SandboxCostsFetchResult>>();
  mocks.auth.getSandboxCosts = (timezone: string | null) =>
    mocks.getSandboxCosts?.(timezone) ?? Promise.resolve(FAILED);
  useAuthStore.setState({ status: "signed-in", contextMetadata: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  mocks.getSandboxCosts = null;
});

/** A released sandbox: nothing accrues and nothing is frozen, so no poll. */
function releasedCost(todayMillicredits: number): SandboxCost {
  return {
    sandboxId: "sbx-1",
    currentRateMillicreditsPerHour: 0,
    state: "destroyed",
    frozen: false,
    charged: {
      computeMillicredits: 400,
      storageMillicredits: 0,
      sinceCreatedAt: 0,
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits,
    todayAwakeMs: null,
    history: [],
    keptFilesMillicredits: null,
  };
}

/** Thirty seconds before midnight in the mocked viewer timezone. */
const BEFORE_LOCAL_MIDNIGHT = Date.UTC(2026, 11, 27, 18, 29, 30);

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("an idle cost read across local midnight", () => {
  // Each case signs in as its own account: the answered day is remembered per
  // account for as long as `auth` lives.
  it("withholds yesterday's list while the new day's read is held, then shows it", async () => {
    vi.setSystemTime(BEFORE_LOCAL_MIDNIGHT);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "midnight-list", username: "List" },
    });
    const listOf = (todayMillicredits: number): SandboxCostsFetchResult => ({
      kind: "ok",
      costs: {
        ...IDLE_COSTS,
        sandboxes: [releasedCost(todayMillicredits)],
      },
    });
    const next = Promise.withResolvers<SandboxCostsFetchResult>();
    mocks.getSandboxCosts?.mockResolvedValueOnce(listOf(400));
    mocks.getSandboxCosts?.mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => useSandboxCosts(), {
      wrapper: wrapper(null),
    });
    const today = () => result.current.data?.sandboxes[0].todayMillicredits;

    await advance(10);
    expect(today()).toBe(400);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);

    await advance(60_000);

    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBeNull();

    next.resolve(listOf(0));
    await advance(10);

    expect(today()).toBe(0);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);
  });

  it("refreshes once for two observers of the same list", async () => {
    vi.setSystemTime(BEFORE_LOCAL_MIDNIGHT);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "midnight-pair", username: "Pair" },
    });
    const listOf = (todayMillicredits: number): SandboxCostsFetchResult => ({
      kind: "ok",
      costs: {
        ...IDLE_COSTS,
        sandboxes: [releasedCost(todayMillicredits)],
      },
    });
    const next = Promise.withResolvers<SandboxCostsFetchResult>();
    mocks.getSandboxCosts?.mockResolvedValue(listOf(0));
    mocks.getSandboxCosts?.mockResolvedValueOnce(listOf(400));
    mocks.getSandboxCosts?.mockReturnValueOnce(next.promise);
    const { result } = renderHook(
      () => [useSandboxCosts(), useSandboxCosts()],
      { wrapper: wrapper(null) },
    );
    const today = () =>
      result.current.map((query) => query.data?.sandboxes[0].todayMillicredits);

    await advance(10);
    expect(today()).toEqual([400, 400]);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);

    await advance(60_000);

    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);
    expect(result.current.map((query) => query.data)).toEqual([null, null]);

    next.resolve(listOf(0));
    await advance(10);

    expect(today()).toEqual([0, 0]);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);
  });

  it("withholds one sandbox's cost while the new day's read is held, then shows it", async () => {
    vi.setSystemTime(BEFORE_LOCAL_MIDNIGHT);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "midnight-single", username: "Single" },
    });
    const next = Promise.withResolvers<SandboxCostFetchResult>();
    mocks.auth.getSandboxCost.mockReset();
    mocks.auth.getSandboxCost.mockResolvedValueOnce({
      kind: "ok",
      cost: releasedCost(400),
    });
    mocks.auth.getSandboxCost.mockReturnValueOnce(next.promise);
    const summary = sandboxSummaryFixture({ id: "sbx-1" });
    const { result } = renderHook(() => useSandboxCost(summary, false), {
      wrapper: wrapper(null),
    });

    await advance(10);
    expect(result.current.data?.todayMillicredits).toBe(400);
    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(1);

    await advance(60_000);

    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBeNull();

    next.resolve({ kind: "ok", cost: releasedCost(0) });
    await advance(10);

    expect(result.current.data?.todayMillicredits).toBe(0);
    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(2);
  });
});

describe("a failed midnight refresh of one idle sandbox", () => {
  const failed: SandboxCostFetchResult = {
    kind: "network-error",
    detail: "boom",
  };

  /** Signs in, reads 400 before midnight, then fails the rollover read. */
  async function failAcrossMidnight(userId: string) {
    vi.setSystemTime(BEFORE_LOCAL_MIDNIGHT);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: "Retry" },
    });
    mocks.auth.getSandboxCost.mockReset();
    mocks.auth.getSandboxCost.mockResolvedValue(failed);
    mocks.auth.getSandboxCost.mockResolvedValueOnce({
      kind: "ok",
      cost: releasedCost(400),
    });
    const summary = sandboxSummaryFixture({ id: "sbx-1" });
    const { result } = renderHook(() => useSandboxCost(summary, false), {
      wrapper: wrapper(null),
    });

    await advance(10);
    expect(result.current.data?.todayMillicredits).toBe(400);
    await advance(60_000);
    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBeNull();
    return result;
  }

  it("retries a minute later and shows the new day's cost", async () => {
    const result = await failAcrossMidnight("midnight-single-retry");
    mocks.auth.getSandboxCost.mockResolvedValueOnce({
      kind: "ok",
      cost: releasedCost(0),
    });

    await advance(60_000);

    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(3);
    expect(result.current.data?.todayMillicredits).toBe(0);
  });

  it("gives up after three retries", async () => {
    const result = await failAcrossMidnight("midnight-single-retry-cap");

    await advance(60_000);
    await advance(60_000);
    await advance(60_000);
    // The read before midnight, the rollover read and its three retries.
    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(5);

    await advance(60_000);

    expect(mocks.auth.getSandboxCost).toHaveBeenCalledTimes(5);
    expect(result.current.data).toBeNull();
  });
});

describe("observers mounted at different times across local midnight", () => {
  it("roll over together on one read", async () => {
    // 23:59:10, so the two mounts are not a whole minute apart.
    vi.setSystemTime(BEFORE_LOCAL_MIDNIGHT - 20_000);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "midnight-staggered", username: "Staggered" },
    });
    const listOf = (todayMillicredits: number): SandboxCostsFetchResult => ({
      kind: "ok",
      costs: {
        ...IDLE_COSTS,
        sandboxes: [releasedCost(todayMillicredits)],
      },
    });
    const next = Promise.withResolvers<SandboxCostsFetchResult>();
    mocks.getSandboxCosts?.mockResolvedValue(listOf(0));
    mocks.getSandboxCosts?.mockResolvedValueOnce(listOf(400));
    mocks.getSandboxCosts?.mockReturnValueOnce(next.promise);
    // Fresh answers stay fresh, so the second mount reads nothing itself.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const first = renderHook(() => useSandboxCosts(), {
      wrapper: wrapper(queryClient),
    });
    await advance(10);
    await advance(30_000);
    const second = renderHook(() => useSandboxCosts(), {
      wrapper: wrapper(queryClient),
    });
    const today = () =>
      [first, second].map(
        ({ result }) => result.current.data?.sandboxes[0].todayMillicredits,
      );
    await advance(10);
    expect(today()).toEqual([400, 400]);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);

    await advance(30_000);
    next.resolve(listOf(0));
    await advance(10);
    await advance(30_000);

    expect(today()).toEqual([0, 0]);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);
  });
});

describe("the viewer's timezone on cost reads", () => {
  it("sends it with the list read", async () => {
    mocks.getSandboxCosts?.mockResolvedValue(IDLE);
    renderHook(() => useSandboxCosts(), { wrapper: wrapper(null) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mocks.getSandboxCosts?.mock.calls).toEqual([["Asia/Kolkata"]]);
  });

  it("sends it with one sandbox's read", async () => {
    mocks.auth.getSandboxCost.mockReset();
    mocks.auth.getSandboxCost.mockResolvedValue(FAILED);
    const summary = sandboxSummaryFixture({ id: "sbx-1" });
    renderHook(() => useSandboxCost(summary, false), {
      wrapper: wrapper(null),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mocks.auth.getSandboxCost.mock.calls).toEqual([
      ["sbx-1", "Asia/Kolkata"],
    ]);
  });
});

describe("useSandboxCosts after a failed first read", () => {
  it("retries the read after a minute, and a recovery shows the costs", async () => {
    mocks.getSandboxCosts?.mockResolvedValueOnce(FAILED);
    mocks.getSandboxCosts?.mockResolvedValue(IDLE);
    const { result } = renderHook(() => useSandboxCosts(), {
      wrapper: wrapper(null),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.isError).toBe(true);
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_999);
    });
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);
    expect([result.current.status, result.current.fetchStatus]).toEqual([
      "success",
      "idle",
    ]);
    expect(result.current.data).toEqual(IDLE_COSTS);
  });

  it("keeps retrying every minute while it keeps failing", async () => {
    mocks.getSandboxCosts?.mockResolvedValue(FAILED);
    renderHook(() => useSandboxCosts(), { wrapper: wrapper(null) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });

    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(4);
  });

  it("control: a healthy answer with nothing accruing is not polled", async () => {
    mocks.getSandboxCosts?.mockResolvedValue(IDLE);
    renderHook(() => useSandboxCosts(), { wrapper: wrapper(null) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });

    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);
  });

  it("holds a failed HTTP read through invalidations and focus until its minute deadline", async () => {
    const fetchMock = vi
      .fn((_input: RequestInfo | URL, _init: RequestInit | undefined) =>
        Promise.resolve(new Response("{}", { status: 503 })),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(responseWithCosts(IDLE_COSTS));
    vi.stubGlobal("fetch", fetchMock);
    connectHttpCostFetch("https://sandbox.test/failed-invalidation/");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "poll-account", username: "Poll" },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderHook(() => useSandboxCosts(), { wrapper: wrapper(queryClient) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => {
      for (let index = 0; index < 5; index += 1) {
        refreshSandboxCostQueries(
          queryClient,
          sandboxQueryKeys.costs(mocks.auth, "poll-account"),
        );
      }
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_999);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each(["fetch", "body"] as const)(
    "times out an unanswered HTTP %s at ten seconds and allows a read after the minute cooldown",
    async (unanswered) => {
      const fetchMock = vi.fn(
        (_input: RequestInfo | URL, _init: RequestInit | undefined) =>
          Promise.resolve(responseWithCosts(IDLE_COSTS)),
      );
      fetchMock.mockImplementationOnce(
        (_input: RequestInfo | URL, _init: RequestInit | undefined) => {
          if (unanswered === "fetch") {
            return new Promise<Response>(() => {});
          }
          const response = new Response("{}", { status: 200 });
          vi.spyOn(response, "text").mockReturnValue(
            new Promise<string>(() => {}),
          );
          return Promise.resolve(response);
        },
      );
      vi.stubGlobal("fetch", fetchMock);
      connectHttpCostFetch(`https://sandbox.test/timeout-${unanswered}/`);
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: {
          userId: `timeout-${unanswered}`,
          username: `Timeout ${unanswered}`,
        },
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      renderHook(() => useSandboxCosts(), {
        wrapper: wrapper(queryClient),
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const requestSignal = fetchMock.mock.calls.at(0)?.[1]?.signal;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_999);
      });
      expect(requestSignal?.aborted).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(requestSignal?.aborted).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(59_999);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    },
  );

  it("starts a new account read while the prior fetch is pending and discards its late answer", async () => {
    let finishOldResponse: ((response: Response) => void) | null = null;
    const accountBCosts = {
      ...IDLE_COSTS,
      todayYoursMillicredits: 42,
    };
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, _init: RequestInit | undefined) =>
        new Promise<Response>((resolve) => {
          finishOldResponse = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    connectHttpCostFetch("https://sandbox.test/account-switch/");
    fetchMock.mockImplementationOnce(
      (_input: RequestInfo | URL, _init: RequestInit | undefined) =>
        new Promise<Response>((resolve) => {
          finishOldResponse = resolve;
        }),
    );
    fetchMock.mockResolvedValueOnce(responseWithCosts(accountBCosts));
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "account-a", username: "Account A" },
    });
    const { result } = renderHook(() => useSandboxCosts(), {
      wrapper: wrapper(queryClient),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "account-b", username: "Account B" },
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.todayYoursMillicredits).toBe(42);

    const oldQuery = queryClient.getQueryCache().find({
      queryKey: sandboxQueryKeys.costs(mocks.auth, "account-a"),
      exact: true,
    });
    const oldReadFailed = new Promise<void>((resolve) => {
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.query === oldQuery && event.query.state.status === "error") {
          unsubscribe();
          resolve();
        }
      });
    });
    await act(async () => {
      finishOldResponse?.(responseWithCosts(IDLE_COSTS));
      await oldReadFailed;
    });
    expect(oldQuery?.state.status).toBe("error");
    expect(oldQuery?.state.data).toBeUndefined();
    expect(result.current.data?.todayYoursMillicredits).toBe(42);
  });

  it("coalesces invalidations during a pending list read into one trailing read", async () => {
    let finishSlowRead: ((result: SandboxCostsFetchResult) => void) | null =
      null;
    mocks.getSandboxCosts?.mockResolvedValueOnce(IDLE);
    mocks.getSandboxCosts?.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSlowRead = resolve;
        }),
    );
    mocks.getSandboxCosts?.mockResolvedValue(IDLE);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderHook(() => useSandboxCosts(), { wrapper: wrapper(queryClient) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(1);

    const queryKey = sandboxQueryKeys.costs(mocks.auth, null);
    act(() => {
      void queryClient.refetchQueries({ queryKey });
    });
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);

    act(() => {
      for (let index = 0; index < 5; index += 1) {
        refreshSandboxCostQueries(queryClient, queryKey);
      }
    });
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(2);

    await act(async () => {
      finishSlowRead?.(IDLE);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mocks.getSandboxCosts).toHaveBeenCalledTimes(3);
  });
});
