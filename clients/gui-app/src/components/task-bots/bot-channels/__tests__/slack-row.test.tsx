import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  SlackAppRefusal,
  SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import * as returnBroker from "@/components/settings/environment/connector-return-broker";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  NOT_CONNECTED_SLACK,
  UNCONNECTED_GITHUB,
  addTile,
  buttonNamed,
  buttonOf,
  chatMention,
  createServer,
  isChecked,
  mount,
  opsOf,
  sectionLoaded,
  slackService,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import { setupBotChannelsHooks } from "./bot-channels-support";
import { slackPage } from "./slack-page-mock";

setupBotChannelsHooks();

const BOT_B = { ...BOT, botChatId: "chat-2" };
const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
const OPEN_URL = "https://slack.com/app_redirect?app=A1&team=T1";
const INSTALL_URL = "https://slack.com/oauth/v2/authorize?client_id=1";

const CONNECT_FAILED = "Couldn't connect.";
const CANCEL_FAILED = "Couldn't cancel. Try again.";
const REMOVE_FAILED = "Couldn't remove it. Try again.";
const TURNED_DOWN = "A Slack admin turned this down.";
const NONE: SlackAppState = { state: "none", refusal: null };
const SIGN_IN: SlackAppState = { state: "sign_in" };
const CONNECTED: SlackAppState = {
  state: "connected",
  installKey: INSTALL_KEY,
  name: "Triage Bot",
  openUrl: OPEN_URL,
};
const TELEGRAM: BotChannel = {
  provider: "telegram",
  state: "connected",
  installKey: "TG1",
  enabled: true,
  handle: "triage_bot",
};
const DISCONNECT = {
  op: "slack-app.disconnect",
  write: { ...BOT, installKey: INSTALL_KEY },
} as const;

const REFUSALS: ReadonlyArray<[SlackAppRefusal, string]> = [
  ["name_needs_latin", "Slack needs a name in Latin letters."],
  ["name_reserved", "Slack doesn't allow this name."],
  ["admin_denied", "A Slack admin turned this down."],
  ["app_limit", "This workspace has reached Slack's app limit."],
  ["guest", "A Slack guest can't do this."],
];

/** An answer to Connect that leaves what the server's reads say as it is. */
function connectAnswer(slackApp: SlackAppState): BotConnectorSettingsResult {
  return { kind: "ok", answer: { op: "slack-app.connect", slackApp } };
}

/**
 * Ends a trip to Slack's page that the row asked for: there, or with a Cancel
 * pressed in the app.
 */
function endTrip(
  index: number,
  end:
    | "connected"
    | "cancelled"
    | "failed"
    | "attempt_failed"
    | "cancelled here",
): void {
  const trip = slackPage.trips.at(index);
  if (trip === undefined) throw new Error(`no trip ${index}`);
  act(() =>
    end === "cancelled here"
      ? trip.onEnd("cancelled", true)
      : trip.onEnd(end, false),
  );
}

/** The tile that adds the bot to Slack; null while Slack has a row. */
function tile(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Add to Slack" });
}

function findTile(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Add to Slack" });
}

/** The row's "⋯", which only a bot in Slack has. */
function more(): HTMLElement | null {
  return screen.queryByRole("button", { name: "More for Slack" });
}

async function inSlack(): Promise<void> {
  await screen.findByRole("button", { name: "More for Slack" });
}

async function askToRemove(user: UserEvent): Promise<HTMLElement> {
  await user.click(buttonNamed("More for Slack"));
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove from Slack" }),
  );
  return screen.findByRole("dialog", {
    name: "Remove @Triage Bot from Slack?",
  });
}

async function remove(user: UserEvent): Promise<void> {
  const asked = await askToRemove(user);
  await user.click(within(asked).getByRole("button", { name: "Remove" }));
}

/** Moves the fake clock, with the reads and writes it lets through. */
async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

function reads(server: Server): number {
  return opsOf(server, "slack-app.get").length;
}

/** Presses the tile under fake timers and waits for Connect to be sent. */
async function pressConnect(server: Server): Promise<void> {
  act(() => {
    fireEvent.click(buttonNamed("Add to Slack"));
  });
  // The picture step before the request is real async work, which the fake
  // clock does not drive.
  await act(async () => {
    await vi.waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
    });
  });
}

describe("a bot that answers in Slack with its handle", () => {
  it("keeps the Slack row and its handle", async () => {
    const server = createServer({
      slackApp: { state: "unavailable" },
      channels: [ENABLED_SLACK],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await user.click(buttonNamed("Slack"));

    const panel = await screen.findByRole("dialog", { name: "Slack" });
    expect(
      within(panel).getByRole("button", { name: "Edit handle" }).textContent,
    ).toBe("@triage-bot");
    expect(isChecked(screen.getByRole("switch", { name: "Slack" }))).toBe(true);
    expect(tile()).toBeNull();
  });
});

describe("adding a bot's own Slack app", () => {
  it("connects on one press, with no Save, and shows the app", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findTile());

    await inSlack();
    expect(screen.getByText("@Triage Bot")).not.toBeNull();
    expect(buttonNamed("Open in Slack")).not.toBeNull();
    expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
    expect(opsOf(server, "slack-app.connect")).toEqual([
      { op: "slack-app.connect", bot: BOT },
    ]);
    expect(opsOf(server, "channels.update")).toEqual([]);
  });

  it("sends one request for two presses in the same tick", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      slackAppConnectGate: gate.promise,
    });
    const view = mount(server, EDITABLE);
    const add = await findTile();

    act(() => {
      fireEvent.click(add);
      fireEvent.click(add);
    });
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect").length).toBeGreaterThan(0);
    });
    act(() => gate.resolve());

    await inSlack();
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
  });

  it.each(REFUSALS)(
    "says why the bot has no app after %s",
    async (refusal, line) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: { state: "none", refusal },
      });
      mount(server, EDITABLE);

      expect(await screen.findByText(line)).not.toBeNull();
      expect(more()).toBeNull();
      expect(tile()).toBeNull();
    },
  );
});

describe("a Connect that fails", () => {
  it.each<[string, SlackAppState, BotConnectorSettingsResult]>([
    ["with no answer", NONE, { kind: "unavailable" }],
    ["with no app and no reason", NONE, connectAnswer(NONE)],
    [
      "after an earlier refusal",
      { state: "none", refusal: "admin_denied" },
      { kind: "unavailable" },
    ],
  ])("says so %s, and the next press clears it", async (_n, before, result) => {
    let answer: SlackAppState | BotConnectorSettingsResult = result;
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: before,
      onSlackAppConnect: () => answer,
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);

    await user.click(
      before === NONE
        ? await findTile()
        : await screen.findByRole("button", { name: "Try again" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
      expect(view.queryClient.isMutating()).toBe(0);
    });

    expect(await screen.findByText(CONNECT_FAILED)).not.toBeNull();
    expect(more()).toBeNull();

    answer = CONNECTED;
    await user.click(buttonNamed("Try again"));
    await inSlack();
    expect(screen.queryByText(CONNECT_FAILED)).toBeNull();
  });

  it("ends it on the server too on Dismiss, which may go on with it", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServices: [slackService({})],
      onSlackAppConnect: () => ({ kind: "unavailable" }),
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(await findTile());
    await screen.findByText(CONNECT_FAILED);

    await user.click(buttonNamed("Dismiss"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([
      {
        op: "chat-services.update",
        write: { ...BOT, provider: "slack", action: "dismiss" },
      },
    ]);
  });

  it("says nothing when the app was made all the same", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      onSlackAppConnect: () => {
        server.state.slackApp = CONNECTED;
        return { kind: "unavailable" };
      },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findTile());

    await inSlack();
    expect(screen.queryByText(CONNECT_FAILED)).toBeNull();
  });
});

describe("a Connect that Slack refuses", () => {
  function refusingServer(
    refusal: SlackAppRefusal,
    init: Partial<Server["state"]>,
  ): Server {
    return createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      onSlackAppConnect: () => connectAnswer({ state: "none", refusal }),
      ...init,
    });
  }

  it.each(REFUSALS)(
    "says why after %s, though a later read gives no reason",
    async (refusal, line) => {
      vi.useFakeTimers();
      const held = Promise.withResolvers<void>();
      let readsAtAnswer = 0;
      const server = refusingServer(refusal, {
        onSlackAppConnect: () => {
          // One of the bot's other reads stays out, which keeps the press open.
          server.state.descriptorsGate = held.promise;
          readsAtAnswer = reads(server);
          return connectAnswer({ state: "none", refusal });
        },
      });
      const view = mount(server, EDITABLE);
      await advance(10);
      await pressConnect(server);

      await advance(3_100);
      expect(reads(server)).toBeGreaterThan(readsAtAnswer);
      expect(view.queryClient.isMutating()).toBe(1);
      act(() => held.resolve());
      await advance(10);

      expect(view.queryClient.isMutating()).toBe(0);
      expect(screen.getByText(line)).not.toBeNull();
      expect(more()).toBeNull();
    },
  );

  it("drops the reason on the next press, also once that press's app is removed", async () => {
    let answer: SlackAppState | BotConnectorSettingsResult = connectAnswer({
      state: "none",
      refusal: "admin_denied",
    });
    const server = refusingServer("admin_denied", {
      onSlackAppConnect: () => answer,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(await findTile());
    expect(await screen.findByText(TURNED_DOWN)).not.toBeNull();

    answer = CONNECTED;
    await user.click(buttonNamed("Try again"));
    await inSlack();
    expect(screen.queryByText(TURNED_DOWN)).toBeNull();

    await remove(user);
    expect(await findTile()).not.toBeNull();
    expect(screen.queryByText(TURNED_DOWN)).toBeNull();
  });

  it("drops the reason once the bot is renamed", async () => {
    const server = refusingServer("name_reserved", {});
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    const add = await findTile();
    const before = reads(server);
    await user.click(add);
    const line = "Slack doesn't allow this name.";
    expect(await screen.findByText(line)).not.toBeNull();

    view.rerender({ ...EDITABLE, botName: "Triage" }, server);

    expect(screen.queryByText(line)).toBeNull();
    expect(tile()).not.toBeNull();
    // No read has replaced Connect's answer: the rename alone dropped it.
    expect(reads(server)).toBe(before);
  });

  it("still says why to an editor closed while Connect ran and opened again", async () => {
    const gate = Promise.withResolvers<void>();
    const server = refusingServer("admin_denied", {
      slackAppConnectGate: gate.promise,
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await user.click(await findTile());
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
    });

    view.unmount();
    act(() => gate.resolve());
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    render(
      <HarnessTree
        queryClient={view.queryClient}
        server={server}
        options={EDITABLE}
        runnerHost={view.runnerHost}
      />,
    );

    expect(await screen.findByText(TURNED_DOWN)).not.toBeNull();
  });
});

describe("a Connect that needs Slack's own page", () => {
  /** A Connect that asks for Slack's page first, then answers `after`. */
  function pageFirst(channel: BotChannel, after: SlackAppState): Server {
    let answers = 0;
    return createServer({
      channels: [channel],
      slackApp: SIGN_IN,
      onSlackAppConnect: () => {
        answers += 1;
        return answers === 1 ? SIGN_IN : after;
      },
    });
  }

  async function addUntilTheTrip(server: Server) {
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await user.click(await findTile());
    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(1);
    });
    return view;
  }

  it("opens the page, waits for it, and connects once more on the return", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, CONNECTED);
    const view = await addUntilTheTrip(server);
    expect(screen.getByText("Waiting for Slack")).not.toBeNull();
    expect(opsOf(server, "slack-app.connect")).toHaveLength(1);

    endTrip(0, "connected");

    await inSlack();
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toHaveLength(2);
  });

  it("offers Slack again once the trip is cancelled, and the next press opens the page", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, SIGN_IN);
    await addUntilTheTrip(server);

    endTrip(0, "cancelled");
    const user = userEvent.setup();
    await user.click(await findTile());

    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(2);
    });
  });

  it("says Couldn't connect when the trip cannot start, and Try again opens the page", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, SIGN_IN);
    await addUntilTheTrip(server);

    endTrip(0, "failed");
    expect(await screen.findByText(CONNECT_FAILED)).not.toBeNull();
    const user = userEvent.setup();
    await user.click(buttonNamed("Try again"));

    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(2);
    });
  });

  it("keeps the row's buttons when Finish in Slack cannot start a trip", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      chatServices: [
        slackService({
          waiting: { for: "workspace", turnedDown: false },
          requestText: "Please approve",
        }),
      ],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(
      await screen.findByRole("button", { name: "Finish in Slack" }),
    );
    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(1);
    });

    endTrip(0, "failed");

    expect(
      await screen.findByText("Couldn't connect. Try again."),
    ).not.toBeNull();
    expect(buttonNamed("Finish in Slack")).not.toBeNull();
    expect(buttonNamed("Copy request")).not.toBeNull();

    await user.click(buttonNamed("Dismiss"));

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  function attemptView(
    state: ReturnView["state"],
    failure: ReturnView["failure"],
  ): ReturnView {
    return {
      github: false,
      key: "slack",
      name: "Slack",
      catalogueId: "slack",
      bots: [],
      phase: 1,
      state,
      busy: false,
      doing: null,
      failure,
      browserFailed: false,
      second: false,
      cancelling: false,
      exhausted: false,
      copyLimit: false,
      line: null,
      workspace: null,
      approvedPlace: null,
      askers: [],
      discordInstall: null,
      discord: null,
      teamsApproval: null,
    };
  }

  it("keeps the attempt open when Cancel fails, and ignores a late connected return", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, CONNECTED);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    const view = await addUntilTheTrip(server);
    const user = userEvent.setup();
    slackPage.onCancel = () => false;

    await user.click(buttonNamed("Cancel"));
    slackPage.attempt = attemptView({ kind: "cancel-retry" }, null);
    view.rerender(EDITABLE, server);

    expect(await screen.findByText("Couldn't cancel")).not.toBeNull();
    expect(buttonNamed("Cancel again")).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);

    slackPage.attempt = null;
    endTrip(0, "connected");

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
  });

  it("lets Try again recover when a joined attempt fails without telling the row", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, CONNECTED);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    const view = await addUntilTheTrip(server);
    const user = userEvent.setup();

    slackPage.attempt = attemptView(
      { kind: "failed" },
      { code: "connector_state_expired", reason: null, approvalUrl: null },
    );
    view.rerender(EDITABLE, server);

    expect(await screen.findByText(CONNECT_FAILED)).not.toBeNull();
    slackPage.attempt = null;
    await user.click(buttonNamed("Try again"));

    await inSlack();
    expect(opsOf(server, "slack-app.connect")).toHaveLength(2);
  });

  it("reads both again and calls no route when it is canceled on Slack's page", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, CONNECTED);
    await addUntilTheTrip(server);
    const before = server.requests.length;

    endTrip(0, "cancelled");

    await waitFor(() => {
      expect(
        server.requests
          .slice(before)
          .map((request) => request.op)
          .sort(),
      ).toEqual(["chat-services.list", "slack-app.get"]);
    });
    expect(await findTile()).not.toBeNull();
  });

  it("opens today's Slack panel when the bot turns out to answer with its handle", async () => {
    const server = pageFirst(DISABLED_SLACK, { state: "unavailable" });
    await addUntilTheTrip(server);

    endTrip(0, "connected");

    const panel = await screen.findByRole("dialog", { name: "Slack" });
    expect(
      within(panel).getByRole("button", { name: "Edit handle" }),
    ).not.toBeNull();
    expect(isChecked(screen.getByRole("switch", { name: "Slack" }))).toBe(
      false,
    );
  });

  it("does not open the page a second time when the server asks for it again", async () => {
    const server = pageFirst(NOT_CONNECTED_SLACK, SIGN_IN);
    const view = await addUntilTheTrip(server);

    endTrip(0, "connected");

    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(2);
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(await screen.findByText(CONNECT_FAILED)).not.toBeNull();
    expect(slackPage.trips).toHaveLength(1);
  });

  const WORKSPACE_WAIT = slackService({
    waiting: { for: "workspace", turnedDown: false },
    requestText: "Please approve",
  });

  const DISMISS = {
    op: "chat-services.update",
    write: { ...BOT, provider: "slack", action: "dismiss" },
  } as const;

  /** Connect begins a wait, which the server holds until it is dismissed. */
  function waitingServer(chatServices: readonly ChatService[]): Server {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      slackApp: SIGN_IN,
      chatServices,
      onSlackAppConnect: () => {
        server.state.chatServices = [WORKSPACE_WAIT];
        return SIGN_IN;
      },
      onChatServiceUpdate: (write) => {
        if (write.action === "dismiss") {
          server.state.chatServices = [slackService({})];
        }
        return null;
      },
    });
    return server;
  }

  it.each<[string, (server: Server) => void, Array<typeof DISMISS>]>([
    ["ends the trip and the wait on Cancel", () => undefined, [DISMISS]],
    [
      "ends the wait once when the canceled trip tells the row",
      () => endTrip(0, "cancelled"),
      [DISMISS],
    ],
    [
      "dismisses nothing when the server has ended the wait itself",
      (server) => {
        server.state.chatServices = [slackService({})];
      },
      [],
    ],
  ])("%s", async (_title, whileCanceling, updates) => {
    const server = waitingServer([slackService({})]);
    const view = await addUntilTheTrip(server);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    slackPage.onCancel = () => {
      slackPage.attempt = null;
      whileCanceling(server);
      return true;
    };
    const user = userEvent.setup();

    await user.click(buttonNamed("Cancel"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual(updates);
    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });

  it.each(["partial", "whole"])(
    "keeps the admin wait when Cancel gets a %s status failure",
    async (failure) => {
      const server = waitingServer([slackService({})]);
      const view = await addUntilTheTrip(server);
      slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
      view.rerender(EDITABLE, server);
      slackPage.onCancel = () => {
        slackPage.attempt = null;
        if (failure === "whole")
          server.state.chatServicesFailure = { kind: "unavailable" };
        else {
          server.state.chatServices = [];
          server.state.chatServicesFailed = ["slack"];
        }
        return true;
      };

      await userEvent.setup().click(buttonNamed("Cancel"));

      await screen.findByText("Couldn't load Slack.");
      expect(opsOf(server, "chat-services.update")).toEqual([]);
      expect(tile()).toBeNull();
    },
  );

  it("ends the wait that Add began when Slack's page cancels the trip", async () => {
    const server = waitingServer([slackService({})]);
    await addUntilTheTrip(server);

    endTrip(0, "cancelled");

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([DISMISS]);
  });

  it("keeps the wait when another row canceled the trip", async () => {
    const server = waitingServer([slackService({})]);
    const view = await addUntilTheTrip(server);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);

    endTrip(0, "cancelled here");
    slackPage.attempt = null;
    view.rerender(EDITABLE, server);

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  /** A Finish in Slack trip that is open, with the person on Slack's page. */
  async function finishUntilTheTrip(server: Server) {
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await user.click(
      await screen.findByRole("button", { name: "Finish in Slack" }),
    );
    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(1);
    });
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    expect(screen.getByText("Waiting for Slack")).not.toBeNull();
    return user;
  }

  it("ends only the Finish in Slack trip before the person is back", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    const user = await finishUntilTheTrip(server);

    await user.click(buttonNamed("Cancel"));

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(buttonNamed("Finish in Slack")).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  it("ends the wait with the Finish in Slack trip once the person is back", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    const user = await finishUntilTheTrip(server);
    act(() => {
      fireEvent.focus(window);
    });
    await screen.findByText("Waiting for approval");

    await user.click(buttonNamed("Cancel"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([DISMISS]);
  });

  it("keeps the admins' wait when Finish in Slack joined the trip that Slack's page then cancels", async () => {
    const server = waitingServer([slackService({})]);
    const view = await addUntilTheTrip(server);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    act(() => {
      fireEvent.focus(window);
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Finish in Slack" }),
    );
    expect(slackPage.trips).toHaveLength(2);

    slackPage.attempt = null;
    endTrip(0, "cancelled");
    endTrip(1, "cancelled");

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    });
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  /** A Finish in Slack whose attempt failed. */
  async function failedFinish(server: Server, code: string) {
    const spy = vi
      .spyOn(returnBroker, "dismissFailedReturn")
      .mockImplementation(() => {
        slackPage.attempt = null;
      });
    onTestFinished(() => spy.mockRestore());
    const user = await finishUntilTheTrip(server);
    slackPage.attempt = attemptView(
      { kind: "failed" },
      { code, reason: null, approvalUrl: null },
    );
    endTrip(0, "attempt_failed");
    return user;
  }

  it("takes only a failed Finish in Slack off the row on ✕", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    const user = await failedFinish(server, "connector_provider_refused");
    expect(await screen.findByText(CONNECT_FAILED)).not.toBeNull();

    await user.click(buttonNamed("Dismiss"));

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(buttonNamed("Finish in Slack")).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  it("ends the wait on the first ✕ once Slack's request page ran out", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    const user = await failedFinish(server, "connector_state_expired");
    expect(await screen.findByText("Waiting for approval")).not.toBeNull();

    await user.click(buttonNamed("Cancel"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([DISMISS]);
  });

  it("starts Finish in Slack again on Try again", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    const user = await failedFinish(server, "connector_provider_refused");

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(2);
    });
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
  });

  it("neither shows nor cancels another bot's trip", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    slackPage.own = false;
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    const onCancel = vi.fn(() => true);
    slackPage.onCancel = onCancel;
    const user = userEvent.setup();
    mount(server, EDITABLE);

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Having trouble?" }),
    ).toBeNull();
    await user.click(buttonNamed("Cancel"));

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([DISMISS]);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it.each<[string, "cancelled" | "cancelled here", Array<typeof DISMISS>]>([
    ["on Slack's page", "cancelled", [DISMISS]],
    ["in the app", "cancelled here", []],
  ])(
    "settles an Add canceled %s after its row has closed",
    async (_title, end, updates) => {
      const server = waitingServer([slackService({})]);
      const view = await addUntilTheTrip(server);
      view.unmount();
      const before = server.requests.length;

      endTrip(0, end);

      await waitFor(() => {
        expect(view.queryClient.isFetching()).toBe(0);
        expect(view.queryClient.isMutating()).toBe(0);
        expect(opsOf(server, "chat-services.update")).toEqual(updates);
      });
      expect(server.requests.slice(before).map(({ op }) => op)).toContain(
        "chat-services.list",
      );
    },
  );

  it("ends the wait on Cancel again in a window opened during the trip", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    slackPage.attempt = attemptView({ kind: "cancel-retry" }, null);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    expect(slackPage.trips).toEqual([]);

    await user.click(
      await screen.findByRole("button", { name: "Cancel again" }),
    );

    expect(await findTile()).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([DISMISS]);
  });

  it("keeps the admins' wait on Cancel again where the first Cancel came before the person was back", async () => {
    const server = waitingServer([WORKSPACE_WAIT]);
    const user = await finishUntilTheTrip(server);
    slackPage.onCancel = () => {
      slackPage.attempt = attemptView({ kind: "cancel-retry" }, null);
      return false;
    };
    await user.click(buttonNamed("Cancel"));
    const again = await screen.findByRole("button", { name: "Cancel again" });
    act(() => {
      fireEvent.focus(window);
    });
    slackPage.onCancel = () => {
      slackPage.attempt = null;
      return true;
    };

    await user.click(again);

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(opsOf(server, "chat-services.update")).toEqual([]);
  });

  it("keeps an open Having trouble? menu open as the person comes back", async () => {
    const server = waitingServer([slackService({})]);
    const view = await addUntilTheTrip(server);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    const user = userEvent.setup();
    await user.click(buttonNamed("Having trouble?"));
    const menu = await screen.findByRole("menu");

    act(() => {
      fireEvent.focus(window);
    });

    expect(await screen.findByText("Waiting for approval")).not.toBeNull();
    expect(screen.getByRole("menu")).toBe(menu);
  });

  it.each<[string, (runnerHost: MockRunnerHost) => void]>([
    [
      "the window takes focus",
      () => {
        fireEvent.focus(window);
      },
    ],
    [
      "a woken computer is unlocked",
      (runnerHost) => {
        runnerHost.emitSystemResumed({
          backgroundedForMs: null,
          screenLocked: false,
        });
      },
    ],
  ])(
    "says Waiting for approval once %s, and still goes on when the trip works",
    async (_title, comeBack) => {
      let answers = 0;
      const server = createServer({
        channels: [NOT_CONNECTED_SLACK],
        slackApp: SIGN_IN,
        onSlackAppConnect: () => {
          answers += 1;
          if (answers > 1) return CONNECTED;
          server.state.chatServices = [WORKSPACE_WAIT];
          return SIGN_IN;
        },
      });
      const view = await addUntilTheTrip(server);
      slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
      view.rerender(EDITABLE, server);

      expect(screen.getByText("Waiting for Slack")).not.toBeNull();
      expect(buttonNamed("Having trouble?")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();

      act(() => comeBack(view.runnerHost));

      expect(await screen.findByText("Waiting for approval")).not.toBeNull();
      expect(buttonNamed("Copy request")).not.toBeNull();
      expect(buttonNamed("Finish in Slack")).not.toBeNull();
      expect(buttonNamed("Having trouble?")).not.toBeNull();
      expect(more()).not.toBeNull();
      expect(buttonNamed("Cancel")).not.toBeNull();

      slackPage.attempt = null;
      server.state.chatServices = [slackService({})];
      endTrip(0, "connected");

      await inSlack();
      expect(opsOf(server, "slack-app.connect")).toHaveLength(2);
    },
  );

  it.each([
    ["opens the same trip's page again", false, "openAgain"],
    ["restarts the trip once its link can't be reused", true, "restart"],
  ] as const)("Finish in Slack %s", async (_title, copyLimit, way) => {
    const ways = { openAgain: vi.fn(), restart: vi.fn() };
    const actions = returnBroker.returnActions;
    const spy = vi
      .spyOn(returnBroker, "returnActions")
      .mockImplementation((view) => ({ ...actions(view), ...ways }));
    onTestFinished(() => spy.mockRestore());
    slackPage.attempt = {
      ...attemptView({ kind: "waiting", copied: false }, null),
      copyLimit,
    };
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      slackApp: SIGN_IN,
      chatServices: [WORKSPACE_WAIT],
      onSlackAppConnect: () => SIGN_IN,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(
      await screen.findByRole("button", { name: "Finish in Slack" }),
    );

    expect(await screen.findByText("Waiting for Slack")).not.toBeNull();
    expect(slackPage.trips).toHaveLength(1);
    expect(ways[way]).toHaveBeenCalledOnce();
  });
});

describe("a bot renamed while it is in Slack", () => {
  const renamedOptions = { ...EDITABLE, botName: "Release Bot" };

  beforeEach(() => {
    useBotRenameStore.setState({ renames: new Map() });
    vi.useFakeTimers();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
      const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    await userEvent.setup().click(buttonNamed("Retry"));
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
    const user = userEvent.setup();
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
    await userEvent.setup().click(buttonNamed("Retry"));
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
    await userEvent.setup().click(buttonNamed("Retry"));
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
          : await addTile(userEvent.setup(), "Telegram");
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
      const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
