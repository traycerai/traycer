import {
  mountProvidersPage,
  pressThroughNextTask,
  selectProvider,
} from "./t7-environment-providers-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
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
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { CloudProviderPermissionsSection } from "@/components/settings/environment/cloud-provider-permissions-section";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import {
  EnvironmentHostsCompleteContext,
  type EnvironmentOverrideHost,
} from "@/components/settings/environment/environment-host-controls-model";
import { providerOptionsValueSchema } from "@/hooks/environment/use-provider-environment-items";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  configurationItem,
  hostIdsOf,
  registerBorrowableRemoteSession,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { railButton } from "./team-providers-test-support";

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

describe("EnvironmentProviderSource T7 invariants, PROVIDER_PACK_ID, 6 provider_options, permissions & model providers", () => {
  it("counts provider option groups from the environment-wide override read", async () => {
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
    const host = (hostId: string, name: string): EnvironmentOverrideHost => ({
      hostId,
      name,
      shortId: hostId,
      duplicateName: false,
      displayName: name,
      kind: "computer",
      isThisComputer: false,
      os: "macos",
      statusLabel: "Online",
    });
    const override: HostOverrideRow = {
      hostId: "host-template",
      kind: "provider_options",
      key: "claude",
      value: { claudeSessionNameTemplate: "other-{id}" },
      revision: "2",
      updatedAt: "2026-12-20T00:00:00.000Z",
    };
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {},
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: [override] }),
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
              host("host-template", "Template host"),
              host("host-timeout", "Timeout host"),
            ],
          }}
        />
      </EnvironmentHostsCompleteContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => {
      expect(
        harness.cloudRequests.some((request) =>
          request.url.includes("/host-overrides?kind=provider_options"),
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryData(
          hostOverrideQueryKeys.kind(
            "env-a",
            "provider_options",
            TEAM_TEST_VIEWER,
          ),
        ),
      ).toEqual([override]);
    });
    // One label under each group, in page order: subagents, memories,
    // artifacts, agent launches, session name, model list. Only the session
    // name differs on the host that set its template alone.
    await waitFor(() => {
      expect(
        screen
          .queryAllByTestId("used-by-hosts-label")
          .map((label) => label.textContent),
      ).toEqual([
        "Used by both hosts",
        "Used by both hosts",
        "Used by both hosts",
        "Used by both hosts",
        "Used by 1 of 2 hosts",
        "Used by both hosts",
      ]);
    });
    expect(
      harness.cloudRequests.some((request) =>
        request.url.endsWith("/host-overrides?kind=provider_options"),
      ),
    ).toBe(true);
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
    const managed = screen.getByTestId("environment-cli-managed");
    expect(within(managed).getByText("Path")).toBeTruthy();
    expect(within(managed).getByText("Version")).toBeTruthy();
    expect(within(managed).getByText("Managed")).toBeTruthy();
    expect(
      within(managed).getByRole("radio", { name: "Managed Claude Code CLI" }),
    ).toHaveProperty("checked", true);
    expect(within(managed).getAllByRole("radio")).toHaveLength(1);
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

    const managed = await screen.findByTestId("environment-cli-managed");
    const updates = screen.getByTestId("environment-pack-updates-group");
    const native = screen.getByTestId("cloud-provider-native-subagents-group");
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
      within(menu).getByTestId("provider-pack-pinned-banner").textContent,
    ).toContain("1.2.0");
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
    const clear = within(reopened).getByTestId("provider-pack-clear-pin");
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

  it("names a computer that has not followed the pin from the CLI row's Details, in its own page's words", async () => {
    const at = Date.UTC(2026, 11, 1, 12);
    const harness = await mountProvidersPage({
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
        "environment.history": () => ({
          readerScope: "full" as const,
          entries: [],
          hostStates: [
            {
              hostId: "host-a",
              hostName: "dev-box",
              state: "not_applied",
              reason: "fetch_failed",
              at,
              lastReportedAt: at,
            },
            {
              hostId: "host-b",
              hostName: "studio",
              state: "not_applied",
              reason: "invalid_value",
              at,
              lastReportedAt: at,
            },
          ],
        }),
      },
    });

    // The drawer reads the history of the environment Settings has picked.
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    const rail = await screen.findByRole("navigation", { name: "Providers" });
    await userEvent.click(
      await within(rail).findByRole("button", { name: /^Claude Code/ }),
    );
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const managed = await screen.findByTestId("environment-cli-managed");
    await userEvent.click(
      within(managed).getByRole("button", { name: "Details" }),
    );

    expect(await screen.findByText("1 not applied on dev-box")).toBeTruthy();
    expect(
      await screen.findByText(/^Not applied · .+ · it couldn't be downloaded$/),
    ).toBeTruthy();
    expect(
      screen.getByText(/^Not applied · .+ · the value isn't valid$/),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("fetch_failed");
  });

  it("reads and writes all 6 cloud provider_options groups and Claude Code Permissions vs non-Claude read-only", async () => {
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
    expect(
      screen.getByTestId("cloud-provider-native-subagents-group"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("cloud-provider-native-memory-group"),
    ).toBeTruthy();
    expect(screen.getByTestId("cloud-claude-artifacts-group")).toBeTruthy();
    expect(screen.getByTestId("cloud-claude-agent-launch-group")).toBeTruthy();
    expect(screen.getByTestId("cloud-claude-session-name-group")).toBeTruthy();
    expect(screen.getByTestId("cloud-provider-model-list-group")).toBeTruthy();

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
    const sessionGroup = screen.getByTestId("cloud-claude-session-name-group");
    await userEvent.click(
      within(sessionGroup).getByRole("button", { name: "Save for Acme" }),
    );

    // Toggle Same for all providers OFF -> pick 120 s -> toggle back ON.
    const sameForAll = screen.getByTestId(
      "cloud-provider-timeout-same-for-all",
    );
    await userEvent.click(sameForAll);
    const timeout120 = within(
      screen.getByTestId("cloud-provider-model-list-group"),
    ).getByRole("button", { name: "120 s" });
    await waitFor(() => {
      expect(timeout120).toHaveProperty("disabled", false);
    });
    await userEvent.click(timeout120);
    await waitFor(() => {
      expect(timeout120.getAttribute("aria-pressed")).toBe("true");
    });
    await userEvent.click(sameForAll);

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

  it("keeps Same for all disabled when a host inherits the environment's 120-second timeout", async () => {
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
    const sameForAll = screen.getByTestId(
      "cloud-provider-timeout-same-for-all",
    );
    expect(sameForAll).toHaveProperty("disabled", true);
    await pressThroughNextTask(() => fireEvent.click(sameForAll));
    expect(
      harness.cloudRequests.filter(
        (request) =>
          request.method === "PUT" && request.url.includes("/host-overrides/"),
      ),
    ).toHaveLength(0);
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
    const group = screen.getByTestId("cloud-claude-session-name-group");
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
