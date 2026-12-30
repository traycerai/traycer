import type { ProviderPlugin } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProvidersListResponse,
  ProvidersNativeMutateResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { providerCliState } from "@/components/chat/fallback/__tests__/routing-picker-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
import { ProviderPluginsTab } from "@/components/settings/panels/provider-plugins-tab";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { useProvidersWorkspaceSelectionStore } from "@/stores/settings/providers-workspace-selection-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

const runtime = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/lib/dom/visible-interval", () => ({
  startVisibleInterval: () => () => {},
}));
vi.mock("@/lib/host", () => ({
  useHostClient: () => {
    if (runtime.client === null) throw new Error("test host client is missing");
    return runtime.client;
  },
  useHostBinding: () => ({ hostClient: runtime.client }),
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-a",
}));
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({
    folders: [],
    isLoading: false,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: [] },
    isPending: false,
  }),
}));

function plugin(name: string): ProviderPlugin {
  return {
    id: `${name}@openai`,
    name,
    version: "1.0.0",
    enabled: true,
    source: "openai",
    readOnly: false,
    description: null,
    displayName: name,
    hasIcon: false,
    hasDarkIcon: false,
  };
}

const plugins = [plugin("alpha"), plugin("beta")];
const state: ProviderCliState = {
  ...providerCliState({ providerId: "codex", profiles: [] }),
  nativeCapabilities: {
    supportedTabs: ["plugins"],
    mcp: null,
    plugins: {
      addModes: ["cli-source"],
      marketplaceBrowse: false,
      traycerSessionToolsNotice: false,
      openChatsApplyNextMessage: false,
      actionScopes: {
        list: ["global", "project"],
        add: ["global", "project"],
        remove: ["global", "project"],
        setEnabled: ["global", "project"],
      },
    },
    skills: null,
    modelProviders: null,
  },
};

describe("<ProviderPluginsTab /> overlapping switches", () => {
  beforeEach(() => {
    useProvidersWorkspaceSelectionStore.setState({ selectedByHostId: {} });
    useWorkspaceFoldersStore.setState({ byHost: {} });
  });
  afterEach(() => {
    cleanup();
    runtime.client = null;
  });

  async function switchAlpha() {
    const host = { plugins };

    const list = vi.fn(
      (): ProvidersListResponse | Promise<ProvidersListResponse> => ({
        providers: [],
        native: { ok: true, kind: "plugins", plugins: host.plugins },
      }),
    );
    const key = providersNativeQueryKeys.pluginsList("host-a", {
      providerId: "codex",
      scope: "global",
      workspaceRoot: null,
    });

    const first = Promise.withResolvers<ProvidersNativeMutateResponse>();
    const second = Promise.withResolvers<ProvidersNativeMutateResponse>();
    const mutate = vi
      .fn<() => Promise<ProvidersNativeMutateResponse>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 0 } },
    });
    const entry: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "host-a",
      label: "host-a",
    };
    const client = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (candidate) => (candidate === "host-a" ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "host-a-request",
        handlers: {
          "providers.list": list,
          "providers.nativeMutate": mutate,
        },
      }),
    });
    client.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    runtime.client = client.createRequester(entry);
    render(
      <QueryClientProvider client={queryClient}>
        <ProviderPluginsTab state={state} />
      </QueryClientProvider>,
    );
    await screen.findByText("alpha@openai");

    fireEvent.click(screen.getByRole("switch", { name: "Disable alpha" }));
    return { host, queryClient, key, list, mutate, first, second };
  }

  it.each(["idle", "reading", "refreshed"])(
    "updates a single switch with the list %s",
    async (last) => {
      const { host, queryClient, key, list, mutate, first } =
        await switchAlpha();
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
      const stale = Promise.withResolvers<ProvidersListResponse>();
      const reply = plugins.map((row) => ({
        ...row,
        enabled: row.name !== "alpha",
      }));
      host.plugins = reply;
      let read: Promise<void> | undefined;
      if (last === "reading") {
        list.mockReturnValueOnce(stale.promise);
        read = queryClient.refetchQueries({ queryKey: key, exact: true });
        await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      } else if (last === "refreshed") {
        // Another client disabled beta before the poll, after alpha's snapshot.
        host.plugins = reply.map((row) => ({ ...row, enabled: false }));
        await queryClient.refetchQueries({ queryKey: key, exact: true });
      }
      await act(async () => {
        first.resolve({
          result: { ok: true, kind: "plugins", plugins: reply },
        });
        await first.promise;
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      if (read) {
        stale.resolve({
          providers: [],
          native: { ok: true, kind: "plugins", plugins },
        });
        await read;
      }
      await screen.findByRole("switch", { name: "Enable alpha" });
      expect(queryClient.getQueryData(key)).toEqual({ plugins: host.plugins });
      expect(list).toHaveBeenCalledTimes(last === "idle" ? 1 : 3);
    },
  );

  it.each(["alpha", "beta", "refusal"])(
    "rereads both switches after the last reply is %s",
    async (last) => {
      const { host, queryClient, key, list, mutate, first, second } =
        await switchAlpha();
      fireEvent.click(screen.getByRole("switch", { name: "Disable beta" }));
      await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));

      const reads = list.mock.calls.length;
      const [slow, fast] = last === "beta" ? [second, first] : [first, second];
      const earlier = plugins.map((row) => ({
        ...row,
        enabled: row.name !== last,
      }));
      host.plugins = plugins.map((row) => ({
        ...row,
        enabled: last === "refusal" && row.name === "alpha",
      }));
      await act(async () => {
        fast.resolve({
          result: { ok: true, kind: "plugins", plugins: host.plugins },
        });
        await fast.promise;
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(1));
      const completed = last === "beta" ? "alpha" : "beta";
      const toggle = await screen.findByRole("switch", {
        name: `Enable ${completed}`,
      });
      expect(toggle.hasAttribute("disabled")).toBe(false);
      await act(async () => {
        slow.resolve({
          result:
            last === "refusal"
              ? {
                  ok: false,
                  code: "unsupported_action",
                  detail: "Switch refused",
                }
              : { ok: true, kind: "plugins", plugins: earlier },
        });
        await slow.promise;
      });

      await waitFor(() => {
        expect(queryClient.isMutating()).toBe(0);
        expect(queryClient.isFetching()).toBe(0);
        expect(queryClient.getQueryData(key)).toEqual({
          plugins: host.plugins,
        });
        expect(list).toHaveBeenCalledTimes(reads + 1);
        expect({
          switchDisabled: host.plugins.map(({ name, enabled }) =>
            screen
              .getByRole("switch", {
                name: `${enabled ? "Disable" : "Enable"} ${name}`,
              })
              .hasAttribute("disabled"),
          ),
          addDisabled: screen
            .getByRole("button", { name: "Add from source" })
            .hasAttribute("disabled"),
        }).toEqual({ switchDisabled: [false, false], addDisabled: false });
      });
    },
  );
});
