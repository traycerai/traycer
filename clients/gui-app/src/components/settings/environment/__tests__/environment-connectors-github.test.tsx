import {
  environmentConfigurationItemPutRequestSchema,
  type EnvironmentMcpServerDeclaration,
} from "@traycer/protocol/host/environment/configuration-contracts";
import {
  openConnectorAuthorization,
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
} from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { authnMcpServerItemValueSchema } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { describe, expect, it, vi } from "vitest";
import {
  type EnvironmentTransportAnswer,
  type EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type {
  GithubConnectorAccount,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  deliverConnectorReturn,
  refreshConnectorReturns,
} from "@/components/settings/environment/connector-return-broker";
import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import {
  connectorServicesEnvironmentKey,
  connectorServicesScopeKey,
  useConnectorServices,
} from "@/hooks/environment/use-connector-services";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  reachableHost,
} from "./mcp-skills-test-support";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  admitCurrentUserToTeamWindow,
  controlTeamSignIn,
  mountSignedInTeamPage,
  poolSource,
  teamPageSignedIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_AUTHORIZE_URL,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_AWAITING_RESULT,
  GITHUB_LINKED_RESULT,
  GITHUB_PATHS,
  GITHUB_RETURN_PATHS,
  GITHUB_SELECTION_VERSION,
  MCP_SERVERS_PATH,
  githubAccount,
  githubCandidate,
  githubChooseResult,
  githubConnectedResult,
  githubRow,
  githubSelection,
  managedGithubServer,
  releasedGithubRow,
} from "./environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  wireJson,
  wireRefusal,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

// environment-mcp-servers-test-support mocks the spinner with this marker.
const SPINNER = '[data-testid="muted-agent-spinner"]';

/** The closest element around a server's name and its Remove button, inside the GitHub row. */
function serverCard(scope: HTMLElement, name: string): HTMLElement {
  let node = within(scope).getByRole("button", {
    name: `Remove ${name}`,
  }).parentElement;
  while (node !== null && within(node).queryByText(name) === null)
    node = node.parentElement;
  if (node === null) throw new Error(`No card around ${name}.`);
  return node;
}

/** The buttons of `scope` that show the pending spinner. */
function spinningButtons(scope: HTMLElement): HTMLElement[] {
  return within(scope)
    .getAllByRole("button")
    .filter((button) => button.querySelector(SPINNER) !== null);
}

const MOVED_SELECTION_VERSION = "6".repeat(64);
// The approved lines of the wording page (#6861 lands them before T13C).
const WAITING_LINE = "Waiting for GitHub"; // S11
const FAILED_LINE = "Couldn't connect"; // S16
const CHANGED_LINE = "The GitHub connection changed. Try again."; // revision_conflict, on connect too
const UPDATE_LINE = "Update Traycer to connect GitHub.";
const DENIED_LINE = "GitHub denied access."; // S14
const EXPIRED_LINE = "This request expired. Connect again."; // S15
const CONNECT_ANOTHER = "Connect another account"; // S8
const ATTEMPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const VERIFIER_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
const verifierShape: unknown = expect.stringMatching(VERIFIER_SHAPE);
const RECEIPT = "E".repeat(43);
const NEXT_PHASE_ID = "44444444-4444-4444-8444-444444444444";
const PROVIDERS_WITHOUT_GITHUB = [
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
interface World {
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

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function newWorld(accounts: GithubConnectorAccount[]): World {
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
function rowOf(world: World): GithubConnectorSummary {
  const row = githubRow(world.accounts, world.personLinked);
  return {
    ...row,
    github: { ...row.github, selectionVersion: world.selectionVersion },
  };
}

function requestsTo(
  harness: TeamPageHarness,
  method: "GET" | "POST",
  path: string,
): EnvironmentTransportRequest[] {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === method && new URL(request.url).pathname === path,
  );
}

function servicesReads(harness: TeamPageHarness): number {
  return requestsTo(harness, "GET", CONNECTOR_SERVICES_PATH).length;
}

/**
 * The one cache entry of env-a's connector-services read. The full key also carries the
 * viewer, instance, generation and authorization epoch, so a prefix match that finds
 * exactly one entry is how a changed epoch shows up as a second one.
 */
function environmentARead(harness: TeamPageHarness) {
  const reads = harness.queryClient
    .getQueryCache()
    .findAll({ queryKey: connectorServicesEnvironmentKey("env-a") });
  expect(reads).toHaveLength(1);
  return reads[0];
}

/** Waits until the unobserved env-a read ended as denied, the state a remount must not trust. */
async function deniedUnobservedRead(harness: TeamPageHarness): Promise<void> {
  await waitFor(() =>
    expect(environmentARead(harness).state.error).toMatchObject({
      kind: "not_readable",
    }),
  );
}

/** The GitHub row's own Connect buttons, not an account row's Connect. */
function topConnects(github: HTMLElement): HTMLElement[] {
  return within(github)
    .queryAllByRole("button", { name: /^Connect( another account)?$/u })
    .filter((button) => button.closest("li") === github);
}

function topConnect(github: HTMLElement): HTMLElement {
  const buttons = topConnects(github);
  if (buttons.length !== 1)
    throw new Error("Expected one Connect on the GitHub row.");
  return buttons[0];
}

function posts(harness: TeamPageHarness, path: string) {
  return requestsTo(harness, "POST", path);
}

function carriesGithubCapability(request: EnvironmentTransportRequest) {
  return (request.headers[GITHUB_CAPABILITY_HEADER.name] ?? "").includes(
    GITHUB_CAPABILITY_HEADER.value,
  );
}

function githubServicesAnswer(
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

/** The page over a world of GitHub accounts, signed in as `role` of the team. */
function mountGithub(
  world: World,
  role: "editor" | "viewer",
  declared: readonly EnvironmentMcpServerDeclaration[],
  hostServers: readonly ProviderMcpServer[],
): TeamPageHarness {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(poolSource(role), {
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
async function mountGithubReturns(
  world: World,
  role: "editor" | "viewer",
  overrides: Partial<ConnectorReturnWireOptions>,
) {
  const harness = mountGithub(world, role, [], []);
  const returns = await mountConnectorReturns(harness, overrides);
  return { harness, ...returns };
}

function renderPage(harness: TeamPageHarness): void {
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
}

/** A mounted connector-services read of another environment, as a second open page would hold. */
function EnvironmentBPerson() {
  const services = useConnectorServices("env-b");
  const github = services.data?.connectors.find(
    (connector) => "github" in connector,
  );
  if (!github) return null;
  const { personLinked, selectionVersion } = github.github;
  return (
    <p data-testid="env-b-person">
      {personLinked ? "linked" : "unlinked"} {selectionVersion}
    </p>
  );
}

/** Whether env-a's connector-services view is allowed, as this page's own read sees it. */
function EnvironmentAViewAllowed() {
  const services = useConnectorServices("env-a");
  return (
    <p data-testid="env-a-view">
      {services.isViewAllowed() ? "allowed" : "refused"}
    </p>
  );
}

/** Answers env-b's connector-services read from `world` and counts its reads. */
function answerEnvironmentB(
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

async function githubItem(): Promise<HTMLElement> {
  return waitFor(() => {
    const item = screen.getByText("GitHub", { exact: true }).closest("li");
    if (!item) throw new Error("Waiting for the GitHub list item.");
    return item;
  });
}

function accountItem(github: HTMLElement, login: string): HTMLElement {
  const item = within(github)
    .getAllByRole("listitem")
    .find((row) => row.textContent.includes(login));
  if (item === undefined) throw new Error(`No account row for ${login}.`);
  return item;
}

describe("GitHub accounts on the Connectors page", () => {
  it("shows every account's login and its own status, mixed", async () => {
    const world = newWorld([
      githubAccount(1, {}),
      githubAccount(2, {
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      }),
      githubAccount(3, {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
      }),
      githubAccount(4, {
        status: "disconnected",
        statusReason: "github_reproving",
      }),
    ]);
    renderPage(mountGithub(world, "editor", [], []));

    const github = await githubItem();

    const connected = accountItem(github, "octo-1");
    expect(connected.textContent).toContain("3 repositories");
    expect(within(connected).getByText("Connected")).toBeTruthy();
    expect(
      within(connected).getByRole("button", { name: "Disconnect octo-1" }),
    ).toBeTruthy();

    // An unapproved wait can only be cancelled; Connect is for an approved account or one being re-proved.
    const waiting = accountItem(github, "octo-2");
    expect(waiting.textContent).toContain("Waiting for a GitHub owner");
    expect(
      within(waiting).getByRole("button", {
        name: "Cancel request for octo-2",
      }),
    ).toBeTruthy();
    expect(
      within(waiting).queryByRole("button", { name: "Connect" }),
    ).toBeNull();

    const approved = accountItem(github, "octo-3");
    expect(approved.textContent).toContain(
      "Approved on GitHub. Connect to finish.",
    );
    expect(
      within(approved).getByRole("button", { name: "Connect" }),
    ).toBeTruthy();

    const disconnected = accountItem(github, "octo-4");
    expect(disconnected.textContent).toContain("Not connected");
    expect(
      within(disconnected).getByRole("button", { name: "Connect" }),
    ).toBeTruthy();
    expect(
      within(disconnected).getByRole("button", { name: "Disconnect octo-4" }),
    ).toBeTruthy();
  });

  it.each([
    {
      status: "connected",
      statusReason: null,
      actions: ["Disconnect octo-1"],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
      actions: ["Cancel request for octo-1"],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_install_approved",
      actions: ["Connect", "Cancel request for octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_installation_suspended",
      actions: ["Disconnect octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_unavailable",
      actions: ["Disconnect octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_reproving",
      actions: ["Connect", "Disconnect octo-1"],
    },
    // Any other pair offers nothing: an unknown reason, a missing reason and a known reason on the wrong status.
    { status: "connected", statusReason: "github_new_reason", actions: [] },
    { status: "awaiting_approval", statusReason: null, actions: [] },
    { status: "disconnected", statusReason: null, actions: [] },
    {
      status: "awaiting_approval",
      statusReason: "github_reproving",
      actions: [],
    },
  ] as const)(
    "offers $actions on an account that is $status for $statusReason",
    async ({ status, statusReason, actions }) => {
      const world = newWorld([githubAccount(1, { status, statusReason })]);
      renderPage(mountGithub(world, "editor", [], []));
      const github = await githubItem();

      const row = accountItem(github, "octo-1");
      const offered: readonly string[] = actions;
      for (const name of [
        "Connect",
        "Disconnect octo-1",
        "Cancel request for octo-1",
      ]) {
        expect(within(row).queryByRole("button", { name }) !== null).toBe(
          offered.includes(name),
        );
      }
    },
  );

  it("names an account GitHub gave no login as GitHub account", async () => {
    const world = newWorld([
      githubAccount(1, {
        accountLogin: null,
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      }),
    ]);
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();

    const row = accountItem(github, "GitHub account");
    expect(row.textContent).toContain("Waiting for a GitHub owner");
    expect(
      within(row).getByRole("button", {
        name: "Cancel request for GitHub account",
      }),
    ).toBeTruthy();
  });

  it.each([
    {
      who: "an owner can finish",
      overrides: { viewerCanFinish: false },
      line: "Approved on GitHub. An owner of octo-1 can finish connecting.",
      connect: false,
    },
    {
      who: "the viewer can finish",
      overrides: { viewerCanFinish: true },
      line: "Approved on GitHub. Connect to finish.",
      connect: true,
    },
    {
      who: "the read does not say who can finish",
      overrides: {},
      line: "Approved on GitHub. Connect to finish.",
      connect: true,
    },
  ] as const)(
    "says an approved account's next step when $who",
    async ({ overrides, line, connect }) => {
      const world = newWorld([
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_approved",
          ...overrides,
        }),
      ]);
      renderPage(mountGithub(world, "editor", [], []));
      const github = await githubItem();

      const row = accountItem(github, "octo-1");
      expect(row.textContent).toContain(line);
      expect(
        within(row).queryByRole("button", { name: "Connect" }) !== null,
      ).toBe(connect);
      expect(
        within(row).getByRole("button", { name: "Cancel request for octo-1" }),
      ).toBeTruthy();
    },
  );

  it("says an owner of this account can finish an approved account GitHub gave no login, keeping GitHub account a name only", async () => {
    const world = newWorld([
      githubAccount(1, {
        accountLogin: null,
        status: "awaiting_approval",
        statusReason: "github_install_approved",
        viewerCanFinish: false,
      }),
    ]);
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();

    const row = accountItem(github, "GitHub account");
    expect(row.textContent).toContain(
      "Approved on GitHub. An owner of this account can finish connecting.",
    );
    expect(row.textContent).not.toContain("An owner of GitHub account");
    expect(within(row).queryByRole("button", { name: "Connect" })).toBeNull();
    expect(
      within(row).getByRole("button", {
        name: "Cancel request for GitHub account",
      }),
    ).toBeTruthy();
  });

  it("shows zero, one, many, all and unavailable repository counts, and links them to GitHub", async () => {
    const world = newWorld([
      githubAccount(1, { repositoryCount: 0 }),
      githubAccount(2, { repositoryCount: 1 }),
      githubAccount(3, { repositoryCount: 7 }),
      githubAccount(4, { repositorySelection: "all", repositoryCount: null }),
      githubAccount(5, { repositoryCount: null }),
      githubAccount(6, { repositoryCount: null, manageUrl: null }),
    ]);
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();

    for (const [n, label] of [
      [1, "0 repositories"],
      [2, "1 repository"],
      [3, "7 repositories"],
      [4, "All repositories"],
      [5, "Manage repositories"],
    ] as const) {
      const link = within(accountItem(github, `octo-${n}`)).getByRole(
        "button",
        {
          name: label,
        },
      );
      fireEvent.click(link);
      await waitFor(() =>
        expect(openConnectorAuthorization).toHaveBeenLastCalledWith(
          `https://github.com/settings/installations/${n}`,
          "account",
          null,
        ),
      );
    }
    // With neither a count nor a link, the row says nothing more than the login.
    const unavailable = accountItem(github, "octo-6");
    expect(unavailable.textContent).not.toMatch(/·|unavailable/iu);
    // The login and the screen-reader status stay, with no separator between.
    expect(
      within(unavailable).getByText("octo-6").parentElement?.textContent,
    ).toBe("octo-6Connected");
    expect(
      within(unavailable).queryByRole("button", { name: /repositor/iu }),
    ).toBeNull();
  });

  it("finds the row by any account's login", async () => {
    const world = newWorld([githubAccount(1, {}), githubAccount(2, {})]);
    renderPage(mountGithub(world, "editor", [], []));
    await githubItem();
    const search = screen.getByRole("searchbox", { name: "Search connectors" });

    await userEvent.type(search, "octo-2");
    expect(await githubItem()).toBeTruthy();

    await userEvent.clear(search);
    await userEvent.type(search, "nobody-here");
    await waitFor(() =>
      expect(screen.queryByText("GitHub", { exact: true })).toBeNull(),
    );
  });

  it.each([
    {
      state: "a connected account",
      accounts: [githubAccount(1, {})],
      label: "Connect another account",
    },
    {
      state: "a connected account beside an approved and a waiting one",
      accounts: [
        githubAccount(1, {}),
        githubAccount(2, {
          status: "awaiting_approval",
          statusReason: "github_install_approved",
        }),
        githubAccount(3, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
      ],
      label: "Connect another account",
    },
    {
      state: "only a request waiting for an owner",
      accounts: [
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
      ],
      label: "Connect",
    },
    {
      state: "only an approved account",
      accounts: [
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_approved",
        }),
      ],
      label: "Connect",
    },
    {
      state: "only a disconnected account",
      accounts: [
        githubAccount(1, {
          status: "disconnected",
          statusReason: "github_reproving",
        }),
        githubAccount(2, {
          status: "disconnected",
          statusReason: "github_installation_suspended",
        }),
      ],
      label: "Connect",
    },
    { state: "no account", accounts: [], label: "Connect" },
  ])(
    "labels the row's one Connect button $label for $state",
    async ({ accounts, label }) => {
      renderPage(mountGithub(newWorld(accounts), "editor", [], []));
      const github = await githubItem();

      expect(topConnects(github).map((button) => button.textContent)).toEqual([
        label,
      ]);
    },
  );

  it("gives a viewer only the person link, never an account action", async () => {
    const world = newWorld([githubAccount(1, {})]);
    renderPage(mountGithub(world, "viewer", [], []));
    const github = await githubItem();

    expect(
      within(github).getByRole("button", { name: "Link my account" }),
    ).toBeTruthy();
    expect(
      within(github).queryByRole("button", { name: "Connect another account" }),
    ).toBeNull();
    expect(
      within(github).queryByRole("button", { name: "Connect" }),
    ).toBeNull();
    expect(
      within(github).queryByRole("button", { name: /^Disconnect/u }),
    ).toBeNull();
  });
});

describe("GitHub on a cloud or a read that cannot start it", () => {
  it("withholds every action on the released row and offers no credential form", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      json(200, { connectors: [releasedGithubRow()] }),
    );
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
      json(200, { servers: [] }),
    );
    renderPage(harness);

    const github = await githubItem();

    expect(
      within(github).getByText("Couldn't load GitHub accounts. Try again."),
    ).toBeTruthy();
    for (const name of [
      "Connect",
      "Connect another account",
      "Link my account",
    ]) {
      expect(within(github).queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByLabelText("Secret value")).toBeNull();
    expect(
      harness.cloudRequests.some((request) => request.method === "POST"),
    ).toBe(false);
  });
});

describe("GitHub beside the tools read", () => {
  const custom = declaredServer({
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

  it("keeps an existing custom GitHub row as an Enabled switch and Remove, and hides managed rows", async () => {
    const first = githubAccount(1, {});
    const world = newWorld([first]);
    world.servers = [
      oauthAuthnServer(custom, "CONNECTED", true),
      managedGithubServer(first),
    ];
    renderPage(mountGithub(world, "editor", [custom], []));

    const github = await githubItem();
    await within(github).findByRole("button", { name: "Remove Old GitHub" });
    const row = serverCard(github, "Old GitHub");
    expect(
      within(row).getByRole("button", { name: /^Old GitHub/u }),
    ).toHaveProperty("disabled", true);

    expect(
      within(row).getByRole("switch", { name: "Old GitHub" }),
    ).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Connect" })).toBeNull();
    expect(
      within(row).queryByRole("button", { name: "Disconnect" }),
    ).toBeNull();
    // The managed account's server is the GitHub row's: no whole-server
    // switch, edit or Remove of its own.
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed}` }),
    ).toBeNull();
  });

  const legacy = declaredServer({
    serverId: "srv-legacy-github",
    name: "Legacy GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    credential: {
      kind: "secret",
      secretId: "sec-legacy-pat",
      secretName: "Legacy GitHub token",
      owned: false,
    },
  });

  const ITEMS_PATH = "/api/v3/environments/env-a/items/mcp_server";

  /** A legacy token server beside `accounts`, not yet drawn; its item writes reread as authn would. */
  function legacyHarness(setup: {
    readonly accounts: readonly GithubConnectorAccount[];
    readonly item: boolean;
  }) {
    const withoutItem = declaredServer({ ...legacy, item: null });
    const withItem = declaredServer({
      ...legacy,
      item: { key: legacy.name, revision: 1, toolToggles: {}, offFor: [] },
    });
    const declared = [setup.item ? withItem : withoutItem];
    const world = newWorld([...setup.accounts]);
    const managed = setup.accounts.map(managedGithubServer);
    world.servers = [
      { ...authnMcpServer(withoutItem), status: "CONNECTED", authType: "PAT" },
      ...managed,
    ];
    const harness = mountGithub(world, "editor", declared, []);
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
      declared[0] = withItem;
      return json(200, { item: null, replayed: false, revision: 1 });
    });
    harness.cloudResponses.set(`DELETE ${ITEMS_PATH}`, () => {
      declared[0] = withoutItem;
      return { status: 204, text: "" };
    });
    harness.cloudResponses.set(
      `DELETE ${MCP_SERVERS_PATH}/${legacy.serverId}`,
      () => {
        declared.splice(0, declared.length);
        world.servers = managed;
        return json(200, { deleted: true });
      },
    );
    /** The writes the page sent for the item and the server, in order. */
    const writes = () =>
      harness.cloudRequests
        .filter(
          (request) =>
            request.method !== "GET" &&
            (new URL(request.url).pathname === ITEMS_PATH ||
              new URL(request.url).pathname.startsWith(MCP_SERVERS_PATH)),
        )
        .map((request) => ({
          method: request.method,
          path: new URL(request.url).pathname,
          body: request.body,
        }));
    return { harness, world, writes };
  }

  /** The legacy server drawn once the team window is ready. */
  async function mountLegacy(setup: {
    readonly accounts: readonly GithubConnectorAccount[];
    readonly item: boolean;
  }) {
    const mounted = legacyHarness(setup);
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    renderPage(mounted.harness);
    return mounted;
  }

  async function legacySwitch(): Promise<HTMLElement> {
    const github = await githubItem();
    return within(serverCard(github, "Legacy GitHub")).getByRole("switch", {
      name: "Legacy GitHub",
    });
  }

  it("lists a legacy token server under GitHub beside a live account, switches it on with an item PUT and off with a toggles PATCH then an item DELETE", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    const card = serverCard(github, "Legacy GitHub");
    const toggle = await legacySwitch();
    expect(toggle).toHaveProperty("disabled", false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(
      within(card).getByRole("button", { name: "Remove Legacy GitHub" }),
    ).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Connect" })).toBeNull();
    expect(within(card).queryByRole("button", { name: /^Edit/u })).toBeNull();
    expect(within(card).queryByLabelText(/token/iu)).toBeNull();

    await userEvent.click(toggle);
    await waitFor(async () =>
      expect((await legacySwitch()).getAttribute("aria-checked")).toBe("true"),
    );
    await userEvent.click(await legacySwitch());
    await waitFor(async () =>
      expect((await legacySwitch()).getAttribute("aria-checked")).toBe("false"),
    );

    expect(writes()).toEqual([
      {
        method: "PUT",
        path: ITEMS_PATH,
        body: {
          key: legacy.name,
          os: null,
          value: { mcpServerId: legacy.serverId, toolToggles: {} },
          revision: null,
          upload: null,
        },
      },
      {
        method: "PATCH",
        path: `${MCP_SERVERS_PATH}/${legacy.serverId}`,
        body: { toolToggles: {} },
      },
      {
        method: "DELETE",
        path: ITEMS_PATH,
        body: { key: legacy.name, os: null, revision: 1, upload: null },
      },
    ]);
  });

  it("removes a legacy token server by deleting its item and then the server", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    await userEvent.click(await legacySwitch());
    await waitFor(async () =>
      expect((await legacySwitch()).getAttribute("aria-checked")).toBe("true"),
    );

    fireEvent.click(
      within(serverCard(github, "Legacy GitHub")).getByRole("button", {
        name: "Remove Legacy GitHub",
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove server",
      }),
    );

    await waitFor(() =>
      expect(within(github).queryByText("Legacy GitHub")).toBeNull(),
    );
    expect(
      writes()
        .slice(1)
        .map(({ method, path }) => ({ method, path })),
    ).toEqual([
      { method: "DELETE", path: ITEMS_PATH },
      { method: "DELETE", path: `${MCP_SERVERS_PATH}/${legacy.serverId}` },
    ]);
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });

  it.each([
    { item: true, group: "Connected" },
    { item: false, group: "Available" },
  ])(
    "lists GitHub under $group with no App account and a legacy token server whose item is $item",
    async ({ item, group }) => {
      await mountLegacy({ accounts: [], item });

      const github = await githubItem();
      await within(github).findByRole("switch", { name: "Legacy GitHub" });

      // Group headings draw once loading ends.
      await waitFor(() => {
        const siblings = [...(github.parentElement?.children ?? [])];
        const heading = siblings
          .slice(0, siblings.indexOf(github))
          .filter((sibling) => sibling.getAttribute("role") === "presentation")
          .at(-1);
        expect(heading?.textContent.startsWith(group)).toBe(true);
      });
    },
  );

  it("shows Differs on the overriding host on a legacy token server and lists it under Set for one host", async () => {
    const { harness, world } = legacyHarness({
      accounts: [githubAccount(1, {})],
      item: true,
    });
    // Two hosts, so Set for one host draws a menu.
    const other = {
      ...reachableHost,
      hostId: "host-b",
      hostLabel: "Linux box",
    };
    world.hosts = [reachableHost, other];
    vi.spyOn(harness.auth, "fetchRegisteredHosts").mockResolvedValue({
      hosts: world.hosts.map((host) => ({
        ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
        hostId: host.hostId,
        displayName: host.hostLabel ?? host.hostId,
      })),
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides/summary",
      () =>
        json(200, {
          hosts: [
            {
              hostId: reachableHost.hostId,
              overrideRevision: "1",
              entries: [
                {
                  kind: "mcp_server_toggle",
                  key: `claude:${legacy.serverId}`,
                  effectiveEnvOs: null,
                },
              ],
            },
          ],
        }),
    );
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    renderPage(harness);

    const github = await githubItem();
    const card = serverCard(github, "Legacy GitHub");
    expect(
      (await within(card).findByTestId("differs-on-link")).textContent,
    ).toContain("Differs on Mac mini");

    await userEvent.click(screen.getByTestId("set-for-one-host-button"));
    const host = await within(document.body).findByRole("menuitem", {
      name: /Mac mini/u,
    });
    expect(host.textContent).toContain("Claude Code · Legacy GitHub");
  });

  it("removes a legacy token server that was never switched on with only the server DELETE", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();

    fireEvent.click(
      within(serverCard(github, "Legacy GitHub")).getByRole("button", {
        name: "Remove Legacy GitHub",
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Remove server",
      }),
    );

    await waitFor(() =>
      expect(within(github).queryByText("Legacy GitHub")).toBeNull(),
    );
    expect(writes().map(({ method, path }) => ({ method, path }))).toEqual([
      { method: "DELETE", path: `${MCP_SERVERS_PATH}/${legacy.serverId}` },
    ]);
  });

  it("hides a server the account row names, or one that carries the managed marker, whichever read arrives", async () => {
    const first = githubAccount(1, {});
    const second = githubAccount(2, {});
    const named = declaredServer({
      serverId: first.toolsServerId ?? "",
      name: "Named by account",
      url: "https://tools.invalid/mcp",
    });
    const marked = managedGithubServer(second);
    const world = newWorld([first]);
    // The marker belongs to an account the services read does not list.
    world.servers = [oauthAuthnServer(named, "CONNECTED", true), marked];
    renderPage(mountGithub(world, "editor", [named], []));

    await githubItem();

    for (const name of ["Named by account", marked.name]) {
      expect(screen.queryByRole("switch", { name })).toBeNull();
      expect(
        screen.queryByRole("button", { name: `Remove ${name}` }),
      ).toBeNull();
    }
  });

  it("keeps the accounts when the tools read fails", async () => {
    const first = githubAccount(1, {});
    const world = newWorld([first]);
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => json(500, {}));
    renderPage(harness);

    expect(
      await screen.findByRole("button", { name: "Disconnect octo-1" }),
    ).toBeTruthy();
  });

  it("folds the managed tools without generic actions when the accounts read fails", async () => {
    const first = githubAccount(1, {});
    const world = newWorld([first]);
    const server = managedGithubServer(first);
    world.servers = [server];
    const harness = mountGithub(
      world,
      "editor",
      [
        declaredServer({
          serverId: server.id,
          name: server.managedGithub.nativeKey,
        }),
      ],
      [],
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      json(500, {}),
    );
    renderPage(harness);

    await screen.findByRole("button", { name: "Tools for octo-1" });
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(0));
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed}` }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect another account" }),
    ).toBeNull();
  });
});

describe("GitHub while the accounts read is loading", () => {
  it("shows the muted spinner and no load failure on the GitHub row until the read answers, then the normal actions", async () => {
    const account = githubAccount(1, {});
    const managed = managedGithubServer(account);
    const world = newWorld([account]);
    world.servers = [managed];
    const harness = mountGithub(
      world,
      "editor",
      [
        declaredServer({
          serverId: managed.id,
          name: managed.managedGithub.nativeKey,
        }),
      ],
      [],
    );
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      () => held.promise,
    );
    renderPage(harness);

    // The tools list answers while the accounts read is still held.
    await screen.findByRole("button", { name: "Tools for octo-1" });
    const loading = await githubItem();
    await waitFor(() => expect(loading.querySelector(SPINNER)).not.toBeNull());
    expect(
      within(loading).queryByText("Couldn't load GitHub accounts. Try again."),
    ).toBeNull();
    for (const name of [
      "Connect",
      "Connect another account",
      "Link my account",
    ]) {
      expect(within(loading).queryByRole("button", { name })).toBeNull();
    }

    held.resolve(
      json(200, {
        connectors: [githubRow(world.accounts, world.personLinked)],
      }),
    );

    // Resolving can move the list item between groups, so look it up after the actions.
    expect(
      await screen.findByRole("button", { name: "Connect another account" }),
    ).toBeTruthy();
    const github = await githubItem();
    expect(
      within(github).getByRole("button", { name: "Link my account" }),
    ).toBeTruthy();
    expect(accountItem(github, "octo-1")).toBeTruthy();
    expect(
      within(github).queryByText("Couldn't load GitHub accounts. Try again."),
    ).toBeNull();
    expect(github.querySelector(SPINNER)).toBeNull();
  });
});

describe("a managed account's tools", () => {
  it("keeps per-provider and per-tool controls, and writes the provider switch as a same-key item with no rename", async () => {
    const account = githubAccount(1, {});
    const managed = { ...managedGithubServer(account), name: "Octo tools" };
    const key = managed.managedGithub.nativeKey;
    const declared = declaredServer({
      serverId: managed.id,
      name: key,
      url: "https://api.githubcopilot.com/mcp/",
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const world = newWorld([account]);
    world.servers = [managed];
    // The saved item shows on the next read, as authn's list would.
    const listed = [declared];
    const harness = mountGithub(world, "editor", listed, [
      hostMcpServer(key, ["search"]),
    ]);
    renderPage(harness);
    const github = await githubItem();

    // The whole-server switch, the generic edit and Remove are not the account's.
    expect(screen.queryByRole("switch", { name: key })).toBeNull();
    expect(screen.queryByRole("button", { name: `Remove ${key}` })).toBeNull();

    await userEvent.click(
      await within(github).findByRole("button", { name: "Tools for octo-1" }),
    );
    const tool = await within(github).findByRole("switch", {
      name: /search$/u,
    });
    const held = Promise.withResolvers<void>();
    world.holdPut = held.promise;
    await userEvent.click(tool);
    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(1),
    );
    const provider = within(github).getByRole("switch", {
      name: `GitHub tools for octo-1 in ${providerDisplayName("codex")}`,
    });
    // While the write is held, neither switch takes another press, and only
    // the pressed tool shows the spinner.
    expect(tool).toHaveProperty("disabled", true);
    expect(provider).toHaveProperty("disabled", true);
    expect(tool.parentElement?.querySelector(SPINNER)).not.toBeNull();
    expect(provider.parentElement?.querySelector(SPINNER)).toBeNull();
    const saved = environmentConfigurationItemPutRequestSchema.parse(
      harness.paramsOf("environment.configuration.items.put")[0],
    );
    const value = authnMcpServerItemValueSchema.parse(saved.value);
    listed[0] = {
      ...declared,
      item: {
        key: saved.key,
        revision: 5,
        toolToggles: value.toolToggles,
        offFor: value.offFor ?? [],
      },
    };
    held.resolve();
    await waitFor(() => expect(provider).toHaveProperty("disabled", false));
    expect(
      within(github).getByRole("switch", { name: /search$/u }),
    ).toHaveProperty("disabled", false);
    const providerHeld = Promise.withResolvers<void>();
    world.holdPut = providerHeld.promise;
    await userEvent.click(
      within(github).getByRole("switch", {
        name: `GitHub tools for octo-1 in ${providerDisplayName("codex")}`,
      }),
    );
    await waitFor(() =>
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toHaveLength(2),
    );
    expect(
      within(github)
        .getByRole("switch", {
          name: `GitHub tools for octo-1 in ${providerDisplayName("codex")}`,
        })
        .parentElement?.querySelector(SPINNER),
    ).not.toBeNull();
    expect(
      within(github)
        .getByRole("switch", { name: /search$/u })
        .parentElement?.querySelector(SPINNER),
    ).toBeNull();
    providerHeld.resolve();
    await waitFor(() => {
      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(2);
      expect(writes[0]).toMatchObject({
        kind: "mcp_server",
        key,
        from: null,
        value: {
          mcpServerId: managed.id,
          toolToggles: {
            [providerIdToGuiHarnessId("codex")]: { search: false },
          },
        },
      });
      expect(writes[1]).toMatchObject({
        kind: "mcp_server",
        key,
        from: null,
        value: { mcpServerId: managed.id },
      });
      expect(writes[1]).toHaveProperty("value.offFor", [
        providerIdToGuiHarnessId("codex"),
      ]);
      expect(writes[1]).toHaveProperty("value.toolToggles", {
        [providerIdToGuiHarnessId("codex")]: { search: false },
      });
    });
  });

  it("shows no tools spinner for Antigravity, whose list read is off, when a server with an item is open", async () => {
    const account = githubAccount(1, {});
    const managed = managedGithubServer(account);
    const key = managed.managedGithub.nativeKey;
    const world = newWorld([account]);
    world.servers = [managed];
    world.providers = ["antigravity"];
    const harness = mountGithub(
      world,
      "editor",
      [
        declaredServer({
          serverId: managed.id,
          name: key,
          url: "https://api.githubcopilot.com/mcp/",
        }),
      ],
      [],
    );
    renderPage(harness);
    const github = await githubItem();

    await userEvent.click(
      await within(github).findByRole("button", { name: "Tools for octo-1" }),
    );

    await within(github).findByRole("switch", {
      name: `GitHub tools for octo-1 in ${providerDisplayName("antigravity")}`,
    });
    expect(github.querySelector(SPINNER)).toBeNull();
    for (const request of harness.paramsOf("providers.list")) {
      expect(request).not.toMatchObject({
        native: { kind: "mcp", providerId: "antigravity" },
      });
    }
  });

  it("toasts the connect-GitHub refusal, not the generic save failure, when the provider switch is refused with 409 github_connect_required", async () => {
    const account = githubAccount(1, {});
    const managed = managedGithubServer(account);
    const key = managed.managedGithub.nativeKey;
    const world = newWorld([account]);
    world.servers = [managed];
    const harness = mountGithub(
      world,
      "editor",
      [
        declaredServer({
          serverId: managed.id,
          name: key,
          url: "https://api.githubcopilot.com/mcp/",
          credential: {
            kind: "oauth",
            secretId: null,
            secretName: null,
            owned: false,
          },
        }),
      ],
      [hostMcpServer(key, ["search"])],
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/mcp_server",
      () => json(409, { code: "github_connect_required" }),
    );
    renderPage(harness);
    const github = await githubItem();
    await userEvent.click(
      await within(github).findByRole("button", { name: "Tools for octo-1" }),
    );

    await userEvent.click(
      await within(github).findByRole("switch", {
        name: `GitHub tools for octo-1 in ${providerDisplayName("codex")}`,
      }),
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith("Connect GitHub in Connectors.");
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(0);
  });
});

describe("the person link and per-account actions", () => {
  it.each([
    {
      pressed: "Connect on an approved account",
      account: githubAccount(1, {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
      }),
      press: (github: HTMLElement) =>
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Connect",
        }),
    },
    {
      pressed: "Disconnect",
      account: githubAccount(1, {}),
      press: (github: HTMLElement) =>
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Disconnect octo-1",
        }),
    },
    {
      pressed: "Link my account",
      account: githubAccount(1, {}),
      press: (github: HTMLElement) =>
        within(github).getByRole("button", { name: "Link my account" }),
    },
  ])(
    "shows the spinner on $pressed and on no other control while its write is held",
    async ({ account, press }) => {
      const world = newWorld([account]);
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const { harness } = await mountGithubReturns(world, "editor", {
        prepare: () => held.promise,
      });
      harness.cloudResponses.set(
        `POST ${GITHUB_PATHS.disconnect(account.linkId)}`,
        () => held.promise,
      );
      renderPage(harness);
      const github = await githubItem();
      const pressed = press(github);

      fireEvent.click(pressed);

      await waitFor(() => expect(spinningButtons(github)).toEqual([pressed]));

      held.resolve(json(409, { code: "connector_app_update_required" }));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    },
  );

  it("unlinks the person only after a confirmation, with the rendered selection", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () => {
      world.personLinked = false;
      return json(200, { status: "unlinked" });
    });
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
    expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(0);
    const dialog = await screen.findByRole("dialog");
    // The person's GitHub login is not in the read, so the title falls back.
    expect(within(dialog).getByText("Unlink GitHub?")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Unlinks it in every environment. Bots and sandboxes lose access through it.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unlink" }));

    await waitFor(() =>
      expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(1),
    );
    expect(posts(harness, GITHUB_PATHS.unlink)[0].body).toEqual({
      selectionVersion: GITHUB_SELECTION_VERSION,
    });
    expect(
      await within(github).findByRole("button", { name: "Link my account" }),
    ).toBeTruthy();
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });

  it("names the viewer's login in the unlink title when the read carries it", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const row = githubRow(world.accounts, world.personLinked);
      return json(200, {
        connectors: [
          { ...row, github: { ...row.github, viewerLogin: "octo-9" } },
        ],
      });
    });
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Unlink @octo-9?")).toBeTruthy();
    expect(within(dialog).queryByText("Unlink GitHub?")).toBeNull();
  });

  it.each([
    {
      action: "Unlink",
      before: `linked ${GITHUB_SELECTION_VERSION}`,
      after: `unlinked ${GITHUB_SELECTION_VERSION}`,
      prepare: (world: World, harness: TeamPageHarness) => {
        world.personLinked = true;
        harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () => {
          world.personLinked = false;
          return json(200, { status: "unlinked" });
        });
      },
      wire: () => ({}),
      press: async (github: HTMLElement) => {
        fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
        fireEvent.click(
          within(await screen.findByRole("dialog")).getByRole("button", {
            name: "Unlink",
          }),
        );
      },
      settled: (github: HTMLElement) =>
        within(github).findByRole("button", { name: "Link my account" }),
    },
    {
      action: "Link",
      before: `unlinked ${GITHUB_SELECTION_VERSION}`,
      after: `linked ${MOVED_SELECTION_VERSION}`,
      prepare: () => undefined,
      wire: (world: World): Partial<ConnectorReturnWireOptions> => ({
        attempt: (call, operation) => {
          if (operation !== "status") return null;
          world.personLinked = true;
          world.selectionVersion = MOVED_SELECTION_VERSION;
          return wireEnvelope(call, GITHUB_LINKED_RESULT, WIRE_PHASE_ID);
        },
      }),
      press: async (github: HTMLElement, opened: readonly string[]) => {
        fireEvent.click(
          within(github).getByRole("button", { name: "Link my account" }),
        );
        await waitFor(() => expect(opened).toHaveLength(1));
        act(() => {
          refreshConnectorReturns();
        });
      },
      settled: (github: HTMLElement) =>
        within(github).findByRole("button", { name: "Unlink" }),
    },
    {
      action: "Connect",
      before: `linked ${GITHUB_SELECTION_VERSION}`,
      after: `linked ${MOVED_SELECTION_VERSION}`,
      prepare: (world: World) => {
        world.personLinked = true;
      },
      wire: (world: World): Partial<ConnectorReturnWireOptions> => {
        const committed = githubAccount(2, { revision: 6 });
        return {
          attempt: (call, operation) => {
            if (operation !== "status") return null;
            world.accounts = [githubAccount(1, {}), committed];
            world.selectionVersion = MOVED_SELECTION_VERSION;
            return wireEnvelope(
              call,
              githubConnectedResult(committed),
              WIRE_PHASE_ID,
            );
          },
        };
      },
      press: async (github: HTMLElement, opened: readonly string[]) => {
        fireEvent.click(topConnect(github));
        await waitFor(() => expect(opened).toHaveLength(1));
        act(() => {
          refreshConnectorReturns();
        });
      },
      settled: (github: HTMLElement) =>
        waitFor(() => expect(accountItem(github, "octo-2")).toBeTruthy()),
    },
  ])(
    "refetches a mounted read of another environment of the same viewer when $action succeeds, and leaves another viewer's cache fresh",
    async ({ before, after, prepare, wire, press, settled }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(
        world,
        "editor",
        wire(world),
      );
      prepare(world, harness);
      const environmentB = answerEnvironmentB(harness, world);
      render(
        <>
          <EnvironmentMcpServersPage />
          <EnvironmentBPerson />
        </>,
        { wrapper: harness.Wrapper },
      );
      const github = await githubItem();
      const person = await screen.findByTestId("env-b-person");
      expect(person.textContent).toBe(before);
      expect(environmentB.reads()).toBe(1);
      const otherViewerInB = [
        ...connectorServicesScopeKey("env-b", "another-viewer"),
        1,
        0,
        0,
        true,
      ];
      // The harness otherwise collects unobserved queries immediately.
      harness.queryClient.setQueryDefaults(otherViewerInB, {
        gcTime: Infinity,
        staleTime: Infinity,
      });
      harness.queryClient.setQueryData(otherViewerInB, "another viewer's read");

      await press(github, runtime.opened);

      await settled(github);
      await waitFor(() => expect(person.textContent).toBe(after));
      expect(environmentB.reads()).toBe(2);
      expect(screen.getByTestId("env-b-person")).toBe(person);
      expect(harness.queryClient.getQueryData(otherViewerInB)).toBe(
        "another viewer's read",
      );
      expect(
        harness.queryClient.getQueryState(otherViewerInB)?.isInvalidated,
      ).toBe(false);
    },
  );

  it("does not refetch another environment's read when a disconnect succeeds", async () => {
    const world = newWorld([githubAccount(1, {}), githubAccount(2, {})]);
    const harness = mountGithub(world, "editor", [], []);
    const target = world.accounts[0];
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(target.linkId)}`,
      () => {
        world.accounts = world.accounts.filter(
          (account) => account.linkId !== target.linkId,
        );
        return json(200, { status: "disconnected" });
      },
    );
    const environmentB = answerEnvironmentB(harness, world);
    render(
      <>
        <EnvironmentMcpServersPage />
        <EnvironmentBPerson />
      </>,
      { wrapper: harness.Wrapper },
    );
    const github = await githubItem();
    await screen.findByTestId("env-b-person");
    expect(environmentB.reads()).toBe(1);
    const reads = servicesReads(harness);

    fireEvent.click(
      within(github).getByRole("button", { name: "Disconnect octo-1" }),
    );

    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(within(github).queryByText(/octo-1/u)).toBeNull(),
    );
    expect(environmentB.reads()).toBe(1);
  });

  describe("an Unlink that answers after the person left", () => {
    const UNLINKED = `unlinked ${GITHUB_SELECTION_VERSION}`;

    /** The page beside the env-b probe, with Unlink held; the page can be dropped. */
    async function holdUnlink() {
      const world = newWorld([githubAccount(1, {})]);
      world.personLinked = true;
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const harness = mountGithub(world, "editor", [], []);
      // Keep the inactive read through remount, as in the app's cache window.
      harness.queryClient.setQueryDefaults(
        connectorServicesEnvironmentKey("env-a"),
        { gcTime: Infinity },
      );
      const environmentB = answerEnvironmentB(harness, world);
      harness.cloudResponses.set(
        `POST ${GITHUB_PATHS.unlink}`,
        () => held.promise,
      );
      const signIn = controlTeamSignIn(harness);
      const tree = (page: boolean) => (
        <>
          {page ? (
            <>
              <EnvironmentMcpServersPage />
              <EnvironmentAViewAllowed />
            </>
          ) : null}
          <EnvironmentBPerson />
        </>
      );
      const view = render(tree(true), { wrapper: harness.Wrapper });
      const github = await githubItem();
      const person = await screen.findByTestId("env-b-person");
      expect(person.textContent).toBe(`linked ${GITHUB_SELECTION_VERSION}`);
      fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Unlink",
        }),
      );
      await waitFor(() =>
        expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(1),
      );
      return {
        harness,
        environmentB,
        person,
        signIn,
        dropPage: () => view.rerender(tree(false)),
        showPage: () => view.rerender(tree(true)),
        world,
        answer: () => {
          world.personLinked = false;
          held.resolve(json(200, { status: "unlinked" }));
        },
      };
    }

    it("refetches mounted env-b without marking the unobserved env-a read refused on remount", async () => {
      const {
        harness,
        environmentB,
        person,
        world,
        dropPage,
        showPage,
        answer,
      } = await holdUnlink();
      dropPage();

      answer();

      await waitFor(() => expect(person.textContent).toBe(UNLINKED));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(environmentB.reads()).toBe(2);
      expect(screen.getByTestId("env-b-person")).toBe(person);
      const nextRead = Promise.withResolvers<EnvironmentTransportAnswer>();
      harness.cloudResponses.set(
        `GET ${CONNECTOR_SERVICES_PATH}`,
        () => nextRead.promise,
      );
      showPage();

      expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
      expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
      nextRead.resolve(githubServicesAnswer(world.accounts, world));
      expect(
        await within(await githubItem()).findByRole("button", {
          name: "Link my account",
        }),
      ).toBeTruthy();
      expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    });

    it("leaves every environment's read alone when the sign-in changed mid-Unlink", async () => {
      const { harness, environmentB, signIn, answer } = await holdUnlink();
      signIn.switchTo("another-user");
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      const reads = environmentB.reads();

      answer();

      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      expect(environmentB.reads()).toBe(reads);
      expect(
        harness.queryClient
          .getQueryCache()
          .findAll({ queryKey: ["environment", "connector-services"] })
          .filter((query) => query.state.isInvalidated),
      ).toEqual([]);
    });
  });

  it("says it couldn't unlink and keeps the link when the unlink fails", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () =>
      json(503, {}),
    );
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(within(github).getByRole("button", { name: "Unlink" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Unlink",
      }),
    );

    expect(
      await within(github).findByText("Couldn't unlink. Try again."),
    ).toBeTruthy();
    expect(within(github).getByRole("button", { name: "Unlink" })).toBeTruthy();
  });

  it.each([
    { state: "connected", account: githubAccount(1, {}) },
    {
      state: "suspended",
      account: githubAccount(1, {
        status: "disconnected",
        statusReason: "github_installation_suspended",
      }),
    },
  ])(
    "disconnects one $state account with its own generation and revision, reads again and moves focus",
    async ({ account }) => {
      const world = newWorld([account, githubAccount(2, {})]);
      const harness = mountGithub(world, "editor", [], []);
      const target = world.accounts[0];
      harness.cloudResponses.set(
        `POST ${GITHUB_PATHS.disconnect(target.linkId)}`,
        () => {
          world.accounts = world.accounts.filter(
            (account) => account.linkId !== target.linkId,
          );
          return json(200, { status: "disconnected" });
        },
      );
      renderPage(harness);
      const github = await githubItem();
      const reads = servicesReads(harness);

      fireEvent.click(
        within(github).getByRole("button", { name: "Disconnect octo-1" }),
      );

      await waitFor(() =>
        expect(
          posts(harness, GITHUB_PATHS.disconnect(target.linkId)),
        ).toHaveLength(1),
      );
      expect(
        posts(harness, GITHUB_PATHS.disconnect(target.linkId))[0].body,
      ).toEqual({
        ownershipGeneration: target.ownershipGeneration,
        revision: target.revision,
      });
      await waitFor(() =>
        expect(servicesReads(harness)).toBeGreaterThan(reads),
      );
      await waitFor(() =>
        expect(within(github).queryByText(/octo-1/u)).toBeNull(),
      );
      expect(accountItem(github, "octo-2")).toBeTruthy();
      // The removed row's button is gone, so focus lands on the row's Connect another account.
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(github).getByRole("button", {
            name: "Connect another account",
          }),
        ),
      );
    },
  );

  it("says the connection changed after a 409 revision_conflict on a disconnect and keeps the account", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(
      `POST ${GITHUB_PATHS.disconnect(world.accounts[0].linkId)}`,
      () => json(409, { code: "revision_conflict" }),
    );
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Disconnect octo-1" }),
    );

    expect(
      await within(github).findByText(
        "The GitHub connection changed. Try again.",
      ),
    ).toBeTruthy();
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });
});

describe("GitHub Connect over the return wire", () => {
  /** Every value a press holds privately: none may reach the cache, a mutation or the page. */
  function leaked(harness: TeamPageHarness): string {
    return JSON.stringify([
      document.body.textContent,
      harness.queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
      harness.queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ]);
  }

  it.each([
    {
      title: "the capability list lacks github",
      overrides: { providers: PROVIDERS_WITHOUT_GITHUB },
      released: false,
    },
    {
      title: "the capability read is not found",
      overrides: { capabilities: () => wireRefusal(404, "not_found", null) },
      released: false,
    },
    {
      title: "the capability read is unavailable",
      overrides: { capabilities: () => wireJson(503, {}) },
      released: false,
    },
    {
      title: "the fresh read answers the released shape",
      overrides: {},
      released: true,
    },
  ] as const)(
    "prepares and starts nothing and opens nothing when $title",
    async ({ overrides, released }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        overrides,
      );
      renderPage(harness);
      const github = await githubItem();
      const reads = servicesReads(harness);
      world.released = released;

      fireEvent.click(
        within(github).getByRole("button", { name: CONNECT_ANOTHER }),
      );

      // The press reads the list fresh with GitHub's capability, so a gate
      // that never ran cannot pass for a refusal.
      await waitFor(() =>
        expect(servicesReads(harness)).toBeGreaterThan(reads),
      );
      for (const read of requestsTo(
        harness,
        "GET",
        CONNECTOR_SERVICES_PATH,
      ).slice(reads))
        expect(carriesGithubCapability(read)).toBe(true);
      if (!released) {
        await waitFor(() => expect(wire.capabilityReads()).toBeGreaterThan(0));
        await waitFor(() =>
          expect(topConnect(github)).toHaveProperty("disabled", false),
        );
      }
      expect(wire.prepares()).toEqual([]);
      expect(wire.starts()).toEqual([]);
      expect(runtime.opened).toEqual([]);
      expect(runtime.saved()).toEqual([]);
    },
  );

  it("prepares nothing when the rendered selection version moved before the press", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    world.selectionVersion = MOVED_SELECTION_VERSION;

    fireEvent.click(
      within(github).getByRole("button", { name: CONNECT_ANOTHER }),
    );

    expect(await within(github).findByText(CHANGED_LINE)).toBeTruthy();
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it.each([
    { purpose: "install", part: "events", button: CONNECT_ANOTHER },
    { purpose: "person-link", part: "person", button: "Link my account" },
  ] as const)(
    "prepares and starts one $purpose attempt with its exact selection and the github-connect capability, with one account already connected",
    async ({ purpose, part, button }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        {},
      );
      renderPage(harness);
      const github = await githubItem();
      const requestStart = harness.cloudRequests.length;

      fireEvent.click(within(github).getByRole("button", { name: button }));

      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expect(runtime.launchPaths).toEqual([LAUNCH_PATH]);
      expect(connectorReturnSteps(harness, requestStart)).toEqual([
        "GET capabilities",
        "POST github/prepare",
        "POST github/start",
      ]);
      const prepared = wire.prepares().at(0);
      const started = wire.starts().at(0);
      expect(prepared?.attemptId).toMatch(ATTEMPT_ID);
      expect(prepared?.body).toEqual({
        attemptId: prepared?.attemptId,
        challenge: verifierShape,
        scheme: "traycer-dev",
        purpose,
        selection: githubSelection(rowOf(world), part),
      });
      expect(started?.body).toEqual({
        attemptId: prepared?.attemptId,
        verifier: verifierShape,
      });
      expect(started?.body.verifier).not.toBe(prepared?.body.challenge);
      // The list read this press began from, the prepare and the start all
      // carry GitHub's capability.
      for (const sent of [
        ...requestsTo(harness, "GET", CONNECTOR_SERVICES_PATH).slice(-1),
        ...requestsTo(harness, "POST", GITHUB_RETURN_PATHS.prepare),
        ...requestsTo(harness, "POST", GITHUB_RETURN_PATHS.start),
      ])
        expect(carriesGithubCapability(sent)).toBe(true);
      expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
      for (const name of ["Refresh", "Copy link", "Cancel"])
        expect(within(github).getByRole("button", { name })).toBeTruthy();
      // No access-token form on any GitHub path.
      expect(screen.queryByLabelText(/token/iu)).toBeNull();
      const [saved] = runtime.saved();
      expect(saved).toMatchObject({
        attemptId: prepared?.attemptId,
        provider: "github",
        phaseId: WIRE_PHASE_ID,
      });
      expect(JSON.stringify(saved)).not.toContain(WIRE_LAUNCH_NONCE);
      expect(JSON.stringify(saved)).not.toContain(GITHUB_AUTHORIZE_URL);
      const verifier = String(started?.body.verifier);
      for (const secret of [
        GITHUB_AUTHORIZE_URL,
        WIRE_LAUNCH_NONCE,
        verifier,
        RECEIPT,
      ])
        expect(leaked(harness)).not.toContain(secret);
    },
  );

  it("starts one attempt for two quick presses of Connect another account", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    const add = within(github).getByRole("button", { name: CONNECT_ANOTHER });

    fireEvent.click(add);
    fireEvent.click(add);

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);
  });

  describe.each([
    { stage: "capabilities" },
    { stage: "prepare" },
    { stage: "start" },
    { stage: "status" },
  ] as const)(
    "a $stage refused with 409 connector_app_update_required",
    ({ stage }) => {
      const refused = () =>
        wireRefusal(409, "connector_app_update_required", null);
      const overrides = (): Partial<ConnectorReturnWireOptions> => {
        switch (stage) {
          case "capabilities":
            return { capabilities: refused };
          case "prepare":
            return { prepare: refused };
          case "start":
            return { start: refused };
          case "status":
            return {
              attempt: (_call, operation) =>
                operation === "status" ? refused() : null,
            };
        }
      };

      it.each([
        { purpose: "install", button: CONNECT_ANOTHER },
        { purpose: "person-link", button: "Link my account" },
      ] as const)(
        "shows only the update line for $purpose",
        async ({ button }) => {
          const world = newWorld([githubAccount(1, {})]);
          const { harness, runtime } = await mountGithubReturns(
            world,
            "editor",
            overrides(),
          );
          renderPage(harness);
          const github = await githubItem();

          fireEvent.click(within(github).getByRole("button", { name: button }));
          if (stage === "status") {
            await waitFor(() =>
              expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
            );
            act(() => {
              refreshConnectorReturns();
            });
          }

          expect(await within(github).findByText(UPDATE_LINE)).toBeTruthy();
          if (stage !== "status") expect(runtime.opened).toEqual([]);
          expect(screen.queryByLabelText(/token/iu)).toBeNull();
        },
      );
    },
  );

  it.each([
    {
      answer: "is lost to the transport",
      start: () => Promise.reject(new Error("The transport did not answer.")),
    },
    {
      answer: "answers a coded internal_error HTTP 503",
      start: () => wireJson(503, { code: "internal_error" }),
    },
    { answer: "answers a bare HTTP 503", start: () => wireJson(503, {}) },
    {
      answer: "answers a fully typed internal_error HTTP 503",
      start: () =>
        wireJson(503, {
          statusCode: 503,
          error: "unavailable",
          code: "internal_error",
        }),
    },
  ])(
    "reads the attempt's status once and sends no second start when the start $answer",
    async ({ start }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        { start },
      );
      renderPage(harness);
      const github = await githubItem();

      fireEvent.click(topConnect(github));

      await waitFor(() =>
        expect(wire.attemptCalls().map((call) => call.operation)).toEqual([
          "status",
          "cancel",
        ]),
      );
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      const attemptId = wire.prepares().at(0)?.attemptId;
      if (attemptId === undefined || attemptId === null)
        throw new Error("No attempt was prepared.");
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toHaveLength(1);
      expect(
        requestsTo(harness, "POST", GITHUB_RETURN_PATHS.status(attemptId)),
      ).toHaveLength(1);
      expect(runtime.opened).toEqual([]);
    },
  );

  it.each([
    {
      title: "an unanswered prepare",
      prepare: () => Promise.reject(new Error("The transport did not answer.")),
    },
    { title: "a bare HTTP 503", prepare: () => wireJson(503, {}) },
    {
      title: "a fully typed internal_error 503",
      prepare: () =>
        wireJson(503, {
          statusCode: 503,
          error: "unavailable",
          code: "internal_error",
        }),
    },
  ])(
    "sends no start and opens nothing after $title on the prepare",
    async ({ prepare }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        { prepare },
      );
      renderPage(harness);
      const github = await githubItem();

      fireEvent.click(topConnect(github));

      await waitFor(() => expect(wire.prepares()).toHaveLength(1));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      act(() => {
        refreshConnectorReturns();
      });
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toEqual([]);
      expect(runtime.opened).toEqual([]);
    },
  );

  it("says the browser could not be opened, keeps the attempt waiting and starts nothing again", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      { launch: "rejects" },
    );
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(topConnect(github));

    expect(
      await within(github).findByText("Couldn't open your browser. Try again."),
    ).toBeTruthy();
    expect(runtime.opened).toEqual([]);
    expect(within(github).getByText(WAITING_LINE)).toBeTruthy();
    expect(
      within(github).getByRole("button", { name: "Copy link" }),
    ).toBeTruthy();
    act(() => {
      refreshConnectorReturns();
    });
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);
  });

  it.each([
    {
      code: "connector_access_denied",
      line: DENIED_LINE,
    },
    { code: "connector_state_expired", line: EXPIRED_LINE },
    { code: "revision_conflict", line: CHANGED_LINE },
  ] as const)(
    "shows the approved line for a refused $code result",
    async ({ code, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(world, "editor", {
        attempt: (call, operation) =>
          operation === "status"
            ? wireEnvelope(
                call,
                { kind: "refused", code, reason: null },
                WIRE_PHASE_ID,
              )
            : null,
      });
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(
        within(github).getByRole("button", { name: CONNECT_ANOTHER }),
      );
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

      act(() => {
        refreshConnectorReturns();
      });

      expect(await within(github).findByText(line)).toBeTruthy();
      expect(within(github).queryByText(WAITING_LINE)).toBeNull();
    },
  );

  it.each([
    {
      title: "a mismatching linked account",
      code: "github_identity_mismatch",
      field: { linkedLogin: "octo-1" },
      line: "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.", // S12
    },
    {
      title: "a non-owner",
      code: "github_owner_required",
      field: { accountLogin: "octo-9" },
      line: "Only an owner of octo-9 on GitHub can connect it here.", // S13
    },
    {
      title: "a mismatch without its login",
      code: "github_identity_mismatch",
      field: {},
      line: FAILED_LINE,
    },
    {
      title: "a non-owner without its account",
      code: "github_owner_required",
      field: {},
      line: "Only an owner of this account on GitHub can connect it here.",
    },
  ] as const)(
    "shows $title with its login from the browser return, or the generic line without it",
    async ({ code, field, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime, wire } = await mountGithubReturns(
        world,
        "editor",
        {
          attempt: (call, operation) =>
            operation === "redeem"
              ? wireEnvelope(
                  call,
                  { kind: "refused", code, reason: null, ...field },
                  WIRE_PHASE_ID,
                )
              : null,
        },
      );
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(topConnect(github));
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      const attemptId = wire.prepares().at(0)?.attemptId;
      if (attemptId === undefined || attemptId === null)
        throw new Error("No attempt was prepared.");

      act(() => {
        deliverConnectorReturn({ attemptId, receipt: RECEIPT });
      });

      expect(await within(github).findByText(line)).toBeTruthy();
    },
  );

  it.each([
    {
      code: "github_identity_mismatch",
      field: { linkedLogin: "octo-7" },
      login: "octo-7",
      line: FAILED_LINE,
    },
    {
      code: "github_owner_required",
      field: { accountLogin: "octo-9" },
      login: "octo-9",
      line: "Only an owner of this account on GitHub can connect it here.",
    },
  ] as const)(
    "never shows a login a status read carries for $code",
    async ({ code, field, login, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(world, "editor", {
        attempt: (call, operation) =>
          operation === "status"
            ? wireEnvelope(
                call,
                { kind: "refused", code, reason: null, ...field },
                WIRE_PHASE_ID,
              )
            : null,
      });
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(topConnect(github));
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

      act(() => {
        refreshConnectorReturns();
      });

      expect(await within(github).findByText(line)).toBeTruthy();
      // The login is one the page never shows otherwise.
      expect(document.body.textContent).not.toContain(login);
    },
  );
});

describe("the readback of a GitHub result", () => {
  const COMMITTED = githubAccount(2, { revision: 6 });

  function renderVisit(harness: TeamPageHarness) {
    const onReturn = vi.fn<(connected: boolean) => void>();
    const onConnected =
      vi.fn<
        (eventsInstallKey: string | null, github: GithubChoice | null) => void
      >();
    const visit = {
      environmentId: "env-a",
      catalogueId: "github",
      onReturn,
      onConnected,
    };
    render(<EnvironmentMcpServersPage visit={visit} />, {
      wrapper: harness.Wrapper,
    });
    return { onReturn, onConnected };
  }

  /**
   * A visit that pressed Connect once. The attempt's status answers `result`
   * and moves the world to `fresh`, so a list read that began earlier cannot
   * hold the committed account.
   */
  async function pressedVisit(
    world: World,
    result: unknown,
    fresh: () => void,
  ) {
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) => {
        if (operation !== "status") return null;
        fresh();
        return wireEnvelope(call, result, WIRE_PHASE_ID);
      },
    });
    const visit = renderVisit(harness);
    fireEvent.click(
      await screen.findByRole("button", {
        name: /^Connect( another account)?$/u,
      }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    return { harness, ...visit };
  }

  it("returns the exact committed account once, only after a read that began after the result agrees, and accepts a later revision", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const later = { ...COMMITTED, revision: 7 };
    const { harness, onConnected, onReturn } = await pressedVisit(
      world,
      githubConnectedResult(COMMITTED),
      () => {
        world.accounts = [githubAccount(1, {}), later];
      },
    );
    expect(onConnected).not.toHaveBeenCalled();
    const reads = servicesReads(harness);

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(servicesReads(harness)).toBeGreaterThan(reads);
    expect(onConnected).toHaveBeenCalledWith(COMMITTED.installKey, {
      kind: "connected",
      linkId: COMMITTED.linkId,
      ownershipGeneration: COMMITTED.ownershipGeneration,
      revision: COMMITTED.revision,
      installKey: COMMITTED.installKey,
    });
    expect(onReturn).not.toHaveBeenCalled();
    // A further return reads nothing and calls nothing again.
    act(() => {
      refreshConnectorReturns();
    });
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      title: "another link",
      held: { ...COMMITTED, linkId: "99999999-0000-4000-8000-000000000009" },
    },
    {
      title: "another ownership generation",
      held: {
        ...COMMITTED,
        ownershipGeneration: "99999999-0000-4000-8000-000000000008",
      },
    },
    {
      title: "another install key",
      held: { ...COMMITTED, installKey: `github:${"9".repeat(64)}` },
    },
    { title: "a lower revision", held: { ...COMMITTED, revision: 5 } },
    {
      title: "an account that is not connected",
      held: {
        ...COMMITTED,
        status: "disconnected",
        statusReason: "github_reproving",
      } as const,
    },
  ])(
    "does not accept a result when the fresh read holds $title",
    async ({ held }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, onConnected, onReturn } = await pressedVisit(
        world,
        githubConnectedResult(COMMITTED),
        () => {
          world.accounts = [githubAccount(1, {}), held];
        },
      );
      const reads = servicesReads(harness);

      act(() => {
        refreshConnectorReturns();
      });

      expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
      expect(servicesReads(harness)).toBeGreaterThan(reads);
      expect(onConnected).not.toHaveBeenCalled();
      expect(onReturn).not.toHaveBeenCalled();
    },
  );

  it("does not accept a matching row that was cached before the result when the fresh read no longer holds it", async () => {
    // The cache already shows the account; the attempt's own read must not trust it.
    const world = newWorld([githubAccount(1, {}), COMMITTED]);
    const { harness, onConnected } = await pressedVisit(
      world,
      githubConnectedResult(COMMITTED),
      () => {
        world.accounts = [githubAccount(1, {})];
      },
    );
    const reads = servicesReads(harness);

    act(() => {
      refreshConnectorReturns();
    });

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    expect(servicesReads(harness)).toBeGreaterThan(reads);
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("records a request waiting for approval without connecting it or calling back", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, onConnected } = await pressedVisit(
      world,
      GITHUB_AWAITING_RESULT,
      () => {
        world.accounts = [
          githubAccount(1, {}),
          githubAccount(2, {
            status: "awaiting_approval",
            statusReason: "github_install_requested",
          }),
        ];
      },
    );
    const reads = servicesReads(harness);

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() =>
      expect(accountItem(document.body, "octo-2").textContent).toContain(
        "Waiting for a GitHub owner", // S1
      ),
    );
    expect(servicesReads(harness)).toBeGreaterThan(reads);
    expect(
      within(accountItem(document.body, "octo-2")).queryByText("Connected"),
    ).toBeNull();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("labels a connected account by its matching login, or by the approved fallback when GitHub names none", async () => {
    const unnamed = githubAccount(2, { revision: 6, accountLogin: null });
    const world = newWorld([githubAccount(1, {})]);
    const { onConnected } = await pressedVisit(
      world,
      githubConnectedResult(unnamed),
      () => {
        world.accounts = [githubAccount(1, {}), unnamed];
      },
    );

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    const page = document.body.textContent;
    expect(page).toContain("GitHub account"); // S10
    for (const never of [
      unnamed.linkId,
      unnamed.installKey ?? "",
      GITHUB_AUTHORIZE_URL,
    ])
      expect(page).not.toContain(never);
  });
});

describe("the person link over the return wire", () => {
  async function pressedLink(world: World, result: unknown, fresh: () => void) {
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) => {
        if (operation !== "status") return null;
        fresh();
        return wireEnvelope(call, result, WIRE_PHASE_ID);
      },
    });
    renderPage(harness);
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", { name: "Link my account" }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    return { harness, github };
  }

  it("believes a link only when the fresh read says linked on a moved selection version", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { github } = await pressedLink(world, GITHUB_LINKED_RESULT, () => {
      world.personLinked = true;
      world.selectionVersion = MOVED_SELECTION_VERSION;
    });

    act(() => {
      refreshConnectorReturns();
    });

    expect(
      await within(github).findByRole("button", { name: "Unlink" }),
    ).toBeTruthy();
    expect(
      within(github).queryByRole("button", { name: "Link my account" }),
    ).toBeNull();
  });

  it.each([
    {
      title: "linked on the same selection version",
      result: GITHUB_LINKED_RESULT,
      line: CHANGED_LINE,
      fresh: (world: World) => {
        world.personLinked = true;
      },
    },
    {
      title: "unlinked in the viewer's own read",
      result: GITHUB_LINKED_RESULT,
      line: CHANGED_LINE,
      fresh: (world: World) => {
        world.selectionVersion = MOVED_SELECTION_VERSION;
      },
    },
    {
      // A person link never takes a connected result: the attempt is not ready.
      title: "a connected result",
      result: githubConnectedResult(githubAccount(2, {})),
      line: FAILED_LINE,
      fresh: (world: World) => {
        world.personLinked = true;
        world.selectionVersion = MOVED_SELECTION_VERSION;
      },
    },
  ])("does not accept a link for $title", async ({ result, fresh, line }) => {
    const world = newWorld([githubAccount(1, {})]);
    const { github } = await pressedLink(world, result, () => fresh(world));

    act(() => {
      refreshConnectorReturns();
    });

    expect(await within(github).findByText(line)).toBeTruthy();
  });

  it("does not accept a linked result for an install", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) =>
        operation === "status"
          ? wireEnvelope(call, GITHUB_LINKED_RESULT, WIRE_PHASE_ID)
          : null,
    });
    renderPage(harness);
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", { name: CONNECT_ANOTHER }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    act(() => {
      refreshConnectorReturns();
    });

    expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
  });

  it("holds Link my account and the other Connect while an attempt waits, so no second attempt starts", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    fireEvent.click(topConnect(github));
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    const link = within(github).getByRole("button", {
      name: "Link my account",
    });

    expect(link).toHaveProperty("disabled", true);
    expect(topConnect(github)).toHaveProperty("disabled", true);
    fireEvent.click(link);

    expect(wire.prepares()).toHaveLength(1);
    expect(runtime.opened).toHaveLength(1);
    expect(within(github).getByText(WAITING_LINE)).toBeTruthy();
  });
});

describe("the GitHub account picker over the return wire", () => {
  const CANDIDATES = [githubCandidate(1), githubCandidate(2)];

  async function mountPicker(
    world: World,
    options: Partial<ConnectorReturnWireOptions>,
  ) {
    const returns = await mountGithubReturns(world, "editor", options);
    renderPage(returns.harness);
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", {
        name: /^Connect( another account)?$/u,
      }),
    );
    await waitFor(() =>
      expect(returns.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    const attemptId = returns.wire.prepares().at(0)?.attemptId;
    if (attemptId === undefined || attemptId === null)
      throw new Error("No attempt was prepared.");
    act(() => {
      deliverConnectorReturn({ attemptId, receipt: RECEIPT });
    });
    return { ...returns, github, attemptId };
  }

  function chooseCalls(wire: ConnectorReturnWire) {
    return wire.attemptCalls().filter((call) => call.operation === "choose");
  }

  it("offers one button per account login, with no type, id or link", async () => {
    const world = newWorld([]);
    const { github, harness } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });

    expect(
      await within(github).findByRole("heading", {
        name: "Choose a GitHub account",
      }),
    ).toBeTruthy();
    for (const candidate of CANDIDATES)
      expect(
        within(github).getByRole("button", { name: candidate.accountLogin }),
      ).toBeTruthy();
    expect(
      within(github).getByRole("button", { name: "Another account" }),
    ).toBeTruthy();
    expect(within(github).getByRole("button", { name: "Cancel" })).toBeTruthy();
    const page = JSON.stringify([
      document.body.textContent,
      harness.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ]);
    for (const hidden of [
      CANDIDATES[0].accountType,
      CANDIDATES[0].installationId,
      GITHUB_AUTHORIZE_URL,
      RECEIPT,
    ])
      expect(page).not.toContain(hidden);
  });

  it("chooses an account with its installation and the current phase", async () => {
    const world = newWorld([]);
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });

    fireEvent.click(
      await within(github).findByRole("button", {
        name: CANDIDATES[1].accountLogin,
      }),
    );

    await waitFor(() => expect(chooseCalls(wire)).toHaveLength(1));
    expect(chooseCalls(wire)[0].body).toEqual({
      verifier: verifierShape,
      phaseId: WIRE_PHASE_ID,
      choice: { kind: "github", installationId: CANDIDATES[1].installationId },
    });
  });

  it("sends the github-another choice only when another account is allowed", async () => {
    const world = newWorld([]);
    const allowed = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });
    fireEvent.click(
      await within(allowed.github).findByRole("button", {
        name: "Another account",
      }),
    );
    await waitFor(() => expect(chooseCalls(allowed.wire)).toHaveLength(1));
    expect(chooseCalls(allowed.wire)[0].body).toEqual({
      verifier: verifierShape,
      phaseId: WIRE_PHASE_ID,
      choice: { kind: "github-another" },
    });
  });

  it("disables every choice and shows progress while a choice is pending, keeping the labels and Cancel", async () => {
    const world = newWorld([]);
    const held = Promise.withResolvers<void>();
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) => {
        if (operation === "redeem")
          return wireEnvelope(
            call,
            githubChooseResult(CANDIDATES, true),
            WIRE_PHASE_ID,
          );
        if (operation === "choose")
          return held.promise.then(() =>
            wireEnvelope(call, { kind: "waiting" }, WIRE_PHASE_ID),
          );
        return null;
      },
    });
    const heading = await within(github).findByRole("heading", {
      name: "Choose a GitHub account",
    });
    const picker = heading.parentElement;
    if (!picker) throw new Error("No picker controls.");
    expect(picker.querySelectorAll(SPINNER)).toHaveLength(0);

    fireEvent.click(
      within(github).getByRole("button", { name: CANDIDATES[0].accountLogin }),
    );

    await waitFor(() => expect(chooseCalls(wire)).toHaveLength(1));
    await waitFor(() =>
      expect(picker.querySelectorAll(SPINNER)).toHaveLength(1),
    );
    for (const name of [
      CANDIDATES[0].accountLogin,
      CANDIDATES[1].accountLogin,
      "Another account",
    ])
      expect(within(github).getByRole("button", { name })).toHaveProperty(
        "disabled",
        true,
      );
    expect(
      within(github).getByRole("button", { name: "Cancel" }),
    ).toHaveProperty("disabled", false);

    held.resolve();
    await waitFor(() =>
      expect(picker.querySelectorAll(SPINNER)).toHaveLength(0),
    );
    expect(chooseCalls(wire)).toHaveLength(1);
  });

  it("shows no Another account button when it is not allowed", async () => {
    const world = newWorld([]);
    const { github } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, false),
              WIRE_PHASE_ID,
            )
          : null,
    });

    await within(github).findByRole("heading", {
      name: "Choose a GitHub account",
    });
    expect(
      within(github).queryByRole("button", { name: "Another account" }),
    ).toBeNull();
  });

  it("cancels the attempt from the picker", async () => {
    const world = newWorld([]);
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });

    // The waiting row has its own Cancel: act on the picker's, once it shows.
    await within(github).findByRole("heading", {
      name: "Choose a GitHub account",
    });
    fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    expect(chooseCalls(wire)).toEqual([]);
  });

  it("shows no picker and sends no choice for an empty list that allows no other account, and reads the attempt back instead", async () => {
    const world = newWorld([]);
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(call, githubChooseResult([], false), WIRE_PHASE_ID)
          : null,
    });
    const operations = () => wire.attemptCalls().map((call) => call.operation);

    // The unreadable answer is uncertain, so the attempt is read back.
    await waitFor(() =>
      expect(operations().slice(0, 2)).toEqual(["redeem", "status"]),
    );
    expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
    expect(
      within(github).queryByRole("heading", {
        name: "Choose a GitHub account",
      }),
    ).toBeNull();
    expect(chooseCalls(wire)).toEqual([]);
  });

  it("sends nothing from a picker whose phase a status read has moved", async () => {
    const world = newWorld([]);
    let moved = false;
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) => {
        if (operation === "redeem")
          return wireEnvelope(
            call,
            githubChooseResult(CANDIDATES, true),
            WIRE_PHASE_ID,
          );
        if (operation === "status" && moved)
          return wireEnvelope(call, { kind: "waiting" }, NEXT_PHASE_ID);
        return null;
      },
    });
    const stale = await within(github).findByRole("button", {
      name: CANDIDATES[0].accountLogin,
    });
    moved = true;

    act(() => {
      refreshConnectorReturns();
    });
    await waitFor(() =>
      expect(
        within(github).queryByRole("heading", {
          name: "Choose a GitHub account",
        }),
      ).toBeNull(),
    );
    fireEvent.click(stale);

    expect(chooseCalls(wire)).toEqual([]);
  });
});

describe("a GitHub start refused after the page unmounted", () => {
  /** Presses Connect with the start held, drops the page, then answers the start. */
  async function refuseAfterUnmount(refused: () => EnvironmentTransportAnswer) {
    const world = newWorld([githubAccount(1, {})]);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const { harness, wire } = await mountGithubReturns(world, "editor", {
      start: () => held.promise,
    });
    // Keep the inactive read through remount, as in the app's cache window.
    harness.queryClient.setQueryDefaults(
      connectorServicesEnvironmentKey("env-a"),
      { gcTime: Infinity },
    );
    // A sibling reader stays mounted, so dropping the page is not the last services listener leaving.
    answerEnvironmentB(harness, world);
    const tree = (page: boolean) => (
      <>
        {page ? (
          <>
            <EnvironmentMcpServersPage />
            <EnvironmentAViewAllowed />
          </>
        ) : null}
        <EnvironmentBPerson />
      </>
    );
    const view = render(tree(true), { wrapper: harness.Wrapper });
    fireEvent.click(topConnect(await githubItem()));
    await waitFor(() => expect(wire.starts()).toHaveLength(1));
    const retained = environmentARead(harness);
    view.rerender(tree(false));
    expect(environmentARead(harness)).toBe(retained);

    held.resolve(refused());

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const nextRead = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      () => nextRead.promise,
    );
    return {
      harness,
      wire,
      showPage: () => {
        view.rerender(tree(true));
        expect(environmentARead(harness)).toBe(retained);
      },
      finish: () =>
        nextRead.resolve(githubServicesAnswer(world.accounts, world)),
    };
  }

  it("keeps the unobserved env-a read for an ordinary refusal such as revision_conflict, so a remount does not read as refused", async () => {
    const { wire, showPage, finish } = await refuseAfterUnmount(() =>
      wireRefusal(409, "revision_conflict", null),
    );

    showPage();

    expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
    expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
    finish();
    expect(
      await within(await githubItem()).findByRole("button", {
        name: "Link my account",
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/Couldn't read/u)).toBeNull();
    expect(wire.starts()).toHaveLength(1);
  });

  it.each([
    { code: "environment_action_forbidden", status: 403 },
    { code: "connector_authority_changed", status: 409 },
    { code: "forbidden", status: 403 },
  ] as const)(
    "still retires the unobserved env-a read for the access denial $code, so a remount does not trust it",
    async ({ code, status }) => {
      const { harness, showPage, finish } = await refuseAfterUnmount(() =>
        wireRefusal(status, code, null),
      );
      await deniedUnobservedRead(harness);

      showPage();

      expect(screen.getByTestId("env-a-view").textContent).toBe("refused");
      finish();
    },
  );

  /** Mounts the page beside the env-a probe and answers a GitHub start with an access refusal. */
  async function refuseStartWhileMounted(
    afterStart: (harness: TeamPageHarness, world: World) => void,
  ) {
    const world = newWorld([githubAccount(1, {})]);
    // The start runs only after the page's reads settled, so `harness` is assigned by then.
    const { harness } = await mountGithubReturns(world, "editor", {
      start: () => {
        afterStart(harness, world);
        return wireRefusal(403, "environment_action_forbidden", null);
      },
    });
    // The services read retries a failure once; retry at once so the settled state is reached.
    harness.queryClient.setQueryDefaults(
      connectorServicesEnvironmentKey("env-a"),
      { retryDelay: 0 },
    );
    render(
      <>
        <EnvironmentMcpServersPage />
        <EnvironmentAViewAllowed />
      </>,
      { wrapper: harness.Wrapper },
    );
    const github = await githubItem();
    fireEvent.click(topConnect(github));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    return { github };
  }

  it("shows the read denied when a GitHub start is refused for access while the page is still mounted and no newer list replaced it", async () => {
    // The refresh the refusal triggers fails transiently, so nothing newer and successful supersedes the denial.
    let failedReads = 0;
    await refuseStartWhileMounted((page) => {
      page.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
        failedReads += 1;
        return json(503, {});
      });
    });

    // The refusal's refresh read and its one retry both failed and nothing replaced them.
    await waitFor(() => expect(failedReads).toBe(2));
    await waitFor(() =>
      expect(screen.getByTestId("env-a-view").textContent).toBe("refused"),
    );
  });

  it("lets a newer successful list replace the denial after a mounted access refusal", async () => {
    // The refresh the refusal triggers answers with changed account data.
    const { github } = await refuseStartWhileMounted((_page, world) => {
      world.accounts = [githubAccount(1, {}), githubAccount(2, {})];
    });

    await waitFor(() => expect(accountItem(github, "octo-2")).toBeTruthy());
    expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
  });

  describe.each([
    { removal: "Unlink", person: true },
    { removal: "Disconnect", person: false },
  ] as const)(
    "a $removal refused after the page unmounted",
    ({ removal, person }) => {
      /** Presses the removal with its answer held, drops the page, then answers it. */
      async function refuseRemovalAfterUnmount(
        refused: EnvironmentTransportAnswer,
      ) {
        const world = newWorld([githubAccount(1, {})]);
        world.personLinked = person;
        const held = Promise.withResolvers<EnvironmentTransportAnswer>();
        const harness = mountGithub(world, "editor", [], []);
        harness.queryClient.setQueryDefaults(
          connectorServicesEnvironmentKey("env-a"),
          { gcTime: Infinity },
        );
        const path = person
          ? GITHUB_PATHS.unlink
          : GITHUB_PATHS.disconnect(world.accounts[0].linkId);
        harness.cloudResponses.set(`POST ${path}`, () => held.promise);
        // A sibling reader stays mounted, so dropping the page is not the last services listener leaving.
        answerEnvironmentB(harness, world);
        const tree = (page: boolean) => (
          <>
            {page ? (
              <>
                <EnvironmentMcpServersPage />
                <EnvironmentAViewAllowed />
              </>
            ) : null}
            <EnvironmentBPerson />
          </>
        );
        const view = render(tree(true), { wrapper: harness.Wrapper });
        const github = await githubItem();
        if (person) {
          fireEvent.click(
            within(github).getByRole("button", { name: "Unlink" }),
          );
          fireEvent.click(
            within(await screen.findByRole("dialog")).getByRole("button", {
              name: "Unlink",
            }),
          );
        } else {
          fireEvent.click(
            within(github).getByRole("button", { name: "Disconnect octo-1" }),
          );
        }
        await waitFor(() => expect(posts(harness, path)).toHaveLength(1));
        const retained = environmentARead(harness);
        view.rerender(tree(false));
        expect(environmentARead(harness)).toBe(retained);

        held.resolve(refused);

        await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
        await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
        return {
          harness,
          showPage: () => {
            view.rerender(tree(true));
            expect(environmentARead(harness)).toBe(retained);
          },
        };
      }

      it.each([401, 403])(
        "denies the unobserved env-a read for a %i, so a remount does not trust it",
        async (status) => {
          const { harness, showPage } = await refuseRemovalAfterUnmount(
            json(status, {}),
          );
          await deniedUnobservedRead(harness);

          showPage();

          expect(screen.getByTestId("env-a-view").textContent).toBe("refused");
        },
      );

      it(`keeps the unobserved env-a read for a 503, so a remount still shows the account to ${removal.toLowerCase()}`, async () => {
        const { showPage } = await refuseRemovalAfterUnmount(json(503, {}));

        showPage();

        expect(screen.getByTestId("env-a-view").textContent).toBe("allowed");
        expect(screen.queryByText(/Couldn't read/u)).toBeNull();
        expect(accountItem(await githubItem(), "octo-1")).toBeTruthy();
      });
    },
  );
});
