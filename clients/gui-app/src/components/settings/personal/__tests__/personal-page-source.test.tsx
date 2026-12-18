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
      };
      botConnectorSettings: () => Promise<BotConnectorSettingsResult>;
    } | null;
    fakeAuthn: FakeEnvironmentAuthn | null;
  } => ({ client: null, auth: null, fakeAuthn: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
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
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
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
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import {
  createDefaultFallbackPolicy,
  type FallbackPolicy,
} from "@traycer/protocol/host/fallback-policy";
import type {
  EnvironmentConfigurationItem,
  EnvironmentConfigurationItemsResponse,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { negotiateMethodsOn } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  mountPersonalProvidersThroughBoundary,
  registerBorrowableRemoteSession,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamLoginStartedAnswer,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  claudeLoginProviderRow,
  handlers as providerSettingsHandlers,
  profile as providerProfile,
  teamProviderProfile,
} from "@/components/settings/environment/__tests__/team-providers-test-support";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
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
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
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

const SAVED_PERSONAL_POLICY: FallbackPolicy = {
  ...createDefaultFallbackPolicy(),
  enabled: false,
  tierGroups: [
    {
      id: "standard",
      candidates: [
        { harnessId: "claude", modelFamily: "sonnet*", reasoningEffort: null },
      ],
    },
  ],
  defaultTierGroupId: "standard",
};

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
    | EnvironmentStatusResponseV13
    | Promise<EnvironmentStatusResponseV13>;
  readonly extraHandlers?: Partial<MockHandlerMap<HostRpcRegistry>>;
}): Mounted {
  return mountSection({
    ...options,
    section: "shell",
    page: <ShellSettingsPanel />,
  });
}

function mountSection(options: {
  readonly section: SettingsSectionId;
  readonly page: ReactNode;
  readonly pick: EnvironmentPick;
  /** `null` records nothing: no handshake has completed yet. */
  readonly methods: readonly string[] | null;
  readonly status: () =>
    | EnvironmentStatusResponseV13
    | Promise<EnvironmentStatusResponseV13>;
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
    currentAuthEra: () => ({ identity: "user-me", credentialGeneration: 0 }),
    environmentCloud: () => ({
      ...fakeAuthn.cloud,
      transport: (request) => {
        const url = new URL(request.url);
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
        route === "list" ? { reviewer: false, skills: [] } : { skills: [] };
      return Promise.resolve({
        kind: "answered",
        status: 200,
        text: JSON.stringify(answer),
      });
    },
    getRequestContextProvider: () => ({
      onChange: () => () => undefined,
      onBearerRotated: () => () => undefined,
    }),
    botConnectorSettings: () =>
      Promise.resolve({
        kind: "ok",
        answer: {
          op: "usage.list",
          usage: { environmentId: "env-personal", installs: [] },
        },
      }),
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
    contextMetadata: { userId: "user-me", username: "user-me" },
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
    const mounted = mountPage({
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () => environmentStatusFixture({ principal: null }),
    });

    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items")).toEqual([
        { environmentId: "env-personal" },
      ]);
    });
    expect(screen.getByText("in Personal · no hosts yet")).toBeTruthy();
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
      await screen.findByRole("button", { name: "Add tier" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("switch", { name: "Route automatically" }),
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
      expect(screen.queryByRole("button", { name: "Add tier" })).toBeNull();
      expect(
        screen.queryByRole("switch", { name: "Route automatically" }),
      ).toBeNull();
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
      await screen.findByRole("button", { name: "Add tier" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("switch", { name: "Route automatically" }),
    ).toHaveProperty("disabled", false);
    await waitFor(() => {
      expect(mounted.sent("environment.configuration.items")).toEqual([
        { environmentId: "env-personal" },
      ]);
    });
    expect(mounted.sent("providers.fallbackPolicy.get")).toHaveLength(0);
  });

  it("resets Personal model routing through its service policy action", async () => {
    physicalOwnership.hostId = HOST_ID;
    physicalOwnership.registry = "personal";
    let policyExists = true;
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
      extraHandlers: {
        "environment.configuration.items": () => ({
          items: policyExists ? [fallbackItem(SAVED_PERSONAL_POLICY, 7)] : [],
        }),
        "environment.configuration.items.delete": () => {
          policyExists = false;
          return { outcome: "saved", revision: null };
        },
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Reset model routing" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Reset Personal model routing?"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Removes all Personal model routing settings. Each computer then uses its own defaults.",
      ),
    ).toBeTruthy();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Reset" }),
    );

    expect(mounted.sent("environment.configuration.items.delete")).toEqual([
      {
        environmentId: "env-personal",
        kind: "fallback_policy",
        key: "fallback",
        os: null,
        revision: 7,
      },
    ]);
    expect(mounted.sent("providers.fallbackPolicy.reset")).toHaveLength(0);
    const addTier = await screen.findByRole("button", { name: "Add tier" });
    expect(document.activeElement).toBe(addTier);
    expect(mounted.sent("environment.configuration.items").at(-1)).toEqual({
      environmentId: "env-personal",
    });
    expect(
      screen.queryByRole("button", { name: "Reset model routing" }),
    ).toBeNull();
  });

  it("does not steal focus when the Personal reset finishes after focus moves", async () => {
    physicalOwnership.hostId = HOST_ID;
    physicalOwnership.registry = "personal";
    let itemState: "saved" | "missing" = "saved";
    let holdNextItemsRead = false;
    const heldItemsReadStarted = Promise.withResolvers<void>();
    const heldItemsRead =
      Promise.withResolvers<EnvironmentConfigurationItemsResponse>();
    const mounted = mountSection({
      section: "fallback",
      page: (
        <>
          <FallbackSettingsPanel />
          <button type="button">Other setting</button>
        </>
      ),
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
      extraHandlers: {
        "environment.configuration.items": () => {
          if (holdNextItemsRead) {
            holdNextItemsRead = false;
            heldItemsReadStarted.resolve();
            return heldItemsRead.promise;
          }
          if (itemState === "missing") return { items: [] };
          return { items: [fallbackItem(SAVED_PERSONAL_POLICY, 7)] };
        },
        "environment.configuration.items.delete": () => {
          itemState = "missing";
          holdNextItemsRead = true;
          return { outcome: "saved", revision: null };
        },
      },
    });

    const routingQueryKey = environmentCloudQuery(
      "environment.configuration.items",
      { environmentId: "env-personal" },
      "user-me",
      ["model-routing"],
    ).queryKey;
    const initialReadCount =
      mounted.queryClient.getQueryState(routingQueryKey)?.dataUpdateCount ?? 0;
    const savedAddTier = await screen.findByRole("button", {
      name: "Add tier",
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Reset model routing" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Reset" }),
    );
    await heldItemsReadStarted.promise;
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const otherSetting = screen.getByRole("button", { name: "Other setting" });
    await userEvent.click(otherSetting);
    await act(async () => {
      heldItemsRead.resolve({ items: [] });
      await heldItemsRead.promise;
    });
    await waitFor(() => {
      expect(
        mounted.queryClient.getQueryState(routingQueryKey)?.dataUpdateCount,
      ).toBeGreaterThan(initialReadCount);
      expect(
        mounted.queryClient.getQueryData<{
          readonly revision: number | null;
        }>(routingQueryKey)?.revision,
      ).toBeNull();
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add tier" })).not.toBe(
        savedAddTier,
      );
    });
    expect(document.activeElement).toBe(otherSetting);
    expect(mounted.sent("environment.configuration.items.delete")).toHaveLength(
      1,
    );
  });

  it("does not focus Add tier on a later empty read after reset rereads a recreated policy", async () => {
    physicalOwnership.hostId = HOST_ID;
    physicalOwnership.registry = "personal";
    let itemState: "saved" | "recreated" | "missing" = "saved";
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
      extraHandlers: {
        "environment.configuration.items": () =>
          itemState === "missing"
            ? { items: [] }
            : {
                items: [
                  fallbackItem(
                    itemState === "recreated"
                      ? { ...SAVED_PERSONAL_POLICY, enabled: true }
                      : SAVED_PERSONAL_POLICY,
                    itemState === "recreated" ? 8 : 7,
                  ),
                ],
              },
        "environment.configuration.items.delete": () => {
          itemState = "recreated";
          return { outcome: "saved", revision: null };
        },
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Reset model routing" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Reset" }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "Route automatically" }),
      ).toHaveProperty("ariaChecked", "true");
    });
    const recreatedAddTier = screen.getByRole("button", {
      name: "Add tier",
    });

    itemState = "missing";
    await act(async () => {
      await mounted.queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.items"),
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add tier" })).not.toBe(
        recreatedAddTier,
      );
    });
    const addTier = screen.getByRole("button", { name: "Add tier" });
    expect(document.activeElement).not.toBe(addTier);
  });

  it("restores reset focus after cancellation reverts to an invalidated background read", async () => {
    physicalOwnership.hostId = HOST_ID;
    physicalOwnership.registry = "personal";
    const backgroundReadStarted = Promise.withResolvers<void>();
    const backgroundRead =
      Promise.withResolvers<EnvironmentConfigurationItemsResponse>();
    const deleteStarted = Promise.withResolvers<void>();
    const deleteResult =
      Promise.withResolvers<EnvironmentConfigurationItemWriteResponse>();
    const postDeleteReadStarted = Promise.withResolvers<void>();
    const postDeleteRead =
      Promise.withResolvers<EnvironmentConfigurationItemsResponse>();
    const absentReadStarted = Promise.withResolvers<void>();
    const absentRead =
      Promise.withResolvers<EnvironmentConfigurationItemsResponse>();
    let itemState: "saved" | "missing" = "saved";
    let heldItemRead: "background" | "post-delete" | "absent" | null = null;
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
      extraHandlers: {
        "environment.configuration.items": () => {
          if (heldItemRead === "background") {
            heldItemRead = null;
            backgroundReadStarted.resolve();
            return backgroundRead.promise;
          }
          if (heldItemRead === "post-delete") {
            heldItemRead = null;
            postDeleteReadStarted.resolve();
            return postDeleteRead.promise;
          }
          if (heldItemRead === "absent") {
            heldItemRead = null;
            absentReadStarted.resolve();
            return absentRead.promise;
          }
          if (itemState === "missing") return { items: [] };
          return { items: [fallbackItem(SAVED_PERSONAL_POLICY, 7)] };
        },
        "environment.configuration.items.delete": () => {
          deleteStarted.resolve();
          return deleteResult.promise;
        },
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Reset model routing" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Reset" }),
    );
    await deleteStarted.promise;

    const routingQueryKey = environmentCloudQuery(
      "environment.configuration.items",
      { environmentId: "env-personal" },
      "user-me",
      ["model-routing"],
    ).queryKey;
    const routingQuery = mounted.queryClient.getQueryCache().find({
      queryKey: routingQueryKey,
      exact: true,
    });
    expect(routingQuery).toBeDefined();
    const initialReadCount = routingQuery?.state.dataUpdateCount ?? 0;

    const backgroundRefetch = { current: Promise.resolve() };
    act(() => {
      heldItemRead = "background";
      backgroundRefetch.current = mounted.queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.items"),
      });
    });
    await backgroundReadStarted.promise;
    await act(async () => {
      backgroundRead.resolve({
        items: [fallbackItem(SAVED_PERSONAL_POLICY, 7)],
      });
      await backgroundRead.promise;
      await backgroundRefetch.current;
    });
    const backgroundState = mounted.queryClient.getQueryState(routingQueryKey);
    expect(backgroundState?.dataUpdateCount).toBeGreaterThan(initialReadCount);
    const backgroundPolicy = mounted.queryClient.getQueryData<{
      readonly revision: number | null;
      readonly policy: FallbackPolicy;
    }>(routingQueryKey);
    expect(backgroundPolicy?.revision).toBe(7);

    await act(async () => {
      itemState = "missing";
      heldItemRead = "post-delete";
      deleteResult.resolve({ outcome: "saved", revision: null });
      await deleteResult.promise;
    });
    await postDeleteReadStarted.promise;
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => {
      await mounted.queryClient.cancelQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.items"),
      });
    });
    const itemQuery = mounted.queryClient.getQueryCache().find({
      queryKey: routingQueryKey,
      exact: true,
    });
    expect(itemQuery?.state.isInvalidated).toBe(true);
    const cachedPolicies = mounted.queryClient.getQueriesData<{
      readonly revision: number | null;
    }>({
      predicate: (query) => query.queryKey.includes("model-routing"),
    });
    expect(cachedPolicies.some(([, data]) => data?.revision === 7)).toBe(true);
    const resetTrigger = screen.getByRole("button", {
      name: "Reset model routing",
    });
    expect(document.activeElement).toBe(resetTrigger);
    const cachedAddTier = screen.getByRole("button", { name: "Add tier" });
    await act(async () => {
      postDeleteRead.resolve({
        items: [],
      });
      await postDeleteRead.promise;
    });
    const absentRefetch = { current: Promise.resolve() };
    act(() => {
      heldItemRead = "absent";
      absentRefetch.current = mounted.queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.items"),
      });
    });
    await absentReadStarted.promise;
    expect(
      mounted.queryClient.getQueryState(routingQueryKey)?.fetchStatus,
    ).toBe("fetching");
    expect(
      mounted.queryClient.getQueryData<{
        readonly revision: number | null;
      }>(routingQueryKey)?.revision,
    ).toBe(7);
    expect(document.activeElement).toBe(resetTrigger);
    await act(async () => {
      absentRead.resolve({ items: [] });
      await absentRead.promise;
      await absentRefetch.current;
    });

    await waitFor(() => {
      expect(
        mounted.queryClient.getQueryData<{
          readonly revision: number | null;
        }>(routingQueryKey)?.revision,
      ).toBeNull();
      const addTier = screen.getByRole("button", { name: "Add tier" });
      expect(addTier).not.toBe(cachedAddTier);
      expect(document.activeElement).toBe(addTier);
    });
  });

  it("shows the saved Personal policy after physical ownership makes an unsaved edit read-only", async () => {
    physicalOwnership.hostId = HOST_ID;
    physicalOwnership.registry = "personal";
    const mounted = mountSection({
      section: "fallback",
      page: <FallbackSettingsPanel />,
      pick: { kind: "personal" },
      methods: WINDOW_METHODS,
      status: () =>
        environmentStatusFixture({ principal: { kind: "personal" } }),
      extraHandlers: {
        "environment.configuration.items": () => ({
          items: [fallbackItem(SAVED_PERSONAL_POLICY, 7)],
        }),
      },
    });

    const toggle = await screen.findByRole("switch", {
      name: "Route automatically",
    });
    expect(toggle).toHaveProperty("ariaChecked", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveProperty("ariaChecked", "true");

    physicalOwnership.registry = "team";
    mounted.rerender();

    expect(
      await screen.findByText(
        "You can see Personal's settings but not change them.",
      ),
    ).toBeTruthy();
    expect(await screen.findByText("Route automatically: Off")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(mounted.sent("environment.configuration.items.put")).toHaveLength(0);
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
      await screen.findByRole("switch", { name: "Route automatically" }),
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
    const hostId = "host-b";
    const harness = mountPersonalProvidersThroughBoundary({
      ...providerSettingsHandlers(() => [providerProfile(true, 4)]),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, hostId, hostLabel: "Studio" }],
      }),
      "providers.list": () => ({
        native: null,
        offersSignIns: true,
        providers: [
          {
            ...claudeLoginProviderRow(),
            cliBinaryResolved: true,
            loginCapability: {
              oauthArgs: ["login"],
              token: null,
              codePaste: null,
              terminalLogin: null,
              remoteSafe: {},
              selfOpensBrowser: null,
            },
            profiles: [
              teamProviderProfile({
                profileId: "prof-1",
                label: "Work",
                authStatus: "authenticated",
                personNotice: null,
                apiKeyConfigured: false,
              }),
            ],
          },
        ],
      }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
    });
    negotiateMethodsOn(hostId, {
      "providers.list": { major: 10, minor: 20 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 5 },
    });
    registerBorrowableRemoteSession(hostId);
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
    const addDialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    await userEvent.click(
      within(addDialog).getByRole("button", { name: "Studio" }),
    );
    const selectedComputerDialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    expect(
      await within(selectedComputerDialog).findByRole("button", {
        name: "Sign in",
      }),
    ).toBeTruthy();
  });

  it("shows a spinner and sends neither source's reads until the host's status answers, then mounts the right one", async () => {
    let answer: (status: EnvironmentStatusResponseV13) => void = () =>
      undefined;
    const mounted = mountPage({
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
        await waitFor(() => {
          expect(
            mounted.sent("environment.configuration.mcpServers.list"),
          ).toEqual([{ environmentId: "env-personal" }]);
        });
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
