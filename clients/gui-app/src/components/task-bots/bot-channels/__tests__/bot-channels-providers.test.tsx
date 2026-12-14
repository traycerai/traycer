import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";

const EMPTY_HINT = "Enter a handle like triage-bot.";
const RULES_HINT =
  "Start with a letter or number. Use only letters, numbers, dots, underscores and hyphens.";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  DISABLED_SLACK,
  ENABLED_SLACK,
  NOT_CONNECTED_SLACK,
  binding,
  createServer,
  opsOf,
  mount,
  EDITABLE,
  sectionLoaded,
  buttonNamed,
  handleInput,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";

const navigateMock = vi.hoisted(() => vi.fn());
const BOT_B = { ...BOT, botChatId: "chat-2" };
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string): void => {
    navigateMock(section);
  },
}));

beforeEach(() => {
  navigateMock.mockReset();
});

setupBotChannelsHooks();

describe("Channels section visibility", () => {
  it("draws nothing, and asks for nothing else, when Slack is not offered", async () => {
    const server = createServer({ channels: [] });
    mount(server, EDITABLE);

    await screen.findByText("channels loaded");

    expect(screen.queryByRole("region")).toBeNull();
    expect(server.requests.map((request) => request.op)).toEqual([
      "channels.list",
    ]);
  });

  it("draws nothing for a bot the person may not see", async () => {
    const server = createServer({ channelsFailure: { kind: "forbidden" } });
    mount(server, EDITABLE);

    await screen.findByText("channels failed");

    expect(screen.queryByRole("region")).toBeNull();
  });

  it("says an outage in words and reads again on Retry", async () => {
    const server = createServer({
      channelsFailure: { kind: "unavailable" },
      channels: [NOT_CONNECTED_SLACK],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("Couldn't load Channels.");
    expect(opsOf(server, "channels.list")).toHaveLength(3);
    server.state.channelsFailure = null;
    await user.click(buttonNamed("Retry"));

    await screen.findByText("Not connected");
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("points a bot whose environment has no Slack to the Connectors page", async () => {
    const server = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    expect(within(region).getByText("Slack")).not.toBeNull();
    expect(within(region).getByText("Not connected")).not.toBeNull();
    expect(
      within(region).getByText(
        "In Connectors, select Personal or this bot’s team. Set up Slack, then return here to connect the bot.",
      ),
    ).not.toBeNull();
    const setup = within(region).getByRole("button", {
      name: "Open Connectors to set up Slack",
    });
    expect(setup.textContent).toContain("Open Connectors");
    await user.click(setup);

    expect(navigateMock).toHaveBeenCalledWith("mcp-servers");
    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(opsOf(server, "options.list")).toHaveLength(0);
  });
});

describe("multiple channel providers", () => {
  it("shows one setup hint and names each disconnected service in server order", async () => {
    const server = createServer({
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "discord", state: "not_connected" },
        { provider: "telegram", state: "not_connected" },
        { provider: "teams", state: "not_connected" },
      ],
    });
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    const labels = within(region).getAllByText(/Slack|Discord|Telegram|Teams/);
    expect(labels.map((label) => label.lastChild?.textContent)).toEqual([
      "Slack",
      "Discord",
      "Telegram",
      "Teams",
    ]);
    expect(within(region).getAllByText("Not connected")).toHaveLength(4);
    expect(
      within(region).getAllByText(
        "In Connectors, select Personal or this bot’s team. Set up a service, then return here to connect the bot.",
      ),
    ).toHaveLength(1);
    for (const provider of ["Slack", "Discord", "Teams"]) {
      const button = within(region).getByRole("button", {
        name: `Open Connectors to set up ${provider}`,
      });
      expect(button.textContent).toContain("Open Connectors");
    }
    expect(
      within(region).getByRole("button", { name: "Connect Telegram" }),
    ).not.toBeNull();
  });

  it("gives every configured provider a distinct Connect name", async () => {
    const server = createServer({
      channels: [
        DISABLED_SLACK,
        {
          provider: "discord",
          state: "connected",
          installKey: "D1",
          enabled: false,
        },
        {
          provider: "telegram",
          state: "connected",
          installKey: "TG1",
          enabled: false,
          handle: "triage_bot",
        },
        {
          provider: "teams",
          state: "connected",
          installKey: "M1",
          enabled: false,
        },
      ],
    });
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    for (const provider of ["Slack", "Discord", "Telegram", "Teams"]) {
      const button = within(region).getByRole("button", {
        name: `Connect ${provider}`,
      });
      expect(button.textContent).toBe("Connect");
    }
  });

  it("claims Telegram, opens the returned link, and polls until the entry connects", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = createServer({
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "telegram", state: "not_connected" },
      ],
    });
    const user = userEvent.setup({
      advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
    });
    const view = mount(server, EDITABLE);
    await sectionLoaded();

    await user.click(buttonNamed("Connect Telegram"));
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).toEqual([
        server.state.claimUrl,
      ]),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await waitFor(() =>
      expect(opsOf(server, "channels.list").length).toBeGreaterThan(1),
    );
    expect(screen.getAllByText("Not connected")).toHaveLength(2);
    expect(opsOf(server, "channels.claim")).toEqual([
      { op: "channels.claim", bot: BOT },
    ]);

    server.state.channels = [
      NOT_CONNECTED_SLACK,
      {
        provider: "telegram",
        state: "connected",
        installKey: "TG1",
        enabled: true,
        handle: "triage_bot",
      },
    ];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await screen.findByText("@triage_bot");
    const count = opsOf(server, "channels.list").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(opsOf(server, "channels.list")).toHaveLength(count);
  });

  it("does not open a late claim link or refresh after the sign-in session changes", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      claimGate: gate.promise,
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "telegram", state: "not_connected" },
      ],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await sectionLoaded();
    await user.click(buttonNamed("Connect Telegram"));
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );

    signOut();
    signIn("user-2");
    await waitFor(() => expect(opsOf(server, "channels.list")).toHaveLength(2));
    const readsBeforeClaimAnswer = opsOf(server, "channels.list").length;
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

    expect(view.runnerHost.openedExternalLinks).toEqual([]);
    expect(opsOf(server, "channels.list")).toHaveLength(readsBeforeClaimAnswer);
  });

  it("does not open a late claim link or refresh after the settings dialog closes", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      claimGate: gate.promise,
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "telegram", state: "not_connected" },
      ],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await sectionLoaded();
    await user.click(buttonNamed("Connect Telegram"));
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );
    const readsBeforeClose = opsOf(server, "channels.list").length;

    view.unmount();
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

    expect(view.runnerHost.openedExternalLinks).toEqual([]);
    expect(opsOf(server, "channels.list")).toHaveLength(readsBeforeClose);
  });

  it("does not open a late claim link or refresh after the dialog changes bots", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      claimGate: gate.promise,
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "telegram", state: "not_connected" },
      ],
    });
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await sectionLoaded();
    await user.click(buttonNamed("Connect Telegram"));
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );

    view.rerender({ ...EDITABLE, bot: BOT_B }, server);
    await waitFor(() =>
      expect(
        opsOf(server, "channels.list").some(
          (request) =>
            request.op === "channels.list" &&
            request.bot.botChatId === BOT_B.botChatId,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    const readsBeforeClaimAnswer = opsOf(server, "channels.list").length;
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

    expect(view.runnerHost.openedExternalLinks).toEqual([]);
    expect(opsOf(server, "channels.list")).toHaveLength(readsBeforeClaimAnswer);
  });

  it("moves a Discord picker with the keyboard after its async options answer", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [
        {
          provider: "discord",
          state: "connected",
          installKey: "D1",
          enabled: false,
        },
      ],
      optionsGate: gate.promise,
      options: [
        { key: "channel:C1", label: "general" },
        { key: "channel:C2", label: "support" },
      ],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Connect Discord" }),
    );
    await waitFor(() => expect(opsOf(server, "options.list")).toHaveLength(1));
    gate.resolve();
    await screen.findByRole("option", { name: /general/ });

    const search = screen.getByRole("combobox", { name: "Channels" });
    expect(document.activeElement).toBe(search);
    await user.keyboard("{Home}{Enter}");
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toMatchObject([
      {
        op: "channels.update",
        write: { provider: "discord", scopeKey: "channel:C1" },
      },
    ]);
  });

  it("moves a Teams picker with the keyboard after its async team and channel answers", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [
        {
          provider: "teams",
          state: "connected",
          installKey: "M1",
          enabled: false,
        },
      ],
      optionsGate: gate.promise,
      optionsByCursor: {
        root: [{ key: "team:alpha", label: "Alpha" }],
        "team:alpha": [{ key: "channel:A1", label: "announcements" }],
      },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Connect Teams" }),
    );
    await waitFor(() => expect(opsOf(server, "options.list")).toHaveLength(1));
    gate.resolve();
    await screen.findByRole("option", { name: /announcements/ });

    const search = screen.getByRole("combobox", { name: "Channels" });
    expect(document.activeElement).toBe(search);
    await user.keyboard("{Home}{Enter}");
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toMatchObject([
      {
        op: "channels.update",
        write: {
          provider: "teams",
          teamKey: "team:alpha",
          scopeKey: "channel:A1",
        },
      },
    ]);
  });

  it("keeps a healthy Teams channel selectable when a sibling team read fails", async () => {
    const server = createServer({
      channels: [
        {
          provider: "teams",
          state: "connected",
          installKey: "M1",
          enabled: false,
        },
      ],
      optionsByCursor: {
        root: [
          { key: "team:alpha", label: "Alpha" },
          { key: "team:beta", label: "Beta" },
        ],
        "team:alpha": [{ key: "channel:A1", label: "announcements" }],
        "team:beta": [{ key: "channel:B1", label: "general" }],
      },
      optionsFailureByCursor: {
        "team:alpha": { kind: "not_connected" },
      },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Connect Teams" }),
    );
    await screen.findByRole("option", { name: /general/ });
    expect(screen.getByText("Couldn't load Channels.")).not.toBeNull();
    await user.click(screen.getByRole("option", { name: /general/ }));

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toMatchObject([
      {
        op: "channels.update",
        write: {
          provider: "teams",
          teamKey: "team:beta",
          scopeKey: "channel:B1",
        },
      },
    ]);
  });

  it("retries a failed Teams team read without dropping healthy options", async () => {
    const server = createServer({
      channels: [
        {
          provider: "teams",
          state: "connected",
          installKey: "M1",
          enabled: false,
        },
      ],
      optionsByCursor: {
        root: [
          { key: "team:alpha", label: "Alpha" },
          { key: "team:beta", label: "Beta" },
        ],
        "team:alpha": [{ key: "channel:A1", label: "announcements" }],
        "team:beta": [{ key: "channel:B1", label: "general" }],
      },
      optionsFailureByCursor: {
        "team:alpha": { kind: "not_connected" },
      },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Connect Teams" }),
    );
    await screen.findByRole("option", { name: /general/ });
    expect(screen.getByText("Couldn't load Channels.")).not.toBeNull();
    server.state.optionsFailureByCursor = null;
    await user.click(buttonNamed("Retry"));
    await screen.findByRole("option", { name: /announcements/ });
    expect(screen.getByRole("option", { name: /general/ })).not.toBeNull();
    expect(
      opsOf(server, "options.list").filter(
        (request) =>
          request.op === "options.list" &&
          request.query.cursor === "team:alpha",
      ),
    ).toHaveLength(2);
  });

  it("reads Teams choices by team cursor and connects the picked scope without replacing Slack", async () => {
    const slack = { ...ENABLED_SLACK };
    const teams = {
      provider: "teams",
      state: "connected",
      installKey: "M1",
      enabled: false,
    } as const;
    const server = createServer({
      channels: [slack, teams],
      optionsByCursor: {
        root: [
          { key: "team:alpha", label: "Alpha" },
          { key: "team:beta", label: "Beta" },
        ],
        "team:alpha": [{ key: "channel:A1", label: "announcements" }],
        "team:beta": [{ key: "channel:B1", label: "general" }],
      },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();

    await user.click(
      within(region).getByRole("button", { name: "Connect Teams" }),
    );
    await screen.findByRole("option", { name: /announcements/ });
    expect(screen.getByText("Alpha")).not.toBeNull();
    expect(screen.getByText("Beta")).not.toBeNull();
    const teamsOptions = opsOf(server, "options.list").filter(
      (request) =>
        request.op === "options.list" && request.query.provider === "teams",
    );
    expect(
      teamsOptions.map((request) =>
        request.op === "options.list" ? (request.query.cursor ?? null) : null,
      ),
    ).toEqual([null, "team:alpha", "team:beta"]);

    await user.click(screen.getByRole("option", { name: /general/ }));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "teams",
          installKey: "M1",
          enabled: true,
          teamKey: "team:beta",
          scopeKey: "channel:B1",
        },
      },
    ]);
    expect(server.state.channels).toEqual([slack, { ...teams, enabled: true }]);
    expect(handleInput().value).toBe("triage-bot");
    expect(within(region).getAllByText("Connected")).toHaveLength(2);
  });

  it("reads Discord as one flat channel list and writes only its scope key", async () => {
    const discord = {
      provider: "discord",
      state: "connected",
      installKey: "D1",
      enabled: false,
    } as const;
    const server = createServer({
      channels: [discord],
      options: [
        { key: "channel:C1", label: "general" },
        { key: "channel:C2", label: "support" },
      ],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();

    await user.click(
      within(region).getByRole("button", { name: "Connect Discord" }),
    );
    await user.click(await screen.findByRole("option", { name: /support/ }));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "options.list")).toEqual([
      {
        op: "options.list",
        query: {
          ...BOT,
          provider: "discord",
          installKey: "D1",
          scopeKind: "channel",
        },
      },
    ]);
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "discord",
          installKey: "D1",
          enabled: true,
          scopeKey: "channel:C2",
        },
      },
    ]);
  });

  it("shows Telegram's handle and disconnects using the minimal install write", async () => {
    const server = createServer({
      channels: [
        {
          provider: "telegram",
          state: "connected",
          installKey: "TG1",
          enabled: true,
          handle: "triage_bot",
        },
      ],
    });
    const user = userEvent.setup();
    const region = (mount(server, EDITABLE), await sectionLoaded());

    expect(within(region).getByText("@triage_bot")).not.toBeNull();
    await user.click(
      within(region).getByRole("button", { name: "Disconnect Telegram" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "telegram",
          installKey: "TG1",
          enabled: false,
        },
      },
    ]);
  });

  it("allows a Teams channel already bound to another bot", async () => {
    const otherBotBinding = {
      ...binding("other-bot-binding", "channel:C1", [
        { kind: "mention", parameters: {} },
      ]),
      provider: "teams",
      installKey: "M1",
      botChatId: "another-bot",
    } as const;
    const server = createServer({
      channels: [
        {
          provider: "teams",
          state: "connected",
          installKey: "M1",
          enabled: false,
        },
      ],
      optionsByCursor: {
        root: [{ key: "team:alpha", label: "Alpha" }],
        "team:alpha": [{ key: "channel:C1", label: "general" }],
      },
      bindings: [otherBotBinding],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Connect Teams" }),
    );
    await user.click(await screen.findByRole("option", { name: /general/ }));

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "teams",
          installKey: "M1",
          enabled: true,
          teamKey: "team:alpha",
          scopeKey: "channel:C1",
        },
      },
    ]);
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
  });
});

describe("connecting Slack", () => {
  it("offers the handle made from the bot's name and connects with it", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "  My Triage Bot!! " });

    await sectionLoaded();
    expect(handleInput().value).toBe("my-triage-bot");
    expect(
      screen.getByText("Select Connect to use this handle now."),
    ).not.toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    await user.click(buttonNamed("Connect Slack"));

    await screen.findByText("Connected");
    expect(
      screen.queryByText("Select Connect to use this handle now."),
    ).toBeNull();
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "slack",
          installKey: "T1",
          enabled: true,
          handle: "my-triage-bot",
        },
      },
    ]);
    expect(buttonNamed("Disconnect Slack")).not.toBeNull();
  });

  it("connects with the handle the person typed, without a leading @", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "@on-call");
    await user.click(buttonNamed("Connect Slack"));

    await screen.findByText("Connected");
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: { enabled: true, handle: "on-call" },
    });
  });

  it("connects with an uppercase handle as its lowercase form", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "  @Night-Watch ");
    await user.click(buttonNamed("Connect Slack"));

    await screen.findByText("Connected");
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: { enabled: true, handle: "night-watch" },
    });
  });

  it("keeps Connect off while the handle is empty or not one Slack takes", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "!!!" });

    await sectionLoaded();
    expect(handleInput().value).toBe("");
    expect(buttonNamed("Connect Slack").disabled).toBe(true);
    const emptyHint = await screen.findByText(EMPTY_HINT, { exact: false });
    expect(buttonNamed("Connect Slack").getAttribute("aria-describedby")).toBe(
      emptyHint.id,
    );
    await user.type(handleInput(), "has space");
    expect(buttonNamed("Connect Slack").disabled).toBe(true);
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    const hint = await screen.findByText(RULES_HINT, { exact: false });
    const connect = buttonNamed("Connect Slack");
    expect(connect.getAttribute("aria-describedby")).toBe(hint.id);
    expect(handleInput().getAttribute("aria-describedby")).toBe(hint.id);
    await user.tab();
    expect(screen.getByText(RULES_HINT, { exact: false })).not.toBeNull();

    await user.clear(handleInput());
    await user.type(handleInput(), "clean-handle");
    expect(connect.disabled).toBe(false);
    expect(screen.queryByText(RULES_HINT, { exact: false })).toBeNull();
    expect(screen.queryByText(EMPTY_HINT, { exact: false })).toBeNull();

    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("disconnects at once, retiring the handle", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(
      await screen.findByRole("button", { name: "Disconnect Slack" }),
    );

    await screen.findByRole("button", { name: "Connect Slack" });
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "slack",
          installKey: "T1",
          enabled: false,
          handle: null,
        },
      },
    ]);
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "Ask a Slack admin to allow managing user groups.",
    ],
  ] as const)("says why Slack refused with %s", async (code, line) => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect Slack"));

    await screen.findByText(line);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(handleInput().getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
  });

  it("marks a taken handle on its own field, keeps it editable, and clears the mark when it changes", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect Slack"));

    await screen.findByText("That handle is taken in Slack.");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    expect(handleInput().disabled).toBe(false);
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().value).toBe("triage-bot2");
  });

  it("drops a Connect refusal when another Slack install offers the same handle", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await user.click(buttonNamed("Connect Slack"));
    await screen.findByText("That handle is taken in Slack.");

    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    await screen.findByText("Select Connect to use this handle now.");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().getAttribute("aria-invalid")).toBe("false");

    server.state.channelUpdateFailure = null;
    await user.click(buttonNamed("Connect Slack"));
    await screen.findByText("Connected");
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { installKey: "T1", handle: "triage-bot" } },
      { write: { installKey: "T2", handle: "triage-bot" } },
    ]);
  });

  it("locks Connect through a failed press's readback without showing the error on the replacement install", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await user.type(handleInput(), "2");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const readback = Promise.withResolvers<void>();
    server.state.bindingsGate = readback.promise;
    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    await user.click(buttonNamed("Connect Slack"));
    await waitFor(() => expect(handleInput().value).toBe("triage-bot"));
    expect(buttonNamed("Connect Slack").disabled).toBe(true);
    expect(buttonNamed("Save").disabled).toBe(true);

    readback.resolve();
    await waitFor(() => expect(buttonNamed("Save").disabled).toBe(false));
    expect(buttonNamed("Connect Slack").disabled).toBe(false);
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { installKey: "T1", handle: "triage-bot2" } },
    ]);
  });

  it.each(["edit", "install change"] as const)(
    "keeps a refused Slack rename through a Telegram refresh, then clears it on %s",
    async (change) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = createServer({
        channels: [
          ENABLED_SLACK,
          { provider: "telegram", state: "not_connected" },
        ],
        channelUpdateFailure: {
          kind: "channel_refused",
          code: "handle_taken",
        },
      });
      const user = userEvent.setup({
        advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
      });
      mount(server, EDITABLE);
      await sectionLoaded();
      await user.clear(handleInput());
      await user.type(handleInput(), "new-handle");
      await user.click(buttonNamed("Save"));
      await screen.findByText("That handle is taken in Slack.");
      const readsBeforeClaim = opsOf(server, "channels.list").length;

      await user.click(buttonNamed("Connect Telegram"));
      await waitFor(() =>
        expect(opsOf(server, "channels.claim")).toHaveLength(1),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      await waitFor(() =>
        expect(opsOf(server, "channels.list").length).toBeGreaterThan(
          readsBeforeClaim,
        ),
      );
      expect(screen.getByText("That handle is taken in Slack.")).not.toBeNull();
      expect(handleInput().getAttribute("aria-invalid")).toBe("true");

      if (change === "edit") {
        await user.type(handleInput(), "2");
        await waitFor(() =>
          expect(
            screen.queryByText("That handle is taken in Slack."),
          ).toBeNull(),
        );
        expect(handleInput().getAttribute("aria-invalid")).toBe("false");
      } else {
        server.state.channels = [
          { ...ENABLED_SLACK, installKey: "T2" },
          { provider: "telegram", state: "not_connected" },
        ];
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_000);
        });
        await waitFor(() =>
          expect(opsOf(server, "channels.list").length).toBeGreaterThan(
            readsBeforeClaim + 1,
          ),
        );
        expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
        expect(handleInput().getAttribute("aria-invalid")).toBe("false");
      }
    },
  );

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "Ask a Slack admin to allow managing user groups.",
    ],
  ] as const)(
    "keeps Slack's %s guidance visible through a Telegram refresh",
    async (code, guidance) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = createServer({
        channels: [
          DISABLED_SLACK,
          { provider: "telegram", state: "not_connected" },
        ],
        channelUpdateFailure: { kind: "channel_refused", code },
      });
      const user = userEvent.setup({
        advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
      });
      mount(server, EDITABLE);
      await sectionLoaded();
      await user.click(buttonNamed("Connect Slack"));
      await screen.findByText(guidance);
      const readsBeforeTelegram = opsOf(server, "channels.list").length;

      await user.click(buttonNamed("Connect Telegram"));
      await waitFor(() =>
        expect(opsOf(server, "channels.claim")).toHaveLength(1),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      await waitFor(() =>
        expect(opsOf(server, "channels.list").length).toBeGreaterThan(
          readsBeforeTelegram,
        ),
      );
      expect(screen.getByText(guidance)).not.toBeNull();
    },
  );

  it("says the connect failed when the call fails for any other reason", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Connect Slack"));

    await screen.findByText("Couldn't connect. Try again.");
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });

  it("says the disconnect failed, and stays connected", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(buttonNamed("Disconnect Slack"));

    await screen.findByText("Couldn't disconnect. Try again.");
    expect(screen.getByText("Connected")).not.toBeNull();
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
  });

  it("locks Connect and the handle while Save runs or when the person cannot edit", async () => {
    for (const lock of [
      { ...EDITABLE, canEdit: false },
      { ...EDITABLE, saving: true },
    ]) {
      const server = createServer({});
      mount(server, lock);

      await sectionLoaded();
      expect(buttonNamed("Connect Slack").disabled).toBe(true);
      expect(handleInput().disabled).toBe(true);
      cleanup();
    }
  });
});
