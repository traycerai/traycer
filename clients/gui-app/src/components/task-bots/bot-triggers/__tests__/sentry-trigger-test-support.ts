/**
 * Sentry's trigger form as the server describes it, and the answers to the two
 * reads only that form makes: an organization's alert rules and the counts.
 */
import { fireEvent, screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import {
  connectorBindingOptionsResponseReaderSchema,
  type ConnectorBindingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import { SENTRY, stored, type ServerState } from "./bot-triggers-test-support";

function sentryEvent(
  kind: string,
  label: string,
  parameter: string | null,
): ConnectorBindingSchema["triggers"][number] {
  return {
    kind,
    label,
    sender: "system",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters:
      parameter === null
        ? []
        : [{ key: parameter, type: "string-list", required: false }],
  };
}

export const SENTRY_EVENTS: ConnectorBindingSchema = {
  scopeKinds: ["project", "all"],
  triggers: [
    sentryEvent("issue.created", "Issue created", "levels"),
    sentryEvent("issue.regressed", "Issue regressed", "levels"),
    sentryEvent("issue.resolved", "Issue resolved", null),
    sentryEvent("issue.assigned", "Issue assigned", null),
    sentryEvent("alert.triggered", "Alert triggered", "rules"),
  ],
};

export const SENTRY_FORM: BotTriggerServiceAdvertisement = {
  ...SENTRY,
  descriptor: SENTRY_EVENTS,
};

export const PROJECTS = [
  { key: "project:123", label: "Inbox" },
  { key: "project:456", label: "Web" },
];

export function sentryRow(
  scopeKey: string,
  triggers: ConnectorBindingWrite["triggers"],
) {
  return stored({
    id: "sn1",
    provider: "sentry",
    installKey: "S1",
    scopeKey,
    triggers,
  });
}

export const MANAGE_URL = "https://acme.sentry.io/settings/integrations/";

export type AlertRule = {
  readonly key: string;
  readonly label: string;
  readonly sendsToTraycer?: boolean;
  readonly projects?: readonly {
    readonly key: string;
    readonly name: string;
  }[];
};

/**
 * Lists each rule under `id:<id>`, as the server does, and reads the answer as
 * the client does, so that a field the client drops doesn't reach the form.
 */
export function rulesAnswer(
  rules: readonly AlertRule[],
): BotConnectorSettingsResult {
  return rulesPage(rules, null);
}

/** One page of the rules; `nextCursor` asks for the one after it. */
export function rulesPage(
  rules: readonly AlertRule[],
  nextCursor: string | null,
): BotConnectorSettingsResult {
  return {
    kind: "ok",
    answer: {
      op: "options.list",
      page: connectorBindingOptionsResponseReaderSchema.parse({
        options: rules.map((rule) => ({ ...rule, key: `id:${rule.key}` })),
        nextCursor,
        manageUrl: MANAGE_URL,
      }),
    },
  };
}

/** Answers the alert rules; every other request is the server's. */
export function answerRules(
  rules: () => Promise<BotConnectorSettingsResult>,
): NonNullable<ServerState["intercept"]> {
  return (request) =>
    request.op === "options.list" && request.query.scopeKind === "alert"
      ? rules()
      : null;
}

/** Opens the menu of one filter by the name its closed control starts with. */
export async function openFilter(
  user: UserEvent,
  label: "Rule" | "Level" | "Changed to",
): Promise<void> {
  await user.click(
    screen.getByRole("button", { name: new RegExp(`^${label}: `) }),
  );
  await screen.findByRole("menu");
}

export function closeMenu(): void {
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
}
