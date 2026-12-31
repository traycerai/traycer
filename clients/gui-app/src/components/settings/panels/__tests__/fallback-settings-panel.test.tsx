import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createDefaultFallbackPolicy,
  type FallbackPolicy,
  type ProvidersFallbackPolicyGetResponse,
} from "@traycer/protocol/host/fallback-policy";
import type { HostRpcRegistry } from "@/lib/host";
import { seededRoutingPolicy } from "@/components/settings/model-routing/routing-draft";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Settings ▸ Model routing over a computer's own policy. The scope and the
 * policy's read and write are stood in for; the page is the real one.
 */
type SetPolicy = Mock<
  (request: {
    readonly policy: FallbackPolicy;
  }) => Promise<{ readonly policy: FallbackPolicy }>
>;
type ReadPolicy = Mock<() => Promise<ProvidersFallbackPolicyGetResponse>>;

const computer = vi.hoisted(
  (): {
    data: ProvidersFallbackPolicyGetResponse | undefined;
    set: SetPolicy;
    refetch: ReadPolicy;
    forwardedRead: ProvidersFallbackPolicyGetResponse | null;
  } => ({
    data: undefined,
    set: vi.fn(),
    refetch: vi.fn(),
    forwardedRead: null,
  }),
);

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => {
    const host = hostScopeOptionFixture({ hostId: "host-a", name: "Studio" });
    return hostScopeFixture({
      hosts: [host],
      host,
      hostId: host.hostId,
      hostLabel: host.name,
      activeHost: host,
      isViewingActive: true,
      status: "following",
      client: null,
    });
  };
  return { useHostScope, usePersonalHostScope: useHostScope };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    request: (method: string, request: { readonly policy: FallbackPolicy }) =>
      method === "providers.fallbackPolicy.set"
        ? computer.set(request)
        : Promise.resolve(computer.forwardedRead),
  }),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/providers/use-fallback-policy-query", async () => {
  const { useQuery, useQueryClient } = await import("@tanstack/react-query");
  const { hostQueryKeys } = await import("@/lib/query-keys");
  const queryKey = hostQueryKeys.method<
    HostRpcRegistry,
    "providers.fallbackPolicy.get"
  >("host-a", "providers.fallbackPolicy.get", {});
  return {
    useFallbackPolicyQuery: () => {
      const queryClient = useQueryClient();
      const query = useQuery({
        queryKey,
        queryFn: () => computer.refetch(),
        initialData: computer.data,
        staleTime: Infinity,
        retry: false,
      });
      const entryHash = queryClient.defaultQueryOptions({ queryKey }).queryHash;
      return { ...query, entryHash };
    },
  };
});
vi.mock("@/hooks/providers/use-fallback-in-flight-count-query", () => ({
  useFallbackInFlightCountQuery: () => ({ data: undefined }),
  useFallbackInFlightCountQueryForClient: () => ({ data: undefined }),
}));
vi.mock("@/hooks/environment/use-settings-save", () => ({
  useSettingsSave: () => () =>
    Promise.resolve(
      computer.forwardedRead === null
        ? { kind: "send" }
        : {
            kind: "service",
            write: () =>
              Promise.resolve({ environmentId: "env-1", revision: 1 }),
          },
    ),
}));
vi.mock("@/hooks/environment/use-environment-cloud", () => ({
  useEnvironmentCloud: () => () => ({ onOriginSignIn: () => true }),
}));
vi.mock("@/hooks/host/use-requester-host-id", () => ({
  useRequesterHostId: () => "host-a",
}));
vi.mock("@/components/settings/model-routing/use-signed-in-harnesses", () => ({
  useSignedInHarnesses: () => null,
  useTurnedOffHarnesses: () => new Set(),
}));
vi.mock("@/components/settings/model-routing/use-provider-models", () => ({
  useProviderModels: () => ({
    models: [],
    accountsPending: 0,
    error: null,
    loaded: false,
    refresh: () => {},
  }),
}));

function response(
  change: Partial<ProvidersFallbackPolicyGetResponse>,
): ProvidersFallbackPolicyGetResponse {
  return {
    policy: { ...seededRoutingPolicy(), enabled: true },
    storedPolicyUnreadable: false,
    inFlightCount: 0,
    source: "own",
    ...change,
  };
}

function mount(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <FallbackSettingsPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

const master = () => screen.getByRole("switch", { name: "Model routing" });

beforeEach(() => {
  computer.forwardedRead = null;
  computer.refetch = vi.fn(() =>
    Promise.resolve(computer.data ?? response({})),
  );
  computer.set = vi.fn(() =>
    Promise.resolve({ policy: createDefaultFallbackPolicy() }),
  );
});
afterEach(cleanup);

describe("a computer's own model routing", () => {
  it("writes the whole policy to the computer on a change", async () => {
    computer.data = response({});
    mount();

    await userEvent.click(master());

    expect(computer.set).toHaveBeenCalledExactlyOnceWith({
      policy: { ...seededRoutingPolicy(), enabled: false },
    });
  });

  it("reads the computer back before saying a lost write wasn't saved", async () => {
    computer.data = response({});
    computer.set = vi.fn(() =>
      Promise.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "WebSocket closed before next frame",
          requestId: "req-set",
          method: "providers.fallbackPolicy.set",
          fatalDetails: null,
        }),
      ),
    );
    mount();

    await userEvent.click(master());

    expect(
      await screen.findByText(
        "That change wasn't saved, so the saved settings are back.",
      ),
    ).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("true");
  });

  it("reads out a team computer's routing and changes nothing", () => {
    computer.data = response({ source: "team" });
    mount();

    expect(
      screen.getByText(
        "Model routing on this computer is set for the whole team, on the team’s page.",
      ),
    ).toBeTruthy();
    expect(master()).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Add model" })).toBeNull();
  });

  it("keeps an unreadable own policy out of the editor and retries its read", async () => {
    computer.data = response({ storedPolicyUnreadable: true });
    const recovered = response({
      policy: {
        ...seededRoutingPolicy(),
        enabled: true,
        tierGroups: [
          {
            id: "Custom",
            candidates: [
              {
                harnessId: "claude",
                modelFamily: "opus",
                reasoningEffort: "high",
              },
            ],
          },
        ],
        defaultTierGroupId: "Custom",
      },
    });
    computer.refetch
      .mockRejectedValueOnce(new Error("read unavailable"))
      .mockResolvedValueOnce(recovered);
    mount();

    expect(screen.queryByRole("switch", { name: "Model routing" })).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(computer.refetch).toHaveBeenCalledExactlyOnceWith();
    expect(screen.queryByRole("switch", { name: "Model routing" })).toBeNull();
    expect(computer.set).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      (
        await screen.findByRole("switch", { name: "Model routing" })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    await userEvent.click(
      screen.getByRole("switch", { name: "Model routing" }),
    );

    expect(computer.refetch).toHaveBeenCalledTimes(2);
    expect(computer.set).toHaveBeenCalledExactlyOnceWith({
      policy: { ...recovered.policy, enabled: false },
    });
  });

  it("keeps a forwarded save unsettled when Retry reads the unchanged policy", async () => {
    const original = response({});
    computer.data = original;
    computer.forwardedRead = response({ storedPolicyUnreadable: true });
    mount();

    await userEvent.click(master());
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByText(
        "That change wasn't saved, so the saved settings are back.",
      ),
    ).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("settles a lost write only after Retry reads the sent policy", async () => {
    const original = response({});
    const sent = { ...original.policy, enabled: false };
    computer.data = original;
    computer.set = vi.fn(() =>
      Promise.reject(
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "Reply lost after the computer saved the change",
          requestId: "req-lost-set",
          method: "providers.fallbackPolicy.set",
          fatalDetails: null,
        }),
      ),
    );
    computer.refetch
      .mockResolvedValueOnce(
        response({ storedPolicyUnreadable: true, policy: sent }),
      )
      .mockResolvedValueOnce(response({ policy: sent }));
    mount();

    await userEvent.click(master());
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("false");
  });

  it("keeps an unfinished tier name through a warned reconnect read", async () => {
    const user = userEvent.setup();
    computer.data = response({});
    computer.refetch
      .mockResolvedValueOnce(response({ storedPolicyUnreadable: true }))
      .mockResolvedValueOnce(response({}));
    const queryClient = mount();

    await user.click(screen.getByRole("button", { name: "New tier" }));
    const name = screen.getByRole("textbox", { name: "Tier name" });
    await user.type(name, "Docs");
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("textbox", { name: "Tier name" }),
    ).toHaveProperty("value", "Docs");
    expect(computer.set).not.toHaveBeenCalled();
  });

  it("shows forwarded team routing read-only without reporting a save", async () => {
    computer.data = response({});
    computer.forwardedRead = response({ source: "team" });
    mount();

    await userEvent.click(master());

    expect(
      await screen.findByText(
        "Model routing on this computer is set for the whole team, on the team’s page.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(master()).toHaveProperty("disabled", true);
  });
});
