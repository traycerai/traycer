import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  BOT,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  PLACE_STAMP,
  placeRow,
  placesPage,
  type PlacesState,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  ACME,
  ADDRESS,
  githubServer,
  installKeyOf,
  LABS,
  onGithub,
  openPanel,
  openRepositories,
  setupGithubWorld,
} from "./github-channel-test-support";

const world = setupGithubWorld();

describe("conversations the bot follows", () => {
  it.each([false, true])(
    "limits repository controls at the press and keeps followed issues when phone is %s",
    async (phone) => {
      world.state.phone = phone;
      const gate = Promise.withResolvers<void>();
      const selected = placeRow({
        place: "repo:1",
        name: "renamed",
        kind: "project",
      });
      const other = placeRow({
        place: "repo:2",
        name: "docs",
        kind: "project",
      });
      const issue = placeRow({
        place: other.place,
        name: "Update examples",
        thread: "#7",
        kind: "issue",
        inPlace: other.name,
      });
      const server = githubServer([ACME], {
        mentionsUpdateGate: gate.promise,
        options: [
          { key: selected.place, label: "api" },
          { key: other.place, label: other.name },
        ],
        allPlaces: {
          root: placesPage({
            places: [selected, other],
            threads: [issue],
            counts: { places: 2, threads: 1 },
          }),
        },
      });
      const user = userEvent.setup();
      const panel = await openPanel(world, user, server, ADDRESS);
      const controls = within(panel);
      await controls.findByRole("combobox", { name: "What it hears in docs" });
      const menu = await openRepositories(user, panel, "All repositories");
      try {
        await user.click(
          await within(menu).findByRole("menuitemcheckbox", { name: "api" }),
        );
        await user.keyboard("{Escape}");
        await controls.findByRole("button", { name: "api" });
        controls.getByRole("combobox", { name: "What it hears in renamed" });
        expect(
          controls.queryByRole("combobox", { name: "What it hears in docs" }),
        ).toBeNull();
        controls.getByText("“Update examples”");
        controls.getByRole("button", { name: "1 conversation" });
      } finally {
        gate.resolve();
        await world.writesSettled();
      }
    },
  );

  it("requires a new pick after a transfer but keeps a rename under the same owner", async () => {
    const accounts = [ACME, LABS];
    world.state.accounts = accounts;
    const installKey = installKeyOf(ACME);
    const moved = `${LABS.accountLogin}/api`;
    const renamed = `${ACME.accountLogin}/site`;
    const server = githubServer(accounts, {
      mentions: [
        {
          ...onGithub(accounts),
          state: "narrowed",
          scopes: [
            {
              installKey,
              scopeKey: "repo:1",
              label: `${ACME.accountLogin}/api`,
            },
            {
              installKey,
              scopeKey: "repo:3",
              label: `${ACME.accountLogin}/web`,
            },
          ],
        },
      ],
      optionsByInstall: {
        [installKey]: [{ key: "repo:3", label: renamed }],
        [installKeyOf(LABS)]: [{ key: "repo:1", label: moved }],
      },
      allPlaces: {
        root: placesPage({
          places: [
            placeRow({ place: "repo:1", name: moved, kind: "project" }),
            placeRow({ place: "repo:3", name: renamed, kind: "project" }),
          ],
          counts: { places: 2, threads: 0 },
        }),
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · only in 2 repositories`,
    );
    const rows = within(panel);
    await rows.findByText(renamed);
    expect(rows.queryByText(moved)).toBeNull();

    const menu = await openRepositories(user, panel, "2 repositories");
    const option = await within(menu).findByRole("menuitemcheckbox", {
      name: moved,
    });
    expect(option.getAttribute("aria-checked")).toBe("false");
  });

  it.each([
    { scenario: "another owner is connected", accounts: [ACME, LABS] },
    { scenario: "only the renamed owner is connected", accounts: [ACME] },
  ])("filters a whole account when $scenario", async ({ accounts }) => {
    // Connect can still have the old login when the descriptor has the live one.
    world.state.accounts =
      accounts.length === 1
        ? [{ ...ACME, accountLogin: "previous" }]
        : accounts;
    const places = [
      placeRow({
        place: "repo:1",
        name: `${ACME.accountLogin?.toUpperCase()}/api`,
        kind: "project",
      }),
      placeRow({
        place: "repo:2",
        name: `${LABS.accountLogin}/api`,
        kind: "project",
      }),
      placeRow({ place: "repo:3", name: "web", kind: "project" }),
    ];
    const server = githubServer(accounts, {
      mentions: [
        {
          ...onGithub(accounts),
          state: "narrowed",
          scopes: [
            {
              installKey: installKeyOf(ACME),
              scopeKey: "all",
              label: "Repositories",
            },
          ],
        },
      ],
      options: [{ key: "all", label: "Repositories" }],
      allPlaces: {
        root: placesPage({
          places,
          counts: { places: places.length, threads: 0 },
        }),
      },
    });
    const panel = await openPanel(
      world,
      userEvent.setup(),
      server,
      `${ADDRESS} · only in Repositories`,
    );
    await within(panel).findByText(places[0].name);
    within(panel).getByText("web");
    expect(within(panel).queryByText(places[1].name)).toBeNull();
  });

  it.each([
    {
      phone: false,
      shown: ["“First issue”", "“Second issue”"],
      hidden: ["“Third issue”"],
    },
    {
      phone: true,
      shown: ["“First issue”"],
      hidden: ["“Second issue”", "“Third issue”"],
    },
  ])(
    "shows the first conversations and count when phone is $phone",
    async ({ phone, shown, hidden }) => {
      world.state.phone = phone;
      const rows = [
        placeRow({
          place: "repo:3",
          thread: "#1",
          name: "First issue",
          kind: "issue",
          inPlace: "acme/web",
        }),
        placeRow({
          place: "repo:3",
          thread: "#2",
          name: "Second issue",
          kind: "issue",
          inPlace: "acme/web",
        }),
        placeRow({
          place: "repo:3",
          thread: "#3",
          name: "Third issue",
          kind: "issue",
          inPlace: "acme/web",
        }),
      ];
      const server = githubServer([ACME], {
        allPlaces: {
          root: placesPage({
            threads: rows,
            counts: { places: 0, threads: 12 },
          }),
        },
      });
      const user = userEvent.setup();
      const panel = await openPanel(world, user, server, ADDRESS);

      await within(panel).findByRole("button", { name: "12 conversations" });
      for (const text of shown) await within(panel).findByText(text);
      for (const text of hidden)
        expect(within(panel).queryByText(text)).toBeNull();
    },
  );

  it("draws singular count and names the receiver bot and thread", async () => {
    world.openTask();
    const server = githubServer([ACME], {
      allPlaces: {
        root: placesPage({
          threads: [
            placeRow({
              place: "repo:3",
              thread: "#42",
              name: "Fix login bug",
              kind: "issue",
              inPlace: "acme/web",
              level: "replies",
              receiverChatId: null,
            }),
          ],
          counts: { places: 0, threads: 1 },
        }),
      },
    });
    const user = userEvent.setup();

    const panel = await openPanel(world, user, server, ADDRESS);

    await within(panel).findByRole("button", { name: "1 conversation" });
    await within(panel).findByText("“Fix login bug”");
    await waitFor(() =>
      expect(
        within(panel).getByRole("list", { name: "Conversations" }).textContent,
      ).toContain("Reviewer · acme/web #42"),
    );
  });

  it("opens the full conversation list, searches, loads older pages, and focuses count on Back", async () => {
    const first = placeRow({
      place: "repo:3",
      thread: "#42",
      name: "Fix login bug",
      kind: "issue",
      inPlace: "acme/web",
    });
    const second = placeRow({
      place: "repo:1",
      thread: "#99",
      name: "Bump deps",
      kind: "issue",
      inPlace: "acme/api",
    });
    const older = placeRow({
      place: "repo:2",
      thread: "#105",
      name: "Add dark mode",
      kind: "issue",
      // GitHub gave no name for it, so its line says "an issue".
      inPlace: "",
    });
    const server = githubServer([ACME], {
      allPlaces: {
        root: placesPage({
          threads: [first, second],
          counts: { places: 0, threads: 3 },
          nextCursor: "page-2",
        }),
        "page-2": placesPage({
          threads: [older],
          counts: { places: 0, threads: 3 },
          nextCursor: null,
        }),
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);

    await user.click(
      await within(panel).findByRole("button", { name: "3 conversations" }),
    );
    const search = await within(panel).findByRole("textbox", {
      name: "Search conversations",
    });
    await within(panel).findByText("“Fix login bug”");
    await within(panel).findByText("“Bump deps”");

    await user.type(search, "login");
    expect(within(panel).queryByText("“Bump deps”")).toBeNull();
    within(panel).getByText("“Fix login bug”");

    await user.clear(search);
    await user.type(search, "acme/api");
    expect(within(panel).queryByText("“Fix login bug”")).toBeNull();
    within(panel).getByText("“Bump deps”");

    await user.clear(search);
    await user.type(search, "#42");
    expect(within(panel).queryByText("“Bump deps”")).toBeNull();
    within(panel).getByText("“Fix login bug”");

    await user.clear(search);
    await user.click(within(panel).getByRole("button", { name: "Show older" }));
    await within(panel).findByText("“Add dark mode”");
    expect(
      within(panel).queryByRole("button", { name: "Show older" }),
    ).toBeNull();

    await user.type(search, "an issue");
    expect(within(panel).queryByText("“Fix login bug”")).toBeNull();
    within(panel).getByText("“Add dark mode”");

    await user.click(within(panel).getByRole("button", { name: "Back" }));
    const count = await within(panel).findByRole("button", {
      name: "3 conversations",
    });
    expect(document.activeElement).toBe(count);
  });

  it("writes a conversation's level once, also for someone who may not change connectors", async () => {
    world.state.role = "viewer";
    const server = githubServer([ACME], {
      allPlaces: {
        root: placesPage({
          threads: [
            placeRow({
              place: "repo:3",
              thread: "#42",
              name: "Fix login bug",
              kind: "issue",
              inPlace: "acme/web",
              level: "replies",
            }),
          ],
          counts: { places: 0, threads: 1 },
        }),
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);

    const trigger = await within(panel).findByRole("combobox", {
      name: "What it hears in Fix login bug",
    });
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Everything" }));

    await waitFor(() =>
      expect(opsOf(server, "places.update").map(({ write }) => write)).toEqual([
        {
          ...BOT,
          provider: "github",
          place: "repo:3",
          thread: "#42",
          level: "everything",
          updatedAt: PLACE_STAMP,
        },
      ]),
    );
  });

  it.each<{ caseName: string; allPlaces: PlacesState["allPlaces"] }>([
    {
      caseName: "zero conversations",
      allPlaces: {
        root: placesPage({ threads: [], counts: { places: 0, threads: 0 } }),
      },
    },
    {
      caseName: "a 404 from the server",
      allPlaces: {},
    },
  ])(
    "draws nothing for conversations before the answer, nor on $caseName",
    async ({ allPlaces }) => {
      const gate = Promise.withResolvers<void>();
      const server = githubServer([ACME], {
        allPlaces,
        placesGate: gate.promise,
      });
      const user = userEvent.setup();
      const panel = await openPanel(world, user, server, ADDRESS);
      const nothingDrawn = (): void => {
        expect(within(panel).queryAllByText("⠋")).toHaveLength(0);
        expect(
          within(panel).queryByText("Couldn’t load what it hears."),
        ).toBeNull();
        expect(
          within(panel).queryByRole("button", { name: /conversation/ }),
        ).toBeNull();
      };
      await waitFor(() =>
        expect(
          opsOf(server, "places.list").filter(
            ({ query }) => query.view === "all",
          ),
        ).toHaveLength(1),
      );
      // What else the panel reads has its own spinner until then.
      await waitFor(nothingDrawn);

      gate.resolve();

      await world.settled();
      nothingDrawn();
    },
  );

  it("rereads conversations after repository selection changes", async () => {
    const row = placeRow({
      place: "repo:3",
      thread: "#42",
      name: "Fix login bug",
      kind: "issue",
      inPlace: "acme/web",
    });
    const server = githubServer([ACME], {
      allPlaces: {
        root: placesPage({
          threads: [row],
          counts: { places: 0, threads: 2 },
        }),
      },
    });
    const user = userEvent.setup();
    const panel = await openPanel(world, user, server, ADDRESS);
    await within(panel).findByRole("button", { name: "2 conversations" });
    const readsBefore = opsOf(server, "places.list").filter(
      ({ query }) => query.view === "all",
    ).length;
    server.state.allPlaces = {
      root: placesPage({
        threads: [row],
        counts: { places: 0, threads: 3 },
      }),
    };

    const menu = await openRepositories(user, panel, "All repositories");
    await user.click(
      await within(menu).findByRole("menuitemcheckbox", { name: "acme/web" }),
    );
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(opsOf(server, "mentions.update").length).toBeGreaterThan(0),
    );
    await waitFor(() =>
      expect(
        opsOf(server, "places.list").filter(({ query }) => query.view === "all")
          .length,
      ).toBeGreaterThan(readsBefore),
    );
    await within(panel).findByRole("button", { name: "3 conversations" });
  });
});
