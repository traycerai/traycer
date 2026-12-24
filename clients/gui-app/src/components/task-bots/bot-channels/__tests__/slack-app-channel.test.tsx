import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  SlackAppRefusal,
  SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  NOT_CONNECTED_SLACK,
  buttonNamed,
  buttonOf,
  createServer,
  isChecked,
  mount,
  opsOf,
  sectionLoaded,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

const BOT_B = { ...BOT, botChatId: "chat-2" };
const INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
const OPEN_URL = "https://slack.com/app_redirect?app=A1&team=T1";
const INSTALL_URL = "https://slack.com/oauth/v2/authorize?client_id=1";

const CONNECT_FAILED = "Couldn't connect. Try again.";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";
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

type Trip = Parameters<NonNullable<HarnessOptions["onConnect"]>>;

/** The dialog's Connect seam, held open: the test returns from Slack's page. */
function slackPage(): {
  readonly trips: Trip[];
  readonly options: HarnessOptions;
  /** The person comes back with Slack connected. */
  readonly signedIn: (trip: number) => void;
  /** The person leaves Slack's page without finishing. */
  readonly cancel: (trip: number) => void;
} {
  const trips: Trip[] = [];
  const tripAt = (index: number): Trip => {
    const trip = trips.at(index);
    if (trip === undefined) throw new Error(`no trip ${index}`);
    return trip;
  };
  return {
    trips,
    options: {
      ...EDITABLE,
      onConnect: (...trip) => {
        trips.push(trip);
      },
    },
    signedIn: (index) => {
      act(() => tripAt(index)[1]());
    },
    cancel: (index) => {
      const options = tripAt(index)[2];
      if (options === undefined) throw new Error("no way to cancel");
      act(() => options.onCancel());
    },
  };
}

const ANY_FUNCTION: unknown = expect.any(Function);
const SLACK_TRIP = [
  "slack",
  ANY_FUNCTION,
  { reconnect: true, onCancel: ANY_FUNCTION },
];

function slackSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Slack" });
}

function findSlackSwitch(): Promise<HTMLElement> {
  return screen.findByRole("switch", { name: "Slack" });
}

async function slackSwitchOn(): Promise<void> {
  await waitFor(() => {
    expect(isChecked(slackSwitch())).toBe(true);
  });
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

/** Presses the switch under fake timers and waits for Connect to be sent. */
async function pressConnect(server: Server): Promise<void> {
  act(() => {
    fireEvent.click(slackSwitch());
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
    expect(isChecked(slackSwitch())).toBe(true);
  });
});

describe("turning a bot's own Slack app on", () => {
  it("connects on one press, with no Save, and shows the app", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const toggle = await findSlackSwitch();
    expect(isChecked(toggle)).toBe(false);

    await user.click(toggle);

    await slackSwitchOn();
    expect(screen.getByText("@Triage Bot")).not.toBeNull();
    expect(buttonNamed("Open in Slack")).not.toBeNull();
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
    const toggle = await findSlackSwitch();

    act(() => {
      fireEvent.click(toggle);
      fireEvent.click(toggle);
    });
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect").length).toBeGreaterThan(0);
    });
    act(() => gate.resolve());

    await slackSwitchOn();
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

      const toggle = await findSlackSwitch();

      expect(isChecked(toggle)).toBe(false);
      expect(screen.getByRole("alert").textContent).toBe(line);
    },
  );
});

describe("a Connect that fails", () => {
  it.each<[string, SlackAppState, BotConnectorSettingsResult]>([
    ["with no answer", NONE, { kind: "unavailable" }],
    [
      "after an earlier refusal",
      { state: "none", refusal: "admin_denied" },
      { kind: "unavailable" },
    ],
    ["with no app and no reason", NONE, connectAnswer(NONE)],
  ])("says so %s, and the next press clears it", async (_n, before, result) => {
    let answer: SlackAppState | BotConnectorSettingsResult = result;
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: before,
      onSlackAppConnect: () => answer,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findSlackSwitch());

    expect(await screen.findByText(CONNECT_FAILED)).not.toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(isChecked(slackSwitch())).toBe(false);

    answer = CONNECTED;
    await user.click(slackSwitch());
    await slackSwitchOn();
    expect(screen.queryByRole("alert")).toBeNull();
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

    await user.click(await findSlackSwitch());

    await slackSwitchOn();
    expect(screen.queryByRole("alert")).toBeNull();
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
          server.state.audienceGates.push(held.promise);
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
      expect(screen.getByRole("alert").textContent).toBe(line);
      expect(isChecked(slackSwitch())).toBe(false);
    },
  );

  it("drops the reason on the next press, also once that press's app is disconnected", async () => {
    let answer: SlackAppState | BotConnectorSettingsResult = connectAnswer({
      state: "none",
      refusal: "app_limit",
    });
    const server = refusingServer("app_limit", {
      onSlackAppConnect: () => answer,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(await findSlackSwitch());
    expect(await screen.findByRole("alert")).not.toBeNull();

    answer = CONNECTED;
    await user.click(slackSwitch());
    await slackSwitchOn();
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(slackSwitch());
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(isChecked(slackSwitch())).toBe(false);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops the reason once the bot is renamed", async () => {
    const server = refusingServer("name_reserved", {});
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    const toggle = await findSlackSwitch();
    const before = reads(server);
    await user.click(toggle);
    expect(await screen.findByRole("alert")).not.toBeNull();

    view.rerender({ ...EDITABLE, botName: "Triage" }, server);

    expect(screen.queryByRole("alert")).toBeNull();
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
    await user.click(await findSlackSwitch());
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

    expect((await screen.findByRole("alert")).textContent).toBe(
      "A Slack admin turned this down.",
    );
  });
});

describe("a Connect that needs Slack's own page first", () => {
  it("opens the page without sending, and connects once on the return", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      slackApp: SIGN_IN,
    });
    const page = slackPage();
    const user = userEvent.setup();
    const view = mount(server, page.options);

    await user.click(await findSlackSwitch());
    expect(page.trips).toEqual([SLACK_TRIP]);
    expect(opsOf(server, "slack-app.connect")).toEqual([]);

    page.signedIn(0);

    await slackSwitchOn();
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
  });

  it("stays off when the page is left, and opens it again on the next press", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      slackApp: SIGN_IN,
    });
    const page = slackPage();
    const user = userEvent.setup();
    const view = mount(server, page.options);
    await user.click(await findSlackSwitch());

    page.cancel(0);
    expect(isChecked(slackSwitch())).toBe(false);
    await user.click(slackSwitch());

    expect(page.trips).toEqual([SLACK_TRIP, SLACK_TRIP]);
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
  });

  it("opens today's Slack panel when the bot turns out to answer with its handle", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: SIGN_IN,
      onSlackAppConnect: () => ({ state: "unavailable" }),
    });
    const page = slackPage();
    const user = userEvent.setup();
    mount(server, page.options);
    await user.click(await findSlackSwitch());

    page.signedIn(0);

    const panel = await screen.findByRole("dialog", { name: "Slack" });
    expect(
      within(panel).getByRole("button", { name: "Edit handle" }),
    ).not.toBeNull();
    expect(isChecked(slackSwitch())).toBe(false);
  });

  it("does not open the page a second time when the server asks for it again", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      slackApp: SIGN_IN,
      onSlackAppConnect: () => SIGN_IN,
    });
    const page = slackPage();
    const user = userEvent.setup();
    const view = mount(server, page.options);
    await user.click(await findSlackSwitch());

    page.signedIn(0);
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
      expect(view.queryClient.isMutating()).toBe(0);
    });

    expect((await screen.findByRole("alert")).textContent).toBe(CONNECT_FAILED);
    expect(isChecked(slackSwitch())).toBe(false);
    expect(page.trips).toHaveLength(1);
  });

  it("opens the page when a Connect finds Slack has to be passed again", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      onSlackAppConnect: () => SIGN_IN,
    });
    const page = slackPage();
    const user = userEvent.setup();
    mount(server, page.options);

    await user.click(await findSlackSwitch());

    await waitFor(() => {
      expect(page.trips).toEqual([SLACK_TRIP]);
    });
    expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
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
    expect(buttonNamed("Cancel").disabled).toBe(false);
    expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
    const before = reads(server);

    await advance(2_900);
    expect(reads(server)).toBe(before);
    await advance(200);
    expect(reads(server)).toBe(before + 1);

    server.state.slackApp = CONNECTED;
    await advance(3_000);
    expect(isChecked(slackSwitch())).toBe(true);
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
      expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
      expect(buttonNamed("Cancel").disabled).toBe(true);

      server.state.slackApp = { state: "creating", installKey: INSTALL_KEY };
      await advance(3_000);
      expect(buttonNamed("Cancel").disabled).toBe(false);
      act(() => {
        fireEvent.click(buttonNamed("Cancel"));
      });
      await advance(10);
      expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
      expect(isChecked(slackSwitch())).toBe(false);

      act(() => gate.resolve());
      await advance(10);

      expect(view.queryClient.isMutating()).toBe(0);
      expect(isChecked(slackSwitch())).toBe(false);
      expect(screen.queryByText("@Triage Bot")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("does not bring the app back once the editor was left and the app disconnected", async () => {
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
      fireEvent.click(slackSwitch());
    });
    await advance(10);
    act(() => {
      fireEvent.click(buttonNamed("Disconnect"));
    });
    await advance(10);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
    expect(isChecked(slackSwitch())).toBe(false);

    act(() => gate.resolve());
    await advance(10);

    expect(view.queryClient.isMutating()).toBe(0);
    expect(isChecked(slackSwitch())).toBe(false);
  });

  it("waits for Slack's admins: read again on focus and after 15 minutes, and ends on Cancel", async () => {
    vi.useFakeTimers();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "waiting", installKey: INSTALL_KEY },
    });
    mount(server, EDITABLE);
    await advance(10);
    expect(screen.getByText("Waiting for approval in Slack")).not.toBeNull();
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
    expect(isChecked(slackSwitch())).toBe(false);
  });

  it("offers Slack's install page, reads again on focus, and ends on Cancel", async () => {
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
      fireEvent.click(buttonNamed("Cancel"));
    });
    await advance(10);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
    expect(isChecked(slackSwitch())).toBe(false);
  });
});

describe("a Cancel that fails", () => {
  it.each<SlackAppState>([
    { state: "creating", installKey: INSTALL_KEY },
    { state: "waiting", installKey: INSTALL_KEY },
    { state: "install", installKey: INSTALL_KEY, url: INSTALL_URL },
  ])("says so while $state, and the next press cancels", async (slackApp) => {
    vi.useFakeTimers();
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp,
      onSlackAppDisconnect: () => ({ kind: "unavailable" }),
    });
    mount(server, EDITABLE);
    await advance(10);

    act(() => {
      fireEvent.click(buttonNamed("Cancel"));
    });
    // Past the next read of an app still being made, which changes nothing.
    await advance(3_100);

    expect(screen.getByRole("alert").textContent).toBe(DISCONNECT_FAILED);
    expect(buttonNamed("Cancel").disabled).toBe(false);

    server.state.onSlackAppDisconnect = null;
    act(() => {
      fireEvent.click(buttonNamed("Cancel"));
    });
    await advance(10);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(isChecked(slackSwitch())).toBe(false);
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

  it("shows the name to copy and the way to Slack, and no handle row", async () => {
    const server = connectedServer({});
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await slackSwitchOn();
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();

    await user.click(buttonNamed("Copy"));
    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe("@Triage Bot");

    await user.click(buttonNamed("Open in Slack"));
    await waitFor(() => {
      expect(view.runnerHost.openedExternalLinks).toEqual([OPEN_URL]);
    });
  });

  it("asks before disconnecting, keeps the app on a no, and disconnects on a yes", async () => {
    const server = connectedServer({});
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await slackSwitchOn();

    await user.click(slackSwitch());
    const asked = await screen.findByRole("dialog", {
      name: "Disconnect Slack?",
    });
    expect(
      within(asked).getByText("This removes @Triage Bot from Slack."),
    ).not.toBeNull();
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(isChecked(slackSwitch())).toBe(true);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);

    await user.click(slackSwitch());
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(isChecked(slackSwitch())).toBe(false);
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
  });

  it("stays on and says so when the disconnect fails", async () => {
    const server = connectedServer({
      onSlackAppDisconnect: () => ({ kind: "unavailable" }),
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await slackSwitchOn();
    await user.click(slackSwitch());

    await user.click(await screen.findByRole("button", { name: "Disconnect" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      DISCONNECT_FAILED,
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(isChecked(slackSwitch())).toBe(true);
    expect(screen.getByText("@Triage Bot")).not.toBeNull();
    expect(opsOf(server, "slack-app.disconnect")).toHaveLength(1);
  });

  it("is left alone by a Save of another channel's edit, which still lands", async () => {
    const server = connectedServer({ channels: [ENABLED_SLACK, TELEGRAM] });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await slackSwitchOn();

    await user.click(buttonNamed("Telegram"));
    await user.click(
      await screen.findByRole("switch", { name: "Direct messages" }),
    );
    await user.click(buttonNamed("Close Telegram"));
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(
        screen.getByRole("status", { name: "Save result" }).textContent,
      ).toMatch(/:true$/);
    });
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { provider: "telegram", enabled: false } },
    ]);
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
    const page = slackPage();
    const user = userEvent.setup();
    const view = mount(server, page.options);
    await user.click(await findSlackSwitch());
    await waitFor(() => {
      expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
    });

    view.rerender({ ...page.options, bot: BOT_B }, server);
    const other = await findSlackSwitch();
    act(() => gate.resolve());
    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(page.trips).toEqual([]);
    expect(isChecked(other)).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();

    server.state.slackAppConnectGate = null;
    await user.click(other);

    await slackSwitchOn();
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
    expect(within(region).getByText("Couldn't load Channels.")).not.toBeNull();
    expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
    // Nor the handle row: this bot's own app has not been ruled out.
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();
    const failed = reads(server);

    await user.click(buttonNamed("Telegram"));
    expect(
      await screen.findByRole("switch", { name: "Direct messages" }),
    ).not.toBeNull();
    await user.click(buttonNamed("Close Telegram"));

    server.state.slackAppFailure = null;
    await user.click(buttonNamed("Retry"));

    expect(isChecked(await findSlackSwitch())).toBe(false);
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    expect(reads(server)).toBe(failed + 1);
  });

  it.each<[string, SlackAppState, () => HTMLElement]>([
    ["switch", NONE, () => screen.getByRole("switch", { name: "Slack" })],
    [
      "Cancel",
      { state: "waiting", installKey: INSTALL_KEY },
      () => screen.getByRole("button", { name: "Cancel" }),
    ],
  ])(
    "locks the %s for a person who can't edit",
    async (_name, slackApp, control) => {
      const server = createServer({ channels: [DISABLED_SLACK], slackApp });
      mount(server, { ...EDITABLE, canEdit: false });
      await sectionLoaded();

      expect(buttonOf(control()).disabled).toBe(true);
    },
  );
});

/** The braille frame every spinner holds once. */
const SPINNER_FRAME = "⠋";

describe("while the read of the Slack app is out", () => {
  const spinningRow = (region: HTMLElement): HTMLElement => {
    expect(within(region).getAllByText(SPINNER_FRAME)).toHaveLength(1);
    const row = within(region).getByText("Slack").parentElement;
    if (row === null) throw new Error("the Slack title has no row");
    return row;
  };

  it.each<[string, BotChannel, string, string]>([
    ["installed", TELEGRAM, "Telegram", "Direct messages"],
    [
      "not installed",
      { provider: "telegram", state: "not_connected" },
      "Connect Telegram",
      "Create bot",
    ],
  ])(
    "draws the rest with Telegram %s, and only the Slack row loads",
    async (_name, telegram, press, control) => {
      const gate = Promise.withResolvers<void>();
      const server = createServer({
        channels: [DISABLED_SLACK, telegram],
        slackApp: NONE,
        slackAppGetGate: gate.promise,
      });
      const user = userEvent.setup();
      mount(server, EDITABLE);
      const row = await screen.findByRole("button", { name: press });
      const region = screen.getByRole("region", { name: "Channels" });
      expect(reads(server)).toBe(1);
      expect(
        within(spinningRow(region)).getByText(SPINNER_FRAME),
      ).not.toBeNull();
      expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
      expect(buttonOf(row).disabled).toBe(false);
      await user.click(row);
      expect(await screen.findByText(control)).not.toBeNull();

      act(() => gate.resolve());
      expect(await findSlackSwitch()).not.toBeNull();
    },
  );
});

describe("one press at a time", () => {
  it.each<[string, SlackAppState, () => Promise<HTMLElement>]>([
    [
      "confirms of Disconnect",
      CONNECTED,
      async () => {
        fireEvent.click(slackSwitch());
        return screen.findByRole("button", { name: "Disconnect" });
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
      const view = mount(server, EDITABLE);
      await screen.findByText("channels loaded");
      const button = await find();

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
        expect(isChecked(slackSwitch())).toBe(false);
      });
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
    await user.click(await findSlackSwitch());
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });

    view.rerender({ ...options, canEdit: false }, server);
    act(() => gate.resolve());

    await waitFor(() => {
      expect(view.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
    expect(isChecked(slackSwitch())).toBe(false);
  });
});

describe("a Disconnect that answers late", () => {
  /** A connected bot whose Disconnect has been sent and is held. */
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
    await slackSwitchOn();
    await user.click(slackSwitch());
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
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
      await slackSwitchOn();
      // The second bot's own Disconnect is out while the first one answers.
      const own = Promise.withResolvers<void>();
      server.state.slackAppDisconnectGate = own.promise;
      await user.click(slackSwitch());
      const asked = await screen.findByRole("dialog", {
        name: "Disconnect Slack?",
      });
      const confirm = within(asked).getByRole("button", { name: "Disconnect" });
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
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => own.resolve());
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(isChecked(slackSwitch())).toBe(false);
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

  it("turns on, copies the name, and asks before turning off", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: NONE,
      onSlackAppConnect: () => CONNECTED,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await tabTo(user, await findSlackSwitch());

    await user.keyboard(" ");
    await slackSwitchOn();

    await tabTo(user, buttonNamed("Copy"));
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toBe("@Triage Bot");

    await tabTo(user, slackSwitch());
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "Disconnect Slack?" });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(slackSwitch());
    });
    expect(opsOf(server, "slack-app.disconnect")).toEqual([]);

    await user.keyboard("{Enter}");
    const asked = await screen.findByRole("dialog", {
      name: "Disconnect Slack?",
    });
    await tabTo(
      user,
      within(asked).getByRole("button", { name: "Disconnect" }),
    );
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(isChecked(slackSwitch())).toBe(false);
    });
    expect(opsOf(server, "slack-app.disconnect")).toEqual([DISCONNECT]);
  });
});
