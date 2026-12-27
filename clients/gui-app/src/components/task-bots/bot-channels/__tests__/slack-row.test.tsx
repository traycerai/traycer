import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import {
  setupUser,
  BOT_B,
  INSTALL_KEY,
  OPEN_URL,
  INSTALL_URL,
  CONNECT_FAILED,
  CANCEL_FAILED,
  REMOVE_FAILED,
  TURNED_DOWN,
  NONE,
  SIGN_IN,
  CONNECTED,
  TELEGRAM,
  DISCONNECT,
  connectAnswer,
  tile,
  findTile,
  more,
  inSlack,
  askToRemove,
  remove,
  advance,
  reads,
  pressConnect,
} from "./slack-row-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  UNCONNECTED_GITHUB,
  addTile,
  buttonNamed,
  buttonOf,
  chatMention,
  createServer,
  mount,
  opsOf,
  sectionLoaded,
  slackService,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import { slackPage } from "./slack-page-mock";

it.each([true, false])(
  "waits for Slack's channel count and permission from Connectors (canEdit %s)",
  async (canEdit) => {
    await removeFromConnectors("slack", null);
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: CONNECTED,
      chatServices: [slackService({ channels: 5, canEdit })],
      chatServicesGate: gate.promise,
    });
    const { queryClient } = mount(server, EDITABLE);
    await screen.findByText("@Triage Bot");
    await waitFor(() =>
      expect(opsOf(server, "chat-services.list")).toHaveLength(1),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => {
      gate.resolve();
      return gate.promise;
    });
    if (canEdit) {
      const question = await screen.findByRole("dialog", {
        name: "Remove @Triage Bot from Slack?",
      });
      expect(question.textContent).toContain("It leaves 5 channels");
    } else {
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "More for Slack" }),
        ).toBeNull(),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);
  },
);

it("opens Slack's question from Connectors once, leaving Channels open on Cancel", async () => {
  await removeFromConnectors("slack", null);
  const server = createServer({
    channels: [DISABLED_SLACK],
    slackApp: CONNECTED,
  });
  mount(server, EDITABLE);
  const question = await screen.findByRole("dialog", {
    name: "Remove @Triage Bot from Slack?",
  });
  await userEvent.click(
    within(question).getByRole("button", { name: "Cancel" }),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(buttonNamed("More for Slack")),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(opsOf(server, "slack-app.disconnect")).toEqual([]);
});

it("leaves Channels in view without a question when it refuses removal from Connectors", async () => {
  await removeFromConnectors("slack", null);
  const server = createServer({
    channels: [DISABLED_SLACK],
    slackApp: CONNECTED,
    mayChange: false,
  });
  const view = mount(server, EDITABLE);
  await sectionLoaded();
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(opsOf(server, "slack-app.disconnect")).toEqual([]);
});

describe("a bot renamed while it is in Slack", () => {
  const renamedOptions = { ...EDITABLE, botName: "Release Bot" };

  beforeEach(() => {
    useBotRenameStore.setState({ renames: new Map() });
    vi.useFakeTimers();
  });

  afterEach(() => {
    useBotRenameStore.setState({ renames: new Map() });
  });

  /** The row under the old name, then the rename noted. */
  async function renameInSlack(): Promise<Server> {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: CONNECTED,
    });
    mount(server, renamedOptions);
    await advance(100);
    expect(screen.getByText("@Triage Bot")).not.toBeNull();
    act(() => {
      useBotRenameStore
        .getState()
        .note(BOT.taskId, BOT.botChatId, renamedOptions.botName);
    });
    return server;
  }

  it("shows the new name at once and reads until Slack has it", async () => {
    const server = await renameInSlack();
    expect(screen.getByText("@Release Bot")).not.toBeNull();
    const before = reads(server);
    await advance(6_100);
    expect(reads(server)).toBe(before + 2);

    server.state.slackApp = { ...CONNECTED, name: renamedOptions.botName };
    await advance(3_000);
    const settled = reads(server);
    expect(settled).toBe(before + 3);
    await advance(20_000);
    expect(reads(server)).toBe(settled);
    expect(screen.getByText("@Release Bot")).not.toBeNull();
  });

  it("after 15 seconds shows the name Slack has, and stops reading", async () => {
    const server = await renameInSlack();
    await advance(14_000);
    expect(screen.getByText("@Release Bot")).not.toBeNull();

    await advance(1_100);
    expect(screen.getByText("@Triage Bot")).not.toBeNull();
    const stopped = reads(server);
    await advance(20_000);
    expect(reads(server)).toBe(stopped);
  });

  it("keeps a saved Slack name when the bot title changes", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: CONNECTED,
      serviceNameByInstall: {
        [`slack:${INSTALL_KEY}`]: {
          name: "Triage Bot",
          followsDisplayName: false,
          version: "service-name-v1",
          workspaceLabel: "",
          maxLength: 100,
          username: null,
        },
      },
    });
    mount(server, renamedOptions);
    await advance(100);

    expect(opsOf(server, "service-name.get")).toEqual([
      {
        op: "service-name.get",
        query: { ...BOT, provider: "slack", installKey: INSTALL_KEY },
      },
    ]);
    act(() => {
      useBotRenameStore
        .getState()
        .note(BOT.taskId, BOT.botChatId, renamedOptions.botName);
    });

    expect(screen.getByText("@Triage Bot")).not.toBeNull();
    expect(screen.queryByText("@Release Bot")).toBeNull();
  });
});

describe("a Slack service-name refusal", () => {
  it("keeps the handle, shows the refusal and leaves Change name available", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: CONNECTED,
      serviceNameByInstall: {
        [`slack:${INSTALL_KEY}`]: {
          name: "Triage Bot",
          followsDisplayName: false,
          version: "service-name-v1",
          workspaceLabel: "",
          maxLength: 35,
          username: null,
          refusal: "INVALID",
        },
      },
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await screen.findByText("@Triage Bot");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Slack doesn't allow this name.",
    );
    await user.click(buttonNamed("More for Slack"));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent.trim()),
    ).toEqual(["Copy @Triage Bot", "Change name", "Remove from Slack"]);
  });
});

describe("the presses that go to chat-services", () => {
  const PERMISSIONS_URL = "https://slack.com/oauth/v2/authorize?scope=more";

  it("asks for the new permissions and opens the page it answers", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      slackApp: CONNECTED,
      chatServices: [slackService({ permissions: "refused" })],
      onChatServiceUpdate: () => PERMISSIONS_URL,
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);

    await user.click(
      await screen.findByRole("button", { name: "Allow new permissions" }),
    );

    await waitFor(() => {
      expect(view.runnerHost.openedExternalLinks).toEqual([PERMISSIONS_URL]);
    });
    expect(opsOf(server, "chat-services.update")).toEqual([
      {
        op: "chat-services.update",
        write: { ...BOT, provider: "slack", action: "permissions" },
      },
    ]);
  });

  it('takes "It was turned down" from the menu of a wait', async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "waiting", installKey: INSTALL_KEY },
      chatServices: [
        slackService({
          waiting: { for: "workspace", turnedDown: false },
        }),
      ],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await screen.findByText("Waiting for approval");

    await user.click(buttonNamed("More for Slack"));
    await user.click(
      await screen.findByRole("menuitem", { name: "It was turned down" }),
    );

    await waitFor(() => {
      expect(opsOf(server, "chat-services.update")).toEqual([
        {
          op: "chat-services.update",
          write: { ...BOT, provider: "slack", action: "turned_down" },
        },
      ]);
    });
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);
  });

  it("keeps the wait's controls when It was turned down fails", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServiceUpdateFailure: { kind: "unavailable" },
      chatServices: [
        slackService({
          waiting: { for: "workspace", turnedDown: false },
          requestText: "Please approve",
        }),
      ],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await screen.findByText("Waiting for approval");

    await user.click(buttonNamed("More for Slack"));
    await user.click(
      await screen.findByRole("menuitem", { name: "It was turned down" }),
    );

    expect(
      await screen.findByText("Couldn't update Slack. Try again."),
    ).not.toBeNull();
    expect(buttonNamed("Copy request")).not.toBeNull();
    expect(buttonNamed("Finish in Slack")).not.toBeNull();
    expect(buttonNamed("More for Slack")).not.toBeNull();
    expect(buttonNamed("Cancel")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});

describe("Add again and Try again when somebody has to connect Slack first", () => {
  it.each<
    [
      string,
      {
        readonly slackApp: SlackAppState;
        readonly facts: Partial<ChatService>;
        readonly button: string;
        readonly expected: string;
      },
    ]
  >([
    [
      "removed and somebody else can connect",
      {
        slackApp: NONE,
        facts: {
          removed: true,
          whoCanConnect: "Dana Reed",
          requestText: "Please",
        },
        button: "Add again",
        expected: "Dana Reed can connect Slack",
      },
    ],
    [
      "removed and Slack must be connected again",
      {
        slackApp: NONE,
        facts: { removed: true, reconnect: true },
        button: "Add again",
        expected: "Connect Slack again",
      },
    ],
    [
      "turned-down wait and somebody else can connect",
      {
        slackApp: NONE,
        facts: {
          waiting: { for: "workspace", turnedDown: true },
          whoCanConnect: "Dana Reed",
        },
        button: "Try again",
        expected: "Dana Reed can connect Slack",
      },
    ],
    [
      "turned-down wait and Slack must be connected again",
      {
        slackApp: NONE,
        facts: {
          waiting: { for: "workspace", turnedDown: true },
          reconnect: true,
        },
        button: "Try again",
        expected: "Connect Slack again",
      },
    ],
    [
      "stored refusal and somebody else can connect",
      {
        slackApp: { state: "none", refusal: "admin_denied" },
        facts: { whoCanConnect: "Dana Reed", requestText: "Please" },
        button: "Try again",
        expected: "Dana Reed can connect Slack",
      },
    ],
  ])(
    "shows who must connect after %s, and Dismiss returns without ending the server record",
    async (_name, { slackApp, facts, button, expected }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp,
        chatServices: [slackService(facts)],
      });
      const user = setupUser();
      mount(server, EDITABLE);

      await user.click(await screen.findByRole("button", { name: button }));

      expect(await screen.findByText(expected)).not.toBeNull();
      expect(opsOf(server, "slack-app.connect")).toEqual([]);

      await user.click(buttonNamed("Dismiss"));

      expect(
        await screen.findByRole("button", { name: button }),
      ).not.toBeNull();
      expect(opsOf(server, "chat-services.update")).toEqual([]);
    },
  );
});

describe("a bot's owner who may not change the connectors", () => {
  it.each([
    {
      who: "Dana Reed",
      line: "Dana Reed can let you add it to Slack.",
    },
    { who: null, line: "Ask a team admin to let you add it to Slack." },
  ])("is told on a press: $line", async ({ who, line }) => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      mayChange: false,
      chatServices: [
        slackService({
          canEdit: false,
          whoCanConnect: who,
          requestText: "Please",
        }),
      ],
    });
    const user = setupUser();
    mount(server, EDITABLE);

    await user.click(await findTile());

    await screen.findByText(line);
    expect(buttonNamed("Copy request").disabled).toBe(false);

    await user.click(buttonNamed("Dismiss"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });
});

describe("Add again on a bot removed in Slack", () => {
  it("retries channels instead of offering Add again while Slack is unread", async () => {
    const server = createServer({
      channels: [],
      channelsFailed: ["slack"],
      slackApp: NONE,
      chatServices: [slackService({ removed: true })],
    });
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: "Add again" })).toBeNull();
    await screen.findByText("Couldn't load Slack.");
    const status = opsOf(server, "chat-services.list").length;
    server.state.channelsFailed = [];
    server.state.channels = [DISABLED_SLACK];
    await setupUser().click(buttonNamed("Retry"));
    await screen.findByRole("button", { name: "Add again" });
    expect(opsOf(server, "chat-services.list")).toHaveLength(status);
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
  });

  it("says why Slack refused it, in place of the removal", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServices: [slackService({ removed: true })],
      onSlackAppConnect: () => ({
        state: "none",
        refusal: "name_needs_latin",
      }),
    });
    const user = setupUser();
    mount(server, EDITABLE);
    const removed = "Removed in Slack · comes back with no channels";
    expect(await screen.findByText(removed)).not.toBeNull();

    await user.click(buttonNamed("Add again"));

    expect(
      await screen.findByText("Slack needs a name in Latin letters."),
    ).not.toBeNull();
    expect(screen.queryByText(removed)).toBeNull();
  });
});

describe("a Connect still running", () => {
  it("shows another window's with Cancel, and reads every 3 s until it changes", async () => {
    vi.useFakeTimers();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "creating", installKey: INSTALL_KEY },
    });
    mount(server, EDITABLE);
    await advance(10);
    expect(screen.getByText("Adding @Triage Bot")).not.toBeNull();
    expect(buttonNamed("Cancel").disabled).toBe(false);
    const before = reads(server);

    await advance(2_900);
    expect(reads(server)).toBe(before);
    await advance(200);
    expect(reads(server)).toBe(before + 1);

    server.state.slackApp = CONNECTED;
    await advance(3_000);
    expect(more()).not.toBeNull();
    expect(reads(server)).toBe(before + 2);
    await advance(9_000);
    expect(reads(server)).toBe(before + 2);
  });

  it.each<[string, BotConnectorSettingsResult]>([
    ["answer does not bring the app back", connectAnswer(CONNECTED)],
    ["failure says nothing", { kind: "unavailable" }],
    [
      "refusal says nothing",
      connectAnswer({ state: "none", refusal: "name_reserved" }),
    ],
  ])(
    "can be canceled once a read names it, and its late %s",
    async (_name, late) => {
      vi.useFakeTimers();
      const gate = Promise.withResolvers<void>();
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: NONE,
        slackAppConnectGate: gate.promise,
        // The held Connect answers only once the server has no app any more.
        onSlackAppConnect: () => late,
      });
      const view = mount(server, EDITABLE);
      await advance(10);
      await pressConnect(server);
      expect(screen.getByText("Adding @Triage Bot")).not.toBeNull();
      expect(buttonNamed("Cancel").disabled).toBe(true);

      server.state.slackApp = { state: "creating", installKey: INSTALL_KEY };
      await advance(3_000);
      expect(buttonNamed("Cancel").disabled).toBe(false);
      act(() => {
        fireEvent.click(buttonNamed("Cancel"));
      });
      await advance(10);
      expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
      expect(tile()).not.toBeNull();

      act(() => gate.resolve());
      await advance(10);

      expect(view.queryClient.isMutating()).toBe(0);
      expect(tile()).not.toBeNull();
      expect(screen.queryByText("@Triage Bot")).toBeNull();
      expect(screen.queryByText("Slack doesn't allow this name.")).toBeNull();
      expect(screen.queryByText(CONNECT_FAILED)).toBeNull();
    },
  );

  it("does not bring the app back once the editor was left and the app removed", async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      slackAppConnectGate: gate.promise,
      onSlackAppConnect: () => connectAnswer(CONNECTED),
    });
    const view = mount(server, EDITABLE);
    await advance(10);
    await pressConnect(server);
    server.state.slackApp = CONNECTED;
    await advance(3_000);

    view.rerender({ ...EDITABLE, bot: BOT_B }, server);
    view.rerender(EDITABLE, server);
    await advance(10);
    act(() => {
      fireEvent.keyDown(buttonNamed("More for Slack"), { key: "Enter" });
    });
    await advance(10);
    act(() => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Remove from Slack" }),
      );
    });
    await advance(10);
    act(() => {
      fireEvent.click(buttonNamed("Remove"));
    });
    await advance(10);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
    expect(tile()).not.toBeNull();

    act(() => gate.resolve());
    await advance(10);

    expect(view.queryClient.isMutating()).toBe(0);
    expect(tile()).not.toBeNull();
  });

  it("waits for Slack's admins: read again on focus and after 15 minutes, and ends on Cancel", async () => {
    vi.useFakeTimers();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "waiting", installKey: INSTALL_KEY },
    });
    mount(server, EDITABLE);
    await advance(10);
    expect(screen.getByText("Waiting for approval")).not.toBeNull();
    expect(reads(server)).toBe(1);
    const before = reads(server);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(10);
    expect(reads(server)).toBe(before + 1);
    await advance(15 * 60 * 1_000 - 1_000);
    expect(reads(server)).toBe(before + 1);
    await advance(2_000);
    expect(reads(server)).toBe(before + 2);

    act(() => {
      fireEvent.click(buttonNamed("Cancel"));
    });
    await advance(10);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
    expect(tile()).not.toBeNull();
  });

  it("offers Slack's install page, reads again on focus, and ends on Dismiss", async () => {
    vi.useFakeTimers();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: {
        state: "install",
        installKey: INSTALL_KEY,
        url: INSTALL_URL,
      },
    });
    const view = mount(server, EDITABLE);
    await advance(10);

    act(() => {
      fireEvent.click(buttonNamed("Install in Slack"));
    });
    await advance(10);
    expect(view.runnerHost.openedExternalLinks).toEqual([INSTALL_URL]);

    const before = reads(server);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(10);
    expect(reads(server)).toBe(before + 1);

    act(() => {
      fireEvent.click(buttonNamed("Dismiss"));
    });
    await advance(10);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
    expect(tile()).not.toBeNull();
  });
});

describe("Slack when other services answered", () => {
  it("retries the unread handle without asking the own app or the mention services", async () => {
    const server = createServer({
      channels: [],
      channelsFailed: ["slack"],
      slackApp: { state: "unavailable" },
    });
    mount(server, EDITABLE);
    await screen.findByText("Couldn't load Slack.");
    expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
    const channels = opsOf(server, "channels.list").length;
    const mentions = opsOf(server, "mentions.list").length;
    const apps = opsOf(server, "slack-app.get").length;
    server.state.channels = [ENABLED_SLACK];
    server.state.channelsFailed = [];
    await setupUser().click(buttonNamed("Retry"));
    await screen.findByRole("switch", { name: "Slack" });
    expect(opsOf(server, "channels.list")).toHaveLength(channels + 1);
    expect(opsOf(server, "mentions.list")).toHaveLength(mentions);
    expect(opsOf(server, "slack-app.get")).toHaveLength(apps);
  });

  it("keeps the own app when channels cannot answer for Slack", async () => {
    const server = createServer({
      channels: [],
      channelsFailed: ["slack"],
      slackApp: CONNECTED,
      chatServices: [],
    });
    mount(server, EDITABLE);
    await screen.findByRole("button", { name: "Open in Slack" });
    expect(screen.getByText("@Triage Bot")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
  });

  it("keeps a connected app but holds status actions until Retry succeeds", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      slackApp: CONNECTED,
      chatServices: [slackService({ permissions: "refused" })],
    });
    const { queryClient } = mount(server, EDITABLE);
    await screen.findByRole("button", { name: "Allow new permissions" });
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["slack"];
    await act(() => queryClient.invalidateQueries());
    await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText("@Triage Bot")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Allow new permissions" }),
    ).toBeNull();
    const apps = opsOf(server, "slack-app.get").length;
    const reads = opsOf(server, "chat-services.list").length;
    server.state.chatServices = [slackService({ permissions: "refused" })];
    server.state.chatServicesFailed = [];
    await setupUser().click(buttonNamed("Retry"));
    await screen.findByRole("button", { name: "Allow new permissions" });
    expect(opsOf(server, "slack-app.get")).toHaveLength(apps);
    expect(opsOf(server, "chat-services.list")).toHaveLength(reads + 1);
  });

  it("keeps a waiting bot out of Add while Slack status is unread", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServices: [
        slackService({ waiting: { for: "workspace", turnedDown: false } }),
      ],
    });
    const { queryClient } = mount(server, EDITABLE);
    await screen.findByText("Waiting for approval");
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["slack"];
    await act(() => queryClient.invalidateQueries());
    await screen.findByText("Couldn't load Slack.");
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
  });
});

describe("a Cancel that fails", () => {
  it.each<[SlackAppState, string]>([
    [{ state: "creating", installKey: INSTALL_KEY }, "Cancel"],
    [{ state: "waiting", installKey: INSTALL_KEY }, "Cancel"],
    [
      { state: "install", installKey: INSTALL_KEY, url: INSTALL_URL },
      "Dismiss",
    ],
  ])("says so while %o, and the next press cancels", async (slackApp, end) => {
    vi.useFakeTimers();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp,
      onSlackAppDisconnect: () => ({ kind: "unavailable" }),
    });
    mount(server, EDITABLE);
    await advance(10);

    act(() => {
      fireEvent.click(buttonNamed(end));
    });
    // Past the next read of an app still being made, which changes nothing.
    await advance(3_100);

    expect(screen.getByText(CANCEL_FAILED)).not.toBeNull();
    expect(buttonNamed("Cancel").disabled).toBe(false);

    server.state.onSlackAppDisconnect = null;
    act(() => {
      fireEvent.click(buttonNamed("Cancel"));
    });
    await advance(10);
    expect(screen.queryByText(CANCEL_FAILED)).toBeNull();
    expect(tile()).not.toBeNull();
  });
});

describe("✕ on a row the server remembers without an install", () => {
  it.each<[string, Partial<ChatService>, string]>([
    [
      "Dismiss",
      { removed: true },
      "Removed in Slack · comes back with no channels",
    ],
    [
      "Cancel",
      { waiting: { for: "workspace", turnedDown: false } },
      "Waiting for approval",
    ],
  ])("is %s, and tells chat-services", async (name, facts, line) => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServices: [slackService(facts)],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    expect(await screen.findByText(line)).not.toBeNull();

    await user.click(buttonNamed(name));

    await waitFor(() => {
      expect(opsOf(server, "chat-services.update")).toEqual([
        {
          op: "chat-services.update",
          write: { ...BOT, provider: "slack", action: "dismiss" },
        },
      ]);
    });
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);
  });

  it("does not call chat-services when dismissing admin_denied on a server without it", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServices: null,
      chatServiceUpdateFailure: { kind: "unavailable" },
      onSlackAppConnect: () =>
        connectAnswer({ state: "none", refusal: "admin_denied" }),
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await user.click(await findTile());
    expect(await screen.findByText(TURNED_DOWN)).not.toBeNull();

    await user.click(buttonNamed("Dismiss"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  it("locks non-removal Slack actions when the bot's sandbox is removed", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      slackApp: CONNECTED,
      chatServices: [slackService({ permissions: "refused" })],
    });
    const user = setupUser();
    mount(server, { ...EDITABLE, sandboxRemoved: true });
    const allow = await screen.findByRole("button", {
      name: "Allow new permissions",
    });

    expect(buttonOf(allow).disabled).toBe(true);
    await user.click(buttonNamed("More for Slack"));
    const item = await screen.findByRole("menuitem", {
      name: "Remove from Slack",
    });
    expect(item.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("a bot with its own Slack app connected", () => {
  function connectedServer(init: Partial<Server["state"]>): Server {
    // The list names the app as a connected handle, for older apps.
    return createServer({
      channels: [ENABLED_SLACK],
      slackApp: CONNECTED,
      ...init,
    });
  }

  it("shows the name to copy and the way to Slack, and no switch", async () => {
    const server = connectedServer({});
    const user = setupUser();
    const view = mount(server, EDITABLE);
    await inSlack();
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();

    await user.click(buttonNamed("More for Slack"));
    await user.click(
      await screen.findByRole("menuitem", { name: "Copy @Triage Bot" }),
    );
    await waitFor(async () => {
      expect(await navigator.clipboard.readText()).toBe("@Triage Bot");
    });

    await user.click(buttonNamed("Open in Slack"));
    await waitFor(() => {
      expect(view.runnerHost.openedExternalLinks).toEqual([OPEN_URL]);
    });
  });

  it("asks before removing, saying what it costs, and removes on a yes", async () => {
    const server = connectedServer({
      chatServices: [slackService({ channels: 2, everything: ["#general"] })],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await inSlack();
    await screen.findByText(/everything in #general/);

    const asked = await askToRemove(user);
    expect(
      within(asked).getByText(
        "It leaves 2 channels and stops watching #general. Added again, it starts with no channels.",
      ),
    ).not.toBeNull();
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(more()).not.toBeNull();
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);

    await remove(user);

    expect(await findTile()).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
  });

  it("stays in Slack and says so when the removal fails", async () => {
    const server = connectedServer({
      onSlackAppDisconnect: () => ({ kind: "unavailable" }),
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await inSlack();

    await remove(user);

    expect(await screen.findByText(REMOVE_FAILED)).not.toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(more()).not.toBeNull();
    expect(opsOf(server, "slack-app.disconnect")).toHaveLength(1);
  });

  it("is left alone by a Save of another channel's edit, which still lands", async () => {
    const server = connectedServer({
      channels: [ENABLED_SLACK],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("teams")],
    });
    const user = setupUser();
    mount(server, EDITABLE);
    await inSlack();

    await user.click(await screen.findByRole("switch", { name: "Teams" }));
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(
        screen.getByRole("status", { name: "Save result" }).textContent,
      ).toMatch(/:true$/);
    });
    expect(opsOf(server, "mentions.update")).toHaveLength(1);
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);
  });
});

describe("the Slack row's reach", () => {
  it("leaves a late answer for one bot off the bot the editor moved to", async () => {
    const gate = Promise.withResolvers<void>();
    let answers = 0;
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      slackAppConnectGate: gate.promise,
      onSlackAppConnect: () => {
        answers += 1;
        // The first bot's late answer asks for Slack's page.
        return answers === 1
          ? {
              kind: "ok",
              answer: { op: "slack-app.connect", slackApp: SIGN_IN },
            }
          : CONNECTED;
      },
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);
    await user.click(await findTile());
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
    });

    view.rerender({ ...EDITABLE, bot: BOT_B }, server);
    const other = await findTile();
    act(() => gate.resolve());
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(slackPage.trips).toEqual([]);
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();

    server.state.slackAppConnectGate = null;
    await user.click(other);

    await inSlack();
    expect(opsOf(server, "slack-app.connect")).toEqual([
      { op: "slack-app.connect", bot: BOT },
      { op: "slack-app.connect", bot: BOT_B },
    ]);
  });

  it("says a failed first read in its own row, leaves the others usable, and reads again on Retry", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK, TELEGRAM],
      slackApp: NONE,
      slackAppFailure: { kind: "unavailable" },
    });
    const user = setupUser();
    mount(server, EDITABLE);
    const region = await sectionLoaded();
    expect(within(region).getByText("Couldn't load Slack.")).not.toBeNull();
    expect(tile()).toBeNull();
    // Nor the handle row: this bot's own app has not been ruled out.
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();
    const failed = reads(server);

    const telegram = await screen.findByRole("switch", { name: "Telegram" });
    expect(telegram.hasAttribute("disabled")).toBe(false);

    server.state.slackAppFailure = null;
    await user.click(buttonNamed("Retry"));

    await waitFor(() => {
      expect(screen.queryByText("Couldn't load Slack.")).toBeNull();
    });
    expect(await addTile(user, "Slack")).not.toBeNull();
    expect(reads(server)).toBe(failed + 1);
  });

  it("gives a person who can't edit an off tile to add Slack", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
    });
    mount(server, { ...EDITABLE, canEdit: false });
    await sectionLoaded();

    expect(buttonOf(await findTile()).disabled).toBe(true);
  });

  it("gives a person who can't edit the line of a wait, with nothing to press", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "waiting", installKey: INSTALL_KEY },
    });
    mount(server, { ...EDITABLE, canEdit: false });

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(more()).toBeNull();
  });
});

/** The braille frame every spinner holds once. */
const SPINNER_FRAME = "⠋";

describe("while the read of the Slack app is out", () => {
  it.each<[string, BotChannel]>([
    ["connected", TELEGRAM],
    ["not connected", { provider: "telegram", state: "not_connected" }],
  ])(
    "draws the rest with Telegram %s, and only the Slack row loads",
    async (_name, telegram) => {
      const gate = Promise.withResolvers<void>();
      const server = createServer({
        channels: [DISABLED_SLACK, telegram],
        slackApp: NONE,
        slackAppGetGate: gate.promise,
      });
      mount(server, EDITABLE);
      await screen.findByText("Loading");
      const region = screen.getByRole("region", { name: "Channels" });
      expect(reads(server)).toBe(1);
      expect(within(region).getAllByText(SPINNER_FRAME)).toHaveLength(1);
      const control =
        telegram.state === "connected"
          ? await screen.findByRole("switch", { name: "Telegram" })
          : await addTile(setupUser(), "Telegram");
      expect(control.hasAttribute("disabled")).toBe(false);

      act(() => gate.resolve());
      await waitFor(() => {
        expect(screen.queryByText("Loading")).toBeNull();
      });
    },
  );
});

describe("one press at a time", () => {
  it.each<[string, SlackAppState, (user: UserEvent) => Promise<HTMLElement>]>([
    [
      "confirms of Remove",
      CONNECTED,
      async (user) => {
        const asked = await askToRemove(user);
        return within(asked).getByRole("button", { name: "Remove" });
      },
    ],
    [
      "Cancels",
      { state: "waiting", installKey: INSTALL_KEY },
      () => screen.findByRole("button", { name: "Cancel" }),
    ],
  ])(
    "sends one request for two %s in the same tick",
    async (_name, slackApp, find) => {
      const gate = Promise.withResolvers<void>();
      const server = createServer({
        channels: [ENABLED_SLACK],
        slackApp,
        slackAppDisconnectGate: gate.promise,
      });
      const user = setupUser();
      const view = mount(server, EDITABLE);
      await screen.findByText("channels loaded");
      if (slackApp.state === "connected") await inSlack();
      const button = await find(user);

      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      await waitFor(() => {
        expect(opsOf(server, "slack-app.disconnect").length).toBeGreaterThan(0);
      });
      act(() => gate.resolve());

      await waitFor(() => {
        expect(view.queryClient.isMutating()).toBe(0);
      });
      expect(await findTile()).not.toBeNull();
      expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
    },
  );
});

describe("the right to edit lost while the picture is sent", () => {
  it("sends no Connect", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      pictureStageGate: gate.promise,
    });
    const options = { ...EDITABLE, pictureRoutes: true };
    const user = setupUser();
    const view = mount(server, options);
    await user.click(await findTile());
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });

    view.rerender({ ...options, canEdit: false }, server);
    act(() => gate.resolve());

    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
    expect(more()).toBeNull();
  });
});

describe("a removal that answers late", () => {
  /** A connected bot whose removal has been sent and is held. */
  async function heldDisconnect(init: Partial<Server["state"]>) {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      slackApp: CONNECTED,
      slackAppDisconnectGate: gate.promise,
      ...init,
    });
    const user = setupUser();
    const view = mount(server, EDITABLE);
    await inSlack();
    await remove(user);
    await waitFor(() => {
      expect(opsOf(server, "slack-app.disconnect")).toHaveLength(1);
    });
    return { gate, server, user, view };
  }

  it.each<[string, SlackAppState | BotConnectorSettingsResult]>([
    ["as done", NONE],
    ["as failed", { kind: "unavailable" }],
  ])(
    "leaves the bot the editor moved to alone, answered %s",
    async (_name, late) => {
      let answers = 0;
      const { gate, server, user, view } = await heldDisconnect({
        onSlackAppDisconnect: () => {
          answers += 1;
          return answers === 1 ? late : NONE;
        },
      });

      view.rerender({ ...EDITABLE, bot: BOT_B }, server);
      // The row's own confirm stays up with the other bot; it is left first.
      await user.keyboard("{Escape}");
      await inSlack();
      // The second bot's own removal is out while the first one answers.
      const own = Promise.withResolvers<void>();
      server.state.slackAppDisconnectGate = own.promise;
      const asked = await askToRemove(user);
      const confirm = within(asked).getByRole("button", { name: "Remove" });
      await user.click(confirm);
      await waitFor(() => {
        expect(opsOf(server, "slack-app.disconnect")).toEqual([
          DISCONNECT,
          {
            op: "slack-app.disconnect",
            write: { ...BOT_B, installKey: INSTALL_KEY },
          },
        ]);
      });
      act(() => gate.resolve());
      await waitFor(() => {
        expect(view.queryClient.isMutating()).toBe(1);
      });

      expect(asked.isConnected).toBe(true);
      expect(confirm.getAttribute("aria-disabled")).toBe("true");
      expect(screen.queryByText(REMOVE_FAILED)).toBeNull();
      act(() => own.resolve());
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(tile()).not.toBeNull();
      });
    },
  );

  it("changes nothing and throws nothing once the editor has closed", async () => {
    const { gate, server, view } = await heldDisconnect({
      onSlackAppDisconnect: () => ({ kind: "unavailable" }),
    });
    view.unmount();
    const before = server.requests.length;
    // The config ignores unhandled rejections, so this case listens for them.
    const thrown: unknown[] = [];
    const keep = (reason: unknown): void => {
      thrown.push(reason);
    };
    process.on("unhandledRejection", keep);
    onTestFinished(() => {
      process.off("unhandledRejection", keep);
    });

    await act(async () => {
      gate.resolve();
      await vi.waitFor(() => {
        expect(view.queryClient.isMutating()).toBe(0);
      });
      // Node reports a rejection once the microtasks have drained.
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(thrown).toEqual([]);

    expect(document.body.textContent).toBe("");
    expect(server.requests.length).toBe(before);
  });
});

describe("a Slack app being made, out of sight", () => {
  const creating = (): Server =>
    createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "creating", installKey: INSTALL_KEY },
    });

  function show(state: DocumentVisibilityState): void {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
  }

  it("is not read once the editor has closed", async () => {
    vi.useFakeTimers();
    const server = creating();
    const view = mount(server, EDITABLE);
    await advance(10);
    await advance(3_000);
    const before = reads(server);
    expect(before).toBeGreaterThan(1);

    view.unmount();
    await advance(60_000);

    expect(reads(server)).toBe(before);
  });

  it("is not read in a hidden window, and is read again once it shows", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.restoreAllMocks();
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    const server = creating();
    mount(server, EDITABLE);
    await advance(10);

    show("hidden");
    const before = reads(server);
    await advance(60_000);
    expect(reads(server)).toBe(before);

    show("visible");
    await advance(10);
    const shown = reads(server);
    await advance(3_000);
    expect(reads(server)).toBe(shown + 1);
  });
});

describe("the Slack row by keyboard", () => {
  /** Tabs forward until `target` holds focus, once round the page at most. */
  async function tabTo(user: UserEvent, target: HTMLElement): Promise<void> {
    const stops = document.querySelectorAll("button, input, a, [tabindex]");
    for (const _stop of stops) {
      if (document.activeElement === target) return;
      await user.tab();
    }
    expect(document.activeElement).toBe(target);
  }

  it("adds, copies the name, and asks before removing", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      onSlackAppConnect: () => CONNECTED,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await tabTo(user, await findTile());

    await user.keyboard(" ");
    await inSlack();
    expect(document.activeElement).not.toBe(document.body);
    expect(
      document.activeElement?.closest('[data-service="slack"]'),
    ).not.toBeNull();

    await tabTo(user, buttonNamed("More for Slack"));
    await user.keyboard("{Enter}");
    await screen.findByRole("menuitem", { name: "Copy @Triage Bot" });
    await user.keyboard("{Enter}");
    await waitFor(async () => {
      expect(await navigator.clipboard.readText()).toBe("@Triage Bot");
    });

    await tabTo(user, buttonNamed("More for Slack"));
    await user.keyboard("{Enter}{ArrowDown}{Enter}");
    await screen.findByRole("dialog", {
      name: "Remove @Triage Bot from Slack?",
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(buttonNamed("More for Slack"));
    });
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);

    await user.keyboard("{Enter}{ArrowDown}{Enter}");
    const asked = await screen.findByRole("dialog", {
      name: "Remove @Triage Bot from Slack?",
    });
    await tabTo(user, within(asked).getByRole("button", { name: "Remove" }));
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(tile()).not.toBeNull();
    });
    expect(document.activeElement).toBe(tile());
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
  });

  it("moves focus to Add after Cancel when another service stays in the list", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK, TELEGRAM],
      slackApp: { state: "waiting", installKey: INSTALL_KEY },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await tabTo(user, await screen.findByRole("button", { name: "Cancel" }));

    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    });
    expect(document.activeElement).toBe(buttonNamed("Add"));
  });
});
