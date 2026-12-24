import {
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
import {
  ACCEPTED,
  CATALOGUE,
  ENTRIES,
  SERVER_STATES,
  TOOLS_STATUSES,
  describeState,
  expectNoBrokenRows,
  failServicesRead,
  judge,
  judgeWithReadFailed,
  mountSweep,
  offeredTo,
  readRows,
  renderSweepPage,
  serverIdFor,
  serviceRead,
  summariesFor,
  summaryFor,
  type Excepted,
  type ServerState,
  type SummaryVariant,
} from "./environment-connectors-row-rules-sweep";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CONNECTOR_CATALOGUE_PROVIDERS,
  connectorCatalogueProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import { connectorInstallStatusSchema } from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";

// A row is decided by its own service's summary and server entry, so a page here
// holds different states for different services. No service draws a state that
// is the same for it as another, and the services without a provider share their
// states out between the classes. The full sweep, one state for every service at a
// time, runs nightly in `environment-connectors-row-rules.measure.ts`.

// The two forms of a stored sign-in that can't be used reach the page with the
// same `authType`, `oauthConnected`, `oauthPresent` and `ownCredential`. They
// differ in the stored credential's kind, which decides the server's switch and
// Remove's question, not a row's buttons or heading. One form is drawn.
const CLASSES = SERVER_STATES.filter(
  (server) => server.signIn?.name !== "stored sign-in without its relay token",
);
// A service with no address has no server in the list, so only the class without
// a server applies to it.
const NO_SERVER = CLASSES.filter((server) => server.signIn === null);
const SERVICES = ENTRIES.map((entry, index) => ({
  id: entry.id,
  name: entry.name,
  index,
  hasAddress: CATALOGUE.some((candidate) => candidate.id === entry.id),
}));
type Service = (typeof SERVICES)[number];

/** Neither part offered: the service has no row in the read. */
const ABSENT: SummaryVariant = { tools: null, events: null, teamsLink: false };

function isAbsent(variant: SummaryVariant): boolean {
  return variant.tools === null && variant.events === null;
}

function keyOf(variant: SummaryVariant): string {
  return JSON.stringify(variant);
}

// A service without a provider has no bots part, so accepted states that differ
// only in events are one state for it.
function distinctFor(
  service: Service,
  variants: readonly SummaryVariant[],
): SummaryVariant[] {
  const byKey = new Map(
    variants.map((variant) => {
      const offered = offeredTo(service.id, variant);
      return [keyOf(offered), offered];
    }),
  );
  return [...byKey.values()];
}

const UNLINKED = ACCEPTED.filter((variant) => !variant.teamsLink);
const LINKED = ACCEPTED.filter((variant) => variant.teamsLink);

// The services without a provider share their unlinked states out: the service
// at position `i` among them draws, in the class at position `c`, only its state
// `(i + c) mod K`, of `K`. The page treats these services alike, since none has
// a bots part, so a state and class drawn by several of them is held for all.
// The nightly file draws every state in every class for each.
const ROTATING = SERVICES.filter(
  (service) =>
    service.hasAddress && connectorCatalogueProvider(service.id) === null,
);

function classesOf(service: Service): readonly ServerState[] {
  return service.hasAddress ? CLASSES : NO_SERVER;
}

/** The states a service draws in a class, one a step. */
function cellsOf(service: Service, server: ServerState): SummaryVariant[] {
  const classes = classesOf(service);
  const position = classes.indexOf(server);
  if (position === -1) return [];
  // `teamsAddUrl` adds "Add to a team" and changes no other button. No rule but
  // the fourth reads it, and one more action can only satisfy that one. So each
  // linked state is drawn once, in one class.
  const linked = distinctFor(service, LINKED).filter(
    (variant) => !isAbsent(variant),
  );
  const unlinked = distinctFor(service, UNLINKED);
  const rotation = ROTATING.indexOf(service);
  return [
    ...(rotation === -1
      ? unlinked
      : [unlinked[(rotation + position) % unlinked.length]]),
    ...linked.filter((_variant, at) => at % classes.length === position),
  ];
}

interface Step {
  /** The state each service holds; a service past its last one is absent. */
  readonly cells: ReadonlyMap<string, SummaryVariant>;
  /** The services whose server is in the list. */
  readonly listed: ReadonlySet<string>;
}

function stepsOf(server: ServerState): Step[] {
  const schedule = SERVICES.map((service) => ({
    service,
    cells: cellsOf(service, server),
  }));
  const length = Math.max(...schedule.map(({ cells }) => cells.length));
  return Array.from({ length }, (_unused, step) => {
    const drawn = schedule.filter(({ cells }) => step < cells.length);
    return {
      cells: new Map(
        drawn.map(({ service, cells }) => [service.id, cells[step]]),
      ),
      // A service that has drawn all its states leaves the server list, so its
      // row isn't drawn again.
      listed: new Set(
        server.signIn === null
          ? []
          : drawn
              .filter(({ service }) => service.hasAddress)
              .map(({ service }) => service.id),
      ),
    };
  });
}

/** The names of the services a step has a row for. */
function namesDrawn(step: Step): Set<string> {
  return new Set(
    SERVICES.filter((service) => {
      if (step.listed.has(service.id)) return true;
      const cell = step.cells.get(service.id) ?? ABSENT;
      // A service with no address has a row only for its bots part.
      return service.hasAddress
        ? cell.tools !== null || cell.events !== null
        : cell.events !== null;
    }).map((service) => service.name),
  );
}

/**
 * The excepted rows of each class that has any, over its steps and in its failed
 * read. In all: 67 unnamed and 246 hand-named over the steps, and 184 unnamed
 * while the read fails.
 */
const EXCEPTED: Partial<
  Record<string, { readonly read: Excepted; readonly failed: Excepted }>
> = {
  "OAuth connected, hand-named, with an item": {
    read: { unnamed: 0, handNamed: 48 },
    failed: { unnamed: 0, handNamed: 0 },
  },
  "OAuth connected, hand-named, no item": {
    read: { unnamed: 0, handNamed: 30 },
    failed: { unnamed: 0, handNamed: 0 },
  },
  "OAuth started, hand-named, with an item": {
    read: { unnamed: 0, handNamed: 30 },
    failed: { unnamed: 0, handNamed: 0 },
  },
  "OAuth started, hand-named, no item": {
    read: { unnamed: 0, handNamed: 24 },
    failed: { unnamed: 0, handNamed: 0 },
  },
  "stored sign-in no longer valid, catalogue name, with an item": {
    read: { unnamed: 23, handNamed: 0 },
    failed: { unnamed: 46, handNamed: 0 },
  },
  "stored sign-in no longer valid, catalogue name, no item": {
    read: { unnamed: 10, handNamed: 0 },
    failed: { unnamed: 46, handNamed: 0 },
  },
  "stored sign-in no longer valid, hand-named, with an item": {
    read: { unnamed: 23, handNamed: 24 },
    failed: { unnamed: 46, handNamed: 0 },
  },
  "stored sign-in no longer valid, hand-named, no item": {
    read: { unnamed: 11, handNamed: 18 },
    failed: { unnamed: 46, handNamed: 0 },
  },
  "pasted token, hand-named, with an item": {
    read: { unnamed: 0, handNamed: 42 },
    failed: { unnamed: 0, handNamed: 0 },
  },
  "pasted token, hand-named, no item": {
    read: { unnamed: 0, handNamed: 30 },
    failed: { unnamed: 0, handNamed: 0 },
  },
};

const NO_ROWS = {
  read: { unnamed: 0, handNamed: 0 },
  failed: { unnamed: 0, handNamed: 0 },
};

function kindOf(server: ServerState): string {
  return server.signIn?.name ?? "no server";
}

function exceptedByClass(
  servers: readonly ServerState[],
  half: "read" | "failed",
): Record<string, Excepted> {
  return Object.fromEntries(
    servers.map((server) => [
      server.name,
      (EXCEPTED[server.name] ?? NO_ROWS)[half],
    ]),
  );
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

  it("draws every state each service needs", () => {
    const drawn = new Set<string>();
    for (const server of CLASSES)
      for (const step of stepsOf(server))
        for (const [id, cell] of step.cells) {
          // A linked state counts wherever it is drawn, the rest class by class.
          drawn.add(
            cell.teamsLink
              ? `${id} ${keyOf(cell)}`
              : `${id} ${server.name} ${keyOf(cell)}`,
          );
        }
    const needed = new Set<string>();
    for (const service of SERVICES) {
      const own = [
        ...new Set(
          UNLINKED.map((variant) => keyOf(offeredTo(service.id, variant))),
        ),
      ];
      const rotation = ROTATING.indexOf(service);
      for (const [position, server] of classesOf(service).entries())
        for (const key of rotation === -1
          ? own
          : [own[(rotation + position) % own.length]])
          needed.add(`${service.id} ${server.name} ${key}`);
      for (const variant of LINKED) {
        const offered = offeredTo(service.id, variant);
        if (!isAbsent(offered)) needed.add(`${service.id} ${keyOf(offered)}`);
      }
    }
    expect([...needed].filter((cell) => !drawn.has(cell))).toEqual([]);
    expect([...drawn].filter((cell) => !needed.has(cell))).toEqual([]);
  });

  it("spreads the states of the services without a provider over the classes", () => {
    const drawn = CLASSES.flatMap((server) =>
      stepsOf(server).flatMap((step) =>
        ROTATING.flatMap((service) => {
          const cell = step.cells.get(service.id);
          return cell === undefined || cell.teamsLink
            ? []
            : [{ id: service.id, cls: server.name, state: keyOf(cell) }];
        }),
      ),
    );
    const statesOf = (service: Service) =>
      new Set(UNLINKED.map((variant) => keyOf(offeredTo(service.id, variant))));
    const states = new Set(
      ROTATING.flatMap((service) => [...statesOf(service)]),
    );

    const drawnByUnderThree = CLASSES.flatMap((server) =>
      [...states]
        .filter((state) => {
          const by = drawn.filter(
            (cell) => cell.cls === server.name && cell.state === state,
          );
          return new Set(by.map((cell) => cell.id)).size < 3;
        })
        .map((state) => `${server.name}: ${state}`),
    );
    expect(drawnByUnderThree).toEqual([]);

    for (const service of ROTATING) {
      const own = drawn.filter((cell) => cell.id === service.id);
      expect(new Set(own.map((cell) => cell.cls)), service.id).toEqual(
        new Set(CLASSES.map((server) => server.name)),
      );
      expect(new Set(own.map((cell) => cell.state)), service.id).toEqual(
        statesOf(service),
      );
    }
  });

  // The classes of one kind of sign-in share a page: the test support unmounts
  // it after every case, and mounting costs far more than changing its class.
  it.each(
    [...Map.groupBy(CLASSES, kindOf)].map(
      ([kind, servers]) => [kind, servers] as const,
    ),
  )("holds the four rules: %s", async (_kind, servers) => {
    let server = servers[0];
    let step = stepsOf(server)[0];
    const summaryOf = (service: Service) =>
      summaryFor(
        service.id,
        service.index,
        step.cells.get(service.id) ?? ABSENT,
      );
    const harness = mountSweep(
      () => server,
      () => ({
        connectors: SERVICES.flatMap((service) => summaryOf(service) ?? []),
      }),
      (id) => step.listed.has(id),
    );
    renderSweepPage(harness);
    await screen.findByRole("region", { name: "Connectors" });

    const byName = new Map(SERVICES.map((service) => [service.name, service]));
    const serviceNamed = (name: string): Service => {
      const found = byName.get(name);
      if (found === undefined) throw new Error(`No service is named ${name}.`);
      return found;
    };
    const broken: string[] = [];
    const counted: Record<string, Excepted> = {};
    for (const nextServer of servers) {
      server = nextServer;
      const excepted = { unnamed: 0, handNamed: 0 };
      for (const [at, nextStep] of stepsOf(server).entries()) {
        // A class's first step has a server list of its own.
        const listChanged =
          at === 0 || nextStep.listed.size !== step.listed.size;
        step = nextStep;
        if (listChanged)
          await act(() => harness.queryClient.invalidateQueries());
        else await rereadServices(harness);
        await settled(harness);
        const stateOf = (name: string) =>
          describeState(
            step.cells.get(serviceNamed(name).id) ?? ABSENT,
            server,
          );
        const reading = readRows(stateOf);
        expect(reading.services, server.name).toEqual(namesDrawn(step));
        broken.push(
          ...judge(
            reading,
            server,
            (name) => serviceRead(summaryOf(serviceNamed(name)), server),
            excepted,
          ),
        );
      }
      counted[server.name] = excepted;
    }
    expectNoBrokenRows(broken);
    expect(counted).toEqual(exceptedByClass(servers, "read"));
  });

  it("holds the four rules in every class while the services read fails", async () => {
    let server = CLASSES[0];
    const harness = mountSweep(
      () => server,
      () => ({ connectors: [] }),
      () => true,
    );
    failServicesRead(harness);
    renderSweepPage(harness);
    await screen.findByRole("region", { name: "Connectors" });

    const counted: Record<string, Excepted> = {};
    for (const nextServer of CLASSES) {
      server = nextServer;
      await act(() => harness.queryClient.invalidateQueries());
      counted[server.name] = await judgeWithReadFailed(harness, server);
    }
    expect(counted).toEqual(exceptedByClass(CLASSES, "failed"));
  });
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
