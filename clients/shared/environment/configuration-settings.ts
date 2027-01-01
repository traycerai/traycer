// Adapt direct authn responses for configuration, MCP, policy and plans to the
// client’s settings interfaces.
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
  connectorKey,
  isConnectorKey,
} from "@traycer/protocol/environment/custom-connector-requests";
import {
  type ITEM_ROUTE_KINDS,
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
  authnConnectorSecretsSchema,
  hasMcpServerOwnCredential,
  isMcpServerOAuthConnected,
  type AuthnHarnessConnection,
  type AuthnItemRow,
  type AuthnMcpServer,
} from "./authn-environment-schemas";
import { sameConfigurationOs } from "./configuration-item-os";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  GithubToolsRefusal,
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

// Authn checks ownership in the write.
function checkMcpWrite(answer: EnvironmentAnswer): void {
  if (
    answer.status === 409 &&
    errorBodyCode(answer.body) === "github_connect_required"
  ) {
    throw new GithubToolsRefusal();
  }
}

async function sendMcpWrite(
  cloud: EnvironmentCloud,
  method: "PUT" | "POST" | "PATCH" | "DELETE",
  path: string,
  body: unknown,
): Promise<EnvironmentAnswer> {
  const answer = await sendSettings(cloud, method, path, body);
  checkMcpWrite(answer);
  return answer;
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

// Bot messages stay with the environment, outside the full list read for a move.
export type ConfigurationItemRouteKind =
  | (typeof ITEM_ROUTE_KINDS)[number]
  | "bot_messages";

/**
 * Reads the items of each of `kinds`, one request a kind; one that fails fails
 * the read. `capabilities` is what this reader declares to authn; none reads the
 * released value shapes.
 */
export async function readConfigurationItems(
  cloud: EnvironmentCloud,
  environmentId: string,
  kinds: readonly ConfigurationItemRouteKind[],
  capabilities: readonly string[],
): Promise<EnvironmentConfigurationItemsResponse> {
  const pages = await Promise.all(
    kinds.map((kind) =>
      readConfigurationItemKind(cloud, environmentId, kind, capabilities, null),
    ),
  );
  return { items: pages.flatMap((page) => page.items) };
}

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
  // A missing kind normally has no rows. For bot messages an empty list means
  // the switch is on, so keep the refusal that tells Settings to hide it.
  if (
    kind !== "bot_messages" &&
    answer.status === 400 &&
    errorBodyCode(answer.body) === "kind_not_item_route"
  ) {
    return { items: [] };
  }
  return parseSettings(answer, authnItemsResponseSchema);
}

/**
 * Which row a refused put named: a rename's renamed row (`from`, moved or
 * gone) or the row at the put's own address (`key`; for a rename, its new
 * name is taken). Null for an answer that is not a refusal.
 */
export interface ConfigurationItemPutRefusal {
  readonly refusedAt: "from" | "key" | null;
}

export interface ConfigurationItemWriteProof {
  /**
   * The revision this write, and nothing else, moved its environment to. Null
   * for a write that changed nothing, and for one whose answer can't tell: a
   * delete's names no revision.
   */
  readonly movedTo: number | null;
}

interface ItemWriteAnswer extends ConfigurationItemWriteProof {
  readonly response: EnvironmentConfigurationItemWriteResponse;
  /** The row a 409 named; null for a gone row and for every other answer. */
  readonly conflicting: AuthnItemRow | null;
}

async function itemWriteOutcome(
  cloud: EnvironmentCloud,
  environmentId: string,
  { kind, revision: sentRevision }: ConfigurationItemWrite["request"],
  answer: EnvironmentAnswer,
): Promise<ItemWriteAnswer> {
  if (answer.status === 403)
    return {
      response: { outcome: "forbidden" },
      conflicting: null,
      movedTo: null,
    };
  if (kind === "mcp_server") checkMcpWrite(answer);
  if (answer.status === 409) {
    const conflict = authnItemConflictSchema.safeParse(answer.body);
    if (conflict.success) {
      const current = conflict.data.current;
      if (current === null)
        return {
          response: { outcome: "conflict", current: null },
          conflicting: null,
          movedTo: null,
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
        movedTo: null,
      };
    }
  }
  if (answer.status === 204)
    return {
      response: { outcome: "saved", revision: null },
      conflicting: null,
      movedTo: null,
    };
  const written = parseSettings(answer, authnItemWriteResponseSchema);
  return {
    response: { outcome: "saved", revision: written.revision },
    conflicting: null,
    movedTo: movedToOf(written, sentRevision),
  };
}

/** `sentRevision` is the row's as the put named it. */
function movedToOf(
  { item, revision }: z.infer<typeof authnItemWriteResponseSchema>,
  sentRevision: number | null,
): number | null {
  // A put that changed nothing leaves its row where it was, and one that did
  // puts it at the commit's revision. The row is read after the commit: at any
  // other revision, somebody else changed it in between.
  return item?.revision === revision && revision !== sentRevision
    ? revision
    : null;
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

export type ConfigurationItemWrite =
  | {
      readonly method: "PUT";
      readonly request: EnvironmentConfigurationItemPutRequest;
    }
  | {
      readonly method: "DELETE";
      readonly request: EnvironmentConfigurationItemDeleteRequest;
    };

function sendItemWrite(
  cloud: EnvironmentCloud,
  { method, request }: ConfigurationItemWrite,
  hostId: string | null,
): Promise<EnvironmentAnswer> {
  const { environmentId, kind, ...body } = request;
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
  EnvironmentConfigurationItemWriteResponse &
    ConfigurationItemPutRefusal &
    ConfigurationItemWriteProof
> {
  const answer = await itemWriteOutcome(
    cloud,
    request.environmentId,
    request,
    await sendItemWrite(cloud, { method: "PUT", request }, null),
  );
  return {
    ...answer.response,
    refusedAt: refusalOf(answer, request.from),
    movedTo: answer.movedTo,
  };
}

export async function deleteConfigurationItem(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationItemDeleteRequest,
): Promise<EnvironmentConfigurationItemWriteResponse> {
  const answer = await itemWriteOutcome(
    cloud,
    request.environmentId,
    request,
    await sendItemWrite(cloud, { method: "DELETE", request }, null),
  );
  return answer.response;
}

/** An item write's answer, or authn's refusal of one whose computer left its environment. */
export type ConfigurationItemWriteForHostAnswer =
  | (EnvironmentConfigurationItemWriteResponse & ConfigurationItemWriteProof)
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
  const { response, movedTo } = await itemWriteOutcome(
    cloud,
    write.request.environmentId,
    write.request,
    answer,
  );
  return { ...response, movedTo };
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

function installations(
  items: McpServerItem[],
  serverId: string,
): McpServerItem[] {
  const id = serverId.toLowerCase();
  return items.filter((row) => row.mcpServerId.toLowerCase() === id);
}

function preferredInstallation(aliases: McpServerItem[], name: string) {
  return (
    aliases.find((item) => item.key === connectorKey(name)) ??
    aliases.find((item) => item.key === name) ??
    aliases.reduce<McpServerItem | undefined>(
      (first, item) => (!first || item.key < first.key ? item : first),
      undefined,
    )
  );
}

/** Which agents use a server, and which of its tools. */
export type McpServerSwitches = Pick<McpServerItem, "toolToggles" | "offFor">;

export function sameMcpServerSwitches(
  a: McpServerSwitches,
  b: McpServerSwitches,
): boolean {
  return (
    a.offFor.length === b.offFor.length &&
    a.offFor.every((target, index) => b.offFor[index] === target) &&
    sameToolToggles(a, b)
  );
}

function sameToolToggles(a: McpServerSwitches, b: McpServerSwitches): boolean {
  const providers = Object.keys(a.toolToggles);
  return (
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

/** The live secrets' names, kinds and allowed sites, without the rest of the whole list. */
export async function readConnectorSecrets(
  cloud: EnvironmentCloud,
  environmentId: string,
  secretId: string | null,
) {
  const query = new URLSearchParams({ view: "connector" });
  if (secretId !== null) query.set("secretId", secretId);
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/secrets?${query}`,
    null,
  );
  const { secrets } = parseSettings(answer, authnConnectorSecretsSchema);
  // An older server ignores the filter. Keep unrelated rows out of a preview.
  return secrets
    .filter((row) => secretId === null || row.id === secretId)
    .map((row) => ({
      secretId: row.id,
      name: row.name,
      kind: row.kind,
      destinations: row.hosts,
      revoked: false,
    }));
}

/** The catalogue needs the binding id, never its label or value. */
function listedCredential(server: AuthnMcpServer): {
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
    return {
      kind: "secret",
      secretId: held.secretId,
      secretName: null,
      owned: held.secretId === null,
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
  toolToggles: EnvironmentConfigurationMcpServerPutRequestV11["toolToggles"],
  offFor: readonly string[],
): Record<string, unknown> {
  return offFor.length === 0
    ? { toolToggles }
    : { toolToggles, offFor: [...offFor] };
}

export type ConfigurationConnectorServer =
  EnvironmentConfigurationMcpServersListResponse["servers"][number] & {
    updatedAt: number | undefined;
    authType: "NO_AUTH" | "PAT" | "OAUTH" | null;
    managedGithub?: AuthnMcpServer["managedGithub"];
    omittedFromComputers?: true;
    oauthConnected: boolean;
    oauthPresent: boolean;
    ownCredential: boolean;
    hasCustomHeaders: boolean;
  };

async function readMcpServers(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<AuthnMcpServer[]> {
  const answer = await readSettings(
    cloud,
    `${environmentPath(environmentId)}/mcp-servers?include=delivery`,
    [GITHUB_CONNECT_CAPABILITY],
    null,
  );
  return parseSettings(answer, authnMcpServersResponseSchema).servers;
}

export async function listConfigurationMcpServers(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<{ servers: ConfigurationConnectorServer[] }> {
  const [listed, items] = await Promise.all([
    readMcpServers(cloud, environmentId),
    readMcpServerItems(cloud, environmentId),
  ]);
  return {
    servers: listed.map((server) => {
      const item = preferredInstallation(
        installations(items, server.id),
        server.name,
      );
      return {
        serverId: server.id,
        updatedAt: server.updatedAt,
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
        ...(server.omittedFromComputers && {
          omittedFromComputers: true as const,
        }),
        oauthPresent: server.credentials.oauth.present,
        oauthConnected: isMcpServerOAuthConnected(server),
        ownCredential: hasMcpServerOwnCredential(server),
        hasCustomHeaders: server.credentials.customHeaders.present,
        credential: listedCredential(server),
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

/** Where a server runs, and how computers use it: a save without its credential. */
export type McpServerDefinitionWrite = Omit<
  EnvironmentConfigurationMcpServerPutRequestV11,
  "credential"
>;

/** A write's credential, in authn's own fields. */
export interface McpServerCredentialWrite {
  readonly fields: Readonly<Record<string, unknown>>;
  /** The save starts a browser sign-in: authn commits the item once it finishes. */
  readonly awaitsSignIn: boolean;
}

export interface McpServerWriteResult {
  readonly outcome: EnvironmentConfigurationWriteResponse["outcome"];
  readonly reason: string | null;
  /** The saved row, null unless the write was saved. Its address may hold a key, so not here. */
  readonly server: SavedMcpServer | null;
}

type SavedMcpServer = Pick<AuthnMcpServer, "id" | "updatedAt">;

function savedMcpServer(answer: EnvironmentAnswer): SavedMcpServer {
  const { id, updatedAt } = parseSettings(
    answer,
    authnMcpServerResponseSchema,
  ).server;
  return { id, updatedAt };
}

/**
 * `seenItem` holds the key and revision the editor showed, null when it
 * showed none. An item moved since is a revision conflict.
 */
export async function putConfigurationMcpServer(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationMcpServerPutRequestV11,
  seenItem: SeenMcpServerItem | null,
  fence: RenderedMcpServerFence | null,
): Promise<EnvironmentConfigurationMcpServerPutResponseV11> {
  const { credential, ...definition } = request;
  // The broker binds a credential to an http destination; a stdio server has none.
  if (
    definition.transport === "stdio" &&
    credential.kind !== "none" &&
    credential.kind !== "unchanged"
  ) {
    return { outcome: "refused", reason: "stdio_credential", serverId: null };
  }
  const { server, ...result } = await writeConfigurationMcpServer(
    cloud,
    definition,
    {
      fields: credentialBody(credential, definition.serverId === null),
      awaitsSignIn: false,
    },
    seenItem,
    fence,
  );
  return { ...result, serverId: server?.id ?? null };
}

/** {@link putConfigurationMcpServer} with the credential already in authn's fields. */
export async function writeConfigurationMcpServer(
  cloud: EnvironmentCloud,
  request: McpServerDefinitionWrite,
  credential: McpServerCredentialWrite,
  seenItem: SeenMcpServerItem | null,
  fence: RenderedMcpServerFence | null,
): Promise<McpServerWriteResult> {
  const { environmentId, serverId, offFor, ...body } = request;
  const path = environmentPath(environmentId);
  // Hosts name the server by its item's key, which harnesses take without spaces.
  const key = connectorKey(body.name);
  if (serverId === null) {
    // One request: authn checks the name and writes the row, its credentials and
    // its item in one commit.
    const answer = await sendMcpWrite(
      cloud,
      "POST",
      `${path}/mcp-servers`,
      withRenderedFence(
        {
          ...body,
          ...credential.fields,
          ...(credential.awaitsSignIn
            ? {}
            : {
                item: {
                  key,
                  value: mcpServerItemValue(body.toolToggles, offFor),
                  revision: null,
                  retire: null,
                },
              }),
        },
        fence,
      ),
    );
    const written = mcpServerCreateOutcome(answer);
    return {
      ...written,
      server: written.outcome === "saved" ? savedMcpServer(answer) : null,
    };
  }
  const items = await readMcpServerItems(cloud, environmentId);
  const aliases = installations(items, serverId);
  if (
    items.some(
      (row) =>
        isConnectorKey(row.key, body.name) &&
        row.mcpServerId.toLowerCase() !== serverId.toLowerCase(),
    )
  ) {
    return { outcome: "refused", reason: "name_taken", server: null };
  }
  // A new name can select a different alias, even one with the same revision.
  const held = aliases.find((row) => row.key === seenItem?.key);
  if (
    seenItem === null
      ? aliases.length > 0
      : held?.revision !== seenItem.revision
  ) {
    return { outcome: "refused", reason: "revision_conflict", server: null };
  }
  // One request: authn writes the row, its item and a rename's old key in one commit.
  // A server switched off has no item and stays off: only its row is written.
  const { toolToggles, ...definition } = body;
  const released =
    held === undefined || credential.awaitsSignIn
      ? { ...definition, ...credential.fields }
      : {
          ...body,
          ...credential.fields,
          item: {
            key,
            value: {
              mcpServerId: serverId,
              ...mcpServerItemValue(toolToggles, offFor),
            },
            revision: held.key === key ? held.revision : null,
            retire:
              held.key === key
                ? null
                : { key: held.key, revision: held.revision },
          },
        };
  const answer = await sendMcpWrite(
    cloud,
    "PATCH",
    `${path}/mcp-servers/${encodeURIComponent(serverId)}`,
    withRenderedFence(released, fence),
  );
  if (answer.status === 403) {
    return { outcome: "forbidden", reason: null, server: null };
  }
  if (isRedirect(answer)) throw settingsRefusal(answer);
  if (!isSuccess(answer)) {
    return {
      outcome: "refused",
      reason:
        errorBodyCode(answer.body) ??
        (answer.status === 409 ? "revision_conflict" : "item_refused"),
      server: null,
    };
  }
  return {
    outcome: "saved",
    reason: null,
    server: savedMcpServer(answer),
  };
}

export async function connectConfigurationMcpServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  serverId: string,
  fence: RenderedMcpServerFence | null,
): Promise<{ authorizationUrl: string | null; reason: string | null }> {
  const answer = await sendMcpWrite(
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
  const answer = await sendMcpWrite(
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
  parseSettings(
    await sendMcpWrite(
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
  if (fence !== null) {
    const guarded = await sendMcpWrite(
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
  for (const item of installations(items, request.serverId)) {
    const removed = await removeInstallation(cloud, path, item);
    if (removed.outcome !== "saved") return removed;
  }
  const answer = await sendMcpWrite(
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

async function removeInstallation(
  cloud: EnvironmentCloud,
  path: string,
  item: McpServerItem,
) {
  return mutationOutcome(
    await sendMcpWrite(cloud, "DELETE", `${path}/items/mcp_server`, {
      key: item.key,
      os: null,
      revision: item.revision,
      upload: null,
    }),
  );
}

/** A server's item as a list showed it. */
export type SeenMcpServerItem = Pick<
  NonNullable<ConfigurationConnectorServer["item"]>,
  "key" | "revision"
>;

/**
 * Deletes a server only as `item` shows it. Authn checks the revision in the
 * same commit, so one changed since then is refused and stays.
 */
export async function deleteSeenConfigurationMcpServer(
  cloud: EnvironmentCloud,
  request: z.infer<typeof environmentConfigurationMcpServerDeleteRequestSchema>,
  { key, revision }: SeenMcpServerItem,
): Promise<EnvironmentConfigurationWriteResponse> {
  const answer = await sendMcpWrite(
    cloud,
    "DELETE",
    `${environmentPath(request.environmentId)}/mcp-servers/${encodeURIComponent(request.serverId)}`,
    { item: { key, revision } },
  );
  const outcome = mutationOutcome(answer);
  if (outcome.outcome === "saved")
    parseSettings(answer, authnMcpServerDeleteResponseSchema);
  return outcome;
}

/** The write of a server's item that switched it. */
type McpServerItemWritten =
  | ({ readonly method: "PUT" } & ConfigurationItemWriteProof)
  | { readonly method: "DELETE"; readonly revision: number };

export type McpServerSwitchAnswer = EnvironmentConfigurationWriteResponse & {
  /** Null for a switch that was refused, or that the server already stood at. */
  readonly itemWritten: McpServerItemWritten | null;
};

function itemUntouched(
  answer: EnvironmentConfigurationWriteResponse,
): McpServerSwitchAnswer {
  return { ...answer, itemWritten: null };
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
): Promise<McpServerSwitchAnswer> {
  const path = environmentPath(request.environmentId);
  const items = await readMcpServerItems(cloud, request.environmentId);
  const aliases = installations(items, request.serverId);
  const [first] = aliases;
  if (request.enabled === (first !== undefined))
    return itemUntouched({ outcome: "saved", reason: null });
  const definition = async () =>
    (await readMcpServers(cloud, request.environmentId)).find(
      (row) => row.id.toLowerCase() === request.serverId.toLowerCase(),
    );
  if (first !== undefined) {
    let held = first;
    if (aliases.some((item) => !sameToolToggles(item, first))) {
      const server = await definition();
      if (!server)
        return itemUntouched({
          outcome: "refused",
          reason: "mcp_server_not_found",
        });
      held = preferredInstallation(aliases, server.name) ?? first;
    }
    // A tool switch writes the item alone: the row keeps them while the server is off.
    const kept = mutationOutcome(
      await sendMcpWrite(
        cloud,
        "PATCH",
        `${path}/mcp-servers/${encodeURIComponent(request.serverId)}`,
        withRenderedFence({ toolToggles: held.toolToggles }, fence),
      ),
    );
    if (kept.outcome !== "saved") return itemUntouched(kept);
    // Keep the source of the saved switches until all other deletes succeed,
    // so a retry cannot replace them with a different alias's switches.
    const ordered = [...aliases.filter((item) => item !== held), held];
    const byKey = new Map(ordered.map((item) => [item.key, item]));
    // Moving credentials can mark several aliases. Keep the held revision
    // for changed values so a concurrent edit is refused by its DELETE.
    let refreshed: McpServerItem[] = [];
    try {
      refreshed = installations(
        await readMcpServerItems(cloud, request.environmentId),
        request.serverId,
      );
    } catch {
      // The held revisions still fence the deletes.
    }
    for (const row of refreshed) {
      const previous = byKey.get(row.key);
      if (!previous)
        return itemUntouched({
          outcome: "refused",
          reason: "revision_conflict",
        });
      if (sameMcpServerSwitches(row, previous)) byKey.set(row.key, row);
    }
    for (const item of byKey.values()) {
      const removed = await removeInstallation(cloud, path, item);
      if (removed.outcome !== "saved") return itemUntouched(removed);
    }
    return {
      outcome: "saved",
      reason: null,
      itemWritten: {
        method: "DELETE",
        revision: byKey.get(held.key)?.revision ?? held.revision,
      },
    };
  }
  const server = await definition();
  if (server === undefined) {
    return itemUntouched({
      outcome: "refused",
      reason: "mcp_server_not_found",
    });
  }
  if (server.managedGithub !== undefined) {
    throw new GithubToolsRefusal();
  }
  if (items.some((row) => isConnectorKey(row.key, server.name))) {
    return itemUntouched({ outcome: "refused", reason: "name_taken" });
  }
  const answer = await sendMcpWrite(cloud, "PUT", `${path}/items/mcp_server`, {
    key: connectorKey(server.name),
    os: null,
    value: {
      mcpServerId: server.id,
      ...mcpServerItemValue(server.toolToggles, []),
    },
    revision: null,
    upload: null,
  });
  if (answer.status === 409) {
    return itemUntouched({ outcome: "refused", reason: "name_taken" });
  }
  const outcome = mutationOutcome(answer);
  if (outcome.outcome !== "saved") return itemUntouched(outcome);
  const written = authnItemWriteResponseSchema.safeParse(answer.body);
  return {
    ...outcome,
    itemWritten: {
      method: "PUT",
      movedTo: written.success ? movedToOf(written.data, null) : null,
    },
  };
}

export type PolicyPutAnswer = EnvironmentConfigurationWriteResponse & {
  /** The environment's revision the stored policy stands at; null for none stored. */
  readonly policyRevision: number | null;
  /** The revision explicitly reported by a stale refusal. A reread can already be ahead. */
  readonly conflictRevision: number | null;
};

const policyStoredSchema = z.object({
  policyVersion: z.string().regex(/^\d+$/u),
});

const policyConflictSchema = z.object({
  code: z.literal("policy_stale"),
  current: policyStoredSchema,
});

export async function putConfigurationPolicy(
  cloud: EnvironmentCloud,
  request: EnvironmentConfigurationPolicyPutRequest,
): Promise<PolicyPutAnswer> {
  const answer = await sendSettings(
    cloud,
    "PUT",
    `${environmentPath(request.environmentId)}/policy`,
    { body: request.body, policyVersion: request.policyVersion },
  );
  const stored = policyStoredSchema.safeParse(answer.body);
  const conflict =
    answer.status === 409 ? policyConflictSchema.safeParse(answer.body) : null;
  return {
    ...mutationOutcome(answer),
    policyRevision: stored.success ? Number(stored.data.policyVersion) : null,
    conflictRevision: conflict?.success
      ? Number(conflict.data.current.policyVersion)
      : null,
  };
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
