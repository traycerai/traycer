import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentHostBinding,
  EnvironmentMembersResponseV12,
} from "@traycer/protocol/host/environment/contracts";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { EnvironmentPolicy } from "@/components/settings/environment/team-permissions";
import { PermissionsSettingsPanel } from "@/components/settings/panels/permissions-settings-panel";
import { TeamVariablesAndShells } from "@/components/settings/environment/team-variables-and-shells";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  configurationItem,
  hostIdsOf,
  mountTeamPageOnPoolBuild,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamHostBoundary,
} from "./team-configuration-test-support";

const hostScopeState = vi.hoisted((): { hostId: string | null } => ({
  hostId: null,
}));
const physicalHostState = vi.hoisted((): { hostId: string | null } => ({
  hostId: null,
}));

// A team page reads its hosts from the host list; this window's own host
// scope has no hosts here.
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { mockRemoteHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const useHostScope = () => {
    const hostId = hostScopeState.hostId;
    const host =
      hostId === null
        ? null
        : hostScopeOptionFixture({ hostId, name: "Local computer" });
    return hostScopeFixture({
      host,
      hosts:
        host === null
          ? []
          : [
              host,
              hostScopeOptionFixture({
                hostId: mockRemoteHostEntry.hostId,
                name: "Studio",
                isLocalMachine: false,
              }),
            ],
    });
  };
  return {
    useHostScope,
    useHostScopeFor: useHostScope,
    usePersonalHostScope: useHostScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => physicalHostState.hostId,
}));

// The tier plan is frozen per process from the build; this file's build has a pool.
beforeAll(() => {
  settleProcessHostRpcTierPlan(poolEntry);
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  hostScopeState.hostId = null;
  physicalHostState.hostId = null;
  resetSettingsOpenIntentForTests();
  resetNegotiatedManifests();
});

const environmentList = {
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
  ],
};

const members: EnvironmentMembersResponseV12 = {
  members: [
    {
      userId: "u-1",
      displayName: "Ada",
      email: "ada@acme.test",
      avatarUrl: null,
      effectiveRole: "admin",
      linkedPlan: false,
      inviteState: "accepted",
      invitedAddress: null,
    },
  ],
  nextCursor: null,
  legacyRoleNoticeSeenAt: null,
  legacyMembers: [],
};

const environmentsForIntent = {
  environments: [
    ...environmentList.environments,
    {
      environmentId: "env-b",
      ownerKind: "organization" as const,
      ownerId: "team-b",
      roomId: "room-b",
      label: "Beta",
      effectiveRole: "viewer" as const,
      kind: "team" as const,
      hostCount: 1,
      providerHandle: "handle-b",
    },
    {
      environmentId: "env-c",
      ownerKind: "organization" as const,
      ownerId: "team-c",
      roomId: "room-c",
      label: "Gamma",
      effectiveRole: "viewer" as const,
      kind: "team" as const,
      hostCount: 0,
      providerHandle: "handle-c",
    },
  ],
};

function bindingForTeam(
  hostId: string,
  environmentId: string,
  teamId: string,
  label: string,
): EnvironmentHostBinding {
  return {
    hostId,
    environment: {
      environmentId,
      ownerKind: "organization",
      ownerId: teamId,
      roomId: `room-${teamId.slice(-1)}`,
      label,
    },
    explicit: true,
    enrolledByUserId: "user-me",
    canUnbind: false,
  };
}

function removeSurfaceHost(): void {
  useSelectionAuthorityStore.getState().reset();
  teamHostBoundary.client =
    requireTeamHostClient().createRequesterForHostId(null);
  expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
  expect(requireTeamHostClient().getActiveHostId()).toBeNull();
}

describe("team pages on a build with a server pool", () => {
  it("reads items through authn and team membership from the pool without a surface host", async () => {
    const harness = mountTeamPageOnPoolBuild(poolSource("viewer"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "auto_policy",
            key: "policy",
            value: { body: "Allow reads" },
          }),
        ],
      }),
      "environment.members": () => members,
      "environment.list": () => environmentList,
    });
    removeSurfaceHost();
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    expect(await screen.findByText("Ada can change this.")).toBeTruthy();
    await waitFor(() => {
      expect(harness.paramsOf("environment.list")).not.toHaveLength(0);
    });
    expect(harness.paramsOf("environment.configuration.items")).toEqual(
      expect.arrayContaining([{ environmentId: "env-a" }]),
    );
    expect(hostIdsOf(harness, "environment.configuration.items")).toEqual([]);
    for (const method of ["environment.members", "environment.list"]) {
      expect(harness.paramsOf(method)).not.toHaveLength(0);
      expect(hostIdsOf(harness, method)).toEqual([]);
    }
  });

  it("reads the host reports from the pool", async () => {
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.host.list": () => ({ hosts: [] }),
    });
    renderHook(
      () =>
        useHostsRunningConfiguration(
          { kind: "team", environmentId: "env-a" },
          true,
        ),
      { wrapper: harness.Wrapper },
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.host.list")).not.toHaveLength(0);
    });
    expect(hostIdsOf(harness, "environment.host.list")).toEqual([]);
  });

  it("rereads pool environment membership after a forbidden authn item save without a surface host", async () => {
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "variable",
            key: "NODE_ENV",
            os: "any",
            value: { value: "production" },
          }),
        ],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "forbidden",
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
    });
    removeSurfaceHost();
    render(<TeamVariablesAndShells />, { wrapper: harness.Wrapper });

    const value = await screen.findByLabelText("Value for NODE_ENV");
    const listReadsBefore = harness.paramsOf("environment.list").length;
    await userEvent.clear(value);
    await userEvent.type(value, "staging");
    fireEvent.blur(value);

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            environmentId: "env-a",
            kind: "variable",
            key: "NODE_ENV",
          }),
        ]),
      );
      expect(hostIdsOf(harness, "environment.configuration.items.put")).toEqual(
        [],
      );
      expect(harness.paramsOf("environment.list").length).toBeGreaterThan(
        listReadsBefore,
      );
    });
    expect(hostIdsOf(harness, "environment.list")).toEqual([]);
  });

  it("keeps Team policy and Browser available when the selected environment has no computer", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "auto_policy",
            key: "policy",
            value: { body: "Allow reads" },
          }),
          configurationItem({
            kind: "browser_agent_access",
            key: "browser",
            value: { enabled: true },
          }),
        ],
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
    });
    removeSurfaceHost();
    render(<PermissionsSettingsPanel />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByTestId("permissions-tab-rules"));
    expect(
      (await screen.findByRole("textbox", { name: "Approval policy" }))
        .textContent,
    ).toContain("Allow reads");
    await userEvent.click(screen.getByTestId("permissions-tab-browser"));
    expect(
      await screen.findByRole("switch", {
        name: "Let agents use the in-app browser",
      }),
    ).toHaveProperty("ariaChecked", "true");

    expect(harness.paramsOf("environment.configuration.items")).toEqual(
      expect.arrayContaining([{ environmentId: "env-a" }]),
    );
    expect(hostIdsOf(harness, "environment.configuration.items")).toEqual([]);
    expect(hostIdsOf(harness, "environment.host.list")).toEqual([]);
    expect(harness.paramsOf("autoJudge.get")).toHaveLength(0);
    expect(harness.paramsOf("autoJudge.listRecent")).toHaveLength(0);
    expect(harness.paramsOf("config.browser.get")).toHaveLength(0);
  });

  it("keeps a visited Browser switch mounted while its Team save is pending", async () => {
    const put = Promise.withResolvers<{
      outcome: "saved";
      revision: number;
    }>();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPageOnPoolBuild(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "browser_agent_access",
            key: "browser",
            value: { enabled: false },
            revision: 11,
          }),
        ],
      }),
      "environment.configuration.items.put": () => put.promise,
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentList,
    });
    removeSurfaceHost();
    render(<PermissionsSettingsPanel />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByTestId("permissions-tab-browser"));
    const browserSwitch = await screen.findByRole("switch", {
      name: "Let agents use the in-app browser",
    });
    await userEvent.click(browserSwitch);
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({
          environmentId: "env-a",
          kind: "browser_agent_access",
          key: "browser",
          revision: 11,
          value: { enabled: true },
        }),
      ]);
    });
    await userEvent.click(screen.getByTestId("permissions-tab-rules"));
    expect(
      await screen.findByRole("textbox", { name: "Approval policy" }),
    ).toBeTruthy();
    await userEvent.click(screen.getByTestId("permissions-tab-browser"));
    expect(
      screen.getByRole("switch", {
        name: "Let agents use the in-app browser",
      }),
    ).toHaveProperty("disabled", true);
    expect(harness.queryClient.isMutating()).toBeGreaterThan(0);
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "browser_agent_access",
        key: "browser",
        os: null,
        value: { enabled: true },
        revision: 11,
        from: null,
      },
    ]);

    put.resolve({ outcome: "saved", revision: 12 });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
  });

  it("does not let a matched Team Viewer save a Judge selection", async () => {
    const hostId = mockLocalHostEntry.hostId;
    hostScopeState.hostId = hostId;
    physicalHostState.hostId = hostId;
    recordNegotiatedHostMethods(hostId, [
      "environment.status",
      "autoJudge.get",
      "autoJudge.set",
    ]);
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPageOnPoolBuild(poolSource("viewer"), {
      "environment.configuration.items": () => ({ items: [] }),
      "environment.host.list": () => ({
        hosts: [
          {
            hostId,
            hostLabel: "Local computer",
            hostPlatform: "darwin",
            enrolledByUserId: "user-me",
            kind: "team",
            boundAt: 1,
            reachable: true,
            lastReportedAt: 1,
            hasLocalRow: false,
            applied: [],
          },
        ],
      }),
      "environment.list": () => environmentList,
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
        }),
      "environment.binding.read": () => ({
        hostId,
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
      }),
      "autoJudge.get": () => ({ selection: null }),
      "autoJudge.set": () => ({ saved: true }),
    });
    teamHostBoundary.client =
      requireTeamHostClient().createRequesterForHostId(hostId);
    render(<PermissionsSettingsPanel />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByTestId("permissions-tab-judge"));
    await waitFor(() => {
      expect(harness.paramsOf("environment.binding.read")).toEqual([
        { hostId },
      ]);
    });
    const chooseJudge = await screen.findByRole("radio", {
      name: "A model you pick",
    });
    expect(chooseJudge).toHaveProperty("disabled", true);
    await userEvent.click(chooseJudge);
    expect(harness.paramsOf("autoJudge.set")).toHaveLength(0);
    expect(hostIdsOf(harness, "autoJudge.get")).toEqual([hostId]);
  });

  it("follows a remote Viewer shortcut through the bound Team page and keeps a later pick", async () => {
    const physicalHostId = mockLocalHostEntry.hostId;
    const remoteHostId = mockRemoteHostEntry.hostId;
    hostScopeState.hostId = physicalHostId;
    physicalHostState.hostId = physicalHostId;
    recordNegotiatedHostMethods(physicalHostId, [
      "environment.status",
      "autoJudge.get",
      "autoJudge.set",
    ]);
    recordNegotiatedHostMethods(remoteHostId, ["environment.status"]);
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const binding = Promise.withResolvers<EnvironmentHostBinding>();
    const harness = mountTeamPageOnPoolBuild(poolSource("viewer"), {
      "environment.configuration.items": ({ environmentId }) => ({
        items: [
          configurationItem({
            kind: "auto_policy",
            key: "policy",
            value: { body: `Policy for ${environmentId}` },
          }),
        ],
      }),
      "environment.host.list": () => ({ hosts: [] }),
      "environment.list": () => environmentsForIntent,
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
        }),
      "environment.binding.read": ({ hostId }) =>
        hostId === remoteHostId
          ? binding.promise
          : bindingForTeam(hostId, "env-a", "team-a", "Acme"),
      "autoJudge.get": () => ({ selection: null }),
      "autoJudge.set": () => ({ saved: true }),
    });
    armSettingsOpenIntent({
      section: "permissions",
      tab: "judge",
      draft: null,
      hostId: remoteHostId,
      resetToGeneral: false,
    });
    render(
      <PersonalPageFrame section="permissions">
        <PermissionsSettingsPanel />
      </PersonalPageFrame>,
      { wrapper: harness.Wrapper },
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.binding.read")).toContainEqual({
        hostId: remoteHostId,
      });
    });
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "team",
        environmentId: "env-c",
      });
    });
    await act(async () => {
      binding.resolve(bindingForTeam(remoteHostId, "env-b", "team-b", "Beta"));
      await binding.promise;
    });
    await userEvent.click(await screen.findByTestId("permissions-tab-rules"));

    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-c",
      });
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(harness.paramsOf("environment.configuration.items")).toContainEqual({
        environmentId: "env-c",
      });
    });
    expect(screen.queryByTestId("judge-body")).toBeNull();
    expect(hostIdsOf(harness, "autoJudge.get")).toEqual([]);
    expect(hostIdsOf(harness, "autoJudge.set")).toEqual([]);
    expect(await screen.findByText("Policy for env-c")).toBeTruthy();
  });
});
