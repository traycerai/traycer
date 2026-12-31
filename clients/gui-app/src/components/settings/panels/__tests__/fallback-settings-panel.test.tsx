import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import {
  HostRpcError,
  RetryableTransportError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  FallbackPolicy,
  ProvidersFallbackPolicyGetResponse,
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
    forwardedRead:
      | ProvidersFallbackPolicyGetResponse
      | Promise<ProvidersFallbackPolicyGetResponse>
      | null;
  } => ({
    data: undefined,
    set: vi.fn(),
    refetch: vi.fn(),
    forwardedRead: null,
  }),
);
const viewer = vi.hoisted((): { id: string } => ({ id: "viewer-initial" }));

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
        : Promise.resolve(computer.forwardedRead ?? response({})),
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
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => viewer.id,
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
let viewerNumber = 0;

async function queueUnrelatedEditAndSettle(): Promise<void> {
  expect(
    screen.queryByText(
      "That change wasn't saved, so the saved settings are back.",
    ),
  ).toBeNull();
  expect(screen.getByText("Check saved settings")).toBeTruthy();
  expect(master().getAttribute("aria-checked")).toBe("false");
  computer.forwardedRead = null;
  const held = Promise.withResolvers<{ readonly policy: FallbackPolicy }>();
  computer.set.mockReturnValueOnce(held.promise);
  await userEvent.click(screen.getByRole("tab", { name: "When to switch" }));
  await userEvent.click(
    screen.getByRole("switch", { name: "Wait for the limit to reset" }),
  );
  await waitFor(() => expect(computer.set).toHaveBeenCalledOnce());
  const latest = computer.set.mock.calls[0][0].policy;
  expect(latest.enabled).toBe(false);
  expect(latest.ladder).not.toContain("wait");
  await act(async () => {
    held.resolve({ policy: latest });
    await held.promise;
  });
  expect(await screen.findByText("Saved")).toBeTruthy();
  expect(screen.queryByText("Check saved settings")).toBeNull();
  expect(master().getAttribute("aria-checked")).toBe("false");
}

beforeEach(() => {
  viewer.id = `viewer-${String(++viewerNumber)}`;
  computer.forwardedRead = null;
  computer.refetch = vi.fn(() =>
    Promise.resolve(computer.data ?? response({})),
  );
  computer.set = vi.fn((request: { readonly policy: FallbackPolicy }) =>
    Promise.resolve(request),
  );
});
afterEach(cleanup);

describe("a computer's own model routing", () => {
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

  it("writes the whole policy to the computer on a change", async () => {
    computer.data = response({});
    mount();
    expect(computer.refetch).not.toHaveBeenCalled();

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

  it("keeps a warned service save pending through an unrelated edit until the computer catches up", async () => {
    const original = response({});
    computer.data = original;
    computer.forwardedRead = response({ storedPolicyUnreadable: true });
    computer.refetch.mockResolvedValueOnce(original);
    mount();

    await userEvent.click(master());
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Check saved settings")).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("Saved")).toBeNull();

    await queueUnrelatedEditAndSettle();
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

  it("settles a held save before choosing the policy for the next edit", async () => {
    for (const outcome of ["saved", "refused"] as const) {
      viewer.id = `deferred-${outcome}`;
      const original = response({});
      const recovered = response({
        policy: {
          ...seededRoutingPolicy(),
          enabled: true,
          tierGroups: [
            {
              id: "Docs",
              candidates: [
                {
                  harnessId: "claude",
                  modelFamily: "opus",
                  reasoningEffort: "high",
                },
              ],
            },
          ],
          defaultTierGroupId: "Docs",
        },
      });
      const held = Promise.withResolvers<{ readonly policy: FallbackPolicy }>();
      computer.data = original;
      computer.set.mockClear().mockReturnValueOnce(held.promise);
      computer.refetch
        .mockResolvedValueOnce(response({ storedPolicyUnreadable: true }))
        .mockResolvedValueOnce(recovered);
      const queryClient = mount();
      const user = userEvent.setup();

      await user.click(master());
      expect(computer.set).toHaveBeenCalledTimes(1);
      await act(async () => {
        await queryClient.refetchQueries();
      });
      expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(
        await screen.findByRole("switch", { name: "Model routing" }),
      ).toBeTruthy();

      if (outcome === "saved") {
        await act(async () => {
          held.resolve({ policy: { ...original.policy, enabled: false } });
          await held.promise;
        });
        expect(await screen.findByText("Saved")).toBeTruthy();
      } else {
        act(() => {
          held.reject(
            new HostRpcError({
              code: "RPC_ERROR",
              message: "The save was refused",
              requestId: "req-refused",
              method: "providers.fallbackPolicy.set",
              fatalDetails: null,
            }),
          );
        });
        expect(
          await screen.findByText("Couldn't save: The save was refused"),
        ).toBeTruthy();
      }

      await user.click(master());
      expect(computer.set).toHaveBeenCalledTimes(2);
      expect(computer.set.mock.calls[1]?.[0].policy).toEqual(
        outcome === "saved"
          ? { ...original.policy, enabled: true }
          : { ...recovered.policy, enabled: false },
      );
      cleanup();
    }
  });

  it.each(["pre-dispatch error", "stale confirmation"] as const)(
    "keeps a forwarded save pending through a %s until the fresh read answers",
    async (confirmationKind) => {
      const original = response({});
      const sent = { ...original.policy, enabled: false };
      const confirmation =
        Promise.withResolvers<ProvidersFallbackPolicyGetResponse>();
      const fresh = Promise.withResolvers<ProvidersFallbackPolicyGetResponse>();
      computer.data = original;
      computer.forwardedRead = confirmation.promise;
      computer.refetch.mockReturnValueOnce(fresh.promise);
      mount();
      const user = userEvent.setup();

      await user.click(master());
      if (confirmationKind === "pre-dispatch error") {
        await act(async () => {
          confirmation.reject(
            new RetryableTransportError({
              code: "RPC_ERROR",
              message: "Offline",
              method: "providers.fallbackPolicy.get",
              fatalDetails: null,
              replaySafetyFromKey: false,
              requestId: "req-read",
            }),
          );
          await confirmation.promise.catch(() => undefined);
        });
      } else {
        await act(async () => {
          confirmation.resolve(original);
          await confirmation.promise;
        });
      }

      expect(await screen.findByText("Check saved settings")).toBeTruthy();
      expect(computer.refetch).toHaveBeenCalledOnce();
      expect(screen.queryByText("Saved")).toBeNull();
      expect(master().getAttribute("aria-checked")).toBe("false");

      if (confirmationKind === "pre-dispatch error") {
        await act(async () => {
          fresh.resolve(response({ policy: sent }));
          await fresh.promise;
        });
        expect(await screen.findByText("Saved")).toBeTruthy();
        expect(master().getAttribute("aria-checked")).toBe("false");
      } else {
        await act(async () => {
          fresh.resolve(original);
          await fresh.promise;
        });
        expect(await screen.findByText("Check saved settings")).toBeTruthy();
        await queueUnrelatedEditAndSettle();
      }
    },
  );

  it("sends both queued edits across a warning before Retry adopts the final policy", async () => {
    const original = response({});
    const heldGet = Promise.withResolvers<ProvidersFallbackPolicyGetResponse>();
    computer.data = original;
    computer.forwardedRead = heldGet.promise;
    const queryClient = mount();
    const user = userEvent.setup();

    await user.click(master());
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(
      screen.getByRole("switch", { name: "Wait for the limit to reset" }),
    );
    computer.refetch.mockResolvedValueOnce(
      response({ storedPolicyUnreadable: true }),
    );
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();

    computer.forwardedRead = null;
    await act(async () => {
      heldGet.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The confirmation read failed",
          requestId: "req-confirmation",
          method: "providers.fallbackPolicy.get",
          fatalDetails: null,
        }),
      );
      await heldGet.promise.catch(() => undefined);
    });

    await waitFor(() => expect(computer.set).toHaveBeenCalledOnce());
    const secondPolicy = computer.set.mock.calls[0][0].policy;
    expect(secondPolicy.enabled).toBe(false);
    expect(secondPolicy.ladder).not.toContain("wait");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    computer.refetch.mockResolvedValueOnce(response({ policy: secondPolicy }));

    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("switch", { name: "Model routing" }),
    ).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("false");
    expect(computer.set).toHaveBeenCalledOnce();
  });

  it("keeps a queued refusal visible after the accepted first policy is confirmed", async () => {
    const original = response({});
    const heldGet = Promise.withResolvers<ProvidersFallbackPolicyGetResponse>();
    const firstPolicy = { ...original.policy, enabled: false };
    computer.data = original;
    computer.forwardedRead = heldGet.promise;
    const queryClient = mount();
    const user = userEvent.setup();

    await user.click(master());
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(
      screen.getByRole("switch", { name: "Wait for the limit to reset" }),
    );
    computer.refetch.mockResolvedValueOnce(
      response({ storedPolicyUnreadable: true }),
    );
    await act(async () => {
      await queryClient.refetchQueries();
    });
    computer.forwardedRead = null;
    computer.set.mockRejectedValueOnce(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "The save was refused",
        requestId: "req-second-refused",
        method: "providers.fallbackPolicy.set",
        fatalDetails: null,
      }),
    );
    await act(async () => {
      heldGet.resolve(original);
      await heldGet.promise;
    });
    await waitFor(() => expect(computer.set).toHaveBeenCalledOnce());
    expect(computer.set.mock.calls[0][0].policy.enabled).toBe(false);
    expect(computer.set.mock.calls[0][0].policy.ladder).not.toContain("wait");
    computer.refetch.mockResolvedValueOnce(original);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("Couldn't save: The save was refused"),
    ).toBeTruthy();
    expect(await screen.findByText("Check saved settings")).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("false");
    expect(
      screen
        .getByRole("switch", { name: "Wait for the limit to reset" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByText("Saved")).toBeNull();

    computer.refetch.mockResolvedValueOnce(response({ policy: firstPolicy }));
    await user.click(
      screen.getByRole("button", { name: "Check saved settings" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Check saved settings")).toBeNull(),
    );
    expect(
      await screen.findByText("Couldn't save: The save was refused"),
    ).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("false");
    expect(
      screen
        .getByRole("switch", { name: "Wait for the limit to reset" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByText("Saved")).toBeNull();

    await user.click(master());
    expect(computer.set).toHaveBeenCalledTimes(2);
    expect(computer.set.mock.calls[1][0].policy).toEqual({
      ...firstPolicy,
      enabled: true,
    });
  });
});
