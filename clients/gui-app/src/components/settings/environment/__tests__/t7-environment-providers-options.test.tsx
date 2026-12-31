import {
  mountProvidersPage,
  selectProvider,
} from "./t7-environment-providers-test-support";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  PROVIDER_PACK_ID,
  harnessIdsForPack,
  packIdForProvider,
} from "@traycer/protocol/host/provider-pack-map";
import {
  environmentConfigurationItemPutRequestSchema,
  type EnvironmentConfigurationItem,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { CloudProviderPermissionsSection } from "@/components/settings/environment/cloud-provider-permissions-section";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import {
  EnvironmentHostsCompleteContext,
  type EnvironmentOverrideHost,
} from "@/components/settings/environment/environment-host-controls-model";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { providerOptionsValueSchema } from "@/hooks/environment/use-provider-environment-items";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  hostIdsOf,
  mountSignedInTeamPage,
  poolSource,
  registerBorrowableRemoteSession,
  teamPageSignedIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { handlers, railButton } from "./team-providers-test-support";

function packPutValues(harness: TeamPageHarness): Array<{
  readonly pinnedVersion: string | null;
  readonly autoDownload: boolean;
}> {
  return harness
    .paramsOf("environment.configuration.items.put")
    .map((entry) => environmentConfigurationItemPutRequestSchema.parse(entry))
    .filter((put) => put.kind === "pack_policy")
    .map((put) => configurationPackValueSchema.parse(put.value));
}

function host(hostId: string, name: string): EnvironmentOverrideHost {
  return {
    hostId,
    name,
    shortId: hostId,
    duplicateName: false,
    displayName: name,
    kind: "computer",
    isThisComputer: false,
    os: "macos",
    statusLabel: "Online",
  };
}

function override(
  hostId: string,
  value: HostOverrideRow["value"],
): HostOverrideRow {
  return {
    hostId,
    kind: "provider_options",
    key: "claude",
    value,
    revision: "2",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
}

describe("EnvironmentProviderSource T7 invariants, PROVIDER_PACK_ID, 6 provider_options, permissions & model providers", () => {
  it("passes cli_path focus when choosing a host from the CLI path menu", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "claude",
        value: { enabled: true },
        revision: 1,
      }),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, hostId: "host-a", hostLabel: "Mac" }],
        }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () =>
        jsonEnvironmentAnswer({
          overrides: [
            {
              hostId: "host-a",
              kind: "cli_path",
              key: "claude",
              value: {
                selection: "custom",
                path: "/opt/claude",
                customPaths: ["/opt/claude"],
              },
              revision: "1",
              updatedAt: "2026-12-20T00:00:00.000Z",
            },
          ],
        }),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    await userEvent.click(
      await screen.findByRole("button", { name: /CLI path: 1 host/ }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /claude/ }),
    );

    const selected = await screen.findByRole("radio", {
      name: "Use /opt/claude",
      checked: true,
    });
    await waitFor(() => expect(document.activeElement).toBe(selected));
  });

  it("focuses the model list timeout select after choosing its host", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "claude",
        value: { enabled: true },
        revision: 1,
      }),
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: { catalogProbeTimeoutSeconds: 120 },
        revision: 2,
      }),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, hostId: "host-a", hostLabel: "Mac" }],
        }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () =>
        jsonEnvironmentAnswer({
          overrides: [
            override("host-a", {
              catalogProbeTimeoutSeconds: 60,
            }),
          ],
        }),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Model list timeout: 1 host has its own",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem"));

    const timeout = await screen.findByTestId(
      "cloud-provider-model-list-timeout-select",
    );
    await waitFor(() => expect(document.activeElement).toBe(timeout));
  });

  it("focuses and scrolls the model list timeout row for a viewer", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "claude",
        value: { enabled: true },
        revision: 1,
      }),
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: { catalogProbeTimeoutSeconds: 120 },
        revision: 2,
      }),
    ];
    const harness = mountSignedInTeamPage(poolSource("viewer"), {
      ...handlers(() => items),
      "providers.list": () => {
        throw new Error("providers.list must not be dialed in cloud mode");
      },
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: "host-a", hostLabel: "Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () =>
        jsonEnvironmentAnswer({
          overrides: [
            override("host-a", {
              catalogProbeTimeoutSeconds: 60,
            }),
          ],
        }),
    );
    const scrollIntoView = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      scrollIntoView,
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Model list timeout: 1 host has its own",
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem"));

    const timeout = await screen.findByTestId(
      "cloud-provider-model-list-timeout-select",
    );
    expect(timeout).toHaveProperty("disabled", true);
    const row = timeout.closest("[data-settings-row]");
    expect(row).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(scrollIntoView.mock.contexts).toContain(row);
  });

  it("names the hosts that differ beside the setting they differ on, and nowhere else", async () => {
    const items = [
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: {
          claudeSessionNameTemplate: "work-{id}",
          catalogProbeTimeoutSeconds: 120,
        },
        revision: 1,
      }),
    ];
    const opened: string[] = [];
    const overrides = [
      override("host-a", {
        nativeSubagents: false,
        claudeSessionNameTemplate: "other-{id}",
      }),
      // The timeout is the environment's own value, so it is no difference.
      override("host-b", {
        nativeSubagents: false,
        claudeAgentLaunchLeanSkills: true,
        catalogProbeTimeoutSeconds: 120,
      }),
      override("host-elsewhere", { nativeSubagents: false }),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {},
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides }),
    );
    render(
      <EnvironmentHostsCompleteContext.Provider value>
        <CloudProviderOptionsGroups
          environmentId="env-a"
          providerId="claude-code"
          items={items}
          canEdit
          mode={{
            kind: "environment",
            hosts: [
              host("host-a", "build-01"),
              host("host-b", "macbook-air"),
              host("host-c", "sandbox-14"),
            ],
            onOpenHost: (hostId) => opened.push(hostId),
          }}
        />
      </EnvironmentHostsCompleteContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    await screen.findByRole("button", {
      name: "Allow native subagents: 2 hosts have their own",
    });
    expect(
      screen
        .getAllByTestId("hosts-differ-button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Allow native subagents: 2 hosts have their own",
      "Use a shorter skill list in agents started by another agent: 1 host has its own",
      "Session name template: 1 host has its own",
    ]);
    expect(screen.queryByText(/^Used by/)).toBeNull();

    const openMenu = async (name: string): Promise<HTMLElement> => {
      await userEvent.click(screen.getByRole("button", { name }));
      return screen.findByRole("menu");
    };
    const leanSkills = await openMenu(
      "Use a shorter skill list in agents started by another agent: 1 host has its own",
    );
    expect(within(leanSkills).getByText("On for these hosts")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    const template = await openMenu(
      "Session name template: 1 host has its own",
    );
    expect(within(template).getByText("Different on these hosts")).toBeTruthy();
    expect(within(template).getByText("other-{id}")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    const subagents = await openMenu(
      "Allow native subagents: 2 hosts have their own",
    );
    expect(within(subagents).getByText("Off on these hosts")).toBeTruthy();
    expect(within(subagents).getAllByRole("menuitem")).toHaveLength(2);
    const waitingFollow = useSettingsEnvironmentPickStore
      .getState()
      .startFollow();
    await userEvent.click(
      within(subagents).getByRole("menuitem", { name: /macbook-air/ }),
    );
    expect(opened).toEqual(["host-b"]);
    // The pick is the person's newest act, so the waiting follow lost its turn.
    expect(useSettingsEnvironmentPickStore.getState().acts).toBeGreaterThan(
      waitingFollow,
    );
  });

  it("lists a host that stores what the environment only falls back to", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {},
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () =>
        jsonEnvironmentAnswer({
          overrides: [
            override("host-a", {
              claudeSessionNameTemplate: "Not set",
              catalogProbeTimeoutSeconds: 60,
            }),
          ],
        }),
    );
    render(
      <EnvironmentHostsCompleteContext.Provider value>
        <CloudProviderOptionsGroups
          environmentId="env-a"
          providerId="claude-code"
          items={[]}
          canEdit
          mode={{
            kind: "environment",
            hosts: [host("host-a", "build-01"), host("host-b", "macbook-air")],
            onOpenHost: () => undefined,
          }}
        />
      </EnvironmentHostsCompleteContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    expect(
      await screen.findByRole("button", {
        name: "Session name template: 1 host has its own",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Model list timeout: 1 host has its own",
      }),
    ).toBeTruthy();
  });

  it("resolves PROVIDER_PACK_ID and pack_policy on a 0-host team", async () => {
    expect(packIdForProvider("claude-code")).toBe("claude");
    expect(PROVIDER_PACK_ID.openrouter).toBe("opencode");
    expect(harnessIdsForPack("opencode")).toEqual(
      expect.arrayContaining(["opencode", "traycer", "openrouter"]),
    );

    const zeroHostHarness = await mountProvidersPage({
      items: () => [
        configurationItem({
          kind: "pack_policy",
          key: "claude",
          value: { pinnedVersion: "2.1.0", autoDownload: true },
          revision: 4,
        }),
      ],
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
        "environment.configuration.items.put": () => ({
          outcome: "saved" as const,
          revision: 1,
        }),
      },
    });

    render(<EnvironmentProviderSource />, { wrapper: zeroHostHarness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));

    expect(screen.queryByText(/No CLI found/)).toBeNull();
    expect(hostIdsOf(zeroHostHarness, "providers.list")).toEqual([]);
    const managed = screen.getByTestId("environment-cli-version-row");
    expect(within(managed).getByText("Version")).toBeTruthy();
    expect(within(managed).getByText("Managed by Traycer.")).toBeTruthy();
    expect(
      within(managed).queryByRole("textbox", { name: /path/i }),
    ).toBeNull();
    expect(
      within(managed).queryByText("Download updates automatically"),
    ).toBeNull();
    const updatesSwitch = screen.getByRole("switch", {
      name: "Download updates automatically",
    });
    expect(
      screen.queryByRole("button", { name: "Add custom path" }),
    ).toBeNull();
    expect(within(managed).getByText("2.1.0")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "claude CLI version" }),
    ).toBeNull();
    await userEvent.click(updatesSwitch);
    await waitFor(() => {
      expect(packPutValues(zeroHostHarness)).toEqual([
        { pinnedVersion: "2.1.0", autoDownload: false },
      ]);
    });
  });
  it("writes pack autoDownload from the Updates switch and keeps the stored pin and autoDownload apart", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "pack_policy",
        key: "claude",
        value: { pinnedVersion: "1.2.0", autoDownload: false },
        revision: 3,
      }),
    ];
    let revisionSeq = 3;
    const pinWrite = Promise.withResolvers<void>();
    const clearWrite = Promise.withResolvers<void>();
    const installed = (
      version: string,
      current: boolean,
    ): {
      readonly version: string;
      readonly sizeBytes: number;
      readonly certification:
        | "eligible"
        | "yanked"
        | "uncertified"
        | "below-security-floor"
        | "host-ineligible";
      readonly recommended: false;
      readonly current: boolean;
      readonly installState: { readonly status: "installed" | "absent" };
    } => ({
      version,
      sizeBytes: 1,
      certification: "eligible",
      recommended: false,
      current,
      installState: { status: "installed" },
    });
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [
            {
              ...providerState("claude-code", null),
              packId: "claude",
              managedVersions: {
                autoDownload: false,
                pinnedVersion: "9.0.0",
                updateAvailable: null,
                sharedWithProviders: [],
                totalSizeBytes: null,
                available: [
                  installed("1.2.0", false),
                  installed("9.0.0", true),
                  installed("3.0.0", false),
                  {
                    ...installed("4.0.0", false),
                    installState: { status: "absent" },
                  },
                  { ...installed("5.0.0", false), certification: "yanked" },
                  {
                    ...installed("6.0.0", false),
                    certification: "uncertified",
                  },
                  {
                    ...installed("7.0.0", false),
                    certification: "below-security-floor",
                    installState: { status: "absent" },
                  },
                  {
                    ...installed("8.0.0", false),
                    certification: "host-ineligible",
                    installState: { status: "absent" },
                  },
                ],
              },
            },
          ],
          native: null,
        }),
        "environment.configuration.items.put": async (raw) => {
          const put = environmentConfigurationItemPutRequestSchema.parse(raw);
          const policy = configurationPackValueSchema.parse(put.value);
          if (policy.pinnedVersion === "3.0.0") await pinWrite.promise;
          if (policy.pinnedVersion === null) await clearWrite.promise;
          revisionSeq += 1;
          const idx = items.findIndex(
            (row) => row.kind === put.kind && row.key === put.key,
          );
          const nextRow = configurationItem({
            kind: put.kind,
            key: put.key,
            os: put.os,
            value: put.value,
            revision: revisionSeq,
          });
          if (idx >= 0) items[idx] = nextRow;
          else items.push(nextRow);
          return { outcome: "saved" as const, revision: revisionSeq };
        },
      },
    });
    negotiateMethodsOn(reachableHost.hostId, {
      "providers.list": { major: 10, minor: 20 },
      "providers.installPackVersion": { major: 1, minor: 0 },
      "providers.removePackVersion": { major: 1, minor: 0 },
      "providers.usePackVersion": { major: 1, minor: 2 },
      "providers.setPackPolicy": { major: 1, minor: 1 },
    });
    registerBorrowableRemoteSession(reachableHost.hostId);

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));

    const managed = await screen.findByTestId("environment-cli-version-row");
    const updates = screen.getByTestId("environment-pack-updates-row");
    const native = screen.getByTestId("cloud-provider-native-subagents-row");
    expect(
      updates.compareDocumentPosition(managed) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).not.toBe(0);
    expect(
      updates.compareDocumentPosition(native) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(managed).queryByRole("switch")).toBeNull();
    expect(updates.querySelector("p")).toBeNull();

    const updatesSwitch = within(updates).getByRole("switch", {
      name: "Download updates automatically",
    });
    expect(updatesSwitch.getAttribute("aria-checked")).toBe("false");
    expect(updatesSwitch.hasAttribute("disabled")).toBe(false);
    expect(within(managed).getByText("1.2.0")).toBeTruthy();
    expect(
      within(managed).queryByRole("button", { name: "Details" }),
    ).toBeNull();

    await userEvent.click(
      await within(managed).findByRole("button", {
        name: "claude CLI version",
      }),
    );
    const menu = await screen.findByTestId("provider-pack-version-manager");
    expect(
      within(menu).queryByRole("switch", { name: "Auto-download updates" }),
    ).toBeNull();
    // The computer's own running version keeps its mark; the environment's
    // pin carries the selected mark.
    const runningRow = within(menu).getByTestId(
      "provider-pack-version-row-9.0.0",
    );
    expect(
      within(runningRow).getByTestId("version-row-chip-current").textContent,
    ).toBe("Current");
    expect(
      within(runningRow).queryByTestId("version-row-chip-selected"),
    ).toBeNull();
    const pinnedRow = within(menu).getByTestId(
      "provider-pack-version-row-1.2.0",
    );
    expect(
      within(pinnedRow).getByTestId("version-row-chip-selected").textContent,
    ).toBe("Selected");
    expect(
      within(pinnedRow).queryByTestId("version-row-chip-current"),
    ).toBeNull();
    expect(
      within(menu).queryByTestId("provider-pack-pinned-banner"),
    ).toBeNull();
    expect(within(menu).queryByTestId("provider-pack-clear-pin")).toBeNull();
    const latestRow = within(menu).getByTestId("provider-pack-latest-row");
    expect(within(menu).getByRole("list").querySelector("li")).toBe(latestRow);
    expect(within(latestRow).getByText("Latest")).toBeTruthy();
    expect(
      within(latestRow).queryByTestId("version-row-chip-selected"),
    ).toBeNull();
    expect(
      within(latestRow).getByTestId("provider-pack-use-latest").textContent,
    ).toBe("Use");
    // Nothing in the menu writes to the viewed computer.
    expect(
      within(menu).queryByRole("button", { name: /^(Download|Retry|Delete) / }),
    ).toBeNull();
    expect(
      within(menu).queryByRole("button", { name: "Check for updates" }),
    ).toBeNull();

    await userEvent.keyboard("{Escape}");
    await userEvent.click(updatesSwitch);
    await waitFor(() => {
      expect(packPutValues(harness)).toEqual([
        { pinnedVersion: "1.2.0", autoDownload: true },
      ]);
      expect(updatesSwitch.getAttribute("aria-checked")).toBe("true");
    });

    await userEvent.click(
      within(managed).getByRole("button", { name: "claude CLI version" }),
    );
    const reopened = await screen.findByTestId("provider-pack-version-manager");
    // Every certification but `eligible` withholds Use here: a computer that
    // lacks a withdrawn or unpublished version could never fetch it.
    const useButton = (version: string) =>
      within(
        within(reopened).getByTestId(`provider-pack-version-row-${version}`),
      ).getByRole("button", { name: `Use ${version}` });
    for (const withheld of ["5.0.0", "6.0.0", "7.0.0", "8.0.0"]) {
      expect(useButton(withheld)).toHaveProperty("disabled", true);
    }
    const pin = useButton("3.0.0");
    expect(pin).toHaveProperty("disabled", false);
    expect(useButton("4.0.0")).toHaveProperty("disabled", false);
    const spinner = ':scope > span[aria-hidden="true"]';
    await userEvent.click(pin);
    await waitFor(() => {
      expect(packPutValues(harness)).toEqual([
        { pinnedVersion: "1.2.0", autoDownload: true },
        { pinnedVersion: "3.0.0", autoDownload: true },
      ]);
    });
    expect(pin).toHaveProperty("disabled", true);
    expect(pin.querySelector(spinner)).not.toBeNull();
    expect(updatesSwitch.parentElement?.querySelector(spinner)).toBeNull();
    pinWrite.resolve();
    await waitFor(() =>
      expect(within(managed).getByText("3.0.0")).toBeTruthy(),
    );
    // A version the computer does not hold is offered too: pinning it writes
    // only the environment's item, and the computer fetches it itself.
    const notHere = within(reopened).getByTestId(
      "provider-pack-version-row-4.0.0",
    );
    expect(within(notHere).queryByText("Not on this computer")).toBeNull();
    await userEvent.click(
      within(notHere).getByRole("button", { name: "Use 4.0.0" }),
    );
    await waitFor(() => {
      expect(packPutValues(harness)).toEqual([
        { pinnedVersion: "1.2.0", autoDownload: true },
        { pinnedVersion: "3.0.0", autoDownload: true },
        { pinnedVersion: "4.0.0", autoDownload: true },
      ]);
    });
    await waitFor(() =>
      expect(within(managed).getByText("4.0.0")).toBeTruthy(),
    );
    const clear = within(reopened).getByTestId("provider-pack-use-latest");
    await userEvent.click(clear);
    await waitFor(() =>
      expect(packPutValues(harness).at(-1)).toEqual({
        pinnedVersion: null,
        autoDownload: true,
      }),
    );
    expect(clear).toHaveProperty("disabled", true);
    expect(clear.querySelector(spinner)).not.toBeNull();
    expect(updatesSwitch.parentElement?.querySelector(spinner)).toBeNull();
    clearWrite.resolve();
    await waitFor(() =>
      expect(within(managed).getByText("Latest")).toBeTruthy(),
    );
    expect(harness.paramsOf("providers.installPackVersion")).toEqual([]);
    expect(harness.paramsOf("providers.removePackVersion")).toEqual([]);
    expect(harness.paramsOf("providers.usePackVersion")).toEqual([]);
    expect(harness.paramsOf("providers.setPackPolicy")).toEqual([]);
  });

  it("reads and writes every cloud provider option in its three cards, and Claude Code Permissions vs non-Claude read-only", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: {
          nativeSubagents: true,
          nativeMemory: true,
          claudeArtifacts: false,
          claudeAgentLaunchNativeMemory: true,
          claudeAgentLaunchLeanSkills: false,
          claudeSessionNameTemplate: "work-{id}",
          catalogProbeTimeoutSeconds: null,
        },
        revision: 3,
      }),
    ];
    let revisionSeq = 4;
    let refuseJudge = true;
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, hostId: "host-a", hostLabel: "Mac" }],
        }),
        "environment.configuration.items.put": (raw) => {
          const put = environmentConfigurationItemPutRequestSchema.parse(raw);
          if (put.kind === "provider_auto_judge" && refuseJudge) {
            return { outcome: "forbidden" as const };
          }
          revisionSeq += 1;
          const idx = items.findIndex(
            (row) => row.kind === put.kind && row.key === put.key,
          );
          const nextRow = configurationItem({
            kind: put.kind,
            key: put.key,
            os: put.os,
            value: put.value,
            revision: revisionSeq,
          });
          if (idx >= 0) items[idx] = nextRow;
          else items.push(nextRow);
          return {
            outcome: "saved" as const,
            revision: revisionSeq,
          };
        },
      },
    });

    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () => jsonEnvironmentAnswer({ hosts: [] }),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));

    expect(screen.getByTestId("cloud-provider-options")).toBeTruthy();
    const settingNames = (groupTestId: string): string[] =>
      [
        ...screen
          .getByTestId(groupTestId)
          .querySelectorAll("[data-settings-row]"),
      ].map((row) => row.querySelector(".font-medium")?.textContent ?? "");
    expect(settingNames("environment-installation-group")).toEqual([
      "Version",
      "Download updates automatically",
      "CLI path",
    ]);
    expect(settingNames("cloud-provider-agents-group")).toEqual([
      "Allow native subagents",
      "Use this provider's memories",
      "Also in agents started by another agent",
      "Allow Claude artifacts",
      "Use a shorter skill list in agents started by another agent",
    ]);
    expect(settingNames("cloud-provider-sessions-group")).toEqual([
      "Session name template",
      "Model list timeout",
    ]);

    await userEvent.click(
      screen.getByTestId("cloud-provider-native-subagents-switch"),
    );
    await userEvent.click(
      screen.getByTestId("cloud-provider-native-memory-switch"),
    );
    await userEvent.click(screen.getByTestId("cloud-claude-artifacts-switch"));
    await userEvent.click(
      screen.getByTestId("cloud-claude-launch-memory-switch"),
    );
    await userEvent.click(
      screen.getByTestId("cloud-claude-launch-lean-skills-switch"),
    );

    const sessionInput = screen.getByTestId("cloud-claude-session-name-input");
    if (!(sessionInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement");
    }
    expect(sessionInput.value).toBe("work-{id}");
    await userEvent.clear(sessionInput);
    await userEvent.type(sessionInput, "sprint");
    const sessionGroup = screen.getByTestId("cloud-claude-session-name-row");
    await userEvent.click(
      within(sessionGroup).getByRole("button", { name: "Save for Acme" }),
    );

    const pickTimeout = async (name: string): Promise<void> => {
      const select = screen.getByTestId(
        "cloud-provider-model-list-timeout-select",
      );
      await waitFor(() => expect(select).toHaveProperty("disabled", false));
      await userEvent.click(select);
      await userEvent.click(await screen.findByRole("option", { name }));
      await waitFor(() => expect(select.textContent).toBe(name));
    };
    await pickTimeout("120 s");
    await pickTimeout("Same for all providers (60 s)");

    await waitFor(() => {
      const claudePuts = harness
        .paramsOf("environment.configuration.items.put")
        .map((entry) =>
          environmentConfigurationItemPutRequestSchema.parse(entry),
        )
        .filter(
          (put) => put.kind === "provider_options" && put.key === "claude",
        )
        .map((put) => providerOptionsValueSchema.parse(put.value));
      const otherOptions = {
        nativeSubagents: false,
        nativeMemory: false,
        claudeArtifacts: true,
        claudeAgentLaunchNativeMemory: false,
        claudeAgentLaunchLeanSkills: true,
        claudeSessionNameTemplate: "sprint",
      };
      expect(claudePuts.slice(-2)).toStrictEqual([
        { ...otherOptions, catalogProbeTimeoutSeconds: 120 },
        otherOptions,
      ]);
    });

    // Claude Code Permissions vs non-Claude read-only Permissions.
    await userEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(screen.getByTestId("provider-auto-judge-help").textContent).toBe(
      "Uses Traycer's judge and your rules from Permissions.",
    );
    expect(screen.getByRole("button", { name: "Choose host" })).toBeTruthy();

    const selectClassifier = async () => {
      await userEvent.click(screen.getByTestId("provider-auto-judge-select"));
      await userEvent.click(
        await screen.findByRole("option", { name: "Claude Code's classifier" }),
      );
    };
    await selectClassifier();
    const refusal = "You no longer have access to change these settings.";
    await screen.findByText(refusal);
    expect(screen.getByTestId("provider-auto-judge-select").textContent).toBe(
      "Traycer's judge",
    );

    refuseJudge = false;
    await selectClassifier();
    await waitFor(() => {
      expect(screen.getByTestId("provider-auto-judge-help").textContent).toBe(
        "Faster and free, but your rules don't apply to it, and it replaces Traycer's judge for this provider's conversations.",
      );
      expect(screen.queryByText(refusal)).toBeNull();
    });
    expect(
      harness.paramsOf("environment.configuration.items.put").at(-1),
    ).toMatchObject({
      kind: "provider_auto_judge",
      key: "claude",
      value: { autoJudge: "provider" },
    });

    await userEvent.click(railButton("Antigravity"));
    await userEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    await userEvent.click(screen.getByTestId("provider-auto-judge-select"));
    await userEvent.click(
      await screen.findByRole("option", { name: "Antigravity's classifier" }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put").at(-1),
      ).toMatchObject({
        kind: "provider_auto_judge",
        key: "antigravity",
        value: { autoJudge: "provider" },
      });
    });

    await userEvent.click(railButton("Codex"));
    await userEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(screen.getByTestId("provider-auto-judge-readonly")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose host" })).toBeTruthy();
  });

  it("deletes the host reviewer override when choosing the environment value", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {},
    });
    const path =
      "/api/v3/environments/env-a/host-overrides/host-a/provider_auto_judge";
    harness.cloudResponses.set(`DELETE ${path}`, () => ({
      status: 403,
      text: null,
    }));
    render(
      <CloudProviderPermissionsSection
        environmentId="env-a"
        providerId="claude-code"
        items={[]}
        canEdit
        mode={{
          kind: "host",
          hostId: "host-a",
          hostDisplayName: "Mac",
          environmentName: "Acme",
          focusJudge: false,
          overrideRow: {
            hostId: "host-a",
            kind: "provider_auto_judge",
            key: "claude",
            value: { autoJudge: "provider" },
            revision: "3",
            updatedAt: "2026-12-01T00:00:00Z",
          },
        }}
      />,
      { wrapper: harness.Wrapper },
    );
    const select = screen.getByTestId("provider-auto-judge-select");
    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole("option", { name: "Traycer's judge" }),
    );
    await waitFor(() => {
      expect(
        harness.cloudRequests.filter(
          (request) =>
            request.method === "DELETE" &&
            request.url.endsWith("/provider_auto_judge"),
        ),
      ).toHaveLength(1);
    });
    expect(select.textContent).toBe("Claude Code's classifier");
  });

  it("does not offer the shared timeout when a host inherits the environment's 120-second timeout", async () => {
    const items = [
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: { catalogProbeTimeoutSeconds: 120 },
        revision: 1,
      }),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {},
    });
    render(
      <CloudProviderOptionsGroups
        environmentId="env-a"
        providerId="claude-code"
        items={items}
        canEdit
        mode={{
          kind: "host",
          hostId: reachableHost.hostId,
          hostDisplayName: "Mac",
          environmentName: "Acme",
          overrideRow: null,
        }}
      />,
      { wrapper: harness.Wrapper },
    );
    const select = screen.getByTestId(
      "cloud-provider-model-list-timeout-select",
    );
    expect(select.textContent).toBe("120 s");
    await userEvent.click(select);
    expect(
      (await screen.findAllByRole("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["60 s", "90 s", "120 s", "180 s"]);
  });

  it("names the shared timeout as what a host's own 60 seconds goes back to", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {},
    });
    render(
      <CloudProviderOptionsGroups
        environmentId="env-a"
        providerId="claude-code"
        items={[]}
        canEdit
        mode={{
          kind: "host",
          hostId: reachableHost.hostId,
          hostDisplayName: "Mac",
          environmentName: "Acme",
          overrideRow: override(reachableHost.hostId, {
            catalogProbeTimeoutSeconds: 60,
          }),
        }}
      />,
      { wrapper: harness.Wrapper },
    );
    await userEvent.click(screen.getByRole("button", { name: /^Use .*’s$/ }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Same for all providers (60 s)"),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", {
        name: "Use the shared timeout on Mac",
      }),
    ).toBeTruthy();
  });

  it("mirrors authn's provider_options rule: a template is a string or absent, and a timeout is 1..300", () => {
    expect(
      providerOptionsValueSchema.safeParse({ claudeSessionNameTemplate: null })
        .success,
    ).toBe(false);
    expect(
      providerOptionsValueSchema.safeParse({
        claudeSessionNameTemplate: "a".repeat(256),
      }).success,
    ).toBe(true);
    expect(
      providerOptionsValueSchema.safeParse({
        claudeSessionNameTemplate: "a".repeat(257),
      }).success,
    ).toBe(false);
    expect(
      providerOptionsValueSchema.safeParse({ catalogProbeTimeoutSeconds: 0 })
        .success,
    ).toBe(false);
    expect(
      providerOptionsValueSchema.safeParse({ catalogProbeTimeoutSeconds: 301 })
        .success,
    ).toBe(false);
    expect(
      providerOptionsValueSchema.safeParse({ catalogProbeTimeoutSeconds: 1 })
        .success,
    ).toBe(true);
    expect(
      providerOptionsValueSchema.safeParse({ catalogProbeTimeoutSeconds: 300 })
        .success,
    ).toBe(true);
  });

  it("saves an emptied Claude session-name template with the key absent, and shows a refused write", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: {
          nativeSubagents: true,
          claudeSessionNameTemplate: "work-{id}",
        },
        revision: 4,
      }),
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
        "environment.configuration.items.put": (raw) => {
          const put = environmentConfigurationItemPutRequestSchema.parse(raw);
          const nextRow = configurationItem({
            kind: put.kind,
            key: put.key,
            os: put.os,
            value: put.value,
            revision: 5,
          });
          const idx = items.findIndex(
            (row) => row.kind === put.kind && row.key === put.key,
          );
          if (idx >= 0) items[idx] = nextRow;
          else items.push(nextRow);
          return { outcome: "saved" as const, revision: 5 };
        },
      },
    });
    // A saved option also refreshes the active override summary.
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () => jsonEnvironmentAnswer({ hosts: [] }),
    );
    const path = "PUT /api/v3/environments/env-a/items/provider_options";
    harness.cloudResponses.set(path, () => ({
      status: 400,
      text: JSON.stringify({ code: "item_invalid" }),
    }));
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("Claude Code");
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const input = await screen.findByTestId("cloud-claude-session-name-input");
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("expected the session name input");
    }
    expect(input.value).toBe("work-{id}");
    await userEvent.clear(input);
    const group = screen.getByTestId("cloud-claude-session-name-row");
    await userEvent.click(
      within(group).getByRole("button", { name: "Save for Acme" }),
    );
    expect(
      (
        await within(screen.getByTestId("cloud-provider-options")).findByRole(
          "status",
        )
      ).textContent,
    ).toBe("Couldn't save these settings.");
    expect(input.value).toBe("");
    const sent = harness.cloudRequests.find(
      (request) =>
        request.method === "PUT" &&
        request.url.includes("/items/provider_options"),
    );
    if (
      sent === undefined ||
      typeof sent.body !== "object" ||
      sent.body === null
    ) {
      throw new Error("expected the refused put");
    }
    const body = environmentConfigurationItemPutRequestSchema.parse({
      environmentId: "env-a",
      kind: "provider_options",
      ...sent.body,
    });
    if (
      typeof body.value !== "object" ||
      body.value === null ||
      Array.isArray(body.value)
    ) {
      throw new Error("expected an options object");
    }
    expect("claudeSessionNameTemplate" in body.value).toBe(false);

    // Retry the retained empty draft against the same stored revision.
    harness.cloudResponses.delete(path);
    await userEvent.click(
      within(group).getByRole("button", { name: "Save for Acme" }),
    );
    await waitFor(() => {
      const puts = harness
        .paramsOf("environment.configuration.items.put")
        .map((entry) =>
          environmentConfigurationItemPutRequestSchema.parse(entry),
        )
        .filter((put) => put.kind === "provider_options");
      expect(puts).toHaveLength(1);
      const value = puts[0]?.value;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("expected an options object");
      }
      expect(value).toEqual({ nativeSubagents: true });
      expect("claudeSessionNameTemplate" in value).toBe(false);
      expect(puts[0]).toMatchObject({ os: null, revision: 4 });
      expect(input.value).toBe("");
    });
    await waitFor(() => {
      expect(
        within(group).queryByRole("button", { name: "Save for Acme" }),
      ).toBeNull();
    });
  });
});
