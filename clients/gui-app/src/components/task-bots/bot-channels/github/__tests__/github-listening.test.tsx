import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { githubAccount } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  ADDRESS,
  githubServer,
  holdingNotifications,
  installKeyOf,
  LABS,
  nameIn,
  onGithub,
  openPanel,
  openRepositories,
  rowSaying,
  setupGithubWorld,
} from "./github-channel-test-support";

const world = setupGithubWorld();

/** The bot limited to these repositories of `acme`, by their numbers. */
function limitedTo(...numbers: readonly number[]) {
  return [
    {
      ...onGithub([ACME]),
      state: "narrowed" as const,
      scopes: numbers.map((number) => ({
        installKey: installKeyOf(ACME),
        scopeKey: `repo:${number}`,
      })),
    },
  ];
}

function repository(menu: HTMLElement, name: string | RegExp): HTMLElement {
  return within(menu).getByRole("menuitemcheckbox", { name });
}

function writes(server: Server) {
  return opsOf(server, "mentions.update").map(({ write }) => write);
}

describe("where the bot listens", () => {
  it("writes every ticked repository once per distinct pick under rapid presses, the menu staying open", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], { mentionsUpdateGate: gate.promise });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    const menu = await openRepositories(user, panel, "All repositories");
    const api = await within(menu).findByRole("menuitemcheckbox", {
      name: "acme/api",
    });
    const web = repository(menu, "acme/web");

    await holdingNotifications(async () => {
      await act(async () => {
        api.click();
        api.click();
        await Promise.resolve();
      });
      await act(async () => {
        web.click();
        await Promise.resolve();
      });
    });
    gate.resolve();

    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThanOrEqual(3),
    );
    await rowSaying(`${ADDRESS} · only in 2 repositories`);
    expect(screen.getByRole("menu")).toBe(menu);
    expect(writes(server).map(({ scopeKeys }) => scopeKeys)).toEqual([
      ["repo:1"],
      ["repo:1", "repo:3"],
    ]);
  });

  it("writes all repositories again, and sends nothing when All repositories is already active", async () => {
    const server = githubServer([ACME], { mentions: limitedTo(3) });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · only in acme/web`,
    );
    const menu = await openRepositories(user, panel, "web");

    await user.click(
      within(menu).getByRole("menuitem", { name: "All repositories" }),
    );

    await rowSaying(ADDRESS);
    const again = await openRepositories(user, panel, "All repositories");
    await user.click(
      within(again).getByRole("menuitem", { name: "All repositories" }),
    );
    expect(writes(server)).toEqual([
      expect.objectContaining({ scopeKeys: ["all"] }),
    ]);
  });

  it.each([
    {
      caseName: "too many rules (over 128)",
      failure: { kind: "binding_limit" },
      line: "Too many repositories. Choose fewer, or All repositories.",
    },
    {
      caseName: "server is unavailable",
      failure: { kind: "unavailable" },
      line: "Couldn’t save. Try again.",
    },
  ] as const)(
    "shows a tick at once and takes it back, saying $line, when $caseName",
    async ({ failure, line }) => {
      const gate = Promise.withResolvers<void>();
      const server = githubServer([ACME], {
        mentionsUpdateGate: gate.promise,
        mentionsUpdateFailure: failure,
      });
      const user = userEvent.setup();
      const panel = await openPanel(world, user, server, ADDRESS);
      const menu = await openRepositories(user, panel, "All repositories");

      await user.click(
        await within(menu).findByRole("menuitemcheckbox", { name: "acme/web" }),
      );
      await rowSaying(`${ADDRESS} · only in acme/web`);
      gate.resolve();

      await rowSaying(ADDRESS);
      await within(panel).findByText(line);
    },
  );

  it("shortens the picked repository only on the Mentions button", async () => {
    const label = "a-long-organization-name/docs";
    const server = githubServer([ACME], {
      options: [{ key: "repo:2", label }],
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    const menu = await openRepositories(user, panel, "All repositories");
    await user.click(
      await within(menu).findByRole("menuitemcheckbox", { name: label }),
    );
    await user.keyboard("{Escape}");
    await world.writesSettled();
    await rowSaying(`${ADDRESS} · only in ${label}`);

    const reopened = await openRepositories(user, panel, "docs");
    expect(repository(reopened, label).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("keeps the last tick", async () => {
    const server = githubServer([ACME], { mentions: limitedTo(3) });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · only in acme/web`,
    );
    const menu = await openRepositories(user, panel, "web");

    const only = await within(menu).findByRole("menuitemcheckbox", {
      name: "acme/web",
    });

    expect(only.getAttribute("aria-disabled")).toBe("true");
  });

  it("lists a repository that is off GitHub, to be unticked", async () => {
    const server = githubServer([ACME], { mentions: limitedTo(3, 9) });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · only in 2 repositories`,
    );
    const menu = await openRepositories(user, panel, "2 repositories");

    await user.click(
      await within(menu).findByRole("menuitemcheckbox", {
        name: /^Repository 9 ?Not connected$/,
      }),
    );

    await waitFor(() =>
      expect(writes(server).map(({ scopeKeys }) => scopeKeys)).toEqual([
        ["repo:3"],
      ]),
    );
  });

  it("keeps the full name in the disconnected notice and menu", async () => {
    const server = githubServer([ACME], {
      mentions: [
        {
          ...onGithub([ACME]),
          state: "narrowed",
          scopes: [
            {
              installKey: installKeyOf(ACME),
              scopeKey: "repo:9",
              label: "acme/docs",
            },
          ],
        },
      ],
    });
    const user = userEvent.setup();

    const panel = await openPanel(
      world,
      user,
      server,
      "acme/docs isn’t connected",
    );
    within(panel).getByText("acme/docs isn’t connected");
    const menu = await openRepositories(user, panel, "docs");

    await within(menu).findByRole("menuitemcheckbox", {
      name: /^acme\/docs ?Not connected$/,
    });
  });

  it.each([
    { scenario: "the only tick", keepWeb: false },
    { scenario: "one of several ticks", keepWeb: true },
  ])(
    "saves a transferred repository under its new account when it is $scenario",
    async ({ keepWeb }) => {
      const accounts = [ACME, LABS];
      world.state.accounts = accounts;
      const from = installKeyOf(ACME);
      const to = installKeyOf(LABS);
      const oldName = `${ACME.accountLogin}/api`;
      const newName = `${LABS.accountLogin}/api`;
      const kept = keepWeb ? [{ installKey: from, scopeKey: "repo:3" }] : [];
      const server = githubServer(accounts, {
        mentions: [
          {
            ...onGithub(accounts),
            state: "narrowed",
            scopes: [
              ...kept,
              { installKey: from, scopeKey: "repo:1", label: oldName },
            ],
          },
        ],
        optionsByInstall: {
          [from]: [{ key: "repo:3", label: `${ACME.accountLogin}/web` }],
          [to]: [{ key: "repo:1", label: newName }],
        },
      });
      const user = userEvent.setup();
      const panel = await openPanel(
        world,
        user,
        server,
        keepWeb
          ? `${ADDRESS} · only in 2 repositories`
          : `${oldName} isn’t connected`,
      );
      const menu = await openRepositories(
        user,
        panel,
        keepWeb ? "2 repositories" : "api",
      );

      await user.click(
        await within(menu).findByRole("menuitemcheckbox", { name: newName }),
      );
      await world.writesSettled();

      expect(server.state.mentions).toMatchObject([
        {
          state: "narrowed",
          scopes: [...kept, { installKey: to, scopeKey: "repo:1" }],
        },
      ]);
    },
  );

  it("lists each account's repositories under its name", async () => {
    world.state.accounts = [ACME, LABS];
    const server = githubServer([ACME, LABS], {
      optionsByInstall: {
        [installKeyOf(ACME)]: [{ key: "repo:3", label: "acme/web" }],
        [installKeyOf(LABS)]: [{ key: "repo:4", label: "acme-labs/kiosk" }],
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);

    const menu = await openRepositories(user, panel, "All repositories");

    await within(menu).findByRole("menuitemcheckbox", {
      name: "acme-labs/kiosk",
    });
    expect(menu.textContent).toBe(
      "All repositoriesacmeacme/webacme-labsacme-labs/kiosk",
    );
    expect(
      within(menu).getByText("acme").classList.contains("normal-case"),
    ).toBe(true);
  });

  it("keeps the name from the last page on the row after closing the menu", async () => {
    const server = githubServer([ACME], {
      mentions: [
        {
          ...onGithub([ACME]),
          state: "narrowed",
          scopes: [
            {
              installKey: installKeyOf(ACME),
              scopeKey: "repo:4",
              label: "acme/old",
            },
          ],
        },
      ],
      moreOptions: [{ key: "repo:4", label: "acme/kiosk" }],
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · only in acme/old`,
    );
    const menu = await openRepositories(user, panel, "old");
    await user.click(
      await within(menu).findByRole("menuitem", { name: "Show more" }),
    );
    await within(menu).findByRole("menuitemcheckbox", { name: "acme/kiosk" });
    await user.keyboard("{Escape}");
    await rowSaying(`${ADDRESS} · only in acme/kiosk`);
  });

  it("ignores the closed menu's last page when it answers before the reopened menu's page", async () => {
    const server = githubServer([ACME], {
      mentions: limitedTo(4),
      moreOptions: [{ key: "repo:4", label: "acme/older" }],
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · only in Repository 4`,
    );
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const askForMore = async (gate: Promise<void>) => {
      const menu = await openRepositories(user, panel, "Repository 4");
      const more = await within(menu).findByRole("menuitem", {
        name: "Show more",
      });
      server.state.optionsGate = gate;
      await user.click(more);
      return menu;
    };

    await askForMore(first.promise);
    await user.keyboard("{Escape}");
    const reopened = await askForMore(second.promise);
    expect(
      opsOf(server, "options.list").map(({ query }) => query.cursor),
    ).toEqual([undefined, "page-2", "page-2"]);

    await act(async () => {
      first.resolve();
      await first.promise;
    });
    server.state.moreOptions = [{ key: "repo:4", label: "acme/newer" }];
    second.resolve();
    await within(reopened).findByRole("menuitemcheckbox", {
      name: "acme/newer",
    });
    await user.keyboard("{Escape}");
    await rowSaying(`${ADDRESS} · only in acme/newer`);
  });

  it("keeps Try again when Show more answers after a failed first-page refresh", async () => {
    const server = githubServer([ACME], {
      moreOptions: [{ key: "repo:4", label: "acme/kiosk" }],
    });
    const user = userEvent.setup();
    const view = await world.mountConnect(server, {}, {});
    await rowSaying(ADDRESS);
    await user.click(screen.getByRole("button", { name: "GitHub settings" }));
    const panel = await screen.findByRole("dialog", {
      name: "Listening in GitHub",
    });
    const menu = await openRepositories(user, panel, "All repositories");
    const more = await within(menu).findByRole("menuitem", {
      name: "Show more",
    });
    const page = Promise.withResolvers<void>();
    server.state.optionsGate = page.promise;
    await user.click(more);
    server.state.optionsGate = null;
    server.state.optionsFailureByCursor = { root: { kind: "unavailable" } };
    await view.readAgain();
    page.resolve();
    await within(menu).findByRole("menuitem", { name: "Try again" });
  });

  it("keeps a refreshed first page when the previous final page arrives before the menu redraws", async () => {
    const server = githubServer([ACME], {
      mentions: limitedTo(3),
      moreOptions: [{ key: "repo:4", label: "acme/kiosk" }],
    });
    const user = userEvent.setup();
    const view = await world.mountConnect(server, {}, {});
    await rowSaying(`${ADDRESS} · only in acme/web`);
    await user.click(screen.getByRole("button", { name: "GitHub settings" }));
    const panel = await screen.findByRole("dialog", {
      name: "Listening in GitHub",
    });
    const menu = await openRepositories(user, panel, "web");
    const more = await within(menu).findByRole("menuitem", {
      name: "Show more",
    });
    await holdingNotifications(async () => {
      server.state.options = [{ key: "repo:3", label: "acme/updated" }];
      await view.readAgain();
      await user.click(more);
    });
    await rowSaying(`${ADDRESS} · only in acme/updated`);
  });

  it("reads later pages again after reopening the repository menu", async () => {
    const server = githubServer([ACME], {
      moreOptions: [{ key: "repo:4", label: "acme/kiosk" }],
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    const menu = await openRepositories(user, panel, "All repositories");

    await user.click(
      await within(menu).findByRole("menuitem", { name: "Show more" }),
    );

    await within(menu).findByRole("menuitemcheckbox", { name: "acme/kiosk" });
    await user.keyboard("{Escape}");

    server.state.moreOptions = [{ key: "repo:4", label: "acme/renamed" }];
    const reopened = await openRepositories(user, panel, "All repositories");
    await user.click(
      await within(reopened).findByRole("menuitem", { name: "Show more" }),
    );
    await within(reopened).findByRole("menuitemcheckbox", {
      name: "acme/renamed",
    });
    expect(within(reopened).queryByText("acme/kiosk")).toBeNull();
  });

  it("reads a list that didn't load again", async () => {
    const server = githubServer([ACME], {
      optionsFailureByCursor: { root: { kind: "unavailable" } },
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    const menu = await openRepositories(user, panel, "All repositories");
    const again = await within(menu).findByRole("menuitem", {
      name: "Try again",
    });
    server.state.optionsFailureByCursor = null;

    await user.click(again);

    await within(menu).findByRole("menuitemcheckbox", { name: "acme/web" });
  });
});

describe("the bot's names", () => {
  it("lists none where the accounts share one", async () => {
    world.state.accounts = [ACME, LABS];
    const user = userEvent.setup();

    const panel = await openPanel(
      world,
      user,
      githubServer([ACME, LABS], {}),
      ADDRESS,
    );

    expect(within(panel).queryByRole("region", { name: "Names" })).toBeNull();
  });

  it("lists each account's own and changes one in its window", async () => {
    world.state.accounts = [ACME, LABS];
    const server = githubServer([ACME, LABS], {
      mentions: [
        {
          ...onGithub([ACME, LABS]),
          names: [nameIn(ACME, "Reviewer"), nameIn(LABS, "Reviewer 2")],
        },
      ],
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, "2 names");
    const names = within(panel).getByRole("region", { name: "Names" });
    expect(names.textContent).toBe(
      `Namesacme${ADDRESS}Changeacme-labs${ADDRESS} 2Change`,
    );

    await user.click(
      within(names).getByRole("button", { name: "Change Name in acme-labs" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Name in acme-labs",
    });
    expect(
      screen.queryByRole("dialog", { name: "Listening in GitHub" }),
    ).toBeNull();
    const field = within(dialog).getByRole("textbox", { name: "@traycerai" });
    await user.clear(field);
    await user.type(field, "Kiosk{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      opsOf(server, "mention-name.update").map(({ write }) => write.installKey),
    ).toEqual([installKeyOf(LABS)]);
  });
});

describe("the rest of the panel", () => {
  const sam = {
    person: "person-sam",
    displayName: "Sam Lee",
    username: null,
    answer: "yes" as const,
    answeredAt: null,
    version: "version-sam",
  };

  it("tells of an account that stopped, and not of one only installed", async () => {
    const suspended: GithubConnectorAccount = {
      ...LABS,
      status: "disconnected",
      reason: "suspended",
    };
    const installed: GithubConnectorAccount = {
      ...githubAccount(3, { accountLogin: "acme-docs" }),
      status: "disconnected",
      reason: "installed_not_connected",
    };
    world.state.accounts = [ACME, installed, suspended];
    const user = userEvent.setup();

    const panel = await openPanel(
      world,
      user,
      githubServer([ACME], {}),
      "acme-labs · Suspended on GitHub",
    );

    within(panel).getByText("acme-labs");
    within(panel).getByText("Suspended on GitHub");
    expect(within(panel).queryByText("acme-docs")).toBeNull();
  });

  it("asks about GitHub's own audience and people", async () => {
    const server = githubServer([ACME], {});
    const user = userEvent.setup();

    await openPanel(world, user, server, ADDRESS);

    await waitFor(() =>
      expect(
        [
          ...opsOf(server, "service-audience.get"),
          ...opsOf(server, "people.list"),
        ].map(({ query }) => query.provider),
      ).toEqual(["github", "github"]),
    );
  });

  it("lists someone who only linked their account, and takes them off on Remove", async () => {
    const server = githubServer([ACME], {
      people: [sam],
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    const people = await within(panel).findByRole("region", {
      name: "People you answered about",
    });
    expect(within(people).getByRole("listitem").textContent).toMatch(
      /^Sam Lee Yes/u,
    );

    await user.click(
      within(people).getByRole("button", { name: "Remove Sam Lee" }),
    );

    await waitFor(() => expect(people.isConnected).toBe(false));
    expect(opsOf(server, "people.remove").map(({ query }) => query)).toEqual([
      expect.objectContaining({
        provider: "github",
        person: "person-sam",
        version: "version-sam",
      }),
    ]);
  });

  it("locks who can message and Remove for a known person when the bot is locked", async () => {
    const server = githubServer([ACME], {
      canEditMentions: false,
      people: [sam],
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    const whoCanMessage = await within(panel).findByRole("combobox", {
      name: "Who can message",
    });
    const remove = await within(panel).findByRole("button", {
      name: "Remove Sam Lee",
    });

    expect(whoCanMessage).toHaveProperty("disabled", true);
    expect(remove).toHaveProperty("disabled", true);
  });
});
