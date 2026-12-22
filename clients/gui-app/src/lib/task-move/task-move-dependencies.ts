import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_CATALOGUE_PROVIDERS,
  connectorCatalogueName,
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
  | { readonly status: "ok"; readonly names: ReadonlySet<string> }
  | { readonly status: "loading" | "unavailable" | "unauthorized" };

/** Live destination connectors and MCP servers read. */
export type DestinationConnectorsRead =
  | {
      readonly status: "ok";
      readonly services: ReadonlyArray<EnvironmentConnectorSummary>;
      readonly servers: ReadonlyArray<ConfigurationConnectorServer>;
    }
  | { readonly status: "loading" | "unavailable" | "unauthorized" };

export interface SetupDestination {
  readonly label: string;
  readonly kind: "team" | "personal";
  readonly canEdit: boolean;
  /** Personal settings are read-only while the window runs on a team computer. */
  readonly transportReadOnly: boolean;
  readonly targetHost: {
    readonly hostId: string;
    readonly label: string;
    readonly sandbox: boolean;
  } | null;
}

export interface PreMoveBindingRow {
  readonly id: string;
  readonly chatId: string;
  readonly bot: SetupBotRef;
  readonly provider: string;
  readonly providerLabel: string;
  readonly catalogueId: string | null;
  readonly scopeLabel: string | null;
  readonly outcome: TaskMoveBindingImpact["outcome"];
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

export interface PreMoveMcpRow {
  readonly id: string;
  readonly name: string;
  readonly catalogueId: string | null;
  readonly url: string | null;
  readonly bots: ReadonlyArray<SetupBotRef>;
  readonly status: "missing" | "unchecked";
}

export interface AlreadyConfiguredItem {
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
  readonly hasGaps: boolean;
  readonly summaryLine: string | null;
  readonly slackWarningLine: string | null;
  readonly alreadyConfiguredSummary: string | null;
  readonly alreadyConfiguredFolded: string | null;
}

/** Captured safe names from a started move; contains no secret values or credentials. */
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
    readonly url: string | null;
    readonly botIds: ReadonlyArray<string>;
  }>;
}

export type PostMoveSetupItem =
  | {
      readonly kind: "sandbox-secret";
      readonly id: string;
      readonly key: string;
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
      readonly provider: string;
      readonly providerLabel: string;
      readonly catalogueId: string | null;
      readonly scopeLabel: string | null;
      readonly isChannel: boolean;
    };

export interface TaskMovePostMoveSetupModel {
  readonly items: ReadonlyArray<PostMoveSetupItem>;
  readonly setupItemCount: number;
  readonly pausedCount: number;
  readonly summaryText: string;
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** Normalizes an HTTP(S) MCP endpoint URL for matching without query, hash, or credentials. */
export function normalizeMcpUrl(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      return null;
    }
    return `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Resolves a built-in catalogue id from an observed MCP endpoint URL. */
function catalogueIdForUrl(raw: string | null): string | null {
  const normalized = normalizeMcpUrl(raw);
  if (normalized === null) return null;
  for (const entry of CONNECTOR_CATALOGUE) {
    if (normalizeMcpUrl(entry.url) === normalized) return entry.id;
  }
  return null;
}

/** Resolves a built-in catalogue id from a case-folded MCP name. */
function catalogueIdForName(name: string): string | null {
  const folded = name.trim().toLowerCase();
  if (folded.length === 0) return null;
  for (const entry of CONNECTOR_CATALOGUE) {
    if (
      entry.id.toLowerCase() === folded ||
      entry.name.toLowerCase() === folded
    ) {
      return entry.id;
    }
  }
  return null;
}

/** Reverse-maps a binding provider (e.g. `jira`) to its catalogue mark id (`atlassian`). */
export function catalogueIdForBindingProvider(provider: string): string | null {
  for (const [catalogueId, mapped] of Object.entries(
    CONNECTOR_CATALOGUE_PROVIDERS,
  )) {
    if (mapped === provider) return catalogueId;
  }
  return null;
}

/** Human-readable provider name for binding rows (`unknown` degrades neutrally). */
export function bindingProviderLabel(provider: string): string {
  if (provider === "unknown") return "External connection";
  return connectorProviderLabel(provider);
}

/** Messaging channel providers open the bot's Channels tab; all others open Triggers. */
export function isChannelBindingProvider(provider: string): boolean {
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

function catalogueConnected(
  catalogueId: string,
  services: ReadonlyArray<EnvironmentConnectorSummary>,
  servers: ReadonlyArray<ConfigurationConnectorServer>,
): boolean {
  const service = services.find((entry) => entry.catalogueId === catalogueId);
  if (service !== undefined) {
    if (service.tools !== null) return service.tools.status === "connected";
    if (service.events !== null) return service.events.status === "connected";
  }
  return servers.some(
    (server) =>
      catalogueIdForUrl(server.url) === catalogueId &&
      serverConfiguredAndConnected(server),
  );
}

/**
 * Matches an observed MCP server against the destination's live connectors/MCP servers:
 * 1. `catalogueId` first,
 * 2. else normalized `url`,
 * 3. else case-folded `name`.
 */
function isMcpConfiguredInDestination(
  mcp: {
    readonly name: string;
    readonly catalogueId: string | null;
    readonly url: string | null;
  },
  connectors: Extract<DestinationConnectorsRead, { readonly status: "ok" }>,
): boolean {
  const catalogueId = mcp.catalogueId ?? catalogueIdForUrl(mcp.url);
  if (catalogueId !== null) {
    return catalogueConnected(
      catalogueId,
      connectors.services,
      connectors.servers,
    );
  }
  const normalizedUrl = normalizeMcpUrl(mcp.url);
  if (normalizedUrl !== null) {
    return connectors.servers.some(
      (server) =>
        normalizeMcpUrl(server.url) === normalizedUrl &&
        serverConfiguredAndConnected(server),
    );
  }
  const folded = mcp.name.trim().toLowerCase();
  const byNameCatalogue = catalogueIdForName(mcp.name);
  if (
    byNameCatalogue !== null &&
    catalogueConnected(byNameCatalogue, connectors.services, connectors.servers)
  ) {
    return true;
  }
  return connectors.servers.some((server) => {
    if (!serverConfiguredAndConnected(server)) return false;
    if (server.name.trim().toLowerCase() === folded) return true;
    return server.item?.key.trim().toLowerCase() === folded;
  });
}

function canonicalMcpIdentity(mcp: EpicMoveSourceMcpServer): {
  readonly id: string;
  readonly name: string;
  readonly catalogueId: string | null;
  readonly url: string | null;
} {
  const catalogueId = mcp.catalogueId ?? catalogueIdForUrl(mcp.url);
  if (catalogueId !== null) {
    return {
      id: `cat:${catalogueId}`,
      name: connectorCatalogueName(catalogueId) ?? mcp.name,
      catalogueId,
      url: normalizeMcpUrl(mcp.url),
    };
  }
  const normalizedUrl = normalizeMcpUrl(mcp.url);
  if (normalizedUrl !== null) {
    return {
      id: `url:${normalizedUrl}`,
      name: mcp.name,
      catalogueId: null,
      url: normalizedUrl,
    };
  }
  const byNameCatalogue = catalogueIdForName(mcp.name);
  if (byNameCatalogue !== null) {
    return {
      id: `cat:${byNameCatalogue}`,
      name: connectorCatalogueName(byNameCatalogue) ?? mcp.name,
      catalogueId: byNameCatalogue,
      url: null,
    };
  }
  return {
    id: `name:${mcp.name.trim().toLowerCase()}`,
    name: mcp.name,
    catalogueId: null,
    url: null,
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
      readonly url: string | null;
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
          url: canonical.url,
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
  if (destination.canEdit) return null;
  if (destination.kind === "personal" && destination.transportReadOnly) {
    return "Open on a Personal computer";
  }
  return `Ask an ${destination.label} admin or editor`;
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
  const slackWillPause = slackImpacts.filter(
    (row) => row.outcome !== "may_pause",
  );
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
  const otherWillPause = otherBindings.filter(
    (row) => row.outcome !== "may_pause",
  );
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
  return parts.length > 0 ? parts.join(" · ") : null;
}

interface DeduplicatedMcpEntry {
  readonly id: string;
  readonly name: string;
  readonly catalogueId: string | null;
  readonly url: string | null;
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

  for (const [key, bots] of input.secretBotsByKey) {
    if (targetHost !== null && !targetHost.sandbox) {
      // Physical hosts do not receive broker secrets; verify locally on the computer.
      rows.push({
        id: `secret:${key}`,
        key,
        bots,
        status: "check-on-host",
        targetHostLabel: targetHost.label,
      });
      continue;
    }
    if (destinationSecrets.status === "ok") {
      if (destinationSecrets.names.has(key)) {
        alreadyConfigured.push({
          id: `secret:${key}`,
          label: key,
          kind: "secret",
          bots,
        });
      } else {
        rows.push({
          id: `secret:${key}`,
          key,
          bots,
          status: "missing",
          targetHostLabel,
        });
      }
    } else if (destinationSecrets.status !== "loading") {
      rows.push({
        id: `secret:${key}`,
        key,
        bots,
        status: "unchecked",
        targetHostLabel,
      });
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
    if (destinationConnectors.status === "ok") {
      if (isMcpConfiguredInDestination(entry, destinationConnectors)) {
        alreadyConfigured.push({
          id: entry.id,
          label: entry.name,
          kind: "mcp",
          bots: entry.bots,
        });
      } else {
        rows.push({
          id: entry.id,
          name: entry.name,
          catalogueId: entry.catalogueId,
          url: entry.url,
          bots: entry.bots,
          status: "missing",
        });
      }
    } else if (destinationConnectors.status !== "loading") {
      rows.push({
        id: entry.id,
        name: entry.name,
        catalogueId: entry.catalogueId,
        url: entry.url,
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
    const id = `binding:${impact.chatId}:${impact.provider}:${impact.scopeLabel ?? ""}`;
    if (seenBindingIds.has(id)) continue;
    seenBindingIds.add(id);
    const row: PreMoveBindingRow = {
      id,
      chatId: impact.chatId,
      bot,
      provider: impact.provider,
      providerLabel: bindingProviderLabel(impact.provider),
      catalogueId: catalogueIdForBindingProvider(impact.provider),
      scopeLabel: impact.scopeLabel,
      outcome: impact.outcome,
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

  return {
    slackImpacts,
    secrets,
    mcpServers,
    otherBindings,
    alreadyConfigured,
    hasGaps:
      slackImpacts.length > 0 ||
      secrets.length > 0 ||
      mcpServers.length > 0 ||
      otherBindings.length > 0,
    summaryLine,
    slackWarningLine,
    alreadyConfiguredSummary,
    alreadyConfiguredFolded,
  };
}

function buildPostMoveSnapshotItems(input: {
  readonly snapshot: CapturedMoveSetupSnapshot;
  readonly resolveBots: (botIds: ReadonlyArray<string>) => SetupBotRef[];
  readonly destination: {
    readonly canEdit: boolean;
    readonly targetHostLabel: string;
    readonly targetIsSandbox: boolean;
  };
  readonly readOnlyLine: string | null;
  readonly destinationSecrets: DestinationSecretsRead;
  readonly destinationConnectors: DestinationConnectorsRead;
}): PostMoveSetupItem[] {
  const {
    snapshot,
    resolveBots,
    destination,
    readOnlyLine,
    destinationSecrets,
    destinationConnectors,
  } = input;
  const items: PostMoveSetupItem[] = [];

  for (const secret of snapshot.secrets) {
    const bots = resolveBots(secret.botIds);
    if (!destination.targetIsSandbox) {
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
    if (
      destinationSecrets.status === "ok" &&
      destinationSecrets.names.has(secret.key)
    ) {
      continue;
    }
    items.push({
      kind: "sandbox-secret",
      id: `sandbox-secret:${secret.key}`,
      key: secret.key,
      bots,
      canEdit: destination.canEdit,
      readOnlyLine,
    });
  }

  for (const mcp of snapshot.mcpServers) {
    if (
      destinationConnectors.status === "ok" &&
      isMcpConfiguredInDestination(mcp, destinationConnectors)
    ) {
      continue;
    }
    items.push({
      kind: "mcp",
      id: `mcp:${mcp.catalogueId ?? mcp.url ?? mcp.name.toLowerCase()}`,
      name: mcp.name,
      catalogueId: mcp.catalogueId,
      bots: resolveBots(mcp.botIds),
      canEdit: destination.canEdit,
      readOnlyLine,
    });
  }

  return items;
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
      provider: thread.provider,
      providerLabel: bindingProviderLabel(thread.provider),
      catalogueId: catalogueIdForBindingProvider(thread.provider),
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

  const snapshotItems =
    input.snapshot === null
      ? []
      : buildPostMoveSnapshotItems({
          snapshot: input.snapshot,
          resolveBots,
          destination: {
            canEdit: destination.canEdit && !destination.transportReadOnly,
            targetHostLabel: destination.targetHostLabel,
            targetIsSandbox: destination.targetIsSandbox,
          },
          readOnlyLine,
          destinationSecrets,
          destinationConnectors,
        });
  const pausedItems = buildPostMovePausedItems(input.pausedThreads, resolveBot);
  const items = [...snapshotItems, ...pausedItems];

  const pausedCount = pausedItems.length;
  const setupItemCount = snapshotItems.length;
  const summaryParts: string[] = [];
  if (setupItemCount > 0) {
    summaryParts.push(plural(setupItemCount, "setup item", "setup items"));
  }
  if (pausedCount > 0) {
    summaryParts.push(plural(pausedCount, "paused trigger", "paused triggers"));
  }

  return {
    items,
    setupItemCount,
    pausedCount,
    summaryText: summaryParts.join(", "),
  };
}
