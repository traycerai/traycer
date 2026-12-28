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
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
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

  it("puts the hand-added server's Remove action in GitHub's menu and asks first", async () => {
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
      expect(menuOf(github)).toContain("Remove MCP server"),
    );
    expect(github.textContent).toContain("octo-1");
    expect(github.textContent).not.toContain(custom.name);
    // The managed account's server stays part of the account summary.
    const managed = managedGithubServer(first).name;
    expect(screen.queryByRole("switch", { name: managed })).toBeNull();
    expect(menuOf(github).some((item) => item.includes(managed))).toBe(false);

    choose(github, "Remove MCP server");
    expect(
      within(await screen.findByRole("dialog")).getByText("Remove MCP server?"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toContain(
      "stop working with",
    );
    expect(
      harness.cloudRequests.filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  it("closes a hand-added server's Remove question when the role becomes viewer, sends nothing, and leaves it closed", async () => {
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
    await waitForOffer(() =>
      expect(menuOf(github)).toContain("Remove MCP server"),
    );
    await settled(harness);

    choose(github, "Remove MCP server");
    expect(await screen.findByRole("dialog")).toBeTruthy();

    view.rerender(pageAs("viewer"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    view.rerender(pageAs("editor"));
    await waitForOffer(() =>
      expect(menuOf(github)).toContain("Remove MCP server"),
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

  it.each([false, true])(
    "shows the installed OAuth server once and offers account choice only when configured (app %s)",
    async (configured) => {
      const world = newWorld([]);
      world.servers = [oauthAuthnServer(custom, "CONNECTED", true)];
      const harness = mountGithub(world, "editor", [custom], []);
      if (!configured)
        harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
          json(200, { connectors: [] }),
        );
      renderPage(harness);
      const github = await githubItem();
      await waitForOffer(() =>
        expect(menuOf(github)).toContain("Remove MCP server"),
      );
      expect(standingOf(github)).toBe("Connected · MCP server");
      expect(
        within(github).queryAllByRole("button", { name: "Choose an account" }),
      ).toHaveLength(configured ? 1 : 0);
      expect(within(github).queryByText(custom.name)).toBeNull();
      await userEvent.type(
        screen.getByRole("searchbox", { name: "Search connectors" }),
        custom.name,
      );
      expect(await githubItem()).toBeTruthy();
      choose(github, "Remove MCP server");
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("stop working with GitHub");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(github).getByRole("button", { name: "More for GitHub" }),
        ),
      );
    },
  );

  it("keeps the sign-in status for an installed server after OAuth ends", async () => {
    const world = newWorld([]);
    world.servers = [oauthAuthnServer(custom, "DISCONNECTED", false)];
    renderPage(mountGithub(world, "editor", [custom], []));
    const github = await githubItem();
    await waitFor(() =>
      expect(standingOf(github)).toBe("Not logged in · api.githubcopilot.com"),
    );
    expect(menuOf(github)).not.toContain("Turn on");
  });

  it.each(["GitHub Work", custom.name])(
    "names saved servers and confirms only the selected one (%s)",
    async (name) => {
      const other = declaredServer({
        ...custom,
        name,
        serverId: "srv-github-work",
      });
      const numbered = declaredServer({
        ...custom,
        name: custom.name + " 2",
        serverId: "srv-numbered",
        item: null,
      });
      const world = newWorld([]);
      world.servers = [custom, other, numbered].map((server) =>
        oauthAuthnServer(server, "CONNECTED", true),
      );
      renderPage(mountGithub(world, "editor", [custom, other, numbered], []));
      const github = await githubItem();
      await waitFor(() =>
        expect(standingOf(github)).toBe("Connected · 2 MCP servers"),
      );
      const second = name === custom.name ? name + " 3" : name;
      const first = name === custom.name ? custom.name + " 1" : custom.name;
      const items = menuOf(github);
      expect(items).toContain("Remove " + numbered.name);
      expect(items).toContain("Remove " + first);
      expect(items).toContain("Remove " + second);
      choose(github, "Remove " + second);
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(`Remove ${second}?`);
      expect(dialog.textContent).not.toContain("stop working with");
    },
  );

  it.each([
    { authType: "NO_AUTH", headers: true, line: "On" },
    { authType: "OAUTH", headers: true, line: "On" },
    { authType: "OAUTH", headers: false, line: "On · API key" },
  ] as const)(
    "reports a server's own credential for $authType, headers $headers",
    async ({ authType, headers, line }) => {
      const world = newWorld([]);
      world.servers = [
        {
          ...authnMcpServer(custom),
          authType,
          status: "DISCONNECTED",
          credentials: {
            oauth: { present: false },
            customHeaders: {
              present: headers,
              secretId: headers ? "header-id" : null,
            },
            pat: { present: !headers, secretId: headers ? null : "key-id" },
          },
        },
      ];
      renderPage(mountGithub(world, "editor", [custom], []));
      const github = await githubItem();
      expect(standingOf(github)).toBe(line);
    },
  );

  it.each([
    {
      account: {
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      },
      line: "Waiting for a GitHub owner",
    },
    {
      account: { status: "disconnected", reason: "suspended" },
      line: "Suspended on GitHub",
    },
    {
      account: { status: "disconnected", reason: "sign_in_ended" },
      line: "Not connected",
    },
  ] as const)(
    "keeps active server status and New bot above an account showing $line",
    async ({ account, line }) => {
      const world = newWorld([githubAccount(1, account)]);
      const ended = line === "Not connected";
      world.signIn = signedInAs(ended ? "ended" : "linked", "octocat", false);
      world.servers = [oauthAuthnServer(custom, "CONNECTED", true)];
      renderPage(mountGithub(world, "editor", [custom], []));
      const github = await githubItem();
      expect(standingOf(github)).toBe("Connected · MCP server");
      expect(github.textContent).toContain(line);
      if (ended)
        expect(
          within(github).getByRole("button", { name: "Sign in" }),
        ).toBeTruthy();
      expect(menuOf(github)).toContain("New bot");
    },
  );

  const accountCases = {
    none: [],
    waiting: [
      githubAccount(1, {
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      }),
    ],
    suspended: [
      githubAccount(1, { status: "disconnected", reason: "suspended" }),
    ],
    ended: [
      githubAccount(1, { status: "disconnected", reason: "sign_in_ended" }),
    ],
    connected: [githubAccount(1, {})],
  };
  const another = "Use another account";
  const unlink = "Unlink my account";
  const disconnect = "Disconnect for Acme";
  const remove = "Remove MCP server";
  const bot = "New bot";
  const turnOn = "Turn on";
  const change = "Change repositories";
  const add = ["Add account"];
  const signIn = ["Sign in"];
  const pick = ["Choose an account"];
  const reconnect = ["Reconnect octo-1", disconnect];
  const absent = { buttons: ["Connect"], menu: [] };
  const noServer = { buttons: add, menu: [] };
  const linkedOnly = { buttons: add, menu: [another, unlink] };
  const signInOnly = { buttons: signIn, menu: [another, unlink] };
  const active = { buttons: [], menu: [another, bot, remove] };
  const activeLinked = { buttons: [], menu: [another, bot, unlink, remove] };
  const off = { buttons: [], menu: [another, turnOn, remove] };
  const offLinked = { buttons: [], menu: [another, unlink, turnOn, remove] };
  // One column per user sign-in, independent of the account's status.
  // Without a server the app keeps its existing Add account button.
  const inactive = [
    ["none", noServer, linkedOnly, linkedOnly],
    ["active", active, activeLinked, activeLinked],
    ["off", off, offLinked, offLinked],
  ] as const;
  const connected = (tail: string[]) => {
    const guest = { buttons: [], menu: [another, change, disconnect, ...tail] };
    const signed = {
      buttons: [],
      menu: [another, change, unlink, disconnect, ...tail],
    };
    return [guest, signed, signed] as const;
  };
  const actions = [
    ["none", "none", absent, absent, absent],
    [
      "none",
      "active",
      { buttons: pick, menu: [bot, remove] },
      { ...activeLinked, buttons: pick },
      { ...activeLinked, buttons: pick },
    ],
    [
      "none",
      "off",
      { buttons: pick, menu: [turnOn, remove] },
      { ...offLinked, buttons: pick },
      { ...offLinked, buttons: pick },
    ],
    ...inactive.map((row) => ["waiting", ...row] as const),
    ...inactive.map((row) => ["suspended", ...row] as const),
    ["ended", "none", noServer, linkedOnly, signInOnly],
    [
      "ended",
      "active",
      active,
      activeLinked,
      { ...activeLinked, buttons: signIn },
    ],
    ["ended", "off", off, offLinked, { ...offLinked, buttons: signIn }],
    ["connected", "none", ...connected([])],
    ["connected", "active", ...connected([remove])],
    ["connected", "off", ...connected([turnOn, remove])],
  ] as const;
  const roles = ["editor", "viewer"] as const;
  const users = ["none", "linked", "ended"] as const;
  it.each(
    actions.flatMap(([state, server, none, linked, ended]) =>
      users.flatMap((user) =>
        roles.map((role) => ({
          role,
          state,
          server,
          user,
          ...{ none, linked, ended }[user],
        })),
      ),
    ),
  )(
    "$role actions for $state account, $server server and $user user",
    async ({ role, state, server, user, buttons, menu }) => {
      const world = newWorld(accountCases[state]);
      if (user !== "none") world.signIn = signedInAs(user, "octocat", false);
      const servers =
        server === "none"
          ? []
          : [
              server === "active"
                ? custom
                : declaredServer({ ...custom, item: null }),
            ];
      world.servers = servers.map((saved) =>
        oauthAuthnServer(saved, "CONNECTED", true),
      );
      const harness = mountGithub(world, role, servers, []);
      renderPage(harness);
      await settled(harness);
      const github = await githubItem();
      const editor = role === "editor";
      expect(offeredBy(github)).toEqual(editor ? [...buttons, ...menu] : []);
      expect(menuOf(github)).toEqual(editor ? menu : []);
      const accountActions = {
        none: [],
        waiting: ["Copy message", "Stop waiting"],
        suspended: ["Unsuspend on GitHub", disconnect],
        ended: user === "ended" ? [disconnect] : reconnect,
        connected: [],
      };
      expect(
        within(github).queryAllByRole("listitem").flatMap(offeredBy),
      ).toEqual(editor ? accountActions[state] : []);
    },
  );

  it("lets an editor switch users after sign-in ends with only a saved server", async () => {
    const world = newWorld([]);
    world.signIn = signedInAs("ended", "octocat", false);
    world.servers = [oauthAuthnServer(custom, "CONNECTED", true)];
    const harness = mountGithub(world, "editor", [custom], []);
    const { wire } = await mountConnectorReturns(harness, {});
    renderPage(harness);
    await settled(harness);
    choose(await githubItem(), "Use another account");
    const dialog = await screen.findByRole("dialog", {
      name: "Choose a GitHub account",
    });
    expect(wire.prepares()).toEqual([]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Switch user" }),
    );
    await waitFor(() => expect(wire.prepares()).toHaveLength(1));
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "switch",
    });
  });

  it("leaves GitHub absent without a service or a saved server", async () => {
    const harness = mountGithub(newWorld([]), "editor", [], []);
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      json(200, { connectors: [] }),
    );
    renderPage(harness);
    await settled(harness);
    expect(screen.queryByText("GitHub", { exact: true })).toBeNull();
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

  async function turnLegacyOn(): Promise<void> {
    choose(await githubItem(), "Turn on");
    const card = await githubItem();
    await waitForOffer(() =>
      expect(menuOf(card)).toContain("Remove MCP server"),
    );
  }

  /** Remove on the legacy server: it asks, sending nothing more, then removes. */
  async function removeLegacy(writes: () => readonly unknown[]): Promise<void> {
    const sent = writes().length;
    choose(await githubItem(), "Remove MCP server");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Remove MCP server?")).toBeTruthy();
    expect(writes()).toHaveLength(sent);
    const confirm = dialog.getByRole("button", { name: "Remove" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    fireEvent.click(confirm);
  }

  it("restores the switched-off server from the connected account menu with an item PUT", async () => {
    const { harness, writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    expect(menuOf(github)).toEqual(
      expect.arrayContaining(["Turn on", "Remove MCP server"]),
    );
    expect(within(github).queryByRole("switch")).toBeNull();
    expect(within(github).queryByLabelText(/token/iu)).toBeNull();
    const put = harness.cloudResponses.get(`PUT ${ITEMS_PATH}`);
    if (put === undefined) throw new Error("The item PUT is not answered.");
    const held = Promise.withResolvers<void>();
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, (request) =>
      held.promise.then(() => put(request)),
    );
    choose(github, "Turn on");

    // GitHub keeps focus while the server write is pending.
    const more = within(github).getByRole("button", {
      name: "More for GitHub",
    });
    await waitFor(() => expect(spinningButtons(github)).toEqual([more]));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(spinners(github)).toHaveLength(1);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(more);

    held.resolve();
    await waitForOffer(() =>
      expect(menuOf(github)).toContain("Remove MCP server"),
    );
    await waitFor(() => expect(spinningButtons(github)).toEqual([]));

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

  it("keeps a failed removal on GitHub and returns focus to More", async () => {
    const { harness, writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    harness.cloudResponses.set(
      `DELETE ${MCP_SERVERS_PATH}/${legacy.serverId}`,
      () => json(409, { error: "refused", code: "in_use" }),
    );
    await removeLegacy(writes);
    expect(
      await within(github).findByText("Couldn't remove this server."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(github).getByRole("button", { name: "More for GitHub" }),
      ),
    );
    expect(menuOf(github)).toContain("Remove MCP server");
    expect(accountItem(github, "octo-1")).toBeTruthy();
  });

  it("removes a legacy token server that is on by deleting its item and then the server", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();
    await turnLegacyOn();

    await removeLegacy(writes);

    await waitForOffer(() =>
      expect(menuOf(github)).not.toContain("Remove MCP server"),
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
      standing: "On · API key",
      turnOn: false,
    },
    {
      holding: "a pasted token that is off",
      item: false,
      signedIn: true,
      standing: "Off",
      turnOn: true,
    },
    {
      holding: "no sign-in",
      item: false,
      signedIn: false,
      standing: "Off",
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

      expect(isTile(github)).toBe(false);
      await waitFor(() => expect(standingOf(github)).toBe(standing));
      expect(menuOf(github).includes("Turn on")).toBe(turnOn);
    },
  );

  it("keeps New bot in GitHub's menu without offering Add a bot for a hand-added server", async () => {
    const { harness } = legacyHarness({ accounts: [], item: true });
    await teamPageSignedIn();
    admitCurrentUserToTeamWindow();
    renderPage(harness);

    const github = await githubItem();
    expect(
      within(github).queryByRole("button", { name: "Add a bot" }),
    ).toBeNull();
    expect(menuOf(github)).toContain("New bot");
  });

  it("gives a viewer no Turn on or Remove on a switched-off legacy token server", async () => {
    const off = declaredServer({ ...legacy, item: null });
    const world = newWorld([]);
    world.servers = [
      { ...authnMcpServer(off), status: "CONNECTED", authType: "PAT" },
    ];
    renderPage(mountGithub(world, "viewer", [off], []));

    const github = await githubItem();
    expect(isTile(github)).toBe(false);
    expect(within(github).getByText("Off", { exact: true })).toBeTruthy();
    expect(offeredBy(github)).toEqual([]);
    expect(within(github).queryByRole("switch")).toBeNull();
  });

  it.each(["editor", "viewer"] as const)(
    "shows host differences for a %s without granting edit actions",
    async (role) => {
      const world = newWorld([githubAccount(1, {})]);
      world.servers = [
        { ...authnMcpServer(legacy), status: "CONNECTED", authType: "PAT" },
      ];
      const harness = mountGithub(world, role, [legacy], []);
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
      await waitForOffer(() =>
        expect(menuOf(github)).toContain("Differs on Mac mini"),
      );
      if (role === "viewer")
        expect(menuOf(github)).toEqual(["Differs on Mac mini"]);
      else expect(menuOf(github)).toContain("Remove MCP server");
    },
  );

  it("removes a legacy token server that was never switched on with only the server DELETE", async () => {
    const { writes } = await mountLegacy({
      accounts: [githubAccount(1, {})],
      item: false,
    });
    const github = await githubItem();

    await removeLegacy(writes);

    await waitForOffer(() =>
      expect(menuOf(github)).not.toContain("Remove MCP server"),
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
