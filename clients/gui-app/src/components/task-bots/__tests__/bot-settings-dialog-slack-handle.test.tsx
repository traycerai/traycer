import {
  setupUser,
  openSlackSheet,
  openGeneralRule,
} from "./bot-settings-dialog-channel-mocks";
import {
  OWNER_ID,
  STORED,
  dialogState,
  MENTIONED_JIRA,
  openDialogAtTab,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  chatMention,
  buttonOf,
  createServer,
  opsOf,
  isChecked,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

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

describe("Slack handle edits", () => {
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
    const user = setupUser();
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

  it("sends a typed handle on Escape, and a typed emoji name when its menu closes", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
    });
    const user = setupUser();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const dialog = await screen.findByRole("dialog");
    const sheet = await openSlackSheet(user, dialog);
    await user.click(
      within(sheet).getByRole("button", { name: "Edit handle" }),
    );
    const handle = within(sheet).getByRole("textbox", { name: "Handle" });
    await user.clear(handle);
    await user.paste("night-watch");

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
      const user = setupUser();
      openDialogAtTab(server, OWNER_ID, false, "channels");
      const dialog = await screen.findByRole("dialog");
      const sheet = await openSlackSheet(user, dialog);
      await within(sheet).findByRole("button", { name: "Remove #general" });
      await user.click(
        within(sheet).getByRole("button", { name: "Edit handle" }),
      );
      const handle = within(sheet).getByRole("textbox", { name: "Handle" });
      await user.clear(handle);
      await user.paste("night-watch");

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
      const user = setupUser();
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
    const user = setupUser();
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
    const user = setupUser();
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
      const user = setupUser();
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

  it("retires a handle still being typed if Slack alone fails and saves Teams", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      chatMentions: [chatMention("teams")],
    });
    const user = setupUser();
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
});
