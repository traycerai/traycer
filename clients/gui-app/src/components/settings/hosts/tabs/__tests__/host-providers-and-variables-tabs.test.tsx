import "../../../../../../__tests__/test-browser-apis";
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
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
  SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION,
  SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { SetForOneHostButton } from "@/components/settings/environment/environment-host-controls";
import { HostConnectorsSegment } from "@/components/settings/hosts/tabs/providers/host-connectors-segment";
import { HostEnvSegment } from "@/components/settings/hosts/tabs/providers/host-env-segment";
import { HostCliSegment } from "@/components/settings/hosts/tabs/providers/host-cli-segment";
import { HostSkillsSegment } from "@/components/settings/hosts/tabs/providers/host-skills-segment";
import { HostOverviewMainTab } from "@/components/settings/hosts/tabs/host-overview-main-tab";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { HostVariablesTab } from "@/components/settings/hosts/tabs/host-variables-tab";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { consumeSettingsEscape } from "@/components/settings/settings-escape-consumers";
import { hostOverrideSummaryOf } from "@/hooks/environment/use-host-overrides-summary-query";
import * as sandboxWake from "@/lib/sandboxes/sandbox-wake";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  hostOverrideMutationKeys,
  hostOverrideQueryKeys,
} from "@/lib/query-keys/host-override-keys";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import {
  useHostsPageStore,
  type HostPageTarget,
  type HostProviderSegment,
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
      "providers.list": countRpc,
      "providers.detectVersion": countRpc,
      "providers.listModelProviders": countRpc,
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    const wake = vi.spyOn(sandboxWake, "startSandboxWake");
    const verb = vi.spyOn(harness.auth, "runSandboxVerb");
    onTestFinished(() => {
      wake.mockRestore();
      verb.mockRestore();
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/hosts",
      (req) => {
        if (new URL(req.url).searchParams.get("include") === "inventory") {
          return jsonEnvironmentAnswer({
            hosts: [
              {
                hostId: "host-a",
                purgePending: false,
                sandboxState: null,
              },
              {
                hostId: "host-b",
                purgePending: false,
                sandboxState: "suspended",
              },
            ],
          });
        }
        return jsonEnvironmentAnswer({
          hosts: [
            {
              hostId: "host-a",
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
      },
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => jsonEnvironmentAnswer({ servers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: [] }),
    );
    const overrides = [
      overrideRow({
        hostId: "host-a",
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
        hostId: "host-a",
        kind: "host_env_override",
        key: "opencode:TOKEN",
        value: { value: "local" },
        revision: "1",
      }),
      overrideRow({
        hostId: "host-b",
        kind: "host_env_override",
        key: "opencode:SB_VAR",
        value: { value: "sandbox-only" },
        revision: "1",
      }),
    ];
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      (request) => {
        const id = new URL(request.url).searchParams.get("hostId");
        return jsonEnvironmentAnswer({
          overrides: overrides.filter((row) => row.hostId === id),
        });
      },
    );

    function HarnessSegments({ hostId }: { readonly hostId: string }) {
      const [providerId, setProviderId] = useState("opencode");
      const [segment, setSegment] = useState<HostProviderSegment>("cli");
      return (
        <>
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
          <HostVariablesTab
            environmentId="env-a"
            hostId={hostId}
            canEdit
            focusKey={null}
          />
        </>
      );
    }

    const user = userEvent.setup();
    render(<HarnessSegments hostId="host-a" />, { wrapper: harness.Wrapper });

    expect(await screen.findByTestId("host-cli-offline-note")).toBeTruthy();
    expect(screen.getByTestId("host-cli-offline-note").textContent).toContain(
      "Host is offline",
    );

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
      expect(screen.queryByRole("menuitem", { name: /^OpenCode/ })).toBeNull();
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

    async function walkRemainingSegments(variable: string) {
      for (const segment of [
        "env",
        "permissions",
        "model-providers",
        "connectors",
        "plugins",
        "skills",
      ]) {
        await user.click(
          screen.getByTestId(`host-provider-segment-${segment}`),
        );
        if (segment === "env") {
          expect(await screen.findByDisplayValue(variable)).toBeTruthy();
          expect(
            document.querySelector("[data-host-override-only-tag]"),
          ).not.toBeNull();
        } else if (
          segment === "skills" ||
          segment === "plugins" ||
          segment === "model-providers"
        ) {
          expect(
            screen.getByTestId(`host-${segment}-offline-note`),
          ).toBeTruthy();
        }
      }
    }

    await walkRemainingSegments("TOKEN");
    expect(rpcCalls).toBe(0);
    cleanup();
    render(<HarnessSegments hostId="host-b" />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(screen.getByTestId("host-cli-offline-note").textContent).toContain(
        "Sandbox is suspended",
      );
    });
    await walkRemainingSegments("SB_VAR");

    // The messenger records open before looking up the RPC handler.
    const targetRequests = new Set(
      harness.messenger.calls
        .filter(({ authority }) =>
          ["host-a", "host-b"].includes(authority.endpoint.hostId),
        )
        .map((call) => call.requestId),
    );
    expect(
      harness.messenger.phases.filter(
        (phase) => phase.kind === "open" && targetRequests.has(phase.requestId),
      ),
    ).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
    expect(verb).not.toHaveBeenCalled();
    expect(rpcCalls).toBe(0);
  });

  it("shows every remaining provider when an open menu refreshes from nine enabled providers to eight", async () => {
    // These six join the three providers enabled by default.
    let items = ["opencode", "cursor", "grok", "qwen", "kiro", "droid"].map(
      (key) =>
        configurationItem({
          kind: "provider_enabled",
          key,
          value: { enabled: true },
        }),
    );
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    const user = userEvent.setup();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={reachableHost.hostId}
        canEdit
        providerId="codex"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    await user.click(await screen.findByTestId("host-provider-menu-trigger"));
    await user.type(
      await screen.findByLabelText("Search providers"),
      "OpenCode",
    );
    expect(screen.getAllByRole("menuitem")).toEqual([
      screen.getByRole("menuitem", { name: /^OpenCode/ }),
    ]);

    items = items.filter((item) => item.key !== "opencode");
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: environmentCloudQuery(
          "environment.configuration.items",
          { environmentId: "env-a" },
          TEAM_TEST_VIEWER,
          ["host-overrides-env-items"],
        ).queryKey,
      });
    });
    await waitFor(() => {
      expect(screen.queryByLabelText("Search providers")).toBeNull();
      expect(screen.getAllByRole("menuitem")).toHaveLength(8);
    });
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

    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/hosts",
      (req) => {
        if (new URL(req.url).searchParams.get("include") === "inventory") {
          return jsonEnvironmentAnswer({
            hosts: [
              { hostId: localHostId, purgePending: false, sandboxState: null },
            ],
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
      },
    );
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
    let liveOverrides: readonly HostOverrideRow[] = [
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
        value: {
          transport: "stdio",
          command: "db",
          args: ["--port", "5432", "--readonly"],
          enabled: true,
        },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "host_mcp_server",
        key: "opencode:malformed-mcp",
        value: {
          transport: "stdio",
          command: "db",
          args: "not-an-array",
          enabled: true,
        },
        revision: "4",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "host_mcp_server",
        key: "opencode:missing-target-mcp",
        value: { enabled: true },
        revision: "5",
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
    ];
    const connectorTogglePuts: Array<{
      readonly key: string;
      readonly revision: string | null;
      readonly value: unknown;
    }> = [];
    let connectorRevisionSeq = 1;
    seedOverridesEndpoint(harness, () => liveOverrides);
    harness.cloudResponses.set(
      `PUT /api/v3/environments/env-a/host-overrides/${localHostId}/host_mcp_server`,
      (req) => {
        const parsed = z
          .object({
            key: z.string(),
            revision: z.string().nullable(),
            value: z.json(),
          })
          .parse(req.body);
        connectorTogglePuts.push(parsed);
        connectorRevisionSeq += 1;
        const nextRow = overrideRow({
          hostId: localHostId,
          kind: "host_mcp_server",
          key: parsed.key,
          value: parsed.value,
          revision: String(connectorRevisionSeq),
        });
        liveOverrides = liveOverrides.map((existing) =>
          existing.kind === "host_mcp_server" && existing.key === parsed.key
            ? nextRow
            : existing,
        );
        return jsonEnvironmentAnswer({ override: nextRow });
      },
    );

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
      screen
        .getByTestId("host-provider-segment-cli")
        .querySelector("[data-host-override-count-badge]")?.textContent,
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
        screen
          .getByTestId("host-provider-segment-skills")
          .getAttribute("aria-selected"),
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

    // OpenCode Connectors preserves stdio command + ordered args across off/on reread and disables malformed rows without sending PUTs.
    await user.click(screen.getByTestId("host-provider-segment-connectors"));
    const localDbSwitch = await screen.findByRole("switch", {
      name: "local-db for OpenCode on Mock Mac",
    });
    expect(localDbSwitch.getAttribute("aria-checked")).toBe("true");
    const malformedSwitch = screen.getByRole("switch", {
      name: "malformed-mcp for OpenCode on Mock Mac",
    });
    const missingTargetSwitch = screen.getByRole("switch", {
      name: "missing-target-mcp for OpenCode on Mock Mac",
    });
    expect(malformedSwitch).toHaveProperty("disabled", true);
    expect(missingTargetSwitch).toHaveProperty("disabled", true);
    fireEvent.click(malformedSwitch);
    fireEvent.click(missingTargetSwitch);
    expect(connectorTogglePuts).toHaveLength(0);

    await user.click(localDbSwitch);
    await waitFor(() => {
      expect(connectorTogglePuts).toHaveLength(1);
      expect(localDbSwitch.getAttribute("aria-checked")).toBe("false");
    });
    await user.click(localDbSwitch);
    await waitFor(() => {
      expect(connectorTogglePuts).toHaveLength(2);
      expect(localDbSwitch.getAttribute("aria-checked")).toBe("true");
    });
    expect(connectorTogglePuts).toEqual([
      {
        key: "opencode:local-db",
        revision: "1",
        value: {
          transport: "stdio",
          command: "db",
          args: ["--port", "5432", "--readonly"],
          enabled: false,
        },
      },
      {
        key: "opencode:local-db",
        revision: "2",
        value: {
          transport: "stdio",
          command: "db",
          args: ["--port", "5432", "--readonly"],
          enabled: true,
        },
      },
    ]);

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
      within(localSkillCard).getByText("Claude Code on Mock Mac only"),
    ).toBeTruthy();

    // Cloud Connectors uses "Add connector", while Local mode renders "Add MCP server" / "No MCP servers" and "Local" badge.
    await user.click(screen.getByTestId("host-provider-segment-connectors"));
    expect(screen.getByRole("button", { name: "Add connector" })).toBeTruthy();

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
          focusKey={null}
          overridesReady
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
          focusKey={null}
          overridesReady
          envItems={[]}
          overrides={[]}
          readiness={{
            liveReadable: true,
            client:
              requireTeamHostClient().createRequesterForHostId(localHostId),
            isSandbox: false,
            sandboxState: null,
            offlineNote: null,
          }}
          liveState={null}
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
        hosts: [
          { ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" },
        ],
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
        hosts: [
          { ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" },
        ],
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

    const shellInput = await screen.findByLabelText("Shell path on Mock Mac");
    if (!(shellInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement");
    }
    expect(shellInput.value).toBe("");
    expect(shellInput.placeholder).toBe("None");
    expect(shellInput.value).not.toBe("null");
    expect(screen.getByTestId("host-shell-picker").textContent).toContain(
      "None",
    );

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
      expect(within(shellCard).getByText("Mock Mac only")).toBeTruthy();
      expect(
        within(shellCard).getByRole("button", { name: "Use Acme's value" }),
      ).toBeTruthy();
    });
  });

  it("inherits the effective shell, preserves its arguments on path edits, and keeps Shell focus distinct from a variable named shell", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "variable",
        key: "shell",
        os: "any",
        value: { value: "variable value" },
        revision: 1,
      }),
      configurationItem({
        kind: "shell",
        key: "shell",
        os: "any",
        value: { path: "/bin/bash", args: ["--noprofile"] },
        revision: 2,
      }),
    ];
    let currentOverrides: readonly HostOverrideRow[] = [
      overrideRow({
        hostId: localHostId,
        kind: "shell",
        key: "shell",
        value: { path: "/bin/fish", args: ["-l"] },
        revision: "3",
      }),
    ];
    const heldOverrides = createDeferredAnswer<EnvironmentTransportAnswer>();
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    const overridesPath = "/api/v3/environments/env-a/host-overrides";
    const shellPath = `${overridesPath}/${localHostId}/shell`;
    harness.cloudResponses.set(
      `GET ${overridesPath}`,
      () => heldOverrides.promise,
    );
    harness.cloudResponses.set(`PUT ${shellPath}`, (req) => {
      const { value } = z.object({ value: z.json() }).parse(req.body);
      const saved = overrideRow({
        hostId: localHostId,
        kind: "shell",
        key: "shell",
        value,
        revision: "4",
      });
      currentOverrides = [saved];
      return jsonEnvironmentAnswer({ override: saved });
    });
    harness.cloudResponses.set(`DELETE ${shellPath}`, () => {
      currentOverrides = [];
      return jsonEnvironmentAnswer({});
    });

    const user = userEvent.setup();
    const view = render(
      <HostVariablesTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        focusKey="control:shell"
      />,
      { wrapper: harness.Wrapper },
    );

    const shellInput = await screen.findByLabelText("Shell path on Mock Mac");
    const shellVariable = await screen.findByLabelText(
      "Value for shell on Mock Mac",
    );
    expect(document.activeElement).not.toBe(shellInput);
    harness.cloudResponses.set(`GET ${overridesPath}`, () =>
      jsonEnvironmentAnswer({ overrides: currentOverrides }),
    );
    heldOverrides.resolve(
      jsonEnvironmentAnswer({ overrides: currentOverrides }),
    );
    await waitFor(() => expect(document.activeElement).toBe(shellInput));
    expect(shellVariable).toHaveProperty("value", "variable value");
    expect(shellInput).toHaveProperty("value", "/bin/fish");
    expect(screen.getByTestId("host-shell-picker").textContent).toContain(
      "fish",
    );

    const card = within(screen.getByTestId("host-shell-card"));
    const picker = card.getByTestId("host-shell-picker");
    const savePath = async (path: string): Promise<void> => {
      fireEvent.change(shellInput, { target: { value: path } });
      await user.click(card.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(card.queryByRole("button", { name: "Save" })).toBeNull();
        expect(shellInput).toHaveProperty("disabled", false);
      });
    };
    await savePath("/usr/bin/zsh");
    await user.click(picker);
    await user.click(
      await screen.findByRole("menuitem", { name: "Inherit bash" }),
    );
    await waitFor(() =>
      expect(shellInput).toHaveProperty("value", "/bin/bash"),
    );
    expect(picker.textContent).toBe("Inherit bash");
    await savePath("/bin/fish");
    expect(
      harness.cloudRequests
        .filter((request) => request.url.endsWith(shellPath))
        .map(({ method, body }) => ({ method, body })),
    ).toEqual([
      {
        method: "PUT",
        body: {
          key: "shell",
          revision: "3",
          value: { path: "/usr/bin/zsh", args: ["-l"] },
        },
      },
      { method: "DELETE", body: { key: "shell", revision: "4" } },
      {
        method: "PUT",
        body: {
          key: "shell",
          revision: null,
          value: { path: "/bin/fish", args: ["--noprofile"] },
        },
      },
    ]);
    await savePath("");
    expect(shellInput).toHaveProperty("value", "/bin/bash");

    shellVariable.focus();
    currentOverrides = [
      overrideRow({
        hostId: localHostId,
        kind: "variable",
        key: "shell",
        value: { value: "refreshed variable" },
        revision: "5",
      }),
    ];
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await waitFor(() =>
      expect(shellVariable).toHaveProperty("value", "refreshed variable"),
    );
    expect(document.activeElement).toBe(shellVariable);

    shellInput.focus();
    view.rerender(
      <HostVariablesTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        focusKey="shell"
      />,
    );
    await waitFor(() => expect(document.activeElement).toBe(shellVariable));
  });

  it("drops only reset drafts after successful variable, shell, and provider Env removals", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
      configurationItem({
        kind: "variable",
        key: "DB_HOST",
        os: "any",
        value: { value: "db.internal" },
        revision: 2,
      }),
      configurationItem({
        kind: "shell",
        key: "shell",
        os: "any",
        value: { path: "/bin/bash", args: [] },
        revision: 3,
      }),
      configurationItem({
        kind: "env_override",
        key: "opencode:PORT",
        os: "any",
        value: { value: "3000" },
        revision: 4,
      }),
    ];
    const added = overrideRow({
      hostId: localHostId,
      kind: "host_env_override",
      key: "opencode:EXTRA",
      value: { value: "old" },
      revision: "8",
    });
    let currentOverrides: readonly HostOverrideRow[] = [
      added,
      overrideRow({
        hostId: localHostId,
        kind: "variable",
        key: "DB_HOST",
        value: { value: "host-db" },
        revision: "5",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "shell",
        key: "shell",
        value: { path: "/bin/fish", args: [] },
        revision: "6",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "env_override",
        key: "opencode:PORT",
        value: { value: "5000" },
        revision: "7",
      }),
    ];
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => currentOverrides);
    let refuseReset = true;
    for (const { kind } of currentOverrides) {
      harness.cloudResponses.set(
        `DELETE /api/v3/environments/env-a/host-overrides/${localHostId}/${kind}`,
        (req) => {
          if (kind === "variable" && refuseReset) {
            return { status: 403, text: null };
          }
          const { key } = z.object({ key: z.string() }).parse(req.body);
          currentOverrides = currentOverrides.filter(
            (row) => row.kind !== kind || row.key !== key,
          );
          return jsonEnvironmentAnswer({});
        },
      );
    }

    const user = userEvent.setup();
    render(
      <>
        <HostVariablesTab
          environmentId="env-a"
          hostId={localHostId}
          canEdit
          focusKey={null}
        />
        <HostProvidersTab
          environmentId="env-a"
          hostId={localHostId}
          canEdit
          providerId="opencode"
          segment="env"
          focusKey={null}
          onSelect={() => undefined}
        />
      </>,
      { wrapper: harness.Wrapper },
    );

    const dbInput = await screen.findByLabelText(
      "Value for DB_HOST on Mock Mac",
    );
    await waitFor(() => expect(dbInput).toHaveProperty("value", "host-db"));
    const shellInput = screen.getByLabelText("Shell path on Mock Mac");
    fireEvent.change(shellInput, { target: { value: "/usr/bin/zsh" } });
    fireEvent.change(dbInput, { target: { value: "draft" } });
    const reset = { name: "Use Acme's value" };
    const dbRow = dbInput.closest("li");
    if (dbRow === null) throw new Error("expected DB_HOST list row");
    await user.click(within(dbRow).getByRole("button", reset));
    await within(dbRow).findByRole("status");
    expect(dbInput).toHaveProperty("value", "draft");
    refuseReset = false;
    await user.click(within(dbRow).getByRole("button", reset));
    await waitFor(() => expect(dbInput).toHaveProperty("value", "db.internal"));
    expect(shellInput).toHaveProperty("value", "/usr/bin/zsh");
    await user.click(
      within(screen.getByTestId("host-shell-card")).getByRole("button", reset),
    );
    await waitFor(() =>
      expect(shellInput).toHaveProperty("value", "/bin/bash"),
    );

    const env = within(await screen.findByTestId("host-env-segment"));
    const envInput = await env.findByLabelText("Value for PORT on Mock Mac");
    fireEvent.change(envInput, { target: { value: "7000" } });
    await user.click(env.getByRole("button", reset));
    await waitFor(() => expect(envInput).toHaveProperty("value", "3000"));

    const extraLabel = "Value for EXTRA on Mock Mac";
    fireEvent.change(env.getByLabelText(extraLabel), {
      target: { value: "edited" },
    });
    await user.click(env.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(env.queryByLabelText(extraLabel)).toBeNull());
    currentOverrides = [{ ...added, value: { value: "new" }, revision: "9" }];
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    expect(await env.findByLabelText(extraLabel)).toHaveProperty(
      "value",
      "new",
    );
  });

  it("keeps the first revision of variable, Env and Shell drafts through refresh and conflict", async () => {
    const hostId = mockLocalHostEntry.hostId;
    const fields = [
      { kind: "variable", key: "DB_HOST", revision: "1" },
      { kind: "variable", key: "BIND_PORT", revision: null },
      { kind: "host_variable", key: "LOCAL", revision: "2" },
      { kind: "shell", key: "shell", revision: "3" },
      { kind: "env_override", key: "opencode:PORT", revision: "4" },
      { kind: "host_env_override", key: "opencode:EXTRA", revision: "5" },
      { kind: "env_override", key: "opencode:NEW", revision: null },
    ] as const;
    const items = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
      }),
      ...fields.flatMap(({ kind, key }) =>
        kind === "variable" || kind === "env_override"
          ? [
              configurationItem({
                kind,
                key,
                os: "any",
                value: { value: "team" },
              }),
            ]
          : [],
      ),
    ];
    let overrides = fields.flatMap(({ kind, key, revision }) =>
      revision === null
        ? []
        : [
            overrideRow({
              hostId,
              kind,
              key,
              revision,
              value:
                kind === "shell"
                  ? { path: "/bin/zsh", args: ["-l"] }
                  : { value: "old" },
            }),
          ],
    );
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId, hostLabel: "Local Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => overrides);
    const user = userEvent.setup();
    render(
      <>
        <HostVariablesTab
          environmentId="env-a"
          hostId={hostId}
          canEdit
          focusKey={null}
        />
        <HostProvidersTab
          environmentId="env-a"
          hostId={hostId}
          canEdit
          providerId="opencode"
          segment="env"
          focusKey={null}
          onSelect={() => undefined}
        />
      </>,
      { wrapper: harness.Wrapper },
    );
    await screen.findByLabelText("Value for EXTRA on Mock Mac");
    await screen.findByLabelText("Value for NEW on Mock Mac");
    await screen.findByLabelText("Value for LOCAL on Mock Mac");
    const drafts = fields.map(({ kind, key, revision }) => {
      const label =
        kind === "shell"
          ? "Shell path"
          : `Value for ${key.replace("opencode:", "")}`;
      const input = screen.getByLabelText(`${label} on Mock Mac`);
      const row = input.closest("[data-save-and-next-editor]");
      if (!(row instanceof HTMLElement)) throw new Error("Missing editor");
      fireEvent.change(input, {
        target: { value: kind === "shell" ? "/bin/ba" : "80" },
      });
      return { kind, key, revision, input, row };
    });
    overrides = fields.map(({ kind, key }, index) =>
      overrideRow({
        hostId,
        kind,
        key,
        revision: String(20 + index),
        value:
          kind === "shell"
            ? { path: "/bin/bash", args: ["-l"] }
            : { value: "808" },
      }),
    );
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await flushQueryUpdates();
    expect(drafts.at(-1)?.row.hasAttribute("data-host-override-row")).toBe(
      true,
    );

    const basePath = `/api/v3/environments/env-a/host-overrides/${hostId}`;
    for (const { input, row, kind, key, revision } of drafts) {
      const path = `${basePath}/${kind}`;
      const reply = createDeferredAnswer<EnvironmentTransportAnswer>();
      const requests: unknown[] = [];
      let response = reply.promise;
      harness.cloudResponses.set(`PUT ${path}`, (request) => {
        requests.push(request.body);
        return response;
      });
      const current = overrides.find((entry) => entry.key === key);
      if (current === undefined) throw new Error("Missing refreshed override");
      const intermediate = kind === "shell" ? "/bin/bash" : "808";
      const edited = `${intermediate}0`;
      fireEvent.change(input, { target: { value: intermediate } });
      fireEvent.change(input, { target: { value: edited } });
      const save = within(row).getByRole("button", { name: "Save" });
      await user.click(save);
      if (kind === "host_env_override") {
        expect(save.getAttribute("aria-busy")).toBe("true");
      }
      const refusedAt = key === "opencode:PORT" ? null : current;
      const conflict = (latest: HostOverrideRow | null) => ({
        status: 409,
        text: JSON.stringify({ code: "revision_conflict", current: latest }),
      });
      // The read triggered by the refusal may already see another writer.
      const movedAgain = key === "DB_HOST" || key === "opencode:PORT";
      const newer = { ...current, revision: "99", value: { value: "900" } };
      if (movedAgain) {
        overrides = overrides.map((entry) =>
          entry.key === key ? newer : entry,
        );
      }
      reply.resolve(conflict(refusedAt));
      const notice = "Changed by another member a moment ago";
      await within(row).findByText(notice);
      await waitFor(() =>
        expect(
          harness.queryClient.isFetching({
            queryKey: hostOverrideQueryKeys.environment("env-a"),
          }),
        ).toBe(0),
      );
      await flushQueryUpdates();
      expect(input).toHaveProperty("value", edited);
      expect(requests).toEqual([expect.objectContaining({ key, revision })]);

      const retry = { key, revision: refusedAt?.revision ?? null };
      if (movedAgain) {
        response = Promise.resolve({
          status: kind === "variable" ? 403 : 503,
          text: "{}",
        });
        await user.click(save);
        await within(row).findByText(
          kind === "variable"
            ? /no longer have access/
            : /Cloud service is temporarily unavailable/,
        );
        expect(requests[1]).toMatchObject(retry);
        response = Promise.resolve(conflict(newer));
        await user.click(save);
        await within(row).findByText(notice);
        expect(requests[2]).toMatchObject(retry);
        expect(input).toHaveProperty("value", edited);
      } else {
        const saved = overrideRow({
          hostId,
          kind,
          key,
          revision: "100",
          value:
            kind === "shell"
              ? { path: edited, args: ["-l"] }
              : { value: edited },
        });
        overrides = overrides.map((entry) =>
          entry.key === key ? saved : entry,
        );
        response = Promise.resolve(jsonEnvironmentAnswer({ override: saved }));
        await user.click(save);
        await waitFor(() => expect(within(row).queryByText(notice)).toBeNull());
        expect(requests[1]).toMatchObject(retry);
        expect(input).toHaveProperty("value", edited);
      }
    }
  });

  async function mountShellEditor(
    overrides: () => readonly HostOverrideRow[],
  ): Promise<TeamPageHarness> {
    const hostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => [
        configurationItem({
          kind: "shell",
          key: "shell",
          os: "any",
          value: { path: "/bin/sh", args: ["-i"] },
        }),
      ]),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId, hostLabel: "Local Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, overrides);
    render(
      <HostVariablesTab
        environmentId="env-a"
        hostId={hostId}
        canEdit
        focusKey={null}
      />,
      { wrapper: harness.Wrapper },
    );
    return harness;
  }

  it.each(["override", "inheritance"])(
    "retries Shell with matching %s arguments while the conflict refresh is held",
    async (source) => {
      const hostId = mockLocalHostEntry.hostId;
      const first = overrideRow({
        hostId,
        kind: "shell",
        key: "shell",
        revision: "1",
        value: { path: "/bin/zsh", args: ["-l"] },
      });
      const current =
        source === "override"
          ? {
              ...first,
              revision: "2",
              value: { path: "/bin/bash", args: ["--noprofile"] },
            }
          : null;
      const harness = await mountShellEditor(() => [first]);
      const input = await screen.findByDisplayValue("/bin/zsh");
      await waitFor(() => expect(input).toHaveProperty("disabled", false));
      const user = userEvent.setup();
      const held = createDeferredAnswer<EnvironmentTransportAnswer>();
      const base = "/api/v3/environments/env-a/host-overrides";
      const reads = vi.fn(() => held.promise);
      harness.cloudResponses.set(`GET ${base}`, reads);
      const puts: unknown[] = [];
      harness.cloudResponses.set(`PUT ${base}/${hostId}/shell`, (request) => {
        puts.push(request.body);
        return puts.length === 1
          ? {
              status: 409,
              text: JSON.stringify({ code: "revision_conflict", current }),
            }
          : { status: 403, text: "{}" };
      });

      fireEvent.change(input, { target: { value: "/bin/fish" } });
      const save = screen.getByRole("button", { name: "Save" });
      await user.click(save);
      await screen.findByText("Changed by another member a moment ago");
      await waitFor(() => expect(reads).toHaveBeenCalled());
      expect(puts).toEqual([
        {
          key: "shell",
          revision: "1",
          value: { path: "/bin/fish", args: ["-l"] },
        },
      ]);
      await user.click(save);
      await screen.findByText(/no longer have access/);
      expect(puts[1]).toEqual({
        key: "shell",
        revision: current?.revision ?? null,
        value: {
          path: "/bin/fish",
          args: source === "override" ? ["--noprofile"] : ["-i"],
        },
      });
      held.resolve(
        jsonEnvironmentAnswer({ overrides: current === null ? [] : [current] }),
      );
      await waitFor(() =>
        expect(
          harness.queryClient.isFetching({
            queryKey: hostOverrideQueryKeys.environment("env-a"),
          }),
        ).toBe(0),
      );
      await flushQueryUpdates();
      expect(input).toHaveProperty("value", "/bin/fish");
    },
  );

  it("requires another Save for each Shell override change after clearing the path", async () => {
    const hostId = mockLocalHostEntry.hostId;
    let overrides: HostOverrideRow[] = [];
    const harness = await mountShellEditor(() => overrides);
    const input = await screen.findByDisplayValue("/bin/sh");
    await waitFor(() => expect(input).toHaveProperty("disabled", false));
    const user = userEvent.setup();
    await user.clear(input);
    const appeared = overrideRow({
      hostId,
      kind: "shell",
      key: "shell",
      revision: "2",
      value: { path: "/bin/zsh", args: ["-l"] },
    });
    overrides = [appeared];
    const newer = { ...appeared, revision: "3" };
    const deletes: unknown[] = [];
    harness.cloudResponses.set(
      `DELETE /api/v3/environments/env-a/host-overrides/${hostId}/shell`,
      (request) => {
        deletes.push(request.body);
        if (deletes.length === 1) {
          return {
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: newer }),
          };
        }
        overrides = [];
        return jsonEnvironmentAnswer({});
      },
    );
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await flushQueryUpdates();
    await screen.findByRole("button", { name: "Use Acme's value" });
    const save = screen.getByRole("button", { name: "Save" });
    await user.click(save);
    await screen.findByText("Changed by another member a moment ago");
    expect(deletes).toEqual([]);
    expect(input).toHaveProperty("value", "");

    overrides = [newer];
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await flushQueryUpdates();
    await user.click(save);
    await waitFor(() => {
      const deletion = harness.queryClient.getMutationCache().find({
        mutationKey: hostOverrideMutationKeys.delete(),
      });
      expect(deletion?.state.data).toMatchObject({ outcome: "conflict" });
    });
    await flushQueryUpdates();
    expect(deletes).toEqual([{ key: "shell", revision: "2" }]);
    await user.click(save);
    await waitFor(() => expect(input).toHaveProperty("value", "/bin/sh"));
    expect(deletes[1]).toEqual({ key: "shell", revision: "3" });
  });

  it("retries a failed Variables read and focuses read-only viewer destinations", async () => {
    const hostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(poolSource("viewer"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId, hostLabel: "Local Mac" }],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => ({ status: 503, text: "{}" }),
    );
    const tab = (focusKey: string) => (
      <HostVariablesTab
        environmentId="env-a"
        hostId={hostId}
        canEdit={false}
        focusKey={focusKey}
      />
    );
    const view = render(tab("LOCAL"), { wrapper: harness.Wrapper });
    await screen.findByText("Couldn't load variables and shell.");
    expect(screen.queryByText("No variables.")).toBeNull();
    seedOverridesEndpoint(harness, () => [
      overrideRow({
        hostId,
        kind: "host_variable",
        key: "LOCAL",
        value: { value: "local" },
        revision: "1",
      }),
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    const variable = await screen.findByLabelText(
      "Value for LOCAL on Mock Mac",
    );
    expect(variable).toHaveProperty("readOnly", true);
    await waitFor(() => expect(document.activeElement).toBe(variable));
    view.rerender(tab("control:shell"));
    const shell = screen.getByLabelText("Shell path on Mock Mac");
    expect(shell).toHaveProperty("readOnly", true);
    await waitFor(() => expect(document.activeElement).toBe(shell));
  });

  it("keeps Apply disabled across an Env scope switch until the held write settles", async () => {
    const hostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      providerHandlers(() => []),
    );
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    const held = createDeferredAnswer<EnvironmentTransportAnswer>();
    const path = `PUT /api/v3/environments/env-a/host-overrides/${hostId}/host_env_override`;
    harness.cloudResponses.set(path, () => held.promise);
    const segment = (providerId: "opencode" | "codex") => (
      <HostEnvSegment
        hostId={hostId}
        hostDisplayName="Mock Mac"
        hostOs={null}
        environmentId="env-a"
        environmentName="Acme"
        providerId={providerId}
        canEdit
        focusKey={null}
        envItems={[]}
        overrides={[]}
      />
    );
    const user = userEvent.setup();
    const view = render(segment("opencode"), { wrapper: harness.Wrapper });
    const add = async (name: string) => {
      await user.click(screen.getByRole("button", { name: "Add a variable" }));
      await user.type(screen.getByLabelText("New variable name"), name);
      await user.type(screen.getByLabelText("Value"), "local");
      return screen.getByRole("button", { name: "Apply variable" });
    };
    const first = await add("FIRST");
    await user.click(first);
    await waitFor(() =>
      expect(harness.cloudRequests.some((req) => req.method === "PUT")).toBe(
        true,
      ),
    );
    expect(first.getAttribute("aria-busy")).toBe("true");
    view.rerender(segment("codex"));
    const second = await add("SECOND");
    expect(second).toHaveProperty("disabled", true);
    held.resolve({ status: 403, text: "{}" });
    await waitFor(() => expect(second).toHaveProperty("disabled", false));
    expect(screen.getByLabelText("New variable name")).toHaveProperty(
      "value",
      "SECOND",
    );
    const saved = overrideRow({
      hostId,
      kind: "host_env_override",
      key: "codex:SECOND",
      value: { value: "local" },
      revision: "1",
    });
    harness.cloudResponses.set(path, () =>
      jsonEnvironmentAnswer({ override: saved }),
    );
    await user.click(second);
    await waitFor(() =>
      expect(screen.queryByLabelText("New variable name")).toBeNull(),
    );
    const puts = harness.cloudRequests.filter((req) => req.method === "PUT");
    expect(puts.at(-1)?.body).toMatchObject({ key: saved.key, revision: null });
  });

  it("preserves transferred focus through deferred menu close on HostProvidersTab and SetForOneHostButton onCloseAutoFocus", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: localHostId, hostLabel: "Local Mac" },
          { ...reachableHost, hostId: "host-studio", hostLabel: "Studio" },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => []);

    const user = userEvent.setup();
    const selectAndClose = async (item: HTMLElement): Promise<void> => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        fireEvent.click(item);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
      } finally {
        vi.useRealTimers();
      }
    };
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
    await selectAndClose(
      await within(document.body).findByRole("menuitem", { name: /^Codex/ }),
    );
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
    await selectAndClose(
      await within(document.body).findByRole("menuitem", { name: /Studio/ }),
    );
    expect(document.activeElement).toBe(externalFocus);
    expect(document.activeElement).not.toBe(hostTrigger);
    externalFocus.remove();
  });
});

// Queue behind TanStack's observer callbacks and commit their React updates.
async function flushQueryUpdates(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
}

async function waitForSavedAddition(
  harness: TeamPageHarness,
  kind: "host_mcp_server" | "host_skill",
): Promise<void> {
  await waitFor(() => {
    const writes = harness.queryClient.getMutationCache().findAll({
      mutationKey: hostOverrideMutationKeys.put(),
    });
    expect(writes.at(-1)?.state.data).toMatchObject({
      outcome: "saved",
      row: { kind },
    });
  });
  await flushQueryUpdates();
}

function createDeferredAnswer<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolveFn: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value: T) => {
      resolveFn(value);
    },
  };
}

async function holdingNotifications(run: () => Promise<void>): Promise<void> {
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

function minimalHostScope(hostId: string, hostLabel: string): HostScope {
  return {
    hosts: [],
    readHostAtDispatch: () => null,
    host: null,
    hostId,
    hostLabel,
    vanishedHostId: null,
    vanishedSelection: null,
    returnToActive: () => undefined,
    readOnly: true,
    activeHostId: hostId,
    activeHost: null,
    isViewingActive: true,
    status: "ready",
    client: null,
    setHostId: () => undefined,
    isLoading: false,
    listsFailed: false,
    retryLists: () => undefined,
    accountHasRegisteredHost: true,
    retryEntryStatus: null,
    nowMs: 1_700_000_000_000,
  };
}

describe("HostProvidersTab prototype parity (P02, T03, P10, P13, P14, P15, P16, P33)", () => {
  it("P02: switching provider A -> B on Connectors or Skills resets open drafts and keeps late A writes off B", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const enabledItems: EnvironmentConfigurationItem[] = [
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
    ];
    const currentOverrides: readonly HostOverrideRow[] = [];
    const putConnectorBodies: { readonly key: string }[] = [];
    const putSkillBodies: { readonly key: string }[] = [];
    let heldConnectorPut = createDeferredAnswer<HostOverrideRow>();
    let holdConnectorPut = false;
    let heldSkillPut = createDeferredAnswer<HostOverrideRow>();
    let holdSkillPut = false;

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => enabledItems),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => currentOverrides);
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => jsonEnvironmentAnswer({ servers: [] }),
    );
    harness.cloudResponses.set(
      `PUT /api/v3/environments/env-a/host-overrides/${localHostId}/host_mcp_server`,
      async (req) => {
        const parsed = z.object({ key: z.string() }).parse(req.body);
        putConnectorBodies.push(parsed);
        if (holdConnectorPut) {
          const row = await heldConnectorPut.promise;
          return jsonEnvironmentAnswer({ override: row });
        }
        return jsonEnvironmentAnswer({
          override: overrideRow({
            hostId: localHostId,
            kind: "host_mcp_server",
            key: parsed.key,
            value: { transport: "stdio", command: "cmd", enabled: true },
            revision: "2",
          }),
        });
      },
    );
    harness.cloudResponses.set(
      `PUT /api/v3/environments/env-a/host-overrides/${localHostId}/host_skill`,
      async (req) => {
        const parsed = z.object({ key: z.string() }).parse(req.body);
        putSkillBodies.push(parsed);
        if (holdSkillPut) {
          const row = await heldSkillPut.promise;
          return jsonEnvironmentAnswer({ override: row });
        }
        return jsonEnvironmentAnswer({
          override: overrideRow({
            hostId: localHostId,
            kind: "host_skill",
            key: parsed.key,
            value: { enabled: true },
            revision: "2",
          }),
        });
      },
    );

    function Harness() {
      const [providerId, setProviderId] = useState("codex");
      const [segment, setSegment] = useState<HostProviderSegment>("connectors");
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
    render(<Harness />, { wrapper: harness.Wrapper });

    // Open Add connector on Codex, type a draft, then switch to Claude Code.
    await user.click(await screen.findByTestId("host-add-connector-button"));
    await user.type(screen.getByLabelText("Connector name"), "codex-draft");
    await user.type(
      screen.getByLabelText("Connector command or URL"),
      "npx codex-mcp",
    );

    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.click(
      await within(document.body).findByRole("menuitem", {
        name: /^Claude Code/,
      }),
    );

    expect(screen.queryByLabelText("Connector name")).toBeNull();
    await user.click(screen.getByTestId("host-add-connector-button"));
    expect(screen.getByLabelText("Connector name")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Connector command or URL")).toHaveProperty(
      "value",
      "",
    );

    // Hold a Codex connector write in flight, switch to Claude Code and start a new Claude draft, then release Codex.
    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.click(
      await within(document.body).findByRole("menuitem", { name: /^Codex/ }),
    );
    holdConnectorPut = true;
    heldConnectorPut = createDeferredAnswer<HostOverrideRow>();
    await user.click(screen.getByTestId("host-add-connector-button"));
    await user.type(screen.getByLabelText("Connector name"), "codex-inflight");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(putConnectorBodies).toEqual([{ key: "codex:codex-inflight" }]);
    });

    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.click(
      await within(document.body).findByRole("menuitem", {
        name: /^Claude Code/,
      }),
    );
    await user.click(screen.getByTestId("host-add-connector-button"));
    await user.type(screen.getByLabelText("Connector name"), "claude-draft");

    heldConnectorPut.resolve(
      overrideRow({
        hostId: localHostId,
        kind: "host_mcp_server",
        key: "codex:codex-inflight",
        value: { transport: "stdio", command: "codex-inflight", enabled: true },
        revision: "3",
      }),
    );
    await waitForSavedAddition(harness, "host_mcp_server");
    expect(screen.getByLabelText("Connector name")).toHaveProperty(
      "value",
      "claude-draft",
    );
    expect(putConnectorBodies).toEqual([{ key: "codex:codex-inflight" }]);

    // Repeat on Skills: open draft crossover + late A write while B draft is open.
    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.click(
      await within(document.body).findByRole("menuitem", { name: /^Codex/ }),
    );
    await user.click(screen.getByTestId("host-provider-segment-skills"));
    holdSkillPut = true;
    heldSkillPut = createDeferredAnswer<HostOverrideRow>();
    await user.click(screen.getByTestId("host-add-skill-button"));
    await user.type(screen.getByLabelText("Skill name"), "codex-skill");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(putSkillBodies).toEqual([{ key: "codex:codex-skill" }]);
    });

    await user.click(screen.getByTestId("host-provider-menu-trigger"));
    await user.click(
      await within(document.body).findByRole("menuitem", {
        name: /^Claude Code/,
      }),
    );
    expect(screen.queryByLabelText("Skill name")).toBeNull();
    await user.click(screen.getByTestId("host-add-skill-button"));
    expect(screen.getByLabelText("Skill name")).toHaveProperty("value", "");
    await user.type(screen.getByLabelText("Skill name"), "claude-skill");

    heldSkillPut.resolve(
      overrideRow({
        hostId: localHostId,
        kind: "host_skill",
        key: "codex:codex-skill",
        value: { enabled: true },
        revision: "4",
      }),
    );
    await waitForSavedAddition(harness, "host_skill");
    expect(screen.getByLabelText("Skill name")).toHaveProperty(
      "value",
      "claude-skill",
    );
    expect(putSkillBodies).toEqual([{ key: "codex:codex-skill" }]);
  });

  it("T03 + E26: navigates from Overview differences (prefixed repeated env key, CLI path, offscreen connector) and null-provider connector focusKey without stealing later focus", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    useHostsPageStore.getState().reset();
    let extraRev = 10;
    const buildItems = (): EnvironmentConfigurationItem[] => [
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
        kind: "env_override",
        key: "codex:DEBUG",
        os: "any",
        value: { value: "0" },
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
        key: "claude:OTHER",
        os: "any",
        value: { value: `keep-${extraRev}` },
        revision: extraRev,
      }),
    ];
    let items = buildItems();
    const overrides: readonly HostOverrideRow[] = [
      overrideRow({
        hostId: localHostId,
        kind: "env_override",
        key: "codex:DEBUG",
        value: { value: "1" },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "env_override",
        key: "claude:DEBUG",
        value: { value: "2" },
        revision: "2",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "cli_path",
        key: "claude",
        value: {
          selection: "custom",
          path: "/custom/claude",
          customPaths: ["/custom/claude"],
        },
        revision: "3",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "mcp_server_toggle",
        key: "claude:srv-2",
        value: { enabled: false },
        revision: "4",
      }),
    ];

    const summaryEntries =
      hostOverrideSummaryOf(
        [
          {
            hostId: localHostId,
            overrideRevision: "4",
            entries: [
              {
                kind: "env_override",
                key: "codex:DEBUG",
                effectiveEnvOs: "any",
              },
              {
                kind: "env_override",
                key: "claude:DEBUG",
                effectiveEnvOs: "any",
              },
              { kind: "cli_path", key: "claude", effectiveEnvOs: null },
              {
                kind: "mcp_server_toggle",
                key: "claude:srv-2",
                effectiveEnvOs: null,
              },
            ],
          },
        ],
        {
          connectorName: (id) => (id === "srv-2" ? "Linear" : null),
          skillName: () => null,
        },
      )[0]?.entries ?? [];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => overrides);
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () =>
        jsonEnvironmentAnswer({
          servers: [
            { id: "srv-1", name: "GitHub" },
            { id: "srv-2", name: "Linear" },
          ],
        }),
    );

    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");

    function OverviewAndProvidersHarness() {
      const tab = useHostsPageStore((s) => s.tab);
      const providerId = useHostsPageStore((s) => s.providerId);
      const segment = useHostsPageStore((s) => s.segment);
      const focusKey = useHostsPageStore((s) => s.focusKey);
      const selectProvider = useHostsPageStore((s) => s.selectProvider);
      return (
        <div>
          <HostOverviewMainTab
            nameRow={null}
            scope={minimalHostScope(localHostId, "Local Mac")}
            hostId={localHostId}
            hostName="Local Mac"
            hostHealthState="online"
            usable
            connecting={false}
            shownFromRow
            hasPageContext
            canEdit
            environmentId="env-a"
            environmentName="Acme"
            isTeamEnvironment
            isLocalSettingsHost={false}
            overrideEntries={summaryEntries}
            retryInventory={null}
            answerCard={null}
            updateRow={null}
            autoUpdate={null}
            versions={null}
            inFlight={false}
            versionFallback={null}
            sandbox={null}
            inventoryBinding={null}
            about={null}
            installInfoDegrade={null}
            record={null}
            recordLoading={false}
            recordReadFailed={false}
            service={null}
            showPackageManagerHint={false}
          />
          {tab === "providers" ? (
            <HostProvidersTab
              environmentId="env-a"
              hostId={localHostId}
              canEdit
              providerId={providerId}
              segment={segment}
              focusKey={focusKey}
              onSelect={(nextP, nextS) => selectProvider(nextP, nextS)}
            />
          ) : null}
        </div>
      );
    }

    const user = userEvent.setup();
    render(<OverviewAndProvidersHarness />, {
      wrapper: harness.Wrapper,
    });

    // Overview lists 4 differences; clicking Claude Code · DEBUG selects Claude Code (not Codex!) and focuses DEBUG once.
    expect(
      screen.getByTestId("host-overview-differs-count").textContent,
    ).toContain("4");
    scrollSpy.mockClear();
    await user.click(
      screen.getByRole("button", { name: /Claude Code · DEBUG/ }),
    );

    const debugInput = await screen.findByLabelText(
      "Value for DEBUG on Mock Mac",
    );
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("Claude Code");
      expect(document.activeElement).toBe(debugInput);
    });
    expect(scrollSpy).toHaveBeenCalled();

    // Moving user focus to OTHER and triggering a query refresh must NOT steal focus back to DEBUG.
    const otherInput = screen.getByLabelText("Value for OTHER on Mock Mac");
    await user.click(otherInput);
    expect(document.activeElement).toBe(otherInput);
    extraRev = 11;
    items = buildItems();
    await harness.queryClient.invalidateQueries();
    await flushQueryUpdates();
    expect(otherInput).toHaveProperty("value", "keep-11");
    expect(document.activeElement).toBe(
      screen.getByLabelText("Value for OTHER on Mock Mac"),
    );

    // Clicking Claude Code · CLI path lands on Claude Code -> CLI & Args and focuses the selected CLI radio.
    await user.click(
      screen.getByRole("button", { name: /Claude Code · CLI path/ }),
    );
    const cliRadio = await screen.findByLabelText("Use /custom/claude");
    await waitFor(() => {
      expect(document.activeElement).toBe(cliRadio);
    });

    // Clicking Claude Code · Linear (offscreen connector) lands on Claude Code -> Connectors and scrolls + focuses Linear's switch.
    scrollSpy.mockClear();
    await user.click(
      screen.getByRole("button", { name: /Claude Code · Linear/ }),
    );
    const linearSwitch = await screen.findByRole("switch", {
      name: "Linear for Claude Code on Mock Mac",
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(linearSwitch);
    });
    expect(scrollSpy).toHaveBeenCalled();
    expect(
      screen.getByTestId("host-overview-differs-count").textContent,
    ).toContain("4");

    // E26 consumer side: opening HostProvidersTab with providerId=null, segment="connectors", focusKey="srv-2"
    // selects Claude Code (where srv-2 differs) rather than defaulting to first enabled provider Codex.
    cleanup();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId={null}
        segment="connectors"
        focusKey="srv-2"
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );
    const directLinearSwitch = await screen.findByRole("switch", {
      name: "Linear for Claude Code on Mock Mac",
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("host-provider-menu-trigger").textContent,
      ).toContain("Claude Code");
      expect(document.activeElement).toBe(directLinearSwitch);
    });
    scrollSpy.mockRestore();
    useHostsPageStore.getState().reset();
  });

  it("P16: inline connector and skill forms autofocus on open, consume Escape without closing Settings, reset draft, and return focus to trigger", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => []);
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => jsonEnvironmentAnswer({ servers: [] }),
    );

    function Harness() {
      const [segment, setSegment] = useState<HostProviderSegment>("connectors");
      return (
        <HostProvidersTab
          environmentId="env-a"
          hostId={localHostId}
          canEdit
          providerId="claude-code"
          segment={segment}
          focusKey={null}
          onSelect={(_p, nextS) => setSegment(nextS)}
        />
      );
    }

    const user = userEvent.setup();
    render(<Harness />, { wrapper: harness.Wrapper });

    // Connectors inline form: open -> autofocus -> modal Escape consumer -> refocus trigger & reset draft.
    const addConnectorBtn = await screen.findByTestId(
      "host-add-connector-button",
    );
    await user.click(addConnectorBtn);
    const connInput = await screen.findByLabelText("Connector name");
    await waitFor(() => {
      expect(document.activeElement).toBe(connInput);
    });
    await user.type(connInput, "temp-connector");
    expect(consumeSettingsEscape()).toBe(true);
    await waitFor(() => {
      expect(screen.queryByLabelText("Connector name")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByTestId("host-add-connector-button"),
      );
    });

    // Re-open -> empty draft -> tab-mode Escape keydown -> closes & refocuses trigger.
    await user.click(screen.getByTestId("host-add-connector-button"));
    const reopenedConn = await screen.findByLabelText("Connector name");
    expect(reopenedConn).toHaveProperty("value", "");
    await user.type(reopenedConn, "temp-2");
    fireEvent.keyDown(reopenedConn, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByLabelText("Connector name")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByTestId("host-add-connector-button"),
      );
    });

    // Re-open -> Cancel button -> resets draft & refocuses trigger.
    await user.click(screen.getByTestId("host-add-connector-button"));
    await user.type(screen.getByLabelText("Connector name"), "temp-3");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByTestId("host-add-connector-button"),
      );
    });

    // Skills inline form: open -> autofocus -> modal Escape consumer & keydown Escape & Cancel.
    await user.click(screen.getByTestId("host-provider-segment-skills"));
    const addSkillBtn = await screen.findByTestId("host-add-skill-button");
    await user.click(addSkillBtn);
    const skillInput = await screen.findByLabelText("Skill name");
    await waitFor(() => {
      expect(document.activeElement).toBe(skillInput);
    });
    await user.type(skillInput, "draft-skill");
    expect(consumeSettingsEscape()).toBe(true);
    await waitFor(() => {
      expect(screen.queryByLabelText("Skill name")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByTestId("host-add-skill-button"),
      );
    });

    await user.click(screen.getByTestId("host-add-skill-button"));
    const reopenedSkill = await screen.findByLabelText("Skill name");
    expect(reopenedSkill).toHaveProperty("value", "");
    await user.type(reopenedSkill, "draft-skill-2");
    fireEvent.keyDown(reopenedSkill, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByLabelText("Skill name")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByTestId("host-add-skill-button"),
      );
    });
  });

  it("P33: distinguishes unprobed offline CLI paths from known-missing online paths, updates returning candidates, and omits Managed when unsupported", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const savedMissingOverride = overrideRow({
      hostId: localHostId,
      kind: "cli_path",
      key: "claude",
      value: {
        selection: "custom",
        path: "/opt/missing-claude",
        customPaths: ["/opt/missing-claude"],
      },
      revision: "1",
    });

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => [savedMissingOverride]);

    const offlineReadiness = {
      liveReadable: false,
      client: null,
      isSandbox: false,
      sandboxState: null,
      offlineNote: "Host is offline.",
    };
    const onlineReadiness = {
      liveReadable: true,
      client: requireTeamHostClient().createRequesterForHostId(localHostId),
      isSandbox: false,
      sandboxState: null,
      offlineNote: null,
    };

    // 1. Offline: saved path stays selected and shows unprobed "—", never "Not found".
    const view = render(
      <HostCliSegment
        environmentId="env-a"
        hostId={localHostId}
        hostDisplayName="Local Mac"
        environmentName="Acme"
        providerId="claude-code"
        canEdit
        envItems={[]}
        overrides={[savedMissingOverride]}
        readiness={offlineReadiness}
        liveState={null}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(screen.getByLabelText("Use /opt/missing-claude")).toHaveProperty(
      "checked",
      true,
    );
    expect(screen.queryByText("Not found")).toBeNull();
    expect(screen.getByText("—")).toBeTruthy();

    // 2. Online with saved path missing and a real fallback binary present:
    // keeps saved selection, marks missing row "Not found", and shows fallback "v1.2.0".
    const claudeMissingState = {
      ...providerState("claude-code", null),
      packId: "claude" as const,
      candidates: [
        {
          kind: "bundled" as const,
          path: "/managed/claude",
          available: true,
          version: "1.3.0",
          versionPending: false,
        },
        {
          kind: "path" as const,
          path: "/usr/local/bin/claude",
          available: true,
          version: "1.2.0",
          versionPending: false,
        },
        {
          kind: "custom" as const,
          path: "/opt/missing-claude",
          available: false,
          version: null,
          versionPending: false,
        },
      ],
    };
    view.rerender(
      <HostCliSegment
        environmentId="env-a"
        hostId={localHostId}
        hostDisplayName="Local Mac"
        environmentName="Acme"
        providerId="claude-code"
        canEdit
        envItems={[]}
        overrides={[savedMissingOverride]}
        readiness={onlineReadiness}
        liveState={claudeMissingState}
      />,
    );
    expect(screen.getByLabelText("Use /opt/missing-claude")).toHaveProperty(
      "checked",
      true,
    );
    expect(screen.getByText("Not found")).toBeTruthy();
    expect(screen.getByText("v1.2.0")).toBeTruthy();

    // 3. Returning candidate clears "Not found" and shows "v1.4.0".
    const claudeReturnedState = {
      ...claudeMissingState,
      candidates: [
        ...claudeMissingState.candidates.slice(0, 2),
        {
          kind: "custom" as const,
          path: "/opt/missing-claude",
          available: true,
          version: "1.4.0",
          versionPending: false,
        },
      ],
    };
    view.rerender(
      <HostCliSegment
        environmentId="env-a"
        hostId={localHostId}
        hostDisplayName="Local Mac"
        environmentName="Acme"
        providerId="claude-code"
        canEdit
        envItems={[]}
        overrides={[savedMissingOverride]}
        readiness={onlineReadiness}
        liveState={claudeReturnedState}
      />,
    );
    expect(screen.queryByText("Not found")).toBeNull();
    expect(screen.getByText("v1.4.0")).toBeTruthy();

    // 4. Unbundled provider (cursor, packId=null) never manufactures Managed or Latest.
    const cursorLiveState = {
      ...providerState("cursor", null),
      packId: null,
      candidates: [
        {
          kind: "path" as const,
          path: "/usr/local/bin/cursor-agent",
          available: true,
          version: "0.48.2",
          versionPending: false,
        },
      ],
    };
    view.rerender(
      <HostCliSegment
        environmentId="env-a"
        hostId={localHostId}
        hostDisplayName="Local Mac"
        environmentName="Acme"
        providerId="cursor"
        canEdit
        envItems={[]}
        overrides={[]}
        readiness={onlineReadiness}
        liveState={cursorLiveState}
      />,
    );
    expect(screen.queryByTestId("host-cli-row-managed")).toBeNull();
    expect(screen.queryByText("Managed")).toBeNull();
    expect(screen.getByText("v0.48.2")).toBeTruthy();
  });

  it("P10: offers host-only Remove with confirmation only for disconnectable local-native model providers, never for shared keys, shell vars, Viewer, or offline", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const authCalls: unknown[] = [];
    let deepseekConnected = true;
    const opencodeItems: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => opencodeItems),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
          {
            ...reachableHost,
            hostId: "host-off",
            hostLabel: "Offline Box",
            reachable: false,
          },
        ],
      }),
      "providers.list": (): ProvidersListResponse => ({
        providers: [
          {
            ...providerState("opencode", null),
            nativeCapabilities: {
              ...providerState("opencode", null).nativeCapabilities,
              modelProviders: {
                actions: ["connect", "oauth", "disconnect"],
              },
            },
          },
        ],
        native: null,
      }),
      "providers.listModelProviders": () => ({
        result: {
          ok: true,
          providers: [
            ...(deepseekConnected
              ? [
                  {
                    id: "deepseek",
                    name: "DeepSeek",
                    source: "api" as const,
                    hasStoredCredential: true,
                    canDisconnect: true,
                    connected: true,
                    methods: [],
                    configDeclaredCustom: false,
                    custom: null,
                    origin: "local_native" as const,
                  },
                ]
              : []),
            {
              id: "openrouter",
              name: "OpenRouter",
              source: "env" as const,
              hasStoredCredential: false,
              canDisconnect: false,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "local_native" as const,
            },
            {
              id: "mistral",
              name: "Mistral",
              source: "api" as const,
              hasStoredCredential: true,
              canDisconnect: true,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "traycer_cloud" as const,
            },
          ],
        },
      }),
      "providers.modelProviderAuth": (raw) => {
        authCalls.push(raw);
        deepseekConnected = false;
        return { result: { kind: "done" as const } };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => []);
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
      jsonEnvironmentAnswer({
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
          {
            hostId: "host-off",
            hostName: "Offline Box",
            hostPlatform: "linux",
            enrolledByUserId: "u-1",
            hostKind: "personal",
            boundAt: 1,
            reportedAt: 1,
            online: false,
            purgePending: false,
            hasLocalRow: false,
            items: [],
          },
        ],
      }),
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

    const user = userEvent.setup();
    const view = render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit={false}
        providerId="opencode"
        segment="model-providers"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    // Viewer sees native row but zero Remove actions.
    expect(await screen.findByText("deepseek · API key")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Remove DeepSeek" }),
    ).toBeNull();

    // Writable editor sees Remove ONLY on removable native-only DeepSeek, never on OpenAI (shared), OpenRouter (env), or Mistral (cloud origin).
    view.rerender(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="opencode"
        segment="model-providers"
        focusKey={null}
        onSelect={() => undefined}
      />,
    );
    const removeDeepSeek = await screen.findByRole("button", {
      name: "Remove DeepSeek",
    });
    expect(removeDeepSeek).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Remove OpenRouter" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove OpenAI" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Mistral" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Disconnect/ })).toBeNull();

    // Confirm removal -> dispatches native providers.modelProviderAuth disconnect and 0 cloud key deletes.
    await user.click(removeDeepSeek);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/DeepSeek/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(authCalls).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Remove DeepSeek" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => {
      expect(authCalls).toEqual([
        {
          providerId: "opencode",
          action: { action: "disconnect", modelProviderId: "deepseek" },
        },
      ]);
      expect(screen.queryByText("deepseek · API key")).toBeNull();
    });
    expect(
      harness.cloudRequests.filter(
        (req) =>
          req.method === "DELETE" && req.url.includes("model-provider-keys"),
      ),
    ).toHaveLength(0);

    // Offline host shows offline note and no Remove buttons.
    view.rerender(
      <HostProvidersTab
        environmentId="env-a"
        hostId="host-off"
        canEdit
        providerId="opencode"
        segment="model-providers"
        focusKey={null}
        onSelect={() => undefined}
      />,
    );
    expect(
      await screen.findByTestId("host-model-providers-offline-note"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });

  it("P13, P14, P16: wires scoped native plugins (install, Escape/Cancel, marketplace badge, toggle, remove confirmation, read-only & Viewer gates)", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    negotiateMethodsOn(localHostId, {
      "providers.list": ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION.version,
      "providers.nativeMutate":
        ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION.version,
    });
    let pluginsReadOnly = false;
    let installedPlugins = [
      {
        id: "figma",
        name: "figma",
        version: "1.4.0",
        enabled: true,
        source: "marketplace",
        readOnly: false,
        description: "Design files and frames",
      },
    ];
    const pluginMutations: unknown[] = [];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
      "providers.list": (raw): ProvidersListResponse => {
        if (raw.native !== null && raw.native.kind === "plugins") {
          return {
            providers: [],
            native: {
              ok: true as const,
              kind: "plugins" as const,
              plugins: installedPlugins,
            },
          };
        }
        return {
          providers: [
            {
              ...providerState("claude-code", null),
              nativeCapabilities: {
                ...providerState("claude-code", null).nativeCapabilities,
                plugins: pluginsReadOnly
                  ? {
                      addModes: ["read-only" as const],
                      marketplaceBrowse: false,
                      actionScopes: {
                        list: ["global" as const],
                        add: [],
                        remove: [],
                        setEnabled: [],
                      },
                      traycerSessionToolsNotice: false,
                    }
                  : {
                      addModes: ["cli-source" as const, "marketplace" as const],
                      marketplaceBrowse: true,
                      actionScopes: {
                        list: ["global" as const],
                        add: ["global" as const],
                        remove: ["global" as const],
                        setEnabled: ["global" as const],
                      },
                      traycerSessionToolsNotice: false,
                    },
              },
            },
          ],
          native: null,
        };
      },
      "providers.nativeMutate": (raw) => {
        pluginMutations.push(raw);
        if (raw.mutation.kind === "plugins") {
          const act = raw.mutation.mutation;
          if (act.action === "add") {
            installedPlugins = [
              ...installedPlugins,
              {
                id: "playwright",
                name: "playwright",
                version: "0.9.2",
                enabled: true,
                source: "marketplace",
                readOnly: false,
                description: "Drive a browser",
              },
            ];
          } else if (act.action === "setEnabled") {
            installedPlugins = installedPlugins.map((p) =>
              p.id === act.id ? { ...p, enabled: act.enabled } : p,
            );
          } else {
            installedPlugins = installedPlugins.filter((p) => p.id !== act.id);
          }
        }
        return {
          result: {
            ok: true as const,
            kind: "plugins" as const,
            plugins: installedPlugins,
          },
        };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => []);
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
      jsonEnvironmentAnswer({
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
      }),
    );

    const user = userEvent.setup();
    const view = render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="claude-code"
        segment="plugins"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    // Installed plugin renders marketplace badge, toggle Switch, and Remove button.
    expect(await screen.findByText("figma")).toBeTruthy();
    expect(screen.getByText("marketplace")).toBeTruthy();

    // Open Add plugin -> autofocus -> Escape consumes & refocuses trigger -> re-open -> Install one plugin.
    const addBtn = await screen.findByTestId("host-add-plugin-button");
    await user.click(addBtn);
    const sourceInput = await screen.findByLabelText("Plugin source");
    await waitFor(() => {
      expect(document.activeElement).toBe(sourceInput);
    });
    await user.type(sourceInput, "temp@marketplace");
    expect(consumeSettingsEscape()).toBe(true);
    await waitFor(() => {
      expect(screen.queryByLabelText("Plugin source")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByTestId("host-add-plugin-button"),
      );
    });

    await user.click(screen.getByTestId("host-add-plugin-button"));
    const freshInput = await screen.findByLabelText("Plugin source");
    expect(freshInput).toHaveProperty("value", "");
    await user.type(freshInput, "playwright@marketplace");
    await user.click(screen.getByRole("button", { name: "Install" }));

    await waitFor(() => {
      expect(screen.getByText("playwright")).toBeTruthy();
    });
    expect(pluginMutations).toHaveLength(1);

    // Toggle plugin enabled state -> setEnabled false.
    await user.click(screen.getByRole("switch", { name: "Disable figma" }));
    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Enable figma" })).toBeTruthy();
    });

    // Remove plugin with confirmation.
    await user.click(screen.getByRole("button", { name: "Remove figma" }));
    const confirm = await screen.findByRole("dialog");
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(screen.queryByText("figma")).toBeNull();
    });
    expect(pluginMutations).toHaveLength(3);

    // Viewer gates add, toggle, and remove controls.
    view.rerender(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit={false}
        providerId="claude-code"
        segment="plugins"
        focusKey={null}
        onSelect={() => undefined}
      />,
    );
    expect(screen.queryByRole("switch", { name: /playwright/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Remove playwright" }),
    ).toBeNull();

    // Read-only capability hides Add plugin, toggle, and Remove even for an editor.
    pluginsReadOnly = true;
    await harness.queryClient.invalidateQueries();
    view.rerender(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="claude-code"
        segment="plugins"
        focusKey={null}
        onSelect={() => undefined}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("host-add-plugin-button")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Remove playwright" }),
      ).toBeNull();
    });
  });

  it("P15: removes eligible live provider-folder skills via native confirmation while protecting shared-folder/plugin/conflict rows and preserving same-named shared skills", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    negotiateMethodsOn(localHostId, {
      "environment.status": { major: 1, minor: 0 },
      "providers.list": SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION.version,
      "providers.nativeMutate":
        SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION.version,
    });
    let liveSkills = [
      {
        name: "triage-bugs",
        description: "Provider folder copy",
        path: "/Users/dev/.claude/skills/triage-bugs",
        source: "provider" as const,
      },
      {
        name: "shared-disk-skill",
        description: "Shared .agents folder",
        path: "/Users/dev/.agents/skills/shared-disk-skill",
        source: "shared" as const,
      },
      {
        name: "plugin-provided",
        description: "From plugin",
        path: "/Users/dev/.claude/plugins/p/skills/plugin-provided",
        source: "plugin" as const,
      },
      {
        name: "conflict-skill",
        description: "Occupied link",
        path: "/Users/dev/.claude/skills/conflict-skill",
        source: "provider" as const,
        conflict: true,
      },
    ];
    const skillMutations: unknown[] = [];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => []),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
      "providers.list": (raw): ProvidersListResponse => {
        if (raw.native !== null && raw.native.kind === "skills") {
          return {
            providers: [],
            native: {
              ok: true as const,
              kind: "skills" as const,
              skills: liveSkills.map((skill, index) => ({
                ...skill,
                removalId: String(index + 1).repeat(64),
              })),
            },
          };
        }
        return {
          providers: [
            {
              ...providerState("claude-code", null),
              nativeCapabilities: {
                ...providerState("claude-code", null).nativeCapabilities,
                skills: {
                  actionScopes: {
                    list: ["global" as const],
                    add: ["global" as const],
                    create: ["global" as const],
                    import: ["global" as const],
                    remove: ["global" as const],
                  },
                },
              },
            },
          ],
          native: null,
        };
      },
      "providers.nativeMutate": (raw) => {
        skillMutations.push(raw);
        if (
          raw.mutation.kind === "skills" &&
          raw.mutation.mutation.action === "remove"
        ) {
          const targetPath = raw.mutation.mutation.path;
          liveSkills = liveSkills.filter((s) => s.path !== targetPath);
        }
        return {
          result: {
            ok: true as const,
            kind: "skills" as const,
            skills: liveSkills,
          },
        };
      },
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
    seedOverridesEndpoint(harness, () => []);
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
      jsonEnvironmentAnswer({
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
      }),
    );

    const user = userEvent.setup();
    const view = render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit={false}
        providerId="claude-code"
        segment="skills"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    // Viewer sees local folder row with local-only marker, zero Remove buttons.
    const viewerRow = await screen.findByTestId("host-local-skill-triage-bugs");
    expect(
      within(viewerRow).getByText("Claude Code on Mock Mac only"),
    ).toBeTruthy();
    expect(
      within(viewerRow).queryByRole("button", { name: "Remove triage-bugs" }),
    ).toBeNull();

    // Editor sees Remove ONLY on removable provider-folder row, never on shared-folder, plugin, or conflict rows.
    view.rerender(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="claude-code"
        segment="skills"
        focusKey={null}
        onSelect={() => undefined}
      />,
    );
    const removableRow = await screen.findByTestId(
      "host-local-skill-triage-bugs",
    );
    const removeBtn = await within(removableRow).findByRole("button", {
      name: "Remove triage-bugs",
    });
    expect(removeBtn).toBeTruthy();
    expect(
      within(
        screen.getByTestId("host-local-skill-shared-disk-skill"),
      ).queryByRole("button", { name: /Remove/ }),
    ).toBeNull();
    expect(
      within(
        screen.getByTestId("host-local-skill-plugin-provided"),
      ).queryByRole("button", { name: /Remove/ }),
    ).toBeNull();
    expect(
      within(screen.getByTestId("host-local-skill-conflict-skill")).queryByRole(
        "button",
        { name: /Remove/ },
      ),
    ).toBeNull();

    // Cancel confirmation sends nothing; Confirm deletes folder skill natively and leaves same-named shared skill card intact.
    await user.click(removeBtn);
    const cancelDialog = await screen.findByRole("dialog");
    expect(
      within(cancelDialog).getByText(
        /\/Users\/dev\/\.claude\/skills\/triage-bugs/,
      ),
    ).toBeTruthy();
    await user.click(
      within(cancelDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(skillMutations).toHaveLength(0);

    await user.click(
      within(screen.getByTestId("host-local-skill-triage-bugs")).getByRole(
        "button",
        { name: "Remove triage-bugs" },
      ),
    );
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Remove" }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("host-local-skill-triage-bugs")).toBeNull();
    });
    expect(skillMutations).toHaveLength(1);
    // Same-named shared environment skill card ("triage-bugs", skill-1) remains untouched!
    expect(screen.getByTestId("host-skill-card-skill-1")).toBeTruthy();
    expect(
      harness.cloudRequests.filter(
        (req) => req.method === "DELETE" && req.url.includes("host-overrides"),
      ),
    ).toHaveLength(0);
  });

  it("T03 review regression: waits for cold host-overrides before focusing CLI path and lands focusKey on skill_provider_toggle and model_provider_config rows once", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    useHostsPageStore.setState({
      tab: "overview",
      providerId: null,
      segment: null,
      focusKey: null,
      hostFilter: null,
      returnTo: null,
    });

    const items = [
      configurationItem({
        kind: "provider_enabled",
        key: "claude",
        value: { enabled: true },
        revision: 1,
      }),
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
      "providers.list": (): ProvidersListResponse => ({
        providers: [
          {
            ...providerState("claude-code", null),
            packId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/managed/claude",
                available: true,
                version: "1.0.24",
                versionPending: false,
              },
            ],
          },
          providerState("opencode", null),
        ],
        native: null,
      }),
      "providers.listModelProviders": () => ({
        result: { ok: true, providers: [] },
      }),
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();

    const baseSkillList = storeSkillList();
    const firstSkill = baseSkillList.skills[0];
    if (firstSkill.inUse === null) {
      throw new Error("Expected storeSkillList fixture with active inUse");
    }
    const firstInUse = firstSkill.inUse;
    const twoSkillList: SkillList = {
      ...baseSkillList,
      skills: [
        ...baseSkillList.skills,
        {
          ...firstSkill,
          skillId: "skill-2",
          inUse: {
            ...firstInUse,
            name: "deploy-checks",
            description: "Pre-deploy checks",
          },
          waiting: [],
        },
      ],
    };
    vi.spyOn(harness.auth, "skillsRequest").mockImplementation((route) =>
      Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify(route === "list" ? twoSkillList : { skills: [] }),
      }),
    );

    const overrides: HostOverrideRow[] = [
      overrideRow({
        hostId: localHostId,
        kind: "cli_path",
        key: "claude",
        value: {
          selection: "custom",
          path: "/custom/claude",
          customPaths: ["/custom/claude"],
        },
        revision: "1",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "skill_provider_toggle",
        key: "claude:store:skill-2",
        value: { enabled: false },
        revision: "2",
      }),
      overrideRow({
        hostId: localHostId,
        kind: "model_provider_config",
        key: "opencode:deepseek",
        value: { hidden: true },
        revision: "3",
      }),
    ];

    const heldColdOverrides =
      createDeferredAnswer<EnvironmentTransportAnswer>();
    let coldOverridesRequested = false;
    let heldWarmOverrides = createDeferredAnswer<EnvironmentTransportAnswer>();
    let warmOverridesRequested = false;
    let overridesMode:
      | "cold_deferred"
      | "populated"
      | "empty"
      | "warm_deferred" = "cold_deferred";
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => {
        if (overridesMode === "cold_deferred") {
          coldOverridesRequested = true;
          return heldColdOverrides.promise;
        }
        if (overridesMode === "warm_deferred") {
          warmOverridesRequested = true;
          return heldWarmOverrides.promise;
        }
        if (overridesMode === "empty") {
          return jsonEnvironmentAnswer({ overrides: [] });
        }
        return jsonEnvironmentAnswer({ overrides });
      },
    );
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
      jsonEnvironmentAnswer({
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
      }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () =>
        jsonEnvironmentAnswer({
          modelProviderKeys: [
            { harnessId: "opencode", modelProviderId: "openai", state: "live" },
            {
              harnessId: "opencode",
              modelProviderId: "deepseek",
              state: "live",
            },
          ],
        }),
    );

    const summaryEntries =
      hostOverrideSummaryOf(
        [
          {
            hostId: localHostId,
            overrideRevision: "3",
            entries: [
              { kind: "cli_path", key: "claude", effectiveEnvOs: null },
              {
                kind: "skill_provider_toggle",
                key: "claude:store:skill-2",
                effectiveEnvOs: null,
              },
              {
                kind: "model_provider_config",
                key: "opencode:deepseek",
                effectiveEnvOs: null,
              },
            ],
          },
        ],
        {
          connectorName: () => null,
          skillName: (id) => (id === "skill-2" ? "deploy-checks" : id),
        },
      )[0]?.entries ?? [];

    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");

    function ColdOverviewAndProvidersHarness() {
      const tab = useHostsPageStore((s) => s.tab);
      const providerId = useHostsPageStore((s) => s.providerId);
      const segment = useHostsPageStore((s) => s.segment);
      const focusKey = useHostsPageStore((s) => s.focusKey);
      const selectProvider = useHostsPageStore((s) => s.selectProvider);
      return (
        <div>
          <HostOverviewMainTab
            nameRow={null}
            scope={minimalHostScope(localHostId, "Local Mac")}
            hostId={localHostId}
            hostName="Local Mac"
            hostHealthState="online"
            usable
            connecting={false}
            shownFromRow
            hasPageContext
            canEdit
            environmentId="env-a"
            environmentName="Acme"
            isTeamEnvironment
            isLocalSettingsHost={false}
            overrideEntries={summaryEntries}
            retryInventory={null}
            answerCard={null}
            updateRow={null}
            autoUpdate={null}
            versions={null}
            inFlight={false}
            versionFallback={null}
            sandbox={null}
            inventoryBinding={null}
            about={null}
            installInfoDegrade={null}
            record={null}
            recordLoading={false}
            recordReadFailed={false}
            service={null}
            showPackageManagerHint={false}
          />
          {tab === "providers" ? (
            <HostProvidersTab
              environmentId="env-a"
              hostId={localHostId}
              canEdit
              providerId={providerId}
              segment={segment}
              focusKey={focusKey}
              onSelect={(nextP, nextS) => selectProvider(nextP, nextS)}
            />
          ) : null}
        </div>
      );
    }

    const user = userEvent.setup();
    render(<ColdOverviewAndProvidersHarness />, {
      wrapper: harness.Wrapper,
    });

    // 1. Click Claude Code · CLI path FIRST while host-overrides is still cold/deferred.
    await user.click(
      screen.getByRole("button", { name: /Claude Code · CLI path/ }),
    );
    const managedRadio = await screen.findByLabelText(
      "Managed Claude Code CLI",
    );
    expect(document.activeElement).not.toBe(managedRadio);

    await waitFor(() => {
      expect(coldOverridesRequested).toBe(true);
    });
    overridesMode = "populated";
    heldColdOverrides.resolve(jsonEnvironmentAnswer({ overrides }));

    const customRadio = await screen.findByLabelText("Use /custom/claude");
    await waitFor(() => {
      expect(document.activeElement).toBe(customRadio);
    });

    const addCustomBtn = screen.getByRole("button", {
      name: "Add custom path",
    });
    await user.click(addCustomBtn);
    const customPathInput = screen.getByLabelText("Custom path");
    expect(document.activeElement).toBe(customPathInput);
    await harness.queryClient.invalidateQueries();
    await flushQueryUpdates();
    expect(document.activeElement).toBe(screen.getByLabelText("Custom path"));

    // 2. Click offscreen skill_provider_toggle difference -> scrolls & focuses deploy-checks switch once.
    scrollSpy.mockClear();
    await user.click(
      screen.getByRole("button", { name: /Claude Code · deploy-checks/ }),
    );
    const deployChecksSwitch = await screen.findByRole("switch", {
      name: "deploy-checks for Claude Code on Mock Mac",
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(deployChecksSwitch);
    });
    expect(scrollSpy).toHaveBeenCalled();

    const addSkillBtn = screen.getByTestId("host-add-skill-button");
    addSkillBtn.focus();
    expect(document.activeElement).toBe(addSkillBtn);
    await harness.queryClient.invalidateQueries();
    await flushQueryUpdates();
    expect(document.activeElement).toBe(addSkillBtn);

    // Native discovery has already found DeepSeek, but the shared key list
    // must answer before the editable switch can receive the Overview focus.
    const { modelProvidersQueryKeys } =
      await import("@/lib/query-keys/model-providers-query-keys");
    harness.queryClient.setQueryData(
      modelProvidersQueryKeys.list(localHostId, "opencode"),
      {
        result: {
          ok: true,
          providers: [
            {
              id: "deepseek",
              name: "DeepSeek",
              source: "api",
              hasStoredCredential: true,
              canDisconnect: true,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "local_native",
            },
          ],
        },
      },
    );
    const keysPath = "GET /api/v3/environments/env-a/model-provider-keys";
    const sharedKeys = harness.cloudResponses.get(keysPath);
    if (sharedKeys === undefined) throw new Error("Missing shared key fixture");
    const heldKeys = createDeferredAnswer<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(keysPath, () => heldKeys.promise);
    scrollSpy.mockClear();
    await user.click(
      screen.getByRole("button", { name: /OpenCode · deepseek/ }),
    );
    const deepseekSwitch = await screen.findByRole("switch", {
      name: "Show DeepSeek in Traycer",
    });
    const keysQuery = hostOverrideQueryKeys.modelProviderKeys(
      "env-a",
      TEAM_TEST_VIEWER,
    );
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(keysQuery)?.fetchStatus).toBe(
        "fetching",
      );
    });
    expect(deepseekSwitch).toHaveProperty("disabled", true);
    expect(document.activeElement).not.toBe(deepseekSwitch.closest("li"));
    heldKeys.resolve(jsonEnvironmentAnswer({ modelProviderKeys: [] }));
    await waitFor(() => {
      expect(deepseekSwitch).toHaveProperty("disabled", false);
      expect(document.activeElement).toBe(deepseekSwitch);
    });
    expect(scrollSpy).toHaveBeenCalled();

    const searchInput = screen.getByTestId("model-providers-search-input");
    await user.click(searchInput);
    expect(document.activeElement).toBe(searchInput);
    harness.cloudResponses.set(keysPath, sharedKeys);
    await harness.queryClient.invalidateQueries();
    await flushQueryUpdates();
    expect(
      screen.getByRole("switch", { name: "Show DeepSeek in Traycer" }),
    ).toHaveProperty("disabled", false);
    expect(document.activeElement).toBe(searchInput);

    // 4. Warm invalidated [] on return from Overview: seed [] in cache, unmount Providers tab, invalidate inactive host query, then click CLI path with refetch deferred.
    overridesMode = "empty";
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    useHostsPageStore.setState({ tab: "overview", focusKey: null });
    await waitFor(() => {
      expect(screen.queryByTestId("host-providers-tab")).toBeNull();
    });

    heldWarmOverrides = createDeferredAnswer<EnvironmentTransportAnswer>();
    warmOverridesRequested = false;
    overridesMode = "warm_deferred";
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });

    await user.click(
      screen.getByRole("button", { name: /Claude Code · CLI path/ }),
    );
    const warmManagedRadio = await screen.findByLabelText(
      "Managed Claude Code CLI",
    );
    await waitFor(() => {
      expect(warmOverridesRequested).toBe(true);
    });
    expect(document.activeElement).not.toBe(warmManagedRadio);

    overridesMode = "populated";
    heldWarmOverrides.resolve(jsonEnvironmentAnswer({ overrides }));

    const warmCustomRadio = await screen.findByLabelText("Use /custom/claude");
    await waitFor(() => {
      expect(document.activeElement).toBe(warmCustomRadio);
    });

    await user.click(
      screen.getByRole("button", {
        name: "Add custom path",
      }),
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Custom path"));
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await flushQueryUpdates();
    expect(document.activeElement).toBe(screen.getByLabelText("Custom path"));
  });

  it("P15 review regression: respects Antigravity readOnly skills list and drops or refuses open Remove confirmation on account switch or readOnly refresh with zero writes", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    negotiateMethodsOn(localHostId, {
      "providers.list": SKILL_REMOVAL_LIST_REQUIRED_HOST_VERSION.version,
      "providers.nativeMutate":
        SKILL_REMOVAL_MUTATE_REQUIRED_HOST_VERSION.version,
    });

    const agyProfileA = teamProviderProfile({
      profileId: "agy-a",
      label: "Work Agy A",
      authStatus: "authenticated",
      personNotice: null,
      apiKeyConfigured: false,
    });
    const agyProfileB = teamProviderProfile({
      profileId: "agy-b",
      label: "Work Agy B",
      authStatus: "authenticated",
      personNotice: null,
      apiKeyConfigured: false,
    });

    let activeProfiles = [agyProfileA];
    let listReadOnly = true;
    const skillMutations: unknown[] = [];
    const folderSkill = {
      name: "agy-local-helper",
      removalId: "a".repeat(64),
      description: "Antigravity folder skill",
      path: "/Users/dev/.gemini/antigravity/skills/agy-local-helper/SKILL.md",
      source: "provider" as const,
    };

    const items = [
      configurationItem({
        kind: "provider_enabled",
        key: "antigravity",
        value: { enabled: true },
        revision: 1,
      }),
    ];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
      "providers.list": (raw): ProvidersListResponse => {
        if (raw.native !== null && raw.native.kind === "skills") {
          return {
            providers: [],
            native: {
              ok: true as const,
              kind: "skills" as const,
              skills: [folderSkill],
              readOnly: listReadOnly,
            },
          };
        }
        return {
          providers: [
            {
              ...providerState("antigravity", null),
              profiles: activeProfiles,
              nativeCapabilities: {
                ...providerState("antigravity", null).nativeCapabilities,
                skills: {
                  actionScopes: {
                    list: ["global" as const],
                    add: ["global" as const],
                    create: ["global" as const],
                    import: ["global" as const],
                    remove: ["global" as const],
                  },
                },
              },
            },
          ],
          native: null,
        };
      },
      "providers.nativeMutate": (raw) => {
        skillMutations.push(raw);
        return {
          result: {
            ok: true as const,
            kind: "skills" as const,
            skills: [],
          },
        };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    vi.spyOn(harness.auth, "skillsRequest").mockResolvedValue({
      kind: "answered",
      status: 200,
      text: JSON.stringify({
        reviewer: false,
        newSkillsFrozen: false,
        skills: [],
      }),
    });
    seedOverridesEndpoint(harness, () => []);
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
      jsonEnvironmentAnswer({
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
      }),
    );

    const user = userEvent.setup();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="antigravity"
        segment="skills"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    // 1. Server-runtime readOnly Antigravity account lists the folder skill with NO Remove button.
    const readOnlyRow = await screen.findByTestId(
      "host-local-skill-agy-local-helper",
    );
    expect(
      within(readOnlyRow).queryByRole("button", {
        name: "Remove agy-local-helper",
      }),
    ).toBeNull();

    // 2. Writable account agy-a offers Remove; refreshing providers.list so default resolves to agy-b closes agy-a's confirmation with 0 writes.
    listReadOnly = false;
    await harness.queryClient.invalidateQueries();
    const removeOnA = await screen.findByRole("button", {
      name: "Remove agy-local-helper",
    });
    await user.click(removeOnA);
    expect(await screen.findByRole("dialog")).toBeTruthy();

    activeProfiles = [agyProfileB];
    await harness.queryClient.invalidateQueries();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(skillMutations).toHaveLength(0);

    // 3. Opening Remove on agy-b and refreshing its skills list to readOnly: true before confirming refuses with 0 writes.
    const removeOnB = await screen.findByRole("button", {
      name: "Remove agy-local-helper",
    });
    await user.click(removeOnB);
    const dialogOnB = await screen.findByRole("dialog");

    listReadOnly = true;
    await harness.queryClient.invalidateQueries();
    await waitFor(() => {
      expect(
        within(
          screen.getByTestId("host-local-skill-agy-local-helper"),
        ).queryByRole("button", { name: "Remove agy-local-helper" }),
      ).toBeNull();
    });
    await user.click(within(dialogOnB).getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain(
        "legacy Antigravity server runtime",
      );
    });
    expect(skillMutations).toHaveLength(0);
  });

  it("P10 review regression: gates native model-provider Remove on authoritative shared-key metadata across delayed overlap and cloud read errors", async () => {
    const localHostId = mockLocalHostEntry.hostId;
    const authCalls: unknown[] = [];
    const items = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => items),
      "environment.host.list": () => ({
        hosts: [
          {
            ...reachableHost,
            hostId: localHostId,
            hostLabel: "Local Mac",
          },
        ],
      }),
      "providers.list": (): ProvidersListResponse => ({
        providers: [
          {
            ...providerState("opencode", null),
            nativeCapabilities: {
              ...providerState("opencode", null).nativeCapabilities,
              modelProviders: {
                actions: ["connect", "oauth", "disconnect"],
              },
            },
          },
        ],
        native: null,
      }),
      "providers.listModelProviders": () => ({
        result: {
          ok: true,
          providers: [
            {
              id: "openai",
              name: "OpenAI",
              source: "api" as const,
              hasStoredCredential: true,
              canDisconnect: true,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "local_native" as const,
            },
            {
              id: "deepseek",
              name: "DeepSeek",
              source: "api" as const,
              hasStoredCredential: true,
              canDisconnect: true,
              connected: true,
              methods: [],
              configDeclaredCustom: false,
              custom: null,
              origin: "local_native" as const,
            },
          ],
        },
      }),
      "providers.modelProviderAuth": (raw) => {
        authCalls.push(raw);
        return { result: { kind: "done" as const } };
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    seedOverridesEndpoint(harness, () => []);
    harness.cloudResponses.set("GET /api/v3/environments/env-a/hosts", () =>
      jsonEnvironmentAnswer({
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
      }),
    );

    const heldColdKeys = createDeferredAnswer<EnvironmentTransportAnswer>();
    let coldKeysRequested = false;
    const heldWarmEmptyKeys =
      createDeferredAnswer<EnvironmentTransportAnswer>();
    let warmEmptyKeysRequested = false;
    let keysMode:
      | "cold_deferred"
      | "empty"
      | "warm_deferred_empty"
      | "overlap"
      | "error" = "cold_deferred";
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => {
        if (keysMode === "error") {
          return {
            status: 500,
            text: JSON.stringify({
              error: { code: "INTERNAL", message: "authn down" },
            }),
          };
        }
        if (keysMode === "empty") {
          return jsonEnvironmentAnswer({ modelProviderKeys: [] });
        }
        if (keysMode === "overlap") {
          return jsonEnvironmentAnswer({
            modelProviderKeys: [
              {
                harnessId: "opencode",
                modelProviderId: "openai",
                state: "live",
              },
            ],
          });
        }
        if (keysMode === "warm_deferred_empty") {
          warmEmptyKeysRequested = true;
          return heldWarmEmptyKeys.promise;
        }
        coldKeysRequested = true;
        return heldColdKeys.promise;
      },
    );

    const user = userEvent.setup();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId={localHostId}
        canEdit
        providerId="opencode"
        segment="model-providers"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    // 1. While shared model-provider-keys is still cold/pending, NO native Remove is offered even though native list already arrived.
    expect(await screen.findByText("openai · API key")).toBeTruthy();
    expect(screen.getByText("deepseek · API key")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();

    // 2. Warm [] settles: both OpenAI and DeepSeek are confirmed native-only and offer Remove.
    await waitFor(() => {
      expect(coldKeysRequested).toBe(true);
    });
    keysMode = "empty";
    heldColdKeys.resolve(jsonEnvironmentAnswer({ modelProviderKeys: [] }));

    const removeOpenAi = await screen.findByRole("button", {
      name: "Remove OpenAI",
    });
    expect(
      screen.getByRole("button", { name: "Remove DeepSeek" }),
    ).toBeTruthy();

    // 3a. Open Remove OpenAI, then invalidate environment shared keys with refresh held pending -> confirm dispatch & display both block with 0 auth RPCs.
    await user.click(removeOpenAi);
    const warmPendingDialog = await screen.findByRole("dialog");
    const warmPendingConfirm = within(warmPendingDialog).getByRole("button", {
      name: "Remove",
    });

    keysMode = "warm_deferred_empty";
    void harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    fireEvent.click(warmPendingConfirm);
    expect(authCalls).toHaveLength(0);

    await waitFor(() => {
      expect(warmEmptyKeysRequested).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    });
    expect(authCalls).toHaveLength(0);

    keysMode = "empty";
    heldWarmEmptyKeys.resolve(jsonEnvironmentAnswer({ modelProviderKeys: [] }));
    const removeOpenAiAgain = await screen.findByRole("button", {
      name: "Remove OpenAI",
    });

    // 3b. Open Remove OpenAI, hold TanStack observer notifications, invalidate and let overlapping opencode/openai finish BEFORE clicking the still-rendered Confirm -> 0 auth RPCs.
    await user.click(removeOpenAiAgain);
    const fastDialog = await screen.findByRole("dialog");
    const fastConfirmButton = within(fastDialog).getByRole("button", {
      name: "Remove",
    });

    await holdingNotifications(async () => {
      keysMode = "overlap";
      await harness.queryClient.invalidateQueries({
        queryKey: hostOverrideQueryKeys.environment("env-a"),
      });
      fireEvent.click(fastConfirmButton);
    });
    expect(authCalls).toHaveLength(0);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Remove OpenAI" }),
      ).toBeNull();
    });
    const removeDeepSeek = await screen.findByRole("button", {
      name: "Remove DeepSeek",
    });
    expect(removeDeepSeek).toBeTruthy();
    expect(authCalls).toHaveLength(0);

    // 4. Open Remove DeepSeek confirmation, then fail shared model-provider-keys on refresh -> confirmation closes and Remove is withheld on error with 0 auth RPCs.
    await user.click(removeDeepSeek);
    expect(await screen.findByRole("dialog")).toBeTruthy();

    keysMode = "error";
    await harness.queryClient.invalidateQueries();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    });
    expect(authCalls).toHaveLength(0);
  });

  it("resets only the owning provider_options group, deletes when empty, resets paired Claude launch fields together, and surfaces reset conflict/unbound/rejection feedback", async () => {
    const envItems: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_options",
        key: "claude",
        value: {
          nativeSubagents: false,
          nativeMemory: true,
          claudeArtifacts: true,
          claudeAgentLaunchNativeMemory: true,
          claudeAgentLaunchLeanSkills: false,
          claudeSessionNameTemplate: "env-{id}",
          catalogProbeTimeoutSeconds: 60,
        },
        revision: 3,
      }),
    ];
    let currentOverrides: readonly HostOverrideRow[] = [
      overrideRow({
        hostId: "host-offline",
        kind: "provider_options",
        key: "claude",
        value: {
          nativeMemory: false,
          catalogProbeTimeoutSeconds: 120,
        },
        revision: "5",
      }),
    ];
    const putBodies: Array<{
      readonly key: string;
      readonly revision: string | null;
      readonly value: unknown;
    }> = [];
    const deleteBodies: Array<{
      readonly key: string;
      readonly revision: string;
    }> = [];
    let deleteMode: "ok" | "conflict" | "unbound" | "reject" = "ok";
    let revisionCounter = 5;

    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...providerHandlers(() => envItems),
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
      "providers.list": () => {
        throw new Error("offline host must not be dialed");
      },
    });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      () => jsonEnvironmentAnswer({ overrides: currentOverrides }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/host-overrides/host-offline/provider_options",
      (req) => {
        const parsed = z
          .object({
            key: z.string(),
            revision: z.string().nullable(),
            value: z.json(),
          })
          .parse(req.body);
        putBodies.push(parsed);
        revisionCounter += 1;
        const saved = overrideRow({
          hostId: "host-offline",
          kind: "provider_options",
          key: parsed.key,
          value: parsed.value,
          revision: String(revisionCounter),
        });
        currentOverrides = [saved];
        return jsonEnvironmentAnswer({ override: saved });
      },
    );
    harness.cloudResponses.set(
      "DELETE /api/v3/environments/env-a/host-overrides/host-offline/provider_options",
      (req) => {
        const parsed = z
          .object({ key: z.string(), revision: z.string() })
          .parse(req.body);
        deleteBodies.push(parsed);
        if (deleteMode === "conflict") {
          return {
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          };
        }
        if (deleteMode === "unbound") {
          return {
            status: 409,
            text: JSON.stringify({ code: "host_not_bound" }),
          };
        }
        if (deleteMode === "reject") {
          return Promise.reject(new Error("ECONNRESET"));
        }
        currentOverrides = [];
        return jsonEnvironmentAnswer({});
      },
    );

    const user = userEvent.setup();
    render(
      <HostProvidersTab
        environmentId="env-a"
        hostId="host-offline"
        canEdit
        providerId="claude-code"
        segment="cli"
        focusKey={null}
        onSelect={() => undefined}
      />,
      { wrapper: harness.Wrapper },
    );

    const optionsPanel = await screen.findByTestId("cloud-provider-options");
    await waitFor(() => {
      expect(
        screen
          .getByTestId("cloud-provider-native-memory-switch")
          .getAttribute("aria-checked"),
      ).toBe("false");
    });

    const memoryFrame = screen.getByTestId(
      "cloud-provider-native-memory-group",
    ).parentElement;
    const modelListFrame = screen.getByTestId(
      "cloud-provider-model-list-group",
    ).parentElement;
    const subagentsFrame = screen.getByTestId(
      "cloud-provider-native-subagents-group",
    ).parentElement;
    if (
      memoryFrame === null ||
      modelListFrame === null ||
      subagentsFrame === null
    ) {
      throw new Error("expected OptionGroupFrame wrappers");
    }
    expect(
      within(subagentsFrame).queryByRole("button", {
        name: "Use Acme's value",
      }),
    ).toBeNull();

    // 1. Reset memory -> PUT remaining catalogProbeTimeoutSeconds: 120 only (never env-only fields from effective), 0 DELETEs.
    await user.click(
      within(memoryFrame).getByRole("button", { name: "Use Acme's value" }),
    );
    await waitFor(() => {
      expect(putBodies).toHaveLength(1);
      expect(
        screen
          .getByTestId("cloud-provider-native-memory-switch")
          .getAttribute("aria-checked"),
      ).toBe("true");
    });
    expect(deleteBodies).toHaveLength(0);
    expect(putBodies[0]).toEqual({
      key: "claude",
      revision: "5",
      value: { catalogProbeTimeoutSeconds: 120 },
    });
    expect(
      within(memoryFrame).queryByRole("button", { name: "Use Acme's value" }),
    ).toBeNull();
    expect(
      within(modelListFrame)
        .getByRole("button", { name: "120 s" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    // 2. Reset last remaining override (timeout) -> DELETE at revision 6, plus conflict/unbound/rejection feedback first.
    deleteMode = "conflict";
    await user.click(
      within(modelListFrame).getByRole("button", { name: "Use Acme's value" }),
    );
    expect(
      await within(optionsPanel).findByText(
        "Changed by another member a moment ago",
      ),
    ).toBeTruthy();

    deleteMode = "unbound";
    await user.click(
      within(modelListFrame).getByRole("button", { name: "Use Acme's value" }),
    );
    expect(
      await within(optionsPanel).findByText("Couldn't save this host's value."),
    ).toBeTruthy();

    deleteMode = "reject";
    await user.click(
      within(modelListFrame).getByRole("button", { name: "Use Acme's value" }),
    );
    expect(
      await within(optionsPanel).findByText("Couldn't save this host's value."),
    ).toBeTruthy();

    deleteMode = "ok";
    await user.click(
      within(modelListFrame).getByRole("button", { name: "Use Acme's value" }),
    );
    await waitFor(() => {
      expect(deleteBodies).toHaveLength(4);
      expect(
        within(modelListFrame).queryByRole("button", {
          name: "Use Acme's value",
        }),
      ).toBeNull();
    });
    expect(deleteBodies.at(-1)).toEqual({ key: "claude", revision: "6" });
    expect(putBodies).toHaveLength(1);
    expect(within(optionsPanel).queryByRole("status")).toBeNull();

    // 3. Paired launch fields: resetting Agents started by another agent removes BOTH launch fields while preserving claudeArtifacts, and DELETEs when only the pair remains.
    currentOverrides = [
      overrideRow({
        hostId: "host-offline",
        kind: "provider_options",
        key: "claude",
        value: {
          claudeArtifacts: false,
          claudeAgentLaunchNativeMemory: false,
          claudeAgentLaunchLeanSkills: true,
        },
        revision: "10",
      }),
    ];
    revisionCounter = 10;
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    const launchFrame = screen.getByTestId(
      "cloud-claude-agent-launch-group",
    ).parentElement;
    const artifactsFrame = screen.getByTestId(
      "cloud-claude-artifacts-group",
    ).parentElement;
    if (launchFrame === null || artifactsFrame === null) {
      throw new Error("expected Claude OptionGroupFrame wrappers");
    }
    const resetLaunch = await within(launchFrame).findByRole("button", {
      name: "Use Acme's value",
    });
    await user.click(resetLaunch);
    await waitFor(() => {
      expect(putBodies).toHaveLength(2);
      expect(
        within(launchFrame).queryByRole("button", { name: "Use Acme's value" }),
      ).toBeNull();
    });
    expect(putBodies[1]).toEqual({
      key: "claude",
      revision: "10",
      value: { claudeArtifacts: false },
    });
    expect(
      within(artifactsFrame).getByRole("button", { name: "Use Acme's value" }),
    ).toBeTruthy();

    // Now seed ONLY the paired launch fields -> resetting them sends DELETE.
    currentOverrides = [
      overrideRow({
        hostId: "host-offline",
        kind: "provider_options",
        key: "claude",
        value: {
          claudeAgentLaunchNativeMemory: false,
          claudeAgentLaunchLeanSkills: true,
        },
        revision: "12",
      }),
    ];
    await harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await user.click(
      await within(launchFrame).findByRole("button", {
        name: "Use Acme's value",
      }),
    );
    await waitFor(() => {
      expect(deleteBodies).toHaveLength(5);
      expect(
        within(launchFrame).queryByRole("button", { name: "Use Acme's value" }),
      ).toBeNull();
    });
    expect(deleteBodies.at(-1)).toEqual({ key: "claude", revision: "12" });
  });
});
