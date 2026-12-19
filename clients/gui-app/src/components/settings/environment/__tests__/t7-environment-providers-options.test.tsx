import "../../../../../__tests__/test-browser-apis";
import { notifyManager } from "@tanstack/react-query";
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
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROVIDER_PACK_ID,
  harnessIdsForPack,
  packIdForProvider,
} from "@traycer/protocol/host/provider-pack-map";
import {
  environmentConfigurationItemPutRequestSchema,
  type EnvironmentConfigurationItem,
  type EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostPageTarget } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { CloudModelProvidersSection } from "@/components/settings/environment/cloud-model-providers-section";
import { CloudProviderPermissionsSection } from "@/components/settings/environment/cloud-provider-permissions-section";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { providerOptionsValueSchema } from "@/hooks/environment/use-provider-environment-items";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { environmentMutationKeys } from "@/lib/query-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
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
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  cursorKey,
  handlers,
  railButton,
  railPieces,
} from "./team-providers-test-support";

const openHostCalls = vi.hoisted((): { calls: HostPageTarget[] } => ({
  calls: [],
}));

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/settings/hosts-page-store")
  >()),
  openHostPage: (target: HostPageTarget) => {
    openHostCalls.calls.push(target);
  },
}));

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
    hostId === null ? null : requireTeamHostClient(),
}));
vi.mock("@/components/settings/secrets/secret-row", () => ({
  SecretRow: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  openHostCalls.calls.length = 0;
  resetTeamPageHarness();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

async function pressThroughNextTask(press: () => void): Promise<void> {
  vi.useFakeTimers();
  try {
    press();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  } finally {
    vi.useRealTimers();
  }
}

function seedLegacyProfileRecords(
  harness: TeamPageHarness,
  source: ConfigurationSource,
): void {
  if (source.kind !== "pool") return;
  const viewerId = useAuthStore.getState().contextMetadata?.userId ?? "";
  const queryKey = cloudProviderKeyKeys.records(
    viewerId,
    harness.auth.getIdentityGeneration(),
    source.environmentId,
  );
  harness.queryClient.setQueryDefaults(queryKey, { staleTime: Infinity });
  harness.queryClient.setQueryData<EnvironmentProfileRecords>(queryKey, {
    profileSyncEnabled: false,
    providers: [],
    removedProfiles: [],
    providerKeys: [],
    accountAliases: [],
  });
}

async function mountProvidersPage(args: {
  readonly items: () => EnvironmentConfigurationItem[];
  readonly extraHandlers: Record<string, (params: unknown) => unknown>;
}): Promise<TeamPageHarness> {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers(args.items),
    "providers.list": () => {
      throw new Error("providers.list must not be dialed in cloud mode");
    },
    ...args.extraHandlers,
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  seedLegacyProfileRecords(harness, poolSource("editor"));
  return harness;
}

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
    expect(
      railButton("Codex").getAttribute("data-settings-provider-enabled"),
    ).toBe("false");
    expect(railPieces("Codex").subtitle).toBe("off");

    // Disabled provider renders inert body and disabled SetForOneHostOffState without double-dimming.
    await userEvent.click(railButton("Codex"));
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
    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await userEvent.click(railButton("Claude Code"));
    const lastSwitch = screen.getByTestId("cloud-provider-enabled-switch");
    expect(lastSwitch).toHaveProperty("disabled", true);
  });

  it("resolves PROVIDER_PACK_ID & pack_policy on a 0-host team and maps shared-pack Differs on links", async () => {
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
    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await userEvent.click(railButton("Claude Code"));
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
    expect(
      screen.getByRole("switch", { name: "Download updates automatically" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add custom path" }),
    ).toBeNull();
    expect(within(managed).getByText("2.1.0")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "claude CLI version" }),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole("switch", { name: "Download updates automatically" }),
    );
    await waitFor(() => {
      expect(packPutValues(zeroHostHarness)).toEqual([
        { pinnedVersion: "2.1.0", autoDownload: false },
      ]);
    });

    // Shared-pack Differs on: cli_path on traycer surfaces on OpenRouter because both share pack "opencode".
    cleanup();
    resetTeamPageHarness();
    const sharedPackHarness = await mountProvidersPage({
      items: () => [enabledOn("openrouter", 1), enabledOn("cursor", 1)],
      extraHandlers: {
        "environment.host.list": () => ({
          hosts: [
            { ...reachableHost, hostId: "host-pack", hostLabel: "Box" },
            { ...reachableHost, hostId: "host-path", hostLabel: "Studio" },
          ],
        }),
      },
    });
    sharedPackHarness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-pack",
              overrideRevision: "5",
              entries: [
                { kind: "cli_path", key: "traycer", effectiveEnvOs: null },
              ],
            },
            {
              hostId: "host-path",
              overrideRevision: "1",
              entries: [
                { kind: "cli_path", key: "cursor", effectiveEnvOs: null },
              ],
            },
          ],
        }),
    );

    render(<EnvironmentProviderSource />, {
      wrapper: sharedPackHarness.Wrapper,
    });
    await waitFor(() => {
      expect(railButton("OpenRouter")).toBeTruthy();
    });
    await userEvent.click(railButton("OpenRouter"));
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const diffLink = await screen.findByTestId("differs-on-link");
    expect(diffLink.textContent).toContain("Differs on Box");
    await userEvent.click(diffLink);
    expect(openHostCalls.calls[0]).toMatchObject({
      hostId: "host-pack",
      tab: "providers",
      providerId: "openrouter",
      segment: "cli",
      focusKey: "cli_path",
    });

    await userEvent.click(railButton("Cursor"));
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    expect(screen.queryByTestId("environment-cli-managed")).toBeNull();
    const cursorDiffLink = await screen.findByTestId("differs-on-link");
    expect(cursorDiffLink.textContent).toContain("Differs on Studio");
    await userEvent.click(cursorDiffLink);
    expect(openHostCalls.calls[1]).toMatchObject({
      hostId: "host-path",
      tab: "providers",
      providerId: "cursor",
      segment: "cli",
      focusKey: "cli_path",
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
    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await userEvent.click(railButton("Claude Code"));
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
      await screen.findByRole("button", { name: "claude CLI version" }),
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
      screen.getByRole("button", { name: "claude CLI version" }),
    );
    const reopened = await screen.findByTestId("provider-pack-version-manager");
    // Every certification but `eligible` withholds Use here: a computer that
    // lacks a withdrawn or unpublished version could never fetch it.
    for (const withheld of ["5.0.0", "6.0.0", "7.0.0", "8.0.0"]) {
      const use = within(reopened).getByRole("button", {
        name: `Use ${withheld}`,
      });
      expect(use.hasAttribute("disabled")).toBe(true);
    }
    for (const offered of ["3.0.0", "4.0.0"]) {
      const use = within(reopened).getByRole("button", {
        name: `Use ${offered}`,
      });
      expect(use.hasAttribute("disabled")).toBe(false);
    }
    const pin = within(reopened).getByRole("button", { name: "Use 3.0.0" });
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
    await waitFor(() => {
      expect(railButton("Claude Code")).toBeTruthy();
    });
    await userEvent.click(railButton("Claude Code"));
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
      within(sessionGroup).getByRole("button", { name: "Save" }),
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
    expect(screen.getByTestId("set-for-one-host-button")).toBeTruthy();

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

    await userEvent.click(railButton("Codex"));
    await userEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(screen.getByTestId("provider-auto-judge-readonly")).toBeTruthy();
    expect(screen.queryByTestId("set-for-one-host-button")).toBeNull();
  });

  it("reports a host judge conflict and a refused reset without changing the selected judge", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {},
    });
    const path =
      "/api/v3/environments/env-a/host-overrides/host-a/provider_auto_judge";
    harness.cloudResponses.set(`PUT ${path}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict", current: null }),
    }));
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
    await screen.findByText("Changed by another member a moment ago");
    expect(select.textContent).toBe("Claude Code's classifier");
    await userEvent.click(
      screen.getByRole("button", { name: "Use Acme's value" }),
    );
    await screen.findByText(
      "You no longer have access to change these settings.",
    );
    expect(select.textContent).toBe("Claude Code's classifier");
  });

  it("supports Cloud Model Providers search, filter, PUT/DELETE API keys, and visibility toggle on OpenCode", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];
    let connectedKeys = [
      { harnessId: "opencode", modelProviderId: "openai", state: "live" },
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
        "environment.configuration.items.put": () => ({
          outcome: "saved" as const,
          revision: 2,
        }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: connectedKeys }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/model-provider-keys/opencode/anthropic",
      () => {
        connectedKeys = [
          ...connectedKeys,
          {
            harnessId: "opencode",
            modelProviderId: "anthropic",
            state: "live",
          },
        ];
        return jsonEnvironmentAnswer({});
      },
    );
    harness.cloudResponses.set(
      "DELETE /api/v3/environments/env-a/model-provider-keys/opencode/openai",
      () => {
        connectedKeys = connectedKeys.filter(
          (row) => row.modelProviderId !== "openai",
        );
        return jsonEnvironmentAnswer({});
      },
    );

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(railButton("OpenCode")).toBeTruthy();
    });
    await userEvent.click(railButton("OpenCode"));
    await userEvent.click(screen.getByRole("tab", { name: "Model Providers" }));

    const section = await screen.findByTestId("cloud-model-providers-section");
    expect(
      await within(section).findByRole("button", { name: "Disconnect OpenAI" }),
    ).toBeTruthy();

    // Filter to Connected hides Available Anthropic, and back to All restores it.
    await userEvent.click(screen.getByTestId("model-providers-filter-button"));
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "Connected" }),
    );
    expect(
      within(section).queryByRole("button", { name: "Connect Anthropic" }),
    ).toBeNull();
    await userEvent.click(screen.getByTestId("model-providers-filter-button"));
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "All" }),
    );

    // Search narrows rows.
    const search = screen.getByTestId("model-providers-search-input");
    await userEvent.type(search, "Anthropic");
    expect(
      within(section).queryByRole("button", { name: "Disconnect OpenAI" }),
    ).toBeNull();
    await userEvent.click(
      within(section).getByRole("button", { name: "Connect Anthropic" }),
    );
    await userEvent.type(
      within(section).getByLabelText("Anthropic API key"),
      "sk-ant-test-key",
    );
    await userEvent.click(
      within(section).getByRole("button", { name: "Save" }),
    );
    await waitFor(() => {
      const anthropicPut = harness.cloudRequests.find(
        (req) =>
          req.method === "PUT" &&
          req.url.includes("/model-provider-keys/opencode/anthropic"),
      );
      expect(anthropicPut).toBeDefined();
      expect(anthropicPut?.body).toEqual({
        key: "sk-ant-test-key",
        onlyIfAbsent: true,
      });
    });

    await userEvent.clear(search);
    await userEvent.click(
      within(section).getByRole("switch", { name: "Show OpenAI in Traycer" }),
    );
    await userEvent.click(
      within(section).getByRole("button", { name: "Disconnect OpenAI" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toContainEqual(
        expect.objectContaining({
          kind: "model_provider_config",
          key: "opencode:openai",
          value: { hidden: true },
        }),
      );
      expect(
        harness.cloudRequests.some(
          (req) =>
            req.method === "DELETE" &&
            req.url.includes("/model-provider-keys/opencode/openai"),
        ),
      ).toBe(true);
    });
  });

  it("gates Connect & Save on settled shared keys, blocks Save & Enter when a warm refresh introduces the ID, sends create-only PUTs, and handles 409 provider_key_present safely", async () => {
    async function holdingNotifications(
      run: () => Promise<void>,
    ): Promise<void> {
      const held: Array<() => void> = [];
      notifyManager.setScheduler((callback) => {
        held.push(callback);
      });
      try {
        await run();
      } finally {
        notifyManager.setScheduler((callback) => setTimeout(callback, 0));
        for (const callback of held) callback();
      }
    }

    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];
    let connectedKeys: Array<{
      readonly harnessId: string;
      readonly modelProviderId: string;
      readonly state: "live";
    }> = [];
    let keysMode: "deferred" | "failed" | "live" = "deferred";
    let heldGet = Promise.withResolvers<EnvironmentTransportAnswer>();
    let getRequested = false;

    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => {
        getRequested = true;
        if (keysMode === "deferred") {
          return heldGet.promise;
        }
        if (keysMode === "failed") {
          return {
            status: 500,
            text: JSON.stringify({ code: "request_failed" }),
          };
        }
        return jsonEnvironmentAnswer({ modelProviderKeys: connectedKeys });
      },
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/model-provider-keys/opencode/anthropic",
      () => {
        connectedKeys = [
          ...connectedKeys,
          {
            harnessId: "opencode",
            modelProviderId: "anthropic",
            state: "live",
          },
        ];
        return {
          status: 409,
          text: JSON.stringify({
            statusCode: 409,
            code: "provider_key_present",
            error: "raw-server-conflict-detail-77",
          }),
        };
      },
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/model-provider-keys/opencode/mistral",
      () => {
        connectedKeys = [
          ...connectedKeys,
          {
            harnessId: "opencode",
            modelProviderId: "mistral",
            state: "live",
          },
        ];
        return jsonEnvironmentAnswer({});
      },
    );

    const keyPuts = () =>
      harness.cloudRequests.filter(
        (req) =>
          req.method === "PUT" && req.url.includes("/model-provider-keys/"),
      );

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(railButton("OpenCode")).toBeTruthy();
    });
    await userEvent.click(railButton("OpenCode"));
    await userEvent.click(screen.getByRole("tab", { name: "Model Providers" }));

    const section = await screen.findByTestId("cloud-model-providers-section");
    await waitFor(() => {
      expect(getRequested).toBe(true);
    });

    // 1a. Delayed GET: Connect controls are disabled and send 0 PUTs.
    const connectOpenAiCold = within(section).getByRole("button", {
      name: "Connect OpenAI",
    });
    expect(connectOpenAiCold).toHaveProperty("disabled", true);
    await pressThroughNextTask(() => fireEvent.click(connectOpenAiCold));
    expect(within(section).queryByLabelText("OpenAI API key")).toBeNull();
    expect(keyPuts()).toHaveLength(0);

    // 1b. Failed GET: Connect controls stay disabled and send 0 PUTs.
    keysMode = "failed";
    const modelKeys = hostOverrideQueryKeys.modelProviderKeys(
      "env-a",
      TEAM_TEST_VIEWER,
    );
    await act(async () => {
      await holdingNotifications(async () => {
        heldGet.resolve({
          status: 500,
          text: JSON.stringify({ code: "request_failed" }),
        });
        await harness.queryClient.invalidateQueries({ queryKey: modelKeys });
        expect(harness.queryClient.getQueryState(modelKeys)?.status).toBe(
          "error",
        );
      });
    });
    expect(
      within(section).getByRole("button", { name: "Connect OpenAI" }),
    ).toHaveProperty("disabled", true);
    await pressThroughNextTask(() => {
      fireEvent.click(
        within(section).getByRole("button", { name: "Connect OpenAI" }),
      );
    });
    expect(within(section).queryByLabelText("OpenAI API key")).toBeNull();
    expect(keyPuts()).toHaveLength(0);

    expect(within(section).getByRole("status").textContent).toContain(
      "Couldn't read model provider keys.",
    );
    keysMode = "live";
    await userEvent.click(
      within(section).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(modelKeys)?.status).toBe(
        "success",
      );
      expect(keyPuts()).toHaveLength(0);
    });
    const connectOpenAiWarm = await within(section).findByRole("button", {
      name: "Connect OpenAI",
    });
    await waitFor(() => {
      expect(connectOpenAiWarm).toHaveProperty("disabled", false);
    });
    await userEvent.click(connectOpenAiWarm);
    const openAiInput = within(section).getByLabelText("OpenAI API key");
    await userEvent.type(openAiInput, "sk-openai-synth-warm-race");
    const openAiSave = within(section).getByRole("button", { name: "Save" });
    expect(openAiSave).toHaveProperty("disabled", false);

    // Also verify a pending warm refresh disables Save/input and blocks Enter + Save.
    heldGet = Promise.withResolvers<EnvironmentTransportAnswer>();
    keysMode = "deferred";
    void harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await waitFor(() => {
      expect(openAiSave).toHaveProperty("disabled", true);
    });
    const pressEnterAndSave = () => {
      fireEvent.keyDown(openAiInput, { key: "Enter" });
      fireEvent.click(openAiSave);
    };
    await pressThroughNextTask(pressEnterAndSave);
    expect(keyPuts()).toHaveLength(0);

    keysMode = "live";
    heldGet.resolve(jsonEnvironmentAnswer({ modelProviderKeys: [] }));
    await waitFor(() => {
      expect(openAiSave).toHaveProperty("disabled", false);
    });

    // Warm refresh introduces opencode/openai in cache before React re-renders: Enter & Save send 0 PUTs.
    await holdingNotifications(async () => {
      connectedKeys = [
        { harnessId: "opencode", modelProviderId: "openai", state: "live" },
      ];
      await harness.queryClient.invalidateQueries({
        queryKey: hostOverrideQueryKeys.environment("env-a"),
      });
      await pressThroughNextTask(pressEnterAndSave);
      expect(keyPuts()).toHaveLength(0);
    });
    expect(
      await within(section).findByRole("button", { name: "Disconnect OpenAI" }),
    ).toBeTruthy();

    // 3a. Confirmed absence -> create-only PUT with onlyIfAbsent: true + 409 provider_key_present refreshes & shows safe conflict notice.
    await userEvent.click(
      within(section).getByRole("button", { name: "Connect Anthropic" }),
    );
    const anthropicInput = within(section).getByLabelText("Anthropic API key");
    expect(anthropicInput).toHaveProperty("disabled", false);
    await userEvent.type(anthropicInput, "sk-ant-synth-conflict-01");
    expect(anthropicInput).toHaveProperty("value", "sk-ant-synth-conflict-01");
    const anthropicSave = within(section).getByRole("button", { name: "Save" });
    expect(anthropicSave).toHaveProperty("disabled", false);
    await userEvent.click(anthropicSave);

    await waitFor(() => {
      expect(keyPuts()).toHaveLength(1);
    });
    expect(
      await within(section).findByText(
        "Changed by another member a moment ago",
      ),
    ).toBeTruthy();
    expect(
      await within(section).findByRole("button", {
        name: "Disconnect Anthropic",
      }),
    ).toBeTruthy();
    expect(keyPuts()[0]?.body).toEqual({
      key: "sk-ant-synth-conflict-01",
      onlyIfAbsent: true,
    });
    expect(document.body.textContent).not.toContain("sk-ant-synth-conflict-01");
    expect(document.body.textContent).not.toContain(
      "raw-server-conflict-detail-77",
    );

    // 3b. Confirmed absence -> one create-only PUT succeeds cleanly and clears conflict notice.
    await userEvent.click(
      within(section).getByRole("button", { name: "Connect Mistral" }),
    );
    await userEvent.type(
      within(section).getByLabelText("Mistral API key"),
      "sk-mistral-synth-create-02",
    );
    await userEvent.click(
      within(section).getByRole("button", { name: "Save" }),
    );

    expect(
      await within(section).findByRole("button", {
        name: "Disconnect Mistral",
      }),
    ).toBeTruthy();
    expect(
      within(section).queryByText("Changed by another member a moment ago"),
    ).toBeNull();
    expect(keyPuts()).toHaveLength(2);
    expect(keyPuts()[1]?.body).toEqual({
      key: "sk-mistral-synth-create-02",
      onlyIfAbsent: true,
    });
    expect(document.body.textContent).not.toContain(
      "sk-mistral-synth-create-02",
    );
  });

  it("drops a Connect draft when edit access is lost and starts empty after access returns", async () => {
    const harness = await mountProvidersPage({
      items: () => [enabledOn("opencode", 1)],
      extraHandlers: {},
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: [] }),
    );
    const page = (role: "editor" | "viewer") => (
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentProviderSource />
      </ConfigurationSourceContext.Provider>
    );
    const view = render(page("editor"), { wrapper: harness.Wrapper });
    await waitFor(() => expect(railButton("OpenCode")).toBeTruthy());
    await userEvent.click(railButton("OpenCode"));
    await userEvent.click(screen.getByRole("tab", { name: "Model Providers" }));
    const connect = await screen.findByRole("button", {
      name: "Connect OpenAI",
    });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    await userEvent.click(connect);
    fireEvent.change(screen.getByLabelText("OpenAI API key"), {
      target: { value: "synthetic-connect-draft" },
    });
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      false,
    );
    view.rerender(page("viewer"));
    expect(screen.queryByLabelText("OpenAI API key")).toBeNull();
    expect(connect).toHaveProperty("disabled", true);
    view.rerender(page("editor"));
    expect(screen.queryByLabelText("OpenAI API key")).toBeNull();
    await userEvent.click(connect);
    expect(screen.getByLabelText("OpenAI API key")).toHaveProperty("value", "");
  });

  it("keeps native removal closed when a pending key refresh resolves with the same native-only provider", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {
        "providers.modelProviderAuth": () => ({ result: { kind: "done" } }),
      },
    });
    const keys = hostOverrideQueryKeys.modelProviderKeys(
      "env-a",
      TEAM_TEST_VIEWER,
    );
    const pendingKeys = Promise.withResolvers<EnvironmentTransportAnswer>();
    const url = "GET /api/v3/environments/env-a/model-provider-keys";
    const empty = jsonEnvironmentAnswer({ modelProviderKeys: [] });
    harness.cloudResponses.set(url, () => empty);
    const native = {
      id: "openai",
      name: "OpenAI",
      sourceLabel: "API key",
      canDisconnect: true,
      configDeclaredCustom: false,
    } as const;
    const baseMode = {
      kind: "host" as const,
      hostId: reachableHost.hostId,
      hostDisplayName: "Mac",
      environmentName: "Acme",
      overrides: [],
      focusKey: null,
      overridesReady: true,
      nativeProviders: [native],
      liveClient: resolveNamedHostClient(
        requireTeamEnvironmentAuthnBinding(),
        reachableHost.hostId,
      ),
      offlineNote: null,
    };
    render(
      <CloudModelProvidersSection
        environmentId="env-a"
        providerId="opencode"
        items={[]}
        canEdit
        mode={baseMode}
      />,
      { wrapper: harness.Wrapper },
    );
    const remove = { name: "Remove OpenAI" };
    await userEvent.click(await screen.findByRole("button", remove));
    expect(
      await screen.findByRole("dialog", { name: "Remove provider" }),
    ).toBeTruthy();

    harness.cloudResponses.set(url, () => pendingKeys.promise);
    const refreshing = harness.queryClient.invalidateQueries({
      queryKey: keys,
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", remove)).toBeNull();
    });
    pendingKeys.resolve(empty);
    await refreshing;
    expect(await screen.findByRole("button", remove)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.modelProviderAuth")).toEqual([]);
    await userEvent.click(screen.getByRole("button", remove));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(hostIdsOf(harness, "providers.modelProviderAuth")).toEqual([
      reachableHost.hostId,
    ]);
    expect(harness.paramsOf("providers.modelProviderAuth")).toEqual([
      {
        providerId: "opencode",
        action: { action: "disconnect", modelProviderId: "openai" },
      },
    ]);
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
    expect(
      screen.getByText("Inherited from the environment (120 s)."),
    ).toBeTruthy();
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

  it("delivers a refused enable write after selecting another provider in the same environment", async () => {
    const refusal = Promise.withResolvers<{ readonly outcome: "forbidden" }>();
    const harness = await mountProvidersPage({
      items: () => [enabledOn("opencode", 1)],
      extraHandlers: {
        "environment.configuration.items.put": () => refusal.promise,
      },
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await waitFor(() => expect(railButton("OpenCode")).toBeTruthy());
    await userEvent.click(railButton("OpenCode"));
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

  function enabledOn(
    key: string,
    revision: number,
  ): EnvironmentConfigurationItem {
    return configurationItem({
      kind: "provider_enabled",
      key,
      value: { enabled: true },
      revision,
    });
  }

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
    await waitFor(() => {
      expect(railButton("Droid")).toBeTruthy();
    });
    await userEvent.click(railButton("Droid"));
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
    await waitFor(() => expect(railButton("OpenCode")).toBeTruthy());
    await userEvent.click(railButton("OpenCode"));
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
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await userEvent.click(
      await screen.findByRole("button", { name: /^Claude Code/ }),
    );
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const input = await screen.findByTestId("cloud-claude-session-name-input");
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("expected the session name input");
    }
    expect(input.value).toBe("work-{id}");
    await userEvent.clear(input);
    const group = screen.getByTestId("cloud-claude-session-name-group");
    await userEvent.click(within(group).getByRole("button", { name: "Save" }));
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

    cleanup();
    resetTeamPageHarness();
    const storedTemplate: EnvironmentConfigurationItem[] = [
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
    const refused = await mountProvidersPage({
      items: () => storedTemplate,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
      },
    });
    refused.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/provider_options",
      () => ({ status: 400, text: JSON.stringify({ code: "item_invalid" }) }),
    );
    render(<EnvironmentProviderSource />, { wrapper: refused.Wrapper });
    await userEvent.click(
      await screen.findByRole("button", { name: /^Claude Code/ }),
    );
    await userEvent.click(screen.getByRole("tab", { name: "CLI & Args" }));
    const refusedInput = await screen.findByTestId(
      "cloud-claude-session-name-input",
    );
    await userEvent.clear(refusedInput);
    await userEvent.click(
      within(screen.getByTestId("cloud-claude-session-name-group")).getByRole(
        "button",
        { name: "Save" },
      ),
    );
    expect(
      (
        await within(screen.getByTestId("cloud-provider-options")).findByRole(
          "status",
        )
      ).textContent,
    ).toBe("Couldn't save these settings.");
    if (!(refusedInput instanceof HTMLInputElement)) {
      throw new Error("expected the session name input");
    }
    expect(refusedInput.value).toBe("");
    const sent = refused.cloudRequests.find(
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
  });
});
