import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  EnvironmentConnectorSummary,
  GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import {
  CONNECTOR_SERVICES_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
  githubAccount,
  githubRow,
} from "./environment-connectors-support";
import {
  mountConnectorReturns,
  wireEnvelope,
  wireRefusal,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import {
  LIST_CHANGED_LINE,
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import { hostMcpServer, reachableHost } from "./mcp-skills-test-support";
import {
  windowHostBoundary,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  connectorsNamed,
  connectorNamed,
  isTile,
  listedConnectors,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";

const LINEAR = catalogueEntryById("linear");
const INSTALL = {
  installKey: SLACK_INSTALL_KEY,
  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
  credentialRevision: 1,
};
// The server list's stamp for a signed-in entry, as a returned sign-in commits it.
const SIGNED_IN_STAMP = {
  serverId: SELECTED_TOOLS_SERVER_ID,
  updatedAt: new Date(10).toISOString(),
};
const RETURNS = "POST /api/v3/environments/env-a/connector-returns";
const LINEAR_DISCONNECT = `${CONNECTOR_SERVICES_PATH}/linear/disconnect`;

type Bot = "connected" | "not_connected";

type EnvironmentService = Exclude<
  EnvironmentConnectorSummary,
  { readonly catalogueId: "github" }
>;

function linearEvents(bot: Bot): EnvironmentService["events"] {
  if (bot === "not_connected") return { status: "disconnected", installs: [] };
  return {
    status: "connected",
    installs: [
      {
        id: SLACK_INSTALL_KEY,
        environmentId: "env-a",
        provider: "linear",
        vendorAccountId: "vendor-1",
        vendorAccountLabel: "Acme account",
        botAddress: null,
        status: "connected",
        statusReason: null,
      },
    ],
  };
}

/** Linear with no tools sign-in; `serverId` is the tools server the read names. */
function linearWithoutTools(
  bot: Bot,
  serverId: string | null,
): EnvironmentConnectorSummary {
  return {
    catalogueId: "linear",
    tools: { status: "disconnected", serverId },
    events: linearEvents(bot),
    actionSnapshot: {
      tools:
        serverId === null
          ? null
          : { serverId, updatedAt: "2026-12-12T08:30:00.000Z" },
      install: bot === "connected" ? INSTALL : null,
    },
  };
}

function signedInLinear(): EnvironmentConnectorSummary {
  return {
    catalogueId: "linear",
    tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
    events: linearEvents("connected"),
    actionSnapshot: { tools: SIGNED_IN_STAMP, install: INSTALL },
  };
}

interface Stored {
  /** Whether the server holds the tools entry a cancelled sign-in left. */
  entry: boolean;
  bot: Bot;
  signedIn: boolean;
}

interface Page {
  readonly name: string;
  readonly bot: Bot;
  readonly entry: boolean;
  readonly github: readonly GithubConnectorAccount[];
}

function mountLinear(page: Page): {
  readonly harness: TeamPageHarness;
  readonly stored: Stored;
} {
  const stored: Stored = {
    entry: page.entry,
    bot: page.bot,
    signedIn: false,
  };
  const emptyEntry = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    page.name,
    LINEAR.url,
    null,
  );
  // A finished sign-in gives the entry its item.
  const signedInEntry = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    page.name,
    LINEAR.url,
    { key: page.name, revision: 1, toolToggles: {}, offFor: [] },
  );
  const declared = () => (stored.signedIn ? signedInEntry : emptyEntry);
  const harness = mountEnvPage({
    servers: () => (stored.entry ? [declared()] : []),
    hostServers: [hostMcpServer("on-this-computer", [])],
    revision: () => "1",
    mcpServers: () => ({
      servers: stored.entry
        ? [
            stored.signedIn
              ? connectedOAuthAuthnServer(signedInEntry)
              : startedOAuthAuthnServer(emptyEntry),
          ]
        : [],
    }),
    services: () => ({
      connectors: [
        stored.signedIn
          ? signedInLinear()
          : linearWithoutTools(
              stored.bot,
              stored.entry ? SELECTED_TOOLS_SERVER_ID : null,
            ),
        githubRow(page.github, false),
      ],
    }),
  });
  harness.cloudResponses.set(`POST ${LINEAR_DISCONNECT}`, () => {
    stored.bot = "not_connected";
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  return { harness, stored };
}

/** The page over the entry a cancelled first Reconnect left beside the bot. */
async function mountReconnect(overrides: Partial<ConnectorReturnWireOptions>) {
  const mounted = mountLinear({
    name: LINEAR.id,
    bot: "connected",
    entry: true,
    github: [],
  });
  const returns = await mountConnectorReturns(mounted.harness, overrides);
  render(<EnvironmentMcpServersPage />, { wrapper: mounted.harness.Wrapper });
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed("Linear"))).toEqual([
      "Reconnect",
      "Disconnect for Acme",
    ]),
  );
  await settled(mounted.harness);
  return { ...mounted, ...returns };
}

const CONTROLS = "button, input, textarea, select, a[href], [role='switch']";

function controlsIn(row: Element) {
  return Array.from(row.querySelectorAll(CONTROLS), (control) => ({
    element: control.tagName,
    name:
      control.getAttribute("aria-label") ??
      control.getAttribute("placeholder") ??
      control.textContent,
    disabled: control.matches(":disabled, [aria-disabled='true']"),
    hidden: control.closest("[hidden], [aria-hidden='true'], [inert]") !== null,
  }));
}

/** Everything the Connectors section draws, row by row and then as markup. */
function drawnPage() {
  const section = screen.getByRole("region", { name: "Connectors" });
  return {
    rows: within(section)
      .queryAllByRole("listitem")
      // A row's own lists, such as GitHub's accounts, are part of that row.
      .filter((row) => row.parentElement?.closest("li") === null)
      .map((row) => ({
        tile: isTile(row),
        text: row.textContent,
        controls: controlsIn(row),
      })),
    controls: controlsIn(section),
    // Generated ids differ between two mounts of one page, and the open part's
    // panel carries a style only until it has drawn once.
    markup: section.innerHTML
      .replace(
        / (id|for|aria-controls|aria-labelledby|aria-describedby)="[^"]*"/g,
        "",
      )
      .replace(/ style="(animation-duration: 0s;)?"/g, ""),
  };
}

function sentSoFar(harness: TeamPageHarness) {
  return {
    cloud: harness.cloudRequests.length,
    host: harness.messenger.calls.length,
  };
}

/** Everything sent since `start`: each cloud write, and each call to the host. */
function sentSince(
  harness: TeamPageHarness,
  start: { readonly cloud: number; readonly host: number },
) {
  return {
    cloud: authnWritesSince(harness, start.cloud).map(
      ({ method, path }) =>
        `${method} ${path.replace(/[0-9a-f-]{36}(?=\/)/u, ":attempt")}`,
    ),
    host: harness.messenger.calls.slice(start.host).map((call) => call.method),
  };
}

// Not `findBy`: it gives up after 1 s of real time, which a cold first draw of
// this page can pass on a slow machine. The case's own limit still ends the wait.
function searchDrawn(harness: TeamPageHarness): Promise<void> {
  return new Promise((resolve) => {
    const look = (): void => {
      const box = document.body.querySelector(
        '[aria-label="Search connectors"]',
      );
      if (box === null || harness.queryClient.isFetching() !== 0) return;
      observer.disconnect();
      unsubscribe();
      resolve();
    };
    const observer = new MutationObserver(look);
    const unsubscribe = harness.queryClient.getQueryCache().subscribe(look);
    observer.observe(document.body, { childList: true, subtree: true });
    look();
  });
}

describe("the empty tools entry a cancelled sign-in leaves", () => {
  it.each([
    {
      service: "its bot connected",
      bot: "connected",
      github: [githubAccount(1, {})],
      rows: [
        [false, "Linear"],
        [false, "GitHub"],
      ],
    },
    {
      service: "nothing connected",
      bot: "not_connected",
      github: [],
      rows: [
        [true, "GitHub"],
        [true, "Linear"],
        [true, "Webhook"],
      ],
    },
  ] as const)(
    "draws the page as without it, for a service with $service",
    async ({ bot, github, rows }) => {
      windowHostBoundary.hostId = reachableHost.hostId;
      // Named by hand, so a row of its own would show under another name.
      const { harness, stored } = mountLinear({
        name: "work-linear",
        bot,
        entry: false,
        github,
      });
      const open = async () => {
        render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
        await searchDrawn(harness);
        await settled(harness);
      };

      await open();
      // The line that shows while the environment has no connectors.
      await screen.findByText(
        (_content, element) =>
          element?.textContent ===
          "1 server on this computer only, not in Acme · See it on Codex ▸ MCP",
      );
      await settled(harness);
      const without = drawnPage();
      expect(
        without.rows.map((row) => [
          row.tile,
          ["GitHub", "Linear", "Webhook"].find((name) =>
            row.text.startsWith(name),
          ),
        ]),
      ).toEqual(rows);
      cleanup();
      harness.queryClient.clear();
      stored.entry = true;

      await open();
      await waitFor(() => expect(drawnPage()).toEqual(without));
    },
  );

  it("is found with its service as one row, beside a connected bot", async () => {
    const { harness } = mountLinear({
      name: "work-linear",
      bot: "connected",
      entry: true,
      github: [],
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const search = await screen.findByRole("searchbox", {
      name: "Search connectors",
    });
    await settled(harness);

    fireEvent.change(search, { target: { value: "Linear" } });

    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(offeredBy(connectorNamed("Linear"))).toEqual([
      "Reconnect",
      "Disconnect for Acme",
    ]);
  });

  it("is signed in on by Reconnect, and Cancel leaves the page as it was", async () => {
    const { harness, runtime, wire } = await mountReconnect({});
    const before = drawnPage();
    const start = sentSoFar(harness);

    await press("Linear", "Reconnect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(wire.prepares().map((call) => call.body)).toMatchObject([
      { selection: { part: "tools", serverId: SELECTED_TOOLS_SERVER_ID } },
    ]);
    await press("Linear", "Cancel");

    await waitFor(() => expect(drawnPage()).toEqual(before));
    await settled(harness);
    expect(sentSince(harness, start)).toEqual({
      cloud: [
        `${RETURNS}/mcp/prepare`,
        `${RETURNS}/mcp/start`,
        `${RETURNS}/:attempt/cancel`,
      ],
      host: [],
    });
  });

  it("clears a failed Reconnect's line on the next try", async () => {
    let refuse = true;
    const { harness, runtime, wire } = await mountReconnect({
      prepare: () => {
        if (!refuse) return null;
        refuse = false;
        return wireRefusal(409, "revision_conflict", null);
      },
    });
    const start = sentSoFar(harness);

    await press("Linear", "Reconnect");

    expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();
    await settled(harness);
    const row = connectorNamed("Linear");
    expect(within(row).queryByText(LIST_CHANGED_LINE)).not.toBeNull();
    expect(offeredBy(row)).toEqual(["Try again", "Dismiss"]);

    await press("Linear", "Try again");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(screen.queryByText(LIST_CHANGED_LINE)).toBeNull();
    await settled(harness);
    expect(wire.prepares().map((call) => call.body)).toMatchObject([
      { selection: { serverId: SELECTED_TOOLS_SERVER_ID } },
      { selection: { serverId: SELECTED_TOOLS_SERVER_ID } },
    ]);
    expect(sentSince(harness, start)).toEqual({
      cloud: [
        `${RETURNS}/mcp/prepare`,
        `${RETURNS}/mcp/prepare`,
        `${RETURNS}/mcp/start`,
      ],
      host: [],
    });
  });

  it("offers Disconnect again once a failed Reconnect is dismissed", async () => {
    await mountReconnect({
      prepare: () => wireRefusal(409, "revision_conflict", null),
    });

    await press("Linear", "Reconnect");
    expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();
    await press("Linear", "Dismiss");

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Linear"))).toEqual([
        "Reconnect",
        "Disconnect for Acme",
      ]),
    );
    expect(screen.queryByText(LIST_CHANGED_LINE)).toBeNull();
  });

  it("asks before its service's Disconnect, which ends the bot's connection", async () => {
    // Named by hand: the row, and so its question, still say the service.
    const { harness } = mountLinear({
      name: "work-linear",
      bot: "connected",
      entry: true,
      github: [],
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Linear"))).toEqual([
        "Reconnect",
        "Disconnect for Acme",
      ]),
    );
    await settled(harness);
    const start = sentSoFar(harness);

    await press("Linear", "Disconnect for Acme");
    const question = within(
      await screen.findByRole("dialog", {
        name: "Disconnect Linear for Acme?",
      }),
    );
    expect(
      question.queryByText("The team’s agents stop working with Linear."),
    ).not.toBeNull();
    await settled(harness);
    expect(sentSince(harness, start)).toEqual({ cloud: [], host: [] });
    confirmDisconnect();

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Linear"))).toEqual(["Connect"]),
    );
    await settled(harness);
    expect(isTile(connectorNamed("Linear"))).toBe(true);
    expect(sentSince(harness, start)).toEqual({
      cloud: [`POST ${LINEAR_DISCONNECT}`],
      host: [],
    });
  });

  it("leaves one fully connected row once Reconnect succeeds", async () => {
    let returned = false;
    const { harness, stored, runtime } = await mountReconnect({
      attempt: (call, operation) =>
        operation === "status" && returned
          ? wireEnvelope(
              call,
              {
                kind: "connected",
                actionSnapshot: { tools: SIGNED_IN_STAMP, install: INSTALL },
                githubLink: null,
              },
              WIRE_PHASE_ID,
            )
          : null,
    });

    await press("Linear", "Reconnect");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await settled(harness);
    stored.signedIn = true;
    returned = true;
    act(() => {
      refreshConnectorReturns();
    });

    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Linear"))).toEqual([
        "Tools",
        "Disconnect for Acme",
      ]),
    );
    await settled(harness);
    expect(connectorsNamed("Linear")).toHaveLength(1);
    expect(listedConnectors().rows).toEqual(["Linear"]);
  });
});
