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
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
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
import { useAuthStore } from "@/stores/auth/auth-store";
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
  GITHUB_PATHS,
  GITHUB_SELECTION_VERSION,
  MCP_SERVERS_PATH,
  committedInstall,
  withHeldConnectorNotifications,
  githubAccount,
  githubRow,
  githubStartAnswer,
  managedGithubServer,
  releasedGithubRow,
} from "./environment-connectors-support";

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
const UPDATE_LINE = "Update Traycer to connect GitHub.";
const FAILED_LINE = "Couldn't connect";
const PRESS_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

interface Press {
  readonly pressId: string;
  readonly purpose: "install" | "person-link";
}

/** What the fake GitHub routes answer; each test moves these as the server would. */
interface World {
  accounts: GithubConnectorAccount[];
  personLinked: boolean;
  /** The selection version the combined read shows. */
  selectionVersion: string;
  servers: unknown[];
  /** The environment's hosts. */
  hosts: (typeof reachableHost)[];
  /** The MCP-capable providers the viewing host lists. */
  providers: readonly ProviderId[];
  /** A configuration item write answers once this settles. */
  holdPut: Promise<void>;
  /** Answers the nth start of a press; the replay of an unanswered start is its second. */
  start: (
    press: Press,
    attempt: number,
  ) => EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer>;
  press: (
    press: Press,
    operation: "status" | "cancel",
  ) => EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer>;
}

function json(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function pressing(
  press: Press,
  kind: "pending" | "denied" | "cancelled" | "expired",
): EnvironmentTransportAnswer {
  return json(200, { ...press, result: { kind } });
}

function startedWith(press: Press): EnvironmentTransportAnswer {
  return json(200, githubStartAnswer(press.pressId));
}

function newWorld(accounts: GithubConnectorAccount[]): World {
  return {
    accounts,
    personLinked: false,
    selectionVersion: GITHUB_SELECTION_VERSION,
    servers: [],
    hosts: [reachableHost],
    providers: ["codex"],
    holdPut: Promise.resolve(),
    start: (press) => startedWith(press),
    press: (press) => pressing(press, "pending"),
  };
}

function pressIdOf(request: EnvironmentTransportRequest): string {
  const body = request.body;
  if (
    typeof body !== "object" ||
    body === null ||
    !("pressId" in body) ||
    typeof body.pressId !== "string"
  ) {
    throw new Error("The start carried no press.");
  }
  return body.pressId;
}

function posts(harness: TeamPageHarness, path: string) {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "POST" && new URL(request.url).pathname === path,
  );
}

function postsEnding(harness: TeamPageHarness, suffix: string) {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "POST" &&
      new URL(request.url).pathname.endsWith(suffix),
  );
}

function servicesReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" &&
      new URL(request.url).pathname === CONNECTOR_SERVICES_PATH,
  ).length;
}

function focusWindow(): void {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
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
    githubServicesAnswer(world.accounts, world),
  );
  harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
    json(200, { servers: world.servers }),
  );
  const starting = (purpose: Press["purpose"]) => {
    const attempts = new Map<string, number>();
    return (
      request: EnvironmentTransportRequest,
    ): EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer> => {
      const press = { pressId: pressIdOf(request), purpose };
      const attempt = (attempts.get(press.pressId) ?? 0) + 1;
      attempts.set(press.pressId, attempt);
      for (const operation of ["status", "cancel"] as const) {
        harness.cloudResponses.set(
          `POST ${GITHUB_PATHS[operation](press.pressId)}`,
          () => world.press(press, operation),
        );
      }
      return world.start(press, attempt);
    };
  };
  harness.cloudResponses.set(`POST ${GITHUB_PATHS.start}`, starting("install"));
  harness.cloudResponses.set(
    `POST ${GITHUB_PATHS.personStart}`,
    starting("person-link"),
  );
  return harness;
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

async function pressAdd(github: HTMLElement) {
  fireEvent.click(topConnect(github));
  await waitFor(() => expect(openConnectorAuthorization).toHaveBeenCalled());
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

describe("one press of GitHub Connect", () => {
  it("starts once with the rendered selection, opens GitHub as auth and waits, keeping the accounts", async () => {
    const world = newWorld([githubAccount(1, {})]);
    let release: () => void = () => undefined;
    world.start = (press) =>
      new Promise<EnvironmentTransportAnswer>((resolve) => {
        release = () => resolve(startedWith(press));
      });
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();

    const add = within(github).getByRole("button", {
      name: "Connect another account",
    });
    await withHeldConnectorNotifications(async () => {
      fireEvent.click(add);
      await waitFor(() =>
        expect(posts(harness, GITHUB_PATHS.start)).toHaveLength(1),
      );
      fireEvent.click(add);
      release();
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      const variables = harness.queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables);
      expect(variables).toContain(undefined);
      for (const value of [
        pressIdOf(posts(harness, GITHUB_PATHS.start)[0]),
        GITHUB_AUTHORIZE_URL,
      ]) {
        expect(JSON.stringify(variables)).not.toContain(value);
        expect(document.body.textContent).not.toContain(value);
      }
    });
    expect(openConnectorAuthorization).toHaveBeenCalledTimes(1);
    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      GITHUB_AUTHORIZE_URL,
      "github-connect",
      null,
    );
    const starts = posts(harness, GITHUB_PATHS.start);
    expect(starts).toHaveLength(1);
    expect(starts[0].headers["x-traycer-host-capabilities"]).toContain(
      "github-connect",
    );
    expect(pressIdOf(starts[0])).toMatch(PRESS_ID);
    expect(starts[0].body).toEqual({
      origin: "app",
      selectionVersion: GITHUB_SELECTION_VERSION,
      pressId: pressIdOf(starts[0]),
      actionSnapshot: { tools: null, install: null },
    });
    expect(await within(github).findByText("Waiting for GitHub")).toBeTruthy();
    // The press is held by native `disabled`; the wait itself stays usable.
    const waiting = accountItem(github, "octo-1");
    for (const held of [
      within(github).getByRole("button", { name: "Connect another account" }),
      within(waiting).getByRole("button", { name: "Disconnect octo-1" }),
      within(github).getByRole("button", { name: "Link my account" }),
    ]) {
      expect(held).toHaveProperty("disabled", true);
    }
    // Only the pressed Connect another account shows the spinner.
    expect(spinningButtons(github)).toEqual([
      within(github).getByRole("button", { name: "Connect another account" }),
    ]);
    const refresh = within(github).getByRole("button", { name: "Refresh" });
    expect(refresh).toHaveProperty("disabled", false);
    expect(
      within(github).getByRole("button", { name: "Cancel" }),
    ).toHaveProperty("disabled", false);
    await waitFor(() => expect(document.activeElement).toBe(refresh));
    expect(accountItem(github, "octo-1")).toBeTruthy();
    // The response also stays out of the query cache.
    expect(document.body.textContent).not.toContain(GITHUB_AUTHORIZE_URL);
    expect(
      JSON.stringify(
        harness.queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(GITHUB_AUTHORIZE_URL);
  });

  it("keeps waiting when another editor connects an account and this press has no result", async () => {
    const world = newWorld([githubAccount(1, { status: "disconnected" })]);
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    await pressAdd(github);

    world.accounts = [githubAccount(2, {})];
    focusWindow();
    await waitFor(() =>
      expect(postsEnding(harness, "/status")).toHaveLength(1),
    );

    expect(within(github).getByText("Waiting for GitHub")).toBeTruthy();
  });

  it("finishes on the committed account when a fresh read holds its tuple, and accepts a later revision", async () => {
    const committed = githubAccount(1, { revision: 4 });
    const world = newWorld([githubAccount(1, { status: "disconnected" })]);
    world.press = (press) => {
      world.accounts = [{ ...committed, revision: 5 }];
      return json(200, committedInstall(press.pressId, committed));
    };
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    await pressAdd(github);

    focusWindow();

    await within(github).findByRole("button", { name: "Disconnect octo-1" });
    expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
    expect(
      within(github).queryByText("The GitHub connection changed. Try again."),
    ).toBeNull();
  });

  it.each([
    { field: "an older revision", change: { revision: 3 } },
    {
      field: "another generation",
      change: { ownershipGeneration: "22222222-0000-4000-8000-0000000000aa" },
    },
    {
      field: "another install key",
      change: { installKey: `github:${"9".repeat(64)}` },
    },
    {
      field: "another link",
      change: { linkId: "11111111-0000-4000-8000-0000000000aa" },
    },
    {
      field: "a status that is not connected",
      change: { status: "awaiting_approval" as const },
    },
  ])("does not finish on a fresh account with $field", async ({ change }) => {
    const committed = githubAccount(1, { revision: 4 });
    const world = newWorld([githubAccount(1, { status: "disconnected" })]);
    world.press = (press) => {
      world.accounts = [{ ...committed, ...change }];
      return json(200, committedInstall(press.pressId, committed));
    };
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    await pressAdd(github);

    focusWindow();

    expect(
      await within(github).findByText(
        "The GitHub connection changed. Try again.",
      ),
    ).toBeTruthy();
    expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
  });

  it.each([
    ["denied", "GitHub denied access."],
    ["expired", "This request expired. Connect again."],
    ["cancelled", "Cancelled on GitHub. Nothing changed."],
  ] as const)(
    "says %s once and reads the accounts again",
    async (kind, line) => {
      const world = newWorld([githubAccount(1, {})]);
      world.press = (press) => pressing(press, kind);
      const harness = mountGithub(world, "editor", [], []);
      renderPage(harness);
      const github = await githubItem();
      await pressAdd(github);
      const reads = servicesReads(harness);

      focusWindow();

      expect(await within(github).findByText(line)).toBeTruthy();
      await waitFor(() =>
        expect(servicesReads(harness)).toBeGreaterThan(reads),
      );
      expect(accountItem(github, "octo-1")).toBeTruthy();
    },
  );

  it("says it is waiting for a GitHub owner when the press result awaits approval", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) =>
      json(200, { ...press, result: { kind: "awaiting_approval" } });
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    await pressAdd(github);

    focusWindow();

    expect(
      await within(github).findByText("Waiting for a GitHub owner"),
    ).toBeTruthy();
  });

  it.each([
    ["revision_conflict", "The GitHub connection changed. Try again."],
    ["anything_else", FAILED_LINE],
  ])("shows the refusal %s as its own line", async (code, line) => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) =>
      json(200, { ...press, result: { kind: "refused", code } });
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    await pressAdd(github);

    focusWindow();

    expect(await within(github).findByText(line)).toBeTruthy();
  });

  it.each(
    [
      {
        why: "a mismatch that names the linked login",
        result: { code: "github_identity_mismatch", linkedLogin: "octo-9" },
        line: "You're signed in to GitHub as a different user. Sign in as octo-9 and press Connect again.",
      },
      {
        why: "a mismatch with no login",
        result: { code: "github_identity_mismatch" },
        line: FAILED_LINE,
      },
      {
        why: "an owner requirement that names the account",
        result: { code: "github_owner_required", accountLogin: "traycerai" },
        line: "Only an owner of traycerai on GitHub can connect it here.",
      },
      {
        why: "an owner requirement with no account",
        result: { code: "github_owner_required" },
        line: "Only an owner of this account on GitHub can connect it here.",
      },
      {
        why: "a code the app does not know",
        result: { code: "github_new_code", linkedLogin: "octo-9" },
        line: FAILED_LINE,
      },
    ].flatMap((refusal) =>
      (["status", "cancel"] as const).map((operation) => ({
        ...refusal,
        operation,
      })),
    ),
  )(
    "says $line for $why on a $operation read",
    async ({ result, line, operation }) => {
      const world = newWorld([githubAccount(1, {})]);
      world.press = (press) =>
        json(200, { ...press, result: { kind: "refused", ...result } });
      renderPage(mountGithub(world, "editor", [], []));
      const github = await githubItem();
      await pressAdd(github);

      if (operation === "status") focusWindow();
      else
        fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));

      expect(await within(github).findByText(line)).toBeTruthy();
      expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
    },
  );

  it("shows the update line for a start refused with 409 connector_app_update_required, and opens nothing", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.start = () => json(409, { code: "connector_app_update_required" });
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );

    expect(await within(github).findByText(UPDATE_LINE)).toBeTruthy();
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });

  it("tells the person to connect GitHub in Connectors for a start refused with 409 github_connect_required, and opens nothing", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.start = () => json(409, { code: "github_connect_required" });
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );

    expect(
      await within(github).findByText("Connect GitHub in Connectors."),
    ).toBeTruthy();
    expect(within(github).queryByText(FAILED_LINE)).toBeNull();
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
    expect(posts(harness, GITHUB_PATHS.start)).toHaveLength(1);
  });

  it("shows the update line when the outstanding press is refused with 409 on a status read", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = () => json(409, { code: "connector_app_update_required" });
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    await pressAdd(github);

    focusWindow();

    expect(await within(github).findByText(UPDATE_LINE)).toBeTruthy();
    expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
  });

  it("refreshes the read and says the connection changed after a 409 revision_conflict on the start", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.start = () => json(409, { code: "revision_conflict" });
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    const reads = servicesReads(harness);

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );

    expect(
      await within(github).findByText(
        "The GitHub connection changed. Try again.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
    expect(posts(harness, GITHUB_PATHS.start)).toHaveLength(1);
  });

  it.each([
    {
      answer: "a transport loss",
      first: () => {
        throw new Error("The transport did not answer.");
      },
    },
    {
      answer: "a coded internal_error HTTP 503",
      first: () => json(503, { code: "internal_error" }),
    },
    { answer: "a bare HTTP 503", first: () => json(503, {}) },
  ])(
    "replays a start once with the same press and selection to recover the URL after $answer",
    async ({ first }) => {
      const world = newWorld([githubAccount(1, {})]);
      world.start = (press, attempt) =>
        attempt === 1 ? first() : startedWith(press);
      const harness = mountGithub(world, "editor", [], []);
      renderPage(harness);
      const github = await githubItem();

      fireEvent.click(topConnect(github));

      await waitFor(() =>
        expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
      );
      const starts = posts(harness, GITHUB_PATHS.start);
      expect(starts).toHaveLength(2);
      expect(starts[1].body).toEqual(starts[0].body);
      expect(openConnectorAuthorization).toHaveBeenCalledWith(
        GITHUB_AUTHORIZE_URL,
        "github-connect",
        null,
      );
    },
  );

  it("reads the press status and ends with the failure line when both starts lose transport, without a third start", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.start = () => {
      throw new Error("The transport did not answer.");
    };
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );

    expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
    const starts = posts(harness, GITHUB_PATHS.start);
    expect(starts).toHaveLength(2);
    expect(starts[1].body).toEqual(starts[0].body);
    const reads = postsEnding(harness, "/status");
    expect(reads).toHaveLength(1);
    expect(new URL(reads[0].url).pathname).toBe(
      GITHUB_PATHS.status(pressIdOf(starts[0])),
    );
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });

  it("says the browser could not be opened, not a connect failure, when GitHub cannot be opened", async () => {
    openConnectorAuthorization.mockRejectedValueOnce(new Error("no browser"));
    const world = newWorld([githubAccount(1, {})]);
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );

    expect(
      await within(github).findByText("Couldn't open your browser. Try again."),
    ).toBeTruthy();
    expect(within(github).queryByText(FAILED_LINE)).toBeNull();
    expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
  });

  it("reads the press at once when the answer says it already expired", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.start = (press) =>
      json(200, {
        ...githubStartAnswer(press.pressId),
        expiresAtMs: Date.now() - 1_000,
      });
    world.press = (press) => pressing(press, "expired");
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );

    expect(
      await within(github).findByText("This request expired. Connect again."),
    ).toBeTruthy();
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
    expect(postsEnding(harness, "/status")).toHaveLength(1);
  });

  it("sends no status read from a poll tick or a focus while the start is held, then opens GitHub when it answers", async () => {
    const world = newWorld([githubAccount(1, {})]);
    let release: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      world.start = (press) => {
        resolve();
        return new Promise<EnvironmentTransportAnswer>((answer) => {
          release = () => answer(startedWith(press));
        });
      };
    });
    world.press = () => json(403, { code: "connector_authority_changed" });
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    const opened = new Promise<void>((resolve) => {
      openConnectorAuthorization.mockImplementationOnce(() => {
        resolve();
        return Promise.resolve(undefined);
      });
    });

    // Only intervals are fake, so the query cache and findBy keep real timers.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await act(async () => {
        fireEvent.click(topConnect(github));
        await started;
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5001);
      });
      focusWindow();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5001);
      });

      expect(postsEnding(harness, "/status")).toHaveLength(0);
      expect(within(github).queryByText(FAILED_LINE)).toBeNull();
      expect(within(github).queryByText(/permission/iu)).toBeNull();
      expect(within(github).getByText("Waiting for GitHub")).toBeTruthy();
      expect(openConnectorAuthorization).not.toHaveBeenCalled();

      await act(async () => {
        release();
        await opened;
      });

      expect(openConnectorAuthorization).toHaveBeenCalledWith(
        GITHUB_AUTHORIZE_URL,
        "github-connect",
        null,
      );
      expect(within(github).getByText("Waiting for GitHub")).toBeTruthy();
      expect(within(github).queryByText(FAILED_LINE)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps one status read in flight when focus returns twice, and reads again once it answers", async () => {
    const world = newWorld([githubAccount(1, {})]);
    let release: () => void = () => undefined;
    world.press = (press, operation) => {
      if (operation !== "status") return pressing(press, "pending");
      return new Promise<EnvironmentTransportAnswer>((resolve) => {
        release = () => resolve(pressing(press, "pending"));
      });
    };
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    await pressAdd(github);

    focusWindow();
    await waitFor(() =>
      expect(postsEnding(harness, "/status")).toHaveLength(1),
    );
    focusWindow();
    release();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(postsEnding(harness, "/status")).toHaveLength(1);
    world.press = (press) => pressing(press, "pending");
    focusWindow();
    await waitFor(() =>
      expect(postsEnding(harness, "/status")).toHaveLength(2),
    );
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(within(github).getByText("Waiting for GitHub")).toBeTruthy();
  });

  it.each([
    {
      operation: "status",
      answer: json(409, {
        code: "github_identity_mismatch",
        linkedLogin: "octo-9",
      }),
      line: "You're signed in to GitHub as a different user. Sign in as octo-9 and press Connect again.",
    },
    {
      operation: "cancel",
      answer: json(403, {
        code: "github_owner_required",
        accountLogin: "traycerai",
      }),
      line: "Only an owner of traycerai on GitHub can connect it here.",
    },
    {
      operation: "cancel",
      answer: json(403, { code: "github_owner_required" }),
      line: "Only an owner of this account on GitHub can connect it here.",
    },
    {
      operation: "status",
      answer: json(409, { code: "github_new_code" }),
      line: FAILED_LINE,
    },
  ] as const)(
    "GitHub press HTTP $operation refusal $answer.status ends the wait with $line",
    async ({ operation, answer, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      world.press = (press, requested) =>
        requested === operation ? answer : pressing(press, "pending");
      renderPage(mountGithub(world, "editor", [], []));
      const github = await githubItem();
      await pressAdd(github);

      if (operation === "status") focusWindow();
      else
        fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));

      expect(await within(github).findByText(line)).toBeTruthy();
      expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
    },
  );

  it.each([
    {
      failure: "a transport failure",
      first: () => {
        throw new Error("simulated transport failure");
      },
    },
    {
      failure: "a 503 that carries a code",
      first: () => json(503, { code: "github_unavailable" }),
    },
  ])(
    "GitHub press HTTP status read keeps waiting after $failure and reads again on Refresh",
    async ({ first }) => {
      const world = newWorld([githubAccount(1, {})]);
      let reads = 0;
      world.press = (press, operation) => {
        if (operation !== "status") return pressing(press, "pending");
        reads += 1;
        return reads === 1 ? first() : pressing(press, "denied");
      };
      const harness = mountGithub(world, "editor", [], []);
      renderPage(harness);
      const github = await githubItem();
      await pressAdd(github);

      focusWindow();
      await waitFor(() => expect(reads).toBe(1));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(within(github).getByText("Waiting for GitHub")).toBeTruthy();

      fireEvent.click(within(github).getByRole("button", { name: "Refresh" }));

      expect(
        await within(github).findByText("GitHub denied access."),
      ).toBeTruthy();
      expect(reads).toBe(2);
    },
  );

  it("cancels with its purpose; an in-app cancel shows no line", async () => {
    const world = newWorld([githubAccount(1, { status: "disconnected" })]);
    world.press = (press, operation) =>
      operation === "cancel"
        ? pressing(press, "cancelled")
        : pressing(press, "pending");
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    const opener = topConnect(github);
    opener.focus();
    await pressAdd(github);
    expect(document.activeElement).toBe(
      within(github).getByRole("button", { name: "Refresh" }),
    );

    fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(within(github).queryByText("Waiting for GitHub")).toBeNull(),
    );
    expect(document.activeElement).toBe(opener);
    const cancels = postsEnding(harness, "/cancel");
    expect(cancels).toHaveLength(1);
    expect(cancels[0].body).toEqual({ purpose: "install" });
    expect(
      within(github).queryByText("Cancelled on GitHub. Nothing changed."),
    ).toBeNull();
  });

  it("does not open GitHub for a start that answers after the person cancelled", async () => {
    const world = newWorld([githubAccount(1, {})]);
    let release: () => void = () => undefined;
    world.start = (press) =>
      new Promise<EnvironmentTransportAnswer>((resolve) => {
        release = () => resolve(startedWith(press));
      });
    world.press = (press, operation) =>
      pressing(press, operation === "cancel" ? "cancelled" : "pending");
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Connect another account" }),
    );
    await waitFor(() =>
      expect(posts(harness, GITHUB_PATHS.start)).toHaveLength(1),
    );
    fireEvent.click(
      await within(github).findByRole("button", { name: "Cancel" }),
    );
    await waitFor(() =>
      expect(postsEnding(harness, "/cancel")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(within(github).queryByText("Waiting for GitHub")).toBeNull(),
    );
    release();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(openConnectorAuthorization).not.toHaveBeenCalled();
    expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
  });

  it("stops waiting if neither cancel nor its status read confirms the outcome", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = (_press, operation) =>
      operation === "cancel" ? json(503, {}) : pressing(_press, "pending");
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();
    await pressAdd(github);
    fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));
    await within(github).findByText(FAILED_LINE);
    expect(postsEnding(harness, "/status")).toHaveLength(1);
    expect(within(github).queryByText("Waiting for GitHub")).toBeNull();
  });

  it("takes a commit that wins over a late cancel as the result", async () => {
    const committed = githubAccount(1, { revision: 2 });
    const world = newWorld([githubAccount(1, { status: "disconnected" })]);
    world.press = (press, operation) => {
      if (operation !== "cancel") return pressing(press, "pending");
      world.accounts = [committed];
      return json(200, committedInstall(press.pressId, committed));
    };
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    await pressAdd(github);

    fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Disconnect octo-1",
        }),
      ).toBeTruthy(),
    );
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
      world.start = () => held.promise;
      const harness = mountGithub(world, "editor", [], []);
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

  it("links the person with its own press and believes only a fresh personLinked on a moved selection version", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) => {
      world.personLinked = true;
      world.selectionVersion = MOVED_SELECTION_VERSION;
      return json(200, { ...press, result: { kind: "linked" } });
    };
    const harness = mountGithub(world, "editor", [], []);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", { name: "Link my account" }),
    );
    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
    );

    const starts = posts(harness, GITHUB_PATHS.personStart);
    expect(starts).toHaveLength(1);
    expect(pressIdOf(starts[0])).toMatch(PRESS_ID);
    expect(starts[0].body).toEqual({
      origin: "app",
      selectionVersion: GITHUB_SELECTION_VERSION,
      pressId: pressIdOf(starts[0]),
    });
    expect(posts(harness, GITHUB_PATHS.start)).toHaveLength(0);

    focusWindow();

    expect(
      await within(github).findByRole("button", { name: "Unlink" }),
    ).toBeTruthy();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(
      within(github).queryByText("The GitHub connection changed. Try again."),
    ).toBeNull();
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });

  it("does not accept a link when the fresh read says linked on the same selection version", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) => {
      world.personLinked = true;
      return json(200, { ...press, result: { kind: "linked" } });
    };
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", { name: "Link my account" }),
    );
    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
    );

    focusWindow();

    expect(
      await within(github).findByText(
        "The GitHub connection changed. Try again.",
      ),
    ).toBeTruthy();
    expect(
      await within(github).findByRole("button", { name: "Unlink" }),
    ).toBeTruthy();
  });

  it("does not accept a link another person made when the viewer's own read says unlinked", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) => {
      world.selectionVersion = MOVED_SELECTION_VERSION;
      return json(200, { ...press, result: { kind: "linked" } });
    };
    renderPage(mountGithub(world, "editor", [], []));
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", { name: "Link my account" }),
    );
    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
    );

    focusWindow();

    expect(
      await within(github).findByText(
        "The GitHub connection changed. Try again.",
      ),
    ).toBeTruthy();
    expect(within(github).queryByRole("button", { name: "Unlink" })).toBeNull();
  });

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
      prepare: (world: World) => {
        world.press = (press) => {
          world.personLinked = true;
          world.selectionVersion = MOVED_SELECTION_VERSION;
          return json(200, { ...press, result: { kind: "linked" } });
        };
      },
      press: async (github: HTMLElement) => {
        fireEvent.click(
          within(github).getByRole("button", { name: "Link my account" }),
        );
        await waitFor(() =>
          expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
        );
        focusWindow();
      },
      settled: (github: HTMLElement) =>
        within(github).findByRole("button", { name: "Unlink" }),
    },
    {
      action: "Connect",
      before: `linked ${GITHUB_SELECTION_VERSION}`,
      after: `linked ${MOVED_SELECTION_VERSION}`,
      prepare: (world: World) => {
        const committed = githubAccount(2, { revision: 6 });
        world.personLinked = true;
        world.press = (press) => {
          world.accounts = [githubAccount(1, {}), committed];
          world.selectionVersion = MOVED_SELECTION_VERSION;
          return json(200, committedInstall(press.pressId, committed));
        };
      },
      press: async (github: HTMLElement) => {
        await pressAdd(github);
        focusWindow();
      },
      settled: (github: HTMLElement) =>
        waitFor(() => expect(accountItem(github, "octo-2")).toBeTruthy()),
    },
  ])(
    "refetches a mounted read of another environment of the same viewer when $action succeeds, and leaves another viewer's cache fresh",
    async ({ before, after, prepare, press, settled }) => {
      const world = newWorld([githubAccount(1, {})]);
      const harness = mountGithub(world, "editor", [], []);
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

      await press(github);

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

describe("a GitHub visit from a proposal", () => {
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
    const view = render(<EnvironmentMcpServersPage visit={visit} />, {
      wrapper: harness.Wrapper,
    });
    return {
      onReturn,
      onConnected,
      // The same visit again, so the page reads the sign-in as it is now.
      rerender: () =>
        view.rerender(<EnvironmentMcpServersPage visit={visit} />),
    };
  }

  function mountVisit(world: World) {
    const harness = mountGithub(world, "editor", [], []);
    return { harness, ...renderVisit(harness) };
  }

  it.each([
    {
      title: "the sign-in changes",
      prepare: (harness: TeamPageHarness) => {
        const signIn = controlTeamSignIn(harness);
        return () => signIn.switchTo("another-user");
      },
    },
    {
      // The viewer, generation and authorized status stay as they were.
      title: "the same viewer loses permission to view",
      prepare: () => () =>
        act(() => useAuthStore.setState({ contextMetadata: null })),
    },
  ])(
    "drops the watch and its poll before any tick when $title",
    async ({ prepare }) => {
      const world = newWorld([githubAccount(1, {})]);
      const harness = mountGithub(world, "editor", [], []);
      const move = prepare(harness);
      const { rerender } = renderVisit(harness);
      const connect = await screen.findByRole("button", { name: "Connect" });

      // Only intervals are fake, so the query cache and findBy keep real timers.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      try {
        const baseline = vi.getTimerCount();
        const opened = new Promise<void>((resolve) => {
          openConnectorAuthorization.mockImplementationOnce(() => {
            resolve();
            return Promise.resolve(undefined);
          });
        });
        await act(async () => {
          fireEvent.click(connect);
          await opened;
        });
        expect(screen.getByText("Waiting for GitHub")).toBeTruthy();
        expect(vi.getTimerCount()).toBeGreaterThan(baseline);
        const reads = postsEnding(harness, "/status").length;

        move();
        rerender();

        // The watch's poll is cleared with the watch, not merely hidden with its row.
        expect(vi.getTimerCount()).toBe(baseline);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5001);
        });
        focusWindow();
        expect(postsEnding(harness, "/status")).toHaveLength(reads);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("does not finish from an account that was already connected, and offers no Disconnect or person link", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.personLinked = true;
    const { harness, onReturn, onConnected } = mountVisit(world);

    const connect = await screen.findByRole("button", { name: "Connect" });
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });

    expect(connect).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Connect another account" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Disconnect/u })).toBeNull();
    expect(screen.queryByRole("button", { name: /my account$/u })).toBeNull();
    expect(onConnected).not.toHaveBeenCalled();
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("returns the exact committed account only after the press and a fresh read agree", async () => {
    const committed = githubAccount(2, { revision: 6 });
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) => {
      world.accounts = [githubAccount(1, {}), committed];
      return json(200, committedInstall(press.pressId, committed));
    };
    const { onReturn, onConnected } = mountVisit(world);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
    );
    expect(onConnected).not.toHaveBeenCalled();

    focusWindow();

    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(onConnected).toHaveBeenCalledWith(committed.installKey, {
      kind: "connected",
      linkId: committed.linkId,
      ownershipGeneration: committed.ownershipGeneration,
      revision: committed.revision,
      installKey: committed.installKey,
    });
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("returns nothing when the fresh read does not hold the committed account", async () => {
    const committed = githubAccount(2, { revision: 6 });
    const world = newWorld([githubAccount(1, {})]);
    world.press = (press) =>
      json(200, committedInstall(press.pressId, committed));
    const { onReturn, onConnected } = mountVisit(world);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(openConnectorAuthorization).toHaveBeenCalledTimes(1),
    );

    focusWindow();

    expect(
      await screen.findByText("The GitHub connection changed. Try again."),
    ).toBeTruthy();
    expect(onConnected).not.toHaveBeenCalled();
    expect(onReturn).not.toHaveBeenCalled();
  });
});
