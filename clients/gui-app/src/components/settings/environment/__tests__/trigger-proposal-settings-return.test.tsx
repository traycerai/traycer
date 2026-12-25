import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubConnectedResult,
  githubRow,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import {
  connectedOAuthAuthnServer,
  sentryServiceRow,
  serverDeclaration,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  mountConnectorReturns,
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
} from "./connector-return-runtime-test-support";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import { ThemeProvider } from "@/providers/theme-provider";

const EVENTS_INSTALL_KEY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const REPLACEMENT_INSTALL_KEY = "cccccccc-dddd-4eee-8fff-111111111111";

function visitIntent(catalogueId: string): ConnectorSettingsIntent {
  return {
    catalogueId,
    returnTo: {
      kind: "chat",
      environmentId: "env-a",
      taskId: "task-proposal-settings",
      chatId: "bot-proposal-settings",
      hostId: "host-proposal-settings",
    },
  };
}

function connectedSentryServices(installKey: string) {
  return {
    connectors: [
      {
        catalogueId: "sentry",
        tools: null,
        events: {
          status: "connected",
          installs: [
            {
              id: installKey,
              environmentId: "env-a",
              provider: "sentry",
              vendorAccountId: "sentry-account-1",
              vendorAccountLabel: "Checkout",
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ],
        },
        actionSnapshot: {
          tools: null,
          install: {
            installKey,
            ownershipGeneration: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
            credentialRevision: 1,
          },
        },
      },
    ],
  };
}

function disconnectedSentryServices() {
  return {
    connectors: [
      {
        catalogueId: "sentry",
        tools: null,
        events: { status: "disconnected", installs: [] },
        actionSnapshot: { tools: null, install: null },
      },
    ],
  };
}

function connectedGithubServices() {
  return {
    connectors: [githubRow([githubAccount(1, {})], true)],
  };
}

function mountSettingsVisit(catalogueId: string, services: () => unknown) {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({ servers: () => [], hostServers: [] }),
  );
  const onConnected =
    vi.fn<
      (eventsInstallKey: string | null, github: GithubChoice | null) => void
    >();
  const onReturn = vi.fn<(connected: boolean) => void>();
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, async () => ({
    status: 200,
    text: JSON.stringify(await services()),
  }));
  render(
    <ConnectorSettingsVisit
      intent={visitIntent(catalogueId)}
      onConnected={onConnected}
      onReturn={onReturn}
    />,
    { wrapper: harness.Wrapper },
  );
  return { harness, onConnected, onReturn };
}

/**
 * Atlassian with both parts off, then as the server reports it after each of
 * the two approvals one browser trip commits.
 */
function atlassianTrip() {
  const offeredAt = "2026-12-12T08:30:00.000Z";
  const committedAt = "2026-12-12T08:35:00.000Z";
  const install = {
    installKey: EVENTS_INSTALL_KEY,
    ownershipGeneration: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
    credentialRevision: 1,
  };
  const offered: EnvironmentConnectorSummary = {
    catalogueId: "atlassian",
    tools: { status: "disconnected", serverId: SELECTED_TOOLS_SERVER_ID },
    events: { status: "disconnected", installs: [] },
    actionSnapshot: {
      tools: { serverId: SELECTED_TOOLS_SERVER_ID, updatedAt: offeredAt },
      install: null,
    },
  };
  const toolsOnly: EnvironmentConnectorSummary = {
    ...offered,
    tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
    actionSnapshot: {
      tools: { serverId: SELECTED_TOOLS_SERVER_ID, updatedAt: committedAt },
      install: null,
    },
  };
  const complete: EnvironmentConnectorSummary = {
    ...toolsOnly,
    events: {
      status: "connected",
      installs: [
        {
          id: install.installKey,
          environmentId: "env-a",
          provider: "jira",
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: { ...toolsOnly.actionSnapshot, install },
  };
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "atlassian",
    "https://mcp.atlassian.com/v1/mcp",
    { key: "atlassian", revision: 1, toolToggles: {}, offFor: [] },
  );
  return {
    declaration,
    offered,
    toolsOnly,
    complete,
    serverFor: (row: EnvironmentConnectorSummary) =>
      row.tools?.status === "connected"
        ? {
            ...connectedOAuthAuthnServer(declaration),
            updatedAt: Date.parse(committedAt),
          }
        : {
            ...startedOAuthAuthnServer(declaration),
            updatedAt: Date.parse(offeredAt),
          },
  };
}

describe("Settings return evidence for a trigger proposal", () => {
  it("finishes the tools and the bot from one approval and reports connected once, only when both are", async () => {
    const NEXT_ID = "66666666-6666-4666-8666-666666666666";
    const trip = atlassianTrip();
    let read = trip.offered;
    const secondApproval = Promise.withResolvers<void>();
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [trip.declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      wireJson(200, { connectors: [read] }),
    );
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
      wireJson(200, { servers: [trip.serverFor(read)] }),
    );
    const { wire, runtime } = await mountConnectorReturns(harness, {
      capabilities: () =>
        wireJson(200, {
          version: 1,
          providers: ["mcp", "jira"],
          fixedMcpCatalogueIds: [],
          continuesToEvents: true,
        }),
      attempt: (call, operation) => {
        if (operation !== "redeem") return null;
        if (call.attemptId === NEXT_ID) {
          return secondApproval.promise.then(() => {
            read = trip.complete;
            return wireEnvelope(
              call,
              {
                kind: "connected",
                actionSnapshot: trip.complete.actionSnapshot,
                githubLink: null,
              },
              WIRE_PHASE_ID,
            );
          });
        }
        read = trip.toolsOnly;
        return wireEnvelope(
          call,
          {
            kind: "connected",
            actionSnapshot: trip.toolsOnly.actionSnapshot,
            githubLink: null,
            next: {
              attemptId: NEXT_ID,
              provider: "jira",
              selection: {
                catalogueId: "atlassian",
                part: "events",
                serverId: null,
                offer: { tools: "connected", events: "awaiting_approval" },
                actionSnapshot: trip.toolsOnly.actionSnapshot,
              },
            },
          },
          WIRE_PHASE_ID,
        );
      },
    });
    wire.serve(NEXT_ID, "jira");
    const onConnected =
      vi.fn<
        (eventsInstallKey: string | null, github: GithubChoice | null) => void
      >();
    render(
      <ConnectorSettingsVisit
        intent={visitIntent("atlassian")}
        onConnected={onConnected}
        onReturn={vi.fn()}
      />,
      { wrapper: harness.Wrapper },
    );
    const press = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await waitFor(() => expect(press).toHaveProperty("disabled", false));

    await userEvent.click(press);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    const attemptId = wire.prepares()[0]?.attemptId;
    if (typeof attemptId !== "string") throw new Error("no attempt prepared");
    act(() => {
      runtime.receive({ attemptId, receipt: "A".repeat(43) });
    });

    // The tools approval is in and read; the bot's is still on its way.
    await waitFor(() =>
      expect(
        harness.queryClient
          .getQueriesData({
            queryKey: ["environment", "connector-services"],
            // What Slack's row adds is a read of its own under the same key.
            predicate: ({ queryKey }) => queryKey.at(-1) !== "slack",
          })
          .map(([, data]) => data),
      ).toMatchObject([{ value: { connectors: [trip.toolsOnly] } }]),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(onConnected).not.toHaveBeenCalled();

    act(() => secondApproval.resolve());

    await waitFor(() =>
      expect(onConnected).toHaveBeenCalledExactlyOnceWith(
        EVENTS_INSTALL_KEY,
        null,
      ),
    );
    expect(runtime.opened).toHaveLength(1);
    expect(wire.prepares()).toHaveLength(1);
  });

  it("returns only the connected Sentry events installation through the real Settings visit", async () => {
    const { onConnected, onReturn } = mountSettingsVisit("sentry", () =>
      connectedSentryServices(EVENTS_INSTALL_KEY),
    );

    await screen.findByRole("button", { name: "Continue in browser" });
    await waitFor(() =>
      expect(onConnected).toHaveBeenCalledExactlyOnceWith(
        EVENTS_INSTALL_KEY,
        null,
      ),
    );
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("does not finish a GitHub visit from an account that was already connected", async () => {
    const { harness, onConnected, onReturn } = mountSettingsVisit(
      "github",
      () => connectedGithubServices(),
    );

    await screen.findByRole("button", { name: "Connect" });
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    expect(screen.queryByRole("button", { name: /^Disconnect/u })).toBeNull();
    expect(onConnected).not.toHaveBeenCalled();
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("connects a known GitHub user from the account list and reports that account", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    const account = githubAccount(1, {});
    let connected = false;
    const base = "/api/v3/environments/env-a/connector-installs/github";
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const row = githubRow(connected ? [account] : [], false);
      const signIn = {
        status: "known",
        login: "octo-user",
        version: GITHUB_SELECTION_VERSION,
        severalUsers: false,
      };
      return wireJson(200, {
        connectors: [{ ...row, github: { ...row.github, signIn } }],
      });
    });
    harness.cloudResponses.set(`GET ${base}/accounts`, () =>
      wireJson(200, {
        login: "octo-user",
        version: GITHUB_SELECTION_VERSION,
        accounts: [
          {
            installationId: "111",
            accountLogin: "octo-1",
            accountType: "Organization",
            repositorySelection: "all",
            repositoryCount: null,
            state: "available",
            linkId: null,
            manageUrl: null,
            alsoIn: [],
          },
        ],
      }),
    );
    harness.cloudResponses.set(`POST ${base}/accounts/connect`, () => {
      connected = true;
      return wireJson(200, githubConnectedResult(account));
    });
    const { runtime, wire } = await mountConnectorReturns(harness, {});
    const onConnected =
      vi.fn<
        (eventsInstallKey: string | null, github: GithubChoice | null) => void
      >();
    render(
      <ThemeProvider>
        <ConnectorSettingsVisit
          intent={visitIntent("github")}
          onConnected={onConnected}
          onReturn={vi.fn()}
        />
      </ThemeProvider>,
      { wrapper: harness.Wrapper },
    );
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));

    await userEvent.click(connect);
    await userEvent.click(
      await screen.findByRole("button", { name: "Connect octo-1" }),
    );

    await waitFor(() =>
      expect(onConnected).toHaveBeenCalledExactlyOnceWith(account.installKey, {
        kind: "connected",
        linkId: account.linkId,
        ownershipGeneration: account.ownershipGeneration,
        revision: account.revision,
        installKey: account.installKey,
      }),
    );
    expect(runtime.opened).toEqual([]);
    expect(wire.prepares()).toEqual([]);
  });

  it("keeps the legacy non-chat completion callback", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    const onReturn = vi.fn<(connected: boolean) => void>();
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify(connectedSentryServices(EVENTS_INSTALL_KEY)),
    }));
    render(
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "sentry",
          onReturn,
        }}
      />,
      { wrapper: harness.Wrapper },
    );

    await screen.findByRole("button", { name: "Continue in browser" });
    await waitFor(() => expect(onReturn).toHaveBeenCalledExactlyOnceWith(true));
  });

  it("returns false when the person goes Back during a Settings visit", async () => {
    const { onReturn } = mountSettingsVisit("sentry", () =>
      disconnectedSentryServices(),
    );

    await screen.findByRole("button", { name: "Cancel" });
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onReturn).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("starts a new sign-in for a service whose access ended, and does not finish on its own", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
      wireJson(200, {
        connectors: [
          sentryServiceRow({
            status: "disconnected",
            statusReason: CONNECTOR_ACCESS_ENDED,
            approval: null,
            tools: null,
          }),
        ],
      }),
    );
    const { wire, runtime } = await mountConnectorReturns(harness, {});
    const onReturn = vi.fn<(connected: boolean) => void>();
    render(
      <ConnectorSettingsVisit
        intent={visitIntent("sentry")}
        onReturn={onReturn}
      />,
      { wrapper: harness.Wrapper },
    );
    const press = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await waitFor(() => expect(press).toHaveProperty("disabled", false));
    expect(onReturn).not.toHaveBeenCalled();

    await userEvent.click(press);

    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    expect(wire.prepares()).toHaveLength(1);
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("reports A then replacement B across a second Refresh while the service read is pending", async () => {
    let serviceAnswer: unknown = disconnectedSentryServices();
    let releaseServiceRefresh = (): void => undefined;
    let serviceRefresh: Promise<void> | null = null;
    let blockedReadStarted = false;
    const { harness, onConnected } = mountSettingsVisit("sentry", async () => {
      if (serviceRefresh !== null) {
        blockedReadStarted = true;
        await serviceRefresh;
      }
      return serviceAnswer;
    });

    await screen.findByRole("button", { name: "Continue in browser" });
    serviceAnswer = connectedSentryServices(EVENTS_INSTALL_KEY);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    await waitFor(() =>
      expect(onConnected).toHaveBeenLastCalledWith(EVENTS_INSTALL_KEY, null),
    );

    serviceAnswer = connectedSentryServices(REPLACEMENT_INSTALL_KEY);
    serviceRefresh = new Promise<void>((resolve) => {
      releaseServiceRefresh = resolve;
    });
    void harness.queryClient.invalidateQueries({
      queryKey: ["environment", "connector-services"],
    });
    await waitFor(() => expect(blockedReadStarted).toBe(true));
    await screen.findByRole("button", { name: "Refresh" });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    act(() => {
      releaseServiceRefresh();
    });

    await waitFor(() =>
      expect(onConnected).toHaveBeenLastCalledWith(
        REPLACEMENT_INSTALL_KEY,
        null,
      ),
    );
    expect(onConnected.mock.calls[0]).toEqual([EVENTS_INSTALL_KEY, null]);
    serviceRefresh = null;
  });
});
