import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";

export function emptyConnectorUsage(
  environmentId: string,
): Promise<BotConnectorSettingsResult> {
  return Promise.resolve({
    kind: "ok",
    answer: { op: "usage.list", usage: { environmentId, installs: [] } },
  });
}
