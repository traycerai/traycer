import { createElement } from "react";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type {
  GithubConnectorAccount,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { deliverConnectorReturn } from "@/components/settings/environment/connector-return-broker";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_SELECTION_VERSION,
  MCP_SERVERS_PATH,
  githubAccount,
  githubRow,
  releasedGithubRow,
} from "./environment-connectors-support";
import {
  mountConnectorReturns,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import { choose, isTile, menuOf } from "./connector-list-test-support";

// environment-mcp-servers-test-support mocks the spinner with this marker.
export const SPINNER = '[data-testid="muted-agent-spinner"]';

/** The buttons of `scope` that show the pending spinner. */
export function spinningButtons(scope: HTMLElement): HTMLElement[] {
  return within(scope)
    .getAllByRole("button")
    .filter((button) => button.querySelector(SPINNER) !== null);
}

/** The muted spinners of `scope`, whether or not a button holds them. */
export function spinners(scope: HTMLElement): Element[] {
  return [...scope.querySelectorAll(SPINNER)];
}

/** One account GitHub has not connected yet: a request waiting for an owner. */
export const WAITING_ACCOUNT = githubAccount(1, {
  status: "awaiting_approval",
  statusReason: "github_install_requested",
});
/** One account a GitHub owner approved, not yet connected here. */
export const APPROVED_ACCOUNT = githubAccount(1, {
  status: "awaiting_approval",
  statusReason: "github_install_approved",
});
/** One account that was connected and is not now. */
export const DISCONNECTED_ACCOUNT = githubAccount(1, {
  status: "disconnected",
  statusReason: "github_reproving",
});

export const MOVED_SELECTION_VERSION = "6".repeat(64);
/** A connection that failed because something changed under it. */
export const CHANGED_WHILE_CONNECTING_LINE =
  "The connector changed while you were connecting";
export const OTHER_USER_LINE = "Different GitHub user";
export const WAITING_LINE = "Waiting for GitHub"; // S11
/** The line of a Connect view; the list's rows say more. */
export const FAILED_LINE = "Couldn't connect";
/** A list row's line for a refusal it has no words for. */
export const UNKNOWN_FAILURE_LINE = "Something went wrong in Traycer";
export const CHANGED_LINE = "The GitHub connection changed. Try again."; // revision_conflict, on connect too
export const UPDATE_LINE = "Update Traycer to connect GitHub";
export const DENIED_LINE = "You cancelled in GitHub";
export const EXPIRED_LINE = "GitHub request expired";
export const CONNECT_ANOTHER = "Connect another account"; // S8
export const ATTEMPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const VERIFIER_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
export const verifierShape: unknown = expect.stringMatching(VERIFIER_SHAPE);
export const RECEIPT = "E".repeat(43);
export const NEXT_PHASE_ID = "44444444-4444-4444-8444-444444444444";
export const PROVIDERS_WITHOUT_GITHUB = [
  "slack",
  "discord",
  "linear",
  "gitlab",
  "jira",
  "pagerduty",
  "teams",
  "sentry",
  "mcp",
];

/** What the fake GitHub routes answer; each test moves these as the server would. */
export interface World {
  accounts: GithubConnectorAccount[];
  personLinked: boolean;
  /** The selection version the combined read shows. */
  selectionVersion: string;
  /** The combined read answers the released shape, with no `github` member. */
  released: boolean;
  servers: unknown[];
  /** The environment's hosts. */
  hosts: (typeof reachableHost)[];
  /** The MCP-capable providers the viewing host lists. */
  providers: readonly ProviderId[];
  /** A configuration item write answers once this settles. */
  holdPut: Promise<void>;
}

export function json(
  status: number,
  body: unknown,
): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

export function newWorld(accounts: GithubConnectorAccount[]): World {
  return {
    accounts,
    personLinked: false,
    selectionVersion: GITHUB_SELECTION_VERSION,
    released: false,
    servers: [],
    hosts: [reachableHost],
    providers: ["codex"],
    holdPut: Promise.resolve(),
  };
}

/** The GitHub row the combined read shows for the world right now. */
export function rowOf(world: World): GithubConnectorSummary {
  const row = githubRow(world.accounts, world.personLinked);
  return {
    ...row,
    github: { ...row.github, selectionVersion: world.selectionVersion },
  };
}

export function requestsTo(
  harness: TeamPageHarness,
  method: "GET" | "POST" | "DELETE",
  path: string,
): EnvironmentTransportRequest[] {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === method && new URL(request.url).pathname === path,
  );
}

export function servicesReads(harness: TeamPageHarness): number {
  return requestsTo(harness, "GET", CONNECTOR_SERVICES_PATH).length;
}

/**
 * The one cache entry of env-a's connector-services read. The full key also carries the
 * viewer, instance, generation and authorization epoch, so a prefix match that finds
 * exactly one entry is how a changed epoch shows up as a second one.
 */
export function environmentARead(harness: TeamPageHarness) {
  const reads = harness.queryClient.getQueryCache().findAll({
    queryKey: connectorServicesEnvironmentKey("env-a"),
    // Teams' own read, and what Slack's row adds, lie under the same key.
    predicate: ({ queryKey }) =>
      !queryKey.includes("teams-connection") && queryKey.at(-1) !== "slack",
  });
  expect(reads).toHaveLength(1);
  return reads[0];
}

/** Waits until the unobserved env-a read ended as denied, the state a remount must not trust. */
export async function deniedUnobservedRead(
  harness: TeamPageHarness,
): Promise<void> {
  await waitFor(() =>
    expect(environmentARead(harness).state.error).toMatchObject({
      kind: "not_readable",
    }),
  );
}

/** Whether GitHub's own "⋯" is there and takes no press for now. */
export function githubHeld(github: HTMLElement): boolean {
  return (
    within(github)
      .queryByRole("button", { name: "More for GitHub" })
      ?.getAttribute("aria-disabled") === "true"
  );
}

/**
 * What GitHub's own "⋯" holds, empty where GitHub has none. A held "⋯" opens
 * nothing, so reading one would pass for an empty one.
 */
export function githubMenu(): string[] {
  const github = screen.queryByText("GitHub", { exact: true })?.closest("li");
  if (!github) return [];
  if (githubHeld(github)) throw new Error("GitHub's menu is held.");
  return menuOf(github);
}

/** Starts another account beside the ones held, or the first from the tile. */
export function pressConnect(github: HTMLElement): void {
  choose(github, isTile(github) ? "Connect" : CONNECT_ANOTHER);
}

/** The other ways on that "Having trouble?" offers a waiting attempt. */
export function troubleItems(github: HTMLElement): HTMLElement[] {
  fireEvent.keyDown(
    within(github).getByRole("button", { name: "Having trouble?" }),
    { key: "Enter" },
  );
  return screen.getAllByRole("menuitem");
}

export function posts(harness: TeamPageHarness, path: string) {
  return requestsTo(harness, "POST", path);
}

export function carriesGithubCapability(request: EnvironmentTransportRequest) {
  return (request.headers[GITHUB_CAPABILITY_HEADER.name] ?? "").includes(
    GITHUB_CAPABILITY_HEADER.value,
  );
}

export function githubServicesAnswer(
  accounts: readonly GithubConnectorAccount[],
  world: World,
): EnvironmentTransportAnswer {
  const row = githubRow(accounts, world.personLinked);
  return json(200, {
    connectors: [
      {
        ...row,
        github: { ...row.github, selectionVersion: world.selectionVersion },
      },
    ],
  });
}

/** Answers the services read from a server that says whether a start may name an account. */
export function answerWithAccounts(
  harness: TeamPageHarness,
  accounts: readonly GithubConnectorAccount[],
  connectsAccount: boolean,
): void {
  const row = githubRow(accounts, false);
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    json(200, {
      connectors: [
        {
          ...row,
          github: {
            ...row.github,
            ...(connectsAccount && { connectsAccount: true }),
          },
        },
      ],
    }),
  );
}

/** The browser coming back to the app from the trip of `attemptId`. */
export function comeBack(attemptId: string | null | undefined): void {
  if (attemptId === undefined || attemptId === null)
    throw new Error("No attempt was prepared.");
  act(() => {
    deliverConnectorReturn({ attemptId, receipt: RECEIPT });
  });
}

/** The page over a world of GitHub accounts, signed in as `role` of the team. */
export function mountGithub(
  world: World,
  role: "editor" | "viewer",
  declared: readonly EnvironmentMcpServerDeclaration[],
  hostServers: readonly ProviderMcpServer[],
): TeamPageHarness {
  return mountGithubOver(world, {
    source: poolSource(role),
    declared,
    hostServers,
    extra: {},
  });
}

/**
 * The page over `world` with `list` as the environment list the real
 * `ConfigurationSourceBoundary` reads: its seat reads (`.../members`) and its
 * registry read stay the test's to answer, so a source is whatever they make it.
 */
export function mountGithubBoundary(
  world: World,
  list: () => EnvironmentListResponseV11,
): TeamPageHarness {
  return mountGithubOver(world, {
    source: poolSource("editor"),
    declared: [],
    hostServers: [],
    extra: { "environment.list": list },
  });
}

function mountGithubOver(
  world: World,
  setup: {
    readonly source: ConfigurationSource;
    readonly declared: readonly EnvironmentMcpServerDeclaration[];
    readonly hostServers: readonly ProviderMcpServer[];
    /** Host handlers that replace the defaults. */
    readonly extra: MockHandlerMap<HostRpcRegistry>;
  },
): TeamPageHarness {
  const { source, declared, hostServers, extra } = setup;
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(source, {
    ...handlers({
      servers: () => [...declared],
      hostServers,
      providers: world.providers,
    }),
    "environment.host.list": () => ({ hosts: [...world.hosts] }),
    "environment.configuration.items.put": async () => {
      await world.holdPut;
      return { outcome: "saved" as const, revision: 5 };
    },
    ...extra,
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    world.released
      ? json(200, { connectors: [releasedGithubRow()] })
      : githubServicesAnswer(world.accounts, world),
  );
  harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
    json(200, { servers: world.servers }),
  );
  return harness;
}

/** The same page, with the real connect-return runtime mounted over the fake wire. */
export async function mountGithubReturns(
  world: World,
  role: "editor" | "viewer",
  overrides: Partial<ConnectorReturnWireOptions>,
) {
  const harness = mountGithub(world, role, [], []);
  const returns = await mountConnectorReturns(harness, overrides);
  return { harness, ...returns };
}

export function renderPage(harness: TeamPageHarness): void {
  render(createElement(EnvironmentMcpServersPage), {
    wrapper: harness.Wrapper,
  });
}

/** The same page as a focused Connect visit of `catalogueId` in env-a. */
export function renderServiceVisit(
  harness: TeamPageHarness,
  catalogueId: string,
): void {
  render(
    createElement(EnvironmentMcpServersPage, {
      visit: {
        environmentId: "env-a",
        catalogueId,
        claimStart: () => false,
        onReturn: vi.fn<(connected: boolean) => void>(),
        onConnected: vi.fn<(key: string | null) => void>(),
      },
    }),
    { wrapper: harness.Wrapper },
  );
}

export function renderVisit(harness: TeamPageHarness): void {
  renderServiceVisit(harness, "github");
}

/** Answers env-b's connector-services read from `world` and counts its reads. */
export function answerEnvironmentB(
  harness: TeamPageHarness,
  world: World,
): { readonly reads: () => number } {
  let reads = 0;
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-b/connector-services",
    () => {
      reads += 1;
      return githubServicesAnswer([], world);
    },
  );
  return { reads: () => reads };
}

export async function githubItem(): Promise<HTMLElement> {
  return waitFor(() => {
    const item = screen.getByText("GitHub", { exact: true }).closest("li");
    if (!item) throw new Error("Waiting for the GitHub list item.");
    return item;
  });
}

export function accountItem(github: HTMLElement, login: string): HTMLElement {
  const item = within(github)
    .getAllByRole("listitem")
    .find((row) => row.textContent.includes(login));
  if (item === undefined) throw new Error(`No account row for ${login}.`);
  return item;
}
