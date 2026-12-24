import {
  SERVICES_READ,
  connectedOAuthAuthnServer,
  headingOver,
  mountEnvPage,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { render } from "@testing-library/react";
import { expect } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorInstallStatusSchema,
  connectorServiceConnection,
  environmentConnectorSummarySchema,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";

// What the connector row sweeps share: the states, the page and the rules.

export const CATALOGUE = CONNECTOR_CATALOGUE.filter(
  (entry) => entry.id !== "github",
);
export const SERVICE_ONLY = CONNECTOR_SERVICE_ONLY_CATALOGUE.filter(
  (entry) => entry.connectScope === "environment",
);
export const ENTRIES = [...CATALOGUE, ...SERVICE_ONLY];
// An entry with no connector provider has no bots, so it is never offered an
// events part.
export const WITH_BOTS = CATALOGUE.filter(
  (entry) => connectorCatalogueProvider(entry.id) !== null,
);
const UPDATED_AT = "2026-12-12T08:30:00.000Z";
const TEAMS_ADD_URL = "https://teams.microsoft.com/l/app/traycer";

function uuid(prefix: string, index: number): string {
  return `${prefix}-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

export function serverIdFor(index: number): string {
  return uuid("5e000000", index);
}

interface ToolsVariant {
  readonly status: "connected" | "disconnected";
  readonly named: boolean;
}

interface EventsVariant {
  readonly status: "connected" | "awaiting_approval" | "disconnected";
  readonly installed: boolean;
}

export interface SummaryVariant {
  readonly tools: ToolsVariant | null;
  readonly events: EventsVariant | null;
  readonly teamsLink: boolean;
}

// Read from the schemas, so a status added later joins the sweep.
export const TOOLS_STATUSES =
  environmentConnectorSummarySchema.options[0].shape.tools
    .unwrap()
    .options.map((option) => option.shape.status.value);

const TOOLS_VARIANTS: readonly (ToolsVariant | null)[] = [
  null,
  ...TOOLS_STATUSES.flatMap((status) => [
    { status, named: true },
    { status, named: false },
  ]),
];

const EVENTS_VARIANTS: readonly (EventsVariant | null)[] = [
  null,
  ...connectorInstallStatusSchema.options.flatMap((status) => [
    { status, installed: true },
    { status, installed: false },
  ]),
];

const SUMMARY_VARIANTS: readonly SummaryVariant[] = TOOLS_VARIANTS.flatMap(
  (tools) =>
    EVENTS_VARIANTS.flatMap((events) => [
      { tools, events, teamsLink: false },
      { tools, events, teamsLink: true },
    ]),
);

/** The wire shape of one service in one state, before the schema has judged it. */
function summaryCandidate(
  catalogueId: string,
  index: number,
  variant: SummaryVariant,
): unknown {
  const serverId = variant.tools?.named === true ? serverIdFor(index) : null;
  const sample = slackServiceRow(null, true).events?.installs[0];
  const install =
    variant.events?.installed === true
      ? {
          ...sample,
          id: uuid("1a000000", index),
          provider: connectorCatalogueProvider(catalogueId) ?? "slack",
          status: variant.events.status,
          // The row prints it, and a service's name in it would misname the row.
          vendorAccountLabel: "Acme",
        }
      : null;
  return {
    catalogueId,
    tools:
      variant.tools === null
        ? null
        : { status: variant.tools.status, serverId },
    events:
      variant.events === null
        ? null
        : {
            status: variant.events.status,
            installs: install === null ? [] : [install],
          },
    actionSnapshot: {
      tools: serverId === null ? null : { serverId, updatedAt: UPDATED_AT },
      install:
        install === null
          ? null
          : {
              installKey: install.id,
              ownershipGeneration: uuid("2b000000", index),
              credentialRevision: 1,
            },
    },
    ...(variant.teamsLink ? { teamsAddUrl: TEAMS_ADD_URL } : {}),
  };
}

export const ACCEPTED = SUMMARY_VARIANTS.filter(
  (variant) =>
    environmentConnectorSummarySchema.safeParse(
      summaryCandidate("slack", 0, variant),
    ).success,
);

/** The state a service is sent: without a provider it has no bots part. */
export function offeredTo(
  catalogueId: string,
  variant: SummaryVariant,
): SummaryVariant {
  return connectorCatalogueProvider(catalogueId) === null
    ? { ...variant, events: null }
    : variant;
}

/** The service's row in the read; none while neither part is offered. */
export function summaryFor(
  catalogueId: string,
  index: number,
  variant: SummaryVariant,
): EnvironmentConnectorSummary | null {
  const offered = offeredTo(catalogueId, variant);
  if (offered.tools === null && offered.events === null) return null;
  return environmentConnectorSummarySchema.parse(
    summaryCandidate(catalogueId, index, offered),
  );
}

export function summariesFor(
  variant: SummaryVariant,
): EnvironmentConnectorSummary[] {
  return ENTRIES.flatMap(
    (entry, index) => summaryFor(entry.id, index, variant) ?? [],
  );
}

type ListedServer = (declaration: EnvironmentMcpServerDeclaration) => object;

interface SignIn {
  readonly name: string;
  /** OAuth is stored for the server, and it is not signed in with it. */
  readonly unusable: boolean;
  readonly signedIn: boolean;
  readonly listed: ListedServer;
}

const SIGN_INS: readonly SignIn[] = [
  {
    name: "OAuth connected",
    unusable: false,
    signedIn: true,
    listed: connectedOAuthAuthnServer,
  },
  {
    name: "OAuth started",
    unusable: false,
    signedIn: false,
    listed: startedOAuthAuthnServer,
  },
  {
    name: "stored sign-in no longer valid",
    unusable: true,
    signedIn: false,
    listed: (declaration) => ({
      ...connectedOAuthAuthnServer(declaration),
      status: "DISCONNECTED",
    }),
  },
  {
    name: "stored sign-in without its relay token",
    unusable: true,
    signedIn: false,
    listed: (declaration) => ({
      ...connectedOAuthAuthnServer(declaration),
      credentials: {
        pat: { present: false, secretId: null },
        customHeaders: { present: false, secretId: null },
        oauth: { present: true },
      },
    }),
  },
  {
    name: "pasted token",
    unusable: false,
    signedIn: true,
    listed: (declaration) => ({
      ...connectedOAuthAuthnServer(declaration),
      authType: "PAT",
      credentials: {
        pat: { present: true, secretId: "relay-key" },
        customHeaders: { present: false, secretId: null },
        oauth: { present: false },
      },
    }),
  },
];

export interface ServerState {
  readonly name: string;
  readonly signIn: SignIn | null;
  /** Named by the person, as "work-linear", not by the catalogue. */
  readonly handNamed: boolean;
  /** A server without an item is switched off, or was never switched on. */
  readonly item: boolean;
}

export const SERVER_STATES: readonly ServerState[] = [
  { name: "no server", signIn: null, handNamed: false, item: false },
  ...SIGN_INS.flatMap((signIn) =>
    [false, true].flatMap((handNamed) =>
      [true, false].map((item) => ({
        name: `${signIn.name}, ${handNamed ? "hand-named" : "catalogue name"}, ${item ? "with an item" : "no item"}`,
        signIn,
        handNamed,
        item,
      })),
    ),
  ),
];

function serverName(catalogueId: string, handNamed: boolean): string {
  return handNamed ? `work-${catalogueId}` : catalogueId;
}

/** The server list: one server for each catalogue service `listed` takes. */
function declarationsFor(
  state: ServerState,
  listed: (catalogueId: string) => boolean,
): EnvironmentMcpServerDeclaration[] {
  if (state.signIn === null) return [];
  return CATALOGUE.flatMap((entry, index) => {
    if (!listed(entry.id)) return [];
    const name = serverName(entry.id, state.handNamed);
    return [
      serverDeclaration(
        serverIdFor(index),
        name,
        entry.url,
        state.item
          ? { key: name, revision: 1, toolToggles: {}, offFor: [] }
          : null,
      ),
    ];
  });
}

export function describeState(
  variant: SummaryVariant,
  server: ServerState,
): string {
  const tools =
    variant.tools === null
      ? "not offered"
      : `${variant.tools.status}, ${variant.tools.named ? "a server id" : "no server id"}`;
  const events =
    variant.events === null
      ? "not offered"
      : `${variant.events.status}, ${variant.events.installed ? "an install" : "no install"}`;
  return `tools ${tools}; events ${events}; ${variant.teamsLink ? "with" : "no"} teamsAddUrl; ${server.name}`;
}

/** `rowActions` without the role query, which is too slow for this many rows. */
function buttonsIn(row: Element): string[] {
  return Array.from(row.querySelectorAll("button:not([aria-expanded])")).map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );
}

/** What a row prints, its service's name or a hand-named server's. */
const LONGEST_NAME_FIRST = [
  ...ENTRIES.map((entry) => ({ printed: entry.name, service: entry.name })),
  ...CATALOGUE.map((entry) => ({
    printed: serverName(entry.id, true),
    service: entry.name,
  })),
].sort((first, second) => second.printed.length - first.printed.length);

function serviceOf(row: Element): string {
  const text = row.textContent;
  const found = LONGEST_NAME_FIRST.find((name) => text.includes(name.printed));
  if (found === undefined) throw new Error(`A row names no service: ${text}`);
  return found.service;
}

const CONNECT_LABELS = ["Connect", "Add", "Add token"];
/** The buttons that connect or end something. */
const ACTION_LABELS = [
  ...CONNECT_LABELS,
  "Reconnect",
  "Disconnect",
  "Turn on",
  "Add to a team",
];

type Rule =
  | "Disconnect under Available"
  | "Connect beside Disconnect"
  | "Reconnect outside Connected, or without Disconnect"
  | "Connected with Connect as its only action";

function rulesBrokenBy(heading: string, buttons: readonly string[]): Rule[] {
  const connected = heading.startsWith("Connected");
  const disconnect = buttons.includes("Disconnect");
  const actions = buttons.filter((label) => ACTION_LABELS.includes(label));
  const broken: Rule[] = [];
  if (disconnect && heading.startsWith("Available"))
    broken.push("Disconnect under Available");
  if (disconnect && buttons.some((label) => CONNECT_LABELS.includes(label)))
    broken.push("Connect beside Disconnect");
  if (buttons.includes("Reconnect") && !(connected && disconnect))
    broken.push("Reconnect outside Connected, or without Disconnect");
  if (connected && actions.length === 1 && CONNECT_LABELS.includes(actions[0]))
    broken.push("Connected with Connect as its only action");
  return broken;
}

interface BrokenRow {
  readonly line: string;
  readonly service: string;
  readonly rules: readonly Rule[];
  /** A listed server's own row, not the catalogue's. */
  readonly listedServer: boolean;
  readonly underConnected: boolean;
  readonly buttons: readonly string[];
}

interface Reading {
  readonly services: ReadonlySet<string>;
  readonly broken: readonly BrokenRow[];
}

/** The page's rows; `stateOf` names the state behind a service's row. */
export function readRows(stateOf: (service: string) => string): Reading {
  const services = new Set<string>();
  const broken: BrokenRow[] = [];
  // Plain DOM reads: a role query over this many rows is many times slower.
  const rows = document.querySelectorAll<HTMLElement>(
    "section[aria-label='Connectors'] ul > li:not([role='presentation'])",
  );
  for (const row of rows) {
    const service = serviceOf(row);
    services.add(service);
    // Only a listed server's row expands: no service here has a bot to show.
    const listedServer = row.querySelector("button[aria-expanded]") !== null;
    const buttons = buttonsIn(row);
    const heading = headingOver(row);
    const rules = rulesBrokenBy(heading, buttons);
    if (rules.length === 0) continue;
    broken.push({
      line: `${rules.join(" + ")}: ${service} under ${heading}: [${buttons.join(", ")}] when ${stateOf(service)}`,
      service,
      rules,
      listedServer,
      underConnected: heading.startsWith("Connected"),
      buttons,
    });
  }
  return { services, broken };
}

/** What the services read says about the service behind a row. */
interface ServiceRead {
  /** It names the listed server as the service's tools server. */
  readonly named: boolean;
  /** The service holds something to disconnect and misses a part. */
  readonly partly: boolean;
}

const NO_READ: ServiceRead = { named: false, partly: false };

/** The rows that break a rule and are left as they are, each with its count. */
export interface Excepted {
  readonly unnamed: number;
  readonly handNamed: number;
}

const EXCEPTIONS: readonly {
  readonly counted: keyof Excepted;
  readonly rules: readonly Rule[];
  readonly covers: (
    row: BrokenRow,
    server: ServerState,
    read: ServiceRead,
  ) => boolean;
}[] = [
  // A listed server with no service behind it, holding a sign-in it can't use:
  // Connect beside a Disconnect that clears the sign-in. A read that fails
  // names no server at all.
  {
    counted: "unnamed",
    rules: ["Disconnect under Available", "Connect beside Disconnect"],
    covers: (_row, server, read) =>
      (server.signIn?.unusable ?? false) && !read.named,
  },
  // The ordinary case: a server added under the person's own name, signed in,
  // with the service's bot not connected. While the read names such a server and
  // its service is partly connected, the row offers Reconnect and Remove,
  // without Disconnect. A later change gives the row Disconnect.
  {
    counted: "handNamed",
    rules: ["Reconnect outside Connected, or without Disconnect"],
    covers: (row, server, read) =>
      server.handNamed &&
      read.named &&
      read.partly &&
      isReconnectAndRemove(row),
  },
];

/**
 * Under Connected with exactly Reconnect and Remove. The server's on/off switch,
 * named for the server, is read with a row's buttons and is no action.
 */
function isReconnectAndRemove(row: BrokenRow): boolean {
  const [first, serverSwitch, last] = row.buttons;
  return (
    row.underConnected &&
    row.buttons.length === 3 &&
    first === "Reconnect" &&
    serverSwitch.startsWith("work-") &&
    last === `Remove ${serverSwitch}`
  );
}

/** Whether the page holds the service as partly connected. */
function isPartly(
  summary: EnvironmentConnectorSummary,
  server: ServerState,
): boolean {
  const connection = connectorServiceConnection(summary);
  if (connection !== "not_connected") return connection === "partly_connected";
  // A sign-in the server list holds and the read doesn't show yet.
  return server.item && (server.signIn?.signedIn ?? false);
}

export function serviceRead(
  summary: EnvironmentConnectorSummary | null,
  server: ServerState,
): ServiceRead {
  if (summary === null) return NO_READ;
  return {
    named: (summary.tools?.serverId ?? null) !== null,
    partly: isPartly(summary, server),
  };
}

/** Sorts a page's broken rows into the excepted ones and the rest. */
export function judge(
  reading: Reading,
  server: ServerState,
  readOf: (service: string) => ServiceRead,
  excepted: { unnamed: number; handNamed: number },
): string[] {
  const broken: string[] = [];
  for (const row of reading.broken) {
    const exception = EXCEPTIONS.find(
      (candidate) =>
        row.listedServer &&
        row.rules.every((rule) => candidate.rules.includes(rule)) &&
        candidate.covers(row, server, readOf(row.service)),
    );
    if (exception === undefined) broken.push(row.line);
    else excepted[exception.counted] += 1;
  }
  return broken;
}

export function mountSweep(
  server: () => ServerState,
  services: () => unknown,
  listed: (catalogueId: string) => boolean,
) {
  const harness = mountEnvPage({
    servers: () => declarationsFor(server(), listed),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => {
      const { signIn } = server();
      return {
        servers:
          signIn === null
            ? []
            : declarationsFor(server(), listed).map(signIn.listed),
      };
    },
    services,
  });
  harness.queryClient.setQueryDefaults(
    connectorServicesEnvironmentKey("env-a"),
    { retryDelay: 0 },
  );
  return harness;
}

/** The first rows only: a diff of hundreds takes longer than the case does. */
export function expectNoBrokenRows(broken: readonly string[]): void {
  expect(broken.slice(0, 10), `${broken.length} rows break a rule`).toEqual([]);
}

export function failServicesRead(harness: TeamPageHarness): void {
  harness.cloudResponses.set(SERVICES_READ, () => ({
    status: 500,
    text: "{}",
  }));
}

export function renderSweepPage(harness: TeamPageHarness): void {
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
}

/** The page over `server`'s list, whose services read fails. */
export function renderWithReadFailed(server: ServerState): TeamPageHarness {
  const harness = mountSweep(
    () => server,
    () => ({ connectors: [] }),
    () => true,
  );
  failServicesRead(harness);
  renderSweepPage(harness);
  return harness;
}

/** Holds the drawn page to the rules, and counts its excepted rows. */
export async function judgeWithReadFailed(
  harness: TeamPageHarness,
  server: ServerState,
): Promise<Excepted> {
  await settled(harness);
  const state = `services read failed; ${server.name}`;
  const reading = readRows(() => state);
  // Without the read only the listed servers have rows.
  expect(reading.services.size, state).toBe(
    server.signIn === null ? 0 : CATALOGUE.length,
  );
  const excepted = { unnamed: 0, handNamed: 0 };
  expectNoBrokenRows(judge(reading, server, () => NO_READ, excepted));
  return excepted;
}
