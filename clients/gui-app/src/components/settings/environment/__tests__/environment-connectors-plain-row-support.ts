import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { withRouter } from "@/__tests__/connector-router";
import {
  ALL_METHODS,
  handlers,
  oauthAuthnServer,
} from "./environment-mcp-servers-test-support";
import {
  answerEnvironmentB,
  environmentARead,
  newWorld,
} from "./environment-connectors-github-test-support";
import { Fragment, createElement } from "react";
import { act, render, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  ConnectorApproval,
  EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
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
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  TEAM_TEST_VIEWER,
  controlTeamSignIn,
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  connectorNamed,
  standingOf,
  menuOf,
  offeredBy,
  rowButton,
  waitForOffer,
  choose,
} from "./connector-list-test-support";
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

/** Asserts that a rendered row shows active return wait controls for `name`. */
export function expectWaitingRow(row: HTMLElement, name: string): void {
  expect(row.textContent).toContain(name);
  expect(standingOf(row)).toBe("Finish connecting in your browser");
  expect(row.querySelector('[data-testid="muted-agent-spinner"]')).toBeNull();
  expect(
    within(row).getByRole("button", { name: "Open the page again" }),
  ).toBeTruthy();
  // "Having trouble?" only opens a menu, so `offeredBy` leaves it out.
  expect(offeredBy(row)).toEqual(["Open the page again", "Cancel"]);
  expect(
    within(row).getByRole("button", { name: "Having trouble?" }),
  ).toBeTruthy();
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
/** What a row of the list says for a Connect refused as changed. */
export const LIST_CHANGED_LINE = /^Couldn't connect .+\.$/u;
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
  const view = render(tree(true), { wrapper: withRouter(harness) });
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

/** Releases a held list reread and waits until its answer replaced the one on screen. */
export async function landReread(harness: TeamPageHarness, reread: HeldAnswer) {
  const read = environmentARead(harness);
  const before = read.state.dataUpdateCount;
  reread.release(null);
  await waitFor(() =>
    expect(read.state.dataUpdateCount).toBeGreaterThan(before),
  );
}

/** Every press and every refresh it started has finished. */
export async function settled(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => {
    expect(harness.queryClient.isMutating()).toBe(0);
    expect(harness.queryClient.isFetching()).toBe(0);
  });
}

/**
 * The page is drawn and has read everything. Not `findBy`: it gives up after
 * 1 s of real time, which a cold first draw of this page can pass on a slow
 * machine. The case's own limit still ends the wait.
 */
export function searchDrawn(harness: TeamPageHarness): Promise<void> {
  return new Promise((resolve) => {
    const stop = (): void => {
      observer.disconnect();
      unsubscribe();
    };
    const look = (): void => {
      if (harness.queryClient.isFetching() !== 0) return;
      const box = document.body.querySelector(
        '[aria-label="Search connectors"]',
      );
      if (box === null) return;
      stop();
      resolve();
    };
    const observer = new MutationObserver(look);
    const unsubscribe = harness.queryClient.getQueryCache().subscribe(look);
    onTestFinished(stop);
    observer.observe(document.body, { childList: true, subtree: true });
    look();
  });
}

/** Does `action` on the connector named `name` once it is offered and free. */
export async function press(name: string, action: string): Promise<void> {
  await waitForOffer(() => {
    const row = connectorNamed(name);
    const button = rowButton(row, action);
    if (button !== undefined) {
      expect(button.hasAttribute("disabled")).toBe(false);
      return;
    }
    expect(menuOf(row)).toContain(action);
  });
  choose(connectorNamed(name), action);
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

/** Settings over a services read alone, as `role` sees it. */
export function mountServiceRows(
  role: "editor" | "viewer",
  services: () => readonly EnvironmentConnectorSummary[],
): TeamPageHarness {
  return mountServiceRowsOf(poolSource(role), services);
}

export function mountServiceRowsOf(
  source: ConfigurationSource,
  services: () => readonly EnvironmentConnectorSummary[],
): TeamPageHarness {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    source,
    handlers({ servers: () => [], hostServers: [] }),
  );
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ connectors: services() }),
  }));
  return harness;
}

/** A service's row holding one install, until its disconnect lands. */
export function mountHeldServiceRow(options: {
  readonly provider: "discord" | "sentry" | "teams";
  readonly status: "connected" | "awaiting_approval";
  readonly teamsAddUrl: string | null;
  readonly role: "editor" | "viewer";
  /** Starts as a disconnected service tile, before an external install lands. */
  readonly initiallyHeld?: boolean;
}): {
  readonly harness: TeamPageHarness;
  readonly connect: () => void;
  readonly leave: () => void;
} {
  const { provider, teamsAddUrl } = options;
  let status = options.status;
  let held = options.initiallyHeld ?? true;
  const heldRow = (): EnvironmentConnectorSummary => ({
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
  const harness = mountServiceRows(options.role, () => [
    held
      ? heldRow()
      : {
          catalogueId: provider,
          tools: null,
          events: { status: "disconnected", installs: [] },
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        },
  ]);
  harness.cloudResponses.set(disconnectRoute(provider), () => {
    held = false;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  const view = render(createElement(EnvironmentMcpServersPage), {
    wrapper: withRouter(harness),
  });
  return {
    harness,
    leave: view.unmount,
    connect: () => {
      held = true;
      status = "connected";
    },
  };
}

/** Answers one bot for each named provider's install. */
export class OneBotUsageClient implements BotConnectorSettingsClient {
  private readonly providers: readonly (
    | "slack"
    | "gitlab"
    | "sentry"
    | "pagerduty"
  )[];

  constructor(
    ...providers: readonly ("slack" | "gitlab" | "sentry" | "pagerduty")[]
  ) {
    this.providers = providers;
  }

  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  protected botsOf(provider: "slack" | "gitlab" | "sentry" | "pagerduty") {
    return [
      {
        taskId: `${provider}-task`,
        botOwnerKey: `${provider}-owner`,
        botChatId: `${provider}-chat`,
        title: `${provider} bot`,
      },
    ];
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list")
      return Promise.resolve({ kind: "not_found" });
    if (request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    const usage: ConnectorUsageResponse = {
      environmentId: "env-a",
      installs: this.providers.map((provider) => ({
        provider,
        installKey: SLACK_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        complete: true,
        total: this.botsOf(provider).length,
        bots: this.botsOf(provider),
      })),
    };
    return Promise.resolve({ kind: "ok", answer: { op: "usage.list", usage } });
  }
}

/** Answers that no bot uses each named provider's install. */
export class NoBotUsageClient extends OneBotUsageClient {
  protected override botsOf() {
    return [];
  }
}

/**
 * Sentry's events at Acme, on the install `OneBotUsageClient` counts bots for.
 * `approval` is what only people who may change connectors are sent.
 */
export function sentryServiceRow(state: {
  readonly status: "connected" | "awaiting_approval" | "disconnected";
  readonly statusReason: string | null;
  readonly approval: ConnectorApproval | null;
  /** Its tools server's sign-in, or null where the row has no tools. */
  readonly tools: "disconnected" | null;
}): EnvironmentConnectorSummary {
  const { status, statusReason, approval } = state;
  return {
    catalogueId: "sentry",
    tools:
      state.tools === null ? null : { status: state.tools, serverId: null },
    events: {
      status,
      installs: [
        {
          id: SLACK_INSTALL_KEY,
          environmentId: "env-a",
          provider: "sentry",
          vendorAccountId: "org-acme",
          vendorAccountLabel: "Acme",
          botAddress: null,
          status,
          statusReason,
          ...(approval === null ? {} : { approval }),
        },
      ],
    },
    actionSnapshot: SENTRY_ACTION_SNAPSHOT,
  };
}

/** PagerDuty's events at acme, on the install `OneBotUsageClient` counts bots for. */
export function pagerDutyServiceRow(state: {
  readonly status: "connected" | "disconnected";
  readonly statusReason: string | null;
  readonly tools: EnvironmentConnectorSummary["tools"];
}): EnvironmentConnectorSummary {
  const { status, statusReason, tools } = state;
  return {
    catalogueId: "pagerduty",
    tools,
    events: {
      status,
      installs: [
        {
          id: SLACK_INSTALL_KEY,
          environmentId: "env-a",
          provider: "pagerduty",
          vendorAccountId: "account-acme",
          vendorAccountLabel: "acme",
          botAddress: null,
          status,
          statusReason,
        },
      ],
    },
    actionSnapshot: SENTRY_ACTION_SNAPSHOT,
  };
}

export const SENTRY_ACTION_SNAPSHOT = {
  tools: null,
  install: {
    installKey: SLACK_INSTALL_KEY,
    ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
    credentialRevision: 1,
  },
} as const;
