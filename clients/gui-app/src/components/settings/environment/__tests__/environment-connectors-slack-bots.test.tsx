import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { type ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { confirmDisconnect } from "./environment-connectors-support";
import {
  ASKED,
  SLACK_OFF,
  WAITING,
} from "./environment-connectors-slack-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  menuOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  ADD,
  REVIEWER,
  TRIAGE,
  HELPER,
  openTaskBot,
  openTask,
  SlackServer,
  type Setup,
  CONNECTED,
  mountPage,
  slack,
  lineOf,
  slackSays,
  button,
  itemNames,
  leavePage,
} from "./environment-connectors-slack-page-support";

const navigation = vi.hoisted(() => ({
  refuse: false,
  intents: [] as unknown[],
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: (
    _navigate: unknown,
    intent: unknown,
    options: { readonly onRejected?: (error: Error) => void } | undefined,
  ) => {
    navigation.intents.push(intent);
    if (navigation.refuse) options?.onRejected?.(new Error("Route failed"));
    return true;
  },
}));

// The harness's computer requester is signed in as the fixture's own user; a
// task's name is only read where it and the app name the same person.
vi.mock(
  "@traycer-clients/shared/test-fixtures/request-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/test-fixtures/request-context")
      >();
    const { createAuthenticatedUserFixture } =
      await import("@traycer-clients/shared/test-fixtures/authenticated-user");
    return {
      ...actual,
      createRequestContextFixture: (
        overrides: Parameters<typeof actual.createRequestContextFixture>[0],
      ) =>
        actual.createRequestContextFixture({
          ...overrides,
          user: {
            ...createAuthenticatedUserFixture(undefined),
            user: {
              ...createAuthenticatedUserFixture(undefined).user,
              id: "team-test-user",
            },
          },
        }),
    };
  },
);

const TURNED_DOWN = "It was turned down";

beforeEach(() => {
  navigation.refuse = false;
  navigation.intents.length = 0;
});

afterEach(leavePage);

describe("how many bots use a connector", () => {
  it("opens a menu naming each bot and its task, where the task has a known name", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER, TRIAGE, HELPER];
    await mountPage(server, CONNECTED);
    await slackSays("Connected · Acme · 3 bots");

    await userEvent.click(
      within(slack()).getByRole("button", { name: "3 bots" }),
    );

    await waitFor(() =>
      expect(itemNames()).toEqual([
        "ReviewerRelease",
        "TriageSupport queue",
        "Helper",
      ]),
    );
  });

  it("says 1 bot for one", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER];
    await mountPage(server, CONNECTED);

    await slackSays("Connected · Acme · 1 bot");
    expect(button(slack(), "1 bot")).not.toBeNull();
  });

  it.each([
    ["Slack", "Slack", [REVIEWER], []],
    ["a mention service", "Linear", [], [TRIAGE]],
  ])(
    "leaves Settings for the pressed bot's chat in its task, from %s",
    async (_case, name, inSlack, inLinear) => {
      const server = new SlackServer();
      server.slackBots = inSlack;
      server.linearBots = inLinear;
      const { closeSettings } = await mountPage(server, CONNECTED);
      const bot = [...inSlack, ...inLinear][0];

      await userEvent.click(
        await within(connectorNamed(name)).findByRole("button", {
          name: "1 bot",
        }),
      );
      await userEvent.click(screen.getByRole("menuitem"));

      expect(closeSettings).toHaveBeenCalledOnce();
      expect(navigation.intents).toHaveLength(1);
      expect(navigation.intents[0]).toMatchObject({
        epicId: bot.taskId,
        focus: { focusArtifactId: bot.botChatId },
      });
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    },
  );

  it("is only text for a viewer, with no menu and nothing to add", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER, TRIAGE, HELPER];
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(server, { ...CONNECTED, role: "viewer" });

    await slackSays("Connected · Acme · 3 bots");
    expect(button(slack(), "3 bots")).toBeNull();
    expect(button(slack(), "More for Slack")).toBeNull();
    expect(button(slack(), ADD)).toBeNull();
  });

  it("says the bots are unknown when they can't be read", async () => {
    const server = new SlackServer();
    server.slackBots = null;
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(server, CONNECTED);

    await slackSays("Connected · Acme · Bots unknown");
    expect(
      within(slack()).queryByRole("button", { name: /bots?/iu }),
    ).toBeNull();
    expect(menuOf(slack())).toEqual(["Disconnect for Acme"]);
  });

  it("says Slack has none yet and offers to add one, where another connector says nothing", async () => {
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(new SlackServer(), CONNECTED);

    await slackSays("Connected · Acme · No bots yet");
    expect(button(slack(), ADD)).not.toBeNull();
    expect(lineOf(connectorNamed("Linear"))).toBe("Connected · Guild");
    expect(button(connectorNamed("Linear"), ADD)).toBeNull();
  });
});

describe("Disconnect", () => {
  it("names the environment on Slack's row alone", async () => {
    await mountPage(new SlackServer(), CONNECTED);

    await waitForOffer(() =>
      expect(menuOf(slack())).toEqual(["Disconnect for Acme"]),
    );
    expect(menuOf(connectorNamed("Linear"))).toEqual(["Disconnect"]);
  });

  async function question(row: string, entry: string): Promise<string> {
    await press(row, entry);
    return (await screen.findByRole("dialog")).textContent;
  }

  const THREE = [REVIEWER, TRIAGE, HELPER];

  it.each<[string, readonly ConnectorUsageBot[], string]>([
    [
      "three bots",
      THREE,
      "Reviewer, Triage and Helper leave Slack. Added again, they start with no channels.",
    ],
    [
      "one bot",
      [REVIEWER],
      "Reviewer leaves Slack. Added again, it starts with no channels.",
    ],
  ])("says what happens to %s", async (_case, bots, sentence) => {
    const server = new SlackServer();
    server.slackBots = bots;
    await mountPage(server, CONNECTED);
    await within(slack()).findByRole("button", {
      name: new RegExp(`^${bots.length} bots?$`, "u"),
    });

    expect(await question("Slack", "Disconnect for Acme")).toContain(sentence);
  });

  it("names a bot of the open task that waits for approval, not one turned down", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER];
    server.waiting = [
      {
        botChatId: "chat-asked",
        waiting: { for: "bot", turnedDown: false, finishUrl: null },
      },
      {
        botChatId: "chat-no",
        waiting: { for: "bot", turnedDown: true, finishUrl: null },
      },
    ];
    openTask("editor", [
      openTaskBot("chat-asked", "Asked", {}),
      openTaskBot("chat-no", "Refused", {}),
    ]);
    await mountPage(server, CONNECTED);
    await within(slack()).findByRole("button", { name: "1 bot" });

    const text = await question("Slack", "Disconnect for Acme");

    expect(text).toContain(
      "Reviewer and Asked leave Slack. Added again, they start with no channels.",
    );
    expect(text).not.toContain("Refused");
  });

  it("asks its general question when the bots can't be read", async () => {
    const server = new SlackServer();
    server.slackBots = null;
    await mountPage(server, CONNECTED);
    await slackSays("Connected · Acme · Bots unknown");

    const text = await question("Slack", "Disconnect for Acme");

    expect(text).toContain("Bots in Acme stop working with Slack.");
  });

  it("keeps its own sentence on another connector", async () => {
    const server = new SlackServer();
    server.linearBots = [TRIAGE];
    await mountPage(server, CONNECTED);
    await within(connectorNamed("Linear")).findByRole("button", {
      name: "1 bot",
    });

    const text = await question("Linear", "Disconnect");

    expect(text).toContain("Bots in Acme stop working with Linear.");
    expect(text).not.toContain("Triage");
    confirmDisconnect();
  });
});

describe("Slack's row while bots wait for the workspace", () => {
  const WORKSPACE: ChatService["waiting"] = {
    for: "workspace",
    turnedDown: false,
    finishUrl: null,
  };
  const ASKING: Setup = { slack: SLACK_OFF, read: ASKED, role: "editor" };

  /** Two bots that wait for the workspace, one that waits for itself. */
  function waitingTask(server: SlackServer): void {
    server.waiting = [
      { botChatId: "chat-one", waiting: WORKSPACE },
      { botChatId: "chat-two", waiting: WORKSPACE },
      {
        botChatId: "chat-other",
        waiting: { for: "bot", turnedDown: false, finishUrl: null },
      },
    ];
    openTask("editor", [
      openTaskBot("chat-one", "One", {}),
      openTaskBot("chat-two", "Two", {}),
      openTaskBot("chat-other", "Other", {}),
    ]);
  }

  it.each([
    [TURNED_DOWN, "turned_down"],
    ["Cancel", "dismiss"],
  ])(
    "%s sends one write for each bot that waits, and reads Slack again",
    async (entry, action) => {
      const server = new SlackServer();
      waitingTask(server);
      const { harness } = await mountPage(server, ASKING);
      await slackSays(WAITING);
      await waitForOffer(() => expect(menuOf(slack())).toContain(entry));
      const reads = () =>
        harness.cloudRequests.filter((request) =>
          request.url.endsWith("/connector-services/slack"),
        ).length;
      const before = reads();
      const held = Promise.withResolvers<void>();
      server.held = held.promise;

      await userEvent.click(
        within(slack()).getByRole("button", { name: "More for Slack" }),
      );
      const item = screen.getByRole("menuitem", { name: entry });
      // Twice before the menu has drawn again.
      act(() => {
        fireEvent.click(item);
        fireEvent.click(item);
      });
      await waitFor(() => expect(server.writes).toHaveLength(2));
      held.resolve();
      await settled(harness);

      expect(server.writes).toEqual(
        ["chat-one", "chat-two"].map((botChatId) => ({
          botChatId,
          provider: "slack",
          action,
        })),
      );
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("says so when the write is refused", async () => {
    const server = new SlackServer();
    server.refuseWrites = true;
    waitingTask(server);
    await mountPage(server, ASKING);
    await slackSays(WAITING);

    await press("Slack", TURNED_DOWN);

    expect(
      await screen.findByText("Couldn't update Slack. Try again."),
    ).toBeTruthy();
  });

  it("has no ⋯ where no waiting bot is known", async () => {
    await mountPage(new SlackServer(), ASKING);
    await slackSays(WAITING);

    expect(button(slack(), "More for Slack")).toBeNull();
  });

  it("has no ⋯ for a viewer", async () => {
    const server = new SlackServer();
    waitingTask(server);
    await mountPage(server, { ...ASKING, role: "viewer" });
    await slackSays(WAITING);

    expect(button(slack(), "More for Slack")).toBeNull();
  });
});
