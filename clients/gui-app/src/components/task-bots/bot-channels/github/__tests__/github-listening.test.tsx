import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import {
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  githubServer,
  holdingNotifications,
  installKeyOf,
  LABS,
  nameIn,
  onGithub,
  rowSaying,
  setupGithubWorld,
} from "./github-channel-test-support";

const world = setupGithubWorld();

const ADDRESS = "@traycerai Reviewer";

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

/** Presses the row and answers its panel. */
async function openPanel(
  user: UserEvent,
  server: Server,
  line: string,
): Promise<HTMLElement> {
  world.mount(server, {});
  await rowSaying(line);
  await user.click(screen.getByRole("button", { name: "GitHub settings" }));
  return screen.findByRole("dialog", { name: "Listening in GitHub" });
}

async function openRepositories(
  user: UserEvent,
  panel: HTMLElement,
  button: string,
): Promise<HTMLElement> {
  await user.click(within(panel).getByRole("button", { name: button }));
  return screen.findByRole("menu");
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
    const panel = await openPanel(user, server, ADDRESS);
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
      user,
      server,
      `${ADDRESS} · only in acme/web`,
    );
    const menu = await openRepositories(user, panel, "acme/web");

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

  it("shows a tick at once and takes it back, saying so, when it isn't stored", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], {
      mentionsUpdateGate: gate.promise,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const panel = await openPanel(user, server, ADDRESS);
    const menu = await openRepositories(user, panel, "All repositories");

    await user.click(
      await within(menu).findByRole("menuitemcheckbox", { name: "acme/web" }),
    );
    await rowSaying(`${ADDRESS} · only in acme/web`);
    gate.resolve();

    await rowSaying(ADDRESS);
    await within(panel).findByText("Couldn’t save. Try again.");
  });

  it("keeps the last tick", async () => {
    const server = githubServer([ACME], { mentions: limitedTo(3) });
    const user = userEvent.setup();
    const panel = await openPanel(
      user,
      server,
      `${ADDRESS} · only in acme/web`,
    );
    const menu = await openRepositories(user, panel, "acme/web");

    const only = await within(menu).findByRole("menuitemcheckbox", {
      name: "acme/web",
    });

    expect(only.getAttribute("aria-disabled")).toBe("true");
  });

  it("lists a repository that is off GitHub, to be unticked", async () => {
    const server = githubServer([ACME], { mentions: limitedTo(3, 9) });
    const user = userEvent.setup();
    const panel = await openPanel(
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

  it("says that every ticked repository is off GitHub and carries a kept name to the row, button and list", async () => {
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

    const panel = await openPanel(user, server, "acme/docs isn’t connected");
    within(panel).getByText("acme/docs isn’t connected");
    const menu = await openRepositories(user, panel, "acme/docs");

    await within(menu).findByRole("menuitemcheckbox", {
      name: /^acme\/docs ?Not connected$/,
    });
  });

  it("lists each account's repositories under its name", async () => {
    world.state.accounts = [ACME, LABS];
    const server = githubServer([ACME, LABS], {
      optionsByInstall: {
        [installKeyOf(ACME)]: [{ key: "repo:3", label: "acme/web" }],
        [installKeyOf(LABS)]: [{ key: "repo:4", label: "acme-labs/kiosk" }],
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(user, server, ADDRESS);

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

  it("reads further pages on a press", async () => {
    const server = githubServer([ACME], {
      moreOptions: [{ key: "repo:4", label: "acme/kiosk" }],
    });
    const user = userEvent.setup();
    const panel = await openPanel(user, server, ADDRESS);
    const menu = await openRepositories(user, panel, "All repositories");

    await user.click(
      await within(menu).findByRole("menuitem", { name: "Show more" }),
    );

    await within(menu).findByRole("menuitemcheckbox", { name: "acme/kiosk" });
  });

  it("reads a list that didn't load again", async () => {
    const server = githubServer([ACME], {
      optionsFailureByCursor: { root: { kind: "unavailable" } },
    });
    const user = userEvent.setup();
    const panel = await openPanel(user, server, ADDRESS);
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
    const panel = await openPanel(user, server, "2 names");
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
  it("tells of an account that stopped", async () => {
    const suspended: GithubConnectorAccount = {
      ...LABS,
      status: "disconnected",
      reason: "suspended",
    };
    world.state.accounts = [ACME, suspended];
    const user = userEvent.setup();

    const panel = await openPanel(
      user,
      githubServer([ACME], {}),
      "acme-labs · Suspended on GitHub",
    );

    within(panel).getByText("acme-labs");
    within(panel).getByText("Suspended on GitHub");
  });

  it("asks about GitHub's own audience and people", async () => {
    const server = githubServer([ACME], {});
    const user = userEvent.setup();

    await openPanel(user, server, ADDRESS);

    await waitFor(() =>
      expect(
        [
          ...opsOf(server, "service-audience.get"),
          ...opsOf(server, "people.list"),
        ].map(({ query }) => query.provider),
      ).toEqual(["github", "github"]),
    );
  });
});
