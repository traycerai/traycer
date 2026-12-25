import { useLayoutEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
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
import { TooltipProvider } from "@/components/ui/tooltip";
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
const LONG_NAME = "long-name-".repeat(11);
const LONG_PATH = `/synthetic/home/.traycer/${"nested-folder/".repeat(12)}1.9.0`;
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

const TRAYCER_SKILLS = [LONG_NAME, "short-skill"].map((name) => ({
  name,
  description: LONG_TEXT,
  files: [],
  off: null,
}));

class RowsRunner extends ConnectorPageRunner {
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

const runner = new RowsRunner({
  localHost: LOCAL_HOST,
  onRequest: (request) =>
    request.url.endsWith("/mcp-servers")
      ? {
          status: 200,
          text: JSON.stringify({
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
          }),
        }
      : null,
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
    version: "1.9.0",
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

const MCP_SERVERS: ProviderMcpServer[] = [LONG_NAME, "short-server"].map(
  (name) => ({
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
  }),
);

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

const MCP_STATE = providerState("claude-code", ["global"]);
const MCP_CAPABILITIES = MCP_STATE.nativeCapabilities.mcp;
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
