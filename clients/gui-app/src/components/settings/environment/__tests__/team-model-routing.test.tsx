import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  providersFallbackPolicyPreviewTierGroupsRequestSchema,
  type FallbackPolicy,
  type ProvidersFallbackPolicyGetResponse,
} from "@traycer/protocol/host/fallback-policy";
import { guiHarnessOptionSchema } from "@traycer/protocol/host/index";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  EnvironmentHostListResponseV12,
  EnvironmentHostReadResponseV11,
  EnvironmentHostRecordV12,
} from "@traycer/protocol/host/environment/contracts";
import { TeamModelRouting } from "@/components/settings/environment/team-model-routing";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useConfigurationRoutingPreviewQuery } from "@/hooks/environment/team/use-routing-preview-query";
import { useFallbackPolicyTestTierGroupsQuery } from "@/hooks/providers/use-fallback-policy-test-tier-groups-query";
import { useFallbackInFlightCountQueryForClient } from "@/hooks/providers/use-fallback-in-flight-count-query";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { HostRuntimeContext } from "@/lib/host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  configurationItem,
  hostIdsOf,
  mountPersonalProvidersThroughBoundary,
  mountTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamHostBoundary,
  teamProfileRecordHttpBoundary,
} from "./team-configuration-test-support";
import {
  ACCOUNT_NAMES,
  ONE_ACCOUNT_SCENARIOS,
  REAL_SHAPE,
  REMOVED_FOLDED,
} from "./team-one-account-record-test-support";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { useContext } = await import("react");
  return {
    ...actual,
    useHostClient: () => {
      const binding = useContext(actual.HostRuntimeContext);
      return binding !== null && binding.hostId !== null
        ? binding.hostClient
        : requireTeamHostClient();
    },
    useHostBinding: () =>
      useContext(actual.HostRuntimeContext) ??
      requireTeamEnvironmentAuthnBinding(),
  };
});
interface RoutingUndoToastOptions {
  readonly action: { readonly label: string; readonly onClick: () => void };
}
const routingToasts = vi.hoisted(() => ({
  success: vi.fn<(message: string, options: RoutingUndoToastOptions) => void>(),
}));
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: { ...actual.toast, success: routingToasts.success },
  };
});
const viewer = vi.hoisted(() => ({ id: "user-me" }));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => viewer.id,
}));
// Resolving a client for the picked viewing host needs the app's host
// directory; the eligibility logic above it stays real.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  viewer.id = "user-me";
  routingToasts.success.mockClear();
  useSelectionAuthorityStore.getState().reset();
});

function policyOf(enabled: boolean): FallbackPolicy {
  return {
    enabled,
    ladder: ["profile", "tier", "wait", "notify"],
    graceWindowSeconds: 15,
    maxWaitMinutes: 360,
    returnToPreferred: "prompt",
    tierGroups: [
      {
        id: "fast",
        candidates: [
          {
            harnessId: "claude",
            modelFamily: "sonnet*",
            reasoningEffort: null,
          },
        ],
      },
    ],
    defaultTierGroupId: "fast",
  };
}

const routing = (enabled: boolean, revision: number) =>
  configurationItem({
    kind: "fallback_policy",
    key: "fallback",
    value: { document: policyOf(enabled) },
    revision,
  });

function tierGroups() {
  return within(screen.getByTestId("settings-fallback-tier-groups"));
}

async function addFirstValidTier(addTierButton: HTMLElement): Promise<void> {
  fireEvent.click(addTierButton);
  fireEvent.click(
    tierGroups().getByRole("button", { name: "Add model or pattern" }),
  );
  fireEvent.click(screen.getByTestId("fallback-model-pattern-trigger"));
  const input = screen.getByTestId("fallback-model-pattern-input");
  fireEvent.change(input, { target: { value: "sonnet" } });
  fireEvent.click(await screen.findByTestId("fallback-model-pattern-option"));
}

function managedProfile(key: string, name: string, enabled: boolean) {
  return configurationItem({
    kind: "managed_profile",
    key,
    value: {
      name,
      color: null,
      harnessId: "claude",
      accountIdentity: null,
      needsLink: false,
      enabled,
    },
  });
}

const host: EnvironmentHostRecordV12 = {
  hostId: mockRemoteHostEntry.hostId,
  hostLabel: "Mac mini",
  hostPlatform: "darwin",
  enrolledByUserId: "u-1",
  kind: "personal",
  boundAt: 1,
  reachable: true,
  lastReportedAt: 1,
  hasLocalRow: false,
  applied: [],
};

const environmentList = {
  environments: [
    {
      environmentId: "env-a",
      ownerKind: "organization" as const,
      ownerId: "team-a",
      roomId: "room-a",
      label: "Acme",
      effectiveRole: "editor" as const,
      kind: "team" as const,
      hostCount: 1,
      providerHandle: "handle-a",
    },
  ],
};

const NATIVE_ROUTING_WRITES = [
  "providers.fallbackPolicy.set",
  "providers.fallbackPolicy.reset",
  "providers.fallbackPolicy.restoreDefaultTiers",
] as const;

describe("TeamModelRouting", () => {
  it.each(ONE_ACCOUNT_SCENARIOS)(
    "names one Personal account for $record",
    async ({ items, list, listedName }) => {
      teamProfileRecordHttpBoundary.list = { status: 200, body: list };
      teamProfileRecordHttpBoundary.items = {
        status: 200,
        body: { items: [routing(true, 9), ...items] },
      };
      const harness = mountPersonalProvidersThroughBoundary({
        "environment.host.list": () => ({ hosts: [host] }),
      });
      render(<TeamModelRouting />, { wrapper: harness.Wrapper });

      expect((await screen.findByText(/^Accounts:/)).textContent).toBe(
        `Accounts: ${listedName}.`,
      );
      expect(
        screen.getByText("No other accounts to switch to yet."),
      ).toBeTruthy();
    },
  );

  it("names each Personal account once when a computer's offered ids are aliased", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: REAL_SHAPE.list,
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: { items: [routing(true, 9), ...REAL_SHAPE.items] },
    };
    const harness = mountPersonalProvidersThroughBoundary({
      "environment.host.list": () => ({ hosts: [host] }),
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    expect((await screen.findByText(/^Accounts:/)).textContent).toBe(
      `Accounts: ${[...ACCOUNT_NAMES, "Grok account", "Unlinked grok"].join(", ")}.`,
    );
  });

  it("names no Personal account that was removed", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: REMOVED_FOLDED.list,
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: { items: [routing(true, 9), ...REMOVED_FOLDED.items] },
    };
    const harness = mountPersonalProvidersThroughBoundary({
      "environment.host.list": () => ({ hosts: [host] }),
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    expect((await screen.findByText(/^Accounts:/)).textContent).toBe(
      "Accounts: Account 02.",
    );
  });

  it("shows the read-failed line when a Personal profile's value cannot be read", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: { enabled: false },
    };
    teamProfileRecordHttpBoundary.items = {
      status: 200,
      body: {
        items: [
          routing(true, 9),
          configurationItem({
            kind: "managed_profile",
            key: "claude:6f1d8b24-9a3e-4c57-b0d2-7e4a1c9f5b83",
            value: {},
          }),
        ],
      },
    };
    const harness = mountPersonalProvidersThroughBoundary({
      "environment.host.list": () => ({ hosts: [host] }),
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    expect(
      await screen.findByText("Couldn't read Personal's model routing."),
    ).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("reads the team's routing from its cloud fallback_policy item", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.configuration.items": () => ({ items: [routing(true, 9)] }),
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    expect(await screen.findByText("Route automatically: On")).toBeTruthy();
    expect(harness.paramsOf("environment.configuration.items")[0]).toEqual({
      environmentId: "env-a",
    });
    expect(harness.paramsOf("providers.fallbackPolicy.get")).toHaveLength(0);
  });

  it("shows the account-switch hint only when one enabled account is available", async () => {
    const oneProfileHarness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [routing(true, 9), managedProfile("prof-1", "Claude", true)],
      }),
      "environment.host.list": () => ({ hosts: [host] }),
    });
    render(<TeamModelRouting />, { wrapper: oneProfileHarness.Wrapper });

    const profileHint = await screen.findByText(
      "No other accounts to switch to yet.",
    );
    expect(profileHint).toBeTruthy();
    expect(within(profileHint).queryByRole("link")).toBeNull();
    expect(
      screen.queryByText("Link another plan to switch accounts."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /link/i })).toBeNull();

    cleanup();
    resetTeamPageHarness();

    const twoProfileHarness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          routing(true, 9),
          managedProfile("prof-1", "Claude", true),
          managedProfile("prof-2", "Codex", true),
        ],
      }),
      "environment.host.list": () => ({ hosts: [host] }),
    });
    render(<TeamModelRouting />, { wrapper: twoProfileHarness.Wrapper });

    expect(await screen.findByText("Accounts: Claude, Codex.")).toBeTruthy();
    expect(
      screen.queryByText("No other accounts to switch to yet."),
    ).toBeNull();
    expect(
      screen.queryByText("Link another plan to switch accounts."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /link/i })).toBeNull();
  });

  it.each([
    [
      "a team",
      poolSource("viewer"),
      "How agents recover when an account or model cannot continue.",
    ],
    [
      "Personal",
      personalPoolSource(),
      "Applies to your agents on every computer and sandbox running Personal.",
    ],
  ])("describes routing for %s", async (_name, source, subtitle) => {
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [routing(true, 9)] }),
      "environment.list": () => ({
        environments: [
          {
            environmentId: "env-a",
            ownerKind: "organization" as const,
            ownerId: "team-a",
            roomId: "room-a",
            label: "Acme",
            effectiveRole: "admin" as const,
            kind: "team" as const,
            hostCount: 1,
            providerHandle: "handle-a",
          },
          {
            environmentId: "env-personal",
            ownerKind: "user" as const,
            ownerId: "user-me",
            roomId: "room-personal",
            label: "Me",
            effectiveRole: "owner" as const,
            kind: "personal" as const,
            hostCount: 1,
            providerHandle: null,
          },
        ],
      }),
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    expect(await screen.findByText(subtitle)).toBeTruthy();
  });

  it("gives a viewer the policy with no routing mutation verbs", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.configuration.items": () => ({ items: [routing(true, 9)] }),
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    await screen.findByText("Route automatically: On");
    expect(screen.queryByRole("switch")).toBeNull();
    for (const verb of [
      "Save",
      "Reset to default",
      "Restore the default tiers",
    ]) {
      expect(screen.queryByRole("button", { name: verb })).toBeNull();
    }
  });

  it("uses the matching physical computer for live counts and previews while the window follows a remote computer", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    recordNegotiatedHostManifest(localHostId, {
      "environment.status": { major: 1, minor: 1 },
      "environment.host.read": { major: 1, minor: 1 },
      "providers.fallbackPolicy.get": { major: 1, minor: 1 },
      "providers.fallbackPolicy.previewTierGroups": { major: 1, minor: 1 },
    });
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: host.hostId,
          kind: "remote",
          teamOwned: false,
          route: "direct",
        },
        {
          hostId: localHostId,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: null,
      readyComputers: [host.hostId],
    });
    let physicalListed = false;
    let statusGeneration = 1;
    const bindingFor = (
      environmentId: string,
    ): EnvironmentHostReadResponseV11 => ({
      hostId: localHostId,
      environment: {
        environmentId,
        ownerKind: "organization",
        ownerId: "team-a",
        roomId: "room-a",
        label: "Acme",
      },
      explicit: true,
      enrolledByUserId: "user-me",
      canUnbind: false,
      sharingGeneration: null,
    });
    let readBinding = (): Promise<EnvironmentHostReadResponseV11> =>
      Promise.resolve(bindingFor("env-old"));
    let currentRouting = routing(true, 9);
    const putReceived = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [currentRouting] }),
      "environment.configuration.items.put": () => {
        putReceived.resolve();
        currentRouting = routing(false, 10);
        return {
          outcome: "conflict",
          current: { revision: 10, changedBy: "Grace", changedAt: 2 },
        };
      },
      "environment.host.list": () => ({
        hosts: physicalListed
          ? [{ ...host, hostId: localHostId }, host]
          : [host],
      }),
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
          bindingGeneration: statusGeneration,
        }),
      "environment.host.read": () => readBinding(),
      "agent.gui.listHarnesses": () => ({
        harnesses: [
          guiHarnessOptionSchema.parse({
            id: "claude",
            label: "Claude",
            available: true,
            error: null,
            modes: ["gui"],
            requiresApiKey: false,
          }),
        ],
      }),
      "agent.gui.listModels": () => ({
        harnessId: "claude",
        models: [
          {
            harnessId: "claude",
            slug: "sonnet-1",
            label: "Sonnet",
            description: null,
            contextWindow: null,
            maxOutputTokens: null,
            defaultReasoningEffort: null,
            supportedReasoningEfforts: [],
            defaultServiceTier: null,
            supportedServiceTiers: [],
            metadata: {},
          },
        ],
      }),
      "providers.fallbackPolicy.previewTierGroups": () => ({ candidates: [] }),
      "providers.fallbackPolicy.get": () => ({
        policy: policyOf(false),
        storedPolicyUnreadable: false,
        inFlightCount: 7,
        source: "own",
      }),
    });
    teamHostBoundary.client = requireTeamHostClient().createRequesterForHostId(
      host.hostId,
    );
    const directory = teamHostBoundary.directory;
    if (directory === null) throw new Error("Missing host directory");
    vi.spyOn(directory, "getLocalHostId").mockReturnValue(localHostId);
    render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });
    const tierHeader = () =>
      within(screen.getByTestId("fallback-tier-groups-header"));

    await screen.findByRole("switch", { name: "Route automatically" });
    await waitFor(() => {
      const reads =
        harness.queryClient.getQueriesData<EnvironmentHostReadResponseV11>({
          predicate: (query) =>
            query.queryKey.includes("environment.host.read"),
        });
      expect(
        reads.some(([, data]) => data?.environment.environmentId === "env-old"),
      ).toBe(true);
    });
    expect(
      tierHeader().queryByRole("button", { name: "Test a model" }),
    ).toBeNull();
    const nextBinding = Promise.withResolvers<EnvironmentHostReadResponseV11>();
    const nextBindingReadStarted = Promise.withResolvers<void>();
    readBinding = () => {
      nextBindingReadStarted.resolve();
      return nextBinding.promise;
    };
    physicalListed = true;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
    });
    await nextBindingReadStarted.promise;
    expect(
      tierHeader().queryByRole("button", { name: "Test a model" }),
    ).toBeNull();
    await act(async () => {
      nextBinding.resolve(bindingFor("env-a"));
      await nextBinding.promise;
    });
    expect(
      await tierHeader().findByRole("button", { name: "Test a model" }),
    ).toBeTruthy();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      host.hostId,
    );
    expect(await screen.findByText("7 in progress right now.")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Route automatically" }),
    ).toHaveProperty("ariaChecked", "true");
    await waitFor(() => {
      const countReaders = hostIdsOf(harness, "providers.fallbackPolicy.get");
      expect(countReaders.length).toBeGreaterThan(0);
      expect(countReaders.every((hostId) => hostId === localHostId)).toBe(true);
      expect(
        hostIdsOf(harness, "providers.fallbackPolicy.previewTierGroups"),
      ).toContain(localHostId);
    });
    fireEvent.click(
      screen.getByRole("switch", { name: "Route automatically" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await putReceived.promise;
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        value: { document: policyOf(false) },
        revision: 9,
        from: null,
      },
    ]);
    expect(
      await screen.findByText("Changed by Grace a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "Route automatically" }),
      ).toHaveProperty("ariaChecked", "false");
    });
    for (const method of NATIVE_ROUTING_WRITES) {
      expect(harness.paramsOf(method)).toHaveLength(0);
    }
    fireEvent.click(tierHeader().getByRole("button", { name: "Test a model" }));
    await waitFor(() => {
      expect(hostIdsOf(harness, "agent.gui.listModels")).toContain(localHostId);
      const matched = harness
        .paramsOf("providers.fallbackPolicy.previewTierGroups")
        .some((params) => {
          const parsed =
            providersFallbackPolicyPreviewTierGroupsRequestSchema.safeParse(
              params,
            );
          return (
            parsed.success &&
            parsed.data.blocked?.harnessId === "claude" &&
            parsed.data.blocked.model === "sonnet-1"
          );
        });
      expect(matched).toBe(true);
    });
    expect(hostIdsOf(harness, "agent.gui.listModels")).not.toContain(
      host.hostId,
    );
    const openPanel = screen.getByTestId("fallback-test-model-panel");
    const readsBeforeRefresh = harness.paramsOf("environment.host.read").length;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(screen.getByTestId("fallback-test-model-panel")).toBe(openPanel);
    expect(harness.paramsOf("environment.host.read")).toHaveLength(
      readsBeforeRefresh,
    );
    readBinding = () => Promise.resolve(bindingFor("env-old"));
    statusGeneration = 2;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    await waitFor(() => {
      const reads =
        harness.queryClient.getQueriesData<EnvironmentHostReadResponseV11>({
          predicate: (query) =>
            query.queryKey.includes("environment.host.read") &&
            query.state.fetchStatus === "idle",
        });
      expect(
        reads.some(([, data]) => data?.environment.environmentId === "env-old"),
      ).toBe(true);
      const lists =
        harness.queryClient.getQueriesData<EnvironmentHostListResponseV12>({
          predicate: (query) =>
            query.queryKey.includes("environment.host.list"),
        });
      expect(
        lists.some(([, data]) =>
          data?.hosts.some((entry) => entry.hostId === localHostId),
        ),
      ).toBe(true);
      expect(
        tierHeader().queryByRole("button", { name: "Test a model" }),
      ).toBeNull();
    });
    expect(screen.queryByTestId("fallback-test-model-panel")).toBeNull();
    readBinding = () => Promise.resolve(bindingFor("env-a"));
    statusGeneration = 3;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(
      await tierHeader().findByRole("button", { name: "Test a model" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("fallback-test-model-panel")).toBeNull();
    fireEvent.click(tierHeader().getByRole("button", { name: "Test a model" }));
    expect(screen.getByTestId("fallback-test-model-panel")).toBeTruthy();
    const pendingBinding =
      Promise.withResolvers<EnvironmentHostReadResponseV11>();
    readBinding = () => pendingBinding.promise;
    const beforeCancellation = harness.paramsOf("environment.host.read").length;
    statusGeneration = 4;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    await waitFor(() =>
      expect(harness.paramsOf("environment.host.read").length).toBeGreaterThan(
        beforeCancellation,
      ),
    );
    await act(async () => {
      await harness.queryClient.cancelQueries({
        predicate: (query) => query.queryKey.includes("environment.host.read"),
      });
    });
    expect(
      tierHeader().queryByRole("button", { name: "Test a model" }),
    ).toBeNull();
    readBinding = () => Promise.resolve(bindingFor("env-a"));
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.host.read"),
      });
    });
    expect(
      await tierHeader().findByRole("button", { name: "Test a model" }),
    ).toBeTruthy();
    await act(async () => {
      pendingBinding.resolve(bindingFor("env-old"));
      await pendingBinding.promise;
    });
    expect(
      tierHeader().getByRole("button", { name: "Test a model" }),
    ).toBeTruthy();
    physicalListed = false;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
    });
    await waitFor(() => {
      expect(
        tierHeader().queryByRole("button", { name: "Test a model" }),
      ).toBeNull();
    });
    await act(async () => {
      recordNegotiatedHostManifest(localHostId, {
        "environment.host.read": { major: 1, minor: 1 },
        "providers.fallbackPolicy.previewTierGroups": { major: 1, minor: 1 },
      });
      physicalListed = true;
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.host.list"),
      });
    });
    await waitFor(() => {
      const lists =
        harness.queryClient.getQueriesData<EnvironmentHostListResponseV12>({
          predicate: (query) =>
            query.queryKey.includes("environment.host.list"),
        });
      expect(
        lists.some(([, data]) =>
          data?.hosts.some((entry) => entry.hostId === localHostId),
        ),
      ).toBe(true);
      expect(
        tierHeader().queryByRole("button", { name: "Test a model" }),
      ).toBeNull();
    });
    expect(
      hostIdsOf(harness, "providers.fallbackPolicy.previewTierGroups"),
    ).not.toContain(host.hostId);
  });

  it("requests fresh previews for a different environment or viewer", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    recordNegotiatedHostManifest(localHostId, {
      "providers.fallbackPolicy.get": { major: 1, minor: 1 },
      "providers.fallbackPolicy.previewTierGroups": { major: 1, minor: 1 },
    });
    const harness = mountTeamPage(poolSource("editor"), {
      "providers.fallbackPolicy.previewTierGroups": () => ({ candidates: [] }),
    });
    const client =
      requireTeamHostClient().createRequesterForHostId(localHostId);
    const binding = {
      ...requireTeamEnvironmentAuthnBinding(),
      hostId: localHostId,
      hostClient: client,
    };
    const groups = policyOf(true).tierGroups;
    function PreviewProbe() {
      useConfigurationRoutingPreviewQuery(groups, client, localHostId);
      useFallbackPolicyTestTierGroupsQuery({
        groups,
        defaultTierGroupId: "fast",
        blocked: {
          harnessId: "claude",
          model: "sonnet-1",
          profileId: null,
          permissionMode: "supervised",
          agentMode: "regular",
          serviceTier: null,
          kind: "rate_limit",
        },
      });
      return null;
    }
    const view = (environmentId: string) => (
      <HostRuntimeContext.Provider value={binding}>
        <ConfigurationSourceContext.Provider
          value={{
            kind: "pool",
            configuration: "team",
            environmentId,
            roomId: "room-a",
            providerHandle: "handle-a",
            effectiveRole: "editor",
          }}
        >
          <PreviewProbe />
        </ConfigurationSourceContext.Provider>
      </HostRuntimeContext.Provider>
    );
    const { rerender } = render(view("env-a"), { wrapper: harness.Wrapper });
    const requests = () =>
      harness.paramsOf("providers.fallbackPolicy.previewTierGroups");
    await waitFor(() => expect(requests()).toHaveLength(2));
    rerender(view("env-b"));
    await waitFor(() => expect(requests()).toHaveLength(4));
    viewer.id = "user-other";
    rerender(view("env-b"));
    await waitFor(() => expect(requests()).toHaveLength(6));
    expect(
      requests().filter((params) => {
        const parsed =
          providersFallbackPolicyPreviewTierGroupsRequestSchema.safeParse(
            params,
          );
        return parsed.success && parsed.data.blocked !== undefined;
      }),
    ).toHaveLength(3);
    expect(
      hostIdsOf(harness, "providers.fallbackPolicy.previewTierGroups"),
    ).toEqual(Array.from({ length: 6 }, () => localHostId));
  });

  it("does not show the prior viewer's in-flight count while the next count is pending", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    recordNegotiatedHostManifest(localHostId, {
      "providers.fallbackPolicy.get": { major: 1, minor: 1 },
    });
    const response = (
      inFlightCount: number,
    ): ProvidersFallbackPolicyGetResponse => ({
      policy: policyOf(false),
      storedPolicyUnreadable: false,
      inFlightCount,
      source: "own",
    });
    const nextCount =
      Promise.withResolvers<ProvidersFallbackPolicyGetResponse>();
    let reads = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "providers.fallbackPolicy.get": () => {
        reads += 1;
        return reads === 1 ? response(7) : nextCount.promise;
      },
    });
    const client =
      requireTeamHostClient().createRequesterForHostId(localHostId);
    function CountProbe() {
      const query = useFallbackInFlightCountQueryForClient(client, viewer.id);
      return query.data === undefined ? null : (
        <p>{query.data.inFlightCount}</p>
      );
    }
    const view = () => (
      <HostRuntimeContext.Provider
        value={{
          ...requireTeamEnvironmentAuthnBinding(),
          hostId: localHostId,
          hostClient: client,
        }}
      >
        <CountProbe />
      </HostRuntimeContext.Provider>
    );
    const rendered = render(view(), { wrapper: harness.Wrapper });

    expect(await screen.findByText("7")).toBeTruthy();
    viewer.id = "user-other";
    rendered.rerender(view());
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(screen.queryByText("7")).toBeNull();

    await act(async () => {
      nextCount.resolve(response(2));
      await nextCount.promise;
    });
    expect(await screen.findByText("2")).toBeTruthy();
  });

  it("saves the displayed revision without previewing through a remote computer", async () => {
    recordNegotiatedHostManifest(host.hostId, {
      "providers.fallbackPolicy.previewTierGroups": { major: 1, minor: 1 },
    });
    let current = routing(true, 9);
    const putReceived = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [current] }),
      "environment.host.list": () => ({ hosts: [host] }),
      "environment.configuration.items.put": () => {
        putReceived.resolve();
        current = routing(false, 10);
        return {
          outcome: "conflict",
          current: { revision: 10, changedBy: "Grace", changedAt: 2 },
        };
      },
    });
    const viewing = renderHook(
      () => ({
        scope: useTeamViewingHost(),
        physicalId: useReactiveLocalHostId(),
      }),
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      expect(viewing.result.current.physicalId).toBeNull();
      expect(viewing.result.current.scope.viewingHost?.hostId).toBe(
        host.hostId,
      );
      expect(viewing.result.current.scope.client).not.toBeNull();
      expect(viewing.result.current.scope.client?.getActiveHostId()).toBe(
        host.hostId,
      );
    });
    render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });

    const toggle = await screen.findByRole("switch", {
      name: "Route automatically",
    });
    expect(toggle).toHaveProperty("ariaChecked", "true");
    expect(screen.queryByRole("button", { name: "Test a model" })).toBeNull();
    expect(
      harness.paramsOf("providers.fallbackPolicy.previewTierGroups"),
    ).toHaveLength(0);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await putReceived.promise;
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        value: { document: policyOf(false) },
        revision: 9,
        from: null,
      },
    ]);
    expect(
      await screen.findByText("Changed by Grace a moment ago"),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "Route automatically" }),
      ).toHaveProperty("ariaChecked", "false");
    });
    for (const method of NATIVE_ROUTING_WRITES) {
      expect(harness.paramsOf(method)).toHaveLength(0);
    }
  });

  it("confirms resetting the saved Team policy before deleting its service row", async () => {
    const deleteReceived = Promise.withResolvers<void>();
    const deleteCompleted = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [routing(true, 9)],
      }),
      "environment.host.list": () => ({ hosts: [host] }),
      "environment.configuration.items.delete": () => {
        deleteReceived.resolve();
        return { outcome: "saved", revision: null };
      },
    });
    const stopObservingDelete = harness.queryClient
      .getMutationCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "success" &&
          event.mutation.options.mutationKey?.[0] ===
            "environment.configuration.items.delete"
        )
          deleteCompleted.resolve();
      });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    fireEvent.click(
      await screen.findByRole("button", { name: "Reset model routing" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Reset this team's model routing?"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Removes all of this team's model routing settings. Each computer then uses its own defaults.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));

    await deleteReceived.promise;
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual([
      {
        environmentId: "env-a",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        revision: 9,
      },
    ]);
    await deleteCompleted.promise;
    stopObservingDelete();
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    for (const method of NATIVE_ROUTING_WRITES) {
      expect(harness.paramsOf(method)).toHaveLength(0);
    }
  });

  it("creates the selected environment's first valid routing tier without a computer", async () => {
    const putReceived = Promise.withResolvers<void>();
    const putCompleted = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [] }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
      "environment.configuration.items.put": () => {
        putReceived.resolve();
        return { outcome: "saved", revision: 1 };
      },
    });
    const stopObservingPut = harness.queryClient
      .getMutationCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "success" &&
          event.mutation.options.mutationKey?.[0] ===
            "environment.configuration.items.put"
        )
          putCompleted.resolve();
      });
    render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });

    await screen.findByTestId("settings-fallback-tier-groups");
    const addTierButton = await tierGroups().findByRole("button", {
      name: "Add tier",
    });
    expect(addTierButton).toBeTruthy();
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(
      screen.getByText(
        "Each computer uses its default model tiers until you save a tier here.",
      ),
    ).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: "Route automatically" });
    expect(toggle).toHaveProperty("ariaChecked", "true");
    expect(screen.queryByText(/Model tiers need a host running/)).toBeNull();
    expect(
      tierGroups().queryByRole("button", { name: "Test a model" }),
    ).toBeNull();
    expect(
      tierGroups().queryByRole("button", {
        name: "Restore the default tiers",
      }),
    ).toBeNull();
    expect(
      tierGroups().queryByRole("button", { name: "Reset model routing" }),
    ).toBeNull();
    expect(screen.queryByText(/No tiers yet/)).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveProperty("ariaChecked", "false");
    expect(saveButton).toHaveProperty("disabled", true);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
    expect(harness.paramsOf("providers.fallbackPolicy.get")).toHaveLength(0);
    expect(screen.queryByText(/in progress right now/)).toBeNull();

    await addFirstValidTier(addTierButton);
    expect(saveButton).toHaveProperty("disabled", false);
    fireEvent.click(saveButton);

    await putReceived.promise;
    const [request] = harness.paramsOf("environment.configuration.items.put");
    expect(request).toMatchObject({
      environmentId: "env-a",
      kind: "fallback_policy",
      key: "fallback",
      os: null,
      revision: null,
      from: null,
      value: {
        document: {
          enabled: false,
          tierGroups: [
            {
              candidates: [
                {
                  harnessId: "claude",
                  modelFamily: "*sonnet*",
                  reasoningEffort: null,
                },
              ],
            },
          ],
        },
      },
    });
    await putCompleted.promise;
    stopObservingPut();
    expect(
      harness.paramsOf("providers.fallbackPolicy.previewTierGroups"),
    ).toHaveLength(0);
    for (const method of NATIVE_ROUTING_WRITES) {
      expect(harness.paramsOf(method)).toHaveLength(0);
    }
  });

  it("does not let an old tier-removal Undo restore a first draft after Reset", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [] }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
    });
    render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });

    await screen.findByTestId("settings-fallback-tier-groups");
    const addTierButton = await tierGroups().findByRole("button", {
      name: "Add tier",
    });
    fireEvent.click(
      screen.getByRole("switch", { name: "Route automatically" }),
    );
    await addFirstValidTier(addTierButton);
    fireEvent.click(tierGroups().getByRole("button", { name: "Delete tier" }));

    const deletion = routingToasts.success.mock.calls.find(([message]) =>
      message.startsWith("Deleted "),
    );
    if (deletion === undefined)
      throw new Error("tier deletion did not offer Undo");

    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    act(() => {
      deletion[1].action.onClick();
    });

    expect(tierGroups().getByRole("button", { name: "Add tier" })).toBeTruthy();
    expect(
      tierGroups().queryByRole("button", { name: "Delete tier" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });

  it("saves a changed setting from the selected environment's saved empty-tier policy at its revision", async () => {
    const emptyTierPolicy: FallbackPolicy = {
      ...policyOf(false),
      tierGroups: [],
      defaultTierGroupId: null,
    };
    const putReceived = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "fallback_policy",
            key: "fallback",
            revision: 23,
            value: { document: emptyTierPolicy },
          }),
        ],
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
      "environment.configuration.items.put": () => {
        putReceived.resolve();
        return { outcome: "saved", revision: 24 };
      },
    });
    render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });

    const toggle = await screen.findByRole("switch", {
      name: "Route automatically",
    });
    expect(toggle).toHaveProperty("ariaChecked", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveProperty("ariaChecked", "true");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await putReceived.promise;
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        value: { document: { ...emptyTierPolicy, enabled: true } },
        revision: 23,
        from: null,
      },
    ]);
  });

  it("reloads the policy after a first-create conflict and saves at its revision", async () => {
    const gracePolicy: FallbackPolicy = {
      ...policyOf(false),
      tierGroups: [
        {
          id: "grace",
          candidates: [
            {
              harnessId: "claude",
              modelFamily: "grace-only",
              reasoningEffort: null,
            },
          ],
        },
      ],
      defaultTierGroupId: "grace",
    };
    let currentItem: EnvironmentConfigurationItem | null = null;
    let writes = 0;
    const createReceived = Promise.withResolvers<void>();
    const updateReceived = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: currentItem === null ? [] : [currentItem],
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
      "environment.configuration.items.put": () => {
        writes += 1;
        if (writes === 1) {
          createReceived.resolve();
          currentItem = configurationItem({
            kind: "fallback_policy",
            key: "fallback",
            revision: 1,
            value: { document: gracePolicy },
          });
          return {
            outcome: "conflict",
            current: { revision: 1, changedBy: "Grace", changedAt: 2 },
          };
        }
        updateReceived.resolve();
        return { outcome: "saved", revision: 2 };
      },
    });
    render(<FallbackSettingsPanel />, { wrapper: harness.Wrapper });

    await screen.findByTestId("settings-fallback-tier-groups");
    const addTierButton = await tierGroups().findByRole("button", {
      name: "Add tier",
    });
    await addFirstValidTier(addTierButton);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await createReceived.promise;
    const [request] = harness.paramsOf("environment.configuration.items.put");
    expect(request).toMatchObject({
      environmentId: "env-a",
      kind: "fallback_policy",
      key: "fallback",
      revision: null,
    });
    expect(
      await screen.findByText("Changed by Grace a moment ago"),
    ).toBeTruthy();
    await screen.findByRole("combobox", { name: /grace-only/u });
    const toggle = await screen.findByRole("switch", {
      name: "Route automatically",
    });
    expect(toggle).toHaveProperty("ariaChecked", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveProperty("ariaChecked", "true");
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await updateReceived.promise;
    const [createRequest, updateRequest] = harness.paramsOf(
      "environment.configuration.items.put",
    );
    expect(createRequest).toMatchObject({ revision: null });
    expect(updateRequest).toMatchObject({
      environmentId: "env-a",
      kind: "fallback_policy",
      key: "fallback",
      revision: 1,
      value: {
        document: {
          ...gracePolicy,
          enabled: true,
        },
      },
    });
  });

  it("places disabled ladder steps before notify so they stay movable and save before notify when re-enabled", async () => {
    const partialLadderPolicy: FallbackPolicy = {
      ...policyOf(true),
      ladder: ["tier", "wait", "notify"],
    };
    const putReceived = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "fallback_policy",
            key: "fallback",
            revision: 9,
            value: { document: partialLadderPolicy },
          }),
        ],
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
      "environment.configuration.items.put": () => {
        putReceived.resolve();
        return { outcome: "saved", revision: 10 };
      },
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    const list = await screen.findByRole("list", {
      name: "Try these in order",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining("An equivalent model on another provider"),
      expect.stringContaining("Wait for the limit to reset"),
      expect.stringContaining("Another account on the same provider"),
      expect.stringContaining("Notify me"),
    ]);

    const moveProfileUp = screen.getByRole("button", {
      name: "Move Another account on the same provider up",
    });
    expect(moveProfileUp).toHaveProperty("disabled", false);
    fireEvent.click(moveProfileUp);
    fireEvent.click(
      screen.getByRole("switch", {
        name: "Another account on the same provider - run this step",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await putReceived.promise;
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        value: {
          document: {
            ...partialLadderPolicy,
            ladder: ["tier", "profile", "wait", "notify"],
          },
        },
        revision: 9,
        from: null,
      },
    ]);
  });

  it("promotes a step stored after an early notify above notify when toggled off and back on", async () => {
    const earlyNotifyPolicy: FallbackPolicy = {
      ...policyOf(true),
      ladder: ["profile", "notify", "tier"],
    };
    const putReceived = Promise.withResolvers<void>();
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "fallback_policy",
            key: "fallback",
            revision: 9,
            value: { document: earlyNotifyPolicy },
          }),
        ],
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
      "environment.configuration.items.put": () => {
        putReceived.resolve();
        return { outcome: "saved", revision: 10 };
      },
    });
    render(<TeamModelRouting />, { wrapper: harness.Wrapper });

    const tierSwitch = await screen.findByRole("switch", {
      name: "An equivalent model on another provider - run this step",
    });
    fireEvent.click(tierSwitch);
    fireEvent.click(tierSwitch);

    const list = screen.getByRole("list", { name: "Try these in order" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining("Another account on the same provider"),
      expect.stringContaining("Wait for the limit to reset"),
      expect.stringContaining("An equivalent model on another provider"),
      expect.stringContaining("Notify me"),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await putReceived.promise;
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        value: {
          document: {
            ...earlyNotifyPolicy,
            ladder: ["profile", "tier", "notify"],
          },
        },
        revision: 9,
        from: null,
      },
    ]);
  });
});
