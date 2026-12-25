import {
  SPINNER,
  json,
  spinners,
  spinningButtons,
  newWorld,
  servicesReads,
  environmentARead,
  githubMenu,
  mountGithub,
  renderPage,
  githubItem,
  accountItem,
} from "./environment-connectors-github-test-support";
import { environmentConfigurationItemPutRequestSchema } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  authnWritesSince,
  openConnectorAuthorization,
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
} from "./environment-mcp-servers-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { authnMcpServerItemValueSchema } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
  reachableHost,
} from "./mcp-skills-test-support";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  admitCurrentUserToTeamWindow,
  mountSignedInTeamPage,
  poolSource,
  teamPageSignedIn,
} from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
  githubAccount,
  githubRow,
  managedGithubServer,
  releasedGithubRow,
} from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  choose,
  isTile,
  offeredBy,
  rowButton,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

/** The account's name and whatever its line says after it, apart from its buttons. */
function accountLine(row: HTMLElement, login: string): string | undefined {
  return within(row).getByText(login).parentElement?.textContent;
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
    expect(offeredBy(connected)).toEqual(["3 repositories", "Disconnect"]);

    // An unapproved wait can only be cancelled; Connect is for an approved account or one being re-proved.
    const waiting = accountItem(github, "octo-2");
    // Only a connected account's repositories can be changed, so any other says its state in the line.
    expect(accountLine(waiting, "octo-2")).toBe(
      "octo-2Waiting for a GitHub owner",
    );
    expect(
      within(waiting).queryByRole("button", {
        name: "Waiting for a GitHub owner",
      }),
    ).toBeNull();
    expect(offeredBy(waiting)).toEqual(["Copy message", "Cancel request"]);

    const approved = accountItem(github, "octo-3");
    expect(approved.textContent).toContain("Approved on GitHub");
    expect(offeredBy(approved)).toEqual(["Connect", "Cancel request"]);

    const disconnected = accountItem(github, "octo-4");
    expect(accountLine(disconnected, "octo-4")).toBe("octo-4Not connected");
    expect(
      within(disconnected).queryByRole("button", { name: "Not connected" }),
    ).toBeNull();
    expect(offeredBy(disconnected)).toEqual(["Reconnect", "Disconnect"]);
  });

  it.each([
    {
      status: "connected",
      statusReason: null,
      account: {},
      note: "",
      actions: ["Disconnect"],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
      account: {},
      note: "",
      actions: ["Cancel request"],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_install_approved",
      account: {},
      note: "",
      actions: ["Connect", "Cancel request"],
    },
    {
      status: "disconnected",
      statusReason: "github_installation_suspended",
      account: {},
      note: "",
      actions: ["Reconnect", "Disconnect"],
    },
    {
      status: "disconnected",
      statusReason: "github_installation_suspended",
      account: { manageUrl: null },
      note: "with no page on GitHub",
      actions: ["Disconnect"],
    },
    {
      status: "disconnected",
      statusReason: "github_unavailable",
      account: {},
      note: "",
      actions: ["Disconnect"],
    },
    {
      status: "disconnected",
      statusReason: "github_reproving",
      account: {},
      note: "",
      actions: ["Reconnect", "Disconnect"],
    },
    {
      status: "disconnected",
      statusReason: "github_reproving",
      account: { viewerCanFinish: false },
      note: "which this person can't finish",
      actions: ["Disconnect"],
    },
    // Any other pair offers nothing: an unknown reason, a missing reason and a known reason on the wrong status.
    {
      status: "connected",
      statusReason: "github_new_reason",
      account: {},
      note: "",
      actions: [],
    },
    {
      status: "awaiting_approval",
      statusReason: null,
      account: {},
      note: "",
      actions: [],
    },
    {
      status: "disconnected",
      statusReason: null,
      account: {},
      note: "",
      actions: [],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_reproving",
      account: {},
      note: "",
      actions: [],
    },
  ] as const)(
    "offers $actions on an account that is $status for $statusReason $note",
    async ({ status, statusReason, account, actions }) => {
      const world = newWorld([
        githubAccount(1, { status, statusReason, ...account }),
      ]);
      renderPage(mountGithub(world, "editor", [], []));
      const github = await githubItem();

      const row = accountItem(github, "octo-1");
      // Repositories and the message for an owner are not what this is about.
      expect(
        offeredBy(row).filter(
          (name) => name !== "Copy message" && !name.includes("repositor"),
        ),
      ).toEqual(actions);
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
    expect(offeredBy(row)).toEqual(["Copy message", "Cancel request"]);
  });

  it.each([
    {
      who: "an owner can finish",
      overrides: { viewerCanFinish: false },
      line: "An owner of octo-1 can finish connecting",
      connect: false,
    },
    {
      who: "the viewer can finish",
      overrides: { viewerCanFinish: true },
      line: "Approved on GitHub",
      connect: true,
    },
    {
      who: "the read does not say who can finish",
      overrides: {},
      line: "Approved on GitHub",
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
      expect(offeredBy(row).includes("Connect")).toBe(connect);
      expect(offeredBy(row)).toContain("Cancel request");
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
      "An owner of this GitHub account can finish connecting",
    );
    expect(row.textContent).not.toContain("An owner of GitHub account");
    expect(offeredBy(row)).toEqual(["Copy message", "Cancel request"]);
  });

  it("says zero, one, many, all and unavailable repository counts on each account's own button, which opens them at GitHub", async () => {
    const world = newWorld([
      githubAccount(1, { repositoryCount: 0 }),
      githubAccount(2, { repositoryCount: 1 }),
      githubAccount(3, { repositoryCount: 7 }),
      githubAccount(4, { repositorySelection: "all", repositoryCount: null }),
      githubAccount(5, { repositoryCount: null }),
      githubAccount(6, { repositoryCount: null, manageUrl: null }),
      githubAccount(7, { manageUrl: null }),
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
      const account = accountItem(github, `octo-${n}`);
      const button = within(account).getByRole("button", { name: label });
      // The words stand on the button alone, not in the line as well.
      expect(accountLine(account, `octo-${n}`)).toBe(`octo-${n}Connected`);
      expect(
        document.getElementById(button.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe(`octo-${n}`);
      fireEvent.click(button);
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
    expect(accountLine(unavailable, "octo-6")).toBe("octo-6Connected");
    expect(
      within(unavailable).queryByRole("button", { name: /repositor/iu }),
    ).toBeNull();
    // A count GitHub gave no page for stays words in the line.
    const counted = accountItem(github, "octo-7");
    expect(accountLine(counted, "octo-7")).toBe(
      "octo-7Connected · 3 repositories",
    );
    expect(
      within(counted).queryByRole("button", { name: "3 repositories" }),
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
      tile: false,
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
      tile: false,
    },
    {
      state: "only a request waiting for an owner",
      accounts: [
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
      ],
      tile: false,
    },
    {
      state: "only an approved account",
      accounts: [
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_approved",
        }),
      ],
      tile: false,
    },
    { state: "no account", accounts: [], tile: true },
  ])(
    "offers GitHub's one Connect on its tile or in its menu for $state",
    async ({ accounts, tile }) => {
      renderPage(mountGithub(newWorld(accounts), "editor", [], []));
      const github = await githubItem();

      expect(isTile(github)).toBe(tile);
      expect(
        offeredBy(github).filter((name) => name.startsWith("Connect")),
      ).toEqual([tile ? "Connect" : "Connect another account"]);
    },
  );

  it.each([
    {
      state: "suspended",
      statusReason: "github_installation_suspended",
      buttons: ["Disconnect"],
    },
    {
      state: "unavailable",
      statusReason: "github_unavailable",
      buttons: ["Disconnect"],
    },
    {
      state: "being checked again",
      statusReason: "github_reproving",
      buttons: ["Reconnect", "Disconnect"],
    },
  ] as const)(
    "keeps a row with only an account that is $state, and asks before disconnecting it",
    async ({ statusReason, buttons }) => {
      const world = newWorld([
        githubAccount(1, {
          status: "disconnected",
          statusReason,
          manageUrl: null,
          repositoryCount: null,
        }),
      ]);
      const harness = mountGithub(world, "editor", [], []);
      renderPage(harness);
      const github = await githubItem();

      expect(isTile(github)).toBe(false);
      expect(githubMenu()).toContain("Connect another account");
      const account = accountItem(github, "octo-1");
      expect(accountLine(account, "octo-1")).toBe("octo-1Not connected");
      expect(offeredBy(account)).toEqual(buttons);
      await settled(harness);
      const sent = harness.cloudRequests.length;

      choose(account, "Disconnect");
      const question = screen.getByRole("dialog", {
        name: "Disconnect octo-1 on GitHub?",
      });
      await userEvent.click(
        within(question).getByRole("button", { name: "Cancel" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, sent)).toEqual([]);
    },
  );

  it.each([
    {
      accounts: "only a waiting request",
      github: [
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
      ],
      standing: "Not connected",
      line: "Waiting for a GitHub owner",
      actions: ["Copy message", "Cancel request"],
    },
    {
      accounts: "a connected account beside an approved request",
      github: [
        githubAccount(2, {}),
        githubAccount(1, {
          status: "awaiting_approval",
          statusReason: "github_install_approved",
        }),
      ],
      standing: "Connected · octo-2",
      line: "Approved on GitHub",
      actions: ["Connect", "Cancel request"],
    },
  ])(
    "stands as $standing with $accounts",
    async ({ github: accounts, standing, line, actions }) => {
      renderPage(mountGithub(newWorld(accounts), "editor", [], []));
      const github = await githubItem();

      expect(standingOf(github)).toBe(standing);
      expect(githubMenu()).toContain("Connect another account");
      const request = accountItem(github, "octo-1");
      expect(
        within(request).queryByText(line, { exact: false }),
      ).not.toBeNull();
      expect(
        offeredBy(request).filter((name) => !name.includes("repositor")),
      ).toEqual(actions);
    },
  );

  it("gives a viewer an account's repositories and no menu on GitHub's row", async () => {
    const world = newWorld([githubAccount(1, {})]);
    renderPage(mountGithub(world, "viewer", [], []));
    const github = await githubItem();

    expect(
      within(github).queryByRole("button", { name: "More for GitHub" }),
    ).toBeNull();
    expect(offeredBy(accountItem(github, "octo-1"))).toEqual([
      "3 repositories",
    ]);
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
    expect(offeredBy(github)).toEqual([]);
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

  it("gives an existing custom GitHub row Disconnect alone, which asks first, and hides managed rows", async () => {
    const first = githubAccount(1, {});
    const world = newWorld([first]);
    world.servers = [
      oauthAuthnServer(custom, "CONNECTED", true),
      managedGithubServer(first),
    ];
    const harness = mountGithub(world, "editor", [custom], []);
    renderPage(harness);

    const github = await githubItem();
    await waitForOffer(() =>
      expect(offeredBy(accountItem(github, "Old GitHub"))).toEqual([
        "Disconnect",
      ]),
    );
    const row = accountItem(github, "Old GitHub");
    expect(within(row).queryByRole("switch")).toBeNull();
    // The managed account's server is the GitHub row's: no whole-server
    // switch, edit or Remove of its own.
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed}` }),
    ).toBeNull();

    choose(row, "Disconnect");
    expect(
      within(await screen.findByRole("dialog")).getByText(
        "Disconnect Old GitHub?",
      ),
    ).toBeTruthy();
    expect(
      harness.cloudRequests.filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  it("closes a hand-added server's Disconnect question when the role becomes viewer, sends nothing, and leaves it closed", async () => {
    const world = newWorld([]);
    world.servers = [oauthAuthnServer(custom, "CONNECTED", true)];
    const harness = mountGithub(world, "editor", [custom], []);
    const pageAs = (role: "editor" | "viewer") => (
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    );
    const view = render(pageAs("editor"), { wrapper: harness.Wrapper });
    const github = await githubItem();
    await within(github).findByText("Old GitHub");
    await waitForOffer(() =>
      expect(offeredBy(accountItem(github, "Old GitHub"))).toEqual([
        "Disconnect",
      ]),
    );
    await settled(harness);

    choose(accountItem(github, "Old GitHub"), "Disconnect");
    expect(await screen.findByRole("dialog")).toBeTruthy();

    view.rerender(pageAs("viewer"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    view.rerender(pageAs("editor"));
    await waitForOffer(() =>
      expect(offeredBy(accountItem(github, "Old GitHub"))).toEqual([
        "Disconnect",
      ]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      harness.cloudRequests.filter((request) => request.method !== "GET"),
    ).toEqual([]);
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

  async function legacyCard(): Promise<HTMLElement> {
    return accountItem(await githubItem(), "Legacy GitHub");
  }

  async function turnLegacyOn(): Promise<void> {
    await userEvent.click(
      within(await legacyCard()).getByRole("button", {
        name: "Turn on Legacy GitHub",
      }),
    );
    const card = await legacyCard();
    await waitForOffer(() => expect(offeredBy(card)).toEqual(["Disconnect"]));
  }

  /** Disconnect on the legacy server: it asks, sending nothing more, then removes. */
  async function disconnectLegacy(
    writes: () => readonly unknown[],
  ): Promise<void> {
    const sent = writes().length;
    choose(await legacyCard(), "Disconnect");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Disconnect Legacy GitHub?")).toBeTruthy();
    expect(writes()).toHaveLength(sent);
    const confirm = dialog.getByRole("button", { name: "Disconnect" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    fireEvent.click(confirm);
  }

  it("lists a switched-off legacy token server under GitHub beside a live account, and Turn on restores it with an item PUT", async () => {
    const { harness, writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    const card = await legacyCard();
    expect(offeredBy(card)).toEqual(["Turn on Legacy GitHub", "Disconnect"]);
    expect(within(card).queryByRole("switch")).toBeNull();
    expect(within(card).queryByLabelText(/token/iu)).toBeNull();
    const put = harness.cloudResponses.get(`PUT ${ITEMS_PATH}`);
    if (put === undefined) throw new Error("The item PUT is not answered.");
    const held = Promise.withResolvers<void>();
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, (request) =>
      held.promise.then(() => put(request)),
    );
    const turnOn = within(card).getByRole("button", {
      name: "Turn on Legacy GitHub",
    });

    await userEvent.click(turnOn);

    // Turn on hides at once, focus moves to the line's menu, and the menu spins until settled.
    const more = within(card).getByRole("button", { name: /^More for /u });
    await waitFor(() => expect(spinningButtons(card)).toEqual([more]));
    expect(
      within(card).queryByRole("button", { name: "Turn on Legacy GitHub" }),
    ).toBeNull();
    expect(spinners(card)).toHaveLength(1);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(more);

    held.resolve();
    await waitForOffer(() =>
      expect(offeredBy(accountItem(github, "Legacy GitHub"))).toEqual([
        "Disconnect",
      ]),
    );
    await waitFor(() => expect(spinningButtons(card)).toEqual([]));

    expect(writes()).toEqual([
      {
        method: "PUT",
        path: ITEMS_PATH,
        body: {
          key: "Legacy-GitHub",
          os: null,
          value: { mcpServerId: legacy.serverId, toolToggles: {} },
          revision: null,
          upload: null,
        },
      },
    ]);
  });

  it("disconnects a legacy token server that is on by deleting its item and then the server", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    await turnLegacyOn();

    await disconnectLegacy(writes);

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
    {
      holding: "a pasted token that is on",
      item: true,
      signedIn: true,
      standing: "Connected",
      turnOn: false,
    },
    {
      holding: "a pasted token that is off",
      item: false,
      signedIn: true,
      standing: "Not connected",
      turnOn: true,
    },
    {
      holding: "no sign-in",
      item: false,
      signedIn: false,
      standing: "Not connected",
      turnOn: false,
    },
  ])(
    "lists GitHub as $standing with no App account and a legacy server holding $holding",
    async ({ item, signedIn, standing, turnOn }) => {
      const { harness, world } = legacyHarness({ accounts: [], item });
      if (!signedIn)
        world.servers = [
          oauthAuthnServer(
            declaredServer({ ...legacy, item: null }),
            "DISCONNECTED",
            false,
          ),
        ];
      await teamPageSignedIn();
      admitCurrentUserToTeamWindow();
      renderPage(harness);

      const github = await githubItem();
      await within(github).findByText("Legacy GitHub");

      expect(isTile(github)).toBe(false);
      await waitFor(() => expect(standingOf(github)).toBe(standing));
      expect(
        within(await legacyCard()).queryByRole("button", {
          name: "Turn on Legacy GitHub",
        }) !== null,
      ).toBe(turnOn);
    },
  );

  it("gives a viewer no Turn on or Disconnect on a switched-off legacy token server", async () => {
    const off = declaredServer({ ...legacy, item: null });
    const world = newWorld([]);
    world.servers = [
      { ...authnMcpServer(off), status: "CONNECTED", authType: "PAT" },
    ];
    renderPage(mountGithub(world, "viewer", [off], []));

    const github = await githubItem();
    await within(github).findByText("Legacy GitHub");
    expect(isTile(github)).toBe(false);
    const card = await legacyCard();
    expect(within(card).getByText(/^Off · /u)).toBeTruthy();
    expect(offeredBy(card)).toEqual([]);
    expect(within(card).queryByRole("switch")).toBeNull();
  });

  it("shows Differs on the overriding host on a legacy token server", async () => {
    const { harness, world } = legacyHarness({
      accounts: [githubAccount(1, {})],
      item: true,
    });
    world.hosts = [reachableHost];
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
    const card = accountItem(github, "Legacy GitHub");
    expect(
      (await within(card).findByTestId("differs-on-link")).textContent,
    ).toContain("Differs on Mac mini");
  });

  it("disconnects a legacy token server that was never switched on with only the server DELETE", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();

    await disconnectLegacy(writes);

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

    const read = await githubItem();
    await waitForOffer(() =>
      expect(offeredBy(accountItem(read, "octo-1"))).toContain("Disconnect"),
    );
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
    harness.queryClient.setQueryDefaults(
      connectorServicesEnvironmentKey("env-a"),
      {
        retryDelay: 0,
      },
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      json(500, {}),
    );
    renderPage(harness);

    const read = await githubItem();
    await waitForOffer(() =>
      expect(offeredBy(accountItem(read, "octo-1"))).toContain("Tools"),
    );
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(0));
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed}` }),
    ).toBeNull();
    expect(githubMenu()).not.toContain("Connect another account");
  });
});

describe("initial Connectors loading", () => {
  function expectPageLoading() {
    expect(
      screen
        .getByText("Loading connectors…")
        .closest("[data-settings-loading]"),
    ).toBeTruthy();
    expect(screen.queryByTestId("muted-agent-spinner")).toBeNull();
    expect(screen.queryByText("GitHub", { exact: true })).toBeNull();
    expect(screen.queryByRole("region", { name: "Connectors" })).toBeNull();
  }

  it("waits for tools even when the account is already connected", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const harness = mountGithub(world, "editor", [], []);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => held.promise);
    renderPage(harness);
    await waitFor(() =>
      expect(environmentARead(harness).state.status).toBe("success"),
    );
    expectPageLoading();
    held.resolve(json(200, { servers: [] }));
    const github = await githubItem();
    expect(accountItem(github, "octo-1")).toBeTruthy();
    expect(screen.queryByText("Loading connectors…")).toBeNull();
  });

  it("waits for accounts when the managed tools arrive first", async () => {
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

    await waitFor(() => {
      const tools = harness.queryClient.getQueryCache().findAll({
        predicate: (query) =>
          query.queryKey.includes("environment.configuration.mcpServers.list"),
      });
      expect(tools.map((read) => read.state.status)).toEqual(["success"]);
    });
    expectPageLoading();

    held.resolve(
      json(200, {
        connectors: [githubRow(world.accounts, world.personLinked)],
      }),
    );

    await waitForOffer(() =>
      expect(githubMenu()).toEqual(["Connect another account"]),
    );
    const github = await githubItem();
    expect(accountItem(github, "octo-1")).toBeTruthy();
    expect(
      within(github).queryByText("Couldn't load GitHub accounts. Try again."),
    ).toBeNull();
    expect(github.querySelector(SPINNER)).toBeNull();
  });
});

describe("a managed account's tools", () => {
  /** Opens octo-1's switches from its "⋯", once the tools read allows it. */
  async function openTools(github: HTMLElement): Promise<void> {
    const account = accountItem(github, "octo-1");
    await waitForOffer(() => expect(offeredBy(account)).toContain("Tools"));
    choose(account, "Tools");
  }

  it("opens its switches from Tools in the account's menu and closes them again", async () => {
    const account = githubAccount(1, {});
    const managed = managedGithubServer(account);
    const key = managed.managedGithub.nativeKey;
    const world = newWorld([account]);
    world.servers = [managed];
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
    renderPage(
      mountGithub(
        world,
        "editor",
        [declared],
        [hostMcpServer(key, ["search"])],
      ),
    );
    const github = await githubItem();
    const account1 = accountItem(github, "octo-1");
    const switches = () =>
      within(github).queryAllByRole("switch", { name: /search$/u });
    await waitForOffer(() => expect(offeredBy(account1)).toContain("Tools"));
    expect(switches()).toEqual([]);

    choose(account1, "Tools");

    await waitFor(() => expect(switches()).toHaveLength(1));

    await userEvent.click(
      within(account1).getByRole("button", { name: "Close" }),
    );

    expect(switches()).toEqual([]);
    expect(document.activeElement).toBe(rowButton(account1, "More for octo-1"));
  });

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

    await openTools(github);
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

    await openTools(github);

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
    await openTools(github);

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
