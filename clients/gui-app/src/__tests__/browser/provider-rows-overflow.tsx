import { useLayoutEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ProviderMcpCapabilities,
  ProviderMcpServer,
  ProviderPlugin,
  ProviderSkill,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { HostConnectorsSegment } from "@/components/settings/hosts/tabs/providers/host-connectors-segment";
import { HostPluginsSegment } from "@/components/settings/hosts/tabs/providers/host-plugins-segment";
import { HostSkillsSegment } from "@/components/settings/hosts/tabs/providers/host-skills-segment";
import { ProviderMcpTab } from "@/components/settings/panels/provider-mcp-tab";
import { ProviderPluginsTab } from "@/components/settings/panels/provider-plugins-tab";
import { ProviderSkillsTab } from "@/components/settings/panels/provider-skills-tab";
import {
  PersonalPageContext,
  type PersonalPageContextValue,
} from "@/components/settings/personal/personal-page-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  environmentStatusFixture,
  itemStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import "@/lib/theme-applier";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import "@/index.css";
import { ConnectorPageRunner } from "./connector-page-runner";
import { createPageQueryClient } from "./page-query-client";

/**
 * Every provider list of plugins, skills and connectors, on the host page and
 * on the Providers page, over fake answers. Each sits in a scroll box like the
 * Settings tab body's, and every text a person or a tool can choose is far
 * wider than its row.
 */
const ENVIRONMENT_ID = "env-a";
const ENVIRONMENT_NAME =
  "Synthetic environment with a name much longer than any row has room for";
const HOST_NAME =
  "A computer whose name is also longer than any row has room for";
const LONG_NAME = "long-name-".repeat(11);
const LONG_PATH = `/synthetic/home/.traycer/${"nested-folder/".repeat(12)}1.9.0`;
const LONG_VERSION = "1.9.0-nightly.20261226+4616546c798c57216808444843b779ef";
const LONG_TEXT = "A description that goes on. ".repeat(12);

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "provider-rows-fixture",
  websocketUrl: "ws://127.0.0.1:9/provider-rows-fixture",
  version: "2.0.0",
  pid: 1,
  systemHostName: "fixture.local",
  displayName: "Rows fixture",
  availability: "available",
};

/** The team this computer serves, whose editor may add a server to it. */
const SERVED_TEAM = {
  ownerKind: "organization",
  environmentId: ENVIRONMENT_ID,
  ownerId: "team-a",
  roomId: "room-a",
  label: ENVIRONMENT_NAME,
  effectiveRole: "editor",
} as const;

// What the marks beside a server and a skill read, and "Add to" beside them.
recordNegotiatedHostManifest(LOCAL_HOST.hostId, {
  "environment.status": { major: 1, minor: 1 },
  "environment.host.read": { major: 1, minor: 1 },
  "providers.list": { major: 1, minor: 0 },
  "providers.nativeMutate": { major: 1, minor: 3 },
});

const STATUS = environmentStatusFixture({
  principal: { kind: "team", teamName: ENVIRONMENT_NAME },
  items: [
    itemStatusFixture({
      kind: "mcp_server",
      key: LONG_NAME,
      appliedAs: { entryKind: "mcp", name: LONG_NAME },
    }),
    itemStatusFixture({
      kind: "skill",
      key: LONG_NAME,
      appliedAs: { entryKind: "skills", name: LONG_NAME },
    }),
  ],
});

const PERSONAL_PAGE: PersonalPageContextValue = {
  section: "providers",
  pick: { kind: "personal" },
  state: { kind: "ready", status: STATUS },
  hostName: HOST_NAME,
  hostId: LOCAL_HOST.hostId,
  client: null,
  notices: [],
};

const TRAYCER_SKILLS = [LONG_NAME, "short-skill"].map((name) => ({
  name,
  description: LONG_TEXT,
  files: [],
  off: null,
}));

const EPOCH = new Date(0);
const TEAM_MEMBER = createAuthenticatedUserFixture({
  teamSubscriptions: [
    {
      id: "sub-team",
      userID: null,
      orgID: null,
      teamID: SERVED_TEAM.ownerId,
      customerId: "cus-team",
      createdAt: EPOCH,
      updatedAt: EPOCH,
      subscriptionExpiry: null,
      trialEndsAt: null,
      hasPaymentMethod: true,
      rechargeRateSeconds: 60,
      subscriptionStatus: "ULTRA_1X_V3",
      isInTrial: false,
      totalPlanCredits: 0,
      hasActiveBundle: false,
      bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
      team: {
        id: SERVED_TEAM.ownerId,
        slug: SERVED_TEAM.ownerId,
        avatarUrl: null,
        privacyMode: false,
        createdAt: EPOCH,
        updatedAt: EPOCH,
      },
    },
  ],
});

class RowsRunner extends ConnectorPageRunner {
  override validateAuthTokenIdentity(): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: TEAM_MEMBER });
  }

  override listEnvironments(): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({
      kind: "ok",
      list: {
        environments: [{ ...SERVED_TEAM, kind: "team", providerHandle: null }],
      },
    });
  }

  override skillsRequest(): Promise<SkillsRequestResult> {
    return Promise.resolve({
      kind: "answered",
      status: 200,
      text: JSON.stringify({
        newSkillsMode: "self_evolving",
        skills: [],
        traycerSkills: TRAYCER_SKILLS,
      }),
    });
  }
}

const SETTINGS_SUMMARY = {
  version: 1,
  summaries: [
    {
      environmentId: ENVIRONMENT_ID,
      hostCount: 1,
      effectiveRole: SERVED_TEAM.effectiveRole,
      memberCount: 1,
    },
  ],
};
const ENVIRONMENT_SERVERS = {
  servers: ["inherited", "overridden"].map((id) => ({
    id,
    name: `${id}-${LONG_NAME}`,
    transport: "http",
    url: "https://tools.example.invalid/mcp",
    command: null,
    args: [],
    env: [],
    toolToggles: {},
    credentials: {
      pat: { present: false, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  })),
};

const runner = new RowsRunner({
  localHost: LOCAL_HOST,
  onRequest: ({ url }) => {
    if (url.endsWith("/settings-summary")) {
      return { status: 200, text: JSON.stringify(SETTINGS_SUMMARY) };
    }
    if (url.endsWith("/mcp-servers")) {
      return { status: 200, text: JSON.stringify(ENVIRONMENT_SERVERS) };
    }
    return null;
  },
  answerBots: () => Promise.reject(new Error("No bot settings here.")),
});
const queryClient = createPageQueryClient();
const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory(),
});

function plugin(name: string, source: string): ProviderPlugin {
  return {
    id: `${name}@fixture-marketplace`,
    name,
    version: LONG_VERSION,
    enabled: true,
    source,
    readOnly: false,
    description: null,
    displayName: null,
    hasIcon: false,
  };
}
const PLUGINS: ProviderPlugin[] = [
  plugin("long-source", LONG_PATH),
  plugin(LONG_NAME, LONG_PATH),
  plugin("short-source", "user"),
];

const SKILLS: ProviderSkill[] = [LONG_NAME, "short-skill"].map((name) => ({
  name,
  description: LONG_TEXT,
  path: `${LONG_PATH}/${name}`,
  source: "provider",
  conflict: true,
}));

function mcpServer(
  name: string,
  overrides: Partial<ProviderMcpServer>,
): ProviderMcpServer {
  return {
    name,
    enabled: true,
    transport: { type: "stdio", command: LONG_PATH, env: null },
    status: "unknown",
    statusSource: "probe",
    statusDetail: null,
    tools: [],
    discoveryPending: false,
    instructions: null,
    configOnly: false,
    stdioDegraded: true,
    origin: {
      scope: "project",
      label: LONG_PATH,
      path: LONG_PATH,
      inherited: true,
      editable: false,
    },
    ...overrides,
  };
}
const MCP_SERVERS: ProviderMcpServer[] = [
  // One of the team's own, so its row carries the team's name.
  mcpServer(LONG_NAME, {}),
  // On this computer only, with every control a row can hold at once.
  mcpServer(`every-control-${LONG_NAME}`, {
    status: "needs_auth",
    origin: {
      scope: "global",
      label: LONG_PATH,
      path: LONG_PATH,
      inherited: false,
      editable: true,
    },
    remedy: { id: "trust", label: "Trust this folder", confirmation: "" },
  }),
  mcpServer("short-server", {}),
];

function override(
  kind: HostOverrideRow["kind"],
  key: string,
  value: HostOverrideRow["value"],
): HostOverrideRow {
  return {
    hostId: LOCAL_HOST.hostId,
    kind,
    key,
    value,
    revision: "1",
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
}
const OVERRIDES: HostOverrideRow[] = [
  override("mcp_server_toggle", "claude:overridden", { enabled: false }),
  override("host_mcp_server", `claude:${LONG_NAME}`, {
    transport: "stdio",
    command: LONG_PATH,
    enabled: true,
  }),
  override("skill_provider_toggle", "claude:builtin:short-skill", {
    enabled: false,
  }),
  override("host_skill", `claude:${LONG_NAME}`, {
    enabled: true,
    origin: "added",
  }),
];

function withEveryAction(
  capabilities: ProviderMcpCapabilities | null,
): ProviderMcpCapabilities | null {
  return capabilities === null
    ? null
    : {
        ...capabilities,
        authActions: ["login", "logout", "forceReauth"],
        actionScopes: {
          ...capabilities.actionScopes,
          auth: ["global"],
          applyRemedy: ["global"],
        },
      };
}
const MCP_STATE = providerState("claude-code", ["global"]);
const MCP_CAPABILITIES = withEveryAction(MCP_STATE.nativeCapabilities.mcp);
const STATE: ProviderCliState = {
  ...MCP_STATE,
  nativeCapabilities: {
    ...MCP_STATE.nativeCapabilities,
    supportedTabs: ["mcp", "plugins", "skills"],
    plugins: {
      addModes: ["cli-source"],
      marketplaceBrowse: false,
      actionScopes: {
        list: ["global"],
        add: ["global"],
        remove: ["global"],
        setEnabled: ["global"],
      },
      traycerSessionToolsNotice: false,
    },
    skills: {
      actionScopes: {
        list: ["global"],
        add: ["global"],
        create: ["global"],
        import: ["global"],
        remove: ["global"],
      },
    },
  },
};

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `provider-rows-fixture-${String(++requestCounter)}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "2.0.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "environment.status": () => STATUS,
      "environment.host.read": () => ({
        hostId: LOCAL_HOST.hostId,
        environment: SERVED_TEAM,
        explicit: true,
        enrolledByUserId: "user-a",
        canUnbind: false,
        sharingGeneration: null,
      }),
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "providers.list": ({ native }) => {
        switch (native?.kind) {
          case "plugins":
            return {
              providers: [],
              native: { ok: true, kind: "plugins", plugins: PLUGINS },
            };
          case "skills":
            return {
              providers: [],
              native: { ok: true, kind: "skills", skills: SKILLS },
            };
          case "mcp":
            return {
              providers: [],
              native: { ok: true, kind: "mcp", servers: MCP_SERVERS },
            };
          default:
            return { providers: [STATE], native: null };
        }
      },
    },
  });

function ScrollBox(props: {
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid={props.testId}
      className="w-full overflow-y-auto border border-border px-5 py-4"
    >
      {props.children}
    </div>
  );
}

function Lists(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const readiness = {
    liveReadable: true,
    client: props.client,
    isSandbox: false,
    sandboxState: null,
    offlineNote: null,
  };
  const host = {
    environmentId: ENVIRONMENT_ID,
    hostId: LOCAL_HOST.hostId,
    hostDisplayName: "Rows fixture",
    environmentName: ENVIRONMENT_NAME,
    providerId: "claude-code",
    canEdit: true,
    focusKey: null,
    overridesReady: true,
    envItems: [],
    overrides: OVERRIDES,
    antigravityContext: null,
    antigravitySelection: null,
  } as const;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <ScrollBox testId="host-plugins">
        <HostPluginsSegment
          isCloudHost
          environmentId={ENVIRONMENT_ID}
          hostId={LOCAL_HOST.hostId}
          providerId="claude-code"
          canEdit
          readiness={readiness}
          liveState={STATE}
          liveStateLoading={false}
          antigravityContext={null}
          antigravitySelection={null}
        />
      </ScrollBox>
      <ScrollBox testId="host-skills">
        <HostSkillsSegment {...host} readiness={readiness} liveState={STATE} />
      </ScrollBox>
      <ScrollBox testId="host-connectors">
        <HostConnectorsSegment {...host} />
      </ScrollBox>
      <ScrollBox testId="provider-plugins">
        <ProviderPluginsTab state={STATE} />
      </ScrollBox>
      <PersonalPageContext.Provider value={PERSONAL_PAGE}>
        <ScrollBox testId="provider-skills">
          <ProviderSkillsTab state={STATE} />
        </ScrollBox>
        <ScrollBox testId="provider-connectors">
          {MCP_CAPABILITIES === null ? null : (
            <ProviderMcpTab
              providerId="claude-code"
              providerLabel="Claude Code"
              capabilities={MCP_CAPABILITIES}
              cliBinaryResolved
            />
          )}
        </ScrollBox>
      </PersonalPageContext.Provider>
    </main>
  );
}

export function FixtureLists(): ReactNode {
  const binding = useHostBinding();
  const [client, setClient] = useState<HostClient<HostRpcRegistry> | null>(
    null,
  );
  useLayoutEffect(() => {
    if (client !== null || binding === null) return;
    const { hostClient } = binding;
    const unsubscribe = hostClient.onChange(() =>
      setClient(hostClient.createRequesterForHostId(LOCAL_HOST.hostId)),
    );
    hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, client]);
  return client === null ? null : <Lists client={client} />;
}

export function Page(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <RouterContextProvider router={router}>
            <TooltipProvider>
              <FixtureLists />
            </TooltipProvider>
          </RouterContextProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const container = document.getElementById("root");
if (container === null) throw new Error("fixture root missing");
const root = createRoot(container);
void runner.signInFixture().then(() => root.render(<Page />));
