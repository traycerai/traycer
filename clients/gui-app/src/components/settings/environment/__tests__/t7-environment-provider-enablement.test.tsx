import {
  enabledOn,
  mountProvidersPage,
  selectProvider,
} from "./t7-environment-providers-test-support";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  environmentConfigurationItemPutRequestSchema,
  type EnvironmentConfigurationItem,
  type EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { ConfigurationScopePanel } from "@/components/settings/environment/configuration-scope-panel";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { hostQueryKeys, environmentMutationKeys } from "@/lib/query-keys";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { negotiateMethodsOn, reachableHost } from "./mcp-skills-test-support";
import {
  configurationItem,
  hostIdsOf,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  cursorKey,
  railButton,
  railPieces,
} from "./team-providers-test-support";

describe("EnvironmentProviderSource T7 invariants, PROVIDER_PACK_ID, 6 provider_options, permissions & model providers", () => {
  it("retains Claude and Env when a tab click is promoted", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {},
    });
    useSettingsScopeStore.getState().reset();
    const view = render(<EnvironmentProviderSource />, {
      wrapper: harness.Wrapper,
    });

    await screen.findByRole("navigation", { name: "Providers" });
    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");
    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
    await waitFor(() => {
      expect(
        useSettingsScopeStore.getState().entries.providers?.provider,
      ).toEqual({
        providerId: "claude-code",
        segment: "env",
        environmentTab: "env",
      });
    });
    useSettingsScopeStore.getState().beginHandoff();
    view.unmount();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");
    expect(
      await screen.findByRole("tab", { name: "Env", selected: true }),
    ).toBeTruthy();
  });

  it("keeps the selected host and provider through a modal promotion handoff", async () => {
    const harness = await mountProvidersPage({
      items: () => [enabledOn("codex", 1)],
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: "host-scope",
              hostLabel: "Scope host",
            },
          ],
        }),
      },
    });
    useSettingsScopeStore.setState({
      entries: { providers: null, shell: null },
      handoffPending: false,
    });
    const view = render(<EnvironmentProviderSource />, {
      wrapper: harness.Wrapper,
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Choose host" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Scope host/ }),
    );
    expect(useSettingsScopeStore.getState().entries.providers).toMatchObject({
      hostId: "host-scope",
    });
    expect(await screen.findByTestId("host-providers-tab")).toBeTruthy();
    await userEvent.click(railButton("Codex"));
    await userEvent.click(
      await screen.findByRole("tab", { name: "Permissions" }),
    );
    await waitFor(() => {
      expect(
        useSettingsScopeStore.getState().entries.providers?.provider,
      ).toEqual({
        providerId: "codex",
        segment: "permissions",
        environmentTab: null,
      });
    });
    useSettingsScopeStore.getState().beginHandoff();
    view.unmount();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    expect(await screen.findByTestId("host-providers-tab")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scope host" })).toBeTruthy();
    const rail = screen.getByRole("navigation", { name: "Providers" });
    expect(
      within(rail)
        .getByRole("button", { name: /^CodexOn$/ })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.getByRole("tab", { name: "Permissions", selected: true }),
    ).toBeTruthy();
    expect(useSettingsScopeStore.getState().handoffPending).toBe(false);
  });

  it("closes the variable editor when its host leaves during an edit", async () => {
    let member = true;
    const harness = await mountProvidersPage({
      items: () => [
        configurationItem({
          kind: "variable",
          key: "REGION",
          os: "any",
          value: { value: "north" },
        }),
      ],
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: member ? [reachableHost] : [],
        }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: [] }),
    );
    render(
      <ConfigurationScopePanel section="shell" environmentId="env-a">
        {(scope) => (
          <button
            type="button"
            onClick={() => scope.chooseHost(reachableHost.hostId, null)}
          >
            Environment editor
          </button>
        )}
      </ConfigurationScopePanel>,
      { wrapper: harness.Wrapper },
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Environment editor" }),
    );
    const field = await screen.findByLabelText(/Value for REGION/);
    await userEvent.type(field, "west");
    expect(
      await screen.findByRole("button", { name: /^Save for/ }),
    ).toBeTruthy();
    member = false;
    await act(() =>
      harness.queryClient.refetchQueries({
        predicate: (q) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            q.queryKey,
            "environment.host.list",
          ),
      }),
    );
    expect(await screen.findByText(/This host isn’t available/)).toBeTruthy();
    expect(field.isConnected).toBe(false);
    expect(screen.queryByText("Environment editor")).toBeNull();
    expect(harness.cloudRequests.filter((r) => r.method === "PUT")).toEqual([]);
  });

  it("waits for the environment host list before rejecting a remembered host", async () => {
    const hosts = Promise.withResolvers<{ hosts: [] }>();
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {
        "environment.host.list": () => hosts.promise,
      },
    });
    useSettingsScopeStore.getState().reset();
    const view = render(
      <ConfigurationScopePanel section="providers" environmentId="env-a">
        {(scope) => (
          <>
            <button
              type="button"
              onClick={() => scope.chooseHost("removed-host", null)}
            >
              Pick removed host
            </button>
            <div data-testid="editable-host-content">Editable host row</div>
          </>
        )}
      </ConfigurationScopePanel>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Pick removed host" }),
    );
    expect(
      await screen.findByRole("status", { name: "Loading hosts" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Changes apply only to/)).toBeNull();
    expect(screen.queryByTestId("editable-host-content")).toBeNull();
    act(() => hosts.resolve({ hosts: [] }));
    expect(
      await screen.findByText(
        "This host isn’t available. Choose another host.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("editable-host-content")).toBeNull();
    view.unmount();
  });

  it("shows a host-list retry state when the environment host list fails", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {
        "environment.host.list": () => {
          throw new Error("host list unavailable");
        },
      },
    });
    useSettingsScopeStore.getState().reset();
    const view = render(
      <ConfigurationScopePanel section="providers" environmentId="env-a">
        {(scope) => (
          <>
            <button
              type="button"
              onClick={() => scope.chooseHost("removed-host", null)}
            >
              Pick removed host
            </button>
            <div data-testid="editable-host-content">Editable host row</div>
          </>
        )}
      </ConfigurationScopePanel>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Pick removed host" }),
    );
    expect(await screen.findByText("Couldn’t load the hosts.")).toBeTruthy();
    expect(screen.queryByTestId("editable-host-content")).toBeNull();
    expect(screen.queryByText(/Changes apply only to/)).toBeNull();
    view.unmount();
  });

  it("opens the same provider’s CLI tab from its host-only path row", async () => {
    const harness = await mountProvidersPage({
      items: () => [enabledOn("opencode", 1)],
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: "host-linux",
              hostLabel: "Linux box",
              hostPlatform: "linux" as const,
            },
            {
              ...reachableHost,
              hostId: "host-mac",
              hostLabel: "Studio",
              hostPlatform: "darwin" as const,
            },
          ],
        }),
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const pathRow = await screen.findByTestId("environment-cli-path-row");
    await userEvent.click(
      within(pathRow).getByRole("button", { name: "Choose host" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Linux box/ }),
    );
    expect(await screen.findByTestId("host-providers-tab")).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "CLI & Args", selected: true }),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "Linux box",
    );
  });

  it("keeps the provider and mapped Env tab when choosing an OS-matched host", async () => {
    const harness = await mountProvidersPage({
      items: () => [enabledOn("opencode", 1)],
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: "host-linux",
              hostLabel: "Linux box",
              hostPlatform: "linux" as const,
            },
            {
              ...reachableHost,
              hostId: "host-mac",
              hostLabel: "Studio",
              hostPlatform: "darwin" as const,
            },
          ],
        }),
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(screen.getByRole("tab", { name: "Env" }));
    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "Linux" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Choose host" }),
    );
    const linux = await screen.findByRole("menuitem", { name: /Linux box/ });
    expect(screen.queryByRole("menuitem", { name: /Studio/ })).toBeNull();
    await userEvent.click(linux);
    expect(await screen.findByTestId("host-providers-tab")).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Env", selected: true }),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "Linux box",
    );
  });

  it("reads providers.list from every computer and sandbox it can reach and never from an offline one, and enforces provider_enabled defaults + last-enabled guard", async () => {
    const itemsList: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "codex",
        value: { enabled: false },
        revision: 1,
      }),
    ];
    const harness = await mountProvidersPage({
      items: () => itemsList,
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: "host-offline",
              hostLabel: "Offline Mac",
              reachable: false,
            },
            {
              ...reachableHost,
              hostId: "host-b",
              hostLabel: "Unconnected Remote",
              reachable: true,
            },
            {
              ...reachableHost,
              hostId: "host-a",
              hostLabel: "Awake Sandbox",
              kind: "sandbox" as const,
              reachable: true,
            },
          ],
        }),
        "environment.secrets.list": () => ({
          secrets: [cursorKey],
          removed: [],
        }),
        "providers.list": () => ({ providers: [], native: null }),
        "environment.configuration.items.put": () => ({
          outcome: "saved" as const,
          revision: 2,
        }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/hosts",
      (req) => {
        if (new URL(req.url).searchParams.get("include") === "inventory") {
          return jsonEnvironmentAnswer({
            hosts: [
              {
                hostId: "host-offline",
                purgePending: false,
                sandboxState: null,
              },
              {
                hostId: "host-b",
                purgePending: false,
                sandboxState: null,
              },
              {
                hostId: "host-a",
                purgePending: false,
                sandboxState: "awake",
              },
            ],
          });
        }
        return jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-offline",
              hostName: "Offline Mac",
              hostPlatform: "darwin",
              enrolledByUserId: "u-1",
              hostKind: "personal",
              boundAt: 1,
              reportedAt: 1,
              online: false,
              purgePending: false,
              hasLocalRow: false,
              items: [],
            },
            {
              hostId: "host-b",
              hostName: "Unconnected Remote",
              hostPlatform: "darwin",
              enrolledByUserId: "u-1",
              hostKind: "personal",
              boundAt: 1,
              reportedAt: 1,
              online: true,
              purgePending: false,
              hasLocalRow: false,
              items: [],
            },
            {
              hostId: "host-a",
              hostName: "Awake Sandbox",
              hostPlatform: "linux",
              enrolledByUserId: "u-1",
              hostKind: "sandbox",
              boundAt: 1,
              reportedAt: 1,
              online: true,
              purgePending: false,
              hasLocalRow: false,
              items: [],
            },
          ],
        });
      },
    );

    // host-b and the sandbox, host-a, are dialable in the directory and this
    // window has no session with either; host-offline has no route.
    const methods = { "providers.list": { major: 10, minor: 20 } };
    negotiateMethodsOn("host-b", methods);
    negotiateMethodsOn("host-a", methods);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.list").toSorted()).toEqual([
        "host-a",
        "host-b",
      ]);
    });

    // Default-when-no-row rules: claude/antigravity on, traycer off, cursor configured->on, opencode unconfigured->off, codex explicit off.
    expect(
      railButton("Claude Code").getAttribute("data-settings-provider-enabled"),
    ).toBe("true");
    expect(
      railButton("Antigravity").getAttribute("data-settings-provider-enabled"),
    ).toBe("true");
    expect(
      railButton("Cursor").getAttribute("data-settings-provider-enabled"),
    ).toBe("true");
    expect(
      railButton("Traycer").getAttribute("data-settings-provider-enabled"),
    ).toBe("false");
    expect(
      railButton("OpenCode").getAttribute("data-settings-provider-enabled"),
    ).toBe("false");
    const codex = railButton("Codex");
    expect(codex.getAttribute("data-settings-provider-enabled")).toBe("false");
    expect(railPieces("Codex").subtitle).toBe("off");

    // The provider settings stay inert and the scope picker is disabled.
    await userEvent.click(codex);
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const inertBody = document.querySelector("[data-host-override-inert-body]");
    expect(inertBody).not.toBeNull();
    const offHostButton = screen.getByTestId("settings-scope-host-off");
    expect(offHostButton).toHaveProperty("disabled", true);
    expect(
      screen
        .getByTestId("cloud-provider-enabled-switch")
        .closest("[data-host-override-inert-body]"),
    ).toBeNull();

    // Toggling Cursor off writes provider_enabled = false.
    await userEvent.click(railButton("Cursor"));
    await userEvent.click(screen.getByTestId("cloud-provider-enabled-switch"));
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toContainEqual(
        expect.objectContaining({
          kind: "provider_enabled",
          key: "cursor",
          value: { enabled: false },
        }),
      );
    });

    // When only one provider stays enabled (Claude Code), last-enabled guard disables the toggle.
    cleanup();
    resetTeamPageHarness();
    const onlyClaude = [
      configurationItem({
        kind: "provider_enabled",
        key: "codex",
        value: { enabled: false },
        revision: 1,
      }),
      configurationItem({
        kind: "provider_enabled",
        key: "antigravity",
        value: { enabled: false },
        revision: 1,
      }),
    ];
    const lastHarness = await mountProvidersPage({
      items: () => onlyClaude,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: lastHarness.Wrapper });
    await selectProvider("Claude Code");
    const lastSwitch = screen.getByTestId("cloud-provider-enabled-switch");
    expect(lastSwitch).toHaveProperty("disabled", true);
  });

  it("delivers a refused enable write after selecting another provider in the same environment", async () => {
    const refusal = Promise.withResolvers<{ readonly outcome: "forbidden" }>();
    const harness = await mountProvidersPage({
      items: () => [enabledOn("opencode", 1)],
      extraHandlers: {
        "environment.configuration.items.put": () => refusal.promise,
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(screen.getByTestId("cloud-provider-enabled-switch"));
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([
        {
          kind: "provider_enabled",
          key: "opencode",
          value: { enabled: false },
        },
      ]);
    });
    await userEvent.click(railButton("Claude Code"));
    expect(
      screen.getByRole("switch", { name: "Claude Code enabled" }),
    ).toBeTruthy();
    refusal.resolve({ outcome: "forbidden" });
    const refusalMessage = await screen.findByText(
      "You no longer have access to change these settings.",
    );
    expect(refusalMessage.previousElementSibling?.textContent).toBe("OpenCode");
  });

  function droidPuts(harness: TeamPageHarness) {
    return harness
      .paramsOf("environment.configuration.items.put")
      .map((entry) => environmentConfigurationItemPutRequestSchema.parse(entry))
      .filter((put) => put.kind === "provider_enabled" && put.key === "droid");
  }

  it("reads a provider_enabled row the server answers with os null, sticks a Droid press at that revision, and still shows a real conflict", async () => {
    const items: EnvironmentConfigurationItem[] = [
      enabledOn("opencode", 1),
      enabledOn("claude", 5),
      enabledOn("codex", 5),
      enabledOn("antigravity", 5),
      enabledOn("cursor", 5),
      enabledOn("grok", 5),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [
            {
              ...reachableHost,
              hostId: "host-offline",
              hostLabel: "Offline Mac",
              reachable: false,
            },
          ],
        }),
        "environment.configuration.items.put": (raw) => {
          const put = environmentConfigurationItemPutRequestSchema.parse(raw);
          const nextRow = configurationItem({
            kind: put.kind,
            key: put.key,
            os: put.os,
            value: put.value,
            revision: 13,
          });
          const idx = items.findIndex(
            (row) => row.kind === put.kind && row.key === put.key,
          );
          if (idx >= 0) items[idx] = nextRow;
          else items.push(nextRow);
          return { outcome: "saved" as const, revision: 13 };
        },
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: [] }),
    );

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(
        railButton("OpenCode").getAttribute("data-settings-provider-enabled"),
      ).toBe("true");
    });
    expect(railPieces("OpenCode").subtitle).not.toBe("off");

    await userEvent.click(railButton("Droid"));
    const droidSwitch = screen.getByTestId("cloud-provider-enabled-switch");
    expect(droidSwitch.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(droidSwitch);
    await waitFor(() => {
      expect(droidSwitch.getAttribute("aria-checked")).toBe("true");
      expect(droidSwitch.hasAttribute("disabled")).toBe(false);
    });
    expect(
      railButton("Droid").getAttribute("data-settings-provider-enabled"),
    ).toBe("true");
    expect(railPieces("Droid").subtitle).not.toBe("off");
    expect(droidSwitch.parentElement?.textContent).toContain("Enabled");
    expect(screen.queryByText(/Changed by/)).toBeNull();
    expect(droidPuts(harness)).toEqual([
      expect.objectContaining({
        os: null,
        revision: null,
        value: { enabled: true },
      }),
    ]);

    await userEvent.click(droidSwitch);
    await waitFor(() => {
      expect(droidPuts(harness)).toEqual([
        expect.objectContaining({
          os: null,
          revision: null,
          value: { enabled: true },
        }),
        expect.objectContaining({
          os: null,
          revision: 13,
          value: { enabled: false },
        }),
      ]);
    });
    const hostPickerOff = screen.getByTestId("settings-scope-host-off");
    expect(hostPickerOff).toHaveProperty("disabled", true);

    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId="host-offline"
        canEdit
        providerId="opencode"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      const segmentTabs = within(
        screen.getByTestId("host-provider-segments"),
      ).getAllByRole("tab");
      expect(
        segmentTabs.map((tab) => tab.querySelector("span")?.textContent.trim()),
      ).toEqual([
        "Local sign-in",
        "CLI & Args",
        "Env",
        "Permissions",
        "Model Providers",
        "Connectors",
        "Plugins",
      ]);
    });
    expect(
      within(screen.getByTestId("host-providers-tab")).getByText("OpenCode"),
    ).toBeTruthy();
  });

  it("keeps the conflict notice when the server answers a real revision conflict", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "droid",
        value: { enabled: false },
        revision: 5,
      }),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
        "environment.configuration.items.put": () => ({
          outcome: "conflict" as const,
          current: {
            revision: 9,
            changedBy: "Ada",
            changedAt: 1_700_000_000_000,
          },
        }),
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Droid");
    const droidSwitch = screen.getByTestId("cloud-provider-enabled-switch");
    await userEvent.click(droidSwitch);
    expect(await screen.findByText(/Changed by/)).toBeTruthy();
    expect(droidSwitch.getAttribute("aria-checked")).toBe("false");
    expect(droidPuts(harness)[0]).toMatchObject({
      os: null,
      revision: 5,
      value: { enabled: true },
    });
  });

  it("keeps Droid's conflict visible after an older OpenCode write succeeds", async () => {
    const openCodeWrite =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const droidWrite =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const items = [enabledOn("opencode", 4)];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.configuration.items.put": (raw) => {
          const put = environmentConfigurationItemPutRequestSchema.parse(raw);
          return put.key === "opencode"
            ? openCodeWrite.promise
            : droidWrite.promise;
        },
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () => jsonEnvironmentAnswer({ hosts: [] }),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(
      screen.getByRole("switch", { name: "OpenCode enabled" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toMatchObject([{ key: "opencode", value: { enabled: false } }]);
    });
    await userEvent.click(railButton("Droid"));
    await userEvent.click(
      screen.getByRole("switch", { name: "Droid enabled" }),
    );
    await waitFor(() => {
      expect(droidPuts(harness)).toMatchObject([{ value: { enabled: true } }]);
    });
    droidWrite.resolve({ outcome: "conflict", current: null });
    const message = "Changed by another member a moment ago";
    await screen.findByText(message);

    items[0] = configurationItem({
      kind: "provider_enabled",
      key: "opencode",
      value: { enabled: false },
      revision: 6,
    });
    await act(async () => {
      openCodeWrite.resolve({ outcome: "saved", revision: 6 });
      await waitFor(() => {
        const writes = harness.queryClient.getMutationCache().findAll({
          mutationKey: environmentMutationKeys.configurationItemsPut(),
          exact: true,
        });
        expect(writes.map((write) => write.state.data)).toMatchObject([
          { outcome: "saved" },
          { outcome: "conflict" },
        ]);
      });
    });
    expect(screen.queryByText(message)).not.toBeNull();
    await userEvent.click(railButton("OpenCode"));
    expect(screen.getByText(message).previousElementSibling?.textContent).toBe(
      "Droid",
    );
  });
});
