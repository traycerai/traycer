import { useMemo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import type {
  ProviderMcpCapabilities,
  ProviderMcpServer,
  ProviderMcpTool,
} from "@traycer/protocol/host/provider-native-schemas";
import { ProviderMcpTab } from "@/components/settings/panels/provider-mcp-tab";
import { SettingsMasterDetail } from "@/components/settings/settings-master-detail";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  HostRuntimeContext,
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * Settings, Providers, MCP in the installed phone app, showing the signed-in
 * person's own other computer. `?provider=claude-code` or `codex` picks whose
 * services are listed, and with that which sign-in sentences the rows show.
 * `?text=` is the app's text size. A Refresh is never answered, so its row
 * stays busy.
 */
const params = new URLSearchParams(window.location.search);
const PROVIDER = params.get("provider") === "codex" ? "codex" : "claude-code";
const PROVIDER_LABEL = PROVIDER === "codex" ? "Codex" : "Claude Code";

setMobileApp(true);
setMobileAppPlatform("ios");
setPhoneLayoutOnly(true);
useSettingsStore.getState().setTheme("light");
useSettingsStore.setState({ uiFontSize: Number(params.get("text") ?? "15") });

const TOKEN = "provider-mcp-phone-refresh-token";
const USER = createAuthenticatedUserFixture(undefined);
const HOST_ID = "studio";
const STUDIO: RemoteHostDirectoryEntry = {
  ...keylessDirectoryPq,
  hostId: HOST_ID,
  label: "Studio",
  kind: "remote",
  websocketUrl: "wss://relay.test/attach",
  version: "2.0.0",
  transportDialability: "dialable",
  publicKey: "studio-key",
  relayFuseGrace: false,
  sandbox: null,
  owner: { kind: "user", id: USER.user.id },
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "2.0.0",
    lastSeenAt: null,
  },
};
recordNegotiatedStreamMethodVersions(
  HOST_ID,
  new Map([["providers.mcpRemoteLogin", { major: 1, minor: 0 }]]),
);

class PhoneRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: USER });
  }
}
const runnerHost = new PhoneRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const queryClient = createPageQueryClient();

const CAPABILITIES: ProviderMcpCapabilities = {
  transports: ["stdio", "http"],
  authTypes: ["none", "oauth"],
  authActions: ["login", "logout"],
  actionScopes: {
    list: ["global"],
    add: ["global"],
    update: [],
    remove: ["global"],
    toggleServer: ["global"],
    toggleTool: ["global"],
    discover: ["global"],
    auth: ["global"],
  },
  addServer: "cli",
  removeServer: "cli",
  updateServer: "none",
  perToolBacking: "native",
  statusSource: "native",
  toolsSource: "probe",
  schemasSource: "probe",
  instructionsSource: "probe",
  traycerSessionsOnlyEnforcement: false,
  stdioDegradeNotice: false,
  oauthDegradesToConfigOnly: false,
};

function tool(name: string): ProviderMcpTool {
  return {
    name,
    description: null,
    inputSchema: null,
    enabled: true,
    readOnly: false,
  };
}

function webService(
  name: string,
  overrides: Partial<ProviderMcpServer>,
): ProviderMcpServer {
  return {
    name,
    enabled: true,
    transport: {
      type: "http",
      url: `https://${name}.example.test/mcp`,
      auth: null,
    },
    status: "needs_auth",
    statusSource: "native",
    statusDetail: null,
    tools: [],
    discoveryPending: false,
    instructions: null,
    configOnly: false,
    stdioDegraded: false,
    ...overrides,
  };
}

const SERVERS: ProviderMcpServer[] = [
  webService("linear", {}),
  webService("docs-search", {
    status: "connected",
    tools: [tool("search"), tool("read")],
  }),
  webService("local-notes", {
    transport: { type: "stdio", command: "local-notes", env: null },
  }),
  webService("design-library-europe", {
    status: "error",
    statusDetail: "The saved sign-in has expired.",
  }),
  webService("issue-tracker", { status: "connected", tools: [tool("list")] }),
];

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `provider-mcp-phone-refresh-${String(++requestCounter)}`,
    handlers: {
      "providers.list": ({ native }) =>
        native?.kind === "mcpDiscover"
          ? new Promise<ResponseOfMethod<HostRpcRegistry, "providers.list">>(
              () => undefined,
            )
          : {
              providers: [],
              native: { ok: true, kind: "mcp", servers: SERVERS },
            },
    },
  });

/** Settings points the page at the computer it shows, as here. */
export function StudioBinding(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const listed = useHostDirectoryEntry(HOST_ID) !== null;
  const scoped = useMemo(() => {
    const hostClient = binding?.hostClient.createRequesterForHostId(HOST_ID);
    return binding === null || hostClient === undefined
      ? null
      : { ...binding, hostClient, hostId: HOST_ID };
  }, [binding]);
  if (!listed || scoped === null) return null;
  return (
    <HostRuntimeContext.Provider value={scoped}>
      {props.children}
    </HostRuntimeContext.Provider>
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
          remoteFetcher={() =>
            Promise.resolve({ kind: "hosts", entries: [STUDIO] })
          }
          fallback={null}
        >
          <ThemeProvider>
            <TooltipProvider>
              <StudioBinding>
                <SettingsPanelShell title="Providers">
                  <SettingsMasterDetail
                    railLabel="Providers"
                    rail={null}
                    mobileSelect={PROVIDER_LABEL}
                    phoneDetailHidden={false}
                    railSize="default"
                  >
                    <div className="pb-5">
                      <ProviderMcpTab
                        providerId={PROVIDER}
                        providerLabel={PROVIDER_LABEL}
                        capabilities={CAPABILITIES}
                        cliBinaryResolved
                      />
                    </div>
                  </SettingsMasterDetail>
                </SettingsPanelShell>
              </StudioBinding>
            </TooltipProvider>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const container = document.getElementById("root");
if (container === null) throw new Error("fixture root missing");
const root = createRoot(container);
void runnerHost.tokenStore
  .signIn(
    { token: TOKEN, refreshToken: "provider-mcp-phone-refresh-refresh" },
    credentialsIdentityFromAuthenticatedUser(USER),
  )
  .then(() => root.render(<Page />));
