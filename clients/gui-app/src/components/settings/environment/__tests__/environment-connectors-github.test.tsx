import {
  SPINNER,
  serverCard,
  json,
  newWorld,
  servicesReads,
  environmentARead,
  topConnects,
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
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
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
import {
  headingOver,
  rowActions,
  settled,
} from "./environment-connectors-plain-row-support";

/** The account's name and whatever the row says after it, apart from its buttons. */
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
    expect(
      within(connected).getByRole("button", { name: "Disconnect octo-1" }),
    ).toBeTruthy();

    // An unapproved wait can only be cancelled; Connect is for an approved account or one being re-proved.
    const waiting = accountItem(github, "octo-2");
    // Only a connected account's repositories can be changed, so any other says its state in the line.
    expect(accountLine(waiting, "octo-2")).toBe(
      "octo-2 · Waiting for a GitHub owner",
    );
    expect(
      within(waiting).queryByRole("button", {
        name: "Waiting for a GitHub owner",
      }),
    ).toBeNull();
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
    expect(accountLine(disconnected, "octo-4")).toBe("octo-4 · Not connected");
    expect(
      within(disconnected).queryByRole("button", { name: "Not connected" }),
    ).toBeNull();
    expect(
      within(disconnected).getByRole("button", { name: "Reconnect" }),
    ).toBeTruthy();
    expect(
      within(disconnected).getByRole("button", { name: "Disconnect octo-4" }),
    ).toBeTruthy();
  });

  it.each([
    {
      status: "connected",
      statusReason: null,
      account: {},
      note: "",
      actions: ["Disconnect octo-1"],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
      account: {},
      note: "",
      actions: ["Cancel request for octo-1"],
    },
    {
      status: "awaiting_approval",
      statusReason: "github_install_approved",
      account: {},
      note: "",
      actions: ["Connect", "Cancel request for octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_installation_suspended",
      account: {},
      note: "",
      actions: ["Reconnect", "Disconnect octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_installation_suspended",
      account: { manageUrl: null },
      note: "with no page on GitHub",
      actions: ["Disconnect octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_unavailable",
      account: {},
      note: "",
      actions: ["Disconnect octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_reproving",
      account: {},
      note: "",
      actions: ["Reconnect", "Disconnect octo-1"],
    },
    {
      status: "disconnected",
      statusReason: "github_reproving",
      account: { viewerCanFinish: false },
      note: "which this person can't finish",
      actions: ["Disconnect octo-1"],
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
      const offered: readonly string[] = actions;
      for (const name of [
        "Connect",
        "Reconnect",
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
      "octo-7 · 3 repositoriesConnected",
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

  it.each([
    {
      state: "suspended",
      statusReason: "github_installation_suspended",
      buttons: ["Disconnect octo-1"],
    },
    {
      state: "unavailable",
      statusReason: "github_unavailable",
      buttons: ["Disconnect octo-1"],
    },
    {
      state: "being checked again",
      statusReason: "github_reproving",
      buttons: ["Reconnect", "Disconnect octo-1"],
    },
  ] as const)(
    "stands under Connected with only an account that is $state, and asks before disconnecting it",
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

      await waitFor(() => expect(headingOver(github)).toBe("Connected 1"));
      expect(topConnects(github).map((button) => button.textContent)).toEqual([
        "Connect another account",
      ]);
      const account = accountItem(github, "octo-1");
      expect(accountLine(account, "octo-1")).toBe("octo-1 · Not connected");
      expect(rowActions(account)).toEqual(buttons);
      await settled(harness);
      const sent = harness.cloudRequests.length;

      await userEvent.click(
        within(account).getByRole("button", { name: "Disconnect octo-1" }),
      );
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
      heading: "Available 1",
      top: "Connect",
      line: "Waiting for a GitHub owner",
      actions: ["Cancel request for octo-1"],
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
      heading: "Connected 1",
      top: "Connect another account",
      line: "Approved on GitHub. Connect to finish.",
      actions: ["Connect", "Cancel request for octo-1"],
    },
  ])(
    "stands under $heading with $accounts",
    async ({ github: accounts, heading, top, line, actions }) => {
      renderPage(mountGithub(newWorld(accounts), "editor", [], []));
      const github = await githubItem();

      await waitFor(() => expect(headingOver(github)).toBe(heading));
      expect(topConnects(github).map((button) => button.textContent)).toEqual([
        top,
      ]);
      const request = accountItem(github, "octo-1");
      expect(
        within(request).queryByText(line, { exact: false }),
      ).not.toBeNull();
      expect(
        rowActions(request).filter((name) => !name.includes("repositor")),
      ).toEqual(actions);
    },
  );

  it("gives a viewer the person link and an account's repositories, never an account action", async () => {
    const world = newWorld([githubAccount(1, {})]);
    renderPage(mountGithub(world, "viewer", [], []));
    const github = await githubItem();

    expect(
      within(github).getByRole("button", { name: "Link my account" }),
    ).toBeTruthy();
    expect(
      within(github).getByRole("button", { name: "3 repositories" }),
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
    await within(github).findByRole("button", { name: "Disconnect" });
    const row = serverCard(github, "Old GitHub");
    expect(
      within(row).getByRole("button", { name: /^Old GitHub/u }),
    ).toHaveProperty("disabled", true);
    // Its name button is disabled: a legacy GitHub card never opens.
    expect(rowActions(row)).toEqual(["Old GitHub", "Disconnect"]);
    expect(within(row).queryByRole("switch")).toBeNull();
    // The managed account's server is the GitHub row's: no whole-server
    // switch, edit or Remove of its own.
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed}` }),
    ).toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Disconnect" }));
    expect(
      within(await screen.findByRole("dialog")).getByText(
        "Disconnect Old GitHub?",
      ),
    ).toBeTruthy();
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
    return serverCard(await githubItem(), "Legacy GitHub");
  }

  async function turnLegacyOn(): Promise<void> {
    await userEvent.click(
      within(await legacyCard()).getByRole("button", {
        name: "Turn on Legacy GitHub",
      }),
    );
    await waitFor(async () =>
      expect(rowActions(await legacyCard())).toEqual([
        "Legacy GitHub",
        "Disconnect",
      ]),
    );
  }

  /** Disconnect on the legacy server: it asks, sending nothing more, then removes. */
  async function disconnectLegacy(
    writes: () => readonly unknown[],
  ): Promise<void> {
    const sent = writes().length;
    fireEvent.click(
      within(await legacyCard()).getByRole("button", { name: "Disconnect" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Disconnect Legacy GitHub?")).toBeTruthy();
    expect(writes()).toHaveLength(sent);
    const confirm = dialog.getByRole("button", { name: "Disconnect" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    fireEvent.click(confirm);
  }

  it("lists a switched-off legacy token server under GitHub beside a live account, and Turn on restores it with an item PUT", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const card = await legacyCard();
    expect(rowActions(card)).toEqual([
      "Legacy GitHub",
      "Turn on Legacy GitHub",
      "Disconnect",
    ]);
    expect(within(card).queryByRole("switch")).toBeNull();
    expect(within(card).queryByLabelText(/token/iu)).toBeNull();

    await turnLegacyOn();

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
      group: "Connected",
      turnOn: false,
    },
    {
      holding: "a pasted token that is off",
      item: false,
      signedIn: true,
      group: "Connected",
      turnOn: true,
    },
    {
      holding: "no sign-in",
      item: false,
      signedIn: false,
      group: "Available",
      turnOn: false,
    },
  ])(
    "lists GitHub under $group with no App account and a legacy server holding $holding",
    async ({ item, signedIn, group, turnOn }) => {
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

      // Group headings draw once loading ends.
      await waitFor(() =>
        expect(headingOver(github).startsWith(group)).toBe(true),
      );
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
    await waitFor(() =>
      expect(headingOver(github).startsWith("Connected")).toBe(true),
    );
    const card = await legacyCard();
    // Its name button carries the line that says it is off.
    expect(rowActions(card)).toEqual(["Legacy GitHubDisabled"]);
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
    const card = serverCard(github, "Legacy GitHub");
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
    await screen.findByRole("button", { name: "Disconnect octo-1" });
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
  it("opens and closes its switches from the Tools for button, which says whether they are open", async () => {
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
    const tools = await within(github).findByRole("button", {
      name: "Tools for octo-1",
    });
    const switches = () =>
      within(github).queryAllByRole("switch", { name: /search$/u });
    expect(tools.getAttribute("aria-expanded")).toBe("false");
    expect(switches()).toEqual([]);

    await userEvent.click(tools);

    expect(tools.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(switches()).toHaveLength(1));

    await userEvent.click(tools);

    expect(tools.getAttribute("aria-expanded")).toBe("false");
    expect(switches()).toEqual([]);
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
