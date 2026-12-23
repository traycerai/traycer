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
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorInstallStatusSchema,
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
  return ENTRIES.map((entry, index) =>
    environmentConnectorSummarySchema.parse(
      summaryCandidate(entry.id, index, variant),
    ),
  );
}

type ListedServer = (declaration: EnvironmentMcpServerDeclaration) => object;

interface ServerState {
  readonly name: string;
  readonly switchedOn: boolean;
  /** OAuth is stored for the server, and it is not signed in with it. */
  readonly unusableSignIn: boolean;
  /**
   * Rows the sweep excepts: in each half of the answered read, with and without
   * `teamsAddUrl`, and in the failed read.
   */
  readonly excepted: { readonly read: number; readonly failed: number };
  readonly listed: ListedServer | null;
}

const SERVER_STATES: readonly ServerState[] = [
  {
    name: "no server",
    switchedOn: true,
    unusableSignIn: false,
    excepted: { read: 0, failed: 0 },
    listed: null,
  },
  {
    name: "OAuth connected",
    switchedOn: true,
    unusableSignIn: false,
    excepted: { read: 0, failed: 0 },
    listed: connectedOAuthAuthnServer,
  },
  {
    name: "OAuth started",
    switchedOn: true,
    unusableSignIn: false,
    excepted: { read: 0, failed: 0 },
    listed: startedOAuthAuthnServer,
  },
  {
    name: "stored sign-in no longer valid",
    switchedOn: true,
    unusableSignIn: true,
    excepted: { read: 113, failed: 46 },
    listed: (declaration) => ({
      ...connectedOAuthAuthnServer(declaration),
      status: "DISCONNECTED",
    }),
  },
  {
    name: "stored sign-in without its relay token",
    switchedOn: true,
    unusableSignIn: true,
    excepted: { read: 113, failed: 46 },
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
    switchedOn: true,
    unusableSignIn: false,
    excepted: { read: 0, failed: 0 },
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
  {
    name: "switched off",
    switchedOn: false,
    unusableSignIn: false,
    excepted: { read: 0, failed: 0 },
    listed: connectedOAuthAuthnServer,
  },
];

function declarationsFor(
  state: ServerState,
): EnvironmentMcpServerDeclaration[] {
  if (state.listed === null) return [];
  return CATALOGUE.map((entry, index) =>
    serverDeclaration(
      serverIdFor(index),
      entry.id,
      entry.url,
      state.switchedOn
        ? { key: entry.id, revision: 1, toolToggles: {}, offFor: [] }
        : null,
    ),
  );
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

const LONGEST_NAME_FIRST = ENTRIES.map((entry) => entry.name).sort(
  (first, second) => second.length - first.length,
);

function serviceOf(row: Element): string {
  const text = row.textContent;
  const name = LONGEST_NAME_FIRST.find((candidate) => text.includes(candidate));
  if (name === undefined) throw new Error(`A row names no service: ${text}`);
  return name;
}

const CONNECT_LABELS = ["Connect", "Add", "Add token"];

interface BrokenRow {
  readonly line: string;
  /** A listed server's own row, not the catalogue's. */
  readonly listedServer: boolean;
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
    if (!buttons.includes("Disconnect")) continue;
    const heading = headingOver(row);
    const underAvailable = heading.startsWith("Available");
    const besideConnect = buttons.some((label) =>
      CONNECT_LABELS.includes(label),
    );
    if (!underAvailable && !besideConnect) continue;
    broken.push({
      line: `${service} under ${heading}: [${buttons.join(", ")}] when ${state}`,
      listedServer,
    });
  }
  return { services, broken };
}

/**
 * The one row the rules can't judge: a listed server with no service behind it,
 * holding a sign-in it can't use. A read that fails names no server at all.
 */
function isExcepted(
  row: BrokenRow,
  server: ServerState,
  named: boolean,
): boolean {
  return row.listedServer && server.unusableSignIn && !named;
}

/** The page over `server`'s list, whose services read `services` answers. */
function mountSweep(server: () => ServerState, services: () => unknown) {
  const harness = mountEnvPage({
    servers: () => declarationsFor(server()),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => {
      const { listed } = server();
      return {
        servers: listed === null ? [] : declarationsFor(server()).map(listed),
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

  // In halves, so that no case comes near the test timeout on a busy machine.
  it.each(
    SERVER_STATES.flatMap((server) =>
      [false, true].map((teamsLink) => ({
        server,
        teamsLink,
        title: `${server.name}, ${teamsLink ? "with" : "no"} teamsAddUrl`,
      })),
    ),
  )(
    "never offers Disconnect under Available, or Connect beside Disconnect: $title",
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
      await screen.findByRole("region", { name: "Connectors" });

      const broken: string[] = [];
      let excepted = 0;
      for (const nextVariant of variants) {
        variant = nextVariant;
        await rereadServices(harness);
        await settled(harness);
        const state = describeState(variant, server);
        const reading = readRows(state);
        // A service-only row is drawn only while events are offered.
        expect(reading.services.size, state).toBe(
          variant.events === null ? CATALOGUE.length : ENTRIES.length,
        );
        for (const row of reading.broken) {
          if (isExcepted(row, server, variant.tools?.named === true))
            excepted += 1;
          else broken.push(row.line);
        }
      }
      expect(broken).toEqual([]);
      expect(excepted).toBe(server.excepted.read);
    },
  );

  it.each(SERVER_STATES)(
    "holds both rules while the services read fails: $name",
    async (server) => {
      const harness = mountSweep(
        () => server,
        () => ({ connectors: [] }),
      );
      failServicesRead(harness);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await screen.findByRole("region", { name: "Connectors" });
      await settled(harness);

      const state = `services read failed; ${server.name}`;
      const reading = readRows(state);
      // Without the read only the listed servers have rows.
      expect(reading.services.size, state).toBe(
        server.listed === null ? 0 : CATALOGUE.length,
      );
      const broken: string[] = [];
      let excepted = 0;
      for (const row of reading.broken) {
        if (isExcepted(row, server, false)) excepted += 1;
        else broken.push(row.line);
      }
      expect(broken).toEqual([]);
      expect(excepted).toBe(server.excepted.failed);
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
    await screen.findByRole("region", { name: "Connectors" });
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
    // clears it. An exception to the two rules, since no service stands behind
    // the row for them to judge it by.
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
      await screen.findByRole("region", { name: "Connectors" });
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
    await screen.findByRole("region", { name: "Connectors" });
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
