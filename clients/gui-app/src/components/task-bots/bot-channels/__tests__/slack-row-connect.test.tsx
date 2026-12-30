import {
  setupUser,
  CONNECT_FAILED,
  TURNED_DOWN,
  NONE,
  SIGN_IN,
  CONNECTED,
  REFUSALS,
  connectAnswer,
  endTrip,
  tile,
  findTile,
  more,
  inSlack,
  remove,
  advance,
  reads,
  pressConnect,
} from "./slack-row-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { setWebApp } from "@/lib/mobile-app";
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
  buttonNamed,
  createServer,
  isChecked,
  mount,
  opsOf,
  sectionLoaded,
  slackService,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { slackPage } from "./slack-page-mock";

describe("a bot that answers in Slack with its handle", () => {
  it("keeps the Slack row and its handle", async () => {
    const server = createServer({
      slackApp: { state: "unavailable" },
      channels: [ENABLED_SLACK],
    });
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();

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
    const user = setupUser();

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

      await setupUser().click(buttonNamed("Cancel"));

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
    const user = setupUser();
    const view = mount(server, EDITABLE);
    await user.click(
      await screen.findByRole("button", { name: "Finish in Slack" }),
    );
    await waitFor(() => {
      expect(slackPage.trips).toHaveLength(1);
    });
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    expect(
      screen.getByText("Finish connecting in your browser"),
    ).not.toBeNull();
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
    const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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

  it("keeps Slack actions with the website code after returning to the tab", async () => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    const server = waitingServer([slackService({})]);
    const view = await addUntilTheTrip(server);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    const input = screen.getByRole("textbox", { name: "Return code" });
    fireEvent.focus(window);

    await screen.findByText("Waiting for approval");
    expect(screen.getByRole("textbox", { name: "Return code" })).toBe(input);
    expect(buttonNamed("Having trouble?").disabled).toBe(false);
    expect(buttonNamed("Finish in Slack").disabled).toBe(false);
    expect(buttonNamed("Cancel").disabled).toBe(false);
  });

  it("keeps an open Having trouble? menu open as the person comes back", async () => {
    const server = waitingServer([slackService({})]);
    const view = await addUntilTheTrip(server);
    slackPage.attempt = attemptView({ kind: "waiting", copied: false }, null);
    view.rerender(EDITABLE, server);
    const user = setupUser();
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

      expect(
        screen.getByText("Finish connecting in your browser"),
      ).not.toBeNull();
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
    const user = setupUser();
    mount(server, EDITABLE);

    await user.click(
      await screen.findByRole("button", { name: "Finish in Slack" }),
    );

    expect(
      await screen.findByText("Finish connecting in your browser"),
    ).not.toBeNull();
    expect(slackPage.trips).toHaveLength(1);
    expect(ways[way]).toHaveBeenCalledOnce();
  });
});
