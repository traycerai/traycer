import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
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

const computer = vi.hoisted(
  (): {
    data: ProvidersFallbackPolicyGetResponse | undefined;
    set: SetPolicy;
  } => ({ data: undefined, set: vi.fn() }),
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
  useHostClient: () => ({}),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/providers/use-fallback-policy-query", () => ({
  useFallbackPolicyQuery: () => ({
    isError: false,
    data: computer.data,
    refetch: () => Promise.resolve({ isSuccess: true, data: computer.data }),
  }),
}));
vi.mock("@/hooks/providers/use-fallback-in-flight-count-query", () => ({
  useFallbackInFlightCountQuery: () => ({ data: undefined }),
  useFallbackInFlightCountQueryForClient: () => ({ data: undefined }),
}));
vi.mock("@/hooks/providers/use-fallback-policy-set-mutation", () => ({
  useFallbackPolicySetMutation: () => ({ mutateAsync: computer.set }),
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

function mount(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <FallbackSettingsPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const master = () => screen.getByRole("switch", { name: "Model routing" });

beforeEach(() => {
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

  it("says when the saved routing couldn't be read, and lets a change replace it", () => {
    computer.data = response({ storedPolicyUnreadable: true });
    mount();

    expect(screen.getByRole("alert").textContent).toContain(
      "Your saved routing couldn’t be read",
    );
    expect(master()).toHaveProperty("disabled", false);
  });
});
