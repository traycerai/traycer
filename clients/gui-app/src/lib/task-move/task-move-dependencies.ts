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
import type { SandboxSecretComputerRelease } from "@traycer/protocol/host/sandbox-secrets-human-routes";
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
      readonly onComputers: ComputerSecretsRead;
    }
  | { readonly status: "loading" | "unavailable" | "unauthorized" };

/**
 * What the destination's computers get, by the name programs read: `none`
 * where the server gives computers no secrets. A name without an answer has
 * its own path to computers.
 */
export type ComputerSecretsRead =
  | ReadonlyMap<string, SandboxSecretComputerRelease>
  | "none"
  | "loading";

/** Why computers don't get a secret the destination has. */
export type KeptFromComputers = Exclude<
  SandboxSecretComputerRelease,
  "released"
>;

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
  readonly status: "missing" | "check-on-host" | "unchecked" | "sandboxes-only";
  readonly targetHostLabel: string | null;
  /** Set on a `sandboxes-only` row. */
  readonly keptFromComputers: KeptFromComputers | null;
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
  readonly hasRows: boolean;
  /** Some row is not settled: anything but a link that keeps running. */
  readonly hasGaps: boolean;
  readonly summaryLine: string | null;
  readonly slackWarningLine: string | null;
  readonly alreadyConfiguredSummary: string | null;
  readonly alreadyConfiguredFolded: string | null;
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
      readonly bots: ReadonlyArray<SetupBotRef>;
      readonly onSandbox: boolean;
      /** The destination has the secret, and its computers don't get it. */
      readonly keptFromComputers: KeptFromComputers | null;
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
  if (server.item === null) return false;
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

function slackMayPauseLine(
  slackImpacts: ReadonlyArray<PreMoveBindingRow>,
  destinationLabel: string,
): string | null {
  const actionable = slackImpacts.filter(
    (row) => row.outcome === "may_pause" && row.canConnectToPrevent,
  );
  if (actionable.length === 0) return null;
  const scopes = [
    ...new Set(
      actionable
        .map((row) => row.scopeLabel)
        .filter((scope): scope is string => scope !== null),
    ),
  ];
  if (scopes.length === 1) {
    return `Slack ${scopes[0]} may pause unless ${destinationLabel} connects Slack first.`;
  }
  if (scopes.length > 1) {
    return `Slack (${scopes.join(", ")}) may pause unless ${destinationLabel} connects Slack first.`;
  }
  return `Slack may pause unless ${destinationLabel} connects Slack first.`;
}

type SecretMatch =
  | {
      readonly state:
        | "configured"
        | "missing"
        | "check-on-host"
        | "loading"
        | "unavailable"
        | "unauthorized";
    }
  | {
      readonly state: "sandboxes-only";
      readonly keptFromComputers: KeptFromComputers;
    };

/**
 * Whether programs on the host the task moves to get `key` from the
 * destination. On a computer only the list's own answer says so; without one
 * the person checks the computer.
 */
function matchSecretInDestination(
  key: string,
  onSandbox: boolean,
  read: DestinationSecretsRead,
): SecretMatch {
  if (read.status !== "ok") {
    return {
      state:
        onSandbox || read.status === "loading" ? read.status : "check-on-host",
    };
  }
  const saved = read.names.has(key);
  if (onSandbox) return { state: saved ? "configured" : "missing" };
  const { onComputers } = read;
  if (onComputers === "loading") return { state: "loading" };
  if (onComputers === "none") return { state: "check-on-host" };
  const release = onComputers.get(key);
  if (release === undefined) {
    return { state: saved ? "check-on-host" : "missing" };
  }
  return release === "released"
    ? { state: "configured" }
    : { state: "sandboxes-only", keptFromComputers: release };
}

function appendSecretSummaryParts(
  parts: string[],
  secrets: ReadonlyArray<PreMoveSecretRow>,
  targetHostLabel: string | null,
): void {
  const sandboxMissing = secrets.filter((s) => s.status === "missing");
  if (sandboxMissing.length > 0) {
    parts.push(
      plural(sandboxMissing.length, "secret missing", "secrets missing"),
    );
  }
  const sandboxesOnly = secrets.filter((s) => s.status === "sandboxes-only");
  if (sandboxesOnly.length > 0) {
    parts.push(
      plural(
        sandboxesOnly.length,
        "secret for sandboxes only",
        "secrets for sandboxes only",
      ),
    );
  }
  const physical = secrets.filter((s) => s.status === "check-on-host");
  if (physical.length === 1) {
    const host =
      physical[0].targetHostLabel ?? targetHostLabel ?? "your computer";
    parts.push(`Check ${physical[0].key} on ${host}`);
  } else if (physical.length > 1) {
    const host = targetHostLabel ?? "your computer";
    parts.push(
      `Check ${plural(physical.length, "secret", "secrets")} on ${host}`,
    );
  }
}

function keepsRunning(row: PreMoveBindingRow): boolean {
  return row.outcome === "keeps_running";
}

function willPause(row: PreMoveBindingRow): boolean {
  return row.outcome !== "may_pause" && !keepsRunning(row);
}

function appendBindingSummaryParts(
  parts: string[],
  slackImpacts: ReadonlyArray<PreMoveBindingRow>,
  otherBindings: ReadonlyArray<PreMoveBindingRow>,
): void {
  const slackProvisional = slackImpacts.filter(
    (row) => row.outcome === "may_pause" && !row.canConnectToPrevent,
  );
  if (slackProvisional.length === 1) {
    const scope = slackProvisional[0].scopeLabel;
    parts.push(scope === null ? "Slack may pause" : `Slack ${scope} may pause`);
  } else if (slackProvisional.length > 1) {
    parts.push(`${String(slackProvisional.length)} Slack channels may pause`);
  }
  const slackWillPause = slackImpacts.filter(willPause);
  if (slackWillPause.length === 1) {
    const scope = slackWillPause[0].scopeLabel;
    parts.push(scope === null ? "Slack pauses" : `Slack ${scope} pauses`);
  } else if (slackWillPause.length > 1) {
    parts.push(`${String(slackWillPause.length)} Slack channels will pause`);
  }
  const otherMayPause = otherBindings.filter(
    (row) => row.outcome === "may_pause",
  );
  if (otherMayPause.length > 0) {
    parts.push(
      plural(otherMayPause.length, "trigger may pause", "triggers may pause"),
    );
  }
  const otherWillPause = otherBindings.filter(willPause);
  if (otherWillPause.length > 0) {
    parts.push(
      plural(
        otherWillPause.length,
        "trigger will pause",
        "triggers will pause",
      ),
    );
  }
}

function buildPreMoveSummaryLine(input: {
  readonly secrets: ReadonlyArray<PreMoveSecretRow>;
  readonly mcpServers: ReadonlyArray<PreMoveMcpRow>;
  readonly slackImpacts: ReadonlyArray<PreMoveBindingRow>;
  readonly otherBindings: ReadonlyArray<PreMoveBindingRow>;
  readonly destinationLabel: string;
  readonly targetHostLabel: string | null;
}): string | null {
  const parts: string[] = [];
  appendSecretSummaryParts(parts, input.secrets, input.targetHostLabel);
  const missingMcps = input.mcpServers.filter((m) => m.status === "missing");
  if (missingMcps.length === 1) {
    parts.push(`${missingMcps[0].name} not connected`);
  } else if (missingMcps.length > 1) {
    parts.push(`${String(missingMcps.length)} connectors not connected`);
  }
  appendBindingSummaryParts(parts, input.slackImpacts, input.otherBindings);
  const hasUnchecked =
    input.secrets.some((s) => s.status === "unchecked") ||
    input.mcpServers.some((m) => m.status === "unchecked");
  if (parts.length === 0 && hasUnchecked) {
    parts.push(`Couldn’t check ${input.destinationLabel} setup`);
  }
  const kept = [...input.slackImpacts, ...input.otherBindings].filter(
    keepsRunning,
  ).length;
  if (kept > 0) {
    parts.push(
      plural(kept, "connection keeps running", "connections keep running"),
    );
  }
  return parts.length > 0 ? parts.join(" · ") : null;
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

function classifyPreMoveSecrets(input: {
  readonly secretBotsByKey: ReadonlyMap<string, ReadonlyArray<SetupBotRef>>;
  readonly targetHost: SetupDestination["targetHost"];
  readonly destinationSecrets: DestinationSecretsRead;
  readonly alreadyConfigured: AlreadyConfiguredItem[];
}): PreMoveSecretRow[] {
  const { targetHost, destinationSecrets, alreadyConfigured } = input;
  const rows: PreMoveSecretRow[] = [];
  const targetHostLabel = targetHost?.label ?? null;
  const onSandbox = targetHost === null || targetHost.sandbox;

  for (const [key, bots] of input.secretBotsByKey) {
    const id = `secret:${key}`;
    const match = matchSecretInDestination(key, onSandbox, destinationSecrets);
    const row = { id, key, bots, targetHostLabel, keptFromComputers: null };
    switch (match.state) {
      case "loading":
        break;
      case "configured":
        alreadyConfigured.push({ id, label: key, kind: "secret", bots });
        break;
      case "sandboxes-only":
        rows.push({
          ...row,
          status: match.state,
          keptFromComputers: match.keptFromComputers,
        });
        break;
      case "missing":
      case "check-on-host":
        rows.push({ ...row, status: match.state });
        break;
      case "unavailable":
      case "unauthorized":
        rows.push({ ...row, status: "unchecked" });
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

function alreadyConfiguredSummaryOf(
  items: ReadonlyArray<AlreadyConfiguredItem>,
  destinationLabel: string,
): string | null {
  if (items.length === 0) return null;
  if (items.length === 1) {
    const verb = items[0].kind === "mcp" ? "connected" : "configured";
    return `${items[0].label} is already ${verb} in ${destinationLabel}.`;
  }
  return `${String(items.length)} already configured in ${destinationLabel}.`;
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

  const slackWarningLine = slackMayPauseLine(slackImpacts, destination.label);
  const summaryLine = buildPreMoveSummaryLine({
    secrets,
    mcpServers,
    slackImpacts,
    otherBindings,
    destinationLabel: destination.label,
    targetHostLabel: destination.targetHost?.label ?? null,
  });
  const alreadyConfiguredSummary = alreadyConfiguredSummaryOf(
    alreadyConfigured,
    destination.label,
  );
  const alreadyConfiguredFolded =
    alreadyConfigured.length === 0
      ? null
      : `${String(alreadyConfigured.length)} already configured in ${destination.label} (${alreadyConfigured.map((item) => item.label).join(", ")})`;

  const bindings = [...slackImpacts, ...otherBindings];
  const needsSetup = secrets.length > 0 || mcpServers.length > 0;

  return {
    slackImpacts,
    secrets,
    mcpServers,
    otherBindings,
    alreadyConfigured,
    hasRows: needsSetup || bindings.length > 0,
    hasGaps: needsSetup || !bindings.every(keepsRunning),
    summaryLine,
    slackWarningLine,
    alreadyConfiguredSummary,
    alreadyConfiguredFolded,
  };
}

function buildPostMoveSecretItems(input: {
  readonly secrets: CapturedMoveSetupSnapshot["secrets"];
  readonly resolveBots: (botIds: ReadonlyArray<string>) => SetupBotRef[];
  readonly destination: {
    readonly canEdit: boolean;
    readonly targetHostLabel: string;
    readonly targetIsSandbox: boolean;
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

  for (const secret of input.secrets) {
    const bots = input.resolveBots(secret.botIds);
    const onSandbox = destination.targetIsSandbox;
    const match = matchSecretInDestination(
      secret.key,
      onSandbox,
      destinationSecrets,
    );
    if (match.state === "check-on-host") {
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
    if (match.state === "unavailable") {
      unavailable = true;
      continue;
    }
    if (match.state !== "missing" && match.state !== "sandboxes-only") continue;
    items.push({
      kind: "environment-secret",
      id: `environment-secret:${secret.key}`,
      key: secret.key,
      bots,
      onSandbox,
      keptFromComputers:
        match.state === "sandboxes-only" ? match.keptFromComputers : null,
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
