import {
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  KEY,
  STORED,
  dialogState,
  openDialog,
  openDialogAtTab,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  LATER,
  NOT_CONNECTED_SLACK,
  STAMP,
  binding,
  createServer,
  opsOf,
  isChecked,
  type Server,
  UNCONNECTED_GITHUB,
  chatMention,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  installPhoneViewport,
  resizePhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";
import { connectorVisit } from "./connector-settings-visit-mock";

setupDialogChannelsHooks();

/** The cancel of each trip the Slack row asked for, counted as it is called. */
const slackTrips = vi.hoisted(() => ({
  cancels: [] as Array<() => void>,
}));

// The real row, with a count on the cancel it hands the dialog.
vi.mock(
  "@/components/task-bots/bot-channels/slack-app-channel",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/task-bots/bot-channels/slack-app-channel")
      >();
    return {
      ...actual,
      SlackAppChannel: (
        props: Parameters<typeof actual.SlackAppChannel>[0],
      ) => (
        <actual.SlackAppChannel
          {...props}
          onConnect={(provider, success, options) => {
            const onCancel = vi.fn(options.onCancel);
            slackTrips.cancels.push(onCancel);
            props.onConnect(provider, success, { ...options, onCancel });
          }}
        />
      ),
    };
  },
);

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () => import("./connector-settings-visit-mock"),
);

/** The bindings read fails from now on, and the app reads it again. */
async function takeBindingsDown(server: Server): Promise<void> {
  server.state.bindingsFailure = { kind: "unavailable" };
  await act(async () => {
    await dialogState.queryClient.invalidateQueries({
      queryKey: ["bot-connector-settings", "bindings"],
    });
  });
}

async function openSlackSheet(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  await user.click(within(dialog).getByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: "Slack" });
}

async function openGeneralRule(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const sheet = await openSlackSheet(user, dialog);
  const rule = await within(sheet).findByRole("button", {
    name: /Starts on for #general:/,
  });
  await user.click(rule);
  return screen.findByRole("group", { name: "Starts on for #general" });
}

describe("the bot settings dialog's Channels section", () => {
  it("returns from Connect to the same tab and keeps the unsaved bot draft", async () => {
    connectorVisit.calls.length = 0;
    installPhoneViewport(1024);
    onTestFinished(restorePhoneViewport);
    const server = createServer({ channels: [NOT_CONNECTED_SLACK] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "profile");

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Release captain" },
    });
    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Connect Slack" }),
    );

    await screen.findByTestId("connector-settings-visit");
    const opened = connectorVisit.calls.at(-1);
    if (opened === undefined) throw new Error("Connect did not open Settings");
    expect(opened.intent).toMatchObject({
      catalogueId: "slack",
      returnTo: {
        kind: "bot",
        hostId: HOST_ID,
        opening: useBotSettingsDialogStore.getState().target?.opening,
      },
    });
    server.state.channels = [DISABLED_SLACK];
    const originalOnReturn = opened.onReturn;
    resizePhoneViewport(390);
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    act(() => originalOnReturn(true));

    await waitFor(() => {
      expect(screen.queryByTestId("connector-settings-visit")).toBeNull();
    });
    expect(
      isChecked(await screen.findByRole("switch", { name: "Slack" })),
    ).toBe(false);
    expect(screen.queryByRole("textbox", { name: "Handle" })).toBeNull();
    const returnedDialog = await screen.findByRole("dialog");
    expect(
      within(returnedDialog)
        .getByRole("tab", { name: "Channels" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await user.click(
      within(returnedDialog).getByRole("tab", { name: "Profile" }),
    );
    expect(
      within(returnedDialog).getByRole("textbox", { name: "Name" }),
    ).toHaveProperty("value", "Release captain");
    await user.click(
      within(returnedDialog).getByRole("button", { name: "Cancel" }),
    );

    expect(opsOf(server, "channels.update")).toEqual([]);
    expect(opsOf(server, "bindings.update")).toEqual([]);
  });

  it("keeps the default Profile draft while switching tabs, and Cancel sends no writes", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "profile");

    const dialog = await screen.findByRole("dialog");
    const profile = within(dialog).getByRole("tab", { name: "Profile" });
    expect(profile.getAttribute("aria-selected")).toBe("true");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Release captain" } });

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await within(dialog).findByRole("region", { name: "Channels" });
    await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
    await within(dialog).findByRole("region", { name: "Triggers" });
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));

    expect(
      within(dialog).getByRole("textbox", { name: "Name" }),
    ).toHaveProperty("value", "Release captain");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
    expect(opsOf(server, "bindings.state")).toEqual([]);
  });

  it("keeps a Telegram setting as a draft until the dialog Save", async () => {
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
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Telegram" }));
    const directMessages = await screen.findByRole("switch", {
      name: "Direct messages",
    });
    await user.click(directMessages);
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Close Telegram" }));
    expect(opsOf(server, "channels.update")).toEqual([]);

    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")).toMatchObject([
      {
        op: "channels.update",
        write: {
          ...KEY,
          provider: "telegram",
          installKey: "TG1",
          enabled: false,
        },
      },
    ]);
  });

  it.each([
    {
      pick: "People with access to this bot",
      failure: { kind: "unavailable" },
      shown: { audience: "environment", updatedAt: STAMP },
      stored: { audience: "environment", updatedAt: STAMP },
    },
    {
      pick: "Everyone in the environment",
      failure: { kind: "stale" },
      shown: {
        audience: "bot_access",
        whoCanMessage: "bot_access",
        updatedAt: STAMP,
      },
      stored: {
        audience: "environment",
        whoCanMessage: "anyone",
        updatedAt: LATER,
      },
    },
  ] as const)(
    "switches Discord on only once $pick is saved, after a $failure.kind answer",
    async ({ pick, failure, shown, stored }) => {
      const server = createServer({
        channels: [NOT_CONNECTED_SLACK],
        descriptors: [UNCONNECTED_GITHUB],
        chatMentions: [{ ...chatMention("discord"), state: "removed" }],
        audience: shown,
        audienceUpdateFailure: failure,
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");

      await user.click(
        await within(dialog).findByRole("switch", { name: "Discord" }),
      );
      await user.click(
        await screen.findByRole("combobox", { name: "Who can message" }),
      );
      await user.click(
        await screen.findByRole("option", {
          name: pick,
        }),
      );

      server.state.audience = stored;
      await user.click(saveButton());
      await screen.findByText(/Couldn't save/);
      expect(opsOf(server, "audience.update")).toHaveLength(1);
      expect(opsOf(server, "mentions.update")).toEqual([]);

      server.state.audienceUpdateFailure = null;
      await user.click(saveButton());
      await waitFor(() =>
        expect(opsOf(server, "mentions.update")).toHaveLength(1),
      );
      expect(
        opsOf(server, "audience.update").map(({ write }) => write.updatedAt),
      ).toEqual([STAMP, stored.updatedAt]);
      expect(opsOf(server, "mentions.update")).toMatchObject([
        {
          write: {
            provider: "discord",
            installKey: "discord-install",
            scopeKeys: ["all"],
          },
        },
      ]);
    },
  );

  it("re-reads shared bindings before enabling a switched Slack install", async () => {
    const server = createServer({ channels: [ENABLED_SLACK], bindings: [] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Slack" });
    const previousReads = opsOf(server, "bindings.list").length;
    expect(previousReads).toBeGreaterThan(0);

    server.state.channels = [{ ...DISABLED_SLACK, installKey: "T2" }];
    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    await waitFor(() =>
      expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
        previousReads,
      ),
    );
    await user.click(within(dialog).getByRole("switch", { name: "Slack" }));
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await screen.findByText("Couldn't load Channels.");
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    expect(saveButton().disabled).toBe(true);
    expect(opsOf(server, "channels.update")).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await within(screen.getByRole("dialog", { name: "Slack" })).findByRole(
      "button",
      { name: "Add channel" },
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: { provider: "slack", installKey: "T2", enabled: true },
    });
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
  });

  it.each([
    [undefined, "People with access to this bot", "bot_access"],
    ["anyone", "Everyone in the environment", "environment"],
  ] as const)(
    "re-sends the refreshed restriction and activates only Telegram after Slack widens the audience (stored: %s, pick: %s)",
    async (whoCanMessage, pick, sent) => {
      const server = createServer({
        channels: [
          DISABLED_SLACK,
          {
            provider: "telegram",
            state: "connected",
            installKey: "TG1",
            enabled: false,
            handle: "triage_bot",
          },
        ],
        audience: {
          audience: "environment",
          whoCanMessage,
          updatedAt: "2026-12-12T08:30:00.000Z",
        },
        widenAudienceAfterProvider: "slack",
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");
      await user.click(
        await within(dialog).findByRole("switch", { name: "Slack" }),
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Telegram" }),
      );
      await user.click(
        await screen.findByRole("switch", { name: "Direct messages" }),
      );
      await user.click(screen.getByRole("button", { name: "Close Telegram" }));
      await user.click(
        await screen.findByRole("combobox", { name: "Who can message" }),
      );
      await user.click(
        await screen.findByRole("option", {
          name: pick,
        }),
      );

      await user.click(saveButton());
      await screen.findByText(/Couldn't save/);
      expect(opsOf(server, "audience.update")).toEqual([
        {
          op: "audience.update",
          write: {
            taskId: KEY.taskId,
            botOwnerKey: KEY.botOwnerKey,
            botChatId: KEY.botChatId,
            audience: sent,
            updatedAt: "2026-12-12T08:30:00.000Z",
          },
        },
      ]);
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { provider: "slack", enabled: true } },
      ]);

      await user.click(saveButton());
      await waitFor(() =>
        expect(opsOf(server, "channels.update")).toHaveLength(2),
      );
      expect(
        opsOf(server, "audience.update").map(
          (request) => request.write.updatedAt,
        ),
      ).toEqual(["2026-12-12T08:30:00.000Z", LATER]);
      expect(
        opsOf(server, "channels.update").map(
          (request) => request.write.provider,
        ),
      ).toEqual(["slack", "telegram"]);
      expect(opsOf(server, "channels.update")[1]).toMatchObject({
        write: { provider: "telegram", enabled: true },
      });
    },
  );

  it("offers anyone under Who can message for a bot on a team's computer", async () => {
    installHostDirectoryRows([
      sandboxHostEntry(HOST_ID, { id: "team-a", name: "Alpha" }),
    ]);
    onTestFinished(resetHostDirectoryRows);
    const server = createServer({
      channels: [ENABLED_SLACK],
      audience: {
        audience: "bot_access",
        whoCanMessage: "bot_access",
        updatedAt: LATER,
      },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    await user.click(
      await screen.findByRole("combobox", { name: "Who can message" }),
    );

    expect(
      await screen.findByRole("option", {
        name: "Anyone who can comment or post",
      }),
    ).toBeDefined();
  });

  it("requires the retained disabled Slack rules read before Save can reactivate the install", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [STORED],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("switch", { name: "Slack" }));
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await screen.findByText("Couldn't load Channels.");
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    expect(saveButton().disabled).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await within(screen.getByRole("dialog", { name: "Slack" })).findByRole(
      "button",
      { name: "Add channel" },
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );

    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: {
        provider: "slack",
        installKey: "T1",
        enabled: true,
      },
    });
  });

  it("recovers a lost Slack create, then removes its rule once before activation", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      options: [
        { key: "channel:C1", label: "general" },
        { key: "channel:C2", label: "random" },
      ],
      bindingCreateAnswerLost: true,
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Slack" })).getByRole(
        "button",
        {
          name: "Add channel",
        },
      ),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Add channel" })).getByRole(
        "button",
        { name: "#general" },
      ),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Slack" })).getByRole(
        "button",
        {
          name: "Add channel",
        },
      ),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Add channel" })).getByRole(
        "button",
        { name: "#random" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));

    await user.click(saveButton());
    await screen.findByText("Couldn't save Channels. Save again to retry.");
    expect(opsOf(server, "bindings.create")).toHaveLength(2);
    expect(server.state.bindings).toHaveLength(2);
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "bindings"],
      });
    });

    await waitFor(() => expect(server.state.bindings).toHaveLength(2));
    const storedScopes = server.state.bindings.map(
      (binding) => binding.scopeKey,
    );
    expect(new Set(storedScopes)).toEqual(
      new Set(["channel:C1", "channel:C2"]),
    );
    const removedRuleId = server.state.bindings.find(
      (row) => row.scopeKey === "channel:C1",
    )?.id;
    if (removedRuleId === undefined)
      throw new Error("#general rule was not recovered");
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await user.click(
      await screen.findByRole("button", {
        name: "Starts on for #general: Mention",
      }),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Slack" })).getByRole(
        "button",
        { name: "Remove #general" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await user.click(saveButton());

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(
      server.requests
        .filter(
          (request) =>
            request.op === "bindings.remove" ||
            request.op === "channels.update",
        )
        .map((request) => request.op),
    ).toEqual(["bindings.remove", "channels.update"]);
    expect(opsOf(server, "bindings.remove")).toHaveLength(1);
    expect(opsOf(server, "bindings.remove")[0]?.query.bindingId).toBe(
      removedRuleId,
    );
    expect(opsOf(server, "bindings.create")).toHaveLength(2);
  });

  it("draws the section for the bot's full key, and Save sends the edited channel and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    const rule = await openGeneralRule(user, dialog);
    expect(
      within(dialog).getByRole("region", { name: "Channels" }),
    ).not.toBeNull();
    expect(opsOf(server, "channels.list")).toEqual([
      { op: "channels.list", bot: KEY },
    ]);
    expect(saveButton().disabled).toBe(false);
    await user.click(
      within(rule).getByRole("checkbox", { name: "Every message" }),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...STORED,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("holds Save and the dialog open through a bindings outage, then sends the kept edit on Retry and closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    const rule = await openGeneralRule(user, dialog);
    await user.click(
      within(rule).getByRole("checkbox", { name: "Every message" }),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    expect(saveButton().disabled).toBe(false);
    await takeBindingsDown(server);

    await waitFor(() => expect(saveButton().disabled).toBe(true));
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    server.state.bindingsFailure = null;
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    const slackSheet = await screen.findByRole("dialog", { name: "Slack" });
    await within(slackSheet).findByText("Couldn't load Channels.");
    await user.click(within(slackSheet).getByRole("button", { name: "Retry" }));
    await within(slackSheet).findByRole("button", { name: "Add channel" });
    await user.click(screen.getByRole("button", { name: "Close Slack" }));

    const reopenedRule = await openGeneralRule(user, dialog);
    expect(
      isChecked(
        within(reopenedRule).getByRole("checkbox", { name: "Every message" }),
      ),
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    expect(opsOf(server, "bindings.update")).toEqual([
      {
        op: "bindings.update",
        binding: {
          ...STORED,
          triggers: [
            { kind: "thread_reply", parameters: {} },
            { kind: "mention", parameters: {} },
            { kind: "every_message", parameters: {} },
          ],
        },
      },
    ]);
  });

  it("keeps the dialog open and the edit when a channel write fails, and says which field", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      bindingUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    const rule = await openGeneralRule(user, dialog);
    await user.click(
      within(rule).getByRole("checkbox", { name: "Every message" }),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await user.click(saveButton());

    await screen.findByText("Couldn't save Channels. Save again to retry.");
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    const reopenedRule = await openGeneralRule(user, dialog);
    expect(
      isChecked(
        within(reopenedRule).getByRole("checkbox", { name: "Every message" }),
      ),
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("does not let a held Channels Save close a reopened dialog or erase its edit", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      bindingUpdateGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const firstDialog = await screen.findByRole("dialog");
    const rule = await openGeneralRule(user, firstDialog);
    await user.click(
      within(rule).getByRole("checkbox", { name: "Every message" }),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await user.click(saveButton());
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openBotSettings(EPIC_ID, BOT_ID, null, null));
    const reopened = await screen.findByRole("dialog");
    await user.click(within(reopened).getByRole("tab", { name: "Channels" }));
    await within(reopened).findByRole("region", { name: "Channels" });
    const reopenedRule = await openGeneralRule(user, reopened);
    const mention = within(reopenedRule).getByRole("checkbox", {
      name: "Mention",
    });
    await user.click(mention);
    expect(isChecked(mention)).toBe(false);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog", { name: "Slack" })).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(mention)).toBe(false);
  });
  it("does not let a Telegram claim outlive a closed and reopened bot dialog", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
      claimGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const firstDialog = await screen.findByRole("dialog");
    const channels = within(firstDialog).getByRole("region", {
      name: "Channels",
    });
    await user.click(
      within(channels).getByRole("button", { name: "Connect Telegram" }),
    );
    const telegram = await screen.findByRole("dialog", { name: "Telegram" });
    await user.click(
      within(telegram).getByRole("button", { name: "Create bot" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "channels.claim")).toHaveLength(1),
    );
    await user.click(screen.getByRole("button", { name: "Close Telegram" }));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openBotSettings(EPIC_ID, BOT_ID, null, null));
    const reopened = await screen.findByRole("dialog");
    await user.click(within(reopened).getByRole("tab", { name: "Channels" }));
    await within(reopened).findByRole("region", { name: "Channels" });
    const readsBeforeClaimAnswer = opsOf(server, "channels.list").length;

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(0));

    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(opsOf(server, "channels.list")).toHaveLength(readsBeforeClaimAnswer);
    const telegramButton = within(reopened).getByRole("button", {
      name: "Connect Telegram",
    });
    await user.click(telegramButton);
    const reopenedTelegram = await screen.findByRole("dialog", {
      name: "Telegram",
    });
    expect(
      within(reopenedTelegram).getByRole("button", { name: "Create bot" }),
    ).not.toBeNull();
  });
  it("draws no Channels and asks the server for nothing when the bot's record names no owner, and Name still edits", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, null, false, "profile");

    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    if (!(name instanceof HTMLInputElement)) throw new Error("Name");
    expect(name.value).toBe("Triage Bot");
    await user.type(name, " Two");

    expect(name.value).toBe("Triage Bot Two");
    expect(
      within(dialog).queryByRole("region", { name: "Channels" }),
    ).toBeNull();
    expect(saveButton().disabled).toBe(false);
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["a bot with an owner", OWNER_ID],
    ["a bot whose record names no owner", null],
  ])("shows no Slack interest control for %s", async (_name, ownerId) => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialogAtTab(
      server,
      ownerId,
      false,
      ownerId === null ? "profile" : "channels",
    );

    const dialog = await screen.findByRole("dialog");
    if (ownerId === null) {
      await within(dialog).findByRole("textbox", { name: "Name" });
      expect(
        within(dialog).queryByRole("region", { name: "Channels" }),
      ).toBeNull();
    } else {
      const channels = await within(dialog).findByRole("region", {
        name: "Channels",
      });
      await user.click(within(channels).getByRole("button", { name: "Slack" }));
      const slack = await screen.findByRole("dialog", { name: "Slack" });
      expect(within(slack).queryByText("I want this")).toBeNull();
      await user.click(screen.getByRole("button", { name: "Close Slack" }));
    }

    expect(within(dialog).queryByText("I want this")).toBeNull();
    expect(within(dialog).queryByText("Not available yet")).toBeNull();
  });
});

describe("a Save that lost to another writer in another workspace", () => {
  it("reads everything again, shows the workspace the server now answers for, and sends nothing about the rows it no longer lists", async () => {
    const other: ConnectorBindingWrite = {
      ...binding("b2", "channel:C3", [
        { kind: "thread_reply", parameters: {} },
        { kind: "mention", parameters: {} },
      ]),
      ...KEY,
      installKey: "T2",
    };
    const server: Server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED, other],
      listedInstall: "T1",
      options: [
        { key: "channel:C1", label: "general" },
        { key: "channel:C2", label: "random" },
        { key: "channel:C3", label: "third" },
      ],
      bindingUpdateFailure: { kind: "stale" },
      onBindingUpdateFailure: () => {
        server.state.channels = [{ ...ENABLED_SLACK, installKey: "T2" }];
        server.state.listedInstall = "T2";
      },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    const general = await openGeneralRule(user, dialog);
    await user.click(
      within(general).getByRole("checkbox", { name: "Every message" }),
    );
    const slack = screen.getByRole("dialog", { name: "Slack" });
    await user.click(
      within(slack).getByRole("button", { name: "Add channel" }),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Add channel" })).getByRole(
        "button",
        { name: "#random" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    const before = {
      channels: opsOf(server, "channels.list").length,
      bindings: opsOf(server, "bindings.list").length,
      audience: opsOf(server, "audience.get").length,
    };
    await user.click(saveButton());

    await screen.findByText("Couldn't save Channels. Save again to retry.");
    expect(opsOf(server, "channels.list").length).toBeGreaterThan(
      before.channels,
    );
    expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
      before.bindings,
    );
    expect(opsOf(server, "audience.get").length).toBeGreaterThan(
      before.audience,
    );
    await within(dialog).findByText(/Connection changed/);
    const discard = within(dialog).getByRole("button", {
      name: "Discard unavailable edits",
    });
    expect(saveButton().disabled).toBe(true);
    await user.click(discard);
    const refreshedSlack = await openSlackSheet(user, dialog);
    await within(refreshedSlack).findByRole("button", {
      name: "Starts on for #third: Mention",
    });
    expect(within(refreshedSlack).queryByText("general")).toBeNull();
    await user.click(
      within(refreshedSlack).getByRole("button", { name: "Add channel" }),
    );
    await user.click(
      within(screen.getByRole("dialog", { name: "Add channel" })).getByRole(
        "button",
        { name: "#random" },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    const sentBefore = server.requests.length;
    await user.click(saveButton());

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    const refreshedWrites = server.requests
      .slice(sentBefore)
      .filter(
        (request) =>
          request.op.startsWith("bindings.") && !request.op.endsWith(".list"),
      );
    expect(refreshedWrites.map((request) => request.op)).toEqual([
      "bindings.create",
    ]);
    expect(
      refreshedWrites.find((request) => request.op === "bindings.create"),
    ).toMatchObject({ binding: { scopeKey: "channel:C2", installKey: "T2" } });
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
    expect(
      opsOf(server, "bindings.create").map(
        (request) => request.binding.installKey,
      ),
    ).toEqual(["T1", "T2"]);
    expect(
      server.state.bindings.filter(
        (row) => row.scopeKey === "channel:C2" && row.installKey === "T2",
      ),
    ).toHaveLength(1);
    expect(server.state.bindings.find((row) => row.id === "b1")).toEqual(
      STORED,
    );
  });
});

describe("the Connectors visit a bot's Slack switch opens", () => {
  /** A bot without an app, whose Connect has to pass Slack's page first. */
  async function openVisit(
    user: UserEvent,
  ): Promise<{ readonly dialog: HTMLElement; readonly server: Server }> {
    connectorVisit.calls.length = 0;
    slackTrips.cancels.length = 0;
    const server = createServer({
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "discord", state: "not_connected" },
      ],
      slackApp: { state: "sign_in" },
      chatMentions: [],
      descriptors: [UNCONNECTED_GITHUB],
    });
    openDialog(server, OWNER_ID, false);
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("switch", { name: "Slack" }),
    );
    await screen.findByTestId("connector-settings-visit");
    expect(connectorVisit.calls.at(-1)).toMatchObject({
      intent: { catalogueId: "slack" },
      reconnect: true,
    });
    return { dialog, server };
  }

  it("sends one Connect for the same bot on the return, and the switch is on", async () => {
    const user = userEvent.setup();
    const { dialog, server } = await openVisit(user);
    expect(opsOf(server, "slack-app.connect")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Finish connection" }));

    await waitFor(() => {
      expect(
        isChecked(within(dialog).getByRole("switch", { name: "Slack" })),
      ).toBe(true);
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "slack-app.connect")).toEqual([
      { op: "slack-app.connect", bot: KEY },
    ]);
    expect(slackTrips.cancels[0]).not.toHaveBeenCalled();
  });

  it("is canceled once when it is closed, and the switch opens it again", async () => {
    const user = userEvent.setup();
    const { dialog } = await openVisit(user);

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.queryByTestId("connector-settings-visit")).toBeNull();
    expect(slackTrips.cancels).toHaveLength(1);
    expect(slackTrips.cancels[0]).toHaveBeenCalledOnce();
    await user.click(within(dialog).getByRole("switch", { name: "Slack" }));
    expect(
      await screen.findByTestId("connector-settings-visit"),
    ).not.toBeNull();
  });

  it("is canceled once when the bot's settings close under it", async () => {
    const user = userEvent.setup();
    await openVisit(user);

    act(() => closeBotSettings());

    await waitFor(() => {
      expect(screen.queryByTestId("connector-settings-visit")).toBeNull();
    });
    expect(slackTrips.cancels[0]).toHaveBeenCalledOnce();
  });

  it("is canceled once when another Connect takes its place", async () => {
    const user = userEvent.setup();
    const { dialog } = await openVisit(user);

    await user.click(
      within(dialog).getByRole("button", { name: "Connect Discord" }),
    );

    await waitFor(() => {
      expect(connectorVisit.calls.at(-1)).toMatchObject({
        intent: { catalogueId: "discord" },
        reconnect: false,
      });
    });
    expect(slackTrips.cancels[0]).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(slackTrips.cancels[0]).toHaveBeenCalledOnce();
  });
});
