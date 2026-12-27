import {
  connectedOAuthAuthnServer,
  mountEnvPage,
  rereadServices,
  serverDeclaration,
  settled,
  catalogueEntryById,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  ACCEPTED,
  CATALOGUE,
  ENTRIES,
  GITHUB_NAME,
  GITHUB_STATES,
  SERVER_STATES,
  TOOLS_STATUSES,
  describeState,
  expectNoBrokenRows,
  expectRulesWithReadFailed,
  failServicesRead,
  githubSummary,
  mountSweep,
  offeredTo,
  readRows,
  renderSweepPage,
  serverIdFor,
  summariesFor,
  summaryFor,
  type GithubState,
  type ServerState,
  type SummaryVariant,
} from "./environment-connectors-row-rules-sweep";
import {
  connectorsNamed,
  connectorNamed,
  isTile,
  offeredBy,
  standingOf,
} from "./connector-list-test-support";
import { CONNECTOR_SERVICES_PATH } from "./environment-connectors-support";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { menus } from "./environment-connectors-flat-menus";
import {
  CONNECTOR_CATALOGUE_PROVIDERS,
  connectorCatalogueProvider,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  GITHUB_ACCOUNT_STATUS_REASONS,
  connectorInstallStatusSchema,
  githubStandsConnected,
} from "@traycer/protocol/environment/connector-installs";
import { githubAccountView } from "@traycer/protocol/environment/github-account-view";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";

vi.mock("@/components/ui/dropdown-menu", async (importOriginal) => {
  const { withFlatMenus } = await import("./environment-connectors-flat-menus");
  return withFlatMenus(await importOriginal());
});

// A row is decided by its own service's summary and server entry, so a page here
// holds different states for different services. No service draws a state that
// is the same for it as another, and the services the page treats alike share
// their states out between the classes. GitHub walks its own states once along
// the first steps. The full sweep, one state for every catalogue service at a
// time and every pair of GitHub accounts, runs nightly in
// `environment-connectors-row-rules.measure.ts`.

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

// Of these services the page reads only two things to decide a row: the entry's
// connector provider and its `signIn`; Square it names by its id. Those with no
// provider, a sign-in in the browser and not Square's id are alike to it, so they
// share their unlinked states out: the one at position `i` among them draws, in
// the class at position `c`, only its state `(i + c) mod K`, of `K`, and a state
// and class drawn by several of them is held for all. The nightly file draws
// every state in every class for each.
const ALIKE = new Set(
  CATALOGUE.filter(
    (entry) =>
      connectorCatalogueProvider(entry.id) === null &&
      entry.signIn !== "none" &&
      entry.id !== "square",
  ).map((entry) => entry.id),
);
const ROTATING = SERVICES.filter((service) => ALIKE.has(service.id));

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

// The accounts here differ only in status and reason. A line's look and its
// buttons come from `githubAccountView`, and GitHub's heading from whether an
// account is connected or off. So two pairs with the same two kinds of line, in
// either order, can't differ. Each status with each reason is still drawn alone.
function lineKind(
  account: GithubState["accounts"][number],
  state: GithubState,
): string {
  const { tone, action, giveUp } = githubAccountView(account, state, null);
  return JSON.stringify([
    tone,
    action?.kind ?? null,
    giveUp,
    githubStandsConnected([account]),
  ]);
}

function combinationOf(state: GithubState): string {
  return state.accounts
    .map((account) => lineKind(account, state))
    .sort()
    .join(" + ");
}

/** No account, each account alone, and the first pair of each combination. */
const DRAWN_GITHUB_STATES = GITHUB_STATES.filter(
  (state, at) =>
    state.accounts.length < 2 ||
    GITHUB_STATES.findIndex(
      (other) => combinationOf(other) === combinationOf(state),
    ) === at,
);
const NO_ACCOUNT = GITHUB_STATES[0];

interface Step {
  /** The state each service holds; a service past its last one is absent. */
  readonly cells: ReadonlyMap<string, SummaryVariant>;
  /** The services whose server is in the list. */
  readonly listed: ReadonlySet<string>;
  readonly github: GithubState;
}

/** How many steps a class takes: the most states any service draws in it. */
function lengthOf(server: ServerState): number {
  return Math.max(
    ...SERVICES.map((service) => cellsOf(service, server).length),
  );
}

function stepsOf(server: ServerState): Step[] {
  const schedule = SERVICES.map((service) => ({
    service,
    cells: cellsOf(service, server),
  }));
  const length = lengthOf(server);
  // GitHub's states run on from one class to the next.
  const before = CLASSES.slice(0, CLASSES.indexOf(server)).reduce(
    (steps, earlier) => steps + lengthOf(earlier),
    0,
  );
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
      github: DRAWN_GITHUB_STATES.at(before + step) ?? NO_ACCOUNT,
    };
  });
}

/** The names of the services a step has a row for. */
function namesDrawn(step: Step): Set<string> {
  return new Set([
    GITHUB_NAME,
    ...SERVICES.filter((service) => {
      if (step.listed.has(service.id)) return true;
      const cell = step.cells.get(service.id) ?? ABSENT;
      // One that takes only the apps on its own list has no tile to connect it.
      if (
        !connectorOffered(service.id) &&
        cell.tools?.status === "disconnected"
      )
        return false;
      // A service with no address has a row only for its bots part.
      return service.hasAddress
        ? cell.tools !== null || cell.events !== null
        : cell.events !== null;
    }).map((service) => service.name),
  ]);
}

function kindOf(server: ServerState): string {
  return server.signIn?.name ?? "no server";
}

describe("connector rows over every service and state", () => {
  beforeEach(() => {
    menus.flat = true;
  });
  afterEach(() => {
    menus.flat = false;
  });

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

  it("draws each GitHub account alone and each combination of two lines", () => {
    const drawn = CLASSES.flatMap((server) =>
      stepsOf(server).map((step) => step.github),
    );
    // Each once: after them the row stays without an account.
    const withAccounts = drawn.filter((state) => state.accounts.length > 0);
    expect(new Set(withAccounts).size).toBe(withAccounts.length);
    const namesUnderTwo = (states: readonly GithubState[]) =>
      new Set(
        states
          .filter((state) => state.accounts.length < 2)
          .map((state) => state.name),
      );
    expect(namesUnderTwo(drawn)).toEqual(namesUnderTwo(GITHUB_STATES));
    expect(new Set(drawn.map(combinationOf))).toEqual(
      new Set(GITHUB_STATES.map(combinationOf)),
    );
    // A status or reason no account state could be built with would drop out.
    const accounts = drawn.flatMap((state) => state.accounts);
    expect(new Set(accounts.map((account) => account.status))).toEqual(
      new Set(connectorInstallStatusSchema.options),
    );
    expect(new Set(accounts.map((account) => account.statusReason))).toEqual(
      new Set([null, ...GITHUB_ACCOUNT_STATUS_REASONS]),
    );
  });

  it("spreads the states of the services the page treats alike over the classes", () => {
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
        connectors: [
          ...SERVICES.flatMap((service) => summaryOf(service) ?? []),
          githubSummary(step.github),
        ],
      }),
      (id) => step.listed.has(id),
    );
    renderSweepPage(harness);
    await screen.findByRole("region", { name: "Connectors" });

    const byName = new Map(SERVICES.map((service) => [service.name, service]));
    const stateOf = (name: string): string => {
      if (name === GITHUB_NAME)
        return `GitHub ${step.github.name}; ${server.name}`;
      const service = byName.get(name);
      if (service === undefined)
        throw new Error(`No service is named ${name}.`);
      return describeState(step.cells.get(service.id) ?? ABSENT, server);
    };
    const broken: string[] = [];
    let disconnects = 0;
    for (const nextServer of servers) {
      server = nextServer;
      for (const [at, nextStep] of stepsOf(server).entries()) {
        // A class's first step has a server list of its own.
        const listChanged =
          at === 0 || nextStep.listed.size !== step.listed.size;
        step = nextStep;
        if (listChanged)
          await act(() => harness.queryClient.invalidateQueries());
        else await rereadServices(harness);
        await settled(harness);
        const reading = readRows(stateOf);
        expect(reading.services, server.name).toEqual(namesDrawn(step));
        const { accounts } = step.github;
        const folded =
          accounts.length === 1 &&
          accounts[0].status === "connected" &&
          githubAccountView(accounts[0], step.github, null).tone === "done";
        expect(reading.accountLines, stateOf(GITHUB_NAME)).toBe(
          folded ? 0 : accounts.length,
        );
        disconnects += reading.disconnects;
        broken.push(...reading.broken);
      }
    }
    // Every class of sign-in has a bot or a server that can be disconnected.
    expect(disconnects).toBeGreaterThan(0);
    expectNoBrokenRows(broken);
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

    for (const nextServer of CLASSES) {
      server = nextServer;
      await act(() => harness.queryClient.invalidateQueries());
      await expectRulesWithReadFailed(harness, server);
    }
  });
});

describe("a listed server the services read doesn't name", () => {
  // Its stored sign-in can't be used, so there is nothing to disconnect.
  it("offers Connect and Remove, without Disconnect, while not logged in", async () => {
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
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("region", { name: "Connectors" });
    await settled(harness);

    const rows = connectorsNamed("Slack").filter((row) =>
      offeredBy(row).includes("Connect"),
    );
    expect(rows).toHaveLength(1);
    expect(standingOf(rows[0])).toMatch(/^Not logged in/u);
    expect(offeredBy(rows[0])).toEqual([
      "Connect",
      "Edit",
      "Tools",
      "Turn off",
      "Remove",
    ]);
  });
});

describe("a row the services read can't confirm", () => {
  const slack = serverDeclaration(
    serverIdFor(1),
    "slack",
    catalogueEntryById("slack").url,
    { key: "slack", revision: 1, toolToggles: {}, offFor: [] },
  );

  function expectUnsure(row: HTMLElement): void {
    expect(isTile(row)).toBe(false);
    expect(standingOf(row)).toBe(new URL(slack.url ?? "").host);
    expect(offeredBy(row)).toEqual(["Tools"]);
  }

  it.each([
    {
      signIn: "signed in",
      listed: connectedOAuthAuthnServer,
    },
    {
      signIn: "not signed in, nothing stored",
      listed: startedOAuthAuthnServer,
    },
    {
      signIn: "stored but not usable",
      listed: (declaration: EnvironmentMcpServerDeclaration) => ({
        ...connectedOAuthAuthnServer(declaration),
        status: "DISCONNECTED",
      }),
    },
  ])(
    "offers only Tools while the services read fails: $signIn",
    async ({ listed }) => {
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

      expectUnsure(connectorNamed("Slack"));
    },
  );

  // A second reader under the list would ask again each time the list shows.
  it("asks for the services twice where that fails, and shows the list", async () => {
    const harness = mountEnvPage({
      servers: () => [slack],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [connectedOAuthAuthnServer(slack)] }),
      services: () => ({ connectors: [] }),
    });
    harness.queryClient.setQueryDefaults(
      connectorServicesEnvironmentKey("env-a"),
      { retryDelay: 0 },
    );
    let reads = 0;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      reads += 1;
      return { status: 500, text: "{}" };
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("region", { name: "Connectors" });
    await settled(harness);

    expect(screen.queryByRole("region", { name: "Connectors" })).not.toBeNull();
    expect(reads).toBe(2);
  });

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

    // Slack's own tile can stand beside its server's row, and takes no press.
    const [row, ...others] = connectorsNamed("Slack").filter(
      (item) => !isTile(item),
    );
    expect(others).toEqual([]);
    expectUnsure(row);
    expect(connectorsNamed("Slack").filter(isTile).flatMap(offeredBy)).toEqual(
      [],
    );
  });
});
