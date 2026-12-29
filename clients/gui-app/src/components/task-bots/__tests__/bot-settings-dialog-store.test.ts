import { afterEach, describe, expect, it } from "vitest";
import {
  closeBotSettings,
  openBotSettings,
  openUsageBotSettings,
  openUsageBotWebhook,
  settleUsageBotSettings,
  useBotSettingsDialogStore,
  type PendingUsage,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const BOT = {
  taskId: "webhook-store-task",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
};

function pending(): PendingUsage {
  const request = useBotSettingsDialogStore.getState().pendingUsage;
  if (request === null) throw new Error("Nothing was asked for");
  return request;
}

/** Settles the request on a tab of the bot's task, as its surface does. */
function settleInTask(): string {
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTabInBackground(BOT.taskId, undefined);
  settleUsageBotSettings(pending(), tabId);
  return tabId;
}

afterEach(() => {
  closeBotSettings();
  useEpicCanvasStore.getState().closeTabsForEpics([BOT.taskId]);
});

describe("asking for a bot's webhooks from outside its task", () => {
  it("opens that bot on Triggers, adding a webhook, once its tab is there", () => {
    const opener = document.createElement("button");

    expect(openUsageBotWebhook(BOT, { kind: "add" }, opener)).toBe(true);
    const tabId = settleInTask();

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: BOT.taskId,
      botOwnerKey: BOT.botOwnerKey,
      botChatId: BOT.botChatId,
      usageTabId: tabId,
      initialTab: "triggers",
      webhook: { kind: "add" },
      opener,
    });
  });

  it("asks for no webhook when only the settings were asked for", () => {
    openUsageBotSettings(BOT, "triggers", document.createElement("button"));
    settleInTask();

    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(
      useBotSettingsDialogStore.getState().target?.webhook,
    ).toBeUndefined();
  });

  it("changes nothing while another bot's settings are open", () => {
    openBotSettings("other-task", "other-chat", null, null);
    const open = useBotSettingsDialogStore.getState().target;

    expect(
      openUsageBotWebhook(
        BOT,
        { kind: "add" },
        document.createElement("button"),
      ),
    ).toBe(false);

    expect(useBotSettingsDialogStore.getState()).toEqual({
      target: open,
      pendingUsage: null,
      waiting: null,
    });
  });
});
