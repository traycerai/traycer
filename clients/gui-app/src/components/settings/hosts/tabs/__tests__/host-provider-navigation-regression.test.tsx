import "../../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useEnvironmentOverrideHosts } from "@/components/settings/environment/environment-host-controls-model";
import { SetForOneHostButton } from "@/components/settings/environment/environment-host-controls";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import * as hostScope from "@/components/settings/host-scope/use-host-scope";
import { HostVariablesTab } from "../host-variables-tab";
import { HostSaveFeedbackProvider } from "../providers/host-env-segment";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { hostProviderHasExistingAuth } from "../host-provider-standing";
import { resolveCloudProviderEnabled } from "@/hooks/environment/use-provider-environment-items";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import {
  useHostsPageStore,
  type HostProviderSegment,
} from "@/stores/settings/hosts-page-store";
import {
  configurationItem,
  mountSignedInTeamPage,
  poolSource,
  registerBorrowableRemoteSession,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  TEAM_TEST_VIEWER,
  resetTeamPageHarness,
  teamPageSignedIn,
  admitCurrentUserToTeamWindow,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import { useHostLiveReadiness } from "@/components/settings/hosts/tabs/providers/use-host-live-readiness";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useHostsPageStore.getState().reset();
});

const OFFLINE_HOST = { ...reachableHost, hostId: "host-b", reachable: false };

async function renderOfflineProviderTab() {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => [
      configurationItem({
        kind: "provider_enabled",
        key: "codex",
        value: { enabled: false },
      }),
    ]),
    "environment.host.list": () => ({ hosts: [OFFLINE_HOST] }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  const { providerId, segment, focusKey, selectProvider } =
    useHostsPageStore.getState();
  render(
    <HostProvidersTab
      environmentId="env-a"
      hostId={OFFLINE_HOST.hostId}
      canEdit
      providerId={providerId}
      segment={segment}
      focusKey={focusKey}
      onSelect={selectProvider}
    />,
    { wrapper: harness.Wrapper },
  );
}

describe("HostProvidersTab navigation regressions", () => {
  it("keeps a Differs target on its unavailable provider and explains that provider", async () => {
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => [
        configurationItem({
          kind: "provider_enabled",
          key: "opencode",
          value: { enabled: false },
        }),
      ]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={reachableHost.hostId}
        canEdit
        providerId="opencode"
        segment="model-providers"
        focusKey="opencode:deepseek"
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    expect(await screen.findByText(/Enable OpenCode/)).toBeTruthy();
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });

  it("uses one roving tab stop, supports arrows and Home/End, and associates the panel", async () => {
    const user = userEvent.setup();
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => [
        configurationItem({
          kind: "provider_enabled",
          key: "opencode",
          value: { enabled: true },
        }),
      ]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(<ControlledHostProvidersTab />, { wrapper: harness.Wrapper });

    const first = await screen.findByRole("tab", {
      name: "CLI & Args",
      selected: true,
    });
    const tabs = screen.getAllByRole("tab");
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([first]);
    first.focus();
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Skills", selected: true }),
    );
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(first);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(tabs.at(-1));
    await user.keyboard("{ArrowRight}{ArrowRight}");
    const envTab = screen.getByRole("tab", { name: "Env", selected: true });
    const panel = screen.getByRole("tabpanel", { name: "Env" });
    expect(envTab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(envTab.id);

    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.click(screen.getByRole("menuitem", { name: /OpenCode/ }));
    await waitFor(() => expect(document.activeElement).toBe(envTab));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Permissions", selected: true }),
    );
  });

  it("focuses the command reviewer once and leaves later focus alone", async () => {
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={reachableHost.hostId}
        canEdit
        providerId="claude-code"
        segment="permissions"
        focusKey="provider_auto_judge"
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    const selector = await screen.findByRole("combobox", {
      name: "Who reviews Claude Code's commands",
    });
    await waitFor(() => expect(document.activeElement).toBe(selector));
    const trigger = screen.getByTestId("host-provider-menu-trigger");
    trigger.focus();
    await harness.queryClient.invalidateQueries();
    expect(document.activeElement).toBe(trigger);
  });

  it("Env destination keeps OpenCode from Set for one host when the host has no OpenCode auth", async () => {
    useHostsPageStore.getState().openTarget({
      hostId: OFFLINE_HOST.hostId,
      tab: "providers",
      providerId: "opencode",
      segment: "env",
      focusKey: null,
      returnTo: {
        section: "providers",
        label: "Providers · OpenCode",
        providerId: "opencode",
      },
      hostFilter: null,
      hostFilterLabel: null,
    });

    await renderOfflineProviderTab();

    expect(
      (await screen.findByText(/Enable OpenCode/)).getAttribute("role"),
    ).toBe("status");
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });

  it("falls back to an enabled CLI for a remembered Model Providers segment on another host", async () => {
    useHostsPageStore.getState().selectTab("providers");
    useHostsPageStore.getState().selectProvider("opencode", "model-providers");
    useHostsPageStore.getState().noteDetailHost(OFFLINE_HOST.hostId);

    await renderOfflineProviderTab();

    expect(
      await screen.findByRole("tabpanel", { name: "CLI & Args" }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("host-provider-menu-trigger").textContent,
    ).toContain("Claude Code");
  });

  it("Env destination lets an ordinary remembered OpenCode choice fall back to Claude Code", async () => {
    useHostsPageStore.getState().selectTab("providers");
    useHostsPageStore.getState().selectProvider("opencode", "env");

    await renderOfflineProviderTab();

    expect(await screen.findByRole("tabpanel", { name: "Env" })).toBeTruthy();
    expect(
      screen.getByTestId("host-provider-menu-trigger").textContent,
    ).toContain("Claude Code");
  });
});

it("distinguishes same-name team members without Hosts page or scope rows", async () => {
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    providerHandlers(() => []),
  );
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
    jsonEnvironmentAnswer({
      hosts: [
        { hostId: "sbx-build1111", hostName: "Build" },
        { hostId: "sbx-build2222", hostName: "Build" },
        { hostId: "sbx-build3333", hostName: "the host" },
        { hostId: "sbx-build4444", hostName: null },
      ].map(({ hostId, hostName }) => ({
        hostId,
        hostName,
        hostKind: "sandbox",
        // The visible row collides only with the unnamed member's fallback.
        sandboxState: hostId === "sbx-build3333" ? "awake" : "destroying",
        reportedAt: 1,
        online: false,
        purgePending: false,
        items: [],
      })),
    }),
  );

  const { result } = renderHook(useEnvironmentOverrideHosts, {
    wrapper: harness.Wrapper,
  });
  await waitFor(() => {
    expect(result.current.map((host) => host.displayName)).toEqual([
      "Build · 1111",
      "Build · 2222",
      "the host · 3333",
      "the host · 4444",
    ]);
  });
});

it("focuses the macOS-only REGION field on arrival at Beta when its directory platform is null", async () => {
  const alpha = hostScopeOptionFixture({
    hostId: "host-a",
    name: "Alpha",
    platform: "linux-x64",
  });
  const beta = hostScopeOptionFixture({
    hostId: "host-b",
    name: "Beta",
    isLocalMachine: false,
    isActive: false,
  });
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => [
      configurationItem({
        kind: "variable",
        key: "REGION",
        os: "macos",
        value: { value: "west" },
      }),
    ]),
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: beta.hostId,
          hostLabel: beta.name,
          hostPlatform: null,
        },
      ],
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );

  const { result } = renderHook(
    () =>
      useConfigurationHostListQuery({
        environmentId: "env-a",
        enabled: true,
        poll: false,
      }),
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => {
    expect(result.current.data?.hosts).toMatchObject([
      { hostId: beta.hostId, hostPlatform: null },
    ]);
  });

  const scope = vi
    .spyOn(hostScope, "useHostScopeFor")
    .mockReturnValue(hostScopeFixture({ host: alpha, hosts: [alpha, beta] }));
  try {
    render(
      <HostSaveFeedbackProvider
        feedback={null}
        arrival={{
          arrival: {
            token: 1,
            environmentId: "env-a",
            tab: "variables",
            fromHostId: alpha.hostId,
            hostId: beta.hostId,
            field: { providerId: null, kind: "variable", key: "REGION" },
          },
          consumeArrival: vi.fn(),
        }}
      >
        <HostVariablesTab
          environmentId="env-a"
          hostId={beta.hostId}
          canEdit
          focusKey={null}
        />
      </HostSaveFeedbackProvider>,
      { wrapper: harness.Wrapper },
    );
    const field = await screen.findByLabelText("Value for REGION on Beta");
    expect(field).toHaveProperty("value", "west");
    await waitFor(() => expect(document.activeElement).toBe(field));
  } finally {
    scope.mockRestore();
  }
});

it("blocks a suspended sandbox with a borrowable session before its configuration record arrives", async () => {
  const { hostId } = reachableHost;
  let sandboxState: string | null = "suspended";
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    providerHandlers(() => []),
  );
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/hosts",
    (request) =>
      jsonEnvironmentAnswer({
        hosts:
          new URL(request.url).searchParams.get("include") === "inventory"
            ? [{ hostId, purgePending: false, sandboxState }]
            : [],
      }),
  );
  registerBorrowableRemoteSession(hostId);

  const { result } = renderHook(
    () => useHostLiveReadiness({ environmentId: "env-a", hostId }),
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => {
    expect(result.current).toMatchObject({
      liveReadable: false,
      client: null,
      isSandbox: true,
      sandboxState: "suspended",
    });
  });

  for (const state of ["awake", null]) {
    sandboxState = state;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: hostOverrideQueryKeys.inventory("env-a", TEAM_TEST_VIEWER),
      });
    });
    await waitFor(() => {
      expect(result.current).toMatchObject({
        liveReadable: true,
        isSandbox: state !== null,
        sandboxState: state,
      });
      expect(result.current.client).not.toBeNull();
    });
  }
});

function ControlledHostProvidersTab() {
  const [selection, setSelection] = useState<{
    providerId: string;
    segment: HostProviderSegment;
  }>({ providerId: "claude-code", segment: "cli" });
  return (
    <HostProvidersTab
      environmentId="env-a"
      hostId={reachableHost.hostId}
      canEdit
      providerId={selection.providerId}
      segment={selection.segment}
      focusKey={null}
      onSelect={(providerId, segment) => setSelection({ providerId, segment })}
    />
  );
}

describe("host provider standing when a key read fails", () => {
  it("keeps a signed-in provider available unless it is explicitly disabled", () => {
    const hasExistingAuth = hostProviderHasExistingAuth({
      providerId: "openrouter",
      items: [],
      itemsReady: true,
      plans: [],
      secrets: [],
      keyRecords: null,
      liveSignedIn: true,
    });

    expect(
      resolveCloudProviderEnabled({
        providerId: "openrouter",
        items: [],
        hasExistingAuth,
      }),
    ).toBe(true);

    const item = configurationItem({
      kind: "provider_enabled",
      key: "openrouter",
      value: { enabled: false },
    });

    expect(
      resolveCloudProviderEnabled({
        providerId: "openrouter",
        items: [item],
        hasExistingAuth,
      }),
    ).toBe(false);
  });
});

describe("local host picker labels", () => {
  it("uses This computer for an off-macOS local host when there is no field summary", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Linux computer",
            hostPlatform: "linux",
          },
          {
            ...reachableHost,
            hostId: "host-linux-peer",
            hostLabel: "Linux peer",
            hostPlatform: "linux",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    render(
      <SetForOneHostButton
        tab="providers"
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        returnTo={{
          section: "providers",
          label: "Providers",
          providerId: "claude-code",
        }}
        scope={{
          kinds: ["cli_path"],
          exactKey: null,
          keyPrefix: null,
          keys: null,
          envOs: null,
        }}
        hostFilterLabel="Claude Code"
        providerOff={false}
        providerDisplayName="Claude Code"
        selectedOs="linux"
      />,
      { wrapper: harness.Wrapper },
    );

    const user = userEvent.setup();
    await user.click(await screen.findByTestId("set-for-one-host-button"));
    const status = "Linux · This computer";
    const row = await screen.findByRole("menuitem", {
      name: /Linux · This computer/,
    });
    expect(row.textContent.indexOf(status)).toBeGreaterThan(0);
  });
});
