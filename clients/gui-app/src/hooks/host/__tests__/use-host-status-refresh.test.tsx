import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";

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

function setup() {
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
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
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
    const { binding, directory, fetchRegisteredHosts, queryClient } = setup();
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
    const { binding, directory, fetchRegisteredHosts, queryClient } = setup();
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
    const { binding, directory, fetchRegisteredHosts, queryClient } = setup();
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
    const { binding, directory, fetchRegisteredHosts, queryClient } = setup();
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
    const { binding, fetchRegisteredHosts, queryClient } = setup();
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
