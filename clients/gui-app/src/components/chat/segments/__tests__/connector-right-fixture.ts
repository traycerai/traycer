import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";

/** A service whose bots answer mentions, so the right is read from that list. */
export const MENTIONING_PROVIDER: ConnectorTriggerDescriptors["providers"][number] =
  {
    provider: "github",
    bindingSchema: {
      scopeKinds: ["repo"],
      triggers: [],
      mentionScope: {
        key: "all",
        label: "All repositories",
        narrowKind: "repo",
      },
    },
    installs: [],
  };

export function mentionsAnswer(canEdit: boolean): BotConnectorSettingsResult {
  return {
    kind: "ok",
    answer: {
      op: "mentions.list",
      mentions: [],
      gitlabProjects: null,
      chatMentions: null,
      gitlabConnected: null,
      canEdit,
    },
  };
}
