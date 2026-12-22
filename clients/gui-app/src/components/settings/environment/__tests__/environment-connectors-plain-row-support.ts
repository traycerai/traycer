import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
} from "./environment-mcp-servers-test-support";
import { screen, within } from "@testing-library/react";
import { expect } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";

export const REVISION_POLL_MS = 5_000;
export const SLACK_INSTALL_KEY = "99999999-9999-4999-8999-999999999999";
export const SLACK_OWNERSHIP_GENERATION =
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function catalogueEntryById(id: string): ConnectorCatalogueEntry {
  const entry = CONNECTOR_CATALOGUE.find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error(`${id} is missing from catalogue.`);
  return entry;
}

export function serverDeclaration(
  serverId: string,
  name: string,
  url: string,
  item: EnvironmentMcpServerDeclaration["item"],
): EnvironmentMcpServerDeclaration {
  return declaredServer({
    serverId,
    name,
    url,
    item,
    credential: {
      kind: "none",
      secretId: null,
      secretName: null,
      owned: false,
    },
  });
}

/** A newly started OAuth entry with no stored sign-in, PAT, or headers. */
export function startedOAuthAuthnServer(
  declaration: EnvironmentMcpServerDeclaration,
) {
  return {
    ...oauthAuthnServer(declaration, "DISCONNECTED", false),
    credentials: {
      pat: { present: false, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  };
}

/** A connected OAuth entry with stored OAuth sign-in and relay secret bound. */
export function connectedOAuthAuthnServer(
  declaration: EnvironmentMcpServerDeclaration,
) {
  return {
    ...oauthAuthnServer(declaration, "CONNECTED", true),
    credentials: {
      pat: { present: true, secretId: "relay-key" },
      customHeaders: { present: false, secretId: null },
      oauth: { present: true },
    },
  };
}

/** A disconnected Slack service summary with or without a named entry ID. */
export function slackServiceRow(
  serverId: string | null,
  eventsConnected: boolean,
): EnvironmentConnectorSummary {
  const tools = { status: "disconnected" as const, serverId };
  const updatedAt = "2026-12-12T08:30:00.000Z";
  return {
    catalogueId: "slack",
    tools,
    events: eventsConnected
      ? {
          status: "connected",
          installs: [
            {
              id: SLACK_INSTALL_KEY,
              environmentId: "env-a",
              provider: "slack",
              vendorAccountId: "team-slack",
              vendorAccountLabel: "Acme Slack",
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ],
        }
      : { status: "disconnected", installs: [] },
    actionSnapshot: {
      tools: serverId === null ? null : { serverId, updatedAt },
      install: eventsConnected
        ? {
            installKey: SLACK_INSTALL_KEY,
            ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
            credentialRevision: 1,
          }
        : null,
    },
  };
}

/** All rendered list items whose display title matches `label` exactly. */
export function itemsNamed(label: string): HTMLElement[] {
  return screen
    .getAllByRole("listitem")
    .filter(
      (item) => within(item).queryByText(label, { exact: true }) !== null,
    );
}

/** The single rendered list item named `label`, throwing otherwise. */
export function requireSingleItem(label: string): HTMLElement {
  const matches = itemsNamed(label);
  expect(matches).toHaveLength(1);
  const item = matches.at(0);
  if (item === undefined) throw new Error(`Missing list item for ${label}.`);
  return item;
}

/** Asserts that a rendered row shows active return wait controls for `name`. */
export function expectWaitingRow(row: HTMLElement, name: string): void {
  expect(within(row).getByText(`Waiting for ${name}`)).toBeTruthy();
  expect(
    within(row).getByRole("button", { name: "Enter return code" }),
  ).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Cancel" })).toBeTruthy();
}

/** Asserts that `row` is a plain catalogue row without switch, Remove, or Disconnect. */
export function expectPlainRow(row: HTMLElement, label: string): void {
  expect(within(row).getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(within(row).queryByRole("button", { name: "Disconnect" })).toBeNull();
  expect(within(row).queryByRole("switch")).toBeNull();
  expect(
    within(row).queryByRole("button", { name: `Remove ${label}` }),
  ).toBeNull();
  expect(within(row).queryByText("Connected", { exact: true })).toBeNull();
}

/** Asserts that `row` is a plain catalogue row with enabled Connect. */
export function expectPlainConnectRow(row: HTMLElement, label: string): void {
  expectPlainRow(row, label);
  expect(within(row).getByRole("button", { name: "Connect" })).toHaveProperty(
    "disabled",
    false,
  );
}

export function mountEnvPage(options: {
  readonly servers: () => EnvironmentMcpServerDeclaration[];
  readonly hostServers: readonly ProviderMcpServer[];
  readonly revision: () => string;
  readonly mcpServers: () => unknown;
  readonly services: () => unknown;
}): TeamPageHarness {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers({
      servers: options.servers,
      hostServers: options.hostServers,
    }),
    "environment.configuration.revision": () => ({
      revision: options.revision(),
    }),
  });
  harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, async () => ({
    status: 200,
    text: JSON.stringify(await options.mcpServers()),
  }));
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, async () => ({
    status: 200,
    text: JSON.stringify(await options.services()),
  }));
  return harness;
}

export function defaultSlackStartEntry() {
  const entry = catalogueEntryById("slack");
  return serverDeclaration(SELECTED_TOOLS_SERVER_ID, "slack", entry.url, null);
}

export function defaultSlackDisconnectedService(): EnvironmentConnectorSummary {
  return {
    catalogueId: "slack",
    tools: { status: "disconnected", serverId: null },
    events: { status: "disconnected", installs: [] },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
}
