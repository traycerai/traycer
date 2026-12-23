import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  type QueryKeyHashFunction,
} from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { RefreshIconButton } from "@/components/refresh-icon-button";
import {
  useHostPickerRefresh,
  useSandboxListRefresh,
  type StatusRefresh,
} from "@/hooks/host/use-host-status-refresh";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import {
  useSandboxList,
  useSandboxListAnswerWhile,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const VIEWER = "viewer";
const sources = vi.hoisted<{ binding: unknown }>(() => ({ binding: null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));

const EMPTY_REGISTRY: HostListResponse = { hosts: [] };
const EMPTY_LIST: SandboxListFetchResult = {
  kind: "ok",
  response: { sandboxes: [] },
};

/** A directory whose manual refresh is held until the test lets it finish. */
function heldDirectory() {
  const listeners = new Set<(refreshing: boolean) => void>();
  let release: (() => void) | null = null;
  let inFlight = false;
  return {
    refresh: vi.fn(() => {
      inFlight = true;
      for (const listener of listeners) listener(true);
      return new Promise<readonly never[]>((resolve) => {
        release = () => {
          inFlight = false;
          for (const listener of listeners) listener(false);
          resolve([]);
        };
      });
    }),
    isRefreshing: () => inFlight,
    onRefreshStateChange: (listener: (refreshing: boolean) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    finish: () => release?.(),
  };
}

function setup(queryKeyHashFn: QueryKeyHashFunction<QueryKey> | undefined) {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  const fake: FakeSandboxBinding = createFakeSandboxBinding();
  const fetchRegisteredHosts = vi.fn<
    (era: AuthEra) => Promise<HostListResponse>
  >(() => Promise.resolve(EMPTY_REGISTRY));
  fake.auth.listSandboxes.mockResolvedValue(EMPTY_LIST);
  const directory = heldDirectory();
  const binding = {
    ...fake,
    auth: {
      ...fake.auth,
      currentAuthEra: (): AuthEra => ({
        identity: VIEWER,
        credentialGeneration: 1,
      }),
      fetchRegisteredHosts,
    },
    directory,
  };
  sources.binding = binding;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, retry: false, queryKeyHashFn },
    },
  });
  return { binding, directory, fetchRegisteredHosts, queryClient };
}

function Picker(): ReactNode {
  useRegisteredHosts();
  useSandboxList();
  const refresh = useHostPickerRefresh();
  return refresh === undefined ? null : (
    <RefreshIconButton
      label="Refresh hosts"
      onRefresh={refresh.onRefresh}
      refreshing={refresh.refreshing}
    />
  );
}

function Page(): ReactNode {
  useSandboxList();
  const refresh = useSandboxListRefresh();
  return refresh === undefined ? null : (
    <RefreshIconButton
      label="Refresh sandboxes"
      onRefresh={refresh.onRefresh}
      refreshing={refresh.refreshing}
    />
  );
}

afterEach(() => {
  cleanup();
  sources.binding = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the host status refresh button", () => {
  it("re-reads the directory, the registered hosts and the sandbox list once, and spins until all three finish", async () => {
    const { binding, directory, fetchRegisteredHosts, queryClient } =
      setup(undefined);
    render(
      <QueryClientProvider client={queryClient}>
        <Picker />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Refresh hosts",
    });
    await vi.waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);

    const registered = Promise.withResolvers<HostListResponse>();
    const list = Promise.withResolvers<SandboxListFetchResult>();
    fetchRegisteredHosts.mockReturnValueOnce(registered.promise);
    binding.auth.listSandboxes.mockReturnValueOnce(list.promise);
    act(() => button.click());
    await vi.waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    });
    expect(directory.refresh).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      registered.resolve(EMPTY_REGISTRY);
      list.resolve(EMPTY_LIST);
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    act(() => directory.finish());
    await vi.waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("sends each read once for two clicks in the same frame", async () => {
    const { binding, directory, fetchRegisteredHosts, queryClient } =
      setup(undefined);
    render(
      <QueryClientProvider client={queryClient}>
        <Picker />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Refresh hosts",
    });
    await vi.waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() =>
      expect(
        queryClient.getQueryState(sandboxQueryKeys.list(binding.auth, VIEWER))
          ?.fetchStatus,
      ).toBe("idle"),
    );
    act(() => {
      button.click();
      button.click();
    });
    await vi.waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    });
    expect(directory.refresh).toHaveBeenCalledTimes(1);
    act(() => directory.finish());
  });

  it("does not cancel a read already in flight when it refreshes", async () => {
    const { binding, directory, fetchRegisteredHosts, queryClient } =
      setup(undefined);
    const inFlight = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(inFlight.promise);
    let handle: StatusRefresh | undefined;
    function PickerWithHandle(): ReactNode {
      useRegisteredHosts();
      useSandboxList();
      const refresh = useHostPickerRefresh();
      useEffect(() => {
        handle = refresh;
      }, [refresh]);
      return refresh === undefined ? null : (
        <RefreshIconButton
          label="Refresh hosts"
          onRefresh={refresh.onRefresh}
          refreshing={refresh.refreshing}
        />
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <PickerWithHandle />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Refresh hosts",
    });
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    await vi.waitFor(() =>
      expect(
        queryClient.getQueryState(
          authQueryKeys.registeredHosts(binding.auth, VIEWER),
        )?.fetchStatus,
      ).toBe("idle"),
    );
    expect((button as HTMLButtonElement).disabled).toBe(true);
    if (handle === undefined)
      throw new Error("Picker refresh handle did not mount");
    const refreshDone = handle.onRefresh();
    await vi.waitFor(() => {
      expect(directory.refresh).toHaveBeenCalledTimes(1);
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
    });
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    act(() => {
      inFlight.resolve(EMPTY_LIST);
      directory.finish();
    });
    await act(() => refreshDone);
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
  });

  it("re-reads only the sandbox list on the Sandboxes page", async () => {
    const { binding, directory, fetchRegisteredHosts, queryClient } =
      setup(undefined);
    render(
      <QueryClientProvider client={queryClient}>
        <Page />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Refresh sandboxes",
    });
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    // The call precedes its answer, and a press on the disabled button is lost.
    await vi.waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    const list = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(list.promise);
    act(() => button.click());
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    expect((button as HTMLButtonElement).disabled).toBe(true);
    act(() => list.resolve(EMPTY_LIST));
    await vi.waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    expect(directory.refresh).not.toHaveBeenCalled();
    expect(fetchRegisteredHosts).not.toHaveBeenCalled();
  });
});

describe("the directory's liveness tick", () => {
  it("still invalidates both lists through the registered-hosts family", async () => {
    const { binding, fetchRegisteredHosts, queryClient } = setup(undefined);
    render(
      <QueryClientProvider client={queryClient}>
        <Picker />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(1);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() => {
      expect(
        queryClient.getQueryState(
          authQueryKeys.registeredHosts(binding.auth, VIEWER),
        )?.dataUpdateCount,
      ).toBe(1);
      expect(
        queryClient.getQueryState(sandboxQueryKeys.list(binding.auth, VIEWER))
          ?.dataUpdateCount,
      ).toBe(1);
    });
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      }),
    );
    await vi.waitFor(() => {
      expect(fetchRegisteredHosts).toHaveBeenCalledTimes(2);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    });
    expect(
      queryClient.getQueryState(
        authQueryKeys.registeredHosts(binding.auth, VIEWER),
      )?.dataUpdateCount,
    ).toBe(2);
    expect(
      queryClient.getQueryState(sandboxQueryKeys.list(binding.auth, VIEWER))
        ?.dataUpdateCount,
    ).toBe(2);
  });
});

it("queues no work for an unavailable row on an unrelated cache update", async () => {
  const { binding, queryClient } = setup(undefined);
  const other = ["unrelated", "poll"];
  queryClient.setQueryData(other, 1);
  const { result } = renderHook(() => useSandboxListAnswerWhile(true), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    act(() => {
      queryClient.setQueryData(other, 2);
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }

  await act(async () => {
    queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, VIEWER), {
      sandboxes: [],
    });
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  expect(result.current).toEqual({ sandboxes: [] });
});

describe("the Sandboxes refresh spinner", () => {
  it("costs one lookup per cache event, however many queries are cached", async () => {
    let listKeyHashes = 0;
    const { binding, queryClient } = setup((queryKey) => {
      if (queryKey[0] === sandboxQueryKeys.list(binding.auth, VIEWER)[0]) {
        listKeyHashes += 1;
      }
      return hashAppQueryKey(queryKey);
    });
    render(
      <QueryClientProvider client={queryClient}>
        <Page />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Refresh sandboxes" });
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    const QUERIES = 200;
    const EVENTS = 50;
    act(() => {
      for (let index = 0; index < QUERIES; index += 1) {
        queryClient.setQueryData(["unrelated", index], index);
      }
    });
    listKeyHashes = 0;
    // Let each write reach subscribers before measuring the next one.
    for (let index = 0; index < EVENTS; index += 1) {
      await act(async () => {
        queryClient.setQueryData(["unrelated", index], -index);
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
    }
    expect(listKeyHashes).toBeLessThan(EVENTS * 10);
  });

  it("spins while the list read is in flight and not for another query that shares its prefix", async () => {
    const { binding, queryClient } = setup(undefined);
    render(
      <QueryClientProvider client={queryClient}>
        <Page />
      </QueryClientProvider>,
    );
    const button = (await screen.findByRole("button", {
      name: "Refresh sandboxes",
    })) as HTMLButtonElement;
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(1),
    );
    await vi.waitFor(() => expect(button.disabled).toBe(false));

    const other = Promise.withResolvers<number>();
    act(() => {
      void queryClient.fetchQuery({
        queryKey: sandboxQueryKeys.list(binding.auth, "other"),
        queryFn: () => other.promise,
      });
    });
    await vi.waitFor(() =>
      expect(
        queryClient.isFetching({
          queryKey: sandboxQueryKeys.list(binding.auth, "other"),
          exact: true,
        }),
      ).toBe(1),
    );
    expect(button.disabled).toBe(false);
    await act(async () => {
      other.resolve(1);
      await other.promise;
    });

    const list = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(list.promise);
    act(() => {
      void queryClient.refetchQueries({
        queryKey: sandboxQueryKeys.list(binding.auth, VIEWER),
        exact: true,
      });
    });
    await vi.waitFor(() => expect(button.disabled).toBe(true));
    await act(async () => {
      list.resolve(EMPTY_LIST);
      await list.promise;
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });

  it("is busy during the first read, enabled after a failed read, and reads again on a press after the failure", async () => {
    const { binding, queryClient } = setup(undefined);
    const first = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(first.promise);
    render(
      <QueryClientProvider client={queryClient}>
        <Page />
      </QueryClientProvider>,
    );
    const button = (await screen.findByRole("button", {
      name: "Refresh sandboxes",
    })) as HTMLButtonElement;
    await vi.waitFor(() => expect(button.disabled).toBe(true));
    await act(async () => {
      first.resolve(EMPTY_LIST);
      await first.promise;
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));

    const failing = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(failing.promise);
    act(() => button.click());
    await vi.waitFor(() => expect(button.disabled).toBe(true));
    await act(async () => {
      failing.resolve({ kind: "network-error", detail: "no route" });
      await failing.promise;
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(
      queryClient.getQueryState(sandboxQueryKeys.list(binding.auth, VIEWER))
        ?.status,
    ).toBe("error");

    const again = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(again.promise);
    const calls = binding.auth.listSandboxes.mock.calls.length;
    act(() => button.click());
    await vi.waitFor(() =>
      expect(binding.auth.listSandboxes.mock.calls.length).toBe(calls + 1),
    );
    expect(button.disabled).toBe(true);
    await act(async () => {
      again.resolve(EMPTY_LIST);
      await again.promise;
    });
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });
});
