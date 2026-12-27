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

/** Older deliveries used the account id as the name. Some Slack records
 * kept only that fallback, with no separate id to compare it with. */
export function savedWriterName(
  sender:
    | { readonly displayName: string | null; readonly slackUserId: string }
    | {
        readonly displayName: string | null;
        readonly provider: string;
        readonly accountId?: string;
      },
): string | null {
  const label = connectorHeaderLabel(sender.displayName ?? "");
  if (!label) return null;
  if ("slackUserId" in sender)
    return label === sender.slackUserId ? null : label;
  if (label === sender.accountId) return null;
  if (
    sender.provider === "slack" &&
    sender.accountId === undefined &&
    /^[ABUW][A-Z0-9]{7,63}$/u.test(label) &&
    /[0-9]/u.test(label)
  )
    return null;
  return label;
}

/** A direct conversation's title was copied from the sender's display name. */
export function savedPlaceName(
  sender: {
    readonly provider: string;
    readonly accountId?: string;
  },
  place: { readonly name: string; readonly kind: string },
): string {
  if (place.kind !== "direct") return place.name;
  return (
    savedWriterName({
      provider: sender.provider,
      accountId: sender.accountId,
      displayName: place.name,
    }) ?? connectorProviderLabel(sender.provider)
  );
}
