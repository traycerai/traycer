// Which source a Personal-group page reads is `PersonalPageFrame`'s rule, one
// per pick. The pages and Settings boundary are real; the window's host is a
// client over a recording messenger, so the reads it sends are what is asserted.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
const cloudViewerId = vi.hoisted((): { current: string } => ({
  current: "user-me",
}));
const useBoundaryHostBinding = vi.hoisted((): { current: boolean } => ({
  current: false,
}));
const physicalOwnership = vi.hoisted(() => ({
  hostId: null as string | null,
  registry: "missing" as "personal" | "team" | "missing" | "error",
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => physicalOwnership.hostId,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data:
      physicalOwnership.registry === "error"
        ? undefined
        : {
            hosts:
              physicalOwnership.hostId === null ||
              physicalOwnership.registry === "missing"
                ? []
                : [
                    {
                      hostId: physicalOwnership.hostId,
                      owner:
                        physicalOwnership.registry === "team"
                          ? { kind: "team", id: "team-a", name: "Acme" }
                          : { kind: "personal", id: "user-me", name: "Me" },
                    },
                  ],
          },
    isError: physicalOwnership.registry === "error",
  }),
}));
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const useHostScope = () => hostScopeFixture(scopeOverrides.current);
    return {
      ...actual,
      useHostScope,
      usePersonalHostScope: useHostScope,
      usePersonalComputerScope: useHostScope,
      useHostScopeFor: useHostScope,
    };
  },
);
const windowHost = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    auth: {
      chosenSignIn: () => ChosenSignIn;
      currentAuthEra: () => {
        readonly identity: string | null;
        readonly credentialGeneration: number;
      };
      environmentCloud: () => EnvironmentCloud;
      listEnvironments: () => Promise<EnvironmentDirectoryResult>;
      skillsRequest: (
        route: SkillsRoute,
        body: object,
        expectedUserId: string,
      ) => Promise<SkillsRequestResult>;
      getRequestContextProvider: () => {
        onChange: (listener: () => void) => () => void;
        onBearerRotated: (listener: () => void) => () => void;
        onSessionVerified: (listener: () => void) => () => void;
      };
      botConnectorSettings: (
        request: BotConnectorSettingsRequest,
      ) => Promise<BotConnectorSettingsResult>;
    } | null;
    fakeAuthn: FakeEnvironmentAuthn | null;
  } => ({ client: null, auth: null, fakeAuthn: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostDirectory: () => ({ findById: () => null }),
    useHostClient: () => {
      if (windowHost.client === null) throw new Error("no window host");
      return windowHost.client;
    },
    useHostBinding: () => {
      const binding = useBoundaryHostBinding.current
        ? actual.useHostBinding()
        : null;
      return (
        binding ?? { hostClient: windowHost.client, auth: windowHost.auth }
      );
    },
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => cloudViewerId.current,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return {
    ...actual,
    useHostClientForHostId: (hostId: string) =>
      useBoundaryHostBinding.current
        ? (actual.useHostClientForHostId(hostId) ?? windowHost.client)
        : windowHost.client,
  };
});
vi.mock(
  "@/hooks/providers/use-cloud-provider-api-key-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/providers/use-cloud-provider-api-key-query")
      >();
    return {
      ...actual,
      useCloudProviderKeyScope: () => ({
        viewerId: cloudViewerId.current,
        identityGeneration: 0,
        environmentId: "env-personal",
        canEdit: true,
      }),
      useCloudProviderApiKeyQuery: () => ({
        data: {
          providers: [],
          removedProfiles: [],
          accountAliases: [],
          providerKeys: [],
        },
        isPending: false,
        fetchStatus: "idle",
      }),
    };
  },
);

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import {
  settingPreviewRequestSchema,
  settingCommitRequestSchema,
} from "@traycer/protocol/environment/settings-codecs";
import type {
  SettingCommitRequest,
  ShareScope,
} from "@traycer/protocol/environment/environment-settings";
import { useConfigurationSource } from "../../environment/configuration-source";
import { SecretsSettingsPanel } from "../../panels/secrets-settings-panel";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  createDefaultFallbackPolicy,
  type FallbackPolicy,
} from "@traycer/protocol/host/fallback-policy";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import {
  configurationItem,
  mountPersonalProvidersThroughBoundary,
  registerBorrowableRemoteSession,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamLoginStartedAnswer,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { ScopedProviderSignIn } from "../../environment/scoped-provider-sign-in";
import { VariableSharing } from "../../environment/scoped-variable";
import {
  teamProviderProfile,
  personalClaudeSignInHandlers,
} from "@/components/settings/environment/__tests__/team-providers-test-support";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import { seededRoutingPolicy } from "@/components/settings/model-routing/routing-draft";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SettingsSectionId } from "@/lib/settings-sections";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  createFakeEnvironmentAuthn,
  type FakeEnvironmentAuthn,
} from "@/components/settings/environment/__tests__/environment-authn-test-support";

const HOST_ID = "host-a";
/** The window host's scope status; a case sets it before it mounts. */
let windowScopeStatus: "ready" | "unreachable" | "vanished" = "ready";
const WINDOW_METHODS = [
  "environment.status",
  "environment.configuration.mcpServers.list",
  "config.shell.get",
  "config.shell.set",
  "config.shell.reset",
  "config.shell.add",
  "config.shell.remove",
  "config.shell.revertArgs",
  "config.shell.listDetected",
  "config.shell.probe",
  "config.env.list",
  "config.env.set",
  "config.env.delete",
];

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  cloudViewerId.current = "user-me";
  useBoundaryHostBinding.current = false;
  physicalOwnership.hostId = null;
  physicalOwnership.registry = "missing";
  windowScopeStatus = "ready";
  windowHost.fakeAuthn?.restore();
  windowHost.client = null;
  windowHost.auth = null;
  windowHost.fakeAuthn = null;
  useAuthStore.setState({ status: "signed-out" });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

const environments = {
  environments: [
    {
      environmentId: "env-personal",
      ownerKind: "user" as const,
      ownerId: "user-me",
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner" as const,
      kind: "personal" as const,
      hostCount: 1,
      providerHandle: null,
    },
    {
      environmentId: "env-team",
      ownerKind: "organization" as const,
      ownerId: "team-a",
      roomId: "room-team",
      label: "Acme",
      effectiveRole: "admin" as const,
      kind: "team" as const,
      hostCount: 1,
      providerHandle: "handle-a",
    },
  ],
};

/** One agent with a profile that is signed out on this computer. */
const PROVIDERS_LIST = {
  providers: [
    {
      ...provider("claude-code", [
        {
          ...profile("work", "managed"),
          label: "Work",
          auth: {
            status: "unauthenticated" as const,
            badgeText: null,
            label: null,
            detail: null,
          },
        },
      ]),
      loginCapability: {
        oauthArgs: ["auth", "login"],
        token: null,
        codePaste: null,
        terminalLogin: null,
        remoteSafe: null,
        selfOpensBrowser: null,
      },
    },
  ],
  native: null,
};

const HOST_READS = ["config.shell.get"];

function fallbackItem(
  policy: FallbackPolicy,
  revision: number,
): EnvironmentConfigurationItem {
  return {
    kind: "fallback_policy",
    key: "fallback",
    os: null,
    value: { document: policy },
    revision,
    updatedAt: 1,
    writtenBy: { source: "live", hostId: null, hostName: null },
  };
}

/** Personal's model routing page, with the service answering as `handlers` say. */
function mountPersonalRouting(
  handlers: Partial<MockHandlerMap<HostRpcRegistry>>,
) {
  physicalOwnership.hostId = HOST_ID;
  physicalOwnership.registry = "personal";
  return mountSection({
    section: "fallback",
    page: (
      <TooltipProvider>
        <FallbackSettingsPanel />
      </TooltipProvider>
    ),
    pick: { kind: "personal" },
    methods: WINDOW_METHODS,
    status: () => environmentStatusFixture({ principal: { kind: "personal" } }),
    extraHandlers: handlers,
  });
}

const routingSwitch = () =>
  screen.findByRole("switch", { name: "Model routing" });

interface Mounted {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly sent: (method: string) => unknown[];
  readonly skillsRequests: () => {
    readonly route: SkillsRoute;
    readonly body: object;
    readonly expectedUserId: string;
  }[];
  readonly rerender: () => void;
}

function mountPage(options: {
  readonly pick: EnvironmentPick;
  readonly methods: readonly string[] | null;
  readonly status: () =>
    | EnvironmentStatusResponseV14
    | Promise<EnvironmentStatusResponseV14>;
  readonly extraHandlers?: Partial<MockHandlerMap<HostRpcRegistry>>;
  /** Variables & shells reads the cloud on Personal; pass a section that keeps the window host's pages. */
  readonly section?: SettingsSectionId;
}): Mounted {
  return mountSection({
    ...options,
    section: options.section ?? "shell",
    page: <ShellSettingsPanel />,
  });
}

function mountSection(options: {
  readonly personalCount?: number;
  readonly answer?: (request: EnvironmentTransportRequest) => object;
  readonly section: SettingsSectionId;
  readonly page: ReactNode;
  readonly pick: EnvironmentPick;
  /** `null` records nothing: no handshake has completed yet. */
  readonly methods: readonly string[] | null;
  readonly status: () =>
    | EnvironmentStatusResponseV14
    | Promise<EnvironmentStatusResponseV14>;
  readonly extraHandlers?: Partial<MockHandlerMap<HostRpcRegistry>>;
}): Mounted {
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.status": options.status,
    "environment.list": () => environments,
    "environment.configuration.items": () => ({ items: [] }),
    "providers.fallbackPolicy.get": () => ({
      policy: { ...createDefaultFallbackPolicy(), enabled: true },
      storedPolicyUnreadable: false,
      inFlightCount: 0,
      source: "own",
    }),
    "environment.configuration.mcpServers.list": () => ({ servers: [] }),
    "environment.host.list": () => ({ hosts: [] }),
    "providers.list": () => PROVIDERS_LIST,
    "environment.members": () => ({
      members: [],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    }),
    ...options.extraHandlers,
  };
  const fakeAuthn = createFakeEnvironmentAuthn(handlers);
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-source",
    handlers,
  });
  const entry = hostEntryFixture(HOST_ID);
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(entry);
  windowHost.client = client;
  const listed: unknown[] = [];
  const skillsRequests: {
    readonly route: SkillsRoute;
    readonly body: object;
    readonly expectedUserId: string;
  }[] = [];
  // The fake authn has no route for this read, so it is answered and recorded here.
  const hostLists: unknown[] = [];
  windowHost.auth = {
    chosenSignIn: () => ({
      userId: "user-me",
      identityGeneration: 0,
      accountGeneration: 0,
      sessionFamily: null,
    }),
    currentAuthEra: () => ({ identity: "user-me", credentialGeneration: 0 }),
    environmentCloud: () => ({
      ...fakeAuthn.cloud,
      transport: (request) => {
        const url = new URL(request.url);
        if (options.answer && url.pathname.includes("/settings")) {
          const response = options.answer(request);
          return Promise.resolve({
            status: response instanceof Response ? response.status : 200,
            text: JSON.stringify(response),
          });
        }
        const route = /\/environments\/([^/]+)\/hosts$/u.exec(url.pathname);
        if (route === null || !url.searchParams.has("include")) {
          return fakeAuthn.cloud.transport(request);
        }
        hostLists.push({ environmentId: decodeURIComponent(route[1]) });
        return Promise.resolve({
          status: 200,
          text: JSON.stringify({ hosts: [] }),
        });
      },
    }),
    listEnvironments: () => {
      listed.push({});
      return Promise.resolve({ kind: "ok" as const, list: environments });
    },
    skillsRequest: (route, body, expectedUserId) => {
      skillsRequests.push({ route, body, expectedUserId });
      const answer =
        route === "list"
          ? { reviewer: false, newSkillsMode: "self_evolving", skills: [] }
          : { skills: [] };
      return Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify(answer),
      });
    },
    getRequestContextProvider: () => ({
      onChange: () => () => undefined,
      onBearerRotated: () => () => undefined,
      onSessionVerified: () => () => undefined,
    }),
    botConnectorSettings: (request) =>
      request.op === "usage.list"
        ? emptyConnectorUsage(request.environmentId)
        : Promise.resolve({ kind: "not_found" }),
  };
  windowHost.fakeAuthn = fakeAuthn;
  if (options.methods !== null) {
    recordNegotiatedHostManifest(
      HOST_ID,
      Object.fromEntries(
        options.methods.map((method) => [
          method,
          method === "providers.list"
            ? { major: 10, minor: 20 }
            : { major: 1, minor: method === "environment.status" ? 1 : 0 },
        ]),
      ),
    );
  }
  scopeOverrides.current = {
    host: hostScopeOptionFixture({ hostId: HOST_ID, name: "dev-box" }),
    hostId: HOST_ID,
    status: windowScopeStatus,
    client,
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: options.personalCount
      ? personalMetadata(options.personalCount)
      : { userId: "user-me", username: "user-me" },
  });
  useSettingsEnvironmentPickStore.setState({ pick: options.pick });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const view = () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <PersonalPageFrame section={options.section}>
          {options.page}
        </PersonalPageFrame>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const rendered = render(view());
  return {
    queryClient,
    messenger,
    skillsRequests: () => skillsRequests,
    rerender: () => rendered.rerender(view()),
    sent: (method) => [
      ...(method === "environment.list" ? listed : []),
      ...(method === "environment.host.list" ? hostLists : []),
      ...fakeAuthn.paramsOf(method),
      ...messenger.calls
        .filter((call) => call.method === method)
        .map((call) => call.params),
    ],
  };
}

function expectNoHostReads(mounted: Mounted): void {
  for (const method of HOST_READS) {
    expect(mounted.sent(method)).toHaveLength(0);
  }
}

const studioId = "env_00000000000000000000000002";
const defaultId = directory.authorized[0].environmentId;
const personalCapabilities = [
  "read",
  "readSettings",
  "shareFrom",
  "shareInto",
  "changeSettings",
  "disconnectHere",
];
function personalMetadata(count: number) {
  const owner = { kind: "personal", userId: "user-me" };
  const entry = {
    ...directory.authorized[0],
    owner,
    role: "owner",
    audience: "personal",
    capabilities: personalCapabilities,
  };
  const studio = {
    ...entry,
    name: "Studio",
    environmentId: studioId,
    isDefault: false,
    orderKey: "b",
  };
  return {
    userId: owner.userId,
    username: owner.userId,
    directory: directoryPageSchema.parse({
      ...directory,
      authorized: count === 1 ? [entry] : [entry, studio],
      owners: [
        {
          ...directory.owners[0],
          owner,
          seatId: null,
          total: count,
          capabilities: ["retireEverywhere"],
        },
      ],
    }),
    scopedMethods: new Map(
      [
        "scoped.item.list",
        "scoped.item.preview",
        "scoped.item.commit",
        "scoped.item.status",
      ].map((method) => [method, { major: 1, minor: 0 }] as const),
    ),
  };
}

function PersonalSource() {
  const source = useConfigurationSource();
  return <span>{source.kind === "host" ? "host" : source.environmentId}</span>;
}
const personalWindow = {
  pick: { kind: "personal" } as const,
  methods: WINDOW_METHODS,
  status: () => environmentStatusFixture({ principal: { kind: "personal" } }),
};

it("keeps the window host's Secrets page for a single Personal Default", async () => {
  mountSection({
    ...personalWindow,
    section: "secrets",
    page: <PersonalSource />,
    personalCount: 1,
  });
  await screen.findByText("host");
});

it.each([1, 2])(
  "shows Default variable sharing only with a sibling (%i Personal environments)",
  async (count) => {
    const variable = configurationItem({
      kind: "variable",
      key: "LABEL",
      os: "any",
      value: { value: "April" },
    });
    const answer = () => ({
      items: [
        {
          os: "any",
          state: "following",
          source: null,
          itemRevision: "1",
          kind: "variable",
          key: variable.key,
        },
      ],
    });
    const shell = mountSection({
      ...personalWindow,
      section: "shell",
      page: (
        <VariableSharing entry={{ ...variable, storedKey: variable.key }} />
      ),
      personalCount: count,
      answer,
    });
    await waitFor(() =>
      expect(
        shell.queryClient
          .getQueriesData({ queryKey: ["scoped-items"] })
          .map(([, data]) => data),
      ).toEqual([answer()]),
    );
    if (count === 2) await screen.findByRole("button", { name: "Who gets it" });
    else
      expect(screen.queryByRole("button", { name: "Who gets it" })).toBeNull();
  },
);

function signInPage() {
  const profile = teamProviderProfile({
    profileId: "id",
    label: "Work",
    authStatus: "authenticated",
    personNotice: null,
    apiKeyConfigured: false,
  });
  return (
    <ScopedProviderSignIn provider="Claude" itemKey="Work" profile={profile} />
  );
}

it.each([1, 2])(
  "shows Default sign-in sharing only with a sibling (%i Personal environments)",
  async (count) => {
    mountSection({
      ...personalWindow,
      section: "providers",
      page: signInPage(),
      personalCount: count,
      answer: () => ({
        items: [
          {
            os: "any",
            state: "following",
            source: null,
            itemRevision: "1",
            kind: "managed_profile",
            key: "Work",
          },
        ],
      }),
    });
    await screen.findByRole("button", { name: "Disconnect here" });
    expect(Boolean(screen.queryByRole("button", { name: "Who gets it" }))).toBe(
      count === 2,
    );
  },
);

const sharedScope = {
  kind: "fixed",
  environmentIds: [defaultId, studioId],
} as const;
const localScope = { kind: "here", environmentId: defaultId } as const;
function mountCredential(
  kind: "secret" | "managed_profile",
  options: {
    scope: ShareScope | null;
    retirement?: "conflict" | "refused" | "extra" | "fixed" | "unchanged";
  },
) {
  const commits: SettingCommitRequest[] = [];
  const previews: string[] = [];
  const scope = options.scope ?? localScope;
  const item = {
    key: kind === "secret" ? "STUDIO_DEMO" : "Work",
    kind,
    os: "any",
    itemRevision: "1",
    state: "following",
    source: {
      kind: kind === "secret" ? "secret" : "profile",
      sourceId: "source",
      scope,
      scopeGeneration: "1",
      version: "1",
    },
  };
  function answer(request: EnvironmentTransportRequest) {
    const path = new URL(request.url).pathname;
    const root = "/api/v3/environments/" + defaultId + "/settings";
    if (path === root) {
      if (commits.at(-1)?.action === "retire") return { items: [] };
      return { items: [options.scope ? item : { ...item, source: null }] };
    }
    if (path === root + "/commit") {
      const commit = settingCommitRequestSchema.parse(request.body);
      commits.push(commit);
      item.itemRevision = String(Number(item.itemRevision) + 1);
      item.state = commit.action === "remove" ? "absent" : "following";
      if (commit.action === "replace") item.source.version = item.itemRevision;
      return {
        kind: "applied",
        receiptId: "receipt",
        operationId: commit.operation.operationId,
        effectIds: [],
      };
    }
    if (path !== root + "/preview")
      throw new Error("Unexpected settings route");
    const { operation, action } = settingPreviewRequestSchema.parse(
      request.body,
    );
    previews.push(action);
    const fault = action === "retire" ? options.retirement : undefined;
    if (fault === "refused") return new Response(null, { status: 403 });
    const targets =
      scope.kind === "fixed" && action !== "remove"
        ? scope.environmentIds
        : [defaultId];
    const ids = fault === "extra" ? [defaultId, studioId] : targets;
    const before = ids.map((environmentId) => ({
      target: { ...operation.target, environmentId },
      capabilities: personalCapabilities,
      key: item.key,
      os: null,
      state: item.state,
      itemRevision: item.itemRevision,
      sourceRevision: item.source.version,
      environmentRevision: "4",
      secretVersion: kind === "secret" ? "1" : null,
      grantRevision: "0",
      policyRevision: "1",
      rotationId: null,
      denyFloor: "0",
      computers: [],
      domains: [],
      sandboxes: [],
    }));
    const after = before.map((row) => ({
      ...row,
      state:
        fault !== "unchanged" && (action === "remove" || action === "retire")
          ? "absent"
          : "following",
    }));
    return {
      previewRef: "bound",
      preview: {
        operation,
        source:
          fault === "fixed"
            ? {
                ...item.source,
                scope: { kind: "fixed", environmentIds: [defaultId] },
              }
            : item.source,
        previousScope: options.scope,
        capabilities: personalCapabilities,
        before,
        after,
        conflicts:
          fault === "conflict"
            ? [{ environmentId: defaultId, kind: "name" }]
            : [],
        inverseOf: null,
      },
    };
  }
  mountSection({
    ...personalWindow,
    section: kind === "secret" ? "secrets" : "providers",
    page:
      kind === "managed_profile" ? (
        signInPage()
      ) : (
        <TooltipProvider>
          <SecretsSettingsPanel />
        </TooltipProvider>
      ),
    personalCount: 2,
    answer,
  });
  return { commits, previews };
}

it.each([
  [null, "retire"],
  [localScope, "retire"],
  [sharedScope, "remove"],
  [{ kind: "fixed", environmentIds: [defaultId] }, "remove"],
  [{ kind: "includingFuture" }, "remove"],
] as const)(
  "disconnects a sign-in with scope %j using %s",
  async (scope, action) => {
    const { commits } = mountCredential("managed_profile", { scope });
    const button = { name: "Disconnect here" };
    fireEvent.click(await screen.findByRole("button", button));
    await waitFor(() =>
      expect(screen.queryByRole("button", button)).toBeNull(),
    );
    expect(commits).toMatchObject([
      {
        action,
        scope: localScope,
        key: "Work",
      },
    ]);
  },
);

it("keeps shared sign-out behind the owner's confirmation", async () => {
  const { commits } = mountCredential("managed_profile", {
    scope: sharedScope,
  });
  const button = { name: "Sign out everywhere" };
  fireEvent.click(await screen.findByRole("button", button));
  const dialog = await screen.findByRole("dialog", {
    name: "Sign out of Claude everywhere?",
  });
  expect(commits).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole("button", button));
  await waitFor(() =>
    expect(commits).toMatchObject([{ action: "retire", scope: sharedScope }]),
  );
});

it.each(["refused", "conflict", "extra", "fixed", "unchanged"] as const)(
  "falls back to a fresh local disconnect when a sign-in retirement preview is %s",
  async (retirement) => {
    const { previews, commits } = mountCredential("managed_profile", {
      scope: null,
      retirement,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Disconnect here" }),
    );
    await waitFor(() =>
      expect(commits).toMatchObject([{ action: "remove", scope: localScope }]),
    );
    expect(previews).toEqual(["retire", "remove"]);
  },
);

it.each([null, localScope])(
  "deletes a lone secret after confirmation for source %j",
  async (scope) => {
    const { commits } = mountCredential("secret", { scope });
    fireEvent.click(
      await screen.findByRole("button", { name: "Details for STUDIO_DEMO" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await screen.findByText("Remove STUDIO_DEMO?");
    expect(screen.queryByText(/Remove here/)).toBeNull();
    expect(commits).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("No secrets.");
    expect(commits).toMatchObject([
      { action: "retire", scope: localScope, key: "STUDIO_DEMO" },
    ]);
    expect(screen.queryByText("Use shared value")).toBeNull();
  },
);

it.each(["conflict", "refused", "extra", "fixed"] as const)(
  "gets a fresh remove-here review when retirement returns %s",
  async (retirement) => {
    const { commits, previews } = mountCredential("secret", {
      scope: localScope,
      retirement,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Details for STUDIO_DEMO" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await screen.findByText("Default · Remove here");
    expect(previews.slice(-2)).toEqual(["retire", "remove"]);
    expect(commits).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Unset");
    expect(commits).toMatchObject([{ action: "remove", scope: localScope }]);
  },
);

it.each([
  { kind: "fixed", environmentIds: [defaultId] },
  { kind: "includingFuture" },
] as const)(
  "never tries to retire a %j secret with only one visible follower",
  async (scope) => {
    const { commits, previews } = mountCredential("secret", { scope });
    fireEvent.click(
      await screen.findByRole("button", { name: "Details for STUDIO_DEMO" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await screen.findByText("Default · Remove here");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await screen.findByText("Unset");
    expect(previews).not.toContain("retire");
    expect(commits).toMatchObject([{ action: "remove", scope: localScope }]);
  },
);

it("inspects and replaces a Studio secret from Personal Default through scoped settings", async () => {
  const { commits } = mountCredential("secret", { scope: sharedScope });
  const name = "Details for STUDIO_DEMO";
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByRole("button", { name: "Who gets it" });
  await screen.findByText("Studio");
  fireEvent.click(screen.getByRole("button", { name: "Replace value" }));
  fireEvent.click(
    screen.getByRole("radio", { name: /Change everywhere it is shared/ }),
  );
  fireEvent.change(screen.getByPlaceholderText("Paste the new value"), {
    target: { value: "replacement" },
  });
  fireEvent.click(screen.getByTestId("secret-editor-submit"));
  await screen.findByRole("button", { name, expanded: false });
  expect(commits).toMatchObject([
    {
      action: "replace",
      value: "replacement",
      scope: { kind: "fixed", environmentIds: [defaultId, studioId] },
    },
  ]);
});

it("reviews removal only in Default, then rejoins Studio's shared secret", async () => {
  const { commits } = mountCredential("secret", { scope: sharedScope });
  const name = "Details for STUDIO_DEMO";
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByText("Studio");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await screen.findByText("Default · Remove here");
  screen.getByText("Studio · Shared value");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(commits).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
  await screen.findByText("Unset");
  fireEvent.click(screen.getByRole("button", { name: "Use shared value" }));
  await screen.findByRole("button", { name });
  const scope = { kind: "here", environmentId: defaultId };
  expect(commits).toMatchObject([
    { action: "remove", scope },
    { action: "follow", scope },
  ]);
});

describe("PersonalPageFrame's source, one per pick", () => {
  it("reads a team pick from the cloud by the team's environment id, never the host's pages", async () => {
    const mounted = mountPage({
      pick: { kind: "team", environmentId: "env-team" },
      methods: WINDOW_METHODS,
      status: () => environmentStatusFixture({}),
    });

    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items")).toEqual([
        { environmentId: "env-team" },
      ]);
    });
    expectNoHostReads(mounted);
  });

  it("reads Personal from the cloud by Personal's environment id when the window's host does not run it", async () => {
    const itemsRequested = Promise.withResolvers<void>();
    const status = Promise.withResolvers<EnvironmentStatusResponseV14>();
    const mounted = mountPage({
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () => status.promise,
      extraHandlers: {
        "environment.configuration.items": () => {
          itemsRequested.resolve();
          return { items: [] };
        },
      },
    });

    await itemsRequested.promise;
    const subtitle = screen.getByText("in Personal");
    const changed = Promise.withResolvers<void>();
    const observer = new MutationObserver(() => changed.resolve());
    observer.observe(subtitle, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    try {
      status.resolve(environmentStatusFixture({ principal: null }));
      await changed.promise;
    } finally {
      observer.disconnect();
    }
    expect(screen.getByText("in Personal · no hosts yet")).toBeTruthy();
    expect(mounted.sent("environment.configuration.items")).toEqual([
      { environmentId: "env-personal" },
    ]);
    expectNoHostReads(mounted);
  });

  it("reads Personal fallback from the selected environment even when the window host runs Personal", async () => {
    physicalOwnership.hostId = HOST_ID;
    physicalOwnership.registry = "personal";
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
    });

    expect(
      await screen.findByRole("button", { name: "New tier" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("switch", { name: "Model routing" }),
    ).toHaveProperty("disabled", false);
    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items")).toEqual([
        { environmentId: "env-personal" },
      ]);
    });
    expect(mounted.sent("providers.fallbackPolicy.get")).toHaveLength(0);
    expect(mounted.sent("providers.fallbackPolicy.set")).toHaveLength(0);
  });

  it.each([
    ["team-owned", "team"],
    ["unproved", "missing"],
    ["unreadable", "error"],
  ] as const)(
    "keeps Personal fallback read-only when physical ownership is %s",
    async (_label, registry) => {
      physicalOwnership.hostId = HOST_ID;
      physicalOwnership.registry = registry;
      const mounted = mountSection({
        section: "fallback",
        page: <FallbackSettingsPanel />,
        pick: { kind: "personal" },
        methods: WINDOW_METHODS,
        status: () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      });

      expect(
        await screen.findByText(
          "You can see Personal's settings but not change them.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "New tier" })).toBeNull();
      expect(
        await screen.findByRole("switch", { name: "Model routing" }),
      ).toHaveProperty("disabled", true);
      await waitFor(() => {
        expect(mounted.sent("environment.configuration.items")).toEqual([
          { environmentId: "env-personal" },
        ]);
      });
      expect(mounted.sent("providers.fallbackPolicy.set")).toHaveLength(0);
    },
  );

  it("keeps Personal fallback editable without a physical computer", async () => {
    physicalOwnership.hostId = null;
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
    });

    expect(
      await screen.findByRole("button", { name: "New tier" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("switch", { name: "Model routing" }),
    ).toHaveProperty("disabled", false);
    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items")).toEqual([
        { environmentId: "env-personal" },
      ]);
    });
    expect(mounted.sent("providers.fallbackPolicy.get")).toHaveLength(0);
  });

  it("saves the default tiers with Personal's first change, and each later one on the revision before", async () => {
    let revision = 0;
    let items: EnvironmentConfigurationItem[] = [];
    const mounted = mountPersonalRouting({
      "environment.configuration.items": () => ({ items }),
      "environment.configuration.items.put": () => {
        revision += 1;
        items = [
          fallbackItem(
            { ...seededRoutingPolicy(), enabled: revision % 2 === 0 },
            revision,
          ),
        ];
        return { outcome: "saved", revision };
      },
    });

    await userEvent.click(await routingSwitch());
    await screen.findByText("Saved");
    await userEvent.click(await routingSwitch());

    const sent = mounted.sent("environment.configuration.items.put");
    expect(sent).toMatchObject([
      {
        environmentId: "env-personal",
        kind: "fallback_policy",
        revision: null,
        value: { document: { ...seededRoutingPolicy(), enabled: false } },
      },
      { revision: 1 },
    ]);
    expect(mounted.sent("providers.fallbackPolicy.set")).toHaveLength(0);
  });

  it("resets Personal model routing by saving the default policy, not by removing it", async () => {
    const saved: FallbackPolicy = {
      ...seededRoutingPolicy(),
      enabled: true,
      maxWaitMinutes: 60,
    };
    const mounted = mountPersonalRouting({
      "environment.configuration.items": () => ({
        items: [fallbackItem(saved, 7)],
      }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 8,
      }),
    });

    await userEvent.click(
      await screen.findByRole("tab", { name: "When to switch" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Reset model routing" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));

    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items.put")).toMatchObject(
        [
          {
            revision: 7,
            value: { document: { ...seededRoutingPolicy(), enabled: false } },
          },
        ],
      );
    });
    expect(mounted.sent("environment.configuration.items.delete")).toHaveLength(
      0,
    );
  });

  it("shows who changed Personal's routing and their values after losing a write", async () => {
    const mine: FallbackPolicy = { ...seededRoutingPolicy(), enabled: true };
    const theirs: FallbackPolicy = { ...mine, maxWaitMinutes: 90 };
    // Past every revision an earlier test saved: revisions never go back.
    let item = fallbackItem(mine, 17);
    mountPersonalRouting({
      "environment.configuration.items": () => ({ items: [item] }),
      "environment.configuration.items.put": () => {
        item = fallbackItem(theirs, 18);
        return {
          outcome: "conflict",
          current: { revision: 18, changedBy: "Sam", changedAt: 2 },
        };
      },
    });

    await userEvent.click(await routingSwitch());

    expect(await screen.findByText("Changed by Sam a moment ago")).toBeTruthy();
    await waitFor(async () => {
      expect(await routingSwitch()).toHaveProperty("ariaChecked", "true");
    });
    await userEvent.click(screen.getByRole("tab", { name: "When to switch" }));
    expect(
      screen.getByRole("combobox", { name: "Longest wait" }),
    ).toHaveProperty("textContent", "90 minutes");
  });

  it("keeps explicit Local fallback on that computer's host route", async () => {
    physicalOwnership.hostId = HOST_ID;
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "local", hostId: HOST_ID, hostName: "dev-box" },
      methods: [...WINDOW_METHODS, "providers.fallbackPolicy.get"],
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
    });

    await waitFor(() => {
      expect(
        mounted.sent("providers.fallbackPolicy.get").length,
      ).toBeGreaterThan(0);
    });
    expect(mounted.sent("environment.configuration.items")).toHaveLength(0);
    expect(
      await screen.findByRole("switch", { name: "Model routing" }),
    ).toHaveProperty("ariaChecked", "true");
  });

  it("reads a Local row from that computer's own pages and sends no cloud configuration read", async () => {
    const mounted = mountPage({
      pick: { kind: "local", hostId: HOST_ID, hostName: "dev-box" },
      methods: WINDOW_METHODS,
      status: () => environmentStatusFixture({}),
    });

    await waitFor(() => {
      expect(mounted.sent("config.shell.get").length).toBeGreaterThan(0);
    });
    expect(mounted.sent("environment.configuration.items")).toHaveLength(0);
  });

  it("keeps the host's pages for Personal when the window's host runs Personal", async () => {
    const mounted = mountPage({
      section: "agents",
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
    });

    await waitFor(() => {
      expect(mounted.sent("config.shell.get").length).toBeGreaterThan(0);
    });
    expect(mounted.sent("environment.configuration.items")).toHaveLength(0);
  });

  it("shows Personal environment Providers with Add a profile and Sign in", async () => {
    const local = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.status": () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      },
    });
    windowHost.client = local.client;
    useBoundaryHostBinding.current = true;
    cloudViewerId.current = TEAM_TEST_VIEWER;
    const harness = mountPersonalProvidersThroughBoundary(
      personalClaudeSignInHandlers(
        [{ hostId: "host-b", hostLabel: "Studio" }],
        {
          "providers.startLogin": () => teamLoginStartedAnswer(),
        },
      ),
    );
    registerBorrowableRemoteSession("host-b");
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });

    render(
      <PersonalPageFrame section="providers">
        <ProvidersSettingsPanel />
      </PersonalPageFrame>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a profile" }),
    );
    // The dialog is replaced once the computer's provider list admits it, so
    // each attempt reads the dialog that is open now.
    expect(
      await waitFor(() =>
        within(screen.getByRole("dialog", { name: "Add a profile" })).getByRole(
          "button",
          { name: "Sign in" },
        ),
      ),
    ).toBeTruthy();
  });

  it("shows a spinner and sends neither source's reads until the host's status answers, then mounts the right one", async () => {
    let answer: (status: EnvironmentStatusResponseV14) => void = () =>
      undefined;
    const mounted = mountPage({
      section: "agents",
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });

    await waitFor(() => {
      expect(mounted.sent("environment.status").length).toBeGreaterThan(0);
    });
    expect(screen.getByTestId("personal-source-loading")).toBeTruthy();
    expectNoHostReads(mounted);
    expect(mounted.sent("environment.configuration.items")).toHaveLength(0);

    act(() => {
      answer(environmentStatusFixture({ principal: null }));
    });

    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items")).toEqual([
        { environmentId: "env-personal" },
      ]);
    });
    expect(screen.queryByTestId("personal-source-loading")).toBeNull();
    expectNoHostReads(mounted);
  });

  it("shows the spinner and reads nothing before the window's host has handshaked", () => {
    const mounted = mountPage({
      section: "agents",
      pick: { kind: "personal" },
      methods: null,
      status: () => environmentStatusFixture({}),
    });

    expect(screen.getByTestId("personal-source-loading")).toBeTruthy();
    expectNoHostReads(mounted);
    expect(mounted.sent("environment.configuration.items")).toHaveLength(0);
  });

  it.each(["unreachable", "vanished"] as const)(
    "reads Personal from the cloud, not a spinner, when the window's host is %s",
    async (status) => {
      windowScopeStatus = status;
      const mounted = mountPage({
        pick: { kind: "personal" },
        methods: null,
        status: () => environmentStatusFixture({ principal: null }),
      });

      await waitFor(() => {
        expect(mounted.sent("environment.configuration.items")).toEqual([
          { environmentId: "env-personal" },
        ]);
      });
      expect(screen.queryByTestId("personal-source-loading")).toBeNull();
      expectNoHostReads(mounted);
    },
  );

  it.each([
    { section: "mcp-servers" as const, page: <EnvironmentMcpServersPage /> },
    {
      section: "skills" as const,
      page: <SkillsSettingsPage />,
    },
  ])(
    "reads the $section page from the cloud for Personal even when the window's host runs Personal",
    async ({ section, page }) => {
      const mounted = mountSection({
        section,
        page,
        pick: { kind: "personal" },
        methods: WINDOW_METHODS,
        status: () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      });

      await waitFor(() => {
        expect(mounted.sent("environment.list").length).toBeGreaterThan(0);
      });
      expect(screen.queryByTestId("personal-source-loading")).toBeNull();
      expectNoHostReads(mounted);
      if (section === "mcp-servers") {
        const method = "environment.configuration.mcpServers.list";
        await waitFor(() => {
          expect(windowHost.fakeAuthn?.paramsOf(method)).toEqual([
            { environmentId: "env-personal" },
          ]);
        });
        expect(
          mounted.messenger.calls.some((call) => call.method === method),
        ).toBe(false);
      } else {
        await waitFor(() => {
          expect(mounted.skillsRequests()).toEqual(
            expect.arrayContaining([
              {
                route: "list",
                body: {
                  caller: { as: "person", environmentId: "env-personal" },
                },
                expectedUserId: "user-me",
              },
              {
                route: "deleted",
                body: {
                  caller: { as: "person", environmentId: "env-personal" },
                },
                expectedUserId: "user-me",
              },
            ]),
          );
        });
      }
    },
  );
});
