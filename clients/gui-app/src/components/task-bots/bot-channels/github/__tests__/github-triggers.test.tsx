import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type {
  ConnectorBindingDetails,
  ConnectorBindingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT,
  LATER,
  opsOf,
  STAMP,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  GITHUB_EVENTS,
  stored,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import {
  ACME,
  ADDRESS,
  descriptor,
  githubServer,
  installKeyOf,
  LABS,
  openPanel,
  rowSaying,
  setupGithubWorld,
} from "./github-channel-test-support";

vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: vi.fn(() => true),
  }),
);

afterEach(() => {
  vi.mocked(openTaskChat).mockClear();
});

const world = setupGithubWorld();

const PULLS = { kind: "pull_request_opened", parameters: {} };
const ISSUES = { kind: "issue_opened", parameters: {} };
const MENTION = { kind: "mention", parameters: {} };

/** A trigger in `account`, on the repository or the scope `scopeKey`. */
function trigger(
  id: string,
  account: GithubConnectorAccount,
  scopeKey: string,
  triggers: ConnectorBindingWrite["triggers"],
): ConnectorBindingDetails {
  return stored({
    id,
    provider: "github",
    installKey: installKeyOf(account),
    scopeKey,
    triggers,
  });
}

/** New pull requests in `acme/web`, and new issues in `acme/api`. */
const PULLS_IN_WEB = trigger("b1", ACME, "repo:3", [PULLS]);
const ISSUES_IN_API = trigger("b2", ACME, "repo:1", [ISSUES]);

function triggerServer(
  accounts: readonly GithubConnectorAccount[],
  init: Parameters<typeof githubServer>[1],
): Server {
  world.state.accounts = accounts;
  return githubServer(accounts, {
    descriptors: [{ ...descriptor(accounts), bindingSchema: GITHUB_EVENTS }],
    ...init,
  });
}

function rowsIn(panel: HTMLElement): HTMLElement[] {
  return within(
    within(panel).getByRole("list", { name: "Triggers" }),
  ).getAllByRole("listitem");
}

/** The rows once each says its line, by the words of their two lines. */
async function rowsSaying(
  panel: HTMLElement,
  lines: readonly string[],
): Promise<HTMLElement[]> {
  await waitFor(() =>
    expect(rowsIn(panel).map((row) => row.firstChild?.textContent)).toEqual(
      lines,
    ),
  );
  return rowsIn(panel);
}

function running(row: HTMLElement): HTMLElement {
  return within(row).getByRole("combobox");
}

async function pick(
  user: UserEvent,
  row: HTMLElement,
  choice: "On" | "Paused",
): Promise<void> {
  await user.click(running(row));
  await user.click(await screen.findByRole("option", { name: choice }));
}

function writes(server: Server) {
  return opsOf(server, "bindings.state").map(({ write }) => write);
}

describe("the triggers in GitHub's panel", () => {
  it("names each one's events, receiver and repository, between Mentions and the conversations", async () => {
    world.openTask();
    world.state.task?.store.setState(({ chats }) => ({
      chats: {
        allIds: [...chats.allIds, "chat-2"],
        byId: {
          ...chats.byId,
          "chat-2": chatProjection("chat-2", {
            title: "Writer",
            userId: BOT.botOwnerKey,
            ownedByViewer: true,
            chatKind: "bot",
          }),
        },
      },
    }));
    const server = triggerServer([ACME], {
      bindings: [
        // Renamed on GitHub since it was saved.
        { ...PULLS_IN_WEB, scopeName: "acme/site" },
        {
          ...trigger("b2", ACME, "repo:1", [PULLS, ISSUES]),
          receiverChatId: "chat-2",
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
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · 2 triggers`,
    );

    await rowsSaying(panel, [
      "web · New pull requestsReviewer",
      "api · New pull requests, New issuesWriter",
    ]);
    await within(panel).findByRole("list", { name: "Conversations" });
    const text = panel.textContent;
    const order = ["Mentions", "New pull requests", "“Fix login bug”"].map(
      (words) => text.indexOf(words),
    );
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((left, right) => left - right));

    await user.click(within(panel).getByRole("button", { name: "Writer" }));
    expect(openTaskChat).toHaveBeenCalledExactlyOnceWith(
      BOT.taskId,
      "chat-2",
      null,
    );
  });

  it("locks a trigger's On and Paused for an owner who may not change what the bot is connected to", async () => {
    world.openTask();
    const server = triggerServer([ACME], {
      canEditMentions: false,
      bindings: [{ ...PULLS_IN_WEB, scopeName: "acme/web" }],
    });
    const panel = await openPanel(
      world,
      userEvent.setup(),
      server,
      `${ADDRESS} · 1 trigger`,
    );

    const [row] = await rowsSaying(panel, ["web · New pull requestsReviewer"]);
    expect(running(row)).toHaveProperty("disabled", true);
    // The server refuses them the list of repositories.
    expect(opsOf(server, "options.list")).toEqual([]);
  });

  it("keeps the owner with several accounts", async () => {
    world.openTask();
    const server = triggerServer([ACME, LABS], { bindings: [PULLS_IN_WEB] });
    const panel = await openPanel(
      world,
      userEvent.setup(),
      server,
      `${ADDRESS} · 1 trigger`,
    );
    await rowsSaying(panel, ["acme/web · New pull requestsReviewer"]);
  });

  it.each([
    {
      connected: "one account",
      accounts: [ACME],
      places: ["All repositories"],
    },
    {
      connected: "two accounts",
      accounts: [ACME, LABS],
      places: ["All in acme", "All in acme-labs"],
    },
  ])(
    "says where one for every repository listens, with $connected",
    async ({ accounts, places }) => {
      world.openTask();
      const server = triggerServer(accounts, {
        bindings: accounts.map((account, index) =>
          trigger(`b${index}`, account, "all", [PULLS]),
        ),
      });

      const panel = await openPanel(
        world,
        userEvent.setup(),
        server,
        `${ADDRESS} · ${accounts.length === 1 ? "1 trigger" : "2 triggers"}`,
      );

      await rowsSaying(
        panel,
        places.map((place) => `${place} · New pull requestsReviewer`),
      );
    },
  );

  it("leaves out one that only answers the bot's name, and draws no choice where it is one of the events", async () => {
    world.openTask();
    const server = triggerServer([ACME], {
      bindings: [
        trigger("b1", ACME, "repo:1", [MENTION]),
        trigger("b2", ACME, "repo:3", [MENTION, PULLS]),
      ],
    });

    const panel = await openPanel(
      world,
      userEvent.setup(),
      server,
      `${ADDRESS} · 1 trigger`,
    );

    const [row] = await rowsSaying(panel, ["web · New pull requestsReviewer"]);
    expect(within(row).queryByRole("combobox")).toBeNull();
  });

  it("draws no list for a bot that only answers its name", async () => {
    const server = triggerServer([ACME], {
      bindings: [trigger("b1", ACME, "repo:1", [MENTION])],
    });

    const panel = await openPanel(world, userEvent.setup(), server, ADDRESS);

    await world.settled();
    expect(within(panel).queryByRole("list", { name: "Triggers" })).toBeNull();
  });
});

describe("a trigger's repository that GitHub no longer lists", () => {
  it.each([
    { scopeName: "acme/old", place: "acme/old", shown: "old" },
    { scopeName: null, place: "Repository 9", shown: "Repository 9" },
  ])(
    "is said to be gone as $place once all pages are read, and only then",
    async ({ scopeName, place, shown }) => {
      world.openTask();
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const server = triggerServer([ACME], {
        bindings: [{ ...trigger("b1", ACME, "repo:9", [PULLS]), scopeName }],
        moreOptions: [{ key: "repo:4", label: "acme/zoo" }],
        optionsGate: first.promise,
      });
      const panel = await openPanel(
        world,
        userEvent.setup(),
        server,
        `${ADDRESS} · 1 trigger`,
      );
      const stands = `${shown} · New pull requestsReviewer`;
      await rowsSaying(panel, [stands]);

      server.state.optionsGate = second.promise;
      first.resolve();
      await waitFor(() =>
        expect(
          opsOf(server, "options.list").map(({ query }) => query.cursor),
        ).toEqual([undefined, "page-2"]),
      );
      await rowsSaying(panel, [stands]);

      second.resolve();
      await rowsSaying(panel, [`New pull requests${place} isn’t connected`]);
    },
  );

  it("isn't said to be gone when the repositories can't be read", async () => {
    world.openTask();
    const server = triggerServer([ACME], {
      bindings: [PULLS_IN_WEB],
      optionsFailureByCursor: { root: { kind: "unavailable" } },
    });
    const panel = await openPanel(
      world,
      userEvent.setup(),
      server,
      `${ADDRESS} · 1 trigger`,
    );

    await waitFor(() =>
      expect(opsOf(server, "options.list")).not.toHaveLength(0),
    );
    await world.settled();
    await rowsSaying(panel, ["Repository 3 · New pull requestsReviewer"]);
  });
});

describe("pausing a trigger", () => {
  it("saves each choice once with the trigger's stamp, and the row counts it", async () => {
    const server = triggerServer([ACME], {
      bindings: [PULLS_IN_WEB, ISSUES_IN_API],
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · 2 triggers`,
    );
    await within(panel).findByRole("combobox", {
      name: "New pull requests, acme/web",
    });
    const [row] = rowsIn(panel);
    expect(running(row).textContent).toBe("On");

    await pick(user, row, "Paused");
    await rowSaying(`${ADDRESS} · 1 trigger, 1 paused`);
    expect(running(row).textContent).toBe("Paused");
    await waitFor(() =>
      expect(running(row).getAttribute("aria-disabled")).toBe("false"),
    );
    await pick(user, row, "On");
    await rowSaying(`${ADDRESS} · 2 triggers`);

    expect(running(row).textContent).toBe("On");
    expect(writes(server)).toEqual([
      { ...BOT, bindingId: "b1", paused: true, updatedAt: STAMP },
      { ...BOT, bindingId: "b1", paused: false, updatedAt: LATER },
    ]);
  });

  it("saves nothing for a letter typed on the closed choice", async () => {
    const server = triggerServer([ACME], { bindings: [PULLS_IN_WEB] });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · 1 trigger`,
    );
    const [row] = rowsIn(panel);

    running(row).focus();
    await user.keyboard("p");
    await world.settled();

    expect(running(row).textContent).toBe("On");
    expect(writes(server)).toEqual([]);
  });

  it("says under its row alone that it failed, takes the choice back, and drops the line on the next press", async () => {
    const server = triggerServer([ACME], {
      bindings: [PULLS_IN_WEB, ISSUES_IN_API],
      bindingStateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · 2 triggers`,
    );
    const [row, other] = rowsIn(panel);

    await pick(user, row, "Paused");
    expect((await within(row).findByRole("alert")).textContent).toBe(
      "Couldn’t save. Try again.",
    );
    await waitFor(() => expect(running(row).textContent).toBe("On"));
    expect(within(other).queryByRole("alert")).toBeNull();

    const gate = Promise.withResolvers<void>();
    server.state.bindingStateFailure = null;
    server.state.bindingStateGate = gate.promise;
    await pick(user, row, "Paused");
    await waitFor(() => expect(within(row).queryByRole("alert")).toBeNull());
    gate.resolve();
    await rowSaying(`${ADDRESS} · 1 trigger, 1 paused`);
  });

  it("sends nothing for a second choice while the first is being saved", async () => {
    const gate = Promise.withResolvers<void>();
    const server = triggerServer([ACME], {
      bindings: [PULLS_IN_WEB],
      bindingStateGate: gate.promise,
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · 1 trigger`,
    );
    const [row] = rowsIn(panel);

    await pick(user, row, "Paused");
    await waitFor(() => expect(writes(server)).toHaveLength(1));
    expect(running(row).getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(running(row));
    await pick(user, row, "On");
    expect(running(row).textContent).toBe("Paused");
    gate.resolve();

    await rowSaying(`${ADDRESS} · 1 paused`);
    expect(writes(server)).toHaveLength(1);
  });

  it("stays busy in a panel opened again before the choice is saved", async () => {
    const gate = Promise.withResolvers<void>();
    const server = triggerServer([ACME], {
      bindings: [PULLS_IN_WEB],
      bindingStateGate: gate.promise,
    });
    const user = userEvent.setup();
    const panel = await openPanel(
      world,
      user,
      server,
      `${ADDRESS} · 1 trigger`,
    );
    await pick(user, rowsIn(panel)[0], "Paused");
    await waitFor(() => expect(writes(server)).toHaveLength(1));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "GitHub settings" }));
    const [row] = rowsIn(
      await screen.findByRole("dialog", { name: "Listening in GitHub" }),
    );
    expect(running(row).getAttribute("aria-disabled")).toBe("true");

    gate.resolve();
    await waitFor(() =>
      expect(running(row).getAttribute("aria-disabled")).toBe("false"),
    );
    expect(running(row).textContent).toBe("Paused");
  });

  it("isn't offered by a server that can't pause", async () => {
    const server = triggerServer([ACME], {
      bindings: [PULLS_IN_WEB],
      supportsPause: false,
    });

    const panel = await openPanel(
      world,
      userEvent.setup(),
      server,
      `${ADDRESS} · 1 trigger`,
    );

    const [row] = rowsIn(panel);
    await within(row).findByText("web · New pull requests");
    expect(within(row).queryByRole("combobox")).toBeNull();
  });

  it("is locked while the bot's settings are saved, and out of reach of a person who may not edit the bot", async () => {
    const server = triggerServer([ACME], { bindings: [PULLS_IN_WEB] });
    const user = userEvent.setup();
    const rerender = world.mount(server, {});
    await rowSaying(`${ADDRESS} · 1 trigger`);
    await user.click(screen.getByRole("button", { name: "GitHub settings" }));
    const panel = await screen.findByRole("dialog", {
      name: "Listening in GitHub",
    });
    const [row] = rowsIn(panel);
    expect(running(row)).toHaveProperty("disabled", false);

    rerender({ saving: true });
    expect(running(row)).toHaveProperty("disabled", true);

    rerender({ canEdit: false });
    await rowSaying(`${ADDRESS} · 1 trigger`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "GitHub settings" }),
    ).toBeNull();
  });
});
