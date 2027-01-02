import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { SlackServiceResponse } from "@traycer/protocol/environment/slack-service";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  CONNECTOR_SERVICES_PATH,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  ASKED,
  LINEAR_ON,
  QUIET,
  REQUEST_TEXT,
  SLACK_OFF,
  SLACK_READ,
  WAITING,
  slackOn,
} from "./environment-connectors-slack-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  disconnectRoute,
  holdNext,
  press,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  isTile,
  listedConnectors,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import { refreshConnectorReturns } from "../connector-return-broker";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
  personalPoolSource,
  teamPageSignedIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const STILL = "Still in Slack: Reviewer, Triage. Remove them in Slack.";
const LEFT: SlackServiceResponse = {
  ...QUIET,
  stillInSlack: ["Reviewer", "Triage"],
};

class OneSlackBot implements BotConnectorSettingsClient {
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

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list")
      return Promise.resolve({ kind: "not_found" });
    if (request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    const usage: ConnectorUsageResponse = {
      environmentId: "env-a",
      installs: [
        {
          provider: "slack",
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
          complete: true,
          total: 1,
          bots: [
            {
              taskId: "task",
              botOwnerKey: "owner",
              botChatId: "chat",
              title: "Reviewer",
            },
          ],
        },
      ],
    };
    return Promise.resolve({ kind: "ok", answer: { op: "usage.list", usage } });
  }
}

interface Server {
  slack: EnvironmentConnectorSummary;
  /** What the Slack read answers; a status code where it refuses. */
  read: SlackServiceResponse | 404 | 500;
}

interface Mounted {
  readonly harness: TeamPageHarness;
  readonly server: Server;
  readonly returns: {
    readonly wire: ConnectorReturnWire;
    readonly runtime: ConnectorRuntimeFixture;
  };
}

async function mountPage(
  initial: Server,
  role: "editor" | "viewer",
  overrides: Partial<ConnectorReturnWireOptions>,
): Promise<Mounted> {
  negotiateMethods(ALL_METHODS);
  const server = { ...initial };
  const harness = mountSignedInTeamPage(
    poolSource(role),
    handlers({ servers: () => [], hostServers: [] }),
  );
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ connectors: [server.slack, LINEAR_ON] }),
  }));
  harness.cloudResponses.set(SLACK_READ, () =>
    typeof server.read === "number"
      ? { status: server.read, text: JSON.stringify({}) }
      : { status: 200, text: JSON.stringify(server.read) },
  );
  harness.cloudResponses.set(disconnectRoute("slack"), () => {
    server.slack = SLACK_OFF;
    server.read = LEFT;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  const returns = await mountConnectorReturns(harness, overrides);
  render(
    <BotConnectorSettingsClientContext value={new OneSlackBot()}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => expect(connectorNamed("Linear")).toBeTruthy());
  await settled(harness);
  return { harness, server, returns };
}

function slack(): HTMLElement {
  return connectorNamed("Slack");
}

async function rowSaying(line: string): Promise<HTMLElement> {
  await waitFor(() => expect(standingOf(slack())).toBe(line));
  return slack();
}

/**
 * The row naming the kept bots. A disconnected Slack has no standing line, so
 * it is found by these words.
 */
async function keptRow(): Promise<HTMLElement> {
  const row = (await screen.findByText(STILL)).closest("li");
  if (row === null) throw new Error("the kept bots are in no row");
  return row;
}

/** Has Slack's page send the person back, and the attempt answer `code`. */
function refusing(code: string): Partial<ConnectorReturnWireOptions> {
  return {
    attempt: (call, operation) =>
      operation === "status"
        ? wireEnvelope(
            call,
            { kind: "refused", code, reason: null },
            WIRE_PHASE_ID,
          )
        : null,
  };
}

async function comeBack({ harness, returns }: Mounted): Promise<void> {
  await waitFor(() =>
    expect(returns.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
  );
  act(() => {
    refreshConnectorReturns();
  });
  await settled(harness);
}

describe("Slack's row while a bot waits for the workspace's admins", () => {
  it("is first in the list, in place of the tile, with the request to copy", async () => {
    const user = userEvent.setup();
    await mountPage({ slack: SLACK_OFF, read: ASKED }, "editor", {});

    const row = await rowSaying(WAITING);
    expect(isTile(row)).toBe(false);
    expect(listedConnectors().rows).toEqual(["Slack", "Linear"]);
    expect(offeredBy(row)).toEqual(["Copy message", "Finish in Slack"]);

    await user.click(within(row).getByRole("button", { name: "Copy message" }));

    expect(await navigator.clipboard.readText()).toBe(REQUEST_TEXT);
    expect(
      await within(row).findByRole("button", { name: "Copied" }),
    ).toBeTruthy();
  });

  it("starts from Finish in Slack what the tile starts, for no bot", async () => {
    const mounted = await mountPage(
      { slack: SLACK_OFF, read: QUIET },
      "editor",
      {},
    );
    const { harness, server, returns } = mounted;
    expect(isTile(slack())).toBe(true);
    const fromTile = harness.cloudRequests.length;
    choose(slack(), "Connect");
    await waitFor(() => expect(returns.runtime.opened).toHaveLength(1));
    const tileSteps = connectorReturnSteps(harness, fromTile);
    await press("Slack", "Cancel");
    await settled(harness);

    server.read = ASKED;
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      }),
    );
    await rowSaying(WAITING);
    const fromFinish = harness.cloudRequests.length;
    await press("Slack", "Finish in Slack");

    await waitFor(() => expect(returns.runtime.opened).toHaveLength(2));
    expect(connectorReturnSteps(harness, fromFinish)).toEqual(tileSteps);
    expect(tileSteps).toContain("POST slack/start");
    const [tile, finish] = returns.wire.prepares();
    expect(finish.provider).toBe("slack");
    // All but what names the one attempt.
    const sameEveryTime = (body: Record<string, unknown>) =>
      Object.entries(body).filter(
        ([key]) => key !== "attemptId" && key !== "challenge",
      );
    expect(sameEveryTime(finish.body)).toEqual(sameEveryTime(tile.body));
  });

  it("still says it waits once Slack's page has run out", async () => {
    const mounted = await mountPage(
      { slack: SLACK_OFF, read: ASKED },
      "editor",
      refusing("connector_state_expired"),
    );

    await press("Slack", "Finish in Slack");
    await comeBack(mounted);

    const row = await rowSaying(WAITING);
    await waitForOffer(() =>
      expect(offeredBy(slack())).toEqual(["Copy message", "Finish in Slack"]),
    );
    expect(within(row).queryByText(/expired/u)).toBeNull();
  });

  it("shows any other failure of the attempt", async () => {
    const mounted = await mountPage(
      { slack: SLACK_OFF, read: ASKED },
      "editor",
      refusing("connector_access_denied"),
    );

    await press("Slack", "Finish in Slack");
    await comeBack(mounted);

    expect(
      await within(slack()).findByText("You cancelled in Slack"),
    ).toBeTruthy();
    expect(within(slack()).queryByText(WAITING)).toBeNull();
  });
});

describe("Slack's row when whoever connected it has left", () => {
  const AGAIN: SlackServiceResponse = { ...QUIET, connectAgain: true };

  it("names the account, keeps its bots, and connects again without asking to disconnect", async () => {
    const mounted = await mountPage(
      { slack: slackOn(), read: AGAIN },
      "editor",
      {},
    );
    const { harness, returns } = mounted;
    const row = await rowSaying("Connected · Acme");
    expect(
      await within(row).findByRole("button", { name: "1 bot" }),
    ).toBeTruthy();
    expect(within(row).getByText("Slack approval ended")).toBeTruthy();
    const start = harness.cloudRequests.length;

    await press("Slack", "Reconnect");

    await waitFor(() =>
      expect(returns.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    expect(connectorReturnSteps(harness, start)).toContain("POST slack/start");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a failed attempt although Slack is connected", async () => {
    const mounted = await mountPage(
      { slack: slackOn(), read: AGAIN },
      "editor",
      refusing("connector_access_denied"),
    );
    await rowSaying("Connected · Acme");

    await press("Slack", "Reconnect");
    await comeBack(mounted);

    expect(
      await within(slack()).findByText("You cancelled in Slack"),
    ).toBeTruthy();
  });
});

describe("bots that Slack has kept", () => {
  it("says to remove it when Slack kept one bot", async () => {
    const read = { ...QUIET, stillInSlack: ["QA Foxglove"] };
    await mountPage({ slack: SLACK_OFF, read }, "editor", {});

    expect(
      await screen.findByText(
        "Still in Slack: QA Foxglove. Remove it in Slack.",
      ),
    ).toBeTruthy();
  });

  it("are named in a row with Connect while Slack is disconnected", async () => {
    await mountPage({ slack: SLACK_OFF, read: LEFT }, "editor", {});

    const row = await keptRow();
    expect(within(row).getByText("Slack")).toBeTruthy();
    expect(isTile(row)).toBe(false);
    expect(offeredBy(row)).toEqual(["Connect"]);
  });

  it("are named under a connected Slack's own line", async () => {
    await mountPage({ slack: slackOn(), read: LEFT }, "editor", {});

    await waitFor(() => expect(within(slack()).getByText(STILL)).toBeTruthy());
    expect(standingOf(slack())).toBe("Connected · Acme");
  });
});

describe("Slack's row with nothing more to say", () => {
  it.each<[string, Server["read"]]>([
    ["an empty answer", QUIET],
    ["a server without the read", 404],
    ["a failed read", 500],
  ])("is a tile, or its connected line, after %s", async (_name, read) => {
    const { harness, server } = await mountPage(
      { slack: SLACK_OFF, read },
      "editor",
      {},
    );
    expect(isTile(slack())).toBe(true);

    server.slack = slackOn();
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      }),
    );

    const row = await rowSaying("Connected · Acme");
    expect(within(row).queryByText(/couldn't|still in slack/iu)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      within(row).queryByRole("button", { name: /Connect|Retry/u }),
    ).toBeNull();
  });
});

describe("Slack's row for a person who cannot change connectors", () => {
  it.each<[string, Server, string]>([
    ["a wait", { slack: SLACK_OFF, read: ASKED }, WAITING],
    [
      "a connection to make again",
      { slack: slackOn(), read: { ...QUIET, connectAgain: true } },
      "Connected · Acme",
    ],
  ])("says %s with nothing to press", async (_name, initial, line) => {
    await mountPage(initial, "viewer", {});

    await rowSaying(line);
    expect(
      within(slack()).queryByRole("button", {
        name: /Copy message|Finish in Slack|Cancel|connect/iu,
      }),
    ).toBeNull();
  });

  it("names the bots Slack has kept, with no Connect", async () => {
    await mountPage({ slack: SLACK_OFF, read: LEFT }, "viewer", {});

    const row = await keptRow();
    expect(within(row).queryByRole("button", { name: "Connect" })).toBeNull();
  });
});

describe("after Disconnect", () => {
  it("shows Disconnecting without a count warning when usage drops Slack first", async () => {
    const { harness } = await mountPage(
      { slack: slackOn(), read: QUIET },
      "editor",
      {},
    );
    await rowSaying("Connected · Acme");
    const held = holdNext(harness, disconnectRoute("slack"));
    await press("Slack", "Disconnect for Acme");
    confirmDisconnect();
    try {
      await held.asked();
      const row = await rowSaying("Disconnecting");
      expect(within(row).getByText("1 bot")).toBeTruthy();
      act(() => {
        harness.queryClient.setQueriesData<ConnectorUsageResponse>(
          { queryKey: botConnectorQueryKeys.usagePrefix },
          { environmentId: "env-a", installs: [] },
        );
      });
      await waitFor(() =>
        expect(within(slack()).queryByText("1 bot")).toBeNull(),
      );
      expect(standingOf(slack())).toBe("Disconnecting");
      expect(within(slack()).queryByText("Bot count unavailable")).toBeNull();
    } finally {
      held.release(null);
    }
    expect(await keptRow()).toBeTruthy();
  });

  it("reads Slack again, so the bots it kept show", async () => {
    await mountPage({ slack: slackOn(), read: QUIET }, "editor", {});
    await rowSaying("Connected · Acme");
    expect(screen.queryByText(STILL)).toBeNull();

    await press("Slack", "Disconnect for Acme");
    confirmDisconnect();

    expect(await keptRow()).toBeTruthy();
  });
});

it("keeps the released Slack Disconnect for a sole Personal Default even with inventory", async () => {
  negotiateMethods(ALL_METHODS);
  const owner = { kind: "personal", userId: TEAM_TEST_VIEWER };
  const { environmentId } = directory.authorized[0];
  const capabilities = [
    "read",
    "readSettings",
    "changeSettings",
    "shareInto",
    "shareFrom",
    "disconnectHere",
    "retireEverywhere",
  ];
  const source = personalPoolSource();
  if (source.kind !== "pool") throw new Error("Expected Personal in the cloud");
  const harness = mountSignedInTeamPage(
    { ...source, environmentId },
    handlers({ servers: () => [], hostServers: [] }),
  );
  await teamPageSignedIn();
  useAuthStore.setState({
    contextMetadata: {
      userId: TEAM_TEST_VIEWER,
      username: TEAM_TEST_VIEWER,
      directory: directoryPageSchema.parse({
        authorized: [
          {
            ...directory.authorized[0],
            owner,
            audience: "personal",
            role: "owner",
            capabilities,
          },
        ],
        owners: [
          {
            ...directory.owners[0],
            owner,
            total: 1,
            seatId: null,
            capabilities,
          },
        ],
        nextCursor: null,
      }),
      scopedMethods: new Map(
        ["inventory", "setup", "callback", "changeScope", "retire"].map(
          (method) =>
            ["scoped.connector." + method, { major: 1, minor: 0 }] as const,
        ),
      ),
    },
  });
  const services = CONNECTOR_SERVICES_PATH.replace("env-a", environmentId);
  let connected = true;
  harness.cloudResponses.set("GET " + services, () => ({
    status: 200,
    text: JSON.stringify({
      connectors: [connected ? slackOn() : SLACK_OFF],
    }).replaceAll("env-a", environmentId),
  }));
  harness.cloudResponses.set("GET " + services + "/slack", () => ({
    status: 200,
    text: JSON.stringify(QUIET),
  }));
  harness.cloudResponses.set("POST " + services + "/slack/disconnect", () => {
    connected = false;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
  await rowSaying("Connected · Acme");
  await settled(harness);
  expect(
    screen.queryByText(/Who gets it|Remove here|Disconnect everywhere/),
  ).toBeNull();
  await press("Slack", "Disconnect");
  confirmDisconnect();
  await settled(harness);
  expect(connected).toBe(false);
});
