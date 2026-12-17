import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { SENTRY_DESCRIPTOR } from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  createServer,
  DISABLED_SLACK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  HOST_ID,
  OWNER_ID,
  KEY,
  openDialog,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

setupDialogChannelsHooks();

beforeEach(() => {
  resetNegotiatedStreamVersions();
  useComposerDraftStore
    .getState()
    .replaceDraft(
      { epicId: KEY.taskId, chatId: KEY.botChatId },
      { type: "doc", content: [] },
      null,
    );
});

afterEach(() => {
  resetNegotiatedStreamVersions();
});

function negotiateChatSubscribe(minor: number): void {
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([["chat.subscribe", { major: 1, minor }]]),
  );
}

function openTriggers(): void {
  const server = createServer({
    channels: [DISABLED_SLACK],
    bindings: [],
    descriptors: [SENTRY_DESCRIPTOR],
  });
  openDialog(server, OWNER_ID, false);
}

describe("Ask in chat from bot triggers", () => {
  it("opens the bot chat with the prompt and comes before Add by hand", async () => {
    const user = userEvent.setup();
    negotiateChatSubscribe(CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR);
    openTriggers();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));

    const ask = await within(dialog).findByRole("button", {
      name: "Ask in chat",
    });
    const add = within(dialog).getByRole("button", { name: "Add by hand" });
    expect(
      Boolean(
        ask.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    await user.click(ask);

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
    const draft = readComposerDraftSnapshot({
      epicId: KEY.taskId,
      chatId: KEY.botChatId,
    });
    expect(draft.content).toMatchObject({
      content: [
        {
          content: [{ text: "Add a trigger: " }],
          type: "paragraph",
        },
      ],
      type: "doc",
    });
  });

  it("keeps Ask in chat disabled when settings contain unsaved edits", async () => {
    const user = userEvent.setup();
    negotiateChatSubscribe(CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR);
    openTriggers();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Release captain" },
    });
    await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));

    const ask = await within(dialog).findByRole("button", {
      name: "Ask in chat",
    });
    expect(ask).toHaveProperty("disabled", true);
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
  });

  it("keeps Add by hand available on 1.61 without closing or seeding the bot chat", async () => {
    const user = userEvent.setup();
    negotiateChatSubscribe(CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR - 1);
    openTriggers();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));

    expect(
      within(dialog).queryByRole("button", { name: "Ask in chat" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Add by hand" }),
    ).toBeTruthy();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(
      readComposerDraftSnapshot({
        epicId: KEY.taskId,
        chatId: KEY.botChatId,
      }).content,
    ).toMatchObject({ content: [], type: "doc" });
  });

  it("fails closed before the bot host negotiates chat.subscribe", async () => {
    const user = userEvent.setup();
    openTriggers();
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Triggers" }));

    expect(
      within(dialog).queryByRole("button", { name: "Ask in chat" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Add by hand" }),
    ).toBeTruthy();
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(
      readComposerDraftSnapshot({
        epicId: KEY.taskId,
        chatId: KEY.botChatId,
      }).content,
    ).toMatchObject({ content: [], type: "doc" });
  });
});
