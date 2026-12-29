import { withRouter } from "@/__tests__/connector-router";
import type { CloudConfigurationTarget } from "@/components/settings/environment/configuration-source-boundary";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { hostQueryKeys } from "@/lib/query-keys";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { ConfigurationSourceBoundary } from "@/components/settings/environment/configuration-source-boundary";
import { requireTeamHostBinding } from "./team-configuration-test-support";
import { requireTeamHostClient } from "./team-configuration-test-support";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createElement, type ReactNode } from "react";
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
import { afterEach, expect, onTestFinished, vi } from "vitest";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type {
  GithubConnectorAccount,
  GithubConnectorSummary,
  GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { useGithubAccountsStore } from "@/stores/settings/github-accounts-store";
import { ThemeProvider } from "@/providers/theme-provider";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import { deliverConnectorReturn } from "@/components/settings/environment/connector-return-broker";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import {
  declaredServer,
  negotiateMethods,
  reachableHost,
} from "./mcp-skills-test-support";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import {
  controlTeamSignIn,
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
import { choose, isTile } from "./connector-list-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import type { GithubListedAccount } from "@traycer/protocol/environment/github-accounts";

// A test's open list and refused Connects must not reach the next one's page.
afterEach(() => {
  useGithubAccountsStore.setState(
    useGithubAccountsStore.getInitialState(),
    true,
  );
});

// environment-mcp-servers-test-support mocks the spinner with this marker.
export const SPINNER = '[data-testid="muted-agent-spinner"]';

/** Whether the "⋯" takes a press, and whether it shows progress. */
export function menuProgress(more: HTMLElement) {
  return {
    held: more.getAttribute("aria-disabled") === "true",
    spinner: more.querySelector(SPINNER) !== null,
  };
}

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

export const savedGithubServer = declaredServer({
  serverId: "srv-old-github",
  name: "Old GitHub",
  url: "https://api.githubcopilot.com/mcp",
  credential: {
    kind: "oauth",
    secretId: null,
    secretName: null,
    owned: false,
  },
});

/** One account GitHub has not connected yet: a request waiting for an owner. */
export const WAITING_ACCOUNT = githubAccount(1, {
  status: "awaiting_approval",
  statusReason: "github_install_requested",
});
export const SUSPENDED_ACCOUNT = githubAccount(1, {
  status: "disconnected",
  reason: "suspended",
});
export const SIGN_IN_ENDED_ACCOUNT = githubAccount(1, {
  status: "disconnected",
  reason: "sign_in_ended",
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
export const CHANGED_WHILE_CONNECTING_LINE = "Couldn't connect GitHub.";
export const OTHER_USER_LINE = "Different GitHub user";
export const WAITING_LINE = "Finish connecting in your browser"; // S11
/** The line of a Connect view; the list's rows say more. */
export const FAILED_LINE = "Couldn't connect";
/** A list row's line for a refusal it has no words for. */
export const UNKNOWN_FAILURE_LINE = "Something went wrong in Traycer";
export const CHANGED_LINE = "The GitHub connection changed. Try again."; // revision_conflict, on connect too
export const UPDATE_LINE = "Update Traycer to connect GitHub";
export const DENIED_LINE = "Cancelled on GitHub";
export const EXPIRED_LINE = "GitHub request expired";
export const CONNECT_ANOTHER = "Add account";
export const ATTEMPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const VERIFIER_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
export const verifierShape: unknown = expect.stringMatching(VERIFIER_SHAPE);
export const RECEIPT = "E".repeat(43);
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
  /** The person's GitHub user. Null for a server that says nothing of one. */
  signIn: GithubSignIn | null;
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
    signIn: null,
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
    github: {
      ...row.github,
      selectionVersion: world.selectionVersion,
      ...(world.signIn !== null && { signIn: world.signIn }),
    },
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

/** Sign-in changes and refusals can cancel or reject these reads. */
export async function settleServicesReads(harness: TeamPageHarness) {
  const reads = harness.queryClient.getQueryCache().findAll({
    queryKey: ["environment", "connector-services"],
    fetchStatus: "fetching",
  });
  const pending = reads.map((read) => read.promise);
  await Promise.allSettled(pending.filter((promise) => promise !== undefined));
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

/** Whether GitHub's own button is there and takes no press for now. */
export function githubHeld(github: HTMLElement): boolean {
  return within(github)
    .getByRole("button", { name: CONNECT_ANOTHER })
    .hasAttribute("disabled");
}

/** Starts another account beside the ones held, or the first from the tile. */
export function pressConnect(github: HTMLElement): void {
  if (isTile(github)) choose(github, "Connect");
  else if (within(github).queryByRole("button", { name: CONNECT_ANOTHER }))
    choose(github, CONNECT_ANOTHER);
  else choose(github, "Use another account");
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
  return json(200, {
    connectors: [rowOf({ ...world, accounts: [...accounts] })],
  });
}

/** `login`'s sign-in here, of the version the list and Unlink are asked with. */
export function signedInAs(
  status: GithubSignIn["status"],
  login: string | null,
  severalUsers: boolean,
): GithubSignIn {
  return { status, login, version: GITHUB_SELECTION_VERSION, severalUsers };
}

const GITHUB_INSTALLS = "/api/v3/environments/env-a/connector-installs/github";
/** The paths of the account list, an account's repositories and the sign-in. */
export const GITHUB_ACCOUNT_PATHS = {
  list: `${GITHUB_INSTALLS}/accounts`,
  connect: `${GITHUB_INSTALLS}/accounts/connect`,
  close: `${GITHUB_INSTALLS}/accounts/close`,
  repositories: (installationId: string) =>
    `${GITHUB_INSTALLS}/accounts/${installationId}/repositories`,
  loss: `${GITHUB_INSTALLS}/sign-in/loss`,
  unlink: `${GITHUB_INSTALLS}/sign-in/unlink`,
} as const;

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
  const mounted = mountSignedInTeamPage(source, {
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
  const harness = themed(mounted);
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

/** GitHub's windows read the theme. */
function themed(harness: TeamPageHarness): TeamPageHarness {
  const Base = harness.Wrapper;
  const Wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(Base, null, createElement(ThemeProvider, { children }));
  return { ...harness, Wrapper };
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
    wrapper: withRouter(harness),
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

/** The window a person's press on GitHub opens, in env-a. */
export function renderGithubWindow(harness: TeamPageHarness) {
  const onReturn = vi.fn<(connected: boolean) => void>();
  const { unmount } = render(
    createElement(ConnectorSettingsVisit, {
      intent: {
        catalogueId: "github",
        returnTo: {
          kind: "chat",
          environmentId: "env-a",
          taskId: "task-visit",
          chatId: "bot-visit",
          hostId: "host-visit",
        },
      },
      onReturn,
    }),
    { wrapper: harness.Wrapper, reactStrictMode: true },
  );
  return { onReturn, close: unmount };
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
    .queryAllByRole("listitem")
    .find((row) => row.textContent.includes(login));
  if (item === undefined && github.textContent.includes(login)) return github;
  if (item === undefined) throw new Error(`No account row for ${login}.`);
  return item;
}

/** The version the list is read with, which Connect sends back. */
export const LIST_VERSION = "7".repeat(64);
export const MANAGE_URL = "https://github.com/settings/installations/42";

export function listed(
  login: string,
  overrides: Partial<GithubListedAccount>,
): GithubListedAccount {
  return {
    installationId: "42",
    accountLogin: login,
    accountType: "Organization",
    repositorySelection: "selected",
    repositoryCount: 12,
    state: "available",
    linkId: null,
    manageUrl: MANAGE_URL,
    alsoIn: [],
    ...overrides,
  };
}

export function listAnswer(
  accounts: readonly GithubListedAccount[],
): EnvironmentTransportAnswer {
  return json(200, { login: "octocat", version: LIST_VERSION, accounts });
}

interface ListPage {
  readonly status: GithubSignIn["status"];
  readonly list: () => EnvironmentTransportAnswer;
}

/** The page of a person whose GitHub user needs no browser. */
export function mountList(input: ListPage) {
  return mountListOver(input, {});
}

/** The same, over a connect-return wire that answers as `overrides` says. */
export async function mountListOver(
  input: ListPage,
  overrides: Partial<ConnectorReturnWireOptions>,
) {
  const world = newWorld([]);
  world.signIn = signedInAs(input.status, "octocat", false);
  const { harness, wire, runtime } = await mountGithubReturns(
    world,
    "editor",
    overrides,
  );
  harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, input.list);
  const signIn = controlTeamSignIn(harness);
  renderPage(harness);
  await githubItem();
  await settled(harness);
  return { harness, wire, runtime, signIn, world };
}

export async function openList(): Promise<HTMLElement> {
  pressConnect(await githubItem());
  return screen.findByRole("dialog", { name: "Choose a GitHub account" });
}

/** The list once it shows `words`: it replaces the window that was loading. */
export async function openLoaded(
  harness: TeamPageHarness,
  words: string,
): Promise<HTMLElement> {
  await openList();
  await settled(harness);
  await screen.findByText(words);
  return screen.getByRole("dialog", { name: "Choose a GitHub account" });
}

const MEMBERS = "/api/v3/environments/env-a/members";
export const TEAM: CloudConfigurationTarget = {
  kind: "team",
  environmentId: "env-a",
};

/** The team's directory row: the seat read, not this row, says the role and the handle. */
export const TEAM_ROW: EnvironmentDescriptorV11 = {
  environmentId: "env-a",
  ownerKind: "organization",
  ownerId: "team-a",
  roomId: "room-a",
  label: "Acme",
  effectiveRole: "viewer",
  kind: "team",
  hostCount: 1,
  providerHandle: "handle-a",
};

/** Answers the person's own seat read, or fails it as the degraded row does. */
export function answerSeat(
  harness: TeamPageHarness,
  seat: "editor" | "viewer" | "fails",
) {
  harness.cloudResponses.set(`GET ${MEMBERS}`, () =>
    seat === "fails"
      ? json(500, { code: "unavailable" })
      : json(200, { members: [], viewer: { effectiveRole: seat } }),
  );
}

/** The list the page reads, until a test makes its next read fail. */
export function listing(row: EnvironmentDescriptorV11) {
  const state = { fails: false };
  const read = (): EnvironmentListResponseV11 => {
    if (state.fails) throw new Error("The list read failed.");
    return { environments: [row] };
  };
  return { state, read };
}

const listKey = hostQueryKeys.methodScope(
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  "environment.list",
);

export async function rereadList(harness: TeamPageHarness) {
  await harness.queryClient.refetchQueries({ queryKey: listKey });
}

/** Observe the next list result, even when the previous read already failed. */
export function nextListResult(harness: TeamPageHarness) {
  const cache = harness.queryClient.getQueryCache();
  const lists = cache.findAll({ queryKey: listKey });
  expect(lists).toHaveLength(1);
  const result = Promise.withResolvers<"success" | "error">();
  const stop = cache.subscribe((event) => {
    if (event.type !== "updated" || event.query !== lists[0]) return;
    if (event.action.type === "error" || event.action.type === "success") {
      stop();
      result.resolve(event.action.type);
    }
  });
  onTestFinished(stop);
  return result.promise;
}

/** The page under the real boundary, on this window's own host. */
export function underBoundary(target: CloudConfigurationTarget) {
  return createElement(
    HostRuntimeContext.Provider,
    {
      value: {
        ...requireTeamHostBinding(),
        hostClient: requireTeamHostClient(),
        hostId: mockLocalHostEntry.hostId,
      },
    },
    createElement(ConfigurationSourceBoundary, {
      target,
      section: "providers",
      children: createElement(EnvironmentMcpServersPage),
    }),
  );
}
