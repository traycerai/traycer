import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import {
  SLACK_OWNERSHIP_GENERATION,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";

export const SLACK_READ = `GET ${CONNECTOR_SERVICES_PATH}/slack`;
export const REQUEST_TEXT =
  "Can you approve Traycer for our Slack?\n  https://slack.com/apps/A1?team=T1 ";
export const WAITING = "Waiting for a Slack admin";
export const QUIET: SlackServiceResponse = {
  waiting: null,
  connectAgain: false,
  stillInSlack: [],
};
export const ASKED: SlackServiceResponse = {
  ...QUIET,
  waiting: { requestText: REQUEST_TEXT },
};
export const SLACK_OFF: EnvironmentConnectorSummary = {
  catalogueId: "slack",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

/** Slack connected for its bots, under the account "Acme". */
export function slackOn(): EnvironmentConnectorSummary {
  const row = slackServiceRow(null, true);
  if (row.events === null || !("installs" in row.events))
    throw new Error("Slack has no install");
  return {
    ...row,
    tools: null,
    events: {
      ...row.events,
      installs: row.events.installs.map((install) => ({
        ...install,
        vendorAccountLabel: "Acme",
      })),
    },
  };
}

/** A connected service the catalogue lists before Slack. */
export const LINEAR_ON: EnvironmentConnectorSummary = {
  catalogueId: "linear",
  tools: null,
  events: {
    status: "connected",
    installs: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        environmentId: "env-a",
        provider: "linear",
        vendorAccountId: "guild",
        vendorAccountLabel: "Guild",
        botAddress: null,
        status: "connected",
        statusReason: null,
      },
    ],
  },
  actionSnapshot: {
    tools: null,
    install: {
      installKey: "22222222-2222-4222-8222-222222222222",
      ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
      credentialRevision: 1,
    },
  },
};
