import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

const EMPTY_HINT = "Enter a handle like triage-bot.";
const RULES_HINT =
  "Start with a letter or number. Use only letters, numbers, dots, underscores and hyphens.";
import { describe, expect, it, vi } from "vitest";
import {
  addTile,
  isChecked,
  BOT,
  DISABLED_SLACK,
  ENABLED_SLACK,
  NOT_CONNECTED_SLACK,
  createServer,
  opsOf,
  mount,
  EDITABLE,
  sectionLoaded,
  buttonNamed,
  connectRequests,
  handleInput,
  pendingFields,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";

const BOT_B = { ...BOT, botChatId: "chat-2" };
setupBotChannelsHooks();

async function createTelegramBot(user: UserEvent): Promise<void> {
  await user.click(await addTile(user, "Telegram"));
  await user.click(await screen.findByRole("button", { name: "Create bot" }));
}

describe("Channels section visibility", () => {
  it("draws nothing when Slack is not offered, and reads only the channel list, the Slack, Teams and Jira apps, the Discord servers and trigger choices", async () => {
    const server = createServer({ channels: [] });
    mount(server, EDITABLE);

    await screen.findByText("channels loaded");

    expect(screen.queryByRole("region")).toBeNull();
    expect(server.requests.map((request) => request.op)).toEqual([
      "descriptors.list",
      "channels.list",
      "slack-app.get",
      "jira-app.get",
      "teams-app.get",
      "discord.servers",
      "mentions.list",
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
      within(region).getByRole("button", { name: "Add to Slack" }),
    ).not.toBeNull();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });

  it("asks to connect Slack from a bot whose environment has none, and reads no rules or options", async () => {
    const server = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const region = await sectionLoaded();
    await user.click(
      within(region).getByRole("button", { name: "Add to Slack" }),
    );

    expect(connectRequests).toEqual(["slack"]);
    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(opsOf(server, "options.list")).toHaveLength(0);
    expect(opsOf(server, "channels.update")).toEqual([]);
  });
});

describe("multiple channel providers", () => {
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

function slackSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Slack" });
}

async function addSlackAndSave(user: UserEvent): Promise<void> {
  await user.click(slackSwitch());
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
    await user.keyboard("{Escape}");
    await user.click(slackSwitch());
    // A handle Slack takes leaves nothing to fix, so no menu opens.
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    expect(screen.getByText("@my-triage-bot")).not.toBeNull();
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

  it("opens the handle field when Slack is switched on with no handle, and leaves it off until the handle is one Slack takes", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "!!!" });

    await sectionLoaded();
    await user.click(slackSwitch());
    await screen.findByRole("dialog", { name: "Slack" });
    expect(handleInput().value).toBe("");
    const emptyHint = await screen.findByText(EMPTY_HINT, { exact: false });
    expect(handleInput().getAttribute("aria-describedby")).toBe(emptyHint.id);
    await user.type(handleInput(), "has space{Enter}");
    expect(handleInput().getAttribute("aria-invalid")).toBe("true");
    const hint = await screen.findByText(RULES_HINT, { exact: false });
    expect(handleInput().getAttribute("aria-describedby")).toBe(hint.id);
    expect(pendingFields()).toBe("");
    expect(isChecked(slackSwitch())).toBe(false);

    await user.clear(handleInput());
    await user.type(handleInput(), "clean-handle{Enter}");
    expect(screen.queryByText(RULES_HINT, { exact: false })).toBeNull();
    expect(screen.queryByText(EMPTY_HINT, { exact: false })).toBeNull();
    await user.click(slackSwitch());
    expect(opsOf(server, "channels.update")).toHaveLength(0);
    await user.click(buttonNamed("Save"));

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { enabled: true, handle: "clean-handle" } },
      ]),
    );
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
    await user.click(slackSwitch());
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

  it("keeps Slack switched on as a draft when the call fails for any other reason", async () => {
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

  it("keeps Slack switched off as a draft when the call fails, and sends it again on the next Save", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await sectionLoaded();
    await user.click(slackSwitch());
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(buttonNamed("Save"));

    await waitFor(() => expect(saveResult()).toBe("Channels:false"));
    expect(pendingFields()).toBe("Channels");
    server.state.channelUpdateFailure = null;
    await user.click(buttonNamed("Save"));
    await waitFor(() => expect(saveResult()).toBe("Channels:true"));
    expect(opsOf(server, "channels.update")).toHaveLength(2);
  });

  it("locks the Slack switch and row while Save runs", async () => {
    mount(createServer({}), { ...EDITABLE, saving: true });

    await sectionLoaded();
    expect(slackSwitch().hasAttribute("disabled")).toBe(true);
    expect(buttonNamed("Slack").disabled).toBe(true);
  });

  it.each([
    { who: "a person who cannot edit", canEdit: false, mayChange: undefined },
    {
      who: "a person whose changes the server refuses",
      canEdit: true,
      mayChange: false,
    },
  ])(
    "locks the Slack switch and the handle for $who",
    async ({ canEdit, mayChange }) => {
      const user = userEvent.setup();
      mount(createServer({ mayChange }), { ...EDITABLE, canEdit });

      await sectionLoaded();
      expect(slackSwitch().hasAttribute("disabled")).toBe(true);
      const slack = await openSlack(user);
      expect(
        within(slack).getByRole<HTMLButtonElement>("button", {
          name: "Edit handle",
        }).disabled,
      ).toBe(true);
    },
  );

  it.each([
    { says: "refuses their changes", mayChange: false, locked: true },
    { says: "takes their changes", mayChange: true, locked: false },
    { says: "doesn't say", mayChange: undefined, locked: false },
  ])(
    "offers Slack's tile, and Telegram's locked $locked, where the server $says",
    async ({ mayChange, locked }) => {
      const user = userEvent.setup();
      const server = createServer({
        channels: [
          NOT_CONNECTED_SLACK,
          { provider: "telegram", state: "not_connected" },
        ],
        mayChange,
      });
      mount(server, EDITABLE);

      await sectionLoaded();
      // Slack's only opens the Connectors page, which says who can connect it.
      expect((await addTile(user, "Slack")).disabled).toBe(false);
      expect((await addTile(user, "Telegram")).disabled).toBe(locked);
    },
  );
});
