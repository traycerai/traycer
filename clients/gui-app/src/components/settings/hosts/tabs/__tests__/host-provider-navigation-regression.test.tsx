import { setPhoneLayoutOnly } from "@/lib/mobile-app";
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
import { useEnvironmentOverrideHosts } from "@/components/settings/environment/environment-host-controls-model";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import * as hostScope from "@/components/settings/host-scope/use-host-scope";
import { HostVariablesTab } from "../host-variables-tab";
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
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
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
  setPhoneLayoutOnly(false);
  cleanup();
  resetTeamPageHarness();
  useHostsPageStore.getState().reset();
});

describe("HostProvidersTab navigation regressions", () => {
  it("holds a remembered provider selection while its standing read is pending", async () => {
    const plans = Promise.withResolvers<{
      plans: {
        profileId: string;
        harness: string;
        status: "linked";
        linkedBy: { name: string; you: boolean };
      }[];
    }>();
    const onSelect = vi.fn();
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => [
        configurationItem({
          kind: "provider_enabled",
          key: "claude",
          value: { enabled: true },
        }),
      ]),
      "environment.plans.list": () => plans.promise,
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(
      <HostProvidersTab
        remembered
        environmentId="env-a"
        hostId={reachableHost.hostId}
        canEdit
        providerId="cursor"
        segment="env"
        focusKey={null}
        onSelect={onSelect}
      />,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
    expect(await screen.findByText("Loading providers…")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => {
      plans.resolve({
        plans: [
          {
            profileId: "plan-cursor",
            harness: "cursor",
            status: "linked",
            linkedBy: { name: "Ada", you: true },
          },
        ],
      });
      await plans.promise;
    });
    expect(
      await screen.findByRole("tab", { name: "Env", selected: true }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /^Cursor/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps an environment host selection on its unavailable provider and explains that provider", async () => {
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

    expect(await screen.findByText(/OpenCode is off/)).toBeTruthy();
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });

  it.each([false, true])(
    "finds a provider and moves keyboard focus into its sections (phone %s)",
    async (phone) => {
      setPhoneLayoutOnly(phone);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...providerHandlers(() =>
          [
            "codex",
            "claude",
            "opencode",
            "amp",
            "cursor",
            "copilot",
            "grok",
          ].map((key) =>
            configurationItem({
              kind: "provider_enabled",
              key,
              value: { enabled: true },
            }),
          ),
        ),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
      });
      await teamPageSignedIn();
      admitCurrentUserToTeamWindow();
      const user = userEvent.setup();
      render(<ControlledHostProvidersTab />, { wrapper: harness.Wrapper });
      if (phone)
        await user.click(await screen.findByTestId("providers-phone-back"));
      const search = await screen.findByRole("textbox", {
        name: "Search providers",
      });
      await user.type(search, "OpenCode");
      const row = screen.getByRole("button", { name: /^OpenCode/ });
      row.focus();
      await user.keyboard("{Enter}");
      const target = phone
        ? await screen.findByRole("combobox", { name: "Section" })
        : await screen.findByRole("tab", { selected: true });
      await waitFor(() => expect(document.activeElement).toBe(target));
    },
  );
  it("falls back when a remembered provider was turned off", async () => {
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
        remembered
        environmentId="env-a"
        hostId={reachableHost.hostId}
        canEdit
        providerId="opencode"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(
      await screen.findByRole("tab", { name: "CLI & Args", selected: true }),
    ).toBeTruthy();
    expect(screen.queryByText(/OpenCode is off/)).toBeNull();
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
    const tablist = screen.getByRole("tablist", { name: "Provider settings" });
    expect(tablist.tabIndex).toBe(0);
    act(() => {
      tablist.focus();
    });
    expect(document.activeElement).toBe(first);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([first]);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Local sign-in", selected: true }),
    );
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Plugins", selected: true }),
    );
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(tabs.at(-1));
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    const envTab = screen.getByRole("tab", { name: "Env", selected: true });
    const panel = screen.getByRole("tabpanel", { name: "Env" });
    expect(envTab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(envTab.id);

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
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: [] }),
    );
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
    const trigger = screen.getByRole("tab", { name: "Env" });
    trigger.focus();
    await harness.queryClient.invalidateQueries();
    expect(document.activeElement).toBe(trigger);
  });
});

it("distinguishes same-name team members without Hosts page or scope rows", async () => {
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    providerHandlers(() => []),
  );
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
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

it("focuses the macOS-only REGION field on a direct link to Beta when its directory platform is null", async () => {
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
      <HostVariablesTab
        environmentId="env-a"
        hostId={beta.hostId}
        canEdit
        focusKey="REGION"
      />,
      { wrapper: harness.Wrapper },
    );
    const field = await screen.findByLabelText("Value for REGION on Beta");
    expect(field).toHaveProperty("value", "west");
    await waitFor(() => expect(document.activeElement).toBe(field));
  } finally {
    scope.mockRestore();
  }
});

it("explains blocked live settings without making a client available", async () => {
  const hostId = "blocked-computer";
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    providerHandlers(() => []),
  );
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  const authority = mountTestSelectionAuthority({
    hosts: [{ hostId, kind: "remote", route: "relay", teamOwned: false }],
    pool: "disabled",
  });
  for (let i = 0; i < 3; i++) authority.failUpgrade(hostId);
  const { result } = renderHook(
    () => useHostLiveReadiness({ environmentId: null, hostId }),
    { wrapper: harness.Wrapper },
  );
  expect(result.current).toMatchObject({
    liveReadable: false,
    client: null,
    offlineNote:
      "Can't reach this host from this network. Live settings need a connection.",
  });
  act(() => {
    authority.reportAbsent(hostId);
  });
  expect(result.current.offlineNote).toContain("Host is offline");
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
