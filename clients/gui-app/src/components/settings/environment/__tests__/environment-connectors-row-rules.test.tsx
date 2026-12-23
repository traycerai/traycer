import {
  SERVICES_READ,
  connectedOAuthAuthnServer,
  headingOver,
  itemsNamed,
  mountEnvPage,
  rereadServices,
  requireSingleItem,
  rowActions,
  serverDeclaration,
  settled,
  catalogueEntryById,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  MCP_SERVERS_PATH,
  githubAccount,
  githubRow,
} from "./environment-connectors-support";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_CATALOGUE_PROVIDERS,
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

const CATALOGUE = CONNECTOR_CATALOGUE.filter((entry) => entry.id !== "github");
const SERVICE_ONLY = CONNECTOR_SERVICE_ONLY_CATALOGUE.filter(
  (entry) => entry.connectScope === "environment",
);
const ENTRIES = [...CATALOGUE, ...SERVICE_ONLY];
// An entry with no connector provider has no bots, so it is never offered an
// events part.
const WITH_BOTS = CATALOGUE.filter(
  (entry) => connectorCatalogueProvider(entry.id) !== null,
);
const UPDATED_AT = "2026-12-12T08:30:00.000Z";
const TEAMS_ADD_URL = "https://teams.microsoft.com/l/app/traycer";

function uuid(prefix: string, index: number): string {
  return `${prefix}-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function serverIdFor(index: number): string {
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

interface SummaryVariant {
  readonly tools: ToolsVariant | null;
  readonly events: EventsVariant | null;
  readonly teamsLink: boolean;
}

// Read from the schemas, so a status added later joins the sweep.
const TOOLS_STATUSES = environmentConnectorSummarySchema.options[0].shape.tools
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

const ACCEPTED = SUMMARY_VARIANTS.filter(
  (variant) =>
    environmentConnectorSummarySchema.safeParse(
      summaryCandidate("slack", 0, variant),
    ).success,
);

function summariesFor(variant: SummaryVariant): EnvironmentConnectorSummary[] {
  return ENTRIES.flatMap((entry, index) => {
    const offered =
      connectorCatalogueProvider(entry.id) === null
        ? { ...variant, events: null }
        : variant;
    // With neither part offered a service has no row in the read.
    if (offered.tools === null && offered.events === null) return [];
    return [
      environmentConnectorSummarySchema.parse(
        summaryCandidate(entry.id, index, offered),
      ),
    ];
  });
}

/** How many services the page has a row for. */
function servicesDrawn(server: ServerState, variant: SummaryVariant): number {
  const serviceOnly = variant.events === null ? 0 : SERVICE_ONLY.length;
  if (server.signIn !== null || variant.tools !== null)
    return CATALOGUE.length + serviceOnly;
  return variant.events === null ? 0 : WITH_BOTS.length + serviceOnly;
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

interface ServerState {
  readonly name: string;
  readonly signIn: SignIn | null;
  /** Named by the person, as "work-linear", not by the catalogue. */
  readonly handNamed: boolean;
  /** A server without an item is switched off, or was never switched on. */
  readonly item: boolean;
}

const SERVER_STATES: readonly ServerState[] = [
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

function declarationsFor(
  state: ServerState,
): EnvironmentMcpServerDeclaration[] {
  if (state.signIn === null) return [];
  return CATALOGUE.map((entry, index) => {
    const name = serverName(entry.id, state.handNamed);
    return serverDeclaration(
      serverIdFor(index),
      name,
      entry.url,
      state.item
        ? { key: name, revision: 1, toolToggles: {}, offFor: [] }
        : null,
    );
  });
}

function describeState(variant: SummaryVariant, server: ServerState): string {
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

function readRows(state: string): Reading {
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
      line: `${rules.join(" + ")}: ${service} under ${heading}: [${buttons.join(", ")}] when ${state}`,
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
interface Excepted {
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
function isPartly(variant: SummaryVariant, server: ServerState): boolean {
  const connection = connectorServiceConnection(
    environmentConnectorSummarySchema.parse(
      summaryCandidate("slack", 0, variant),
    ),
  );
  if (connection !== "not_connected") return connection === "partly_connected";
  // A sign-in the server list holds and the read doesn't show yet.
  return server.item && (server.signIn?.signedIn ?? false);
}

/** Sorts a page's broken rows into the excepted ones and the rest. */
function judge(
  reading: Reading,
  server: ServerState,
  read: ServiceRead,
  excepted: { unnamed: number; handNamed: number },
): string[] {
  const broken: string[] = [];
  for (const row of reading.broken) {
    const exception = EXCEPTIONS.find(
      (candidate) =>
        row.listedServer &&
        row.rules.every((rule) => candidate.rules.includes(rule)) &&
        candidate.covers(row, server, read),
    );
    if (exception === undefined) broken.push(row.line);
    else excepted[exception.counted] += 1;
  }
  return broken;
}

/**
 * The excepted rows of each server state that has any: in each half of the
 * answered read, with and without `teamsAddUrl`, and in the failed read.
 */
const EXCEPTED: Partial<
  Record<
    string,
    {
      readonly unnamed: { readonly read: number; readonly failed: number };
      readonly handNamed: number;
    }
  >
> = {
  "OAuth connected, hand-named, with an item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 48,
  },
  "OAuth connected, hand-named, no item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 30,
  },
  "OAuth started, hand-named, with an item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 24,
  },
  "OAuth started, hand-named, no item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 18,
  },
  "stored sign-in no longer valid, catalogue name, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in no longer valid, catalogue name, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in no longer valid, hand-named, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 24,
  },
  "stored sign-in no longer valid, hand-named, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 18,
  },
  "stored sign-in without its relay token, catalogue name, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in without its relay token, catalogue name, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 0,
  },
  "stored sign-in without its relay token, hand-named, with an item": {
    unnamed: { read: 187, failed: 46 },
    handNamed: 24,
  },
  "stored sign-in without its relay token, hand-named, no item": {
    unnamed: { read: 175, failed: 46 },
    handNamed: 18,
  },
  "pasted token, hand-named, with an item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 42,
  },
  "pasted token, hand-named, no item": {
    unnamed: { read: 0, failed: 0 },
    handNamed: 30,
  },
};

const NO_ROWS = {
  unnamed: { read: 0, failed: 0 },
  handNamed: 0,
};

/** The page over `server`'s list, whose services read `services` answers. */
// A page of every catalogue service can take longer to draw on a busy machine
// than the second a query waits by default.
const PAGE_WAIT = { timeout: 10_000 };
const SWEEP_CASE_LIMIT = 90_000;

function mountSweep(server: () => ServerState, services: () => unknown) {
  const harness = mountEnvPage({
    servers: () => declarationsFor(server()),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => {
      const { signIn } = server();
      return {
        servers:
          signIn === null ? [] : declarationsFor(server()).map(signIn.listed),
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
function expectNoBrokenRows(broken: readonly string[]): void {
  expect(broken.slice(0, 10), `${broken.length} rows break a rule`).toEqual([]);
}

function failServicesRead(harness: TeamPageHarness): void {
  harness.cloudResponses.set(SERVICES_READ, () => ({
    status: 500,
    text: "{}",
  }));
}

describe("connector rows over every service and state", () => {
  // A status the schemas gain but the builder can't shape would drop out unseen.
  it("builds an accepted state for every tools and events status", () => {
    expect(new Set(ACCEPTED.map((accepted) => accepted.tools?.status))).toEqual(
      new Set([undefined, ...TOOLS_STATUSES]),
    );
    expect(
      new Set(ACCEPTED.map((accepted) => accepted.events?.status)),
    ).toEqual(new Set([undefined, ...connectorInstallStatusSchema.options]));
  });

  it("gives a bots part to exactly the entries that have a provider", () => {
    const built = ACCEPTED.flatMap(summariesFor)
      .filter((summary) => summary.events !== null)
      .map((summary) => summary.catalogueId);
    const withProvider = ENTRIES.map((entry) => entry.id).filter((id) =>
      Object.hasOwn(CONNECTOR_CATALOGUE_PROVIDERS, id),
    );
    expect(new Set(built)).toEqual(new Set(withProvider));
  });

  // In halves and with its own limit, so that a busy machine doesn't end a case
  // that is still working.
  it.each(
    SERVER_STATES.flatMap((server) =>
      [false, true].map((teamsLink) => ({
        server,
        teamsLink,
        title: `${server.name}, ${teamsLink ? "with" : "no"} teamsAddUrl`,
      })),
    ),
  )(
    "holds the four rules: $title",
    async ({ server, teamsLink }) => {
      const variants = ACCEPTED.filter(
        (accepted) => accepted.teamsLink === teamsLink,
      );
      let variant = variants[0];
      const harness = mountSweep(
        () => server,
        () => ({ connectors: summariesFor(variant) }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);

      const broken: string[] = [];
      const excepted = { unnamed: 0, handNamed: 0 };
      for (const nextVariant of variants) {
        variant = nextVariant;
        await rereadServices(harness);
        await settled(harness);
        const state = describeState(variant, server);
        const reading = readRows(state);
        expect(reading.services.size, state).toBe(
          servicesDrawn(server, variant),
        );
        const read = {
          named: variant.tools?.named === true,
          partly: isPartly(variant, server),
        };
        broken.push(...judge(reading, server, read, excepted));
      }
      expectNoBrokenRows(broken);
      const expected = EXCEPTED[server.name] ?? NO_ROWS;
      expect(excepted).toEqual({
        unnamed: expected.unnamed.read,
        handNamed: expected.handNamed,
      });
    },
    SWEEP_CASE_LIMIT,
  );

  it.each(SERVER_STATES)(
    "holds the four rules while the services read fails: $name",
    async (server) => {
      const harness = mountSweep(
        () => server,
        () => ({ connectors: [] }),
      );
      failServicesRead(harness);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);
      await settled(harness);

      const state = `services read failed; ${server.name}`;
      const reading = readRows(state);
      // Without the read only the listed servers have rows.
      expect(reading.services.size, state).toBe(
        server.signIn === null ? 0 : CATALOGUE.length,
      );
      const excepted = { unnamed: 0, handNamed: 0 };
      expectNoBrokenRows(judge(reading, server, NO_READ, excepted));
      const expected = EXCEPTED[server.name] ?? NO_ROWS;
      expect(excepted).toEqual({
        unnamed: expected.unnamed.failed,
        handNamed: 0,
      });
    },
  );
});

describe("a listed server the services read doesn't name", () => {
  // Its stored sign-in can't be used and no service stands behind the row, so
  // it offers Connect beside a Disconnect that clears the sign-in at once.
  it("keeps Connect beside a Disconnect that asks nothing, under Available", async () => {
    const declaration = serverDeclaration(
      serverIdFor(1),
      "slack",
      catalogueEntryById("slack").url,
      { key: "slack", revision: 1, toolToggles: {}, offFor: [] },
    );
    const harness = mountEnvPage({
      servers: () => [declaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [
          { ...connectedOAuthAuthnServer(declaration), status: "DISCONNECTED" },
        ],
      }),
      services: () => ({
        connectors: [{ ...slackServiceRow(null, true), tools: null }],
      }),
    });
    const path = `${MCP_SERVERS_PATH}/${declaration.serverId}/disconnect`;
    harness.cloudResponses.set(`POST ${path}`, () => ({
      status: 200,
      text: JSON.stringify({ server: startedOAuthAuthnServer(declaration) }),
    }));
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);
    await settled(harness);

    const rows = itemsNamed("Slack").filter((row) =>
      rowActions(row).includes("Connect"),
    );
    expect(rows).toHaveLength(1);
    expect(headingOver(rows[0]).startsWith("Available")).toBe(true);
    expect(rowActions(rows[0])).toEqual([
      "Connect",
      "Disconnect",
      "Remove Slack",
    ]);

    const start = harness.cloudRequests.length;
    fireEvent.click(
      within(rows[0]).getByRole("button", { name: "Disconnect" }),
    );
    await settled(harness);

    expect(authnWritesSince(harness, start)).toEqual([
      { method: "POST", path, body: {} },
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a row the services read can't confirm", () => {
  const slack = serverDeclaration(
    serverIdFor(1),
    "slack",
    catalogueEntryById("slack").url,
    { key: "slack", revision: 1, toolToggles: {}, offFor: [] },
  );

  function expectStanding(
    row: HTMLElement,
    heading: string,
    buttons: readonly string[],
  ): void {
    expect(headingOver(row).startsWith(heading), headingOver(row)).toBe(true);
    expect(rowActions(row)).toEqual(buttons);
    for (const name of buttons)
      expect(within(row).getByRole("button", { name })).toHaveProperty(
        "disabled",
        true,
      );
  }

  it.each([
    {
      signIn: "signed in",
      listed: connectedOAuthAuthnServer,
      heading: "Connected",
      buttons: ["Disconnect"],
    },
    {
      signIn: "not signed in, nothing stored",
      listed: startedOAuthAuthnServer,
      heading: "Available",
      buttons: ["Connect"],
    },
    // A sign-in stored and not usable: Connect beside the small Disconnect that
    // clears it. An exception to "Disconnect under Available" and "Connect
    // beside Disconnect", since no service stands behind the row for them to
    // judge it by.
    {
      signIn: "stored but not usable",
      listed: (declaration: EnvironmentMcpServerDeclaration) => ({
        ...connectedOAuthAuthnServer(declaration),
        status: "DISCONNECTED",
      }),
      heading: "Available",
      buttons: ["Connect", "Disconnect"],
    },
  ])(
    "stands under $heading with held $buttons while the services read fails: $signIn",
    async ({ listed, heading, buttons }) => {
      const harness = mountEnvPage({
        servers: () => [slack],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({ servers: [listed(slack)] }),
        services: () => ({ connectors: [] }),
      });
      harness.queryClient.setQueryDefaults(
        connectorServicesEnvironmentKey("env-a"),
        { retryDelay: 0 },
      );
      failServicesRead(harness);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);
      await settled(harness);

      expectStanding(requireSingleItem("Slack"), heading, buttons);
    },
  );

  it("stands by the server list while the two reads disagree", async () => {
    const harness = mountEnvPage({
      servers: () => [slack],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [connectedOAuthAuthnServer(slack)] }),
      // The read names no tools server although the list holds one.
      services: () => ({ connectors: [slackServiceRow(null, false)] }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("region", { name: "Connectors" }, PAGE_WAIT);
    await settled(harness);

    const listed = itemsNamed("Slack").filter((row) =>
      rowActions(row).includes("Disconnect"),
    );
    expect(listed).toHaveLength(1);
    expectStanding(listed[0], "Connected", ["Disconnect"]);
  });
});

describe("GitHub's row, outside the sweep", () => {
  // GitHub's row holds several accounts, each with its own actions. An account
  // that is off offers the Connect that repairs it beside the Disconnect that
  // removes it, and with no account connected the row stands under Available.
  it("keeps Connect beside an account's Disconnect under Available", async () => {
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({
        connectors: [
          githubRow(
            [
              githubAccount(1, {
                status: "disconnected",
                statusReason: "github_reproving",
              }),
            ],
            true,
          ),
        ],
      }),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Disconnect octo-1" });

    const row = requireSingleItem("GitHub");
    expect(headingOver(row)).toBe("Available 1");
    expect(rowActions(row)).toEqual([
      "Connect",
      "Connect",
      "Disconnect octo-1",
    ]);
  });
});
