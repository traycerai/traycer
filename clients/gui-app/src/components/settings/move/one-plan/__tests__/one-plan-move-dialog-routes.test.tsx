import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import { openEnvironmentComputerMove } from "@/stores/settings/one-plan-move-store";
import {
  beginMove,
  updateMove,
  useMoveActivityBridge,
} from "@/stores/settings/move-activity";
import {
  githubAccount,
  managedGithubServer,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  MoveCloudEnvironmentSnapshot,
  MoveDirection,
  MoveSkills,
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
import { computerPlacement } from "@/components/settings/move/one-plan/move-placement";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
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
  namedComputerPage,
} from "./one-plan-move-test-fixtures";
import { reviewCells } from "./move-review-cells";

const boundary = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    auth: unknown;
    localHostId: string | null;
    registeredHosts: HostListItem[];
    scope: HostScope | null;
    openedHostTargets: HostPageTarget[];
    /** What the store reads as in use before and after, for the plan it answers. */
    moveSkills: MoveSkills;
  } => ({
    client: null,
    auth: null,
    localHostId: null,
    registeredHosts: [],
    scope: null,
    openedHostTargets: [],
    moveSkills: { before: [], after: [] },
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
    useHostScopeFor: () => boundary.scope ?? hostScopeFixture({}),
  }),
);

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    const membership = {
      hosts: [],
      isMemberAtDispatch: () => false,
      thisComputerUnread: false,
      state: "ready" as const,
      readFailed: false,
      retry: () => undefined,
    };
    return {
      useHostsRunningPersonal: () => membership,
      useHostsRunningConfiguration: () => membership,
      useHostsRunningConfigurationRead: () => ({
        membership,
        listEntryHash: null,
        refusalIdentity: null,
        refusalCount: 0,
      }),
    };
  },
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

interface VerdictRequest {
  readonly pathname: string;
  readonly params: Record<string, string>;
}

interface MountedRoutesHarness {
  readonly acceptances: ReadonlyArray<Record<string, unknown>>;
  readonly verdictRequests: readonly VerdictRequest[];
  readonly environmentListReads: () => number;
  readonly messengerCalls: () => ReadonlyArray<{
    readonly method: string;
    readonly params: unknown;
  }>;
}

function listedRouteHosts(
  url: URL,
  hostsByEnvironmentId:
    | Readonly<Record<string, readonly Record<string, unknown>[]>>
    | undefined,
): readonly Record<string, unknown>[] | null {
  if (!url.searchParams.has("include") || hostsByEnvironmentId === undefined) {
    return null;
  }
  const match = /\/api\/v3\/environments\/([^/]+)\/hosts$/u.exec(url.pathname);
  if (match === null) return null;
  const envId = decodeURIComponent(match[1]);
  return Object.hasOwn(hostsByEnvironmentId, envId)
    ? hostsByEnvironmentId[envId]
    : null;
}

function defaultRouteAcceptanceAnswer(body: Record<string, unknown>) {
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
              environmentId: null,
              targetEnvironmentId: null,
              teamId: null,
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

function handleRoutesMovePlan(
  rawBody: unknown,
  ctx: {
    readonly planIndex: number;
    readonly registeredOwner: HostListItem["owner"];
    readonly environments: readonly EnvironmentDescriptorV11[];
    readonly destSnapshot: MoveCloudEnvironmentSnapshot | null;
    readonly storedSourceTeamSnapshot: MoveStoredTeamSource | null;
    readonly online: boolean;
  },
) {
  const body = rawBody as {
    readonly direction: MoveDirection;
    readonly sourceSnapshot: HostEffectiveSettingsSnapshot | null;
    readonly activeTurns?: number;
    readonly isThisHost: boolean;
  };
  const owner = ctx.registeredOwner;
  const sourceEnv =
    owner?.kind === "team"
      ? ctx.environments.find(
          (env) => env.kind === "team" && env.ownerId === owner.id,
        )
      : undefined;
  const built = buildServerMovePlanResponse({
    planIndex: ctx.planIndex,
    hostId: TEST_HOST_ID,
    hostName: TEST_HOST_NAME,
    sourceHostOs: "macos",
    direction: body.direction,
    sourceEnvironmentId:
      body.sourceSnapshot?.environmentId ?? sourceEnv?.environmentId ?? null,
    sourceEnvironmentLabel: sourceEnv?.label ?? null,
    sourceTeamId:
      body.sourceSnapshot?.teamId ?? (owner?.kind === "team" ? owner.id : null),
    sourceSnapshot: body.sourceSnapshot,
    destSnapshot: ctx.destSnapshot,
    storedSourceTeamSnapshot: ctx.storedSourceTeamSnapshot,
    isThisHost: body.isThisHost,
    sourceOnline: ctx.online,
    skills: boundary.moveSkills,
  });
  return jsonEnvironmentAnswer(
    body.activeTurns === undefined
      ? built.response
      : {
          ...built.response,
          disclosure: {
            additionalReaderCount: 0,
            stoppedChatCount: body.activeTurns,
          },
        },
  );
}

function WarmSidebarCache({
  environmentIds,
}: {
  readonly environmentIds: readonly string[];
}) {
  const envList = useEnvironmentListQuery(true);
  const hostLists = useEnvironmentHostLists(
    environmentIds,
    envList.isSuccess,
    "listed",
  );
  const ready =
    envList.isSuccess &&
    environmentIds.every((id) => hostLists.hostsByEnvironmentId.has(id));
  return ready ? <div data-testid="warm-sidebar-ready" /> : null;
}

function readPlacement(
  named: { page: DirectoryPage; registration: () => number } | undefined,
  url: URL,
) {
  if (!named || url.pathname !== "/api/v3/hosts/placements") return null;
  const source = named.page.authorized[0];
  const id = url.searchParams.get("environmentId");
  return jsonEnvironmentAnswer({
    bindings:
      id === source.environmentId
        ? [
            {
              owner: source.owner,
              environmentId: id,
              generation: source.generation,
              hostId: TEST_HOST_ID,
              kind: "personal",
              mode: source.owner.kind,
              boundEnvironmentId: id,
              registrationGen: named.registration(),
              sharingGeneration: 2,
              remoteAccessEpoch: 0,
              movingAcceptanceId: null,
            },
          ]
        : [],
  });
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
  readonly acceptanceResponder?: (
    body: Record<string, unknown>,
  ) => { readonly status: number; readonly body: unknown } | null;
  readonly verdictResponder?: () => {
    readonly status: number;
    readonly body: unknown;
  } | null;
  readonly hostsByEnvironmentId?: Readonly<
    Record<string, readonly Record<string, unknown>[]>
  >;
  readonly onHostListRequest?: (
    envId: string,
  ) =>
    | Promise<readonly Record<string, unknown>[]>
    | readonly Record<string, unknown>[];
  readonly githubByEnvironment?: ReadonlyMap<
    string,
    { readonly key: string; readonly login: string; readonly number: number }
  >;
  readonly warmSidebarCache?: boolean;
  readonly directoryGate?: Promise<void>;
  readonly named?: {
    page: DirectoryPage;
    registration: () => number;
    executeMinor: number;
  };
}): MountedRoutesHarness {
  function githubAnswer(pathname: string) {
    for (const [id, account] of input.githubByEnvironment ?? []) {
      const base = `/api/v3/environments/${id}`;
      if (pathname === `${base}/items`)
        return jsonEnvironmentAnswer({ items: [] });
      if (pathname === `${base}/mcp-servers`) {
        const server = managedGithubServer(
          githubAccount(account.number, { accountLogin: account.login }),
        );
        return jsonEnvironmentAnswer({
          servers: [
            {
              ...server,
              name: account.key,
              managedGithub: {
                ...server.managedGithub,
                nativeKey: account.key,
              },
            },
          ],
        });
      }
    }
    return null;
  }
  const acceptances: Array<Record<string, unknown>> = [];
  let planIndex = 0;
  const verdictRequests: VerdictRequest[] = [];
  function verdictAnswer(url: URL) {
    verdictRequests.push({
      pathname: url.pathname,
      params: Object.fromEntries(url.searchParams),
    });
    const custom =
      url.pathname ===
      `/api/v3/hosts/${TEST_HOST_ID}/move-acceptances/${TEST_ACCEPTANCE_ID}`
        ? (input.verdictResponder?.() ?? null)
        : null;
    return custom !== null
      ? { status: custom.status, text: JSON.stringify(custom.body) }
      : { status: 404, text: "{}" };
  }
  let environmentListReads = 0;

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
    const manifest = fullHostManifest();
    if (input.named)
      manifest["environment.move.execute"] = {
        major: 1,
        minor: input.named.executeMinor,
      };
    recordNegotiatedHostManifest(TEST_HOST_ID, manifest);
  }

  const auth = createFakeEnvironmentCloudAuth({
    listEnvironments: async () => {
      environmentListReads += 1;
      if (input.directoryGate !== undefined) await input.directoryGate;
      return {
        kind: "ok" as const,
        list: { environments: [...input.environments] },
      };
    },
    transport: createFakeEnvironmentCloudTransport({
      environments: () => input.environments,
      onRequest: (request) => {
        const url = new URL(request.url);
        const pathname = url.pathname;
        const placement = readPlacement(input.named, url);
        if (placement) return placement;
        if (
          request.method === "POST" &&
          pathname === `/api/v3/hosts/${TEST_HOST_ID}/move-plan`
        ) {
          planIndex += 1;
          return handleRoutesMovePlan(request.body, {
            planIndex,
            registeredOwner: input.registeredOwner,
            environments: input.environments,
            destSnapshot: input.destSnapshot,
            storedSourceTeamSnapshot: input.storedSourceTeamSnapshot,
            online: input.online,
          });
        }
        if (
          url.searchParams.has("include") &&
          input.onHostListRequest !== undefined
        ) {
          const match = /\/api\/v3\/environments\/([^/]+)\/hosts$/u.exec(
            url.pathname,
          );
          if (match !== null) {
            const envId = decodeURIComponent(match[1]);
            const result = input.onHostListRequest(envId);
            if (result instanceof Promise) {
              return result.then((hosts) => jsonEnvironmentAnswer({ hosts }));
            }
            return jsonEnvironmentAnswer({ hosts: result });
          }
        }
        const hosts = listedRouteHosts(url, input.hostsByEnvironmentId);
        if (hosts !== null) return jsonEnvironmentAnswer({ hosts });
        if (
          request.method === "GET" &&
          pathname.includes("/move-acceptances/")
        ) {
          return verdictAnswer(url);
        }
        if (
          request.method === "POST" &&
          pathname === `/api/v3/hosts/${TEST_HOST_ID}/move-acceptances`
        ) {
          const body = request.body as Record<string, unknown>;
          acceptances.push(body);
          const custom = input.acceptanceResponder?.(body) ?? null;
          return custom !== null
            ? { status: custom.status, text: JSON.stringify(custom.body) }
            : defaultRouteAcceptanceAnswer(body);
        }
        return githubAnswer(pathname);
      },
    }),
  });

  boundary.auth = auth;
  if (input.named)
    vi.spyOn(auth, "chosenSignIn").mockReturnValue({
      userId: TEST_USER_ID,
      identityGeneration: 1,
      accountGeneration: 1,
      sessionFamily: "named-move",
    });
  useAuthStore.setState({
    status: "signed-in",
    shareableTeams: input.environments
      .filter((row) => row.ownerKind === "organization")
      .map((row) => ({
        teamId: row.ownerId,
        slug: row.label,
        avatarUrl: null,
      })),
    contextMetadata: {
      userId: TEST_USER_ID,
      username: TEST_USER_ID,
      directory: input.named?.page,
      scopedMethods: new Map(
        ["directory", "plan", "accept", "settle"].map((method) => [
          "scoped.host." + method,
          { major: 1, minor: 0 },
        ]),
      ),
    },
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const envIds = input.environments.map((env) => env.environmentId);
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={queryClient}>
        {input.warmSidebarCache === true ? (
          <WarmSidebarCache environmentIds={envIds} />
        ) : null}
        {input.named ? <AddHostDialog /> : null}
        <OnePlanMoveDialog />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );

  return {
    acceptances,
    verdictRequests,
    environmentListReads: () => environmentListReads,
    messengerCalls: () => messenger.calls,
  };
}

const PERSONAL_MOVE_INTRO =
  "Computers in Personal share your settings. Your chats still run on the same computers.";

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
  boundary.moveSkills = { before: [], after: [] };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  cleanup();
  resetNegotiatedManifests();
  useAddHostDialogStore.getState().closeDialog();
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
  it("shows OpenCode key loss without preserving a lost connection when personal_to_team turns it on", async () => {
    mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          providerEnabled: { opencode: false },
          providerEnvOverrides: { opencode: { OPENAI_API_KEY: "local-key" } },
          modelProviders: [
            {
              harnessId: "opencode",
              modelProviderId: "openai",
              origin: "local_native",
              sourceKind: "env",
              hidden: false,
            },
          ],
        },
      }),
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
        items: [
          {
            kind: "provider_enabled",
            key: "opencode",
            os: "any",
            value: { enabled: true },
          },
        ],
      }),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(1),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
        }),
      ],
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
    const body = await screen.findByTestId("one-plan-move-review-body");
    expect(reviewCells(body)).toEqual([
      ["Who can reach this computer", "Only you→Members of Alpha"],
      [
        "Changes to Alpha's settings",
        ["Setting", "Now", "After the move"],
        ["OpenCode", "Off", "On"],
        ["OpenCode · OPENAI_API_KEY", "•••", "Not in Alpha"],
      ],
    ]);
  });

  it.each([
    { case: "replaces", destinationValue: "destination-secret", after: "•••" },
    { case: "empties", destinationValue: "", after: "" },
    { case: "removes", destinationValue: null, after: "Not in Alpha" },
  ])(
    "shows the exact cell and OpenAI status when a team move $case its key",
    async ({ destinationValue, after }) => {
      const source = makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          variables: { OPENAI_API_KEY: "source-secret" },
          modelProviders: [
            {
              harnessId: "opencode",
              modelProviderId: "openai",
              origin: "local_native",
              sourceKind: "env",
              hidden: false,
            },
          ],
        },
      });
      const items =
        destinationValue === null
          ? []
          : [
              {
                kind: "variable",
                key: "OPENAI_API_KEY",
                os: "any" as const,
                value: { value: destinationValue },
              },
            ];
      mountRoutesDialog({
        snapshot: source,
        destSnapshot: makeCloudSnapshot({
          kind: "team",
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
          teamId: TEST_TEAM_A_ID,
          items: [
            {
              kind: "provider_enabled",
              key: "opencode",
              os: "any",
              value: { enabled: true },
            },
            ...items,
          ],
        }),
        storedSourceTeamSnapshot: null,
        environments: [
          personalDescriptor(1),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: destinationValue === null ? "Old team name" : "Alpha",
          }),
        ],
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

      const body = await screen.findByTestId("one-plan-move-review-body");
      expect(
        within(body)
          .getAllByRole("row")
          .map((row) => Array.from(row.children, (cell) => cell.textContent)),
      ).toEqual([
        ["Setting", "Now", "After the move"],
        ["OPENAI_API_KEY", "•••", after],
      ]);
      if (!destinationValue) {
        expect(
          within(body).queryByTestId("one-plan-move-section-stay"),
        ).toBeNull();
        return;
      }
      const stay = within(body).getByTestId("one-plan-move-section-stay");
      const opencode = within(stay).getByTestId("move-group-opencode");
      expect(within(opencode).getByRole("listitem").textContent).toBe("OpenAI");
    },
  );

  it("names GitHub on both sides of a move to a read-only team and hides unknown keys", async () => {
    const source = { key: "gh_0123456789ab", login: "orbit-user", number: 1 };
    const target = {
      key: "gh_fedcba987654",
      login: "northstar-labs",
      number: 2,
    };
    mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          providerEnabled: { claude: true },
          mcpServers: [source.key, "gh_111122223333"].map((name) => ({
            scope: "environment" as const,
            name,
            transport: "http" as const,
            url: "https://tools.example",
            enabledByHarness: { claude: true },
          })),
        },
      }),
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
        items: [
          {
            kind: "mcp_server",
            key: target.key,
            os: "any",
            value: {
              transport: "http",
              url: "https://tools.example",
              offFor: [],
            },
          },
        ],
      }),
      githubByEnvironment: new Map([
        [TEST_PERSONAL_ENV_ID, source],
        [TEST_TEAM_A_ENV_ID, target],
      ]),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(1),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          label: "Alpha",
          effectiveRole: "viewer",
        }),
      ],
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
    const body = await screen.findByTestId("one-plan-move-review-body");
    expect(body.textContent).not.toContain("gh_");
    await within(body).findByText("GitHub (orbit-user)");
    await within(body).findByText("GitHub (northstar-labs)");
    expect(within(body).getByText("GitHub")).toBeTruthy();
  });

  it("does not infer a provider was turned on from a default when keeping it Local", async () => {
    mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {
          providerEnabled: { claude: true },
          mcpServers: [
            {
              scope: "machine_only",
              harnessId: "claude",
              name: "docs",
              transport: "stdio",
              command: "docs",
              enabled: true,
            },
          ],
        },
      }),
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });
    openFor({ hostId: TEST_HOST_ID, from: "personal", to: { kind: "local" } });
    const keep = await screen.findByTestId("one-plan-move-section-keep");
    const claude = within(keep).getByTestId("move-group-claude");
    expect(
      within(claude)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Connectors: docs"]);
  });

  it("unblocks review when a stopped attempt goes silent without a pick change", async () => {
    mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "personal",
        environmentId: TEST_PERSONAL_ENV_ID,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      destSnapshot: null,
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1)],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });
    openFor({ hostId: TEST_HOST_ID, from: "personal", to: { kind: "local" } });
    const confirm = await screen.findByTestId("one-plan-move-confirm");
    expect(confirm.hasAttribute("disabled")).toBe(false);
    const move = {
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
      direction: "personal_to_local",
      sourceEnvironmentId: TEST_PERSONAL_ENV_ID,
      destinationKind: "local",
      targetEnvironmentId: null,
      commitGeneration: 3,
      acceptanceId: TEST_ACCEPTANCE_ID,
      attemptId: crypto.randomUUID(),
    } as const;
    vi.useFakeTimers();
    const bridge = renderHook(() => useMoveActivityBridge(TEST_USER_ID));
    const picks = useSettingsEnvironmentPickStore.getState();
    try {
      act(() => {
        beginMove({
          ...move,
          userId: TEST_USER_ID,
          committed: true,
          stopped: true,
          lastAnswer: Date.now(),
        });
        picks.waitForMove({
          move,
          userId: TEST_USER_ID,
          act: picks.startMove(TEST_HOST_ID),
          committed: true,
        });
      });
      expect(
        screen.getByTestId("one-plan-move-confirm").hasAttribute("disabled"),
      ).toBe(true);
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      vi.useRealTimers();
      const resumed = await screen.findByTestId("one-plan-move-confirm");
      expect(resumed.hasAttribute("disabled")).toBe(false);
    } finally {
      bridge.unmount();
      act(() => {
        updateMove(move.attemptId, null);
        useSettingsEnvironmentPickStore.setState({ pendingMoves: [] });
      });
      vi.useRealTimers();
    }
  });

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
    expect(screen.getByText(PERSONAL_MOVE_INTRO)).toBeTruthy();
    expect(within(body).queryByText(/no settings to move/)).toBeNull();
    expect(reviewCells(body)).toEqual([
      [
        "Shared with your computers in Personal",
        [
          "Claude Code",
          "Account: alice@example.com",
          "Uses Managed · 1.5.0",
          "Permissions · Claude Code's classifier",
          "CLI options · Memory On",
          "CLAUDE_FLAG",
        ],
        ["OpenCode", "Turned on", "openrouter"],
        ["Cursor", "Turned on"],
        ["Variables", "API_BASE"],
        ["Shell", "/bin/zsh -l"],
        ["Connectors", "docs"],
      ],
      [
        "Stays the same on this Mac",
        ["Claude Code", "Connectors: local-mcp"],
        ["Codex", "Connectors: disabled-mcp (off), local-mcp (off)"],
        ["OpenCode", "local-llm"],
      ],
    ]);
    expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
      "You can move it back to local later.",
    );
  });

  it("says what a move to Personal does while the plan is read, and that a clean computer has nothing to move", async () => {
    mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: { providerEnabled: {} },
      }),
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

    expect(
      within(screen.getByTestId("one-plan-move-loading")).getByText(
        PERSONAL_MOVE_INTRO,
      ),
    ).toBeTruthy();
    const body = await screen.findByTestId("one-plan-move-review-body");
    expect(body.textContent).toBe("");
    expect(screen.getByRole("dialog").textContent).toContain(
      PERSONAL_MOVE_INTRO,
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "There are no settings to move.",
    );
  });

  it("renders local_to_personal later move replaced table with pinned versions, gains, same, and offers a value conflict even when the provider turns off", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        providerEnabled: { claude: true, codex: true, antigravity: true },
        cliSelections: {
          claude: {
            selection: "bundled",
            path: null,
            pinnedVersion: "1.4.2",
          },
        },
        autoJudge: { codex: "provider" },
        providerEnvOverrides: { codex: { REGION: "local" } },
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
          kind: "env_override",
          key: "codex:REGION",
          os: "any",
          value: { value: "personal" },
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

    expect(
      reviewCells(await screen.findByTestId("one-plan-move-review-body")),
    ).toEqual([
      ["Different in Personal", ["Codex · REGION", "personal", "local"]],
      [
        "Changes to Personal's settings",
        ["Setting", "Now", "After the move"],
        ["Codex", "On", "Off"],
        ["Claude Code CLI", "Managed · 1.4.2", "Managed · 1.5.0"],
      ],
      ["From Personal", ["Variables", "PERSONAL_ONLY"]],
      ["Shared with your computers in Personal", ["Variables", "LOCAL_ONLY"]],
      ["Stays the same on this Mac", ["Variables", "SHARED_VAR"]],
    ]);
  });

  it("shows only Kept when all Personal connectors exist locally and confirms with keep-personal", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
      detectedPathVersions: {},
      nativeMcpServers: { codex: { docs: true, review: false } },
      declarative: {
        providerEnabled: { claude: true, codex: true, antigravity: true },
        cliSelections: {
          claude: { selection: "bundled", path: null, pinnedVersion: "1.5.0" },
        },
        variables: { API_BASE: "https://api.example" },
        shell: { path: "/bin/zsh", args: [] },
        mcpServers: ["codex", "claude"].flatMap((harnessId) =>
          ["docs", "review"].map((name) => ({
            scope: "machine_only" as const,
            harnessId,
            name,
            transport: "stdio" as const,
            command: name,
            enabled: true,
            sourceLabel:
              harnessId === "codex" ? "host_override" : "native_config",
          })),
        ),
        skills: [],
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
      reviewCells(await screen.findByTestId("one-plan-move-review-body")),
    ).toEqual([
      [
        "Kept on this Mac",
        ["Claude Code", "Uses Managed · 1.5.0", "Connectors: docs, review"],
        ["Codex", "Connectors: docs, review (off)"],
        ["Variables", "API_BASE"],
        ["Shell", "/bin/zsh"],
      ],
    ]);
    expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
      "You can move it back later.",
    );
    expect(
      screen.getByText(`${TEST_HOST_NAME} keeps what it uses now.`),
    ).toBeTruthy();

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

  // `reported` is the environment in the computer's own snapshot: none while it
  // is offline, and no environment while it is Local. An offline computer of an
  // unlisted team is planned from what the store holds of it (`storedTeamId`).
  it.each([
    {
      computer: "a team computer",
      from: "team" as const,
      reported: {
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
      },
      listedTeamId: TEST_TEAM_A_ID,
      sourceName: "Alpha",
      storedTeamId: null,
    },
    {
      computer: "a computer listed under its old team",
      from: "team" as const,
      reported: {
        environmentId: TEST_TEAM_B_ENV_ID,
        teamId: TEST_TEAM_B_ID,
      },
      listedTeamId: TEST_TEAM_A_ID,
      sourceName: "Beta",
      storedTeamId: null,
    },
    {
      computer: "an offline team computer",
      from: "team" as const,
      reported: null,
      listedTeamId: TEST_TEAM_A_ID,
      sourceName: "Alpha",
      storedTeamId: null,
    },
    {
      computer: "an offline computer of an unlisted team",
      from: "team" as const,
      reported: null,
      listedTeamId: "66666666-6666-4666-8666-666666666666",
      sourceName: "the team",
      storedTeamId: "66666666-6666-4666-8666-666666666666",
    },
    {
      computer: "a Local computer",
      from: "local" as const,
      reported: { environmentId: null, teamId: null },
      listedTeamId: null,
      sourceName: "Personal",
      storedTeamId: null,
    },
  ])(
    "says whose skill of a shared name is replaced, for $computer",
    async ({ from, reported, listedTeamId, sourceName, storedTeamId }) => {
      boundary.moveSkills = {
        before: [{ key: "store:old", name: "triage-bugs" }],
        after: [{ key: "store:new", name: "triage-bugs" }],
      };
      mountRoutesDialog({
        snapshot:
          reported === null
            ? null
            : makeEffectiveSnapshot({
                hostId: TEST_HOST_ID,
                hostOs: "macos",
                bindingKind: from,
                ...reported,
                detectedPathVersions: {},
                declarative: {},
              }),
        destSnapshot:
          from === "team"
            ? null
            : makeCloudSnapshot({
                kind: "team",
                environmentId: TEST_TEAM_A_ENV_ID,
                label: "Alpha",
                teamId: TEST_TEAM_A_ID,
              }),
        storedSourceTeamSnapshot:
          storedTeamId === null
            ? null
            : {
                environment: makeCloudSnapshot({
                  kind: "team",
                  environmentId: "env-unlisted",
                  teamId: storedTeamId,
                }),
                hostOverrides: [],
              },
        environments: [
          personalDescriptor(1),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
          }),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_B_ENV_ID,
            ownerId: TEST_TEAM_B_ID,
            label: "Beta",
          }),
        ],
        registeredOwner:
          listedTeamId === null
            ? undefined
            : { kind: "team", id: listedTeamId, name: "Listed team" },
        online: reported !== null,
        handshook: reported !== null,
        activeTurns: 0,
      });

      openFor({
        hostId: TEST_HOST_ID,
        from,
        to:
          from === "team"
            ? { kind: "local" }
            : { kind: "team", teamId: TEST_TEAM_A_ID },
      });

      const gain = await screen.findByTestId("one-plan-move-section-gain");
      expect(
        await within(gain).findByText(
          `triage-bugs · instead of ${sourceName}'s`,
        ),
      ).toBeTruthy();
    },
  );

  it("waits for the Personal source before accepting a team move with a Local snapshot", async () => {
    let releaseDirectory = (): void => undefined;
    const directoryGate = new Promise<void>((resolve) => {
      releaseDirectory = resolve;
    });
    const team = makeEnvironmentDescriptor({
      environmentId: TEST_TEAM_A_ENV_ID,
      ownerId: TEST_TEAM_A_ID,
      label: "Alpha",
    });
    const mounted = mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        detectedPathVersions: {},
        declarative: {},
      }),
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_A_ID,
      }),
      storedSourceTeamSnapshot: null,
      environments: [personalDescriptor(1), team],
      directoryGate,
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

    const confirm = await screen.findByTestId("one-plan-move-confirm");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    releaseDirectory();
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    expect(mounted.acceptances).toEqual([]);
    const sources = new Set<string | null>();
    onTestFinished(
      useSettingsEnvironmentPickStore.subscribe((state) => {
        for (const pending of state.pendingMoves) {
          if (pending.move.hostId === TEST_HOST_ID && pending.executing)
            sources.add(pending.move.sourceEnvironmentId);
        }
      }),
    );
    fireEvent.click(confirm);
    await waitFor(() => expect(mounted.acceptances).toHaveLength(1));
    expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
    expect(sources).toEqual(new Set([TEST_PERSONAL_ENV_ID]));
    expect(
      mounted
        .messengerCalls()
        .filter((call) => call.method === "environment.move.execute"),
    ).toHaveLength(1);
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
      expectedRemote: "Only you → Members of Alpha",
      expectedReceivedName: "TEAM_SECRET_URL",
      expectedFooter: "You can move it out of Alpha later.",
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
      expectedRemote: "Only you → Members of Alpha",
      expectedReceivedName: "TEAM_SECRET_URL",
      expectedFooter: "You can move it out of Alpha later.",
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
      expectedReceivedName: "BETA_ONLY",
      expectedFooter: "You can move it out of Beta later.",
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
      expectedRemote: "Members of Alpha → Only you",
      expectedReceivedName: "PERSONAL_VAR",
      expectedFooter: "You can move it back to local later.",
    },
  ])(
    "renders $name with remote access, received settings, and route footer",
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
          mcpServers:
            spec.sourceTeamId === null
              ? []
              : [true, false].map((enabled) => ({
                  scope: "machine_only" as const,
                  harnessId: "codex",
                  name: enabled ? "manual-on" : "manual-off",
                  transport: "stdio" as const,
                  command: enabled ? "manual-on" : "manual-off",
                  enabled,
                })),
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

      expect(
        reviewCells(await screen.findByTestId("one-plan-move-review-body")),
      ).toEqual([
        [
          "Who can reach this computer",
          spec.expectedRemote.replace(" → ", "→"),
        ],
        [
          `Changes to ${spec.dest.label}'s settings`,
          ["Setting", "Now", "After the move"],
          ["SOURCE_VAR", "source", `Not in ${spec.dest.label}`],
          ...(spec.sourceTeamId === null
            ? []
            : [
                ["Codex · manual-off", "Off", `Not in ${spec.dest.label}`],
                ["Codex · manual-on", "On", `Not in ${spec.dest.label}`],
              ]),
        ],
        [`From ${spec.dest.label}`, ["Variables", spec.expectedReceivedName]],
      ]);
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
          screen.getByText("Traycer restarts on this computer."),
        ).toBeTruthy();

        fireEvent.click(mark);
        for (const line of TEAM_TRANSFER_DISCLOSURE) {
          expect(await screen.findByText(line)).toBeTruthy();
        }
      } else {
        expect(screen.queryByTestId("one-plan-move-team-warning")).toBeNull();
        expect(
          screen.queryByText("Traycer restarts on this computer."),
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
    vi.useFakeTimers();
    // Testing Library checks for the Jest clock before advancing its own timers.
    vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
    const advance = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    const expectOpen = (): void => {
      for (const line of TEAM_TRANSFER_DISCLOSURE) {
        expect(screen.getByText(line)).toBeTruthy();
      }
    };
    // The modal dialog leaves the body at pointer-events: none in jsdom.
    const user = userEvent.setup({
      pointerEventsCheck: 0,
      advanceTimers: vi.advanceTimersByTime,
    });

    expect(closed()).toBe(true);
    act(() => mark.focus());
    expect(closed()).toBe(true);
    for (const key of ["{Enter}", " "]) {
      await user.keyboard(key);
      expectOpen();
      await user.keyboard("{Escape}");
      await advance(200);
      expect(closed()).toBe(true);
      expect(document.activeElement).toBe(mark);
    }

    // A resting pointer opens it, and leaving closes it for good. Focus stays
    // on the control that had it, not pulled to the mark.
    const confirm = screen.getByTestId("one-plan-move-confirm");
    act(() => {
      confirm.focus();
    });
    expect(document.activeElement).toBe(confirm);
    await user.hover(mark);
    expectOpen();
    expect(document.activeElement).toBe(confirm);
    const content = screen.getByText(TEAM_TRANSFER_DISCLOSURE[0]);
    await user.unhover(mark);
    await advance(199);
    expect(content.isConnected).toBe(true);
    await user.hover(content);
    await advance(200);
    expect(content.isConnected).toBe(true);
    await user.unhover(content);
    await advance(199);
    expect(content.isConnected).toBe(true);
    await advance(1);
    expect(closed()).toBe(true);
    expect(document.activeElement).toBe(confirm);

    await user.hover(mark);
    expectOpen();
    await user.click(mark);
    await user.unhover(mark);
    await advance(200);
    expectOpen();
    await user.keyboard("{Escape}");
    await advance(200);
    expect(closed()).toBe(true);
    expect(document.activeElement).toBe(mark);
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

  it("lists hand-added connectors on leaving a team for Local, with running work and no offline note", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "team",
      environmentId: TEST_TEAM_A_ENV_ID,
      teamId: TEST_TEAM_A_ID,
      detectedPathVersions: {},
      nativeMcpServers: {
        codex: { "native-only": true, "shared-native": false },
      },
      declarative: {
        providerAccounts: [
          { harnessId: "claude", label: "Team seat", shared: true },
        ],
        cliSelections: {
          claude: { selection: "path", path: null, pinnedVersion: null },
          codex: { selection: "bundled", path: null, pinnedVersion: "1.2.3" },
          droid: {
            selection: "path",
            path: "/opt/droid-cli",
            pinnedVersion: null,
          },
        },
        variables: { TEAM_TOKEN_NAME: "prod" },
        shell: { path: "/bin/bash", args: [] },
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "team-on",
            transport: "stdio",
            command: "team-on",
            enabled: true,
            sourceLabel: "host_override",
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "team-off",
            transport: "stdio",
            command: "team-off",
            enabled: false,
            sourceLabel: "host_override",
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "native-only",
            transport: "stdio",
            command: "native-only",
            enabled: true,
            sourceLabel: "native_config",
          },
          {
            scope: "environment",
            name: "shared-removed",
            transport: "http",
            url: "https://shared.example",
            enabledByHarness: { codex: true },
          },
          {
            scope: "environment",
            name: "shared-native",
            transport: "http",
            url: "https://native.example",
            enabledByHarness: { codex: true },
          },
        ],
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

    expect(
      reviewCells(await screen.findByTestId("one-plan-move-review-body")),
    ).toEqual([
      ["Who can reach this computer", "Members of Alpha→Only you"],
      [
        "Removed from this Mac",
        [
          "Claude Code",
          "Account: Team seat",
          "No longer uses the Claude Code installed on this Mac",
        ],
        [
          "Codex",
          "No longer uses version 1.2.3",
          "Connectors: team-on, team-off (off)",
        ],
        ["Droid", "No longer uses /opt/droid-cli"],
        ["Variables", "TEAM_TOKEN_NAME"],
        ["Shell", "/bin/bash"],
        ["Connectors", "shared-removed"],
      ],
    ]);
    expect(screen.queryByTestId("one-plan-move-offline-note")).toBeNull();
    expect(
      await screen.findByText("2 agents are running and will stop."),
    ).toBeTruthy();
    expect(screen.getByTestId("one-plan-move-footer-note").textContent).toBe(
      `Team settings and credentials are cleared from ${TEST_HOST_NAME}.`,
    );

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    await waitFor(() =>
      expect(mounted.messengerCalls()).toContainEqual(
        expect.objectContaining({ method: "environment.move.execute" }),
      ),
    );
    expect(mounted.acceptances).toHaveLength(1);
    expect(Object.hasOwn(mounted.acceptances[0] ?? {}, "commitNow")).toBe(
      false,
    );
  });

  it.each(["legacy", "viewer", "editor"] as const)(
    "reclaims an offline team computer as %s with a stored claim and no host RPC",
    async (role) => {
      const page = namedComputerPage();
      const owner = { kind: "team" as const, teamId: TEST_TEAM_A_ID };
      const source: DirectoryPage["authorized"][number] = {
        ...page.authorized[0],
        owner,
        name: "Production",
        isDefault: false,
        role,
        audience: "chosen" as const,
        capabilities: ["read", "useComputer"],
      };
      const environmentId =
        role === "legacy" ? TEST_TEAM_A_ENV_ID : source.environmentId;
      const teamA = makeEnvironmentDescriptor({
        environmentId,
        ownerId: TEST_TEAM_A_ID,
        label: "Alpha",
      });
      const storedSource: MoveStoredTeamSource = {
        environment: makeCloudSnapshot({
          kind: "team",
          environmentId,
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
        ...(role === "legacy"
          ? {}
          : {
              named: {
                page: {
                  ...page,
                  owners: [{ ...page.owners[0], owner, seatId: "seat" }],
                  authorized: [source],
                },
                registration: () => 1,
                executeMinor: 1,
              },
            }),
        snapshot: null,
        destSnapshot: null,
        storedSourceTeamSnapshot: storedSource,
        environments: [personalDescriptor(1), teamA],
        registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
        online: false,
        handshook: false,
        activeTurns: 0,
      });

      if (role === "legacy")
        openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
      else {
        openFor({
          hostId: TEST_HOST_ID,
          from: "team",
          sourceEnvironmentId: environmentId,
          to: null,
        });
        fireEvent.click(await screen.findByText("Local"));
      }

      const depart = await screen.findByTestId("one-plan-move-section-depart");
      expect(
        within(depart).getByText("Removed from this computer"),
      ).toBeTruthy();
      expect(screen.getByTestId("one-plan-move-offline-note").textContent).toBe(
        `Removed when ${TEST_HOST_NAME} is next online`,
      );
      expect(screen.getByText("Running agents will stop.")).toBeTruthy();
      expect(mounted.messengerCalls()).toEqual([]);

      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
      fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));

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
    },
  );

  it("refreshes and uses placement re-read on offline team_to_local malformed 201 without valid acceptanceId", async () => {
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
        items: [],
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
      acceptanceResponder: () => ({
        status: 201,
        body: { acceptanceId: "not-a-uuid", broken: true },
      }),
      // Host is absent from every cloud environment list: the claim committed to Local.
      hostsByEnvironmentId: {
        [TEST_PERSONAL_ENV_ID]: [],
        [TEST_TEAM_A_ENV_ID]: [],
      },
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
    await screen.findByTestId("one-plan-move-confirm");
    const readsBefore = mounted.environmentListReads();

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    await waitFor(() =>
      expect(mounted.environmentListReads()).toBeGreaterThan(readsBefore),
    );
    // Re-read saw the computer is already Local, so it switches to the Local picker without showing a failure.
    await waitFor(() =>
      expect(useOnePlanMoveStore.getState().request).toMatchObject({
        hostId: TEST_HOST_ID,
        from: "local",
        to: null,
      }),
    );
    expect(screen.queryByTestId("one-plan-move-error")).toBeNull();
    expect(mounted.verdictRequests).toEqual([]);
  });

  it.each([
    { response: "malformed", firstOutcome: "local", secondOutcome: null },
    {
      response: "malformed",
      firstOutcome: "still_team",
      secondOutcome: "local",
    },
    {
      response: "malformed",
      firstOutcome: "still_team",
      secondOutcome: "still_team",
    },
    { response: 502, firstOutcome: "local", secondOutcome: null },
    { response: 504, firstOutcome: "still_team", secondOutcome: "local" },
    { response: "lost", firstOutcome: "local", secondOutcome: null },
    { response: "lost", firstOutcome: "still_team", secondOutcome: "local" },
  ] as const)(
    "checks fresh lists after a $response claim response with Team A cached (first=$firstOutcome, second=$secondOutcome)",
    async ({ response, firstOutcome, secondOutcome }) => {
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
          items: [],
        }),
        hostOverrides: [],
      };
      const teamHostRow = {
        hostId: TEST_HOST_ID,
        hostName: TEST_HOST_NAME,
        hostKind: "personal",
        reportedAt: null,
        online: false,
        purgePending: false,
        items: [],
      };
      let claimAttempt = 0;
      const readsByAttempt = new Map<number, Set<string>>();
      const expectedReads = new Set([TEST_PERSONAL_ENV_ID, TEST_TEAM_A_ENV_ID]);
      let activeOutcome: "local" | "still_team" = firstOutcome;
      let releaseFreshLists = (): void => undefined;
      let freshListsGate = new Promise<void>((resolve) => {
        releaseFreshLists = resolve;
      });

      const mounted = mountRoutesDialog({
        snapshot: null,
        destSnapshot: null,
        storedSourceTeamSnapshot: storedSource,
        environments: [personalDescriptor(1), teamA],
        registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
        online: false,
        handshook: false,
        activeTurns: 0,
        warmSidebarCache: true,
        acceptanceResponder: () => {
          claimAttempt += 1;
          if (response === "lost") throw new Error("Lost claim response");
          if (typeof response === "number") {
            return { status: response, body: null };
          }
          return {
            status: 201,
            body: { acceptanceId: "not-a-uuid", broken: true },
          };
        },
        onHostListRequest: (envId) => {
          if (claimAttempt === 0) {
            return envId === TEST_TEAM_A_ENV_ID ? [teamHostRow] : [];
          }
          const reads = readsByAttempt.get(claimAttempt) ?? new Set<string>();
          reads.add(envId);
          readsByAttempt.set(claimAttempt, reads);
          const gate = freshListsGate;
          const outcomeForRequest = activeOutcome;
          return gate.then(() =>
            outcomeForRequest === "still_team" && envId === TEST_TEAM_A_ENV_ID
              ? [teamHostRow]
              : [],
          );
        },
      });

      // Wait until the sidebar-equivalent cache has Team A populated with TEST_HOST_ID.
      await screen.findByTestId("warm-sidebar-ready");

      openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
      const confirmBtn = await screen.findByTestId("one-plan-move-confirm");
      fireEvent.click(confirmBtn);

      // While fresh post-acceptance lists are held, stale warm Team A cache must NOT produce a refusal or re-enable Confirm.
      await waitFor(() => expect(readsByAttempt.get(1)).toEqual(expectedReads));
      expect(mounted.acceptances).toHaveLength(1);
      expect(screen.queryByTestId("one-plan-move-error")).toBeNull();
      expect(
        screen.getByTestId("one-plan-move-confirm").hasAttribute("disabled"),
      ).toBe(true);
      expect(useOnePlanMoveStore.getState().request).toMatchObject({
        hostId: TEST_HOST_ID,
        from: "team",
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
      ).toBe(false);
      expect(mounted.messengerCalls()).toEqual([]);
      releaseFreshLists();
      if (firstOutcome === "local") {
        await waitFor(() =>
          expect(useOnePlanMoveStore.getState().request).toMatchObject({
            hostId: TEST_HOST_ID,
            from: "local",
            to: null,
          }),
        );
        expect(screen.queryByTestId("one-plan-move-error")).toBeNull();
        expect(mounted.acceptances).toHaveLength(1);
        expect(mounted.verdictRequests).toEqual([]);
        expect(mounted.messengerCalls()).toEqual([]);
        expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
        return;
      }

      const firstErr = await screen.findByTestId("one-plan-move-error");
      expect(firstErr.textContent).toBe("The settings request was refused.");
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
      ).toBe(false);
      await waitFor(() =>
        expect(
          screen.getByTestId("one-plan-move-confirm").hasAttribute("disabled"),
        ).toBe(false),
      );
      // No automatic resubmission after settling on refusal.
      expect(mounted.acceptances).toHaveLength(1);

      // Explicit second Confirm in the same opening (without closing) with a fresh held list gate.
      activeOutcome = secondOutcome;
      freshListsGate = new Promise<void>((resolve) => {
        releaseFreshLists = resolve;
      });
      fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

      await waitFor(() => expect(readsByAttempt.get(2)).toEqual(expectedReads));
      expect(mounted.acceptances).toHaveLength(2);
      expect(screen.queryByTestId("one-plan-move-error")).toBeNull();
      expect(
        screen.getByTestId("one-plan-move-confirm").hasAttribute("disabled"),
      ).toBe(true);
      expect(useOnePlanMoveStore.getState().request).toMatchObject({
        hostId: TEST_HOST_ID,
        from: "team",
      });

      releaseFreshLists();
      if (secondOutcome === "local") {
        await waitFor(() =>
          expect(useOnePlanMoveStore.getState().request).toMatchObject({
            hostId: TEST_HOST_ID,
            from: "local",
            to: null,
          }),
        );
        expect(screen.queryByTestId("one-plan-move-error")).toBeNull();
      } else {
        const secondErr = await screen.findByTestId("one-plan-move-error");
        expect(secondErr.textContent).toBe("The settings request was refused.");
        await waitFor(() =>
          expect(
            screen
              .getByTestId("one-plan-move-confirm")
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
        ).toBe(false);
      }
      expect(mounted.acceptances).toHaveLength(2);
      expect(mounted.verdictRequests).toEqual([]);
      expect(mounted.messengerCalls()).toEqual([]);
    },
  );

  it("uses exact verdict lookup on offline team_to_local null/mismatched commit with valid acceptanceId, and falls back to placement re-read before displaying failure", async () => {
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
        items: [],
      }),
      hostOverrides: [],
    };

    const expectedVerdict = {
      pathname: `/api/v3/hosts/${TEST_HOST_ID}/move-acceptances/${TEST_ACCEPTANCE_ID}`,
      params: {
        direction: "team_to_local",
        expectedSharingGeneration: "2",
        sourceEnvironmentId: TEST_TEAM_A_ENV_ID,
      },
    };
    // 1) commit: null with valid acceptanceId + committed verdict completes cleanly.
    const committedMount = mountRoutesDialog({
      snapshot: null,
      destSnapshot: null,
      storedSourceTeamSnapshot: storedSource,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      online: false,
      handshook: false,
      activeTurns: 0,
      acceptanceResponder: (body) => ({
        status: 201,
        body: {
          acceptanceId: TEST_ACCEPTANCE_ID,
          expiresAt: "2026-12-18T00:10:00.000Z",
          planHash: body.expectedPlanHash,
          requiresExecutableWrite: false,
          commit: null,
        },
      }),
      verdictResponder: () => ({
        status: 200,
        body: {
          state: "consumed",
          acceptanceId: TEST_ACCEPTANCE_ID,
          result: {
            targetKind: "one_plan",
            commit: {
              acceptanceId: TEST_ACCEPTANCE_ID,
              direction: "team_to_local",
              sharingGeneration: 3,
              environmentId: null,
              targetEnvironmentId: null,
            },
          },
        },
      }),
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
    await screen.findByTestId("one-plan-move-confirm");
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    fireEvent.click(await screen.findByTestId("move-progress-dialog-done"));
    expect(committedMount.verdictRequests).toEqual([expectedVerdict]);
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(true);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: TEST_HOST_ID,
      hostName: TEST_HOST_NAME,
    });

    cleanup();
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
      placementReadOpening: null,
      relocatedOpening: null,
    });
    useSettingsEnvironmentPickStore.setState({ pick: null, pendingMoves: [] });
    boundary.openedHostTargets = [];

    // 2) Mismatched commit with valid acceptanceId + waiting verdict + host still on Team A -> refreshes, re-reads, then shows failure.
    const stillTeamMount = mountRoutesDialog({
      snapshot: null,
      destSnapshot: null,
      storedSourceTeamSnapshot: storedSource,
      environments: [personalDescriptor(1), teamA],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      online: false,
      handshook: false,
      activeTurns: 0,
      acceptanceResponder: (body) => ({
        status: 201,
        body: {
          acceptanceId: TEST_ACCEPTANCE_ID,
          expiresAt: "2026-12-18T00:10:00.000Z",
          planHash: body.expectedPlanHash,
          requiresExecutableWrite: false,
          commit: {
            acceptanceId: TEST_ACCEPTANCE_ID,
            direction: "team_to_local",
            environmentId: TEST_TEAM_A_ENV_ID,
            targetEnvironmentId: null,
            teamId: TEST_TEAM_A_ID,
            sharingGeneration: 3,
            destRevision: null,
            overrideRevision: "2",
            credentialHandoff: null,
            profileMode: null,
            hostOperations: [],
          },
        },
      }),
      verdictResponder: () => ({ status: 404, body: {} }),
      hostsByEnvironmentId: {
        [TEST_PERSONAL_ENV_ID]: [],
        [TEST_TEAM_A_ENV_ID]: [
          {
            hostId: TEST_HOST_ID,
            hostName: TEST_HOST_NAME,
            hostKind: "personal",
            reportedAt: null,
            online: false,
            purgePending: false,
            items: [],
          },
        ],
      },
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
    await screen.findByTestId("one-plan-move-confirm");
    const readsBefore = stillTeamMount.environmentListReads();

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    const err = await screen.findByTestId("one-plan-move-error");
    expect(err.textContent).toBe("The settings request was refused.");
    expect(stillTeamMount.verdictRequests).toEqual([expectedVerdict]);
    expect(stillTeamMount.environmentListReads()).toBeGreaterThan(readsBefore);
    expect(
      useOnePlanMoveStore.getState().keptLocalHostIds.has(TEST_HOST_ID),
    ).toBe(false);
  });

  it("keeps live non-claim team_to_local malformed 201 as unavailable without verdict lookup or placement refresh", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "team",
      environmentId: TEST_TEAM_A_ENV_ID,
      teamId: TEST_TEAM_A_ID,
      detectedPathVersions: {},
      declarative: { variables: { TEAM_ONLY: "1" } },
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
      activeTurns: 0,
      acceptanceResponder: () => ({
        status: 201,
        body: { acceptanceId: TEST_ACCEPTANCE_ID, broken: true },
      }),
    });

    openFor({ hostId: TEST_HOST_ID, from: "team", to: { kind: "local" } });
    await screen.findByTestId("one-plan-move-confirm");
    const readsBefore = mounted.environmentListReads();

    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));

    const err = await screen.findByTestId("one-plan-move-error");
    expect(err.textContent).toBeTruthy();
    expect(mounted.verdictRequests).toEqual([]);
    expect(mounted.environmentListReads()).toBe(readsBefore);
    expect(
      mounted
        .messengerCalls()
        .some((c) => c.method === "environment.move.execute"),
    ).toBe(false);
  });

  it.each(["unreachable", "vanished"] as const)(
    "blocks live Personal to Team review when a previously connected host is %s",
    async (status) => {
      const mounted = mountRoutesDialog({
        snapshot: null,
        destSnapshot: null,
        storedSourceTeamSnapshot: null,
        environments: [
          personalDescriptor(1),
          makeEnvironmentDescriptor({
            environmentId: TEST_TEAM_A_ENV_ID,
            ownerId: TEST_TEAM_A_ID,
            label: "Alpha",
          }),
        ],
        registeredOwner: undefined,
        online: false,
        handshook: true,
        activeTurns: 0,
      });
      if (status === "vanished") {
        boundary.scope = hostScopeFixture({
          status,
          host: null,
          hostLabel: TEST_HOST_NAME,
          vanishedHostId: TEST_HOST_ID,
        });
      }
      openFor({
        hostId: TEST_HOST_ID,
        from: "personal",
        to: { kind: "team", teamId: TEST_TEAM_A_ID },
      });

      expect(
        await screen.findByRole("dialog", {
          description: "This computer must be online for this move.",
        }),
      ).toBeTruthy();
      expect(mounted.messengerCalls()).toEqual([]);
      expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
    },
  );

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
    ).toBe(`Removed when ${TEST_HOST_NAME} is next online`);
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

  it("uses a banded dialog with a scrollable body and wrappable selectable CLI paths", async () => {
    const longCliPath =
      "/opt/company/custom-toolchains/nested/directory/bin/antigravity-enterprise-edition";
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: { [longCliPath]: "1.4.2-custom" },
      declarative: {
        cliSelections: {
          antigravity: {
            selection: "custom",
            path: longCliPath,
            pinnedVersion: null,
          },
        },
      },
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
      environments: [
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
        }),
      ],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "team", teamId: TEST_TEAM_A_ID },
    });

    const dialog = await screen.findByTestId("one-plan-move-dialog");
    const body = await screen.findByTestId("one-plan-move-review-body");
    const header = dialog.querySelector("[data-move-review]");
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');

    expect(dialog.getAttribute("data-layout")).toBe("banded");
    expect(dialog.className).toContain("overflow-hidden");
    expect(dialog.className).toContain("flex-col");
    expect(header?.className).toContain("shrink-0");
    expect(footer?.className).toContain("shrink-0");
    expect(body.className).toContain("min-h-0");
    expect(body.className).toContain("overflow-y-auto");
    const table = within(body).getByTestId("one-plan-move-section-replaced");
    expect(table.className).toContain("shrink-0");

    const cliNode = within(body).getByText(longCliPath);
    expect(within(table).getByText("1.4.2-custom")).toBeTruthy();
    expect(within(table).getByText("Managed")).toBeTruthy();
    expect(cliNode.className).toContain("whitespace-pre-wrap");
    expect(table.querySelector("tbody")?.className).toContain("select-text");
  });

  it("collapses long lists of connectors behind Show all and hides unchanged remote access", async () => {
    const user = userEvent.setup();
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        variables: { MOVED_VAR: "moved", EDITOR: "vim" },
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-1",
            transport: "stdio",
            command: "cmd-1",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-2",
            transport: "stdio",
            command: "cmd-2",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-3",
            transport: "stdio",
            command: "cmd-3",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-4",
            transport: "stdio",
            command: "cmd-4",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-5",
            transport: "stdio",
            command: "cmd-5",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-6",
            transport: "stdio",
            command: "cmd-6",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-mcp-7",
            transport: "stdio",
            command: "cmd-7",
            enabled: true,
          },
        ],
      },
    });
    const destSnapshot = makeCloudSnapshot({
      items: [
        {
          kind: "variable",
          key: "EDITOR",
          os: "any",
          value: { value: "code" },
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

    const dialog = await screen.findByTestId("one-plan-move-dialog");
    expect(
      within(dialog).getByText(`Move ${TEST_HOST_NAME} to Personal`),
    ).toBeTruthy();

    const choices = await within(dialog).findByTestId(
      "one-plan-move-section-choices",
    );
    expect(within(choices).getByText("Different in Personal")).toBeTruthy();
    const editor = within(choices).getByRole("radiogroup", { name: "EDITOR" });
    expect(Array.from(editor.children, (cell) => cell.textContent)).toEqual([
      "Use Personal'scode",
      "Keep this Mac'svim",
    ]);

    const stay = within(dialog).getByTestId("one-plan-move-section-stay");
    const claude = within(stay).getByTestId("move-group-claude");
    expect(claude.textContent).toContain("Claude Code");
    expect(claude.textContent).toContain(
      "host-mcp-1, host-mcp-2, host-mcp-3, host-mcp-4, host-mcp-5 and 2 more",
    );
    expect(stay.textContent).not.toContain("host-mcp-6");

    const showAllBtn = within(claude).getByRole("button", {
      name: "Show all · Claude Code · Connectors · Stays the same on this Mac",
    });
    expect(showAllBtn.getAttribute("aria-expanded")).toBe("false");
    await user.click(showAllBtn);
    const expanded = within(claude).getByRole("list", {
      name: "Claude Code · Connectors · Stays the same on this Mac",
    });
    expect(
      within(expanded)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(
      Array.from({ length: 7 }, (_, index) => `host-mcp-${String(index + 1)}`),
    );
    const hideBtn = within(claude).getByRole("button", {
      name: "Show less · Claude Code · Connectors · Stays the same on this Mac",
    });
    expect(hideBtn.getAttribute("aria-expanded")).toBe("true");
    await user.click(hideBtn);
    expect(stay.textContent).not.toContain("host-mcp-6");
    expect(
      within(dialog).queryByTestId("one-plan-move-section-remote-access"),
    ).toBeNull();
  });

  it("keeps Who can reach this computer visible when moving between two same-named teams with different environment ids", async () => {
    mountRoutesDialog({
      snapshot: makeEffectiveSnapshot({
        hostId: TEST_HOST_ID,
        hostOs: "macos",
        bindingKind: "team",
        environmentId: TEST_TEAM_A_ENV_ID,
        teamId: TEST_TEAM_A_ID,
        detectedPathVersions: {},
        declarative: { variables: { SOURCE_VAR: "source" } },
      }),
      destSnapshot: makeCloudSnapshot({
        kind: "team",
        environmentId: TEST_TEAM_B_ENV_ID,
        label: "Alpha",
        teamId: TEST_TEAM_B_ID,
        items: [],
      }),
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(1),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
        }),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_B_ENV_ID,
          ownerId: TEST_TEAM_B_ID,
          label: "Alpha",
        }),
      ],
      registeredOwner: { kind: "team", id: TEST_TEAM_A_ID, name: "Alpha" },
      online: true,
      handshook: true,
      activeTurns: 0,
    });
    openFor({
      hostId: TEST_HOST_ID,
      from: "team",
      to: {
        kind: "team",
        teamId: TEST_TEAM_B_ID,
      },
    });
    await screen.findByTestId("one-plan-move-review-body");
    expect(
      screen.getByTestId("one-plan-move-section-remote-access"),
    ).toBeTruthy();
  });

  it("keeps mixed connector states and shows the lost key alongside the OpenCode toggle", async () => {
    const snapshot = makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "local",
      environmentId: null,
      teamId: null,
      detectedPathVersions: {},
      declarative: {
        cliSelections: {
          antigravity: { selection: "path", path: null, pinnedVersion: null },
        },
        providerEnabled: {
          claude: true,
          codex: true,
          antigravity: true,
          cursor: false,
          opencode: true,
        },
        providerEnvOverrides: {
          cursor: { REGION: "local" },
          opencode: { OPENAI_API_KEY: "local-key" },
        },
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            origin: "local_native",
            sourceKind: "env",
            hidden: false,
          },
        ],
        variables: {
          TEAM_REPLACED_ONE: "local-1",
          TEAM_REPLACED_TWO: "local-2",
          SAME_VAR: "shared",
        },
        mcpServers: [
          {
            scope: "environment",
            name: "wiki",
            transport: "http",
            url: "https://wiki.example",
            enabledByHarness: { claude: true, codex: false },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "host-only-1",
            transport: "stdio",
            command: "cmd-1",
            enabled: true,
            sourceLabel: "native_config",
          },
        ],
      },
    });
    const destSnapshot = makeCloudSnapshot({
      kind: "team",
      environmentId: TEST_TEAM_A_ENV_ID,
      label: "Alpha",
      teamId: TEST_TEAM_A_ID,
      items: [
        {
          kind: "provider_enabled",
          key: "opencode",
          os: "any",
          value: { enabled: false },
        },
        {
          kind: "provider_enabled",
          key: "cursor",
          os: "any",
          value: { enabled: true },
        },
        {
          kind: "env_override",
          key: "cursor:REGION",
          os: "any",
          value: { value: "team" },
        },
        {
          kind: "mcp_server",
          key: "wiki",
          os: "any",
          value: {
            transport: "http",
            url: "https://wiki.example",
            offFor: ["codex"],
          },
        },
        {
          kind: "mcp_server",
          key: "docs",
          os: "any",
          value: {
            transport: "http",
            url: "https://docs.example",
            offFor: ["claude"],
          },
        },
        {
          kind: "variable",
          key: "TEAM_REPLACED_ONE",
          os: "any",
          value: { value: "team-1" },
        },
        {
          kind: "variable",
          key: "TEAM_REPLACED_TWO",
          os: "any",
          value: { value: "team-2" },
        },
        {
          kind: "variable",
          key: "SAME_VAR",
          os: "any",
          value: { value: "shared" },
        },
      ],
    });
    mountRoutesDialog({
      snapshot,
      destSnapshot,
      storedSourceTeamSnapshot: null,
      environments: [
        personalDescriptor(1),
        makeEnvironmentDescriptor({
          environmentId: TEST_TEAM_A_ENV_ID,
          ownerId: TEST_TEAM_A_ID,
          label: "Alpha",
        }),
      ],
      registeredOwner: undefined,
      online: true,
      handshook: true,
      activeTurns: 0,
    });

    openFor({
      hostId: TEST_HOST_ID,
      from: "local",
      to: { kind: "team", teamId: TEST_TEAM_A_ID },
    });

    const dialog = await screen.findByTestId("one-plan-move-dialog");
    expect(
      await within(dialog).findByText(
        "This computer will use Alpha's settings.",
      ),
    ).toBeTruthy();
    expect(
      reviewCells(await screen.findByTestId("one-plan-move-review-body")),
    ).toEqual([
      ["Who can reach this computer", "Only you→Members of Alpha"],
      [
        "Changes to Alpha's settings",
        ["Setting", "Now", "After the move"],
        ["OpenCode", "On", "Off"],
        ["Cursor", "Off", "On"],
        ["TEAM_REPLACED_ONE", "local-1", "team-1"],
        ["TEAM_REPLACED_TWO", "local-2", "team-2"],
        ["OpenCode · OPENAI_API_KEY", "•••", "Not in Alpha"],
        ["Cursor · REGION", "local", "team"],
        ["Antigravity CLI", "PATH", "Managed"],
      ],
      ["From Alpha", ["Connectors", "docs (off for Claude Code)"]],
      [
        "Stays the same on this Mac",
        ["Claude Code", "Connectors: host-only-1"],
        ["Variables", "SAME_VAR"],
        ["Connectors", "wiki (off for Codex)"],
      ],
    ]);
    expect(within(dialog).queryByText(PERSONAL_MOVE_INTRO)).toBeNull();
  });
});

describe("computer placement resolution", () => {
  const personal = personalDescriptor(0);
  const team = makeEnvironmentDescriptor({
    environmentId: TEST_TEAM_A_ENV_ID,
    label: "Alpha",
  });
  it.each([
    { environments: [personal, team], failedFirst: false },
    { environments: [team, personal], failedFirst: true },
  ])(
    "reports a failure despite a pending list (failed first: $failedFirst)",
    ({ environments }) => {
      expect(
        computerPlacement({
          hostId: TEST_HOST_ID,
          environmentsAnswered: true,
          environmentsFailed: false,
          environments,
          hostsByEnvironmentId: new Map(),
          failedEnvironmentIds: new Set([TEST_TEAM_A_ENV_ID]),
        }),
      ).toEqual({ kind: "unknown" });
    },
  );
});

function mountNamedComputer(
  page: DirectoryPage,
  registration: () => number,
  executeMinor: number,
  activeTurns: number,
) {
  const [source, target] = page.authorized;
  return mountRoutesDialog({
    snapshot: makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: "personal",
      environmentId: source.environmentId,
      teamId: null,
      declarative: {},
      detectedPathVersions: {},
    }),
    destSnapshot: makeCloudSnapshot({
      environmentId: target.environmentId,
      label: target.name,
    }),
    environments: [],
    storedSourceTeamSnapshot: null,
    registeredOwner: undefined,
    handshook: true,
    online: true,
    activeTurns,
    named: { page, registration, executeMinor },
  });
}

function openNamedMove(
  page: DirectoryPage,
  registration: () => number,
  executeMinor: number,
) {
  const mounted = mountNamedComputer(page, registration, executeMinor, 0);
  act(() =>
    openEnvironmentComputerMove(TEST_HOST_ID, page.authorized[0].environmentId),
  );
  return mounted;
}

describe("Computer Move from a deletion checklist", () => {
  it("reviews a Personal sibling and sends its exact ID and the source computer’s live count through acceptance and execution", async () => {
    const page = namedComputerPage();
    const mounted = openNamedMove(page, () => 1, 1);
    fireEvent.click(await screen.findByText("Personal / Projects"));
    await screen.findByText(/0 chats stop\./);
    fireEvent.click(screen.getByTestId("one-plan-move-confirm"));
    const target = {
      direction: "personal_to_personal",
      targetEnvironmentId: page.authorized[1].environmentId,
      activeTurns: 0,
    };
    await waitFor(() =>
      expect(
        mounted
          .messengerCalls()
          .find((call) => call.method === "environment.move.execute")?.params,
      ).toMatchObject(target),
    );
    expect(mounted.acceptances).toMatchObject([target]);
    expect(mounted.messengerCalls()).toContainEqual(
      expect.objectContaining({
        method: "environment.previewLocalFacts",
        params: {
          environmentId: page.authorized[0].environmentId,
          subject: { kind: "computer" },
        },
      }),
    );
  });
  it("waits for active turns to finish before a scoped review", async () => {
    const page = namedComputerPage();
    const mounted = mountNamedComputer(page, () => 1, 1, 2);
    act(() =>
      openEnvironmentComputerMove(
        TEST_HOST_ID,
        page.authorized[0].environmentId,
      ),
    );
    fireEvent.click(await screen.findByText("Personal / Projects"));
    await screen.findByText("Still working.");
    expect(screen.queryByTestId("one-plan-move-confirm")).toBeNull();
    expect(mounted.acceptances).toEqual([]);
  });
  it("does not accept a plan after re-registration", async () => {
    let generation = 1;
    const mounted = openNamedMove(namedComputerPage(), () => generation, 1);
    fireEvent.click(await screen.findByText("Personal / Projects"));
    const confirm = await screen.findByTestId("one-plan-move-confirm");
    generation++;
    fireEvent.click(confirm);
    await screen.findByTestId("one-plan-move-stale-banner");
    expect(mounted.acceptances).toEqual([]);
  });
  it("does not send a sibling preview to a host at execute 1.0", async () => {
    const mounted = openNamedMove(namedComputerPage(), () => 1, 0);
    fireEvent.click(await screen.findByText("Personal / Projects"));
    await screen.findByTestId("one-plan-move-needs-update");
    expect(mounted.messengerCalls().map((call) => call.method)).not.toContain(
      "host.effectiveSettings.read",
    );
  });
  it("does not offer an Editor destination missing moveComputerIn", async () => {
    const page = namedComputerPage();
    page.authorized[1].capabilities = ["read", "useComputer"];
    openNamedMove(page, () => 1, 1);
    await screen.findByText("Personal / Default");
    expect(screen.queryByText("Personal / Projects")).toBeNull();
  });
});

it("only opens a named Move review after the person connects the newly registered computer", async () => {
  const page = namedComputerPage();
  const destination = page.authorized[1];
  destination.capabilities = [...destination.capabilities, "installComputer"];
  const mounted = mountNamedComputer(page, () => 1, 1, 0);
  act(() => useAddHostDialogStore.getState().openDialog([]));
  fireEvent.keyDown(
    await screen.findByRole("combobox", { name: "Connect to" }),
    { key: "ArrowDown" },
  );
  const option = await screen.findByRole("option", {
    name: "Personal / Projects",
  });
  fireEvent.focus(option);
  fireEvent.keyDown(option, { key: "Enter" });
  expect(
    await screen.findByText(
      "Studio Mac will use Projects’s settings and sign-ins.",
    ),
  ).toBeTruthy();
  const connect = screen.getByRole("button", { name: "Connect" });
  await waitFor(() => expect(connect.hasAttribute("disabled")).toBe(false));
  expect(useOnePlanMoveStore.getState().request).toBeNull();
  fireEvent.click(connect);
  await screen.findByTestId("one-plan-move-review-body");
  expect(useOnePlanMoveStore.getState().request).toMatchObject({
    hostId: TEST_HOST_ID,
    from: "personal",
    to: { kind: "personal", environmentId: destination.environmentId },
  });
  expect(mounted.acceptances).toHaveLength(0);
});
