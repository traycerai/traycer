// Real panel, owner control and dispatch with test host and environment lists.
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import {
  poolEntry,
  teamSandboxEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  destroyedSandboxReport,
  openPane,
  resourceAnswer,
  findChargesTotal,
} from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import { UsageSettingsPanel } from "@/components/settings/panels/usage-settings-panel";
import {
  PERSONAL_ID,
  TEAM_ID,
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
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: [] },
    isSuccess: true,
    isError: false,
  }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-usage",
  useCloudChatHasCloudAuthorization: () => true,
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
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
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
vi.mock("@/hooks/environment/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: () => ({
    hostsByEnvironmentId: new Map(),
    failedEnvironmentIds: new Set(),
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-environment-cloud", () => ({
  useEnvironmentCloud: () => () => undefined,
}));

const TEAM_COMPUTER = {
  ...remoteEntry("team-computer", null),
  owner: { kind: "team" as const, id: "team-1", name: "Team" },
};
const ACCOUNT_MANIFEST = {
  "host.usage.summary": { major: 4, minor: 0 },
  "host.usage.sandboxSummary": { major: 2, minor: 0 },
  "host.usage.sandboxResources": { major: 1, minor: 0 },
};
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
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  resetAccountWidePeerFixture();
  useAuthStore.getState().setSignedOut();
});

// A team computer can serve the app only as this window's local computer.
function serveTeamComputer(hostId: string) {
  const selection = mountTestSelectionAuthority({
    hosts: [{ hostId, kind: "local", teamOwned: true, route: "direct" }],
    localHostId: hostId,
    readyComputers: [hostId],
    pool: "ready",
  });
  expect(selection.snapshot().servingPeer).toMatchObject({
    kind: "computer",
    hostId,
  });
}

function renderPanel(input: {
  readonly teamPeer?: typeof teamSandboxEntry;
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
    additionalComputers: input.teamPeer
      ? [
          {
            hostId: input.teamPeer.hostId,
            entry: input.teamPeer,
            manifest: USAGE_MANIFEST,
          },
        ]
      : [],
    handlers: {
      "host.usage.summary": (request) => {
        requests.push(request);
        return response({
          servedBy: "cloud",
          hostBuckets: [hostBucket("host-a", 3)],
        });
      },
      "host.usage.sandboxSummary": () => destroyedSandboxReport(2500),
      "host.usage.sandboxResources": () => resourceAnswer,
      "environment.status": () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
    },
  });
  if (input.teamPeer && !input.computerServes)
    serveTeamComputer(input.teamPeer.hostId);
  render(
    <QueryClientProvider client={peers.queryClient}>
      <UsageSettingsPanel />
    </QueryClientProvider>,
  );
  return { ...peers, requests };
}

describe("<UsageSettingsPanel /> serving peer", () => {
  it.each([TEAM_COMPUTER, teamSandboxEntry])(
    "asks only the pool for My usage when $hostId serves",
    async (teamPeer) => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const peers = renderPanel({
        computerServes: false,
        computerManifest: null,
        poolManifest: ACCOUNT_MANIFEST,
        teamPeer,
      });
      await screen.findByTestId("usage-cost-figure");
      expect(
        screen.getByRole("combobox", { name: "Usage for" }).textContent,
      ).toBe("My usage");
      await openPane("Sandboxes");
      await findChargesTotal("$2.50");
      expect(peers.sentTo("host.usage.summary")).toEqual([
        POOL_HOST_ID,
        POOL_HOST_ID,
      ]);
      expect(peers.sentTo("host.usage.sandboxSummary")).toEqual([POOL_HOST_ID]);
      expect(peers.sentTo("host.usage.sandboxResources")).toEqual([
        POOL_HOST_ID,
      ]);
      expect(peers.requests.map((r) => r.owner)).toEqual([
        { kind: "mine" },
        { kind: "mine" },
      ]);
    },
  );

  it("does not fall back to a team computer when the pool lacks usage", async () => {
    const peers = renderPanel({
      computerServes: false,
      computerManifest: null,
      poolManifest: manifestOf(["host.status"], {}),
      teamPeer: TEAM_COMPUTER,
    });
    expect(
      await screen.findByText(
        "To see your usage, switch to Traycer cloud or a personal computer.",
      ),
    ).toBeTruthy();
    expect(peers.askedFor("host.usage.summary")).toBe(0);
  });

  it("keeps the selected team environment on the cloud usage request", async () => {
    const user = userEvent.setup();
    const peers = renderPanel({
      computerServes: false,
      computerManifest: null,
      poolManifest: ACCOUNT_MANIFEST,
      teamPeer: TEAM_COMPUTER,
    });
    await screen.findByTestId("usage-cost-figure");
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await waitFor(() =>
      expect(peers.requests.at(-1)?.owner).toEqual({
        kind: "environment",
        environmentId: TEAM_ID,
      }),
    );
    expect(peers.sentTo("host.usage.summary").at(-1)).toBe(POOL_HOST_ID);
  });

  it("keeps a local-only session on the serving computer", async () => {
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-usage", userName: "U", email: "u@example.com" },
        { userId: "user-usage", username: "U" },
      );
    const peers = renderPanel({
      computerServes: false,
      computerManifest: null,
      poolManifest: ACCOUNT_MANIFEST,
      teamPeer: TEAM_COMPUTER,
    });
    await screen.findByTestId("usage-cost-figure");
    expect(peers.sentTo("host.usage.summary")).toEqual([
      TEAM_COMPUTER.hostId,
      TEAM_COMPUTER.hostId,
    ]);
    expect(peers.requests.map((request) => request.plane)).toEqual([
      "local-only",
      "local-only",
    ]);
  });

  it("drops the personal computer's figures while the pool answers after a switch", async () => {
    const peers = renderPanel({
      computerServes: true,
      computerManifest: ACCOUNT_MANIFEST,
      poolManifest: ACCOUNT_MANIFEST,
      teamPeer: TEAM_COMPUTER,
    });
    expect(
      (await screen.findByTestId("usage-cost-figure")).textContent,
    ).toContain("$3.00");
    const held = Promise.withResolvers<void>();
    peers.messenger.setHandlers({
      "host.usage.summary": async () => {
        await held.promise;
        return response({
          servedBy: "cloud",
          hostBuckets: [hostBucket("host-a", 8)],
        });
      },
    });
    act(() => serveTeamComputer(TEAM_COMPUTER.hostId));
    await waitFor(() =>
      expect(peers.sentTo("host.usage.summary")).toHaveLength(4),
    );
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    held.resolve();
    expect(
      (await screen.findByTestId("usage-cost-figure")).textContent,
    ).toContain("$8.00");
    expect(peers.sentTo("host.usage.summary")).toEqual([
      COMPUTER_HOST_ID,
      COMPUTER_HOST_ID,
      POOL_HOST_ID,
      POOL_HOST_ID,
    ]);
  });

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
    expect(peers.askedFor("environment.status")).toBe(0);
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
