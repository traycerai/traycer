import "../../../../../__tests__/test-browser-apis";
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
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import {
  registerDetailsProvider,
  type DetailsProvider,
} from "@/lib/settings-details-entry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import {
  negotiateMethods,
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "./mcp-skills-test-support";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  configurationItem,
  hostIdsOf,
  mountTeamPage,
  mountVerifiedTeamProvidersPage,
  personalPoolSource,
  poolSource,
  registerBorrowableRemoteSession,
  setTeamPageHostDirectoryAvailability,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  profile,
  envOverride,
  pack,
  cursorProviderListRow,
  cursorProfile,
  cursorKey,
  publishSettingsApi,
  railButton,
  railPieces,
  profileTriggerName,
  handlers,
} from "./team-providers-test-support";
import {
  askedKinds,
  itemReadsCloud,
  PROVIDERS_PAGE_KINDS,
  rowsOfEveryKind,
} from "./every-kind-items-test-support";

function phoneProviderButton(providerId: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `[data-settings-provider-id="${providerId}"]`,
  );
  if (button === null) {
    throw new Error(`Provider ${providerId} is missing from the phone list`);
  }
  return button;
}

const apiKeyPageHost = vi.hoisted(
  (): { hostId: string | null; viewerId: string } => ({
    hostId: null,
    viewerId: "user-me",
  }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/host")>();
  const runtime = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { useContext } = await import("react");
  return {
    ...original,
    useHostClient: () => {
      const provided = useContext(runtime.HostRuntimeContext);
      return provided !== null && typeof provided.hostId === "string"
        ? provided.hostClient
        : requireTeamHostClient();
    },
    useHostBinding: () =>
      useContext(runtime.HostRuntimeContext) ??
      requireTeamEnvironmentAuthnBinding(),
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { useContext } = await import("react");
  return {
    ...original,
    useHostClient: () => {
      const provided = useContext(original.HostRuntimeContext);
      return provided !== null && typeof provided.hostId === "string"
        ? provided.hostClient
        : requireTeamHostClient();
    },
    useHostBinding: () =>
      useContext(original.HostRuntimeContext) ??
      requireTeamEnvironmentAuthnBinding(),
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => apiKeyPageHost.viewerId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : requireTeamEnvironmentAuthnBinding().hostClient.createRequesterForHostId(
          hostId,
        ),
}));
vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const { useContext } = await import("react");
  const { HostRuntimeContext } = await import("@/lib/host/runtime");
  return {
    useAddressableHostId: () => {
      const provided = useContext(HostRuntimeContext);
      return typeof provided?.hostId === "string"
        ? provided.hostId
        : apiKeyPageHost.hostId;
    },
  };
});
vi.mock("@/components/settings/secrets/secret-row", () => ({
  SecretRow: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));

function seedLegacyProviderRecords(
  harness: TeamPageHarness,
  source: ConfigurationSource,
): void {
  if (source.kind !== "pool") {
    throw new Error("Legacy provider records require a pool source.");
  }
  const viewerId = useAuthStore.getState().contextMetadata?.userId ?? "";
  const queryKey = cloudProviderKeyKeys.records(
    viewerId,
    harness.auth.getIdentityGeneration(),
    source.environmentId,
  );
  harness.queryClient.setQueryDefaults(queryKey, { staleTime: Infinity });
  harness.queryClient.setQueryData<EnvironmentProfileRecords>(queryKey, {
    profileSyncEnabled: false,
    environmentRevision: null,
    providers: [],
    removedProfiles: [],
    providerKeys: [],
    accountAliases: [],
  });
}

afterEach(() => {
  cleanup();
  apiKeyPageHost.viewerId = "user-me";
  resetTeamPageHarness();
  resetNegotiatedManifests();
  apiKeyPageHost.hostId = null;
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useProvidersFocusStore.getState().clearFocusHarnessId();
  useProvidersFocusStore.getState().clearFocusTab();
  setSystemTabModalApi(null);
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.doUnmock("@/lib/host");
  vi.doUnmock("@/lib/host/runtime");
  vi.doUnmock("@/hooks/chats/use-cloud-chat-queries");
  vi.doUnmock("@/hooks/host/use-host-client-for-host-id");
  vi.doUnmock("@/hooks/host/use-addressable-host-id");
  vi.doUnmock("@/components/settings/secrets/secret-row");
  vi.doUnmock("@/lib/links/open-link");
});

describe("Provider settings for an environment", () => {
  it("shows every provider and follows the first configured row until a click", async () => {
    const setSection = vi.fn<(section: SettingsSectionId) => void>();
    publishSettingsApi(setSection);
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      ...handlers(() => []),
      "environment.plans.list": () => ({
        plans: [
          {
            profileId: "plan-codex",
            harness: "codex",
            status: "linked" as const,
            linkedBy: { name: "Ada", you: false },
          },
        ],
      }),
      "environment.secrets.list": () => ({
        secrets: [cursorKey],
        removed: [],
      }),
    });
    seedLegacyProviderRecords(harness, source);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
    expect(screen.getByText("in this team")).toBeTruthy();
    const rail = await screen.findByRole("navigation", {
      name: "Providers",
    });
    expect(rail.className).toContain("hidden");
    expect(rail.className).toContain("md:flex");
    expect(
      within(rail).getByRole("button", { name: "Filter providers" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(railButton("Codex").getAttribute("aria-current")).toBe("true");
    });
    expect(screen.queryByRole("combobox", { name: "Linked plan" })).toBeNull();
    expect(railPieces("Codex")).toEqual({ title: "Codex", subtitle: null });
    expect(railPieces("Cursor")).toEqual({ title: "Cursor", subtitle: "key" });
    expect(
      within(rail).queryByRole("button", { name: /^Claude Code/ }),
    ).toBeTruthy();
    expect(rail.textContent).not.toContain("plan");
    expect(rail.textContent).not.toContain("No profiles");
    expect(screen.queryByRole("button", { name: "Open Secrets" })).toBeNull();
    expect(
      within(rail).queryByRole("button", { name: "Add provider" }),
    ).toBeNull();
    expect(railPieces("Claude Code")).toEqual({
      title: "Claude Code",
      subtitle: null,
    });
    const search = within(rail).getByRole("textbox", {
      name: "Search providers",
    });
    await userEvent.type(search, "Claude");
    expect(within(rail).queryByRole("button", { name: /^Codex/ })).toBeNull();
    expect(screen.getByText("OpenAI's Codex CLI.")).toBeTruthy();
    await userEvent.clear(search);
    await userEvent.click(phoneProviderButton("claude-code"));
    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");
    expect(railButton("Codex").getAttribute("aria-current")).toBeNull();
    expect(railButton("Claude Code")).toBeTruthy();
    expect(setSection).not.toHaveBeenCalled();
    expect(harness.paramsOf("environment.configuration.items")[0]).toEqual({
      environmentId: "env-a",
    });
  });

  it("keeps a provider on the rail while its plan or secrets read is still out", async () => {
    const plans = Promise.withResolvers<{ plans: [] }>();
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => []),
      "environment.plans.list": () => plans.promise,
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const rail = await screen.findByRole("navigation", {
      name: "Providers",
    });
    expect(
      within(rail).queryByRole("button", { name: "Add provider" }),
    ).toBeNull();
    expect(
      within(rail).getByRole("button", { name: /^Command Code/ }),
    ).toBeTruthy();
    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");

    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));

    await act(async () => {
      plans.resolve({ plans: [] });
      await plans.promise;
    });
    expect(
      within(rail).queryByRole("button", { name: "Add provider" }),
    ).toBeNull();
    expect(
      within(rail).getByRole("button", { name: /^Command Code/ }),
    ).toBeTruthy();
    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");
    expect(
      screen.getByRole("tab", { name: "Env", selected: true }),
    ).toBeTruthy();
    expect(harness.paramsOf("environment.plans.list").length).toBeGreaterThan(
      0,
    );
  });

  it("puts a Personal provider with managed profiles in the configured group", async () => {
    const harness = mountTeamPage(personalPoolSource(), {
      ...handlers(() => [
        cursorProfile("Cursor Work", 1),
        cursorProfile("Cursor Home", 2),
      ]),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const rail = await screen.findByRole("navigation", {
      name: "Providers",
    });
    await waitFor(() => {
      expect(railButton("Cursor").getAttribute("aria-current")).toBe("true");
    });
    expect(railPieces("Cursor")).toEqual({
      title: "Cursor",
      subtitle: null,
    });
    expect(
      within(rail).queryByRole("button", { name: /^Claude Code/ }),
    ).toBeTruthy();
    expect(rail.textContent).not.toContain("plan");
    expect(rail.textContent).not.toContain("key");
    expect(rail.textContent).not.toContain("No profiles");
    await userEvent.click(railButton("Claude Code"));
    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");
    expect(railButton("Cursor").getAttribute("aria-current")).toBeNull();
    expect(harness.paramsOf("environment.configuration.items")[0]).toEqual({
      environmentId: "env-personal",
    });
  });

  it("puts a Personal provider with a live key and no profiles in the configured group", async () => {
    const source = personalPoolSource();
    const harness = mountTeamPage(source, {
      ...handlers(() => []),
      "environment.secrets.list": () => ({
        secrets: [cursorKey],
        removed: [],
      }),
    });
    seedLegacyProviderRecords(harness, source);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const rail = await screen.findByRole("navigation", {
      name: "Providers",
    });
    await waitFor(() => {
      expect(railButton("Cursor").getAttribute("aria-current")).toBe("true");
    });
    expect(railPieces("Cursor")).toEqual({ title: "Cursor", subtitle: "key" });
    expect(
      within(rail).queryByRole("button", { name: /^Claude Code/ }),
    ).toBeTruthy();
    expect(railButton("Claude Code").getAttribute("aria-current")).toBeNull();
  });

  it("puts a Personal provider with a linked plan and no profiles in the configured group", async () => {
    const harness = mountTeamPage(personalPoolSource(), {
      ...handlers(() => []),
      "environment.plans.list": () => ({
        plans: [
          {
            profileId: "plan-codex",
            harness: "codex",
            status: "linked" as const,
            linkedBy: { name: "Ada", you: true },
          },
        ],
      }),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const rail = await screen.findByRole("navigation", {
      name: "Providers",
    });
    await waitFor(() => {
      expect(railButton("Codex").getAttribute("aria-current")).toBe("true");
    });
    expect(railPieces("Codex")).toEqual({ title: "Codex", subtitle: null });
    expect(
      within(rail).queryByRole("button", { name: /^Cursor/ }),
    ).toBeTruthy();
    expect(
      within(rail).queryByRole("button", { name: /^Claude Code/ }),
    ).toBeTruthy();
  });

  it("keeps every Personal provider visible before and after its secrets read settles", async () => {
    const secrets = Promise.withResolvers<{ secrets: []; removed: [] }>();
    const harness = mountTeamPage(personalPoolSource(), {
      ...handlers(() => []),
      "environment.secrets.list": () => secrets.promise,
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const rail = await screen.findByRole("navigation", {
      name: "Providers",
    });
    expect(
      within(rail).queryByRole("button", { name: "Add provider" }),
    ).toBeNull();
    expect(
      within(rail).getByRole("button", { name: /^Command Code/ }),
    ).toBeTruthy();

    await act(async () => {
      secrets.resolve({ secrets: [], removed: [] });
      await secrets.promise;
    });
    expect(
      within(rail).getByRole("button", { name: /^Command Code/ }),
    ).toBeTruthy();
    expect(railButton("Claude Code").getAttribute("aria-current")).toBe("true");
  });

  it("orders Profiles & Limits as Profiles, then the selected profile's rate limits inside the same card", async () => {
    apiKeyPageHost.viewerId = "team-test-user";
    const source = poolSource("editor");
    const harness = mountVerifiedTeamProvidersPage(
      source,
      {
        ...handlers(() => [profile(true, 1)]),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "environment.secrets.list": () => ({
          secrets: [cursorKey],
          removed: [],
        }),
        "providers.list": () => ({
          providers: [
            {
              ...providerState("claude-code", null),
              enabled: true,
              profiles: [
                {
                  profileId: "prof-1",
                  kind: "managed",
                  label: "Work",
                  accentColor: null,
                  enabled: true,
                  authType: "oauth",
                  auth: {
                    status: "authenticated",
                    badgeText: null,
                    label: null,
                    detail: null,
                  },
                  identity: null,
                  usageUpdatedAt: null,
                  rateLimitStatus: "unknown",
                  rateLimitLimitedScopes: null,
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
              ],
            },
            cursorProviderListRow(),
          ],
          native: null,
        }),
        "host.getRateLimitUsage": () => ({
          totalTokens: 0,
          remainingTokens: 0,
          providerRateLimits: {
            provider: "claude-code" as const,
            available: false as const,
            reason: "not_signed_in" as const,
          },
        }),
      },
      {
        "providers.list": { major: 10, minor: 20 },
        "host.getRateLimitUsage": { major: 6, minor: 1 },
      },
    );
    negotiateMethods({
      "providers.list": { major: 10, minor: 20 },
      "host.getRateLimitUsage": { major: 6, minor: 1 },
    });
    negotiateMethodsOn(reachableHost.hostId, {
      "providers.list": { major: 10, minor: 20 },
      "host.getRateLimitUsage": { major: 6, minor: 1 },
    });
    registerBorrowableRemoteSession(reachableHost.hostId);
    seedLegacyProviderRecords(harness, source);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(railButton("Claude Code").getAttribute("aria-current")).toBe(
        "true",
      );
    });
    expect(screen.queryByRole("heading", { name: "Key" })).toBeNull();
    expect(screen.queryByText("CURSOR_API_KEY")).toBeNull();
    const panel = screen.getByRole("tabpanel");
    const profilesHeading = await within(panel).findByRole("heading", {
      name: "Profiles",
    });
    const rateLimitsLabel = await within(panel).findByText("Rate limits");
    expect(profilesHeading.closest("section")).toBe(
      rateLimitsLabel.closest("section"),
    );
    expect(
      profilesHeading.compareDocumentPosition(rateLimitsLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(panel).queryByRole("region", { name: "Key" })).toBeNull();
    expect(within(panel).queryByRole("region", { name: "Plans" })).toBeNull();
    expect(harness.paramsOf("environment.secrets.list").length).toBeGreaterThan(
      0,
    );
  });

  it("saves a variable override under the provider's prefix at the displayed revision", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => [envOverride("https://old.example", 7)]),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 8,
      }),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("navigation", { name: "Providers" });
    await userEvent.click(phoneProviderButton("claude-code"));
    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
    await userEvent.click(
      await screen.findByRole("textbox", {
        name: "Value for ANTHROPIC_BASE_URL",
      }),
    );
    const field = await screen.findByLabelText("Value for ANTHROPIC_BASE_URL");
    await userEvent.clear(field);
    await userEvent.type(field, "https://new.example");
    fireEvent.blur(field);

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "env_override",
          key: "claude:ANTHROPIC_BASE_URL",
          os: "any",
          value: { value: "https://new.example" },
          revision: 7,
          from: null,
        },
      ]);
    });
  });

  it("shows a provider override's awaiting-readback line and Retry only on the provider it belongs to", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => [
        envOverride("https://old.example", 7),
        profile(true, 1),
        cursorProfile("Work", 1),
      ]),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 8,
      }),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => expect(railButton("Claude Code")).toBeTruthy());
    await userEvent.click(railButton("Claude Code"));
    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
    await userEvent.click(
      await screen.findByRole("textbox", {
        name: "Value for ANTHROPIC_BASE_URL",
      }),
    );
    const field = await screen.findByLabelText("Value for ANTHROPIC_BASE_URL");
    await userEvent.clear(field);
    await userEvent.type(field, "https://new.example");
    fireEvent.blur(field);
    const refreshed = "Saved, but latest settings haven't refreshed.";
    expect(await screen.findByText(refreshed)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    await userEvent.click(railButton("Cursor"));
    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
    expect(screen.queryByText(refreshed)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    await userEvent.click(railButton("Claude Code"));
    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
    expect(screen.getByText(refreshed)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("describes the selected provider's variables on its Env tab with a reachable host", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => [envOverride("https://old.example", 7)]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [providerState("claude-code", null)],
        native: null,
      }),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));

    const subtitle = await screen.findByTestId("team-provider-env-subtitle");
    expect(subtitle.textContent).toBe("Variables for the selected provider.");
  });

  it("describes the selected provider's variables on its Env tab without a reachable host", async () => {
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers(() => [envOverride("https://old.example", 7)]),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));

    const subtitle = await screen.findByTestId("team-provider-env-subtitle");
    expect(subtitle.textContent).toBe("Variables for the selected provider.");
  });

  it("describes a native-config-only provider's variables on its Env tab", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [cursorProviderListRow()],
        native: null,
      }),
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("navigation", { name: "Providers" });
    await userEvent.click(phoneProviderButton("cursor"));
    await userEvent.click(await screen.findByRole("tab", { name: "Env" }));

    const subtitle = await screen.findByTestId("team-provider-env-subtitle");
    expect(subtitle.textContent).toBe("Variables for the selected provider.");
  });

  it("shows the Managed CLI table without a separate pack-policy input box, and locks viewer enablement", async () => {
    apiKeyPageHost.viewerId = "team-test-user";
    const claudeWithCli = {
      ...providerState("claude-code", null),
      packId: "claude-pack",
      candidates: [
        {
          kind: "bundled" as const,
          path: "",
          version: "1.2.0",
          available: true,
          versionPending: false,
        },
      ],
      managedVersions: {
        autoDownload: true,
        pinnedVersion: null,
        updateAvailable: null,
        sharedWithProviders: [],
        totalSizeBytes: null,
        available: [
          {
            version: "3.0.0",
            sizeBytes: 1,
            certification: "eligible" as const,
            recommended: false,
            current: false,
            installState: { status: "installed" as const },
          },
        ],
      },
      nativeCapabilities: {
        ...providerState("claude-code", null).nativeCapabilities,
        supportedTabs: ["general" as const],
      },
    };
    const providerHandlers = {
      ...handlers(() => [
        pack("1.2.0", 3),
        { ...pack("9.9.9", 8), key: "unreported-pack" },
      ]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [claudeWithCli],
        native: null,
      }),
    };
    const negotiated = {
      "providers.list": { major: 10, minor: 20 },
      "providers.installPackVersion": { major: 1, minor: 0 },
      "providers.removePackVersion": { major: 1, minor: 0 },
      "providers.usePackVersion": { major: 1, minor: 2 },
      "providers.setPackPolicy": { major: 1, minor: 1 },
    };
    const editor = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      providerHandlers,
      negotiated,
    );
    negotiateMethodsOn(reachableHost.hostId, negotiated);
    registerBorrowableRemoteSession(reachableHost.hostId);
    const { unmount } = render(<EnvironmentProviderSource />, {
      wrapper: editor.Wrapper,
    });

    await userEvent.click(
      await screen.findByRole("tab", { name: "CLI & Args" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "claude-pack CLI version" }),
    );
    expect(
      await screen.findByTestId("provider-pack-version-manager"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("switch", { name: "Auto-download updates" }),
    ).toBeNull();
    expect(screen.queryByLabelText("claude-pack pinned version")).toBeNull();
    expect(screen.queryByText(/unreported-pack/)).toBeNull();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(
      screen.getByRole("switch", { name: "Download updates automatically" }),
    );
    expect(editor.paramsOf("environment.configuration.items.put")).toEqual([
      {
        environmentId: "env-a",
        kind: "pack_policy",
        key: "claude",
        os: null,
        value: { pinnedVersion: "1.2.0", autoDownload: false },
        revision: 3,
        from: null,
      },
    ]);

    unmount();
    cleanup();
    resetTeamPageHarness();
    const viewer = mountVerifiedTeamProvidersPage(
      poolSource("viewer"),
      providerHandlers,
      negotiated,
    );
    negotiateMethodsOn(reachableHost.hostId, negotiated);
    registerBorrowableRemoteSession(reachableHost.hostId);
    render(<EnvironmentProviderSource />, { wrapper: viewer.Wrapper });
    await userEvent.click(
      await screen.findByRole("tab", { name: "CLI & Args" }),
    );
    const managed = await screen.findByTestId("environment-cli-version-row");
    expect(within(managed).getByText("Managed by Traycer.")).toBeTruthy();
    expect(within(managed).getByText("1.2.0")).toBeTruthy();
    const updates = screen.getByRole("switch", {
      name: "Download updates automatically",
    });
    expect(updates.hasAttribute("disabled")).toBe(true);
    expect(updates.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(/unreported-pack/)).toBeNull();
    expect(screen.queryByLabelText("claude pinned version")).toBeNull();
    expect(screen.queryByLabelText("claude-pack pinned version")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Add custom path/i }),
    ).toBeNull();
    await userEvent.click(
      await screen.findByRole("button", { name: "claude-pack CLI version" }),
    );
    const viewerMenu = await screen.findByTestId(
      "provider-pack-version-manager",
    );
    expect(
      screen.queryByRole("switch", { name: "Auto-download updates" }),
    ).toBeNull();
    const viewerUse = within(viewerMenu).getByRole("button", {
      name: "Use 3.0.0",
    });
    expect(viewerUse.hasAttribute("disabled")).toBe(true);
    await userEvent.click(viewerUse);
    expect(viewer.paramsOf("environment.configuration.items.put")).toEqual([]);
    expect(viewer.paramsOf("providers.usePackVersion")).toEqual([]);
    await userEvent.keyboard("{Escape}");
    const enable = screen.getByRole("switch", {
      name: "Claude Code enabled",
    });
    expect(enable.hasAttribute("disabled")).toBe(true);
    await userEvent.click(enable);
    expect(viewer.paramsOf("providers.setEnabled")).toEqual([]);
    expect(viewer.paramsOf("environment.configuration.items.put")).toEqual([]);
    await userEvent.click(screen.getByRole("tab", { name: "Env" }));
    expect(
      await screen.findByText("Variables for the selected provider."),
    ).toBeTruthy();
  });

  it("opens interactive Managed CLI version trigger, routes Check for updates to the pinned viewing computer and invalidates its providers.list, and omits reporting-host footer", async () => {
    apiKeyPageHost.viewerId = "team-test-user";
    let discovered = false;
    const claudeWithCli = (afterDiscovery: boolean) => ({
      ...providerState("claude-code", null),
      packId: "claude-pack",
      candidates: [
        {
          kind: "bundled" as const,
          path: "",
          version: "1.2.0",
          available: true,
          versionPending: false,
        },
      ],
      managedVersions: {
        autoDownload: true,
        pinnedVersion: "1.2.0",
        updateAvailable: afterDiscovery ? { version: "1.3.0" } : null,
        sharedWithProviders: [],
        totalSizeBytes: null,
        available: [
          {
            version: "1.2.0",
            sizeBytes: 1,
            certification: "eligible" as const,
            recommended: false,
            current: true,
            installState: { status: "installed" as const },
          },
          ...(afterDiscovery
            ? [
                {
                  version: "1.3.0",
                  sizeBytes: 2,
                  certification: "eligible" as const,
                  recommended: true,
                  current: false,
                  installState: { status: "absent" as const },
                },
              ]
            : []),
        ],
      },
      nativeCapabilities: {
        ...providerState("claude-code", null).nativeCapabilities,
        supportedTabs: ["general" as const],
      },
    });
    const studioHost = {
      ...reachableHost,
      hostId: "host-b",
      hostLabel: "Studio",
    };
    const providerHandlers = {
      ...handlers(() => [pack("1.2.0", 3)]),
      "environment.host.list": () => ({ hosts: [studioHost] }),
      "providers.list": () => ({
        providers: [claudeWithCli(discovered)],
        native: null,
      }),
      "providers.refreshPackDiscovery": () => {
        discovered = true;
        return {
          result: { ok: true as const, outcome: "moved" as const },
        };
      },
    };
    const negotiated = {
      "providers.list": { major: 10, minor: 20 },
      "providers.installPackVersion": { major: 1, minor: 0 },
      "providers.removePackVersion": { major: 1, minor: 0 },
      "providers.usePackVersion": { major: 1, minor: 2 },
      "providers.setPackPolicy": { major: 1, minor: 1 },
      "providers.refreshPackDiscovery": { major: 1, minor: 0 },
    };
    const editor = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      providerHandlers,
      negotiated,
    );
    negotiateMethodsOn(studioHost.hostId, negotiated);
    registerBorrowableRemoteSession(studioHost.hostId);
    render(<EnvironmentProviderSource />, { wrapper: editor.Wrapper });

    await userEvent.click(
      await screen.findByRole("tab", { name: "CLI & Args" }),
    );
    expect(screen.queryByText(/as reported by/i)).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Change reporting host" }),
    ).toBeNull();

    const trigger = await screen.findByRole("button", {
      name: "claude-pack CLI version",
    });
    expect(trigger.textContent).toBe("1.2.0");
    expect(trigger.querySelector("svg")).not.toBeNull();

    await userEvent.click(trigger);
    const popover = await screen.findByTestId("provider-pack-version-manager");
    expect(
      within(popover).queryByTestId("provider-pack-version-row-1.3.0"),
    ).toBeNull();

    const checkButton = within(popover).getByTestId(
      "provider-pack-discovery-check",
    );
    await userEvent.click(checkButton);
    await waitFor(() => {
      expect(hostIdsOf(editor, "providers.refreshPackDiscovery")).toEqual([
        "host-b",
      ]);
      expect(hostIdsOf(editor, "providers.list")).toEqual(["host-b", "host-b"]);
    });
    expect("host-b").not.toBe(requireTeamHostClient().getActiveHostId());
    expect(editor.paramsOf("providers.refreshPackDiscovery")).toEqual([
      { packId: "claude-pack" },
    ]);
    expect(
      await within(popover).findByTestId("provider-pack-version-row-1.3.0"),
    ).toBeTruthy();
  });

  it.each([
    {
      name: "viewingHost is a sandbox",
      primaryHost: {
        ...reachableHost,
        hostId: "sandbox-1",
        hostLabel: "Cloud Sandbox",
        kind: "sandbox" as const,
        reachable: true,
      },
    },
    {
      name: "viewingHost is an offline computer",
      primaryHost: {
        ...reachableHost,
        hostId: "host-a",
        hostLabel: "Offline Mac",
        kind: "personal" as const,
        reachable: true,
      },
    },
  ])(
    "falls back to the first online computer for rate limits and Managed CLI picker when $name",
    async ({ primaryHost }) => {
      apiKeyPageHost.viewerId = "team-test-user";
      const source = poolSource("editor");
      const studioHost = {
        ...reachableHost,
        hostId: "host-b",
        hostLabel: "Studio",
        kind: "personal" as const,
        reachable: true,
      };
      const negotiated = {
        "providers.list": { major: 10, minor: 20 },
        "host.getRateLimitUsage": { major: 6, minor: 1 },
        "providers.installPackVersion": { major: 1, minor: 0 },
        "providers.removePackVersion": { major: 1, minor: 0 },
        "providers.usePackVersion": { major: 1, minor: 2 },
        "providers.setPackPolicy": { major: 1, minor: 1 },
        "providers.refreshPackDiscovery": { major: 1, minor: 0 },
      };
      const claudeLive = {
        ...providerState("claude-code", null),
        enabled: true,
        packId: "claude-pack",
        candidates: [
          {
            kind: "bundled" as const,
            path: "",
            version: "1.2.0",
            available: true,
            versionPending: false,
          },
        ],
        managedVersions: {
          autoDownload: true,
          pinnedVersion: "1.2.0",
          updateAvailable: null,
          sharedWithProviders: [],
          totalSizeBytes: null,
          available: [
            {
              version: "1.2.0",
              sizeBytes: 1,
              certification: "eligible" as const,
              recommended: false,
              current: true,
              installState: { status: "installed" as const },
            },
          ],
        },
        profiles: [
          {
            profileId: "prof-1",
            kind: "managed" as const,
            label: "Work",
            accentColor: null,
            enabled: true,
            authType: "oauth" as const,
            auth: {
              status: "authenticated" as const,
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown" as const,
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            ambientDriftNotice: null,
          },
        ],
        nativeCapabilities: {
          ...providerState("claude-code", null).nativeCapabilities,
          supportedTabs: ["general" as const, "usage" as const],
        },
      };
      const harness = mountVerifiedTeamProvidersPage(
        source,
        {
          ...handlers(() => [profile(true, 1), pack("1.2.0", 3)]),
          "environment.host.list": () => ({
            hosts: [primaryHost, studioHost],
          }),
          "providers.list": () => ({
            providers: [claudeLive],
            native: null,
          }),
          "host.getRateLimitUsage": () => ({
            totalTokens: 0,
            remainingTokens: 0,
            providerRateLimits: {
              provider: "claude-code" as const,
              available: true as const,
              subscriptionType: "max",
              fiveHour: {
                usedPercent: 25,
                resetsAt: Date.now() + 60_000,
                durationMinutes: 300,
              },
              sevenDay: null,
              sevenDayOpus: null,
              sevenDaySonnet: null,
              modelScoped: [],
              extraUsage: null,
            },
          }),
          "providers.refreshPackDiscovery": () => ({
            result: { ok: true as const, outcome: "unchanged" as const },
          }),
        },
        negotiated,
      );
      negotiateMethodsOn(studioHost.hostId, negotiated);
      registerBorrowableRemoteSession(studioHost.hostId);
      // This window has no route to the first computer: it is offline here.
      setTeamPageHostDirectoryAvailability(primaryHost.hostId, false);
      seedLegacyProviderRecords(harness, source);
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      expect(await screen.findByText("Rate limits")).toBeTruthy();
      expect(await screen.findByText("25% used")).toBeTruthy();
      expect(hostIdsOf(harness, "host.getRateLimitUsage")).toEqual(["host-b"]);

      const initialListCount = hostIdsOf(harness, "providers.list").length;
      const refreshBtn = await screen.findByRole("button", {
        name: "Refresh all providers",
      });
      await userEvent.click(refreshBtn);
      await waitFor(() => {
        expect(hostIdsOf(harness, "providers.list").length).toBeGreaterThan(
          initialListCount,
        );
      });
      expect(
        hostIdsOf(harness, "providers.list").every((id) => id === "host-b"),
      ).toBe(true);

      await userEvent.click(
        await screen.findByRole("tab", { name: "CLI & Args" }),
      );
      const trigger = await screen.findByRole("button", {
        name: "claude-pack CLI version",
      });
      await userEvent.click(trigger);
      const checkBtn = await screen.findByTestId(
        "provider-pack-discovery-check",
      );
      await userEvent.click(checkBtn);
      await waitFor(() => {
        expect(hostIdsOf(harness, "providers.refreshPackDiscovery")).toEqual([
          "host-b",
        ]);
      });
    },
  );

  it("starts a newly selected provider on Profiles & Limits when the previous provider's Model Providers tab is gone", async () => {
    apiKeyPageHost.viewerId = "team-test-user";
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [
            providerState("opencode", null),
            providerState("codex", null),
          ],
          native: null,
        }),
      },
      { "providers.list": { major: 10, minor: 20 } },
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("navigation", { name: "Providers" });
    await userEvent.click(phoneProviderButton("opencode"));
    await userEvent.click(
      await screen.findByRole("tab", { name: "Model Providers" }),
    );
    expect(
      screen
        .getByRole("tab", { name: "Model Providers" })
        .getAttribute("aria-selected"),
    ).toBe("true");

    await userEvent.click(railButton("Codex"));

    await waitFor(() => {
      expect(screen.queryByRole("tab", { name: "Model Providers" })).toBeNull();
    });
    const plans = screen.getByRole("tab", { name: "Profiles & Limits" });
    expect(plans.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("id")).toBe(
      plans.getAttribute("aria-controls"),
    );
  });

  it("opens a variable row's Details on its actual item key, and the profile picker has none", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const provider = vi.fn<DetailsProvider>(() =>
      Promise.reject(new Error("no evidence")),
    );
    const unregister = registerDetailsProvider("env_override", provider);
    try {
      const harness = mountVerifiedTeamProvidersPage(
        poolSource("viewer"),
        {
          ...handlers(() => [
            profile(true, 4),
            envOverride("https://old.example", 7),
          ]),
          "providers.list": () => ({
            providers: [providerState("claude-code", null)],
            native: null,
          }),
        },
        null,
      );
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      expect(
        await screen.findByRole("switch", {
          name: "Allow agents to use Work",
        }),
      ).toBeTruthy();
      const profileCombobox = screen.queryByRole("combobox", {
        name: "Profile",
      });
      const profileTrigger = screen.queryByRole("button", {
        name: profileTriggerName("Work", false),
      });
      expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
      expect(screen.queryByText("Signed in")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Manage profile" }),
      ).toBeNull();

      await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
      await userEvent.click(screen.getByRole("button", { name: "Details" }));

      const drawer = await screen.findByRole("dialog");
      expect(
        within(drawer).getByRole("heading", {
          name: "claude:ANTHROPIC_BASE_URL",
        }),
      ).toBeTruthy();
      expect(screen.queryByRole("menu")).toBeNull();

      await waitFor(() => {
        expect(provider).toHaveBeenCalled();
      });
      expect(provider.mock.calls[0]?.[0]).toEqual({
        environmentId: "env-a",
        kind: "env_override",
        key: "claude:ANTHROPIC_BASE_URL",
      });
      expect(profileCombobox).toBeNull();
      expect(profileTrigger).toBeTruthy();
    } finally {
      unregister();
    }
  });

  it("opens Details on the stored claude-code key while titling the drawer with the canonical claude key", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const provider = vi.fn<DetailsProvider>(() =>
      Promise.reject(new Error("no evidence")),
    );
    const unregister = registerDetailsProvider("env_override", provider);
    try {
      const storedOldForm = configurationItem({
        kind: "env_override",
        key: "claude-code:ANTHROPIC_BASE_URL",
        os: "any",
        value: { value: "https://old.example" },
        revision: 7,
      });
      const harness = mountVerifiedTeamProvidersPage(
        poolSource("viewer"),
        {
          ...handlers(() => [storedOldForm]),
          "providers.list": () => ({
            providers: [providerState("claude-code", null)],
            native: null,
          }),
        },
        null,
      );
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      await userEvent.click(await screen.findByRole("tab", { name: "Env" }));
      await userEvent.click(
        await screen.findByRole("button", { name: "Details" }),
      );

      const drawer = await screen.findByRole("dialog");
      expect(
        within(drawer).getByRole("heading", {
          name: "claude:ANTHROPIC_BASE_URL",
        }),
      ).toBeTruthy();

      await waitFor(() => {
        expect(provider).toHaveBeenCalled();
      });
      expect(provider.mock.calls[0]?.[0]).toEqual({
        environmentId: "env-a",
        kind: "env_override",
        key: "claude-code:ANTHROPIC_BASE_URL",
      });
    } finally {
      unregister();
    }
  });

  it("lists every provider on the phone before opening its detail", async () => {
    // The phone's provider list is built only at a phone width.
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers(() => []),
      );
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      await screen.findByRole("navigation", { name: "Providers" });
      expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
      const phoneClaude = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-settings-provider-id="claude-code"]',
        ),
      ).find((button) => button.closest('[class*="md:hidden"]') !== null);
      if (phoneClaude === undefined) {
        throw new Error("Claude Code is missing from the phone provider list");
      }
      const phoneCommandCode = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-settings-provider-id="commandcode"]',
        ),
      ).find((button) => button.closest('[class*="md:hidden"]') !== null);
      if (phoneCommandCode === undefined) {
        throw new Error("Command Code is missing from the phone provider list");
      }
      await userEvent.click(phoneClaude);
      const back = await screen.findByTestId("providers-phone-back");
      expect(back.parentElement?.textContent).toContain("Claude Code");
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: previousWidth,
      });
    }
  });

  it("keeps a manual provider pick while a linked sign-in waits for hosts", async () => {
    const hosts = Promise.withResolvers<{ hosts: [] }>();
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => []),
      "environment.host.list": () => hosts.promise,
    });
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-b",
      profileId: "work",
      startSignIn: true,
    });
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await screen.findByRole("navigation", { name: "Providers" });
    await userEvent.click(railButton("Cursor"));
    expect(railButton("Cursor").getAttribute("aria-current")).toBe("true");
    expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull();
    await act(async () => {
      hosts.resolve({ hosts: [] });
      await hosts.promise;
    });
    expect(railButton("Cursor").getAttribute("aria-current")).toBe("true");
  });

  it("opens a Providers link that lands here on its provider and keeps none of it for a later page", async () => {
    // A chat's Sign in once Settings has placed it on this team (its computer
    // serves the team, or could not be entered): the computer is spent, the
    // provider, account, sign-in and tab are not. This target cannot be
    // selected here, so a later visit must find nothing left.
    useProvidersFocusStore.setState({
      focusHarnessId: "cursor",
      focusHostId: null,
      focusTargetHostId: "host-chat",
      focusProfileId: "profile-work",
      startSignIn: true,
      focusTab: "env",
    });
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers(() => []),
    );
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await screen.findByRole("navigation", { name: "Providers" });
    expect(railButton("Cursor").getAttribute("aria-current")).toBe("true");
    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: null,
      focusHostId: null,
      focusTargetHostId: null,
      focusProfileId: null,
      startSignIn: false,
      focusTab: null,
    });
  });

  it("draws from its own kinds what it draws from every kind", async () => {
    const open = async (widened: boolean) => {
      const source = poolSource("editor");
      const harness = mountTeamPage(
        source,
        handlers(() => rowsOfEveryKind()),
      );
      seedLegacyProviderRecords(harness, source);
      const service = itemReadsCloud(
        harness.auth.environmentCloud(),
        widened ? rowsOfEveryKind() : null,
      );
      harness.auth.environmentCloud = () => service.cloud;
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
      await screen.findByRole("navigation", { name: "Providers" });
      await waitFor(() => {
        expect(service.reads().length).toBeGreaterThan(0);
        expect(harness.queryClient.isFetching()).toBe(0);
        expect(document.querySelector("[data-settings-loading]")).toBeNull();
      });
      return {
        page: document.body.textContent,
        kinds: askedKinds(service.reads()),
      };
    };
    const own = await open(false);
    cleanup();
    resetTeamPageHarness();

    const every = await open(true);

    expect(every.page).toBe(own.page);
    expect(own.kinds).toEqual([...PROVIDERS_PAGE_KINDS].sort());
  });
});
