import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  createFakeEnvironmentCloudTransport,
  jsonEnvironmentAnswer,
} from "../../../__tests__/create-fake-runner-host";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/** The real Connectors page over fake server answers. Every write waits until the test answers it. */
interface ConnectorFocusProbe {
  /** The writes sent so far, as "METHOD /path/after/the/environment". */
  readonly writes: () => readonly string[];
  /** Carries out the waiting write. */
  readonly answer: () => void;
  readonly refuse: () => void;
  /** Disconnects `id` as another window would, and rereads the page. */
  readonly disconnectElsewhere: (id: string) => Promise<void>;
}

declare global {
  interface Window {
    __connectorFocus?: ConnectorFocusProbe;
  }
}

const ENVIRONMENT_ID = "env-a";
const ENVIRONMENT_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/`;
const GENERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: ENVIRONMENT_ID,
  roomId: "room-a",
  providerHandle: "handle-a",
  effectiveRole: "editor",
};

interface Service {
  readonly id: string;
  /** How its tools server is signed in, or null when it has none. */
  readonly signIn: "browser" | "token" | null;
  readonly events: boolean;
  readonly serverId: string;
  readonly installKey: string;
  connected: boolean;
  on: boolean;
}

function service(
  index: number,
  options: Pick<Service, "id" | "signIn" | "events" | "on">,
): Service {
  return {
    ...options,
    serverId: `11111111-1111-4111-8111-11111111111${String(index)}`,
    installKey: `22222222-2222-4222-8222-22222222222${String(index)}`,
    connected: true,
  };
}

const SERVICES = [
  service(1, { id: "sentry", signIn: "token", events: false, on: false }),
  service(2, { id: "slack", signIn: "browser", events: true, on: true }),
  service(3, { id: "notion", signIn: "browser", events: false, on: true }),
  service(4, { id: "discord", signIn: null, events: true, on: true }),
  service(5, { id: "pagerduty", signIn: "token", events: true, on: true }),
  service(6, { id: "square", signIn: "token", events: false, on: true }),
];

/** A browser sign-in leaves its server saved when it ends; a pasted token's server goes with it. */
function hasServer(row: Service): boolean {
  return row.signIn === "browser" || (row.signIn === "token" && row.connected);
}

function serverAnswer(row: Service) {
  const token = row.signIn === "token";
  return {
    id: row.serverId,
    name: row.id,
    transport: "http",
    url: CONNECTOR_CATALOGUE.find((entry) => entry.id === row.id)?.url ?? null,
    command: null,
    args: [],
    env: [],
    toolToggles: {},
    status: row.connected ? "CONNECTED" : "DISCONNECTED",
    authType: token ? "PAT" : "OAUTH",
    updatedAt: 10,
    credentials: {
      pat: { present: row.connected, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: row.connected && !token },
    },
  };
}

function eventsAnswer(row: Service) {
  if (!row.events) return null;
  if (!row.connected) return { status: "disconnected", installs: [] };
  return {
    status: "connected",
    installs: [
      {
        id: row.installKey,
        environmentId: ENVIRONMENT_ID,
        provider: row.id,
        vendorAccountId: "vendor-1",
        vendorAccountLabel: null,
        botAddress: null,
        status: "connected",
        statusReason: null,
      },
    ],
  };
}

function serviceAnswer(row: Service) {
  const serverId = hasServer(row) ? row.serverId : null;
  return {
    catalogueId: row.id,
    tools:
      row.signIn === null
        ? null
        : { status: row.connected ? "connected" : "disconnected", serverId },
    events: eventsAnswer(row),
    actionSnapshot: {
      tools:
        serverId === null
          ? null
          : { serverId, updatedAt: "2026-12-12T08:30:00.000Z" },
      install:
        row.events && row.connected
          ? {
              installKey: row.installKey,
              ownershipGeneration: GENERATION,
              credentialRevision: 1,
            }
          : null,
    },
  };
}

function itemAnswer(row: Service) {
  return {
    kind: "mcp_server",
    key: row.id,
    os: null,
    value: { mcpServerId: row.serverId, toolToggles: {}, offFor: [] },
    revision: 1,
    updatedAt: 1,
    writtenBy: { source: "live", hostId: null, hostName: null },
  };
}

function answerRead(route: string): EnvironmentTransportAnswer | null {
  const servers = SERVICES.filter(hasServer);
  if (route === "connector-services")
    return jsonEnvironmentAnswer({ connectors: SERVICES.map(serviceAnswer) });
  if (route === "mcp-servers")
    return jsonEnvironmentAnswer({ servers: servers.map(serverAnswer) });
  if (route === "items")
    return jsonEnvironmentAnswer({
      items: servers.filter((row) => row.on).map(itemAnswer),
    });
  return null;
}

/** Carries out Turn on, a service's Disconnect, its tools' disconnect, or its server's removal. */
function carryOut(write: string): EnvironmentTransportAnswer {
  if (write === "PUT items/mcp_server") {
    for (const row of SERVICES) row.on = true;
    return jsonEnvironmentAnswer({ item: null, replayed: false, revision: 1 });
  }
  const row = SERVICES.find(
    ({ id, serverId }) => write.includes(serverId) || write.includes(`/${id}/`),
  );
  if (row === undefined) return { status: 404, text: "{}" };
  row.connected = false;
  if (write.startsWith("DELETE "))
    return jsonEnvironmentAnswer({ deleted: true });
  return jsonEnvironmentAnswer(
    write.includes(row.serverId)
      ? { server: serverAnswer(row) }
      : { status: "disconnected" },
  );
}

const writes: string[] = [];
let waiting: ((answer: EnvironmentTransportAnswer) => void) | null = null;

function onRequest(
  request: EnvironmentTransportRequest,
): EnvironmentTransportAnswer | null | Promise<EnvironmentTransportAnswer> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(ENVIRONMENT_PATH)) return null;
  const route = pathname.slice(ENVIRONMENT_PATH.length);
  if (request.method === "GET") return answerRead(route);
  writes.push(`${request.method} ${route}`);
  return new Promise((resolve) => {
    waiting = resolve;
  });
}

function settleWrite(answer: EnvironmentTransportAnswer): void {
  if (waiting === null) throw new Error("no write is waiting");
  waiting(answer);
  waiting = null;
}

const USER = createAuthenticatedUserFixture(undefined);
const queryClient = createPageQueryClient();

class FixtureRunner extends MockRunnerHost {
  override readonly environmentTransport = createFakeEnvironmentCloudTransport({
    environments: () => [],
    onRequest,
  });
  override listEnvironments(
    _token: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({ kind: "ok", list: { environments: [] } });
  }
  override validateAuthTokenIdentity(
    _token: string,
  ): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: USER });
  }
}

const runner = new FixtureRunner({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const session = runner.tokenStore.signIn(
  { token: "fixture-token", refreshToken: "fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(USER),
);
useAuthStore.getState().setSignedIn(
  {
    userId: USER.user.id,
    userName: "Fixture",
    email: "fixture@example.invalid",
  },
  { userId: USER.user.id, username: "Fixture" },
  [],
);
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {},
  });
const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory(),
});

window.__connectorFocus = {
  writes: () => [...writes],
  answer: () => {
    settleWrite(carryOut(writes[writes.length - 1]));
  },
  refuse: () => {
    settleWrite({
      status: 409,
      text: JSON.stringify({ error: "refused", code: "in_use" }),
    });
  },
  disconnectElsewhere: async (id) => {
    for (const row of SERVICES) if (row.id === id) row.connected = false;
    await queryClient.invalidateQueries();
  },
};

export function Fixture(): ReactNode {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    void session.then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);
  if (!ready) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <RouterContextProvider router={router}>
            <TooltipProvider>
              <ConfigurationSourceContext value={SOURCE}>
                <main className="mx-auto max-w-3xl p-6">
                  <EnvironmentMcpServersPage />
                </main>
              </ConfigurationSourceContext>
            </TooltipProvider>
          </RouterContextProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<Fixture />);
