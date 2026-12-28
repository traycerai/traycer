import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { type SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { type ChatProjection } from "@/stores/epics/open-epic/types";
import { QUIET } from "./environment-connectors-slack-support";
import { menuOf, waitForOffer } from "./connector-list-test-support";
import {
  OPEN_TASK,
  ADD,
  usageBot,
  openTaskBot,
  waitingBot,
  openTask,
  SlackServer,
  CONNECTED,
  mountPage,
  slack,
  lineOf,
  button,
  openPick,
  leavePage,
  REVIEWER,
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

beforeEach(() => {
  navigation.refuse = false;
  navigation.intents.length = 0;
});

afterEach(leavePage);

describe("Add a bot to Slack", () => {
  /** Each is left out for one reason; `Newcomer` is the one that can be added. */
  const LEFT_OUT: ReadonlyArray<[string, ChatProjection]> = [
    [
      "a teammate's bot",
      openTaskBot("chat-mate", "Teammate", {
        userId: "user-mate",
        ownedByViewer: false,
      }),
    ],
    [
      "a bot outside the environment",
      openTaskBot("chat-away", "Away", { hostId: "host-outside" }),
    ],
    ["an archived bot", openTaskBot("chat-old", "Old", { archivedAt: 1 })],
    [
      "a thread",
      openTaskBot("chat-thread", "Thread", {
        chatKind: "thread",
        threadOf: "chat-new",
      }),
    ],
    ["a bot already in Slack", openTaskBot("chat-reviewer", "Reviewer", {})],
  ];

  it.each(LEFT_OUT)(
    "lists the open task's bots without %s",
    async (_case, out) => {
      const server = new SlackServer();
      server.slackBots = [{ ...REVIEWER, taskId: OPEN_TASK }];
      openTask("editor", [openTaskBot("chat-new", "Newcomer", {}), out]);
      await mountPage(server, CONNECTED);
      await waitForOffer(() => expect(button(slack(), ADD)).not.toBeNull());

      expect(menuOf(slack())).not.toContain("Add a bot to Slack");
      expect(await openPick()).toEqual(["Newcomer"]);
      expect(screen.getByText("Launch")).toBeTruthy();
    },
  );

  /** Slack is connected, and the bot waits for its admins all the same. */
  const ASKED_BOT = waitingBot(OPEN_TASK, "chat-asked", "Asked", "first_bot");

  it("leaves out a bot that waits for Slack's admins", async () => {
    const server = new SlackServer();
    server.waiting = [ASKED_BOT];
    openTask("editor", [
      openTaskBot("chat-asked", "Asked", {}),
      openTaskBot("chat-new", "Newcomer", {}),
    ]);
    await mountPage(server, CONNECTED);

    expect(await openPick()).toEqual(["Newcomer"]);
  });

  it("has no button and no entry when the only bot waits for Slack's admins", async () => {
    const server = new SlackServer();
    server.waiting = [ASKED_BOT];
    openTask("editor", [openTaskBot("chat-asked", "Asked", {})]);
    await mountPage(server, CONNECTED);

    expect(button(slack(), ADD)).toBeNull();
    expect(menuOf(slack())).toEqual(["Disconnect for Acme"]);
  });

  it("offers the same list from the row's button", async () => {
    openTask("editor", [
      openTaskBot("chat-new", "Newcomer", {}),
      openTaskBot("chat-two", "Second", {}),
    ]);
    await mountPage(new SlackServer(), CONNECTED);

    expect(await openPick()).toEqual(["Newcomer", "Second"]);
    expect(screen.getByText("Launch")).toBeTruthy();
  });

  interface Absent {
    readonly slackBots: readonly ConnectorUsageBot[] | null;
    readonly task: "editor" | "viewer" | "none";
    readonly read: SlackServiceResponse;
  }
  const NEWCOMER = openTaskBot("chat-new", "Newcomer", {});

  it.each<[string, Absent]>([
    [
      "every bot is there",
      {
        slackBots: [usageBot("chat-new", "Newcomer", OPEN_TASK)],
        task: "editor",
        read: QUIET,
      },
    ],
    ["no task is open", { slackBots: [], task: "none", read: QUIET }],
    [
      "the person may only view the task",
      { slackBots: [], task: "viewer", read: QUIET },
    ],
    [
      "Slack has to be connected again",
      {
        slackBots: [],
        task: "editor",
        read: { ...QUIET, connectAgain: true },
      },
    ],
    [
      "the bots can't be read",
      { slackBots: null, task: "editor", read: QUIET },
    ],
  ])("has no button and no entry when %s", async (_case, state) => {
    const server = new SlackServer();
    server.slackBots = state.slackBots;
    if (state.task !== "none")
      openTask(state.task === "viewer" ? null : "editor", [NEWCOMER]);
    await mountPage(server, { ...CONNECTED, read: state.read });
    await waitFor(() => expect(lineOf(slack())).toContain("Acme"));

    expect(button(slack(), ADD)).toBeNull();
    expect(menuOf(slack())).toEqual(["Disconnect for Acme"]);
  });

  it("leaves Settings and asks for the bot's Channels, adding it", async () => {
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    const { closeSettings } = await mountPage(new SlackServer(), CONNECTED);
    await openPick();

    await userEvent.click(screen.getByRole("menuitem", { name: "Newcomer" }));

    expect(closeSettings).toHaveBeenCalledOnce();
    expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
      bot: { botChatId: "chat-new", taskId: OPEN_TASK },
      initialTab: "channels",
      adding: "slack",
    });
    expect(navigation.intents).toEqual([
      expect.objectContaining({ epicId: OPEN_TASK }),
    ]);
  });

  it("asks for nothing when the task can't be opened", async () => {
    navigation.refuse = true;
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(new SlackServer(), CONNECTED);
    await openPick();

    await userEvent.click(screen.getByRole("menuitem", { name: "Newcomer" }));

    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
  });

  it("can't pick while Edit bot is open", async () => {
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    openBotSettings("other-task", "other-chat", null, null);
    await mountPage(new SlackServer(), CONNECTED);
    await openPick();

    expect(
      screen
        .getByRole("menuitem", { name: "Newcomer" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });
});
