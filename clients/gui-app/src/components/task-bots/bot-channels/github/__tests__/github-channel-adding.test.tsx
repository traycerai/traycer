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
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  githubConnectedResult,
  githubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  BOT,
  connectRequests,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  ACME,
  ADDRESS,
  addPress,
  buttonNamesIn,
  choose,
  descriptor,
  githubServer,
  holdingNotifications,
  installKeyOf,
  LABS,
  nameIn,
  OFF,
  onGithub,
  openPanel,
  returnFromGithub,
  rowSaying,
  setupGithubWorld,
  stopped,
  SUSPENDED,
} from "./github-channel-test-support";

const world = setupGithubWorld();

const REMOVED_ACCOUNT = stopped({ reason: "removed" });

describe("the press that adds GitHub", () => {
  it.each([
    {
      press: "Reconnect",
      line: "acme · Removed on GitHub",
      account: REMOVED_ACCOUNT,
    },
    {
      press: "Sign in",
      line: "acme · Not connected",
      account: stopped({ reason: "unlinked" }),
    },
  ])(
    "connects from $press without adding a removed bot back",
    async ({ press, line, account }) => {
      world.state.accounts = [account];
      const server = githubServer([], {});
      const user = userEvent.setup();
      let finished = false;
      const { wire, runtime } = await world.mountConnect(
        server,
        {},
        {
          attempt: (call, operation) =>
            operation === "status" && finished
              ? wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID)
              : null,
        },
      );
      const row = await rowSaying(line);

      await user.click(within(row).getByRole("button", { name: press }));
      await waitFor(() => expect(runtime.opened).toHaveLength(1));

      finished = true;
      world.state.accounts = [ACME];
      server.state.descriptors = [descriptor([ACME])];
      server.state.mentions = OFF;
      returnFromGithub({ wire, runtime });

      await addPress();
      expect(connectRequests).toEqual([]);
      expect(opsOf(server, "mentions.update")).toEqual([]);
    },
  );

  it("shows Add to GitHub instead of a stopped account when no account works and mentions mark it removed", async () => {
    world.state.accounts = [SUSPENDED];
    const server = githubServer([], { githubRemoved: true });

    world.mount(server, {});

    await addPress();
    expect(screen.queryByText("acme · Suspended on GitHub")).toBeNull();
  });

  it("puts a removed bot back in all repositories when the answer has no GitHub choice", async () => {
    const server = githubServer([], { githubRemoved: true });
    const user = userEvent.setup();
    world.mount(server, {});
    const add = await addPress();
    server.state.descriptors = [descriptor([ACME])];

    await user.click(add);

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(opsOf(server, "mentions.update").map(({ write }) => write)).toEqual([
      expect.objectContaining({
        installKey: installKeyOf(ACME),
        scopeKeys: ["all"],
      }),
    ]);
  });

  it("opens Settings instead of connecting in the row for a Personal bot on a team's computer", async () => {
    world.state.accounts = [];
    world.state.environmentKind = "personal";
    world.state.windowOnTeamComputer = true;
    const server = githubServer([], {});
    const user = userEvent.setup();
    const { wire } = await world.mountConnect(server, {}, {});

    await user.click(await addPress());

    expect(connectRequests).toEqual(["github"]);
    expect(wire.prepares()).toEqual([]);
  });

  it("tells whom to ask where the team's connectors can't be read", async () => {
    world.state.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      wireJson(403, {}),
    );
    const user = userEvent.setup();
    world.mount(githubServer([], {}), {});

    await user.click(await addPress());

    await screen.findByText("You can't change connectors in Acme Team");
    expect(connectRequests).toEqual([]);
  });

  it("offers a removed bot's tile only once Connect has answered", async () => {
    world.state.accounts = [];
    const gate = Promise.withResolvers<void>();
    world.state.cloudResponses.set(
      `GET ${CONNECTOR_SERVICES_PATH}`,
      async () => {
        await gate.promise;
        return wireJson(200, { connectors: [githubRow([], true)] });
      },
    );
    const server = githubServer([], { githubRemoved: true });
    world.mount(server, {});
    await waitFor(() => expect(world.accountReads()).toBe(1));
    await waitFor(() =>
      expect(opsOf(server, "mentions.list")).not.toHaveLength(0),
    );
    // The rest of Channels is there by now.
    await screen.findByText("channels loaded");
    expect(screen.queryByRole("button", { name: "Add to GitHub" })).toBeNull();

    gate.resolve();

    await addPress();
  });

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

  it("says when it couldn't, to that bot only, tries again once for two quick presses, and can be dismissed", async () => {
    const server = githubServer([ACME], {
      mentions: OFF,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const rerender = world.mount(server, {});
    await user.click(await addPress());
    await rowSaying("Couldn’t add GitHub");
    rerender({ bot: { ...BOT, botChatId: "chat-2" } });
    await addPress();
    expect(screen.queryByText("Couldn’t add GitHub")).toBeNull();
    rerender({ bot: BOT });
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

  it("puts a removed bot back once an account is connected", async () => {
    world.state.accounts = [];
    const server = githubServer([], {});
    const user = userEvent.setup();
    let finished = false;
    const { wire, runtime } = await world.mountConnect(
      server,
      {},
      {
        attempt: (call, operation) =>
          operation === "status" && finished
            ? wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID)
            : null,
      },
    );

    await user.click(await addPress());
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    finished = true;
    world.state.accounts = [ACME];
    server.state.descriptors = [descriptor([ACME])];
    server.state.mentions = OFF;
    returnFromGithub({ wire, runtime });

    await screen.findByRole("button", { name: "GitHub settings" });
    expect(connectRequests).toEqual([]);
    expect(opsOf(server, "mentions.update").map(({ write }) => write)).toEqual([
      expect.objectContaining({ scopeKeys: ["all"] }),
    ]);
  });

  it("forgets a failed add once the bot is there after all", async () => {
    const gate = Promise.withResolvers<void>();
    const server = githubServer([ACME], {
      mentions: OFF,
      mentionsUpdateGate: gate.promise,
      mentionsUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    world.mount(server, {});
    await user.click(await addPress());
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    const reads = opsOf(server, "mentions.list").length;
    // The write is stored and only its answer is lost.
    server.state.mentions = [onGithub([ACME])];
    await act(async () => {
      gate.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(reads),
    );
    await rowSaying(ADDRESS);

    await choose(user, "Remove from GitHub");
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Reviewer from GitHub?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    await addPress();
    expect(screen.queryByText("Couldn’t add GitHub")).toBeNull();
  });
});

describe("a bot's owner who may not change what it is connected to", () => {
  it("sees the bot's row on GitHub, and can only copy its address", async () => {
    world.mount(githubServer([ACME], { canEditMentions: false }), {});

    const row = await rowSaying(ADDRESS);

    await waitFor(() =>
      expect(buttonNamesIn(row)).toEqual([
        "GitHub settings",
        "More for GitHub",
      ]),
    );
    await userEvent.click(
      within(row).getByRole("button", { name: "More for GitHub" }),
    );
    const items = screen.getAllByRole("menuitem");
    expect(items.map(({ textContent }) => textContent)).toEqual([
      `Copy ${ADDRESS}`,
      "Remove from GitHub",
    ]);
    expect(items.map((item) => item.hasAttribute("data-disabled"))).toEqual([
      false,
      true,
    ]);
  });

  it("opens the panel, with what the bot hears locked", async () => {
    world.state.accounts = [ACME, LABS];
    // The reads the server refuses this person.
    const refused = { kind: "forbidden" } as const;
    const server = githubServer([ACME, LABS], {
      canEditMentions: false,
      audienceFailure: refused,
      peopleFailure: refused,
      optionsFailureByCursor: { root: refused },
      mentions: [
        {
          ...onGithub([ACME, LABS]),
          names: [nameIn(ACME, "Reviewer"), nameIn(LABS, "Reviewer 2")],
        },
      ],
      allPlaces: {
        root: placesPage({
          threads: [
            placeRow({
              place: "repo:3",
              thread: "#42",
              name: "Fix login bug",
              kind: "issue",
              inPlace: "acme/web",
            }),
          ],
          counts: { places: 0, threads: 1 },
        }),
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, "2 names");
    const level = { name: "What it hears in Fix login bug" };

    const conversation = await within(panel).findByRole("combobox", level);
    const changes = within(
      within(panel).getByRole("region", { name: "Names" }),
    ).getAllByRole("button");
    expect(changes).toHaveLength(2);
    for (const control of [
      ...changes,
      within(panel).getByRole("button", { name: "All repositories" }),
      conversation,
    ])
      expect(control).toHaveProperty("disabled", true);
    // Only an empty box after the title hides it.
    const audience = within(panel).getByRole("heading", {
      name: "Who can message",
    });
    await waitFor(() =>
      expect(audience.nextElementSibling?.childNodes).toHaveLength(0),
    );

    await user.click(
      within(panel).getByRole("button", { name: "1 conversation" }),
    );
    await within(panel).findByRole("textbox", {
      name: "Search conversations",
    });
    expect(within(panel).getByRole("combobox", level)).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("isn't offered a connected GitHub, where adding the bot would be refused", async () => {
    world.mount(
      githubServer([ACME], { mentions: OFF, canEditMentions: false }),
      {},
    );

    await waitFor(() => expect(world.accountReads()).toBeGreaterThan(0));
    await screen.findByRole("region");
    expect(screen.queryByRole("button", { name: "Add to GitHub" })).toBeNull();
  });

  it("can connect GitHub, which leaves a removed bot off", async () => {
    world.state.accounts = [];
    const server = githubServer([], { canEditMentions: false });
    const user = userEvent.setup();
    let finished = false;
    const { wire, runtime } = await world.mountConnect(
      server,
      {},
      {
        attempt: (call, operation) =>
          operation === "status" && finished
            ? wireEnvelope(call, githubConnectedResult(ACME), WIRE_PHASE_ID)
            : null,
      },
    );

    await user.click(await addPress());
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    finished = true;
    world.state.accounts = [ACME];
    server.state.descriptors = [descriptor([ACME])];
    server.state.mentions = OFF;
    returnFromGithub({ wire, runtime });

    await waitFor(() =>
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Add to GitHub" }),
      ).toBeNull(),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });

  it("can still ask who connects GitHub", async () => {
    world.state.accounts = [];
    world.state.role = "viewer";
    world.state.members = [{ name: "Sam Lee", role: "admin" }];
    const user = userEvent.setup();
    world.mount(githubServer([], { canEditMentions: false }), {});

    await user.click(await addPress());

    expect(await screen.findByText("Sam Lee can connect GitHub")).toBeTruthy();
  });
});
