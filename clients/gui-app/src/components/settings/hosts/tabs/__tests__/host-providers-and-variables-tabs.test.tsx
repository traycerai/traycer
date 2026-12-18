import "../../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import {
  SetForOneHostButton,
} from "@/components/settings/environment/environment-host-controls";
import { HostConnectorsSegment } from "@/components/settings/hosts/tabs/providers/host-connectors-segment";
import { HostSkillsSegment } from "@/components/settings/hosts/tabs/providers/host-skills-segment";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import type {
  HostPageTarget,
  HostProviderSegment,
} from "@/stores/settings/hosts-page-store";
import { jsonEnvironmentAnswer } from "../../../../../../__tests__/create-fake-runner-host";
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  handlers as providerHandlers,
  teamProviderProfile,
} from "@/components/settings/environment/__tests__/team-providers-test-support";

interface CapturedSaveAndNextProps {
  readonly hasField: () => boolean;
  readonly disabled: boolean;
  readonly save: () => Promise<boolean>;
}

const mocks = vi.hoisted(
  (): {
    openHostCalls: HostPageTarget[];
    onOpenHost: ((target: HostPageTarget) => void) | null;
    saveAndNextProps: CapturedSaveAndNextProps[];
  } => ({
    openHostCalls: [],
    onOpenHost: null,
    saveAndNextProps: [],
  }),
);

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/settings/hosts-page-store")
  >()),
  openHostPage: (target: HostPageTarget) => {
    mocks.openHostCalls.push(target);
    mocks.onOpenHost?.(target);
  },
}));

vi.mock("@/components/settings/hosts/save-and-next", () => ({
  SaveAndNextButton: (props: CapturedSaveAndNextProps): ReactNode => {
    mocks.saveAndNextProps.push(props);
    return (
      <button
        type="button"
        data-testid="mock-save-and-next"
        disabled={props.disabled}
        onClick={() => {
          void props.save();
        }}
      >
        Save and next
      </button>
    );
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
    hostId === null
      ? null
      : requireTeamHostClient().createRequesterForHostId(hostId),
}));

afterEach(() => {
  cleanup();
  mocks.openHostCalls.length = 0;
  mocks.onOpenHost = null;
  mocks.saveAndNextProps.length = 0;
  resetTeamPageHarness();
});

function overrideRow(input: {
  readonly hostId: string;
  readonly kind: HostOverrideRow["kind"];
  readonly key: string;
  readonly value: HostOverrideRow["value"];
  readonly revision: string;
}): HostOverrideRow {
  return {
    hostId: input.hostId,
    kind: input.kind,
    key: input.key,
    value: input.value,
    revision: input.revision,
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
}

function storeSkillList(): SkillList {
  return {
    reviewer: false,
    newSkillsFrozen: false,
    skills: [
      {
        skillId: "skill-1",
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
          name: "triage-bugs",
          description: "Bug triage workflow",
          places: [{ kind: "environment" }],
          changedAt: 1,
          by: null,
        },
        waiting: [],
      },
    ],
  };
}

function seedOverridesEndpoint(
  harness: TeamPageHarness,
  rows: () => readonly HostOverrideRow[],
): void {
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    () => jsonEnvironmentAnswer({ overrides: rows() }),
  );
  harness.cloudResponses.set(
    "PUT /api/v3/environments/env-a/host-overrides/host-offline/cli_path",
    () =>
      jsonEnvironmentAnswer({
        override: overrideRow({
          hostId: "host-offline",
          kind: "cli_path",
          key: "claude",
          value: {
            selection: "custom",
            path: "/custom/claude",
            customPaths: ["/custom/claude"],
          },
          revision: "2",
        }),
      }),
  );
  harness.cloudResponses.set(
    "PUT /api/v3/environments/env-a/host-overrides/mock-local/shell",
    () =>
      jsonEnvironmentAnswer({
        override: overrideRow({
          hostId: "mock-local",
          kind: "shell",
          key: "shell",
          value: { path: "/bin/fish", args: [] },
          revision: "3",
        }),
      }),
  );
  harness.cloudResponses.set(
    "PUT /api/v3/environments/env-a/host-overrides/mock-local/cli_path",
    () =>
      jsonEnvironmentAnswer({
        override: overrideRow({
          hostId: "mock-local",
          kind: "cli_path",
          key: "claude",
          value: {
            selection: "custom",
            path: "/opt/claude",
            customPaths: ["/opt/claude"],
          },
          revision: "4",
        }),
      }),
  );
  harness.cloudResponses.set(
    "DELETE /api/v3/environments/env-a/host-overrides/mock-local/shell",
    () => jsonEnvironmentAnswer({}),
  );
}

describe("HostProvidersTab & HostVariablesTab offline safety, 7 segments, online discovery, and focus transfer", () => {
  it("never dials or wakes offline computers or suspended sandboxes across all 7 segments and HostVariablesTab", async () => {
    let rpcCalls = 0;
    const countRpc = () => {
      rpcCalls += 1;
      throw new Error("Offline host / suspended sandbox must never be dialed");
    };
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
      configurationItem({
        kind: "variable",
        key: "ENV_PORT",
        os: "any",
        value: { value: "8080" },
        revision: 1,
      }),
    ];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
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
            hostId: "sb-suspended",
            hostLabel: "Sleeping Sandbox",
            kind: "sandbox" as const,
            reachable: true,
          },
        ],
      }),
      "providers.list": countRpc,
      "providers.detectVersion": countRpc,
      "providers.listModelProviders": countRpc,
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", (req) => {
      if (new URL(req.url).searchParams.get("include") === "inventory") {
        return jsonEnvironmentAnswer({
          hosts: [
            { hostId: "host-offline", purgePending: false, sandboxState: null },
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
            hostId: "sb-suspended",
            hostName: "Sleeping Sandbox",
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
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => jsonEnvironmentAnswer({ servers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: [] }),
    );
    seedOverridesEndpoint(harness, () => [
      overrideRow({
        hostId: "host-offline",
        kind: "cli_path",
        key: "claude",
        value: {
          selection: "custom",
          path: "/saved/claude",
          customPaths: ["/saved/claude"],
        },
        revision: "1",
      }),
      overrideRow({
        hostId: "host-offline",
        kind: "host_env_override",
        key: "opencode:TOKEN",
        value: { value: "local" },
        revision: "1",
      }),
      overrideRow({
        hostId: "sb-suspended",
        kind: "host_env_override",
        key: "opencode:SB_VAR",
        value: { value: "sandbox-only" },
        revision: "1",
      }),
    ]);

    function HarnessSegments({ hostId }: { readonly hostId: string }) {
      const [providerId, setProviderId] = useState("opencode");
      const [segment, setSegment] = useState<HostProviderSegment>("cli");
      return (
        <HostProvidersTab
          environmentId="env-a"
          hostId={hostId}
          canEdit
          providerId={providerId}
          segment={segment}
          focusKey={null}
          onSelect={(nextP, nextS) => {
            setProviderId(nextP);
            setSegment(nextS);
          }}
        />
      );
    }

    const user = userEvent.setup();
    render(
      <>
        <HarnessSegments hostId="host-offline" />
        <HostVariablesTab
          environmentId="env-a"
          hostId="host-offline"
          canEdit
          focusKey={null}
        />
      </>,
      { wrapper: harness.Wrapper },
    );

    expect(await screen.findByTestId("host-cli-offline-note")).toBeTruthy();
    expect(
      screen.getByTestId("host-cli-offline-note").textContent,
    ).toContain("Host is offline");

    // OpenCode is on via the environment's provider_enabled item. The segment
    // row follows that item, which arrives after the offline note. Offline,
    // with zero dials, the menu lists OpenCode and its segments are the seven,
    // including Model Providers.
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
    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    expect(
      within(document.body).getByRole("menuitem", { name: /^OpenCode/ }),
    ).toBeTruthy();
    expect(rpcCalls).toBe(0);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("menuitem", { name: /^OpenCode/ }),
      ).toBeNull();
    });

    // Adding a custom CLI path offline shows "Version check runs when online" without calling providers.detectVersion.
    await user.click(screen.getByRole("button", { name: "Add custom path" }));
    await user.type(
      screen.getByLabelText("Custom path"),
      "/usr/local/bin/claude",
    );
    expect(
      screen.getByTestId("host-cli-version-check-offline").textContent,
    ).toBe("Version check runs when online");

    // Walk every remaining segment while offline.
    for (const seg of [
      "env",
      "permissions",
      "model-providers",
      "connectors",
      "plugins",
      "skills",
    ] as const) {
      await user.click(screen.getByTestId(`host-provider-segment-${seg}`));
    }
    expect(screen.getByTestId("host-skills-offline-note")).toBeTruthy();
    await user.click(screen.getByTestId("host-provider-segment-plugins"));
    expect(screen.getByTestId("host-plugins-offline-note")).toBeTruthy();
    await user.click(
      screen.getByTestId("host-provider-segment-model-providers"),
    );
    expect(screen.getByTestId("host-model-providers-offline-note")).toBeTruthy();
    expect(rpcCalls).toBe(0);

    // Suspended sandbox also never dials/wakes and renders cloud overrides + suspended note.
    cleanup();
    render(<HarnessSegments hostId="sb-suspended" />, {
      wrapper: harness.Wrapper,
    });
    await waitFor(() => {
      expect(screen.getByTestId("host-cli-offline-note").textContent).toContain(
        "Sandbox is suspended",
      );
    });
    await user.click(screen.getByTestId("host-provider-segment-env"));
    expect(await screen.findByDisplayValue("SB_VAR")).toBeTruthy();
    expect(document.querySelector("[data-host-override-only-tag]")).not.toBeNull();
    expect(rpcCalls).toBe(0);
  });

  it("renders 7 ordered segments with badges, menu search > 8 providers, Antigravity bar, combined skills, OpenCode model providers, and Cloud vs Local labels", async () => {
    const nineEnabled: EnvironmentConfigurationItem[] = [
      "opencode",
      "codex",
      "antigravity",
      "cursor",
      "grok",
      "qwen",
      "kiro",
      "droid",
      "kimi",
    ].map((key, idx) =>
      configurationItem({
        kind: "provider_enabled",
        key,
        value: { enabled: true },
        revision: idx + 1,
      }),
    );
    const localHostId = mockLocalHostEntry.hostId;
    negotiateMethodsOn(localHostId, {
      "providers.list": ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION.version,
      "providers.nativeMutate":
        ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION.version,
    });
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => nineEnabled),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
            hostPlatform: "darwin",
          },
        ],
      }),
      "providers.list": (raw): ProvidersListResponse => {
        const isSkillsQuery =
          raw.native !== null && raw.native.kind === "skills";
        if (isSkillsQuery) {
          return {
            providers: [],
            native: {
              ok: true as const,
              kind: "skills" as const,
              skills: [
                {
                  name: "local-folder-skill",
                  description: "Local only",
                  path: "/tmp/local-only",
                  source: "provider" as const,
                },
              ],
            },
          };
        }
        return {
          providers: [
            {
              ...providerState("antigravity", null),
              profiles: [
                teamProviderProfile({
                  profileId: "agy-1",
                  label: "Work Agy",
                  authStatus: "authenticated",
                  personNotice: null,
                  apiKeyConfigured: false,
                }),
              ],
            },
          ],
          native: null,
        };
      },
      "providers.listModelProviders": () => ({
        result: {
          ok: true,
          providers: [
            {
              id: "anthropic",
              name: "Anthropic",
              source: null,
              hasStoredCredential: true,
              canDisconnect: false,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "local_native",
            },
            {
              id: "openrouter",
              name: "OpenRouter",
              source: "env",
              hasStoredCredential: false,
              canDisconnect: false,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "local_native",
            },
          ],
        },
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    vi.spyOn(harness.auth, "skillsRequest").mockImplementation((route) =>
      Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify(
          route === "list" ? storeSkillList() : { skills: [] },
        ),
      }),
    );

    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", (req) => {
      if (new URL(req.url).searchParams.get("include") === "inventory") {
        return jsonEnvironmentAnswer({
          hosts: [{ hostId: localHostId, purgePending: false, sandboxState: null }],
        });
      }
      return jsonEnvironmentAnswer({
        hosts: [
          {
            hostId: localHostId,
            hostName: "Local Mac",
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
        ],
      });
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => jsonEnvironmentAnswer({ servers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () =>
        jsonEnvironmentAnswer({
          modelProviderKeys: [
            { harnessId: "opencode", modelProviderId: "openai", state: "live" },
          ],
        }),
    );
    seedOverridesEndpoint(harness, () => [
      overrideRow({
        hostId: localHostId,
        kind: "cli_path",
        key: "opencode",
        value: { selection: "path", path: "/bin/oc", customPaths: [] },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "env_override",
        key: "opencode:FLAG",
        value: "true",
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "model_provider_config",
        key: "opencode:openai",
        value: { hidden: true },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "host_mcp_server",
        key: "opencode:local-db",
        value: { transport: "stdio", command: "db", enabled: true },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "skill_provider_toggle",
        key: "claude:store:skill-1",
        value: { enabled: false },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "host_skill",
        key: "claude:host-only-skill",
        value: { enabled: true },
        revision: "1",
      }),
    ]);

    function LiveHostHarness() {
      const [providerId, setProviderId] = useState("opencode");
      const [segment, setSegment] = useState<HostProviderSegment>("cli");
      return (
        <HostProvidersTab
          environmentId="env-a"
          hostId={localHostId}
          canEdit
          providerId={providerId}
          segment={segment}
          focusKey={null}
          onSelect={(nextP, nextS) => {
            setProviderId(nextP);
            setSegment(nextS);
          }}
        />
      );
    }

    const user = userEvent.setup();
    render(<LiveHostHarness />, { wrapper: harness.Wrapper });

    // 7 segments in exact product order on OpenCode with override count badges.
    const segmentBar = await screen.findByTestId("host-provider-segments");
    await waitFor(() => {
      expect(within(segmentBar).getAllByRole("tab")).toHaveLength(7);
    });
    const tabs = within(segmentBar).getAllByRole("tab");
    expect(
      tabs.map((tab) => tab.querySelector("span")?.textContent.trim()),
    ).toEqual([
      "CLI & Args",
      "Env",
      "Permissions",
      "Model Providers",
      "Connectors",
      "Plugins",
      "Skills",
    ]);
    expect(
      screen.getByTestId("host-provider-segment-cli").querySelector(
        "[data-host-override-count-badge]",
      )?.textContent,
    ).toBe("1");

    // Provider menu search appears when > 8 providers are enabled.
    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    const searchProviders = await screen.findByLabelText("Search providers");
    await user.type(searchProviders, "Antigravity");
    await user.click(
      within(document.body).getByRole("menuitem", { name: /^Antigravity/ }),
    );

    // Antigravity retains AntigravityAccountScopeBar on connectors/skills/plugins.
    await user.click(screen.getByTestId("host-provider-segment-skills"));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-segment-skills").getAttribute(
          "aria-selected",
        ),
      ).toBe("true");
    });
    expect(
      await screen.findByTestId("antigravity-account-scope-bar"),
    ).toBeTruthy();

    // Cloud OpenCode Model Providers combines cloud key ("openai") + native OAuth/Env discovery.
    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.type(
      await screen.findByLabelText("Search providers"),
      "OpenCode",
    );
    await user.click(
      within(document.body).getByRole("menuitem", { name: /^OpenCode/ }),
    );
    await user.click(
      screen.getByTestId("host-provider-segment-model-providers"),
    );
    const modelSection = await screen.findByTestId(
      "cloud-model-providers-section",
    );
    expect(within(modelSection).getByText("OpenAI")).toBeTruthy();
    expect(within(modelSection).getByText("anthropic · OAuth")).toBeTruthy();
    expect(
      within(modelSection).getByText("openrouter · Shell variable"),
    ).toBeTruthy();

    // Switch to Claude Code -> Skills segment: combined env skill card + host-added skill + live local folder skill.
    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.type(
      await screen.findByLabelText("Search providers"),
      "Claude Code",
    );
    await user.click(
      within(document.body).getByRole("menuitem", { name: /^Claude Code/ }),
    );
    await user.click(screen.getByTestId("host-provider-segment-skills"));

    expect(await screen.findByTestId("host-skill-card-skill-1")).toBeTruthy();
    expect(
      within(screen.getByTestId("host-skill-card-skill-1")).getByRole(
        "button",
        { name: "Use Acme's value" },
      ),
    ).toBeTruthy();
    expect(screen.getByText("host-only-skill")).toBeTruthy();
    const localSkillCard = screen.getByTestId(
      "host-local-skill-local-folder-skill",
    );
    expect(localSkillCard).toBeTruthy();
    expect(
      within(localSkillCard).getByText("Claude Code on Local Mac only"),
    ).toBeTruthy();

    // Cloud Connectors uses "Add connector", while Local mode renders "Add MCP server" / "No MCP servers" and "Local" badge.
    await user.click(screen.getByTestId("host-provider-segment-connectors"));
    expect(
      screen.getByRole("button", { name: "Add connector" }),
    ).toBeTruthy();

    cleanup();
    render(
      <>
        <HostConnectorsSegment
          environmentId={null}
          hostId={localHostId}
          hostDisplayName="Local Mac"
          environmentName="Personal"
          providerId="claude-code"
          canEdit
          envItems={[]}
          overrides={[]}
          antigravityContext={null}
          antigravitySelection={null}
        />
        <HostSkillsSegment
          environmentId={null}
          hostId={localHostId}
          hostDisplayName="Local Mac"
          environmentName="Personal"
          providerId="claude-code"
          canEdit
          envItems={[]}
          overrides={[]}
          readiness={{
            liveReadable: true,
            client: requireTeamHostClient().createRequesterForHostId(localHostId),
            isSandbox: false,
            sandboxState: null,
            offlineNote: null,
          }}
          antigravityContext={null}
          antigravitySelection={null}
        />
      </>,
      { wrapper: harness.Wrapper },
    );
    expect(screen.getByRole("button", { name: "Add MCP server" })).toBeTruthy();
    expect(screen.getByText("No MCP servers")).toBeTruthy();
    expect(
      within(
        await screen.findByTestId("host-local-skill-local-folder-skill"),
      ).getByText("Local"),
    ).toBeTruthy();

    // Fewer than 9 enabled providers omits "Search providers" in the HostProvidersTab menu.
    cleanup();
    const fewHarness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: fewHarness.Wrapper },
    );
    await user.click(await screen.findByTestId("host-provider-menu-trigger"));
    expect(screen.queryByLabelText("Search providers")).toBeNull();
  });

  it("renders HostVariablesTab None shell, aligned override row, M4 locked names, and SaveAndNextButton integration", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "variable",
        key: "DB_HOST",
        os: "any",
        value: { value: "db.internal" },
        revision: 1,
      }),
    ];
    let currentOverrides: readonly HostOverrideRow[] = [];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => currentOverrides);

    const user = userEvent.setup();
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        focusKey={null}
      />,
      { wrapper: harness.Wrapper },
    );

    const shellInput = await screen.findByLabelText("Shell path on Local Mac");
    if (!(shellInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement");
    }
    expect(shellInput.value).toBe("");
    expect(shellInput.placeholder).toBe("None");
    expect(shellInput.value).not.toBe("null");

    // Existing variable name input is locked/disabled (M4), while Add a variable opens editable New variable name.
    const existingVarName = await screen.findByLabelText("Name for DB_HOST");
    expect(existingVarName).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Add a variable" }));
    const newVarInput = screen.getByLabelText("New variable name");
    expect(newVarInput).toHaveProperty("disabled", false);

    // Editing Shell path surfaces Save and SaveAndNextButton and aligns override row after save.
    await user.type(shellInput, "/bin/fish");
    const lastCapture = mocks.saveAndNextProps.at(-1);
    expect(lastCapture?.hasField()).toBe(true);
    expect(lastCapture?.disabled).toBe(false);

    currentOverrides = [
      overrideRow({
        hostId: localHostId,
        kind: "shell",
        key: "shell",
        value: { path: "/bin/fish", args: [] },
        revision: "3",
      }),
    ];
    await user.click(screen.getByTestId("mock-save-and-next"));

    await waitFor(() => {
      const shellCard = screen.getByTestId("host-shell-card");
      expect(shellCard.hasAttribute("data-host-override-row")).toBe(true);
      expect(
        within(shellCard).getByText("Local Mac only"),
      ).toBeTruthy();
      expect(
        within(shellCard).getByRole("button", { name: "Use Acme's value" }),
      ).toBeTruthy();
    });
  });

  it("preserves transferred focus across a deferred setTimeout(0) macrotask on HostProvidersTab and SetForOneHostButton onCloseAutoFocus", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" },
          { ...reachableHost, hostId: "host-b", hostLabel: "Studio" },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => []);

    const user = userEvent.setup();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    const menuTrigger = await screen.findByTestId("host-provider-menu-trigger");
    await user.click(menuTrigger);
    await user.click(
      await within(document.body).findByRole("menuitem", { name: /^Codex/ }),
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(document.activeElement).toBe(
      screen.getByTestId("host-provider-segment-cli"),
    );
    expect(document.activeElement).not.toBe(menuTrigger);

    // Verify SetForOneHostButton prevents snapping focus back to its trigger across a macrotask turn.
    cleanup();
    const externalFocus = document.createElement("button");
    externalFocus.textContent = "Destination host target";
    document.body.appendChild(externalFocus);
    mocks.onOpenHost = () => {
      queueMicrotask(() => externalFocus.focus());
    };

    render(
      <SetForOneHostButton
        tab="providers"
        providerId="claude-code"
        segment="cli"
        focusKey="cli_path"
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
        selectedOs="any"
      />,
      { wrapper: harness.Wrapper },
    );

    const hostTrigger = await screen.findByTestId("set-for-one-host-button");
    await user.click(hostTrigger);
    await user.click(
      await within(document.body).findByRole("menuitem", { name: /Studio/ }),
    );
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(document.activeElement).toBe(externalFocus);
    expect(document.activeElement).not.toBe(hostTrigger);
    externalFocus.remove();
  });
});
