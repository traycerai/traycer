import type {
  AuthnItemRow,
  AuthnMcpServer,
} from "@traycer-clients/shared/environment/authn-environment-schemas";
import type {
  EnvironmentTransport,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  EnvironmentConnectorsResponse,
  EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import {
  mcpServer,
  sampleRecords,
  sampleUuid,
  type EnvironmentRecords,
} from "./records";

/** Nothing listens there, and no request to it leaves the sample. */
export const sampleCloudUrl = "https://sample.invalid";

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

interface Call {
  readonly method: EnvironmentTransportRequest["method"];
  /** The path under the environment, split at its slashes. */
  readonly path: readonly string[];
  readonly query: URLSearchParams;
  readonly body: Readonly<Record<string, unknown>>;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, code: string): Answer => ({
  status,
  body: { code },
});
const unknownRoute = refused(404, "FST_ERR_NOT_FOUND");
const forbidden = refused(403, "environment_action_forbidden");

/** Services a team can have messages from, besides their tools. */
const SENDS_MESSAGES = new Set(["slack", "linear", "sentry", "gitlab"]);
const OFFERED = [
  "slack",
  "linear",
  "sentry",
  "gitlab",
  "atlassian",
  "notion",
  "pagerduty",
];

let made = 100;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...value }
    : {};
}

const text = (value: unknown) => (typeof value === "string" ? value : null);
const texts = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/** The account service, as far as the sample's Settings asks it anything. */
export const sampleTransport: EnvironmentTransport = async (request) => {
  await pause(request.method === "GET" ? 120 : 350);
  const { status, body } = route(request);
  return { status, text: JSON.stringify(body) };
};

function route({ url, method, body }: EnvironmentTransportRequest): Answer {
  const { pathname, searchParams } = new URL(url);
  const [root, environmentId, ...path] = pathname
    .replace(/^\/api\/v3\//, "")
    .split("/")
    .map(decodeURIComponent);
  if (root !== "environments") return unknownRoute;
  if (environmentId === "me")
    return path[0] === "settings-summary" ? ok(summaries()) : unknownRoute;
  const held = sampleRecords().environments.get(environmentId ?? "");
  if (held === undefined) return refused(404, "environment_not_found");
  if (method !== "GET" && held.environment.effectiveRole === "viewer")
    return forbidden;
  return environment(held, {
    method,
    path,
    query: searchParams,
    body: record(body),
  });
}

function summaries() {
  return {
    version: 1,
    summaries: sampleRecords().world.environments.map((row) => ({
      environmentId: row.environmentId,
      hostCount: row.hostCount,
      effectiveRole: row.effectiveRole,
      memberCount: row.memberCount ?? null,
    })),
  };
}

function environment(held: EnvironmentRecords, call: Call): Answer {
  const reads = call.method === "GET";
  switch (call.path[0]) {
    case "items":
      return items(held, call);
    case "mcp-servers":
      return servers(held, call);
    case "connector-services":
      return services(held, call);
    case "a2a-screening-policy":
      return screening(held, call);
    case "secrets":
      if (!reads) return unknownRoute;
      return ok(
        call.path[1] === "harness-connections"
          ? { connections: [] }
          : { secrets: [], removed: [] },
      );
    case "hosts":
      return reads ? ok(hosts(held, call.query)) : unknownRoute;
    case "host-overrides":
      if (!reads) return unknownRoute;
      return ok(call.path[1] === "summary" ? { hosts: [] } : { overrides: [] });
    case "revision":
      return ok({ revision: String(held.revision) });
    case "connector-installs":
      return reads ? ok({ installs: [] }) : unknownRoute;
    case "connector-install-providers":
      return ok({ providers: [...SENDS_MESSAGES].map((id) => ({ id })) });
    case "model-provider-keys":
      return reads ? ok({ modelProviderKeys: [] }) : unknownRoute;
    case "notices":
      return ok({ notices: [] });
    case "members":
      return reads ? ok(members(held, call.path[1])) : unknownRoute;
    default:
      return unknownRoute;
  }
}

function items(held: EnvironmentRecords, { method, path, query, body }: Call) {
  if (method === "GET") {
    const kind = query.get("kind");
    return ok({ items: held.items.filter((row) => row.kind === kind) });
  }
  const kind = path[1] ?? "";
  const key = text(body.key) ?? "";
  const os = itemOs(body.os);
  const same = (row: AuthnItemRow) =>
    row.kind === kind && row.key === key && row.os === os;
  const known = held.items.find(same) ?? null;
  if ((known?.revision ?? null) !== (body.revision ?? null))
    return {
      status: 409,
      body: { code: "revision_conflict", current: known },
    };
  held.revision += 1;
  const saved: AuthnItemRow | null =
    method === "DELETE"
      ? null
      : {
          kind,
          key,
          os,
          value: JSON.parse(JSON.stringify(body.value ?? null)),
          revision: held.revision,
          updatedAt: Date.now(),
          writtenBy: { source: "dashboard", hostId: null, hostName: null },
        };
  const from = record(body.from);
  held.items = [
    ...held.items.filter(
      (row) => !same(row) && !(row.kind === kind && row.key === from.key),
    ),
    ...(saved === null ? [] : [saved]),
  ];
  return ok({ item: saved, replayed: false, revision: held.revision });
}

function itemOs(value: unknown): AuthnItemRow["os"] {
  return value === "any" ||
    value === "linux" ||
    value === "macos" ||
    value === "windows"
    ? value
    : null;
}

function servers(held: EnvironmentRecords, { method, path, body }: Call) {
  if (method === "GET") return ok({ servers: held.servers });
  const [, id, action] = path;
  if (id === undefined) {
    // A sign-in needs a browser and a service, and the sample has neither.
    if (body.oauth === true) return refused(409, "oauth_not_enabled");
    const server = written(mcpServer(sampleUuid((made += 1)), "", {}), body);
    held.servers = [...held.servers, server];
    return ok({ server });
  }
  const known = held.servers.find((row) => row.id === id);
  if (known === undefined) return refused(404, "mcp_server_not_found");
  if (method === "DELETE") {
    held.servers = held.servers.filter((row) => row !== known);
    held.items = held.items.filter(
      (row) => record(row.value).mcpServerId !== id,
    );
    return ok({ deleted: true });
  }
  if (action === "disconnect") return ok({ server: signOut(held, known) });
  if (action !== undefined) return refused(409, "oauth_not_enabled");
  const server = written(known, body);
  held.servers = held.servers.map((row) => (row === known ? server : row));
  const item = record(body.item);
  if (text(item.key) !== null) {
    const retired = record(item.retire).key;
    held.items = held.items.map((row) =>
      row.kind === "mcp_server" && (row.key === item.key || row.key === retired)
        ? {
            ...row,
            key: text(item.key) ?? row.key,
            value: JSON.parse(JSON.stringify(item.value ?? null)),
            revision: (held.revision += 1),
          }
        : row,
    );
  }
  return ok({ server });
}

function written(server: AuthnMcpServer, body: Call["body"]): AuthnMcpServer {
  const key = text(body.pat) ?? text(body.patSecretId);
  const headers = body.customHeaders ?? null;
  return {
    ...server,
    updatedAt: Date.now(),
    name: text(body.name) ?? server.name,
    transport:
      body.transport === "stdio" || body.transport === "http"
        ? body.transport
        : server.transport,
    url: body.url === undefined ? server.url : text(body.url),
    command: body.command === undefined ? server.command : text(body.command),
    args: body.args === undefined ? server.args : texts(body.args),
    env: body.env === undefined ? server.env : texts(body.env),
    ...(body.pat === undefined && body.customHeaders === undefined
      ? {}
      : {
          authType: key === null ? ("NO_AUTH" as const) : ("PAT" as const),
          credentials: {
            pat: { present: key !== null, secretId: text(body.patSecretId) },
            customHeaders: { present: headers !== null, secretId: null },
            oauth: { present: false },
          },
        }),
  };
}

function signOut(
  held: EnvironmentRecords,
  known: AuthnMcpServer,
): AuthnMcpServer {
  const server: AuthnMcpServer = {
    ...known,
    status: "DISCONNECTED",
    credentials: {
      pat: { present: false, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  };
  held.servers = held.servers.map((row) => (row === known ? server : row));
  return server;
}

function services(held: EnvironmentRecords, { method, path }: Call): Answer {
  const [, id, action] = path;
  if (method === "GET")
    return ok({
      connectors: OFFERED.map((offered) => service(held, offered)),
    } satisfies EnvironmentConnectorsResponse);
  if (id === undefined || action !== "disconnect") return unknownRoute;
  const known = toolsOf(held, id);
  if (known !== undefined) signOut(held, known);
  held.events = held.events.filter((service) => service !== id);
  return ok({ status: "disconnected" });
}

function toolsOf(held: EnvironmentRecords, catalogueId: string) {
  const url = CONNECTOR_CATALOGUE.find(({ id }) => id === catalogueId)?.url;
  return held.servers.find((server) => server.url === url);
}

function service(
  held: EnvironmentRecords,
  catalogueId: string,
): EnvironmentConnectorSummary {
  const { environmentId } = held.environment;
  const server = toolsOf(held, catalogueId);
  const sends = held.events.includes(catalogueId);
  const installKey = sampleUuid(900 + OFFERED.indexOf(catalogueId));
  return {
    catalogueId,
    tools:
      server !== undefined && server.status === "CONNECTED"
        ? { status: "connected", serverId: server.id }
        : { status: "disconnected", serverId: server?.id ?? null },
    events: !SENDS_MESSAGES.has(catalogueId)
      ? null
      : {
          status: sends ? "connected" : "disconnected",
          installs: sends
            ? [
                {
                  id: installKey,
                  environmentId,
                  provider: catalogueId,
                  vendorAccountId: "sample",
                  vendorAccountLabel: held.environment.label,
                  botAddress: null,
                  status: "connected",
                  statusReason: null,
                },
              ]
            : [],
        },
    actionSnapshot: {
      tools:
        server === undefined
          ? null
          : {
              serverId: server.id,
              updatedAt: new Date(server.updatedAt ?? 0).toISOString(),
            },
      install: sends
        ? {
            installKey,
            ownershipGeneration: installKey,
            credentialRevision: 1,
          }
        : null,
    },
  };
}

function screening(held: EnvironmentRecords, { method, body }: Call): Answer {
  if (held.environment.kind !== "team")
    return refused(409, "a2a_screening_policy_team_only");
  if (held.environment.effectiveRole !== "admin") return forbidden;
  if (method === "GET") return ok(held.screening);
  if (body.revision !== held.screening.revision)
    return {
      status: 409,
      body: { code: "a2a_screening_policy_stale", current: held.screening },
    };
  const change = record(body.change);
  held.screening = {
    mode:
      change.kind === "mode" &&
      (change.mode === "auto" || change.mode === "human")
        ? change.mode
        : held.screening.mode,
    guide:
      change.kind === "guide"
        ? text(change.guide)
        : change.kind === "reset_guide"
          ? null
          : held.screening.guide,
    revision: String(Number(held.screening.revision) + 1),
  };
  return ok(held.screening);
}

/** The computers whose settings are in this environment. */
export function hostsIn({ environment }: EnvironmentRecords) {
  return sampleRecords().world.hosts.filter(({ hostId, owner }) =>
    environment.kind === "personal"
      ? owner?.kind === "user" && hostId !== LOCAL
      : owner?.kind === "team" && owner.id === environment.ownerId,
  );
}

/** The one computer whose settings never moved. */
const LOCAL = "studio";

function hosts(held: EnvironmentRecords, query: URLSearchParams) {
  const rows = hostsIn(held).map((host) => ({
    hostId: host.hostId,
    hostName: host.displayName,
    hostKind: host.kind === "sandbox" ? "sandbox" : "personal",
    reportedAt: Date.parse(host.status.lastSeenAt ?? host.createdAt),
    online: host.status.connectivity === "connectable",
    purgePending: false,
    items: [],
    hasLocalRow: false,
    enrolledByUserId: sampleRecords().world.userId,
    boundAt: Date.parse(host.createdAt),
    hostPlatform: host.platform,
    appVersion: host.status.appVersion,
    desiredVersion: null,
    updatePolicy: host.updatePolicy,
    updatesExternallyManaged: false,
    sandboxState: host.sandboxState ?? null,
    overrideCount: 0,
    latestAvailableVersion: host.status.appVersion,
    sharingGeneration: 1,
  }));
  switch (query.get("view")) {
    case "count":
      return { count: rows.length };
    case "summary":
      return {
        latestAvailableVersion: rows[0]?.latestAvailableVersion ?? null,
        summaries: rows,
      };
    default:
      return { hosts: rows };
  }
}

function members(
  { environment }: EnvironmentRecords,
  part: string | undefined,
) {
  if (part === "seats") return { seats: { used: 3, total: 5 } };
  const { userId } = sampleRecords().world;
  return {
    members: [
      {
        id: userId,
        email: "",
        user: { id: userId, name: "You", avatarUrl: null },
        effectiveRole: environment.effectiveRole,
        linkedPlan: false,
        inviteState: "accepted",
        invitedAddress: null,
      },
    ],
    viewer: {
      effectiveRole: environment.effectiveRole,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    },
  };
}
