import "../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  settleProcessHostRpcTierPlan,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { accountWideManifestFixtures } from "@traycer-clients/shared/test-fixtures/account-wide-manifest";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentSkillV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentSkillsPage } from "@/components/settings/environment/environment-skills";
import type { HostRpcRegistry } from "@/lib/host";
import {
  negotiateMethodsOn,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import {
  hostIdsOf,
  mountTeamPageOnPoolBuild,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamHostBoundary,
} from "./team-configuration-test-support";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { queryClient as appQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const servingFixture = vi.hoisted(() => ({
  current: {
    servingPeer: null,
    servingPeerMethods: null,
    servingPeerEnvironmentId: null,
  } as HostServingDecision,
}));

vi.mock("@/lib/host/app-serving-decision", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/app-serving-decision")>();
  return {
    ...actual,
    useAppServingDecision: () => servingFixture.current,
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
  getHostBindingSnapshot: () => teamHostBoundary.binding,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));
vi.mock("@/hooks/host/use-host-credential-refusal", () => ({
  useHostCredentialRefusal: () => null,
}));
const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

// The tier plan is frozen per process from the build; this file's build has a pool.
beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  appQueryClient.clear();
  useSelectionAuthorityStore.getState().reset();
  servingFixture.current = {
    servingPeer: null,
    servingPeerMethods: null,
    servingPeerEnvironmentId: null,
  };
  redialRemoteSessionsFor.mockReset();
});

const LIST = { major: 1, minor: 0 };
const LIST_V11 = { major: 1, minor: 1 };

const REVIEW: EnvironmentSkillV11 = {
  name: "review",
  description: "Review a change.",
  origin: "room",
  edited: false,
  offFor: [],
  policy: "evolve",
  version: null,
  updateAvailable: false,
  upstream: null,
};

function unsupported(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: `This host does not support '${method}'.`,
    requestId: "req-unsupported",
    method,
    fatalDetails: {
      code: "E_HOST_UNSUPPORTED",
      reason: `This host does not support '${method}'.`,
      incompatibleMethods: null,
      upgradeGuidance: { clientShouldUpgrade: false, hostShouldUpgrade: true },
    },
  });
}

/** A team with no host running it: the host list is empty. */
function handlersWithNoHost(
  list: MockHandlerMap<HostRpcRegistry>["environment.configuration.skills.list"],
): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.configuration.skills.list": list,
    "environment.host.list": () => ({ hosts: [] }),
    "environment.list": () => teamEnvironments,
  };
}

describe("The Skills page on a build with a server pool and no host running the team", () => {
  it("lists the team's skills from the pool, with no host pick and no Preview", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {
      "environment.configuration.skills.list": LIST_V11,
    });
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlersWithNoHost(() => ({
        outcome: "listed" as const,
        revision: "rev-1",
        policyRevision: null,
        skills: [REVIEW],
        deletedBundled: [],
      })),
    );
    useSelectionAuthorityStore.getState().reset();
    teamHostBoundary.client =
      requireTeamHostClient().createRequesterForHostId(null);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
    expect(requireTeamHostClient().getActiveHostId()).toBeNull();
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("review")).toBeTruthy();
    expect(screen.queryByText(/Skills need a host/)).toBeNull();
    // The list came from the pool, so the page names no host and offers no
    // pick: there is none to make.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Pick a host")).toBeNull();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    // The pool did not advertise the writes: an older pool keeps the page read-only.
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByLabelText("Add a skill")).toBeNull();
    expect(
      harness.messenger.calls
        .filter(
          (call) => call.method === "environment.configuration.skills.list",
        )
        .map((call) => call.authority.endpoint.hostId),
    ).toEqual([POOL_HOST_ID]);
  });

  it("removes a skill through the pool with no host, once the pool advertises the removal", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {
      "environment.configuration.skills.list": LIST_V11,
      "environment.configuration.skills.remove": LIST,
    });
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      ...handlersWithNoHost(() => ({
        outcome: "listed" as const,
        revision: "rev-1",
        policyRevision: null,
        skills: [REVIEW],
        deletedBundled: [],
      })),
      "environment.configuration.skills.remove": () => ({
        outcome: "removed" as const,
        reason: null,
      }),
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Remove" }),
    );
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove skill",
      }),
    );

    await waitFor(() => {
      expect(
        hostIdsOf(harness, "environment.configuration.skills.remove"),
      ).toEqual([POOL_HOST_ID]);
    });
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  });

  it("says the read failed, with Retry, when the pool's manifest lacks the list", async () => {
    negotiateMethodsOn(POOL_HOST_ID, { "epic.listChats": LIST });
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlersWithNoHost(() => ({
        outcome: "listed" as const,
        revision: "rev-1",
        policyRevision: null,
        skills: [REVIEW],
        deletedBundled: [],
      })),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(/Skills need a host/)).toBeNull();
    expect(screen.queryByRole("button", { name: /pick/i })).toBeNull();
  });

  it("says the read failed, with Retry, when the pool answers E_HOST_UNSUPPORTED, and Retry reads again", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {
      "environment.configuration.skills.list": LIST_V11,
    });
    let old = true;
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlersWithNoHost(() => {
        if (old) throw unsupported("environment.configuration.skills.list");
        return {
          outcome: "listed" as const,
          revision: "rev-1",
          policyRevision: null,
          skills: [REVIEW],
          deletedBundled: [],
        };
      }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    expect(screen.queryByText(/Skills need a host/)).toBeNull();
    old = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText("review")).toBeTruthy();
    });
  });

  it("redials the pool when the skills list never reached the computer", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {
      "environment.configuration.skills.list": LIST_V11,
    });
    const harness = mountTeamPageOnPoolBuild(
      poolSource("editor"),
      handlersWithNoHost(() => {
        throw new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-skills",
          method: "environment.configuration.skills.list",
          fatalDetails: null,
        });
      }),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("Couldn't read Acme's skills."),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(redialRemoteSessionsFor.mock.calls).toEqual([
      [POOL_HOST_ID, "user-retry"],
    ]);
  });
});

describe("The Skills page when a team computer serves the configuration", () => {
  it("offers the serving computer's skill actions when the pool only advertises the list", async () => {
    negotiateMethodsOn(POOL_HOST_ID, {
      "environment.configuration.skills.list": LIST_V11,
    });
    const teamMethods = accountWideManifestFixtures().current;
    expect(teamMethods.size).toBe(23);
    const teamManifest: ConnectionManifest = Object.fromEntries(
      [...teamMethods].map((method) => [method, LIST]),
    );
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      ...teamManifest,
      "environment.configuration.skills.list": LIST_V11,
    });
    servingFixture.current = {
      servingPeer: {
        ...mockLocalHostEntry,
        owner: { kind: "team", id: "team-a", name: "Acme" },
      },
      servingPeerMethods: teamMethods,
      servingPeerEnvironmentId: "env-a",
    };
    useSelectionAuthorityStore.setState({
      effectiveHostId: mockLocalHostEntry.hostId,
      servingPeer: { kind: "computer", hostId: mockLocalHostEntry.hostId },
    });
    appQueryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "environment.binding.read">(
        POOL_HOST_ID,
        "environment.binding.read",
        { hostId: mockLocalHostEntry.hostId },
      ),
      {
        hostId: mockLocalHostEntry.hostId,
        environment: {
          environmentId: "env-a",
          ownerKind: "organization",
          ownerId: "team-a",
          roomId: "room-a",
          label: "Acme",
        },
        explicit: true,
        enrolledByUserId: "user-me",
        canUnbind: false,
      },
    );
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.configuration.skills.list": () => ({
        outcome: "listed" as const,
        revision: "rev-team",
        policyRevision: null,
        skills: [REVIEW],
        deletedBundled: [],
      }),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "environment.list": () => teamEnvironments,
    });
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("review")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });
});
