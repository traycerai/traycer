import {
  SERVICES_READ,
  connectedOAuthAuthnServer,
  mountEnvPage,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import { githubAccount, githubRow } from "./environment-connectors-support";
import { isTile, standingOf } from "./connector-list-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { render } from "@testing-library/react";
import { expect } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  GITHUB_ACCOUNT_STATUS_REASONS,
  connectorInstallStatusSchema,
  environmentConnectorSummarySchema,
  githubConnectorAccountSchema,
  type EnvironmentConnectorSummary,
  type GithubConnectorAccount,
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

const ACCOUNT_STATES = connectorInstallStatusSchema.options
  .flatMap((status) =>
    [null, ...GITHUB_ACCOUNT_STATUS_REASONS].map((statusReason) => ({
      status,
      statusReason,
    })),
  )
  .filter(
    (account) =>
      githubConnectorAccountSchema.safeParse(githubAccount(1, account))
        .success &&
      environmentConnectorSummarySchema.safeParse(
        githubRow([githubAccount(1, account)], true),
      ).success,
  );

export interface GithubState {
  readonly name: string;
  readonly accounts: readonly GithubConnectorAccount[];
}

function githubState(
  accounts: readonly (typeof ACCOUNT_STATES)[number][],
): GithubState {
  const names = accounts.map(
    (account) => `${account.status} ${account.statusReason ?? "(no reason)"}`,
  );
  return {
    name: names.length === 0 ? "no account" : names.join(" and "),
    accounts: accounts.map((account, at) => githubAccount(at + 1, account)),
  };
}

/** No account, each account state alone, and each two of them together. */
export const GITHUB_STATES: readonly GithubState[] = [
  githubState([]),
  ...ACCOUNT_STATES.map((account) => githubState([account])),
  ...ACCOUNT_STATES.flatMap((first, at) =>
    ACCOUNT_STATES.slice(at + 1).map((second) => githubState([first, second])),
  ),
];

/** GitHub's row in the read at a sweep's step, walking its states in turn. */
export function githubStateAt(step: number): GithubState {
  return GITHUB_STATES[step % GITHUB_STATES.length];
}

export function githubSummary(state: GithubState): EnvironmentConnectorSummary {
  return environmentConnectorSummarySchema.parse(
    githubRow(state.accounts, true),
  );
}

type ListedServer = (declaration: EnvironmentMcpServerDeclaration) => object;

interface SignIn {
  readonly name: string;
  readonly listed: ListedServer;
}

const SIGN_INS: readonly SignIn[] = [
  { name: "OAuth connected", listed: connectedOAuthAuthnServer },
  { name: "OAuth started", listed: startedOAuthAuthnServer },
  {
    name: "stored sign-in no longer valid",
    listed: (declaration) => ({
      ...connectedOAuthAuthnServer(declaration),
      status: "DISCONNECTED",
    }),
  },
  {
    name: "stored sign-in without its relay token",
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

/** A button's name, as `offeredBy` reads it. */
function labelOf(button: Element): string {
  return button.getAttribute("aria-label") ?? button.textContent;
}

/**
 * `offeredBy` without the role query, which is too slow for this many rows.
 * The page is drawn with flat menus, so a row's "⋯" items are among its
 * buttons; the "⋯" itself and what only expands are left out.
 */
function buttonsIn(row: Element): Element[] {
  return Array.from(row.querySelectorAll("button:not([aria-expanded])"));
}

/**
 * The action a button names. A switched-off server's "Turn on" carries its
 * name, and Slack's and GitLab's Disconnect their environment.
 */
function actionOf(label: string): string {
  if (label.startsWith("Disconnect for ")) return "Disconnect";
  return label.startsWith("Turn on ") ? "Turn on" : label;
}

/**
 * The groups of buttons the rules judge, each under its row's standing. A row is
 * one group, except GitHub's: its top is one and each account's line is one. One
 * row can hold several accounts, so it can offer one account a Connect and
 * another a Disconnect, while a line never holds both.
 */
function unitsOf(row: HTMLElement, service: string): string[][] {
  // A tile is its one action.
  if (isTile(row)) return [["Connect"]];
  const actionsOf = (buttons: readonly Element[]): string[] =>
    buttons.map((button) => actionOf(labelOf(button)));
  if (service !== GITHUB_NAME) return [actionsOf(buttonsIn(row))];
  const lines = Array.from(row.querySelectorAll("li"));
  const top = buttonsIn(row).filter(
    (button) => !lines.some((line) => line.contains(button)),
  );
  return [top, ...lines.map(buttonsIn)].map(actionsOf);
}

export const GITHUB_NAME = "GitHub";

/** What a row prints, its service's name or a hand-named server's. */
const LONGEST_NAME_FIRST = [
  { printed: GITHUB_NAME, service: GITHUB_NAME },
  ...ENTRIES.map((entry) => ({ printed: entry.name, service: entry.name })),
  ...CATALOGUE.map((entry) => ({
    printed: serverName(entry.id, true),
    service: entry.name,
  })),
].sort((first, second) => second.printed.length - first.printed.length);

function serviceOf(row: HTMLElement): string {
  // A tile splits a long name over two lines; its button still says it whole.
  const text = isTile(row)
    ? labelOf(row.querySelector("button") ?? row)
    : row.textContent;
  const found = LONGEST_NAME_FIRST.find((name) => text.includes(name.printed));
  if (found === undefined) throw new Error(`A row names no service: ${text}`);
  return found.service;
}

const CONNECT_LABELS = ["Connect", "Add", "Add token"];
/** Linear's names the team, which is Acme in these rows. */
const LINEAR_DISCONNECT = "Disconnect for Acme";

function offersDisconnect(buttons: readonly string[]): boolean {
  return buttons.includes("Disconnect") || buttons.includes(LINEAR_DISCONNECT);
}
/** The buttons that connect or end something. */
const ACTION_LABELS = [
  ...CONNECT_LABELS,
  "Reconnect",
  "Disconnect",
  LINEAR_DISCONNECT,
  "Cancel request",
  "Turn on",
  "Add to a team",
];

type Rule =
  | "Disconnect with nothing connected"
  | "Connect beside Disconnect"
  | "Reconnect outside a connected row, or without Disconnect"
  | "Connected with Connect as its only action";

/**
 * A tile and a row that asks for a login have nothing connected. Any other row
 * stands among the person's connectors.
 */
type Standing = "tile" | "signed out" | "row";

function standingKind(item: HTMLElement): Standing {
  if (isTile(item)) return "tile";
  return standingOf(item).startsWith("Not logged in") ? "signed out" : "row";
}

function rulesBrokenBy(standing: Standing, buttons: readonly string[]): Rule[] {
  const connected = standing === "row";
  const disconnect = offersDisconnect(buttons);
  const actions = buttons.filter((label) => ACTION_LABELS.includes(label));
  const broken: Rule[] = [];
  if (disconnect && !connected)
    broken.push("Disconnect with nothing connected");
  if (disconnect && buttons.some((label) => CONNECT_LABELS.includes(label)))
    broken.push("Connect beside Disconnect");
  if (buttons.includes("Reconnect") && !(connected && disconnect))
    broken.push("Reconnect outside a connected row, or without Disconnect");
  if (connected && actions.length === 1 && CONNECT_LABELS.includes(actions[0]))
    broken.push("Connected with Connect as its only action");
  return broken;
}

interface Reading {
  readonly services: ReadonlySet<string>;
  /** A line for each group of buttons that breaks a rule. */
  readonly broken: readonly string[];
  /** How many groups offered Disconnect, which is read out of a "⋯". */
  readonly disconnects: number;
}

/** The page's rows; `stateOf` names the state behind a service's row. */
export function readRows(
  stateOf: (service: string) => string,
  accounts: readonly GithubConnectorAccount[],
): Reading {
  const services = new Set<string>();
  const broken: string[] = [];
  const logins: string[] = [];
  let disconnects = 0;
  // Plain DOM reads: a role query over this many rows is many times slower.
  const items = document.querySelectorAll<HTMLElement>(
    "section[aria-label='Connectors'] ul > li:not([role='presentation'])",
  );
  for (const row of items) {
    // An account's line is an item of its row's own list, not a row.
    if (row.parentElement?.closest("li")) continue;
    // Each bot is in Telegram by itself: the environment connects nothing.
    if (row.dataset.connector === "telegram") continue;
    // Webhook belongs to a bot: the environment has nothing of it to connect.
    if (row.dataset.connector === "webhook") continue;
    const service = serviceOf(row);
    services.add(service);
    const standing = standingKind(row);
    const units = unitsOf(row, service);
    if (service === GITHUB_NAME) {
      // A single healthy account shares the service header and its actions.
      const names = row.querySelectorAll(
        '[data-connector-status="GitHub"] + span[id], [data-connector^="github/"] [data-connector-name]',
      );
      for (const name of names)
        logins.push(name.textContent.replace(/^ · /u, ""));
    }
    for (const buttons of units) {
      if (offersDisconnect(buttons)) disconnects += 1;
      const rules = rulesBrokenBy(standing, buttons);
      if (rules.length === 0) continue;
      broken.push(
        `${rules.join(" + ")}: ${service}, ${standing}: [${buttons.join(", ")}] when ${stateOf(service)}`,
      );
    }
  }
  expect(logins.sort(), stateOf(GITHUB_NAME)).toEqual(
    accounts.map((account) => account.accountLogin).sort(),
  );
  return { services, broken, disconnects };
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

/** Holds the drawn page to the rules. */
export async function expectRulesWithReadFailed(
  harness: TeamPageHarness,
  server: ServerState,
): Promise<void> {
  await settled(harness);
  const state = `services read failed; ${server.name}`;
  const reading = readRows(() => state, []);
  // Without the read only the listed servers have rows.
  expect(reading.services.size, state).toBe(
    server.signIn === null ? 0 : CATALOGUE.length,
  );
  expectNoBrokenRows(reading.broken);
}
