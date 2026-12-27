import {
  SPINNER,
  json,
  spinners,
  spinningButtons,
  newWorld,
  signedInAs,
  mountGithubReturns,
  GITHUB_ACCOUNT_PATHS,
  listAnswer,
  servicesReads,
  environmentARead,
  mountGithub,
  renderPage,
  githubItem,
  accountItem,
} from "./environment-connectors-github-test-support";

import {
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

import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";

import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";

import {
  declaredServer,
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
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";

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

describe("GitHub's accounts in the list", () => {
  it("names an account GitHub gave no login as GitHub account", async () => {
    const world = newWorld([
      githubAccount(1, {
        accountLogin: null,
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      }),
    ]);
    renderPage(mountGithub(world, "editor", [], []));

    const row = accountItem(await githubItem(), "GitHub account");

    expect(row.textContent).toContain("Waiting for a GitHub owner");
    expect(offeredBy(row)).toEqual(["Stop waiting"]);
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

  it("opens the account chooser from Use another account in GitHub's menu", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.signIn = signedInAs("linked", "octocat", false);
    const { harness } = await mountGithubReturns(world, "editor", {});
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
      listAnswer([]),
    );
    renderPage(harness);
    choose(await githubItem(), "Use another account");

    await screen.findByText("Signed in as octocat");
    const dialog = screen.getByRole("dialog", {
      name: "Choose a GitHub account",
    });
    expect(
      within(dialog).getByRole("button", { name: "Switch user" }),
    ).toBeTruthy();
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

  it("keeps New bot in GitHub's menu without offering Add a bot for a hand-added server", async () => {
    const { harness } = legacyHarness({ accounts: [], item: true });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    renderPage(harness);

    const github = await githubItem();
    await within(github).findByText("Legacy GitHub");

    expect(
      within(github).queryByRole("button", { name: "Add a bot" }),
    ).toBeNull();
    expect(menuOf(github)).toContain("New bot");
  });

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
      expect(offeredBy(accountItem(read, "octo-1"))).toContain(
        "Disconnect for Acme",
      ),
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
      expect(offeredBy(accountItem(read, "octo-1"))).toContain("Agents"),
    );
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(0));
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `Remove ${managed}` }),
    ).toBeNull();
    expect(
      within(read).queryByRole("button", { name: "Add account" }),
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

    const github = await githubItem();
    expect(menuOf(github)).toContain("Use another account");
    expect(accountItem(github, "octo-1")).toBeTruthy();
    expect(
      within(github).queryByText("Couldn't load GitHub accounts. Try again."),
    ).toBeNull();
    await waitFor(() => expect(github.querySelector(SPINNER)).toBeNull());
  });
});
