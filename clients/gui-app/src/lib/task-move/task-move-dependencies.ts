import {
  canonicalizeMcpEndpointUrl,
  connectorCatalogueIdForProvider,
  connectorCatalogueName,
  mcpCatalogueEntryForName,
  mcpCatalogueEntryForUrl,
} from "@traycer/protocol/environment/connector-catalogue";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { EpicMoveSourceMcpServer } from "@traycer/protocol/host/epic/task-move";
import type {
  TaskMove,
  TaskMoveBindingImpact,
} from "@traycer/protocol/host/epic/task-move-cloud";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";

/** Bot attribution carried by each deduplicated or per-bot setup row. */
export interface SetupBotRef {
  readonly chatId: string;
  readonly title: string;
  readonly appearance: ChatAppearance | null;
}

/** Proven per-chat dependencies read from reachable source computers. */
export interface SourceChatDependencies {
  readonly requestedSecrets: ReadonlyArray<string>;
  readonly mcpServers: ReadonlyArray<EpicMoveSourceMcpServer>;
}

/** Live destination secrets read (names only — never secret values). */
export type DestinationSecretsRead =
  | {
      readonly status: "ok";
      readonly names: ReadonlySet<string>;
      /** Those of `names` that the destination's computers get. */
      readonly computerNames: ReadonlySet<string>;
    }
  | { readonly status: "loading" | "unavailable" | "unauthorized" };

/** Live destination catalogue connector services read. */
export type DestinationConnectorServicesRead =
  | {
      readonly status: "ok";
      readonly services: ReadonlyArray<EnvironmentConnectorSummary>;
    }
  | { readonly status: "loading" | "unavailable" | "unauthorized" };

/** Live destination custom/configured MCP servers read. */
export type DestinationMcpServersRead =
  | {
      readonly status: "ok";
      readonly servers: ReadonlyArray<ConfigurationConnectorServer>;
    }
  | { readonly status: "loading" | "unavailable" | "unauthorized" };

/** Independent read states for destination connectors and MCP servers. */
export interface DestinationConnectorsRead {
  readonly services: DestinationConnectorServicesRead;
  readonly servers: DestinationMcpServersRead;
}

interface SetupDestination {
  readonly label: string;
  readonly kind: "team" | "personal";
  readonly canEdit: boolean;
  /** Personal settings are read-only while the window runs on a team computer. */
  readonly transportReadOnly: boolean;
  readonly targetHost: {
    readonly label: string;
    readonly sandbox: boolean;
  } | null;
  /** The service gives the destination's secrets to its computers too. */
  readonly secretsReachComputers: boolean;
}

export interface PreMoveBindingRow {
  readonly id: string;
  readonly bot: SetupBotRef;
  readonly providerLabel: string;
  readonly catalogueId: string | null;
  readonly scopeLabel: string | null;
  readonly outcome: TaskMoveBindingImpact["outcome"] | "keeps_running";
  readonly canConnectToPrevent: boolean;
  /** True only for a Slack binding where connecting before moving can prevent a pause and the viewer may edit the destination. */
  readonly showOpenConnectors: boolean;
}

export interface PreMoveSecretRow {
  readonly id: string;
  readonly key: string;
  readonly bots: ReadonlyArray<SetupBotRef>;
  readonly status: "missing" | "check-on-host" | "unchecked";
  readonly targetHostLabel: string | null;
}

interface PreMoveMcpRow {
  readonly id: string;
  readonly name: string;
  readonly catalogueId: string | null;
  readonly bots: ReadonlyArray<SetupBotRef>;
  readonly status: "missing" | "unchecked";
}

interface AlreadyConfiguredItem {
  readonly id: string;
  readonly label: string;
  readonly kind: "secret" | "mcp";
  readonly bots: ReadonlyArray<SetupBotRef>;
}

export interface TaskMoveSetupModel {
  readonly slackImpacts: ReadonlyArray<PreMoveBindingRow>;
  readonly secrets: ReadonlyArray<PreMoveSecretRow>;
  readonly mcpServers: ReadonlyArray<PreMoveMcpRow>;
  readonly otherBindings: ReadonlyArray<PreMoveBindingRow>;
  readonly alreadyConfigured: ReadonlyArray<AlreadyConfiguredItem>;
  readonly checking: boolean;
}

/** Captured safe names and hashed endpoint fingerprints; contains no secrets or raw custom paths. */
export interface CapturedMoveSetupSnapshot {
  readonly movingBots: ReadonlyArray<{
    readonly chatId: string;
    readonly title: string;
  }>;
  readonly secrets: ReadonlyArray<{
    readonly key: string;
    readonly botIds: ReadonlyArray<string>;
  }>;
  readonly mcpServers: ReadonlyArray<{
    readonly name: string;
    readonly catalogueId: string | null;
    readonly endpointHash: string | null;
    readonly hostname: string | null;
    readonly botIds: ReadonlyArray<string>;
  }>;
}

export type PostMoveSetupItem =
  | {
      readonly kind: "environment-secret";
      readonly id: string;
      readonly key: string;
      readonly targetIsSandbox: boolean;
      readonly bots: ReadonlyArray<SetupBotRef>;
      readonly canEdit: boolean;
      readonly readOnlyLine: string | null;
    }
  | {
      readonly kind: "physical-secret";
      readonly id: string;
      readonly key: string;
      readonly bots: ReadonlyArray<SetupBotRef>;
      readonly hostLabel: string;
      readonly primaryChatId: string;
    }
  | {
      readonly kind: "mcp";
      readonly id: string;
      readonly name: string;
      readonly catalogueId: string | null;
      readonly bots: ReadonlyArray<SetupBotRef>;
      readonly canEdit: boolean;
      readonly readOnlyLine: string | null;
    }
  | {
      readonly kind: "paused-binding";
      readonly id: string;
      readonly chatId: string;
      readonly bot: SetupBotRef;
      readonly providerLabel: string;
      readonly catalogueId: string | null;
      readonly scopeLabel: string | null;
      readonly isChannel: boolean;
    };

export interface TaskMovePostMoveSetupModel {
  readonly items: ReadonlyArray<PostMoveSetupItem>;
  readonly unavailableNote: string | null;
  readonly summaryText: string;
}

export function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function bindingProviderLabel(provider: string): string {
  if (provider === "unknown") return "External connection";
  return connectorProviderLabel(provider);
}

function isChannelBindingProvider(provider: string): boolean {
  return (
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    provider === "telegram"
  );
}

/** Concise attribution text for one or multiple affected moving bots. */
export function formatBotAttribution(bots: ReadonlyArray<SetupBotRef>): string {
  if (bots.length === 0) return "";
  if (bots.length === 1) return bots[0].title;
  return `${String(bots.length)} bots`;
}

function serverConfiguredAndConnected(
  server: ConfigurationConnectorServer,
): boolean {
  if (server.omittedFromComputers || server.item === null) return false;
  if (server.authType === "OAUTH" && !server.oauthConnected) return false;
  return true;
}

function serviceConnectedForCatalogue(
  catalogueId: string,
  services: ReadonlyArray<EnvironmentConnectorSummary>,
): boolean {
  const service = services.find((entry) => entry.catalogueId === catalogueId);
  if (service === undefined) return false;
  if (service.tools !== null) return service.tools.status === "connected";
  if (service.events !== null) return service.events.status === "connected";
  return false;
}

function serverConnectedForCatalogue(
  catalogueId: string,
  servers: ReadonlyArray<ConfigurationConnectorServer>,
): boolean {
  return servers.some(
    (server) =>
      mcpCatalogueEntryForUrl(server.url)?.id === catalogueId &&
      serverConfiguredAndConnected(server),
  );
}

type McpMatchState =
  | "configured"
  | "missing"
  | "loading"
  | "unavailable"
  | "unauthorized";

function classifyCatalogueMcp(
  catalogueId: string,
  connectors: DestinationConnectorsRead,
): McpMatchState {
  if (
    connectors.services.status === "ok" &&
    serviceConnectedForCatalogue(catalogueId, connectors.services.services)
  ) {
    return "configured";
  }
  if (
    connectors.servers.status === "ok" &&
    serverConnectedForCatalogue(catalogueId, connectors.servers.servers)
  ) {
    return "configured";
  }
  if (
    connectors.services.status === "loading" ||
    connectors.servers.status === "loading"
  ) {
    return "loading";
  }
  if (
    connectors.services.status === "ok" &&
    connectors.servers.status === "ok"
  ) {
    return "missing";
  }
  if (
    connectors.services.status === "unavailable" ||
    connectors.servers.status === "unavailable"
  ) {
    return "unavailable";
  }
  return "unauthorized";
}

function classifyServerOnlyMcp(
  mcp: {
    readonly name: string;
    readonly endpointHash: string | null;
  },
  serversRead: DestinationMcpServersRead,
): McpMatchState {
  if (serversRead.status !== "ok") return serversRead.status;
  if (mcp.endpointHash !== null) {
    const matched = serversRead.servers.some(
      (server) =>
        canonicalizeMcpEndpointUrl(server.url)?.endpointHash ===
          mcp.endpointHash && serverConfiguredAndConnected(server),
    );
    return matched ? "configured" : "missing";
  }
  const folded = mcp.name.trim().toLowerCase();
  const matched = serversRead.servers.some((server) => {
    if (!serverConfiguredAndConnected(server)) return false;
    if (server.name.trim().toLowerCase() === folded) return true;
    return server.item?.key.trim().toLowerCase() === folded;
  });
  return matched ? "configured" : "missing";
}

/**
 * Evaluates an observed MCP server against independent destination reads:
 * 1. `catalogueId` first (checks both services and servers),
 * 2. else `endpointHash` (exact canonical endpoint SHA-256 against configured servers, no name fallback),
 * 3. else case-folded `name` (catalogue lookup first, then custom servers).
 */
function classifyMcpInDestination(
  mcp: {
    readonly name: string;
    readonly catalogueId: string | null;
    readonly endpointHash: string | null;
  },
  connectors: DestinationConnectorsRead,
): McpMatchState {
  if (mcp.catalogueId !== null) {
    return classifyCatalogueMcp(mcp.catalogueId, connectors);
  }
  if (mcp.endpointHash !== null) {
    return classifyServerOnlyMcp(mcp, connectors.servers);
  }
  const byNameCatalogue = mcpCatalogueEntryForName(mcp.name);
  if (byNameCatalogue !== null) {
    return classifyCatalogueMcp(byNameCatalogue.id, connectors);
  }
  return classifyServerOnlyMcp(mcp, connectors.servers);
}

interface CanonicalMcpIdentity {
  readonly id: string;
  readonly name: string;
  readonly catalogueId: string | null;
  readonly endpointHash: string | null;
  readonly hostname: string | null;
}

function canonicalMcpIdentity(
  mcp: EpicMoveSourceMcpServer,
): CanonicalMcpIdentity {
  if (mcp.catalogueId !== null) {
    return {
      id: `cat:${mcp.catalogueId}`,
      name: connectorCatalogueName(mcp.catalogueId) ?? mcp.name,
      catalogueId: mcp.catalogueId,
      endpointHash: mcp.endpointHash,
      hostname: mcp.hostname,
    };
  }
  if (mcp.endpointHash !== null) {
    return {
      id: `hash:${mcp.endpointHash}`,
      name: mcp.name,
      catalogueId: null,
      endpointHash: mcp.endpointHash,
      hostname: mcp.hostname,
    };
  }
  const byNameCatalogue = mcpCatalogueEntryForName(mcp.name);
  if (byNameCatalogue !== null) {
    return {
      id: `cat:${byNameCatalogue.id}`,
      name: byNameCatalogue.name,
      catalogueId: byNameCatalogue.id,
      endpointHash: null,
      hostname: null,
    };
  }
  return {
    id: `name:${mcp.name.trim().toLowerCase()}`,
    name: mcp.name,
    catalogueId: null,
    endpointHash: null,
    hostname: null,
  };
}

function addUniqueBot(list: SetupBotRef[], bot: SetupBotRef): void {
  if (!list.some((existing) => existing.chatId === bot.chatId)) {
    list.push(bot);
  }
}

/** Captures deduplicated proven dependencies of moving chats when starting a move. */
export function captureMoveSetupSnapshot(input: {
  readonly movingBots: ReadonlyArray<SetupBotRef>;
  readonly sourceFactsByChatId: ReadonlyMap<string, SourceChatDependencies>;
}): CapturedMoveSetupSnapshot {
  const secretBots = new Map<string, string[]>();
  const mcpMap = new Map<
    string,
    {
      readonly name: string;
      readonly catalogueId: string | null;
      readonly endpointHash: string | null;
      readonly hostname: string | null;
      readonly botIds: string[];
    }
  >();
  for (const bot of input.movingBots) {
    const facts = input.sourceFactsByChatId.get(bot.chatId);
    if (facts === undefined) continue;
    for (const key of facts.requestedSecrets) {
      const list = secretBots.get(key) ?? [];
      if (!list.includes(bot.chatId)) list.push(bot.chatId);
      secretBots.set(key, list);
    }
    for (const mcp of facts.mcpServers) {
      const canonical = canonicalMcpIdentity(mcp);
      const existing = mcpMap.get(canonical.id);
      if (existing === undefined) {
        mcpMap.set(canonical.id, {
          name: canonical.name,
          catalogueId: canonical.catalogueId,
          endpointHash: canonical.endpointHash,
          hostname: canonical.hostname,
          botIds: [bot.chatId],
        });
      } else if (!existing.botIds.includes(bot.chatId)) {
        existing.botIds.push(bot.chatId);
      }
    }
  }
  return {
    movingBots: input.movingBots.map((bot) => ({
      chatId: bot.chatId,
      title: bot.title,
    })),
    secrets: [...secretBots.entries()].map(([key, botIds]) => ({
      key,
      botIds,
    })),
    mcpServers: [...mcpMap.values()],
  };
}

function readOnlyCopyFor(destination: {
  readonly label: string;
  readonly kind: "team" | "personal";
  readonly canEdit: boolean;
  readonly transportReadOnly: boolean;
}): string | null {
  if (destination.canEdit && !destination.transportReadOnly) return null;
  if (destination.kind === "personal" && destination.transportReadOnly) {
    return "Open on a Personal computer";
  }
  return `Ask an admin or editor in ${destination.label}`;
}

interface DeduplicatedMcpEntry extends CanonicalMcpIdentity {
  readonly bots: SetupBotRef[];
}

function collectMovingDependencies(
  movingBots: ReadonlyArray<SetupBotRef>,
  sourceFactsByChatId: ReadonlyMap<string, SourceChatDependencies>,
): {
  readonly secretBotsByKey: ReadonlyMap<string, ReadonlyArray<SetupBotRef>>;
  readonly mcpEntries: ReadonlyArray<DeduplicatedMcpEntry>;
} {
  const secretBotsByKey = new Map<string, SetupBotRef[]>();
  const mcpByKey = new Map<string, DeduplicatedMcpEntry>();

  for (const bot of movingBots) {
    const facts = sourceFactsByChatId.get(bot.chatId);
    if (facts === undefined) continue;
    for (const key of facts.requestedSecrets) {
      const bots = secretBotsByKey.get(key) ?? [];
      addUniqueBot(bots, bot);
      secretBotsByKey.set(key, bots);
    }
    for (const mcp of facts.mcpServers) {
      const canonical = canonicalMcpIdentity(mcp);
      const entry = mcpByKey.get(canonical.id) ?? { ...canonical, bots: [] };
      addUniqueBot(entry.bots, bot);
      mcpByKey.set(canonical.id, entry);
    }
  }

  return { secretBotsByKey, mcpEntries: [...mcpByKey.values()] };
}

/**
 * How a secret the moving bots use stands on the machine they move to. The
 * destination's own secrets answer for a sandbox, and for a computer once they
 * reach computers. A computer that doesn't get a secret the destination has
 * needs its own, which only a look at that computer can tell.
 */
function secretStanding(
  key: string,
  target: {
    readonly sandbox: boolean;
    readonly secretsReachComputers: boolean;
  },
  secrets: DestinationSecretsRead,
):
  | "check-on-host"
  | "configured"
  | "missing"
  | "loading"
  | "unavailable"
  | "unauthorized" {
  if (!target.sandbox && !target.secretsReachComputers) return "check-on-host";
  if (secrets.status !== "ok") return secrets.status;
  if (!secrets.names.has(key)) return "missing";
  return target.sandbox || secrets.computerNames.has(key)
    ? "configured"
    : "check-on-host";
}

function classifyPreMoveSecrets(input: {
  readonly secretBotsByKey: ReadonlyMap<string, ReadonlyArray<SetupBotRef>>;
  readonly targetHost: SetupDestination["targetHost"];
  readonly secretsReachComputers: boolean;
  readonly destinationSecrets: DestinationSecretsRead;
  readonly alreadyConfigured: AlreadyConfiguredItem[];
}): PreMoveSecretRow[] {
  const { targetHost, alreadyConfigured } = input;
  const rows: PreMoveSecretRow[] = [];
  const targetHostLabel = targetHost?.label ?? null;

  const target = {
    // Until a target is picked the check is a sandbox's.
    sandbox: targetHost?.sandbox ?? true,
    secretsReachComputers: input.secretsReachComputers,
  };

  for (const [key, bots] of input.secretBotsByKey) {
    const id = `secret:${key}`;
    const standing = secretStanding(key, target, input.destinationSecrets);
    switch (standing) {
      case "loading":
        break;
      case "configured":
        alreadyConfigured.push({ id, label: key, kind: "secret", bots });
        break;
      case "check-on-host":
      case "missing":
        rows.push({ id, key, bots, status: standing, targetHostLabel });
        break;
      case "unavailable":
      case "unauthorized":
        rows.push({ id, key, bots, status: "unchecked", targetHostLabel });
        break;
    }
  }
  return rows;
}

function classifyPreMoveMcps(input: {
  readonly mcpEntries: ReadonlyArray<DeduplicatedMcpEntry>;
  readonly destinationConnectors: DestinationConnectorsRead;
  readonly alreadyConfigured: AlreadyConfiguredItem[];
}): PreMoveMcpRow[] {
  const { destinationConnectors, alreadyConfigured } = input;
  const rows: PreMoveMcpRow[] = [];
  for (const entry of input.mcpEntries) {
    const state = classifyMcpInDestination(entry, destinationConnectors);
    if (state === "configured") {
      alreadyConfigured.push({
        id: entry.id,
        label: entry.name,
        kind: "mcp",
        bots: entry.bots,
      });
    } else if (state === "missing") {
      rows.push({
        id: entry.id,
        name: entry.name,
        catalogueId: entry.catalogueId,
        bots: entry.bots,
        status: "missing",
      });
    } else if (state !== "loading") {
      rows.push({
        id: entry.id,
        name: entry.name,
        catalogueId: entry.catalogueId,
        bots: entry.bots,
        status: "unchecked",
      });
    }
  }
  return rows;
}

function classifyPreMoveBindings(input: {
  readonly bindingImpacts: ReadonlyArray<TaskMoveBindingImpact>;
  readonly botById: ReadonlyMap<string, SetupBotRef>;
  readonly canEditDestination: boolean;
}): {
  readonly slackImpacts: PreMoveBindingRow[];
  readonly otherBindings: PreMoveBindingRow[];
} {
  const slackImpacts: PreMoveBindingRow[] = [];
  const otherBindings: PreMoveBindingRow[] = [];
  const seenBindingIds = new Set<string>();
  for (const impact of input.bindingImpacts) {
    const bot = input.botById.get(impact.chatId);
    if (bot === undefined) continue;
    const outcome =
      impact.outcome === "may_pause" && impact.keepsRunning === true
        ? "keeps_running"
        : impact.outcome;
    const id = `binding:${impact.chatId}:${impact.provider}:${impact.scopeLabel ?? ""}:${outcome}`;
    if (seenBindingIds.has(id)) continue;
    seenBindingIds.add(id);
    const row: PreMoveBindingRow = {
      id,
      bot,
      providerLabel: bindingProviderLabel(impact.provider),
      catalogueId: connectorCatalogueIdForProvider(impact.provider),
      scopeLabel: impact.scopeLabel,
      outcome,
      canConnectToPrevent: impact.canConnectToPrevent,
      showOpenConnectors:
        impact.provider === "slack" &&
        impact.canConnectToPrevent &&
        input.canEditDestination,
    };
    if (impact.provider === "slack") slackImpacts.push(row);
    else otherBindings.push(row);
  }
  return { slackImpacts, otherBindings };
}

/**
 * Pure read-only pre-move dependency matcher across moving bots only.
 * Deduplicates environment-scoped items (secrets, MCPs) and keeps bindings per bot.
 */
export function buildPreMoveSetup(input: {
  readonly movingBots: ReadonlyArray<SetupBotRef>;
  readonly sourceFactsByChatId: ReadonlyMap<string, SourceChatDependencies>;
  readonly bindingImpacts: ReadonlyArray<TaskMoveBindingImpact>;
  readonly destination: SetupDestination;
  readonly destinationSecrets: DestinationSecretsRead;
  readonly destinationConnectors: DestinationConnectorsRead;
}): TaskMoveSetupModel {
  const { destination, destinationSecrets, destinationConnectors } = input;
  const botById = new Map(input.movingBots.map((bot) => [bot.chatId, bot]));
  const { secretBotsByKey, mcpEntries } = collectMovingDependencies(
    input.movingBots,
    input.sourceFactsByChatId,
  );
  const alreadyConfigured: AlreadyConfiguredItem[] = [];
  const secrets = classifyPreMoveSecrets({
    secretBotsByKey,
    targetHost: destination.targetHost,
    secretsReachComputers: destination.secretsReachComputers,
    destinationSecrets,
    alreadyConfigured,
  });
  const mcpServers = classifyPreMoveMcps({
    mcpEntries,
    destinationConnectors,
    alreadyConfigured,
  });
  const { slackImpacts, otherBindings } = classifyPreMoveBindings({
    bindingImpacts: input.bindingImpacts,
    botById,
    canEditDestination: destination.canEdit && !destination.transportReadOnly,
  });

  return {
    slackImpacts,
    secrets,
    mcpServers,
    otherBindings,
    alreadyConfigured,
    checking:
      secretBotsByKey.size + mcpEntries.length >
      secrets.length + mcpServers.length + alreadyConfigured.length,
  };
}

function buildPostMoveSecretItems(input: {
  readonly secrets: CapturedMoveSetupSnapshot["secrets"];
  readonly resolveBots: (botIds: ReadonlyArray<string>) => SetupBotRef[];
  readonly destination: {
    readonly canEdit: boolean;
    readonly targetHostLabel: string;
    readonly targetIsSandbox: boolean;
    readonly secretsReachComputers: boolean;
  };
  readonly readOnlyLine: string | null;
  readonly destinationSecrets: DestinationSecretsRead;
}): {
  readonly items: PostMoveSetupItem[];
  readonly unavailable: boolean;
} {
  const { destination, destinationSecrets } = input;
  const items: PostMoveSetupItem[] = [];
  let unavailable = false;
  const target = {
    sandbox: destination.targetIsSandbox,
    secretsReachComputers: destination.secretsReachComputers,
  };

  for (const secret of input.secrets) {
    const bots = input.resolveBots(secret.botIds);
    const standing = secretStanding(secret.key, target, destinationSecrets);
    if (standing === "check-on-host") {
      const primaryChatId = secret.botIds[0] ?? "";
      if (primaryChatId.length === 0) continue;
      items.push({
        kind: "physical-secret",
        id: `physical-secret:${secret.key}`,
        key: secret.key,
        bots,
        hostLabel: destination.targetHostLabel,
        primaryChatId,
      });
      continue;
    }
    if (standing === "unavailable") unavailable = true;
    if (standing !== "missing") continue;
    items.push({
      kind: "environment-secret",
      id: `environment-secret:${secret.key}`,
      key: secret.key,
      targetIsSandbox: destination.targetIsSandbox,
      bots,
      canEdit: destination.canEdit,
      readOnlyLine: input.readOnlyLine,
    });
  }

  return { items, unavailable };
}

function buildPostMoveMcpItems(input: {
  readonly mcpServers: CapturedMoveSetupSnapshot["mcpServers"];
  readonly resolveBots: (botIds: ReadonlyArray<string>) => SetupBotRef[];
  readonly canEdit: boolean;
  readonly readOnlyLine: string | null;
  readonly destinationConnectors: DestinationConnectorsRead;
}): {
  readonly items: PostMoveSetupItem[];
  readonly unavailable: boolean;
} {
  const items: PostMoveSetupItem[] = [];
  let unavailable = false;

  for (const mcp of input.mcpServers) {
    const state = classifyMcpInDestination(mcp, input.destinationConnectors);
    if (state === "unavailable") {
      unavailable = true;
      continue;
    }
    if (state !== "missing") continue;
    items.push({
      kind: "mcp",
      id: `mcp:${mcp.catalogueId ?? mcp.endpointHash ?? mcp.name.toLowerCase()}`,
      name: mcp.name,
      catalogueId: mcp.catalogueId,
      bots: input.resolveBots(mcp.botIds),
      canEdit: input.canEdit,
      readOnlyLine: input.readOnlyLine,
    });
  }

  return { items, unavailable };
}

function buildPostMovePausedItems(
  pausedThreads: ReadonlyArray<TaskMove["pausedThreads"][number]>,
  resolveBot: (chatId: string) => SetupBotRef | null,
): PostMoveSetupItem[] {
  const items: PostMoveSetupItem[] = [];
  const seenPaused = new Set<string>();
  for (const thread of pausedThreads) {
    const bot = resolveBot(thread.chatId);
    if (bot === null) continue;
    const scopeLabel = thread.scopeLabel ?? null;
    const id = `paused:${thread.chatId}:${thread.provider}:${scopeLabel ?? ""}`;
    if (seenPaused.has(id)) continue;
    seenPaused.add(id);
    items.push({
      kind: "paused-binding",
      id,
      chatId: thread.chatId,
      bot,
      providerLabel: bindingProviderLabel(thread.provider),
      catalogueId: connectorCatalogueIdForProvider(thread.provider),
      scopeLabel,
      isChannel: isChannelBindingProvider(thread.provider),
    });
  }
  return items;
}

/**
 * Pure post-move setup evaluator for `TaskMoveSetupStrip`.
 * Re-evaluates captured moving-bot secrets and MCP servers live against the
 * destination environment so resolved items clear automatically.
 */
export function buildPostMoveSetup(input: {
  readonly snapshot: CapturedMoveSetupSnapshot | null;
  readonly pausedThreads: ReadonlyArray<TaskMove["pausedThreads"][number]>;
  readonly botLookup: ReadonlyMap<string, SetupBotRef>;
  readonly destination: {
    readonly label: string;
    readonly kind: "team" | "personal";
    readonly canEdit: boolean;
    readonly transportReadOnly: boolean;
    readonly targetHostLabel: string;
    readonly targetIsSandbox: boolean;
    readonly secretsReachComputers: boolean;
  };
  readonly destinationSecrets: DestinationSecretsRead;
  readonly destinationConnectors: DestinationConnectorsRead;
}): TaskMovePostMoveSetupModel {
  const { destination, destinationSecrets, destinationConnectors } = input;
  const canEdit = destination.canEdit && !destination.transportReadOnly;
  const readOnlyLine = readOnlyCopyFor(destination);
  const snapshotById = new Map(
    (input.snapshot?.movingBots ?? []).map((bot) => [bot.chatId, bot]),
  );

  const resolveBot = (chatId: string): SetupBotRef | null => {
    const live = input.botLookup.get(chatId);
    if (live !== undefined) return live;
    const saved = snapshotById.get(chatId);
    if (saved === undefined) return null;
    return { chatId, title: saved.title, appearance: null };
  };

  const resolveBots = (botIds: ReadonlyArray<string>): SetupBotRef[] =>
    botIds.map(
      (chatId) =>
        resolveBot(chatId) ?? { chatId, title: "Bot", appearance: null },
    );

  const secretResult =
    input.snapshot === null
      ? { items: [], unavailable: false }
      : buildPostMoveSecretItems({
          secrets: input.snapshot.secrets,
          resolveBots,
          destination: {
            canEdit,
            targetHostLabel: destination.targetHostLabel,
            targetIsSandbox: destination.targetIsSandbox,
            secretsReachComputers: destination.secretsReachComputers,
          },
          readOnlyLine,
          destinationSecrets,
        });
  const mcpResult =
    input.snapshot === null
      ? { items: [], unavailable: false }
      : buildPostMoveMcpItems({
          mcpServers: input.snapshot.mcpServers,
          resolveBots,
          canEdit,
          readOnlyLine,
          destinationConnectors,
        });
  const pausedItems = buildPostMovePausedItems(input.pausedThreads, resolveBot);
  const items = [...secretResult.items, ...mcpResult.items, ...pausedItems];
  const unavailableNote =
    secretResult.unavailable || mcpResult.unavailable
      ? `Couldn’t check ${destination.label} setup`
      : null;

  const setupItemCount = secretResult.items.length + mcpResult.items.length;
  const pausedCount = pausedItems.length;
  const summaryParts: string[] = [];
  if (setupItemCount > 0) {
    summaryParts.push(plural(setupItemCount, "setup item", "setup items"));
  }
  if (pausedCount > 0) {
    summaryParts.push(plural(pausedCount, "paused trigger", "paused triggers"));
  }
  if (unavailableNote !== null) {
    summaryParts.push(unavailableNote);
  }

  return {
    items,
    unavailableNote,
    summaryText: summaryParts.join(" · "),
  };
}
