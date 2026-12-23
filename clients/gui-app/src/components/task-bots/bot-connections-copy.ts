/** Visible labels for bot channels, triggers, and external threads. */
export const BOT_CONNECTION_COPY = {
  channels: "Channels",
  triggers: "Triggers",
  audience: "Who can message",
  botAccess: "People with access to this bot",
  environmentAccess: "Everyone in the environment",
  anyoneAccess: "Anyone who can comment or post",
  event: "Event",
  systemEvent: (provider: string) => `${provider} event`,
  openIn: (provider: string) => `Open in ${provider}`,
} as const;
