import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ProviderPlugin } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { HostPluginsSegment } from "@/components/settings/hosts/tabs/providers/host-plugins-segment";
import { ProviderPluginsTab } from "@/components/settings/panels/provider-plugins-tab";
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
import { createPageQueryClient } from "./page-query-client";

/**
 * Both plugin lists over an in-memory host, each in a scroll box like the
 * Settings tab body's. One plugin's `source` is an install folder far wider
 * than its row, the way a host reports a plugin installed from a path.
 */
const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "plugin-source-fixture",
  websocketUrl: "ws://127.0.0.1:9/plugin-source-fixture",
  version: "2.0.0",
  pid: 1,
  systemHostName: "fixture.local",
  displayName: "Plugin fixture",
  availability: "available",
};
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const queryClient = createPageQueryClient();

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
  plugin(
    "long-source",
    "/synthetic/home/.traycer/host/harness-accounts/claude-code/00000000-0000-4000-8000-000000000000/plugins/cache/fixture-marketplace/long-source/1.9.0",
  ),
  plugin("short-source", "user"),
];

const STATE: ProviderCliState = {
  providerId: "claude-code",
  enabled: true,
  disabledBy: null,
  nativeCapabilities: {
    supportedTabs: ["plugins"],
    mcp: null,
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
    skills: null,
    modelProviders: null,
  },
  selected: { kind: "bundled" },
  candidates: [],
  auth: { status: "unknown", badgeText: null, label: null, detail: null },
  authPending: false,
  checkedAt: null,
  apiKey: { supported: false, configured: false, source: null },
  terminalAgentArgs: "",
  envOverrides: [],
  loginCapability: null,
  availabilityPending: false,
  profiles: [],
};

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `plugin-source-fixture-${String(++requestCounter)}`,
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
      "providers.list": () => ({
        providers: [],
        native: { ok: true, kind: "plugins", plugins: PLUGINS },
      }),
    },
  });

function ScrollBox(props: {
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid={props.testId}
      className="h-64 w-full overflow-y-auto border border-border px-5 py-4"
    >
      {props.children}
    </div>
  );
}

export function FixtureLists(): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  const client = useMemo(
    () =>
      binding === null
        ? null
        : binding.hostClient.createRequesterForHostId(LOCAL_HOST.hostId),
    [binding],
  );
  if (!ready) return null;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
      <ScrollBox testId="host-list">
        <HostPluginsSegment
          isCloudHost={false}
          environmentId={null}
          hostId={LOCAL_HOST.hostId}
          providerId="claude-code"
          canEdit
          readiness={{
            liveReadable: true,
            client,
            isSandbox: false,
            sandboxState: null,
            offlineNote: null,
          }}
          liveState={STATE}
          liveStateLoading={false}
          antigravityContext={null}
          antigravitySelection={null}
        />
      </ScrollBox>
      <ScrollBox testId="provider-list">
        <ProviderPluginsTab state={STATE} />
      </ScrollBox>
    </main>
  );
}

export function Page(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <TooltipProvider>
            <FixtureLists />
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const container = document.getElementById("root");
if (container !== null) createRoot(container).render(<Page />);
