import type {
  AuthnItemRow,
  AuthnMcpServer,
} from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { connectorKey } from "@traycer/protocol/environment/custom-connector-requests";
import type { EnvironmentA2aScreeningPolicy } from "@traycer/protocol/host/environment/configuration-contracts";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { SampleWorld } from "../../../../live/sample/host/areas";
import { account } from "./accounts";

/** What one environment of the sample holds. A person's changes land here. */
export interface EnvironmentRecords {
  readonly environment: SettingsEnvironment;
  items: readonly AuthnItemRow[];
  servers: readonly AuthnMcpServer[];
  /** Services whose messages reach the team, by catalogue id. */
  events: readonly string[];
  accounts: Readonly<Record<string, readonly ProviderProfile[]>>;
  screening: EnvironmentA2aScreeningPolicy;
  revision: number;
}

export interface SampleRecords {
  readonly world: SampleWorld;
  readonly environments: ReadonlyMap<string, EnvironmentRecords>;
}

const DAY = 86_400_000;

/** The nth id the sample makes, in the shape the reference checks for. */
export function sampleUuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function item(
  kind: string,
  key: string,
  value: AuthnItemRow["value"],
): AuthnItemRow {
  return {
    kind,
    key,
    os: null,
    value,
    revision: 1,
    updatedAt: Date.now() - 3 * DAY,
    writtenBy: { source: "dashboard", hostId: null, hostName: null },
  };
}

const noCredentials: AuthnMcpServer["credentials"] = {
  pat: { present: false, secretId: null },
  customHeaders: { present: false, secretId: null },
  oauth: { present: false },
};

export function mcpServer(
  id: string,
  name: string,
  more: Partial<AuthnMcpServer>,
): AuthnMcpServer {
  return {
    id,
    updatedAt: Date.now() - 2 * DAY,
    name,
    transport: "http",
    url: null,
    command: null,
    args: [],
    env: [],
    toolToggles: {},
    status: "CONNECTED",
    authType: "NO_AUTH",
    credentials: noCredentials,
    ...more,
  };
}

/** A service from the catalogue the person signed in to in a browser. */
function connected(id: string, catalogueId: string): AuthnMcpServer {
  const entry = CONNECTOR_CATALOGUE.find((row) => row.id === catalogueId);
  return mcpServer(id, entry?.name ?? catalogueId, {
    url: entry?.url ?? null,
    authType: "OAUTH",
    credentials: {
      pat: { present: true, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: true },
    },
  });
}

/** What puts a server on computers: one without it is switched off. */
function used(server: AuthnMcpServer): AuthnItemRow {
  return item("mcp_server", connectorKey(server.name), {
    mcpServerId: server.id,
    toolToggles: {},
  });
}

function personal(environment: SettingsEnvironment): EnvironmentRecords {
  const servers = [
    connected(sampleUuid(1), "linear"),
    mcpServer(sampleUuid(2), "Design tokens", {
      transport: "stdio",
      command: "npx",
      args: ["design-tokens-mcp"],
      env: ["TOKENS_FILE"],
    }),
  ];
  return {
    environment,
    servers,
    items: [
      ...servers.map(used),
      item("provider_enabled", "opencode", { enabled: false }),
      item("provider_options", "claude", { catalogProbeTimeoutSeconds: 30 }),
    ],
    events: [],
    accounts: {
      "claude-code": [
        account("work", "managed", "Work", { accentColor: "#3b82f6" }),
      ],
      codex: [account("own", "managed", "My plan", {})],
    },
    screening: { mode: "human", guide: null, revision: "1" },
    revision: 12,
  };
}

function team(environment: SettingsEnvironment): EnvironmentRecords {
  const servers = [
    connected(sampleUuid(11), "linear"),
    connected(sampleUuid(12), "notion"),
    mcpServer(sampleUuid(13), "Staging database", {
      url: "https://database.example.com/mcp",
      authType: "PAT",
      credentials: {
        ...noCredentials,
        pat: { present: true, secretId: null },
      },
    }),
  ];
  return {
    environment,
    servers,
    items: [
      ...servers.slice(0, 2).map(used),
      item("provider_enabled", "cursor", { enabled: false }),
    ],
    events: ["slack"],
    accounts: {
      "claude-code": [
        account("team", "managed", "Design team", { accentColor: "#10b981" }),
        account("reviews", "managed", "Reviews", { rateLimitStatus: "ok" }),
      ],
      codex: [account("team", "managed", "Design team", {})],
    },
    screening: { mode: "human", guide: null, revision: "4" },
    revision: 31,
  };
}

let current: SampleRecords | null = null;

/** Starts one sample sign-in's records afresh. */
export function startRecords(world: SampleWorld): SampleRecords {
  current = {
    world,
    environments: new Map(
      world.environments.map((environment) => [
        environment.environmentId,
        environment.kind === "personal"
          ? personal(environment)
          : team(environment),
      ]),
    ),
  };
  return current;
}

export function sampleRecords(): SampleRecords {
  if (current === null) throw new Error("The sample has not started.");
  return current;
}
