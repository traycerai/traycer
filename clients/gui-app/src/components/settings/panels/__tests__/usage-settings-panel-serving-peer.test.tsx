// Settings ▸ Usage reads the account's usage from whoever serves the app:
// Traycer cloud with no computer, the serving computer otherwise. The REAL
// panel, owner control and dispatch run; the runtime binding, the host lists
// and the environment list are stood in.
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { UsageSettingsPanel } from "@/components/settings/panels/usage-settings-panel";
import {
  PERSONAL_ID,
  hostBucket,
  response,
  type UsageSummaryRequest,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  COMPUTER_HOST_ID,
  POOL_HOST_ID,
  manifestOf,
  mountAccountWidePeers,
  resetAccountWidePeerFixture,
  type AccountWidePeers,
} from "./account-wide-peer-fixture";

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { useEffectiveHostId } =
    await import("@/hooks/host/use-effective-host-id");
  const fixture = await import("./account-wide-peer-binding");
  return {
    ...actual,
    getHostBindingSnapshot: fixture.runtimeBinding,
    useHostBinding: fixture.runtimeBinding,
    useHostClient: () =>
      fixture.requesterForEffectiveHost(useEffectiveHostId()),
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const fixture = await import("./account-wide-peer-binding");
  return { useAddressableHostId: () => fixture.bindingMock.addressableHostId };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-usage",
}));
// The name directory the panel joins host ids against.
vi.mock("@/components/settings/host-scope/use-host-scope", () => {
  const useHostScope = () => ({
    hosts: [{ hostId: "host-a", name: "Studio Mac" }],
    isLoading: false,
    activeHost: null,
  });
  return { useAccountHostScope: useHostScope };
});
// The owner default is read from the person's environments.
vi.mock("@/hooks/bots/use-environment-list-query", async () => {
  const { ENVIRONMENTS: environments } =
    await import("@/components/usage-analytics/__tests__/usage-summary-fixtures");
  return {
    useEnvironmentListQuery: () => ({
      data: { environments },
      error: null,
      isError: false,
      isFetching: false,
    }),
  };
});
vi.mock("@/hooks/bots/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: () => ({
    hostsByEnvironmentId: new Map(),
    failedEnvironmentIds: new Set(),
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-environment-cloud", () => ({
  useEnvironmentCloud: () => () => undefined,
}));

const USAGE_MANIFEST = { "host.usage.summary": { major: 3, minor: 0 } };

// The tier plan is frozen per process from the build; this file's build has a pool.
beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-usage", userName: "U", email: "u@example.com" },
      { userId: "user-usage", username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  resetAccountWidePeerFixture();
  useAuthStore.getState().setSignedOut();
});

function renderPanel(input: {
  readonly computerServes: boolean;
  readonly computerManifest: Record<
    string,
    { major: number; minor: number }
  > | null;
  readonly poolManifest: Record<string, { major: number; minor: number }>;
}): AccountWidePeers & { readonly requests: UsageSummaryRequest[] } {
  const requests: UsageSummaryRequest[] = [];
  const peers = mountAccountWidePeers({
    ...input,
    handlers: {
      "host.usage.summary": (request) => {
        requests.push(request);
        return response({
          servedBy: "cloud",
          hostBuckets: [hostBucket("host-a", 3)],
        });
      },
      "environment.status": () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
    },
  });
  render(
    <QueryClientProvider client={peers.queryClient}>
      <UsageSettingsPanel />
    </QueryClientProvider>,
  );
  return { ...peers, requests };
}

describe("<UsageSettingsPanel /> serving peer", () => {
  it("reads the account's usage from Traycer cloud with no computer", async () => {
    const peers = renderPanel({
      computerServes: false,
      computerManifest: null,
      poolManifest: USAGE_MANIFEST,
    });

    expect(await screen.findByTestId("usage-cost-figure")).toBeTruthy();
    expect(screen.queryByText("No host connected")).toBeNull();
    expect(new Set(peers.sentTo("host.usage.summary"))).toEqual(
      new Set([POOL_HOST_ID]),
    );
  });

  it("reads through the serving computer when one serves", async () => {
    const peers = renderPanel({
      computerServes: true,
      computerManifest: USAGE_MANIFEST,
      poolManifest: USAGE_MANIFEST,
    });

    expect(await screen.findByTestId("usage-cost-figure")).toBeTruthy();
    expect(new Set(peers.sentTo("host.usage.summary"))).toEqual(
      new Set([COMPUTER_HOST_ID]),
    );
  });

  it("shows the unsupported state and sends nothing when the cloud lacks the method", async () => {
    const peers = renderPanel({
      computerServes: false,
      computerManifest: null,
      poolManifest: manifestOf(["host.status"], {}),
    });

    expect(await screen.findByTestId("usage-unsupported-notice")).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    expect(peers.sentMethods()).toEqual([]);
  });

  it("sends no environment.status and opens on the person's own environment when the cloud serves", async () => {
    const peers = renderPanel({
      computerServes: false,
      computerManifest: null,
      poolManifest: {
        ...USAGE_MANIFEST,
        "environment.status": { major: 1, minor: 3 },
      },
    });

    expect(await screen.findByTestId("usage-cost-figure")).toBeTruthy();
    expect(peers.sentMethods()).not.toContain("environment.status");
    expect(
      screen.getByRole("combobox", { name: "Usage for" }).textContent,
    ).toBe("Personal");
    expect(peers.requests.length).toBeGreaterThan(0);
    for (const request of peers.requests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: PERSONAL_ID,
      });
    }
  });
});
