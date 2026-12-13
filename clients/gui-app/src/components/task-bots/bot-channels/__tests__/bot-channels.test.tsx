import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BOT,
  DISABLED_SLACK,
  ENABLED_SLACK,
  LATER,
  NOT_CONNECTED_SLACK,
  MENTION_ONLY,
  BUSY,
  STAMP,
  binding,
  storedPicture,
  createServer,
  opsOf,
  mount,
  EDITABLE,
  sectionLoaded,
  pendingFields,
  buttonNamed,
  inputNamed,
  handleInput,
  nth,
  checkboxes,
  isChecked,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BLUE_SAVED } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-looks";
import { mascotPng } from "@/lib/task-bots/mascot-png";

const navigateMock = vi.hoisted(() => vi.fn());
const BOT_B = { ...BOT, botChatId: "chat-2" };
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string): void => {
    navigateMock(section);
  },
}));

beforeEach(() => {
  navigateMock.mockReset();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  signOut();
});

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
    await user.click(
      within(region).getByRole("button", { name: "Connectors" }),
    );

    expect(navigateMock).toHaveBeenCalledWith("mcp-servers");
    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(opsOf(server, "options.list")).toHaveLength(0);
  });
});

describe("multiple channel providers", () => {
  it("renders all offered rows in the server order with the existing words", async () => {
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
      within(region).getAllByRole("button", { name: "Connectors" }),
    ).toHaveLength(3);
    expect(
      within(region).getByRole("button", { name: "Connect" }),
    ).not.toBeNull();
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

    await user.click(buttonNamed("Connect"));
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
    await user.click(buttonNamed("Connect"));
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
    await user.click(buttonNamed("Connect"));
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
    await user.click(buttonNamed("Connect"));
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
    await user.click(within(region).getByRole("button", { name: "Connect" }));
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
    await user.click(within(region).getByRole("button", { name: "Connect" }));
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
    await user.click(within(region).getByRole("button", { name: "Connect" }));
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
    await user.click(within(region).getByRole("button", { name: "Connect" }));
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

    await user.click(within(region).getByRole("button", { name: "Connect" }));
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

    await user.click(within(region).getByRole("button", { name: "Connect" }));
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
      within(region).getByRole("button", { name: "Disconnect" }),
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
    await user.click(within(region).getByRole("button", { name: "Connect" }));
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
    expect(screen.queryByText("Connected")).toBeNull();
    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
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
    expect(buttonNamed("Disconnect")).not.toBeNull();
  });

  it("connects with the handle the person typed, without a leading @", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.clear(handleInput());
    await user.type(handleInput(), "@on-call");
    await user.click(buttonNamed("Connect"));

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
    await user.click(buttonNamed("Connect"));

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
    expect(buttonNamed("Connect").disabled).toBe(true);
    await user.type(handleInput(), "has space");
    expect(buttonNamed("Connect").disabled).toBe(true);
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");

    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("disconnects at once, retiring the handle", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await screen.findByRole("button", { name: "Disconnect" }));

    await screen.findByRole("button", { name: "Connect" });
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
    await user.click(buttonNamed("Connect"));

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
    await user.click(buttonNamed("Connect"));

    await screen.findByText("That handle is taken in Slack.");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    expect(handleInput().disabled).toBe(false);
    expect(screen.queryByText("Couldn't connect. Try again.")).toBeNull();
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().value).toBe("triage-bot2");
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

      await user.click(buttonNamed("Connect"));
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
      const region = await sectionLoaded();
      const connects = within(region).getAllByRole("button", {
        name: "Connect",
      });
      await user.click(nth(connects, 0));
      await screen.findByText(guidance);
      const readsBeforeTelegram = opsOf(server, "channels.list").length;

      await user.click(nth(connects, 1));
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
    await user.click(buttonNamed("Connect"));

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
    await user.click(buttonNamed("Disconnect"));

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
      expect(buttonNamed("Connect").disabled).toBe(true);
      expect(handleInput().disabled).toBe(true);
      cleanup();
    }
  });
});

describe("a connected bot's channels", () => {
  const enabled = {
    channels: [ENABLED_SLACK],
    bindings: [MENTION_ONLY, BUSY],
  };

  it("shows each binding as a row with what starts the bot, naming a channel by its id when the install's list does not", async () => {
    mount(createServer(enabled), EDITABLE);

    const group = await screen.findByRole("group", { name: "Channels" });
    await within(group).findByText("general");
    expect(within(group).getByText("C9")).not.toBeNull();
    expect(checkboxes("Mention").map(isChecked)).toEqual([true, false]);
    expect(checkboxes("Every message").map(isChecked)).toEqual([false, true]);
    expect(checkboxes("Emoji").map(isChecked)).toEqual([false, true]);
    expect(inputNamed("Emoji").value).toBe("eyes");
    expect(handleInput().value).toBe("triage-bot");
    expect(pendingFields()).toBe("");
  });

  it("adds a channel by keyboard, excluding bound channels, and saves the thread reply", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({ ...enabled, optionsGate: gate.promise });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const add = await screen.findByRole("button", { name: "Add channel" });
    expect(add.hasAttribute("disabled")).toBe(true);
    gate.resolve();
    await waitFor(() =>
      expect(buttonNamed("Add channel").disabled).toBe(false),
    );
    await screen.findByText("general");
    await user.click(buttonNamed("Add channel"));
    expect(screen.queryByRole("option", { name: /general/ })).toBeNull();
    await screen.findByRole("option", { name: /random/ });
    const search = screen.getByRole("combobox", { name: "Add channel" });
    expect(document.activeElement).toBe(search);
    await user.keyboard("{Home}{Enter}");

    expect(checkboxes("Mention")).toHaveLength(3);
    expect(isChecked(nth(checkboxes("Mention"), 2))).toBe(true);
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.create")).toHaveLength(1);
    });
    const [create] = opsOf(server, "bindings.create");
    expect(create).toMatchObject({
      op: "bindings.create",
      binding: {
        provider: "slack",
        installKey: "T1",
        ...BOT,
        scopeKey: "channel:C2",
        createdByUserId: "user-1",
      },
    });
    expect(
      create.op === "bindings.create" ? create.binding.triggers : null,
    ).toEqual([
      { kind: "thread_reply", parameters: {} },
      { kind: "mention", parameters: {} },
    ]);
    await waitFor(() => {
      expect(opsOf(server, "bindings.list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
    expect(checkboxes("Mention")).toHaveLength(3);
  });

  it("updates a changed binding with the version it read, writing the reaction without its colons and keeping the thread reply", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    const mention = nth(checkboxes("Mention"), 0);
    const everyMessage = nth(checkboxes("Every message"), 0);
    const emoji = nth(checkboxes("Emoji"), 0);
    await user.click(mention);
    await user.click(everyMessage);
    await user.click(emoji);
    await user.type(
      nth(screen.getAllByRole("textbox", { name: "Emoji" }), 0),
      ":tada:",
    );
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(1);
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...MENTION_ONLY,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "every_message", parameters: {} },
            { kind: "reaction", parameters: { emoji: "tada" } },
          ],
        },
      },
    ]);
  });

  it("keeps a trigger of a kind it does not show when another trigger on that binding changes", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("C9");
    await user.click(nth(checkboxes("Every message"), 1));
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.update")).toHaveLength(1);
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...BUSY,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "reaction", parameters: { emoji: "eyes" } },
            { kind: "future_kind", parameters: { depth: 3 } },
          ],
        },
      },
    ]);
  });

  it("writes nothing for a pick changed and changed back", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    const mention = nth(checkboxes("Mention"), 0);
    await user.click(mention);
    expect(pendingFields()).toBe("Channels");
    await user.click(mention);

    expect(pendingFields()).toBe("");
    await user.click(buttonNamed("Save"));
    expect(
      server.requests.filter(
        (request) =>
          request.op.startsWith("bindings.") && request.op !== "bindings.list",
      ),
    ).toEqual([]);
  });

  it("removes a binding on Save, not before", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.click(nth(screen.getAllByRole("button", { name: "Remove" }), 0));

    expect(screen.queryByText("general")).toBeNull();
    expect(opsOf(server, "bindings.remove")).toHaveLength(0);
    expect(pendingFields()).toBe("Channels");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toEqual([
        { op: "bindings.remove", query: { ...BOT, bindingId: "b1" } },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByText("general")).toBeNull();
      expect(pendingFields()).toBe("");
    });
  });

  it("still lists the bound channels after Slack is disconnected, so a person can remove one", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [MENTION_ONLY, BUSY],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const group = await screen.findByRole("group", { name: "Channels" });
    await within(group).findByText("general");
    expect(within(group).getByText("C9")).not.toBeNull();
    await user.click(nth(screen.getAllByRole("button", { name: "Remove" }), 0));
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toEqual([
        { op: "bindings.remove", query: { ...BOT, bindingId: "b1" } },
      ]);
    });
  });

  it("blocks Save while a reaction has no usable name, or a binding no trigger", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    expect(buttonNamed("Save").disabled).toBe(false);
    await user.click(nth(checkboxes("Emoji"), 0));
    expect(buttonNamed("Save").disabled).toBe(true);
    const name = nth(screen.getAllByRole("textbox", { name: "Emoji" }), 0);
    await user.type(name, "two words");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    await user.clear(name);
    await user.type(name, ":eyes:");
    expect(buttonNamed("Save").disabled).toBe(false);

    await user.click(nth(checkboxes("Emoji"), 0));
    await user.click(nth(checkboxes("Mention"), 0));
    expect(buttonNamed("Save").disabled).toBe(true);
    await user.click(nth(checkboxes("Every message"), 0));
    expect(buttonNamed("Save").disabled).toBe(false);
  });

  it("renames the handle on Save, and blocks Save for a handle Slack cannot take", async () => {
    const server = createServer(enabled);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("general");
    await user.clear(handleInput());
    await user.type(handleInput(), "has space");
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(pendingFields()).toBe("");
    await user.clear(handleInput());
    await user.type(handleInput(), "@night-watch");
    expect(pendingFields()).toBe("Handle");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "channels.update")).toEqual([
        {
          op: "channels.update",
          write: {
            ...BOT,
            provider: "slack",
            installKey: "T1",
            enabled: true,
            handle: "night-watch",
          },
        },
      ]);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
  });

  it.each([
    ["paid_plan_required", "A paid Slack plan is required."],
    [
      "admin_usergroups_required",
      "Ask a Slack admin to allow managing user groups.",
    ],
  ] as const)(
    "keeps enabled Slack rename refusal %s through Telegram refresh and clears it on edit or install change",
    async (code, guidance) => {
      for (const clearBy of ["edit", "install change"] as const) {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const server = createServer({
          channels: [
            ENABLED_SLACK,
            { provider: "telegram", state: "not_connected" },
          ],
          channelUpdateFailure: { kind: "channel_refused", code },
        });
        const user = userEvent.setup({
          advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
        });
        mount(server, EDITABLE);
        const region = await sectionLoaded();
        await user.clear(handleInput());
        await user.type(handleInput(), "new-handle");
        await user.click(buttonNamed("Save"));
        await screen.findByText(guidance);
        expect(opsOf(server, "channels.update")).toMatchObject([
          {
            op: "channels.update",
            write: {
              provider: "slack",
              installKey: "T1",
              enabled: true,
              handle: "new-handle",
            },
          },
        ]);
        expect(handleInput().getAttribute("aria-invalid")).toBe("false");

        const readsBeforeTelegram = opsOf(server, "channels.list").length;
        const telegramConnect = within(region).getByRole("button", {
          name: "Connect",
        });
        await user.click(telegramConnect);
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

        if (clearBy === "edit") {
          await user.type(handleInput(), "2");
          await waitFor(() => expect(screen.queryByText(guidance)).toBeNull());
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
              readsBeforeTelegram + 1,
            ),
          );
          expect(screen.queryByText(guidance)).toBeNull();
          expect(handleInput().getAttribute("aria-invalid")).toBe("false");
        }
        cleanup();
      }
    },
  );
  it("locks every control while the person cannot edit", async () => {
    mount(createServer(enabled), { ...EDITABLE, canEdit: false });

    await screen.findByText("general");

    expect(buttonNamed("Add channel").disabled).toBe(true);
    expect(buttonNamed("Disconnect").disabled).toBe(true);
    for (const box of checkboxes("Mention")) {
      expect(box.hasAttribute("disabled")).toBe(true);
    }
  });
});

describe("who can message the bot", () => {
  it("shows the stored audience and saves a change with the version it read", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const select = await screen.findByRole("combobox", {
      name: "Who can message",
    });
    await waitFor(() => {
      expect(select.textContent).toContain("People with access to this bot");
    });
    await user.click(select);
    await user.click(
      await screen.findByRole("option", {
        name: "Everyone in the environment",
      }),
    );
    expect(pendingFields()).toBe("Who can message");
    await user.click(buttonNamed("Save"));

    await waitFor(() => {
      expect(opsOf(server, "audience.update")).toEqual([
        {
          op: "audience.update",
          write: { ...BOT, audience: "environment", updatedAt: STAMP },
        },
      ]);
    });
    await waitFor(() => {
      expect(pendingFields()).toBe("");
    });
    expect(
      screen.getByRole("combobox", { name: "Who can message" }).textContent,
    ).toContain("Everyone in the environment");
  });

  it("is drawn for a bot whose Slack is not connected, and read only once something is offered", async () => {
    const connected = createServer({ channels: [NOT_CONNECTED_SLACK] });
    mount(connected, EDITABLE);

    await screen.findByRole("combobox", { name: "Who can message" });
    expect(opsOf(connected, "audience.get")).toHaveLength(1);
  });
});

interface ConnectCase {
  readonly name: string;
  readonly failure: BotConnectorSettingsFailure | null;
  /** How many times each of the bot's other reads has been asked in all. */
  readonly reads: number;
  readonly shows: string;
}

const CONNECT_CASES: ReadonlyArray<ConnectCase> = [
  { name: "lands", failure: null, reads: 2, shows: "Connected" },
  {
    name: "fails with an outage",
    failure: { kind: "unavailable" },
    reads: 2,
    shows: "Couldn't connect. Try again.",
  },
  {
    name: "is refused",
    failure: { kind: "channel_refused", code: "paid_plan_required" },
    reads: 1,
    shows: "A paid Slack plan is required.",
  },
];

describe("the reads of a bot after a Connect", () => {
  it("shows the audience of the read the Connect asked for, never the earlier one it replaced", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [DISABLED_SLACK],
      audienceGates: [gate.promise],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(1);
    });
    server.state.audience = { audience: "environment", updatedAt: LATER };
    await user.click(buttonNamed("Connect"));

    await waitFor(() => {
      expect(opsOf(server, "audience.get")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Who can message" }).textContent,
      ).toContain("Everyone in the environment");
    });
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    const shown = screen.getByRole("combobox", { name: "Who can message" });
    expect(shown.textContent).toContain("Everyone in the environment");
    expect(shown.textContent).not.toContain("People with access to this bot");
  });

  it.each(CONNECT_CASES)(
    "has asked the bindings and the audience $reads time(s) in all once a Connect that $name has settled",
    async ({ failure, reads, shows }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        channelUpdateFailure: failure,
      });
      const user = userEvent.setup();
      const view = mount(server, EDITABLE);

      await sectionLoaded();
      await waitFor(() => {
        expect(opsOf(server, "bindings.list")).toHaveLength(1);
        expect(opsOf(server, "audience.get")).toHaveLength(1);
      });
      await user.click(buttonNamed("Connect"));

      await screen.findByText(shows);
      await waitFor(() => {
        expect(view.queryClient.isMutating()).toBe(0);
        expect(view.queryClient.isFetching()).toBe(0);
      });
      expect(opsOf(server, "bindings.list")).toHaveLength(reads);
      expect(opsOf(server, "audience.get")).toHaveLength(reads);
    },
  );
});

describe("the picture a Connect sends", () => {
  const PICTURE_ROUTES = { ...EDITABLE, pictureRoutes: true };

  /** Mounts with every read answered, so the picture read has settled. */
  async function mountSettled(server: Server): Promise<QueryClient> {
    const view = mount(server, PICTURE_ROUTES);
    await sectionLoaded();
    await waitFor(() => {
      expect(opsOf(server, "picture.get")).toHaveLength(1);
      expect(view.queryClient.isFetching()).toBe(0);
    });
    return view.queryClient;
  }

  it("stages and names the harness look's picture before the channel is enabled, when the bot has none", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const user = userEvent.setup();
    await mountSettled(server);

    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
    expect(
      server.requests
        .map((request) => request.op)
        .filter(
          (op) =>
            op === "picture.stage" ||
            op === "picture.update" ||
            op === "channels.update",
        ),
    ).toEqual(["picture.stage", "picture.update", "channels.update"]);
    expect(opsOf(server, "picture.stage")).toEqual([
      {
        op: "picture.stage",
        upload: {
          ...BOT,
          pngBase64: encodeBase64(mascotPng(BLUE_SAVED.look)),
          expectedUpdatedAt: STAMP,
          source: await botPictureSourceOf(BLUE_SAVED.appearance),
        },
      },
    ]);
    expect(opsOf(server, "picture.update")).toEqual([
      {
        op: "picture.update",
        write: { ...BOT, pictureId: "picture-1", expectedUpdatedAt: STAMP },
      },
    ]);
  });

  it("sends no picture when the stored one was drawn from the saved look", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      picture: storedPicture(await botPictureSourceOf(BLUE_SAVED.appearance)),
    });
    const user = userEvent.setup();
    await mountSettled(server);

    await user.click(buttonNamed("Connect"));

    await screen.findByText("Connected");
    expect(opsOf(server, "picture.stage")).toEqual([]);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toHaveLength(1);
  });

  it.each([
    ["another saved look", "other-saved-look"],
    ["no source at all", null],
  ])(
    "sends the saved look's picture, then enables the channel, when the stored one was drawn from %s",
    async (_name, source) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        picture: storedPicture(source),
      });
      const user = userEvent.setup();
      await mountSettled(server);

      await user.click(buttonNamed("Connect"));

      await screen.findByText("Connected");
      expect(
        server.requests
          .map((request) => request.op)
          .filter(
            (op) =>
              op === "picture.stage" ||
              op === "picture.update" ||
              op === "channels.update",
          ),
      ).toEqual(["picture.stage", "picture.update", "channels.update"]);
      expect(opsOf(server, "picture.stage")).toEqual([
        {
          op: "picture.stage",
          upload: {
            ...BOT,
            pngBase64: encodeBase64(mascotPng(BLUE_SAVED.look)),
            expectedUpdatedAt: STAMP,
            source: await botPictureSourceOf(BLUE_SAVED.appearance),
          },
        },
      ]);
    },
  );

  it("says the connect failed, and enables nothing, when the picture does not upload", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      pictureStageFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    await mountSettled(server);

    await user.click(buttonNamed("Connect"));

    await screen.findByText("Couldn't connect. Try again.");
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toEqual([]);
    expect(screen.queryByText("Connected")).toBeNull();
  });

  describe("when the press reads the picture itself", () => {
    /** Every request after `since` that sends a picture or enables Slack, in order. */
    function sentSince(server: Server, since: number): string[] {
      return server.requests
        .slice(since)
        .map((request) => request.op)
        .filter(
          (op) =>
            op === "picture.stage" ||
            op === "picture.update" ||
            op === "channels.update",
        );
    }

    async function advance(milliseconds: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(milliseconds);
      });
    }

    function newUser(): UserEvent {
      return userEvent.setup({
        advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
      });
    }

    it("waits for the press's read before staging or enabling, then sends the upload and the channel in order", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = createServer({ channels: [DISABLED_SLACK] });
      const user = newUser();
      await mountSettled(server);
      const gate = Promise.withResolvers<void>();
      server.state.pictureGates.push(gate.promise);

      await user.click(buttonNamed("Connect"));
      await waitFor(() => {
        expect(opsOf(server, "picture.get")).toHaveLength(2);
      });
      await advance(5_000);

      expect(opsOf(server, "picture.stage")).toEqual([]);
      expect(opsOf(server, "channels.update")).toEqual([]);
      gate.resolve();
      await screen.findByText("Connected");
      expect(sentSince(server, 0)).toEqual([
        "picture.stage",
        "picture.update",
        "channels.update",
      ]);
    });

    it("says the connect failed, and reads nothing in the background, when the press's read fails; the next press reads and sends again", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = createServer({ channels: [DISABLED_SLACK] });
      const user = newUser();
      const view = mount(server, PICTURE_ROUTES);
      await sectionLoaded();
      await waitFor(() => {
        expect(opsOf(server, "picture.get")).toHaveLength(1);
        expect(view.queryClient.isFetching()).toBe(0);
      });
      server.state.pictureFailure = { kind: "unavailable" };

      await user.click(buttonNamed("Connect"));

      await screen.findByText("Couldn't connect. Try again.");
      await waitFor(() => {
        expect(view.queryClient.isFetching()).toBe(0);
      });
      const asked = opsOf(server, "picture.get").length;
      await advance(120_000);
      expect(opsOf(server, "picture.get")).toHaveLength(asked);
      expect(sentSince(server, 0)).toEqual([]);
      server.state.pictureFailure = null;
      const before = server.requests.length;
      await user.click(buttonNamed("Connect"));

      await screen.findByText("Connected");
      expect(server.requests.at(before)?.op).toBe("picture.get");
      expect(sentSince(server, before)).toEqual([
        "picture.stage",
        "picture.update",
        "channels.update",
      ]);
    });

    // The section is drawn for the account signed in now, so the press's
    // failure shows nowhere; what it sent is the proof.
    it("sends nothing, and enables nothing, when the sign-in moved after the press's read", async () => {
      const server = createServer({ channels: [DISABLED_SLACK] });
      const user = userEvent.setup();
      const queryClient = await mountSettled(server);
      server.state.onPictureRead = () => {
        server.state.onPictureRead = null;
        server.moveClientIdentity("user-2");
      };

      await user.click(buttonNamed("Connect"));
      await waitFor(() => {
        expect(opsOf(server, "picture.get").length).toBeGreaterThan(1);
        expect(queryClient.isMutating()).toBe(0);
      });

      expect(sentSince(server, 0)).toEqual([]);
    });

    it("sends the upload once when the naming lost to newer settings, enables nothing, reads again, and stages anew on the next press", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const moved = "2026-12-12T11:00:00.000Z";
      const server = createServer({ channels: [DISABLED_SLACK] });
      server.state.onPictureStaged = () => {
        // Another writer moves the settings after the stage answered.
        server.state.onPictureStaged = null;
        server.state.picture = { ...server.state.picture, updatedAt: moved };
      };
      const user = newUser();
      await mountSettled(server);
      const before = {
        audience: opsOf(server, "audience.get").length,
        bindings: opsOf(server, "bindings.list").length,
        pictures: opsOf(server, "picture.get").length,
      };

      await user.click(buttonNamed("Connect"));

      await screen.findByText("Couldn't connect. Try again.");
      await advance(120_000);
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
      expect(opsOf(server, "picture.update")).toHaveLength(1);
      expect(opsOf(server, "channels.update")).toEqual([]);
      expect(opsOf(server, "audience.get").length).toBeGreaterThan(
        before.audience,
      );
      expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
        before.bindings,
      );
      const asked = opsOf(server, "picture.get").length;
      expect(asked).toBeGreaterThan(before.pictures + 1);
      await user.click(buttonNamed("Connect"));

      await screen.findByText("Connected");
      expect(opsOf(server, "picture.get").length).toBeGreaterThan(asked);
      expect(opsOf(server, "picture.stage")[1]).toEqual({
        op: "picture.stage",
        upload: {
          ...BOT,
          pngBase64: encodeBase64(mascotPng(BLUE_SAVED.look)),
          expectedUpdatedAt: moved,
          source: await botPictureSourceOf(BLUE_SAVED.appearance),
        },
      });
      expect(opsOf(server, "picture.update")[1]).toEqual({
        op: "picture.update",
        write: { ...BOT, pictureId: "picture-2", expectedUpdatedAt: moved },
      });
      expect(opsOf(server, "channels.update")).toHaveLength(1);
    });
  });
});
