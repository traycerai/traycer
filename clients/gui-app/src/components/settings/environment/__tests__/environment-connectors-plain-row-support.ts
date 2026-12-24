import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
} from "./environment-mcp-servers-test-support";
import {
  answerEnvironmentB,
  newWorld,
} from "./environment-connectors-github-test-support";
import { Fragment, createElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_RETURN_PATHS,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  githubAccount,
  githubRow,
} from "./environment-connectors-support";
import { EnvironmentBPerson } from "./environment-connectors-github-probes";
import {
  mountConnectorReturns,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import {
  controlTeamSignIn,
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

/** What a row lets a person press, leaving out the buttons that only expand something. */
export function rowActions(row: HTMLElement): string[] {
  return within(row)
    .queryAllByRole("button")
    .filter((button) => !button.hasAttribute("aria-expanded"))
    .map((button) => button.getAttribute("aria-label") ?? button.textContent);
}

/** The group heading a rendered row is listed under, or "" before headings draw. */
export function headingOver(row: HTMLElement): string {
  let node = row.previousElementSibling;
  while (node !== null && node.getAttribute("role") !== "presentation")
    node = node.previousElementSibling;
  return node?.textContent ?? "";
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

export const REFUSED_LINE = "This connector changed. Try again.";
export const SERVICES_READ = `GET ${CONNECTOR_SERVICES_PATH}`;
export const CUSTOM_NAME = "my-tools";
const CUSTOM_SERVER_ID = "33333333-3333-4333-8333-333333333333";
export const FIRST_AT = "2026-12-12T09:00:00.000Z";
export const ACCESS_LINE = /Couldn't read/u;
export const ACCESS_DENIED = wireRefusal(403, "forbidden", null);
export const MOVED_AT = "2026-12-12T09:05:00.000Z";

const discordRow: EnvironmentConnectorSummary = {
  catalogueId: "discord",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

export function prepareRoute(provider: string): string {
  return `POST ${GITHUB_RETURN_PATHS.prepare.replace("github", provider)}`;
}

export function startRoute(provider: string): string {
  return `POST ${GITHUB_RETURN_PATHS.start.replace("github", provider)}`;
}

/** When Slack and the hand-added connector last changed, as every read answers it. */
interface World {
  updatedAt: string;
}

export function slackRow(world: World): EnvironmentConnectorSummary {
  return {
    ...slackServiceRow(SELECTED_TOOLS_SERVER_ID, false),
    actionSnapshot: {
      tools: {
        serverId: SELECTED_TOOLS_SERVER_ID,
        updatedAt: world.updatedAt,
      },
      install: null,
    },
  };
}

/** Settings over Slack, Discord, GitHub and a hand-added connector, on the real connect-return runtime. */
export async function mountSettings(
  overrides: Partial<ConnectorReturnWireOptions>,
) {
  const world: World = { updatedAt: FIRST_AT };
  const declared = [
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "slack",
      catalogueEntryById("slack").url,
      null,
    ),
    serverDeclaration(
      CUSTOM_SERVER_ID,
      CUSTOM_NAME,
      "https://mcp.example.test/mcp",
      null,
    ),
  ];
  const harness = mountEnvPage({
    servers: () => declared,
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: declared.map((server) => ({
        ...startedOAuthAuthnServer(server),
        updatedAt: Date.parse(world.updatedAt),
      })),
    }),
    services: () => ({
      connectors: [
        slackRow(world),
        discordRow,
        githubRow([githubAccount(1, {})], false),
      ],
    }),
  });
  // Rows outlive a closed page as in the app's cache window, and a failed read retries at once.
  harness.queryClient.setQueryDefaults(
    connectorServicesEnvironmentKey("env-a"),
    { gcTime: Infinity, retryDelay: 0 },
  );
  answerEnvironmentB(harness, newWorld([]));
  const signIn = controlTeamSignIn(harness);
  const returns = await mountConnectorReturns(harness, overrides);
  return { world, harness, signIn, ...returns };
}

/** Settings beside another environment's reader, so closing it isn't the last services listener leaving. */
export function openSettings(harness: TeamPageHarness) {
  const tree = (open: boolean) =>
    createElement(
      Fragment,
      null,
      open ? createElement(EnvironmentMcpServersPage) : null,
      createElement(EnvironmentBPerson),
    );
  const view = render(tree(true), { wrapper: harness.Wrapper });
  return {
    close: () => view.rerender(tree(false)),
    reopen: () => view.rerender(tree(true)),
  };
}

export interface HeldAnswer {
  readonly asked: () => Promise<void>;
  /** Answers with `answer`, or as the route would now for null. */
  readonly release: (answer: EnvironmentTransportAnswer | null) => void;
}

/** Holds the next request to `route`; the ones after it are answered as before. */
export function holdNext(harness: TeamPageHarness, route: string): HeldAnswer {
  const served = harness.cloudResponses.get(route);
  if (served === undefined) throw new Error(`${route} is not served.`);
  let arrived = false;
  const answer = Promise.withResolvers<EnvironmentTransportAnswer | null>();
  harness.cloudResponses.set(route, async (request) => {
    harness.cloudResponses.set(route, served);
    arrived = true;
    const chosen = await answer.promise;
    // The route still runs, so the wire records the request either way.
    const usual = await served(request);
    return chosen ?? usual;
  });
  return {
    asked: () => waitFor(() => expect(arrived).toBe(true)),
    release: answer.resolve,
  };
}

/** Every press and every refresh it started has finished. */
export async function settled(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => {
    expect(harness.queryClient.isMutating()).toBe(0);
    expect(harness.queryClient.isFetching()).toBe(0);
  });
}

export async function press(row: string, button: string): Promise<void> {
  const control = await waitFor(() => {
    const found = within(requireSingleItem(row)).getByRole("button", {
      name: button,
    });
    expect(found).toHaveProperty("disabled", false);
    return found;
  });
  fireEvent.click(control);
}

/** Answers every request to `route` with `answer` until the returned restore. */
export function answerWith(
  harness: TeamPageHarness,
  route: string,
  answer: EnvironmentTransportAnswer,
): () => void {
  const served = harness.cloudResponses.get(route);
  if (served === undefined) throw new Error(`${route} is not served.`);
  harness.cloudResponses.set(route, () => answer);
  return () => void harness.cloudResponses.set(route, served);
}

export async function rereadServices(harness: TeamPageHarness): Promise<void> {
  await act(() =>
    harness.queryClient.invalidateQueries({
      queryKey: connectorServicesEnvironmentKey("env-a"),
    }),
  );
}

export const HELD_INSTALL_SNAPSHOT = {
  tools: null,
  install: {
    installKey: "ee0a1111-2222-4333-8444-555566667777",
    ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
    credentialRevision: 7,
  },
} as const;

export function disconnectRoute(provider: string): string {
  return `POST /api/v3/environments/env-a/connector-services/${provider}/disconnect`;
}

/** A service's row holding one install, until its disconnect lands. */
export function mountHeldServiceRow(options: {
  readonly provider: "discord" | "sentry" | "teams";
  readonly status: "connected" | "awaiting_approval";
  readonly teamsAddUrl: string | null;
  readonly role: "editor" | "viewer";
}): {
  readonly harness: TeamPageHarness;
  readonly connect: () => void;
  readonly leave: () => void;
} {
  negotiateMethods(ALL_METHODS);
  const { provider, teamsAddUrl } = options;
  let status = options.status;
  let held = true;
  const harness = mountSignedInTeamPage(
    poolSource(options.role),
    handlers({ servers: () => [], hostServers: [] }),
  );
  const heldRow = () => ({
    catalogueId: provider,
    tools: null,
    events: {
      status,
      installs: [
        {
          id: HELD_INSTALL_SNAPSHOT.install.installKey,
          environmentId: "env-a",
          provider,
          vendorAccountId: "tenant-1",
          vendorAccountLabel: null,
          botAddress: null,
          status,
          statusReason: null,
        },
      ],
    },
    actionSnapshot: HELD_INSTALL_SNAPSHOT,
    ...(teamsAddUrl === null ? {} : { teamsAddUrl }),
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      connectors: [
        held
          ? heldRow()
          : {
              catalogueId: provider,
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot: EMPTY_ACTION_SNAPSHOT,
            },
      ],
    }),
  }));
  harness.cloudResponses.set(disconnectRoute(provider), () => {
    held = false;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  const view = render(createElement(EnvironmentMcpServersPage), {
    wrapper: harness.Wrapper,
  });
  return {
    harness,
    leave: view.unmount,
    connect: () => {
      status = "connected";
    },
  };
}
