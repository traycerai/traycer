/** Display names for direct providers, independent of the MCP catalogue. */
export const CONNECTOR_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  slack: "Slack",
  github: "GitHub",
  linear: "Linear",
  sentry: "Sentry",
  pagerduty: "PagerDuty",
  discord: "Discord",
  telegram: "Telegram",
  teams: "Teams",
  gitlab: "GitLab",
  jira: "Jira",
  webhook: "Webhook",
  traycer: "Traycer",
};

export function connectorProviderLabel(id: string): string {
  return Object.hasOwn(CONNECTOR_PROVIDER_LABELS, id)
    ? CONNECTOR_PROVIDER_LABELS[id]
    : id;
}

/** Keep untrusted attribution on one line when it is rendered as a header. */
export function connectorHeaderLabel(value: string): string {
  return value.replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, " ").trim();
}
