import {
  ALL_METHODS,
  handlers as mcpHandlers,
  openConnectorAuthorization,
} from "./environment-mcp-servers-test-support";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState as useRoleState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { ConfigurationVariableEditor } from "@/components/settings/environment/configuration-variable-editor";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { OnHostOnlyServersLine } from "@/components/settings/environment/on-host-only-entries";
import { TeamViewingHostBinding } from "@/components/settings/environment/team-viewing-host-binding";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { environmentMutationKeys } from "@/lib/query-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import type { openHostPage as openHostPageFn } from "@/stores/settings/hosts-page-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_ACTION_SNAPSHOT,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  windowHostBoundary,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  handlers as providerHandlers,
  railButton,
} from "./team-providers-test-support";

type CapturedHostPageTarget = Parameters<typeof openHostPageFn>[0];

const openHostCalls = vi.hoisted((): { calls: CapturedHostPageTarget[] } => ({
  calls: [],
}));

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/settings/hosts-page-store")
  >()),
  openHostPage: (target: CapturedHostPageTarget) => {
    openHostCalls.calls.push(target);
  },
}));
vi.mock("@/components/settings/secrets/secret-row", () => ({
  SecretRow: () => null,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  openHostCalls.calls.length = 0;
  windowHostBoundary.hostId = null;
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSkillsPickStore.setState({ pick: null });
  resetTeamPageHarness();
});

function seedLegacyProfileRecords(
  harness: TeamPageHarness,
  environmentId: string,
  profileSyncEnabled: boolean,
): void {
  const viewerId = useAuthStore.getState().contextMetadata?.userId ?? "";
  const queryKey = cloudProviderKeyKeys.records(
    viewerId,
    harness.auth.getIdentityGeneration(),
    environmentId,
  );
  harness.queryClient.setQueryDefaults(queryKey, { staleTime: Infinity });
  harness.queryClient.setQueryData<EnvironmentProfileRecords>(queryKey, {
    profileSyncEnabled,
    providers: [],
    removedProfiles: [],
    providerKeys: [],
    accountAliases: [],
  });
}

function twoSkillList(): SkillList {
  return {
    reviewer: false,
    newSkillsFrozen: false,
    skills: [
      {
        skillId: "skill-release",
        owner: { kind: "team", name: "Acme", environmentId: "env-a" },
        frozen: false,
        mode: "self_evolving",
        source: null,
        reviewer: false,
        shared: null,
        followsBuiltIn: null,
        usedInstead: null,
        builtIn: null,
        inUse: {
          version: "v1",
          name: "release-guide",
          description: "Release runbook",
          places: [{ kind: "environment" }],
          changedAt: 1,
          by: null,
        },
        waiting: [],
      },
      {
        skillId: "skill-deploy",
        owner: { kind: "team", name: "Acme", environmentId: "env-a" },
        frozen: false,
        mode: "self_evolving",
        source: null,
        reviewer: false,
        shared: null,
        followsBuiltIn: null,
        usedInstead: null,
        builtIn: null,
        inUse: {
          version: "v1",
          name: "deploy-checks",
          description: "Deploy runbook",
          places: [{ kind: "environment" }],
          changedAt: 2,
          by: null,
        },
        waiting: [],
      },
    ],
  };
}

describe("OS-scoped diffs, #6571 Connectors split, #6420 Skills, Viewer & demotion, CSS tokens", () => {
  it("attaches OS-scoped Differs on … › only to the matching (key, os) row and scopes Set for one host by OS", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "variable",
        key: "API_URL",
        os: "any",
        value: { value: "https://any.example" },
        revision: 1,
      }),
      configurationItem({
        kind: "variable",
        key: "API_URL",
        os: "linux",
        value: { value: "https://linux.example" },
        revision: 2,
      }),
      configurationItem({
        kind: "variable",
        key: "FALLBACK_VAR",
        os: "any",
        value: { value: "fallback" },
        revision: 3,
      }),
      configurationItem({
        kind: "env_override",
        key: "claude:DEBUG",
        os: "any",
        value: { value: "0" },
        revision: 4,
      }),
      configurationItem({
        kind: "env_override",
        key: "claude:DEBUG",
        os: "linux",
        value: { value: "1" },
        revision: 5,
      }),
    ];
    const hosts = [
      {
        ...reachableHost,
        hostId: "host-linux",
        hostLabel: "Linux box",
        hostPlatform: "linux" as const,
      },
      {
        ...reachableHost,
        hostId: "host-linux-2",
        hostLabel: "Linux worker",
        hostPlatform: "linux" as const,
      },
      {
        ...reachableHost,
        hostId: "host-mac",
        hostLabel: "Mac studio",
        hostPlatform: "darwin" as const,
      },
    ];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({ hosts }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedLegacyProfileRecords(harness, "env-a", false);

    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-linux",
              overrideRevision: "4",
              entries: [
                { kind: "variable", key: "API_URL", effectiveEnvOs: "linux" },
                {
                  kind: "env_override",
                  key: "claude:DEBUG",
                  effectiveEnvOs: "linux",
                },
              ],
            },
            {
              hostId: "host-mac",
              overrideRevision: "2",
              entries: [
                {
                  kind: "variable",
                  key: "FALLBACK_VAR",
                  effectiveEnvOs: "any",
                },
              ],
            },
          ],
        }),
    );

    const user = userEvent.setup();
    render(<ShellSettingsPanel />, { wrapper: harness.Wrapper });

    // On "All operating systems" (any), FALLBACK_VAR ("any") matches Mac studio and
    // API_URL ("linux", badged Linux) matches Linux box, while API_URL ("any") gets no link.
    await screen.findAllByTestId("differs-on-link");
    const listItems = screen.getAllByRole("listitem");
    const apiAnyRow = listItems.find(
      (item) =>
        within(item).queryByDisplayValue("API_URL") !== null &&
        within(item).queryByText("Linux") === null,
    );
    const apiLinuxRow = listItems.find(
      (item) =>
        within(item).queryByDisplayValue("API_URL") !== null &&
        within(item).queryByText("Linux") !== null,
    );
    const fallbackRow = listItems.find(
      (item) => within(item).queryByDisplayValue("FALLBACK_VAR") !== null,
    );
    if (!apiAnyRow || !apiLinuxRow || !fallbackRow) {
      throw new Error(
        "Expected API_URL (any), API_URL (linux), and FALLBACK_VAR rows",
      );
    }
    expect(within(apiAnyRow).queryByTestId("differs-on-link")).toBeNull();
    expect(
      within(apiLinuxRow).getByTestId("differs-on-link").textContent,
    ).toContain("Differs on Linux box");
    expect(
      within(fallbackRow).getByTestId("differs-on-link").textContent,
    ).toContain("Differs on Mac studio");

    // Switch ConfigurationOsPicker to Linux -> only API_URL ("linux") shows Differs on Linux box.
    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));

    const linuxApiRow = screen.getByRole("listitem", { name: "API_URL" });
    expect(
      within(linuxApiRow).getByDisplayValue("https://linux.example"),
    ).toBeTruthy();
    expect(screen.queryByDisplayValue("https://any.example")).toBeNull();
    const linuxLink = screen.getByTestId("differs-on-link");
    expect(linuxApiRow.contains(linuxLink)).toBe(true);
    expect(linuxLink.textContent).toContain("Differs on Linux box");
    await user.click(linuxLink);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-linux",
      tab: "variables",
      focusKey: "API_URL",
      hostFilter: ["host-linux"],
      hostFilterLabel: "API_URL",
    });

    // Set for one host on the Linux OS tab scopes and labels hosts by OS ("Other Linux hosts").
    await user.click(screen.getByTestId("set-for-one-host-button"));
    expect(await screen.findByText("Other Linux hosts")).toBeTruthy();
    expect(screen.getByText("Linux worker")).toBeTruthy();
    expect(screen.queryByText("Mac studio")).toBeNull();
    await user.keyboard("{Escape}");

    // Check EnvironmentProviderSource -> Claude Code -> Env OS-scoped Differs on … ›.
    cleanup();
    openHostCalls.calls.length = 0;
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await user.click(railButton("Claude Code"));
    await user.click(screen.getByRole("tab", { name: "Env" }));
    const initialEnvItems = screen.getAllByRole("listitem");
    const debugAnyRow = initialEnvItems.find(
      (item) =>
        within(item).queryByDisplayValue("DEBUG") !== null &&
        within(item).queryByText("Linux") === null,
    );
    const debugLinuxRow = initialEnvItems.find(
      (item) =>
        within(item).queryByDisplayValue("DEBUG") !== null &&
        within(item).queryByText("Linux") !== null,
    );
    if (!debugAnyRow || !debugLinuxRow) {
      throw new Error("Expected DEBUG (any) and DEBUG (linux) rows");
    }
    expect(within(debugAnyRow).queryByTestId("differs-on-link")).toBeNull();
    expect(
      within(debugLinuxRow).getByTestId("differs-on-link").textContent,
    ).toContain("Differs on Linux box");

    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "macOS" }));
    expect(screen.queryByTestId("differs-on-link")).toBeNull();

    await user.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await user.click(await screen.findByRole("option", { name: "Linux" }));
    const envDiffLink = await screen.findByTestId("differs-on-link");
    expect(envDiffLink.textContent).toContain("Differs on Linux box");
    await user.click(envDiffLink);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-linux",
      tab: "providers",
      providerId: "claude-code",
      segment: "env",
      focusKey: "DEBUG",
      hostFilter: ["host-linux"],
      hostFilterLabel: "Claude Code · DEBUG",
    });
  });

  it("handles #6571 Connectors tools vs bot-only split, visit mode omissions, and OnHostOnlyServersLine C6 routing", async () => {
    negotiateMethods(ALL_METHODS);
    openConnectorAuthorization.mockResolvedValue(undefined);
    const toolsServer = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: "github",
    });
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...mcpHandlers({ servers: () => [toolsServer], hostServers: [] }),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: "host-a", hostLabel: "Mac" },
          { ...reachableHost, hostId: "host-b", hostLabel: "Linux" },
        ],
      }),
    });
    vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
      hosts: [
        {
          ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
          hostId: "host-a",
          displayName: "Mac",
        },
        {
          ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
          hostId: "host-b",
          displayName: "Linux",
        },
      ],
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "github",
            tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            events: null,
            actionSnapshot: GITHUB_ACTION_SNAPSHOT,
          },
          {
            catalogueId: "slack",
            tools: null,
            events: {
              status: "connected",
              installs: [
                {
                  id: "11111111-1111-4111-8111-111111111111",
                  environmentId: "env-a",
                  provider: "slack",
                  vendorAccountId: null,
                  vendorAccountLabel: null,
                  botAddress: null,
                  status: "connected",
                  statusReason: null,
                },
              ],
            },
            actionSnapshot: {
              tools: null,
              install: {
                installKey: "11111111-1111-4111-8111-111111111111",
                ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                credentialRevision: 1,
              },
            },
          },
        ],
      }),
    }));
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-a",
              overrideRevision: "1",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: `claude:${SELECTED_TOOLS_SERVER_ID}`,
                  effectiveEnvOs: null,
                },
                {
                  kind: "mcp_server_toggle",
                  key: "claude:srv-slack-only",
                  effectiveEnvOs: null,
                },
              ],
            },
          ],
        }),
    );

    const user = userEvent.setup();
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await screen.findByTestId("set-for-one-host-button");
    await screen.findByText("Slack");
    await waitFor(() => {
      // Only the tools server ("github") gets Differs on … ›; Slack (tools === null) renders in the catalogue without it.
      expect(screen.getAllByTestId("differs-on-link")).toHaveLength(1);
    });
    const links = screen.getAllByTestId("differs-on-link");
    await user.click(links[0]);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-a",
      tab: "providers",
      providerId: "claude-code",
      segment: "connectors",
      focusKey: SELECTED_TOOLS_SERVER_ID,
      hostFilter: ["host-a"],
      returnTo: {
        section: "mcp-servers",
        label: "Connectors",
        providerId: null,
      },
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
        hostName: "Mac",
      },
    });

    // Picker menu shows "Claude Code · GitHub" (never service-only srv-slack-only) and opens Claude Code + focusKey.
    openHostCalls.calls.length = 0;
    await user.click(screen.getByTestId("set-for-one-host-button"));
    const macMenu = await within(document.body).findByRole("menuitem", {
      name: /Mac/,
    });
    expect(macMenu.textContent).toContain("Claude Code · github");
    expect(macMenu.textContent).not.toContain("srv-slack-only");
    await user.click(macMenu);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-a",
      tab: "providers",
      providerId: "claude-code",
      segment: "connectors",
      focusKey: SELECTED_TOOLS_SERVER_ID,
      hostFilter: null,
      returnTo: {
        section: "mcp-servers",
        label: "Connectors",
        providerId: null,
      },
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
        hostName: "Mac",
      },
    });

    // Visit mode omits both Set for one host and Differs on … ›.
    cleanup();
    openHostCalls.calls.length = 0;
    render(
      <ConnectorSettingsVisit
        intent={{
          catalogueId: "github",
          returnTo: {
            kind: "chat",
            environmentId: "env-a",
            taskId: "t1",
            chatId: "c1",
            hostId: "host-a",
          },
        }}
        onConnected={() => undefined}
        onReturn={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    await screen.findByRole("button", { name: "Continue in browser" });
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();
    expect(screen.queryByTestId("differs-on-link")).toBeNull();

    // C6: OnHostOnlyServersLine navigates to Hosts -> host -> Providers -> Connectors.
    cleanup();
    openHostCalls.calls.length = 0;
    const hostOnlyHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...mcpHandlers({
        servers: () => [],
        hostServers: [hostMcpServer("local-only", [])],
      }),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: "host-a", hostLabel: "Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    windowHostBoundary.hostId = "host-a";

    render(
      <TeamViewingHostBinding unavailable={null}>
        <OnHostOnlyServersLine providers={["codex"]} environmentNames={[]} />
      </TeamViewingHostBinding>,
      { wrapper: hostOnlyHarness.Wrapper },
    );

    const openLink = await screen.findByRole("button", {
      name: /See it on Codex/,
    });
    await user.click(openLink);
    expect(openHostCalls.calls[0]).toEqual({
      hostId: "host-a",
      tab: "providers",
      providerId: "codex",
      segment: "connectors",
      focusKey: null,
      returnTo: {
        section: "mcp-servers",
        label: "Connectors",
        providerId: null,
      },
      hostFilter: null,
      hostFilterLabel: null,
    });

    // E26: Repeated connector across two providers, custom host_mcp_server, service-only exclusion, and zero extra host RPCs.
    cleanup();
    openHostCalls.calls.length = 0;
    let offlineHostRpcCalls = 0;
    const githubCatalogueServer = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: "github",
      transport: "http",
      url: "https://api.githubcopilot.com/mcp/",
    });
    const multiHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...mcpHandlers({
        servers: () => [githubCatalogueServer],
        hostServers: [],
      }),
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "provider_enabled",
            key: "codex",
            value: { enabled: true },
            revision: 1,
          }),
          configurationItem({
            kind: "provider_enabled",
            key: "claude",
            value: { enabled: true },
            revision: 2,
          }),
          configurationItem({
            kind: "provider_enabled",
            key: "opencode",
            value: { enabled: true },
            revision: 3,
          }),
        ],
      }),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: "host-repeated",
            hostLabel: "Repeated Linux",
            reachable: false,
          },
          {
            ...reachableHost,
            hostId: "host-custom",
            hostLabel: "Custom Linux",
            reachable: false,
          },
          {
            ...reachableHost,
            hostId: "host-service-only",
            hostLabel: "Slack Only Mac",
            reachable: false,
          },
        ],
      }),
      "providers.list": () => {
        offlineHostRpcCalls += 1;
        throw new Error("offline host must not be dialed");
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    multiHarness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "github",
            tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            events: null,
            actionSnapshot: GITHUB_ACTION_SNAPSHOT,
          },
          {
            catalogueId: "slack",
            tools: null,
            events: { status: "connected", installs: [] },
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    multiHarness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-repeated",
              overrideRevision: "2",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: `opencode:${SELECTED_TOOLS_SERVER_ID}`,
                  effectiveEnvOs: null,
                },
                {
                  kind: "mcp_server_toggle",
                  key: `claude:${SELECTED_TOOLS_SERVER_ID}`,
                  effectiveEnvOs: null,
                },
              ],
            },
            {
              hostId: "host-custom",
              overrideRevision: "1",
              entries: [
                {
                  kind: "host_mcp_server",
                  key: "claude:local-postgres",
                  effectiveEnvOs: null,
                },
              ],
            },
            {
              hostId: "host-service-only",
              overrideRevision: "1",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: "claude:srv-slack-only",
                  effectiveEnvOs: null,
                },
              ],
            },
          ],
        }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: multiHarness.Wrapper });
    const rowDiffLink = await screen.findByTestId("differs-on-link");
    // Deterministically resolves claude-code ahead of opencode while keeping full hostFilter.
    await user.click(rowDiffLink);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-repeated",
      tab: "providers",
      providerId: "claude-code",
      segment: "connectors",
      focusKey: SELECTED_TOOLS_SERVER_ID,
      hostFilter: ["host-repeated"],
      hostFilterLabel: "GitHub",
      returnTo: {
        section: "mcp-servers",
        label: "Connectors",
        providerId: null,
      },
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
        hostName: "Repeated Linux",
      },
    });

    openHostCalls.calls.length = 0;
    await user.click(screen.getByTestId("set-for-one-host-button"));
    // Only host-repeated and host-custom differ (host-service-only has only bot-only srv-slack-only).
    expect(await within(document.body).findByText("Differs on 2")).toBeTruthy();
    const repeatedMenu = within(document.body).getByRole("menuitem", {
      name: /Repeated Linux/,
    });
    expect(repeatedMenu.textContent).toContain(
      "Claude Code · GitHub, OpenCode · GitHub",
    );
    const customMenu = within(document.body).getByRole("menuitem", {
      name: /Custom Linux/,
    });
    expect(customMenu.textContent).toContain("Claude Code · local-postgres");
    const slackOnlyMenu = within(document.body).getByRole("menuitem", {
      name: /Slack Only Mac/,
    });
    expect(slackOnlyMenu.textContent).not.toContain("srv-slack-only");

    await user.click(customMenu);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-custom",
      tab: "providers",
      providerId: "claude-code",
      segment: "connectors",
      focusKey: "local-postgres",
      hostFilter: null,
      returnTo: {
        section: "mcp-servers",
        label: "Connectors",
        providerId: null,
      },
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
        hostName: "Custom Linux",
      },
    });
    expect(offlineHostRpcCalls).toBe(0);

    // Delayed environment.host.list + stale non-member first ID on Connectors: withholds DiffersOnLink until membership resolves, then resolves providerId for the confirmed member actually opened.
    cleanup();
    openHostCalls.calls.length = 0;
    let releaseConnectorHosts = (): void => {
      throw new Error("connector environment.host.list was not waiting");
    };
    const connectorHostsGate = new Promise<void>((resolve) => {
      releaseConnectorHosts = resolve;
    });
    const delayedConnectors = mountSignedInTeamPage(poolSource("editor"), {
      ...mcpHandlers({
        servers: () => [githubCatalogueServer],
        hostServers: [],
      }),
      "environment.host.list": async () => {
        await connectorHostsGate;
        return {
          hosts: [
            {
              ...reachableHost,
              hostId: "host-offline-linux",
              hostLabel: "Offline Linux",
              reachable: false,
            },
          ],
        };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    delayedConnectors.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "github",
              tools: {
                status: "connected",
                serverId: SELECTED_TOOLS_SERVER_ID,
              },
              events: null,
              actionSnapshot: GITHUB_ACTION_SNAPSHOT,
            },
          ],
        }),
      }),
    );
    delayedConnectors.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-stale-codex",
              overrideRevision: "1",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: `codex:${SELECTED_TOOLS_SERVER_ID}`,
                  effectiveEnvOs: null,
                },
              ],
            },
            {
              hostId: "host-offline-linux",
              overrideRevision: "2",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: `claude:${SELECTED_TOOLS_SERVER_ID}`,
                  effectiveEnvOs: null,
                },
              ],
            },
          ],
        }),
    );

    vi.useFakeTimers();
    try {
      render(<EnvironmentMcpServersPage />, {
        wrapper: delayedConnectors.Wrapper,
      });
      const summaryKey = hostOverrideQueryKeys.summary(
        "env-a",
        TEAM_TEST_VIEWER,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText("GitHub")).toBeTruthy();
      expect(
        delayedConnectors.queryClient.getQueryData(summaryKey),
      ).toMatchObject([
        { hostId: "host-stale-codex" },
        { hostId: "host-offline-linux" },
      ]);
      expect(screen.queryByTestId("differs-on-link")).toBeNull();

      await act(async () => {
        releaseConnectorHosts();
        await vi.advanceTimersByTimeAsync(1);
      });
      const delayedLink = screen.getByTestId("differs-on-link");
      expect(delayedLink.textContent).toContain("Differs on Offline Linux");
      fireEvent.click(delayedLink);
    } finally {
      releaseConnectorHosts();
    }
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-offline-linux",
      tab: "providers",
      providerId: "claude-code",
      segment: "connectors",
      focusKey: SELECTED_TOOLS_SERVER_ID,
      hostFilter: ["host-offline-linux"],
      hostFilterLabel: "GitHub",
      confirmedPlacement: {
        configuration: { kind: "team", environmentId: "env-a" },
        hostName: "Offline Linux",
      },
    });
  });

  it("gates Skills Set for one host and Differs on … › strictly to cloud environment picks and filters live by Search skills", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...mcpHandlers({ servers: () => [], hostServers: [] }),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: "host-a", hostLabel: "Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    vi.spyOn(harness.auth, "skillsRequest").mockImplementation((route) =>
      Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify(
          route === "list" ? twoSkillList() : { skills: [] },
        ),
      }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-a",
              overrideRevision: "1",
              entries: [
                {
                  kind: "skill_provider_toggle",
                  key: "claude:store:skill-release",
                  effectiveEnvOs: null,
                },
              ],
            },
          ],
        }),
    );

    const user = userEvent.setup();
    const view = render(<SkillsSettingsPage />, { wrapper: harness.Wrapper });

    await screen.findByTestId("set-for-one-host-button");
    expect(await screen.findByTestId("differs-on-link")).toBeTruthy();

    // Live Search skills filters rows cleanly.
    const search = screen.getByRole("searchbox", { name: "Search skills" });
    await user.type(search, "deploy");
    expect(screen.queryByRole("button", { name: /^release-guide/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^deploy-checks/ })).toBeTruthy();
    await user.clear(search);

    // Switching pick to Task omits Set for one host and Differs on … ›.
    act(() => {
      useSkillsPickStore.getState().setPick({
        kind: "task",
        taskId: "task-1",
        name: "Build task",
        environment: { environmentId: "env-a", name: "Acme", personal: false },
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();
      expect(screen.queryByTestId("differs-on-link")).toBeNull();
    });

    const returnToTeam = async () => {
      act(() => {
        useSkillsPickStore.setState({ pick: null });
      });
      await screen.findByTestId("set-for-one-host-button");
      await screen.findByTestId("differs-on-link");
    };
    await returnToTeam();
    // Switching to Bot pick also omits Set for one host and Differs on … ›.
    act(() => {
      useSkillsPickStore.getState().setPick({
        kind: "bot",
        taskId: "task-1",
        chatId: "bot-1",
        name: "Helper bot",
        appearance: null,
        taskName: null,
        environment: { environmentId: "env-a", name: "Acme", personal: false },
      });
    });
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();
    expect(screen.queryByTestId("differs-on-link")).toBeNull();

    await returnToTeam();
    act(() => {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "host-a", hostName: "Mac" },
      });
      view.rerender(
        <ConfigurationSourceContext.Provider value={{ kind: "host" }}>
          <SkillsSettingsPage />
        </ConfigurationSourceContext.Provider>,
      );
    });
    await screen.findByText("The skills each coding agent can use.");
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();
    expect(screen.queryByTestId("differs-on-link")).toBeNull();
  });

  it("enforces Viewer read-only across Providers & Connectors and blocks writes on mid-session demotion", async () => {
    negotiateMethods(ALL_METHODS);
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "codex",
        value: { enabled: false },
        revision: 1,
      }),
    ];
    const harness = mountSignedInTeamPage(poolSource("viewer"), {
      ...mcpHandlers({ servers: () => [], hostServers: [] }),
      "environment.configuration.items": () => ({ items }),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: "host-a", hostLabel: "Mac" },
          { ...reachableHost, hostId: "host-b", hostLabel: "Linux" },
        ],
      }),
    });
    vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
      hosts: [
        {
          ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
          hostId: "host-a",
          displayName: "Mac",
        },
        {
          ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
          hostId: "host-b",
          displayName: "Linux",
        },
      ],
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedLegacyProfileRecords(harness, "env-a", true);
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "github",
            tools: { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
          {
            catalogueId: "discord",
            tools: null,
            events: { status: "disconnected", installs: [] },
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));

    const user = userEvent.setup();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(railButton("Codex")).toBeTruthy();
    });
    await user.click(railButton("Codex"));
    await user.click(screen.getByRole("tab", { name: "CLI & Args" }));
    expect(screen.getByTestId("provider-off-hint").textContent).toBe(
      "Codex is off in Acme.",
    );
    expect(screen.getByTestId("set-for-one-host-off").textContent).toContain(
      "View one host",
    );

    await user.click(railButton("Cursor"));
    expect(
      screen.getByRole("button", { name: "Create an API key" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("API key")).toHaveProperty("disabled", true);

    cleanup();
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    for (const name of ["GitHub", "Discord"]) {
      const row = (await screen.findByText(name)).closest("li");
      if (row === null) throw new Error(`Missing ${name} connector row`);
      expect(within(row).getByText("Not connected")).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();

    // Mid-session demotion via useCanEditConfigurationNow flips Editor -> Viewer and blocks writes.
    cleanup();
    const demotePuts: unknown[] = [];
    const editorHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.configuration.items.put": (params) => {
        demotePuts.push(params);
        return { outcome: "saved" as const, revision: 2 };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    function DemotablePanel() {
      const [source, setSource] = useStateSource("editor");
      return (
        <ConfigurationSourceContext.Provider value={source}>
          <button
            type="button"
            data-testid="demote-to-viewer"
            onClick={() => setSource("viewer")}
          >
            Demote
          </button>
          <CloudProviderOptionsGroups
            environmentId="env-a"
            providerId="claude-code"
            items={[]}
            canEdit
            mode={{
              kind: "environment",
              hosts: [],
              summary: undefined,
              returnTo: {
                section: "providers",
                label: "Providers",
                providerId: "claude-code",
              },
            }}
          />
          <ConfigurationVariableEditor
            items={[
              configurationItem({
                kind: "variable",
                key: "KEEP",
                os: "any",
                value: { value: "1" },
                revision: 1,
              }),
            ]}
            kind="variable"
            os="any"
            providerId={null}
            writes={{
              pending: null,
              changedAgain: null,
              failure: null,
              drafts: [],
              checking: false,
              write: () => Promise.resolve(),
              writeOnUnmount: () => Promise.resolve(),
              retry: () => undefined,
              updateDraft: () => undefined,
              discardDraft: () => undefined,
            }}
            renderDetails={() => null}
          />
        </ConfigurationSourceContext.Provider>
      );
    }
    render(<DemotablePanel />, { wrapper: editorHarness.Wrapper });

    const subagentsSwitch = screen.getByTestId(
      "cloud-provider-native-subagents-switch",
    );
    expect(subagentsSwitch).toHaveProperty("disabled", false);

    await user.click(subagentsSwitch);
    const writes = () =>
      editorHarness.queryClient.getMutationCache().findAll({
        mutationKey: environmentMutationKeys.configurationItemsPut(),
        exact: true,
      });
    await waitFor(() => {
      expect(writes().map((write) => write.state.status)).toEqual(["success"]);
      expect(subagentsSwitch).toHaveProperty("disabled", false);
    });
    expect(demotePuts).toMatchObject([
      {
        kind: "provider_options",
        key: "claude",
        value: { nativeSubagents: false },
      },
    ]);

    // Keep the control enabled to exercise the live role check at dispatch.
    await user.click(screen.getByTestId("demote-to-viewer"));
    vi.useFakeTimers();
    fireEvent.click(subagentsSwitch);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(writes().map((write) => write.state.status)).toEqual([
      "success",
      "error",
    ]);
    expect(demotePuts).toHaveLength(1);
  });

  it("defines light & dark semantic oklch override tokens without #1e1e2e and keeps 2px focus rings in host-overrides.css", () => {
    const cssPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../host-overrides.css",
    );
    const css = readFileSync(cssPath, "utf8");

    expect(css).not.toMatch(/#1e1e2e/i);
    const rootBlock = /:root\s*\{([^}]+)\}/u.exec(css)?.[1] ?? "";
    const darkBlock = /\.dark[^{]*\{([^}]+)\}/u.exec(css)?.[1] ?? "";

    const requiredTokens = [
      "--override-accent",
      "--override-accent-ink",
      "--override-badge-bg",
      "--override-badge-fg",
      "--override-focus-ring",
    ] as const;

    for (const token of requiredTokens) {
      expect(rootBlock).toMatch(new RegExp(`${token}\\s*:\\s*oklch\\(`, "u"));
      expect(darkBlock).toMatch(new RegExp(`${token}\\s*:\\s*oklch\\(`, "u"));
    }

    expect(css).toMatch(
      /:focus-visible\s*\{[^{}]*\boutline\s*:\s*2px\s+solid\s+var\(--override-focus-ring\)/u,
    );
    expect(css).toMatch(
      /:focus-within\s*\{[^{}]*\boutline\s*:\s*2px\s+solid\s+var\(--override-focus-ring\)/u,
    );
  });
});

function useStateSource(
  initial: "editor" | "viewer",
): readonly [ConfigurationSource, (next: "editor" | "viewer") => void] {
  const [role, setRole] = useRoleState(initial);
  return [poolSource(role), setRole];
}
