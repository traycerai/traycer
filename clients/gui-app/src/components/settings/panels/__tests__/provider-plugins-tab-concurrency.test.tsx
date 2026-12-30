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
import { ProviderPluginsTab } from "@/components/settings/panels/provider-plugins-tab";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { useProvidersWorkspaceSelectionStore } from "@/stores/settings/providers-workspace-selection-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

const runtime = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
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

  it("releases both plugin rows and Add after concurrent switches settle", async () => {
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
          "providers.list": (): ProvidersListResponse => ({
            providers: [],
            native: { ok: true, kind: "plugins", plugins },
          }),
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
    fireEvent.click(screen.getByRole("switch", { name: "Disable beta" }));
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));

    const settled = {
      result: {
        ok: true as const,
        kind: "plugins" as const,
        plugins: plugins.map((row) => ({ ...row, enabled: false })),
      },
    } satisfies ProvidersNativeMutateResponse;
    await act(async () => {
      second.resolve(settled);
      first.resolve(settled);
      await Promise.all([first.promise, second.promise]);
    });

    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
      expect(queryClient.isFetching()).toBe(0);
      expect({
        switchDisabled: ["alpha", "beta"].map((name) =>
          screen
            .getByRole("switch", { name: `Enable ${name}` })
            .hasAttribute("disabled"),
        ),
        addDisabled: screen
          .getByRole("button", { name: "Add from source" })
          .hasAttribute("disabled"),
      }).toEqual({ switchDisabled: [false, false], addDisabled: false });
    });
  });
});
