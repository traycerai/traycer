import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";

export function mentionsAnswer(canEdit: boolean): BotConnectorSettingsResult {
  return {
    kind: "ok",
    answer: {
      op: "mentions.list",
      mentions: [],
      chatMentions: null,
      githubRemoved: false,
      canEdit,
    },
  };
}
