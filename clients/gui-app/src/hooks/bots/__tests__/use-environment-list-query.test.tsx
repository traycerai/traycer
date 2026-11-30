import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  createFakeEnvironmentCloudAuth,
  createFakeEnvironmentCloudTransport,
} from "../../../../__tests__/create-fake-runner-host";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useEnvironmentListQuery } from "@/hooks/bots/use-environment-list-query";

// `environment.list` is the ACCOUNT's data under a host key. An account switch
// marks host keys stale without dropping them, so an unpartitioned entry would
// be served to the next account's first render. The viewer id and the fake
// runner host's authn reads are supplied at their boundaries; the hook and
// QueryClient are real.

const viewer = vi.hoisted(() => ({ current: "" }));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => viewer.current,
}));

function listFor(label: string): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: `env-${label}`,
        ownerKind: "user",
        ownerId: label,
        roomId: `room-${label}`,
        label,
        effectiveRole: "owner",
        kind: "personal",
        hostCount: 0,
        providerHandle: null,
      },
    ],
  };
}

function createFixture() {
  let requests = 0;
  const queryClient = new QueryClient({
    // Infinity so A's entry survives the account switch: that lingering entry
    // is the hazard, and with gc the test would pass without any partition.
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: Infinity },
    },
  });
  const auth = createFakeEnvironmentCloudAuth({
    listEnvironments: async () => {
      requests += 1;
      return {
        kind: "ok",
        list: { environments: listFor(viewer.current).environments },
      };
    },
    transport: createFakeEnvironmentCloudTransport({
      environments: () => listFor(viewer.current).environments,
    }),
  });
  const binding = Object.create(null) as HostRuntimeBinding<HostRpcRegistry>;
  Object.defineProperty(binding, "auth", { value: auth });
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeContext.Provider value={binding}>
        {props.children}
      </HostRuntimeContext.Provider>
    </QueryClientProvider>
  );
  return { queryClient, Wrapper, requestCount: () => requests };
}

afterEach(() => {
  cleanup();
  viewer.current = "";
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    shareableTeams: [],
  });
});

describe("useEnvironmentListQuery - per-viewer cache partition", () => {
  it("does not serve viewer A's environments on viewer B's first render", async () => {
    const fixture = createFixture();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      shareableTeams: [],
    });
    viewer.current = "user-a";
    const first = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });
    await waitFor(() => {
      expect(first.result.current.data?.environments[0]?.label).toBe("user-a");
    });
    first.unmount();

    // What an identity transition does to host keys: stale, not dropped.
    await fixture.queryClient.invalidateQueries({
      queryKey: ["host"],
      refetchType: "none",
    });
    viewer.current = "user-b";
    const second = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });

    expect(second.result.current.data).toBeUndefined();
    await waitFor(() => {
      expect(second.result.current.data?.environments[0]?.label).toBe("user-b");
    });
  });

  it("sends no request while the viewer is unresolved", async () => {
    const fixture = createFixture();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      shareableTeams: [],
    });
    const { result } = renderHook(() => useEnvironmentListQuery(true), {
      wrapper: fixture.Wrapper,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(fixture.requestCount()).toBe(0);
    expect(result.current.data).toBeUndefined();
  });
});
