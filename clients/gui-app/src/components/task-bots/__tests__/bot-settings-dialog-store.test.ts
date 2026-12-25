import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeBotSettings,
  openBotOverSettings,
  openBotSettings,
  useBotSettingsDialogStore,
  type BotWebhookOpening,
} from "@/components/task-bots/bot-settings-dialog-store";

const BOT: ConnectorUsageBot = {
  taskId: "webhook-store-task",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Release bot",
};

function openOverSettings(
  webhook: BotWebhookOpening | null,
  opener: HTMLElement,
): void {
  openBotOverSettings({
    bot: BOT,
    initialTab: "triggers",
    triggersOn: null,
    webhook,
    opener,
    releaseAnchor: null,
  });
}

afterEach(() => {
  closeBotSettings();
});

describe("opening a bot's webhooks over Settings", () => {
  it("opens that bot on Triggers, adding a webhook", () => {
    const opener = document.createElement("button");

    openOverSettings({ kind: "add" }, opener);

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: BOT.taskId,
      botOwnerKey: BOT.botOwnerKey,
      botChatId: BOT.botChatId,
      initialTab: "triggers",
      webhook: { kind: "add" },
      opener,
    });
  });

  it("asks for no webhook when only the settings were asked for", () => {
    openOverSettings(null, document.createElement("button"));

    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(
      useBotSettingsDialogStore.getState().target?.webhook,
    ).toBeUndefined();
  });

  it("changes nothing while another bot's settings are open", () => {
    openBotSettings("other-task", "other-chat", null, null);
    const open = useBotSettingsDialogStore.getState().target;

    openOverSettings({ kind: "add" }, document.createElement("button"));

    expect(useBotSettingsDialogStore.getState()).toEqual({
      target: open,
      pendingUsage: null,
    });
  });
});
