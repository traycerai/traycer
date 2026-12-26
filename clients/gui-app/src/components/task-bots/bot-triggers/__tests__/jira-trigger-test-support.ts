/**
 * Jira's trigger form as the server describes it, and the two lists it reads.
 */
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import { JIRA, stored, type ServerState } from "./bot-triggers-test-support";

function jiraEvent(
  kind: string,
  label: string,
  parameter: string | null,
): ConnectorBindingSchema["triggers"][number] {
  return {
    kind,
    label,
    sender: "either",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters:
      parameter === null
        ? []
        : [{ key: parameter, type: "string-list", required: false }],
  };
}

/** In the server's order, under the server's names. */
export const JIRA_EVENTS: ConnectorBindingSchema = {
  scopeKinds: ["project", "all"],
  triggers: [
    jiraEvent("issue.assigned", "Issue assigned", "assigneeAccountIds"),
    jiraEvent("issue.transitioned", "Issue transitioned", "toStatuses"),
    jiraEvent("issue.created", "Issue created", null),
  ],
};

export const JIRA_FORM: BotTriggerServiceAdvertisement = {
  ...JIRA,
  descriptor: JIRA_EVENTS,
};

export const PEOPLE = [
  { key: "5b10-dana", label: "Dana Lee" },
  { key: "5b10-sam", label: "Sam Ortiz" },
];
export const STATUSES = [
  { key: "In Review", label: "In Review" },
  { key: "Done", label: "Done" },
];

export function jiraRow(triggers: ConnectorBindingWrite["triggers"]) {
  return stored({
    id: "jr1",
    provider: "jira",
    installKey: "J1",
    scopeKey: "all",
    triggers,
  });
}

const LISTS = new Map([
  ["assigneeAccountIds", PEOPLE],
  ["toStatuses", STATUSES],
]);

/** Answers Jira's people and statuses; every other request is the server's. */
export const answerJiraLists: NonNullable<ServerState["intercept"]> = (
  request,
) => {
  if (request.op !== "options.list") return null;
  const options = LISTS.get(request.query.scopeKind);
  return options === undefined
    ? null
    : Promise.resolve({
        kind: "ok",
        answer: { op: request.op, page: { options, nextCursor: null } },
      });
};
