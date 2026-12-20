// The configuration, MCP, policy and plans methods answered by authn directly,
// in the shapes the host's forwarder answered. The history is
// `configuration-hosts.ts`'s.
import { z } from "zod";
import {
  environmentA2aScreeningPolicySchema,
  environmentConfigurationRevisionResponseSchema,
  type EnvironmentA2aScreeningPolicy,
  type EnvironmentA2aScreeningPolicyPutRequest,
  type EnvironmentA2aScreeningPolicyPutResponse,
  type environmentConfigurationMcpServerDeleteRequestSchema,
  type environmentConfigurationMcpServerSetEnabledRequestSchema,
  type EnvironmentConfigurationItemDeleteRequest,
  type EnvironmentConfigurationItemPutRequest,
  type EnvironmentConfigurationItemWriteResponse,
  type EnvironmentConfigurationItemsResponse,
  type EnvironmentConfigurationMcpServerPutRequestV11,
  type EnvironmentConfigurationMcpServerPutResponseV11,
  type EnvironmentConfigurationMcpServersListResponse,
  type EnvironmentConfigurationPolicyPutRequest,
  type EnvironmentConfigurationRevisionResponse,
  type EnvironmentConfigurationWriteResponse,
  type EnvironmentPlansListResponse,
  type EnvironmentPlansUnlinkResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  CredentialVersion,
  SpendScopeKey,
} from "@traycer/protocol/host/provider-credential-home-schemas";
import {
  GITHUB_CONNECT_CAPABILITY,
  type ConnectorServiceActionSnapshot,
} from "@traycer/protocol/environment/connector-installs";
import {
  ITEM_ROUTE_KINDS,
  MANAGED_PROFILE_IDENTITY_CAPABILITY,
  managedProfileEntryId,
  authnHarnessConnectionsResponseSchema,
  authnHarnessDisconnectResponseSchema,
  authnItemConflictSchema,
  authnItemWriteResponseSchema,
  authnItemsResponseSchema,
  authnManagedProfileBindingSchema,
  authnMcpServerDeleteResponseSchema,
  authnMcpServerConnectResponseSchema,
  authnMcpServerItemValueSchema,
  authnMcpServerResponseSchema,
  authnMcpServersResponseSchema,
  authnSecretsListSchema,
  type AuthnHarnessConnection,
  type AuthnItemRow,
  type AuthnMcpServer,
} from "./authn-environment-schemas";
import { sameConfigurationOs } from "./configuration-item-os";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  isRedirect,
  isSuccess,
  parseSettings,
  readSettings,
  sendSettings,
  SETTINGS_REFUSED_MESSAGE,
  settingsRefusal,
  writeSettingsForHost,
  type EnvironmentAnswer,
  type EnvironmentCloud,
} from "./environment-cloud";
import { readConfigurationHistory } from "./configuration-hosts";
import { isHostNotBound } from "./expected-host";
import { ConnectorStartRefusal } from "./configuration-connectors";

function mutationOutcome(answer: EnvironmentAnswer): {
  outcome: "saved" | "forbidden" | "refused";
  reason: string | null;
} {
  if (answer.status === 403) return { outcome: "forbidden", reason: null };
  if (isSuccess(answer)) return { outcome: "saved", reason: null };
  // Any other answer, a 401 or 5xx too, is the write's refusal.
  if (isRedirect(answer)) throw settingsRefusal(answer);
  return { outcome: "refused", reason: errorBodyCode(answer.body) };
}

function mcpServerCreateOutcome(
  answer: EnvironmentAnswer,
): EnvironmentConfigurationWriteResponse {
  if (answer.status === 401)
    return { outcome: "refused", reason: "unauthorized" };
  return mutationOutcome(answer);
}

/** Authoritative even with zero hosts; never derived from a host or item rows. */
export async function readConfigurationRevision(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentConfigurationRevisionResponse> {
  return parseSettings(
    await sendSettings(
      cloud,
      "GET",
      `${environmentPath(environmentId)}/revision`,
      null,
    ),
    environmentConfigurationRevisionResponseSchema,
  );
}

/** `capabilities` is what this reader declares to authn; none reads the released value shapes. */
export async function readConfigurationItems(
  cloud: EnvironmentCloud,
  environmentId: string,
  capabilities: readonly string[],
): Promise<EnvironmentConfigurationItemsResponse> {
  return readConfigurationItemsWithSettlement(
    cloud,
    environmentId,
    false,
    capabilities,
  );
}

export async function readConfigurationItemsSettled(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentConfigurationItemsResponse> {
  return readConfigurationItemsWithSettlement(cloud, environmentId, true, []);
}

type ConfigurationItemRouteKind = (typeof ITEM_ROUTE_KINDS)[number];

/**
 * Reads one `kind`'s items in `environmentId`. `capabilities` is what this
 * reader declares to authn; none reads the released value shapes.
 */
export async function readConfigurationItemKind(
  cloud: EnvironmentCloud,
  environmentId: string,
  kind: ConfigurationItemRouteKind,
  capabilities: readonly string[],
  signal: AbortSignal | null,
): Promise<EnvironmentConfigurationItemsResponse> {
  const path = `${environmentPath(environmentId)}/items?kind=${encodeURIComponent(kind)}`;
  const answer = await readSettings(cloud, path, capabilities, signal);
  // An older authn has no route for a newer kind: that kind has no rows, and every
  // other kind still reads.
  if (
    answer.status === 400 &&
    errorBodyCode(answer.body) === "kind_not_item_route"
  ) {
    return { items: [] };
  }
  return parseSettings(answer, authnItemsResponseSchema);
}

async function readConfigurationItemsWithSettlement(
  cloud: EnvironmentCloud,
  environmentId: string,
  settleAll: boolean,
  capabilities: readonly string[],
): Promise<EnvironmentConfigurationItemsResponse> {
  const reads = ITEM_ROUTE_KINDS.map((kind) =>
    readConfigurationItemKind(cloud, environmentId, kind, capabilities, null),
  );
  if (!settleAll) {
    const pages = await Promise.all(reads);
    return { items: pages.flatMap((page) => page.items) };
  }
  const results = await Promise.allSettled(reads);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures);
  return {
    items: results.flatMap((result) =>
      result.status === "fulfilled" ? result.value.items : [],
    ),
  };
}

/**
 * Which row a refused put named: a rename's renamed row (`from`, moved or
 * gone) or the row at the put's own address (`key`; for a rename, its new
 * name is taken). Null for an answer that is not a refusal.
 */
export interface ConfigurationItemPutRefusal {
  readonly refusedAt: "from" | "key" | null;
}

interface ItemWriteAnswer {
  readonly response: EnvironmentConfigurationItemWriteResponse;
  /** The row a 409 named; null for a gone row and for every other answer. */
  readonly conflicting: AuthnItemRow | null;
}

async function itemWriteOutcome(
  cloud: EnvironmentCloud,
  environmentId: string,
  kind: string,
  answer: EnvironmentAnswer,
): Promise<ItemWriteAnswer> {
  if (answer.status === 403)
    return { response: { outcome: "forbidden" }, conflicting: null };
  if (answer.status === 409) {
    const conflict = authnItemConflictSchema.safeParse(answer.body);
    if (conflict.success) {
      const current = conflict.data.current;
      if (current === null)
        return {
          response: { outcome: "conflict", current: null },
          conflicting: null,
        };
      let changedBy: string | null = null;
      try {
        // The row the refusal named: for a rename, either side.
        const history = await readConfigurationHistory(cloud, {
          environmentId,
          subject: { kind, key: current.key },
        });
        const matching = history.entries.filter(
          (entry) => entry.at === current.updatedAt && entry.actor !== null,
        );
        if (matching.length === 1)
          changedBy = matching[0]?.actor?.label ?? null;
      } catch {
        // A missing actor label must not hide the authoritative conflict.
      }
      return {
        response: {
          outcome: "conflict",
          current: {
            revision: current.revision,
            changedBy,
            changedAt: current.updatedAt,
          },
        },
        conflicting: current,
      };
    }
  }
  if (answer.status === 204)
    return {
      response: { outcome: "saved", revision: null },
      conflicting: null,
    };
  const written = parseSettings(answer, authnItemWriteResponseSchema);
  return {
    response: { outcome: "saved", revision: written.revision },
    conflicting: null,
  };
}

/** A rename's refusal is its renamed row's when authn names that row, or no row (it is gone). */
function refusalOf(
  answer: ItemWriteAnswer,
  from: EnvironmentConfigurationItemPutRequest["from"],
): ConfigurationItemPutRefusal["refusedAt"] {
  if (answer.response.outcome !== "conflict") return null;
  if (from === null) return "key";
  const row = answer.conflicting;
  return row === null ||
    (row.key === from.key && sameConfigurationOs(row.os, from.os))
    ? "from"
    : "key";
}

/** One row's put or delete. */
export type ConfigurationItemWrite =
  | {
      readonly method: "PUT";
      readonly request: EnvironmentConfigurationItemPutRequest;
    }
  | {
      readonly method: "DELETE";
      readonly request: EnvironmentConfigurationItemDeleteRequest;
    };

async function sendItemWrite(
  cloud: EnvironmentCloud,
  { method, request }: ConfigurationItemWrite,
  hostId: string | null,
): Promise<EnvironmentAnswer> {
  const { environmentId, kind, ...body } = request;
  // People control tool and provider switches on the existing managed item.
  // Only the GitHub connection can move the item or change its server.
  if (kind === "mcp_server") {
    const servers = await readMcpServers(cloud, environmentId);
    const from = method === "PUT" ? request.from?.key : undefined;
    const serverId =
      method === "PUT"
        ? authnMcpServerItemValueSchema.safeParse(request.value).data
            ?.mcpServerId
        : undefined;
    for (const server of servers) {
      if (server.managedGithub === undefined) continue;
      const { nativeKey } = server.managedGithub;
      if (
        method === "PUT" &&
        request.from === null &&
        request.key === nativeKey &&
        serverId === server.id
      )
        continue;
      if (
        request.key === nativeKey ||
        from === nativeKey ||
        request.key === server.name ||
        from === server.name ||
        serverId === server.id
      ) {
        throw new EnvironmentCloudError("refused", SETTINGS_REFUSED_MESSAGE);
      }
    }
  }
  const path = `${environmentPath(environmentId)}/items/${encodeURIComponent(kind)}`;
  // Only a rename names `from`: an authn from before renames refuses a body
  // that carries it, and a plain put must still reach that one.
  const sent = Object.fromEntries(
    Object.entries({ ...body, upload: null }).filter(
      ([field, value]) => field !== "from" || value !== null,
    ),
  );
  return hostId === null
    ? sendSettings(cloud, method, path, sent)
    : writeSettingsForHost(cloud, method, path, sent, hostId);
}

export async function putConfigurationItem(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationItemPutRequest,
): Promise<
  EnvironmentConfigurationItemWriteResponse & ConfigurationItemPutRefusal
> {
  const answer = await itemWriteOutcome(
    cloud,
    request.environmentId,
    request.kind,
    await sendItemWrite(cloud, { method: "PUT", request }, null),
  );
  return { ...answer.response, refusedAt: refusalOf(answer, request.from) };
}

export async function deleteConfigurationItem(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationItemDeleteRequest,
): Promise<EnvironmentConfigurationItemWriteResponse> {
  const answer = await itemWriteOutcome(
    cloud,
    request.environmentId,
    request.kind,
    await sendItemWrite(cloud, { method: "DELETE", request }, null),
  );
  return answer.response;
}

/** An item write's answer, or authn's refusal of one whose computer left its environment. */
export type ConfigurationItemWriteForHostAnswer =
  | EnvironmentConfigurationItemWriteResponse
  | { readonly outcome: "host_not_bound" };

/**
 * The same write, held to `hostId` still being in the write's environment
 * when one is named. Authn's `host_not_bound` refusal is answered apart from
 * any other 409.
 */
export async function writeConfigurationItemForHost(
  cloud: EnvironmentCloud,
  write: ConfigurationItemWrite,
  hostId: string | null,
): Promise<ConfigurationItemWriteForHostAnswer> {
  const answer = await sendItemWrite(cloud, write, hostId);
  if (isHostNotBound(answer.status, answer.body))
    return { outcome: "host_not_bound" };
  const { environmentId, kind } = write.request;
  return (await itemWriteOutcome(cloud, environmentId, kind, answer)).response;
}

interface McpServerItem {
  readonly key: string;
  readonly revision: number;
  readonly mcpServerId: string;
  readonly toolToggles: Readonly<
    Record<string, Readonly<Record<string, boolean>>>
  >;
  readonly offFor: readonly string[];
}

async function readMcpServerItems(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<McpServerItem[]> {
  const page = parseSettings(
    await sendSettings(
      cloud,
      "GET",
      `${environmentPath(environmentId)}/items?kind=mcp_server`,
      null,
    ),
    authnItemsResponseSchema,
  );
  return page.items.flatMap((row) => {
    const value = authnMcpServerItemValueSchema.safeParse(row.value);
    return value.success
      ? [
          {
            key: row.key,
            revision: row.revision,
            mcpServerId: value.data.mcpServerId,
            toolToggles: value.data.toolToggles,
            offFor: value.data.offFor ?? [],
          },
        ]
      : [];
  });
}

/** An `mcp_server` item's whole value: its server, tool switches and `offFor`. */
function sameMcpServerItemValue(a: McpServerItem, b: McpServerItem): boolean {
  const providers = Object.keys(a.toolToggles);
  return (
    a.mcpServerId === b.mcpServerId &&
    a.offFor.length === b.offFor.length &&
    a.offFor.every((target, index) => b.offFor[index] === target) &&
    providers.length === Object.keys(b.toolToggles).length &&
    providers.every((provider) => {
      const tools = a.toolToggles[provider];
      const other = b.toolToggles[provider];
      if (tools === undefined || other === undefined) return false;
      const names = Object.keys(tools);
      return (
        names.length === Object.keys(other).length &&
        names.every((name) => tools[name] === other[name])
      );
    })
  );
}

interface ListedSecret {
  readonly name: string;
  readonly kind: string;
}

/**
 * authn writes a server's own copy as an `mcp_credential` named after it and
 * revokes it with the server; a picked secret is only unbound.
 */
function ownCopyOf(server: AuthnMcpServer, secret: ListedSecret): boolean {
  const prefix = `MCP_${server.id.replace(/-/g, "").toUpperCase()}_`;
  return secret.kind === "mcp_credential" && secret.name.startsWith(prefix);
}

/** Which secret holds it, never its value. */
function listedCredential(
  server: AuthnMcpServer,
  secrets: ReadonlyMap<string, ListedSecret>,
): {
  kind: "none" | "secret" | "oauth";
  secretId: string | null;
  secretName: string | null;
  owned: boolean;
} {
  if (
    !server.credentials.customHeaders.present &&
    (server.authType === "OAUTH" ||
      (server.authType === undefined && server.credentials.oauth.present)) &&
    (server.status === "CONNECTED" || !server.credentials.pat.present)
  ) {
    return { kind: "oauth", secretId: null, secretName: null, owned: false };
  }
  // The applier's order: custom headers, else the PAT.
  const held = server.credentials.customHeaders.present
    ? server.credentials.customHeaders
    : server.credentials.pat;
  if (held.present) {
    if (held.secretId === null) {
      return { kind: "secret", secretId: null, secretName: null, owned: true };
    }
    const secret = secrets.get(held.secretId);
    return {
      kind: "secret",
      secretId: held.secretId,
      secretName: secret?.name ?? null,
      owned: secret !== undefined && ownCopyOf(server, secret),
    };
  }
  return { kind: "none", secretId: null, secretName: null, owned: false };
}

function credentialBody(
  credential: EnvironmentConfigurationMcpServerPutRequestV11["credential"],
  creating: boolean,
): Record<string, unknown> {
  switch (credential.kind) {
    case "unchanged":
      return creating ? { pat: null, customHeaders: null } : {};
    case "none":
      return { pat: null, customHeaders: null };
    case "pat":
      return { pat: credential.pat, customHeaders: null };
    case "headers":
      return { pat: null, customHeaders: credential.headers };
    case "secret":
      return creating
        ? { pat: null, customHeaders: null, patSecretId: credential.secretId }
        : { customHeaders: null, patSecretId: credential.secretId };
  }
}

/** The combined row's catalogue and the snapshot that row rendered. Never built here. */
export interface RenderedMcpServerFence {
  readonly catalogueId: string;
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
}

function withRenderedFence(
  body: Record<string, unknown>,
  fence: RenderedMcpServerFence | null,
): Record<string, unknown> {
  if (fence === null) return body;
  return {
    ...body,
    catalogueId: fence.catalogueId,
    actionSnapshot: fence.actionSnapshot,
  };
}

/** `offFor` omitted when empty, as released hosts parse it. */
function mcpServerItemValue(
  mcpServerId: string,
  toolToggles: EnvironmentConfigurationMcpServerPutRequestV11["toolToggles"],
  offFor: readonly string[],
): Record<string, unknown> {
  return offFor.length === 0
    ? { mcpServerId, toolToggles }
    : { mcpServerId, toolToggles, offFor: [...offFor] };
}

export type ConfigurationConnectorServer =
  EnvironmentConfigurationMcpServersListResponse["servers"][number] & {
    authType: "NO_AUTH" | "PAT" | "OAUTH" | null;
    managedGithub?: AuthnMcpServer["managedGithub"];
    oauthConnected: boolean;
    oauthPresent: boolean;
  };

async function readMcpServers(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<AuthnMcpServer[]> {
  const answer = await readSettings(
    cloud,
    `${environmentPath(environmentId)}/mcp-servers`,
    [GITHUB_CONNECT_CAPABILITY],
    null,
  );
  return parseSettings(answer, authnMcpServersResponseSchema).servers;
}

// Item rows don't carry ownership. Check the server before any generic write,
// including a delete that would otherwise retire its item first.
async function editableMcpServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  serverId: string,
): Promise<AuthnMcpServer | undefined> {
  const servers = await readMcpServers(cloud, environmentId);
  return servers.find(
    (server) => server.id === serverId && server.managedGithub === undefined,
  );
}

export async function listConfigurationMcpServers(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<{ servers: ConfigurationConnectorServer[] }> {
  const path = environmentPath(environmentId);
  const [listed, items, secrets] = await Promise.all([
    readMcpServers(cloud, environmentId),
    readMcpServerItems(cloud, environmentId),
    sendSettings(cloud, "GET", `${path}/secrets`, null).then((answer) =>
      parseSettings(answer, authnSecretsListSchema),
    ),
  ]);
  const secretsById = new Map(
    secrets.secrets.map((secret) => [
      secret.id,
      { name: secret.name, kind: secret.kind },
    ]),
  );
  return {
    servers: listed.map((server) => {
      const item = items.find((row) => row.mcpServerId === server.id);
      return {
        serverId: server.id,
        name: server.name,
        transport: server.transport,
        url: server.url,
        command: server.command,
        args: server.args,
        env: server.env,
        authType: server.authType ?? null,
        ...(server.managedGithub === undefined
          ? {}
          : { managedGithub: server.managedGithub }),
        oauthPresent: server.credentials.oauth.present,
        oauthConnected:
          server.status === "CONNECTED" &&
          server.authType === "OAUTH" &&
          server.credentials.oauth.present &&
          server.credentials.pat.present &&
          !server.credentials.customHeaders.present,
        credential: listedCredential(server, secretsById),
        item:
          item === undefined
            ? null
            : {
                key: item.key,
                revision: item.revision,
                toolToggles: item.toolToggles,
                offFor: [...item.offFor],
              },
      };
    }),
  };
}

/**
 * `seenItemRevision`: the server item's revision the editor showed, null when it
 * showed none. An item moved since is a revision conflict.
 */
export async function putConfigurationMcpServer(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationMcpServerPutRequestV11,
  seenItemRevision: number | null,
  fence: RenderedMcpServerFence | null,
): Promise<EnvironmentConfigurationMcpServerPutResponseV11> {
  const { environmentId, serverId, credential, offFor, ...body } = request;
  // The broker binds a credential to an http destination; a stdio server has none.
  if (
    body.transport === "stdio" &&
    credential.kind !== "none" &&
    credential.kind !== "unchanged"
  ) {
    return { outcome: "refused", reason: "stdio_credential", serverId: null };
  }
  const path = environmentPath(environmentId);
  const items = await readMcpServerItems(cloud, environmentId);
  const held =
    serverId === null
      ? undefined
      : items.find((row) => row.mcpServerId === serverId);
  if (
    items.some((row) => row.key === body.name && row.mcpServerId !== serverId)
  ) {
    return { outcome: "refused", reason: "name_taken", serverId: null };
  }
  if (serverId !== null && (held?.revision ?? null) !== seenItemRevision) {
    return { outcome: "refused", reason: "revision_conflict", serverId: null };
  }
  if (serverId !== null) {
    if (
      (await editableMcpServer(cloud, environmentId, serverId)) === undefined
    ) {
      return {
        outcome: "refused",
        reason: "mcp_server_not_found",
        serverId: null,
      };
    }
    // One request: authn writes the row, its item and a rename's old key in one commit.
    // A server switched off has no item and stays off: only its row is written.
    const { toolToggles, ...definition } = body;
    const released =
      held === undefined
        ? { ...definition, ...credentialBody(credential, false) }
        : {
            ...body,
            ...credentialBody(credential, false),
            item: {
              key: body.name,
              value: mcpServerItemValue(serverId, toolToggles, offFor),
              revision: held.key === body.name ? held.revision : null,
              retire:
                held.key === body.name
                  ? null
                  : { key: held.key, revision: held.revision },
            },
          };
    const answer = await sendSettings(
      cloud,
      "PATCH",
      `${path}/mcp-servers/${encodeURIComponent(serverId)}`,
      withRenderedFence(released, fence),
    );
    if (answer.status === 403) {
      return { outcome: "forbidden", reason: null, serverId: null };
    }
    if (isRedirect(answer)) throw settingsRefusal(answer);
    if (!isSuccess(answer)) {
      return {
        outcome: "refused",
        reason:
          errorBodyCode(answer.body) ??
          (answer.status === 409 ? "revision_conflict" : "item_refused"),
        serverId: null,
      };
    }
    return {
      outcome: "saved",
      reason: null,
      serverId: parseSettings(answer, authnMcpServerResponseSchema).server.id,
    };
  }
  const answer = await sendSettings(
    cloud,
    "POST",
    `${path}/mcp-servers`,
    withRenderedFence({ ...body, ...credentialBody(credential, true) }, fence),
  );
  const written = mcpServerCreateOutcome(answer);
  if (written.outcome !== "saved") return { ...written, serverId: null };
  const saved = parseSettings(answer, authnMcpServerResponseSchema).server;
  // The row reaches hosts only through its item: a row whose item cannot be written
  // is removed, and authn revokes its credentials with it.
  const rollBack = async (): Promise<void> => {
    try {
      await sendSettings(
        cloud,
        "DELETE",
        `${path}/mcp-servers/${encodeURIComponent(saved.id)}`,
        null,
      );
    } catch {
      // The refusal below is what the person reads; a failed rollback leaves
      // a row with no item, which reaches no host.
    }
  };
  let itemAnswer: EnvironmentAnswer;
  try {
    itemAnswer = await sendSettings(cloud, "PUT", `${path}/items/mcp_server`, {
      key: body.name,
      os: null,
      value: mcpServerItemValue(saved.id, body.toolToggles, offFor),
      revision: null,
      upload: null,
    });
  } catch (error) {
    await rollBack();
    throw error;
  }
  if (isSuccess(itemAnswer)) {
    return { outcome: "saved", reason: null, serverId: saved.id };
  }
  await rollBack();
  if (itemAnswer.status === 401 || itemAnswer.status === 403) {
    return {
      outcome: "refused",
      reason: itemAnswer.status === 401 ? "unauthorized" : "forbidden",
      serverId: null,
    };
  }
  if (isRedirect(itemAnswer)) throw settingsRefusal(itemAnswer);
  return {
    outcome: "refused",
    reason:
      itemAnswer.status === 409
        ? "name_taken"
        : (errorBodyCode(itemAnswer.body) ?? "item_refused"),
    serverId: null,
  };
}

export async function connectConfigurationMcpServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  serverId: string,
  fence: RenderedMcpServerFence | null,
): Promise<{ authorizationUrl: string | null; reason: string | null }> {
  if ((await editableMcpServer(cloud, environmentId, serverId)) === undefined) {
    return { authorizationUrl: null, reason: "mcp_server_not_found" };
  }
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/mcp-servers/${encodeURIComponent(serverId)}/connect`,
    fence === null
      ? null
      : {
          catalogueId: fence.catalogueId,
          actionSnapshot: fence.actionSnapshot,
        },
  );
  if (!isSuccess(answer)) {
    const reason = errorBodyCode(answer.body);
    if (
      (answer.status === 403 && reason === "environment_action_forbidden") ||
      (answer.status === 404 && reason === "environment_not_found")
    ) {
      const refusal = settingsRefusal(answer);
      throw new ConnectorStartRefusal(refusal.kind, reason, refusal.message);
    }
    switch (reason) {
      case "connector_credential_conflict":
      case "connector_not_ready":
      case "mcp_server_not_found":
      case "oauth_client_unconfigured":
      case "oauth_not_enabled":
      case "revision_conflict":
      case "relay_unavailable":
      case "broker_unavailable":
        return { authorizationUrl: null, reason };
    }
  }
  return {
    authorizationUrl: parseSettings(answer, authnMcpServerConnectResponseSchema)
      .authorizationUrl,
    reason: null,
  };
}

/** OAuth rows stay off computers until authn commits their item on callback. */
export async function createConfigurationOAuthMcpServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  name: string,
  url: string,
  catalogueId: string,
  fence: RenderedMcpServerFence | null,
): Promise<EnvironmentConfigurationMcpServerPutResponseV11> {
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/mcp-servers`,
    withRenderedFence(
      {
        name,
        transport: "http",
        url,
        command: null,
        args: [],
        env: [],
        toolToggles: {},
        pat: null,
        customHeaders: null,
        oauth: true,
        catalogueId,
      },
      fence,
    ),
  );
  const result = mcpServerCreateOutcome(answer);
  if (result.outcome !== "saved") return { ...result, serverId: null };
  return {
    ...result,
    serverId: parseSettings(answer, authnMcpServerResponseSchema).server.id,
  };
}

export async function disconnectConfigurationMcpServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  serverId: string,
  fence: RenderedMcpServerFence | null,
): Promise<void> {
  if ((await editableMcpServer(cloud, environmentId, serverId)) === undefined) {
    throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
  }
  parseSettings(
    await sendSettings(
      cloud,
      "POST",
      `${environmentPath(environmentId)}/mcp-servers/${encodeURIComponent(serverId)}/disconnect`,
      fence === null
        ? null
        : {
            catalogueId: fence.catalogueId,
            actionSnapshot: fence.actionSnapshot,
          },
    ),
    authnMcpServerResponseSchema,
  );
}

export async function deleteConfigurationMcpServer(
  cloud: EnvironmentCloud,
  request: z.infer<typeof environmentConfigurationMcpServerDeleteRequestSchema>,
  fence: RenderedMcpServerFence | null,
): Promise<EnvironmentConfigurationWriteResponse> {
  const path = environmentPath(request.environmentId);
  const server = await editableMcpServer(
    cloud,
    request.environmentId,
    request.serverId,
  );
  if (server === undefined) {
    return { outcome: "refused", reason: "mcp_server_not_found" };
  }
  if (fence !== null) {
    const guarded = await sendSettings(
      cloud,
      "DELETE",
      `${path}/mcp-servers/${encodeURIComponent(request.serverId)}`,
      {
        catalogueId: fence.catalogueId,
        actionSnapshot: fence.actionSnapshot,
      },
    );
    const guardedOutcome = mutationOutcome(guarded);
    if (guardedOutcome.outcome === "saved") {
      parseSettings(guarded, authnMcpServerDeleteResponseSchema);
    }
    return guardedOutcome;
  }
  const items = await readMcpServerItems(cloud, request.environmentId);
  // The item first: its removal retires the server on every host.
  for (const item of items.filter(
    (row) => row.mcpServerId === request.serverId,
  )) {
    const removed = mutationOutcome(
      await sendSettings(cloud, "DELETE", `${path}/items/mcp_server`, {
        key: item.key,
        os: null,
        revision: item.revision,
        upload: null,
      }),
    );
    if (removed.outcome !== "saved") return removed;
  }
  const answer = await sendSettings(
    cloud,
    "DELETE",
    `${path}/mcp-servers/${encodeURIComponent(request.serverId)}`,
    null,
  );
  const outcome = mutationOutcome(answer);
  if (outcome.outcome === "saved") {
    parseSettings(answer, authnMcpServerDeleteResponseSchema);
  }
  return outcome;
}

/**
 * A server's Enabled switch. Switching a catalogue row off carries the fence
 * its combined row rendered: the server PATCH answers first, so a refused
 * fence returns before the item is touched.
 */
export async function setConfigurationMcpServerEnabled(
  cloud: EnvironmentCloud,
  request: z.infer<
    typeof environmentConfigurationMcpServerSetEnabledRequestSchema
  >,
  fence: RenderedMcpServerFence | null,
): Promise<EnvironmentConfigurationWriteResponse> {
  const path = environmentPath(request.environmentId);
  const server = await editableMcpServer(
    cloud,
    request.environmentId,
    request.serverId,
  );
  if (server === undefined) {
    return { outcome: "refused", reason: "mcp_server_not_found" };
  }
  const items = await readMcpServerItems(cloud, request.environmentId);
  const held = items.find((row) => row.mcpServerId === request.serverId);
  if (!request.enabled) {
    if (held === undefined) return { outcome: "saved", reason: null };
    // A tool switch writes the item alone: the row keeps them while the server is off.
    const kept = mutationOutcome(
      await sendSettings(
        cloud,
        "PATCH",
        `${path}/mcp-servers/${encodeURIComponent(request.serverId)}`,
        withRenderedFence({ toolToggles: held.toolToggles }, fence),
      ),
    );
    if (kept.outcome !== "saved") return kept;
    // A PATCH that moves a credential the row still held encrypted marks the
    // item, moving its revision, and answers with the row alone. The re-read
    // row's revision is adopted when its value matches the held one, so a server
    // switched off and on elsewhere inside this round trip is removed too; any
    // other change, or a failed read, sends the held revision.
    let revision = held.revision;
    try {
      const marked = (
        await readMcpServerItems(cloud, request.environmentId)
      ).find(
        (row) => row.key === held.key && sameMcpServerItemValue(row, held),
      );
      if (marked !== undefined) revision = marked.revision;
    } catch {
      // The DELETE below answers for the switch.
    }
    return mutationOutcome(
      await sendSettings(cloud, "DELETE", `${path}/items/mcp_server`, {
        key: held.key,
        os: null,
        revision,
        upload: null,
      }),
    );
  }
  if (held !== undefined) return { outcome: "saved", reason: null };
  if (items.some((row) => row.key === server.name)) {
    return { outcome: "refused", reason: "name_taken" };
  }
  const answer = await sendSettings(cloud, "PUT", `${path}/items/mcp_server`, {
    key: server.name,
    os: null,
    value: mcpServerItemValue(server.id, server.toolToggles, []),
    revision: null,
    upload: null,
  });
  if (answer.status === 409) {
    return { outcome: "refused", reason: "name_taken" };
  }
  return mutationOutcome(answer);
}

export async function putConfigurationPolicy(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationPolicyPutRequest,
): Promise<EnvironmentConfigurationWriteResponse> {
  return mutationOutcome(
    await sendSettings(
      cloud,
      "PUT",
      `${environmentPath(request.environmentId)}/policy`,
      { body: request.body, policyVersion: request.policyVersion },
    ),
  );
}

function a2aScreeningPolicyPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/a2a-screening-policy`;
}

const a2aScreeningPolicyStaleSchema = z.object({
  code: z.literal("a2a_screening_policy_stale"),
  current: environmentA2aScreeningPolicySchema,
});

/**
 * A team environment's screening policy, for a current Admin. A member who is
 * not one is `forbidden`; an environment that no longer resolves is
 * `not_readable`.
 */
export async function readA2aScreeningPolicy(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentA2aScreeningPolicy> {
  const answer = await sendSettings(
    cloud,
    "GET",
    a2aScreeningPolicyPath(environmentId),
    null,
  );
  if (
    answer.status === 404 &&
    errorBodyCode(answer.body) === "environment_not_found"
  ) {
    throw new EnvironmentCloudError("not_readable", SETTINGS_REFUSED_MESSAGE);
  }
  return parseSettings(answer, environmentA2aScreeningPolicySchema);
}

/**
 * One change against the revision the editor read. A 200 is `saved` with the
 * policy as it stands, whether or not its revision moved. Only authn's coded
 * refusals are answers; any other failure is the caller's error.
 */
export async function putA2aScreeningPolicy(
  cloud: EnvironmentCloud,
  request: EnvironmentA2aScreeningPolicyPutRequest,
): Promise<EnvironmentA2aScreeningPolicyPutResponse> {
  const answer = await sendSettings(
    cloud,
    "PUT",
    a2aScreeningPolicyPath(request.environmentId),
    { revision: request.revision, change: request.change },
  );
  if (isSuccess(answer)) {
    return {
      outcome: "saved",
      policy: parseSettings(answer, environmentA2aScreeningPolicySchema),
    };
  }
  const code = errorBodyCode(answer.body);
  if (answer.status === 409) {
    const stale = a2aScreeningPolicyStaleSchema.safeParse(answer.body);
    if (stale.success) return { outcome: "stale", current: stale.data.current };
    if (code === "a2a_screening_policy_team_only")
      return { outcome: "refused", reason: "team_only" };
  }
  if (answer.status === 403) return { outcome: "forbidden" };
  if (answer.status === 400 && code === "a2a_screening_policy_invalid")
    return { outcome: "refused", reason: "invalid" };
  if (answer.status === 404 && code === "environment_not_found")
    return { outcome: "refused", reason: "environment_not_found" };
  if (answer.status === 401)
    return { outcome: "refused", reason: "unauthorized" };
  throw settingsRefusal(answer);
}

function planStatus(
  connection: AuthnHarnessConnection,
): "linked" | "pending" | "expired" | "empty" {
  switch (connection.status) {
    case "connected":
    case "staged":
      return "linked";
    case "pending":
      return "pending";
    case "expired":
    case "failed":
      return "expired";
    case "absent":
      return "empty";
  }
}

async function planConnections(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<AuthnHarnessConnection[]> {
  return parseSettings(
    await sendSettings(
      cloud,
      "GET",
      `${environmentPath(environmentId)}/secrets/harness-connections`,
      null,
    ),
    authnHarnessConnectionsResponseSchema,
  ).connections;
}

export async function listConfigurationPlans(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentPlansListResponse> {
  const connections = await planConnections(cloud, environmentId);
  return {
    plans: connections
      .filter((connection) => connection.kind !== "api_key")
      .map((connection) => ({
        profileId: connection.profileId,
        bindingVersion: connection.bindingVersion ?? null,
        harness: connection.harnessId,
        status: planStatus(connection),
        linkedBy:
          connection.linkedBy === null
            ? null
            : {
                name: connection.linkedBy.displayName,
                you: connection.linkedBy.you,
              },
      })),
  };
}

export async function readHarnessConnectionKind(
  cloud: EnvironmentCloud,
  environmentId: string,
  harnessId: string,
  profileId: string,
): Promise<string | null> {
  const connection = (await planConnections(cloud, environmentId)).find(
    (row) => row.profileId === profileId && row.harnessId === harnessId,
  );
  return connection?.kind ?? null;
}

export interface ManagedProfileBinding {
  readonly entryProfileId: string;
  readonly bindingVersion: CredentialVersion | null;
  readonly spendScopeKey: SpendScopeKey | null;
}

function managedProfileValue(
  items: readonly AuthnItemRow[],
  harnessId: string,
  profileId: string,
): z.infer<typeof authnManagedProfileBindingSchema> | null {
  const key = `${harnessId}:${profileId}`;
  const item = items.find(
    (row) => row.kind === "managed_profile" && row.key === key,
  );
  if (item === undefined) return null;
  const value = authnManagedProfileBindingSchema.safeParse(item.value);
  if (!value.success)
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  return value.data;
}

/** The binding of the family entry `profileId` belongs to. */
export async function readManagedProfileBinding(
  cloud: EnvironmentCloud,
  environmentId: string,
  harnessId: string,
  profileId: string,
): Promise<ManagedProfileBinding | null> {
  const { items } = parseSettings(
    await readSettings(
      cloud,
      `${environmentPath(environmentId)}/items?kind=managed_profile`,
      [MANAGED_PROFILE_IDENTITY_CAPABILITY],
      null,
    ),
    authnItemsResponseSchema,
  );
  const own = managedProfileValue(items, harnessId, profileId);
  if (own === null) return null;
  const entryProfileId = managedProfileEntryId(own, profileId);
  const entry =
    entryProfileId === profileId
      ? own
      : managedProfileValue(items, harnessId, entryProfileId);
  if (entry === null) return null;
  return {
    entryProfileId,
    bindingVersion: entry.bindingVersion ?? null,
    spendScopeKey: entry.spendScopeKey ?? null,
  };
}

function planUnlinkPath(environmentId: string, profileId: string): string {
  return `${environmentPath(environmentId)}/secrets/harness-connections/${encodeURIComponent(profileId)}`;
}

export async function unlinkConfigurationPlan(
  cloud: EnvironmentCloud,
  environmentId: string,
  profileId: string,
  expectedBindingVersion: number | null,
): Promise<EnvironmentPlansUnlinkResponse> {
  const answer = await sendSettings(
    cloud,
    "DELETE",
    planUnlinkPath(environmentId, profileId),
    { expectedBindingVersion },
  );
  return planUnlinkOutcome(answer);
}

/**
 * The same unlink, held to `hostId` still being in `environmentId` when one is
 * named. Authn's `host_not_bound` refusal is answered apart from any other 409.
 */
export async function unlinkConfigurationPlanForHost(
  cloud: EnvironmentCloud,
  environmentId: string,
  profileId: string,
  expectedBindingVersion: number,
  hostId: string | null,
): Promise<
  EnvironmentPlansUnlinkResponse | { readonly outcome: "host_not_bound" }
> {
  const path = planUnlinkPath(environmentId, profileId);
  const body = { expectedBindingVersion };
  const answer =
    hostId === null
      ? await sendSettings(cloud, "DELETE", path, body)
      : await writeSettingsForHost(cloud, "DELETE", path, body, hostId);
  if (isHostNotBound(answer.status, answer.body))
    return { outcome: "host_not_bound" };
  return planUnlinkOutcome(answer);
}

function planUnlinkOutcome(
  answer: EnvironmentAnswer,
): EnvironmentPlansUnlinkResponse {
  if (answer.status === 409)
    throw new EnvironmentCloudError(
      "invalid",
      "This connection changed. Refresh and try again.",
    );
  if (answer.status === 403) return { outcome: "forbidden" };
  if (answer.status === 404) return { outcome: "not_linked" };
  const result = parseSettings(answer, authnHarnessDisconnectResponseSchema);
  return { outcome: result.disconnected ? "unlinked" : "not_linked" };
}
