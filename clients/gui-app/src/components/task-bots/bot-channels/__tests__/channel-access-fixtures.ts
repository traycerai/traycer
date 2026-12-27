import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";

/** An editor with no shared mention connections. */
export function channelAccessAnswer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | null {
  const { op } = request;
  switch (op) {
    case "channels.list":
      return { kind: "ok", answer: { op, channels: [], mayChange: true } };
    case "descriptors.list":
      return { kind: "ok", answer: { op, descriptors: { providers: [] } } };
    case "mentions.list":
      return {
        kind: "ok",
        answer: {
          op,
          mentions: [],
          chatMentions: [],
          waitingNames: [],
          githubRemoved: false,
          canEdit: true,
        },
      };
    default:
      return null;
  }
}
