import {
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  BOT_ID,
  KEY,
  STORED,
  dialogState,
  openDialog,
  MENTIONED_JIRA,
  openDialogAtTab,
  saveButton,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  ENABLED_TELEGRAM,
  UNCONNECTED_GITHUB,
  NOT_CONNECTED_SLACK,
  binding,
  chatMention,
  buttonOf,
  createServer,
  opsOf,
  isChecked,
  type Server,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { GITLAB_EVENTS } from "@/components/task-bots/bot-channels/gitlab/__tests__/gitlab-test-support";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  installPhoneViewport,
  resizePhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";
import { connectorVisit } from "./connector-settings-visit-mock";
import {
  resetSlackPage,
  slackPage,
} from "@/components/task-bots/bot-channels/__tests__/slack-page-mock";

setupDialogChannelsHooks();

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    getToasts: vi.fn(() => []),
  },
}));

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
});

// The services' own pages, which need the host runtime this window does not
// mount.
vi.mock(
  "@/hooks/bot-connectors/use-slack-page",
  () => import("@/components/task-bots/bot-channels/__tests__/slack-page-mock"),
);
vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () =>
    import("@/components/task-bots/bot-channels/__tests__/discord-page-mock"),
);

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () => import("./connector-settings-visit-mock"),
);

async function openSlackSheet(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  await user.click(within(dialog).getByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: "Slack" });
}

/** Slack's handle field, holding `text` that has not been sent. */
async function typeHandle(
  user: UserEvent,
  dialog: HTMLElement,
  text: string,
): Promise<HTMLElement> {
  const sheet = await openSlackSheet(user, dialog);
  await user.click(within(sheet).getByRole("button", { name: "Edit handle" }));
  const handle = within(sheet).getByRole("textbox", { name: "Handle" });
  await user.clear(handle);
  await user.type(handle, text);
  return handle;
}

/** A mouse button goes down on `element`, and no release follows. */
function pressDown(element: HTMLElement, button: number): void {
  fireEvent.pointerDown(element, { button });
  fireEvent.mouseDown(element, { button });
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

describe("a press waiting for a Jira name check", () => {
  async function editJira() {
    const gate = Promise.withResolvers<void>();
    onTestFinished(() => gate.resolve());
    const server = createServer({
      channels: [ENABLED_SLACK],
      descriptors: [
        MENTIONED_JIRA,
        {
          ...UNCONNECTED_GITHUB,
          installs: [{ installKey: "GH1", accountDisplayName: "Acme" }],
        },
      ],
      mentions: [
        {
          provider: "jira",
          state: "everywhere",
          scopes: [],
          names: [
            {
              installKey: "L1",
              scopeKey: null,
              mentionName: "Reviewer",
              workspaceKey: "a".repeat(64),
              workspaceLabel: "Acme",
              followsDisplayName: false,
            },
          ],
        },
        { provider: "github", state: "everywhere", scopes: [] },
      ],
      chatMentions: [chatMention("teams")],
      nameCheckGate: gate.promise,
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByRole("button", { name: "Jira" }));
    const jira = within(await screen.findByRole("dialog", { name: "Jira" }));
    await user.click(jira.getByRole("button", { name: "Edit mention name" }));
    const field = await jira.findByRole("textbox", { name: "Mention name" });
    await user.clear(field);
    await user.type(field, "Night Watch");
    const checked = () =>
      waitFor(() =>
        expect(opsOf(server, "mention-name.check")).toHaveLength(1),
      );
    const answer = async () => {
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await writesSettled();
    };
    const retire = async (
      outcome: "retry" | "unread" | "both unread" | "profile",
      read: "mentions" | "descriptors",
    ) => {
      await checked();
      const { mentions, descriptors } = server.state;
      if (read === "descriptors") {
        server.state.descriptors = descriptors.filter(
          ({ provider }) => provider !== "jira",
        );
        server.state.descriptorsFailed = ["jira"];
      } else {
        server.state.mentions = mentions.filter(
          ({ provider }) => provider !== "jira",
        );
        server.state.mentionsFailed = ["jira"];
        if (outcome === "both unread") {
          server.state.mentionsFailed.push("teams");
          server.state.chatMentions = [];
        }
      }
      await act(() =>
        dialogState.queryClient.invalidateQueries({
          queryKey: ["bot-connector-settings", read],
        }),
      );
      if (outcome !== "profile") await screen.findByText("Couldn't load Jira.");
      await screen.findByText("Couldn't save Mention name.");
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
      if (outcome === "retry") {
        server.state.mentions = mentions;
        server.state.mentionsFailed = [];
        server.state.descriptors = descriptors;
        server.state.descriptorsFailed = [];
        await user.click(dialog.getByRole("button", { name: "Retry" }));
        await dialog.findByRole("switch", { name: "Jira" });
      }
    };
    return { user, server, dialog, checked, answer, retire };
  }

  describe.each(["mentions", "descriptors"] as const)(
    "after a failed %s read",
    (read) => {
      it.each([
        { close: "X", retry: false },
        { close: "Escape", retry: false },
        { close: "X", retry: true },
        { close: "Escape", retry: true },
      ])(
        "sends Teams before the check answers when closed by $close (retry $retry)",
        async ({ close, retry }) => {
          const { user, server, dialog, retire, answer } = await editJira();
          await user.click(dialog.getByRole("switch", { name: "Teams" }));
          await retire(retry ? "retry" : "unread", read);
          if (close === "X")
            await user.click(dialog.getByRole("button", { name: "Close" }));
          else await user.keyboard("{Escape}");
          await waitFor(() =>
            expect(useBotSettingsDialogStore.getState().target).toBeNull(),
          );
          expect(opsOf(server, "mentions.update")).toMatchObject([
            { write: { provider: "teams", scopeKeys: [] } },
          ]);
          await answer();
          expect(opsOf(server, "mentions.update")).toHaveLength(1);
          expect(opsOf(server, "mention-name.update")).toEqual([]);
        },
      );
    },
  );

  it.each([
    { retry: false, refused: false },
    { retry: true, refused: false },
    { retry: true, refused: true },
  ])(
    "sends the held Teams switch once after Jira fails (retry $retry, late refusal $refused)",
    async ({ retry, refused }) => {
      const { user, server, dialog, retire, answer } = await editJira();
      if (refused)
        server.state.mentionNameCheckFailureByInstall.L1 = {
          kind: "mention_taken",
        };
      await user.click(dialog.getByRole("switch", { name: "Teams" }));
      await retire(retry ? "retry" : "unread", "mentions");
      await answer();
      await waitFor(() =>
        expect(opsOf(server, "mentions.update")).toMatchObject([
          { write: { provider: "teams", scopeKeys: [] } },
        ]),
      );
      await writesSettled();
      expect(opsOf(server, "mention-name.update")).toEqual([]);
      expect(isChecked(dialog.getByRole("switch", { name: "Teams" }))).toBe(
        false,
      );
    },
  );

  it("opens the requested Slack panel after Jira is retired", async () => {
    const { user, server, dialog, retire, answer } = await editJira();
    await user.click(dialog.getByRole("button", { name: "Slack" }));
    await retire("unread", "mentions");
    await screen.findByRole("dialog", { name: "Slack" });
    await answer();
    expect(screen.getByRole("dialog", { name: "Slack" })).toBeTruthy();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("opens Profile as soon as Jira is retired and shows the unsaved name there", async () => {
    const { user, server, dialog, retire, answer } = await editJira();
    await user.click(dialog.getByRole("tab", { name: "Profile" }));
    await retire("profile", "mentions");
    await dialog.findByRole("textbox", { name: "Name" });
    await answer();
    expect(dialog.getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("rechecks Teams before releasing the switch held by Jira", async () => {
    const { user, server, dialog, retire, answer } = await editJira();
    await user.click(dialog.getByRole("switch", { name: "Teams" }));
    await retire("both unread", "mentions");
    await answer();
    await screen.findByText("Couldn't load Teams.");
    expect(opsOf(server, "mentions.update")).toEqual([]);
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("keeps Jira closed after Retry when the old check refuses its name", async () => {
    const { user, server, retire, answer } = await editJira();
    server.state.mentionNameCheckFailureByInstall.L1 = {
      kind: "mention_taken",
    };
    await user.click(screen.getByRole("button", { name: "Close Jira" }));
    await retire("retry", "mentions");
    await answer();
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("leaves the switch and panel alone when Jira refuses the live name", async () => {
    const { user, server, dialog, checked, answer } = await editJira();
    server.state.mentionNameCheckFailureByInstall.L1 = {
      kind: "mention_taken",
    };
    await user.click(dialog.getByRole("switch", { name: "Teams" }));
    await checked();
    await answer();
    await screen.findByText("Taken in Jira · Traycer");
    expect(isChecked(dialog.getByRole("switch", { name: "Teams" }))).toBe(true);
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });
});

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
      await within(dialog).findByRole("button", { name: "Add to Slack" }),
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
      within(returnedDialog).getByRole("tab", { name: /^Profile/ }),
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

  // Connectors says who can connect the service.
  it.each([
    { name: "Slack", catalogueId: "slack" },
    { name: "GitLab", catalogueId: "gitlab" },
  ])(
    "opens Connectors on $name for an owner who may not change connectors",
    async ({ name, catalogueId }) => {
      connectorVisit.calls.length = 0;
      const server = createServer({
        channels: [NOT_CONNECTED_SLACK],
        descriptors: [GITLAB_EVENTS],
        gitlab: { connection: null, bot: null },
        mayChange: false,
        canEditMentions: false,
      });
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const add = await screen.findByRole("button", { name: `Add to ${name}` });
      await waitFor(() => expect(add).toHaveProperty("disabled", false));

      await userEvent.setup().click(add);

      expect(
        await screen.findByTestId("connector-settings-visit"),
      ).toBeTruthy();
      expect(connectorVisit.calls.at(-1)?.intent).toMatchObject({
        catalogueId,
      });
    },
  );

  it("keeps a Profile draft while switching tabs, and Cancel puts it back with no writes", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "profile");

    const dialog = await screen.findByRole("dialog");
    const profile = within(dialog).getByRole("tab", { name: /^Profile/ });
    expect(profile.getAttribute("aria-selected")).toBe("true");
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Release captain" } });

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    await within(dialog).findByRole("region", { name: "Channels" });
    await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));
    await within(dialog).findByRole("region", { name: "Triggers" });
    await user.click(within(dialog).getByRole("tab", { name: /^Profile/ }));

    expect(
      within(dialog).getByRole("textbox", { name: "Name" }),
    ).toHaveProperty("value", "Release captain");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(
      within(dialog).getByRole("textbox", { name: "Name" }),
    ).toHaveProperty("value", "Triage Bot");
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "channels.update")).toEqual([]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
    expect(opsOf(server, "bindings.state")).toEqual([]);
  });

  it("sends a Telegram setting as it is changed", async () => {
    const server = createServer({ channels: [ENABLED_TELEGRAM] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("switch", { name: "Telegram" }),
    );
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

  it("holds Channels' controls off while a change is sent, so the next one waits for it", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK, ENABLED_TELEGRAM],
    });
    server.state.channelUpdateGate = gate.promise;
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    const slack = await within(dialog).findByRole("switch", { name: "Slack" });
    await user.click(slack);
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(buttonOf(slack).disabled).toBe(true);
    const telegram = within(dialog).getByRole("switch", { name: "Telegram" });
    const telegramRemoveOff = async () => {
      await user.click(
        within(dialog).getByRole("button", { name: "More for Telegram" }),
      );
      const remove = await screen.findByRole("menuitem", { name: "Remove" });
      const off = remove.getAttribute("aria-disabled") === "true";
      await user.keyboard("{Escape}");
      return off;
    };
    expect(buttonOf(telegram).disabled).toBe(true);
    expect(await telegramRemoveOff()).toBe(true);
    await user.click(telegram);
    expect(opsOf(server, "channels.update")).toHaveLength(1);

    server.state.channelUpdateGate = null;
    gate.resolve();
    await waitFor(() => expect(buttonOf(telegram).disabled).toBe(false));
    expect(await telegramRemoveOff()).toBe(false);
    await user.click(telegram);

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { provider: "slack" } },
        { write: { provider: "telegram" } },
      ]),
    );
  });

  it("keeps a refused handle and its reason, and does not send it again with the next change", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      descriptors: [MENTIONED_JIRA],
      mentions: [{ provider: "jira", state: "everywhere", scopes: [] }],
      chatMentions: [],
      channelUpdateFailure: {
        kind: "channel_refused",
        code: "paid_plan_required",
      },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    const sheet = await openSlackSheet(user, dialog);
    await user.click(
      within(sheet).getByRole("button", { name: "Edit handle" }),
    );
    const handle = within(sheet).getByRole("textbox", { name: "Handle" });
    await user.clear(handle);
    await user.type(handle, "night-watch{Enter}");
    await screen.findByText("A paid Slack plan is required.");
    await writesSettled();
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    server.state.channelUpdateFailure = null;

    await user.click(
      await within(dialog).findByRole("switch", { name: "Jira" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    await writesSettled();

    expect(opsOf(server, "channels.update")).toMatchObject([
      { write: { provider: "slack", handle: "night-watch" } },
    ]);
    const reopened = await openSlackSheet(user, dialog);
    expect(screen.getByText("A paid Slack plan is required.")).toBeTruthy();
    const editor = within(reopened).queryByRole("button", {
      name: "Edit handle",
    });
    if (editor !== null) await user.click(editor);
    expect(
      within(reopened).getByRole("textbox", { name: "Handle" }),
    ).toHaveProperty("value", "night-watch");
  });

  it('does not send "Only in" with no place picked, and sends another change beside it', async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      descriptors: [MENTIONED_JIRA],
      mentions: [{ provider: "jira", state: "everywhere", scopes: [] }],
      chatMentions: [],
      options: [{ key: "project:1", label: "Web" }],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "Jira" }),
    );
    const jira = await screen.findByRole("dialog", { name: "Jira" });
    const place = await within(jira).findByRole("button", {
      name: "Web",
    });
    await user.click(place);
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    await writesSettled();
    await waitFor(() => expect(buttonOf(place).disabled).toBe(false));
    // Unticking the only place leaves "Only in" with none.
    await user.click(place);
    await writesSettled();
    expect(opsOf(server, "mentions.update")).toHaveLength(1);

    await user.click(within(dialog).getByRole("switch", { name: "Slack" }));

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    await writesSettled();
    expect(opsOf(server, "mentions.update")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: "Jira" }));
    const again = await screen.findByRole("dialog", { name: "Jira" });
    expect(
      within(again)
        .getByRole("button", { name: "Web" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("sends nothing with no event left to start on, and shows the stored pick when the menu opens again", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const rule = await openGeneralRule(user, dialog);

    await user.click(within(rule).getByRole("checkbox", { name: "Mention" }));

    expect(within(rule).getByText("Pick at least one.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await writesSettled();
    expect(opsOf(server, "bindings.update")).toEqual([]);
    const again = await openGeneralRule(user, dialog);
    expect(
      isChecked(within(again).getByRole("checkbox", { name: "Mention" })),
    ).toBe(true);
    expect(screen.queryByText("Pick at least one.")).toBeNull();
  });

  it("sends a typed handle on Escape, and a typed emoji name when its menu closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const sheet = await openSlackSheet(user, dialog);
    await user.click(
      within(sheet).getByRole("button", { name: "Edit handle" }),
    );
    const handle = within(sheet).getByRole("textbox", { name: "Handle" });
    await user.clear(handle);
    await user.type(handle, "night-watch");

    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { handle: "night-watch" } },
      ]),
    );
    await writesSettled();

    const rule = await openGeneralRule(user, dialog);
    await user.click(within(rule).getByRole("checkbox", { name: "Emoji" }));
    await user.type(
      within(rule).getByRole("textbox", { name: "Emoji" }),
      "tada",
    );
    expect(opsOf(server, "bindings.update")).toEqual([]);

    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toMatchObject([
        {
          binding: {
            triggers: [
              { kind: "thread_reply" },
              { kind: "mention" },
              { kind: "reaction", parameters: { emoji: "tada" } },
            ],
          },
        },
      ]),
    );
  });

  it.each([
    {
      name: "another service's switch",
      op: "mentions.update" as const,
      control: () => screen.getByRole("switch", { name: "Jira" }),
    },
    {
      name: "Remove #general",
      op: "bindings.remove" as const,
      control: () => screen.getByRole("button", { name: "Remove #general" }),
    },
  ])(
    "sends a typed handle and the press on $name right after it",
    async ({ op, control }) => {
      const server = createServer({
        channels: [ENABLED_SLACK],
        bindings: [STORED],
        descriptors: [MENTIONED_JIRA],
        mentions: [{ provider: "jira", state: "everywhere", scopes: [] }],
        chatMentions: [],
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");
      const sheet = await openSlackSheet(user, dialog);
      await within(sheet).findByRole("button", { name: "Remove #general" });
      await user.click(
        within(sheet).getByRole("button", { name: "Edit handle" }),
      );
      const handle = within(sheet).getByRole("textbox", { name: "Handle" });
      await user.clear(handle);
      await user.type(handle, "night-watch");

      await user.click(control());

      await waitFor(() => expect(opsOf(server, op)).toHaveLength(1));
      await writesSettled();
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { provider: "slack", handle: "night-watch" } },
      ]);
    },
  );

  it.each([
    {
      name: "a right-click",
      press: (element: HTMLElement) => {
        pressDown(element, 2);
        fireEvent.contextMenu(element);
      },
    },
    {
      name: "a Ctrl+click on a Mac",
      press: (element: HTMLElement) => {
        pressDown(element, 0);
        fireEvent.contextMenu(element);
      },
    },
    {
      name: "a middle-button press",
      press: (element: HTMLElement) => pressDown(element, 1),
    },
    {
      name: "a press that ends in another window",
      press: (element: HTMLElement) => {
        pressDown(element, 0);
        fireEvent.blur(window);
      },
    },
  ])(
    "sends a change made after $name whose release never comes",
    async ({ press }) => {
      const server = createServer({ channels: [ENABLED_SLACK] });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");
      const handle = await typeHandle(user, dialog, "night-watch");

      press(handle);
      await user.keyboard("{Enter}");

      await waitFor(() =>
        expect(opsOf(server, "channels.update")).toMatchObject([
          { write: { handle: "night-watch" } },
        ]),
      );
    },
  );

  it("holds a change back while the main button is down, until its release", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const handle = await typeHandle(user, dialog, "night-watch");

    pressDown(handle, 0);
    await user.keyboard("{Enter}");
    // A write counts as soon as it is made, so none has been.
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(opsOf(server, "channels.update")).toEqual([]);

    fireEvent.pointerUp(handle, { button: 0 });

    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toMatchObject([
        { write: { handle: "night-watch" } },
      ]),
    );
  });

  it.each([
    {
      name: "says in a toast that a handle was refused",
      failure: { kind: "channel_refused", code: "handle_taken" } as const,
      said: [["Couldn't save Handle."]],
    },
    {
      name: "says nothing of a handle that was saved",
      failure: null,
      said: [],
    },
  ])("$name after the window closed", async ({ failure, said }) => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateGate: gate.promise,
      channelUpdateFailure: failure,
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await typeHandle(user, dialog, "night-watch{Enter}");
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );

    // The first Escape waits for the write; the second closes at once.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.error).not.toHaveBeenCalled();

    act(() => gate.resolve());
    await writesSettled();

    expect(vi.mocked(toast.error).mock.calls).toEqual(said);
  });

  it.each([
    { name: "a taken handle", stored: ENABLED_SLACK, renames: true },
    { name: "a refused switch-on", stored: DISABLED_SLACK, renames: false },
  ])(
    "opens Slack's menu on the reason after $name, with focus in the field",
    async ({ stored, renames }) => {
      const server = createServer({
        channels: [stored],
        channelUpdateFailure: {
          kind: "channel_refused",
          code: "handle_taken",
        },
      });
      const user = userEvent.setup();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");
      if (renames) {
        const sheet = await openSlackSheet(user, dialog);
        await user.click(
          within(sheet).getByRole("button", { name: "Edit handle" }),
        );
        const handle = within(sheet).getByRole("textbox", { name: "Handle" });
        await user.clear(handle);
        await user.type(handle, "night-watch{Enter}");
      } else {
        const slack = within(dialog).getByRole("switch", { name: "Slack" });
        await waitFor(() => expect(buttonOf(slack).disabled).toBe(false));
        await user.click(slack);
      }

      await screen.findByText("That handle is taken in Slack.");
      await writesSettled();
      const menu = screen.getByRole("dialog", { name: "Slack" });
      expect(document.activeElement).toBe(
        within(menu).getByRole("textbox", { name: "Handle" }),
      );
      // The open window says it itself.
      expect(toast.error).not.toHaveBeenCalled();
      // The row shows what is stored: the old handle, or Slack still off.
      expect(within(dialog).queryByText("@triage-bot") !== null).toBe(renames);
      expect(
        isChecked(within(dialog).getByRole("switch", { name: "Slack" })),
      ).toBe(renames);
    },
  );

  it("sends nothing later after a mention name fails beside a mentions change", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      descriptors: [MENTIONED_JIRA],
      mentions: [
        {
          provider: "jira",
          state: "everywhere",
          scopes: [],
          names: [
            {
              installKey: "L1",
              scopeKey: null,
              mentionName: "Reviewer",
              workspaceKey: "a".repeat(64),
              workspaceLabel: "Acme",
              followsDisplayName: false,
            },
          ],
        },
      ],
      chatMentions: [],
      options: [{ key: "project:1", label: "Web" }],
      mentionNameUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "Jira" }),
    );
    const jira = await screen.findByRole("dialog", { name: "Jira" });
    const place = await within(jira).findByRole("button", {
      name: "Web",
    });
    await user.click(
      within(jira).getByRole("button", { name: "Edit mention name" }),
    );
    const field = await within(jira).findByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() => expect(field).toHaveProperty("value", "Reviewer"));
    await user.clear(field);
    await user.type(field, "Night Watch");

    await user.click(place);
    expect(opsOf(server, "mentions.update")).toEqual([]);
    await user.type(field, "{Enter}");

    await screen.findByText(/^Couldn't save/);
    await writesSettled();
    const sent = () => [
      opsOf(server, "mention-name.update").length,
      opsOf(server, "mentions.update").length,
    ];
    expect(sent()).toEqual([1, 0]);
    // The stored name is back, so the menu closes.
    expect(within(jira).getByText("@traycerai Reviewer")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Close Jira" }));
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
    await user.click(within(dialog).getByRole("switch", { name: "Slack" }));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    await writesSettled();
    expect(sent()).toEqual([1, 0]);
  });

  it("retires a handle still being typed if Slack alone fails and saves Teams", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      chatMentions: [chatMention("teams")],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Slack" });
    const sheet = await openSlackSheet(user, dialog);
    await user.click(
      within(sheet).getByRole("button", { name: "Edit handle" }),
    );
    const field = within(sheet).getByRole("textbox", { name: "Handle" });
    await user.type(field, "-new");
    server.state.channels = [];
    server.state.channelsFailed = ["slack"];
    await act(() => dialogState.queryClient.invalidateQueries());
    await screen.findByText("Couldn't load Slack.");
    await screen.findByText("Couldn't save Channels.");
    await writesSettled();
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Slack" })).toBeNull();
    await user.click(within(dialog).getByRole("switch", { name: "Teams" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    await writesSettled();
    expect(opsOf(server, "channels.update")).toEqual([]);
    await waitFor(() =>
      expect(screen.queryByText("Couldn't save Channels.")).toBeNull(),
    );
  });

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
    const slack = within(dialog).getByRole("switch", { name: "Slack" });
    await waitFor(() => expect(slack.hasAttribute("disabled")).toBe(true));
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await screen.findByText("Couldn't load Channels.");

    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(slack.hasAttribute("disabled")).toBe(false));
    expect(opsOf(server, "channels.update")).toEqual([]);
    await user.click(slack);
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(opsOf(server, "channels.update")[0]).toMatchObject({
      write: { provider: "slack", installKey: "T2", enabled: true },
    });
    expect(opsOf(server, "bindings.update")).toEqual([]);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
  });

  it("cannot turn Slack on while the retained rules failed to load", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [STORED],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await screen.findByText("Couldn't load Channels.");
    const slack = within(dialog).getByRole("switch", { name: "Slack" });
    expect(slack.hasAttribute("disabled")).toBe(true);
    await user.click(slack);
    expect(opsOf(server, "channels.update")).toEqual([]);

    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(slack.hasAttribute("disabled")).toBe(false));
    await user.click(slack);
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
    const addChannel = async (name: string): Promise<void> => {
      await user.click(
        within(screen.getByRole("dialog", { name: "Slack" })).getByRole(
          "button",
          { name: "Add channel" },
        ),
      );
      await user.click(
        within(screen.getByRole("dialog", { name: "Add channel" })).getByRole(
          "button",
          { name },
        ),
      );
    };

    await addChannel("#general");
    await screen.findByText("Couldn't save Channels.");
    await writesSettled();
    expect(opsOf(server, "channels.update")).toEqual([]);
    const removedRuleId = server.state.bindings.find(
      (row) => row.scopeKey === "channel:C1",
    )?.id;
    if (removedRuleId === undefined)
      throw new Error("#general rule was not recovered");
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
    await waitFor(() =>
      expect(opsOf(server, "bindings.remove")).toHaveLength(1),
    );
    await writesSettled();
    await addChannel("#random");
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
    expect(server.state.bindings.map((row) => row.scopeKey)).toEqual([
      "channel:C2",
    ]);
  });

  it("draws the section for the bot's full key, and sends a ticked rule at once with the window open", async () => {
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
    await user.click(
      within(rule).getByRole("checkbox", { name: "Every message" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );
    await writesSettled();

    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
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

  it("puts the previous project selection back when Jira refuses the change", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [MENTIONED_JIRA],
      mentions: [{ provider: "jira", state: "everywhere", scopes: [] }],
      options: [{ key: "project:1", label: "Web" }],
      mentionsUpdateFailure: { kind: "not_found" },
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const openJira = async () => {
      await user.click(
        await within(dialog).findByRole("button", { name: "Jira" }),
      );
      return screen.findByRole("dialog", { name: "Jira" });
    };
    const menu = await openJira();
    await user.click(await within(menu).findByRole("button", { name: "Web" }));
    await screen.findByText("Couldn't save Channels.");
    await writesSettled();
    expect(opsOf(server, "mentions.update")).toHaveLength(1);
    await user.keyboard("{Escape}");
    const reopened = await openJira();
    expect(
      within(reopened)
        .getByRole("button", { name: "Web" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("puts a rule back and says which field when a channel write fails", async () => {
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
    await screen.findByText("Couldn't save Channels.");
    await writesSettled();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    await user.click(screen.getByRole("button", { name: "Close Slack" }));
    const reopenedRule = await openGeneralRule(user, dialog);
    expect(
      isChecked(
        within(reopenedRule).getByRole("checkbox", { name: "Every message" }),
      ),
    ).toBe(false);
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
  });

  it("does not let an earlier window's held write close a reopened window or end its own write", async () => {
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
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(1),
    );

    // The first Escape waits for the write; the second closes at once.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeNull();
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
    const second = Promise.withResolvers<void>();
    server.state.bindingUpdateGate = second.promise;
    await user.click(mention);
    await waitFor(() =>
      expect(opsOf(server, "bindings.update")).toHaveLength(2),
    );
    expect(isChecked(mention)).toBe(false);

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(dialogState.queryClient.isMutating()).toBe(1));

    expect(screen.getByRole("dialog", { name: "Slack" })).not.toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
    expect(isChecked(mention)).toBe(false);
    expect(mention).toHaveProperty("disabled", true);

    await act(async () => {
      second.resolve();
      await second.promise;
    });
    await writesSettled();
  });
  it("connects Telegram from the list of services and draws the connected row", async () => {
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const channels = within(dialog).getByRole("region", { name: "Channels" });

    await user.click(
      await within(channels).findByRole("button", { name: "Add to Telegram" }),
    );
    await screen.findByRole("img", {
      name: "Scan to create your Telegram bot",
    });
    expect(within(channels).getByText("Waiting for Telegram")).not.toBeNull();

    server.state.telegram = telegramRead(telegramConnected({}));
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "telegram"],
      });
    });

    expect(await within(channels).findByText("@triage_bot")).not.toBeNull();
    expect(
      within(channels).getByRole("button", { name: "Open in Telegram" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("img", { name: "Scan to create your Telegram bot" }),
    ).toBeNull();
  });
  it("shows someone else's bot in Telegram, with only Open in Telegram", async () => {
    dialogState.ownedByViewer = false;
    const server = createServer({
      channelsFailure: { kind: "not_found" },
      descriptorsFailure: { kind: "not_found" },
      mentionsFailure: { kind: "not_found" },
      telegram: { ...telegramRead(telegramConnected({})), canEdit: false },
    });
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");

    const channels = await within(dialog).findByRole("region", {
      name: "Channels",
    });
    expect(within(channels).getByText("@triage_bot")).not.toBeNull();
    expect(within(channels).getAllByRole("button")).toEqual([
      within(channels).getByRole("button", { name: "Open in Telegram" }),
    ]);
    expect(within(channels).queryByRole("switch")).toBeNull();
    expect(within(dialog).queryByText("Couldn't load Channels.")).toBeNull();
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
    const before = {
      channels: opsOf(server, "channels.list").length,
      bindings: opsOf(server, "bindings.list").length,
    };
    await user.click(
      within(general).getByRole("checkbox", { name: "Every message" }),
    );

    await screen.findByText("Couldn't save Channels.");
    await writesSettled();
    expect(opsOf(server, "channels.list").length).toBeGreaterThan(
      before.channels,
    );
    expect(opsOf(server, "bindings.list").length).toBeGreaterThan(
      before.bindings,
    );
    const close = screen.queryByRole("button", { name: "Close Slack" });
    if (close !== null) await user.click(close);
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
    await waitFor(() =>
      expect(opsOf(server, "bindings.create")).toHaveLength(1),
    );
    await writesSettled();
    expect(opsOf(server, "bindings.create")).toMatchObject([
      { binding: { scopeKey: "channel:C2", installKey: "T2" } },
    ]);
    expect(opsOf(server, "bindings.update")).toHaveLength(1);
    expect(opsOf(server, "bindings.remove")).toEqual([]);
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

describe("the bot settings dialog's Slack row", () => {
  beforeEach(() => {
    resetSlackPage();
  });

  it("sends Connect once more when Slack's page answers, and shows the app", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      slackApp: { state: "sign_in" },
      onSlackAppConnect: () =>
        slackPage.trips.length === 0
          ? { state: "sign_in" }
          : {
              state: "connected",
              installKey: "22222222-2222-4222-8222-222222222222",
              name: "Triage Bot",
              openUrl: "https://slack.com/app_redirect?app=A1",
            },
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "Add to Slack" }),
    );
    await waitFor(() => expect(slackPage.trips).toHaveLength(1));
    const [trip] = slackPage.trips;

    act(() => trip.onEnd("connected", false));

    expect(
      await within(dialog).findByRole("button", { name: "More for Slack" }),
    ).not.toBeNull();
    await writesSettled();
    expect(opsOf(server, "slack-app.connect")).toEqual([
      { op: "slack-app.connect", bot: KEY },
      { op: "slack-app.connect", bot: KEY },
    ]);
  });

  it("opens Profile with Name focused from Rename", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "none", refusal: "name_needs_latin" },
    });
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, false);
    const dialog = await screen.findByRole("dialog");

    await user.click(
      await within(dialog).findByRole("button", { name: "Rename" }),
    );

    expect(
      within(dialog)
        .getByRole("tab", { name: "Profile" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.activeElement).toBe(
      within(dialog).getByRole("textbox", { name: "Name" }),
    );
  });
});
