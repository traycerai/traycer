import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  githubFinishMessage,
  githubOwnerMessage,
} from "@traycer/protocol/environment/connector-list";
import {
  BOT,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ACME,
  ADDRESS,
  addPress,
  buttonNamesIn,
  choose,
  githubServer,
  holdingNotifications,
  installKeyOf,
  LABS,
  nameIn,
  onGithub,
  rowSaying,
  setupGithubWorld,
  stopped,
  SUSPENDED,
  WAITING,
} from "./github-channel-test-support";

const world = setupGithubWorld();

const REMOVED_ACCOUNT = stopped({ reason: "removed" });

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

const SUSPENDED_LINE = "acme · Suspended on GitHub";
const WAITING_LINE = "Waiting for a GitHub owner";
const TEAM_VIEWER = {
  name: "someone who may not change connectors",
  state: { role: "viewer" },
} as const;
const FROM_TEAM_COMPUTER = {
  name: "someone whose Personal is open on a team's computer",
  state: { environmentKind: "personal", windowOnTeamComputer: true },
} as const;

describe("the button of a row that needs a person", () => {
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

  it("offers its button on a Personal computer once Try again has read the environments", async () => {
    const ENVIRONMENTS = "GET /api/environments";
    world.state.environmentKind = "personal";
    world.state.accounts = [SUSPENDED];
    world.state.cloudResponses.set(ENVIRONMENTS, () => ({
      status: 500,
      text: "{}",
    }));
    const user = userEvent.setup();
    world.mount(githubServer([ACME], {}), {});
    const row = await rowSaying("GitHub didn’t answer");
    world.state.cloudResponses.delete(ENVIRONMENTS);

    await user.click(within(row).getByRole("button", { name: "Try again" }));

    await within(await rowSaying(SUSPENDED_LINE)).findByRole("button", {
      name: "Unsuspend on GitHub",
    });
  });

  it.each([
    { who: TEAM_VIEWER, line: SUSPENDED_LINE, account: SUSPENDED },
    { who: TEAM_VIEWER, line: WAITING_LINE, account: WAITING },
    {
      who: TEAM_VIEWER,
      line: "acme · Removed on GitHub",
      account: REMOVED_ACCOUNT,
    },
    { who: FROM_TEAM_COMPUTER, line: SUSPENDED_LINE, account: SUSPENDED },
    { who: FROM_TEAM_COMPUTER, line: WAITING_LINE, account: WAITING },
  ])(
    "offers none of them, and no ✕, to $who.name: $line",
    async ({ who, line, account }) => {
      Object.assign(world.state, who.state, { accounts: [account] });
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

  it("uses one service-name write for all connected GitHub accounts", async () => {
    world.state.accounts = [ACME, LABS];
    const server = githubServer([ACME, LABS], {
      serviceNameByInstall: {
        [`github:${installKeyOf(ACME)}`]: {
          name: "Reviewer",
          followsDisplayName: false,
          version: "acme-name-v1",
          workspaceLabel: "acme",
          maxLength: 500,
          username: "traycerai",
        },
        [`github:${installKeyOf(LABS)}`]: {
          name: "Reviewer",
          followsDisplayName: false,
          version: "labs-name-v1",
          workspaceLabel: "acme-labs",
          maxLength: 500,
          username: "traycerai",
        },
      },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(ADDRESS);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", {
      name: "Name in GitHub",
    });
    const field = within(dialog).getByRole("textbox", {
      name: "Name in GitHub",
    });
    await user.clear(field);
    await user.type(field, "Release");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "service-name.update")).toEqual([
        {
          op: "service-name.update",
          write: {
            ...BOT,
            provider: "github",
            name: "Release",
            targets: [
              { installKey: installKeyOf(ACME), version: "acme-name-v1" },
              { installKey: installKeyOf(LABS), version: "labs-name-v1" },
            ],
          },
        },
      ]),
    );
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("does not use the legacy editor when a cached unsupported read later fails", async () => {
    const server = githubServer([ACME], {});
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying(ADDRESS);

    await choose(user, "Change name");
    const legacy = await screen.findByRole("dialog", {
      name: "Name on GitHub",
    });
    await user.click(within(legacy).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    server.state.serviceNameReadFailure = { kind: "unavailable" };
    await choose(user, "Change name");

    const retry = await screen.findByRole("dialog", { name: "Name in GitHub" });
    expect(
      await within(retry).findByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Name on GitHub" })).toBeNull();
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

  it("opens GitHub's question from Connectors on the first visit to Channels", async () => {
    await removeFromConnectors("github", null);
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], {
      bindings: [binding("b1"), binding("b2")],
      bindingsGate: gate.promise,
    });
    world.mount(server, {});
    await screen.findByRole("button", { name: "More for GitHub" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => {
      gate.resolve();
      return gate.promise;
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Reviewer from GitHub?",
    });
    expect(dialog.textContent).toContain("Its 2 triggers are removed");
    expect(opsOf(server, "github.remove")).toEqual([]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(opsOf(server, "github.remove")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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

  it("removes a stopped account's row and leaves the press that adds it back", async () => {
    world.state.accounts = [SUSPENDED];
    const server = githubServer([], {});
    const user = userEvent.setup();
    world.mount(server, {});
    await rowSaying("acme · Suspended on GitHub");
    await choose(user, "Remove from GitHub");
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Reviewer from GitHub?",
    });

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    await addPress();
    expect(screen.queryByText("acme · Suspended on GitHub")).toBeNull();
    expect(opsOf(server, "github.remove")).toHaveLength(1);
  });

  it.each([
    {
      why: "couldn't be read",
      failure: { kind: "unavailable" } as const,
      line: `Any triggers it has on GitHub are removed and it no longer answers to ${ADDRESS}.`,
    },
    {
      why: "are read, and there are none",
      failure: null,
      line: `It no longer answers to ${ADDRESS}.`,
    },
  ])(
    "says what Remove takes when the triggers $why",
    async ({ failure, line }) => {
      const server = githubServer([ACME], { bindingsFailure: failure });
      const user = userEvent.setup();
      world.mount(server, {});
      await rowSaying(ADDRESS);
      await waitFor(() =>
        expect(opsOf(server, "bindings.list")).not.toEqual([]),
      );

      await choose(user, "Remove from GitHub");

      const dialog = await screen.findByRole("dialog", {
        name: "Remove Reviewer from GitHub?",
      });
      await within(dialog).findByText(line);
    },
  );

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
      why: "a working account beside an approved one to connect",
      accounts: [
        ACME,
        {
          ...LABS,
          status: "awaiting_approval" as const,
          statusReason: "github_install_approved" as const,
          reason: "installed_not_connected" as const,
          viewerCanFinish: true,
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
