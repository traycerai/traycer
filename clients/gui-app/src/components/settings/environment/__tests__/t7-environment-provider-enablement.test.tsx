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
import { describe, expect, it, vi } from "vitest";
import {
  environmentConfigurationItemPutRequestSchema,
  type EnvironmentConfigurationItem,
  type EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { negotiateMethodsOn, reachableHost } from "./mcp-skills-test-support";
import {
  configurationItem,
  hostIdsOf,
  registerBorrowableRemoteSession,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  cursorKey,
  railButton,
  railPieces,
} from "./team-providers-test-support";

describe("EnvironmentProviderSource T7 invariants, PROVIDER_PACK_ID, 6 provider_options, permissions & model providers", () => {
  it("never dials providers.list across offline/unborrowed computers and suspended sandboxes, and enforces provider_enabled defaults + last-enabled guard", async () => {
    const itemsList: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "codex",
        value: { enabled: false },
        revision: 1,
      }),
    ];
    let providerListCalls = 0;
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
              hostLabel: "Unborrowed Remote",
              reachable: true,
            },
            {
              ...reachableHost,
              hostId: "sb-suspended",
              hostLabel: "Suspended Sandbox",
              kind: "sandbox" as const,
              reachable: true,
            },
          ],
        }),
        "environment.secrets.list": () => ({
          secrets: [cursorKey],
          removed: [],
        }),
        "providers.list": () => {
          providerListCalls += 1;
          return { providers: [], native: null };
        },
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
                hostId: "sb-suspended",
                purgePending: false,
                sandboxState: "suspended",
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
              hostName: "Unborrowed Remote",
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
              hostId: "sb-suspended",
              hostName: "Suspended Sandbox",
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

    // host-b is dialable in the directory but has no session to borrow.
    negotiateMethodsOn("host-b", {
      "providers.list": { major: 10, minor: 20 },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    const inventoryKey = environmentCloudQuery(
      "environment.host.list",
      { environmentId: "env-a" },
      TEAM_TEST_VIEWER,
      [],
    ).queryKey;
    const inventoryHash = harness.queryClient.defaultQueryOptions({
      queryKey: inventoryKey,
    }).queryHash;
    await waitFor(() => {
      expect(harness.queryClient.getQueryData(inventoryKey)).toMatchObject({
        hosts: [
          { hostId: "host-offline" },
          { hostId: "host-b" },
          { hostId: "sb-suspended" },
        ],
      });
      // Membership has reached the model once both non-sandbox computers
      // have observers. Neither observer may start a request.
      const reports = harness.queryClient.getQueryCache().findAll({
        predicate: (query) =>
          query.meta?.providerInventory === inventoryHash &&
          query.getObserversCount() > 0,
      });
      expect(reports).toHaveLength(2);
      expect(reports.every((query) => !query.isActive())).toBe(true);
    });
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    vi.useRealTimers();
    expect(providerListCalls).toBe(0);
    expect(hostIdsOf(harness, "providers.list")).toEqual([]);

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

    // Disabled provider renders inert body and disabled SetForOneHostOffState without double-dimming.
    await userEvent.click(codex);
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const inertBody = document.querySelector("[data-host-override-inert-body]");
    expect(inertBody).not.toBeNull();
    const offHostButton = screen.getByTestId("set-for-one-host-off");
    expect(offHostButton.closest("[data-host-override-inert-body]")).toBe(
      inertBody,
    );
    expect(
      offHostButton.closest("[data-host-override-set-host]"),
    ).not.toBeNull();
    expect(within(offHostButton).getByRole("button")).toHaveProperty(
      "disabled",
      true,
    );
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

    act(() => registerBorrowableRemoteSession("host-b"));
    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.list")).toEqual(["host-b"]);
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
        "CLI & Args",
        "Env",
        "Permissions",
        "Model Providers",
        "Connectors",
        "Plugins",
        "Skills",
      ]);
    });
    await userEvent.click(screen.getByTestId("host-provider-menu-trigger"));
    expect(
      within(document.body).getByRole("menuitem", { name: /^OpenCode/ }),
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
