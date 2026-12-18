import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  MoveCloudEnvironmentSnapshot,
  MoveDirection,
  MoveStoredTeamSource,
} from "@traycer/protocol/environment/move-plan";
import type { HostEffectiveSettingsSnapshot } from "@traycer/protocol/host/environment/effective-settings-contracts";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { emptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  openMoveDialog,
  useOnePlanMoveStore,
  type OpenMoveDialogArgs,
} from "@/stores/settings/one-plan-move-store";
import { type HostPageTarget } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  createFakeEnvironmentCloudAuth,
  createFakeEnvironmentCloudTransport,
  createFakeRunnerHost,
  jsonEnvironmentAnswer,
} from "../../../../../../__tests__/create-fake-runner-host";
import {
  buildServerMovePlanResponse,
  fullHostManifest,
  makeCloudSnapshot,
  makeEffectiveSnapshot,
  makeEnvironmentDescriptor,
  makeRegisteredHostItem,
  personalDescriptor,
  TEST_ACCEPTANCE_ID,
  TEST_HOST_ID,
  TEST_HOST_NAME,
  TEST_PERSONAL_ENV_ID,
  TEST_TEAM_A_ENV_ID,
  TEST_TEAM_A_ID,
  TEST_TEAM_B_ENV_ID,
  TEST_TEAM_B_ID,
  TEST_USER_ID,
} from "./one-plan-move-test-fixtures";

const boundary = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    auth: unknown;
    localHostId: string | null;
    registeredHosts: HostListItem[];
    scope: HostScope | null;
    openedHostTargets: HostPageTarget[];
  } => ({
    client: null,
    auth: null,
    localHostId: null,
    registeredHosts: [],
    scope: null,
    openedHostTargets: [],
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: boundary.auth,
    directory: {
      ...emptyHostDirectory(),
      getLocalHostId: () => boundary.localHostId,
    },
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => boundary.client,
  useHostDirectoryEntryForHostId: () => ({
    ...hostEntryFixture(TEST_HOST_ID),
    label: TEST_HOST_NAME,
    version: "1.6.0",
  }),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEST_USER_ID,
}));

vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: { hosts: boundary.registeredHosts },
  }),
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    useNamedHostScope: () => boundary.scope ?? hostScopeFixture({}),
  }),
);

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/hosts-page-store")>();
  return {
    ...actual,
    openHostPage: (target: HostPageTarget) => {
      boundary.openedHostTargets.push(target);
      actual.openHostPage(target);
    },
  };
});

vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: vi.fn(),
}));

interface MountedRoutesHarness {
  readonly acceptances: ReadonlyArray<Record<string, unknown>>;
  readonly messengerCalls: () => ReadonlyArray<{
    readonly method: string;
    readonly params: unknown;
  }>;
}

function mountRoutesDialog(input: {
  readonly snapshot: HostEffectiveSettingsSnapshot | null;
  readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
  readonly storedSourceTeamSnapshot: MoveStoredTeamSource | null;
  readonly environments: readonly EnvironmentDescriptorV11[];
  readonly registeredOwner: HostListItem["owner"];
  readonly online: boolean;
  /** True when this session already recorded the host's method manifest. */
  readonly handshook: boolean;
  readonly activeTurns: number;
}): MountedRoutesHarness {
  const acceptances: Array<Record<string, unknown>> = [];
  let planIndex = 0;

  const handlers: MockHandlerMap<HostRpcRegistry> = input.handshook
    ? {
        "host.effectiveSettings.read": () => {
          if (input.snapshot === null) {
            throw new Error("Unexpected snapshot read while offline");
          }
          return input.snapshot;
        },
        "environment.previewLocalFacts": () => ({
          activeTurns: input.activeTurns,
          terminals: 0,
        }),
        "environment.move.stopPreview": () => ({
          managed: [],
          needsChoice: [],
          personalProfiles: [],
        }),
        "providers.list": () => ({
          providers: [],
          native: null,
          removedProfiles: [],
        }),
        "environment.move.execute": (request) => ({
          outcome: "completed",
          newEnvironmentId: request.targetEnvironmentId,
          newSharingGeneration: 3,
          profileResults: [],
        }),
      }
    : {};

  const { client, messenger } = buildEnvironmentClient({
    hostId: TEST_HOST_ID,
    handlers,
  });
  boundary.client = input.handshook ? client : null;
  boundary.localHostId = TEST_HOST_ID;
  boundary.registeredHosts = [
    makeRegisteredHostItem({
      hostId: TEST_HOST_ID,
      displayName: TEST_HOST_NAME,
      owner: input.registeredOwner,
      connectivity: input.online ? "connectable" : "offline",
    }),
  ];
  boundary.scope = input.online
    ? hostScopeFixture({
        status: "ready",
        host: hostScopeOptionFixture({
          hostId: TEST_HOST_ID,
          name: TEST_HOST_NAME,
        }),
      })
    : hostScopeFixture({
        status: "unreachable",
        host: hostScopeOptionFixture({
          hostId: TEST_HOST_ID,
          name: TEST_HOST_NAME,
          connectable: false,
        }),
      });

  if (input.handshook) {
    recordNegotiatedHostManifest(TEST_HOST_ID, fullHostManifest());
  }

  boundary.auth = createFakeEnvironmentCloudAuth({
    listEnvironments: () =>
      Promise.resolve({
        kind: "ok" as const,
        list: { environments: [...input.environments] },
      }),
    transport: createFakeEnvironmentCloudTransport({
      environments: () => input.environments,
      onRequest: (request) => {
        const pathname = new URL(request.url).pathname;
        if (pathname.endsWith("/move-plan")) {
          const body = request.body as {
            readonly direction: MoveDirection;
            readonly sourceSnapshot: HostEffectiveSettingsSnapshot | null;
            readonly isThisHost: boolean;
          };
          const sourceEnv =
            input.registeredOwner?.kind === "team"
              ? input.environments.find(
                  (env) =>
                    env.kind === "team" &&
                    env.ownerId === input.registeredOwner?.id,
                )
              : undefined;
          planIndex += 1;
          const built = buildServerMovePlanResponse({
            planIndex,
            hostId: TEST_HOST_ID,
            hostName: TEST_HOST_NAME,
            sourceHostOs: "macos",
            direction: body.direction,
            sourceEnvironmentId:
              body.sourceSnapshot?.environmentId ??
              sourceEnv?.environmentId ??
              null,
            sourceEnvironmentLabel: sourceEnv?.label ?? null,
            sourceTeamId:
              body.sourceSnapshot?.teamId ??
              (input.registeredOwner?.kind === "team"
                ? input.registeredOwner.id
                : null),
            sourceSnapshot: body.sourceSnapshot,
            destSnapshot: input.destSnapshot,
            storedSourceTeamSnapshot: input.storedSourceTeamSnapshot,
            isThisHost: body.isThisHost,
            sourceOnline: input.online,
          });
          return jsonEnvironmentAnswer(built.response);
        }
        if (pathname.endsWith("/move-acceptances")) {
          const body = request.body as Record<string, unknown>;
          acceptances.push(body);
          return {
            status: 201,
            text: JSON.stringify({
              acceptanceId: TEST_ACCEPTANCE_ID,
              expiresAt: "2026-12-18T00:10:00.000Z",
              planHash: body.expectedPlanHash,
              requiresExecutableWrite: false,
              commit:
                body.commitNow === true
                  ? {
                      acceptanceId: TEST_ACCEPTANCE_ID,
                      direction: body.direction,
                      environmentId: TEST_TEAM_A_ENV_ID,
                      targetEnvironmentId: null,
                      teamId: TEST_TEAM_A_ID,
                      sharingGeneration: 3,
                      destRevision: null,
                      overrideRevision: "2",
                      credentialHandoff: null,
                      profileMode: null,
                      hostOperations: [],
                    }
                  : null,
            }),
          };
        }
        return null;
      },
    }),
  });

  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: TEST_USER_ID, username: TEST_USER_ID },
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={queryClient}>
        <OnePlanMoveDialog />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  return {
    acceptances,
    messengerCalls: () => messenger.calls,
  };
}

function openFor(args: OpenMoveDialogArgs): void {
  act(() => {
    openMoveDialog(args);
  });
}

beforeEach(() => {
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  boundary.openedHostTargets = [];
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  boundary.client = null;
  boundary.auth = null;
  boundary.localHostId = null;
  boundary.registeredHosts = [];
  boundary.scope = null;
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<OnePlanMoveDialog /> routes and prototype copy", () => {
  it("renders local_to_personal first move copy, stays, moves, and never Shell · null", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnabled: {
          claude: true,
          codex: true,
          antigravity: true,
          cursor: true,
        },
        providerAccounts: [
          {
            harnessId: "claude",
            label: "alice@example.com",
            profileId: "prof-1",
            shared: false,
          },
        ],
        cliSelections: {
          claude: { selection: "bundled", path: null, pinnedVersion: "1.5.0" },
        },
        autoJudge: { claude: "provider" },
        providerOptions: { claude: { nativeMemory: true } },
        variables: { API_BASE: "https://api.example" },
        providerEnvOverrides: { claude: { CLAUDE_FLAG: "1" } },
        shell: { path: "/bin/zsh", args: ["-l"] },
        mcpServers: [
          {
            scope: "environment",
            name: "docs",
            transport: "http",
            url: "https://docs.example",
            enabledByHarness: { claude: true, codex: true },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "local-mcp",
            transport: "stdio",
            command: "local-mcp",
            args: [],
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "local-mcp",
            transport: "stdio",
            command: "local-mcp",
            enabled: false,
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "disabled-mcp",
            transport: "stdio",
            command: "disabled-mcp",
            args: [],
            enabled: false,
          },
        ],
        skills: [
          {
            scope: "environment",
            skillKey: "git-review",
            name: "git-review",
            enabledByHarness: { claude: true },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "local-skill",
            enabled: true,
            origin: "folder",
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "local-skill",
            enabled: true,
            origin: "folder",
          },
        ],
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openrouter",
            origin: "traycer_cloud",
            hidden: false,
          },
          {
            harnessId: "opencode",
            modelProviderId: "local-llm",
            origin: "local_native",
            hidden: false,
          },
        ],
      },
    });

    mountRoutesDialog({
      snapshot,
      destSnapshot: makeCloudSnapshot({ hostCount: 0 }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(0)],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const body = await screen.findByTestId("one-plan-move-review-body");
    expect(screen.getByText(`Move ${TEST_HOST_NAME} to Personal`)).toBeTruthy();
    expect(screen.getByText(`6 stay on ${TEST_HOST_NAME}`)).toBeTruthy();
    expect(
      within(body).getByText("Moves · shared with every host in Personal"),
    ).toBeTruthy();
    expect(within(body).getByText("1 provider account")).toBeTruthy();
    expect(
      within(body).getByText("Claude Code · alice@example.com"),
    ).toBeTruthy();
    expect(within(body).getByText("Cursor · On")).toBeTruthy();
    expect(within(body).getByText("Claude Code · Managed 1.5.0")).toBeTruthy();
    expect(
      within(body).getByText(
        "Claude Code · Permissions · Claude Code's classifier",
      ),
    ).toBeTruthy();
    expect(within(body).getByText("Claude Code · CLI options")).toBeTruthy();
    expect(within(body).getByText("1 variable")).toBeTruthy();
    expect(within(body).getByText("Shell · /bin/zsh -l")).toBeTruthy();
    expect(within(body).getByText("1 connector")).toBeTruthy();
    expect(within(body).getByText("1 skill")).toBeTruthy();
    expect(within(body).getByText("1 provider variable")).toBeTruthy();
    expect(within(body).getByText("1 model provider")).toBeTruthy();
    expect(
      within(screen.getByTestId("one-plan-move-section-stay")).getByText(
        "local-llm, Claude Code · local-mcp, disabled-mcp · Off, Codex · local-mcp · Off, Claude Code · local-skill, Codex · local-skill",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
      `You can move ${TEST_HOST_NAME} back to local later.`,
    );
    expect(screen.queryByText(/Shell · null/)).toBeNull();
  });

  it("renders local_to_personal later move replaced table with detected version, gains, same, and suppresses off-provider moves", async () => {
    const customPath = "/usr/local/bin/claude-custom";
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: { [customPath]: "1.4.2" },
      declarative: {
        providerEnabled: { claude: true, codex: true, antigravity: true },
        cliSelections: {
          claude: {
            selection: "custom",
            path: customPath,
            pinnedVersion: null,
          },
        },
        autoJudge: { codex: "provider" },
        variables: {
          SHARED_VAR: "same",
          LOCAL_ONLY: "local-val",
        },
        shell: null,
        mcpServers: [],
        skills: [],
        modelProviders: [],
      },
    });
    const destSnapshot = makeCloudSnapshot({
      hostCount: 1,
      items: [
        {
          kind: "provider_enabled",
          key: "codex",
          os: "any",
          value: { enabled: false },
        },
        {
          kind: "pack_policy",
          key: "claude",
          os: "any",
          value: { pinnedVersion: "1.5.0", autoDownload: true },
        },
        {
          kind: "variable",
          key: "SHARED_VAR",
          os: "any",
          value: { value: "same" },
        },
        {
          kind: "variable",
          key: "PERSONAL_ONLY",
          os: "any",
          value: { value: "from-personal" },
        },
      ],
    });

    mountRoutesDialog({
      snapshot,
      destSnapshot,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });

    const replaced = await screen.findByTestId(
      "one-plan-move-section-replaced",
    );
    expect(within(replaced).getByText("Replaced, not kept")).toBeTruthy();
    expect(within(replaced).getByText(`${TEST_HOST_NAME} now`)).toBeTruthy();
    expect(within(replaced).getByText("After the move")).toBeTruthy();
    expect(within(replaced).getByText(customPath)).toBeTruthy();
    expect(within(replaced).getByText("1.4.2")).toBeTruthy();
    expect(within(replaced).getByText("Managed · 1.5.0")).toBeTruthy();
    expect(within(replaced).getByText("Codex")).toBeTruthy();

    expect(
      screen.getByTestId("one-plan-move-section-gain").textContent,
    ).toContain("From Personal · 1");
    expect(
      screen.getByTestId("one-plan-move-section-move").textContent,
    ).toContain("LOCAL_ONLY");
    expect(
      screen.getByTestId("one-plan-move-section-same").textContent,
    ).toContain("Already the same · 1");
    expect(
      screen.getByTestId("one-plan-move-section-same").textContent,
    ).toContain("SHARED_VAR");
    expect(screen.queryByText(/Shell · null/)).toBeNull();
    // Codex is Off in Personal so its permissions must not create a contradictory Move row.
    expect(screen.queryByText(/Codex · Permissions/)).toBeNull();
  });

  it("renders personal_to_local Kept as own copy and sends profileMode keep-personal on Confirm", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnabled: { claude: true, codex: true, antigravity: true },
        cliSelections: {
          claude: { selection: "bundled", path: null, pinnedVersion: "1.5.0" },
        },
        variables: { API_BASE: "https://api.example" },
        shell: { path: "/bin/zsh", args: [] },
        mcpServers: ["codex", "claude"].map((harnessId) => ({
          scope: "machine_only" as const,
          harnessId,
          name: "docs",
          transport: "stdio" as const,
          command: "docs",
          enabled: true,
        })),
        skills: ["codex", "claude"].map((harnessId) => ({
          scope: "machine_only" as const,
          harnessId,
          name: "review",
          origin: "folder" as const,
          enabled: harnessId === "claude",
        })),
        modelProviders: [],
      },
    });

    const mounted = mountRoutesDialog({
      snapshot,
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "personal",
      to: { kind: "local" },
    });

    const keepSection = await screen.findByTestId("one-plan-move-section-keep");
    expect(keepSection.className).toContain("shrink-0");
    expect(screen.getByText(`Move ${TEST_HOST_NAME} to Local`)).toBeTruthy();
    expect(
      screen.getByText(`${TEST_HOST_NAME} keeps what it uses now`),
    ).toBeTruthy();
    expect(
      within(keepSection).getByText(`Kept as ${TEST_HOST_NAME}'s own`),
    ).toBeTruthy();
    expect(
      within(keepSection).getByText("Claude Code CLI · Managed · 1.5.0"),
    ).toBeTruthy();
    expect(within(keepSection).getByText("Shell · /bin/zsh")).toBeTruthy();
    expect(within(keepSection).getByText("2 connectors")).toBeTruthy();
    expect(
      within(keepSection).getByText("Codex · docs, Claude Code · docs"),
    ).toBeTruthy();
    expect(within(keepSection).getByText("2 skills")).toBeTruthy();
    expect(
      within(keepSection).getByText(
        "Codex · review · Off, Claude Code · review",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
      `You can move ${TEST_HOST_NAME} back later.`,
    );

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() => expect(mounted.acceptances).toHaveLength(1));
    expect(mounted.acceptances[0]).toMatchObject({
      direction: "personal_to_local",
      profileMode: "keep-personal",
    });
    expect(Object.hasOwn(mounted.acceptances[0] ?? {}, "commitNow")).toBe(
      false,
    );
  });

  it.each([
    {
      name: "local_to_team",
      from: "local" as const,
      to: { kind: "team" as const, teamId: TEST_TEAM_A_ID },
      bindingKind: "local" as const,
      sourceEnvId: null,
      sourceTeamId: null,
      dest: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
        items: [
          {
            kind: "variable",
            key: "TEAM_SECRET_URL",
            os: "any",
            value: { value: "https://alpha.example" },
          },
        ],
      }),
      expectedRemote: "Your devices → Members of Alpha",
      expectedGainHeader: "From Alpha · 1",
      expectedFooter: `You can move ${TEST_HOST_NAME} out of Alpha later.`,
    },
    {
      name: "personal_to_team",
      from: "personal" as const,
      to: { kind: "team" as const, teamId: TEST_TEAM_A_ID },
      bindingKind: "personal" as const,
      sourceEnvId: TEST_PERSONAL_ENV_ID,
      sourceTeamId: null,
      dest: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
        items: [
          {
            kind: "variable",
            key: "TEAM_SECRET_URL",
            os: "any",
            value: { value: "https://alpha.example" },
          },
        ],
      }),
      expectedRemote: "Your devices → Members of Alpha",
      expectedGainHeader: "From Alpha · 1",
      expectedFooter: `You can move ${TEST_HOST_NAME} out of Alpha later.`,
    },
    {
      name: "team_to_team",
      from: "team" as const,
      to: { kind: "team" as const, teamId: TEST_TEAM_B_ID },
      bindingKind: "team" as const,
      sourceEnvId: TEST_TEAM_A_ENV_ID,
      sourceTeamId: TEST_TEAM_A_ID,
      dest: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_B_ENV_ID,
        label: "Beta",
        teamId: TEST_TEAM_B_ID,
        items: [
          {
            kind: "variable",
            key: "BETA_ONLY",
            os: "any",
            value: { value: "beta" },
          },
        ],
      }),
      expectedRemote: "Members of Alpha → Members of Beta",
      expectedGainHeader: "From Beta · 1",
      expectedFooter: `You can move ${TEST_HOST_NAME} out of Beta later.`,
    },
    {
      name: "team_to_personal",
      from: "team" as const,
      to: { kind: "personal" as const },
      bindingKind: "team" as const,
      sourceEnvId: TEST_TEAM_A_ENV_ID,
      sourceTeamId: TEST_TEAM_A_ID,
      dest: makeCloudSnapshot({
        kind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        label: "Personal",
        teamId: null,
        items: [
          {
            kind: "variable",
            key: "PERSONAL_VAR",
            os: "any",
            value: { value: "personal" },
          },
        ],
      }),
      expectedRemote: "Members of Alpha → Your devices",
      expectedGainHeader: "From Personal · 1",
      expectedFooter: `You can move ${TEST_HOST_NAME} back to local later.`,
    },
  ])(
    "renders $name with Remote access card, From destination section, and route footer",
    async (spec) => {
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: spec.bindingKind,
        environmentId: spec.sourceEnvId,
        teamId: spec.sourceTeamId,
        detectedPathVersions: {},
        declarative: {
          variables: { SOURCE_VAR: "source" },
        },
      });
      const teamA = makeEnvironmentDescriptor({
        environmentId: TEST_TEAM_A_ENV_ID,
        ownerId: TEST_TEAM_A_ID,
        label: "Alpha",
      });
      const teamB = makeEnvironmentDescriptor({
        environmentId: TEST_TEAM_B_ENV_ID,
        ownerId: TEST_TEAM_B_ID,
        label: "Beta",
      });

      mountRoutesDialog({
        snapshot,
        destSnapshot: spec.dest,
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(1), teamA, teamB],
        registeredOwner:
          spec.sourceTeamId !== null
            ? { kind: "team", id: spec.sourceTeamId, name: "Alpha" }
            : undefined,
        online: true,
        handshook: true,
        activeTurns: 0,
      });

      openFor({ hostId: TEST_HOST_ID, from: spec.from, to: spec.to });

      const remoteCard = await screen.findByTestId(
        "one-plan-move-section-remote-access",
      );
      expect(remoteCard.textContent).toContain("Remote access");
      expect(remoteCard.textContent).toContain(spec.expectedRemote);
      expect(
        screen.getByTestId("one-plan-move-section-gain").textContent,
      ).toContain(spec.expectedGainHeader);
      expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
        spec.expectedFooter,
      );
      // One line, once: it is the dialog's description when no subtitle is.
      expect(screen.getAllByText(spec.expectedFooter)).toHaveLength(1);
      // Every move into a team has the warning mark; no other move does.
      // What the team receives is not in the document until it is opened.
      if (spec.to.kind === "team") {
        const mark = screen.getByRole("button", { name: "Details" });
        for (const line of TEAM_TRANSFER_DISCLOSURE) {
          expect(screen.queryByText(line)).toBeNull();
        }
        expect(
          screen.getByText("Traycer restarts once on this computer."),
        ).toBeTruthy();

        fireEvent.click(mark);
        for (const line of TEAM_TRANSFER_DISCLOSURE) {
          expect(await screen.findByText(line)).toBeTruthy();
        }
      } else {
        expect(screen.queryByTestId("one-plan-move-team-warning")).toBeNull();
        expect(
          screen.queryByText("Traycer restarts once on this computer."),
        ).toBeNull();
      }
    },
  );

  it("opens what the team receives by a pointer, Enter or Space, and keeps it closed after Escape, a pointer leaving, and the review opening", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
      detectedPathVersions: {},
      declarative: { variables: { SOURCE_VAR: "source" } },
    });
    const teamA = makeEnvironmentDescriptor({
      environmentId: TEST_TEAM_A_ENV_ID,
      ownerId: TEST_TEAM_A_ID,
      label: "Alpha",
    });
    mountRoutesDialog({
      snapshot,
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
      }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });
    openFor({
      hostId: TEST_HOST_ID,
      from: "personal",
      to: { kind: "team", teamId: TEST_TEAM_A_ID },
    });

    const mark = await screen.findByRole("button", { name: "Details" });
    const closed = (): boolean =>
      TEAM_TRANSFER_DISCLOSURE.every(
        (line) => screen.queryByText(line) === null,
      );
    const macrotask = (): Promise<void> =>
      act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    const expectOpen = async (): Promise<void> => {
      for (const line of TEAM_TRANSFER_DISCLOSURE) {
        expect(await screen.findByText(line)).toBeTruthy();
      }
    };
    // The modal dialog leaves the body at pointer-events: none in jsdom.
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    // Closed when the review opens, and focus alone does not open it.
    expect(closed()).toBe(true);
    act(() => {
      mark.focus();
    });
    await macrotask();
    expect(closed()).toBe(true);

    // Enter and Space open it; Escape closes it, and it stays closed once
    // Radix has given focus back to the mark.
    await user.keyboard("{Enter}");
    await expectOpen();
    await user.keyboard("{Escape}");
    await macrotask();
    await macrotask();
    expect(closed()).toBe(true);
    await user.keyboard(" ");
    await expectOpen();
    await user.keyboard("{Escape}");
    await macrotask();
    expect(closed()).toBe(true);

    // A resting pointer opens it, and leaving closes it for good. Focus stays
    // on the control that had it, not pulled to the mark.
    const confirm = screen.getByTestId("one-plan-move-confirm");
    act(() => {
      confirm.focus();
    });
    expect(document.activeElement).toBe(confirm);
    await user.hover(mark);
    await expectOpen();
    expect(document.activeElement).toBe(confirm);
    await user.unhover(mark);
    await macrotask();
    await macrotask();
    expect(closed()).toBe(true);
    expect(document.activeElement).toBe(confirm);
  });

  it.each([
    {
      name: "local_to_team",
      from: "local" as const,
      bindingKind: "local" as const,
      environmentId: null,
    },
    {
      name: "personal_to_team",
      from: "personal" as const,
      bindingKind: "personal" as const,
      environmentId: TEST_PERSONAL_ENV_ID,
    },
  ])(
    "lists the running agents of a $name move, asking under an environment a local computer lacks",
    async (spec) => {
      const teamA = makeEnvironmentDescriptor({
        environmentId: TEST_TEAM_A_ENV_ID,
        ownerId: TEST_TEAM_A_ID,
        label: "Alpha",
      });
      const mounted = mountRoutesDialog({
        snapshot: makeEffectiveSnapshot({
          hostId: TEST_HOST_ID,
          hostOs: "macos",
          bindingKind: spec.bindingKind,
          environmentId: spec.environmentId,
          teamId: null,
          detectedPathVersions: {},
          declarative: { variables: { SOURCE_VAR: "source" } },
        }),
        destSnapshot: makeCloudSnapshot({
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
          teamId: TEST_TEAM_A_ID,
        }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(1), teamA],
        registeredOwner: undefined,
        online: true,
        handshook: true,
        activeTurns: 2,
      });
      openFor({
        hostId: TEST_HOST_ID,
        from: spec.from,
        to: { kind: "team", teamId: TEST_TEAM_A_ID },
      });

      expect(
        await screen.findByText("2 agents are running and will stop."),
      ).toBeTruthy();
      expect(mounted.messengerCalls().length).toBeGreaterThan(0);
    },
  );

  it("renders online team_to_local with Cleared on departure, ClaimRunningWork, and no offline wipe note", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "team",
      environmentId: TEST_TEAM_A_ENV_ID,
      teamId: TEST_TEAM_A_ID,
      detectedPathVersions: {},
      declarative: {
        providerAccounts: [
          { harnessId: "claude", label: "Team seat", shared: true },
        ],
        variables: { TEAM_TOKEN_NAME: "prod" },
        shell: { path: "/bin/bash", args: [] },
      },
    });
    const teamA = makeEnvironmentDescriptor({
      environmentId: TEST_TEAM_A_ENV_ID,
      ownerId: TEST_TEAM_A_ID,
      label: "Alpha",
    });

    const mounted = mountRoutesDialog({
      snapshot,
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      online: true,
      handshook: true,
      activeTurns: 2,
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });

    const depart = await screen.findByTestId("one-plan-move-section-depart");
    expect(within(depart).getByText("Cleared on departure")).toBeTruthy();
    expect(within(depart).getByText("1 provider account")).toBeTruthy();
    expect(within(depart).getByText("1 variable")).toBeTruthy();
    expect(within(depart).getByText("Shell · /bin/bash")).toBeTruthy();
    expect(screen.queryByTestId("one-plan-move-offline-note")).toBeNull();
    expect(
      await screen.findByText("2 agents are running and will stop."),
    ).toBeTruthy();
    expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
      `Team settings and credentials are cleared from ${TEST_HOST_NAME}.`,
    );

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() => expect(mounted.acceptances).toHaveLength(1));
    expect(Object.hasOwn(mounted.acceptances[0] ?? {}, "commitNow")).toBe(
      false,
    );
    expect(
      mounted
        .messengerCalls()
        .some((c) => c.method === "environment.move.execute"),
    ).toBe(true);
  });

  it("renders offline team_to_local with offline wipe note, ClaimRunningWork, commitNow: true, and zero host RPCs", async () => {
    const teamA = makeEnvironmentDescriptor({
      environmentId: TEST_TEAM_A_ENV_ID,
      ownerId: TEST_TEAM_A_ID,
      label: "Alpha",
    });
    const storedSource: MoveStoredTeamSource = {
      environment: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
        items: [
          {
            kind: "variable",
            key: "TEAM_ONLY",
            os: "any",
            value: { value: "team-val" },
          },
        ],
      }),
      hostOverrides: [],
    };

    const mounted = mountRoutesDialog({
      snapshot: null,
      destSnapshot: null,
      storedSourceTeamSnapshot: storedSource,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      online: false,
      handshook: false,
      activeTurns: 0,
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });

    const depart = await screen.findByTestId("one-plan-move-section-depart");
    expect(within(depart).getByText("Cleared on departure")).toBeTruthy();
    expect(screen.getByTestId("one-plan-move-offline-note").textContent).toBe(
      `Cleared when ${TEST_HOST_NAME} is next online`,
    );
    expect(screen.getByText("Running agents will stop.")).toBeTruthy();
    expect(mounted.messengerCalls()).toEqual([]);

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toBeNull(),
    );

    expect(mounted.acceptances).toHaveLength(1);
    expect(mounted.acceptances[0]).toMatchObject({
      direction: "team_to_local",
      sourceSnapshot: null,
      commitNow: true,
    });
    expect(mounted.messengerCalls()).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
    });
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(true);
    expect(boundary.openedHostTargets).toEqual([
      expect.objectContaining({ hostId: TEST_HOST_ID, tab: "overview" }),
    ]);
  });

  it("claims stored settings when a handshook team host is now offline", async () => {
    const teamA = makeEnvironmentDescriptor({
      environmentId: TEST_TEAM_A_ENV_ID,
      ownerId: TEST_TEAM_A_ID,
      label: "Alpha",
    });
    const storedSource: MoveStoredTeamSource = {
      environment: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
        items: [
          {
            kind: "variable",
            key: "TEAM_ONLY",
            os: "any",
            value: { value: "team-val" },
          },
        ],
      }),
      hostOverrides: [],
    };
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "team",
      environmentId: TEST_TEAM_A_ENV_ID,
      teamId: TEST_TEAM_A_ID,
      detectedPathVersions: {},
      declarative: { variables: { TEAM_ONLY: "live-would-read-this" } },
    });

    const mounted = mountRoutesDialog({
      snapshot,
      destSnapshot: null,
      storedSourceTeamSnapshot: storedSource,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      online: false,
      handshook: true,
      activeTurns: 0,
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });

    expect(
      (await screen.findByTestId("one-plan-move-offline-note")).textContent,
    ).toBe(`Cleared when ${TEST_HOST_NAME} is next online`);
    const snapshotReads = (): number =>
      mounted
        .messengerCalls()
        .filter((call) => call.method === "host.effectiveSettings.read").length;
    expect(snapshotReads()).toBe(0);

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() => expect(mounted.acceptances).toHaveLength(1));

    expect(mounted.acceptances[0]).toMatchObject({
      direction: "team_to_local",
      sourceSnapshot: null,
      commitNow: true,
    });
    expect(snapshotReads()).toBe(0);
  });

  it("pins banded dialog within 1280x720 viewport with non-shrinking header/footer, scrollable body, and wrappable selectable CLI paths", async () => {
    const previousInnerWidth = window.innerWidth;
    const previousInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1280,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 720,
    });
    try {
      const longCliPath =
        "/opt/company/custom-toolchains/nested/directory/bin/claude-code-enterprise-edition";
      const snapshot = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: { [longCliPath]: "1.4.2-custom" },
        declarative: {
          cliSelections: {
            claude: {
              selection: "custom",
              path: longCliPath,
              pinnedVersion: null,
            },
          },
        },
      });

      mountRoutesDialog({
        snapshot,
        destSnapshot: makeCloudSnapshot({ hostCount: 1 }),
        storedSourceTeamSnapshot: null,
        environments: [personalDescriptor(1)],
        registeredOwner: undefined,
        online: true,
        handshook: true,
        activeTurns: 0,
      });

      openFor({
        hostId: TEST_HOST_ID,
        from: "local",
        to: { kind: "personal" },
      });

      const dialog = await screen.findByTestId("one-plan-move-dialog");
      const body = await screen.findByTestId("one-plan-move-review-body");
      const header = dialog.querySelector('[data-slot="dialog-header"]');
      const footer = dialog.querySelector('[data-slot="dialog-footer"]');

      expect(dialog.getAttribute("data-layout")).toBe("banded");
      expect(dialog.className).toContain("max-h-[min(85dvh,44rem)]");
      expect(dialog.className).toContain("overflow-hidden");
      expect(dialog.className).toContain("flex-col");
      expect(header?.className).toContain("shrink-0");
      expect(footer?.className).toContain("shrink-0");
      expect(body.className).toContain("min-h-0");
      expect(body.className).toContain("flex-1");
      expect(body.className).toContain("overflow-y-auto");
      const table = within(body).getByTestId("one-plan-move-section-replaced");
      expect(table.className).toContain("shrink-0");

      const cliNode = within(body).getByText(longCliPath);
      const versionNode = within(body).getByText("1.4.2-custom");
      expect(cliNode.className).toContain("break-all");
      expect(cliNode.className).toContain("select-text");
      expect(versionNode.className).toContain("select-text");
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: previousInnerWidth,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        writable: true,
        value: previousInnerHeight,
      });
    }
  });
});
