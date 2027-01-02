// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { RemoveHostFetchResult } from "@traycer-clients/shared/auth/remove-host";
import type { FleetRefreshOutcome } from "@traycer-clients/shared/platform/runner-host";
import type { DeregisterHostFetchResult } from "@traycer-clients/shared/host-client/host-deregister-fetcher";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import type { AuthService } from "@/lib/auth/auth-service";
import type { HostDirectoryService } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";

const deregisterHostFromAccount =
  vi.fn<(hostId: string) => Promise<DeregisterHostFetchResult>>();
const removeHostForGood =
  vi.fn<(hostId: string) => Promise<RemoveHostFetchResult>>();
const refresh = vi.fn<() => Promise<readonly []>>();
const fetchRegisteredHosts = vi.fn<AuthService["fetchRegisteredHosts"]>();
const currentAuthEra = vi.fn<AuthService["currentAuthEra"]>();
const chosenSignIn = vi.fn<AuthService["chosenSignIn"]>();
const signInCurrent = vi.fn<AuthService["signInCurrent"]>();

// F6: the shell capability the success path announces a membership change on.
// Deliberately reached off the runner host, NOT the selection-authority
// client - announcing "your copy is stale" must not widen the selection write
// path this change narrowed.
const refreshHostFleet = vi.fn<() => Promise<FleetRefreshOutcome>>();

const auth = {
  deregisterHostFromAccount,
  removeHostForGood,
  fetchRegisteredHosts,
  currentAuthEra,
  chosenSignIn,
  signInCurrent,
} as Pick<
  AuthService,
  | "deregisterHostFromAccount"
  | "removeHostForGood"
  | "fetchRegisteredHosts"
  | "currentAuthEra"
  | "chosenSignIn"
  | "signInCurrent"
>;
const directory = { refresh } as Pick<HostDirectoryService, "refresh">;

// Mutable so one test can prove the mutation uses its ARM-TIME capture rather
// than whatever the binding became while the request was in flight.
const bindingRef: { value: unknown } = { value: { auth, directory } };

vi.mock("@/lib/host", () => ({
  useHostBinding: () => bindingRef.value,
}));

// A press takes its sign-in through this module, not the barrel above.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bindingRef.value,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet }),
}));

import {
  useDeregisterHostFromAccount,
  useRemoveHostForGood,
} from "@/hooks/auth/use-deregister-host-mutation";

function wrapperFor(queryClient: QueryClient) {
  return ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

/** The reads a removal has to bring up to date, seeded as already read. */
function seededReads() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const keys = {
    registry: authQueryKeys.registeredHosts(auth, null),
    claim: authQueryKeys.claimPlacement(auth, null, "host-b"),
    status: ["host", "host-b", "environment.status", {}] as const,
    list: [
      "host",
      "cloud",
      "environment.host.list",
      { environmentId: "team-1" },
    ] as const,
  };
  queryClient.setQueryData(keys.registry, ["host-b"]);
  queryClient.setQueryData(keys.claim, { placed: true });
  queryClient.setQueryData(keys.status, { status: "held" });
  queryClient.setQueryData(keys.list, { hosts: [] });
  return { queryClient, keys };
}

beforeEach(() => {
  chosenSignIn.mockReset();
  chosenSignIn.mockReturnValue({
    identityGeneration: 1,
    accountGeneration: 1,
    sessionFamily: null,
    userId: "user-a",
  });
  signInCurrent.mockReset();
  signInCurrent.mockReturnValue(true);
});

describe("useDeregisterHostFromAccount", () => {
  beforeEach(() => {
    deregisterHostFromAccount.mockReset();
    refresh.mockReset();
    refresh.mockResolvedValue([]);
    refreshHostFleet.mockReset();
    refreshHostFleet.mockResolvedValue({ kind: "published" });
    bindingRef.value = { auth, directory };
  });

  afterEach(() => {
    cleanup();
  });

  /**
   * The settings host list is a UNION of the registry query and the runtime
   * directory's own cached entries (`buildHostScopeOptions`). Invalidating only
   * the registry leaves the removed host on screen as a directory-only row
   * until the directory's ~15s poll - a row that outlives the success toast
   * reads as a removal that did not happen.
   */
  it("refreshes the runtime directory as well as the registry query", async () => {
    deregisterHostFromAccount.mockResolvedValue({ kind: "ok" });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(
      () => useDeregisterHostFromAccount("host-b"),
      { wrapper: wrapperFor(queryClient) },
    );
    result.current.mutate();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: authQueryKeys.registeredHosts(auth as AuthService, null),
    });
  });

  it("refreshes the caches it armed against, not the ones the binding moved to", async () => {
    const otherRefresh = vi.fn<() => Promise<readonly []>>();
    otherRefresh.mockResolvedValue([]);
    let release = (): void => undefined;
    deregisterHostFromAccount.mockImplementation(
      async (): Promise<DeregisterHostFetchResult> => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { kind: "ok" };
      },
    );
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { result } = renderHook(
      () => useDeregisterHostFromAccount("host-b"),
      { wrapper: wrapperFor(queryClient) },
    );
    result.current.mutate();
    await waitFor(() => expect(result.current.isPending).toBe(true));

    // The scope moves while the removal is in flight.
    bindingRef.value = { auth, directory: { refresh: otherRefresh } };
    release();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(otherRefresh).not.toHaveBeenCalled();
  });

  /**
   * A 404 means the host is already off the account - the user's intent holds,
   * so it resolves rather than throwing, and the caches still have to catch up.
   */
  it("treats an already-removed host as success and still refreshes", async () => {
    deregisterHostFromAccount.mockResolvedValue({ kind: "not-found" });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { result } = renderHook(
      () => useDeregisterHostFromAccount("host-b"),
      { wrapper: wrapperFor(queryClient) },
    );
    result.current.mutate();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  /**
   * F6. Renderer-only refreshes leave the selection authority's fleet - which
   * lives in the desktop main process - holding a host the account no longer
   * has, so derivation can name a machine that is gone. The call is result-free
   * and idempotent by contract, so the pin is simply that it happens.
   */
  it("tells the shell its fleet is stale after a successful removal", async () => {
    deregisterHostFromAccount.mockResolvedValue({ kind: "ok" });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { result } = renderHook(
      () => useDeregisterHostFromAccount("host-b"),
      { wrapper: wrapperFor(queryClient) },
    );
    result.current.mutate();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(refreshHostFleet).toHaveBeenCalledTimes(1);
  });

  // Nothing was removed, so main's copy is not stale. Announcing anyway would
  // be a refetch that asserts a change that never happened.
  it("does not announce a fleet change when the removal is refused", async () => {
    deregisterHostFromAccount.mockResolvedValue({ kind: "revoked" });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    const { result } = renderHook(
      () => useDeregisterHostFromAccount("host-b"),
      { wrapper: wrapperFor(queryClient) },
    );
    result.current.mutate();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(refreshHostFleet).not.toHaveBeenCalled();
  });

  it("keeps the registry and fleet unchanged while refreshing placement on refusal", async () => {
    deregisterHostFromAccount.mockResolvedValue({ kind: "revoked" });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const registryKey = authQueryKeys.registeredHosts(auth, null);
    const statusKey = ["host", "host-b", "environment.status", {}] as const;
    const otherStatusKey = [
      "host",
      "host-c",
      "environment.status",
      {},
    ] as const;
    const listKey = [
      "host",
      "cloud",
      "environment.host.list",
      { environmentId: "team-1" },
    ] as const;
    queryClient.setQueryData(registryKey, ["host-b"]);
    queryClient.setQueryData(statusKey, { status: "held" });
    queryClient.setQueryData(otherStatusKey, { status: "held" });
    queryClient.setQueryData(listKey, { hosts: [] });

    const { result } = renderHook(
      () => useDeregisterHostFromAccount("host-b"),
      { wrapper: wrapperFor(queryClient) },
    );
    result.current.mutate();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(refresh).not.toHaveBeenCalled();
    expect(refreshHostFleet).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(registryKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(otherStatusKey)?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
  });
});

describe("useRemoveHostForGood", () => {
  beforeEach(() => {
    removeHostForGood.mockReset();
    refresh.mockReset();
    refresh.mockResolvedValue([]);
    refreshHostFleet.mockReset();
    refreshHostFleet.mockResolvedValue({ kind: "published" });
    bindingRef.value = { auth, directory };
  });

  afterEach(() => {
    cleanup();
  });

  it("removes this host and refreshes what the account removal refreshes", async () => {
    removeHostForGood.mockResolvedValue({ kind: "ok" });
    const { queryClient, keys } = seededReads();

    const { result } = renderHook(() => useRemoveHostForGood("host-b"), {
      wrapper: wrapperFor(queryClient),
    });
    result.current.mutate();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(removeHostForGood).toHaveBeenCalledExactlyOnceWith("host-b");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refreshHostFleet).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(keys.claim)).toBeUndefined();
    await waitFor(() => {
      expect(queryClient.getQueryState(keys.registry)?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(keys.status)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(keys.list)?.isInvalidated).toBe(true);
    });
  });

  it.each([
    {
      kind: "not-found",
      says: "Nothing was removed. This computer isn't in your own account.",
    },
    {
      kind: "sandbox",
      says: "Nothing was removed. This is a sandbox: destroy it instead.",
    },
    { kind: "unauthorized", says: "Sign in again to try that." },
  ] as const)(
    "says what a $kind answer means and takes nothing away",
    async ({ kind, says }) => {
      removeHostForGood.mockResolvedValue({ kind });
      const toastError = vi.spyOn(toast, "error");
      onTestFinished(() => toastError.mockRestore());
      const { queryClient, keys } = seededReads();

      const { result } = renderHook(() => useRemoveHostForGood("host-b"), {
        wrapper: wrapperFor(queryClient),
      });
      result.current.mutate();

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't remove this host.",
        expect.objectContaining({ description: says }),
      );
      expect(refresh).not.toHaveBeenCalled();
      expect(refreshHostFleet).not.toHaveBeenCalled();
      expect(queryClient.getQueryData(keys.claim)).toEqual({ placed: true });
      expect(queryClient.getQueryState(keys.registry)?.isInvalidated).toBe(
        false,
      );
    },
  );
});

const stillThere: RegisteredHostList = {
  hosts: [{ ...HOST_LIST_ITEM_GOLDEN_FIXTURE, hostId: "host-b" }],
};
const gone: RegisteredHostList = {
  hosts: [{ ...HOST_LIST_ITEM_GOLDEN_FIXTURE, hostId: "host-c" }],
};

function resetLostRemoval() {
  deregisterHostFromAccount.mockReset();
  removeHostForGood.mockReset();
  fetchRegisteredHosts.mockReset();
  currentAuthEra.mockReset();
  currentAuthEra.mockReturnValue({
    identity: "user-a",
    credentialGeneration: 1,
  });
  refresh.mockReset();
  refresh.mockResolvedValue([]);
  refreshHostFleet.mockReset();
  refreshHostFleet.mockResolvedValue({ kind: "published" });
  bindingRef.value = { auth, directory };
}

async function runRemoval(useRemoval: typeof useRemoveHostForGood) {
  const toastError = vi.spyOn(toast, "error");
  onTestFinished(() => toastError.mockRestore());
  const reads = seededReads();
  const { result } = renderHook(() => useRemoval("host-b"), {
    wrapper: wrapperFor(reads.queryClient),
  });
  result.current.mutate();
  await waitFor(() => expect(result.current.isIdle).toBe(false));
  await waitFor(() => expect(result.current.isPending).toBe(false));
  return { ...reads, result, toastError };
}

describe.each([
  {
    removal: "Remove from account",
    useRemoval: useDeregisterHostFromAccount,
    loseTheAnswer: () =>
      deregisterHostFromAccount.mockResolvedValue({ kind: "network-error" }),
    send: deregisterHostFromAccount,
    sendsWhenGone: 1,
  },
  {
    removal: "Remove for good",
    useRemoval: useRemoveHostForGood,
    // Once it is off the list it is sent again, and that one is answered.
    loseTheAnswer: () =>
      removeHostForGood
        .mockResolvedValueOnce({ kind: "network-error" })
        .mockResolvedValue({ kind: "ok" }),
    send: removeHostForGood,
    sendsWhenGone: 2,
  },
])(
  "$removal whose answer was lost",
  ({ useRemoval, loseTheAnswer, send, sendsWhenGone }) => {
    beforeEach(() => {
      resetLostRemoval();
      loseTheAnswer();
    });

    afterEach(() => {
      cleanup();
    });

    it.each([
      { title: "the list no longer has the host", reads: [gone] },
      {
        title: "only a list read that joined an older one still has it",
        reads: [stillThere, gone],
      },
    ])("is a removal when $title", async ({ reads }) => {
      for (const list of reads)
        fetchRegisteredHosts.mockResolvedValueOnce(list);

      const { result, queryClient, keys, toastError } =
        await runRemoval(useRemoval);

      expect(result.current.isSuccess).toBe(true);
      expect(send).toHaveBeenCalledTimes(sendsWhenGone);
      expect(toastError).not.toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(refreshHostFleet).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(keys.claim)).toBeUndefined();
      await waitFor(() => {
        expect(queryClient.getQueryState(keys.registry)?.isInvalidated).toBe(
          true,
        );
        expect(queryClient.getQueryState(keys.status)?.isInvalidated).toBe(
          true,
        );
        expect(queryClient.getQueryState(keys.list)?.isInvalidated).toBe(true);
      });
    });

    it("is a failure when the account still lists the host", async () => {
      fetchRegisteredHosts.mockResolvedValue(stillThere);

      const { result, toastError } = await runRemoval(useRemoval);

      expect(result.current.isError).toBe(true);
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't remove this host.",
        expect.objectContaining({
          description: "It's still in your account. Try again.",
        }),
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(refreshHostFleet).not.toHaveBeenCalled();
    });

    it.each([
      {
        title: "answers nothing",
        answer: () => fetchRegisteredHosts.mockResolvedValue(null),
      },
      {
        title: "fails",
        answer: () =>
          fetchRegisteredHosts.mockRejectedValue(new Error("fetch failed")),
      },
    ])(
      "is unconfirmed, not refused, when the list read $title",
      async ({ answer }) => {
        answer();

        const { result, toastError } = await runRemoval(useRemoval);

        expect(result.current.isError).toBe(true);
        expect(toastError).toHaveBeenCalledExactlyOnceWith(
          "Couldn't confirm that this host was removed.",
          expect.objectContaining({
            description:
              "Check whether it's still in Hosts before you try again.",
          }),
        );
        expect(send).toHaveBeenCalledTimes(1);
        expect(refreshHostFleet).not.toHaveBeenCalled();
      },
    );
  },
);

describe("Remove for good, sent again after a lost answer", () => {
  beforeEach(() => {
    resetLostRemoval();
    fetchRegisteredHosts.mockResolvedValue(gone);
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    { title: "is lost too", kind: "network-error" },
    { title: "finds no host of theirs", kind: "not-found" },
  ] as const)(
    "is unconfirmed when the second answer $title",
    async ({ kind }) => {
      removeHostForGood
        .mockResolvedValueOnce({ kind: "network-error" })
        .mockResolvedValue({ kind });

      const { result, queryClient, keys, toastError } =
        await runRemoval(useRemoveHostForGood);

      expect(result.current.isError).toBe(true);
      // Hosts must not go on showing what the toast says is gone.
      expect(refresh).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(queryClient.getQueryState(keys.registry)?.isInvalidated).toBe(
          true,
        ),
      );
      expect(removeHostForGood).toHaveBeenCalledTimes(2);
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't confirm that this host was removed.",
        expect.objectContaining({
          description:
            "It's no longer in your account, but signing in on it may bring it back.",
        }),
      );
      expect(refreshHostFleet).not.toHaveBeenCalled();
    },
  );

  it("is not sent once the sign-in of the press has ended", async () => {
    removeHostForGood.mockResolvedValue({ kind: "network-error" });
    fetchRegisteredHosts.mockImplementation(() => {
      signInCurrent.mockReturnValue(false);
      return Promise.resolve(gone);
    });

    const { result, toastError } = await runRemoval(useRemoveHostForGood);

    expect(result.current.isError).toBe(true);
    expect(removeHostForGood).toHaveBeenCalledTimes(1);
    // A press whose sign-in ended is told the title alone.
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't confirm that this host was removed.",
    );
  });
});
