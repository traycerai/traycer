import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

const EMPTY_HINT = "Enter a handle like triage-bot.";
const RULES_HINT =
  "Start with a letter or number. Use only letters, numbers, dots, underscores and hyphens.";
import { describe, expect, it, vi } from "vitest";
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
  connectRequests,
  handleInput,
  pendingFields,
  isChecked,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";

const BOT_B = { ...BOT, botChatId: "chat-2" };
setupBotChannelsHooks();

async function createTelegramBot(user: UserEvent): Promise<void> {
  if (screen.queryByRole("button", { name: "Telegram" }) === null) {
    await user.click(buttonNamed("Add channel"));
  }
  await user.click(await screen.findByRole("button", { name: "Telegram" }));
  await user.click(await screen.findByRole("button", { name: "Create bot" }));
}

describe("Channels section visibility", () => {
  it("draws nothing when Slack is not offered, and reads only the channel list, the Slack app and trigger choices", async () => {
    const server = createServer({ channels: [] });
    mount(server, EDITABLE);

    await screen.findByText("channels loaded");

    expect(screen.queryByRole("region")).toBeNull();
    expect(server.requests.map((request) => request.op)).toEqual([
      "descriptors.list",
      "channels.list",
      "slack-app.get",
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

    const region = await sectionLoaded();
    expect(
      within(region).getByRole("button", { name: "Connect Slack" }),
    ).not.toBeNull();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("asks to connect Slack from a bot whose environment has none, and reads no rules or options", async () => {
    const server = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    expect(within(region).getByText("Slack")).not.toBeNull();
    await user.click(
      within(region).getByRole("button", { name: "Connect Slack" }),
    );

    expect(connectRequests).toEqual(["slack"]);
    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(opsOf(server, "options.list")).toHaveLength(0);
    expect(opsOf(server, "channels.update")).toEqual([]);
  });
});

describe("multiple channel providers", () => {
  it("shows the destination selected by the scoped options response", async () => {
    const server = createServer({
      channels: [
        {
          provider: "discord",
          state: "connected",
          installKey: "D1",
          enabled: true,
        },
      ],
      options: [{ key: "channel:D1", label: "announcements" }],
      optionsSelectedScopeKeyByCursor: { root: "channel:D1" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    const destination = within(region).getByRole("button", {
      name: "Discord",
    });
    await waitFor(() =>
      expect(destination.textContent).toContain("#announcements"),
    );
    await user.click(destination);

    const selected = await screen.findByRole("checkbox", {
      name: "announcements",
    });
    expect(isChecked(selected)).toBe(true);
    expect(opsOf(server, "channels.update")).toEqual([]);
  });

  it("uses Teams selectedScopeKey only from the authorized channel page", async () => {
    const server = createServer({
      channels: [
        {
          provider: "teams",
          state: "connected",
          installKey: "M1",
          enabled: true,
        },
      ],
      optionsByCursor: {
        root: [{ key: "TEAM-1", label: "Operations" }],
        "TEAM-1": [{ key: "CHANNEL-1", label: "incidents" }],
      },
      optionsSelectedScopeKeyByCursor: { "TEAM-1": "CHANNEL-1" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    const destination = within(region).getByRole("button", { name: "Teams" });
    await waitFor(() =>
      expect(destination.textContent).toContain("Operations › incidents"),
    );
    expect(
      opsOf(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "TEAM-1"]);
    await user.click(destination);
    const selected = await screen.findByRole("checkbox", {
      name: "incidents",
    });
    expect(isChecked(selected)).toBe(true);
  });

  it("names each disconnected service in server order, with its own Connect", async () => {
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
    for (const provider of ["Slack", "Discord", "Teams"]) {
      const button = within(region).getByRole("button", {
        name: `Connect ${provider}`,
      });
      expect(button.textContent).toBe("Connect");
    }
    expect(
      within(region).getByRole("button", { name: "Telegram" }),
    ).not.toBeNull();
    expect(
      within(region).queryByRole("button", { name: "Connect Telegram" }),
    ).toBeNull();
  });

  it("offers each configured service under its own name, and marks Telegram as added", async () => {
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
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    expect(
      within(region).getByRole("button", { name: "Telegram" }),
    ).not.toBeNull();
    await user.click(
      within(region).getByRole("button", { name: "Add channel" }),
    );
    const picker = await screen.findByRole("dialog", { name: "Add channel" });
    for (const provider of ["Slack", "Discord", "Teams"]) {
      expect(
        within(picker).getByRole("button", { name: provider }).textContent,
      ).not.toContain("Added");
      expect(
        within(picker).queryByRole("button", { name: `Connect ${provider}` }),
      ).toBeNull();
    }
    expect(
      within(picker).getByRole("button", { name: "Telegram" }).textContent,
    ).toContain("Added");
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

    await createTelegramBot(user);
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );
    await screen.findByRole("button", { name: "Open Telegram" });
    expect(view.runnerHost.openedExternalLinks).toEqual([]);
    await user.click(
      await screen.findByRole("button", { name: "Open Telegram" }),
    );
    expect(view.runnerHost.openedExternalLinks).toEqual([
      server.state.claimUrl,
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await waitFor(() =>
      expect(opsOf(server, "channels.list").length).toBeGreaterThan(1),
    );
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
    await waitFor(() =>
      expect(screen.getAllByText("@triage_bot").length).toBeGreaterThan(0),
    );
    const count = opsOf(server, "channels.list").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(opsOf(server, "channels.list")).toHaveLength(count);
  });

  it("offers Create bot again when the Telegram claim expires", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
    });
    const user = userEvent.setup({
      advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
    });
    mount(server, EDITABLE);
    await sectionLoaded();
    await createTelegramBot(user);
    await screen.findByRole("button", { name: "Open Telegram" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });

    expect(
      await screen.findByRole("button", { name: "Create bot" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Telegram" })).toBeNull();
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
    await createTelegramBot(user);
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
    await createTelegramBot(user);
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
    await createTelegramBot(user);
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );

    view.rerender({ ...EDITABLE, bot: BOT_B }, server);
    await waitFor(() =>
      expect(
        opsOf(server, "channels.list").some(
          (request) => request.bot.botChatId === BOT_B.botChatId,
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
    await user.click(within(region).getByRole("button", { name: "Discord" }));
    await waitFor(() => expect(opsOf(server, "options.list")).toHaveLength(1));
    gate.resolve();
    const target = await screen.findByRole("checkbox", { name: "general" });
    await screen.findByRole("checkbox", { name: "support" });

    const search = screen.getByRole("textbox", { name: "Search channels" });
    search.focus();
    expect(document.activeElement).toBe(search);
    await user.tab();
    expect(document.activeElement).toBe(target);
    await user.keyboard(" ");
    expect(isChecked(target)).toBe(true);
    expect(opsOf(server, "channels.update")).toEqual([]);

    await user.click(buttonNamed("Close Discord"));
    await user.click(buttonNamed("Save"));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toEqual([
      {
        op: "channels.update",
        write: {
          ...BOT,
          provider: "discord",
          installKey: "D1",
          enabled: true,
          scopeKey: "channel:C1",
        },
      },
    ]);
  });

  it("reads the Teams channel cursor and saves a selected scope after its async answer", async () => {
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
    await user.click(within(region).getByRole("button", { name: "Teams" }));
    await waitFor(() => expect(opsOf(server, "options.list")).toHaveLength(1));
    gate.resolve();
    await screen.findByRole("checkbox", {
      name: "announcements",
    });
    await user.click(screen.getByRole("checkbox", { name: "announcements" }));
    await user.click(buttonNamed("Close Teams"));
    await user.click(buttonNamed("Save"));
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
    expect(
      new Set(
        opsOf(server, "options.list").map(
          (request) => request.query.cursor ?? null,
        ),
      ),
    ).toEqual(new Set([null, "team:alpha"]));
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
    await user.click(within(region).getByRole("button", { name: "Teams" }));
    await screen.findByRole("checkbox", { name: "general" });
    expect(screen.getByText("Couldn't load Channels.")).not.toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "general" }));
    await user.click(buttonNamed("Close Teams"));
    await user.click(buttonNamed("Save"));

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
    await user.click(within(region).getByRole("button", { name: "Teams" }));
    await screen.findByRole("checkbox", { name: "general" });
    expect(screen.getByText("Couldn't load Channels.")).not.toBeNull();
    server.state.optionsFailureByCursor = null;
    await user.click(buttonNamed("Retry"));
    await screen.findByRole("checkbox", { name: "announcements" });
    expect(screen.getByRole("checkbox", { name: "general" })).not.toBeNull();
    expect(
      opsOf(server, "options.list").filter(
        (request) => request.query.cursor === "team:alpha",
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
      within(region).getByRole("button", { name: "Add channel" }),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Add channel" })).getByRole(
        "button",
        { name: "Teams" },
      ),
    );
    await screen.findByRole("checkbox", { name: "announcements" });
    expect(screen.getByText("Alpha")).not.toBeNull();
    expect(screen.getByText("Beta")).not.toBeNull();
    const teamsOptions = opsOf(server, "options.list").filter(
      (request) => request.query.provider === "teams",
    );
    expect(teamsOptions.map((request) => request.query.cursor ?? null)).toEqual(
      [null, "team:alpha", "team:beta"],
    );

    await user.click(screen.getByRole("checkbox", { name: "general" }));
    await user.click(buttonNamed("Close Teams"));
    await user.click(buttonNamed("Save"));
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

    await user.click(within(region).getByRole("button", { name: "Discord" }));
    await user.click(await screen.findByRole("checkbox", { name: "support" }));
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Close Discord"));
    await user.click(buttonNamed("Save"));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    const reads = opsOf(server, "options.list");
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read).toEqual({
        op: "options.list",
        query: {
          ...BOT,
          provider: "discord",
          installKey: "D1",
          scopeKind: "channel",
        },
      });
    }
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

  it("shows Telegram's handle and turns direct messages off with the minimal install write", async () => {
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
    await user.click(within(region).getByRole("button", { name: "Telegram" }));
    await user.click(
      await screen.findByRole("switch", { name: "Direct messages" }),
    );
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Close Telegram"));
    await user.click(buttonNamed("Save"));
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
    await user.click(within(region).getByRole("button", { name: "Teams" }));
    await user.click(await screen.findByRole("checkbox", { name: "general" }));
    await user.click(buttonNamed("Close Teams"));
    await user.click(buttonNamed("Save"));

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
  });
});

function saveResult(): string {
  return screen.getByRole("status", { name: "Save result" }).textContent;
}

async function openSlack(user: UserEvent): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  await user.click(
    within(screen.getByRole("region", { name: "Channels" })).getByRole(
      "button",
      { name: "Slack" },
    ),
  );
  return screen.findByRole("dialog", { name: "Slack" });
}

async function editHandle(user: UserEvent, text: string): Promise<void> {
  const slack = await openSlack(user);
  const edit = within(slack).queryByRole("button", { name: "Edit handle" });
  if (edit !== null) await user.click(edit);
  await user.clear(handleInput());
  await user.type(handleInput(), text);
}

async function addSlackAndSave(user: UserEvent): Promise<void> {
  await user.click(
    within(await openSlack(user)).getByRole("button", { name: "Add Slack" }),
  );
  await user.click(buttonNamed("Save"));
}

describe("adding Slack", () => {
  it("offers the handle made from the bot's name, and enables Slack only on Save", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "  My Triage Bot!! " });

    await sectionLoaded();
    const slack = await openSlack(user);
    expect(
      within(slack).getByRole("button", { name: "Edit handle" }).textContent,
    ).toBe("@my-triage-bot");
    await user.click(within(slack).getByRole("button", { name: "Add Slack" }));
    expect(pendingFields()).toBe("Channels");
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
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
  });

  it.each([
    ["@on-call", "on-call"],
    ["  @Night-Watch ", "night-watch"],
  ] as const)(
    "sends the handle typed as %j in its lowercase form without a leading @",
    async (typed, sent) => {
      const server = createServer({});
      const user = userEvent.setup();
      mount(server, EDITABLE);

      await sectionLoaded();
      await editHandle(user, typed);
      await addSlackAndSave(user);

      await waitFor(() => expect(saveResult()).toBe("Channels:true"));
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { enabled: true, handle: sent } },
      ]);
    },
  );

  it("stages Add Slack for an empty or invalid handle, and holds Save until the handle is one Slack takes", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "!!!" });

    await sectionLoaded();
    await openSlack(user);
    expect(handleInput().value).toBe("");
    const emptyHint = await screen.findByText(EMPTY_HINT, { exact: false });
    expect(handleInput().getAttribute("aria-describedby")).toBe(emptyHint.id);
    await user.type(handleInput(), "has space");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    const hint = await screen.findByText(RULES_HINT, { exact: false });
    expect(handleInput().getAttribute("aria-describedby")).toBe(hint.id);

    await user.click(buttonNamed("Add Slack"));
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(opsOf(server, "channels.update")).toHaveLength(0);

    await user.clear(handleInput());
    await user.type(handleInput(), "clean-handle");
    expect(screen.queryByText(RULES_HINT, { exact: false })).toBeNull();
    expect(screen.queryByText(EMPTY_HINT, { exact: false })).toBeNull();
    expect(buttonNamed("Save").disabled).toBe(false);
    expect(opsOf(server, "channels.update")).toHaveLength(0);
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { enabled: true, handle: "clean-handle" } },
    ]);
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
    await addSlackAndSave(user);

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await openSlack(user);
    await screen.findByText(line);
    expect(handleInput().getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(pendingFields()).toBe("Channels");
  });

  it("marks a taken handle on its own field, keeps it editable, and clears the mark when it changes", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await addSlackAndSave(user);

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await openSlack(user);
    await screen.findByText("That handle is taken in Slack.");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    expect(handleInput().disabled).toBe(false);
    await user.type(handleInput(), "2");
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(handleInput().value).toBe("triage-bot2");
  });

  it("drops a refusal when another Slack install replaces the refused one, and sends nothing until the stale edit is discarded", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "channel_refused", code: "handle_taken" },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await addSlackAndSave(user);
    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await openSlack(user);
    await screen.findByText("That handle is taken in Slack.");

    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    await screen.findByText(/Connection changed/);
    expect(buttonNamed("Save").disabled).toBe(true);
    expect(opsOf(server, "channels.update")).toHaveLength(1);

    await user.click(buttonNamed("Discard unavailable edits"));
    await waitFor(() => expect(buttonNamed("Save").disabled).toBe(false));
    expect(pendingFields()).toBe("");
    await openSlack(user);
    expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
    expect(
      within(await openSlack(user)).getByRole("button", {
        name: "Edit handle",
      }).textContent,
    ).toBe("@triage-bot");

    server.state.channelUpdateFailure = null;
    await addSlackAndSave(user);
    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { installKey: "T1", handle: "triage-bot" } },
      { write: { installKey: "T2", handle: "triage-bot" } },
    ]);
  });

  it("holds Save through a failed write's readback, then asks to discard the edit once another install shows", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await editHandle(user, "triage-bot2");
    await user.click(buttonNamed("Add Slack"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const readback = Promise.withResolvers<void>();
    server.state.bindingsGate = readback.promise;
    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    await user.click(buttonNamed("Save"));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(buttonNamed("Save").disabled).toBe(true);

    readback.resolve();
    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    await screen.findByText(/Connection changed/);
    expect(buttonNamed("Save").disabled).toBe(true);
    await user.click(buttonNamed("Discard unavailable edits"));
    await waitFor(() => expect(buttonNamed("Save").disabled).toBe(false));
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
      await editHandle(user, "new-handle");
      await user.click(buttonNamed("Save"));
      await waitFor(() => expect(saveResult()).toBe("Handle:false"));
      await openSlack(user);
      await screen.findByText("That handle is taken in Slack.");
      await user.click(buttonNamed("Close Slack"));
      const readsBeforeClaim = opsOf(server, "channels.list").length;

      await createTelegramBot(user);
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
      await user.click(buttonNamed("Close Telegram"));
      await openSlack(user);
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
        await screen.findByText(/Connection changed/);
        await user.click(buttonNamed("Discard unavailable edits"));
        await openSlack(user);
        expect(screen.queryByText("That handle is taken in Slack.")).toBeNull();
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
      await addSlackAndSave(user);
      await waitFor(() => expect(saveResult()).toBe("Channels:false"));
      await openSlack(user);
      await screen.findByText(guidance);
      await user.click(buttonNamed("Close Slack"));
      const readsBeforeTelegram = opsOf(server, "channels.list").length;

      await createTelegramBot(user);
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
      await user.click(buttonNamed("Close Telegram"));
      await openSlack(user);
      expect(screen.getByText(guidance)).not.toBeNull();
    },
  );

  it("keeps Add Slack staged when the call fails for any other reason", async () => {
    const server = createServer({
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await addSlackAndSave(user);

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    expect(pendingFields()).toBe("Channels");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps Remove Slack staged when the call fails, and sends it again on the next Save", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(
      within(await openSlack(user)).getByRole("button", {
        name: "Remove Slack",
      }),
    );
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    expect(pendingFields()).toBe("Channels");
    server.state.channelUpdateFailure = null;
    await user.click(buttonNamed("Save"));
    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
    expect(opsOf(server, "channels.update")).toHaveLength(2);
  });

  it("locks the Slack row while Save runs or when the person cannot edit", async () => {
    for (const lock of [
      { ...EDITABLE, canEdit: false },
      { ...EDITABLE, saving: true },
    ]) {
      const server = createServer({});
      mount(server, lock);

      await sectionLoaded();
      expect(buttonNamed("Slack").disabled).toBe(true);
      cleanup();
    }
  });
});
