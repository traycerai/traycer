import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import {
  githubFinishMessage,
  githubOwnerMessage,
} from "@traycer/protocol/environment/connector-list";
import {
  BOT,
  connectRequests,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  buttonNamesIn,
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

function stopped(overrides: Partial<GithubConnectorAccount>) {
  return { ...ACME, status: "disconnected", ...overrides } as const;
}

const SUSPENDED = stopped({ reason: "suspended" });
const REMOVED_ACCOUNT = stopped({ reason: "removed" });
const WAITING = stopped({
  status: "awaiting_approval",
  statusReason: "github_install_requested",
});

const binding = (id: string) => ({
  id,
  provider: "github" as const,
  installKey: installKeyOf(ACME),
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
  scopeKey: "repo:1",
  triggers: [{ kind: "push", parameters: {} }],
  createdByUserId: "user-1",
  createdAt: "2026-12-12T08:30:00.000Z",
  updatedAt: "2026-12-12T08:30:00.000Z",
});

/** The bot taken off GitHub, with its account still there. */
const OFF = [
  { provider: "github" as const, state: "removed" as const, scopes: [] },
];

async function choose(user: UserEvent, item: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: "More for GitHub" }));
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

async function addPress(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Connect GitHub" });
}

describe("the button of a row that needs a person", () => {
  it("opens GitHub's page for a suspended account", async () => {
    world.state.accounts = [SUSPENDED];
    const user = userEvent.setup();
    world.mount(githubServer([ACME], {}), {});
    const row = await rowSaying("acme · Suspended on GitHub");

    await user.click(
      within(row).getByRole("button", { name: "Unsuspend on GitHub" }),
    );

    await waitFor(() => expect(world.opened()).toEqual([ACME.manageUrl]));
  });

  it.each([
    {
      line: "Waiting for a GitHub owner",
      account: WAITING,
      message: githubOwnerMessage("acme"),
    },
    {
      line: "An owner of acme can finish connecting",
      account: stopped({
        status: "awaiting_approval",
        statusReason: "github_install_approved",
        viewerCanFinish: false,
      }),
      message: githubFinishMessage("acme"),
    },
  ])(
    "copies the message for an owner: $line",
    async ({ line, account, message }) => {
      world.state.accounts = [account];
      const user = userEvent.setup();
      world.mount(githubServer([], {}), {});
      const row = await rowSaying(line);

      await user.click(
        within(row).getByRole("button", { name: "Copy message" }),
      );

      expect(await navigator.clipboard.readText()).toBe(message);
    },
  );

  it("reads the accounts again when GitHub didn't answer", async () => {
    world.state.down = true;
    const user = userEvent.setup();
    world.mount(githubServer([ACME], {}), {});
    const row = await rowSaying("GitHub didn’t answer");
    world.state.down = false;

    await user.click(within(row).getByRole("button", { name: "Try again" }));

    await rowSaying(ADDRESS);
    expect(screen.queryByText("GitHub didn’t answer")).toBeNull();
  });

  it.each([
    {
      press: "Reconnect",
      line: "acme · Removed on GitHub",
      account: REMOVED_ACCOUNT,
    },
    {
      press: "Dismiss",
      line: "acme · Not approved on GitHub",
      account: stopped({ reason: "declined" }),
    },
    {
      press: "Stop waiting",
      line: "Waiting for a GitHub owner",
      account: WAITING,
    },
  ])("opens Connect from $press", async ({ press, line, account }) => {
    world.state.accounts = [account];
    const user = userEvent.setup();
    world.mount(githubServer([], {}), {});
    const row = await rowSaying(line);

    await user.click(within(row).getByRole("button", { name: press }));

    expect(connectRequests).toEqual(["github"]);
  });

  it.each([
    { line: "acme · Suspended on GitHub", account: SUSPENDED },
    { line: "Waiting for a GitHub owner", account: WAITING },
    { line: "acme · Removed on GitHub", account: REMOVED_ACCOUNT },
  ])(
    "offers none of them to someone who may not change connectors: $line",
    async ({ line, account }) => {
      world.state.accounts = [account];
      world.state.role = "viewer";
      world.mount(githubServer([ACME], {}), {});

      const row = await rowSaying(line);

      await waitFor(() =>
        expect(buttonNamesIn(row)).toEqual(["More for GitHub"]),
      );
    },
  );

  it("stands once on a phone, under the line", async () => {
    world.state.accounts = [SUSPENDED];
    world.state.phone = true;
    world.mount(githubServer([ACME], {}), {});

    const row = await rowSaying("acme · Suspended on GitHub");

    expect(buttonNamesIn(row)).toEqual([
      "More for GitHub",
      "Unsuspend on GitHub",
    ]);
  });
});

describe("a repository name the server kept", () => {
  const narrowed = (label: string | undefined) => ({
    mentions: [
      {
        ...onGithub([ACME]),
        state: "narrowed" as const,
        scopes: [{ installKey: installKeyOf(ACME), scopeKey: "repo:2", label }],
      },
    ],
  });

  it.each([
    { kept: "acme/docs", line: "acme/docs isn’t connected" },
    { kept: undefined, line: "Repository 2 isn’t connected" },
  ])("says $line for one GitHub no longer lists", async ({ kept, line }) => {
    const user = userEvent.setup();
    world.mount(
      githubServer([ACME], {
        ...narrowed(kept),
        options: [{ key: "repo:3", label: "acme/web" }],
      }),
      {},
    );
    const row = await rowSaying(line);

    await user.click(
      within(row).getByRole("button", { name: "Change repositories" }),
    );

    await waitFor(() => expect(world.opened()).toEqual([ACME.manageUrl]));
  });

  it("gives way to the name GitHub lists now", async () => {
    world.mount(
      githubServer([ACME], {
        ...narrowed("acme/docs"),
        options: [{ key: "repo:2", label: "acme/handbook" }],
      }),
      {},
    );

    await rowSaying(`${ADDRESS} · only in acme/handbook`);
  });
});

describe("what the row reads", () => {
  it("counts the triggers of a bot whose account stopped", async () => {
    world.state.accounts = [SUSPENDED];
    const server = githubServer([ACME], { bindings: [binding("b1")] });
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying("acme · Suspended on GitHub");

    await choose(user, "Remove from GitHub");

    const dialog = await screen.findByRole("dialog", {
      name: "Remove Reviewer from GitHub?",
    });
    await within(dialog).findByText(
      `Its trigger is removed and it no longer answers to ${ADDRESS}.`,
    );
  });

  it("reads no triggers for a bot without a GitHub account", async () => {
    world.state.accounts = [];
    const server = githubServer([], {});
    world.mount(server, {});

    await addPress();

    expect(opsOf(server, "bindings.list")).toEqual([]);
  });

  it("finds the environment of a computer that is off in Traycer's list", async () => {
    world.state.accounts = [SUSPENDED];
    world.state.computerAnswers = false;
    world.mount(githubServer([ACME], {}), {});

    await rowSaying("acme · Suspended on GitHub");
  });
});

describe("the menu of the row", () => {
  it("copies the address", async () => {
    const user = userEvent.setup();
    world.mount(githubServer([ACME], {}), {});
    await rowSaying(ADDRESS);

    await choose(user, `Copy ${ADDRESS}`);

    expect(await navigator.clipboard.readText()).toBe(ADDRESS);
  });

  it("saves a new name in both accounts that share it, once for two quick presses", async () => {
    const gate = Promise.withResolvers<void>();
    world.state.accounts = [ACME, LABS];
    const server = githubServer([ACME, LABS], { nameCheckGate: gate.promise });
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(ADDRESS);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", {
      name: "Name on GitHub",
    });
    const field = within(dialog).getByRole("textbox", { name: "@traycerai" });
    await user.clear(field);
    await user.type(field, "Release");
    const save = within(dialog).getByRole("button", { name: "Save" });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(save);
        fireEvent.click(save);
        await Promise.resolve();
      });
    });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.hasAttribute("disabled")).toBe(false);
    gate.resolve();

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      opsOf(server, "mention-name.update").map(({ write }) => [
        write.installKey,
        write.mentionName,
      ]),
    ).toEqual([
      [installKeyOf(ACME), "Release"],
      [installKeyOf(LABS), "Release"],
    ]);
  });

  it("closes without asking the server when only spaces changed", async () => {
    const server = githubServer([ACME], {});
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(ADDRESS);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", {
      name: "Name on GitHub",
    });
    const field = within(dialog).getByRole("textbox", { name: "@traycerai" });
    await user.clear(field);

    await user.type(field, "  Reviewer  {Enter}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opsOf(server, "mention-name.get")).toEqual([]);
    expect(opsOf(server, "mention-name.check")).toEqual([]);
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("saves in neither account when the name is taken in one", async () => {
    world.state.accounts = [ACME, LABS];
    const server = githubServer([LABS, ACME], {
      mentionNameCheckFailureByInstall: {
        [installKeyOf(ACME)]: { kind: "mention_taken" },
      },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(ADDRESS);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", {
      name: "Name on GitHub",
    });
    const field = within(dialog).getByRole("textbox", { name: "@traycerai" });
    await user.clear(field);
    await user.type(field, "  Release  {Enter}");

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Release is taken in acme",
    );
    expect(field.getAttribute("value")).toBe("  Release  ");
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("offers no name change where each account has its own", async () => {
    world.state.accounts = [ACME, LABS];
    const user = userEvent.setup();
    world.mount(
      githubServer([ACME, LABS], {
        mentions: [
          {
            ...onGithub([ACME, LABS]),
            names: [nameIn(ACME, "Reviewer"), nameIn(LABS, "Reviewer 2")],
          },
        ],
      }),
      {},
    );
    await rowSaying("2 names");

    await user.click(screen.getByRole("button", { name: "More for GitHub" }));

    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toEqual([`Copy ${ADDRESS}`, `Copy ${ADDRESS} 2`, "Remove from GitHub"]);
  });

  it("asks, removes once for two quick presses, and leaves the press that adds it back", async () => {
    const server = githubServer([ACME], {
      bindings: [binding("b1"), binding("b2")],
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(`${ADDRESS} · 2 triggers`);
    await choose(user, "Remove from GitHub");
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Reviewer from GitHub?",
    });
    within(dialog).getByText(
      `Its 2 triggers are removed and it no longer answers to ${ADDRESS}.`,
    );
    expect(opsOf(server, "github.remove")).toEqual([]);
    const confirm = within(dialog).getByRole("button", { name: "Remove" });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
        await Promise.resolve();
      });
    });

    await addPress();
    expect(screen.queryByText(ADDRESS)).toBeNull();
    expect(opsOf(server, "github.remove")).toHaveLength(1);
  });

  it("keeps the question and says so when the removal fails", async () => {
    const server = githubServer([ACME], {
      githubRemoveFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(ADDRESS);
    await choose(user, "Remove from GitHub");
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Reviewer from GitHub?",
    });

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Couldn’t remove Reviewer. Try again.",
    );
  });

  it.each([
    {
      why: "Connect didn't answer",
      down: true,
      accounts: [ACME],
      line: "GitHub didn’t answer",
    },
    {
      why: "an account could be dismissed",
      down: false,
      accounts: [stopped({ reason: "declined" })],
      line: "acme · Not approved on GitHub",
    },
  ])(
    "leaves only Copy and Remove once the bot's computer is gone: $why",
    async ({ down, accounts, line }) => {
      world.state.down = down;
      world.state.accounts = accounts;
      const user = userEvent.setup();
      world.mount(githubServer([ACME], {}), { sandboxRemoved: true });
      const row = await rowSaying(line);
      expect(buttonNamesIn(row)).toEqual(["More for GitHub"]);

      await user.click(screen.getByRole("button", { name: "More for GitHub" }));

      expect(
        (await screen.findAllByRole("menuitem")).map(
          (item) => item.textContent,
        ),
      ).toEqual([`Copy ${ADDRESS}`, "Remove from GitHub"]);
    },
  );

  it.each([
    {
      why: "new permissions on the only account",
      accounts: [
        {
          ...ACME,
          status: "connected" as const,
          reason: "new_permissions" as const,
        },
      ],
      installed: [ACME],
      line: "acme · New permissions to approve",
      buttons: ["GitHub settings", "Review on GitHub", "More for GitHub"],
    },
    {
      why: "a working account beside one with Dismiss",
      accounts: [
        ACME,
        {
          ...LABS,
          status: "disconnected" as const,
          reason: "installed_not_connected" as const,
        },
      ],
      installed: [ACME],
      line: "acme-labs · Installed on GitHub, not connected",
      buttons: ["GitHub settings", "Connect", "More for GitHub"],
    },
  ])(
    "keeps the panel, Change name and ⋯ while an account answers: $why",
    async ({ accounts, installed, line, buttons }) => {
      world.state.accounts = accounts;
      const user = userEvent.setup();
      world.mount(githubServer(installed, {}), {});
      const row = await rowSaying(line);
      expect(buttonNamesIn(row)).toEqual(buttons);

      await user.click(
        within(row).getByRole("button", { name: "More for GitHub" }),
      );

      expect(
        (await screen.findAllByRole("menuitem")).map(
          (item) => item.textContent,
        ),
      ).toEqual([`Copy ${ADDRESS}`, "Change name", "Remove from GitHub"]);
    },
  );
});

describe("the press that adds GitHub", () => {
  it("puts the bot back in all repositories with one request for two quick presses", async () => {
    const server = githubServer([ACME], { mentions: OFF });
    world.mount(server, {});
    const add = await addPress();

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(add);
        fireEvent.click(add);
        await Promise.resolve();
      });
    });

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(opsOf(server, "mentions.update").map(({ write }) => write)).toEqual([
      expect.objectContaining({
        provider: "github",
        installKey: installKeyOf(ACME),
        scopeKeys: ["all"],
      }),
    ]);
  });

  it("says when it couldn't, tries again once for two quick presses, and can be dismissed", async () => {
    const server = githubServer([ACME], {
      mentions: OFF,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await user.click(await addPress());
    const row = await rowSaying("Couldn’t add GitHub");
    const retry = within(row).getByRole("button", { name: "Try again" });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(retry);
        fireEvent.click(retry);
        await Promise.resolve();
      });
    });
    const failedAgain = await rowSaying("Couldn’t add GitHub");
    expect(opsOf(server, "mentions.update")).toHaveLength(2);
    await user.click(
      within(failedAgain).getByRole("button", {
        name: "Dismiss",
      }),
    );

    await addPress();
    expect(screen.queryByText("Couldn’t add GitHub")).toBeNull();
  });

  it.each<{
    who: string;
    members: ReadonlyArray<{ name: string; role: "admin" | "editor" }>;
    line: string;
  }>([
    {
      who: "an admin",
      members: [
        { name: "Kim Ray", role: "editor" },
        { name: "Sam Lee", role: "admin" },
      ],
      line: "Sam Lee can connect GitHub",
    },
    {
      who: "nobody named by an email address",
      members: [
        { name: "someone@example.com", role: "admin" },
        { name: "Sam Lee", role: "editor" },
      ],
      line: "Sam Lee can connect GitHub",
    },
    {
      who: "nobody, when none is listed",
      members: [],
      line: "You can't change connectors in Acme Team",
    },
  ])(
    "tells someone who may not connect whom to ask: $who",
    async ({ members, line }) => {
      world.state.accounts = [];
      world.state.role = "viewer";
      world.state.members = members;
      const user = userEvent.setup();
      const rerender = world.mount(githubServer([], {}), {});

      await user.click(await addPress());
      await screen.findByText(line);
      await user.click(screen.getByRole("button", { name: "Copy request" }));

      expect(await navigator.clipboard.readText()).toBe(
        "Can you connect GitHub for Acme Team in Traycer?",
      );
      expect(connectRequests).toEqual([]);
      rerender({ bot: { ...BOT, botChatId: "chat-2" } });
      await addPress();
      expect(screen.queryByText(line)).toBeNull();
    },
  );

  it("never widens a bot limited to one repository after a Reconnect", async () => {
    world.state.accounts = [REMOVED_ACCOUNT];
    const server = githubServer([ACME], {
      mentions: [
        {
          ...onGithub([ACME]),
          state: "narrowed",
          scopes: [{ installKey: installKeyOf(ACME), scopeKey: "repo:3" }],
        },
      ],
    });
    const user = userEvent.setup();
    world.mount(server, {});
    const row = await rowSaying("acme · Removed on GitHub");
    const listed = opsOf(server, "mentions.list").length;

    await user.click(within(row).getByRole("button", { name: "Reconnect" }));

    // Connect succeeded at once; the add it starts reads how the bot stands.
    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(listed),
    );
    await waitFor(() => expect(world.accountReads()).toBeGreaterThan(1));
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });
});
