/** Linear's trigger form as the server describes it, and its list of statuses. */
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import {
  connectorBindingOptionsResponseReaderSchema,
  type ConnectorBindingWrite,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import { LINEAR, stored, type ServerState } from "./bot-triggers-test-support";

type Parameter =
  ConnectorBindingSchema["triggers"][number]["parameters"][number] & {
    readonly filled?: true;
  };

const STATUS_PARAMETERS: Parameter[] = [
  { key: "statusNames", type: "string-list", required: false },
  { key: "stateIds", type: "string-list", required: false, filled: true },
  { key: "stateTypes", type: "string-list", required: false, filled: true },
];

function linearEvent(
  kind: string,
  label: string,
  parameters: Parameter[],
): ConnectorBindingSchema["triggers"][number] {
  return {
    kind,
    label,
    sender: "either",
    requiresExistingConversation: false,
    addressesBot: false,
    parameters,
  };
}

export const LINEAR_EVENTS: ConnectorBindingSchema = {
  scopeKinds: ["team", "all"],
  triggers: [
    linearEvent("issue_created", "Issue created", []),
    linearEvent(
      "issue_status_changed",
      "Issue status changed",
      STATUS_PARAMETERS,
    ),
  ],
};

export const LINEAR_FORM: BotTriggerServiceAdvertisement = {
  ...LINEAR,
  descriptor: LINEAR_EVENTS,
};

export const TEAMS = [
  { key: "team:1", label: "Engineering" },
  { key: "team:2", label: "Design" },
];

export function linearRow(
  scopeKey: string,
  parameters: ConnectorBindingWrite["triggers"][number]["parameters"],
) {
  return stored({
    id: "ln1",
    provider: "linear",
    installKey: "L1",
    scopeKey,
    triggers: [{ kind: "issue_status_changed", parameters }],
  });
}

export type Status = {
  readonly label: string;
  /** The teams that have it; absent when unknown. */
  readonly projects?: readonly {
    readonly key: string;
    readonly name: string;
  }[];
  /** The ids behind the name; absent from a server that doesn't send them. */
  readonly ids?: readonly string[];
};

/** Lists each status under its name in lower case, as the server does. */
export function answerStatuses(
  statuses: readonly Status[],
): NonNullable<ServerState["intercept"]> {
  const result: BotConnectorSettingsResult = {
    kind: "ok",
    answer: {
      op: "options.list",
      page: connectorBindingOptionsResponseReaderSchema.parse({
        options: statuses.map((status) => ({
          ...status,
          key: status.label.toLowerCase(),
        })),
        nextCursor: null,
      }),
    },
  };
  return (request) =>
    request.op === "options.list" && request.query.scopeKind === "status"
      ? Promise.resolve(result)
      : null;
}
